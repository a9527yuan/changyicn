import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageDraft } from "../../shared/contracts";
import { FreeStudioPanel } from "./FreeStudioPanel";

const base: ImageDraft = { prompt: "", references: [], ratio: "auto", count: 1, model: "gpt-image-2" };

describe("FreeStudioPanel", () => {
  afterEach(cleanup);

  it("requires a prompt and toggles style chips", () => {
    const onChange = vi.fn();
    const { rerender } = render(<FreeStudioPanel draft={base} models={["gpt-image-2"]} onChange={onChange} onSubmit={() => undefined} />);
    expect(screen.getByRole("button", { name: "开始自由生图" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "自然光" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ prompt: "自然光" }));
    rerender(<FreeStudioPanel draft={{ ...base, prompt: "自然光" }} models={["gpt-image-2"]} onChange={onChange} onSubmit={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "自然光" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: "" }));
  });

  it("offers approved ratios and disables source ratio without references", () => {
    render(<FreeStudioPanel draft={{ ...base, prompt: "沙发" }} models={["gpt-image-2"]} onChange={() => undefined} onSubmit={() => undefined} />);
    expect(screen.getByRole("option", { name: "跟随参考图" })).toBeDisabled();
    for (const label of ["自动构图", "1:1 方形", "4:3 横向", "3:4 竖向", "16:9 宽屏", "跟随参考图"]) expect(screen.getByRole("option", { name: label })).toBeInTheDocument();
  });

  it("clamps count between one and eight and changes model", () => {
    const onChange = vi.fn();
    const { rerender } = render(<FreeStudioPanel draft={{ ...base, prompt: "沙发" }} models={["gpt-image-2", "flux"]} onChange={onChange} onSubmit={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "减少生成数量" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ count: 1 }));
    rerender(<FreeStudioPanel draft={{ ...base, prompt: "沙发", count: 8 }} models={["gpt-image-2", "flux"]} onChange={onChange} onSubmit={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "增加生成数量" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ count: 8 }));
    fireEvent.change(screen.getByLabelText("生成模型"), { target: { value: "flux" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ model: "flux" }));
  });

  it("submits a frozen draft payload", () => {
    const onSubmit = vi.fn(); const draft = { ...base, prompt: "现代客厅", count: 4 };
    render(<FreeStudioPanel draft={draft} models={["gpt-image-2"]} onChange={() => undefined} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "开始自由生图" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ prompt: "现代客厅", count: 4, references: [] }));
    expect(onSubmit.mock.calls[0][0]).not.toBe(draft);
  });
});

