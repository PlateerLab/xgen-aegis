// 온톨로지 검색: 이름으로 항목을 찾고, 「X 를 쓰는 에이전트 중 위험도 평가가 없는 에이전트는?」 같은 관리 질문에 규칙으로 답한다.
// LLM 을 쓰지 않는다. 질문을 이름 · 타입 · 조건 · 집계 · 부정 말로 나눈 뒤 앞에서부터 집합을 만들고 좁히며, 답마다 근거 항목을 붙인다.

import { GROUPS, LINK_TYPES, LT, OBJECT_TYPES, OT, fmtMB, fmtTokens, fmtValue, usageState, type UsageState } from './schema';
import type { Finding } from './rules';
import { summarize } from './describe';
import { agentsFor, itemGaps, resourcesOf } from './lineage';
import { runners } from './toolJudge';
import { coverage } from './tokenJudge';
import type { Link, Obj, World } from './world';

export interface SearchHit {
  id: string;
  type: string;
  title: string;
  sub: string;
}

export interface PathStep {
  from: string;
  to: string;
  label: string;
}

export interface Fact {
  text: string;
  /** 문제를 뜻하는 값(통제 공백 등) */
  bad?: boolean;
}

export interface AnswerRow {
  id: string;
  /** 근거: 기준 항목에서 이 항목까지의 연결(없으면 조건으로 고른 것) */
  path: PathStep[];
  /** 목록에 보이는 주요 정보(1~3개) */
  facts: Fact[];
}

export interface Answer {
  /** 답 문장 */
  text: string;
  rows: AnswerRow[];
  /** 근거 항목: 답 · 기준 항목 · 경로 위의 항목 · 조건의 근거(그래프에서 강조) */
  nodes: string[];
  /** 통제 공백을 물은 경우 */
  findings?: Finding[];
  /** 이름이나 종류만 읽은 일반 답(그 항목에 이어진 것 전부 · 그 종류 전부). 질문의 조건 · 관계는 읽지 못했다 */
  generic?: boolean;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');
const ko = (a: string, b: string) => a.localeCompare(b, 'ko', { numeric: true });
const label = (t: string) => OT[t]?.label ?? t;
const isInfra = (type: string) => OT[type]?.group === 'infra';
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ── 조사 ──

/** 끝 글자에 받침이 있는가(한글은 글자로, 숫자 · 영문은 읽는 소리로). */
function batchim(word: string): boolean {
  const s = word.replace(/[\s)\]」』"'.,!?·]+$/u, '');
  const ch = s[s.length - 1] ?? '';
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
  if (/[0-9]/.test(ch)) return '013678'.includes(ch);
  return /[lmn]/i.test(ch);
}
const josa = (word: string, withB: string, withoutB: string) => word + (batchim(word) ? withB : withoutB);
const quote = (name: string) => `「${name}」`;
const qj = (name: string, withB: string, withoutB: string) => quote(name) + (batchim(name) ? withB : withoutB);

// ── 타입 말 ──

/** 소유 관계로 읽는 사용자 말(「X 의 소유자」). */
const OWNER_WORDS = ['소유자', '주인', '만든사람'];

const ALL_TYPE_WORDS: { word: string; type: string; owner?: boolean }[] = (() => {
  const out: { word: string; type: string; owner?: boolean }[] = [];
  // 타입을 가리키는 말은 스키마의 이름과 id 뿐이다(손으로 만든 별칭 표를 두지 않는다. 그 밖의 말로 찾을 종류는 대화 모델이 스키마의 이름 · 설명을 보고 정한다)
  OBJECT_TYPES.forEach((t) => [norm(t.label), t.id.toLowerCase()].forEach((word) => { if (word.length >= 2 && !out.some((x) => x.word === word && x.type === t.id)) out.push({ word, type: t.id }); }));
  OWNER_WORDS.forEach((word) => out.push({ word, type: 'Person', owner: true }));
  return out.sort((a, b) => b.word.length - a.word.length);
})();
// 두 종류가 같이 쓰는 말(「서비스」: 워크로드 · 플랫폼 서비스)은 어느 종류인지 몰라 종류를 정하지 않는다.
// 이름 찾기에도 쓰지 않는다(「XGEN-core 서비스」의 「서비스」가 다른 항목 이름에 붙지 않게): 질문에서 읽고 버린다
const SHARED_TYPE_WORDS = new Set(ALL_TYPE_WORDS.filter((x) => ALL_TYPE_WORDS.filter((y) => y.word === x.word).length > 1).map((x) => x.word));
const TYPE_TABLE = ALL_TYPE_WORDS.filter((x) => !SHARED_TYPE_WORDS.has(x.word));
const TYPE_WORDS = new Set(ALL_TYPE_WORDS.map((x) => x.word));
/** 여러 낱말 종류 이름의 한 낱말(「플랫폼 서비스」의 「서비스」, 「MCP 서버」의 「mcp」). 이 말만으로는 어느 종류인지 정하지 못한다 */
const TYPE_PARTS = new Set(OBJECT_TYPES.flatMap((t) => t.label.toLowerCase().split(/[\s·]+/)).filter((x) => x.length >= 2 && !TYPE_WORDS.has(x)));
/** 종류를 가리키는 말이지만 화면 규칙이 어느 종류인지 정하지 못하는 말: 종류 이름의 한 낱말과, 설치가 더한 종류(화면 목록 종류)의 이름.
 *  이 말은 항목 이름(이름 일부)으로 읽지 않는다. 읽지 못한 말로 남겨 대화 모델이 종류 이름 · 설명을 보고 정한다 */
const typeish = (word: string) => TYPE_PARTS.has(word) || (!TYPE_WORDS.has(word) && OBJECT_TYPES.some((t) => norm(t.label) === word));

// ── 문맥: World 마다 한 번 만드는 색인 ──

interface NameEntry { key: string; objs: Obj[]; prio: number }

interface Ctx {
  w: World;
  findings: Finding[];
  adj: Map<string, { other: string; link: Link }[]>;
  names: NameEntry[];
  gapMemo: Map<string, Finding[]>;
  uncovered: Set<string>;
  warnOnly: Set<string>;
}

const CTX = new WeakMap<World, Ctx>();
const NAMES = new WeakMap<World, NameEntry[]>();

// 같은 이름이 여러 타입에 있으면 앞 순위 타입으로 읽는다(모델 id 는 서빙보다 모델, 결재 행위는 자원 종류보다 행위,
// 워크로드는 그 이름을 딴 네트워크 정책 · 플랫폼 서비스보다 워크로드). 설치 사실이 아니라 이 스키마 종류끼리의 동점 처리라 여기 둔다.
// 표에 없는 종류(설치 화면 목록 종류 포함)는 중간 순위(5)로 읽어 어느 종류도 가리지 않는다
const NAME_PRIO: Record<string, number> = { LlmModel: 9, Agent: 8, Person: 8, Role: 8, Workload: 7, ApprovalAction: 6, Setting: 6, ToolBundle: 6, InfraNode: 6, ModelServing: 5, ResourceKind: 2 };
const prioOf = (type: string) => NAME_PRIO[type] ?? 5;

/** 이름 · 별칭 표(긴 이름부터). World 마다 한 번 만든다. */
function namesOf(w: World): NameEntry[] {
  const hit = NAMES.get(w);
  if (hit) return hit;
  const map = new Map<string, NameEntry>();
  const add = (raw: unknown, o: Obj, prio: number) => {
    if (typeof raw !== 'string') return;
    const key = norm(raw);
    // 타입 말과 같은 이름(자원 종류 「샌드박스」, 깊이 「사용자」, 서버 「서버」)은 타입으로 읽는다.
    // 종류 이름의 한 낱말과 같은 이름(자원 종류 「MCP」, 도구 묶음 키 「mcp」)은 어느 종류를 말하는지 정하지 못해 이름으로 읽지 않는다
    if (key.length < 2 || TYPE_WORDS.has(key) || typeish(key) || /^[0-9]+$/.test(key)) return;
    const cur = map.get(key);
    if (!cur || prio > cur.prio) map.set(key, { key, objs: [o], prio });
    else if (prio === cur.prio && !cur.objs.includes(o)) cur.objs.push(o);
  };
  w.objects.forEach((o) => {
    const p = prioOf(o.type);
    add(o.title, o, p);
    if (o.type === 'LlmModel' && typeof o.props.modelId === 'string') {
      const id = o.props.modelId;
      add(id, o, p);
      add(id.split('/').pop(), o, p);
      add(`${o.props.provider ?? ''}/${id}`, o, p);
    }
    if (o.type === 'ModelServing' && typeof o.props.modelId === 'string') add(o.props.modelId, o, 3);
    // 오류 묶음은 로그의 함수 이름으로도 부른다(「core_http_request 오류」)
    if (o.type === 'ErrorGroup' && typeof o.props.func === 'string') add(o.props.func, o, p);
    if (['Setting', 'ApprovalAction', 'Role', 'ToolBundle', 'ResourceKind'].includes(o.type) && typeof o.props.key === 'string' && o.props.key.length >= 3) add(o.props.key, o, p);
  });
  const names = [...map.values()].sort((a, b) => b.key.length - a.key.length || b.prio - a.prio);
  NAMES.set(w, names);
  return names;
}

function ctxOf(w: World, findings: Finding[]): Ctx {
  const hit = CTX.get(w);
  if (hit && hit.findings === findings) return hit;
  const adj = new Map<string, { other: string; link: Link }[]>();
  const push = (a: string, b: string, link: Link) => { const l = adj.get(a); if (l) l.push({ other: b, link }); else adj.set(a, [{ other: b, link }]); };
  w.links.forEach((l) => { push(l.from, l.to, l); push(l.to, l.from, l); });
  const cov = coverage(w);
  const c: Ctx = { w, findings, adj, names: namesOf(w), gapMemo: new Map(), uncovered: new Set(cov.uncovered), warnOnly: new Set(cov.warnOnly) };
  CTX.set(w, c);
  return c;
}

/** 항목의 통제 공백: 에이전트는 그 구성까지(다른 화면과 같은 기준), 그 밖은 그 항목에 걸린 것. */
function gapsOf(c: Ctx, id: string): Finding[] {
  let fs = c.gapMemo.get(id);
  if (!fs) {
    fs = itemGaps(c.w, c.findings, id);
    c.gapMemo.set(id, fs);
  }
  return fs;
}

// ── 연결 따라가기 ──

const linkLabel = (l: Link) => LT[l.type]?.label ?? l.type;
// 연결을 따라갈 때 거쳐 갈 수 있는 타입: 사용자와 에이전트(통제나 도구 묶음을 거쳐 가면 모든 항목이 서로 닿는다)
const CARRIERS = new Set(['Agent', 'Person', 'AgentApp']);
// 인프라를 묻는 질문에서만 거쳐 가는 타입: 에이전트 → 모델 → 서빙 → 워크로드 → 서버, 에이전트 → 러너 → 워크로드.
// 서버와 GPU 는 모든 워크로드가 모이는 곳이라 거쳐 가지 않고, 이 타입들을 지난 뒤에는 사용자 · 에이전트를 다시 거치지 않는다
const INFRA_CARRIERS = new Set(['LlmModel', 'ModelServing', 'Workload', 'Sandbox']);
const INFRA_DEPTH = 5;

interface Hit { id: string; path: PathStep[]; note?: string }

/** 기준 항목에서 원하는 타입까지: 사용자 · 에이전트만 거쳐 최대 3단계(인프라는 5단계), 항목마다 가장 짧은 경로 하나. */
function reach(c: Ctx, start: string, want: (o: Obj) => boolean, depth = 3, infra = false): Hit[] {
  const w = c.w;
  // 그 항목까지의 경로가 인프라 쪽 타입을 지났는가(시작이 인프라면 처음부터)
  const through = new Map<string, boolean>([[start, infra && (isInfra(w.get(start)?.type ?? '') || INFRA_CARRIERS.has(w.get(start)?.type ?? ''))]]);
  const prev = new Map<string, { from: string; link: Link }>();
  const dist = new Map<string, number>([[start, 0]]);
  const startType = w.get(start)?.type;
  let frontier = [start];
  const found: string[] = [];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: string[] = [];
    frontier.forEach((id) => {
      // 서빙 주소를 참조해서 닿은 워크로드(xgen-workflow 등)는 다른 서빙 주소도 여럿 참조하므로, 그 참조를 다시 따라가지 않는다
      const reader = prev.get(id)?.link.type === 'readsServing';
      (c.adj.get(id) ?? []).forEach(({ other, link }) => {
        if (reader && link.type === 'readsServing') return;
        if (dist.has(other)) return;
        const o = w.get(other);
        if (!o) return;
        dist.set(other, d);
        prev.set(other, { from: id, link });
        if (want(o)) found.push(other);
        const via = through.get(id) === true;
        const carrier = infra && INFRA_CARRIERS.has(o.type);
        through.set(other, via || carrier);
        // 시작 항목과 같은 타입은 거쳐 가지 않는다(소유자를 거쳐 다른 에이전트의 것이 딸려 오지 않게)
        if (o.type !== startType && (carrier || (CARRIERS.has(o.type) && !via))) next.push(other);
      });
    });
    frontier = next;
  }
  return found.map((id) => {
    const path: PathStep[] = [];
    let cur = id;
    while (cur !== start) {
      const p = prev.get(cur)!;
      path.unshift({ from: p.from, to: cur, label: linkLabel(p.link) });
      cur = p.from;
    }
    return { id, path };
  });
}

