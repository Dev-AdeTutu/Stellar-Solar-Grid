# Issue #886: Global Rate Limiting

Every request is charged to an IP-based fixed-window quota before JSON parsing. If a valid `X-API-Key` is present, the owning provider is also charged to a tier quota based on the key's `read`, `write`, or `admin` permission. The tighter payment and write limiters remain in force for their routes.

Configure `RATE_LIMIT_WINDOW_MS` and `RATE_LIMIT_MAX` for the shared IP quota, and `RATE_LIMIT_USER_READ_MAX`, `RATE_LIMIT_USER_WRITE_MAX`, and `RATE_LIMIT_USER_ADMIN_MAX` for provider quotas. Configure `REDIS_URL` to share atomic counters across replicas; without Redis the backend falls back to a bounded process-local store. `TRUST_PROXY_HOPS` must match the trusted proxy chain or clients may be misidentified. Responses include `X-RateLimit-*`, `RateLimit-*`, and `Retry-After` headers; CORS exposes those headers to browser clients.

# Issue #882: Email Notifications

`POST /api/email-notifications/price-alert` sends an admin-triggered price alert. Billing notifications are emitted for successful meter payments and generated bills, and low-balance email notifications use the meter's billing account address. `GET /api/email-notifications/manage?token=...` offers per-event controls; signed tokens are linked in delivered messages. `GET /api/email-notifications/unsubscribe?token=...` displays a confirmation page and the subsequent form POST unsubscribes from all email categories.

Set `EMAIL_PROVIDER` to `resend`, `sendgrid`, or `log`, and configure the corresponding provider API key, `EMAIL_FROM`, `EMAIL_PREFERENCES_SECRET`, and `EMAIL_PREFERENCES_BASE_URL`. The log provider does not deliver mail. Delivery rates are provider/deployment dependent and must be measured from provider events; the application cannot guarantee a 95% deliverability rate by itself.

# Issue #885: Grid Stability

Device voltage and frequency readings are accepted over `solargrid/devices/{deviceId}/telemetry`, HTTP `POST /api/devices/:id/performance`, and GraphQL `recordDevicePerformance`. `GET /api/devices/:id/stability?days=7` returns the measured-readings stability score and historical anomalies. Anomalies are persisted and sent to device-owner webhooks with a per-device/metric 15-minute alert cooldown. Set `GRID_VOLTAGE_MIN_V`, `GRID_VOLTAGE_MAX_V`, `GRID_FREQUENCY_MIN_HZ`, and `GRID_FREQUENCY_MAX_HZ` to match the local grid standard.
# Backend API

This document describes the backend HTTP API surface.

## Energy Forecasting Service (#881)

`GET /api/weather/energy-forecast`

Returns hourly production and/or consumption estimates for up to 48 hours. At
least one of `meterId` or `deviceId` is required. A `deviceId` must identify a
registered `solar_panel`; its `ratedPowerW`, `latitude`, and `longitude` specs
are used when available. `lat` and `lon` may be supplied explicitly and are
required for meter-only requests. `hours` defaults to 48 and may be an integer
from 1 through 48.

Example:

```text
GET /api/weather/energy-forecast?meterId=METER_01&deviceId=PANEL_01&hours=48
```

Consumption training reads the previous 90 days of meter usage and converts
the platform's milli-kWh event units to kWh. Production training uses the
previous 90 days of registered solar-panel performance telemetry. Both models
use a regularized seasonal regression over hour-of-day and weekday features;
missing hours are treated as zero. OpenWeather hourly cloud cover and
temperature adjust production estimates; temperature adjusts consumption
estimates. Precipitation probability is included as forecast context. Models retrain at
startup and every six hours by default; configure the interval with
`ENERGY_FORECAST_RETRAIN_INTERVAL_MS`.

The response includes per-stream `trainingSamples`, `accuracyPct`, and
`trainedAt`. Accuracy is a held-out weighted absolute-error score and is `null`
when there is no usable validation history; the service does not claim a fixed
accuracy for meters or sites without representative historical data.

