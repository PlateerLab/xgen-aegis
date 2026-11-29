// 사용자별 관리 화면: 보기 전환(사용자 · 결재함) → 사용자 목록(검색 · 정렬) · 보드(자산 · 권한 · 결재 · 통제 공백) · 상세.
// 보드의 숫자는 모두 world · findings 에서 계산한다(조작하면 다시 계산된다). 항목을 누르면 상세가 그 항목으로 바뀌고 지나온 경로가 위에 남는다.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Tone } from '../model/describe';
import { agentGaps, agentsFor, modelOf } from '../model/lineage';
import { REGISTER_BY_TYPE, opById, opsFor, presetFor, requestsOf, type OpDef } from '../model/manage';
import { KIND_LABEL, SEVERITY_LABEL, type Finding } from '../model/rules';
import { OT, fmtTokens, fmtValue } from '../model/schema';
import { personQuota } from '../model/tokenJudge';
import { RESULT_LABEL, exceptionsOf, judgeUser, modelAccess, type JudgeResult } from '../model/toolJudge';
import type { Obj, World } from '../model/world';
import { Inbox, OpBar, OpButton } from '../ui/ManageKit';
import { Panel } from '../ui/Panel';
import type { Ontology } from '../useOntology';
import '../desk.css';

interface Props {
  ont: Ontology;
  view: 'users' | 'inbox';
  onView: (v: 'users' | 'inbox') => void;
  user: string | null;
  onUser: (id: string) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onCenter: (id: string) => void;     // 온톨로지 맵의 사용자별 탐색으로 가서 중심 이동
}

type Touch = Map<string, Finding[]>;

const KO = new Intl.Collator('ko', { numeric: true });
const cnt = (n: number) => n.toLocaleString('ko-KR');
const SEV = { high: 0, mid: 1, low: 2 } as const;
const EMPTY = '해당 항목이 없습니다.';
const ROW_PREVIEW = 6;
const GAP_PREVIEW = 5;
// 경로 줄에는 사용자와 끝의 두 칸만 보이고 그 앞은 수로 접는다(보드 폭이 520px 안팎이다)
const CRUMB_TAIL = 2;

/** 통제 공백 색인: 기준(anchor)이거나 대상(affected)인 Object 별. */
function indexGaps(findings: Finding[]): Touch {
  const touch: Touch = new Map();
  findings.forEach((f) => {
    new Set(f.anchor ? [...f.affected, f.anchor] : f.affected).forEach((id) => {
      const list = touch.get(id);
      if (list) list.push(f);
      else touch.set(id, [f]);
    });
  });
  return touch;
}

/** 사용자의 통제 공백: 그 사용자와 그 사용자가 소유한 Object 에 닿는 것(중복 제거, 심각한 순). */
function gapsOf(w: World, touch: Touch, personId: string): Finding[] {
  const seen = new Set<Finding>();
  [personId, ...w.out(personId, 'owns').map((x) => x.id)].forEach((id) => touch.get(id)?.forEach((f) => seen.add(f)));
  return [...seen].sort((a, b) => SEV[a.severity] - SEV[b.severity]);
}

// ── 자산 ──

const SHARED_TYPES: [string, string, string][] = [['db', 'DB 연결', 'DbConnection'], ['kb', '지식 컬렉션', 'Collection'], ['store', '파일 저장소', 'FileStore'], ['mcp', 'MCP 서버', 'McpServer'], ['api', 'API 도구', 'ApiTool'], ['ssh', 'SSH 서버', 'SshServer']];

/** 사용자의 자산을 종류별로 모은 것. 목록의 자산 수와 보드의 자산 카드가 이 하나를 쓴다. */
interface AssetSets {
  agents: Obj[];
  others: { agent: Obj; relation: string }[];
  apps: Obj[];
  exposures: { route: Obj; target: Obj }[];
  /** SHARED_TYPES 순: 소유한 것과 역할 · 부서로 공유받은 것 */
  shared: { own: Obj[]; given: Obj[] }[];
  jobs: Obj[];
}

