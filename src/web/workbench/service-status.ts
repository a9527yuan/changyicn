export type BridgeStatus = {
  online: boolean;
  lastHeartbeat: string | null;
  models: string[];
};

function isBridgeStatus(value: unknown): value is BridgeStatus {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.online === "boolean"
    && (candidate.lastHeartbeat === null || typeof candidate.lastHeartbeat === "string")
    && Array.isArray(candidate.models)
    && candidate.models.every((model) => typeof model === "string");
}

export async function getBridgeStatus(signal?: AbortSignal): Promise<BridgeStatus> {
  const response = await fetch("/api/bridge/status", {
    credentials: "include",
    signal,
  });
  if (!response.ok) throw new Error(`桥接状态请求失败：HTTP ${response.status}`);
  const value: unknown = await response.json();
  if (!isBridgeStatus(value)) throw new Error("桥接状态响应无效");
  return value;
}