```json
{
  "horizonHours": 48,
  "weatherStale": false,
  "models": {
    "production": { "algorithm": "seasonal-ridge", "trainingSamples": 1200, "accuracyPct": 91.2 },
    "consumption": { "algorithm": "seasonal-ridge", "trainingSamples": 2160, "accuracyPct": 88.5 }
  },
  "forecast": [
    {
      "timestamp": "2026-09-29T12:00:00.000Z",
      "productionKwh": 2.15,
      "consumptionKwh": 0.42,
      "weather": { "temperatureC": 22, "cloudCoverPct": 18, "productionFactor": 0.91 }
    }
  ]
}
```

## Energy Grid Simulation Tool (#909)

The simulation tool lets operators test grid scenarios, inspect grid state,
run what-if analyses, and generate impact reports for capacity planning.

### Simulation engine

`POST /api/grid/simulate`

Runs a simulation for a given scenario and returns the resulting grid state.

Request body:

```json
{
  "scenario": {
    "name": "peak-summer-demand",
    "durationHours": 24,
    "stepMinutes": 15,
    "nodes": [
      { "id": "gen-1", "type": "generator", "capacityMw": 500, "outputMw": 420 },
      { "id": "load-1", "type": "load", "demandMw": 380 }
    ],
    "links": [
      { "from": "gen-1", "to": "load-1", "capacityMw": 600 }
    ]
  }
}
```

Response body:

```json
{
  "scenarioId": "peak-summer-demand",
  "status": "ok",
  "steps": [
    {
      "t": 0,
      "nodes": [
        { "id": "gen-1", "outputMw": 420, "utilization": 0.84 },
        { "id": "load-1", "demandMw": 380, "served": true }
      ],
      "links": [
        { "from": "gen-1", "to": "load-1", "flowMw": 380, "utilization": 0.63 }
      ]
    }
  ],
  "summary": {
    "peakDemandMw": 380,
    "unservedMw": 0,
    "overloadedLinks": []
  }
}
```

### Scenario builder

`POST /api/grid/scenarios`

Creates a reusable scenario definition. The body accepts the same `scenario`
object as the simulate endpoint.

`GET /api/grid/scenarios` — list saved scenarios.

`GET /api/grid/scenarios/{id}` — fetch a single scenario.

`PUT /api/grid/scenarios/{id}` — update a scenario.

`DELETE /api/grid/scenarios/{id}` — remove a scenario.

### Visualization

`GET /api/grid/scenarios/{id}/state`

Returns the latest simulated grid state as a render-ready payload for the
frontend (nodes with positions/status and links with flow values).

```json
{
  "scenarioId": "peak-summer-demand",
  "nodes": [
    { "id": "gen-1", "type": "generator", "status": "nominal", "utilization": 0.84 },
    { "id": "load-1", "type": "load", "status": "served", "utilization": 0.63 }
  ],
  "links": [
    { "from": "gen-1", "to": "load-1", "flowMw": 380, "status": "nominal" }
  ]
}
```

### What-if analysis

`POST /api/grid/scenarios/{id}/what-if`

Applies one or more overrides to a scenario and returns the delta against the
baseline simulation.

Request body:

```json
{
  "overrides": [
    { "nodeId": "gen-1", "field": "outputMw", "value": 300 },
    { "nodeId": "load-1", "field": "demandMw", "value": 450 }
  ]
}
```

Response body:

```json
{
  "baseline": { "unservedMw": 0, "peakDemandMw": 380 },
  "modified": { "unservedMw": 70, "peakDemandMw": 450 },
  "delta": { "unservedMw": 70, "peakDemandMw": 70 }
}
```

### Report generation

`POST /api/grid/scenarios/{id}/report`

Generates an impact report for a scenario (optionally with what-if overrides)
for capacity planning.

Request body:

```json
{
  "format": "json",
  "overrides": []
}
```

Response body:

```json
{
  "scenarioId": "peak-summer-demand",
  "generatedAt": "2024-01-01T00:00:00Z",
  "impact": {
    "peakDemandMw": 380,
    "unservedMw": 0,
    "overloadedLinks": [],
    "headroomMw": 120
  },
  "recommendations": [
    "Generator gen-1 has 16% headroom at peak demand."
  ]
}
```


## API Key Management (#833)

