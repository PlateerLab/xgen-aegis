// 토큰 한도 판정: 제품의 사용량 한도 판정 순서를 온톨로지 위에서 그대로 돌린다.
// 순서(xgen-workflow controller/workflow/utils/quota_check.py check_user_quota)
//   0 할당량 주체를 정한다. 주체가 없거나 면제 경로면 한도 없음
//   1 볼 층을 정한다(모든 모델 층, 모델을 아는 경로는 그 모델 층도)
//   2 활성 정책을 읽는다. 한도가 1 미만인 활성 정책이 하나라도 있으면 판정 불가
//   3 에이전트의 배포 상태에 맞는 정책만 남긴다(지배 군을 정하기 전에)
//   4 주체의 역할과 슈퍼유저 여부를 읽는다
//   5 층마다 지배 군 하나: 사용자 → 역할(개별) → 역할(전체) → 모든 비 관리자 → 모든 사용자
//   6 정책마다 사용량을 읽는다(역할(전체)는 풀 합산)
//   7 남은 한도 = 한도 − 사용량
//   8 두 층을 한꺼번에 평가한다. 차단 초과가 있으면 차단, 경고 초과만 있으면 경고
// 사용량은 정책 구성원 기준 값(QuotaUsage)이고, 배포 상태는 두 층 모두 원본 에이전트의 값으로 본다.

import { fmtSetting, fmtTokens } from './schema';
import type { Obj, World } from './world';

export type TargetType = 'user' | 'role' | 'role_total' | 'non_superusers' | 'all_users';
export const GROUP_ORDER: TargetType[] = ['user', 'role', 'role_total', 'non_superusers', 'all_users'];
export type TokenResult = 'pass' | 'warn' | 'blocked' | 'nolimit' | 'unavailable';
export const TOKEN_RESULT_LABEL: Record<TokenResult, string> = { pass: '통과', warn: '경고(통과)', blocked: '차단', nolimit: '한도 없음', unavailable: '판정 불가' };
export type TokenRoute = 'login' | 'deploy' | 'app_llm' | 'rsi' | 'schedule' | 'ai_chat';

export interface RouteFact { label: string; payer: 'runner' | 'owner'; layers: 'entry_node' | 'both' | 'general'; failOpen: boolean; superuserExempt: boolean; ref: string }
export const ROUTES: Record<TokenRoute, RouteFact> = {
  login: { label: '로그인 실행(본인 · 공유받은 에이전트)', payer: 'runner', layers: 'entry_node', failOpen: false, superuserExempt: false, ref: 'wf execution_core.py:823-874 · agent_geny.py:2223-2227' },
  deploy: { label: '배포 호출(API · 웹 링크 · OpenAI 호환 · 웹훅)', payer: 'owner', layers: 'entry_node', failOpen: false, superuserExempt: false, ref: 'wf execution.py:279-354 · openai_compat.py:184-204' },
  app_llm: { label: '앱 LLM', payer: 'owner', layers: 'both', failOpen: true, superuserExempt: false, ref: 'wf app_llm.py:965-982' },
  rsi: { label: 'RSI 정리', payer: 'owner', layers: 'both', failOpen: true, superuserExempt: false, ref: 'wf rsi_evolution.py:575-608' },
  schedule: { label: '예약 작업(에이전트 실행)', payer: 'runner', layers: 'entry_node', failOpen: false, superuserExempt: false, ref: 'wf scheduler_service.py:1222' },
  ai_chat: { label: 'AI Chat', payer: 'runner', layers: 'general', failOpen: false, superuserExempt: true, ref: 'wf usage_quota.py:37-45 · aiChatController.py:94-119' },
};

export interface PolicyVerdict { policy: string; limit: number; used: number; remaining: number; exceeded: boolean; onExceed: 'block' | 'warn'; pool: boolean }
export interface LayerVerdict { layer: 'all' | 'model'; checked: boolean; group: TargetType | null; shadowed: string[]; policies: PolicyVerdict[]; result: TokenResult; reason: string }
/** state: done 거친 단계 · stop 결과가 정해진 단계 · skip 거치지 않은 단계. */
export interface TokenStep { no: number; title: string; text: string; state: 'done' | 'skip' | 'stop' }
export interface TokenJudgement {
  payer: string | null;
  payerReason: string;
  deployed: boolean;
  /** 모든 모델 층, 그 모델 층 순서로 늘 두 줄. 이 판정이 보지 않은 층은 checked 가 false. */
  layers: LayerVerdict[];
  result: TokenResult;
  step: number;
  reason: string;
  steps: TokenStep[];
  /** 실행(턴) 뎁스의 값. modelCalls · toolCalls · maxIterations 는 단위 없는 숫자 글. */
  turn: { tokens: string; cost: string; modelCalls: string; toolCalls: string; maxIterations: string; context: string };
}

