import { describe, it, expect } from "vitest";
import {
  acceptsClassicalSignature,
  computeQuantumMigrationStatus,
  isMeterMigrated,
} from "../src/lib/quantumMigration.js";

describe("quantum migration (#1327)", () => {
  it("accepts classical signatures during transition, rejects after deadline", () => {
    expect(acceptsClassicalSignature(500, 1000)).toBe(true);
    expect(acceptsClassicalSignature(1000, 1000)).toBe(true);
    expect(acceptsClassicalSignature(1001, 1000)).toBe(false);
    expect(acceptsClassicalSignature(999999, 0)).toBe(true);
  });

  it("detects migrated meters from registry fields", () => {
    expect(isMeterMigrated({ pqc_migrated: true })).toBe(true);
    expect(isMeterMigrated({ pqc_public_key: "abc" })).toBe(true);
    expect(isMeterMigrated({})).toBe(false);
    expect(isMeterMigrated({ pqc_migrated: false, pqc_public_key: "abc" })).toBe(false);
  });

  it("computes percentage migrated for admin status", () => {
    const status = computeQuantumMigrationStatus(
      [
        { meter_id: "M1", pqc_migrated: true },
        { meter_id: "M2", pqc_public_key: "k" },
        { meter_id: "M3" },
        { meter_id: "M4" },
      ],
      2000,
      1500,
    );
    expect(status).toMatchObject({
      migration_deadline: 2000,
      current_ledger: 1500,
      transition_active: true,
      total_meters: 4,
      migrated_meters: 2,
      pending_meters: 2,
      percentage_migrated: 50,
    });
  });

  it("reports transition closed after deadline and handles empty registry", () => {
    expect(computeQuantumMigrationStatus([], 100, 101)).toMatchObject({
      transition_active: false,
      total_meters: 0,
      percentage_migrated: 0,
    });
  });
});
