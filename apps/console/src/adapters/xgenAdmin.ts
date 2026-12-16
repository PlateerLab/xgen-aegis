// Normalize 단계: XGEN 관리 API 원본(tools/sync-xgen.py 가 모은 것)을 온톨로지 오브젝트 · 링크로 옮긴다.
// 같은 함수를 공개 사이트(이름 가림)와 제품 관리 화면(실명, 관리자 세션으로 바로 읽음)이 함께 쓴다.
// 규칙은 사례를 모른다. 여기서 만든 그래프에 rules.ts 가 그대로 돈다.
//
// 아이디는 원본의 키에서 만든다(사람 u-<id>, Geny wf-<workflow_id>, 결재 행위 act-<action_type>, Geny 별 자원 ws- · sbx- · snap- · mem-<workflow_id>, 토큰 한도 정책 tq-<id> …).
// 그래서 다시 읽어도 같은 대상은 같은 아이디라, 두 번 읽은 결과를 비교하면 바뀐 것만 나온다(증분).

import type { ShippedPlan } from '../model/fixPlan';
import { parseEvidence } from '../model/evidence';
import { ALWAYS_ON_FAMILIES, BUNDLE_EFFECTS, CODE_FACT_LINKS, CODE_LOCKED_BUNDLES, RESOURCE_GATES, DEPLOY_TEMPLATES, EVIDENCE_REPOS, FACT_BASIS, GENY, MCP_SERVER_FACTS, PLATFORM_FACT_IDS, REC_MODEL_LIMIT, SETTING_TARGETS, fillDeploy, gateLinks } from '../cases/geny';
import { buildBaseline, type OrgValues } from '../model/baseline';
import { modelCapped } from '../model/rules';
import { ACTION_TYPES, LT, NEAR_PCT, OT, fmtValue, registerPlaces, registerSettings, registerTypes, setPolicy, type DynamicType } from '../model/schema';
import { registerContractOps } from '../model/manage';
import { World, type CaseData, type Link, type Menu, type Obj } from '../model/world';
import { addActivity } from './activity';
import { addInfra, brand, type InfraRaw } from './infra';
import { addRights, addSettingGroups, addSettings } from './rights';
import { addIncidents } from './incidents';
import { addScreenLists } from './screens';
import { addUsage } from './usage';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

export interface AdminRaw {
  readAt: string;
  base: string;
  data: Record<string, J>;
  /** 인프라 원본(tools/sync-infra.py). 없으면 인프라 Object 를 만들지 않는다 */
  infra?: InfraRaw;
  /** 원본 키별 응답 코드(200 · 404 · 'quiet' 읽지 않기로 한 경로 …) */
  status?: Record<string, number | string>;
  /** 가지별 사실 덮어쓰기(설치 폴더의 fact-overlays.json): 사실을 읽은 가지와 코드가 다른 가지에서 다시 읽은 결과.
   *  가지 → 사실 id → { evidence: 그 가지의 근거 줄, props: 고친 값, title: 그 가지의 이름, absent: 그 가지에 없음 } */
  factOverlays?: Record<string, Record<string, { evidence?: string; props?: Obj['props']; title?: string; absent?: boolean }>>;
  /** 설치가 돌리는 제품 가지(tools/branches.py): 저장소 → 가지 · 어디서 알았나, 정하지 못한 저장소의 기본값 */
  branches?: { repos?: Record<string, { branch: string; from: string }>; default?: { branch: string; from: string } | null };
  /** 서버가 잠시 답하지 못해 앞 판 값을 이어 쓴 원본 → 그 값을 읽은 시각(tools/sync-xgen.py) */
  carried?: Record<string, string>;
  /** 끝까지 읽지 못한 원본: 원본 키 → 읽은 수 · 전체 수(전체 수를 모르면 null, tools/sync-xgen.py) */
  partial?: Record<string, { kept: number; total: number | null }>;
  /** 원본 키별로 읽은 경로 */
  urls?: Record<string, string>;
  /** 그 설치가 돌리는 프론트 판의 화면 계약(tools/scan-screens.mjs). 관리 권한에 메뉴 이름 · 화면 유무를 붙인다 */
  screens?: J;
  /** 그 설치가 돌리는 제품 판의 도구 묶음 정의(tools/scan-kinds.py: 노드 → 묶음, 기본 도구 패밀리 → 묶음, 잠금) */
  kinds?: J;
  /** 오류 출처(tools/scan-errors.py): sources 는 함수 → 제품 저장소 */
  errorSources?: J;
  /** 제품 사실 근거 줄 확인(tools/scan-facts.mjs): results 는 근거 열쇠 → same · changed · gone · unknown */
  facts?: J;
  /** 수집 계정: 그 계정의 로그인이 울리는 알림 규칙은 장애 알림에서 뺀다 */
  collector?: { user_id?: string | number | null; loginAlertRules?: string[] };
  /** 배포된 에이전트의 시스템 프롬프트 판정(tools/judge-prompts.py): workflow_id → 판정 · 근거 · 판정 모델 · 판정 시각, 판정하지 못했으면 unread 에 까닭 */
  promptJudge?: { agents?: Record<string, { verdict?: string; reason?: string; model?: string; at?: string; unread?: string }> };
}

export interface AdaptOptions {
  /** 공개 주소에 올릴 때: 사람 · 자원 이름을 가린다(사람은 가명이 있으면 가명, 없으면 번호. 구조와 설정 값은 그대로). */
  mask: boolean;
  /** 가리는 중에도 에이전트 이름은 보이게 할 때: 원래 이름을 받아 화면에 낼 이름을 돌려준다(이름 속 사람 · 고객사 이름을 바꾸는 일은 부르는 쪽이 한다). 빈 값을 돌려주면 번호로 낸다.
   *  결재선 · 결재 양식 · 토큰 한도 정책 · 역할의 이름도 이 함수를 거쳐 보인다. */
  agentName?: (name: string) => string;
  /** 가리는 중에 사용자를 번호 대신 가명으로 낼 때: 사용자 id → 가명(실제 이름과 겹치지 않는 이름) */
  personName?: (userId: string) => string;
}

// 관리 API 에 없는 동작(코드에서 확인한 것)은 Geny 시험 데이터의 같은 오브젝트를 그대로 가져온다. 근거는 Geny 동작 화면.
const CODE_FACT_IDS = [
  'set-apfail', 'set-deployfb', 'set-frozenfail', 'set-subagent', 'set-rsi', 'set-memscope', 'set-confine', 'set-egress',
  'set-subypass', 'set-tpscope', 'set-sharerun', 'set-recall', 'set-quotafail', 'set-rsirec', 'set-unclassified', 'set-newtool', 'set-ceiling',
  'gt-fs', 'gt-pkg', 'gt-read', 'gt-forge', 'gt-job', 'gt-memory', 'gt-self', 'gt-app', 'gt-device',
  'sbx', 'cp-prompt', 'ssh-personal',
  'act-mcp', 'act-api', 'act-toolex', 'act-toolperm', 'act-job-create', 'act-ssh', 'act-freeze', 'act-duplicate',
  'ex-agent-api', 'ex-agent-public', 'ex-app-share', 'ex-app-api',
  // 자원 종류 · 토큰 관리 뎁스 · 인증 토큰 · 키 · 제품에 없는 결재 행위와 설정 · 권고 정책
  ...PLATFORM_FACT_IDS,
];

// 워크플로 노드 → 도구 묶음: xgen-workflow service/tool_permission/kinds.py @ a3d799e5 와 같은 두 표(정확 id → 접두어 순서로 찾음).
// 설치의 제품 판을 읽은 묶음 정의(raw.kinds)가 없을 때, 제품 판을 확인한 경우에만 쓴다
const KIND_EXACT: Record<string, string> = {
  'document_loaders/CollectionIndexer': 'rag_index',
  'mcp/brave_search_mcp': 'web', 'mcp/tavily_search_mcp': 'web', 'mcp/meta_search_mcp': 'web', 'mcp/naver_news_mcp': 'web', 'mcp/naver_datalab_mcp': 'web', 'mcp/epg_daum_mcp': 'web', 'mcp/epg_naver_mcp': 'web', 'mcp/product_search_mcp': 'web', 'mcp/WebAutomationMCP': 'web',
  'mcp/DatabaseLoader': 'db', 'mcp/DatabaseReader': 'db', 'mcp/DatabaseToolLoader': 'db',
  'mcp/slack_mcp': 'msg', 'tools/send_email': 'msg', 'tools/xgen_smtp': 'msg',
  'mcp/github_mcp': 'git', 'mcp/gitlab_mcp': 'git', 'mcp/atlassian_mcp': 'work', 'mcp/ms365_mcp': 'work',
  'mcp/APICollectionLoader': 'api', 'mcp/MCPLoader': 'mcp', 'tools/comfyui': 'image', 'mcp/nano_banana_mcp': 'image',
  'tools/workflow_run': 'workflow', 'tools/workflow_tool': 'workflow', 'tools/for_each_workflow': 'workflow', 'tools/sub_agent': 'workflow',
  'mcp/postgresql_mcp': 'pgmcp',
};
const KIND_PREFIX: [string, string][] = [['document_loaders/', 'rag'], ['file_system/', 'file'], ['api_loader/', 'api']];
// 자원 타입은 묶음과 따로. McpServer 는 MCPLoader(session_id)만 만든다. 내장 MCP 노드(ms365 · product_search · brave …)는 묶음만.
type ResType = 'McpServer' | 'DbConnection' | 'ApiTool' | 'FileStore' | 'Collection';
/** API 도구 노드의 tool_id(「xgen-tool:v1:{json}」)에서 함수 이름. 없으면 빈 문자열. */
function apiFunctionOf(toolId: unknown): string {
  const s = String(toolId ?? '');
  const m = /^xgen-tool:v\d+:(\{.*\})$/.exec(s);
  // 옛 노드는 tool_id 에 함수 이름을 그대로 둔다
  if (!m) return /^[A-Za-z_][\w.\-]{1,79}$/.test(s) ? s : '';
  try {
    const fn = (JSON.parse(m[1]) as { function_id?: unknown }).function_id;
    return typeof fn === 'string' && /^[\w.\-]{2,80}$/.test(fn) ? fn : '';
  } catch {
    return '';
  }
}
const RES_EXACT: Record<string, { type: ResType; label: string }> = {
  'mcp/MCPLoader': { type: 'McpServer', label: 'MCP 서버' },
  'mcp/DatabaseLoader': { type: 'DbConnection', label: 'DB 연결' }, 'mcp/DatabaseReader': { type: 'DbConnection', label: 'DB 연결' }, 'mcp/DatabaseToolLoader': { type: 'DbConnection', label: 'DB 연결' },
  'mcp/APICollectionLoader': { type: 'ApiTool', label: 'API 도구' },
};
// Collection 은 params.collection_name 이 있는 노드만 만든다
const RES_PREFIX: [string, { type: ResType; label: string }][] = [['api_loader/', { type: 'ApiTool', label: 'API 도구' }], ['file_system/', { type: 'FileStore', label: '파일 저장소' }], ['document_loaders/', { type: 'Collection', label: '지식 컬렉션' }]];
const TOOL_OF_NODE: Record<string, string> = { 'memory/db_memory_v3': 'gt-memory' };
// 평문 비밀값 칸 이름 앞에 붙이는 노드 이름(자원이 아닌 노드)
const NODE_LABEL: Record<string, string> = { 'tools/send_email': '메일 보내기', 'tools/comfyui': '이미지 생성', 'tools/workspace_dev': '업무 도구', 'memory/db_memory_v3': '대화 기억' };
const RES_ID_PREFIX: Record<ResType, string> = { Collection: 'kb', ApiTool: 'api', McpServer: 'mcp', DbConnection: 'db', FileStore: 'st' };
const kindOf = (fn: string) => KIND_EXACT[fn] ?? KIND_PREFIX.find(([p]) => fn.startsWith(p))?.[1];
const resOf = (fn: string) => RES_EXACT[fn] ?? RES_PREFIX.find(([p]) => fn.startsWith(p))?.[1];

// 설치마다 다른 조직 값(기준안이 쓰는 값). 메일 도메인은 원본 사용자 메일에서 가장 많은 도메인이다.
// 공개 화면은 원본 메일 · 호출 대상을 싣지 않으므로 이름만 보인다(기준안 미리보기의 값 표기)
const orgFrom = (users: J[]): OrgValues => {
  const n = new Map<string, number>();
  users.forEach((u) => { const m = /@([^@\s]+)$/.exec(String(u?.email ?? '')); if (m) n.set(m[1].toLowerCase(), (n.get(m[1].toLowerCase()) ?? 0) + 1); });
  const top = [...n.entries()].sort((a, b) => b[1] - a[1])[0];
  return top ? { mailDomain: top[0] } : {};
};
const PUBLIC_ORG: OrgValues = { mailDomain: '사내 메일 도메인', apiHosts: '사내 시스템 호스트' };

const STAGE: Record<string, string> = { idle: 'idle', development: 'idle', deployed: 'deployed', pending_approval: 'pending', revoked: 'revoked', rejected: 'rejected' };
const RISK: Record<string, string> = { critical: 'critical', high: 'high', medium: 'medium', low: 'low', 안전: 'low' };
const REQ: Record<string, string> = { pending: 'pending', approved: 'approved', rejected: 'rejected', canceled: 'canceled', cancelled: 'canceled' };
const EXC: Record<string, string> = { active: 'active', version_changed: 'version_changed', expired: 'expired', revoked: 'revoked' };
const truthy = (v: unknown) => v === true || String(v).toLowerCase() === 'true';
const short = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h.toString(36).slice(0, 5); };