export const TOKEN_STEPS: { no: number; title: string }[] = [
  { no: 0, title: '할당량 주체' },
  { no: 1, title: '판정 층' },
  { no: 2, title: '활성 정책' },
  { no: 3, title: '배포 상태 범위' },
  { no: 4, title: '역할 · 슈퍼유저' },
  { no: 5, title: '지배 군' },
  { no: 6, title: '사용량' },
  { no: 7, title: '남은 한도' },
  { no: 8, title: '평가' },
];

const PAYER_REASON: Record<TokenRoute, string> = { login: '실행한 사용자', deploy: '배포 주인', app_llm: '에이전트 주인', rsi: '에이전트 주인', schedule: '예약을 등록한 사용자', ai_chat: '요청한 사용자' };
const GROUP_REASON: Record<TargetType, string> = { user: '사용자 정책 적용', role: '역할(개별) 정책 적용', role_total: '역할(전체) 풀 합산', non_superusers: '모든 비 관리자 정책 적용', all_users: '모든 사용자 정책 적용' };
const LAYER_LABEL = { all: '모든 모델', model: '이 모델' } as const;
const NO_PAYER = '할당량 주체 없음';
const SUPERUSER_EXEMPT = '슈퍼유저 면제 경로';
const NO_LAYER_POLICY = '이 층에 정책 없음';
const NO_SCOPE_POLICY = '배포 상태 범위에 맞는 정책 없음';
const NO_GROUP = '지배하는 정책 없음';
const ZERO_LIMIT = '한도 0 인 활성 정책으로 판정 불가';
const FAIL_OPEN = '판정에 실패한 경우 통과하는 경로';
const NOT_CHECKED = '판정하지 않는 층';

// Geny 턴과 그 밖 실행의 횟수 한도(wf server_host.py:37-38 · service/execution_budget/budget.py:26-27)
const TURN_CALLS = { geny: { model: 5000, tool: 20000 }, other: { model: 200, tool: 1000 } };

interface Pol { obj: Obj; target: TargetType; targetId: string | null; model: string | null; deployScope: string; limit: number; warn: boolean }
type Coverage = { uncovered: string[]; warnOnly: string[]; covered: string[] };
interface Ctx { active: Pol[]; valid: Pol[]; zero: Pol[]; usage: Map<string, Map<string, number>>; roles: Map<string, Set<string>>; coverage?: Coverage; unknown: string[] }

// World 는 바뀌지 않는 값이라 정책 · 사용량 색인과 coverage 결과를 World 마다 한 번만 만든다
const CTX = new WeakMap<World, Ctx>();

function ctx(w: World): Ctx {
  const hit = CTX.get(w);
  if (hit) return hit;
  const active = w.ofType('TokenQuotaPolicy')
    .filter((p) => p.props.active === true && GROUP_ORDER.includes(p.props.targetType as TargetType))
    .map((p): Pol => ({
      obj: p,
      target: p.props.targetType as TargetType,
      targetId: w.out(p.id, 'limits')[0]?.id ?? null,
      model: w.out(p.id, 'forModel')[0]?.id ?? null,
      deployScope: String(p.props.deployScope ?? 'all'),
      limit: Number(p.props.tokenLimit),
      warn: p.props.onExceed === 'warn',
    }));
  // 대상 유형을 모르는 활성 정책(제품 사실에 없는 유형): 이 정책이 누구에게 닿는지 몰라 한도 판정이 결론 내지 못한다(규칙은 판정 못 함)
  const unknown = w.objects.filter((p) => p.type === 'TokenQuotaPolicy' && p.props.active === true && (p.props.unverified === true || !GROUP_ORDER.includes(p.props.targetType as TargetType))).map((p) => p.id);
  const c: Ctx = { active, valid: active.filter((p) => p.limit >= 1), zero: active.filter((p) => !(p.limit >= 1)), usage: new Map(), roles: new Map(), unknown };
  CTX.set(w, c);
  return c;
}

