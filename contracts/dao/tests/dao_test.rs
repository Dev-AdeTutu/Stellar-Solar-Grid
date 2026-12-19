#![cfg(test)]
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    Address, Env, String,
};
use stellar_solar_dao::{
    GovernanceDaoContract, GovernanceDaoContractClient, ProposalCategory, ProposalStatus,
    VotingMode,
};

#[test]
fn test_dao_lifecycle_quadratic_voting_timelock_and_treasury() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register_contract(None, GovernanceDaoContract);
    let client = GovernanceDaoContractClient::new(&env, &contract_id);

    let founder = Address::generate(&env);
    let voter_b = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.initialize(&founder, &1000, &3600, &1800, &1800, &1800, &10);
    client.mint_governance_tokens(&voter_b, &100);
    client.deposit_treasury(&founder, &5000);

    assert_eq!(client.token_balance(&voter_b), 100);
    assert_eq!(client.treasury_balance(), 5000);

    let prop_id = client.create_proposal(
        &founder,
        &String::from_str(&env, "Upgrade Feed-In Tariff"),
        &String::from_str(
            &env,
            "Increase solar grid tariff parameter to 150 and fund grant",
        ),
        &symbol_short!("TARIFF"),
        &150,
        &Some(recipient.clone()),
        &1200,
        &VotingMode::Quadratic,
        &ProposalCategory::Financial,
    );

    // Quadratic voting: 100 tokens -> 10 voting weight
    client.cast_vote(&prop_id, &voter_b, &true, &100);
    // Founder casts 400 tokens -> 20 voting weight
    client.cast_vote(&prop_id, &founder, &true, &400);

    let prop = client.get_proposal(&prop_id);
    assert_eq!(prop.votes_for, 30);

    // Advance past voting period
    env.ledger().with_mut(|li| {
        li.timestamp += 3601;
    });

    let status = client.queue_proposal(&prop_id);
    assert_eq!(status, ProposalStatus::Queued);

    // Advance past timelock delay
    env.ledger().with_mut(|li| {
        li.timestamp += 1801;
    });

    client.execute_proposal(&prop_id);

    let executed = client.get_proposal(&prop_id);
    assert_eq!(executed.status, ProposalStatus::Executed);
    assert_eq!(client.get_parameter(&symbol_short!("TARIFF")), 150);
    assert_eq!(client.treasury_balance(), 3800);
}

// ── Time-weighted voting (#1056) ────────────────────────────────────────────

const YEAR: u64 = 365 * 24 * 3600;

fn setup_tw(env: &Env) -> (GovernanceDaoContractClient<'_>, Address) {
    env.mock_all_auths();
    let contract_id = env.register_contract(None, GovernanceDaoContract);
    let client = GovernanceDaoContractClient::new(env, &contract_id);
    let founder = Address::generate(env);
    client.initialize(&founder, &1000, &3600, &1800, &1800, &1800, &10);
    (client, founder)
}

#[test]
fn test_voting_power_grows_with_hold_duration() {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    let (client, _) = setup_tw(&env);
    let holder = Address::generate(&env);
    client.mint_governance_tokens(&holder, &100);

    assert_eq!(client.voting_power(&holder), 100);
    env.ledger().with_mut(|l| l.timestamp = 1_000 + YEAR / 2);
    assert_eq!(client.voting_power(&holder), 150);
    env.ledger().with_mut(|l| l.timestamp = 1_000 + 5 * YEAR);
    assert_eq!(client.voting_power(&holder), 200); // capped at +100%
}

#[test]
fn test_top_up_dilutes_hold_age() {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    let (client, _) = setup_tw(&env);
    let holder = Address::generate(&env);
    client.mint_governance_tokens(&holder, &100);
    env.ledger().with_mut(|l| l.timestamp = 1_000 + YEAR);
    client.mint_governance_tokens(&holder, &100);
    // Average age is half a year → +50% on 200 tokens.
    assert_eq!(client.voting_power(&holder), 300);
}

