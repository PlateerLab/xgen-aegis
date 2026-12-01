// 관리 조작 엔진: 조작 정의 표(OPS), 변경 묶음(ChangeSet)의 생성 · 결재 판정 · 적용 순서 · 저장 형식.
// React 를 쓰지 않는 순수 모듈이다(화면과 검사 스크립트가 함께 쓴다). 실제 환경에는 아무것도 쓰지 않는다.
// 기존 Object 는 아이디가 아니라 키(행위 키 · 설정 키 · 묶음 키 · 뎁스 키 · 자원 키)로 찾는다.

import { LT, NEAR_PCT, OT, fmtMB, fmtSetting, fmtTokens, fmtValue, propLabel } from './schema';
import { applyOps, type Link, type Obj, type Op, type Val, type World } from './world';

// ── 형 ──

export type Via = 'admin' | 'deploy' | 'none';
export type ChangeState = 'direct' | 'pending' | 'approved' | 'rejected' | 'canceled';
export type Decision = 'approve' | 'reject' | 'cancel';

/** 옛 직접 수정 한 건(속성 값 하나). 옛 저장 값과 옛 설정 파일을 읽는 데만 쓴다. */
export interface PropEdit {
  obj: string;
  prop: string;
  value: Val;
}

export interface ChangeSet {
  id: string;            // 'chg-<seq>'
  at: string;            // 만든 시각(ISO). 옛 직접 수정에서 옮긴 것은 ''
  opId: string;          // 조작 id. 속성 입력은 'prop.edit'
  target: string | null; // 대상 Object id(새로 만드는 조작은 새 Object 의 id)
  label: string;         // 화면 라벨(명사구)
  summary: string;       // 무엇을 어떻게 바꿨나 한 줄
  ops: Op[];             // 비어 있을 수 있다(기록만 남는 조작)
  menu: string;          // 대응 제품 메뉴
  api: string;           // 대응 API
  via: Via;
  action?: string;       // 걸린 결재 대상 행위 key
  state: ChangeState;
  exempt?: boolean;      // 결재 필수였으나 슈퍼유저 면제로 바로 적용됨
  actor?: string | null; // 요청자 Person id
  doc?: { obj: Obj; links: Link[] };   // 결재 문서(결재를 탄 묶음만)
  decidedAt?: string;
  note?: string;         // 반려 사유
}

export type Gate =
  | { kind: 'none' }                                            // 결재 대상 아님
  | { kind: 'missing'; action: string }                         // 결재 행위가 제품에 없음: 바로 적용
  | { kind: 'off'; action: string }                             // 결재 필수 꺼짐: 바로 적용
  | { kind: 'exempt'; action: string }                          // 결재 필수이나 슈퍼유저 면제: 바로 적용
  | { kind: 'required'; action: string; line: string | null; blocked?: boolean };  // 결재 대기 문서 생성. blocked 는 결재선이 없어 요청할 수 없음

export type RunResult = { ok: true; change: ChangeSet } | { ok: false; error: string };

export type FieldKind = 'select' | 'multi' | 'number' | 'text' | 'date' | 'bool' | 'pick' | 'picks';
export type FieldValue = string | number | boolean | string[] | null;
export type Values = Record<string, FieldValue>;
export interface OpCtx { w: World; target: Obj | null; actor: string | null }

export interface Field {
  key: string;
  label: string;                                   // 명사구
  kind: FieldKind;                                 // pick: 대상 하나 고르기, picks: 여러 개
  options?: Record<string, string> | ((ctx: OpCtx) => Record<string, string>);   // select · multi
  pickTypes?: string[];                            // pick · picks 의 Object Type
  pickFilter?: (o: Obj, ctx: OpCtx) => boolean;
  pickDisabled?: (o: Obj, ctx: OpCtx) => string | null;   // 고를 수 없는 사유(「잠긴 묶음」)
  unit?: string;                                   // 'MB' · '토큰' · '일' · '초' · 'USD' …
  required?: boolean;
  initial?: (ctx: OpCtx) => FieldValue;
  hint?: string;                                   // 한 문장
  showIf?: (v: Values) => boolean;                 // 다른 입력 값에 따라 보이는 칸
}

export type Area = 'approval' | 'line' | 'request' | 'tool' | 'user' | 'resource' | 'token' | 'agent' | 'asset' | 'policy' | 'fin' | 'infra' | 'screen';
export const AREA_LABEL: Record<Area, string> = {
  approval: '결재 정책', line: '결재선 · 양식', request: '결재 문서', tool: '도구 통제', user: '사용자 · 역할', resource: '샌드박스 · 자원',
  token: '토큰', agent: '에이전트 · 외부 노출', asset: '자산', policy: '통제 정책 · 운영 설정', fin: '금융권 요구', infra: '인프라', screen: '제품 화면 조작',
};

export interface OpDef {
  id: string;
  area: Area;
  types: string[];                                 // 대상 Object Type. ['*'] 는 대상 없이 새로 만드는 조작
  label: string | ((ctx: OpCtx) => string);        // 상태에 따라 바뀌는 라벨은 함수
  when?: (ctx: OpCtx) => boolean;                  // 버튼을 낼 조건
  disabled?: (ctx: OpCtx) => string | null;        // 버튼은 내되 누를 수 없는 사유
  fields?: Field[] | ((ctx: OpCtx) => Field[]);
  confirm?: 'plain' | 'danger' | ((ctx: OpCtx) => 'plain' | 'danger' | null);   // 확인 창. danger 는 삭제 · 회수 · 초기화
  confirmText?: (ctx: OpCtx) => string;            // 확인 창 본문 한 문장
  validate?: (v: Values, ctx: OpCtx) => string | null;
  build: (v: Values, ctx: OpCtx, newId: (prefix: string) => string) => { ops: Op[]; summary: string; target?: string; anchor?: string };
  action?: string | ((v: Values, ctx: OpCtx) => string | undefined);
  menu: string | ((ctx: OpCtx) => string);
  api: string | ((ctx: OpCtx) => string);
  via: Via | ((v: Values, ctx: OpCtx) => Via);
  /** 온톨로지를 바꾸지 않고 기록만 남는 조작(키 재발급 · 반입 요청). */
  recordOnly?: boolean;
  /** 이 조작의 API 를 실제로 부르는 제품 관리 화면(탭) 메뉴. 화면 계약에서 찾는다(registerContractOps).
   *  null 은 제품 화면에 없는 조치(어느 화면도 부르지 않는 API · 제품에 없는 조치), undefined 는 화면 계약을 모름(제품 예시 데이터) */
  tab?: string | null | ((ctx: OpCtx) => string);
}

// ── 메뉴 · 공통 값 ──

export const MENU = {
  AP: '결재 설정 > 결재 목록 설정',
  LN: '결재 설정 > 결재선 관리',
  FM: '결재 설정 > 결재 양식 관리',
  LOG: '결재 설정 > 결재 로그',
  TP: '사용자 / 접근제어 > 도구 권한',
  UR: '사용자 / 접근제어 > 사용자 관리 · 역할/권한 관리',
  ENV: '환경 설정 > 전체 설정',
  GD: '환경 설정 > 가드레일',
  CP: 'AI 거버넌스 > 통제 정책 관리',
  SB: '샌드박스 배포 값',
  RES: 'Agent 운영 > Agent 자원 관리',
  AG: 'Agent 운영 > Agent 관리',
  TQ: 'Agent 운영 > 사용자 토큰 대시보드 > 정책 설정',
  LLM: '환경 설정 > LLM',
  DB: '데이터 관리 > DB 연결',
  MCP: 'MCP 관리 > MCP 서버 · 카탈로그',
  KB: '지식 운영 > 지식 컬렉션 · 파일 저장소',
  INF: '배포 저장소(배포 값)',
} as const;

// 지금 제품 메뉴(화면 계약). registerContractOps 가 채운다. MENU 값은 화면을 가리키는 힌트이고 보이는 이름은 여기서 찾는다
let LIVE_MENUS: { menu: string; types?: string[]; primary?: string[] }[] = [];
const LIVE_WRAPPED = new WeakSet<object>();
const squash = (x: string) => x.replace(/\([^)]*\)/g, '').replace(/\s+/g, '').toLowerCase();
const pageOf = (x: string) => x.split('>').pop()!.trim();
/** 메뉴 힌트 → 지금 제품 메뉴 이름. 같은 이름이 있으면 그대로, 아니면 화면 이름(마지막 마디)이 같거나 한쪽이 다른 쪽의 앞부분인 화면,
 * 여럿이면 그 종류의 대표 화면 · 같은 분류의 화면 순. 맞는 화면이 없으면: 그 종류를 보여 주는 화면이 하나뿐일 때만 그 화면, 아니면 힌트 그대로
 * (「(적용 기능 없음)」 · 「샌드박스 배포 값」 같은 화면 아닌 자리를 엉뚱한 화면으로 옮기지 않는다). 힌트가 없으면 그 종류의 대표 화면. 제품 메뉴를 모르면 힌트 그대로 */
export function liveMenu(hint: string, types: string[] = []): string {
  if (!LIVE_MENUS.length) return hint;
  const home = (m: { primary?: string[] }) => types.some((t) => m.primary?.includes(t));
  if (!hint) return LIVE_MENUS.find(home)?.menu ?? hint;
  if (LIVE_MENUS.some((m) => m.menu === hint) || !squash(hint)) return hint;
  const head = hint.includes('>') ? squash(hint.split('>')[0]) : '';
  const alts = hint.split(' · ').map((a) => squash(pageOf(a))).filter((a) => a.length >= 2);
  const segs = hint.split('>').map((a) => squash(a)).filter((a) => a.length >= 3);
  const close = (p: string, a: string) => p === a || (Math.min(p.length, a.length) >= 4 && (p.startsWith(a) || a.startsWith(p)));
  const near = (p: string) => alts.some((a) => close(p, a)) || segs.some((a) => close(p, a));
  const cands = LIVE_MENUS.filter((m) => near(squash(pageOf(m.menu))));
  if (cands.length) return (cands.find(home) ?? cands.find((m) => head && squash(m.menu).startsWith(head)) ?? cands[0]).menu;
  const shows = LIVE_MENUS.filter((m) => types.some((t) => m.types?.includes(t) || m.primary?.includes(t)));
  return shows.length === 1 ? shows[0].menu : hint;
}

const DAY = 86400000;
const STATES: ChangeState[] = ['direct', 'pending', 'approved', 'rejected', 'canceled'];
const OP_KINDS = ['set', 'addLink', 'removeLink', 'addObject', 'removeObject'];
const NO_CHANGE = '온톨로지 변경 없음';

const set = (obj: string, prop: string, value: Val): Op => ({ op: 'set', obj, prop, value });
const add = (type: string, from: string, to: string, order?: number): Op => ({ op: 'addLink', link: order === undefined ? { type, from, to } : { type, from, to, order } });
const del = (type: string, from: string, to = ''): Op => ({ op: 'removeLink', link: { type, from, to } });
const make = (id: string, type: string, title: string, props: Record<string, Val>): Op => ({ op: 'addObject', obj: { id, type, title, props } });
const drop = (id: string): Op => ({ op: 'removeObject', id });

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []);
const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const isCount = (n: number) => Number.isInteger(n) && n >= 0;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const optionsOf = (type: string, key: string): Record<string, string> => OT[type]?.props.find((p) => p.key === key)?.options ?? {};
/** 자원 종류 → 제품 화면(Agent 자원 관리)의 「비활성 자원 정리」 경로 마디 */
const ORPHAN_PATH: Record<string, string> = { 'rk-session': 'agents', 'rk-sandbox': 'sandboxes', 'rk-workspace': 'workspaces' };

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** 받침에 따라 조사를 고른다(한글이 아니면 둘 다 적는다). */
const josa = (word: string, a: string, b: string) => {
  const c = word.charCodeAt(word.length - 1);
  if (!(c >= 0xac00 && c <= 0xd7a3)) return `${a}(${b})`;
  return (c - 0xac00) % 28 ? a : b;
};

const ERR = {
  empty: (label: string) => `${label}${josa(label, '이', '가')} 입력되지 않아 적용하지 못했습니다. 값을 입력해 주세요.`,
  number: (label: string, int = true) => `${label} 값이 올바르지 않아 적용하지 못했습니다. 0 이상의 ${int ? '정수' : '숫자'}를 입력해 주세요.`,
  same: '변경된 값이 없어 적용하지 못했습니다. 값을 변경해 주세요.',
  target: '대상 항목이 없어 적용하지 못했습니다. 대상을 다시 선택해 주세요.',
  state: '대상의 상태가 조건에 맞지 않아 적용하지 못했습니다. 대상의 상태를 확인해 주세요.',
  quotaMB: '한도 값이 올바르지 않아 변경하지 못했습니다. 0 이상의 정수를 입력해 주세요.',
  quotaOrder: '기본 한도가 사용자 최대보다 커서 변경하지 못했습니다. 사용자 최대 이하의 값을 입력해 주세요.',
  frozen: '고정본의 자원이어서 용량을 변경하지 못했습니다. 원본 에이전트에서 변경해 주세요.',
  tokenLimit: '한도가 1 미만이어서 정책을 저장하지 못했습니다. 1 이상의 정수를 입력해 주세요.',
  tokenTarget: '대상이 선택되지 않아 정책을 저장하지 못했습니다. 대상을 선택해 주세요.',
  noLine: '결재선이 지정되지 않아 요청하지 못했습니다. 기본 결재선을 지정해 주세요.',
  fixedBundle: '코드에서 고정한 묶음이어서 잠금을 해제하지 못했습니다. 다른 묶음을 선택해 주세요.',
};

// ── 결재 판정 ──

/** 대상의 소유자: 소유 Link 의 사용자, 없으면 그 Object 를 가진 에이전트의 소유자. 없으면 null(운영 관리자). */
export function ownerOf(w: World, id: string): string | null {
  const direct = w.in(id, 'owns').find((p) => p.type === 'Person');
  if (direct) return direct.id;
  const agent = [...w.in(id, 'hasResource'), ...w.in(id, 'storesIn'), ...w.out(id, 'builtBy')].find((a) => a.type === 'Agent');
  return agent ? w.in(agent.id, 'owns').find((p) => p.type === 'Person')?.id ?? null : null;
}

export function gateOf(w: World, action: string | undefined, actor: string | null): Gate {
  if (!action) return { kind: 'none' };
  const a = w.action(action);
  if (!a || a.props.exists === false) return { kind: 'missing', action };
  if (a.props.required !== true) return { kind: 'off', action };
  if (w.setting('APPROVAL_SUPERUSER_EXEMPT')?.props.value === 'true' && !!actor && w.get(actor)?.props.isSuperuser === true) return { kind: 'exempt', action };
  const line = w.out(a.id, 'routesTo')[0]?.id ?? null;
  // 제품은 결재선이 없으면 요청을 받지 않는다(428). 결재자가 소유자인 행위는 결재선이 필요 없다
  return line || a.props.approverRule === 'owner' ? { kind: 'required', action, line } : { kind: 'required', action, line, blocked: true };
}

// ── 운영 설정 값(키별 입력 · 단위 · 제품 대응 · 결재) ──

const isResourceMB = (key: string) => /^AGENT_RESOURCE_.+_MB$/.test(key);
const RES_KEYS = { wsDefault: 'AGENT_RESOURCE_WORKSPACE_DEFAULT_MB', wsMax: 'AGENT_RESOURCE_WORKSPACE_MAX_MB', sbxDefault: 'AGENT_RESOURCE_SANDBOX_DEFAULT_MB', sbxMax: 'AGENT_RESOURCE_SANDBOX_MAX_MB' } as const;
/** 배포 설정의 기본 한도(MB). */
/** 설치가 알려 준 배포 기본 한도(한도 설정의 deployValue). 하나라도 모르면 null: 「배포 설정 값 복원」을 내지 않는다 */
const resDeploy = (w: World): Record<keyof typeof RES_KEYS, number> | null => {
  const out = Object.fromEntries(Object.entries(RES_KEYS).map(([k, key]) => [k, Number(w.setting(key)?.props.deployValue ?? NaN)]));
  return Object.values(out).every((n) => Number.isFinite(n)) ? (out as Record<keyof typeof RES_KEYS, number>) : null;
};

const pairs = (keys: string[], values: string[]) => Object.fromEntries(keys.map((k) => [k, values]));

/** 설정 키 → 값 목록(열린 값 → 닫힌 값 순서) 또는 숫자 · 글. 표에 없는 키는 글이다. */
export const SETTING_VALUES: Record<string, string[] | 'number' | 'text'> = {
  APPROVAL_POLICY_MISSING: ['pass', 'block'],
  DEPLOY_PUBLICATION_FALLBACK: ['live_original', 'block'],
  RESTRICTED_TURN_ON_ERROR: ['continue', 'stop'],
  SUBAGENT_DEPLOY_MODE: ['owner_full', 'guest_rules'],
  RSI_TOOL_SECURITY: ['none', 'required'],
  GENY_MEMORY_SCOPE: ['agent', 'agent_user'],
  SUPERUSER_RESOURCE_BYPASS: ['on', 'off'],
  TOOL_PERMISSION_ADMIN_SCOPE: ['global', 'scoped'],
  SHARED_RUN_VERSION: ['live_original', 'publication'],
  TOOL_STORE_RECALL: ['none', 'recall'],
  LLM_QUOTA_ON_ERROR: ['allow', 'block'],
  RSI_TURN_RECORDING: ['all_turns', 'owner_turns'],
  TOOL_PERMISSION_UNCLASSIFIED: ['unjudged', 'narrowest'],
  TOOL_NEW_ACTION_DEFAULT: ['all', 'read_only', 'hold'],
  TOOL_PERMISSION_CEILING: ['', 'ssh'],
  XGEN_OUTBOUND_ALLOW_WILDCARDS: ['true', 'false'],
  SANDBOX_SHELL_CONFINE: ['unknown', 'off', 'auto', 'require'],
  SANDBOX_EGRESS_POLICY: ['', 'deny_internal', 'allowlist'],
  XGEN_VM_EGRESS_MODE: ['open', '', 'allowlist', 'block'],
  XGEN_SANDBOX_BACKEND: ['', 'sandbox', 'vm'],
  XGEN_VM_FALLBACK: ['', 'on', 'off'],
  XGEN_VM_NETWORK: ['nat', '', 'proxy', 'none'],
  XGEN_VM_APP_SERVING: ['', 'workspace', 'release', 'dedicated'],
  SHARE_PERMISSION_MODE: ['READ_WRITE_ALLOWED', 'READ_ONLY'],
  SHARE_ON_UNDEPLOY: ['RETAIN', 'SUSPEND', 'REVOKE'],
  REFRESH_ROTATION_MODE: ['off', 'browser', 'enforce'],
  ...pairs(['AGENT_FREEZE_ENABLED', 'XGEN_APPS_ENABLED', 'XGEN_APP_LLM_ENABLED'], ['true', 'false']),
  RUNNER_UNSAFE_START: ['allow', 'refuse_start'],
  SANDBOX_WORKER_SECRET_REF: ['env_value', 'secret_ref'],
  RESOURCE_LIMIT_ON_ERROR: ['deploy_default', 'block'],
  SANDBOX_SNAPSHOT_ON_OVERSIZE: ['skip', 'alert_hold'],
  SANDBOX_PACKAGE_ALLOWLIST: ['none', 'allowlist'],
  XGEN_SHARED_DEFINITION_WRITE_ONLY: ['false', 'true'],
  SHARE_PUBLIC_AUDIENCE: ['allowed', 'blocked'],
  AGENT_USAGE_SCOPE: ['none', 'department_personal'],
  CONVERSATION_MODEL_SWITCH: ['allowed', 'catalog_locked'],
  LLM_CREDENTIAL_ON_ERROR: ['shared_key', 'block'],
  ...pairs(['TOKEN_QUOTA_INSTALL_TOTAL', 'TOKEN_QUOTA_PER_AGENT', 'TOKEN_QUOTA_AUDIT_VIEW', 'RESOURCE_LIMIT_ADMIN', 'RESOURCE_ADMIN_AUDIT', 'RESOURCE_ADMIN_VIEW'], ['none', 'on']),
  AGENT_OUTPUT_UPLOAD_APPROVAL: ['bypass', 'follow_filestore'],
  SANDBOX_ROLE: ['legacy', 'control'],
  SANDBOX_INTERNAL_TOKEN: ['unknown', 'empty', 'set'],
  PIP_INDEX_URL: ['unknown', 'public', 'mirror'],
  SHARE_POLICY: ['INDEPENDENT', 'DEPLOY_GATED'],
  ...pairs(['APPROVAL_SUPERUSER_EXEMPT', 'SUPERUSER_IMPERSONATION_ENABLED'], ['true', 'false']),
  ...pairs(['AGENT_PERMISSION_MANAGEMENT', 'XGEN_STORAGE_ENCRYPTION_ENABLED', 'LLM_CREDENTIAL_BINDING_ENABLED'], ['false', 'true']),
  TOOL_PERMISSION: ['off', 'on'],
  TOOL_PERMISSION_DEFAULT_MODE: ['observe', 'enforce'],
  GUARDER_PROVIDER: ['none', 'qwen3guard'],
  AI_CHAT_QUOTA_SCOPE: ['off', 'guest', 'all'],
  ...Object.fromEntries(['EXECUTION_MAX_TOKENS', 'EXECUTION_MAX_COST', 'CLAUDE_CODE_MAX_BUDGET_USD', 'GENY_TURN_IDLE_TIMEOUT_S', 'GENY_TURN_MAX_WALL_S', 'XGEN_APP_LLM_RPM', 'XGEN_CLOUD_GC_VERSION_DAYS',
    ...Object.values(RES_KEYS), 'INACTIVITY_TIMEOUT_MIN', 'GENY_AGENT_BUILDER_DAILY_LIMIT', 'KNOWLEDGE_TTL_MAX_DAYS', 'FILESTORE_TTL_MAX_DAYS',
    'LLM_CLI_RUNS_RETENTION_DAYS', 'MCP_CALL_LOG_RETENTION_DAYS', 'CLAUDE_CODE_MAX_CONCURRENT_PER_POD', 'XGEN_VM_ALWAYS_ON_MAX_PER_USER', 'SANDBOX_APP_IDLE_TTL_S', 'SANDBOX_WORK_CACHE_MAX_GB'].map((k) => [k, 'number' as const])),
  ...Object.fromEntries(['SMTP_ALLOWED_DOMAINS', 'LLM_DISABLED_PROVIDERS', 'GENY_TOOLS_ENABLED'].map((k) => [k, 'text' as const])),
};

