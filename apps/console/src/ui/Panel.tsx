// 항목 상세 패널: 토큰 현황(에이전트 · 사용자 · 모델) → 속성(스키마 순서) → 구성(이 항목이 쓰는 것) → 사용량 · 한도(타입별: 실행 · 사용량, 토큰 한도 판정 등) → 관리(조작 · 결재 대상 행위 · 로컬 변경) → 적용 통제 → 통제 공백(심각한 것 먼저, 나머지는 펼침) → 판정 · 결재 → 연결.

import { LT, OT, ancestors, fmtMB, fmtTokens, fmtValue, usagePct, usageState, type UsageState } from '../model/schema';
import type { Obj, World } from '../model/world';
import type { PropDef } from '../model/schema';
import { useManage } from '../custom';
import {
  actionOf, deskHash, gateOf, initialValues, isApplied, opsFor, ownerOf, presetFor, productOnlyFor, requestInfo, shortcutsFor, touched,
  type ChangeSet, type OpCtx,
} from '../model/manage';
import { KIND_LABEL, SEVERITY_LABEL, basisNoteOf, partialNoteOf, type Finding } from '../model/rules';
import { host, type SelectProps } from '../host';
import type { Ontology } from '../useOntology';
import { Fragment, createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { RESULT_LABEL, judge, judgeDeploy, runners } from '../model/toolJudge';
import { TOKEN_RESULT_LABEL, judgeToken, membersOf, personQuota, usedTokens, type TokenResult, type TokenRoute } from '../model/tokenJudge';
import { agentKind, itemGaps, kindInstances, modelOf, resourcesOf } from '../model/lineage';
import { ChangeRow, DecideBar, OpBar, OpButton, ProductRef, StateChip, decisionsFor } from './ManageKit';
import { ResizeHandle, useWidth } from './resize';

interface Props {
  ont: Ontology;
  id: string;
  onSelect: (id: string) => void;
  onClose: () => void;
  onRecenter?: (id: string) => void;
  /** 요청자. 사용자별 관리 화면이 고른 사용자를 넘긴다(다른 화면은 넘기지 않아 대상의 소유자가 요청자다). */
  actor?: string | null;
  /** 놓인 구역의 너비를 그대로 쓴다(관제 화면의 오른쪽 구역). 아니면 왼쪽 가장자리를 끌어 너비를 바꾼다 */
  fill?: boolean;
}

const GAP_PREVIEW = 3;
const CHANGE_PREVIEW = 3;
const PART_LIMIT = 8;
const GENY_LIMIT = 12;
const ROW_LIMIT = 10;
const PROP_PREVIEW = 5;

// 접는 구역: 제목만 보이다가 누르면 펼친다. 펼치고 접은 것은 다른 항목을 열어도 그대로 둔다
const foldState = new Map<string, boolean>();
const FoldCtx = createContext<{ isOpen: (k: string, def: boolean) => boolean; toggle: (k: string, def: boolean) => void }>({ isOpen: (_k, def) => def, toggle: () => undefined });
function Sec({ k, title, open: def = false, children }: { k: string; title: ReactNode; open?: boolean; children: ReactNode }) {
  const { isOpen, toggle } = useContext(FoldCtx);
  const open = isOpen(k, def);
  return (
    <section data-section={k} className={`fold ${open ? 'open' : ''}`}>
      <h4><button data-ui-id="ao-panel-fold" type="button" className="fold-head" aria-expanded={open} onClick={() => toggle(k, def)}>{title}<span className="fold-mark" aria-hidden>{open ? '▾' : '▸'}</span></button></h4>
      {open ? children : null}
    </section>
  );
}
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
// 통제 공백을 설치 전체 기준으로 세는 타입(그 통제 하나가 여러 Geny 에 닿는다)
// 통제(스키마 분류 「통제」)와 자원 분류(자원 종류)는 한 Geny 가 아니라 설치 전체에 걸린다: 그 공백은 전체 Geny 의 것
const wideGaps = (type: string) => OT[type]?.group === 'control' || ancestors(type).some((a) => a.id === 'ResourceCatalog');

/** 이 변경 묶음이 그 Object 를 건드리는가: 대상이거나, 바꾼 속성 · Link · 추가 · 삭제의 한쪽이거나, 그 묶음의 결재 문서가 달린 곳인 경우. */
function touches(c: ChangeSet, id: string): boolean {
  if (c.target === id || c.doc?.links.some((l) => l.type === 'recordedAs' && l.from === id)) return true;
  return c.ops.some((p) => (p.op === 'set' ? p.obj === id : p.op === 'addObject' ? p.obj.id === id : p.op === 'removeObject' ? p.id === id : p.link.from === id || p.link.to === id));
}

export interface ApprovalStep { order: number; who: Obj | null; members: Obj[] }

/**
 * 결재선의 차례별 결재자(체계 수립의 결재 담당자 확인도 쓴다). 결재자는 사용자 또는 역할이고, 역할이면 그 역할의 사용자를 members 로 낸다.
 * 결재자를 비운 차례는 요청 시 요청자가 결재자를 지정하는 차례라 Link 가 없다(who = null). 전체 차례 수는 차례 글(「A → B」)의 칸 수로 센다.
 */
export function approvalSteps(w: World, line: Obj): ApprovalStep[] {
  const links = w.outLinks(line.id, 'approver');
  const order = String(line.props.order ?? '');
  const total = Math.max(order ? order.split(' → ').length : 0, ...links.map((l, i) => l.order ?? i + 1));
  return Array.from({ length: total }, (_, i) => {
    const l = links.find((x, j) => (x.order ?? j + 1) === i + 1);
    const who = l ? w.get(l.to) ?? null : null;
    return { order: i + 1, who, members: who?.type === 'Role' ? w.in(who.id, 'hasRole') : [] };
  });
}

export function Panel({ ont, id, onSelect, onClose, onRecenter, actor, fill = false }: Props) {
  const size = useWidth('ops-intel-panel-w', 380, 320, () => Math.max(340, window.innerWidth * 0.6));
  // 통제 공백은 심각한 것 몇 건만 먼저 보이고 나머지는 펼친다. 다른 항목을 열면 다시 접는다
  const [allGaps, setAllGaps] = useState(false);
  const [allProps, setAllProps] = useState(false);
  const [openGap, setOpenGap] = useState<string | null>(null);
  const [, setFoldTick] = useState(0);
  const fold = useMemo(() => ({
    isOpen: (k: string, def: boolean) => foldState.get(k) ?? def,
    toggle: (k: string, def: boolean) => { foldState.set(k, !(foldState.get(k) ?? def)); setFoldTick((n) => n + 1); },
  }), []);
  // 다른 항목을 열면 맨 위(토큰 현황 · 속성)부터 보이게 스크롤을 되돌린다
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { setAllGaps(false); setAllProps(false); setOpenGap(null); body.current?.scrollTo(0, 0); }, [id]);
  const mg = useManage();
  // 바뀐 값 강조 · 결재 대기 · 「원래 값」을 낼 속성('<obj>|<prop>'). 변경 목록이 바뀔 때만 다시 센다
  const marks = useMemo(() => {
    const pending = new Set<string>();
    const resettable = new Set<string>();
    mg.changes.forEach((c) => {
      if (c.state === 'pending') c.ops.forEach((p) => { if (p.op === 'set') pending.add(`${p.obj}|${p.prop}`); });
      const first = c.ops[0];
      if (c.opId === 'prop.edit' && first?.op === 'set' && (isApplied(c) || c.state === 'pending')) resettable.add(`${first.obj}|${first.prop}`);
    });
    return { ...touched(mg.changes), pending, resettable };
  }, [mg.changes]);
  const { world: w, findings, data } = ont;
  const o = w.get(id);
  if (!o) return null;
  const t = OT[o.type];
  // 제품에 붙으면 값은 읽기만 한다. 바꾸는 일은 [관리 화면에서 열기] · 조작 단추가 띄우는 제품 관리 화면이 한다
  const hosted = host().actions === 'product';
  // 직접 수정 대상: 통제, 도구 · 자원, 데이터 · 모델 그룹과 역할(관리자가 정하는 값). 사용자 · 에이전트 · 로그는 동기화 데이터라 수정하지 않는다
  const editable = !hosted && (t.group === 'control' || t.group === 'means' || t.group === 'asset' || o.type === 'Role');
  const changes = mg.changes.filter((c) => touches(c, id));
  const local = marks.objects.has(id) || changes.some(isApplied);
  // 사용자별 관리 화면에서 그 사용자 자신을 보는 중이면 다시 그 화면으로 가는 버튼을 내지 않는다
  const toDesk = !hosted && o.type === 'Person' && actor !== id;
  const SEV = { high: 0, mid: 1, low: 2 } as const;
  const mine: Finding[] = itemGaps(w, findings, id).slice().sort((a, b) => SEV[a.severity] - SEV[b.severity]);
  const gapHead = o.type === 'Agent' ? '보완 항목(구성 포함)' : o.type === 'Person' ? '관련 보완 항목' : wideGaps(o.type) ? '보완 항목(전체 에이전트)' : '보완 항목';
  const outs = w.outLinks(id);
  const ins = w.inLinks(id);
  const groups = new Map<string, { dir: 'out' | 'in'; ids: string[] }>();
  outs.forEach((l) => {
    const k = `out:${l.type}`;
    if (!groups.has(k)) groups.set(k, { dir: 'out', ids: [] });
    groups.get(k)!.ids.push(l.to);
  });
  ins.forEach((l) => {
    const k = `in:${l.type}`;
    if (!groups.has(k)) groups.set(k, { dir: 'in', ids: [] });
    groups.get(k)!.ids.push(l.from);
  });
  const steps = data.steps[id];

  // 에이전트 · 자산을 다스리는 통제: 결재 대상 행위 → 결재선 → 양식 → 평가지
  // 구성: 소유자와, 이 항목에서 나가는 연결 중 사용자 · 조직, 에이전트, 도구 · 자원, 데이터 · 모델 그룹(타입별)
  const partMap = new Map<string, Obj[]>();
  const owner = w.in(id, 'owns');
  if (owner.length) partMap.set('소유자', owner);
  w.out(id).forEach((x) => {
    const g = OT[x.type].group;
    if (g === 'control' || g === 'evidence') return;
    const k = OT[x.type].label;
    if (!partMap.has(k)) partMap.set(k, []);
    if (!partMap.get(k)!.some((y) => y.id === x.id)) partMap.get(k)!.push(x);
  });
  const parts = [...partMap.entries()];
  const gates = w.out(id, 'gatedBy');
  const policies = w.in(id, 'appliesTo');
  const lineSteps = o.type === 'ApprovalLine' ? approvalSteps(w, o) : [];
  // 처음에는 값이 있는 속성 앞 몇 줄과, 바꿨거나 결재 대기인 속성만 보인다
  const firstProps = t.props.filter((p) => !isEmpty(o.props[p.key])).slice(0, PROP_PREVIEW);
  const marked = (key: string): boolean => marks.props.has(`${o.id}|${key}`) || marks.pending.has(`${o.id}|${key}`);
  const shownProps = allProps ? t.props : t.props.filter((p) => firstProps.includes(p) || marked(p.key));

  return (
    <aside className={`panel ${fill ? 'fill' : ''}`} style={fill ? undefined : { width: size.width }}>
      {fill ? null : <ResizeHandle size={size} label="상세 너비" />}
      <div className="panel-head">
        <div className="panel-title">
          <div className="panel-type">{[...ancestors(o.type)].reverse().slice(1).filter((a) => a.label !== t.label).map((a) => a.label + ' › ').join('')}{t.label}{o.type === 'Agent' ? ` · ${agentKind(o)}` : ''} <span className="mono">{t.apiName}</span></div>
          <div className="panel-name">{o.title}{local ? <> <span className="chip chip-info">로컬 변경</span></> : null}</div>
        </div>
        <button type="button" data-ui-id="ao-panel-close" className="icon-btn" onClick={onClose} aria-label="닫기">×</button>
      </div>

      <FoldCtx.Provider value={fold}>
      <div className="panel-body" ref={body}>
        {(hosted || onRecenter || toDesk) && (
          <div className="panel-actions">
            {hosted ? <button type="button" data-ui-id="ao-panel-screen" className="btn small" title="이 항목을 다루는 제품 관리 화면을 그래프 위에 엽니다" onClick={() => mg.open?.({ focus: o.id })}>관리 화면에서 열기</button> : null}
            {onRecenter ? <button type="button" data-ui-id="ao-panel-recenter" className="btn small" onClick={() => onRecenter(id)}>{o.type === 'Person' ? '에이전트 관계도 보기' : '중심 이동'}</button> : null}
            {toDesk ? <> <button className="btn small" onClick={() => { window.location.hash = deskHash(id); }}>사용자별 관리</button></> : null}
          </div>
        )}
        {o.type === 'Agent' || o.type === 'Person' || o.type === 'LlmModel' ? <TokenSummary w={w} o={o} /> : null}
        <section data-section="props">
          <h4>속성</h4>
          <dl className="kv">
            {shownProps.map((p) => {
              const k = `${o.id}|${p.key}`;
              const input = editable && !p.readonly && EDIT_TYPES.includes(p.type) && !FIXED_PROPS.includes(p.key);
              const unit = input ? unitOf(p) : '';
              return (
                <div key={p.key} className={`kv-row ${marks.props.has(k) ? 'edited' : ''}`}>
                  <dt>{p.label}</dt>
                  <dd>
                    {input
                      ? <PropInput def={p} value={o.props[p.key]} onChange={(v) => { const r = mg.setProp(w, o.id, p.key, v); return r.ok && r.change.state !== 'pending'; }} />
                      : fmtValue(o.type, p.key, o.props[p.key], o)}
                    {unit ? <span className="unit">{unit}</span> : null}
                    {marks.pending.has(k) ? <> <StateChip state="pending" /></> : null}
                    {marks.resettable.has(k) ? <button className="btn-text" onClick={() => mg.resetProp(o.id, p.key)}>원래 값</button> : null}
                  </dd>
                </div>
              );
            })}
            {allProps ? <div className="kv-row"><dt>식별자</dt><dd className="mono">{o.id}</dd></div> : null}
            {allProps ? <div className="kv-row"><dt>원천</dt><dd className="mono">{t.source}</dd></div> : null}
          </dl>
          <button data-ui-id="ao-panel-props-all" type="button" className="btn-text sm" onClick={() => setAllProps(!allProps)}>{allProps ? '접기' : `속성 전체 ${t.props.length + 2}`}</button>
        </section>

        {parts.length > 0 && (
          <Sec k="parts" title={`구성 ${parts.reduce((n, [, xs]) => n + xs.length, 0)}`}>
            {parts.map(([label, xs]) => (
              <div key={label} className="rel-group">
                <div className="rel-name">{label} {xs.length}</div>
                <div className="rel-items">
                  {xs.slice(0, PART_LIMIT).map((x) => (
                    <button data-ui-id="ao-panel-rel" key={x.id} className="rel-item" onClick={() => onSelect(x.id)}>{x.title}</button>
                  ))}
                  {xs.length > PART_LIMIT ? <span className="muted sm">외 {xs.length - PART_LIMIT}개</span> : null}
                </div>
              </div>
            ))}
          </Sec>
        )}

        {o.type === 'Agent' && <UsageBox w={w} agent={o} onSelect={onSelect} />}
        {o.type === 'Person' && <PersonUsage w={w} person={o} onSelect={onSelect} />}
        {o.type === 'Agent' && <TokenBox key={`token:${id}`} w={w} agentId={id} onSelect={onSelect} />}
        {o.type === 'LlmModel' && <ModelBox key={`model:${id}`} w={w} modelId={id} onSelect={onSelect} />}
        {o.type === 'TokenQuotaPolicy' && <MembersBox w={w} policy={o} onSelect={onSelect} />}
        {o.type === 'Person' && <PersonTokenBox w={w} personId={id} onSelect={onSelect} />}
        {o.type === 'ResourceKind' && <InstancesBox ont={ont} kind={o} onSelect={onSelect} />}
        {o.type === 'TokenDepth' && (
          <Sec k="depth-policies" open title={`정책 ${w.in(id, 'atDepth').length}`}>
            <PolicyList policies={w.in(id, 'atDepth')} onSelect={onSelect} />
          </Sec>
        )}

        <ManageBox key={`manage:${id}`} ont={ont} o={o} actor={actor} changes={changes} onSelect={onSelect} onClose={onClose} />

        {(gates.length > 0 || policies.length > 0) && (
          <Sec k="controls" title={`적용 통제 ${gates.length + policies.length}`}>
            {gates.map((a) => {
              const line = w.out(a.id, 'routesTo')[0];
              const form = line ? w.out(line.id, 'usesForm')[0] : undefined;
              const ev = form ? w.out(form.id, 'evaluates')[0] : undefined;
              const status = a.props.exists === false ? '결재 행위 없음' : a.props.required ? '결재 필수' : '결재 안 함';
              return (
                <div key={a.id} className="chain">
                  <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(a.id)}>{a.title}</button>
                  <span className={a.props.exists === false ? 'chip chip-bad' : a.props.required ? 'muted sm' : 'chip chip-warn'}>{status}</span>
                  {a.props.required && (
                    <div className="chain-path">
                      {line ? <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(line.id)}>{line.title}</button> : <span className="muted">결재선 요청자 선택</span>}
                      {form && <> → <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(form.id)}>{form.title}</button></>}
                      {ev && <> → <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(ev.id)}>{ev.title}</button></>}
                    </div>
                  )}
                </div>
              );
            })}
            {policies.length > 0 && (
              <div className="chain">
                <span className="muted">통제 정책</span>{' '}
                {policies.map((p) => (
                  <button data-ui-id="ao-panel-link" key={p.id} className="link-btn" onClick={() => onSelect(p.id)}>{p.title}</button>
                ))}
              </div>
            )}
          </Sec>
        )}

        {mine.length > 0 && (
          <section>
            <h4>{gapHead} {mine.length}</h4>
            {(allGaps ? mine : mine.slice(0, GAP_PREVIEW)).map((f) => {
              // 기준이 운영 설정이면 설정 키를 보조 줄에 고정폭으로 함께 적는다(조치 문장은 설정 이름과 값 이름으로 적는다)
              const anchor = f.anchor ? w.get(f.anchor) : undefined;
              const key = anchor?.type === 'Setting' && typeof anchor.props.key === 'string' ? anchor.props.key : '';
              // 이 공백이 기댄 제품 사실 가운데 근거 줄이 바뀌었거나 이 서버 판을 확인하지 못한 것: 판정은 하되 그 근거를 함께 적는다
              const basis = basisNoteOf(w, f);
              const recheck = (g: typeof f) => [...new Set([g.anchor, ...g.affected])].map((id) => (id ? w.get(id) : undefined)).filter((o) => Array.isArray(o?.props.staleRefs) && (o!.props.staleRefs as unknown[]).length).map((o) => o!.title);
              return (
                <div key={f.id} className={`finding sev-${f.severity} ${openGap === f.id ? 'open' : ''}`}>
                  <button data-ui-id="ao-panel-gap" type="button" className="finding-row" aria-expanded={openGap === f.id} onClick={() => setOpenGap(openGap === f.id ? null : f.id)}>
                    <span className={`finding-sev ${f.severity === 'high' ? 'bad-text' : 'muted'}`}>{SEVERITY_LABEL[f.severity]}</span>
                    <span className="finding-title">{f.title}</span>
                  </button>
                  {openGap === f.id ? (
                    <>
                      <div className="finding-fix"><span className="muted sm">{KIND_LABEL[f.kind]} · </span>{f.fix}</div>
                      <div className="finding-where">{f.where}{key ? <span className="mono"> · {key}</span> : null}</div>
                      {basis ? <div className="muted sm">{basis}: {recheck(f).join(', ')}</div> : null}
                      {partialNoteOf(f) ? <div className="muted sm">{partialNoteOf(f)}: 읽은 항목만으로 판정</div> : null}
                    </>
                  ) : null}
                </div>
              );
            })}
            {mine.length > GAP_PREVIEW && <button data-ui-id="ao-panel-gaps-all" className="btn-text" onClick={() => setAllGaps(!allGaps)}>{allGaps ? '접기' : `나머지 ${mine.length - GAP_PREVIEW}건 보기`}</button>}
          </section>
        )}

        {o.type === 'Agent' && <JudgeBox key={`judge:${id}`} ont={ont} agentId={id} onSelect={onSelect} />}

        {o.type === 'ApprovalLine' && (
          <Sec k="line-steps" open title="결재 순서">
            {lineSteps.length ? (
              <ol className="steps">
                {lineSteps.map((s) => (
                  <li key={s.order}>
                    {s.who ? <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(s.who!.id)}>{s.who.title}</button> : <span className="muted">요청자 지정</span>}
                    {s.who?.type === 'Role' ? (s.members.length ? <span className="muted"> · 담당 {s.members.map((p) => p.title).join(', ')}</span> : <span className="bad-text"> · 담당자 없음</span>) : null}
                  </li>
                ))}
              </ol>
            ) : <div className="muted sm">해당 항목이 없습니다.</div>}
          </Sec>
        )}

        {steps && (
          <Sec k="req-steps" open title="결재 진행">
            <ol className="timeline">
              {steps.map((s, i) => (
                <li key={i} className={`tl-${s.state}`}>
                  <span className="tl-dot" />
                  <span className="tl-step">{s.step}</span>
                  <span className="tl-who">{s.who}</span>
                  <span className="tl-at">{s.state === 'done' ? s.at : s.state === 'now' ? '대기 중' : '예정'}</span>
                </li>
              ))}
            </ol>
          </Sec>
        )}

        <Sec k="links" title={`연결 ${outs.length + ins.length}`}>
          {[...groups.entries()].map(([k, g]) => {
            const lt = LT[k.split(':')[1]];
            return (
              <div key={k} className="rel-group">
                <div className="rel-name">{g.dir === 'out' ? `${lt?.label ?? k} →` : `← ${lt?.label ?? k}`}</div>
                <div className="rel-items">
                  {g.ids.map((x) => {
                    const ob = w.get(x);
                    if (!ob) return null;
                    return <button data-ui-id="ao-panel-rel" key={x} className="rel-item" onClick={() => onSelect(x)}>{ob.title}</button>;
                  })}
                </div>
              </div>
            );
          })}
        </Sec>

      </div>
      </FoldCtx.Provider>
    </aside>
  );
}

