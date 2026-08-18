import { useEffect, useRef, useState } from "react";
import type { SceneReview } from "./types";

export function SceneReviewDrawer({ review, onClose, onSaveManual, onRegenerate, onReviewChange }: {
  review: SceneReview;
  onClose(): void;
  onSaveManual(sceneId: string, manualText: string): Promise<SceneReview>;
  onRegenerate(sceneId: string): Promise<SceneReview>;
  onReviewChange(review: SceneReview): void;
}) {
  const [manualText, setManualText] = useState(review.manualText);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState(false);
  const initial = useRef(true);

  useEffect(() => {
    initial.current = true;
    setManualText(review.manualText);
    setSaveState("idle");
    setRegenerateError(false);
  }, [review.sceneId, review.manualText]);

  useEffect(() => {
    if (initial.current) { initial.current = false; return; }
    const timer = window.setTimeout(() => {
      setSaveState("saving");
      void onSaveManual(review.sceneId, manualText).then((saved) => {
        onReviewChange(saved);
        setSaveState("saved");
      }).catch(() => setSaveState("error"));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [manualText, onReviewChange, onSaveManual, review.sceneId]);

  const regenerate = async () => {
    if (regenerating) return;
    setRegenerating(true);
    setRegenerateError(false);
    try { onReviewChange(await onRegenerate(review.sceneId)); }
    catch { setRegenerateError(true); }
    finally { setRegenerating(false); }
  };

  return <aside className="scene-review-drawer" aria-label="买家秀文案">
    <header><div><small>买家秀文案</small><h3>{review.groupName || review.sourceName}</h3></div><button type="button" aria-label="关闭买家秀文案" onClick={onClose}>×</button></header>
    <section><div className="scene-review-label"><b>自动买家秀文案</b><span>{review.automaticSource === "ai" ? "AI 润色" : "本地生成"}</span></div><p>{review.automaticText}</p><button type="button" disabled={regenerating} onClick={() => void regenerate()}>{regenerating ? "正在生成…" : "重新生成"}</button>{regenerateError ? <p className="scene-review-error" role="alert">重新生成失败，已保留原评价。可稍后重试。</p> : null}</section>
    <section><b>任务说明 / 提示词</b><p>{review.promptSnapshot || "无"}</p></section>
    <section><label htmlFor={`scene-review-${review.sceneId}`}>手动补充</label><textarea id={`scene-review-${review.sceneId}`} value={manualText} maxLength={4000} onChange={(event) => setManualText(event.target.value)} placeholder="补充材质、物流或个性化说明" />
      <small aria-live="polite">{saveState === "saving" ? "正在保存…" : saveState === "saved" ? "已保存" : saveState === "error" ? "保存失败，文字已保留；继续编辑或稍后重试。" : `${manualText.length} / 4000`}</small>
    </section>
  </aside>;
}

