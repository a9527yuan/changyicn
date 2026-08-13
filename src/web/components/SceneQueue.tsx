import { useRef, type DragEvent } from "react";

type SceneQueueProps = {
  scenes: File[];
  locked: boolean;
  onChange(next: File[]): void;
};

export function SceneQueue({ scenes, locked, onChange }: SceneQueueProps) {
  const dragging = useRef<number | null>(null);
  const move = (from: number, to: number) => {
    if (locked || from === to || to < 0 || to >= scenes.length) return;
    const next = [...scenes]; const [file] = next.splice(from, 1); next.splice(to, 0, file); onChange(next);
  };
  const drop = (to: number, event: DragEvent) => {
    event.preventDefault();
    if (dragging.current !== null) move(dragging.current, to);
    dragging.current = null;
  };

  return <ol className="scene-queue" aria-label="场景排序队列">
    {scenes.map((file, index) => <li key={file.name + file.lastModified + index} data-testid={`scene-${index}`} draggable={!locked} onDragStart={() => { dragging.current = index; }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => drop(index, event)}>
      <b>{String(index + 1).padStart(2, "0")}</b><span>{file.name}</span>
      <div>
        <button type="button" aria-label={`上移 ${file.name}`} disabled={locked || index === 0} onClick={() => move(index, index - 1)}>↑</button>
        <button type="button" aria-label={`下移 ${file.name}`} disabled={locked || index === scenes.length - 1} onClick={() => move(index, index + 1)}>↓</button>
        <button type="button" aria-label={`删除 ${file.name}`} disabled={locked} onClick={() => onChange(scenes.filter((_, current) => current !== index))}>×</button>
      </div>
    </li>)}
  </ol>;
}