export const SETTING_UNIT: Record<string, string> = {
  EXECUTION_MAX_TOKENS: '토큰', EXECUTION_MAX_COST: 'USD', CLAUDE_CODE_MAX_BUDGET_USD: 'USD', GENY_TURN_IDLE_TIMEOUT_S: '초', GENY_TURN_MAX_WALL_S: '초',
  XGEN_APP_LLM_RPM: '회/분', XGEN_CLOUD_GC_VERSION_DAYS: '일', ...Object.fromEntries(Object.values(RES_KEYS).map((k) => [k, 'MB'])),
  INACTIVITY_TIMEOUT_MIN: '분', GENY_AGENT_BUILDER_DAILY_LIMIT: '개', KNOWLEDGE_TTL_MAX_DAYS: '일', FILESTORE_TTL_MAX_DAYS: '일',
  LLM_CLI_RUNS_RETENTION_DAYS: '일', MCP_CALL_LOG_RETENTION_DAYS: '일', CLAUDE_CODE_MAX_CONCURRENT_PER_POD: '건', XGEN_VM_ALWAYS_ON_MAX_PER_USER: '대', SANDBOX_APP_IDLE_TTL_S: '초', SANDBOX_WORK_CACHE_MAX_GB: 'GB',
};

const SETTING_HINT: Record<string, string> = {
  EXECUTION_MAX_TOKENS: '0 은 무제한입니다.', EXECUTION_MAX_COST: '0 은 무제한입니다.', CLAUDE_CODE_MAX_BUDGET_USD: '0 은 상한 없음입니다.', INACTIVITY_TIMEOUT_MIN: '0 은 꺼짐입니다.',
};

const SETTING_API: Record<string, string> = {
  TOOL_PERMISSION: 'PUT /api/node/tool-permission/settings',
  TOOL_PERMISSION_DEFAULT_MODE: 'PUT /api/node/tool-permission/settings',
  APPROVAL_SUPERUSER_EXEMPT: 'PUT /api/admin/approval/settings/superuser-exempt',
  KNOWLEDGE_TTL_MAX_DAYS: 'PUT /api/retrieval/admin/knowledge/ttl-policy',
  FILESTORE_TTL_MAX_DAYS: 'PUT /api/filestore/admin/ttl-policy',
};
// 이름 있는 조작이 맡는 설정: 그 설정의 상세에는 값 변경 버튼을 내지 않는다
const NAMED_SETTINGS = new Set<string>(['TOOL_PERMISSION', 'TOOL_PERMISSION_DEFAULT_MODE', 'APPROVAL_SUPERUSER_EXEMPT', ...Object.values(RES_KEYS)]);
const TOOL_SETTINGS = ['TOOL_PERMISSION', 'TOOL_PERMISSION_DEFAULT_MODE', 'TOOL_PERMISSION_CEILING', 'TOOL_PERMISSION_UNCLASSIFIED', 'TOOL_NEW_ACTION_DEFAULT', 'TOOL_PERMISSION_ADMIN_SCOPE'];
const MODEL_SETTINGS = ['LLM_DISABLED_PROVIDERS', 'LLM_CREDENTIAL_BINDING_ENABLED', 'CONVERSATION_MODEL_SWITCH'];
// 러너의 속성으로도 읽히는 설정: 설정 값을 바꾸면 러너 속성도 함께 바꾼다
const RUNNER_PROP: Record<string, string> = { SANDBOX_ROLE: 'mode', SANDBOX_SHELL_CONFINE: 'confine' };

/** 운영 설정의 대응 제품 메뉴 · API · 구분. */
export function settingRef(o: Obj): { menu: string; api: string; via: Via } {
  const key = str(o.props.key);
  const menu = str(o.props.menu);
  if (o.props.exists === false) return { menu, api: '설정 없음', via: 'none' };
  if (menu === MENU.SB || menu.startsWith('(배포 설정')) return { menu, api: `환경 변수 ${key}`, via: 'deploy' };
  return { menu, api: SETTING_API[key] ?? (isResourceMB(key) ? 'PUT /api/agentflow/geny-resources/policy' : `PUT /api/config/persistent/${key}`), via: 'admin' };
}

/** 설정 값 변경에 걸리는 결재 대상 행위. 열린 쪽(값 목록의 앞쪽)으로 가는 경우에만 걸린다: 도구 권한 설정은 도구 권한 완화, 그 밖은 운영 설정 · 배포 값 변경. */
export function settingAction(key: string, from: unknown, to: unknown): string | undefined {
  if (isResourceMB(key)) return 'resource.policy';
  if (MODEL_SETTINGS.includes(key)) return 'model.change';
  const values = SETTING_VALUES[key];
  // 값 목록이 없는 설정(숫자 · 글)은 푸는 방향을 가릴 수 없어 변경 전체에 건다. 도구 권한 설정은 값 목록이 있는 것만 본다
  if (!Array.isArray(values)) return TOOL_SETTINGS.includes(key) ? undefined : 'config.change';
  const a = values.indexOf(str(from));
  const b = values.indexOf(str(to));
  const loosen = a >= 0 && b >= 0 && b < a;
  return !loosen ? undefined : TOOL_SETTINGS.includes(key) ? 'toolperm.policy' : 'config.change';
}

// ── 속성 입력의 제품 대응 ──

const TYPE_MENU: Record<string, string> = {
  Person: MENU.UR, Role: MENU.UR, Department: MENU.UR, ToolBundle: MENU.TP, ToolException: MENU.TP, ToolDecision: MENU.TP,
  ApprovalAction: MENU.AP, ApprovalLine: MENU.LN, ApprovalForm: MENU.FM, EvaluationForm: MENU.FM, ApprovalRequest: MENU.LOG,
  Agent: MENU.AG, AgentApp: MENU.AG, AgentTool: MENU.AG, Schedule: MENU.AG, Exposure: MENU.AG, ReleaseRecord: MENU.AG, AgentMemory: MENU.AG,
  Sandbox: MENU.RES, AgentSandbox: MENU.RES, Workspace: MENU.RES, Snapshot: MENU.RES, ResourceKind: MENU.RES, ResourceChange: MENU.RES,
  TokenQuotaPolicy: MENU.TQ, TokenDepth: MENU.TQ, QuotaUsage: MENU.TQ, ControlPolicy: MENU.CP, PolicyEvent: MENU.CP, Setting: MENU.ENV,
  LlmModel: MENU.LLM, AuthKey: MENU.LLM, DbConnection: MENU.DB, McpServer: MENU.MCP, Collection: MENU.KB, FileStore: MENU.KB,
  InfraNode: MENU.INF, Gpu: MENU.INF, Workload: MENU.INF, NetPolicy: MENU.INF, NetEntry: MENU.INF, Volume: MENU.INF, DeployApp: MENU.INF, ModelServing: MENU.LLM,
};
type Ref = { menu: string; api: string; via: Via; action?: string };
const AP_API = 'PUT /api/admin/approval/policies/{action_type}';
const LINE_API = 'PUT /api/admin/approval/lines/{line_id}';
const FORM_API = 'PUT /api/admin/approval/forms/{form_id}';
const ROLE_TOOL_API = 'PUT /api/node/tool-permission/roles/{role_name}';
const MODEL_API = 'PATCH /api/admin/llm-catalog/{id}';
const DB_API = 'PATCH /api/admin/database-connection/{connection_id}';
const RES_LIMIT: Ref = { menu: MENU.RES, api: 'PUT /api/agentflow/{workflow_id}/resources/limits', via: 'admin', action: 'agent.resources' };
const TQ_EDIT: Ref = { menu: MENU.TQ, api: 'PATCH /api/admin/user-token/policy/{id}', via: 'admin', action: 'quota.policy' };
const PROP_REF: Record<string, Ref> = {
  ...Object.fromEntries(['AgentSandbox.quotaMB', 'AgentSandbox.custom', 'Workspace.quotaMB', 'Workspace.custom'].map((k) => [k, RES_LIMIT])),
  ...Object.fromEntries(['period', 'scope', 'deployScope', 'tokenLimit', 'onExceed', 'active'].map((k) => [`TokenQuotaPolicy.${k}`, TQ_EDIT])),
  'Role.toolMode': { menu: MENU.TP, api: ROLE_TOOL_API, via: 'admin', action: 'toolperm.policy' },
  'ApprovalAction.required': { menu: MENU.AP, api: AP_API, via: 'admin' },
  'ApprovalAction.lineLocked': { menu: MENU.AP, api: AP_API, via: 'admin' },
  'ApprovalLine.order': { menu: MENU.LN, api: LINE_API, via: 'admin' },
  'ApprovalForm.steps': { menu: MENU.FM, api: FORM_API, via: 'admin' },
  'ApprovalForm.hasEvaluation': { menu: MENU.FM, api: FORM_API, via: 'admin' },
  'DbConnection.access': { menu: MENU.DB, api: DB_API, via: 'admin' },
  'DbConnection.rowCap': { menu: MENU.DB, api: DB_API, via: 'admin' },
  'FileStore.retentionDays': { menu: MENU.KB, api: 'PUT /api/filestore/admin/ttl-policy', via: 'admin' },
  'McpServer.catalog': { menu: MENU.MCP, api: 'PATCH /api/dashboard/mcp/catalog/items/{catalog_id}', via: 'admin' },
  'LlmModel.roleScope': { menu: MENU.LLM, api: MODEL_API, via: 'admin', action: 'model.change' },
  'LlmModel.maxContext': { menu: MENU.LLM, api: MODEL_API, via: 'admin' },
  'Sandbox.mode': { menu: MENU.SB, api: '환경 변수 SANDBOX_ROLE', via: 'deploy' },
  'Sandbox.confine': { menu: MENU.SB, api: '환경 변수 SANDBOX_SHELL_CONFINE', via: 'deploy' },
};

/** 통제 정책 종류별 화면 · API. */
function policyRef(o?: Obj | null): { menu: string; api: string } {
  const type = o?.props.policyType;
  if (type === 'pii') return { menu: MENU.CP, api: 'POST /api/config/piis/update' };
  if (type === 'forbidden') return { menu: MENU.CP, api: 'POST /api/config/forbidden-words/update' };
  if (type === 'guarder') return { menu: MENU.GD, api: 'PUT /api/config/persistent/{GUARDER_*}' };
  return { menu: MENU.CP, api: '대응 API 없음' };
}

/** 속성 하나의 대응 제품 메뉴 · API · 구분 · 결재 대상 행위. 표에 없는 속성은 코드 사실 값의 보정(제품에 없음)이다. */
export function propRef(type: string, prop: string, o?: Obj): Ref {
  if (type === 'Setting' && prop === 'value' && o) { const r = settingRef(o); return { ...r, menu: liveMenu(r.menu, [type]) }; }
  if (type === 'ControlPolicy' && (prop === 'enabled' || prop === 'failOpen')) return { ...policyRef(o), via: 'admin' };
  // 환경 변수에 저장되는 키는 배포 값에서 바꾼다
  if (type === 'AuthKey' && prop === 'emptyOpen' && o?.props.storage === 'env') return { menu: MENU.SB, api: '배포 환경 변수', via: 'deploy' };
  if (type === 'Exposure') return { menu: liveMenu(MENU.AG, [type]), api: '대응 설정 없음', via: 'none' };
  const ref = PROP_REF[`${type}.${prop}`] ?? { menu: TYPE_MENU[type] ?? '', api: '대응 API 없음', via: 'none' };
  return { ...ref, menu: liveMenu(ref.menu, [type]) };
}

/** 속성 값 변경에 걸리는 결재 대상 행위(값에 따라 달라지는 것 포함). */
function propAction(o: Obj, prop: string, value: Val): string | undefined {
  if (o.type === 'Setting' && prop === 'value') return settingAction(str(o.props.key), o.props.value, value);
  if (o.type === 'Role' && prop === 'toolMode') return o.props.toolMode === 'enforce' && value !== 'enforce' ? 'toolperm.policy' : undefined;
  if (o.type === 'ToolBundle' && prop === 'locked') return o.props.locked === true && value !== true ? 'toolperm.policy' : undefined;
  if (o.type === 'ToolException' && prop === 'status') return value === 'active' && o.props.status !== 'active' ? 'toolperm.exception' : undefined;
  return propRef(o.type, prop, o).action;
}

// ── 결재 문서 ──

/** 결재선의 결재 순서(순서 값 오름차순). */
function stepsOf(w: World, lineId: string): { order: number; who: Obj }[] {
  return w.outLinks(lineId, 'approver')
    .map((l, i) => ({ order: l.order ?? i + 1, who: w.get(l.to) }))
    .filter((s): s is { order: number; who: Obj } => !!s.who)
    .sort((a, b) => a.order - b.order);
}

/** 「k/n」 단계 글에서 지금 단계와 전체 단계 수(읽지 못하면 1). */
function stepOf(step: unknown, fallbackTotal = 1): { current: number; total: number } {
  const [a, b] = str(step).split('/');
  const current = parseInt(a, 10) || 1;
  return { current, total: parseInt(b ?? '', 10) || Math.max(current, fallbackTotal) };
}

function makeDoc(w: World, seq: number, gate: Extract<Gate, { kind: 'required' }>, target: { id: string; type: string; title: string } | null, anchor: string | undefined, actor: string | null, summary: string): { obj: Obj; links: Link[] } {
  const id = `req-local-${seq}`;
  const action = w.action(gate.action);
  const n = gate.line ? Math.max(1, stepsOf(w, gate.line).length) : 1;
  const obj: Obj = {
    id, type: 'ApprovalRequest', title: `${action?.title ?? gate.action} 요청${target ? ` · ${target.title}` : ''}`,
    props: { status: 'pending', step: `1/${n}`, waitDays: 0, action: gate.action, local: true, summary },
  };
  const recordable = (type?: string) => !!type && LT.recordedAs.from.includes(type);
  const links: Link[] = [];
  // 대상 Link 가 뒤에 와서, 대상이 그래프에 생기면 기준(anchor) Link 를 대신한다(결재 기록은 문서 하나에 하나)
  if (anchor && anchor !== target?.id && recordable(w.get(anchor)?.type)) links.push({ type: 'recordedAs', from: anchor, to: id });
  if (target && recordable(target.type)) links.push({ type: 'recordedAs', from: target.id, to: id });
  if (gate.line) links.push({ type: 'routesTo', from: id, to: gate.line });
  if (actor && LT.requestedBy) links.push({ type: 'requestedBy', from: id, to: actor });
  return { obj, links };
}

/** 결재 문서 하나의 결재 대상 행위 · 대상 · 결재선 · 결재 순서 · 요청자 · 지금 결재할 사용자. 동기화된 문서는 대상에서 추정한다. */
export function requestInfo(w: World, requestId: string): {
  action: Obj | undefined; target: Obj | undefined; line: Obj | undefined;
  steps: { order: number; who: Obj }[]; current: number;
  requester: Obj | undefined; approvers: Obj[];
  fallbackAdmin: boolean; local: boolean;
} {
  const doc = w.get(requestId);
  const target = w.in(requestId, 'recordedAs')[0];
  let action: Obj | undefined;
  const key = doc?.props.action;
  if (typeof key === 'string' && key) action = w.action(key);
  else if (doc && target) {
    const gates = w.out(target.id, 'gatedBy');
    action = gates.find((a) => doc.title.startsWith(`${a.title} 요청`))
      ?? (gates.length === 1 ? gates[0] : undefined)
      ?? (target.type === 'Agent' && target.props.stage === 'pending' ? w.action('agent.deploy') : undefined);
  }
  const line = w.out(requestId, 'routesTo')[0] ?? (action ? w.out(action.id, 'routesTo')[0] : undefined);
  const steps = line ? stepsOf(w, line.id) : [];
  const pending = doc?.props.status === 'pending';
  const current = pending ? stepOf(doc?.props.step).current : 0;
  const ownerId = target ? ownerOf(w, target.id) : null;
  const requester = w.out(requestId, 'requestedBy')[0] ?? (ownerId ? w.get(ownerId) : undefined);
  let approvers: Obj[] = [];
  if (pending) {
    if (action?.props.approverRule === 'owner') approvers = ownerId && ownerId !== requester?.id ? [w.get(ownerId)].filter((p): p is Obj => !!p) : [];
    else approvers = steps.filter((s) => s.order === current).flatMap((s) => (s.who.type === 'Role' ? w.in(s.who.id, 'hasRole') : [s.who]));
  }
  return { action, target, line, steps, current, requester, approvers, fallbackAdmin: pending && approvers.length === 0, local: doc?.props.local === true };
}

/** 이 사용자가 요청한 결재 문서와, 지금 결재할 차례인 결재 문서. */
export function requestsOf(w: World, personId: string): { asked: Obj[]; toDecide: Obj[] } {
  const asked: Obj[] = [];
  const toDecide: Obj[] = [];
  w.ofType('ApprovalRequest').forEach((r) => {
    const info = requestInfo(w, r.id);
    if (info.requester?.id === personId) asked.push(r);
    if (info.approvers.some((p) => p.id === personId)) toDecide.push(r);
  });
  return { asked, toDecide };
}

const agentStage = (t: Obj, d: Decision): Op[] => (t.type === 'Agent' && t.props.stage === 'pending' ? [set(t.id, 'stage', d === 'approve' ? 'deployed' : d === 'reject' ? 'rejected' : 'idle')] : []);
const appStage = (t: Obj, d: Decision): Op[] => (t.type === 'AgentApp' && t.props.apiStage === 'pending' ? [set(t.id, 'apiStage', d === 'approve' ? 'open' : 'none')] : []);

/** 동기화된 결재 문서의 승인 · 반려 · 회수가 대상에 반영되는 것(행위 key → 대상 변경). 표에 없는 행위는 문서 상태만 바뀐다. */
export const REQUEST_EFFECTS: Record<string, (target: Obj, d: Decision) => Op[]> = {
  'agent.deploy': agentStage,
  'agent.redeploy': agentStage,
  'agent.share': (t, d) => (t.type === 'Agent' && d === 'approve' ? [set(t.id, 'shared', true)] : []),
  'app.api_deploy': appStage,
  'app.api_redeploy': appStage,
};

const DECIDED: Record<Decision, ChangeState> = { approve: 'approved', reject: 'rejected', cancel: 'canceled' };
const DECIDE_LABEL: Record<Decision, string> = { approve: '승인', reject: '반려', cancel: '회수' };

/** 결재 문서를 승인 · 반려 · 회수한다. 로컬 문서는 그 묶음의 상태를 바꾸고, 동기화된 문서는 바로 적용 묶음을 하나 더한다. */
export function decide(w: World, changes: ChangeSet[], requestId: string, d: Decision, seq: number, note?: string, now: string = new Date().toISOString()): ChangeSet[] {
  const i = changes.findIndex((c) => c.doc?.obj.id === requestId);
  if (i >= 0) {
    const c = changes[i];
    if (c.state !== 'pending') return changes;
    const next: ChangeSet = { ...c, state: DECIDED[d], decidedAt: now };
    if (d === 'reject' && note) next.note = note;
    // 적용은 목록 순서대로이므로, 승인한 묶음은 끝으로 옮겨 나중에 승인한 값이 남게 한다
    return d === 'approve' ? [...changes.filter((_x, k) => k !== i), next] : changes.map((x, k) => (k === i ? next : x));
  }
  const doc = w.get(requestId);
  if (!doc || doc.type !== 'ApprovalRequest' || doc.props.status !== 'pending') return changes;
  const info = requestInfo(w, requestId);
  const ops: Op[] = [set(requestId, 'status', DECIDED[d])];
  if (d === 'approve') { const { total } = stepOf(doc.props.step, info.steps.length); ops.push(set(requestId, 'step', `${total}/${total}`)); }
  if (d === 'reject' && note) ops.push(set(requestId, 'note', note));
  const effect = info.action && info.target ? REQUEST_EFFECTS[str(info.action.props.key)]?.(info.target, d) ?? [] : [];
  const effectText = effect.map((p) => (p.op === 'set' && info.target ? `${info.target.title} ${propLabel(info.target.type, p.prop)} ${fmtValue(info.target.type, p.prop, info.target.props[p.prop])} → ${fmtValue(info.target.type, p.prop, p.value)}` : '')).filter(Boolean).join(' · ');
  const change: ChangeSet = {
    id: `chg-${seq}`, at: now, opId: `request.${d}`, target: requestId, label: DECIDE_LABEL[d],
    summary: `${fmtValue('ApprovalRequest', 'status', 'pending')} → ${fmtValue('ApprovalRequest', 'status', DECIDED[d])} · ${effectText || '대상 반영 없음'}`,
    ops: [...ops, ...effect], menu: '결재함(받은 결재)', api: d === 'cancel' ? 'POST /api/approval/requests/{request_id}/cancel' : 'POST /api/approval/requests/{request_id}/decide',
    via: 'admin', state: 'direct',
  };
  if (d === 'reject' && note) change.note = note;
  return [...changes, change];
}