#[test]
fn test_lock_grants_boost() {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    let (client, _) = setup_tw(&env);
    let holder = Address::generate(&env);
    client.mint_governance_tokens(&holder, &100);
    client.lock_tokens(&holder, &100, &(4 * YEAR));
    assert_eq!(client.voting_power(&holder), 200);
    // Expired lock no longer boosts (hold bonus is capped at +100%).
    env.ledger()
        .with_mut(|l| l.timestamp = 1_000 + 4 * YEAR + 1);
    assert_eq!(client.voting_power(&holder), 200);
}

#[test]
#[should_panic(expected = "Cannot shorten lock")]
fn test_lock_cannot_be_shortened() {
    let env = Env::default();
    let (client, _) = setup_tw(&env);
    let holder = Address::generate(&env);
    client.mint_governance_tokens(&holder, &100);
    client.lock_tokens(&holder, &100, &YEAR);
    client.lock_tokens(&holder, &100, &(YEAR / 2));
}

#[test]
fn test_time_weighted_vote_counts_boost() {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    let (client, founder) = setup_tw(&env);
    let veteran = Address::generate(&env);
    client.mint_governance_tokens(&veteran, &100);
    env.ledger().with_mut(|l| l.timestamp = 1_000 + YEAR);

    let id = client.create_proposal(
        &founder,
        &String::from_str(&env, "TW"),
        &String::from_str(&env, "time weighted"),
        &symbol_short!("fee"),
        &5,
        &None,
        &0,
        &VotingMode::TimeWeighted,
        &ProposalCategory::Routine,
    );
    client.cast_vote(&id, &veteran, &true, &100);
    assert_eq!(client.get_proposal(&id).votes_for, 200);
}

#[test]
#[should_panic(expected = "Tokens acquired after proposal creation cannot vote")]
fn test_sybil_fresh_tokens_rejected() {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    let (client, founder) = setup_tw(&env);
    let id = client.create_proposal(
        &founder,
        &String::from_str(&env, "TW"),
        &String::from_str(&env, "time weighted"),
        &symbol_short!("fee"),
        &5,
        &None,
        &0,
        &VotingMode::TimeWeighted,
        &ProposalCategory::Routine,
    );
    env.ledger().with_mut(|l| l.timestamp = 1_010);
    let sybil = Address::generate(&env);
    client.mint_governance_tokens(&sybil, &50);
    client.cast_vote(&id, &sybil, &true, &50);
}

// ── Treasury multi-sig for large spends (#1329) ─────────────────────────────
//
// The real TreasurySigner set / approval tracking lives in the
// multisig_wallet contract (different soroban-sdk major), so the DAO side is
// tested against a mock exposing the same entry points the DAO calls:
// add/remove_treasury_signer, set_treasury_required_approvals and
// consume_treasury_spend.

use soroban_sdk::{contract, contractimpl, Symbol, Vec};
use stellar_solar_dao::TREASURY_MULTISIG_THRESHOLD;

#[contract]
pub struct MockTreasuryMultisig;

#[contractimpl]
impl MockTreasuryMultisig {
    pub fn add_treasury_signer(env: Env, signer: Address) {
        let mut signers = Self::signers(env.clone());
        signers.push_back(signer);
        env.storage()
            .instance()
            .set(&symbol_short!("signers"), &signers);
    }

    pub fn remove_treasury_signer(env: Env, signer: Address) {
        let mut kept = Vec::new(&env);
        for s in Self::signers(env.clone()).iter() {
            if s != signer {
                kept.push_back(s);
            }
        }
        env.storage()
            .instance()
            .set(&symbol_short!("signers"), &kept);
    }

    pub fn set_treasury_required_approvals(env: Env, required: u32) {
        env.storage()
            .instance()
            .set(&symbol_short!("required"), &required);
    }

