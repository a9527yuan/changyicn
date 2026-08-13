import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "./SettingsPage";
import type { BridgeStatus } from "./service-status";

const onlineStatus: BridgeStatus = {
  online: true,
  lastHeartbeat: "2026-07-25T08:09:10.000Z",
  models: ["bridge-reported-model"],
  mode: "dual",
  maxWorkers: 2,
  activeWorkers: 2,
  degradedUntil: null,
  degradeReason: null,
  authBlocked: false,
};

const createApi = (overrides: Partial<{
  getBridgeStatus(signal?: AbortSignal): Promise<BridgeStatus>;
  listImageModels(signal?: AbortSignal): Promise<string[]>;
}> = {}) => ({
  getBridgeStatus: vi.fn().mockResolvedValue(onlineStatus),
  listImageModels: vi.fn().mockResolvedValue(["gpt-image-2", "gemini-2.5-flash-image"]),
  ...overrides,
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SettingsPage", () => {
  it("shows the real bridge state, heartbeat, and image models", async () => {
    const api = createApi();
    render(<SettingsPage api={api} draftStore={{ clear: vi.fn() }} />);

    expect(screen.getByRole("status")).toHaveTextContent("正在读取服务状态");
    const bridge = await screen.findByLabelText("桥接服务状态");
    expect(within(bridge).getByText("在线")).toBeInTheDocument();
    expect(within(bridge).getByText(/2026/)).toBeInTheDocument();
    const models = screen.getByLabelText("图片模型列表");
    expect(within(models).getByText("gpt-image-2")).toBeInTheDocument();
    expect(within(models).getByText("gemini-2.5-flash-image")).toBeInTheDocument();
    expect(api.getBridgeStatus).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(api.listImageModels).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("shows truthful offline and empty-model states", async () => {
    const api = createApi({
      getBridgeStatus: vi.fn().mockResolvedValue({ ...onlineStatus, online: false, lastHeartbeat: null, models: [], mode: "single", activeWorkers: 0 }),
      listImageModels: vi.fn().mockResolvedValue([]),
    });
    render(<SettingsPage api={api} draftStore={{ clear: vi.fn() }} />);

    expect(await screen.findByText("离线")).toBeInTheDocument();
    expect(screen.getByText(/尚未收到心跳/)).toBeInTheDocument();
    expect(screen.getByText("当前没有可用图片模型")).toBeInTheDocument();
  });

  it("keeps successful data visible when the other service fails and refreshes both", async () => {
    const getBridgeStatus = vi.fn()
      .mockResolvedValueOnce(onlineStatus)
      .mockResolvedValueOnce({ ...onlineStatus, online: false, lastHeartbeat: null, models: [], mode: "single", activeWorkers: 0 });
    const listImageModels = vi.fn()
      .mockRejectedValueOnce(new Error("models offline"))
      .mockResolvedValueOnce(["recovered-model"]);
    const api = createApi({ getBridgeStatus, listImageModels });
    render(<SettingsPage api={api} draftStore={{ clear: vi.fn() }} />);

    expect(await screen.findByText("在线")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("图片模型读取失败");
    fireEvent.click(screen.getByRole("button", { name: "刷新服务状态" }));

    expect(await screen.findByText("recovered-model")).toBeInTheDocument();
    expect(screen.getByText("离线")).toBeInTheDocument();
    await waitFor(() => {
      expect(getBridgeStatus).toHaveBeenCalledTimes(2);
      expect(listImageModels).toHaveBeenCalledTimes(2);
    });
  });

  it("requires an explicit second confirmation before clearing only local drafts", async () => {
    const clear = vi.fn().mockResolvedValue(undefined);
    const api = createApi();
    render(<SettingsPage api={api} draftStore={{ clear }} />);
    await screen.findByText("在线");

    fireEvent.click(screen.getByRole("button", { name: "清除本地草稿" }));
    expect(clear).not.toHaveBeenCalled();
    expect(screen.getByText("此操作只会删除此浏览器中的草稿，不会删除服务器任务。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认清除本地草稿" }));

    await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
    expect(screen.getByText("本地草稿已清除")).toBeInTheDocument();
    expect(api.getBridgeStatus).toHaveBeenCalledTimes(1);
    expect(api.listImageModels).toHaveBeenCalledTimes(1);
  });

  it("reports local draft deletion failures and allows canceling confirmation", async () => {
    const clear = vi.fn().mockRejectedValue(new Error("indexeddb blocked"));
    render(<SettingsPage api={createApi()} draftStore={{ clear }} />);
    await screen.findByText("在线");

    fireEvent.click(screen.getByRole("button", { name: "清除本地草稿" }));
    fireEvent.click(screen.getByRole("button", { name: "取消清除" }));
    expect(clear).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "清除本地草稿" }));
    fireEvent.click(screen.getByRole("button", { name: "确认清除本地草稿" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("本地草稿清除失败");
  });
});
