// 관리 조작 공용 부품: 조작 버튼 · 입력 창 · 확인 창 · 결재 판정 줄 · 변경 목록 · 결재함.
// 전부 저장소(useManage)를 쓰고, 부르는 쪽은 온톨로지와 대상만 넘긴다. 조작의 길은 붙인 곳이 정한다(host().actions):
// local 은 이 화면 안의 모의 변경(브라우저에만 저장), product 는 그 일을 하는 제품 관리 화면을 띄운다(저장 · 결재는 제품 화면이 한다).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { downloadChanges, readChangesFile, useManage } from '../custom';
import {
  NO_TAB, actionOf, applies, describeChange, disabledOf, fieldsOf, gateOf, initialValues, isApplied, menuOf, opById, opGroups, opsFor, optionsFor, ownerOf, requestInfo, staleOf, tabOf,
  type ChangeSet, type ChangeState, type Decision, type Field, type FieldValue, type Gate, type OpCtx, type OpDef, type RunResult, type Values, type Via,
} from '../model/manage';
import { OT, fmtValue } from '../model/schema';
import type { Obj, World } from '../model/world';
import type { Ontology } from '../useOntology';
import { host } from '../host';
import type { ScreenOpen } from './ManageScreen';
import '../manage.css';

const stop = (e: MouseEvent) => e.stopPropagation();
const ids = (v: FieldValue): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []);
const labelOf = (def: OpDef, ctx: OpCtx) => (typeof def.label === 'function' ? def.label(ctx) : def.label);
const confirmOf = (def: OpDef, ctx: OpCtx) => (typeof def.confirm === 'function' ? def.confirm(ctx) : def.confirm ?? null);
// 제품 화면: 화면 계약에서 찾은 탭, 어느 화면도 부르지 않는 조치는 「제품 화면에 없는 조치」, 그 밖은 그 종류의 대표 화면(화면 계약)
const refOf = (def: OpDef, v: Values, ctx: OpCtx) => ({
  menu: tabOf(def, ctx) === null ? (def.offContract ? `${NO_TAB} · API 가 화면 계약에 없음` : NO_TAB) : menuOf(def, ctx),
  api: typeof def.api === 'function' ? def.api(ctx) : def.api,
  via: typeof def.via === 'function' ? def.via(v, ctx) : def.via,
});
const ctxFor = (w: World, def: OpDef, target: string | null, actor: string | null): OpCtx => ({ w, target: def.types.includes('*') || !target ? null : w.get(target) ?? null, actor });
const fmtAt = (iso: string) => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// ── 창 ──

// 겹쳐 뜬 창은 맨 위 창만 Esc 를 받는다
const openLayers: symbol[] = [];

/** 화면 가운데 뜨는 창. Esc 와 바깥 누르기로 닫힌다. 본문 폭을 밀지 않게 문서 맨 위에 띄운다. */
function Modal({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const me = Symbol('layer');
    openLayers.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || openLayers[openLayers.length - 1] !== me) return;
      e.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    box.current?.querySelector<HTMLElement>('input, select, textarea, button.primary, button.danger')?.focus();
    return () => {
      window.removeEventListener('keydown', onKey, true);
      openLayers.splice(openLayers.indexOf(me), 1);
    };
  }, []);
  // 창 안의 클릭 · 키 입력이 창을 연 줄(표의 행 선택 등)로 올라가지 않게 막는다
  return createPortal(
    <div className="mg-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} onClick={stop} onDoubleClick={stop} onKeyDown={(e) => e.stopPropagation()}>
      <div className="mg-dialog" role="dialog" aria-modal="true" aria-label={label} ref={box}>{children}</div>
    </div>,
    host().portalRoot(),
  );
}

/** 확인 창. 삭제 · 회수 · 초기화 · 가져오기(교체)에 쓴다. */
export function ConfirmDialog({ title, body, confirmLabel, tone = 'plain', onConfirm, onCancel }: {
  title: string; body: ReactNode; confirmLabel: string; tone?: 'plain' | 'danger';
  onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Modal label={title} onClose={onCancel}>
      <div className="mg-dialog-head"><b>{title}</b><button type="button" className="icon-btn" aria-label="닫기" onClick={onCancel}>×</button></div>
      <div className="mg-dialog-body">
        <div className="mg-confirm">{body}</div>
        <div className="mg-dialog-foot">
          <button type="button" className="btn small" data-mg="cancel" onClick={onCancel}>취소</button>
          <button type="button" className={`btn small ${tone === 'danger' ? 'danger' : 'primary'}`} data-mg="apply" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </Modal>
  );
}

// ── 한 줄 표시 ──

const GATE_TEXT: Record<Exclude<Gate['kind'], 'none' | 'required'>, string> = {
  missing: '결재 행위 없음 · 바로 적용', off: '결재 필수 꺼짐 · 바로 적용', exempt: '슈퍼유저 결재 면제 · 바로 적용', unknown: '결재 대상 확인 안 됨 · 바로 적용',
};

/** 결재 판정 한 줄. */
export function GateNote({ gate, w }: { gate: Gate; w: World }) {
  if (gate.kind === 'none') return null;
  const text = gate.kind !== 'required' ? GATE_TEXT[gate.kind]
    : gate.blocked ? '결재 필수 · 결재선 미지정 · 기본 결재선 지정 후 요청'
    : `결재 필수 · 결재 대기 문서 생성 · ${gate.line ? w.get(gate.line)?.title ?? gate.line : '소유자 결재'}${gate.exemptUnknown ? ' · 슈퍼유저 면제 여부 확인 안 됨' : ''}`;
  // 결재 대상을 정하지 못하면 후보 행위 이름을 보인다(결재가 없다고 하지 않는다)
  const who = gate.kind === 'unknown' ? gate.candidates.map((k) => w.action(k)?.title ?? k).join(' · ') : w.action(gate.action)?.title ?? gate.action;
  return (
    <div className={`mg-line mg-gate mg-gate-${gate.kind}`} data-mg="gate">
      <span className="mg-key">결재</span>
      <span className="mg-line-main">{who ? <span className="muted">{who}</span> : null} <span>{text}</span></span>
      {gate.kind === 'missing' ? <span className="chip kind-product">제품 보강 필요</span> : null}
    </div>
  );
}

