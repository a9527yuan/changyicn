import { useEffect, useRef, useState } from "react";
import type { ImageDraft, ImageRatio } from "../../shared/contracts";
import { PipelineApi, type ImageCloudJob } from "../lib/api";
import { startJobPolling } from "../lib/job-polling";
import { CurrentRoundGrid, type OutputView } from "./CurrentRoundGrid";
import { FreeStudioPanel } from "./FreeStudioPanel";
import { PRIMARY_IMAGE_MODEL } from "../workbench/image-model-policy";

export type ImagePipelineApi = {
  loadImageModels(): Promise<string[]>;
  bridgeStatus?(): Promise<{ online: boolean }>;
  createImageJob(input: { prompt: string; model: string; ratio: ImageRatio; count: number; references: string[] }): Promise<ImageCloudJob>;
  uploadImageReference(jobId: string, referenceId: string, file: Blob): Promise<void>;
  confirmImageJob(jobId: string): Promise<{ id: string; status: string }>;
  retryImageOutput(jobId: string, stepId: string): Promise<{ id: string; status: string }>;
  status(jobId: string): Promise<unknown>;
  fetchResult?(jobId: string, stepId: string): Promise<Blob>;
};

type Props = {
  apiFactory?: (code: string) => ImagePipelineApi;
  initialCode?: string;
  initialModels?: string[];
  onJobCreated?: (jobId: string) => void;
  onSubmissionError?: (error: Error) => void;
};

type StatusBody = { job?: { status?: string }; outputs?: Array<{ id: string; position: number; status: OutputView["status"]; error?: string; resultAvailable?: boolean }> };

export function ImageStudio({ apiFactory = (code) => new PipelineApi(code), initialCode = "", initialModels = [], onJobCreated, onSubmissionError }: Props) {
  const [code, setCode] = useState(initialCode);
  const [models, setModels] = useState(initialModels.includes(PRIMARY_IMAGE_MODEL) ? [PRIMARY_IMAGE_MODEL] : []);
  const [bridgeOnline, setBridgeOnline] = useState(initialModels.includes(PRIMARY_IMAGE_MODEL));
  const [notice, setNotice] = useState(initialModels.includes(PRIMARY_IMAGE_MODEL) ? "Gemini 主通道已就绪，GPT 自动备用" : "输入访问口令后加载模型");
  const [draft, setDraft] = useState<ImageDraft>({ prompt: "", references: [], ratio: "auto", count: 1, model: initialModels.includes(PRIMARY_IMAGE_MODEL) ? PRIMARY_IMAGE_MODEL : "" });
  const [outputs, setOutputs] = useState<OutputView[]>([]);
  const [expectedCount, setExpectedCount] = useState(0);
  const [jobId, setJobId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const stop = useRef<() => void>(() => undefined);
  const urls = useRef(new Map<string, string>());

  useEffect(() => () => {
    stop.current();
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current.clear();
  }, []);

  const loadModels = async () => {
    if (!code.trim()) { setNotice("请先输入网站访问口令"); return; }
    try {
      const api = apiFactory(code);
      const [next, bridge] = await Promise.all([api.loadImageModels(), api.bridgeStatus?.() ?? Promise.resolve({ online: true })]);
      const primaryReady = next.includes(PRIMARY_IMAGE_MODEL);
      setBridgeOnline(bridge.online && primaryReady);
      setModels(primaryReady ? [PRIMARY_IMAGE_MODEL] : []);
      setDraft((current) => ({ ...current, model: primaryReady ? PRIMARY_IMAGE_MODEL : "" }));
      setNotice(!bridge.online ? "本地桥接器离线" : primaryReady ? "Gemini 主通道已就绪，GPT 自动备用" : `未检测到 ${PRIMARY_IMAGE_MODEL}`);
    } catch (error) {
      setBridgeOnline(false);
      setNotice(error instanceof Error ? error.message : "加载模型失败");
    }
  };

  const applyStatus = async (api: ImagePipelineApi, activeJobId: string, body: StatusBody) => {
    const nextOutputs: OutputView[] = await Promise.all((body.outputs ?? []).map(async (output) => {
      let imageUrl = urls.current.get(output.id);
      if (output.status === "succeeded" && output.resultAvailable && !imageUrl && api.fetchResult) {
        const blob = await api.fetchResult(activeJobId, output.id);
        imageUrl = URL.createObjectURL(blob);
        urls.current.set(output.id, imageUrl);
      }
      return { id: output.id, position: output.position, status: output.status, error: output.error, imageUrl };
    }));
    setOutputs((current) => {
      const stable = JSON.stringify(current) === JSON.stringify(nextOutputs);
      return stable ? current : nextOutputs;
    });
  };

  const beginPolling = (api: ImagePipelineApi, activeJobId: string) => {
    stop.current();
    stop.current = startJobPolling({
      document,
      request: async () => {
        const body = await api.status(activeJobId) as StatusBody;
        await applyStatus(api, activeJobId, body);
        return { status: body.job?.status ?? "running" };
      },
      onStatus: () => undefined,
      onError: (error) => setNotice(error instanceof Error ? error.message : "读取任务状态失败"),
    });
  };

  const submit = async (snapshot: ImageDraft) => {
    if (!code.trim()) { setNotice("请先输入网站访问口令"); return; }
    const api = apiFactory(code);
    stop.current();
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current.clear();
    setSubmitting(true);
    setExpectedCount(snapshot.count);
    setOutputs(Array.from({ length: snapshot.count }, (_, position) => ({ id: `draft-${position}`, position, status: "pending" })));
    try {
      const names = snapshot.references.map((file) => file.name);
      const job = await api.createImageJob({ prompt: snapshot.prompt, model: snapshot.model, ratio: snapshot.ratio, count: snapshot.count, references: names });
      const manifest = [...job.references].sort((a, b) => a.position - b.position);
      if (manifest.length !== names.length || manifest.some((reference, index) => reference.position !== index || reference.sourceName !== names[index])) throw new Error("参考图清单无效，请重新提交");
      setJobId(job.id);
      setOutputs(job.outputs.map((output) => ({ id: output.id, position: output.position, status: output.status as OutputView["status"] })));
      for (const reference of manifest) await api.uploadImageReference(job.id, reference.id, snapshot.references[reference.position]);
      await api.confirmImageJob(job.id);
      onJobCreated?.(job.id);
      beginPolling(api, job.id);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error("任务提交失败");
      setNotice(failure.message);
      onSubmissionError?.(failure);
    } finally {
      setSubmitting(false);
    }
  };

  const retry = async (stepId: string) => {
    if (!jobId) return;
    const api = apiFactory(code);
    await api.retryImageOutput(jobId, stepId);
    setOutputs((current) => current.map((output) => output.id === stepId ? { ...output, status: "pending", error: undefined } : output));
    beginPolling(api, jobId);
  };

  return <section className="image-studio free-studio">
    <div className="studio-connection-bar">
      <label>网站访问口令<input id="image-access-code" aria-label="网站访问口令" type="password" value={code} onChange={(event) => setCode(event.target.value)} /></label>
      <button type="button" onClick={loadModels}>加载模型</button>
      <span data-online={bridgeOnline}>{bridgeOnline ? "桥接在线" : "桥接待连接"}</span>
      <p role="status" aria-live="polite">{notice}</p>
    </div>
    <div className="free-studio-layout">
      <FreeStudioPanel draft={draft} models={models} disabled={submitting || !bridgeOnline} onChange={setDraft} onSubmit={submit} />
      <CurrentRoundGrid outputs={outputs} expectedCount={expectedCount} onRetry={retry} />
    </div>
  </section>;
}

