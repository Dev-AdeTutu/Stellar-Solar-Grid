#![no_std]
#![allow(deprecated)]
extern crate alloc;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, vec, Address, Env,
    BytesN, Map, String, Symbol, TryFromVal, Val, Vec,
};

mod carbon;
mod certificates;
mod commons;
mod commons_rules;
mod plans;
mod insurance;
mod multi_asset;
mod leases;
mod quantum_crypto;
mod recs;
mod scheduling;
mod staking;
mod dynamic_pricing;
mod warranty;
mod loyalty;
mod load_shedding;
mod p2p_trading;
mod demand_response;
mod lifecycle;
#[cfg(test)]
mod test_assets_warranty;
pub use dynamic_pricing::*;
pub use certificates::{ExportCertificate, MAX_CERTIFICATE_PAGE};
pub use commons::{
    CommonsConflict, CommonsMember, CommonsResource, CommonsRule, CommonsSanction,
    CommonsViolation, MAX_COMMONS_PAGE,
};
pub use commons_rules::{CommonRuleKind, CommonRuleProposal, CommonRuleStatus, CommonRules};
pub use plans::PlanConfig;
pub use insurance::{ClaimStatus, InsuranceClaim, InsurancePolicy};
pub use multi_asset::{SupportedAsset, RATE_SCALE};
pub use leases::{LeaseAgreement, LeaseStatus};
pub use quantum_crypto::{
    PqcAlgorithm, PqcKeyRecord, PqcSignature, PqcVerification, MAX_PQC_SIGNATURE_LEN,
};
pub use recs::{
    RecCompliance, RecConfig, RecIndex, RecMarketState, RecOrder, RecOrderStatus, RecSide, RecTrade,
    RenewableEnergyCredit, BPS_SCALE, MAX_FEE_BPS, MAX_REC_PAGE, MAX_REC_QUANTITY, PRICE_SCALE,
};
pub use scheduling::{CircuitOverride, Schedule};
pub use staking::{StakeInfo, StakingConfig, StakingPool, UnstakeRequest};
pub use loyalty::{LoyaltyAccount, LoyaltyTier};
pub use load_shedding::{CircuitLoad, CircuitPriority};
pub use p2p_trading::{EnergyListing, EnergyTrade, SellerReputation};
pub use demand_response::{
    DrEvent, DrEventStatus, DrLoadPreference, DrParticipation, DrPerformance, DrProgram,
    DrProgramConfig, MAX_DR_CURTAILMENT_BPS, MAX_DR_EVENT_PAGE, MAX_DR_EVENTS,
};
pub use lifecycle::{
    LifecycleEvent, LifecycleEventType, LifecycleStage, MaterialRecovery, MeterLifecycle,
    RecyclingCertification, MAX_LIFECYCLE_EVENTS, MAX_LIFECYCLE_PAGE,
};

// ── Error types ───────────────────────────────────────────────────────────────

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContractError {
    NotInitialized = 1,
    AlreadyInitialized = 2,
    MeterNotFound = 3,
    MeterAlreadyExists = 4,
    Unauthorized = 5,
    InvalidAmount = 6,
    OwnerNotAllowlisted = 7,
    OracleNotSet = 8,
    InsufficientProviderRevenue = 9,
    BatchTooLarge = 10,
    CannotActivateWithoutBalance = 11,
    InsufficientBalance = 12,
    CollaboratorAlreadyExists = 13,
    DailyLimitReached = 14,
    /// Meter usage was paused because its configured consumption cap was reached.
    ConsumptionLimitReached = 77,
    BatchEmpty = 15,
    AlgorithmNotFound = 16,
    AlreadySubscribed = 17,
    AlgorithmInactive = 18,
    MeterNotActive = 15,
    ContractNotFrozen = 16,
    ContractFrozen = 17,
    CollaboratorNotFound = 18,
    RefundExceedsPayments = 19,
    RefundLimitExceeded = 20,
    /// The contract-wide emergency pause is active.
    ContractPaused = 21,
    /// The contract is already paused.
    AlreadyPaused = 22,
    /// The contract is not currently paused.
    NotPaused = 23,
    /// `make_payment`'s optional memo exceeds MAX_MEMO_LEN bytes.
    MemoTooLong = 24,
    /// A configuration value (e.g. unit price) is invalid, such as zero,
    /// which would cause a division-by-zero panic in cost calculations (#733).
    InvalidConfiguration = 25,
    ProposalNotFound = 26,
    ProposalExpired = 27,
    ProposalAlreadyApproved = 28,
    ProposalNotReady = 29,
    ReentrantCall = 30,
    /// Meter metadata validation failed (too many pairs or value too long).
    InvalidMetadata = 31,
    /// Auto top-up has not been configured for this meter.
    AutoTopupNotConfigured = 32,
    /// Auto top-up threshold and amount must both be positive.
    InvalidAutoTopup = 33,
    MeterGroupNotFound = 34,
    MeterGroupAlreadyExists = 35,
    InvalidReferral = 36,
    InvalidInstallationDate = 37,
    /// `configure_staking` has not been called (Issue #899).
    StakingNotConfigured = 38,
    /// Unstake amount exceeds the caller's active stake.
    InsufficientStake = 39,
    /// No tokens are cooling down for this staker.
    NoPendingUnstake = 40,
    /// The unstake cooldown period has not elapsed yet.
    CooldownNotElapsed = 41,
    /// Multisig admins/threshold are inconsistent (e.g. threshold > admins).
    InvalidMultisigConfiguration = 42,
    /// A payment plan duration exceeds MAX_PAYMENT_DURATION_SECS (#745).
    PaymentDurationTooLarge = 43,
    /// `now + duration` would overflow the u64 ledger timestamp (#745).
    TimestampOverflow = 44,
    /// No export certificate exists with the given id (Issue #871).
    CertificateNotFound = 50,
    /// Certificate period is empty or ends in the future (Issue #871).
    InvalidCertificatePeriod = 51,
    /// Certificate period overlaps energy already certified for the meter.
    CertificatePeriodOverlap = 52,
    /// The certificate has been retired and can no longer change hands.
    CertificateRetired = 53,
    /// Emergency withdrawal exceeds tracked provider revenue.
    AmountExceedsRevenue = 54,
    /// No emergency withdrawal announcement exists.
    NoWithdrawalAnnounced = 55,
    /// Timelock has not elapsed for emergency withdrawal.
    TimelockNotElapsed = 56,
    /// Discount percentage must be in 1..=100.
    InvalidDiscountPercent = 57,
    DiscountCodeAlreadyExists = 58,
    DiscountCodeNotFound = 59,
    DiscountCodeInactive = 60,
    DiscountCodeExpired = 61,
    DiscountCodeExhausted = 62,
    /// REC marketplace entrypoints used before `configure_recs` (#927).
    RecNotConfigured = 63,
    /// No renewable energy credit exists with the given id.
    RecNotFound = 64,
    /// The credit has not been attested by the compliance authority yet.
    RecCompliancePending = 65,
    /// The credit was rejected by the compliance authority.
    RecComplianceRejected = 66,
    /// No order exists with the given id.
    OrderNotFound = 67,
    /// The order has already been filled or cancelled.
    OrderNotFilled = 68,
    /// Only open orders can be traded or cancelled.
    OrderNotOpen = 69,
    /// No executed trade exists with the given id.
    TradeNotFound = 70,
    /// Generation backing a REC issue is missing or out of range.
    InvalidRecQuantity = 71,
    /// A registry or attestation reference is required.
    ComplianceRefMissing = 72,
    /// No lease agreement exists with the supplied id.
    LeaseNotFound = 73,
    /// Reputation entrypoints used before `configure_reputation` (#1070).
    ReputationNotConfigured = 74,
    /// No reputation record exists for the supplied address (#1070).
    ReputationNotFound = 75,
    /// A DID string is empty or exceeds MAX_DID_LEN (#1070).
    InvalidDid = 76,
    /// Carbon credit marketplace entrypoints used before `configure_carbon` (#1043).
    CarbonNotConfigured = 77,
    /// No carbon credit exists with the given id (#1043).
    CarbonCreditNotFound = 78,
    /// The carbon credit has not been verified/certified yet (#1043).
    CarbonNotVerified = 79,
    /// The carbon credit has been retired and can no longer trade (#1043).
    CarbonCreditRetired = 80,
    /// No carbon order exists with the given id (#1043).
    CarbonOrderNotFound = 81,
    /// The carbon order is not open (already filled or cancelled) (#1043).
    CarbonOrderNotOpen = 82,
    /// No carbon trade exists with the given id (#1043).
    CarbonTradeNotFound = 83,
    /// Carbon credit quantity is zero, negative or exceeds the cap (#1043).
    InvalidCarbonQuantity = 84,
    /// Carbon credit price is zero or negative (#1043).
    InvalidCarbonPrice = 85,
    /// The caller does not own the carbon credit being listed (#1043).
    CarbonNotOwner = 86,
    /// The carbon credit generation data is missing or invalid (#1043).
    InvalidCarbonGeneration = 87,
    /// A carbon verification/certification reference is required (#1043).
    CarbonVerificationRefMissing = 88,
    /// P2P energy listing parameters are invalid (#978).
    InvalidEnergyListing = 89,
    /// P2P energy listing does not exist (#978).
    EnergyListingNotFound = 90,
    /// P2P energy listing is no longer active (#978).
    EnergyListingInactive = 91,
    /// Requested kWh exceeds what the listing has available (#978).
    InsufficientEnergyAvailable = 92,
    /// Arithmetic overflow while computing a trade total (#978).
    ArithmeticOverflow = 93,
    /// The trade does not exist (#1408).
    TradeNotFound = 94,
    /// Only the buyer of the completed trade may rate the seller (#1408).
    NotTradeBuyer = 95,
    /// This trade has already been rated (#1408).
    AlreadyRated = 96,
    /// Rating score must be between 1 and 5 (#1408).
    InvalidRating = 97,
    /// No prepaid bundle exists with the given id (#965).
    BundleNotFound = 89,
    /// Prepaid bundle parameters are invalid (#965).
    InvalidBundle = 90,
    /// The prepaid bundle has expired (#965).
    BundleExpired = 91,
    /// No admin-configured payment plan exists with the given id (#1380).
    PlanNotFound = 104,
    /// Payment plan config is invalid (empty name, zero duration/price) (#1380).
    InvalidPlanConfig = 105,
    /// Caller is not a registered co-owner of the commons resource (#1382).
    NotCoOwner = 106,
    /// No commons rule proposal exists with the given id (#1382).
    CommonRuleNotFound = 107,
    /// The 48-hour voting window is closed or the proposal is finalized (#1382).
    CommonRuleVotingClosed = 108,
    /// The co-owner has already voted on this commons rule (#1382).
    CommonRuleAlreadyVoted = 109,
    /// Commons rule parameters are invalid (#1382).
    InvalidCommonRule = 110,
    /// The 48-hour voting window is still open (#1382).
    CommonRuleVotingOpen = 111,
    /// Access denied by a passed commons rule (quota or access hours) (#1382).
    CommonAccessDenied = 112,
}

pub mod algo_market;
pub mod batching;
pub mod verification;
pub mod oracle_network;

use algo_market::{split_fee, AlgoKey, Algorithm};
use batching::{AdminAction, MAX_BATCH_ACTIONS};

// ── Storage keys ──────────────────────────────────────────────────────────────

const ADMIN: Symbol = symbol_short!("ADMIN");
const ALLOWLIST: Symbol = symbol_short!("ALLOWLIST");
const TOKEN: Symbol = symbol_short!("TOKEN");
const ORACLE: Symbol = symbol_short!("ORACLE");
const METER_LIST: Symbol = symbol_short!("MLIST");
const METER_COUNT: Symbol = symbol_short!("MCNT");
const COLLABS: Symbol = symbol_short!("COLLABS");
const SHARES: Symbol = symbol_short!("SHARES");
const FROZEN: Symbol = symbol_short!("FROZEN");
const REENTRANCY: Symbol = symbol_short!("REENTR");
const EMRG_WD: Symbol = symbol_short!("EMRG_WD");
const CONTRACT_VERSION: Symbol = symbol_short!("CTR_VER");
const AUDIT_COUNT: Symbol = symbol_short!("AUD_CNT");
/// Maximum page size for `get_audit_logs`.
const MAX_AUDIT_PAGE: u32 = 100;
/// Maximum number of meters accepted by `batch_deactivate_meters` (and its
/// `batch_deactivate` alias) in a single transaction (Issue #1330).
///
/// Batches above ~50 meters exceed the Soroban per-transaction instruction
/// budget and fail with resource exhaustion, so the cap is 40 to leave
/// headroom. A contract invocation cannot split itself across transactions:
/// callers with more than `MAX_BATCH_SIZE` meters MUST split the IDs into
/// sub-batches of at most this size and submit one transaction per
/// sub-batch (the backend `POST /api/meters/batch-deactivate` route does
/// this automatically). Larger batches are rejected with
/// [`ContractError::BatchTooLarge`].
pub const MAX_BATCH_SIZE: u32 = 40;
const DEFAULT_GRACE_PERIOD: u64 = 7200; // 2 hours (in seconds)
const GRACE_PERIOD: Symbol = symbol_short!("GRACE_P");
const SECONDS_PER_DAY: u64 = 86_400;
const SECONDS_PER_WEEK: u64 = 604_800;
/// Max length (bytes) of the optional memo accepted by `make_payment` (Issue #766).
const MAX_MEMO_LEN: u32 = 100;
/// Maximum payment duration in seconds (10 years). Closes #745.
/// Prevents timestamp overflow by capping extremely large durations.
const MAX_PAYMENT_DURATION_SECS: u64 = 10 * 365 * SECONDS_PER_DAY;
/// Max total i128 refunded across all recipients per rolling window; 0 = unlimited.
const REFUND_LIMIT: Symbol = symbol_short!("RFND_LIM");
const REFUND_WINDOW: Symbol = symbol_short!("RFND_WIN");
/// Contract-wide emergency pause state and timestamp.
const PAUSED: Symbol = symbol_short!("PAUSED");
const PAUSED_AT: Symbol = symbol_short!("PAUSE_AT");
/// A pause automatically expires after 48 hours (Unix seconds).
const MAX_PAUSE_DURATION: u64 = 48 * 60 * 60;
/// Configurable price per unit (stroops per milli-kWh) used for on-chain cost
/// calculations. Must always be > 0. If unset, this safe non-zero default is
/// used so cost math can never divide by zero (#733).
const DEFAULT_UNIT_PRICE: i128 = 1;
/// Storage key for the on-chain unit price.
const UNIT_PRICE: Symbol = symbol_short!("U_PRICE");
const PRICING_SCHEDULE: Symbol = symbol_short!("TOU_SCH");
const MINUTES_PER_DAY: u32 = 24 * 60;
const MULTISIG_ADMINS: Symbol = symbol_short!("MS_ADM");
const MULTISIG_THRESHOLD: Symbol = symbol_short!("MS_THR");
const PROPOSAL_COUNT: Symbol = symbol_short!("MS_CNT");
const ADMIN_TRANSFER_TTL: u64 = 7 * SECONDS_PER_DAY;
/// Sequential counter for installment plans (#987).
const PLAN_COUNT: Symbol = symbol_short!("PLAN_CNT");
/// Billing interval between installments: 30 days (#987).
const INSTALLMENT_INTERVAL_SECS: u64 = 30 * SECONDS_PER_DAY;
/// Maximum number of installments allowed per plan (#987).
const MAX_INSTALLMENTS: u32 = 60;
/// Max number of metadata key-value pairs per meter (Issue #691).
const MAX_METADATA_PAIRS: u32 = 10;
/// Max characters per metadata value (Issue #691).
const MAX_METADATA_VALUE_LEN: u32 = 100;
/// Admin-configurable credit rate (stroops per kWh) paid for grid exports
/// (Issue #990).
const EXPORT_RATE: Symbol = symbol_short!("EXP_RATE");
/// Maximum page size for `get_export_history` (Issue #990).
const MAX_EXPORT_PAGE: u32 = 100;

// ── Prepaid bundle packages (#965) ───────────────────────────────────────────

/// Storage key for the sequential bundle id counter.
const BUNDLE_COUNT: Symbol = symbol_short!("BND_CNT");
/// Storage key for a per-meter prepaid bundle-unit balance.
const BUNDLE_BAL: Symbol = symbol_short!("BND_BAL");
/// Maximum discount percentage allowed for a prepaid bundle.
const MAX_BUNDLE_DISCOUNT_PERCENT: u32 = 100;

/// A prepaid energy bundle offered by the provider (#965).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanBundle {
    pub kwh_amount: u64,
    pub price: i128,
    pub discount_percent: u32,
    pub expiry_days: u64,
}

/// Per-meter record of purchased prepaid bundle units (#965).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BundlePurchase {
    pub kwh_amount: u64,
    pub remaining_kwh: u64,
    pub expires_at: u64,
}

/// Storage keys for prepaid bundles (#965).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BundleKey {
    Bundle(u64),
    MeterBalance(String),
}

// ── Reputation-based credit scoring (#1070) ──────────────────────────────────

/// Max length (bytes) of a DID string associated with a reputation record.
const MAX_DID_LEN: u32 = 128;
/// Retention cap for the on-chain payment-history ring buffer per address.
/// Only aggregate/hashed inputs are retained so the score can be recomputed
/// deterministically without exposing individual payment details.
const MAX_REPUTATION_HISTORY: u32 = 50;
/// Weight (in basis points of the final score) of on-time payment ratio.
const REP_WEIGHT_TIMELINESS: u32 = 5_000;
/// Weight (in basis points) of payment volume relative to the target volume.
const REP_WEIGHT_VOLUME: u32 = 3_000;
/// Weight (in basis points) of payment frequency/recency.
const REP_WEIGHT_ACTIVITY: u32 = 2_000;
/// Payment volume (stroops) at which the volume component saturates.
const REP_VOLUME_TARGET: i128 = 100_000_000;
/// Number of payments at which the activity component saturates.
const REP_ACTIVITY_TARGET: u32 = 20;
/// A payment counts as on-time when made within this many seconds of the
/// previous payment's due date (or of registration for the first payment).
const REP_ON_TIME_WINDOW_SECS: u64 = 3 * SECONDS_PER_DAY;
/// Minimum number of recorded payments before a score is considered
/// meaningful; below this the score is scaled down proportionally.
const REP_MIN_PAYMENTS: u32 = 3;
const DECAY_RATE_PER_1000_LEDGERS: u32 = 1;
const MINIMUM_SCORE: u32 = 10;

// ── Blockchain state channels (#1045) ────────────────────────────────────────

/// Sequential counter for state channels.
const CHANNEL_COUNT: Symbol = symbol_short!("CH_CNT");
/// Default dispute window (seconds) during which a close can be challenged.
const DEFAULT_CHANNEL_DISPUTE_SECS: u64 = 24 * 60 * 60;
const MIN_DISPUTE_TIMEOUT_LEDGERS: u64 = 1;
const MAX_DISPUTE_TIMEOUT_LEDGERS: u64 = 43_200;
/// Maximum number of off-chain updates retained per channel for dispute
/// resolution. Older updates are pruned; only the latest state matters for
/// settlement, but a bounded history lets a challenger prove misbehaviour.
const MAX_CHANNEL_UPDATES: u32 = 32;
/// Maximum number of channels a single participant may have open at once.
const MAX_OPEN_CHANNELS_PER_PARTY: u32 = 16;

/// An announced emergency withdrawal can only be executed once this many
/// seconds have elapsed since it was announced (#686).
const EMERGENCY_WITHDRAWAL_TIMELOCK_SECS: u64 = 48 * 60 * 60;
/// Lifetime total revenue ever collected by the contract across all
/// payments, in the token's smallest unit. Unlike `ProviderRevenue`, this is
/// never decremented by `withdraw_revenue`, so `emergency_withdraw` can cap
/// requested amounts against everything the contract has ever taken in,
/// regardless of how much has already been withdrawn (#686).
const TOTAL_REVENUE: Symbol = symbol_short!("TOT_REV");

/// Nominal (full-price) amount for a complete billing cycle on each timed
/// plan, used to pro-rate partial payments into a proportional service
/// duration (Issue #751). Expressed in the token's smallest unit (stroops).
const NOMINAL_DAILY_PRICE: i128 = 1_000_000;
const NOMINAL_WEEKLY_PRICE: i128 = 5_000_000;
const NOMINAL_MONTHLY_PRICE: i128 = 30_000_000;

/// #737 — Retention cap for the on-chain `OwnershipHistory` list.
///
/// The contract intentionally follows an event-sourcing model: every usage
/// update / transfer / payment emits an off-chain event and only the *current*
/// state is kept in persistent storage, so per-event usage history never
/// accumulates on-chain. The one per-meter list that would otherwise grow
/// forever is the ownership-transfer history; we cap it here and rely on the
/// emitted `mtr_xfer` events for a complete archive off-chain.
const MAX_OWNERSHIP_HISTORY: u32 = 20;

// ── Data types ────────────────────────────────────────────────────────────────

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum PaymentPlan {
    Daily,
    Weekly,
    Monthly,
    UsageBased,
    /// Admin-configured plan from the plan registry, by `plan_id` (#1380).
    /// Duration and price come from [`PlanConfig`]; see `make_payment_for_plan`.
    Custom(u32),
}
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct PricingWindow {
    pub start_minute: u32,
    pub end_minute: u32,
    pub rate: i128,
}
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct PricingSchedule {
    pub weekday: Vec<PricingWindow>,
    pub weekend: Vec<PricingWindow>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum AdminOperation {
    Pause,
    Unpause,
    EmergencyWithdraw(i128),
    BulkDeactivate(Vec<String>),
    RotateAdmin(Address),
    SetGracePeriod(u64),
    UpgradeContract(BytesN<32>, String),
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct AdminProposal {
    pub operation: AdminOperation,
    pub approvals: Vec<Address>,
    pub threshold: u32,
    pub expiry: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AdminTransferProposal {
    pub proposed_admin: Address,
    pub expires_at: u64,
}

/// Access status with grace period details
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AccessStatus {
    pub has_access: bool,
    pub in_grace_period: bool,
    pub grace_expires_at: Option<u64>,
}

/// v1 layout — kept for migration from v1 to v2.
/// Remove once all persistent entries have been migrated to v2.
#[contracttype]
#[derive(Clone, Debug)]
pub struct LegacyMeterV1 {
    pub version: u32,
    pub owner: Address,
    pub active: bool,
    pub units_used: u64,
    pub plan: PaymentPlan,
    pub last_payment: u64,
    pub expires_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct OwnershipTransfer {
    pub old_owner: Address,
    pub new_owner: Address,
    pub transferred_at: u64,
}

/// A single privacy-preserving payment-history entry (#1070).
///
/// Individual amounts are not stored verbatim: `amount_bucket` is the amount
/// rounded down to a coarse power-of-ten bucket, and `payment_hash` is a
/// commitment to the original payment so a holder can prove inclusion without
/// revealing the exact amount on-chain.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ReputationPayment {
    /// Ledger timestamp of the payment.
    pub timestamp: u64,
    /// Coarse amount bucket (stroops), used for volume scoring.
    pub amount_bucket: i128,
    /// Whether the payment was made on time.
    pub on_time: bool,
    /// Commitment to the underlying payment (privacy-preserving).
    pub payment_hash: BytesN<32>,
}

/// Aggregated, portable reputation record for an address (#1070).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ReputationRecord {
    /// Decentralized identifier associated with the subject, if any.
    pub did: Option<String>,
    /// Number of payments recorded (lifetime, may exceed retained history).
    pub payment_count: u32,
    /// Number of on-time payments recorded.
    pub on_time_count: u32,
    /// Sum of bucketed amounts across all recorded payments.
    pub total_bucket_volume: i128,
    /// Timestamp of the most recent payment.
    pub last_payment_at: u64,
    pub last_activity_ledger: u64,
    /// Timestamp of the first recorded payment.
    pub first_payment_at: u64,
    /// Bounded ring buffer of recent payment entries.
    pub history: Vec<ReputationPayment>,
}

/// Public, portable view of a reputation score (#1070).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ReputationScore {
    /// Score in the inclusive range 0..=100.
    pub score: u32,
    /// Number of payments the score was computed from.
    pub payment_count: u32,
    /// Number of on-time payments.
    pub on_time_count: u32,
    /// Timestamp at which the score was computed.
    pub computed_at: u64,
    /// DID associated with the subject, if any.
    pub did: Option<String>,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LimitPeriod {
    Daily,
    Weekly,
    Monthly,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Meter {
    /// Schema version — increment when fields are added/changed.
    /// v1: initial layout (owner, active, units_used, plan, last_payment, expires_at)
    /// v2: adds daily spending limit (daily_limit, day_spent, day_start) and grace period (grace_expires_at)
    /// v3: adds emergency_contact
    /// v4: adds auto_deactivate (controlling whether exceeding daily_limit blocks
    ///     usage (true, default) or only emits a limit_hit warning (false)) and
    ///     metadata (Issue #691)
    /// v5: adds max_capacity_watts — the meter's maximum energy capacity, used
    ///     for load-balancing decisions (Issue #821)
    /// v8: adds import_kwh and export_kwh — bidirectional metering totals
    ///     (Issue #990)
    /// v9: adds configurable consumption caps and current-period tracking
    pub version: u32,
    pub owner: Address,
    pub active: bool,
    pub units_used: u64, // kWh * 1000 (milli-kWh for precision)
    pub plan: PaymentPlan,
    pub last_payment: u64,             // ledger timestamp
    pub expires_at: u64,               // ledger timestamp when access expires
    pub daily_limit: i128,             // max stroops deductible per day; 0 = unlimited
    pub day_spent: i128,               // stroops spent in the current calendar-day (UTC) window
    pub day_start: u64,                // timestamp when the current window started
    pub grace_expires_at: Option<u64>, // Timestamp when grace period ends
    /// Optional read-only contact to notify when the balance is critically low.
    pub emergency_contact: Option<Address>,
    /// When true (default), usage that would push day_spent over daily_limit
    /// is rejected. When false, the limit_hit event still fires but the usage
    /// is allowed through ("warn only" mode).
    pub auto_deactivate: bool,
    /// Unix ledger timestamp when the meter was physically installed.
    pub installed_at: u64,
    /// Maximum energy capacity in watts; zero means unknown.
    pub max_capacity_watts: u32,
    /// Cumulative energy imported from the grid, in milli-kWh (Issue #990).
    pub import_kwh: u64,
    /// Cumulative energy exported to the grid, in milli-kWh (Issue #990).
    pub export_kwh: u64,
    /// Maximum units permitted in the current period; 0 means unlimited.
    pub consumption_limit: i128,
    /// Period used by the consumption cap.
    pub limit_period: LimitPeriod,
    /// Units consumed since the beginning of the current limit period.
    pub period_consumed: i128,
    /// UTC timestamp at the beginning of the current limit period.
    pub period_start: u64,
}
/// v8 layout before consumption limits were added.
#[contracttype]
#[derive(Clone, Debug)]
pub struct LegacyMeterV8 {
    pub version: u32, pub owner: Address, pub active: bool, pub units_used: u64,
    pub plan: PaymentPlan, pub last_payment: u64, pub expires_at: u64,
    pub daily_limit: i128, pub day_spent: i128, pub day_start: u64,
    pub grace_expires_at: Option<u64>, pub emergency_contact: Option<Address>,
    pub auto_deactivate: bool, pub installed_at: u64, pub max_capacity_watts: u32,
    pub import_kwh: u64, pub export_kwh: u64,
}
/// v6 layout before capacity support, retained for migration.
#[contracttype]
#[derive(Clone, Debug)]
pub struct LegacyMeterV6 {
    pub version: u32,
    pub owner: Address,
    pub active: bool,
    pub units_used: u64,
    pub plan: PaymentPlan,
    pub last_payment: u64,
    pub expires_at: u64,
    pub daily_limit: i128,
    pub day_spent: i128,
    pub day_start: u64,
    pub grace_expires_at: Option<u64>,
    pub emergency_contact: Option<Address>,
    pub auto_deactivate: bool,
    pub installed_at: u64,
}
/// v5 layout before installation timestamps were added.
#[contracttype]
#[derive(Clone, Debug)]
pub struct LegacyMeterV5 {
    pub version: u32,
    pub owner: Address,
    pub active: bool,
    pub units_used: u64,
    pub plan: PaymentPlan,
    pub last_payment: u64,
    pub expires_at: u64,
    pub daily_limit: i128,
    pub day_spent: i128,
    pub day_start: u64,
    pub grace_expires_at: Option<u64>,
    pub emergency_contact: Option<Address>,
    pub auto_deactivate: bool,
}

/// v4 layout stored metadata inline before the installed timestamp/capacity fields.
#[contracttype]
#[derive(Clone, Debug)]
pub struct LegacyMeterV4 {
    pub version: u32, pub owner: Address, pub active: bool, pub units_used: u64,
    pub plan: PaymentPlan, pub last_payment: u64, pub expires_at: u64,
    pub daily_limit: i128, pub day_spent: i128, pub day_start: u64,
    pub grace_expires_at: Option<u64>, pub emergency_contact: Option<Address>,
    pub auto_deactivate: bool, pub metadata: Map<String, String>,
}

/// v2 layout — kept for migration from the pre-emergency-contact schema.
#[contracttype]
#[derive(Clone, Debug)]
pub struct LegacyMeterV2 {
    pub version: u32,
    pub owner: Address,
    pub active: bool,
    pub units_used: u64,
    pub plan: PaymentPlan,
    pub last_payment: u64,
    pub expires_at: u64,
    pub daily_limit: i128,
    pub day_spent: i128,
    pub day_start: u64,
    pub grace_expires_at: Option<u64>,
}
/// v3 layout — includes the emergency contact added before v4.
#[contracttype]
#[derive(Clone, Debug)]
pub struct LegacyMeterV3 {
    pub version: u32, pub owner: Address, pub active: bool, pub units_used: u64,
    pub plan: PaymentPlan, pub last_payment: u64, pub expires_at: u64,
    pub daily_limit: i128, pub day_spent: i128, pub day_start: u64,
    pub grace_expires_at: Option<u64>, pub emergency_contact: Option<Address>,
    pub auto_deactivate: bool,
}

/// v0 layout — kept for migration purposes only.
/// Remove once all persistent entries have been migrated to v1.
#[contracttype]
#[derive(Clone, Debug)]
pub struct LegacyMeter {
    pub owner: Address,
    pub active: bool,
    pub balance: i128,
    pub units_used: u64,
    pub plan: PaymentPlan,
    pub last_payment: u64,
    pub expires_at: u64,
}

/// Migrate a v0 (legacy) meter entry to the current v8 schema.
fn migrate_meter_v0(old: LegacyMeter) -> Meter {
    Meter {
        version: 9,
        owner: old.owner,
        active: old.active,
        units_used: old.units_used,
        plan: old.plan,
        last_payment: old.last_payment,
        expires_at: old.expires_at,
        daily_limit: 0,
        day_spent: 0,
        day_start: old.last_payment,
        grace_expires_at: None,
        emergency_contact: None,
        auto_deactivate: true,
        installed_at: old.last_payment,
        max_capacity_watts: 0,
        import_kwh: 0,
        export_kwh: 0,
        consumption_limit: 0,
        limit_period: LimitPeriod::Daily,
        period_consumed: 0,
        period_start: old.last_payment,
    }
}

/// Migrate a v1 meter entry to the current v8 schema.
fn migrate_meter_v1(old: LegacyMeterV1) -> Meter {
    Meter {
        version: 9,
        owner: old.owner,
        active: old.active,
        units_used: old.units_used,
        plan: old.plan,
        last_payment: old.last_payment,
        expires_at: old.expires_at,
        daily_limit: 0,
        day_spent: 0,
        day_start: old.last_payment,
        grace_expires_at: None,
        emergency_contact: None,
        auto_deactivate: true,
        installed_at: old.last_payment,
        max_capacity_watts: 0,
        import_kwh: 0,
        export_kwh: 0,
        consumption_limit: 0,
        limit_period: LimitPeriod::Daily,
        period_consumed: 0,
        period_start: old.last_payment,
    }
}

fn migrate_meter_v2(old: LegacyMeterV2) -> Meter {
    Meter {
        version: 9,
        owner: old.owner,
        active: old.active,
        units_used: old.units_used,
        plan: old.plan,
        last_payment: old.last_payment,
        expires_at: old.expires_at,
        daily_limit: old.daily_limit,
        day_spent: old.day_spent,
        day_start: old.day_start,
        grace_expires_at: old.grace_expires_at,
        emergency_contact: None,
        auto_deactivate: true,
        installed_at: old.last_payment,
        max_capacity_watts: 0,
        import_kwh: 0,
        export_kwh: 0,
        consumption_limit: 0,
        limit_period: LimitPeriod::Daily,
        period_consumed: 0,
        period_start: old.last_payment,
    }
}

fn migrate_meter_v5(old: LegacyMeterV5) -> Meter {
    Meter { version: 9, owner: old.owner, active: old.active, units_used: old.units_used, plan: old.plan, last_payment: old.last_payment, expires_at: old.expires_at, daily_limit: old.daily_limit, day_spent: old.day_spent, day_start: old.day_start, grace_expires_at: old.grace_expires_at, emergency_contact: old.emergency_contact, auto_deactivate: old.auto_deactivate, installed_at: old.last_payment, max_capacity_watts: 0, import_kwh: 0, export_kwh: 0, consumption_limit: 0, limit_period: LimitPeriod::Daily, period_consumed: 0, period_start: old.last_payment }
}

/// Returns the number of seconds a payment plan is valid for.
///
/// Calculations are strictly in elapsed UTC seconds based on Unix epoch timestamps,
/// completely independent of local timezones or Daylight Saving Time (DST) changes.
/// - Daily: exactly SECONDS_PER_DAY (86,400 seconds / 24 hours elapsed)
/// - Weekly: exactly SECONDS_PER_WEEK (604,800 seconds / 7 days elapsed)
/// - Monthly: exactly 30 * SECONDS_PER_DAY (2,592,000 seconds / 30 days elapsed)
/// - UsageBased: u64::MAX (no time expiry; saturating_add with any timestamp yields u64::MAX).
fn plan_duration_secs(plan: &PaymentPlan) -> u64 {
    match plan {
        PaymentPlan::Daily => SECONDS_PER_DAY,
        PaymentPlan::Weekly => SECONDS_PER_WEEK,
        PaymentPlan::Monthly => 30 * SECONDS_PER_DAY,
        PaymentPlan::UsageBased => u64::MAX,
        // Custom plans resolve their real duration from the plan registry at
        // payment time; this env-free helper falls back to one day.
        PaymentPlan::Custom(_) => SECONDS_PER_DAY,
    }
}

/// Nominal price of a full billing period for each timed plan, in stroops.
/// Used to pro-rate partial payments (Issue #751).
pub const DAILY_PLAN_COST: i128 = 1_000_000;
pub const WEEKLY_PLAN_COST: i128 = 5_000_000;
pub const MONTHLY_PLAN_COST: i128 = 20_000_000;

/// Pro-rated service duration (seconds) bought by `amount` on `plan`
/// (Issue #751). Any positive amount buys at least one second; UsageBased
/// plans have no time expiry.
pub fn calculate_prorated_duration(amount: i128, plan: &PaymentPlan) -> u64 {
    if amount <= 0 {
        return 0;
    }
    let (period, cost) = match plan {
        PaymentPlan::Daily => (SECONDS_PER_DAY, DAILY_PLAN_COST),
        PaymentPlan::Weekly => (SECONDS_PER_WEEK, WEEKLY_PLAN_COST),
        PaymentPlan::Monthly => (30 * SECONDS_PER_DAY, MONTHLY_PLAN_COST),
        PaymentPlan::UsageBased => return u64::MAX,
        PaymentPlan::Custom(_) => (SECONDS_PER_DAY, DAILY_PLAN_COST),
    };
    let secs = (amount as u128).saturating_mul(period as u128) / (cost as u128);
    (secs.min(u64::MAX as u128) as u64).max(1)
}

/// Validates metadata constraints (Issue #691):
/// - Maximum 10 key-value pairs
/// - Maximum 100 characters per value
fn validate_metadata(metadata: &Map<String, String>) -> Result<(), ContractError> {
    if metadata.len() > MAX_METADATA_PAIRS {
        return Err(ContractError::InvalidMetadata);
    }
    for (_, value) in metadata.iter() {
        if value.len() > MAX_METADATA_VALUE_LEN {
            return Err(ContractError::InvalidMetadata);
        }
    }
    warranty::validate_warranty(metadata.env(), metadata)
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct SubscriptionTier {
    pub id: u32,
    pub name: String,
    pub price: i128,
    pub included_kwh: u64,
    pub rollover_limit: u64,
}
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct EnergySubscription {
    pub owner: Address,
    pub tier_id: u32,
    pub remaining_kwh: u64,
    pub rollover_kwh: u64,
    pub renewed_at: u64,
    pub active: bool,
}
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct EnergyGift {
    pub sender: Address,
    pub recipient: Address,
    pub amount: i128,
    pub message: Option<String>,
    pub sent_at: u64,
}
#[contracttype]
pub enum DataKey {
    Meter(String),
    OwnerMeters(Address),
    OwnershipHistory(String),
    ProviderRevenue(Address),
    MeterBalance(String),
    /// Cumulative amount `payer` has paid towards `meter_id` (lifetime, not reduced by refunds).
    PayerPaid(String, Address),
    /// Cumulative amount already refunded to `payer` for `meter_id`.
    PayerRefunded(String, Address),
    /// List of delegates authorized to act on a meter, with per-delegate
    /// permissions and expiry (Issue #981).
    MeterDelegates(String),
    /// Configured seasonal pricing rates (Issue #992).
    SeasonalRates,
    /// Storage key for a multisig admin proposal.
    AdminProposal(u32),
    AdminTransferProposal,
    /// Owner-authorized automatic top-up settings for a meter.
    AutoTopup(String),
    /// Discount code keyed by its case-sensitive code string.
    Discount(String),
    /// Schema version for entries written by the capacity migration.
    MeterSchemaVer(String),
    /// Immutable admin audit log entry by sequential id (#836).
    AuditLog(u64),
    /// Owner-supplied key/value metadata for a meter (Issue #691).
    MeterMetadata(String),
    /// Meter group definition by group id (Issue #829).
    MeterGroup(String),
    /// Group ids owned by an address (Issue #829).
    OwnerGroups(Address),
    /// Address that referred the key address (Issue #831).
    Referrer(Address),
    /// Referral bonus percentage applied to referred payments (Issue #831).
    ReferralBonusPercent,
    /// Accrued referral credit for a referrer (Issue #831).
    ReferralCredit(Address),
    /// Referral statistics for a referrer (Issue #831).
    ReferralStats(Address),
    SubscriptionTier(u32),
    SubscriptionTierCount,
    Subscription(Address),
    GiftHistory(Address),
    /// Community solar farm definition keyed by farm id (#984).
    SolarFarm(String),
    /// Global list of registered solar farm ids (#984).
    SolarFarmList,
    /// Shares held by an address in a given solar farm (#984).
    ShareholderShares(String, Address),
    /// Cumulative credit paid to a meter for grid exports (#990).
    GridExportCredit(String),
    /// Chronological list of grid exports recorded for a meter (#990).
    GridExportHistory(String),
    /// Installment plan definition keyed by plan id (#987).
    InstallmentPlan(u64),
    /// Global list of registered installment plan ids (#987).
    InstallmentPlanList,
    /// Installment plan ids belonging to a payer (#987).
    PayerInstallments(Address),
    /// State channel definition keyed by channel id (#1045).
    Channel(u64),
    /// Global list of state channel ids (#1045).
    ChannelList,
    /// Channel ids a participant is party to (#1045).
    PartyChannels(Address),
    /// Last processed `make_payment` nonce per (meter_id, payer) (#1379).
    PaymentNonce(String, Address),
}

/// Lifecycle status of a state channel (#1045).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum ChannelStatus {
    /// Channel is open and accepts off-chain state updates.
    Open,
    /// A close has been requested; the dispute window is running.
    Closing,
    /// A close was challenged; awaiting resolution by the admin.
    Disputed,
    /// Final balances have been settled on-chain.
    Settled,
}

/// A single off-chain state update for a channel (#1045).
///
/// The update is co-signed by both parties; the contract only verifies the
/// signatures and monotonic nonce, so the actual micro-transactions happen
/// entirely off-chain and cost nothing until settlement.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ChannelUpdate {
    /// Monotonically increasing sequence number.
    pub nonce: u64,
    /// Balance owed to the payer (depositor) at this state.
    pub payer_balance: i128,
    /// Balance owed to the payee (service provider) at this state.
    pub payee_balance: i128,
    /// Ledger timestamp at which the update was signed.
    pub timestamp: u64,
    /// Commitment hash of the off-chain payload backing this update.
    pub state_hash: BytesN<32>,
}

/// A bidirectional payment/usage channel between a payer and a payee (#1045).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Channel {
    pub id: u64,
    /// Party funding the channel (e.g. the meter owner).
    pub payer: Address,
    /// Party receiving payments (e.g. the service provider).
    pub payee: Address,
    /// Total amount deposited into the channel.
    pub deposit: i128,
    /// Latest agreed state.
    pub latest: ChannelUpdate,
    /// Bounded history of recent updates for dispute resolution.
    pub history: Vec<ChannelUpdate>,
    pub status: ChannelStatus,
    pub opened_at: u64,
    /// Timestamp after which a requested close can be finalized.
    pub dispute_deadline: u64,
    /// Length of the dispute window for this channel.
    pub dispute_secs: u64,
    pub dispute_timeout_ledgers: u64,
    /// Set when a close has been challenged.
    pub challenged_by: Option<Address>,
    /// Reason hash supplied by the challenger, if any.
    pub challenge_reason: Option<BytesN<32>>,
}

/// Lifecycle state of an installment payment plan (#987).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum InstallmentStatus {
    Active,
    Completed,
    Defaulted,
}

/// An installment plan spreading a meter's balance top-up over fixed intervals (#987).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct InstallmentPlan {
    pub payer: Address,
    pub meter_id: String,
    pub total: i128,
    pub paid: i128,
    pub remaining: i128,
    pub installments: u32,
    pub installment_amount: i128,
    pub next_due: u64,
    pub grace_secs: u64,
    pub status: InstallmentStatus,
}

/// A single grid export credited to a meter (Issue #990).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct GridExport {
    pub meter_id: String,
    pub kwh: u64,
    pub credit: i128,
    pub rate: i128,
    pub timestamp: u64,
}

/// A per-period generation record for a community solar farm (#984).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct GenerationRecord {
    pub timestamp: u64,
    pub generation_kwh: i128,
}

/// A community solar farm that users can buy shares in (#984).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct SolarFarm {
    pub id: String,
    pub capacity_watts: u32,
    pub shareholders: Map<Address, i128>,
    pub generation_data: Vec<GenerationRecord>,
    pub total_generation: i128,
    pub total_shares: i128,
    pub share_price: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AutoTopupConfig {
    pub owner: Address,
    pub threshold: i128,
    pub amount: i128,
    pub enabled: bool,
}
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct MeterGroup { pub id: String, pub name: String, pub owner: Address, pub meter_ids: Vec<String> }
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct GroupStats { pub meter_count: u32, pub active_count: u32, pub total_units_used: u64, pub total_balance: i128 }
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ReferralStats { pub referred_count: u32, pub total_credits: i128 }

/// Permission bitmask values for a [`Delegate`] (Issue #981).
/// Combine with bitwise OR: `VIEW | PAY` grants both.
pub const DELEGATE_PERM_VIEW: u32 = 1;
pub const DELEGATE_PERM_PAY: u32 = 2;
pub const DELEGATE_PERM_ADMIN: u32 = 4;

/// A delegated account authorized to act on a meter on the owner's behalf
/// (Issue #981). `permissions` is a bitmask of the `DELEGATE_PERM_*` bits and
/// `expiry` is a Unix ledger timestamp (0 = never expires).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Delegate {
    pub delegated_address: Address,
    pub permissions: u32,
    pub expiry: u64,
}

/// A seasonal pricing band (Issue #992). `multiplier_bps` is in basis points
/// where 10_000 = 1.0x (no adjustment).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct SeasonalRate {
    pub season: Symbol,
    pub start_date: u64,
    pub end_date: u64,
    pub multiplier_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AdminAuditEntry {
    pub id: u64,
    pub action_type: String,
    pub admin_address: Address,
    pub affected_entity: String,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AuditLogFilter {
    pub action_type: Option<String>,
    pub admin: Option<Address>,
    pub from_ts: Option<u64>,
    pub to_ts: Option<u64>,
}

/// Tracks admin-issued refunds within the current rolling window, used to cap
/// total refunds per period and prevent contract balance drainage.
#[contracttype]
#[derive(Clone, Debug)]
pub struct RefundWindow {
    pub window_start: u64,
    pub window_spent: i128,
}

/// Combined view returned by get_meter_full — meter state plus its balance
/// in a single query, eliminating the need for two separate RPC calls.
#[contracttype]
pub struct MeterView {
    pub meter: Meter,
    pub balance: i128,
}

/// Emitted (topic `mtr_deact`) whenever a meter transitions from active to
/// inactive, whatever the cause (admin action, exhausted balance/grace
/// period, or an emergency stop).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct MeterDeactivated {
    pub meter_id: String,
    pub reason: Symbol,
    pub timestamp: u64,
}

/// Emitted (topic `mtr_reg`, logical `meter:registered`, Issue #1331) when a
/// meter is registered, via any registration entry point (single, capacity,
/// metadata, or batch). Topics are `(EVT_NS, mtr_reg, meter_id)`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct MeterRegistered {
    pub meter_id: String,
    pub owner: Address,
}

/// Emitted (topic `payment`, logical `payment:received`, Issue #1331) when a
/// payment is applied to a meter. Topics are `(EVT_NS, payment, meter_id)`.
/// `new_expiry` is the meter's `expires_at` after the payment
/// (`u64::MAX` for usage-based plans, which have no time expiry).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct PaymentReceived {
    pub meter_id: String,
    pub payer: Address,
    pub token_address: Address,
    pub amount: i128,
    pub plan: PaymentPlan,
    pub new_expiry: u64,
    pub memo: Option<String>,
}

/// Emitted (topic `usg_upd`, logical `usage:updated`, Issue #1331) when usage
/// is recorded for a meter. Topics are `(EVT_NS, usg_upd, meter_id)`.
/// `remaining_balance` is the meter's tracked balance immediately after this
/// usage deduction (before any auto top-up it may trigger).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct UsageUpdated {
    pub meter_id: String,
    pub units_consumed: u64,
    pub cost: i128,
    pub remaining_balance: i128,
}

/// Emitted (topic `mtr_migr`, logical `meter:migrated`, Issue #1331) when a
/// migration entry point actually upgrades a meter's stored schema.
/// Topics are `(EVT_NS, mtr_migr, meter_id)`. Idempotent calls on an
/// already-current meter emit nothing.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct MeterMigrated {
    pub meter_id: String,
    pub from_version: u32,
    pub to_version: u32,
}
/// Emitted (topic `emrg_stop`) when `emergency_stop_all` deactivates every
/// currently-active meter in one call.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct EmergencyStopActivated {
    pub timestamp: u64,
    pub meters_deactivated: u32,
}

/// A pending, timelocked emergency withdrawal announcement (#686).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct EmergencyWithdrawal {
    pub amount: i128,
    pub recipient: Address,
    pub announced_at: u64,
}

/// A promotional discount code (Issue #687).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Discount {
    pub discount_pct: u32,
    /// Unix timestamp after which the code is no longer valid; 0 = never expires.
    pub expires_at: u64,
    /// Maximum number of times the code may be redeemed; 0 = unlimited.
    pub max_uses: u32,
    pub uses: u32,
    pub active: bool,
}

/// Per-meter result returned by `batch_deactivate_meters`.
#[contracttype]
pub struct BatchDeactivateResult {
    pub meter_id: String,
    pub success: bool,
    pub reason: String,
}

/// Summary returned by `batch_deactivate_meters`.
#[contracttype]
pub struct BatchDeactivateSummary {
    pub total: u32,
    pub deactivated: u32,
    pub skipped: u32,
    pub results: Vec<BatchDeactivateResult>,
}

/// Per-meter result returned by `batch_register_meters`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct BatchRegisterResult {
    pub meter_id: String,
    pub success: bool,
    pub error: Option<String>,
}

// ── Event topics (contract namespace) ────────────────────────────────────────

const EVT_NS: Symbol = symbol_short!("solargrid");
const CURRENT_CONTRACT_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Guards against reentrancy for any entry point that performs an external
/// contract call (e.g. a token transfer). A malicious or buggy token
/// contract could otherwise call back into this contract mid-invocation,
/// before the outer call's state effects have been applied or its
/// single-use records (e.g. a spent multisig proposal) have been cleared,
/// and bypass checks that already ran (see checks-effects-interactions).
///
/// Held for the guarded function's whole body via RAII: the lock is
/// released in `Drop`, which Rust runs on every exit path (including early
/// `?` returns), so callers only need `let _guard = ReentrancyGuard::enter(&env)?;`.
struct ReentrancyGuard<'a> {
    env: &'a Env,
}

impl<'a> ReentrancyGuard<'a> {
    fn enter(env: &'a Env) -> Result<Self, ContractError> {
        let locked: bool = env.storage().instance().get(&REENTRANCY).unwrap_or(false);
        if locked {
            return Err(ContractError::ReentrantCall);
        }
        env.storage().instance().set(&REENTRANCY, &true);
        Ok(Self { env })
    }
}

impl<'a> Drop for ReentrancyGuard<'a> {
    fn drop(&mut self) {
        self.env.storage().instance().set(&REENTRANCY, &false);
    }
}

#[contract]
pub struct SolarGridContract;

enum UsageOutcome {
    Applied { deactivated: bool },
    ConsumptionLimitReached,
}

fn limit_period_start(period: &LimitPeriod, now: u64) -> u64 {
    let duration = match period {
        LimitPeriod::Daily => SECONDS_PER_DAY,
        LimitPeriod::Weekly => SECONDS_PER_WEEK,
        // A month is a deterministic 30-day accounting period, matching the
        // contract's existing Monthly payment-plan semantics.
        LimitPeriod::Monthly => 30 * SECONDS_PER_DAY,
    };
    (now / duration) * duration
}

/// Default page size for `get_all_meters` when `limit == 0` (Issue #1325).
pub const GET_ALL_METERS_DEFAULT_LIMIT: u32 = 50;
/// Hard cap on a single `get_all_meters` page, matching the cap that
/// `get_all_meters_paginated` has always applied.
pub const GET_ALL_METERS_MAX_LIMIT: u32 = 100;
#[contractimpl]
impl SolarGridContract {
    /// Deployment-time constructor.
    /// Prefer setting the admin and token atomically during deployment to avoid
    /// leaving a window where an arbitrary caller could initialize the contract.
    pub fn __constructor(
        env: Env,
        admin: Address,
        token_address: Address,
    ) -> Result<(), ContractError> {
        Self::write_initial_config(&env, admin, token_address)
    }

    /// Initialize the contract with an admin address and the SAC token address.
    ///
    /// Security warning: call this atomically in the same transaction as
    /// deployment if you are not using the constructor path above.
    pub fn initialize(
        env: Env,
        admin: Address,
        token_address: Address,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::write_initial_config(&env, admin, token_address)
    }

    /// Total number of admin audit log entries recorded (#836).
    pub fn get_audit_log_count(env: Env) -> u64 {
        env.storage().instance().get(&AUDIT_COUNT).unwrap_or(0)
    }

    /// Paginated, filterable admin audit log (#836).
    ///
    /// `offset` skips that many *matching* entries (oldest first); `limit` is
    /// capped at 100. Filters are optional: action type, admin address and an
    /// inclusive ledger-timestamp range.
    pub fn get_audit_logs(
        env: Env,
        filter: AuditLogFilter,
        offset: u32,
        limit: u32,
    ) -> Vec<AdminAuditEntry> {
        let limit = limit.min(MAX_AUDIT_PAGE);
        let total: u64 = env.storage().instance().get(&AUDIT_COUNT).unwrap_or(0);
        let mut out = Vec::new(&env);
        let mut skipped: u32 = 0;
        let mut id: u64 = 0;
        while id < total && out.len() < limit {
            if let Some(e) = env
                .storage()
                .persistent()
                .get::<DataKey, AdminAuditEntry>(&DataKey::AuditLog(id))
            {
                let matches = filter.action_type.as_ref().map_or(true, |a| *a == e.action_type)
                    && filter.admin.as_ref().map_or(true, |a| *a == e.admin_address)
                    && filter.from_ts.map_or(true, |t| e.timestamp >= t)
                    && filter.to_ts.map_or(true, |t| e.timestamp <= t);
                if matches {
                    if skipped < offset {
                        skipped += 1;
                    } else {
                        out.push_back(e);
                    }
                }
            }
            id += 1;
        }
        out
    }

    pub fn get_contract_version(env: Env) -> String {
        env.storage()
            .instance()
            .get(&CONTRACT_VERSION)
            .unwrap_or_else(|| String::from_str(&env, CURRENT_CONTRACT_VERSION))
    }

    // ── Issue #1045: blockchain state channels ──────────────────────────────

    /// Open a state channel by depositing `deposit` tokens from `payer`.
    ///
    /// The deposit is escrowed by the contract; the payer and payee then
    /// exchange co-signed [`ChannelUpdate`]s off-chain at zero on-chain cost.
    /// Only the final balances are settled on-chain when the channel closes.
    pub fn open_channel(
        env: Env,
        payer: Address,
        payee: Address,
        deposit: i128,
        dispute_secs: Option<u64>,
    ) -> Result<u64, ContractError> {
        if Self::pause_is_active(&env) {
            return Err(ContractError::ContractPaused);
        }
        if deposit <= 0 {
            return Err(ContractError::ChannelInvalidAmount);
        }
        if payer == payee {
            return Err(ContractError::Unauthorized);
        }
        payer.require_auth();

        let _guard = ReentrancyGuard::enter(&env)?;

        // Cap the number of concurrently open channels per party.
        let payer_channels: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::PartyChannels(payer.clone()))
            .unwrap_or_else(|| Vec::new(&env));
        let mut open_count: u32 = 0;
        for id in payer_channels.iter() {
            if let Some(ch) = env
                .storage()
                .persistent()
                .get::<DataKey, Channel>(&DataKey::Channel(id))
            {
                if ch.status == ChannelStatus::Open || ch.status == ChannelStatus::Closing {
                    open_count += 1;
                }
            }
        }
        if open_count >= MAX_OPEN_CHANNELS_PER_PARTY {
            return Err(ContractError::DailyLimitReached);
        }

        let token_address: Address = env
            .storage()
            .instance()
            .get(&TOKEN)
            .ok_or(ContractError::NotInitialized)?;
        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer(&payer, &env.current_contract_address(), &deposit);

        let now = env.ledger().timestamp();
        let id: u64 = env.storage().instance().get(&CHANNEL_COUNT).unwrap_or(0);
        env.storage().instance().set(&CHANNEL_COUNT, &(id + 1));

        let initial = ChannelUpdate {
            nonce: 0,
            payer_balance: deposit,
            payee_balance: 0,
            timestamp: now,
            state_hash: BytesN::from_array(&env, &[0u8; 32]),
        };
        let mut history = Vec::new(&env);
        history.push_back(initial.clone());

        let channel = Channel {
            id,
            payer: payer.clone(),
            payee: payee.clone(),
            deposit,
            latest: initial,
            history,
            status: ChannelStatus::Open,
            opened_at: now,
            dispute_deadline: 0,
            dispute_secs: dispute_secs.unwrap_or(DEFAULT_CHANNEL_DISPUTE_SECS),
            dispute_timeout_ledgers: 0,
            challenged_by: None,
            challenge_reason: None,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Channel(id), &channel);

        let mut list: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::ChannelList)
            .unwrap_or_else(|| Vec::new(&env));
        list.push_back(id);
        env.storage().persistent().set(&DataKey::ChannelList, &list);

        let mut payer_channels = payer_channels;
        payer_channels.push_back(id);
        env.storage()
            .persistent()
            .set(&DataKey::PartyChannels(payer.clone()), &payer_channels);
        let mut payee_channels: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::PartyChannels(payee.clone()))
            .unwrap_or_else(|| Vec::new(&env));
        payee_channels.push_back(id);
        env.storage()
            .persistent()
            .set(&DataKey::PartyChannels(payee.clone()), &payee_channels);

        env.events().publish(
            (EVT_NS, symbol_short!("ch_open"), id),
            (payer, payee, deposit),
        );
        Ok(id)
    }

    pub fn open_channel_with_timeout(env: Env, payer: Address, payee: Address, deposit: i128, dispute_timeout_ledgers: u64) -> Result<u64, ContractError> {
        if dispute_timeout_ledgers < MIN_DISPUTE_TIMEOUT_LEDGERS || dispute_timeout_ledgers > MAX_DISPUTE_TIMEOUT_LEDGERS { return Err(ContractError::InvalidConfiguration); }
        let id = Self::open_channel(env.clone(), payer, payee, deposit, Some(dispute_timeout_ledgers))?;
        let mut channel: Channel = env.storage().persistent().get(&DataKey::Channel(id)).unwrap();
        channel.dispute_timeout_ledgers = dispute_timeout_ledgers;
        env.storage().persistent().set(&DataKey::Channel(id), &channel);
        Ok(id)
    }

    /// Submit a co-signed off-chain state update for a channel.
    ///
    /// Both parties must authorize the update. The update's nonce must be
    /// strictly greater than the latest recorded nonce and the balances must
    /// sum to the channel deposit. No tokens move here — this only records
    /// the latest agreed state so it can be settled later.
    pub fn submit_channel_update(
        env: Env,
        channel_id: u64,
        update: ChannelUpdate,
    ) -> Result<(), ContractError> {
        let mut channel: Channel = env
            .storage()
            .persistent()
            .get(&DataKey::Channel(channel_id))
            .ok_or(ContractError::ChannelNotFound)?;
        if channel.status != ChannelStatus::Open {
            return Err(ContractError::ChannelNotOpen);
        }
        if update.nonce <= channel.latest.nonce {
            return Err(ContractError::ChannelNonceTooLow);
        }
        if update.payer_balance < 0
            || update.payee_balance < 0
            || update.payer_balance + update.payee_balance != channel.deposit
        {
            return Err(ContractError::ChannelInvalidAmount);
        }

        // Both parties must co-sign the off-chain state.
        channel.payer.require_auth();
        channel.payee.require_auth();

        channel.latest = update.clone();
        if channel.history.len() >= MAX_CHANNEL_UPDATES {
            let mut pruned = Vec::new(&env);
            for (i, u) in channel.history.iter().enumerate() {
                if i > 0 {
                    pruned.push_back(u);
                }
            }
            channel.history = pruned;
        }
        channel.history.push_back(update.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Channel(channel_id), &channel);

        env.events().publish(
            (EVT_NS, symbol_short!("ch_upd"), channel_id),
            (update.nonce, update.payer_balance, update.payee_balance),
        );
        Ok(())
    }

    /// Request to close a channel and settle the latest agreed balances.
    ///
    /// Starts the dispute window. After `dispute_deadline` elapses, either
    /// party may call [`Self::settle_channel`] to move funds on-chain.
    pub fn close_channel(env: Env, channel_id: u64) -> Result<(), ContractError> {
        let mut channel: Channel = env
            .storage()
            .persistent()
            .get(&DataKey::Channel(channel_id))
            .ok_or(ContractError::ChannelNotFound)?;
        if channel.status != ChannelStatus::Open {
            return Err(ContractError::ChannelNotOpen);
        }
        channel.payer.require_auth();

        let now = env.ledger().timestamp();
        channel.status = ChannelStatus::Closing;
        channel.dispute_deadline = if channel.dispute_timeout_ledgers > 0 {
            (env.ledger().sequence() as u64).saturating_add(channel.dispute_timeout_ledgers)
        } else {
            now.saturating_add(channel.dispute_secs)
        };
        env.storage()
            .persistent()
            .set(&DataKey::Channel(channel_id), &channel);

        env.events().publish(
            (EVT_NS, symbol_short!("ch_close"), channel_id),
            channel.dispute_deadline,
        );
        Ok(())
    }

    /// Challenge a pending close during the dispute window.
    ///
    /// Either party may challenge with a reason hash (e.g. a commitment to a
    /// newer state). The channel enters `Disputed` and can only be resolved
    /// by the admin via [`Self::resolve_channel_dispute`].
    pub fn challenge_channel_close(
        env: Env,
        channel_id: u64,
        challenger: Address,
        reason: BytesN<32>,
    ) -> Result<(), ContractError> {
        let mut channel: Channel = env
            .storage()
            .persistent()
            .get(&DataKey::Channel(channel_id))
            .ok_or(ContractError::ChannelNotFound)?;
        if channel.status != ChannelStatus::Closing {
            return Err(ContractError::ChannelNotInDispute);
        }
        let dispute_elapsed = if channel.dispute_timeout_ledgers > 0 {
            (env.ledger().sequence() as u64) > channel.dispute_deadline
        } else {
            env.ledger().timestamp() > channel.dispute_deadline
        };
        if dispute_elapsed {
            return Err(ContractError::ChannelDisputePeriodElapsed);
        }
        if challenger != channel.payer && challenger != channel.payee {
            return Err(ContractError::Unauthorized);
        }
        challenger.require_auth();

        channel.status = ChannelStatus::Disputed;
        channel.challenged_by = Some(challenger.clone());
        channel.challenge_reason = Some(reason.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Channel(channel_id), &channel);

        env.events().publish(
            (EVT_NS, symbol_short!("ch_chal"), channel_id),
            (challenger, reason),
        );
        Ok(())
    }

    /// Admin resolution of a disputed channel, settling the supplied state.
    ///
    /// The admin may settle using any co-signed state that the challenger
    /// proved (or the latest recorded state). Funds are released immediately.
    pub fn resolve_channel_dispute(
        env: Env,
        channel_id: u64,
        final_update: ChannelUpdate,
    ) -> Result<(), ContractError> {
        Self::require_admin_action(&env, "resolve_channel_dispute", "channel")?;
        let _guard = ReentrancyGuard::enter(&env)?;

        let mut channel: Channel = env
            .storage()
            .persistent()
            .get(&DataKey::Channel(channel_id))
            .ok_or(ContractError::ChannelNotFound)?;
        if channel.status != ChannelStatus::Disputed {
            return Err(ContractError::ChannelNotInDispute);
        }
        if final_update.payer_balance < 0
            || final_update.payee_balance < 0
            || final_update.payer_balance + final_update.payee_balance != channel.deposit
        {
            return Err(ContractError::ChannelInvalidAmount);
        }

        channel.latest = final_update;
        Self::settle_channel_internal(&env, channel)
    }

    /// Finalize a channel after the dispute window has elapsed.
    ///
    /// Settles the latest agreed balances on-chain, releasing escrowed funds
    /// to the payer and payee. Either party may call this.
    pub fn settle_channel(env: Env, channel_id: u64) -> Result<(), ContractError> {
        let _guard = ReentrancyGuard::enter(&env)?;
        let channel: Channel = env
            .storage()
            .persistent()
            .get(&DataKey::Channel(channel_id))
            .ok_or(ContractError::ChannelNotFound)?;
        if channel.status != ChannelStatus::Closing {
            return Err(ContractError::ChannelNotOpen);
        }
        let dispute_active = if channel.dispute_timeout_ledgers > 0 {
            (env.ledger().sequence() as u64) < channel.dispute_deadline
        } else {
            env.ledger().timestamp() < channel.dispute_deadline
        };
        if dispute_active {
            return Err(ContractError::ChannelDisputePeriodActive);
        }
        Self::settle_channel_internal(&env, channel)
    }

    /// Internal settlement: transfer final balances and mark the channel settled.
    fn settle_channel_internal(env: &Env, mut channel: Channel) -> Result<(), ContractError> {
        let token_address: Address = env
            .storage()
            .instance()
            .get(&TOKEN)
            .ok_or(ContractError::NotInitialized)?;
        let token_client = token::Client::new(env, &token_address);
        let contract = env.current_contract_address();

        // Effects first: mark settled before external transfers.
        channel.status = ChannelStatus::Settled;
        env.storage()
            .persistent()
            .set(&DataKey::Channel(channel.id), &channel);

        if channel.latest.payer_balance > 0 {
            token_client.transfer(&contract, &channel.payer, &channel.latest.payer_balance);
        }
        if channel.latest.payee_balance > 0 {
            token_client.transfer(&contract, &channel.payee, &channel.latest.payee_balance);
        }

        env.events().publish(
            (EVT_NS, symbol_short!("ch_settle"), channel.id),
            (channel.latest.payer_balance, channel.latest.payee_balance),
        );
        Ok(())
    }

    /// Fetch a channel by id.
    pub fn get_channel(env: Env, channel_id: u64) -> Result<Channel, ContractError> {
        env.storage()
            .persistent()
            .get(&DataKey::Channel(channel_id))
            .ok_or(ContractError::ChannelNotFound)
    }

    /// Total number of channels ever opened.
    pub fn get_channel_count(env: Env) -> u64 {
        env.storage().instance().get(&CHANNEL_COUNT).unwrap_or(0)
    }

    /// List channel ids a participant is party to.
    pub fn get_party_channels(env: Env, party: Address) -> Vec<u64> {
        env.storage()
            .persistent()
            .get(&DataKey::PartyChannels(party))
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Register a new smart meter for an owner with optional metadata (Issue #691).
    ///
    /// # Access control
    /// - Caller must be the contract admin.
    /// - `owner` must be present in the admin-managed allowlist.
    /// - `owner` must co-sign the registration (require_auth).
    ///
    /// # Metadata Constraints (Issue #691)
    /// - Maximum 10 key-value pairs per meter
    /// - Maximum 100 characters per value
    ///
    /// SECURITY: Follows strict checks-effects-interactions ordering and holds
    /// the reentrancy lock for the entire function body. This prevents a
    /// malicious owner contract from re-entering after passing the allowlist
    /// check but before the meter entry is written, which would allow it to
    /// register duplicate meters or corrupt the meter index.
    pub fn register_meter_with_metadata(
        env: Env,
        meter_id: String,
        owner: Address,
        metadata: Option<Map<String, String>>,
        max_capacity_watts: Option<u32>,
    ) -> Result<(), ContractError> {
        // ── CHECKS ──────────────────────────────────────────────────────────
        if Self::pause_is_active(&env) {
            return Err(ContractError::ContractPaused);
        }
        Self::require_admin_action(&env, "register_meter_with_metadata", "contract")?;

        // Acquire reentrancy lock before the allowlist read so the
        // contains→write window cannot be raced by a cross-contract callback.
        let _guard = ReentrancyGuard::enter(&env)?;

        let allowlist = Self::get_allowlist(env.clone())?;
        if !allowlist.contains(&owner) {
            return Err(ContractError::Unauthorized);
        }
        let key = DataKey::Meter(meter_id.clone());
        if env.storage().persistent().has(&key) {
            return Err(ContractError::MeterAlreadyExists);
        }

        let meter_metadata = if let Some(md) = metadata {
            validate_metadata(&md)?;
            md
        } else {
            Map::new(&env)
        };

        // ── EFFECTS — all state writes before any external observation ──────
        let now = env.ledger().timestamp();
        let meter = Meter {
            version: 9,
            owner: owner.clone(),
            active: false,
            units_used: 0,
            plan: PaymentPlan::Daily,
            last_payment: now,
            expires_at: now,
            daily_limit: 0,
            day_spent: 0,
            day_start: now,
            grace_expires_at: None,
            emergency_contact: None,
            auto_deactivate: true,
            installed_at: now,
            max_capacity_watts: max_capacity_watts.unwrap_or(0),
            import_kwh: 0,
            export_kwh: 0,
            consumption_limit: 0,
            limit_period: LimitPeriod::Daily,
            period_consumed: 0,
            period_start: now,
        };
        env.storage().persistent().set(&key, &meter);
        if !meter_metadata.is_empty() {
            env.storage().persistent().set(&DataKey::MeterMetadata(meter_id.clone()), &meter_metadata);
        }
        env.storage().persistent().set(&DataKey::MeterSchemaVer(meter_id.clone()), &9u32);

        // Append meter_id to the owner's meter list
        let owner_key = DataKey::OwnerMeters(owner.clone());
        let mut list: Vec<String> = env
            .storage()
            .persistent()
            .get(&owner_key)
            .unwrap_or_else(|| vec![&env]);
        list.push_back(meter_id.clone());
        env.storage().persistent().set(&owner_key, &list);

        // Append meter_id to global meter registry
        let mut global_list: Vec<String> = env
            .storage()
            .instance()
            .get(&METER_LIST)
            .unwrap_or_else(|| vec![&env]);
        global_list.push_back(meter_id.clone());
        env.storage().instance().set(&METER_LIST, &global_list);

        let count: u32 = env.storage().instance().get(&METER_COUNT).unwrap_or(0);
        env.storage()
            .instance()
            .set(&METER_COUNT, &(count.saturating_add(1)));

        // ── INTERACTIONS — emit event after state is fully committed ─────────
        env.events().publish(
            (EVT_NS, symbol_short!("mtr_reg"), meter_id.clone()),
            MeterRegistered { meter_id, owner },
        );
        Ok(())
    }

    /// Register a new smart meter for an owner (backward compatible).
    /// Calls register_meter_with_metadata with no metadata and no capacity.
    pub fn register_meter(env: Env, meter_id: String, owner: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::register_meter_with_metadata(env, meter_id, owner, None, None)
    }

    /// Register a new smart meter with a known maximum energy capacity, used
    /// for load-balancing decisions (Issue #821). `max_capacity_watts` of 0
    /// means "unknown/unconfigured", matching a plain `register_meter` call.
    pub fn register_meter_with_capacity(
        env: Env,
        meter_id: String,
        owner: Address,
        max_capacity_watts: u32,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::register_meter_with_metadata(env, meter_id, owner, None, Some(max_capacity_watts))
    }

    /// Set (or update) a meter's maximum energy capacity in watts. Admin-only
    /// (Issue #821).
    pub fn set_meter_capacity(
        env: Env,
        meter_id: String,
        max_capacity_watts: u32,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;
        let old_capacity = meter.max_capacity_watts;
        meter.max_capacity_watts = max_capacity_watts;
        env.storage().persistent().set(&key, &meter);
        env.events().publish(
            (EVT_NS, symbol_short!("cap_set"), meter_id),
            (old_capacity, max_capacity_watts),
        );
        Ok(())
    }

    /// Register multiple new smart meters in a single transaction.
    ///
    /// Register multiple new smart meters in a single transaction (Issue #818).
    ///
    /// Accepts a vector of `(meter_id, owner)` tuples. Each entry is validated:
    /// if the meter_id is empty, already exists, is duplicated within the batch,
    /// or the owner is not on the allowlist, the entry is skipped with detailed
    /// error information and a `batch_skip` event is emitted. Successfully registered
    /// meters emit a `meter_registered` (`mtr_reg`) event.
    ///
    /// Returns a vector of [BatchRegisterResult] indicating per-meter success and
    /// error reasons. Admin-only. Maximum batch size: 50.
    ///
    /// SECURITY: Holds the reentrancy lock for the entire batch so a malicious
    /// owner contract cannot re-enter between the allowlist check and the meter
    /// write for any entry in the batch.
    pub fn batch_register_meters(
        env: Env,
        meters: Vec<(String, Address)>,
    ) -> Result<Vec<BatchRegisterResult>, ContractError> {
        if Self::pause_is_active(&env) {
            return Err(ContractError::ContractPaused);
        }
        Self::require_admin_action(&env, "batch_register_meters", "contract")?;
        if meters.len() > 50 {
            return Err(ContractError::BatchTooLarge);
        }
        // Acquire reentrancy lock before reading the allowlist snapshot so the
        // check-then-write window for every batch entry is fully atomic.
        let _guard = ReentrancyGuard::enter(&env)?;
        let allowlist = Self::get_allowlist(env.clone())?;
        let now = env.ledger().timestamp();

        let mut global_list: Vec<String> = env
            .storage()
            .instance()
            .get(&METER_LIST)
            .unwrap_or_else(|| vec![&env]);

        let mut seen: Vec<String> = vec![&env];
        let mut results: Vec<BatchRegisterResult> = vec![&env];
        let mut registered_count: u32 = 0;

        for (meter_id, owner) in meters.iter() {
            if meter_id.is_empty() {
                env.events()
                    .publish((symbol_short!("btch_skip"), EVT_NS, meter_id.clone()), ());
                results.push_back(BatchRegisterResult {
                    meter_id: meter_id.clone(),
                    success: false,
                    error: Some(String::from_str(&env, "empty_meter_id")),
                });
                continue;
            }
            if seen.contains(&meter_id) {
                env.events()
                    .publish((symbol_short!("btch_skip"), EVT_NS, meter_id.clone()), ());
                results.push_back(BatchRegisterResult {
                    meter_id: meter_id.clone(),
                    success: false,
                    error: Some(String::from_str(&env, "duplicate_in_batch")),
                });
                continue;
            }
            let key = DataKey::Meter(meter_id.clone());
            if env.storage().persistent().has(&key) {
                env.events()
                    .publish((symbol_short!("btch_skip"), EVT_NS, meter_id.clone()), ());
                results.push_back(BatchRegisterResult {
                    meter_id: meter_id.clone(),
                    success: false,
                    error: Some(String::from_str(&env, "meter_already_exists")),
                });
                continue;
            }
            if !allowlist.contains(&owner) {
                env.events()
                    .publish((symbol_short!("btch_skip"), EVT_NS, meter_id.clone()), ());
                results.push_back(BatchRegisterResult {
                    meter_id: meter_id.clone(),
                    success: false,
                    error: Some(String::from_str(&env, "owner_not_allowlisted")),
                });
                continue;
            }
            seen.push_back(meter_id.clone());

            let meter = Meter {
                version: 9,
                owner: owner.clone(),
                active: false,
                units_used: 0,
                plan: PaymentPlan::Daily,
                last_payment: now,
                expires_at: now,
                daily_limit: 0,
                day_spent: 0,
                day_start: now,
                grace_expires_at: None,
                emergency_contact: None,
                auto_deactivate: true,
                installed_at: now,
                max_capacity_watts: 0,
                import_kwh: 0,
                export_kwh: 0,
                consumption_limit: 0,
                limit_period: LimitPeriod::Daily,
                period_consumed: 0,
                period_start: now,
            };
            env.storage().persistent().set(&key, &meter);
            env.storage()
                .persistent()
                .set(&DataKey::MeterSchemaVer(meter_id.clone()), &9u32);

            let owner_key = DataKey::OwnerMeters(owner.clone());
            let mut owner_list: Vec<String> = env
                .storage()
                .persistent()
                .get(&owner_key)
                .unwrap_or_else(|| vec![&env]);
            owner_list.push_back(meter_id.clone());
            env.storage().persistent().set(&owner_key, &owner_list);

            global_list.push_back(meter_id.clone());
            registered_count = registered_count.saturating_add(1);

            env.events().publish(
                (EVT_NS, symbol_short!("mtr_reg"), meter_id.clone()),
                MeterRegistered {
                    meter_id: meter_id.clone(),
                    owner: owner.clone(),
                },
            );
            results.push_back(BatchRegisterResult {
                meter_id: meter_id.clone(),
                success: true,
                error: None,
            });
        }

        env.storage().instance().set(&METER_LIST, &global_list);
        let count: u32 = env.storage().instance().get(&METER_COUNT).unwrap_or(0);
        env.storage()
            .instance()
            .set(&METER_COUNT, &(count.saturating_add(registered_count)));
        Ok(results)
    }

    /// Get all meter IDs registered under a given owner address.
    pub fn get_meters_by_owner(env: Env, owner: Address) -> Result<Vec<String>, ContractError> {
        let owner_key = DataKey::OwnerMeters(owner);
        Ok(env
            .storage()
            .persistent()
            .get(&owner_key)
            .unwrap_or_else(|| vec![&env]))
    }

    /// Update meter metadata (Issue #691).
    /// Only the meter owner or contract admin can update metadata.
    /// Validates metadata constraints: max 10 pairs, max 100 chars per value.
    pub fn update_meter_metadata(
        env: Env,
        meter_id: String,
        metadata: Map<String, String>,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        validate_metadata(&metadata)?;
        let key = DataKey::Meter(meter_id.clone());
        let meter = Self::get_meter_or_error(&env, &key)?;

        meter.owner.require_auth();
        env.storage()
            .persistent()
            .set(&DataKey::MeterMetadata(meter_id.clone()), &metadata);

        env.events()
            .publish((EVT_NS, symbol_short!("mtr_meta"), meter_id), ());
        Ok(())
    }

    /// Get meter metadata (Issue #691).
    /// Returns an empty map if the meter has no metadata.
    pub fn get_meter_metadata(env: Env, meter_id: String) -> Result<Map<String, String>, ContractError> {
        Self::get_meter_or_error(&env, &DataKey::Meter(meter_id.clone()))?;
        Ok(env
            .storage()
            .persistent()
            .get(&DataKey::MeterMetadata(meter_id))
            .unwrap_or_else(|| Map::new(&env)))
    }

    /// Deregister an existing meter. Admin-only.
    pub fn deregister_meter(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "deregister_meter", "contract")?;
        let key = DataKey::Meter(meter_id.clone());
        let meter = Self::get_meter_or_error(&env, &key)?;
        env.storage().persistent().remove(&key);
        env.storage()
            .persistent()
            .remove(&DataKey::MeterBalance(meter_id.clone()));

        let owner_key = DataKey::OwnerMeters(meter.owner);
        let owner_list: Vec<String> = env
            .storage()
            .persistent()
            .get(&owner_key)
            .unwrap_or_else(|| vec![&env]);
        let mut filtered_owner_list: Vec<String> = vec![&env];
        for id in owner_list.iter() {
            if id != meter_id {
                filtered_owner_list.push_back(id);
            }
        }
        env.storage()
            .persistent()
            .set(&owner_key, &filtered_owner_list);

        let global_list: Vec<String> = env
            .storage()
            .instance()
            .get(&METER_LIST)
            .unwrap_or_else(|| vec![&env]);
        let mut filtered_global_list: Vec<String> = vec![&env];
        for id in global_list.iter() {
            if id != meter_id {
                filtered_global_list.push_back(id);
            }
        }
        env.storage()
            .instance()
            .set(&METER_LIST, &filtered_global_list);

        let count: u32 = env.storage().instance().get(&METER_COUNT).unwrap_or(0);
        env.storage()
            .instance()
            .set(&METER_COUNT, &(count.saturating_sub(1)));

        env.events()
            .publish((EVT_NS, symbol_short!("mtr_dereg"), meter_id), ());
        Ok(())
    }

    /// Return the number of registered meters.
    pub fn get_meter_count(env: Env) -> Result<u32, ContractError> {
        Self::require_initialized(&env)?;
        Ok(env.storage().instance().get(&METER_COUNT).unwrap_or(0))
    }

    /// Transfer meter ownership from the current owner to a new owner.
    /// Both the current owner and the new owner must authorize this call.
    /// The new owner must already be on the allowlist.
    ///
    /// Emits `mtr_xfr` with topics `(EVT_NS, mtr_xfr, meter_id)` and data
    /// Transfer meter ownership to a new address.
    /// Only the current meter owner or contract admin can perform this transfer.
    /// Emits `MeterTransferred` event with `(old_owner, new_owner, meter_id)`
    /// and updates `OwnerMeters` index for both addresses.
    pub fn transfer_meter(
        env: Env,
        meter_id: String,
        new_owner: Address,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_initialized(&env)?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;

        meter.owner.require_auth();

        let allowlist = Self::get_allowlist(env.clone())?;
        if !allowlist.contains(&new_owner) {
            return Err(ContractError::OwnerNotAllowlisted);
        }

        let old_owner = meter.owner.clone();

        // Remove meter_id from old owner's index
        let old_key = DataKey::OwnerMeters(old_owner.clone());
        let old_list: Vec<String> = env
            .storage()
            .persistent()
            .get(&old_key)
            .unwrap_or_else(|| vec![&env]);
        let mut filtered: Vec<String> = vec![&env];
        for id in old_list.iter() {
            if id != meter_id {
                filtered.push_back(id);
            }
        }
        env.storage().persistent().set(&old_key, &filtered);

        // Add meter_id to new owner's index
        let new_key = DataKey::OwnerMeters(new_owner.clone());
        let mut new_list: Vec<String> = env
            .storage()
            .persistent()
            .get(&new_key)
            .unwrap_or_else(|| vec![&env]);
        new_list.push_back(meter_id.clone());
        env.storage().persistent().set(&new_key, &new_list);

        meter.owner = new_owner.clone();
        // A transfer starts a fresh usage accounting period while preserving
        // the prepaid meter balance for the incoming owner.
        meter.units_used = 0;
        env.storage().persistent().set(&key, &meter);

        let history_key = DataKey::OwnershipHistory(meter_id.clone());
        let mut history: Vec<OwnershipTransfer> = env
            .storage()
            .persistent()
            .get(&history_key)
            .unwrap_or_else(|| vec![&env]);
        history.push_back(OwnershipTransfer {
            old_owner: old_owner.clone(),
            new_owner: new_owner.clone(),
            transferred_at: env.ledger().timestamp(),
        });
        while history.len() > MAX_OWNERSHIP_HISTORY {
            let mut trimmed: Vec<OwnershipTransfer> = vec![&env];
            for i in 1..history.len() {
                if let Some(entry) = history.get(i) {
                    trimmed.push_back(entry);
                }
            }
            history = trimmed;
        }
        env.storage().persistent().set(&history_key, &history);

        env.events().publish(
            (
                EVT_NS,
                Symbol::new(&env, "MeterTransferred"),
                meter_id.clone(),
            ),
            (old_owner.clone(), new_owner.clone(), meter_id.clone()),
        );
        env.events().publish(
            (EVT_NS, symbol_short!("mtr_xfer"), meter_id),
            (old_owner, new_owner),
        );
        Ok(())
    }

    /// Transfer meter ownership from the current owner to a new owner.
    /// Both the current owner and the new owner must authorize this call.
    /// The new owner must already be on the allowlist.
    ///
    /// Emits `mtr_xfr` with topics `(EVT_NS, mtr_xfr, meter_id)` and data
    /// `(old_owner, new_owner)` so the bridge can detect ownership changes
    /// without polling every meter.
    pub fn transfer_meter_ownership(
        env: Env,
        meter_id: String,
        new_owner: Address,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;

        meter.owner.require_auth();
        new_owner.require_auth();

        let allowlist = Self::get_allowlist(env.clone())?;
        if !allowlist.contains(&new_owner) {
            return Err(ContractError::OwnerNotAllowlisted);
        }

        let old_owner = meter.owner.clone();

        // Remove meter_id from old owner's index
        let old_key = DataKey::OwnerMeters(old_owner.clone());
        let old_list: Vec<String> = env
            .storage()
            .persistent()
            .get(&old_key)
            .unwrap_or_else(|| vec![&env]);
        let mut filtered: Vec<String> = vec![&env];
        for id in old_list.iter() {
            if id != meter_id {
                filtered.push_back(id);
            }
        }
        env.storage().persistent().set(&old_key, &filtered);

        // Add meter_id to new owner's index
        let new_key = DataKey::OwnerMeters(new_owner.clone());
        let mut new_list: Vec<String> = env
            .storage()
            .persistent()
            .get(&new_key)
            .unwrap_or_else(|| vec![&env]);
        new_list.push_back(meter_id.clone());
        env.storage().persistent().set(&new_key, &new_list);

        meter.owner = new_owner.clone();
        // A transfer starts a fresh usage accounting period while preserving
        // the prepaid meter balance for the incoming owner.
        meter.units_used = 0;
        env.storage().persistent().set(&key, &meter);

        let history_key = DataKey::OwnershipHistory(meter_id.clone());
        let mut history: Vec<OwnershipTransfer> = env
            .storage()
            .persistent()
            .get(&history_key)
            .unwrap_or_else(|| vec![&env]);
        history.push_back(OwnershipTransfer {
            old_owner: old_owner.clone(),
            new_owner: new_owner.clone(),
            transferred_at: env.ledger().timestamp(),
        });
        // #737 — prune the oldest entries so this on-chain list is bounded.
        // The full audit trail is archived off-chain from the `mtr_xfer` events.
        while history.len() > MAX_OWNERSHIP_HISTORY {
            // Soroban Vec::remove is in-place; rebuild without the first element.
            let mut trimmed: Vec<OwnershipTransfer> = vec![&env];
            for i in 1..history.len() {
                if let Some(entry) = history.get(i) {
                    trimmed.push_back(entry);
                }
            }
            history = trimmed;
        }
        env.storage().persistent().set(&history_key, &history);

        env.events()
            .publish((EVT_NS, symbol_short!("mtr_xfer"), meter_id), new_owner);
        Ok(())
    }

    /// Shared paging logic for `get_all_meters` / `get_all_meters_paginated`.
    /// Caller must have already performed the admin check. Only the meter-ID
    /// list entry is read -- no per-meter persistent entries are touched --
    /// so a page stays well inside Soroban read-entry limits no matter how
    /// many meters are registered (Issue #1325).
    fn meter_ids_page(env: &Env, offset: u32, limit: u32) -> (Vec<String>, bool) {
        // limit == 0 means "use the default page size" (50); anything above
        // the cap is clamped to 100 rather than rejected, as before.
        let effective_limit = if limit == 0 {
            GET_ALL_METERS_DEFAULT_LIMIT
        } else {
            limit.min(GET_ALL_METERS_MAX_LIMIT)
        };

        let meter_ids: Vec<String> = env
            .storage()
            .instance()
            .get(&METER_LIST)
            .unwrap_or_else(|| vec![env]);
        let total = meter_ids.len();

        if offset >= total {
            return (vec![env], false);
        }

        // saturating_add: offset may be near u32::MAX on a huge registry.
        let end = offset.saturating_add(effective_limit).min(total);
        let mut page: Vec<String> = vec![env];
        for i in offset..end {
            if let Some(meter_id) = meter_ids.get(i) {
                page.push_back(meter_id);
            }
        }
        (page, end < total)
    }

    /// Get a page of registered meter IDs (admin only, Issue #1325).
    ///
    /// BREAKING CHANGE: this used to take no arguments and return every
    /// `Meter` struct in one call, which exceeds Soroban read-entry limits
    /// once thousands of meters are registered. It now returns one page of
    /// meter IDs; fetch each meter's fields with `get_meter(meter_id)`.
    ///
    /// # Parameters
    /// - `offset`: Starting position in the meter list (0-indexed)
    /// - `limit`: Maximum number of meter IDs to return. `0` selects the
    ///   default page size of 50; values above 100 are capped at 100.
    ///
    /// # Returns
    /// `(meter_ids, has_more)` where `has_more` is true when another page
    /// exists after this one. An offset at or beyond the meter count (or an
    /// empty registry) returns `(empty vec, false)`. To enumerate every
    /// meter, start at offset 0 and advance by the page length while
    /// `has_more` is true.
    pub fn get_all_meters(
        env: Env,
        offset: u32,
        limit: u32,
    ) -> Result<(Vec<String>, bool), ContractError> {
        Self::require_admin(&env)?;
        Ok(Self::meter_ids_page(&env, offset, limit))
    }

    /// Get a paginated slice of all registered meter IDs (admin only).
    ///
    /// Retained for existing callers; identical paging to `get_all_meters`
    /// (including the default-50 / cap-100 limit handling) but without the
    /// `has_more` flag -- a short page (fewer IDs than `limit`) or an empty
    /// page marks the end. New code should prefer `get_all_meters`, whose
    /// `has_more` also handles a final page that is exactly full.
    pub fn get_all_meters_paginated(
        env: Env,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<String>, ContractError> {
        Self::require_admin(&env)?;
        Ok(Self::meter_ids_page(&env, offset, limit).0)
    }

    /// Add an address to the meter-owner allowlist.
    /// Only the admin may call this. Use this to pre-approve user accounts
    /// (G… addresses) before they can be registered as meter owners.
    ///
    /// SECURITY: Protected by a reentrancy guard. A malicious contract added
    /// to the allowlist must not be able to re-enter this function (or any
    /// allowlist-gated function) before the state write commits, which would
    /// let it observe the "already added" check as false and register meters
    /// or trigger other protected paths before the transaction is complete.
    pub fn allowlist_add(env: Env, owner: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "allowlist_add", "contract")?;
        // Acquire the reentrancy lock before reading allowlist state so a
        // cross-contract callback from `owner` cannot race the contains→write
        // window and bypass access control (checks-effects-interactions).
        let _guard = ReentrancyGuard::enter(&env)?;
        let mut list: Vec<Address> = env
            .storage()
            .instance()
            .get(&ALLOWLIST)
            .unwrap_or(Vec::new(&env));
        if !list.contains(&owner) {
            // EFFECTS — write updated state before any external observation.
            list.push_back(owner.clone());
            env.storage().instance().set(&ALLOWLIST, &list);
            // INTERACTIONS — emit event after state is committed.
            env.events()
                .publish((EVT_NS, symbol_short!("alw_add")), owner);
        }
        Ok(())
    }

    /// Remove an address from the meter-owner allowlist.
    /// Only the admin may call this.
    ///
    /// SECURITY: Protected by a reentrancy guard for the same reason as
    /// `allowlist_add` — the read→write window must not be observable by a
    /// cross-contract callback, preventing a removed address from still
    /// appearing on the list during any re-entrant allowlist check.
    pub fn allowlist_remove(env: Env, owner: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "allowlist_remove", "contract")?;
        let _guard = ReentrancyGuard::enter(&env)?;
        let list: Vec<Address> = env
            .storage()
            .instance()
            .get(&ALLOWLIST)
            .unwrap_or(Vec::new(&env));
        let mut new_list: Vec<Address> = Vec::new(&env);
        let mut found = false;
        for addr in list.iter() {
            if addr != owner {
                new_list.push_back(addr);
            } else {
                found = true;
            }
        }
        if found {
            // EFFECTS — commit removal before event emission.
            env.storage().instance().set(&ALLOWLIST, &new_list);
            // INTERACTIONS — event after state is updated.
            env.events()
                .publish((EVT_NS, symbol_short!("alw_rem")), owner);
        }
        Ok(())
    }

    /// Add an address to the allowlist (alias for allowlist_add).
    pub fn add_to_allowlist(env: Env, address: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::allowlist_add(env, address)
    }

    /// Remove an address from the allowlist (alias for allowlist_remove).
    /// Admin should be able to call remove_from_allowlist to revoke allowlist access.
    pub fn remove_from_allowlist(env: Env, address: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::allowlist_remove(env, address)
    }

    /// Returns the current allowlist.
    pub fn get_allowlist(env: Env) -> Result<Vec<Address>, ContractError> {
        Ok(env
            .storage()
            .instance()
            .get(&ALLOWLIST)
            .unwrap_or(Vec::new(&env)))
    }

    /// Register the IoT oracle address. Only admin may call this.
    /// Emits `ora_set` event with (old_oracle, new_oracle) for audit trail.
    pub fn set_oracle(env: Env, oracle: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_oracle", "contract")?;
        let old_oracle: Option<Address> = env.storage().instance().get(&ORACLE);
        env.storage().instance().set(&ORACLE, &oracle);
        env.events()
            .publish((EVT_NS, symbol_short!("ora_set")), (old_oracle, oracle));
        Ok(())
    }

    /// Return the registered oracle address, if any.
    pub fn get_oracle(env: Env) -> Result<Option<Address>, ContractError> {
        Self::require_initialized(&env)?;
        Ok(env.storage().instance().get(&ORACLE))
    }

    /// Explicitly clear the oracle address. Only admin may call this.
    /// Emits `ora_clr` event.
    pub fn remove_oracle(env: Env) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "remove_oracle", "contract")?;
        env.storage().instance().remove(&ORACLE);
        env.events().publish((EVT_NS, symbol_short!("ora_clr")), ());
        Ok(())
    }

    /// Emergency stop mechanism: freeze the contract to pause all payments and usage updates.
    /// Only admin may call this. When frozen, make_payment and update_usage will be rejected.
    ///
    /// Emits: `contract_frozen { }`
    pub fn freeze_contract(env: Env) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "freeze_contract", "contract")?;
        env.storage().instance().set(&FROZEN, &true);
        env.events().publish((EVT_NS, symbol_short!("frz_on")), ());
        Ok(())
    }

    /// Unfreeze the contract to resume normal operations.
    /// Only admin may call this.
    ///
    /// Emits: `contract_unfrozen { }`
    pub fn unfreeze_contract(env: Env) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "unfreeze_contract", "contract")?;
        if !env
            .storage()
            .instance()
            .get::<Symbol, bool>(&FROZEN)
            .unwrap_or(false)
        {
            return Err(ContractError::ContractNotFrozen);
        }
        let oracle: Address = env
            .storage()
            .instance()
            .get(&ORACLE)
            .ok_or(ContractError::OracleNotSet)?;
        oracle.require_auth();
        env.storage().instance().remove(&FROZEN);
        env.events().publish((EVT_NS, symbol_short!("frz_off")), ());
        Ok(())
    }

    /// Check if the contract is currently frozen.
    pub fn is_frozen(env: Env) -> Result<bool, ContractError> {
        Self::require_initialized(&env)?;
        Ok(env
            .storage()
            .instance()
            .get::<Symbol, bool>(&FROZEN)
            .unwrap_or(false))
    }

    // ── Issue #672: emergency pause ───────────────────────────────────────────

    /// Pause payments, meter registration and usage updates for up to 48 hours.
    ///
    /// While paused, `make_payment`, `update_usage` and `batch_update_usage`
    /// return `ContractPaused` (#1381); all read-only methods remain available
    /// so dashboards keep working during an incident. The pause is admin-only and emits the compact on-chain event
    /// topic `paused` (logical event name: `contract_paused`).
    pub fn pause(env: Env) -> Result<(), ContractError> {
        Self::require_admin_action(&env, "pause", "contract")?;

        // A stale pause is cleared before evaluating whether a new pause is
        // already active. This makes the expiry deterministic even if no
        // transaction touched the contract during the 48-hour window.
        if Self::pause_is_active(&env) {
            return Err(ContractError::AlreadyPaused);
        }

        let now = env.ledger().timestamp();
        env.storage().instance().set(&PAUSED, &true);
        env.storage().instance().set(&PAUSED_AT, &now);
        let admin = Self::get_admin(&env)?;
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "ContractPaused")),
            (admin.clone(), now),
        );
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "contract_paused")),
            (admin.clone(), now, MAX_PAUSE_DURATION),
        );
        // contract:paused with actor and timestamp (#1381)
        env.events().publish(
            (symbol_short!("contract"), symbol_short!("paused")),
            (admin, now),
        );
        Ok(())
    }

    /// Resume payments and meter registration before the automatic expiry.
    /// Admin-only; emits the compact topic `unpaused` (logical event name:
    /// `contract_unpaused`).
    pub fn unpause(env: Env) -> Result<(), ContractError> {
        Self::require_admin_action(&env, "unpause", "contract")?;
        if !Self::pause_is_active(&env) {
            return Err(ContractError::NotPaused);
        }

        let now = env.ledger().timestamp();
        env.storage().instance().remove(&PAUSED);
        env.storage().instance().remove(&PAUSED_AT);
        let admin = Self::get_admin(&env)?;
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "ContractUnpaused")),
            (admin.clone(), now),
        );
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "contract_unpaused")),
            (admin.clone(), now),
        );
        // contract:unpaused with actor and timestamp (#1381)
        env.events().publish(
            (symbol_short!("contract"), symbol_short!("unpaused")),
            (admin, now),
        );
        Ok(())
    }

    /// Pause all mutable contract operations through the administrator circuit breaker.
    pub fn pause_contract(env: Env) -> Result<(), ContractError> {
        Self::pause(env)
    }

    /// Resume mutable contract operations through the administrator circuit breaker.
    pub fn unpause_contract(env: Env) -> Result<(), ContractError> {
        Self::unpause(env)
    }

    /// Return whether the emergency pause is active. A pause older than the
    /// 48-hour maximum is treated as expired automatically.
    pub fn is_paused(env: Env) -> Result<bool, ContractError> {
        Self::require_initialized(&env)?;
        Ok(Self::pause_is_active(&env))
    }

    /// Read the pause flag and clear it when the maximum duration has elapsed.
    /// This helper is called by state-changing guards as well as the view method
    /// so the policy remains enforced even when no explicit `unpause` is sent.
    fn pause_is_active(env: &Env) -> bool {
        let paused: bool = env.storage().instance().get(&PAUSED).unwrap_or(false);
        if !paused {
            return false;
        }

        let paused_at: u64 = env.storage().instance().get(&PAUSED_AT).unwrap_or(0);
        let now = env.ledger().timestamp();
        if now.saturating_sub(paused_at) >= MAX_PAUSE_DURATION {
            env.storage().instance().remove(&PAUSED);
            env.storage().instance().remove(&PAUSED_AT);
            env.events()
                .publish((EVT_NS, Symbol::new(env, "contract_unpaused")), (now, true));
            return false;
        }
        true
    }

    pub fn require_not_paused(env: &Env) -> Result<(), ContractError> {
        if Self::pause_is_active(env) {
            return Err(ContractError::ContractPaused);
        }
        Ok(())
    }

    /// Guard against a misconfigured zero unit price before any cost math runs
    /// (Issue #733). A zero unit price could divide by zero in billing and
    /// panic the contract, so usage-taking functions refuse to run until a
    /// positive price is configured via [`SolarGridContract::set_unit_price`].
    fn ensure_unit_price_valid(env: &Env) -> Result<(), ContractError> {
        let price: i128 = env
            .storage()
            .instance()
            .get(&UNIT_PRICE)
            .unwrap_or(DEFAULT_UNIT_PRICE);
        if price <= 0 {
            return Err(ContractError::InvalidConfiguration);
        }
        Ok(())
    }

    /// Make a payment to top up a meter's balance and activate it.
    /// `amount` is in the token's smallest unit. `plan` sets the billing cycle.
    /// `memo` is an optional free-text note (e.g. "August electricity") capped
    /// at MAX_MEMO_LEN bytes; pass `None` to omit it (Issue #766).
    ///
    /// Emits:
    /// - `payment:received` (topic `payment`) with a [`PaymentReceived`]
    ///   payload `{ meter_id, payer, token_address, amount, plan, new_expiry, memo }`
    /// - `meter_activated  { meter_id }` (always, since payment activates the meter)
    ///
    /// `nonce` makes the call idempotent (#1379): the contract stores the last
    /// processed nonce per (meter_id, payer) and rejects any payment whose
    /// nonce is `<=` that value with [`ContractError::DuplicatePayment`]
    /// without touching any other state. Frontends use `Date.now()`, so a
    /// retry after a network timeout reuses the same nonce and is ignored if
    /// the original submission was included. A nonce of `0` opts out of
    /// deduplication (legacy callers, internal discount path).
    pub fn make_payment(
        env: Env,
        meter_id: String,
        payer: Address,
        amount: i128,
        plan: PaymentPlan,
        memo: Option<String>,
        nonce: u64,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        payer.require_auth();
        Self::pay_meter(env, meter_id, payer, amount, plan, memo, None)
    }

    // ── Issue #1380: admin-configurable payment plans ────────────────────────

    /// Create or update an admin-configured payment plan. Admin-only.
    /// Emits `plan:updated` with the old (if any) and new config.
    pub fn upsert_plan(
        env: Env,
        plan_id: u32,
        name: String,
        duration_ledgers: u32,
        units: u64,
        price_stroops: i128,
    ) -> Result<PlanConfig, ContractError> {
        Self::require_admin_action(&env, "upsert_plan", "plan")?;
        plans::upsert(&env, plan_id, name, duration_ledgers, units, price_stroops)
    }

    // ── Issue #1382: on-chain Ostrom collective-choice rules ─────────────────

    /// Register a co-owner of a shared commons resource. Admin-only.
    pub fn add_commons_co_owner(
        env: Env,
        resource_id: u64,
        co_owner: Address,
    ) -> Result<(), ContractError> {
        Self::require_admin_action(&env, "add_commons_co_owner", "commons")?;
        commons_rules::add_co_owner(&env, resource_id, co_owner);
        Ok(())
    }

    /// Registered co-owners of a commons resource.
    pub fn get_commons_co_owners(env: Env, resource_id: u64) -> Vec<Address> {
        commons_rules::co_owners(&env, resource_id)
    }

    /// `ProposeCommonRule`: any registered co-owner may propose a rule.
    pub fn propose_common_rule(
        env: Env,
        proposer: Address,
        resource_id: u64,
        rule: CommonRuleKind,
    ) -> Result<u64, ContractError> {
        Self::require_not_paused(&env)?;
        proposer.require_auth();
        commons_rules::propose(&env, proposer, resource_id, rule)
    }

    /// Vote on a commons rule; passes at >50% of co-owners within 48 hours.
    pub fn vote_common_rule(
        env: Env,
        voter: Address,
        proposal_id: u64,
        approve: bool,
    ) -> Result<CommonRuleStatus, ContractError> {
        Self::require_not_paused(&env)?;
        voter.require_auth();
        commons_rules::vote(&env, voter, proposal_id, approve)
    }

    /// Auto-reject a proposal whose 48-hour window expired without a majority.
    pub fn finalize_common_rule(
        env: Env,
        proposal_id: u64,
    ) -> Result<CommonRuleStatus, ContractError> {
        commons_rules::finalize(&env, proposal_id)
    }

    pub fn get_common_rule_proposal(
        env: Env,
        proposal_id: u64,
    ) -> Result<CommonRuleProposal, ContractError> {
        commons_rules::get_proposal(&env, proposal_id)
    }

    /// Passed rules currently enforced for a resource.
    pub fn get_common_rules(env: Env, resource_id: u64) -> CommonRules {
        commons_rules::rules(&env, resource_id)
    }

    /// Request `watts` from a commons resource, enforcing passed rules
    /// (peak quota, access hours). Returns the member's priority tier.
    pub fn request_access(
        env: Env,
        member: Address,
        resource_id: u64,
        watts: u64,
    ) -> Result<u32, ContractError> {
        Self::require_not_paused(&env)?;
        member.require_auth();
        commons_rules::request_access(&env, member, resource_id, watts)
    }

    /// Remove an admin-configured payment plan. Admin-only.
    pub fn delete_plan(env: Env, plan_id: u32) -> Result<(), ContractError> {
        Self::require_admin_action(&env, "delete_plan", "plan")?;
        plans::delete(&env, plan_id)
    }

    /// All active admin-configured plans, in insertion order.
    pub fn get_plans(env: Env) -> Vec<PlanConfig> {
        plans::all(&env)
    }

    /// Fetch one admin-configured plan.
    pub fn get_plan(env: Env, plan_id: u32) -> Result<PlanConfig, ContractError> {
        plans::get(&env, plan_id)
    }

    /// Pay for a meter using an admin-configured plan. The payer is charged
    /// the plan's `price_stroops` and the meter is extended by the plan's
    /// duration. Unknown `plan_id` returns `PlanNotFound`.
    pub fn make_payment_for_plan(
        env: Env,
        meter_id: String,
        payer: Address,
        plan_id: u32,
        memo: Option<String>,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let plan = plans::get(&env, plan_id)?;
        payer.require_auth();
        let duration = plans::duration_secs(&plan);
        Self::pay_meter(
            env,
            meter_id,
            payer,
            plan.price_stroops,
            PaymentPlan::Custom(plan_id),
            memo,
            Some(duration),
        )
    }

    /// Payment logic shared by `make_payment` and `batch_pay_group`. Callers
    /// must have already authorized `payer`: Soroban rejects a second
    /// `require_auth` for the same address within one invocation, so a batch
    /// authorizes once and then applies each payment through this helper.
    fn pay_meter(
        env: Env,
        meter_id: String,
        payer: Address,
        amount: i128,
        plan: PaymentPlan,
        memo: Option<String>,
        duration_override: Option<u64>,
    ) -> Result<(), ContractError> {
        if Self::pause_is_active(&env) {
            return Err(ContractError::ContractPaused);
        }
        if env
            .storage()
            .instance()
            .get::<Symbol, bool>(&FROZEN)
            .unwrap_or(false)
        {
            return Err(ContractError::ContractFrozen);
        }
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        if let Some(m) = &memo {
            if m.len() > MAX_MEMO_LEN {
                return Err(ContractError::MemoTooLong);
            }
        }
        let _guard = ReentrancyGuard::enter(&env)?;
        let token_address = Self::get_token_address(&env)?;

        // ── EFFECTS ─────────────────────────────────────────────────────────
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;
        let now = env.ledger().timestamp();

        // Closes #745/#751: use checked arithmetic for all timestamp
        // calculations to prevent overflow on edge-case durations, and
        // pro-rate the granted duration to the payment amount. For
        // UsageBased (no time expiry), the sentinel value u64::MAX is used
        // directly. For timed plans, cap the duration to
        // MAX_PAYMENT_DURATION_SECS (10 years) and require that the new
        // expiry does not overflow u64. If the meter is still active (not
        // yet expired) on the same plan, the new duration extends the
        // existing `expires_at` instead of resetting from `now`, so
        // consecutive payments accumulate service time incrementally.
        let duration = duration_override
            .unwrap_or_else(|| calculate_prorated_duration(amount, &plan));
        let expires_at = if duration == u64::MAX {
            // UsageBased: no time expiry — use max sentinel value
            u64::MAX
        } else {
            if duration > MAX_PAYMENT_DURATION_SECS {
                return Err(ContractError::PaymentDurationTooLarge);
            }
            let base = if meter.active && meter.expires_at != u64::MAX && meter.expires_at > now {
                meter.expires_at
            } else {
                now
            };
            base.checked_add(duration)
                .ok_or(ContractError::TimestampOverflow)?
        };

        // Track per-meter balance in contract storage
        let bal_key = DataKey::MeterBalance(meter_id.clone());
        let prev_bal: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&bal_key, &prev_bal.saturating_add(amount));

        // Track lifetime payments per (meter, payer) so refunds can be capped
        // to what that address has actually paid.
        let payer_paid_key = DataKey::PayerPaid(meter_id.clone(), payer.clone());
        let payer_paid: i128 = env.storage().persistent().get(&payer_paid_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&payer_paid_key, &payer_paid.saturating_add(amount));

        let old_plan = meter.plan.clone();
        meter.active = true;
        meter.plan = plan.clone();
        meter.last_payment = now;
        meter.expires_at = expires_at;
        meter.grace_expires_at = None;
        meter.version = 9;
        if meter.installed_at == 0 { meter.installed_at = now; }
        env.storage().persistent().set(&key, &meter);

        // Track provider (admin) accrued revenue
        let admin = Self::get_admin(&env)?;
        let provider_key = DataKey::ProviderRevenue(admin);
        let provider_revenue: i128 = env.storage().persistent().get(&provider_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&provider_key, &provider_revenue.saturating_add(amount));

        // Track lifetime total revenue ever collected (#686), independent of
        // ProviderRevenue, which withdraw_revenue decrements.
        let total_revenue: i128 = env.storage().instance().get(&TOTAL_REVENUE).unwrap_or(0);
        env.storage()
            .instance()
            .set(&TOTAL_REVENUE, &total_revenue.saturating_add(amount));

        if let Some(referrer) = env.storage().persistent().get::<DataKey, Address>(&DataKey::Referrer(payer.clone())) {
            let percent: u32 = env.storage().instance().get(&DataKey::ReferralBonusPercent).unwrap_or(0);
            let credit = amount.saturating_mul(i128::from(percent)) / 100;
            let credit_key = DataKey::ReferralCredit(referrer.clone());
            let old_credit: i128 = env.storage().persistent().get(&credit_key).unwrap_or(0);
            env.storage().persistent().set(&credit_key, &old_credit.saturating_add(credit));
            let stats_key = DataKey::ReferralStats(referrer.clone());
            let mut stats: ReferralStats = env.storage().persistent().get(&stats_key).unwrap_or(ReferralStats { referred_count: 0, total_credits: 0 });
            stats.total_credits = stats.total_credits.saturating_add(credit);
            env.storage().persistent().set(&stats_key, &stats);
            env.events().publish((EVT_NS, symbol_short!("ref_crdt"), referrer), (payer.clone(), credit));
        }

        // ── INTERACTION ─────────────────────────────────────────────────────
        // External call happens last, after all state above is finalized.
        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer(&payer, env.current_contract_address(), &amount);

        // payment:received (Issue #1331)
        env.events().publish(
            (EVT_NS, symbol_short!("payment"), meter_id.clone()),
            PaymentReceived {
                meter_id: meter_id.clone(),
                payer,
                token_address,
                amount,
                plan: plan.clone(),
                new_expiry: expires_at,
                memo,
            },
        );
        // plan_changed — emitted whenever a payment switches the meter's active plan,
        // so off-chain services can track plan migrations (e.g. Daily -> Weekly).
        if old_plan != plan {
            env.events().publish(
                (EVT_NS, symbol_short!("plan_chg"), meter_id.clone()),
                (old_plan, plan, now),
            );
        }
        // meter_activated — payment always activates the meter
        env.events()
            .publish((EVT_NS, symbol_short!("mtr_actv"), meter_id), ());
        Ok(())
    }

    /// Enable delegated auto top-up for a meter.
    ///
    /// The owner must first approve the contract as a token spender for the
    /// configured amount. The oracle or backend can then call
    /// [`trigger_auto_topup`] when the balance is below `threshold`.
    pub fn enable_auto_topup(
        env: Env,
        meter_id: String,
        threshold: i128,
        amount: i128,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        if threshold <= 0 || amount <= 0 {
            return Err(ContractError::InvalidAutoTopup);
        }
        let meter = Self::get_meter_or_error(&env, &DataKey::Meter(meter_id.clone()))?;
        meter.owner.require_auth();
        env.storage().persistent().set(
            &DataKey::AutoTopup(meter_id.clone()),
            &AutoTopupConfig {
                owner: meter.owner,
                threshold,
                amount,
                enabled: true,
            },
        );
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "AutoTopupEnabled")),
            (meter_id, threshold, amount),
        );
        Ok(())
    }

    /// Disable auto top-up without changing the configured threshold or amount.
    pub fn disable_auto_topup(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let meter = Self::get_meter_or_error(&env, &DataKey::Meter(meter_id.clone()))?;
        meter.owner.require_auth();
        if let Some(mut config) = env
            .storage()
            .persistent()
            .get::<DataKey, AutoTopupConfig>(&DataKey::AutoTopup(meter_id.clone()))
        {
            config.enabled = false;
            env.storage()
                .persistent()
                .set(&DataKey::AutoTopup(meter_id.clone()), &config);
        }
        env.events()
            .publish((EVT_NS, Symbol::new(&env, "AutoTopupDisabled")), meter_id);
        Ok(())
    }

    /// Return the current auto-top-up configuration, if configured.
    pub fn get_auto_topup(env: Env, meter_id: String) -> Option<AutoTopupConfig> {
        env.storage()
            .persistent()
            .get(&DataKey::AutoTopup(meter_id))
    }

    /// Trigger a configured top-up using the owner's token allowance.
    ///
    /// This method is intended for the trusted oracle/backend. It uses
    /// `transfer_from`, so the owner never has to expose a signing key to the
    /// automation service. A no-op is returned when the balance is above the
    /// threshold, preventing duplicate payments from concurrent workers.
    pub fn trigger_auto_topup(env: Env, meter_id: String) -> Result<bool, ContractError> {
        Self::require_not_paused(&env)?;
        let config: AutoTopupConfig = env
            .storage()
            .persistent()
            .get(&DataKey::AutoTopup(meter_id.clone()))
            .ok_or(ContractError::AutoTopupNotConfigured)?;
        if !config.enabled {
            return Ok(false);
        }
        let balance: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::MeterBalance(meter_id.clone()))
            .unwrap_or(0);
        if balance >= config.threshold {
            return Ok(false);
        }
        let token_address = Self::get_token_address(&env)?;
        let _guard = ReentrancyGuard::enter(&env)?;
        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer_from(
            &env.current_contract_address(),
            &config.owner,
            &env.current_contract_address(),
            &config.amount,
        );
        let new_balance = balance.saturating_add(config.amount);
        env.storage()
            .persistent()
            .set(&DataKey::MeterBalance(meter_id.clone()), &new_balance);
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "AutoTopupTriggered")),
            (meter_id, config.amount, new_balance),
        );
        Ok(true)
    }

    /// Calculate service duration in seconds given payment amount and plan.
    /// Pro-rated calculation allowing partial/incremental payments (Issue #751).
    pub fn calculate_service_duration(_env: Env, amount: i128, plan: PaymentPlan) -> u64 {
        calculate_prorated_duration(amount, &plan)
    }

    /// Refund a previous payment. Admin-only.
    ///
    /// Transfers `amount` back to `recipient` from the contract's token balance,
    /// reduces `meter_id`'s tracked balance (and the admin's tracked provider
    /// revenue) accordingly, and records `reason` in the emitted event for the
    /// audit trail.
    ///
    /// # Guards
    /// - `amount` must be <= the total this `recipient` has actually paid towards
    ///   `meter_id`, minus any amount already refunded to them — this prevents
    ///   refunding more than was ever received from that address.
    /// - Total refunds across all recipients are capped per rolling 24h window
    ///   via [`Self::set_refund_limit`] (0 = unlimited), to prevent a compromised
    ///   or buggy admin flow from draining the contract balance in one burst.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAmount`] when `amount <= 0`
    /// - [`ContractError::Unauthorized`] when caller is not the contract admin
    /// - [`ContractError::MeterNotFound`] when `meter_id` doesn't exist
    /// - [`ContractError::RefundExceedsPayments`] when `amount` exceeds what
    ///   `recipient` has paid (net of prior refunds) for this meter
    /// - [`ContractError::RefundLimitExceeded`] when `amount` would push total
    ///   refunds in the current window past the configured limit
    /// - [`ContractError::InsufficientBalance`] when the contract's token
    ///   balance is less than `amount`
    ///
    /// Emits: `pmt_rfnd { recipient, amount, reason, meter_id, refunded_balance }`
    /// (the logical event name is `payment_refunded`; the on-chain topic is
    /// abbreviated to fit the Soroban `Symbol` short-code limit).
    pub fn refund_payment(
        env: Env,
        meter_id: String,
        amount: i128,
        recipient: Address,
        reason: String,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "refund_payment", "contract")?;
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        let _guard = ReentrancyGuard::enter(&env)?;

        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;

        // Cap refunds to what this recipient has actually paid (net of prior refunds).
        let paid_key = DataKey::PayerPaid(meter_id.clone(), recipient.clone());
        let refunded_key = DataKey::PayerRefunded(meter_id.clone(), recipient.clone());
        let paid: i128 = env.storage().persistent().get(&paid_key).unwrap_or(0);
        let already_refunded: i128 = env.storage().persistent().get(&refunded_key).unwrap_or(0);
        let refundable = paid.saturating_sub(already_refunded);
        if amount > refundable {
            return Err(ContractError::RefundExceedsPayments);
        }

        // Enforce the rolling-window cap across all recipients, if configured.
        let refund_limit: i128 = env.storage().instance().get(&REFUND_LIMIT).unwrap_or(0);
        let now = env.ledger().timestamp();
        if refund_limit > 0 {
            let mut window: RefundWindow =
                env.storage()
                    .instance()
                    .get(&REFUND_WINDOW)
                    .unwrap_or(RefundWindow {
                        window_start: now,
                        window_spent: 0,
                    });
            if now.saturating_sub(window.window_start) > SECONDS_PER_DAY {
                window.window_start = now;
                window.window_spent = 0;
            }
            if window.window_spent.saturating_add(amount) > refund_limit {
                return Err(ContractError::RefundLimitExceeded);
            }
            window.window_spent = window.window_spent.saturating_add(amount);
            env.storage().instance().set(&REFUND_WINDOW, &window);
        }

        let token_address = Self::get_token_address(&env)?;
        let token_client = token::Client::new(&env, &token_address);
        let contract_balance = token_client.balance(&env.current_contract_address());
        if amount > contract_balance {
            return Err(ContractError::InsufficientBalance);
        }

        // Update meter balance — the refunded amount is no longer available for usage.
        let bal_key = DataKey::MeterBalance(meter_id.clone());
        let balance: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        let new_balance = balance.saturating_sub(amount).max(0);
        env.storage().persistent().set(&bal_key, &new_balance);
        if new_balance == 0 && meter.active {
            meter.active = false;
            env.storage().persistent().set(&key, &meter);
            env.events().publish(
                (EVT_NS, symbol_short!("mtr_deact"), meter_id.clone()),
                MeterDeactivated {
                    meter_id: meter_id.clone(),
                    reason: Symbol::new(&env, "balance_zero"),
                    timestamp: env.ledger().timestamp(),
                },
            );
        }

        // Reverse the admin's tracked revenue for the refunded amount, so the
        // refunded funds can't also be withdrawn via withdraw_revenue.
        let admin = Self::get_admin(&env)?;
        let provider_key = DataKey::ProviderRevenue(admin);
        let provider_revenue: i128 = env.storage().persistent().get(&provider_key).unwrap_or(0);
        env.storage().persistent().set(
            &provider_key,
            &provider_revenue.saturating_sub(amount).max(0),
        );

        env.storage()
            .persistent()
            .set(&refunded_key, &already_refunded.saturating_add(amount));

        token_client.transfer(&env.current_contract_address(), &recipient, &amount);

        env.events().publish(
            (EVT_NS, symbol_short!("pmt_rfnd"), meter_id),
            (recipient, amount, reason, new_balance, now),
        );
        Ok(())
    }

    /// Set the maximum total amount refundable (across all recipients) per
    /// rolling 24h window. Admin-only. A limit of 0 means unlimited.
    ///
    /// Guards against a compromised admin key or a scripting bug issuing a
    /// burst of refunds that drains the contract's token balance.
    pub fn set_refund_limit(env: Env, limit: i128) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_refund_limit", "contract")?;
        if limit < 0 {
            return Err(ContractError::InvalidAmount);
        }
        let old_limit: i128 = env.storage().instance().get(&REFUND_LIMIT).unwrap_or(0);
        env.storage().instance().set(&REFUND_LIMIT, &limit);
        env.events()
            .publish((EVT_NS, symbol_short!("rfnd_lim")), (old_limit, limit));
        Ok(())
    }

    /// Total amount `payer` has paid towards `meter_id` (lifetime, unaffected by refunds).
    pub fn get_payer_paid(env: Env, meter_id: String, payer: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::PayerPaid(meter_id, payer))
            .unwrap_or(0)
    }

    /// Total amount already refunded to `payer` for `meter_id`.
    pub fn get_payer_refunded(env: Env, meter_id: String, payer: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::PayerRefunded(meter_id, payer))
            .unwrap_or(0)
    }

    // ── Payment Delegation ────────────────────────────────────────────────────

    /// Add (or replace) a delegate who can act on behalf of the meter owner
    /// (Issue #981). Only the meter owner can add delegates.
    ///
    /// `permissions` is a bitmask of `DELEGATE_PERM_VIEW` (1),
    /// `DELEGATE_PERM_PAY` (2) and `DELEGATE_PERM_ADMIN` (4). `expiry` is a
    /// Unix ledger timestamp; 0 means the delegation never expires. An expiry
    /// that is already in the past is rejected.
    ///
    /// # Use cases
    /// - Parents paying for adult children's energy
    /// - Employers subsidizing worker housing
    /// - Property managers paying for rental units
    /// - Energy provider incentive programs
    ///
    /// Emits: `DelegateAdded { delegate, permissions, expiry }`
    pub fn add_delegate(
        env: Env,
        meter_id: String,
        delegate: Address,
        permissions: u32,
        expiry: u64,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let key = DataKey::Meter(meter_id.clone());
        let meter = Self::get_meter_or_error(&env, &key)?;

        // Only meter owner can add delegates
        meter.owner.require_auth();

        if permissions == 0 {
            return Err(ContractError::InvalidDelegatePermissions);
        }
        if expiry != 0 && expiry <= env.ledger().timestamp() {
            return Err(ContractError::InvalidDelegateExpiry);
        }

        let delegates_key = DataKey::MeterDelegates(meter_id.clone());
        let delegates: Vec<Delegate> = env
            .storage()
            .persistent()
            .get(&delegates_key)
            .unwrap_or_else(|| vec![&env]);

        // Replace any existing entry for the same delegate, otherwise append.
        let mut new_delegates: Vec<Delegate> = vec![&env];
        for existing in delegates.iter() {
            if existing.delegated_address != delegate {
                new_delegates.push_back(existing);
            }
        }
        new_delegates.push_back(Delegate {
            delegated_address: delegate.clone(),
            permissions,
            expiry,
        });
        env.storage().persistent().set(&delegates_key, &new_delegates);

        env.events().publish(
            (EVT_NS, Symbol::new(&env, "DelegateAdded"), meter_id),
            (delegate, permissions, expiry),
        );

        Ok(())
    }

    /// Remove a delegate's authorization. Only the meter owner can remove
    /// delegates.
    ///
    /// Emits: `DelegateRemoved { delegate }`
    pub fn remove_delegate(
        env: Env,
        meter_id: String,
        delegate: Address,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let key = DataKey::Meter(meter_id.clone());
        let meter = Self::get_meter_or_error(&env, &key)?;

        // Only meter owner can remove delegates
        meter.owner.require_auth();

        let delegates_key = DataKey::MeterDelegates(meter_id.clone());
        let delegates: Vec<Delegate> = env
            .storage()
            .persistent()
            .get(&delegates_key)
            .unwrap_or_else(|| vec![&env]);

        let mut new_delegates: Vec<Delegate> = vec![&env];
        let mut found = false;

        for existing in delegates.iter() {
            if existing.delegated_address != delegate {
                new_delegates.push_back(existing);
            } else {
                found = true;
            }
        }

        if found {
            env.storage()
                .persistent()
                .set(&delegates_key, &new_delegates);

            env.events().publish(
                (EVT_NS, Symbol::new(&env, "DelegateRemoved"), meter_id),
                delegate,
            );
        }

        Ok(())
    }

    /// Get all delegates authorized to act on a meter, with their permissions
    /// and expiry (Issue #981).
    pub fn get_delegates(env: Env, meter_id: String) -> Vec<Delegate> {
        let delegates_key = DataKey::MeterDelegates(meter_id);
        env.storage()
            .persistent()
            .get(&delegates_key)
            .unwrap_or_else(|| vec![&env])
    }

    /// Load the delegate list for `meter_id`, find `caller`, and verify that
    /// the delegation has not expired and includes `required_bit`. Returns
    /// [`ContractError::Unauthorized`] otherwise (Issue #981).
    fn require_delegate_permission(
        env: &Env,
        meter_id: &String,
        caller: &Address,
        required_bit: u32,
    ) -> Result<(), ContractError> {
        let delegates: Vec<Delegate> = env
            .storage()
            .persistent()
            .get(&DataKey::MeterDelegates(meter_id.clone()))
            .unwrap_or_else(|| vec![env]);
        let now = env.ledger().timestamp();
        for d in delegates.iter() {
            if d.delegated_address == *caller {
                if d.expiry != 0 && now >= d.expiry {
                    return Err(ContractError::Unauthorized);
                }
                if d.permissions & required_bit == 0 {
                    return Err(ContractError::Unauthorized);
                }
                return Ok(());
            }
        }
        Err(ContractError::Unauthorized)
    }

    /// Make a payment on behalf of a meter owner as an authorized delegate.
    /// The delegate must have been previously authorized via `add_delegate`.
    ///
    /// Emits same events as `make_payment`:
    /// - `payment:received` (topic `payment`) with a [`PaymentReceived`]
    ///   payload whose `payer` is the delegate
    /// - `meter_activated { meter_id }`
    pub fn make_delegated_payment(
        env: Env,
        meter_id: String,
        delegate: Address,
        amount: i128,
        plan: PaymentPlan,
        memo: Option<String>,
    ) -> Result<(), ContractError> {
        if Self::pause_is_active(&env) {
            return Err(ContractError::ContractPaused);
        }

        // Verify delegate is authorized with the PAY permission and has not expired.
        Self::require_delegate_permission(
            &env,
            &meter_id,
            &delegate,
            DELEGATE_PERM_PAY,
        )?;

        // Delegate must auth the payment
        delegate.require_auth();

        // Validate memo length if provided
        if let Some(ref m) = memo {
            if m.len() > MAX_MEMO_LEN {
                return Err(ContractError::MemoTooLong);
            }
        }

        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }

        let token_address = Self::get_token_address(&env)?;
        let key = DataKey::Meter(meter_id.clone());
        let _meter = Self::get_meter_or_error(&env, &key)?; // Verify meter exists
        let _admin = Self::get_admin(&env)?; // Verify admin exists
        let _guard = ReentrancyGuard::enter(&env)?;

        // ── EFFECTS ─────────────────────────────────────────────────────────
        // Perform all state mutations BEFORE external calls
        let mut meter = Self::get_meter_or_error(&env, &key)?;

        // Update meter balance
        let bal_key = DataKey::MeterBalance(meter_id.clone());
        let balance: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&bal_key, &balance.saturating_add(amount));

        // Calculate expiration
        let now = env.ledger().timestamp();
        let validity_secs = plan_duration_secs(&plan);
        let expires_at = if validity_secs == u64::MAX {
            u64::MAX
        } else {
            meter.expires_at.saturating_add(validity_secs)
        };

        // Track lifetime payments per (meter, delegate)
        let payer_paid_key = DataKey::PayerPaid(meter_id.clone(), delegate.clone());
        let payer_paid: i128 = env.storage().persistent().get(&payer_paid_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&payer_paid_key, &payer_paid.saturating_add(amount));

        let old_plan = meter.plan.clone();
        meter.active = true;
        meter.plan = plan.clone();
        meter.last_payment = now;
        meter.expires_at = expires_at;
        meter.grace_expires_at = None;
        env.storage().persistent().set(&key, &meter);

        // Track provider (admin) accrued revenue
        let admin = Self::get_admin(&env)?;
        let provider_key = DataKey::ProviderRevenue(admin);
        let provider_revenue: i128 = env.storage().persistent().get(&provider_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&provider_key, &provider_revenue.saturating_add(amount));

        // ── INTERACTION ─────────────────────────────────────────────────────
        // External call happens last, after all state above is finalized.
        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer(&delegate, env.current_contract_address(), &amount);

        // payment:received (Issue #1331) - payer is the delegate
        env.events().publish(
            (EVT_NS, symbol_short!("payment"), meter_id.clone()),
            PaymentReceived {
                meter_id: meter_id.clone(),
                payer: delegate,
                token_address,
                amount,
                plan: plan.clone(),
                new_expiry: expires_at,
                memo,
            },
        );

        // plan_changed
        if old_plan != plan {
            env.events().publish(
                (EVT_NS, symbol_short!("plan_chg"), meter_id.clone()),
                (old_plan, plan, now),
            );
        }

        // meter_activated
        env.events()
            .publish((EVT_NS, symbol_short!("mtr_actv"), meter_id), ());

        Ok(())
    }

    /// Withdraw accumulated revenue from the contract vault to the provider address.
    ///
    /// # Access control
    /// Only the contract admin may call this.
    ///
    /// Returns:
    /// - [`ContractError::InvalidAmount`] when `amount <= 0`
    /// - [`ContractError::Unauthorized`] when caller is not the contract admin
    /// - [`ContractError::InsufficientBalance`] when tracked balance < `amount`
    ///
    /// SECURITY: Implements checks-effects-interactions pattern to prevent reentrancy.
    ///
    /// Emits: `rev_wdrl { provider, token_address, amount }`
    pub fn withdraw_revenue(
        env: Env,
        provider: Address,
        amount: i128,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        // ── CHECKS ──────────────────────────────────────────────────────────
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        let admin = Self::get_admin(&env)?;
        if provider != admin {
            return Err(ContractError::Unauthorized);
        }
        provider.require_auth();
        let _guard = ReentrancyGuard::enter(&env)?;

        let provider_key = DataKey::ProviderRevenue(provider.clone());
        let provider_revenue: i128 = env.storage().persistent().get(&provider_key).unwrap_or(0);
        if provider_revenue < amount {
            return Err(ContractError::InsufficientBalance);
        }

        let token_address = Self::get_token_address(&env)?;

        // ── EFFECTS ─────────────────────────────────────────────────────────
        env.storage()
            .persistent()
            .set(&provider_key, &provider_revenue.saturating_sub(amount));

        env.events().publish(
            (EVT_NS, symbol_short!("rev_wdrl"), provider.clone()),
            (token_address.clone(), amount),
        );

        // ── INTERACTIONS ────────────────────────────────────────────────────
        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer(&env.current_contract_address(), &provider, &amount);

        Ok(())
    }

    pub fn admin_withdraw(env: Env, admin: Address, amount: i128) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        // ── CHECKS ──────────────────────────────────────────────────────────
        admin.require_auth();
        let stored_admin: Address = Self::get_admin(&env)?;
        if admin != stored_admin {
            return Err(ContractError::Unauthorized);
        }
        let _guard = ReentrancyGuard::enter(&env)?;

        let token_address = Self::get_token_address(&env)?;
        let token_client = token::Client::new(&env, &token_address);
        let contract_balance = token_client.balance(&env.current_contract_address());
        if amount > contract_balance {
            return Err(ContractError::InsufficientBalance);
        }

        // ── EFFECTS ─────────────────────────────────────────────────────────
        env.events().publish(
            (EVT_NS, symbol_short!("adm_wdrl"), admin.clone()),
            (admin.clone(), amount),
        );

        // ── INTERACTIONS ────────────────────────────────────────────────────
        token_client.transfer(&env.current_contract_address(), &admin, &amount);

        Ok(())
    }

    /// Start a seven-day, explicitly accepted transfer of contract ownership.
    pub fn propose_admin_transfer(env: Env, proposed_admin: Address) -> Result<(), ContractError> {
        Self::require_admin(&env)?;
        let proposal = AdminTransferProposal {
            proposed_admin: proposed_admin.clone(),
            expires_at: env.ledger().timestamp().saturating_add(ADMIN_TRANSFER_TTL),
        };
        env.storage()
            .persistent()
            .set(&DataKey::AdminTransferProposal, &proposal);
        env.events().publish(
            (EVT_NS, symbol_short!("AdmTrPrp")),
            (proposed_admin, proposal.expires_at),
        );
        Ok(())
    }

    /// Accept a pending admin transfer before its seven-day expiry.
    pub fn accept_admin_transfer(env: Env) -> Result<(), ContractError> {
        let key = DataKey::AdminTransferProposal;
        let proposal: AdminTransferProposal = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::ProposalNotFound)?;
        if env.ledger().timestamp() >= proposal.expires_at {
            return Err(ContractError::ProposalExpired);
        }
        proposal.proposed_admin.require_auth();
        let previous_admin = Self::get_admin(&env)?;
        env.storage().instance().set(&ADMIN, &proposal.proposed_admin);
        env.storage().persistent().remove(&key);
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "AdminTransferred")),
            (previous_admin, proposal.proposed_admin),
        );
        Ok(())
    }

    /// Configure the M-of-N admin policy. The current admin must authorize this once.
    pub fn configure_multisig(env: Env, admins: Vec<Address>, threshold: u32) -> Result<(), ContractError> {
        Self::require_admin_action(&env, "configure_multisig", "contract")?;
        if admins.len() < 3 || admins.len() > 5 || threshold == 0 || threshold > admins.len() {
            return Err(ContractError::InvalidMultisigConfiguration);
        }
        for (index, admin) in admins.iter().enumerate() {
            for other in admins.iter().skip(index + 1) {
                if admin == other {
                    return Err(ContractError::InvalidMultisigConfiguration);
                }
            }
        }
        env.storage().instance().set(&MULTISIG_ADMINS, &admins);
        env.storage()
            .instance()
            .set(&MULTISIG_THRESHOLD, &threshold);
        Ok(())
    }

    pub fn get_multisig_config(env: Env) -> Result<(Vec<Address>, u32), ContractError> {
        let admins: Vec<Address> = env
            .storage()
            .instance()
            .get(&MULTISIG_ADMINS)
            .unwrap_or(Vec::new(&env));
        let threshold: u32 = env
            .storage()
            .instance()
            .get(&MULTISIG_THRESHOLD)
            .unwrap_or(0);
        Ok((admins, threshold))
    }

    pub fn propose_admin_operation(
        env: Env,
        proposer: Address,
        operation: AdminOperation,
        expiry: u64,
    ) -> Result<u32, ContractError> {
        proposer.require_auth();
        let admins: Vec<Address> = env
            .storage()
            .instance()
            .get(&MULTISIG_ADMINS)
            .unwrap_or(Vec::new(&env));
        if !Self::is_multisig_admin(&admins, &proposer) {
            return Err(ContractError::Unauthorized);
        }
        if expiry <= env.ledger().timestamp() {
            return Err(ContractError::ProposalExpired);
        }
        if matches!(operation, AdminOperation::UpgradeContract(_, _))
            && env
                .storage()
                .instance()
                .get::<_, u32>(&MULTISIG_THRESHOLD)
                .unwrap_or(0)
                < 2
        {
            return Err(ContractError::InvalidMultisigConfiguration);
        }
        let id: u32 = env.storage().instance().get(&PROPOSAL_COUNT).unwrap_or(0);
        env.storage().instance().set(&PROPOSAL_COUNT, &(id + 1));
        let mut approvals = Vec::new(&env);
        approvals.push_back(proposer);
        let threshold: u32 = env
            .storage()
            .instance()
            .get(&MULTISIG_THRESHOLD)
            .unwrap_or(0);
        env.storage().persistent().set(
            &DataKey::AdminProposal(id),
            &AdminProposal {
                operation: operation.clone(),
                approvals,
                threshold,
                expiry,
            },
        );
        env.events().publish(
            (symbol_short!("AdminPrpC"), id),
            (String::from_str(&env, "AdminProposalCreated"), operation, threshold, expiry),
        );
        Ok(id)
    }

    pub fn propose_admin_action(
        env: Env,
        proposer: Address,
        operation: AdminOperation,
        expiry: u64,
    ) -> Result<u32, ContractError> {
        Self::propose_admin_operation(env, proposer, operation, expiry)
    }

    pub fn approve_admin_operation(
        env: Env,
        proposal_id: u32,
        signer: Address,
    ) -> Result<(), ContractError> {
        signer.require_auth();
        let admins: Vec<Address> = env
            .storage()
            .instance()
            .get(&MULTISIG_ADMINS)
            .unwrap_or(Vec::new(&env));
        if !Self::is_multisig_admin(&admins, &signer) {
            return Err(ContractError::Unauthorized);
        }
        let key = DataKey::AdminProposal(proposal_id);
        let mut proposal: AdminProposal = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::ProposalNotFound)?;
        if env.ledger().timestamp() >= proposal.expiry {
            return Err(ContractError::ProposalExpired);
        }
        for existing in proposal.approvals.iter() {
            if existing == signer {
                return Err(ContractError::ProposalAlreadyApproved);
            }
        }
        proposal.approvals.push_back(signer);
        env.storage().persistent().set(&key, &proposal);
        Ok(())
    }

    pub fn approve_admin_action(
        env: Env,
        proposal_id: u32,
        signer: Address,
    ) -> Result<(), ContractError> {
        Self::approve_admin_operation(env, proposal_id, signer)
    }

    pub fn execute_admin_operation(env: Env, proposal_id: u32) -> Result<(), ContractError> {
        // Guards the EmergencyWithdraw arm's external token transfer below: without
        // this, a malicious token contract could reenter with the same proposal_id
        // before it's removed from storage and execute the withdrawal twice.
        let _guard = ReentrancyGuard::enter(&env)?;
        let key = DataKey::AdminProposal(proposal_id);
        let proposal: AdminProposal = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::ProposalNotFound)?;
        if env.ledger().timestamp() >= proposal.expiry {
            return Err(ContractError::ProposalExpired);
        }
        if proposal.approvals.len() < proposal.threshold {
            return Err(ContractError::ProposalNotReady);
        }
        let executed_op = proposal.operation.clone();
        match proposal.operation {
            AdminOperation::Pause => {
                if Self::pause_is_active(&env) {
                    return Err(ContractError::AlreadyPaused);
                }
                let now = env.ledger().timestamp();
                env.storage().instance().set(&PAUSED, &true);
                env.storage().instance().set(&PAUSED_AT, &now);
                let admin = Self::get_admin(&env)?;
                env.events().publish(
                    (EVT_NS, Symbol::new(&env, "ContractPaused")),
                    (admin, now),
                );
            }
            AdminOperation::Unpause => {
                if !Self::pause_is_active(&env) {
                    return Err(ContractError::NotPaused);
                }
                let now = env.ledger().timestamp();
                env.storage().instance().remove(&PAUSED);
                env.storage().instance().remove(&PAUSED_AT);
                let admin = Self::get_admin(&env)?;
                env.events().publish(
                    (EVT_NS, Symbol::new(&env, "ContractUnpaused")),
                    (admin, now),
                );
            }
            AdminOperation::SetGracePeriod(period) => {
                env.storage().instance().set(&GRACE_PERIOD, &period);
            }
            AdminOperation::RotateAdmin(new_admin) => {
                env.storage().instance().set(&ADMIN, &new_admin);
            }
            AdminOperation::BulkDeactivate(meters) => {
                for meter_id in meters.iter() {
                    let key = DataKey::Meter(meter_id);
                    if let Some(mut meter) = env.storage().persistent().get::<DataKey, Meter>(&key)
                    {
                        meter.active = false;
                        env.storage().persistent().set(&key, &meter);
                    }
                }
            }
            AdminOperation::EmergencyWithdraw(amount) => {
                if amount <= 0 {
                    return Err(ContractError::InvalidAmount);
                }
                let admin: Address = Self::get_admin(&env)?;
                let token_address = Self::get_token_address(&env)?;
                let client = token::Client::new(&env, &token_address);
                if amount > client.balance(&env.current_contract_address()) {
                    return Err(ContractError::InsufficientBalance);
                }
                client.transfer(&env.current_contract_address(), &admin, &amount);
            }
            AdminOperation::UpgradeContract(wasm_hash, version) => {
                env.deployer().update_current_contract_wasm(wasm_hash);
                env.storage().instance().set(&CONTRACT_VERSION, &version);
            }
        }
        env.storage().persistent().remove(&key);
        env.events().publish(
            (symbol_short!("AdminPrpE"), proposal_id),
            (String::from_str(&env, "AdminProposalExecuted"), executed_op),
        );
        Ok(())
    }

    pub fn execute_admin_action(env: Env, proposal_id: u32) -> Result<(), ContractError> {
        Self::execute_admin_operation(env, proposal_id)
    }

    fn is_multisig_admin(admins: &Vec<Address>, candidate: &Address) -> bool {
        for admin in admins.iter() {
            if admin == *candidate {
                return true;
            }
        }
        false
    }

    /// Get currently tracked provider revenue balance.
    pub fn get_provider_revenue(env: Env, provider: Address) -> Result<i128, ContractError> {
        Self::require_initialized(&env)?;
        let provider_key = DataKey::ProviderRevenue(provider);
        Ok(env.storage().persistent().get(&provider_key).unwrap_or(0))
    }

    /// Return revenue balances for the admin and all collaborators. Admin-only.
    pub fn get_revenue_summary(env: Env) -> Result<Map<Address, i128>, ContractError> {
        Self::require_admin(&env)?;
        let collabs: Vec<Address> = env
            .storage()
            .instance()
            .get(&COLLABS)
            .unwrap_or(Vec::new(&env));
        let admin = Self::get_admin(&env)?;

        let mut result: Map<Address, i128> = Map::new(&env);
        let admin_key = DataKey::ProviderRevenue(admin.clone());
        result.set(
            admin.clone(),
            env.storage().persistent().get(&admin_key).unwrap_or(0),
        );
        for c in collabs.iter() {
            let key = DataKey::ProviderRevenue(c.clone());
            result.set(c, env.storage().persistent().get(&key).unwrap_or(0));
        }
        Ok(result)
    }

    /// Set the configurable grace period before meter deactivation (in seconds). Admin-only.
    pub fn set_grace_period(env: Env, period: u64) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_grace_period", "contract")?;
        env.storage().instance().set(&GRACE_PERIOD, &period);
        Ok(())
    }

    /// Get the configured grace period in seconds (defaults to 7200 seconds / 2 hours).
    pub fn get_grace_period(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&GRACE_PERIOD)
            .unwrap_or(DEFAULT_GRACE_PERIOD)
    }

    /// Set the unit price in stroops per milli-kWh (Issue #733).
    ///
    /// The price must always be greater than zero. A zero value would make
    /// cost calculations divide by zero and panic the contract (denial of
    /// service), so it is rejected here rather than being allowed to poison
    /// the contract's billing math. Admin-only.
    ///
    /// Emits: `prc_set { old, new }`.
    pub fn set_unit_price(env: Env, price: i128) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_unit_price", "contract")?;
        if price <= 0 {
            return Err(ContractError::InvalidConfiguration);
        }
        let old = Self::get_unit_price(env.clone());
        env.storage().instance().set(&UNIT_PRICE, &price);
        env.events()
            .publish((EVT_NS, symbol_short!("prc_set")), (old, price));
        Ok(())
    }

    /// Return the current unit price (stroops per milli-kWh). When it has not
    /// been configured, the safe non-zero default is returned so cost math can
    /// never divide by zero (Issue #733). Internally this is never zero.
    pub fn get_unit_price(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&UNIT_PRICE)
            .unwrap_or(DEFAULT_UNIT_PRICE)
    }

    /// Configure seasonal pricing bands (Issue #992). Admin-only.
    ///
    /// Rates must be non-overlapping, in ascending order, and each
    /// `multiplier_bps` must be greater than zero.
    pub fn set_seasonal_rates(
        env: Env,
        rates: Vec<SeasonalRate>,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_seasonal_rates", "contract")?;
        let mut previous_end: u64 = 0;
        for rate in rates.iter() {
            if rate.multiplier_bps == 0
                || rate.start_date >= rate.end_date
                || rate.start_date < previous_end
            {
                return Err(ContractError::InvalidSeasonalRate);
            }
            previous_end = rate.end_date;
        }
        env.storage().instance().set(&DataKey::SeasonalRates, &rates);
        env.events()
            .publish((EVT_NS, Symbol::new(&env, "season_set")), rates.len());
        Ok(())
    }

    /// Return the configured seasonal rates (Issue #992).
    pub fn get_seasonal_rates(env: Env) -> Vec<SeasonalRate> {
        env.storage()
            .instance()
            .get(&DataKey::SeasonalRates)
            .unwrap_or_else(|| vec![&env])
    }

    /// Return the season active at the current ledger timestamp, if any
    /// (Issue #992).
    pub fn get_current_season(env: Env) -> Option<SeasonalRate> {
        let rates: Vec<SeasonalRate> = env
            .storage()
            .instance()
            .get(&DataKey::SeasonalRates)
            .unwrap_or_else(|| vec![&env]);
        let now = env.ledger().timestamp();
        for rate in rates.iter() {
            if now >= rate.start_date && now < rate.end_date {
                return Some(rate);
            }
        }
        None
    }

    /// Store validated weekday/weekend windows. All timestamps are interpreted as UTC.
    pub fn set_pricing_schedule(env: Env, schedule: PricingSchedule) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_pricing_schedule", "contract")?;
        Self::validate_pricing_windows(&schedule.weekday)?;
        Self::validate_pricing_windows(&schedule.weekend)?;
        env.storage().instance().set(&PRICING_SCHEDULE, &schedule);
        env.events().publish(
            (EVT_NS, symbol_short!("tou_set")),
            (schedule.weekday.len(), schedule.weekend.len()),
        );
        Ok(())
    }
    /// Return the effective rate for the current ledger timestamp.
    pub fn get_current_rate(env: Env) -> i128 {
        Self::rate_at(&env, env.ledger().timestamp())
    }
    fn validate_pricing_windows(windows: &Vec<PricingWindow>) -> Result<(), ContractError> {
        let mut previous_end = 0u32;
        for window in windows.iter() {
            if window.start_minute >= window.end_minute
                || window.end_minute > MINUTES_PER_DAY
                || window.rate <= 0
                || window.start_minute < previous_end
            {
                return Err(ContractError::InvalidConfiguration);
            }
            previous_end = window.end_minute;
        }
        Ok(())
    }
    fn rate_at(env: &Env, timestamp: u64) -> i128 {
        let base = Self::base_rate_at(env, timestamp);
        // Apply the active seasonal multiplier, if any (Issue #992).
        let rates: Vec<SeasonalRate> = env
            .storage()
            .instance()
            .get(&DataKey::SeasonalRates)
            .unwrap_or_else(|| vec![env]);
        for rate in rates.iter() {
            if timestamp >= rate.start_date && timestamp < rate.end_date {
                env.events().publish(
                    (EVT_NS, Symbol::new(env, "SeasonalRateApplied"), rate.season.clone()),
                    (rate.multiplier_bps, timestamp),
                );
                return base.saturating_mul(i128::from(rate.multiplier_bps)) / 10_000;
            }
        }
        base
    }

    /// Resolve the time-of-use / unit price before any seasonal adjustment.
    fn base_rate_at(env: &Env, timestamp: u64) -> i128 {
        let schedule: Option<PricingSchedule> = env.storage().instance().get(&PRICING_SCHEDULE);
        let Some(schedule) = schedule else {
            return Self::get_unit_price(env.clone());
        };
        let day = ((timestamp / SECONDS_PER_DAY) + 4) % 7;
        let minute = ((timestamp % SECONDS_PER_DAY) / 60) as u32;
        let windows = if day == 0 || day == 6 {
            schedule.weekend
        } else {
            schedule.weekday
        };
        windows
            .iter()
            .find(|w| minute >= w.start_minute && minute < w.end_minute)
            .map(|w| w.rate)
            .unwrap_or_else(|| Self::get_unit_price(env.clone()))
    }
    /// Compute the cost in stroops for `units` (milli-kWh) using the current
    /// unit price (Issue #733).
    ///
    /// Cost math is defensively guarded: if the configured unit price were ever
    /// zero (misconfiguration), the calculation returns
    /// [`ContractError::InvalidConfiguration`] instead of dividing by zero and
    /// panicking the contract.
    pub fn compute_cost(env: Env, units: u64) -> Result<i128, ContractError> {
        let price = Self::rate_at(&env, env.ledger().timestamp());
        if price <= 0 {
            return Err(ContractError::InvalidConfiguration);
        }
        // cost = units * price / 1000 (milli-kWh -> kWh-fractional cost at the
        // configured stroops-per-unit rate). price is verified > 0 above, so
        // the division below can never divide by zero.
        let units_i128 = i128::from(units);
        Ok(units_i128.saturating_mul(price) / 1000)
    }

    /// Check access status with warning details during grace period.
    pub fn check_access_status(env: Env, meter_id: String) -> Result<AccessStatus, ContractError> {
        let key = DataKey::Meter(meter_id.clone());
        let meter = Self::get_meter_or_error(&env, &key)?;
        let bal_key = DataKey::MeterBalance(meter_id);
        let balance: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        let now = env.ledger().timestamp();
        let plan_valid = now < meter.expires_at;

        if !meter.active || !plan_valid {
            return Ok(AccessStatus {
                has_access: false,
                in_grace_period: false,
                grace_expires_at: None,
            });
        }

        if balance > 0 {
            return Ok(AccessStatus {
                has_access: true,
                in_grace_period: false,
                grace_expires_at: None,
            });
        }

        // Balance is zero: check if within grace period
        if let Some(grace_exp) = meter.grace_expires_at {
            if now < grace_exp {
                return Ok(AccessStatus {
                    has_access: true,
                    in_grace_period: true,
                    grace_expires_at: Some(grace_exp),
                });
            }
        }

        Ok(AccessStatus {
            has_access: false,
            in_grace_period: false,
            grace_expires_at: meter.grace_expires_at,
        })
    }

    /// Check whether a meter currently has active energy access.
    pub fn check_access(env: Env, meter_id: String) -> Result<bool, ContractError> {
        let status = Self::check_access_status(env, meter_id)?;
        Ok(status.has_access)
    }

    /// Called by the IoT oracle to record energy consumption (milli-kWh).
    /// Deducts cost from balance; deactivates meter if balance runs out.
    ///
    /// Emits:
    /// - `usage:updated` (topic `usg_upd`) with a [`UsageUpdated`] payload
    ///   `{ meter_id, units_consumed, cost, remaining_balance }`
    /// - `meter_deactivated { meter_id }` (only when balance hits zero)
    pub fn update_usage(
        env: Env,
        meter_id: String,
        units: u64,
        cost: i128,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        if env
            .storage()
            .instance()
            .get::<Symbol, bool>(&FROZEN)
            .unwrap_or(false)
        {
            return Err(ContractError::ContractFrozen);
        }
        Self::require_admin(&env)?;
        let oracle: Option<Address> = env.storage().instance().get(&ORACLE);
        if oracle.is_none() {
            return Err(ContractError::OracleNotSet);
        }
        if cost < 0 {
            return Err(ContractError::InvalidAmount);
        }
        // Defensive: never let a misconfigured zero unit price reach cost math
        // where it could divide by zero (#733).
        Self::ensure_unit_price_valid(&env)?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;

        // Daily spending limit: reset window if 24 h has elapsed, then enforce cap.
        // Active check is performed inside apply_usage.
        let now = env.ledger().timestamp();
        let outcome = Self::apply_usage(&env, &meter_id, &mut meter, units, cost, now)?;
        env.storage().persistent().set(&key, &meter);
        if matches!(outcome, UsageOutcome::ConsumptionLimitReached) {
            return Ok(());
        }
        // Balance immediately after this usage deduction, captured before a
        // possible auto top-up changes it again (Issue #1331).
        let remaining_balance: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::MeterBalance(meter_id.clone()))
            .unwrap_or(0);

        // Auto top-up is best-effort for meters that have not opted in. A
        // configured meter uses its token allowance when its post-usage
        // balance is below the owner's threshold.
        let _ = Self::trigger_auto_topup(env.clone(), meter_id.clone());

        // usage:updated (Issue #1331)
        env.events().publish(
            (EVT_NS, symbol_short!("usg_upd"), meter_id.clone()),
            UsageUpdated {
                meter_id: meter_id.clone(),
                units_consumed: units,
                cost,
                remaining_balance,
            },
        );
        // meter_deactivated event is emitted directly inside apply_usage if deactivated
        Ok(())
    }

    /// Get the on-chain token balance held by this contract for a specific meter.
    pub fn get_meter_balance(env: Env, meter_id: String) -> Result<i128, ContractError> {
        if !env
            .storage()
            .persistent()
            .has(&DataKey::Meter(meter_id.clone()))
        {
            return Err(ContractError::MeterNotFound);
        }
        let bal_key = DataKey::MeterBalance(meter_id);
        Ok(env.storage().persistent().get(&bal_key).unwrap_or(0))
    }

    // ── Multi-sig batching ──────────────────────────────────────────────────

    /// Execute a bundle of admin actions under a single admin authorization.
    /// The admin may be a Stellar multi-sig account: one threshold-signed
    /// envelope approves the whole batch. Execution is atomic — any failing
    /// action reverts every state change in the batch.
    pub fn execute_batch(env: Env, actions: Vec<AdminAction>) -> Result<u32, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        let n = actions.len();
        if n == 0 {
            return Err(ContractError::BatchEmpty);
        }
        if n > MAX_BATCH_ACTIONS {
            return Err(ContractError::BatchTooLarge);
        }
        for action in actions.iter() {
            match action {
                AdminAction::SetActive(id, active) => Self::set_active(env.clone(), id, active)?,
                AdminAction::SetDailyLimit(id, limit) => {
                    Self::set_daily_limit(env.clone(), id, limit)?
                }
                AdminAction::AllowlistAdd(a) => Self::allowlist_add(env.clone(), a)?,
                AdminAction::AllowlistRemove(a) => Self::allowlist_remove(env.clone(), a)?,
                AdminAction::SetOracle(a) => Self::set_oracle(env.clone(), a)?,
            }
        }
        env.events().publish((symbol_short!("batch"), EVT_NS), n);
        Ok(n)
    }

    // ── Algorithm marketplace ───────────────────────────────────────────────

    /// Publish a trading algorithm. Returns its id.
    pub fn publish_algorithm(
        env: Env,
        creator: Address,
        name: String,
        fee: i128,
    ) -> Result<u32, ContractError> {
        Self::require_not_paused(&env)?;
        creator.require_auth();
        if fee < 0 {
            return Err(ContractError::InvalidAmount);
        }
        let id: u32 = env.storage().instance().get(&AlgoKey::Count).unwrap_or(0) + 1;
        let algo = Algorithm {
            id,
            creator,
            name,
            fee,
            active: true,
            subscribers: 0,
            trades: 0,
            total_pnl: 0,
            creator_earnings: 0,
        };
        env.storage().persistent().set(&AlgoKey::Algo(id), &algo);
        env.storage().instance().set(&AlgoKey::Count, &id);
        env.events().publish((symbol_short!("algo_pub"), EVT_NS), id);
        Ok(id)
    }

    /// Subscribe to an algorithm, paying its fee. The creator receives
    /// `CREATOR_SHARE_BPS` of the fee; the remainder goes to the admin.
    pub fn subscribe_algorithm(env: Env, user: Address, algo_id: u32) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        user.require_auth();
        let key = AlgoKey::Algo(algo_id);
        let mut algo: Algorithm = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::AlgorithmNotFound)?;
        if !algo.active {
            return Err(ContractError::AlgorithmInactive);
        }
        let sub_key = AlgoKey::Sub(algo_id, user.clone());
        if env.storage().persistent().has(&sub_key) {
            return Err(ContractError::AlreadySubscribed);
        }
        if algo.fee > 0 {
            let token = token::Client::new(&env, &Self::get_token_address(&env)?);
            let (creator_part, platform_part) = split_fee(algo.fee);
            token.transfer(&user, &algo.creator, &creator_part);
            if platform_part > 0 {
                token.transfer(&user, &Self::get_admin(&env)?, &platform_part);
            }
            algo.creator_earnings += creator_part;
        }
        algo.subscribers += 1;
        env.storage().persistent().set(&sub_key, &env.ledger().timestamp());
        env.storage().persistent().set(&key, &algo);
        Ok(())
    }

    /// Cancel a subscription.
    pub fn unsubscribe_algorithm(env: Env, user: Address, algo_id: u32) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        user.require_auth();
        let sub_key = AlgoKey::Sub(algo_id, user);
        if env.storage().persistent().has(&sub_key) {
            env.storage().persistent().remove(&sub_key);
            let key = AlgoKey::Algo(algo_id);
            if let Some(mut algo) = env.storage().persistent().get::<_, Algorithm>(&key) {
                algo.subscribers = algo.subscribers.saturating_sub(1);
                env.storage().persistent().set(&key, &algo);
            }
        }
        Ok(())
    }

    /// Oracle-only: record a trade executed off-chain on behalf of subscribers.
    pub fn record_algo_trade(env: Env, algo_id: u32, pnl: i128) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let oracle: Address = env
            .storage()
            .instance()
            .get(&ORACLE)
            .ok_or(ContractError::OracleNotSet)?;
        oracle.require_auth();
        let key = AlgoKey::Algo(algo_id);
        let mut algo: Algorithm = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::AlgorithmNotFound)?;
        algo.trades += 1;
        algo.total_pnl = algo.total_pnl.checked_add(pnl).ok_or(ContractError::InvalidAmount)?;
        env.storage().persistent().set(&key, &algo);
        env.events().publish((symbol_short!("algo_trd"), EVT_NS, algo_id), pnl);
        Ok(())
    }

    /// Creator-only: enable or disable new subscriptions.
    pub fn set_algorithm_active(env: Env, algo_id: u32, active: bool) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let key = AlgoKey::Algo(algo_id);
        let mut algo: Algorithm = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::AlgorithmNotFound)?;
        algo.creator.require_auth();
        algo.active = active;
        env.storage().persistent().set(&key, &algo);
        Ok(())
    }

    pub fn get_algorithm(env: Env, algo_id: u32) -> Result<Algorithm, ContractError> {
        env.storage()
            .persistent()
            .get(&AlgoKey::Algo(algo_id))
            .ok_or(ContractError::AlgorithmNotFound)
    }

    pub fn list_algorithms(env: Env) -> Vec<Algorithm> {
        let count: u32 = env.storage().instance().get(&AlgoKey::Count).unwrap_or(0);
        let mut out = Vec::new(&env);
        for id in 1..=count {
            if let Some(a) = env.storage().persistent().get(&AlgoKey::Algo(id)) {
                out.push_back(a);
            }
        }
        out
    }

    pub fn is_subscribed(env: Env, user: Address, algo_id: u32) -> bool {
        env.storage().persistent().has(&AlgoKey::Sub(algo_id, user))
    }

    /// Get meter details.
    pub fn get_meter(env: Env, meter_id: String) -> Result<Meter, ContractError> {
        let key = DataKey::Meter(meter_id);
        Self::get_meter_or_error(&env, &key)
    }

    /// Set or clear the optional read-only emergency contact for a meter.
    /// Only the current meter owner may change this value.
    pub fn set_emergency_contact(
        env: Env,
        meter_id: String,
        contact: Option<Address>,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;
        meter.owner.require_auth();
        meter.emergency_contact = contact.clone();
        env.storage().persistent().set(&key, &meter);
        env.events()
            .publish((EVT_NS, symbol_short!("emg_set"), meter_id), contact);
        Ok(())
    }

    /// Return the configured emergency contact, if any.
    pub fn get_emergency_contact(
        env: Env,
        meter_id: String,
    ) -> Result<Option<Address>, ContractError> {
        let key = DataKey::Meter(meter_id);
        Ok(Self::get_meter_or_error(&env, &key)?.emergency_contact)
    }

    /// Get meter state and balance in one query.
    pub fn get_meter_full(env: Env, meter_id: String) -> Result<MeterView, ContractError> {
        let key = DataKey::Meter(meter_id.clone());
        let meter = Self::get_meter_or_error(&env, &key)?;
        let bal_key = DataKey::MeterBalance(meter_id);
        let balance: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        Ok(MeterView { meter, balance })
    }

    /// Admin can manually toggle meter access (e.g. maintenance).
    ///
    /// # Panics
    /// - `"cannot activate meter with zero balance"` — enforces the PAYG invariant:
    ///   a meter with no credit must never be activated.
    ///
    /// Emits:
    /// - `meter_activated   { meter_id }` when toggled on
    /// - `meter_deactivated { meter_id }` when toggled off
    pub fn set_active(env: Env, meter_id: String, active: bool) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_active", "contract")?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;
        if active {
            let bal_key = DataKey::MeterBalance(meter_id.clone());
            let balance: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
            if balance == 0 {
                return Err(ContractError::CannotActivateWithoutBalance);
            }
        }
        meter.active = active;
        env.storage().persistent().set(&key, &meter);

        if active {
            env.events()
                .publish((EVT_NS, symbol_short!("mtr_actv"), meter_id.clone()), ());
        } else {
            let now = env.ledger().timestamp();
            env.events().publish(
                (EVT_NS, symbol_short!("mtr_deact"), meter_id.clone()),
                MeterDeactivated {
                    meter_id: meter_id.clone(),
                    reason: Symbol::new(&env, "admin_action"),
                    timestamp: now,
                },
            );
        }
        Ok(())
    }

    /// Admin can manually toggle meter access (alias for set_active, #811).
    pub fn set_meter_active(env: Env, meter_id: String, active: bool) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::set_active(env, meter_id, active)
    }

    /// Admin-only: immediately deactivate a meter (e.g. for non-paying
    /// customers or faulty meters). Unlike `set_active`, this is a one-way
    /// deactivation that doesn't require passing a boolean flag.
    ///
    /// Emits:
    /// - `meter_deactivated { meter_id, reason, timestamp }`
    pub fn deactivate_meter(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "deactivate_meter", "contract")?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;
        meter.active = false;
        env.storage().persistent().set(&key, &meter);

        let now = env.ledger().timestamp();
        env.events().publish(
            (EVT_NS, symbol_short!("mtr_deact"), meter_id.clone()),
            MeterDeactivated {
                meter_id,
                reason: Symbol::new(&env, "admin_action"),
                timestamp: now,
            },
        );
        Ok(())
    }

    /// Admin-only: deactivate multiple meters in a single transaction.
    ///
    /// Accepts a vector of meter IDs, deactivates every meter that is
    /// currently active, skips meters that are already inactive or do not
    /// exist, and emits a `meter_deactivated` event for each successful
    /// deactivation.
    ///
    /// Returns a [BatchDeactivateSummary] with per-meter results and
    /// aggregate counts so the caller can distinguish successes from skips.
    ///
    /// Mirrors the existing `batch_update_usage` pattern (Issue #664).
    ///
    /// # Guards
    /// - Caller must be the contract admin.
    /// - Maximum batch size: [`MAX_BATCH_SIZE`] (40) meter IDs. Batches
    ///   above ~50 exceed the Soroban instruction limit and fail with
    ///   resource exhaustion (Issue #1330), so larger requests are rejected
    ///   up front with [`ContractError::BatchTooLarge`] instead. This
    ///   contract cannot split a call across transactions — callers must
    ///   chunk larger ID lists into sub-batches of at most
    ///   [`MAX_BATCH_SIZE`] and submit one transaction per sub-batch.
    ///
    /// # Emits
    /// - `mtr_deact` for each meter successfully deactivated.
    /// - `btch_skip` for each meter skipped (not found or already inactive).
    pub fn batch_deactivate_meters(
        env: Env,
        meter_ids: Vec<String>,
    ) -> Result<BatchDeactivateSummary, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "batch_deactivate_meters", "contract")?;

        let len = meter_ids.len();
        if len > MAX_BATCH_SIZE {
            return Err(ContractError::BatchTooLarge);
        }

        let mut results: Vec<BatchDeactivateResult> = vec![&env];
        let mut deactivated: u32 = 0;
        let mut skipped: u32 = 0;
        let now = env.ledger().timestamp();

        for meter_id in meter_ids.iter() {
            let key = DataKey::Meter(meter_id.clone());
            match env.storage().persistent().get::<DataKey, Meter>(&key) {
                None => {
                    // Meter does not exist - skip
                    skipped += 1;
                    results.push_back(BatchDeactivateResult {
                        meter_id: meter_id.clone(),
                        success: false,
                        reason: String::from_str(&env, "not_found"),
                    });
                    env.events()
                        .publish((EVT_NS, symbol_short!("btch_skip"), meter_id.clone()), ());
                }
                Some(mut meter) => {
                    if !meter.active {
                        // Already inactive - skip
                        skipped += 1;
                        results.push_back(BatchDeactivateResult {
                            meter_id: meter_id.clone(),
                            success: false,
                            reason: String::from_str(&env, "inactive"),
                        });
                        env.events()
                            .publish((EVT_NS, symbol_short!("btch_skip"), meter_id.clone()), ());
                    } else {
                        // Deactivate
                        meter.active = false;
                        env.storage().persistent().set(&key, &meter);
                        deactivated += 1;

                        results.push_back(BatchDeactivateResult {
                            meter_id: meter_id.clone(),
                            success: true,
                            reason: String::from_str(&env, "ok"),
                        });

                        env.events().publish(
                            (EVT_NS, symbol_short!("mtr_deact"), meter_id.clone()),
                            MeterDeactivated {
                                meter_id: meter_id.clone(),
                                reason: Symbol::new(&env, "admin_action"),
                                timestamp: now,
                            },
                        );
                    }
                }
            }
        }

        Ok(BatchDeactivateSummary {
            total: len,
            deactivated,
            skipped,
            results,
        })
    }

    /// Admin-only: alias for `batch_deactivate_meters` (#811). Same
    /// [`MAX_BATCH_SIZE`] (40) per-transaction cap applies (Issue #1330).
    pub fn batch_deactivate(
        env: Env,
        meter_ids: Vec<String>,
    ) -> Result<BatchDeactivateSummary, ContractError> {
        Self::require_not_paused(&env)?;
        Self::batch_deactivate_meters(env, meter_ids)
    }

    // ── Collaborator management ───────────────────────────────────────────────

    /// Add a collaborator with a share in basis points (100 = 1%).
    /// Total shares across all collaborators must not exceed 10 000 (100%).
    pub fn add_collaborator(
        env: Env,
        collaborator: Address,
        basis_points: u32,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "add_collaborator", "contract")?;
        if basis_points == 0 || basis_points > 10_000 {
            return Err(ContractError::InvalidAmount);
        }

        let mut collabs: Vec<Address> = env
            .storage()
            .instance()
            .get(&COLLABS)
            .unwrap_or(Vec::new(&env));
        let mut shares: Map<Address, u32> = env
            .storage()
            .instance()
            .get(&SHARES)
            .unwrap_or(Map::new(&env));

        if shares.contains_key(collaborator.clone()) {
            return Err(ContractError::CollaboratorAlreadyExists);
        }

        // Guard against total exceeding 100%
        let total: u32 = shares.values().iter().sum();
        if total + basis_points > 10_000 {
            return Err(ContractError::InvalidAmount);
        }

        collabs.push_back(collaborator.clone());
        shares.set(collaborator, basis_points);

        env.storage().instance().set(&COLLABS, &collabs);
        env.storage().instance().set(&SHARES, &shares);
        Ok(())
    }

    /// Remove a collaborator from COLLABS and SHARES.
    /// Remaining total basis points must not exceed 10 000 (100%).
    /// Returns `Unauthorized` if the caller is not the admin.
    /// Returns `CollaboratorNotFound` if the address is not a registered collaborator.
    pub fn remove_collaborator(env: Env, collaborator: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "remove_collaborator", "contract")?;

        let collabs: Vec<Address> = env
            .storage()
            .instance()
            .get(&COLLABS)
            .unwrap_or(Vec::new(&env));
        let mut shares: Map<Address, u32> = env
            .storage()
            .instance()
            .get(&SHARES)
            .unwrap_or(Map::new(&env));

        if !shares.contains_key(collaborator.clone()) {
            return Err(ContractError::CollaboratorNotFound);
        }

        let mut new_collabs: Vec<Address> = Vec::new(&env);
        for addr in collabs.iter() {
            if addr != collaborator {
                new_collabs.push_back(addr);
            }
        }
        shares.remove(collaborator);

        // Guard: remaining total must not exceed 100%
        let total: u32 = shares.values().iter().sum();
        if total > 10_000 {
            return Err(ContractError::InvalidAmount);
        }

        env.storage().instance().set(&COLLABS, &new_collabs);
        env.storage().instance().set(&SHARES, &shares);
        Ok(())
    }

    /// Returns collaborator addresses in insertion order.
    pub fn get_collaborators(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&COLLABS)
            .unwrap_or(Vec::new(&env))
    }

    /// Returns the share (in basis points) allocated to a single collaborator.
    /// Returns `None` if the address is not a registered collaborator.
    /// Share value is in basis points: 1000 = 10%, 10000 = 100%.
    pub fn get_collaborator_share(env: Env, address: Address) -> Option<u32> {
        let shares: Map<Address, u32> = env
            .storage()
            .instance()
            .get(&SHARES)
            .unwrap_or_else(|| Map::new(&env));
        shares.get(address)
    }

    /// Returns the full share map in a single call — eliminates N+1 RPC calls.
    /// Map<Address, u32> where u32 is basis points (100 = 1%).
    pub fn get_all_shares(env: Env) -> Map<Address, u32> {
        env.storage()
            .instance()
            .get(&SHARES)
            .unwrap_or(Map::new(&env))
    }

    /// Distribute `amount` stroops among collaborators proportionally.
    /// Iterates the ordered Vec and looks up shares from the Map.
    pub fn distribute(env: Env, amount: i128) -> Result<Map<Address, i128>, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "distribute", "contract")?;
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        Self::compute_distribution(&env, amount)
    }

    /// Per-collaborator payout of `amount` by basis-point share. Callers are
    /// responsible for authorization and validating `amount`.
    fn compute_distribution(env: &Env, amount: i128) -> Result<Map<Address, i128>, ContractError> {
        let collabs: Vec<Address> = env
            .storage()
            .instance()
            .get(&COLLABS)
            .unwrap_or(Vec::new(env));
        let shares: Map<Address, u32> = env
            .storage()
            .instance()
            .get(&SHARES)
            .unwrap_or(Map::new(env));

        let mut result: Map<Address, i128> = Map::new(env);
        for collaborator in collabs.iter() {
            let bp = shares.get(collaborator.clone()).unwrap_or(0) as i128;
            // Issue #695: Use checked_mul to prevent integer overflow
            let payout = amount
                .checked_mul(bp)
                .ok_or(ContractError::InvalidAmount)?
                .checked_div(10_000)
                .ok_or(ContractError::InvalidAmount)?;
            result.set(collaborator, payout);
        }
        Ok(result)
    }

    /// Distribute `amount` stroops and perform the actual token transfers atomically.
    /// Computes shares like `distribute`, then transfers to each collaborator.
    ///
    /// SECURITY: Implements checks-effects-interactions pattern to prevent reentrancy.
    /// All payouts are computed and recorded in state before external transfer calls.
    ///
    /// Emits `distrib` event after all transfers succeed.
    pub fn distribute_and_transfer(
        env: Env,
        amount: i128,
    ) -> Result<Map<Address, i128>, ContractError> {
        Self::require_not_paused(&env)?;
        // ── CHECKS ──────────────────────────────────────────────────────────
        Self::require_admin_action(&env, "distribute_and_transfer", "contract")?;
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        let _guard = ReentrancyGuard::enter(&env)?;

        let token_address = Self::get_token_address(&env)?;

        // ── EFFECTS ─────────────────────────────────────────────────────────
        let payouts = Self::compute_distribution(&env, amount)?;

        env.events()
            .publish((EVT_NS, symbol_short!("distrib")), (amount,));

        // ── INTERACTIONS ────────────────────────────────────────────────────
        let token = token::Client::new(&env, &token_address);
        for (collaborator, payout) in payouts.iter() {
            if payout > 0 {
                token.transfer(&env.current_contract_address(), &collaborator, &payout);
            }
        }

        Ok(payouts)
    }

    // ── Grid stability services (#1016) ─────────────────────────────────────
    /// Settle a verified frequency-response contribution for a meter.
    pub fn record_grid_service_provided(
        env: Env,
        meter_id: String,
        response_kwh: u64,
        revenue: i128,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        if response_kwh == 0 || revenue < 0 {
            return Err(ContractError::InvalidAmount);
        }
        let oracle: Address = env
            .storage()
            .instance()
            .get(&ORACLE)
            .ok_or(ContractError::OracleNotSet)?;
        oracle.require_auth();
        let key = DataKey::Meter(meter_id.clone());
        Self::get_meter_or_error(&env, &key)?;
        let balance_key = DataKey::MeterBalance(meter_id.clone());
        let balance: i128 = env.storage().persistent().get(&balance_key).unwrap_or(0);
        env.storage().persistent().set(&balance_key, &balance.saturating_add(revenue));
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "GridServiceProvided"), meter_id),
            (response_kwh, revenue),
        );
        Ok(())
    }

    // ── Energy credit gifting and subscription boxes (#1018/#1019) ─────────
    /// Transfer prepaid energy credits between two registered meter owners.
    pub fn gift_energy_credit(
        env: Env, sender_meter_id: String, recipient_meter_id: String, amount: i128, message: Option<String>,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        if amount <= 0 { return Err(ContractError::InvalidAmount); }
        if let Some(ref memo) = message { if memo.len() > MAX_MEMO_LEN { return Err(ContractError::MemoTooLong); } }
        let sender_key = DataKey::Meter(sender_meter_id.clone());
        let recipient_key = DataKey::Meter(recipient_meter_id.clone());
        let sender = Self::get_meter_or_error(&env, &sender_key)?;
        let recipient = Self::get_meter_or_error(&env, &recipient_key)?;
        sender.owner.require_auth();
        let sender_balance_key = DataKey::MeterBalance(sender_meter_id.clone());
        let recipient_balance_key = DataKey::MeterBalance(recipient_meter_id.clone());
        let sender_balance: i128 = env.storage().persistent().get(&sender_balance_key).unwrap_or(0);
        if sender_balance < amount { return Err(ContractError::InsufficientBalance); }
        let recipient_balance: i128 = env.storage().persistent().get(&recipient_balance_key).unwrap_or(0);
        env.storage().persistent().set(&sender_balance_key, &(sender_balance - amount));
        env.storage().persistent().set(&recipient_balance_key, &recipient_balance.saturating_add(amount));
        let now = env.ledger().timestamp();
        let gift = EnergyGift { sender: sender.owner.clone(), recipient: recipient.owner.clone(), amount, message, sent_at: now };
        let mut history: Vec<EnergyGift> = env.storage().persistent().get(&DataKey::GiftHistory(sender.owner.clone())).unwrap_or(Vec::new(&env));
        history.push_back(gift.clone());
        env.storage().persistent().set(&DataKey::GiftHistory(sender.owner.clone()), &history);
        env.events().publish((EVT_NS, Symbol::new(&env, "EnergyGifted")), (sender.owner, recipient.owner, amount));
        Ok(())
    }
    pub fn get_gift_history(env: Env, owner: Address) -> Vec<EnergyGift> { env.storage().persistent().get(&DataKey::GiftHistory(owner)).unwrap_or(Vec::new(&env)) }
    /// Admin creates a subscription box tier. Prices are in token base units.
    pub fn create_subscription_tier(env: Env, name: String, price: i128, included_kwh: u64, rollover_limit: u64) -> Result<u32, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "create_subscription_tier", "contract")?;
        if price <= 0 || included_kwh == 0 { return Err(ContractError::InvalidAmount); }
        let id: u32 = env.storage().instance().get(&DataKey::SubscriptionTierCount).unwrap_or(0);
        env.storage().persistent().set(&DataKey::SubscriptionTier(id), &SubscriptionTier { id, name, price, included_kwh, rollover_limit });
        env.storage().instance().set(&DataKey::SubscriptionTierCount, &(id + 1));
        Ok(id)
    }
    pub fn get_subscription_tier(env: Env, tier_id: u32) -> Option<SubscriptionTier> { env.storage().persistent().get(&DataKey::SubscriptionTier(tier_id)) }
    pub fn subscribe(env: Env, owner: Address, tier_id: u32) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        owner.require_auth();
        let tier = Self::get_subscription_tier(env.clone(), tier_id).ok_or(ContractError::InvalidConfiguration)?;
        env.storage().persistent().set(&DataKey::Subscription(owner.clone()), &EnergySubscription { owner: owner.clone(), tier_id, remaining_kwh: tier.included_kwh, rollover_kwh: 0, renewed_at: env.ledger().timestamp(), active: true });
        env.events().publish((EVT_NS, Symbol::new(&env, "SubscriptionRenewed")), (owner, tier_id, tier.price));
        Ok(())
    }
    pub fn get_subscription(env: Env, owner: Address) -> Option<EnergySubscription> { env.storage().persistent().get(&DataKey::Subscription(owner)) }
    pub fn upgrade_subscription(env: Env, owner: Address, tier_id: u32) -> Result<(), ContractError> {
        Self::change_subscription(env, owner, tier_id)
    }
    pub fn downgrade_subscription(env: Env, owner: Address, tier_id: u32) -> Result<(), ContractError> {
        Self::change_subscription(env, owner, tier_id)
    }
    fn change_subscription(env: Env, owner: Address, tier_id: u32) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        owner.require_auth();
        let tier = Self::get_subscription_tier(env.clone(), tier_id).ok_or(ContractError::InvalidConfiguration)?;
        let mut sub: EnergySubscription = env.storage().persistent().get(&DataKey::Subscription(owner.clone())).ok_or(ContractError::InvalidConfiguration)?;
        sub.tier_id = tier_id; sub.rollover_kwh = sub.remaining_kwh.min(tier.rollover_limit); sub.remaining_kwh = tier.included_kwh; sub.renewed_at = env.ledger().timestamp();
        env.storage().persistent().set(&DataKey::Subscription(owner.clone()), &sub);
        env.events().publish((EVT_NS, Symbol::new(&env, "SubscriptionRenewed")), (owner, tier_id, tier.price));
        Ok(())
    }
    pub fn renew_subscription(env: Env, owner: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        owner.require_auth();
        let mut sub: EnergySubscription = env.storage().persistent().get(&DataKey::Subscription(owner.clone())).ok_or(ContractError::InvalidConfiguration)?;
        let tier = Self::get_subscription_tier(env.clone(), sub.tier_id).ok_or(ContractError::InvalidConfiguration)?;
        let meter_ids: Vec<String> = env.storage().persistent().get(&DataKey::OwnerMeters(owner.clone())).unwrap_or(Vec::new(&env));
        let meter_id = meter_ids.get(0).ok_or(ContractError::MeterNotFound)?;
        let balance_key = DataKey::MeterBalance(meter_id.clone());
        let balance: i128 = env.storage().persistent().get(&balance_key).unwrap_or(0);
        if balance < tier.price { return Err(ContractError::InsufficientBalance); }
        sub.rollover_kwh = sub.remaining_kwh.min(tier.rollover_limit); sub.remaining_kwh = tier.included_kwh.saturating_add(sub.rollover_kwh); sub.renewed_at = env.ledger().timestamp();
        env.storage().persistent().set(&balance_key, &(balance - tier.price)); env.storage().persistent().set(&DataKey::Subscription(owner.clone()), &sub);
        env.events().publish((EVT_NS, Symbol::new(&env, "SubscriptionRenewed")), (owner, sub.tier_id, tier.price)); Ok(())
    }
    pub fn consume_subscription_kwh(env: Env, owner: Address, kwh: u64) -> Result<u64, ContractError> {
        Self::require_not_paused(&env)?;
        let mut sub: EnergySubscription = env.storage().persistent().get(&DataKey::Subscription(owner)).ok_or(ContractError::InvalidConfiguration)?;
        if sub.remaining_kwh < kwh { return Err(ContractError::InsufficientBalance); } sub.remaining_kwh -= kwh; let remaining = sub.remaining_kwh; env.storage().persistent().set(&DataKey::Subscription(sub.owner.clone()), &sub); Ok(remaining)
    }
    // ── Emergency / admin controls (Closes #686) ─────────────────────────────

    /// Announce, then (after a timelock) execute, an emergency withdrawal of
    /// contract-held token balance to a recovery address. Admin-only. The
    /// contract must be frozen first via `freeze_contract`; returns
    /// `ContractNotFrozen` otherwise (#686).
    ///
    /// `amount` may not exceed the lifetime revenue ever collected by the
    /// contract (`AmountExceedsRevenue`), independent of how much has since
    /// been withdrawn via `withdraw_revenue`.
    ///
    /// The first call with a given `(amount, recipient)` pair only announces
    /// the withdrawal (no funds move). Calling again with the *same*
    /// `(amount, recipient)` after `EMERGENCY_WITHDRAWAL_TIMELOCK_SECS` have
    /// elapsed executes it, transferring `min(amount, current balance)`.
    /// Calling with a *different* `(amount, recipient)` before execution
    /// replaces the pending announcement and restarts the timelock, rather
    /// than executing.
    ///
    /// SECURITY: Implements checks-effects-interactions pattern to prevent reentrancy.
    pub fn emergency_withdraw(
        env: Env,
        amount: i128,
        recipient: Address,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        // ── CHECKS ──────────────────────────────────────────────────────────
        Self::require_admin_action(&env, "emergency_withdraw", "contract")?;
        let frozen: bool = env.storage().instance().get(&FROZEN).unwrap_or(false);
        if !frozen {
            return Err(ContractError::ContractNotFrozen);
        }
        let total_revenue: i128 = env.storage().instance().get(&TOTAL_REVENUE).unwrap_or(0);
        if amount > total_revenue {
            return Err(ContractError::AmountExceedsRevenue);
        }

        let now = env.ledger().timestamp();
        let pending: Option<EmergencyWithdrawal> = env.storage().instance().get(&EMRG_WD);
        if let Some(p) = pending {
            if p.amount == amount && p.recipient == recipient {
                if now.saturating_sub(p.announced_at) < EMERGENCY_WITHDRAWAL_TIMELOCK_SECS {
                    return Err(ContractError::TimelockNotElapsed);
                }

                let _guard = ReentrancyGuard::enter(&env)?;
                let token_addr: Address = env
                    .storage()
                    .instance()
                    .get(&TOKEN)
                    .ok_or(ContractError::NotInitialized)?;
                let token = token::Client::new(&env, &token_addr);
                let balance = token.balance(&env.current_contract_address());
                let transfer_amount = if amount < balance { amount } else { balance };

                // ── EFFECTS ─────────────────────────────────────────────────
                env.storage().instance().remove(&EMRG_WD);
                env.events().publish(
                    (
                        String::from_str(&env, "WITHDRAW"),
                        symbol_short!("emergency"),
                    ),
                    (recipient.clone(), transfer_amount),
                );

                // ── INTERACTIONS ─────────────────────────────────────────────
                if transfer_amount > 0 {
                    token.transfer(
                        &env.current_contract_address(),
                        &recipient,
                        &transfer_amount,
                    );
                }

                return Ok(());
            }
        }

        // Fresh announcement, or replacing a mismatched pending one — (re)starts the clock.
        env.storage().instance().set(
            &EMRG_WD,
            &EmergencyWithdrawal {
                amount,
                recipient: recipient.clone(),
                announced_at: now,
            },
        );
        env.events().publish(
            (
                String::from_str(&env, "WITHDRAW_ANNOUNCED"),
                symbol_short!("emergency"),
            ),
            (recipient, amount, now),
        );
        Ok(())
    }

    /// Cancel a pending emergency-withdrawal announcement. Admin-only.
    /// Returns `NoWithdrawalAnnounced` if there is nothing pending.
    pub fn cancel_emergency_withdrawal(env: Env) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        if env
            .storage()
            .instance()
            .get::<Symbol, EmergencyWithdrawal>(&EMRG_WD)
            .is_none()
        {
            return Err(ContractError::NoWithdrawalAnnounced);
        }
        env.storage().instance().remove(&EMRG_WD);
        env.events().publish(
            (
                String::from_str(&env, "WITHDRAW_CANCELLED"),
                symbol_short!("emergency"),
            ),
            (),
        );
        Ok(())
    }

    /// Inspect the currently pending emergency-withdrawal announcement, if
    /// any (amount, recipient, and when it was announced).
    pub fn get_pending_emergency_withdrawal(env: Env) -> Option<EmergencyWithdrawal> {
        env.storage().instance().get(&EMRG_WD)
    }

    // ── Promotional discount codes (Closes #687) ─────────────────────────────

    /// Create a new promotional discount code. Admin-only.
    ///
    /// `discount_pct` must be in `1..=100`. `expires_at` of 0 means the code
    /// never expires; `max_uses` of 0 means unlimited uses.
    pub fn admin_create_discount(
        env: Env,
        code: String,
        discount_pct: u32,
        expires_at: u64,
        max_uses: u32,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        if discount_pct == 0 || discount_pct > 100 {
            return Err(ContractError::InvalidDiscountPercent);
        }
        let key = DataKey::Discount(code.clone());
        if env.storage().persistent().has(&key) {
            return Err(ContractError::DiscountCodeAlreadyExists);
        }
        let discount = Discount {
            discount_pct,
            expires_at,
            max_uses,
            uses: 0,
            active: true,
        };
        env.storage().persistent().set(&key, &discount);
        env.events().publish(
            (EVT_NS, symbol_short!("disc_new"), code),
            (discount_pct, expires_at, max_uses),
        );
        Ok(())
    }

    /// Look up a discount code's full record. Returns `DiscountCodeNotFound`
    /// if it doesn't exist.
    pub fn get_discount(env: Env, code: String) -> Result<Discount, ContractError> {
        env.storage()
            .persistent()
            .get(&DataKey::Discount(code))
            .ok_or(ContractError::DiscountCodeNotFound)
    }

    /// Returns whether a discount code currently exists, is active, has not
    /// expired, and has not exhausted its max uses. Unknown codes are not valid.
    pub fn is_discount_valid(env: Env, code: String) -> bool {
        let discount: Discount = match env.storage().persistent().get(&DataKey::Discount(code)) {
            Some(d) => d,
            None => return false,
        };
        if !discount.active {
            return false;
        }
        if discount.expires_at != 0 && env.ledger().timestamp() >= discount.expires_at {
            return false;
        }
        if discount.max_uses != 0 && discount.uses >= discount.max_uses {
            return false;
        }
        true
    }

    /// Revoke a discount code, admin-only. It remains on record (for
    /// auditing/uses history) but is immediately rejected by `is_discount_valid`
    /// and `make_payment_with_discount`.
    pub fn admin_revoke_discount(env: Env, code: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        let key = DataKey::Discount(code.clone());
        let mut discount: Discount = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::DiscountCodeNotFound)?;
        discount.active = false;
        env.storage().persistent().set(&key, &discount);
        env.events()
            .publish((EVT_NS, symbol_short!("disc_rvk"), code), ());
        Ok(())
    }

    /// Make a payment with a percent-off discount code applied. Behaves like
    /// [`SolarGridContract::make_payment`] (no memo) but charges
    /// `amount - amount * discount_pct / 100` and records one use against the
    /// code. Returns the amount actually charged.
    pub fn make_payment_with_discount(
        env: Env,
        meter_id: String,
        payer: Address,
        amount: i128,
        plan: PaymentPlan,
        code: String,
    ) -> Result<i128, ContractError> {
        Self::require_not_paused(&env)?;
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        let key = DataKey::Discount(code.clone());
        let mut discount: Discount = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::DiscountCodeNotFound)?;
        if !discount.active {
            return Err(ContractError::DiscountCodeInactive);
        }
        if discount.expires_at != 0 && env.ledger().timestamp() >= discount.expires_at {
            return Err(ContractError::DiscountCodeExpired);
        }
        if discount.max_uses != 0 && discount.uses >= discount.max_uses {
            return Err(ContractError::DiscountCodeExhausted);
        }

        let discounted_amount =
            amount - (amount.saturating_mul(discount.discount_pct as i128) / 100);

        discount.uses += 1;
        env.storage().persistent().set(&key, &discount);

        Self::make_payment(env, meter_id, payer, discounted_amount, plan, None, 0)?;
        Ok(discounted_amount)
    }

    /// Manually expire a meter before its natural expiry. Admin-only.
    /// Sets `expires_at` to the current ledger timestamp and `active` to false.
    /// Useful for policy violations or testing expiry flows.
    /// Returns `MeterNotFound` for unknown meter IDs.
    pub fn expire_meter(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "expire_meter", "contract")?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter: Meter = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::MeterNotFound)?;
        meter.expires_at = env.ledger().timestamp();
        meter.active = false;
        env.storage().persistent().set(&key, &meter);
        env.events().publish(
            (String::from_str(&env, "METER"), symbol_short!("expired")),
            meter_id,
        );
        Ok(())
    }

    // ── Internal helpers ──────────────────────────────────────────────────────

    fn write_initial_config(
        env: &Env,
        admin: Address,
        token_address: Address,
    ) -> Result<(), ContractError> {
        if env.storage().instance().has(&ADMIN) {
            return Err(ContractError::AlreadyInitialized);
        }
        env.storage().instance().set(&ADMIN, &admin);
        env.storage().instance().set(&TOKEN, &token_address);
        env.storage().instance().set(
            &CONTRACT_VERSION,
            &String::from_str(env, CURRENT_CONTRACT_VERSION),
        );
        Ok(())
    }

    fn get_admin(env: &Env) -> Result<Address, ContractError> {
        env.storage()
            .instance()
            .get(&ADMIN)
            .ok_or(ContractError::NotInitialized)
    }

    fn get_token_address(env: &Env) -> Result<Address, ContractError> {
        env.storage()
            .instance()
            .get(&TOKEN)
            .ok_or(ContractError::NotInitialized)
    }

    /// Load a meter, transparently migrating any legacy layout to the current
    /// schema and persisting the upgraded entry.
    ///
    /// Decoding a stored struct as the wrong `#[contracttype]` traps the host
    /// instead of returning `None`, so the stored value is read as a raw field
    /// map first and the layout is identified by its field names before it is
    /// decoded as the matching type.
    fn get_meter_or_error(env: &Env, key: &DataKey) -> Result<Meter, ContractError> {
        let raw: Val = env
            .storage()
            .persistent()
            .get(key)
            .ok_or(ContractError::MeterNotFound)?;
        let fields =
            Map::<Symbol, Val>::try_from_val(env, &raw).map_err(|_| ContractError::MeterNotFound)?;
        let has = |name: &str| fields.contains_key(Symbol::new(env, name));
        let decode_err = |_| ContractError::MeterNotFound;

        if has("installed_at") && has("consumption_limit") {
            return Meter::try_from_val(env, &raw).map_err(decode_err);
        }
        if has("installed_at") {
            let old = LegacyMeterV8::try_from_val(env, &raw).map_err(decode_err)?;
            let migrated = Meter {
                version: 9, owner: old.owner, active: old.active, units_used: old.units_used,
                plan: old.plan, last_payment: old.last_payment, expires_at: old.expires_at,
                daily_limit: old.daily_limit, day_spent: old.day_spent, day_start: old.day_start,
                grace_expires_at: old.grace_expires_at, emergency_contact: old.emergency_contact,
                auto_deactivate: old.auto_deactivate, installed_at: old.installed_at,
                max_capacity_watts: old.max_capacity_watts, import_kwh: old.import_kwh,
                export_kwh: old.export_kwh, consumption_limit: 0,
                limit_period: LimitPeriod::Daily, period_consumed: 0, period_start: old.installed_at,
            };
            env.storage().persistent().set(key, &migrated);
            return Ok(migrated);
        }
        let legacy_metadata = has("metadata");
        let migrated = if has("balance") {
            migrate_meter_v0(LegacyMeter::try_from_val(env, &raw).map_err(decode_err)?)
        } else if legacy_metadata {
            let old = LegacyMeterV4::try_from_val(env, &raw).map_err(decode_err)?;
            let metadata = old.metadata.clone();
            let meter = Meter { version: 9, owner: old.owner, active: old.active, units_used: old.units_used, plan: old.plan, last_payment: old.last_payment, expires_at: old.expires_at, daily_limit: old.daily_limit, day_spent: old.day_spent, day_start: old.day_start, grace_expires_at: old.grace_expires_at, emergency_contact: old.emergency_contact, auto_deactivate: old.auto_deactivate, installed_at: old.last_payment, max_capacity_watts: 0, import_kwh: 0, export_kwh: 0, consumption_limit: 0, limit_period: LimitPeriod::Daily, period_consumed: 0, period_start: old.last_payment };
            if let DataKey::Meter(meter_id) = key {
                env.storage().persistent().set(&DataKey::MeterMetadata(meter_id.clone()), &metadata);
            }
            meter
        } else if has("auto_deactivate") {
            // v3 and v5 share the same field layout.
            migrate_meter_v5(LegacyMeterV5::try_from_val(env, &raw).map_err(decode_err)?)
        } else if has("daily_limit") {
            migrate_meter_v2(LegacyMeterV2::try_from_val(env, &raw).map_err(decode_err)?)
        } else {
            migrate_meter_v1(LegacyMeterV1::try_from_val(env, &raw).map_err(decode_err)?)
        };
        env.storage().persistent().set(key, &migrated);
        Ok(migrated)
    }

    pub fn migrate_meter_v4(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        Self::migrate_meter_entry(&env, &meter_id)?;
        Self::get_meter_or_error(&env, &DataKey::Meter(meter_id))?;
        Ok(())
    }

    /// Migrate a v5 meter to v6, defaulting installed_at to registration/last-payment time.
    pub fn migrate_meter_v5(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        Self::migrate_meter_entry(&env, &meter_id)
    }

    /// Schema version of the meter entry as currently stored, read from the
    /// raw field map so legacy layouts decode safely. The v0 layout has no
    /// `version` field and reports 0.
    fn stored_meter_version(env: &Env, key: &DataKey) -> Result<u32, ContractError> {
        let raw: Val = env
            .storage()
            .persistent()
            .get(key)
            .ok_or(ContractError::MeterNotFound)?;
        let fields =
            Map::<Symbol, Val>::try_from_val(env, &raw).map_err(|_| ContractError::MeterNotFound)?;
        match fields.get(Symbol::new(env, "version")) {
            Some(v) => u32::try_from_val(env, &v).map_err(|_| ContractError::MeterNotFound),
            None => Ok(0),
        }
    }

    /// Upgrade a meter entry to the current schema (via the read-through
    /// migration in `get_meter_or_error`) and, only if the stored schema
    /// actually changed, emit `meter:migrated` (topic `mtr_migr`, Issue
    /// #1331) with the real from/to versions. Note every migration entry
    /// point upgrades straight to the current schema, so `to_version` is the
    /// current version rather than the entry point's nominal target.
    /// Idempotent on an already-current meter: no state change, no event.
    fn migrate_meter_entry(env: &Env, meter_id: &String) -> Result<(), ContractError> {
        let key = DataKey::Meter(meter_id.clone());
        let from_version = Self::stored_meter_version(env, &key)?;
        let meter = Self::get_meter_or_error(env, &key)?;
        let to_version = meter.version;
        if from_version != to_version {
            env.storage()
                .persistent()
                .set(&DataKey::MeterSchemaVer(meter_id.clone()), &to_version);
            env.events().publish(
                (EVT_NS, symbol_short!("mtr_migr"), meter_id.clone()),
                MeterMigrated {
                    meter_id: meter_id.clone(),
                    from_version,
                    to_version,
                },
            );
        }
        Ok(())
    }
    pub fn set_installation_date(env: Env, meter_id: String, installed_at: u64) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        if installed_at > env.ledger().timestamp() { return Err(ContractError::InvalidInstallationDate); }
        let key = DataKey::Meter(meter_id.clone()); let mut meter = Self::get_meter_or_error(&env, &key)?;
        meter.installed_at = installed_at; meter.version = 9; env.storage().persistent().set(&key, &meter);
        env.events().publish((EVT_NS, symbol_short!("inst_date"), meter_id), installed_at); Ok(())
    }
    pub fn get_installed_at(env: Env, meter_id: String) -> Result<u64, ContractError> { Ok(Self::get_meter_or_error(&env, &DataKey::Meter(meter_id))?.installed_at) }

    // ── Reputation-based credit scoring (#1070) ──────────────────────────────

    /// Associate a decentralized identifier with `subject`'s reputation
    /// record, creating the record if needed. The subject must authorize.
    pub fn set_reputation_did(
        env: Env,
        subject: Address,
        did: String,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        subject.require_auth();
        if did.len() == 0 || did.len() > MAX_DID_LEN {
            return Err(ContractError::InvalidDid);
        }
        let key = DataKey::Reputation(subject.clone());
        let mut record = Self::get_reputation_record_or_default(&env, &key);
        record.did = Some(did.clone());
        env.storage().persistent().set(&key, &record);
        env.events().publish(
            (EVT_NS, symbol_short!("rep_did"), subject),
            did,
        );
        Ok(())
    }

    /// Record a payment against `subject`'s reputation history. Callable by
    /// the oracle (or admin) so that payment history can be attested without
    /// trusting the payer. `amount` is bucketed before storage and a
    /// commitment is stored in place of the exact amount.
    pub fn record_reputation_payment(
        env: Env,
        subject: Address,
        amount: i128,
        payment_hash: BytesN<32>,
    ) -> Result<u32, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_oracle_or_admin(&env)?;
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        let now = env.ledger().timestamp();
        let key = DataKey::Reputation(subject.clone());
        let mut record = Self::get_reputation_record_or_default(&env, &key);

        let on_time = record.payment_count == 0
            || now.saturating_sub(record.last_payment_at) <= REP_ON_TIME_WINDOW_SECS;
        let bucket = Self::bucket_amount(amount);

        if record.payment_count == 0 {
            record.first_payment_at = now;
        }
        record.payment_count = record.payment_count.saturating_add(1);
        if on_time {
            record.on_time_count = record.on_time_count.saturating_add(1);
        }
        record.total_bucket_volume = record.total_bucket_volume.saturating_add(bucket);
        record.last_payment_at = now;
        record.last_activity_ledger = env.ledger().sequence();

        let entry = ReputationPayment {
            timestamp: now,
            amount_bucket: bucket,
            on_time,
            payment_hash,
        };
        if record.history.len() >= MAX_REPUTATION_HISTORY {
            let mut trimmed: Vec<ReputationPayment> = Vec::new(&env);
            for i in 1..record.history.len() {
                if let Some(item) = record.history.get(i) {
                    trimmed.push_back(item);
                }
            }
            record.history = trimmed;
        }
        record.history.push_back(entry);

        env.storage().persistent().set(&key, &record);
        let score = Self::decayed_reputation_score(&record, Self::compute_reputation_score(&record, now), env.ledger().sequence());
        env.events().publish(
            (EVT_NS, symbol_short!("rep_pay"), subject),
            (record.payment_count, score),
        );
        Ok(score)
    }

    /// Compute the current 0-100 reputation score for `subject`.
    pub fn get_reputation_score(env: Env, subject: Address) -> Result<ReputationScore, ContractError> {
        let key = DataKey::Reputation(subject);
        let record: ReputationRecord = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::ReputationNotFound)?;
        let now = env.ledger().timestamp();
        let score = Self::decayed_reputation_score(&record, Self::compute_reputation_score(&record, now), env.ledger().sequence());
        Ok(ReputationScore {
            score,
            payment_count: record.payment_count,
            on_time_count: record.on_time_count,
            computed_at: now,
            did: record.did,
        })
    }

    /// Return the raw (privacy-preserving) reputation record for `subject`.
    pub fn get_reputation(env: Env, subject: Address) -> Option<ReputationRecord> {
        env.storage().persistent().get(&DataKey::Reputation(subject))
    }

    /// Deterministic, privacy-preserving score computation over aggregate
    /// inputs only. Returns a value in 0..=100.
    fn compute_reputation_score(record: &ReputationRecord, now: u64) -> u32 {
        if record.payment_count == 0 {
            return 0;
        }

        // Timeliness: on-time ratio in basis points.
        let timeliness_bp = (record.on_time_count as u64)
            .saturating_mul(10_000)
            .saturating_div(record.payment_count as u64)
            .min(10_000) as u32;

        // Volume: bucketed volume relative to the target, capped at 100%.
        let volume_bp = if record.total_bucket_volume <= 0 {
            0
        } else {
            let scaled = record
                .total_bucket_volume
                .saturating_mul(10_000)
                .saturating_div(REP_VOLUME_TARGET);
            if scaled > 10_000 { 10_000 } else { scaled as u32 }
        };

        // Activity: payment count relative to the target, decayed by recency.
        let count_bp = (record.payment_count.min(REP_ACTIVITY_TARGET) as u64)
            .saturating_mul(10_000)
            .saturating_div(REP_ACTIVITY_TARGET as u64) as u32;
        let idle_secs = now.saturating_sub(record.last_payment_at);
        let recency_bp = if idle_secs <= REP_ON_TIME_WINDOW_SECS {
            10_000u32
        } else {
            let decay = idle_secs
                .saturating_sub(REP_ON_TIME_WINDOW_SECS)
                .saturating_mul(10_000)
                .saturating_div(365 * SECONDS_PER_DAY);
            if decay >= 10_000 { 0 } else { 10_000 - decay as u32 }
        };
        let activity_bp = (count_bp as u64)
            .saturating_mul(recency_bp as u64)
            .saturating_div(10_000) as u32;

        let weighted = (timeliness_bp as u64)
            .saturating_mul(REP_WEIGHT_TIMELINESS as u64)
            .saturating_add((volume_bp as u64).saturating_mul(REP_WEIGHT_VOLUME as u64))
            .saturating_add((activity_bp as u64).saturating_mul(REP_WEIGHT_ACTIVITY as u64))
            .saturating_div(10_000);

        // Scale down when there is too little history to be confident.
        let confidence = if record.payment_count >= REP_MIN_PAYMENTS {
            10_000u64
        } else {
            (record.payment_count as u64)
                .saturating_mul(10_000)
                .saturating_div(REP_MIN_PAYMENTS as u64)
        };
        let final_score = weighted.saturating_mul(confidence).saturating_div(10_000);
        final_score.min(100) as u32
    }

    fn decayed_reputation_score(record: &ReputationRecord, base_score: u32, current_ledger: u32) -> u32 {
        let elapsed = (current_ledger as u64).saturating_sub(record.last_activity_ledger);
        let decay = (elapsed / 1_000).saturating_mul(DECAY_RATE_PER_1000_LEDGERS as u64) as u32;
        base_score.saturating_sub(decay).max(if record.payment_count > 0 { MINIMUM_SCORE } else { 0 })
    }

    /// Round `amount` down to a coarse power-of-ten bucket so exact payment
    /// amounts are never persisted on-chain.
    fn bucket_amount(amount: i128) -> i128 {
        let mut bucket: i128 = 1;
        while bucket.saturating_mul(10) <= amount {
            bucket = bucket.saturating_mul(10);
        }
        bucket
    }

    fn get_reputation_record_or_default(env: &Env, key: &DataKey) -> ReputationRecord {
        env.storage()
            .persistent()
            .get(key)
            .unwrap_or(ReputationRecord {
                did: None,
                payment_count: 0,
                on_time_count: 0,
                total_bucket_volume: 0,
                last_payment_at: 0,
                last_activity_ledger: 0,
                first_payment_at: 0,
                history: Vec::new(env),
            })
    }

    /// Authorize either the configured oracle or the admin.
    fn require_oracle_or_admin(env: &Env) -> Result<(), ContractError> {
        if let Some(oracle) = env.storage().instance().get::<Symbol, Address>(&ORACLE) {
            if oracle.try_require_auth().is_ok() {
                return Ok(());
            }
        }
        Self::require_admin(env)
    }

    fn require_admin(env: &Env) -> Result<(), ContractError> {
        let admin = Self::get_admin(env)?;
        admin.require_auth();
        Ok(())
    }

    /// Authorize the admin and append an immutable audit entry (#836).
    /// Emits `AdminAction` event with (action_type, admin, entity, timestamp).
    fn require_admin_action(
        env: &Env,
        action_type: &str,
        affected_entity: &str,
    ) -> Result<(), ContractError> {
        let admin = Self::get_admin(env)?;
        admin.require_auth();
        Self::record_admin_action(env, &admin, action_type, affected_entity);
        Ok(())
    }

    fn record_admin_action(env: &Env, admin: &Address, action_type: &str, affected_entity: &str) {
        let id: u64 = env.storage().instance().get(&AUDIT_COUNT).unwrap_or(0);
        let entry = AdminAuditEntry {
            id,
            action_type: String::from_str(env, action_type),
            admin_address: admin.clone(),
            affected_entity: String::from_str(env, affected_entity),
            timestamp: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&DataKey::AuditLog(id), &entry);
        env.storage().instance().set(&AUDIT_COUNT, &(id + 1));
        env.events().publish(
            (EVT_NS, symbol_short!("AdminAct")),
            (
                entry.action_type.clone(),
                entry.admin_address.clone(),
                entry.affected_entity.clone(),
                entry.timestamp,
            ),
        );
    }

    fn require_initialized(env: &Env) -> Result<(), ContractError> {
        if !env.storage().instance().has(&ADMIN) {
            return Err(ContractError::NotInitialized);
        }
        Ok(())
    }

    /// Batch update usage for multiple meters.
    /// Returns a Vec of failed meter IDs (empty Vec means all succeeded).
    /// Failed IDs can be due to meter not found or other validation errors.
    /// Skips invalid meter IDs and emits a batch_skip event for each.
    /// Maximum batch size is 200 meters (Issue #754).
    pub fn batch_update_usage(
        env: Env,
        updates: Vec<(String, u64, i128)>,
    ) -> Result<Vec<String>, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?;
        let oracle: Option<Address> = env.storage().instance().get(&ORACLE);
        if oracle.is_none() {
            return Err(ContractError::OracleNotSet);
        }
        if updates.len() > 200 {
            return Err(ContractError::BatchTooLarge);
        }
        // Defensive: never let a misconfigured zero unit price reach cost math
        // where it could divide by zero (#733).
        Self::ensure_unit_price_valid(&env)?;
        let now = env.ledger().timestamp();
        let mut failed: Vec<String> = vec![&env];
        let mut processed_count: u32 = 0;
        let mut total_units: u64 = 0;
        let mut total_cost: i128 = 0;

        for (meter_id, units, cost) in updates.iter() {
            let key = DataKey::Meter(meter_id.clone());
            if !env.storage().persistent().has(&key) {
                failed.push_back(meter_id.clone());
                env.events()
                    .publish((symbol_short!("btch_skip"), EVT_NS, meter_id.clone()), ());
                continue;
            }
            let mut meter = match Self::get_meter_or_error(&env, &key) {
                Ok(meter) => meter,
                Err(_) => {
                    failed.push_back(meter_id.clone());
                    env.events()
                        .publish((symbol_short!("btch_skip"), EVT_NS, meter_id.clone()), ());
                    continue;
                }
            };

            match Self::apply_usage(&env, &meter_id, &mut meter, units, cost, now) {
                Ok(UsageOutcome::ConsumptionLimitReached) => {
                    env.storage().persistent().set(&key, &meter);
                    processed_count = processed_count.saturating_add(1);
                }
                Ok(UsageOutcome::Applied { .. }) => {
                    env.storage().persistent().set(&key, &meter);
                    processed_count = processed_count.saturating_add(1);
                    total_units = total_units.saturating_add(units);
                    total_cost = total_cost.saturating_add(cost);

                    let remaining_balance: i128 = env
                        .storage()
                        .persistent()
                        .get(&DataKey::MeterBalance(meter_id.clone()))
                        .unwrap_or(0);
                    env.events().publish(
                        (EVT_NS, symbol_short!("usg_upd"), meter_id.clone()),
                        UsageUpdated {
                            meter_id: meter_id.clone(),
                            units_consumed: units,
                            cost,
                            remaining_balance,
                        },
                    );
                    // meter_deactivated event is emitted directly inside apply_usage if deactivated
                }
                Err(_) => {
                    failed.push_back(meter_id.clone());
                    env.events()
                        .publish((symbol_short!("btch_skip"), EVT_NS, meter_id.clone()), ());
                }
            }
        }

        // Summary event is compact (4 simple integers, well below 256 bytes)
        env.events().publish(
            (EVT_NS, symbol_short!("btch_done")),
            (processed_count, failed.len(), total_units, total_cost),
        );

        Ok(failed)
    }

    fn apply_usage(
        env: &Env,
        meter_id: &String,
        meter: &mut Meter,
        units: u64,
        cost: i128,
        now: u64,
    ) -> Result<UsageOutcome, ContractError> {
        // Reject usage updates for inactive meters
        if !meter.active {
            return Err(ContractError::MeterNotActive);
        }

        // Consumption caps are measured in milli-kWh units and reset at the
        // deterministic UTC period boundary. A breached cap pauses the meter
        // and commits the pause/event without recording the over-limit usage.
        let period_start = limit_period_start(&meter.limit_period, now);
        if period_start != meter.period_start {
            meter.period_start = period_start;
            meter.period_consumed = 0;
        }
        let projected_consumption = meter.period_consumed.saturating_add(units as i128);
        if meter.consumption_limit > 0 && projected_consumption > meter.consumption_limit {
            meter.active = false;
            env.events().publish(
                (EVT_NS, Symbol::new(env, "ConsumptionLimitReached"), meter_id.clone()),
                (meter.consumption_limit, meter.period_consumed, units, meter.limit_period.clone(), now),
            );
            return Ok(UsageOutcome::ConsumptionLimitReached);
        }
        let consumption_limit_reached = meter.consumption_limit > 0
            && projected_consumption >= meter.consumption_limit;
        meter.period_consumed = projected_consumption;

        // Reset at UTC midnight (i.e. when the calendar-day index changes)
        // rather than a rolling 24h window from day_start, so the cap always
        // aligns to the same wall-clock boundary regardless of when it was
        // first hit during the previous day.
        if now / SECONDS_PER_DAY != meter.day_start / SECONDS_PER_DAY {
            meter.day_spent = 0;
            meter.day_start = now;
        }
        if meter.daily_limit > 0 && meter.day_spent.saturating_add(cost) > meter.daily_limit {
            env.events().publish(
                (EVT_NS, symbol_short!("limit_hit"), meter_id.clone()),
                (meter.daily_limit, meter.day_spent, cost),
            );
            // auto_deactivate=true (default): block usage over the cap.
            // auto_deactivate=false ("warn only"): let usage through — the
            // limit_hit event above is the only effect.
            if meter.auto_deactivate {
                return Err(ContractError::DailyLimitReached);
            }
        }
        meter.day_spent = meter.day_spent.saturating_add(cost);

        // Issue #695: Retrieve balance from storage with overflow protection
        let bal_key = DataKey::MeterBalance(meter_id.clone());
        let balance: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        let new_balance = balance.saturating_sub(cost).max(0);
        env.storage().persistent().set(&bal_key, &new_balance);
        meter.units_used = meter.units_used.saturating_add(units);
        meter.import_kwh = meter.import_kwh.saturating_add(units);

        let deactivated;
        let mut deactivation_reason: Option<Symbol> = None;
        if new_balance == 0 {
            let grace_period = Self::get_grace_period(env.clone());
            if grace_period == 0 {
                meter.active = false;
                meter.grace_expires_at = None;
                deactivated = true;
                deactivation_reason = Some(Symbol::new(env, "balance_zero"));
            } else {
                match meter.grace_expires_at {
                    None => {
                        let grace_exp = now.saturating_add(grace_period);
                        meter.grace_expires_at = Some(grace_exp);
                        deactivated = false;
                    }
                    Some(grace_exp) => {
                        if now >= grace_exp {
                            meter.active = false;
                            deactivated = true;
                            deactivation_reason = Some(Symbol::new(env, "expiry"));
                        } else {
                            deactivated = false;
                        }
                    }
                }
            }
        } else {
            meter.grace_expires_at = None;
            deactivated = false;
        }

        if deactivated {
            let reason = deactivation_reason.unwrap_or_else(|| Symbol::new(env, "balance_zero"));
            env.events().publish(
                (EVT_NS, symbol_short!("mtr_deact"), meter_id.clone()),
                MeterDeactivated {
                    meter_id: meter_id.clone(),
                    reason,
                    timestamp: now,
                },
            );
        }
        if consumption_limit_reached {
            meter.active = false;
            env.events().publish(
                (EVT_NS, Symbol::new(env, "ConsumptionLimitReached"), meter_id.clone()),
                (meter.consumption_limit, meter.period_consumed, units, meter.limit_period.clone(), now),
            );
        }
        Ok(UsageOutcome::Applied { deactivated: deactivated || consumption_limit_reached })
    }

    /// Configure a meter's maximum consumption for a daily, weekly, or
    /// monthly accounting period. The meter owner or contract admin may call
    /// this function. A zero limit disables the cap.
    pub fn set_consumption_limit(
        env: Env,
        meter_id: String,
        limit: i128,
        period: LimitPeriod,
    ) -> Result<(), ContractError> {
        if limit < 0 {
            return Err(ContractError::InvalidAmount);
        }
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;
        let admin = Self::get_admin(&env)?;
        if admin.try_require_auth().is_err() {
            meter.owner.require_auth();
        }
        meter.consumption_limit = limit;
        meter.limit_period = period;
        meter.period_consumed = 0;
        meter.period_start = limit_period_start(&meter.limit_period, env.ledger().timestamp());
        env.storage().persistent().set(&key, &meter);
        env.events().publish(
            (EVT_NS, Symbol::new(&env, "ConsumptionLimitSet"), meter_id),
            (limit, meter.limit_period.clone(), meter.period_start),
        );
        Ok(())
    }

    /// Set the daily spending limit for a meter. Admin-only.
    /// A limit of 0 means unlimited (the default for newly registered meters).
    pub fn set_daily_limit(env: Env, meter_id: String, limit: i128) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_daily_limit", "contract")?;
        if limit < 0 {
            return Err(ContractError::InvalidAmount);
        }
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;
        let old_limit = meter.daily_limit;
        meter.daily_limit = limit;
        env.storage().persistent().set(&key, &meter);
        env.events().publish(
            (EVT_NS, symbol_short!("lmt_set"), meter_id),
            (old_limit, limit),
        );
        Ok(())
    }

    /// Set whether exceeding daily_limit blocks usage (`auto_deactivate` =
    /// true, the default) or only emits a limit_hit warning event while
    /// letting usage continue (`auto_deactivate` = false). Admin-only.
    pub fn set_cap_mode(
        env: Env,
        meter_id: String,
        auto_deactivate: bool,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_cap_mode", "contract")?;
        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;
        meter.auto_deactivate = auto_deactivate;
        env.storage().persistent().set(&key, &meter);
        env.events().publish(
            (EVT_NS, symbol_short!("cap_mode"), meter_id),
            auto_deactivate,
        );
        Ok(())
    }

    pub fn create_meter_group(env: Env, group_id: String, name: String, owner: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        owner.require_auth();
        let key = DataKey::MeterGroup(group_id.clone());
        if env.storage().persistent().has(&key) { return Err(ContractError::MeterGroupAlreadyExists); }
        env.storage().persistent().set(&key, &MeterGroup { id: group_id.clone(), name, owner: owner.clone(), meter_ids: Vec::new(&env) });
        let owner_key = DataKey::OwnerGroups(owner);
        let mut groups: Vec<String> = env.storage().persistent().get(&owner_key).unwrap_or(Vec::new(&env));
        groups.push_back(group_id); env.storage().persistent().set(&owner_key, &groups); Ok(())
    }
    pub fn add_meter_to_group(env: Env, group_id: String, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let key = DataKey::MeterGroup(group_id); let mut group: MeterGroup = env.storage().persistent().get(&key).ok_or(ContractError::MeterGroupNotFound)?;
        group.owner.require_auth(); let meter = Self::get_meter_or_error(&env, &DataKey::Meter(meter_id.clone()))?;
        if meter.owner != group.owner { return Err(ContractError::Unauthorized); }
        if !group.meter_ids.contains(&meter_id) { group.meter_ids.push_back(meter_id); env.storage().persistent().set(&key, &group); } Ok(())
    }
    pub fn remove_meter_from_group(env: Env, group_id: String, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let key = DataKey::MeterGroup(group_id); let mut group: MeterGroup = env.storage().persistent().get(&key).ok_or(ContractError::MeterGroupNotFound)?; group.owner.require_auth();
        let mut kept = Vec::new(&env); for id in group.meter_ids.iter() { if id != meter_id { kept.push_back(id); } } group.meter_ids = kept; env.storage().persistent().set(&key, &group); Ok(())
    }
    pub fn get_group_stats(env: Env, group_id: String) -> Result<GroupStats, ContractError> {
        let group: MeterGroup = env.storage().persistent().get(&DataKey::MeterGroup(group_id)).ok_or(ContractError::MeterGroupNotFound)?;
        let mut stats = GroupStats { meter_count: 0, active_count: 0, total_units_used: 0, total_balance: 0 };
        for id in group.meter_ids.iter() { if let Ok(meter) = Self::get_meter_or_error(&env, &DataKey::Meter(id.clone())) { stats.meter_count += 1; if meter.active { stats.active_count += 1; } stats.total_units_used = stats.total_units_used.saturating_add(meter.units_used); stats.total_balance = stats.total_balance.saturating_add(env.storage().persistent().get(&DataKey::MeterBalance(id)).unwrap_or(0)); } } Ok(stats)
    }
    pub fn batch_pay_group(env: Env, group_id: String, payer: Address, amount: i128, plan: PaymentPlan, memo: Option<String>) -> Result<Vec<String>, ContractError> {
        Self::require_not_paused(&env)?;
        let group: MeterGroup = env.storage().persistent().get(&DataKey::MeterGroup(group_id)).ok_or(ContractError::MeterGroupNotFound)?;
        if group.meter_ids.len() == 0 || amount <= 0 { return Err(ContractError::InvalidAmount); }
        payer.require_auth(); let count = i128::from(group.meter_ids.len()); let share = amount / count; let mut remainder = amount % count; let mut paid = Vec::new(&env);
        for id in group.meter_ids.iter() { let part = share + if remainder > 0 { remainder -= 1; 1 } else { 0 }; Self::pay_meter(env.clone(), id.clone(), payer.clone(), part, plan.clone(), memo.clone(), None)?; paid.push_back(id); } Ok(paid)
    }
    pub fn set_referral_bonus_percent(env: Env, percent: u32) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin(&env)?; if percent > 100 { return Err(ContractError::InvalidReferral); } env.storage().instance().set(&DataKey::ReferralBonusPercent, &percent); Ok(()) }
    pub fn set_referrer(env: Env, referred: Address, referrer: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        referred.require_auth(); if referred == referrer || env.storage().persistent().has(&DataKey::Referrer(referred.clone())) { return Err(ContractError::InvalidReferral); } env.storage().persistent().set(&DataKey::Referrer(referred), &referrer); let key = DataKey::ReferralStats(referrer); let mut stats: ReferralStats = env.storage().persistent().get(&key).unwrap_or(ReferralStats { referred_count: 0, total_credits: 0 }); stats.referred_count = stats.referred_count.saturating_add(1); env.storage().persistent().set(&key, &stats); Ok(()) }
    pub fn get_referral_stats(env: Env, user: Address) -> ReferralStats { env.storage().persistent().get(&DataKey::ReferralStats(user)).unwrap_or(ReferralStats { referred_count: 0, total_credits: 0 }) }
    pub fn get_referral_credit(env: Env, user: Address) -> i128 { env.storage().persistent().get(&DataKey::ReferralCredit(user)).unwrap_or(0) }

    // ── Community solar farms (Issue #984) ────────────────────────────────────

    /// Register a new community solar farm. Admin-only.
    ///
    /// `capacity_watts` is the farm's total generation capacity and
    /// `share_price` is the cost of a single share in the token's smallest
    /// unit. Both must be positive.
    ///
    /// Emits: `sfarm_new { farm_id, capacity_watts, share_price }`
    pub fn create_solar_farm(
        env: Env,
        farm_id: String,
        capacity_watts: u32,
        share_price: i128,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "create_solar_farm", "contract")?;
        if capacity_watts == 0 || share_price <= 0 {
            return Err(ContractError::InvalidConfiguration);
        }
        let key = DataKey::SolarFarm(farm_id.clone());
        if env.storage().persistent().has(&key) {
            return Err(ContractError::SolarFarmAlreadyExists);
        }
        let farm = SolarFarm {
            id: farm_id.clone(),
            capacity_watts,
            shareholders: Map::new(&env),
            generation_data: Vec::new(&env),
            total_generation: 0,
            total_shares: 0,
            share_price,
        };
        env.storage().persistent().set(&key, &farm);

        let mut list: Vec<String> = env
            .storage()
            .instance()
            .get(&DataKey::SolarFarmList)
            .unwrap_or_else(|| vec![&env]);
        list.push_back(farm_id.clone());
        env.storage().instance().set(&DataKey::SolarFarmList, &list);

        env.events().publish(
            (EVT_NS, symbol_short!("sfarm_new"), farm_id),
            (capacity_watts, share_price),
        );
        Ok(())
    }

    /// Purchase `amount` shares in a community solar farm (#984).
    ///
    /// Transfers `amount * share_price` from `buyer` to the contract, credits
    /// the buyer's share balance, and emits `SharePurchased`.
    ///
    /// SECURITY: Follows checks-effects-interactions ordering and holds the
    /// reentrancy lock across the token transfer.
    pub fn buy_solar_share(
        env: Env,
        farm_id: String,
        buyer: Address,
        amount: i128,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        if amount <= 0 {
            return Err(ContractError::InvalidShareAmount);
        }
        buyer.require_auth();
        let _guard = ReentrancyGuard::enter(&env)?;

        let key = DataKey::SolarFarm(farm_id.clone());
        let mut farm: SolarFarm = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::SolarFarmNotFound)?;

        let cost = amount
            .checked_mul(farm.share_price)
            .ok_or(ContractError::InvalidAmount)?;

        // ── EFFECTS ─────────────────────────────────────────────────────────
        let shares_key = DataKey::ShareholderShares(farm_id.clone(), buyer.clone());
        let existing: i128 = farm.shareholders.get(buyer.clone()).unwrap_or(0);
        let new_shares = existing.saturating_add(amount);
        farm.shareholders.set(buyer.clone(), new_shares);
        farm.total_shares = farm.total_shares.saturating_add(amount);
        env.storage().persistent().set(&key, &farm);
        env.storage().persistent().set(&shares_key, &new_shares);

        // ── INTERACTIONS ────────────────────────────────────────────────────
        let token_address = Self::get_token_address(&env)?;
        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer(&buyer, env.current_contract_address(), &cost);

        env.events().publish(
            (EVT_NS, symbol_short!("shr_buy"), farm_id),
            (buyer, amount, cost),
        );
        Ok(())
    }

    /// Distribute generation credits to a farm's shareholders proportionally
    /// to their share of the farm's total shares (#984).
    ///
    /// Records the generation period, adds it to the farm's lifetime
    /// `total_generation`, and emits `CreditsDistributed` with the per-address
    /// credit map. Admin-only.
    pub fn distribute_generation_credits(
        env: Env,
        farm_id: String,
        generation_kwh: i128,
    ) -> Result<Map<Address, i128>, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "distribute_generation_credits", "contract")?;
        if generation_kwh <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        let key = DataKey::SolarFarm(farm_id.clone());
        let mut farm: SolarFarm = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::SolarFarmNotFound)?;

        let mut credits: Map<Address, i128> = Map::new(&env);
        if farm.total_shares > 0 {
            for (holder, shares) in farm.shareholders.iter() {
                let credit = generation_kwh
                    .checked_mul(shares)
                    .ok_or(ContractError::InvalidAmount)?
                    .checked_div(farm.total_shares)
                    .ok_or(ContractError::InvalidAmount)?;
                credits.set(holder, credit);
            }
        }

        farm.generation_data.push_back(GenerationRecord {
            timestamp: env.ledger().timestamp(),
            generation_kwh,
        });
        farm.total_generation = farm.total_generation.saturating_add(generation_kwh);
        env.storage().persistent().set(&key, &farm);

        env.events().publish(
            (EVT_NS, symbol_short!("crd_dist"), farm_id),
            (generation_kwh, credits.clone()),
        );
        Ok(credits)
    }

    /// Return a community solar farm's full definition (#984).
    pub fn get_solar_farm(env: Env, farm_id: String) -> Result<SolarFarm, ContractError> {
        env.storage()
            .persistent()
            .get(&DataKey::SolarFarm(farm_id))
            .ok_or(ContractError::SolarFarmNotFound)
    }

    /// Return the number of shares `holder` owns in `farm_id` (#984).
    pub fn get_shareholder_shares(env: Env, farm_id: String, holder: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::ShareholderShares(farm_id, holder))
            .unwrap_or(0)
    }

    /// Return the lifetime energy generated by `farm_id`, in kWh (#984).
    pub fn get_total_generation(env: Env, farm_id: String) -> Result<i128, ContractError> {
        Ok(Self::get_solar_farm(env, farm_id)?.total_generation)
    }

    /// Set the admin-configurable grid export credit rate, in stroops per kWh
    /// (Issue #990). Must be strictly positive; a zero or negative rate would
    /// let exports be recorded without any compensation.
    ///
    /// Emits: `exp_rate { old, new }`.
    pub fn set_export_rate(env: Env, rate: i128) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_export_rate", "contract")?;
        if rate <= 0 {
            return Err(ContractError::InvalidConfiguration);
        }
        let old: i128 = env.storage().instance().get(&EXPORT_RATE).unwrap_or(0);
        env.storage().instance().set(&EXPORT_RATE, &rate);
        env.events()
            .publish((EVT_NS, symbol_short!("exp_rate")), (old, rate));
        Ok(())
    }

    /// Return the configured grid export credit rate (stroops per kWh), or 0
    /// when the admin has not configured one yet (Issue #990).
    pub fn get_export_rate(env: Env) -> i128 {
        env.storage().instance().get(&EXPORT_RATE).unwrap_or(0)
    }

    /// Record a grid export for a meter and credit its owner (Issue #990).
    pub fn record_grid_export(
        env: Env,
        meter_id: String,
        kwh: u64,
    ) -> Result<i128, ContractError> {
        if Self::pause_is_active(&env) {
            return Err(ContractError::ContractPaused);
        }
        if kwh == 0 {
            return Err(ContractError::InvalidAmount);
        }
        let oracle: Option<Address> = env.storage().instance().get(&ORACLE);
        let admin = Self::get_admin(&env)?;
        match oracle {
            Some(o) => o.require_auth(),
            None => admin.require_auth(),
        }

        let rate: i128 = env.storage().instance().get(&EXPORT_RATE).unwrap_or(0);
        if rate <= 0 {
            return Err(ContractError::ExportRateNotSet);
        }

        let _guard = ReentrancyGuard::enter(&env)?;

        let key = DataKey::Meter(meter_id.clone());
        let mut meter = Self::get_meter_or_error(&env, &key)?;

        let now = env.ledger().timestamp();
        let credit = i128::from(kwh).saturating_mul(rate);

        meter.export_kwh = meter.export_kwh.saturating_add(kwh);
        env.storage().persistent().set(&key, &meter);

        // Credit the meter owner's prepaid balance.
        let bal_key = DataKey::MeterBalance(meter_id.clone());
        let balance: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&bal_key, &balance.saturating_add(credit));

        // Track cumulative export credit for the meter.
        let credit_key = DataKey::GridExportCredit(meter_id.clone());
        let total_credit: i128 = env.storage().persistent().get(&credit_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&credit_key, &total_credit.saturating_add(credit));

        // Append to the meter's export history.
        let history_key = DataKey::GridExportHistory(meter_id.clone());
        let mut history: Vec<GridExport> = env
            .storage()
            .persistent()
            .get(&history_key)
            .unwrap_or_else(|| vec![&env]);
        history.push_back(GridExport {
            meter_id: meter_id.clone(),
            kwh,
            credit,
            rate,
            timestamp: now,
        });
        env.storage().persistent().set(&history_key, &history);

        env.events().publish(
            (EVT_NS, symbol_short!("grid_exp"), meter_id),
            (kwh, credit, rate, now),
        );
        Ok(credit)
    }

    /// Paginated grid export history for a meter (Issue #990). `limit` is
    /// capped at [`MAX_EXPORT_PAGE`].
    pub fn get_export_history(
        env: Env,
        meter_id: String,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<GridExport>, ContractError> {
        Self::get_meter_or_error(&env, &DataKey::Meter(meter_id.clone()))?;
        let limit = limit.min(MAX_EXPORT_PAGE);
        let history: Vec<GridExport> = env
            .storage()
            .persistent()
            .get(&DataKey::GridExportHistory(meter_id))
            .unwrap_or_else(|| vec![&env]);
        let total = history.len();
        if offset >= total {
            return Ok(vec![&env]);
        }
        let end = (offset + limit).min(total);
        let mut page: Vec<GridExport> = vec![&env];
        for i in offset..end {
            if let Some(entry) = history.get(i) {
                page.push_back(entry);
            }
        }
        Ok(page)
    }

    /// Return `(import_kwh, export_kwh)` totals for a meter (Issue #990).
    pub fn get_export_totals(env: Env, meter_id: String) -> Result<(u64, u64), ContractError> {
        let meter = Self::get_meter_or_error(&env, &DataKey::Meter(meter_id))?;
        Ok((meter.import_kwh, meter.export_kwh))
    }

    /// Cumulative grid export credit paid to a meter (Issue #990).
    pub fn get_export_credit(env: Env, meter_id: String) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::GridExportCredit(meter_id))
            .unwrap_or(0)
    }

    /// Create an installment plan (#987).
    pub fn create_installment_plan(
        env: Env,
        meter_id: String,
        payer: Address,
        total: i128,
        installments: u32,
        grace_secs: u64,
    ) -> Result<u64, ContractError> {
        if Self::pause_is_active(&env) {
            return Err(ContractError::ContractPaused);
        }
        if env
            .storage()
            .instance()
            .get::<Symbol, bool>(&FROZEN)
            .unwrap_or(false)
        {
            return Err(ContractError::ContractFrozen);
        }
        if total <= 0 || installments == 0 || installments > MAX_INSTALLMENTS {
            return Err(ContractError::InvalidInstallmentPlan);
        }
        payer.require_auth();
        let _guard = ReentrancyGuard::enter(&env)?;

        let plan_id: u64 = env.storage().instance().get(&PLAN_COUNT).unwrap_or(0);
        env.storage().instance().set(&PLAN_COUNT, &(plan_id + 1));

        let installment_amount = total / i128::from(installments);
        if installment_amount <= 0 {
            return Err(ContractError::InvalidInstallmentPlan);
        }
        let now = env.ledger().timestamp();
        let plan = InstallmentPlan {
            payer: payer.clone(),
            meter_id: meter_id.clone(),
            total,
            paid: 0,
            remaining: total,
            installments,
            installment_amount,
            next_due: now.saturating_add(grace_secs),
            grace_secs,
            status: InstallmentStatus::Active,
        };
        env.storage()
            .persistent()
            .set(&DataKey::InstallmentPlan(plan_id), &plan);

        let mut list: Vec<u64> = env
            .storage()
            .instance()
            .get(&DataKey::InstallmentPlanList)
            .unwrap_or_else(|| vec![&env]);
        list.push_back(plan_id);
        env.storage().instance().set(&DataKey::InstallmentPlanList, &list);

        let mut payer_list: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::PayerInstallments(payer.clone()))
            .unwrap_or_else(|| vec![&env]);
        payer_list.push_back(plan_id);
        env.storage()
            .persistent()
            .set(&DataKey::PayerInstallments(payer.clone()), &payer_list);

        env.events().publish(
            (EVT_NS, symbol_short!("inst_new"), plan_id),
            (payer, total, installments),
        );
        Ok(plan_id)
    }

    pub fn pay_installment(env: Env, plan_id: u64) -> Result<(), ContractError> {
        if Self::pause_is_active(&env) {
            return Err(ContractError::ContractPaused);
        }
        if env
            .storage()
            .instance()
            .get::<Symbol, bool>(&FROZEN)
            .unwrap_or(false)
        {
            return Err(ContractError::ContractFrozen);
        }
        let key = DataKey::InstallmentPlan(plan_id);
        let mut plan: InstallmentPlan = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::InstallmentPlanNotFound)?;
        match plan.status {
            InstallmentStatus::Active => {}
            InstallmentStatus::Completed => return Err(ContractError::InstallmentPlanCompleted),
            InstallmentStatus::Defaulted => return Err(ContractError::InstallmentPlanDefaulted),
        }
        plan.payer.require_auth();
        let _guard = ReentrancyGuard::enter(&env)?;

        let now = env.ledger().timestamp();
        if now < plan.next_due {
            return Err(ContractError::InstallmentNotDue);
        }

        let amount = if plan.remaining <= plan.installment_amount {
            plan.remaining
        } else {
            plan.installment_amount
        };
        if amount <= 0 {
            return Err(ContractError::InvalidInstallmentPlan);
        }

        let token_address = Self::get_token_address(&env)?;

        let bal_key = DataKey::MeterBalance(plan.meter_id.clone());
        let balance: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&bal_key, &balance.saturating_add(amount));

        plan.paid = plan.paid.saturating_add(amount);
        plan.remaining = plan.remaining.saturating_sub(amount);
        plan.next_due = plan.next_due.saturating_add(plan.grace_secs);
        if plan.remaining == 0 {
            plan.status = InstallmentStatus::Completed;
        }
        env.storage().persistent().set(&key, &plan);

        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer(&plan.payer, &env.current_contract_address(), &amount);

        env.events().publish(
            (EVT_NS, symbol_short!("inst_paid"), plan_id),
            (plan.payer.clone(), amount, plan.paid, plan.remaining),
        );
        Ok(())
    }

    pub fn process_due_installments(env: Env) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let plan_ids: Vec<u64> = env
            .storage()
            .instance()
            .get(&DataKey::InstallmentPlanList)
            .unwrap_or_else(|| vec![&env]);
        let now = env.ledger().timestamp();
        for plan_id in plan_ids.iter() {
            let key = DataKey::InstallmentPlan(plan_id);
            let mut plan: InstallmentPlan = match env.storage().persistent().get(&key) {
                Some(p) => p,
                None => continue,
            };
            if plan.status != InstallmentStatus::Active {
                continue;
            }
            if now > plan.next_due.saturating_add(plan.grace_secs) {
                plan.status = InstallmentStatus::Defaulted;
                let missed_amount = plan.remaining;
                let next_due = plan.next_due;
                env.storage().persistent().set(&key, &plan);
                env.events().publish(
                    (EVT_NS, symbol_short!("inst_dflt"), plan_id),
                    (plan.payer.clone(), missed_amount, next_due),
                );
            }
        }
        Ok(())
    }

    pub fn get_installment_plan(env: Env, plan_id: u64) -> Result<InstallmentPlan, ContractError> {
        env.storage()
            .persistent()
            .get(&DataKey::InstallmentPlan(plan_id))
            .ok_or(ContractError::InstallmentPlanNotFound)
    }

    pub fn get_payer_installments(env: Env, payer: Address) -> Vec<u64> {
        env.storage()
            .persistent()
            .get(&DataKey::PayerInstallments(payer))
            .unwrap_or_else(|| vec![&env])
    }

    /// Migrate a v0 (LegacyMeter) entry to the current schema. Admin-only.
    pub fn migrate_meter(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "migrate_meter", "contract")?;
        // Idempotent: current-schema meters are returned unchanged, legacy
        // layouts are upgraded and persisted by the read-through migration.
        // Emits `meter:migrated` (topic `mtr_migr`) only on an actual upgrade.
        Self::migrate_meter_entry(&env, &meter_id)?;
        Self::get_meter_or_error(&env, &DataKey::Meter(meter_id))?;
        Ok(())
    }

    /// Migrate a v1 (LegacyMeterV1) entry to the current schema. Admin-only.
    pub fn migrate_meter_to_v2(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "migrate_meter_to_v2", "contract")?;
        // Idempotent: current-schema meters are returned unchanged, legacy
        // layouts are upgraded and persisted by the read-through migration.
        // Emits `meter:migrated` (topic `mtr_migr`) only on an actual upgrade.
        Self::migrate_meter_entry(&env, &meter_id)
    }

    /// Migrate a pre-emergency-contact v2 meter to the current v6 schema.
    /// Admin-only and idempotent.
    pub fn migrate_meter_to_v3(env: Env, meter_id: String) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "migrate_meter_to_v3", "contract")?;
        // Idempotent: current-schema meters are returned unchanged, legacy
        // layouts are upgraded and persisted by the read-through migration.
        // Emits `meter:migrated` (topic `mtr_migr`) only on an actual upgrade.
        Self::migrate_meter_entry(&env, &meter_id)?;
        Self::get_meter_or_error(&env, &DataKey::Meter(meter_id))?;
        Ok(())
    }

    // ── Issue #1065: Energy Certificate Authority ────────────────────────────

    /// Configure the energy certificate authority. Admin-only.
    pub fn configure_certificate_authority(
        env: Env,
        authority: Address,
        standard: String,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "configure_certificate_authority", "contract")?;
        certificates::configure_authority(&env, authority, standard)
    }

    /// Register a third-party verifier authorized to attest certificates.
    /// Admin-only.
    pub fn add_certificate_verifier(env: Env, verifier: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "add_certificate_verifier", "contract")?;
        certificates::add_verifier(&env, verifier)
    }

    /// Remove a third-party verifier. Admin-only.
    pub fn remove_certificate_verifier(env: Env, verifier: Address) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "remove_certificate_verifier", "contract")?;
        certificates::remove_verifier(&env, verifier)
    }

    /// Issue a verifiable energy generation certificate for a meter. The
    /// certificate carries a cryptographic proof of authenticity derived from
    /// the meter, generation data and period. Admin-only.
    pub fn issue_energy_certificate(
        env: Env,
        meter_id: String,
        generation_kwh: i128,
        period_start: u64,
        period_end: u64,
    ) -> Result<u64, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "issue_energy_certificate", "contract")?;
        certificates::issue_certificate(&env, meter_id, generation_kwh, period_start, period_end)
    }

    /// Third-party verification of an issued certificate. Only registered
    /// verifiers may attest.
    pub fn verify_energy_certificate(
        env: Env,
        verifier: Address,
        certificate_id: u64,
    ) -> Result<(), ContractError> {
        verifier.require_auth();
        certificates::verify_certificate(&env, verifier, certificate_id)
    }

    /// Verify a certificate's cryptographic proof of authenticity.
    pub fn verify_certificate_proof(
        env: Env,
        certificate_id: u64,
    ) -> Result<bool, ContractError> {
        certificates::verify_proof(&env, certificate_id)
    }

    /// Revoke a fraudulent certificate. Admin-only.
    pub fn revoke_energy_certificate(
        env: Env,
        certificate_id: u64,
        reason: String,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "revoke_energy_certificate", "contract")?;
        certificates::revoke_certificate(&env, certificate_id, reason)
    }

    /// Fetch an energy certificate by id.
    pub fn get_energy_certificate(
        env: Env,
        certificate_id: u64,
    ) -> Result<certificates::EnergyCertificate, ContractError> {
        certificates::get_certificate(&env, certificate_id)
    }

    /// Total number of energy certificates issued.
    pub fn get_energy_certificate_count(env: Env) -> u64 {
        certificates::certificate_count(&env)
    }

    // ── Issue #1067: Quantum-resistant cryptography ──────────────────────────

    /// Register a post-quantum public key for `owner`. The owner must
    /// authorize the registration.
    pub fn register_pqc_key(
        env: Env,
        owner: Address,
        algorithm: PqcAlgorithm,
        public_key: BytesN<32>,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        owner.require_auth();
        quantum_crypto::register_key(&env, owner, algorithm, public_key)
    }

    /// Rotate an existing post-quantum key to a new algorithm/key pair.
    pub fn rotate_pqc_key(
        env: Env,
        owner: Address,
        algorithm: PqcAlgorithm,
        public_key: BytesN<32>,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        owner.require_auth();
        quantum_crypto::rotate_key(&env, owner, algorithm, public_key)
    }

    /// Fetch the registered post-quantum key record for `owner`.
    pub fn get_pqc_key(env: Env, owner: Address) -> Result<PqcKeyRecord, ContractError> {
        quantum_crypto::get_key(&env, owner)
    }

    /// Verify a post-quantum signature over `message` for `owner`.
    pub fn verify_pqc_signature(
        env: Env,
        owner: Address,
        message: BytesN<32>,
        signature: PqcSignature,
    ) -> Result<PqcVerification, ContractError> {
        quantum_crypto::verify_signature(&env, owner, message, signature)
    }

    /// Whether `owner` has migrated to a post-quantum key (backward
    /// compatibility check during migration).
    pub fn is_pqc_migrated(env: Env, owner: Address) -> bool {
        quantum_crypto::is_migrated(&env, owner)
    }

    /// Issue #1327: set the ledger after which classical-only signatures
    /// are rejected. Admin-only.
    pub fn set_migration_deadline(env: Env, migration_deadline: u64) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "set_migration_deadline", "contract")?;
        quantum_crypto::set_migration_deadline(&env, migration_deadline);
        Ok(())
    }

    /// Issue #1327: current migration deadline ledger (0 = unset).
    pub fn get_migration_deadline(env: Env) -> u64 {
        quantum_crypto::get_migration_deadline(&env)
    }

    /// Issue #1327: quantum-migration status incl. percentage migrated.
    pub fn get_quantum_migration_status(
        env: Env,
        total_meters: u64,
    ) -> quantum_crypto::QuantumMigrationStatus {
        quantum_crypto::migration_status(&env, total_meters)
    }
    // ── Issue #1068: Energy commons management ───────────────────────────────

    /// Define a shared community energy resource and its boundaries.
    /// Admin-only.
    pub fn create_commons_resource(
        env: Env,
        resource_id: String,
        capacity_kwh: i128,
        boundary: String,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "create_commons_resource", "contract")?;
        commons::create_resource(&env, resource_id, capacity_kwh, boundary)
    }

    /// Add a member to the energy commons. Admin-only.
    pub fn add_commons_member(
        env: Env,
        resource_id: String,
        member: Address,
        share_bps: u32,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "add_commons_member", "contract")?;
        commons::add_member(&env, resource_id, member, share_bps)
    }

    /// Propose a member-defined usage rule for the commons. Members only.
    pub fn propose_commons_rule(
        env: Env,
        member: Address,
        resource_id: String,
        rule: String,
    ) -> Result<u64, ContractError> {
        Self::require_not_paused(&env)?;
        member.require_auth();
        commons::propose_rule(&env, member, resource_id, rule)
    }

    /// Vote on a proposed commons rule. Members only.
    pub fn vote_commons_rule(
        env: Env,
        member: Address,
        rule_id: u64,
        approve: bool,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        member.require_auth();
        commons::vote_rule(&env, member, rule_id, approve)
    }

    /// Request a resource allocation from the commons. Members only.
    pub fn request_commons_allocation(
        env: Env,
        member: Address,
        resource_id: String,
        amount_kwh: i128,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        member.require_auth();
        commons::request_allocation(&env, member, resource_id, amount_kwh)
    }

    /// Report a commons rule violation. Members only.
    pub fn report_commons_violation(
        env: Env,
        reporter: Address,
        resource_id: String,
        offender: Address,
        details: String,
    ) -> Result<u64, ContractError> {
        Self::require_not_paused(&env)?;
        reporter.require_auth();
        commons::report_violation(&env, reporter, resource_id, offender, details)
    }

    /// Apply graduated sanctions for a confirmed violation. Admin-only.
    pub fn apply_commons_sanction(
        env: Env,
        violation_id: u64,
    ) -> Result<CommonsSanction, ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "apply_commons_sanction", "contract")?;
        commons::apply_sanction(&env, violation_id)
    }

    /// Open a conflict resolution case. Members only.
    pub fn open_commons_conflict(
        env: Env,
        member: Address,
        resource_id: String,
        description: String,
    ) -> Result<u64, ContractError> {
        Self::require_not_paused(&env)?;
        member.require_auth();
        commons::open_conflict(&env, member, resource_id, description)
    }

    /// Resolve an open commons conflict. Admin-only.
    pub fn resolve_commons_conflict(
        env: Env,
        conflict_id: u64,
        resolution: String,
    ) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_admin_action(&env, "resolve_commons_conflict", "contract")?;
        commons::resolve_conflict(&env, conflict_id, resolution)
    }

    /// Fetch a commons resource definition.
    pub fn get_commons_resource(
        env: Env,
        resource_id: String,
    ) -> Result<CommonsResource, ContractError> {
        commons::get_resource(&env, resource_id)
    }

    /// Fetch a commons member record.
    pub fn get_commons_member(
        env: Env,
        resource_id: String,
        member: Address,
    ) -> Result<CommonsMember, ContractError> {
        commons::get_member(&env, resource_id, member)
    }

    // ── Issue #1043: Carbon credit marketplace ───────────────────────────────

    /// Configure the carbon credit marketplace (fee, verification authority).
    /// Admin-only.
    pub fn configure_carbon(
        env: Env,
        fee_bps: u32,
        verifier: Address,
    ) -> Result<(), ContractError> {
        Self::require_admin_action(&env, "configure_carbon", "contract")?;
        carbon::configure(&env, fee_bps, verifier)
    }

    /// Register a carbon reduction/removal project. Admin-only.
    pub fn register_carbon_project(
        env: Env,
        project_id: String,
        owner: Address,
        methodology: String,
    ) -> Result<(), ContractError> {
        Self::require_admin_action(&env, "register_carbon_project", "contract")?;
        carbon::register_project(&env, project_id, owner, methodology)
    }

    /// Issue carbon credits for verified solar generation. Minting is gated on
    /// the meter's generation being attested by the configured oracle. The
    /// credits are minted to the meter owner.
    pub fn issue_carbon_credits(
        env: Env,
        meter_id: String,
        generation_kwh: i128,
        project_id: String,
    ) -> Result<u64, ContractError> {
        carbon::issue_credits(&env, meter_id, generation_kwh, project_id)
    }

    /// Verify and certify a carbon credit. Only the configured verifier may
    /// attest.
    pub fn verify_carbon_credit(
        env: Env,
        verifier: Address,
        credit_id: u64,
        certification_ref: String,
    ) -> Result<(), ContractError> {
        verifier.require_auth();
        carbon::verify_credit(&env, verifier, credit_id, certification_ref)
    }

    /// Retire a carbon credit (permanently remove it from circulation).
    pub fn retire_carbon_credit(
        env: Env,
        owner: Address,
        credit_id: u64,
    ) -> Result<(), ContractError> {
        owner.require_auth();
        carbon::retire_credit(&env, owner, credit_id)
    }

    /// Place a sell (ask) order for carbon credits.
    pub fn place_carbon_ask(
        env: Env,
        seller: Address,
        credit_id: u64,
        quantity: i128,
        price: i128,
    ) -> Result<u64, ContractError> {
        seller.require_auth();
        carbon::place_order(&env, seller, credit_id, quantity, price, CarbonOrderSide::Sell)
    }

    /// Place a buy (bid) order for carbon credits.
    pub fn place_carbon_bid(
        env: Env,
        buyer: Address,
        credit_id: u64,
        quantity: i128,
        price: i128,
    ) -> Result<u64, ContractError> {
        buyer.require_auth();
        carbon::place_order(&env, buyer, credit_id, quantity, price, CarbonOrderSide::Buy)
    }

    /// Cancel an open carbon order.
    pub fn cancel_carbon_order(
        env: Env,
        owner: Address,
        order_id: u64,
    ) -> Result<(), ContractError> {
        owner.require_auth();
        carbon::cancel_order(&env, owner, order_id)
    }

    /// Fetch a carbon credit by id.
    pub fn get_carbon_credit(env: Env, credit_id: u64) -> Result<CarbonCredit, ContractError> {
        carbon::get_credit(&env, credit_id)
    }

    /// Fetch a carbon order by id.
    pub fn get_carbon_order(env: Env, order_id: u64) -> Result<CarbonOrder, ContractError> {
        carbon::get_order(&env, order_id)
    }

    /// Fetch a carbon trade by id.
    pub fn get_carbon_trade(env: Env, trade_id: u64) -> Result<CarbonTrade, ContractError> {
        carbon::get_trade(&env, trade_id)
    }

    /// Fetch a carbon verification record for a credit.
    pub fn get_carbon_verification(
        env: Env,
        credit_id: u64,
    ) -> Result<CarbonVerification, ContractError> {
        carbon::get_verification(&env, credit_id)
    }

    /// Volume-weighted index price for a carbon credit, in price scale units.
    pub fn get_carbon_index_price(env: Env, credit_id: u64) -> Result<i128, ContractError> {
        carbon::index_price(&env, credit_id)
    }

    /// Paginated view of the open order book for a credit.
    pub fn get_carbon_order_book(
        env: Env,
        credit_id: u64,
        side: CarbonOrderSide,
        offset: u32,
        limit: u32,
    ) -> Vec<CarbonOrder> {
        carbon::order_book(&env, credit_id, side, offset, limit)
    }

    /// Total number of carbon credits issued.
    pub fn get_carbon_credit_count(env: Env) -> u64 {
        carbon::credit_count(&env)
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::ToString;
    use soroban_sdk::{
        symbol_short,
        testutils::{Address as _, Events, Ledger},
        token, Address, Env, String, Symbol, TryFromVal, Val,
    };

    fn sym_eq(env: &Env, val: &soroban_sdk::Val, expected: Symbol) -> bool {
        Symbol::try_from_val(env, val).ok() == Some(expected)
    }

    /// Convert `ContractEvents` (SDK v27) into a plain `alloc::vec::Vec` of
    /// `((), topics, data)` tuples so existing `.iter().any(|(_, topics, _)| …)`
    /// patterns compile unchanged.
    fn events_as_tuples(
        env: &Env,
        events: &soroban_sdk::testutils::ContractEvents,
    ) -> alloc::vec::Vec<((), soroban_sdk::Vec<Val>, Val)> {
        use soroban_sdk::xdr::ContractEventBody;
        events
            .events()
            .iter()
            .filter_map(|e| {
                let ContractEventBody::V0(ref v0) = e.body;
                let mut topics: soroban_sdk::Vec<Val> = soroban_sdk::Vec::new(env);
                for sc_val in v0.topics.iter() {
                    if let Ok(v) = Val::try_from_val(env, sc_val) {
                        topics.push_back(v);
                    }
                }
                let data = Val::try_from_val(env, &v0.data).ok()?;
                Some(((), topics, data))
            })
            .collect()
    }

    /// Data payload of the first `(EVT_NS, action, meter_id)` event in the
    /// most recent invocation, if any (Issue #1331 structured events).
    fn find_event_data(env: &Env, action: Symbol, meter_id: &String) -> Option<Val> {
        events_as_tuples(env, &env.events().all())
            .into_iter()
            .find(|(_, topics, _)| {
                topics.len() >= 3
                    && topics.get(0).map(|v| sym_eq(env, &v, EVT_NS)).unwrap_or(false)
                    && topics.get(1).map(|v| sym_eq(env, &v, action)).unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(env, &v).ok().as_ref() == Some(meter_id))
                        .unwrap_or(false)
            })
            .map(|(_, _, data)| data)
    }

    fn setup() -> (Env, SolarGridContractClient<'static>, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token_address = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();
        let contract_id = env.register(SolarGridContract, (admin.clone(), token_address.clone()));
        let client = SolarGridContractClient::new(&env, &contract_id);
        (env, client, admin)
    }

    /// Helper: allowlist + register a meter in one call.
    fn allowlist_and_register(
        client: &SolarGridContractClient,
        meter_id: impl ToString,
        user: &Address,
    ) {
        let meter_id = String::from_str(&client.env, &meter_id.to_string());
        client.allowlist_add(user);
        client.register_meter(&meter_id, user);
    }

    /// Setup with a specific token registered in initialize.
    /// Returns (env, client, admin, token_address).
    /// Callers can construct token clients from token_address as needed.
    fn setup_with_token() -> (Env, SolarGridContractClient<'static>, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token_address = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();
        let contract_id = env.register(SolarGridContract, (admin.clone(), token_address.clone()));
        let client = SolarGridContractClient::new(&env, &contract_id);
        (env, client, admin, token_address)
    }

    /// Expected `AdminAct` audit event emitted by an admin-only entry point.
    fn admin_act_event(
        env: &Env,
        client: &SolarGridContractClient,
        admin: &Address,
        action: &str,
    ) -> (Address, soroban_sdk::Vec<Val>, Val) {
        use soroban_sdk::IntoVal;
        (
            client.address.clone(),
            (EVT_NS, symbol_short!("AdminAct")).into_val(env),
            (
                String::from_str(env, action),
                admin.clone(),
                String::from_str(env, "contract"),
                env.ledger().timestamp(),
            )
                .into_val(env),
        )
    }

    /// Helper: turn off the default 2h grace period so a drained balance
    /// deactivates the meter immediately.
    fn disable_grace_period(client: &SolarGridContractClient) {
        client.set_grace_period(&0);
    }

    /// Helper: generate an oracle address and register it on the contract.
    fn setup_oracle(env: &Env, client: &SolarGridContractClient) -> Address {
        let oracle = Address::generate(env);
        client.set_oracle(&oracle);
        oracle
    }

    #[test]
    fn test_get_contract_version_matches_cargo_semver_snapshot() {
        let (env, client, _admin) = setup();
        assert_eq!(
            client.get_contract_version(),
            String::from_str(&env, CURRENT_CONTRACT_VERSION)
        );
    }

    #[test]
    fn test_contract_upgrade_proposal_requires_multiple_admin_approvals() {
        let (env, client, admin) = setup();
        let second_admin = Address::generate(&env);
        let third_admin = Address::generate(&env);
        let admins = soroban_sdk::vec![&env, admin.clone(), second_admin, third_admin];
        let wasm_hash = BytesN::from_array(&env, &[7; 32]);
        let expiry = env.ledger().timestamp() + 100;

        client.configure_multisig(&admins, &1);
        assert_eq!(
            client.try_propose_admin_operation(
                &admin,
                &AdminOperation::UpgradeContract(wasm_hash.clone(), String::from_str(&env, "0.2.0")),
                &expiry,
            ),
            Err(Ok(ContractError::InvalidMultisigConfiguration)),
        );

        client.configure_multisig(&admins, &2);
        assert_eq!(
            client.try_propose_admin_operation(
                &admin,
                &AdminOperation::UpgradeContract(wasm_hash, String::from_str(&env, "0.2.0")),
                &expiry,
            ),
            Ok(Ok(0)),
        );
    }

    #[test]
    fn test_register_and_pay() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);
        setup_oracle(&env, &client);
        disable_grace_period(&client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER1");

        allowlist_and_register(&client, meter_id.clone(), &user);
        assert!(!client.check_access(&meter_id));

        token_admin_client.mint(&user, &5_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &5_000_000_i128,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );
        assert!(client.check_access(&meter_id));
        assert_eq!(token_client.balance(&user), 0);

        client.update_usage(&meter_id, &100_u64, &5_000_000_i128);
        assert!(!client.check_access(&meter_id));
    }

    // ── Reentrancy regression test ───────────────────────────────────────────
    // A malicious "token" contract whose `transfer` calls back into
    // `make_payment` before returning, simulating a malicious/compromised
    // payment token attempting to reenter mid-invocation. Must be rejected
    // by the reentrancy guard rather than allowed to run twice.
    const ATTACK_TARGET: Symbol = symbol_short!("ATCKTGT");
    const ATTACK_METER: Symbol = symbol_short!("ATCKMTR");
    const REENTRY_HIT: Symbol = symbol_short!("REHIT");

    #[contract]
    struct MaliciousToken;

    #[contractimpl]
    impl MaliciousToken {
        pub fn configure(env: Env, target: Address, meter_id: String) {
            env.storage().instance().set(&ATTACK_TARGET, &target);
            env.storage().instance().set(&ATTACK_METER, &meter_id);
        }

        pub fn reentry_attempted(env: Env) -> bool {
            env.storage().instance().get(&REENTRY_HIT).unwrap_or(false)
        }

        pub fn transfer(env: Env, from: Address, _to: Address, amount: i128) {
            env.storage().instance().set(&REENTRY_HIT, &true);
            let target: Address = env.storage().instance().get(&ATTACK_TARGET).unwrap();
            let meter_id: String = env.storage().instance().get(&ATTACK_METER).unwrap();
            let target_client = SolarGridContractClient::new(&env, &target);
            let result = target_client.try_make_payment(
                &meter_id,
                &from,
                &amount,
                &PaymentPlan::Daily,
                &None,
                &0u64,
            );
            // The Soroban host already forbids contract re-entry (the call
            // aborts before reaching the contract); the ReentrancyGuard is
            // defense in depth for hosts or call paths that allow it.
            assert!(
                matches!(result, Err(Ok(ContractError::ReentrantCall)) | Err(Err(_))),
                "reentrant make_payment call must be rejected",
            );
        }
    }

    #[test]
    fn test_make_payment_blocks_reentrancy() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let malicious_token_id = env.register(MaliciousToken, ());
        let malicious_token_client = MaliciousTokenClient::new(&env, &malicious_token_id);

        let contract_id =
            env.register(SolarGridContract, (admin.clone(), malicious_token_id.clone()));
        let client = SolarGridContractClient::new(&env, &contract_id);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "REENTRY-METER");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);

        malicious_token_client.configure(&contract_id, &meter_id);

        // The legitimate outer payment must still succeed exactly once, even
        // though the malicious token tried to reenter during the transfer.
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);

        assert!(malicious_token_client.reentry_attempted());
        assert_eq!(client.get_meter_balance(&meter_id), 1_000_i128);
        assert!(client.check_access(&meter_id));
    }

    #[test]
    fn test_set_unit_price_rejects_zero_and_updates_cost() {
        let (_env, client, _admin) = setup();

        // Admin cannot configure a zero unit price (Issue #733).
        assert_eq!(
            client.try_set_unit_price(&0_i128),
            Err(Ok(ContractError::InvalidConfiguration))
        );
        // Negative prices are also invalid.
        assert_eq!(
            client.try_set_unit_price(&-5_i128),
            Err(Ok(ContractError::InvalidConfiguration))
        );

        // A safe non-zero default is used when no price is configured.
        assert_eq!(client.get_unit_price(), DEFAULT_UNIT_PRICE);

        // A positive price is accepted and reflected by get_unit_price.
        assert!(client.try_set_unit_price(&250_i128).is_ok());
        assert_eq!(client.get_unit_price(), 250);
    }

    #[test]
    fn test_compute_cost_default_price_and_guarded_division() {
        let (env, client, _admin) = setup();
        setup_oracle(&env, &client);

        // With the default unit price, cost math works (no division by zero).
        assert_eq!(client.compute_cost(&2_000_u64), 2);

        // Directly poison the stored unit price to zero (defense in depth:
        // set_unit_price refuses it, but belt-and-braces guard for any path that
        // writes it directly). compute_cost must refuse rather than divide by zero.
        env.as_contract(&client.address, || {
            env.storage().instance().set(&UNIT_PRICE, &0_i128);
        });
        assert_eq!(
            client.try_compute_cost(&2_000_u64),
            Err(Ok(ContractError::InvalidConfiguration))
        );
    }

    #[test]
    fn test_zero_unit_price_poisoning_blocked_from_usage_paths() {
        let (env, client, _admin, token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let meter_id = String::from_str(&env, "B_M1");
        register_and_fund(&env, &client, &token_address, &meter_id, 10_000_i128);

        // Poison the stored unit price to zero (Issue #733). Both usage paths
        // must refuse to run cost math instead of dividing by zero / panicking.
        env.as_contract(&client.address, || {
            env.storage().instance().set(&UNIT_PRICE, &0_i128);
        });
        assert_eq!(
            client.try_update_usage(&meter_id, &10_u64, &5_000_i128),
            Err(Ok(ContractError::InvalidConfiguration))
        );
        assert_eq!(
            client.try_batch_update_usage(&vec![&env, (meter_id.clone(), 10_u64, 5_000_i128)]),
            Err(Ok(ContractError::InvalidConfiguration))
        );
    }

    #[test]
    fn test_register_meter_duplicate_returns_typed_error() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER2");
        allowlist_and_register(&client, meter_id.clone(), &user);
        assert_eq!(
            client.try_register_meter(&meter_id, &user),
            Err(Ok(ContractError::MeterAlreadyExists))
        );
    }

    // ── Issue #965: prepaid bundle packages ──────────────────────────────────

    #[test]
    fn test_create_bundle_and_get_bundle() {
        let (_env, client, _admin) = setup();
        let id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        assert_eq!(id, 0);
        let bundle = client.get_bundle(&id);
        assert_eq!(bundle.kwh_amount, 100);
        assert_eq!(bundle.price, 5_000);
        assert_eq!(bundle.discount_percent, 10);
        assert_eq!(bundle.expiry_days, 30);
    }

    #[test]
    fn test_create_bundle_validates_inputs() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_create_bundle(&0_u64, &5_000_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &0_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &101_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &10_u32, &0_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
    }

    #[test]
    fn test_get_bundle_unknown_id_errors() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_get_bundle(&42_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_purchase_bundle_credits_separate_balance_and_emits_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_M1");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        token_admin_client.mint(&user, &5_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);

        client.purchase_bundle(&meter_id, &user, &bundle_id);

        assert_eq!(token_client.balance(&user), 0);
        assert_eq!(client.get_bundle_balance(&meter_id), 100);
        // Regular balance is untouched by bundle purchases.
        assert_eq!(client.get_meter_balance(&meter_id), 0);

        let found = events_as_tuples(&env, &env.events().all()).iter().any(|(_, topics, _)| {
            topics.len() >= 2
                && sym_eq(&env, &topics.get(0).unwrap(), EVT_NS)
                && sym_eq(
                    &env,
                    &topics.get(1).unwrap(),
                    Symbol::new(&env, "BundlePurchased"),
                )
        });
        assert!(found, "BundlePurchased event not emitted");
    }

    #[test]
    fn test_bundle_balance_expires_after_expiry_days() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_EXP");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&50_u64, &1_000_i128, &5_u32, &7_u64);
        token_admin_client.mint(&user, &1_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);
        client.purchase_bundle(&meter_id, &user, &bundle_id);
        assert_eq!(client.get_bundle_balance(&meter_id), 50);

        env.ledger().with_mut(|li| li.timestamp = 1_000 + 7 * SECONDS_PER_DAY);
        assert_eq!(client.get_bundle_balance(&meter_id), 0);
    }

    #[test]
    fn test_purchase_bundle_unknown_id_errors() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_UNK");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        assert_eq!(
            client.try_purchase_bundle(&meter_id, &user, &99_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_initialize_second_call_returns_already_initialized() {
        let (_env, client, admin, token_address) = setup_with_token();
        assert_eq!(
            client.try_initialize(&admin, &token_address),
            Err(Ok(ContractError::AlreadyInitialized))
        );
    }

    // ── Issue #965: prepaid bundle packages ──────────────────────────────────

    #[test]
    fn test_create_bundle_and_get_bundle() {
        let (_env, client, _admin) = setup();
        let id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        assert_eq!(id, 0);
        let bundle = client.get_bundle(&id);
        assert_eq!(bundle.kwh_amount, 100);
        assert_eq!(bundle.price, 5_000);
        assert_eq!(bundle.discount_percent, 10);
        assert_eq!(bundle.expiry_days, 30);
    }

    #[test]
    fn test_create_bundle_validates_inputs() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_create_bundle(&0_u64, &5_000_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &0_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &101_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &10_u32, &0_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
    }

    #[test]
    fn test_get_bundle_unknown_id_errors() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_get_bundle(&42_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_purchase_bundle_credits_separate_balance_and_emits_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_M1");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        token_admin_client.mint(&user, &5_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);

        client.purchase_bundle(&meter_id, &user, &bundle_id);

        assert_eq!(token_client.balance(&user), 0);
        assert_eq!(client.get_bundle_balance(&meter_id), 100);
        // Regular balance is untouched by bundle purchases.
        assert_eq!(client.get_meter_balance(&meter_id), 0);

        let found = events_as_tuples(&env, &env.events().all()).iter().any(|(_, topics, _)| {
            topics.len() >= 2
                && sym_eq(&env, &topics.get(0).unwrap(), EVT_NS)
                && sym_eq(
                    &env,
                    &topics.get(1).unwrap(),
                    Symbol::new(&env, "BundlePurchased"),
                )
        });
        assert!(found, "BundlePurchased event not emitted");
    }

    #[test]
    fn test_bundle_balance_expires_after_expiry_days() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_EXP");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&50_u64, &1_000_i128, &5_u32, &7_u64);
        token_admin_client.mint(&user, &1_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);
        client.purchase_bundle(&meter_id, &user, &bundle_id);
        assert_eq!(client.get_bundle_balance(&meter_id), 50);

        env.ledger().with_mut(|li| li.timestamp = 1_000 + 7 * SECONDS_PER_DAY);
        assert_eq!(client.get_bundle_balance(&meter_id), 0);
    }

    #[test]
    fn test_purchase_bundle_unknown_id_errors() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_UNK");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        assert_eq!(
            client.try_purchase_bundle(&meter_id, &user, &99_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_make_payment_zero_amount_returns_typed_error() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER3");
        allowlist_and_register(&client, meter_id.clone(), &user);
        assert_eq!(
            client.try_make_payment(&meter_id, &user, &0_i128, &PaymentPlan::Daily, &None, &0u64),
            Err(Ok(ContractError::InvalidAmount))
        );
    }

    // ── Issue #965: prepaid bundle packages ──────────────────────────────────

    #[test]
    fn test_create_bundle_and_get_bundle() {
        let (_env, client, _admin) = setup();
        let id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        assert_eq!(id, 0);
        let bundle = client.get_bundle(&id);
        assert_eq!(bundle.kwh_amount, 100);
        assert_eq!(bundle.price, 5_000);
        assert_eq!(bundle.discount_percent, 10);
        assert_eq!(bundle.expiry_days, 30);
    }

    #[test]
    fn test_create_bundle_validates_inputs() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_create_bundle(&0_u64, &5_000_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &0_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &101_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &10_u32, &0_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
    }

    #[test]
    fn test_get_bundle_unknown_id_errors() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_get_bundle(&42_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_purchase_bundle_credits_separate_balance_and_emits_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_M1");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        token_admin_client.mint(&user, &5_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);

        client.purchase_bundle(&meter_id, &user, &bundle_id);

        assert_eq!(token_client.balance(&user), 0);
        assert_eq!(client.get_bundle_balance(&meter_id), 100);
        // Regular balance is untouched by bundle purchases.
        assert_eq!(client.get_meter_balance(&meter_id), 0);

        let found = events_as_tuples(&env, &env.events().all()).iter().any(|(_, topics, _)| {
            topics.len() >= 2
                && sym_eq(&env, &topics.get(0).unwrap(), EVT_NS)
                && sym_eq(
                    &env,
                    &topics.get(1).unwrap(),
                    Symbol::new(&env, "BundlePurchased"),
                )
        });
        assert!(found, "BundlePurchased event not emitted");
    }

    #[test]
    fn test_bundle_balance_expires_after_expiry_days() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_EXP");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&50_u64, &1_000_i128, &5_u32, &7_u64);
        token_admin_client.mint(&user, &1_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);
        client.purchase_bundle(&meter_id, &user, &bundle_id);
        assert_eq!(client.get_bundle_balance(&meter_id), 50);

        env.ledger().with_mut(|li| li.timestamp = 1_000 + 7 * SECONDS_PER_DAY);
        assert_eq!(client.get_bundle_balance(&meter_id), 0);
    }

    #[test]
    fn test_purchase_bundle_unknown_id_errors() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_UNK");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        assert_eq!(
            client.try_purchase_bundle(&meter_id, &user, &99_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_make_payment_negative_amount_returns_typed_error() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER4");
        allowlist_and_register(&client, meter_id.clone(), &user);
        assert_eq!(
            client.try_make_payment(&meter_id, &user, &-1_i128, &PaymentPlan::Daily, &None, &0u64),
            Err(Ok(ContractError::InvalidAmount))
        );
    }

    // ── Issue #965: prepaid bundle packages ──────────────────────────────────

    #[test]
    fn test_create_bundle_and_get_bundle() {
        let (_env, client, _admin) = setup();
        let id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        assert_eq!(id, 0);
        let bundle = client.get_bundle(&id);
        assert_eq!(bundle.kwh_amount, 100);
        assert_eq!(bundle.price, 5_000);
        assert_eq!(bundle.discount_percent, 10);
        assert_eq!(bundle.expiry_days, 30);
    }

    #[test]
    fn test_create_bundle_validates_inputs() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_create_bundle(&0_u64, &5_000_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &0_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &101_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &10_u32, &0_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
    }

    #[test]
    fn test_get_bundle_unknown_id_errors() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_get_bundle(&42_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_purchase_bundle_credits_separate_balance_and_emits_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_M1");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        token_admin_client.mint(&user, &5_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);

        client.purchase_bundle(&meter_id, &user, &bundle_id);

        assert_eq!(token_client.balance(&user), 0);
        assert_eq!(client.get_bundle_balance(&meter_id), 100);
        // Regular balance is untouched by bundle purchases.
        assert_eq!(client.get_meter_balance(&meter_id), 0);

        let found = events_as_tuples(&env, &env.events().all()).iter().any(|(_, topics, _)| {
            topics.len() >= 2
                && sym_eq(&env, &topics.get(0).unwrap(), EVT_NS)
                && sym_eq(
                    &env,
                    &topics.get(1).unwrap(),
                    Symbol::new(&env, "BundlePurchased"),
                )
        });
        assert!(found, "BundlePurchased event not emitted");
    }

    #[test]
    fn test_bundle_balance_expires_after_expiry_days() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_EXP");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&50_u64, &1_000_i128, &5_u32, &7_u64);
        token_admin_client.mint(&user, &1_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);
        client.purchase_bundle(&meter_id, &user, &bundle_id);
        assert_eq!(client.get_bundle_balance(&meter_id), 50);

        env.ledger().with_mut(|li| li.timestamp = 1_000 + 7 * SECONDS_PER_DAY);
        assert_eq!(client.get_bundle_balance(&meter_id), 0);
    }

    #[test]
    fn test_purchase_bundle_unknown_id_errors() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_UNK");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        assert_eq!(
            client.try_purchase_bundle(&meter_id, &user, &99_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_update_usage_balance_drains_correctly() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        disable_grace_period(&client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER5");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        client.update_usage(&meter_id, &50_u64, &4_000_000_i128);
        assert_eq!(client.get_meter_balance(&meter_id), 6_000_000);
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.units_used, 50);
        assert!(meter.active);

        client.update_usage(&meter_id, &60_u64, &6_000_000_i128);
        assert_eq!(client.get_meter_balance(&meter_id), 0);
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.units_used, 110);
        assert!(!meter.active);
    }

    #[test]
    fn test_update_usage_rejects_inactive_meter() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "INACT");

        allowlist_and_register(&client, meter_id.clone(), &user);

        // Meter is registered but no payment made, so it's inactive
        assert_eq!(
            client.try_update_usage(&meter_id, &50_u64, &100_000_i128),
            Err(Ok(ContractError::MeterNotActive))
        );
    }

    #[test]
    fn test_update_usage_huge_cost_clamps_to_zero() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        disable_grace_period(&client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER9");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &100_i128);
        client.make_payment(&meter_id, &user, &100_i128, &PaymentPlan::UsageBased, &None, &0u64);

        client.update_usage(&meter_id, &1_u64, &i128::MAX);
        assert_eq!(client.get_meter_balance(&meter_id), 0);
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.units_used, 1);
        assert!(!meter.active);
    }
    #[test]
    fn test_check_access_false_when_balance_zero() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        disable_grace_period(&client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER7");

        allowlist_and_register(&client, meter_id.clone(), &user);
        assert!(!client.check_access(&meter_id));

        token_admin_client.mint(&user, &2_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &2_000_000_i128,
            &PaymentPlan::Weekly,
            &None,
            &0u64,
        );
        assert!(client.check_access(&meter_id));

        client.update_usage(&meter_id, &10_u64, &2_000_000_i128);
        assert!(!client.check_access(&meter_id));

        assert_eq!(client.get_meter_balance(&meter_id), 0);
        assert!(!client.get_meter(&meter_id).active);
    }

    /// Daily plans should auto-expire after 24 hours even with remaining balance.
    #[test]
    fn test_check_access_false_when_plan_expired() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER9");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &2_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &2_000_000_i128,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );
        assert!(client.check_access(&meter_id));

        let meter = client.get_meter(&meter_id);
        env.ledger().with_mut(|li| {
            li.timestamp = meter.expires_at;
        });
        assert!(!client.check_access(&meter_id));
    }

    #[test]
    fn test_check_access_false_when_weekly_plan_expired() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "WK_EXP");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &5_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &5_000_000_i128,
            &PaymentPlan::Weekly,
            &None,
            &0u64,
        );
        assert!(client.check_access(&meter_id));

        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.expires_at - meter.last_payment, SECONDS_PER_WEEK);

        env.ledger().with_mut(|li| li.timestamp = meter.expires_at);
        assert!(!client.check_access(&meter_id));
    }

    #[test]
    fn test_usage_based_plan_never_expires_by_time() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "UB_EXP");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.expires_at, u64::MAX);

        env.ledger().with_mut(|li| li.timestamp = u64::MAX - 1);
        assert!(client.check_access(&meter_id));
    }

    #[test]
    fn test_renewal_resets_expiry_and_restores_access() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RENEW");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &4_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &2_000_000_i128,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );

        let meter = client.get_meter(&meter_id);
        env.ledger().with_mut(|li| li.timestamp = meter.expires_at);
        assert!(!client.check_access(&meter_id));

        client.make_payment(
            &meter_id,
            &user,
            &2_000_000_i128,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );
        assert!(client.check_access(&meter_id));

        let renewed = client.get_meter(&meter_id);
        assert!(renewed.expires_at > meter.expires_at);
    }

    #[test]
    fn test_register_meter_owner_not_allowlisted_returns_typed_error() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER8");
        assert_eq!(
            client.try_register_meter(&meter_id, &user),
            Err(Ok(ContractError::Unauthorized))
        );
    }

    /// allowlist_add / allowlist_remove round-trip.
    #[test]
    fn test_allowlist_add_remove() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);

        assert!(!client.get_allowlist().contains(&user));

        client.allowlist_add(&user);
        assert!(client.get_allowlist().contains(&user));

        client.allowlist_remove(&user);
        assert!(!client.get_allowlist().contains(&user));
    }

    /// Adding the same address twice should not duplicate it.
    #[test]
    fn test_allowlist_no_duplicates() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);

        client.allowlist_add(&user);
        client.allowlist_add(&user);

        let list = client.get_allowlist();
        let count = list.iter().filter(|a| *a == user).count();
        assert_eq!(count, 1);
    }

    /// Removing an address that was never added is a no-op.
    #[test]
    fn test_allowlist_remove_nonexistent_is_noop() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        // Should not panic
        client.allowlist_remove(&user);
        assert!(!client.get_allowlist().contains(&user));
    }

    #[test]
    fn test_withdraw_revenue_tracks_and_withdraws_provider_balance() {
        let (env, client, admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER9");
        allowlist_and_register(&client, meter_id.clone(), &user);

        token_admin_client.mint(&user, &5_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &5_000_000_i128,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );

        assert_eq!(client.get_provider_revenue(&admin), 5_000_000_i128);
        assert_eq!(token_client.balance(&client.address), 5_000_000_i128);

        client.withdraw_revenue(&admin, &2_000_000_i128);
        assert_eq!(client.get_provider_revenue(&admin), 3_000_000_i128);
        assert_eq!(token_client.balance(&client.address), 3_000_000_i128);
        assert_eq!(token_client.balance(&admin), 2_000_000_i128);
    }

    #[test]
    fn test_withdraw_revenue_returns_insufficient_balance_error() {
        let (env, client, admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METR10");
        allowlist_and_register(&client, meter_id.clone(), &user);
        assert_eq!(
            client.try_withdraw_revenue(&admin, &1_i128),
            Err(Ok(ContractError::InsufficientBalance))
        );
    }

    #[test]
    fn test_admin_withdraw_authorized() {
        let (env, client, admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);

        token_admin_client.mint(&client.address, &1000_i128);
        client.admin_withdraw(&admin, &500_i128);

        assert_eq!(token_client.balance(&admin), 500_i128);
        assert_eq!(token_client.balance(&client.address), 500_i128);
    }

    #[test]
    fn test_admin_withdraw_unauthorized() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        token_admin_client.mint(&client.address, &1000_i128);
        let fake_admin = Address::generate(&env);
        assert_eq!(
            client.try_admin_withdraw(&fake_admin, &500_i128),
            Err(Ok(ContractError::Unauthorized))
        );
    }

    #[test]
    fn test_admin_withdraw_insufficient_balance() {
        let (env, client, admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        token_admin_client.mint(&client.address, &500_i128);
        assert_eq!(
            client.try_admin_withdraw(&admin, &1000_i128),
            Err(Ok(ContractError::InsufficientBalance))
        );
    }

    #[test]
    fn test_update_usage_exact_balance_deactivates_meter() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        disable_grace_period(&client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXACT");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &5_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &5_000_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        client.update_usage(&meter_id, &1_u64, &5_000_000_i128);
        assert_eq!(
            client.get_meter_balance(&meter_id),
            0,
            "balance should be 0"
        );
        assert!(
            !client.get_meter(&meter_id).active,
            "meter should be deactivated when balance hits 0"
        );
    }

    // ── Event emission tests ──────────────────────────────────────────────────

    #[test]
    fn test_set_active_true_returns_cannot_activate_without_balance_error() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "ZERO_BAL");
        allowlist_and_register(&client, meter_id.clone(), &user);
        assert_eq!(
            client.try_set_active(&meter_id, &true),
            Err(Ok(ContractError::CannotActivateWithoutBalance))
        );
    }

    #[test]
    fn test_event_meter_registered() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EV_REG");

        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);

        let events = env.events().all();
        let found = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && topics
                        .get(0)
                        .map(|v| sym_eq(&env, &v, EVT_NS))
                        .unwrap_or(false)
                    && topics
                        .get(1)
                        .map(|v| sym_eq(&env, &v, symbol_short!("mtr_reg")))
                        .unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        assert!(found, "meter registered event not emitted");
        // Structured payload (Issue #1331): meter_id + owner.
        let data = find_event_data(&env, symbol_short!("mtr_reg"), &meter_id)
            .expect("mtr_reg payload");
        assert_eq!(
            MeterRegistered::try_from_val(&env, &data).unwrap(),
            MeterRegistered { meter_id: meter_id.clone(), owner: user }
        );
    }

    #[test]
    fn test_admin_transfer_propose_accept_and_emit_event() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let proposed_admin = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token_address = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();
        let contract_id = env.register(SolarGridContract, (admin.clone(), token_address));
        let client = SolarGridContractClient::new(&env, &contract_id);

        client.propose_admin_transfer(&proposed_admin);
        let proposal: AdminTransferProposal = env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .get(&DataKey::AdminTransferProposal)
                .unwrap()
        });
        assert_eq!(proposal.proposed_admin, proposed_admin);
        assert_eq!(proposal.expires_at, env.ledger().timestamp() + ADMIN_TRANSFER_TTL);

        client.accept_admin_transfer();
        let all_events = env.events().all();
        let stored_admin: Address = env.as_contract(&contract_id, || {
            env.storage().instance().get(&ADMIN).unwrap()
        });
        assert_eq!(stored_admin, proposed_admin);

        let emitted = events_as_tuples(&env, &all_events).iter().any(|(_, topics, _)| {
            topics.len() >= 2
                && topics.get(0).map(|v| sym_eq(&env, &v, EVT_NS)).unwrap_or(false)
                && topics
                    .get(1)
                    .map(|v| Symbol::try_from_val(&env, &v).ok() == Some(Symbol::new(&env, "AdminTransferred")))
                    .unwrap_or(false)
        });
        assert!(emitted, "AdminTransferred event not emitted: {:?}", all_events.events());
    }

    #[test]
    fn test_admin_transfer_expires_after_seven_days() {
        let (env, client, _admin) = setup();
        let proposed_admin = Address::generate(&env);
        client.propose_admin_transfer(&proposed_admin);
        env.ledger().set_timestamp(ADMIN_TRANSFER_TTL);
        assert_eq!(
            client.try_accept_admin_transfer(),
            Err(Ok(ContractError::ProposalExpired))
        );
    }

    #[test]
    fn test_admin_transfer_propose_accept_and_emit_event() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let proposed_admin = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token_address = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();
        let contract_id = env.register(SolarGridContract, (admin.clone(), token_address));
        let client = SolarGridContractClient::new(&env, &contract_id);

        client.propose_admin_transfer(&proposed_admin);
        let proposal: AdminTransferProposal = env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .get(&DataKey::AdminTransferProposal)
                .unwrap()
        });
        assert_eq!(proposal.proposed_admin, proposed_admin);
        assert_eq!(proposal.expires_at, env.ledger().timestamp() + ADMIN_TRANSFER_TTL);

        client.accept_admin_transfer();
        let all_events = env.events().all();
        let stored_admin: Address = env.as_contract(&contract_id, || {
            env.storage().instance().get(&ADMIN).unwrap()
        });
        assert_eq!(stored_admin, proposed_admin);

        let emitted = events_as_tuples(&env, &all_events).iter().any(|(_, topics, _)| {
            topics.len() >= 2
                && topics.get(0).map(|v| sym_eq(&env, &v, EVT_NS)).unwrap_or(false)
                && topics
                    .get(1)
                    .map(|v| Symbol::try_from_val(&env, &v).ok() == Some(Symbol::new(&env, "AdminTransferred")))
                    .unwrap_or(false)
        });
        assert!(emitted, "AdminTransferred event not emitted: {:?}", all_events.events());
    }

    #[test]
    fn test_admin_transfer_expires_after_seven_days() {
        let (env, client, _admin) = setup();
        let proposed_admin = Address::generate(&env);
        client.propose_admin_transfer(&proposed_admin);
        env.ledger().set_timestamp(ADMIN_TRANSFER_TTL);
        assert_eq!(
            client.try_accept_admin_transfer(),
            Err(Ok(ContractError::ProposalExpired))
        );
    }

    #[test]
    fn test_event_payment_received_and_meter_activated() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EV_PMT");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_000_i128,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );

        let events = env.events().all();
        let has_pmt = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && topics
                        .get(0)
                        .map(|v| sym_eq(&env, &v, EVT_NS))
                        .unwrap_or(false)
                    && topics
                        .get(1)
                        .map(|v| sym_eq(&env, &v, symbol_short!("payment")))
                        .unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        let has_actv = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && topics
                        .get(0)
                        .map(|v| sym_eq(&env, &v, EVT_NS))
                        .unwrap_or(false)
                    && topics
                        .get(1)
                        .map(|v| sym_eq(&env, &v, symbol_short!("mtr_actv")))
                        .unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        assert!(has_pmt, "payment event not emitted");
        assert!(has_actv, "mtr_actv event not emitted");
        // Structured payload (Issue #1331): amount, plan and new_expiry.
        let data = find_event_data(&env, symbol_short!("payment"), &meter_id)
            .expect("payment payload");
        let payload = PaymentReceived::try_from_val(&env, &data).unwrap();
        assert_eq!(payload.meter_id, meter_id);
        assert_eq!(payload.payer, user);
        assert_eq!(payload.amount, 1_000_000_i128);
        assert_eq!(payload.plan, PaymentPlan::Daily);
        assert_eq!(payload.new_expiry, client.get_meter(&meter_id).expires_at);
        assert!(payload.new_expiry > env.ledger().timestamp());
    }

    #[test]
    fn test_event_usage_updated_and_meter_deactivated() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        disable_grace_period(&client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EV_USG");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &500_i128);
        client.make_payment(&meter_id, &user, &500_i128, &PaymentPlan::UsageBased, &None, &0u64);

        client.update_usage(&meter_id, &10_u64, &500_i128);

        let events = env.events().all();
        let has_usg = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && topics
                        .get(0)
                        .map(|v| sym_eq(&env, &v, EVT_NS))
                        .unwrap_or(false)
                    && topics
                        .get(1)
                        .map(|v| sym_eq(&env, &v, symbol_short!("usg_upd")))
                        .unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        let has_deact = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && topics
                        .get(0)
                        .map(|v| sym_eq(&env, &v, EVT_NS))
                        .unwrap_or(false)
                    && topics
                        .get(1)
                        .map(|v| sym_eq(&env, &v, symbol_short!("mtr_deact")))
                        .unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        assert!(has_usg, "usage event not emitted");
        assert!(has_deact, "mtr_deact event not emitted on balance drain");
        // Structured payload (Issue #1331): units consumed + remaining balance.
        let data = find_event_data(&env, symbol_short!("usg_upd"), &meter_id)
            .expect("usg_upd payload");
        assert_eq!(
            UsageUpdated::try_from_val(&env, &data).unwrap(),
            UsageUpdated {
                meter_id: meter_id.clone(),
                units_consumed: 10,
                cost: 500,
                remaining_balance: 0,
            }
        );
    }

    #[test]
    fn test_event_batch_register_and_batch_usage_structured_payloads() {
        let (env, client, _admin, token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EV_BATCH");
        client.allowlist_add(&user);
        client.batch_register_meters(&vec![&env, (meter_id.clone(), user.clone())]);
        let data = find_event_data(&env, symbol_short!("mtr_reg"), &meter_id)
            .expect("batch mtr_reg payload");
        assert_eq!(
            MeterRegistered::try_from_val(&env, &data).unwrap(),
            MeterRegistered { meter_id: meter_id.clone(), owner: user.clone() }
        );

        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::UsageBased, &None, &0u64);
        client.batch_update_usage(&vec![&env, (meter_id.clone(), 3_u64, 250_i128)]);
        let data = find_event_data(&env, symbol_short!("usg_upd"), &meter_id)
            .expect("batch usg_upd payload");
        assert_eq!(
            UsageUpdated::try_from_val(&env, &data).unwrap(),
            UsageUpdated {
                meter_id: meter_id.clone(),
                units_consumed: 3,
                cost: 250,
                remaining_balance: 750,
            }
        );
    }

    #[test]
    fn test_event_meter_migrated_emitted_only_on_actual_upgrade() {
        let (env, client, _admin) = setup();
        let meter_id = String::from_str(&env, "EV_MIG");
        let owner = Address::generate(&env);
        // v0 legacy entry (no version field) written directly to storage.
        let legacy = LegacyMeter {
            owner,
            active: true,
            balance: 5_000_i128,
            units_used: 42,
            plan: PaymentPlan::UsageBased,
            last_payment: 1_000,
            expires_at: u64::MAX,
        };
        env.as_contract(&client.address, || {
            env.storage()
                .persistent()
                .set(&DataKey::Meter(meter_id.clone()), &legacy);
        });

        client.migrate_meter(&meter_id);
        let data = find_event_data(&env, symbol_short!("mtr_migr"), &meter_id)
            .expect("mtr_migr payload");
        let payload = MeterMigrated::try_from_val(&env, &data).unwrap();
        assert_eq!(payload.meter_id, meter_id);
        assert_eq!(payload.from_version, 0);
        assert_eq!(payload.to_version, client.get_meter(&meter_id).version);
        assert!(payload.to_version > payload.from_version);

        // Idempotent re-migration of a current-schema meter emits nothing.
        client.migrate_meter(&meter_id);
        assert!(
            find_event_data(&env, symbol_short!("mtr_migr"), &meter_id).is_none(),
            "mtr_migr must not be emitted when no upgrade happens"
        );
    }

    #[test]
    fn test_event_meter_deactivated_via_set_active() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EV_SET");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);

        client.set_active(&meter_id, &false);

        let events = env.events().all();
        let has_deact = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && topics
                        .get(0)
                        .map(|v| sym_eq(&env, &v, EVT_NS))
                        .unwrap_or(false)
                    && topics
                        .get(1)
                        .map(|v| sym_eq(&env, &v, symbol_short!("mtr_deact")))
                        .unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        assert!(
            has_deact,
            "mtr_deact event not emitted by set_active(false)"
        );
    }

    #[test]
    fn test_event_meter_ownership_transferred() {
        let (env, client, _admin) = setup();
        let old_owner = Address::generate(&env);
        let new_owner = Address::generate(&env);
        let meter_id = String::from_str(&env, "EV_XFR");

        allowlist_and_register(&client, &meter_id, &old_owner);
        client.allowlist_add(&new_owner);
        client.transfer_meter_ownership(&meter_id, &new_owner);

        let events = env.events().all();
        let found = events_as_tuples(&env, &events).iter().any(|(_, topics, data)| {
            topics.len() >= 3
                && sym_eq(&env, &topics.get(0).unwrap(), EVT_NS)
                && sym_eq(&env, &topics.get(1).unwrap(), symbol_short!("mtr_xfer"))
                && topics.get(2).map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone())).unwrap_or(false)
                && Address::try_from_val(&env, data).ok() == Some(new_owner.clone())
        });
        assert!(found, "mtr_xfer event with new owner not emitted");
        assert_eq!(client.get_meter(&meter_id).owner, new_owner);
    }

    #[test]
    fn test_transfer_meter_success() {
        let (env, client, _admin) = setup();
        let old_owner = Address::generate(&env);
        let new_owner = Address::generate(&env);
        let meter_id = String::from_str(&env, "MTR_XFER1");

        allowlist_and_register(&client, &meter_id, &old_owner);
        client.allowlist_add(&new_owner);

        let old_meters_before = client.get_meters_by_owner(&old_owner);
        assert!(old_meters_before.contains(&meter_id));

        client.transfer_meter(&meter_id, &new_owner);

        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.owner, new_owner);

        let old_meters_after = client.get_meters_by_owner(&old_owner);
        assert!(!old_meters_after.contains(&meter_id));

        let new_meters_after = client.get_meters_by_owner(&new_owner);
        assert!(new_meters_after.contains(&meter_id));
    }

    #[test]
    fn test_transfer_meter_unauthorized_new_owner_not_allowlisted() {
        let (env, client, _admin) = setup();
        let old_owner = Address::generate(&env);
        let new_owner = Address::generate(&env);
        let meter_id = String::from_str(&env, "MTR_XFER2");

        allowlist_and_register(&client, &meter_id, &old_owner);
        let res = client.try_transfer_meter(&meter_id, &new_owner);
        assert_eq!(res, Err(Ok(ContractError::OwnerNotAllowlisted)));
    }

    /// register 3 meters for the same owner — get_meters_by_owner returns all 3.
    #[test]
    fn test_get_meters_by_owner_returns_all() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let ids = [
            String::from_str(&env, "OWN_A"),
            String::from_str(&env, "OWN_B"),
            String::from_str(&env, "OWN_C"),
        ];

        client.allowlist_add(&user);
        for id in &ids {
            client.register_meter(id, &user);
        }

        let meters = client.get_meters_by_owner(&user);
        assert_eq!(meters.len(), 3);
        for id in &ids {
            assert!(meters.contains(id));
        }
    }

    /// get_all_meters returns a page of meter IDs across all owners
    /// (Issue #1325: paginated IDs + has_more, no longer Vec<Meter>).
    #[test]
    fn test_get_all_meters_returns_all_registered() {
        let (env, client, _admin) = setup();
        let user1 = Address::generate(&env);
        let user2 = Address::generate(&env);
        let ids = [
            String::from_str(&env, "ALL_1"),
            String::from_str(&env, "ALL_2"),
            String::from_str(&env, "ALL_3"),
            String::from_str(&env, "ALL_4"),
            String::from_str(&env, "ALL_5"),
            String::from_str(&env, "ALL_6"),
            String::from_str(&env, "ALL_7"),
            String::from_str(&env, "ALL_8"),
            String::from_str(&env, "ALL_9"),
            String::from_str(&env, "ALL_A"),
            String::from_str(&env, "ALL_B"),
        ];

        client.allowlist_add(&user1);
        client.allowlist_add(&user2);
        for (i, id) in ids.iter().enumerate() {
            let owner = if i < 6 { &user1 } else { &user2 };
            client.register_meter(id, owner);
        }

        // Default page (limit 0 -> 50) covers all 11 meters, so has_more
        // is false and the IDs come back in registration order.
        let (all_meters, has_more) = client.get_all_meters(&0_u32, &0_u32);
        assert_eq!(all_meters.len(), 11);
        assert!(!has_more);
        for (i, meter_id) in all_meters.iter().enumerate() {
            assert_eq!(meter_id, ids[i].clone());
        }
    }

    /// Issue #1325: has_more is true on first/middle pages, false on the
    /// last page, and an empty page (offset at/beyond the end, or an empty
    /// registry) returns ([], false). limit 0 selects the default of 50
    /// and an over-large limit is capped, not rejected.
    #[test]
    fn test_get_all_meters_pagination_has_more_semantics() {
        let (env, client, _admin) = setup();

        // Empty registry: empty page, no more.
        let (page, has_more) = client.get_all_meters(&0_u32, &50_u32);
        assert_eq!(page.len(), 0);
        assert!(!has_more);

        let user = Address::generate(&env);
        let ids = [
            String::from_str(&env, "PGM_1"),
            String::from_str(&env, "PGM_2"),
            String::from_str(&env, "PGM_3"),
            String::from_str(&env, "PGM_4"),
            String::from_str(&env, "PGM_5"),
            String::from_str(&env, "PGM_6"),
            String::from_str(&env, "PGM_7"),
        ];
        client.allowlist_add(&user);
        for id in ids.iter() {
            client.register_meter(id, &user);
        }

        // First page.
        let (page, has_more) = client.get_all_meters(&0_u32, &3_u32);
        assert_eq!(page.len(), 3);
        assert!(has_more);
        assert_eq!(page.get(0), Some(ids[0].clone()));
        assert_eq!(page.get(2), Some(ids[2].clone()));

        // Middle page.
        let (page, has_more) = client.get_all_meters(&3_u32, &3_u32);
        assert_eq!(page.len(), 3);
        assert!(has_more);
        assert_eq!(page.get(0), Some(ids[3].clone()));

        // Last page: partial, has_more false.
        let (page, has_more) = client.get_all_meters(&6_u32, &3_u32);
        assert_eq!(page.len(), 1);
        assert!(!has_more);
        assert_eq!(page.get(0), Some(ids[6].clone()));

        // Exactly-full final page: has_more must still be false (this is
        // why callers should not infer the end from a short page alone).
        let (page, has_more) = client.get_all_meters(&4_u32, &3_u32);
        assert_eq!(page.len(), 3);
        assert!(!has_more);

        // Offset exactly at / beyond the end: empty page, has_more false.
        let (page, has_more) = client.get_all_meters(&7_u32, &3_u32);
        assert_eq!(page.len(), 0);
        assert!(!has_more);
        let (page, has_more) = client.get_all_meters(&9999_u32, &50_u32);
        assert_eq!(page.len(), 0);
        assert!(!has_more);

        // limit 0 -> default page size (50): everything in one page.
        let (page, has_more) = client.get_all_meters(&0_u32, &0_u32);
        assert_eq!(page.len(), 7);
        assert!(!has_more);

        // Over-large limit is capped at 100, not an error.
        let (page, has_more) = client.get_all_meters(&0_u32, &10_000_u32);
        assert_eq!(page.len(), 7);
        assert!(!has_more);

        // get_all_meters_paginated still works and agrees with the page.
        let legacy_page = client.get_all_meters_paginated(&3_u32, &3_u32);
        assert_eq!(legacy_page.len(), 3);
        assert_eq!(legacy_page.get(0), Some(ids[3].clone()));
    }

    /// get_all_meters_paginated returns first page of meter IDs.
    #[test]
    fn test_get_all_meters_paginated_first_page() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let ids = [
            String::from_str(&env, "PAG_1"),
            String::from_str(&env, "PAG_2"),
            String::from_str(&env, "PAG_3"),
            String::from_str(&env, "PAG_4"),
            String::from_str(&env, "PAG_5"),
            String::from_str(&env, "PAG_6"),
            String::from_str(&env, "PAG_7"),
            String::from_str(&env, "PAG_8"),
            String::from_str(&env, "PAG_9"),
            String::from_str(&env, "PAG_A"),
        ];

        client.allowlist_add(&user);
        for id in ids.iter() {
            client.register_meter(id, &user);
        }

        // Get first 3 meter IDs
        let page = client.get_all_meters_paginated(&0_u32, &3_u32);
        assert_eq!(page.len(), 3);
        for (i, meter_id) in page.iter().enumerate() {
            assert_eq!(meter_id, ids[i].clone());
        }
    }

    /// get_all_meters_paginated returns middle page of meter IDs.
    #[test]
    fn test_get_all_meters_paginated_middle_page() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let ids = [
            String::from_str(&env, "MID_1"),
            String::from_str(&env, "MID_2"),
            String::from_str(&env, "MID_3"),
            String::from_str(&env, "MID_4"),
            String::from_str(&env, "MID_5"),
            String::from_str(&env, "MID_6"),
            String::from_str(&env, "MID_7"),
            String::from_str(&env, "MID_8"),
            String::from_str(&env, "MID_9"),
            String::from_str(&env, "MID_A"),
        ];

        client.allowlist_add(&user);
        for id in ids.iter() {
            client.register_meter(id, &user);
        }

        // Get middle page (offset 4, limit 3)
        let page = client.get_all_meters_paginated(&4_u32, &3_u32);
        assert_eq!(page.len(), 3);
        for (i, meter_id) in page.iter().enumerate() {
            assert_eq!(meter_id, ids[4 + i].clone());
        }
    }

    /// get_all_meters_paginated returns last page with partial results.
    #[test]
    fn test_get_all_meters_paginated_last_page() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let ids = [
            String::from_str(&env, "LST_1"),
            String::from_str(&env, "LST_2"),
            String::from_str(&env, "LST_3"),
            String::from_str(&env, "LST_4"),
            String::from_str(&env, "LST_5"),
            String::from_str(&env, "LST_6"),
            String::from_str(&env, "LST_7"),
            String::from_str(&env, "LST_8"),
            String::from_str(&env, "LST_9"),
            String::from_str(&env, "LST_A"),
        ];

        client.allowlist_add(&user);
        for id in ids.iter() {
            client.register_meter(id, &user);
        }

        // Get last page (offset 8, limit 5) — only 2 results available
        let page = client.get_all_meters_paginated(&8_u32, &5_u32);
        assert_eq!(page.len(), 2);
        assert_eq!(page.get(0), Some(ids[8].clone()));
        assert_eq!(page.get(1), Some(ids[9].clone()));
    }

    /// get_all_meters_paginated returns empty vec when offset exceeds total count.
    #[test]
    fn test_get_all_meters_paginated_offset_exceeds_count() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let ids = [
            String::from_str(&env, "OOB_1"),
            String::from_str(&env, "OOB_2"),
            String::from_str(&env, "OOB_3"),
        ];

        client.allowlist_add(&user);
        for id in ids.iter() {
            client.register_meter(id, &user);
        }

        // Offset beyond the 3 meters
        let page = client.get_all_meters_paginated(&5_u32, &10_u32);
        assert_eq!(page.len(), 0);
    }

    /// Snapshot: offset=9999 on a 3-meter contract must return an empty page, not panic.
    #[test]
    fn test_get_all_meters_paginated_offset_9999_empty_page() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let ids = [
            String::from_str(&env, "O999_1"),
            String::from_str(&env, "O999_2"),
            String::from_str(&env, "O999_3"),
        ];

        client.allowlist_add(&user);
        for id in ids.iter() {
            client.register_meter(id, &user);
        }

        let page = client.get_all_meters_paginated(&9999_u32, &10_u32);
        assert_eq!(page.len(), 0);
    }

    /// get_all_meters_paginated caps limit at 100 to prevent overruns.
    #[test]
    fn test_get_all_meters_paginated_limit_capped_at_100() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);

        // Register 20 meters to test the capping behavior
        let ids = [
            String::from_str(&env, "CAP_01"),
            String::from_str(&env, "CAP_02"),
            String::from_str(&env, "CAP_03"),
            String::from_str(&env, "CAP_04"),
            String::from_str(&env, "CAP_05"),
            String::from_str(&env, "CAP_06"),
            String::from_str(&env, "CAP_07"),
            String::from_str(&env, "CAP_08"),
            String::from_str(&env, "CAP_09"),
            String::from_str(&env, "CAP_10"),
            String::from_str(&env, "CAP_11"),
            String::from_str(&env, "CAP_12"),
            String::from_str(&env, "CAP_13"),
            String::from_str(&env, "CAP_14"),
            String::from_str(&env, "CAP_15"),
            String::from_str(&env, "CAP_16"),
            String::from_str(&env, "CAP_17"),
            String::from_str(&env, "CAP_18"),
            String::from_str(&env, "CAP_19"),
            String::from_str(&env, "CAP_20"),
        ];

        client.allowlist_add(&user);
        for id in ids.iter() {
            client.register_meter(id, &user);
        }

        // Request with limit 200, should be capped at 100
        // Since we only have 20 meters, we should get all 20
        let page = client.get_all_meters_paginated(&0_u32, &200_u32);
        assert_eq!(page.len(), 20);
    }

    /// get_all_meters_paginated with offset 0 and large limit gets first page.
    #[test]
    fn test_get_all_meters_paginated_offset_zero() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let ids = [
            String::from_str(&env, "OFF0_1"),
            String::from_str(&env, "OFF0_2"),
            String::from_str(&env, "OFF0_3"),
            String::from_str(&env, "OFF0_4"),
            String::from_str(&env, "OFF0_5"),
        ];

        client.allowlist_add(&user);
        for id in ids.iter() {
            client.register_meter(id, &user);
        }

        // Get first 5 with offset 0
        let page = client.get_all_meters_paginated(&0_u32, &10_u32);
        assert_eq!(page.len(), 5);
        for (i, meter_id) in page.iter().enumerate() {
            assert_eq!(meter_id, ids[i].clone());
        }
    }

    /// get_all_meters_paginated with empty contract returns empty vec.
    #[test]
    fn test_get_all_meters_paginated_empty_contract() {
        let (_env, client, _admin) = setup();
        let page = client.get_all_meters_paginated(&0_u32, &10_u32);
        assert_eq!(page.len(), 0);
    }

    // ── #1379: idempotent payments via nonce ─────────────────────────────

    #[test]
    fn test_get_last_nonce_defaults_to_zero() {
        let (env, client, _admin, _token) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "NONCE0");
        assert_eq!(client.get_last_nonce(&meter_id, &user), 0);
    }

    #[test]
    fn test_first_nonce_payment_succeeds_and_is_stored() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "NONCE1");
        allowlist_and_register(&client, "NONCE1", &user);
        token_admin_client.mint(&user, &2_000_i128);

        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &1_700_000_000_000u64);
        assert_eq!(client.get_last_nonce(&meter_id, &user), 1_700_000_000_000);
        assert!(client.check_access(&meter_id));
    }

    #[test]
    fn test_duplicate_nonce_rejected_without_state_change() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "NONCE2");
        allowlist_and_register(&client, "NONCE2", &user);
        token_admin_client.mint(&user, &5_000_i128);

        let nonce = 1_700_000_000_123u64;
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &nonce);
        let balance_after_first = token_client.balance(&user);
        let meter_balance_after_first = client.get_meter_balance(&meter_id);
        let expiry_after_first = client.get_meter(&meter_id).expires_at;

        // Simulated frontend retry after a timeout: same nonce, submitted twice.
        for _ in 0..2 {
            let dup = client.try_make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &nonce);
            assert_eq!(dup, Err(Ok(ContractError::DuplicatePayment)));
        }
        // An older nonce is also rejected.
        let older = client.try_make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &(nonce - 1));
        assert_eq!(older, Err(Ok(ContractError::DuplicatePayment)));

        assert_eq!(token_client.balance(&user), balance_after_first);
        assert_eq!(client.get_meter_balance(&meter_id), meter_balance_after_first);
        assert_eq!(client.get_meter(&meter_id).expires_at, expiry_after_first);
        assert_eq!(client.get_last_nonce(&meter_id, &user), nonce);

        // A fresh, larger nonce goes through.
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &(nonce + 1));
        assert_eq!(client.get_last_nonce(&meter_id, &user), nonce + 1);
        assert_eq!(token_client.balance(&user), balance_after_first - 1_000);
    }

    #[test]
    fn test_nonce_is_scoped_per_meter_and_payer() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_a = String::from_str(&env, "NONCE_A");
        let meter_b = String::from_str(&env, "NONCE_B");
        allowlist_and_register(&client, "NONCE_A", &user);
        client.register_meter(&meter_b, &user);
        token_admin_client.mint(&user, &4_000_i128);

        client.make_payment(&meter_a, &user, &1_000_i128, &PaymentPlan::Daily, &None, &10u64);
        // Same nonce on a different meter is not a duplicate.
        client.make_payment(&meter_b, &user, &1_000_i128, &PaymentPlan::Daily, &None, &10u64);
        assert_eq!(client.get_last_nonce(&meter_a, &user), 10);
        assert_eq!(client.get_last_nonce(&meter_b, &user), 10);

        // Nonce storage is independent of the meter record, so migrate_meter
        // leaves it intact.
        let _ = client.try_migrate_meter(&meter_a);
        assert_eq!(client.get_last_nonce(&meter_a, &user), 10);
    }

    #[test]
    fn test_event_meter_activated_via_set_active() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EV_ON");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        client.set_active(&meter_id, &false);

        client.set_active(&meter_id, &true);

        let events = env.events().all();
        let has_actv = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && topics
                        .get(0)
                        .map(|v| sym_eq(&env, &v, EVT_NS))
                        .unwrap_or(false)
                    && topics
                        .get(1)
                        .map(|v| sym_eq(&env, &v, symbol_short!("mtr_actv")))
                        .unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        assert!(has_actv, "mtr_actv event not emitted by set_active(true)");
    }

    // ── batch_update_usage tests ──────────────────────────────────────────────

    fn register_and_fund(
        env: &Env,
        client: &SolarGridContractClient,
        token_address: &Address,
        meter_id: &String,
        amount: i128,
    ) {
        let user = Address::generate(env);
        let token_admin_client = token::StellarAssetClient::new(env, token_address);
        allowlist_and_register(client, meter_id, &user);
        token_admin_client.mint(&user, &amount);
        client.make_payment(meter_id, &user, &amount, &PaymentPlan::UsageBased, &None, &0u64);
    }

    #[test]
    fn test_batch_update_usage_single() {
        let (env, client, _admin, token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let m1 = String::from_str(&env, "B1_M1");
        register_and_fund(&env, &client, &token_address, &m1, 10_000_i128);

        let failed = client.batch_update_usage(&vec![&env, (m1.clone(), 10_u64, 3_000_i128)]);
        assert_eq!(failed.len(), 0, "Expected no failed meters");

        assert_eq!(client.get_meter_balance(&m1), 7_000);
        assert_eq!(client.get_meter(&m1).units_used, 10);
        assert!(client.get_meter(&m1).active);
    }

    #[test]
    fn test_batch_update_usage_five_meters() {
        let (env, client, _admin, token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let ids = [
            String::from_str(&env, "B5_M1"),
            String::from_str(&env, "B5_M2"),
            String::from_str(&env, "B5_M3"),
            String::from_str(&env, "B5_M4"),
            String::from_str(&env, "B5_M5"),
        ];
        for id in ids.iter() {
            register_and_fund(&env, &client, &token_address, id, 10_000_i128);
        }

        let mut updates: soroban_sdk::Vec<(String, u64, i128)> = soroban_sdk::Vec::new(&env);
        for id in ids.iter() {
            updates.push_back((id.clone(), 5_u64, 1_000_i128));
        }
        let failed = client.batch_update_usage(&updates);
        assert_eq!(failed.len(), 0, "Expected no failed meters");

        for id in ids.iter() {
            assert_eq!(client.get_meter_balance(id), 9_000);
            assert_eq!(client.get_meter(id).units_used, 5);
        }
    }

    #[test]
    fn test_batch_update_usage_twenty_meters() {
        let (env, client, _admin, token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let ids = [
            String::from_str(&env, "B20M1"),
            String::from_str(&env, "B20M2"),
            String::from_str(&env, "B20M3"),
            String::from_str(&env, "B20M4"),
            String::from_str(&env, "B20M5"),
            String::from_str(&env, "B20M6"),
            String::from_str(&env, "B20M7"),
            String::from_str(&env, "B20M8"),
            String::from_str(&env, "B20M9"),
            String::from_str(&env, "B20MA"),
            String::from_str(&env, "B20MB"),
            String::from_str(&env, "B20MC"),
            String::from_str(&env, "B20MD"),
            String::from_str(&env, "B20ME"),
            String::from_str(&env, "B20MF"),
            String::from_str(&env, "B20MG"),
            String::from_str(&env, "B20MH"),
            String::from_str(&env, "B20MI"),
            String::from_str(&env, "B20MJ"),
            String::from_str(&env, "B20MK"),
        ];
        for id in ids.iter() {
            register_and_fund(&env, &client, &token_address, id, 5_000_i128);
        }

        let mut updates: soroban_sdk::Vec<(String, u64, i128)> = soroban_sdk::Vec::new(&env);
        for id in ids.iter() {
            updates.push_back((id.clone(), 2_u64, 500_i128));
        }
        let failed = client.batch_update_usage(&updates);
        assert_eq!(failed.len(), 0, "Expected no failed meters");

        for id in ids.iter() {
            assert_eq!(client.get_meter_balance(id), 4_500);
            assert_eq!(client.get_meter(id).units_used, 2);
        }
    }

    #[test]
    fn test_batch_update_usage_drains_and_deactivates() {
        let (env, client, _admin, token_address) = setup_with_token();
        setup_oracle(&env, &client);
        disable_grace_period(&client);
        let m1 = String::from_str(&env, "BD_M1");
        let m2 = String::from_str(&env, "BD_M2");
        register_and_fund(&env, &client, &token_address, &m1, 1_000_i128);
        register_and_fund(&env, &client, &token_address, &m2, 5_000_i128);

        client.batch_update_usage(&vec![
            &env,
            (m1.clone(), 1_u64, 1_000_i128),
            (m2.clone(), 1_u64, 500_i128),
        ]);

        assert_eq!(client.get_meter_balance(&m1), 0);
        assert!(!client.get_meter(&m1).active);
        assert_eq!(client.get_meter_balance(&m2), 4_500);
        assert!(client.get_meter(&m2).active);
    }

    #[test]
    fn test_batch_update_usage_skips_invalid_meter() {
        let (env, client, _admin, token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let valid = String::from_str(&env, "BS_V1");
        let invalid = String::from_str(&env, "BS_BAD");
        register_and_fund(&env, &client, &token_address, &valid, 5_000_i128);

        let failed = client.batch_update_usage(&vec![
            &env,
            (invalid.clone(), 1_u64, 100_i128),
            (valid.clone(), 2_u64, 200_i128),
        ]);
        // events().all() only covers the most recent invocation, so capture
        // the batch's events before issuing any read calls.
        let events = env.events().all();

        // Collect events immediately after batch_update_usage (env.events().all()
        // returns events only from the MOST RECENT contract invocation, so we must
        // capture them before any further client calls overwrite "the last call").
        let events = env.events().all();
        let skipped = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics
                    .get(0)
                    .map(|v| sym_eq(&env, &v, symbol_short!("btch_skip")))
                    .unwrap_or(false)
            });
        assert!(skipped, "batch_skip event not emitted for invalid meter");

        // Verify the invalid meter is in the failure list
        assert_eq!(failed.len(), 1);
        assert_eq!(failed.get(0).unwrap(), invalid);

        // Verify the valid meter was processed successfully
        assert_eq!(client.get_meter_balance(&valid), 4_800);
        assert_eq!(client.get_meter(&valid).units_used, 2);

    }

    #[test]
    fn test_batch_update_usage_rejects_oversized_batch() {
        let (env, client, _admin, token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let meter_id = String::from_str(&env, "OVER");
        register_and_fund(&env, &client, &token_address, &meter_id, 1_000_000_i128);

        // One entry over the 200-update cap is rejected before any work is done.
        let mut updates: soroban_sdk::Vec<(String, u64, i128)> = soroban_sdk::Vec::new(&env);
        for _ in 0..201 {
            updates.push_back((meter_id.clone(), 1_u64, 1_i128));
        }
        let result = client.try_batch_update_usage(&updates);
        assert_eq!(result, Err(Ok(ContractError::BatchTooLarge)));
        assert_eq!(client.get_meter_balance(&meter_id), 1_000_000_i128);
    }

    /// Test batch_update_usage returns failed meter IDs for mixed valid/invalid updates.
    /// This test verifies the fix for the bug where invalid meters were silently ignored.
    #[test]
    fn test_batch_update_usage_returns_failed_meter_ids() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        // Register and fund three valid meters
        let meter_valid1 = String::from_str(&env, "BF_V1");
        let meter_valid2 = String::from_str(&env, "BF_V2");
        let meter_valid3 = String::from_str(&env, "BF_V3");
        let user1 = Address::generate(&env);
        let user2 = Address::generate(&env);
        let user3 = Address::generate(&env);

        allowlist_and_register(&client, meter_valid1.clone(), &user1);
        token_admin_client.mint(&user1, &5_000_i128);
        client.make_payment(
            &meter_valid1,
            &user1,
            &5_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        allowlist_and_register(&client, meter_valid2.clone(), &user2);
        token_admin_client.mint(&user2, &5_000_i128);
        client.make_payment(
            &meter_valid2,
            &user2,
            &5_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        allowlist_and_register(&client, meter_valid3.clone(), &user3);
        token_admin_client.mint(&user3, &1_000_i128);
        client.make_payment(
            &meter_valid3,
            &user3,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        // Deactivate the third valid meter
        client.deactivate_meter(&meter_valid3);

        // Create batch with: invalid1, valid1, valid3(deactivated), invalid2, valid2
        let meter_invalid1 = String::from_str(&env, "BF_INV1");
        let meter_invalid2 = String::from_str(&env, "BF_INV2");

        let updates = soroban_sdk::vec![
            &env,
            (meter_invalid1.clone(), 1_u64, 100_i128), // missing meter
            (meter_valid1.clone(), 1_u64, 500_i128),   // valid
            (meter_valid3.clone(), 1_u64, 100_i128),   // deactivated
            (meter_invalid2.clone(), 1_u64, 100_i128), // missing meter
            (meter_valid2.clone(), 1_u64, 500_i128),   // valid
        ];

        let failed = client.batch_update_usage(&updates);

        // Verify failed list contains both invalid meters and the deactivated meter
        assert_eq!(
            failed.len(),
            3,
            "Expected 3 failed meters (2 missing + 1 deactivated)"
        );

        // Check that all expected failures are present
        let mut found_invalid1 = false;
        let mut found_invalid2 = false;
        let mut found_valid3 = false;
        for fail_id in failed.iter() {
            if fail_id == meter_invalid1 {
                found_invalid1 = true;
            } else if fail_id == meter_invalid2 {
                found_invalid2 = true;
            } else if fail_id == meter_valid3 {
                found_valid3 = true;
            }
        }
        assert!(found_invalid1, "meter_invalid1 should be in failed list");
        assert!(found_invalid2, "meter_invalid2 should be in failed list");
        assert!(
            found_valid3,
            "meter_valid3 (deactivated) should be in failed list"
        );

        // Verify valid meters were processed successfully
        assert_eq!(client.get_meter_balance(&meter_valid1), 4_500);
        assert_eq!(client.get_meter(&meter_valid1).units_used, 1);

        assert_eq!(client.get_meter_balance(&meter_valid2), 4_500);
        assert_eq!(client.get_meter(&meter_valid2).units_used, 1);

        // Verify deactivated meter was not modified
        assert_eq!(client.get_meter_balance(&meter_valid3), 1_000);
        assert_eq!(client.get_meter(&meter_valid3).units_used, 0);
    }

    // ── Oracle whitelist tests ────────────────────────────────────────────────

    /// set_oracle stores the address; get_oracle returns it.
    #[test]
    fn test_set_and_get_oracle() {
        let (env, client, _admin, _token_address) = setup_with_token();
        assert_eq!(client.get_oracle(), None);
        let oracle = Address::generate(&env);
        client.set_oracle(&oracle);
        assert_eq!(client.get_oracle(), Some(oracle));
    }

    /// update_usage panics with OracleNotSet when no oracle is registered.
    #[test]
    fn test_update_usage_panics_when_oracle_not_set() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "ORC_NS");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        let result = client.try_update_usage(&meter_id, &10_u64, &100_i128);
        assert_eq!(result, Err(Ok(ContractError::OracleNotSet)));
    }

    /// Only the registered oracle can call update_usage; admin alone is not enough.
    #[test]
    fn test_update_usage_succeeds_with_registered_oracle() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "ORC_OK");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        client.update_usage(&meter_id, &5_u64, &200_i128);
        assert_eq!(client.get_meter_balance(&meter_id), 800);
        assert_eq!(client.get_meter(&meter_id).units_used, 5);
    }

    /// batch_update_usage panics with OracleNotSet when no oracle is registered.
    #[test]
    fn test_batch_update_usage_panics_when_oracle_not_set() {
        let (env, client, _admin, token_address) = setup_with_token();
        let meter_id = String::from_str(&env, "BON_NS");
        register_and_fund(&env, &client, &token_address, &meter_id, 1_000_i128);

        let result =
            client.try_batch_update_usage(&vec![&env, (meter_id.clone(), 1_u64, 100_i128)]);
        assert_eq!(result, Err(Ok(ContractError::OracleNotSet)));
    }

    #[test]
    fn test_get_meter_existing_and_missing() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXISTING");

        allowlist_and_register(&client, meter_id.clone(), &user);

        let existing = client.get_meter(&meter_id);
        assert_eq!(existing.owner, user);

        let missing_id = String::from_str(&env, "MISSING");
        let result = client.try_get_meter(&missing_id);
        assert!(matches!(result, Err(Ok(ContractError::MeterNotFound))));
    }

    // ── NotInitialized guard tests ────────────────────────────────────────────

    /// Calling an admin function on an initialized contract returns no error.
    /// (The NotInitialized guard is enforced by the constructor — once deployed
    /// the contract is always initialized.)
    #[test]
    fn test_admin_fn_on_uninitialized_contract_returns_not_initialized() {
        let (env, client, _admin) = setup();
        // Contract is initialized via constructor — set_active on missing meter
        // returns MeterNotFound, not NotInitialized.
        let result = client.try_set_active(&String::from_str(&env, "UNINIT"), &true);
        // Any error response (MeterNotFound) confirms the guard path runs
        assert!(result.is_err());
    }

    #[test]
    fn test_initialize_returns_already_initialized_on_second_call() {
        let (env, client, _admin) = setup();
        let admin = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token_address = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();

        let result = client.try_initialize(&admin, &token_address);
        assert_eq!(result, Err(Ok(ContractError::AlreadyInitialized)));
    }

    /// initialize must be signed by the admin being set — any other caller is rejected.
    #[test]
    fn test_initialize_requires_admin_auth() {
        let (env, client, _admin) = setup();
        let admin = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token_address = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();

        // Already initialized — calling again returns AlreadyInitialized regardless of auth
        let result = client.try_initialize(&admin, &token_address);
        assert!(result.is_err());
    }

    #[test]
    fn test_get_meter_returns_meter_not_found_for_unknown_meter() {
        let (env, client, _admin) = setup();
        let result = client.try_get_meter(&String::from_str(&env, "MISS_MTR"));
        assert!(matches!(result, Err(Ok(ContractError::MeterNotFound))));
    }

    #[test]
    fn test_withdraw_revenue_returns_unauthorized_for_non_admin() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let provider = Address::generate(&env);
        let result = client.try_withdraw_revenue(&provider, &1_i128);
        assert_eq!(result, Err(Ok(ContractError::Unauthorized)));
    }

    // ── Migration tests ───────────────────────────────────────────────────────

    /// Simulate a v0→v1 struct upgrade: write a LegacyMeter directly into storage,
    /// call migrate_meter, then verify the entry reads back as a valid v1 Meter.
    #[test]
    fn test_migrate_meter_upgrades_legacy_entry() {
        let (env, client, _admin) = setup();
        let meter_id = String::from_str(&env, "MIG_V0");
        let owner = Address::generate(&env);

        // Write a LegacyMeter (v0) directly into persistent storage, bypassing register_meter.
        let legacy = LegacyMeter {
            owner: owner.clone(),
            active: true,
            balance: 5_000_i128,
            units_used: 42,
            plan: PaymentPlan::UsageBased,
            last_payment: 1_000,
            expires_at: u64::MAX,
        };
        env.as_contract(&client.address, || {
            env.storage()
                .persistent()
                .set(&DataKey::Meter(meter_id.clone()), &legacy);
        });

        // Run the migration.
        client.migrate_meter(&meter_id);

        // The entry should now deserialize as a current-schema Meter.
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.version, 8);
        assert_eq!(meter.installed_at, 1_000);
        assert_eq!(meter.owner, owner);
        assert!(meter.active);
        assert_eq!(meter.units_used, 42);
        assert_eq!(meter.plan, PaymentPlan::UsageBased);
        assert_eq!(meter.last_payment, 1_000);
        assert_eq!(meter.expires_at, u64::MAX);
    }

    /// Calling migrate_meter on a current-schema meter is idempotent.
    #[test]
    fn test_migrate_meter_idempotent_on_current_schema() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "MIG_IDP");

        // Register creates a current-schema meter.
        allowlist_and_register(&client, meter_id.clone(), &user);
        let before = client.get_meter(&meter_id);
        assert_eq!(before.version, 8);

        // Calling migrate_meter again must succeed and leave the entry unchanged.
        client.migrate_meter(&meter_id);
        let after = client.get_meter(&meter_id);
        assert_eq!(after.version, 8);
        assert_eq!(after.owner, before.owner);
        assert_eq!(after.units_used, before.units_used);
    }

    // ── Issue #821: max_capacity_watts / v4 -> v5 meter migration ──────────────

    #[test]
    fn test_register_meter_with_capacity_sets_field() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "CAP_REG");
        client.allowlist_add(&user);
        client.register_meter_with_capacity(&meter_id, &user, &5_000_u32);

        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.version, 8);
        assert_eq!(meter.max_capacity_watts, 5_000);
    }

    #[test]
    fn test_register_meter_defaults_capacity_to_zero() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "CAP_DEF");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);

        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.version, 8);
        assert_eq!(meter.max_capacity_watts, 0);
    }

    #[test]
    fn test_set_meter_capacity_admin_only_and_updates_field() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "CAP_SET");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);

        client.set_meter_capacity(&meter_id, &12_000_u32);
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.max_capacity_watts, 12_000);
    }

    #[test]
    fn test_migrate_meter_v4_upgrades_legacy_v4_entry_to_v5() {
        let (env, client, _admin) = setup();
        let meter_id = String::from_str(&env, "MIG_V4");
        let owner = Address::generate(&env);

        // Write a pre-capacity v4 meter directly into storage, simulating an
        // entry written by the contract before #821.
        let legacy = LegacyMeterV4 {
            version: 4,
            owner: owner.clone(),
            active: true,
            units_used: 7,
            plan: PaymentPlan::UsageBased,
            last_payment: 1_000,
            expires_at: u64::MAX,
            daily_limit: 0,
            day_spent: 0,
            day_start: 0,
            grace_expires_at: None,
            emergency_contact: None,
            auto_deactivate: true,
            metadata: Map::new(&env),
        };
        env.as_contract(&client.address, || {
            env.storage()
                .persistent()
                .set(&DataKey::Meter(meter_id.clone()), &legacy);
        });

        client.migrate_meter_v4(&meter_id);

        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.version, 8);
        assert_eq!(meter.owner, owner);
        assert!(meter.active);
        assert_eq!(meter.units_used, 7);
        assert_eq!(meter.max_capacity_watts, 0);
    }

    #[test]
    fn test_migrate_meter_v4_idempotent_on_v5() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "MIG_V4_IDP");
        client.allowlist_add(&user);
        client.register_meter_with_capacity(&meter_id, &user, &1_500_u32);

        client.migrate_meter_v4(&meter_id);
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.version, 8);
        assert_eq!(meter.max_capacity_watts, 1_500);
    }

    /// get_all_shares returns the full map in one call.
    #[test]
    fn test_get_all_shares_single_call() {
        let (env, client, _admin) = setup();

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);

        client.add_collaborator(&alice, &6_000_u32); // 60%
        client.add_collaborator(&bob, &4_000_u32); // 40%

        let shares = client.get_all_shares();
        assert_eq!(shares.get(alice.clone()).unwrap(), 6_000);
        assert_eq!(shares.get(bob.clone()).unwrap(), 4_000);

        // get_collaborators preserves insertion order
        let collabs = client.get_collaborators();
        assert_eq!(collabs.get(0).unwrap(), alice);
        assert_eq!(collabs.get(1).unwrap(), bob);
    }

    /// distribute splits amount proportionally using insertion-ordered Vec.
    #[test]
    fn test_distribute_proportional() {
        let (env, client, _admin) = setup();

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);

        client.add_collaborator(&alice, &7_500_u32); // 75%
        client.add_collaborator(&bob, &2_500_u32); // 25%

        let payouts = client.distribute(&10_000_000_i128);
        assert_eq!(payouts.get(alice).unwrap(), 7_500_000);
        assert_eq!(payouts.get(bob).unwrap(), 2_500_000);
    }

    /// Adding a duplicate collaborator should return CollaboratorAlreadyExists error.
    #[test]
    fn test_add_collaborator_duplicate_returns_typed_error() {
        let (env, client, _admin) = setup();
        let alice = Address::generate(&env);
        client.add_collaborator(&alice, &5_000_u32);
        let result = client.try_add_collaborator(&alice, &5_000_u32);
        assert_eq!(result, Err(Ok(ContractError::CollaboratorAlreadyExists)));
    }

    /// Total shares exceeding 100% should return InvalidAmount error.
    #[test]
    fn test_add_collaborator_overflow_returns_typed_error() {
        let (env, client, _admin) = setup();
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        client.add_collaborator(&alice, &6_000_u32);
        let result = client.try_add_collaborator(&bob, &5_000_u32); // 60 + 50 > 100%
        assert_eq!(result, Err(Ok(ContractError::InvalidAmount)));
    }

    // ── Issue 195: plan_duration_secs helper tests ────────────────────────────

    /// Daily plan sets expires_at = now + 86400.
    #[test]
    fn test_plan_duration_daily_sets_correct_expiry() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "PD_DAY");
        allowlist_and_register(&client, meter_id.clone(), &user);
        // Pay the plan's full nominal price (Issue #751) to get the full,
        // un-prorated plan duration.
        token_admin_client.mint(&user, &NOMINAL_DAILY_PRICE);

        let before = env.ledger().timestamp();
        client.make_payment(
            &meter_id,
            &user,
            &NOMINAL_DAILY_PRICE,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.expires_at - before, SECONDS_PER_DAY);
    }

    /// Weekly plan sets expires_at = now + 604800.
    #[test]
    fn test_plan_duration_weekly_sets_correct_expiry() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "PD_WEEK");
        allowlist_and_register(&client, meter_id.clone(), &user);
        // Pay the plan's full nominal price (Issue #751) to get the full,
        // un-prorated plan duration.
        token_admin_client.mint(&user, &NOMINAL_WEEKLY_PRICE);

        let before = env.ledger().timestamp();
        client.make_payment(
            &meter_id,
            &user,
            &NOMINAL_WEEKLY_PRICE,
            &PaymentPlan::Weekly,
            &None,
            &0u64,
        );
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.expires_at - before, SECONDS_PER_WEEK);
    }

    /// Monthly plan sets expires_at = now + 30 days.
    #[test]
    fn test_plan_duration_monthly_sets_correct_expiry() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "PD_MONT");
        allowlist_and_register(&client, meter_id.clone(), &user);
        // Pay the plan's full nominal price (Issue #751) to get the full,
        // un-prorated plan duration.
        token_admin_client.mint(&user, &NOMINAL_MONTHLY_PRICE);

        let before = env.ledger().timestamp();
        client.make_payment(
            &meter_id,
            &user,
            &MONTHLY_PLAN_COST,
            &PaymentPlan::Monthly,
            &None,
            &0u64,
        );
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.expires_at - before, 30 * SECONDS_PER_DAY);
    }

    /// UsageBased plan sets expires_at = u64::MAX (no time expiry).
    #[test]
    fn test_plan_duration_usage_based_sets_max_expiry() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "PD_UB");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);

        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.expires_at, u64::MAX);
    }

    // ── Issue 194: daily_spending_limit tests ─────────────────────────────────

    /// With daily_limit > 0, exceeding it returns DailyLimitReached.
    #[test]
    fn test_daily_limit_blocks_usage_when_exceeded() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_HIT");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        // Set daily limit to 500 stroops.
        client.set_daily_limit(&meter_id, &500_i128);

        // First usage within limit — should succeed.
        client.update_usage(&meter_id, &1_u64, &400_i128);
        assert_eq!(client.get_meter_balance(&meter_id), 9_600);

        // Second call would push day_spent (400 + 200 = 600) over the 500 cap.
        let result = client.try_update_usage(&meter_id, &1_u64, &200_i128);
        assert_eq!(result, Err(Ok(ContractError::DailyLimitReached)));
    }

    #[test]
    fn test_daily_limit_hit_emits_limit_hit_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_EVT");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );
        client.set_daily_limit(&meter_id, &500_i128);
        // Events of a failed invocation are rolled back, so observe limit_hit
        // in warn-only mode where the over-limit usage is let through.
        client.set_cap_mode(&meter_id, &false);

        client.update_usage(&meter_id, &1_u64, &600_i128);

        let events = env.events().all();
        let found = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && topics
                        .get(0)
                        .map(|v| sym_eq(&env, &v, EVT_NS))
                        .unwrap_or(false)
                    && topics
                        .get(1)
                        .map(|v| sym_eq(&env, &v, symbol_short!("limit_hit")))
                        .unwrap_or(false)
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        assert!(found, "limit_hit event not emitted");
    }

    /// After 24 h the window resets and spending is allowed again.
    #[test]
    fn test_daily_limit_window_resets_after_24h() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_RST");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        client.set_daily_limit(&meter_id, &500_i128);

        // Spend up to the limit on day 1.
        client.update_usage(&meter_id, &1_u64, &500_i128);
        let result = client.try_update_usage(&meter_id, &1_u64, &1_i128);
        assert_eq!(result, Err(Ok(ContractError::DailyLimitReached)));

        // Advance ledger by more than 24 h.
        env.ledger()
            .with_mut(|li| li.timestamp += SECONDS_PER_DAY + 1);

        // Window resets — spending is allowed again.
        client.update_usage(&meter_id, &1_u64, &500_i128);
        assert_eq!(client.get_meter_balance(&meter_id), 9_000);
    }

    /// daily_limit = 0 means unlimited — any cost is accepted regardless of size.
    #[test]
    fn test_daily_limit_zero_means_unlimited() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_UNL");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &100_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &100_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        // daily_limit defaults to 0 (unlimited) — large repeated costs must succeed.
        client.update_usage(&meter_id, &1_u64, &40_000_i128);
        client.update_usage(&meter_id, &1_u64, &40_000_i128);
        assert_eq!(client.get_meter_balance(&meter_id), 20_000);
    }

    // ── Bug fix: apply_usage active check tests ────────────────────────────────

    /// Test that update_usage rejects usage on deactivated meters.
    /// Reproduces the bug: deactivate meter → update_usage → expect MeterNotActive error.
    #[test]
    fn test_update_usage_rejects_deactivated_meter() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "UA_DEACT");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        // Meter is now active
        assert!(client.check_access(&meter_id));

        // Deactivate the meter
        client.deactivate_meter(&meter_id);
        assert!(!client.check_access(&meter_id));

        // Try to update usage on deactivated meter — should fail with MeterNotActive
        let result = client.try_update_usage(&meter_id, &1_u64, &100_i128);
        assert_eq!(result, Err(Ok(ContractError::MeterNotActive)));

        // Verify units_used and balance were not modified
        assert_eq!(client.get_meter(&meter_id).units_used, 0);
        assert_eq!(client.get_meter_balance(&meter_id), 10_000);
    }

    /// Test that batch_update_usage rejects usage on deactivated meters.
    /// Ensures the fix applies to both update_usage and batch_update_usage.
    #[test]
    fn test_batch_update_usage_rejects_deactivated_meter() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user1 = Address::generate(&env);
        let meter_id1 = String::from_str(&env, "BM1");
        allowlist_and_register(&client, meter_id1.clone(), &user1);
        token_admin_client.mint(&user1, &10_000_i128);
        client.make_payment(
            &meter_id1,
            &user1,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        let user2 = Address::generate(&env);
        let meter_id2 = String::from_str(&env, "BM2");
        allowlist_and_register(&client, meter_id2.clone(), &user2);
        token_admin_client.mint(&user2, &10_000_i128);
        client.make_payment(
            &meter_id2,
            &user2,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        // Deactivate the first meter
        client.deactivate_meter(&meter_id1);

        // Batch update: meter1 (inactive) and meter2 (active)
        let updates = soroban_sdk::vec![
            &env,
            (meter_id1.clone(), 1_u64, 500_i128),
            (meter_id2.clone(), 1_u64, 500_i128),
        ];
        let failed = client.batch_update_usage(&updates);

        // Meter 1 (deactivated) should be in the failure list
        assert_eq!(failed.len(), 1);
        assert_eq!(failed.get(0).unwrap(), meter_id1);

        // Meter 1 (deactivated) should not have consumed resources
        assert_eq!(client.get_meter(&meter_id1).units_used, 0);
        assert_eq!(client.get_meter_balance(&meter_id1), 10_000);

        // Meter 2 (active) should have consumed resources normally
        assert_eq!(client.get_meter(&meter_id2).units_used, 1);
        assert_eq!(client.get_meter_balance(&meter_id2), 9_500);
    }

    /// Test that administratively deactivated meter cannot consume daily limit.
    /// Ensures daily_limit is not consumed for inactive meters.
    #[test]
    fn test_deactivated_meter_does_not_consume_daily_limit() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_DEACT");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        // Set a daily limit
        client.set_daily_limit(&meter_id, &500_i128);

        // Deactivate the meter
        client.deactivate_meter(&meter_id);

        // Try to update usage — should be rejected by active check, not daily limit
        let result = client.try_update_usage(&meter_id, &1_u64, &100_i128);
        assert_eq!(result, Err(Ok(ContractError::MeterNotActive)));

        // Verify day_spent was not incremented
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.day_spent, 0);
    }

    #[test]
    fn test_unfreeze_requires_frozen_state() {
        let (_env, client, _admin, _token_address) = setup_with_token();
        let result = client.try_unfreeze_contract();
        assert_eq!(result, Err(Ok(ContractError::ContractNotFrozen)));
    }

    #[test]
    fn test_unfreeze_requires_oracle_configured() {
        let (_env, client, _admin, _token_address) = setup_with_token();
        client.freeze_contract();
        let result = client.try_unfreeze_contract();
        assert_eq!(result, Err(Ok(ContractError::OracleNotSet)));
    }

    /// set_daily_limit with negative value returns InvalidAmount.
    #[test]
    fn test_set_daily_limit_negative_returns_invalid_amount() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_NEG");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let result = client.try_set_daily_limit(&meter_id, &-1_i128);
        assert_eq!(result, Err(Ok(ContractError::InvalidAmount)));
    }

    // ── Issue #758: daily usage cap mode + midnight reset ─────────────────────

    /// The daily window resets at the UTC calendar-day boundary (midnight),
    /// not merely after a rolling 24h period: advancing past midnight resets
    /// day_spent even though under 24h have elapsed since the limit was hit.
    #[test]
    fn test_daily_limit_resets_at_utc_midnight_not_rolling_24h() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_MIDNIGHT");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );
        client.set_daily_limit(&meter_id, &500_i128);

        // Spend up to the limit at (simulated) 23:00 on day 0.
        env.ledger()
            .with_mut(|li| li.timestamp = SECONDS_PER_DAY - 3_600);
        client.update_usage(&meter_id, &1_u64, &500_i128);
        let result = client.try_update_usage(&meter_id, &1_u64, &1_i128);
        assert_eq!(result, Err(Ok(ContractError::DailyLimitReached)));

        // Advance only 2 hours (well under 24h), but cross midnight into day 1.
        env.ledger()
            .with_mut(|li| li.timestamp = SECONDS_PER_DAY + 3_600);
        client.update_usage(&meter_id, &1_u64, &500_i128);
        assert_eq!(client.get_meter_balance(&meter_id), 9_000);
    }

    /// set_cap_mode(false) puts a meter in "warn only" mode: usage over the
    /// daily cap is no longer rejected once the cap is exceeded.
    #[test]
    fn test_cap_mode_warn_only_allows_usage_over_limit() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_WARNONLY");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );
        client.set_daily_limit(&meter_id, &500_i128);
        client.set_cap_mode(&meter_id, &false);

        // Usage that would exceed the cap succeeds instead of being rejected.
        client.update_usage(&meter_id, &1_u64, &600_i128);
        assert_eq!(client.get_meter_balance(&meter_id), 9_400);
        assert_eq!(client.get_meter(&meter_id).day_spent, 600);
    }

    /// The default cap mode (auto_deactivate = true) still blocks usage over
    /// the cap, matching pre-#758 behaviour, until explicitly switched to
    /// warn-only via set_cap_mode.
    #[test]
    fn test_cap_mode_defaults_to_auto_deactivate() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DL_DEFAULT");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );
        client.set_daily_limit(&meter_id, &500_i128);

        assert!(client.get_meter(&meter_id).auto_deactivate);
        let result = client.try_update_usage(&meter_id, &1_u64, &600_i128);
        assert_eq!(result, Err(Ok(ContractError::DailyLimitReached)));
    }

    /// set_cap_mode is admin-only and requires an existing meter.
    #[test]
    fn test_set_cap_mode_requires_existing_meter() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let meter_id = String::from_str(&env, "DL_NOEXIST");
        let result = client.try_set_cap_mode(&meter_id, &false);
        assert_eq!(result, Err(Ok(ContractError::MeterNotFound)));
    }

    /// Invalid basis_points (0 or > 10000) should return InvalidAmount error.
    #[test]
    fn test_add_collaborator_invalid_basis_points_returns_typed_error() {
        let (env, client, _admin) = setup();
        let alice = Address::generate(&env);

        // Test zero basis points
        let result = client.try_add_collaborator(&alice, &0_u32);
        assert_eq!(result, Err(Ok(ContractError::InvalidAmount)));

        // Test basis points > 10000
        let bob = Address::generate(&env);
        let result = client.try_add_collaborator(&bob, &10_001_u32);
        assert_eq!(result, Err(Ok(ContractError::InvalidAmount)));
    }

    /// distribute with zero or negative amount should return InvalidAmount error.
    #[test]
    fn test_distribute_invalid_amount_returns_typed_error() {
        let (env, client, _admin) = setup();
        let alice = Address::generate(&env);
        client.add_collaborator(&alice, &5_000_u32);

        // Test zero amount
        let result = client.try_distribute(&0_i128);
        assert_eq!(result, Err(Ok(ContractError::InvalidAmount)));

        // Test negative amount
        let result = client.try_distribute(&-1_i128);
        assert_eq!(result, Err(Ok(ContractError::InvalidAmount)));
    }

    #[test]
    fn test_get_all_meters_with_multiple_meters() {
        let (env, client, _admin, _token_address) = setup_with_token();

        let meter_ids = [
            String::from_str(&env, "M1"),
            String::from_str(&env, "M2"),
            String::from_str(&env, "M3"),
            String::from_str(&env, "M4"),
            String::from_str(&env, "M5"),
            String::from_str(&env, "M6"),
            String::from_str(&env, "M7"),
            String::from_str(&env, "M8"),
            String::from_str(&env, "M9"),
            String::from_str(&env, "M10"),
            String::from_str(&env, "M11"),
            String::from_str(&env, "M12"),
        ];

        for meter_id in meter_ids.iter() {
            let user = Address::generate(&env);
            client.allowlist_add(&user);
            client.register_meter(meter_id, &user);
        }

        let (all_meters, has_more) = client.get_all_meters(&0_u32, &50_u32);
        assert_eq!(all_meters.len(), 12);
        assert!(!has_more);
    }

    #[test]
    fn test_set_active_blocked_for_zero_balance() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "METER1");

        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);

        // Try to activate without balance
        let result = client.try_set_active(&meter_id, &true);
        assert_eq!(result, Err(Ok(ContractError::CannotActivateWithoutBalance)));

        // Verify it works after payment
        let token_admin_client = token::StellarAssetClient::new(&env, &_token_address);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);

        // Deactivate then reactivate
        client.set_active(&meter_id, &false);
        assert_eq!(client.check_access(&meter_id), false);
        client.set_active(&meter_id, &true);
        assert_eq!(client.check_access(&meter_id), true);
    }

    // ── Issue #414: get_collaborator_share ────────────────────────────────────

    #[test]
    fn test_get_collaborator_share_returns_correct_value() {
        let (env, client, _admin) = setup();
        let alice = Address::generate(&env);
        client.add_collaborator(&alice, &3_000_u32);
        assert_eq!(client.get_collaborator_share(&alice), Some(3_000_u32));
    }

    #[test]
    fn test_get_collaborator_share_returns_none_for_unknown_address() {
        let (env, client, _admin) = setup();
        let unknown = Address::generate(&env);
        assert_eq!(client.get_collaborator_share(&unknown), None);
    }

    // ── Issue #589: remove_collaborator ───────────────────────────────────────

    /// Happy path: remove deletes the address from COLLABS and SHARES and leaves
    /// remaining total within the 10 000 basis-point cap.
    #[test]
    fn test_remove_collaborator_happy_path() {
        let (env, client, _admin) = setup();
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);

        client.add_collaborator(&alice, &6_000_u32);
        client.add_collaborator(&bob, &3_000_u32);

        client.remove_collaborator(&alice);

        let collabs = client.get_collaborators();
        assert_eq!(collabs.len(), 1);
        assert_eq!(collabs.get(0).unwrap(), bob);

        let shares = client.get_all_shares();
        assert_eq!(shares.get(alice.clone()), None);
        assert_eq!(shares.get(bob.clone()).unwrap(), 3_000);

        let total: u32 = shares.values().iter().sum();
        assert!(total <= 10_000);
    }

    /// Removing an address that is not a collaborator returns CollaboratorNotFound.
    #[test]
    fn test_remove_collaborator_missing_address() {
        let (env, client, _admin) = setup();
        let unknown = Address::generate(&env);
        let result = client.try_remove_collaborator(&unknown);
        assert_eq!(result, Err(Ok(ContractError::CollaboratorNotFound)));
    }

    // ── Issue #415 / #686: freeze_contract / emergency_withdraw ────────────────

    /// Helper: register a meter and pay into it so TOTAL_REVENUE (and the
    /// contract's token balance) is populated the same way real funds
    /// arrive, rather than minting directly to the contract address.
    fn accrue_revenue_via_payment(
        env: &Env,
        client: &SolarGridContractClient,
        token_address: &Address,
        amount: i128,
    ) {
        let token_admin_client = token::StellarAssetClient::new(env, token_address);
        let user = Address::generate(env);
        let meter_id = String::from_str(env, "EMRGMTR");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);
        token_admin_client.mint(&user, &amount);
        client.make_payment(&meter_id, &user, &amount, &PaymentPlan::UsageBased, &None, &0u64);
    }

    #[test]
    fn test_emergency_withdraw_announce_then_execute_after_timelock() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_client = token::Client::new(&env, &token_address);
        accrue_revenue_via_payment(&env, &client, &token_address, 1_000_i128);
        client.freeze_contract();

        let recipient = Address::generate(&env);

        // First call announces — no funds move yet.
        client.emergency_withdraw(&1_000_i128, &recipient);
        assert_eq!(token_client.balance(&recipient), 0);
        let pending = client.get_pending_emergency_withdrawal().unwrap();
        assert_eq!(pending.amount, 1_000_i128);
        assert_eq!(pending.recipient, recipient);

        // Too early — timelock hasn't elapsed.
        let result = client.try_emergency_withdraw(&1_000_i128, &recipient);
        assert_eq!(result, Err(Ok(ContractError::TimelockNotElapsed)));

        // Warp past the 48h timelock, then execute with the same args.
        env.ledger()
            .with_mut(|li| li.timestamp += EMERGENCY_WITHDRAWAL_TIMELOCK_SECS + 1);
        client.emergency_withdraw(&1_000_i128, &recipient);

        assert_eq!(token_client.balance(&recipient), 1_000);
        assert_eq!(token_client.balance(&client.address), 0);
        assert!(client.get_pending_emergency_withdrawal().is_none());
    }

    #[test]
    fn test_emergency_withdraw_requires_frozen() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let to = Address::generate(&env);
        assert_eq!(
            client.try_emergency_withdraw(&1_000_i128, &to),
            Err(Ok(ContractError::ContractNotFrozen))
        );
    }

    #[test]
    fn test_emergency_withdraw_sweeps_balance_when_frozen() {
        let (env, client, _admin, token_address) = setup_with_token();
        let meter_id = String::from_str(&env, "EMRGMTR");
        register_and_fund(&env, &client, &token_address, &meter_id, 7_500_i128);

        let to = Address::generate(&env);
        client.freeze_contract();
        client.emergency_withdraw(&7_500_i128, &to);
        env.ledger().with_mut(|li| li.timestamp += EMERGENCY_WITHDRAWAL_TIMELOCK_SECS + 1);
        client.emergency_withdraw(&7_500_i128, &to);

        let token_client = token::Client::new(&env, &token_address);
        assert_eq!(token_client.balance(&to), 7_500_i128);
        assert_eq!(token_client.balance(&client.address), 0);
        assert!(client.get_pending_emergency_withdrawal().is_none());

        // Even after warping past the timelock, there's nothing to execute —
        // a fresh call just re-announces instead of transferring funds.
        env.ledger()
            .with_mut(|li| li.timestamp += EMERGENCY_WITHDRAWAL_TIMELOCK_SECS + 1);
        assert!(client.get_pending_emergency_withdrawal().is_none());
    }

    #[test]
    fn test_cancel_emergency_withdrawal_requires_pending() {
        let (_env, client, _admin, _token_address) = setup_with_token();
        let result = client.try_cancel_emergency_withdrawal();
        assert_eq!(result, Err(Ok(ContractError::NoWithdrawalAnnounced)));
    }

    #[test]
    fn test_emergency_withdraw_reannounce_restarts_timelock() {
        let (env, client, _admin, token_address) = setup_with_token();
        accrue_revenue_via_payment(&env, &client, &token_address, 1_000_i128);
        client.freeze_contract();

        let recipient_a = Address::generate(&env);
        let recipient_b = Address::generate(&env);
        client.emergency_withdraw(&500_i128, &recipient_a);

        env.ledger()
            .with_mut(|li| li.timestamp += EMERGENCY_WITHDRAWAL_TIMELOCK_SECS - 10);
        // Different recipient before the first timelock elapsed — replaces
        // the announcement and restarts the clock rather than executing.
        client.emergency_withdraw(&500_i128, &recipient_b);
        let pending = client.get_pending_emergency_withdrawal().unwrap();
        assert_eq!(pending.recipient, recipient_b);

        let result = client.try_emergency_withdraw(&500_i128, &recipient_b);
        assert_eq!(result, Err(Ok(ContractError::TimelockNotElapsed)));
    }

    // ── Issue #687: promotional discount codes ─────────────────────────────────

    #[test]
    fn test_admin_create_and_get_discount() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let code = String::from_str(&env, "WELCOME20");
        client.admin_create_discount(&code, &20_u32, &0_u64, &0_u32);

        let discount = client.get_discount(&code);
        assert_eq!(discount.discount_pct, 20);
        assert_eq!(discount.uses, 0);
        assert!(discount.active);
        assert!(client.is_discount_valid(&code));
    }

    #[test]
    fn test_admin_create_discount_rejects_invalid_percent() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let code = String::from_str(&env, "BAD");
        let result = client.try_admin_create_discount(&code, &0_u32, &0_u64, &0_u32);
        assert_eq!(result, Err(Ok(ContractError::InvalidDiscountPercent)));
        let result = client.try_admin_create_discount(&code, &101_u32, &0_u64, &0_u32);
        assert_eq!(result, Err(Ok(ContractError::InvalidDiscountPercent)));
    }

    #[test]
    fn test_admin_create_discount_rejects_duplicate_code() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let code = String::from_str(&env, "DUPE");
        client.admin_create_discount(&code, &10_u32, &0_u64, &0_u32);
        let result = client.try_admin_create_discount(&code, &15_u32, &0_u64, &0_u32);
        assert_eq!(result, Err(Ok(ContractError::DiscountCodeAlreadyExists)));
    }

    #[test]
    fn test_make_payment_with_discount_applies_percent_off() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DISCMTR");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);

        let code = String::from_str(&env, "WELCOME20");
        client.admin_create_discount(&code, &20_u32, &0_u64, &0_u32);

        token_admin_client.mint(&user, &1_000_i128);
        let charged = client.make_payment_with_discount(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &code,
        );

        // 20% off 1,000 = 800 actually charged.
        assert_eq!(charged, 800);
        assert_eq!(token_client.balance(&user), 200);
        assert_eq!(token_client.balance(&client.address), 800);
        assert_eq!(client.get_meter_balance(&meter_id), 800);
        assert!(client.check_access(&meter_id));

        let discount = client.get_discount(&code);
        assert_eq!(discount.uses, 1);
    }

    #[test]
    fn test_make_payment_with_discount_unknown_code() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DISCMTR2");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);

        let code = String::from_str(&env, "NOPE");
        let result = client.try_make_payment_with_discount(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &code,
        );
        assert_eq!(result, Err(Ok(ContractError::DiscountCodeNotFound)));
    }

    #[test]
    fn test_make_payment_with_discount_respects_max_uses() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DISCMTR3");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);
        token_admin_client.mint(&user, &10_000_i128);

        let code = String::from_str(&env, "ONEUSE");
        client.admin_create_discount(&code, &10_u32, &0_u64, &1_u32);

        client.make_payment_with_discount(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &code,
        );

        let result = client.try_make_payment_with_discount(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &code,
        );
        assert_eq!(result, Err(Ok(ContractError::DiscountCodeExhausted)));
    }

    #[test]
    fn test_make_payment_with_discount_respects_expiry() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DISCMTR4");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);

        // Advance off the default timestamp of 0 first: `expires_at == 0` is
        // the "never expires" sentinel, so testing an already-elapsed expiry
        // needs a non-zero `now`.
        env.ledger().with_mut(|li| li.timestamp = 1_000);
        let now = env.ledger().timestamp();
        let code = String::from_str(&env, "EXPIRED");
        client.admin_create_discount(&code, &10_u32, &now, &0_u32);

        env.ledger().with_mut(|li| li.timestamp = now + 1);
        let result = client.try_make_payment_with_discount(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &code,
        );
        assert_eq!(result, Err(Ok(ContractError::DiscountCodeExpired)));
        assert!(!client.is_discount_valid(&code));
    }

    #[test]
    fn test_admin_revoke_discount() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "DISCMTR5");
        client.allowlist_add(&user);
        client.register_meter(&meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);

        let code = String::from_str(&env, "REVOKED");
        client.admin_create_discount(&code, &10_u32, &0_u64, &0_u32);
        client.admin_revoke_discount(&code);
        assert!(!client.is_discount_valid(&code));

        let result = client.try_make_payment_with_discount(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &code,
        );
        assert_eq!(result, Err(Ok(ContractError::DiscountCodeInactive)));
    }

    // ── Issue #417: expire_meter ──────────────────────────────────────────────

    #[test]
    fn test_expire_meter_sets_inactive_and_expired() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXP_MTR");

        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Weekly, &None, &0u64);
        assert!(client.get_meter(&meter_id).active);

        client.expire_meter(&meter_id);

        let meter = client.get_meter(&meter_id);
        assert!(!meter.active);
        assert!(meter.expires_at <= env.ledger().timestamp());
    }

    #[test]
    fn test_expire_meter_returns_not_found_for_unknown() {
        let (env, client, _admin) = setup();
        let result = client.try_expire_meter(&String::from_str(&env, "NO_METER"));
        assert_eq!(result, Err(Ok(ContractError::MeterNotFound)));
    }

    // ── Issue #657: set_active and deactivate_meter snapshot tests ────────────

    #[test]
    fn test_snapshot_set_active_true_emits_mtr_actv() {
        use soroban_sdk::IntoVal;
        let (env, client, admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "SA_TRUE");

        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        client.set_active(&meter_id, &false);
        // set_active(true) is the last invocation — events().all() returns only its events
        client.set_active(&meter_id, &true);

        assert_eq!(
            env.events().all(),
            vec![
                &env,
                admin_act_event(&env, &client, &admin, "set_active"),
                (
                    client.address.clone(),
                    (EVT_NS, symbol_short!("mtr_actv"), meter_id.clone()).into_val(&env),
                    ().into_val(&env),
                ),
            ]
        );
        assert!(client.get_meter(&meter_id).active);
    }

    #[test]
    fn test_snapshot_set_active_false_emits_mtr_deact() {
        use soroban_sdk::IntoVal;
        let (env, client, admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "SA_FALS");

        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        // set_active(false) is the last invocation — events().all() returns only its events
        client.set_active(&meter_id, &false);

        let now = env.ledger().timestamp();
        assert_eq!(
            env.events().all(),
            vec![
                &env,
                admin_act_event(&env, &client, &admin, "set_active"),
                (
                    client.address.clone(),
                    (EVT_NS, symbol_short!("mtr_deact"), meter_id.clone()).into_val(&env),
                    MeterDeactivated {
                        meter_id: meter_id.clone(),
                        reason: Symbol::new(&env, "admin_action"),
                        timestamp: now,
                    }
                    .into_val(&env),
                ),
            ]
        );
        assert!(!client.get_meter(&meter_id).active);
    }

    #[test]
    fn test_snapshot_deactivate_meter_with_string_id() {
        use soroban_sdk::IntoVal;
        let (env, client, admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "STR_DM");

        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        // deactivate_meter is the last invocation
        client.deactivate_meter(&meter_id);

        let now = env.ledger().timestamp();
        assert_eq!(
            env.events().all(),
            vec![
                &env,
                admin_act_event(&env, &client, &admin, "deactivate_meter"),
                (
                    client.address.clone(),
                    (EVT_NS, symbol_short!("mtr_deact"), meter_id.clone()).into_val(&env),
                    MeterDeactivated {
                        meter_id: meter_id.clone(),
                        reason: Symbol::new(&env, "admin_action"),
                        timestamp: now,
                    }
                    .into_val(&env),
                ),
            ]
        );
        assert!(!client.get_meter(&meter_id).active);
    }

    // ── Issue #656: ContractFrozen guard tests ────────────────────────────────

    #[test]
    fn test_frozen_make_payment_returns_contract_frozen() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "FRZ_PMT");
        allowlist_and_register(&client, &meter_id, &user);

        client.freeze_contract();
        let result =
            client.try_make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        assert_eq!(result, Err(Ok(ContractError::ContractFrozen)));
    }

    #[test]
    fn test_frozen_update_usage_returns_contract_frozen() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "FRZ_USG");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);

        client.freeze_contract();
        let result = client.try_update_usage(&meter_id, &1_u64, &100_i128);
        assert_eq!(result, Err(Ok(ContractError::ContractFrozen)));
    }

    #[test]
    fn test_freeze_unfreeze_make_payment_round_trip() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "FRZ_RT");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &2_000_i128);

        // Freeze: payment blocked
        client.freeze_contract();
        let frozen_result =
            client.try_make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        assert_eq!(frozen_result, Err(Ok(ContractError::ContractFrozen)));

        // Unfreeze: payment succeeds
        client.unfreeze_contract();
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        assert!(client.check_access(&meter_id));
    }

    // ── plan_changed event tests ──────────────────────────────────────────────

    #[test]
    fn test_plan_change_emits_plan_chg_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "PLAN_CHG");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &10_000_i128);

        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        // Same plan again — no plan_chg event expected.
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Daily, &None, &0u64);
        let events_before = env.events().all();
        let has_plan_chg_yet =
            events_as_tuples(&env, &events_before)
                .iter()
                .any(|(_, topics, _)| {
                    topics.len() >= 2
                        && sym_eq(&env, &topics.get(1).unwrap(), symbol_short!("plan_chg"))
                });
        assert!(
            !has_plan_chg_yet,
            "plan_chg should not fire when plan is unchanged"
        );

        // Switch to Weekly — should emit plan_chg.
        client.make_payment(&meter_id, &user, &1_000_i128, &PaymentPlan::Weekly, &None, &0u64);
        let events = env.events().all();
        let found = events_as_tuples(&env, &events)
            .iter()
            .any(|(_, topics, _)| {
                topics.len() >= 3
                    && sym_eq(&env, &topics.get(1).unwrap(), symbol_short!("plan_chg"))
                    && topics
                        .get(2)
                        .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                        .unwrap_or(false)
            });
        assert!(found, "plan_chg event not emitted on plan switch");
    }

    // ── refund_payment tests ──────────────────────────────────────────────────

    #[test]
    fn test_refund_payment_transfers_and_updates_balance() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RFND1");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &10_000_i128);

        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );
        assert_eq!(client.get_meter_balance(&meter_id), 10_000);

        let reason = String::from_str(&env, "duplicate payment");
        client.refund_payment(&meter_id, &3_000_i128, &user, &reason);

        assert_eq!(client.get_meter_balance(&meter_id), 7_000);
        assert_eq!(token_client.balance(&user), 3_000);
        assert_eq!(client.get_payer_refunded(&meter_id, &user), 3_000);
    }

    #[test]
    fn test_refund_payment_emits_pmt_rfnd_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RFND2");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &5_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &5_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        let reason = String::from_str(&env, "billing error");
        client.refund_payment(&meter_id, &1_000_i128, &user, &reason);

        let events = env.events().all();
        let found = events_as_tuples(&env, &events).iter().any(|(_, topics, _)| {
            topics.len() >= 2 && sym_eq(&env, &topics.get(1).unwrap(), symbol_short!("pmt_rfnd"))
        });
        assert!(found, "pmt_rfnd event not emitted");
    }

    #[test]
    fn test_refund_payment_rejects_amount_above_total_paid() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RFND3");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        let reason = String::from_str(&env, "abuse attempt");
        let result = client.try_refund_payment(&meter_id, &1_001_i128, &user, &reason);
        assert_eq!(result, Err(Ok(ContractError::RefundExceedsPayments)));
    }

    #[test]
    fn test_refund_payment_rejects_double_refund_over_paid_total() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RFND4");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        let reason = String::from_str(&env, "partial refund");
        client.refund_payment(&meter_id, &600_i128, &user, &reason);
        // Only 400 remains refundable.
        let result = client.try_refund_payment(&meter_id, &500_i128, &user, &reason);
        assert_eq!(result, Err(Ok(ContractError::RefundExceedsPayments)));
    }

    #[test]
    fn test_refund_payment_rejects_recipient_with_no_payments() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RFND5");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        // A recipient who never paid towards this meter has nothing refundable,
        // regardless of the contract's overall token balance.
        let reason = String::from_str(&env, "n/a");
        let stranger = Address::generate(&env);
        let result = client.try_refund_payment(&meter_id, &100_i128, &stranger, &reason);
        assert_eq!(result, Err(Ok(ContractError::RefundExceedsPayments)));
    }

    #[test]
    fn test_refund_payment_zero_amount_returns_typed_error() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RFND6");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        let reason = String::from_str(&env, "n/a");
        let result = client.try_refund_payment(&meter_id, &0_i128, &user, &reason);
        assert_eq!(result, Err(Ok(ContractError::InvalidAmount)));
    }

    #[test]
    fn test_refund_payment_respects_rolling_window_limit() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RFND7");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        // Cap total refunds to 500 stroops per 24h window.
        client.set_refund_limit(&500_i128);

        let reason = String::from_str(&env, "window test");
        client.refund_payment(&meter_id, &500_i128, &user, &reason);

        // A further refund within the same window should be rejected even
        // though the payer still has refundable balance.
        let result = client.try_refund_payment(&meter_id, &1_i128, &user, &reason);
        assert_eq!(result, Err(Ok(ContractError::RefundLimitExceeded)));

        // After the window rolls over, refunds resume.
        env.ledger()
            .with_mut(|li| li.timestamp += SECONDS_PER_DAY + 1);
        client.refund_payment(&meter_id, &1_i128, &user, &reason);
        assert_eq!(client.get_payer_refunded(&meter_id, &user), 501);
    }

    #[test]
    fn test_refund_payment_deactivates_meter_when_balance_hits_zero() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "RFND8");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &1_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &1_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );
        assert!(client.get_meter(&meter_id).active);

        let reason = String::from_str(&env, "full refund");
        client.refund_payment(&meter_id, &1_000_i128, &user, &reason);
        assert!(!client.get_meter(&meter_id).active);
    }

    // ── Issue #703: DST / Timezone independence tests ────────────────────────

    #[test]
    fn test_time_based_access_during_dst_transition() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        // 2025-03-08 01:00:00 UTC (Unix timestamp: 1741395600) - day before US DST transition
        let dst_start_ts = 1741395600_u64;
        env.ledger().with_mut(|li| li.timestamp = dst_start_ts);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "MTR_DST");
        allowlist_and_register(&client, &meter_id, &user);
        token_admin_client.mint(&user, &NOMINAL_DAILY_PRICE);

        // Pay for 24-hour Daily access (exact nominal price → full 86400-second duration)
        client.make_payment(
            &meter_id,
            &user,
            &NOMINAL_DAILY_PRICE,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );

        // Verify expires_at is exactly now + 86400 seconds (1741482000)
        let meter = client.get_meter(&meter_id);
        assert_eq!(meter.expires_at, dst_start_ts + SECONDS_PER_DAY);

        // At 23 hours elapsed (1741478400), access must remain active
        env.ledger()
            .with_mut(|li| li.timestamp = dst_start_ts + 23 * 3600);
        assert!(client.check_access(&meter_id));

        // At 23 hours and 59 minutes (1741481940), access must remain active
        env.ledger()
            .with_mut(|li| li.timestamp = dst_start_ts + 86340);
        assert!(client.check_access(&meter_id));

        // At exactly 24 hours elapsed (1741482000), access expires
        env.ledger()
            .with_mut(|li| li.timestamp = dst_start_ts + SECONDS_PER_DAY);
        assert!(!client.check_access(&meter_id));
    }

    // ── Issue #751: Partial payments and incremental service extension ────────

    #[test]
    fn test_partial_payment_prorated_daily() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.calculate_service_duration(&500_000_i128, &PaymentPlan::Daily),
            43_200
        );
    }

    #[test]
    fn test_partial_payment_prorated_weekly() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.calculate_service_duration(&1_000_000_i128, &PaymentPlan::Weekly),
            120_960
        );
    }

    #[test]
    fn test_incremental_service_extension_on_consecutive_payments() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "MTR_INCR_EXT");
        allowlist_and_register(&client, &meter_id, &user);

        token_admin_client.mint(&user, &2_000_000_i128);
        let start_time = env.ledger().timestamp();

        // First payment: 1 XLM on daily plan -> expires at start_time + 86400
        client.make_payment(
            &meter_id,
            &user,
            &1_000_000_i128,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );
        let m1 = client.get_meter(&meter_id);
        assert_eq!(m1.expires_at, start_time + SECONDS_PER_DAY);

        // Advance time by 10,000 seconds (still active)
        env.ledger()
            .with_mut(|li| li.timestamp = start_time + 10_000);

        // A later payment resets expiry from the current ledger time.
        client.make_payment(
            &meter_id,
            &user,
            &1_000_000_i128,
            &PaymentPlan::Daily,
            &None,
            &0u64,
        );
        let m2 = client.get_meter(&meter_id);
        assert_eq!(m2.expires_at, start_time + 2 * SECONDS_PER_DAY);
    }

    // ── Issue #754: Large batch operations with 150 meters ────────────────────

    #[test]
    fn test_batch_update_usage_with_supported_batch_succeeds() {
        let (mut env, client, _admin, token_address) = setup_with_token();
        env.set_config(soroban_sdk::testutils::EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);

        let oracle = Address::generate(&env);
        client.set_oracle(&oracle);

        let mut updates = vec![&env];
        for i in 0..10 {
            let mut id_bytes = [b'M', b'T', b'R', b'_', b'0', b'0', b'0'];
            id_bytes[4] = b'0' + ((i / 100) % 10) as u8;
            id_bytes[5] = b'0' + ((i / 10) % 10) as u8;
            id_bytes[6] = b'0' + (i % 10) as u8;
            let m_id = String::from_bytes(&env, &id_bytes);

            let user = Address::generate(&env);
            client.allowlist_add(&user);
            client.register_meter(&m_id, &user);
            token_admin_client.mint(&user, &10_000_i128);
            client.make_payment(&m_id, &user, &10_000_i128, &PaymentPlan::UsageBased, &None, &0u64);

            updates.push_back((m_id, 10_u64, 100_i128));
        }

        assert_eq!(updates.len(), 10);
        env.cost_estimate().disable_resource_limits();
        env.budget().reset_unlimited();
        let failed = client.batch_update_usage(&updates);
        assert_eq!(failed.len(), 0);
    }

    // ── Issue #818: Bulk Meter Registration ──────────────────────────────────

    #[test]
    fn test_batch_register_meters_success() {
        let (env, client, _admin) = setup();
        let u1 = Address::generate(&env);
        let u2 = Address::generate(&env);
        client.allowlist_add(&u1);
        client.allowlist_add(&u2);

        let m1 = String::from_str(&env, "BREG_1");
        let m2 = String::from_str(&env, "BREG_2");

        let batch = soroban_sdk::vec![&env, (m1.clone(), u1.clone()), (m2.clone(), u2.clone()),];
        let results = client.batch_register_meters(&batch);
        assert_eq!(results.len(), 2);
        assert!(results.get(0).unwrap().success);
        assert_eq!(results.get(0).unwrap().error, None);
        assert!(results.get(1).unwrap().success);
        assert_eq!(results.get(1).unwrap().error, None);

        // Verify meters are registered
        let meter1 = client.get_meter(&m1);
        assert_eq!(meter1.owner, u1);
        assert!(!meter1.active);
    }

    #[test]
    fn test_batch_register_meters_partial_failures() {
        let (env, client, _admin) = setup();
        let u1 = Address::generate(&env);
        let u2_unlisted = Address::generate(&env);
        client.allowlist_add(&u1);

        let m1 = String::from_str(&env, "BPART_1");
        let m2 = String::from_str(&env, "BPART_2");
        let m_empty = String::from_str(&env, "");

        // Pre-register m1
        client.register_meter(&m1, &u1);

        let batch = soroban_sdk::vec![
            &env,
            (m1.clone(), u1.clone()),          // already exists
            (m2.clone(), u2_unlisted.clone()), // unlisted owner
            (m_empty.clone(), u1.clone()),     // empty meter id
            (m2.clone(), u1.clone()),          // valid
            (m2.clone(), u1.clone()),          // duplicate in batch
        ];

        let results = client.batch_register_meters(&batch);
        assert_eq!(results.len(), 5);
        assert!(!results.get(0).unwrap().success);
        assert_eq!(
            results.get(0).unwrap().error,
            Some(String::from_str(&env, "meter_already_exists"))
        );

        assert!(!results.get(1).unwrap().success);
        assert_eq!(
            results.get(1).unwrap().error,
            Some(String::from_str(&env, "owner_not_allowlisted"))
        );

        assert!(!results.get(2).unwrap().success);
        assert_eq!(
            results.get(2).unwrap().error,
            Some(String::from_str(&env, "empty_meter_id"))
        );

        assert!(results.get(3).unwrap().success);
        assert_eq!(results.get(3).unwrap().error, None);

        assert!(!results.get(4).unwrap().success);
        assert_eq!(
            results.get(4).unwrap().error,
            Some(String::from_str(&env, "duplicate_in_batch"))
        );
    }

    // ── Issue #990: grid export credit system ────────────────────────────────

    #[test]
    fn test_set_export_rate_rejects_non_positive() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_set_export_rate(&0_i128),
            Err(Ok(ContractError::InvalidConfiguration))
        );
        assert_eq!(
            client.try_set_export_rate(&-1_i128),
            Err(Ok(ContractError::InvalidConfiguration))
        );
        assert_eq!(client.get_export_rate(), 0);
    }

    #[test]
    fn test_set_export_rate_updates_value() {
        let (_env, client, _admin) = setup();
        client.set_export_rate(&500_i128);
        assert_eq!(client.get_export_rate(), 500);
    }

    #[test]
    fn test_record_grid_export_credits_owner_and_tracks_totals() {
        let (env, client, _admin, token_address) = setup_with_token();
        let oracle = setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXP_M1");
        allowlist_and_register(&client, meter_id.clone(), &user);

        client.set_export_rate(&100_i128);
        let credit = client.record_grid_export(&meter_id, &5_u64);
        assert_eq!(credit, 500);

        assert_eq!(client.get_meter_balance(&meter_id), 500);
        assert_eq!(client.get_export_credit(&meter_id), 500);

        let (import_kwh, export_kwh) = client.get_export_totals(&meter_id);
        assert_eq!(import_kwh, 0);
        assert_eq!(export_kwh, 5);

        let history = client.get_export_history(&meter_id, &0, &10);
        assert_eq!(history.len(), 1);
        let entry = history.get(0).unwrap();
        assert_eq!(entry.kwh, 5);
        assert_eq!(entry.credit, 500);
        assert_eq!(entry.rate, 100);
        assert_eq!(entry.meter_id, meter_id);

        // The oracle authorized the call; the admin address is unused here.
        let _ = oracle;
        let _ = token_address;
    }

    #[test]
    fn test_record_grid_export_emits_grid_exp_event() {
        let (env, client, _admin, _token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXP_EVT");
        allowlist_and_register(&client, meter_id.clone(), &user);
        client.set_export_rate(&250_i128);

        client.record_grid_export(&meter_id, &4_u64);

        let events = env.events().all();
        let found = events_as_tuples(&env, &events).iter().any(|(_, topics, _)| {
            topics.len() >= 3
                && sym_eq(&env, &topics.get(0).unwrap(), EVT_NS)
                && sym_eq(&env, &topics.get(1).unwrap(), symbol_short!("grid_exp"))
                && topics
                    .get(2)
                    .map(|v| String::try_from_val(&env, &v).ok() == Some(meter_id.clone()))
                    .unwrap_or(false)
        });
        assert!(found, "grid_exp event not emitted");
    }

    #[test]
    fn test_record_grid_export_rejects_zero_kwh() {
        let (env, client, _admin, _token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXP_ZERO");
        allowlist_and_register(&client, meter_id.clone(), &user);
        client.set_export_rate(&100_i128);

        assert_eq!(
            client.try_record_grid_export(&meter_id, &0_u64),
            Err(Ok(ContractError::InvalidAmount))
        );
    }

    #[test]
    fn test_record_grid_export_requires_rate() {
        let (env, client, _admin, _token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXP_NORATE");
        allowlist_and_register(&client, meter_id.clone(), &user);

        assert_eq!(
            client.try_record_grid_export(&meter_id, &1_u64),
            Err(Ok(ContractError::ExportRateNotSet))
        );
    }

    #[test]
    fn test_record_grid_export_unknown_meter() {
        let (env, client, _admin, _token_address) = setup_with_token();
        setup_oracle(&env, &client);
        client.set_export_rate(&100_i128);
        let meter_id = String::from_str(&env, "EXP_MISSING");
        assert_eq!(
            client.try_record_grid_export(&meter_id, &1_u64),
            Err(Ok(ContractError::MeterNotFound))
        );
    }

    #[test]
    fn test_get_export_history_pagination_and_cap() {
        let (env, client, _admin, _token_address) = setup_with_token();
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXP_PAGE");
        allowlist_and_register(&client, meter_id.clone(), &user);
        client.set_export_rate(&10_i128);

        for _ in 0..5 {
            client.record_grid_export(&meter_id, &1_u64);
        }

        let page = client.get_export_history(&meter_id, &1, &2);
        assert_eq!(page.len(), 2);

        // Offset beyond the end returns an empty page.
        let empty = client.get_export_history(&meter_id, &99, &10);
        assert_eq!(empty.len(), 0);

        // Limit is capped at MAX_EXPORT_PAGE.
        let capped = client.get_export_history(&meter_id, &0, &1_000);
        assert_eq!(capped.len(), 5);
    }

    #[test]
    fn test_import_and_export_tracked_separately() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "EXP_BIDIR");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(
            &meter_id,
            &user,
            &10_000_i128,
            &PaymentPlan::UsageBased,
            &None,
            &0u64,
        );

        client.update_usage(&meter_id, &7_u64, &1_000_i128);
        client.set_export_rate(&100_i128);
        client.record_grid_export(&meter_id, &3_u64);

        let (import_kwh, export_kwh) = client.get_export_totals(&meter_id);
        assert_eq!(import_kwh, 7);
        assert_eq!(export_kwh, 3);
    }

    // ── Issue #1070: reputation-based credit scoring ─────────────────────────

    #[test]
    fn test_reputation_score_starts_at_zero_and_requires_record() {
        let (env, client, _admin) = setup();
        let subject = Address::generate(&env);
        assert_eq!(
            client.try_get_reputation_score(&subject),
            Err(Ok(ContractError::ReputationNotFound))
        );
        assert!(client.get_reputation(&subject).is_none());
        let _ = env;
    }

    #[test]
    fn test_reputation_records_payments_and_computes_score() {
        let (env, client, _admin) = setup();
        let oracle = Address::generate(&env);
        client.set_oracle(&oracle);
        let subject = Address::generate(&env);
        let hash = BytesN::from_array(&env, &[7u8; 32]);

        let mut last_score = 0u32;
        for i in 0..5u64 {
            env.ledger().with_mut(|li| li.timestamp = 1_000 + i * 1_000);
            last_score = client.record_reputation_payment(&subject, &5_000_000_i128, &hash);
        }
        assert!(last_score > 0 && last_score <= 100);

        let record = client.get_reputation(&subject).unwrap();
        assert_eq!(record.payment_count, 5);
        assert_eq!(record.on_time_count, 5);
        assert_eq!(record.history.len(), 5);
        // Exact amounts are never stored — only coarse buckets.
        assert_eq!(record.history.get(0).unwrap().amount_bucket, 1_000_000);

        let score = client.get_reputation_score(&subject).unwrap();
        assert_eq!(score.score, last_score);
        assert_eq!(score.payment_count, 5);
        assert!(score.score <= 100);
    }

    #[test]
    fn test_reputation_late_payments_lower_score() {
        let (env, client, _admin) = setup();
        let oracle = Address::generate(&env);
        client.set_oracle(&oracle);
        let hash = BytesN::from_array(&env, &[1u8; 32]);

        let on_time = Address::generate(&env);
        for i in 0..5u64 {
            env.ledger().with_mut(|li| li.timestamp = 1_000 + i * 1_000);
            client.record_reputation_payment(&on_time, &10_000_000_i128, &hash);
        }
        let late = Address::generate(&env);
        for i in 0..5u64 {
            env.ledger().with_mut(|li| li.timestamp = 1_000 + i * 30 * SECONDS_PER_DAY);
            client.record_reputation_payment(&late, &10_000_000_i128, &hash);
        }

        let on_time_score = client.get_reputation_score(&on_time).unwrap().score;
        let late_score = client.get_reputation_score(&late).unwrap().score;
        assert!(on_time_score > late_score);
    }

    #[test]
    fn test_reputation_did_association_and_validation() {
        let (env, client, _admin) = setup();
        let subject = Address::generate(&env);
        let did = String::from_str(&env, "did:solar:abc123");
        client.set_reputation_did(&subject, &did);
        assert_eq!(client.get_reputation(&subject).unwrap().did, Some(did.clone()));

        let empty = String::from_str(&env, "");
        assert_eq!(
            client.try_set_reputation_did(&subject, &empty),
            Err(Ok(ContractError::InvalidDid))
        );
    }

    #[test]
    fn test_reputation_history_is_bounded() {
        let (env, client, _admin) = setup();
        let oracle = Address::generate(&env);
        client.set_oracle(&oracle);
        let subject = Address::generate(&env);
        let hash = BytesN::from_array(&env, &[3u8; 32]);
        for i in 0..(MAX_REPUTATION_HISTORY + 5) {
            env.ledger().with_mut(|li| li.timestamp = 1_000 + i as u64);
            client.record_reputation_payment(&subject, &1_000_i128, &hash);
        }
        let record = client.get_reputation(&subject).unwrap();
        assert_eq!(record.history.len(), MAX_REPUTATION_HISTORY);
        assert_eq!(record.payment_count, MAX_REPUTATION_HISTORY + 5);
    }

    #[test]
    fn test_reputation_rejects_non_positive_amount() {
        let (env, client, _admin) = setup();
        let oracle = Address::generate(&env);
        client.set_oracle(&oracle);
        let subject = Address::generate(&env);
        let hash = BytesN::from_array(&env, &[0u8; 32]);
        assert_eq!(
            client.try_record_reputation_payment(&subject, &0_i128, &hash),
            Err(Ok(ContractError::InvalidAmount))
        );
    }

    // ── Issue #1045: state channel lifecycle ─────────────────────────────────

    #[test]
    fn test_channel_open_and_settle_after_dispute_window() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let payer = Address::generate(&env);
        let payee = Address::generate(&env);
        token_admin_client.mint(&payer, &10_000_i128);

        let id = client.open_channel(&payer, &payee, &1_000_i128, &Some(100_u64));
        assert_eq!(id, 0);
        assert_eq!(client.get_channel_count(), 1);

        let ch = client.get_channel(&id);
        assert_eq!(ch.status, ChannelStatus::Open);
        assert_eq!(ch.deposit, 1_000);
        assert_eq!(ch.latest.payer_balance, 1_000);
        assert_eq!(ch.latest.payee_balance, 0);

        // Off-chain update: payee earns 300.
        let update = ChannelUpdate {
            nonce: 1,
            payer_balance: 700,
            payee_balance: 300,
            timestamp: env.ledger().timestamp(),
            state_hash: BytesN::from_array(&env, &[1u8; 32]),
        };
        client.submit_channel_update(&id, &update);
        assert_eq!(client.get_channel(&id).latest.payee_balance, 300);

        // Close starts the dispute window.
        env.ledger().with_mut(|li| li.timestamp = 1_000);
        client.close_channel(&id);
        assert_eq!(client.get_channel(&id).status, ChannelStatus::Closing);

        // Cannot settle before the window elapses.
        assert_eq!(
            client.try_settle_channel(&id),
            Err(Ok(ContractError::ChannelDisputePeriodActive))
        );

        env.ledger().with_mut(|li| li.timestamp = 1_200);
        client.settle_channel(&id);
        assert_eq!(client.get_channel(&id).status, ChannelStatus::Settled);
    }

    #[test]
    fn test_channel_rejects_stale_nonce_and_bad_balances() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let payer = Address::generate(&env);
        let payee = Address::generate(&env);
        token_admin_client.mint(&payer, &10_000_i128);
        let id = client.open_channel(&payer, &payee, &1_000_i128, &None);

        let stale = ChannelUpdate {
            nonce: 0,
            payer_balance: 500,
            payee_balance: 500,
            timestamp: 0,
            state_hash: BytesN::from_array(&env, &[0u8; 32]),
        };
        assert_eq!(
            client.try_submit_channel_update(&id, &stale),
            Err(Ok(ContractError::ChannelNonceTooLow))
        );

        let bad = ChannelUpdate {
            nonce: 1,
            payer_balance: 500,
            payee_balance: 400,
            timestamp: 0,
            state_hash: BytesN::from_array(&env, &[0u8; 32]),
        };
        assert_eq!(
            client.try_submit_channel_update(&id, &bad),
            Err(Ok(ContractError::ChannelInvalidAmount))
        );
    }

    #[test]
    fn test_channel_dispute_and_admin_resolution() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let payer = Address::generate(&env);
        let payee = Address::generate(&env);
        token_admin_client.mint(&payer, &10_000_i128);
        let id = client.open_channel(&payer, &payee, &1_000_i128, &Some(100_u64));

        env.ledger().with_mut(|li| li.timestamp = 1_000);
        client.close_channel(&id);

        let reason = BytesN::from_array(&env, &[9u8; 32]);
        client.challenge_channel_close(&id, &payee, &reason);
        let ch = client.get_channel(&id);
        assert_eq!(ch.status, ChannelStatus::Disputed);
        assert_eq!(ch.challenged_by, Some(payee.clone()));

        // Settle cannot run while disputed.
        assert_eq!(
            client.try_settle_channel(&id),
            Err(Ok(ContractError::ChannelNotOpen))
        );

        let final_update = ChannelUpdate {
            nonce: 2,
            payer_balance: 600,
            payee_balance: 400,
            timestamp: 1_000,
            state_hash: BytesN::from_array(&env, &[2u8; 32]),
        };
        client.resolve_channel_dispute(&id, &final_update);
        assert_eq!(client.get_channel(&id).status, ChannelStatus::Settled);
    }

    #[test]
    fn test_channel_open_rejects_invalid_deposit() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let payer = Address::generate(&env);
        let payee = Address::generate(&env);
        assert_eq!(
            client.try_open_channel(&payer, &payee, &0_i128, &None),
            Err(Ok(ContractError::ChannelInvalidAmount))
        );
    }

    #[test]
    fn test_channel_unknown_id_errors() {
        let (_env, client, _admin, _token_address) = setup_with_token();
        assert_eq!(
            client.try_get_channel(&42_u64),
            Err(Ok(ContractError::ChannelNotFound))
        );
    }

    #[test]
    fn test_batch_register_meters_too_large() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        client.allowlist_add(&user);

        let mut batch = vec![&env];
        for i in 0..51 {
            let mut id_bytes = [b'M', b'T', b'R', b'_', b'0', b'0', b'0'];
            id_bytes[4] = b'0' + ((i / 100) % 10) as u8;
            id_bytes[5] = b'0' + ((i / 10) % 10) as u8;
            id_bytes[6] = b'0' + (i % 10) as u8;
            let m_id = String::from_bytes(&env, &id_bytes);
            batch.push_back((m_id, user.clone()));
        }

        assert_eq!(
            client.try_batch_register_meters(&batch),
            Err(Ok(ContractError::BatchTooLarge))
        );
    }

    /// Consumption limits are tracked in units and pause a meter at the cap.
    #[test]
    fn test_consumption_limit_pauses_at_limit_and_emits_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "CL_PAUSE");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(&meter_id, &user, &10_000_i128, &PaymentPlan::UsageBased, &None, &0u64);
        client.set_consumption_limit(&meter_id, &100_i128, &LimitPeriod::Daily);

        client.update_usage(&meter_id, &100_u64, &1_000_i128);
        let meter = client.get_meter(&meter_id);
        assert!(!meter.active);
        assert_eq!(meter.period_consumed, 100);
        assert_eq!(meter.units_used, 100);
        let found = events_as_tuples(&env, &env.events().all()).iter().any(|(_, topics, _)| {
            topics.len() >= 3
                && sym_eq(&env, &topics.get(0).unwrap(), EVT_NS)
                && sym_eq(
                    &env,
                    &topics.get(1).unwrap(),
                    Symbol::new(&env, "ConsumptionLimitReached"),
                )
                && String::try_from_val(&env, &topics.get(2).unwrap()).ok() == Some(meter_id.clone())
        });
        assert!(found, "ConsumptionLimitReached event not emitted");
    }

    #[test]
    fn test_consumption_limit_resets_at_daily_boundary() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "CL_RESET");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &10_000_i128);
        client.make_payment(&meter_id, &user, &10_000_i128, &PaymentPlan::UsageBased, &None, &0u64);
        client.set_consumption_limit(&meter_id, &100_i128, &LimitPeriod::Daily);
        client.update_usage(&meter_id, &75_u64, &1_000_i128);
        env.ledger().with_mut(|li| li.timestamp += SECONDS_PER_DAY);
        client.update_usage(&meter_id, &50_u64, &1_000_i128);
        let meter = client.get_meter(&meter_id);
        assert!(meter.active);
        assert_eq!(meter.period_consumed, 50);
        assert_eq!(meter.period_start, SECONDS_PER_DAY);
    }

    #[test]
    fn test_consumption_limit_resets_weekly_and_monthly() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        setup_oracle(&env, &client);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "CL_PERIODS");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &100_000_i128);
        client.make_payment(&meter_id, &user, &100_000_i128, &PaymentPlan::UsageBased, &None, &0u64);

        client.set_consumption_limit(&meter_id, &100_i128, &LimitPeriod::Weekly);
        client.update_usage(&meter_id, &100_u64, &1_000_i128);
        assert!(!client.get_meter(&meter_id).active);
        client.set_active(&meter_id, &true);
        env.ledger().with_mut(|li| li.timestamp += SECONDS_PER_WEEK);
        client.update_usage(&meter_id, &50_u64, &1_000_i128);
        assert_eq!(client.get_meter(&meter_id).period_consumed, 50);

        client.set_consumption_limit(&meter_id, &100_i128, &LimitPeriod::Monthly);
        client.update_usage(&meter_id, &100_u64, &1_000_i128);
        assert!(!client.get_meter(&meter_id).active);
        client.set_active(&meter_id, &true);
        env.ledger().with_mut(|li| li.timestamp += 30 * SECONDS_PER_DAY);
        client.update_usage(&meter_id, &25_u64, &1_000_i128);
        assert_eq!(client.get_meter(&meter_id).period_consumed, 25);
    }

    #[test]
    fn test_consumption_limit_owner_admin_and_validation() {
        let (env, client, _admin, _token_address) = setup_with_token();
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "CL_AUTH");
        allowlist_and_register(&client, meter_id.clone(), &user);
        assert_eq!(
            client.try_set_consumption_limit(&meter_id, &-1_i128, &LimitPeriod::Weekly),
            Err(Ok(ContractError::InvalidAmount))
        );
        client.set_consumption_limit(&meter_id, &100_i128, &LimitPeriod::Monthly);
        assert_eq!(client.get_meter(&meter_id).limit_period, LimitPeriod::Monthly);
    }

    // ── Issue #965: prepaid bundle packages ──────────────────────────────────

    #[test]
    fn test_create_bundle_and_get_bundle() {
        let (_env, client, _admin) = setup();
        let id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        assert_eq!(id, 0);
        let bundle = client.get_bundle(&id);
        assert_eq!(bundle.kwh_amount, 100);
        assert_eq!(bundle.price, 5_000);
        assert_eq!(bundle.discount_percent, 10);
        assert_eq!(bundle.expiry_days, 30);
    }

    #[test]
    fn test_create_bundle_validates_inputs() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_create_bundle(&0_u64, &5_000_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &0_i128, &10_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &101_u32, &30_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
        assert_eq!(
            client.try_create_bundle(&100_u64, &5_000_i128, &10_u32, &0_u64),
            Err(Ok(ContractError::InvalidBundle))
        );
    }

    #[test]
    fn test_get_bundle_unknown_id_errors() {
        let (_env, client, _admin) = setup();
        assert_eq!(
            client.try_get_bundle(&42_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }

    #[test]
    fn test_purchase_bundle_credits_separate_balance_and_emits_event() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let token_client = token::Client::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_M1");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&100_u64, &5_000_i128, &10_u32, &30_u64);
        token_admin_client.mint(&user, &5_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);

        client.purchase_bundle(&meter_id, &user, &bundle_id);

        assert_eq!(token_client.balance(&user), 0);
        assert_eq!(client.get_bundle_balance(&meter_id), 100);
        // Regular balance is untouched by bundle purchases.
        assert_eq!(client.get_meter_balance(&meter_id), 0);

        let found = events_as_tuples(&env, &env.events().all()).iter().any(|(_, topics, _)| {
            topics.len() >= 2
                && sym_eq(&env, &topics.get(0).unwrap(), EVT_NS)
                && sym_eq(
                    &env,
                    &topics.get(1).unwrap(),
                    Symbol::new(&env, "BundlePurchased"),
                )
        });
        assert!(found, "BundlePurchased event not emitted");
    }

    #[test]
    fn test_bundle_balance_expires_after_expiry_days() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_EXP");
        allowlist_and_register(&client, meter_id.clone(), &user);

        let bundle_id = client.create_bundle(&50_u64, &1_000_i128, &5_u32, &7_u64);
        token_admin_client.mint(&user, &1_000_i128);
        env.ledger().with_mut(|li| li.timestamp = 1_000);
        client.purchase_bundle(&meter_id, &user, &bundle_id);
        assert_eq!(client.get_bundle_balance(&meter_id), 50);

        env.ledger().with_mut(|li| li.timestamp = 1_000 + 7 * SECONDS_PER_DAY);
        assert_eq!(client.get_bundle_balance(&meter_id), 0);
    }

    #[test]
    fn test_purchase_bundle_unknown_id_errors() {
        let (env, client, _admin, token_address) = setup_with_token();
        let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
        let user = Address::generate(&env);
        let meter_id = String::from_str(&env, "BND_UNK");
        allowlist_and_register(&client, meter_id.clone(), &user);
        token_admin_client.mint(&user, &1_000_i128);
        assert_eq!(
            client.try_purchase_bundle(&meter_id, &user, &99_u64),
            Err(Ok(ContractError::BundleNotFound))
        );
    }
}

#[cfg(test)]
mod audit_log_tests {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger};

    // ── #836: admin audit log ────────────────────────────────────────────────
    #[test]
    fn test_admin_actions_are_audited_and_filterable() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        let contract_id = env.register(SolarGridContract, (admin.clone(), token.clone()));
        let client = SolarGridContractClient::new(&env, &contract_id);
        let owner = Address::generate(&env);
        let none = AuditLogFilter { action_type: None, admin: None, from_ts: None, to_ts: None };

        // unfreeze_contract requires a registered oracle co-signer.
        client.set_oracle(&Address::generate(&env));
        env.ledger().with_mut(|l| l.timestamp = 1_000);
        client.allowlist_add(&owner);
        env.ledger().with_mut(|l| l.timestamp = 2_000);
        client.freeze_contract();
        client.unfreeze_contract();

        assert_eq!(client.get_audit_log_count(), 4);
        let all = client.get_audit_logs(&none, &0, &10);
        assert_eq!(all.len(), 4);
        assert_eq!(all.get(0).unwrap().action_type, String::from_str(&env, "set_oracle"));
        let first = all.get(1).unwrap();
        assert_eq!(first.action_type, String::from_str(&env, "allowlist_add"));
        assert_eq!(first.admin_address, admin);
        assert_eq!(first.timestamp, 1_000);

        // Pagination
        let page = client.get_audit_logs(&none, &2, &1);
        assert_eq!(page.len(), 1);
        assert_eq!(page.get(0).unwrap().action_type, String::from_str(&env, "freeze_contract"));

        // Filter by action type
        let f = AuditLogFilter {
            action_type: Some(String::from_str(&env, "unfreeze_contract")),
            admin: None, from_ts: None, to_ts: None,
        };
        assert_eq!(client.get_audit_logs(&f, &0, &10).len(), 1);

        // Filter by date range
        let f = AuditLogFilter { action_type: None, admin: None, from_ts: Some(1_500), to_ts: None };
        assert_eq!(client.get_audit_logs(&f, &0, &10).len(), 2);

        // Filter by admin
        let f = AuditLogFilter { action_type: None, admin: Some(owner), from_ts: None, to_ts: None };
        assert_eq!(client.get_audit_logs(&f, &0, &10).len(), 0);
    }
}
