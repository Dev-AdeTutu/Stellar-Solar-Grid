export interface MeterProfile {
  meterId: string;
  lat: number;
  lng: number;
  capacityKw: number;
  ageYears: number;
  /** Actual daily output in kWh */
  dailyKwh: number;
  /** Fraction of daily output produced in morning vs afternoon, used to infer shading */
  morningRatio?: number;
}

export interface Outlier {
  meterId: string;
  clusterId: number;
  performanceRatio: number;
  zScore: number;
  rootCause: string;
  recommendation: string;
}

const features = (m: MeterProfile) => [m.lat, m.lng, m.capacityKw / 10, m.ageYears / 5];
const dist = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));

/** k-means clustering on location, capacity and age. */
export function clusterMeters(meters: MeterProfile[], k = Math.max(1, Math.round(Math.sqrt(meters.length / 2))), iters = 20): number[] {
  if (!meters.length) return [];
  const pts = meters.map(features);
  let centroids = pts.slice(0, Math.min(k, pts.length)).map((p) => [...p]);
  let labels = new Array(pts.length).fill(0);
  for (let it = 0; it < iters; it++) {
    labels = pts.map((p) => centroids.reduce((best, c, i) => (dist(p, c) < dist(p, centroids[best]) ? i : best), 0));
    centroids = centroids.map((c, i) => {
      const members = pts.filter((_, j) => labels[j] === i);
      return members.length ? c.map((_, d) => members.reduce((s, m) => s + m[d], 0) / members.length) : c;
    });
  }
  return labels;
}

function diagnose(m: MeterProfile, ratio: number, clusterMean: number): [string, string] {
  if (m.morningRatio !== undefined && (m.morningRatio < 0.3 || m.morningRatio > 0.7))
    return ["Partial shading", "Inspect surroundings and trim vegetation or relocate panels"];
  if (ratio < clusterMean * 0.5) return ["Faulty panel or inverter", "Dispatch technician to test panel strings and inverter"];
  if (m.ageYears > 15) return ["Panel degradation", "Schedule panel replacement"];
  return ["Soiling / dirty panels", "Schedule panel cleaning"];
}

/** Detect underperforming meters within each cluster using z-score of performance ratio. */
export function detectOutliers(meters: MeterProfile[], threshold = -1.5): Outlier[] {
  const labels = clusterMeters(meters);
  const ratios = meters.map((m) => m.dailyKwh / Math.max(m.capacityKw, 0.001));
  const out: Outlier[] = [];
  for (const cid of new Set(labels)) {
    const idx = labels.map((l, i) => (l === cid ? i : -1)).filter((i) => i >= 0);
    const vals = idx.map((i) => ratios[i]);
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const std = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length) || 1e-9;
    for (const i of idx) {
      const z = (ratios[i] - mean) / std;
      if (vals.length > 2 && z < threshold) {
        const [rootCause, recommendation] = diagnose(meters[i], ratios[i], mean);
        out.push({ meterId: meters[i].meterId, clusterId: cid, performanceRatio: ratios[i], zScore: z, rootCause, recommendation });
      }
    }
  }
  return out;
}

/** Tracks performance before/after corrective actions. */
const fixes = new Map<string, { baseline: number; fixedAt: number; action: string }>();

export function recordFix(meterId: string, baselineRatio: number, action: string) {
  fixes.set(meterId, { baseline: baselineRatio, fixedAt: Date.now(), action });
}

export function improvement(meterId: string, currentRatio: number) {
  const f = fixes.get(meterId);
  if (!f) return null;
  return { ...f, current: currentRatio, improvementPct: ((currentRatio - f.baseline) / (f.baseline || 1)) * 100 };
}

// ---------------------------------------------------------------------------
// Energy performance benchmarking (#933)
// ---------------------------------------------------------------------------

export type BuildingType = "residential" | "commercial" | "industrial" | "agricultural" | "unknown";

export interface BenchmarkProfile extends MeterProfile {
  /** Optional explicit building type; otherwise inferred from capacity. */
  buildingType?: BuildingType;
  /** Optional region identifier; otherwise derived from rounded coordinates. */
  region?: string;
}

export interface CohortKey {
  sizeBucket: string;
  buildingType: BuildingType;
  region: string;
}

export interface BenchmarkScore {
  meterId: string;
  score: number; // 0-100
  performanceRatio: number;
  cohort: CohortKey;
  cohortSize: number;
  percentile: number; // 0-100, share of peers at or below this meter
  peerMedianRatio: number;
  peerTopQuartileRatio: number;
  privacySuppressed: boolean;
}

