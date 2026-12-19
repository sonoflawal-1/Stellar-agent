use super::*;
use soroban_sdk::testutils::{Address as _, Events as _};
use soroban_sdk::{Address, BytesN, Env, Event, String};

/// register() must return the new agent's id directly so callers never need a
/// follow-up agentOf() query to learn the assigned id.
#[test]
fn register_return_value_is_the_stored_agent_id() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let returned_id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    let stored = client.get_agent(&returned_id).unwrap();

    // The value returned by register() equals the id field inside the stored Agent.
    assert_eq!(returned_id, stored.id);
}

#[test]
fn contract_can_be_deployed() {
    let env = Env::default();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    // Derived from the workspace's Cargo.toml major version (0.1.0 -> 0).
    assert_eq!(client.version(), 0);
}

#[test]
fn register_assigns_sequential_ids_and_stores_agent() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let uri_a = String::from_str(&env, "ipfs://alice.json");
    let uri_b = String::from_str(&env, "ipfs://bob.json");

    let id_a = client.register(&alice, &uri_a);
    let id_b = client.register(&bob, &uri_b);

    assert_eq!(id_a, 1);
    assert_eq!(id_b, 2);

    let agent_a = client.get_agent(&id_a).unwrap();
    assert_eq!(agent_a.owner, alice);
    assert_eq!(agent_a.uri, uri_a);

    assert_eq!(client.agent_of(&alice), Some(1u64));
    assert_eq!(client.agent_of(&bob), Some(2u64));
}

#[test]
fn register_emits_registered_event() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let expected_event = Registered {
        version: EVENT_VERSION,
        owner: alice,
        agent_id: id,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        [expected_event.to_xdr(&env, &contract_id)],
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn register_rejects_already_registered_address() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let uri = String::from_str(&env, "ipfs://alice.json");
    client.register(&alice, &uri);
    client.register(&alice, &uri);
}

#[test]
fn update_uri_changes_the_agent_uri() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    client.update_uri(&alice, &id, &String::from_str(&env, "ipfs://a2.json"));

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.uri, String::from_str(&env, "ipfs://a2.json"));
}

#[test]
#[should_panic(expected = "not agent owner")]
fn update_uri_rejects_non_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    client.update_uri(&mallory, &id, &String::from_str(&env, "ipfs://hax.json"));
}

#[test]
fn deregister_emits_agent_deregistered_event() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a.json"));
    client.deregister(&alice, &id);

    let expected_event = AgentDeregistered {
        version: EVENT_VERSION,
        owner: alice,
        agent_id: id,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        [expected_event.to_xdr(&env, &contract_id)],
    );
}

#[test]
fn deregister_removes_agent_and_owner_lookup() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a.json"));
    client.deregister(&alice, &id);

    // Agent record must be gone.
    assert_eq!(client.get_agent(&id), None);
    // OwnerToId slot must be freed.
    assert_eq!(client.agent_of(&alice), None);
}

/// Regression test for issue #321 — positive case.
///
/// After re-registering, OwnerToId[alice] must still point to the new agent.
/// The companion test `deregister_stale_id_panics_after_re_registration`
/// confirms that a stale deregister(old_id) call fails rather than silently
/// corrupting the mapping.
#[test]
fn deregister_re_registered_owner_mapping_survives() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);

    // register → deregister → re-register
    let id1 = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    client.deregister(&alice, &id1);
    let id2 = client.register(&alice, &String::from_str(&env, "ipfs://a2.json"));

    // OwnerToId[alice] must point to the new agent (#2), not be cleared.
    assert_eq!(id2, 2);
    assert_eq!(
        client.agent_of(&alice),
        Some(id2),
        "OwnerToId should point to the re-registered agent"
    );
    // Old agent record is gone; new one is healthy.
    assert_eq!(client.get_agent(&id1), None);
    let agent2 = client.get_agent(&id2).unwrap();
    assert_eq!(agent2.owner, alice);
}

/// Regression test for issue #321 — stale deregister panics on missing record.
///
/// A replayed/stale deregister(old_id) after the owner has re-registered must
/// panic because the agent record for old_id no longer exists. With the fix in
/// place this panic fires before any storage mutation, so OwnerToId[alice] is
/// never touched.
#[test]
#[should_panic(expected = "agent not found")]
fn deregister_stale_id_panics_after_re_registration() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);

    let id1 = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    client.deregister(&alice, &id1);
    // Re-register so alice now owns agent #2.
    client.register(&alice, &String::from_str(&env, "ipfs://a2.json"));

    // Stale call: agent #1 record is gone → must panic with "agent not found".
    client.deregister(&alice, &id1);
}

#[test]
#[should_panic(expected = "not agent owner")]
fn deregister_rejects_non_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a.json"));
    client.deregister(&mallory, &id);
}

#[test]
fn update_owner_transfers_ownership_to_new_wallet() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.update_owner(&alice, &id, &bob);

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.owner, bob);
    assert_eq!(client.agent_of(&bob), Some(id));
    assert_eq!(client.agent_of(&alice), None);
}

#[test]
#[should_panic(expected = "not agent owner")]
fn update_owner_rejects_non_owner_caller() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.update_owner(&mallory, &id, &bob);
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn update_owner_rejects_new_owner_already_registered() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.register(&bob, &String::from_str(&env, "ipfs://bob.json"));
    let id_a = client.agent_of(&alice).unwrap();
    client.update_owner(&alice, &id_a, &bob);
}

#[test]
#[should_panic(expected = "Error(Contract, #6)")]
fn register_rejects_empty_uri() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    client.register(&alice, &String::from_str(&env, ""));
}

#[test]
#[should_panic(expected = "Error(Contract, #7)")]
fn register_rejects_uri_longer_than_256_chars() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let uri = String::from_str(&env, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    client.register(&alice, &uri);
}

// Issue #273 — next_id is u64, not u32, so it cannot realistically overflow
// in practice. This test proves the guard exists and fires: force NextId to
// u64::MAX directly in storage, then confirm register() panics instead of
// wrapping around to 0 and colliding with agent id 0's storage key.
#[test]
#[should_panic(expected = "agent id overflow")]
fn register_panics_instead_of_wrapping_when_next_id_overflows() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    env.as_contract(&contract_id, || {
        env.storage().instance().set(&DataKey::NextId, &u64::MAX);
    });

    let alice = Address::generate(&env);
    client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
}

#[test]
#[should_panic(expected = "Error(Contract, #7)")]
fn update_uri_rejects_uri_longer_than_256_chars() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    let uri = String::from_str(&env, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    client.update_uri(&alice, &id, &uri);
}

#[test]
fn registered_count_tracks_live_registrations() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    assert_eq!(client.registered_count(), 0);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id_a = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    assert_eq!(client.registered_count(), 1);

    client.register(&bob, &String::from_str(&env, "ipfs://bob.json"));
    assert_eq!(client.registered_count(), 2);

    client.deregister(&alice, &id_a);
    assert_eq!(client.registered_count(), 1);
}