// ── 조작 실행 ──

const text = <T,>(x: T | ((c: OpCtx) => T), c: OpCtx): T => (typeof x === 'function' ? (x as (c: OpCtx) => T)(c) : x);

export function fieldsOf(def: OpDef, ctx: OpCtx): Field[] {
  return typeof def.fields === 'function' ? def.fields(ctx) : def.fields ?? [];
}

/** 입력 칸의 초기값(미리 채울 값이 있으면 그 값이 먼저). */
export function initialValues(def: OpDef, ctx: OpCtx, preset: Values = {}): Values {
  const v: Values = {};
  fieldsOf(def, ctx).forEach((f) => {
    v[f.key] = f.key in preset ? preset[f.key] : f.initial ? f.initial(ctx) : f.kind === 'multi' || f.kind === 'picks' ? [] : f.kind === 'bool' ? false : null;
  });
  // 입력 칸에 없는 미리 채울 값도 그대로 넘긴다(같은 뜻의 다른 이름을 받는 조작이 있다)
  Object.keys(preset).forEach((k) => { if (!(k in v)) v[k] = preset[k]; });
  return v;
}

export const optionsFor = (f: Field, ctx: OpCtx): Record<string, string> => (typeof f.options === 'function' ? f.options(ctx) : f.options ?? {});

/** 조작에 걸리는 결재 대상 행위 key(입력 값에 따라 달라질 수 있다). */
export function actionOf(def: OpDef, v: Values, ctx: OpCtx): string | undefined {
  return typeof def.action === 'function' ? def.action(v, ctx) : def.action;
}

/** 입력 칸 공통 검증: 필수 입력, 숫자 형, 고른 대상의 존재와 고를 수 없는 사유. */
function checkFields(fields: Field[], v: Values, ctx: OpCtx): string | null {
  for (const f of fields) {
    if (f.showIf && !f.showIf(v)) continue;
    const x = v[f.key];
    const many = f.kind === 'multi' || f.kind === 'picks';
    const blankOk = f.kind === 'select' && '' in optionsFor(f, ctx);
    const empty = many ? list(x).length === 0 : f.kind === 'bool' ? false : x === null || x === undefined || (str(x) === '' && !blankOk);
    if (empty) { if (f.required) return ERR.empty(f.label); continue; }
    if (f.kind === 'number') {
      const n = num(x);
      const int = f.unit !== 'USD';
      if (!(Number.isFinite(n) && n >= 0) || (int && !Number.isInteger(n))) return ERR.number(f.label, int);
    }
    if (f.kind === 'select' && !(str(x) in optionsFor(f, ctx))) return ERR.empty(f.label);
    if (f.kind === 'pick' || f.kind === 'picks') {
      for (const id of list(x)) {
        const o = ctx.w.get(id);
        if (!o || (f.pickTypes && !f.pickTypes.includes(o.type))) return ERR.empty(f.label);
        const why = f.pickDisabled?.(o, ctx);
        if (why) return `${why}${josa(why, '이어서', '여서')} 적용하지 못했습니다. 다른 ${f.label}${josa(f.label, '을', '를')} 선택해 주세요.`;
      }
    }
  }
  return null;
}

/** 이 변경이 그래프를 실제로 바꾸는가(같은 값 · 이미 있는 Link 만이면 아니다). */
function effective(w: World, ops: Op[]): boolean {
  if (!ops.length) return false;
  if (ops.some((p) => (p.op === 'addObject' && !w.has(p.obj.id)) || (p.op === 'removeObject' && w.has(p.id)))) return true;
  const r = applyOps(w.objects, w.links, ops);
  if (r.links.length !== w.links.length) return true;
  const after = new Map(r.objects.map((o) => [o.id, o]));
  if (ops.some((p) => p.op === 'set' && !same(w.get(p.obj)?.props, after.get(p.obj)?.props))) return true;
  const key = (l: Link) => `${l.type}|${l.from}|${l.to}|${l.order ?? ''}`;
  const before = new Set(w.links.map(key));
  return r.links.some((l) => !before.has(key(l)));
}

/** 조작 하나를 변경 묶음으로 만든다. 검증에 걸리면 아무것도 만들지 않는다. seq 는 이 묶음이 쓸 번호다. */
export function runOp(w: World, def: OpDef, values: Values, ctx: { target: string | null; actor?: string | null }, seq: number, now: string = new Date().toISOString()): RunResult {
  const target = ctx.target ? w.get(ctx.target) ?? null : null;
  if (ctx.target && !target) return { ok: false, error: ERR.target };
  const fresh = def.types.includes('*');
  if (!fresh && (!target || !def.types.includes(target.type))) return { ok: false, error: ERR.target };
  const actor = ctx.actor === undefined ? (target ? ownerOf(w, target.id) : null) : ctx.actor;
  const oc: OpCtx = { w, target: fresh ? null : target, actor };
  if ((def.when && !def.when(oc)) || def.disabled?.(oc)) return { ok: false, error: ERR.state };
  const error = def.validate?.(values, oc) ?? checkFields(fieldsOf(def, oc), values, oc);
  if (error) return { ok: false, error };

  const used = new Map<string, number>();
  const newId = (prefix: string) => {
    const n = (used.get(prefix) ?? 0) + 1;
    used.set(prefix, n);
    return n === 1 ? `${prefix}-local-${seq}` : `${prefix}-local-${seq}-${n}`;
  };
  const built = def.build(values, oc, newId);
  if (!def.recordOnly && !effective(w, built.ops)) return { ok: false, error: ERR.same };

  const action = actionOf(def, values, oc);
  const gate = gateOf(w, action, actor);
  if (gate.kind === 'required' && gate.blocked) return { ok: false, error: ERR.noLine };
  const targetId = built.target ?? oc.target?.id ?? null;
  const change: ChangeSet = {
    id: `chg-${seq}`, at: now, opId: def.id, target: targetId, label: text(def.label, oc), summary: built.summary || NO_CHANGE, ops: built.ops,
    menu: text(def.menu, oc), api: text(def.api, oc), via: typeof def.via === 'function' ? def.via(values, oc) : def.via, state: 'direct',
  };
  if (action) change.action = action;
  if (actor) change.actor = actor;
  if (gate.kind === 'exempt') change.exempt = true;
  if (gate.kind === 'required') {
    const existing = targetId ? w.get(targetId) : undefined;
    const made = built.ops.find((p): p is Extract<Op, { op: 'addObject' }> => p.op === 'addObject' && p.obj.id === targetId)?.obj;
    const t = existing ?? made;
    change.state = 'pending';
    change.doc = makeDoc(w, seq, gate, t ? { id: t.id, type: t.type, title: t.title } : null, built.anchor, actor, change.summary);
  }
  return { ok: true, change };
}

/** 상세의 속성 입력 하나를 변경 묶음으로 만든다. 결재가 걸리는 속성이면 결재 판정을 거친다. */
export function propChange(w: World, obj: string, prop: string, value: Val, seq: number, now: string = new Date().toISOString()): RunResult {
  const o = w.get(obj);
  if (!o) return { ok: false, error: ERR.target };
  const def = OT[o.type]?.props.find((p) => p.key === prop);
  const label = def?.label ?? prop;
  if (def?.type === 'int' && !(typeof value === 'number' && Number.isFinite(value))) return { ok: false, error: `${label} 값이 올바르지 않아 변경하지 못했습니다. 숫자를 입력해 주세요.` };
  if (o.type === 'TokenQuotaPolicy' && prop === 'tokenLimit' && !(Number.isInteger(value) && Number(value) >= 1)) return { ok: false, error: ERR.tokenLimit };
  if (same(o.props[prop], value)) return { ok: false, error: ERR.same };
  if (o.type === 'ToolBundle' && prop === 'locked' && o.props.key === 'pgmcp' && o.props.locked === true && value !== true) return { ok: false, error: ERR.fixedBundle };
  // 건별 한도는 조작 버튼(용량 변경 · 기본값 복원)과 같은 변경을 만든다: 한도 · 개별 한도 여부 · 한도 변경 기록
  let ops: Op[] = [set(obj, prop, value)];
  if ((o.type === 'AgentSandbox' || o.type === 'Workspace') && (prop === 'quotaMB' || prop === 'custom')) {
    if (agentOfResource(w, o.id)?.props.variant === 'frozen') return { ok: false, error: ERR.frozen };
    const rc = () => `rc-local-${seq}`;
    if (prop === 'quotaMB') {
      if (!isCount(Number(value))) return { ok: false, error: ERR.quotaMB };
      ops = quotaOps(o, Number(value), true, rc);
    } else if (value === true) ops = quotaOps(o, typeof o.props.quotaMB === 'number' ? o.props.quotaMB : 0, true, rc).filter((x) => !(x.op === 'set' && x.prop === 'quotaMB'));
    else ops = quotaOps(o, settingNumber(w, defaultKeyOf(o)) ?? 0, false, rc);
    // 속성 입력 묶음은 첫 변경이 그 속성이어야 한다(isPropEdit)
    const first = (x: Op) => Number(x.op === 'set' && x.prop === prop);
    ops = [...ops].sort((a, b) => first(b) - first(a));
  }
  const ref = propRef(o.type, prop, o);
  const action = propAction(o, prop, value);
  const actor = ownerOf(w, obj);
  const gate = gateOf(w, action, actor);
  if (gate.kind === 'required' && gate.blocked) return { ok: false, error: ERR.noLine };
  const change: ChangeSet = {
    id: `chg-${seq}`, at: now, opId: 'prop.edit', target: obj, label: '속성 변경',
    summary: `${label} ${fmtValue(o.type, prop, o.props[prop], o)} → ${fmtValue(o.type, prop, value, o)}`,
    ops, menu: ref.menu, api: ref.api, via: ref.via, state: 'direct',
  };
  if (action) change.action = action;
  if (actor) change.actor = actor;
  if (gate.kind === 'exempt') change.exempt = true;
  if (gate.kind === 'required') {
    change.state = 'pending';
    change.doc = makeDoc(w, seq, gate, { id: o.id, type: o.type, title: o.title }, undefined, actor, change.summary);
  }
  return { ok: true, change };
}

/** 그 속성의 속성 입력 묶음인가. */
export function isPropEdit(c: ChangeSet, obj: string, prop: string): boolean {
  const p = c.ops[0];
  return c.opId === 'prop.edit' && p?.op === 'set' && p.obj === obj && p.prop === prop;
}

/**
 * 속성 입력을 묶음 목록에 넣는다. 같은 속성에 바로 적용 중인 묶음이 있으면 그 자리에서 값만 바꾸고(원래 값으로 돌아오면 지운다),
 * 결재 대기 중인 묶음이 있으면 그 결재를 회수하고 새로 올린다. seq 는 지금까지 쓴 번호이고, 새 묶음을 만든 경우에만 늘어난다.
 */
export function editProp(w: World, changes: ChangeSet[], obj: string, prop: string, value: Val, seq: number, now: string = new Date().toISOString()): { result: RunResult; changes: ChangeSet[]; seq: number } {
  const result = propChange(w, obj, prop, value, seq + 1, now);
  if (!result.ok) return { result, changes, seq };
  const o = w.get(obj) as Obj;
  const prev = [...changes].reverse().find((c) => isPropEdit(c, obj, prop) && (c.state === 'direct' || c.state === 'pending'));
  if (prev?.state === 'direct' && result.change.state === 'direct') {
    // 요약의 이전 값은 처음 입력하기 전의 값으로 둔다(옛 형식처럼 요약이 빈 묶음은 빈 채로 둔다)
    const tail = ` → ${fmtValue(o.type, prop, o.props[prop], o)}`;
    const after = ` → ${fmtValue(o.type, prop, value, o)}`;
    const head = prev.summary.endsWith(tail) ? prev.summary.slice(0, -tail.length) : '';
    if (head && after === ` → ${head.slice(propLabel(o.type, prop).length + 1)}`) return { result, changes: changes.filter((c) => c !== prev), seq };
    const kept: ChangeSet = { ...prev, at: now, ops: result.change.ops, summary: head ? `${head}${after}` : prev.summary ? result.change.summary : '' };
    return { result: { ok: true, change: kept }, changes: changes.map((c) => (c === prev ? kept : c)), seq };
  }
  const rest = prev?.state === 'pending' ? changes.map((c) => (c === prev ? { ...c, state: 'canceled' as const, decidedAt: now } : c)) : changes;
  return { result, changes: [...rest, result.change], seq: seq + 1 };
}

/** 새 결재 요청이 올라오면 같은 조작 · 같은 대상의 앞선 결재 대기를 회수한다(제품은 대상 하나에 대기 결재 하나만 둔다). */
export function supersede(changes: ChangeSet[], made: ChangeSet, now: string = new Date().toISOString()): ChangeSet[] {
  if (made.state !== 'pending' || !made.target) return changes;
  return changes.map((c) => (c.id !== made.id && c.state === 'pending' && c.opId === made.opId && c.target === made.target ? { ...c, state: 'canceled' as const, decidedAt: now } : c));
}

// ── 적용 순서 · 저장 형식 ──

export const isApplied = (c: ChangeSet) => c.state === 'direct' || c.state === 'approved';

/** 변경 묶음을 만든 순서대로 변경(Op) 목록으로 편다. 적용 중인 묶음의 변경과, 결재를 탄 묶음의 결재 문서(상태 반영)를 낸다. */
export function expand(changes: ChangeSet[], now: number = Date.now()): Op[] {
  const out: Op[] = [];
  for (const c of changes) {
    if (isApplied(c)) out.push(...c.ops);
    if (!c.doc) continue;
    const status = c.state === 'direct' ? 'approved' : c.state;
    const at = Date.parse(c.at);
    const props: Record<string, Val> = { ...c.doc.obj.props, status, waitDays: status === 'pending' && Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / DAY)) : 0 };
    if (status === 'approved') { const { total } = stepOf(props.step); props.step = `${total}/${total}`; }
    if (c.note) props.note = c.note;
    out.push({ op: 'addObject', obj: { ...c.doc.obj, props } }, ...c.doc.links.map((link): Op => ({ op: 'addLink', link })));
  }
  return out;
}

/** 옛 직접 수정을 변경 묶음으로 옮긴다(요약 · 제품 대응은 화면이 describeChange 로 채운다). */
export function fromEdits(edits: PropEdit[]): ChangeSet[] {
  return edits.map((e, i) => ({
    id: `chg-${i + 1}`, at: '', opId: 'prop.edit', target: e.obj, label: '속성 변경', summary: '',
    ops: [set(e.obj, e.prop, e.value)], menu: '', api: '', via: 'admin', state: 'direct',
  }));
}

const isEdit = (x: unknown): x is PropEdit => !!x && typeof (x as PropEdit).obj === 'string' && typeof (x as PropEdit).prop === 'string' && !Array.isArray((x as { ops?: unknown }).ops);

/** 옛 형식({ obj, prop, value })이 섞인 배열을 변경 묶음 배열로 맞춘다. 이미 묶음뿐이면 그대로 돌려준다. */
export function normalize(items: (ChangeSet | PropEdit)[] = []): ChangeSet[] {
  if (!items.some(isEdit)) return items as ChangeSet[];
  return items.map((x, i) => (isEdit(x) ? { ...fromEdits([x])[0], id: `chg-${i + 1}` } : x));
}

export function toFile(changes: ChangeSet[], seq: number): { kind: 'xgen-aegis-changes'; version: 2; exportedAt: string; seq: number; changes: ChangeSet[] } {
  return { kind: 'xgen-aegis-changes', version: 2, exportedAt: new Date().toISOString(), seq, changes };
}

const isObj = (x: unknown): x is Obj => !!x && typeof (x as Obj).id === 'string' && typeof (x as Obj).type === 'string' && typeof (x as Obj).title === 'string' && typeof (x as Obj).props === 'object' && (x as Obj).props !== null;
const isLink = (x: unknown): x is Link => !!x && typeof (x as Link).type === 'string' && typeof (x as Link).from === 'string' && typeof (x as Link).to === 'string';
function isOp(x: unknown): x is Op {
  const p = x as { op?: string; obj?: unknown; prop?: unknown; link?: unknown; id?: unknown };
  if (!p || typeof p.op !== 'string' || !OP_KINDS.includes(p.op)) return false;
  if (p.op === 'set') return typeof p.obj === 'string' && typeof p.prop === 'string';
  if (p.op === 'addObject') return isObj(p.obj);
  if (p.op === 'removeObject') return typeof p.id === 'string';
  return isLink(p.link);
}

/** 설정 파일(또는 저장된 값)을 읽는다. 받는 꼴: 변경 묶음 파일(v2), 옛 직접 수정 파일(v1), { obj, prop, value } 배열. */
export function parseFile(json: unknown): { seq: number; changes: ChangeSet[] } {
  const j = json as { seq?: unknown; changes?: unknown; edits?: unknown } | null;
  const legacy = Array.isArray(j) ? j : Array.isArray(j?.edits) ? (j!.edits as unknown[]) : null;
  if (legacy) {
    const changes = fromEdits(legacy.filter(isEdit));
    return { seq: changes.length, changes };
  }
  if (!j || !Array.isArray(j.changes)) throw new Error('설정 파일 형식이 아닙니다');
  const s = (x: unknown) => (typeof x === 'string' ? x : '');
  const changes: ChangeSet[] = [];
  (j.changes as Partial<ChangeSet>[]).forEach((c) => {
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.ops) || !c.ops.every(isOp)) return;
    const doc = c.doc && isObj(c.doc.obj) && Array.isArray(c.doc.links) && c.doc.links.every(isLink) ? c.doc : undefined;
    const state = STATES.includes(c.state as ChangeState) ? (c.state as ChangeState) : 'direct';
    // 결재를 탄 상태인데 결재 문서가 없으면 승인할 수도 되돌릴 근거도 없어 버린다
    if (state !== 'direct' && !doc) return;
    const out: ChangeSet = {
      id: c.id, at: s(c.at), opId: s(c.opId) || 'prop.edit', target: typeof c.target === 'string' ? c.target : null, label: s(c.label), summary: s(c.summary),
      ops: c.ops, menu: s(c.menu), api: s(c.api), via: c.via === 'deploy' || c.via === 'none' ? c.via : 'admin', state,
    };
    if (typeof c.action === 'string') out.action = c.action;
    if (c.exempt === true) out.exempt = true;
    if (typeof c.actor === 'string') out.actor = c.actor;
    if (doc) out.doc = doc;
    if (typeof c.decidedAt === 'string') out.decidedAt = c.decidedAt;
    if (typeof c.note === 'string') out.note = c.note;
    changes.push(out);
  });
  const maxId = changes.reduce((m, c) => Math.max(m, parseInt(c.id.replace(/^chg-/, ''), 10) || 0), 0);
  return { seq: Math.max(typeof j.seq === 'number' && Number.isFinite(j.seq) ? j.seq : 0, maxId), changes };
}

/** 대상 없음: 적용 중인데 대상이 최종 그래프에 없는 묶음(다시 동기화로 사라진 Object, 스키마에서 빠진 속성). 대상을 지우는 조작은 뺀다. */
export function staleOf(changes: ChangeSet[], w: World): ChangeSet[] {
  return changes.filter((c) => {
    if (!isApplied(c) || !c.target) return false;
    if (c.ops.some((p) => p.op === 'removeObject' && p.id === c.target)) return false;
    const o = w.get(c.target);
    if (!o) return true;
    return c.opId === 'prop.edit' && c.ops.some((p) => p.op === 'set' && !OT[o.type]?.props.some((d) => d.key === p.prop));
  });
}

/** 바뀐 값 강조: 적용 중인 묶음이 바꾼 속성('<obj>|<prop>')과 로컬에서 만든 Object(결재 문서 포함). */
export function touched(changes: ChangeSet[]): { props: Set<string>; objects: Set<string> } {
  const props = new Set<string>();
  const objects = new Set<string>();
  changes.forEach((c) => {
    if (c.doc) objects.add(c.doc.obj.id);
    if (!isApplied(c)) return;
    c.ops.forEach((p) => {
      if (p.op === 'set') props.add(`${p.obj}|${p.prop}`);
      else if (p.op === 'addObject') objects.add(p.obj.id);
    });
  });
  return { props, objects };
}

/** 변경 한 줄의 표시 값. 옛 직접 수정처럼 요약 · 제품 대응이 빈 묶음은 지금 그래프에서 채운다. */
export function describeChange(c: ChangeSet, w: World): { label: string; summary: string; menu: string; api: string; via: Via; targetTitle: string } {
  const t = c.target ? w.get(c.target) : undefined;
  const made = c.ops.find((p): p is Extract<Op, { op: 'addObject' }> => p.op === 'addObject' && p.obj.id === c.target)?.obj;
  let { summary, menu, api, via } = c;
  const first = c.ops[0];
  if (c.opId === 'prop.edit' && first?.op === 'set' && t && (!summary || !menu)) {
    if (!summary) summary = `${propLabel(t.type, first.prop)} ${fmtValue(t.type, first.prop, first.value, t)}`;
    if (!menu) ({ menu, api, via } = propRef(t.type, first.prop, t));
  }
  // 삭제한 대상은 그래프에 없어 이름을 못 찾는다. 요약에 이름이 있으니 아이디를 내지 않는다
  const removed = !t && !made && c.ops.some((x) => x.op === 'removeObject' && x.id === c.target);
  return { label: c.label || '속성 변경', summary: summary || NO_CHANGE, menu, api, via, targetTitle: t?.title ?? made?.title ?? (removed ? '' : c.target ?? '') };
}

