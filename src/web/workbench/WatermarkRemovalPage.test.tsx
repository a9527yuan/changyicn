import { describe, expect, it } from "vitest";
import { validateWatermarkFiles } from "./WatermarkRemovalPage";

function file(name: string, type = "image/jpeg", size = 3) {
  return new File([new Uint8Array(size)], name, { type });
}

describe("watermark upload validation", () => {
  it("accepts up to 200 supported images", () => {
    expect(validateWatermarkFiles(Array.from({ length: 200 }, (_, index) => file(`${index}.jpg`)))).toEqual({ ok: true });
  });

  it("rejects 201 files, unsupported formats, and files above 25 MiB", () => {
    expect(validateWatermarkFiles(Array.from({ length: 201 }, (_, index) => file(`${index}.jpg`)))).toMatchObject({ ok: false, code: "too-many-files" });
    expect(validateWatermarkFiles([file("a.gif", "image/gif")])).toMatchObject({ ok: false, code: "unsupported-type" });
    expect(validateWatermarkFiles([file("huge.jpg", "image/jpeg", 25 * 1024 * 1024 + 1)])).toMatchObject({ ok: false, code: "file-too-large" });
  });
});