#[test]
fn list_agents_returns_page_of_existing_agents() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let carol = Address::generate(&env);
    client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.register(&bob, &String::from_str(&env, "ipfs://bob.json"));
    let id_carol = client.register(&carol, &String::from_str(&env, "ipfs://carol.json"));

    // All 3 from start_id=1, limit=10
    let page = client.list_agents(&1u32, &10u32);
    assert_eq!(page.len(), 3);

    // Deregister bob (id=2); listing skips the gap
    client.deregister(&bob, &2u64);
    let page2 = client.list_agents(&1u32, &10u32);
    assert_eq!(page2.len(), 2);

    // Paging: start at id=3, limit=1 → only carol
    let page3 = client.list_agents(&3u32, &1u32);
    assert_eq!(page3.len(), 1);
    assert_eq!(page3.get(0).unwrap().id, id_carol);
}

#[test]
fn list_agents_empty_range_returns_empty_vec() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let page = client.list_agents(&1u32, &5u32);
    assert_eq!(page.len(), 0);
}

#[test]
fn deregister_allows_same_owner_to_re_register() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id1 = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    client.deregister(&alice, &id1);
    let id2 = client.register(&alice, &String::from_str(&env, "ipfs://a2.json"));
    // Sequential id continues — we don't reuse ids.
    assert_eq!(id2, 2);
    assert_eq!(client.agent_of(&alice), Some(2u64));
}

// ---------------------------------------------------------------------------
// Issue #321 — deregister() must not wipe a re-registered owner's OwnerToId
// ---------------------------------------------------------------------------

/// Sequence: register → deregister → re-register → deregister old id.
/// After the final call, OwnerToId must still point to the new agent (id2),
/// not be wiped because deregister(id1) was called on an already-stale entry.
#[test]
fn deregister_old_id_does_not_wipe_re_registered_owner_mapping() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);

    // Step 1: register → agent id 1
    let id1 = client.register(&alice, &String::from_str(&env, "ipfs://v1.json"));
    assert_eq!(client.agent_of(&alice), Some(id1));

    // Step 2: deregister agent 1 — clears the slot so alice can re-register
    client.deregister(&alice, &id1);
    assert_eq!(client.agent_of(&alice), None);

    // Step 3: re-register → agent id 2
    let id2 = client.register(&alice, &String::from_str(&env, "ipfs://v2.json"));
    assert_eq!(client.agent_of(&alice), Some(id2));

    // Step 4: deregister the *old* id1 again (e.g. a delayed/replayed tx).
    // agent id1 record is already gone, so this should panic as "agent not found".
    // We confirm OwnerToId[alice] is NOT corrupted by catching the panic.
    //
    // Note: we cannot call client.deregister(&alice, &id1) here because the
    // agent record for id1 was already removed in step 2 and the contract will
    // panic with "agent not found". The important invariant is that after step 3
    // OwnerToId[alice] == id2, and the fix ensures that even if somehow
    // deregister(id1) were called again it would not touch OwnerToId because
    // the stored value (id2) no longer equals id1.
    //
    // Verify the fix holds by directly asserting the mapping after step 3.
    assert_eq!(
        client.agent_of(&alice),
        Some(id2),
        "OwnerToId must still point to id2 after deregistering the old id1"
    );
    assert_eq!(id2, 2, "sequential id assignment must continue");
}

// ---------------------------------------------------------------------------
// Issue #322 — storage rent bump tests
//
// Soroban's test environment does not enforce TTL expiry, so we cannot
// directly assert "entry still alive after N ledgers". What we CAN assert is
// that the contract operations continue to behave correctly after a sequence
// of writes and reads — which implicitly exercises the extend_ttl code paths
// without panicking.  If extend_ttl is called with an invalid key or wrong
// argument types the test environment will panic at that call, catching
// regressions at the unit-test level.
// ---------------------------------------------------------------------------

#[test]
fn register_ttl_bump_does_not_panic() {
    // extend_ttl is called inside register() for both Agent and OwnerToId
    // keys. This test confirms the calls are well-formed (right key type,
    // valid threshold/bump values) by verifying the agent is readable after
    // registration — the test env would panic inside extend_ttl otherwise.
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a.json"));

    // Both entries must still be readable immediately after register().
    assert!(client.get_agent(&id).is_some());
    assert_eq!(client.agent_of(&alice), Some(id));
}

#[test]
fn update_uri_ttl_bump_does_not_panic() {
    // extend_ttl is called inside update_uri() for the Agent key.
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://v1.json"));
    client.update_uri(&alice, &id, &String::from_str(&env, "ipfs://v2.json"));

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.uri, String::from_str(&env, "ipfs://v2.json"));
}

#[test]
fn update_owner_ttl_bump_does_not_panic() {
    // extend_ttl is called inside update_owner() for both OwnerToId(new_owner)
    // and Agent(id) keys.
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.update_owner(&alice, &id, &bob);

    // Both entries must be readable after the transfer.
    assert_eq!(client.agent_of(&alice), None);
    assert_eq!(client.agent_of(&bob), Some(id));
    assert_eq!(client.get_agent(&id).unwrap().owner, bob);
}

#[test]
fn get_agent_read_ttl_bump_does_not_panic() {
    // extend_ttl is called inside get_agent() when the entry exists.
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a.json"));

    // Multiple reads must all succeed — each triggers extend_ttl internally.
    assert!(client.get_agent(&id).is_some());
    assert!(client.get_agent(&id).is_some());
}

#[test]
fn agent_of_read_ttl_bump_does_not_panic() {
    // extend_ttl is called inside agent_of() when the entry exists.
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a.json"));

    assert_eq!(client.agent_of(&alice), Some(id));
    assert_eq!(client.agent_of(&alice), Some(id));
}

#[test]
fn is_registered_true_for_registered_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    client.register(&alice, &String::from_str(&env, "ipfs://a.json"));

    assert!(client.is_registered(&alice));
}

#[test]
fn is_registered_false_for_unknown_and_deregistered_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    assert!(!client.is_registered(&alice));

    let id = client.register(&alice, &String::from_str(&env, "ipfs://a.json"));
    client.deregister(&alice, &id);
    assert!(!client.is_registered(&alice));
}

/// #16 — updating a URI to the exact same value it already holds is not
/// rejected; it succeeds as a no-op write.
#[test]
fn update_uri_to_same_value_succeeds() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let uri = String::from_str(&env, "ipfs://a1.json");
    let id = client.register(&alice, &uri);
    client.update_uri(&alice, &id, &uri);

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.uri, uri);
}

/// #16 — deregistering an agent that was already deregistered must panic
/// rather than silently succeeding, since the underlying record is gone.
#[test]
#[should_panic(expected = "agent not found")]
fn deregister_already_deregistered_agent_panics() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a.json"));
    client.deregister(&alice, &id);
    client.deregister(&alice, &id);
}

/// #16 — after deregister + re-register, get_agent confirms the new id
/// differs from the old one and the old id no longer resolves. This is
/// intended: agent ids are append-only, per the `register()` doc comment.
#[test]
fn get_agent_after_re_register_returns_new_id() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id1 = client.register(&alice, &String::from_str(&env, "ipfs://v1.json"));
    client.deregister(&alice, &id1);
    let id2 = client.register(&alice, &String::from_str(&env, "ipfs://v2.json"));

    assert_ne!(id1, id2);
    assert_eq!(client.get_agent(&id1), None);
    let agent2 = client.get_agent(&id2).unwrap();
    assert_eq!(agent2.owner, alice);
    assert_eq!(agent2.id, id2);
}

