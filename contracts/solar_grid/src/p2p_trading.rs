//! Peer-to-Peer (P2P) Energy Trading (Issue #978).
//!
//! Allows solar energy producers with excess capacity to list energy for sale,
//! and consumers to buy directly from peers with automatic order matching and settlement.

use crate::{ContractError, SolarGridContract, SolarGridContractArgs, SolarGridContractClient, EVT_NS};
use soroban_sdk::{contractimpl, contracttype, token, Address, Env, String, Symbol, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EnergyListing {
    pub listing_id: u64,
    pub seller: Address,
    pub kwh_available: u64,
    pub price_per_kwh: i128,
    pub active: bool,
    pub created_at: u64,
}

/// A completed peer trade, recorded so the buyer can rate the seller (#1408).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EnergyTrade {
    pub trade_id: u64,
    pub listing_id: u64,
    pub seller: Address,
    pub buyer: Address,
    pub kwh: u64,
    pub total_price: i128,
    pub rated: bool,
    pub completed_at: u64,
}

/// Seller reputation: `score_x10` is the recency-weighted average of the
/// last 20 ratings scaled by 10 (one decimal place, e.g. 43 = 4.3).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SellerReputation {
    pub score_x10: u32,
    pub review_count: u32,
}

/// Number of most recent ratings used for reputation.
const REPUTATION_WINDOW: u32 = 20;

#[contracttype]
#[derive(Clone)]
pub enum P2PKey {
    ListingCount,
    Listing(u64),
    ActiveListingIds,
    TradeCount,
    Trade(u64),
    SellerRatings(Address),
    SellerReviewCount(Address),
}

#[contractimpl]
impl SolarGridContract {
    /// List excess energy for sale on the peer-to-peer marketplace.
    /// Emits `EnergyListed`.
    pub fn list_energy_for_sale(
        env: Env,
        seller: Address,
        kwh_available: u64,
        price_per_kwh: i128,
    ) -> Result<u64, ContractError> {
        seller.require_auth();
        Self::require_not_paused(&env)?;

        if kwh_available == 0 || price_per_kwh <= 0 {
            return Err(ContractError::InvalidEnergyListing);
        }

        let count: u64 = env
            .storage()
            .persistent()
            .get(&P2PKey::ListingCount)
            .unwrap_or(0);
        let listing_id = count + 1;
        env.storage().persistent().set(&P2PKey::ListingCount, &listing_id);

        let created_at = env.ledger().timestamp();
        let listing = EnergyListing {
            listing_id,
            seller: seller.clone(),
            kwh_available,
            price_per_kwh,
            active: true,
            created_at,
        };

        env.storage()
            .persistent()
            .set(&P2PKey::Listing(listing_id), &listing);

        let mut active_ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&P2PKey::ActiveListingIds)
            .unwrap_or_else(|| Vec::new(&env));
        active_ids.push_back(listing_id);
        env.storage()
            .persistent()
            .set(&P2PKey::ActiveListingIds, &active_ids);

        env.events().publish(
            (EVT_NS, Symbol::new(&env, "energy_listed"), listing_id),
            (seller, kwh_available, price_per_kwh),
        );

