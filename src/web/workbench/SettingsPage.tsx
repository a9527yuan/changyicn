import { useCallback, useEffect, useRef, useState } from "react";
import type { BridgeStatus } from "./service-status";

export type SettingsApi = {
  getBridgeStatus(signal?: AbortSignal): Promise<BridgeStatus>;
  listImageModels(signal?: AbortSignal): Promise<string[]>;
};

export type LocalDraftStore = {
  clear(): Promise<void>;
};

type RemoteState<T> = {
  value: T | null;
  loading: boolean;
  error: boolean;
};

const initialState = <T,>(): RemoteState<T> => ({
  value: null,
  loading: true,
  error: false,
});

const heartbeatLabel = (heartbeat: string | null) => {
  if (!heartbeat) return "尚未收到心跳";
  const date = new Date(heartbeat);
  if (Number.isNaN(date.getTime())) return heartbeat;
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "medium",
    hour12: false,
  }).format(date);
};

export function SettingsPage({ api, draftStore }: {
  api: SettingsApi;
  draftStore: LocalDraftStore;
}) {
  const [bridge, setBridge] = useState<RemoteState<BridgeStatus>>(initialState);
  const [models, setModels] = useState<RemoteState<string[]>>(initialState);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [clearState, setClearState] = useState<"idle" | "clearing" | "success" | "error">("idle");
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    setBridge((current) => ({ ...current, loading: true, error: false }));
    setModels((current) => ({ ...current, loading: true, error: false }));

    const [bridgeResult, modelResult] = await Promise.allSettled([
      api.getBridgeStatus(nextController.signal),
      api.listImageModels(nextController.signal),
    ]);
    if (nextController.signal.aborted) return;

    setBridge(bridgeResult.status === "fulfilled"
      ? { value: bridgeResult.value, loading: false, error: false }
      : { value: null, loading: false, error: true });
    setModels(modelResult.status === "fulfilled"
      ? { value: modelResult.value, loading: false, error: false }
      : { value: null, loading: false, error: true });
  }, [api]);

  useEffect(() => {
    void load();
    return () => controller.current?.abort();
  }, [load]);

  const clearDrafts = async () => {
    setClearState("clearing");
    try {
      await draftStore.clear();
      setConfirmingClear(false);
      setClearState("success");
    } catch {
      setClearState("error");
    }
  };

  const firstLoad = bridge.loading && bridge.value === null && models.loading && models.value === null;

  return <div className="page-stack settings-page">
    <section className="welcome-panel">
      <div>
        <p className="eyebrow">SYSTEM SETTINGS</p>
        <h1>服务与本地数据</h1>
        <p className="lead">查看真实桥接状态和可用图片模型，并管理当前浏览器保存的草稿。</p>
      </div>
    </section>

    <div className="dashboard-columns">
      <section className="task-detail-panel" aria-label="服务状态">
        <header>
          <div>
            <p className="eyebrow">SERVICE</p>
            <h2>服务状态</h2>
          </div>
          <button type="button" onClick={() => void load()} disabled={bridge.loading || models.loading}>
            刷新服务状态
          </button>
        </header>

        {firstLoad ? <p role="status">正在读取服务状态…</p> : <>
          <article aria-label="桥接服务状态">
            <h3>本地生图桥接</h3>
            {bridge.error ? <p role="alert">桥接状态读取失败，请刷新重试。</p> : bridge.value ? <>
              <p><strong>{bridge.value.online ? "在线" : "离线"}</strong></p>
              <p>最后心跳：{heartbeatLabel(bridge.value.lastHeartbeat)}</p>
            </> : null}
          </article>

          <article aria-label="图片模型列表">
            <h3>图片模型</h3>
            {models.error ? <p role="alert">图片模型读取失败，请刷新重试。</p> : models.value?.length ? (
              <ul>{models.value.map((model) => <li key={model}>{model}</li>)}</ul>
            ) : <p>当前没有可用图片模型</p>}
          </article>
        </>}
      </section>

      <section className="task-detail-panel" aria-label="本地草稿管理">
        <header>
          <div>
            <p className="eyebrow">LOCAL DATA</p>
            <h2>本地草稿</h2>
          </div>
        </header>
        <p>只管理此浏览器中的未提交草稿，不会影响服务器任务和已生成结果。</p>
        {!confirmingClear ? (
          <button type="button" onClick={() => {
            setConfirmingClear(true);
            setClearState("idle");
          }}>清除本地草稿</button>
        ) : (
          <div role="group" aria-label="确认清除本地草稿">
            <p>此操作只会删除此浏览器中的草稿，不会删除服务器任务。</p>
            <button type="button" onClick={() => void clearDrafts()} disabled={clearState === "clearing"}>
              {clearState === "clearing" ? "正在清除…" : "确认清除本地草稿"}
            </button>
            <button type="button" onClick={() => {
              setConfirmingClear(false);
              setClearState("idle");
            }} disabled={clearState === "clearing"}>取消清除</button>
          </div>
        )}
        {clearState === "success" ? <p role="status">本地草稿已清除</p> : null}
        {clearState === "error" ? <p role="alert">本地草稿清除失败，请稍后重试。</p> : null}
      </section>
    </div>
  </div>;
}
