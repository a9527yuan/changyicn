import { describe, expect, it } from "vitest";
import { buildPreflight, isSupportedImage, markDuplicates, moveItem } from "./preflight";

describe("preflight helpers", () => {
  it("accepts only the four requested image formats", () => {
    expect(["a.png", "b.JPG", "c.jpeg", "d.webp"].every(isSupportedImage)).toBe(true);
    expect(isSupportedImage("notes.txt")).toBe(false);
  });

  it("marks later matching hashes as duplicates", () => {
    expect(markDuplicates([
      { name: "1.png", hash: "aaa" },
      { name: "2.png", hash: "bbb" },
      { name: "3.png", hash: "aaa" },
    ])).toEqual([undefined, undefined, "1.png"]);
  });

  it("moves task items without changing their content", () => {
    expect(moveItem(["001", "002", "003"], 2, 0)).toEqual(["003", "001", "002"]);
  });

  it("reports exact calls and planned folders without doing I/O", () => {
    const result = buildPreflight(["001.png", "客厅A.jpg"]);
    expect(result).toMatchObject({ sceneCount: 2, folders: ["001", "客厅A"], replacementCalls: 2, angleCalls: 8, totalCalls: 10 });
    expect(result.files[0]).toHaveLength(4);
  });
});
