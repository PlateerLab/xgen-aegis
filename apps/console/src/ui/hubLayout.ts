// 가운데 모아 보기: 고른 점을 가운데 두고 관계를 둘레에 모은다. 어떤 경우에도 한 화면(맞춤 배율)에 읽히게 자리를 잡는다.
//   둘레 보기(사람 · 통제 · 모델을 골랐을 때): 가운데 = 고른 점, 둘레 타원 = 그 점에서 보이는 Geny(공백 많은 순, 12개씩 넘겨 봄)
//   Geny 보기(Geny 를 골랐을 때): 가운데 = Geny, 위 = 돌아갈 곳, 왼쪽 = 구성, 오른쪽 = 통제, 아래 = 통제 공백 묶음
// 좌표는 카드 가운데 기준이다(React Flow 에는 왼쪽 위로 바꿔 넘긴다). 카드끼리 겹치지 않게 넓힌 뒤 돌려준다.

import type { Finding } from '../model/rules';
import { RESOURCE_TYPES, agentGaps, agentsFor, componentsOf } from '../model/lineage';
import { judge, type Judgement } from '../model/toolJudge';
import type { World } from '../model/world';

export type HubKind = 'center' | 'agent' | 'back' | 'comp' | 'ctrl' | 'gaps' | 'more';
export type HubRel = '소유' | '공유받음' | '예외' | '' | 'comp' | 'ctrl' | 'gap' | 'run';

export interface HubNode {
  key: string;
  kind: HubKind;
  objId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  relation?: string;
  /** 이 카드에 걸린 공백(Geny 는 구성 포함) */
  gaps?: Finding[];
  /** 통제를 가운데 두었을 때: 그 통제가 이 Geny 에 낸 공백 */
  scoped?: number;
  judge?: Judgement;
  /** 이 구성 · 통제 카드에 걸린 공백 수(이 Geny 기준) */
  gapCount?: number;
  /** 구성 · 통제를 이어 주는 링크 이름 */
  via?: string;
  /** 더 보기 카드: 무엇을 · 단추 글 */
  more?: { what: '구성' | '통제'; label: string };
}

export interface HubEdge {
  key: string;
  from: string;
  to: string;
  rel: HubRel;
}

export interface Hub {
  mode: 'ring' | 'focus';
  nodes: HubNode[];
  edges: HubEdge[];
  agents: string[];
  runner: string | null;
  compTotal: number;
  ctrlTotal: number;
  page: number;
  pages: number;
}

export const RING_LIMIT = 12;
export const FAN_LIMIT = 9;
const SIZE = {
  centerPerson: [330, 110], centerAgent: [320, 122], centerOther: [320, 110],
  agent: [200, 76], comp: [220, 72], ctrl: [240, 72], gaps: [320, 118], more: [190, 44], back: [230, 58],
} as const;

const rad = (d: number) => (d * Math.PI) / 180;

/** 겹치는 카드가 없을 때까지 움직일 수 있는 카드를 가운데에서 밀어낸다(가운데 카드는 그대로). */
function spread(nodes: HubNode[], movable: (n: HubNode) => boolean, margin = 14) {
  const hit = () => nodes.some((a, i) => nodes.some((b, j) => j > i && Math.abs(a.x - b.x) < (a.w + b.w) / 2 + margin && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + margin));
  for (let k = 0; k < 40 && hit(); k++) nodes.forEach((n) => { if (movable(n)) { n.x *= 1.06; n.y *= 1.06; } });
}

/** 타원 위에 n 개를 맨 위(12시)에서 시작해 시계 방향으로 고르게 놓는다. */
function ellipse(n: number, rx: number, ry: number): { x: number; y: number }[] {
  const step = 360 / Math.max(1, n);
  return Array.from({ length: n }, (_, i) => {
    const t = rad(-90 + step * i);
    return { x: rx * Math.cos(t), y: ry * Math.sin(t) };
  });
}

/** 한쪽(왼쪽 -1, 오른쪽 1)에 n 개를 세로 간격이 같게 놓고, 가운데에서 먼 끝을 살짝 바깥으로 휘게 한다.
 *  화면이 가로로 넓고 많으면 두 줄로 나눈다(세로 길이를 줄여 글씨를 키움). */
