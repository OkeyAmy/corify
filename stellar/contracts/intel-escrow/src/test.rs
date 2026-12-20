#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events, Ledger as _},
    token, Address, BytesN, Env,
};

fn setup_env(
    fee_bps: u32,
) -> (
    Env,
    Address,
    Address,
    Address,
    Address,
    Address,
    Address,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.sequence_number = 100;
    });

    let admin = Address::generate(&env);
    let fee_collector = Address::generate(&env);
    let buyer = Address::generate(&env);
    let provider = Address::generate(&env);

    let token_admin = Address::generate(&env);
    let stellar_asset = env.register_stellar_asset_contract_v2(token_admin);
    let asset = stellar_asset.address();
    token::StellarAssetClient::new(&env, &asset).mint(&buyer, &1_000_000_000);

    let contract_id = env.register(IntelEscrowContract, ());
    let client = IntelEscrowContractClient::new(&env, &contract_id);
    client.initialize(&admin, &fee_collector, &fee_bps);

    (env, contract_id, asset, admin, fee_collector, buyer, provider)
}

#[test]
fn happy_path_create_deliver_release_with_fee() {
    let (env, contract_id, asset, _admin, fee_collector, buyer, provider) = setup_env(250); // 2.5%
    let client = IntelEscrowContractClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &asset);

    let query_hash = BytesN::from_array(&env, &[1u8; 32]);
    let report_hash = BytesN::from_array(&env, &[2u8; 32]);
    let amount: i128 = 20_000_000; // 2.0 USDC

    let job_id = client.create_job(&buyer, &provider, &asset, &amount, &query_hash, &200);
    assert_eq!(job_id, 1);
    assert_eq!(token_client.balance(&buyer), 980_000_000);
    assert_eq!(token_client.balance(&contract_id), 20_000_000);

    let job = client.get_job(&job_id);
    assert_eq!(job.status, JobStatus::Escrowed);
    assert_eq!(job.report_hash, None);

    client.deliver_report(&provider, &job_id, &report_hash);
    let delivered = client.get_job(&job_id);
    assert_eq!(delivered.status, JobStatus::Delivered);
    assert_eq!(delivered.report_hash, Some(report_hash));

    client.release_escrow(&buyer, &job_id);
    // Verify contract events were emitted by release_escrow
    assert!(!env.events().all().is_empty());

    let released = client.get_job(&job_id);
    assert_eq!(released.status, JobStatus::Released);

    // 2.5% of 20_000_000 = 500_000 fee; 19_500_000 to provider
    assert_eq!(token_client.balance(&fee_collector), 500_000);
    assert_eq!(token_client.balance(&provider), 19_500_000);
    assert_eq!(token_client.balance(&contract_id), 0);
}

#[test]
fn refund_expired_returns_full_amount_to_buyer() {
    let (env, contract_id, asset, _admin, _fee_collector, buyer, provider) = setup_env(200);
    let client = IntelEscrowContractClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &asset);

    let query_hash = BytesN::from_array(&env, &[3u8; 32]);
    let amount: i128 = 50_000_000;

    let job_id = client.create_job(&buyer, &provider, &asset, &amount, &query_hash, &150);
    assert_eq!(token_client.balance(&buyer), 950_000_000);

    // Advance ledger past deadline (150)
    env.ledger().with_mut(|li| {
        li.sequence_number = 151;
    });

    client.refund_expired(&buyer, &job_id);
    assert_eq!(token_client.balance(&buyer), 1_000_000_000);
    assert_eq!(token_client.balance(&contract_id), 0);

    let refunded = client.get_job(&job_id);
    assert_eq!(refunded.status, JobStatus::Refunded);
}

#[test]
fn rejects_early_refund_before_deadline() {
    let (env, contract_id, asset, _admin, _fee_collector, buyer, provider) = setup_env(100);
    let client = IntelEscrowContractClient::new(&env, &contract_id);

    let query_hash = BytesN::from_array(&env, &[4u8; 32]);
    let job_id = client.create_job(&buyer, &provider, &asset, &10_000_000, &query_hash, &150);

    let res = client.try_refund_expired(&buyer, &job_id);
    assert_eq!(res, Err(Ok(EscrowError::DeadlineNotReached)));
}

