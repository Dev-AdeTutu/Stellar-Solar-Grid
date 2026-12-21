//! # Admin-configurable payment plans (#1380)
//!
//! Providers define custom plans (3-day, fortnightly, bulk-unit, ...) in an
//! on-chain registry instead of relying only on the hardcoded
//! `PaymentPlan::{Daily, Weekly, Monthly, UsageBased}` variants, so new plan
//! types never require a contract redeploy or migration.

use soroban_sdk::{contracttype, symbol_short, Env, String, Vec};

use crate::ContractError;

/// Approximate Stellar ledger close time, used to convert a plan's
/// `duration_ledgers` into the timestamp-based meter expiry.
pub const SECONDS_PER_LEDGER: u64 = 5;

/// Admin-configured plan definition.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanConfig {
    pub plan_id: u32,
    pub name: String,
    /// Plan validity in ledgers. `0` means no time expiry (unit-based plan).
    pub duration_ledgers: u32,
    /// Energy units (kWh) included in the plan; `0` for pure time plans.
    pub units: u64,
    /// Price charged per purchase, in stroops of the payment token.
    pub price_stroops: i128,
}

#[contracttype]
#[derive(Clone)]
enum PlanKey {
    /// `plan_id -> PlanConfig`
    Config(u32),
    /// Plan ids in insertion order.
    Ids,
}

fn ids(env: &Env) -> Vec<u32> {
    env.storage()
        .persistent()
        .get(&PlanKey::Ids)
        .unwrap_or(Vec::new(env))
}

/// Insert or replace a plan and emit `plan:updated` with old and new config.
pub fn upsert(
    env: &Env,
    plan_id: u32,
    name: String,
    duration_ledgers: u32,
    units: u64,
    price_stroops: i128,
) -> Result<PlanConfig, ContractError> {
    if name.len() == 0 || price_stroops <= 0 || (duration_ledgers == 0 && units == 0) {
        return Err(ContractError::InvalidPlanConfig);
    }
    let key = PlanKey::Config(plan_id);
    let old: Option<PlanConfig> = env.storage().persistent().get(&key);
    let config = PlanConfig {
        plan_id,
        name,
        duration_ledgers,
        units,
        price_stroops,
    };
    env.storage().persistent().set(&key, &config);
    if old.is_none() {
        let mut list = ids(env);
        list.push_back(plan_id);
        env.storage().persistent().set(&PlanKey::Ids, &list);
    }
    env.events().publish(
        (symbol_short!("plan"), symbol_short!("updated"), plan_id),
        (old, config.clone()),
    );
    Ok(config)
}

/// Remove a plan from the registry. Meters already on it keep their expiry.
pub fn delete(env: &Env, plan_id: u32) -> Result<(), ContractError> {
    let key = PlanKey::Config(plan_id);
    let old: PlanConfig = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(ContractError::PlanNotFound)?;
    env.storage().persistent().remove(&key);
    let mut kept = Vec::new(env);
    for id in ids(env).iter() {
        if id != plan_id {
            kept.push_back(id);
        }
    }
    env.storage().persistent().set(&PlanKey::Ids, &kept);
    env.events().publish(
        (symbol_short!("plan"), symbol_short!("deleted"), plan_id),
        old,
    );
    Ok(())
}

pub fn get(env: &Env, plan_id: u32) -> Result<PlanConfig, ContractError> {
    env.storage()
        .persistent()
        .get(&PlanKey::Config(plan_id))
        .ok_or(ContractError::PlanNotFound)
}

/// All configured plans in insertion order.
pub fn all(env: &Env) -> Vec<PlanConfig> {
    let mut out = Vec::new(env);
    for id in ids(env).iter() {
        if let Some(cfg) = env
            .storage()
            .persistent()
            .get::<PlanKey, PlanConfig>(&PlanKey::Config(id))
        {
            out.push_back(cfg);
        }
    }
    out
}

/// Service duration granted by one purchase of `plan`; `u64::MAX` (no
/// time expiry) for unit-only plans.
pub fn duration_secs(plan: &PlanConfig) -> u64 {
    if plan.duration_ledgers == 0 {
        u64::MAX
    } else {
        (plan.duration_ledgers as u64).saturating_mul(SECONDS_PER_LEDGER)
    }
}
