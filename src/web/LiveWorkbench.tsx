"use client";

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const CREDENTIAL_KEY = "changyi-live-credential";
const DEVICE_KEY = "changyi-device-id";
const ACTIVE_JOB_KEY = "changyi-active-batch-job";
const POLL_INTERVAL_MS = 10_000;

const KIND_LABELS: Record<string, string> = {
  replace: "替换图",
  front: "正面图",
  left45: "左前 45°",
  right45: "右前 45°",
  wide: "远景图",
};

const KIND_ORDER: Record<string, number> = {
  replace: 0,
  front: 1,
  left45: 2,
  right45: 3,
  wide: 4,
};

const JOB_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  queued: "队列中",
  running: "生成中",
  paused: "已暂停",
  completed: "已完成",
  stopped: "已停止",
};

const STEP_STATUS_LABELS: Record<string, string> = {
  pending: "等待生成",
  claimed: "正在生成",
  succeeded: "生成成功",
  failed: "生成失败",
  skipped: "已跳过",
};

type AuthPhase = "booting" | "anonymous" | "checking" | "authenticated";
type PreviewState = "idle" | "loading" | "ready" | "error" | "expired";
type JobAction = "pause" | "resume" | "stop";

type Session = {
  kind: string;
  quotaRemaining?: number;
};

type ResultGroupSummary = {
  id: string;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
  status: string;
  outputCount: number;
};

type StepMeta = {
  id: string;
  kind: string;
  label: string;
  status: string;
  sourceName: string;
  groupName: string;
  outputName: string;
  position: number;
  stepIndex: number;
  previewState: PreviewState;
  previewError?: string;
  previewUrl?: string;
};

type SceneGroup = {
  id: string;
  sourceName: string;
  groupName: string;
  title: string;
  position: number;
  steps: StepMeta[];
};

type JobView = {
  id: string;
  status: string;
  groups: SceneGroup[];
};

type PreviewRecord = {
  state: PreviewState;
  error?: string;
};

type PreviewTask = {
  key: string;
  run: (signal: AbortSignal) => Promise<Blob>;
  onSuccess: (blob: Blob) => void;
  onError: (error: unknown) => void;
};

type PreviewQueue = {
  enqueue: (task: PreviewTask) => boolean;
  stop: () => void;
};

class PreviewRequestError extends Error {
  constructor(
    message: string,
    readonly expired: boolean,
  ) {
    super(message);
    this.name = "PreviewRequestError";
  }
}

