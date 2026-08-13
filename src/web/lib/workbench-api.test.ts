import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi, WorkbenchApiError } from "./workbench-api";
import type { CreateBatchJobInput } from "../workbench/types";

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

  it("requests a typed canvas SSO ticket with the authenticated unsafe request contract", async () => {
    const ticket = { ticket: "one-time-ticket", expiresAt: "2026-08-10T12:00:00.000Z" };
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(ticket), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    await expect(new WorkbenchApi().canvasSSOTicket()).resolves.toEqual(ticket);

    expect(fetch).toHaveBeenCalledWith("/api/canvas/sso-ticket", {
      credentials: "same-origin",
      headers: { "X-Changyi-Request": "workbench" },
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
      productHash: "a".repeat(64),
      scenes: [
        { name: "2.jpg", hash: "b".repeat(64) },
        { name: "10.jpg", hash: "c".repeat(64) },
      ],
      keepReplacement: true as const,
      submitKey: "draft-stable-key",
      displayName: "客厅批次",
      model: "gpt-image-2",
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

  it("keeps the legacy string-scene batch request type and serialization", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      id: "legacy-job",
      status: "draft",
      sceneCount: 1,
      scenes: [],
      references: [],
    }), { status: 201, headers: { "Content-Type": "application/json" } }));
    const payload = {
      scenes: ["legacy.jpg"],
      keepReplacement: true,
      submitKey: "legacy-key",
      displayName: "旧客户端批次",
      model: "gpt-image-2",
      supportReferences: [],
      conflictStrategy: "resume",
    } satisfies CreateBatchJobInput;

    await new WorkbenchApi().createBatchJob(payload);

    expect(fetch).toHaveBeenCalledWith("/api/jobs", expect.objectContaining({ body: JSON.stringify(payload) }));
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

describe("WorkbenchApi conversational image generation", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("loads the real bridge status with the unified cookie request", async () => {
    const status = {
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
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(status), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const signal = new AbortController().signal;

    await expect(new WorkbenchApi().getBridgeStatus(signal)).resolves.toEqual(status);
    expect(fetch).toHaveBeenCalledWith("/api/bridge/status", { credentials: "same-origin", method: "GET", signal });
  });

  it("rejects malformed bridge status instead of trusting a JSON assertion", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      online: true,
      lastHeartbeat: null,
      models: ["gpt-image-2"],
      mode: "turbo",
      maxWorkers: 2,
      activeWorkers: 1,
      degradedUntil: null,
      degradeReason: null,
      authBlocked: false,
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    await expect(new WorkbenchApi().getBridgeStatus()).rejects.toThrow("桥接状态响应无效");
  });
  it("loads real image models and creates an image draft with cookies, marker, and signal", async () => {
    const created = {
      id: "image job",
      status: "draft",
      taskType: "image_reference_edit",
      references: [{ id: "ref/1", sourceName: "source.png", position: 0 }],
      outputs: [{ id: "step/1", position: 0, outputName: "image-result-01.png", status: "pending" }],
      expiresAt: "2026-07-26T00:00:00.000Z",
    };
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ models: ["gpt-image-2", "flux-image"] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify(created), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }));
    const api = new WorkbenchApi();
    const signal = new AbortController().signal;
    const input = {
      prompt: "把沙发面料改成蓝色",
      model: "gpt-image-2",
      ratio: "source" as const,
      count: 4,
      references: ["source.png"],
      messages: [{ role: "user" as const, content: "保留主体结构" }],
    };

    await expect(api.listImageModels(signal)).resolves.toEqual(["gpt-image-2", "flux-image"]);
    await expect(api.createImageJob(input, signal)).resolves.toEqual(created);

    expect(fetch).toHaveBeenNthCalledWith(1, "/api/image-models", {
      credentials: "same-origin",
      method: "GET",
      signal,
    });
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/image-jobs", {
      body: JSON.stringify(input),
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Changyi-Request": "workbench",
      },
      method: "POST",
      signal,
    });
  });

  it("uses the real upload, confirm, status, result, and retry routes", async () => {
    const status = {
      id: "job 1",
      status: "running",
      taskType: "image_reference_edit",
      outputs: [{ id: "step/1", position: 0, outputName: "image-result-01.png", status: "claimed", error: null, resultAvailable: false, expiresAt: null, expired: false }],
    };
    const image = new Blob(["png"], { type: "image/png" });
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ uploaded: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "job 1", status: "queued" }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ job: { id: "job 1", status: "running", task_type: "image_reference_edit" }, outputs: status.outputs }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(image))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "step/1", status: "pending" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const api = new WorkbenchApi();
    const signal = new AbortController().signal;

    await api.uploadImageReference("job 1", "ref/1", image, signal);
    await expect(api.confirmImageJob("job 1", signal)).resolves.toEqual({ id: "job 1", status: "queued" });
    await expect(api.getImageJob("job 1", signal)).resolves.toEqual(status);
    await expect(api.getImageResultBlob("job 1", "step/1", signal)).resolves.toBeInstanceOf(Blob);
    await expect(api.retryImageOutput("job 1", "step/1", signal)).resolves.toEqual({ id: "step/1", status: "pending" });

    expect(vi.mocked(fetch).mock.calls).toEqual([
      ["/api/image-jobs/job%201/references/ref%2F1", expect.objectContaining({
        body: image,
        credentials: "same-origin",
        headers: { "Content-Type": "image/png", "X-Changyi-Request": "workbench" },
        method: "PUT",
        signal,
      })],
      ["/api/image-jobs/job%201/confirm", expect.objectContaining({
        credentials: "same-origin",
        headers: { "X-Changyi-Request": "workbench" },
        method: "POST",
        signal,
      })],
      ["/api/jobs/job%201", { credentials: "same-origin", method: "GET", signal }],
      ["/api/jobs/job%201/results/step%2F1", { credentials: "same-origin", method: "GET", signal }],
      ["/api/image-jobs/job%201/steps/step%2F1/retry", expect.objectContaining({
        credentials: "same-origin",
        headers: { "X-Changyi-Request": "workbench" },
        method: "POST",
        signal,
      })],
    ]);
  });
});


describe("WorkbenchApi task deletion", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ kind: "deleted", id: "job/a" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("permanently deletes an encoded task through the authenticated API", async () => {
    await expect(new WorkbenchApi().deleteTask("job/a")).resolves.toEqual({ kind: "deleted", id: "job/a" });
    expect(fetch).toHaveBeenCalledWith("/api/tasks/job%2Fa", expect.objectContaining({
      credentials: "same-origin",
      headers: { "X-Changyi-Request": "workbench" },
      method: "DELETE",
    }));
  });
});
