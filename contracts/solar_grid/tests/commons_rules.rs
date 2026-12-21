//! On-chain Ostrom collective-choice rules (#1382).
use solar_grid::{
    CommonRuleKind, CommonRuleStatus, ContractError, SolarGridContract, SolarGridContractClient,
};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    Address, Env,
};

const RES: u64 = 1;

fn setup() -> (Env, SolarGridContractClient<'static>, [Address; 3]) {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_address = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let contract_id = env.register(SolarGridContract, (&admin, &token_address));
    let client = SolarGridContractClient::new(&env, &contract_id);
    let owners = [
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    ];
    for o in owners.iter() {
        client.add_commons_co_owner(&RES, o);
    }
    (env, client, owners)
}

fn pass(client: &SolarGridContractClient<'_>, owners: &[Address; 3], rule: &CommonRuleKind) {
    let id = client.propose_common_rule(&owners[0], &RES, rule);
    assert_eq!(client.vote_common_rule(&owners[0], &id, &true), CommonRuleStatus::Pending);
    assert_eq!(client.vote_common_rule(&owners[1], &id, &true), CommonRuleStatus::Passed);
}

#[test]
fn only_co_owners_can_propose_or_vote() {
    let (env, client, owners) = setup();
    let outsider = Address::generate(&env);
    assert_eq!(
        client.try_propose_common_rule(&outsider, &RES, &CommonRuleKind::PeakQuota(500)),
        Err(Ok(ContractError::NotCoOwner))
    );
    let id = client.propose_common_rule(&owners[0], &RES, &CommonRuleKind::PeakQuota(500));
    assert_eq!(
        client.try_vote_common_rule(&outsider, &id, &true),
        Err(Ok(ContractError::NotCoOwner))
    );
    client.vote_common_rule(&owners[0], &id, &true);
    assert_eq!(
        client.try_vote_common_rule(&owners[0], &id, &true),
        Err(Ok(ContractError::CommonRuleAlreadyVoted))
    );
}

#[test]
fn peak_quota_passes_and_is_enforced() {
    let (_env, client, owners) = setup();
    assert_eq!(client.request_access(&owners[2], &RES, &10_000), 0);
    pass(&client, &owners, &CommonRuleKind::PeakQuota(500));
    assert_eq!(client.get_common_rules(&RES).peak_quota_watts, Some(500));
    assert_eq!(client.request_access(&owners[2], &RES, &500), 0);
    assert_eq!(
        client.try_request_access(&owners[2], &RES, &501),
        Err(Ok(ContractError::CommonAccessDenied))
    );
}

#[test]
fn priority_tier_passes_and_is_returned() {
    let (_env, client, owners) = setup();
    pass(&client, &owners, &CommonRuleKind::PriorityTier(owners[2].clone(), 1));
    assert_eq!(client.request_access(&owners[2], &RES, &100), 1);
    assert_eq!(client.request_access(&owners[1], &RES, &100), 0);
}

#[test]
fn access_hours_pass_and_are_enforced() {
    let (env, client, owners) = setup();
    pass(&client, &owners, &CommonRuleKind::AccessHours(8, 18));
    env.ledger().with_mut(|li| li.timestamp = 10 * 3600);
    assert_eq!(client.request_access(&owners[1], &RES, &100), 0);
    env.ledger().with_mut(|li| li.timestamp = 20 * 3600);
    assert_eq!(
        client.try_request_access(&owners[1], &RES, &100),
        Err(Ok(ContractError::CommonAccessDenied))
    );
}

#[test]
fn majority_against_rejects_rule() {
    let (_env, client, owners) = setup();
    let id = client.propose_common_rule(&owners[0], &RES, &CommonRuleKind::PeakQuota(1));
    client.vote_common_rule(&owners[1], &id, &false);
    assert_eq!(client.vote_common_rule(&owners[2], &id, &false), CommonRuleStatus::Rejected);
    assert_eq!(client.get_common_rules(&RES).peak_quota_watts, None);
}

#[test]
fn proposals_auto_reject_after_48_hours() {
    let (env, client, owners) = setup();
    let id = client.propose_common_rule(&owners[0], &RES, &CommonRuleKind::AccessHours(0, 6));
    client.vote_common_rule(&owners[0], &id, &true);
    assert_eq!(
        client.try_finalize_common_rule(&id),
        Err(Ok(ContractError::CommonRuleVotingOpen))
    );
    env.ledger().with_mut(|li| li.timestamp = 48 * 3600 + 1);
    assert_eq!(
        client.try_vote_common_rule(&owners[1], &id, &true),
        Err(Ok(ContractError::CommonRuleVotingClosed))
    );
    assert_eq!(client.finalize_common_rule(&id), CommonRuleStatus::Rejected);
    assert_eq!(client.get_common_rule_proposal(&id).status, CommonRuleStatus::Rejected);
    assert_eq!(client.get_common_rules(&RES).access_hours, None);
}