/** 두 타입 사이에 스키마가 정한 바로 이은 Link Type. */
function directLinks(a: string, b: string): Set<string> {
  return new Set(LINK_TYPES.filter((l) => l.group !== 'gap' && ((l.from.includes(a) && l.to.includes(b)) || (l.from.includes(b) && l.to.includes(a)))).map((l) => l.id));
}

type Rel = 'ran' | 'owns' | 'uses' | 'of' | 'link' | 'passive';
/** 관계 말: 관계 · 질문에 쓴 말 · 앞 항목이 주어인가(조사로 판단, 없으면 null). */
interface Verb { rel: Rel; word: string; subj: boolean | null }

/** 항목 하나에서 원하는 타입의 항목으로: 관계 말 → 다른 화면과 같은 기준 → 바로 이은 Link → 연결 따라가기 순. */
function relatedOne(c: Ctx, sid: string, type: string, rel: Rel): Hit[] {
  const w = c.w;
  const s = w.get(sid);
  if (!s) return [];
  const st = s.type;
  const step = (to: string, lbl: string, note?: string): Hit => ({ id: to, path: [{ from: sid, to, label: lbl }], note });
  if (rel === 'ran') {
    if (st === 'Person' && type === 'Agent') return w.out(sid, 'ran').map((a) => step(a.id, '실행'));
    if (st === 'Agent' && type === 'Person') return w.in(sid, 'ran').filter((p) => p.type === 'Person').map((p) => step(p.id, '실행'));
  }
  if (rel === 'owns') {
    if (st === 'Person') return w.out(sid, 'owns').filter((o) => o.type === type).map((o) => step(o.id, '소유'));
    if (type === 'Person') return w.in(sid, 'owns').filter((p) => p.type === 'Person').map((p) => step(p.id, '소유'));
  }
  // 다른 화면과 같은 기준: 사용자 · 역할 · 부서가 쓸 수 있는 에이전트(소유 · 공유 · 예외), 에이전트를 실행할 수 있는 사용자
  if (type === 'Agent' && (st === 'Person' || st === 'Role' || st === 'Department')) return agentsFor(w, sid).map((x) => step(x.id, x.relation || '연결', x.relation || undefined));
  if (st === 'Agent' && type === 'Person') {
    const owner = new Set(w.in(sid, 'owns').map((p) => p.id));
    return runners(w, sid).map((p) => step(p, owner.has(p) ? '소유' : '실행 가능', owner.has(p) ? '소유' : '실행 가능'));
  }
  const direct = directLinks(st, type);
  if (direct.size) {
    const seen = new Set<string>();
    return (c.adj.get(sid) ?? []).filter(({ other, link }) => direct.has(link.type) && w.get(other)?.type === type && other !== sid && !seen.has(other) && !!seen.add(other)).map(({ other, link }) => step(other, linkLabel(link)));
  }
  const infra = isInfra(st) || isInfra(type) || type === 'LlmModel';
  return reach(c, sid, (o) => o.type === type, infra ? INFRA_DEPTH : 3, infra);
}

// ── 조건 표 ──

type Test = (c: Ctx, o: Obj, m: RegExpExecArray) => boolean | string[];

interface Filter {
  id: string;
  re: RegExp;
  /** 답 문장에 쓰는 꾸밈말(타입에 따라 다를 수 있음) */
  phrase: (type: string, m: RegExpExecArray) => string;
  /** 타입별 판정. 첫 타입은 꾸밈말 뒤에 명사가 없을 때의 기본 타입 */
  on: Record<string, Test>;
  /** 표에 없는 종류에는 이 말이 이름에 든 속성으로 판정한다(예/아니요 속성 · 그 말이 든 선택지 · 그 말이 이름에 든 「없음」 있는 선택 속성). neg 는 반대 */
  stems?: string[];
  /** 이름표 대신 속성 키로 찾는 예/아니요 속성(이름표가 바뀌어도 그대로 읽는다). stems 보다 먼저 본다 */
  keys?: string[];
  neg?: boolean;
}

/** 괄호 · 가운뎃점 · 띄어쓰기를 뺀 이름(질문과 같은 꼴) */
const bare = (x: string) => norm(x.replace(/\([^)]*\)/g, '')).replace(/[·・]/g, '');
const escRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 조건이 읽는 값은 스키마가 정한다: 선택지 값 · 속성 · 종류를 스키마의 이름과 정의에서 고른다(값을 여기 적지 않는다)
/** 그 종류 · 속성의 선택지 가운데 이름이 조건에 맞는 값 */
const optionKeys = (type: string, prop: string, test: (label: string) => boolean): string[] =>
  Object.entries(OT[type]?.props.find((p) => p.key === prop)?.options ?? {}).filter(([, l]) => test(l)).map(([k]) => k);
/** 선택지의 「없음」 값(stemTest 와 같은 스키마 약속) */
const NONE = 'none';
/** 회사 망 밖으로 나가는 모델 서빙 위치: 위치 선택지 가운데 이름이 외부 · 공인망을 말하는 값.
 *  스키마에 망 경계 속성이 따로 없어 선택지 이름으로 고른다(인프라 화면이 같은 값을 쓴다) */
export const OUTSIDE: string[] = optionKeys('ModelServing', 'location', (l) => /외부|공인망/.test(l));
const IN_CLUSTER = optionKeys('ModelServing', 'location', (l) => l.includes('클러스터') && !l.includes('밖'));
const NODE_OUTSIDE = optionKeys('InfraNode', 'scope', (l) => l.includes('밖'));
/** 모델의 내부 · 외부 값: 모델 「내부 · 외부」 선택지 이름이 그 말인 값 */
const netKeys = (word: string) => optionKeys('LlmModel', 'network', (l) => l === word);
const assessed = (c: Ctx, o: Obj) => (!!o.props.riskGrade && o.props.riskGrade !== NONE) || c.w.out(o.id, 'assessedAs').length > 0;
const modelsOf = (c: Ctx, o: Obj, word: string) => { const ks = netKeys(word); return c.w.out(o.id, 'uses').filter((m) => m.type === 'LlmModel' && ks.includes(String(m.props.network))).map((m) => m.id); };
const hits = (ids: string[]) => (ids.length ? ids : false);
/** 한도 상태를 가진 종류: 한도 판정(usageState)이 읽는 한도 · 사용량 속성이 둘 다 있는 종류. 질문에서 그 종류를 부르는 말은 종류 말 표에서 */
const RES_TYPES = OBJECT_TYPES.filter((t) => ['quotaMB', 'usedMB'].every((k) => t.props.some((p) => p.key === k))).map((t) => t.id);
const RES_WORDS = TYPE_TABLE.filter((x) => !x.owner && RES_TYPES.includes(x.type));
const RES_RE = RES_WORDS.map((x) => escRe(x.word)).join('|');
/** 자원의 한도 상태. 에이전트는 그 자원 가운데 하나라도 해당하는 경우(에이전트 → 자원 링크를 따라가는 판정) */
const resState = (states: UsageState[]): Test => (c, o, m) => {
  const named = RES_WORDS.find((x) => x.word === m[1])?.type;
  const kinds = named ? [named] : RES_TYPES;
  const targets = o.type === 'Agent' ? resourcesOf(c.w, o.id).filter((r) => kinds.includes(r.type)) : kinds.includes(o.type) ? [o] : [];
  return hits(targets.filter((r) => states.includes(usageState(r))).map((r) => r.id));
};
const resLabel = (m: RegExpExecArray) => { const t = RES_WORDS.find((x) => x.word === m[1])?.type; return t ? `${OT[t].label} ` : ''; };
const resOn = (t: Test) => Object.fromEntries(['Agent', ...RES_TYPES].map((x) => [x, t]));
const secrets = (v: unknown) => Array.isArray(v) && v.length > 0;
// 공유: 공유 링크(sharedWith)의 정의역 종류는 그 링크로. 공유 속성이 스키마에 있는 종류(에이전트)는 그 속성으로(stems)
const SHARE_STEM = { stems: ['공유'] };
const sharedOn = (yes: boolean): Record<string, Test> => Object.fromEntries((LT.sharedWith?.from ?? []).filter((t) => !stemTest(SHARE_STEM, t)).map((t) => [t, (c: Ctx, o: Obj) => (c.w.out(o.id, 'sharedWith').length > 0) === yes]));
/** 평문 비밀값: 종류마다 다른 속성(비밀값 목록 · 원문 보관 선택지)을 한 개념으로 묶는 판정. 속성 · 값은 스키마 이름에서 찾는다 */
const plainOn: Record<string, Test> = Object.fromEntries(OBJECT_TYPES.flatMap((t) => {
  const lists = t.props.filter((p) => p.type === 'list' && p.label.includes('비밀값')).map((p) => p.key);
  const opts = t.props.filter((p) => p.type === 'enum').flatMap((p) => Object.entries(p.options ?? {}).filter(([, l]) => l.includes('원문')).map(([k]) => [p.key, k] as const));
  if (!lists.length && !opts.length) return [];
  const test: Test = (_c, o) => lists.some((k) => secrets(o.props[k])) || opts.some(([k, v]) => o.props[k] === v);
  return [[t.id, test]];
}));
/** 실패: 이름에 「실패」가 든 숫자 속성이 0 보다 큰 항목(실행 기록을 집계한 값) */
const failedOn: Record<string, Test> = Object.fromEntries(OBJECT_TYPES.flatMap((t) => {
  const ks = t.props.filter((p) => p.type === 'int' && p.label.includes('실패')).map((p) => p.key);
  const test: Test = (_c, o) => ks.some((k) => (num(o.props[k]) ?? 0) > 0);
  return ks.length ? [[t.id, test]] : [];
}));
const protectedOn = (test: (c: Ctx, o: Obj) => boolean | string[]): Record<string, Test> => Object.fromEntries((LT.protects?.to ?? []).map((t) => [t, test]));