function assetSets(w: World, userId: string): AssetSets {
  const owned = w.out(userId, 'owns');
  const ownedIds = new Set(owned.map((x) => x.id));
  const agents = owned.filter((x) => x.type === 'Agent');
  const apps = agents.flatMap((a) => w.in(a.id, 'builtBy'));
  // 이 사용자의 역할 · 부서에 공유된 자산
  const sharedIn = new Map<string, Obj>();
  [...w.out(userId, 'hasRole'), ...w.out(userId, 'memberOf')].forEach((h) => w.in(h.id, 'sharedWith').forEach((x) => { if (!ownedIds.has(x.id)) sharedIn.set(x.id, x); }));
  const jobs = new Map<string, Obj>();
  owned.forEach((x) => { if (x.type === 'Schedule') jobs.set(x.id, x); });
  agents.forEach((a) => w.in(a.id, 'triggers').forEach((x) => jobs.set(x.id, x)));
  return {
    agents,
    others: agentsFor(w, userId).filter((x) => !ownedIds.has(x.id)).map((x) => ({ agent: w.get(x.id)!, relation: x.relation })),
    apps,
    exposures: [...agents, ...apps].flatMap((t) => w.in(t.id, 'exposes').map((e) => ({ route: e, target: t }))),
    shared: SHARED_TYPES.map(([, , type]) => ({ own: owned.filter((x) => x.type === type), given: [...sharedIn.values()].filter((x) => x.type === type) })),
    jobs: [...jobs.values()],
  };
}

const assetCount = (s: AssetSets) =>
  s.agents.length + s.others.length + s.apps.length + s.exposures.length + s.shared.reduce((n, x) => n + x.own.length + x.given.length, 0) + s.jobs.length;

interface AssetRow {
  key: string;
  /** 조작 대상 */
  id: string;
  title: string;
  sub: string;
  chips: { text: string; tone: Tone }[];
  gaps: number;
  /** 줄을 누르면 상세에 열리는 항목(없으면 id). 외부 노출 경로는 경로를 연다 */
  open?: string;
  /** 먼저 낼 조작 id */
  first?: string[];
  /** 이 조작만 낸다 */
  only?: string[];
}
interface AssetKind { key: string; label: string; rows: AssetRow[]; /** 이 종류의 자산을 새로 등록하는 조작 id */ register?: string }

const AGENT_FIRST = ['agent.share.add', 'agent.suspend', 'agent.resume'];
const EXPOSE_OPS: Record<string, string[]> = {
  Agent: ['agent.expose.stop', 'agent.key.rotate', 'tool.deploy.allow'],
  AgentApp: ['app.api.set', 'app.share.set', 'app.key.rotate'],
};
const isOriginal = (a: Obj) => !a.props.variant || a.props.variant === 'original';
// 요약 칩의 통제 공백 수는 줄의 통제 공백 열에 따로 보인다
const GAP_CHIP = /^공백 \d/;

function assetKinds(ont: Ontology, touch: Touch, userId: string): AssetKind[] {
  const { world: w, findings, summaries } = ont;
  const s = assetSets(w, userId);
  const sub = (o: Obj) => summaries.get(o.id)?.sub ?? '';
  const gapCount = (id: string) => touch.get(id)?.length ?? 0;
  const byGaps = (a: AssetRow, b: AssetRow) => b.gaps - a.gaps || KO.compare(a.title, b.title);

  const agentRow = (a: Obj, relation: string): AssetRow => {
    const model = modelOf(w, a.id);
    const owner = relation ? w.in(a.id, 'owns').find((p) => p.type === 'Person') : undefined;
    const runs = a.props.runs90d;
    // 배포 단계 다음에 공유 여부(소유 Geny) 또는 맨 앞에 받은 경로(공유받은 Geny)
    const [stage, ...rest] = (summaries.get(a.id)?.chips ?? []).filter((c) => !GAP_CHIP.test(c.text));
    const mark: AssetRow['chips'] = relation ? [{ text: relation, tone: 'info' }] : a.props.shared === true ? [{ text: '공유', tone: 'info' }] : [];
    return {
      key: a.id, id: a.id, title: a.title,
      sub: [owner ? `소유자 ${owner.title}` : '', model ? `모델 ${String(model.props.modelId || model.title)}` : '모델 없음', typeof runs === 'number' ? `90일 실행 ${cnt(runs)}회` : ''].filter(Boolean).join(' · '),
      chips: relation ? [...mark, ...(stage ? [stage] : [])] : [...(stage ? [stage] : []), ...mark, ...rest.slice(0, 1)],
      gaps: agentGaps(w, findings, a.id).length,
      first: AGENT_FIRST,
    };
  };
  const plainRow = (o: Obj, shared = false): AssetRow => ({
    key: o.id, id: o.id, title: o.title, sub: sub(o), chips: shared ? [{ text: '공유', tone: 'info' }] : [], gaps: gapCount(o.id),
  });

  // 원본 먼저, 그 안에서 통제 공백 많은 순(순위 값은 정렬 전에 한 번만 정한다)
  const mine = s.agents.map((a) => ({ row: agentRow(a, ''), copy: isOriginal(a) ? 0 : 1 })).sort((a, b) => a.copy - b.copy || byGaps(a.row, b.row)).map((x) => x.row);
  const exposures = s.exposures.map(({ route: e, target: t }): AssetRow => ({
    // 경로의 만료 · 요청 한도는 그 경로를 쓰는 에이전트 전체에 걸리는 설치 전체 값이다
    key: `${e.id}|${t.id}`, id: t.id, title: `${e.title} · ${t.title}`, sub: sub(e), chips: [{ text: '설치 전체 값', tone: 'muted' }], gaps: gapCount(e.id), only: EXPOSE_OPS[t.type], open: e.id,
  })).sort(byGaps);

  return [
    { key: 'own', label: '소유 Geny', rows: mine },
    { key: 'shared', label: '공유받은 Geny', rows: s.others.map((x) => agentRow(x.agent, x.relation)).sort(byGaps) },
    { key: 'app', label: '앱', rows: s.apps.map((x) => plainRow(x)).sort(byGaps) },
    { key: 'exposure', label: '외부 노출 경로', rows: exposures },
    ...SHARED_TYPES.map(([key, label, type], i) => ({
      key, label, register: REGISTER_BY_TYPE[type],
      rows: [...s.shared[i].own.map((x) => plainRow(x)), ...s.shared[i].given.map((x) => plainRow(x, true))].sort(byGaps),
    })),
    { key: 'job', label: '예약 작업', rows: s.jobs.map((x) => plainRow(x)).sort(byGaps) },
  ];
}