function column(n: number, side: -1 | 1, x0: number, gap: number, cardW: number, twoCols: boolean): { x: number; y: number }[] {
  if (!n) return [];
  const cols = twoCols && n > 6 ? 2 : 1;
  const per = Math.ceil(n / cols);
  const out: { x: number; y: number }[] = [];
  for (let c = 0; c < cols; c++) {
    const m = Math.min(per, n - c * per);
    for (let i = 0; i < m; i++) {
      const y = (i - (m - 1) / 2) * gap;
      const bend = m > 1 ? Math.pow(Math.abs(y) / (((m - 1) / 2) * gap), 2) * 36 : 0;
      out.push({ x: side * (x0 + c * (cardW + 24) + bend), y });
    }
  }
  return out;
}

export interface HubOptions {
  /** 둘레 보기에서 몇 번째 12개를 보나 */
  page: number;
  /** Geny 보기에서 구성 · 통제를 전부 펼쳤나 */
  all: boolean;
  /** 캔버스 가로 / 세로(넓으면 Geny 보기의 구성 · 통제를 두 줄로) */
  aspect: number;
  /** Geny 보기에서 한 열에 보일 구성 · 통제 수(캔버스 높이로 정함, 나머지는 더 보기) */
  rows: number;
}

export function buildHub(w: World, findings: Finding[], rootId: string, focusAgent: string | null, opt: HubOptions): Hub {
  const root = w.get(rootId);
  const empty: Hub = { mode: 'ring', nodes: [], edges: [], agents: [], runner: null, compTotal: 0, ctrlTotal: 0, page: 0, pages: 1 };
  if (!root) return empty;
  const list = agentsFor(w, rootId);
  const focus = focusAgent ?? (root.type === 'Agent' ? rootId : null);
  if (focus && w.get(focus)) return focusHub(w, findings, root.id, focus, list.map((x) => x.id), opt);

  // ── 둘레 보기 ──
  const nodes: HubNode[] = [];
  const edges: HubEdge[] = [];
  const isPerson = root.type === 'Person';
  const [cw, ch] = isPerson ? SIZE.centerPerson : SIZE.centerOther;
  nodes.push({ key: 'C', kind: 'center', objId: rootId, x: 0, y: 0, w: cw, h: ch });
  const gaps = new Map(list.map((a) => [a.id, agentGaps(w, findings, a.id)]));
  // 통제 · 모델을 가운데 두면: 그 통제 · 모델이 그 Geny 에 낸 공백이 먼저(이것을 바꾸면 무엇이 닫히나)
  const scoped = (id: string) => (isPerson ? 0 : (gaps.get(id) ?? []).filter((f) => f.anchor === rootId).length);
  const relRank: Record<string, number> = { 소유: 0, 예외: 1, 공유받음: 2, '': 3 };
  const sorted = [...list].sort((a, b) => scoped(b.id) - scoped(a.id) || (gaps.get(b.id)?.length ?? 0) - (gaps.get(a.id)?.length ?? 0)
    || (relRank[a.relation] ?? 3) - (relRank[b.relation] ?? 3) || (w.get(a.id)?.title ?? '').localeCompare(w.get(b.id)?.title ?? ''));
  const pages = Math.max(1, Math.ceil(sorted.length / RING_LIMIT));
  const page = Math.min(Math.max(0, opt.page), pages - 1);
  const shown = sorted.slice(page * RING_LIMIT, page * RING_LIMIT + RING_LIMIT);
  const [aw, ah] = SIZE.agent;
  const rx = Math.max(shown.length <= 4 ? 300 : 380, 40 * shown.length);
  // 가로로 넓은 캔버스면 납작하게(세로가 배율을 정하지 않게). 겹치면 spread 가 넓힌다
  const ratio = Math.min(0.66, Math.max(0.42, 0.95 / Math.max(1, opt.aspect)));
  ellipse(shown.length, rx, rx * ratio).forEach((p, i) => nodes.push({
    key: `A:${shown[i].id}`, kind: 'agent', objId: shown[i].id, x: p.x, y: p.y, w: aw, h: ah, relation: shown[i].relation,
    gaps: gaps.get(shown[i].id), scoped: isPerson ? undefined : scoped(shown[i].id),
  }));
  spread(nodes, (n) => n.kind === 'agent');
  shown.forEach((a) => edges.push({ key: `e:${a.id}`, from: 'C', to: `A:${a.id}`, rel: (a.relation as HubRel) || '' }));
  return { mode: 'ring', nodes, edges, agents: sorted.map((x) => x.id), runner: isPerson ? rootId : null, compTotal: 0, ctrlTotal: 0, page, pages };
}

