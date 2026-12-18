//! N-of-M multi-signature wallet for organizational accounts (Issue #872).
//!
//! This is a Soroban *custom account*: once deployed, its contract address can
//! own meters, pay for energy and hold certificates in the SolarGrid contract
//! exactly like a regular Stellar account. Whenever another contract calls
//! `require_auth()` on the wallet's address, the Soroban host invokes
//! [`MultisigWallet::__check_auth`], which only succeeds when at least
//! `threshold` distinct registered signers have signed the authorization
//! payload.
//!
//! Signers are ed25519 public keys, i.e. the raw keys behind ordinary Stellar
//! `G...` accounts, so each member signs with their existing wallet via
//! SEP-43 `signAuthEntry` (which signs exactly the Soroban authorization
//! payload).
//!
//! Signer-set management (`add_signer`, `remove_signer`, `set_threshold`)
//! authorizes against the wallet itself, so changing the set requires the same
//! N-of-M approval as spending from it.
//!
//! ## DAO treasury multi-sig (#1329)
//!
//! On top of the wallet signers, this contract carries a distinct
//! `TreasurySigner` role used to gate large DAO treasury spends. A spend
//! above [`TREASURY_MULTISIG_THRESHOLD`] (in the DAO's treasury units) needs
//! M-of-N treasury-signer approvals *in addition to* a passing, time-locked
//! DAO vote: the DAO's `execute_proposal` calls `consume_treasury_spend`,
//! which only succeeds once enough distinct treasury signers have approved
//! the exact `(dao_proposal_id, recipient, amount)` tuple, and marks the
//! approval executed so it cannot be replayed. Spends at or below the
//! threshold need no treasury approval.
//!
//! Treasury signers are appointed/removed only by the configured governance
//! address (the DAO contract), i.e. only as the effect of an executed DAO
//! proposal that has passed a vote and the DAO time-lock; there is no direct
//! admin path. The governance address itself is set by the wallet's own
//! N-of-M signers (`set_treasury_governance`), which is the bootstrap hook:
//! deploy the DAO, then point the wallet at it once.

#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    Address, BytesN, Env, Vec,
};

/// Upper bound on the signer set, which bounds the cost of `__check_auth`.
pub const MAX_SIGNERS: u32 = 20;

/// Treasury spends strictly above this amount (DAO treasury units, the same
/// units as the DAO's `treasury_amount`) additionally require M-of-N
/// treasury-signer approval. Keep in sync with the DAO contract's constant
/// of the same name. Governance may retune the stored value via
/// `set_treasury_threshold_amount`; this is the default.
pub const TREASURY_MULTISIG_THRESHOLD: i128 = 10_000;

/// Default M in the M-of-N treasury approval requirement.
pub const DEFAULT_TREASURY_REQUIRED_APPROVALS: u32 = 2;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum WalletError {
    /// Threshold is zero or larger than the number of signers.
    InvalidThreshold = 1,
    /// A public key appears more than once in the signer set.
    DuplicateSigner = 2,
    /// The signer set would exceed [`MAX_SIGNERS`] or become empty.
    InvalidSignerCount = 3,
    /// Fewer valid signatures than the threshold were provided.
    NotEnoughSignatures = 4,
    /// A signature was made by a key that is not a registered signer.
    UnknownSigner = 5,
    /// Signatures must be ordered by strictly increasing public key, which
    /// also rules out counting one signer twice.
    SignaturesNotSorted = 6,
    /// `remove_signer` was called for a key that is not a signer.
    SignerNotFound = 7,
    /// `add_signer` was called for a key that is already a signer.
    SignerAlreadyExists = 8,
    /// No governance (DAO) address has been configured yet.
    GovernanceNotSet = 9,
    /// Approver does not hold the TreasurySigner role.
    NotTreasurySigner = 10,
    /// `add_treasury_signer` was called for an existing treasury signer.
    TreasurySignerAlreadyExists = 11,
    /// `remove_treasury_signer` was called for a non-treasury-signer.
    TreasurySignerNotFound = 12,
    /// No treasury spend with that id / DAO proposal id exists.
    TreasurySpendNotFound = 13,
    /// An approval record already exists for that DAO proposal.
    DuplicateTreasurySpend = 14,
    /// That treasury signer has already approved this spend.
    AlreadyApproved = 15,
    /// Spend is not pending (already approved, executed, or not required).
    TreasurySpendNotPending = 16,
    /// Spend has not reached the required number of approvals.
    TreasurySpendNotApproved = 17,
    /// Treasury spend amount must be positive.
    InvalidTreasuryAmount = 18,
    /// Required approvals must be between 1 and the treasury signer count.
    InvalidRequiredApprovals = 19,
    /// `(recipient, amount)` does not match the approved spend record.
    TreasurySpendMismatch = 20,
}