export interface BenchmarkRecommendation {
  meterId: string;
  category: "capacity_factor" | "shading" | "age" | "cleaning" | "general";
  message: string;
  priority: "high" | "medium" | "low";
  expectedGainPct?: number;
}

export interface ScoreSnapshot {
  timestamp: number;
  score: number;
  performanceRatio: number;
}

export interface ProgressSummary {
  meterId: string;
  history: ScoreSnapshot[];
  latest: ScoreSnapshot | null;
  first: ScoreSnapshot | null;
  deltaScore: number;
  deltaRatioPct: number;
  trend: "improving" | "declining" | "stable" | "insufficient_data";
}

export const MIN_COHORT_SIZE = 5;

const ratioOf = (m: MeterProfile) => m.dailyKwh / Math.max(m.capacityKw, 0.001);

export function sizeBucket(capacityKw: number): string {
  if (capacityKw < 5) return "xs(<5kW)";
  if (capacityKw < 20) return "s(5-20kW)";
  if (capacityKw < 100) return "m(20-100kW)";
  if (capacityKw < 500) return "l(100-500kW)";
  return "xl(500kW+)";
}

export function inferBuildingType(m: BenchmarkProfile): BuildingType {
  if (m.buildingType) return m.buildingType;
  if (m.capacityKw >= 500) return "industrial";
  if (m.capacityKw >= 100) return "commercial";
  if (m.capacityKw >= 20) return "agricultural";
  if (m.capacityKw > 0) return "residential";
  return "unknown";
}

export function regionOf(m: BenchmarkProfile): string {
  if (m.region) return m.region;
  // Round to ~1 degree (~110km) to preserve privacy while grouping similar climates.
  return `${Math.round(m.lat)}:${Math.round(m.lng)}`;
}

export function cohortKeyOf(m: BenchmarkProfile): CohortKey {
  return {
    sizeBucket: sizeBucket(m.capacityKw),
    buildingType: inferBuildingType(m),
    region: regionOf(m),
  };
}

const cohortId = (k: CohortKey) => `${k.sizeBucket}|${k.buildingType}|${k.region}`;

function percentileRank(sorted: number[], value: number): number {
  if (!sorted.length) return 50;
  let below = 0;
  for (const v of sorted) if (v <= value) below++;
  return (below / sorted.length) * 100;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function clampScore(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v * 10) / 10));
}

/**
 * Compute a 0-100 performance score for a meter relative to its peer cohort.
 * Cohorts with fewer than MIN_COHORT_SIZE members are privacy-suppressed:
 * the score falls back to an absolute capacity-factor heuristic and no peer
 * aggregates are returned.
 */
export function scoreMeter(meter: BenchmarkProfile, allMeters: BenchmarkProfile[]): BenchmarkScore {
  const key = cohortKeyOf(meter);
  const id = cohortId(key);
  const ratio = ratioOf(meter);
  const peers = allMeters.filter((m) => m.meterId !== meter.meterId && cohortId(cohortKeyOf(m)) === id);
  const peerRatios = peers.map(ratioOf).sort((a, b) => a - b);

  if (peerRatios.length + 1 < MIN_COHORT_SIZE) {
    // Privacy-preserving fallback: absolute heuristic (typical good ratio ~5 kWh/kW/day).
    const absolute = clampScore((ratio / 5) * 100);
    return {
      meterId: meter.meterId,
      score: absolute,
      performanceRatio: ratio,
      cohort: key,
      cohortSize: peerRatios.length + 1,
      percentile: absolute,
      peerMedianRatio: 0,
      peerTopQuartileRatio: 0,
      privacySuppressed: true,
    };
  }

  const all = [...peerRatios, ratio].sort((a, b) => a - b);
  const pct = percentileRank(all, ratio);
  const median = quantile(peerRatios, 0.5);
  const topQuartile = quantile(peerRatios, 0.75);
  // Blend percentile with ratio-vs-top-quartile to reward absolute performance.
  const ratioScore = topQuartile > 0 ? Math.min(100, (ratio / topQuartile) * 100) : pct;
  const score = clampScore(pct * 0.6 + ratioScore * 0.4);

  return {
    meterId: meter.meterId,
    score,
    performanceRatio: ratio,
    cohort: key,
    cohortSize: all.length,
    percentile: Math.round(pct * 10) / 10,
    peerMedianRatio: median,
    peerTopQuartileRatio: topQuartile,
    privacySuppressed: false,
  };
}

/** Score all meters and return a map keyed by meterId. */
export function benchmarkAll(meters: BenchmarkProfile[]): Record<string, BenchmarkScore> {
  const out: Record<string, BenchmarkScore> = {};
  for (const m of meters) out[m.meterId] = scoreMeter(m, meters);
  return out;
}