// 손 조건 표: 스키마로 읽히지 않는 판정만 둔다(링크 · 규칙 판정 · 계산 값, 선택지 이름의 활용형 · 같은 뜻 말).
// 선택지 · 예/아니요 이름 그대로인 조건(「개발 중」 · 「배포 해제」 · 「슈퍼유저」)은 PROP_FILTERS 가 스키마에서 읽는다.
// on 이 없는 종류는 stems 로 그 종류의 스키마 속성을 찾아 판정한다(stemTest)
const FILTERS: Filter[] = [
  // 위험도 평가: 평가 기록 링크(assessedAs)까지 보는 판정
  {
    id: 'noRisk', re: /(ai)?위험도?평가(가|를|이|는|도)?(없는|없고|없음|안된|안한|안받은|받지않은|하지않은|미실시|전인)|위험등급(이|가)?(없는|없음)|미평가/,
    phrase: () => '위험도 평가가 없는', on: { Agent: (c, o) => !assessed(c, o) },
  },
  {
    id: 'hasRisk', re: /(ai)?위험도?평가(가|를)?(있는|받은|완료된|마친|된|한)|위험등급(이|가)?있는/,
    phrase: () => '위험도 평가가 있는', on: { Agent: (c, o) => assessed(c, o) },
  },
  // 배포 단계 선택지 「배포됨」의 활용형(배포된 · 배포 안 된 · 미배포). 값은 스키마 선택지(stems)
  { id: 'notDeployed', re: /배포(가)?(안된|안한|되지않은|하지않은|안되어있는|전인)|미배포/, phrase: () => '배포되지 않은', on: {}, stems: ['배포됨'], neg: true },
  { id: 'deployed', re: /배포(된|중인|상태인|되어있는|완료된)/, phrase: () => '배포된', on: {}, stems: ['배포됨'] },
  // 결재 대기의 같은 뜻 말(결재 중 · 결재 대기): 종류마다 그 이름의 선택지(에이전트 배포 단계 · 결재 문서 상태)
  { id: 'approving', re: /결재(가)?진행중(인)?|결재중(인)?|결재대기(중인)?/, phrase: () => '결재 진행 중인', on: {}, stems: ['결재 진행 중', '진행 중'] },
  { id: 'notShared', re: /공유(가)?(안된|되지않은|안한|하지않은)|미공유/, phrase: () => '공유되지 않은', on: sharedOn(false), stems: ['공유'], neg: true },
  { id: 'shared', re: /공유(된|중인|한|되어있는|하는)/, phrase: () => '공유된', stems: ['공유'], on: sharedOn(true) },
  // 외부 · 내부 모델: 에이전트는 사용 링크로 이어진 모델의 값을 보는 판정, 모델은 스키마 선택지(stems)
  {
    id: 'notExternal', re: /외부(llm)?모델(을|를)?(안쓰는|쓰지않는|사용하지않는|미사용)/, phrase: () => '외부 모델을 쓰지 않는',
    on: { Agent: (c, o) => modelsOf(c, o, '외부').length === 0 },
  },
  {
    id: 'external', re: /외부(llm)?모델(을|를|이|만)?(쓰는|사용하는|이용하는|호출하는|쓰고있는|사용)|외부(?=(llm)?모델)/,
    phrase: (t) => (t === 'LlmModel' ? '외부' : '외부 모델을 쓰는'), stems: ['외부'],
    on: { Agent: (c, o) => hits(modelsOf(c, o, '외부')) },
  },
  {
    id: 'internal', re: /(내부|폐쇄망)(llm)?모델(을|를|만)?(쓰는|사용하는|이용하는|호출하는|사용)|(내부|폐쇄망)(?=(llm)?모델)/,
    phrase: (t) => (t === 'LlmModel' ? '내부' : '내부 모델을 쓰는'), stems: ['내부'],
    on: { Agent: (c, o) => hits(modelsOf(c, o, '내부')) },
  },
  // 통제 공백: 규칙 판정 결과
  {
    id: 'gapsHigh', re: /(?:(통제)?공백|보완(?:항목)?)(이|가)?(높음|높은|심각한)|높음(인)?(?:(통제)?공백|보완(?:항목)?)(이|가)?(있는)?/,
    phrase: () => '높음 보완 항목이 있는', on: { Agent: (c, o) => gapsOf(c, o.id).some((f) => f.severity === 'high'), '*': (c, o) => gapsOf(c, o.id).some((f) => f.severity === 'high') },
  },
  { id: 'gapsNone', re: /(?:(통제)?공백|보완(?:항목)?)(이|가)?(없는|없음)/, phrase: () => '보완 항목이 없는', on: { Agent: (c, o) => gapsOf(c, o.id).length === 0, '*': (c, o) => gapsOf(c, o.id).length === 0 } },
  { id: 'gapsAny', re: /(?:(통제)?공백|보완(?:항목)?)(이|가)?(있는|걸린|발생한|남은)/, phrase: () => '보완 항목이 있는', on: { Agent: (c, o) => gapsOf(c, o.id).length > 0, '*': (c, o) => gapsOf(c, o.id).length > 0 } },
  // 토큰 한도 밖 · 경고만: 사용자는 한도 판정(tokenJudge)으로 계산, 정책은 스키마 선택지(stems)
  {
    id: 'tokenUncovered', re: /토큰(사용량)?한도(정책)?(이|가|의|에)?(밖인|밖의|밖|바깥|없는|없음|미적용|적용안된|적용되지않은)|한도정책(이)?(밖인|밖의|밖|없는)/,
    phrase: () => '토큰 한도 정책 밖', on: { Person: (c, o) => c.uncovered.has(o.id) },
  },
  {
    id: 'tokenWarn', re: /토큰한도(정책)?(이|가)?경고만(인)?|경고만(적용되는|인|받는)?/, phrase: (t) => (t === 'Person' ? '토큰 한도가 경고만인' : '초과한 경우 경고만인'),
    on: { Person: (c, o) => c.warnOnly.has(o.id) }, stems: ['경고만'],
  },
  // 한도 초과 · 임박 · 없음: 한도와 사용량으로 계산하는 상태(에이전트는 자원 링크를 따라간다)
  {
    id: 'over', re: new RegExp(`(${RES_RE})?(?:의|이|가)?(?:한도|용량)(?:를|을|가|이)?(?:초과된|초과한|초과|넘긴|넘은|넘는)`),
    phrase: (_t, m) => `${resLabel(m)}한도를 초과한`, on: resOn(resState(['over'])),
  },
  {
    id: 'near', re: new RegExp(`(${RES_RE})?(?:의|이|가)?(?:한도|용량)(?:가|이|에)?(?:임박한|임박|거의찬|다찬)`),
    phrase: (_t, m) => `${resLabel(m)}한도가 임박한`, on: resOn(resState(['near'])),
  },
  {
    id: 'unlimited', re: new RegExp(`(${RES_RE})?(?:의)?(?:한도|용량)(?:가|이)?(?:제한없는|무제한인|없는)|무제한`),
    phrase: (_t, m) => `${resLabel(m)}한도가 없는`, on: resOn(resState(['unlimited'])),
  },
  // 네트워크 정책: 통신 제한 링크(protects)로 판정
  {
    id: 'noNetPolicy', re: /네트워크정책(이|가)?(없는|없음|미적용|적용안된|적용되지않은|안걸린)|통신제한(이)?없는/,
    phrase: () => '네트워크 정책이 없는', on: protectedOn((c, o) => c.w.in(o.id, 'protects').length === 0),
  },
  {
    id: 'hasNetPolicy', re: /네트워크정책(이|가)?(있는|적용된|걸린)/,
    phrase: () => '네트워크 정책이 있는', on: protectedOn((c, o) => hits(c.w.in(o.id, 'protects').map((x) => x.id))),
  },
  { id: 'plainSecret', re: /평문비밀값|비밀값(이|가)?평문|평문(으로)?(저장된|들어있는|든)?(비밀값|비밀번호)/, phrase: () => '평문 비밀값이 있는', on: plainOn },
  // 속성 이름 없이 쓴 꼴(「결재 안 하는」 · 「제품에 없는」 · 「비활성」 · 「일반 사용자」): 그 종류의 스키마 속성으로 판정(stems, 속성 키를 아는 조건은 keys).
  // 「결재 필수가 아닌」 · 「제품 지원」 · 「슈퍼유저」 처럼 속성 이름이 든 꼴은 PROP_FILTERS 가 읽는다
  { id: 'notRequired', re: /결재(를)?(안하는|하지않는|안받는|받지않는)/, phrase: () => '결재 필수가 아닌', on: {}, stems: ['결재 필수'], neg: true },
  { id: 'notInProduct', re: /제품에(없는|없음)|기능(이)?없는/, phrase: () => '제품에 없는', on: {}, keys: ['exists'], neg: true },
  { id: 'inactive', re: /비활성(인|화된|된|상태인)?/, phrase: () => '비활성', on: {}, stems: ['활성', '사용 중', '사용'], neg: true },
  { id: 'active', re: /(?<!비)활성(인|화된|된|상태인)?/, phrase: () => '활성', on: {}, stems: ['활성', '사용 중', '사용'] },
  { id: 'notSuper', re: /일반사용자/, phrase: () => '슈퍼유저가 아닌', on: {}, stems: ['슈퍼유저'], neg: true },
  { id: 'failed', re: /실패(가|이)?(있는|난|발생한|이력)|실패한/, phrase: () => '실패가 있는', on: failedOn },
  // 클러스터 밖 · 안: 종류마다 다른 속성(서빙 위치 · 서버 소속)을 한 말로 묶는 판정. 값은 스키마 선택지 이름에서
  {
    id: 'outside', re: /클러스터(의)?(밖|바깥|외부)(에있는|의|인)?/, phrase: () => '클러스터 밖',
    on: { ModelServing: (_c, o) => OUTSIDE.includes(String(o.props.location)), InfraNode: (_c, o) => NODE_OUTSIDE.includes(String(o.props.scope)) },
  },
  {
    id: 'inside', re: /클러스터(의)?(안|내부|내)(에있는|의|인)?/, phrase: () => '클러스터 안',
    on: { ModelServing: (_c, o) => IN_CLUSTER.includes(String(o.props.location)), InfraNode: (_c, o) => !NODE_OUTSIDE.includes(String(o.props.scope)) },
  },
];

// ── 집계 지표 ──

interface Metric {
  id: string;
  /** 지표 말(정규식 조각) */
  word: string;
  label: (type: string) => string;
  value: (c: Ctx, o: Obj) => number | null;
  fmt: (n: number, type: string) => string;
  unit: string;
}

const count = (n: number) => n.toLocaleString('ko-KR');
const agentNeighbors = (c: Ctx, o: Obj) => new Set((c.adj.get(o.id) ?? []).filter((x) => c.w.get(x.other)?.type === 'Agent').map((x) => x.other)).size;

// 그래프로 세는 지표와 두 속성 중 있는 값을 읽는 지표. 속성 하나를 읽는 지표(토큰 · 실행 · 실패 · 재시작 …)는 아래 propMetric 이 스키마에서 고른다
const USAGE_KEYS = ['usedMB', 'sizeMB'];
// 그룹에 이어진 항목 수 지표의 이름은 그 그룹 이름(GROUPS)이다. 질문에서는 그룹 이름과 예전 이름을 띄어쓰기 · 가운뎃점이 있든 없든 받는다
const ASSET_GROUP = GROUPS.find((g) => g.id === 'asset')!;
const groupWord = (g: typeof ASSET_GROUP) => `(?:${[g.label, ...(g.former ?? [])].map((x) => x.toLowerCase().split(/[\s·]+/).filter(Boolean).map(escRe).join('[·・]?')).join('|')})`;
const METRICS: Metric[] = [
  { id: 'gaps', word: '(?:(?:통제)?공백|보완(?:항목)?)', label: () => '보완 항목', value: (c, o) => gapsOf(c, o.id).length, fmt: count, unit: '건' },
  {
    id: 'assets', word: groupWord(ASSET_GROUP), label: () => ASSET_GROUP.label,
    value: (c, o) => new Set((c.adj.get(o.id) ?? []).filter((x) => OT[c.w.get(x.other)?.type ?? '']?.group === 'asset').map((x) => x.other)).size, fmt: count, unit: '개',
  },
  { id: 'usage', word: '(?:디스크)?(?:사용량|용량)', label: () => '사용량', value: (_c, o) => USAGE_KEYS.map((k) => num(o.props[k])).find((v) => v !== null) ?? null, fmt: (n) => fmtMB(n), unit: '' },
  { id: 'agents', word: '', label: () => '사용 에이전트', value: (c, o) => agentNeighbors(c, o), fmt: count, unit: '개' },
];