/// One member's signature over the Soroban authorization payload.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signature {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

/// Emitted whenever the signer set or threshold is configured or changed.
#[contractevent(topics = ["msig_cfg"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignersUpdated {
    pub signer_count: u32,
    pub threshold: u32,
}

/// An address holding the TreasurySigner role (#1329).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySigner {
    pub address: Address,
    pub appointed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TreasurySpendStatus {
    /// At/below the threshold: no treasury approval needed.
    NotRequired,
    /// Above the threshold, still collecting approvals.
    Pending,
    /// M-of-N reached; the DAO may execute the spend once.
    Approved,
    /// Consumed by the DAO's `execute_proposal`; cannot be replayed.
    Executed,
}

/// Approval record for one DAO treasury spend, keyed by DAO proposal id.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySpend {
    pub id: u64,
    pub dao_proposal_id: u64,
    pub recipient: Address,
    pub amount: i128,
    pub approvals: Vec<Address>,
    pub required_approvals: u32,
    pub status: TreasurySpendStatus,
    pub created_at: u64,
}

/// Treasury multi-sig configuration, as exposed to the backend.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryConfig {
    pub threshold_amount: i128,
    pub required_approvals: u32,
    pub governance: Option<Address>,
}

/// Emitted when a treasury signer is appointed (`added`) or removed.
#[contractevent(topics = ["tr_signer"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySignerChanged {
    pub signer: Address,
    pub added: bool,
    pub signer_count: u32,
}

/// Emitted when an approval record for a DAO treasury spend is created.
#[contractevent(topics = ["tr_spend"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySpendProposed {
    pub spend_id: u64,
    pub dao_proposal_id: u64,
    pub amount: i128,
    pub required_approvals: u32,
}

/// Emitted on each treasury-signer approval; `approved` is true once M-of-N
/// has been reached.
#[contractevent(topics = ["tr_appr"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySpendApproved {
    pub spend_id: u64,
    pub signer: Address,
    pub approvals: u32,
    pub approved: bool,
}

/// Emitted when the DAO consumes an approved spend at execution time.
#[contractevent(topics = ["tr_exec"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySpendExecuted {
    pub spend_id: u64,
    pub dao_proposal_id: u64,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Signers,
    Threshold,
    TreasurySigners,
    TreasuryGovernance,
    TreasuryThresholdAmount,
    TreasuryRequiredApprovals,
    TreasurySpend(u64),
    TreasurySpendCount,
    TreasurySpendByProposal(u64),
}

#[contract]
pub struct MultisigWallet;

fn signers(env: &Env) -> Vec<BytesN<32>> {
    env.storage()
        .instance()
        .get(&DataKey::Signers)
        .unwrap_or_else(|| Vec::new(env))
}

fn threshold(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&DataKey::Threshold)
        .unwrap_or(0)
}

fn validate(signers: &Vec<BytesN<32>>, threshold: u32) -> Result<(), WalletError> {
    if signers.is_empty() || signers.len() > MAX_SIGNERS {
        return Err(WalletError::InvalidSignerCount);
    }
    if threshold == 0 || threshold > signers.len() {
        return Err(WalletError::InvalidThreshold);
    }
    for i in 0..signers.len() {
        for j in (i + 1)..signers.len() {
            if signers.get_unchecked(i) == signers.get_unchecked(j) {
                return Err(WalletError::DuplicateSigner);
            }
        }
    }
    Ok(())
}

fn store(env: &Env, signers: &Vec<BytesN<32>>, threshold: u32) {
    env.storage().instance().set(&DataKey::Signers, signers);
    env.storage()
        .instance()
        .set(&DataKey::Threshold, &threshold);
    SignersUpdated {
        signer_count: signers.len(),
        threshold,
    }
    .publish(env);
}

fn treasury_signers(env: &Env) -> Vec<TreasurySigner> {
    env.storage()
        .instance()
        .get(&DataKey::TreasurySigners)
        .unwrap_or_else(|| Vec::new(env))
}

fn treasury_threshold_amount(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::TreasuryThresholdAmount)
        .unwrap_or(TREASURY_MULTISIG_THRESHOLD)
}

fn treasury_required_approvals(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&DataKey::TreasuryRequiredApprovals)
        .unwrap_or(DEFAULT_TREASURY_REQUIRED_APPROVALS)
}

