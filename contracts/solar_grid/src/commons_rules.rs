//! # On-chain Ostrom collective-choice rules for energy commons (#1382)
//!
//! Implements the collective-choice principle from COMMONS.md: registered
//! co-owners of a shared energy resource propose usage rules and vote on
//! them on-chain. A proposal passes once more than 50% of the resource's
//! co-owners vote in favour within 48 hours; otherwise it is rejected
//! (automatically once the window expires). Passed rules are stored in the
//! `common_rules` persistent map and enforced by `request_access`.

use soroban_sdk::{contracttype, symbol_short, Address, Env, Map, Vec};

use crate::ContractError;

/// Voting window for a commons rule proposal.
pub const COMMON_RULE_VOTING_SECS: u64 = 48 * 60 * 60;

/// Rule types co-owners can enact.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CommonRuleKind {
    /// Maximum draw per member per access request, in watts.
    PeakQuota(u64),
    /// Assign a member a priority tier (lower = served first).
    PriorityTier(Address, u32),
    /// Allowed access window in UTC hours `[start, end)`; wraps midnight
    /// when `start > end`.
    AccessHours(u32, u32),
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CommonRuleStatus {
    Pending,
    Passed,
    Rejected,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommonRuleProposal {
    pub id: u64,
    pub resource_id: u64,
    pub proposer: Address,
    pub rule: CommonRuleKind,
    pub votes_for: u32,
    pub votes_against: u32,
    pub created_at: u64,
    pub ends_at: u64,
    pub status: CommonRuleStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccessWindow {
    pub start_hour: u32,
    pub end_hour: u32,
}

/// Rules currently in force for one resource.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommonRules {
    pub peak_quota_watts: Option<u64>,
    pub access_hours: Option<AccessWindow>,
    pub priority_tiers: Map<Address, u32>,
}

#[contracttype]
#[derive(Clone)]
enum CommonsRuleKey {
    CoOwners(u64),
    Proposal(u64),
    ProposalCount,
    Voted(u64, Address),
    /// The `common_rules` map: resource_id -> CommonRules.
    CommonRules(u64),
}

pub fn co_owners(env: &Env, resource_id: u64) -> Vec<Address> {
    env.storage()
        .persistent()
        .get(&CommonsRuleKey::CoOwners(resource_id))
        .unwrap_or(Vec::new(env))
}

pub fn is_co_owner(env: &Env, resource_id: u64, who: &Address) -> bool {
    co_owners(env, resource_id).contains(who)
}

/// Register a co-owner (admin-gated by the caller).
pub fn add_co_owner(env: &Env, resource_id: u64, co_owner: Address) {
    let mut list = co_owners(env, resource_id);
    if !list.contains(&co_owner) {
        list.push_back(co_owner.clone());
        env.storage()
            .persistent()
            .set(&CommonsRuleKey::CoOwners(resource_id), &list);
        env.events().publish(
            (symbol_short!("commons"), symbol_short!("co_owner"), resource_id),
            co_owner,
        );
    }
}

pub fn rules(env: &Env, resource_id: u64) -> CommonRules {
    env.storage()
        .persistent()
        .get(&CommonsRuleKey::CommonRules(resource_id))
        .unwrap_or(CommonRules {
            peak_quota_watts: None,
            access_hours: None,
            priority_tiers: Map::new(env),
        })
}

pub fn get_proposal(env: &Env, id: u64) -> Result<CommonRuleProposal, ContractError> {
    env.storage()
        .persistent()
        .get(&CommonsRuleKey::Proposal(id))
        .ok_or(ContractError::CommonRuleNotFound)
}

fn validate(rule: &CommonRuleKind) -> Result<(), ContractError> {
    let ok = match rule {
        CommonRuleKind::PeakQuota(watts) => *watts > 0,
        CommonRuleKind::PriorityTier(_, _) => true,
        CommonRuleKind::AccessHours(start, end) => *start < 24 && *end <= 24 && start != end,
    };
    if ok {
        Ok(())
    } else {
        Err(ContractError::InvalidCommonRule)
    }
}

/// `ProposeCommonRule`: open a 48-hour vote among the resource's co-owners.
pub fn propose(
    env: &Env,
    proposer: Address,
    resource_id: u64,
    rule: CommonRuleKind,
) -> Result<u64, ContractError> {
    if !is_co_owner(env, resource_id, &proposer) {
        return Err(ContractError::NotCoOwner);
    }
    validate(&rule)?;
    let id: u64 = env
        .storage()
        .persistent()
        .get(&CommonsRuleKey::ProposalCount)
        .unwrap_or(0u64)
        + 1;
    let now = env.ledger().timestamp();
    let proposal = CommonRuleProposal {
        id,
        resource_id,
        proposer: proposer.clone(),
        rule: rule.clone(),
        votes_for: 0,
        votes_against: 0,
        created_at: now,
        ends_at: now + COMMON_RULE_VOTING_SECS,
        status: CommonRuleStatus::Pending,
    };
    env.storage()
        .persistent()
        .set(&CommonsRuleKey::ProposalCount, &id);
    env.storage()
        .persistent()
        .set(&CommonsRuleKey::Proposal(id), &proposal);
    env.events().publish(
        (symbol_short!("rule"), symbol_short!("proposed"), resource_id),
        (id, proposer, rule, proposal.ends_at),
    );
    Ok(id)
}

/// Cast a co-owner vote. The proposal passes as soon as more than half of
/// the co-owners approve, and is rejected early once a majority can no
/// longer be reached.
pub fn vote(
    env: &Env,
    voter: Address,
    proposal_id: u64,
    approve: bool,
) -> Result<CommonRuleStatus, ContractError> {
    let mut proposal = get_proposal(env, proposal_id)?;
    if !is_co_owner(env, proposal.resource_id, &voter) {
        return Err(ContractError::NotCoOwner);
    }
    if proposal.status != CommonRuleStatus::Pending
        || env.ledger().timestamp() > proposal.ends_at
    {
        return Err(ContractError::CommonRuleVotingClosed);
    }
    let voted_key = CommonsRuleKey::Voted(proposal_id, voter);
    if env.storage().persistent().has(&voted_key) {
        return Err(ContractError::CommonRuleAlreadyVoted);
    }
    env.storage().persistent().set(&voted_key, &approve);

    if approve {
        proposal.votes_for += 1;
    } else {
        proposal.votes_against += 1;
    }
    let total = co_owners(env, proposal.resource_id).len();
    if proposal.votes_for * 2 > total {
        proposal.status = CommonRuleStatus::Passed;
        apply(env, &proposal);
        env.events().publish(
            (symbol_short!("rule"), symbol_short!("passed"), proposal.resource_id),
            (proposal.id, proposal.rule.clone()),
        );
    } else if proposal.votes_against * 2 >= total {
        proposal.status = CommonRuleStatus::Rejected;
        env.events().publish(
            (symbol_short!("rule"), symbol_short!("rejected"), proposal.resource_id),
            (proposal.id, proposal.votes_for, proposal.votes_against),
        );
    }
    env.storage()
        .persistent()
        .set(&CommonsRuleKey::Proposal(proposal_id), &proposal);
    Ok(proposal.status)
}

/// Close a proposal whose 48-hour window has expired without a majority.
/// Anyone may call this; it auto-rejects pending proposals.
pub fn finalize(env: &Env, proposal_id: u64) -> Result<CommonRuleStatus, ContractError> {
    let mut proposal = get_proposal(env, proposal_id)?;
    if proposal.status != CommonRuleStatus::Pending {
        return Ok(proposal.status);
    }
    if env.ledger().timestamp() <= proposal.ends_at {
        return Err(ContractError::CommonRuleVotingOpen);
    }
    proposal.status = CommonRuleStatus::Rejected;
    env.storage()
        .persistent()
        .set(&CommonsRuleKey::Proposal(proposal_id), &proposal);
    env.events().publish(
        (symbol_short!("rule"), symbol_short!("rejected"), proposal.resource_id),
        (proposal.id, proposal.votes_for, proposal.votes_against),
    );
    Ok(proposal.status)
}

fn apply(env: &Env, proposal: &CommonRuleProposal) {
    let mut current = rules(env, proposal.resource_id);
    match &proposal.rule {
        CommonRuleKind::PeakQuota(watts) => current.peak_quota_watts = Some(*watts),
        CommonRuleKind::PriorityTier(member, tier) => {
            current.priority_tiers.set(member.clone(), *tier)
        }
        CommonRuleKind::AccessHours(start, end) => {
            current.access_hours = Some(AccessWindow {
                start_hour: *start,
                end_hour: *end,
            })
        }
    }
    env.storage()
        .persistent()
        .set(&CommonsRuleKey::CommonRules(proposal.resource_id), &current);
}

fn hour_allowed(window: &AccessWindow, hour: u32) -> bool {
    if window.start_hour < window.end_hour {
        hour >= window.start_hour && hour < window.end_hour
    } else {
        hour >= window.start_hour || hour < window.end_hour
    }
}

/// Enforce passed rules for an access request of `watts`. Returns the
/// member's priority tier (0 when none has been assigned).
pub fn request_access(
    env: &Env,
    member: Address,
    resource_id: u64,
    watts: u64,
) -> Result<u32, ContractError> {
    if !is_co_owner(env, resource_id, &member) {
        return Err(ContractError::NotCoOwner);
    }
    let current = rules(env, resource_id);
    if let Some(quota) = current.peak_quota_watts {
        if watts > quota {
            return Err(ContractError::CommonAccessDenied);
        }
    }
    if let Some(window) = &current.access_hours {
        let hour = ((env.ledger().timestamp() % 86_400) / 3_600) as u32;
        if !hour_allowed(window, hour) {
            return Err(ContractError::CommonAccessDenied);
        }
    }
    let tier = current.priority_tiers.get(member.clone()).unwrap_or(0);
    env.events().publish(
        (symbol_short!("commons"), symbol_short!("access"), resource_id),
        (member, watts, tier),
    );
    Ok(tier)
}
