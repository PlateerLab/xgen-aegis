// 로컬 변경 저장소: 관리 조작과 속성 입력이 만든 변경 묶음을 브라우저에 저장하고, 결재 대기 · 승인 · 반려 · 되돌리기를 처리한다.
// 실제 환경에는 아무것도 쓰지 않는다. 설정 파일(JSON)로 내보내기 · 가져오기를 한다.
// 제품에 붙인 화면(host().actions === 'product')은 값을 바꾸지 않고, 조작 · 결재 · 제안이 모두 open 으로 그 일을 하는 제품 관리 화면을 띄운다.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  decide as decideChange, editProp, fromEdits, isPropEdit, parseFile, runOp, supersede, toFile,
  type ChangeSet, type Decision, type OpDef, type PropEdit, type RunResult, type Values,
} from './model/manage';
import type { Val, World } from './model/world';
import type { ScreenOpen } from './ui/ManageScreen';

export type { PropEdit };

type Notice = { text: string; delta: boolean };

export interface ManageStore {
  changes: ChangeSet[];
  seq: number;
  run: (w: World, def: OpDef, values: Values, ctx: { target: string | null; actor?: string | null }) => RunResult;
  setProp: (w: World, obj: string, prop: string, value: Val) => RunResult;
  resetProp: (obj: string, prop: string) => void;
  decide: (w: World, requestId: string, d: Decision, note?: string) => void;
  undo: (id: string) => void;
  clear: () => void;
  load: (file: { seq: number; changes: ChangeSet[] }) => void;
  /** 방금 한 일 한 줄. delta 가 true 면 App 이 통제 공백 수 변화를 붙인다. */
  notice: Notice | null;
  clearNotice: () => void;
  /** 제품에 붙인 화면: 항목 · 조작 · 결재 문서를 다루는 제품 관리 화면을 띄운다 */
  open?: (r: ScreenOpen) => void;
}

interface Saved { seq: number; changes: ChangeSet[] }
/** 저장소 안쪽: 옛 이름 호환 껍데기가 묶음 목록을 바로 바꿔 넣는 데 쓴다. */
interface Inner extends ManageStore { put: (next: Saved, note: Notice) => void }

const KEY = 'ops-intel.changes.v2';
const OLD_KEYS = ['aegis.changes.v2', 'aegis.edits.v1'];
const Ctx = createContext<Inner | null>(null);

/** 저장된 값을 읽는다. 새 키가 없으면 예전 이름의 저장값(읽기만)을 변경 묶음으로 옮겨 쓴다. */
function read(): Saved {
  try {
    const raw = [KEY, ...OLD_KEYS].map((k) => window.localStorage.getItem(k)).find((v) => v !== null);
    return raw ? parseFile(JSON.parse(raw)) : { seq: 0, changes: [] };
  } catch { return { seq: 0, changes: [] }; }
}

const DECIDE_LABEL: Record<Decision, string> = { approve: '승인', reject: '반려', cancel: '회수' };

/** 적용 결과 한 줄. */
function runNotice(c: ChangeSet): Notice {
  if (c.state === 'pending') return { text: `${c.label} 결재 대기 · 승인 후 적용`, delta: false };
  return { text: c.exempt ? `${c.label} 적용 · 슈퍼유저 결재 면제` : `${c.label} 적용`, delta: true };
}

