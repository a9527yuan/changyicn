import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResultGroup } from "../lib/api";
import { ResultsLibrary } from "./ResultsLibrary";

const active: ResultGroup = { id: "new", taskType: "image_generation", createdAt: "2026-07-18T10:00:00Z", expiresAt: "2026-07-18T12:00:00Z", expired: false, status: "completed", outputs: [{ id: "s1", position: 0, outputName: "one.png", status: "succeeded", downloadable: true }] };
const expired: ResultGroup = { id: "old", taskType: "sofa_pipeline", createdAt: "2026-07-17T08:00:00Z", expiresAt: "2026-07-18T08:00:00Z", expired: true, status: "completed", outputs: [{ id: "s2", position: 0, outputName: "old.png", status: "succeeded", downloadable: false }] };
const running: ResultGroup = { id: "running", taskType: "sofa_pipeline", createdAt: "2026-07-18T11:00:00Z", expiresAt: "2026-07-19T11:00:00Z", expired: false, status: "running", outputs: [{ id: "s3", position: 0, outputName: "pending.png", status: "pending", downloadable: false }] };

describe("ResultsLibrary", () => {
  beforeEach(() => { vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:download"); vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined); vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("filters, sorts newest first, and shows expiry states", async () => {
    const listResults = vi.fn().mockResolvedValue([expired, running, active]);
    render(<ResultsLibrary accessCode="owner" apiFactory={() => ({ listResults, fetchResult: vi.fn() })} now={() => new Date("2026-07-18T10:30:00Z").getTime()} />);
    await waitFor(() => expect(listResults).toHaveBeenCalledWith("all"));
    expect(screen.getAllByTestId("result-group").map((node) => node.getAttribute("data-job"))).toEqual(["new", "old"]);
    expect(screen.queryByText("pending.png")).not.toBeInTheDocument();
    expect(screen.getByText("即将到期")).toBeInTheDocument();
    expect(screen.getByText("已过期")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "自由生图" }));
    await waitFor(() => expect(listResults).toHaveBeenLastCalledWith("image"));
  });

  it("disables expired downloads and fetches an active output", async () => {
    const fetchResult = vi.fn().mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    render(<ResultsLibrary accessCode="owner" apiFactory={() => ({ listResults: vi.fn().mockResolvedValue([active, expired]), fetchResult })} now={() => new Date("2026-07-18T10:30:00Z").getTime()} />);
    const activeButton = await screen.findByRole("button", { name: "下载 one.png" });
    expect(screen.getByRole("button", { name: "下载 old.png" })).toBeDisabled();
    fireEvent.click(activeButton);
    await waitFor(() => expect(fetchResult).toHaveBeenCalledWith("new", "s1"));
  });
  it("loads image thumbnails and opens a large preview", async () => {
    const fetchResult = vi.fn().mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    render(<ResultsLibrary accessCode="owner" apiFactory={() => ({ listResults: vi.fn().mockResolvedValue([active]), fetchResult })} now={() => new Date("2026-07-18T10:30:00Z").getTime()} />);
    expect(await screen.findByRole("img", { name: "one.png" })).toHaveAttribute("src", "blob:download");
    expect(fetchResult).toHaveBeenCalledWith("new", "s1");
    fireEvent.click(screen.getByRole("button", { name: "Preview one.png" }));
    expect(screen.getByRole("dialog", { name: "one.png" })).toBeInTheDocument();
  });
});

