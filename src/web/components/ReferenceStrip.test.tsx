import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReferenceStrip } from "./ReferenceStrip";

const files = [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.png", { type: "image/png" })];

describe("ReferenceStrip", () => {
  afterEach(cleanup);

  it("adds multiple files and marks the first as main reference", () => {
    const onAdd = vi.fn();
    render(<ReferenceStrip files={files} onAdd={onAdd} onReorder={() => undefined} onRemove={() => undefined} onClear={() => undefined} />);
    expect(screen.getByText("主参考")).toBeInTheDocument();
    expect(screen.getByText("01")).toBeInTheDocument();
    expect(screen.getByText("02")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("添加参考图"), { target: { files } });
    expect(onAdd).toHaveBeenCalledWith(files);
  });

  it("supports drag and keyboard reorder alternatives", () => {
    const onReorder = vi.fn();
    render(<ReferenceStrip files={files} onAdd={() => undefined} onReorder={onReorder} onRemove={() => undefined} onClear={() => undefined} />);
    const second = screen.getByTestId("reference-1");
    fireEvent.dragStart(second);
    fireEvent.drop(screen.getByTestId("reference-0"));
    expect(onReorder).toHaveBeenCalledWith(1, 0);
    fireEvent.click(screen.getByRole("button", { name: "将 b.png 前移" }));
    expect(onReorder).toHaveBeenCalledWith(1, 0);
  });

  it("removes one file and clears all", () => {
    const onRemove = vi.fn(); const onClear = vi.fn();
    render(<ReferenceStrip files={files} onAdd={() => undefined} onReorder={() => undefined} onRemove={onRemove} onClear={onClear} />);
    fireEvent.click(screen.getByRole("button", { name: "删除 a.png" }));
    expect(onRemove).toHaveBeenCalledWith(0);
    fireEvent.click(screen.getByRole("button", { name: "全部清空" }));
    expect(onClear).toHaveBeenCalled();
  });
});

