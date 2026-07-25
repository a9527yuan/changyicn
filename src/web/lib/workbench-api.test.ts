import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi, WorkbenchApiError } from "./workbench-api";

describe("WorkbenchApi", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses same-origin cookies without adding useless headers to GET", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ id: "session-1", permissions: ["workbench"] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await new WorkbenchApi().me();

    expect(fetch).toHaveBeenCalledWith("/api/auth/me", {
      credentials: "same-origin",
      method: "GET",
    });
  });

  it("adds the request marker and JSON content type to unsafe JSON requests", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ id: "session-1", permissions: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await new WorkbenchApi().login("secret");

    expect(fetch).toHaveBeenCalledWith("/api/auth/login", {
      body: JSON.stringify({ password: "secret" }),
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Changyi-Request": "workbench",
      },
      method: "POST",
    });
  });

  it("parses API errors and notifies unauthorized subscribers once", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ code: "SESSION_EXPIRED", message: "登录已过期" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const api = new WorkbenchApi();
    const unauthorized = vi.fn();
    const unsubscribe = api.onUnauthorized(unauthorized);

    const request = api.me();

    await expect(request).rejects.toMatchObject({
      status: 401,
      code: "SESSION_EXPIRED",
      message: "登录已过期",
    });
    expect(unauthorized).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("parses text errors and supports blob responses", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response("服务暂不可用", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        }),
      )
      .mockResolvedValueOnce(new Response(new Blob(["image"], { type: "image/png" })));
    const api = new WorkbenchApi();

    await expect(api.getJson("/health")).rejects.toMatchObject({
      status: 503,
      message: "服务暂不可用",
    });
    await expect(api.getBlob("/results/output")).resolves.toBeInstanceOf(Blob);
  });
});
