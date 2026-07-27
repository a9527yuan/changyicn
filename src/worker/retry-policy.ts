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
  const retryLimit = transient ? 3 : 1;
  if (input.retryCount >= retryLimit) return { retryable: false, delayMs: null };

  const base = transient ? [30_000, 60_000, 120_000][Math.min(input.retryCount, 2)] : 30_000;
  const random = Math.min(1, Math.max(0, input.random ?? Math.random()));
  return { retryable: true, delayMs: Math.round(base * (0.8 + random * 0.4)) };
}
