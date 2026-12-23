import { describe, it, expect, beforeAll, vi } from "vitest";
import { context, propagation, ROOT_CONTEXT } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

// quantumCrypto.ts is imported by stellar.ts but is not in the repository yet
// (#1386 follow-up). Stub the four functions this test never calls.
vi.mock("../src/lib/quantumCrypto.js", () => ({
  generateMlDsaKeypair: vi.fn(),
  mlDsaSign: vi.fn(),
  mlDsaVerify: vi.fn(),
}));

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const SPAN_ID = "00f067aa0ba902b7";

describe("Stellar RPC spans carry the originating trace id (#1386)", () => {
  const exporter = new InMemorySpanExporter();
  let StellarService: typeof import("../src/lib/stellar.js").StellarService;

  beforeAll(async () => {
    // register() also installs the async context manager, so the parent span is
    // visible inside the async call.
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    provider.register();
    ({ StellarService } = await import("../src/lib/stellar.js"));
  });

  it("sets trace.origin_id on an invoke span to the trace it joined", async () => {
    exporter.reset();
    // Build the parent the same way the HTTP middleware does: extract a traceparent header.
    const ctx = propagation.extract(ROOT_CONTEXT, { traceparent: `00-${TRACE_ID}-${SPAN_ID}-01` });

    // The span is opened and tagged before any network call. The call itself is
    // expected to fail here because the test passes no service configuration.
    await context.with(ctx, () =>
      StellarService.prototype.invokeWithResult.call({}, "record_usage", [], 1, 0).catch(() => undefined),
    );

    const span = exporter.getFinishedSpans().find((s) => s.name === "stellar.invoke record_usage");
    expect(span).toBeDefined();
    expect(span!.spanContext().traceId).toBe(TRACE_ID);
    expect(span!.attributes["trace.origin_id"]).toBe(TRACE_ID);
  });
});
