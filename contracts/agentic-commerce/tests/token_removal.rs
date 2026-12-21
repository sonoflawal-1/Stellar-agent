//! The token allowlist gates job creation only. Removing a token must never
//! strand escrow: every settlement path for jobs already funded in that token
//! has to keep working and pay out in full.

use agentic_commerce::{
    AgenticCommerceContract, AgenticCommerceContractClient, Error, JobStatus, Milestone,
};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, String,
};

const BUDGET: i128 = 100_000;
const FEE: i128 = 1_000; // default 1%
const TIMEOUT_SECS: u64 = 7 * 24 * 3600;

struct Fixture {
    env: Env,
    contract: Address,
    admin: Address,
    treasury: Address,
    buyer: Address,
    provider: Address,
    evaluator: Address,
    token: Address,
}

impl Fixture {
    fn new() -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        let contract = env.register(AgenticCommerceContract, ());
        let client = AgenticCommerceContractClient::new(&env, &contract);
        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let buyer = Address::generate(&env);
        client.init(&admin, &treasury);

        let token = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        client.add_token(&admin, &token, &0);
        StellarAssetClient::new(&env, &token).mint(&buyer, &BUDGET);

        // Keep a second token listed: an empty allowlist disables enforcement,
        // which would hide a settlement path that wrongly checks the list.
        let other = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        client.add_token(&admin, &other, &0);

        Self {
            provider: Address::generate(&env),
            evaluator: Address::generate(&env),
            env,
            contract,
            admin,
            treasury,
            buyer,
            token,
        }
    }

    fn client(&self) -> AgenticCommerceContractClient<'_> {
        AgenticCommerceContractClient::new(&self.env, &self.contract)
    }

    fn text(&self) -> String {
        String::from_str(&self.env, "job")
    }

    fn hash(&self) -> BytesN<32> {
        BytesN::from_array(&self.env, &[1; 32])
    }

    fn create_job(&self) -> u64 {
        self.client().create_job(
            &self.buyer,
            &self.provider,
            &self.evaluator,
            &self.token,
            &BUDGET,
            &self.text(),
            &0,
            &0,
        )
    }

    fn create_milestone_job(&self) -> u64 {
        let milestone = |index, amount| Milestone {
            index,
            amount,
            description: self.text(),
            deliverable: String::from_str(&self.env, ""),
            approved: false,
        };
        self.client().create_milestone_job(
            &self.buyer,
            &self.provider,
            &self.evaluator,
            &self.token,
            &BUDGET,
            &self.text(),
            &vec![&self.env, milestone(0, 40_000), milestone(1, 60_000)],
        )
    }

    fn submit(&self, id: u64) {
        self.client()
            .submit(&self.provider, &id, &self.text(), &self.hash());
    }

    fn remove_token(&self) {
        self.client().remove_token(&self.admin, &self.token);
        assert!(self.client().get_token_info(&self.token).is_none());
    }

    fn pass_timeout(&self) {
        let ledger = self.env.ledger();
        ledger.set_timestamp(ledger.timestamp() + TIMEOUT_SECS);
    }

    /// Asserts final status, exact balances, and that no escrow is left behind.
    fn assert_settled(&self, id: u64, status: JobStatus, buyer: i128, provider: i128, fee: i128) {
        let token = TokenClient::new(&self.env, &self.token);
        assert_eq!(self.client().get_job(&id).unwrap().status, status);
        assert_eq!(token.balance(&self.buyer), buyer);
        assert_eq!(token.balance(&self.provider), provider);
        assert_eq!(token.balance(&self.treasury), fee);
        assert_eq!(token.balance(&self.contract), 0);
        assert_eq!(self.client().get_token_liability(&self.token), 0);
    }

    fn assert_paid_out(&self, id: u64) {
        self.assert_settled(id, JobStatus::Completed, 0, BUDGET - FEE, FEE);
    }

    fn assert_refunded(&self, id: u64) {
        self.assert_settled(id, JobStatus::Cancelled, BUDGET, 0, 0);
    }
}

#[test]
fn creation_is_rejected_after_token_removal() {
    let f = Fixture::new();
    // Unlisted tokens fall back to 7 decimals for the minimum budget, so use a
    // budget above that floor to reach the allowlist check.
    let budget = 10_000_000;
    StellarAssetClient::new(&f.env, &f.token).mint(&f.buyer, &(budget - BUDGET));
    f.remove_token();
    assert_eq!(
        f.client().try_create_job(
            &f.buyer,
            &f.provider,
            &f.evaluator,
            &f.token,
            &budget,
            &f.text(),
            &0,
            &0,
        ),
        Err(Ok(Error::UnsupportedToken.into()))
    );
    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&f.buyer), budget);
}

#[test]
fn submit_and_complete_pay_out_after_token_removal() {
    let f = Fixture::new();
    let id = f.create_job();
    f.remove_token();
    f.submit(id);
    f.client().complete(&f.evaluator, &id, &f.hash());
    f.assert_paid_out(id);
}

#[test]
fn disputed_job_completes_after_token_removal() {
    let f = Fixture::new();
    let id = f.create_job();
    f.submit(id);
    f.remove_token();
    f.client().dispute(&f.buyer, &id);
    f.client().complete(&f.evaluator, &id, &f.hash());
    f.assert_paid_out(id);
}

#[test]
fn cancel_refunds_after_token_removal() {
    let f = Fixture::new();
    let id = f.create_job();
    f.remove_token();
    f.client().cancel(&f.buyer, &id);
    f.assert_refunded(id);
}

#[test]
fn claim_refund_refunds_after_token_removal() {
    let f = Fixture::new();
    let id = f.create_job();
    f.remove_token();
    f.pass_timeout();
    f.client().claim_refund(&f.buyer, &id);
    f.assert_refunded(id);
}

#[test]
fn claim_expired_pays_out_after_token_removal() {
    let f = Fixture::new();
    let id = f.create_job();
    f.submit(id);
    f.remove_token();
    f.pass_timeout();
    f.client().claim_expired(&f.provider, &id);
    f.assert_paid_out(id);
}

#[test]
fn multi_evaluator_approval_pays_out_after_token_removal() {
    let f = Fixture::new();
    f.client().set_multi_eval_threshold(&f.admin, &0);
    let second = Address::generate(&f.env);
    let id = f.client().create_job_multi_eval_weighted(
        &f.buyer,
        &f.provider,
        &vec![&f.env, f.evaluator.clone(), second.clone()],
        &vec![&f.env, 1, 1],
        &2,
        &f.token,
        &BUDGET,
        &f.text(),
    );
    f.submit(id);
    f.remove_token();
    f.client().approve_job(&f.evaluator, &id);
    f.client().approve_job(&second, &id);
    f.assert_paid_out(id);
}

#[test]
fn milestones_pay_out_after_token_removal() {
    let f = Fixture::new();
    let id = f.create_milestone_job();
    f.remove_token();
    for idx in 0..2 {
        f.client()
            .submit_milestone(&f.provider, &id, &idx, &f.text());
        f.client().approve_milestone(&f.evaluator, &id, &idx);
    }
    f.assert_paid_out(id);
}

#[test]
fn remaining_milestones_refund_after_token_removal() {
    let f = Fixture::new();
    let id = f.create_milestone_job();
    f.client().submit_milestone(&f.provider, &id, &0, &f.text());
    f.client().approve_milestone(&f.evaluator, &id, &0);
    f.remove_token();
    f.client().cancel_uncompleted_milestones(&f.buyer, &id);
    f.assert_settled(id, JobStatus::Cancelled, 60_000, 39_600, 400);
}