const STATE_LABEL: Record<ChangeState, string> = { direct: '적용', pending: '결재 대기', approved: '승인', rejected: '반려', canceled: '회수' };
const STATE_TONE: Record<ChangeState, string> = { direct: 'chip-info', pending: 'chip-warn', approved: 'chip-ok', rejected: 'chip-bad', canceled: 'chip-muted' };

/** 결재 상태 칩: 적용 · 결재 대기 · 승인 · 반려 · 회수 (+ 슈퍼유저 면제). */
export function StateChip({ state, exempt }: { state: ChangeState; exempt?: boolean }) {
  return (
    <>
      <span className={`chip ${STATE_TONE[state]}`}>{STATE_LABEL[state]}</span>
      {exempt ? <span className="chip chip-muted">슈퍼유저 면제</span> : null}
    </>
  );
}

// 경로로 적힌 API 만 고정폭 글꼴로 보인다(「대응 설정 없음」 같은 글은 본문 글꼴)
const IS_ROUTE = /^(GET|POST|PUT|PATCH|DELETE) \//;
const ViaChip = ({ via }: { via: Via }) => (via === 'none' ? <span className="chip kind-product">제품 보강 필요</span> : via === 'deploy' ? <span className="chip chip-muted">배포 값</span> : null);

/** 제품 대응 한 줄: 메뉴 · API · 「제품 보강 필요」 또는 「배포 값」 칩. */
export function ProductRef({ menu, api, via }: { menu: string; api: string; via: Via }) {
  return (
    <div className="mg-line mg-ref" data-mg="ref">
      <span className="mg-key">제품</span>
      <span className="mg-line-main">{menu || '대응 화면 없음'}{api ? <span className={`mg-api ${IS_ROUTE.test(api) ? 'mono' : ''}`}>{api}</span> : null}</span>
      <ViaChip via={via} />
    </div>
  );
}

// ── 입력 칸 ──

const PICK_LIMIT = 20;
const SEARCH_FROM = 8;

