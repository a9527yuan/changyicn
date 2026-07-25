import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftStore, WashDraft } from "./draft-store";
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
    createBatchJob: vi.fn(async () => ({
      id: "job-1", status: "draft" as const, sceneCount: 2,
      scenes: [{ id: "remote-2", sourceName: "2.jpg" }, { id: "remote-10", sourceName: "10.jpg" }],
      references: [{ id: "support-1", position: 0, originalName: "structure.png" }],
    })),
    uploadBatchMain: vi.fn(async (): Promise<void> => undefined),
    uploadBatchSupport: vi.fn(async (): Promise<void> => undefined),
    uploadBatchScene: vi.fn(async (): Promise<void> => undefined),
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
});