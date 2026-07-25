import { useEffect, useMemo, useRef, useState } from "react";
import type { ImageRatio } from "../../shared/contracts";
import { PipelineApi, type ImageCloudJob } from "../lib/api";
import { availableRatios, resolveImageMode, validateImageDraft } from "../lib/image-task";
import { startJobPolling } from "../lib/job-polling";

type LocalRef = { file: File; url: string; id: string };

export type ImagePipelineApi = {
  loadImageModels(): Promise<string[]>;
  createImageJob(input: { prompt: string; model: string; ratio: ImageRatio; references: string[] }): Promise<ImageCloudJob>;
  uploadImageReference(jobId: string, referenceId: string, file: Blob): Promise<void>;
  confirmImageJob(jobId: string): Promise<{ id: string; status: string }>;
  status(jobId: string): Promise<unknown>;
  fetchResult?(jobId: string, stepId: string): Promise<Blob>;
  bridgeStatus?(): Promise<{ online: boolean }>;
  resultUrl(jobId: string, stepId: string): string;
};

export type ImageTaskState =
  | { state: "idle" | "queued" | "running" }
  | { state: "error"; message: string }
  | { state: "finished"; url: string };

type Props = {
  apiFactory?: (code: string) => ImagePipelineApi;
  initialResult?: ImageTaskState;
  taskState?: ImageTaskState;
  onJobCreated?: (jobId: string) => void;
  onSubmissionError?: (error: Error) => void;
  onReset?: () => void;
};

const labels: Record<ImageRatio, string> = {
  square: "方形",
  landscape: "横向",
  portrait: "竖向",
  source: "跟随原图",
};
const IDLE_CANVAS: ImageTaskState = { state: "idle" };