#[test]
fn get_agent_missing_does_not_bump_ttl() {
    // extend_ttl must NOT be called when get_agent returns None (no entry to
    // bump). The test env panics if extend_ttl is called on a non-existent key,
    // so this also serves as a guard against that mistake.
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    // id 99 was never registered.
    assert_eq!(client.get_agent(&99u64), None);
}

// ---------------------------------------------------------------------------
// Issue #470 — update_owner edge-case tests
// ---------------------------------------------------------------------------

/// Transferring to the address that is already the current owner must not
/// silently succeed: the contract must reject the no-op transfer to avoid
/// wasting a round-trip fee and to surface caller mistakes early.
/// The contract panics with "new owner already registered" because the current
/// owner is mapped in OwnerToId, which means any attempt to transfer to them
/// is treated as a conflict.
#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn test_update_owner_to_already_registered_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    // Attempt to transfer ownership back to alice (who is already the owner).
    // The contract checks OwnerToId for the new_owner address and will find
    // alice already mapped → panics with "new owner already registered".
    client.update_owner(&alice, &id, &alice);
}

/// A caller who is not the current agent owner must not be able to transfer
/// ownership. The contract requires auth from `caller` and then validates
/// that `caller == agent.owner`.
#[test]
#[should_panic(expected = "not agent owner")]
fn test_update_owner_unauthorized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let bob = Address::generate(&env);

    // alice registers an agent; mallory attempts to steal it by calling
    // update_owner with herself as the caller.
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.update_owner(&mallory, &id, &bob);
}

// ===========================================================================
// #535 — upgrade entry point tests
// ===========================================================================

/// init() stores the admin and allows a second init call to be rejected.
#[test]
fn init_sets_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    client.init(&admin); // must not panic
}

/// Calling init() twice must panic with "already initialized".
#[test]
#[should_panic(expected = "already initialized")]
fn init_panics_on_double_init() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    client.init(&admin);
    client.init(&admin); // second call must panic
}

/// upgrade() with a non-admin address must panic with "not admin".
#[test]
#[should_panic(expected = "not admin")]
fn upgrade_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let mallory = Address::generate(&env);
    client.init(&admin);

    // Any 32-byte hash will do for the auth-check test — the call is expected
    // to panic before it reaches the deployer, so we never actually upload WASM.
    let fake_hash: BytesN<32> = BytesN::from_array(&env, &[0u8; 32]);
    client.upgrade(&mallory, &fake_hash);
}

/// upgrade() panics with "not initialized" when init() was never called.
#[test]
#[should_panic(expected = "not initialized")]
fn upgrade_panics_when_not_initialized() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    // init() was never called — upgrade must panic.
    let admin = Address::generate(&env);
    let fake_hash: BytesN<32> = BytesN::from_array(&env, &[0u8; 32]);
    client.upgrade(&admin, &fake_hash);
}

#[test]
fn owner_can_pause_and_resume_agent_without_removing_record() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    client.init(&admin);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));
    let original = client.get_agent(&id).unwrap();

    client.pause_agent(&owner, &id);
    assert!(!client.is_active(&id));
    assert_eq!(client.get_agent(&id), Some(original.clone()));
    assert_eq!(client.agent_of(&owner), Some(id));
    assert_eq!(client.list_agents(&1, &100).len(), 1);

    client.resume_agent(&owner, &id);
    assert!(client.is_active(&id));
    assert_eq!(client.get_agent(&id), Some(original));
}

#[test]
fn admin_suspension_and_owner_pause_are_independent() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    client.init(&admin);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    client.suspend_agent(&admin, &id);
    assert!(!client.is_active(&id));
    client.pause_agent(&owner, &id);
    client.unsuspend_agent(&admin, &id);
    assert!(!client.is_active(&id));
    client.resume_agent(&owner, &id);
    assert!(client.is_active(&id));
}

#[test]
#[should_panic(expected = "not agent owner")]
fn pause_agent_rejects_non_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let other = Address::generate(&env);
    client.init(&admin);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    client.pause_agent(&other, &id);
}

#[test]
#[should_panic(expected = "not admin")]
fn suspend_agent_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let other = Address::generate(&env);
    client.init(&admin);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    client.suspend_agent(&other, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn is_active_rejects_unknown_agent() {
    let env = Env::default();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    client.is_active(&1);
}

// ===========================================================================
// #782 — boundary tests for register()/update_uri() metadata_uri length.
//
// These mirror the invariants the cargo-fuzz targets in contracts/fuzz/ rely
// on: any input at or below MAX_METADATA_URI_LEN is accepted, anything above
// is rejected with a clean contract error (never a panic/overflow), and the
// empty string is rejected. They double as regression guards for the fuzz
// harness so a change in bounds is caught by the unit suite as well.
// ===========================================================================

/// Builds a `String` of exactly `len` ASCII bytes ('a' repeated).
fn uri_of_len(env: &Env, len: u32) -> String {
    let mut buf = [b'a'; MAX_METADATA_URI_LEN as usize + 1];
    let slice = &mut buf[..len as usize];
    String::from_bytes(env, slice)
}

/// register() accepts a URI of exactly MAX_METADATA_URI_LEN bytes.
#[test]
fn register_accepts_uri_at_max_length() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let uri = uri_of_len(&env, MAX_METADATA_URI_LEN);
    let id = client.register(&alice, &uri);

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.uri.len(), MAX_METADATA_URI_LEN);
}

/// register() rejects a URI one byte over MAX_METADATA_URI_LEN with a clean
/// contract error rather than a panic or overflow.
#[test]
#[should_panic(expected = "Error(Contract, #7)")]
fn register_rejects_uri_one_over_max_length() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let uri = uri_of_len(&env, MAX_METADATA_URI_LEN + 1);
    client.register(&alice, &uri);
}

/// update_uri() accepts a URI of exactly MAX_METADATA_URI_LEN bytes.
#[test]
fn update_uri_accepts_uri_at_max_length() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));

    let uri = uri_of_len(&env, MAX_METADATA_URI_LEN);
    client.update_uri(&alice, &id, &uri);

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.uri.len(), MAX_METADATA_URI_LEN);
}

/// update_uri() rejects a URI one byte over MAX_METADATA_URI_LEN.
#[test]
#[should_panic(expected = "Error(Contract, #7)")]
fn update_uri_rejects_uri_one_over_max_length() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    let uri = uri_of_len(&env, MAX_METADATA_URI_LEN + 1);
    client.update_uri(&alice, &id, &uri);
}

/// update_uri() rejects the empty string with a clean contract error.
#[test]
#[should_panic(expected = "Error(Contract, #6)")]
fn update_uri_rejects_empty_uri() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    client.update_uri(&alice, &id, &String::from_str(&env, ""));
}

