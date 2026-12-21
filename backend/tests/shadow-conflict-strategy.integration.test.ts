/**
 * #1376: configurable shadow conflict resolution strategies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recorded: Array<{ meterId: string; eventType: string; payload?: Record<string, unknown> }> = [];
vi.mock("../src/lib/meterEvents.js", () => ({
  recordMeterEventSafely: (input: { meterId: string; eventType: string; payload?: Record<string, unknown> }) => {
    recorded.push(input);
  },
}));

const {
  _resetShadows,
  getConfiguredConflictStrategy,
  getShadow,
  mergeAdditive,
  updateDesired,
  updateReported,
} = await import("../src/lib/shadows.js");

const ORIGINAL = process.env.SHADOW_CONFLICT_STRATEGY;

describe("shadow conflict strategies (#1376)", () => {
  beforeEach(() => {
    _resetShadows();
    recorded.length = 0;
    delete process.env.SHADOW_CONFLICT_STRATEGY;
  });
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.SHADOW_CONFLICT_STRATEGY;
    else process.env.SHADOW_CONFLICT_STRATEGY = ORIGINAL;
  });

  it("defaults to last-write-wins and falls back on invalid values", () => {
    expect(getConfiguredConflictStrategy()).toBe("last-write-wins");
    process.env.SHADOW_CONFLICT_STRATEGY = "bogus";
    expect(getConfiguredConflictStrategy()).toBe("last-write-wins");
    process.env.SHADOW_CONFLICT_STRATEGY = "merge-additive";
    expect(getConfiguredConflictStrategy()).toBe("merge-additive");
  });

  describe("last-write-wins (default)", () => {
    it("reported wins when written after desired", () => {
      updateDesired("m1", { limit: 10 }, 1_000);
      const { conflicts, strategy } = updateReported("m1", { limit: 20 }, undefined, 2_000);
      expect(strategy).toBe("last-write-wins");
      expect(conflicts).toEqual([{ key: "limit", desired: 10, reported: 20, winner: "reported", value: 20 }]);
      expect(getShadow("m1").desired.limit).toBe(20);
    });

    it("desired wins a concurrent write with the same timestamp and the reported value is logged as discarded", () => {
      updateDesired("m1", { relay: "on" }, 5_000);
      const { conflicts } = updateReported("m1", { relay: "off" }, undefined, 5_000);
      expect(conflicts[0].winner).toBe("desired");
      expect(getShadow("m1").desired.relay).toBe("on");
      expect(recorded).toHaveLength(1);
      expect(recorded[0].eventType).toBe("shadow_conflict");
      expect(recorded[0].payload).toMatchObject({
        strategy: "last-write-wins",
        discarded: { relay: { side: "reported", value: "off" } },
      });
    });
  });

  describe("merge-additive", () => {
    beforeEach(() => {
      process.env.SHADOW_CONFLICT_STRATEGY = "merge-additive";
    });

    it("merges numbers by sum, booleans by OR and strings prefer reported", () => {
      expect(mergeAdditive(2, 3)).toBe(5);
      expect(mergeAdditive(false, true)).toBe(true);
      expect(mergeAdditive(true, false)).toBe(true);
      expect(mergeAdditive("a", "b")).toBe("b");
    });

    it("resolves concurrent writes on several keys at once", () => {
      updateDesired("m2", { credit: 5, alarm: true, mode: "eco" }, 1_000);
      const { conflicts } = updateReported("m2", { credit: 7, alarm: false, mode: "boost" }, undefined, 1_000);
      expect(conflicts.map((c) => [c.key, c.winner, c.value])).toEqual([
        ["credit", "merged", 12],
        ["alarm", "merged", true],
        ["mode", "merged", "boost"],
      ]);
      expect(getShadow("m2").desired).toEqual({ credit: 12, alarm: true, mode: "boost" });
      expect(recorded[0].payload).toMatchObject({
        strategy: "merge-additive",
        discarded: { credit: { side: "both", value: { desired: 5, reported: 7 } } },
      });
    });
  });

  describe("report-wins", () => {
    it("always adopts the reported value even when desired is newer", () => {
      process.env.SHADOW_CONFLICT_STRATEGY = "report-wins";
      updateDesired("m3", { limit: 99 }, 9_000);
      const { conflicts } = updateReported("m3", { limit: 1 }, undefined, 1_000);
      expect(conflicts[0]).toMatchObject({ winner: "reported", value: 1 });
      expect(getShadow("m3").desired.limit).toBe(1);
      expect(recorded[0].payload).toMatchObject({ discarded: { limit: { side: "desired", value: 99 } } });
    });
  });

  it("explicit per-request strategy overrides the env strategy", () => {
    process.env.SHADOW_CONFLICT_STRATEGY = "report-wins";
    updateDesired("m4", { limit: 5 }, 1_000);
    const { conflicts } = updateReported("m4", { limit: 6 }, "desired_wins", 2_000);
    expect(conflicts[0].winner).toBe("desired");
    expect(getShadow("m4").desired.limit).toBe(5);
  });

  it("logs nothing when reported matches desired", () => {
    updateDesired("m5", { limit: 5 }, 1_000);
    const { conflicts } = updateReported("m5", { limit: 5 }, undefined, 2_000);
    expect(conflicts).toEqual([]);
    expect(recorded).toEqual([]);
  });
});