// ── 사용자 목록 ──

interface UserRow { p: Obj; genies: number; assets: number; gaps: number }
type UserSort = 'gaps' | 'assets' | 'name';
const USER_SORTS: [UserSort, string][] = [['gaps', '통제 공백 많은 순'], ['assets', '자산 많은 순'], ['name', '이름순']];
const byName = (a: UserRow, b: UserRow) => KO.compare(a.p.title, b.p.title);
const USER_ORDER: Record<UserSort, (a: UserRow, b: UserRow) => number> = {
  gaps: (a, b) => b.gaps - a.gaps || b.assets - a.assets || byName(a, b),
  assets: (a, b) => b.assets - a.assets || b.gaps - a.gaps || byName(a, b),
  name: byName,
};

/** 사용자마다의 수(소유 Geny · 자산 카드의 자산 합계 · 통제 공백). */
function userRows(w: World, touch: Touch): UserRow[] {
  return w.ofType('Person').map((p) => {
    const s = assetSets(w, p.id);
    return { p, genies: s.agents.length, assets: assetCount(s), gaps: gapsOf(w, touch, p.id).length };
  });
}

/** 자산 · 예외 한 줄: 이름과 요약 · 상태 · 통제 공백 수 · 조작(첫 조작만 보이고 나머지는 더 보기). */
function AssetLine({ ont, row, actor, state, on, onSelect }: { ont: Ontology; row: AssetRow; actor: string; state: boolean; on: boolean; onSelect: (id: string) => void }) {
  const w = ont.world;
  const ops = useMemo(() => {
    const all = opsFor(w, row.id, actor);
    const pick = (ids: string[]) => ids.map((k) => all.find((d) => d.id === k)).filter((d): d is OpDef => !!d);
    if (row.only) return pick(row.only);
    return row.first ? [...pick(row.first), ...all.filter((d) => !row.first!.includes(d.id))] : all;
  }, [w, row, actor]);
  return (
    <tr className={`clickable ${on ? 'row-on' : ''}`} data-row={row.key} onClick={() => onSelect(row.open ?? row.id)}>
      <td>
        <button type="button" className="link-btn" title={row.sub ? `${row.title}
${row.sub}` : row.title}>{row.title}</button>
      </td>
      {state ? <td className="desk-state">{row.chips.length ? row.chips.map((c, i) => <Fragment key={c.text}>{i ? ' · ' : ''}<span>{c.text}</span></Fragment>) : '-'}</td> : null}
      <td className={`num ${row.gaps ? '' : 'zero'}`}>{cnt(row.gaps)}</td>
      <td className="desk-act"><OpBar ont={ont} target={row.id} ops={ops} actor={actor} compact max={0} moreLabel="조작" /></td>
    </tr>
  );
}

