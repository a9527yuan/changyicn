import type { CanvasSSOTicket, CreateBatchJobInput, CreatedBatchJob, CreateWatermarkJobInput, CreatedWatermarkJob, CreateImageJobInput, CreatedImageJob, ImageJobStatus, ResultFilter, ResultSummaryGroup, Session, TaskDetail, TaskListFilters, TaskSummary, TaskType } from "../workbench/types";
import { parseBridgeStatus, type BridgeStatus } from "../workbench/service-status";

export class WorkbenchApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WorkbenchApiError";
  }
}

type UnsafeMethod = "POST" | "PUT" | "PATCH" | "DELETE";
type RequestMethod = "GET" | "HEAD" | UnsafeMethod;
type UnauthorizedSubscriber = () => void;

export class WorkbenchApi {
  private readonly unauthorizedSubscribers = new Set<UnauthorizedSubscriber>();
  private unauthorizedNotified = false;

  constructor(private readonly base = "") {}

  onUnauthorized(subscriber: UnauthorizedSubscriber): () => void {
    this.unauthorizedSubscribers.add(subscriber);
    return () => this.unauthorizedSubscribers.delete(subscriber);
  }

  me(): Promise<Session> {
    return this.getJson<Session>("/auth/me");
  }

  login(password: string): Promise<Session> {
    return this.postJson<Session>("/auth/login", { password });
  }

  async logout(): Promise<void> {
    await this.request("/auth/logout", { method: "POST" });
  }

  canvasSSOTicket(): Promise<CanvasSSOTicket> {
    return this.postJson<CanvasSSOTicket>("/canvas/sso-ticket");
  }

  async listTasks(filters: TaskListFilters = {}, signal?: AbortSignal): Promise<TaskSummary[]> {
    const query = new URLSearchParams({
      status: filters.status ?? "all",
      type: filters.type ?? "all",
      limit: String(filters.limit ?? 500),
    });
    const response = await this.request(`/tasks?${query.toString()}`, { method: "GET", signal });
    const body: unknown = await response.json();
    if (body === null || typeof body !== "object" || Array.isArray(body)) return [];
    const rawTasks = (body as Record<string, unknown>).tasks;
    if (!Array.isArray(rawTasks)) return [];
    return rawTasks.flatMap((task) => {
      if (task === null || typeof task !== "object" || Array.isArray(task)) return [];
      const row = task as Record<string, unknown>;
      return [{
        ...row,
        averageSeconds: typeof row.averageSeconds === "number" && Number.isFinite(row.averageSeconds) && row.averageSeconds >= 0
          ? row.averageSeconds
          : null,
        claimedOutputNames: Array.isArray(row.claimedOutputNames)
          ? row.claimedOutputNames.filter((name): name is string => typeof name === "string").slice(0, 2)
          : [],
      } as TaskSummary];
    });
  }

  async listResults(type: ResultFilter = "all", limit = 60, signal?: AbortSignal): Promise<ResultSummaryGroup[]> {
    const query = new URLSearchParams({ type, limit: String(limit) });
    const response = await this.request(`/results?${query.toString()}`, { method: "GET", signal });
    const body = await response.json() as { groups?: ResultSummaryGroup[] };
    return Array.isArray(body.groups) ? body.groups : [];
  }

