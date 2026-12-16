// 관리 화면 모달: 대화에서 고른 항목 · 제안한 조치가 속한 제품 관리 화면(예: 결재 설정 › 결재 목록 설정)을 그래프가 읽은 목록으로 그래프 위에 띄운다.
// 그 화면의 항목 표에서 대상 줄을 짚어 두고, 제안한 조치면 입력 창까지 바로 연다. 적용 · 결재는 이 안에서 하고 결과는 대화에도 남는다.
// 제품에 붙인 화면(host().actions === 'product')에서는 제품의 실제 관리 화면을 띄울 수 없는 종류 · 화면만 이 창으로 보이고, 조작 단추는 제품 관리 화면을 연다.
// 대화의 답이 오면 그 답(질문 · 항목 · 제안)을 이 창으로 바로 띄운다: 답이 가리킨 줄만 먼저 보이고, 줄마다 조작, 제안은 맨 위에서 적용 · 취소.

import { useEffect, useMemo, useRef, useState } from 'react';
import { OT, fmtValue } from '../model/schema';
import { OPS, opsFor, type RunResult, type Values } from '../model/manage';
import type { Ontology } from '../useOntology';
import type { Menu } from '../model/world';
import { itemGaps } from '../model/lineage';
import { host } from '../host';
import { DecideBar, OpBar, OpButton } from './ManageKit';
import './chat.css';

/** 대화의 답: 질문 · 답 한 줄 · 답이 가리킨 항목. 있으면 화면이 그 항목만 먼저 보인다(「이 화면 전체」로 넓힐 수 있다) */
export interface ScreenResult { q: string; text: string; ids: string[]; hint?: string }
/** 대화가 낸 제안: 화면 안에서 바로 적용 · 취소한다(대화의 [적용] · 「적용해」와 같은 길) */
export interface ScreenProposal { key: string; label: string; target: string; detail: string; apply: () => void; cancel: () => void }
export interface ScreenReq { id: number; menu: string; types: string[]; route?: string; focus?: string | null; op?: string | null; preset?: Values; result?: ScreenResult; proposals?: ScreenProposal[] }
/** 대화 · 메뉴가 화면을 여는 요청(어느 화면인지는 받는 쪽이 정한다) */
export interface ScreenOpen { focus?: string | null; op?: string | null; menu?: string; preset?: Values; result?: ScreenResult; proposals?: ScreenProposal[] }


const COLS = 3;
const ROWS = 60;
const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/** 항목 종류의 관리 화면: 그 종류의 대표 화면, 없으면 그 종류를 다루는 화면, 그것도 없으면 이 화면이 직접 다룬다(메뉴 앞 마디 host().self). */
export function screenFor(ont: Ontology, type: string): { menu: string; types: string[]; route?: string } {
  const m = ont.data.menus.find((x) => x.primary?.includes(type)) ?? ont.data.menus.find((x) => x.types.includes(type));
  return m ? orderTypes(m) : { menu: `${host().self} > ${OT[type]?.label ?? type}`, types: [type] };
}

/** 화면의 탭 순서: 이 화면이 대표인 종류 먼저. */
/** 대화 · 메뉴에서 연 관리 화면 요청(항목 · 메뉴 · 대화 결과)을 띄울 화면으로 바꾼다. 관제와 대시보드가 같이 쓴다. 띄울 화면이 없으면 null */
export function screenReqOf(ont: Ontology, r: ScreenOpen): ScreenReq | null {
  const w = ont.world;
  const o = r.focus ? w.get(r.focus) : undefined;
  const found = r.menu ? ont.data.menus.find((m) => m.menu === r.menu) : undefined;
  // 대화 결과는 그 항목들 중 가장 많은 종류의 관리 화면에 띄운다
  const ids = (r.result?.ids ?? []).filter((id) => w.has(id));
  const top = ids.length ? [...ids.reduce((n, id) => n.set(w.get(id)!.type, (n.get(w.get(id)!.type) ?? 0) + 1), new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1])[0][0] : null;
  // 항목이 자기 관리 화면을 알면(운영 설정의 「화면」) 그 화면에 띄운다: 설정 하나를 그 종류의 대표 화면(다른 설정 화면)으로 열지 않게
  const homes = [...new Set((o ? [o.id] : ids).map((id) => String(w.get(id)?.props.menu ?? '')))];
  const own = homes.length === 1 && homes[0] ? ont.data.menus.find((m) => m.menu === homes[0]) : undefined;
  const ownType = o?.type ?? top;
  // 자기 화면을 적었는데 그 화면이 제품 화면 목록에 없으면(코드에 고정된 동작 등) 그 종류의 이 관제 목록 화면에 띄운다
  const sc = found ? orderTypes(found)
    : own && ownType ? (({ types, ...rest }) => ({ ...rest, types: [ownType, ...types.filter((t) => t !== ownType)] }))(orderTypes(own))
      : homes.length === 1 && homes[0] && ownType ? { menu: `${host().self} > ${OT[ownType]?.label ?? ownType}`, types: [ownType] }
        : o ? screenFor(ont, o.type) : top ? screenFor(ont, top) : null;
  if (!sc) return null;
  return { id: Date.now(), menu: sc.menu, types: sc.types, route: sc.route, focus: o?.id ?? null, op: r.op ?? null, preset: r.preset, result: ids.length ? { ...r.result!, ids } : undefined, proposals: r.proposals?.length ? r.proposals : undefined };
}