function focusHub(w: World, findings: Finding[], rootId: string, agent: string, agents: string[], opt: HubOptions): Hub {
  const root = w.get(rootId)!;
  const nodes: HubNode[] = [];
  const edges: HubEdge[] = [];
  const owner = w.in(agent, 'owns')[0]?.id ?? null;
  const runner = root.type === 'Person' ? rootId : owner;
  const [cw, ch] = SIZE.centerAgent;
  nodes.push({ key: 'C', kind: 'center', objId: agent, x: 0, y: 0, w: cw, h: ch });
  const twoCols = opt.aspect > 1.75;

  // 구성(왼쪽): 모델 · 자원 · 자산 · 도구 묶음 · 내장 도구 · 샌드박스 러너 · 예약 · 하위 에이전트. 모델이 맨 위, 그다음 이 Geny 의 자원, 그다음 공백 걸린 것
  const comps = componentsOf(w, agent);
  const compIds = new Set(comps.map((c) => c.obj.id));
  const mine = agentGaps(w, findings, agent);
  // 공백 수는 정렬 전에 한 번만 센다
  const compGaps = new Map(comps.map((c) => [c.obj.id, mine.filter((f) => f.affected.includes(c.obj.id) || f.anchor === c.obj.id).length]));
  const compGap = (id: string) => compGaps.get(id) ?? 0;
  const order = ['LlmModel', 'AgentSandbox', 'Workspace', 'Snapshot', 'AgentMemory', 'Collection', 'DbConnection', 'FileStore', 'ApiTool', 'McpServer', 'SshServer', 'ToolBundle', 'AgentTool', 'Sandbox', 'Schedule', 'AgentApp', 'Exposure', 'Agent'];
  // 모델과 이 Geny 의 자원(샌드박스 · 작업 공간 · 보관본 · 기억)은 공백 수와 상관없이 앞자리에 둔다(「더 보기」 뒤로 밀리면 자원이 없는 것처럼 보인다)
  const pin = (type: string) => (type === 'LlmModel' ? 0 : RESOURCE_TYPES.includes(type) ? 1 : 2);
  const cs = [...comps].sort((a, b) => pin(a.obj.type) - pin(b.obj.type) || compGap(b.obj.id) - compGap(a.obj.id) || order.indexOf(a.obj.type) - order.indexOf(b.obj.type) || a.obj.title.localeCompare(b.obj.title));
  const limit = Math.max(4, Math.min(FAN_LIMIT, opt.rows));
  const csShown = opt.all ? cs : cs.slice(0, limit);
  const [pw, ph] = SIZE.comp;
  const left = column(csShown.length + (cs.length > limit ? 1 : 0), -1, cw / 2 + 90 + pw / 2, ph + 14, pw, twoCols);
  csShown.forEach((c, i) => {
    const o = c.obj;
    const j = o.type === 'ToolBundle' && w.setting('TOOL_PERMISSION') ? judge(w, runner, agent, o.id) : undefined;
    nodes.push({ key: `P:${o.id}`, kind: 'comp', objId: o.id, x: left[i].x, y: left[i].y, w: pw, h: ph, via: c.rel, judge: j, gapCount: compGap(o.id) });
    edges.push({ key: `e:c:${o.id}`, from: 'C', to: `P:${o.id}`, rel: 'comp' });
  });
  if (cs.length > limit) {
    const [mw, mh] = SIZE.more;
    const p = left[csShown.length];
    nodes.push({ key: 'MP', kind: 'more', x: p.x, y: p.y, w: mw, h: mh, more: { what: '구성', label: opt.all ? '구성 접기' : `구성 ${cs.length - limit}개 더 보기` } });
  }

  // 통제(오른쪽): 이 Geny 와 구성에 걸린 결재 대상 행위 · 통제 정책 · 예외 · 운영 설정. 공백 걸린 통제가 위
  const ctrl = new Map<string, string>();
  [agent, ...compIds].forEach((sid) => {
    w.out(sid, 'gatedBy').forEach((x) => ctrl.has(x.id) || ctrl.set(x.id, '결재 대상'));
    w.in(sid, 'appliesTo').forEach((x) => ctrl.has(x.id) || ctrl.set(x.id, '적용'));
    w.in(sid, 'configures').forEach((x) => ctrl.has(x.id) || ctrl.set(x.id, '설정'));
    w.in(sid, 'exceptionOn').forEach((x) => ctrl.has(x.id) || ctrl.set(x.id, '예외'));
  });
  const ctrlGaps = new Map([...ctrl.keys()].map((cid) => [cid, mine.filter((f) => f.anchor === cid).length]));
  const gapOf = (cid: string) => ctrlGaps.get(cid) ?? 0;
  const typeRank = ['ApprovalAction', 'ControlPolicy', 'TokenQuotaPolicy', 'ToolException', 'Setting'];
  const ks = [...ctrl.entries()].sort((a, b) => gapOf(b[0]) - gapOf(a[0]) || typeRank.indexOf(w.get(a[0])!.type) - typeRank.indexOf(w.get(b[0])!.type) || w.get(a[0])!.title.localeCompare(w.get(b[0])!.title));
  const shown = opt.all ? ks : ks.slice(0, limit);
  const [kw, kh] = SIZE.ctrl;
  const right = column(shown.length + (ks.length > limit ? 1 : 0), 1, cw / 2 + 90 + kw / 2, kh + 14, kw, twoCols);
  shown.forEach(([cid, via], i) => {
    nodes.push({ key: `K:${cid}`, kind: 'ctrl', objId: cid, x: right[i].x, y: right[i].y, w: kw, h: kh, via, gapCount: gapOf(cid) });
    edges.push({ key: `e:k:${cid}`, from: 'C', to: `K:${cid}`, rel: 'ctrl' });
  });
  if (ks.length > limit) {
    const p = right[shown.length];
    const [mw, mh] = SIZE.more;
    nodes.push({ key: 'MK', kind: 'more', x: p.x, y: p.y, w: mw, h: mh, more: { what: '통제', label: opt.all ? '통제 접기' : `통제 ${ks.length - limit}개 더 보기` } });
  }

  // 위: 돌아갈 곳(고른 사람 · 고른 통제 · 소유자), 아래: 통제 공백 묶음. 두 열 사이 가운데 칸에 둔다
  const [bw, bh] = SIZE.back;
  const back = root.type === 'Agent' ? owner : rootId;
  if (back) {
    nodes.push({ key: 'R', kind: 'back', objId: back, x: 0, y: -(ch / 2 + 46 + bh / 2), w: bw, h: bh,
      relation: root.type === 'Person' ? (owner === rootId ? '소유' : '실행') : root.type === 'Agent' ? '소유' : root.type === 'LlmModel' ? '모델' : '통제' });
    edges.push({ key: 'e:r', from: 'R', to: 'C', rel: 'run' });
  }
  if (mine.length) {
    const [gw, gh] = SIZE.gaps;
    nodes.push({ key: 'G', kind: 'gaps', objId: agent, x: 0, y: ch / 2 + 46 + gh / 2, w: gw, h: gh, gaps: mine });
    edges.push({ key: 'e:g', from: 'C', to: 'G', rel: 'gap' });
  }
  spread(nodes, (n) => n.kind === 'comp' || n.kind === 'ctrl' || n.key === 'MP' || n.key === 'MK');
  return { mode: 'focus', nodes, edges, agents, runner, compTotal: cs.length, ctrlTotal: ks.length, page: 0, pages: 1 };
}
