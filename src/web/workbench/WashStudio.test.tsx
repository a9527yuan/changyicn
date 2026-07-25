import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftStore, WashDraft } from "./draft-store";
import type { CreateBatchJobInput } from "./types";
import { WashStudio } from "./WashStudio";

const file = (name: string, bytes = name, type = name.endsWith(".webp") ? "image/webp" : name.endsWith(".png") ? "image/png" : "image/jpeg") =>
  new File([bytes], name, { type });

const inspectImage = vi.fn(async (input: File) => {
  if (input.name.includes("broken")) throw new Error("图片文件已损坏或无法解码");
  return input.name.includes("wide") ? { width: 1600, height: 900 } : { width: 800, height: 800 };
});

function memoryStore(initial: WashDraft | null = null): DraftStore & { save: ReturnType<typeof vi.fn> } {
  let value = initial;
  const save = vi.fn(async (draft: WashDraft) => { value = draft; });
  return {
    kind: "memory",
    load: vi.fn(async () => value),
    save,
    clear: vi.fn(async () => { value = null; }),
    cleanup: vi.fn(async () => undefined),
  };
}

function apiMock() {
  return {
    createBatchJob: vi.fn(async (_input: CreateBatchJobInput, _signal?: AbortSignal) => ({
      id: "job-1", status: "draft" as const, sceneCount: 2,
      scenes: [{ id: "remote-2", sourceName: "2.jpg" }, { id: "remote-10", sourceName: "10.jpg" }],
      references: [{ id: "support-1", position: 0, originalName: "structure.png" }],
    })),
    uploadBatchMain: vi.fn(async (_jobId: string, _body: Blob, _signal?: AbortSignal): Promise<void> => undefined),
    uploadBatchSupport: vi.fn(async (_jobId: string, _referenceId: string, _body: Blob, _signal?: AbortSignal): Promise<void> => undefined),
    uploadBatchScene: vi.fn(async (_jobId: string, _sceneId: string, _body: Blob, _signal?: AbortSignal): Promise<void> => undefined),
    confirmBatchJob: vi.fn(async () => ({ id: "job-1", status: "queued" as const })),
  };
}