// ── 질문 나누기 ──

type Tok =
  | { k: 'seed'; at: number; end: number; objs: Obj[]; name: string }
  | { k: 'type'; at: number; end: number; type: string; owner?: boolean }
  | { k: 'filter'; at: number; end: number; f: Filter; m: RegExpExecArray }
  | { k: 'agg'; at: number; end: number; metric: Metric | null; top: number | null; most: boolean; adj?: string; unit?: string }
  | { k: 'num'; at: number; end: number; n: number }
  | { k: 'neg'; at: number; end: number; use: boolean }
  | { k: 'verb'; at: number; end: number; rel: Rel; word: string; subj: boolean | null }
  | { k: 'split'; at: number; end: number }
  | { k: 'unread'; at: number; end: number; word: string }
  | { k: 'gaps'; at: number; end: number }
  | { k: 'state'; at: number; end: number };

const VERBS: [RegExp, Rel][] = [
  [/(이|가|을|를)?(실행한|실행했던|실행하는|실행시킨|돌린|사용한)/, 'ran'],
  [/(이|가|을|를)?(소유한|소유하는|만든|가진|생성한|등록한)/, 'owns'],
  [/(을|를|이|가|에)?(쓰이는|사용되는|호출되는)/, 'passive'],
  [/(을|를|이|가|에서)?(쓰는|쓰고있는|사용하는|사용중인|이용하는|호출하는|부르는|사용)/, 'uses'],
  [/(에|와|과|에서)?(연결된|연결한|이어진|닿는|관련된|걸린|있는|실행되는|실행중인|돌아가는|올라간|놓인|배치된|속한|소속된)/, 'link'],
];
const NEG_RE = /없는|없고|없음|안쓰는|안쓰고|쓰지않는|사용하지않는|사용안하는|미사용|안걸린|미적용|아닌|제외한|빼고/;
const STOP = new Set(['것', '거', '것은', '목록', '리스트', '전체', '모두', '모든', '현황', '보여줘', '보여주세요', '알려줘', '알려주세요', '찾아줘', '찾아주세요', '어떤', '어느', '무엇', '뭐', '있나', '있나요', '있어', '인가요', '인가', '입니까', '이야', '좀', '현재', '지금', '나열', '표시', '조회', '검색', '찾기', '각', '별', '얼마나', '몇', '개수', '총', '들', '는지', '인지']);
const TAIL_WORDS = '은|는|이|가|을|를|의|에|에서|로|으로|와|과|도|만|들|요|[?!.,]';
const PARTICLE_TAIL = new RegExp(`(${TAIL_WORDS})+$`);
/** 끝 조사 하나 */
const PARTICLE_LAST = new RegExp(`(${TAIL_WORDS})$`);
const PARTICLE_HEAD = /^(은|는|이|가|을|를|의|에|와|과|도|[?!.,])+/;
/** 해 달라는 끝말(동사 줄기 + 줘 · 주세요 · 줄래) */
const REQUEST = /^[가-힣]{1,4}(줘|주세요|줄래|주라|줘요)$/;
/** 묻는 끝말(「몇 개야」 · 「알려줘」 · 「있어?」): 남아도 읽지 못한 말로 치지 않는다 */
const ENDING = /^(총|모두|전부|전체|다|대략|약)?(몇|얼마|뭐|무엇|누구|어디|언제|어떤|어느)?(개|명|건|곳|위|번|개나|명이나|건이나)?(이야|야|예요|이에요|인가요|인가|일까|있어|있나요|있나|있니|있음|있는지|돼|되나|해줘|해주세요|해|줘|주세요|보여줘|알려줘|알려|보여|좀|요|인지|는지|나|냐|니|지|이지|이니|임|함|거|것)*$/;

// ── 스키마에서 읽는 조건 · 지표 ──

/** 종류 말 · 관계 말 · 군말과 같은 이름은 조건으로 읽지 않는다(「사용자」 · 「사용 중」은 종류 · 관계 말이 먼저) */
// 관계 말로 끝나는 이름(「사용」)만 관계 말과 겹친다고 본다(「사용자 PC」 · 「사용 중」은 읽는다). 「모든 · 전체」로 시작하는 이름은 질문의 군말과 헷갈려 뺀다
const clash = (word: string) => TYPE_WORDS.has(word) || STOP.has(word) || VERBS.some(([re]) => new RegExp(`(?:${re.source})$`).test(word))
  || [...STOP].some((x) => x.length >= 2 && word.startsWith(x));
/** 바꿀 값 뒤의 말(「~로 바꿔줘 · 켜 줘 · 설정해」) */
const GOAL_TAIL = /^(?:으로|로)(?:바꿔|바꾸어|바꾸|변경해|변경|설정해|설정|돌려|만들어|만들|켜|꺼|해)(?:줘|주세요|줄래|주라|라|요)?/;
const NOT_TAIL = '(?:이|가|을|를)?(아닌|아님|없는|안된|안되는|안돼있는|안되어있는|안한|안하는|꺼진|꺼져있는|되지않은|되지않는|하지않은|하지않는|미적용|안걸린)';
const YES_TAIL = '(?:인|된|되는|중인|있는|걸린|켜진|켜져있는|적용된|하는|한)';

/** 손 조건 표에 없는 값: 선택지 이름(「원문 보관」 · 「읽기 전용」 · 「배포됨」)과 예/아니요 속성 이름(「잠김」 · 「버전 고정」)이
 * 질문에 그대로 있으면 그 값인 항목, 「~ 아닌 · ~ 없는」이 붙으면 반대. 스키마에 선택지 · 속성이 늘면 따로 적지 않아도 읽는다 */
const PROP_FILTERS: Filter[] = (() => {
  type E = { type: string; key: string; prop: string; label: string; opt?: string; list?: boolean };
  const enums = new Map<string, E[]>();
  const bools = new Map<string, E[]>();
  const put = (m: Map<string, E[]>, k: string, e: E) => (m.get(k) ?? m.set(k, []).get(k)!).push(e);
  OBJECT_TYPES.forEach((t) => t.props.forEach((p) => {
    if ((p.type === 'enum' || p.type === 'list') && p.options) Object.entries(p.options).forEach(([opt, lbl]) => {
      const word = bare(lbl);
      if (word.length >= 3 && !clash(word)) put(enums, word, { type: t.id, key: p.key, prop: p.label, label: lbl, opt, list: p.type === 'list' });
    });
    if (p.type === 'bool') {
      // 이름 전체와, 여러 낱말이면 첫 낱말을 뺀 이름(「이미지 버전 고정」은 「버전 고정」으로도)
      const words = p.label.split(/\s+/);
      [bare(p.label), words.length > 1 ? bare(words.slice(1).join(' ')) : ''].forEach((word, i) => {
        if (word.length >= (i ? 3 : 2) && !clash(word)) put(bools, word, { type: t.id, key: p.key, prop: p.label, label: p.label });
      });
    }
  }));
  const onOf = (es: E[], test: (e: E, o: Obj, neg: boolean) => boolean, neg: (m: RegExpExecArray) => boolean) => {
    const on: Record<string, Test> = {};
    [...new Set(es.map((e) => e.type))].forEach((t) => {
      const mine = es.filter((e) => e.type === t);
      on[t] = (_c, o, m) => mine.some((e) => test(e, o, neg(m)));
    });
    return on;
  };
  const first = (es: E[], t: string) => es.find((e) => e.type === t) ?? es[0];
  const out: Filter[] = [];
  enums.forEach((es, word) => out.push({
    id: `enum:${word}`, re: new RegExp(`${escRe(word)}(?:${NOT_TAIL}|${YES_TAIL})?`),
    phrase: (t, m) => { const e = first(es, t); return m[1] ? `${josa(e.prop, '이', '가')} ${josa(e.label, '이', '가')} 아닌` : `${josa(e.prop, '이', '가')} ${e.label}인`; },
    on: onOf(es, (e, o, neg) => { const v = o.props[e.key]; return (e.list ? Array.isArray(v) && v.includes(e.opt ?? '') : v === e.opt) !== neg; }, (m) => !!m[1]),
  }));
  bools.forEach((es, word) => out.push({
    // 두 글자 이름은 꼬리말이 붙은 경우(「공유된」 · 「만료된」)나 상태 이름(「잠김」 · 「열림」)만 읽는다
    id: `bool:${word}`, re: new RegExp(`(미|비)?${escRe(word)}(?:${NOT_TAIL}|${YES_TAIL})${word.length >= 3 || /[김림됨음함]$/.test(word) ? '?' : ''}`),
    phrase: (t, m) => { const e = first(es, t); return !!m[1] !== !!m[2] ? `${josa(e.prop, '이', '가')} 아닌` : `${e.prop}인`; },
    // 값을 모르는 항목(-)은 어느 쪽에도 넣지 않는다
    on: onOf(es, (e, o, neg) => o.props[e.key] === !neg, (m) => !!m[1] !== !!m[2]),
  }));
  return out.sort((a, b) => b.id.length - a.id.length);
})();

/** 속성 이름 없이 쓴 「켜진 · 꺼진」: 그 종류의 활성 · 사용 속성으로 판정(stemTest) */
const LATE_FILTERS: Filter[] = [
  { id: 'turnedOn', re: /켜져있는|켜있는|켜진/, phrase: () => '켜진', on: {}, stems: ['활성', '사용 중', '사용'] },
  { id: 'turnedOff', re: /꺼져있는|꺼진/, phrase: () => '꺼진', on: {}, stems: ['활성', '사용 중', '사용'], neg: true },
];

