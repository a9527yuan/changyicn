import { useEffect, useMemo, useState } from "react";
import type { TaskStep } from "./types";

type GalleryApi = {
  fetchResult(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob>;
};

type PreviewState =
  | { state: "idle" | "loading" | "error" }
  | { state: "ready"; url: string; alt: string };

export function TaskResultGallery({ api, jobId, steps }: {
  api: GalleryApi;
  jobId: string;
  steps: TaskStep[];
}) {
  const outputs = useMemo(
    () => steps.filter((step) => step.status === "succeeded" && step.downloadable),
    [steps],
  );
  const [selectedId, setSelectedId] = useState("");
  const [preview, setPreview] = useState<PreviewState>({ state: "idle" });
  const [reloadKey, setReloadKey] = useState(0);
  const selected = outputs.find((step) => step.id === selectedId) ?? outputs.at(-1);

  useEffect(() => {
    if (!selected) {
      setPreview({ state: "idle" });
      return;
    }
    const controller = new AbortController();
    let objectUrl = "";
    setPreview({ state: "loading" });
    void api.fetchResult(jobId, selected.id, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setPreview({ state: "ready", url: objectUrl, alt: selected.outputName });
    }).catch((error) => {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      setPreview({ state: "error" });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, jobId, reloadKey, selected?.id, selected?.outputName]);

  return <section className="task-result-gallery" aria-label="实时结果画廊">
    <div className={`task-result-stage is-${preview.state}`}>
      {preview.state === "ready" ? <img src={preview.url} alt={preview.alt} /> : null}
      {preview.state === "loading" ? <div className="task-gallery-state" role="status"><i aria-hidden="true" /><b>正在读取最新结果</b><span>图片完成后会自动出现在这里</span></div> : null}
      {preview.state === "error" ? <div className="task-gallery-state"><b>预览加载失败</b><span>只重新读取结果，不会重新生成图片。</span><button type="button" onClick={() => setReloadKey((value) => value + 1)}>重新加载预览</button></div> : null}
      {preview.state === "idle" ? <div className="task-gallery-state"><b>成功结果会在这里自动出现</b><span>当前任务仍在排队或生成中。</span></div> : null}
    </div>
    {outputs.length > 0 ? <div className="task-result-strip" role="list" aria-label="已完成结果">
      {outputs.map((output) => <button key={output.id} type="button" role="listitem" aria-label={output.outputName} aria-pressed={output.id === selected?.id} onClick={() => setSelectedId(output.id)}><span>{output.kind}</span><b>{output.outputName}</b></button>)}
    </div> : null}
  </section>;
}