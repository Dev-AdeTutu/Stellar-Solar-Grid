/**
 * #1389 — auto-compound math, preference persistence and the epoch keeper.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staking-"));
process.env.STAKING_DB_PATH = path.join(dir, "staking.sqlite");

const ac = await import("../src/lib/stakingAutoCompound.js");
const ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

afterAll(() => {
  ac.closeStakingStore();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("compound vs simple interest over 3 epochs", () => {
  it("adds rewards to staked amount for auto-compound and to claimable otherwise", () => {
    // 10% per epoch on 1000 units.
    const compound = ac.projectBalance(1000n, 1000n, 3, true);
    const simple = ac.projectBalance(1000n, 1000n, 3, false);
    expect(compound).toEqual({ stakedAmount: 1331n, claimable: 0n }); // 1000 → 1100 → 1210 → 1331
    expect(simple).toEqual({ stakedAmount: 1000n, claimable: 300n });
    expect(compound.stakedAmount + compound.claimable).toBeGreaterThan(simple.stakedAmount + simple.claimable);
  });

  it("projects a higher APY when compounding", () => {
    const p = ac.projectApy(10, 24 * 60 * 60 * 1000);
    expect(p.simple).toBe(10);
    expect(p.compound).toBeCloseTo(10.5156, 3);
  });
});

describe("auto-compound preference", () => {
  it("persists per position and only changes the preference", () => {
    const pos = ac.getOrCreatePosition(ADDRESS);
    expect(pos.auto_compound).toBe(false);
    expect(ac.setAutoCompound(ADDRESS, pos.id, true)?.auto_compound).toBe(true);
    expect(ac.getOrCreatePosition(ADDRESS).auto_compound).toBe(true);
    expect(ac.setAutoCompound("GOTHER", pos.id, false)).toBeUndefined();
  });

  it("keeper compounds opted-in positions and emits stake:compounded", async () => {
    let staked = 1000n;
    const contract = {
      invoke: vi.fn(async () => {
        staked += 50n;
        return "hash";
      }),
    };
    const events: unknown[] = [];
    ac.stakingEvents.on("stake:compounded", (e) => events.push(e));
    const emitted = await ac.runCompoundEpoch(contract, async () => ({ staked: staked.toString() }));
    expect(contract.invoke).toHaveBeenCalledWith("compound_staking_rewards", expect.any(Array));
    expect(emitted).toHaveLength(1);
    expect(events[0]).toMatchObject({ address: ADDRESS, additional_amount: "50", total_staked: "1050" });
  });
});
