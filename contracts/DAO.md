# Decentralized Governance DAO (`contracts/dao`)

## Overview

The Stellar Solar Grid Decentralized Autonomous Organization (DAO) replaces centralized single-admin control with community-driven governance over platform parameters, protocol upgrades, and DAO treasury allocations.

## Architecture & Core Features

1. **Governance Token (`sGOV`)**:
   - Grants holders the right to create proposals and vote on active governance measures.
   - Managed via `mint_governance_tokens` and `token_balance`.

2. **Proposal Lifecycle**:
   - **Creation (`create_proposal`)**: Any member holding `sGOV` tokens can propose changes to platform parameters (`parameter_key`, `parameter_value`) or request a treasury grant (`treasury_recipient`, `treasury_amount`).
   - **Voting (`cast_vote`)**: Supports both **Token-Weighted Voting** ($1 \text{ token} = 1 \text{ vote}$) and **Quadratic Voting** ($\text{weight} = \lfloor\sqrt{\text{tokens}}\rfloor$) to prevent whale dominance.
   - **Queueing (`queue_proposal`)**: Once the voting period concludes, proposals meeting `QuorumVotes` with a majority of `votes_for` transition to `Queued` with an enforced `execution_eta`.
   - **Time-Locked Execution (`execute_proposal`)**: Approved and queued proposals can only be executed after `TimelockDelay` seconds have elapsed, giving community members time to review upcoming changes.

3. **DAO Treasury Management**:
   - Community funds are held in the DAO treasury (`deposit_treasury`, `treasury_balance`) and can only be disbursed via executed governance proposals.

4. **Frontend Governance Portal**:
   - Located at `frontend/src/components/GovernancePortal.tsx`.
   - Allows users to view their governance balance, inspect treasury reserves, submit new proposals, choose between quadratic and token-weighted voting, and execute time-locked proposals.

5. **Treasury Multi-Sig for Large Spends (#1329)**:
   - Spends strictly above `TREASURY_MULTISIG_THRESHOLD` (10,000 treasury units) additionally require M-of-N approval from **TreasurySigners** held in the `multisig_wallet` contract, on top of a passing vote and the time-lock. `execute_proposal` calls `consume_treasury_spend(dao_proposal_id, recipient, amount)` on the configured multisig contract and fails closed (no funds move) if it is unconfigured or approvals are short. Spends at/below the threshold execute on vote + time-lock alone.
   - Flow for a large spend: create + pass + queue the DAO proposal → open the approval record with `propose_treasury_spend` on the multisig wallet → treasury signers call `approve_treasury_spend` until M-of-N → anyone executes the DAO proposal after the time-lock; the approval is consumed exactly once.
   - Signer administration rides the same vote → queue → time-lock → execute path (there is no separate proposal-category type) via reserved `parameter_key`s, with the address concerned in `treasury_recipient` and `treasury_amount = 0`: `TS_MSIG` sets the multisig contract address, `TS_ADD`/`TS_DEL` appoint/remove a TreasurySigner, `TS_CFG` sets M (`parameter_value`). The multisig wallet only accepts signer changes authorized by the DAO contract address (set once via its N-of-M `set_treasury_governance`), so there is no admin shortcut around governance.
   - Backend: `GET /api/governance/treasury/signers` returns the signer list, threshold/M configuration and pending approvals (reads `TREASURY_MULTISIG_CONTRACT_ID`; reports `configured: false` when unset).
