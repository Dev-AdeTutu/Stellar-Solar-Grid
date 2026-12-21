import { API_VERSION, apiPath, apiUrl, isV2ListEnvelope } from "@/lib/apiVersion";

describe("apiVersion (#1384)", () => {
  it("defaults to v2", () => {
    expect(API_VERSION).toBe("v2");
  });

  it("inserts the version after /api", () => {
    expect(apiPath("/api/meters")).toBe("/api/v2/meters");
    expect(apiPath("meters/M-1")).toBe("/api/v2/meters/M-1");
    expect(apiPath("/api?x=1")).toBe("/api/v2?x=1");
    expect(apiPath("/api/meters", "v1")).toBe("/api/v1/meters");
  });

  it("leaves already-versioned paths alone", () => {
    expect(apiPath("/api/v1/meters")).toBe("/api/v1/meters");
  });

  it("builds full URLs", () => {
    expect(apiUrl("/api/health", "http://localhost:3001/")).toBe("http://localhost:3001/api/v2/health");
  });

  it("recognises the v2 list envelope", () => {
    expect(isV2ListEnvelope({ data: [], meta: { total: 0, cursor: null, has_more: false } })).toBe(true);
    expect(isV2ListEnvelope([])).toBe(false);
    expect(isV2ListEnvelope({ data: [] })).toBe(false);
  });
});
