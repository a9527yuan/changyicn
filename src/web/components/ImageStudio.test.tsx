import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageStudio, type ImagePipelineApi } from "./ImageStudio";

const file = (name: string) => new File([name], name, { type: "image/png" });

function api(overrides: Partial<ImagePipelineApi> = {}): ImagePipelineApi {
  return {
    loadImageModels: vi.fn().mockResolvedValue(["gpt-image-2"]),
    bridgeStatus: vi.fn().mockResolvedValue({ online: true }),
    createImageJob: vi.fn().mockResolvedValue({
      id: "job-1", status: "draft", taskType: "image_reference_edit", expiresAt: "2026-07-19T00:00:00.000Z",
      references: [{ id: "r1", sourceName: "b.png", position: 0 }, { id: "r2", sourceName: "a.png", position: 1 }],
      outputs: [{ id: "s1", position: 0, outputName: "image-result-01.png", status: "pending" }, { id: "s2", position: 1, outputName: "image-result-02.png", status: "pending" }],
    }),
    uploadImageReference: vi.fn(),
    confirmImageJob: vi.fn().mockResolvedValue({ id: "job-1", status: "queued" }),
    retryImageOutput: vi.fn().mockResolvedValue({ id: "s1", status: "pending" }),
    status: vi.fn().mockResolvedValue({ job: { status: "queued" }, outputs: [{ id: "s1", position: 0, status: "pending" }, { id: "s2", position: 1, status: "pending" }] }),
    fetchResult: vi.fn(),
    ...overrides,
  };
}

describe("ImageStudio round orchestration", () => {
  beforeEach(() => { vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:result"); vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("freezes ordered references, creates once, uploads by returned position, and confirms once", async () => {
    const client = api();
    const view = render(<ImageStudio apiFactory={() => client} />);
    fireEvent.change(screen.getByLabelText("网站访问口令"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "加载模型" }));
    await waitFor(() => expect(screen.getByLabelText("生成模型")).toHaveValue("gpt-image-2"));
    expect(screen.getByText("GPT Image 2 固定双通道已就绪")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "现代客厅" } });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [file("a.png"), file("b.png")] } });
    fireEvent.click(screen.getByRole("button", { name: "将 b.png 前移" }));
    fireEvent.click(screen.getByRole("button", { name: "增加生成数量" }));
    fireEvent.click(screen.getByRole("button", { name: "开始自由生图" }));

    await waitFor(() => expect(client.confirmImageJob).toHaveBeenCalledTimes(1));
    expect(client.createImageJob).toHaveBeenCalledWith(expect.objectContaining({ prompt: "现代客厅", count: 2, references: ["b.png", "a.png"] }));
    expect(vi.mocked(client.uploadImageReference).mock.calls.map((call) => [call[1], (call[2] as File).name])).toEqual([["r1", "b.png"], ["r2", "a.png"]]);
    expect(screen.getAllByTestId("output-card")).toHaveLength(2);
  });

  it("retries a failed output without regenerating successful outputs", async () => {
    const client = api({ createImageJob: vi.fn().mockResolvedValue({ id: "job-1", status: "draft", taskType: "image_generation", references: [], outputs: [{ id: "s1", position: 0, outputName: "image-result-01.png", status: "pending" }, { id: "s2", position: 1, outputName: "image-result-02.png", status: "pending" }] }), status: vi.fn().mockResolvedValue({ job: { status: "running" }, outputs: [{ id: "bad", position: 0, status: "failed", error: "失败" }, { id: "ok", position: 1, status: "succeeded", resultAvailable: false }] }) });
    render(<ImageStudio apiFactory={() => client} initialCode="secret" initialModels={["gpt-image-2"]} />);
    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "测试" } });
    fireEvent.click(screen.getByRole("button", { name: "增加生成数量" }));
    fireEvent.click(screen.getByRole("button", { name: "开始自由生图" }));
    await waitFor(() => screen.getByRole("button", { name: "重试 V1" }));
    fireEvent.click(screen.getByRole("button", { name: "重试 V1" }));
    expect(client.retryImageOutput).toHaveBeenCalledWith("job-1", "bad");
  });
});



