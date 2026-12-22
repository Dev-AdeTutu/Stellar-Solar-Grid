import { Router } from "express";
import { publishFleetEvent } from "../lib/fleetEvents.js";
import { touchMeterActivity } from "../lib/meterHealth.js";
import { resolveMeterLocation, saveMeterLocation, LocationError } from "../lib/meterGeo.js";
import * as StellarSdk from "@stellar/stellar-sdk";
import { z } from "zod";
import { StellarService, server } from "../lib/stellar.js";
import {
  getUsageHistory,
  getTypicalWeeklyUsageStroops,
  persistAndSubmitUsageEvent,
  initUsageEventStore,
} from "../lib/usageEvents.js";
import {
  addMeterNote,
  getLatestMeterNotes,
  getAllMeterNotes,
  deleteMeterNote,
} from "../lib/meterNotes.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import {
  validateRequest,
  RegisterMeterSchema,
  BatchRegisterMetersSchema,
  BatchDeactivateMetersSchema,
  BulkMeterStatusSchema,
  MeterNoteSchema,
} from "../lib/validation.js";
import { logger } from "../lib/logger.js";
import { adminAuth } from "../lib/adminAuth.js";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { cacheFor, invalidateCache, etagFor } from "../middleware/cache.js";
import { getMqttClient } from "../iot/mqttClient.js";
import { RedisCache, CACHE_TTL } from "../lib/redisCache.js";
import {
  indexMeterLocation,
  searchMetersByLocationIndex,
  extractLocation,
} from "../lib/meterMetadataIndex.js";
import { getBatteryStats } from "../lib/batteryStats.js";
import { getEdgeStatus } from "../lib/edgeComputing.js";
import { getTamperHistory } from "../lib/tamperDetection.js";
import { decodeMeterEventCursor, getMeterEvents, recordMeterEventSafely } from "../lib/meterEvents.js";
import { filterMeters, paginateMeters, parseMeterPagination, buildMeterListPage } from "../lib/meterList.js";
import { batchDeactivateMeters, MAX_BATCH_SIZE } from "../lib/batchDeactivate.js";
import {
  calculateCoOwnerBalance,
  accruedCostShare,
  requiredSettlementForTransfer,
  evaluateTransferSettlement,
  buildOwnershipTransferredEvent,
  type OwnershipTransferredEvent,
} from "../lib/coOwnershipBalance.js";

const FALLBACK_LOW_BALANCE_THRESHOLD = Number(process.env.LOW_BALANCE_THRESHOLD ?? 1_000_000);

// ── Co-ownership schemas (Issue #1061) ──────────────────────────────────────
// Shares are expressed in basis points (1 bps = 0.01%), so a meter's shares
// must always sum to exactly 10_000 bps (100%).
const TOTAL_SHARES_BPS = 10_000;

const StellarAddressSchema = z
  .string()
  .refine(
    (value) => {
      try {
        StellarSdk.StrKey.decodeEd25519PublicKey(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: "Invalid Stellar address" },
  );

const ShareBpsSchema = z
  .number()
  .int("share_bps must be an integer")
  .positive("share_bps must be positive")
  .max(TOTAL_SHARES_BPS, `share_bps must not exceed ${TOTAL_SHARES_BPS}`);

const AddShareholderSchema = z.object({
  address: StellarAddressSchema,
  share_bps: ShareBpsSchema,
});

const UpdateShareSchema = z.object({
  address: StellarAddressSchema,
  share_bps: ShareBpsSchema,
});

const TransferShareSchema = z.object({
  from: StellarAddressSchema,
  to: StellarAddressSchema,
  share_bps: ShareBpsSchema,
  // Issue #1326: seller settles outstanding pro-rata balance (stroops), or
  // the buyer explicitly assumes that debt, before the transfer completes.
  settlement_amount_stroops: z
    .union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)])
    .optional(),
  buyer_assumes_debt: z.boolean().optional(),
});

type Shareholder = { address: string; share_bps: number };

/**
 * In-memory co-ownership ledger keyed by meter ID.
 *
 * The on-chain contract is the source of truth for ownership; this store
 * mirrors the share table for API reads and validates allocations before
 * invoking the contract. It is intentionally simple and process-local.
 */
const coOwnershipStore = new Map<string, Shareholder[]>();

function getShareholders(meterId: string): Shareholder[] {
  return coOwnershipStore.get(meterId) ?? [];
}

function totalAllocatedBps(shareholders: Shareholder[]): number {
  return shareholders.reduce((sum, s) => sum + s.share_bps, 0);
}

// ── Co-owner balances / debt settlement (Issue #1326) ─────────────────────
// Process-local ledgers mirroring coOwnershipStore: amounts each address has
// settled, debt each buyer has assumed, and emitted transfer events.
const settledStore = new Map<string, Map<string, bigint>>();
const assumedDebtStore = new Map<string, Map<string, bigint>>();
const accruedBaselineStore = new Map<string, Map<string, bigint>>();
const ownershipTransferEvents: OwnershipTransferredEvent[] = [];

function ledgerAmount(store: Map<string, Map<string, bigint>>, meterId: string, address: string): bigint {
  return store.get(meterId)?.get(address) ?? 0n;
}

function addLedgerAmount(
  store: Map<string, Map<string, bigint>>,
  meterId: string,
  address: string,
  amount: bigint,
): void {
  if (amount === 0n) return;
  const byAddress = store.get(meterId) ?? new Map<string, bigint>();
  byAddress.set(address, (byAddress.get(address) ?? 0n) + amount);
  store.set(meterId, byAddress);
}

/** Sum of recorded usage-event costs (stroops) accumulated for a meter. */
function accumulatedCostStroops(meterId: string): bigint {
  let total = 0n;
  let page = 1;
  for (;;) {
    const history = getUsageHistory(meterId, page, 10_000);
    for (const event of history.events) {
      try {
        total += BigInt(event.cost);
      } catch {
        // Skip malformed legacy cost values rather than failing the balance.
      }
    }
    if (!history.hasMore) return total;
    page += 1;
  }
}

function coOwnerBalance(meterId: string, address: string, shareBps: number) {
  return calculateCoOwnerBalance({
    accumulatedCostStroops: accumulatedCostStroops(meterId),
    shareBps,
    assumedDebtStroops: ledgerAmount(assumedDebtStore, meterId, address),
    settledStroops: ledgerAmount(settledStore, meterId, address),
    accruedBaselineStroops: ledgerAmount(accruedBaselineStore, meterId, address),
  });
}

