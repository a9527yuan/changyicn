import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi } from "../lib/workbench-api";
import { AuthProvider, useAuth } from "./AuthProvider";
import type { Session } from "./types";

const session = { kind: "admin" as const, permissions: ["batch", "free", "results"] as const };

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
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("restores the HttpOnly cookie session with one me request", async () => {
    vi.mocked(fetch).mockResolvedValue(json(session));

    render(<AuthProvider><SessionProbe /></AuthProvider>);

    expect(screen.getByText("正在恢复工作台")).toBeInTheDocument();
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

    expect(await screen.findByRole("heading", { name: "畅易图像工作台" })).toBeInTheDocument();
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

  it("logs out through the API and returns to the password login", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ ok: true }));
    render(<AuthProvider><SessionProbe /></AuthProvider>);
    await screen.findByText("会话：admin");

    fireEvent.click(screen.getByRole("button", { name: "退出登录" }));

    expect(await screen.findByRole("heading", { name: "畅易图像工作台" })).toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "畅易图像工作台" })).toBeInTheDocument();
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
    await screen.findByRole("heading", { name: "畅易图像工作台" });
    failed.unmount();

    render(<AuthProvider api={retryApi}><NamedSessionProbe name="retry" /></AuthProvider>);
    expect(await screen.findByText("retry：customer")).toBeInTheDocument();
    expect(retryMe).toHaveBeenCalledTimes(2);
  });});
