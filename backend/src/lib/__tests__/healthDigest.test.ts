import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeAllDatabases } from "../databaseLifecycle.js";
import * as mailer from "../mailer.js";
import * as allMeters from "../allMeters.js";
import * as usageEvents from "../usageEvents.js";
import * as stellar from "../stellar.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-health-digest-"));
process.env.HEALTH_DIGEST_DB_PATH = path.join(tempDir, "digest.sqlite");
process.env.PROVIDER_NOTIFICATION_EMAIL = "provider@example.com";
process.env.PROVIDER_TIMEZONE = "UTC";

vi.mock("../allMeters.js", () => ({ fetchAllMeters: vi.fn(async () => []) }));
vi.mock("../meterHealth.js", () => ({ getAllMeterHealth: vi.fn(() => ({ meters: [] })) }));
vi.mock("../tamperDetection.js", () => ({ getTamperEventsSince: vi.fn(() => []) }));
vi.mock("../usageEvents.js", () => ({ getSubmittedUsageTotalsSince: vi.fn(() => ({ totalUnits: 0 })) }));
vi.mock("../stellar.js", () => ({ stellarService: { query: vi.fn() } }));
vi.mock("../mailer.js", () => ({ sendEmail: vi.fn() }));
vi.mock("../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const digestPromise = import("../healthDigest.js");

describe("weekly health digest", () => {
  let digest: Awaited<typeof digestPromise>;

  beforeAll(async () => {
    digest = await digestPromise;
  });

  afterAll(() => {
    closeAllDatabases();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("runs at 06:00 on Monday in the configured provider timezone", () => {
    const due = digest.shouldSendWeeklyDigest(new Date("2026-01-05T05:00:00.000Z"), "Europe/Berlin");
    const tooEarly = digest.shouldSendWeeklyDigest(new Date("2026-01-05T04:59:00.000Z"), "Europe/Berlin");
    const sunday = digest.shouldSendWeeklyDigest(new Date("2026-01-04T05:00:00.000Z"), "Europe/Berlin");

    expect(due).toEqual({ due: true, localWeek: "2026-01-05" });
    expect(tooEarly.due).toBe(false);
    expect(sunday.due).toBe(false);
  });

  it("falls back to UTC for an invalid provider timezone", () => {
    expect(digest.shouldSendWeeklyDigest(new Date("2026-01-05T06:00:00.000Z"), "Not/A_Time_Zone"))
      .toEqual({ due: true, localWeek: "2026-01-05" });
  });

  it("averages weekly usage over active meters only", async () => {
    vi.mocked(allMeters.fetchAllMeters).mockResolvedValue([
      { id: "active-1", active: true },
      { id: "inactive-1", active: false },
    ] as any);
    vi.mocked(usageEvents.getSubmittedUsageTotalsSince).mockReturnValue({ totalUnits: 2_000, eventCount: 1 });
    vi.mocked(stellar.stellarService.query).mockRejectedValue(new Error("balance unavailable"));

    const report = await digest.buildHealthDigest(new Date("2026-01-05T06:00:00.000Z"));

    expect(usageEvents.getSubmittedUsageTotalsSince).toHaveBeenCalledWith(report.windowStart, ["active-1"]);
    expect(report.averageWeeklyKwhPerActiveMeter).toBe(2);
  });

  it("does not mark a log-provider preview as sent or attempt another send that week", async () => {
    vi.mocked(mailer.sendEmail).mockResolvedValue({ delivered: false, provider: "log" });
    const mondayAtSix = new Date("2026-01-05T06:00:00.000Z");

    expect(await digest.runWeeklyHealthDigest(mondayAtSix)).toBe(false);
    expect(await digest.runWeeklyHealthDigest(mondayAtSix)).toBe(false);
    expect(mailer.sendEmail).toHaveBeenCalledOnce();
  });

  it("does not retry a weekly send after an ambiguous provider failure", async () => {
    vi.mocked(mailer.sendEmail).mockClear();
    vi.mocked(mailer.sendEmail).mockRejectedValueOnce(new Error("provider timed out after accepting request"));
    const mondayAtSix = new Date("2026-01-12T06:00:00.000Z");

    expect(await digest.runWeeklyHealthDigest(mondayAtSix)).toBe(false);
    expect(await digest.runWeeklyHealthDigest(mondayAtSix)).toBe(false);
    expect(mailer.sendEmail).toHaveBeenCalledOnce();
  });

  it("renders branding, report metrics, and escapes untrusted HTML values", () => {
    const previousBrand = process.env.BRAND_NAME;
    const previousLogo = process.env.BRAND_LOGO_URL;
    process.env.BRAND_NAME = "Sun & <Grid>";
    process.env.BRAND_LOGO_URL = "https://example.com/logo.png";
    try {
      const rendered = digest.renderHealthDigestEmail({
        generatedAt: "2026-01-05T06:00:00.000Z",
        windowStart: "2025-12-29T06:00:00.000Z",
        activeMeters: 12,
        heartbeatWarnings: [{ meterId: "<meter>", status: "stale", lastHeartbeat: null }],
        tamperAlerts: [{ meterId: "meter-2", detectedAt: "2026-01-04T00:00:00.000Z", reason: "<script>alert(1)</script>" }],
        lowestBalanceMeters: [{ meterId: "meter-3", balanceStroops: "50" }],
        averageWeeklyKwhPerActiveMeter: 3.25,
      });

      expect(rendered.subject).toBe("Sun & <Grid> weekly meter health digest");
      expect(rendered.html).toContain("Sun &amp; &lt;Grid&gt;");
      expect(rendered.html).toContain("https://example.com/logo.png");
      expect(rendered.html).toContain("&lt;meter&gt;");
      expect(rendered.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(rendered.html).toContain("12</strong> active meters");
      expect(rendered.text).toContain("3.25 kWh per active meter");
    } finally {
      if (previousBrand === undefined) delete process.env.BRAND_NAME;
      else process.env.BRAND_NAME = previousBrand;
      if (previousLogo === undefined) delete process.env.BRAND_LOGO_URL;
      else process.env.BRAND_LOGO_URL = previousLogo;
    }
  });
});
