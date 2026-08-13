import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi } from "../lib/workbench-api";
import { AuthProvider, useAuth } from "./AuthProvider";
import type { Session } from "./types";

const session = { kind: "admin" as const, permissions: ["batch", "free", "results"] as const };
const CANVAS_LOGOUT_EVENT = "changyi:canvas-logout";

class MockBroadcastChannel {
  static instances: MockBroadcastChannel[] = [];

  readonly close = vi.fn();
  readonly postMessage = vi.fn();
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(readonly name: string) {
    MockBroadcastChannel.instances.push(this);
  }

  emit(data: unknown) {
    this.onmessage?.(new MessageEvent("message", { data }));
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function SessionProbe() {
  const auth = useAuth();
  return (
    <section>
      <span>会话：{auth.session?.kind}</span>
      <button type="button" onClick={() => void auth.logout()}>退出登录</button>
    </section>
  );
}
function NamedSessionProbe({ name }: { name: string }) {
  const auth = useAuth();
  return <span>{name}：{auth.session?.kind}</span>;
}

describe("AuthProvider", () => {
  beforeEach(() => {
    MockBroadcastChannel.instances = [];
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("BroadcastChannel", undefined);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("restores the HttpOnly cookie session with one me request", async () => {
    vi.mocked(fetch).mockResolvedValue(json(session));

    render(<AuthProvider><SessionProbe /></AuthProvider>);

    expect(screen.getByText("正在恢复会话")).toBeInTheDocument();
    expect(await screen.findByText("会话：admin")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/api/auth/me", {
      credentials: "same-origin",
      method: "GET",
    });
  });

  it("shows the only password login after me returns 401", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ code: "UNAUTHORIZED", message: "Unauthorized" }, 401));

    render(<AuthProvider><SessionProbe /></AuthProvider>);

    expect(await screen.findByRole("heading", { name: "登录" })).toBeInTheDocument();
    expect(screen.getByLabelText("密码")).toHaveAttribute("type", "password");
    expect(screen.queryByText("管理员")).not.toBeInTheDocument();
    expect(screen.queryByText("员工")).not.toBeInTheDocument();
    expect(screen.queryByText("客户")).not.toBeInTheDocument();
  });

