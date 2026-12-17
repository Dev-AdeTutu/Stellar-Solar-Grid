import { Router } from "express";
import { detectOutliers, improvement, recordFix, MeterProfile } from "../lib/benchmarking.js";
import {
  compareWithPeers,
  calculatePerformanceScore,
  getRecommendations,
  recordScoreSnapshot,
  getScoreHistory,
  CohortFilters,
  MIN_COHORT_SIZE,
} from "../lib/benchmarking.js";

export const benchmarkingRouter = Router();

/** POST /api/benchmarking/analyze  body: { meters: MeterProfile[], threshold? } */
benchmarkingRouter.post("/analyze", (req, res) => {
  const { meters, threshold } = req.body as { meters: MeterProfile[]; threshold?: number };
  if (!Array.isArray(meters)) return res.status(400).json({ error: "meters array required" });
  res.json({ outliers: detectOutliers(meters, threshold) });
});

benchmarkingRouter.post("/fixes", (req, res) => {
  const { meterId, baselineRatio, action } = req.body;
  recordFix(meterId, Number(baselineRatio), action);
  res.status(201).json({ ok: true });
});

benchmarkingRouter.get("/fixes/:meterId", (req, res) => {
  const r = improvement(req.params.meterId, Number(req.query.currentRatio ?? 0));
  r ? res.json(r) : res.status(404).json({ error: "No fix recorded" });
});

function parseCohortFilters(source: Record<string, unknown>): CohortFilters {
  const filters: CohortFilters = {};
  const size = source.size ?? source.buildingSize;
  if (size !== undefined && size !== null && size !== "") {
    const n = Number(size);
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error("size must be a positive number");
    }
    filters.size = n;
  }
  const type = source.type ?? source.buildingType;
  if (type !== undefined && type !== null && type !== "") {
    if (typeof type !== "string") throw new Error("type must be a string");
    filters.type = type;
  }
  const location = source.location;
  if (location !== undefined && location !== null && location !== "") {
    if (typeof location !== "string") throw new Error("location must be a string");
    filters.location = location;
  }
  return filters;
}

function isValidMeter(meter: unknown): meter is MeterProfile {
  if (!meter || typeof meter !== "object") return false;
  const m = meter as Record<string, unknown>;
  return typeof m.id === "string" && m.id.length > 0;
}

/** POST /api/benchmarking/compare  body: { meter: MeterProfile, filters?: { size?, type?, location? } } */
benchmarkingRouter.post("/compare", (req, res) => {
  const { meter, filters: rawFilters, cohort } = req.body as {
    meter?: MeterProfile;
    filters?: Record<string, unknown>;
    cohort?: Record<string, unknown>;
  };

  if (!isValidMeter(meter)) {
    return res.status(400).json({ error: "meter with a valid id is required" });
  }

  let filters: CohortFilters;
  try {
    filters = parseCohortFilters(rawFilters ?? cohort ?? {});
  } catch (err) {
    return res.status(400).json({ error: (err as Error).message });
  }

  try {
    const result = compareWithPeers(meter, filters);
    if (!result || result.cohortSize < MIN_COHORT_SIZE) {
      return res.status(404).json({
        error: `Insufficient peer data: cohort must contain at least ${MIN_COHORT_SIZE} peers`,
      });
    }
    res.json({
      meterId: meter.id,
      cohortSize: result.cohortSize,
      percentile: result.percentile,
      aggregates: result.aggregates,
      filters,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** POST /api/benchmarking/score  body: { meter: MeterProfile, filters?: { size?, type?, location? } } */
benchmarkingRouter.post("/score", (req, res) => {
  const { meter, filters: rawFilters, cohort } = req.body as {
    meter?: MeterProfile;
    filters?: Record<string, unknown>;
    cohort?: Record<string, unknown>;
  };

  if (!isValidMeter(meter)) {
    return res.status(400).json({ error: "meter with a valid id is required" });
  }

  let filters: CohortFilters;
  try {
    filters = parseCohortFilters(rawFilters ?? cohort ?? {});
  } catch (err) {
    return res.status(400).json({ error: (err as Error).message });
  }

  try {
    const result = calculatePerformanceScore(meter, filters);
    if (!result || result.cohortSize < MIN_COHORT_SIZE) {
      return res.status(404).json({
        error: `Insufficient peer data: cohort must contain at least ${MIN_COHORT_SIZE} peers`,
      });
    }
    const score = Math.max(0, Math.min(100, Math.round(result.score)));
    recordScoreSnapshot(meter.id, score);
    res.json({
      meterId: meter.id,
      score,
      percentile: result.percentile,
      cohortSize: result.cohortSize,
      breakdown: result.breakdown,
      filters,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** GET /api/benchmarking/recommendations?meterId=...&size=...&type=...&location=... */
benchmarkingRouter.get("/recommendations", (req, res) => {
  const meterId = req.query.meterId;
  if (typeof meterId !== "string" || meterId.length === 0) {
    return res.status(400).json({ error: "meterId query parameter is required" });
  }

  let filters: CohortFilters;
  try {
    filters = parseCohortFilters(req.query as Record<string, unknown>);
  } catch (err) {
    return res.status(400).json({ error: (err as Error).message });
  }

  try {
    const result = getRecommendations(meterId, filters);
    if (!result || result.cohortSize < MIN_COHORT_SIZE) {
      return res.status(404).json({
        error: `Insufficient peer data: cohort must contain at least ${MIN_COHORT_SIZE} peers`,
      });
    }
    res.json({
      meterId,
      cohortSize: result.cohortSize,
      recommendations: result.recommendations,
      filters,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** POST /api/benchmarking/recommendations  body: { meter: MeterProfile, filters?: { size?, type?, location? } } */
benchmarkingRouter.post("/recommendations", (req, res) => {
  const { meter, filters: rawFilters, cohort } = req.body as {
    meter?: MeterProfile;
    filters?: Record<string, unknown>;
    cohort?: Record<string, unknown>;
  };

  if (!isValidMeter(meter)) {
    return res.status(400).json({ error: "meter with a valid id is required" });
  }

  let filters: CohortFilters;
  try {
    filters = parseCohortFilters(rawFilters ?? cohort ?? {});
  } catch (err) {
    return res.status(400).json({ error: (err as Error).message });
  }

  try {
    const result = getRecommendations(meter.id, filters);
    if (!result || result.cohortSize < MIN_COHORT_SIZE) {
      return res.status(404).json({
        error: `Insufficient peer data: cohort must contain at least ${MIN_COHORT_SIZE} peers`,
      });
    }
    res.json({
      meterId: meter.id,
      cohortSize: result.cohortSize,
      recommendations: result.recommendations,
      filters,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** GET /api/benchmarking/history/:meterId */
benchmarkingRouter.get("/history/:meterId", (req, res) => {
  const { meterId } = req.params;
  if (!meterId) {
    return res.status(400).json({ error: "meterId is required" });
  }

  try {
    const history = getScoreHistory(meterId);
    if (!history || !Array.isArray(history.snapshots) || history.snapshots.length === 0) {
      return res.status(404).json({ error: "No history recorded for this meter" });
    }
    res.json({
      meterId,
      snapshots: history.snapshots,
      trend: history.trend,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});