export function ImageStudio({
  apiFactory = (code) => new PipelineApi(code),
  initialResult = IDLE_CANVAS,
  taskState,
  onJobCreated,
  onSubmissionError,
  onReset,
}: Props) {
  const urls = useRef<string[]>([]);
  const modelRequest = useRef(0);
  const controlledState = useRef<ImageTaskState | undefined>(taskState);
  controlledState.current = taskState;

  const [prompt, setPrompt] = useState("");
  const [refs, setRefs] = useState<LocalRef[]>([]);
  const [ratio, setRatio] = useState<ImageRatio>("square");
  const [code, setCode] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [notice, setNotice] = useState("输入访问口令后加载可用模型");
  const [canvas, setCanvas] = useState<ImageTaskState>(initialResult);
  const [busy, setBusy] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [jobId, setJobId] = useState("");
  const [submissionError, setSubmissionError] = useState("");

  const shownCanvas: ImageTaskState = submissionError
    ? { state: "error", message: submissionError }
    : taskState ?? canvas;
  const files = refs.map((item) => item.file);
  const valid = useMemo(
    () => validateImageDraft({ prompt, references: files, ratio, model }),
    [prompt, refs, ratio, model],
  );

  useEffect(() => setCanvas(initialResult), [initialResult]);
  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  useEffect(() => {
    if (!jobId || !code || controlledState.current) return;
    const api = apiFactory(code);
    let resultFetched = false;

    return startJobPolling({
      document,
      request: async () => {
        const response = await api.status(jobId);
        if (!response || typeof response !== "object") return { status: "queued" };
        const raw = response as {
          job?: { status?: string };
          steps?: Array<{ id: string; status: string }>;
        };
        const step = raw.steps?.find((item) => item.status === "succeeded") ?? raw.steps?.[0];
        const status = step?.status === "succeeded"
          ? "completed"
          : step?.status === "failed"
            ? "failed"
            : raw.job?.status ?? "queued";

        if (status === "completed" && step && !resultFetched) {
          resultFetched = true;
          if (!api.fetchResult) throw new Error("结果接口不可用");
          const blob = await api.fetchResult(jobId, step.id);
          const url = URL.createObjectURL(blob);
          urls.current.push(url);
          return { status, url };
        }
        return { status };
      },
      onStatus: (value) => {
        const item = value as { status: string; url?: string };
        if (item.status === "completed" && item.url) {
          setCanvas({ state: "finished", url: item.url });
        } else if (item.status === "failed" || item.status === "stopped") {
          setCanvas({ state: "error", message: "生成未完成" });
        } else {
          setCanvas({ state: item.status === "queued" ? "queued" : "running" });
        }
      },
      onError: (error) => setCanvas({
        state: "error",
        message: error instanceof Error ? error.message : "读取任务状态失败",
      }),
    });
  }, [jobId, code, apiFactory]);

  const add = (incoming: File[]) => {
    const next: LocalRef[] = [];
    incoming.forEach((file) => {
      const check = validateImageDraft({
        prompt: "preview",
        references: [file],
        ratio: "square",
        model: "preview",
      });
      if (!check.ok) {
        setNotice(check.message);
        return;
      }
      const url = URL.createObjectURL(file);
      urls.current.push(url);
      next.push({
        file,
        url,
        id: `${file.name}-${file.lastModified}-${Math.random()}`,
      });
    });
    setRefs((current) => [...current, ...next]);
  };

  const remove = (index: number) => setRefs((current) => {
    const item = current[index];
    URL.revokeObjectURL(item.url);
    urls.current = urls.current.filter((url) => url !== item.url);
    const next = current.filter((_, itemIndex) => itemIndex !== index);
    if (!next.length && ratio === "source") setRatio("square");
    return next;
  });

  const clear = () => {
    refs.forEach(({ url }) => URL.revokeObjectURL(url));
    urls.current = urls.current.filter((url) => !refs.some((item) => item.url === url));
    setRefs([]);
    if (ratio === "source") setRatio("square");
  };

  const move = (index: number, delta: number) => setRefs((current) => {
    const target = index + delta;
    if (target < 0 || target >= current.length) return current;
    const next = [...current];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });

  const loadModels = async () => {
    if (!code.trim() || modelsLoading) {
      setNotice("请先输入网站访问口令");
      return;
    }
    const request = ++modelRequest.current;
    const requestedCode = code;
    setModelsLoading(true);
    setNotice("正在加载模型……");
    try {
      const api = apiFactory(requestedCode);
      const [returned, bridge] = await Promise.all([
        api.loadImageModels(),
        api.bridgeStatus ? api.bridgeStatus() : Promise.resolve({ online: true }),
      ]);
      if (!bridge.online) throw new Error("本地桥接器离线");
      if (modelRequest.current !== request) return;
      const next = returned.filter((id) => id.toLocaleLowerCase().includes("image"));
      setModels(next);
      setModel(next.includes("gpt-image-2") ? "gpt-image-2" : next[0] ?? "");
      setNotice(next.length
        ? `已加载 ${next.length} 个模型`
        : "当前 Worker 未提供模型代理，暂无可用模型");
    } catch (error) {
      if (modelRequest.current !== request) return;
      setModels([]);
      setModel("");
      setNotice(error instanceof Error ? error.message : "加载模型失败");
    } finally {
      if (modelRequest.current === request) setModelsLoading(false);
    }
  };

  const generate = async () => {
    if (!valid.ok || !model || !code.trim()) return;
    setSubmissionError("");
    setBusy(true);
    if (!controlledState.current) setCanvas({ state: "running" });
    try {
      const api = apiFactory(code);
      const job = await api.createImageJob({
        prompt: prompt.trim(),
        model,
        ratio,
        references: files.map((file) => file.name),
      });
      const manifest = job.references;
      const positions = new Set(manifest.map((item) => item.position));
      const ids = new Set(manifest.map((item) => item.id));
      const manifestValid =
        manifest.length === refs.length
        && positions.size === refs.length
        && ids.size === refs.length
        && manifest.every((item) =>
          Number.isInteger(item.position)
          && item.position >= 0
          && item.position < refs.length
          && (!item.sourceName || item.sourceName === refs[item.position].file.name));

      if (!manifestValid) throw new Error("参考图清单无效，请重新提交");
      setJobId(job.id);
      for (const serverRef of [...manifest].sort((a, b) => a.position - b.position)) {
        await api.uploadImageReference(job.id, serverRef.id, refs[serverRef.position].file);
      }
      await api.confirmImageJob(job.id);
      onJobCreated?.(job.id);
      if (!controlledState.current) setCanvas({ state: "queued" });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error("任务提交失败");
      setSubmissionError(failure.message);
      onSubmissionError?.(failure);
      if (!controlledState.current) setCanvas({ state: "error", message: failure.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="image-studio" data-testid="image-studio" data-job-id={jobId || undefined}>
      <header className="image-studio-heading">
        <p className="kicker">SINGLE IMAGE STUDIO</p>
        <h1>Image 生图工作室</h1>
        <p>提示词与参考图留在本机整理，点击生成后才建立任务。</p>
      </header>
      <div className="image-studio-grid">
        <section className="image-creative-panel" aria-label="创作配置">
          <div className="image-panel-title">
            <span>01 / CREATIVE INPUT</span>
            <b>{resolveImageMode(files) === "generation" ? "纯文本生成" : `参考图编辑 · ${refs.length} 张`}</b>
          </div>
          <label htmlFor="image-prompt">创作提示词</label>
          <textarea
            id="image-prompt"
            value={prompt}
            onChange={(event) => {
              setSubmissionError("");
              setPrompt(event.target.value);
            }}
            placeholder="描述画面、材质、光线与氛围"
          />
          <div className="image-reference-head">
            <label htmlFor="image-references">参考图片</label>
            {refs.length > 0 && <button type="button" onClick={clear}>清空全部</button>}
          </div>
          <input
            id="image-references"
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => {
              add(Array.from(event.target.files ?? []));
              event.currentTarget.value = "";
            }}
          />
          {refs.length > 0 && (
            <ol className="image-reference-list" aria-label="参考图列表">
              {refs.map((item, index) => (
                <li key={item.id}>
                  <img src={item.url} alt={`${item.file.name} 预览`} loading="lazy" decoding="async" />
                  <span>{item.file.name}</span>
                  <div>
                    <button type="button" aria-label={`上移 ${item.file.name}`} disabled={!index} onClick={() => move(index, -1)}>↑</button>
                    <button type="button" aria-label={`下移 ${item.file.name}`} disabled={index === refs.length - 1} onClick={() => move(index, 1)}>↓</button>
                    <button type="button" aria-label={`移除 ${item.file.name}`} onClick={() => remove(index)}>×</button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          <fieldset>
            <legend>画面比例</legend>
            {availableRatios(files).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="ratio"
                  checked={ratio === value}
                  onChange={() => setRatio(value)}
                />
                {labels[value]}
              </label>
            ))}
          </fieldset>
          <div className="image-model-row">
            <label htmlFor="image-access-code">网站访问口令</label>
            <input
              id="image-access-code"
              className="access-input"
              type="password"
              value={code}
              onChange={(event) => {
                modelRequest.current += 1;
                setModelsLoading(false);
                setSubmissionError("");
                setCode(event.target.value);
                setModels([]);
                setModel("");
                setNotice("访问口令已变化，请重新加载模型");
              }}
            />
            <button
              type="button"
              onClick={loadModels}
              disabled={modelsLoading || !code.trim()}
              aria-busy={modelsLoading}
            >
              加载模型
            </button>
          </div>
          <label htmlFor="image-model">生成模型</label>
          <select id="image-model" value={model} disabled={!models.length} onChange={(event) => setModel(event.target.value)}>
            <option value="">暂无可用模型</option>
            {models.map((item) => <option key={item}>{item}</option>)}
          </select>
          <p className="image-model-status" role="status" aria-label="模型加载状态" aria-live="polite">{notice}</p>
          <div className="image-submit">
            <span>生成数量 <b>固定 1 张</b></span>
            <button type="button" disabled={!valid.ok || !model || !code.trim() || busy} onClick={generate}>
              {busy ? "正在提交……" : "开始生成"}
            </button>
          </div>
        </section>
        <section className="image-result-canvas" aria-label="生成结果画布">
          <div className="image-panel-title">
            <span>02 / RESULT CANVAS</span>
            <b>单图结果</b>
          </div>
          <div
            className={`image-canvas-state is-${shownCanvas.state}`}
            role="status"
            aria-label="生成任务状态"
            aria-live="polite"
            aria-atomic="true"
          >
            {shownCanvas.state === "idle" && (
              <>
                <i>●</i>
                <h2>等待你的创意</h2>
                <p>完成左侧配置后，结果会在这里出现。</p>
              </>
            )}
            {shownCanvas.state === "running" && (
              <>
                <i>●</i>
                <h2>正在生成中</h2>
                <p>任务正在提交与处理。</p>
              </>
            )}
            {shownCanvas.state === "queued" && (
              <>
                <i>···</i>
                <h2>任务已排队</h2>
                <p>本地桥接接手后会开始生成。</p>
              </>
            )}
            {shownCanvas.state === "error" && (
              <>
                <i>!</i>
                <h2>生成未完成</h2>
                <p>{shownCanvas.message}</p>
              </>
            )}
            {shownCanvas.state === "finished" && (
              <>
                <img src={shownCanvas.url} alt="生成结果" loading="lazy" decoding="async" />
                <div className="image-result-actions">
                  <a href={shownCanvas.url} download="image-result.png">下载结果</a>
                  <button
                    type="button"
                    onClick={() => {
                      setSubmissionError("");
                      if (taskState) onReset?.();
                      else setCanvas({ state: "idle" });
                    }}
                  >
                    再次生成
                  </button>
                </div>
              </>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}