/// Require authorization from the configured governance (DAO) address. This
/// is the only path that may appoint/remove treasury signers or retune the
/// treasury config, so those changes can only happen as the effect of a
/// voted, time-locked DAO proposal executing and calling into this contract.
fn require_governance(env: &Env) -> Result<Address, WalletError> {
    let governance: Address = env
        .storage()
        .instance()
        .get(&DataKey::TreasuryGovernance)
        .ok_or(WalletError::GovernanceNotSet)?;
    governance.require_auth();
    Ok(governance)
}

fn load_treasury_spend(env: &Env, spend_id: u64) -> Result<TreasurySpend, WalletError> {
    env.storage()
        .instance()
        .get(&DataKey::TreasurySpend(spend_id))
        .ok_or(WalletError::TreasurySpendNotFound)
}

#[contractimpl]
impl MultisigWallet {
    /// Deploy the wallet with its initial signer set and approval threshold.
    pub fn __constructor(
        env: Env,
        signers: Vec<BytesN<32>>,
        threshold: u32,
    ) -> Result<(), WalletError> {
        validate(&signers, threshold)?;
        store(&env, &signers, threshold);
        Ok(())
    }

    pub fn get_signers(env: Env) -> Vec<BytesN<32>> {
        signers(&env)
    }

    pub fn get_threshold(env: Env) -> u32 {
        threshold(&env)
    }

    /// Add a signer. Requires N-of-M approval from the current signers.
    pub fn add_signer(env: Env, signer: BytesN<32>) -> Result<(), WalletError> {
        env.current_contract_address().require_auth();
        let mut set = signers(&env);
        if set.contains(&signer) {
            return Err(WalletError::SignerAlreadyExists);
        }
        set.push_back(signer);
        let t = threshold(&env);
        validate(&set, t)?;
        store(&env, &set, t);
        Ok(())
    }

    /// Remove a signer. Requires N-of-M approval; fails if the remaining set
    /// could no longer reach the threshold.
    pub fn remove_signer(env: Env, signer: BytesN<32>) -> Result<(), WalletError> {
        env.current_contract_address().require_auth();
        let set = signers(&env);
        let mut kept = Vec::new(&env);
        for s in set.iter() {
            if s != signer {
                kept.push_back(s);
            }
        }
        if kept.len() == set.len() {
            return Err(WalletError::SignerNotFound);
        }
        let t = threshold(&env);
        validate(&kept, t)?;
        store(&env, &kept, t);
        Ok(())
    }

    /// Change the approval threshold. Requires N-of-M approval under the
    /// current threshold.
    pub fn set_threshold(env: Env, new_threshold: u32) -> Result<(), WalletError> {
        env.current_contract_address().require_auth();
        let set = signers(&env);
        validate(&set, new_threshold)?;
        store(&env, &set, new_threshold);
        Ok(())
    }

    // ── DAO treasury multi-sig (#1329) ───────────────────────────────────

    /// Bootstrap hook: point the treasury role at the DAO contract. Requires
    /// the wallet's own N-of-M approval, like any signer-set change. After
    /// this, treasury-signer appointment/removal is governance-only.
    pub fn set_treasury_governance(env: Env, governance: Address) {
        env.current_contract_address().require_auth();
        env.storage()
            .instance()
            .set(&DataKey::TreasuryGovernance, &governance);
    }

    pub fn get_treasury_config(env: Env) -> TreasuryConfig {
        TreasuryConfig {
            threshold_amount: treasury_threshold_amount(&env),
            required_approvals: treasury_required_approvals(&env),
            governance: env.storage().instance().get(&DataKey::TreasuryGovernance),
        }
    }

    pub fn get_treasury_signers(env: Env) -> Vec<TreasurySigner> {
        treasury_signers(&env)
    }

    pub fn is_treasury_signer(env: Env, address: Address) -> bool {
        treasury_signers(&env).iter().any(|s| s.address == address)
    }

    /// Appoint a treasury signer. Governance (DAO) only: in practice this is
    /// called by the DAO while executing a voted, time-locked proposal.
    pub fn add_treasury_signer(env: Env, signer: Address) -> Result<(), WalletError> {
        require_governance(&env)?;
        let mut set = treasury_signers(&env);
        if set.iter().any(|s| s.address == signer) {
            return Err(WalletError::TreasurySignerAlreadyExists);
        }
        if set.len() >= MAX_SIGNERS {
            return Err(WalletError::InvalidSignerCount);
        }
        set.push_back(TreasurySigner {
            address: signer.clone(),
            appointed_at: env.ledger().timestamp(),
        });
        env.storage().instance().set(&DataKey::TreasurySigners, &set);
        TreasurySignerChanged {
            signer,
            added: true,
            signer_count: set.len(),
        }
        .publish(&env);
        Ok(())
    }