  async getTask(id: string, signal?: AbortSignal): Promise<TaskDetail> {
    const response = await this.request(`/jobs/${encodeURIComponent(id)}`, { method: "GET", signal });
    const body = await response.json() as { job: Record<string, unknown>; steps?: Array<Record<string, unknown>>; sceneReviews?: TaskDetail["sceneReviews"] };
    const job = body.job;
    const rawSteps = body.steps ?? [];
    const displayName = [job.display_name, job.prompt, ...rawSteps.map((step) => step.source_name), job.id]
      .find((value) => typeof value === "string" && value.trim());
    return {
      id: String(job.id),
      displayName: String(displayName ?? job.id),
      taskType: (job.workflow_type ?? job.task_type) as TaskType,
      status: job.status as TaskDetail["status"],
      steps: rawSteps.map((step) => {
        const expiresAt = step.result_expires_at == null ? null : String(step.result_expires_at);
        const expired = expiresAt !== null && Date.now() >= Date.parse(expiresAt);
        return {
          id: String(step.id),
          outputName: String(step.output_name ?? step.id),
          kind: String(step.kind ?? ""),
          status: step.status as TaskDetail["steps"][number]["status"],
          error: step.error == null ? null : String(step.error),
          ...(step.scene_id == null ? {} : { sceneId: String(step.scene_id) }),
          ...(step.position == null ? {} : { position: Number(step.position) }),
          ...(step.source_name == null ? {} : { sourceName: String(step.source_name) }),
          ...(step.result_expires_at === undefined ? {} : {
            expiresAt,
            expired,
            downloadable: !expired && step.status === "succeeded" && !!step.result_asset_key,
          }),
        };
      }),
      ...(Array.isArray(body.sceneReviews) ? { sceneReviews: body.sceneReviews } : {}),
    };
  }

  async saveGeneralReviewTemplate(text: string): Promise<{ templateType: "general"; candidateCount: number; updatedAt: string }> {
    const response = await this.request("/review-templates/general", this.jsonInit("PUT", { text }));
    return response.json() as Promise<{ templateType: "general"; candidateCount: number; updatedAt: string }>;
  }

  async updateSceneReview(jobId: string, sceneId: string, finalText: string): Promise<NonNullable<TaskDetail["sceneReviews"]>[number]> {
    const response = await this.request(`/jobs/${encodeURIComponent(jobId)}/scenes/${encodeURIComponent(sceneId)}/review`, this.jsonInit("PATCH", { finalText }));
    return response.json() as Promise<NonNullable<TaskDetail["sceneReviews"]>[number]>;
  }

  regenerateSceneReview(jobId: string, sceneId: string): Promise<NonNullable<TaskDetail["sceneReviews"]>[number]> {
    return this.postJson(`/jobs/${encodeURIComponent(jobId)}/scenes/${encodeURIComponent(sceneId)}/review/regenerate`);
  }

  async fetchResult(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.request(`/jobs/${encodeURIComponent(jobId)}/results/${encodeURIComponent(stepId)}`, { method: "GET", signal });
    return response.blob();
  }

  async deleteTask(id: string, signal?: AbortSignal): Promise<{ kind: "deleted"; id: string }> {
    const response = await this.request(`/tasks/${encodeURIComponent(id)}`, { method: "DELETE", signal });
    return response.json() as Promise<{ kind: "deleted"; id: string }>;
  }

  controlJob(id: string, action: "pause" | "resume" | "stop"): Promise<{ status: string }> {
    return this.postJson(`/jobs/${encodeURIComponent(id)}/${action}`);
  }

  retryStep(jobId: string, stepId: string, taskType: TaskType): Promise<{ id: string; status: string }> {
    const root = taskType === "sofa_pipeline" ? "jobs" : "image-jobs";
    return this.postJson(`/${root}/${encodeURIComponent(jobId)}/steps/${encodeURIComponent(stepId)}/retry`);
  }

  async createBatchJob(input: CreateBatchJobInput, signal?: AbortSignal): Promise<CreatedBatchJob> {
    const response = await this.request("/jobs", { ...this.jsonInit("POST", input), signal });
    return response.json() as Promise<CreatedBatchJob>;
  }

  uploadBatchMain(jobId: string, body: Blob, signal?: AbortSignal): Promise<void> {
    return this.putBatchAsset(jobId, "main", "main", body, signal);
  }

  uploadBatchSupport(jobId: string, referenceId: string, body: Blob, signal?: AbortSignal): Promise<void> {
    return this.putBatchAsset(jobId, "support", referenceId, body, signal);
  }

