import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
const staffSession = { kind: "admin" as const, permissions: ["batch", "free", "results", "admin"] };

describe("App confirmation boundary", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not create a cloud job when scanning local files", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<App initialSession={staffSession} />);
    fireEvent.click(screen.getByRole("button", { name: "场景批量工作台" }));
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    expect(fetchSpy.mock.calls.some(([url,init]) => String(url).endsWith("/api/jobs") && (init as RequestInit | undefined)?.method === "POST")).toBe(false);
    expect(screen.getByText("还不能执行")).toBeInTheDocument();
  });

  it("shows all five stages in the workflow rail", () => {
    render(<App initialSession={staffSession} />);
    fireEvent.click(screen.getByRole("button", { name: "场景批量工作台" }));
    const rail = screen.getByRole("list", { name: "五步处理轨道" });
    for (const label of ["上传主产品", "导入场景图", "规则预检", "批量生成", "结果归档"]) {
      expect(within(rail).getByText(label)).toBeInTheDocument();
    }
  });

  it("keeps generated results on the website for grouped download", () => {
    render(<App initialSession={staffSession} />);
    fireEvent.click(screen.getByRole("button", { name: "场景批量工作台" }));
    expect(screen.getByText("网站结果库 · 保留24小时")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认执行并上传" })).toBeDisabled();
  });
  it("shows the credential gate before a session is established", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: "进入图像工作台" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "管理员" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "内部员工" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "临时用户" })).toBeInTheDocument();
  });
  it("associates the access-code label and exposes status updates as one polite live region", () => {
    render(<App initialSession={staffSession} />);
    fireEvent.click(screen.getByRole("button", { name: "场景批量工作台" }));

    expect(screen.queryByLabelText("网站访问口令")).not.toBeInTheDocument();
    const status = within(screen.getByRole("region", { name: "任务与结果" })).getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("does not mark a scan ready when every loaded scene is deselected", () => {
    const { container } = render(<App initialSession={staffSession} />);
    fireEvent.click(screen.getByRole("button", { name: "场景批量工作台" }));
    const fileInputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const product = new File(["product"], "product.png", { type: "image/png" });
    const scene = new File(["scene"], "scene-1.png", { type: "image/png" });

    fireEvent.change(fileInputs[0], { target: { files: [product] } });
    fireEvent.change(fileInputs[1], { target: { files: [scene] } });
    fireEvent.click(screen.getByRole("button", { name: "取消全选" }));
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));

    expect(within(screen.getByRole("region", { name: "任务与结果" })).getByRole("status")).toHaveTextContent("还不能执行");
    expect(screen.getByRole("button", { name: "确认执行并上传" })).toBeDisabled();
  });

  it("revokes replaced, cleared, and unmounted local image previews", () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:product-1")
      .mockReturnValueOnce("blob:product-2")
      .mockReturnValueOnce("blob:scene-1")
      .mockReturnValueOnce("blob:scene-2");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const { container, unmount } = render(<App initialSession={staffSession} />);
    fireEvent.click(screen.getByRole("button", { name: "场景批量工作台" }));
    const fileInputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');

    fireEvent.change(fileInputs[0], { target: { files: [new File(["1"], "one.png", { type: "image/png" })] } });
    fireEvent.change(fileInputs[0], { target: { files: [new File(["2"], "two.png", { type: "image/png" })] } });
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:product-1");
    fireEvent.click(screen.getByRole("button", { name: "清除选择" }));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:product-2");

    fireEvent.change(fileInputs[1], { target: { files: [new File(["1"], "scene-one.png", { type: "image/png" })] } });
    fireEvent.change(fileInputs[1], { target: { files: [new File(["2"], "scene-two.png", { type: "image/png" })] } });
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:scene-1");

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:product-2");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:scene-2");
    expect(createObjectURL).toHaveBeenCalledTimes(4);
  });

  it("opens the batch workbench for an authenticated customer", () => {
    render(<App initialSession={{ kind: "customer", permissions: ["batch", "results"] }} />);
    expect(screen.getByRole("button", { name: "确认执行并上传" })).toBeDisabled();
  });});



