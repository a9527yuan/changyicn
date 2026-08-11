export type BridgeMode = "single" | "dual" | "triple" | "single_protection" | "dual_protection" | "auth_blocked";

export type BridgeRuntime = {
  mode: BridgeMode;
  maxWorkers: 1 | 2 | 3;
  activeWorkers: number;
  degradedUntil: string | null;
  degradeReason: string | null;
  authBlocked: boolean;
};

const legacyRuntime: BridgeRuntime = {
  mode: "single",
  maxWorkers: 1,
  activeWorkers: 0,
  degradedUntil: null,
  degradeReason: null,
  authBlocked: false,
};

export function parseBridgeRuntime(value: Record<string, unknown>): BridgeRuntime | null {
  const runtimeKeys = ["mode", "maxWorkers", "activeWorkers", "degradedUntil", "degradeReason", "authBlocked"];
  if (runtimeKeys.every((key) => value[key] === undefined)) return legacyRuntime;

  const modes = new Set<unknown>(["single", "dual", "triple", "single_protection", "dual_protection", "auth_blocked"]);
  if (!modes.has(value.mode)) return null;
  if (value.maxWorkers !== 1 && value.maxWorkers !== 2 && value.maxWorkers !== 3) return null;
  if (!Number.isInteger(value.activeWorkers) || Number(value.activeWorkers) < 0 || Number(value.activeWorkers) > value.maxWorkers) return null;
  if (value.degradedUntil !== null && typeof value.degradedUntil !== "string") return null;
  if (value.degradeReason !== null && (typeof value.degradeReason !== "string" || value.degradeReason.length > 256)) return null;
  if (typeof value.authBlocked !== "boolean") return null;

  return {
    mode: value.mode as BridgeMode,
    maxWorkers: value.maxWorkers,
    activeWorkers: Number(value.activeWorkers),
    degradedUntil: value.degradedUntil as string | null,
    degradeReason: value.degradeReason as string | null,
    authBlocked: value.authBlocked,
  };
}