  uploadBatchScene(jobId: string, sceneId: string, body: Blob, signal?: AbortSignal): Promise<void> {
    return this.putBatchAsset(jobId, "scene", sceneId, body, signal);
  }

  async confirmBatchJob(jobId: string, signal?: AbortSignal): Promise<{ id: string; status: "queued" }> {
    const response = await this.request(`/jobs/${encodeURIComponent(jobId)}/confirm`, { method: "POST", signal });
    return response.json() as Promise<{ id: string; status: "queued" }>;
  }

  async getBridgeStatus(signal?: AbortSignal): Promise<BridgeStatus> {
    const response = await this.request("/bridge/status", { method: "GET", signal });
    const value: unknown = await response.json();
    return parseBridgeStatus(value);
  }
  async listImageModels(signal?: AbortSignal): Promise<string[]> {
    const response = await this.request("/image-models", { method: "GET", signal });
    const body = await response.json() as { models?: unknown };
    return Array.isArray(body.models) ? body.models.filter((model): model is string => typeof model === "string") : [];
  }

  async createWatermarkJob(input: CreateWatermarkJobInput, signal?: AbortSignal): Promise<CreatedWatermarkJob> {
    const response = await this.request("/watermark-jobs", { ...this.jsonInit("POST", input), signal });
    return response.json() as Promise<CreatedWatermarkJob>;
  }

  async uploadWatermarkSource(jobId: string, sceneId: string, body: Blob, signal?: AbortSignal): Promise<void> {
    await this.request(`/watermark-jobs/${encodeURIComponent(jobId)}/sources/${encodeURIComponent(sceneId)}`, {
      body,
      headers: body.type ? { "Content-Type": body.type } : undefined,
      method: "PUT",
      signal,
    });
  }

  async confirmWatermarkJob(jobId: string, signal?: AbortSignal): Promise<{ id: string; status: "queued" }> {
    const response = await this.request(`/watermark-jobs/${encodeURIComponent(jobId)}/confirm`, { method: "POST", signal });
    return response.json() as Promise<{ id: string; status: "queued" }>;
  }
  async createImageJob(input: CreateImageJobInput, signal?: AbortSignal): Promise<CreatedImageJob> {
    const response = await this.request("/image-jobs", { ...this.jsonInit("POST", input), signal });
    return response.json() as Promise<CreatedImageJob>;
  }

  async uploadImageReference(jobId: string, referenceId: string, body: Blob, signal?: AbortSignal): Promise<void> {
    await this.request(`/image-jobs/${encodeURIComponent(jobId)}/references/${encodeURIComponent(referenceId)}`, {
      body,
      headers: body.type ? { "Content-Type": body.type } : undefined,
      method: "PUT",
      signal,
    });
  }

  async confirmImageJob(jobId: string, signal?: AbortSignal): Promise<{ id: string; status: "queued" }> {
    const response = await this.request(`/image-jobs/${encodeURIComponent(jobId)}/confirm`, { method: "POST", signal });
    return response.json() as Promise<{ id: string; status: "queued" }>;
  }

  async getImageJob(jobId: string, signal?: AbortSignal): Promise<ImageJobStatus> {
    const response = await this.request(`/jobs/${encodeURIComponent(jobId)}`, { method: "GET", signal });
    const body = await response.json() as { job: Record<string, unknown>; outputs?: Array<Record<string, unknown>> };
    return {
      id: String(body.job.id),
      status: body.job.status as ImageJobStatus["status"],
      taskType: (body.job.workflow_type ?? body.job.task_type) as ImageJobStatus["taskType"],
      outputs: (body.outputs ?? []).map((output) => ({
        id: String(output.id),
        position: Number(output.position),
        outputName: String(output.outputName ?? output.output_name ?? output.id),
        status: output.status as ImageJobStatus["outputs"][number]["status"],
        error: output.error == null ? null : String(output.error),
        resultAvailable: output.resultAvailable === true,
        expiresAt: output.expiresAt == null ? null : String(output.expiresAt),
        expired: output.expired === true,
      })),
    };
  }