/** 사용자별 관리 화면의 주소. */
export function deskHash(user?: string | null, item?: string | null): string {
  return `#/desk${user ? `/${encodeURIComponent(user)}${item ? `/${encodeURIComponent(item)}` : ''}` : ''}`;
}

// ── 조작 정의 표 ──

type OpRef = Pick<OpDef, 'menu' | 'api' | 'via'> & { action?: OpDef['action'] };
/** 대상이 있는 조작에서만 쓴다(types 가 맞는 대상에서만 불린다). */
const tgt = (c: OpCtx) => c.target as Obj;
const exists = (c: OpCtx) => c.target?.props.exists !== false;
const isSetting = (c: OpCtx, key: string) => c.target?.props.key === key;
const titles = (w: World, ids: string[]) => ids.map((id) => w.get(id)?.title ?? id).join(' · ');
const yn = (b: boolean) => (b ? '예' : '아니요');

/** 예 / 아니요 속성 하나를 뒤집는 조작. labels 는 [예로 바꾸는 라벨, 아니요로 바꾸는 라벨]. */
function toggle(id: string, area: Area, type: string, prop: string, labels: [string, string], ref: OpRef, extra: Partial<OpDef> = {}): OpDef {
  return {
    id, area, types: [type],
    label: (c) => (c.target?.props[prop] === true ? labels[1] : labels[0]),
    build: (_v, c) => {
      const cur = tgt(c).props[prop] === true;
      return { ops: [set(tgt(c).id, prop, !cur)], summary: `${propLabel(type, prop)} ${yn(cur)} → ${yn(!cur)}` };
    },
    ...ref, ...extra,
  };
}

/** 값 목록 속성 하나를 선택 하나로 바꾸는 조작. */
function choose(id: string, area: Area, type: string, prop: string, label: string, ref: OpRef, extra: Partial<OpDef> = {}, options?: Record<string, string>): OpDef {
  return {
    id, area, types: [type], label,
    fields: [{ key: prop, label: propLabel(type, prop), kind: 'select', options: options ?? optionsOf(type, prop), required: true, initial: (c) => { const v = str(c.target?.props[prop]); return v in (options ?? optionsOf(type, prop)) ? v : null; } }],
    build: (v, c) => ({ ops: [set(tgt(c).id, prop, str(v[prop]))], summary: `${propLabel(type, prop)} ${fmtValue(type, prop, tgt(c).props[prop])} → ${fmtValue(type, prop, str(v[prop]))}` }),
    ...ref, ...extra,
  };
}

/** 고른 대상으로 Link 를 추가하는 조작(대상 → 고른 것). */
function addLinks(id: string, area: Area, types: string[], link: string, label: OpDef['label'], field: Pick<Field, 'label' | 'pickTypes'> & Partial<Field>, ref: OpRef, extra: Partial<OpDef> = {}): OpDef {
  return {
    id, area, types, label,
    fields: [{ key: 'targets', kind: 'picks', required: true, pickFilter: (o, c) => !c.w.out(tgt(c).id, link).some((x) => x.id === o.id), ...field }],
    build: (v, c) => ({ ops: list(v.targets).map((to) => add(link, tgt(c).id, to)), summary: `${field.label} 추가 · ${titles(c.w, list(v.targets))}` }),
    ...ref, ...extra,
  };
}

/** 지금 연결된 것 가운데 고른 것의 Link 를 지우는 조작. */
function removeLinks(id: string, area: Area, types: string[], link: string, label: string, fieldLabel: string, ref: OpRef, extra: Partial<OpDef> = {}): OpDef {
  return {
    id, area, types, label,
    when: (c) => c.w.out(tgt(c).id, link).length > 0,
    fields: [{ key: 'targets', label: fieldLabel, kind: 'multi', required: true, options: (c) => Object.fromEntries(c.w.out(tgt(c).id, link).map((o) => [o.id, o.title])) }],
    build: (v, c) => ({ ops: list(v.targets).map((to) => del(link, tgt(c).id, to)), summary: `${fieldLabel} 제외 · ${titles(c.w, list(v.targets))}` }),
    ...ref, ...extra,
  };
}

/** 자원 종류를 키로 찾는다(결재 대기 문서를 달 기준). */
const kindId = (w: World, key: string) => w.ofType('ResourceKind').find((k) => k.props.key === key)?.id;
/** 결재 대상 행위로 가는 Link(행위가 그래프에 있는 경우에만). */
const gated = (w: World, from: string, ...keys: string[]): Op[] => keys.flatMap((k) => { const a = w.action(k); return a ? [add('gatedBy', from, a.id)] : []; });

/** 자산 등록 조작. props 는 입력 값에서 Object 속성을 만든다. */
function register(id: string, type: string, prefix: string, label: string, fields: Field[], props: (v: Values) => Record<string, Val>, gates: (v: Values) => string[], ref: OpRef, kind?: string, title: (v: Values) => string = (v) => str(v.name)): OpDef {
  return {
    id, area: 'asset', types: ['*'], label, fields,
    build: (v, c, newId) => {
      const oid = newId(prefix);
      const owner = str(v.owner);
      return {
        ops: [make(oid, type, title(v), props(v)), ...(owner && LT.owns.to.includes(type) ? [add('owns', owner, oid)] : []), ...gated(c.w, oid, ...gates(v))],
        summary: `${OT[type].label} ${title(v)} 등록`, target: oid, anchor: kind ? kindId(c.w, kind) : undefined,
      };
    },
    ...ref,
  };
}

const nameField: Field = { key: 'name', label: '이름', kind: 'text', required: true };
const ownerField = (required: boolean): Field => ({ key: 'owner', label: '소유자', kind: 'pick', pickTypes: ['Person'], required });
const shareTypes = ['Role', 'Department'];

// 결재선
const relink = (lineId: string, who: Obj[]): Op[] => [
  del('approver', lineId),
  ...who.map((p, i) => add('approver', lineId, p.id, i + 1)),
  set(lineId, 'order', who.map((p) => p.title).join(' → ')),
  ...(who.length ? [set(lineId, 'approverType', who.some((p) => p.type === 'Role') ? 'role' : 'person')] : []),
];
const stepOptions = (c: OpCtx) => Object.fromEntries(stepsOf(c.w, tgt(c).id).map((s, i) => [s.who.id, `${i + 1}차 ${s.who.title}`]));

// 도구 통제
const TP_SETTING_API = 'PUT /api/node/tool-permission/settings';
const lockedReason = (o: Obj) => (o.props.locked === true ? '잠긴 묶음' : null);
const MODE_LABEL: Record<string, string> = { unset: '설정 안 함', observe: '기록만', enforce: '막기' };

// 샌드박스 · 자원
const settingValue = (w: World, key: string) => w.setting(key)?.props.value;
const agentOfResource = (w: World, id: string) => [...w.in(id, 'hasResource'), ...w.in(id, 'storesIn')].find((a) => a.type === 'Agent');
const isFrozen = (c: OpCtx) => agentOfResource(c.w, tgt(c).id)?.props.variant === 'frozen';
/** 이 샌드박스와 같은 에이전트의 보관본. */
const snapshotsOf = (c: OpCtx) => { const agent = agentOfResource(c.w, tgt(c).id); return agent ? c.w.out(agent.id, 'hasResource').filter((x) => x.type === 'Snapshot') : []; };
const resTarget = (o: Obj) => (o.type === 'Workspace' ? 'workspace' : 'sandbox');
const defaultKeyOf = (o: Obj) => (o.type === 'Workspace' ? RES_KEYS.wsDefault : RES_KEYS.sbxDefault);
const isResPolicyTarget = (c: OpCtx) => (c.target?.type === 'ResourceKind' ? c.target.props.key === 'reslimit' : isResourceMB(str(c.target?.props.key)));
const RES_FIELD_LABEL: Record<keyof typeof RES_KEYS, string> = { wsDefault: '작업 공간 기본', wsMax: '작업 공간 사용자 최대', sbxDefault: '샌드박스 기본', sbxMax: '샌드박스 사용자 최대' };
const RES_FIELDS = Object.keys(RES_KEYS) as (keyof typeof RES_KEYS)[];
const settingNumber = (w: World, key: string): number | null => { const v = str(settingValue(w, key)); const n = Number(v); return v !== '' && Number.isFinite(n) ? n : null; };

/** 기본 한도 네 값을 바꾸는 변경: 바뀐 설정 값, 바뀐 종류마다 한도 변경 기록, 기록 Link. */
function resPolicyOps(c: OpCtx, next: Record<keyof typeof RES_KEYS, number>, newId: (p: string) => string): { ops: Op[]; summary: string } {
  const ops: Op[] = [];
  const parts: string[] = [];
  const cur = Object.fromEntries(RES_FIELDS.map((k) => [k, settingNumber(c.w, RES_KEYS[k])])) as Record<keyof typeof RES_KEYS, number | null>;
  RES_FIELDS.forEach((k) => {
    const s = c.w.setting(RES_KEYS[k]);
    if (!s || cur[k] === next[k]) return;
    ops.push(set(s.id, 'value', String(next[k])));
    parts.push(`${RES_FIELD_LABEL[k]} ${fmtSetting(s.props.value, RES_KEYS[k])} → ${fmtSetting(String(next[k]), RES_KEYS[k])}`);
  });
  const kind = kindId(c.w, 'reslimit');
  ([['workspace', 'wsDefault', 'wsMax'], ['sandbox', 'sbxDefault', 'sbxMax']] as const).forEach(([target, d, m]) => {
    if (cur[d] === next[d] && cur[m] === next[m]) return;
    const id = newId('rc');
    const props: Record<string, Val> = { target, toMB: next[d], source: 'admin', platform: true, at: today() };
    if (cur[d] !== null) props.fromMB = cur[d];
    ops.push(make(id, 'ResourceChange', `한도 변경 · ${target === 'workspace' ? '작업 공간' : '샌드박스'} 기본 한도`, props));
    if (kind) ops.push(add('logs', kind, id));
    // 개별 한도가 아닌 건은 기본 한도를 따른다(고정본의 자원은 그대로)
    if (cur[d] !== next[d]) {
      c.w.ofType(target === 'workspace' ? 'Workspace' : 'AgentSandbox').forEach((x) => {
        if (x.props.custom === true || typeof x.props.quotaMB !== 'number' || x.props.quotaMB === next[d] || agentOfResource(c.w, x.id)?.props.variant === 'frozen') return;
        ops.push(set(x.id, 'quotaMB', next[d]));
      });
    }
  });
  return { ops, summary: parts.join(' · ') };
}

/** 건별 한도 변경: 한도 · 개별 한도 여부, 한도 변경 기록, 기록 Link. 개별 한도가 아니면(기본값 복원) 기록에 변경 한도를 적지 않는다. */
function quotaOps(o: Obj, quota: number, custom: boolean, newId: (p: string) => string): Op[] {
  const id = newId('rc');
  const props: Record<string, Val> = { target: resTarget(o), source: 'admin', platform: false, at: today() };
  if (typeof o.props.quotaMB === 'number') props.fromMB = o.props.quotaMB;
  if (custom) props.toMB = quota;
  return [set(o.id, 'quotaMB', quota), set(o.id, 'custom', custom), make(id, 'ResourceChange', `한도 변경 · ${o.title}`, props), add('logs', o.id, id)];
}

// 토큰
const TARGET_LABEL = optionsOf('TokenQuotaPolicy', 'targetType');
const needsRole = (t: unknown) => t === 'role' || t === 'role_total';
const quotaTarget = (v: Values) => (needsRole(v.targetType) ? str(v.targetRole) || str(v.target) : v.targetType === 'user' ? str(v.targetUser) || str(v.target) : '');
const limitError = (v: Values) => (v.tokenLimit !== null && v.tokenLimit !== undefined && str(v.tokenLimit) !== '' && !(Number.isInteger(num(v.tokenLimit)) && num(v.tokenLimit) >= 1) ? ERR.tokenLimit : null);
const quotaCommon = (init: (key: string, fallback: string) => (c: OpCtx) => FieldValue): Field[] => [
  { key: 'period', label: '기간', kind: 'select', options: optionsOf('TokenQuotaPolicy', 'period'), required: true, initial: init('period', 'monthly') },
  { key: 'scope', label: '범위', kind: 'select', options: optionsOf('TokenQuotaPolicy', 'scope'), required: true, initial: init('scope', 'total') },
  { key: 'model', label: '모델', kind: 'pick', pickTypes: ['LlmModel'], hint: '선택하지 않은 경우 모든 모델에 적용합니다.', initial: (c) => (c.target ? c.w.out(c.target.id, 'forModel')[0]?.id ?? null : null) },
  { key: 'deployScope', label: '배포 상태 범위', kind: 'select', options: optionsOf('TokenQuotaPolicy', 'deployScope'), required: true, initial: init('deployScope', 'all') },
  { key: 'tokenLimit', label: '한도', kind: 'number', unit: '토큰', required: true, initial: (c) => (typeof c.target?.props.tokenLimit === 'number' ? c.target.props.tokenLimit : null) },
  { key: 'onExceed', label: '초과한 경우', kind: 'select', options: optionsOf('TokenQuotaPolicy', 'onExceed'), required: true, initial: init('onExceed', 'block') },
];
const QUOTA_PROPS = ['period', 'scope', 'deployScope', 'onExceed'];
const quotaLine = (v: Values) => `${fmtValue('TokenQuotaPolicy', 'period', str(v.period))} · ${fmtValue('TokenQuotaPolicy', 'scope', str(v.scope))} · 한도 ${fmtTokens(num(v.tokenLimit))} 토큰 · ${fmtValue('TokenQuotaPolicy', 'onExceed', str(v.onExceed))}`;

// 에이전트 · 외부 노출
const isOriginal = (c: OpCtx) => !c.target?.props.variant || c.target.props.variant === 'original';
const exposuresOf = (c: OpCtx) => c.w.in(tgt(c).id, 'exposes');
const AUDIENCE_RANK: Record<string, number> = { none: 0, users: 1, public: 2 };
const APP_API = '/api/agentflow/agent-apps/{workflow_id}/{slug}';

// 자산
const ASSET_TYPES = ['DbConnection', 'Collection', 'FileStore', 'ApiTool', 'McpServer', 'SshServer'];
const SSH_MENU = '관리자 등록 화면 없음(개인 설정뿐)';
const ASSET_MENU: Record<string, string> = { DbConnection: MENU.DB, Collection: MENU.KB, FileStore: MENU.KB, ApiTool: 'API 도구 등록 화면', McpServer: MENU.MCP, SshServer: SSH_MENU, LlmModel: MENU.LLM };
const SHARE_API: Record<string, string> = { DbConnection: DB_API, McpServer: 'PATCH /api/mcp/sessions/{session_id}/share', Collection: 'PATCH /api/retrieval/collections/{collection_name}' };
const STOP_API: Record<string, string> = { DbConnection: `${DB_API}(is_active)`, McpServer: 'DELETE /api/mcp/sessions/{session_id}' };
const DELETE_API: Record<string, string> = {
  DbConnection: 'DELETE /api/admin/database-connection/{connection_id}', LlmModel: 'DELETE /api/admin/llm-catalog/{id}', ApiTool: 'DELETE /api/tools/storage/delete/{function_id}',
  McpServer: 'DELETE /api/mcp/sessions/{session_id}', Collection: 'DELETE /api/retrieval/collections', SshServer: 'DELETE /api/agentflow/user-ssh/servers/{name}', FileStore: '확인 필요',
};
const usersOf = (c: OpCtx) => c.w.in(tgt(c).id, 'uses').filter((a) => a.type === 'Agent');
const SCOPE_RANK: Record<string, number> = { superuser: 0, roles: 1, all: 2 };
const assetMenu = (c: OpCtx) => ASSET_MENU[tgt(c).type] ?? '';

// 통제 정책 · 운영 설정
const NEW_POINTS = ['sandbox', 'device', 'memory'];
/** 제품에 적용 지점 · 적용 에이전트 API 가 있는 통제 정책인가(개인정보 · 금칙어 · 가드레일). */
const hasPolicyApi = (c: OpCtx) => c.target?.props.exists !== false && ['pii', 'forbidden', 'guarder'].includes(str(c.target?.props.policyType));
const settingKind = (c: OpCtx) => SETTING_VALUES[str(c.target?.props.key)] ?? 'text';
const settingNext = (v: Values, c: OpCtx) => (settingKind(c) === 'number' ? String(num(v.value)) : str(v.value));

