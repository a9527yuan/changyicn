import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UploadWorkspace } from "./UploadWorkspace";
import { routeFromHash } from "./WorkbenchApp";

afterEach(cleanup);

const api = {
  listImageModels: vi.fn().mockResolvedValue(["gpt-image-2"]),
  createBatchJob: vi.fn(),
  uploadBatchMain: vi.fn(),
  uploadBatchSupport: vi.fn(),
  uploadBatchScene: vi.fn(),
  confirmBatchJob: vi.fn(),
};

describe("batch-only upload workspace", () => {
  it("shows only batch processing", async () => {
    render(<UploadWorkspace api={api as never} onOpenTask={vi.fn()} />);

    await screen.findByText("GPT Image 2");
    expect(screen.queryByRole("navigation", { name: "上传模式" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "单张改图" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "提示词生图" })).not.toBeInTheDocument();
    expect(screen.getByTestId("upload-pane-batch")).toBeInTheDocument();
  });

  it("normalizes removed upload modes to batch", () => {
    expect(routeFromHash("#/upload/reference")).toEqual({ page: "upload" });
    expect(routeFromHash("#/upload/prompt")).toEqual({ page: "upload" });
    expect(routeFromHash("#/create/reference")).toEqual({ page: "upload" });
    expect(routeFromHash("#/create/generate")).toEqual({ page: "upload" });
  });
});