/** 숫자 속성 지표: 질문의 지표 말이 이름에 든 숫자 속성. 괄호 밖에 든 것 먼저, 이름이 짧은 것 먼저(「실행」 → 90일 실행, 「토큰」 → 에이전트는 90일 토큰 · 모델은 30일 토큰 · 사용량 기록은 사용량(토큰)) */
function propKey(type: string, words: string[]): { key: string; label: string; unit: string } | null {
  const ps = (OT[type]?.props ?? []).filter((p) => p.type === 'int');
  for (const wd of words) {
    const hit = ps.map((p) => ({ p, outer: bare(p.label).includes(wd) })).filter((x) => x.outer || norm(x.p.label).includes(wd))
      .sort((a, b) => Number(b.outer) - Number(a.outer) || a.p.label.length - b.p.label.length);
    if (!hit.length) continue;
    // 보이는 이름은 괄호를 뺀 이름, 괄호 안 단위(「%」 · 「초」 · 「토큰」)는 값 뒤에 붙인다. MB 는 값 표기가 단위를 붙인다
    const p = hit[0].p;
    const unit = /\(([^)\s]{1,4})\)/.exec(p.label)?.[1] ?? '';
    return { key: p.key, label: p.label.replace(/\([^)]*\)/g, '').trim(), unit: p.key.endsWith('MB') ? '' : unit };
  }
  return null;
}
const propMetric = (words: string[]): Metric => ({
  id: `prop:${words[0]}`, word: words[0],
  label: (t) => propKey(t, words)?.label ?? words[0],
  value: (_c, o) => { const k = propKey(o.type, words); return k ? num(o.props[k.key]) : null; },
  fmt: (n, t) => { const k = propKey(t, words); return k ? fmtValue(t, k.key, n) + k.unit : count(n); },
  unit: '',
});
/** 지표 말: 숫자 속성 이름의 낱말(괄호 안 한글 낱말 포함)과 이름 전체. 종류 말 · 군말 · 「90일」 같은 기간은 뺀다 */
const PROP_METRIC_WORDS: string[] = (() => {
  const ws = new Set<string>();
  OBJECT_TYPES.forEach((t) => t.props.forEach((p) => {
    if (p.type !== 'int') return;
    const inner = [...p.label.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]).filter((x) => /[가-힣]/.test(x));
    [bare(p.label), ...[p.label.replace(/\([^)]*\)/g, ''), ...inner].flatMap((x) => x.toLowerCase().split(/[\s·]+/))]
      .forEach((x) => { if (x.length >= 2 && !/^[0-9]+일$/.test(x) && !TYPE_WORDS.has(x) && !STOP.has(x)) ws.add(x); });
  }));
  return [...ws].sort((a, b) => b.length - a.length);
})();
const METRIC_RE = `(?:${[...METRICS.filter((m) => m.word).map((m) => m.word), ...PROP_METRIC_WORDS.map(escRe)].join('|')})+`;
/** 지표 말 → 지표. 그래프 지표 · 사용량이 먼저, 아니면 숫자 속성(이어 쓴 말 「토큰 사용량」은 이어 쓴 말 · 앞 낱말 순으로 찾는다) */
const metricOf = (text: string): Metric | null => {
  const hand = METRICS.find((m) => m.word && new RegExp(`^(?:${m.word})$`).test(text));
  if (hand) return hand;
  const parts = text.match(new RegExp(PROP_METRIC_WORDS.map(escRe).join('|'), 'g')) ?? [];
  return parts.length ? propMetric([text, ...parts]) : null;
};
/** 지표 말이 없는 「가장 많이 쓰는」: 사용자 · 조직 그룹과 에이전트는 토큰, 용량이 있는 자원은 사용량, 그 밖은 그것을 쓰는 에이전트 수. */
const defaultMetric = (type: string): Metric => {
  const g = OT[type]?.group;
  if ((g === 'subject' || g === 'agent') && propKey(type, ['토큰'])) return propMetric(['토큰']);
  if (OT[type]?.props.some((p) => USAGE_KEYS.includes(p.key))) return METRICS.find((m) => m.id === 'usage')!;
  return METRICS.find((m) => m.id === 'agents')!;
};

/** 집계 말의 형용사(지표 말 속 글자 「토큰」의 「큰」은 읽지 않는다) */
const adjOf = (x: string) => { const a = (/(?:가장|제일)(많이|많은|큰|높은)/.exec(x) ?? /(많이|많은|큰|높은)$/.exec(x))?.[1]; return a === '높은' || a === '큰' ? a : '많은'; };

