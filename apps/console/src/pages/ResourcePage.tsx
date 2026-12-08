// 전체 관리 「자원」: 하위 탭(요약 · Geny 자원 · 토큰 · 모델 · 인증 키 · 금융권 요구)으로 나눠 한 번에 하나씩 보인다.
// 숫자는 모두 world · findings 에서 계산한다(상세에서 값을 바꾸거나 관리 조작을 하면 다시 계산된다).

import { useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { LT, OT, ancestors, fmtMB, fmtSetting, fmtTokens, fmtValue, usagePct, usageState, type UsageState } from '../model/schema';
import { createOpFor, finControls, opFor, presetFor, resPolicyKind, settingRef, type OpDef, type RunResult, type Via } from '../model/manage';
import { kindInstances } from '../model/lineage';
import { KEY_RULES, KIND_LABEL, MODEL_RULES, RESOURCE_RULES, SEVERITY_LABEL, TOKEN_RULES, type Finding } from '../model/rules';
import { coverage, membersOf } from '../model/tokenJudge';
import type { Obj, World } from '../model/world';
import { OpBar, OpButton } from '../ui/ManageKit';
import { Panel } from '../ui/Panel';
import { UsageCard } from './UsageCard';
import type { Ontology } from '../useOntology';
import '../resource.css';

interface Props {
  ont: Ontology;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onCenter: (id: string) => void;
}

type Pick = (id: string, row?: HTMLElement) => void;
/** 새로 만드는 조작이 끝난 뒤(만든 항목의 상세를 연다) */
type Made = (r: RunResult) => void;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const cnt = (n: number) => n.toLocaleString('ko-KR');
const options = (type: string, key: string) => OT[type]?.props.find((p) => p.key === key)?.options ?? {};
const stop = (fn: () => void) => (e: MouseEvent) => { e.stopPropagation(); fn(); };
const SEV = { high: 0, mid: 1, low: 2 } as const;
// 색은 실제 문제에만: 초과 · 임박이 있는 경우만 칩. 통제 공백 수는 인프라 표와 같이 글자로 둔다(모든 줄이 빨갛게 되지 않게)
const GapCount = ({ n }: { n: number }) => (n ? <span>{cnt(n)}건</span> : <span className="muted">-</span>);
const StateCount = ({ n, label, tone }: { n: number; label: string; tone: string }) => (n ? <span className={`chip ${tone}`}>{label} {cnt(n)}개</span> : <span className="muted">{label} 0개</span>);

type Tab = 'summary' | 'geny' | 'token' | 'model' | 'key' | 'fin';
const TABS: [Tab, string][] = [['summary', '요약'], ['geny', 'Geny 자원'], ['token', '토큰'], ['model', '모델'], ['key', '인증 키'], ['fin', '금융권 요구']];
// 다른 화면에 다녀와도 마지막 하위 탭을 연다(주소의 화면 칸은 App 이 다시 쓰므로 주소에는 두지 않는다)
let lastTab: Tab = 'summary';

/** 통제 공백 색인: 기준(anchor)별, 그리고 기준이거나 대상(affected)인 Object 별. */
interface Gaps { anchor: Map<string, Finding[]>; touch: Map<string, Finding[]> }

function indexGaps(findings: Finding[]): Gaps {
  const anchor = new Map<string, Finding[]>();
  const touch = new Map<string, Finding[]>();
  const push = (m: Map<string, Finding[]>, k: string, f: Finding) => { const l = m.get(k); if (l) l.push(f); else m.set(k, [f]); };
  findings.forEach((f) => {
    if (f.anchor) push(anchor, f.anchor, f);
    new Set(f.anchor ? [...f.affected, f.anchor] : f.affected).forEach((id) => push(touch, id, f));
  });
  return { anchor, touch };
}

// ── 요약 ──

type Bucket = 'resource' | 'token' | 'model' | 'key';
const BUCKETS: Bucket[] = ['resource', 'token', 'model', 'key'];
const BUCKET_LABEL: Record<Bucket, string> = { resource: '자원', token: '토큰', model: '모델', key: '인증 키' };
// 행위 · 설정이 기준인 규칙은 그 행위 · 설정이 닿는 자원 종류 · 뎁스로 묶음을 정한다
const VIA_TARGET_RULES = ['approval-missing', 'approval-off', 'control-missing', 'fail-open'];
// 자원 종류의 묶음: 관리 대상이 사용량 통제(토큰 한도 정책 · 뎁스)인 종류는 토큰, 계열이 모델인 종류는 모델(데이터의 자원 종류 속성)
const isTokenKind = (k: Obj) => ancestors(String(k.props.instanceType ?? '')).some((a) => a.id === 'UsageControl');
const isModelKind = (k: Obj) => k.props.family === 'model' && !isTokenKind(k);

function bucketOf(w: World, f: Finding): Bucket | null {
  if (TOKEN_RULES.includes(f.rule)) return 'token';
  if (MODEL_RULES.includes(f.rule)) return 'model';
  if (RESOURCE_RULES.includes(f.rule)) return 'resource';
  if (KEY_RULES.includes(f.rule)) return 'key';
  if (!f.anchor || !VIA_TARGET_RULES.includes(f.rule)) return null;
  const reach = [...w.in(f.anchor, 'gatedBy'), ...w.out(f.anchor, 'configures')];
  const kinds = reach.filter((x) => x.type === 'ResourceKind');
  if (reach.some((x) => x.type === 'TokenDepth') || kinds.some(isTokenKind)) return 'token';
  if (kinds.some(isModelKind)) return 'model';
  return kinds.length ? 'resource' : null;
}

function summarize(w: World, findings: Finding[]) {
  // 원본 Geny(자원을 가진 엔진, 캔버스 에이전트는 빼고). 소유자만 쓰는 작업 중 Geny 는 Object 로 두지 않고 사용자별 수로만 있어 합쳐서 센다
  const genies = w.ofType('Agent').filter((a) => a.props.engine !== 'canvas' && (!a.props.variant || a.props.variant === 'original'));
  const drafts = w.ofType('Person').reduce((n, p) => n + (num(p.props.draftGeny) ?? 0), 0);
  // 관리 목록이 Geny 노드 여부를 알려 주지 않는 판의 작업 중 에이전트(Geny 인지 확인하지 못함)
  const draftsUnknown = w.ofType('Person').reduce((n, p) => n + (num(p.props.draftUnknown) ?? 0), 0);
  const metered = [...w.ofType('AgentSandbox'), ...w.ofType('Workspace')];
  const states: Record<UsageState, number> = { over: 0, near: 0, ok: 0, unlimited: 0, unknown: 0 };
  metered.forEach((o) => { states[usageState(o)] += 1; });
  // 그래프에 올리지 않은 작업 중 Geny 의 자원은 자원 종류에 적힌 건수로 더한다(그래프 안은 위에서 실시간으로 센다)
  // 한도 · 사용량을 가진 종류(관리 대상 타입에 한도 속성이 있는 자원 종류)
  const outside = (key: string) => w.ofType('ResourceKind').filter((k) => OT[String(k.props.instanceType ?? '')]?.props.some((p) => p.key === 'quotaMB')).reduce((n, k) => n + (num(k.props[key]) ?? 0), 0);
  states.over += outside('overOut'); states.near += outside('nearOut'); states.unlimited += outside('unlimitedOut'); states.unknown += outside('unmeasuredOut');
  const policies = w.ofType('TokenQuotaPolicy');
  const cov = coverage(w);
  const models = w.ofType('LlmModel').filter((m) => w.in(m.id, 'uses').length > 0);
  // 이 화면 영역(자원 · 토큰 · 모델 · 인증 키)의 통제 공백. 심각도 높은 순, 같은 심각도 안에서는 영역을 번갈아 둔다(상위 줄이 한 영역에 몰리지 않게)
  const seen = new Map<string, number>();
  const gapList = findings.flatMap((f) => { const b = bucketOf(w, f); return b ? [{ f, b }] : []; })
    .sort((a, b) => SEV[a.f.severity] - SEV[b.f.severity])
    .map((r) => { const k = `${r.f.severity}:${r.b}`; const turn = seen.get(k) ?? 0; seen.set(k, turn + 1); return { ...r, turn }; })
    .sort((a, b) => SEV[a.f.severity] - SEV[b.f.severity] || a.turn - b.turn || BUCKETS.indexOf(a.b) - BUCKETS.indexOf(b.b))
    .map(({ f, b }) => ({ f, b }));
  return {
    genies: genies.length + drafts,
    draftsUnknown,
    deployed: genies.filter((a) => a.props.stage === 'deployed').length,
    metered: metered.length,
    states,
    hasToken: w.ofType('TokenDepth').length > 0,
    activePolicies: policies.filter((p) => p.props.active === true).length,
    uncovered: cov.uncovered.length,
    models: models.length,
    external: models.filter((m) => m.props.network === 'external').length,
    gaps: gapList.length,
    gapList,
  };
}
type Summary = ReturnType<typeof summarize>;

function Tile({ label, pre, value, unit, sub, tone }: { label: string; pre?: string; value: number | null; unit: string; sub: string; tone?: 'bad' }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className={`tile-value ${tone ?? ''}`}>
        {pre ? <span className="res-pre">{pre}</span> : null}
        {value === null ? '-' : <>{cnt(value)}<span className="res-unit">{unit}</span></>}
      </div>
      <div className="tile-sub">{sub}</div>
    </div>
  );
}

