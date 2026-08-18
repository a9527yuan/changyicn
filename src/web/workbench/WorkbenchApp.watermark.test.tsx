import { describe, expect, it } from "vitest";
import appSource from "./WorkbenchApp.tsx?raw";
import { routeFromHash } from "./WorkbenchApp";

describe("watermark workbench navigation", () => {
  it("routes the watermark hash to the dedicated page", () => {
    expect(routeFromHash("#/watermark")).toEqual({ page: "watermark" });
  });

  it("shows the approved three labels and no free-generation entry", () => {
    expect(appSource).toContain("批量替换");
    expect(appSource).toContain("自动去水印");
    expect(appSource).toContain("任务结果");
    expect(appSource).not.toContain(">自由生图<");
  });
});