  it("keeps an incorrect password retryable and announces a Chinese error", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ code: "UNAUTHORIZED", message: "Unauthorized" }, 401))
      .mockResolvedValueOnce(json({ code: "UNAUTHORIZED", message: "Unauthorized" }, 401));
    render(<AuthProvider><SessionProbe /></AuthProvider>);
    const password = await screen.findByLabelText("密码");

    fireEvent.change(password, { target: { value: "wrong-password" } });
    fireEvent.click(screen.getByRole("button", { name: "登录工作台" }));

    const error = await screen.findByRole("alert");
    expect(error).toHaveAttribute("aria-live", "polite");
    expect(error).toHaveTextContent("密码错误，请重新输入");
    expect(password).toHaveValue("wrong-password");
  });

  it("keeps the authenticated session only in React memory after login", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ code: "UNAUTHORIZED", message: "Unauthorized" }, 401))
      .mockResolvedValueOnce(json(session));
    const localStorageSpy = vi.spyOn(Storage.prototype, "setItem");
    render(<AuthProvider><SessionProbe /></AuthProvider>);
    const password = await screen.findByLabelText("密码");

    fireEvent.change(password, { target: { value: "correct-password" } });
    fireEvent.click(screen.getByRole("button", { name: "登录工作台" }));

    expect(await screen.findByText("会话：admin")).toBeInTheDocument();
    expect(screen.queryByLabelText("密码")).not.toBeInTheDocument();
    expect(localStorageSpy).not.toHaveBeenCalled();
  });

  it("announces explicit logout exactly once before clearing the session", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ ok: true }));
    render(<AuthProvider><SessionProbe /></AuthProvider>);
    const logoutButton = await screen.findByRole("button");
    const onCanvasLogout = vi.fn(() => {
      expect(logoutButton).toBeInTheDocument();
    });
    window.addEventListener(CANVAS_LOGOUT_EVENT, onCanvasLogout);

    fireEvent.click(logoutButton);

    expect(await screen.findByRole("heading")).toBeInTheDocument();
    expect(onCanvasLogout).toHaveBeenCalledTimes(1);
    window.removeEventListener(CANVAS_LOGOUT_EVENT, onCanvasLogout);
  });

  it("announces a later API 401 before returning to login", async () => {
    const api = new WorkbenchApi();
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ code: "SESSION_EXPIRED", message: "expired" }, 401));
    render(<AuthProvider api={api}><SessionProbe /></AuthProvider>);
    await screen.findByRole("button");
    const onCanvasLogout = vi.fn();
    window.addEventListener(CANVAS_LOGOUT_EVENT, onCanvasLogout);

    await act(async () => {
      await api.getJson("/tasks").catch(() => undefined);
    });

    expect(await screen.findByRole("heading")).toBeInTheDocument();
    expect(onCanvasLogout).toHaveBeenCalledTimes(1);
    window.removeEventListener(CANVAS_LOGOUT_EVENT, onCanvasLogout);
  });

  it("broadcasts explicit logout without storing credentials", async () => {
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ ok: true }));
    const localStorageSpy = vi.spyOn(Storage.prototype, "setItem");
    const sessionStorageSpy = vi.spyOn(sessionStorage, "setItem");
    render(<AuthProvider><SessionProbe /></AuthProvider>);
    const logoutButton = await screen.findByRole("button");

    expect(MockBroadcastChannel.instances).toHaveLength(1);
    fireEvent.click(logoutButton);

    expect(await screen.findByRole("heading")).toBeInTheDocument();
    expect(MockBroadcastChannel.instances).toHaveLength(2);
    expect(MockBroadcastChannel.instances[1].name).toBe("changyi-auth");
    expect(MockBroadcastChannel.instances[1].postMessage).toHaveBeenCalledOnce();
    expect(MockBroadcastChannel.instances[1].postMessage).toHaveBeenCalledWith({ type: "logout" });
    expect(MockBroadcastChannel.instances[1].close).toHaveBeenCalledOnce();
    expect(localStorageSpy).not.toHaveBeenCalled();
    expect(sessionStorageSpy).not.toHaveBeenCalled();
  });

  it("accepts remote logout without echoing it and closes the subscription", async () => {
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
    vi.mocked(fetch).mockResolvedValue(json(session));
    const localStorageSpy = vi.spyOn(Storage.prototype, "setItem");
    const sessionStorageSpy = vi.spyOn(sessionStorage, "setItem");
    const onCanvasLogout = vi.fn();
    window.addEventListener(CANVAS_LOGOUT_EVENT, onCanvasLogout);
    const view = render(<AuthProvider><SessionProbe /></AuthProvider>);
    const logoutButton = await screen.findByRole("button");

    expect(MockBroadcastChannel.instances).toHaveLength(1);
    const channel = MockBroadcastChannel.instances[0];
    expect(channel.name).toBe("changyi-auth");
    act(() => channel.emit({ type: "not-logout" }));
    expect(logoutButton).toBeInTheDocument();

    act(() => channel.emit({ type: "logout" }));

    expect(await screen.findByRole("heading")).toBeInTheDocument();
    expect(onCanvasLogout).toHaveBeenCalledTimes(1);
    expect(channel.postMessage).not.toHaveBeenCalled();
    expect(MockBroadcastChannel.instances).toHaveLength(1);
    expect(localStorageSpy).not.toHaveBeenCalled();
    expect(sessionStorageSpy).not.toHaveBeenCalled();
    view.unmount();
    expect(channel.close).toHaveBeenCalledOnce();
    window.removeEventListener(CANVAS_LOGOUT_EVENT, onCanvasLogout);
  });

  it("does not restore a pending session after remote logout", async () => {
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
    const api = new WorkbenchApi();
    let resolveSession!: (value: Session) => void;
    const pendingSession = new Promise<Session>((resolve) => {
      resolveSession = resolve;
    });
    vi.spyOn(api, "me").mockReturnValue(pendingSession);
    render(<AuthProvider api={api}><SessionProbe /></AuthProvider>);
    expect(MockBroadcastChannel.instances).toHaveLength(1);

    act(() => MockBroadcastChannel.instances[0].emit({ type: "logout" }));
    expect(await screen.findByRole("heading")).toBeInTheDocument();

    await act(async () => {
      resolveSession(session);
      await pendingSession;
    });

    expect(screen.getByRole("heading")).toBeInTheDocument();
    expect(MockBroadcastChannel.instances[0].postMessage).not.toHaveBeenCalled();
  });

  it("logs out through the API and returns to the password login", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ ok: true }));
    render(<AuthProvider><SessionProbe /></AuthProvider>);
    await screen.findByText("会话：admin");

    fireEvent.click(screen.getByRole("button", { name: "退出登录" }));

    expect(await screen.findByRole("heading", { name: "登录" })).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith("/api/auth/logout", {
      credentials: "same-origin",
      headers: { "X-Changyi-Request": "workbench" },
      method: "POST",
    });
  });

  it("invalidates an active session when the shared API broadcasts a 401", async () => {
    const api = new WorkbenchApi();
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ code: "SESSION_EXPIRED", message: "登录已过期" }, 401));
    render(
      <AuthProvider api={api}>
        <SessionProbe />
        <button type="button" onClick={() => void api.getJson("/tasks").catch(() => undefined)}>
          读取任务
        </button>
      </AuthProvider>,
    );
    await screen.findByText("会话：admin");

    fireEvent.click(screen.getByRole("button", { name: "读取任务" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "登录" })).toBeInTheDocument();
    });
  });

  it("restores once without getting stuck under React StrictMode", async () => {
    vi.mocked(fetch).mockResolvedValue(json(session));

    render(<StrictMode><AuthProvider><SessionProbe /></AuthProvider></StrictMode>);

    expect(await screen.findByText("会话：admin")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("keys concurrent restoration and retry cleanup by API client", async () => {
    const apiA = new WorkbenchApi();
    const apiB = new WorkbenchApi();
    let resolveA!: (value: Session) => void;
    let resolveB!: (value: Session) => void;
    const pendingA = new Promise<Session>((resolve) => { resolveA = resolve; });
    const pendingB = new Promise<Session>((resolve) => { resolveB = resolve; });
    const meA = vi.spyOn(apiA, "me").mockReturnValue(pendingA);
    const meB = vi.spyOn(apiB, "me").mockReturnValue(pendingB);
    const first = render(
      <>
        <AuthProvider api={apiA}><NamedSessionProbe name="A1" /></AuthProvider>
        <AuthProvider api={apiA}><NamedSessionProbe name="A2" /></AuthProvider>
        <AuthProvider api={apiB}><NamedSessionProbe name="B" /></AuthProvider>
      </>,
    );

    expect(meA).toHaveBeenCalledTimes(1);
    expect(meB).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveB({ kind: "staff", permissions: ["batch"] });
      resolveA({ kind: "admin", permissions: ["batch", "free", "results"] });
      await Promise.all([pendingA, pendingB]);
    });
    expect(screen.getByText("A1：admin")).toBeInTheDocument();
    expect(screen.getByText("A2：admin")).toBeInTheDocument();
    expect(screen.getByText("B：staff")).toBeInTheDocument();
    first.unmount();

    const retryApi = new WorkbenchApi();
    const retryMe = vi.spyOn(retryApi, "me")
      .mockRejectedValueOnce(new Error("temporary failure"))
      .mockResolvedValueOnce({ kind: "customer", permissions: ["results"] });
    const failed = render(
      <AuthProvider api={retryApi}><NamedSessionProbe name="retry" /></AuthProvider>,
    );
    await screen.findByRole("heading", { name: "登录" });
    failed.unmount();

    render(<AuthProvider api={retryApi}><NamedSessionProbe name="retry" /></AuthProvider>);
    expect(await screen.findByText("retry：customer")).toBeInTheDocument();
    expect(retryMe).toHaveBeenCalledTimes(2);
  });});