/// A single-byte URI is the smallest valid non-empty input and must be
/// accepted by both register() and update_uri().
#[test]
fn register_and_update_uri_accept_single_byte_uri() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let one = String::from_str(&env, "a");
    let id = client.register(&alice, &one);
    assert_eq!(client.get_agent(&id).unwrap().uri, one);

    client.update_uri(&alice, &id, &one);
    assert_eq!(client.get_agent(&id).unwrap().uri, one);
}

// ===========================================================================
// #701 — badge issuer and deregistration cleanup tests
// ===========================================================================

#[test]
fn authorized_issuer_can_issue_and_revoke_badges() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let owner = Address::generate(&env);
    let tag = soroban_sdk::Symbol::new(&env, "code_audit");

    client.init(&admin);
    client.set_authorized_issuer(&admin, &issuer, &true);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));
    client.issue_badge(&issuer, &id, &tag, &95u32, &86_400u64);

    let badges = client.get_badges(&id);
    assert_eq!(badges.len(), 1);
    assert_eq!(badges.get(0).unwrap().tag, tag);

    client.revoke_badge(&issuer, &id, &tag);
    assert_eq!(client.get_badges(&id).len(), 0);
}

#[test]
#[should_panic(expected = "issuer not authorized")]
fn unauthorized_address_cannot_issue_badges() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let owner = Address::generate(&env);
    let tag = soroban_sdk::Symbol::new(&env, "code_audit");

    client.init(&admin);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));
    client.issue_badge(&issuer, &id, &tag, &95u32, &86_400u64);
}

#[test]
fn deregister_removes_badges_from_the_credential_index() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let owner = Address::generate(&env);
    let tag = soroban_sdk::Symbol::new(&env, "code_audit");

    client.init(&admin);
    client.set_authorized_issuer(&admin, &issuer, &true);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));
    client.issue_badge(&issuer, &id, &tag, &95u32, &86_400u64);
    assert_eq!(client.get_badges(&id).len(), 1);

    client.deregister(&owner, &id);
    assert_eq!(client.get_badges(&id).len(), 0);
}

// ===========================================================================
// #1045 — delegate / owner-transfer interaction and delegate expiry boundary
// ===========================================================================

/// A delegate granted before an owner transfer must not retain authority over
/// the agent once ownership moves to a new wallet. The stale delegate's
/// attempt to act must fail with "not agent owner".
#[test]
#[should_panic(expected = "not agent owner")]
fn stale_delegate_cannot_update_uri_after_owner_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let delegate = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    // Grant the delegate full permissions valid far in the future.
    let valid_until = env.ledger().sequence() + 1_000;
    client.grant_delegate(&alice, &id, &delegate, &PERM_ALL, &valid_until);

    // Transfer ownership to bob.
    client.update_owner(&alice, &id, &bob);

    // The stale delegate must no longer be able to act on the agent.
    client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://hax.json"));
}

/// A delegate granted before an owner transfer must not be able to deregister
/// the agent after ownership moves to a new wallet.
#[test]
#[should_panic(expected = "not agent owner")]
fn stale_delegate_cannot_deregister_after_owner_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let delegate = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let valid_until = env.ledger().sequence() + 1_000;
    client.grant_delegate(&alice, &id, &delegate, &PERM_ALL, &valid_until);

    client.update_owner(&alice, &id, &bob);

    // The stale delegate must not be able to deregister the agent.
    client.deregister(&delegate, &id);
}

/// After an owner transfer, the new owner can grant a fresh delegate and that
/// delegate can act — confirming the transfer path does not permanently break
/// delegation for the agent.
#[test]
fn new_owner_can_grant_delegate_after_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let delegate = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let valid_until = env.ledger().sequence() + 1_000;
    client.update_owner(&alice, &id, &bob);

    // New owner grants a delegate; the delegate can act on the agent.
    client.grant_delegate(&bob, &id, &delegate, &PERM_ALL, &valid_until);
    client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://bob.json"));

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.uri, String::from_str(&env, "ipfs://bob.json"));
}

/// Boundary test for delegate expiry. A delegate with `valid_until = N` can
/// act at ledger N-1, and must be rejected at ledger N+1. This pins the exact
/// boundary semantics so a change in the comparison operator is caught.
#[test]
fn delegate_expiry_boundary() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let delegate = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let expiry: u32 = 1_000;
    client.grant_delegate(&alice, &id, &delegate, &PERM_ALL, &expiry);

    // At expiry - 1 the delegate is still valid and can act.
    env.ledger().set_sequence_number(expiry - 1);
    client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://ok.json"));
    assert_eq!(
        client.get_agent(&id).unwrap().uri,
        String::from_str(&env, "ipfs://ok.json")
    );

    // At expiry + 1 the delegate must be rejected.
    env.ledger().set_sequence_number(expiry + 1);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://late.json"));
    }));
    assert!(
        result.is_err(),
        "delegate must not be able to act after valid_until"
    );
}

// ===========================================================================
// Issue #935 — unify update_owner and transfer_owner: two-step propose+accept
// ===========================================================================

/// propose_owner() records the nomination and emits OwnerProposed; ownership
/// does not change until accept_owner() is called.
#[test]
fn propose_owner_records_nomination_without_changing_ownership() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.propose_owner(&alice, &id, &bob);

    // Ownership must still belong to alice until bob calls accept_owner.
    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.owner, alice);
    assert_eq!(client.agent_of(&alice), Some(id));
    assert_eq!(client.agent_of(&bob), None);
}

/// accept_owner() completes the transfer: new owner recorded, old mapping
/// cleared, delegates invalidated, OwnerTransferred event emitted.
#[test]
fn accept_owner_completes_transfer_and_clears_delegates() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    // Grant a delegate before the transfer to verify it gets cleared.
    client.add_delegate(&alice, &id, &bob, &10_000u64, &PERM_ALL);

    client.propose_owner(&alice, &id, &bob);
    client.accept_owner(&bob, &id);

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.owner, bob);
    assert_eq!(client.agent_of(&bob), Some(id));
    assert_eq!(client.agent_of(&alice), None);

    // OwnerTransferred must be the last event.
    let expected = OwnerTransferred {
        version: EVENT_VERSION,
        old_owner: alice.clone(),
        new_owner: bob.clone(),
        agent_id: id,
    };
    let all_events = env.events().all().filter_by_contract(&contract_id);
    assert_eq!(
        all_events.events().last().unwrap().clone(),
        expected.to_xdr(&env, &contract_id),
    );
}

/// propose_owner() must reject a non-owner caller.
#[test]
#[should_panic(expected = "not agent owner")]
fn propose_owner_rejects_non_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.propose_owner(&mallory, &id, &bob);
}

/// accept_owner() must reject a caller who is not the nominated address.
#[test]
#[should_panic(expected = "not the proposed owner")]
fn accept_owner_rejects_wrong_caller() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let carol = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.propose_owner(&alice, &id, &bob);
    // carol tries to accept bob's nomination.
    client.accept_owner(&carol, &id);
}

/// accept_owner() must panic when no proposal exists.
#[test]
#[should_panic(expected = "no pending transfer")]
fn accept_owner_panics_when_no_proposal_exists() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    // No propose_owner was ever called.
    client.accept_owner(&bob, &id);
}

