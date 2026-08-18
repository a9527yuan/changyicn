import css from "./ui-refresh.css?raw";
import { describe, expect, it } from "vitest";


describe("2026 workbench layout", () => {
  it("fills wide screens and covers legacy surfaces in dark mode", () => {
    expect(css).toContain("width:100%");
    expect(css).toContain(':root[data-theme="dark"] .wash-picker');
    expect(css).toContain(':root[data-theme="dark"] .wash-panel');
    expect(css).toContain("min-height:320px");
  });
  it("uses the preview two-column production layout", () => {
    expect(css).toContain(".wash-studio.is-embedded");
    expect(css).toContain("grid-template-columns:minmax(340px, 380px) minmax(0, 1fr)");
    expect(css).toContain(".wash-inputs + .wash-panel");
  });

  it("keeps results focused on the task list and large preview", () => {
    expect(css).toContain(".task-center > .results-heading");
    expect(css).toContain("display:none");
    expect(css).toContain("grid-template-columns:340px minmax(0, 1fr)!important");
  });
});






