import { describe, expect, it } from "vitest";
import type { BridgeClaim, TaskKind, WatermarkRemovalClaim } from "./contracts";
import type { TaskStep } from "../web/workbench/types";

describe("watermark removal contracts", () => {
  it("exposes a discriminated bridge claim with private source metadata", () => {
    const kind: TaskKind = "watermark_removal";
    const claim: WatermarkRemovalClaim = {
      id: "step-1",
      jobId: "job-1",
      claimToken: "token",
      leaseUntil: "later",
      taskType: kind,
      logoAssetKey: "jobs/job-1/inputs/watermark/logo.png",
      sourceAssetKey: "jobs/job-1/inputs/watermark/scene-1",
      sourceName: "详情图01.jpg",
      sourceType: "image/jpeg",
      sourceWidth: 1200,
      sourceHeight: 1600,
      outputName: "详情图01.jpg",
    };
    const bridgeClaim: BridgeClaim = claim;
    expect(bridgeClaim.taskType).toBe("watermark_removal");
    expect(claim.logoAssetKey).toBe("jobs/job-1/inputs/watermark/logo.png");
  });

  it("exposes the optional watermark outcome on task steps", () => {
    const baseStep: TaskStep = {
      id: "step-1",
      outputName: "详情图01.jpg",
      kind: "replace",
      status: "succeeded",
      error: null,
    };
    const outcomes: TaskStep[] = [
      { ...baseStep, watermarkOutcome: "removed" },
      { ...baseStep, watermarkOutcome: "not_found" },
      { ...baseStep, watermarkOutcome: null },
      baseStep,
    ];
    expect(outcomes.map((step) => step.watermarkOutcome)).toEqual([
      "removed",
      "not_found",
      null,
      undefined,
    ]);
  });
});
