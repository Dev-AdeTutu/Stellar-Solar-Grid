# Meter Shadow State (#1081)

Implemented in `src/lib/shadows.ts`, exposed at `/api/shadows`. Follows the device-shadow pattern.

- **desired** – what the backend/user wants (e.g. `{ "relay": "on", "tariff": "peak" }`).
- **reported** – what the meter last reported.
- **delta** – desired keys whose value differs from reported; pushed to the device on reconnect.

Setting a key to `null` removes it.

## Sync flow

1. Meter offline → `PATCH /desired` updates accumulate (`pending: true`).
2. Meter reconnects → `POST /sync` returns `delta`; the bridge sends it to the device.
3. Device applies and calls `PATCH /reported`; the delta shrinks to `{}`.

## Conflict resolution

When a reported value differs from a desired value for the same key, the
deployment-wide `SHADOW_CONFLICT_STRATEGY` env var (#1376) decides:

| Strategy | Behaviour |
|---|---|
| `last-write-wins` (default) | Most recently written side wins (per-key timestamps; ties keep desired). |
| `merge-additive` | Numbers sum, booleans OR, strings (and other types) prefer reported. |
| `report-wins` | The physical meter's reported state always wins. |

`?strategy=` on `PATCH /:meterId/reported` overrides it for one request and also
accepts the legacy values `desired_wins`, `reported_wins` and `latest_wins`.
`GET /:meterId` returns the active strategy as `conflictStrategy`.

Each resolution is logged as a `conflict` history entry and the discarded delta
(the losing side's value, or both inputs for `merge-additive`) is written to
`meter_events` as a `shadow_conflict` event.

## History

Every change increments `version` and is appended to history (`desired`, `reported`, `sync`, `conflict`), capped at 500 entries per meter. `GET /api/shadows/:meterId/history?limit=100` returns newest first.

## Endpoints

`GET /:meterId`, `PATCH /:meterId/desired`, `PATCH /:meterId/reported`, `POST /:meterId/sync`, `POST /:meterId/offline`, `GET /:meterId/history`.

Frontend: `/shadows` shows desired and reported state side by side with the delta highlighted.
