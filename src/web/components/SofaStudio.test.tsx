import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SofaStudio, type PipelineApiFactory } from "./SofaStudio";

describe("SofaStudio", () => {
  it("does not ask for the website credential again after login", () => {
    render(<SofaStudio initialCode="authenticated" />);
    expect(screen.queryByLabelText("网站访问口令")).not.toBeInTheDocument();
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("restores a running server job after refresh and blocks duplicate submission", async () => {
    const running = {
      id: "job-running",
      taskType: "sofa_pipeline" as const,
      createdAt: "2026-07-24T01:00:00.000Z",
      expiresAt: "2026-07-25T01:00:00.000Z",
      expired: false,
      status: "running",
      outputs: [],
    };
    const listResults = vi.fn().mockResolvedValue([running]);
    const status = vi.fn().mockResolvedValue({ job: { status: "running" }, steps: [] });
    const api = {
      createJob: vi.fn(),
      upload: vi.fn(),
      confirm: vi.fn(),
      listResults,
      status,
    };
    const { container } = render(<SofaStudio apiFactory={() => api} initialCode="owner" />);

    await waitFor(() => expect(listResults).toHaveBeenCalledWith("sofa"));
    await waitFor(() => expect(status).toHaveBeenCalledWith("job-running"));
    expect(screen.getByText("job-running")).toBeInTheDocument();

    const [productInput, sceneInput] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    fireEvent.change(productInput, { target: { files: [new File(["p"], "product.png", { type: "image/png" })] } });
    fireEvent.change(sceneInput, { target: { files: [new File(["s"], "scene.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));

    expect(screen.getByRole("button", { name: "确认执行并上传" })).toBeDisabled();
    expect(api.createJob).not.toHaveBeenCalled();
  });

  it("presents locked product, strict rules, scene summary, and bottom action bar", () => {
    render(<SofaStudio />);
    expect(screen.getByRole("region", { name: "锁定主产品" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "严格替换规则" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "场景队列" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "批量生成操作栏" })).toBeInTheDocument();
    expect(screen.getByText(/共 4 张/)).toBeInTheDocument();
  });

  it("keeps confirmation disabled before preflight", () => {
    render(<SofaStudio />);
    expect(screen.getByRole("button", { name: "确认执行并上传" })).toBeDisabled();
  });

  it("shows exactly five status-capable process steps", () => {
    render(<SofaStudio />);
    const rail = screen.getByRole("list", { name: "五步处理轨道" });
    expect(within(rail).getAllByRole("listitem")).toHaveLength(5);
    for (const label of ["上传主产品", "导入场景图", "规则预检", "批量生成", "结果归档"]) {
      expect(within(rail).getByText(label)).toBeInTheDocument();
    }
  });

  it("does not create an API client while scanning local files", () => {
    const apiFactory = vi.fn() as PipelineApiFactory;
    const { container } = render(<SofaStudio apiFactory={apiFactory} />);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    fireEvent.change(inputs[0], { target: { files: [new File(["p"], "product.png", { type: "image/png" })] } });
    fireEvent.change(inputs[1], { target: { files: [new File(["s"], "scene-2.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    expect(apiFactory).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("清单已生成");
  });
  it("downloads each successful asset from a result group", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    render(<SofaStudio resultGroups={[{ sceneName: "客厅.png", steps: [
      { id: "step-front", kind: "front", label: "正面", status: "succeeded", downloadUrl: "/result-01.png" },
      { id: "step-left45", kind: "left45", label: "左前45°", status: "failed", downloadUrl: "/failed-02.png" },
      { id: "step-right45", kind: "right45", label: "右前45°", status: "succeeded", downloadUrl: "/result-03.png" },
    ] }]} />);

    fireEvent.click(screen.getByRole("button", { name: "整组下载 客厅.png" }));

    expect(click).toHaveBeenCalledTimes(2);
  });
  it("resets file controls so the same product and folder can be selected again", () => {
    const { container } = render(<SofaStudio />);
    const [productInput, sceneInput] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    Object.defineProperty(productInput, "value", { configurable: true, writable: true, value: "C:\\fakepath\\product.png" });
    fireEvent.change(productInput, { target: { files: [new File(["p"], "product.png", { type: "image/png" })] } });
    expect(productInput.value).toBe("");
    Object.defineProperty(sceneInput, "value", { configurable: true, writable: true, value: "C:\\fakepath\\folder" });
    fireEvent.change(sceneInput, { target: { files: [new File(["s"], "scene.png", { type: "image/png" })] } });
    expect(sceneInput.value).toBe("");
    productInput.value = "C:\\fakepath\\product.png";
    fireEvent.click(screen.getByRole("button", { name: "清除选择" }));
    expect(productInput.value).toBe("");
  });

  it("keeps nested same-name files distinct and blocks ambiguous preflight", () => {
    const { container } = render(<SofaStudio />);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const product = new File(["p"], "product.png", { type: "image/png" });
    const first = new File(["1"], "room.png", { type: "image/png" });
    const second = new File(["2"], "room.png", { type: "image/png" });
    Object.defineProperty(first, "webkitRelativePath", { value: "floor-1/room.png" });
    Object.defineProperty(second, "webkitRelativePath", { value: "floor-2/room.png" });
    fireEvent.change(inputs[0], { target: { files: [product] } });
    fireEvent.change(inputs[1], { target: { files: [first, second] } });
    expect(screen.getAllByRole("checkbox", { name: "选择 room.png" })).toHaveLength(2);
    expect(screen.getByText("floor-1/room.png")).toBeInTheDocument();
    expect(screen.getByText("floor-2/room.png")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    expect(screen.getByRole("status")).toHaveTextContent("存在同名场景文件");
    expect(screen.getByRole("button", { name: "确认执行并上传" })).toBeDisabled();
  });

  it("lazy-loads and asynchronously decodes scene previews", () => {
    const { container } = render(<SofaStudio />);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    fireEvent.change(inputs[1], { target: { files: [new File(["s"], "scene.png", { type: "image/png" })] } });
    const image = container.querySelector(".scene-list img");
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("decoding", "async");
  });
  it("polls a confirmed job and exposes authenticated grouped Blob results", async () => {
    const status = vi.fn().mockResolvedValue({ job: { status: "completed" }, steps: [{ id: "step-front", kind: "front", status: "succeeded", source_name: "客厅.png", group_name: "客厅" }] });
    const fetchResult = vi.fn().mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    const api = { createJob: vi.fn().mockResolvedValue({ id: "job-1", status: "draft", sceneCount: 1, scenes: [{ id: "scene-1", sourceName: "客厅.png" }] }), upload: vi.fn().mockResolvedValue(undefined), confirm: vi.fn().mockResolvedValue(undefined), status, fetchResult };
    const { container } = render(<SofaStudio apiFactory={() => api} initialCode="owner" />);
    const [productInput, sceneInput] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    fireEvent.change(productInput, { target: { files: [new File(["p"], "product.png", { type: "image/png" })] } });
    fireEvent.change(sceneInput, { target: { files: [new File(["s"], "客厅.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行并上传" }));
    await waitFor(() => expect(status).toHaveBeenCalledWith("job-1"));
    await waitFor(() => expect(fetchResult).toHaveBeenCalledWith("job-1", "step-front"));
    expect(screen.getByRole("group", { name: "客厅.png" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "下载 正面" })).toHaveAttribute("href", expect.stringMatching(/^blob:/));
  });

  it("keeps visible results stable across equivalent polls and updates visible status changes", async () => {
    const pending = { job: { status: "running" }, steps: [{ id: "step-front", kind: "front", status: "pending", source_name: "客厅.png" }] };
    const pendingWithHiddenError = { job: { status: "running" }, steps: [{ id: "step-front", kind: "front", status: "pending", error: "internal diagnostic", source_name: "客厅.png" }] };
    const succeeded = { job: { status: "running" }, steps: [{ id: "step-front", kind: "front", status: "succeeded", source_name: "客厅.png" }] };
    const status = vi.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce(pendingWithHiddenError).mockResolvedValueOnce(succeeded);
    const api = { createJob: vi.fn().mockResolvedValue({ id: "job-1", status: "draft", sceneCount: 1, scenes: [{ id: "scene-1", sourceName: "客厅.png" }] }), upload: vi.fn(), confirm: vi.fn(), status };
    let commits = 0;
    const { container } = render(<Profiler id="sofa-studio" onRender={() => { commits += 1; }}><SofaStudio apiFactory={() => api} initialCode="owner" /></Profiler>);
    const [productInput, sceneInput] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    fireEvent.change(productInput, { target: { files: [new File(["p"], "product.png", { type: "image/png" })] } });
    fireEvent.change(sceneInput, { target: { files: [new File(["s"], "客厅.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行并上传" }));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("pending")).toBeInTheDocument());
    const commitsAfterFirstPoll = commits;
    const visibleGroup = screen.getByRole("group", { name: "客厅.png" });
    const visibleMarkup = visibleGroup.innerHTML;

    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("正在读取任务结果…")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "客厅.png" })).toBe(visibleGroup);
    expect(visibleGroup.innerHTML).toBe(visibleMarkup);
    expect(commits).toBe(commitsAfterFirstPoll);

    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(3));
    expect(screen.getByText("succeeded")).toBeInTheDocument();
    expect(commits).toBeGreaterThan(commitsAfterFirstPoll);
  });
  it("ignores a result fetch that resolves after unmount", async () => {
    let resolveResult!: (blob: Blob) => void;
    const fetchResult = vi.fn(() => new Promise<Blob>((resolve) => { resolveResult = resolve; }));
    const status = vi.fn().mockResolvedValue({ job: { status: "completed" }, steps: [{ id: "step-front", kind: "front", status: "succeeded", source_name: "客厅.png" }] });
    const api = { createJob: vi.fn().mockResolvedValue({ id: "job-1", status: "draft", sceneCount: 1, scenes: [{ id: "scene-1", sourceName: "客厅.png" }] }), upload: vi.fn(), confirm: vi.fn(), status, fetchResult };
    const createUrl = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => blob instanceof File ? `blob:${blob.name}` : "blob:late-result");
    const { container, unmount } = render(<SofaStudio apiFactory={() => api} initialCode="owner" />);
    const [productInput, sceneInput] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    fireEvent.change(productInput, { target: { files: [new File(["p"], "product.png", { type: "image/png" })] } });
    fireEvent.change(sceneInput, { target: { files: [new File(["s"], "客厅.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行并上传" }));
    await waitFor(() => expect(fetchResult).toHaveBeenCalled());
    unmount();
    resolveResult(new Blob(["result"], { type: "image/png" }));
    await Promise.resolve(); await Promise.resolve();
    expect(createUrl.mock.results.map((call) => call.value)).not.toContain("blob:late-result");
  });

});



