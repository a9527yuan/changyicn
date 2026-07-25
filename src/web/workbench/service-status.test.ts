import { afterEach, describe, expect, it, vi } from "vitest";
import { getBridgeStatus } from "./service-status";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("getBridgeStatus", () => {
  it("reads the authenticated bridge status with the caller signal", async () => {
    const signal = new AbortController().signal;
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      online: true,
      lastHeartbeat: "2026-07-25T08:00:00.000Z",
      models: ["gpt-image-2"],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getBridgeStatus(signal)).resolves.toEqual({
      online: true,
      lastHeartbeat: "2026-07-25T08:00:00.000Z",
      models: ["gpt-image-2"],
    });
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