#[test]
fn rejects_late_delivery_after_deadline() {
    let (env, contract_id, asset, _admin, _fee_collector, buyer, provider) = setup_env(100);
    let client = IntelEscrowContractClient::new(&env, &contract_id);

    let query_hash = BytesN::from_array(&env, &[5u8; 32]);
    let report_hash = BytesN::from_array(&env, &[6u8; 32]);
    let job_id = client.create_job(&buyer, &provider, &asset, &10_000_000, &query_hash, &150);

    env.ledger().with_mut(|li| {
        li.sequence_number = 151;
    });

    let res = client.try_deliver_report(&provider, &job_id, &report_hash);
    assert_eq!(res, Err(Ok(EscrowError::DeadlinePassed)));
}

#[test]
fn rejects_double_initialize_and_excessive_fee() {
    let (env, contract_id, _asset, admin, fee_collector, _buyer, _provider) = setup_env(100);
    let client = IntelEscrowContractClient::new(&env, &contract_id);

    let res = client.try_initialize(&admin, &fee_collector, &100);
    assert_eq!(res, Err(Ok(EscrowError::AlreadyInitialized)));

    let fresh_id = env.register(IntelEscrowContract, ());
    let fresh_client = IntelEscrowContractClient::new(&env, &fresh_id);
    let bad_fee = fresh_client.try_initialize(&admin, &fee_collector, &1_500);
    assert_eq!(bad_fee, Err(Ok(EscrowError::InvalidFeeBps)));
}

#[test]
fn rejects_unauthorized_provider_and_buyer_and_double_release() {
    let (env, contract_id, asset, _admin, _fee_collector, buyer, provider) = setup_env(0);
    let client = IntelEscrowContractClient::new(&env, &contract_id);
    let intruder = Address::generate(&env);

    let query_hash = BytesN::from_array(&env, &[7u8; 32]);
    let report_hash = BytesN::from_array(&env, &[8u8; 32]);
    let job_id = client.create_job(&buyer, &provider, &asset, &15_000_000, &query_hash, &200);

    // Wrong provider cannot deliver
    assert_eq!(
        client.try_deliver_report(&intruder, &job_id, &report_hash),
        Err(Ok(EscrowError::Unauthorized))
    );

    // Cannot release before delivery
    assert_eq!(
        client.try_release_escrow(&buyer, &job_id),
        Err(Ok(EscrowError::InvalidStatus))
    );

    client.deliver_report(&provider, &job_id, &report_hash);

    // Wrong buyer cannot release
    assert_eq!(
        client.try_release_escrow(&intruder, &job_id),
        Err(Ok(EscrowError::Unauthorized))
    );

    client.release_escrow(&buyer, &job_id);

    // Cannot release twice
    assert_eq!(
        client.try_release_escrow(&buyer, &job_id),
        Err(Ok(EscrowError::InvalidStatus))
    );
}

#[test]
fn list_jobs_paginates_created_jobs() {
    let (env, contract_id, asset, _admin, _fee_collector, buyer, provider) = setup_env(100);
    let client = IntelEscrowContractClient::new(&env, &contract_id);

    for i in 1u8..=4u8 {
        let q = BytesN::from_array(&env, &[i; 32]);
        client.create_job(&buyer, &provider, &asset, &5_000_000, &q, &200);
    }

    let first_two = client.list_jobs(&1, &2);
    assert_eq!(first_two.len(), 2);
    assert_eq!(first_two.get(0).unwrap().id, 1);
    assert_eq!(first_two.get(1).unwrap().id, 2);

    let remaining = client.list_jobs(&3, &10);
    assert_eq!(remaining.len(), 2);
    assert_eq!(remaining.get(0).unwrap().id, 3);
    assert_eq!(remaining.get(1).unwrap().id, 4);
}
