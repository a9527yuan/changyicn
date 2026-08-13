import { useEffect, useRef } from "react";
import type { StepKind, StepStatus } from "../../shared/contracts";

export type SofaResultStep = {
  id: string;
  kind: StepKind;
  label: string;
  status: StepStatus;
  downloadUrl?: string;
  previewUrl?: string;
  previewState?: "idle" | "loading" | "ready" | "error" | "expired";
  previewError?: string;
};

export type SofaResultGroup = {
  sceneName: string;
  steps: SofaResultStep[];
};

type Props = {
  groups?: SofaResultGroup[];
  keepReplacement: boolean;
  loading?: boolean;
  onDownloadGroup?: (group: SofaResultGroup) => void;
  onPreviewVisible?: (stepId: string) => void;
  onRetryPreview?: (stepId: string) => void;
};

const NUMBER: Record<StepKind, string> = {
  replace: "00",
  front: "01",
  left45: "02",
  right45: "03",
  side: "02",
  close: "03",
  wide: "04",
};

function safeSceneStem(sceneName: string) {
  return sceneName.replace(/\.[^.]+$/, "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "scene";
}

function downloadGroup(group: SofaResultGroup) {
  for (const step of group.steps) {
    if (step.status !== "succeeded" || !step.downloadUrl) continue;
    const anchor = document.createElement("a");
    anchor.href = step.downloadUrl;
    anchor.download = `${safeSceneStem(group.sceneName)}_${NUMBER[step.kind]}_${step.label}.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }
}

function shouldObservePreview(step: SofaResultStep) {
  return step.status === "succeeded"
    && !step.previewUrl
    && (step.previewState === undefined || step.previewState === "idle");
}

function Preview({
  group,
  step,
  onRetryPreview,
}: {
  group: SofaResultGroup;
  step: SofaResultStep;
  onRetryPreview?: (stepId: string) => void;
}) {
  if (step.previewUrl) {
    return (
      <img
        src={step.previewUrl}
        alt={`${group.sceneName} ${step.label}`}
        loading="lazy"
        decoding="async"
      />
    );
  }

  if (step.status !== "succeeded") return null;

  if (step.previewState === "loading") {
    return <span className="preview-state">正在加载预览…</span>;
  }

  if (step.previewState === "error") {
    return (
      <span className="preview-state preview-error">
        <span role="alert">{step.previewError || "预览加载失败"}</span>
        <button type="button" onClick={() => onRetryPreview?.(step.id)}>重新加载</button>
      </span>
    );
  }

  if (step.previewState === "expired") {
    return <span className="preview-state">图片已过期</span>;
  }

  if (step.previewState === undefined || step.previewState === "idle") {
    return <span className="preview-state">等待进入可见区域</span>;
  }

  return null;
}

export function ResultGallery({
  groups = [],
  keepReplacement,
  loading = false,
  onDownloadGroup,
  onPreviewVisible,
  onRetryPreview,
}: Props) {
  const galleryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const gallery = galleryRef.current;
    if (!gallery || !onPreviewVisible || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const stepId = (entry.target as HTMLElement).dataset.stepId;
        if (!stepId) continue;
        observer.unobserve(entry.target);
        onPreviewVisible(stepId);
      }
    }, { rootMargin: "100% 0px" });

    gallery.querySelectorAll<HTMLElement>("[data-step-id]").forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [groups, keepReplacement, onPreviewVisible]);

  if (loading && !groups.length) {
    return <div className="gallery-state" aria-live="polite">正在读取任务结果…</div>;
  }

  if (!groups.length) {
    return (
      <div className="gallery-state">
        <b>网站结果库 · 保留24小时</b>
        <span>结果将在这里按场景归档；请在到期前下载保存。</span>
      </div>
    );
  }

  return (
    <div className="result-gallery" ref={galleryRef}>
      <p className="expiry-copy">网站结果保留24小时，请在到期前下载保存。</p>
      {groups.map((group) => {
        const steps = group.steps.filter((step) => keepReplacement || step.kind !== "replace");
        const downloadable = steps.filter((step) => step.status === "succeeded" && step.downloadUrl);
        const visibleGroup = { ...group, steps };

        return (
          <section className="result-group" role="group" aria-label={group.sceneName} key={group.sceneName}>
            <header>
              <div>
                <span>ORIGINAL SCENE</span>
                <h3>{group.sceneName}</h3>
              </div>
              <button
                type="button"
                onClick={() => (onDownloadGroup ?? downloadGroup)(visibleGroup)}
                disabled={!downloadable.length}
              >
                整组下载 {group.sceneName}
              </button>
            </header>
            <ol>
              {steps.map((step) => {
                const observePreview = shouldObservePreview(step);
                return (
                  <li
                    key={step.id}
                    data-status={step.status}
                    data-step-id={observePreview ? step.id : undefined}
                  >
                    <span className="result-number">{NUMBER[step.kind]}</span>
                    <div>
                      <Preview group={group} step={step} onRetryPreview={onRetryPreview} />
                      <b>{step.label}</b>
                      <small>{step.status}</small>
                    </div>
                    {step.status === "succeeded" && step.downloadUrl
                      ? <a href={step.downloadUrl} download>下载 {step.label}</a>
                      : <span aria-label={`${step.label}尚不可下载`}>—</span>}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
