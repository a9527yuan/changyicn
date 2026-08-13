import { describe, expect, it } from "vitest";
import {
  availableRatios,
  resolveImageMode,
  validateImageDraft,
  resolveRequestedRatio,
} from "./image-task";

const baseDraft = {
  prompt: "一张暖色调的客厅效果图",
  references: [] as File[],
  ratio: "auto" as const,
  count: 1,
  model: "gpt-image-2",
};

describe("resolveImageMode", () => {
  it("uses generation when there are no reference images", () => {
    expect(resolveImageMode([])).toBe("generation");
  });

  it("uses reference editing when a reference image is present", () => {
    expect(resolveImageMode([new File(["x"], "ref.png", { type: "image/png" })])).toBe(
      "reference_edit",
    );
  });
});

describe("availableRatios", () => {
  it("does not offer source ratio without references", () => {
    expect(availableRatios([])).not.toContain("source");
  });

  it("offers source ratio when references are present", () => {
    const reference = new File(["x"], "ref.webp", { type: "image/webp" });
    expect(availableRatios([reference])).toContain("source");
  });
});

describe("validateImageDraft", () => {
  it("rejects an empty or whitespace-only prompt", () => {
    expect(validateImageDraft({ ...baseDraft, prompt: "  \n " })).toEqual({
      ok: false,
      message: "请输入生图提示词",
    });
  });

  it("rejects unsupported reference formats", () => {
    const reference = new File(["x"], "ref.gif", { type: "image/gif" });
    expect(validateImageDraft({ ...baseDraft, references: [reference] }).ok).toBe(false);
  });

  it("rejects reference images larger than 25 MiB", () => {
    const reference = new File([new Uint8Array(25 * 1024 * 1024 + 1)], "large.png", {
      type: "image/png",
    });
    expect(validateImageDraft({ ...baseDraft, references: [reference] }).ok).toBe(false);
  });

  it("rejects source ratio without a reference", () => {
    expect(validateImageDraft({ ...baseDraft, ratio: "source" }).ok).toBe(false);
  });

  it("accepts a valid prompt-only draft", () => {
    expect(validateImageDraft(baseDraft)).toEqual({ ok: true });
  });
});

describe("resolveRequestedRatio", () => {
  it("defaults ordinary prompts to auto", () => {
    expect(resolveRequestedRatio("一张舒适的客厅效果图")).toBe("auto");
  });
  it("only honors explicit orientation or ratio requests", () => {
    expect(resolveRequestedRatio("请生成横图 16:9")).toBe("landscape");
    expect(resolveRequestedRatio("竖版海报 9:16")).toBe("portrait");
    expect(resolveRequestedRatio("正方形 1:1")).toBe("square");
  });
  it("ignores negated ratios and uses the last positive explicit request", () => {
    expect(resolveRequestedRatio("不要横图，做竖图")).toBe("portrait");
    expect(resolveRequestedRatio("避免16:9，也不应landscape")).toBe("auto");
    expect(resolveRequestedRatio("先做横版，最后改成正方形")).toBe("square");
  });
});