export const OPS: OpDef[] = [
  // 1.1 결재 정책
  // 요청 자체가 결재인 행위는 제품이 결재 필수 칸을 잠근다: 끄는 조작을 내지 않는다
  toggle('approval.required', 'approval', 'ApprovalAction', 'required', ['결재 필수 켜기', '결재 필수 끄기'], { menu: MENU.AP, api: AP_API, via: 'admin' }, { when: (c) => exists(c) && c.target?.props.alwaysRequired !== true }),
  {
    id: 'approval.line.set', area: 'approval', types: ['ApprovalAction'], when: exists,
    label: (c) => (c.w.out(tgt(c).id, 'routesTo').length ? '기본 결재선 변경' : '기본 결재선 지정'),
    fields: [{ key: 'line', label: '결재선', kind: 'pick', pickTypes: ['ApprovalLine'], required: true, initial: (c) => c.w.out(tgt(c).id, 'routesTo')[0]?.id ?? null }],
    build: (v, c) => ({ ops: [add('routesTo', tgt(c).id, str(v.line))], summary: `기본 결재선 ${c.w.out(tgt(c).id, 'routesTo')[0]?.title ?? '지정 안 함'} → ${c.w.get(str(v.line))?.title ?? str(v.line)}` }),
    menu: MENU.AP, api: AP_API, via: 'admin',
  },
  {
    id: 'approval.line.clear', area: 'approval', types: ['ApprovalAction'], label: '기본 결재선 해제', confirm: 'plain',
    when: (c) => c.w.out(tgt(c).id, 'routesTo').length > 0,
    confirmText: (c) => `${tgt(c).title}의 기본 결재선 지정을 해제합니다.`,
    validate: (_v, c) => (tgt(c).props.lineLocked === true ? '결재선 고정이 켜져 있어 결재선을 해제하지 못했습니다. 결재선 고정을 먼저 해제해 주세요.' : null),
    build: (_v, c) => ({ ops: [del('routesTo', tgt(c).id)], summary: `기본 결재선 ${c.w.out(tgt(c).id, 'routesTo')[0]?.title ?? ''} → 지정 안 함` }),
    menu: MENU.AP, api: AP_API, via: 'admin',
  },
  toggle('approval.lock', 'approval', 'ApprovalAction', 'lineLocked', ['결재선 고정', '결재선 고정 해제'], { menu: MENU.AP, api: AP_API, via: 'admin' }, { when: exists }),
  {
    id: 'approval.exempt', area: 'approval', types: ['Setting'], when: (c) => isSetting(c, 'APPROVAL_SUPERUSER_EXEMPT') && exists(c),
    label: (c) => (c.target?.props.value === 'true' ? '슈퍼유저 결재 면제 해제' : '슈퍼유저 결재 면제 적용'),
    build: (_v, c) => {
      const next = tgt(c).props.value === 'true' ? 'false' : 'true';
      return { ops: [set(tgt(c).id, 'value', next)], summary: `${fmtSetting(tgt(c).props.value, 'APPROVAL_SUPERUSER_EXEMPT')} → ${fmtSetting(next, 'APPROVAL_SUPERUSER_EXEMPT')}` };
    },
    menu: MENU.AP, api: SETTING_API.APPROVAL_SUPERUSER_EXEMPT, via: 'admin',
  },
  {
    id: 'approval.action.add', area: 'approval', types: ['ApprovalAction'], label: '결재 행위 추가', when: (c) => c.target?.props.exists === false,
    fields: [{ key: 'line', label: '결재선', kind: 'pick', pickTypes: ['ApprovalLine'], hint: '선택한 경우 결재선 고정을 함께 적용합니다.' }],
    build: (v, c) => {
      const id = tgt(c).id;
      const line = str(v.line);
      return { ops: [set(id, 'exists', true), set(id, 'required', true), ...(line ? [set(id, 'lineLocked', true), add('routesTo', id, line)] : [])], summary: `결재 행위 없음 → 결재 필수${line ? ` · ${c.w.get(line)?.title ?? line}` : ''}` };
    },
    menu: MENU.AP, api: '결재 카탈로그에 없는 행위', via: 'none',
  },
  choose('approval.approverRule', 'approval', 'ApprovalAction', 'approverRule', '결재자 지정 방식', { menu: MENU.AP, api: '대응 칸 없음', via: 'none' }),

  // 1.2 결재선 · 양식
  {
    id: 'line.create', area: 'line', types: ['*'], label: '새 결재선',
    fields: [nameField, { key: 'approver', label: '1차 결재자', kind: 'pick', pickTypes: ['Person', 'Role'], required: true }],
    build: (v, c, newId) => {
      const id = newId('line');
      const who = c.w.get(str(v.approver));
      return {
        ops: [make(id, 'ApprovalLine', str(v.name), { order: who?.title ?? '', approverType: who?.type === 'Role' ? 'role' : 'person', external: false }), add('approver', id, str(v.approver), 1)],
        summary: `결재선 ${str(v.name)} · 1차 ${who?.title ?? ''}`, target: id,
      };
    },
    menu: MENU.LN, api: 'POST /api/admin/approval/lines', via: 'admin',
  },
  {
    id: 'line.step.add', area: 'line', types: ['ApprovalLine'], label: '결재자 추가',
    fields: [{ key: 'approver', label: '결재자', kind: 'pick', pickTypes: ['Person', 'Role'], required: true, pickFilter: (o, c) => !c.w.out(tgt(c).id, 'approver').some((x) => x.id === o.id) }],
    build: (v, c) => {
      const who = [...stepsOf(c.w, tgt(c).id).map((s) => s.who), c.w.get(str(v.approver))].filter((p): p is Obj => !!p);
      return { ops: relink(tgt(c).id, who), summary: `${who.length}차 결재자 ${who[who.length - 1]?.title ?? ''} 추가` };
    },
    menu: MENU.LN, api: LINE_API, via: 'admin',
  },
  {
    id: 'line.step.move', area: 'line', types: ['ApprovalLine'], label: '결재 순서 변경', when: (c) => stepsOf(c.w, tgt(c).id).length >= 2,
    fields: [
      { key: 'step', label: '단계', kind: 'select', options: stepOptions, required: true },
      { key: 'dir', label: '방향', kind: 'select', options: { up: '앞으로', down: '뒤로' }, required: true, initial: () => 'down' },
    ],
    validate: (v, c) => {
      const ids = stepsOf(c.w, tgt(c).id).map((s) => s.who.id);
      const i = ids.indexOf(str(v.step));
      if (i < 0 || !str(v.dir)) return null;
      return (v.dir === 'up' ? i === 0 : i === ids.length - 1) ? '옮길 자리가 없어 순서를 변경하지 못했습니다. 다른 단계 또는 방향을 선택해 주세요.' : null;
    },
    build: (v, c) => {
      const who = stepsOf(c.w, tgt(c).id).map((s) => s.who);
      const i = who.findIndex((p) => p.id === str(v.step));
      const j = v.dir === 'up' ? i - 1 : i + 1;
      [who[i], who[j]] = [who[j], who[i]];
      return { ops: relink(tgt(c).id, who), summary: `차례 ${who.map((p) => p.title).join(' → ')}` };
    },
    menu: MENU.LN, api: LINE_API, via: 'admin',
  },
  {
    id: 'line.step.remove', area: 'line', types: ['ApprovalLine'], label: '결재자 삭제', confirm: 'plain', when: (c) => stepsOf(c.w, tgt(c).id).length > 0,
    fields: [{ key: 'step', label: '단계', kind: 'select', options: stepOptions, required: true }],
    confirmText: () => '선택한 단계의 결재자를 삭제하고 남은 순서를 다시 매깁니다.',
    build: (v, c) => {
      const all = stepsOf(c.w, tgt(c).id).map((s) => s.who);
      const gone = all.find((p) => p.id === str(v.step));
      return { ops: relink(tgt(c).id, all.filter((p) => p.id !== str(v.step))), summary: `결재자 ${gone?.title ?? ''} 삭제` };
    },
    menu: MENU.LN, api: LINE_API, via: 'admin',
  },
  {
    id: 'line.form.set', area: 'line', types: ['ApprovalLine'], label: (c) => (c.w.out(tgt(c).id, 'usesForm').length ? '양식 변경' : '양식 연결'),
    fields: [{ key: 'form', label: '양식', kind: 'pick', pickTypes: ['ApprovalForm'], required: true, initial: (c) => c.w.out(tgt(c).id, 'usesForm')[0]?.id ?? null }],
    build: (v, c) => ({ ops: [add('usesForm', tgt(c).id, str(v.form))], summary: `양식 ${c.w.out(tgt(c).id, 'usesForm')[0]?.title ?? '없음'} → ${c.w.get(str(v.form))?.title ?? str(v.form)}` }),
    menu: MENU.LN, api: `${LINE_API}/form`, via: 'admin',
  },
  {
    id: 'line.form.clear', area: 'line', types: ['ApprovalLine'], label: '양식 연결 해제', confirm: 'plain', when: (c) => c.w.out(tgt(c).id, 'usesForm').length > 0,
    confirmText: (c) => `${tgt(c).title}의 양식 연결을 해제합니다.`,
    build: (_v, c) => ({ ops: [del('usesForm', tgt(c).id)], summary: `양식 ${c.w.out(tgt(c).id, 'usesForm')[0]?.title ?? ''} → 없음` }),
    menu: MENU.LN, api: `${LINE_API}/form`, via: 'admin',
  },
  {
    id: 'line.delete', area: 'line', types: ['ApprovalLine'], label: '결재선 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}을(를) 삭제합니다.`,
    validate: (_v, c) => {
      const n = c.w.in(tgt(c).id, 'routesTo').filter((a) => a.type === 'ApprovalAction').length;
      return n ? `기본 결재선으로 쓰는 결재 대상 행위가 ${n}개 있어 삭제하지 못했습니다. 기본 결재선을 먼저 변경해 주세요.` : null;
    },
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `결재선 ${tgt(c).title} 삭제` }),
    menu: MENU.LN, api: 'DELETE /api/admin/approval/lines/{line_id}', via: 'admin',
  },
  {
    id: 'form.create', area: 'line', types: ['*'], label: '새 결재 양식',
    fields: [nameField, { key: 'evaluation', label: '평가지 포함', kind: 'bool' }],
    build: (v, c, newId) => {
      const id = newId('form');
      const ev = v.evaluation === true ? c.w.ofType('EvaluationForm')[0] : undefined;
      return {
        ops: [make(id, 'ApprovalForm', str(v.name), { steps: '1단계', hasEvaluation: v.evaluation === true }), ...(ev ? [add('evaluates', id, ev.id)] : [])],
        summary: `결재 양식 ${str(v.name)}${v.evaluation === true ? ' · 평가지 포함' : ''}`, target: id,
      };
    },
    menu: MENU.FM, api: 'POST /api/admin/approval/forms', via: 'admin',
  },
  {
    id: 'form.evaluation', area: 'line', types: ['ApprovalForm'], label: (c) => (c.target?.props.hasEvaluation === true ? '평가지 제외' : '평가지 포함'),
    build: (_v, c) => {
      const id = tgt(c).id;
      if (tgt(c).props.hasEvaluation === true) return { ops: [set(id, 'hasEvaluation', false), del('evaluates', id)], summary: '평가지 포함 예 → 아니요' };
      const ev = c.w.ofType('EvaluationForm')[0];
      return { ops: [set(id, 'hasEvaluation', true), ...(ev ? [add('evaluates', id, ev.id), set(ev.id, 'inApproval', true)] : [])], summary: '평가지 포함 아니요 → 예' };
    },
    menu: MENU.FM, api: `${FORM_API}(evaluation)`, via: 'admin',
  },
  {
    id: 'form.delete', area: 'line', types: ['ApprovalForm'], label: '결재 양식 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}을(를) 삭제합니다.`,
    validate: (_v, c) => {
      const n = c.w.in(tgt(c).id, 'usesForm').length;
      return n ? `연결된 결재선이 ${n}개 있어 삭제하지 못했습니다. 양식 연결을 먼저 해제해 주세요.` : null;
    },
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `결재 양식 ${tgt(c).title} 삭제` }),
    menu: MENU.FM, api: 'DELETE /api/admin/approval/forms/{form_id}', via: 'admin',
  },

  // 1.4 도구 통제
  {
    id: 'tool.switch', area: 'tool', types: ['Setting'], when: (c) => isSetting(c, 'TOOL_PERMISSION') && exists(c),
    label: (c) => (c.target?.props.value === 'on' ? '판정 스위치 끄기' : '판정 스위치 켜기'),
    confirm: (c) => (c.target?.props.value === 'on' ? 'plain' : null),
    confirmText: () => '판정 스위치를 끄면 도구 권한을 판정하지 않고 기록도 남기지 않습니다.',
    build: (_v, c) => {
      const next = tgt(c).props.value === 'on' ? 'off' : 'on';
      return { ops: [set(tgt(c).id, 'value', next)], summary: `판정 스위치 ${fmtSetting(tgt(c).props.value, 'TOOL_PERMISSION')} → ${fmtSetting(next, 'TOOL_PERMISSION')}` };
    },
    action: (_v, c) => (c.target?.props.value === 'on' ? 'toolperm.policy' : undefined),
    menu: MENU.TP, api: TP_SETTING_API, via: 'admin',
  },
  {
    id: 'tool.defaultMode', area: 'tool', types: ['Setting'], label: '기본 적용 방식 변경', when: (c) => isSetting(c, 'TOOL_PERMISSION_DEFAULT_MODE') && exists(c),
    fields: [{ key: 'mode', label: '기본 적용 방식', kind: 'select', options: { observe: MODE_LABEL.observe, enforce: MODE_LABEL.enforce }, required: true, initial: (c) => str(c.target?.props.value) || null }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'value', str(v.mode))], summary: `기본 적용 방식 ${fmtSetting(tgt(c).props.value)} → ${fmtSetting(str(v.mode))}` }),
    action: (v, c) => settingAction('TOOL_PERMISSION_DEFAULT_MODE', c.target?.props.value, v.mode),
    menu: MENU.TP, api: TP_SETTING_API, via: 'admin',
  },
  {
    id: 'tool.role.allow', area: 'tool', types: ['Role'], label: '허용 묶음 추가',
    fields: [{ key: 'bundles', label: '묶음', kind: 'picks', pickTypes: ['ToolBundle'], required: true, pickFilter: (o, c) => !c.w.out(tgt(c).id, 'allows').some((x) => x.id === o.id), pickDisabled: lockedReason }],
    build: (v, c) => {
      const id = tgt(c).id;
      const unset = !tgt(c).props.toolMode || tgt(c).props.toolMode === 'unset';
      return {
        ops: [...list(v.bundles).map((b) => add('allows', id, b)), ...(unset ? [set(id, 'toolMode', 'observe'), ...gated(c.w, id, 'toolperm.policy')] : [])],
        summary: `허용 묶음 추가 · ${titles(c.w, list(v.bundles))}${unset ? ' · 적용 방식 설정 안 함 → 기록만' : ''}`,
      };
    },
    action: 'toolperm.policy', menu: MENU.TP, api: ROLE_TOOL_API, via: 'admin',
  },
  removeLinks('tool.role.deny', 'tool', ['Role'], 'allows', '허용 묶음 제거', '묶음', { menu: MENU.TP, api: ROLE_TOOL_API, via: 'admin' }),
  {
    id: 'tool.role.mode', area: 'tool', types: ['Role'], label: '적용 방식 변경',
    fields: [{ key: 'mode', label: '적용 방식', kind: 'select', options: MODE_LABEL, required: true, initial: (c) => str(c.target?.props.toolMode) || 'unset' }],
    build: (v, c) => {
      const id = tgt(c).id;
      const cur = str(tgt(c).props.toolMode) || 'unset';
      const next = str(v.mode);
      const act = c.w.action('toolperm.policy');
      const links = next === 'unset' ? [del('allows', id), ...(act ? [del('gatedBy', id, act.id)] : [])] : cur === 'unset' ? gated(c.w, id, 'toolperm.policy') : [];
      return { ops: [set(id, 'toolMode', next), ...links], summary: `적용 방식 ${MODE_LABEL[cur] ?? cur} → ${MODE_LABEL[next] ?? next}` };
    },
    action: (v, c) => (c.target?.props.toolMode === 'enforce' && v.mode !== 'enforce' ? 'toolperm.policy' : undefined),
    menu: MENU.TP, api: `${ROLE_TOOL_API} · DELETE /api/node/tool-permission/roles/{role_name}`, via: 'admin',
  },
  {
    id: 'tool.exception.grant', area: 'tool', types: ['*'], label: '워크플로 예외 등록',
    fields: [
      { key: 'person', label: '사용자', kind: 'pick', pickTypes: ['Person'], required: true },
      { key: 'agent', label: '에이전트', kind: 'pick', pickTypes: ['Agent'], required: true },
      { key: 'bundle', label: '묶음', kind: 'pick', pickTypes: ['ToolBundle'], required: true, pickDisabled: lockedReason },
      { key: 'version', label: '적용 버전', kind: 'text', required: true, initial: () => 'v1' },
      { key: 'until', label: '만료일', kind: 'date', required: true },
      { key: 'reason', label: '사유', kind: 'text', required: true },
    ],
    validate: (v) => (str(v.until) && str(v.until) < today() ? '만료일이 지난 날짜여서 예외를 등록하지 못했습니다. 오늘 이후의 날짜를 선택해 주세요.' : null),
    build: (v, c, newId) => {
      const id = newId('tx');
      const [person, agent, bundle] = [str(v.person), str(v.agent), str(v.bundle)];
      return {
        ops: [
          make(id, 'ToolException', `예외 · ${c.w.get(person)?.title ?? person} · ${c.w.get(bundle)?.title ?? bundle}`, { status: 'active', version: str(v.version), until: str(v.until), reason: str(v.reason) }),
          add('exceptionFor', id, person), add('exceptionOn', id, agent), add('opens', id, bundle), ...gated(c.w, id, 'toolperm.exception'),
        ],
        summary: `${c.w.get(person)?.title ?? person} · ${c.w.get(agent)?.title ?? agent} · ${c.w.get(bundle)?.title ?? bundle} · ${str(v.version)} · 만료 ${str(v.until)}`,
        target: id, anchor: agent,
      };
    },
    action: 'toolperm.exception', menu: MENU.TP, api: 'POST /api/node/tool-permission/exceptions', via: 'admin',
  },
  {
    id: 'tool.exception.revoke', area: 'tool', types: ['ToolException'], label: '예외 회수', confirm: 'danger', when: (c) => c.target?.props.status === 'active',
    confirmText: (c) => `${tgt(c).title}을(를) 회수합니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'status', 'revoked')], summary: '상태 사용 중 → 회수' }),
    menu: MENU.TP, api: 'DELETE /api/node/tool-permission/exceptions/{exception_id}', via: 'admin',
  },
  toggle('tool.bundle.lock', 'tool', 'ToolBundle', 'locked', ['묶음 잠금', '묶음 잠금 해제'], { menu: MENU.TP, api: '회사 상한 기능 없음', via: 'none', action: (_v, c) => (c.target?.props.locked === true ? 'toolperm.policy' : undefined) }, {
    confirm: (c) => (c.target?.props.locked === true ? 'plain' : null),
    confirmText: () => '잠금을 해제하면 역할 설정과 워크플로 예외로 이 묶음을 허용할 수 있습니다.',
    disabled: (c) => (c.target?.props.key === 'pgmcp' && c.target.props.locked === true ? '코드에서 고정한 묶음' : null),
  }),
  {
    id: 'tool.deploy.allow', area: 'tool', types: ['Agent'], label: '배포 허용 묶음 지정', when: (c) => c.target?.props.stage === 'deployed' && exposuresOf(c).length > 0,
    fields: [{
      key: 'bundles', label: '묶음', kind: 'picks', pickTypes: ['ToolBundle'], hint: '선택하지 않은 경우 배포 실행에 묶음 제한을 두지 않습니다.',
      pickFilter: (o, c) => c.w.out(tgt(c).id, 'callsTool').some((x) => x.id === o.id), initial: (c) => c.w.out(tgt(c).id, 'deployAllows').map((o) => o.id),
    }],
    build: (v, c) => ({ ops: [del('deployAllows', tgt(c).id), ...list(v.bundles).map((b) => add('deployAllows', tgt(c).id, b))], summary: `배포 허용 묶음 ${titles(c.w, list(v.bundles)) || '제한 없음'}` }),
    menu: MENU.AG, api: '배포 API 에 대응 칸 없음(공개 배포 정책만)', via: 'none',
  },

  // 1.5 사용자 · 역할
  {
    id: 'user.role.add', area: 'user', types: ['Person'], label: '역할 지정',
    fields: [{ key: 'role', label: '역할', kind: 'pick', pickTypes: ['Role'], required: true, pickFilter: (o, c) => !c.w.out(tgt(c).id, 'hasRole').some((x) => x.id === o.id) }],
    build: (v, c) => ({ ops: [add('hasRole', tgt(c).id, str(v.role))], summary: `역할 ${c.w.get(str(v.role))?.title ?? str(v.role)} 지정` }),
    menu: MENU.UR, api: 'POST /api/admin/roles/user', via: 'admin',
  },
  {
    id: 'user.role.remove', area: 'user', types: ['Person'], label: '역할 해제', when: (c) => c.w.out(tgt(c).id, 'hasRole').length > 0,
    fields: [{ key: 'role', label: '역할', kind: 'select', required: true, options: (c) => Object.fromEntries(c.w.out(tgt(c).id, 'hasRole').map((o) => [o.id, o.title])) }],
    build: (v, c) => ({ ops: [del('hasRole', tgt(c).id, str(v.role))], summary: `역할 ${c.w.get(str(v.role))?.title ?? str(v.role)} 해제` }),
    menu: MENU.UR, api: 'DELETE /api/admin/roles/user/{user_id}/{role_id}', via: 'admin',
  },
  // 관리 권한: 역할에 주고 빼기. 제품은 역할/권한 관리에서 역할의 권한 목록을 통째로 저장한다(바꾸는 권한이면 변경, 아니면 조회)
  {
    id: 'right.role.grant', area: 'user', types: ['ManageRight'], label: '역할에 이 권한 주기',
    fields: [
      { key: 'role', label: '역할', kind: 'pick', pickTypes: ['Role'], required: true, pickFilter: (o, c) => !c.w.in(tgt(c).id, 'mayChange').some((x) => x.id === o.id) },
      { key: 'change', label: '바꾸기까지', kind: 'bool', initial: () => false },
    ],
    build: (v, c) => {
      const role = str(v.role);
      const change = v.change === true;
      return {
        ops: change ? [del('mayView', role, tgt(c).id), add('mayChange', role, tgt(c).id)] : [add('mayView', role, tgt(c).id)],
        summary: `${c.w.get(role)?.title ?? role}에 ${tgt(c).title} ${change ? '변경' : '조회'} 권한 주기`,
      };
    },
    menu: MENU.UR, api: 'PUT /api/admin/roles/{roleId}/permissions', via: 'admin',
  },
  {
    id: 'right.role.revoke', area: 'user', types: ['ManageRight'], label: '역할에서 이 권한 빼기',
    when: (c) => [...c.w.in(tgt(c).id, 'mayChange'), ...c.w.in(tgt(c).id, 'mayView')].some((x) => x.type === 'Role'),
    fields: [{ key: 'role', label: '역할', kind: 'select', required: true, options: (c) => Object.fromEntries([...c.w.in(tgt(c).id, 'mayChange'), ...c.w.in(tgt(c).id, 'mayView')].filter((o) => o.type === 'Role').map((o) => [o.id, o.title])) }],
    build: (v, c) => ({ ops: [del('mayChange', str(v.role), tgt(c).id), del('mayView', str(v.role), tgt(c).id)], summary: `${c.w.get(str(v.role))?.title ?? str(v.role)}에서 ${tgt(c).title} 빼기` }),
    menu: MENU.UR, api: 'PUT /api/admin/roles/{roleId}/permissions', via: 'admin',
  },
  toggle('user.superuser', 'user', 'Person', 'isSuperuser', ['슈퍼유저 지정', '슈퍼유저 해제'], { menu: MENU.UR, api: 'PUT /api/admin/user/edit-user', via: 'admin' }, {
    confirm: 'plain',
    confirmText: (c) => (c.target?.props.isSuperuser === true ? `${tgt(c).title}의 슈퍼유저 지정을 해제합니다.` : `${tgt(c).title}을(를) 슈퍼유저로 지정합니다.`),
  }),
  choose('user.status', 'user', 'Person', 'status', '상태 변경', { menu: MENU.UR, api: 'POST /api/admin/user/approve-user · PUT /api/admin/user/edit-user', via: 'admin' }),
  {
    id: 'user.department', area: 'user', types: ['Person'], label: '부서 변경',
    fields: [{ key: 'department', label: '부서', kind: 'text', hint: '비워 두는 경우 부서 미지정입니다.', initial: (c) => str(c.target?.props.department) }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'department', str(v.department))], summary: `부서 ${str(tgt(c).props.department) || '미지정'} → ${str(v.department) || '미지정'}` }),
    menu: MENU.UR, api: 'PUT /api/admin/user/edit-user', via: 'admin',
  },
  addLinks('role.model.allow', 'user', ['Role'], 'allowsModel', '모델 허용', { label: '모델', pickTypes: ['LlmModel'] }, { menu: MENU.LLM, api: 'PUT /api/admin/llm-model-overrides', via: 'admin', action: 'model.change' }),
  removeLinks('role.model.deny', 'user', ['Role'], 'allowsModel', '모델 허용 해제', '모델', { menu: MENU.LLM, api: 'DELETE /api/admin/llm-model-overrides', via: 'admin' }),
  {
    id: 'role.create', area: 'user', types: ['*'], label: '새 역할', fields: [nameField],
    build: (v, _c, newId) => {
      const id = newId('r');
      return { ops: [make(id, 'Role', str(v.name), { key: str(v.name), permissions: [], toolMode: 'unset' })], summary: `역할 ${str(v.name)}`, target: id };
    },
    menu: MENU.UR, api: 'POST /api/admin/roles', via: 'admin',
  },
  {
    id: 'role.delete', area: 'user', types: ['Role'], label: '역할 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}을(를) 삭제합니다.`,
    validate: (_v, c) => {
      const id = tgt(c).id;
      const n = c.w.in(id, 'hasRole').length + c.w.in(id, 'limits').length + c.w.in(id, 'approver').length + c.w.in(id, 'sharedWith').length;
      return n ? `이 역할을 쓰는 항목이 ${n}개 있어 삭제하지 못했습니다. 연결을 먼저 해제해 주세요.` : null;
    },
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `역할 ${tgt(c).title} 삭제` }),
    menu: MENU.UR, api: 'DELETE /api/admin/roles/{role_id}', via: 'admin',
  },
  {
    id: 'role.permissions', area: 'user', types: ['Role'], label: '권한 변경',
    fields: [{ key: 'permissions', label: '권한', kind: 'text', hint: '쉼표로 구분해 입력합니다.', initial: (c) => list(c.target?.props.permissions).join(', ') }],
    build: (v, c) => {
      const next = str(v.permissions).split(',').map((x) => x.trim()).filter(Boolean);
      return { ops: [set(tgt(c).id, 'permissions', next)], summary: `주요 권한 ${list(tgt(c).props.permissions).join(', ') || '-'} → ${next.join(', ') || '-'}` };
    },
    menu: MENU.UR, api: 'PUT /api/admin/roles/{role_id}/permissions', via: 'admin',
  },

  // 1.6 샌드박스 · 자원
  {
    id: 'res.policy', area: 'resource', types: ['ResourceKind', 'Setting'], label: '기본 한도 변경', when: isResPolicyTarget,
    fields: [
      ...RES_FIELDS.map((k): Field => ({ key: k, label: RES_FIELD_LABEL[k], kind: 'number', unit: 'MB', required: true, hint: '0 은 제한 없음입니다.', initial: (c) => settingNumber(c.w, RES_KEYS[k]) })),
      { key: 'reason', label: '사유', kind: 'text' },
    ],
    validate: (v) => {
      if (RES_FIELDS.some((k) => str(v[k]) !== '' && !isCount(num(v[k])))) return ERR.quotaMB;
      const over = (d: keyof typeof RES_KEYS, m: keyof typeof RES_KEYS) => num(v[d]) > 0 && num(v[m]) > 0 && num(v[d]) > num(v[m]);
      return over('wsDefault', 'wsMax') || over('sbxDefault', 'sbxMax') ? ERR.quotaOrder : null;
    },
    build: (v, c, newId) => resPolicyOps(c, Object.fromEntries(RES_FIELDS.map((k) => [k, num(v[k])])) as Record<keyof typeof RES_KEYS, number>, newId),
    action: 'resource.policy', menu: MENU.RES, api: 'PUT /api/agentflow/geny-resources/policy', via: 'admin',
  },
  {
    id: 'res.policy.reset', area: 'resource', types: ['ResourceKind', 'Setting'], label: '배포 설정 값 복원', when: isResPolicyTarget, confirm: 'plain',
    disabled: (c) => { const dv = resDeploy(c.w); return !dv ? '설치의 배포 설정 값을 읽지 못함' : RES_FIELDS.every((k) => settingNumber(c.w, RES_KEYS[k]) === dv[k]) ? '배포 설정 값과 같음' : null; },
    confirmText: (c) => { const dv = resDeploy(c.w)!; return `기본 한도를 배포 설정 값(작업 공간 ${fmtMB(dv.wsDefault)} · 최대 ${fmtMB(dv.wsMax)}, 샌드박스 ${fmtMB(dv.sbxDefault)} · 최대 ${fmtMB(dv.sbxMax)})으로 복원합니다.`; },
    build: (_v, c, newId) => resPolicyOps(c, resDeploy(c.w)!, newId),
    action: 'resource.policy', menu: MENU.RES, api: 'PUT /api/agentflow/geny-resources/policy', via: 'admin',
  },
  {
    id: 'res.quota', area: 'resource', types: ['AgentSandbox', 'Workspace'], label: '용량 변경',
    fields: [
      { key: 'quota', label: '한도', kind: 'number', unit: 'MB', required: true, hint: '0 은 제한 없음입니다.', initial: (c) => (typeof c.target?.props.quotaMB === 'number' ? c.target.props.quotaMB : null) },
      { key: 'reason', label: '사유', kind: 'text' },
    ],
    validate: (v, c) => (isFrozen(c) ? ERR.frozen : str(v.quota) === '' ? null : !isCount(num(v.quota)) ? ERR.quotaMB : num(v.quota) === tgt(c).props.quotaMB && tgt(c).props.custom === true ? ERR.same : null),
    build: (v, c, newId) => ({ ops: quotaOps(tgt(c), num(v.quota), true, newId), summary: `한도 ${fmtValue(tgt(c).type, 'quotaMB', tgt(c).props.quotaMB)} → ${fmtValue(tgt(c).type, 'quotaMB', num(v.quota))}` }),
    ...RES_LIMIT,
  },
  {
    id: 'res.quota.reset', area: 'resource', types: ['AgentSandbox', 'Workspace'], label: '기본값 복원', confirm: 'plain', when: (c) => c.target?.props.custom === true,
    confirmText: (c) => `${tgt(c).title}의 한도를 기본 한도 ${fmtSetting(settingValue(c.w, defaultKeyOf(tgt(c))), defaultKeyOf(tgt(c)))}(으)로 복원합니다.`,
    validate: (_v, c) => (isFrozen(c) ? ERR.frozen : settingNumber(c.w, defaultKeyOf(tgt(c))) === null ? '기본 한도 설정을 읽지 못해 복원하지 못했습니다. 기본 한도 설정을 확인해 주세요.' : null),
    build: (_v, c, newId) => {
      const base = settingNumber(c.w, defaultKeyOf(tgt(c))) ?? 0;
      return { ops: quotaOps(tgt(c), base, false, newId), summary: `한도 ${fmtValue(tgt(c).type, 'quotaMB', tgt(c).props.quotaMB)} → 기본 한도 ${fmtValue(tgt(c).type, 'quotaMB', base)}` };
    },
    ...RES_LIMIT,
  },
  {
    id: 'sbx.reset', area: 'resource', types: ['AgentSandbox'], label: '샌드박스 비우기', confirm: 'danger',
    disabled: (c) => (!Number(tgt(c).props.usedMB) && !Number(tgt(c).props.pods) && !snapshotsOf(c).length ? '비어 있는 샌드박스' : null),
    confirmText: (c) => {
      const agent = agentOfResource(c.w, tgt(c).id);
      const held = agent ? c.w.out(agent.id, 'storesIn').reduce((n, x) => n + (typeof x.props.heldFiles === 'number' ? x.props.heldFiles : 0), 0) : 0;
      return `${tgt(c).title}의 작업 트리와 보관본을 삭제합니다.${held ? ` 보류 파일 ${held.toLocaleString('ko-KR')}개가 있습니다.` : ''}`;
    },
    build: (_v, c) => {
      const snaps = snapshotsOf(c);
      return { ops: [set(tgt(c).id, 'usedMB', 0), set(tgt(c).id, 'pods', 0), ...snaps.map((s) => drop(s.id))], summary: `사용량 ${fmtMB(tgt(c).props.usedMB)} → 0 MB · 보관본 ${snaps.length}개 삭제` };
    },
    action: 'resource.purge', menu: MENU.RES,
    api: 'POST /api/agentflow/{workflow_id}/resources/sandbox/reset(주인) · DELETE /api/agentflow/geny-resources/sandboxes/workspaces?owner=(관리자)', via: 'admin',
  },
  {
    id: 'snap.delete', area: 'resource', types: ['Snapshot'], label: '보관본 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}(${fmtMB(tgt(c).props.sizeMB)})을(를) 삭제합니다.`,
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `보관본 ${tgt(c).title} 삭제` }),
    action: 'resource.purge', menu: MENU.RES, api: 'DELETE /api/agentflow/geny-resources/sandboxes/workspaces?owner=(보관본 전용 삭제 API 없음)', via: 'admin',
  },
  {
    id: 'ws.delete', area: 'resource', types: ['Workspace'], label: '작업 공간 삭제', confirm: 'danger',
    disabled: (c) => (!Number(tgt(c).props.usedMB) && !Number(tgt(c).props.files) && !Number(tgt(c).props.heldFiles) ? '비어 있는 작업 공간' : null),
    confirmText: (c) => {
      const held = typeof tgt(c).props.heldFiles === 'number' ? tgt(c).props.heldFiles as number : 0;
      return `${tgt(c).title}의 파일을 삭제합니다.${held ? ` 보류 파일 ${held.toLocaleString('ko-KR')}개가 있습니다.` : ''}`;
    },
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'usedMB', 0), set(tgt(c).id, 'files', 0), set(tgt(c).id, 'heldFiles', 0)], summary: `사용량 ${fmtMB(tgt(c).props.usedMB)} → 0 MB · 파일 ${Number(tgt(c).props.files ?? 0).toLocaleString('ko-KR')}개 삭제` }),
    action: 'resource.purge', menu: MENU.RES, api: 'POST /api/agentflow/geny-resources/workspaces/purge/stream?workflow_id={workflow_id}', via: 'admin',
  },
  {
    id: 'res.orphans.purge', area: 'resource', types: ['ResourceKind'], label: '비활성 자원 정리', confirm: 'danger', when: (c) => Number(c.target?.props.orphanCount) > 0,
    confirmText: (c) => `주인 없는 ${tgt(c).title} ${Number(tgt(c).props.orphanCount).toLocaleString('ko-KR')}건을 삭제합니다.`,
    build: (_v, c) => {
      const o = tgt(c);
      const n = Number(o.props.orphanCount);
      return { ops: [...(typeof o.props.count === 'number' ? [set(o.id, 'count', Math.max(0, o.props.count - n))] : []), set(o.id, 'orphanCount', 0)], summary: `주인 없는 건수 ${n.toLocaleString('ko-KR')}건 → 0건` };
    },
    action: 'resource.purge', menu: MENU.RES, via: 'admin',
    // 자원 종류마다 제품 화면(Agent 자원 관리)의 「비활성 자원 정리」 단추가 부르는 경로
    api: (c) => (c.target && ORPHAN_PATH[c.target.id] ? [ORPHAN_PATH[c.target.id]] : Object.values(ORPHAN_PATH)).map((x) => `POST /api/agentflow/geny-resources/${x}/orphans/purge/stream`).join(' · '),
  },
  choose('runner.mode', 'resource', 'Sandbox', 'mode', '운영 방식 변경', { menu: MENU.SB, api: '환경 변수 SANDBOX_ROLE', via: 'deploy' }, {
    build: (v, c) => {
      const s = c.w.setting('SANDBOX_ROLE');
      return { ops: [set(tgt(c).id, 'mode', str(v.mode)), ...(s ? [set(s.id, 'value', str(v.mode))] : [])], summary: `운영 방식 ${fmtValue('Sandbox', 'mode', tgt(c).props.mode)} → ${fmtValue('Sandbox', 'mode', str(v.mode))}` };
    },
  }, { legacy: '공용 파드', control: '사용자별 워커 파드' }),
  choose('runner.confine', 'resource', 'Sandbox', 'confine', '셸 격리 변경', { menu: MENU.SB, api: '환경 변수 SANDBOX_SHELL_CONFINE', via: 'deploy' }, {
    build: (v, c) => {
      const s = c.w.setting('SANDBOX_SHELL_CONFINE');
      return { ops: [set(tgt(c).id, 'confine', str(v.confine)), ...(s ? [set(s.id, 'value', str(v.confine))] : [])], summary: `셸 격리 ${fmtValue('Sandbox', 'confine', tgt(c).props.confine)} → ${fmtValue('Sandbox', 'confine', str(v.confine))}` };
    },
  }, { off: '꺼짐', auto: '가능한 경우', require: '필수' }),
  {
    id: 'runner.egress', area: 'resource', types: ['Sandbox'], label: '바깥 연결 차단 변경',
    fields: [{ key: 'deny', label: '차단 대상', kind: 'multi', options: optionsOf('Sandbox', 'egressDeny'), initial: (c) => list(c.target?.props.egressDeny) }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'egressDeny', list(v.deny))], summary: `바깥 연결 차단 ${fmtValue('Sandbox', 'egressDeny', tgt(c).props.egressDeny)} → ${fmtValue('Sandbox', 'egressDeny', list(v.deny))}` }),
    menu: MENU.SB, api: 'NetworkPolicy(차단 설정 기능 없음)', via: 'none',
  },

  // 1.7 토큰
  {
    id: 'quota.create', area: 'token', types: ['*'], label: '새 정책',
    fields: [
      { key: 'name', label: '이름', kind: 'text' },
      { key: 'targetType', label: '대상 유형', kind: 'select', options: TARGET_LABEL, required: true, initial: () => 'user' },
      { key: 'targetRole', label: '대상 역할', kind: 'pick', pickTypes: ['Role'], required: true, showIf: (v) => needsRole(v.targetType) },
      { key: 'targetUser', label: '대상 사용자', kind: 'pick', pickTypes: ['Person'], required: true, showIf: (v) => v.targetType === 'user' },
      ...quotaCommon((_k, fallback) => () => fallback),
    ],
    validate: (v) => limitError(v) ?? ((needsRole(v.targetType) || v.targetType === 'user') && !quotaTarget(v) ? ERR.tokenTarget : null),
    build: (v, c, newId) => {
      const id = newId('tq');
      const type = str(v.targetType);
      const target = quotaTarget(v);
      const model = str(v.model);
      const depth = c.w.ofType('TokenDepth').find((d) => d.props.key === type);
      const dup = c.w.ofType('TokenQuotaPolicy').some((p) => p.props.active === true && p.props.targetType === type && QUOTA_PROPS.slice(0, 3).every((k) => p.props[k] === str(v[k]))
        && (c.w.out(p.id, 'limits')[0]?.id ?? '') === target && (c.w.out(p.id, 'forModel')[0]?.id ?? '') === model);
      const head = target ? c.w.get(target)?.title ?? target : TARGET_LABEL[type] ?? type;
      return {
        ops: [
          make(id, 'TokenQuotaPolicy', str(v.name) || `로컬 정책 #${id.split('-').pop()} · ${TARGET_LABEL[type] ?? type}`, {
            targetType: type, period: str(v.period), scope: str(v.scope), deployScope: str(v.deployScope), tokenLimit: num(v.tokenLimit), onExceed: str(v.onExceed), active: true, origin: 'synced',
          }),
          ...(depth ? [add('atDepth', id, depth.id)] : []), ...(target ? [add('limits', id, target)] : []), ...(model ? [add('forModel', id, model)] : []), ...gated(c.w, id, 'quota.policy'),
        ],
        summary: `${head} · ${model ? `${c.w.get(model)?.title ?? model} · ` : ''}${quotaLine(v)}${dup ? ' · 중복 정책 · 가장 낮은 한도 적용' : ''}`,
        target: id, anchor: depth?.id,
      };
    },
    action: 'quota.policy', menu: MENU.TQ, api: 'POST /api/admin/user-token/policy', via: 'admin',
  },
  {
    id: 'quota.edit', area: 'token', types: ['TokenQuotaPolicy'], label: '정책 수정',
    fields: (c) => [
      ...(needsRole(c.target?.props.targetType) || c.target?.props.targetType === 'user'
        ? [{ key: 'target', label: '대상', kind: 'pick', pickTypes: [needsRole(c.target?.props.targetType) ? 'Role' : 'Person'], required: true, initial: (x: OpCtx) => x.w.out(tgt(x).id, 'limits')[0]?.id ?? null } satisfies Field]
        : []),
      ...quotaCommon((key, fallback) => (x) => str(x.target?.props[key]) || fallback),
    ],
    validate: limitError,
    build: (v, c) => {
      const o = tgt(c);
      const ops: Op[] = [];
      const parts: string[] = [];
      QUOTA_PROPS.forEach((k) => {
        if (str(v[k]) === str(o.props[k])) return;
        ops.push(set(o.id, k, str(v[k])));
        parts.push(`${propLabel(o.type, k)} ${fmtValue(o.type, k, o.props[k])} → ${fmtValue(o.type, k, str(v[k]))}`);
      });
      if (num(v.tokenLimit) !== o.props.tokenLimit) { ops.push(set(o.id, 'tokenLimit', num(v.tokenLimit))); parts.push(`한도 ${fmtTokens(o.props.tokenLimit)} → ${fmtTokens(num(v.tokenLimit))} 토큰`); }
      const curTarget = c.w.out(o.id, 'limits')[0];
      if ('target' in v && str(v.target) && str(v.target) !== curTarget?.id) { ops.push(add('limits', o.id, str(v.target))); parts.push(`대상 ${curTarget?.title ?? '없음'} → ${c.w.get(str(v.target))?.title ?? str(v.target)}`); }
      const curModel = c.w.out(o.id, 'forModel')[0];
      if (str(v.model) !== (curModel?.id ?? '')) {
        ops.push(str(v.model) ? add('forModel', o.id, str(v.model)) : del('forModel', o.id));
        parts.push(`모델 ${curModel?.title ?? '모든 모델'} → ${str(v.model) ? c.w.get(str(v.model))?.title ?? str(v.model) : '모든 모델'}`);
      }
      return { ops, summary: parts.join(' · ') };
    },
    ...TQ_EDIT,
  },
  {
    id: 'quota.toggle', area: 'token', types: ['TokenQuotaPolicy'],
    label: (c) => (c.target?.props.active === true ? '정책 끄기' : c.target?.props.origin === 'recommended' ? '권고 정책 적용' : '정책 켜기'),
    confirm: (c) => (c.target?.props.active === true ? 'plain' : null),
    confirmText: (c) => `${tgt(c).title}을(를) 끄면 이 정책의 한도를 적용하지 않습니다.`,
    validate: (_v, c) => (tgt(c).props.active !== true && !(Number(tgt(c).props.tokenLimit) >= 1) ? ERR.tokenLimit : null),
    build: (_v, c) => { const on = tgt(c).props.active === true; return { ops: [set(tgt(c).id, 'active', !on)], summary: `활성 ${yn(on)} → ${yn(!on)}` }; },
    action: 'quota.policy', menu: MENU.TQ, api: 'PATCH /api/admin/user-token/policy/{id}(켜기) · DELETE /api/admin/user-token/policy/{id}(끄기)', via: 'admin',
  },

  // 1.8 에이전트 · 외부 노출
  addLinks('agent.share.add', 'agent', ['Agent'], 'sharedWith', (c) => (c.target?.props.shared === true ? '공유 대상 추가' : '공유 켜기'), { label: '공유 대상', pickTypes: shareTypes, required: false }, { menu: MENU.AG, api: 'PUT /api/agentflow/share/{workflow_id}', via: 'admin', action: 'agent.share' }, {
    when: isOriginal,
    build: (v, c) => ({
      ops: [set(tgt(c).id, 'shared', true), ...list(v.targets).map((to) => add('sharedWith', tgt(c).id, to))],
      summary: `${tgt(c).props.shared === true ? '' : '공유 아니요 → 예 · '}공유 대상 ${titles(c.w, list(v.targets)) || '없음'}`,
    }),
  }),
  removeLinks('agent.share.remove', 'agent', ['Agent'], 'sharedWith', '공유 대상 제거', '공유 대상', { menu: MENU.AG, api: 'PUT /api/agentflow/share/{workflow_id}', via: 'admin' }),
  {
    id: 'agent.share.off', area: 'agent', types: ['Agent'], label: '공유 해제', confirm: 'plain', when: (c) => c.target?.props.shared === true,
    confirmText: (c) => `${tgt(c).title}의 공유를 해제하고 공유 대상을 모두 제외합니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'shared', false), del('sharedWith', tgt(c).id)], summary: `공유 예 → 아니요 · 공유 대상 ${c.w.out(tgt(c).id, 'sharedWith').length}개 제외` }),
    menu: MENU.AG, api: 'PUT /api/agentflow/share/{workflow_id}', via: 'admin',
  },
  {
    id: 'agent.suspend', area: 'agent', types: ['Agent'], label: '배포 중지', confirm: 'plain', when: (c) => c.target?.props.stage === 'deployed',
    confirmText: (c) => `${tgt(c).title}의 배포 효력을 정지합니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'stage', 'revoked')], summary: '배포 단계 배포됨 → 배포 해제' }),
    menu: MENU.AG, api: 'POST /api/admin/agentflow/update/{workflow_id}(효력 정지)', via: 'admin',
  },
  {
    id: 'agent.resume', area: 'agent', types: ['Agent'], label: '배포 중지 해제', confirm: 'plain', when: (c) => c.target?.props.stage === 'revoked',
    confirmText: (c) => `${tgt(c).title}의 배포 효력을 되살립니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'stage', 'deployed')], summary: '배포 단계 배포 해제 → 배포됨' }),
    menu: MENU.AG, api: 'POST /api/admin/agentflow/update/{workflow_id}', via: 'admin',
  },
  {
    id: 'agent.delete', area: 'agent', types: ['Agent'], label: '에이전트 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}와(과) 그 샌드박스 · 작업 공간 · 보관본 · 기억을 삭제합니다.`,
    build: (_v, c) => {
      const parts = [...c.w.out(tgt(c).id, 'hasResource'), ...c.w.out(tgt(c).id, 'storesIn')];
      return { ops: [...parts.map((p) => drop(p.id)), drop(tgt(c).id)], summary: `에이전트 ${tgt(c).title} · 자원 ${parts.length}개 삭제` };
    },
    menu: MENU.AG, api: 'DELETE /api/admin/agentflow/delete/{workflow_id}', via: 'admin',
  },
  {
    id: 'agent.key.rotate', area: 'agent', types: ['Agent'], label: '배포 키 재발급', confirm: 'danger', recordOnly: true, when: (c) => exposuresOf(c).length > 0,
    confirmText: (c) => `${tgt(c).title}의 배포 키를 재발급하면 이전 키로는 호출할 수 없습니다.`,
    build: () => ({ ops: [], summary: NO_CHANGE }),
    menu: MENU.AG, api: 'POST /api/agentflow/deploy/key-by-id/{workflow_id}/rotate', via: 'admin',
  },
  {
    id: 'agent.expose.stop', area: 'agent', types: ['Agent'], label: '외부 노출 중지', confirm: 'plain', when: (c) => exposuresOf(c).length > 0,
    fields: (c) => (exposuresOf(c).length > 1 ? [{ key: 'path', label: '경로', kind: 'select', required: true, options: (x) => Object.fromEntries(exposuresOf(x).map((e) => [e.id, e.title])) }] : []),
    confirmText: (c) => `${tgt(c).title}의 외부 노출 경로 연결을 중지합니다.`,
    build: (v, c) => {
      const path = str(v.path) || exposuresOf(c)[0]?.id || '';
      return { ops: [del('exposes', path, tgt(c).id)], summary: `외부 노출 경로 ${c.w.get(path)?.title ?? path} 중지` };
    },
    menu: MENU.AG, api: 'POST /api/agentflow/deploy/status/{workflow_id}', via: 'admin',
  },
  choose('app.share.set', 'agent', 'AgentApp', 'audience', '공유 범위 변경', {
    menu: MENU.AG, api: `POST ${APP_API}/share`, via: 'admin',
    action: (v, c) => ((AUDIENCE_RANK[str(v.audience)] ?? 0) > (AUDIENCE_RANK[str(c.target?.props.audience)] ?? 0) ? 'app.share' : undefined),
  }, {
    validate: (v, c) => {
      const s = c.w.setting('SHARE_PUBLIC_AUDIENCE');
      return v.audience === 'public' && s && s.props.exists !== false && s.props.value === 'blocked' ? '누구나 범위가 차단되어 있어 공유 범위를 변경하지 못했습니다. XGEN 사용자 범위를 선택해 주세요.' : null;
    },
  }),
  {
    id: 'app.api.set', area: 'agent', types: ['AgentApp'], label: (c) => (c.target?.props.apiStage === 'open' ? 'API 중지' : 'API 열기'), confirm: 'plain',
    disabled: (c) => (c.target?.props.apiStage === 'pending' ? '결재 진행 중' : null),
    confirmText: (c) => (c.target?.props.apiStage === 'open' ? `${tgt(c).title}의 API 를 중지합니다.` : `${tgt(c).title}의 API 를 엽니다.`),
    build: (_v, c) => {
      const next = tgt(c).props.apiStage === 'open' ? 'stopped' : 'open';
      return { ops: [set(tgt(c).id, 'apiStage', next)], summary: `API 단계 ${fmtValue('AgentApp', 'apiStage', tgt(c).props.apiStage ?? 'none')} → ${fmtValue('AgentApp', 'apiStage', next)}` };
    },
    action: (_v, c) => (c.target?.props.apiStage === 'open' ? undefined : c.target?.props.apiStage === 'stopped' ? 'app.api_redeploy' : 'app.api_deploy'),
    menu: MENU.AG, api: `POST ${APP_API}/deploy · DELETE ${APP_API}/deploy`, via: 'admin',
  },
  {
    id: 'app.key.rotate', area: 'agent', types: ['AgentApp'], label: '앱 키 재발급', confirm: 'danger', recordOnly: true, when: (c) => c.target?.props.apiStage === 'open',
    confirmText: (c) => `${tgt(c).title}의 앱 키를 재발급하면 이전 키로는 호출할 수 없습니다.`,
    build: () => ({ ops: [], summary: NO_CHANGE }),
    menu: MENU.AG, api: `POST ${APP_API}/deploy/key/rotate`, via: 'admin',
  },
  {
    id: 'job.delete', area: 'agent', types: ['Schedule'], label: '예약 작업 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}을(를) 삭제합니다.`,
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `예약 작업 ${tgt(c).title} 삭제` }),
    menu: `${MENU.AG}(작업 탭)`, api: 'DELETE /api/agentflow/geny-tasks/{workflow_id}/job/{session_id}', via: 'admin',
  },

  // 1.9 자산
  register('asset.register.db', 'DbConnection', 'db', 'DB 연결 등록', [
    nameField, ownerField(true), { key: 'dbType', label: '종류', kind: 'text' },
    { key: 'access', label: '접근', kind: 'select', options: optionsOf('DbConnection', 'access'), required: true, initial: () => 'read_only' },
    { key: 'rowCap', label: '행 수 상한', kind: 'number', unit: '행', initial: () => 1000 },
  ], (v) => ({ dbType: str(v.dbType), access: str(v.access), ...(str(v.rowCap) !== '' ? { rowCap: num(v.rowCap) } : {}) }), () => ['db.create', 'db.share'],
  { menu: MENU.DB, api: 'POST /api/admin/database-connection/', via: 'admin', action: 'db.create' }, 'db'),
  register('asset.register.api', 'ApiTool', 'api', 'API 도구 등록', [nameField, { key: 'host', label: '대상', kind: 'text' }, ownerField(false)],
    (v) => ({ host: str(v.host), approvedOnly: false, registeredBy: 'admin' }), () => ['api.register'],
    { menu: ASSET_MENU.ApiTool, api: 'POST /api/tools/storage/save', via: 'admin', action: 'api.register' }),
  register('asset.register.mcp', 'McpServer', 'mcp', 'MCP 서버 등록', [
    nameField, ownerField(true), { key: 'location', label: '실행 위치', kind: 'select', options: optionsOf('McpServer', 'location'), required: true, initial: () => 'server' },
  ], (v) => ({ location: str(v.location), catalog: 'none', ...(v.location === 'server' ? { hostSecrets: true, hostAuth: false } : {}) }), () => ['mcp.connect'],
  { menu: MENU.MCP, api: 'POST /api/mcp/sessions', via: 'admin', action: 'mcp.connect' }, 'mcp'),
  register('asset.register.ssh', 'SshServer', 'ssh', 'SSH 서버 등록', [nameField, { key: 'host', label: '대상', kind: 'text' }],
    (v) => ({ registeredBy: 'admin', host: str(v.host) }), () => ['ssh.register'], { menu: SSH_MENU, api: '관리자 등록 API 없음', via: 'none', action: 'ssh.register' }, 'ssh'),
  register('asset.register.collection', 'Collection', 'kb', '지식 컬렉션 생성', [nameField, ownerField(true)],
    () => ({ docs: 0, piiCheck: false }), () => ['collection.create', 'collection.upload'], { menu: MENU.KB, api: 'POST /api/retrieval/collections', via: 'admin', action: 'collection.create' }, 'collection'),
  register('asset.register.model', 'LlmModel', 'llm', '모델 등록', [
    { key: 'provider', label: '제공사', kind: 'text', required: true }, { key: 'modelId', label: '모델 id', kind: 'text', required: true },
    { key: 'network', label: '내부 · 외부', kind: 'select', options: optionsOf('LlmModel', 'network'), required: true, initial: () => 'closed' },
  ], (v) => ({ provider: str(v.provider), modelId: str(v.modelId), network: str(v.network), catalog: 'enabled', roleScope: 'all' }), (v) => (v.network === 'external' ? ['model.change'] : []),
  { menu: `${MENU.LLM}(카탈로그)`, api: 'POST /api/admin/llm-catalog/register', via: 'admin', action: 'model.change' }, 'model', (v) => `${str(v.provider)} · ${str(v.modelId)}`),
  addLinks('asset.share.add', 'asset', ['DbConnection', 'McpServer', 'Collection'], 'sharedWith', '공유 대상 추가', { label: '공유 대상', pickTypes: shareTypes }, {
    menu: assetMenu, api: (c) => SHARE_API[tgt(c).type] ?? '확인 필요', via: 'admin', action: (_v, c) => (c.target?.type === 'DbConnection' ? 'db.share' : undefined),
  }),
  removeLinks('asset.share.remove', 'asset', ['DbConnection', 'McpServer', 'Collection'], 'sharedWith', '공유 대상 제거', '공유 대상', { menu: assetMenu, api: (c) => SHARE_API[tgt(c).type] ?? '확인 필요', via: 'admin' }),
  {
    id: 'asset.stop', area: 'asset', types: ASSET_TYPES, label: '사용 중지', confirm: 'danger', when: (c) => usersOf(c).length > 0,
    confirmText: (c) => `${tgt(c).title}을(를) 쓰는 에이전트 ${usersOf(c).length}개의 사용을 중지합니다.`,
    build: (_v, c) => ({ ops: usersOf(c).map((a) => del('uses', a.id, tgt(c).id)), summary: `사용 에이전트 ${usersOf(c).length}개 → 0개` }),
    menu: assetMenu, api: (c) => STOP_API[tgt(c).type] ?? '중지 기능 없음', via: (_v, c) => (c.target && STOP_API[c.target.type] ? 'admin' : 'none'),
  },
  {
    id: 'asset.delete', area: 'asset', types: [...ASSET_TYPES, 'LlmModel'], label: '삭제', confirm: 'danger',
    confirmText: (c) => `${OT[tgt(c).type].label} ${tgt(c).title}을(를) 삭제합니다.`,
    validate: (_v, c) => (usersOf(c).length ? `사용 중인 에이전트가 ${usersOf(c).length}개 있어 삭제하지 못했습니다. 사용 중지 후 다시 시도해 주세요.` : null),
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `${OT[tgt(c).type].label} ${tgt(c).title} 삭제` }),
    menu: assetMenu, api: (c) => DELETE_API[tgt(c).type] ?? '확인 필요', via: 'admin',
  },
  {
    id: 'asset.classify', area: 'asset', types: [...ASSET_TYPES, 'LlmModel'], label: '데이터 분류 지정', when: (c) => c.w.ofType('DataCategory').length > 0,
    fields: [{ key: 'categories', label: '분류', kind: 'picks', pickTypes: ['DataCategory'], initial: (c) => c.w.out(tgt(c).id, 'classifiedAs').map((o) => o.id) }],
    build: (v, c) => ({ ops: [del('classifiedAs', tgt(c).id), ...list(v.categories).map((x) => add('classifiedAs', tgt(c).id, x))], summary: `데이터 분류 ${titles(c.w, list(v.categories)) || '없음'}` }),
    menu: '데이터 분류 관리', api: '확인 필요', via: 'admin',
  },
  {
    id: 'model.toggle', area: 'asset', types: ['LlmModel'], label: (c) => (c.target?.props.catalog === 'enabled' ? '모델 끄기' : '모델 켜기'),
    when: (c) => c.target?.props.catalog === 'enabled' || c.target?.props.catalog === 'disabled',
    confirm: (c) => (c.target?.props.catalog === 'enabled' ? 'plain' : null),
    confirmText: (c) => `${tgt(c).title}을(를) 끕니다. 이 모델을 쓰는 Geny 는 ${usersOf(c).length}개입니다.`,
    build: (_v, c) => {
      const next = tgt(c).props.catalog === 'enabled' ? 'disabled' : 'enabled';
      return { ops: [set(tgt(c).id, 'catalog', next)], summary: `카탈로그 ${fmtValue('LlmModel', 'catalog', tgt(c).props.catalog)} → ${fmtValue('LlmModel', 'catalog', next)}` };
    },
    action: 'model.change', menu: `${MENU.LLM}(카탈로그)`, api: MODEL_API, via: 'admin',
  },
  {
    id: 'model.roleScope', area: 'asset', types: ['LlmModel'], label: '허용 역할 변경',
    fields: [
      { key: 'scope', label: '허용 역할', kind: 'select', options: optionsOf('LlmModel', 'roleScope'), required: true, initial: (c) => str(c.target?.props.roleScope) || 'all' },
      { key: 'roles', label: '역할', kind: 'picks', pickTypes: ['Role'], required: true, showIf: (v) => v.scope === 'roles', initial: (c) => c.w.in(tgt(c).id, 'allowsModel').map((o) => o.id) },
    ],
    build: (v, c) => {
      const id = tgt(c).id;
      const next = v.scope === 'roles' ? list(v.roles) : [];
      const cur = c.w.in(id, 'allowsModel').map((r) => r.id);
      return {
        ops: [set(id, 'roleScope', str(v.scope)), ...cur.filter((r) => !next.includes(r)).map((r) => del('allowsModel', r, id)), ...next.filter((r) => !cur.includes(r)).map((r) => add('allowsModel', r, id))],
        summary: `허용 역할 ${fmtValue('LlmModel', 'roleScope', tgt(c).props.roleScope)} → ${fmtValue('LlmModel', 'roleScope', str(v.scope))}${next.length ? ` · ${titles(c.w, next)}` : ''}`,
      };
    },
    action: (v, c) => ((SCOPE_RANK[str(v.scope)] ?? 0) > (SCOPE_RANK[str(c.target?.props.roleScope)] ?? 2) ? 'model.change' : undefined),
    menu: `${MENU.LLM}(카탈로그)`, api: `${MODEL_API}(role_allowlist)`, via: 'admin',
  },
  {
    id: 'model.reassign', area: 'asset', types: ['LlmModel'], label: '모델 일괄 재지정', confirm: 'plain', when: (c) => usersOf(c).length > 0,
    fields: [{ key: 'model', label: '새 모델', kind: 'pick', pickTypes: ['LlmModel'], required: true, pickFilter: (o, c) => o.id !== tgt(c).id }],
    confirmText: (c) => `${tgt(c).title}을(를) 쓰는 에이전트 ${usersOf(c).length}개의 모델을 변경합니다.`,
    build: (v, c) => ({
      ops: usersOf(c).flatMap((a) => [del('uses', a.id, tgt(c).id), add('uses', a.id, str(v.model))]),
      summary: `에이전트 ${usersOf(c).length}개 · 모델 ${tgt(c).title} → ${c.w.get(str(v.model))?.title ?? str(v.model)}`,
    }),
    action: 'model.change', menu: `${MENU.LLM}(카탈로그, 미할당)`, api: 'POST /api/admin/llm-catalog/reassign-model', via: 'admin',
  },

  // 1.10 통제 정책 · 운영 설정
  {
    id: 'setting.value', area: 'policy', types: ['Setting'], label: (c) => (c.target?.props.exists === false ? '통제 추가' : '값 변경'),
    when: (c) => !NAMED_SETTINGS.has(str(c.target?.props.key)),
    fields: (c) => {
      const o = tgt(c);
      const key = str(o.props.key);
      const kind = settingKind(c);
      const cur = str(o.props.value);
      const label = o.title;
      if (kind === 'number') return [{ key: 'value', label, kind: 'number', unit: SETTING_UNIT[key], required: true, hint: SETTING_HINT[key], initial: () => (cur !== '' && Number.isFinite(Number(cur)) ? Number(cur) : null) }];
      if (kind === 'text') return [{ key: 'value', label, kind: 'text', initial: () => cur }];
      const values = kind.includes(cur) ? kind : [cur, ...kind];
      return [{ key: 'value', label, kind: 'select', required: true, options: Object.fromEntries(values.map((x) => [x, fmtSetting(x, key)])), initial: () => (o.props.exists === false ? kind[kind.length - 1] : cur) }];
    },
    build: (v, c) => {
      const o = tgt(c);
      const key = str(o.props.key);
      const kind = settingKind(c);
      const next = settingNext(v, c);
      const runner = RUNNER_PROP[key] ? c.w.ofType('Sandbox')[0] : undefined;
      return {
        ops: [
          set(o.id, 'value', next),
          ...(o.props.exists === false ? [set(o.id, 'exists', true)] : []),
          ...(o.props.failOpen === true && Array.isArray(kind) && next === kind[kind.length - 1] ? [set(o.id, 'failOpen', false)] : []),
          ...(runner ? [set(runner.id, RUNNER_PROP[key], next)] : []),
        ],
        summary: `${o.props.exists === false ? '제품에 없음 → ' : `${fmtSetting(o.props.value, key)} → `}${fmtSetting(next, key)}`,
      };
    },
    action: (v, c) => settingAction(str(c.target?.props.key), c.target?.props.value, settingNext(v, c)),
    menu: (c) => settingRef(tgt(c)).menu, api: (c) => settingRef(tgt(c)).api, via: (_v, c) => settingRef(tgt(c)).via,
  },
  toggle('policy.toggle', 'policy', 'ControlPolicy', 'enabled', ['정책 사용', '정책 사용 중지'], { menu: (c) => policyRef(c.target).menu, api: (c) => policyRef(c.target).api, via: 'admin' }, {
    when: exists, confirm: (c) => (c.target?.props.enabled === true ? 'plain' : null), confirmText: (c) => `${tgt(c).title}의 사용을 중지합니다.`,
  }),
  {
    id: 'policy.points', area: 'policy', types: ['ControlPolicy'], label: '적용 지점 변경',
    fields: [{ key: 'points', label: '적용 지점', kind: 'multi', options: optionsOf('ControlPolicy', 'points'), initial: (c) => list(c.target?.props.points) }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'points', list(v.points))], summary: `적용 지점 ${fmtValue('ControlPolicy', 'points', tgt(c).props.points)} → ${fmtValue('ControlPolicy', 'points', list(v.points))}` }),
    menu: (c) => policyRef(c.target).menu, api: (c) => policyRef(c.target).api,
    via: (v, c) => (!hasPolicyApi(c) || list(v.points).some((p) => NEW_POINTS.includes(p) && !list(c.target?.props.points).includes(p)) ? 'none' : 'admin'),
  },
  toggle('policy.failOpen', 'policy', 'ControlPolicy', 'failOpen', ['실패한 경우 통과', '실패한 경우 막기'], {
    menu: (c) => policyRef(c.target).menu, api: (c) => (c.target?.props.policyType === 'guarder' ? policyRef(c.target).api : '실패한 경우의 동작 설정 없음'), via: (_v, c) => (c.target?.props.policyType === 'guarder' ? 'admin' : 'none'),
  }, {
    confirm: (c) => (c.target?.props.failOpen === true ? null : 'plain'), confirmText: (c) => `${tgt(c).title}이(가) 판단하지 못한 경우 막지 않고 통과합니다.`,
  }),
  toggle('policy.onGeny', 'policy', 'ControlPolicy', 'onGeny', ['Geny 실행 적용', 'Geny 실행 제외'], { menu: MENU.CP, api: 'Geny 실행 적용 설정 없음', via: 'none' }),
  addLinks('policy.apply.add', 'policy', ['ControlPolicy'], 'appliesTo', '적용 에이전트 추가', { label: '에이전트', pickTypes: ['Agent'] }, {
    menu: MENU.CP, api: (c) => (hasPolicyApi(c) ? 'POST /api/admin/governance/agentflow-approval/policy-masking/{policy_type}/{policy_id}/agents/{workflow_id}' : '대응 API 없음'), via: (_v, c) => (hasPolicyApi(c) ? 'admin' : 'none'),
  }),
  removeLinks('policy.apply.remove', 'policy', ['ControlPolicy'], 'appliesTo', '적용 에이전트 제외', '에이전트', {
    menu: MENU.CP, api: (c) => (hasPolicyApi(c) ? 'PUT /api/admin/governance/agentflow-approval/policy-masking/{policy_type}/{policy_id}/targets' : '대응 API 없음'), via: (_v, c) => (hasPolicyApi(c) ? 'admin' : 'none'),
  }),
  {
    id: 'policy.add', area: 'policy', types: ['ControlPolicy'], label: '통제 정책 추가', when: (c) => c.target?.props.exists === false,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'exists', true), set(tgt(c).id, 'enabled', true)], summary: '제품에 없음 → 사용' }),
    menu: MENU.CP, api: '제품에 없는 통제 정책', via: 'none',
  },

  // 1.11 금융권 요구
  {
    id: 'agent.scope', area: 'fin', types: ['Agent'], label: '용도 구분 변경', when: isOriginal,
    fields: [{ key: 'usageScope', label: '용도 구분', kind: 'select', options: optionsOf('Agent', 'usageScope'), required: true, initial: (c) => str(c.target?.props.usageScope) || 'none', hint: '개인형은 소유자만 사용하는 에이전트입니다.' }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'usageScope', str(v.usageScope))], summary: `용도 구분 ${fmtValue('Agent', 'usageScope', tgt(c).props.usageScope ?? 'none')} → ${fmtValue('Agent', 'usageScope', str(v.usageScope))}` }),
    menu: '용도 구분 항목 없음', api: '대응 API 없음', via: 'none',
  },
  {
    id: 'env.promote.request', area: 'fin', types: ['Agent', 'AgentApp', 'McpServer', 'ApiTool'], label: '운영 환경 반입 요청', recordOnly: true,
    when: (c) => c.target?.type !== 'Agent' || c.target.props.stage === 'deployed',
    fields: [{ key: 'reason', label: '사유', kind: 'text' }],
    build: (v) => ({ ops: [], summary: `운영 환경 반입 요청${str(v.reason) ? ` · ${str(v.reason)}` : ''} · ${NO_CHANGE}` }),
    action: 'env.promote', menu: '반입 기능 없음', api: '반입 기능 없음', via: 'none',
  },

  // 1.12 인프라(배포 값. 여기서는 로컬에만 적용해 판정을 다시 계산한다)
  {
    id: 'infra.netpolicy', area: 'infra', types: ['Workload'], label: '네트워크 정책 설정',
    fields: [
      { key: 'ingress', label: '들어오는 통신 제한', kind: 'bool', initial: (c) => c.target?.props.ingressPolicy === true },
      { key: 'egress', label: '나가는 통신 제한', kind: 'bool', initial: (c) => c.target?.props.egressPolicy === true },
    ],
    build: (v, c, newId) => {
      const o = tgt(c);
      const next = { ingress: v.ingress === true, egress: v.egress === true };
      const ops: Op[] = [set(o.id, 'ingressPolicy', next.ingress), set(o.id, 'egressPolicy', next.egress)];
      // 이 워크로드를 고르는 정책이 아직 없으면 정책을 하나 만든다
      if ((next.ingress || next.egress) && !c.w.in(o.id, 'protects').length) {
        const id = newId('np');
        ops.push(make(id, 'NetPolicy', `${o.title} 통신 제한`, { namespace: str(o.props.namespace), kind: 'NetworkPolicy', ingress: next.ingress, egress: next.egress, rules: Number(next.ingress) + Number(next.egress) }), add('protects', id, o.id));
      }
      return { ops, summary: `들어오는 통신 제한 ${yn(o.props.ingressPolicy === true)} → ${yn(next.ingress)} · 나가는 통신 제한 ${yn(o.props.egressPolicy === true)} → ${yn(next.egress)}` };
    },
    menu: MENU.INF, api: 'NetworkPolicy 선언', via: 'deploy',
  },
  toggle('infra.image.pin', 'infra', 'Workload', 'imagePinned', ['이미지 버전 고정', '이미지 버전 고정 해제'], { menu: MENU.INF, api: '이미지 태그 값', via: 'deploy' }, { when: (c) => c.target?.props.kind !== 'WorkerPod' }),
  toggle('infra.secure', 'infra', 'Workload', 'secured', ['실행 권한 제한 켜기', '실행 권한 제한 끄기'], { menu: MENU.INF, api: 'securityContext 값', via: 'deploy' }, { when: (c) => c.target?.props.kind !== 'WorkerPod' }),
  choose('infra.hostAccess', 'infra', 'Workload', 'hostAccess', '서버 접근 변경', { menu: MENU.INF, api: '볼륨 · 권한 값', via: 'deploy' }, { when: (c) => c.target?.props.hostAccess !== undefined && c.target.props.hostAccess !== 'none' }),
  {
    id: 'infra.secret.move', area: 'infra', types: ['Workload'], label: '비밀값 저장소로 이전', confirm: 'plain',
    when: (c) => list(c.target?.props.secretKeys).length > 0,
    confirmText: (c) => `${tgt(c).title}의 평문 설정에 든 비밀값 ${list(tgt(c).props.secretKeys).length}종을 비밀값 저장소로 옮깁니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'secretKeys', [])], summary: `평문 설정의 비밀값 ${list(tgt(c).props.secretKeys).length}종 → 없음` }),
    menu: MENU.INF, api: 'Secret 선언 · 값 교체', via: 'deploy',
  },
  toggle('infra.entry.open', 'infra', 'NetEntry', 'open', ['진입점 열기', '진입점 닫기'], { menu: MENU.INF, api: 'Service · Gateway 선언', via: 'deploy' }, {
    confirm: (c) => (c.target?.props.open !== false ? 'danger' : null), confirmText: (c) => `${tgt(c).title}${josa(tgt(c).title, '을', '를')} 닫습니다. 이 길로 들어오는 접속이 끊깁니다.`,
  }),
  toggle('infra.entry.tls', 'infra', 'NetEntry', 'tls', ['암호화(TLS) 켜기', '암호화(TLS) 끄기'], { menu: MENU.INF, api: 'Gateway 선언', via: 'deploy' }, { when: (c) => c.target?.props.kind === 'gateway' }),
  toggle('infra.serving.active', 'infra', 'ModelServing', 'active', ['서빙 사용', '서빙 사용 중지'], { menu: MENU.LLM, api: (c) => (c.target?.props.origin === 'catalog' ? MODEL_API : 'PUT /api/config/persistent/{제공사 설정}'), via: 'admin' }, {
    when: (c) => c.target?.props.origin === 'config' || c.target?.props.origin === 'catalog',
    confirm: (c) => (c.target?.props.active === true ? 'plain' : null), confirmText: (c) => `${tgt(c).title}의 사용을 중지합니다.`,
  }),
  choose('infra.serving.location', 'infra', 'ModelServing', 'location', '서빙 위치 변경', { menu: MENU.LLM, api: (c) => (c.target?.props.origin === 'catalog' ? MODEL_API : 'PUT /api/config/persistent/{제공사 설정}'), via: 'admin' }, {
    when: (c) => c.target?.props.origin === 'config' || c.target?.props.origin === 'catalog',
  }),
  {
    id: 'infra.serving.align', area: 'infra', types: ['ModelServing'], label: '설정 · 카탈로그 주소 맞춤',
    when: (c) => c.target?.props.addressMatch === false,
    build: (_v, c) => {
      // 같은 모델을 가리키는 설정 · 카탈로그 주소를 함께 맞춘다
      const pair = c.w.ofType('ModelServing').filter((x) => x.props.addressMatch === false && x.props.modelId === tgt(c).props.modelId);
      return { ops: pair.map((x) => set(x.id, 'addressMatch', true)), summary: `${str(tgt(c).props.modelId)} 설정 · 카탈로그 주소 일치 아니요 → 예` };
    },
    menu: MENU.LLM, api: MODEL_API, via: 'admin',
  },
  {
    id: 'infra.serving.reload', area: 'infra', types: ['ModelServing'], label: '모델 적재 주소 정정',
    when: (c) => c.target?.props.loaded === 'no' || c.target?.props.loaded === 'other',
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'loaded', 'yes'), ...(c.w.out(tgt(c).id, 'answeredBy').length ? [del('answeredBy', tgt(c).id)] : [])], summary: `모델 적재 ${fmtValue('ModelServing', 'loaded', tgt(c).props.loaded)} → ${fmtValue('ModelServing', 'loaded', 'yes')}` }),
    menu: MENU.LLM, api: MODEL_API, via: 'admin',
  },
  {
    id: 'infra.app.sync', area: 'infra', types: ['DeployApp'], label: '저장소 상태로 동기화', confirm: 'plain',
    when: (c) => c.target?.props.sync === 'OutOfSync',
    confirmText: (c) => `${tgt(c).title}${josa(tgt(c).title, '을', '를')} 배포 저장소의 선언 상태로 맞춥니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'sync', 'Synced'), set(tgt(c).id, 'drift', 0)], summary: `동기화 상태 ${fmtValue('DeployApp', 'sync', 'OutOfSync')} → ${fmtValue('DeployApp', 'sync', 'Synced')}` }),
    menu: '배포 도구', api: '동기화(운영자 실행)', via: 'deploy',
  },
  toggle('infra.app.autosync', 'infra', 'DeployApp', 'autoSync', ['자동 동기화 켜기', '자동 동기화 끄기'], { menu: '배포 도구', api: 'Application 동기화 정책', via: 'deploy' }),
  {
    id: 'infra.node.alert', area: 'infra', types: ['InfraNode'], label: '용량 경고 기준 변경',
    fields: [{ key: 'alertPct', label: '용량 경고 기준', kind: 'number', unit: '%', required: true, initial: (c) => (typeof c.target?.props.alertPct === 'number' ? c.target.props.alertPct : NEAR_PCT), hint: '요청률 · 사용률이 이 값 이상인 경우 임박으로 판정합니다.' }],
    validate: (v) => (Number.isInteger(num(v.alertPct)) && num(v.alertPct) >= 1 && num(v.alertPct) <= 100 ? null : '기준 값이 올바르지 않아 변경하지 못했습니다. 1 이상 100 이하의 정수를 입력해 주세요.'),
    build: (v, c) => ({ ops: [set(tgt(c).id, 'alertPct', num(v.alertPct))], summary: `용량 경고 기준 ${tgt(c).props.alertPct ?? NEAR_PCT}% → ${num(v.alertPct)}%` }),
    menu: '관측 도구 알림 규칙', api: '알림 규칙 값', via: 'deploy',
  },
  toggle('infra.volume.public', 'infra', 'Volume', 'publicEndpoint', ['공인 주소 설정', '공인 주소 해제'], { menu: MENU.INF, api: '저장소 공인 주소 값', via: 'deploy' }, { when: (c) => c.target?.props.kind === 'object' }),
];

