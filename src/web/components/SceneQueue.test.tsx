import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SceneQueue } from "./SceneQueue";

const files = [new File(["a"], "a.png"), new File(["b"], "b.png"), new File(["c"], "c.png")];

describe("SceneQueue", () => {
  afterEach(cleanup);

  it("supports drag and keyboard ordering with stable numbering", () => {
    const onChange = vi.fn();
    render(<SceneQueue scenes={files} locked={false} onChange={onChange} />);
    fireEvent.dragStart(screen.getByTestId("scene-2"));
    fireEvent.drop(screen.getByTestId("scene-0"));
    expect(onChange).toHaveBeenCalledWith([files[2], files[0], files[1]]);
    fireEvent.click(screen.getByRole("button", { name: "上移 b.png" }));
    expect(onChange).toHaveBeenCalledWith([files[1], files[0], files[2]]);
    expect(screen.getByText("01")).toBeInTheDocument();
    expect(screen.getByText("03")).toBeInTheDocument();
  });

  it("deletes before confirmation and locks controls after confirmation", () => {
    const onChange = vi.fn();
    const { rerender } = render(<SceneQueue scenes={files} locked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "删除 b.png" }));
    expect(onChange).toHaveBeenCalledWith([files[0], files[2]]);
    rerender(<SceneQueue scenes={files} locked onChange={onChange} />);
    expect(screen.getByRole("button", { name: "删除 b.png" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下移 a.png" })).toBeDisabled();
  });
});

