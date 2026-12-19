import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import * as StellarSdk from "@stellar/stellar-sdk";
import { fetchAllMeters } from "./allMeters.js";
import { getAllMeterHealth } from "./meterHealth.js";
import { getTamperEventsSince } from "./tamperDetection.js";
import { getSubmittedUsageTotalsSince } from "./usageEvents.js";
import { stellarService } from "./stellar.js";
import { sendEmail, type EmailResult } from "./mailer.js";
import { logger } from "./logger.js";
import { registerDatabase } from "./databaseLifecycle.js";

function safeTimeZone(value: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return "UTC";
  }
}

const configuredTimeZone = process.env.PROVIDER_TIMEZONE ?? "UTC";
const TIME_ZONE = safeTimeZone(configuredTimeZone);
if (TIME_ZONE !== configuredTimeZone) {
  logger.warn("Invalid PROVIDER_TIMEZONE; weekly health digest will use UTC", { configuredTimeZone });
}
const NOTIFICATION_EMAIL = process.env.PROVIDER_NOTIFICATION_EMAIL ?? "";
const DB_PATH = process.env.HEALTH_DIGEST_DB_PATH ?? path.resolve(process.cwd(), "data", "health-digest.sqlite");
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const digestDb = new Database(DB_PATH);
digestDb.pragma("journal_mode = WAL");
digestDb.exec(`CREATE TABLE IF NOT EXISTS weekly_health_digests (
  local_week TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  sent_at TEXT,
  error TEXT
)`);
registerDatabase("weekly-health-digest", () => digestDb.close());

export type HealthDigest = {
  generatedAt: string;
  windowStart: string;
  activeMeters: number;
  heartbeatWarnings: { meterId: string; status: string; lastHeartbeat: string | null }[];
  tamperAlerts: { meterId: string; detectedAt: string; reason: string | null }[];
  lowestBalanceMeters: { meterId: string; balanceStroops: string }[];
  averageWeeklyKwhPerActiveMeter: number;
};

function validEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);
}

export async function buildHealthDigest(now = new Date()): Promise<HealthDigest> {
  const windowStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const meters = await fetchAllMeters(stellarService);
  const active = meters.filter((meter) => Boolean(meter.active));
  const health = getAllMeterHealth(now.getTime()).meters as { meterId: string; status: string; lastHeartbeat: string }[];
  const healthById = new Map(health.map((entry) => [entry.meterId, entry]));
  const heartbeatWarnings = active.flatMap((meter) => {
    const id = String(meter.id ?? meter.meter_id);
    const item = healthById.get(id);
    return !item || item.status !== "green"
      ? [{ meterId: id, status: item?.status ?? "missing", lastHeartbeat: item?.lastHeartbeat ?? null }]
      : [];
  });
  const tamperAlerts = getTamperEventsSince(windowStart).map((event) => ({ meterId: event.meter_id, detectedAt: event.detected_at, reason: event.reason }));
  const balances: { meterId: string; balanceStroops: string }[] = [];
  for (let offset = 0; offset < meters.length; offset += 10) {
    const batch = meters.slice(offset, offset + 10);
    const results = await Promise.all(batch.map(async (meter) => {
      const meterId = String(meter.id ?? meter.meter_id);
      try {
        const value = await stellarService.query("get_meter_balance", [StellarSdk.nativeToScVal(meterId, { type: "symbol" })]);
        return { meterId, balanceStroops: String(StellarSdk.scValToNative(value)) };
      } catch (error) {
        logger.warn("Health digest could not read meter balance", { meterId, error });
        return null;
      }
    }));
    for (const result of results) if (result) balances.push(result);
  }
  balances.sort((left, right) => {
    try {
      const a = BigInt(left.balanceStroops); const b = BigInt(right.balanceStroops);
      return a < b ? -1 : a > b ? 1 : left.meterId.localeCompare(right.meterId);
    } catch { return left.meterId.localeCompare(right.meterId); }
  });
  const activeMeterIds = active.map((meter) => String(meter.id ?? meter.meter_id));
  const usage = getSubmittedUsageTotalsSince(windowStart, activeMeterIds);
  return {
    generatedAt: now.toISOString(),
    windowStart,
    activeMeters: active.length,
    heartbeatWarnings,
    tamperAlerts,
    lowestBalanceMeters: balances.slice(0, 5),
    // Meter usage readings are stored as milli-kWh; report weekly kWh per active meter.
    averageWeeklyKwhPerActiveMeter: active.length ? usage.totalUnits / 1000 / active.length : 0,
  };
}

