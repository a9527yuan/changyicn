import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
// @ts-expect-error Vitest exposes this test-only Node API, while app typecheck omits Node globals.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftStore, WashDraft } from "./draft-store";
import type { CreateBatchJobInput } from "./types";
import { BATCH_UPLOAD_CONCURRENCY, WashStudio, runWithLimit } from "./WashStudio";
const workbenchCss = readFileSync("src/web/workbench/workbench.css", "utf8");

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
      scenes: [{ id: "remote-2", position: 0, sourceName: "2.jpg" }, { id: "remote-10", position: 1, sourceName: "10.jpg" }],
      references: [{ id: "support-1", position: 0, originalName: "structure.png" }],
    })),
    uploadBatchMain: vi.fn(async (_jobId: string, _body: Blob, _signal?: AbortSignal): Promise<void> => undefined),
    uploadBatchSupport: vi.fn(async (_jobId: string, _referenceId: string, _body: Blob, _signal?: AbortSignal): Promise<void> => undefined),
    uploadBatchScene: vi.fn(async (_jobId: string, _sceneId: string, _body: Blob, _signal?: AbortSignal): Promise<void> => undefined),
    confirmBatchJob: vi.fn(async () => ({ id: "job-1", status: "queued" as const })),
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => { resolve = nextResolve; reject = nextReject; });
  return { promise, resolve, reject };
}