/** 관리: 이 항목에 할 수 있는 조작 버튼, 그 조작에 걸리는 결재 대상 행위, 이 항목의 로컬 변경.
 *  결재 문서는 승인 · 반려 · 회수와 결재 내용을, 자원 종류는 제품 화면에서만 하는 조작을 보인다. 보일 것이 없으면 구역을 내지 않는다. */
function ManageBox({ ont, o, actor, changes, onSelect, onClose }: { ont: Ontology; o: Obj; actor?: string | null; changes: ChangeSet[]; onSelect: (id: string) => void; onClose: () => void }) {
  const [all, setAll] = useState(false);
  const w = ont.world;
  const info = o.type === 'ApprovalRequest' ? requestInfo(w, o.id) : null;
  // 요청자를 넘겨받지 않았으면 대상의 소유자가 요청자다(조작 버튼과 결재 판정이 같은 기준을 쓴다)
  const who = actor === undefined ? ownerOf(w, o.id) : actor;
  const maker = actor ?? null;
  const defs = info ? [] : opsFor(w, o.id, who);
  const shortcuts = shortcutsFor(o.type);
  // 걸리는 결재 대상 행위(중복 제거): 조작 버튼, 바로 가기 순. 결재 대상을 정하지 못한 조작은 후보와 함께 「확인 안 됨」으로
  const gates = new Map<string, string | null>();
  const ctx: OpCtx = { w, target: o, actor: who };
  defs.forEach((d) => { const k = actionOf(d, initialValues(d, ctx), ctx); if (k && !gates.has(k)) gates.set(k, who); });
  shortcuts.forEach((d) => {
    const c: OpCtx = { w, target: null, actor: maker };
    const k = actionOf(d, initialValues(d, c, presetFor(d, o)), c);
    if (k && !gates.has(k)) gates.set(k, maker);
  });
  const productOnly = productOnlyFor(o);
  if (!info && !defs.length && !shortcuts.length && !gates.size && !changes.length && !productOnly.length) return null;
  const recent = [...changes].reverse();
  const link = (x: Obj | undefined, none: string) => (x ? <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(x.id)}>{x.title}</button> : none);
  return (
    <section>
      <h4>관리</h4>
      {info ? (
        <>
          <div className="chain"><DecideBar ont={ont} request={o.id} allow={actor ? decisionsFor(w, o.id, actor) : undefined} /></div>
          <dl className="kv">
            <div className="kv-row"><dt>결재 대상 행위</dt><dd>{link(info.action, '확인 안 됨')}</dd></div>
            <div className="kv-row"><dt>대상</dt><dd>{link(info.target, '-')}</dd></div>
            <div className="kv-row"><dt>요청자</dt><dd>{link(info.requester, '-')}</dd></div>
            <div className="kv-row">
              <dt>결재 순서</dt>
              <dd>
                {info.steps.length
                  ? info.steps.map((s, i) => <Fragment key={`${s.order}:${s.who.id}`}>{i ? ' → ' : ''}{s.order === info.current ? <b>{s.order}차 {s.who.title}</b> : <span className="muted">{s.order}차 {s.who.title}</span>}</Fragment>)
                  : info.line ? '결재자 없음' : '결재선 미지정'}
              </dd>
            </div>
            {o.props.status === 'pending' ? <div className="kv-row"><dt>대기 일수</dt><dd>{Number(o.props.waitDays ?? 0).toLocaleString('ko-KR')}일</dd></div> : null}
            {o.props.summary ? <div className="kv-row"><dt>변경 내용</dt><dd>{String(o.props.summary)}</dd></div> : null}
          </dl>
        </>
      ) : (defs.length > 0 || shortcuts.length > 0) && (
        <div className="chain">
          <OpBar ont={ont} target={o.id} ops={defs} actor={who} onDone={(r) => { if (r.ok && isApplied(r.change) && r.change.ops.some((p) => p.op === 'removeObject' && p.id === o.id)) onClose(); }} />
          {shortcuts.map((d) => <OpButton key={d.id} ont={ont} op={d} actor={maker} preset={presetFor(d, o)} />)}
        </div>
      )}
      {[...gates].map(([key, by]) => {
        const a = w.action(key);
        const g = gateOf(w, key, by);
        if (g.kind === 'unknown') return (
          <div key={key} className="chain">
            <span className="muted">결재 대상 행위 ·</span>
            <span className="chip chip-warn">결재 대상 확인 안 됨</span>
            {g.candidates.length ? <span className="muted sm">후보 {g.candidates.map((k) => w.action(k)?.title ?? k).join(' · ')}</span> : null}
          </div>
        );
        return (
          <div key={key} className="chain">
            <span className="muted">결재 대상 행위 ·</span>
            {a ? <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(a.id)}>{a.title}</button> : <span className="mono">{key}</span>}
            <span className={g.kind === 'missing' ? 'chip chip-bad' : g.kind === 'off' ? 'chip chip-warn' : 'muted sm'}>{g.kind === 'missing' ? '결재 행위 없음' : g.kind === 'off' ? '결재 필수 꺼짐' : '결재 필수'}</span>
            {g.kind === 'exempt' ? <span className="muted sm">· 슈퍼유저 면제</span> : null}
          </div>
        );
      })}
      {productOnly.length > 0 && (
        <div className="rel-group">
          <div className="rel-name">제품 화면 전용 조작 {productOnly.length}</div>
          {productOnly.map((p) => (
            <div key={p.label} className="chain">
              <b>{p.label}</b>
              <div className="chain-path"><ProductRef menu={p.menu} api={p.api} via="admin" /></div>
            </div>
          ))}
        </div>
      )}
      {changes.length > 0 && (
        <div className="rel-group">
          <div className="rel-name">로컬 변경 {changes.length}건</div>
          {(all ? recent : recent.slice(0, CHANGE_PREVIEW)).map((c) => <ChangeRow key={c.id} ont={ont} change={c} onSelect={onSelect} dense />)}
          {changes.length > CHANGE_PREVIEW ? <button className="btn-text" onClick={() => setAll(!all)}>{all ? '접기' : `나머지 ${changes.length - CHANGE_PREVIEW}건 보기`}</button> : null}
        </div>
      )}
    </section>
  );
}

