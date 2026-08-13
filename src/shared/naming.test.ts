import { describe, expect, it } from "vitest";
import {
  buildScenePlan,
  naturalCompare,
  safeGroupName,
  successfulResumeKey,
} from "./naming";

describe("naturalCompare", () => {
  it("orders numeric file names naturally without renumbering", () => {
    const files = ["10.png", "2.png", "001.png", "客厅 3.jpg"];
    expect(files.sort(naturalCompare)).toEqual(["001.png", "2.png", "10.png", "客厅 3.jpg"]);
  });
});

describe("safeGroupName", () => {
  it("preserves Chinese and spaces while replacing Windows-invalid characters", () => {
    expect(safeGroupName("客厅 A:展示?.jpg")).toBe("客厅 A_展示_");
  });
});

describe("buildScenePlan", () => {
  it("builds replacement, front, side, and wide outputs without a close output", () => {
    const plan = buildScenePlan("001.png", false);
    expect(plan.map((step) => step.kind)).toEqual([
      "replace",
      "front",
      "side",
      "wide",
    ]);
    expect(plan.map((step) => step.outputName)).toEqual([
      "001_00_替换基础图.png",
      "001_01_正面.png",
      "001_02_侧面.png",
      "001_04_远景.png",
    ]);
    expect(plan[0].formalOutputName).toBeUndefined();
  });

  it("names a retained replacement as the zero image", () => {
    expect(buildScenePlan("客厅A.jpg", true)[0].formalOutputName).toBe(
      "客厅A_00_替换基础图.png",
    );
  });
});

describe("successfulResumeKey", () => {
  it("is stable for a source name and angle", () => {
    expect(successfulResumeKey("A125.jpg", "close")).toBe("A125.jpg::close");
  });
});
