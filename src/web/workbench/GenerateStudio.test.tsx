import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GenerateStudio, deriveImageRatio, validateGenerationInput, type GenerateStudioApi } from "./GenerateStudio";
import source from "./GenerateStudio.tsx?raw";

function file(name: string, type = "image/png", size?: number): File {
  const value = new File([name], name, { type, lastModified: 1 });
  if (size !== undefined) Object.defineProperty(value, "size", { configurable: true, value: size });
  return value;
}

function created(input: { references: string[]; count: number }) {
  return {
    id: "job-1",
    status: "draft" as const,
    taskType: input.references.length ? "image_reference_edit" as const : "image_generation" as const,
    references: input.references.map((sourceName, position) => ({ id: `ref-${position + 1}`, sourceName, position })),
    outputs: Array.from({ length: input.count }, (_, position) => ({ id: `step-${position + 1}`, position, outputName: `image-result-${String(position + 1).padStart(2, "0")}.png`, status: "pending" as const })),
    expiresAt: "2026-07-26T00:00:00.000Z",
  };
}

function api(overrides: Partial<GenerateStudioApi> = {}): GenerateStudioApi {
  return {
    listImageModels: vi.fn().mockResolvedValue(["gpt-image-2", "flux-image"]),
    createImageJob: vi.fn(async (input) => created(input)),
    uploadImageReference: vi.fn().mockResolvedValue(undefined),
    confirmImageJob: vi.fn().mockResolvedValue({ id: "job-1", status: "queued" }),
    getImageJob: vi.fn().mockResolvedValue({
      id: "job-1",
      status: "queued",
      taskType: "image_generation",
      outputs: Array.from({ length: 4 }, (_, position) => ({ id: `step-${position + 1}`, position, outputName: `image-result-${position + 1}.png`, status: "pending", error: null, resultAvailable: false, expiresAt: null, expired: false })),
    }),
    getImageResultBlob: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })),
    retryImageOutput: vi.fn().mockResolvedValue({ id: "step-1", status: "pending" }),
    ...overrides,
  };
}

const hashFile = vi.fn(async (value: File) => value.name === "a.png" || value.name.startsWith("duplicate") ? "hash-a" : `hash-${value.name}`);

function renderStudio(studioApi = api(), props: Partial<React.ComponentProps<typeof GenerateStudio>> = {}) {
  return { studioApi, ...render(<GenerateStudio api={studioApi} hashFile={hashFile} {...props} />) };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  hashFile.mockClear();
});

describe("GenerateStudio input contract", () => {
  it("derives auto without references, source with references, and preserves an explicit ratio", () => {
    expect(deriveImageRatio(false, null)).toBe("auto");
    expect(deriveImageRatio(true, null)).toBe("source");
    expect(deriveImageRatio(true, "landscape")).toBe("landscape");
    expect(deriveImageRatio(false, "portrait")).toBe("portrait");
  });

  it("validates prompt, references, count, MIME type, and the 25 MiB boundary", () => {
    expect(validateGenerationInput({ prompt: " ", model: "gpt-image-2", count: 4, references: [] })).toContain("请输入提示词");
    expect(validateGenerationInput({ prompt: "x".repeat(8001), model: "gpt-image-2", count: 4, references: [] })).toContain("提示词不能超过 8000 字");
    expect(validateGenerationInput({ prompt: "draw", model: "", count: 4, references: [] })).toContain("请选择可用模型");
    expect(validateGenerationInput({ prompt: "draw", model: "m", count: 0, references: [] })).toContain("生成数量必须是 1 到 8 的整数");
    expect(validateGenerationInput({ prompt: "draw", model: "m", count: 9, references: [] })).toContain("生成数量必须是 1 到 8 的整数");
    expect(validateGenerationInput({ prompt: "draw", model: "m", count: 4, references: Array.from({ length: 11 }, (_, index) => file(`${index}.png`)) })).toContain("参考图最多 10 张");
    expect(validateGenerationInput({ prompt: "draw", model: "m", count: 4, references: [file("bad.gif", "image/gif")] })).toContain("仅支持 PNG/JPG/JPEG/WEBP");
    expect(validateGenerationInput({ prompt: "draw", model: "m", count: 4, references: [file("huge.png", "image/png", 25 * 1024 * 1024 + 1)] })).toContain("单张参考图不能超过 25 MiB");
    expect(validateGenerationInput({ prompt: "draw", model: "m", count: 8, references: [file("ok.webp", "image/webp", 25 * 1024 * 1024)] })).toEqual([]);
  });

  it("selects and drops references, removes SHA duplicates, reorders and deletes them", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    renderStudio();
    await screen.findByRole("option", { name: "gpt-image-2" });
    expect(screen.getByLabelText("画面比例")).toHaveValue("auto");
    expect(screen.getByLabelText("生成数量")).toHaveValue("4");

    fireEvent.change(screen.getByLabelText("添加参考图"), { target: { files: [file("a.png"), file("b.jpg", "image/jpeg"), file("duplicate-a.webp", "image/webp")] } });

    await waitFor(() => expect(screen.getAllByTestId("reference-name").map((node) => node.textContent)).toEqual(["a.png", "b.jpg"]));
    expect(screen.getByRole("status")).toHaveTextContent("已跳过重复参考图");
    expect(screen.getByLabelText("画面比例")).toHaveValue("source");

    fireEvent.click(screen.getByRole("button", { name: "下移 a.png" }));
    expect(screen.getAllByTestId("reference-name").map((node) => node.textContent)).toEqual(["b.jpg", "a.png"]);
    fireEvent.click(screen.getByRole("button", { name: "删除 b.jpg" }));
    expect(screen.getAllByTestId("reference-name").map((node) => node.textContent)).toEqual(["a.png"]);

    fireEvent.drop(screen.getByLabelText("参考图拖放区"), { dataTransfer: { files: [file("c.png")] } });
    await screen.findByText("c.png");
    fireEvent.change(screen.getByLabelText("画面比例"), { target: { value: "landscape" } });
    fireEvent.click(screen.getByRole("button", { name: "删除 a.png" }));
    fireEvent.click(screen.getByRole("button", { name: "删除 c.png" }));
    expect(screen.getByLabelText("画面比例")).toHaveValue("landscape");
  });
});