/** 대상 고르기. 검색 칸 + 목록(배지 · 이름 · 타입). 20개 넘으면 검색으로 좁힌다. 하나만 고르는 칸은 고르면 목록을 접는다. */
export function ObjectPicker({ w, types, value, multiple, filter, disabledReason, onChange, placeholder, collapsed }: {
  w: World; types: string[]; value: string[]; multiple?: boolean;
  filter?: (o: Obj) => boolean; disabledReason?: (o: Obj) => string | null;
  onChange: (ids: string[]) => void; placeholder?: string;
  collapsed?: boolean;   // 선택 입력 칸: 목록을 접어 두고 「선택」을 눌러 편다
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(!collapsed);
  const all = useMemo(() => types.flatMap((t) => w.ofType(t)).sort((a, b) => a.title.localeCompare(b.title, 'ko', { numeric: true })), [w, types]);
  const pool = filter ? all.filter((o) => value.includes(o.id) || filter(o)) : all;
  const text = q.trim().toLowerCase();
  const hits = pool.filter((o) => !value.includes(o.id) && (!text || o.title.toLowerCase().includes(text) || o.id.toLowerCase().includes(text)));
  const picked = value.map((id) => w.get(id)).filter((o): o is Obj => !!o);
  const pick = (id: string) => { setQ(''); onChange(multiple ? [...value, id] : [id]); };
  const listed = open && (multiple || picked.length === 0);
  return (
    <div className="mg-picker">
      {picked.length > 0 && (
        <div className="mg-picked">
          {picked.map((o) => (
            <span key={o.id} className="mg-picked-item">
              <span className="g-badge sm" style={{ background: OT[o.type].color }}>{OT[o.type].badge}</span>
              <span className="mg-ellipsis">{o.title}</span>
              <button type="button" className="mg-x" aria-label={`${o.title} 선택 해제`} onClick={() => onChange(value.filter((x) => x !== o.id))}>×</button>
            </span>
          ))}
        </div>
      )}
      {!open && (multiple || picked.length === 0) ? <button type="button" className="mg-pick-open" data-mg="pick-open" onClick={() => setOpen(true)}>선택</button> : null}
      {listed && pool.length > SEARCH_FROM && (
        <input className="mg-input mg-search" value={q} placeholder={placeholder ?? '이름 검색'} aria-label="이름 검색" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
      )}
      {!listed ? null : hits.length > 0 ? (
        <div className="mg-pick-list" role="listbox">
          {hits.slice(0, PICK_LIMIT).map((o) => {
            const why = disabledReason?.(o) ?? null;
            return (
              <button key={o.id} type="button" role="option" aria-selected={false} className="mg-pick-item" data-pick={o.id} disabled={!!why} title={why ?? undefined} onClick={() => pick(o.id)}>
                <span className="g-badge sm" style={{ background: OT[o.type].color }}>{OT[o.type].badge}</span>
                <span className="mg-ellipsis">{o.title}</span>
                {why ? <span className="mg-why">{why}</span> : types.length > 1 ? <span className="muted sm">{OT[o.type].label}</span> : null}
              </button>
            );
          })}
        </div>
      ) : picked.length === 0 || text ? <div className="muted sm">해당 항목이 없습니다.</div> : null}
      {listed && hits.length > PICK_LIMIT ? <div className="muted sm">{hits.length.toLocaleString('ko-KR')}개 중 {PICK_LIMIT}개 표시 · 검색으로 범위를 좁힙니다.</div> : null}
    </div>
  );
}

/** 입력 칸 하나. kind 에 따라 선택 상자 · 여러 개 선택 · 숫자(단위) · 글 · 날짜 · 예/아니요 · 대상 고르기. */
export function FieldInput({ field, value, onChange, ctx }: { field: Field; value: FieldValue; onChange: (v: FieldValue) => void; ctx: OpCtx }) {
  const text = value === null || value === undefined || Array.isArray(value) ? '' : String(value);
  if (field.kind === 'select') {
    const opts = optionsFor(field, ctx);
    return (
      <select className="mg-input" aria-label={field.label} value={text} onChange={(e) => onChange(e.target.value)}>
        {'' in opts ? null : <option value="">{field.required ? '선택' : '선택 안 함'}</option>}
        {Object.entries(opts).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    );
  }
  if (field.kind === 'multi') {
    const picked = ids(value);
    const opts = Object.entries(optionsFor(field, ctx));
    if (!opts.length) return <div className="muted sm">해당 항목이 없습니다.</div>;
    return (
      <div className="mg-checks">
        {opts.map(([k, v]) => (
          <label key={k} className="mg-check">
            <input type="checkbox" checked={picked.includes(k)} onChange={(e) => onChange(e.target.checked ? [...picked, k] : picked.filter((x) => x !== k))} />
            <span>{v}</span>
          </label>
        ))}
      </div>
    );
  }
  if (field.kind === 'bool') {
    return (
      <select className="mg-input" aria-label={field.label} value={value === true ? 'true' : 'false'} onChange={(e) => onChange(e.target.value === 'true')}>
        <option value="true">예</option>
        <option value="false">아니요</option>
      </select>
    );
  }
  if (field.kind === 'pick' || field.kind === 'picks') {
    const many = field.kind === 'picks';
    return (
      <ObjectPicker
        w={ctx.w} types={field.pickTypes ?? []} value={ids(value)} multiple={many}
        filter={field.pickFilter ? (o) => field.pickFilter!(o, ctx) : undefined}
        disabledReason={field.pickDisabled ? (o) => field.pickDisabled!(o, ctx) : undefined}
        onChange={(next) => onChange(many ? next : next[0] ?? null)}
        collapsed={!field.required && ids(value).length === 0}
      />
    );
  }
  if (field.kind === 'number') {
    return (
      <span className="mg-number">
        <input className="mg-input" aria-label={field.label} inputMode="decimal" value={text} onChange={(e) => onChange(e.target.value)} />
        {field.unit ? <span className="unit">{field.unit}</span> : null}
      </span>
    );
  }
  return <input className="mg-input wide" aria-label={field.label} type={field.kind === 'date' ? 'date' : 'text'} value={text} onChange={(e) => onChange(e.target.value)} />;
}

// ── 조작 ──

/** 입력 폼 + 결재 판정 줄 + 제품 대응 줄 + 적용 버튼. 화면 가운데 뜨는 창(가로 최대 480px). OpBar · OpButton 이 연다. */
export function OpDialog({ ont, op, target, actor, preset, onClose, onDone }: {
  ont: Ontology; op: OpDef; target: string | null; actor: string | null;
  preset?: Values; onClose: () => void; onDone?: (r: RunResult) => void;
}) {
  const mg = useManage();
  const w = ont.world;
  const ctx = ctxFor(w, op, target, actor);
  const [values, setValues] = useState<Values>(() => initialValues(op, ctx, preset));
  const [error, setError] = useState<string | null>(null);
  const label = labelOf(op, ctx);
  const tone = confirmOf(op, ctx);
  // 입력에 따라 결재가 걸리기도 하고 풀리기도 한다(범위를 넓히는 경우에만 걸리는 조작)
  const gate = gateOf(w, actionOf(op, values, ctx), actor);
  const apply = () => {
    const r = mg.run(w, op, values, { target, actor });
    if (!r.ok) { setError(r.error); return; }
    onClose();
    onDone?.(r);
  };
  return (
    <Modal label={label} onClose={onClose}>
      <div className="mg-dialog-head">
        <b>{label}</b>
        {ctx.target ? <span className="muted sm mg-ellipsis">{OT[ctx.target.type].label} · {ctx.target.title}</span> : null}
        <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>×</button>
      </div>
      <form className="mg-dialog-form" onSubmit={(e) => { e.preventDefault(); apply(); }}>
        <div className="mg-dialog-body">
        {tone && op.confirmText ? <div className="mg-confirm">{op.confirmText(ctx)}</div> : null}
        {fieldsOf(op, ctx).filter((f) => !f.showIf || f.showIf(values)).map((f) => (
          <div key={f.key} className="mg-field" data-field={f.key}>
            <div className="mg-field-label">{f.label}{f.required ? <span className="mg-req">필수</span> : null}</div>
            <FieldInput field={f} value={values[f.key] ?? null} onChange={(v) => { setValues((cur) => ({ ...cur, [f.key]: v })); setError(null); }} ctx={ctx} />
            {f.hint ? <div className="mg-hint">{f.hint}</div> : null}
          </div>
        ))}
        <GateNote gate={gate} w={w} />
        <ProductRef {...refOf(op, values, ctx)} />
        {error ? <div className="mg-error" data-mg="error" role="alert">{error}</div> : null}
        </div>
        <div className="mg-dialog-foot fixed">
          <button type="button" className="btn small" data-mg="cancel" onClick={onClose}>취소</button>
          <button type="submit" className={`btn small ${tone === 'danger' ? 'danger' : 'primary'}`} data-mg="apply">{gate.kind === 'required' ? '결재 요청' : '적용'}</button>
        </div>
      </form>
    </Modal>
  );
}

// 제품 화면에 없는 조치(어느 화면 계약도 부르지 않는 API)는 제품에 붙인 화면에서 열 화면이 없다
const offProduct = (def: OpDef, ctx: OpCtx) => host().actions === 'product' && tabOf(def, ctx) === null;
/** 누를 수 없는 까닭: 조작의 조건, 제품에 붙인 화면이면 제품 화면에 없는 조치 */
const whyOff = (def: OpDef, ctx: OpCtx) => disabledOf(def, ctx) ?? (offProduct(def, ctx) ? `${NO_TAB}(제품 보강 필요)` : null);
const OPEN_TITLE = '그 일을 하는 제품 관리 화면을 엽니다';

/** 조작 하나를 제품 관리 화면으로 여는 요청: 그 조작을 하는 화면 · 대상 · 미리 채울 값. 누를 수 없는 조작이면 까닭(off). 대화가 말로 고른 조작도 이 길로 연다 */
export function opOpen(w: World, def: OpDef, target: string | null, actor: string | null, preset?: Values): { open: ScreenOpen; off: null } | { open: null; off: string } {
  const ctx = ctxFor(w, def, target, actor);
  const off = whyOff(def, ctx);
  if (off) return { open: null, off };
  const menu = menuOf(def, ctx);
  return { open: { focus: target, op: def.id, preset, ...(menu && menu !== NO_TAB ? { menu } : {}) }, off: null };
}

/** 조작 하나를 여는 방법: 입력 칸이 있으면 입력 창, 확인이 있으면 확인 창, 둘 다 없으면 바로 실행. 제품에 붙인 화면이면 그 일을 하는 제품 관리 화면을 띄운다 */
function useOp(ont: Ontology, target: string | null, actor: string | null, onDone?: (r: RunResult) => void, preset?: Values) {
  const mg = useManage();
  const w = ont.world;
  const [open, setOpen] = useState<{ def: OpDef; form: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (def: OpDef) => {
    const r = mg.run(w, def, {}, { target, actor });
    if (!r.ok) { setError(r.error); return; }
    setError(null);
    setOpen(null);
    onDone?.(r);
  };
  // ask: 확인 없이 바로 실행되는 조작도 확인 창을 먼저 띄운다
  const start = (def: OpDef, ask = false) => {
    setError(null);
    if (host().actions === 'product') { const r = opOpen(w, def, target, actor, preset); if (r.open) mg.open?.(r.open); else setError(r.off); return; }
    const ctx = ctxFor(w, def, target, actor);
    if (fieldsOf(def, ctx).length) { setOpen({ def, form: true }); return; }
    const invalid = def.validate?.({}, ctx);
    if (invalid) { setError(invalid); return; }
    if (ask || confirmOf(def, ctx)) setOpen({ def, form: false });
    else run(def);
  };
  let layer: ReactNode = null;
  if (open?.form) layer = <OpDialog ont={ont} op={open.def} target={target} actor={actor} preset={preset} onClose={() => setOpen(null)} onDone={onDone} />;
  else if (open) {
    const ctx = ctxFor(w, open.def, target, actor);
    const gate = gateOf(w, actionOf(open.def, {}, ctx), actor);
    const label = labelOf(open.def, ctx);
    layer = (
      <ConfirmDialog
        title={label} tone={confirmOf(open.def, ctx) ?? 'plain'} confirmLabel={gate.kind === 'required' ? '결재 요청' : label}
        onConfirm={() => run(open.def)} onCancel={() => { setOpen(null); setError(null); }}
        body={(
          <>
            <div>{open.def.confirmText?.(ctx) ?? `${label}을(를) 적용합니다.`}</div>
            <GateNote gate={gate} w={w} />
            <ProductRef {...refOf(open.def, {}, ctx)} />
            {error ? <div className="mg-error" data-mg="error" role="alert">{error}</div> : null}
          </>
        )}
      />
    );
  }
  // 창이 떠 있는 동안의 오류는 창 안에, 바로 실행한 조작의 오류는 버튼 옆에 보인다
  return { start, layer, error: open ? null : error };
}

const resolveActor = (w: World, target: string | null, actor: string | null | undefined) => (actor === undefined ? (target ? ownerOf(w, target) : null) : actor);
const isDanger = (def: OpDef, ctx: OpCtx) => confirmOf(def, ctx) === 'danger';

/** 조작 버튼 줄. 대상에 낼 수 있는 조작을 버튼으로 낸다. 낼 조작이 없으면 null. */
export function OpBar({ ont, target, ops, actor, compact, max = 2, moreLabel = '더 보기', here, onDone }: {
  ont: Ontology;
  target: string | null;
  ops?: (OpDef | string)[];
  actor?: string | null;
  compact?: boolean;
  max?: number;
  moreLabel?: string;
  /** 지금 보는 제품 화면(메뉴): 그 화면의 조작을 먼저 보인다 */
  here?: string | null;
  onDone?: (r: RunResult) => void;
}) {
  const w = ont.world;
  const who = resolveActor(w, target, actor);
  const op = useOp(ont, target, who, onDone);
  // 더 보기 메뉴: 연 단추의 자리(top · bottom · left). 메뉴 자리는 그린 뒤 실제 크기를 재서 정한다
  const [menu, setMenu] = useState<{ x: number; top: number; bottom: number } | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight?: number } | null>(null);
  const menuEl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    // 메뉴 안을 굴리는 것은 닫지 않는다(조작이 많으면 메뉴가 스크롤된다)
    const scrolled = (e: Event) => { if (!menuEl.current?.contains(e.target as Node)) setMenu(null); };
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', scrolled, true);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('scroll', scrolled, true); };
  }, [menu]);
  // 단추 아래에 들어가면 아래, 아니면 위, 둘 다 모자라면 넓은 쪽에 붙이고 그 높이 안에서 스크롤(화면 밖으로 잘리지 않게)
  useLayoutEffect(() => {
    if (!menu || !menuEl.current) { setPlace(null); return; }
    const m = 8, gap = 4;
    const h = menuEl.current.scrollHeight;
    const wd = menuEl.current.offsetWidth;
    const below = window.innerHeight - menu.bottom - gap - m;
    const above = menu.top - gap - m;
    const left = Math.max(m, Math.min(menu.x, window.innerWidth - wd - m));
    if (h <= below) setPlace({ left, top: menu.bottom + gap });
    else if (h <= above) setPlace({ left, top: menu.top - gap - h });
    else if (below >= above) setPlace({ left, top: menu.bottom + gap, maxHeight: below });
    else setPlace({ left, top: m, maxHeight: above });
  }, [menu]);
  const ctx: OpCtx = { w, target: target ? w.get(target) ?? null : null, actor: who };
  const defs = ops
    ? ops.map((x) => (typeof x === 'string' ? opById(x) : x)).filter((d): d is OpDef => !!d && applies(d, ctxFor(w, d, target, who)))
    : target ? opsFor(w, target, who) : [];
  // 이 설치에 없는 조작(id 로 넘겼는데 조작 표 · 화면 계약에 없는 것)은 버리지 않고 없다고 보인다
  const lost = (ops ?? []).filter((x): x is string => typeof x === 'string' && !opById(x));
  if (!defs.length && !lost.length) return op.layer ? <>{op.layer}</> : null;
  const cOf = (d: OpDef) => (d.types.includes('*') ? { ...ctx, target: null } : ctx);
  // 제품 화면(탭)별로 묶는다: 지금 화면 먼저, 제품 화면에 없는 조치는 맨 뒤에 따로
  const groups = opGroups(defs, cOf, here);
  const ordered = groups.flatMap((g) => g.defs);
  const head = compact ? ordered.slice(0, max) : ordered;
  const rest = compact ? ordered.slice(max) : [];
  const titled = (list: OpDef[], cls: string, headCls: string) => groups.flatMap((g) => {
    const xs = g.defs.filter((d) => list.includes(d));
    if (!xs.length) return [];
    const title = groups.length > 1 && g.title ? [<span key={`head:${g.menu ?? g.title}`} className={headCls} title={g.menu ?? undefined}>{g.title}</span>] : [];
    return [...title, ...xs.map((d) => button(d, cls))];
  });
  const button = (d: OpDef, cls: string) => {
    const c = cOf(d);
    const why = whyOff(d, c);
    return (
      <span key={d.id} className="mg-op-wrap">
        <button type="button" className={`${cls} ${isDanger(d, c) ? 'mg-danger' : ''}`} data-ui-id="ao-op" data-op={d.id} disabled={!!why} title={why ?? (host().actions === 'product' ? OPEN_TITLE : undefined)} onClick={(e) => { e.stopPropagation(); setMenu(null); op.start(d); }}>{labelOf(d, c)}</button>
        {why && !compact ? <span className="mg-why">{why}</span> : null}
      </span>
    );
  };
  return (
    <span data-ui-id="ao-op-bar" className={`mg-bar ${compact ? 'compact' : ''}`} onClick={stop} onDoubleClick={stop}>
      {compact ? head.map((d) => button(d, 'mg-op')) : titled(head, 'btn small mg-op', 'mg-group-head')}
      {lost.length ? <span className="muted sm" data-mg="lost" title={lost.join(', ')}>이 설치에 없는 조작 {lost.length}개</span> : null}
      {rest.length > 0 && (
        <button
          type="button" className="mg-op mg-more" data-ui-id="ao-op-more" aria-haspopup="menu" aria-expanded={!!menu}
          onMouseDown={stop}
          onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenu(menu ? null : { x: r.left, top: r.top, bottom: r.bottom }); }}
        >{moreLabel}</button>
      )}
      {menu && createPortal(
        <div data-ui-id="ao-op-menu"
          ref={menuEl} className="mg-menu" role="menu" onMouseDown={stop} onClick={stop}
          style={place ? { left: place.left, top: place.top, maxHeight: place.maxHeight, overflowY: place.maxHeight ? 'auto' : undefined } : { left: menu.x, top: menu.bottom + 4, visibility: 'hidden' }}
        >
          {titled(rest, 'mg-menu-item', 'mg-menu-head')}
        </div>,
        host().portalRoot(),
      )}
      {op.error ? <span className="mg-error inline" data-mg="error" role="alert">{op.error}</span> : null}
      {op.layer}
    </span>
  );
}

