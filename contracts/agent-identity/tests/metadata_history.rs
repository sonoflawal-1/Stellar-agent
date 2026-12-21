//! #1087 — metadata version history: revision tracking, authorization,
//! pagination boundaries and the v3 `UriUpdated` event.

use agent_identity::{
    AgentIdentityContract, AgentIdentityContractClient, Error, MetadataRevision, UriUpdated,
    MAX_REVISION_PAGE_SIZE, METADATA_SCHEMA_VERSION, URI_UPDATED_EVENT_VERSION,
};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    Address, BytesN, Env, Event, IntoVal, String, Symbol,
};

struct Fixture {
    env: Env,
    contract: Address,
    owner: Address,
    id: u64,
}

impl Fixture {
    /// A contract with one agent, registered at timestamp 1_000.
    fn new() -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000);
        let contract = env.register(AgentIdentityContract, ());
        let owner = Address::generate(&env);
        let id = AgentIdentityContractClient::new(&env, &contract)
            .register(&owner, &String::from_str(&env, "ipfs://v1"));
        Self {
            env,
            contract,
            owner,
            id,
        }
    }

    fn client(&self) -> AgentIdentityContractClient<'_> {
        AgentIdentityContractClient::new(&self.env, &self.contract)
    }

    fn uri(&self, value: &str) -> String {
        String::from_str(&self.env, value)
    }

    fn update(&self, value: &str) {
        self.client()
            .update_uri(&self.owner, &self.id, &self.uri(value));
    }

    /// Overwrite the stored revision counter, bypassing the contract API.
    fn set_counter(&self, value: Option<u32>) {
        let key = (Symbol::new(&self.env, "MetadataRevisionCount"), self.id);
        self.env.as_contract(&self.contract, || {
            let storage = self.env.storage().persistent();
            assert!(storage.has(&key), "counter key layout changed");
            match value {
                Some(v) => storage.set(&key, &v),
                None => storage.remove(&key),
            }
        });
    }
}

#[test]
fn register_records_revision_one() {
    let f = Fixture::new();
    assert_eq!(f.client().metadata_revision(&f.id), 1);
    assert_eq!(
        f.client().get_metadata_revision(&f.id, &1),
        Some(MetadataRevision {
            revision: 1,
            uri: f.uri("ipfs://v1"),
            schema_version: METADATA_SCHEMA_VERSION,
            content_hash: None,
            updated_by: f.owner.clone(),
            updated_at: 1_000,
        })
    );
}

#[test]
fn updates_append_revisions_and_preserve_earlier_ones() {
    let f = Fixture::new();
    let hash = BytesN::from_array(&f.env, &[7u8; 32]);

    f.env.ledger().set_timestamp(2_000);
    f.client()
        .update_uri_with_hash(&f.owner, &f.id, &f.uri("ipfs://v2"), &Some(hash.clone()));
    f.env.ledger().set_timestamp(3_000);
    f.update("ipfs://v3");

    let history = f.client().list_metadata_revisions(&f.id, &1, &10);
    assert_eq!(history.len(), 3);
    let (v1, v2, v3) = (
        history.get(0).unwrap(),
        history.get(1).unwrap(),
        history.get(2).unwrap(),
    );
    assert_eq!((v1.revision, v1.uri), (1, f.uri("ipfs://v1")));
    assert_eq!(
        (v2.revision, v2.uri, v2.content_hash, v2.updated_at),
        (2, f.uri("ipfs://v2"), Some(hash), 2_000)
    );
    // An update without a hash clears it on the head, but not in history.
    assert_eq!(
        (v3.revision, v3.uri.clone(), v3.content_hash, v3.updated_at),
        (3, f.uri("ipfs://v3"), None, 3_000)
    );
    assert_eq!(f.client().get_agent(&f.id).unwrap().uri, v3.uri);
    assert_eq!(f.client().metadata_revision(&f.id), 3);
}

#[test]
fn update_to_the_same_uri_is_a_new_revision() {
    let f = Fixture::new();
    f.update("ipfs://v1");
    assert_eq!(f.client().metadata_revision(&f.id), 2);
}

