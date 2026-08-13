type RetryInput = {
  status?: number;
  errorKind?: string;
  retryCount: number;
  random?: number;
};

const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const authKinds = new Set(["authentication", "auth"]);
const transientKinds = new Set(["upstream", "rate_limit"]);

export function bridgeRetryDecision(input: RetryInput): { retryable: boolean; delayMs: number | null } {
  const auth = input.status === 401 || input.status === 403 || authKinds.has(input.errorKind ?? "");
  if (auth) return { retryable: false, delayMs: null };

  const transient = transientStatuses.has(Number(input.status))
    || (input.status === undefined && transientKinds.has(input.errorKind ?? ""));
  if (!transient) {
    return { retryable: false, delayMs: null };
  }

  const random = Math.min(1, Math.max(0, input.random ?? Math.random()));
  const exponent = Math.min(6, Math.max(0, input.retryCount));
  const baseDelayMs = 30_000 * (2 ** exponent);
  const jitteredDelayMs = Math.round(baseDelayMs * (0.8 + random * 0.4));
  return { retryable: true, delayMs: Math.min(1_800_000, jitteredDelayMs) };
}
