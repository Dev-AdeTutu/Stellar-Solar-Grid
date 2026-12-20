# 0005. Next.js App Router over Vite SPA for the frontend

- Status: accepted
- Date: 2026-12-20
- Related: `frontend/src/app/`, `frontend/package.json`, #1407

## Context

The frontend serves users on low-end devices and slow networks and needs good first-load performance, routing and a path to server-rendered pages.

## Decision

Use Next.js with the App Router (`frontend/src/app`).

## Consequences

- File-based routing, code splitting and SSR/SSG out of the box.
- Layouts and server components reduce client JS.
- More framework conventions to learn than a plain SPA; wallet code must run client-side only.

## Alternatives

- **Vite + React SPA** — faster dev server, but everything ships client-side and routing/SSR must be assembled manually.