Providers can create API keys for programmatic access. Keys are stored as
SHA-256 hashes (`api_keys` table: `id`, `provider_id`, `key_hash`,
`permissions`, `expires_at`, `revoked_at`, …); the plaintext key is returned
only once. Management routes require `X-Admin-Key` and `X-Provider-Id`.

### `POST /api/keys/generate`

Body: `{ "name"?: string, "permissions"?: ("read"|"write"|"admin")[], "expiresInDays"?: number }`

`201` → `{ "key": "sg_…", "id": "…", "provider_id": "…", "permissions": ["read"], "expires_at": null, … }`

### `GET /api/keys`

Lists the provider's keys (no secrets): `{ "keys": [ … ] }`

### `DELETE /api/keys/:keyId`

Revokes a key. `204` on success, `404` if not found.

### Authenticating with a key

Send the key in the `X-API-Key` header. Routes protected with the
`requireApiKey(permission?)` middleware respond `401` for missing, invalid,
expired or revoked keys and `403` if the key lacks the required permission
(`admin` implies all permissions).

## Usage Prediction (#835)

### `GET /api/meters/:meterId/prediction`

Estimates when the meter balance will reach zero. A linear regression is fit
to the meter's daily usage cost over the last 30 days and projected forward.
Predictions are cached and refreshed daily (or when the balance changes).
The balance is read from the contract unless `?balance=<stroops>` is given.

```json
{
  "meterId": "METER1",
  "balance": 3000,
  "estimatedDaysRemaining": 30.0,
  "confidenceInterval": { "low": 25.4, "high": 36.1, "level": 0.95 },
  "avgDailyUsage": 100,
  "trendPerDay": 0.1,
  "trainingDays": 30,
  "generatedAt": "2026-09-25T00:00:00.000Z"
}
```

`estimatedDaysRemaining` is `null` when there is no usage history or usage is
not trending toward depletion.

## P2P Energy Trading Market Analytics (#999)

### `GET /api/market/analytics`

Returns a snapshot of the peer-to-peer energy trading market (`/api/p2p`,
`/api/orderbook`): the volume-weighted average price, traded volume,
supply/demand depth and a liquidity indicator from the open order book, and
price history bucketed by hour, day and week.

```json
{
  "generatedAt": "2026-09-28T15:00:00.000Z",
  "avgPrice": 0.2286,
  "totalVolumeKwh": 14,
  "totalVolumeXlm": 3.2,
  "tradeCount": 2,
  "supplyKwh": 7,
  "demandKwh": 3,
  "liquidity": 0.4286,
  "priceHistory": {
    "hourly": [{ "bucket": "2026-09-28T14", "avgPrice": 0.2, "volumeKwh": 10, "trades": 1 }],
    "daily": [{ "bucket": "2026-09-28", "avgPrice": 0.2286, "volumeKwh": 14, "trades": 2 }],
    "weekly": [{ "bucket": "2026-09-28", "avgPrice": 0.2286, "volumeKwh": 14, "trades": 2 }]
  }
}
```

`avgPrice` is `null` and `priceHistory` buckets are omitted when there are no
settled or matched trades yet. `liquidity` is `0` whenever either side of the
order book (open sell or open buy offers) is empty; otherwise it is the
smaller side's depth as a fraction of the larger side's (0–1, higher is more
liquid). `supplyKwh`/`demandKwh` only count currently open, unexpired offers.
## Weather-Based Usage Forecasting (#982)

`GET /api/meters/:meterId/forecast?days=7`

Returns a weather-driven forecast of energy usage and solar generation for up
to 7 days (default 7). Each day includes a point estimate plus a confidence
band, and the response flags whether the meter is predicted to run out of
credit within the horizon.

The forecast depends on the weather API (OpenWeatherMap or compatible). Set
`WEATHER_API_KEY` and, optionally, `WEATHER_API_BASE_URL` (default
`https://api.openweathermap.org/data/2.5`) and `WEATHER_FORECAST_DAYS`. When
the weather API is unreachable the service falls back to climatology and sets
`weatherStale: true`; forecasts are still returned but confidence bands widen.

