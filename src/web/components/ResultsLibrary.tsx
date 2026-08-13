import { useEffect, useMemo, useState } from "react";
import { PipelineApi, type ResultGroup, type ResultOutput } from "../lib/api";
import "./ResultsLibrary.css";

type ResultApi = { listResults(type: "all" | "image" | "sofa"): Promise<ResultGroup[]>; fetchResult(jobId: string, stepId: string): Promise<Blob> };
type Props = { accessCode: string; apiFactory?: (code: string) => ResultApi; now?: () => number };
type Preview = { name: string; url: string };

const labels = { all: "全部结果", image: "自由生图", sofa: "批量替换" } as const;
const typeLabel = (type: ResultGroup["taskType"]) => type === "sofa_pipeline" ? "批量替换" : "自由生图";
const defaultApiFactory = (code: string): ResultApi => new PipelineApi(code);

export function ResultsLibrary({ accessCode, apiFactory = defaultApiFactory, now = Date.now }: Props) {
  const [filter, setFilter] = useState<keyof typeof labels>("all");
  const [groups, setGroups] = useState<ResultGroup[]>([]);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const api = useMemo(() => apiFactory(accessCode), [accessCode, apiFactory]);

  useEffect(() => {
    let active = true;
    const createdUrls: string[] = [];
    setState("loading");
    setError("");
    setPreview(null);
    api.listResults(filter).then(async (next) => {
      const sorted = next.filter((group) => ["completed", "stopped"].includes(group.status)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const entries = await Promise.all(sorted.flatMap((group) => group.outputs
        .filter((output) => output.downloadable && !group.expired)
        .map(async (output) => {
          try {
            const blob = await api.fetchResult(group.id, output.id);
            const url = URL.createObjectURL(blob);
            createdUrls.push(url);
            return [output.id, url] as const;
          } catch {
            return null;
          }
        })));
      if (!active) return;
      setPreviews(Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => entry !== null)));
      setGroups(sorted);
      setState("ready");
    }).catch((reason) => {
      if (!active) return;
      setError(reason instanceof Error ? reason.message : "读取结果库失败");
      setState("error");
    });
    return () => {
      active = false;
      createdUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [api, filter]);

  const download = async (group: ResultGroup, output: ResultOutput) => {
    if (!output.downloadable || group.expired) return;
    const blob = await api.fetchResult(group.id, output.id);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = output.outputName;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const downloadGroup = async (group: ResultGroup) => {
    for (const output of group.outputs.filter((item) => item.downloadable)) await download(group, output);
  };
  const format = (value: string) => new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));

  return <section className="results-library">
    <header className="results-toolbar"><div><span>RESULT LIBRARY</span><h2>最近 24 小时结果</h2></div><nav aria-label="结果筛选">{(Object.keys(labels) as Array<keyof typeof labels>).map((key) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{labels[key]}</button>)}</nav></header>
    {state === "loading" && <div className="library-state">正在读取图片结果…</div>}
    {state === "error" && <div className="library-state library-error">{error}</div>}
    {state === "ready" && groups.length === 0 && <div className="library-state">暂无可用结果。完成任务后会按轮次出现在这里。</div>}
    {state === "ready" && <div className="result-groups">{groups.map((group) => {
      const remaining = Date.parse(group.expiresAt) - now();
      const warning = !group.expired && remaining > 0 && remaining <= 7_200_000;
      return <article key={group.id} className="library-group" data-job={group.id} data-testid="result-group" data-warning={warning}>
        <header><div><span>{typeLabel(group.taskType)}</span><h3>{format(group.createdAt)} · {group.outputs.length} 张</h3></div><div className="expiry-state"><b>{group.expired ? "已过期" : warning ? "即将到期" : "有效"}</b><small>到期 {format(group.expiresAt)}</small></div><button type="button" disabled={group.expired || !group.outputs.some((output) => output.downloadable)} onClick={() => downloadGroup(group)}>逐张下载</button></header>
        <ol>{group.outputs.map((output) => {
          const imageUrl = previews[output.id];
          return <li key={output.id}>
            {imageUrl ? <button className="library-thumb" type="button" aria-label={"Preview " + output.outputName} onClick={() => setPreview({ name: output.outputName, url: imageUrl })}><img src={imageUrl} alt={output.outputName} /></button> : <div className="library-thumb-placeholder"><span>V{output.position + 1}</span><small>{group.expired ? "图片已到期" : output.status}</small></div>}
            <div className="library-output-meta"><b>V{output.position + 1}</b><span>{output.outputName}</span><em>{output.status}</em><button type="button" aria-label={"下载 " + output.outputName} disabled={group.expired || !output.downloadable} onClick={() => download(group, output)}>下载</button></div>
          </li>;
        })}</ol>
      </article>;
    })}</div>}
    {preview && <div className="result-preview-backdrop" role="dialog" aria-modal="true" aria-label={preview.name} onClick={() => setPreview(null)}>
      <div className="result-preview-panel" onClick={(event) => event.stopPropagation()}><header><span>{preview.name}</span><button type="button" aria-label="Close preview" onClick={() => setPreview(null)}>关闭</button></header><img src={preview.url} alt="" /></div>
    </div>}
  </section>;
}
