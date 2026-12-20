# 0002. Soroban (Stellar) over EVM for smart contracts

- Status: accepted
- Date: 2026-12-20
- Related: `contracts/solar_grid/src/lib.rs`, `backend/src/lib/stellar.ts`, #1407

## Context

Target users make frequent micro-payments for solar energy in emerging markets. Fees must be fractions of a cent, finality fast, and on/off-ramps to local currency available.

## Decision

Implement the PAYG contract in Rust on Soroban, Stellar's smart-contract platform.

## Consequences

- Very low, predictable fees and ~5s finality suit micro-payments.
- Access to Stellar anchors for local fiat on/off-ramps.
- Rust/Soroban has a smaller ecosystem and tooling than Solidity/EVM.

## Alternatives

- **Ethereum L1** — fees too high for micro-payments.
- **EVM L2s** — cheaper, but weaker fiat ramp coverage in target regions and bridge complexity.