const OP_BY_ID = new Map(OPS.map((d) => [d.id, d]));
export const opById = (id: string): OpDef | undefined => OP_BY_ID.get(id);

/** 이 조작을 이 대상에 낼 수 있는가(대상 타입과 조건). */
export function applies(def: OpDef, ctx: OpCtx): boolean {
  if (def.types.includes('*')) return true;
  return !!ctx.target && def.types.includes(ctx.target.type) && (!def.when || def.when(ctx));
}

/** 제품 화면 계약의 쓰기 API 하나(build-live 가 화면별로 모아 데이터에 싣는다). */
export interface ContractAction {
  id: string;
  label: string;
  method: string;
  path: string;
  /** toggle · choice · text · none (요소 역할에서) */
  input: string;
  risky: boolean;
  /** 이 조작이 다루는 종류(경로가 그 종류의 원본 API 와 같은 자원). 비면 화면 전체 조작 */
  types: string[];
}

/** 경로 변수 자리에 대상의 제품 쪽 키(속성 「키」, 없으면 id 의 접두 뒤)를 채운다. 보여 주기만 한다. */
const fillPath = (path: string, o: Obj | null) => {
  const key = o ? String(o.props.key ?? o.id.replace(/^[^-]+-/, '')) : '';
  let done = false;
  return path.replace(/\$?\{[^}]+\}|:[A-Za-z_]+/g, (m) => (o && !done ? ((done = true), key) : m));
};

