//! DAO treasury multi-sig tests (#1329): TreasurySigner role, M-of-N approval
//! for spends above `TREASURY_MULTISIG_THRESHOLD`, governance-only signer
//! administration.
use ed25519_dalek::SigningKey;
use multisig_wallet::{
    MultisigWallet, MultisigWalletClient, TreasurySpendStatus, WalletError,
    TREASURY_MULTISIG_THRESHOLD,
};
use soroban_sdk::{
    testutils::Address as _,
    vec, Address, BytesN, Env, Vec,
};

fn deploy(env: &Env) -> MultisigWalletClient<'static> {
    let key = SigningKey::from_bytes(&[1u8; 32]);
    let signers = Vec::from_iter(
        env,
        [BytesN::from_array(env, &key.verifying_key().to_bytes())],
    );
    let id = env.register(MultisigWallet, (signers, 1u32));
    MultisigWalletClient::new(env, &id)
}

/// Wallet with governance (the DAO) configured and `n` treasury signers
/// appointed. Returns (client, governance, treasury signers).
fn setup(env: &Env, n: usize) -> (MultisigWalletClient<'static>, Address, std::vec::Vec<Address>) {
    env.mock_all_auths();
    let wallet = deploy(env);
    let governance = Address::generate(env);
    wallet.set_treasury_governance(&governance);
    let signers: std::vec::Vec<Address> = (0..n).map(|_| Address::generate(env)).collect();
    for signer in &signers {
        wallet.add_treasury_signer(signer);
    }
    (wallet, governance, signers)
}

#[test]
fn below_threshold_spend_needs_no_multisig_approval() {
    let env = Env::default();
    let (wallet, _gov, _signers) = setup(&env, 2);
    let recipient = Address::generate(&env);

    // Exactly at the threshold: no approval required.
    let id = wallet.propose_treasury_spend(&7, &recipient, &TREASURY_MULTISIG_THRESHOLD);
    let spend = wallet.get_treasury_spend(&id).unwrap();
    assert_eq!(spend.status, TreasurySpendStatus::NotRequired);
    assert_eq!(spend.required_approvals, 0);
    assert_eq!(wallet.get_pending_treasury_approvals(), vec![&env]);

    // The DAO can consume it immediately, exactly once.
    assert!(wallet.consume_treasury_spend(&7, &recipient, &TREASURY_MULTISIG_THRESHOLD));
    assert_eq!(
        wallet.try_consume_treasury_spend(&7, &recipient, &TREASURY_MULTISIG_THRESHOLD),
        Err(Ok(WalletError::TreasurySpendNotPending))
    );
}

#[test]
fn above_threshold_spend_blocked_until_m_approvals() {
    let env = Env::default();
    let (wallet, _gov, signers) = setup(&env, 3);
    let recipient = Address::generate(&env);
    let amount = TREASURY_MULTISIG_THRESHOLD + 1;

    let id = wallet.propose_treasury_spend(&9, &recipient, &amount);
    let spend = wallet.get_treasury_spend_by_proposal(&9).unwrap();
    assert_eq!(spend.status, TreasurySpendStatus::Pending);
    assert_eq!(spend.required_approvals, 2); // default M-of-N, N = 3
    assert_eq!(wallet.get_pending_treasury_approvals().len(), 1);

    // Blocked with zero approvals.
    assert_eq!(
        wallet.try_consume_treasury_spend(&9, &recipient, &amount),
        Err(Ok(WalletError::TreasurySpendNotApproved))
    );

    // Outsiders cannot approve; one approval is not enough (M = 2).
    let outsider = Address::generate(&env);
    assert_eq!(
        wallet.try_approve_treasury_spend(&outsider, &id),
        Err(Ok(WalletError::NotTreasurySigner))
    );
    assert_eq!(
        wallet.approve_treasury_spend(&signers[0], &id),
        TreasurySpendStatus::Pending
    );
    // The same signer cannot count twice.
    assert_eq!(
        wallet.try_approve_treasury_spend(&signers[0], &id),
        Err(Ok(WalletError::AlreadyApproved))
    );
    assert_eq!(
        wallet.try_consume_treasury_spend(&9, &recipient, &amount),
        Err(Ok(WalletError::TreasurySpendNotApproved))
    );

    // Second distinct approval reaches M-of-N.
    assert_eq!(
        wallet.approve_treasury_spend(&signers[1], &id),
        TreasurySpendStatus::Approved
    );
    assert_eq!(wallet.get_pending_treasury_approvals().len(), 0);

    // Approval is bound to the exact tuple: a different amount/recipient
    // cannot ride on it, and it can only be consumed once.
    assert_eq!(
        wallet.try_consume_treasury_spend(&9, &recipient, &(amount + 1)),
        Err(Ok(WalletError::TreasurySpendMismatch))
    );
    let other = Address::generate(&env);
    assert_eq!(
        wallet.try_consume_treasury_spend(&9, &other, &amount),
        Err(Ok(WalletError::TreasurySpendMismatch))
    );
    assert!(wallet.consume_treasury_spend(&9, &recipient, &amount));
    assert_eq!(
        wallet.try_consume_treasury_spend(&9, &recipient, &amount),
        Err(Ok(WalletError::TreasurySpendNotPending))
    );
}