function tokenize(c: Ctx, q: string): Tok[] {
  const used = new Uint8Array(q.length);
  const free = (at: number, end: number) => { for (let i = at; i < end; i++) if (used[i]) return false; return true; };
  const take = (at: number, end: number) => { for (let i = at; i < end; i++) used[i] = 1; };
  const toks: Tok[] = [];
  const scan = (re: RegExp, fn: (m: RegExpExecArray, at: number, end: number) => Tok | null) => {
    const g = new RegExp(re.source, 'g');
    for (let m = g.exec(q); m; m = g.exec(q)) {
      if (!m[0].length) { g.lastIndex++; continue; }
      const at = m.index, end = at + m[0].length;
      if (!free(at, end)) continue;
      const t = fn(m, at, end);
      if (t) { take(t.at, t.end); toks.push(t); }
    }
  };
  const alnum = (ch: string | undefined) => !!ch && /[a-z0-9]/.test(ch);
  // 「결재 필수로 바꿔줘」처럼 조건 말 바로 뒤에 「(으)로 바꾸다 · 켜다 …」가 오면 그 말은 바꿀 값이다: 그 자리를 조건으로 읽지 않고 비워 둔다
  const goal = (end: number) => GOAL_TAIL.exec(q.slice(end))?.[0].length ?? 0;

  // 종류 말이 놓인 자리(단어 경계는 4단계와 같다): 이름이 더 긴 종류 말 안에 들면(「MCP 서버」 안의 「mcp」) 이름으로 읽지 않는다
  const typeSpans: [number, number][] = [];
  ALL_TYPE_WORDS.forEach(({ word }) => {
    for (let at = q.indexOf(word); at >= 0; at = q.indexOf(word, at + 1)) {
      const end = at + word.length;
      if (!((alnum(word[0]) && alnum(q[at - 1])) || (alnum(word[word.length - 1]) && alnum(q[end])))) typeSpans.push([at, end]);
    }
  });
  const inTypeWord = (at: number, end: number) => typeSpans.some(([a, b]) => a <= at && end <= b && b - a > end - at);

  // 1. 이름(긴 이름부터). 두 글자 이름은 질문 전체와 같을 때만, 영문 · 숫자 끝은 단어 경계에서만 읽는다
  c.names.forEach((e) => {
    if (e.key.length < 3 && e.key !== q) return;
    for (let at = q.indexOf(e.key); at >= 0; at = q.indexOf(e.key, at + 1)) {
      const end = at + e.key.length;
      if ((alnum(e.key[0]) && alnum(q[at - 1])) || (alnum(e.key[e.key.length - 1]) && alnum(q[end]))) continue;
      if (!free(at, end) || inTypeWord(at, end)) continue;
      take(at, end);
      // 같은 이름 · 별칭의 항목이 여럿이면(모델 id 가 같은 두 모델 등) 문장에는 물은 이름 그대로 쓴다
      toks.push({ k: 'seed', at, end, objs: e.objs, name: e.objs.length > 1 ? e.key : e.objs[0].title });
    }
  });
  // 2. 집계(가장 많은 · 상위 n · 순위)
  // 지표 말 앞에 붙은 종류 말(「작업 공간 사용량」의 「작업 공간」)은 종류로 남기고 지표 말만 읽는다
  const metricAt = (m: RegExpExecArray, at: number): [number, string] => {
    const mm = new RegExp(METRIC_RE).exec(m[0])!;
    const t = TYPE_TABLE.find(({ word }) => mm[0].startsWith(word) && mm[0].length > word.length && new RegExp(`^(?:${METRIC_RE})$`).test(mm[0].slice(word.length)));
    return t ? [at + mm.index + t.word.length, mm[0].slice(t.word.length)] : [at, mm[0]];
  };
  scan(new RegExp(`(?:${METRIC_RE})(?:을|를|이|가|의|수가)?(?:(?:가장|제일)?(?:많이|많은|큰)|(?:가장|제일)높은)`), (m, at, end) => { const [a, w0] = metricAt(m, at); return { k: 'agg', at: a, end, metric: metricOf(w0), top: null, most: /가장|제일/.test(m[0]), adj: adjOf(m[0]) }; });
  scan(new RegExp(`(?:가장|제일)(?:많이|많은|큰|높은)(?:${METRIC_RE})`), (m, at, end) => ({ k: 'agg', at, end, metric: metricOf(m[0].match(new RegExp(METRIC_RE))![0]), top: null, most: true, adj: adjOf(m[0]) }));
  scan(new RegExp(`(?:${METRIC_RE})?(?:기준)?(?:상위|top)([0-9]+)?(?:개|명|건|위)?`), (m, at, end) => {
    const word = m[0].match(new RegExp(METRIC_RE));
    const n = m[0].match(/(?:상위|top)([0-9]+)/);
    return { k: 'agg', at, end, metric: word ? metricOf(word[0]) : null, top: n ? Number(n[1]) : null, most: false, unit: /명$/.test(m[0]) ? '명' : undefined };
  });
  scan(new RegExp(`(?:${METRIC_RE})(?:이|가)?(?:순위|많은순|순으로|순)`), (m, at, end) => { const [a, w0] = metricAt(m, at); return { k: 'agg', at: a, end, metric: metricOf(w0), top: null, most: false }; });
  scan(/(가장|제일)많이(쓰는|쓰이는|사용하는|사용되는|연결된)/, (_m, at, end) => ({ k: 'agg', at, end, metric: null, top: null, most: true }));
  // 3. 조건
  // 조건 끝 글자가 뒤 종류 말의 첫 글자이면(「비활성인증 토큰」의 「인」) 조건은 그 앞에서 끊는다
  const cut = (at: number, end: number) => { for (let i = at + 1; i < end; i++) if (TYPE_TABLE.some(({ word }) => q.startsWith(word, i) && i + word.length > end)) return i; return end; };
  FILTERS.forEach((f) => scan(f.re, (m, at, end) => { const g = goal(end); if (g) { take(at, end + g); return null; } return { k: 'filter', at, end: cut(at, end), f, m }; }));
  // 4. 타입 말(긴 말부터)
  TYPE_TABLE.forEach(({ word, type, owner }) => {
    for (let at = q.indexOf(word); at >= 0; at = q.indexOf(word, at + 1)) {
      const end = at + word.length;
      if ((alnum(word[0]) && alnum(q[at - 1])) || (alnum(word[word.length - 1]) && alnum(q[end]))) continue;
      if (!free(at, end)) continue;
      take(at, end);
      toks.push({ k: 'type', at, end, type, owner });
    }
  });
  // 5. 「~ 중」: 타입 말이나 이름 바로 뒤
  toks.filter((t) => t.k === 'type' || t.k === 'seed').forEach((t) => {
    const m = /^(들)?(중에서|중에|중|가운데)/.exec(q.slice(t.end));
    if (m && free(t.end, t.end + m[0].length)) { take(t.end, t.end + m[0].length); toks.push({ k: 'split', at: t.end, end: t.end + m[0].length }); }
  });
  // 6. 수 · 부정 · 관계 말 · 통제 공백(「안 쓰는」의 「쓰는」을 관계 말로 읽지 않게 부정을 먼저)
  scan(/(?<![a-z0-9.#\-_/])([0-9]+)(개|명|건|곳|위)/, (m, at, end) => ({ k: 'num', at, end, n: Number(m[1]) }));
  // 스키마 조건은 질문이 부른 종류에 그 속성이 있을 때만(종류를 안 불렀으면 그 속성이 있는 종류로). 없으면 그 말은 이름 찾기에 남긴다.
  // 속성 이름 안에 종류 말이 들어 있으면(「이미지 취약점 검사」의 「검사」) 질문이 부른 다른 종류에 그 속성이 있을 때만 긴 속성 이름을 읽는다
  PROP_FILTERS.forEach((f) => {
    const g = new RegExp(f.re.source, 'g');
    for (let m = g.exec(q); m; m = g.exec(q)) {
      if (!m[0].length) { g.lastIndex++; continue; }
      const at = m.index, end = at + m[0].length;
      const inner = toks.filter((t) => t.k === 'type' && t.at >= at && t.end <= end);
      const others = new Set(toks.flatMap((t) => (t.k === 'type' && !inner.includes(t) ? [t.type] : [])));
      // 다른 종류를 안 불렀으면: 안의 종류 말이 그 속성의 종류가 아니고, 이름에 관계 말이 없을 때만(「…를 실행한 사용자」는 사용자를 묻는다)
      const fits = others.size ? Object.keys(f.on).some((t) => others.has(t))
        : !inner.some((t) => t.k === 'type' && f.on[t.type]) && (!inner.length || !VERBS.some(([re]) => re.test(m![0])));
      let open = true;
      for (let i = at; i < end; i++) if (used[i] && !inner.some((t) => i >= t.at && i < t.end)) open = false;
      if (!fits || !open) continue;
      const gl = goal(end);
      if (gl) { take(at, end + gl); continue; }
      inner.forEach((t) => toks.splice(toks.indexOf(t), 1));
      take(at, end);
      toks.push({ k: 'filter', at, end, f, m });
    }
  });
  LATE_FILTERS.forEach((f) => scan(f.re, (m, at, end) => ({ k: 'filter', at, end, f, m })));
  scan(new RegExp(`(?:을|를|이|가)?(?:${NEG_RE.source})`), (m, at, end) => ({ k: 'neg', at, end, use: /쓰|사용/.test(m[0]) }));
  // 앞 조사가 이 · 가 이면 앞 항목이 주어(「xgen-core 가 쓰는 저장소」), 을 · 를 이면 목적어(「qwen 을 쓰는 에이전트」)
  // 꾸밈 꼴이 아닌 「사용」은 뒤가 끝 · 조사 · 종류 말 · 군말일 때만 관계 말(「cpu 사용률」의 「사용」은 아니다)
  const nounEnd = (end: number) => !q[end] || !/[가-힣]/.test(q[end]) || '은는이가을를의에도만와과로'.includes(q[end]) || TYPE_TABLE.some(({ word }) => q.startsWith(word, end)) || [...STOP].some((x) => x.length >= 1 && q.startsWith(x, end));
  VERBS.forEach(([re, rel]) => scan(re, (m, at, end) => (m[2] === '사용' && !nounEnd(end) ? null
    : { k: 'verb', at, end, rel, word: m[2] ?? m[0], subj: m[1] === '이' || m[1] === '가' || m[1] === '에서' ? true : m[1] === '을' || m[1] === '를' ? false : null })));
  scan(/(?:통제)?공백|보완(?:항목)?/, (_m, at, end) => ({ k: 'gaps', at, end }));
  // 항목의 지금 상태 · 값을 묻는 말(「지금 어떤 상태야」 · 「값이 뭐야」 · 「어떻게 돼 있어」)
  scan(/(지금|현재)?(어떤|무슨)?(상태|값)(이|은|는|가)?(뭐야|무엇인가요|뭔가요|뭐예요|이야|야|인가요|인가|이에요|예요|이지|일까)?|어떻게(설정)?(돼|되어|되나|되어있어|돼있어)/, (_m, at, end) => ({ k: 'state', at, end }));
  scan(/의/, (_m, at, end) => (at > 0 && used[at - 1] ? { k: 'verb', at, end, rel: 'of', word: '의', subj: null } : null));

  // 두 종류가 같이 쓰는 말은 조건 말(「제품 서비스」)로 읽히지 않았으면 버린다(종류도 이름도 아니다)
  SHARED_TYPE_WORDS.forEach((word) => {
    for (let at = q.indexOf(word); at >= 0; at = q.indexOf(word, at + 1)) if (free(at, at + word.length)) take(at, at + word.length);
  });
  // 7. 남은 말(세 글자 이상): 이름의 일부로 찾는다(「qwen 을 쓰는 에이전트」)
  let i = 0;
  while (i < q.length) {
    if (used[i]) { i++; continue; }
    let j = i;
    while (j < q.length && !used[j]) j++;
    const raw = q.slice(i, j);
    const bare = raw.replace(PARTICLE_HEAD, '');
    // 조사를 다 떼면 낱말 끝 글자까지 떨어질 수 있다(「한도가」 → 「한」). 뗀 것이 없는 말부터 끝 조사를 하나씩 떼며 이름이 찾아지는 가장 긴 말을 쓰고, 없으면 다 뗀 말
    const most = bare.replace(PARTICLE_TAIL, '');
    let word = most;
    for (let w = bare; w.length > most.length && w.length >= 3; ) {
      if (partialName(c, w).length) { word = w; break; }
      const next = w.replace(PARTICLE_LAST, '');
      if (next === w) break;
      w = next;
    }
    const at = i + raw.indexOf(word);
    // 종류 이름의 한 낱말 · 설치가 더한 종류의 이름(「서비스」 · 「데이터베이스」)은 이름 일부로 찾지 않는다(아래 읽지 못한 말로)
    const found = word.length >= 3 && !STOP.has(word) && !typeish(word) && /[a-z0-9가-힣]/.test(word) ? partialName(c, word) : [];
    if (found.length) toks.push({ k: 'seed', at, end: at + word.length, objs: found, name: word });
    // 이름도 종류도 조건도 아닌 말이 남으면 질문을 다 읽지 못한 것이다(「적재 안 된」 · 「바꾸는」)
    // 해 달라는 말(「고쳐줘」 · 「꺼 주세요」)은 대화 모델이 받는 요청이라 읽지 못한 말로 치지 않는다(계산한 부분은 그대로 정확하다)
    else if (word.length >= 2 && !STOP.has(word) && !ENDING.test(word) && !REQUEST.test(word) && /[a-z0-9가-힣]/.test(word)) toks.push({ k: 'unread', at, end: at + word.length, word });
    i = j;
  }
  return toks.sort((a, b) => a.at - b.at);
}

/** 이름 일부로 찾은 항목: 같으면 그것, 아니면 시작하는 것, 아니면 들어 있는 것. 가장 앞 순위 타입만. */
function partialName(c: Ctx, word: string): Obj[] {
  for (const test of [(k: string) => k === word, (k: string) => k.startsWith(word), (k: string) => k.includes(word)]) {
    const es = c.names.filter((e) => test(e.key));
    if (!es.length) continue;
    const top = Math.max(...es.map((e) => e.prio));
    return [...new Set(es.filter((e) => e.prio === top).flatMap((e) => e.objs))];
  }
  return [];
}

// ── 답 만들기 ──

interface Part {
  type: string;
  ids: string[];
  /** 항목별 근거 경로와 관계 */
  hits: Map<string, Hit>;
  /** 조건이 고른 근거 항목 */
  evidence: Map<string, string[]>;
  desc: string;
  seed?: { name: string; objs: Obj[] };
  /** 집계한 경우 */
  agg?: { metric: Metric; most: boolean; adj: string; pool: number; poolDesc: string; filtered: boolean; values: Map<string, number> };
  /** 이 종류에 맞는 속성이 없어 뺀 조건(꾸밈말) */
  skipped?: string[];
}

const unitOf = (type: string) => (type === 'Person' ? '명' : '개');

function nounLabel(type: string, owner?: boolean) {
  return owner ? '소유자' : label(type);
}

function srcName(p: Part) {
  return p.seed ? (p.seed.objs.length > 1 && p.seed.name !== p.seed.objs[0].title ? p.seed.name : p.seed.objs[0].title) : p.desc;
}

/** 관계 꾸밈말: 「qwen3.8-27b」를 쓰는 · 「사용자 #51」이 실행한 · GPU 를 쓰지 않는. */
function relPhrase(src: Part, verb: Verb | null, neg: 'none' | 'use' | 'have', owner: boolean): string {
  const name = srcName(src);
  const head = src.seed ? quote(name) : name;
  const j = (b: string, nb: string) => (src.seed ? qj(name, b, nb) : josa(name, b, nb));
  // 주어(이 · 가)인지 목적어(을 · 를)인지: 질문의 조사를 따르고, 없으면 사용자는 주어
  const subj = verb?.subj ?? src.type === 'Person';
  const as = (word: string) => `${subj ? j('이', '가') : j('을', '를')} ${word}`;
  if (neg !== 'none') return neg === 'use' || verb?.rel === 'uses' ? `${j('을', '를')} 쓰지 않는` : `${j('이', '가')} 없는`;
  if (owner) return `${head}의`;
  const rel = verb?.rel ?? 'link';
  if (rel === 'ran') return as('실행한');
  if (rel === 'owns') return as('소유한');
  if (rel === 'uses') return as(verb!.word === '사용' ? '사용하는' : verb!.word);
  if (rel === 'of') return `${head}의`;
  if (rel === 'passive') return `${head}에서 ${verb!.word}`;
  return src.type === 'Person' ? `${head}의` : `${head}에 연결된`;
}

function filterTest(f: Filter, type: string, m?: RegExpExecArray): Test | null {
  return f.on[type] ?? f.on['*'] ?? stemTest(f, type, m);
}

/** 손 조건 표에 없는 종류: 조건 말이 이름에 든 그 종류의 속성으로 판정한다. 예/아니요 속성 → 그 값, 그 말이 든 선택지 → 그 선택지,
 * 이름에 그 말이 든 선택 속성에 「없음」 선택지가 있으면 → 없음이 아닌 값. 맞는 속성이 없으면 null(조건을 뺐다고 답에 적는다) */
function stemTest(f: Pick<Filter, 'stems' | 'keys' | 'neg'>, type: string, m?: RegExpExecArray): Test | null {
  const props = OT[type]?.props ?? [];
  // 부정 말 자체가 그 종류의 선택지 이름이면(사용자 상태 「비활성」) 반대 값이 아니라 그 선택지로 읽는다
  if (f.neg && m?.[0]) {
    const said = bare(m[0]);
    const hit = props.filter((p) => p.type === 'enum').flatMap((p) => Object.entries(p.options ?? {}).map(([opt, l]) => ({ key: p.key, opt, word: bare(l) })))
      .find((x) => x.word.length >= 2 && said.startsWith(x.word));
    if (hit) return (_c, o) => o.props[hit.key] === hit.opt;
  }
  // 낱말로 맞춘다(「사용」은 「사용 중」 · 「사용」이지 「사용자」가 아니다)
  const has = (label: string, st: string) => bare(label) === bare(st) || label.split(/[\s·]+/).includes(st);
  const byKey = props.find((p) => p.type === 'bool' && f.keys?.includes(p.key));
  if (byKey) return (_c, o) => typeof o.props[byKey.key] === 'boolean' && (o.props[byKey.key] === true) !== !!f.neg;
  for (const st of f.stems ?? []) {
    const b = props.find((p) => p.type === 'bool' && has(p.label, st));
    // 값을 모르는 항목(-)은 어느 쪽에도 넣지 않는다
    if (b) return (_c, o) => typeof o.props[b.key] === 'boolean' && (o.props[b.key] === true) !== !!f.neg;
    const e = props.find((p) => p.type === 'enum' && Object.values(p.options ?? {}).some((l) => has(l, st)));
    if (e) { const opt = Object.entries(e.options!).find(([, l]) => has(l, st))![0]; return (_c, o) => o.props[e.key] !== undefined && (o.props[e.key] === opt) !== !!f.neg; }
    const n = props.find((p) => p.type === 'enum' && has(p.label, st) && p.options && NONE in p.options);
    if (n) return (_c, o) => (o.props[n.key] !== undefined && o.props[n.key] !== NONE) !== !!f.neg;
  }
  return null;
}

/** on 이 없는 조건(스키마 속성으로 판정)의 기본 종류: 그 속성이 있는 첫 종류(스키마 순서) */
const stemType = (f: Filter): string | undefined => OBJECT_TYPES.find((t) => stemTest(f, t.id))?.id;

/** 집계 지표의 값이 있는(0 보다 큰) 항목을 큰 순으로 고른다. 「가장」은 공동 1위 전부. */
function aggregate(c: Ctx, p: Part, a: { metric: Metric | null; top: number | null; most: boolean; adj?: string }, n: number | null): Part {
  const metric = a.metric ?? defaultMetric(p.type);
  const values = new Map<string, number>();
  p.ids.forEach((id) => { const o = c.w.get(id); const v = o ? metric.value(c, o) : null; if (v !== null && v > 0) values.set(id, v); });
  const sorted = [...values.keys()].sort((x, y) => values.get(y)! - values.get(x)! || ko(c.w.get(x)!.title, c.w.get(y)!.title));
  const top = a.top ?? n;
  const most = a.most && top === null;
  const max = sorted.length ? values.get(sorted[0])! : 0;
  const ids = most ? sorted.filter((id) => values.get(id) === max) : sorted.slice(0, top ?? 10);
  return { ...p, ids, agg: { metric, most, adj: a.adj ?? '많은', pool: p.ids.length, poolDesc: p.desc, filtered: p.desc !== label(p.type), values } };
}

const MAX_NAMES = 3;

/** 관계 질문에 답한다. 읽은 말이 없으면 null(화면은 이름 검색 결과로 이동한다). */
export function ask(w: World, findings: Finding[], text: string): Answer | null {
  const q = norm(text);
  if (q.length < 2) return null;
  const c = ctxOf(w, findings);
  const toks = tokenize(c, q);
  if (!toks.some((t) => t.k === 'seed' || t.k === 'type' || t.k === 'filter' || t.k === 'agg')) return null;

  type Pend = { filters: Extract<Tok, { k: 'filter' }>[]; neg: 'none' | 'use' | 'have'; verb: Verb | null; gaps: boolean };
  const empty = (): Pend => ({ filters: [], neg: 'none', verb: null, gaps: false });
  let cur: Part | null = null;
  // 「~ 중」 앞의 집합과, 뒤의 첫 명사가 그 집합 안에서 골라야 하는가
  let base: Part | null = null;
  let needBase = false;
  let pend = empty();
  let aggs: Extract<Tok, { k: 'agg' }>[] = [];
  let clauseNum: number | null = null;
  let trailingGaps = false;
  let askState = false;
  // 질문을 다 읽지 못했는가(남은 말 · 대상 없는 관계 말): 그러면 확정 계산으로 내세우지 않는다
  let partial = false;
  const unread: string[] = [];
  // 질문이 말하지 않은 종류를 조건 이름으로 골랐는가
  let guessed = false;

  /** 명사 하나: 앞 집합에서 관계로 잇고(없으면 그 타입 전부), 앞에 쌓인 조건으로 좁힌다. */
  const noun = (type: string, owner = false) => {
    const prev = cur;
    // 「qwen 모델」 · 「소유자는 누구」: 바로 뒤의 같은 종류 말은 앞 이름 · 명사를 가리킨다(이름이 아니면 사이에 조건도 없을 때)
    const same = !!prev && prev.type === type && !pend.verb && pend.neg === 'none' && (!!prev.seed || !pend.filters.length);
    if (!prev && pend.verb && pend.verb.rel !== 'link' && pend.verb.rel !== 'of') { partial = true; unread.push(pend.verb.word); }
    let ids: string[] = same ? [...prev!.ids] : w.ofType(type).map((o) => o.id);
    const hits = new Map<string, Hit>();
    const evidence = new Map<string, string[]>();
    const addEv = (id: string, xs: string[]) => { if (xs.length) evidence.set(id, [...(evidence.get(id) ?? []), ...xs]); };
    const mods: string[] = [];
    if (prev && !same) {
      const rel: Rel = owner ? 'owns' : pend.verb?.rel ?? 'link';
      const found = new Map<string, Hit>();
      prev.ids.forEach((sid) => relatedOne(c, sid, type, rel).forEach((h) => {
        if (!found.has(h.id)) found.set(h.id, h);
        // 근거는 이어진 기준 항목 전부(GPU 두 개를 쓰는 워크로드는 두 GPU 모두)
        else addEv(h.id, h.path.flatMap((s) => [s.from, s.to]));
      }));
      if (pend.neg !== 'none') ids = ids.filter((id) => !found.has(id));
      else { ids = [...found.keys()]; found.forEach((h, id) => hits.set(id, h)); }
      mods.push(relPhrase(prev, pend.verb, pend.neg, owner));
    }
    const filters = [...pend.filters];
    // 「통제 공백 에이전트」: 명사 앞의 통제 공백은 통제 공백이 있는 항목
    if (pend.gaps) filters.push({ k: 'filter', at: 0, end: 0, f: FILTERS.find((f) => f.id === 'gapsAny')!, m: [] as unknown as RegExpExecArray });
    const skipped: string[] = [];
    filters.forEach(({ f, m }) => {
      const test = filterTest(f, type, m);
      // 이 종류에 맞는 속성이 없는 조건은 빼고 세되, 뺐다고 답에 적는다(조건을 건 척하지 않는다)
      if (!test) { skipped.push(f.phrase(type, m)); return; }
      ids = ids.filter((id) => {
        const r = test(c, w.get(id)!, m);
        if (Array.isArray(r)) addEv(id, r);
        return r !== false;
      });
      mods.push(f.phrase(type, m));
    });
    const desc = same ? [...mods, prev!.desc].join(' ') : [...mods, nounLabel(type, owner)].join(' ');
    const part: Part = same ? { ...prev!, ids, evidence, desc: mods.length ? desc : prev!.desc } : { type, ids, hits, evidence, desc };
    if (skipped.length) part.skipped = [...(part.skipped ?? []), ...skipped];
    if (needBase && base) {
      const b: Part = base;
      if (type === b.type) {
        const keep = new Set(b.ids);
        part.ids = part.ids.filter((id) => keep.has(id));
      } else {
        const found = new Set<string>();
        b.ids.forEach((sid) => relatedOne(c, sid, type, 'link').forEach((h) => found.add(h.id)));
        part.ids = part.ids.filter((id) => found.has(id));
      }
      // 앞 집합의 근거(경로 · 조건)를 이어받는다
      part.ids.forEach((id) => {
        if (!part.hits.has(id) && b.hits.has(id)) part.hits.set(id, b.hits.get(id)!);
        const ev = b.evidence.get(id);
        if (ev) part.evidence.set(id, [...(part.evidence.get(id) ?? []), ...ev]);
      });
      needBase = false;
    }
    cur = part;
    pend = empty();
  };

  /** 명사 없이 끝난 꾸밈말의 대상 타입. */
  const orphanType = (): string | null => {
    if (needBase && base) return base.type;
    if (cur?.seed && pend.verb && (pend.verb.rel === 'ran' || pend.verb.rel === 'owns')) return cur.type === 'Person' ? 'Agent' : 'Person';
    if (cur?.seed && (pend.verb || pend.neg !== 'none')) return cur.type === 'Agent' ? null : 'Agent';
    if (!cur && pend.filters.length) {
      // 종류도 이름도 없이 선택지 · 속성 이름만 말한 질문(「결재요청 목록」)은 그 이름이 든 첫 종류로 세되 확정 계산으로 내세우지 않는다(어느 종류를 묻는지는 대화 모델이 정한다)
      if (PROP_FILTERS.includes(pend.filters[0].f)) guessed = true;
      return Object.keys(pend.filters[0].f.on).find((t) => t !== '*') ?? stemType(pend.filters[0].f) ?? 'Agent';
    }
    if (!cur && (pend.gaps || pend.neg !== 'none')) return 'Agent';
    return null;
  };

  const endClause = () => {
    // 꾸밈말만 있고 명사가 없는 경우(「에이전트 중 배포된 것」, 「사용자 #51 이 실행한」, 「배포된」)
    if (pend.filters.length || pend.verb || pend.neg !== 'none' || (pend.gaps && !cur)) {
      if (cur && !cur.seed && !needBase && pend.filters.length && !pend.verb && pend.neg === 'none') {
        // 「에이전트 배포된」: 앞 명사를 그대로 좁힌다
        const prev: Part = cur;
        const saved = base;
        cur = null;
        base = prev;
        needBase = true;
        noun(prev.type);
        base = saved;
      } else {
        const t = orphanType();
        if (t) noun(t);
      }
    }
    // 명사 없는 집계: 앞 집합의 종류, 「상위 5명」처럼 사람을 세는 단위면 그 단위의 종류, 아니면 에이전트
    if (!cur && aggs.length) noun(needBase && base ? base.type : (aggs.some((a) => a.unit) && OBJECT_TYPES.find((t) => unitOf(t.id) === aggs.find((a) => a.unit)!.unit)?.id) || 'Agent');
    if (cur && aggs.length) cur = aggregate(c, cur, aggs[aggs.length - 1], clauseNum);
    aggs = [];
    clauseNum = null;
  };

  for (const t of toks) {
    if (t.k !== 'gaps') trailingGaps = trailingGaps && t.k !== 'type' && t.k !== 'seed';
    switch (t.k) {
      case 'seed': {
        const c0 = cur as Part | null;
        if (c0?.seed && !pend.verb && pend.neg === 'none' && !pend.filters.length && c0.type === t.objs[0].type) {
          // 「A 와 B 를 쓰는」: 같은 타입 이름은 합친다
          c0.ids = [...new Set([...c0.ids, ...t.objs.map((o) => o.id)])];
          c0.seed = { name: `${c0.seed.name} · ${t.name}`, objs: [...c0.seed.objs, ...t.objs] };
          c0.desc = quote(c0.seed.name);
        } else {
          const objs = t.objs.filter((o) => o.type === t.objs[0].type);
          cur = { type: objs[0].type, ids: objs.map((o) => o.id), hits: new Map(), evidence: new Map(), desc: quote(t.name), seed: { name: t.name, objs } };
          pend = empty();
        }
        break;
      }
      case 'type': noun(t.type, t.owner); break;
      case 'filter': pend.filters.push(t); break;
      case 'neg': pend.neg = t.use ? 'use' : 'have'; break;
      case 'verb': if (t.rel !== 'of' || !pend.verb) pend.verb = { rel: t.rel, word: t.word, subj: t.subj }; break;
      case 'agg': aggs.push(t); break;
      case 'num': clauseNum = t.n; break;
      case 'unread': partial = true; unread.push(t.word); break;
      case 'gaps': pend.gaps = true; trailingGaps = true; break;
      case 'state': askState = true; break;
      case 'split':
        endClause();
        base = cur;
        cur = null;
        needBase = true;
        pend = empty();
        break;
    }
  }
  // 마지막 이름 · 명사 뒤의 「통제 공백」은 그 항목의 통제 공백을 묻는 것이다(「만기관리 Agent 의 통제 공백」)
  const askGaps = trailingGaps && pend.gaps && !pend.filters.length && !!cur;
  if (askGaps) pend = empty();
  endClause();
  const fin = cur as Part | null;
  if (!fin) return null;
  // 이름 하나와 「상태 · 값」만 물었으면 그 항목의 지금 상태(카드와 같은 요약)로 답한다
  if (askState && fin.seed && fin.seed.objs.length === 1 && !pend.filters.length && !aggs.length) return stateOf(c, fin.seed.objs[0]);
  const out = compose(c, fin, needBase ? null : base, askGaps);
  // 다 읽지 못한 질문: 읽은 것만으로 센 답임을 적고 일반 답으로(대화 모델이 앞선다)
  if (partial) return { ...out, text: `${out.text} 질문의 ${quote([...new Set(unread)].join(' · '))}${batchim(unread[unread.length - 1] ?? '') ? '은' : '는'} 읽지 못해 빼고 셌습니다.`, generic: true };
  return guessed ? { ...out, generic: true } : out;
}

/** 항목 하나의 지금 상태: 카드 요약(설정 값 · 켜짐/꺼짐 · 적용 자리 …)과 주요 속성 */
function stateOf(c: Ctx, o: Obj): Answer {
  const sub = summarize(o, c.w, c.findings).sub;
  return {
    text: sub ? `${quote(o.title)}${batchim(o.title) ? '은' : '는'} 지금 「${sub}」입니다.` : `${quote(o.title)}의 지금 상태를 알려 주는 값이 없습니다.`,
    rows: [{ id: o.id, path: [], facts: factsOf(c, o, null).slice(0, 4) }],
    nodes: [o.id],
  };
}

function compose(c: Ctx, p: Part, base: Part | null, askGaps: boolean): Answer {
  const w = c.w;
  const title = (id: string) => w.get(id)?.title ?? id;

  // 통제 공백을 물은 경우: 그 항목(들)의 통제 공백
  if (askGaps) {
    const fs = [...new Map(p.ids.flatMap((id) => gapsOf(c, id)).map((f) => [f.id, f])).values()];
    const who = p.seed ? quote(srcName(p)) : p.desc;
    return {
      text: fs.length ? `${who}의 보완 항목은 ${count(fs.length)}건입니다.` : `${who}의 보완 항목은 없습니다.`,
      rows: [],
      nodes: [...new Set([...p.ids, ...fs.flatMap((f) => (f.anchor ? [f.anchor] : []))])],
      findings: fs,
    };
  }

  // 이름만 적은 경우: 바로 이어진 항목 전부
  if (p.seed) {
    const s = p.seed.objs[0];
    const rows = [...new Map((c.adj.get(s.id) ?? []).filter(({ other }) => w.has(other) && other !== s.id).map(({ other, link }) => [other, { id: other, path: [{ from: s.id, to: other, label: linkLabel(link) }] }])).values()]
      .sort((a, b) => ko(label(w.get(a.id)!.type), label(w.get(b.id)!.type)) || ko(title(a.id), title(b.id)));
    return {
      text: rows.length ? `${quote(s.title)}에 바로 연결된 항목은 ${count(rows.length)}개입니다.` : `${quote(s.title)}에 바로 연결된 항목은 없습니다.`,
      rows: rows.map((r) => ({ ...r, facts: [{ text: r.path[0].label }, ...factsOf(c, w.get(r.id)!, null).slice(0, 2)] })),
      nodes: [s.id, ...rows.map((r) => r.id)],
      generic: true,
    };
  }

  const u = unitOf(p.type);
  const typeLabel = label(p.type);
  let text: string;
  if (p.agg) {
    const a = p.agg;
    const mLabel = a.metric.label(p.type);
    const scope = base ? `${base.desc} ${count(base.ids.length)}${unitOf(base.type)} 중 ` : a.filtered ? `${a.poolDesc} ${count(a.pool)}${u} 중 ` : '';
    if (!p.ids.length) text = `${scope}${mLabel} 값이 있는 ${typeLabel}${batchim(typeLabel) ? '은' : '는'} 없습니다.`;
    else if (a.most) {
      const names = p.ids.slice(0, MAX_NAMES).map((id) => quote(title(id))).join(', ');
      const more = p.ids.length > MAX_NAMES ? ` 외 ${count(p.ids.length - MAX_NAMES)}${u}` : '';
      const v = a.metric.fmt(a.values.get(p.ids[0])!, p.type) + a.metric.unit;
      text = `${scope}${josa(mLabel, '이', '가')} 가장 ${a.adj} ${josa(typeLabel, '은', '는')} ${names}${more}입니다(${p.ids.length > 1 ? '각 ' : ''}${v}).`;
    } else text = `${scope}${mLabel} 상위 ${count(p.ids.length)}${u} ${typeLabel}입니다.`;
  } else {
    const subj = josa(p.desc, '은', '는');
    const head = base ? `${base.desc} ${count(base.ids.length)}${unitOf(base.type)} 중 ` : '';
    // 몇 개 안 되면 이름까지(「test123」의 소유자는 1명(「사용자 #1」)입니다). 순서는 아래 목록과 같게
    const few = p.ids.length <= MAX_NAMES ? [...p.ids].sort((x, y) => gapsOf(c, y).length - gapsOf(c, x).length || ko(title(x), title(y))).map((id) => quote(title(id))).join(', ') : '';
    text = p.ids.length ? `${head}${subj} ${count(p.ids.length)}${u}${few ? `(${few})` : ''}입니다.` : `${head}${subj} 없습니다.`;
  }

  // 목록 순서: 집계는 값이 큰 순, 그 밖은 통제 공백이 많은 순 · 이름 순
  const ids = p.agg ? p.ids : [...p.ids].sort((x, y) => gapsOf(c, y).length - gapsOf(c, x).length || ko(title(x), title(y)));
  const rows: AnswerRow[] = ids.map((id) => {
    const o = w.get(id)!;
    const hit = p.hits.get(id);
    const metric = p.agg ? { label: p.agg.metric.label(o.type), text: p.agg.metric.fmt(p.agg.values.get(id) ?? 0, o.type) + p.agg.metric.unit, id: p.agg.metric.id } : null;
    const facts = factsOf(c, o, metric, hit?.note);
    return { id, path: hit?.path ?? [], facts };
  });
  const nodes = new Set<string>();
  rows.forEach((r) => {
    nodes.add(r.id);
    r.path.forEach((s) => { nodes.add(s.from); nodes.add(s.to); });
    (p.evidence.get(r.id) ?? []).forEach((x) => nodes.add(x));
  });
  // 조건 · 집계 · 기준 없이 그 종류 전부를 센 답은 일반 답이다
  // 뺀 조건이 있으면 답에 적고, 확정 계산으로 내세우지 않는다(대화 모델 답 · 목록이 앞선다)
  if (p.skipped?.length) text += ` ${quote(p.skipped.join(' · '))} 조건은 ${typeLabel}에 맞는 속성이 없어 빼고 셌습니다.`;
  const generic = !!p.skipped?.length || (!p.agg && !base && p.desc === typeLabel && p.ids.length === w.ofType(p.type).length);
  return { text, rows, nodes: [...nodes], ...(generic ? { generic } : {}) };
}

/** 목록 한 줄의 주요 정보(최대 3개). 통제 공백이 있으면 마지막 자리는 통제 공백. */
function factsOf(c: Ctx, o: Obj, metric: { label: string; text: string; id: string } | null, note?: string): Fact[] {
  const w = c.w;
  const p = o.props;
  const main: string[] = [];
  const add = (v: unknown) => { if (typeof v === 'string' && v && v !== '-') main.push(v); };
  if (metric) add(`${metric.label} ${metric.text}`);
  if (note) add(note);
  switch (o.type) {
    case 'Agent':
      add(w.in(o.id, 'owns')[0]?.title);
      add(fmtValue('Agent', 'stage', p.stage));
      if (num(p.tokens90d) !== null && metric?.label !== '90일 토큰') add(`90일 토큰 ${fmtTokens(p.tokens90d)}`);
      break;
    case 'Person':
      if (num(p.tokens90d) !== null && metric?.label !== '90일 토큰') add(`90일 토큰 ${fmtTokens(p.tokens90d)}`);
      if (num(p.runs90d) !== null && metric?.label !== '90일 실행') add(`90일 실행 ${count(num(p.runs90d)!)}회`);
      if (p.isSuperuser === true) add('슈퍼유저');
      break;
    case 'LlmModel':
      add(String(p.provider ?? ''));
      add(fmtValue('LlmModel', 'network', p.network));
      add(`에이전트 ${count(agentNeighbors(c, o))}개`);
      break;
    case 'Workload':
      add(String(p.namespace ?? ''));
      add(fmtValue('Workload', 'role', p.role));
      break;
    case 'ModelServing':
      add(fmtValue('ModelServing', 'location', p.location));
      add(fmtValue('ModelServing', 'purpose', p.purpose));
      add(w.out(o.id, 'hostedBy')[0]?.title);
      break;
    case 'InfraNode': add(fmtValue('InfraNode', 'scope', p.scope)); break;
    case 'Gpu': add(String(p.model ?? '')); break;
    case 'Volume': add(fmtValue('Volume', 'kind', p.kind)); if (num(p.sizeGB) !== null) add(`${count(num(p.sizeGB)!)} GB`); break;
    case 'NetPolicy': add(String(p.namespace ?? '')); add(fmtValue('NetPolicy', 'kind', p.kind)); break;
    case 'NetEntry': add(fmtValue('NetEntry', 'kind', p.kind)); break;
    case 'DeployApp': add(fmtValue('DeployApp', 'sync', p.sync)); add(fmtValue('DeployApp', 'health', p.health)); break;
    case 'ApprovalAction':
      add(String(p.key ?? ''));
      add(p.exists === false ? '제품에 없음' : p.required === true ? '결재 필수' : '결재 필수 아님');
      break;
    case 'TokenQuotaPolicy':
      add(fmtValue('TokenQuotaPolicy', 'targetType', p.targetType));
      add(p.active === true ? '활성' : '비활성');
      add(`한도 ${fmtTokens(p.tokenLimit)}`);
      break;
    case 'Setting': add(String(p.key ?? '')); add(summarize(o, w, c.findings).sub); break;
    default: add(summarize(o, w, c.findings).sub);
  }
  const gaps = metric?.id === 'gaps' ? 0 : gapsOf(c, o.id).length;
  const facts: Fact[] = [...new Set(main)].slice(0, gaps ? 2 : 3).map((text) => ({ text }));
  if (metric && (metric.id === 'gaps' || metric.label.includes('실패')) && facts[0]) facts[0].bad = true;
  if (gaps) facts.push({ text: `보완 항목 ${count(gaps)}` });
  return facts;
}

/** 이름 · 별칭(모델 id · 설정 키 · 행위 키) · 식별자 · 글 속성 값으로 항목 찾기. */
export function searchObjects(w: World, text: string, limit = 8): SearchHit[] {
  const q = norm(text);
  if (q.length < 1) return [];
  const aliases = new Map<string, string[]>();
  namesOf(w).forEach((e) => e.objs.forEach((o) => aliases.set(o.id, [...(aliases.get(o.id) ?? []), e.key])));
  const scored: [number, Obj][] = [];
  w.objects.forEach((o) => {
    const keys = [norm(o.title), ...(aliases.get(o.id) ?? [])];
    let s = keys.some((t) => t === q) ? 100 : keys.some((t) => t.startsWith(q)) ? 80 : keys.some((t) => t.includes(q)) ? 60 : 0;
    if (!s && norm(o.id).includes(q)) s = 30;
    if (!s && Object.values(o.props).some((v) => typeof v === 'string' && v.length < 80 && norm(v).includes(q))) s = 20;
    if (s) scored.push([s + prioOf(o.type) - Math.min(20, norm(o.title).length / 4), o]);
  });
  return scored.sort((a, b) => b[0] - a[0] || ko(a[1].title, b[1].title)).slice(0, limit).map(([, o]) => ({ id: o.id, type: o.type, title: o.title, sub: OT[o.type]?.label ?? o.type }));
}

/** 자주 쓰는 질문(데이터에 있는 이름으로 만든다). */
export function examples(w: World): string[] {
  const out: string[] = [];
  const model = w.ofType('LlmModel').map((o) => ({ o, n: w.in(o.id, 'uses').filter((x) => x.type === 'Agent').length })).sort((a, b) => b.n - a.n)[0]?.o;
  // 모델 id 가 빈 값이면 이름으로 부른다(이름도 없으면 이 질문을 만들지 않는다)
  const id = String(model?.props.modelId || model?.title || '').trim();
  if (id) out.push(`${josa(id, '을', '를')} 쓰는 에이전트 중 위험도 평가가 없는 에이전트는?`);
  if (w.ofType('LlmModel').some((m) => m.props.network === 'external')) out.push('외부 모델을 쓰는 에이전트 중 배포된 에이전트');
  if (w.ofType('Agent').some((a) => num(a.props.tokens90d) !== null)) out.push('토큰을 가장 많이 쓰는 에이전트 5개');
  out.push('보완 항목이 가장 많은 에이전트');
  if (w.ofType('TokenDepth').length) out.push('토큰 한도 정책 밖 사용자');
  if (w.ofType('Workload').length) out.push('네트워크 정책 없는 워크로드');
  if (w.ofType('Gpu').length) out.push('GPU를 쓰는 워크로드');
  return out.slice(0, 7);
}