// ── 자원 · 토큰 · 모델 ──
const MB = 1048576;
/** 바이트 → 정수 MB. 값이 없으면 undefined(읽지 못한 값은 0 과 구분해 비운다). */
const toMB = (b: unknown) => (typeof b === 'number' && Number.isFinite(b) ? Math.round(b / MB) : undefined);
const int = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? undefined : Math.round(Number(v)));
/** 값이 있는 속성만 남긴다. */
const filled = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as Obj['props'];
/** 목록 응답의 줄: 그대로 목록이거나 이름 붙은 칸 아래 목록(동기화가 줄인 모양과 관리 API 원본 모양을 함께 받는다). */
const rowsOf = (body: J, ...names: string[]): J[] => (Array.isArray(body) ? body : names.map((n) => body?.[n]).find(Array.isArray) ?? []);
// 한도 판정이 쓰는 제공사 이름 정리(xgen-workflow quota_resolution.py:85)와 자체 호스팅 제공사(service/observability/pricing.py:76-77)
const PROVIDER_ALIAS: Record<string, string> = { gemini: 'google', deepseek: 'vllm' };
const providerOf = (p: unknown) => { const s = String(p ?? '').trim().toLowerCase(); return PROVIDER_ALIAS[s] ?? s; };
const SELF_HOSTED = ['vllm', 'hosted_vllm', 'sgl', 'sglang', 'ollama', 'llama_cpp', 'llamacpp', 'llama-cpp', 'xgen-model'];
const modelIdOf = (provider: string, modelId: string) => `llm-${provider}-${short(modelId)}`;
// 토큰 한도 정책: 대상 유형의 뎁스는 같은 키를 가진 토큰 관리 뎁스 항목, 값 표기는 스키마 선택지(모르는 값이 와도 정책은 만들고 값은 원문 그대로 둔다)
const depthOf = (objects: Obj[], target: unknown) => objects.find((x) => x.type === 'TokenDepth' && x.props.key === target)?.id;
// 기본 도구 패밀리 스위치(GENY_TOOLS_<패밀리>_ENABLED, builtin_tools.py:61-101). 설정하지 않은 패밀리는 허용
const TOOL_FAMILIES = ['web', 'parsing', 'ssh', 'workflow', 'filesystem', 'shell', 'audio', 'agent_builder'];
// 자원 관리 API 의 한도 정책 칸(바이트) → 한도 설정 키 · 이름. 현재값은 policy, 배포 기본값은 policy.deployment 에서 읽는다(못 읽으면 미연결)
const LIMIT_FIELD: Record<string, [string, string]> = {
  AGENT_RESOURCE_WORKSPACE_DEFAULT_MB: ['workspace_default_bytes', '작업 공간 기본 한도'], AGENT_RESOURCE_WORKSPACE_MAX_MB: ['workspace_max_bytes', '작업 공간 사용자 최대'],
  AGENT_RESOURCE_SANDBOX_DEFAULT_MB: ['sandbox_default_bytes', '샌드박스 기본 한도'], AGENT_RESOURCE_SANDBOX_MAX_MB: ['sandbox_max_bytes', '샌드박스 사용자 최대'],
};
/** 설정 키 → 새 설정 Object 의 아이디 */
const settingIdOf = (key: string) => `set-${key.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
/** 설치가 돌리는 제품 판: 인프라 원본의 제품 이미지 경로(<레지스트리>/<제품>/<가지>/<저장소>:<태그>)에서 저장소마다 가지를 읽는다 */
function productBranches(infra: J): Map<string, string> {
  const out = new Map<string, string>();
  ((infra?.argocd ?? []) as J[]).forEach((app) => ((app?.images ?? []) as string[]).forEach((img) => {
    const m = /\/([^/:]+)\/([^/:]+):[^/]*$/.exec(String(img));
    if (m && !out.has(m[2])) out.set(m[2], m[1]);
  }));
  return out;
}
/** 설치의 배포 값: 인프라 원본의 ConfigMap 데이터 · 워크로드 환경 변수(값으로 적힌 것) · 러너 설정. 키 → 값(여러 곳이 다르면 처음 본 값) */
function deployValues(infra: J): Map<string, string> {
  const out = new Map<string, string>();
  const put = (k: unknown, v: unknown) => { if (typeof k === 'string' && v !== undefined && v !== null && typeof v !== 'object' && !out.has(k)) out.set(k, String(v)); };
  Object.entries((infra?.sandbox?.config ?? {}) as Record<string, J>).forEach(([k, v]) => put(k, v));
  ((infra?.config?.configMaps ?? []) as J[]).forEach((c) => Object.entries((c?.data ?? {}) as Record<string, J>).forEach(([k, v]) => { if (!/^<\d+ chars>$/.test(String(v))) put(k, v); }));
  ((infra?.workloads ?? []) as J[]).forEach((w) => ((w?.containers ?? []) as J[]).forEach((c) => ((c?.env ?? []) as J[]).forEach((e) => put(e?.name, e?.value))));
  return out;
}

export function fromAdminApis(raw: AdminRaw, opt: AdaptOptions): CaseData {
  const d = raw.data;
  // 사람: 가명이 있으면 가명, 가리면 번호, 아니면 실제 이름. 이름이 있는 통제(결재선 · 양식 · 정책 · 역할): 가리면 이름을 바꿔 보이고(없으면 번호)
  const personTitle = (uid: unknown, real: unknown) => (opt.personName ? opt.personName(String(uid)) : opt.mask ? `사용자 #${uid}` : String(real ?? ''));
  const shownName = (name: unknown, fallback: string) => brand((!opt.mask ? String(name ?? '') || fallback : (opt.agentName && String(name ?? '').trim() ? opt.agentName(String(name)) : '') || fallback));
  // 원본을 읽었는가(200, 또는 서버가 잠시 답하지 못해 앞 판 값을 이은 것). 동기화 결과가 없던 옛 원본(status 없음)은 값이 있으면 읽은 것으로 본다
  const read = (k: string) => (raw.status ? (raw.status[k] === 200 || !!raw.carried?.[k]) && d[k] !== undefined && d[k] !== null : d[k] !== undefined && d[k] !== null);
  // 화면에 보이는 이름 속 제품 이름은 대문자 XGEN(infra.ts brand)
  const agentTitle = (name: unknown, id: unknown) => brand(opt.agentName ? opt.agentName(String(name ?? '')) || `Geny #${id}` : opt.mask ? `Geny #${id}` : String(name ?? ''));
  const objects: Obj[] = [];
  const links: Link[] = [];
  const has = new Set<string>();
  const linkKeys = new Set<string>();
  const o = (id: string, type: string, title: string, props: Obj['props'] = {}) => { if (!has.has(id)) { has.add(id); objects.push({ id, type, title, props }); } return id; };
  const l = (type: string, from: string, to: string, order?: number) => {
    const k = `${type}\u0000${from}\u0000${to}`;
    if (has.has(from) && has.has(to) && !linkKeys.has(k)) { linkKeys.add(k); links.push({ type, from, to, order }); }
  };
  const cfg: Record<string, J> = Object.fromEntries(((d.config?.persistent_summary?.configs) ?? []).map((c: J) => [c.env_name, c.current_value]));

  // 코드에서 확인한 동작 · 내장 도구 · 샌드박스 · 외부 노출 경로(이들끼리의 링크는 오브젝트를 다 만든 뒤 CODE_FACT_LINKS 로)
  GENY.objects.filter((x) => CODE_FACT_IDS.includes(x.id)).forEach((x) => o(x.id, x.type, x.title, { ...x.props }));
  // 제품 판: 설치가 돌리는 저장소마다 가지(tools/branches.py: 설치 파일 · 이미지 · 번들 지문). 옛 원본(branches 없음)이면 이미지 경로에서
  const branches = raw.branches ? new Map(Object.entries(raw.branches.repos ?? {}).map(([r, v]) => [r, v.branch])) : productBranches(raw.infra);
  const branchOf = (repo: string) => branches.get(repo) ?? raw.branches?.default?.branch;
  const onBasis = (repo: string) => branchOf(repo) === FACT_BASIS.branch;
  // 근거 줄이 없는 표(도구 묶음 성격 · 코드 잠금 · 자체 호스팅 제공사 · 제품에 없는 결재 행위)는 사실을 읽은 가지와 같은 설치에서만 쓴다
  const factsVerified = Object.keys(FACT_BASIS.commits).every(onBasis);
  const basis = `${FACT_BASIS.branch} · ${Object.entries(FACT_BASIS.commits).map(([r, c]) => `${r}@${c}`).join(' · ')}`;
  // 근거 줄 확인(tools/scan-facts.mjs): 근거 줄마다 설치 가지에서 근거 커밋 뒤 바뀌었는지.
  //  사실을 읽은 가지와 같은 설치: 바뀐 근거가 있어도 판정하고 「근거 재확인 필요」(staleRefs)만 단다(줄이 바뀐 것이 사실이 바뀐 것은 아니다)
  //  다른 가지의 설치: 근거 줄이 모두 그대로인 사실만 그 설치의 사실로 본다. 바뀌었거나 없어졌거나 읽지 못한 줄이 있으면 「판 확인 안 됨」
  //  확인 결과가 없는 설치(제품 저장소가 없음): 근거 저장소의 가지가 사실을 읽은 가지와 같아야 한다
  const factResults: Record<string, string> | undefined = raw.facts?.results;
  // 가지별 사실 덮어쓰기(설치 폴더의 fact-overlays.json): 사실의 근거 저장소가 도는 가지에서 다시 읽은 결과가 있으면 그것으로.
  // 그 가지에 없는 것(absent)은 그래프에서 빼고, 다르게 동작하는 것은 속성을 고치고, 근거 줄은 그 가지의 것으로 바꾼다
  const factBranch = (x: Obj) => { const r = parseEvidence(x.props.evidence, EVIDENCE_REPOS, FACT_BASIS.commits)[0]; return r ? branchOf(r.repo) : raw.branches?.default?.branch; };
  const reread = new Set<string>();
  // 덮어쓰기를 아직 거치지 않은 항목에 건다. 사실 표의 항목은 여기서, 어댑터가 뒤에 만든 코드 사실(기본 도구 패밀리 등)은 항목을 다 만든 뒤 한 번 더
  const overlaid = new Set<string>();
  const overlay = () => {
    for (let i = objects.length - 1; i >= 0; i--) {
      const x = objects[i];
      if (overlaid.has(x.id)) continue;
      overlaid.add(x.id);
      const b = factBranch(x);
      const ov = b ? raw.factOverlays?.[b]?.[x.id] : undefined;
      if (!ov) continue;
      if (ov.absent) {
        objects.splice(i, 1); has.delete(x.id);
        for (let k = links.length - 1; k >= 0; k--) if (links[k].from === x.id || links[k].to === x.id) links.splice(k, 1);
        continue;
      }
      if (ov.props) Object.assign(x.props, ov.props);
      if (ov.title) x.title = ov.title;
      if (ov.evidence) { x.props.evidence = ov.evidence; reread.add(x.id); }
    }
  };
  overlay();
  /** 근거 글이 있는 사실이 이 설치에서 확인됐나(근거 글이 없으면 표와 같이 가지 일치) */
  const factOk = (evidence: unknown) => {
    const refs = parseEvidence(evidence, EVIDENCE_REPOS, FACT_BASIS.commits);
    return refs.length ? refs.every((r) => onBasis(r.repo) || factResults?.[r.key] === 'same') : factsVerified;
  };
  const settle = (x: Obj) => {
    x.props.basis = reread.has(x.id) ? `${factBranch(x)} 에서 다시 읽음` : basis;
    if (!factOk(x.props.evidence)) x.props.unverified = true;
  };
  objects.forEach(settle);
  const markStale = (x: Obj) => {
    if (!factResults) return;
    const refs = parseEvidence(x.props.evidence, EVIDENCE_REPOS, FACT_BASIS.commits);
    // 근거 줄을 하나도 확인하지 못한 판(붙인 곳: 서버가 자기 커밋을 알려 주지 않는다)이면 근거 줄이 없는 표의 사실도 이 서버 판 미확인이다
    const stale = refs.length
      ? refs.filter((r) => factResults[r.key] !== 'same').map((r) => `${r.repo} ${r.path}:${r.key.split(':').pop()}(${factResults[r.key] ?? 'unknown'})`)
      : Object.keys(factResults).length ? [] : [`${FACT_BASIS.branch} 코드 표(unknown)`];
    if (stale.length) x.props.staleRefs = stale;
  };
  objects.forEach(markStale);
  // 설치의 배포 값(인프라 원본)과 관리 API 가 알려 주는 배포 값: 배포 값 사실과 사실 글 속 배포 값 자리를 이 값으로 채운다
  const deploy = deployValues(raw.infra);
  const policyMB = (b: unknown) => { const v = toMB(b); return v === undefined ? undefined : String(v); };
  Object.entries(LIMIT_FIELD).forEach(([k, [f]]) => { const v = policyMB(d.genyLimits?.policy?.deployment?.[f]); if (v !== undefined) deploy.set(k, v); });
  const idle = int(d.genySandboxes?.worker_idle_ttl_s);
  if (idle !== undefined) deploy.set('SANDBOX_WORKER_IDLE_TTL_S', String(idle));
  objects.filter((x) => x.type === 'Setting' && x.props.readFrom === 'code').forEach((x) => {
    const v = deploy.get(String(x.props.key));
    if (v !== undefined) Object.assign(x.props, { value: v, readFrom: 'deploy' });
  });
  Object.entries(DEPLOY_TEMPLATES).forEach(([id, props]) => {
    const x = objects.find((y) => y.id === id);
    if (x) Object.entries(props).forEach(([k, t]) => { x.props[k] = fillDeploy(t, deploy, factOk(x.props.evidence)); });
  });
  // 운영 설정: 설치의 설정 카탈로그 전부(사실의 설정도 설치에 그 키가 있으면 설치 값으로). 메뉴는 그 설정을 보이는 화면
  const sameApi = (a: unknown, b: unknown) => String(a ?? '').split('?')[0].replace(/\/+$/, '') === String(b ?? '').split('?')[0].replace(/\/+$/, '');
  // 설정 카탈로그를 목록(region · table)으로 읽는 화면 가운데, 화면의 API 중 설정 카탈로그 API 비중이 가장 큰 화면(설정 전용 화면)
  const cfgPath = String(raw.urls?.config ?? '').split('?')[0].replace(/\/+$/, '');
  const share = (sc: J) => { const apis = (sc?.apis ?? []) as J[]; return apis.filter((a) => String(a?.path ?? '').startsWith(cfgPath)).length / Math.max(1, apis.length); };
  // 코드에서 뽑은 화면 기록(계약 파일이 없는 판)에는 API 의 쓰임(region · table)이 없다: 그때는 설정 카탈로그 API 를 쓰는 화면 가운데 그 비중이 가장 큰 화면
  const screens = (raw.screens?.screens ?? []) as J[];
  const listed = screens.filter((sc) => ((sc?.apis ?? []) as J[]).some((a) => a?.method === 'GET' && sameApi(a.path, cfgPath) && ['region', 'table'].includes(a.role)));
  const fromCode = screens.filter((sc) => sc?.derived && (sc?.menu ?? []).length && ((sc?.apis ?? []) as J[]).some((a) => String(a?.path ?? '').startsWith(`${cfgPath}/`) || sameApi(a?.path, cfgPath)));
  // 설정 하나를 보이는 화면은 화면 기능 코드가 적은 설정 키(scan-screens 의 keys)로 가른다: 그 키를 적은 설정 카탈로그 화면(여럿이면 다루는 설정 분류가 적은, 더 좁은 화면),
  // 어느 화면도 적지 않은 설정은 설정 카탈로그 화면(계약이 목록으로 읽는 화면, 계약이 없으면 여러 분류의 키를 다루는 화면, 키를 적은 화면이 없으면 설정 API 비중이 큰 화면)
  const catOf = new Map<string, string>(Object.entries((d.config?.categories ?? {}) as Record<string, J>).flatMap(([cat, c]) => Object.keys((c?.configs ?? {}) as Record<string, J>).map((k) => [k, cat] as [string, string])));
  const spread = (sc: J) => new Set(((sc?.keys ?? []) as string[]).map((k) => catOf.get(k)).filter(Boolean)).size;
  const readsCfg = (sc: J) => ((sc?.apis ?? []) as J[]).some((a) => String(a?.path ?? '').startsWith(`${cfgPath}/`) || sameApi(a?.path, cfgPath));
  // 관리 화면(관리설정 사이드바)만: 사용자 화면이 같은 키를 읽어도 그 설정을 바꾸는 곳은 관리 화면이다
  const keyed = !cfgPath ? [] : screens.filter((sc) => (sc?.menu ?? []).length && sc.scope !== 'main' && readsCfg(sc) && spread(sc) > 0);
  const configScreen = !cfgPath ? undefined : listed.length ? listed.sort((a, b) => share(b) - share(a))[0]
    : keyed.some((sc) => sc.derived) ? keyed.filter((sc) => sc.derived).sort((a, b) => spread(b) - spread(a))[0] : fromCode.sort((a, b) => share(b) - share(a))[0];
  const menuOfScreen = (sc: J | undefined) => (sc ? ((sc.menu ?? []) as string[]).join(' > ') : '');
  const narrow = [...keyed].sort((a, b) => spread(a) - spread(b));
  const settingScreen = (key: string) => menuOfScreen(narrow.find((sc) => sc !== configScreen && ((sc.keys ?? []) as string[]).includes(key)) ?? configScreen);
  addSettings(d, { o, l, has: (id) => has.has(id), objects, menuOf: settingScreen, idOf: settingIdOf });
  /** 설정 키로 운영 설정 아이디를 찾는다(없으면 그 키의 새 아이디: 링크는 양끝이 있을 때만 생긴다) */
  const sid = (key: string) => objects.find((x) => x.type === 'Setting' && x.props.key === key)?.id ?? settingIdOf(key);

  // 역할
  const roles: J[] = d.roles?.roles ?? [];
  const tpRoles: Record<string, J> = Object.fromEntries((d.toolPermOverview?.roles ?? []).map((r: J) => [r.name, r]));
  roles.forEach((r) => {
    const pol = tpRoles[r.name]?.policy;
    // 게스트 역할 이름은 제품 상수다(core service/guest_account.py:38)
    o(`r-${r.id}`, 'Role', shownName(r.display_name || r.name, `역할 #${r.id}`), { key: opt.mask ? `role_${r.id}` : r.name, permissions: [], toolMode: pol?.mode ?? 'unset', ...(r.name === 'guest' ? { guest: true } : {}) });
    // 적용 방식을 정한 역할은 그 방식을 낮추는 것이 도구 권한 완화(결재 대상 행위, 제품에 없음)
    if (pol?.mode === 'observe' || pol?.mode === 'enforce') l('gatedBy', `r-${r.id}`, 'act-toolperm');
  });
  const roleIdByName: Record<string, string> = Object.fromEntries(roles.map((r) => [r.name, `r-${r.id}`]));

  // 사람
  const users: J[] = d.users?.users ?? [];
  users.forEach((u) => {
    o(`u-${u.id}`, 'Person', personTitle(u.id, u.full_name || u.username), {
      department: u.department || undefined, isSuperuser: !!u.is_superuser, status: u.is_active === false ? 'inactive' : u.status === '1' ? 'active' : u.status === '2' ? 'pending' : 'inactive',
    });
    (u.roles ?? []).forEach((rn: string) => roleIdByName[rn] && l('hasRole', `u-${u.id}`, roleIdByName[rn]));
  });

  // 도구 묶음(제품의 14개)과 역할별 허용
  // 묶음 정의: 설치가 돌리는 제품 판의 kinds.py 를 읽은 것(scan-kinds)이 먼저, 없으면 제품 사실 표(판을 확인한 경우만)
  const kindDefs: J[] = Array.isArray(raw.kinds?.kinds) ? raw.kinds.kinds : [];
  const nodeKind = (fn: string): string | undefined => (kindDefs.length
    ? (kindDefs.find((k) => (k.nodeIds ?? []).includes(fn)) ?? kindDefs.find((k) => (k.nodePrefixes ?? []).some((p: string) => fn.startsWith(p))))?.id
    : factsVerified ? kindOf(fn) : undefined);
  const codeLocked = (id: string) => (kindDefs.length ? !!kindDefs.find((k) => k.id === id)?.locked : factsVerified && CODE_LOCKED_BUNDLES.includes(id));
  // 묶음의 성격(읽기 · 쓰기 · 외부 전송 · 실행 …)은 제품 코드 사실이다: 표에 있고 제품 판을 확인한 경우에만 싣고, 아니면 성격 모름으로 둔다
  (d.toolPermOverview?.kinds ?? []).forEach((k: J) => {
    const fx = factsVerified ? BUNDLE_EFFECTS[k.id] : undefined;
    o(`tb-${k.id}`, 'ToolBundle', k.name, { key: k.id, locked: !!k.locked, hitl: false, effects: fx ?? [], ...(fx ? {} : { effectsUnknown: true }), rwSplit: false, ...(codeLocked(k.id) ? { codeLocked: true } : {}) });
  });
  Object.values(tpRoles).forEach((r: J) => (r.policy?.kinds ?? []).forEach((k: string) => roleIdByName[r.name] && l('allows', roleIdByName[r.name], `tb-${k}`)));
  // 역할 감독: 위 역할이 바로 아래 역할의 사람 · 에이전트를 본다(제품: 한 단계만, 공유 대상 고르기는 아래로 끝까지)
  if (read('roleSupervision')) (d.roleSupervision?.supervisions ?? []).forEach((s: J) => l('supervises', `r-${s.supervisor_role_id}`, `r-${s.target_role_id}`));
  // 데이터 분류(데이터 접근 제어)와 분류마다 열람이 허용된 역할
  if (read('dataCategories')) (d.dataCategories?.categories ?? []).forEach((c: J) => {
    const id = `dc-${c.id}`;
    o(id, 'DataCategory', String(c.name ?? `분류 #${c.id}`), filled({
      key: c.category_key ? String(c.category_key) : undefined, system: c.is_system === true, workflows: int(c.workflow_count), connections: int(c.connection_count),
      apiTools: int(c.api_tool_count), roleGrants: int(c.role_grant_count), userGrants: int(c.user_grant_count),
    }));
    (d.dataCategoryGrants?.[String(c.id)]?.roles ?? []).forEach((rid: number) => l('grantedTo', id, `r-${rid}`));
  });

  // 결재: 행위 · 결재선 · 양식 · 평가지
  const formDetail: Record<string, J> = d.formDetails ?? {};
  (d.approvalForms?.forms ?? []).forEach((f: J) => {
    const det = formDetail[String(f.id)];
    const blocks: string[] = (det?.blocks ?? []).map((b: J) => b.block_type);
    o(`form-${f.id}`, 'ApprovalForm', shownName(f.name, `결재 양식 #${f.id}`), { steps: (det?.steps ?? []).map((s: J) => s.title).join(' → ') || `${f.approver_steps}단계`, hasEvaluation: blocks.includes('evaluation') });
  });
  const ev = d.evaluationActive?.policy;
  if (ev) o('eval-active', 'EvaluationForm', `AI 위험도 평가지 v${ev.version}`, { grades: (ev.policy_data?.grade_levels ?? []).map((g: J) => g.label ?? g.name ?? g).join(' · '), inApproval: false });
  (d.approvalForms?.forms ?? []).forEach((f: J) => { if (objects.find((x) => x.id === `form-${f.id}`)?.props.hasEvaluation) l('evaluates', `form-${f.id}`, 'eval-active'); });
  (d.approvalLines?.lines ?? []).forEach((ln: J) => {
    const steps: J[] = ln.steps ?? [];
    o(`line-${ln.id}`, 'ApprovalLine', shownName(ln.name, `결재선 #${ln.id}`), { order: steps.map((s) => personTitle(s.approver_id, s.full_name || s.username)).join(' → '), approverType: 'person', external: false });
    steps.forEach((s) => l('approver', `line-${ln.id}`, `u-${s.approver_id}`, s.step_order));
    if (ln.form_id) l('usesForm', `line-${ln.id}`, `form-${ln.form_id}`);
  });
  (d.approvalPolicies?.actions ?? []).forEach((a: J) => {
    // 요청 자체가 결재인 행위(always_required)는 켜고 끔과 상관없이 결재를 받는다: 제품도 결재 필수로 세고 그 칸을 잠근다
    const props: Obj['props'] = { key: a.action_type, exists: true, required: !!(a.required || a.always_required), ...(a.always_required ? { alwaysRequired: true } : {}), lineLocked: !!a.line_locked, ...(a.domain ? { domain: String(a.domain) } : {}) };
    // 제품에 없다고 적은 사실도 설치 결재 목록에 그 키가 있으면 설치의 행위다(사실의 아이디는 그대로 두어 사실끼리의 링크를 잇는다)
    const fact = objects.find((x) => x.type === 'ApprovalAction' && x.props.key === a.action_type);
    if (fact) { ['severity', 'unverified'].forEach((k) => delete fact.props[k]); Object.assign(fact.props, props); if (a.label) fact.title = a.label; }
    const id = fact?.id ?? o(`act-${a.action_type}`, 'ApprovalAction', a.label || a.action_type, props);
    if (a.default_line_id) l('routesTo', id, `line-${a.default_line_id}`);
  });
  /** 결재 행위 키 → 아이디. 제품 코드가 그 흐름을 이 행위로 결재한다고 아는데 설치 결재 목록에 없으면, 제품 판을 확인한 경우에만
   * 「제품에 없는 행위」로 만들어 공백이 보이게 한다(판을 모르면 잇지 않는다) */
  const aid = (key: string) => {
    const x = objects.find((y) => y.type === 'ApprovalAction' && y.props.key === key);
    if (x) return x.id;
    if (factsVerified && read('approvalPolicies')) return o(`act-${key}`, 'ApprovalAction', ACTION_TYPES.find((t) => t.key === key)?.label ?? key, { key, exists: false, basis });
    return `act-${key}`;
  };
  // 결재선에 평가지가 걸린 양식이 기본 결재선으로 쓰이는가
  const evalInUse = links.some((x) => x.type === 'routesTo' && links.some((y) => y.type === 'usesForm' && y.from === x.to && links.some((z) => z.type === 'evaluates' && z.from === y.to)));
  if (ev) objects.find((x) => x.id === 'eval-active')!.props.inApproval = evalInUse;

  // 관리 API 가 알려 주는 설정 값(설정 카탈로그 밖): 결재 면제 · 도구 권한 판정 · 자원 한도 정책. 원본을 못 읽으면 값을 채우지 않고 미연결로 둔다
  const S = (id: string, title: string, key: string, value: J, src: string, more: Obj['props'] = {}) => {
    const known = read(src) && value !== undefined && value !== null;
    const props = { key, value: known ? String(value) : '', exists: true, readFrom: 'api', ...more, ...(known ? {} : { unread: true }) };
    const x = objects.find((y) => y.type === 'Setting' && y.props.key === key);
    if (x) Object.assign(x.props, props); else o(id, 'Setting', title, props);
  };
  const ap = d.approvalPolicies;
  S('set-exempt', '슈퍼유저 결재 면제', 'APPROVAL_SUPERUSER_EXEMPT', ap && 'superuser_exempt' in ap ? String(!!ap.superuser_exempt) : undefined, 'approvalPolicies');
  const tps = d.toolPermOverview?.settings;
  S('set-toolperm', '도구 권한 판정', 'TOOL_PERMISSION', tps && 'enabled' in tps ? (tps.enabled ? 'on' : 'off') : undefined, 'toolPermOverview');
  S('set-tpdefault', '기본 적용 방식', 'TOOL_PERMISSION_DEFAULT_MODE', tps?.default_mode, 'toolPermOverview');
  // 자원 한도 정책 4개: 현재값은 정책 값, 배포 기본값은 policy.deployment(「배포 값으로 되돌리기」가 쓴다)
  const limitPolicy: Record<string, J> = d.genyLimits?.policy ?? {};
  Object.entries(LIMIT_FIELD).forEach(([key, [f, title]]) => S(settingIdOf(key), title, key, policyMB(limitPolicy[f]), 'genyLimits', filled({ deployValue: deploy.get(key) })));
  // 기본 도구 패밀리(코드 사실): 패밀리마다 켜고 끄는 설정이 설치에 있으면 그 값, 없으면 코드 기본값(켜짐). 제품 판을 확인하지 못하면 판단하지 않는다
  const famKey = (f: string) => `GENY_TOOLS_${f.toUpperCase()}_ENABLED`;
  // 패밀리 스위치: 명시적으로 끈 값(0 · false · no · off)만 꺼짐, 없으면 켜짐(builtin_tools.py _family_enabled)
  const OFF = /^(0|false|no|off)$/i;
  const famOn = (f: string) => !OFF.test(String(objects.find((x) => x.type === 'Setting' && x.props.key === famKey(f))?.props.value ?? '').trim());
  // 도구를 거는 스위치(gate): 패밀리 이름이면 그 패밀리 설정, env:<키> 면 설치의 배포 값(없으면 켜짐)
  const gateOn = (g: string) => (g.startsWith('env:') ? !OFF.test(String(deploy.get(g.slice(4)) ?? '').trim()) : famOn(g));
  const toolOn = (id: string) => { const g = String(objects.find((x) => x.id === id)?.props.gate ?? ''); return !g || g.split('|').some(gateOn); };
  const sttSet = String(objects.find((x) => x.type === 'Setting' && x.props.key === 'GENY_STT_API_URL')?.props.value ?? '').trim() !== '';
  o('set-toolfamilies', 'Setting', '기본 도구 패밀리', {
    key: 'GENY_TOOLS_<FAMILY>_ENABLED', value: TOOL_FAMILIES.filter((f) => famOn(f) && (f !== 'audio' || sttSet)).join(','), exists: true, readFrom: 'code', basis,
    ...(factsVerified ? {} : { unverified: true }),
  });
  // 러너 배포 값: 역할은 파드 재고 응답(관리 API)이 먼저, 셸 격리 · 내부 토큰 · 패키지 저장소는 배포 값을 읽었으면 그 값
  const setProp = (id: string, key: string, value: Obj['props'][string]) => { const x = objects.find((y) => y.id === id); if (x) x.props[key] = value; };
  const runnerRole = String(d.genySandboxes?.role ?? '');
  if (runnerRole) S('set-sbxrole', '러너 역할', 'SANDBOX_ROLE', runnerRole, 'genySandboxes');
  // 러너 모드는 설치에서 읽은 역할(관리 API, 없으면 배포 값)로. 둘 다 못 읽으면 코드 기본값으로 정하지 않고 확인 안 됨
  const role = objects.find((x) => x.type === 'Setting' && x.props.key === 'SANDBOX_ROLE');
  const roleRead = role && role.props.readFrom !== 'code' ? String(role.props.value ?? '').trim().toLowerCase() : '';
  setProp('sbx', 'mode', roleRead ? (roleRead === 'legacy' ? 'legacy' : 'control') : 'unknown');
  const confine = objects.find((x) => x.type === 'Setting' && x.props.key === 'SANDBOX_SHELL_CONFINE');
  setProp('sbx', 'confine', confine?.props.readFrom === 'deploy' ? String(confine.props.value) : 'unknown');
  const keepDays = int(d.genyWorkspaces?.retention_days);
  if (keepDays !== undefined) S('set-gc', '작업 공간 버전 보관', 'XGEN_CLOUD_GC_VERSION_DAYS', String(keepDays), 'genyWorkspaces');
  // 통제 정책마다 켜고 끄는 설정 키. 켜짐 판정과 그 설정을 보이는 화면(policyScreen)이 같은 키를 쓴다
  const PII_KEY = 'IS_AVAILABLE_PIIS', FORBID_KEY = 'IS_AVAILABLE_FORBIDDEN_WORDS', GUARD_KEY = 'GUARDER_PROVIDER';
  const piiOn = truthy(cfg[PII_KEY]);
  const points = [truthy(cfg.PII_BLOCK_CHAT_INPUT) && 'chat_input', truthy(cfg.PII_BLOCK_MODEL_INPUT) && 'model_input', truthy(cfg.PII_STRIP_CHAT_UPLOAD) && 'upload'].filter(Boolean) as string[];
  // 통제 정책 켜짐 · 꺼짐은 설정 저장소 값이다. 설정을 못 읽으면 미연결(꺼짐으로 보지 않는다)
  const cfgUnread: Obj['props'] = read('config') ? {} : { unread: true };
  // 그 정책을 켜고 끄는 설정을 보이는 화면
  const policyScreen = (key: string): Obj['props'] => { const menu = key in cfg ? settingScreen(key) : ''; return menu ? { menu } : {}; };
  o('cp-pii', 'ControlPolicy', `개인정보 마스킹(규칙 ${(d.piis ?? []).filter((x: J) => x.is_active).length}개)`, { policyType: 'pii', enabled: piiOn, points: piiOn ? points : [], failOpen: false, onGeny: true, exists: true, ...policyScreen(PII_KEY), ...cfgUnread });
  const fwOn = truthy(cfg[FORBID_KEY]);
  o('cp-forbid', 'ControlPolicy', `금칙어(규칙 ${(d.forbiddenWords ?? []).filter((x: J) => x.is_active).length}개)`, { policyType: 'forbidden', enabled: fwOn, points: fwOn && truthy(cfg.FORBIDDEN_WORDS_BLOCK_CHAT_INPUT) ? ['chat_input'] : [], failOpen: false, onGeny: true, exists: true, ...policyScreen(FORBID_KEY), ...cfgUnread });
  const gp = String(cfg[GUARD_KEY] ?? 'none');
  // 가드레일이 어느 에이전트에 걸리나는 사실 set-canvasguard 가 정한다(그 노드 종류 nodes, 에이전트별 값을 어디서 읽나 perAgent, Geny 실행에도 걸리나 onGeny)
  const guardFact = objects.find((x) => x.id === 'set-canvasguard' && !x.props.unverified);
  o('cp-guard', 'ControlPolicy', '가드레일', { policyType: 'guarder', enabled: gp !== 'none' && gp !== '', points: [], failOpen: truthy(cfg.GUARDER_FAIL_OPEN), onGeny: guardFact?.props.onGeny === true, exists: true, ...policyScreen(GUARD_KEY), ...cfgUnread });
  // 관리자가 에이전트별로 정하는 판(perAgent agentPolicies): 목록에 없는 에이전트는 기본 적용이다. 목록을 일부만 읽었으면 목록에 없는 에이전트는 모른다
  const policyGuard: Record<string, boolean> | null = guardFact?.props.perAgent === 'agentPolicies' && read('agentPolicies')
    ? Object.fromEntries(rowsOf(d.agentPolicies, 'items').filter((x: J) => x?.workflow_id).map((x: J) => [String(x.workflow_id), x.guarder_enabled !== false])) : null;
  const policyGuardFull = !raw.partial?.agentPolicies;
  l('configures', sid(GUARD_KEY), 'cp-guard'); l('configures', 'set-tpdefault', 'set-toolperm');
  l('configures', sid('SHARE_POLICY'), aid('agent.share')); l('configures', 'set-exempt', aid('agent.deploy')); l('configures', 'set-apfail', aid('agent.deploy'));
  objects.filter((x) => x.type === 'ToolBundle').forEach((b) => l('configures', 'set-toolperm', b.id));
  l('configures', sid('SMTP_ALLOWED_DOMAINS'), 'tb-msg');

  // 에이전트: 결재 · 공유 · 판정에 걸린 것(정의를 읽은 것)과, 소유자만 쓰는 작업 중 에이전트는 사용자 속성의 수로만 센다(엔진별)
  const defs: Record<string, J> = d.definitions ?? {};
  const derived: [string, string][] = [];
  const risk: Record<string, string> = Object.fromEntries((d.riskAgents?.workflows ?? []).filter((x: J) => x.riskLevel).map((x: J) => [x.workflowId, RISK[x.riskLevel] ?? 'unknown']));
  const draft: Record<'geny' | 'canvas' | 'unknown', Record<string, number>> = { geny: {}, canvas: {}, unknown: {} };
  // 모델: 정의의 모델 칸 · 한도 정책의 대상 모델 · 모델 사용 색인이 같은 (제공사, 모델 id)를 가리키면 같은 Object 다
  const llm = (rawProvider: unknown, modelId: string) => {
    const provider = providerOf(rawProvider);
    // 내부 · 외부는 모델 카탈로그(provider_info.kind)가 정한다(아래). 카탈로그에 없는 모델만 제품 사실(자체 호스팅 제공사)로, 제품 판을 확인한 경우에
    return o(modelIdOf(provider, modelId), 'LlmModel', brand(`${provider} · ${modelId || '기본'}`), filled({ provider, modelId, network: factsVerified ? (SELF_HOSTED.includes(provider) ? 'closed' : 'external') : undefined }));
  };
  const metaOf = (a: J): J => { try { return (typeof a.metadata === 'string' ? JSON.parse(a.metadata) : a.metadata) ?? {}; } catch { return {}; } };
  // RSI 노드 id 는 agents/geny-rsi(wf basic_operations.py:113 · editor/geny/contract.py:31)
  const genyNode = (wid: string) => ((defs[wid]?.nodes ?? []) as J[]).find((n) => n.fn === 'agents/geny' || n.fn === 'agents/geny-rsi');
  // 엔진은 정의의 노드로 정한다. Geny 노드가 없는 워크플로는 캔버스 에이전트(agents/xgen · agents/planflow 같은 캔버스 노드로 만든 것)
  const engineOf = (wid: string) => { const g = genyNode(wid)?.fn; return g === 'agents/geny-rsi' ? 'geny_rsi' : g ? 'geny' : 'canvas'; };
  // 에이전트 종류: 정의의 에이전트 노드(agents/…)를 이 설치의 노드 목록(관리자가 끈 노드 포함)의 이름 · 상태로 부른다.
  // 노드 목록에 없는 노드는 노드 id 로 부른다(저장된 이름은 목록의 다른 노드와 같을 수 있다).
  // 노드 목록을 읽지 못한 설치는 정의에 저장된 그 노드의 이름 가운데 가장 많이 쓰인 것을 이름으로 쓰고 상태는 비운다
  const nodeCat = read('nodeCatalog') ? new Map<string, J>(rowsOf(d.nodeCatalog, 'items').filter((n: J) => n?.id).map((n: J) => [String(n.id), n])) : null;
  const savedName = new Map<string, string>();
  const nameCount = new Map<string, Map<string, number>>();
  Object.values(defs).forEach((df: J) => ((df?.nodes ?? []) as J[]).forEach((n) => {
    const fn = String(n.fn ?? ''), nm = String(n.name ?? '').trim();
    if (!fn.startsWith('agents/') || !nm) return;
    const m = nameCount.get(fn) ?? new Map<string, number>();
    m.set(nm, (m.get(nm) ?? 0) + 1);
    nameCount.set(fn, m);
  }));
  nameCount.forEach((m, fn) => savedName.set(fn, [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0]));
  // 여러 에이전트 노드를 쓰는 흐름의 상태는 가장 낮은 것(목록에 없음 → 비활성 → 지원 종료 → 베타 → 권장, 모르는 값은 그 뒤)
  const KIND_RANK = ['missing', 'disabled', 'legacy', 'beta', 'recommended'];
  const rankOf = (s: string) => (KIND_RANK.includes(s) ? KIND_RANK.indexOf(s) : KIND_RANK.length);
  const agentKindOf = (wid: string) => {
    const ids = [...new Set(((defs[wid]?.nodes ?? []) as J[]).map((n) => String(n.fn ?? '')).filter((fn) => fn.startsWith('agents/')))].sort();
    if (!ids.length) return { kind: '에이전트 노드 없음', kindNodes: [] as string[] };
    const name = (fn: string) => {
      if (nodeCat && !nodeCat.has(fn)) return fn;
      const c = nodeCat?.get(fn);
      return String(c?.nodeNameKo || c?.nodeName || savedName.get(fn) || fn);
    };
    const status = (fn: string) => {
      if (!nodeCat) return undefined;
      const c = nodeCat.get(fn);
      return !c ? 'missing' : c.disable === true ? 'disabled' : c.catalogStatus ? String(c.catalogStatus) : undefined;
    };
    const st = ids.map(status).filter((s): s is string => !!s).sort((a, b) => rankOf(a) - rankOf(b));
    return { kind: ids.map(name).join(' · '), kindNodes: ids, ...(st.length ? { kindStatus: st[0] } : {}) };
  };
  // 만들기를 마친 고정본(metadata.frozen, pending 아님)과 그 원본. 원본의 엔진은 같은 그래프를 복사한 고정본의 노드로 정한다
  const frozenOf = (a: J) => { const f = metaOf(a)?.frozen; return a.is_frozen && f && typeof f === 'object' && !f.pending ? f : undefined; };
  // 관리 목록에는 같은 workflow_id 의 줄이 여럿 있을 수 있다(배포 정보가 없는 중복 저장 줄 · 같은 id 를 가진 다른 사용자의 사본). 정의 · 사용 색인이 workflow_id 로 묶이므로
  // 에이전트도 workflow_id 하나에 하나로 둔다: 배포 정보(deployment_stage)가 있는 줄, 같으면 나중에 고친 줄
  const agentRows: J[] = [...((d.agents?.workflows ?? []) as J[]).reduce((m, a) => {
    const k = String(a.workflow_id), cur = m.get(k);
    const rank = (x: J) => [x.deployment_stage != null ? 1 : 0, String(x.updated_at ?? '')] as const;
    if (!cur || rank(a)[0] > rank(cur)[0] || (rank(a)[0] === rank(cur)[0] && rank(a)[1] > rank(cur)[1])) m.set(k, a);
    return m;
  }, new Map<string, J>()).values()];
  const origCopy: Record<string, string> = {};
  agentRows.forEach((a: J) => { const f = frozenOf(a); if (f?.from_workflow_id && defs[a.workflow_id]) origCopy[String(f.from_workflow_id)] = a.workflow_id; });
  // 에이전트별 앱 수(자원 관리 API). 앱이 있는 Geny 는 정의를 읽지 않았어도 주인 · 단계만 가진 Object 로 올린다
  const appCount = new Map<string, number>(((d.genyLimits?.items ?? []) as J[]).filter((x) => Number(x.apps) > 0).map((x) => [String(x.workflow_id), Number(x.apps)]));
  /** 공유 권한: 역할 · 사용자 가운데 하나라도 읽기 · 쓰기면 읽기 · 쓰기. */
  const sharePerm = (a: J) => (!a.is_shared ? undefined : JSON.stringify(a.share_permissions ?? '').includes('read_write') ? 'read_write' : 'read');
  agentRows.forEach((a: J) => {
    const wid = a.workflow_id as string;
    const id = `wf-${wid}`;
    // 모르는 단계(제품 버전 차이)는 작업 중으로 보지 않고 미확인으로 둔다
    const stage = STAGE[a.deployment_stage] ?? 'unknown';
    if (!defs[wid]) {
      // 정의를 읽지 않은 고정본의 원본: 주인 · 단계만 가진 오브젝트로 두어 사본과 잇는다(규칙 copy-owner-shift 가 사본 전부를 본다)
      if (origCopy[wid] || appCount.has(wid)) {
        o(id, 'Agent', agentTitle(a.workflow_name, a.id), { engine: origCopy[wid] ? engineOf(origCopy[wid]) : 'geny', ...(origCopy[wid] ? agentKindOf(origCopy[wid]) : {}), stage, riskGrade: risk[wid] ?? 'none', shared: !!a.is_shared, variant: a.is_frozen ? 'frozen' : 'original', ...filled({ apps: appCount.get(wid), sharePermission: sharePerm(a) }) });
        l('owns', `u-${a.user_id}`, id);
        // 앱을 만드는 Geny 는 앱 도구를 쓰고 러너 샌드박스에서 실행된다(정의를 읽지 않아 다른 구성은 비운다)
        if (appCount.has(wid)) { l('callsTool', id, 'gt-app'); l('runsIn', id, 'sbx'); }
        if (a.is_shared) { (a.share_roles ?? []).forEach((rn: string) => roleIdByName[rn] && l('sharedWith', id, roleIdByName[rn])); l('gatedBy', id, aid('agent.share')); l('configures', 'set-sharerun', id); l('configures', 'set-defview', id); l('configures', sid('SHARE_PERMISSION_MODE'), id); }
      } else {
        // 엔진은 관리 목록의 Geny 노드 여부(has_agent_geny)로 센다. 그 칸이 없는 판은 종류를 모른다
        const kind = a.has_agent_geny === true ? 'geny' : a.has_agent_geny === false ? 'canvas' : 'unknown';
        const u = `u-${a.user_id}`;
        draft[kind][u] = (draft[kind][u] ?? 0) + 1;
      }
      return;
    }
    const nodes: J[] = defs[wid].nodes ?? [];
    const geny = genyNode(wid);
    const engine = engineOf(wid);
    // 에이전트 노드(functionId agents): Geny 는 Geny 노드, 캔버스는 정의의 에이전트 노드들. 노드 값은 첫 노드의 것
    const agentNodes = geny ? [geny] : nodes.filter((n) => String(n.fn ?? '').startsWith('agents/'));
    const gp: J = agentNodes[0]?.params ?? {};
    o(id, 'Agent', agentTitle(a.workflow_name, a.id), {
      engine, ...agentKindOf(wid), stage,
      riskGrade: risk[wid] ?? 'none', shared: !!a.is_shared, variant: a.is_frozen ? 'frozen' : 'original',
      // 노드 값: 모델 주소를 직접 지정했는가(값은 읽지 않는다), 최대 도구 반복, 컨텍스트 창(0 은 자동), 자동 압축
      // 모델 주소는 Geny 노드만: 캔버스 노드는 제공사에 따라 그 칸을 쓰지 않는다(agent_xgen.py:1040-1088)
      ...filled({
        modelEndpoint: geny && 'base_url_set' in gp ? (gp.base_url_set ? 'override' : 'catalog') : undefined,
        maxIterations: int(gp.max_iterations), contextWindow: int(gp.context_window),
        compaction: gp.enable_compaction === undefined || gp.enable_compaction === null ? undefined : truthy(gp.enable_compaction),
        apps: appCount.get(wid), sharePermission: sharePerm(a),
        // 답변 길이: 노드의 max_tokens 와 길이 방식(값이 있는 경우만)
        outputLength: [gp.max_tokens !== undefined && gp.max_tokens !== null && gp.max_tokens !== '' ? `최대 ${Number(gp.max_tokens).toLocaleString('ko-KR')} 토큰` : '', gp.output_length_mode ? String(gp.output_length_mode) : ''].filter(Boolean).join(' · ') || undefined,
      }),
    });
    l('owns', `u-${a.user_id}`, id);
    // 사본: 관리 목록 응답의 metadata.frozen 에서 사본 기록과 원본을 만든다(배포본 published_for 는 관리 목록에 실리지 않음)
    const f = frozenOf(a);
    if (f) {
      const at = String(f.at ?? '').slice(0, 10);
      const rel = o(`rel-${wid}`, 'ReleaseRecord', opt.mask && !opt.agentName ? `사본 기록 #${a.id}` : `${agentTitle(a.workflow_name, a.id)} 사본 기록`, {
        ...(/^\d{4}-\d{2}-\d{2}$/.test(at) ? { at } : {}),
        // 정의 지문(그래프 지문, compute_graph_fingerprint)은 관리 목록에 없어 비워 두고, 실행 번들 지문은 따로 둔다
        fromVersion: f.from_version != null ? `v${Number(f.from_version)}` : '', bundleSha: String(f.bundle_sha ?? ''),
        // 즉석 설치 패키지는 metadata.frozen.sandbox 에 칸이 없다(freeze.py:598)
        warnings: Array.isArray(f.warnings) ? f.warnings.map(String) : [], envListed: false,
      });
      l('releasedAs', id, rel);
      if (f.from_workflow_id) derived.push([id, `wf-${f.from_workflow_id}`]);
    }
    if (a.is_frozen) l('gatedBy', id, 'act-freeze');
    // 배포된 에이전트는 배포 API 로 열려 있다(require_api_key 를 읽을 수 없어 키 요구로 본다, deploy_auth.py:182)
    if (stage === 'deployed') l('exposes', 'ex-agent-api', id);
    (a.share_roles ?? []).forEach((rn: string) => roleIdByName[rn] && l('sharedWith', id, roleIdByName[rn]));
    // 쓰는 모델(에이전트 노드마다)
    agentNodes.forEach((n) => {
      const p: J = n.params ?? {};
      const provider = String(p.provider ?? '');
      // 모델 칸: <제공사>_model, 없으면 <제공사>_deployment, 그것도 없으면 값이 있는 …_deployment 칸(제공사 이름이 칸 이름과 다른 노드)
      const model = String(p[`${provider}_model`] ?? p[`${provider}_deployment`] ?? Object.entries(p).find(([k, v]) => /_deployment$/.test(k) && typeof v === 'string' && v.trim())?.[1] ?? '').trim();
      if (provider) l('uses', id, llm(provider, model));
    });
    if (geny) {
      // Geny 기본 도구(server_host.py:60-95 · user_pc.py:1-17): 셸 · 파일 쓰기, 시스템 패키지, 읽기, 도구 만들기, 예약 등록, 자기 설정 변경, 앱, 사용자 PC. 기억을 켰으면 기억 쓰기
      // 도구마다 그 도구를 거는 스위치(gate: 패밀리 설정, env: 배포 값)가 하나라도 켜져 있을 때만 잇는다. 스위치가 없는 도구는 늘 잇는다
      ['gt-fs', 'gt-pkg', 'gt-read', 'gt-forge', 'gt-job', 'gt-self', 'gt-app', 'gt-device'].forEach((t) => { if (toolOn(t)) l('callsTool', id, t); });
      // 따로 준비할 것이 없는 기본 도구 패밀리(제품 사실, 웹)는 설정으로 끄지 않으면 켜져 있고, 그 패밀리가 든 묶음으로 판정된다(묶음 정의의 geny_families)
      const famKinds = kindDefs.length ? kindDefs.filter((k) => (k.families ?? []).some((f: string) => ALWAYS_ON_FAMILIES.includes(f) && famOn(f))).map((k) => k.id) : factsVerified && famOn('web') ? ['web'] : [];
      famKinds.forEach((k) => l('callsTool', id, `tb-${k}`));
      l('runsIn', id, 'sbx');
      if (truthy(gp.enable_memory)) { l('callsTool', id, 'gt-memory'); l('configures', 'set-memscope', id); }
    }
    // 에이전트가 가드레일 판정을 거치나: 사실 set-canvasguard 의 노드 종류(nodes)가 든 에이전트만 본다. 값은 그 사실이 이 설치에서 확인된 경우만 쓴다.
    // 노드마다 정하는 판(기본): 노드의 「안전 필터 적용」을 켜야 거친다. 저장된 정의에 칸이 없는 노드는 기본값(꺼짐, agent_xgen.py:1625)으로 실행되고,
    // 그 칸을 남기지 않은 수집본(정의의 kept 에 없음)은 모른다. 관리자가 에이전트별로 정하는 판(perAgent agentPolicies)은 위 목록의 값
    const guardSet = objects.find((x) => x.id === 'set-canvasguard');
    const guardNodes = guardSet ? nodes.filter((n) => ((guardSet.props.nodes ?? []) as string[]).includes(String(n.fn ?? ''))) : [];
    if (guardNodes.length && guardSet) {
      l('configures', guardSet.id, id);
      const me = objects.find((x) => x.id === id)!;
      if (guardFact?.props.perAgent === 'agentPolicies') {
        const v = policyGuard?.[wid] ?? (policyGuard && policyGuardFull ? true : undefined);
        if (v !== undefined) me.props.guarder = v;
      } else if (guardFact && ((defs[wid].kept ?? []) as string[]).includes('use_guarder')) me.props.guarder = guardNodes.every((n) => truthy(n.params?.use_guarder));
    }
    // 연결된 도구 노드 → 묶음 · 자원
    nodes.forEach((n) => {
      const fn = String(n.fn ?? '');
      const kind = nodeKind(fn);
      if (kind) l('callsTool', id, `tb-${kind}`);
      // 노드가 대신하는 Geny 기본 도구는 Geny 에만. 캔버스의 대화 기억 노드는 그 대화(interaction_id × user_id)의 기록만 읽는다(db_chat_memory_v3.py:418-431)
      if (geny && TOOL_OF_NODE[fn]) l('callsTool', id, TOOL_OF_NODE[fn]);
      const res = resOf(fn);
      if (!res || (res.type === 'Collection' && !n.params?.collection_name)) return;
      const ref = String(n.params?.collection_name || n.params?.tool_id || n.params?.connection_id || n.params?.session_id || n.params?.host || n.fn);
      const rid = `${RES_ID_PREFIX[res.type]}-${short(ref)}`;
      // API 도구는 tool_id 에 든 함수 이름(사람 이름인 owner 는 쓰지 않는다)을 이름으로 쓴다. 못 읽으면 지금처럼 id
      // 사람 이름 · 고객사 이름 바꾸기(opt.agentName)를 API 이름에도 그대로 건다
      const apiRaw = res.type === 'ApiTool' ? apiFunctionOf(n.params?.tool_id) : '';
      const apiName = apiRaw && opt.agentName ? opt.agentName(apiRaw) : apiRaw;
      const title = apiName || (opt.mask || res.type !== 'Collection' ? `${res.label} #${rid.split('-')[1]}` : String(n.params?.collection_name).replace(/_[0-9a-f-]{8,}$/, ''));
      // 서버 MCP 는 제품 사실(MCP_SERVER_FACTS: 플랫폼 비밀값 상속 · 세션 생성 인증 없음)을 판 확인과 함께. API 도구의 대상 · 승인 여부는 원본에 없어 비운다
      o(rid, res.type, res.type === 'McpServer' && !opt.mask ? res.label : title, res.type === 'McpServer'
        ? { ...MCP_SERVER_FACTS.props, evidence: MCP_SERVER_FACTS.evidence, basis, ...(factOk(MCP_SERVER_FACTS.evidence) ? {} : { unverified: true }) } : {});
      if (res.type === 'McpServer') markStale(objects.find((x) => x.id === rid)!);
      l('uses', id, rid);
      // 결재 대상 행위는 아래 「자산의 결재」에서 스키마 행위 표(대상 종류)로 잇는다
      if (res.type === 'ApiTool') l('configures', 'set-subypass', rid);
    });
    // 노드 칸에 평문으로 들어 있는 비밀값(값은 읽지 않고 칸 이름만)
    const secrets = nodes.flatMap((n) => (n.params?.plain_secrets ?? []).map((s: string) => `${resOf(String(n.fn ?? ''))?.label ?? NODE_LABEL[String(n.fn ?? '')] ?? n.name}.${s}`));
    if (secrets.length) objects.find((x) => x.id === id)!.props.plainSecrets = secrets;
    // 결재 · 공통 동작
    if (a.deployment_stage !== 'idle' || a.is_deployed) { l('gatedBy', id, aid('agent.deploy')); l('gatedBy', id, aid('agent.redeploy')); l('configures', 'set-deployfb', id); l('configures', 'set-subagent', id); }
    // 고정 여부 조회 실패(30초 판정)가 닿는 대상: 배포된 Geny 와 고정본(freeze.py:27,77-93, Geny 런타임 server_host.py 의 동작)
    if (geny && (stage === 'deployed' || a.is_frozen)) l('configures', 'set-frozenfail', id);
    if (engine === 'geny_rsi') ['set-rsi', 'set-rsirec', 'set-quotafail'].forEach((s) => l('configures', s, id));
    if (a.is_shared) { l('gatedBy', id, aid('agent.share')); l('configures', 'set-sharerun', id); l('configures', 'set-defview', id); l('configures', sid('SHARE_PERMISSION_MODE'), id); }
    l('appliesTo', 'cp-pii', id);
    if (fwOn) l('appliesTo', 'cp-forbid', id);
  });
  const DRAFT_PROP = { geny: 'draftGeny', canvas: 'draftCanvas', unknown: 'draftUnknown' } as const;
  (Object.keys(draft) as (keyof typeof draft)[]).forEach((k) => Object.entries(draft[k]).forEach(([pid, n]) => { const pp = objects.find((x) => x.id === pid); if (pp) pp.props[DRAFT_PROP[k]] = n; }));
  // 사본 → 원본(정의를 읽지 않은 원본도 위에서 만든다)
  derived.forEach(([copy, orig]) => l('derivedFrom', copy, orig));

  // ── Geny 별 자원: 작업 공간 · 샌드박스 · 보관본 · 기억. 그래프에 올린 Geny 마다 만들고, 자원 관리 API 에 줄이 없으면 기본 한도만 두고 사용량은 비운다 ──
  const limitRows = new Map<string, J>(((d.genyLimits?.items ?? []) as J[]).map((x) => [String(x.workflow_id), x]));
  const snapshots: J | undefined = d.genySnapshots && !d.genySnapshots.error ? d.genySnapshots : undefined;
  const snapRows = new Map<string, J>(((snapshots?.entries ?? []) as J[]).filter((x) => String(x.scope ?? 'workflow') === 'workflow').map((x) => [String(x.owner), x]));
  // 저장소 종류는 설치가 알려 준 그대로(스키마 선택지에 없는 값은 원문으로 보이고 알림만 낸다)
  const snapStore = snapshots?.store ? String(snapshots.store) : undefined;
  const defaultMB = (id: string) => int(objects.find((x) => x.id === id)?.props.value);
  agentRows.forEach((a: J) => {
    const wid = String(a.workflow_id);
    const id = `wf-${wid}`;
    const agent = objects.find((x) => x.id === id);
    // 작업 공간 · 샌드박스 · 보관본 · 기억은 Geny 런타임의 자원이다(캔버스 에이전트는 갖지 않는다)
    if (!agent || agent.props.engine === 'canvas') return;
    const row = limitRows.get(wid);
    const ws = o(`ws-${wid}`, 'Workspace', `${agent.title} 작업 공간`, filled({
      quotaMB: toMB(row?.workspace_quota_bytes) ?? defaultMB(sid('AGENT_RESOURCE_WORKSPACE_DEFAULT_MB')), custom: !!row?.workspace_custom,
      usedMB: toMB(row?.workspace_bytes), files: int(row?.files), heldFiles: int(row?.held_files),
    }));
    l('storesIn', id, ws);
    // 샌드박스 사용량은 파드마다 있는 트리 가운데 가장 큰 것(한도는 트리 하나에 적용된다). 떠 있는 트리가 없으면 비운다
    const sb = o(`sbx-${wid}`, 'AgentSandbox', `${agent.title} 샌드박스`, filled({
      quotaMB: toMB(row?.sandbox_quota_bytes) ?? defaultMB(sid('AGENT_RESOURCE_SANDBOX_DEFAULT_MB')), custom: !!row?.sandbox_custom,
      usedMB: toMB(row?.sandbox_largest_bytes), pods: int(row?.pods),
    }));
    l('hasResource', id, sb);
    [ws, sb].forEach((r) => l('gatedBy', r, aid('agent.resources')));
    if (!row?.workspace_custom) l('configures', sid('AGENT_RESOURCE_WORKSPACE_DEFAULT_MB'), ws);
    if (!row?.sandbox_custom) l('configures', sid('AGENT_RESOURCE_SANDBOX_DEFAULT_MB'), sb);
    l('configures', sid('XGEN_STORAGE_ENCRYPTION_ENABLED'), ws);
    if (Number(row?.snapshot_bytes) > 0) {
      const snap = o(`snap-${wid}`, 'Snapshot', `${agent.title} 보관본`, filled({ sizeMB: toMB(row.snapshot_bytes), partitions: int(snapRows.get(wid)?.partitions), store: snapStore }));
      l('hasResource', id, snap);
      // 보관본 삭제는 결재 대상 행위(제품에 없음)이고, 보관 상한 · 암호화 설정이 닿는다
      l('gatedBy', snap, 'act-res-purge'); l('configures', 'set-snapover', snap); l('configures', sid('XGEN_STORAGE_ENCRYPTION_ENABLED'), snap);
    }
    // 기억은 에이전트 단위로 만들어진다(memory_vault.py:91-95). 고정본의 기억은 읽기 전용
    if (truthy(genyNode(wid)?.params?.enable_memory)) {
      const mem = o(`mem-${wid}`, 'AgentMemory', `${agent.title} 기억`, { readOnly: !!a.is_frozen });
      l('hasResource', id, mem);
      l('gatedBy', mem, 'act-res-purge'); l('configures', 'set-memscope', mem);
    }
  });
  // 실행 구획: 사용자별 워커 파드에 있는 에이전트 트리(공유받은 사용자는 자기 파드에서 실행한다)
  const inventory: J | undefined = d.genySandboxes && !d.genySandboxes.error ? d.genySandboxes : undefined;
  const pods: J[] = inventory?.pods ?? [];
  const trees: J[] = pods.flatMap((pod) => ((pod.workspaces ?? []) as J[]).map((t) => ({ ...t, pod: pod.owner })));
  const agentTrees = trees.filter((t) => String(t.scope ?? 'workflow') === 'workflow');
  agentTrees.forEach((t) => l('execIn', `u-${t.pod}`, `sbx-${t.owner}`));
  // 한도 변경 기록: 그 Geny 의 자원이 그래프에 있으면 거기서, 없거나 전체 기본값 변경이면 한도 정책에서 잇는다
  ((d.genyLimits?.changes ?? []) as J[]).forEach((c, i) => {
    const kind = String(c.kind ?? '');
    const target = kind.startsWith('workspace') ? 'workspace' : kind.startsWith('sandbox') ? 'sandbox' : undefined;
    if (!target) return;
    const platform = String(c.workflow_id) === '*';
    const at = String(c.created_at ?? '').slice(0, 10);
    const rc = o(`rc-${i + 1}`, 'ResourceChange', `한도 변경 #${i + 1}`, filled({
      target, fromMB: toMB(c.from_bytes), toMB: toMB(c.to_bytes), source: c.source ? String(c.source) : undefined,
      platform, at: /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : undefined,
    }));
    const inst = `${target === 'workspace' ? 'ws' : 'sbx'}-${c.workflow_id}`;
    l('logs', !platform && has.has(inst) ? inst : 'rk-reslimit', rc);
  });

  // ── 토큰 한도 정책(꺼진 정책 포함)과 구성원 사용량. 정책 이름 · 대상 이름은 가린다 ──
  const policyRows: J[] = d.tokenPolicies?.policies ?? [];
  const policyMembers: Record<string, J> = d.tokenPolicyMembers ?? {};
  policyRows.forEach((x) => {
    const depth = depthOf(objects, x.target_type);
    const deployScope = String(x.agent_deploy_scope ?? 'all');
    const pid = `tq-${x.id}`;
    const m = policyMembers[String(x.id)];
    o(pid, 'TokenQuotaPolicy', shownName(x.name, `정책 #${x.id} · ${fmtValue('TokenQuotaPolicy', 'targetType', x.target_type)}`), filled({
      targetType: x.target_type, period: x.period_type, scope: x.scope, deployScope, tokenLimit: int(x.token_limit), onExceed: x.action_on_exceed,
      active: !!x.is_active, origin: 'synced', poolUsed: x.target_type === 'role_total' ? int(m?.pool_used_tokens) : undefined,
      // 대상 유형이 제품 사실(토큰 관리 뎁스)에 없으면 이 정책이 누구에게 닿는지 모른다: 한도 판정이 이 정책으로 결론 내지 않는다
      unverified: depth ? undefined : true,
    }));
    if (depth) l('atDepth', pid, depth);
    if (x.target_type === 'role' || x.target_type === 'role_total') l('limits', pid, `r-${x.target_id}`);
    if (x.target_type === 'user') l('limits', pid, `u-${x.target_id}`);
    const modelId = String(x.model_id ?? '').trim();
    if (providerOf(x.model_provider) && modelId) l('forModel', pid, llm(x.model_provider, modelId));
    l('gatedBy', pid, 'act-quota-policy');
    // 사용량 0 은 만들지 않는다(없으면 0 으로 본다)
    ((m?.members ?? []) as J[]).filter((u) => Number(u.used_tokens) > 0).forEach((u) => {
      const person = objects.find((y) => y.id === `u-${u.user_id}`);
      if (!person) return;
      const q = o(`qu-${x.id}-${u.user_id}`, 'QuotaUsage', `사용량 · ${objects.find((y) => y.id === pid)?.title ?? `정책 #${x.id}`} · ${person.title}`, { usedTokens: Math.round(Number(u.used_tokens)) });
      l('logs', pid, q); l('usageOf', q, person.id);
    });
  });

  // ── 모델: 카탈로그 · 모델 사용 색인 · 역할별 모델 · 30일 사용량 ──
  const catalog: J[] | undefined = d.llmCatalog ? rowsOf(d.llmCatalog, 'items') : undefined;
  const catalogKey = (x: J) => modelIdOf(providerOf(x.provider), String(x.model_id ?? '').trim());
  const listedIds = new Set<string>(((d.agents?.workflows ?? []) as J[]).map((a) => String(a.workflow_id)));
  // 색인의 워크플로 가운데 에이전트 관리 목록에 있는 것만 센다. 읽지 않은 모델은 undefined
  const usedBy = (x: J): string[] | undefined => {
    const v = d.llmCatalogWorkflows?.[String(x.id)];
    return v === undefined ? undefined : rowsOf(v, 'workflows').map((w) => (typeof w === 'string' ? w : String(w.workflow_id))).filter((w) => listedIds.has(w));
  };
  // 정의를 읽지 않아 모델이 없는 에이전트는 사용 색인으로 채운다. 색인은 모델 id 만으로 맞추므로 같은 id 가 여러 제공사에 있으면 이미 그래프에 있는 모델을 먼저 고른다
  const usesModel = (id: string) => links.some((x) => x.type === 'uses' && x.from === id && x.to.startsWith('llm-'));
  [...(catalog ?? [])].sort((a, b) => Number(has.has(catalogKey(b))) - Number(has.has(catalogKey(a)))).forEach((x) => (usedBy(x) ?? []).forEach((wid) => {
    const id = `wf-${wid}`;
    if (has.has(id) && !defs[wid] && !usesModel(id)) l('uses', id, llm(x.provider, String(x.model_id ?? '').trim()));
  }));
  const catalogRows = new Map<string, J>((catalog ?? []).map((x) => [catalogKey(x), x]));
  const tokensByModel: J[] = d.adminOverview?.sections?.tokens?.data?.by_model ?? [];
  objects.filter((x) => x.type === 'LlmModel').forEach((m) => {
    const row = catalogRows.get(m.id);
    Object.assign(m.props, filled({
      // 제공사가 꺼져 있으면(provider_info 없음) 카탈로그에서 켜져 있어도 쓸 수 없다
      catalog: !catalog ? 'unknown' : !row ? 'unlisted' : row.deprecated ? 'deprecated' : row.enabled && row.provider_info !== null ? 'enabled' : 'disabled',
      roleScope: !row ? undefined : row.role_allowlist === null || row.role_allowlist === undefined ? 'all' : row.role_allowlist.length ? 'roles' : 'superuser',
      // 제공사 종류 local 은 「설정이 필요 없는 제공사」라 CLI 백엔드(Claude Code · Codex)도 들어 있다. CLI 백엔드는 바깥 제공사를 부르므로 외부다
      network: row?.provider_info?.kind ? (row.provider_info.kind === 'local' && !row.capabilities?.cli_backend ? 'closed' : 'external') : undefined,
      maxContext: int(row?.capabilities?.max_context),
      geniesAll: row ? usedBy(row)?.length : undefined,
      tokens30d: int(tokensByModel.find((b) => modelIdOf(providerOf(b.provider), String(b.model ?? '').trim()) === m.id)?.tokens),
    }));
  });
  const matrixModels = new Map<string, J>(((d.llmOverridesMatrix?.models ?? []) as J[]).map((x) => [String(x.id), x]));
  ((d.llmOverridesMatrix?.overrides ?? []) as J[]).filter((x) => x.enabled).forEach((x) => {
    const m = matrixModels.get(String(x.model_catalog_id));
    if (m) l('allowsModel', `r-${x.role_id}`, catalogKey(m));
  });
  // 쓰이는 외부 모델: 등록 · 변경은 결재 대상 행위(제품에 없음)이고, 그 모델을 가리키는 활성 차단 정책이 없으면 권고 정책을 꺼진 채로 둔다
  objects.filter((x) => x.type === 'LlmModel' && x.props.network === 'external' && links.some((y) => y.type === 'uses' && y.to === x.id)).forEach((m) => {
    l('gatedBy', m.id, 'act-model-change');
    if (modelCapped(new World(objects, links), m)) return;
    const rec = o(`tq-rec-m-${m.id.slice(4)}`, 'TokenQuotaPolicy', `권고 · ${m.props.modelId || m.title} 월 한도`, { targetType: 'all_users', period: 'monthly', scope: 'total', deployScope: 'all', tokenLimit: REC_MODEL_LIMIT, onExceed: 'block', active: false, origin: 'recommended' });
    const d1 = depthOf(objects, 'all_users');
    if (d1) l('atDepth', rec, d1);
    l('forModel', rec, m.id);
  });

  // ── 자산의 주인 · 공유(관리 목록). 정의에서 만든 같은 키의 Object 에 잇는다 ──
  const own = (uid: unknown, rid: string) => { if (!links.some((x) => x.type === 'owns' && x.to === rid)) l('owns', `u-${uid}`, rid); };
  const shareRoles = (rid: string, names: unknown) => (Array.isArray(names) ? names : []).forEach((rn: string) => roleIdByName[rn] && l('sharedWith', rid, roleIdByName[rn]));
  const dbRows = new Map<string, J>(rowsOf(d.dbConnections, 'data', 'connections').map((x) => [String(x.id), x]));
  /** DB 연결 Object 의 아이디. 관리 목록에 있는 연결이면 Object 를 만들고(결재 문서가 가리키는 연결이 정의에 없는 경우) 종류 · 접근 · 주인 · 공유를 채운다. */
  const dbConn = (cid: string) => {
    const rid = `db-${short(cid)}`;
    const row = dbRows.get(cid);
    if (!row) return rid;
    o(rid, 'DbConnection', `DB 연결 #${short(cid)}`);
    Object.assign(objects.find((x) => x.id === rid)!.props, filled({
      dbType: row.db_type ? String(row.db_type) : undefined, access: row.read_only === undefined ? undefined : row.read_only ? 'read_only' : 'read_write', rowCap: int(row.max_rows_limit),
    }));
    own(row.user_id, rid);
    if (row.is_shared) shareRoles(rid, row.share_roles);
    return rid;
  };
  dbRows.forEach((_, cid) => { if (has.has(`db-${short(cid)}`)) dbConn(cid); });
  rowsOf(d.mcpSessions, 'sessions').forEach((x) => {
    const rid = `mcp-${short(String(x.session_id))}`;
    if (!has.has(rid)) return;
    own(x.user_id, rid);
    if (x.is_shared) shareRoles(rid, x.share_roles);
  });
  rowsOf(d.knowledgeCollections, 'collections', 'items', 'data').forEach((x) => { const rid = `kb-${short(String(x.collection_name))}`; if (has.has(rid)) own(x.user_id, rid); });

  // 도구 권한 예외 · 판정 기록
  (d.toolPermExceptions?.exceptions ?? []).forEach((e: J) => {
    const id = `tx-${e.id}`;
    o(id, 'ToolException', opt.mask ? (opt.personName && e.user_id != null ? `${personTitle(e.user_id, '')} · ${shownName(e.workflow_name, `예외 #${e.id}`)} · ${e.kind_name ?? e.kind}` : `예외 #${e.id} · ${e.kind_name ?? e.kind}`) : `${e.user_name} · ${e.workflow_name} · ${e.kind_name ?? e.kind}`, {
      status: EXC[e.state] ?? 'unknown', version: e.workflow_version ? `v${e.workflow_version}` : '', until: String(e.expires_at ?? '').slice(0, 10), reason: opt.mask ? '' : e.reason ?? '',
    });
    l('exceptionFor', id, `u-${e.user_id}`); l('exceptionOn', id, `wf-${e.workflow_id}`); l('opens', id, `tb-${e.kind}`); l('gatedBy', id, 'act-toolex');
  });
  const all: J[] = d.toolPermLogs?.logs ?? [];
  const logs: J[] = all.filter((x: J) => x.kind);
  const byKind = new Map<string, { pass: number; violation: number; blocked: number }>();
  logs.forEach((x) => { const c = byKind.get(x.kind) ?? { pass: 0, violation: 0, blocked: 0 }; if (x.decision in c) c[x.decision as 'pass'] += 1; byKind.set(x.kind, c); });
  byKind.forEach((c, k) => { o(`td-${k}`, 'ToolDecision', `판정 기록 · ${objects.find((x) => x.id === `tb-${k}`)?.title ?? k}`, c); l('logs', 'set-toolperm', `td-${k}`); });
  logs.forEach((x) => l('callsTool', `wf-${x.workflow_id}`, `tb-${x.kind}`));
  // 도구 권한 설정 변경도 같은 기록 표에 남는다(묶음 칸이 빈 policy_change)
  const pc = all.filter((x: J) => x.decision === 'policy_change').length;
  if (pc) { o('td-policy', 'ToolDecision', '도구 권한 설정 변경 기록', { policyChanges: pc }); l('logs', 'set-toolperm', 'td-policy'); }
  // SSH 묶음을 쓰는 에이전트는 사용자 개인 SSH 서버에 접속한다
  objects.filter((x) => x.type === 'Agent' && links.some((y) => y.type === 'callsTool' && y.from === x.id && y.to === 'tb-ssh')).forEach((x) => l('uses', x.id, 'ssh-personal'));
  // 도구 게시 결재
  l('gatedBy', 'gt-forge', aid('tool.publish'));

  // 결재 문서(결재 로그 전체). 대상 참조(target_ref)는 「행위|칸=값,칸=값」 · 「종류:id」 꼴을 일반으로 읽고, 들어 있는 칸으로 대상을 정한다:
  // 연결 id 가 있으면 DB 연결, 항목(item_id)과 워크플로가 있으면 그 워크플로의 앱, 워크플로만 있으면 에이전트
  const refFields = (ref: string) => {
    const f: Record<string, string> = {};
    ref.split('|').flatMap((x) => x.split(',')).forEach((x) => { const m = /^\s*([A-Za-z_]+)\s*[=:]\s*(.+?)\s*$/.exec(x); if (m && !(m[1] in f)) f[m[1]] = m[2]; });
    return f;
  };
  const now = Date.parse(raw.readAt) || Date.now();
  (d.approvalLog?.rows ?? []).forEach((r: J) => {
    const act = objects.find((x) => x.type === 'ApprovalAction' && x.props.key === r.action_type)?.id;
    if (!act) return;
    const id = `req-${r.id}`;
    o(id, 'ApprovalRequest', opt.mask ? `${objects.find((x) => x.id === act)?.title} 요청 #${r.id}` : r.title, {
      status: REQ[r.status] ?? 'unknown', step: `${r.current_step_order ?? 0}/${r.step_count ?? 0}`,
      waitDays: r.status === 'pending' ? Math.max(0, Math.round((now - Date.parse(r.created_at)) / 86400000)) : 0,
      action: r.action_type,
    });
    // 요청자와 작성 양식(둘 다 결재 로그에 있다)
    if (r.requester_id !== undefined && r.requester_id !== null) l('requestedBy', id, `u-${r.requester_id}`);
    if (r.form_id && String(r.form_id) !== 'None') l('filedWith', id, `form-${r.form_id}`);
    const f = refFields(String(r.target_ref ?? ''));
    const wid = f.workflow_id ?? f.workflow;
    const cid = f.connection_id;
    if (cid) l('recordedAs', dbConn(cid), id);
    else if (f.item_id && wid) {
      // 앱: 결재 문서의 대상(워크플로 · 앱 항목)으로 만든다. 공유 범위 · API 단계는 관리 API 에 없어 비워 둔다
      const slug = f.item_id.replace(/^[a-z_]+:/, '').replace(/@v\d+$/, '');
      if (!slug) return;
      const app = o(`app-${short(`${wid}|${slug}`)}`, 'AgentApp', opt.mask ? `앱 #${short(`${wid}|${slug}`)}` : slug);
      l('gatedBy', app, act); l('recordedAs', app, id); l('builtBy', app, `wf-${wid}`);
    } else if (wid) l('recordedAs', `wf-${wid}`, id);
  });

  // 점검 · 위험 평가
  (d.inspections?.inspections ?? []).filter((x: J) => x.inspectionCycle).forEach((x: J) => {
    const id = `insp-${x.id}`;
    o(id, 'Inspection', opt.mask && !opt.agentName ? `점검 #${x.id}` : `${agentTitle(x.workflowName, x.id)} 점검`, { cycle: x.inspectionCycle, result: x.inspectionStatus === 'late' ? 'overdue' : x.inspectionResult === 'normal' ? 'normal' : 'needs-improvement', due: String(x.nextInspectionDate ?? '').slice(0, 10) });
    l('inspectedBy', `wf-${x.workflowId}`, id);
    // 점검 담당자(대상 워크플로가 Geny 목록에 없는 점검도 담당자로 이어진다)
    if (x.managerId !== undefined && x.managerId !== null && x.managerId !== '') l('inspector', id, `u-${x.managerId}`);
  });

  // 자원 종류의 설치 전체 건수(그래프에 없는 작업 중 Geny 의 자원까지). 읽지 못한 값은 0 이 아니라 비운다
  const count = (id: string, n: unknown, orphan?: unknown) => {
    const x = objects.find((y) => y.id === id);
    if (x) Object.assign(x.props, filled({ count: int(n), orphanCount: int(orphan) }));
  };
  const summary: J = d.genySummary ?? {};
  count('rk-workspace', d.genyLimits?.total_agents ?? summary.workspaces?.total_agents, d.genyLimits ? ((d.genyLimits.items ?? []) as J[]).filter((x) => x.orphan).length : undefined);
  count('rk-sandbox', inventory ? agentTrees.length : summary.sandboxes?.workspace_count);
  count('rk-chatsbx', inventory ? trees.filter((t) => t.scope === 'chat').length : undefined);
  count('rk-workerpod', inventory?.pod_count ?? summary.sandboxes?.pod_count);
  count('rk-pyenv', inventory ? pods.reduce((n, pod) => n + (Number(pod.envs_cached) || 0), 0) : undefined);
  count('rk-snapshot', snapshots?.count, snapshots?.orphan_count);
  count('rk-session', d.genyAgents?.total ?? summary.agents?.total, d.genyAgents?.orphan_count);
  count('rk-model', catalog?.filter((x) => x.enabled && !x.deprecated).length);
  count('rk-quota', d.tokenPolicies ? policyRows.filter((x) => x.is_active).length : undefined);
  count('rk-llmkey', d.llmCredentials ? rowsOf(d.llmCredentials, 'credentials').length : undefined);
  count('rk-mcp', d.mcpSessions ? rowsOf(d.mcpSessions, 'sessions').length : undefined);
  count('rk-db', d.dbConnections ? dbRows.size : undefined);
  count('rk-collection', d.knowledgeCollections ? rowsOf(d.knowledgeCollections, 'collections', 'items', 'data').length : undefined);
  count('rk-filestore', d.filestoreStorages ? d.filestoreStorages.count ?? rowsOf(d.filestoreStorages, 'storages', 'items', 'data').length : undefined);
  count('rk-appserver', d.devstudioApps ? d.devstudioApps.count ?? rowsOf(d.devstudioApps, 'items').length : undefined);
  count('rk-app', d.genyLimits ? [...appCount.values()].reduce((n, x) => n + x, 0) : undefined);
  count('rk-apitool', objects.filter((x) => x.type === 'ApiTool').length || undefined);
  // 그래프 밖 Geny 의 한도 상태: 자원 관리 API 의 줄 가운데 그래프에 올리지 않은 Geny 의 것만 센다(그래프 안은 화면이 Object 로 센다).
  // 그래프에는 일부 Geny 만 있어 그래프 밖 Geny 의 초과 · 임박이 화면에서 빠지지 않게 한다
  if (d.genyLimits) {
    const tally = (used: (x: J) => unknown, quota: (x: J) => unknown) => {
      const t = { overOut: 0, nearOut: 0, unlimitedOut: 0, unmeasuredOut: 0 };
      ((d.genyLimits.items ?? []) as J[]).filter((x) => !x.orphan && !has.has(`wf-${x.workflow_id}`)).forEach((x) => {
        const q = Number(quota(x));
        const u = used(x);
        if (q === 0) t.unlimitedOut += 1;
        else if (typeof u !== 'number' || !Number.isFinite(q)) t.unmeasuredOut += 1;
        else if (u >= q) t.overOut += 1;
        else if ((u / q) * 100 >= NEAR_PCT) t.nearOut += 1;
      });
      return t;
    };
    const put = (id: string, t: Record<string, number>) => { const x = objects.find((y) => y.id === id); if (x) Object.assign(x.props, t); };
    put('rk-workspace', tally((x) => x.workspace_bytes, (x) => x.workspace_quota_bytes));
    put('rk-sandbox', tally((x) => x.sandbox_largest_bytes, (x) => x.sandbox_quota_bytes));
  }

  // 실행 · 토큰 사용량(90일)과 인프라(서버 · 워크로드 · 모델 서빙 · 네트워크 · 저장소 · 배포 앱)
  addUsage(d, { objects, links, has: (id) => has.has(id), l, agentId: (wid) => `wf-${wid}` });
  addInfra(raw.infra, { objects, has: (id) => has.has(id), o, l, providerOf, modelKey: (p, m) => modelIdOf(providerOf(p), m.trim()) });
  // 장애 · 로그(플랫폼 서비스 · 오류 묶음 · 장애 알림). 워크로드가 생긴 뒤라 서비스 → 워크로드를 잇는다
  addIncidents(d, { objects, has: (id) => has.has(id), o, l, scrub: (s) => (opt.agentName ? opt.agentName(s) : s), short, collector: raw.collector, errorSources: raw.errorSources?.sources });
  // 활동 기록(최근 30일 전체 로그): 사람 · Geny · 역할 · 설정 · 결재 문서가 다 생긴 뒤에 잇는다
  addActivity(d, { objects, has: (id) => has.has(id), o, l, scrub: (s) => (opt.agentName ? opt.agentName(s) : s), users, roles,
    agents: d.agents?.workflows ?? [], requests: d.approvalLog?.rows ?? [], collector: raw.collector });
  // 따로 옮기는 어댑터가 없는 제품 관리 화면의 목록 줄(그 화면 이름의 종류). 만든 종류 정의는 스냅숏에 실어 보낸다
  const accounts = new Set<string>(((d.users?.users ?? []) as J[]).flatMap((u) => [u.full_name, u.username, u.email]).filter((x): x is string => typeof x === 'string' && x.trim().length >= 3).map((x) => x.trim()));
  const screenTypes = addScreenLists(d, { o, l, has: (id) => has.has(id), scrub: (s) => (opt.agentName ? opt.agentName(s) : s), short, accounts, named: !opt.mask });
  // 설치의 관리 구조: 관리 권한(정의 · 역할 부여)과 운영 설정 전부(설치의 분류대로). 설치가 알려 주는 대로 옮긴다
  addRights(d, { o, l, has: (id) => has.has(id), objects, screens: raw.screens });
  addSettingGroups(d, { o, l, has: (id) => has.has(id), objects, screens: raw.screens });

  const readBefore = new Set(reread);
  overlay();
  // 뒤에 만든 코드 사실을 그 가지에서 다시 읽었으면 앞의 사실과 같이 판정한다(만들 때 단 「판 확인 안 됨」은 다시 본다)
  objects.filter((x) => reread.has(x.id) && !readBefore.has(x.id)).forEach((x) => { delete x.props.unverified; settle(x); markStale(x); });
  // 코드 사실끼리의 링크(오브젝트를 다 만든 뒤). 설정이 닿는 대상과 자원 종류의 결재 행위는 양끝이 있는 것만 이어진다
  CODE_FACT_LINKS.forEach((x) => l(x.type, x.from, x.to));
  const fixtureKey = new Map(GENY.objects.filter((x) => x.type === 'Setting').map((x) => [x.id, String(x.props.key)]));
  SETTING_TARGETS.forEach(([s, t]) => l('configures', has.has(s) ? s : sid(fixtureKey.get(s) ?? ''), t));
  gateLinks(objects).forEach((x) => l(x.type, x.from, x.to));

  // 제작 권한 관리가 꺼져 있으면 모든 역할이 에이전트를 만들 수 있다: 설정이 닿는 대상은 역할 전체다
  // (사용자 · 공유 · 한도와 이어진 역할만: 아무도 쓰지 않는 역할은 아래에서 뺀다)
  const maker = sid('AGENT_PERMISSION_MANAGEMENT');
  if (has.has(maker) && !links.some((x) => x.type === 'configures' && x.from === maker)) {
    const used = new Set(links.flatMap((x) => [x.from, x.to]));
    objects.filter((x) => x.type === 'Role' && used.has(x.id)).forEach((x) => l('configures', maker, x.id));
  }

  // 연결이 하나도 없는 비활성 · 승인 대기 사용자는 그래프에서 뺀다(활성 사용자는 역할이 없어도 남기고 규칙 role-missing 이 따로 본다).
  // 노출하는 대상이 없는 외부 노출 경로도 뺀다.
  // 연결이 없는 것도 뺀다: 어느 결재선 · 문서도 쓰지 않는 양식, 연결 모델이 없는 서빙 주소,
  // 워크로드를 직접 관리하지 않는 배포 앱(앱 묶음), 대상 워크로드가 수집되지 않은 네트워크 정책.
  const PRUNE_UNLINKED = ['ApprovalForm', 'ModelServing', 'DeployApp', 'NetPolicy'];
  // ── 자산의 결재: 자산 항목마다 그 종류가 대상인 결재 대상 행위(스키마 행위 표의 대상 종류)에 잇는다 ──
  // 행위 표에 없는 새 행위(제품 결재 목록에 새로 생긴 것)는 같은 접두(agent. · app. …)의 아는 행위들이 가장 많이 대상으로 삼는 종류를 배운다.
  // 어느 항목에만 걸리는지는 모르므로 그 종류의 항목 전부에 잇고 「대상 판단」에 남긴다. 한 종류로 갈리지 않으면 잇지 않는다
  const targetsOf = (key: string) => (ACTION_TYPES.find((t) => t.key === key)?.target ?? '').split(' · ').map((t) => t.trim()).filter(Boolean);
  const learnedTarget = (key: string) => {
    const pre = `${key.split('.')[0]}.`;
    const n = new Map<string, number>();
    ACTION_TYPES.filter((t) => t.key.startsWith(pre)).flatMap((t) => targetsOf(t.key)).filter((t) => t !== 'ResourceKind').forEach((t) => n.set(t, (n.get(t) ?? 0) + 1));
    const top = Math.max(0, ...n.values());
    const lead = [...n].filter(([, c]) => c === top).map(([t]) => t);
    return top > 0 && lead.length === 1 ? lead[0] : null;
  };
  const gateOf = new Map<string, { act: string; all: boolean }[]>();
  objects.filter((x) => x.type === 'ApprovalAction').forEach((a) => {
    const key = String(a.props.key);
    // 행위 표나 자원 종류 결재 연결(제품 사실)에 있는 행위는 대상을 안다(자원 종류 연결은 gateLinks 가 잇는다)
    const known = ACTION_TYPES.some((t) => t.key === key) || RESOURCE_GATES.some(([, k]) => k === key);
    const learned = known ? null : learnedTarget(key);
    if (learned) a.props.targetFrom = `${OT[learned]?.label ?? learned}(행위 표에 없어 같은 ${key.split('.')[0]}. 행위들의 대상을 따름)`;
    (known ? targetsOf(key) : learned ? [learned] : []).forEach((t) => gateOf.set(t, [...(gateOf.get(t) ?? []), { act: a.id, all: !known }]));
  });
  objects.forEach((x) => (gateOf.get(x.type) ?? []).filter((g) => g.all || OT[x.type]?.group === 'asset').forEach(({ act }) => l('gatedBy', x.id, act)));
  // 에이전트마다 일하는 곳(기존 샌드박스 · 에이전트 컴퓨터)과 에이전트 컴퓨터의 나가는 통신 정책(관리 API 의 에이전트 컴퓨터 목록).
  // 못 읽었거나 목록에 없는 에이전트는 값을 비워 둔다(막는 장치가 없다고 보지 않는다)
  if (read('genyVmAgents')) {
    const agentById = new Map(objects.filter((x) => x.type === 'Agent').map((x) => [x.id, x]));
    // 정책도 관리자 기본값도 없는(legacy) 에이전트가 모든 공인 주소로 나가는가(기본 통신 설정의 legacy_open). 못 읽었으면 비워 둔다
    const legacyOpen = read('genyVmNetwork') && typeof d.genyVmNetwork.legacy_open === 'boolean' ? d.genyVmNetwork.legacy_open as boolean : undefined;
    rowsOf(d.genyVmAgents, 'items').forEach((x: J) => {
      const a = agentById.get(`wf-${x?.workflow_id}`);
      if (!a || (x.use !== 'sandbox' && x.use !== 'vm')) return;
      a.props.workPlace = x.use;
      const mode = x.use === 'vm' && typeof x.network?.mode === 'string' ? x.network.mode : '';
      if (!mode) return;
      a.props.egressMode = mode;
      // 모든 공인 주소로 나가는가: 전체 허용은 예, 차단 · 부분 허용은 아니요(플랫폼 주소와 지목한 대상만), 예전 설정은 전역 설정 값
      const pub = mode === 'open' ? true : mode === 'block' || mode === 'allowlist' ? false : mode === 'legacy' ? legacyOpen : undefined;
      if (pub !== undefined) a.props.egressPublic = pub;
    });
  }
  // 배포된 에이전트마다 판정 모델이 시스템 프롬프트를 읽고 낸 조회 · 답변 범위 제한 판정. 판정하지 못한 에이전트는 판정 불가와 그 까닭
  if (raw.promptJudge?.agents) {
    const agentById = new Map(objects.filter((x) => x.type === 'Agent').map((x) => [x.id, x]));
    Object.entries(raw.promptJudge.agents).forEach(([wid, j]) => {
      const a = agentById.get(`wf-${wid}`);
      if (!a) return;
      a.props.promptScope = j.verdict === 'limited' || j.verdict === 'open' ? j.verdict : 'unclear';
      const why = j.verdict ? j.reason : j.unread;
      if (why) a.props.promptScopeWhy = opt.agentName ? opt.agentName(why) : why;
      if (j.model) a.props.promptScopeBy = j.model;
      if (j.at) a.props.promptScopeAt = String(j.at).slice(0, 10);
    });
  }
  const linked = new Set(links.flatMap((x) => [x.from, x.to]));
  const exposing = new Set(links.filter((y) => y.type === 'exposes').map((y) => y.from));
  const lonely = new Set(objects.filter((x) => (x.type === 'Person' && !linked.has(x.id) && !Object.values(DRAFT_PROP).some((k) => x.props[k]) && x.props.status !== 'active')
    || (x.type === 'Exposure' && !exposing.has(x.id))
    || (PRUNE_UNLINKED.includes(x.type) && !linked.has(x.id))).map((x) => x.id));
  const keep = objects.filter((x) => !lonely.has(x.id));
  const roleLonely = new Set(keep.filter((x) => x.type === 'Role' && !linked.has(x.id)).map((x) => x.id));
  const final = keep.filter((x) => !roleLonely.has(x.id));

  const nUsers = users.length;
  const nSuper = users.filter((u) => u.is_superuser).length;
  const agentsAll = agentRows.length;
  const gone = (id: string) => lonely.has(id) || roleLonely.has(id);
  const finalLinks = links.filter((x) => !gone(x.from) && !gone(x.to));
  return {
    id: 'live',
    name: 'XGEN',
    short: 'XGEN',
    // 원본 이름은 동기화한 주소의 첫 마디(설치마다 다르다)
    source: sourceOf(raw.base),
    basis: `${sourceOf(raw.base)} 관리 API · 동기화 ${raw.readAt.slice(0, 16).replace('T', ' ')}`,
    desc: `연결된 XGEN 관리 API(결재 · 도구 권한 · 에이전트 · 설정 · 사용자 · 통제 정책 · 점검)를 읽기만 해서 옮긴 그래프입니다. 사용자 ${nUsers}명(슈퍼유저 ${nSuper}) 중 활성 사용자와 역할 · 소유 · 결재에 연결된 사용자, 에이전트(Geny · 캔버스) ${agentsAll}개 중 배포 · 공유 · 고정 · 판정 기록이 있는 ${Object.keys(defs).length}개를 표시하고, 소유자만 쓰는 작업 중 에이전트는 사용자별 수로 집계합니다. Geny 별 샌드박스 · 작업 공간 · 보관본 · 기억과 토큰 한도 정책 · 모델 카탈로그를 함께 읽습니다.${opt.mask ? (opt.personName ? ' 공개 주소라 사용자 이름은 가명(홍길동, 이순신 등)으로 바꾸고, 에이전트 · 결재선 · 정책 이름 속 사람 · 고객사 이름도 바꿔 표시합니다.' : ' 공개 주소라 사용자 · 역할 · 에이전트 · 자원 이름은 번호로 가렸습니다.') : ''}`,
    objects: final,
    links: finalLinks,
    baseline: buildBaseline(final, finalLinks, orgFrom(d.users?.users ?? [])),
    // 관리 화면은 제품 화면 계약에서 찾아 build-live 가 채운다
    menus: [],
    types: screenTypes,
    steps: {},
  };
}