const USAGE_LABEL: Record<UsageState, string> = { over: '초과', near: '임박', ok: '정상', unlimited: '제한 없음', unknown: '확인 안 됨' };
// 색은 문제가 있는 상태에만 쓴다(정상 · 확인 안 됨은 글자만)
const USAGE_CHIP: Record<UsageState, string> = { over: 'chip chip-bad', near: 'chip chip-warn', ok: 'muted', unlimited: 'chip chip-warn', unknown: 'muted' };
// 상태가 나쁜 순
const USAGE_RANK: Record<UsageState, number> = { over: 0, near: 1, unlimited: 2, unknown: 3, ok: 4 };
const TONE_RANK: Record<string, number> = { bad: 0, warn: 1 };

function ModelChips({ model }: { model: Obj }) {
  const { network, catalog } = model.props;
  return (
    <>
      {network ? <span className={network === 'external' ? 'chip chip-warn' : 'muted sm'}>{fmtValue('LlmModel', 'network', network)}</span> : null}
      {catalog && catalog !== 'enabled' ? <span className={catalog === 'unknown' ? 'muted sm' : 'chip chip-warn'}>{fmtValue('LlmModel', 'catalog', catalog)}</span> : null}
    </>
  );
}

/** Geny 의 실행 · 사용량: 실행 횟수, 사용 모델, 자원(샌드박스 · 작업 공간 · 보관본 · 기억)의 사용량과 한도. 데이터가 있는 줄만 보인다. */
function UsageBox({ w, agent, onSelect }: { w: World; agent: Obj; onSelect: (id: string) => void }) {
  const model = modelOf(w, agent.id);
  const resources = resourcesOf(w, agent.id);
  const runs = agent.props.runs90d;
  const count = (key: string) => (typeof agent.props[key] === 'number' ? (agent.props[key] as number) : null);
  const who = w.in(agent.id, 'ran');
  // 모델 호출이 도착하는 주소와 그 주소가 놓인 곳(모델 → 서빙 주소 → 실행 위치)
  const serving = model ? w.out(model.id, 'servedBy') : [];
  if (typeof runs !== 'number' && !model && !resources.length) return null;
  return (
    <Sec k="usage" title="실행 · 사용량">
      <dl className="kv">
        {typeof runs === 'number' && <div className="kv-row"><dt>90일 실행</dt><dd>{runs.toLocaleString('ko-KR')}회{count('avgRunSec') !== null ? ` · 평균 ${count('avgRunSec')!.toLocaleString('ko-KR')}초` : ''}</dd></div>}
        {count('failures90d') !== null && <div className="kv-row"><dt>90일 실패</dt><dd className="tone-warn">{count('failures90d')!.toLocaleString('ko-KR')}건</dd></div>}
        {who.length > 0 && (
          <div className="kv-row">
            <dt>실행 사용자</dt>
            <dd className="chips">{who.slice(0, 4).map((p) => <button data-ui-id="ao-panel-link" key={p.id} className="link-btn" onClick={() => onSelect(p.id)}>{p.title}</button>)}{who.length > 4 ? <span className="muted sm">외 {who.length - 4}명</span> : null}</dd>
          </div>
        )}
        {model && (
          <div className="kv-row">
            <dt>사용 모델</dt>
            <dd className="chips"><button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(model.id)}>{model.props.modelId || model.title}</button><ModelChips model={model} /></dd>
          </div>
        )}
        {serving.map((sv) => {
          const host = w.out(sv.id, 'hostedBy')[0];
          const outside = sv.props.location === 'third-party' || sv.props.location === 'company-public';
          return (
            <div key={sv.id} className="kv-row">
              <dt>서빙 주소</dt>
              <dd className="chips">
                <button className="link-btn" onClick={() => onSelect(sv.id)}>{sv.title}</button>
                <span className={outside ? 'chip chip-warn' : 'muted sm'}>{fmtValue('ModelServing', 'location', sv.props.location)}</span>
                {host ? <button className="link-btn" onClick={() => onSelect(host.id)}>{host.title}</button> : null}
              </dd>
            </div>
          );
        })}
      </dl>
      {resources.length > 0 && (
        <table className="mini">
          <thead><tr><th style={{ width: '27%' }}>자원</th><th className="num">사용량</th><th className="num">한도</th><th style={{ width: '27%' }}>상태</th></tr></thead>
          <tbody>
            {resources.map((r) => {
              const limited = r.type === 'AgentSandbox' || r.type === 'Workspace';
              const state = limited ? usageState(r) : null;
              const pct = limited ? usagePct(r) : null;
              const held = typeof r.props.heldFiles === 'number' ? r.props.heldFiles : 0;
              return (
                <tr data-ui-id="ao-panel-row" key={r.id} className="clickable" onClick={() => onSelect(r.id)}>
                  <td><button data-ui-id="ao-panel-link" className="link-btn">{OT[r.type].label}</button>{held > 0 ? <div className="muted sm">보류 {held.toLocaleString('ko-KR')}개</div> : null}</td>
                  <td className="num">{fmtMB(limited ? r.props.usedMB : r.props.sizeMB)}</td>
                  <td className="num">{limited ? fmtValue(r.type, 'quotaMB', r.props.quotaMB) : '-'}</td>
                  <td>{state ? <span className={USAGE_CHIP[state]}>{USAGE_LABEL[state]}{pct !== null ? ` ${pct}%` : ''}</span> : r.props.readOnly ? <span className="muted">읽기 전용</span> : '-'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Sec>
  );
}

/** 사용자의 실행 · 사용량(90일): 실행 횟수 · 토큰 · 실행한 에이전트. 사용 기록이 없으면 내지 않는다. */
function PersonUsage({ w, person, onSelect }: { w: World; person: Obj; onSelect: (id: string) => void }) {
  const runs = person.props.runs90d;
  if (typeof runs !== 'number') return null;
  const ran = w.out(person.id, 'ran').sort((a, b) => Number(b.props.runs90d ?? 0) - Number(a.props.runs90d ?? 0));
  const all = typeof person.props.agentsRun90d === 'number' ? person.props.agentsRun90d : ran.length;
  // 사용자가 쓰는 샌드박스 워커(인프라로 이어지는 길)
  const workers = w.in(person.id, 'workerFor');
  return (
    <Sec k="usage" title="실행 · 사용량">
      <dl className="kv">
        <div className="kv-row"><dt>90일 실행</dt><dd>{runs.toLocaleString('ko-KR')}회{typeof person.props.lastRun === 'string' ? ` · 마지막 ${person.props.lastRun}` : ''}</dd></div>
        <div className="kv-row">
          <dt>실행 에이전트</dt>
          <dd className="chips">
            {ran.slice(0, 4).map((a) => <button data-ui-id="ao-panel-link" key={a.id} className="link-btn" onClick={() => onSelect(a.id)}>{a.title}</button>)}
            <span className="muted sm">{ran.length > 4 ? `외 ${ran.length - 4}개 · ` : ''}작업 중 에이전트 포함 {all.toLocaleString('ko-KR')}개</span>
          </dd>
        </div>
        {workers.length > 0 && <div className="kv-row"><dt>샌드박스 워커</dt><dd className="chips">{workers.map((x) => <button data-ui-id="ao-panel-link" key={x.id} className="link-btn" onClick={() => onSelect(x.id)}>{x.title}</button>)}</dd></div>}
      </dl>
    </Sec>
  );
}

// 색은 문제가 있는 결과에만 쓴다(통과 · 한도 없음은 글자만)
const TOKEN_CHIP: Record<TokenResult, string> = { pass: '', warn: 'chip chip-warn', blocked: 'chip chip-bad', nolimit: '', unavailable: 'chip chip-bad' };
const TOKEN_TONE: Record<TokenResult, string> = { pass: '', warn: 'tone-warn', blocked: 'tone-bad', nolimit: '', unavailable: 'tone-bad' };
const targetLabel = (group: string) => `${fmtValue('TokenQuotaPolicy', 'targetType', group)} 정책`;
const CALLER_LABEL: Record<string, string> = { '@deploy': '배포 호출', '@app': '앱 LLM', '@rsi': 'RSI 정리', '@schedule': '예약 작업' };

/** 토큰 한도 판정의 실행 주체 선택지: 실행할 수 있는 사용자(소유자 · 공유 대상 · 예외 대상)와 실제로 실행한 사용자, 배포 · 앱 · RSI · 예약 호출. first 가 기본 선택이다. */
function tokenCallers(w: World, agentId: string) {
  const agent = w.get(agentId);
  const people = [...new Set([...runners(w, agentId), ...w.in(agentId, 'ran').filter((p) => p.type === 'Person').map((p) => p.id)])];
  const deployed = agent?.props.stage === 'deployed';
  const hasApp = w.in(agentId, 'builtBy').length > 0 || Number(agent?.props.apps) > 0;
  const rsi = agent?.props.engine === 'geny_rsi';
  // 예약 작업은 예약을 등록한 사용자의 할당량으로 판정한다
  const scheduler = w.in(agentId, 'triggers').flatMap((s) => w.in(s.id, 'owns')).find((p) => p.type === 'Person')?.id ?? null;
  const first = people[0] ?? (deployed ? '@deploy' : hasApp ? '@app' : rsi ? '@rsi' : '');
  return { people, deployed, hasApp, rsi, scheduler, first };
}

/** 실행 주체 하나로 이 Geny 와 그 모델의 토큰 한도를 판정한다. */
function judgeCaller(w: World, agentId: string, who: string, scheduler: string | null) {
  const model = modelOf(w, agentId);
  const route: TokenRoute = who === '@deploy' ? 'deploy' : who === '@app' ? 'app_llm' : who === '@rsi' ? 'rsi' : who === '@schedule' ? 'schedule' : 'login';
  return { model, j: judgeToken(w, who === '@schedule' ? scheduler : who.startsWith('@') ? null : who, agentId, model?.id ?? null, route) };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** 상세 안의 구역으로 이동한다(같은 서랍 안에서만 찾는다). */
const toSection = (e: MouseEvent<HTMLElement>, section: string) => {
  const panel = e.currentTarget.closest('.panel');
  const at = () => panel?.querySelector(`[data-section="${section}"]`);
  if (at()?.classList.contains('fold') && !at()?.classList.contains('open')) (at()?.querySelector('.fold-head') as HTMLElement | null)?.click();
  window.requestAnimationFrame(() => at()?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
};

/** 토큰 현황: 상세 맨 위에 사용량과 적용 한도를 한 줄씩 보인다. 에이전트는 기본 실행 주체의 판정 결과, 사용자는 지배하는 한도와 남은 한도, 모델은 모델별 한도. */
function TokenSummary({ w, o }: { w: World; o: Obj }) {
  const row = (label: string, body: ReactNode) => <div className="kv-row"><dt>{label}</dt><dd>{body}</dd></div>;
  const more = (section: string, label: string) => <button data-ui-id="ao-panel-section" type="button" className="btn-text sm" onClick={(e) => toSection(e, section)}>{label}</button>;
  let rows: ReactNode;
  if (o.type === 'Agent') {
    const tokens = num(o.props.tokens90d);
    const runs = num(o.props.runs90d);
    const c = tokenCallers(w, o.id);
    const j = c.first ? judgeCaller(w, o.id, c.first, c.scheduler).j : null;
    const by = c.first.startsWith('@') ? CALLER_LABEL[c.first] : w.get(c.first)?.title ?? c.first;
    rows = (
      <>
        {row('90일 토큰', `${tokens !== null ? `${fmtTokens(tokens)} 토큰` : '사용 기록 없음'}${runs !== null ? ` · 실행 ${runs.toLocaleString('ko-KR')}회` : ''}`)}
        {row('토큰 한도', j ? (
          <>
            <span className={TOKEN_TONE[j.result]}>{TOKEN_RESULT_LABEL[j.result]}</span> · {j.reason}
            <div className="muted sm">{by} 기준 · {more('token-judge', '판정 상세')}</div>
          </>
        ) : <span className="muted">판정 대상 사용자 없음</span>)}
      </>
    );
  } else if (o.type === 'Person') {
    const tokens = num(o.props.tokens90d);
    const blocks = personQuota(w, o.id);
    rows = (
      <>
        {row('90일 토큰', tokens !== null ? `${fmtTokens(tokens)} 토큰` : '사용 기록 없음')}
        {row('토큰 한도', (
          <>
            {blocks.map((b) => {
              // 같은 군에 정책이 여럿이면 남은 한도가 가장 적은 정책이 먼저 막는다
              const tight = b.rows.length ? b.rows.reduce((a, x) => (x.remaining < a.remaining ? x : a)) : null;
              const head = blocks.length > 1 ? `${b.label}: ` : '';
              if (!b.group || !tight) return <div key={b.label}>{head}한도 없음</div>;
              const tone = tight.remaining <= 0 ? (tight.onExceed === 'block' ? 'tone-bad' : 'tone-warn') : '';
              return <div key={b.label}>{head}{tight.policy.title} · 한도 {fmtTokens(tight.limit)} · <span className={tone}>남은 한도 {fmtTokens(tight.remaining)} 토큰</span></div>;
            })}
            <div className="muted sm">모든 모델 기준 · {more('person-token', '한도 상세')}</div>
          </>
        ))}
      </>
    );
  } else {
    const tokens = num(o.props.tokens30d);
    const active = w.in(o.id, 'forModel').filter((p) => p.type === 'TokenQuotaPolicy' && p.props.active === true);
    rows = (
      <>
        {row('30일 토큰', tokens !== null ? `${fmtTokens(tokens)} 토큰` : '집계 없음')}
        {row('모델별 한도', (
          <>
            {active.length
              ? active.map((p) => <div key={p.id}>{p.title} · {fmtValue('TokenQuotaPolicy', 'period', p.props.period)} {fmtTokens(p.props.tokenLimit)} 토큰</div>)
              : '한도 없음'}
            <div className="muted sm">{more('model-policies', '정책 목록')}</div>
          </>
        ))}
      </>
    );
  }
  return (
    <section data-section="token-summary">
      <h4>토큰 현황</h4>
      <dl className="kv">{rows}</dl>
    </section>
  );
}

/** 판정 구역의 실행 사용자 선택지 한 줄: 사용자 이름(슈퍼유저면 표시) */
const personOption = (w: World, p: string) => ({ value: p, label: (w.get(p)?.title ?? '') + (w.get(p)?.props.isSuperuser ? ' (슈퍼유저)' : '') });
/** 선택 상자: 붙인 곳의 부품(제품이면 제품의 선택 상자) */
function Pick(p: SelectProps) {
  const S = host().Select;
  return <S {...p} />;
}

/** 토큰 한도 판정: 이 사용자(또는 배포 · 앱 호출) × 이 Geny × 이 Geny 의 모델에 어느 정책이 적용되고 남은 한도가 얼마인가. */
function TokenBox({ w, agentId, onSelect }: { w: World; agentId: string; onSelect: (id: string) => void }) {
  const { people, deployed, hasApp, rsi, scheduler, first } = tokenCallers(w, agentId);
  const [who, setWho] = useState<string>(first);
  if (!who) return null;
  const { model, j } = judgeCaller(w, agentId, who, scheduler);
  const payer = j.payer ? w.get(j.payer)?.title ?? j.payer : '없음';
  return (
    <Sec k="token-judge" title="토큰 한도 판정">
      <div className="judge-pick">
        <span className="muted sm">실행 사용자</span>
        <Pick uiId="ao-panel-token-who" size="sm" ariaLabel="실행 사용자" value={who} onChange={setWho} options={[
          ...people.map((p) => personOption(w, p)),
          ...(deployed ? [{ value: '@deploy', label: '배포 호출(주인 할당량)' }] : []),
          ...(hasApp ? [{ value: '@app', label: '앱 LLM(주인 할당량)' }] : []),
          ...(rsi ? [{ value: '@rsi', label: 'RSI 정리(주인 할당량)' }] : []),
          ...(scheduler ? [{ value: '@schedule', label: '예약 작업(등록한 사용자 할당량)' }] : []),
        ]} />
      </div>
      <div className="chain">
        <span className={TOKEN_CHIP[j.result] || undefined}>{TOKEN_RESULT_LABEL[j.result]}</span>
        <span className="sm">{j.step}단계 · {j.reason}</span>
        <div className="chain-path">할당량 주체 {payer}{j.payerReason ? `(${j.payerReason})` : ''} · 모델 {model ? String(model.props.modelId || model.title) : '없음'}</div>
      </div>
      <table className="mini">
        <thead><tr><th>적용 정책</th><th className="num">한도</th><th className="num">사용량</th><th className="num">남은 한도</th></tr></thead>
        <tbody>
          {j.layers.map((l) => (
            <Fragment key={l.layer}>
              <tr className="group">
                <td colSpan={4}>
                  <b>{l.layer === 'all' ? '모든 모델' : '이 모델'}</b> {l.checked ? <span className={TOKEN_CHIP[l.result] || undefined}>{TOKEN_RESULT_LABEL[l.result]}</span> : null} <span className="sm">{l.reason}</span>
                </td>
              </tr>
              {l.policies.map((p) => (
                <tr key={p.policy}>
                  <td><button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(p.policy)}>{w.get(p.policy)?.title ?? p.policy}</button>{p.pool ? <div className="muted sm">풀 합산</div> : null}</td>
                  <td className="num">{fmtTokens(p.limit)}</td>
                  <td className="num">{fmtTokens(p.used)}</td>
                  <td className={`num ${p.exceeded ? (p.onExceed === 'block' ? 'tone-bad' : 'tone-warn') : ''}`}>{fmtTokens(p.remaining)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      <ol className="judge-steps" start={0}>
        {j.steps.map((s) => (
          <li key={s.no} className={`judge-step ${s.state}`}>
            <span className="judge-step-no">{s.no}단계</span>
            <span className="judge-step-title">{s.title}</span>
            <span className="judge-step-text">{s.state === 'skip' ? '거치지 않음' : s.text}</span>
          </li>
        ))}
      </ol>
      <div className="muted sm note">실행(턴): 모델 호출 {j.turn.modelCalls}회 · 도구 호출 {j.turn.toolCalls}회 · 토큰 한도 {j.turn.tokens} · 비용 한도 {j.turn.cost} · 최대 도구 반복 {j.turn.maxIterations} · 컨텍스트 창 {j.turn.context}</div>
    </Sec>
  );
}

/** 사용자의 토큰 한도: 모든 모델 층에서 이 사용자를 지배하는 군과 그 정책의 남은 한도(미배포 · 배포 에이전트 실행 각각). */
function PersonTokenBox({ w, personId, onSelect }: { w: World; personId: string; onSelect: (id: string) => void }) {
  return (
    <Sec k="person-token" title="토큰 한도 상세">
      <table className="mini">
        <thead><tr><th>적용 정책</th><th className="num">한도</th><th className="num">사용량</th><th className="num">남은 한도</th></tr></thead>
        <tbody>
          {personQuota(w, personId).map(({ label, group, rows }) => (
            <Fragment key={label}>
              <tr className="group">
                <td colSpan={4}><b>{label}</b> {group ? <span className="muted">· {targetLabel(group)}</span> : <span className="chip chip-warn">지배하는 정책 없음</span>}</td>
              </tr>
              {rows.map((r) => (
                <tr key={r.policy.id}>
                  <td><button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(r.policy.id)}>{r.policy.title}</button></td>
                  <td className="num">{fmtTokens(r.limit)}</td>
                  <td className="num">{fmtTokens(r.used)}</td>
                  <td className={`num ${r.used >= r.limit ? (r.onExceed === 'block' ? 'tone-bad' : 'tone-warn') : ''}`}>{fmtTokens(r.remaining)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </Sec>
  );
}

/** 토큰 한도 정책의 적용 사용자: 이 정책이 실제로 지배하는 사용자와 상위 군에 걸려 제외된 사용자. */
function MembersBox({ w, policy, onSelect }: { w: World; policy: Obj; onSelect: (id: string) => void }) {
  const limit = Number(policy.props.tokenLimit ?? 0);
  // 적용되는 사용자 먼저, 그 안에서 사용량 큰 순으로 온다
  const members = membersOf(w, policy.id);
  const included = members.filter((m) => m.included).length;
  return (
    <Sec k="members" open title={`적용 사용자 ${included}${members.length - included ? ` · 제외 ${members.length - included}` : ''}`}>
      {members.length ? (
        <table className="mini">
          <thead><tr><th>사용자</th><th className="num">사용량</th><th className="num">남은 한도</th><th style={{ width: '30%' }}>적용 군</th></tr></thead>
          <tbody>
            {members.slice(0, ROW_LIMIT).map((m) => (
              <tr key={m.person} className={m.included ? '' : 'muted'}>
                <td><button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(m.person)}>{w.get(m.person)?.title ?? m.person}</button></td>
                <td className="num">{fmtTokens(m.used)}</td>
                <td className="num">{m.included ? fmtTokens(limit - usedTokens(w, policy.id, m.person)) : '-'}</td>
                <td className="sm">{m.governedBy ? targetLabel(m.governedBy) : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <div className="muted sm">해당 항목이 없습니다.</div>}
      {members.length > ROW_LIMIT ? <div className="muted sm note">외 {members.length - ROW_LIMIT}명</div> : null}
    </Sec>
  );
}

/** 토큰 한도 정책 목록(뎁스의 정책, 모델별 한도 정책): 이름 · 상태 · 기간 · 범위 · 한도 · 초과한 경우. 활성 정책이 먼저. */
function PolicyList({ policies, onSelect }: { policies: Obj[]; onSelect: (id: string) => void }) {
  if (!policies.length) return <div className="muted sm">등록된 정책이 없습니다.</div>;
  const active = (p: Obj) => (p.props.active === true ? 0 : 1);
  return (
    <>
      {[...policies].sort((a, b) => active(a) - active(b)).map((p) => (
        <div key={p.id} className="chain">
          <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(p.id)}>{p.title}</button>
          <span className="muted sm">{p.props.active === true ? '활성' : p.props.origin === 'recommended' ? '권고 · 미등록' : '꺼짐'}</span>
          <div className="chain-path">
            {fmtValue('TokenQuotaPolicy', 'period', p.props.period)} · {fmtValue('TokenQuotaPolicy', 'scope', p.props.scope)} · 한도 {fmtTokens(p.props.tokenLimit)} 토큰 · {fmtValue('TokenQuotaPolicy', 'onExceed', p.props.onExceed)}
          </div>
        </div>
      ))}
    </>
  );
}

/** 모델 상세: 이 모델을 쓰는 Geny 와 이 모델을 가리키는 토큰 한도 정책. */
function ModelBox({ w, modelId, onSelect }: { w: World; modelId: string; onSelect: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const agents = w.in(modelId, 'uses').filter((a) => a.type === 'Agent');
  const policies = w.in(modelId, 'forModel');
  return (
    <>
      <Sec k="model-geny" title={`사용 에이전트 ${agents.length}`}>
        {agents.length ? (
          <div className="rel-items">
            {(all ? agents : agents.slice(0, GENY_LIMIT)).map((a) => (
              <button data-ui-id="ao-panel-rel" key={a.id} className="rel-item" onClick={() => onSelect(a.id)}>{a.title}</button>
            ))}
            {agents.length > GENY_LIMIT ? <button data-ui-id="ao-panel-more" className="btn-text" onClick={() => setAll(!all)}>{all ? '접기' : `나머지 ${agents.length - GENY_LIMIT}개 보기`}</button> : null}
          </div>
        ) : <div className="muted sm">해당 항목이 없습니다.</div>}
      </Sec>
      <Sec k="model-policies" title={`모델별 한도 정책 ${policies.length}`}>
        <PolicyList policies={policies} onSelect={onSelect} />
      </Sec>
    </>
  );
}

/** 자원 종류 상세: 건별 Object 가 있는 종류는 그 Object 를 상태가 나쁜 순으로 몇 건 보인다. */
function InstancesBox({ ont, kind, onSelect }: { ont: Ontology; kind: Obj; onSelect: (id: string) => void }) {
  const insts = kindInstances(ont.world, kind);
  if (!insts) return null;
  const limited = insts.length > 0 && OT[insts[0].type].props.some((p) => p.key === 'quotaMB');
  // 순위는 정렬 전에 한 번만 정한다
  const rows = insts.map((x) => {
    const state = limited ? usageState(x) : null;
    const sum = ont.summaries.get(x.id);
    return { x, state, sub: sum?.sub, rank: state ? USAGE_RANK[state] : TONE_RANK[sum?.tone ?? ''] ?? 2, used: typeof x.props.usedMB === 'number' ? x.props.usedMB : 0 };
  }).sort((a, b) => a.rank - b.rank || b.used - a.used);
  return (
    <Sec k="instances" open title={`관리 대상 ${rows.length}`}>
      {rows.length ? rows.slice(0, ROW_LIMIT).map(({ x, state, sub }) => (
        <div key={x.id} className="chain">
          <button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(x.id)}>{x.title}</button>
          {state ? <span className={USAGE_CHIP[state]}>{USAGE_LABEL[state]}</span> : null}
          {sub ? <div className="chain-path">{sub}</div> : null}
        </div>
      )) : <div className="muted sm">해당 항목이 없습니다.</div>}
      {rows.length > ROW_LIMIT ? <div className="muted sm note">외 {rows.length - ROW_LIMIT}개</div> : null}
    </Sec>
  );
}

function JudgeBox({ ont, agentId, onSelect }: { ont: Ontology; agentId: string; onSelect: (id: string) => void }) {
  const w = ont.world;
  const people = runners(w, agentId);
  const [person, setPerson] = useState<string>(people[0] ?? '');
  const bundles = [...new Map([
    ...w.out(agentId, 'callsTool').filter((t) => t.type === 'ToolBundle'),
    ...w.in(agentId, 'exceptionOn').flatMap((x) => w.out(x.id, 'opens')),
  ].map((b) => [b.id, b])).values()];
  // 도구 권한 판정 스위치: 모든 도구 묶음을 설정하는(configures) 설정. 설치에 없으면 판정을 내지 않는다
  const all = w.ofType('ToolBundle').map((b) => b.id);
  const sw = w.ofType('Setting').find((s) => { const to = new Set(w.out(s.id, 'configures').map((x) => x.id)); return all.length > 0 && all.every((b) => to.has(b)); });
  if (!bundles.length || !sw) return null;
  // 배포 API 로 열린 에이전트는 배포 호출(주인 신원 · 배포 허용 범위)로도 판정한다
  const deployed = w.get(agentId)?.props.stage === 'deployed' && w.in(agentId, 'exposes').some((e) => e.props.path === 'agent_api');
  // 색은 문제가 있는 결과에만 쓴다
  const tone = { off: 'muted', pass: '', violation: 'chip chip-warn', blocked: 'chip chip-bad' } as const;
  return (
    <Sec k="tool-judge" title="도구 권한 판정">
      <div className="judge-pick">
        <span className="muted sm">실행 사용자</span>
        <Pick uiId="ao-panel-judge-person" size="sm" ariaLabel="실행 사용자" value={person} onChange={setPerson} options={[
          ...people.map((p) => personOption(w, p)),
          ...(deployed ? [{ value: '@deploy', label: '배포 호출(주인 신원)' }] : []),
          { value: '', label: '신원 없는 호출' },
        ]} />
      </div>
      <table className="mini">
        <thead><tr><th style={{ width: '32%' }}>도구 묶음</th><th style={{ width: '25%' }}>판정 결과</th><th>사유</th></tr></thead>
        <tbody>
          {bundles.map((b) => {
            const j = person === '@deploy' ? judgeDeploy(w, agentId, b.id) : judge(w, person || null, agentId, b.id);
            return (
              <tr key={b.id}>
                <td><button data-ui-id="ao-panel-link" className="link-btn" onClick={() => onSelect(b.id)}>{b.title}</button></td>
                <td><span className={tone[j.result] || undefined}>{RESULT_LABEL[j.result]}</span></td>
                <td className="sm">{j.step ? `${j.step}단계 · ` : ''}{j.reason}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="muted sm note">판정 순서: {person === '@deploy' ? '배포 허용 범위 → ' : ''}신원 → 잠긴 묶음 → 워크플로 예외 → 역할 허용 → 적용 방식</div>
    </Sec>
  );
}

const EDIT_TYPES: PropDef['type'][] = ['bool', 'enum', 'string', 'int'];
// 식별 키와 제품 제공 여부는 관리자가 정하는 값이 아니다
const FIXED_PROPS = ['key', 'exists'];
// 숫자 입력 칸 옆에 붙이는 단위
const unitOf = (p: PropDef) => (p.type !== 'int' ? '' : p.key.endsWith('MB') ? 'MB' : p.key === 'tokenLimit' ? '토큰' : '');
// 이보다 긴 글은 여러 줄 입력 칸으로 보여 전체를 읽을 수 있게 한다
const LONG_TEXT = 24;

/** 속성 값 입력: 예/아니요 · 값 목록은 선택 상자, 글 · 숫자는 입력 칸(Enter 또는 칸을 벗어나면 적용). 긴 글은 여러 줄 칸(칸을 벗어나면 적용).
 *  onChange 는 값이 바로 적용됐는지를 돌려준다. 적용되지 않았으면(입력 오류 · 결재 대기) 칸을 지금 값으로 되돌린다. */
function PropInput({ def, value, onChange }: { def: PropDef; value: unknown; onChange: (v: string | number | boolean) => boolean }) {
  if (def.type === 'bool') {
    return (
      <select className="prop-input" value={value === true ? 'true' : value === false ? 'false' : ''} onChange={(e) => onChange(e.target.value === 'true')}>
        {value === undefined || value === null ? <option value="">-</option> : null}
        <option value="true">예</option>
        <option value="false">아니요</option>
      </select>
    );
  }
  if (def.type === 'enum' && def.options) {
    const cur = typeof value === 'string' ? value : '';
    return (
      <select className="prop-input" value={cur} onChange={(e) => onChange(e.target.value)}>
        {cur in def.options ? null : <option value={cur}>{cur || '-'}</option>}
        {Object.entries(def.options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    );
  }
  const text = value === undefined || value === null ? '' : String(value);
  const commit = (el: HTMLInputElement | HTMLTextAreaElement) => {
    const raw = el.value;
    if (raw === text) return;
    // 숫자 칸의 숫자가 아닌 값(빈 값 포함)은 그대로 넘겨 오류 안내를 받는다
    if (!onChange(def.type === 'int' ? (raw.trim() === '' ? NaN : Number(raw)) : raw)) el.value = text;
  };
  if (def.type === 'string' && text.length > LONG_TEXT) {
    return <textarea className="prop-input" key={text} defaultValue={text} rows={Math.min(8, Math.ceil(text.length / 16))} onBlur={(e) => commit(e.target)} />;
  }
  return <input className="prop-input" key={text} defaultValue={text} inputMode={def.type === 'int' ? 'numeric' : undefined} onBlur={(e) => commit(e.target)} onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget); }} />;
}