export function ManageProvider({ open, children }: { open?: (r: ScreenOpen) => void; children: ReactNode }) {
  const [saved, setSaved] = useState<Saved>(read);
  const [notice, setNotice] = useState<Notice | null>(null);
  // 한 번의 입력이 조작을 잇달아 부르는 경우에도 앞 조작의 결과 위에 쌓이게 최신 값을 따로 든다
  const latest = useRef(saved);
  const put = useCallback((next: Saved, note: Notice) => {
    latest.current = next;
    setSaved(next);
    setNotice(note);
    try { window.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* 저장소를 못 쓰면 이번 화면에서만 유지 */ }
  }, []);

  const store = useMemo<Inner>(() => ({
    changes: saved.changes,
    seq: saved.seq,
    run: (w, def, values, ctx) => {
      const { seq, changes } = latest.current;
      const r = runOp(w, def, values, ctx, seq + 1);
      if (r.ok) put({ seq: seq + 1, changes: [...supersede(changes, r.change), r.change] }, runNotice(r.change));
      return r;
    },
    setProp: (w, obj, prop, value) => {
      const cur = latest.current;
      const next = editProp(w, cur.changes, obj, prop, value, cur.seq);
      if (next.result.ok) put({ seq: next.seq, changes: next.changes }, runNotice(next.result.change));
      else setNotice({ text: next.result.error, delta: false });
      return next.result;
    },
    resetProp: (obj, prop) => {
      const { seq, changes } = latest.current;
      const next = changes.filter((c) => !isPropEdit(c, obj, prop));
      if (next.length !== changes.length) put({ seq, changes: next }, { text: '속성 변경 되돌리기', delta: true });
    },
    decide: (w, requestId, d, note) => {
      const { seq, changes } = latest.current;
      const next = decideChange(w, changes, requestId, d, seq + 1, note);
      if (next === changes) return;
      const local = changes.find((c) => c.doc?.obj.id === requestId);
      // 동기화된 문서는 승인 · 반려 · 회수가 모두 대상에 닿을 수 있어 통제 공백 변화를 함께 보인다
      put({ seq: local ? seq : seq + 1, changes: next }, { text: `${local?.label ?? w.get(requestId)?.title ?? requestId} ${DECIDE_LABEL[d]}`, delta: d === 'approve' || !local });
    },
    undo: (id) => {
      const { seq, changes } = latest.current;
      const gone = changes.find((c) => c.id === id);
      if (gone) put({ seq, changes: changes.filter((c) => c !== gone) }, { text: `${gone.label || '속성 변경'} 되돌리기`, delta: true });
    },
    clear: () => put({ seq: latest.current.seq, changes: [] }, { text: '로컬 변경 초기화', delta: true }),
    // 묶음 번호가 앞선 것과 겹치지 않게 지금 번호보다 작아지지 않는다
    load: (file) => put({ seq: Math.max(file.seq, latest.current.seq), changes: file.changes }, { text: `설정 파일 적용 · 변경 ${file.changes.length}건`, delta: true }),
    notice,
    clearNotice: () => setNotice(null),
    open,
    put,
  }), [saved, notice, put, open]);
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

function useInner(): Inner {
  const s = useContext(Ctx);
  if (!s) throw new Error('ManageProvider 밖에서 useManage 를 불렀습니다');
  return s;
}

export function useManage(): ManageStore {
  return useInner();
}

export function downloadChanges(changes: ChangeSet[], seq: number) {
  const blob = new Blob([JSON.stringify(toFile(changes, seq), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'xgen-operations-intelligence-changes.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

export async function readChangesFile(f: File): Promise<{ seq: number; changes: ChangeSet[] }> {
  return parseFile(JSON.parse(await f.text()));
}

// ── 옛 이름 호환(상세의 속성 입력이 useManage 로 옮겨 가면 지운다) ──

export const EditProvider = ManageProvider;

/** 옛 직접 수정 모양의 얇은 껍데기. set 은 결재 판정 없이 바로 적용한다. */
export function useEdits(): { edits: PropEdit[]; set: (obj: string, prop: string, value: Val) => void; reset: (obj: string, prop: string) => void; clear: () => void; load: (xs: PropEdit[]) => void } {
  const mg = useInner();
  return useMemo(() => ({
    edits: mg.changes.flatMap((c) => { const p = c.ops[0]; return c.opId === 'prop.edit' && c.state === 'direct' && p?.op === 'set' ? [{ obj: p.obj, prop: p.prop, value: p.value }] : []; }),
    set: (obj, prop, value) => {
      const prev = mg.changes.find((c) => c.state === 'direct' && isPropEdit(c, obj, prop));
      const one: ChangeSet = { ...fromEdits([{ obj, prop, value }])[0], id: prev?.id ?? `chg-${mg.seq + 1}`, at: new Date().toISOString() };
      mg.put({ seq: prev ? mg.seq : mg.seq + 1, changes: prev ? mg.changes.map((c) => (c === prev ? one : c)) : [...mg.changes, one] }, { text: '속성 변경 적용', delta: true });
    },
    reset: mg.resetProp,
    clear: mg.clear,
    load: (xs) => mg.load({ seq: xs.length, changes: fromEdits(xs) }),
  }), [mg]);
}