/** 펼침 줄: 미리 보는 줄 수를 넘는 표 아래에 둔다. */
function More({ total, all, onToggle, preview = ROW_PREVIEW, unit = '개' }: { total: number; all: boolean; onToggle: () => void; preview?: number; unit?: string }) {
  if (total <= preview) return null;
  return <button type="button" className="btn-text desk-more" onClick={onToggle}>{all ? '접기' : `나머지 ${cnt(total - preview)}${unit} 보기`}</button>;
}

/** 자산 · 예외 표: 몇 줄만 먼저 보이고 나머지는 펼친다. 상태가 있는 줄이 없으면 상태 열을 뺀다. */
function Lines({ ont, rows, actor, selected, onSelect }: { ont: Ontology; rows: AssetRow[]; actor: string; selected: string | null; onSelect: (id: string) => void }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <div className="muted sm desk-empty">{EMPTY}</div>;
  const state = rows.some((r) => r.chips.length > 0);
  return (
    <>
      <table className="table desk-table">
        <thead>
          <tr>
            <th>이름</th>
            {state ? <th className="desk-col-state">상태</th> : null}
            <th className="num desk-col-gap">통제 공백</th>
            <th className="desk-col-act">조작</th>
          </tr>
        </thead>
        <tbody>
          {(all ? rows : rows.slice(0, ROW_PREVIEW)).map((r) => <AssetLine key={r.key} ont={ont} row={r} actor={actor} state={state} on={selected === (r.open ?? r.id)} onSelect={onSelect} />)}
        </tbody>
      </table>
      <More total={rows.length} all={all} onToggle={() => setAll(!all)} />
    </>
  );
}

function AssetCard({ ont, kinds, actor, selected, onSelect }: { ont: Ontology; kinds: AssetKind[]; actor: string; selected: string | null; onSelect: (id: string) => void }) {
  // 고르지 않았으면 건수가 있는 첫 종류
  const [picked, setPicked] = useState<string | null>(null);
  const cur = kinds.find((k) => k.key === picked) ?? kinds.find((k) => k.rows.length > 0) ?? kinds[0];
  const total = kinds.reduce((n, k) => n + k.rows.length, 0);
  return (
    <section className="desk-card" data-card="assets">
      <div className="desk-card-head">
        <h3>자산 <span className="desk-n">{cnt(total)}</span></h3>
        {cur.register ? <span className="desk-sub-act"><OpButton key={cur.register} ont={ont} op={cur.register} actor={actor} preset={{ owner: actor }} /></span> : null}
      </div>
      <div className="desk-kinds" role="tablist">
        {kinds.filter((k) => k.rows.length || k.key === cur.key).map((k) => (
          <button key={k.key} type="button" role="tab" aria-selected={k.key === cur.key} data-kind={k.key} className={`desk-kind ${k.key === cur.key ? 'on' : ''} ${k.rows.length ? '' : 'zero'}`} onClick={() => setPicked(k.key)}>
            {k.label}<b>{cnt(k.rows.length)}</b>
          </button>
        ))}
      </div>
      <Lines key={cur.key} ont={ont} rows={cur.rows} actor={actor} selected={selected} onSelect={onSelect} />
    </section>
  );
}

// ── 권한 ──

// 색은 위반이 통과된 것에만 둔다
const JUDGE_TONE: Record<JudgeResult, string> = { off: 'muted', pass: '', violation: 'tone-warn', blocked: '' };
// 막힌 것 먼저
const JUDGE_RANK: Record<JudgeResult, number> = { blocked: 0, violation: 1, pass: 2, off: 3 };
// 값의 괄호 설명은 뺀다
const short = (text: string) => text.replace(/\(.*\)$/, '');
const modelName = (m: Obj) => String(m.props.modelId || m.title);

