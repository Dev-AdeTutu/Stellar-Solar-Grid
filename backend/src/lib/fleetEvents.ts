/**
 * #1385 — In-process fleet event bus feeding the admin SSE stream
 * (`GET /api/admin/fleet/stream`). Emission is synchronous so subscribers
 * receive events well within the 500 ms budget of the triggering action.
 */
import { EventEmitter } from "node:events";

export const FLEET_EVENT_TYPES = [
  "meter_registered",
  "payment_confirmed",
  "meter_deactivated",
  "tamper_alert",
  "heartbeat_failure",
  "consumption_anomaly",
] as const;

export type FleetEventType = (typeof FLEET_EVENT_TYPES)[number];

export interface FleetEvent {
  event_type: FleetEventType;
  meter_id: string;
  timestamp: string;
  summary: string;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(100);

export function publishFleetEvent(
  eventType: FleetEventType,
  meterId: string,
  summary: string,
  timestamp: string = new Date().toISOString(),
): FleetEvent {
  const event: FleetEvent = { event_type: eventType, meter_id: meterId, timestamp, summary };
  try {
    emitter.emit("fleet", event);
  } catch {
    /* a faulty subscriber must never break the triggering action */
  }
  return event;
}

export function subscribeFleetEvents(listener: (event: FleetEvent) => void): () => void {
  emitter.on("fleet", listener);
  return () => emitter.off("fleet", listener);
}
