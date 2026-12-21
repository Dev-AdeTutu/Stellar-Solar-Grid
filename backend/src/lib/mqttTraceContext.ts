/**
 * Trace context carried in MQTT payload envelopes (#1386).
 *
 * Meters may send two optional, non-breaking fields:
 *   traceparent   W3C trace context, e.g. 00-<32 hex>-<16 hex>-<2 hex>
 *   x_request_id  the request id from the frontend, copied into baggage
 *
 * Invalid or missing values are ignored, so a payload without them still
 * processes as before.
 */
import { context, propagation, type Context } from "@opentelemetry/api";

const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ZERO_TRACE_ID = /^00-0{32}-/;

export function envelopeTraceContext(raw: unknown, base: Context = context.active()): Context {
  if (!raw || typeof raw !== "object") return base;
  const envelope = raw as Record<string, unknown>;
  let ctx = base;

  const traceparent = envelope.traceparent;
  if (typeof traceparent === "string" && TRACEPARENT.test(traceparent) && !ZERO_TRACE_ID.test(traceparent)) {
    ctx = propagation.extract(ctx, { traceparent });
  }

  const requestId = envelope.x_request_id;
  if (typeof requestId === "string" && REQUEST_ID.test(requestId)) {
    const baggage = propagation.getBaggage(ctx) ?? propagation.createBaggage();
    ctx = propagation.setBaggage(ctx, baggage.setEntry("x_request_id", { value: requestId }));
  }
  return ctx;
}

/** Run fn with the envelope's trace context active, so spans it starts join the meter's trace. */
export function withEnvelopeTrace<T>(raw: unknown, fn: () => T): T {
  return context.with(envelopeTraceContext(raw), fn);
}