    /// Remove a treasury signer. Governance (DAO) only. Fails if the
    /// remaining set could no longer reach the required approvals, so a
    /// removal can never silently make large spends unexecutable; lower M
    /// first (also via governance) if that is intended.
    pub fn remove_treasury_signer(env: Env, signer: Address) -> Result<(), WalletError> {
        require_governance(&env)?;
        let set = treasury_signers(&env);
        let mut kept = Vec::new(&env);
        for s in set.iter() {
            if s.address != signer {
                kept.push_back(s);
            }
        }
        if kept.len() == set.len() {
            return Err(WalletError::TreasurySignerNotFound);
        }
        if kept.len() < treasury_required_approvals(&env) {
            return Err(WalletError::InvalidRequiredApprovals);
        }
        env.storage()
            .instance()
            .set(&DataKey::TreasurySigners, &kept);
        TreasurySignerChanged {
            signer,
            added: false,
            signer_count: kept.len(),
        }
        .publish(&env);
        Ok(())
    }

    /// Set M in M-of-N. Governance (DAO) only; M must be reachable by the
    /// current treasury signer set (or any positive value before the first
    /// signers are appointed, so M can be configured ahead of appointment).
    pub fn set_treasury_required_approvals(
        env: Env,
        required: u32,
    ) -> Result<(), WalletError> {
        require_governance(&env)?;
        let n = treasury_signers(&env).len();
        if required == 0 || required > MAX_SIGNERS || (n > 0 && required > n) {
            return Err(WalletError::InvalidRequiredApprovals);
        }
        env.storage()
            .instance()
            .set(&DataKey::TreasuryRequiredApprovals, &required);
        Ok(())
    }

    /// Retune the large-spend threshold amount. Governance (DAO) only.
    pub fn set_treasury_threshold_amount(env: Env, amount: i128) -> Result<(), WalletError> {
        require_governance(&env)?;
        if amount < 0 {
            return Err(WalletError::InvalidTreasuryAmount);
        }
        env.storage()
            .instance()
            .set(&DataKey::TreasuryThresholdAmount, &amount);
        Ok(())
    }

    /// Open the approval record for a DAO treasury spend. Permissionless by
    /// design: the record is bound to the exact `(dao_proposal_id,
    /// recipient, amount)` tuple and the DAO re-checks that tuple against
    /// its own proposal at execution, so creating a record grants nothing —
    /// only treasury-signer approvals count. One record per DAO proposal.
    /// Spends at/below the threshold are recorded as `NotRequired`.
    pub fn propose_treasury_spend(
        env: Env,
        dao_proposal_id: u64,
        recipient: Address,
        amount: i128,
    ) -> Result<u64, WalletError> {
        if amount <= 0 {
            return Err(WalletError::InvalidTreasuryAmount);
        }
        if env
            .storage()
            .instance()
            .has(&DataKey::TreasurySpendByProposal(dao_proposal_id))
        {
            return Err(WalletError::DuplicateTreasurySpend);
        }
        let above = amount > treasury_threshold_amount(&env);
        let required = if above {
            treasury_required_approvals(&env)
        } else {
            0
        };
        let count: u64 = env
            .storage()
            .instance()
            .get(&DataKey::TreasurySpendCount)
            .unwrap_or(0);
        let id = count + 1;
        let spend = TreasurySpend {
            id,
            dao_proposal_id,
            recipient,
            amount,
            approvals: Vec::new(&env),
            required_approvals: required,
            status: if above {
                TreasurySpendStatus::Pending
            } else {
                TreasurySpendStatus::NotRequired
            },
            created_at: env.ledger().timestamp(),
        };
        env.storage().instance().set(&DataKey::TreasurySpend(id), &spend);
        env.storage()
            .instance()
            .set(&DataKey::TreasurySpendByProposal(dao_proposal_id), &id);
        env.storage()
            .instance()
            .set(&DataKey::TreasurySpendCount, &id);
        TreasurySpendProposed {
            spend_id: id,
            dao_proposal_id,
            amount,
            required_approvals: required,
        }
        .publish(&env);
        Ok(id)
    }