const applies = (deployScope: string, deployed: boolean) => (deployScope === 'deployed' ? deployed : deployScope === 'undeployed' ? !deployed : true);
/** 모든 모델 층의 정책을 미배포 실행 · 배포 실행 순으로 가른다. */
const generalStates = (c: Ctx) => [false, true].map((deployed) => c.valid.filter((p) => p.model === null && applies(p.deployScope, deployed)));

function rolesOf(w: World, c: Ctx, personId: string): Set<string> {
  let r = c.roles.get(personId);
  if (!r) {
    r = new Set(w.out(personId, 'hasRole').map((x) => x.id));
    c.roles.set(personId, r);
  }
  return r;
}

function usageBy(w: World, c: Ctx, policyId: string): Map<string, number> {
  let m = c.usage.get(policyId);
  if (!m) {
    m = new Map();
    for (const q of w.out(policyId, 'logs')) {
      const person = q.type === 'QuotaUsage' ? w.out(q.id, 'usageOf')[0]?.id : undefined;
      if (person) m.set(person, (m.get(person) ?? 0) + (Number(q.props.usedTokens) || 0));
    }
    c.usage.set(policyId, m);
  }
  return m;
}

/** 한 층의 정책 가운데 이 사용자에게 처음 걸리는 군의 정책(policies)과 그 아래 군에서 걸렸을 정책(shadowed). */
function pick(w: World, c: Ctx, personId: string, layer: Pol[]): { group: TargetType | null; policies: Pol[]; shadowed: Pol[] } {
  const roles = rolesOf(w, c, personId);
  const superuser = w.get(personId)?.props.isSuperuser === true;
  const matched = layer.filter((p) =>
    p.target === 'user' ? p.targetId === personId
      : p.target === 'role' || p.target === 'role_total' ? !!p.targetId && roles.has(p.targetId)
        : p.target === 'non_superusers' ? !superuser : true);
  const group = GROUP_ORDER.find((g) => matched.some((p) => p.target === g)) ?? null;
  return { group, policies: matched.filter((p) => p.target === group), shadowed: matched.filter((p) => p.target !== group) };
}

/** QuotaUsage 가 없으면 0. 역할(전체)는 풀 사용량(값이 없으면 적용 구성원의 합). */
export function usedTokens(w: World, policyId: string, personId: string): number {
  const p = w.get(policyId);
  if (p?.props.targetType !== 'role_total') return usageBy(w, ctx(w), policyId).get(personId) ?? 0;
  if (typeof p.props.poolUsed === 'number') return p.props.poolUsed;
  return membersOf(w, policyId).filter((m) => m.included).reduce((n, m) => n + m.used, 0);
}

/** 한 층(modelId 가 null 이면 모든 모델 층)에서 이 사용자를 지배하는 군과 그 군의 정책. 한도가 1 미만인 정책은 보지 않는다. */
export function governing(w: World, personId: string, modelId: string | null, deployed: boolean): { group: TargetType | null; policies: Obj[]; shadowed: Obj[] } {
  const c = ctx(w);
  const g = pick(w, c, personId, c.valid.filter((p) => p.model === modelId && applies(p.deployScope, deployed)));
  return { group: g.group, policies: g.policies.map((p) => p.obj), shadowed: g.shadowed.map((p) => p.obj) };
}

/** 모든 모델 층 기준으로 미배포 · 배포 두 상태를 모두 본다. 돌려준 배열은 World 마다 한 벌이라 고치지 않는다. */
export function coverage(w: World): Coverage {
  const c = ctx(w);
  c.unknown.forEach((id) => w.get(id)); // 읽기 추적: 모르는 정책을 본 규칙은 판정 못 함

  if (c.coverage) return c.coverage;
  const out: Coverage = { uncovered: [], warnOnly: [], covered: [] };
  if (w.ofType('TokenDepth').length) {
    const states = generalStates(c);
    for (const person of w.ofType('Person')) {
      if (person.props.status === 'inactive') continue;
      const gs = states.map((layer) => pick(w, c, person.id, layer));
      if (gs.some((g) => !g.group)) out.uncovered.push(person.id);
      else if (gs.some((g) => g.policies.every((p) => p.warn))) out.warnOnly.push(person.id);
      else out.covered.push(person.id);
    }
  }
  c.coverage = out;
  return out;
}

