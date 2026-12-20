# 0001. SQLite over PostgreSQL for the backend data store

- Status: accepted
- Date: 2026-12-20
- Related: `backend/src/lib/usageEvents.ts`, `backend/src/lib/metrics.ts`, #253, #1407

## Context

The backend persists meter usage events and small amounts of operational state. The source of truth for balances and access lives on-chain; the database is a local cache and history log. Deployments are frequently single-node (Docker Compose, edge boxes).

## Decision

Use SQLite via `better-sqlite3` as the embedded data store.

## Consequences

- Zero extra infrastructure; the DB is a single file that ships with the container volume.
- Synchronous, fast queries for the small write volume we have.
- Single-writer model limits horizontal scaling; a move to multiple backend replicas would require migrating.

## Alternatives

- **PostgreSQL** — robust and scalable, but adds an operational dependency disproportionate to a cache/history workload.
- **No persistence** — loses historical reporting (#253).
