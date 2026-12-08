// 사람별 탐색: 사람 → Geny → 구성(자산 · 도구 · 환경 · 예약 · 하위 에이전트) → 통제(결재 · 정책 · 설정 · 예외) · 통제 공백
// 데이터 계보 화면처럼 한 점을 가운데(뿌리)에 두고 왼쪽에서 오른쪽으로 펼친다. Geny 는 하나씩 펼친다.

import type { Finding } from './rules';
import { fmtValue } from './schema';
import { dbAccess, judge, judgeDeploy, runners, type Judgement } from './toolJudge';
import type { Obj, World } from './world';

export type Col = 0 | 1 | 2 | 3;
export const COL_TITLE = ['사용자', '에이전트', '구성', '통제 · 보완 항목'];

export interface LNode {
  key: string;
  col: Col;
  band: string;
  objId?: string;
  finding?: Finding;
  relation?: string;
  judge?: Judgement;
  /** 통제 열에서 접어 둔 개수(이 카드를 누르면 펼침, 음수면 펼친 상태) */
  more?: number;
  /** 이 Geny 에 걸린 통제 공백 묶음 */
  gaps?: Finding[];
  /** 이 통제 항목에 걸린 공백 수 */
  gapCount?: number;
}

export interface LEdge {
  key: string;
  from: string;
  to: string;
  label: string;
  kind: 'normal' | 'control' | 'gap';
}

export interface Lineage {
  nodes: LNode[];
  edges: LEdge[];
  agents: string[];
  person: string | null;
}

const COMPONENT_LINKS: [string, 'out' | 'in'][] = [['uses', 'out'], ['callsTool', 'out'], ['runsIn', 'out'], ['storesIn', 'out'], ['hasResource', 'out'], ['triggers', 'in'], ['callsAgent', 'out'], ['builtBy', 'in'], ['exposes', 'in']];
export const RESOURCE_TYPES = ['AgentSandbox', 'Workspace', 'Snapshot', 'AgentMemory'];

export function componentsOf(w: World, agentId: string): { obj: Obj; rel: string }[] {
  const out: { obj: Obj; rel: string }[] = [];
  const seen = new Set<string>();
  COMPONENT_LINKS.forEach(([t, d]) => (d === 'out' ? w.out(agentId, t) : w.in(agentId, t)).forEach((o) => {
    if (seen.has(o.id)) return;
    seen.add(o.id);
    out.push({ obj: o, rel: t });
  }));
  return out;
}

/** 에이전트 종류의 표시 이름: 설치가 알려 준 에이전트 노드 이름(kind), 없으면 엔진. 권장이 아닌 노드 상태는 괄호로 붙인다. */
export function agentKind(o: Obj): string {
  const base = o.props.kind ? String(o.props.kind) : o.props.engine ? fmtValue('Agent', 'engine', o.props.engine) : '종류 확인 안 됨';
  const st = o.props.kindStatus && o.props.kindStatus !== 'recommended' ? fmtValue('Agent', 'kindStatus', o.props.kindStatus) : '';
  return st ? `${base}(${st})` : base;
}

