import type { ReviewTemplateType } from "../../shared/buyer-review";

const OPTIONS: Array<{ value: ReviewTemplateType; label: string; hint: string }> = [
  { value: "general", label: "通用", hint: "使用已导入的私有评价库" },
  { value: "fabric", label: "布艺", hint: "柔和观感与温馨氛围" },
  { value: "functional", label: "功能", hint: "结构、调节与承托表现" },
  { value: "leather", label: "皮艺", hint: "利落轮廓与光泽质感" },
];

export function BuyerReviewTemplatePicker({
  value,
  onChange,
  disabled = false,
}: {
  value: ReviewTemplateType;
  onChange(value: ReviewTemplateType): void;
  disabled?: boolean;
}) {
  return <fieldset className="buyer-review-template-picker" disabled={disabled}>
    <legend>买家秀评价模板</legend>
    <div className="buyer-review-template-options">
      {OPTIONS.map((option) => <label key={option.value} className={value === option.value ? "is-active" : undefined}>
        <input
          type="radio"
          aria-label={option.label}
          name="buyer-review-template"
          value={option.value}
          checked={value === option.value}
          onChange={() => onChange(option.value)}
        />
        <span className="buyer-review-template-dot" />
        <span className="buyer-review-template-copy"><b>{option.label}</b><small>{option.hint}</small></span>
      </label>)}
    </div>
  </fieldset>;
}