import { useEffect, useMemo, useRef, type ChangeEvent, type DragEvent } from "react";

export type ReferenceStripProps = {
  files: File[];
  onAdd(files: File[]): void;
  onReorder(from: number, to: number): void;
  onRemove(index: number): void;
  onClear(): void;
};

export function ReferenceStrip({ files, onAdd, onReorder, onRemove, onClear }: ReferenceStripProps) {
  const dragging = useRef<number | null>(null);
  const previews = useMemo(() => files.map((file) => typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : ""), [files]);
  useEffect(() => () => previews.forEach((url) => { if (url && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url); }), [previews]);

  const addFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const next = Array.from(event.target.files ?? []);
    if (next.length) onAdd(next);
    event.target.value = "";
  };
  const drop = (to: number, event: DragEvent) => {
    event.preventDefault();
    if (dragging.current !== null && dragging.current !== to) onReorder(dragging.current, to);
    dragging.current = null;
  };

  return <section className="reference-strip" aria-label="参考图">
    <label className="reference-upload">
      <input type="file" accept="image/png,image/jpeg,image/webp" multiple aria-label="添加参考图" onChange={addFiles} />
      <b>＋ 添加参考图</b><span>支持多选或拖入，第一张为主参考</span>
    </label>
    {files.length > 0 && <div className="reference-strip-head"><span>已添加 {files.length} 张</span><button type="button" onClick={onClear}>全部清空</button></div>}
    <ol className="reference-track">
      {files.map((file, index) => <li key={file.name + file.lastModified + index} data-testid={`reference-${index}`} draggable onDragStart={() => { dragging.current = index; }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => drop(index, event)}>
        <div className="reference-thumb">{previews[index] ? <img src={previews[index]} alt="" /> : <span aria-hidden="true">IMG</span>}<b>{String(index + 1).padStart(2, "0")}</b>{index === 0 && <em>主参考</em>}</div>
        <span title={file.name}>{file.name}</span>
        <div className="reference-actions">
          <button type="button" aria-label={`将 ${file.name} 前移`} disabled={index === 0} onClick={() => onReorder(index, index - 1)}>←</button>
          <button type="button" aria-label={`将 ${file.name} 后移`} disabled={index === files.length - 1} onClick={() => onReorder(index, index + 1)}>→</button>
          <button type="button" aria-label={`删除 ${file.name}`} onClick={() => onRemove(index)}>×</button>
        </div>
      </li>)}
    </ol>
  </section>;
}

