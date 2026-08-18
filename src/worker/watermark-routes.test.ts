import { describe, expect, it } from "vitest";
import routerSource from "./router.ts?raw";

describe("watermark removal worker routes", () => {
  it("defines an authenticated 200-image draft, upload, and confirm lifecycle", () => {
    expect(routerSource).toContain('const WATERMARK_MAX_FILES = 200');
    expect(routerSource).toContain('app.post("/api/watermark-jobs"');
    expect(routerSource).toContain('app.put("/api/watermark-jobs/:id/sources/:sceneId"');
    expect(routerSource).toContain('app.post("/api/watermark-jobs/:id/confirm"');
    expect(routerSource).toContain('workflow_type');
    expect(routerSource).toContain('"watermark_removal"');
  });

  it("returns a private watermark claim with source metadata", () => {
    expect(routerSource).toContain('taskType: "watermark_removal"');
    expect(routerSource).toContain('sourceAssetKey: step.source_asset_key');
    expect(routerSource).toContain('sourceType: step.source_type');
    expect(routerSource).toContain('sourceWidth: Number(step.source_width)');
    expect(routerSource).toContain('sourceHeight: Number(step.source_height)');
  });
});