    /// Approve a pending large spend. Caller must hold the TreasurySigner
    /// role and authorize as themselves; each signer counts once.
    pub fn approve_treasury_spend(
        env: Env,
        signer: Address,
        spend_id: u64,
    ) -> Result<TreasurySpendStatus, WalletError> {
        signer.require_auth();
        if !treasury_signers(&env).iter().any(|s| s.address == signer) {
            return Err(WalletError::NotTreasurySigner);
        }
        let mut spend = load_treasury_spend(&env, spend_id)?;
        if spend.status != TreasurySpendStatus::Pending {
            return Err(WalletError::TreasurySpendNotPending);
        }
        if spend.approvals.contains(&signer) {
            return Err(WalletError::AlreadyApproved);
        }
        spend.approvals.push_back(signer.clone());
        let approved = spend.approvals.len() >= spend.required_approvals;
        if approved {
            spend.status = TreasurySpendStatus::Approved;
        }
        let status = spend.status.clone();
        env.storage()
            .instance()
            .set(&DataKey::TreasurySpend(spend_id), &spend);
        TreasurySpendApproved {
            spend_id,
            signer,
            approvals: spend.approvals.len(),
            approved,
        }
        .publish(&env);
        Ok(status)
    }

    pub fn get_treasury_spend(env: Env, spend_id: u64) -> Option<TreasurySpend> {
        env.storage().instance().get(&DataKey::TreasurySpend(spend_id))
    }

    pub fn get_treasury_spend_by_proposal(
        env: Env,
        dao_proposal_id: u64,
    ) -> Option<TreasurySpend> {
        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::TreasurySpendByProposal(dao_proposal_id))?;
        env.storage().instance().get(&DataKey::TreasurySpend(id))
    }

    /// All spends still collecting treasury approvals (backend view).
    pub fn get_pending_treasury_approvals(env: Env) -> Vec<TreasurySpend> {
        let count: u64 = env
            .storage()
            .instance()
            .get(&DataKey::TreasurySpendCount)
            .unwrap_or(0);
        let mut pending = Vec::new(&env);
        for id in 1..=count {
            if let Some(spend) = env
                .storage()
                .instance()
                .get::<_, TreasurySpend>(&DataKey::TreasurySpend(id))
            {
                if spend.status == TreasurySpendStatus::Pending {
                    pending.push_back(spend);
                }
            }
        }
        pending
    }

    /// Called by the DAO from `execute_proposal` for a large spend: verifies
    /// the approved tuple matches and marks it executed so the same approval
    /// cannot fund a second disbursement. Governance (DAO) only.
    pub fn consume_treasury_spend(
        env: Env,
        dao_proposal_id: u64,
        recipient: Address,
        amount: i128,
    ) -> Result<bool, WalletError> {
        require_governance(&env)?;
        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::TreasurySpendByProposal(dao_proposal_id))
            .ok_or(WalletError::TreasurySpendNotFound)?;
        let mut spend = load_treasury_spend(&env, id)?;
        if spend.recipient != recipient || spend.amount != amount {
            return Err(WalletError::TreasurySpendMismatch);
        }
        match spend.status {
            TreasurySpendStatus::Approved | TreasurySpendStatus::NotRequired => {}
            TreasurySpendStatus::Pending => {
                return Err(WalletError::TreasurySpendNotApproved)
            }
            TreasurySpendStatus::Executed => {
                return Err(WalletError::TreasurySpendNotPending)
            }
        }
        spend.status = TreasurySpendStatus::Executed;
        env.storage()
            .instance()
            .set(&DataKey::TreasurySpend(id), &spend);
        TreasurySpendExecuted {
            spend_id: id,
            dao_proposal_id,
            amount,
        }
        .publish(&env);
        Ok(true)
    }
}

#[contractimpl]
impl CustomAccountInterface for MultisigWallet {
    type Signature = Vec<Signature>;
    type Error = WalletError;

    /// Accept the authorization only if at least `threshold` registered
    /// signers produced valid ed25519 signatures over `signature_payload`.
    ///
    /// Signatures must be sorted by strictly increasing public key so the same
    /// signer can never be counted twice. Any invalid signature aborts the
    /// check (the host traps in `ed25519_verify`), so a partially valid set is
    /// never accepted.
    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signatures: Vec<Signature>,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), WalletError> {
        let required = threshold(&env);
        if signatures.len() < required {
            return Err(WalletError::NotEnoughSignatures);
        }
        let set = signers(&env);
        let payload = signature_payload.to_bytes().into();
        let mut previous: Option<BytesN<32>> = None;
        for sig in signatures.iter() {
            if let Some(prev) = &previous {
                if sig.public_key <= *prev {
                    return Err(WalletError::SignaturesNotSorted);
                }
            }
            if !set.contains(&sig.public_key) {
                return Err(WalletError::UnknownSigner);
            }
            env.crypto()
                .ed25519_verify(&sig.public_key, &payload, &sig.signature);
            previous = Some(sig.public_key);
        }
        Ok(())
    }
}
