import { Router } from "express";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { subscribeFleetEvents, type FleetEvent } from "../lib/fleetEvents.js";
import { sseActiveConnections } from "../lib/metrics.js";

/** #1385 — live fleet overview for the admin dashboard via Server-Sent Events. */
export const adminFleetStreamRouter = Router();

const MAX_SSE_CONNECTIONS = Math.max(1, Number(process.env.MAX_SSE_CONNECTIONS ?? 10) || 10);
const KEEPALIVE_MS = 25_000;
let activeConnections = 0;

export function getActiveFleetStreamConnections(): number {
  return activeConnections;
}

/** GET /api/admin/fleet/stream — text/event-stream of fleet events. */
adminFleetStreamRouter.get("/stream", requireAdminKey, (req, res) => {
  if (activeConnections >= MAX_SSE_CONNECTIONS) {
    res.setHeader("Retry-After", "30");
    return res.status(503).json({ error: "Too many fleet stream connections", max: MAX_SSE_CONNECTIONS });
  }

  activeConnections += 1;
  sseActiveConnections.set(activeConnections);

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  res.write("retry: 2000\n\n");

  let seq = 0;
  const send = (event: FleetEvent) => {
    seq += 1;
    res.write(`id: ${seq}\nevent: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const unsubscribe = subscribeFleetEvents(send);
  const keepalive = setInterval(() => res.write(": keepalive\n\n"), KEEPALIVE_MS);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    unsubscribe();
    activeConnections = Math.max(0, activeConnections - 1);
    sseActiveConnections.set(activeConnections);
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
});