```json
{
  "meterId": "METER1",
  "horizonDays": 7,
  "weatherStale": false,
  "generatedAt": "2026-09-29T00:00:00.000Z",
  "creditAlert": {
    "willDeplete": true,
    "estimatedDepletionDate": "2026-10-03",
    "estimatedDaysRemaining": 4.2
  },
  "days": [
    {
      "date": "2026-09-29",
      "predictedUsageKwh": 4.3,
      "usageConfidence": { "low": 3.8, "high": 4.9, "level": 0.9 },
      "predictedSolarKwh": 6.1,
      "solarConfidence": { "low": 4.7, "high": 7.4, "level": 0.9 },
      "weather": { "temperatureC": 24, "cloudCoverPct": 20, "sunlightHours": 8.4 }
    }
  ]
}
```

`creditAlert.willDeplete` is `false` when the balance covers the whole horizon
or no usage history is available.

## Appliance-Level Breakdown (#982)

`GET /api/meters/:meterId/appliances?days=30`

Breaks consumption down per appliance, with a trend against the previous
window and saving recommendations.

```json
{
  "meterId": "METER1",
  "windowDays": 30,
  "totalKwh": 128.4,
  "appliances": [
    {
      "applianceId": "fridge",
      "name": "Refrigerator",
      "usageKwh": 42.1,
      "sharePct": 32.8,
      "trendPct": 4.2,
      "recommendation": "Shift defrost cycles to off-peak hours to save ~3 kWh/month."
    }
  ]
}
```

## Meter Diagnostics (#982)

`POST /api/meters/:meterId/diagnostics`

Triggers a diagnostic action on the meter. Body:
`{ "action": "reboot" | "self-test" | "connectivity" }`. Returns the queued
diagnostic run.

```json
{ "diagnosticId": "diag_01H...", "action": "self-test", "status": "queued", "requestedAt": "2026-09-29T00:00:00.000Z" }
```

`GET /api/meters/:meterId/diagnostic-logs?limit=20`

Returns past diagnostic results with suggested fixes.

```json
{
  "meterId": "METER1",
  "logs": [
    {
      "diagnosticId": "diag_01H...",
      "action": "connectivity",
      "status": "completed",
      "result": "degraded",
      "details": "Packet loss 6% over the last hour.",
      "suggestedFix": "Check the meter's uplink antenna and retry the connectivity test.",
      "completedAt": "2026-09-29T00:05:00.000Z"
    }
  ]
}
```

## Widget Summary (#901)

### `GET /api/widgets/summary?meterId=<id>`

A compact payload (under 1 KB) for the iOS and Android home-screen widgets. It is cached for 5 minutes and served with
an `ETag`, so send `If-None-Match` to get a `304` when nothing has changed. See `docs/MOBILE_WIDGETS.md`.

```json
{
  "meterId": "METER1",
  "active": true,
  "balanceXlm": 12.5,
  "todayUnits": 3.2,
  "last7DaysUnits": [4.1, 3.9, 5.0, 4.4, 3.8, 4.0, 3.2],
  "daysRemaining": 3.1,
  "updatedAt": "2026-09-27T10:00:00.000Z"
}
```

### Live energy flow (#870)

- `GET /api/widgets/energy?meterId=<id>&range=5m|hourly|daily` returns up to 12 five-minute,
  24 hourly, or 7 daily production/consumption buckets.
- `WS /api/widgets/live?meterId=<id>&range=5m|hourly|daily` sends an initial snapshot and
  refreshes every five seconds. The frontend reconnects with capped exponential backoff and
  polls the HTTP route while disconnected.
- Consumption comes from meter usage events. Production comes from active linked solar-panel
  device telemetry (`energyKwh`, or power integrated over the bucket).

## Energy Trading Simulator (#929)

Practice-only cash and energy balances are stored separately from on-chain accounts. The
simulator verifies that the supplied Stellar wallet owns its meter before account reads/trades.
The market feed defaults to `energy-charts.info` for bidding zone `DE-LU`; set
`ENERGY_MARKET_DATA_URL`, `ENERGY_MARKET_BIDDING_ZONE`, and
`MARKET_PRICE_FALLBACK_EUR_KWH` to configure the feed and offline quote.

- `GET /api/simulator/market?hours=24` returns historical/current EUR-per-kWh quotes and the
  configured practice fee rate.
