//! Governance DAO: token-weighted / quadratic / time-weighted voting, a
//! category-specific time-lock on every executed proposal, and the DAO treasury.
//!
//! ## Treasury multi-sig for large spends (#1329)
//!
//! Treasury spends strictly above [`TREASURY_MULTISIG_THRESHOLD`] need, in
//! addition to a passing vote and the time-lock, M-of-N approval from
//! TreasurySigners held in the `multisig_wallet` contract. `execute_proposal`
//! enforces this by calling `consume_treasury_spend` on the configured
//! multisig contract; execution fails (and no funds move) until enough
//! treasury signers have approved the exact proposal/recipient/amount, and
//! fails closed if no multisig contract is configured at all. Spends at or
//! below the threshold execute on the vote + time-lock alone, as before.
//!
//! Every proposal declares a `ProposalCategory` (`Routine`, `Financial`, or
//! `Upgrade`) and waits for that category's delay measured from creation.
//! Treasury-signer administration rides the normal voted and time-locked path
//! via reserved `parameter_key`s, with `treasury_recipient` carrying the
//! address concerned and `treasury_amount` required to be 0:
//!
//! * `TS_MSIG` — set the multisig wallet contract address (bootstrap).
//! * `TS_ADD` / `TS_DEL` — appoint / remove a TreasurySigner.
//! * `TS_CFG` — set required approvals M (`parameter_value`).
//!
//! These take effect only inside `execute_proposal`, i.e. after quorum, a
//! majority, and the time-lock. The multisig contract in turn only accepts
//! signer changes authorized by this DAO contract's address, so there is no
//! direct admin shortcut around governance.
#![no_std]
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, vec,
    Address, Env, IntoVal, String, Symbol, Vec,
};

/// Typed errors for vote delegation (liquid democracy, #1378).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DaoError {
    /// The delegation would create a cycle (e.g. A -> B -> A).
    CircularDelegation = 1,
    /// An address cannot delegate to itself.
    SelfDelegation = 2,
    /// `undelegate` called by an address with no active delegation.
    NotDelegating = 3,
    /// A delegator cannot vote directly while its power is delegated.
    PowerDelegated = 4,
    /// Delegation chain exceeds MAX_DELEGATION_DEPTH.
    DelegationTooDeep = 5,
}

/// Maximum length of a delegation chain (A -> B -> C ...). Bounds the work
/// done when tallying transitive voting power.
pub const MAX_DELEGATION_DEPTH: u32 = 8;

/// Treasury spends strictly above this amount additionally require M-of-N
/// TreasurySigner approval in the multisig wallet (#1329). Keep in sync
/// with `multisig_wallet::TREASURY_MULTISIG_THRESHOLD`.
pub const TREASURY_MULTISIG_THRESHOLD: i128 = 10_000;
/// Governance proposal categories select their own execution delay.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProposalCategory {
    Routine,
    Financial,
    Upgrade,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum VotingMode {
    TokenWeighted,
    Quadratic,
    /// Token weight boosted by hold duration and voluntary locks (#1056)
    TimeWeighted,
}

/// Voluntary token lock that grants a voting boost until `unlock_at`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenLock {
    pub amount: i128,
    pub unlock_at: u64,
    pub duration: u64,
}

/// Max hold-duration bonus (+100%) is reached after one year.
pub const MAX_HOLD_SECONDS: u64 = 365 * 24 * 3600;
/// Max lock bonus (+100%) is reached with a four-year lock.
pub const MAX_LOCK_SECONDS: u64 = 4 * 365 * 24 * 3600;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProposalStatus {
    Active,
    Approved,
    Rejected,
    Queued,
    Executed,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub id: u64,
    pub proposer: Address,
    pub title: String,
    pub description: String,
    pub parameter_key: Symbol,
    pub parameter_value: i128,
    pub treasury_recipient: Option<Address>,
    pub treasury_amount: i128,
    pub votes_for: i128,
    pub votes_against: i128,
    pub voting_mode: VotingMode,
    pub category: ProposalCategory,
    pub timelock_delay: u64,
    pub created_at: u64,
    pub voting_ends_at: u64,
    pub execution_eta: u64,
    pub status: ProposalStatus,
}

