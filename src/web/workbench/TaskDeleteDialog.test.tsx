import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskDeleteDialog } from "./TaskDeleteDialog";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TaskDeleteDialog", () => {
  it("explains permanent website deletion and confirms explicitly", () => {
    const onConfirm = vi.fn();
    render(<TaskDeleteDialog count={3} busy={false} onCancel={vi.fn()} onConfirm={onConfirm} />);

    expect(screen.getByRole("dialog", { name: "彻底删除 3 个任务？" })).toBeInTheDocument();
    expect(screen.getByText(/电脑中的原图不会删除/)).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("closes on cancel or Escape without deleting", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const view = render(<TaskDeleteDialog count={1} busy={false} onCancel={onCancel} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    view.rerender(<TaskDeleteDialog count={1} busy={false} onCancel={onCancel} onConfirm={onConfirm} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