export function getOwnershipTransferEvents(meterId?: string): OwnershipTransferredEvent[] {
  return meterId
    ? ownershipTransferEvents.filter((event) => event.meterId === meterId)
    : [...ownershipTransferEvents];
}
export function createMeterRouter(stellar: StellarService) {
  const meterRouter = Router();

  /**
   * GET /api/meters?page=1&pageSize=25 — list all meters with pagination
   *
   * Registered BEFORE /:id so the literal string "meters" is never matched
   * as a meter ID parameter.
   *
   * Fixes #268.
   */
  /**
   * GET /api/meters?page=1&pageSize=20 — list all meters with pagination
   *
   * Registered BEFORE /:id so the literal string "meters" is never matched
   * as a meter ID parameter.
   */
  meterRouter.get(
    "/",
    asyncHandler(async (req, res) => {
      const { page, pageSize } = parseMeterPagination(req.query);

      // Optional filters — each is only applied when the caller supplies it.
      const owner = req.query.owner;
      const active = req.query.active;
      const status = req.query.status;
      const plan = req.query.plan;
      const rawExpiresBefore = req.query.expiresBefore;
      const expiresBeforeMs =
        rawExpiresBefore !== undefined && Number.isFinite(Number(rawExpiresBefore))
          ? Number(rawExpiresBefore)
          : undefined;

      const result = await stellar.query("get_all_meters", []);
      const allMeters = (StellarSdk.scValToNative(result) as any[]) ?? [];
      if (status !== undefined && status !== "online" && status !== "offline") {
        return res.status(400).json({
          error: "status must be online or offline",
          code: "VALIDATION_ERROR",
        });
      }
      // Apply filters BEFORE computing the total count so X-Total-Count and
      // pagination.total/pages reflect the filtered result set (Issue #1115).
      const filteredMeters = filterMeters(allMeters, {
        owner,
        active,
        status,
        plan,
        expiresBeforeMs,
      });
      const total = filteredMeters.length;
      const pageResult = paginateMeters(filteredMeters, page, pageSize);

      // Issue #1325: the contract's get_all_meters(offset, limit) is
      // paginated (default page 50, cap 100) and returns meter IDs +
      // has_more. When the caller supplies offset and/or limit, pass them
      // straight through and hydrate only that page; filters then apply
      // within the returned page. With neither parameter, aggregate every
      // contract page (page size 50) so existing page/pageSize + filter
      // behaviour over the full registry is preserved.
      const hasOffset = req.query.offset !== undefined;
      const hasLimit = req.query.limit !== undefined;
      if (hasOffset || hasLimit) {
        const offset = hasOffset ? Number(req.query.offset) : 0;
        const limit = hasLimit ? Number(req.query.limit) : 50;
        if (
          !Number.isInteger(offset) || offset < 0 ||
          !Number.isInteger(limit) || limit < 1
        ) {
          return res.status(400).json({
            error: "offset must be a non-negative integer and limit a positive integer",
            code: "VALIDATION_ERROR",
          });
        }
        const idPage = await fetchMeterIdPage(stellar, offset, limit);
        const pageMeters = await fetchMetersByIds(stellar, idPage.ids);
        const filteredMeters = filterMeters(pageMeters, {
          owner,
          active,
          status,
          plan,
          expiresBeforeMs,
        });
        res.setHeader("X-Total-Count", String(filteredMeters.length));
        return res.json({
          meters: filteredMeters,
          pagination: {
            offset: idPage.offset,
            limit: idPage.limit,
            has_more: idPage.hasMore,
            total: filteredMeters.length,
          },
        });
      }

      const allMeters = await fetchAllMeters(stellar);

      // Apply filters BEFORE computing the total count so X-Total-Count and
      // pagination.total/pages reflect the filtered result set (Issue #1115).
      const filteredMeters = filterMeters(allMeters, {
        owner,
        active,
        status,
        plan,
        expiresBeforeMs,
      });
      const total = filteredMeters.length;
      const pageResult = paginateMeters(filteredMeters, page, pageSize);
      res.setHeader("X-Total-Count", String(total));
      res.json({
        meters: pageResult.meters,
        pagination: {
          page,
          pageSize,
          total,
          pages: Math.ceil(total / pageSize),
          has_more: page * pageSize < total,
        },
      });
    }),
  );

  /**
   * GET /api/meters/search?location=Building+A — search meters by location metadata (Issue #819)
   *
   * Supports partial matching and case-insensitive search.
   * Returns paginated results.
   */
  meterRouter.get(
    "/search",
    asyncHandler(async (req, res) => {
      const location = req.query.location;
      if (!location || typeof location !== "string" || !location.trim()) {
        return res.status(400).json({
          error: "location query parameter is required",
          code: "VALIDATION_ERROR",
        });
      }

      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const pageSize = Math.min(
        100,
        Math.max(1, Number(req.query.pageSize ?? req.query.limit ?? 20) || 20)
      );
      const offset = (page - 1) * pageSize;
      const searchPattern = location.trim().toLowerCase();

      // Query on-chain meters
      let allMeters: any[] = [];
      try {
        allMeters = await fetchAllMeters(stellar);
      } catch {
        allMeters = [];
      }

      // Sync and index on-chain meter locations into SQLite
      for (const m of allMeters) {
        const mId = m.id ?? m.meter_id;
        const loc = extractLocation(m);
        if (mId && loc) {
          indexMeterLocation(
            mId,
            loc,
            typeof m.metadata === "object" ? m.metadata : null
          );
        }
      }

      let matchingMeters: any[] = [];

      if (allMeters.length > 0) {
        matchingMeters = allMeters.filter((m: any) => {
          const loc = extractLocation(m);
          return loc ? loc.toLowerCase().includes(searchPattern) : false;
        });
      } else {
        // Fallback to SQLite indexed meters
        const indexed = searchMetersByLocationIndex(searchPattern, 1000, 0);
        matchingMeters = indexed.results.map((r) => ({
          id: r.meter_id,
          meter_id: r.meter_id,
          location: r.location,
          metadata: r.metadata ? JSON.parse(r.metadata) : { location: r.location },
        }));
      }

      const total = matchingMeters.length;
      const paginatedMeters = matchingMeters.slice(offset, offset + pageSize);

      res.json({
        meters: paginatedMeters,
        pagination: {
          page,
          pageSize,
          total,
          pages: Math.ceil(total / pageSize),
        },
      });
    }),
  );

  /** GET /api/meters/export?format=csv|json — download all meter data */
  meterRouter.get(
    "/export",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const format = req.query.format === "json" ? "json" : "csv";
      const meters = await fetchAllMeters(stellar);

      if (format === "json") {
        res.setHeader("Content-Disposition", "attachment; filename=meters.json");
        return res.json(meters);
      }

      const header = "owner,active,units_used,plan,last_payment,expires_at,daily_limit";
      const rows = meters.map((m: any) =>
        [m.owner, m.active, m.units_used, m.plan, m.last_payment, m.expires_at, m.daily_limit].join(",")
      );
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", "attachment; filename=meters.csv");
      return res.send([header, ...rows].join("\n"));
    }),
  );

  /** GET /api/meters/expiring — return meters expiring within the next 24 hours */
  meterRouter.get(
    "/expiring",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const windowHours = Number(req.query.hours ?? 24);
      if (isNaN(windowHours) || windowHours <= 0) {
        return res.status(400).json({ error: "Invalid hours parameter", code: "VALIDATION_ERROR" });
      }

      const allMeters = await fetchAllMeters(stellar);

      // Issue #596: anchor "now" to the Stellar network's own ledger close
      // time rather than this server's wall clock, so expiry comparisons
      // against on-chain expires_at (a ledger timestamp) aren't skewed by
      // local clock drift. getTransactions' summary fields are populated
      // even when the requested page has zero transactions, so a cheap
      // limit:1 call at the latest sequence is enough to read it.
      let nowMs = Date.now();
      try {
        const latestLedger = await server.getLatestLedger();
        const txPage = await server.getTransactions({
          startLedger: latestLedger.sequence,
          limit: 1,
        });
        if (txPage.latestLedgerCloseTimestamp) {
          nowMs = txPage.latestLedgerCloseTimestamp * 1000;
        }
      } catch (err) {
        logger.warn("Failed to fetch ledger close time, falling back to server clock", { err });
      }
      const thresholdMs = nowMs + windowHours * 60 * 60 * 1000;

      const expiring = allMeters.filter((m: any) => {
        if (!m.expires_at) return false;
        // Assume expires_at is in seconds since epoch based on Stellar types
        const expiresMs = Number(m.expires_at) * 1000;
        return expiresMs > nowMs && expiresMs <= thresholdMs;
      });

      res.json({ expiring, count: expiring.length });
    })
  );

  /** GET /api/meters/inactive — return meters where active=false with last_used timestamp */
  meterRouter.get(
    "/inactive",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const allMeters = await fetchAllMeters(stellar);

      const inactiveMeters = allMeters.filter((m: any) => !m.active);

      const dbInstance = initUsageEventStore();
      const inactiveWithLastUsed = inactiveMeters.map((m: any) => {
        const row = dbInstance
          .prepare("SELECT MAX(received_at) as last_used FROM usage_events WHERE meter_id = ?")
          .get(m.id) as { last_used: string | null } | undefined;
        
        return {
          ...m,
          last_used: row?.last_used ?? null,
        };
      });

      res.json({ inactive: inactiveWithLastUsed, count: inactiveWithLastUsed.length });
    })
  );

  /**
   * GET /api/meters/:meterId/power-quality — real-time power quality monitoring (Issue #988).
   *
   * Returns the latest voltage/frequency/THD reading, any detected quality
   * issues (sags, swells, harmonics), historical trending, and the thresholds
   * used to classify readings. Registered BEFORE the generic /:id route so it
   * is not shadowed.
   *
   * Query params:
   *   days     — history window in days (default 7, max 90)
   *   page     — history page (default 1)
   *   pageSize — history page size (default 100, max 500)
   */
  meterRouter.get(
    "/:meterId/power-quality",
    asyncHandler(async (req, res) => {
      const meterId = req.params.meterId;

      // Validate the meter exists on-chain.
      try {
        const result = await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
        const meter = StellarSdk.scValToNative(result) as any;
        if (!meter) {
          return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
        }
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      const days = Math.min(
        90,
        Math.max(1, parseInt((req.query.days as string) ?? "7", 10) || 7),
      );
      const page = Math.max(1, parseInt((req.query.page as string) ?? "1", 10) || 1);
      const pageSize = Math.min(
        500,
        Math.max(1, parseInt((req.query.pageSize as string) ?? "100", 10) || 100),
      );

      const summary = getPowerQualitySummary(meterId);
      const history = getPowerQualityHistory(meterId, days);

      const start = (page - 1) * pageSize;
      const paginatedHistory = history.slice(start, start + pageSize);

      return res.json({
        meterId,
        current: summary.current,
        issues: summary.issues,
        history: paginatedHistory,
        thresholds: POWER_QUALITY_THRESHOLDS,
        pagination: {
          page,
          pageSize,
          total: history.length,
          pages: Math.ceil(history.length / pageSize),
        },
      });
    }),
  );

  /**
   * POST /api/meters/:id/power-quality — IoT sensor ingestion for power quality
   * readings (Issue #988). Accepts voltage, frequency, and THD measurements and
   * persists them for analytics and alerting.
   */
  meterRouter.post(
    "/:id/power-quality",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      const { voltage, frequency, thd, timestamp } = req.body ?? {};

      const voltageNum = Number(voltage);
      const frequencyNum = Number(frequency);
      const thdNum = Number(thd);

      if (!Number.isFinite(voltageNum) || voltageNum <= 0) {
        return res.status(400).json({ error: "voltage must be a positive number", code: "VALIDATION_ERROR" });
      }
      if (!Number.isFinite(frequencyNum) || frequencyNum <= 0) {
        return res.status(400).json({ error: "frequency must be a positive number", code: "VALIDATION_ERROR" });
      }
      if (!Number.isFinite(thdNum) || thdNum < 0) {
        return res.status(400).json({ error: "thd must be a non-negative number", code: "VALIDATION_ERROR" });
      }

      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      const reading = recordPowerQualityReading(meterId, {
        voltage: voltageNum,
        frequency: frequencyNum,
        thd: thdNum,
        timestamp: timestamp ?? new Date().toISOString(),
      });

      const summary = getPowerQualitySummary(meterId);

      return res.status(201).json({
        meterId,
        reading,
        issues: summary.issues,
        thresholds: POWER_QUALITY_THRESHOLDS,
      });
    }),
  );

  /** GET /api/meters/:id/status — lightweight status poll */
  meterRouter.get(
    "/:id/status",
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      try {
        const result = await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(id, { type: "symbol" }),
        ]);
        const meter = StellarSdk.scValToNative(result) as any;
        if (!meter) return res.status(404).json({ error: "Meter not found", code: "METER_NOT_FOUND" });
        return res.json({
          meterId: id,
          active: meter.active,
          dailyLimit: meter.daily_limit,
          daySpent: meter.day_spent,
          autoDeactivate: meter.auto_deactivate,
          expiresAt: meter.expires_at,
          plan: meter.plan,
        });
      } catch {
        return res.status(500).json({ error: "Query failed", code: "CONTRACT_ERROR" });
      }
    }),
  );
  /** GET /api/meters/owner/:address — list all meters for an owner (must be before /:id) */
  meterRouter.get(
    "/owner/:address",
    asyncHandler(async (req, res) => {
      try {
        StellarSdk.StrKey.decodeEd25519PublicKey(req.params.address);
      } catch {
        return res.status(400).json({ error: "Invalid Stellar address", code: "VALIDATION_ERROR" });
      }
      const result = await stellar.query("get_meters_by_owner", [
        StellarSdk.nativeToScVal(req.params.address, { type: "address" }),
      ]);
      res.json({ meters: StellarSdk.scValToNative(result), owner: req.params.address });
    }),
  );

  /** GET /api/meters/:id/plan — current plan type and expiry timestamp */
  meterRouter.get(
    "/:id/plan",
    cacheFor(5_000),
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      let meter: any;
      try {
        const result = await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
        meter = StellarSdk.scValToNative(result);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }
      if (!meter) return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      return res.json({
        meter_id: meterId,
        plan: meter.plan,
        expires_at: meter.expires_at,
        active: meter.active,
      });
    }),
  );

  /** GET /api/meters/:id/status — lightweight status poll */
  meterRouter.get(
    "/:id/status",
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      try {
        const result = await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(id, { type: "symbol" }),
        ]);
        const meter = StellarSdk.scValToNative(result) as any;
        if (!meter) return res.status(404).json({ error: "Meter not found", code: "METER_NOT_FOUND" });
        return res.json({
          meterId: id,
          active: meter.active,
          dailyLimit: meter.daily_limit,
          daySpent: meter.day_spent,
          autoDeactivate: meter.auto_deactivate,
          expiresAt: meter.expires_at,
          plan: meter.plan,
        });
      } catch {
        return res.status(500).json({ error: "Query failed", code: "CONTRACT_ERROR" });
      }
    }),
  );

  /** GET /api/meters/owner/:address — list all meters for an owner (must be before /:id) */
  meterRouter.get(
    "/owner/:address",
    asyncHandler(async (req, res) => {
      try {
        StellarSdk.StrKey.decodeEd25519PublicKey(req.params.address);
      } catch {
        return res.status(400).json({ error: "Invalid Stellar address", code: "VALIDATION_ERROR" });
      }
      const result = await stellar.query("get_meters_by_owner", [
        StellarSdk.nativeToScVal(req.params.address, { type: "address" }),
      ]);
      res.json({ meters: StellarSdk.scValToNative(result), owner: req.params.address });
    }),
  );
  /**
   * GET /api/meters/:id/billing-history — billing cycle information and history (#971).
   */
  meterRouter.get(
    "/:id/billing-history",
    asyncHandler(async (req, res) => {
      const history = getBillingHistory(req.params.id);
      res.json(history);
    }),
  );

  /**
   * GET /api/meters/:id/carbon-footprint — carbon emissions savings and impact calculator (#972).
   */
  meterRouter.get(
    "/:id/carbon-footprint",
    asyncHandler(async (req, res) => {
      const region = String(req.query.region ?? "US");
      const footprint = getMeterCarbonFootprint(req.params.id, region);
      res.json(footprint);
    }),
  );

  /**
   * GET /api/meters/:id/benchmark — meter performance benchmark and peer group comparison (#974).
   */
  meterRouter.get(
    "/:id/benchmark",
    asyncHandler(async (req, res) => {
      const benchmark = benchmarkMeter(req.params.id);
      res.json(benchmark);
    }),
  );

  /**
   * GET /api/meters/:id — get meter status with ETag support.
   * Sets ETag header based on a hash of the meter JSON so clients can make
   * conditional requests with If-None-Match to avoid redundant downloads.
   * Includes the latest 5 admin notes from SQLite.
   *
   * Closes #462.
   */
  meterRouter.get(
    "/:id",
    cacheFor(5_000),
    asyncHandler(async (req, res) => {
      const result = await stellar.query("get_meter", [
        StellarSdk.nativeToScVal(req.params.id, { type: "symbol" }),
      ]);
      const notes = getLatestMeterNotes(req.params.id, 5);
      const data = { meter: StellarSdk.scValToNative(result), notes };
      const etag = etagFor(data);

      res.setHeader("ETag", etag);

      if (req.headers["if-none-match"] === etag) {
        return res.status(304).end();
      }

      res.json(data);
    }),
  );

  /**
   * POST /api/meters/:id/note — admin free-text annotation persisted in SQLite.
   *
   * Closes #591.
   */
  meterRouter.post(
    "/:id/note",
    requireAdminKey,
    validateRequest({ body: MeterNoteSchema }),
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      const note = addMeterNote(meterId, req.body.text, req.ip);
      invalidateCache(`/api/meters/${meterId}`);
      res.status(201).json(note);
    }),
  );

  /** GET /api/meters/:id/notes — all notes for a meter (paginated, no auth required) */
  meterRouter.get(
    "/:id/notes",
    asyncHandler(async (req, res) => {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize ?? 20) || 20));
      const result = getAllMeterNotes(req.params.id, page, pageSize);
      res.json(result);
    }),
  );

  /** POST /api/meters/:id/notes — create a note (admin only) */
  meterRouter.post(
    "/:id/notes",
    requireAdminKey,
    validateRequest({ body: MeterNoteSchema }),
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }
      const note = addMeterNote(meterId, req.body.text, req.ip);
      invalidateCache(`/api/meters/${meterId}`);
      res.status(201).json(note);
    }),
  );

  /** DELETE /api/meters/:id/notes/:noteId — hard-delete a note (admin only) */
  meterRouter.delete(
    "/:id/notes/:noteId",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const noteId = Number(req.params.noteId);
      if (!Number.isInteger(noteId) || noteId <= 0) {
        return res.status(400).json({ error: "Invalid noteId", code: "VALIDATION_ERROR" });
      }
      const deleted = deleteMeterNote(noteId);
      if (!deleted) {
        return res.status(404).json({ error: "Note not found", code: "NOT_FOUND" });
      }
      res.json({ deleted: true, noteId });
    }),
  );

  /** POST /api/meters/:id/metadata — update/index meter location metadata (admin only, Issue #819) */
  meterRouter.post(
    "/:id/metadata",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      const { metadata, location } = req.body ?? {};
      const loc = location ?? metadata?.location;
      if (loc && typeof loc === "string") {
        indexMeterLocation(meterId, loc, metadata);
      }
      res.json({ success: true, meter_id: meterId, location: loc, metadata });
    }),
  );

  /**
   * GET /api/meters/:meterId/battery — battery telemetry stats for a meter.
   *
   * Returns voltage, current, state of charge, health percentage, cycle
   * count and the predicted replacement date derived from the recorded
   * battery telemetry. Responds 404 when no battery telemetry has been
   * recorded for the meter.
   */
  meterRouter.get(
    "/:meterId/battery",
    asyncHandler(async (req, res) => {
      const { meterId } = req.params;
      const stats = getBatteryStats(meterId);
      if (!stats) {
        return res.status(404).json({
          error: "No battery telemetry recorded for this meter",
          code: "BATTERY_NOT_FOUND",
        });
      }
      return res.json(stats);
    }),
  );

  /**
   * GET /api/meters/:meterId/edge-status — edge computing runtime status.
   *
   * Returns the deployed ML model version, the timestamp of the last local
   * inference, the number of buffered (not yet synced) results, and the most
   * recent anomalies detected on the meter's edge device. Registered BEFORE
   * the generic /:id route so it is not shadowed.
   */
  meterRouter.get(
    "/:meterId/edge-status",
    asyncHandler(async (req, res) => {
      const { meterId } = req.params;
      const limit = Math.min(
        100,
        Math.max(1, parseInt((req.query.limit as string) ?? "10", 10) || 10),
      );

      const status = getEdgeStatus(meterId, limit);
      if (!status) {
        return res.status(404).json({
          error: "No edge runtime registered for this meter",
          code: "EDGE_NOT_FOUND",
        });
      }

      return res.json(status);
    }),
  );

  /** GET /api/meters/:meterId/tamper-history — physical tamper events (Issue #966). */
  meterRouter.get(
    "/:meterId/tamper-history",
    asyncHandler(async (req, res) => {
      const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100));
      return res.json({ meterId: req.params.meterId, events: getTamperHistory(req.params.meterId, limit) });
    }),
  );

  /** GET /api/meters/:id/access — check if meter is active */
  meterRouter.get(
    "/:id/access",
    cacheFor(5_000),
    asyncHandler(async (req, res) => {
      const result = await stellar.query("check_access", [
        StellarSdk.nativeToScVal(req.params.id, { type: "symbol" }),
      ]);
      res.json({ active: StellarSdk.scValToNative(result) });
    }),
  );

  /**
   * POST /api/meters/batch-deactivate — admin deactivates many meters.
   *
   * Issue #1330: one `batch_deactivate_meters` contract call accepts at
   * most MAX_BATCH_SIZE (40) IDs — larger batches exhaust the Soroban
   * instruction budget — and a contract cannot split itself across
   * transactions. So instead of rejecting requests over the cap, this
   * route auto-splits the IDs into sub-batches of 40 and submits them
   * sequentially, one transaction per sub-batch, aggregating the
   * contract's per-meter results.
   *
   * Body: { meter_ids: string[] } (1-1000; see BatchDeactivateMetersSchema)
   * Response: { total, deactivated, skipped, failed, partial_failure,
   *             chunk_size, chunks: [{ index, meter_ids, status, hash?,
   *             deactivated, skipped, failed, error? }],
   *             results: [{ meter_id, success, reason }] }
   * `skipped` = already inactive / not found (per contract summary);
   * `failed` = meters whose chunk transaction failed — those chunks are
   * reported explicitly and do not abort the remaining chunks.
   * Status: 200 when every chunk submitted, 207 on partial failure,
   * 502 when every chunk failed.
   */
  meterRouter.post(
    "/batch-deactivate",
    requireAdminKey,
    validateRequest({ body: BatchDeactivateMetersSchema }),
    asyncHandler(async (req, res) => {
      const { meter_ids } = req.body as { meter_ids: string[] };

      const aggregate = await batchDeactivateMeters(meter_ids, async (chunk) => {
        // Contract takes Vec<String>; encode IDs as Soroban strings.
        const encoded = StellarSdk.xdr.ScVal.scvVec(
          chunk.map((id) => StellarSdk.nativeToScVal(id, { type: "string" })),
        );
        const { hash, returnValue } = await stellar.invokeWithResult(
          "batch_deactivate_meters",
          [encoded],
        );
        if (!returnValue) {
          throw new Error(
            `transaction ${hash} confirmed but returned no batch summary; ` +
              "verify meter states before retrying this chunk",
          );
        }
        const summary = StellarSdk.scValToNative(returnValue) as any;
        return {
          hash,
          total: Number(summary.total),
          deactivated: Number(summary.deactivated),
          skipped: Number(summary.skipped),
          results: (summary.results ?? []).map((r: any) => ({
            meter_id: String(r.meter_id),
            success: Boolean(r.success),
            reason: String(r.reason),
          })),
        };
      });

      // Mirror the single-meter deactivate route: tell each successfully
      // deactivated meter's relay to switch off (best-effort).
      for (const result of aggregate.results) {
        if (!result.success) continue;
        const transactionHash = aggregate.chunks.find((chunk) => chunk.meter_ids.includes(result.meter_id))?.hash;
        recordMeterEventSafely({
          meterId: result.meter_id,
          eventType: "deactivation",
          dedupeKey: transactionHash ? `deactivation:${transactionHash}:${result.meter_id}` : undefined,
          payload: { transactionHash: transactionHash ?? null, source: "admin-batch" },
        });
        touchMeterActivity(result.meter_id); // #1305
        try {
          getMqttClient().publish(
            `solargrid/meters/${result.meter_id}/control`,
            JSON.stringify({ cmd: "OFF", timestamp: new Date().toISOString() }),
            { qos: 1 },
          );
        } catch (err) {
          logger.error("Failed to publish MQTT deactivation message", {
            meterId: result.meter_id,
            err,
          });
        }
      }

      if (aggregate.failed > 0) {
        logger.warn("batch-deactivate completed with failed chunks", {
          total: aggregate.total,
          deactivated: aggregate.deactivated,
          skipped: aggregate.skipped,
          failed: aggregate.failed,
          chunkSize: MAX_BATCH_SIZE,
        });
      }

      const status =
        aggregate.failed === 0 ? 200 : aggregate.partial_failure ? 207 : 502;
      res.status(status).json(aggregate);
    }),
  );

  /** POST /api/meters/:id/deactivate — admin manually deactivates a meter */
  meterRouter.post(
    "/:id/deactivate",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }
      const hash = await stellar.invoke("set_active", [
        StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        StellarSdk.nativeToScVal(false, { type: "bool" }),
      ]);
      recordMeterEventSafely({ meterId, eventType: "deactivation", dedupeKey: `deactivation:${hash}`, payload: { transactionHash: hash, source: "admin" } });
      touchMeterActivity(meterId); // #1305

      try {
        const mqttClient = getMqttClient();
        mqttClient.publish(
          `solargrid/meters/${meterId}/control`,
          JSON.stringify({ cmd: 'OFF', timestamp: new Date().toISOString() }),
          { qos: 1 }
        );
      } catch (err) {
        logger.error("Failed to publish MQTT deactivation message", { meterId, err });
      }

      res.json({ hash, meter_id: meterId, active: false });
    }),
  );

  /** POST /api/meters/:id/activate — admin manually activates a meter */
  meterRouter.post(
    "/:id/activate",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }
      const hash = await stellar.invoke("set_active", [
        StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        StellarSdk.nativeToScVal(true, { type: "bool" }),
      ]);
      recordMeterEventSafely({ meterId, eventType: "activation", dedupeKey: `activation:${hash}`, payload: { transactionHash: hash, source: "admin" } });
      touchMeterActivity(meterId); // #1305
      res.json({ hash, meter_id: meterId, active: true });
    }),
  );

  /** GET /api/meters/:id/balance — live balance for a single meter */
  meterRouter.get(
    "/:id/balance",
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;

      try {
        const payload = await RedisCache.getOrSet(
          RedisCache.meterBalanceKey(meterId),
          CACHE_TTL.METER_BALANCE,
          async () => {
            const result = await stellar.query("get_meter", [
              StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
            ]);
            const meter = StellarSdk.scValToNative(result) as any;
            const weeklyTypicalStroops = getTypicalWeeklyUsageStroops(meterId);
            const lowBalanceThresholdStroops =
              weeklyTypicalStroops > 0
                ? Math.max(1, Math.floor(weeklyTypicalStroops * 0.1))
                : FALLBACK_LOW_BALANCE_THRESHOLD;

            return {
              meter_id: meterId,
              balance: meter.balance,
              units_used: meter.units_used,
              active: meter.active,
              weekly_typical_stroops: weeklyTypicalStroops,
              low_balance_threshold_stroops: lowBalanceThresholdStroops,
              is_low_balance: Number(meter.balance) <= lowBalanceThresholdStroops,
            };
          }
        );

        res.json(payload);
      } catch (err: any) {
        res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }
    }),
  );

  /**
   * GET /api/meters/balances?ids=A,B,C — batch balance query for multiple meters
   * 
   * Returns balances for multiple meters in a single request, reusing the existing
   * per-meter cache where fresh. Optimizes dashboard polling for multi-meter scenarios.
   * 
   * Query params:
   *   ids: comma-separated list of meter IDs (max 50)
   * 
   * Response:
   *   { balances: [...], errors: { id: error_msg } }
   */
  meterRouter.get(
    "/balances",
    asyncHandler(async (req, res) => {
      const idsParam = req.query.ids as string;
      
      if (!idsParam) {
        return res.status(400).json({ 
          error: "ids query parameter is required", 
          code: "VALIDATION_ERROR" 
        });
      }

      const ids = idsParam.split(",").map(id => id.trim()).filter(Boolean);
      
      // Cap at 50 meters to avoid unbounded batch
      const MAX_BATCH_SIZE = 50;
      if (ids.length > MAX_BATCH_SIZE) {
        return res.status(400).json({ 
          error: `Maximum ${MAX_BATCH_SIZE} meter IDs allowed per request, received ${ids.length}`, 
          code: "BATCH_SIZE_EXCEEDED" 
        });
      }

      if (ids.length === 0) {
        return res.status(400).json({ 
          error: "At least one meter ID is required", 
          code: "VALIDATION_ERROR" 
        });
      }

      const balances: any[] = [];
      const errors: Record<string, string> = {};

      // Process each meter, using cache where available
      await Promise.all(
        ids.map(async (meterId) => {
          try {
            // Check cache first
            const cached = balanceCache.get(meterId);
            if (cached && Date.now() - cached.ts < BALANCE_CACHE_TTL_MS) {
              balances.push(cached.data);
              return;
            }

            // Cache miss - query contract
            const result = await stellar.query("get_meter", [
              StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
            ]);
            const meter = StellarSdk.scValToNative(result) as any;
            const payload = {
              meter_id: meterId,
              balance: meter.balance,
              units_used: meter.units_used,
              active: meter.active,
            };
            
            // Update cache
            balanceCache.set(meterId, { data: payload, ts: Date.now() });
            balances.push(payload);
          } catch (err: any) {
            errors[meterId] = err.message || "Meter not found";
          }
        })
      );

      res.json({ 
        balances,
        errors: Object.keys(errors).length > 0 ? errors : undefined,
        count: balances.length,
        requested: ids.length,
      });
    }),
  );

  /**
   * POST /api/meters/bulk — batch status query for multiple meters
   *
   * A dashboard with 50+ meters was making one GET /api/meters/:id/status
   * call per meter on load, causing slow page loads and rate-limit hits.
   * Body-based (rather than a comma-separated query string, as /balances
   * uses) so callers aren't bound by URL length limits. Capped at 100
   * meter_ids per request. Reuses the same per-meter balance cache as
   * /balances and /:id/balance.
   *
   * Closes #750.
   */
  meterRouter.post(
    "/bulk",
    validateRequest({ body: BulkMeterStatusSchema }),
    asyncHandler(async (req, res) => {
      const { meter_ids } = req.body as { meter_ids: string[] };
      const uniqueIds = [...new Set(meter_ids)];

      const meters: Array<{ id: string; balance: unknown; active: unknown }> = [];
      const errors: Record<string, string> = {};

      await Promise.all(
        uniqueIds.map(async (meterId) => {
          try {
            const cached = balanceCache.get(meterId);
            if (cached && Date.now() - cached.ts < BALANCE_CACHE_TTL_MS) {
              meters.push({ id: meterId, balance: cached.data.balance, active: cached.data.active });
              return;
            }

            const result = await stellar.query("get_meter", [
              StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
            ]);
            const meter = StellarSdk.scValToNative(result) as any;
            if (!meter) {
              errors[meterId] = "Meter not found";
              return;
            }

            const payload = {
              meter_id: meterId,
              balance: meter.balance,
              units_used: meter.units_used,
              active: meter.active,
            };
            balanceCache.set(meterId, { data: payload, ts: Date.now() });
            meters.push({ id: meterId, balance: meter.balance, active: meter.active });
          } catch (err: any) {
            errors[meterId] = err.message ?? "Meter not found";
          }
        }),
      );

      res.json({
        meters,
        errors: Object.keys(errors).length > 0 ? errors : undefined,
        count: meters.length,
        requested: uniqueIds.length,
      });
    }),
  );

  /** GET /api/meters/:id/history?page=1&pageSize=20 — paginated local usage history */
  meterRouter.get("/:id/history", (req, res) => {
    const rawPage = Number(req.query.page ?? 1);
    const rawPageSize = Number(req.query.pageSize ?? 20);

    if (!Number.isInteger(rawPage) || rawPage < 1) {
      return res.status(400).json({ error: "page must be a positive integer", code: "VALIDATION_ERROR" });
    }
    if (!Number.isInteger(rawPageSize) || rawPageSize < 1 || rawPageSize > 100) {
      return res.status(400).json({ error: "pageSize must be between 1 and 100", code: "VALIDATION_ERROR" });
    }

    try {
      const history = getUsageHistory(req.params.id, rawPage, rawPageSize);
      res.json(history);
    } catch (err: any) {
      res.status(500).json({ error: err.message, code: "INTERNAL_ERROR" });
    }
  });

  /** GET /api/meters/:id/anomalies?limit=20&before=cursor — flagged consumption hours, newest first (#1398) */
  meterRouter.get("/:id/anomalies", (req, res) => {
    const meterId = req.params.id;
    const limit = Number(req.query.limit ?? 20);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({ error: "limit must be an integer between 1 and 100", code: "VALIDATION_ERROR" });
    }
    const before = req.query.before;
    if (before !== undefined && (typeof before !== "string" || before.length > 128 || decodeMeterEventCursor(before) === null)) {
      return res.status(400).json({ error: "before must be a valid cursor", code: "VALIDATION_ERROR" });
    }
    try {
      const page = getMeterEvents({ meterId, limit, before: before as string | undefined, eventType: "consumption_anomaly" });
      return res.json({
        meter_id: meterId,
        anomalies: page.events.map((event) => ({
          id: event.id,
          meter_id: event.meter_id,
          anomaly_score: event.payload.anomaly_score ?? null,
          expected_range: event.payload.expected_range ?? null,
          threshold: event.payload.threshold ?? null,
          energy_kwh: event.payload.energy_kwh ?? null,
          detected_at: event.created_at,
        })),
        next_cursor: page.nextCursor,
        has_more: page.hasMore,
      });
    } catch (error) {
      logger.error("Failed to load meter anomalies", { meterId, error });
      return res.status(500).json({ error: "Failed to load meter anomalies", code: "INTERNAL_ERROR" });
    }
  });

  /** GET /api/meters/:id/events — structured cursor timeline, with legacy page/days compatibility */
  meterRouter.get("/:id/events", asyncHandler(async (req, res) => {
    const meterId = req.params.id;
    const legacyPagination = req.query.page !== undefined || req.query.days !== undefined;

    // Keep existing callers on the Soroban event response contract when they
    // explicitly use its page/days parameters; new callers use SQLite cursors.
    if (legacyPagination) {
      const page = Math.max(1, parseInt((req.query.page as string) ?? "1", 10));
      const legacyLimit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20", 10)));
      const days = Math.min(90, Math.max(1, parseInt((req.query.days as string) ?? "30", 10)));
      try {
        await stellar.query("get_meter", [StellarSdk.nativeToScVal(meterId, { type: "symbol" })]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }
      try {
        const namespace = StellarSdk.xdr.ScVal.scvSymbol("solargrid").toXDR("base64");
        const meterTopic = StellarSdk.nativeToScVal(meterId, { type: "symbol" }).toXDR("base64");
        const response = await (stellar.server as any).getEvents({
          startLedger: 1,
          filters: [{ type: "contract", contractIds: [stellar.contractId], topics: [[namespace], [], [meterTopic]] }],
          limit: 1000,
        });
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        const events: any[] = [];
        for (const event of response?.events ?? []) {
          try {
            const parsed = parseContractEvent(event);
            if (parsed && new Date(parsed.timestamp).getTime() >= cutoff) events.push(parsed);
          } catch {
            // Skip malformed legacy Soroban events.
          }
        }
        events.sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());
        const total = events.length;
        const start = (page - 1) * legacyLimit;
        return res.json({
          events: events.slice(start, start + legacyLimit),
          pagination: { page, limit: legacyLimit, total, pages: Math.ceil(total / legacyLimit) },
        });
      } catch (error: any) {
        if (error?.code === "RPC_ERROR" || error?.isRpcError) {
          return res.status(502).json({ error: error.message ?? "RPC request failed", code: "RPC_ERROR" });
        }
        return res.status(500).json({ error: error?.message ?? "Failed to fetch events", code: "INTERNAL_ERROR" });
      }
    }

    const limit = Number(req.query.limit ?? 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({ error: "limit must be an integer between 1 and 100", code: "VALIDATION_ERROR" });
    }
    const before = req.query.before;
    if (before !== undefined && (typeof before !== "string" || before.length > 128 || decodeMeterEventCursor(before) === null)) {
      return res.status(400).json({ error: "before must be a valid cursor", code: "VALIDATION_ERROR" });
    }
    try {
      await stellar.query("get_meter", [StellarSdk.nativeToScVal(meterId, { type: "symbol" })]);
    } catch {
      return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
    }
    try {
      return res.json({ meter_id: meterId, ...getMeterEvents({ meterId, limit, before: before as string | undefined }) });
    } catch (error) {
      logger.error("Failed to load meter event timeline", { meterId, error });
      return res.status(500).json({ error: "Failed to load meter events", code: "INTERNAL_ERROR" });
    }
  }));

  /** POST /api/meters/:id/set-daily-limit — admin sets daily spending limit for a meter */
  meterRouter.post(
    "/:id/set-daily-limit",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const limit = Number(req.body.limit);
      if (!Number.isInteger(limit) || limit < 0) {
        return res.status(400).json({ error: "limit must be a non-negative integer (stroops)", code: "VALIDATION_ERROR" });
      }
      const hash = await stellar.invoke("set_daily_limit", [
        StellarSdk.nativeToScVal(req.params.id, { type: "symbol" }),
        StellarSdk.nativeToScVal(BigInt(limit), { type: "i128" }),
      ]);
      res.json({ hash, meter_id: req.params.id, daily_limit: limit });
    }),
  );

  /**
   * POST /api/meters/:id/set-cap-mode — admin sets whether exceeding
   * daily_limit blocks usage (autoDeactivate: true, default) or only warns
   * (autoDeactivate: false) (closes #758).
   */
  meterRouter.post(
    "/:id/set-cap-mode",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const { autoDeactivate } = req.body;
      if (typeof autoDeactivate !== "boolean") {
        return res.status(400).json({ error: "autoDeactivate must be a boolean", code: "VALIDATION_ERROR" });
      }
      const hash = await stellar.invoke("set_cap_mode", [
        StellarSdk.nativeToScVal(req.params.id, { type: "symbol" }),
        StellarSdk.nativeToScVal(autoDeactivate, { type: "bool" }),
      ]);
      res.json({ hash, meter_id: req.params.id, auto_deactivate: autoDeactivate });
    }),
  );

  /** POST /api/meters — register a new meter (admin only) */
  meterRouter.post(
    "/",
    requireAdminKey,
    validateRequest({ body: RegisterMeterSchema }),
    asyncHandler(async (req, res) => {
      const { meter_id, owner, location_lat, location_lng } = req.body;

      // #1307: validate + reverse-geocode before spending an on-chain transaction
      let location;
      if (location_lat !== undefined) {
        try {
          location = await resolveMeterLocation(location_lat, location_lng);
        } catch (err) {
          if (err instanceof LocationError) {
            return res.status(err.status).json({ error: err.message, code: err.code });
          }
          throw err;
        }
      }

      const hash = await stellar.invoke("register_meter", [
        StellarSdk.nativeToScVal(meter_id, { type: "symbol" }),
        StellarSdk.nativeToScVal(owner, { type: "address" }),
      ]);
      publishFleetEvent("meter_registered", meter_id, `Meter ${meter_id} registered to ${owner}`);
      if (location) {
        saveMeterLocation(meter_id, location);
        return res.json({ hash, location: { country: location.country, region: location.region } });
      }
      res.json({ hash });
    }),
  );

  /** POST /api/meters/batch — register multiple meters in a single transaction (admin only) */
  meterRouter.post(
    "/batch",
    validateRequest({ body: BatchRegisterMetersSchema }),
    asyncHandler(async (req, res) => {
      const { meters } = req.body as { meters: { meter_id: string; owner: string }[] };

      const seen = new Set<string>();
      const duplicates = meters
        .map((m) => m.meter_id)
        .filter((id) => (seen.has(id) ? true : (seen.add(id), false)));
      if (duplicates.length > 0) {
        return res.status(400).json({
          error: "Duplicate meter_id values in batch",
          duplicates: [...new Set(duplicates)],
        });
      }

      const entries = meters.map(({ meter_id, owner }) =>
        StellarSdk.xdr.ScVal.scvVec([
          StellarSdk.nativeToScVal(meter_id, { type: "symbol" }),
          StellarSdk.nativeToScVal(owner, { type: "address" }),
        ]),
      );
      const encoded = StellarSdk.xdr.ScVal.scvVec(entries);

      const hash = await stellar.invoke("batch_register_meters", [encoded]);
      res.json({ hash, meter_ids: meters.map((m) => m.meter_id) });
    }),
  );

  /** POST /api/meters/batch — batch register meters (admin only) */
  meterRouter.post(
    "/batch",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const { meters } = req.body;
      if (!meters || !Array.isArray(meters)) {
        return res.status(400).json({ error: "meters array is required", code: "VALIDATION_ERROR" });
      }
      if (meters.length > 50) {
        return res.status(400).json({ error: "At most 50 meters can be registered in a batch", code: "VALIDATION_ERROR" });
      }

      const STELLAR_ACCOUNT_REGEX = /^G[A-Z2-7]{55}$/;
      // Issue #597: each meter registration is a separate on-chain tx, so a
      // single failure must not fail the whole batch or return a hard 500 —
      // report per-meter success/failure instead.
      const succeeded: Array<{ meterId: string; hash: string }> = [];
      const failed: Array<{ meterId: string; reason: string }> = [];

      for (const item of meters) {
        const meterId = item?.meter_id;
        const owner = item?.owner;

        if (!meterId || typeof meterId !== "string" || meterId.trim().length === 0) {
          failed.push({ meterId: String(meterId ?? ""), reason: "meter_id is required" });
          continue;
        }

        const trimmedId = meterId.trim();
        if (trimmedId.length > 12) {
          failed.push({ meterId: trimmedId, reason: "meter_id must be at most 12 characters" });
          continue;
        }

        if (!owner || typeof owner !== "string" || !STELLAR_ACCOUNT_REGEX.test(owner)) {
          failed.push({ meterId: trimmedId, reason: "Invalid Stellar account address format" });
          continue;
        }

        try {
          const hash = await stellar.invoke("register_meter", [
            StellarSdk.nativeToScVal(trimmedId, { type: "symbol" }),
            StellarSdk.nativeToScVal(owner, { type: "address" }),
          ]);
          succeeded.push({ meterId: trimmedId, hash });
        } catch (err: any) {
          failed.push({ meterId: trimmedId, reason: err.message ?? "Registration failed" });
        }
      }

      res.json({ succeeded, failed });
    }),
  );


  /** POST /api/meters/:id/usage — IoT oracle reports usage */
  meterRouter.post("/:id/usage", requireAdminKey, async (req, res) => {
    const { units, cost } = req.body as { units: unknown; cost: unknown };

    if (units == null || cost == null) {
      return res.status(400).json({ error: "units and cost are required", code: "VALIDATION_ERROR" });
    }

    const unitsNum = Number(units);
    const costNum = Number(cost);

    if (!Number.isFinite(unitsNum) || !Number.isFinite(costNum)) {
      return res.status(400).json({ error: "units and cost must be valid numbers", code: "VALIDATION_ERROR" });
    }

    if (!Number.isInteger(unitsNum) || !Number.isInteger(costNum)) {
      return res.status(400).json({ error: "units and cost must be integers", code: "VALIDATION_ERROR" });
    }

    if (unitsNum <= 0 || costNum <= 0) {
      return res.status(400).json({ error: "units and cost must be positive", code: "VALIDATION_ERROR" });
    }

    try {
      const event = await persistAndSubmitUsageEvent({
        meterId: req.params.id,
        units: unitsNum,
        cost: costNum,
        sourceTopic: null,
      });

      invalidateCache(`/api/meters/${req.params.id}`);

      if (!event) {
        return res.status(202).json({ event: null, hash: null, queued: true, buffered: true });
      }

      res.json({
        event,
        hash: event.on_chain_tx_hash,
        queued: !event.on_chain_tx_hash,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message, code: "INTERNAL_ERROR" });
    }
  });

  /** POST /api/meters/:id/topup — top up meter token balance (admin only) */
  meterRouter.post(
    "/:id/topup",
    adminAuth,
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const { amount } = req.body;
      if (!Number.isInteger(amount) || amount <= 0) {
        return res.status(400).json({ error: "Invalid amount", code: "VALIDATION_ERROR" });
      }
      try {
        const txHash = await stellar.invoke("topup_meter", [
          StellarSdk.nativeToScVal(id, { type: "symbol" }),
          StellarSdk.nativeToScVal(BigInt(amount), { type: "i128" }),
        ]);
        return res.json({ success: true, txHash, meterId: id, amount });
      } catch (err: any) {
        return res.status(500).json({ error: err.message, code: "CONTRACT_ERROR" });
      }
    }),
  );

  /**
   * GET /api/meters/:id/shareholders — list co-owners and their shares (Issue #1061).
   *
   * Returns each shareholder's address, share in basis points, and the
   * equivalent percentage, plus the total allocated and remaining shares.
   */
  meterRouter.get(
    "/:id/shareholders",
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      const shareholders = getShareholders(meterId);
      const allocated = totalAllocatedBps(shareholders);

      return res.json({
        meter_id: meterId,
        shareholders: shareholders.map((s) => ({
          address: s.address,
          share_bps: s.share_bps,
          share_percent: s.share_bps / 100,
        })),
        total_allocated_bps: allocated,
        remaining_bps: TOTAL_SHARES_BPS - allocated,
        total_shares_bps: TOTAL_SHARES_BPS,
      });
    }),
  );


  /**
   * GET /api/meters/:id/co-owners/:address/balance — a co-owner's
   * outstanding pro-rata balance (Issue #1326).
   *
   * Balance = share of accumulated usage cost + assumed debt - settled.
   * Amounts are integer stroops returned as strings.
   */
  meterRouter.get(
    "/:id/co-owners/:address/balance",
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      const address = req.params.address;
      if (!StellarAddressSchema.safeParse(address).success) {
        return res.status(400).json({ error: "Invalid Stellar address", code: "VALIDATION_ERROR" });
      }
      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      const shareholder = getShareholders(meterId).find((entry) => entry.address === address);
      const assumed = ledgerAmount(assumedDebtStore, meterId, address);
      if (!shareholder && assumed === 0n && ledgerAmount(settledStore, meterId, address) === 0n) {
        return res.status(404).json({
          error: "Address is not a co-owner of this meter",
          code: "SHAREHOLDER_NOT_FOUND",
        });
      }

      const shareBps = shareholder?.share_bps ?? 0;
      const balance = coOwnerBalance(meterId, address, shareBps);
      return res.json({
        meter_id: meterId,
        address,
        share_bps: shareBps,
        share_percent: shareBps / 100,
        accumulated_cost_stroops: balance.accumulatedCostStroops.toString(),
        accrued_cost_share_stroops: balance.accruedCostShareStroops.toString(),
        assumed_debt_stroops: balance.assumedDebtStroops.toString(),
        settled_stroops: balance.settledStroops.toString(),
        outstanding_balance_stroops: balance.outstandingBalanceStroops.toString(),
        has_outstanding_balance: balance.outstandingBalanceStroops > 0n,
      });
    }),
  );
  /**
   * POST /api/meters/:id/shareholders — add a co-owner with a share (Issue #1061).
   *
   * Rejects allocations that would exceed 100% of the meter's shares.
   */
  meterRouter.post(
    "/:id/shareholders",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      const parsed = AddShareholderSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message ?? "Invalid request body",
          code: "VALIDATION_ERROR",
          details: parsed.error.issues,
        });
      }
      const { address, share_bps } = parsed.data;

      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      const shareholders = getShareholders(meterId);
      if (shareholders.some((s) => s.address === address)) {
        return res.status(409).json({
          error: "Address is already a shareholder of this meter",
          code: "ALREADY_SHAREHOLDER",
        });
      }

      const allocated = totalAllocatedBps(shareholders);
      if (allocated + share_bps > TOTAL_SHARES_BPS) {
        return res.status(400).json({
          error: `Allocation exceeds 100% of shares: ${allocated} bps already allocated, ${share_bps} bps requested, only ${TOTAL_SHARES_BPS - allocated} bps remaining`,
          code: "OVER_ALLOCATED",
          total_allocated_bps: allocated,
          remaining_bps: TOTAL_SHARES_BPS - allocated,
        });
      }

      const updated = [...shareholders, { address, share_bps }];
      coOwnershipStore.set(meterId, updated);
      // New co-owners only accrue cost-share from acquisition onwards.
      addLedgerAmount(
        accruedBaselineStore,
        meterId,
        address,
        accruedCostShare(accumulatedCostStroops(meterId), share_bps),
      );

      const hash = await stellar.invoke("add_shareholder", [
        StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        StellarSdk.nativeToScVal(address, { type: "address" }),
        StellarSdk.nativeToScVal(share_bps, { type: "u32" }),
      ]);

      invalidateCache(`/api/meters/${meterId}`);

      return res.status(201).json({
        hash,
        meter_id: meterId,
        shareholder: { address, share_bps, share_percent: share_bps / 100 },
        total_allocated_bps: allocated + share_bps,
        remaining_bps: TOTAL_SHARES_BPS - (allocated + share_bps),
      });
    }),
  );

  /**
   * PATCH /api/meters/:id/shareholders — update an existing shareholder's share (Issue #1061).
   *
   * Rejects updates that would push total allocation above 100%.
   */
  meterRouter.patch(
    "/:id/shareholders",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      const parsed = UpdateShareSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message ?? "Invalid request body",
          code: "VALIDATION_ERROR",
          details: parsed.error.issues,
        });
      }
      const { address, share_bps } = parsed.data;

      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      const shareholders = getShareholders(meterId);
      const existing = shareholders.find((s) => s.address === address);
      if (!existing) {
        return res.status(404).json({
          error: "Address is not a shareholder of this meter",
          code: "SHAREHOLDER_NOT_FOUND",
        });
      }

      const allocated = totalAllocatedBps(shareholders);
      const projected = allocated - existing.share_bps + share_bps;
      if (projected > TOTAL_SHARES_BPS) {
        return res.status(400).json({
          error: `Allocation exceeds 100% of shares: ${allocated} bps already allocated, update would require ${projected} bps`,
          code: "OVER_ALLOCATED",
          total_allocated_bps: allocated,
          remaining_bps: TOTAL_SHARES_BPS - allocated,
        });
      }

      const updated = shareholders.map((s) =>
        s.address === address ? { address, share_bps } : s,
      );
      coOwnershipStore.set(meterId, updated);

      const hash = await stellar.invoke("update_shareholder_share", [
        StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        StellarSdk.nativeToScVal(address, { type: "address" }),
        StellarSdk.nativeToScVal(share_bps, { type: "u32" }),
      ]);

      invalidateCache(`/api/meters/${meterId}`);

      return res.json({
        hash,
        meter_id: meterId,
        shareholder: { address, share_bps, share_percent: share_bps / 100 },
        total_allocated_bps: projected,
        remaining_bps: TOTAL_SHARES_BPS - projected,
      });
    }),
  );

  /**
   * POST /api/meters/:id/shareholders/transfer — move shares between addresses (Issue #1061).
   *
   * Transfers part or all of `from`'s share to `to`. If `to` is not yet a
   * shareholder, a new entry is created for them.
   */
  meterRouter.post(
    "/:id/shareholders/transfer",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      const parsed = TransferShareSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message ?? "Invalid request body",
          code: "VALIDATION_ERROR",
          details: parsed.error.issues,
        });
      }
      const { from, to, share_bps, settlement_amount_stroops, buyer_assumes_debt } = parsed.data;

      if (from === to) {
        return res.status(400).json({
          error: "Cannot transfer shares to the same address",
          code: "VALIDATION_ERROR",
        });
      }

      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      const shareholders = getShareholders(meterId);
      const sender = shareholders.find((s) => s.address === from);
      if (!sender) {
        return res.status(404).json({
          error: "Sender is not a shareholder of this meter",
          code: "SHAREHOLDER_NOT_FOUND",
        });
      }
      if (sender.share_bps < share_bps) {
        return res.status(400).json({
          error: `Insufficient shares: sender holds ${sender.share_bps} bps, ${share_bps} bps requested`,
          code: "INSUFFICIENT_SHARES",
          available_bps: sender.share_bps,
        });
      }

      // Issue #1326: seller must settle their outstanding pro-rata balance
      // (or the buyer must assume it) before the transfer completes.
      const sellerBalance = coOwnerBalance(meterId, from, sender.share_bps);
      const requiredSettlement = requiredSettlementForTransfer(
        sellerBalance.outstandingBalanceStroops,
        sender.share_bps,
        share_bps,
      );
      const decision = evaluateTransferSettlement({
        requiredSettlementStroops: requiredSettlement,
        settlementAmountStroops:
          settlement_amount_stroops === undefined ? undefined : BigInt(settlement_amount_stroops),
        buyerAssumesDebt: buyer_assumes_debt,
      });
      if (!decision.allowed) {
        return res.status(409).json({
          error:
            "Seller has an outstanding co-ownership balance that must be settled, or assumed by the buyer, before transfer",
          code: "OUTSTANDING_BALANCE",
          meter_id: meterId,
          from,
          to,
          outstanding_balance_stroops: sellerBalance.outstandingBalanceStroops.toString(),
          required_settlement_stroops: decision.requiredSettlementStroops.toString(),
        });
      }

      const updated = shareholders
        .map((s) => (s.address === from ? { ...s, share_bps: s.share_bps - share_bps } : s))
        .filter((s) => s.share_bps > 0);

      const recipient = updated.find((s) => s.address === to);
      if (recipient) {
        recipient.share_bps += share_bps;
      } else {
        updated.push({ address: to, share_bps });
      }

      coOwnershipStore.set(meterId, updated);

      const hash = await stellar.invoke("transfer_shares", [
        StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        StellarSdk.nativeToScVal(from, { type: "address" }),
        StellarSdk.nativeToScVal(to, { type: "address" }),
        StellarSdk.nativeToScVal(share_bps, { type: "u32" }),
      ]);

      // Buyer accrues only from acquisition; seller's accrued history is
      // preserved despite their reduced share.
      const transferredAccrued = accruedCostShare(accumulatedCostStroops(meterId), share_bps);
      addLedgerAmount(accruedBaselineStore, meterId, to, transferredAccrued);
      addLedgerAmount(accruedBaselineStore, meterId, from, -transferredAccrued);
      // Record settlement / debt assumption and emit OwnershipTransferred.
      if (decision.debtAssumed) {
        addLedgerAmount(settledStore, meterId, from, decision.settledAmountStroops);
        addLedgerAmount(assumedDebtStore, meterId, to, decision.settledAmountStroops);
      } else if (decision.settledAmountStroops > 0n) {
        addLedgerAmount(settledStore, meterId, from, decision.settledAmountStroops);
      }
      const event = buildOwnershipTransferredEvent({
        meterId,
        oldOwner: from,
        newOwner: to,
        shareBps: share_bps,
        settledAmountStroops: decision.settledAmountStroops,
        debtAssumedByBuyer: decision.debtAssumed,
      });
      ownershipTransferEvents.push(event);
      logger.info("OwnershipTransferred", { ...event });
      invalidateCache(`/api/meters/${meterId}`);

      return res.json({
        hash,
        meter_id: meterId,
        from,
        to,
        share_bps,
        settled_amount_stroops: decision.settledAmountStroops.toString(),
        debt_assumed_by_buyer: decision.debtAssumed,
        event,
        shareholders: updated.map((s) => ({
          address: s.address,
          share_bps: s.share_bps,
          share_percent: s.share_bps / 100,
        })),
        total_allocated_bps: totalAllocatedBps(updated),
      });
    }),
  );

  /** POST /api/meters/:id/transfer — admin transfers meter ownership to a new owner */
  meterRouter.post(
    "/:id/transfer",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      const { new_owner } = req.body;

      // Validate new_owner is provided
      if (!new_owner) {
        return res.status(400).json({ error: "new_owner is required", code: "VALIDATION_ERROR" });
      }

      // Validate new_owner is a valid Stellar address
      try {
        StellarSdk.StrKey.decodeEd25519PublicKey(new_owner);
      } catch {
        return res.status(400).json({ error: "Invalid Stellar address", code: "VALIDATION_ERROR" });
      }

      // Check if meter exists
      try {
        await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }

      // Invoke transfer_meter_ownership contract function
      const hash = await stellar.invoke("transfer_meter_ownership", [
        StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        StellarSdk.nativeToScVal(new_owner, { type: "address" }),
      ]);

      res.json({ hash, meter_id: meterId, new_owner });
    }),
  );

  /** DELETE /api/meters/:id — admin deregisters a meter */
  meterRouter.delete(
    "/:id",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      let meter: any;
      try {
        const result = await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
        meter = StellarSdk.scValToNative(result);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }
      if (!meter) return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      const hash = await stellar.invoke("deregister_meter", [
        StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
      ]);
      invalidateCache(`/api/meters/${meterId}`);
      return res.json({ hash, meter_id: meterId, deleted: true });
    }),
  );

  /** POST /api/meters/:id/renew — trigger plan renewal payment for an expired meter */
  meterRouter.post(
    "/:id/renew",
    requireAdminKey,
    asyncHandler(async (req, res) => {
      const meterId = req.params.id;
      const { amount_xlm, plan } = req.body as { amount_xlm: unknown; plan: unknown };

      const amount = Number(amount_xlm);
      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({ error: "amount_xlm must be a positive number", code: "VALIDATION_ERROR" });
      }

      let meter: any;
      try {
        const result = await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        ]);
        meter = StellarSdk.scValToNative(result);
      } catch {
        return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });
      }
      if (!meter) return res.status(404).json({ error: "Meter not found", code: "NOT_FOUND" });



      const planValue = plan ?? meter.plan;
      const hash = await stellar.invoke("make_payment", [
        StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
        StellarSdk.nativeToScVal(BigInt(Math.round(amount * 1e7)), { type: "i128" }),
        StellarSdk.nativeToScVal(planValue, { type: "symbol" }),
      ]);
      return res.json({ hash, meter_id: meterId, renewed: true });
    }),
  );

  // ── Helper Functions ──────────────────────────────────────────────────────

  /**
   * Parse a contract event into a structured format.
   * Contract events have topics: (EVT_NS, action, meter_id)
   * and data varies by event type (payment, usage, etc.)
   */
  function parseContractEvent(event: any): any | null {
    try {
      const topics: StellarSdk.xdr.ScVal[] = (event.topic ?? []).map((t: string) =>
        StellarSdk.xdr.ScVal.fromXDR(t, "base64"),
      );

      if (topics.length < 2) return null;

      // topics[0] = namespace "solargrid", topics[1] = action (payment, usage, etc.)
      const actionVal = topics[1];
      const action =
        actionVal.switch().name === "scvSymbol"
          ? actionVal.sym().toString()
          : "unknown";

      // topics[2] = meter_id (if present)
      let meterId = "unknown";
      if (topics.length >= 3) {
        const meterVal = topics[2];
        meterId =
          meterVal.switch().name === "scvSymbol"
            ? meterVal.sym().toString()
            : "unknown";
      }

      // Parse event data
      const dataXdr = event.value ?? event.data;
      let eventData: any = null;

      if (dataXdr) {
        try {
          const dataVal = StellarSdk.xdr.ScVal.fromXDR(dataXdr, "base64");
          eventData = StellarSdk.scValToNative(dataVal);
        } catch {
          // leave null
        }
      }

      const timestamp = event.ledgerClosedAt
        ? new Date(event.ledgerClosedAt).toISOString()
        : new Date().toISOString();

      return {
        id: event.id ?? event.txHash ?? `${event.ledger}-${event.contractId}`,
        txHash: event.txHash ?? "",
        timestamp,
        action,
        meterId,
        data: eventData,
      };
    } catch {
      return null;
    }
  }

  return meterRouter;
}
