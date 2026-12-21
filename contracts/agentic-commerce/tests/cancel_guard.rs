//! `cancel()` is a client-only refund that is available strictly before the
//! provider delivers. Once work is submitted the client must not be able to
//! pull the escrow back unilaterally.

use agentic_commerce::{AgenticCommerceContract, AgenticCommerceContractClient, Error, JobStatus};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, String,
};

const BUDGET: i128 = 100_000;
const TIMEOUT_SECS: u64 = 7 * 24 * 3600;

struct Fixture {
    env: Env,
    contract: Address,
    token: Address,
    buyer: Address,
    seller: Address,
}

impl Fixture {
    fn new() -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let buyer = Address::generate(&env);
        let seller = Address::generate(&env);
        let contract = env.register(AgenticCommerceContract, ());
        let client = AgenticCommerceContractClient::new(&env, &contract);
        client.init(&admin, &treasury);
        let token = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        client.add_token(&admin, &token, &0);
        StellarAssetClient::new(&env, &token).mint(&buyer, &BUDGET);
        Self {
            env,
            contract,
            token,
            buyer,
            seller,
        }
    }

    fn client(&self) -> AgenticCommerceContractClient<'_> {
        AgenticCommerceContractClient::new(&self.env, &self.contract)
    }

    fn balance(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(who)
    }

    /// The buyer is also the evaluator: the most privileged a client can be.
    fn funded_job(&self) -> u64 {
        self.client().create_job(
            &self.buyer,
            &self.seller,
            &self.buyer,
            &self.token,
            &BUDGET,
            &String::from_str(&self.env, "job"),
            &0,
            &0,
        )
    }

    fn submitted_job(&self) -> u64 {
        let id = self.funded_job();
        self.client().submit(
            &self.seller,
            &id,
            &String::from_str(&self.env, "ipfs://work"),
            &self.hash(),
        );
        id
    }

    fn hash(&self) -> BytesN<32> {
        BytesN::from_array(&self.env, &[1; 32])
    }

    /// `cancel()` must fail with `InvalidStatus` and leave job and escrow alone.
    fn assert_cancel_rejected(&self, id: u64) {
        let before = self.client().get_job(&id).unwrap();
        assert_eq!(
            self.client().try_cancel(&self.buyer, &id),
            Err(Ok(Error::InvalidStatus.into()))
        );
        let after = self.client().get_job(&id).unwrap();
        assert_eq!(after.status, before.status);
        assert_eq!(after.released, 0);
        assert_eq!(self.balance(&self.contract), BUDGET);
        assert_eq!(self.balance(&self.buyer), 0);
    }
}

#[test]
fn client_can_cancel_before_submit() {
    let f = Fixture::new();
    let id = f.funded_job();
    f.client().cancel(&f.buyer, &id);
    assert_eq!(
        f.client().get_job(&id).unwrap().status,
        JobStatus::Cancelled
    );
    assert_eq!(f.balance(&f.buyer), BUDGET);
    assert_eq!(f.balance(&f.contract), 0);
}

#[test]
fn client_cannot_cancel_after_submit() {
    let f = Fixture::new();
    let id = f.submitted_job();
    f.assert_cancel_rejected(id);

    // The evaluator can still release the escrow to the provider.
    f.client().complete(&f.buyer, &id, &f.hash());
    assert_eq!(f.balance(&f.seller), 99_000);
}

#[test]
fn client_cannot_cancel_disputed_job() {
    let f = Fixture::new();
    let id = f.submitted_job();
    f.client().dispute(&f.buyer, &id);
    f.assert_cancel_rejected(id);

    f.client().complete(&f.buyer, &id, &f.hash());
    assert_eq!(f.balance(&f.seller), 99_000);
}

/// A client who is also the evaluator must not be able to send the job back to
/// `Funded` with `request_revision()` and then cancel the delivered work.
#[test]
fn client_cannot_cancel_while_revision_is_pending() {
    let f = Fixture::new();
    let id = f.submitted_job();
    f.client().request_revision(&f.buyer, &id);
    assert_eq!(f.client().get_job(&id).unwrap().status, JobStatus::Funded);
    f.assert_cancel_rejected(id);

    f.client().resubmit_deliverable(
        &f.seller,
        &id,
        &String::from_str(&f.env, "ipfs://work-v2"),
        &f.hash(),
    );
    f.assert_cancel_rejected(id);
}

/// An unresponsive evaluator cannot strand the provider: after a rejected
/// cancel, the timeout payout is still available.
#[test]
fn provider_can_claim_after_timeout_when_cancel_is_rejected() {
    let f = Fixture::new();
    let id = f.submitted_job();
    f.assert_cancel_rejected(id);
    f.env
        .ledger()
        .set_timestamp(f.env.ledger().timestamp() + TIMEOUT_SECS);
    f.client().claim_expired(&f.seller, &id);
    assert_eq!(f.balance(&f.seller), 99_000);
    assert_eq!(f.balance(&f.contract), 0);
}
