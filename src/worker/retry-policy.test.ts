import { describe, expect, it } from "vitest";
import { bridgeRetryDecision } from "./retry-policy";

describe("bridgeRetryDecision", () => {
  it.each([401, 403])("never retries authentication HTTP %s", (status) => {
    expect(bridgeRetryDecision({ status, errorKind: "authentication", retryCount: 0, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it.each([408, 429, 500, 502, 503, 504])("retries recoverable HTTP %s exactly once", (status) => {
    const errorKind = status === 429 ? "rate_limit" : "upstream";
    expect(bridgeRetryDecision({ status, errorKind, retryCount: 0, random: 0.5 }))
      .toEqual({ retryable: true, delayMs: 30_000 });
    expect(bridgeRetryDecision({ status, errorKind, retryCount: 1, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it("does not retry an unclassified local failure", () => {
    expect(bridgeRetryDecision({ status: null, errorKind: null, retryCount: 0, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it("keeps jitter within twenty percent", () => {
    expect(bridgeRetryDecision({ status: 429, errorKind: "rate_limit", retryCount: 0, random: 0 }).delayMs).toBe(24_000);
    expect(bridgeRetryDecision({ status: 429, errorKind: "rate_limit", retryCount: 0, random: 1 }).delayMs).toBe(36_000);
  });
});
