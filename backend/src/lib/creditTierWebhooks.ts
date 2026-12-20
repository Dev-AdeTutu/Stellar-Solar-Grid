/**
 * Credit-tier change webhooks for microfinance partners (#1387).
 *
 * When a user's computed credit tier changes, every active partner webhook is
 * notified with a body of
 *   { user_address, old_tier, new_tier, score, changed_at }
 * signed with HMAC-SHA256 over the exact body bytes. The signature is sent as
 * `X-SolarGrid-Signature: sha256=<hex>`.
 *
 * Secrets: HMAC needs the raw secret on the sending side, so a secret cannot
 * be stored as a one-way hash. Secrets are encrypted at rest with AES-256-GCM
 * using CREDIT_WEBHOOK_ENCRYPTION_KEY (32 bytes, hex or base64). The plaintext
 * is shown once, at registration.
 *
 * Delivery goes through fireWebhook (the shared retry queue).
 *
 * Trigger: the tier is evaluated whenever a credit score is computed (see
 * GET /api/users/:address/credit-score). There is no periodic scorer in this
 * codebase, so a change is delivered on the next computation after it happens.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { fireWebhook } from "./webhookRegistry.js";
import { logger } from "./logger.js";
import { registerDatabase } from "./databaseLifecycle.js";

export const CREDIT_TIER_SIGNATURE_HEADER = "X-SolarGrid-Signature";

const DB_PATH =
  process.env.CREDIT_TIER_WEBHOOKS_DB_PATH ??
  path.resolve(process.cwd(), "data", "credit-tier-webhooks.sqlite");

export interface CreditTierWebhook {
  id: number;
  partner_name: string;
  url: string;
  active: number;
  created_at: string;
}

export interface CreditTierChangePayload {
  user_address: string;
  old_tier: string;
  new_tier: string;
  score: number;
  changed_at: string;
}

let db: Database.Database | undefined;

function initDatabase(): Database.Database {
  if (db) return db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const database = new Database(DB_PATH);
  database.pragma("journal_mode = WAL");
  database.exec(`
    CREATE TABLE IF NOT EXISTS credit_tier_webhooks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_name TEXT NOT NULL,
      url TEXT NOT NULL,
      secret_encrypted TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS credit_tier_state (
      address TEXT PRIMARY KEY,
      tier TEXT NOT NULL,
      score INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  registerDatabase("credit-tier-webhooks", () => {
    if (database.open) database.close();
  });
  db = database;
  return database;
}

export function closeCreditTierWebhookStore(): void {
  if (db?.open) db.close();
  db = undefined;
}

// ── Secret encryption ────────────────────────────────────────────────────────

function encryptionKey(): Buffer {
  const raw = process.env.CREDIT_WEBHOOK_ENCRYPTION_KEY ?? "";
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("CREDIT_WEBHOOK_ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64)");
  }
  return key;
}

export function encryptSecret(secret: string, key: Buffer = encryptionKey()): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ct].map((b) => b.toString("base64")).join(".");
}

export function decryptSecret(encoded: string, key: Buffer = encryptionKey()): string {
  const [ivB64, tagB64, ctB64] = encoded.split(".");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
}

// ── Signing ──────────────────────────────────────────────────────────────────

/** `sha256=<hex>` HMAC over the exact body string. */
export function signCreditTierPayload(secret: string, body: string): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
}

// ── Registration ─────────────────────────────────────────────────────────────

export function registerCreditTierWebhook(partnerName: string, url: string): CreditTierWebhook & { secret: string } {
  const database = initDatabase();
  const secret = crypto.randomBytes(32).toString("hex");
  const createdAt = new Date().toISOString();
  const info = database
    .prepare("INSERT INTO credit_tier_webhooks (partner_name, url, secret_encrypted, active, created_at) VALUES (?, ?, ?, 1, ?)")
    .run(partnerName, url, encryptSecret(secret), createdAt);
  return { id: Number(info.lastInsertRowid), partner_name: partnerName, url, active: 1, created_at: createdAt, secret };
}

export function listCreditTierWebhooks(): CreditTierWebhook[] {
  return initDatabase()
    .prepare("SELECT id, partner_name, url, active, created_at FROM credit_tier_webhooks ORDER BY id")
    .all() as CreditTierWebhook[];
}

export function deleteCreditTierWebhook(id: number): boolean {
  return initDatabase().prepare("DELETE FROM credit_tier_webhooks WHERE id = ?").run(id).changes > 0;
}

// ── Tier transitions ─────────────────────────────────────────────────────────

/**
 * Record the latest computed tier for an address and notify partners if it
 * changed. The first observation sets the baseline and sends nothing.
 * Returns the number of deliveries queued.
 */
export function evaluateCreditTier(
  input: { address: string; score: number; tier: string },
  now: Date = new Date(),
): number {
  const database = initDatabase();
  const previous = database
    .prepare("SELECT tier FROM credit_tier_state WHERE address = ?")
    .get(input.address) as { tier: string } | undefined;

  database
    .prepare(
      `INSERT INTO credit_tier_state (address, tier, score, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET tier = excluded.tier, score = excluded.score, updated_at = excluded.updated_at`,
    )
    .run(input.address, input.tier, input.score, now.toISOString());

  if (!previous || previous.tier === input.tier) return 0;

  const payload: CreditTierChangePayload = {
    user_address: input.address,
    old_tier: previous.tier,
    new_tier: input.tier,
    score: input.score,
    changed_at: now.toISOString(),
  };
  return notifyPartners(payload);
}

function notifyPartners(payload: CreditTierChangePayload): number {
  const hooks = initDatabase()
    .prepare("SELECT id, url, secret_encrypted FROM credit_tier_webhooks WHERE active = 1")
    .all() as Array<{ id: number; url: string; secret_encrypted: string }>;

  // Serialise once so every partner receives and verifies the same bytes.
  const body = JSON.stringify(payload);
  for (const hook of hooks) {
    let secret: string;
    try {
      secret = decryptSecret(hook.secret_encrypted);
    } catch (err: any) {
      logger.error("Credit-tier webhook secret could not be decrypted; skipping", { id: hook.id, error: err.message });
      continue;
    }
    fireWebhook(hook.url, body, undefined, {
      headers: { [CREDIT_TIER_SIGNATURE_HEADER]: signCreditTierPayload(secret, body) },
      skipDefaultSignature: true,
    }).catch((err: any) => {
      logger.error("Credit-tier webhook delivery error", { id: hook.id, error: err?.message });
    });
  }
  return hooks.length;
}
