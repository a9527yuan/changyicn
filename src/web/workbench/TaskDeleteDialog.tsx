import { useEffect, useRef } from "react";

export function TaskDeleteDialog({
  count,
  busy,
  onCancel,
  onConfirm,
}: {
  count: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    confirmRef.current?.focus();
  }, []);

  return <div className="delete-dialog-backdrop" role="presentation">
    <section
      className="delete-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-dialog-title"
      aria-describedby="delete-dialog-description"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) onCancel();
      }}
    >
      <p className="eyebrow">PERMANENT DELETE</p>
      <h2 id="delete-dialog-title">彻底删除 {count} 个任务？</h2>
      <p id="delete-dialog-description">
        删除后，网站中的任务记录、进度和全部结果会被彻底清除。电脑中的原图不会删除。
      </p>
      <div className="delete-dialog-actions">
        <button type="button" disabled={busy} onClick={onCancel}>取消</button>
        <button ref={confirmRef} className="danger-action" type="button" disabled={busy} onClick={onConfirm}>
          {busy ? "正在删除…" : "确认删除"}
        </button>
      </div>
    </section>
  </div>;
}