// ── 증분 반영: 공개 데이터 파일(public/data/live.json)의 모양과, 앞 판과의 차이 ──
export interface LiveChange {
  at: string;
  added: { id: string; type: string; title: string }[];
  removed: { id: string; type: string; title: string }[];
  changed: { id: string; title: string; prop: string; from: string; to: string }[];
  links: { added: number; removed: number };
  opened: string[];
  closed: string[];
}

export interface LiveSnapshot {
  readAt: string;
  /** 마지막으로 원본을 확인한 시각(데이터가 그대로면 readAt 은 그대로, 이것만 새로) */
  checkedAt?: string;
  /** 데이터 원본 이름(동기화한 주소의 첫 마디) */
  source?: string;
  basis: string;
  desc: string;
  objects: Obj[];
  links: Link[];
  /** 제품 화면 계약에서 찾은 관리 화면(build-live) */
  menus?: Menu[];
  /** 실데이터에서 생긴 종류(제품 화면 목록 줄) */
  types?: DynamicType[];
  /** 설치 구조(build-live): 읽은 프론트 판(가지 · 커밋, 어디서 정했는지) · 권한 자원 수 · 이 설치에 없는 화면 */
  structure?: { front?: string | null; head?: string | null; frontFrom?: string | null; rights?: number; notHere?: string[] };
  /** 설치의 화면 설정(설치 파일 console): 첫 화면(home: dashboard · map), 역할 층, 왼쪽 큰 탭의 이름(title) */
  console?: { home?: 'dashboard' | 'map'; roleLayers?: boolean; title?: string };
  /** 미연결: 이번 판에 읽지 못한 원본(응답 코드), 일부러 읽지 않은 원본, 그래서 판정하지 못한 규칙 */
  unread?: { failed: Record<string, number | string>; carried?: Record<string, string>; quiet: string[]; absent?: string[]; rules: { rule: string; title: string; objects: string[]; missing?: string[] }[];
    /** 일부만 읽은 원본(최근 몇 건만 읽는 목록 · 상한을 둔 상세): 원본 키, 그 원본이 만드는 종류, 그 원본을 읽는 관리 화면, 읽은 수 · 전체 수(모르면 null) */
    partial?: { source: string; type?: string; name?: string; kept: number; total: number | null }[] };
  /** 운영 정책(설치 파일의 policy): 한도 임박 기준 · 슈퍼유저 비율 · 결재 대기 일수 */
  policy?: Record<string, number>;
  changes: LiveChange[];
  /** 통제 공백마다 그 공백을 닫는 콘솔 조작 차례(주기 작업이 미리 찾아 돌려 본 것, model/fixPlan.ts). 공백 id → 계획 */
  plans?: Record<string, ShippedPlan>;
}

