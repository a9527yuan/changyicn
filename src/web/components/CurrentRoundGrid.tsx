import { useState } from "react";

export type OutputView = {
  id: string;
  position: number;
  status: "pending" | "claimed" | "succeeded" | "failed";
  imageUrl?: string;
  error?: string;
};

type Props = { outputs: OutputView[]; expectedCount: number; onRetry(id: string): void };

export function CurrentRoundGrid({ outputs, expectedCount, onRetry }: Props) {
  const [preview, setPreview] = useState<OutputView | null>(null);
  if (expectedCount === 0) return <section className="current-round current-round-empty"><span aria-hidden="true">◇</span><h2>从左侧设置开始创作</h2><p>填写提示词并选择生成数量，当前轮次结果会在这里逐张出现。</p></section>;

  const completed = outputs.filter((output) => output.status === "succeeded").length;
  const cards = Array.from({ length: expectedCount }, (_, position) => outputs.find((output) => output.position === position) ?? { id: `pending-${position}`, position, status: "pending" as const });

  return <section className="current-round">
    <header className="current-round-head"><div><span>CURRENT ROUND</span><h2>本轮生成结果</h2></div><b>已完成 {completed}/{expectedCount}</b></header>
    <div className="round-progress"><i style={{ width: `${expectedCount ? completed / expectedCount * 100 : 0}%` }} /></div>
    <div className="current-round-grid" data-count={expectedCount}>
      {cards.map((output) => {
        const version = `V${output.position + 1}`;
        return <article key={output.id} className="output-card" data-testid="output-card" data-status={output.status}>
          <header><b>{version}</b><span>{output.status === "pending" ? "排队中" : output.status === "claimed" ? "生成中" : output.status === "succeeded" ? "已完成" : "生成失败"}</span></header>
          <div className="output-media">{output.imageUrl ? <img src={output.imageUrl} alt={`${version} 生成结果`} /> : <div className="output-skeleton"><i /><span>{output.status === "failed" ? "!" : version}</span></div>}</div>
          {output.status === "failed" && <div className="output-error"><p>{output.error || "生成失败"}</p><button type="button" aria-label={`重试 ${version}`} onClick={() => onRetry(output.id)}>单独重试</button></div>}
          {output.status === "succeeded" && output.imageUrl && <div className="output-actions"><button type="button" aria-label={`预览 ${version}`} onClick={() => setPreview(output)}>放大预览</button><a href={output.imageUrl} download={`image-${version}.png`} aria-label={`下载 ${version}`}>下载</a></div>}
        </article>;
      })}
    </div>
    {preview?.imageUrl && <div className="preview-dialog" role="dialog" aria-modal="true" aria-label={`V${preview.position + 1} 大图预览`}><button type="button" aria-label="关闭预览" onClick={() => setPreview(null)}>×</button><img src={preview.imageUrl} alt="" /></div>}
  </section>;
}