#[contracttype]
pub enum DataKey {
    GovTokenBalance(Address),
    TotalSupply,
    Proposal(u64),
    ProposalCount,
    HasVoted(u64, Address),
    TimelockDelay(ProposalCategory),
    VotingPeriod,
    QuorumVotes,
    TreasuryBalance,
    PlatformParam(Symbol),
    HoldSince(Address),
    Lock(Address),
    /// Address of the multisig wallet holding TreasurySigners (#1329).
    TreasuryMultisig,
    /// Current delegatee of an address (#1378).
    Delegate(Address),
    /// Addresses that delegate directly to this address (#1378).
    Delegators(Address),
}

#[contract]
pub struct GovernanceDaoContract;

#[contractimpl]
impl GovernanceDaoContract {
    /// Initialize DAO parameters, category timelocks, voting period, and quorum.
    pub fn initialize(
        env: Env,
        initial_member: Address,
        initial_supply: i128,
        voting_period: u64,
        routine_timelock_delay: u64,
        financial_timelock_delay: u64,
        upgrade_timelock_delay: u64,
        quorum_votes: i128,
    ) {
        assert!(
            !env.storage().instance().has(&DataKey::ProposalCount),
            "DAO is already initialized"
        );
        initial_member.require_auth();
        let now = env.ledger().timestamp();
        assert!(
            now.checked_add(routine_timelock_delay).is_some()
                && now.checked_add(financial_timelock_delay).is_some()
                && now.checked_add(upgrade_timelock_delay).is_some(),
            "Timelock delay overflows ledger timestamp"
        );
        env.storage()
            .instance()
            .set(&DataKey::HoldSince(initial_member.clone()), &now);
        env.storage()
            .instance()
            .set(&DataKey::GovTokenBalance(initial_member), &initial_supply);
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &initial_supply);
        env.storage()
            .instance()
            .set(&DataKey::VotingPeriod, &voting_period);
        env.storage().instance().set(
            &DataKey::TimelockDelay(ProposalCategory::Routine),
            &routine_timelock_delay,
        );
        env.storage().instance().set(
            &DataKey::TimelockDelay(ProposalCategory::Financial),
            &financial_timelock_delay,
        );
        env.storage().instance().set(
            &DataKey::TimelockDelay(ProposalCategory::Upgrade),
            &upgrade_timelock_delay,
        );
        env.storage()
            .instance()
            .set(&DataKey::QuorumVotes, &quorum_votes);
        env.storage().instance().set(&DataKey::ProposalCount, &0u64);
        env.storage()
            .instance()
            .set(&DataKey::TreasuryBalance, &0i128);
    }

    /// Mint or distribute governance tokens for voting rights
    pub fn mint_governance_tokens(env: Env, recipient: Address, amount: i128) {
        let current: i128 = env
            .storage()
            .instance()
            .get(&DataKey::GovTokenBalance(recipient.clone()))
            .unwrap_or(0);
        let total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalSupply)
            .unwrap_or(0);
        // Token-weighted average acquisition time: topping up an old balance
        // dilutes its age, so freshly acquired tokens never inherit a bonus.
        let now = env.ledger().timestamp();
        let since: u64 = env
            .storage()
            .instance()
            .get(&DataKey::HoldSince(recipient.clone()))
            .unwrap_or(now);
        let new_total = current + amount;
        let blended = if new_total > 0 {
            ((since as i128 * current + now as i128 * amount) / new_total) as u64
        } else {
            now
        };
        env.storage()
            .instance()
            .set(&DataKey::HoldSince(recipient.clone()), &blended);
        env.storage()
            .instance()
            .set(&DataKey::GovTokenBalance(recipient), &new_total);
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &(total + amount));
    }

    /// Query governance token balance of a member
    pub fn token_balance(env: Env, voter: Address) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::GovTokenBalance(voter))
            .unwrap_or(0)
    }

    /// Deposit funds into the DAO Treasury
    pub fn deposit_treasury(env: Env, depositor: Address, amount: i128) -> i128 {
        depositor.require_auth();
        let balance: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TreasuryBalance)
            .unwrap_or(0);
        let updated = balance + amount;
        env.storage()
            .instance()
            .set(&DataKey::TreasuryBalance, &updated);
        updated
    }

    /// Get current DAO Treasury balance
    pub fn treasury_balance(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TreasuryBalance)
            .unwrap_or(0)
    }

    /// Create a governance proposal for platform parameters, upgrades, or treasury disbursement
    pub fn create_proposal(
        env: Env,
        proposer: Address,
        title: String,
        description: String,
        parameter_key: Symbol,
        parameter_value: i128,
        treasury_recipient: Option<Address>,
        treasury_amount: i128,
        voting_mode: VotingMode,
        category: ProposalCategory,
    ) -> u64 {
        proposer.require_auth();
        let balance = Self::token_balance(env.clone(), proposer.clone());
        assert!(balance > 0, "Proposer must hold governance tokens");
        if treasury_amount > 0 {
            assert!(
                category == ProposalCategory::Financial,
                "Treasury disbursements must use Financial category"
            );
        }

        // Reserved treasury-multisig administration keys (#1329): the address
        // concerned rides in `treasury_recipient` and no funds may move.
        if Self::is_treasury_admin_key(&parameter_key) {
            // TS_CFG carries only a number (parameter_value); the other
            // admin keys need the address they act on.
            assert!(
                parameter_key == symbol_short!("TS_CFG") || treasury_recipient.is_some(),
                "Treasury admin proposal needs a target address"
            );
            assert_eq!(
                treasury_amount, 0,
                "Treasury admin proposal cannot disburse funds"
            );
        }

        // Timelock settings are governance-controlled; making a change itself
        // an Upgrade proposal prevents shorter category delays from bypassing
        // the DAO's upgrade delay.
        if Self::is_timelock_admin_key(&parameter_key) {
            assert!(
                category == ProposalCategory::Upgrade,
                "Timelock changes must use Upgrade category"
            );
            assert_eq!(
                treasury_amount, 0,
                "Timelock change proposal cannot disburse funds"
            );
            assert!(
                parameter_value >= 0 && parameter_value <= u64::MAX as i128,
                "Invalid timelock delay"
            );
        }

        let count: u64 = env
            .storage()
            .instance()
            .get(&DataKey::ProposalCount)
            .unwrap_or(0);
        let id = count + 1;
        let now = env.ledger().timestamp();
        let timelock_delay = Self::timelock_delay(env.clone(), category.clone());
        assert!(
            now.checked_add(timelock_delay).is_some(),
            "Proposal execution time overflow"
        );
        let voting_period: u64 = env
            .storage()
            .instance()
            .get(&DataKey::VotingPeriod)
            .unwrap_or(86400);

        let proposal = Proposal {
            id,
            proposer,
            title,
            description,
            parameter_key,
            parameter_value,
            treasury_recipient,
            treasury_amount,
            votes_for: 0,
            votes_against: 0,
            voting_mode,
            category,
            timelock_delay,
            created_at: now,
            voting_ends_at: now + voting_period,
            execution_eta: 0,
            status: ProposalStatus::Active,
        };

        env.storage()
            .instance()
            .set(&DataKey::Proposal(id), &proposal);
        env.storage().instance().set(&DataKey::ProposalCount, &id);
        id
    }

    /// Cast a vote using either TokenWeighted or Quadratic voting
    pub fn cast_vote(
        env: Env,
        proposal_id: u64,
        voter: Address,
        support: bool,
        token_amount: i128,
    ) {
        voter.require_auth();
        let mut proposal: Proposal = env
            .storage()
            .instance()
            .get(&DataKey::Proposal(proposal_id))
            .expect("Proposal not found");

        assert!(
            proposal.status == ProposalStatus::Active,
            "Proposal is not active"
        );
        assert!(
            env.ledger().timestamp() <= proposal.voting_ends_at,
            "Voting period has ended"
        );

        let already_voted: bool = env
            .storage()
            .instance()
            .get(&DataKey::HasVoted(proposal_id, voter.clone()))
            .unwrap_or(false);
        assert!(!already_voted, "Voter has already voted on this proposal");

        // Liquid democracy (#1378): a delegator's power is exercised by its
        // delegatee, so it cannot also vote directly while delegating.
        if Self::get_delegate(env.clone(), voter.clone()).is_some() {
            panic_with_error!(&env, DaoError::PowerDelegated);
        }
        // Effective power = own tokens + tokens delegated (transitively) to
        // the voter by addresses that have not voted on this proposal yet.
        let mut participants: Vec<Address> = Vec::new(&env);
        let balance = Self::collect_power(&env, proposal_id, &voter, 0, &mut participants);
        assert!(
            balance >= token_amount && token_amount > 0,
            "Insufficient governance tokens"
        );

        // Sybil resistance: in Quadratic/TimeWeighted modes only tokens held
        // since before the proposal was created may vote, so splitting freshly
        // acquired tokens across new addresses gains nothing.
        if proposal.voting_mode != VotingMode::TokenWeighted {
            let since = Self::hold_since(env.clone(), voter.clone());
            assert!(
                since <= proposal.created_at,
                "Tokens acquired after proposal creation cannot vote"
            );
        }

        let weight = match proposal.voting_mode {
            VotingMode::TokenWeighted => token_amount,
            VotingMode::Quadratic => Self::integer_sqrt(token_amount),
            VotingMode::TimeWeighted => {
                Self::time_weighted_power(&env, &voter, token_amount, proposal.created_at)
            }
        };

        if support {
            proposal.votes_for += weight;
        } else {
            proposal.votes_against += weight;
        }

        // Mark the voter and every delegator whose power was used, so
        // revoking a delegation afterwards cannot double count on this
        // proposal; it only affects proposals not yet voted.
        for participant in participants.iter() {
            env.storage()
                .instance()
                .set(&DataKey::HasVoted(proposal_id, participant), &true);
        }
        env.storage()
            .instance()
            .set(&DataKey::HasVoted(proposal_id, voter), &true);
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);
    }

    // ── Vote delegation / liquid democracy (#1378) ──────────────────────────

    /// Delegate all of `delegator`'s voting power to `delegatee`. Replaces any
    /// existing delegation. Rejects self-delegation and cycles.
    pub fn delegate(env: Env, delegator: Address, delegatee: Address) {
        delegator.require_auth();
        if delegator == delegatee {
            panic_with_error!(&env, DaoError::SelfDelegation);
        }
        // Walk the delegatee's chain; reaching the delegator means a cycle.
        let mut cursor = delegatee.clone();
        let mut depth: u32 = 1;
        while let Some(next) = Self::get_delegate(env.clone(), cursor.clone()) {
            if next == delegator {
                panic_with_error!(&env, DaoError::CircularDelegation);
            }
            depth += 1;
            if depth >= MAX_DELEGATION_DEPTH {
                panic_with_error!(&env, DaoError::DelegationTooDeep);
            }
            cursor = next;
        }

        if Self::get_delegate(env.clone(), delegator.clone()).is_some() {
            Self::remove_delegation(&env, &delegator);
        }
        env.storage()
            .instance()
            .set(&DataKey::Delegate(delegator.clone()), &delegatee);
        let mut list = Self::get_delegators(env.clone(), delegatee.clone());
        list.push_back(delegator.clone());
        env.storage()
            .instance()
            .set(&DataKey::Delegators(delegatee.clone()), &list);

        env.events().publish(
            (symbol_short!("vote"), symbol_short!("delegated")),
            (delegator, delegatee, env.ledger().timestamp()),
        );
    }

    /// Revoke `delegator`'s current delegation. Takes effect immediately for
    /// every proposal the delegatee has not voted on yet.
    pub fn undelegate(env: Env, delegator: Address) {
        delegator.require_auth();
        let delegatee = match Self::get_delegate(env.clone(), delegator.clone()) {
            Some(d) => d,
            None => panic_with_error!(&env, DaoError::NotDelegating),
        };
        Self::remove_delegation(&env, &delegator);
        env.events().publish(
            (symbol_short!("vote"), Symbol::new(&env, "undelegated")),
            (delegator, delegatee, env.ledger().timestamp()),
        );
    }

    /// Current delegatee of `voter`, if any.
    pub fn get_delegate(env: Env, voter: Address) -> Option<Address> {
        env.storage().instance().get(&DataKey::Delegate(voter))
    }

    /// Addresses delegating directly to `voter`.
    pub fn get_delegators(env: Env, voter: Address) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::Delegators(voter))
            .unwrap_or(Vec::new(&env))
    }

    /// Effective token power of `voter`: own tokens plus every token
    /// delegated to it directly or transitively. Zero while `voter` itself
    /// delegates (its power counts toward its delegatee instead).
    pub fn effective_power(env: Env, voter: Address) -> i128 {
        if Self::get_delegate(env.clone(), voter.clone()).is_some() {
            return 0;
        }
        Self::subtree_power(&env, &voter, 0)
    }

    fn subtree_power(env: &Env, voter: &Address, depth: u32) -> i128 {
        let mut total = Self::token_balance(env.clone(), voter.clone());
        if depth >= MAX_DELEGATION_DEPTH {
            return total;
        }
        for d in Self::get_delegators(env.clone(), voter.clone()).iter() {
            total += Self::subtree_power(env, &d, depth + 1);
        }
        total
    }

    /// Sum power available to `voter` on `proposal_id`, skipping addresses
    /// that already voted on it; delegators used are appended to `used`.
    fn collect_power(
        env: &Env,
        proposal_id: u64,
        voter: &Address,
        depth: u32,
        used: &mut Vec<Address>,
    ) -> i128 {
        let voted: bool = env
            .storage()
            .instance()
            .get(&DataKey::HasVoted(proposal_id, voter.clone()))
            .unwrap_or(false);
        let mut total = if voted {
            0
        } else {
            Self::token_balance(env.clone(), voter.clone())
        };
        if depth > 0 && !voted {
            used.push_back(voter.clone());
        }
        if depth >= MAX_DELEGATION_DEPTH {
            return total;
        }
        for d in Self::get_delegators(env.clone(), voter.clone()).iter() {
            total += Self::collect_power(env, proposal_id, &d, depth + 1, used);
        }
        total
    }

    fn remove_delegation(env: &Env, delegator: &Address) {
        if let Some(old) = Self::get_delegate(env.clone(), delegator.clone()) {
            let list = Self::get_delegators(env.clone(), old.clone());
            let mut kept: Vec<Address> = Vec::new(env);
            for d in list.iter() {
                if &d != delegator {
                    kept.push_back(d);
                }
            }
            env.storage()
                .instance()
                .set(&DataKey::Delegators(old), &kept);
            env.storage()
                .instance()
                .remove(&DataKey::Delegate(delegator.clone()));
        }
    }

    /// Finalize voting and queue approved proposal into time-lock
    pub fn queue_proposal(env: Env, proposal_id: u64) -> ProposalStatus {
        let mut proposal: Proposal = env
            .storage()
            .instance()
            .get(&DataKey::Proposal(proposal_id))
            .expect("Proposal not found");

        assert!(
            proposal.status == ProposalStatus::Active,
            "Proposal cannot be queued"
        );
        assert!(
            env.ledger().timestamp() >= proposal.voting_ends_at,
            "Voting still in progress"
        );

        let quorum: i128 = env
            .storage()
            .instance()
            .get(&DataKey::QuorumVotes)
            .unwrap_or(1);
        let total_votes = proposal.votes_for + proposal.votes_against;

        if total_votes >= quorum && proposal.votes_for > proposal.votes_against {
            proposal.status = ProposalStatus::Queued;
            proposal.execution_eta = proposal
                .created_at
                .checked_add(proposal.timelock_delay)
                .expect("Proposal execution time overflow");
        } else {
            proposal.status = ProposalStatus::Rejected;
        }

        let status = proposal.status.clone();
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);
        status
    }

    /// Execute a queued proposal after its time-lock delay has elapsed
    pub fn execute_proposal(env: Env, proposal_id: u64) {
        let mut proposal: Proposal = env
            .storage()
            .instance()
            .get(&DataKey::Proposal(proposal_id))
            .expect("Proposal not found");

        assert!(
            proposal.status == ProposalStatus::Queued,
            "Proposal is not queued for execution"
        );
        let category_unlock_at = proposal
            .created_at
            .checked_add(proposal.timelock_delay)
            .expect("Proposal execution time overflow");
        assert!(
            env.ledger().timestamp() >= category_unlock_at
                && env.ledger().timestamp() >= proposal.execution_eta,
            "Timelock period has not elapsed"
        );

        // Update platform parameter
        env.storage().instance().set(
            &DataKey::PlatformParam(proposal.parameter_key.clone()),
            &proposal.parameter_value,
        );

        // Treasury-multisig administration (#1329): only reachable here,
        // after a passing vote and the time-lock.
        if Self::is_treasury_admin_key(&proposal.parameter_key) {
            Self::execute_treasury_admin(&env, &proposal);
        }
        if Self::is_timelock_admin_key(&proposal.parameter_key) {
            Self::execute_timelock_admin(&env, &proposal);
        }

        // Process DAO treasury disbursement if specified
        if proposal.treasury_amount > 0 {
            let current_treasury = Self::treasury_balance(env.clone());
            assert!(
                current_treasury >= proposal.treasury_amount,
                "Insufficient treasury funds"
            );
            // Large spends additionally need M-of-N TreasurySigner approval
            // (#1329). Fail closed: no configured multisig, no large spend.
            if proposal.treasury_amount > TREASURY_MULTISIG_THRESHOLD {
                let multisig = Self::get_treasury_multisig(env.clone())
                    .expect("Treasury multisig not configured for large spend");
                let recipient = proposal
                    .treasury_recipient
                    .clone()
                    .expect("Large treasury spend needs a recipient");
                let consumed = env.try_invoke_contract::<bool, soroban_sdk::Error>(
                    &multisig,
                    &Symbol::new(&env, "consume_treasury_spend"),
                    vec![
                        &env,
                        proposal_id.into_val(&env),
                        recipient.into_val(&env),
                        proposal.treasury_amount.into_val(&env),
                    ],
                );
                assert!(
                    matches!(consumed, Ok(Ok(true))),
                    "Large treasury spend lacks M-of-N treasury signer approval"
                );
            }
            env.storage().instance().set(
                &DataKey::TreasuryBalance,
                &(current_treasury - proposal.treasury_amount),
            );
        }

        proposal.status = ProposalStatus::Executed;
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);
    }

    /// Read proposal details
    pub fn get_proposal(env: Env, proposal_id: u64) -> Proposal {
        env.storage()
            .instance()
            .get(&DataKey::Proposal(proposal_id))
            .expect("Proposal not found")
    }

    /// Read governed platform parameter
    pub fn get_parameter(env: Env, key: Symbol) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::PlatformParam(key))
            .unwrap_or(0)
    }

    /// Multisig wallet contract holding the TreasurySigners, if configured
    /// by an executed `TS_MSIG` proposal (#1329).
    pub fn get_treasury_multisig(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::TreasuryMultisig)
    }

    /// Read the configured delay for a proposal category.
    pub fn get_timelock_delay(env: Env, category: ProposalCategory) -> u64 {
        Self::timelock_delay(env, category)
    }

    /// Amount above which treasury spends need M-of-N signer approval.
    pub fn treasury_multisig_threshold(_env: Env) -> i128 {
        TREASURY_MULTISIG_THRESHOLD
    }

    fn is_treasury_admin_key(key: &Symbol) -> bool {
        *key == symbol_short!("TS_MSIG")
            || *key == symbol_short!("TS_ADD")
            || *key == symbol_short!("TS_DEL")
            || *key == symbol_short!("TS_CFG")
    }

    fn is_timelock_admin_key(key: &Symbol) -> bool {
        *key == symbol_short!("TL_ROUT")
            || *key == symbol_short!("TL_FIN")
            || *key == symbol_short!("TL_UPG")
    }

    fn timelock_delay(env: Env, category: ProposalCategory) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::TimelockDelay(category))
            .expect("DAO timelocks are not initialized")
    }

    /// Apply a timelock change only at the end of an Upgrade-category
    /// proposal's normal voting and execution process.
    fn execute_timelock_admin(env: &Env, proposal: &Proposal) {
        assert!(
            proposal.category == ProposalCategory::Upgrade,
            "Timelock changes must use Upgrade category"
        );
        assert!(
            proposal.treasury_amount == 0
                && proposal.parameter_value >= 0
                && proposal.parameter_value <= u64::MAX as i128,
            "Invalid timelock delay"
        );
        let category = if proposal.parameter_key == symbol_short!("TL_ROUT") {
            ProposalCategory::Routine
        } else if proposal.parameter_key == symbol_short!("TL_FIN") {
            ProposalCategory::Financial
        } else {
            ProposalCategory::Upgrade
        };
        let delay = proposal.parameter_value as u64;
        assert!(
            env.ledger().timestamp().checked_add(delay).is_some(),
            "Timelock delay overflows ledger timestamp"
        );
        env.storage()
            .instance()
            .set(&DataKey::TimelockDelay(category), &delay);
    }

    /// Apply a reserved treasury-admin proposal at execution time. Signer
    /// changes are forwarded to the multisig wallet, which only accepts
    /// them authorized by this contract (the governance address).
    fn execute_treasury_admin(env: &Env, proposal: &Proposal) {
        if proposal.parameter_key == symbol_short!("TS_CFG") {
            let multisig =
                Self::get_treasury_multisig(env.clone()).expect("Treasury multisig not configured");
            assert!(
                proposal.parameter_value > 0 && proposal.parameter_value <= u32::MAX as i128,
                "Invalid required approvals"
            );
            let result = env.try_invoke_contract::<(), soroban_sdk::Error>(
                &multisig,
                &Symbol::new(env, "set_treasury_required_approvals"),
                vec![env, (proposal.parameter_value as u32).into_val(env)],
            );
            assert!(
                matches!(result, Ok(Ok(()))),
                "Treasury multisig admin call failed"
            );
            return;
        }
        let target = proposal
            .treasury_recipient
            .clone()
            .expect("Treasury admin proposal needs a target address");
        if proposal.parameter_key == symbol_short!("TS_MSIG") {
            env.storage()
                .instance()
                .set(&DataKey::TreasuryMultisig, &target);
            return;
        }
        let multisig =
            Self::get_treasury_multisig(env.clone()).expect("Treasury multisig not configured");
        let function = if proposal.parameter_key == symbol_short!("TS_ADD") {
            "add_treasury_signer"
        } else {
            "remove_treasury_signer"
        };
        let args = vec![env, target.into_val(env)];
        let result = env.try_invoke_contract::<(), soroban_sdk::Error>(
            &multisig,
            &Symbol::new(env, function),
            args,
        );
        assert!(
            matches!(result, Ok(Ok(()))),
            "Treasury multisig admin call failed"
        );
    }

    /// Lock tokens for `duration` seconds to gain a voting boost (#1056).
    /// Locks can only be extended, never shortened or reduced.
    pub fn lock_tokens(env: Env, voter: Address, amount: i128, duration: u64) -> TokenLock {
        voter.require_auth();
        assert!(amount > 0, "Lock amount must be positive");
        assert!(
            duration > 0 && duration <= MAX_LOCK_SECONDS,
            "Invalid lock duration"
        );
        assert!(
            Self::token_balance(env.clone(), voter.clone()) >= amount,
            "Insufficient governance tokens"
        );
        let unlock_at = env.ledger().timestamp() + duration;
        if let Some(existing) = Self::get_lock(env.clone(), voter.clone()) {
            assert!(amount >= existing.amount, "Cannot reduce locked amount");
            assert!(unlock_at >= existing.unlock_at, "Cannot shorten lock");
        }
        let lock = TokenLock {
            amount,
            unlock_at,
            duration,
        };
        env.storage().instance().set(&DataKey::Lock(voter), &lock);
        lock
    }

    pub fn get_lock(env: Env, voter: Address) -> Option<TokenLock> {
        env.storage().instance().get(&DataKey::Lock(voter))
    }

    pub fn hold_since(env: Env, voter: Address) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::HoldSince(voter))
            .unwrap_or(u64::MAX)
    }

    /// Current time-weighted voting power for the voter's full balance.
    pub fn voting_power(env: Env, voter: Address) -> i128 {
        let balance = Self::token_balance(env.clone(), voter.clone());
        let now = env.ledger().timestamp();
        Self::time_weighted_power(&env, &voter, balance, now)
    }

    /// power = tokens * (100 + hold_bonus + lock_bonus) / 100, where each bonus
    /// is linear and capped at 100 (so max power is 3x the token amount).
    fn time_weighted_power(env: &Env, voter: &Address, tokens: i128, as_of: u64) -> i128 {
        let since = Self::hold_since(env.clone(), voter.clone());
        let held = as_of.saturating_sub(since).min(MAX_HOLD_SECONDS);
        let hold_bonus = (held as i128 * 100) / MAX_HOLD_SECONDS as i128;

        let mut weight = tokens * (100 + hold_bonus) / 100;
        if let Some(lock) = Self::get_lock(env.clone(), voter.clone()) {
            if lock.unlock_at > env.ledger().timestamp() {
                let lock_bonus = (lock.duration as i128 * 100) / MAX_LOCK_SECONDS as i128;
                let boosted = lock.amount.min(tokens);
                weight += boosted * lock_bonus / 100;
            }
        }
        weight
    }

    fn integer_sqrt(n: i128) -> i128 {
        if n <= 0 {
            return 0;
        }
        let mut x = n;
        let mut y = (x + 1) / 2;
        while y < x {
            x = y;
            y = (x + n / x) / 2;
        }
        x
    }
}
