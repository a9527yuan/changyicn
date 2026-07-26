import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/web/workbench/workbench.css", "utf8");

describe("GenerateStudio layout contract", () => {
  it("keeps the single-edit composer and reference uploader intentionally laid out", () => {
    expect(css).toMatch(/\.generate-prompt\s*\{[^}]*display:\s*grid/s);
    expect(css).toMatch(/\.generate-controls\s*\{[^}]*display:\s*grid/s);
    expect(css).toMatch(/\.generate-dropzone\s*\{[^}]*display:\s*grid/s);
    expect(css).toMatch(/\.generate-file-button input\s*\{[^}]*opacity:\s*0/s);
    expect(css).toMatch(/\.generate-reference-list\s*\{[^}]*display:\s*grid/s);
  });
});