/** 정책의 대상 사용자와 실제 적용 여부. 정책이 적용되는 배포 상태 중 하나에서라도 이 정책의 군이 지배하면 included. 적용 대상 · 사용량 큰 순. */
export function membersOf(w: World, policyId: string): { person: string; included: boolean; governedBy: TargetType | null; used: number }[] {
  const c = ctx(w);
  const obj = w.get(policyId);
  if (!obj || obj.type !== 'TokenQuotaPolicy') return [];
  const target = obj.props.targetType as TargetType;
  const targetId = w.out(policyId, 'limits')[0]?.id ?? null;
  const model = w.out(policyId, 'forModel')[0]?.id ?? null;
  const persons = target === 'user' ? w.out(policyId, 'limits').filter((p) => p.type === 'Person')
    : target === 'role' || target === 'role_total' ? (targetId ? w.in(targetId, 'hasRole').filter((p) => p.type === 'Person') : [])
      : w.ofType('Person').filter((p) => target === 'all_users' || p.props.isSuperuser !== true);
  const enforced = c.valid.some((p) => p.obj.id === policyId);
  const scope = String(obj.props.deployScope ?? 'all');
  const states = [false, true].filter((deployed) => applies(scope, deployed))
    .map((deployed) => c.valid.filter((p) => p.model === model && applies(p.deployScope, deployed)));
  const usage = usageBy(w, c, policyId);
  return persons
    .map((p) => {
      const groups = states.map((layer) => pick(w, c, p.id, layer).group);
      const included = enforced && groups.includes(target);
      return { person: p.id, included, governedBy: included ? target : groups.find((g) => g !== target) ?? groups[0] ?? null, used: usage.get(p.id) ?? 0 };
    })
    .sort((a, b) => Number(b.included) - Number(a.included) || b.used - a.used);
}

/** 사용자의 토큰 한도(모든 모델 층): 미배포 · 배포 실행 각각의 지배 군과 정책별 한도 · 사용량 · 남은 한도. 두 실행의 결과가 같으면 한 묶음. */
export function personQuota(w: World, personId: string): { label: string; group: TargetType | null; rows: { policy: Obj; limit: number; used: number; remaining: number; onExceed: 'block' | 'warn' }[] }[] {
  const c = ctx(w);
  const [idle, live] = generalStates(c).map((layer) => pick(w, c, personId, layer));
  const key = (g: typeof idle) => `${g.group}|${g.policies.map((p) => p.obj.id).join(',')}`;
  const blocks = key(idle) === key(live)
    ? [{ label: '미배포 · 배포 에이전트 실행', g: idle }]
    : [{ label: '미배포 에이전트 실행', g: idle }, { label: '배포 에이전트 실행', g: live }];
  return blocks.map(({ label, g }) => ({
    label,
    group: g.group,
    rows: g.policies.map((p) => {
      const used = usedTokens(w, p.obj.id, personId);
      return { policy: p.obj, limit: p.limit, used, remaining: p.limit - used, onExceed: p.warn ? 'warn' as const : 'block' as const };
    }),
  }));
}

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('ko-KR') : '-');

function turnOf(w: World, agent: Obj | undefined, model: Obj | undefined): TokenJudgement['turn'] {
  const setting = (key: string) => {
    const s = w.setting(key);
    return s ? fmtSetting(s.props.value, key) : '-';
  };
  const calls = agent?.props.engine === 'canvas' ? TURN_CALLS.other : TURN_CALLS.geny;
  const node = agent?.props.contextWindow;
  const catalog = model?.props.maxContext;
  const context = typeof node === 'number' && node > 0 ? `${fmtTokens(node)} 토큰`
    : typeof catalog === 'number' && catalog > 0 ? `자동(카탈로그 ${fmtTokens(catalog)} 토큰)`
      : node === 0 ? '자동' : '-';
  return { tokens: setting('EXECUTION_MAX_TOKENS'), cost: setting('EXECUTION_MAX_COST'), modelCalls: count(calls.model), toolCalls: count(calls.tool), maxIterations: count(agent?.props.maxIterations), context };
}

