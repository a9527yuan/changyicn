import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { WorkbenchApi, WorkbenchApiError } from "../lib/workbench-api";
import {
  announceCanvasLogout,
  dispatchCanvasLogout,
  subscribeToRemoteLogout,
} from "./auth-events";
import type { Session } from "./types";

type AuthValue = {
  session: Session | null;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthValue | null>(null);
const sessionRestorations = new WeakMap<WorkbenchApi, Promise<Session | null>>();

function restoreSession(api: WorkbenchApi): Promise<Session | null> {
  const existing = sessionRestorations.get(api);
  if (existing) return existing;

  let request: Promise<Session | null>;
  request = api.me()
    .catch((error: unknown) => {
      if (error instanceof WorkbenchApiError && error.status === 401) return null;
      throw error;
    })
    .finally(() => {
      if (sessionRestorations.get(api) === request) sessionRestorations.delete(api);
    });
  sessionRestorations.set(api, request);
  return request;
}

export function AuthProvider({
  children,
  api: providedApi,
}: {
  children: ReactNode;
  api?: WorkbenchApi;
}) {
  const [api] = useState(() => providedApi ?? new WorkbenchApi());
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const sessionGeneration = useRef(0);

  useEffect(() => api.onUnauthorized(() => {
    announceCanvasLogout();
    sessionGeneration.current += 1;
    setSession(null);
    setLoading(false);
  }), [api]);

  useEffect(() => subscribeToRemoteLogout(() => {
    dispatchCanvasLogout();
    sessionGeneration.current += 1;
    setSession(null);
    setLoading(false);
  }), []);

  useEffect(() => {
    const request = restoreSession(api);
    const generation = sessionGeneration.current;
    let active = true;
    void request
      .then((nextSession) => {
        if (active && generation === sessionGeneration.current) setSession(nextSession);
      })
      .catch(() => {
        if (active && generation === sessionGeneration.current) setSession(null);
      })
      .finally(() => {
        if (active && generation === sessionGeneration.current) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api]);

  const logout = async () => {
    announceCanvasLogout();
    sessionGeneration.current += 1;
    try {
      await api.logout();
    } finally {
      setSession(null);
      setLoading(false);
    }
  };

  if (loading) return <AuthStartup />;

  if (!session) {
    return <LoginScreen api={api} onAuthenticated={setSession} />;
  }

  return (
    <AuthContext.Provider value={{ session, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

function AuthStartup() {
  return (
    <main className="auth-screen auth-startup" aria-busy="true">
      <div className="auth-card auth-startup-card">
        <p className="auth-status" role="status">正在恢复会话</p>
      </div>
    </main>
  );
}

function LoginScreen({
  api,
  onAuthenticated,
}: {
  api: WorkbenchApi;
  onAuthenticated: (session: Session) => void;
}) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!password || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const nextSession = await api.login(password);
      setPassword("");
      onAuthenticated(nextSession);
    } catch (reason) {
      if (reason instanceof WorkbenchApiError && reason.status === 401) {
        setError("密码错误，请重新输入");
      } else {
        setError(reason instanceof Error ? reason.message : "登录失败，请稍后重试");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-screen">
      <section className="auth-card" aria-labelledby="login-title">
        <p className="auth-eyebrow">SECURE ACCESS</p>
        <h1 id="login-title">登录</h1>
        <p className="auth-intro">输入密码继续。已登录设备会通过安全 Cookie 自动恢复会话。</p>
        <form className="auth-form" onSubmit={submit}>
          <label htmlFor="workbench-password">密码</label>
          <div className="password-field">
            <input
              id="workbench-password"
              name="password"
              type={showPassword ? "text" : "password"}
              value={password}
              autoComplete="current-password"
              onChange={(event) => setPassword(event.currentTarget.value)}
              disabled={submitting}
              required
            />
            <button
              className="password-toggle"
              type="button"
              aria-pressed={showPassword}
              onClick={() => setShowPassword((visible) => !visible)}
            >
              {showPassword ? "隐藏密码" : "显示密码"}
            </button>
          </div>
          <div className="auth-error" role="alert" aria-live="polite">
            {error}
          </div>
          <button className="primary-action" type="submit" disabled={submitting || !password}>
            {submitting ? "正在登录…" : "登录工作台"}
          </button>
        </form>
      </section>
    </main>
  );
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
