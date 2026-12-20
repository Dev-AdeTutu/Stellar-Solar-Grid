import { logger } from "./logger";

/**
 * Federated averaging with optional differential privacy (Gaussian mechanism).
 *
 * When DP_ENABLED=true each client update is clipped to L2 norm CLIP_NORM and
 * Gaussian noise N(0, sigma^2) is added before aggregation, where
 *   sigma = CLIP_NORM * DP_NOISE_MULTIPLIER / batch_size
 * (batch_size = number of client updates in the round). The privacy budget is
 * tracked with a Rényi-DP (moments accountant) bound for the Gaussian mechanism
 * and logged per aggregation round.
 */

export interface DpConfig {
  enabled: boolean;
  clipNorm: number;
  noiseMultiplier: number;
  delta: number;
}

export function loadDpConfig(env: NodeJS.ProcessEnv = process.env): DpConfig {
  return {
    enabled: env.DP_ENABLED === "true",
    clipNorm: Number(env.CLIP_NORM ?? 1.0),
    noiseMultiplier: Number(env.DP_NOISE_MULTIPLIER ?? 1.1),
    delta: Number(env.DP_DELTA ?? 1e-5),
  };
}

/** Standard normal sample via Box–Muller. */
export function gaussian(rand: () => number = Math.random): number {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

export function clip(update: number[], clipNorm: number): number[] {
  const norm = Math.sqrt(update.reduce((s, x) => s + x * x, 0));
  const scale = norm > clipNorm ? clipNorm / norm : 1;
  return update.map((x) => x * scale);
}

export function noiseSigma(cfg: DpConfig, batchSize: number): number {
  return (cfg.clipNorm * cfg.noiseMultiplier) / Math.max(batchSize, 1);
}

export function addNoise(update: number[], sigma: number, rand?: () => number): number[] {
  return update.map((x) => x + sigma * gaussian(rand));
}

/**
 * RDP accountant for the (non-subsampled) Gaussian mechanism:
 * RDP(α) = rounds * α / (2 z²); ε = min_α RDP(α) + ln(1/δ) / (α - 1).
 */
export function computeEpsilon(rounds: number, noiseMultiplier: number, delta: number): number {
  if (rounds === 0) return 0;
  if (noiseMultiplier <= 0) return Infinity;
  let best = Infinity;
  for (let alpha = 1.25; alpha <= 256; alpha += alpha < 10 ? 0.25 : 1) {
    const eps = (rounds * alpha) / (2 * noiseMultiplier ** 2) + Math.log(1 / delta) / (alpha - 1);
    if (eps < best) best = eps;
  }
  return best;
}

export class FederatedAggregator {
  private rounds = 0;

  constructor(private readonly cfg: DpConfig = loadDpConfig()) {}

  /** Aggregates client updates (FedAvg). Behaviour is unchanged when DP is disabled. */
  aggregate(updates: number[][]): number[] {
    if (updates.length === 0) return [];
    const dim = updates[0].length;
    let prepared = updates;

    if (this.cfg.enabled) {
      const sigma = noiseSigma(this.cfg, updates.length);
      prepared = updates.map((u) => addNoise(clip(u, this.cfg.clipNorm), sigma));
      this.rounds += 1;
      logger.info("federated DP aggregation round", {
        round: this.rounds,
        clients: updates.length,
        sigma,
        epsilon: computeEpsilon(this.rounds, this.cfg.noiseMultiplier, this.cfg.delta),
        delta: this.cfg.delta,
      });
    }

    const out = new Array<number>(dim).fill(0);
    for (const u of prepared) for (let i = 0; i < dim; i++) out[i] += u[i] / prepared.length;
    return out;
  }

  get privacyBudget() {
    return {
      rounds: this.rounds,
      epsilon: computeEpsilon(this.rounds, this.cfg.noiseMultiplier, this.cfg.delta),
      delta: this.cfg.delta,
    };
  }
}