export function renderHealthDigestEmail(report: HealthDigest): { subject: string; text: string; html: string } {
  const brand = process.env.BRAND_NAME ?? "SolarGrid";
  const rawLogo = process.env.BRAND_LOGO_URL ?? "";
  let logo = "";
  try { if (new URL(rawLogo).protocol === "https:") logo = rawLogo; } catch { /* omit invalid logo URLs */ }
  const heartbeatRows = report.heartbeatWarnings.length
    ? report.heartbeatWarnings.map((item) => `<tr><td>${escapeHtml(item.meterId)}</td><td>${escapeHtml(item.status)}</td><td>${escapeHtml(item.lastHeartbeat ?? "No heartbeat recorded")}</td></tr>`).join("")
    : "<tr><td colspan=\"3\">No heartbeat warnings</td></tr>";
  const tamperRows = report.tamperAlerts.length
    ? report.tamperAlerts.map((item) => `<tr><td>${escapeHtml(item.meterId)}</td><td>${escapeHtml(item.detectedAt)}</td><td>${escapeHtml(item.reason ?? "Unspecified")}</td></tr>`).join("")
    : "<tr><td colspan=\"3\">No tamper alerts</td></tr>";
  const balanceRows = report.lowestBalanceMeters.length
    ? report.lowestBalanceMeters.map((item) => `<li>${escapeHtml(item.meterId)} — ${escapeHtml(item.balanceStroops)} stroops</li>`).join("")
    : "<li>No meter balances available</li>";
  const logoHtml = logo ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(brand)}" style="max-height:48px;max-width:220px">` : "";
  const text = `${brand} weekly meter health digest\nActive meters: ${report.activeMeters}\nHeartbeat warnings: ${report.heartbeatWarnings.length}\nTamper alerts (7 days): ${report.tamperAlerts.length}\nAverage weekly usage: ${report.averageWeeklyKwhPerActiveMeter.toFixed(2)} kWh per active meter\nLowest balances: ${report.lowestBalanceMeters.map((meter) => `${meter.meterId}: ${meter.balanceStroops} stroops`).join(", ") || "unavailable"}`;
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937"><main style="max-width:720px;margin:24px auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px">${logoHtml}<h1>${escapeHtml(brand)} weekly meter health digest</h1><p>Reporting window started ${escapeHtml(report.windowStart)}.</p><h2>Fleet overview</h2><p><strong>${report.activeMeters}</strong> active meters · <strong>${report.heartbeatWarnings.length}</strong> heartbeat warnings · <strong>${report.tamperAlerts.length}</strong> tamper alerts in the past 7 days</p><p>Average weekly consumption: <strong>${report.averageWeeklyKwhPerActiveMeter.toFixed(2)} kWh</strong> per active meter</p><h2>Heartbeat warnings</h2><table><thead><tr><th>Meter</th><th>Status</th><th>Last heartbeat</th></tr></thead><tbody>${heartbeatRows}</tbody></table><h2>Tamper alerts</h2><table><thead><tr><th>Meter</th><th>Detected</th><th>Reason</th></tr></thead><tbody>${tamperRows}</tbody></table><h2>Five lowest balances</h2><ol>${balanceRows}</ol><p style="color:#6b7280;font-size:12px">Generated ${escapeHtml(report.generatedAt)}. Usage is reported in kWh.</p></main></body></html>`;
  return { subject: `${brand} weekly meter health digest`, text, html };
}