function rights(ont: Ontology, touch: Touch, userId: string) {
  const { world: w, summaries } = ont;
  const bundles = w.ofType('ToolBundle').map((b) => ({ b, j: judgeUser(w, userId, b.id) })).sort((x, y) => JUDGE_RANK[x.j.result] - JUDGE_RANK[y.j.result]);
  const tally: Record<JudgeResult, number> = { off: 0, pass: 0, violation: 0, blocked: 0 };
  bundles.forEach(({ j }) => { tally[j.result] += 1; });
  const exceptions = exceptionsOf(w, userId).map((x): AssetRow => ({
    key: x.id, id: x.id, title: x.title, sub: summaries.get(x.id)?.sub ?? '', chips: [], gaps: touch.get(x.id)?.length ?? 0,
  }));
  // 이 사용자의 Geny 가 쓰는 모델
  const own = new Map<string, number>();
  w.out(userId, 'owns').forEach((a) => {
    const m = a.type === 'Agent' ? modelOf(w, a.id) : undefined;
    if (m) own.set(m.id, (own.get(m.id) ?? 0) + 1);
  });
  // 사용 불가 먼저, 그다음 이 사용자의 Geny 가 많이 쓰는 순
  const models = w.ofType('LlmModel').filter((m) => w.in(m.id, 'uses').length > 0)
    .map((m) => ({ m, name: modelName(m), access: modelAccess(w, userId, m.id), own: own.get(m.id) ?? 0 }))
    .sort((x, y) => Number(x.access.allowed) - Number(y.access.allowed) || y.own - x.own || KO.compare(x.name, y.name));
  return { roles: w.out(userId, 'hasRole'), bundles, tally, exceptions, quota: personQuota(w, userId), models };
}

