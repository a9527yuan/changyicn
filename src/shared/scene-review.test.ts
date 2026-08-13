import { describe, expect, it } from "vitest";
import {
  buildLocalSceneReview,
  formatSceneReviewTxt,
  normalizeReviewText,
} from "./scene-review";

describe("scene review text", () => {
  it("builds an immediate local review from the real scene name without invented service claims", () => {
    const text = buildLocalSceneReview({ sceneName: "奶油风客厅.png", taskName: "沙发洗图" });

    expect(text).toContain("奶油风客厅");
    expect(text).toContain("沙发");
    expect(text).not.toMatch(/物流|安装|售后|送货/);
  });

  it("formats the three fixed UTF-8 txt sections and keeps an empty manual section explicit", () => {
    expect(formatSceneReviewTxt({
      automaticText: "整体搭配自然。",
      promptSnapshot: "保持沙发主体不变",
      manualText: "",
    })).toBe([
      "【自动买家评价】",
      "整体搭配自然。",
      "",
      "【任务说明 / 提示词】",
      "保持沙发主体不变",
      "",
      "【手动补充】",
      "无",
    ].join("\n"));
  });

  it("trims review text and rejects values beyond the persisted limit", () => {
    expect(normalizeReviewText(" 颜色很耐看 \r\n", 20)).toBe("颜色很耐看");
    expect(() => normalizeReviewText("超".repeat(21), 20)).toThrow("review-text-too-long");
  });
});
