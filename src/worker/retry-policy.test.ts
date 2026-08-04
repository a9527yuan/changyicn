import { describe, expect, it } from "vitest";
import { bridgeRetryDecision } from "./retry-policy";

describe("bridgeRetryDecision", () => {
  it.each([401, 403])("never retries authentication HTTP %s", (status) => {
    expect(bridgeRetryDecision({ status, errorKind: "authentication", retryCount: 0, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it.each([408, 429, 500, 502, 503, 504])("retries recoverable HTTP %s four times with exponential backoff", (status) => {
    const errorKind = status === 429 ? "rate_limit" : "upstream";
    expect([0, 1, 2, 3].map((retryCount) => bridgeRetryDecision({ status, errorKind, retryCount, random: 0.5 })))
      .toEqual([
        { retryable: true, delayMs: 30_000 },
        { retryable: true, delayMs: 60_000 },
        { retryable: true, delayMs: 120_000 },
        { retryable: true, delayMs: 240_000 },
      ]);
    expect(bridgeRetryDecision({ status, errorKind, retryCount: 4, random: 0.5 }))
      .toEqual({ retryable: true, delayMs: 480_000 });
  });

  it.each([4, 20, 100])("keeps transient work retryable at retry count %s with capped backoff", (retryCount) => {
    const decision = bridgeRetryDecision({ status: 503, errorKind: "upstream", retryCount, random: 0.5 });
    expect(decision.retryable).toBe(true);
    expect(decision.delayMs).toBeLessThanOrEqual(1_800_000);
  });

  it("does not retry an unclassified local failure", () => {
    expect(bridgeRetryDecision({ retryCount: 0, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it("keeps jitter within twenty percent", () => {
    expect(bridgeRetryDecision({ status: 429, errorKind: "rate_limit", retryCount: 0, random: 0 }).delayMs).toBe(24_000);
    expect(bridgeRetryDecision({ status: 429, errorKind: "rate_limit", retryCount: 0, random: 1 }).delayMs).toBe(36_000);
    expect(bridgeRetryDecision({ status: 500, errorKind: "upstream", retryCount: 3, random: 0 }).delayMs).toBe(192_000);
    expect(bridgeRetryDecision({ status: 500, errorKind: "upstream", retryCount: 3, random: 1 }).delayMs).toBe(288_000);
  });
});
