import { useEffect, useRef, useState } from "react";
import type { ReviewTemplateType } from "../../shared/buyer-review";
import type { SceneReview } from "./types";

const TEMPLATE_LABELS: Record<ReviewTemplateType, string> = {
  general: "通用",
  fabric: "布艺",
  functional: "功能",
  leather: "皮艺",
};

export function SceneReviewDrawer({ review, onSaveFinal, onRegenerate, onReviewChange }: {
  review: SceneReview;
  onSaveFinal(sceneId: string, finalText: string): Promise<SceneReview>;
  onRegenerate(sceneId: string): Promise<SceneReview>;
  onReviewChange(review: SceneReview): void;
}) {
  const [finalText, setFinalText] = useState(review.finalText);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState(false);
  const initial = useRef(true);
  const editVersion = useRef(0);
  const dirty = useRef(false);
  const sceneId = useRef(review.sceneId);
  const operationTail = useRef<Promise<void>>(Promise.resolve());
  const enqueueOperation = <T,>(operation: () => Promise<T>): Promise<T> => {
    const result = operationTail.current.then(operation, operation);
    operationTail.current = result.then(() => undefined, () => undefined);
    return result;
  };

  useEffect(() => {
    const changedScene = sceneId.current !== review.sceneId;
    if (!changedScene && dirty.current) return;
    sceneId.current = review.sceneId;
    dirty.current = false;
    editVersion.current += 1;
    initial.current = true;
    setFinalText(review.finalText);
    setSaveState("idle");
    setRegenerateError(false);
  }, [review.sceneId, review.finalText]);

  useEffect(() => {
    if (initial.current) {
      initial.current = false;
      return;
    }
    const version = editVersion.current;
    const timer = window.setTimeout(() => {
      void enqueueOperation(async () => {
        if (version !== editVersion.current) return;
        setSaveState("saving");
        try {
          const saved = await onSaveFinal(review.sceneId, finalText);
          if (version !== editVersion.current) return;
          dirty.current = false;
          onReviewChange(saved);
          setSaveState("saved");
        } catch {
          if (version === editVersion.current) setSaveState("error");
        }
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [finalText, onReviewChange, onSaveFinal, review.sceneId]);

  const regenerate = async () => {
    if (regenerating) return;
    const version = editVersion.current + 1;
    editVersion.current = version;
    dirty.current = true;
    setRegenerating(true);
    setRegenerateError(false);
    try {
      const saved = await enqueueOperation(async () => version === editVersion.current ? onRegenerate(review.sceneId) : null);
      if (!saved || version !== editVersion.current) return;
      dirty.current = false;
      setFinalText(saved.finalText);
      onReviewChange(saved);
    } catch {
      if (version === editVersion.current) setRegenerateError(true);
    } finally {
      setRegenerating(false);
    }
  };

  return <aside className="scene-review-drawer" aria-label="买家秀评价">
    <header>
      <div>
        <small>买家秀评价 · {TEMPLATE_LABELS[review.templateType]}模板</small>
        <h3>{review.groupName || review.sourceName}</h3>
      </div>
      <button type="button" disabled={regenerating} onClick={() => void regenerate()}>
        {regenerating ? "AI正在看图生成…" : "AI重新生成"}
      </button>
    </header>
    <label htmlFor={`scene-review-${review.sceneId}`}>当前图片的买家秀评价</label>
    <textarea
      id={`scene-review-${review.sceneId}`}
      value={finalText}
      maxLength={4000}
      onChange={(event) => {
        editVersion.current += 1;
        dirty.current = true;
        setFinalText(event.target.value);
      }}
      placeholder="填写最终随图片下载的买家秀评价"
    />
    <small className="scene-review-save-state" aria-live="polite">
      {saveState === "saving"
        ? "正在保存…"
        : saveState === "saved"
          ? "已保存"
          : saveState === "error"
            ? "保存失败，文字已保留；继续编辑或稍后重试。"
            : `${finalText.length} / 4000 · 下载时只写入这段正文`}
    </small>
    {regenerateError
      ? <p className="scene-review-error" role="alert">AI生成失败，已保留当前评价。可稍后重试。</p>
      : null}
  </aside>;
}