/** 동기화한 관리 주소 → 원본 이름(호스트 첫 마디). 모르면 「제품」 */
const sourceOf = (base: unknown) => { try { return new URL(String(base)).hostname.split('.')[0] || '제품'; } catch { return '제품'; } };

const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v));

/** 두 판의 차이(오브젝트 더함 · 뺌 · 속성 바뀜, 링크 수, 열린 공백 · 닫힌 공백). */
/** observed: 관측값 속성(스키마 observed)이면 참. 그 값의 변화는 통제 변경이 아니라 이력에 넣지 않는다 */
export function diffSnapshots(prev: Pick<LiveSnapshot, 'objects' | 'links'> | null, next: Pick<LiveSnapshot, 'objects' | 'links'>, at: string, gapsPrev: string[], gapsNext: string[],
  observed: (type: string, prop: string) => boolean = () => false): LiveChange {
  const pm = new Map((prev?.objects ?? []).map((x) => [x.id, x]));
  const nm = new Map(next.objects.map((x) => [x.id, x]));
  const key = (x: Link) => `${x.type}|${x.from}|${x.to}`;
  // 미연결 항목에 닿는 링크는 읽지 못해 비었을 수 있어 더함 · 뺌을 세지 않는다
  const dim = (x: Link) => pm.get(x.from)?.props.unread === true || pm.get(x.to)?.props.unread === true || nm.get(x.from)?.props.unread === true || nm.get(x.to)?.props.unread === true;
  const pl = new Set((prev?.links ?? []).filter((x) => !dim(x)).map(key));
  const nl = new Set(next.links.filter((x) => !dim(x)).map(key));
  const changed: LiveChange['changed'] = [];
  next.objects.forEach((x) => {
    const p = pm.get(x.id);
    if (!p) return;
    // 미연결이 되거나 풀린 항목은 값이 바뀐 것이 아니라 읽지 못한 것이다: 미연결 여부만 남긴다
    if (p.props.unread === true || x.props.unread === true) {
      if (show(p.props.unread) !== show(x.props.unread)) changed.push({ id: x.id, title: x.title, prop: 'unread', from: show(p.props.unread), to: show(x.props.unread) });
      return;
    }
    if (p.title !== x.title) changed.push({ id: x.id, title: x.title, prop: 'title', from: p.title, to: x.title });
    new Set([...Object.keys(p.props), ...Object.keys(x.props)]).forEach((k) => {
      if (!observed(x.type, k) && show(p.props[k]) !== show(x.props[k])) changed.push({ id: x.id, title: x.title, prop: k, from: show(p.props[k]), to: show(x.props[k]) });
    });
  });
  return {
    at,
    added: prev ? next.objects.filter((x) => !pm.has(x.id)).map((x) => ({ id: x.id, type: x.type, title: x.title })) : [],
    removed: (prev?.objects ?? []).filter((x) => !nm.has(x.id)).map((x) => ({ id: x.id, type: x.type, title: x.title })),
    changed,
    links: { added: prev ? [...nl].filter((k) => !pl.has(k)).length : 0, removed: [...pl].filter((k) => !nl.has(k)).length },
    opened: gapsNext.filter((g) => !gapsPrev.includes(g)),
    closed: gapsPrev.filter((g) => !gapsNext.includes(g)),
  };
}

