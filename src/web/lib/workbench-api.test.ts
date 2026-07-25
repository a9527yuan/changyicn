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

  it("creates a strict batch draft and returns ordered upload identifiers", async () => {
    const created = {
      id: "job 1",
      status: "draft",
      sceneCount: 2,
      scenes: [
        { id: "scene/2", sourceName: "2.jpg" },
        { id: "scene/10", sourceName: "10.jpg" },
      ],
      references: [{ id: "support/1", position: 0, originalName: "structure.png" }],
    };
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(created), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    }));
    const payload = {
      scenes: ["2.jpg", "10.jpg"],
      keepReplacement: true as const,
      submitKey: "draft-stable-key",
      displayName: "客厅批次",
      customInstructions: "保持扶手结构",
      supportReferences: ["structure.png"],
      conflictStrategy: "resume" as const,
    };

    await expect(new WorkbenchApi().createBatchJob(payload)).resolves.toEqual(created);

    expect(fetch).toHaveBeenCalledWith("/api/jobs", {
      body: JSON.stringify(payload),
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Changyi-Request": "workbench",
      },
      method: "POST",
    });
  });

  it("uploads every batch asset with its blob type, encoded path, request marker, and signal", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ uploaded: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const api = new WorkbenchApi();
    const signal = new AbortController().signal;
    const png = new Blob(["png"], { type: "image/png" });

    await api.uploadBatchMain("job 1", png, signal);
    await api.uploadBatchSupport("job 1", "support/1", png, signal);
    await api.uploadBatchScene("job 1", "scene/1", png, signal);
    await api.confirmBatchJob("job 1", signal);

    expect(vi.mocked(fetch).mock.calls.map(([url, init]) => [url, init])).toEqual([
      ["/api/jobs/job%201/assets/main/main", expect.objectContaining({
        body: png,
        credentials: "same-origin",
        headers: { "Content-Type": "image/png", "X-Changyi-Request": "workbench" },
        method: "PUT",
        signal,
      })],
      ["/api/jobs/job%201/assets/support/support%2F1", expect.objectContaining({
        body: png,
        headers: { "Content-Type": "image/png", "X-Changyi-Request": "workbench" },
        method: "PUT",
        signal,
      })],
      ["/api/jobs/job%201/assets/scene/scene%2F1", expect.objectContaining({
        body: png,
        headers: { "Content-Type": "image/png", "X-Changyi-Request": "workbench" },
        method: "PUT",
        signal,
      })],
      ["/api/jobs/job%201/confirm", expect.objectContaining({
        credentials: "same-origin",
        headers: { "X-Changyi-Request": "workbench" },
        method: "POST",
        signal,
      })],
    ]);
  });});