    pub fn consume_treasury_spend(
        env: Env,
        dao_proposal_id: u64,
        recipient: Address,
        amount: i128,
    ) -> bool {
        env.storage()
            .instance()
            .set(&symbol_short!("last_id"), &dao_proposal_id);
        env.storage()
            .instance()
            .set(&symbol_short!("last_to"), &recipient);
        env.storage()
            .instance()
            .set(&symbol_short!("last_amt"), &amount);
        env.storage()
            .instance()
            .get(&symbol_short!("approved"))
            .unwrap_or(false)
    }

    // Test controls / views.
    pub fn mock_set_approved(env: Env, approved: bool) {
        env.storage()
            .instance()
            .set(&symbol_short!("approved"), &approved);
    }

    pub fn signers(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&symbol_short!("signers"))
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn required(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&symbol_short!("required"))
            .unwrap_or(0)
    }

    pub fn last_consumed(env: Env) -> (u64, Option<Address>, i128) {
        (
            env.storage()
                .instance()
                .get(&symbol_short!("last_id"))
                .unwrap_or(0),
            env.storage().instance().get(&symbol_short!("last_to")),
            env.storage()
                .instance()
                .get(&symbol_short!("last_amt"))
                .unwrap_or(0),
        )
    }
}

fn setup_treasury(env: &Env) -> (GovernanceDaoContractClient<'_>, Address, Address) {
    env.mock_all_auths();
    let contract_id = env.register_contract(None, GovernanceDaoContract);
    let client = GovernanceDaoContractClient::new(env, &contract_id);
    let founder = Address::generate(env);
    client.initialize(&founder, &1000, &3600, &1800, &1800, &1800, &10);
    client.deposit_treasury(&founder, &1_000_000);
    let recipient = Address::generate(env);
    (client, founder, recipient)
}

/// Create a proposal, pass it, queue it and advance past the time-lock.
/// Returns the proposal id, ready for `execute_proposal`.
fn pass_and_queue(
    env: &Env,
    client: &GovernanceDaoContractClient,
    founder: &Address,
    key: Symbol,
    value: i128,
    recipient: Option<Address>,
    amount: i128,
) -> u64 {
    let category = if amount > 0 {
        ProposalCategory::Financial
    } else {
        ProposalCategory::Routine
    };
    let id = client.create_proposal(
        founder,
        &String::from_str(env, "proposal"),
        &String::from_str(env, "proposal"),
        &key,
        &value,
        &recipient,
        &amount,
        &VotingMode::TokenWeighted,
        &category,
    );
    client.cast_vote(&id, founder, &true, &100);
    env.ledger().with_mut(|li| li.timestamp += 3601);
    assert_eq!(client.queue_proposal(&id), ProposalStatus::Queued);
    env.ledger().with_mut(|li| li.timestamp += 1801);
    id
}

#[test]
fn test_below_threshold_spend_needs_no_multisig() {
    let env = Env::default();
    let (client, founder, recipient) = setup_treasury(&env);
    assert_eq!(client.get_treasury_multisig(), None);

    // Exactly at the threshold executes on vote + time-lock alone.
    let id = pass_and_queue(
        &env,
        &client,
        &founder,
        symbol_short!("GRANT"),
        0,
        Some(recipient),
        TREASURY_MULTISIG_THRESHOLD,
    );
    client.execute_proposal(&id);
    assert_eq!(
        client.treasury_balance(),
        1_000_000 - TREASURY_MULTISIG_THRESHOLD
    );
}

