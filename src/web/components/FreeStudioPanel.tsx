import type { ImageDraft, ImageRatio } from "../../shared/contracts";
import { ReferenceStrip } from "./ReferenceStrip";

type Props = {
  draft: ImageDraft;
  models: string[];
  disabled?: boolean;
  onChange(next: ImageDraft): void;
  onSubmit(snapshot: ImageDraft): void;
};

const STYLES = ["自然光", "商业摄影", "极简空间", "高质感材质"];
const RATIOS: Array<{ value: ImageRatio; label: string }> = [
  { value: "auto", label: "自动构图" }, { value: "square", label: "1:1 方形" },
  { value: "landscape", label: "4:3 横向" }, { value: "portrait", label: "3:4 竖向" },
  { value: "wide", label: "16:9 宽屏" }, { value: "source", label: "跟随参考图" },
];

export function FreeStudioPanel({ draft, models, disabled = false, onChange, onSubmit }: Props) {
  const update = (patch: Partial<ImageDraft>) => onChange({ ...draft, ...patch });
  const toggleStyle = (style: string) => {
    const tokens = draft.prompt.split(/[,，]\s*/).map((token) => token.trim()).filter(Boolean);
    const next = tokens.includes(style) ? tokens.filter((token) => token !== style) : [...tokens, style];
    update({ prompt: next.join("，") });
  };
  const removeReference = (index: number) => {
    const references = draft.references.filter((_, current) => current !== index);
    update({ references, ratio: references.length === 0 && draft.ratio === "source" ? "auto" : draft.ratio });
  };
  const reorder = (from: number, to: number) => {
    const references = [...draft.references];
    const [file] = references.splice(from, 1);
    references.splice(to, 0, file);
    update({ references });
  };

  return <section className="free-studio-panel">
    <div className="studio-mode-note"><span>FREE CREATE</span><b>当前轮次参数</b><p>提交后参数会冻结，结果按完成顺序即时显示。</p></div>
    <label className="prompt-field">提示词
      <textarea aria-label="提示词" value={draft.prompt} maxLength={8000} onChange={(event) => update({ prompt: event.target.value })} placeholder="描述画面主体、空间、光线与材质…" />
      <small>{draft.prompt.length}/8000</small>
    </label>
    <div className="prompt-tools"><button type="button">优化提示词</button><span>快捷风格</span></div>
    <div className="style-chips">{STYLES.map((style) => <button key={style} type="button" aria-pressed={draft.prompt.split(/[,，]\s*/).includes(style)} onClick={() => toggleStyle(style)}>{style}</button>)}</div>
    <ReferenceStrip files={draft.references} onAdd={(files) => update({ references: [...draft.references, ...files] })} onReorder={reorder} onRemove={removeReference} onClear={() => update({ references: [], ratio: draft.ratio === "source" ? "auto" : draft.ratio })} />
    <div className="studio-settings-grid">
      <label>画面比例<select aria-label="画面比例" value={draft.ratio} onChange={(event) => update({ ratio: event.target.value as ImageRatio })}>{RATIOS.map((ratio) => <option key={ratio.value} value={ratio.value} disabled={ratio.value === "source" && draft.references.length === 0}>{ratio.label}</option>)}</select></label>
      <label>生成数量<span className="count-stepper"><button type="button" aria-label="减少生成数量" onClick={() => update({ count: Math.max(1, draft.count - 1) })}>−</button><output>{draft.count}</output><button type="button" aria-label="增加生成数量" onClick={() => update({ count: Math.min(8, draft.count + 1) })}>＋</button></span></label>
    </div>
    <label className="model-field">生成模型<select aria-label="生成模型" value={draft.model} onChange={(event) => update({ model: event.target.value })}>{models.map((model) => <option key={model}>{model}</option>)}</select></label>
    <button className="free-generate-button" type="button" disabled={disabled || !draft.prompt.trim() || !draft.model} onClick={() => onSubmit({ ...draft, references: [...draft.references] })}>开始自由生图</button>
  </section>;
}