#[test]
fn treasury_signer_administration_requires_governance() {
    let env = Env::default();
    let wallet = deploy(&env);
    let signer = Address::generate(&env);

    // No governance configured: nobody can appoint treasury signers.
    env.mock_all_auths();
    assert_eq!(
        wallet.try_add_treasury_signer(&signer),
        Err(Ok(WalletError::GovernanceNotSet))
    );

    // With governance set, appointment works under its authorization...
    let governance = Address::generate(&env);
    wallet.set_treasury_governance(&governance);
    wallet.add_treasury_signer(&signer);
    assert!(wallet.is_treasury_signer(&signer));
    assert_eq!(wallet.get_treasury_signers().len(), 1);
    assert_eq!(
        wallet.try_add_treasury_signer(&signer),
        Err(Ok(WalletError::TreasurySignerAlreadyExists))
    );

    // ...but not without it: clearing mocked auths makes add/remove fail.
    env.mock_auths(&[]);
    let other = Address::generate(&env);
    assert!(wallet.try_add_treasury_signer(&other).is_err());
    assert!(wallet.try_remove_treasury_signer(&signer).is_err());
    assert!(wallet.is_treasury_signer(&signer));
}

#[test]
fn removing_signer_below_required_approvals_is_rejected() {
    let env = Env::default();
    let (wallet, _gov, signers) = setup(&env, 2); // M defaults to 2

    // Removal would leave 1 signer for M = 2: rejected until M is lowered.
    assert_eq!(
        wallet.try_remove_treasury_signer(&signers[0]),
        Err(Ok(WalletError::InvalidRequiredApprovals))
    );
    wallet.set_treasury_required_approvals(&1);
    wallet.remove_treasury_signer(&signers[0]);
    assert!(!wallet.is_treasury_signer(&signers[0]));

    // A removed signer can no longer approve.
    let recipient = Address::generate(&env);
    let id = wallet.propose_treasury_spend(&3, &recipient, &(TREASURY_MULTISIG_THRESHOLD + 1));
    assert_eq!(
        wallet.try_approve_treasury_spend(&signers[0], &id),
        Err(Ok(WalletError::NotTreasurySigner))
    );
    assert_eq!(
        wallet.approve_treasury_spend(&signers[1], &id),
        TreasurySpendStatus::Approved // M = 1 now
    );

    let missing = Address::generate(&env);
    assert_eq!(
        wallet.try_remove_treasury_signer(&missing),
        Err(Ok(WalletError::TreasurySignerNotFound))
    );
}

#[test]
fn duplicate_or_invalid_spend_records_are_rejected() {
    let env = Env::default();
    let (wallet, _gov, _signers) = setup(&env, 2);
    let recipient = Address::generate(&env);

    wallet.propose_treasury_spend(&5, &recipient, &100);
    assert_eq!(
        wallet.try_propose_treasury_spend(&5, &recipient, &200),
        Err(Ok(WalletError::DuplicateTreasurySpend))
    );
    assert_eq!(
        wallet.try_propose_treasury_spend(&6, &recipient, &0),
        Err(Ok(WalletError::InvalidTreasuryAmount))
    );
    assert_eq!(
        wallet.try_set_treasury_required_approvals(&0),
        Err(Ok(WalletError::InvalidRequiredApprovals))
    );
    assert_eq!(
        wallet.try_set_treasury_required_approvals(&3), // only 2 signers
        Err(Ok(WalletError::InvalidRequiredApprovals))
    );
}