- `GET /api/simulator/account?meterId=<id>&stellarAddress=<G...>` returns the virtual account
  and recent practice trades.
- `POST /api/simulator/trade` accepts `{ meterId, stellarAddress, side, quantityKwh }`.
- `GET /api/simulator/leaderboard?limit=20` returns anonymized portfolio rankings.

Accounts start with `SIMULATOR_STARTING_CREDITS` (default 1,000); the default virtual trade fee
is 0.5%. Simulator transactions never call the Stellar contract.

## Energy Theft Detection (#931)

The backend scans newly recorded usage at `THEFT_SCAN_INTERVAL_MS` (default one minute) and
compares readings with a robust per-meter median/MAD baseline. Alerts are persisted once per
usage event and sent to registered provider webhooks immediately after detection. The default
threshold is intentionally conservative; the monthly report tracks investigated false positives
so providers can validate the under-5% target against their own metering population.

All theft routes require the existing admin session or `X-Admin-Key` credential:

- `GET /api/theft/alerts?status=open&limit=50&offset=0`
- `GET /api/theft/alerts/:id/investigation`
- `PATCH /api/theft/alerts/:id/investigation` with `{ status, assignedTo?, note?, actor? }`
- `GET /api/theft/reports/monthly?month=YYYY-MM` generates and stores the selected monthly report.

## Monthly Bills (#902)

Bills are generated on the 1st of each month, emailed as PDFs with a payment link, and kept as a permanent history.
Endpoints live under `/api/billing`. See `docs/BILLING.md`.

## Competitions (#903)

Monthly efficiency, trading and green-energy competitions with live SSE leaderboards and automatic prize payouts.
Endpoints live under `/api/competitions`. See `docs/COMPETITIONS.md`.

## Smart Home (#904)

- Failed webhook calls are logged but do not crash the IoT bridge
- Webhook timeouts can be configured via your HTTP client settings
- Consider idempotency keys on your webhook endpoint to handle retries

## Load Balancing (#889)
`POST /api/load-balancing/balance` — body `{ capacityKw, pricePerKwh, peakPriceThreshold?, loads: [{ id, demandKw, priority: "critical"|"high"|"normal"|"deferrable", override?: "on"|"off" }] }`.
Returns `{ on, off, servedKw, shedKw, baselineCost, optimisedCost, savingsPct }`. Critical loads are always served; `override` lets users force a load on/off; deferrable loads are shifted when the price exceeds `peakPriceThreshold`.

## Two-Factor Authentication (#890)
- `POST /api/2fa/enroll` `{ account, phone? }` → TOTP secret, `otpauthUrl` for authenticator apps, 10 single-use recovery codes.
- `POST /api/2fa/verify` `{ account, code, method?: "totp"|"sms"|"recovery" }` — 5 failures lock the account for 15 min.
- `POST /api/2fa/sms` `{ account }` — sends SMS fallback code (5-min expiry).
- `POST /api/2fa/recovery-codes` `{ account, code }` — regenerates recovery codes.
- Enforcement: `requireTwoFactor` middleware requires 2FA for accounts with value ≥ `TWO_FACTOR_ENFORCE_THRESHOLD`.

## Trading Bot API (#891)
See `docs/TRADING_API.md`.
Google Home and Alexa account linking (OAuth 2.0), device fulfillment, energy routines and privacy controls. Endpoints
live under `/api/smart-home`. See `docs/SMART_HOME.md`.

---

## Energy Arbitrage Opportunities Detector (#1009)

### `GET /api/meters/:meterId/arbitrage`

Analyzes real-time 24-hour grid prices and solar generation for `:meterId`, computes the optimal battery charge/discharge schedule, estimates daily and monthly profit potential, and returns automated alerts when profitable arbitrage windows are detected.

**Query Parameters:**
- `batteryCapacityKwh` *(optional, number, default `13.5`)* — Usable battery capacity in kWh.
- `roundTripEfficiency` *(optional, number, default `0.9`)* — Battery charge/discharge round-trip efficiency (`0..1`).
- `minSpreadPercent` *(optional, number, default `20`)* — Minimum price spread percentage required to flag an opportunity.

