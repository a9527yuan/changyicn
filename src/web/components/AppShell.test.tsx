import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppShell, type Workspace } from "./AppShell";

describe("AppShell desktop navigation", () => {
  afterEach(cleanup);

  it("renders the three approved workspaces and desktop-only guard", () => {
    render(<AppShell workspace="sofa" onWorkspaceChange={() => undefined}><p>内容</p></AppShell>);

    expect(screen.getByRole("navigation", { name: "工作区导航" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "场景批量工作台" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "自由生图工作台" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结果库" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "工作台首页" })).not.toBeInTheDocument();
    expect(screen.getByText("请使用桌面浏览器")).toBeInTheDocument();
  });

  it("changes workspace without a page reload", () => {
    const onWorkspaceChange = vi.fn();
    render(<AppShell workspace="sofa" onWorkspaceChange={onWorkspaceChange}><p>内容</p></AppShell>);

    fireEvent.click(screen.getByRole("button", { name: "自由生图工作台" }));
    expect(onWorkspaceChange).toHaveBeenCalledWith("image" satisfies Workspace);
  });

  it("keeps the sidebar free of the removed brand, bridge, and help cards", () => {
    render(<AppShell workspace="sofa" onWorkspaceChange={() => undefined}><p>内容</p></AppShell>);
    expect(screen.queryByLabelText("长艺图像工作台")).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "本地桥接状态" })).not.toBeInTheDocument();
    expect(screen.queryByText("操作帮助")).not.toBeInTheDocument();
  });
});