export async function sendHealthDigest(to: string, report?: HealthDigest): Promise<{ report: HealthDigest; email: EmailResult }> {
  if (!validEmail(to)) throw new Error("A valid recipient email address is required");
  const digest = report ?? await buildHealthDigest();
  const message = renderHealthDigestEmail(digest);
  const email = await sendEmail({ to, ...message });
  return { report: digest, email };
}

function localClock(now: Date, timeZone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: safeTimeZone(timeZone), weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day), hour: Number(values.hour), minute: Number(values.minute), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(values.weekday) };
}

export function shouldSendWeeklyDigest(now: Date, timeZone = TIME_ZONE): { due: boolean; localWeek: string } {
  const clock = localClock(now, timeZone);
  const localWeek = `${clock.year}-${String(clock.month).padStart(2, "0")}-${String(clock.day).padStart(2, "0")}`;
  return { due: clock.weekday === 1 && clock.hour === 6, localWeek };
}

function claimDigest(localWeek: string): boolean {
  const claim = digestDb.transaction(() => {
    const existing = digestDb.prepare("SELECT status FROM weekly_health_digests WHERE local_week = ?").get(localWeek) as { status: string } | undefined;
    // A timeout or process crash after a provider accepted the email is
    // ambiguous; never retry the same local week and risk duplicate delivery.
    if (existing) return false;
    digestDb.prepare(`INSERT INTO weekly_health_digests (local_week, status, claimed_at, sent_at, error) VALUES (?, 'sending', ?, NULL, NULL) ON CONFLICT(local_week) DO UPDATE SET status='sending', claimed_at=excluded.claimed_at, error=NULL`).run(localWeek, new Date().toISOString());
    return true;
  });
  return claim();
}

export async function runWeeklyHealthDigest(now = new Date()): Promise<boolean> {
  if (!validEmail(NOTIFICATION_EMAIL)) return false;
  const schedule = shouldSendWeeklyDigest(now);
  if (!schedule.due || !claimDigest(schedule.localWeek)) return false;
  try {
    const result = await sendHealthDigest(NOTIFICATION_EMAIL);
    if (!result.email.delivered) {
      const reason = `Email provider ${result.email.provider} did not deliver the message`;
      digestDb.prepare("UPDATE weekly_health_digests SET status='not_delivered', error=? WHERE local_week=?").run(reason, schedule.localWeek);
      logger.warn("Weekly provider health digest was not delivered", { localWeek: schedule.localWeek, provider: result.email.provider });
      return false;
    }
    digestDb.prepare("UPDATE weekly_health_digests SET status='sent', sent_at=?, error=NULL WHERE local_week=?").run(new Date().toISOString(), schedule.localWeek);
    logger.info("Weekly provider health digest sent", { localWeek: schedule.localWeek, recipient: NOTIFICATION_EMAIL });
    return true;
  } catch (error) {
    digestDb.prepare("UPDATE weekly_health_digests SET status='failed', error=? WHERE local_week=?").run(error instanceof Error ? error.message : String(error), schedule.localWeek);
    logger.error("Weekly provider health digest failed", { localWeek: schedule.localWeek, error });
    return false;
  }
}

let digestTimer: ReturnType<typeof setInterval> | null = null;
export function startWeeklyHealthDigestScheduler(): void {
  if (digestTimer) return;
  if (!validEmail(NOTIFICATION_EMAIL)) {
    logger.info("Weekly health digest scheduler disabled: PROVIDER_NOTIFICATION_EMAIL is not configured");
    return;
  }
  digestTimer = setInterval(() => { void runWeeklyHealthDigest(); }, 60_000);
  digestTimer.unref?.();
  void runWeeklyHealthDigest();
}

export function stopWeeklyHealthDigestScheduler(): void {
  if (digestTimer) clearInterval(digestTimer);
  digestTimer = null;
}
