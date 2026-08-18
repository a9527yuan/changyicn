import { useState } from "react";
import type { ReviewTemplateType } from "../../shared/buyer-review";

const OPTIONS: Array<{ value: ReviewTemplateType; label: string; hint: string }> = [
  { value: "general", label: "通用", hint: "适合多数沙发与空间" },
  { value: "fabric", label: "布艺", hint: "突出面料、触感与温馨感" },
  { value: "functional", label: "功能", hint: "突出调节、承托与使用体验" },
  { value: "leather", label: "皮艺", hint: "突出皮质、光泽与利落质感" },
];

async function readUtf8(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("无法读取 TXT"));
    reader.readAsText(file, "utf-8");
  });
}

export function BuyerReviewTemplatePicker({
  value,
  onChange,
  onSaveGeneralTemplate,
  disabled = false,
}: {
  value: ReviewTemplateType;
  onChange(value: ReviewTemplateType): void;
  onSaveGeneralTemplate(text: string): Promise<{ candidateCount: number; updatedAt: string }>;
  disabled?: boolean;
}) {
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const importTemplate = async (file: File | undefined) => {
    setMessage("");
    setError("");
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".txt")) {
      setError("仅支持 TXT 文本文件");
      return;
    }
    if (file.size > 262144) {
      setError("TXT 不能超过 256 KiB");
      return;
    }
    setSaving(true);
    try {
      const result = await onSaveGeneralTemplate(await readUtf8(file));
      setMessage(`已保存 ${result.candidateCount} 条通用文案`);
    } catch {
      setError("TXT 内容无效或保存失败，请检查每条文案后重试");
    } finally {
      setSaving(false);
    }
  };

  return <fieldset className="buyer-review-template-picker" disabled={disabled || saving}>
    <legend>买家秀评价模板</legend>
    <div className="buyer-review-template-options">
      {OPTIONS.map((option) => <label key={option.value}>
        <input
          type="radio"
          aria-label={option.label}
          name="buyer-review-template"
          value={option.value}
          checked={value === option.value}
          onChange={() => onChange(option.value)}
        />
        <span><b>{option.label}</b><small>{option.hint}</small></span>
      </label>)}
    </div>
    <label className="buyer-review-template-upload">
      <span>可选：上传你的通用文字 TXT 模板</span>
      <input
        aria-label="上传通用评价 TXT"
        type="file"
        accept=".txt,text/plain"
        onChange={(event) => {
          const input = event.currentTarget;
          void importTemplate(input.files?.[0]).finally(() => { input.value = ""; });
        }}
      />
    </label>
    {message ? <p role="status">{message}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
  </fieldset>;
}
