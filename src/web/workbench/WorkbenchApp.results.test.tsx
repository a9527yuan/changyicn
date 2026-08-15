import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApp } from "./WorkbenchApp";

const legacyTaskName = "\u771F\u5B9E\u5B8C\u6210\u4EFB\u52A1";

const json = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

describe("WorkbenchApp merged result route", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/#/tasks/job-1");
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:real-result");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) return json({ kind: "admin", permissions: ["batch", "free", "results"] });
      if (url.includes("/api/tasks")) return json({ tasks: [{
        id: "job-1", displayName: legacyTaskName, taskType: "sofa_pipeline", status: "completed",
        total: 1, succeeded: 1, failed: 0, pending: 0, claimed: 0, queuePosition: null,
        createdAt: "2026-07-25T01:00:00.000Z", updatedAt: "2026-07-25T02:00:00.000Z",
        expiresAt: "2027-07-26T01:00:00.000Z",
      }] });
      if (url.includes("/api/jobs/job-1/results/step-1")) return new Response(
        new Blob(["image"], { type: "image/png" }),
      );
      if (url.includes("/api/jobs/job-1")) return json({
        job: { id: "job-1", display_name: legacyTaskName, created_at: "2026-07-25T01:00:00.000Z", task_type: "sofa_pipeline", status: "completed" },
        steps: [{
          id: "step-1", scene_id: "scene-1", position: 0, source_name: "客厅.png",
          output_name: "server.png", kind: "side", status: "succeeded", error: null,
          result_asset_key: "result/job-1/step-1", result_expires_at: "2027-07-26T01:00:00.000Z",
        }],
      });
      return json({});
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders a legacy-linked task and its downloadable result in one page", async () => {
    render(<WorkbenchApp />);

    expect(await screen.findByRole("heading", { name: "2026/07/25 09:00" })).toBeInTheDocument();
    expect(screen.queryByText(legacyTaskName)).not.toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "server.png" })).toHaveAttribute("src", "blob:real-result");
    expect(within(screen.getByRole("region", { name: "实时结果画廊" })).getByText("侧面")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载已选 0 张" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "勾选下载此图" }));
    expect(screen.getByRole("button", { name: "下载已选 1 张" })).toBeEnabled();
    expect(window.location.hash).toBe("#/results/job-1");
  });
});