/** 일부만 읽은 원본(raw.partial)이 만드는 항목 종류와 연결: 그 원본을 빼고 어댑터를 다시 돌려(without) 사라지는 것.
 *  값만 보태는 원본(에이전트 컴퓨터 목록 → 에이전트의 일하는 곳)은 못 읽은 항목의 값이 비어 그 항목이 판정 불가로 드러나므로 종류에 달지 않는다.
 *  madeBy: 원본 키 → 그 원본이 만드는 항목 종류 · 연결 종류. 관리 화면 잇기가 더하는 연결과 섞이지 않게 어댑터 결과만으로 정하고, 표시는 판정 직전에 mark 로 단다.
 *  그 종류를 훑은 규칙은 「일부만 읽음」(공백이 없으면 판정 불가). 읽은 수 · 전체 수는 항목에 두지 않는다(새로 읽을 때마다 늘어 바뀐 것으로 세지 않게) */
export function partialMarks(c: Pick<CaseData, 'objects' | 'links'>, keys: string[], without: (k: string) => Pick<CaseData, 'objects' | 'links'>) {
  const lk = (x: Link) => `${x.type}|${x.from}|${x.to}`;
  const types = new Set<string>();
  const links = new Set<string>();
  const madeBy = new Map<string, string[]>();
  keys.forEach((k) => {
    let n: Pick<CaseData, 'objects' | 'links'>;
    try { n = without(k); } catch { return; }
    const ids = new Set(n.objects.map((o) => o.id));
    const kept = new Set(n.links.map(lk));
    const made = new Set(c.objects.filter((o) => !ids.has(o.id)).map((o) => o.type));
    const lost = c.links.filter((x) => !kept.has(lk(x)));
    made.forEach((t) => types.add(t));
    lost.forEach((x) => links.add(lk(x)));
    madeBy.set(k, [...made, ...new Set(lost.map((x) => x.type))]);
  });
  const mark = () => {
    c.objects.filter((o) => types.has(o.type)).forEach((o) => { o.props.partialRead = true; });
    c.links.filter((x) => links.has(lk(x))).forEach((x) => { x.partial = true; });
  };
  return { types, links, madeBy, mark };
}