#[test]
fn update_emits_v3_event_with_revision() {
    let f = Fixture::new();
    f.update("ipfs://v2");
    let expected = |revision, content_hash| UriUpdated {
        version: URI_UPDATED_EVENT_VERSION,
        owner: f.owner.clone(),
        agent_id: f.id,
        revision,
        content_hash,
    };
    assert_eq!(URI_UPDATED_EVENT_VERSION, 3);
    assert_eq!(
        f.env.events().all().filter_by_contract(&f.contract),
        [expected(2, None).to_xdr(&f.env, &f.contract)]
    );

    let hash = Some(BytesN::from_array(&f.env, &[9u8; 32]));
    f.client()
        .update_uri_with_hash(&f.owner, &f.id, &f.uri("ipfs://v3"), &hash);
    assert_eq!(
        f.env.events().all().filter_by_contract(&f.contract),
        [expected(3, hash).to_xdr(&f.env, &f.contract)]
    );
}

#[test]
fn non_owner_update_records_nothing() {
    let f = Fixture::new();
    let mallory = Address::generate(&f.env);
    assert!(f
        .client()
        .try_update_uri(&mallory, &f.id, &f.uri("ipfs://evil"))
        .is_err());
    assert_eq!(f.env.events().all().filter_by_contract(&f.contract), []);
    assert_eq!(f.client().metadata_revision(&f.id), 1);
    assert_eq!(f.client().get_metadata_revision(&f.id, &2), None);
}

#[test]
fn delegate_with_update_permission_cannot_record_a_revision() {
    let f = Fixture::new();
    let delegate = Address::generate(&f.env);
    f.client().add_delegate(
        &f.owner,
        &f.id,
        &delegate,
        &1_000,
        &agent_identity::PERM_UPDATE_URI,
    );
    assert!(f
        .client()
        .try_update_uri(&delegate, &f.id, &f.uri("ipfs://delegate"))
        .is_err());
    assert_eq!(f.client().metadata_revision(&f.id), 1);
}