function createPreviewQueue(limit = 4): PreviewQueue {
  let active = 0;
  let stopped = false;
  const keys = new Set<string>();
  const pending: PreviewTask[] = [];
  const controllers = new Set<AbortController>();

  const drain = () => {
    while (!stopped && active < limit && pending.length > 0) {
      const task = pending.shift()!;
      const controller = new AbortController();
      controllers.add(controller);
      active += 1;
      void task
        .run(controller.signal)
        .then(
          (blob) => {
            if (!stopped) task.onSuccess(blob);
          },
          (error: unknown) => {
            if (!stopped) task.onError(error);
          },
        )
        .finally(() => {
          active -= 1;
          keys.delete(task.key);
          controllers.delete(controller);
          drain();
        });
    }
  };

  return {
    enqueue(task) {
      if (stopped || keys.has(task.key)) return false;
      keys.add(task.key);
      pending.push(task);
      drain();
      return true;
    },
    stop() {
      stopped = true;
      pending.length = 0;
      keys.clear();
      for (const controller of controllers) controller.abort();
      controllers.clear();
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function stringValue(...values: unknown[]): string {
  const value = values.find(
    (item): item is string => typeof item === "string" && item.trim().length > 0,
  );
  return value?.trim() ?? "";
}

function numberValue(...values: unknown[]): number {
  const value = values.find(
    (item) =>
      (typeof item === "number" && Number.isFinite(item)) ||
      (typeof item === "string" && item.trim() !== "" && Number.isFinite(Number(item))),
  );
  return value === undefined ? 0 : Number(value);
}

function ensureDeviceId(): string {
  const existing = window.localStorage.getItem(DEVICE_KEY)?.trim();
  if (existing) return existing;
  const generated =
    globalThis.crypto?.randomUUID?.() ??
    `browser-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  window.localStorage.setItem(DEVICE_KEY, generated);
  return generated;
}

function authHeaders(credential: string, deviceId: string): Headers {
  const headers = new Headers();
  headers.set("Authorization", `Bearer ${credential}`);
  headers.set("X-Access-Code", credential);
  headers.set("X-Device-Id", deviceId);
  return headers;
}

async function readError(response: Response, fallback: string): Promise<string> {
  let code = "";
  try {
    const body = (await response.json()) as unknown;
    const record = asRecord(body);
    code = stringValue(record?.error);
  } catch {
    code = "";
  }
  if (response.status === 401) return "访问凭证错误、已失效或已过期";
  if (response.status === 409 && code.includes("device")) {
    return "此访问码已绑定其他浏览器设备";
  }
  return code ? `${fallback}：${code}` : `${fallback}（${response.status}）`;
}

function parseResultGroups(body: unknown): ResultGroupSummary[] {
  const record = asRecord(body);
  const rawGroups = Array.isArray(record?.groups) ? record.groups : [];
  return rawGroups
    .map((value): ResultGroupSummary | null => {
      const group = asRecord(value);
      const id = stringValue(group?.id);
      if (!group || !id) return null;
      const outputs = Array.isArray(group.outputs) ? group.outputs : [];
      return {
        id,
        createdAt: stringValue(group.createdAt, group.created_at),
        expiresAt:
          stringValue(group.expiresAt, group.expires_at) || null,
        expired: group.expired === true,
        status: stringValue(group.status) || "unknown",
        outputCount: outputs.length,
      };
    })
    .filter((group): group is ResultGroupSummary => group !== null)
    .sort(
      (a, b) =>
        (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
    );
}

function buildJobView(
  body: unknown,
  jobId: string,
  fallbackStatus: string,
  previewRecords: Map<string, PreviewRecord>,
  previewUrls: Map<string, string>,
): JobView {
  const response = asRecord(body);
  const rawJob = asRecord(response?.job);
  const rawSteps = Array.isArray(response?.steps) ? response.steps : [];
  const sceneMap = new Map<string, SceneGroup>();

  for (const rawStep of rawSteps) {
    const step = asRecord(rawStep);
    const id = stringValue(step?.id);
    if (!step || !id) continue;
    const kind = stringValue(step.kind) || "unknown";
    const sourceName =
      stringValue(step.source_name, step.sourceName) || "未命名场景";
    const groupName =
      stringValue(step.group_name, step.groupName) || sourceName;
    const position = numberValue(step.position, step.output_position);
    const stepIndex = numberValue(step.step_index, step.stepIndex);
    const sceneId = `${sourceName}\u0000${groupName}\u0000${position}`;
    const existing = sceneMap.get(sceneId);
    const scene =
      existing ??
      {
        id: sceneId,
        sourceName,
        groupName,
        title: groupName === "image-results" ? sourceName : groupName,
        position,
        steps: [],
      };
    const previewUrl = previewUrls.get(id);
    const preview = previewRecords.get(id) ?? { state: "idle" as const };
    scene.steps.push({
      id,
      kind,
      label: KIND_LABELS[kind] ?? kind,
      status: stringValue(step.status) || "pending",
      sourceName,
      groupName,
      outputName:
        stringValue(step.output_name, step.outputName) ||
        `${sourceName}-${KIND_LABELS[kind] ?? kind}`,
      position,
      stepIndex,
      previewState: previewUrl ? "ready" : preview.state,
      previewError: preview.error,
      previewUrl,
    });
    if (!existing) sceneMap.set(sceneId, scene);
  }

  const groups = [...sceneMap.values()]
    .map((group) => ({
      ...group,
      steps: [...group.steps].sort(
        (a, b) =>
          (KIND_ORDER[a.kind] ?? 99) - (KIND_ORDER[b.kind] ?? 99) ||
          a.stepIndex - b.stepIndex,
      ),
    }))
    .sort(
      (a, b) =>
        a.position - b.position ||
        a.sourceName.localeCompare(b.sourceName, "zh-CN"),
    );

  return {
    id: stringValue(rawJob?.id) || jobId,
    status: stringValue(rawJob?.status) || fallbackStatus || "unknown",
    groups,
  };
}

function LoginPanel({
  credentialInput,
  error,
  checking,
  onCredentialChange,
  onSubmit,
}: {
  credentialInput: string;
  error: string;
  checking: boolean;
  onCredentialChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [show, setShow] = useState(false);
  return (
    <main className="login-page">
      <div className="login-glow login-glow-a" />
      <div className="login-glow login-glow-b" />
      <form className="login-card" onSubmit={onSubmit}>
        <div className="login-brand">
          <span>CY</span>
          <div>
            <b>畅易图像工作台</b>
            <small>CHANGYI IMAGE WORKSPACE</small>
          </div>
        </div>
        <div className="login-copy">
          <p>实时生产结果</p>
          <h1>进入工作台</h1>
          <span>管理员密钥和客户访问码均可登录，凭证会保存在本机。</span>
        </div>
        <label className="password-field">
          <span>访问凭证</span>
          <div>
            <input
              autoFocus
              autoComplete="current-password"
              type={show ? "text" : "password"}
              value={credentialInput}
              onChange={(event) => onCredentialChange(event.target.value)}
              placeholder="请输入管理员密钥或客户访问码"
              aria-label="访问凭证"
            />
            <button type="button" onClick={() => setShow((current) => !current)}>
              {show ? "隐藏" : "显示"}
            </button>
          </div>
        </label>
        {error ? (
          <p className="result-notice" role="alert">
            {error}
          </p>
        ) : null}
        <button
          className="login-submit"
          type="submit"
          disabled={checking || !credentialInput.trim()}
        >
          {checking ? "正在验证…" : "进入实时工作台"}
          <span aria-hidden="true">→</span>
        </button>
        <small className="preview-hint">
          当前页面只读取已有任务状态与结果，不包含上传和新建任务。
        </small>
      </form>
    </main>
  );
}

export function LiveWorkbench() {
  const [authPhase, setAuthPhase] = useState<AuthPhase>("booting");
  const [credentialInput, setCredentialInput] = useState("");
  const [credential, setCredential] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [authError, setAuthError] = useState("");
  const [taskGroups, setTaskGroups] = useState<ResultGroupSummary[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [taskError, setTaskError] = useState("");
  const [activeJobId, setActiveJobId] = useState("");
  const [jobView, setJobView] = useState<JobView | null>(null);
  const [jobError, setJobError] = useState("");
  const [jobLoading, setJobLoading] = useState(false);
  const [controlBusy, setControlBusy] = useState<JobAction | null>(null);
  const [notice, setNotice] = useState("");

  const galleryRef = useRef<HTMLDivElement>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const observedNodesRef = useRef(new Set<HTMLElement>());
  const previewQueueRef = useRef<PreviewQueue>(createPreviewQueue(4));
  const previewRecordsRef = useRef(new Map<string, PreviewRecord>());
  const previewUrlsRef = useRef(new Map<string, string>());
  const requestedRef = useRef(new Set<string>());
  const requestPreviewRef = useRef<(stepId: string, force?: boolean) => void>(
    () => undefined,
  );

  const validateCredential = useCallback(
    async (nextCredential: string, nextDeviceId: string) => {
      const normalized = nextCredential.trim();
      if (!normalized) return;
      setAuthPhase("checking");
      setAuthError("");
      try {
        const response = await fetch("/api/session", {
          headers: authHeaders(normalized, nextDeviceId),
          cache: "no-store",
        });
        if (!response.ok) {
          throw new Error(await readError(response, "登录失败"));
        }
        const body = asRecord((await response.json()) as unknown);
        const nextSession: Session = {
          kind: stringValue(body?.kind) || "user",
          quotaRemaining:
            typeof body?.quotaRemaining === "number"
              ? body.quotaRemaining
              : undefined,
        };
        window.localStorage.setItem(CREDENTIAL_KEY, normalized);
        setCredential(normalized);
        setCredentialInput(normalized);
        setSession(nextSession);
        setAuthPhase("authenticated");
      } catch (error) {
        setCredential("");
        setSession(null);
        setAuthError(
          error instanceof Error ? error.message : "登录验证失败，请稍后重试",
        );
        setAuthPhase("anonymous");
      }
    },
    [],
  );

  useEffect(() => {
    const nextDeviceId = ensureDeviceId();
    const storedCredential =
      window.localStorage.getItem(CREDENTIAL_KEY)?.trim() ?? "";
    setDeviceId(nextDeviceId);
    setCredentialInput(storedCredential);
    if (storedCredential) {
      void validateCredential(storedCredential, nextDeviceId);
    } else {
      setAuthPhase("anonymous");
    }
  }, [validateCredential]);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const node = entry.target as HTMLElement;
          const stepId = node.dataset.stepId;
          if (stepId) requestPreviewRef.current(stepId);
          observer.unobserve(node);
          observedNodesRef.current.delete(node);
        }
      },
      { rootMargin: "100% 0px" },
    );
    observerRef.current = observer;
    return () => {
      observer.disconnect();
      observerRef.current = null;
      observedNodesRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const queue = createPreviewQueue(4);
    const previewRecords = new Map<string, PreviewRecord>();
    const previewUrls = new Map<string, string>();
    const requested = new Set<string>();
    previewQueueRef.current.stop();
    previewQueueRef.current = queue;
    previewRecordsRef.current = previewRecords;
    previewUrlsRef.current = previewUrls;
    requestedRef.current = requested;
    setJobView(null);
    setJobError("");

    return () => {
      queue.stop();
      for (const url of previewUrls.values()) URL.revokeObjectURL(url);
      previewUrls.clear();
      previewRecords.clear();
      requested.clear();
    };
  }, [activeJobId]);

  useEffect(() => {
    if (
      authPhase !== "authenticated" ||
      !credential ||
      !deviceId
    ) {
      return;
    }
    const controller = new AbortController();
    setTasksLoading(true);
    setTaskError("");
    void (async () => {
      try {
        const response = await fetch("/api/results?type=sofa&limit=60", {
          headers: authHeaders(credential, deviceId),
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(await readError(response, "读取任务列表失败"));
        }
        const groups = parseResultGroups((await response.json()) as unknown);
        if (controller.signal.aborted) return;
        setTaskGroups(groups);
        const stored =
          window.localStorage.getItem(ACTIVE_JOB_KEY)?.trim() ?? "";
        const newestActive = groups.find((group) =>
          ["queued", "running", "paused"].includes(group.status),
        );
        const chosen = stored || newestActive?.id || groups[0]?.id || "";
        setActiveJobId(chosen);
        if (chosen) window.localStorage.setItem(ACTIVE_JOB_KEY, chosen);
        if (!chosen) setTaskError("当前凭证下还没有沙发批处理任务");
      } catch (error) {
        if (controller.signal.aborted) return;
        setTaskError(
          error instanceof Error ? error.message : "读取任务列表失败",
        );
        const stored =
          window.localStorage.getItem(ACTIVE_JOB_KEY)?.trim() ?? "";
        if (stored) setActiveJobId(stored);
      } finally {
        if (!controller.signal.aborted) setTasksLoading(false);
      }
    })();
    return () => controller.abort();
  }, [authPhase, credential, deviceId]);

  useEffect(() => {
    if (
      authPhase !== "authenticated" ||
      !credential ||
      !deviceId ||
      !activeJobId
    ) {
      return;
    }
    let disposed = false;
    let inFlight = false;
    const controllers = new Set<AbortController>();

    const poll = async () => {
      if (disposed || inFlight) return;
      inFlight = true;
      const controller = new AbortController();
      controllers.add(controller);
      setJobLoading(true);
      try {
        const response = await fetch(
          `/api/jobs/${encodeURIComponent(activeJobId)}`,
          {
            headers: authHeaders(credential, deviceId),
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!response.ok) {
          throw new Error(await readError(response, "读取任务状态失败"));
        }

        const next = buildJobView(
          (await response.json()) as unknown,
          activeJobId,
          "",
          previewRecordsRef.current,
          previewUrlsRef.current,
        );
        if (disposed) return;
        setJobView(next);
        setJobError("");
        setTaskGroups((current) =>
          current.map((group) =>
            group.id === next.id ? { ...group, status: next.status } : group,
          ),
        );
      } catch (error) {
        if (disposed || controller.signal.aborted) return;
        setJobError(
          error instanceof Error ? error.message : "读取任务状态失败",
        );
      } finally {
        controllers.delete(controller);
        inFlight = false;
        if (!disposed) setJobLoading(false);
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      for (const controller of controllers) controller.abort();
      controllers.clear();
    };
  }, [
    authPhase,
    credential,
    deviceId,
    activeJobId,


  ]);

  const patchPreview = useCallback(
    (stepId: string, patch: Partial<StepMeta>) => {
      setJobView((current) => {
        if (!current) return current;
        let changed = false;
        const groups = current.groups.map((group) => {
          let groupChanged = false;
          const steps = group.steps.map((step) => {
            if (step.id !== stepId) return step;
            changed = true;
            groupChanged = true;
            return { ...step, ...patch };
          });
          return groupChanged ? { ...group, steps } : group;
        });
        return changed ? { ...current, groups } : current;
      });
    },
    [],
  );

  const requestPreview = useCallback(
    (stepId: string, force = false) => {
      if (!activeJobId || !credential || !deviceId) return;
      if (previewUrlsRef.current.has(stepId)) return;
      if (force) requestedRef.current.delete(stepId);
      if (requestedRef.current.has(stepId)) return;
      requestedRef.current.add(stepId);
      previewRecordsRef.current.set(stepId, { state: "loading" });
      patchPreview(stepId, {
        previewState: "loading",
        previewError: undefined,
      });

      previewQueueRef.current.enqueue({
        key: stepId,
        run: async (signal) => {
          const response = await fetch(
            `/api/jobs/${encodeURIComponent(activeJobId)}/results/${encodeURIComponent(stepId)}`,
            {
              headers: authHeaders(credential, deviceId),
              cache: "no-store",
              signal,
            },
          );
          if (!response.ok) {
            const expired = response.status === 404 || response.status === 410;
            const message = expired
              ? "图片已过期或不可用"
              : await readError(response, "预览加载失败");
            throw new PreviewRequestError(message, expired);
          }
          return response.blob();
        },
        onSuccess: (blob) => {
          const url = URL.createObjectURL(blob);
          previewUrlsRef.current.set(stepId, url);
          previewRecordsRef.current.set(stepId, { state: "ready" });
          patchPreview(stepId, {
            previewState: "ready",
            previewError: undefined,
            previewUrl: url,
          });
        },
        onError: (error) => {
          const expired =
            error instanceof PreviewRequestError && error.expired;
          const message =
            error instanceof Error ? error.message : "预览加载失败";
          const state: PreviewState = expired ? "expired" : "error";
          previewRecordsRef.current.set(stepId, { state, error: message });
          patchPreview(stepId, {
            previewState: state,
            previewError: message,
            previewUrl: undefined,
          });
        },
      });
    },
    [activeJobId, credential, deviceId, patchPreview],
  );

  useEffect(() => {
    requestPreviewRef.current = requestPreview;
  }, [requestPreview]);

  useEffect(() => {
    const observer = observerRef.current;
    if (!observer) return;
    const nextNodes = new Set(
      galleryRef.current?.querySelectorAll<HTMLElement>("[data-step-id]") ?? [],
    );
    for (const node of observedNodesRef.current) {
      if (!nextNodes.has(node)) {
        observer.unobserve(node);
        observedNodesRef.current.delete(node);
      }
    }
    for (const node of nextNodes) {
      if (observedNodesRef.current.has(node)) continue;
      observer.observe(node);
      observedNodesRef.current.add(node);
    }
  }, [jobView]);

  const progress = useMemo(() => {
    const steps = jobView?.groups.flatMap((group) => group.steps) ?? [];
    const succeeded = steps.filter((step) => step.status === "succeeded").length;
    const failed = steps.filter((step) =>
      ["failed", "skipped"].includes(step.status),
    ).length;
    const total = steps.length;
    return {
      total,
      succeeded,
      failed,
      pending: Math.max(0, total - succeeded - failed),
      percent: total > 0 ? Math.round((succeeded / total) * 100) : 0,
    };
  }, [jobView]);

  const pickerGroups = useMemo(() => {
    if (!activeJobId || taskGroups.some((group) => group.id === activeJobId)) {
      return taskGroups;
    }
    return [
      {
        id: activeJobId,
        createdAt: "",
        expiresAt: null,
        expired: false,
        status: jobView?.status ?? "unknown",
        outputCount: progress.total,
      },
      ...taskGroups,
    ];
  }, [activeJobId, jobView?.status, progress.total, taskGroups]);

  const submitLogin = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!deviceId) return;
    void validateCredential(credentialInput, deviceId);
  };

  const selectJob = (nextJobId: string) => {
    setActiveJobId(nextJobId);
    window.localStorage.setItem(ACTIVE_JOB_KEY, nextJobId);
    setNotice("");
  };

  const runControl = async (action: JobAction) => {
    if (!activeJobId || controlBusy) return;
    setControlBusy(action);
    setNotice("");
    try {
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(activeJobId)}/${action}`,
        {
          method: "POST",
          headers: authHeaders(credential, deviceId),
          cache: "no-store",
        },
      );
      if (!response.ok) {
        throw new Error(await readError(response, "任务操作失败"));
      }
      const status =
        action === "pause" ? "paused" : action === "resume" ? "queued" : "stopped";
      setJobView((current) =>
        current ? { ...current, status } : current,
      );
      setTaskGroups((current) =>
        current.map((group) =>
          group.id === activeJobId ? { ...group, status } : group,
        ),
      );
      setNotice(
        action === "pause"
          ? "暂停请求已发送，当前图片完成后暂停。"
          : action === "resume"
            ? "任务已重新进入队列。"
            : "任务已停止。",
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "任务操作失败");
    } finally {
      setControlBusy(null);
    }
  };

  const logout = () => {
    window.localStorage.removeItem(CREDENTIAL_KEY);
    setCredential("");
    setCredentialInput("");
    setSession(null);
    setTaskGroups([]);
    setActiveJobId("");
    setJobView(null);
    setAuthError("");
    setAuthPhase("anonymous");
  };

  if (authPhase === "booting") {
    return (
      <main className="login-page">
        <section className="login-card" role="status" aria-live="polite">
          正在恢复本机登录…
        </section>
      </main>
    );
  }

  if (authPhase !== "authenticated") {
    return (
      <LoginPanel
        credentialInput={credentialInput}
        error={authError}
        checking={authPhase === "checking"}
        onCredentialChange={setCredentialInput}
        onSubmit={submitLogin}
      />
    );
  }

  const status = jobView?.status ?? "unknown";
  const canPause = status === "queued" || status === "running";
  const canResume = status === "paused";
  const canStop = ["queued", "running", "paused"].includes(status);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <nav className="primary-nav" aria-label="工作台导航">
          <button type="button" data-tone="teal" aria-current="page">
            <i aria-hidden="true" />
            <span>实时结果</span>
          </button>
        </nav>
        <div className="sidebar-spacer" />
      </aside>

      <section className="app-frame">
        <header className="topbar">
          <div>
            <h1>实时结果工作台</h1>
            <p>状态每 10 秒同步；图片仅在接近可见区域时加载。</p>
          </div>
          <div className="topbar-actions">
            <span className="online-pill">
              <i /> {session?.kind === "admin" ? "管理员" : "访问码用户"}
            </span>
            {session?.quotaRemaining !== undefined ? (
              <span className="retention-pill">
                剩余额度 {session.quotaRemaining}
              </span>
            ) : null}
            <button type="button" onClick={logout}>
              退出登录
            </button>
          </div>
        </header>

        <main className="app-main">
          <div className="results-page">
            <section className="results-toolbar panel">
              <div>
                <span>LIVE SOFA PIPELINE</span>
                <h2>批处理实时结果</h2>
                <p>当前仅接入登录、已有任务状态、任务控制与渐进式预览。</p>
              </div>
              {pickerGroups.length > 1 ? (
                <nav aria-label="任务选择">
                  <label>
                    <span>选择任务</span>{" "}
                    <select
                      value={activeJobId}
                      onChange={(event) => selectJob(event.target.value)}
                      aria-label="选择任务"
                    >
                      {pickerGroups.map((group) => (
                        <option key={group.id} value={group.id}>
                          {JOB_STATUS_LABELS[group.status] ?? group.status} ·{" "}
                          {group.id}
                        </option>
                      ))}
                    </select>
                  </label>
                </nav>
              ) : null}
            </section>

            {taskError ? (
              <p className="result-notice" role="alert">
                {taskError}
              </p>
            ) : null}
            {notice ? (
              <p className="result-notice" role="status" aria-live="polite">
                {notice}
              </p>
            ) : null}
            {jobError ? (
              <p className="result-notice" role="alert">
                {jobError}
              </p>
            ) : null}

            <div className="result-groups" ref={galleryRef}>
              <section className="result-group panel">
                <header>
                  <div>
                    <span>ACTIVE JOB</span>
                    <h3>{activeJobId || "等待任务"}</h3>
                    <p>
                      状态：{JOB_STATUS_LABELS[status] ?? status}
                      {jobLoading || tasksLoading ? " · 正在同步…" : ""}
                    </p>
                  </div>
                  <div className="task-progress" aria-label={`任务进度 ${progress.percent}%`}>
                    <b>
                      成功 {progress.succeeded} / {progress.total}
                    </b>
                    <span>{progress.percent}%</span>
                    <div>
                      <i style={{ width: `${progress.percent}%` }} />
                    </div>
                    <span>失败 {progress.failed}</span>
                    <span>等待/处理中 {progress.pending}</span>
                  </div>
                  <div className="task-actions" aria-label="任务控制">
                    {canPause ? (
                      <button
                        type="button"
                        disabled={controlBusy !== null}
                        onClick={() => void runControl("pause")}
                      >
                        {controlBusy === "pause" ? "暂停中…" : "暂停"}
                      </button>
                    ) : null}
                    {canResume ? (
                      <button
                        type="button"
                        disabled={controlBusy !== null}
                        onClick={() => void runControl("resume")}
                      >
                        {controlBusy === "resume" ? "恢复中…" : "继续"}
                      </button>
                    ) : null}
                    {canStop ? (
                      <button
                        className="danger"
                        type="button"
                        disabled={controlBusy !== null}
                        onClick={() => void runControl("stop")}
                      >
                        {controlBusy === "stop" ? "停止中…" : "停止"}
                      </button>
                    ) : null}
                  </div>
                </header>

                {jobView?.groups.length ? (
                  <div className="result-folders">
                    {jobView.groups.map((group, groupIndex) => {
                      const succeeded = group.steps.filter(
                        (step) => step.status === "succeeded",
                      ).length;
                      return (
                        <section
                          className="result-folder"
                          key={group.id}
                          aria-labelledby={`scene-${groupIndex}`}
                        >
                          <header>
                            <div className="folder-toggle">
                              <span className="folder-icon" aria-hidden="true" />
                              <div>
                                <b id={`scene-${groupIndex}`}>{group.title}</b>
                                <small>
                                  来源：{group.sourceName} · 文件夹：{group.groupName}
                                </small>
                              </div>
                              <em>
                                {succeeded} / {group.steps.length} 成功
                              </em>
                              <i aria-hidden="true">⌄</i>
                            </div>
                          </header>

                          <div className="result-cards">
                            {group.steps.map((step, stepIndex) => {
                              const observable =
                                step.status === "succeeded" &&
                                step.previewState === "idle" &&
                                !step.previewUrl;
                              const previewStatus =
                                step.previewState === "loading"
                                  ? "正在加载预览"
                                  : step.previewState === "error"
                                    ? step.previewError ?? "预览加载失败"
                                    : step.previewState === "expired"
                                      ? step.previewError ?? "图片已过期"
                                      : step.status === "succeeded"
                                        ? "等待进入可见区域"
                                        : STEP_STATUS_LABELS[step.status] ??
                                          step.status;
                              return (
                                <article
                                  className="result-card"
                                  key={step.id}
                                  data-step-id={observable ? step.id : undefined}
                                >
                                  <div
                                    className={`result-art result-art-${stepIndex % 4}`}
                                  >
                                    {step.previewUrl ? (
                                      <img
                                        src={step.previewUrl}
                                        alt={`${group.title} ${step.label}`}
                                        decoding="async"
                                        style={{
                                          width: "100%",
                                          height: "100%",
                                          objectFit: "contain",
                                        }}
                                      />
                                    ) : (
                                      <span
                                        role="status"
                                        aria-live="polite"
                                        style={{
                                          position: "absolute",
                                          inset: 0,
                                          display: "grid",
                                          placeItems: "center",
                                          padding: "12px",
                                          color:
                                            step.previewState === "error" ||
                                            step.previewState === "expired" ||
                                            step.status === "failed"
                                              ? "#9c3f3f"
                                              : "#61717d",
                                          fontSize: "7px",
                                          textAlign: "center",
                                        }}
                                      >
                                        {previewStatus}
                                      </span>
                                    )}
                                    <em>{step.label}</em>
                                  </div>
                                  <div className="result-meta">
                                    <span>
                                      {String(stepIndex + 1).padStart(2, "0")}
                                    </span>
                                    <div>
                                      <b>{step.outputName}</b>
                                      <small>
                                        {STEP_STATUS_LABELS[step.status] ??
                                          step.status}
                                        {step.previewState !== "idle" &&
                                        step.status === "succeeded"
                                          ? ` · ${previewStatus}`
                                          : ""}
                                      </small>
                                    </div>
                                    {step.previewState === "error" ||
                                    step.previewState === "expired" ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          requestPreview(step.id, true)
                                        }
                                        aria-label={`重试 ${group.title} ${step.label} 预览`}
                                      >
                                        重试
                                      </button>
                                    ) : (
                                      <span aria-hidden="true" />
                                    )}
                                  </div>
                                </article>
                              );
                            })}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                ) : (
                  <div className="task-empty" role="status" aria-live="polite">
                    {activeJobId
                      ? jobLoading
                        ? "正在读取任务步骤…"
                        : "此任务暂时没有可显示的步骤"
                      : tasksLoading
                        ? "正在读取任务列表…"
                        : "没有可显示的沙发批处理任务"}
                  </div>
                )}
              </section>
            </div>
          </div>
        </main>
      </section>

      <div className="desktop-guard">
        <b>请使用桌面浏览器</b>
        <span>实时结果工作台需要至少 1100px 的可用宽度。</span>
      </div>
    </div>
  );
}
