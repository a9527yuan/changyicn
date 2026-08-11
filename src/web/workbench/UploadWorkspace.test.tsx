import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UploadWorkspace } from "./UploadWorkspace";

afterEach(cleanup);

const api = () => ({
  listImageModels: vi.fn().mockResolvedValue(["gpt-image-2"]),
  createBatchJob: vi.fn(),
  uploadBatchMain: vi.fn(),
  uploadBatchSupport: vi.fn(),
  uploadBatchScene: vi.fn(),
  confirmBatchJob: vi.fn(),
});

describe("UploadWorkspace", () => {
  it("shows the fixed GPT dual-channel policy without a model selector", async () => {
    render(<UploadWorkspace api={api() as never} onOpenTask={vi.fn()} />);
    expect(await screen.findByText("GPT Image 2")).toBeInTheDocument();
    expect(screen.getByText("固定双通道")).toBeInTheDocument();
    expect(screen.queryByText(/Gemini/)).not.toBeInTheDocument();
    expect(document.querySelector('select[aria-label="图片模型"]')).toBeNull();
  });

  it("blocks new work when GPT Image 2 is unavailable", async () => {
    const client = api();
    client.listImageModels.mockResolvedValue(["gemini-3.1-flash-image"]);
    render(<UploadWorkspace api={client as never} onOpenTask={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("gpt-image-2");
    expect(screen.queryByTestId("upload-pane-batch")).not.toBeInTheDocument();
  });
});