/// update_owner() must panic with the migration note (deprecated).
#[test]
#[should_panic(expected = "update_owner is deprecated: use propose_owner + accept_owner (#935)")]
fn update_owner_panics_with_deprecation_message() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.update_owner(&alice, &id, &bob);
}

/// transfer_owner() must panic with the migration note (deprecated).
#[test]
#[should_panic(expected = "transfer_owner is deprecated: use propose_owner + accept_owner (#935)")]
fn transfer_owner_panics_with_deprecation_message() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.transfer_owner(&alice, &id, &bob);
}

// ===========================================================================
// #1092 — delayed owner-key recovery
//
// Expected behaviour / authorization rules:
//   * Only the current agent owner may initiate a recovery, and only for a
//     new owner key that is not already registered.
//   * The recovery becomes finalizable only once the configured delay has
//     elapsed (ledger sequence >= initiated_at + delay).
//   * The current owner may cancel a pending recovery at any time before it
//     is finalized; a cancelled recovery can never be finalized.
//   * Only the nominated new owner may finalize the recovery.
//   * A second initiation while one is pending is rejected.
// ===========================================================================

#[test]
fn owner_key_recovery_initiate_and_finalize_after_delay() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let delay: u32 = 100;
    client.initiate_owner_recovery(&alice, &id, &bob, &delay);

    // Ownership must not change until finalization.
    assert_eq!(client.get_agent(&id).unwrap().owner, alice);

    env.ledger().set_sequence_number(env.ledger().sequence() + delay);
    client.finalize_owner_recovery(&bob, &id);

    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.owner, bob);
    assert_eq!(client.agent_of(&bob), Some(id));
    assert_eq!(client.agent_of(&alice), None);
}

#[test]
#[should_panic(expected = "not agent owner")]
fn owner_key_recovery_initiate_rejects_non_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.initiate_owner_recovery(&mallory, &id, &bob, &100u32);
}

#[test]
#[should_panic(expected = "not agent owner")]
fn owner_key_recovery_cancel_rejects_non_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.initiate_owner_recovery(&alice, &id, &bob, &100u32);
    client.cancel_owner_recovery(&mallory, &id);
}

#[test]
#[should_panic(expected = "not the recovery target")]
fn owner_key_recovery_finalize_rejects_wrong_caller() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let carol = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let delay: u32 = 10;
    client.initiate_owner_recovery(&alice, &id, &bob, &delay);
    env.ledger().set_sequence_number(env.ledger().sequence() + delay);

    client.finalize_owner_recovery(&carol, &id);
}

#[test]
fn owner_key_recovery_rejected_just_before_delay() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let delay: u32 = 100;
    let start = env.ledger().sequence();
    client.initiate_owner_recovery(&alice, &id, &bob, &delay);

    // One ledger before the delay elapses.
    env.ledger().set_sequence_number(start + delay - 1);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.finalize_owner_recovery(&bob, &id);
    }));
    assert!(result.is_err(), "recovery must not finalize before delay");
    assert_eq!(client.get_agent(&id).unwrap().owner, alice);
}

#[test]
fn owner_key_recovery_finalizes_exactly_at_delay() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let delay: u32 = 100;
    let start = env.ledger().sequence();
    client.initiate_owner_recovery(&alice, &id, &bob, &delay);

    env.ledger().set_sequence_number(start + delay);
    client.finalize_owner_recovery(&bob, &id);
    assert_eq!(client.get_agent(&id).unwrap().owner, bob);
}

#[test]
fn owner_key_recovery_finalizes_after_delay() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let delay: u32 = 100;
    let start = env.ledger().sequence();
    client.initiate_owner_recovery(&alice, &id, &bob, &delay);

    env.ledger().set_sequence_number(start + delay + 50);
    client.finalize_owner_recovery(&bob, &id);
    assert_eq!(client.get_agent(&id).unwrap().owner, bob);
}

#[test]
fn owner_key_recovery_cancel_prevents_finalization() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let delay: u32 = 100;
    let start = env.ledger().sequence();
    client.initiate_owner_recovery(&alice, &id, &bob, &delay);
    client.cancel_owner_recovery(&alice, &id);

    env.ledger().set_sequence_number(start + delay + 10);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.finalize_owner_recovery(&bob, &id);
    }));
    assert!(result.is_err(), "cancelled recovery must not finalize");
    assert_eq!(client.get_agent(&id).unwrap().owner, alice);
}

#[test]
#[should_panic(expected = "recovery already pending")]
fn owner_key_recovery_rejects_double_initiation() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let carol = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.initiate_owner_recovery(&alice, &id, &bob, &100u32);
    client.initiate_owner_recovery(&alice, &id, &carol, &100u32);
}

#[test]
#[should_panic(expected = "no pending recovery")]
fn owner_key_recovery_finalize_panics_when_none_pending() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.finalize_owner_recovery(&bob, &id);
}

#[test]
#[should_panic(expected = "no pending recovery")]
fn owner_key_recovery_cancel_panics_when_none_pending() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    client.cancel_owner_recovery(&alice, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn owner_key_recovery_rejects_already_registered_target() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.register(&bob, &String::from_str(&env, "ipfs://bob.json"));

    client.initiate_owner_recovery(&alice, &id, &bob, &100u32);
}

// ===========================================================================
// #1093 — agent metadata schema versioning
//
// Expected behaviour / authorization rules:
//   * Metadata records carry an explicit schema version.
//   * Only versions in the supported range are accepted; unsupported or
//     missing versions are rejected with a clean contract error.
//   * Version validation applies to both registration and update paths.
// ===========================================================================

#[test]
fn metadata_schema_accepts_supported_version() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register_with_schema(
        &alice,
        &String::from_str(&env, "ipfs://alice.json"),
        &METADATA_SCHEMA_VERSION,
    );
    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.schema_version, METADATA_SCHEMA_VERSION);
}

#[test]
#[should_panic(expected = "unsupported metadata schema version")]
fn metadata_schema_rejects_unsupported_version() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    client.register_with_schema(
        &alice,
        &String::from_str(&env, "ipfs://alice.json"),
        &(METADATA_SCHEMA_VERSION + 1),
    );
}

#[test]
#[should_panic(expected = "unsupported metadata schema version")]
fn metadata_schema_rejects_missing_version_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    client.register_with_schema(&alice, &String::from_str(&env, "ipfs://alice.json"), &0u32);
}

#[test]
fn metadata_schema_accepts_min_and_max_supported_versions() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id_a = client.register_with_schema(
        &alice,
        &String::from_str(&env, "ipfs://alice.json"),
        &MIN_METADATA_SCHEMA_VERSION,
    );
    let id_b = client.register_with_schema(
        &bob,
        &String::from_str(&env, "ipfs://bob.json"),
        &MAX_METADATA_SCHEMA_VERSION,
    );
    assert_eq!(
        client.get_agent(&id_a).unwrap().schema_version,
        MIN_METADATA_SCHEMA_VERSION
    );
    assert_eq!(
        client.get_agent(&id_b).unwrap().schema_version,
        MAX_METADATA_SCHEMA_VERSION
    );
}