export const isEmptyChange = (c: LiveChange) => !c.added.length && !c.removed.length && !c.changed.length && !c.links.added && !c.links.removed;

export function caseFromSnapshot(s: LiveSnapshot): CaseData {
  // 데이터와 함께 온 종류와 화면 계약의 조작을 먼저 등록한다(새로 고침마다 불려도 같은 id 는 한 번만)
  registerTypes(s.types ?? []);
  setPolicy(s.policy);
  // 이 화면 판이 모르는 종류(데이터가 화면 판보다 새 것)는 빼고 보인다: 화면을 다시 올리기 전까지 그 종류만 안 보이고 나머지는 그대로
  const known = s.objects.filter((x) => OT[x.type]);
  const ids = new Set(known.map((x) => x.id));
  const links = known.length === s.objects.length ? s.links : s.links.filter((x) => ids.has(x.from) && ids.has(x.to) && LT[x.type]);
  const menus = (s.menus ?? []).map((m) => ({ ...m, types: (m.types ?? []).filter((t) => OT[t]), ...(m.primary ? { primary: m.primary.filter((t) => OT[t]) } : {}) }));
  registerContractOps(menus);
  // 운영 설정 값의 이름표 · 단위(설치의 선택지와 사실이 적은 뜻)와 종류마다의 관리 화면(규칙의 조치 위치)
  registerSettings(known);
  registerPlaces(menus);
  return {
    id: 'live', name: 'XGEN', short: 'XGEN', basis: s.basis, desc: s.desc,
    objects: known, links, baseline: buildBaseline(known, links, PUBLIC_ORG), menus, types: s.types ?? [], steps: {},
  };
}