function RightsCard({ ont, touch, user, selected, onSelect }: { ont: Ontology; touch: Touch; user: Obj; selected: string | null; onSelect: (id: string) => void }) {
  const r = useMemo(() => rights(ont, touch, user.id), [ont, touch, user.id]);
  const [allTools, setAllTools] = useState(false);
  const [allModels, setAllModels] = useState(false);
  const quotaOp = opById('quota.create');
  const grantOp = opById('tool.exception.grant');
  const row = (id: string) => ({ className: `clickable ${selected === id ? 'row-on' : ''}`, onClick: () => onSelect(id) });
  return (
    <section className="desk-card" data-card="rights">
      <div className="desk-card-head"><h3>권한</h3></div>

      <div className="desk-sub">역할 <span className="desk-n">{cnt(r.roles.length)}</span><span className="desk-sub-act"><OpButton ont={ont} op="role.create" actor={user.id} /></span></div>
      {r.roles.length ? (
        <table className="table desk-table">
          <thead><tr><th>역할</th><th style={{ width: '40%' }}>적용 방식</th></tr></thead>
          <tbody>
            {r.roles.map((x) => (
              <tr key={x.id} {...row(x.id)}>
                <td><button type="button" className="link-btn" title={x.title}>{x.title}</button></td>
                <td>{short(fmtValue('Role', 'toolMode', x.props.toolMode ?? 'unset'))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <div className="muted sm desk-empty">{EMPTY}</div>}

      <div className="desk-sub">
        도구 묶음 <span className="desk-n">{cnt(r.bundles.length)}</span>
        {grantOp ? <span className="desk-sub-act"><OpButton ont={ont} op={grantOp} actor={user.id} preset={presetFor(grantOp, user)} /></span> : null}
      </div>
      {r.bundles.length ? (
        <table className="table desk-table">
          <thead><tr><th style={{ width: '34%' }}>도구 묶음</th><th style={{ width: '20%' }}>판정 결과</th><th>사유</th></tr></thead>
          <tbody>
            {(allTools ? r.bundles : r.bundles.slice(0, ROW_PREVIEW)).map(({ b, j }) => (
              <tr key={b.id} {...row(b.id)}>
                <td><button type="button" className="link-btn" title={b.title}>{b.title}</button></td>
                <td className={JUDGE_TONE[j.result]}>{RESULT_LABEL[j.result]}</td>
                <td className="desk-reason">{j.step ? `${j.step}단계 · ` : ''}{j.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <div className="muted sm desk-empty">{EMPTY}</div>}
      <More total={r.bundles.length} all={allTools} onToggle={() => setAllTools(!allTools)} />
      {r.exceptions.length > 0 && (
        <>
          <div className="desk-sub minor">워크플로 예외 <span className="desk-n">{cnt(r.exceptions.length)}</span></div>
          <Lines ont={ont} rows={r.exceptions} actor={user.id} selected={selected} onSelect={onSelect} />
        </>
      )}

      <div className="desk-sub">
        토큰 한도
        {quotaOp ? <span className="desk-sub-act"><OpButton ont={ont} op={quotaOp} actor={user.id} preset={presetFor(quotaOp, user)} label="새 정책" /></span> : null}
      </div>
      {r.quota.length ? (
        <table className="table desk-table">
          <thead><tr><th>적용 정책</th><th className="num">한도</th><th className="num">사용량</th><th className="num">남은 한도</th></tr></thead>
          <tbody>
            {r.quota.map((b) => (
              <Fragment key={b.label}>
                <tr className="desk-group">
                  <td colSpan={4}>
                    <b>{b.label}</b>
                    {b.group ? <span className="muted"> · {fmtValue('TokenQuotaPolicy', 'targetType', b.group)} 정책</span> : <span className="tone-warn"> · 지배하는 정책 없음</span>}
                  </td>
                </tr>
                {b.rows.map((q) => (
                  <tr key={q.policy.id} {...row(q.policy.id)}>
                    <td><button type="button" className="link-btn" title={q.policy.title}>{q.policy.title}</button></td>
                    <td className="num">{fmtTokens(q.limit)}</td>
                    <td className="num">{fmtTokens(q.used)}</td>
                    <td className={`num ${q.remaining <= 0 ? (q.onExceed === 'block' ? 'tone-bad' : 'tone-warn') : ''}`}>{fmtTokens(q.remaining)}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      ) : <div className="muted sm desk-empty">{EMPTY}</div>}

      <div className="desk-sub">
        모델 <span className="desk-n">{cnt(r.models.length)}</span>
      </div>
      {r.models.length ? (
        <table className="table desk-table">
          <thead><tr><th style={{ width: '40%' }}>모델</th><th style={{ width: '20%' }}>사용 여부</th><th>사유</th></tr></thead>
          <tbody>
            {(allModels ? r.models : r.models.slice(0, ROW_PREVIEW)).map(({ m, name, access }) => (
              <tr key={m.id} {...row(m.id)}>
                <td><button type="button" className="link-btn" title={name}>{name}</button></td>
                <td>{access.allowed ? '사용 가능' : '사용 불가'}</td>
                <td className="desk-reason">{access.reason}{m.props.network === 'external' ? ` · ${fmtValue('LlmModel', 'network', m.props.network)}` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <div className="muted sm desk-empty">{EMPTY}</div>}
      <More total={r.models.length} all={allModels} onToggle={() => setAllModels(!allModels)} />
    </section>
  );
}

// ── 결재 · 통제 공백 ──

function RequestCard({ ont, userId, selected, onSelect }: { ont: Ontology; userId: string; selected: string | null; onSelect: (id: string) => void }) {
  const w = ont.world;
  const req = useMemo(() => {
    const r = requestsOf(w, userId);
    return { asked: new Set(r.asked.map((x) => x.id)), toDecide: new Set(r.toDecide.map((x) => x.id)) };
  }, [w, userId]);
  const asked = useCallback((r: Obj) => req.asked.has(r.id), [req]);
  const toDecide = useCallback((r: Obj) => req.toDecide.has(r.id), [req]);
  return (
    <section className="desk-card" data-card="requests">
      <div className="desk-card-head"><h3>결재</h3></div>
      <div className="desk-sub">결재할 차례 <span className="desk-n">{cnt(req.toDecide.size)}</span></div>
      <Inbox ont={ont} selected={selected} onSelect={onSelect} filter={toDecide} columns="brief" empty={EMPTY} person={userId} />
      <div className="desk-sub">요청한 결재 <span className="desk-n">{cnt(req.asked.size)}</span></div>
      <Inbox ont={ont} selected={selected} onSelect={onSelect} filter={asked} columns="brief" empty={EMPTY} person={userId} />
    </section>
  );
}

// 색은 심각도 높음에만 둔다
const SEV_CLASS: Record<Finding['severity'], string> = { high: 'desk-sev-high', mid: '', low: 'muted' };

function GapCard({ w, gaps, userId, selected, onSelect }: { w: World; gaps: Finding[]; userId: string; selected: string | null; onSelect: (id: string) => void }) {
  const [all, setAll] = useState(false);
  return (
    <section className="desk-card" data-card="gaps">
      <div className="desk-card-head">
        <h3>통제 공백 <span className="desk-n">{cnt(gaps.length)}</span></h3>
      </div>
      {gaps.length ? (
        <table className="table desk-table">
          <thead><tr><th className="desk-col-sev">심각도</th><th>내용</th><th className="desk-col-kind">분류</th></tr></thead>
          <tbody>
            {(all ? gaps : gaps.slice(0, GAP_PREVIEW)).map((f) => {
              // 기준이 되는 통제(결재 대상 행위 · 설정 · 정책)가 있으면 그 상세를 연다
              const open = f.anchor && f.anchor !== userId && w.has(f.anchor) ? f.anchor : null;
              return (
                <tr key={f.id} data-gap={f.id} title={f.fix} className={open ? `clickable ${selected === open ? 'row-on' : ''}` : ''} onClick={open ? () => onSelect(open) : undefined}>
                  <td className={SEV_CLASS[f.severity]}>{SEVERITY_LABEL[f.severity]}</td>
                  <td>
                    <div className="desk-gap-title">{open ? <button type="button" className="link-btn">{f.title}</button> : f.title}</div>
                  </td>
                  <td>{KIND_LABEL[f.kind]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <div className="muted sm desk-empty">{EMPTY}</div>}
      <More total={gaps.length} all={all} onToggle={() => setAll(!all)} preview={GAP_PREVIEW} unit="건" />
    </section>
  );
}

// ── 보드 ──

/** 사용자 한 명의 자산 · 권한 · 결재 · 통제 공백. 사용자를 바꾸면 고른 종류 · 펼침을 처음으로 돌린다(부르는 쪽이 key 로). */
function Board({ ont, touch, user, row, selected, onSelect }: { ont: Ontology; touch: Touch; user: Obj; row: UserRow | undefined; selected: string | null; onSelect: (id: string | null) => void }) {
  const w = ont.world;
  const kinds = useMemo(() => assetKinds(ont, touch, user.id), [ont, touch, user.id]);
  const gaps = useMemo(() => gapsOf(w, touch, user.id), [w, touch, user.id]);
  const dept = typeof user.props.department === 'string' ? user.props.department : '';
  const facts = [
    user.props.status ? fmtValue('Person', 'status', user.props.status) : '',
    user.props.isSuperuser === true ? '슈퍼유저' : '',
    dept,
    `Geny ${cnt(row?.genies ?? 0)}개`,
    `통제 공백 ${cnt(gaps.length)}건`,
  ].filter(Boolean);
  return (
    <div className="desk-scroll" data-desk="board">
      <section className="desk-card desk-head" data-card="user">
        <div className="desk-head-id">
          <button type="button" className="link-btn desk-head-name" onClick={() => onSelect(null)}>{user.title}</button>
          <div className="desk-head-sum">{facts.join(' · ')}</div>
        </div>
        <div className="desk-head-ops">
          <OpBar ont={ont} target={user.id} actor={user.id} compact max={1} />
        </div>
      </section>
      <AssetCard ont={ont} kinds={kinds} actor={user.id} selected={selected} onSelect={onSelect} />
      <RightsCard ont={ont} touch={touch} user={user} selected={selected} onSelect={onSelect} />
      <RequestCard ont={ont} userId={user.id} selected={selected} onSelect={onSelect} />
      <GapCard w={w} gaps={gaps} userId={user.id} selected={selected} onSelect={onSelect} />
    </div>
  );
}

/** 지나온 경로: 고른 항목이 경로에 있으면 거기까지 줄이고, 없으면 끝에 붙인다. */
function nextTrail(trail: string[], selected: string | null, user: string | null): string[] {
  if (!selected || selected === user) return [];
  const i = trail.indexOf(selected);
  return i >= 0 ? trail.slice(0, i + 1) : [...trail, selected];
}

export function DeskPage({ ont, view, onView, user, onUser, selected, onSelect, onCenter }: Props) {
  const w = ont.world;
  const touch = useMemo(() => indexGaps(ont.findings), [ont.findings]);
  // 사용자마다의 수는 그래프 · 통제 공백이 바뀔 때 한 번만 계산한다
  const rows = useMemo(() => userRows(w, touch), [w, touch]);
  const [sort, setSort] = useState<UserSort>('gaps');
  const [query, setQuery] = useState('');
  const sorted = useMemo(() => [...rows].sort(USER_ORDER[sort]), [rows, sort]);
  const text = query.trim().toLowerCase();
  const listed = text ? sorted.filter((r) => r.p.title.toLowerCase().includes(text) || r.p.id.toLowerCase().includes(text)) : sorted;
  const waiting = useMemo(() => w.ofType('ApprovalRequest').filter((r) => r.props.status === 'pending').length, [w]);

  // 주소 없이 들어오거나 고른 사용자가 그래프에 없으면 목록의 첫 사용자를 고른다
  const first = sorted[0]?.p.id;
  useEffect(() => {
    if (view === 'users' && first && (!user || !w.has(user))) onUser(first);
  }, [view, user, first, w]); // eslint-disable-line react-hooks/exhaustive-deps

  // 지나온 경로. 사용자를 바꾸면 비우고, 고른 항목이 바뀌면(보드 · 상세 · 뒤로 가기) 맞춘다
  const [nav, setNav] = useState(() => ({ user, selected, trail: nextTrail([], selected, user) }));
  let trail = nav.trail;
  if (nav.user !== user || nav.selected !== selected) {
    trail = nextTrail(nav.user === user ? nav.trail : [], selected, user);
    setNav({ user, selected, trail });
  }
  const crumbs = trail.map((id) => w.get(id)).filter((o): o is Obj => !!o);
  const hidden = Math.max(0, crumbs.length - CRUMB_TAIL);

  // 고른 사용자가 목록 밖에 있으면 보이는 자리로 넘긴다
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }); }, [user, view, sort]);

  const person = user ? w.get(user) : undefined;
  const detail = view === 'users' ? selected ?? person?.id ?? null : selected;
  return (
    <div className="mg-desk">
      <div className="mg-desk-bar">
        <div className="seg">
          <button className={view === 'users' ? 'on' : ''} onClick={() => onView('users')}>사용자 {cnt(rows.length)}</button>
          <button className={view === 'inbox' ? 'on' : ''} onClick={() => onView('inbox')}>결재함 {cnt(waiting)}</button>
        </div>
        {view === 'inbox' ? (
          <span className="desk-bar-act">
            <OpButton ont={ont} op="line.create" actor={null} onDone={(r) => { if (r.ok && r.change.target) onSelect(r.change.target); }} />
            <OpButton ont={ont} op="form.create" actor={null} onDone={(r) => { if (r.ok && r.change.target) onSelect(r.change.target); }} />
          </span>
        ) : null}
      </div>
      <div className="mg-desk-body">
        {view === 'users' ? (
          <>
            <div className="mg-desk-list desk-list" data-desk="users">
              <div className="desk-list-tools">
                <input className="search full" value={query} placeholder="사용자 검색" aria-label="사용자 검색" onChange={(e) => setQuery(e.target.value)} />
                <select className="desk-sort" value={sort} aria-label="정렬" onChange={(e) => setSort(e.target.value as UserSort)}>
                  {USER_SORTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div className="desk-list-items">
                {listed.length ? listed.map((r) => (
                  <button key={r.p.id} ref={user === r.p.id ? active : undefined} className={`ex-item ${user === r.p.id ? 'on' : ''}`} data-user={r.p.id} onClick={() => onUser(r.p.id)}>
                    <span className="ex-item-title"><span className="desk-ellipsis">{r.p.title}</span>{r.p.props.isSuperuser === true ? <span className="desk-tag">슈퍼유저</span> : null}</span>
                    <span className="ex-item-meta">{sort === 'assets' ? `자산 ${cnt(r.assets)}` : `Geny ${cnt(r.genies)}`} · 통제 공백 {cnt(r.gaps)}</span>
                  </button>
                )) : <div className="muted sm desk-empty">{EMPTY}</div>}
              </div>
            </div>
            <div className="desk-board">
              {person ? (
                <>
                  <div className="desk-trail" data-desk="trail">
                    <div className="ex-crumbs">
                      <button type="button" className="crumb-btn root" onClick={() => onSelect(null)}>{person.title}</button>
                      {hidden > 0 ? <><span className="crumb-sep">›</span><span className="muted sm">외 {cnt(hidden)}개</span></> : null}
                      {crumbs.slice(hidden).map((o) => (
                        <Fragment key={o.id}>
                          <span className="crumb-sep">›</span>
                          <button type="button" className={`crumb-btn desk-crumb ${o.id === selected ? 'on' : ''}`} title={`${OT[o.type].label} · ${o.title}`} onClick={() => onSelect(o.id)}>
                            <span className="desk-ellipsis">{o.title}</span>
                          </button>
                        </Fragment>
                      ))}
                    </div>
                    <button type="button" className="btn small" disabled={!crumbs.length} onClick={() => onSelect(crumbs[crumbs.length - 2]?.id ?? null)}>이전 단계</button>
                  </div>
                  <Board key={person.id} ont={ont} touch={touch} user={person} row={rows.find((r) => r.p.id === person.id)} selected={selected} onSelect={onSelect} />
                </>
              ) : <div className="desk-card muted sm">{EMPTY}</div>}
            </div>
          </>
        ) : (
          <div className="mg-desk-main">
            <Inbox ont={ont} selected={selected} onSelect={onSelect} columns="full" />
          </div>
        )}
        {detail && w.has(detail) && (
          <div className="mg-desk-side">
            <Panel ont={ont} id={detail} actor={view === 'users' ? person?.id : undefined} onSelect={onSelect} onClose={() => onSelect(null)} onRecenter={onCenter} />
          </div>
        )}
      </div>
    </div>
  );
}
