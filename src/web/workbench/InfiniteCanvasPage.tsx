import { useEffect, useRef, useState } from "react";
import type { WorkbenchApi } from "../lib/workbench-api";
import { CANVAS_LOGOUT_EVENT } from "./auth-events";

export { CANVAS_LOGOUT_EVENT };

export function InfiniteCanvasPage({ src, api }: { src: string; api: Pick<WorkbenchApi, "canvasSSOTicket"> }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [authFailed, setAuthFailed] = useState(false);
  const [authTimedOut, setAuthTimedOut] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const authDisabledRef = useRef(false);
  const autoAuthReloadedRef = useRef(false);
  const loadTimeoutRef = useRef<number | undefined>(undefined);
  const canvasOrigin = new URL(src).origin;

  useEffect(() => {
    setLoaded(false);
    setFailed(false);
    const timer = window.setTimeout(() => {
      loadTimeoutRef.current = undefined;
      setFailed(true);
    }, 15_000);
    loadTimeoutRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (loadTimeoutRef.current === timer) loadTimeoutRef.current = undefined;
    };
  }, [src, reloadKey]);

  useEffect(() => {
    let disposed = false;
    let generation = 0;
    let inFlight: Promise<void> | null = null;
    let refreshTimer: number | undefined;
    let authWatchdog: number | undefined;

    const clearRefreshTimer = () => {
      if (refreshTimer === undefined) return;
      window.clearInterval(refreshTimer);
      refreshTimer = undefined;
    };

    const clearAuthWatchdog = () => {
      if (authWatchdog === undefined) return;
      window.clearTimeout(authWatchdog);
      authWatchdog = undefined;
    };

    const startAuthWatchdog = () => {
      clearAuthWatchdog();
      authWatchdog = window.setTimeout(() => {
        authWatchdog = undefined;
        if (disposed || authDisabledRef.current) return;
        if (!autoAuthReloadedRef.current) {
          autoAuthReloadedRef.current = true;
          setReloadKey((value) => value + 1);
          return;
        }
        setFailed(false);
        setAuthTimedOut(true);
      }, 15_000);
    };
    const requestTicket = (): Promise<void> => {
      if (disposed || authDisabledRef.current) return Promise.resolve();
      if (inFlight) return inFlight;

      const requestGeneration = generation;
      let request: Promise<void>;
      request = api.canvasSSOTicket()
        .then(({ ticket }) => {
          if (disposed || authDisabledRef.current || generation !== requestGeneration) return;
          const target = iframeRef.current?.contentWindow;
          if (!target) return;
          target.postMessage({ type: "canvas:sso-ticket", ticket }, canvasOrigin);
          setAuthFailed(false);
          if (!authDisabledRef.current && refreshTimer === undefined) {
            refreshTimer = window.setInterval(() => void requestTicket(), 10 * 60_000);
          }
        })
        .catch(() => {
          if (!disposed && generation === requestGeneration) setAuthFailed(true);
        })
        .finally(() => {
          if (inFlight === request) inFlight = null;
        });
      inFlight = request;
      return request;
    };

    const handleMessage = (event: MessageEvent) => {
      const target = iframeRef.current?.contentWindow;
      if (!target || event.origin !== canvasOrigin || event.source !== target) return;
      if (event.data?.type === "canvas:sso-authenticated") {
        clearAuthWatchdog();
        autoAuthReloadedRef.current = false;
        setAuthTimedOut(false);
        return;
      }
      if (event.data?.type === "canvas:sso-ready" || event.data?.type === "canvas:sso-required") {
        startAuthWatchdog();
        void requestTicket();
      }
    };

    const handleLogout = () => {
      authDisabledRef.current = true;
      generation += 1;
      clearRefreshTimer();
      iframeRef.current?.contentWindow?.postMessage({ type: "canvas:sso-logout" }, canvasOrigin);
    };

    window.addEventListener("message", handleMessage);
    window.addEventListener(CANVAS_LOGOUT_EVENT, handleLogout);
    return () => {
      disposed = true;
      generation += 1;
      clearRefreshTimer();
      window.removeEventListener("message", handleMessage);
      window.removeEventListener(CANVAS_LOGOUT_EVENT, handleLogout);
    };
  }, [api, canvasOrigin, reloadKey]);

  const retryAuthentication = () => {
    autoAuthReloadedRef.current = false;
    setAuthTimedOut(false);
    setAuthFailed(false);
    setReloadKey((value) => value + 1);
  };
  return <section className="infinite-canvas-host" aria-label="无限画布工作台">
    {!loaded && !failed && <div className="canvas-host-status">正在连接无限画布…</div>}
    {failed && <div className="canvas-host-status canvas-host-error">
      <strong>无限画布暂时无法连接</strong>
      <button type="button" onClick={() => setReloadKey((value) => value + 1)}>重新加载</button>
    </div>}
    {authFailed && <div className="canvas-host-status canvas-host-error" role="alert">{"\u7ba1\u7406\u5458\u8eab\u4efd\u9a8c\u8bc1\u5931\u8d25\uff0c\u8bf7\u91cd\u65b0\u8fdb\u5165"}</div>}
    {authTimedOut && <div className="canvas-host-status canvas-host-error" role="alert">
      <strong>{"\u7ba1\u7406\u5458\u8eab\u4efd\u9a8c\u8bc1\u8d85\u65f6"}</strong>
      <button type="button" onClick={retryAuthentication}>{"\u91cd\u65b0\u9a8c\u8bc1"}</button>
    </div>}    <iframe
      ref={iframeRef}
      key={reloadKey}
      title="无限画布"
      src={src}
      allow="clipboard-read; clipboard-write; camera; microphone; fullscreen"
      referrerPolicy="same-origin"
      onLoad={() => {
        if (loadTimeoutRef.current !== undefined) {
          window.clearTimeout(loadTimeoutRef.current);
          loadTimeoutRef.current = undefined;
        }
        setLoaded(true);
        setFailed(false);
      }}
    />
  </section>;
}