/**
 * 제품 화면 계약의 쓰기 API 를 조작으로 등록한다(같은 id 는 한 번만). 제품에는 보내지 않는다(모의):
 * 대상에 조작 이름과 같은 이름의 속성이 있으면 그 값을 로컬 변경으로 바꾸고, 없으면 기록만 남긴다.
 */
export function registerContractOps(menus: { menu: string; types?: string[]; primary?: string[]; actions?: ContractAction[] }[] = []): void {
  // 손 조작의 메뉴 힌트를 지금 제품 메뉴 이름으로(관리 화면 창의 「이 화면의 조작」 · 대응 메뉴 표시가 실제 메뉴와 맞게)
  if (menus.length) {
    LIVE_MENUS = menus;
    OPS.forEach((d) => {
      if (d.area === 'screen') return;
      const ts = d.types.filter((t) => t !== '*');
      if (typeof d.menu === 'string') d.menu = liveMenu(d.menu, ts);
      else if (!LIVE_WRAPPED.has(d.menu)) {
        // 데이터를 다시 읽을 때마다 감싸지 않게 한 번만
        const f = d.menu;
        const g = (ctx: OpCtx) => liveMenu(f(ctx), ctx.target ? [ctx.target.type] : ts);
        LIVE_WRAPPED.add(g);
        d.menu = g;
      }
    });
  }
  // 손 조작이 이미 부르는 API(메서드 + 경로, 경로 변수 이름 · 쿼리 · 덧말은 보지 않음) → 그 조작이 다루는 종류.
  // 한 조작이 API 를 여럿 부르면 「 · 」 로 이어 적는다
  const apiKey = (x: string) => x.trim().replace(/\([^)]*\)/g, '').replace(/\?.*$/, '').replace(/\$?\{[^}]*\}|:\w+/g, '{}').replace(/\/+$/, '');
  const covered = new Map<string, Set<string>>();
  // 대상에 따라 API 가 정해지는 손 조작(설정 키마다 경로가 다른 「값 변경」 등)은 속성 값을 자리표시({속성})로 둔 대상으로 펼쳐 본다
  const placeholder = (type: string) => ({ id: '{id}', type, title: '{title}', props: new Proxy({}, { get: (_, k) => (typeof k === 'string' ? `{${k}}` : undefined) }) }) as unknown as Obj;
  const apisOf = (d: OpDef, t: string): string[] => {
    let api: string | undefined;
    try {
      api = typeof d.api === 'string' ? d.api : d.api({ w: null as unknown as World, target: placeholder(t), actor: null });
    } catch {
      api = undefined;
    }
    return typeof api === 'string' ? api.split(' · ').filter((x) => /^[A-Z]+ \//.test(x.trim())).map(apiKey) : [];
  };
  const hand = OPS.filter((d) => d.area !== 'screen');
  hand.forEach((d) => d.types.forEach((t) => apisOf(d, t).forEach((k) => covered.set(k, new Set([...(covered.get(k) ?? []), t])))));
  // 손 조작의 제품 화면(탭): 그 API 를 화면 계약의 어느 관리 화면이 부르는가. 여러 화면이면 메뉴 힌트와 같은 화면 → 그 종류의 대표 화면 → 처음 화면.
  // 대상마다 화면이 다른 조작(설정 키마다 자기 화면)은 대상의 화면이 탭이다. 어느 화면도 부르지 않으면 제품 화면에 없는 조치(null)
  if (menus.length) {
    const screensOf = new Map<string, typeof menus>();
    menus.forEach((m) => (m.actions ?? []).forEach((a) => {
      const k = apiKey(`${a.method} ${a.path}`);
      if (!(screensOf.get(k) ?? []).includes(m)) screensOf.set(k, [...(screensOf.get(k) ?? []), m]);
    }));
    hand.forEach((d) => {
      const ts = d.types.filter((t) => t !== '*');
      const hits = [...new Set((ts.length ? ts : ['*']).flatMap((t) => apisOf(d, t)).flatMap((k) => screensOf.get(k) ?? []))];
      if (!hits.length) d.tab = null;
      else if (typeof d.menu === 'function') d.tab = d.menu;
      else {
        const pick = hits.find((m) => m.menu === d.menu) ?? hits.find((m) => ts.some((t) => m.primary?.includes(t))) ?? hits[0];
        d.tab = pick.menu;
        d.menu = pick.menu;
      }
    });
  }
  for (const m of menus) {
    for (let a of m.actions ?? []) {
      if (OPS.some((d) => d.id === a.id)) continue;
      // 같은 API 를 손 조작이 같은 종류에 이미 내면 그 종류에서는 뺀다(같은 일을 두 이름으로 내지 않는다). 다 빠지면 싣지 않는다
      const done = covered.get(apiKey(`${a.method} ${a.path}`));
      // 화면 조작(줄에 묶이지 않은 것)은 그 화면의 단추라 남긴다
      if (done && a.types.length) {
        a = { ...a, types: a.types.filter((t) => !done.has(t)) };
        if (!a.types.length) continue;
      }
      // 이 조작이 바꿀 수 있는 속성: 다루는 종류에 조작 이름과 같은 이름의 속성
      const propOf = (type: string) => OT[type]?.props.find((p) => !p.readonly && p.label === a.label && (a.input !== 'toggle' || p.type === 'bool'));
      const changes = a.types.some((t) => !!propOf(t));
      const fields: Field[] = a.input === 'toggle' ? [{ key: 'value', label: a.label, kind: 'bool', required: true }]
        : a.input === 'none' ? [] : [{ key: 'value', label: a.label, kind: 'text', required: true }];
      const def: OpDef = {
        id: a.id, area: 'screen', types: a.types.length ? a.types : ['*'], label: a.label, fields,
        confirm: a.risky ? 'danger' : 'plain',
        confirmText: () => '제품에는 보내지 않고 이 화면에만 모의로 남깁니다.',
        build: (v, ctx) => {
          const o = ctx.target;
          const p = o ? propOf(o.type) : undefined;
          const raw = v.value;
          const value: Val | undefined = p ? (p.type === 'bool' ? raw === true || raw === 'true' : p.type === 'int' ? Number(raw) : String(raw ?? '')) : undefined;
          const shown = raw === undefined ? '' : ` → ${raw === true ? '예' : raw === false ? '아니요' : String(raw)}`;
          return {
            ops: o && p && value !== undefined && !(p.type === 'int' && !Number.isFinite(value as number)) ? [set(o.id, p.key, value)] : [],
            summary: `${a.label}${shown} · ${a.method} ${fillPath(a.path, o ?? null)} (모의, 제품에 보내지 않음)`,
          };
        },
        menu: m.menu, tab: m.menu, api: `${a.method} ${a.path}`, via: 'admin', recordOnly: !changes,
      };
      OPS.push(def);
      OP_BY_ID.set(def.id, def);
    }
  }
}