export function orderTypes(m: Menu): { menu: string; types: string[]; route?: string } {
  const p = m.primary ?? [];
  const ts = m.types ?? [];
  return { menu: m.menu, route: m.route, types: [...p.filter((t) => ts.includes(t)), ...ts.filter((t) => !p.includes(t))] };
}

export function ManageScreen({ ont, req, onClose, onSelect, onDetail, onDone }: {
  ont: Ontology;
  req: ScreenReq;
  onClose: () => void;
  onSelect: (id: string) => void;
  /** 상세 정보(오른쪽 구역) */
  onDetail: (id: string) => void;
  onDone?: (r: RunResult) => void;
}) {
  const w = ont.world;
  // 이 화면의 줄: 운영 설정은 그 설정을 보이는 화면에서만(여러 화면이 같은 설정 원본을 읽는다, 설정의 메뉴). 운영 인텔리전스의 종류 화면(제품에 없는 메뉴)은 전부
  const product = useMemo(() => ont.data.menus.some((m) => m.menu === req.menu), [ont.data.menus, req.menu]);
  const listOf = useMemo(() => (x: string) => w.ofType(x).filter((o) => o.type !== 'Setting' || !product || String(o.props.menu ?? '') === req.menu), [w, product, req.menu]);
  // 대화 결과: 답이 가리킨 항목의 종류(많은 순). 「대화 결과」로 보는 동안은 그 항목만 줄로 낸다
  const resultTypes = useMemo(() => {
    const n = new Map<string, number>();
    (req.result?.ids ?? []).forEach((id) => { const o = w.get(id); if (o) n.set(o.type, (n.get(o.type) ?? 0) + 1); });
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }, [req.result, w]);
  const [scope, setScope] = useState<'result' | 'all'>(req.result ? 'result' : 'all');
  const tabs = scope === 'result' && resultTypes.length ? resultTypes : req.types;
  const first = () => (req.focus && w.get(req.focus) ? w.get(req.focus)!.type : (req.result ? resultTypes[0] : undefined) ?? req.types[0]);
  const [type, setType] = useState(first);
  const [q, setQ] = useState('');
  // 화면 안에서 적용 · 취소한 제안
  const [gone, setGone] = useState<Set<string>>(new Set());
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { setScope(req.result ? 'result' : 'all'); setType(first()); setQ(''); setGone(new Set()); }, [req.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const inResult = useMemo(() => new Set(req.result?.ids ?? []), [req.result]);
  // Esc 로 닫는다(입력 창이 열려 있으면 그 창이 먼저 닫힌다)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.mg-overlay')) onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const t = OT[type];
  // 열: 이 종류에서 값이 있는 속성 앞 몇 개. 대화 결과로 열었으면 답이 말한 속성(「90일 토큰」 등)을 먼저
  const cols = useMemo(() => {
    const filled = (t?.props ?? []).filter((p) => (type ? listOf(type) : []).some((o) => !empty(o.props[p.key])));
    const said = req.result?.hint ? filled.filter((p) => p.label.length >= 2 && req.result!.hint!.includes(p.label)) : [];
    return [...said, ...filled.filter((p) => !said.includes(p))].slice(0, COLS);
  }, [t, listOf, type, req.result]);
  // 답과 같은 수(에이전트는 그 구성의 통제 공백까지)
  const gapsOf = useMemo(() => new Map((type ? listOf(type) : []).map((o) => [o.id, itemGaps(w, ont.findings, o.id).length])), [w, listOf, type, ont.findings]);
  const rows = useMemo(() => {
    const all = (type ? listOf(type) : []).filter((o) => (scope === 'all' || inResult.has(o.id) || o.id === req.focus) &&(!q.trim() || o.title.toLowerCase().includes(q.trim().toLowerCase())));
    // 대상 줄을 맨 위에, 그다음 답이 가리킨 줄, 통제 공백 많은 순
    // 대화 결과는 답이 말한 순서대로(1위가 맨 위)
    const at = (id: string) => { const i = (req.result?.ids ?? []).indexOf(id); return i < 0 ? Infinity : i; };
    return all.sort((a, b) => Number(b.id === req.focus) - Number(a.id === req.focus) || Number(inResult.has(b.id)) - Number(inResult.has(a.id)) || (at(a.id) === at(b.id) ? 0 : at(a.id) < at(b.id) ? -1 : 1) || (gapsOf.get(b.id) ?? 0) - (gapsOf.get(a.id) ?? 0) || a.title.localeCompare(b.title, 'ko'));
  }, [listOf, type, q, req.focus, gapsOf, scope, inResult]);
  const props = (req.proposals ?? []).filter((p) => !gone.has(p.key) && w.has(p.target));
  const ids = useMemo(() => new Set(rows.map((o) => o.id)), [rows]);
  // 이 화면 항목에 걸린 진행 중 결재 문서
  const docs = useMemo(() => w.ofType('ApprovalRequest').filter((d) => d.props.status === 'pending' && w.out(d.id).some((x) => ids.has(x.id))), [w, ids]);
  useEffect(() => { body.current?.querySelector('.ms-row.on')?.scrollIntoView({ block: 'nearest' }); }, [req.id]);
  const focusObj = req.focus ? w.get(req.focus) : undefined;
  // 화면 단위 조작: 화면 계약의 쓰기 API 중 특정 줄에 묶이지 않는 것(목록에 새로 만들기 등)
  const screenOps = OPS.filter((d) => d.area === 'screen' && d.types.includes('*') && d.menu === req.menu);
  // 이 화면에 조작이 있으면 안내를 단다(이 화면 안의 모의 변경이거나, 제품에 붙인 화면이면 제품 관리 화면을 연다)
  const hosted = host().actions === 'product';
  const hasOps = screenOps.length > 0 || OPS.some((d) => d.menu === req.menu) || [...ids].slice(0, 40).some((id) => opsFor(w, id).length > 0);
  const [path, page] = req.menu.includes('>') ? req.menu.split('>').map((x) => x.trim()) : ['그 밖의 화면', req.menu];
  // 제품에 관리 화면이 없는 종류(인프라 등)는 이 화면이 직접 다룬다
  const own = path === host().self;
  const base = host().productBase;

  return (
    <div className="ms-wrap" data-ui-id="ao-list" role="dialog" aria-label={`관리 화면 ${req.menu}`}>
      <div className="ms">
        <div className="ms-head">
          <div className="ms-title">
            <span className="ms-path">{path}</span>
            <b>{page}</b>
            {own && <span className="ms-route">{hosted ? '제품에 이 종류의 관리 화면이 없어 그래프의 목록을 보입니다' : `제품에 관리 화면이 없어 ${host().self}에서 다룹니다`}</span>}
            {req.route && (hosted
              ? <a className="ms-route" data-ui-id="ao-list-open-tab" href={req.route} target="_blank" rel="noreferrer">{req.route.startsWith('/main') ? '작업실에서 열기' : '새 탭에서 열기'}</a>
              : base
                ? <a className="ms-route" href={`${base}${req.route}`} target="_blank" rel="noreferrer">제품에서 열기</a>
                : <span className="ms-route" title="제품 안 화면 주소(제품 화면 계약)">{req.route}</span>)}
          </div>
          {focusObj && <button data-ui-id="ao-list-detail" type="button" className="btn-text sm" onClick={() => onDetail(focusObj.id)}>상세 정보</button>}
          <button data-ui-id="ao-list-close" type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>×</button>
        </div>
        {req.result && (
          <div className="ms-result">
            <div className="ms-result-q">{req.result.q}</div>
            <div className="ms-result-a">{req.result.text}</div>
            <button data-ui-id="ao-list-scope" type="button" className="btn-text sm ms-scope" onClick={() => {
              const next = scope === 'result' ? 'all' : 'result';
              setScope(next);
              if (next === 'all' && !req.types.includes(type)) setType(req.types[0] ?? type);
              if (next === 'result' && !resultTypes.includes(type)) setType(resultTypes[0] ?? type);
            }}>
              {scope === 'result' ? '이 화면 전체 보기' : `대화 결과 ${req.result.ids.length}개만`}
            </button>
          </div>
        )}
        {props.length > 0 && (
          <div className="ms-props">
            {props.map((p) => (
              <div key={p.key} className="ms-prop">
                <div className="ms-prop-text"><b>{p.label}</b><span className="muted"> · {w.get(p.target)!.title}</span>{p.detail && <div className="ms-prop-vals">{p.detail}</div>}</div>
                <button type="button" data-ui-id={hosted ? 'ao-list-proposal-open' : 'ao-list-proposal-apply'} className="btn primary small ms-prop-apply" onClick={() => { setGone((g) => new Set([...g, p.key])); p.apply(); }}>{hosted ? '관리 화면에서 처리' : '적용'}</button>
                <button type="button" data-ui-id="ao-list-proposal-cancel" className="btn small" onClick={() => { setGone((g) => new Set([...g, p.key])); p.cancel(); }}>취소</button>
              </div>
            ))}
            <div className="ms-prop-hint">{hosted ? '아래 입력 막대에 「응」 · 「취소」라고 말해도 됩니다.' : '아래 입력 막대에 「적용해」 · 「취소」라고 말해도 됩니다.'}</div>
          </div>
        )}
        <div className="ms-bar">
          {tabs.length > 1 && (
            <div className="ms-types" role="tablist">
              {tabs.map((x) => (
                <button data-ui-id="ao-list-tab" key={x} type="button" role="tab" aria-selected={x === type} className={x === type ? 'on' : ''} onClick={() => setType(x)}>{OT[x]?.label ?? x} {scope === 'result' ? listOf(x).filter((o) => inResult.has(o.id)).length : listOf(x).length}</button>
              ))}
            </div>
          )}
          {/* 화면 단추(새로 만들기 · 화면 설정)는 화면 전체를 볼 때만: 대화 결과를 볼 때는 답과 상관없는 단추가 앞에 서지 않게 */}
          {scope === 'all' && screenOps.map((d) => <OpButton key={d.id} ont={ont} op={d.id} target={null} className="mg-op ms-screen-op" onDone={onDone} />)}
          {req.types.length > 0 && <input data-ui-id="ao-list-search" className="ms-search" placeholder="이름으로 찾기" value={q} onChange={(e) => setQ(e.target.value)} aria-label="이 화면에서 이름으로 찾기" />}
        </div>
        {hasOps && <div className="ms-note">{hosted ? '그래프가 읽은 목록입니다. 조작을 누르면 그 일을 하는 제품 관리 화면이 열립니다.' : '이 화면의 조작은 제품에 보내지 않고 이 관제 안에만 모의로 남습니다(로컬 변경 · 되돌리기 가능).'}</div>}
        {docs.length > 0 && (
          <div className="ms-docs">
            <div className="ms-docs-head">결재 대기 {docs.length}</div>
            {docs.slice(0, 3).map((d) => (
              <div key={d.id} className="chat-decide">
                <div className="chat-decide-head"><span className="chat-decide-state wait">{fmtValue('ApprovalRequest', 'status', d.props.status)}</span><span className="chat-name">{d.title}</span></div>
                <DecideBar ont={ont} request={d.id} compact />
              </div>
            ))}
          </div>
        )}
        <div className="ms-body" ref={body}>
          <table className="table ms-table">
            <thead><tr><th>이름</th>{cols.map((p) => <th key={p.key}>{p.label}</th>)}<th className="num">보완 항목</th><th className="ms-act">조작</th></tr></thead>
            <tbody>
              {rows.slice(0, ROWS).map((o) => {
                const on = o.id === req.focus;
                // 제안한 조치의 입력 창을 바로 연다(이 화면 안의 모의 변경일 때만. 제품에 붙인 화면은 조작이 제품 화면을 연다)
                const auto = !hosted && on && req.op && opsFor(w, o.id).some((d) => d.id === req.op) ? req.op : null;
                return (
                  <tr data-ui-id="ao-list-row" key={o.id} className={`ms-row clickable ${on ? 'on' : ''} ${scope === 'all' && inResult.has(o.id) ? 'hit' : ''}`} onClick={() => onSelect(o.id)}>
                    <td className="ms-name" title={o.title}>{o.title}</td>
                    {cols.map((p) => <td key={p.key} className="ms-cell">{empty(o.props[p.key]) ? '-' : fmtValue(o.type, p.key, o.props[p.key], o)}</td>)}
                    <td className={`num ${gapsOf.get(o.id) ? '' : 'muted'}`}>{gapsOf.get(o.id) ?? 0}</td>
                    <td data-ui-id="ao-list-row-ops" className="ms-act" onClick={(e) => e.stopPropagation()}>
                      {auto ? <OpButton key={`${req.id}:${auto}`} ont={ont} op={auto} target={o.id} preset={req.preset} className="mg-op ms-auto" auto ask onDone={onDone} /> : null}
                      <OpBar ont={ont} target={o.id} compact max={0} moreLabel="조작" here={req.menu} onDone={onDone} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length > ROWS && <div className="muted sm ms-more">외 {rows.length - ROWS}개. 이름으로 찾아 좁히세요.</div>}
          {!rows.length && <div className="muted sm ms-more">{req.types.length ? '해당 항목이 없습니다.' : hasOps ? '이 화면의 목록은 읽지 못했습니다(목록 API 가 대상 값을 꼭 받아야 하는 화면). 위의 화면 조작은 쓸 수 있습니다.' : '운영 인텔리전스가 이 화면에서 읽는 항목 · 조작이 없습니다. 제품의 같은 화면에서 봅니다.'}</div>}
        </div>
      </div>
    </div>
  );
}