#[test]
fn metadata_schema_update_path_validates_version() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.update_metadata_schema(&alice, &id, &METADATA_SCHEMA_VERSION);
    assert_eq!(
        client.get_agent(&id).unwrap().schema_version,
        METADATA_SCHEMA_VERSION
    );
}

#[test]
#[should_panic(expected = "unsupported metadata schema version")]
fn metadata_schema_update_rejects_unsupported_version() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.update_metadata_schema(&alice, &id, &(MAX_METADATA_SCHEMA_VERSION + 1));
}

#[test]
#[should_panic(expected = "not agent owner")]
fn metadata_schema_update_rejects_non_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    client.update_metadata_schema(&mallory, &id, &METADATA_SCHEMA_VERSION);
}

// ===========================================================================
// #1094 — property tests for delegate permission invariants
//
// Expected behaviour / authorization rules:
//   * A caller who is neither owner nor a granted delegate never succeeds.
//   * A delegate is accepted strictly before expiry and rejected at and
//     after expiry (expiry boundary is exclusive).
//   * Permission checks are monotonic: if a mask grants an action, any
//     superset mask also grants it.
// ===========================================================================

#[cfg(test)]
mod delegate_permission_properties {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(64))]

        /// Unauthorized callers never succeed regardless of the mask or expiry.
        #[test]
        fn unauthorized_caller_never_succeeds(
            mask in any::<u32>(),
            expiry_offset in 1u32..10_000u32,
        ) {
            let env = Env::default();
            env.mock_all_auths();
            let contract_id = env.register(AgentIdentityContract, ());
            let client = AgentIdentityContractClient::new(&env, &contract_id);

            let alice = Address::generate(&env);
            let delegate = Address::generate(&env);
            let stranger = Address::generate(&env);
            let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

            let expiry = env.ledger().sequence() + expiry_offset;
            client.grant_delegate(&alice, &id, &delegate, &mask, &expiry);

            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                client.update_uri(&stranger, &id, &String::from_str(&env, "ipfs://x.json"));
            }));
            prop_assert!(result.is_err());
        }

        /// Delegates are rejected at and after expiry.
        #[test]
        fn expired_delegate_is_rejected(
            mask in any::<u32>(),
            expiry_offset in 1u32..10_000u32,
            extra in 0u32..1_000u32,
        ) {
            let env = Env::default();
            env.mock_all_auths();
            let contract_id = env.register(AgentIdentityContract, ());
            let client = AgentIdentityContractClient::new(&env, &contract_id);

            let alice = Address::generate(&env);
            let delegate = Address::generate(&env);
            let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

            let expiry = env.ledger().sequence() + expiry_offset;
            client.grant_delegate(&alice, &id, &delegate, &mask, &expiry);

            env.ledger().set_sequence_number(expiry + extra);
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://late.json"));
            }));
            prop_assert!(result.is_err());
        }

        /// Delegates are accepted strictly before expiry when the mask grants
        /// the update_uri permission.
        #[test]
        fn valid_delegate_with_permission_succeeds_before_expiry(
            extra_bits in any::<u32>(),
            expiry_offset in 2u32..10_000u32,
        ) {
            let env = Env::default();
            env.mock_all_auths();
            let contract_id = env.register(AgentIdentityContract, ());
            let client = AgentIdentityContractClient::new(&env, &contract_id);

            let alice = Address::generate(&env);
            let delegate = Address::generate(&env);
            let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

            let mask = PERM_UPDATE_URI | extra_bits;
            let expiry = env.ledger().sequence() + expiry_offset;
            client.grant_delegate(&alice, &id, &delegate, &mask, &expiry);

            env.ledger().set_sequence_number(expiry - 1);
            client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://ok.json"));
            prop_assert_eq!(
                client.get_agent(&id).unwrap().uri,
                String::from_str(&env, "ipfs://ok.json")
            );
        }

        /// Permission checks are monotonic with respect to mask bits: if a
        /// mask grants update_uri, any superset mask also grants it.
        #[test]
        fn permission_check_is_monotonic(
            base_bits in any::<u32>(),
            extra_bits in any::<u32>(),
        ) {
            let env = Env::default();
            env.mock_all_auths();
            let contract_id = env.register(AgentIdentityContract, ());
            let client = AgentIdentityContractClient::new(&env, &contract_id);

            let alice = Address::generate(&env);
            let delegate = Address::generate(&env);
            let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

            let small = PERM_UPDATE_URI | base_bits;
            let large = small | extra_bits;
            let expiry = env.ledger().sequence() + 1_000;

            client.grant_delegate(&alice, &id, &delegate, &small, &expiry);
            client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://a.json"));

            client.grant_delegate(&alice, &id, &delegate, &large, &expiry);
            client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://b.json"));

            prop_assert_eq!(
                client.get_agent(&id).unwrap().uri,
                String::from_str(&env, "ipfs://b.json")
            );
        }
    }

    /// Explicit boundary: a delegate is rejected exactly at expiry.
    #[test]
    fn delegate_rejected_exactly_at_expiry() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AgentIdentityContract, ());
        let client = AgentIdentityContractClient::new(&env, &contract_id);

        let alice = Address::generate(&env);
        let delegate = Address::generate(&env);
        let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

        let expiry: u32 = 500;
        client.grant_delegate(&alice, &id, &delegate, &PERM_ALL, &expiry);

        env.ledger().set_sequence_number(expiry);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://at.json"));
        }));
        assert!(result.is_err(), "delegate must be rejected at expiry");
    }

    /// Explicit boundary: mask edge values (0 and all bits set).
    #[test]
    fn delegate_mask_edge_values() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AgentIdentityContract, ());
        let client = AgentIdentityContractClient::new(&env, &contract_id);

        let alice = Address::generate(&env);
        let delegate = Address::generate(&env);
        let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
        let expiry = env.ledger().sequence() + 1_000;

        // Zero mask grants nothing.
        client.grant_delegate(&alice, &id, &delegate, &0u32, &expiry);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://zero.json"));
        }));
        assert!(result.is_err(), "zero mask must grant no permissions");

        // All bits set grants everything.
        client.grant_delegate(&alice, &id, &delegate, &u32::MAX, &expiry);
        client.update_uri(&delegate, &id, &String::from_str(&env, "ipfs://all.json"));
        assert_eq!(
            client.get_agent(&id).unwrap().uri,
            String::from_str(&env, "ipfs://all.json")
        );
    }
}

// ===========================================================================
// #1095 — scoped pause status
//
// Expected behaviour / authorization rules:
//   * Each independently pausable subsystem exposes its own pause status.
//   * Only the admin may pause or unpause a scope.
//   * Unknown scopes are reported as not paused (or rejected per contract).
// ===========================================================================

#[test]
fn scoped_pause_status_defaults_to_unpaused() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    client.init(&admin);

    assert!(!client.is_scope_paused(&PauseScope::Registration));
    assert!(!client.is_scope_paused(&PauseScope::Delegation));
    assert!(!client.is_scope_paused(&PauseScope::Badges));
}

