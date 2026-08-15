import { cleanup, fireEvent, render, screen } from "@testing-library/react";
// @ts-expect-error Vitest exposes this test-only Node API, while app typecheck omits Node globals.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuyerReviewTemplatePicker } from "./BuyerReviewTemplatePicker";

const workbenchCss = readFileSync("src/web/workbench/workbench.css", "utf8");

afterEach(cleanup);

describe("BuyerReviewTemplatePicker", () => {
  it("places the review dot before copy in the card grid", () => {
    expect(workbenchCss).toMatch(/\.wash-inputs \.buyer-review-template-dot\s*\{(?=[^}]*\bgrid-column:\s*1;)(?=[^}]*\bgrid-row:\s*1;)[^}]*\}/);
    expect(workbenchCss).toMatch(/\.wash-inputs \.buyer-review-template-copy\s*\{(?=[^}]*\bgrid-column:\s*2;)(?=[^}]*\bgrid-row:\s*1;)(?=[^}]*\bmin-width:\s*0;)[^}]*\}/);
  });

  it("renders four accessible review template radios with general selected", () => {
    render(<BuyerReviewTemplatePicker value="general" onChange={vi.fn()} />);

    expect(screen.getByRole("radio", { name: "通用" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "布艺" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "功能" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "皮艺" })).toBeInTheDocument();
  });

  it("explains that the imported private review library is used", () => {
    render(<BuyerReviewTemplatePicker value="general" onChange={vi.fn()} />);

    expect(screen.getByText("使用已导入的私有评价库")).toBeInTheDocument();
  });

  it("does not render the general review TXT upload control", () => {
    render(<BuyerReviewTemplatePicker value="general" onChange={vi.fn()} />);

    expect(screen.queryByLabelText("上传通用评价 TXT")).not.toBeInTheDocument();
  });

  it("changes to fabric when the fabric option is selected", () => {
    const onChange = vi.fn();
    render(<BuyerReviewTemplatePicker value="general" onChange={onChange} />);

    fireEvent.click(screen.getByRole("radio", { name: "布艺" }));
    expect(onChange).toHaveBeenCalledWith("fabric");
  });

  it("disables all four radios when disabled", () => {
    render(<BuyerReviewTemplatePicker value="general" onChange={vi.fn()} disabled />);

    for (const label of ["通用", "布艺", "功能", "皮艺"]) {
      expect(screen.getByRole("radio", { name: label })).toBeDisabled();
    }
  });
});