/** personId 는 실행한 사용자(주인 할당량 경로는 null 이어도 된다). modelId 가 null 이면 모든 모델 층만 본다. */
export function judgeToken(w: World, personId: string | null, agentId: string, modelId: string | null, route: TokenRoute = 'login'): TokenJudgement {
  const c = ctx(w);
  c.unknown.forEach((id) => w.get(id));
  const fact = ROUTES[route];
  const agent = w.get(agentId);
  const owner = w.in(agentId, 'owns').find((p) => p.type === 'Person')?.id ?? null;
  const payer = fact.payer === 'owner' ? owner : personId && w.has(personId) ? personId : null;
  const payerReason = PAYER_REASON[route];
  // AI Chat 은 에이전트 없이 판정해 미배포로 본다
  const deployed = route !== 'ai_chat' && agent?.props.stage === 'deployed';
  const model = fact.layers === 'general' || !modelId || !w.has(modelId) ? null : modelId;
  const turn = turnOf(w, agent, modelId ? w.get(modelId) : undefined);
  const name = (id: string) => w.get(id)?.title ?? id;

  const steps: TokenStep[] = [];
  const done = (no: number, text: string) => { steps.push({ no, title: TOKEN_STEPS[no].title, text, state: 'done' }); };
  const end = (result: TokenResult, step: number, reason: string, layers: LayerVerdict[]): TokenJudgement => {
    steps.push({ no: step, title: TOKEN_STEPS[step].title, text: reason, state: 'stop' });
    TOKEN_STEPS.slice(step + 1).forEach((s) => steps.push({ no: s.no, title: s.title, text: '', state: 'skip' }));
    return { payer, payerReason, deployed, layers, result, step, reason, steps, turn };
  };
  const blank = (layer: 'all' | 'model', checked: boolean, result: TokenResult, reason: string): LayerVerdict => ({ layer, checked, group: null, shadowed: [], policies: [], result, reason });
  const both = (checked: boolean, result: TokenResult, reason: string) => [
    blank('all', checked, result, reason),
    checked && !model ? blank('model', false, 'nolimit', NOT_CHECKED) : blank('model', checked, result, reason),
  ];

  // 0 할당량 주체
  if (!payer) return end('nolimit', 0, NO_PAYER, both(false, 'nolimit', NO_PAYER));
  if (route === 'ai_chat') {
    const scope = String(w.setting('AI_CHAT_QUOTA_SCOPE')?.props.value ?? 'off');
    // 게스트만 대상으로 두는 값은 게스트 계정이 있는 판의 설정에만 있다
    const guest = scope === 'guest' && w.out(payer, 'hasRole').some((r) => r.props.guest === true || r.props.key === 'guest');
    if (scope !== 'all' && !guest) {
      const why = scope === 'guest' ? 'AI Chat 한도는 게스트만 대상' : 'AI Chat 한도 적용 안 함';
      return end('nolimit', 0, why, both(false, 'nolimit', why));
    }
  }
  if (fact.superuserExempt && w.get(payer)?.props.isSuperuser === true) return end('nolimit', 0, SUPERUSER_EXEMPT, both(false, 'nolimit', SUPERUSER_EXEMPT));
  done(0, `${payerReason} · ${name(payer)}`);

  // 1 판정 층
  done(1, model ? `${LAYER_LABEL.all} 층 · ${LAYER_LABEL.model} 층(${name(model)})` : `${LAYER_LABEL.all} 층`);

  // 2 활성 정책
  if (c.zero.length) {
    const why = `${ZERO_LIMIT}(${c.zero[0].obj.title})`;
    return fact.failOpen ? end('pass', 2, `${why} · ${FAIL_OPEN}`, both(true, 'pass', FAIL_OPEN)) : end('unavailable', 2, why, both(true, 'unavailable', ZERO_LIMIT));
  }
  const keys: ('all' | 'model')[] = model ? ['all', 'model'] : ['all'];
  const inLayer = { all: c.valid.filter((p) => p.model === null), model: model ? c.valid.filter((p) => p.model === model) : [] };
  if (keys.every((k) => !inLayer[k].length)) return end('nolimit', 2, '판정 층에 정책 없음', both(true, 'nolimit', NO_LAYER_POLICY));
  done(2, `활성 정책 ${c.active.length}개 · 판정 층의 정책 ${keys.reduce((n, k) => n + inLayer[k].length, 0)}개`);

  // 3 배포 상태 범위
  const scoped = { all: inLayer.all.filter((p) => applies(p.deployScope, deployed)), model: inLayer.model.filter((p) => applies(p.deployScope, deployed)) };
  const emptyWhy = (k: 'all' | 'model') => (inLayer[k].length ? NO_SCOPE_POLICY : NO_LAYER_POLICY);
  if (keys.every((k) => !scoped[k].length)) {
    return end('nolimit', 3, NO_SCOPE_POLICY, [blank('all', true, 'nolimit', emptyWhy('all')), blank('model', model !== null, 'nolimit', model ? emptyWhy('model') : NOT_CHECKED)]);
  }
  done(3, `${deployed ? '배포' : '미배포'} 실행 · 남은 정책 ${keys.reduce((n, k) => n + scoped[k].length, 0)}개`);

  // 4 역할 · 슈퍼유저
  const roleNames = w.out(payer, 'hasRole').map((r) => r.title);
  done(4, `역할 ${roleNames.join(', ') || '없음'}${w.get(payer)?.props.isSuperuser === true ? ' · 슈퍼유저' : ''}`);

  // 5 지배 군
  const picked = { all: pick(w, c, payer, scoped.all), model: pick(w, c, payer, scoped.model) };
  if (keys.every((k) => !picked[k].group)) {
    const why = (k: 'all' | 'model') => (scoped[k].length ? NO_GROUP : emptyWhy(k));
    return end('nolimit', 5, NO_GROUP, [blank('all', true, 'nolimit', why('all')), blank('model', model !== null, 'nolimit', model ? why('model') : NOT_CHECKED)]);
  }
  done(5, keys.map((k) => `${LAYER_LABEL[k]}: ${picked[k].group ? GROUP_REASON[picked[k].group!] : NO_GROUP}`).join(' · '));

  // 6 사용량 · 7 남은 한도 · 8 평가
  const layers = (['all', 'model'] as const).map((k): LayerVerdict => {
    if (!keys.includes(k)) return blank(k, false, 'nolimit', NOT_CHECKED);
    const g = picked[k];
    if (!g.group) return blank(k, true, 'nolimit', scoped[k].length ? NO_GROUP : emptyWhy(k));
    const policies = g.policies.map((p): PolicyVerdict => {
      const used = usedTokens(w, p.obj.id, payer);
      return { policy: p.obj.id, limit: p.limit, used, remaining: p.limit - used, exceeded: used >= p.limit, onExceed: p.warn ? 'warn' : 'block', pool: p.target === 'role_total' };
    });
    const over = policies.filter((v) => v.exceeded);
    const result: TokenResult = over.some((v) => v.onExceed === 'block') ? 'blocked' : over.length ? 'warn' : 'pass';
    return { layer: k, checked: true, group: g.group, shadowed: g.shadowed.map((p) => p.obj.id), policies, result, reason: GROUP_REASON[g.group] };
  });
  const judged = layers.filter((l) => l.group);
  const all = judged.flatMap((l) => l.policies.map((v) => ({ l, v })));
  done(6, all.map(({ v }) => `${name(v.policy)} ${fmtTokens(v.used)}`).join(' · '));
  done(7, all.map(({ v }) => `${name(v.policy)} ${fmtTokens(v.remaining)}`).join(' · '));
  const result: TokenResult = judged.some((l) => l.result === 'blocked') ? 'blocked' : judged.some((l) => l.result === 'warn') ? 'warn' : 'pass';
  const at = (l: LayerVerdict) => (l.layer === 'model' ? `${LAYER_LABEL.model} 층 · ` : '');
  const hit = result === 'pass'
    ? all.reduce((a, b) => (b.v.remaining < a.v.remaining ? b : a))
    : all.find(({ v }) => v.exceeded && v.onExceed === (result === 'blocked' ? 'block' : 'warn'))!;
  const reason = result === 'pass'
    ? `${at(hit.l)}${GROUP_REASON[hit.l.group!]} · 남은 한도 ${fmtTokens(hit.v.remaining)} 토큰`
    : `${at(hit.l)}${GROUP_REASON[hit.l.group!]} · ${name(hit.v.policy)} 사용량 ${fmtTokens(hit.v.used)} / 한도 ${fmtTokens(hit.v.limit)} 토큰`;
  return end(result, 8, reason, layers);
}