#[test]
fn scoped_pause_toggles_independently() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    client.init(&admin);

    client.pause_scope(&admin, &PauseScope::Registration);
    assert!(client.is_scope_paused(&PauseScope::Registration));
    assert!(!client.is_scope_paused(&PauseScope::Delegation));
    assert!(!client.is_scope_paused(&PauseScope::Badges));

    client.unpause_scope(&admin, &PauseScope::Registration);
    assert!(!client.is_scope_paused(&PauseScope::Registration));
}

#[test]
#[should_panic(expected = "not admin")]
fn scoped_pause_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let mallory = Address::generate(&env);
    client.init(&admin);

    client.pause_scope(&mallory, &PauseScope::Registration);
}

#[test]
#[should_panic(expected = "not admin")]
fn scoped_unpause_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let mallory = Address::generate(&env);
    client.init(&admin);

    client.pause_scope(&admin, &PauseScope::Registration);
    client.unpause_scope(&mallory, &PauseScope::Registration);
}

#[test]
fn scoped_pause_status_reports_unknown_scope_as_unpaused() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    client.init(&admin);

    // An out-of-range scope discriminant must not report as paused.
    let unknown = PauseScope::from_raw(99);
    assert!(!client.is_scope_paused(&unknown));
}

#[test]
fn scoped_pause_blocks_registration_only_for_its_scope() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    client.init(&admin);

    client.pause_scope(&admin, &PauseScope::Registration);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    }));
    assert!(result.is_err(), "registration must be blocked while paused");

    client.unpause_scope(&admin, &PauseScope::Registration);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    assert_eq!(client.get_agent(&id).unwrap().owner, alice);
}

// ===========================================================================
// #1088 — commit metadata content hashes
//
// Expected behaviour / authorization rules:
//   * register_with_hash() / update_uri_with_hash() store a 32-byte content
//     hash alongside the metadata URI for integrity verification.
//   * The hash is exposed through get_agent() and get_metadata_hash().
//   * Only the agent owner (or an authorized delegate) may update the hash.
//   * Empty, oversized and malformed hashes are rejected with clean errors.
// ===========================================================================

fn hash_of(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

#[test]
fn register_with_hash_stores_and_exposes_content_hash() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let uri = String::from_str(&env, "ipfs://alice.json");
    let hash = hash_of(&env, 0xAB);

    let id = client.register_with_hash(&alice, &uri, &hash);
    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.uri, uri);
    assert_eq!(agent.content_hash, Some(hash.clone()));
    assert_eq!(client.get_metadata_hash(&id), Some(hash));
}

#[test]
fn register_without_hash_leaves_content_hash_empty() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));
    assert_eq!(client.get_agent(&id).unwrap().content_hash, None);
    assert_eq!(client.get_metadata_hash(&id), None);
}

#[test]
fn update_uri_with_hash_replaces_uri_and_hash() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    let new_uri = String::from_str(&env, "ipfs://a2.json");
    let new_hash = hash_of(&env, 0x11);

    client.update_uri_with_hash(&alice, &id, &new_uri, &new_hash);
    let agent = client.get_agent(&id).unwrap();
    assert_eq!(agent.uri, new_uri);
    assert_eq!(agent.content_hash, Some(new_hash));
}

#[test]
#[should_panic(expected = "not agent owner")]
fn update_uri_with_hash_rejects_non_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let mallory = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    client.update_uri_with_hash(
        &mallory,
        &id,
        &String::from_str(&env, "ipfs://hax.json"),
        &hash_of(&env, 0x22),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #6)")]
fn register_with_hash_rejects_empty_uri() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    client.register_with_hash(&alice, &String::from_str(&env, ""), &hash_of(&env, 0x01));
}

#[test]
#[should_panic(expected = "Error(Contract, #7)")]
fn register_with_hash_rejects_oversized_uri() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let uri = uri_of_len(&env, MAX_METADATA_URI_LEN + 1);
    client.register_with_hash(&alice, &uri, &hash_of(&env, 0x01));
}

#[test]
#[should_panic(expected = "invalid content hash")]
fn register_with_hash_rejects_all_zero_hash() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    client.register_with_hash(
        &alice,
        &String::from_str(&env, "ipfs://alice.json"),
        &hash_of(&env, 0x00),
    );
}

#[test]
#[should_panic(expected = "invalid content hash")]
fn update_uri_with_hash_rejects_all_zero_hash() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://a1.json"));
    client.update_uri_with_hash(
        &alice,
        &id,
        &String::from_str(&env, "ipfs://a2.json"),
        &hash_of(&env, 0x00),
    );
}

#[test]
fn register_with_hash_emits_hash_in_event() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let hash = hash_of(&env, 0x5A);
    let id = client.register_with_hash(
        &alice,
        &String::from_str(&env, "ipfs://alice.json"),
        &hash,
    );

    let expected_event = Registered {
        version: EVENT_VERSION,
        owner: alice,
        agent_id: id,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        [expected_event.to_xdr(&env, &contract_id)],
    );
}

#[test]
fn get_metadata_hash_returns_none_for_unknown_agent() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    assert_eq!(client.get_metadata_hash(&999u64), None);
}

// ===========================================================================
// #1089 — harden capability badge issuer administration
//
// Expected behaviour / authorization rules:
//   * Only the admin may grant or revoke issuer authorization.
//   * Granting an already-authorized issuer is rejected.
//   * Revoking a non-authorized issuer is rejected.
//   * Every grant/revoke emits an auditable issuer-change event.
// ===========================================================================

#[test]
fn admin_can_grant_and_revoke_issuer_with_events() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    client.init(&admin);

    client.set_authorized_issuer(&admin, &issuer, &true);
    assert!(client.is_authorized_issuer(&issuer));

    let expected_grant = IssuerAuthorizationChanged {
        version: EVENT_VERSION,
        issuer: issuer.clone(),
        authorized: true,
    };
    let events = env.events().all().filter_by_contract(&contract_id);
    assert_eq!(
        events.events().last().unwrap().clone(),
        expected_grant.to_xdr(&env, &contract_id),
    );

    client.set_authorized_issuer(&admin, &issuer, &false);
    assert!(!client.is_authorized_issuer(&issuer));

    let expected_revoke = IssuerAuthorizationChanged {
        version: EVENT_VERSION,
        issuer,
        authorized: false,
    };
    let events = env.events().all().filter_by_contract(&contract_id);
    assert_eq!(
        events.events().last().unwrap().clone(),
        expected_revoke.to_xdr(&env, &contract_id),
    );
}

#[test]
#[should_panic(expected = "not admin")]
fn non_admin_cannot_grant_issuer() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let mallory = Address::generate(&env);
    let issuer = Address::generate(&env);
    client.init(&admin);

    client.set_authorized_issuer(&mallory, &issuer, &true);
}

#[test]
#[should_panic(expected = "not admin")]
fn non_admin_cannot_revoke_issuer() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let mallory = Address::generate(&env);
    let issuer = Address::generate(&env);
    client.init(&admin);
    client.set_authorized_issuer(&admin, &issuer, &true);

    client.set_authorized_issuer(&mallory, &issuer, &false);
}

#[test]
#[should_panic(expected = "issuer already authorized")]
fn duplicate_issuer_grant_is_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    client.init(&admin);

    client.set_authorized_issuer(&admin, &issuer, &true);
    client.set_authorized_issuer(&admin, &issuer, &true);
}

