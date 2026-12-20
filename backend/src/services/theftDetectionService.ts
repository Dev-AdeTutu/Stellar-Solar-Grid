/**
 * Parse an externally sourced score or threshold (e.g. a Redis string such as
 * "9.5") into a finite number. Returns undefined for anything that is not a
 * real numeric value; blank strings, null and booleans are rejected because
 * Number() would silently coerce them to 0 or 1.
 */
export function parseNumericScore(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Numeric comparison of an externally sourced score against a threshold.
 * Both sides are parsed to numbers first so that "9.5" never beats 10 through
 * lexicographic comparison. Returns false when either side is not numeric.
 * Pass `inclusive` to treat a score equal to the threshold as exceeding it.
 */
export function scoreExceedsThreshold(score: unknown, threshold: unknown, inclusive = false): boolean {
  const numericScore = parseNumericScore(score);
  const numericThreshold = parseNumericScore(threshold);
  if (numericScore === undefined || numericThreshold === undefined) return false;
  return inclusive ? numericScore >= numericThreshold : numericScore > numericThreshold;
}

export interface ConsumptionReading {
  timestamp: string;
  kwh: number;
  voltage?: number;
  current?: number;
}

export interface BaselineModel {
  meterId: string;
  hourlyMean: number[];
  hourlyStdDev: number[];
  overallMean: number;
  overallStdDev: number;
}

export interface TheftAnomaly {
  type: 'SUDDEN_DROP' | 'IRREGULAR_PATTERN' | 'ZERO_LOAD_BYPASS' | 'PHASE_IMBALANCE';
  timestamp: string;
  expectedKwh: number;
  actualKwh: number;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  description: string;
}

export interface ProviderAlert {
  alertId: string;
  meterId: string;
  riskScore: number;
  probability: number;
  triggeredAt: string;
  notifiedProvider: boolean;
  message: string;
}

export interface InvestigationReport {
  reportId: string;
  meterId: string;
  generatedAt: string;
  riskScore: number;
  classification: 'NORMAL' | 'SUSPICIOUS' | 'HIGH_THEFT_PROBABILITY';
  estimatedRevenueLossKwh: number;
  anomalies: TheftAnomaly[];
  recommendedActions: string[];
}

export class TheftDetectionService {
  private models = new Map<string, BaselineModel>();
  private alerts: ProviderAlert[] = [];

  /**
   * Train statistical/ML baseline model on historical normal consumption patterns
   */
  public trainNormalPatternModel(meterId: string, historicalReadings: ConsumptionReading[]): BaselineModel {
    const hourlyBuckets: number[][] = Array.from({ length: 24 }, () => []);
    const allValues: number[] = [];

    for (const r of historicalReadings) {
      const hour = new Date(r.timestamp).getUTCHours();
      hourlyBuckets[hour].push(r.kwh);
      allValues.push(r.kwh);
    }

    const calcMean = (arr: number[]) =>
      arr.length === 0 ? 1.0 : arr.reduce((a, b) => a + b, 0) / arr.length;
    const calcStd = (arr: number[], mean: number) => {
      if (arr.length <= 1) return 0.25;
      const variance = arr.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / arr.length;
      return Math.max(Math.sqrt(variance), 0.05);
    };

    const overallMean = calcMean(allValues);
    const overallStdDev = calcStd(allValues, overallMean);

    const hourlyMean = hourlyBuckets.map((b) => (b.length ? calcMean(b) : overallMean));
    const hourlyStdDev = hourlyBuckets.map((b, i) => (b.length ? calcStd(b, hourlyMean[i]) : overallStdDev));

    const model: BaselineModel = {
      meterId,
      hourlyMean,
      hourlyStdDev,
      overallMean,
      overallStdDev,
    };

    this.models.set(meterId, model);
    return model;
  }

  /**
   * Analyze recent meter readings against the trained ML consumption profile
   */
  public analyzeMeterTheft(meterId: string, recentReadings: ConsumptionReading[]) {
    const model =
      this.models.get(meterId) ||
      this.trainNormalPatternModel(meterId, [
        { timestamp: '2026-10-01T10:00:00Z', kwh: 4.2 },
        { timestamp: '2026-10-01T11:00:00Z', kwh: 4.5 },
        { timestamp: '2026-10-01T12:00:00Z', kwh: 4.8 },
      ]);

    const anomalies: TheftAnomaly[] = [];
    let estimatedRevenueLossKwh = 0;

    for (let i = 0; i < recentReadings.length; i++) {
      const reading = recentReadings[i];
      const hour = new Date(reading.timestamp).getUTCHours();
      const expected = model.hourlyMean[hour] || model.overallMean;
      const std = model.hourlyStdDev[hour] || model.overallStdDev;
      const zScore = (expected - reading.kwh) / std;

      // 1. Detect Zero-Load / Meter Bypass
      if (reading.kwh <= 0.05 && expected > 1.0) {
        anomalies.push({
          type: 'ZERO_LOAD_BYPASS',
          timestamp: reading.timestamp,
          expectedKwh: Number(expected.toFixed(2)),
          actualKwh: reading.kwh,
          severity: 'CRITICAL',
          description: 'Near-zero consumption recorded during historically active load period (likely meter bypass).',
        });
        estimatedRevenueLossKwh += Math.max(0, expected - reading.kwh);
        continue;
      }

      // 2. Detect Sudden Drops (> 65% drop from expected and high Z-score)
      if (reading.kwh < expected * 0.35 && zScore > 2.2) {
        anomalies.push({
          type: 'SUDDEN_DROP',
          timestamp: reading.timestamp,
          expectedKwh: Number(expected.toFixed(2)),
          actualKwh: reading.kwh,
          severity: 'HIGH',
          description: `Consumption dropped by ${Math.round((1 - reading.kwh / expected) * 100)}% below expected profile.`,
        });
        estimatedRevenueLossKwh += Math.max(0, expected - reading.kwh);
      }

      // 3. Detect Irregular Pattern / Tamper Oscillations
      if (i > 0) {
        const prev = recentReadings[i - 1];
        const deltaRatio = Math.abs(reading.kwh - prev.kwh) / Math.max(expected, 0.1);
        if (deltaRatio > 1.75 || Math.abs(zScore) > 3.0) {
          anomalies.push({
            type: 'IRREGULAR_PATTERN',
            timestamp: reading.timestamp,
            expectedKwh: Number(expected.toFixed(2)),
            actualKwh: reading.kwh,
            severity: 'MEDIUM',
            description: 'Irregular consumption oscillation outside normal diurnal pattern.',
          });
        }
      }
    }

    const rawScore = anomalies.reduce((score, a) => {
      if (a.severity === 'CRITICAL') return score + 35;
      if (a.severity === 'HIGH') return score + 25;
      if (a.severity === 'MEDIUM') return score + 15;
      return score + 5;
    }, 0);

    const riskScore = Math.min(100, rawScore);
    const probability = Number((riskScore / 100).toFixed(2));

    let alert: ProviderAlert | null = null;
    const numericRiskScore = parseNumericScore(riskScore);
    if (numericRiskScore !== undefined && scoreExceedsThreshold(numericRiskScore, 70, true)) {
      alert = this.triggerProviderAlert(meterId, numericRiskScore, probability);
    }

    const report = this.generateInvestigationReport(
      meterId,
      riskScore,
      anomalies,
      Number(estimatedRevenueLossKwh.toFixed(2))
    );

    return {
      meterId,
      riskScore,
      probability,
      status: report.classification,
      anomalies,
      alert,
      investigationReport: report,
    };
  }

  /**
   * Alert utility provider when theft probability exceeds high-risk threshold
   */
  public triggerProviderAlert(meterId: string, riskScore: number | string, probability: number | string): ProviderAlert {
    const numericRiskScore = parseNumericScore(riskScore);
    const numericProbability = parseNumericScore(probability);
    if (numericRiskScore === undefined || numericProbability === undefined) {
      throw new Error(`Invalid numeric values for provider alert on meter ${meterId}`);
    }
    const alert: ProviderAlert = {
      alertId: `ALT-${meterId}-${Date.now()}`,
      meterId,
      riskScore: numericRiskScore,
      probability: numericProbability,
      triggeredAt: new Date().toISOString(),
      notifiedProvider: true,
      message: `High energy theft probability (${Math.round(numericProbability * 100)}%) detected on meter ${meterId}. Immediate inspection advised.`,
    };
    this.alerts.push(alert);
    return alert;
  }

  /**
   * Generate structured field investigation report for utility compliance teams
   */
  public generateInvestigationReport(
    meterId: string,
    riskScore: number | string,
    anomalies: TheftAnomaly[],
    estimatedRevenueLossKwh: number | string
  ): InvestigationReport {
    const numericRiskScore = parseNumericScore(riskScore);
    const numericLoss = parseNumericScore(estimatedRevenueLossKwh);
    const classification =
      numericRiskScore === undefined
        ? 'NORMAL'
        : numericRiskScore >= 70
        ? 'HIGH_THEFT_PROBABILITY'
        : numericRiskScore >= 35
        ? 'SUSPICIOUS'
        : 'NORMAL';

    const recommendedActions: string[] = [];
    if (classification === 'HIGH_THEFT_PROBABILITY') {
      recommendedActions.push('Dispatch field technician to inspect physical meter seals and CT clamps.');
      recommendedActions.push('Cross-check transformer feeder balance against neighboring smart meters.');
      recommendedActions.push('Enable high-frequency 1-minute telemetry polling.');
    } else if (classification === 'SUSPICIOUS') {
      recommendedActions.push('Monitor meter for 48 hours and verify solar inverter telemetry.');
    } else {
      recommendedActions.push('No immediate action required; consumption aligns with historical ML profile.');
    }

    return {
      reportId: `INV-${meterId}-${Date.now()}`,
      meterId,
      generatedAt: new Date().toISOString(),
      riskScore: numericRiskScore ?? 0,
      classification,
      estimatedRevenueLossKwh: numericLoss ?? 0,
      anomalies,
      recommendedActions,
    };
  }

  public getAlerts(): ProviderAlert[] {
    return this.alerts;
  }

  /**
   * Compare an externally sourced (e.g. Redis string) anomaly score against a
   * numeric threshold, parsing and validating both sides first.
   */
  public isScoreAboveThreshold(score: unknown, threshold: unknown, inclusive = false): boolean {
    return scoreExceedsThreshold(score, threshold, inclusive);
  }
}

export const theftDetectionService = new TheftDetectionService();
