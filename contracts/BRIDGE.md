# Cross-Chain Bridge for Multi-Blockchain Support (`contracts/bridge`)

## Overview

The Stellar Solar Grid Cross-Chain Bridge enables seamless interoperability between the **Stellar (Soroban)** network and EVM-compatible blockchains including **Ethereum**, **Polygon PoS**, **Arbitrum**, and the separately identified **Polygon zkEVM Cardona** destination.

## Architecture

1. **Stellar Bridge Contract (`contracts/bridge/src/lib.rs`)**:
   - Locks native `SOLAR` liquidity on Stellar (`wrap_to_chain`) and emits verifiable `BridgeReceipt` records with monotonic nonces.
   - Verifies external burn proofs (`unwrap_from_chain`) to release native `SOLAR` tokens back to users on Stellar.
   - Aggregates balances across Stellar, Ethereum, Polygon PoS, Arbitrum, and Polygon zkEVM Cardona via `unified_balance`.
   - Processes direct cross-chain utility meter payments (`cross_chain_payment`).

2. **Target Chain EVM Contract (`contracts/bridge/evm/SolarGridBridge.sol`)**:
   - Mints wrapped `wSOLAR` tokens upon verified Stellar lock events (`mintWrapped`).
   - Burns `wSOLAR` on unwrap requests (`burnAndUnwrap`) and cross-chain meter payments (`paySolarMeterCrossChain`).

3. **Frontend Multi-Chain Portal (`frontend/src/components/CrossChainBridgePortal.tsx`)**:
   - Provides an interactive chain selector, unified multi-chain balance view, wrap/unwrap controls, and cross-chain meter payment settlement.

---

## Security Audit Report

| Control Area | Vulnerability Checked | Mitigation Implemented | Status |
| :--- | :--- | :--- | :--- |
| **Replay Protection** | Duplicate redemption of cross-chain unwrap proofs | Strictly tracks `ProcessedNonce(external_nonce)` on Soroban and `processedStellarNonces[stellarNonce]` on EVM | Passed |
| **Liquidity Invariant** | Unwrapping more tokens than locked on Stellar | Enforces `LockedLiquidity >= amount` and `WrappedBalance >= amount` prior to state mutation | Passed |
| **Emergency Circuit Breaker** | Exploit or validator compromise on external chain | Admin-authenticated `set_paused` / `whenNotPaused` guard halts wrap, unwrap, and payment entrypoints | Passed |
| **Authorization** | Unauthorized token locking or burning | Enforces `sender.require_auth()` on Soroban and `msg.sender` balance checks on EVM | Passed |


## Polygon zkEVM Cardona testnet configuration (#1319)

The bridge models Cardona separately from Polygon PoS as `TargetChain::PolygonZkEvmCardona` (chain ID `2442`), so the two destinations never share wrapped-balance keys. Public configuration is kept in `contracts/bridge/networks/polygon-zkevm-cardona.json`; set `POLYGON_ZK_RPC_URL` and `POLYGON_ZK_CHAIN_ID` for deployment tooling. `EnergyServiceMarketplace.sol` can be compiled and deployed through the isolated Hardhat project in `contracts/evm`:

```sh
cd contracts/evm
npm install
npm run compile
POLYGON_ZK_DEPLOYER_PRIVATE_KEY=<test-only-key> \
ALLOW_DEPRECATED_POLYGON_ZKEVM=true npm run deploy:polygon-zk:testnet
```

**Lifecycle warning:** Polygon's current documentation marks zkEVM deprecated. Polygon reports that the Mainnet Beta sequencer was sunset on July 3, 2026 and no longer produces blocks. Cardona was published with RPC `https://rpc.cardona.zkevm-rpc.com` and chain ID `2442`, but its current availability must be verified before deployment. The deployment script checks both the chain ID and that the latest block is less than one hour old; it also requires an explicit `ALLOW_DEPRECATED_POLYGON_ZKEVM=true` opt-in. Do not use this network for new production integrations. The requested testnet deployment is not claimed by this code change; the script will fail closed if the testnet is unavailable. Official references: [Polygon zkEVM sunset status](https://polygon.technology/polygon-zkevm), [Cardona testnet parameters](https://polygon.technology/blog/polygon-pos-and-polygon-zkevm-new-testnets-for-polygon-protocols), and [Polygon network guidance](https://docs.polygon.technology/tools/wallets/metamask/add-polygon-network).

### Gas cost comparison with Arbitrum

Gas cost is a time-varying quote, not a fixed chain property: compare the same marketplace operation with each live network's `eth_estimateGas`, then multiply by that network's effective gas price and include its L1 data-posting fee. The Hardhat deployment output records actual deployment `gasUsed` and transaction hash when a live Cardona deployment is possible. **No current Cardona-vs-Arbitrum fee quote is available while Cardona is not producing fresh blocks**, so a numeric comparison is intentionally omitted rather than fabricated. Arbitrum One uses chain ID `42161`; Cardona's historical chain ID is `2442`.
