/**
 * Integration tests for credit-tier change webhooks (#1387).
 *
 * The partner-side verification below is written independently of the
 * implementation (plain node:crypto over the raw body) so it checks the
 * algorithm the issue specifies, not the code's own helper.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";

process.env.WEBHOOKS_DB_PATH = ":memory:";
process.env.CREDIT_TIER_WEBHOOKS_DB_PATH = ":memory:";
process.env.CREDIT_WEBHOOK_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");

const lib = await import("../src/lib/creditTierWebhooks.js");
const { evaluateCreditTier, registerCreditTierWebhook, listCreditTierWebhooks, deleteCreditTierWebhook } = lib;

/** Partner-side check: recompute HMAC-SHA256 over the raw body and compare. */
function partnerVerifies(secret: string, rawBody: string, header: string): boolean {
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("secret storage", () => {
  it("round-trips a secret and refuses to decrypt with another key", () => {
    const key = crypto.randomBytes(32);
    const enc = lib.encryptSecret("s3cret", key);
    expect(enc).not.toContain("s3cret");
    expect(lib.decryptSecret(enc, key)).toBe("s3cret");
    expect(() => lib.decryptSecret(enc, crypto.randomBytes(32))).toThrow();
  });

  it("rejects a missing or malformed encryption key at registration time", () => {
    const saved = process.env.CREDIT_WEBHOOK_ENCRYPTION_KEY;
    process.env.CREDIT_WEBHOOK_ENCRYPTION_KEY = "too-short";
    try {
      expect(() => registerCreditTierWebhook("Partner", "https://p.example/hook")).toThrow(/32 bytes/);
    } finally {
      process.env.CREDIT_WEBHOOK_ENCRYPTION_KEY = saved;
    }
  });
});

describe("registration", () => {
  it("returns the secret once and never returns it from the list", () => {
    const created = registerCreditTierWebhook("Lender A", "https://lender-a.example/hook");
    expect(created.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(created.id).toBeGreaterThan(0);
    const listed = listCreditTierWebhooks().find((w) => w.id === created.id) as any;
    expect(listed).toBeDefined();
    expect(listed.secret).toBeUndefined();
    expect(listed.secret_encrypted).toBeUndefined();
  });

  it("deregisters by id", () => {
    const created = registerCreditTierWebhook("Lender B", "https://lender-b.example/hook");
    expect(deleteCreditTierWebhook(created.id)).toBe(true);
    expect(deleteCreditTierWebhook(created.id)).toBe(false);
  });
});

describe("tier transitions and delivery", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not notify on the first observation or when the tier is unchanged", async () => {
    const reg = registerCreditTierWebhook("Lender C", "https://lender-c.example/hook");
    const address = "GCHAINTIER_FIRST_" + reg.id;
    expect(evaluateCreditTier({ address, score: 720, tier: "Good" })).toBe(0);
    expect(evaluateCreditTier({ address, score: 730, tier: "Good" })).toBe(0);
    await flush();
    expect(fetchMock.mock.calls.filter(([url]) => url === "https://lender-c.example/hook")).toHaveLength(0);
    deleteCreditTierWebhook(reg.id);
  });

  it("notifies on a tier change with the documented body and a verifiable signature", async () => {
    const reg = registerCreditTierWebhook("Lender D", "https://lender-d.example/hook");
    const address = "GCHAINTIER_CHANGE_" + reg.id;
    evaluateCreditTier({ address, score: 640, tier: "Fair" });
    const queued = evaluateCreditTier({ address, score: 720, tier: "Good" });
    // One delivery per active registration (other tests may have left some).
    expect(queued).toBe(listCreditTierWebhooks().length);
    await flush();

    const call = fetchMock.mock.calls.find(([url]) => url === "https://lender-d.example/hook");
    expect(call).toBeDefined();
    const [, init] = call as [string, RequestInit];
    const body = init.body as string;
    const headers = init.headers as Record<string, string>;

    const parsed = JSON.parse(body);
    expect(Object.keys(parsed).sort()).toEqual(["changed_at", "new_tier", "old_tier", "score", "user_address"]);
    expect(parsed).toMatchObject({ user_address: address, old_tier: "Fair", new_tier: "Good", score: 720 });
    expect(Number.isNaN(Date.parse(parsed.changed_at))).toBe(false);

    const sig = headers["X-SolarGrid-Signature"];
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(headers["X-Signature-256"]).toBeUndefined();

    // The partner verifies with the secret it was given at registration.
    expect(partnerVerifies(reg.secret, body, sig)).toBe(true);
    expect(partnerVerifies(reg.secret, body + " ", sig)).toBe(false);
    expect(partnerVerifies("wrong-secret", body, sig)).toBe(false);

    deleteCreditTierWebhook(reg.id);
  });

  it("does not notify deregistered partners", async () => {
    const reg = registerCreditTierWebhook("Lender E", "https://lender-e.example/hook");
    deleteCreditTierWebhook(reg.id);
    const address = "GCHAINTIER_GONE_" + reg.id;
    evaluateCreditTier({ address, score: 300, tier: "Poor" });
    evaluateCreditTier({ address, score: 900, tier: "Excellent" });
    await flush();
    expect(fetchMock.mock.calls.filter(([url]) => url === "https://lender-e.example/hook")).toHaveLength(0);
  });
});