/** 조작 버튼 하나. 표 머리의 「새 정책」처럼 대상 없이 여는 버튼과 바로 가기에 쓴다. */
export function OpButton({ ont, op, target = null, actor, preset, label, className, onDone, auto = false, ask = false, onAuto }: {
  ont: Ontology;
  op: OpDef | string;
  target?: string | null;
  actor?: string | null;
  preset?: Values;
  label?: string;
  className?: string;
  onDone?: (r: RunResult) => void;
  /** 처음 그릴 때 입력 창을 바로 연다(대화창에서 조치 이름을 입력한 경우). 연 뒤 onAuto 로 알린다 */
  auto?: boolean;
  /** auto 로 열 때 확인 없이 바로 실행되는 조작도 확인 창을 먼저(대화의 「화면에서 보기」로 넘어온 경우: 보기만 눌렀는데 바뀌면 안 된다).
   * 대화창에 조치 이름을 직접 친 경우는 그 자체가 실행 명령이라 묻지 않는다 */
  ask?: boolean;
  onAuto?: () => void;
}) {
  const w = ont.world;
  const def = typeof op === 'string' ? opById(op) : op;
  const who = resolveActor(w, target, actor);
  const runner = useOp(ont, target, who, onDone, preset);
  const ctx = def ? ctxFor(w, def, target, who) : null;
  const why = def && ctx ? whyOff(def, ctx) : null;
  const usable = !!def && !!ctx && applies(def, ctx) && !why;
  useEffect(() => {
    if (auto && usable && def) { onAuto?.(); runner.start(def, ask); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!def || !ctx) return null;
  if (!applies(def, ctx)) return runner.layer ? <>{runner.layer}</> : null;
  return (
    <>
      <button type="button" className={className ?? 'btn small'} data-ui-id="ao-op-one" data-op={def.id} disabled={!!why} title={why ?? (host().actions === 'product' ? OPEN_TITLE : undefined)} onClick={(e) => { e.stopPropagation(); runner.start(def); }}>{label ?? labelOf(def, ctx)}</button>
      {runner.error ? <span className="mg-error inline" data-mg="error" role="alert">{runner.error}</span> : null}
      {runner.layer}
    </>
  );
}

// ── 결재 문서 ──

/** 이 사용자가 이 결재 문서에 할 수 있는 조작: 요청자는 회수, 결재할 차례인 사용자는 승인 · 반려. 사용자를 정하지 않은 화면(운영 관리자)은 셋 다. */
export function decisionsFor(w: World, request: string, person?: string | null): Decision[] {
  if (!person) return ['approve', 'reject', 'cancel'];
  const info = requestInfo(w, request);
  const out: Decision[] = [];
  if (info.approvers.some((p) => p.id === person) || (info.fallbackAdmin && w.get(person)?.props.isSuperuser === true && info.requester?.id !== person)) out.push('approve', 'reject');
  if (info.requester?.id === person) out.push('cancel');
  return out;
}

/** 결재 문서의 승인 · 반려 · 회수 버튼. 진행 중이 아니면 null. 반려는 사유 입력 창, 회수는 확인 창. allow 로 낼 버튼을 좁힌다. */
export function DecideBar({ ont, request, compact, onDone, allow }: { ont: Ontology; request: string; compact?: boolean; onDone?: () => void; allow?: Decision[] }) {
  const mg = useManage();
  const w = ont.world;
  const [ask, setAsk] = useState<'reject' | 'cancel' | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const doc = w.get(request);
  if (!doc || doc.type !== 'ApprovalRequest' || doc.props.status !== 'pending') return null;
  // 제품에 붙인 화면: 승인 · 반려 · 회수는 결재 화면에서 한다(그 화면을 띄운다)
  if (host().actions === 'product') return (
    <span data-ui-id="ao-op-bar" className={`mg-bar ${compact ? 'compact' : ''}`} onClick={stop} onDoubleClick={stop}>
      <button type="button" className={compact ? 'mg-op' : 'btn small mg-op'} data-ui-id="ao-decide" title="결재 화면에서 승인 · 반려 · 회수합니다" onClick={(e) => { e.stopPropagation(); mg.open?.({ focus: request }); }}>결재 화면에서 처리</button>
    </span>
  );
  const done = (d: 'approve' | 'reject' | 'cancel', why?: string) => { mg.decide(w, request, d, why); setAsk(null); setNote(''); onDone?.(); };
  const reject = () => {
    if (!note.trim()) { setError('반려 사유가 입력되지 않아 반려하지 못했습니다. 사유를 입력하십시오.'); return; }
    done('reject', note.trim());
  };
  const cls = compact ? 'mg-op' : 'btn small mg-op';
  const can = (d: Decision) => !allow || allow.includes(d);
  if (allow && !allow.length) return null;
  return (
    <span data-ui-id="ao-op-bar" className={`mg-bar ${compact ? 'compact' : ''}`} onClick={stop} onDoubleClick={stop}>
      {can('approve') ? <button type="button" className={`${cls} mg-approve`} data-decide="approve" onClick={() => done('approve')}>승인</button> : null}
      {can('reject') ? <button type="button" className={`${cls} mg-danger`} data-decide="reject" onClick={() => { setError(null); setAsk('reject'); }}>반려</button> : null}
      {can('cancel') ? <button type="button" className={cls} data-decide="cancel" onClick={() => setAsk('cancel')}>회수</button> : null}
      {ask === 'reject' && (
        <Modal label="반려" onClose={() => setAsk(null)}>
          <div className="mg-dialog-head"><b>반려</b><span className="muted sm mg-ellipsis">{doc.title}</span><button type="button" className="icon-btn" aria-label="닫기" onClick={() => setAsk(null)}>×</button></div>
          <form className="mg-dialog-body" onSubmit={(e) => { e.preventDefault(); reject(); }}>
            <div className="mg-field">
              <div className="mg-field-label">반려 사유<span className="mg-req">필수</span></div>
              <input className="mg-input wide" aria-label="반려 사유" value={note} onChange={(e) => { setNote(e.target.value); setError(null); }} />
            </div>
            {error ? <div className="mg-error" data-mg="error" role="alert">{error}</div> : null}
            <div className="mg-dialog-foot">
              <button type="button" className="btn small" data-mg="cancel" onClick={() => setAsk(null)}>취소</button>
              <button type="submit" className="btn small danger" data-mg="apply">반려</button>
            </div>
          </form>
        </Modal>
      )}
      {ask === 'cancel' && <ConfirmDialog title="회수" tone="danger" confirmLabel="회수" body={`${doc.title}을(를) 회수합니다.`} onConfirm={() => done('cancel')} onCancel={() => setAsk(null)} />}
    </span>
  );
}

const STATUS_TONE: Record<string, string> = { pending: 'chip-warn', approved: 'chip-ok', rejected: 'chip-bad', canceled: 'chip-muted' };

/** 결재함 표. 진행 중 먼저, 대기 일수 큰 순. */
export function Inbox({ ont, selected, onSelect, filter, columns = 'full', empty = '결재 문서가 없습니다.', person }: {
  ont: Ontology; selected: string | null; onSelect: (id: string) => void;
  filter?: (req: Obj) => boolean;
  person?: string | null;   // 사용자별 관리 화면이 고른 사용자(요청자는 회수만, 결재할 차례인 사용자는 승인 · 반려만)
  columns?: 'full' | 'brief';
  empty?: string;
}) {
  const w = ont.world;
  // 순위 값은 정렬 전에 한 번만 뽑는다
  const rows = useMemo(() => w.ofType('ApprovalRequest').filter((r) => !filter || filter(r))
    .map((r) => ({ r, info: requestInfo(w, r.id), live: r.props.status === 'pending' ? 1 : 0, wait: typeof r.props.waitDays === 'number' ? r.props.waitDays : 0 }))
    .sort((a, b) => b.live - a.live || b.wait - a.wait), [w, filter]);
  if (!rows.length) return <div className="muted sm mg-empty">{empty}</div>;
  const full = columns === 'full';
  return (
    <table className={`table mg-inbox ${full ? 'full' : 'brief'}`}>
      <thead>
        <tr>
          <th>문서</th>
          {full ? <><th>대상</th><th>요청자</th></> : null}
          <th className="mg-col-state">상태</th>
          <th className="mg-col-wait">대기 일수</th>
          <th className="mg-col-act">조작</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ r, info, live, wait }) => (
          <tr key={r.id} className={`clickable ${selected === r.id ? 'row-on' : ''}`} data-request={r.id} onClick={() => onSelect(r.id)}>
            <td>
              <div className="mg-ellipsis"><b>{r.title}</b></div>
              <div className="muted sm mg-ellipsis">{info.local ? <span className="chip chip-info">로컬</span> : null} {info.action?.title ?? '결재 대상 행위 확인 안 됨'}</div>
            </td>
            {full ? (
              <>
                <td><div className="mg-ellipsis">{info.target?.title ?? '-'}</div>{info.target ? <div className="muted sm mg-ellipsis">{OT[info.target.type].label}</div> : null}</td>
                <td><div className="mg-ellipsis">{info.requester?.title ?? '-'}</div></td>
              </>
            ) : null}
            <td>
              <span className={`chip ${STATUS_TONE[String(r.props.status)] ?? 'chip-muted'}`}>{fmtValue('ApprovalRequest', 'status', r.props.status)}</span>
              {full && r.props.step ? <div className="muted sm">{String(r.props.step)} 단계</div> : null}
            </td>
            <td className="mg-num">{live ? `${wait.toLocaleString('ko-KR')}일` : '-'}</td>
            <td><DecideBar ont={ont} request={r.id} compact allow={person ? decisionsFor(w, r.id, person) : undefined} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ── 변경 목록 ──

/** 변경 한 줄(라벨 · 대상 · 요약 · 상태 칩 · 제품 대응 · 결재 조작 · 되돌리기). 변경 목록과 상세의 관리 구역이 함께 쓴다. */
export function ChangeRow({ ont, change, onSelect, dense }: { ont: Ontology; change: ChangeSet; onSelect?: (id: string) => void; dense?: boolean }) {
  const mg = useManage();
  const w = ont.world;
  const d = describeChange(change, w);
  const target = change.target ? w.get(change.target) : undefined;
  const made = change.ops.find((p) => p.op === 'addObject' && p.obj.id === change.target);
  const type = target?.type ?? (made?.op === 'addObject' ? made.obj.type : '');
  // 승인 전이라 대상이 아직 없으면 결재 문서를 연다
  const openId = target?.id ?? (change.doc && w.has(change.doc.obj.id) ? change.doc.obj.id : null);
  const action = change.action ? w.action(change.action) : undefined;
  const lineId = change.doc?.links.find((l) => l.type === 'routesTo')?.to;
  const at = fmtAt(change.at);
  return (
    <div className={`mg-change ${dense ? 'dense' : ''}`} data-change={change.id} data-state={change.state}>
      <div className="mg-change-head">
        {at && !dense ? <span className="muted sm mg-at">{at}</span> : null}
        <b>{d.label}</b>
        <span className="mg-chips">
          <StateChip state={change.state} exempt={change.exempt} />
          <ViaChip via={d.via} />
        </span>
      </div>
      <div className="mg-change-what">
        {type && OT[type] ? <span className="muted">{OT[type].label} · </span> : null}
        {d.targetTitle ? (openId && onSelect ? <button type="button" className="link-btn" onClick={() => onSelect(openId)}>{d.targetTitle}</button> : <b>{d.targetTitle}</b>) : null}
        {d.targetTitle ? ' · ' : null}{d.summary}
      </div>
      {action ? (
        <div className="mg-line"><span className="mg-key">결재</span><span className="mg-line-main">{action.title} · {change.doc ? (lineId ? w.get(lineId)?.title ?? lineId : '결재선 미지정') : change.exempt ? '슈퍼유저 결재 면제' : '결재 없이 적용'}{change.note ? ` · 반려 사유 ${change.note}` : ''}</span></div>
      ) : null}
      {/* 제품 보강 필요 · 배포 값 칩은 머리 줄에 이미 있어 여기서는 다시 내지 않는다 */}
      {dense ? null : <ProductRef menu={d.menu} api={d.api} via="admin" />}
      <div className="mg-change-foot">
        {change.doc ? <DecideBar ont={ont} request={change.doc.obj.id} compact /> : null}
        <button type="button" className="btn-text mg-undo" data-mg="undo" onClick={() => mg.undo(change.id)}>되돌리기</button>
      </div>
    </div>
  );
}

type Tab = 'all' | 'applied' | 'pending' | 'closed' | 'stale';

/** 변경 목록 서랍(위쪽 칩을 누르면 열림). 내보내기 · 가져오기 · 전체 초기화 포함. */
export function ChangesPanel({ ont, onSelect, onClose }: { ont: Ontology; onSelect: (id: string) => void; onClose: () => void }) {
  const mg = useManage();
  const [tab, setTab] = useState<Tab>('all');
  const [ask, setAsk] = useState<'clear' | { seq: number; changes: ChangeSet[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Esc 로 닫는다. 확인 창이 떠 있으면 그 창(Modal)이 먼저 받아 전파를 멈추므로 서랍은 닫히지 않는다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const stale = useMemo(() => new Set(staleOf(mg.changes, ont.world).map((c) => c.id)), [mg.changes, ont.world]);
  const groups: Record<Tab, ChangeSet[]> = {
    all: mg.changes,
    applied: mg.changes.filter(isApplied),
    pending: mg.changes.filter((c) => c.state === 'pending'),
    closed: mg.changes.filter((c) => c.state === 'rejected' || c.state === 'canceled'),
    stale: mg.changes.filter((c) => stale.has(c.id)),
  };
  const TABS: [Tab, string][] = [['all', '전체'], ['applied', '적용'], ['pending', '결재 대기'], ['closed', '반려 · 회수'], ['stale', '대상 없음']];
  const n = mg.changes.length;
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const next = await readChangesFile(f);
      setError(null);
      if (n > 0) setAsk(next);
      else mg.load(next);
    } catch { setError('설정 파일 형식이 올바르지 않아 적용하지 못했습니다. 내보낸 설정 파일을 선택하십시오.'); }
  };
  return (
    <div className="mg-changes" role="dialog" aria-label="로컬 변경">
      <div className="mg-changes-head">
        <div>
          <b>로컬 변경 {n}건</b>
          <div className="muted sm">실제 환경에는 반영되지 않습니다.</div>
        </div>
        <button type="button" className="btn-text" onClick={onClose}>닫기</button>
      </div>
      <div className="mg-changes-bar">
        <button type="button" className="btn small" data-mg="export" disabled={!n} onClick={() => downloadChanges(mg.changes, mg.seq)}>내보내기</button>
        <button type="button" className="btn small" data-mg="import" onClick={() => file.current?.click()}>가져오기</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void onFile(f); }} />
        <button type="button" className="btn small mg-danger" data-mg="clear" disabled={!n} onClick={() => setAsk('clear')}>전체 초기화</button>
      </div>
      {error ? <div className="mg-error" data-mg="error" role="alert">{error}</div> : null}
      <div className="mg-tabs" role="tablist">
        {TABS.map(([k, v]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{v} {groups[k].length}</button>)}
      </div>
      <div className="mg-changes-body">
        {groups[tab].length
          ? [...groups[tab]].reverse().map((c) => <ChangeRow key={c.id} ont={ont} change={c} onSelect={onSelect} />)
          : <div className="muted sm mg-empty">{tab === 'all' ? '로컬 변경이 없습니다.' : '해당 항목이 없습니다.'}</div>}
      </div>
      {ask === 'clear' && <ConfirmDialog title="전체 초기화" tone="danger" confirmLabel="전체 초기화" body={`로컬 변경 ${n}건을 모두 삭제합니다.`} onConfirm={() => { mg.clear(); setAsk(null); }} onCancel={() => setAsk(null)} />}
      {ask && ask !== 'clear' && <ConfirmDialog title="가져오기" confirmLabel="교체" body={`지금 로컬 변경 ${n}건을 파일의 변경으로 교체합니다.`} onConfirm={() => { mg.load(ask); setAsk(null); }} onCancel={() => setAsk(null)} />}
    </div>
  );
}

/** 위쪽 칩. 변경이 0건이어도 항상 보인다. */
export function ChangeChip({ count, pending, stale, open, onToggle }: { count: number; pending: number; stale: number; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={`mg-chip ${count ? 'on' : ''} ${open ? 'open' : ''}`} data-mg="chip" aria-expanded={open} title="로컬 변경 목록. 실제 환경에는 반영되지 않습니다" onClick={onToggle}>
      로컬 변경 {count}건{pending ? ` · 결재 대기 ${pending}건` : ''}{stale ? ` · 대상 없음 ${stale}건` : ''}
    </button>
  );
}

/** 조작 이름(대상 · 요청자에 따라 바뀌는 이름 포함). 대화창에서 입력한 말과 조작을 맞출 때 쓴다. */
export function opLabel(w: World, def: OpDef, target: string): string {
  return labelOf(def, ctxFor(w, def, target, resolveActor(w, target, undefined)));
}