/** 에이전트 종류별 수(많은 종류부터). */
export function kindCounts(agents: Obj[]): [string, number][] {
  return [...agents.reduce((m, a) => m.set(agentKind(a), (m.get(agentKind(a)) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

/** 이 Geny 가 쓰는 모델(정의의 모델 하나). */
export function modelOf(w: World, agentId: string): Obj | undefined {
  return w.out(agentId, 'uses').find((o) => o.type === 'LlmModel');
}

/** 항목의 통제 공백: 에이전트는 그 구성까지(agentGaps), 그 밖은 그 항목에 걸린 것. 답 · 관리 화면 창 · 상세 · 표가 모두 이 수를 쓴다. */
export function itemGaps(w: World, findings: Finding[], id: string): Finding[] {
  return w.get(id)?.type === 'Agent' ? agentGaps(w, findings, id) : findings.filter((f) => f.affected.includes(id) || f.anchor === id);
}

/** 이 Geny 의 자원(샌드박스 · 작업 공간 · 보관본 · 기억 순). */
export function resourcesOf(w: World, agentId: string): Obj[] {
  const all = [...w.out(agentId, 'hasResource'), ...w.out(agentId, 'storesIn')];
  return RESOURCE_TYPES.flatMap((t) => all.filter((o) => o.type === t));
}

/** 한 Geny 의 통제 공백: 그 Geny 나 그 구성(자산 · 도구 · 샌드박스 · 예약 …)에 걸린 것. 둘레 카드 · 가운데 카드 · 상세 · 목록 · 표가 모두 이 수를 쓴다. */
export function agentGaps(w: World, findings: Finding[], agentId: string): Finding[] {
  const comps = new Set(componentsOf(w, agentId).map((c) => c.obj.id));
  return findings.filter((f) => f.affected.includes(agentId) || f.anchor === agentId || f.affected.some((x) => comps.has(x)));
}

/** 이 점에서 보이는 Geny(에이전트)들. */
export function agentsFor(w: World, rootId: string): { id: string; relation: string }[] {
  const root = w.get(rootId);
  if (!root) return [];
  const agents = w.ofType('Agent');
  if (root.type === 'Person') {
    const res = new Map<string, string>();
    w.out(rootId, 'owns').filter((a) => a.type === 'Agent').forEach((a) => res.set(a.id, '소유'));
    agents.forEach((a) => { if (!res.has(a.id) && runners(w, a.id).includes(rootId)) res.set(a.id, w.in(a.id, 'exceptionOn').some((x) => w.out(x.id, 'exceptionFor').some((p) => p.id === rootId)) ? '예외' : '공유받음'); });
    return [...res.entries()].map(([id, relation]) => ({ id, relation }));
  }
  if (root.type === 'Agent') return [{ id: rootId, relation: '' }];
  if (root.type === 'Department' || root.type === 'Role') {
    const people = root.type === 'Department' ? w.in(rootId, 'memberOf') : w.in(rootId, 'hasRole');
    const ids = new Set(people.flatMap((p) => w.out(p.id, 'owns').filter((a) => a.type === 'Agent').map((a) => a.id)));
    w.in(rootId, 'sharedWith').filter((a) => a.type === 'Agent').forEach((a) => ids.add(a.id));
    return [...ids].map((id) => ({ id, relation: '' }));
  }
  // 모델: 그 모델을 쓰는 Geny
  if (root.type === 'LlmModel') return w.in(rootId, 'uses').filter((a) => a.type === 'Agent').map((a) => ({ id: a.id, relation: '' }));
  // Geny 의 자원(샌드박스 · 작업 공간 · 보관본 · 기억): 그 자원의 Geny 한 개
  if (RESOURCE_TYPES.includes(root.type)) {
    const a = [...w.in(rootId, 'hasResource'), ...w.in(rootId, 'storesIn')].find((x) => x.type === 'Agent');
    return a ? [{ id: a.id, relation: '' }] : [];
  }
  // 데이터 · 모델, 도구 · 자원, 통제, 로그 그룹: 그 점에 닿는 Geny(직접, 구성을 거쳐, 통제를 거쳐). 그 점의 이웃은 한 번만 읽는다
  const near = new Set([...w.out(rootId), ...w.in(rootId)].map((o) => o.id));
  return agents.filter((a) => {
    if (near.has(a.id)) return true;
    const comps = componentsOf(w, a.id).map((c) => c.obj.id);
    return comps.includes(rootId) || comps.some((c) => near.has(c));
  }).map((a) => ({ id: a.id, relation: '' }));
}

export const CTRL_LIMIT = 6;
const CTRL_ORDER = ['ApprovalAction', 'ControlPolicy', 'ToolException', 'Setting'];

export function buildLineage(w: World, findings: Finding[], rootId: string, expanded: Set<string>, more: Set<string> = new Set()): Lineage {
  const root = w.get(rootId);
  const nodes: LNode[] = [];
  const edges: LEdge[] = [];
  if (!root) return { nodes, edges, agents: [], person: null };
  const person = root.type === 'Person' ? rootId : null;
  const list = agentsFor(w, rootId);
  const agentIds = list.map((x) => x.id);

  // 사람 열
  if (person) nodes.push({ key: `P:${person}`, col: 0, band: '', objId: person });
  else {
    const owners = new Set(agentIds.flatMap((a) => w.in(a, 'owns').map((p) => p.id)));
    owners.forEach((p) => nodes.push({ key: `P:${p}`, col: 0, band: '', objId: p }));
  }

  list.forEach(({ id: a, relation }) => {
    const band = a;
    nodes.push({ key: `A:${a}`, col: 1, band, objId: a, relation });
    if (person) edges.push({ key: `e:${person}:${a}`, from: `P:${person}`, to: `A:${a}`, label: relation || '소유', kind: 'normal' });
    else w.in(a, 'owns').forEach((p) => edges.push({ key: `e:${p.id}:${a}`, from: `P:${p.id}`, to: `A:${a}`, label: '소유', kind: 'normal' }));
    if (!expanded.has(a)) return;

    const runner = person ?? w.in(a, 'owns')[0]?.id ?? null;
    // 사용자를 고르지 않은 경우 배포 API 로 열린 에이전트는 배포 호출(주인 신원 · 배포 허용 범위)로 판정한다
    const deployCall = !person && w.get(a)?.props.stage === 'deployed' && w.in(a, 'exposes').some((e) => e.props.path === 'agent_api');
    const comps = componentsOf(w, a);
    comps.forEach(({ obj, rel }) => {
      const k = `C:${band}:${obj.id}`;
      const j = obj.type === 'ToolBundle' && w.setting('TOOL_PERMISSION') ? (deployCall ? judgeDeploy(w, a, obj.id) : judge(w, runner, a, obj.id)) : obj.type === 'DbConnection' ? dbAccess(w, runner, obj.id) ?? undefined : undefined;
      nodes.push({ key: k, col: 2, band, objId: obj.id, relation: rel, judge: j });
      edges.push({ key: `e:${a}:${obj.id}`, from: `A:${a}`, to: k, label: relLabel(rel), kind: 'normal' });
    });
    const compIds = new Set(comps.map((c) => c.obj.id));
    const ctrl = new Map<string, { from: Set<string>; label: string }>();
    const add = (ctrlId: string, from: string, label: string) => {
      if (!ctrl.has(ctrlId)) ctrl.set(ctrlId, { from: new Set(), label });
      ctrl.get(ctrlId)!.from.add(from);
    };
    const srcKey = (id: string) => (id === a ? `A:${a}` : `C:${band}:${id}`);
    [a, ...compIds].forEach((sid) => {
      w.out(sid, 'gatedBy').forEach((x) => add(x.id, srcKey(sid), '결재 대상'));
      w.in(sid, 'appliesTo').forEach((x) => add(x.id, srcKey(sid), '적용'));
      w.in(sid, 'configures').forEach((x) => add(x.id, srcKey(sid), '설정'));
      w.in(sid, 'exceptionOn').forEach((x) => add(x.id, srcKey(sid), '예외'));
    });
    // 이 Geny 의 통제 공백은 한 장으로 모은다(맨 위). 통제 카드에는 그 통제에 걸린 공백 수를 붙인다.
    const mine = findings.filter((f) => f.affected.includes(a) || f.affected.some((x) => compIds.has(x)));
    if (mine.length) {
      const k = `F:${band}`;
      nodes.push({ key: k, col: 3, band, gaps: mine, objId: a });
      edges.push({ key: `e:gap:${a}`, from: `A:${a}`, to: k, label: `보완 항목 ${mine.length}`, kind: 'gap' });
    }
    const gapOf = (cid: string) => mine.filter((f) => f.anchor === cid).length;
    const sorted = [...ctrl.entries()].sort((x, y) => gapOf(y[0]) - gapOf(x[0])
      || CTRL_ORDER.indexOf(w.get(x[0])!.type) - CTRL_ORDER.indexOf(w.get(y[0])!.type)
      || w.get(x[0])!.title.localeCompare(w.get(y[0])!.title));
    const shown = more.has(band) ? sorted : sorted.slice(0, CTRL_LIMIT);
    shown.forEach(([cid, v]) => {
      const k = `K:${band}:${cid}`;
      nodes.push({ key: k, col: 3, band, objId: cid, gapCount: gapOf(cid) });
      v.from.forEach((f) => edges.push({ key: `e:${f}:${cid}`, from: f, to: k, label: v.label, kind: gapOf(cid) ? 'gap' : 'control' }));
    });
    if (sorted.length > CTRL_LIMIT) nodes.push({ key: `M:${band}`, col: 3, band, more: more.has(band) ? -(sorted.length - CTRL_LIMIT) : sorted.length - CTRL_LIMIT });
  });
  return { nodes, edges, agents: agentIds, person };
}

function relLabel(rel: string) {
  return ({ uses: '사용', callsTool: '도구', runsIn: '실행 환경', storesIn: '작업 공간', hasResource: '자원', triggers: '예약', callsAgent: '하위 에이전트', builtBy: '앱', exposes: '외부 노출' } as Record<string, string>)[rel] ?? rel;
}

/** 뿌리에서 고른 항목까지의 경로(위쪽 경로 표시용). */
export function pathTo(lin: Lineage, key: string | null): string[] {
  if (!key) return [];
  const parent = new Map<string, string>();
  lin.edges.forEach((e) => { if (!parent.has(e.to)) parent.set(e.to, e.from); });
  const out = [key];
  let cur = key;
  for (let i = 0; i < 6 && parent.has(cur); i++) { cur = parent.get(cur)!; out.unshift(cur); }
  return out;
}

/** 자원 종류의 관리 대상(건별 Object). 사용자 전용 워커 파드는 종류가 사용자별 워커 파드인 워크로드다. */
export function kindInstances(w: World, kind: Obj): Obj[] | null {
  if (kind.props.key === 'workerpod') { const pods = w.ofType('Workload').filter((x) => x.props.kind === 'WorkerPod'); return pods.length ? pods : null; }
  const type = typeof kind.props.instanceType === 'string' ? kind.props.instanceType : '';
  return type ? w.ofType(type) : null;
}
