// 너비 조정: 오른쪽 구역의 왼쪽 가장자리를 끌어 너비를 바꾼다. 바꾼 너비는 브라우저에 남기고, 두 번 누르면 원래 너비로 돌아간다.

import { useState, type KeyboardEvent, type PointerEvent } from 'react';

const read = (key: string, def: number) => {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : def;
  } catch { return def; }
};
const save = (key: string, v: number | null) => {
  try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, String(v)); } catch { /* 저장 못 해도 이번 화면에서는 바뀐 너비로 둔다 */ }
};

/** 너비 상태와 손잡이 동작. max 는 창 크기에 따라 바뀌므로 함수로 받는다. */
export function useWidth(key: string, def: number, min: number, max: () => number) {
  const [raw, setRaw] = useState(() => read(key, def));
  const clamp = (v: number) => Math.round(Math.max(min, Math.min(Math.max(min, max()), v)));
  const width = clamp(raw);
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const x0 = e.clientX;
    const w0 = width;
    let last = w0;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const move = (ev: globalThis.PointerEvent) => { last = clamp(w0 + (x0 - ev.clientX)); setRaw(last); };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing');
      save(key, last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const v = clamp(width + (e.key === 'ArrowLeft' ? 32 : -32));
    setRaw(v);
    save(key, v);
  };
  const reset = () => { setRaw(def); save(key, null); };
  return { width, onPointerDown, onKeyDown, reset };
}

/** 구역 왼쪽 가장자리의 손잡이(부모는 position: relative). */
export function ResizeHandle({ size, label }: { size: ReturnType<typeof useWidth>; label: string }) {
  return (
    <div
      className="resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={size.width}
      tabIndex={0}
      title="끌어서 너비 조정 · 두 번 눌러 원래 너비"
      onPointerDown={size.onPointerDown}
      onKeyDown={size.onKeyDown}
      onDoubleClick={size.reset}
    />
  );
}
