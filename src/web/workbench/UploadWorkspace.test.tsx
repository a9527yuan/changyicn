import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UploadWorkspace } from "./UploadWorkspace";

afterEach(cleanup);

const api = () => ({
  listImageModels: vi.fn().mockResolvedValue(["gpt-image-2", "gemini-3.1-flash-image"]),
  createBatchJob: vi.fn(),
  uploadBatchMain: vi.fn(),
  uploadBatchSupport: vi.fn(),
  uploadBatchScene: vi.fn(),
  confirmBatchJob: vi.fn(),
  createImageJob: vi.fn(),
  uploadImageReference: vi.fn(),
  confirmImageJob: vi.fn(),
  getImageJob: vi.fn(),
  getImageResultBlob: vi.fn(),
  retryImageOutput: vi.fn(),
});

describe("UploadWorkspace", () => {
  it("shows the fixed Gemini-first policy without a model selector", async () => {
    render(<UploadWorkspace api={api() as never} onOpenTask={vi.fn()} />);
    expect(await screen.findByText("Gemini 3.1 Flash Image")).toBeInTheDocument();
    expect(screen.getByText(/GPT Image 2/)).toBeInTheDocument();
    expect(document.querySelector('select[aria-label="图片模型"]')).toBeNull();
  });

  it("blocks new work when the Gemini primary model is unavailable", async () => {
    const client = api();
    client.listImageModels.mockResolvedValue(["gpt-image-2"]);
    render(<UploadWorkspace api={client as never} onOpenTask={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Gemini");
    expect(screen.queryByTestId("upload-pane-batch")).not.toBeInTheDocument();
  });
  it("keeps three focused creation modes and preserves each mounted draft", async () => {
    render(<UploadWorkspace api={api() as never} onOpenTask={vi.fn()} />);
    await screen.findByText("Gemini 3.1 Flash Image");
    expect(screen.getByRole("button", { name: "批量处理" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "单张改图" }));
    const referencePane = screen.getByTestId("upload-pane-reference");
    expect(within(referencePane).getByLabelText("添加参考图")).toHaveAttribute("multiple");
    fireEvent.change(within(referencePane).getByLabelText("提示词"), { target: { value: "保留这段改图要求" } });

    fireEvent.click(screen.getByRole("button", { name: "提示词生图" }));
    const promptPane = screen.getByTestId("upload-pane-prompt");
    expect(within(promptPane).queryByLabelText("添加参考图")).not.toBeInTheDocument();
    fireEvent.change(within(promptPane).getByLabelText("提示词"), { target: { value: "奶油色客厅" } });

    fireEvent.click(screen.getByRole("button", { name: "单张改图" }));
    expect(within(referencePane).getByLabelText("提示词")).toHaveValue("保留这段改图要求");
    fireEvent.click(screen.getByRole("button", { name: "提示词生图" }));
    expect(within(promptPane).getByLabelText("提示词")).toHaveValue("奶油色客厅");
  });

  it("loads image models once for all three modes", async () => {
    const client = api();
    render(<UploadWorkspace api={client as never} onOpenTask={vi.fn()} />);
    await waitFor(() => expect(client.listImageModels).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "单张改图" }));
    fireEvent.click(screen.getByRole("button", { name: "提示词生图" }));
    expect(client.listImageModels).toHaveBeenCalledTimes(1);
  });
});
