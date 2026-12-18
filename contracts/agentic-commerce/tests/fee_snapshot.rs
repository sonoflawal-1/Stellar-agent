use agentic_commerce::{AgenticCommerceContract, AgenticCommerceContractClient, JobStatus};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, String,
};

#[test]
fn timeout_payout_uses_each_jobs_creation_fee() {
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

    let token_address = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    client.add_token(&admin, &token_address, &0);
    StellarAssetClient::new(&env, &token_address).mint(&buyer, &200_000);
    let token = TokenClient::new(&env, &token_address);
    let create_job = || {
        let id = client.create_job(
            &buyer,
            &seller,
            &buyer,
            &token_address,
            &100_000,
            &String::from_str(&env, "job"),
            &0,
            &0,
        );
        client.submit(
            &seller,
            &id,
            &String::from_str(&env, "deliverable"),
            &BytesN::from_array(&env, &[1; 32]),
        );
        id
    };

    client.set_fee_bps(&admin, &100);
    let first = create_job();
    client.set_fee_bps(&admin, &500);
    let second = create_job();
    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 7 * 24 * 3600);

    client.claim_expired(&seller, &first);
    assert_eq!(token.balance(&seller), 99_000);
    assert_eq!(token.balance(&treasury), 1_000);
    assert_eq!(client.get_job(&first).unwrap().status, JobStatus::Completed);

    client.claim_expired(&seller, &second);
    assert_eq!(token.balance(&seller), 194_000);
    assert_eq!(token.balance(&treasury), 6_000);
    assert_eq!(token.balance(&contract), 0);
}

#[test]
fn cross_token_escrow_accounting_is_independent() {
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

    let token_a_address = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let token_b_address = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    client.add_token(&admin, &token_a_address, &0);
    client.add_token(&admin, &token_b_address, &0);

    StellarAssetClient::new(&env, &token_a_address).mint(&buyer, &500_000);
    StellarAssetClient::new(&env, &token_b_address).mint(&buyer, &500_000);
    let token_a = TokenClient::new(&env, &token_a_address);
    let token_b = TokenClient::new(&env, &token_b_address);

    let create_job = |token_address: &Address, amount: i128| {
        let id = client.create_job(
            &buyer,
            &seller,
            &buyer,
            token_address,
            &amount,
            &String::from_str(&env, "job"),
            &0,
            &0,
        );
        client.submit(
            &seller,
            &id,
            &String::from_str(&env, "deliverable"),
            &BytesN::from_array(&env, &[1; 32]),
        );
        id
    };

    // Token A job created at 1% fee, token B job created at 5% fee.
    client.set_fee_bps(&admin, &100);
    let job_a = create_job(&token_a_address, 100_000);
    client.set_fee_bps(&admin, &500);
    let job_b = create_job(&token_b_address, 200_000);

    // Each token's escrow balance reflects only its own job.
    assert_eq!(token_a.balance(&contract), 100_000);
    assert_eq!(token_b.balance(&contract), 200_000);
    assert_eq!(token_a.balance(&buyer), 400_000);
    assert_eq!(token_b.balance(&buyer), 300_000);

    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 7 * 24 * 3600);

    // Settling token A must not touch token B's escrow or liabilities.
    client.claim_expired(&seller, &job_a);
    assert_eq!(token_a.balance(&seller), 99_000);
    assert_eq!(token_a.balance(&treasury), 1_000);
    assert_eq!(token_a.balance(&contract), 0);
    assert_eq!(token_b.balance(&contract), 200_000);
    assert_eq!(token_b.balance(&seller), 0);
    assert_eq!(token_b.balance(&treasury), 0);

    // Settling token B uses its own fee snapshot and leaves no residue.
    client.claim_expired(&seller, &job_b);
    assert_eq!(token_b.balance(&seller), 190_000);
    assert_eq!(token_b.balance(&treasury), 10_000);
    assert_eq!(token_b.balance(&contract), 0);
    assert_eq!(token_a.balance(&seller), 99_000);
    assert_eq!(token_a.balance(&treasury), 1_000);
    assert_eq!(token_a.balance(&contract), 0);
}

#[test]
fn cross_token_escrow_unauthorized_claim_is_rejected() {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let stranger = Address::generate(&env);
    let contract = env.register(AgenticCommerceContract, ());
    let client = AgenticCommerceContractClient::new(&env, &contract);
    client.init(&admin, &treasury);

    let token_a_address = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let token_b_address = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    client.add_token(&admin, &token_a_address, &0);
    client.add_token(&admin, &token_b_address, &0);

    StellarAssetClient::new(&env, &token_a_address).mint(&buyer, &100_000);
    StellarAssetClient::new(&env, &token_b_address).mint(&buyer, &100_000);
    let token_a = TokenClient::new(&env, &token_a_address);
    let token_b = TokenClient::new(&env, &token_b_address);

    let job_a = client.create_job(
        &buyer,
        &seller,
        &buyer,
        &token_a_address,
        &100_000,
        &String::from_str(&env, "job-a"),
        &0,
        &0,
    );
    client.submit(
        &seller,
        &job_a,
        &String::from_str(&env, "deliverable"),
        &BytesN::from_array(&env, &[1; 32]),
    );
    let job_b = client.create_job(
        &buyer,
        &seller,
        &buyer,
        &token_b_address,
        &100_000,
        &String::from_str(&env, "job-b"),
        &0,
        &0,
    );
    client.submit(
        &seller,
        &job_b,
        &String::from_str(&env, "deliverable"),
        &BytesN::from_array(&env, &[2; 32]),
    );

    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 7 * 24 * 3600);

    // A non-party cannot claim either token's expired escrow.
    let result = client.try_claim_expired(&stranger, &job_a);
    assert!(result.is_err());
    let result = client.try_claim_expired(&stranger, &job_b);
    assert!(result.is_err());

    // Failed claims leave both tokens' escrow untouched.
    assert_eq!(token_a.balance(&contract), 100_000);
    assert_eq!(token_b.balance(&contract), 100_000);
    assert_eq!(token_a.balance(&seller), 0);
    assert_eq!(token_b.balance(&seller), 0);
    assert_eq!(token_a.balance(&treasury), 0);
    assert_eq!(token_b.balance(&treasury), 0);
}