async function choose(label: string, files: File[]) {
  fireEvent.change(screen.getByLabelText(label), { target: { files } });
  if (files.length) await screen.findByText(files[0].name);
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
beforeEach(() => {
  inspectImage.mockReset();
  inspectImage.mockImplementation(async (input: File) => {
    if (input.name.includes("broken")) throw new Error("图片文件已损坏或无法解码");
    return input.name.includes("wide") ? { width: 1600, height: 900 } : { width: 800, height: 800 };
  });
});

describe("WashStudio", () => {
  it("scans locally without API calls, sorts scenes naturally, and previews exactly five formal outputs", async () => {
    const api = apiMock();
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} />);

    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择场景图片", [file("10.jpg", "ten"), file("2.jpg", "two")]);
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));

    expect(api.createBatchJob).not.toHaveBeenCalled();
    const list = await screen.findByLabelText("场景清单");
    const names = within(list).getAllByTestId("scene-name").map((node) => node.textContent);
    expect(names).toEqual(["2.jpg", "10.jpg"]);
    const confirmation = screen.getByLabelText("执行确认");
    expect(within(confirmation).getByText("预计调用 10 次")).toBeInTheDocument();
    for (const label of ["替换基础", "正面", "左45", "右45", "远景"]) expect(within(confirmation).getByText(label)).toBeInTheDocument();
    expect(confirmation).not.toHaveTextContent("近景");
    expect(confirmation).not.toHaveTextContent("close");
  });

  it("rejects damaged files, SHA-256 duplicates, a product repeated as a scene, and excessive custom instructions", async () => {
    const api = apiMock();
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} />);

    await choose("选择主产品图片", [file("sofa.png", "same")]);
    fireEvent.change(screen.getByLabelText("选择场景图片"), { target: { files: [
      file("sofa-copy.jpg", "same"), file("2.jpg", "unique"), file("2-copy.jpg", "unique"), file("broken.png", "bad"),
    ] } });

    expect(await screen.findByText(/主产品不能同时作为场景/)).toBeInTheDocument();
    expect(screen.getByText(/已跳过重复图片/)).toBeInTheDocument();
    expect(screen.getByText(/图片文件已损坏或无法解码/)).toBeInTheDocument();
    expect(screen.getAllByTestId("scene-name").map((node) => node.textContent)).toEqual(["2.jpg"]);

    fireEvent.change(screen.getByLabelText("补充要求"), { target: { value: "x".repeat(1201) } });
    expect(screen.getByText("补充要求最多 1200 字")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "扫描并预览" })).toBeDisabled();
    expect(api.createBatchJob).not.toHaveBeenCalled();
  });

  it("submits the strict payload only after confirmation and caps support and scene uploads at two", async () => {
    const api = apiMock();
    const onOpenTask = vi.fn();
    let active = 0;
    let peak = 0;
    const upload = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    };
    const supportUpload = vi.fn(upload);
    const sceneUpload = vi.fn(upload);
    api.uploadBatchSupport = supportUpload;
    api.uploadBatchScene = sceneUpload;
    api.createBatchJob.mockResolvedValue({
      id: "job-1", status: "draft", sceneCount: 4,
      scenes: ["1.jpg", "2.jpg", "3.jpg", "4.jpg"].map((sourceName, index) => ({ id: `scene-${index}`, sourceName })),
      references: ["a.png", "b.png", "c.png", "d.png"].map((originalName, position) => ({ id: `support-${position}`, originalName, position })),
    });
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} onOpenTask={onOpenTask} />);

    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择结构参考图", [file("a.png"), file("b.png"), file("c.png"), file("d.png")]);
    await choose("选择场景图片", [file("4.jpg"), file("2.jpg"), file("1.jpg"), file("3.jpg")]);
    fireEvent.change(screen.getByLabelText("任务名称"), { target: { value: " 客厅批次 " } });
    fireEvent.change(screen.getByLabelText("补充要求"), { target: { value: " 保持木扶手 " } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    expect(api.createBatchJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledWith("job-1", expect.any(AbortSignal)));
    expect(api.createBatchJob).toHaveBeenCalledTimes(1);
    expect(api.createBatchJob).toHaveBeenCalledWith({
      scenes: ["1.jpg", "2.jpg", "3.jpg", "4.jpg"],
      keepReplacement: true,
      submitKey: expect.stringMatching(/^wash-/),
      displayName: "客厅批次",
      customInstructions: "保持木扶手",
      supportReferences: ["a.png", "b.png", "c.png", "d.png"],
      conflictStrategy: "resume",
    }, expect.any(AbortSignal));
    expect(api.uploadBatchMain).toHaveBeenCalledTimes(1);
    expect(api.uploadBatchSupport).toHaveBeenCalledTimes(4);
    expect(api.uploadBatchScene).toHaveBeenCalledTimes(4);
    expect(peak).toBe(2);
    expect(onOpenTask).toHaveBeenCalledWith("job-1");
  });

  it("restores a created draft and retries only missing uploads without creating another job", async () => {
    const now = Date.now();
    const asset = (name: string, uploadStatus: "uploaded" | "failed", remoteId: string) => ({
      localId: name, blob: file(name), name, type: file(name).type, size: file(name).size,
      width: 800, height: 800, hash: name, selected: true, uploadStatus, remoteId,
    });
    const draft: WashDraft = {
      id: "active", displayName: "恢复批次", customInstructions: "", submitKey: "wash-stable", jobId: "job-existing", confirmed: false, updatedAt: now,
      product: asset("sofa.png", "uploaded", "main"),
      supports: [asset("support.png", "failed", "support-existing")],
      scenes: [asset("1.jpg", "uploaded", "scene-1"), asset("2.jpg", "failed", "scene-2")],
    };
    const api = apiMock();
    const store = memoryStore(draft);
    const onOpenTask = vi.fn();
    render(<WashStudio api={api} draftStore={store} inspectImage={inspectImage} onOpenTask={onOpenTask} />);

    fireEvent.click(await screen.findByRole("button", { name: "继续上传缺失文件" }));
    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledWith("job-existing", expect.any(AbortSignal)));

    expect(api.createBatchJob).not.toHaveBeenCalled();
    expect(api.uploadBatchMain).not.toHaveBeenCalled();
    expect(api.uploadBatchSupport).toHaveBeenCalledTimes(1);
    expect(api.uploadBatchScene).toHaveBeenCalledTimes(1);
    expect(store.save.mock.calls.some(([saved]) => saved.supports[0].uploadStatus === "uploaded")).toBe(true);
    expect(store.save.mock.calls.some(([saved]) => saved.scenes[1].uploadStatus === "uploaded")).toBe(true);
    expect(onOpenTask).toHaveBeenCalledWith("job-existing");
  });

  it("locks every contract field after remote creation and retries the original job without orphaning it", async () => {
    const api = apiMock();
    api.createBatchJob.mockResolvedValue({
      id: "job-locked", status: "draft", sceneCount: 1,
      scenes: [{ id: "scene-locked", sourceName: "1.jpg" }],
      references: [{ id: "support-locked", position: 0, originalName: "support.png" }],
    });
    api.uploadBatchMain.mockRejectedValueOnce(new Error("temporary upload failure"));
    const store = memoryStore();
    render(<WashStudio api={api} draftStore={store} inspectImage={inspectImage} />);

    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择结构参考图", [file("support.png", "support")]);
    await choose("选择场景图片", [file("1.jpg", "scene")]);
    fireEvent.change(screen.getByLabelText("任务名称"), { target: { value: "锁定批次" } });
    fireEvent.change(screen.getByLabelText("补充要求"), { target: { value: "保持扶手" } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    expect(await screen.findByText("任务已创建，继续上传缺失文件；如需修改请清空本批新建任务")).toBeInTheDocument();
    expect(screen.getByLabelText("任务名称")).toBeDisabled();
    expect(screen.getByLabelText("补充要求")).toBeDisabled();
    expect(screen.getByLabelText("选择主产品图片")).toBeDisabled();
    expect(screen.getByLabelText("选择结构参考图")).toBeDisabled();
    expect(screen.getByLabelText("选择场景图片")).toBeDisabled();
    expect(screen.getByRole("button", { name: "全选" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消全选" })).toBeDisabled();
    expect(screen.getByLabelText("勾选 1.jpg")).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除 1.jpg" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "上移 1.jpg" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下移 1.jpg" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("任务名称"), { target: { value: "不应生效" } });
    fireEvent.change(screen.getByLabelText("补充要求"), { target: { value: "不应生效" } });
    fireEvent.click(screen.getByRole("button", { name: "删除 1.jpg" }));
    fireEvent.change(screen.getByLabelText("选择主产品图片"), { target: { files: [file("other.png", "other")] } });
    expect(screen.getByLabelText("任务名称")).toHaveValue("锁定批次");
    expect(screen.getByLabelText("补充要求")).toHaveValue("保持扶手");
    expect(screen.getByTestId("scene-name")).toHaveTextContent("1.jpg");

    fireEvent.click(screen.getByRole("button", { name: "继续上传缺失文件" }));
    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledWith("job-locked", expect.any(AbortSignal)));
    expect(api.createBatchJob).toHaveBeenCalledTimes(1);
    expect(api.createBatchJob.mock.calls[0][0]).toMatchObject({ displayName: "锁定批次", customInstructions: "保持扶手", scenes: ["1.jpg"], supportReferences: ["support.png"] });
    expect(api.uploadBatchMain).toHaveBeenCalledTimes(2);
    expect(api.uploadBatchMain.mock.calls.every(([jobId]) => jobId === "job-locked")).toBe(true);
    expect(api.uploadBatchSupport).toHaveBeenCalledTimes(1);
    expect(api.uploadBatchScene).toHaveBeenCalledTimes(1);
  });

  it("deduplicates SHA-256 globally regardless of selection order", async () => {
    render(<WashStudio api={apiMock()} draftStore={memoryStore()} inspectImage={inspectImage} />);

    await choose("选择场景图片", [file("scene-first.jpg", "shared-product")]);
    fireEvent.change(screen.getByLabelText("选择主产品图片"), { target: { files: [file("same-product.png", "shared-product")] } });
    expect(await screen.findByText(/与已选场景图片重复/)).toBeInTheDocument();
    expect(screen.queryByText("same-product.png")).not.toBeInTheDocument();
    expect(screen.getByTestId("scene-name")).toHaveTextContent("scene-first.jpg");

    await choose("选择结构参考图", [file("structure.png", "shared-structure")]);
    fireEvent.change(screen.getByLabelText("选择场景图片"), { target: { files: [file("structure-copy.jpg", "shared-structure"), file("unique.jpg", "unique")] } });
    expect(await screen.findByText(/structure-copy.jpg：已与结构参考图重复/)).toBeInTheDocument();
    expect(screen.queryByText("structure-copy.jpg")).not.toBeInTheDocument();
    expect(screen.getByTestId("scene-name")).toHaveTextContent("unique.jpg");
  });

  it("blocks confirmation when a restored legacy draft has cross-collection SHA conflicts", async () => {
    const now = Date.now();
    const duplicate = (name: string) => ({
      localId: name, blob: file(name), name, type: file(name).type, size: file(name).size,
      width: 800, height: 800, hash: "same-global-hash", selected: true, uploadStatus: "pending" as const,
    });
    const restored: WashDraft = {
      id: "active", displayName: "旧草稿", customInstructions: "", submitKey: "wash-old", jobId: "job-conflicted", confirmed: false, updatedAt: now,
      product: duplicate("sofa.png"), supports: [duplicate("support.png")], scenes: [duplicate("scene.jpg")],
    };
    const api = apiMock();
    render(<WashStudio api={api} draftStore={memoryStore(restored)} inspectImage={inspectImage} />);

    expect(await screen.findByText(/草稿存在跨集合重复图片/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "扫描并预览" })).toBeDisabled();
    const continueButton = screen.getByRole("button", { name: "继续上传缺失文件" });
    expect(continueButton).toBeDisabled();

    const reactPropsKey = Object.keys(continueButton).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeDefined();
    const reactProps = (continueButton as unknown as Record<string, { onClick?: () => void }>)[reactPropsKey!];
    await act(async () => reactProps.onClick?.());
    expect(await screen.findByText("草稿存在重复图片，必须清空本批后重新创建任务")).toBeInTheDocument();
    expect(api.createBatchJob).not.toHaveBeenCalled();
    expect(api.uploadBatchMain).not.toHaveBeenCalled();
    expect(api.uploadBatchSupport).not.toHaveBeenCalled();
    expect(api.uploadBatchScene).not.toHaveBeenCalled();
    expect(api.confirmBatchJob).not.toHaveBeenCalled();
  });});