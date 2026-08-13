import { afterEach, describe, expect, it, vi } from "vitest";
import { getBridgeStatus, parseBridgeStatus } from "./service-status";

const validStatus = {
  online: true,
  lastHeartbeat: "2026-07-27T02:00:00.000Z",
  models: ["gpt-image-2"],
  mode: "single_protection",
  maxWorkers: 2,
  activeWorkers: 1,
  degradedUntil: "2026-07-27T02:05:00.000Z",
  degradeReason: "rate_limit",
  authBlocked: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("getBridgeStatus", () => {
  it("reads the authenticated bridge status with the caller signal", async () => {
    const signal = new AbortController().signal;
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(validStatus), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getBridgeStatus(signal)).resolves.toEqual(validStatus);
    expect(fetchMock).toHaveBeenCalledWith("/api/bridge/status", {
      credentials: "include",
      signal,
    });
  });
  it("rejects non-successful bridge responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unauthorized", { status: 401 })));

    await expect(getBridgeStatus()).rejects.toThrow("401");
  });

  it("rejects malformed bridge responses instead of inventing an online state", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      online: "yes",
      lastHeartbeat: 123,
      models: "gpt-image-2",
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    await expect(getBridgeStatus()).rejects.toThrow("桥接状态响应无效");
  });
});
describe("parseBridgeStatus", () => {
  it("accepts the complete adaptive bridge status", () => {
    expect(parseBridgeStatus(validStatus)).toEqual(validStatus);
  });

  it.each([
    ["triple", 3],
    ["dual_protection", 2],
  ] as const)("accepts %s with three configured workers and %i active workers", (mode, activeWorkers) => {
    const status = { ...validStatus, mode, maxWorkers: 3, activeWorkers };
    expect(parseBridgeStatus(status)).toEqual(status);
  });

  it.each([
    null,
    [],
    { ...validStatus, mode: "turbo" },
    { ...validStatus, maxWorkers: 0 },
    { ...validStatus, maxWorkers: 4 },
    { ...validStatus, maxWorkers: 3, activeWorkers: 4 },
    { ...validStatus, maxWorkers: 1, activeWorkers: 2 },
    { ...validStatus, activeWorkers: 0.5 },
    { ...validStatus, activeWorkers: true },
    { ...validStatus, authBlocked: "false" },
    { ...validStatus, degradeReason: "x".repeat(257) },
    { ...validStatus, models: ["gpt-image-2", 42] },
    { status: validStatus },
  ])("rejects malformed runtime status %#", (value) => {
    expect(() => parseBridgeStatus(value)).toThrow("桥接状态响应无效");
  });
});
