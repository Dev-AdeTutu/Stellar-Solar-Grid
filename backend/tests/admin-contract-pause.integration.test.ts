import { describe, it, expect, beforeEach, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  createAdminContractPauseRouter,
  getContractPaused,
  resetContractPauseCache,
} from "../src/routes/adminContractPause.js";

function makeClient() {
  let paused = false;
  return {
    invoke: vi.fn(async (method: string) => {
      if (method === "pause") {
        if (paused) throw new Error("HostError: Error(Contract, #22)");
        paused = true;
      } else {
        if (!paused) throw new Error("HostError: Error(Contract, #23)");
        paused = false;
      }
      return `tx-${method}`;
    }),
    query: vi.fn(async () => StellarSdk.nativeToScVal(paused)),
  };
}

async function post(app: express.Express, path: string, key?: string) {
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: key ? { "x-admin-key": key } : {},
    });
    return { status: res.status, body: (await res.json()) as any };
  } finally {
    server.close();
  }
}

describe("admin contract pause endpoints (#1381)", () => {
  const KEY = "test-admin-key";
  let client: ReturnType<typeof makeClient>;
  let app: express.Express;

  beforeEach(() => {
    process.env.ADMIN_API_KEY = KEY;
    resetContractPauseCache();
    client = makeClient();
    app = express();
    app.use(express.json());
    app.use("/api/admin", createAdminContractPauseRouter(client));
  });

  it("rejects callers without the admin key", async () => {
    const res = await post(app, "/api/admin/contract/pause");
    expect(res.status).toBe(401);
    expect(client.invoke).not.toHaveBeenCalled();
  });

  it("runs the full pause/unpause lifecycle", async () => {
    const paused = await post(app, "/api/admin/contract/pause", KEY);
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ contractPaused: true, txHash: "tx-pause" });
    expect(paused.body.timestamp).toBeTruthy();
    expect(await getContractPaused(client)).toBe(true);

    const again = await post(app, "/api/admin/contract/pause", KEY);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("ALREADY_PAUSED");

    const resumed = await post(app, "/api/admin/contract/unpause", KEY);
    expect(resumed.status).toBe(200);
    expect(resumed.body.contractPaused).toBe(false);

    const notPaused = await post(app, "/api/admin/contract/unpause", KEY);
    expect(notPaused.status).toBe(409);
    expect(notPaused.body.code).toBe("NOT_PAUSED");
  });

  it("reads contractPaused from is_paused and returns null when unreachable", async () => {
    expect(await getContractPaused(client)).toBe(false);
    resetContractPauseCache();
    client.query.mockRejectedValueOnce(new Error("rpc down"));
    expect(await getContractPaused(client)).toBeNull();
  });
});
