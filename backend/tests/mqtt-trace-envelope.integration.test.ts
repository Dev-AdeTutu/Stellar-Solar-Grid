import { describe, it, expect, beforeAll } from "vitest";
import { propagation, trace } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { envelopeTraceContext } from "../src/lib/mqttTraceContext.js";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const SPAN_ID = "00f067aa0ba902b7";
const TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`;

describe("MQTT envelope trace context (#1386)", () => {
  beforeAll(() => {
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  });

  it("joins the trace named by a valid traceparent", () => {
    const ctx = envelopeTraceContext({ units: 1, traceparent: TRACEPARENT });
    expect(trace.getSpanContext(ctx)?.traceId).toBe(TRACE_ID);
  });

  it("copies x_request_id into baggage", () => {
    const ctx = envelopeTraceContext({ x_request_id: "req-abc-123" });
    expect(propagation.getBaggage(ctx)?.getEntry("x_request_id")?.value).toBe("req-abc-123");
  });

  it("ignores a malformed traceparent and leaves the context unchanged", () => {
    const ctx = envelopeTraceContext({ traceparent: "00-xyz" });
    expect(trace.getSpanContext(ctx)).toBeUndefined();
  });

  it("ignores an all-zero trace id", () => {
    const ctx = envelopeTraceContext({ traceparent: `00-${"0".repeat(32)}-${SPAN_ID}-01` });
    expect(trace.getSpanContext(ctx)).toBeUndefined();
  });

  it("ignores an x_request_id with characters outside the allowed set", () => {
    const ctx = envelopeTraceContext({ x_request_id: "bad value with spaces" });
    expect(propagation.getBaggage(ctx)).toBeUndefined();
  });

  it("returns the base context for payloads without the fields", () => {
    const ctx = envelopeTraceContext({ units: 4, cost: 0.2 });
    expect(trace.getSpanContext(ctx)).toBeUndefined();
    expect(envelopeTraceContext(null)).toBeDefined();
  });
});