/** 조작의 제품 화면(탭). null 은 제품 화면에 없는 조치, undefined 는 화면 계약을 모름(제품 예시 데이터). */
export function tabOf(d: OpDef, ctx: OpCtx): string | null | undefined {
  return typeof d.tab === 'function' ? d.tab(ctx) : d.tab;
}

export const NO_TAB = '제품 화면에 없는 조치';

/** 조작을 제품 화면(탭)별로 묶는다: 지금 보는 화면(here) 먼저, 그다음 제품 메뉴 순서, 제품 화면에 없는 조치는 맨 뒤(섞지 않는다).
 *  title 은 화면 이름(메뉴의 마지막 마디), menu 는 메뉴 전체. 화면 계약을 모르면 묶지 않고 한 묶음 */
export function opGroups(defs: OpDef[], ctxOf: (d: OpDef) => OpCtx, here?: string | null): { title: string; menu: string | null; defs: OpDef[] }[] {
  const order = new Map(LIVE_MENUS.map((m, i) => [m.menu, i]));
  const by = new Map<string, { title: string; menu: string | null; defs: OpDef[] }>();
  for (const d of defs) {
    const t = tabOf(d, ctxOf(d));
    const k = t === undefined ? '' : t === null ? '\0none' : t;
    if (!by.has(k)) by.set(k, { title: t === undefined ? '' : t === null ? NO_TAB : pageOf(t), menu: t ?? null, defs: [] });
    by.get(k)!.defs.push(d);
  }
  const rank = (k: string) => (k === '\0none' ? 1e9 : k === '' ? -2 : k === here ? -1 : order.get(k) ?? 1e8);
  return [...by.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([, g]) => g);
}

/** 그 Object 에 낼 조작(대상 타입 일치 + 조건). */
export function opsFor(w: World, id: string, actor?: string | null): OpDef[] {
  const target = w.get(id);
  if (!target) return [];
  const ctx: OpCtx = { w, target, actor: actor === undefined ? ownerOf(w, id) : actor };
  return OPS.filter((d) => !d.types.includes('*') && applies(d, ctx));
}

/** 대상 없이 새로 만드는 조작. */
export function opsNew(area?: Area): OpDef[] {
  return OPS.filter((d) => d.types.includes('*') && (!area || d.area === area));
}

/** 타입 → 그 상세에서 바로 여는 새로 만들기 조작 id. */
export const SHORTCUTS: Record<string, string[]> = {
  Person: ['quota.create', 'tool.exception.grant'], Role: ['quota.create', 'role.create'], LlmModel: ['quota.create'], TokenDepth: ['quota.create'],
  Agent: ['tool.exception.grant'], ToolBundle: ['tool.exception.grant'],
  ApprovalLine: ['line.create'], ApprovalForm: ['form.create'],
};
/** 자산 Object Type → 그 자산을 새로 등록하는 조작 id. */
export const REGISTER_BY_TYPE: Record<string, string> = {
  DbConnection: 'asset.register.db', ApiTool: 'asset.register.api', McpServer: 'asset.register.mcp', SshServer: 'asset.register.ssh', Collection: 'asset.register.collection', LlmModel: 'asset.register.model',
};

/** 바로 가기의 미리 채울 값. */
export function presetFor(def: OpDef, target: Obj): Values {
  if (def.id === 'quota.create') {
    if (target.type === 'Person') return { targetType: 'user', targetUser: target.id };
    if (target.type === 'Role') return { targetType: 'role', targetRole: target.id };
    if (target.type === 'LlmModel') return { model: target.id };
    if (target.type === 'TokenDepth' && str(target.props.key) in TARGET_LABEL) return { targetType: str(target.props.key) };
  }
  if (def.id === 'tool.exception.grant') {
    if (target.type === 'Person') return { person: target.id };
    if (target.type === 'Agent') return { agent: target.id };
    if (target.type === 'ToolBundle') return { bundle: target.id };
  }
  return {};
}

const RES_BASE = '/api/agentflow/geny-resources';
/** 자원 종류 key → 건별 Object 가 없어 제품 화면에서만 하는 조작(메뉴 · API 만 보인다). */
export const PRODUCT_ONLY: Record<string, { label: string; menu: string; api: string }[]> = {
  session: [{ label: '세션 종료', menu: `${MENU.RES}(활성 Agent)`, api: `DELETE ${RES_BASE}/agents/{interaction_id}` }],
  workerpod: [{ label: 'Pod 삭제', menu: `${MENU.RES}(샌드박스)`, api: `DELETE ${RES_BASE}/sandboxes/pods/{pod}` }],
  pyenv: [
    { label: '환경 캐시 삭제', menu: `${MENU.RES}(샌드박스)`, api: `DELETE ${RES_BASE}/sandboxes/envs/{env_id}` },
    { label: '환경 캐시 회수', menu: `${MENU.RES}(샌드박스)`, api: `POST ${RES_BASE}/sandboxes/reclaim` },
  ],
  wsversions: [{ label: '작업 공간 회수', menu: `${MENU.RES}(작업 공간)`, api: `POST ${RES_BASE}/workspaces/gc` }],
  memory: [{ label: '기억 노트 추가 · 삭제 · 초기화', menu: `${MENU.AG}(메모리 탭)`, api: 'POST /api/agentflow/geny-memory/{workflow_id}/reset' }],
};

/** 금융권 요구의 대상: 설정 키와 결재 대상 행위 key. */
export const FIN_CONTROLS: { settings: string[]; actions: string[] } = {
  settings: ['AGENT_USAGE_SCOPE', 'XGEN_SHARED_DEFINITION_WRITE_ONLY', 'SHARE_PUBLIC_AUDIENCE', 'XGEN_STORAGE_ENCRYPTION_ENABLED', 'SANDBOX_WORKER_SECRET_REF', 'SANDBOX_INTERNAL_TOKEN', 'RUNNER_UNSAFE_START'],
  actions: ['env.promote', 'chat.share'],
};