  async getImageResultBlob(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.request(`/jobs/${encodeURIComponent(jobId)}/results/${encodeURIComponent(stepId)}`, { method: "GET", signal });
    return response.blob();
  }

  async retryImageOutput(jobId: string, stepId: string, signal?: AbortSignal): Promise<{ id: string; status: "pending" }> {
    const response = await this.request(`/image-jobs/${encodeURIComponent(jobId)}/steps/${encodeURIComponent(stepId)}/retry`, { method: "POST", signal });
    return response.json() as Promise<{ id: string; status: "pending" }>;
  }
  private async putBatchAsset(jobId: string, scope: "main" | "support" | "scene", assetId: string, body: Blob, signal?: AbortSignal): Promise<void> {
    await this.request(`/jobs/${encodeURIComponent(jobId)}/assets/${scope}/${encodeURIComponent(assetId)}`, {
      body,
      headers: body.type ? { "Content-Type": body.type } : undefined,
      method: "PUT",
      signal,
    });
  }

  async getJson<T>(path: string): Promise<T> {
    const response = await this.request(path, { method: "GET" });
    return response.json() as Promise<T>;
  }

  async postJson<T>(path: string, body?: unknown): Promise<T> {
    const response = await this.request(path, this.jsonInit("POST", body));
    return response.json() as Promise<T>;
  }

  async putJson<T>(path: string, body?: unknown): Promise<T> {
    const response = await this.request(path, this.jsonInit("PUT", body));
    return response.json() as Promise<T>;
  }

  async deleteJson<T>(path: string, body?: unknown): Promise<T> {
    const response = await this.request(path, this.jsonInit("DELETE", body));
    return response.json() as Promise<T>;
  }

  async getBlob(path: string): Promise<Blob> {
    const response = await this.request(path, { method: "GET" });
    return response.blob();
  }

  async putBlob(path: string, body: Blob): Promise<void> {
    await this.request(path, {
      body,
      headers: body.type ? { "Content-Type": body.type } : undefined,
      method: "PUT",
    });
  }

  private jsonInit(method: UnsafeMethod, body: unknown): RequestInit & { method: UnsafeMethod } {
    return {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      method,
    };
  }

  private async request(path: string, init: RequestInit & { method: RequestMethod }): Promise<Response> {
    const isUnsafe = init.method !== "GET" && init.method !== "HEAD";
    const headers = isUnsafe
      ? { ...(init.headers as Record<string, string> | undefined), "X-Changyi-Request": "workbench" }
      : init.headers;
    const requestInit: RequestInit = {
      ...init,
      credentials: "same-origin",
      ...(headers ? { headers } : {}),
    };
    if (!headers) delete requestInit.headers;

    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const response = await fetch(`${this.base}/api${normalizedPath}`, requestInit);
    if (response.ok) {
      this.unauthorizedNotified = false;
      return response;
    }

    const error = await this.toError(response);
    if (response.status === 401 && !this.unauthorizedNotified) {
      this.unauthorizedNotified = true;
      for (const subscriber of this.unauthorizedSubscribers) subscriber();
    }
    throw error;
  }

  private async toError(response: Response): Promise<WorkbenchApiError> {
    const contentType = response.headers.get("Content-Type") ?? "";
    if (contentType.includes("application/json")) {
      const body = await response.json().catch(() => null) as { code?: unknown; message?: unknown } | null;
      const code = typeof body?.code === "string" ? body.code : `HTTP_${response.status}`;
      const message = typeof body?.message === "string" ? body.message : `请求失败（${response.status}）`;
      return new WorkbenchApiError(response.status, code, message);
    }
    const text = await response.text().catch(() => "");
    return new WorkbenchApiError(
      response.status,
      `HTTP_${response.status}`,
      text.trim() || `请求失败（${response.status}）`,
    );
  }
}