describe("GenerateStudio embedded variants", () => {
  it("requires references for single edit, redirects after confirmation, and does not render inline results", async () => {
    const studioApi = api();
    const onOpenTask = vi.fn();
    renderStudio(studioApi, { embedded: true, variant: "reference", selectedModel: "gpt-image-2", onOpenTask });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "按参考图改色" } });
    fireEvent.click(screen.getByRole("button", { name: "开始生成" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("至少添加一张参考图");
    fireEvent.change(screen.getByLabelText("添加参考图"), { target: { files: [file("sofa.png")] } });
    await screen.findByText("sofa.png");
    fireEvent.click(screen.getByRole("button", { name: "开始生成" }));
    await waitFor(() => expect(onOpenTask).toHaveBeenCalledWith("job-1"));
    expect(screen.queryByLabelText("本轮结果")).not.toBeInTheDocument();
  });

  it("hides reference upload and uses automatic ratio in prompt-only mode", async () => {
    const studioApi = api();
    renderStudio(studioApi, { embedded: true, variant: "prompt", selectedModel: "gpt-image-2" });
    expect(screen.queryByLabelText("添加参考图")).not.toBeInTheDocument();
    expect(screen.getByLabelText("画面比例")).toHaveValue("auto");
  });
});

describe("GenerateStudio submission pipeline", () => {
  it("submits only the latest eight confirmed context messages with the current prompt and real model", async () => {
    const studioApi = api();
    const messages = Array.from({ length: 10 }, (_, index) => ({ role: index % 2 ? "assistant" as const : "user" as const, content: `message-${index}` }));
    renderStudio(studioApi, { initialMessages: messages });
    await screen.findByRole("option", { name: "flux-image" });
    fireEvent.change(screen.getByLabelText("模型"), { target: { value: "flux-image" } });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "current prompt" } });
    fireEvent.click(screen.getByRole("button", { name: "开始生成" }));

    await waitFor(() => expect(studioApi.createImageJob).toHaveBeenCalledTimes(1));
    expect(studioApi.createImageJob).toHaveBeenCalledWith({
      prompt: "current prompt",
      model: "flux-image",
      ratio: "auto",
      count: 4,
      references: [],
      messages: messages.slice(-8),
    }, expect.any(AbortSignal));
    await waitFor(() => expect(studioApi.confirmImageJob).toHaveBeenCalledWith("job-1", expect.any(AbortSignal)));
    expect(await screen.findByText("已提交 4 张生成任务")).toBeInTheDocument();
  });

  it("uploads references with at most two workers and retries only a missing upload without creating twice", async () => {
    let active = 0;
    let maximum = 0;
    let failedSecond = false;
    const attempts: string[] = [];
    const uploadImageReference = vi.fn(async (_jobId: string, referenceId: string) => {
      active += 1;
      maximum = Math.max(maximum, active);
      attempts.push(referenceId);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (referenceId === "ref-2" && !failedSecond) {
        failedSecond = true;
        throw new Error("upload unavailable");
      }
    });
    const studioApi = api({ uploadImageReference });
    renderStudio(studioApi);
    await screen.findByRole("option", { name: "gpt-image-2" });
    fireEvent.change(screen.getByLabelText("添加参考图"), { target: { files: [file("1.png"), file("2.png"), file("3.png")] } });
    await screen.findByText("3.png");
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "edit these" } });
    fireEvent.click(screen.getByRole("button", { name: "开始生成" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("upload unavailable");
    expect(studioApi.createImageJob).toHaveBeenCalledTimes(1);
    expect(studioApi.confirmImageJob).not.toHaveBeenCalled();
    expect(maximum).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "重试缺失上传" }));
    await waitFor(() => expect(studioApi.confirmImageJob).toHaveBeenCalledTimes(1));
    expect(studioApi.createImageJob).toHaveBeenCalledTimes(1);
    expect(attempts.filter((id) => id === "ref-1")).toHaveLength(1);
    expect(attempts.filter((id) => id === "ref-2")).toHaveLength(2);
    expect(attempts.filter((id) => id === "ref-3")).toHaveLength(1);
    expect(maximum).toBe(2);
  });
});

