# 0004. Opossum circuit breaker for Stellar RPC resilience

- Status: accepted
- Date: 2026-12-20
- Related: `backend/src/lib/stellar.ts`, #1407

## Context

The backend depends on the Soroban RPC endpoint. When RPC is degraded, unbounded retries pile up requests, exhaust resources and slow every route.

## Decision

Wrap Stellar RPC calls in an [Opossum](https://github.com/nodeshift/opossum) circuit breaker that fails fast when the error rate crosses a threshold and probes recovery in half-open state.

## Consequences

- Fast failure and clear 503s instead of cascading timeouts.
- Breaker state is exposable as a metric.
- Thresholds need tuning; misconfiguration can trip on transient blips.

## Alternatives

- **Retry with backoff only** — still amplifies load during outages.
- **Hand-rolled breaker** — more code to maintain than a mature library.