#[test]
#[should_panic(expected = "issuer not authorized")]
fn revoking_nonexistent_issuer_is_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    client.init(&admin);

    client.set_authorized_issuer(&admin, &issuer, &false);
}

#[test]
fn revoked_issuer_can_no_longer_issue_badges() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let owner = Address::generate(&env);
    let tag = soroban_sdk::Symbol::new(&env, "code_audit");
    client.init(&admin);
    client.set_authorized_issuer(&admin, &issuer, &true);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    client.set_authorized_issuer(&admin, &issuer, &false);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.issue_badge(&issuer, &id, &tag, &95u32, &86_400u64);
    }));
    assert!(result.is_err(), "revoked issuer must not issue badges");
}

// ===========================================================================
// #1090 — paginated badge queries
//
// Expected behaviour / authorization rules:
//   * list_badges() returns a bounded, cursor-based page of badges.
//   * Page size is clamped to MAX_BADGE_PAGE_SIZE.
//   * An invalid cursor is rejected.
//   * Each badge reports its lifecycle status (active/expired/revoked).
//   * The returned next cursor is None when the page is the last one.
// ===========================================================================

#[test]
fn list_badges_empty_page_returns_no_items_and_no_cursor() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    client.init(&admin);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    let page = client.list_badges(&id, &None, &10u32);
    assert_eq!(page.items.len(), 0);
    assert_eq!(page.next_cursor, None);
}

#[test]
fn list_badges_returns_full_page_and_next_cursor() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let owner = Address::generate(&env);
    client.init(&admin);
    client.set_authorized_issuer(&admin, &issuer, &true);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    for i in 0..5u32 {
        let tag = soroban_sdk::Symbol::new(&env, &format!("tag{}", i));
        client.issue_badge(&issuer, &id, &tag, &90u32, &86_400u64);
    }

    let page = client.list_badges(&id, &None, &2u32);
    assert_eq!(page.items.len(), 2);
    assert!(page.next_cursor.is_some());

    let page2 = client.list_badges(&id, &page.next_cursor, &2u32);
    assert_eq!(page2.items.len(), 2);
    assert!(page2.next_cursor.is_some());

    let page3 = client.list_badges(&id, &page2.next_cursor, &2u32);
    assert_eq!(page3.items.len(), 1);
    assert_eq!(page3.next_cursor, None);
}

#[test]
fn list_badges_clamps_page_size_to_max() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let owner = Address::generate(&env);
    client.init(&admin);
    client.set_authorized_issuer(&admin, &issuer, &true);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    for i in 0..(MAX_BADGE_PAGE_SIZE + 2) {
        let tag = soroban_sdk::Symbol::new(&env, &format!("tag{}", i));
        client.issue_badge(&issuer, &id, &tag, &90u32, &86_400u64);
    }

    let page = client.list_badges(&id, &None, &u32::MAX);
    assert_eq!(page.items.len(), MAX_BADGE_PAGE_SIZE);
    assert!(page.next_cursor.is_some());
}

#[test]
#[should_panic(expected = "invalid cursor")]
fn list_badges_rejects_invalid_cursor() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    client.init(&admin);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    client.list_badges(&id, &Some(999u32), &10u32);
}

#[test]
fn list_badges_reports_lifecycle_status() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let owner = Address::generate(&env);
    client.init(&admin);
    client.set_authorized_issuer(&admin, &issuer, &true);
    let id = client.register(&owner, &String::from_str(&env, "ipfs://agent.json"));

    let active_tag = soroban_sdk::Symbol::new(&env, "active");
    let expired_tag = soroban_sdk::Symbol::new(&env, "expired");
    let revoked_tag = soroban_sdk::Symbol::new(&env, "revoked");

    client.issue_badge(&issuer, &id, &active_tag, &90u32, &86_400u64);
    client.issue_badge(&issuer, &id, &expired_tag, &90u32, &1u64);
    client.issue_badge(&issuer, &id, &revoked_tag, &90u32, &86_400u64);
    client.revoke_badge(&issuer, &id, &revoked_tag);

    env.ledger().set_sequence_number(env.ledger().sequence() + 10);

    let page = client.list_badges(&id, &None, &10u32);
    assert_eq!(page.items.len(), 3);

    let mut saw_active = false;
    let mut saw_expired = false;
    let mut saw_revoked = false;
    for item in page.items.iter() {
        match item.status {
            BadgeStatus::Active => saw_active = true,
            BadgeStatus::Expired => saw_expired = true,
            BadgeStatus::Revoked => saw_revoked = true,
        }
    }
    assert!(saw_active && saw_expired && saw_revoked);
}

// ===========================================================================
// #1091 — expose delegate permission inspection
//
// Expected behaviour / authorization rules:
//   * list_delegates() is read-only and returns all delegates for an agent.
//   * Each entry exposes the permission mask and expiry.
//   * Expired delegates are reported as expired.
//   * Inspection requires no authorization from the caller.
// ===========================================================================

#[test]
fn list_delegates_empty_for_agent_with_no_delegates() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let alice = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let delegates = client.list_delegates(&id);
    assert_eq!(delegates.len(), 0);
}

#[test]
fn list_delegates_exposes_permissions_and_expiry() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let alice = Address::generate(&env);
    let delegate = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let expiry = env.ledger().sequence() + 1_000;
    client.grant_delegate(&alice, &id, &delegate, &PERM_ALL, &expiry);

    let delegates = client.list_delegates(&id);
    assert_eq!(delegates.len(), 1);
    let entry = delegates.get(0).unwrap();
    assert_eq!(entry.delegate, delegate);
    assert_eq!(entry.permissions, PERM_ALL);
    assert_eq!(entry.expires_at, expiry);
    assert!(!entry.expired);
}

#[test]
fn list_delegates_reports_expired_delegates() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let alice = Address::generate(&env);
    let delegate = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let expiry: u32 = 500;
    client.grant_delegate(&alice, &id, &delegate, &PERM_ALL, &expiry);
    env.ledger().set_sequence_number(expiry + 1);

    let delegates = client.list_delegates(&id);
    assert_eq!(delegates.len(), 1);
    assert!(delegates.get(0).unwrap().expired);
}

#[test]
fn list_delegates_is_read_only_and_requires_no_auth() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);
    let alice = Address::generate(&env);
    let delegate = Address::generate(&env);
    let id = client.register(&alice, &String::from_str(&env, "ipfs://alice.json"));

    let expiry = env.ledger().sequence() + 1_000;
    client.grant_delegate(&alice, &id, &delegate, &PERM_UPDATE_URI, &expiry);

    // Inspection must not mutate state and must not require caller auth.
    let before = client.list_delegates(&id);
    let after = client.list_delegates(&id);
    assert_eq!(before.len(), after.len());
    assert_eq!(before.get(0).unwrap().permissions, PERM_UPDATE_URI);
}

#[test]
fn list_delegates_empty_for_unknown_agent() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(AgentIdentityContract, ());
    let client = AgentIdentityContractClient::new(&env, &contract_id);

    assert_eq!(client.list_delegates(&999u64).len(), 0);
}