describe("GenerateStudio results", () => {
  it("keeps V slots ordered by position, retries a failed slot, and uses a successful result for the next edit without auto-submit", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:result");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const studioApi = api({
      getImageJob: vi.fn().mockResolvedValue({
        id: "job-1",
        status: "completed",
        taskType: "image_generation",
        outputs: [
          { id: "step-3", position: 2, outputName: "three.png", status: "pending", error: null, resultAvailable: false, expiresAt: null, expired: false },
          { id: "step-1", position: 0, outputName: "one.png", status: "succeeded", error: null, resultAvailable: true, expiresAt: null, expired: false },
          { id: "step-2", position: 1, outputName: "two.png", status: "failed", error: "upstream failed", resultAvailable: false, expiresAt: null, expired: false },
        ],
      }),
      retryImageOutput: vi.fn().mockResolvedValue({ id: "step-2", status: "pending" }),
    });
    renderStudio(studioApi);
    await screen.findByRole("option", { name: "gpt-image-2" });
    fireEvent.change(screen.getByLabelText("生成数量"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "draw variants" } });
    fireEvent.click(screen.getByRole("button", { name: "开始生成" }));

    await waitFor(() => expect(screen.getAllByTestId("image-slot").map((slot) => slot.getAttribute("data-position"))).toEqual(["0", "1", "2"]));
    expect(within(screen.getAllByTestId("image-slot")[0]).getByText("V1")).toBeInTheDocument();
    expect(within(screen.getAllByTestId("image-slot")[1]).getByText("V2")).toBeInTheDocument();
    expect(within(screen.getAllByTestId("image-slot")[2]).getByText("V3")).toBeInTheDocument();

    const retryButton = await screen.findByRole("button", { name: "重试 V2" });
    fireEvent.click(retryButton);
    await waitFor(() => expect(studioApi.retryImageOutput).toHaveBeenCalledWith("job-1", "step-2", expect.any(AbortSignal)));
    expect(within(screen.getAllByTestId("image-slot")[1]).getByText("等待中")).toBeInTheDocument();

    const continueButton = await within(screen.getAllByTestId("image-slot")[0]).findByRole("button", { name: "继续修改 V1" });
    fireEvent.click(continueButton);
    await waitFor(() => expect(screen.getByTestId("reference-name")).toHaveTextContent("one.png"));
    expect(screen.getByText("已选择 V1 作为下一轮第一张参考图")).toBeInTheDocument();
    expect(studioApi.createImageJob).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("正在创建任务…")).not.toBeInTheDocument();
    expect(document.querySelector("canvas")).toBeNull();
    expect(source).not.toMatch(/drawImage|getContext\s*\(|toDataURL|toBlob\s*\(/);
  });

  it("shows the real model-service error and never offers a fake success path", async () => {
    const studioApi = api({ listImageModels: vi.fn().mockRejectedValue(new Error("模型服务未连接")) });
    renderStudio(studioApi);
    expect(await screen.findByRole("alert")).toHaveTextContent("模型服务未连接");
    expect(screen.getByRole("button", { name: "开始生成" })).toBeDisabled();
    expect(screen.queryByText(/演示|模拟成功|假数据/)).not.toBeInTheDocument();
  });
});