#[test]
fn test_above_threshold_spend_blocked_without_multisig_or_approval() {
    let env = Env::default();
    let (client, founder, recipient) = setup_treasury(&env);
    let amount = TREASURY_MULTISIG_THRESHOLD + 1;

    // No multisig configured: large spend fails closed, funds do not move.
    let id = pass_and_queue(
        &env,
        &client,
        &founder,
        symbol_short!("GRANT"),
        0,
        Some(recipient.clone()),
        amount,
    );
    assert!(client.try_execute_proposal(&id).is_err());
    assert_eq!(client.treasury_balance(), 1_000_000);
    assert_eq!(client.get_proposal(&id).status, ProposalStatus::Queued);

    // Configure the multisig via a voted, time-locked TS_MSIG proposal.
    let mock_id = env.register_contract(None, MockTreasuryMultisig);
    let mock = MockTreasuryMultisigClient::new(&env, &mock_id);
    let cfg = pass_and_queue(
        &env,
        &client,
        &founder,
        symbol_short!("TS_MSIG"),
        0,
        Some(mock_id.clone()),
        0,
    );
    client.execute_proposal(&cfg);
    assert_eq!(client.get_treasury_multisig(), Some(mock_id));

    // Still blocked until treasury signers approve (mock: not approved).
    assert!(client.try_execute_proposal(&id).is_err());
    assert_eq!(client.treasury_balance(), 1_000_000);

    // Once M-of-N approval exists, the same proposal executes and the DAO
    // presents the exact (proposal, recipient, amount) tuple for checking.
    mock.mock_set_approved(&true);
    client.execute_proposal(&id);
    assert_eq!(client.treasury_balance(), 1_000_000 - amount);
    assert_eq!(mock.last_consumed(), (id, Some(recipient), amount));
}

#[test]
fn test_treasury_signers_appointed_and_removed_by_governance_proposal() {
    let env = Env::default();
    let (client, founder, _recipient) = setup_treasury(&env);
    let mock_id = env.register_contract(None, MockTreasuryMultisig);
    let mock = MockTreasuryMultisigClient::new(&env, &mock_id);
    let signer = Address::generate(&env);

    // Treasury-admin proposals may not also disburse funds.
    assert!(client
        .try_create_proposal(
            &founder,
            &String::from_str(&env, "bad"),
            &String::from_str(&env, "bad"),
            &symbol_short!("TS_ADD"),
            &0,
            &Some(signer.clone()),
            &100,
            &VotingMode::TokenWeighted,
            &ProposalCategory::Routine,
        )
        .is_err());

    let cfg = pass_and_queue(
        &env,
        &client,
        &founder,
        symbol_short!("TS_MSIG"),
        0,
        Some(mock_id),
        0,
    );
    client.execute_proposal(&cfg);

    // Appointment only takes effect at execution, after vote + time-lock.
    let add = pass_and_queue(
        &env,
        &client,
        &founder,
        symbol_short!("TS_ADD"),
        0,
        Some(signer.clone()),
        0,
    );
    assert_eq!(mock.signers().len(), 0);
    client.execute_proposal(&add);
    assert_eq!(mock.signers().len(), 1);
    assert_eq!(mock.signers().get(0), Some(signer.clone()));

    let cfg_m = pass_and_queue(&env, &client, &founder, symbol_short!("TS_CFG"), 3, None, 0);
    client.execute_proposal(&cfg_m);
    assert_eq!(mock.required(), 3);

    let del = pass_and_queue(
        &env,
        &client,
        &founder,
        symbol_short!("TS_DEL"),
        0,
        Some(signer),
        0,
    );
    client.execute_proposal(&del);
    assert_eq!(mock.signers().len(), 0);
}

// ── Proposal category timelocks (#1318) ────────────────────────────────────