const TOP_GAPS = 10;

function SummaryTab({ ont, s, selected, onPick }: { ont: Ontology; s: Summary; selected: string | null; onPick: Pick }) {
  const w = ont.world;
  const [all, setAll] = useState(false);
  const shown = all ? s.gapList : s.gapList.slice(0, TOP_GAPS);
  return (
    <>
      <div className="tiles res-tiles">
        <Tile label="Geny" value={s.genies} unit="개" sub={`배포 ${cnt(s.deployed)}${s.draftsUnknown ? ` · 종류 확인 안 됨 ${cnt(s.draftsUnknown)}` : ''}`} />
        <Tile label="자원" pre="한도 초과" value={s.metered ? s.states.over : null} unit="개" tone={s.states.over ? 'bad' : undefined} sub={`임박 ${cnt(s.states.near)}`} />
        <Tile label="토큰 한도 정책" pre="활성" value={s.hasToken ? s.activePolicies : null} unit="개" sub={`한도 밖 사용자 ${cnt(s.uncovered)}`} />
        <Tile label="모델" pre="사용 중" value={s.models} unit="개" sub={`외부 ${cnt(s.external)}`} />
        <Tile label="보완 항목" value={s.gaps} unit="건" tone={s.gaps ? 'bad' : undefined} sub="" />
      </div>
      <section className="card">
        <div className="card-head">
          <h3>주요 보완 항목</h3>
        </div>
        {shown.length === 0 ? <div className="muted res-empty">해당 항목이 없습니다.</div> : (
          <div className="res-table-wrap">
            <table className="table res-table" data-res="gaps">
              <thead><tr><th>심각도</th><th>보완 항목</th><th>영역</th><th>조치 구분</th></tr></thead>
              <tbody>
                {shown.map(({ f, b }) => {
                  const target = [f.anchor, ...f.affected].find((id): id is string => !!id && w.has(id));
                  return (
                    <tr key={f.id} data-id={target} className={`${target ? 'clickable' : ''} ${target && selected === target ? 'row-on' : ''}`} onClick={target ? (e) => onPick(target, e.currentTarget) : undefined}>
                      <td className={f.severity === 'high' ? 'res-sev-high' : ''}>{SEVERITY_LABEL[f.severity]}</td>
                      <td className="res-wide"><b>{f.title}</b></td>
                      <td>{BUCKET_LABEL[b]}</td>
                      <td>{KIND_LABEL[f.kind]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {s.gapList.length > TOP_GAPS ? <button className="btn-text res-rest" onClick={() => setAll(!all)}>{all ? '상위만 보기' : `전체 보기(${cnt(s.gapList.length)}건)`}</button> : null}
      </section>
    </>
  );
}

// ── 토큰 ──

interface PolicyRow {
  o: Obj;
  active: boolean;
  target: string;
  model: string;
  /** 역할(전체)는 풀 사용량, 그 밖은 구성원 사용량의 최댓값. 사용량 기록이 없으면 null */
  used: number | null;
  pool: boolean;
  ratio: number;
  /** 이 정책이 실제로 지배하는 사용자(꺼진 정책은 null) */
  people: string[] | null;
  excluded: number;
  dup: boolean;
}

interface DepthRow {
  o: Obj;
  turn: boolean;
  policies: PolicyRow[];
  settings: Obj[];
  /** 적용 사용자 수(정책 대상 유형이 아닌 뎁스는 null) */
  users: number | null;
  gaps: Finding[];
}

function tokenDepths(w: World, gaps: Gaps): DepthRow[] {
  const all = w.ofType('TokenQuotaPolicy');
  const sameKey = (p: Obj) => [p.props.targetType, w.out(p.id, 'limits')[0]?.id ?? '', p.props.period, p.props.scope, p.props.deployScope, w.out(p.id, 'forModel')[0]?.id ?? ''].join('|');
  const same = new Map<string, number>();
  all.filter((p) => p.props.active === true).forEach((p) => same.set(sameKey(p), (same.get(sameKey(p)) ?? 0) + 1));
  const rows = new Map<string, PolicyRow>(all.map((p) => {
    const active = p.props.active === true;
    const pool = p.props.targetType === 'role_total';
    const usages = w.out(p.id, 'logs').filter((x) => x.type === 'QuotaUsage').map((x) => num(x.props.usedTokens) ?? 0);
    // 사용량 0 은 기록 Object 를 만들지 않으므로, 등록된 활성 정책에 기록이 없으면 0 이다
    const used = pool ? num(p.props.poolUsed) : usages.length ? Math.max(...usages) : active && p.props.origin !== 'recommended' ? 0 : null;
    const limit = num(p.props.tokenLimit);
    const members = active ? membersOf(w, p.id) : null;
    const target = w.out(p.id, 'limits')[0];
    const model = w.out(p.id, 'forModel')[0];
    return [p.id, {
      o: p, active, pool, used,
      target: target ? target.title : fmtValue(p.type, 'targetType', p.props.targetType),
      model: model ? String(model.props.modelId ?? model.title) : '모든 모델',
      ratio: used !== null && limit !== null && limit > 0 ? used / limit : -1,
      people: members ? members.filter((m) => m.included).map((m) => m.person) : null,
      excluded: members ? members.filter((m) => !m.included).length : 0,
      dup: active && (same.get(sameKey(p)) ?? 0) > 1,
    }];
  }));
  const perModel = (r: PolicyRow) => Number(r.model !== '모든 모델');
  const sorted = (ps: Obj[]) => ps.map((p) => rows.get(p.id)!).sort((a, b) => Number(b.active) - Number(a.active) || perModel(a) - perModel(b) || b.ratio - a.ratio);
  const depths = w.ofType('TokenDepth').map((o) => ({ o, level: num(o.props.level) ?? 0 })).sort((a, b) => a.level - b.level);
  return depths.map(({ o }) => {
    const own = w.in(o.id, 'atDepth');
    const turn = o.props.key === 'turn';
    // 에이전트 · 모델 뎁스는 모델별 제어 · 배포 상태 범위가 걸린 정책을 다시 보여 준다
    const policies = sorted(o.props.key === 'agent_model' ? all.filter((p) => w.out(p.id, 'forModel').length > 0 || (p.props.deployScope ?? 'all') !== 'all') : own);
    const settings = w.in(o.id, 'configures').filter((x) => x.type === 'Setting');
    const mine = new Map<string, Finding>();
    [o, ...own, ...settings].forEach((x) => (gaps.anchor.get(x.id) ?? []).forEach((f) => mine.set(f.id, f)));
    return {
      o, turn, policies, settings,
      users: turn ? null : new Set(policies.flatMap((p) => p.people ?? [])).size,
      gaps: [...mine.values()].sort((a, b) => SEV[a.severity] - SEV[b.severity]),
    };
  });
}

function TokenCard({ ont, gaps, selected, onPick, onMade }: { ont: Ontology; gaps: Gaps; selected: string | null; onPick: Pick; onMade: Made }) {
  const w = ont.world;
  const depths = useMemo(() => tokenDepths(w, gaps), [w, gaps]);
  // 토큰 한도 정책을 새로 만드는 조작(조작 id 가 아니라 만드는 종류로 찾는다)
  const quotaOp = createOpFor('TokenQuotaPolicy');
  // 처음에는 접어 둔다(뎁스 일곱 줄이 계층으로 한눈에 보이게)
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => { const n = new Set(open); if (n.has(id)) n.delete(id); else n.add(id); setOpen(n); };
  return (
    <section className="card">
      <div className="card-head">
        <h3>토큰 관리 뎁스</h3>
        <span className="res-head-actions">
          <button className="btn-text" onClick={() => setOpen(new Set(depths.map((d) => d.o.id)))}>모두 펼치기</button>
          <button className="btn-text" onClick={() => setOpen(new Set())}>모두 접기</button>
          {depths.length > 0 && quotaOp && <OpButton ont={ont} op={quotaOp} label="새 정책" className="btn small primary" onDone={onMade} />}
        </span>
      </div>
      {depths.length === 0 ? <div className="muted res-empty">해당 항목이 없습니다.</div> : (
        <div className="res-table-wrap">
          <table className="table res-table" data-res="depths">
            <thead><tr><th>뎁스</th><th>측정 기준</th><th className="res-num">판정 순서</th><th className="res-num">정책</th><th className="res-num">활성</th><th className="res-num">적용 사용자</th><th className="res-num">보완 항목</th><th className="res-ops" /></tr></thead>
            <tbody>
              {depths.flatMap((d, i) => {
                const on = open.has(d.o.id);
                const priority = num(d.o.props.priority) ?? 0;
                const active = d.policies.filter((p) => p.active).length;
                const measure = d.o.props.measure && d.o.props.measure !== 'na' ? fmtValue(d.o.type, 'measure', d.o.props.measure) : '';
                const row = (
                  <tr key={d.o.id} data-id={d.o.id} className={`clickable res-depth ${on ? 'open' : ''} ${selected === d.o.id ? 'row-on' : ''}`} onClick={() => toggle(d.o.id)}>
                    <td>
                      <button className="res-depth-title" aria-expanded={on} style={{ paddingLeft: i * 14 }} onClick={stop(() => toggle(d.o.id))}>
                        <span className="res-caret">{on ? '▾' : '▸'}</span>
                        <span className="res-level">{fmtValue(d.o.type, 'level', d.o.props.level)}</span>
                        {d.o.title}
                      </button>
                    </td>
                    <td className="muted">{measure || '-'}</td>
                    <td className="res-num">{priority > 0 ? cnt(priority) : '-'}</td>
                    <td className="res-num">{d.turn ? '-' : `${cnt(d.policies.length)}개`}</td>
                    <td className="res-num">{d.turn ? '-' : `${cnt(active)}개`}</td>
                    <td className="res-num">{d.users === null ? '-' : `${cnt(d.users)}명`}</td>
                    <td className="res-num"><GapCount n={d.gaps.length} /></td>
                    <td className="res-ops"><button className="btn-text" onClick={stop(() => onPick(d.o.id))}>상세</button></td>
                  </tr>
                );
                if (!on) return [row];
                return [row, (
                  <tr key={`${d.o.id}:body`} className="res-sub">
                    <td colSpan={8}>
                      <div className="res-depth-body">
                        {!d.turn && (
                          <>
                            <div className="res-sub-head">
                              <span className="res-sub-title">정책</span>
                              {priority > 0 && quotaOp ? <OpButton ont={ont} op={quotaOp} label="정책 추가" preset={presetFor(quotaOp, d.o)} onDone={onMade} /> : null}
                            </div>
                            <PolicyTable ont={ont} rows={d.policies} selected={selected} onPick={onPick} />
                          </>
                        )}
                        {d.turn || d.settings.length > 0 ? (
                          <>
                            <div className="res-sub-head"><span className="res-sub-title">{d.turn ? '실행 예산' : '관련 설정'}</span></div>
                            <SettingTable ont={ont} settings={d.settings} selected={selected} onPick={onPick} />
                          </>
                        ) : null}
                        <dl className="res-facts">
                          <Fact label="통제 수단" text={d.o.props.control} />
                          <Fact label="제품에 없는 통제" text={d.o.props.missing} />
                          {d.gaps.length > 0 && (
                            <div className="res-fact">
                              <dt>보완 항목</dt>
                              <dd className="res-links">
                                {d.gaps.slice(0, 3).map((f) => <button key={f.id} className="link-btn" onClick={() => onPick(f.anchor ?? d.o.id)}>{f.title}</button>)}
                                {d.gaps.length > 3 ? <span className="muted">외 {d.gaps.length - 3}건</span> : null}
                              </dd>
                            </div>
                          )}
                        </dl>
                      </div>
                    </td>
                  </tr>
                )];
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Fact({ label, text }: { label: string; text: unknown }) {
  if (typeof text !== 'string' || !text) return null;
  return <div className="res-fact"><dt>{label}</dt><dd className="res-clamp" title={text}>{text}</dd></div>;
}

function PolicyTable({ ont, rows, selected, onPick }: { ont: Ontology; rows: PolicyRow[]; selected: string | null; onPick: Pick }) {
  if (!rows.length) return <div className="muted res-empty">등록된 정책이 없습니다.</div>;
  return (
    <div className="res-table-wrap res-nested">
      <table className="table res-table">
        <thead><tr><th>정책</th><th>대상</th><th>기간 · 범위</th><th>모델</th><th className="res-num">한도(토큰)</th><th className="res-num">사용량(토큰)</th><th>초과한 경우</th><th className="res-num">적용 사용자</th><th>상태</th><th className="res-ops" /></tr></thead>
        <tbody>
          {rows.map(({ o, ...r }) => {
            const v = (key: string) => fmtValue(o.type, key, o.props[key]);
            return (
              <tr key={o.id} data-id={o.id} className={`clickable ${selected === o.id ? 'row-on' : ''}`} onClick={(e) => onPick(o.id, e.currentTarget)}>
                <td className="res-name"><b>{o.title}</b></td>
                <td>{r.target}</td>
                <td>{[v('period'), v('scope'), (o.props.deployScope ?? 'all') !== 'all' ? v('deployScope') : ''].filter(Boolean).join(' · ')}</td>
                <td className="res-model">{r.model}</td>
                <td className="res-num">{fmtTokens(o.props.tokenLimit)}</td>
                <td className="res-num">{r.used === null ? '-' : r.pool ? fmtTokens(r.used) : `최대 ${fmtTokens(r.used)}`}</td>
                <td>{v('onExceed')}</td>
                <td className="res-num">{r.people ? `${cnt(r.people.length)}명${r.excluded ? ` · 제외 ${cnt(r.excluded)}명` : ''}` : '-'}</td>
                <td>
                  {r.active ? '활성' : <span className="muted">{o.props.origin === 'recommended' ? '권고 · 미등록' : '꺼짐'}</span>}
                  {r.dup ? <span className="chip chip-warn">중복</span> : null}
                </td>
                <td className="res-ops"><OpBar ont={ont} target={o.id} compact max={2} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 뎁스에 닿는 운영 설정(실행(턴) 뎁스는 정책 대신 실행 예산을 정하는 설정). */
function SettingTable({ ont, settings, selected, onPick }: { ont: Ontology; settings: Obj[]; selected: string | null; onPick: Pick }) {
  if (!settings.length) return <div className="muted res-empty">해당 항목이 없습니다.</div>;
  return (
    <div className="res-table-wrap res-nested">
      <table className="table res-table">
        <thead><tr><th>항목</th><th>값</th><th>변경 위치</th><th className="res-ops" /></tr></thead>
        <tbody>
          {settings.map((s) => (
            <tr key={s.id} data-id={s.id} className={`clickable ${selected === s.id ? 'row-on' : ''}`} onClick={(e) => onPick(s.id, e.currentTarget)}>
              <td className="res-name"><b>{s.title}</b></td>
              <td>{fmtSetting(s.props.value, String(s.props.key ?? ''))}{s.props.exists === false ? <span className="muted"> · 제품에 없음</span> : null}</td>
              <td>{fmtValue(s.type, 'menu', s.props.menu)}</td>
              <td className="res-ops"><OpBar ont={ont} target={s.id} compact max={1} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── 모델 ──

type ModelSort = 'gaps' | 'agents' | 'usage';
const MODEL_SORTS: [ModelSort, string][] = [['gaps', '보완 항목 많은 순'], ['agents', '사용 Geny 많은 순'], ['usage', '사용량 많은 순']];

function ModelCard({ ont, gaps, selected, onPick, onCenter, onMade }: { ont: Ontology; gaps: Gaps; selected: string | null; onPick: Pick; onCenter: (id: string) => void; onMade: Made }) {
  const w = ont.world;
  const [sort, setSort] = useState<ModelSort>('gaps');
  const modelOp = createOpFor('LlmModel');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const rows = useMemo(() => {
    const list = w.ofType('LlmModel').map((o) => ({
      o,
      agents: w.in(o.id, 'uses').filter((a) => a.type === 'Agent'),
      policies: w.in(o.id, 'forModel').filter((p) => p.props.active === true),
      tokens: num(o.props.tokens30d),
      gaps: gaps.touch.get(o.id)?.length ?? 0,
    }));
    const byGaps = (a: (typeof list)[number], b: (typeof list)[number]) => b.gaps - a.gaps;
    const byAgents = (a: (typeof list)[number], b: (typeof list)[number]) => b.agents.length - a.agents.length;
    const byUsage = (a: (typeof list)[number], b: (typeof list)[number]) => (b.tokens ?? -1) - (a.tokens ?? -1);
    const order = sort === 'gaps' ? [byGaps, byAgents] : sort === 'agents' ? [byAgents, byGaps] : [byUsage, byAgents];
    return list.sort((a, b) => order[0](a, b) || order[1](a, b));
  }, [w, gaps, sort]);
  const toggle = (id: string) => { const n = new Set(open); if (n.has(id)) n.delete(id); else n.add(id); setOpen(n); };
  return (
    <section className="card">
      <div className="card-head">
        <h3>모델</h3>
        <div className="res-head-actions">
          <select className="res-select" aria-label="정렬" value={sort} onChange={(e) => setSort(e.target.value as ModelSort)}>
            {MODEL_SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          {modelOp ? <OpButton ont={ont} op={modelOp} label="모델 등록" className="btn small primary" onDone={onMade} /> : null}
        </div>
      </div>
      {rows.length === 0 ? <div className="muted res-empty">등록된 모델이 없습니다.</div> : (
        <div className="res-table-wrap">
          <table className="table res-table" data-res="models">
            <thead><tr><th>모델</th><th className="res-num">보완 항목</th><th>제공사</th><th>내부 · 외부</th><th>카탈로그</th><th>허용 역할</th><th className="res-num">사용 Geny</th><th>모델별 한도 정책</th><th className="res-num">30일 토큰</th><th className="res-ops" /></tr></thead>
            <tbody>
              {rows.flatMap(({ o, agents, policies, tokens, gaps: n }) => {
                const v = (key: string) => fmtValue(o.type, key, o.props[key]);
                const row = (
                  <tr key={o.id} data-id={o.id} className={`clickable ${selected === o.id ? 'row-on' : ''}`} onClick={(e) => onPick(o.id, e.currentTarget)}>
                    <td className="res-name"><b>{String(o.props.modelId ?? o.title)}</b></td>
                    <td className="res-num"><GapCount n={n} /></td>
                    <td>{v('provider')}</td>
                    <td>{v('network')}</td>
                    <td>{v('catalog')}</td>
                    <td>{v('roleScope')}</td>
                    <td className="res-num">
                      {agents.length > 0
                        ? <button className="btn-text res-count" aria-expanded={open.has(o.id)} title={open.has(o.id) ? '접기' : '펼치기'} onClick={stop(() => toggle(o.id))}>{cnt(agents.length)}개</button>
                        : '0개'}
                    </td>
                    <td className="res-name">{policies.length ? policies.map((p) => <div key={p.id}>{p.title} · {fmtTokens(p.props.tokenLimit)} 토큰</div>) : <span className="muted">없음</span>}</td>
                    <td className="res-num">{tokens === null ? '-' : fmtTokens(tokens)}</td>
                    <td className="res-ops">
                      <OpBar ont={ont} target={o.id} compact max={2} />
                      <button className="btn-text" onClick={stop(() => onCenter(o.id))}>중심 이동</button>
                    </td>
                  </tr>
                );
                if (!open.has(o.id)) return [row];
                return [row, (
                  <tr key={`${o.id}:agents`} className="res-sub">
                    <td colSpan={10}>
                      <div className="res-links">
                        <span className="res-sub-title">사용 Geny {cnt(agents.length)}개</span>
                        {agents.map((a) => <button key={a.id} className={`link-btn ${selected === a.id ? 'on' : ''}`} onClick={() => onPick(a.id)}>{a.title}</button>)}
                      </div>
                    </td>
                  </tr>
                )];
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ── Geny 자원 ──

// Geny 별로 건이 따로 있는 자원(샌드박스 · 작업 공간 · 보관본 · 기억)
const INSTANCE_TYPES = [...(LT.hasResource?.to ?? []), ...(LT.storesIn?.to ?? [])];
const INSTANCE_LIMIT = 20;
const STATE_RANK: Record<UsageState, number> = { over: 0, near: 1, unlimited: 2, ok: 3, unknown: 4 };
const STATE_LABEL: Record<UsageState, string> = { over: '초과', near: '임박', ok: '정상', unlimited: '제한 없음', unknown: '확인 안 됨' };

interface InstRow { o: Obj; agent?: Obj; used: number | null; state: UsageState | null }
interface KindRow { o: Obj; gates: Obj[]; managed: number | null; insts: InstRow[] | null; metered: boolean; over: number; near: number; gaps: number }

function kindRows(w: World, gaps: Gaps): KindRow[] {
  const byType = new Map<string, Obj[]>();
  w.objects.forEach((o) => { const l = byType.get(o.type); if (l) l.push(o); else byType.set(o.type, [o]); });
  return w.ofType('ResourceKind').map((o) => {
    const type = typeof o.props.instanceType === 'string' ? o.props.instanceType : '';
    const objs = kindInstances(w, o);
    // 한도 · 사용량을 가진 타입만 초과 · 임박을 센다
    const metered = !!OT[type]?.props.some((p) => p.key === 'quotaMB');
    const insts = objs && objs.length && INSTANCE_TYPES.includes(type)
      ? objs.map((x): InstRow => ({
        o: x,
        agent: w.in(x.id, 'hasResource')[0] ?? w.in(x.id, 'storesIn')[0],
        used: num(metered ? x.props.usedMB : x.props.sizeMB),
        state: metered ? usageState(x) : null,
      })).sort((a, b) => (a.state ? STATE_RANK[a.state] : 9) - (b.state ? STATE_RANK[b.state] : 9) || (b.used ?? -1) - (a.used ?? -1))
      : null;
    return {
      o, insts, gates: w.out(o.id, 'gatedBy'), managed: objs ? objs.length : null,
      metered: !!insts && metered,
      over: insts ? insts.filter((x) => x.state === 'over').length : 0,
      near: insts ? insts.filter((x) => x.state === 'near').length : 0,
      gaps: gaps.touch.get(o.id)?.length ?? 0,
    };
  }).map((r, i) => ({ r, i })).sort((a, b) => b.r.gaps - a.r.gaps || a.i - b.i).map((x) => x.r);
}

const gateState = (a: Obj) => (a.props.exists === false ? '제품에 없음' : a.props.required ? '결재 필수' : '결재 안 함');

function GenyResTab({ ont, gaps, selected, onPick, onMade }: { ont: Ontology; gaps: Gaps; selected: string | null; onPick: Pick; onMade: Made }) {
  const w = ont.world;
  const all = useMemo(() => kindRows(w, gaps), [w, gaps]);
  // 샌드박스 · 작업 공간(한도가 있는 것) 먼저, 그다음 보관본 · 기억
  const inst = useMemo(() => all.filter((r) => r.insts).sort((a, b) => Number(b.metered) - Number(a.metered) || INSTANCE_TYPES.indexOf(String(a.o.props.instanceType)) - INSTANCE_TYPES.indexOf(String(b.o.props.instanceType))), [all]);
  const [kind, setKind] = useState<string | null>(null);
  const box = useRef<HTMLElement>(null);
  const show = (id: string) => { setKind(id); requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })); };
  return (
    <>
      <InstanceCard key={kind ?? ''} ont={ont} kinds={inst} kind={kind} onKind={setKind} box={box} selected={selected} onPick={onPick} />
      <ResourceCard ont={ont} all={all} selected={selected} onPick={onPick} onMade={onMade} onShow={show} />
    </>
  );
}

function InstanceCard({ ont, kinds, kind, onKind, box, selected, onPick }: { ont: Ontology; kinds: KindRow[]; kind: string | null; onKind: (id: string) => void; box: RefObject<HTMLElement | null>; selected: string | null; onPick: Pick }) {
  const [full, setFull] = useState(false);
  const r = kinds.find((x) => x.o.id === kind) ?? kinds[0];
  if (!r?.insts) return null;
  const shown = full ? r.insts : r.insts.slice(0, INSTANCE_LIMIT);
  return (
    <section className="card" ref={box} data-res="instances">
      <div className="card-head">
        <h3>Geny 별 자원</h3>
        <div className="res-head-actions">
          {r.metered ? <span className="res-states sm"><StateCount n={r.over} label="초과" tone="chip-bad" /><StateCount n={r.near} label="임박" tone="chip-warn" /></span> : null}
          <select className="res-select" aria-label="자원 종류" value={r.o.id} onChange={(e) => onKind(e.target.value)}>
            {kinds.map((k) => <option key={k.o.id} value={k.o.id}>{k.o.title} {cnt(k.insts!.length)}개</option>)}
          </select>
        </div>
      </div>
      <div className="res-table-wrap">
        <table className="table res-table res-inst">
          <thead>
            <tr>
              <th>Geny</th>
              {r.metered
                ? <><th className="res-num">사용량</th><th className="res-num">한도</th><th className="res-num">사용률</th><th>상태</th><th className="res-ops" /></>
                : <><th className="res-num">크기</th><th>상태</th></>}
            </tr>
          </thead>
          <tbody>
            {shown.map((x) => {
              const pct = x.state ? usagePct(x.o) : null;
              return (
                <tr key={x.o.id} data-id={x.o.id} className={`clickable ${selected === x.o.id ? 'row-on' : ''}`} onClick={(e) => onPick(x.o.id, e.currentTarget)}>
                  <td className="res-name"><b>{x.agent?.title ?? x.o.title}</b></td>
                  <td className="res-num">{fmtMB(x.used)}</td>
                  {r.metered ? (
                    <>
                      <td className="res-num">{x.state ? fmtValue(x.o.type, 'quotaMB', x.o.props.quotaMB) : '-'}</td>
                      <td className="res-num">{pct === null ? '-' : `${cnt(pct)}%`}</td>
                      <td>{x.state === 'over' ? <span className="chip chip-bad">초과</span> : x.state === 'near' ? <span className="chip chip-warn">임박</span> : x.state ? <span className={x.state === 'unknown' ? 'muted' : ''}>{STATE_LABEL[x.state]}</span> : '-'}</td>
                      <td className="res-ops"><OpBar ont={ont} target={x.o.id} ops={[opFor(x.o.type, 'update', { sets: 'quotaMB' })].filter((d) => !!d) as OpDef[]} compact max={1} /></td>
                    </>
                  ) : <td>{x.o.props.readOnly === true ? '읽기 전용' : <span className="muted">-</span>}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {r.insts.length > INSTANCE_LIMIT ? <button className="btn-text res-rest" onClick={() => setFull(!full)}>{full ? '접기' : `${cnt(r.insts.length - shown.length)}개 더 보기`}</button> : null}
    </section>
  );
}

function ResourceCard({ ont, all, selected, onPick, onMade, onShow }: { ont: Ontology; all: KindRow[]; selected: string | null; onPick: Pick; onMade: Made; onShow: (id: string) => void }) {
  const families = options('ResourceKind', 'family');
  const [family, setFamily] = useState('all');
  const rows = family === 'all' ? all : all.filter((r) => r.o.props.family === family);
  // 설치 기본 한도 · 사용자 최대를 정하는 자원 종류(기본 한도 변경의 대상)
  const limitKind = resPolicyKind(ont.world)?.id ?? null;
  return (
    <section className="card">
      <div className="card-head">
        <h3>자원 종류</h3>
        <div className="res-head-actions">
          <select className="res-select" aria-label="자원 계열" value={family} onChange={(e) => setFamily(e.target.value)}>
            <option value="all">전체 계열 {cnt(all.length)}종</option>
            {Object.entries(families).map(([k, label]) => <option key={k} value={k}>{label} {cnt(all.filter((r) => r.o.props.family === k).length)}종</option>)}
          </select>
          {limitKind ? <OpBar ont={ont} target={limitKind} compact max={1} /> : null}
        </div>
      </div>
      {rows.length === 0 ? <div className="muted res-empty">해당 항목이 없습니다.</div> : (
        <div className="res-table-wrap">
          <table className="table res-table" data-res="kinds">
            <thead>
              <tr>
                <th>자원 종류</th><th className="res-num">보완 항목</th><th>단위</th>
                <th className="res-num" title="관리 API 가 알려 준 설치 전체 건수">설치</th>
                <th className="res-num" title="이 화면에서 상세를 조회하는 Object 수">그래프</th>
                <th>한도</th><th>결재 대상 행위</th><th>변경 기록</th><th className="res-ops" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const { o } = r;
                const count = num(o.props.count);
                const limit = typeof o.props.limit === 'string' ? o.props.limit : '';
                const orphans = num(o.props.orphanCount) ?? 0;
                const outOver = num(o.props.overOut) ?? 0;
                const outNear = num(o.props.nearOut) ?? 0;
                // 모델 계열은 모델 탭에서 등록한다
                const registerOp = typeof o.props.instanceType === 'string' && !isModelKind(o) ? createOpFor(o.props.instanceType)?.id : undefined;
                return (
                  <tr key={o.id} data-id={o.id} className={`clickable ${selected === o.id ? 'row-on' : ''}`} onClick={(e) => onPick(o.id, e.currentTarget)}>
                    <td className="res-name"><b>{o.title}</b></td>
                    <td className="res-num"><GapCount n={r.gaps} /></td>
                    <td>{fmtValue(o.type, 'unit', o.props.unit)}</td>
                    <td className="res-num">
                      {count === null ? '-' : `${cnt(count)}개`}
                      {orphans > 0 ? <div className="muted sm">주인 없음 {cnt(orphans)}건</div> : null}
                    </td>
                    <td className="res-num">
                      {r.managed === null ? '-' : r.insts ? <button className="btn-text res-count" title="Geny 별 자원 보기" onClick={stop(() => onShow(o.id))}>{cnt(r.managed)}개</button> : `${cnt(r.managed)}개`}
                    </td>
                    <td className="res-wrap">
                      <div>{fmtValue(o.type, 'limitBy', o.props.limitBy)}</div>
                      {r.metered ? <div className="res-states sm"><StateCount n={r.over} label="초과" tone="chip-bad" /><StateCount n={r.near} label="임박" tone="chip-warn" /></div> : null}
                      {outOver || outNear ? <div className="res-states sm">그래프 밖 Geny<StateCount n={outOver} label="초과" tone="chip-bad" /><StateCount n={outNear} label="임박" tone="chip-warn" /></div> : null}
                      {limit ? <div className="res-clamp muted sm" title={limit}>{limit}</div> : null}
                    </td>
                    <td className="res-gates">
                      {r.gates.length ? r.gates.map((a) => (
                        <div key={a.id} className="res-gate">
                          <button className={`link-btn ${selected === a.id ? 'on' : ''}`} onClick={stop(() => onPick(a.id))}>{a.title}</button>
                          <span className="muted sm">{gateState(a)}</span>
                        </div>
                      )) : <span className="muted">대상 아님</span>}
                    </td>
                    <td>{fmtValue(o.type, 'changeLog', o.props.changeLog)}</td>
                    <td className="res-ops">
                      {registerOp || orphans > 0 ? (
                        <span className="mg-bar compact">
                          {registerOp ? <OpButton ont={ont} op={registerOp} label="등록" className="mg-op" onDone={onMade} /> : null}
                          {orphans > 0 ? <OpBar ont={ont} target={o.id} compact max={1} /> : null}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ── 인증 키 ──

const TARGET_PREVIEW = 2;

function KeyCard({ ont, gaps, selected, onPick }: { ont: Ontology; gaps: Gaps; selected: string | null; onPick: Pick }) {
  const w = ont.world;
  const rows = useMemo(() => w.ofType('AuthKey')
    .map((o, i) => ({ o, i, targets: w.out(o.id, 'authenticates'), gaps: gaps.touch.get(o.id)?.length ?? 0 }))
    .sort((a, b) => b.gaps - a.gaps || a.i - b.i), [w, gaps]);
  return (
    <section className="card">
      <div className="card-head">
        <h3>인증 토큰 · 키</h3>
      </div>
      {rows.length === 0 ? <div className="muted res-empty">해당 항목이 없습니다.</div> : (
        <div className="res-table-wrap">
          <table className="table res-table" data-res="keys">
            <thead><tr><th>이름</th><th className="res-num">보완 항목</th><th>단위</th><th>보관</th><th>수명</th><th>교체</th><th>발급 기록</th><th>인증 대상</th></tr></thead>
            <tbody>
              {rows.map(({ o, targets, gaps: n }) => {
                const v = (key: string) => fmtValue(o.type, key, o.props[key]);
                return (
                  <tr key={o.id} data-id={o.id} className={`clickable ${selected === o.id ? 'row-on' : ''}`} onClick={(e) => onPick(o.id, e.currentTarget)}>
                    <td className="res-name"><b>{o.title}</b></td>
                    <td className="res-num"><GapCount n={n} /></td>
                    <td>{v('unit')}</td>
                    <td className="res-name">
                      {v('storage')}
                      {o.props.adminReadable === true ? <span className="chip chip-bad">관리 API 원문 노출</span> : null}
                      {o.props.emptyOpen === true ? <span className="chip chip-bad">빈 값인 경우 무인증</span> : null}
                    </td>
                    <td className="res-name">{v('lifetime')}{o.props.ttl ? ` · ${o.props.ttl}` : ''}</td>
                    <td>{v('rotation')}</td>
                    <td>{v('issueLog')}</td>
                    <td className="res-name">{targets.length ? `${targets.slice(0, TARGET_PREVIEW).map((x) => x.title).join(', ')}${targets.length > TARGET_PREVIEW ? ` 외 ${targets.length - TARGET_PREVIEW}개` : ''}` : '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ── 금융권 요구 ──

interface FinRow { key: string; o?: Obj; action: boolean; via: Via; gaps: number }
const VIA_LABEL: Record<Via, string> = { admin: '관리 화면', deploy: '배포 값', none: '제품 보강 필요' };

/** 금융권 강화에 쓰는 운영 설정과 결재 대상 행위. 이 설치에 없는 것도 빼지 않고 「이 설치에 없음」 으로 둔다. 통제 공백 많은 순, 같으면 표의 순서. */
function finRows(w: World, gaps: Gaps): FinRow[] {
  return finControls(w)
    .map((r, i) => ({ key: r.key, action: r.action, o: r.obj, i, via: (!r.obj || r.obj.props.exists === false ? 'none' : r.action ? 'admin' : settingRef(r.obj).via) as Via, gaps: r.obj ? gaps.touch.get(r.obj.id)?.length ?? 0 : 0 }))
    .sort((a, b) => b.gaps - a.gaps || a.i - b.i);
}

function FinCard({ ont, gaps, selected, onPick }: { ont: Ontology; gaps: Gaps; selected: string | null; onPick: Pick }) {
  const w = ont.world;
  const rows = useMemo(() => finRows(w, gaps), [w, gaps]);
  return (
    <section className="card">
      <div className="card-head">
        <h3>금융권 요구</h3>
      </div>
      {rows.length === 0 ? <div className="muted res-empty">해당 항목이 없습니다.</div> : (
        <div className="res-table-wrap">
          <table className="table res-table" data-res="fin">
            <thead><tr><th>통제</th><th className="res-num">보완 항목</th><th>종류</th><th>적용 상태</th><th>변경 방법</th><th className="res-ops" /></tr></thead>
            <tbody>
              {rows.map(({ key, o, action, via, gaps: n }) => (o ? (
                <tr key={o.id} data-id={o.id} className={`clickable ${selected === o.id ? 'row-on' : ''}`} onClick={(e) => onPick(o.id, e.currentTarget)}>
                  <td className="res-name"><b>{o.title}</b></td>
                  <td className="res-num"><GapCount n={n} /></td>
                  <td>{OT[o.type].label}</td>
                  <td>{!action ? fmtSetting(o.props.value, String(o.props.key ?? '')) : o.props.exists === false ? '결재 행위 없음' : gateState(o)}</td>
                  <td className={via === 'admin' ? 'muted' : ''}>{VIA_LABEL[via]}</td>
                  <td className="res-ops"><OpBar ont={ont} target={o.id} compact max={1} /></td>
                </tr>
              ) : (
                <tr key={key} data-id={key}>
                  <td className="res-name"><b className="mono">{key}</b></td>
                  <td className="res-num" />
                  <td>{action ? OT.ApprovalAction.label : OT.Setting.label}</td>
                  <td className="muted">이 설치에 없음</td>
                  <td>{VIA_LABEL.none}</td>
                  <td className="res-ops" />
                </tr>
              )))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ── 화면 ──

export function ResourcePage({ ont, selected, onSelect, onCenter }: Props) {
  const { world: w, findings } = ont;
  const gaps = useMemo(() => indexGaps(findings), [findings]);
  const s = useMemo(() => summarize(w, findings), [w, findings]);
  const sel = selected && w.has(selected) ? selected : null;
  const [tab, setTab] = useState<Tab>(lastTab);
  const main = useRef<HTMLDivElement>(null);
  // 하위 탭을 바꾸면 위에서부터 보이고, 다른 탭 항목의 상세는 닫는다
  const choose = (t: Tab) => {
    if (t === tab) return;
    lastTab = t;
    setTab(t);
    onSelect(null);
    main.current?.scrollTo({ top: 0 });
  };
  // 상세가 열리면 본문 폭이 줄어 줄이 밀릴 수 있어, 누른 줄을 화면 안에 둔다
  const pick: Pick = (id, row) => {
    onSelect(id);
    if (row) requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
  };
  // 새 정책 · 모델 등록 뒤: 만든 항목의 상세를 연다(결재 대기면 결재 문서)
  const made: Made = (r) => {
    if (!r.ok) return;
    const id = r.change.state === 'pending' ? r.change.doc?.obj.id : r.change.target;
    if (id) onSelect(id);
  };
  const card = { ont, gaps, selected: sel, onPick: pick };
  return (
    <div className="res-shell">
      <div className="res-main" ref={main}>
        <div className={`page res-page res-console ${sel ? 'has-drawer' : ''}`}>
          <div className="res-subbar">
            <div className="seg res-subnav" role="tablist" aria-label="자원 구분">
              {TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => choose(k)}>{label}</button>)}
            </div>
          </div>
          {tab === 'summary' && <SummaryTab ont={ont} s={s} selected={sel} onPick={pick} />}
          {tab === 'geny' && <GenyResTab {...card} onMade={made} />}
          {tab === 'token' && (
            <>
              <TokenCard {...card} onMade={made} />
              <UsageCard ont={ont} selected={sel} onPick={pick} />
            </>
          )}
          {tab === 'model' && <ModelCard {...card} onCenter={onCenter} onMade={made} />}
          {tab === 'key' && <KeyCard {...card} />}
          {tab === 'fin' && <FinCard {...card} />}
        </div>
      </div>
      {sel && (
        <div className="drawer res-drawer">
          <Panel ont={ont} id={sel} onSelect={onSelect} onClose={() => onSelect(null)} onRecenter={onCenter} />
        </div>
      )}
    </div>
  );
}