**Response (`200 OK`):**
```json
{
  "meterId": "METER-001",
  "generatedAt": "2026-10-16T06:30:00.000Z",
  "batteryCapacityKwh": 13.5,
  "roundTripEfficiency": 0.9,
  "currentGridPricePerKwh": 0.08,
  "currentSolarGenerationKw": 1.09,
  "estimatedDailyProfitUsd": 5.18,
  "estimatedMonthlyProfitUsd": 155.4,
  "opportunities": [
    {
      "id": "METER-001-arb-night-peak",
      "chargeWindowStartHour": 1,
      "chargeWindowEndHour": 5,
      "dischargeWindowStartHour": 17,
      "dischargeWindowEndHour": 21,
      "avgChargePricePerKwh": 0.08,
      "avgDischargePricePerKwh": 0.31,
      "spreadPerKwh": 0.2211,
      "spreadPercent": 287.5,
      "recommendedKwh": 10.8,
      "estimatedProfitUsd": 2.39,
      "recommendation": "Charge battery from grid between 01:00–05:00 ($0.08/kWh) and discharge during 17:00–21:00 peak ($0.31/kWh)."
    }
  ],
  "optimalSchedule": [],
  "alerts": []
}
```

## Tiered Rate Limiting (#1080)

Routes under `/api/lifespan`, `/api/shadows` and `/api/forecast-dashboard` are limited per consumer according to subscription tier. Consumers are identified by `X-API-Key`, then `X-User-Id`, then IP. Unknown consumers are `free`.

| Tier | Req/min | Req/day | Burst |
|---|---|---|---|
| free | 10 | 1,000 | 0 |
| basic | 60 | 10,000 | 0 |
| premium | 300 | 100,000 | +150 |
| enterprise | 1,200 | 1,000,000 | +1,200 |

A token bucket refills at the per-minute rate up to `rate + burst`, so premium/enterprise can absorb spikes.

Response headers: `X-RateLimit-Tier`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Daily-Limit`, `X-RateLimit-Daily-Remaining`, and `X-RateLimit-Upgrade` (suggested tier once ≥80% of the daily quota is used). Over-limit requests get `429` with `Retry-After` and an `upgrade` prompt.

| Method | Path | Description |
|---|---|---|
| GET | `/api/rate-limits/tiers` | Tier definitions |
| GET | `/api/rate-limits/usage` | Real-time usage for the caller (`requestsToday`, `quotaUsedPct`, `upgrade`) |
| PUT | `/api/rate-limits/subscriptions/:consumerId` | Admin (`X-Admin-Key`): `{ "tier": "premium" }` |

Assigned tiers are persisted to SQLite (`RATE_LIMIT_TIERS_DB_PATH`, default `data/rate-limit-tiers.sqlite`) and reloaded at startup, so an upgrade survives a restart (#1124). Per-minute and daily usage counters remain in memory and start fresh after a restart.

Other notes for this release:

- `POST /api/outages` is idempotent per outage (#1125): a report that repeats a supplied `id`, or matches an active outage in the same region sharing at least one meter, returns the existing record with `200` (new outages return `201`) and does not emit a second `outage:detected` event.
- `GET /api/meters` accepts `limit` as an alias for `pageSize`; `X-Total-Count` and `pagination.total` count the filtered result set (#1127).

## Lifespan, Shadows, Forecast Dashboard (#1079, #1081, #1082)

See `backend/LIFESPAN.md`, `backend/SHADOWS.md` and `frontend/FORECASTING.md`.


## Meter audit timeline (#1314)

`GET /api/meters/:id/events?limit=50&before=<cursor>` returns structured events from the meter audit store in newest-first order. `limit` defaults to 50 and must be 1–100. Pass the response's `nextCursor` as `before` to fetch the next page. The response shape is `{ "events": [...], "nextCursor": "..." | null, "hasMore": boolean }`.

## Weekly health digest (#1315)

The provider-local weekly email is configured by `PROVIDER_NOTIFICATION_EMAIL` and IANA `PROVIDER_TIMEZONE`; it runs Monday at 06:00 local time. `POST /api/admin/reports/health/preview` requires admin auth and a JSON body such as `{ "to": "operator@example.com" }`; it sends a one-off preview and does not claim the scheduled weekly digest slot.