#[test]
fn update_requires_the_owners_signature() {
    let f = Fixture::new();
    let uri = f.uri("ipfs://v2");

    // No authorization at all.
    f.env.set_auths(&[]);
    assert!(f.client().try_update_uri(&f.owner, &f.id, &uri).is_err());
    assert_eq!(f.client().metadata_revision(&f.id), 1);

    // Exactly the owner's authorization is sufficient.
    f.client()
        .mock_auths(&[MockAuth {
            address: &f.owner,
            invoke: &MockAuthInvoke {
                contract: &f.contract,
                fn_name: "update_uri",
                args: (f.owner.clone(), f.id, uri.clone()).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .update_uri(&f.owner, &f.id, &uri);
    assert_eq!(f.client().metadata_revision(&f.id), 2);
}

#[test]
fn reads_require_no_authorization() {
    let f = Fixture::new();
    f.env.set_auths(&[]);
    assert_eq!(f.client().metadata_revision(&f.id), 1);
    assert!(f.client().get_metadata_revision(&f.id, &1).is_some());
    assert_eq!(f.client().list_metadata_revisions(&f.id, &1, &1).len(), 1);
}

#[test]
fn rejected_uris_record_nothing() {
    let f = Fixture::new();
    let too_long = "a".repeat(257);
    assert_eq!(
        f.client().try_update_uri(&f.owner, &f.id, &f.uri("")),
        Err(Ok(Error::UriEmpty.into()))
    );
    assert_eq!(
        f.client()
            .try_update_uri(&f.owner, &f.id, &f.uri(&too_long)),
        Err(Ok(Error::UriTooLong.into()))
    );
    assert_eq!(f.client().metadata_revision(&f.id), 1);

    // The longest permitted URI is recorded intact.
    let longest = "a".repeat(256);
    f.update(&longest);
    assert_eq!(
        f.client().get_metadata_revision(&f.id, &2).unwrap().uri,
        f.uri(&longest)
    );
}

#[test]
fn unknown_agents_and_out_of_range_revisions() {
    let f = Fixture::new();
    assert_eq!(f.client().metadata_revision(&99), 0);
    assert_eq!(f.client().get_metadata_revision(&99, &1), None);
    assert_eq!(f.client().list_metadata_revisions(&99, &1, &10).len(), 0);
    assert_eq!(
        f.client()
            .try_update_uri(&f.owner, &99, &f.uri("ipfs://v2")),
        Err(Ok(Error::AgentNotFound.into()))
    );

    assert_eq!(f.client().get_metadata_revision(&f.id, &0), None);
    assert_eq!(f.client().get_metadata_revision(&f.id, &2), None);
    assert_eq!(f.client().get_metadata_revision(&f.id, &u32::MAX), None);
}

#[test]
fn pagination_boundaries() {
    let f = Fixture::new();
    for _ in 0..MAX_REVISION_PAGE_SIZE {
        f.update("ipfs://next");
    }
    let total = MAX_REVISION_PAGE_SIZE + 1;
    let page = |start: u32, limit: u32| {
        let items = f.client().list_metadata_revisions(&f.id, &start, &limit);
        items.iter().map(|r| r.revision).collect::<Vec<u32>>()
    };

    // A full page stops at the limit; the next one starts right after it.
    assert_eq!(
        page(1, MAX_REVISION_PAGE_SIZE),
        (1..=MAX_REVISION_PAGE_SIZE).collect::<Vec<_>>()
    );
    assert_eq!(page(total, MAX_REVISION_PAGE_SIZE), [total]);
    // Zero is an alias for the first revision.
    assert_eq!(page(0, 2), [1, 2]);
    // Past the end is empty rather than an error, including at u32::MAX.
    assert!(page(total + 1, 5).is_empty());
    assert!(page(u32::MAX, MAX_REVISION_PAGE_SIZE).is_empty());

    for limit in [0, MAX_REVISION_PAGE_SIZE + 1] {
        assert_eq!(
            f.client().try_list_metadata_revisions(&f.id, &1, &limit),
            Err(Ok(Error::InvalidPageSize.into()))
        );
    }
}

#[test]
fn histories_are_isolated_per_agent() {
    let f = Fixture::new();
    let bob = Address::generate(&f.env);
    let bob_id = f.client().register(&bob, &f.uri("ipfs://bob"));
    f.update("ipfs://v2");
    assert_eq!(f.client().metadata_revision(&f.id), 2);
    assert_eq!(f.client().metadata_revision(&bob_id), 1);
}

#[test]
fn history_continues_across_ownership_transfer() {
    let f = Fixture::new();
    let bob = Address::generate(&f.env);
    f.client().propose_owner(&f.owner, &f.id, &bob);
    f.client().accept_owner(&bob, &f.id);
    // A transfer is not a metadata change.
    assert_eq!(f.client().metadata_revision(&f.id), 1);

    assert!(f
        .client()
        .try_update_uri(&f.owner, &f.id, &f.uri("ipfs://stale"))
        .is_err());
    f.client().update_uri(&bob, &f.id, &f.uri("ipfs://v2"));

    let history = f.client().list_metadata_revisions(&f.id, &1, &10);
    assert_eq!(history.len(), 2);
    assert_eq!(history.get(0).unwrap().updated_by, f.owner);
    assert_eq!(history.get(1).unwrap().updated_by, bob);
}

#[test]
fn history_survives_deregistration_and_is_not_inherited() {
    let f = Fixture::new();
    f.update("ipfs://v2");
    f.client().deregister(&f.owner, &f.id);

    assert_eq!(f.client().get_agent(&f.id), None);
    assert_eq!(f.client().metadata_revision(&f.id), 2);
    assert_eq!(f.client().list_metadata_revisions(&f.id, &1, &10).len(), 2);
    assert!(f
        .client()
        .try_update_uri(&f.owner, &f.id, &f.uri("ipfs://v3"))
        .is_err());

    let new_id = f.client().register(&f.owner, &f.uri("ipfs://again"));
    assert_ne!(new_id, f.id);
    assert_eq!(f.client().metadata_revision(&new_id), 1);
}

#[test]
fn agent_without_tracked_history_starts_at_revision_one() {
    let f = Fixture::new();
    f.set_counter(None);
    assert_eq!(f.client().metadata_revision(&f.id), 0);
    f.update("ipfs://first-tracked");
    assert_eq!(f.client().metadata_revision(&f.id), 1);
}

#[test]
fn revision_counter_does_not_wrap() {
    let f = Fixture::new();
    f.set_counter(Some(u32::MAX - 1));
    f.update("ipfs://last");
    assert_eq!(f.client().metadata_revision(&f.id), u32::MAX);
    // Reading the very last revision must not overflow the page loop.
    let last = f.client().list_metadata_revisions(&f.id, &u32::MAX, &50);
    assert_eq!(last.len(), 1);

    assert_eq!(
        f.client()
            .try_update_uri(&f.owner, &f.id, &f.uri("ipfs://overflow")),
        Err(Ok(Error::RevisionOverflow.into()))
    );
    assert_eq!(
        f.client().get_agent(&f.id).unwrap().uri,
        f.uri("ipfs://last")
    );
}