function invokeReactClick(button: HTMLElement): Promise<void> {
  const key = Object.keys(button).find((candidate) => candidate.startsWith("__reactProps$"));
  const props = (button as unknown as Record<string, { onClick?: () => void | Promise<void> }>)[key!];
  return Promise.resolve(props.onClick?.());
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

describe("upload worker settlement", () => {
  it("waits for sibling uploads to finish before surfacing one failed upload", async () => {
    const completed: number[] = [];
    await expect(runWithLimit([1, 2, 3, 4], 2, async (item) => {
      await Promise.resolve();
      if (item === 2) throw new Error("temporary upload failure");
      completed.push(item);
    })).rejects.toThrow("temporary upload failure");
    expect(completed.sort()).toEqual([1, 3, 4]);
  });
});

describe("WashStudio", () => {
  it("keeps only the product and scene upload cards primary", () => {
    render(<WashStudio api={apiMock()} draftStore={memoryStore()} inspectImage={inspectImage} />);

    const productCard = screen.getByText("主产品").closest("label") as HTMLLabelElement;
    const structureCard = screen.getByText("结构参考").closest("label") as HTMLLabelElement;
    const sceneCard = screen.getByText("场景图片").closest("label") as HTMLLabelElement;
    expect(productCard).toHaveClass("is-primary");
    expect(structureCard).not.toHaveClass("is-primary");
    expect(sceneCard).toHaveClass("is-primary");
    expect(workbenchCss).toMatch(/\.wash-inputs \.wash-picker:not\(\.is-primary\) > strong\s*\{\s*border: 1px solid #cbd9d1;\s*color: var\(--workbench-green\);\s*background: #edf3ef;\s*\}/);
  });
  it("presents the image-first batch workspace without public task metadata inputs", () => {
    render(<WashStudio api={apiMock()} draftStore={memoryStore()} inspectImage={inspectImage} />);

    expect(screen.queryByLabelText("任务名称")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("补充要求")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("上传通用评价 TXT")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "买家秀评价模板" })).toBeInTheDocument();
    for (const label of ["选择主产品图片", "选择结构参考图", "选择场景图片"]) {
      expect(screen.getByLabelText(label)).toHaveAttribute("type", "file");
    }
    for (const text of ["主产品", "结构参考", "场景图片"]) expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("scans locally without API calls, sorts scenes naturally, and previews replacement, front, side, and wide outputs", async () => {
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
    expect(within(confirmation).getByText("预计调用 8 次")).toBeInTheDocument();
    for (const label of ["替换基础", "正面", "侧面", "远景"]) expect(within(confirmation).getByText(label)).toBeInTheDocument();
    expect(within(confirmation).queryByText("近景")).not.toBeInTheDocument();
    expect(within(confirmation).getByText("2_02_侧面.png")).toBeInTheDocument();
    expect(confirmation).not.toHaveTextContent("左45");
    expect(confirmation).not.toHaveTextContent("右45");
  });

  it("appends later scene selections instead of replacing the existing upload list", async () => {
    render(<WashStudio api={apiMock()} draftStore={memoryStore()} inspectImage={inspectImage} />);

    await choose("选择场景图片", [file("10.jpg", "ten"), file("2.jpg", "two")]);
    await choose("选择场景图片", [file("3.jpg", "three"), file("1.jpg", "one")]);

    expect(screen.getAllByTestId("scene-name").map((node) => node.textContent)).toEqual([
      "1.jpg",
      "2.jpg",
      "3.jpg",
      "10.jpg",
    ]);

    fireEvent.change(screen.getByLabelText("选择场景图片"), {
      target: { files: [file("same-as-one.jpg", "one")] },
    });
    expect(await screen.findByText(/已在场景图片清单中/)).toBeInTheDocument();
    expect(screen.getAllByTestId("scene-name")).toHaveLength(4);
  });

  it("removes product and support images individually and can clear every local selection", async () => {
    const api = apiMock();
    const product = file("sofa.png", "product");
    const supportA = file("support-a.png", "support-a");
    const supportB = file("support-b.png", "support-b");
    const scene = file("scene.jpg", "scene");
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} />);

    await choose("选择主产品图片", [product]);
    await choose("选择结构参考图", [supportA, supportB]);
    await choose("选择场景图片", [scene]);

    fireEvent.click(screen.getByRole("button", { name: "删除主产品 sofa.png" }));
    fireEvent.click(screen.getByRole("button", { name: "删除结构参考 support-a.png" }));
    expect(screen.queryByText("sofa.png")).not.toBeInTheDocument();
    expect(screen.queryByText("support-a.png")).not.toBeInTheDocument();
    expect(screen.getByText("support-b.png")).toBeInTheDocument();
    expect(screen.getByText("scene.jpg")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "清空全部已选图片" }));
    expect(screen.queryByText("support-b.png")).not.toBeInTheDocument();
    expect(screen.queryByText("scene.jpg")).not.toBeInTheDocument();
    expect(product.name).toBe("sofa.png");
    expect(supportA.name).toBe("support-a.png");
    expect(scene.name).toBe("scene.jpg");
    expect(api.createBatchJob).not.toHaveBeenCalled();
  });

  it("removes selected scenes in bulk and restores the unchanged local files with undo", async () => {
    const api = apiMock();
    const first = file("1.jpg");
    const second = file("2.jpg");
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} />);
    await choose("选择场景图片", [second, first]);
    expect(screen.getAllByTestId("scene-name").map((node) => node.textContent)).toEqual(["1.jpg", "2.jpg"]);
    fireEvent.click(screen.getByRole("button", { name: "删除选中" }));
    expect(screen.queryAllByTestId("scene-name")).toHaveLength(0);
    expect(first.name).toBe("1.jpg");
    expect(second.name).toBe("2.jpg");
    expect(api.createBatchJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "撤销删除" }));
    expect(screen.getAllByTestId("scene-name").map((node) => node.textContent)).toEqual(["1.jpg", "2.jpg"]);
  });

  it("rejects damaged files, SHA-256 duplicates, and a product repeated as a scene", async () => {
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


    expect(api.createBatchJob).not.toHaveBeenCalled();
  });

  it("uploads support and scene batches with exactly three workers while keeping the product first", async () => {
    const api = apiMock();
    const onOpenTask = vi.fn();
    let active = 0;
    let maxActiveUploads = 0;
    const supportUploads = Array.from({ length: 4 }, () => deferred<void>());
    const sceneUploads = Array.from({ length: 4 }, () => deferred<void>());
    const upload = (gates: Array<ReturnType<typeof deferred<void>>>) => vi.fn(async (_jobId: string, id: string) => {
      const index = Number(id.split("-").at(-1));
      active += 1;
      maxActiveUploads = Math.max(maxActiveUploads, active);
      try {
        await gates[index].promise;
      } finally {
        active -= 1;
      }
    });
    api.uploadBatchSupport = upload(supportUploads);
    api.uploadBatchScene = upload(sceneUploads);
    api.createBatchJob.mockResolvedValue({
      id: "job-1", status: "draft", sceneCount: 4,
      scenes: ["1.jpg", "2.jpg", "3.jpg", "4.jpg"].map((sourceName, index) => ({ id: `scene-${index}`, position: index, sourceName })),
      references: ["a.png", "b.png", "c.png", "d.png"].map((originalName, position) => ({ id: `support-${position}`, originalName, position })),
    });
    const store = memoryStore();
    render(<WashStudio api={api} draftStore={store} inspectImage={inspectImage} onOpenTask={onOpenTask} />);

    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择结构参考图", [file("a.png"), file("b.png"), file("c.png"), file("d.png")]);
    await choose("选择场景图片", [file("4.jpg"), file("2.jpg"), file("1.jpg"), file("3.jpg")]);


    fireEvent.click(screen.getByRole("radio", { name: "布艺" }));
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    expect(api.createBatchJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    await waitFor(() => expect(api.uploadBatchSupport).toHaveBeenCalledTimes(3));
    expect(api.uploadBatchMain).toHaveBeenCalledTimes(1);
    expect(api.uploadBatchSupport).toHaveBeenCalledTimes(3);
    expect(api.uploadBatchScene).not.toHaveBeenCalled();
    supportUploads[0].resolve(undefined);
    await waitFor(() => expect(api.uploadBatchSupport).toHaveBeenCalledTimes(4));
    supportUploads.slice(1).forEach((pending) => pending.resolve(undefined));

    await waitFor(() => expect(api.uploadBatchScene).toHaveBeenCalledTimes(3));
    expect(api.uploadBatchScene).toHaveBeenCalledTimes(3);
    sceneUploads[0].resolve(undefined);
    await waitFor(() => expect(api.uploadBatchScene).toHaveBeenCalledTimes(4));
    sceneUploads.slice(1).forEach((pending) => pending.resolve(undefined));

    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledWith("job-1", expect.any(AbortSignal)));
    expect(api.createBatchJob).toHaveBeenCalledTimes(1);
    expect(api.createBatchJob).toHaveBeenCalledWith({
      productHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      scenes: ["1.jpg", "2.jpg", "3.jpg", "4.jpg"].map((name) => ({ name, hash: expect.stringMatching(/^[0-9a-f]{64}$/) })),
      keepReplacement: true,
      submitKey: expect.stringMatching(/^wash-/),
      displayName: "批量任务",
      model: "gpt-image-2",
      reviewTemplateType: "fabric",
      customInstructions: "",
      supportReferences: ["a.png", "b.png", "c.png", "d.png"],
      conflictStrategy: "resume",
    }, expect.any(AbortSignal));
    expect(api.uploadBatchMain).toHaveBeenCalledTimes(1);
    expect(api.uploadBatchSupport).toHaveBeenCalledTimes(4);
    expect(api.uploadBatchScene).toHaveBeenCalledTimes(4);
    expect(BATCH_UPLOAD_CONCURRENCY).toBe(3);
    expect(maxActiveUploads).toBe(BATCH_UPLOAD_CONCURRENCY);
    expect(onOpenTask).toHaveBeenCalledWith("job-1");
    expect(store.clear, "clears the completed local draft so the next batch is not locked").toHaveBeenCalledTimes(1);
  });

  it("marks only the failed scene and retries that asset from the locked draft", async () => {
    const api = apiMock();
    api.createBatchJob.mockResolvedValue({
      id: "job-retry", status: "draft", sceneCount: 4,
      scenes: ["1.jpg", "2.jpg", "3.jpg", "4.jpg"].map((sourceName, position) => ({ id: `scene-${position}`, position, sourceName })),
      references: [],
    });
    api.uploadBatchScene.mockImplementation(async (_jobId, sceneId) => {
      if (sceneId === "scene-1" && api.uploadBatchScene.mock.calls.filter(([, id]) => id === sceneId).length === 1) {
        throw new Error("temporary scene failure");
      }
    });
    const store = memoryStore();
    render(<WashStudio api={api} draftStore={store} inspectImage={inspectImage} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择场景图片", [file("1.jpg"), file("2.jpg"), file("3.jpg"), file("4.jpg")]);
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    expect(await screen.findByText("temporary scene failure")).toBeInTheDocument();
    await waitFor(() => expect(api.uploadBatchScene).toHaveBeenCalledTimes(4));
    const savedDrafts = store.save.mock.calls.map(([saved]) => saved as WashDraft);
    const locked = savedDrafts.filter((saved) => saved.scenes.some((asset) => asset.uploadStatus === "failed")).at(-1);
    expect(locked?.scenes.map((asset) => [asset.name, asset.uploadStatus])).toEqual([
      ["1.jpg", "uploaded"], ["2.jpg", "failed"], ["3.jpg", "uploaded"], ["4.jpg", "uploaded"],
    ]);
    expect(api.confirmBatchJob).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "继续上传缺失文件" }));
    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledWith("job-retry", expect.any(AbortSignal)));
    expect(api.createBatchJob).toHaveBeenCalledTimes(1);
    expect(api.uploadBatchScene.mock.calls.map(([, sceneId]) => sceneId)).toEqual([
      "scene-0", "scene-1", "scene-2", "scene-3", "scene-1",
    ]);
  });
  it("uploads only new scenes returned by hash and reports mixed duplicate counts", async () => {
    const api = apiMock();
    let expectedUploads: Array<[string, string]> = [];
    api.createBatchJob.mockImplementation(async (input: CreateBatchJobInput) => {
      const scenes = input.scenes as Array<{ name: string; hash: string }>;
      const returned = scenes.slice(11).reverse().map((scene, index) => ({ id: `new-${index}`, position: index, sourceName: `server-${index}.jpg`, hash: scene.hash }));
      expectedUploads = scenes.slice(11).map((scene) => [returned.find((item) => item.hash === scene.hash)!.id, scene.name]);
      return {
        id: "job-new", status: "draft" as const, sceneCount: 10,
        newScenes: returned,
        duplicateScenes: scenes.slice(0, 11).map((scene, index) => ({ hash: scene.hash, sourceName: scene.name, jobId: `job-old-${index % 2}`, sceneId: `old-${index}`, jobStatus: "completed" })),
        references: [],
      } as never;
    });
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择场景图片", Array.from({ length: 21 }, (_, index) => file(`${index + 1}.jpg`, `scene-${index + 1}`)));
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    expect(await screen.findByText("重复 11 张，新增 10 张")).toBeInTheDocument();
    expect(api.uploadBatchScene).toHaveBeenCalledTimes(10);
    expect(api.uploadBatchScene.mock.calls.map(([, sceneId, blob]) => [sceneId, (blob as File).name])).toEqual(expectedUploads);
    const input = api.createBatchJob.mock.calls[0][0] as Extract<CreateBatchJobInput, { productHash: string }>;
    expect(input.productHash).toMatch(/^[0-9a-f]{64}$/);
    expect(input.scenes).toHaveLength(21);
    expect(input.scenes.every((scene) => /^[0-9a-f]{64}$/.test(scene.hash))).toBe(true);
  });

  it("does not upload or confirm an all-duplicate response and renders original task links", async () => {
    const api = apiMock();
    const onOpenTask = vi.fn();
    api.createBatchJob.mockImplementation(async (input: CreateBatchJobInput) => {
      const scenes = input.scenes as Array<{ name: string; hash: string }>;
      return {
        id: null, status: "duplicate" as const, sceneCount: 0, newScenes: [],
        duplicateScenes: scenes.map((scene, index) => ({ hash: scene.hash, sourceName: scene.name, jobId: `job-old-${index}`, sceneId: `scene-old-${index}`, jobStatus: "completed" })),
        references: [],
      } as never;
    });
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} onOpenTask={onOpenTask} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择场景图片", [file("1.jpg", "scene-1"), file("2.jpg", "scene-2")]);
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    expect(await screen.findByText("重复 2 张，新增 0 张")).toBeInTheDocument();
    expect(screen.getByText("本批图片已提交过")).toBeInTheDocument();
    expect(api.uploadBatchMain).not.toHaveBeenCalled();
    expect(api.uploadBatchSupport).not.toHaveBeenCalled();
    expect(api.uploadBatchScene).not.toHaveBeenCalled();
    expect(api.confirmBatchJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /查看原任务 job-old-0/ }));
    expect(onOpenTask).toHaveBeenCalledWith("job-old-0");
  });

  it.each([
    ["missing hash", (scenes: Array<Record<string, unknown>>) => { delete scenes[0].hash; }],
    ["non-string hash", (scenes: Array<Record<string, unknown>>) => { scenes[0].hash = 7; }],
    ["duplicate hash", (scenes: Array<Record<string, unknown>>) => { scenes[1].hash = scenes[0].hash; }],
    ["unknown hash", (scenes: Array<Record<string, unknown>>) => { scenes[0].hash = "f".repeat(64); }],
    ["invalid scene id", (scenes: Array<Record<string, unknown>>) => { scenes[0].id = ""; }],
  ])("rejects a hashed response with %s without uploading or confirming", async (_label, corrupt) => {
    const api = apiMock();
    api.createBatchJob.mockImplementation(async (input: CreateBatchJobInput) => {
      const inputs = input.scenes as Array<{ name: string; hash: string }>;
      const newScenes: Array<Record<string, unknown>> = inputs.map((scene, position) => ({
        id: `scene-${position}`, position, sourceName: scene.name, hash: scene.hash,
      }));
      corrupt(newScenes);
      return {
        id: "job-invalid", status: "draft", sceneCount: 2, newScenes,
        duplicateScenes: [], references: [],
      } as never;
    });
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择场景图片", [file("1.jpg", "scene-1"), file("2.jpg", "scene-2")]);
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    expect(await screen.findByText(/服务器返回的上传契约无效/)).toBeInTheDocument();
    expect(api.uploadBatchMain).not.toHaveBeenCalled();
    expect(api.uploadBatchSupport).not.toHaveBeenCalled();
    expect(api.uploadBatchScene).not.toHaveBeenCalled();
    expect(api.confirmBatchJob).not.toHaveBeenCalled();
  });

  it.each([
    ["an omitted selected hash", (inputs: Array<{ name: string; hash: string }>) => ({
      id: "job-invalid", status: "draft", newScenes: [{ id: "new-0", position: 0, sourceName: inputs[0].name, hash: inputs[0].hash }], duplicateScenes: [],
    })],
    ["an unknown duplicate hash", (_inputs: Array<{ name: string; hash: string }>) => ({
      id: null, status: "duplicate", newScenes: [], duplicateScenes: [{ hash: "f".repeat(64), sourceName: "unknown.jpg", jobId: "old", sceneId: "old-scene", jobStatus: "completed" }],
    })],
    ["a repeated duplicate hash", (inputs: Array<{ name: string; hash: string }>) => ({
      id: null, status: "duplicate", newScenes: [], duplicateScenes: [0, 1].map((index) => ({ hash: inputs[0].hash, sourceName: inputs[index].name, jobId: "old", sceneId: `old-${index}`, jobStatus: "completed" })),
    })],
    ["a hash shared by new and duplicate scenes", (inputs: Array<{ name: string; hash: string }>) => ({
      id: "job-invalid", status: "draft", newScenes: [{ id: "new-0", position: 0, sourceName: inputs[0].name, hash: inputs[0].hash }], duplicateScenes: inputs.map((scene, index) => ({ hash: scene.hash, sourceName: scene.name, jobId: "old", sceneId: `old-${index}`, jobStatus: "completed" })),
    })],
    ["a null draft id", (inputs: Array<{ name: string; hash: string }>) => ({
      id: null, status: "draft", newScenes: [], duplicateScenes: inputs.map((scene, index) => ({ hash: scene.hash, sourceName: scene.name, jobId: "old", sceneId: `old-${index}`, jobStatus: "completed" })),
    })],
    ["a non-null duplicate id", (inputs: Array<{ name: string; hash: string }>) => ({
      id: "job-invalid", status: "duplicate", newScenes: [], duplicateScenes: inputs.map((scene, index) => ({ hash: scene.hash, sourceName: scene.name, jobId: "old", sceneId: `old-${index}`, jobStatus: "completed" })),
    })],
    ["new scenes under duplicate status", (inputs: Array<{ name: string; hash: string }>) => ({
      id: null, status: "duplicate", newScenes: [{ id: "new-0", position: 0, sourceName: inputs[0].name, hash: inputs[0].hash }], duplicateScenes: [{ hash: inputs[1].hash, sourceName: inputs[1].name, jobId: "old", sceneId: "old-1", jobStatus: "completed" }],
    })],
    ["no new scenes under draft status", (inputs: Array<{ name: string; hash: string }>) => ({
      id: "job-invalid", status: "draft", newScenes: [], duplicateScenes: inputs.map((scene, index) => ({ hash: scene.hash, sourceName: scene.name, jobId: "old", sceneId: `old-${index}`, jobStatus: "completed" })),
    })],
  ])("rejects a hashed response with %s before any upload", async (_label, makeContract) => {
    const api = apiMock();
    api.createBatchJob.mockImplementation(async (input: CreateBatchJobInput) => {
      const inputs = input.scenes as Array<{ name: string; hash: string }>;
      const contract = makeContract(inputs);
      return { ...contract, sceneCount: contract.newScenes.length, references: [] } as never;
    });
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择场景图片", [file("1.jpg", "scene-1"), file("2.jpg", "scene-2")]);
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    expect(await screen.findByText(/服务器返回的上传契约无效/)).toBeInTheDocument();
    expect(api.uploadBatchMain).not.toHaveBeenCalled();
    expect(api.uploadBatchSupport).not.toHaveBeenCalled();
    expect(api.uploadBatchScene).not.toHaveBeenCalled();
    expect(api.confirmBatchJob).not.toHaveBeenCalled();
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
      scenes: [{ id: "scene-locked", position: 0, sourceName: "1.jpg" }],
      references: [{ id: "support-locked", position: 0, originalName: "support.png" }],
    });
    api.uploadBatchMain.mockRejectedValueOnce(new Error("temporary upload failure"));
    const store = memoryStore();
    render(<WashStudio api={api} draftStore={store} inspectImage={inspectImage} />);

    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择结构参考图", [file("support.png", "support")]);
    await choose("选择场景图片", [file("1.jpg", "scene")]);


    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    expect(await screen.findByText(/任务已创建，继续上传缺失文件；如需修改请清空本批新建任务/)).toBeInTheDocument();


    expect(screen.getByLabelText("选择主产品图片")).toBeDisabled();
    expect(screen.getByLabelText("选择结构参考图")).toBeDisabled();
    expect(screen.getByLabelText("选择场景图片")).toBeDisabled();
    expect(screen.getByRole("button", { name: "全选" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消全选" })).toBeDisabled();
    expect(screen.getByLabelText("勾选 1.jpg")).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除 1.jpg" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "上移 1.jpg" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下移 1.jpg" })).toBeDisabled();



    fireEvent.click(screen.getByRole("button", { name: "删除 1.jpg" }));
    fireEvent.change(screen.getByLabelText("选择主产品图片"), { target: { files: [file("other.png", "other")] } });


    expect(screen.getByTestId("scene-name")).toHaveTextContent("1.jpg");

    fireEvent.click(screen.getByRole("button", { name: "继续上传缺失文件" }));
    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledWith("job-locked", expect.any(AbortSignal)));
    expect(api.createBatchJob).toHaveBeenCalledTimes(1);
    expect(api.createBatchJob.mock.calls[0][0]).toMatchObject({ displayName: "批量任务", customInstructions: "", productHash: expect.stringMatching(/^[0-9a-f]{64}$/), scenes: [{ name: "1.jpg", hash: expect.stringMatching(/^[0-9a-f]{64}$/) }], supportReferences: ["support.png"] });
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
    expect(screen.getAllByTestId("scene-name").map((node) => node.textContent)).toEqual(["scene-first.jpg", "unique.jpg"]);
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
  });
  it("takes an atomic execute lock before awaiting and refuses clear while the generation is active", async () => {
    const api = apiMock();
    const upload = deferred<void>();
    api.createBatchJob.mockResolvedValue({
      id: "job-serial", status: "draft", sceneCount: 1,
      scenes: [{ id: "scene-serial", position: 0, sourceName: "1.jpg" }], references: [],
    });
    api.uploadBatchMain.mockReturnValue(upload.promise);
    const store = memoryStore();
    render(<WashStudio api={api} draftStore={store} inspectImage={inspectImage} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择场景图片", [file("1.jpg", "scene")]);
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    const confirm = screen.getByRole("button", { name: "确认执行" });

    await act(async () => {
      void invokeReactClick(confirm);
      void invokeReactClick(confirm);
      await Promise.resolve();
    });

    await waitFor(() => expect(api.uploadBatchMain).toHaveBeenCalledTimes(1));
    expect(api.createBatchJob).toHaveBeenCalledTimes(1);
    const clear = screen.getByRole("button", { name: "清空本批新建任务" });
    expect(clear).toBeDisabled();
    await act(async () => void invokeReactClick(clear));
    expect(store.clear).not.toHaveBeenCalled();

    upload.resolve();
    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledTimes(1));
    expect(api.createBatchJob).toHaveBeenCalledTimes(1);
  });

  it("maps unordered support and scene contracts strictly by explicit position", async () => {
    const api = apiMock();
    api.createBatchJob.mockResolvedValue({
      id: "job-position", status: "draft", sceneCount: 2,
      scenes: [
        { id: "scene-second", position: 1, sourceName: "2.jpg" },
        { id: "scene-first", position: 0, sourceName: "1.jpg" },
      ],
      references: [
        { id: "support-second", position: 1, originalName: "b.png" },
        { id: "support-first", position: 0, originalName: "a.png" },
      ],
    });
    render(<WashStudio api={api} draftStore={memoryStore()} inspectImage={inspectImage} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择结构参考图", [file("a.png", "support-a"), file("b.png", "support-b")]);
    await choose("选择场景图片", [file("1.jpg", "scene-a"), file("2.jpg", "scene-b")]);
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledTimes(1));

    expect(api.uploadBatchSupport.mock.calls.map(([, id, blob]) => [id, (blob as File).name])).toEqual([
      ["support-first", "a.png"], ["support-second", "b.png"],
    ]);
    expect(api.uploadBatchScene.mock.calls.map(([, id, blob]) => [id, (blob as File).name])).toEqual([
      ["scene-first", "1.jpg"], ["scene-second", "2.jpg"],
    ]);
  });

  it.each([
    ["missing position", {
      id: "job-contract", status: "draft" as const, sceneCount: 1,
      scenes: [{ id: "scene-1", position: 0, sourceName: "1.jpg" }], references: [],
    }],
    ["duplicate position", {
      id: "job-contract", status: "draft" as const, sceneCount: 1,
      scenes: [{ id: "scene-1", position: 0, sourceName: "1.jpg" }],
      references: [{ id: "support-a", position: 0, originalName: "a.png" }, { id: "support-b", position: 0, originalName: "b.png" }],
    }],
    ["wrong source name", {
      id: "job-contract", status: "draft" as const, sceneCount: 1,
      scenes: [{ id: "scene-1", position: 0, sourceName: "wrong.jpg" }],
      references: [{ id: "support-a", position: 0, originalName: "a.png" }, { id: "support-b", position: 1, originalName: "b.png" }],
    }],
  ])("rejects %s contracts before locking or uploading and can retry the same submit key", async (_label, invalid) => {
    const api = apiMock();
    const valid = {
      id: "job-contract", status: "draft" as const, sceneCount: 1,
      scenes: [{ id: "scene-1", position: 0, sourceName: "1.jpg" }],
      references: [{ id: "support-a", position: 0, originalName: "a.png" }, { id: "support-b", position: 1, originalName: "b.png" }],
    };
    api.createBatchJob.mockResolvedValueOnce(invalid).mockResolvedValueOnce(valid);
    const store = memoryStore();
    render(<WashStudio api={api} draftStore={store} inspectImage={inspectImage} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择结构参考图", [file("a.png", "a"), file("b.png", "b")]);
    await choose("选择场景图片", [file("1.jpg", "scene")]);
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    expect(await screen.findByText(/服务器返回的上传契约无效/)).toBeInTheDocument();
    expect(api.uploadBatchMain).not.toHaveBeenCalled();
    expect(api.uploadBatchSupport).not.toHaveBeenCalled();
    expect(api.uploadBatchScene).not.toHaveBeenCalled();
    expect(store.save.mock.calls.every(([saved]) => !saved.jobId)).toBe(true);
    expect(screen.queryByText(/任务已创建，继续上传缺失文件/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledWith("job-contract", expect.any(AbortSignal)));
    expect(api.createBatchJob).toHaveBeenCalledTimes(2);
    expect(api.createBatchJob.mock.calls[0][0].submitKey).toBe(api.createBatchJob.mock.calls[1][0].submitKey);
  });

  it("refreshes a matching remote contract before resuming a job with missing resource ids", async () => {
    const asset = (name: string, remoteId?: string) => ({
      localId: name, blob: file(name), name, type: file(name).type, size: file(name).size,
      width: 800, height: 800, hash: name, selected: true, uploadStatus: "pending" as const, remoteId,
    });
    const restored: WashDraft = {
      id: "active", displayName: "旧任务名", customInstructions: "旧补充要求", submitKey: "wash-recover", jobId: "job-existing", confirmed: false, updatedAt: Date.now(),
      product: asset("sofa.png", "main"), supports: [asset("support.png")], scenes: [asset("1.jpg")],
    };
    const api = apiMock();
    api.createBatchJob.mockResolvedValue({
      id: "job-existing", status: "draft", sceneCount: 1,
      scenes: [{ id: "scene-recovered", position: 0, sourceName: "1.jpg" }],
      references: [{ id: "support-recovered", position: 0, originalName: "support.png" }],
    });
    const store = memoryStore(restored);
    render(<WashStudio api={api} draftStore={store} inspectImage={inspectImage} />);
    fireEvent.click(await screen.findByRole("button", { name: "继续上传缺失文件" }));
    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledTimes(1));

    expect(api.createBatchJob).toHaveBeenCalledWith(expect.objectContaining({ submitKey: "wash-recover", displayName: "旧任务名", customInstructions: "旧补充要求" }), expect.any(AbortSignal));
    expect(api.uploadBatchSupport).toHaveBeenCalledWith("job-existing", "support-recovered", expect.any(Blob), expect.any(AbortSignal));
    expect(api.uploadBatchScene).toHaveBeenCalledWith("job-existing", "scene-recovered", expect.any(Blob), expect.any(AbortSignal));
  });

  it("normalizes stale metadata when an unlocked legacy draft creates a new job", async () => {
    const asset = (name: string, hash: string) => ({
      localId: name, blob: file(name), name, type: file(name).type, size: file(name).size,
      width: 800, height: 800, hash, selected: true, uploadStatus: "pending" as const,
    });
    const restored: WashDraft = {
      id: "active", displayName: "旧任务名", customInstructions: "旧补充要求", submitKey: "wash-new-legacy", confirmed: false, updatedAt: Date.now(),
      product: asset("sofa.png", "product-hash"), supports: [], scenes: [asset("1.jpg", "scene-hash")],
    };
    const api = apiMock();
    api.createBatchJob.mockResolvedValue({
      id: "job-new-legacy", status: "draft", sceneCount: 1,
      scenes: [{ id: "scene-new", position: 0, sourceName: "1.jpg" }], references: [],
    });
    render(<WashStudio api={api} draftStore={memoryStore(restored)} inspectImage={inspectImage} />);
    fireEvent.click(await screen.findByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    await waitFor(() => expect(api.confirmBatchJob).toHaveBeenCalledWith("job-new-legacy", expect.any(AbortSignal)));
    expect(api.createBatchJob).toHaveBeenCalledWith(expect.objectContaining({
      submitKey: "wash-new-legacy", displayName: "批量任务", customInstructions: "",
    }), expect.any(AbortSignal));
  });
  it("persists accepted new-job metadata for later missing-contract recovery", async () => {
    const asset = (name: string, hash: string) => ({
      localId: name, blob: file(name), name, type: file(name).type, size: file(name).size,
      width: 800, height: 800, hash, selected: true, uploadStatus: "pending" as const,
    });
    const restored: WashDraft = {
      id: "active", displayName: "旧任务名", customInstructions: "旧补充要求", submitKey: "wash-fingerprint", confirmed: false, updatedAt: Date.now(),
      product: asset("sofa.png", "product-hash"), supports: [asset("support.png", "support-hash")], scenes: [asset("1.jpg", "scene-hash")],
    };
    const createContract = {
      id: "job-fingerprint", status: "draft" as const, sceneCount: 1,
      scenes: [{ id: "scene-fingerprint", position: 0, sourceName: "1.jpg" }],
      references: [{ id: "support-fingerprint", position: 0, originalName: "support.png" }],
    };
    const firstApi = apiMock();
    firstApi.createBatchJob.mockResolvedValue(createContract);
    firstApi.uploadBatchMain.mockRejectedValue(new Error("pause after accepted contract"));
    const firstStore = memoryStore(restored);
    const firstView = render(<WashStudio api={firstApi} draftStore={firstStore} inspectImage={inspectImage} />);
    fireEvent.click(await screen.findByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    expect(await screen.findByText("pause after accepted contract")).toBeInTheDocument();

    const locked = firstStore.save.mock.calls.map(([saved]) => saved as WashDraft).filter((saved) => saved.jobId === "job-fingerprint").at(-1)!;
    expect(locked).toMatchObject({ submitKey: "wash-fingerprint", displayName: "批量任务", customInstructions: "" });
    firstView.unmount();
    const recovery: WashDraft = {
      ...locked,
      product: { ...locked.product!, remoteId: "main", uploadStatus: "uploaded" },
      supports: locked.supports.map((item) => ({ ...item, remoteId: undefined, uploadStatus: "pending" })),
      scenes: locked.scenes.map((item) => ({ ...item, remoteId: undefined, uploadStatus: "pending" })),
    };
    const secondApi = apiMock();
    secondApi.createBatchJob.mockImplementation(async (input) => {
      if (input.submitKey !== "wash-fingerprint" || input.displayName !== "批量任务" || input.customInstructions !== "") {
        throw new Error("idempotency fingerprint changed");
      }
      return createContract;
    });
    render(<WashStudio api={secondApi} draftStore={memoryStore(recovery)} inspectImage={inspectImage} />);
    fireEvent.click(await screen.findByRole("button", { name: "继续上传缺失文件" }));
    await waitFor(() => expect(secondApi.confirmBatchJob).toHaveBeenCalledWith("job-fingerprint", expect.any(AbortSignal)));
    expect(secondApi.createBatchJob).toHaveBeenCalledWith(expect.objectContaining({
      submitKey: "wash-fingerprint", displayName: "批量任务", customInstructions: "",
    }), expect.any(AbortSignal));
  });
  it("ignores a slow stale product selection after a newer product finishes", async () => {
    const oldInspection = deferred<{ width: number; height: number }>();
    const inspect = vi.fn((input: File) => input.name === "old.png" ? oldInspection.promise : Promise.resolve({ width: 800, height: 800 }));
    render(<WashStudio api={apiMock()} draftStore={memoryStore()} inspectImage={inspect} />);

    fireEvent.change(screen.getByLabelText("选择主产品图片"), { target: { files: [file("old.png", "old")] } });
    fireEvent.change(screen.getByLabelText("选择主产品图片"), { target: { files: [file("new.png", "new")] } });
    expect(await screen.findByText("new.png")).toBeInTheDocument();

    await act(async () => { oldInspection.resolve({ width: 800, height: 800 }); await oldInspection.promise; });
    await waitFor(() => expect(screen.queryByText("old.png")).not.toBeInTheDocument());
    expect(screen.getByText("new.png")).toBeInTheDocument();
  });

  it("rechecks global hashes when support and scene selections finish concurrently", async () => {
    const supportInspection = deferred<{ width: number; height: number }>();
    const inspect = vi.fn((input: File) => input.name === "support.png" ? supportInspection.promise : Promise.resolve({ width: 800, height: 800 }));
    render(<WashStudio api={apiMock()} draftStore={memoryStore()} inspectImage={inspect} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);

    fireEvent.change(screen.getByLabelText("选择结构参考图"), { target: { files: [file("support.png", "shared")] } });
    fireEvent.change(screen.getByLabelText("选择场景图片"), { target: { files: [file("scene.jpg", "shared")] } });
    expect(await screen.findByText("scene.jpg")).toBeInTheDocument();

    await act(async () => { supportInspection.resolve({ width: 800, height: 800 }); await supportInspection.promise; });
    await waitFor(() => expect(screen.queryByText("support.png")).not.toBeInTheDocument());
    expect(screen.getByText("scene.jpg")).toBeInTheDocument();
    expect(screen.queryByText(/草稿存在跨集合重复图片/)).not.toBeInTheDocument();
  });

  it("does not let an old async selection mutate a draft after the remote job locks", async () => {
    const replacementInspection = deferred<{ width: number; height: number }>();
    const inspect = vi.fn((input: File) => input.name === "replacement.png" ? replacementInspection.promise : Promise.resolve({ width: 800, height: 800 }));
    const api = apiMock();
    api.createBatchJob.mockResolvedValue({
      id: "job-locked-race", status: "draft", sceneCount: 1,
      scenes: [{ id: "scene-race", position: 0, sourceName: "1.jpg" }], references: [],
    });
    api.uploadBatchMain.mockRejectedValue(new Error("pause after lock"));
    const store = memoryStore();
    render(<WashStudio api={api} draftStore={store} inspectImage={inspect} />);
    await choose("选择主产品图片", [file("sofa.png", "product")]);
    await choose("选择场景图片", [file("1.jpg", "scene")]);

    fireEvent.change(screen.getByLabelText("选择主产品图片"), { target: { files: [file("replacement.png", "replacement")] } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    expect(await screen.findByText(/任务已创建，继续上传缺失文件；如需修改请清空本批新建任务/)).toBeInTheDocument();

    await act(async () => { replacementInspection.resolve({ width: 800, height: 800 }); await replacementInspection.promise; });
    await waitFor(() => expect(screen.queryByText("replacement.png")).not.toBeInTheDocument());
    expect(screen.getByText("sofa.png")).toBeInTheDocument();
    expect(store.save.mock.calls.some(([saved]) => saved.jobId === "job-locked-race")).toBe(true);
    expect(screen.getByRole("button", { name: "继续上传缺失文件" })).toBeInTheDocument();
  });
});