#[test]
fn test_category_delays_are_measured_from_proposal_creation() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register_contract(None, GovernanceDaoContract);
    let client = GovernanceDaoContractClient::new(&env, &contract_id);
    let founder = Address::generate(&env);
    client.initialize(&founder, &1000, &10, &100, &200, &300, &1);
    let created_at = env.ledger().timestamp();

    assert!(client
        .try_create_proposal(
            &founder,
            &String::from_str(&env, "misclassified payout"),
            &String::from_str(&env, "payout must use the Financial delay"),
            &symbol_short!("PAYOUT"),
            &0,
            &Some(Address::generate(&env)),
            &1,
            &VotingMode::TokenWeighted,
            &ProposalCategory::Routine,
        )
        .is_err());

    let routine = client.create_proposal(
        &founder,
        &String::from_str(&env, "routine"),
        &String::from_str(&env, "routine proposal"),
        &symbol_short!("ROUTINE"),
        &1,
        &None,
        &0,
        &VotingMode::TokenWeighted,
        &ProposalCategory::Routine,
    );
    let financial = client.create_proposal(
        &founder,
        &String::from_str(&env, "financial"),
        &String::from_str(&env, "financial proposal"),
        &symbol_short!("FINANCE"),
        &1,
        &None,
        &0,
        &VotingMode::TokenWeighted,
        &ProposalCategory::Financial,
    );
    let upgrade = client.create_proposal(
        &founder,
        &String::from_str(&env, "upgrade"),
        &String::from_str(&env, "upgrade proposal"),
        &symbol_short!("UPGRADE"),
        &1,
        &None,
        &0,
        &VotingMode::TokenWeighted,
        &ProposalCategory::Upgrade,
    );
    for id in [routine, financial, upgrade] {
        client.cast_vote(&id, &founder, &true, &100);
    }

    env.ledger().with_mut(|l| l.timestamp = created_at + 11);
    for id in [routine, financial, upgrade] {
        assert_eq!(client.queue_proposal(&id), ProposalStatus::Queued);
    }
    assert_eq!(
        client.get_proposal(&routine).execution_eta,
        created_at + 100
    );
    assert_eq!(
        client.get_proposal(&financial).execution_eta,
        created_at + 200
    );
    assert_eq!(
        client.get_proposal(&upgrade).execution_eta,
        created_at + 300
    );

    env.ledger().with_mut(|l| l.timestamp = created_at + 99);
    assert!(client.try_execute_proposal(&routine).is_err());
    env.ledger().with_mut(|l| l.timestamp = created_at + 100);
    client.execute_proposal(&routine);
    assert!(client.try_execute_proposal(&financial).is_err());
    assert!(client.try_execute_proposal(&upgrade).is_err());

    env.ledger().with_mut(|l| l.timestamp = created_at + 200);
    client.execute_proposal(&financial);
    assert!(client.try_execute_proposal(&upgrade).is_err());
    env.ledger().with_mut(|l| l.timestamp = created_at + 300);
    client.execute_proposal(&upgrade);
}

#[test]
fn test_timelock_changes_require_upgrade_governance_and_the_upgrade_delay() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register_contract(None, GovernanceDaoContract);
    let client = GovernanceDaoContractClient::new(&env, &contract_id);
    let founder = Address::generate(&env);
    client.initialize(&founder, &1000, &10, &5, &20, &50, &1);
    let created_at = env.ledger().timestamp();

    assert!(client
        .try_create_proposal(
            &founder,
            &String::from_str(&env, "invalid timelock"),
            &String::from_str(&env, "must be an Upgrade proposal"),
            &symbol_short!("TL_ROUT"),
            &3,
            &None,
            &0,
            &VotingMode::TokenWeighted,
            &ProposalCategory::Routine,
        )
        .is_err());

    let change = client.create_proposal(
        &founder,
        &String::from_str(&env, "change routine delay"),
        &String::from_str(&env, "governance-approved delay change"),
        &symbol_short!("TL_ROUT"),
        &3,
        &None,
        &0,
        &VotingMode::TokenWeighted,
        &ProposalCategory::Upgrade,
    );
    client.cast_vote(&change, &founder, &true, &100);
    env.ledger().with_mut(|l| l.timestamp = created_at + 11);
    assert_eq!(client.queue_proposal(&change), ProposalStatus::Queued);
    assert_eq!(client.get_timelock_delay(&ProposalCategory::Routine), 5);
    env.ledger().with_mut(|l| l.timestamp = created_at + 49);
    assert!(client.try_execute_proposal(&change).is_err());
    env.ledger().with_mut(|l| l.timestamp = created_at + 50);
    client.execute_proposal(&change);
    assert_eq!(client.get_timelock_delay(&ProposalCategory::Routine), 3);
}