/**
 * Generate best-practice recommendations by comparing a meter against the
 * top quartile of its cohort (or absolute heuristics when suppressed).
 */
export function recommendImprovements(meter: BenchmarkProfile, allMeters: BenchmarkProfile[]): BenchmarkRecommendation[] {
  const score = scoreMeter(meter, allMeters);
  const recs: BenchmarkRecommendation[] = [];
  const ratio = score.performanceRatio;

  if (!score.privacySuppressed && score.peerTopQuartileRatio > 0 && ratio < score.peerTopQuartileRatio) {
    const gap = ((score.peerTopQuartileRatio - ratio) / score.peerTopQuartileRatio) * 100;
    recs.push({
      meterId: meter.meterId,
      category: "capacity_factor",
      message: `Top quartile peers in your cohort achieve ${score.peerTopQuartileRatio.toFixed(2)} kWh/kW/day vs your ${ratio.toFixed(2)}.`,
      priority: gap > 25 ? "high" : gap > 10 ? "medium" : "low",
      expectedGainPct: Math.round(gap * 10) / 10,
    });
  }

  if (meter.morningRatio !== undefined && (meter.morningRatio < 0.3 || meter.morningRatio > 0.7)) {
    recs.push({
      meterId: meter.meterId,
      category: "shading",
      message: "Output is skewed toward one half of the day; inspect for shading and trim vegetation.",
      priority: "medium",
      expectedGainPct: 8,
    });
  }

  if (meter.ageYears > 15) {
    recs.push({
      meterId: meter.meterId,
      category: "age",
      message: "System is over 15 years old; consider panel replacement to recover degradation losses.",
      priority: "medium",
      expectedGainPct: 10,
    });
  }

  if (score.score < 60) {
    recs.push({
      meterId: meter.meterId,
      category: "cleaning",
      message: "Schedule panel cleaning; soiling commonly accounts for 5-15% output loss.",
      priority: score.score < 40 ? "high" : "medium",
      expectedGainPct: 7,
    });
  }

  if (!recs.length) {
    recs.push({
      meterId: meter.meterId,
      category: "general",
      message: "Performance is in line with top peers; maintain current operations and monitoring.",
      priority: "low",
    });
  }

  return recs;
}

// ---------------------------------------------------------------------------
// Historical progress tracking
// ---------------------------------------------------------------------------

const scoreHistory = new Map<string, ScoreSnapshot[]>();

/** Persist a timestamped score snapshot for a meter. */
export function recordScoreSnapshot(meterId: string, score: number, performanceRatio: number, timestamp = Date.now()): ScoreSnapshot {
  const snap: ScoreSnapshot = { timestamp, score, performanceRatio };
  const list = scoreHistory.get(meterId) ?? [];
  list.push(snap);
  list.sort((a, b) => a.timestamp - b.timestamp);
  scoreHistory.set(meterId, list);
  return snap;
}

/** Convenience: score a meter against peers and persist the snapshot. */
export function recordBenchmark(meter: BenchmarkProfile, allMeters: BenchmarkProfile[], timestamp = Date.now()): BenchmarkScore {
  const s = scoreMeter(meter, allMeters);
  recordScoreSnapshot(meter.meterId, s.score, s.performanceRatio, timestamp);
  return s;
}

export function getScoreHistory(meterId: string): ScoreSnapshot[] {
  return [...(scoreHistory.get(meterId) ?? [])];
}

/** Compute trend and deltas from the recorded history for a meter. */
export function getProgress(meterId: string): ProgressSummary {
  const history = getScoreHistory(meterId);
  const first = history.length ? history[0] : null;
  const latest = history.length ? history[history.length - 1] : null;
  if (!first || !latest || history.length < 2) {
    return {
      meterId,
      history,
      latest,
      first,
      deltaScore: 0,
      deltaRatioPct: 0,
      trend: "insufficient_data",
    };
  }
  const deltaScore = Math.round((latest.score - first.score) * 10) / 10;
  const deltaRatioPct = first.performanceRatio > 0
    ? Math.round(((latest.performanceRatio - first.performanceRatio) / first.performanceRatio) * 1000) / 10
    : 0;
  const trend: ProgressSummary["trend"] =
    deltaScore > 2 ? "improving" : deltaScore < -2 ? "declining" : "stable";
  return { meterId, history, latest, first, deltaScore, deltaRatioPct, trend };
}

/** Clear stored history (useful for tests). */
export function clearScoreHistory(meterId?: string): void {
  if (meterId) scoreHistory.delete(meterId);
  else scoreHistory.clear();
}