        Ok(listing_id)
    }

    /// Internal helper to execute peer energy purchase
    fn execute_peer_buy(
        env: &Env,
        buyer: &Address,
        listing_id: u64,
        kwh_to_buy: u64,
    ) -> Result<i128, ContractError> {
        Self::require_not_paused(env)?;

        if kwh_to_buy == 0 {
            return Err(ContractError::InvalidEnergyListing);
        }

        let mut listing: EnergyListing = env
            .storage()
            .persistent()
            .get(&P2PKey::Listing(listing_id))
            .ok_or(ContractError::EnergyListingNotFound)?;

        if !listing.active {
            return Err(ContractError::EnergyListingInactive);
        }

        if kwh_to_buy > listing.kwh_available {
            return Err(ContractError::InsufficientEnergyAvailable);
        }

        let total_price = (kwh_to_buy as i128)
            .checked_mul(listing.price_per_kwh)
            .ok_or(ContractError::ArithmeticOverflow)?;

        // Transfer payment token from buyer to seller
        let token_address = Self::get_token_address(env)?;
        let token_client = token::Client::new(env, &token_address);
        token_client.transfer(buyer, &listing.seller, &total_price);

        listing.kwh_available -= kwh_to_buy;
        if listing.kwh_available == 0 {
            listing.active = false;
        }
        env.storage()
            .persistent()
            .set(&P2PKey::Listing(listing_id), &listing);

        if !listing.active {
            let active_ids: Vec<u64> = env
                .storage()
                .persistent()
                .get(&P2PKey::ActiveListingIds)
                .unwrap_or_else(|| Vec::new(env));
            let mut new_active_ids = Vec::new(env);
            for i in 0..active_ids.len() {
                let id = active_ids.get(i).unwrap();
                if id != listing_id {
                    new_active_ids.push_back(id);
                }
            }
            env.storage()
                .persistent()
                .set(&P2PKey::ActiveListingIds, &new_active_ids);
        }

        let trade_id: u64 = env
            .storage()
            .persistent()
            .get(&P2PKey::TradeCount)
            .unwrap_or(0u64)
            + 1;
        env.storage().persistent().set(&P2PKey::TradeCount, &trade_id);
        env.storage().persistent().set(
            &P2PKey::Trade(trade_id),
            &EnergyTrade {
                trade_id,
                listing_id,
                seller: listing.seller.clone(),
                buyer: buyer.clone(),
                kwh: kwh_to_buy,
                total_price,
                rated: false,
                completed_at: env.ledger().timestamp(),
            },
        );

        env.events().publish(
            (EVT_NS, Symbol::new(env, "energy_traded"), listing_id),
            (listing.seller.clone(), buyer.clone(), kwh_to_buy, total_price, trade_id),
        );

        Ok(total_price)
    }

    /// Purchase energy directly from a specific peer listing.
    /// Settles payment via the contract's configured token from buyer to seller.
    /// Emits `EnergyTraded`.
    pub fn buy_energy_from_peer(
        env: Env,
        buyer: Address,
        listing_id: u64,
        kwh_to_buy: u64,
    ) -> Result<i128, ContractError> {
        Self::require_not_paused(&env)?;
        buyer.require_auth();
        Self::execute_peer_buy(&env, &buyer, listing_id, kwh_to_buy)
    }

    /// Automatically find the best priced active listing satisfying the requested kWh and price cap.
    pub fn match_and_buy_energy(
        env: Env,
        buyer: Address,
        kwh_needed: u64,
        max_price_per_kwh: i128,
    ) -> Result<i128, ContractError> {
        buyer.require_auth();
        Self::require_not_paused(&env)?;

        if kwh_needed == 0 {
            return Err(ContractError::InvalidEnergyListing);
        }

        let active_ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&P2PKey::ActiveListingIds)
            .unwrap_or_else(|| Vec::new(&env));

        let mut best_id: Option<u64> = None;
        let mut lowest_price = i128::MAX;

        for i in 0..active_ids.len() {
            let id = active_ids.get(i).unwrap();
            if let Some(listing) = env
                .storage()
                .persistent()
                .get::<_, EnergyListing>(&P2PKey::Listing(id))
            {
                if listing.active
                    && listing.kwh_available >= kwh_needed
                    && listing.price_per_kwh <= max_price_per_kwh
                    && listing.price_per_kwh < lowest_price
                {
                    lowest_price = listing.price_per_kwh;
                    best_id = Some(id);
                }
            }
        }

        if let Some(id) = best_id {
            Self::execute_peer_buy(&env, &buyer, id, kwh_needed)
        } else {
            Err(ContractError::EnergyListingNotFound)
        }
    }

    /// Cancel an active energy listing.
    pub fn cancel_energy_listing(
        env: Env,
        seller: Address,
        listing_id: u64,
    ) -> Result<(), ContractError> {
        seller.require_auth();
        Self::require_not_paused(&env)?;

        let mut listing: EnergyListing = env
            .storage()
            .persistent()
            .get(&P2PKey::Listing(listing_id))
            .ok_or(ContractError::EnergyListingNotFound)?;

        if listing.seller != seller {
            return Err(ContractError::Unauthorized);
        }

        listing.active = false;
        env.storage()
            .persistent()
            .set(&P2PKey::Listing(listing_id), &listing);

        let active_ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&P2PKey::ActiveListingIds)
            .unwrap_or_else(|| Vec::new(&env));
        let mut new_active_ids = Vec::new(&env);
        for i in 0..active_ids.len() {
            let id = active_ids.get(i).unwrap();
            if id != listing_id {
                new_active_ids.push_back(id);
            }
        }
        env.storage()
            .persistent()
            .set(&P2PKey::ActiveListingIds, &new_active_ids);

        Ok(())
    }

    /// Get listing details by ID.
    pub fn get_energy_listing(env: Env, listing_id: u64) -> Result<EnergyListing, ContractError> {
        env.storage()
            .persistent()
            .get(&P2PKey::Listing(listing_id))
            .ok_or(ContractError::EnergyListingNotFound)
    }

    /// Get paginated list of active energy listings.
    pub fn get_active_energy_listings(env: Env, offset: u32, limit: u32) -> Vec<EnergyListing> {
        let active_ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&P2PKey::ActiveListingIds)
            .unwrap_or_else(|| Vec::new(&env));

        let mut results = Vec::new(&env);
        let end = (offset + limit).min(active_ids.len());
        for i in offset..end {
            let id = active_ids.get(i).unwrap();
            if let Some(listing) = env
                .storage()
                .persistent()
                .get::<_, EnergyListing>(&P2PKey::Listing(id))
            {
                if listing.active {
                    results.push_back(listing);
                }
            }
        }
        results
    }

    /// Rate the seller of a completed trade (1-5). Only the trade's buyer may
    /// rate, once per trade. Emits `rating_submitted` (#1408).
    pub fn rate_seller(
        env: Env,
        buyer: Address,
        trade_id: u64,
        score: u32,
        comment: String,
    ) -> Result<SellerReputation, ContractError> {
        Self::require_not_paused(&env)?;
        buyer.require_auth();

        if !(1..=5).contains(&score) {
            return Err(ContractError::InvalidRating);
        }

        let mut trade: EnergyTrade = env
            .storage()
            .persistent()
            .get(&P2PKey::Trade(trade_id))
            .ok_or(ContractError::TradeNotFound)?;
        if trade.buyer != buyer {
            return Err(ContractError::NotTradeBuyer);
        }
        if trade.rated {
            return Err(ContractError::AlreadyRated);
        }
        trade.rated = true;
        env.storage().persistent().set(&P2PKey::Trade(trade_id), &trade);

        let seller = trade.seller.clone();
        let ratings: Vec<u32> = env
            .storage()
            .persistent()
            .get(&P2PKey::SellerRatings(seller.clone()))
            .unwrap_or_else(|| Vec::new(&env));
        let mut recent = Vec::new(&env);
        let skip = if ratings.len() >= REPUTATION_WINDOW { ratings.len() - REPUTATION_WINDOW + 1 } else { 0 };
        for i in skip..ratings.len() {
            recent.push_back(ratings.get(i).unwrap());
        }
        recent.push_back(score);
        env.storage()
            .persistent()
            .set(&P2PKey::SellerRatings(seller.clone()), &recent);

        let count: u32 = env
            .storage()
            .persistent()
            .get(&P2PKey::SellerReviewCount(seller.clone()))
            .unwrap_or(0u32)
            + 1;
        env.storage()
            .persistent()
            .set(&P2PKey::SellerReviewCount(seller.clone()), &count);

        env.events().publish(
            (EVT_NS, Symbol::new(&env, "rating_submitted"), trade_id),
            (buyer, seller.clone(), score, comment),
        );

        Ok(Self::get_seller_reputation(env, seller))
    }

    /// Recency-weighted average of the seller's last 20 ratings (newest has
    /// the highest weight), scaled by 10 and rounded to one decimal place.
    pub fn get_seller_reputation(env: Env, seller: Address) -> SellerReputation {
        let ratings: Vec<u32> = env
            .storage()
            .persistent()
            .get(&P2PKey::SellerRatings(seller.clone()))
            .unwrap_or_else(|| Vec::new(&env));
        let review_count: u32 = env
            .storage()
            .persistent()
            .get(&P2PKey::SellerReviewCount(seller))
            .unwrap_or(0u32);
        let mut weighted: u64 = 0;
        let mut weights: u64 = 0;
        for i in 0..ratings.len() {
            let w = (i + 1) as u64;
            weighted += ratings.get(i).unwrap() as u64 * w;
            weights += w;
        }
        let score_x10 = if weights == 0 { 0 } else { ((weighted * 10 + weights / 2) / weights) as u32 };
        SellerReputation { score_x10, review_count }
    }

    pub fn get_energy_trade(env: Env, trade_id: u64) -> Result<EnergyTrade, ContractError> {
        env.storage()
            .persistent()
            .get(&P2PKey::Trade(trade_id))
            .ok_or(ContractError::TradeNotFound)
    }
}
