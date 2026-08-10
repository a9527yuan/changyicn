export type BridgeMode = "single" | "dual" | "triple" | "single_protection" | "dual_protection" | "auth_blocked";

export type BridgeStatus = {
  online: boolean;
  lastHeartbeat: string | null;
  models: string[];
  mode: BridgeMode;
  maxWorkers: 1 | 2 | 3;
  activeWorkers: number;
  degradedUntil: string | null;
  degradeReason: string | null;
  authBlocked: boolean;
};

export function parseBridgeStatus(value: unknown): BridgeStatus {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("桥接状态响应无效");
  }
  const candidate = value as Record<string, unknown>;
  const validMode = candidate.mode === "single"
    || candidate.mode === "dual"
    || candidate.mode === "triple"
    || candidate.mode === "single_protection"
    || candidate.mode === "dual_protection"
    || candidate.mode === "auth_blocked";
  const validMaxWorkers = candidate.maxWorkers === 1 || candidate.maxWorkers === 2 || candidate.maxWorkers === 3;
  const validActiveWorkers = typeof candidate.activeWorkers === "number"
    && Number.isInteger(candidate.activeWorkers)
    && candidate.activeWorkers >= 0
    && validMaxWorkers
    && candidate.activeWorkers <= Number(candidate.maxWorkers);
  const validDegradeReason = candidate.degradeReason === null
    || (typeof candidate.degradeReason === "string" && candidate.degradeReason.length <= 256);

  if (typeof candidate.online !== "boolean"
    || (candidate.lastHeartbeat !== null && typeof candidate.lastHeartbeat !== "string")
    || !Array.isArray(candidate.models)
    || !candidate.models.every((model) => typeof model === "string")
    || !validMode
    || !validMaxWorkers
    || !validActiveWorkers
    || (candidate.degradedUntil !== null && typeof candidate.degradedUntil !== "string")
    || !validDegradeReason
    || typeof candidate.authBlocked !== "boolean") {
    throw new Error("桥接状态响应无效");
  }

  return candidate as BridgeStatus;
}

export async function getBridgeStatus(signal?: AbortSignal): Promise<BridgeStatus> {
  const response = await fetch("/api/bridge/status", {
    credentials: "include",
    signal,
  });
  if (!response.ok) throw new Error(`桥接状态请求失败：HTTP ${response.status}`);
  const value: unknown = await response.json();
  return parseBridgeStatus(value);
}
