#![cfg(test)]
//! Vote delegation / liquid democracy (#1378).
use soroban_sdk::{symbol_short, testutils::Address as _, Address, Env, String};
use stellar_solar_dao::{
    DaoError, GovernanceDaoContract, GovernanceDaoContractClient, ProposalCategory, VotingMode,
};

fn setup(env: &Env) -> (GovernanceDaoContractClient<'_>, Address) {
    env.mock_all_auths();
    let id = env.register_contract(None, GovernanceDaoContract);
    let client = GovernanceDaoContractClient::new(env, &id);
    let founder = Address::generate(env);
    client.initialize(&founder, &1000, &3600, &1800, &1800, &1800, &10);
    (client, founder)
}

fn proposal(env: &Env, client: &GovernanceDaoContractClient<'_>, proposer: &Address) -> u64 {
    client.create_proposal(
        proposer,
        &String::from_str(env, "Tariff"),
        &String::from_str(env, "Change tariff"),
        &symbol_short!("TARIFF"),
        &150,
        &None,
        &0,
        &VotingMode::TokenWeighted,
        &ProposalCategory::Routine,
    )
}

fn holders(env: &Env, client: &GovernanceDaoContractClient<'_>, n: usize) -> std::vec::Vec<Address> {
    (0..n)
        .map(|i| {
            let a = Address::generate(env);
            client.mint_governance_tokens(&a, &(10 * (i as i128 + 1)));
            a
        })
        .collect()
}

/// Build a chain a[0] -> a[1] -> ... -> a[len] and check the head of the
/// chain holds the summed power of every member.
fn check_chain(len: usize) {
    let env = Env::default();
    let (client, founder) = setup(&env);
    let a = holders(&env, &client, len + 1);
    for i in 0..len {
        client.delegate(&a[i], &a[i + 1]);
    }
    let expected: i128 = (0..=len).map(|i| 10 * (i as i128 + 1)).sum();
    assert_eq!(client.effective_power(&a[len]), expected);
    for i in 0..len {
        assert_eq!(client.effective_power(&a[i]), 0);
    }

    let pid = proposal(&env, &client, &founder);
    client.cast_vote(&pid, &a[len], &true, &expected);
    assert_eq!(client.get_proposal(&pid).votes_for, expected);
}

#[test]
fn delegation_chain_length_1() {
    check_chain(1);
}

#[test]
fn delegation_chain_length_2() {
    check_chain(2);
}

#[test]
fn delegation_chain_length_3() {
    check_chain(3);
}

#[test]
fn circular_delegation_rejected() {
    let env = Env::default();
    let (client, _) = setup(&env);
    let a = holders(&env, &client, 3);
    client.delegate(&a[0], &a[1]);
    client.delegate(&a[1], &a[2]);
    let err = client.try_delegate(&a[2], &a[0]).unwrap_err().unwrap();
    assert_eq!(err, DaoError::CircularDelegation.into());
    let err = client.try_delegate(&a[1], &a[0]).unwrap_err().unwrap();
    assert_eq!(err, DaoError::CircularDelegation.into());
    let err = client.try_delegate(&a[0], &a[0]).unwrap_err().unwrap();
    assert_eq!(err, DaoError::SelfDelegation.into());
}

#[test]
fn delegator_cannot_vote_directly() {
    let env = Env::default();
    let (client, founder) = setup(&env);
    let a = holders(&env, &client, 2);
    client.delegate(&a[0], &a[1]);
    let pid = proposal(&env, &client, &founder);
    assert!(client.try_cast_vote(&pid, &a[0], &true, &10).is_err());
}

#[test]
fn revocation_across_proposal_lifecycle() {
    let env = Env::default();
    let (client, founder) = setup(&env);
    let a = holders(&env, &client, 2); // a0 = 10, a1 = 20
    client.delegate(&a[0], &a[1]);

    let p1 = proposal(&env, &client, &founder);
    let p2 = proposal(&env, &client, &founder);

    // Delegatee votes on p1 with the delegated power.
    client.cast_vote(&p1, &a[1], &true, &30);
    assert_eq!(client.get_proposal(&p1).votes_for, 30);

    // Revoke: p1 already counted a0 so a0 cannot vote there again...
    client.undelegate(&a[0]);
    assert_eq!(client.get_delegate(&a[0]), None);
    assert!(client.try_cast_vote(&p1, &a[0], &false, &10).is_err());

    // ...but on the not-yet-voted p2 each votes with its own power.
    assert!(client.try_cast_vote(&p2, &a[1], &true, &30).is_err());
    client.cast_vote(&p2, &a[1], &true, &20);
    client.cast_vote(&p2, &a[0], &false, &10);
    let p = client.get_proposal(&p2);
    assert_eq!((p.votes_for, p.votes_against), (20, 10));

    let err = client.try_undelegate(&a[0]).unwrap_err().unwrap();
    assert_eq!(err, DaoError::NotDelegating.into());
}

#[test]
fn redelegation_moves_power() {
    let env = Env::default();
    let (client, _) = setup(&env);
    let a = holders(&env, &client, 3); // 10, 20, 30
    client.delegate(&a[0], &a[1]);
    assert_eq!(client.effective_power(&a[1]), 30);
    client.delegate(&a[0], &a[2]);
    assert_eq!(client.effective_power(&a[1]), 20);
    assert_eq!(client.effective_power(&a[2]), 40);
}
