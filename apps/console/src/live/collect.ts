// Collect 단계(제품 안): 관리 콘솔에 로그인한 관리자의 세션으로 제품 관리 API 를 읽기만 해서(GET 만, 쓰기 0회) 어댑터(xgenAdmin.ts)가 받는 원본(AdminRaw)을 만든다.
// 따로 로그인하지 않고, 이름도 가리지 않는다(관리자가 자기 권한으로 읽은 것을 자기 화면에 보인다). 읽기 간격 대신 동시에 보내는 요청 수를 묶는다.
// 비밀값은 원본에도 남기지 않는다: 설정 중 이름이 키 · 토큰 · 비밀번호인 줄, 배포 키, 모델 카탈로그의 접속 키, 정의 속 비밀 칸은 값을 버리고 「있는가」만 남긴다.
// 원본마다 부르는 경로는 이 제품 판에서 아는 경로다. 화면 계약(screens)을 주면 그 원본을 읽는 요소의 경로를 쓰고, 계약을 빠짐없이 읽은 판에 그 요소가 없으면 부르지 않는다(absent).

import type { AdminRaw } from '../adapters/xgenAdmin';

/** GET 한 번. path 는 쿼리 포함. status 0 은 연결 실패 */
export type Get = (path: string) => Promise<{ status: number; body: unknown }>;

export interface ScreenApi {
  method: string;
  path: string;
  /** 그 요소가 부르는 api-client 함수 이름 */
  operation?: string | null;
  action?: string;
  name?: string;
  role?: string;
  views?: string[];
  perms?: string[];
  /** 들어오자마자 보이는 보기(main · 그 탭)의 요소가 부르는가. 창 · 하위 화면 안에서만 부르면 false(고른 항목 값이 있어야 부른다) */
  entry?: boolean;
}

export interface ScreenContract {
  id: string;
  title: string;
  description?: string;
  route?: string;
  scope?: string | null;
  menu?: string[] | null;
  order?: number;
  resource?: string | null;
  rights?: string[];
  apis: ScreenApi[];
  keys?: unknown[];
}

/** 화면 계약 문서(screens.generated.json 과 같은 모양) */
export interface ScreensDoc {
  ref?: string;
  refFrom?: string;
  label?: string;
  head?: string;
  at?: string;
  /** contracts: 계약 판 · code: 코드에서 뽑은 판 */
  source?: string;
  keysRead?: boolean;
  screens: ScreenContract[];
  places?: Record<string, { scope?: string | null; path?: string[]; order?: number }>;
  /** 못 읽은 계약. 하나라도 있으면 계약에 없는 원본을 없다고 보지 않는다 */
  skipped?: unknown[];
  /** 코드에서 뽑은 판의 프론트 코드 전체 API(「메서드 경로」) */
  apiPaths?: string[];
}

export interface CollectOptions {
  get: Get;
  /** 날짜 창 · 읽은 시각의 기준(기본 지금) */
  now?: Date;
  screens?: ScreensDoc | null;
  /** 동시에 보내는 요청 수(기본 4) */
  concurrency?: number;
  /** 앞서 읽은 활동 기록(activityCarry). 그 가운데 확정된 지난 날은 다시 읽지 않고 잇는다 */
  carry?: ActivityCarry | null;
  /** 활동 기록을 뺀 나머지를 다 읽은 때 한 번 부른다(활동 기록이 없는 원본). 활동 기록을 읽는 동안 판을 먼저 보이는 데 쓴다 */
  onEarly?: (raw: AdminRaw & { failed: string[] }) => void;
  /** 끝난 요청 수 · 지금까지 정한 요청 수(상세 수는 목록을 읽은 뒤에 정해져 total 이 늘어난다) */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** 원본 대부분이 401 이면(세션이 끝남) 빈 그래프 대신 이것을 던진다 */
export class CollectError extends Error {
  readonly code: 'unauthorized';
  constructor(code: 'unauthorized', message: string) {
    super(message);
    this.name = 'CollectError';
    this.code = code;
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any; // 관리 API 응답(형식 없는 JSON)
type Dict = Record<string, J>;
type St = number | string;

// ── 원본 ──
// 원본 → (그 원본을 읽는 관리 화면 요소의 api-client 함수 이름, 이 제품 판에서 아는 경로, 덧붙일 쿼리).
// 함수 이름이 null 인 원본은 관리 화면 계약에 없는 API 다: 아는 경로로 부른다
const SOURCES = (day: (n: number) => string): Record<string, [string | null, string, string]> => ({
  approvalPolicies: ['listApprovalPolicies', '/api/admin/approval/policies', ''],
  approvalLines: ['listSharedApprovalLines', '/api/admin/approval/lines', ''],
  approvalForms: ['listApprovalForms', '/api/admin/approval/forms', 'include_inactive=true'],
  evaluationActive: [null, '/api/admin/approval/evaluation-forms/active', ''],
  toolPermOverview: ['getToolPermissionOverview', '/api/node/tool-permission/overview', ''],
  toolPermExceptions: ['listToolPermissionExceptions', '/api/node/tool-permission/exceptions', ''],
  toolPermLogs: ['listToolPermissionLogs', '/api/node/tool-permission/logs', ''],
  // 에이전트는 엔진을 가리지 않고 전부(Geny · 캔버스). 엔진은 어댑터가 정의의 노드와 목록의 has_agent_geny 로 정한다
  agents: ['getAllAgentflowMetaAdmin', '/api/admin/agentflow/all-list', 'page_size=500'],
  config: ['fetchAllConfigs', '/api/config/persistent', ''],
  users: ['getAllUsers', '/api/admin/user/all-users', 'page_size=500'],
  roles: ['getAllRoles', '/api/admin/roles', ''],
  // 이 설치가 정의한 관리 권한(자원 · 행위 · 설명)
  permissions: [null, '/api/admin/permissions', ''],
  piis: ['getPIIsList', '/api/config/piis/list', ''],
  forbiddenWords: [null, '/api/config/forbidden-words/list', ''],
  riskAgents: ['getMonitoringAgentflows', '/api/admin/governance/monitoring/agentflows', ''],
  inspections: ['getInspections', '/api/admin/governance/monitoring/inspections', ''],
  genySummary: ['fetchAgentResourceSummary', '/api/agentflow/geny-resources/summary', ''],
  // Geny 자원: 에이전트별 작업 공간 · 샌드박스 · 보관본 사용량과 한도, 파드 재고, 보관본 목록, 활성 세션
  genyLimits: ['fetchAgentUsageOverview', '/api/agentflow/geny-resources/limits', 'limit=2000'],
  genySandboxes: ['fetchSandboxInventory', '/api/agentflow/geny-resources/sandboxes', ''],
  genySnapshots: ['fetchSandboxSnapshots', '/api/agentflow/geny-resources/sandboxes/snapshots', ''],
  genyWorkspaces: ['fetchWorkspaceUsage', '/api/agentflow/geny-resources/workspaces', 'limit=1000'],
  genyAgents: ['fetchActiveAgents', '/api/agentflow/geny-resources/agents', ''],
  // 에이전트마다 일하는 곳(기존 샌드박스 · 에이전트 컴퓨터)과 나가는 통신 정책, 관리자 기본 정책
  genyVmAgents: ['fetchVmAgentReview', '/api/agentflow/geny-resources/vm/agents', ''],
  genyVmNetwork: ['fetchVmNetworkDefaults', '/api/agentflow/geny-resources/vm/network', ''],
  // 토큰 사용량(한도 정책과 구성원 사용량은 아래에서 쪽 · 정책 단위로 읽는다)
  tokenSummary: ['getUserTokenUsageSummary', '/api/admin/user-token/summary', ''],
  adminOverview: ['fetchAdminOverview', '/api/dashboard/admin-overview', `date_from=${day(30)}&date_to=${day(0)}`],
  // 모델: 카탈로그 · 카탈로그 밖 모델 · 역할별 모델 · 이름 붙인 LLM 키
  llmCatalog: [null, '/api/admin/llm-catalog', ''],
  llmOrphaned: [null, '/api/admin/llm-catalog/orphaned-workflows', ''],
  llmOverridesMatrix: [null, '/api/admin/llm-model-overrides/matrix', ''],
  llmCredentials: [null, '/api/agentflow/llm-credentials', ''],
  // 다른 자원의 주인 · 공유 · 건수
  mcpSessions: ['listMCPSessions', '/api/mcp/sessions', ''],
  dbConnections: ['listDBConnections', '/api/admin/database-connection/list', ''],
  knowledgeCollections: ['fetchAdminCollections', '/api/retrieval/admin/knowledge/collections', 'status=all'],
  filestoreStorages: ['listAdminFilestoreStorages', '/api/filestore/admin/storages', 'limit=500'],
  devstudioApps: ['listAdminServerApps', '/api/agentflow/devstudio/admin/apps', ''],
  // 장애 · 로그: 백엔드 로그 오류 · 경고 최근분, 시스템 알람 규칙, 서비스 응답
  errorLogs: ['getBackendLogs', '/api/admin/base/backend/logs', 'page=1&page_size=500&level=error&sort_field=created_at&sort_order=desc'],
  warnLogs: ['getBackendLogs', '/api/admin/base/backend/logs', 'page=1&page_size=300&level=warning&sort_field=created_at&sort_order=desc'],
  alertSettings: [null, '/api/admin/anomaly-alerts/settings', ''],
  serverStatus: ['getServerStatus', '/api/server-status', ''],
  // 역할 감독 · 데이터 분류. 이 기능이 없는 설치는 계약이 부르지 않아 「이 설치에 없음」
  roleSupervision: ['getAllSupervisions', '/api/admin/roles/supervision', ''],
  dataCategories: ['getDataCategories', '/api/admin/data-categories', ''],
  // 관리자가 에이전트별로 정하는 통제(가드레일 적용 여부). 이 화면이 없는 판은 계약 · 코드가 부르지 않아 「이 설치에 없음」
  agentPolicies: ['listAgentPolicyAgents', '/api/admin/governance/agentflow-approval/agent-policies/agents', ''],
  // 노드 목록(관리자가 끈 노드 포함): 에이전트 종류의 이름 · 권장 여부 · 비활성 여부
  nodeCatalog: ['getNodes', '/api/node/get', 'include_disabled=true'],
});
// 위 목록 다음에 따로 읽는 원본(쪽 · 건 단위로 읽어 쿼리 · 경로 변수를 그때 붙인다)
const MORE: Record<string, [string | null, string]> = {
  approvalLog: ['listApprovalLog', '/api/admin/approval/log'],
  alertHistory: ['getAnomalyHistory', '/api/admin/anomaly-alerts/history'],
  formDetails: ['getApprovalForm', '/api/admin/approval/forms/{id}'],
  rolePermissions: ['getRolePermissions', '/api/admin/roles/{id}/permissions'],
  dataCategoryGrants: ['getDataCategoryGrants', '/api/admin/data-categories/{id}/grants'],
  tokenPolicies: ['listTokenQuotaPolicies', '/api/admin/user-token/policy'],
  tokenPolicyMembers: ['getTokenQuotaPolicyMembers', '/api/admin/user-token/policy/{id}/members'],
  executionStats: [null, '/api/admin/agentflow/execution-stats/overview'],
  failureStats: [null, '/api/admin/agentflow/failure-logs/overview'],
  tokenUsage: ['getUserTokenUsage', '/api/admin/user-token/usage'],
  llmCatalogWorkflows: [null, '/api/admin/llm-catalog/{id}/workflows'],
  definitions: ['loadAgentflowAdmin', '/api/admin/agentflow/load/{id}'],
  activity: ['fetchAdminLogs', '/api/dashboard/admin-overview/logs'],
};
// 쪽 단위로 끝까지 읽는 목록: 원본 키 → 줄이 든 칸
const PAGED: Record<string, string> = { agents: 'workflows', users: 'users' };
// 건 단위(limit · offset)로 끝까지 읽는 목록: 원본 키 → [줄이 든 칸, 한 번에 읽는 수(서버 상한)]. 서버가 주는 전체 수(total) 또는 더 있음(has_more)까지
const OFFSET: Record<string, [string, number]> = { toolPermLogs: ['logs', 200], dbConnections: ['data', 500], genyVmAgents: ['items', 200], agentPolicies: ['items', 200] };
// 건 단위로 읽는 횟수 상한. 넘으면 읽은 만큼만 두고 「일부만 읽음」으로 남긴다
const OFFSET_PAGES = 50;
// 읽기만 해도 제품에 기록이 남는 GET: xgen-core 의 DB 관리 감사 · 배치 · 예약 조회는 부를 때마다 db_admin_audit_logs 에 조회 기록을 남긴다
const PRODUCT_QUIET = ['/api/admin/database-audit/*', '/api/admin/database-batch/*', '/api/admin/database-schedule/*'];

// ── Python 값 규칙(원본과 같은 결과를 내려고) ──
const own = (o: unknown, k: string) => typeof o === 'object' && o !== null && Object.prototype.hasOwnProperty.call(o, k);
const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number | boolean => typeof v === 'number' || typeof v === 'boolean';
/** Python 참거짓: None · False · 0 · '' · 빈 목록 · 빈 dict 는 거짓 */
const truthy = (v: unknown): boolean =>
  v === null || v === undefined || v === false || v === 0 || v === '' ? false : Array.isArray(v) ? v.length > 0 : isDict(v) ? Object.keys(v).length > 0 : true;
/** a or b */
const or = (a: J, b: J): J => (truthy(a) ? a : b);
/** d.get(k): dict 가 아니면 None(흐름 쪽, 모양이 달라도 계속 간다) */
const g = (d: unknown, k: string): J => (isDict(d) && own(d, k) ? d[k] : null);
/** d.get(k): dict 가 아니면 멈춘다(줄이기 쪽, 그 원본만 shape 로 버린다) */
const G = (d: unknown, k: string): J => {
  if (!isDict(d)) throw new TypeError(`'${Array.isArray(d) ? 'list' : typeof d}' has no get(${k})`);
  return own(d, k) ? d[k] : null;
};
/** for x in (v or []): 목록 · dict 키 · 글자. 그 밖은 멈춘다 */
const each = (v: J): J[] => {
  if (!truthy(v)) return [];
  if (Array.isArray(v)) return v;
  if (isDict(v)) return Object.keys(v);
  if (typeof v === 'string') return Array.from(v);
  throw new TypeError(`'${typeof v}' is not iterable`);
};
/** 흐름 쪽 목록: 목록이 아니면 빈 목록 */
const arr = (v: J): J[] => (Array.isArray(v) ? v : []);
const cpLen = (s: string) => Array.from(s).length;
const cpSlice = (s: string, n: number) => Array.from(s).slice(0, n).join('');
const pyLen = (v: J): number => {
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'string') return cpLen(v);
  if (isDict(v)) return Object.keys(v).length;
  throw new TypeError(`'${typeof v}' has no len()`);
};
/** str(v) */
const pyStr = (v: unknown): string =>
  v === null || v === undefined ? 'None' : v === true ? 'True' : v === false ? 'False' : typeof v === 'string' ? v : typeof v === 'number' ? String(v) : JSON.stringify(v);
/** int(v), 못 바꾸면 NaN */
const pyInt = (v: unknown): number =>
  typeof v === 'boolean' ? Number(v) : typeof v === 'number' ? Math.trunc(v) : typeof v === 'string' && /^\s*[-+]?\d+\s*$/.test(v) ? parseInt(v, 10) : NaN;
/** isinstance(v, int) (bool 포함) */
const isPyInt = (v: unknown): v is number | boolean => typeof v === 'boolean' || (typeof v === 'number' && Number.isInteger(v));
const cmp = (a: J, b: J) => (a < b ? -1 : a > b ? 1 : 0);
/** sorted(set(xs)) */
const sortedSet = (xs: J[]) => [...new Set(xs)].sort(cmp);
// Python 의 공백(str.isspace) · 줄 바꿈(splitlines)
const PY_WS = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_STRIP = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, 'g');
const PY_LINES = /\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/;
const pyStrip = (s: string) => s.replace(PY_STRIP, '');
/** dict 에서 그 칸만 남긴다(dict 가 아니면 빈 dict) */
const only = (d: unknown, ...names: string[]): Dict => {
  const out: Dict = {};
  if (isDict(d)) names.forEach((k) => { if (own(d, k)) out[k] = d[k]; });
  return out;
};
/** 목록 응답의 줄: 그대로 목록이거나, 이름 붙은 칸 아래 목록 */
const rowsOf = (body: J, ...names: string[]): J[] => {
  if (Array.isArray(body)) return body;
  if (isDict(body)) for (const n of names) if (own(body, n) && Array.isArray(body[n])) return body[n];
  return [];
};

// ── 경로 ──
const PARAM = /^(\{.*\}|\$\{.*\}|:\w+|<.*>|\[.*\])$/;
const segs = (p: unknown) => String(p).split('?')[0].replace(/\/+$/, '').split('/');
/** 경로가 같은가(경로 변수 이름은 따지지 않는다) */
const sameApi = (a: unknown, b: unknown) => {
  const x = segs(a), y = segs(b);
  return x.length === y.length && x.every((p, i) => p === y[i] || (PARAM.test(p) && PARAM.test(y[i])));
};
/** 실제 경로가 틀(경로 변수는 아무 마디)에 맞는가 */
const fits = (tpl: string, path: string) => {
  const x = segs(tpl), y = segs(path);
  return x.length === y.length && x.every((p, i) => p === y[i] || PARAM.test(p));
};
const pathOf = (url: string) => url.split(/[?#]/)[0];
/** 읽지 않을 경로: 그대로 같거나, 「…/*」 로 적은 묶음 아래, 또는 경로 변수가 든 틀에 맞는 것 */
const quiet = (path: string) => {
  const p = path.split('?')[0];
  return PRODUCT_QUIET.some((q) => p === q || (q.endsWith('/*') && p.startsWith(q.slice(0, -1))) || (q.includes('{') && fits(q, p)));
};

/** 원본 하나를 이 설치의 어느 경로로 읽는가(install.api_of). null 이면 이 설치에 없는 원본이라 부르지 않는다.
 *  계약에 그 함수의 요소가 있으면 그 요소가 부르는 경로, 함수 이름이 바뀌었어도 아는 경로가 계약의 GET 에 있으면 그 경로.
 *  둘 다 없으면 계약을 빠짐없이 읽은 판에서만 없다고 본다(못 다 읽은 판은 아는 경로, 다만 코드에서 뽑은 판의 코드가 그 기능 묶음을 전혀 부르지 않으면 없음) */
function apiOf(screens: ScreenContract[] | null, op: string | null, known: string, complete: boolean, paths: string[] | null): string | null {
  if (op === null || screens === null) return known;
  const gets: [string, ScreenApi][] = [];
  screens.forEach((sc) => arr(sc?.apis).forEach((a: ScreenApi) => { if (a?.method === 'GET') gets.push([sc.id, a]); }));
  let hits = gets.filter(([, a]) => a.operation === op);
  if (!hits.length) hits = gets.filter(([, a]) => sameApi(a.path, known));
  if (!hits.length) {
    const family = segs(known).slice(0, 4).join('/');
    if (!complete && paths !== null && !paths.some((p) => sameApi(p, known) || segs(p).slice(0, 4).join('/') === family)) return null;
    return complete ? null : known;
  }
  // 같은 함수가 화면마다 다른 경로를 부르면 아는 경로와 같은 것, 없으면 아는 경로와 앞 마디가 가장 많이 같은 것
  const near = ([sid, a]: [string, ScreenApi]): [number, number, string, string] => {
    const x = segs(a.path), y = segs(known);
    let n = 0;
    while (n < Math.min(x.length, y.length) && (x[n] === y[n] || (PARAM.test(x[n]) && PARAM.test(y[n])))) n++;
    return [sameApi(a.path, known) ? 0 : 1, -n, String(a.path), String(sid)];
  };
  const best = hits.map((h) => [near(h), h] as const).sort(([a], [b]) => a.reduce((c: number, v, i) => c || cmp(v, b[i]), 0))[0][1];
  return String(best[1].path).split('?')[0];
}

// ── 줄이기(어댑터가 쓰는 칸만, 사람 이름 · 사유 · 메모는 버린다) ──

// 로그 문구 가리기: 주소의 호스트 · IP · 메일 · 긴 토큰 · 사용자 경로. 첫 줄만, 200자까지
const NOT_WS = `[^${PY_WS}`;
const MASKS: [RegExp, string][] = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<메일>'],
  [new RegExp(`(https?|postgres(?:ql)?|redis|mongodb|amqp)://${NOT_WS}/'"]+`, 'g'), '$1://<호스트>'],
  // 낱말 경계는 Python 처럼 한글 · 유니코드 글자도 낱말로 본다
  [new RegExp('(^|[^\\p{L}\\p{N}_])\\p{Nd}{1,3}(?:\\.\\p{Nd}{1,3}){3}(?::\\p{Nd}+)?(?![\\p{L}\\p{N}_])', 'gu'), '$1<IP>'],
  [new RegExp(`(bearer|token|key|secret|password|passwd)([=: ]+)${NOT_WS},;]+`, 'giu'), '$1$2<가림>'],
  [/[A-Za-z0-9_-]{32,}/g, '<긴 값>'],
  [new RegExp(`(/home/|/Users/|C:\\\\Users\\\\)[^/\\\\${PY_WS}]+`, 'giu'), '$1<사용자>'],
];

function mask(text: unknown): string {
  const s = pyStrip(pyStr(or(text, '')));
  let t = s ? s.split(PY_LINES)[0] : '';
  for (const [rx, to] of MASKS) t = t.replace(rx, to);
  return cpSlice(t, 200);
}

function trimLimits(b: J) {
  const errors = G(b, 'errors');
  if (truthy(errors) && !isDict(errors)) throw new TypeError('errors has no keys()');
  return {
    items: each(G(b, 'items')).map((x) => only(x, 'workflow_id', 'user_id', 'files', 'workspace_bytes', 'sandbox_bytes', 'sandbox_largest_bytes', 'snapshot_bytes', 'pods', 'apps',
      'workspace_quota_bytes', 'workspace_custom', 'sandbox_quota_bytes', 'sandbox_custom', 'held_files', 'status', 'orphan')),
    total_agents: G(b, 'total_agents'),
    totals: G(b, 'totals'),
    policy: G(b, 'policy'),
    // 행위자 · 사유는 버린다
    changes: each(G(b, 'changes')).map((x) => only(x, 'workflow_id', 'kind', 'from_bytes', 'to_bytes', 'source', 'created_at')),
    // 읽지 못한 축의 이름만(사용량이 0 인 것과 구분)
    errors: truthy(errors) ? Object.keys(errors).sort(cmp) : [],
  };
}

function trimSandboxes(b: J) {
  return {
    ...only(b, 'enabled', 'role', 'worker_idle_ttl_s', 'pod_count', 'workspace_count'),
    over_cap_pods: pyLen(or(G(b, 'over_cap_pods'), [])),
    pods: each(G(b, 'pods')).map((p) => ({ owner: G(p, 'owner'), envs_cached: G(p, 'envs_cached'), workspaces: each(G(p, 'workspaces')).map((w) => only(w, 'owner', 'scope')) })),
    error: truthy(G(b, 'error')),
  };
}

function trimSnapshots(b: J) {
  return { entries: each(G(b, 'entries')).map((x) => only(x, 'scope', 'owner', 'bytes', 'partitions', 'orphan')), ...only(b, 'count', 'store', 'orphan_count'), error: truthy(G(b, 'error')) };
}

function trimOverview(b: J) {
  const tokens = or(G(or(G(or(G(b, 'sections'), {}), 'tokens'), {}), 'data'), {});
  // 사용자별 상위 목록(top_users)은 버린다
  return { sections: { tokens: { data: only(tokens, 'total', 'input', 'output', 'users', 'by_model') } } };
}

/** urlparse(s).hostname */
function hostOf(s: string): string | null {
  const m = /^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\/([^/?#]*)/.exec(pyStrip(s));
  if (!m) return null;
  const hostinfo = m[1].slice(m[1].lastIndexOf('@') + 1);
  const host = hostinfo.startsWith('[') ? hostinfo.slice(1).split(']')[0] : hostinfo.split(':')[0];
  return host ? host.toLowerCase() : null;
}

/** 모델 카탈로그의 capabilities 는 가려지지 않고 온다(직접 등록한 모델의 접속 키 · 주소). 허용한 칸만 남긴다 */
function trimCaps(c: J) {
  if (!isDict(c)) return {};
  const out = only(c, 'kind', 'cli_backend', 'supports_vision', 'max_context');
  const host = hostOf(pyStr(or(g(c, 'base_url'), '')));
  if (host) out.base_url_host = host;
  out.has_api_key = !!pyStrip(pyStr(or(g(c, 'api_key'), '')));
  return out;
}

function trimCatalog(b: J) {
  return {
    items: rowsOf(b, 'items').map((x) => ({
      ...only(x, 'id', 'provider', 'model_id', 'display_name', 'enabled', 'deprecated', 'role_allowlist', 'workflow_count'),
      provider_info: truthy(G(x, 'provider_info')) ? only(G(x, 'provider_info'), 'kind') : null,
      capabilities: trimCaps(G(x, 'capabilities')),
    })),
  };
}

function trimDevstudio(b: J) {
  const rows = rowsOf(b, 'items');
  const by: Record<string, number> = {};
  rows.forEach((x) => { const s = pyStr(G(x, 'status')); by[s] = (by[s] ?? 0) + 1; });
  return { count: rows.length, by_status: by };
}

/** 백엔드 로그: 시각 · 함수 · 엔드포인트(쿼리 뺌) · 예외 종류 · 에이전트 id · 가린 첫 줄. 사용자 id · 워크플로 이름 · 상호작용 id 는 버린다 */
function trimLogs(b: J) {
  const logs = each(G(b, 'logs')).map((x) => {
    let m: J = G(x, 'metadata');
    if (typeof m === 'string') {
      try { m = JSON.parse(m); } catch { m = {}; }
    }
    m = isDict(m) ? m : {};
    return {
      at: G(x, 'created_at'), fn: G(x, 'function_name'), endpoint: cpSlice(pyStr(or(G(x, 'api_endpoint'), '')).split('?')[0], 80) || null,
      exc: g(m, 'exception_type'), wid: g(m, 'workflow_id'), msg: mask(or(g(m, 'exception_details'), G(x, 'message'))),
    };
  });
  return { total: G(or(G(b, 'pagination'), {}), 'total'), logs };
}

const TRIM: Record<string, (b: J) => J> = {
  // 감독 관계는 역할 id 쌍만, 데이터 분류는 이름 · 키 · 연결 수만(설명 글은 버린다)
  roleSupervision: (b) => ({ supervisions: each(G(b, 'supervisions')).map((x) => only(x, 'supervisor_role_id', 'target_role_id')) }),
  dataCategories: (b) => ({ categories: each(G(b, 'categories')).map((x) => only(x, 'id', 'name', 'category_key', 'is_system', 'user_grant_count', 'role_grant_count', 'workflow_count',
    'connection_count', 'api_tool_count', 'updated_at')) }),
  genyLimits: trimLimits,
  genySandboxes: trimSandboxes,
  genySnapshots: trimSnapshots,
  genyWorkspaces: (b) => only(b, 'total_agents', 'total_files', 'total_bytes', 'retention_days'),
  genyAgents: (b) => only(b, 'total', 'running', 'orphan_count'),
  // 에이전트 컴퓨터 목록: 에이전트 id · 일하는 곳 · 나가는 통신 정책(방식 · 템플릿 id · 직접 적은 대상 수 · 넓힘 여부)만(이름 · 주인 · 컴퓨터 주소 · 허용 대상 값은 버린다)
  genyVmAgents: (b) => ({
    items: each(G(b, 'items')).map((x) => ({ ...only(x, 'workflow_id', 'use'), network: only(G(x, 'network'), 'mode', 'inherited', 'templates', 'added', 'widened') })),
    ...only(b, 'total', 'mode', 'counts'), egress_default: only(G(b, 'egress_default'), 'mode'),
  }),
  // 에이전트 id 와 가드레일 적용 여부만(에이전트 이름 · 주인 · 예외 수는 버린다)
  agentPolicies: (b) => ({ items: each(G(b, 'items')).map((x) => only(x, 'workflow_id', 'guarder_enabled')), ...only(b, 'total') }),
  // 에이전트 노드(기능 묶음 agents)만: id · 이름 · 권장 여부 · 비활성 여부 · 용도(입출력 · 칸 정의 · 설명은 버린다)
  nodeCatalog: (b) => ({
    items: rowsOf(b).flatMap((c) => rowsOf(g(c, 'functions'))).filter((f) => g(f, 'functionId') === 'agents').flatMap((f) => rowsOf(g(f, 'nodes')))
      .map((n) => only(n, 'id', 'nodeName', 'nodeNameKo', 'catalogStatus', 'disable', 'usageLabelKo')),
  }),
  // 관리자 기본 나가는 통신 정책의 방식, 템플릿마다 기본 제공인지(템플릿의 대상 주소는 버린다)
  genyVmNetwork: (b) => ({
    default: only(G(b, 'default'), 'mode'), legacy_open: G(b, 'legacy_open'),
    templates: Object.fromEntries(Object.entries(isDict(G(b, 'templates')) ? G(b, 'templates') : {}).map(([k, t]) => [k, { builtin: truthy(G(t, 'builtin')) }])),
  }),
  tokenSummary: (b) => only(b, 'summary'),
  adminOverview: trimOverview,
  llmCatalog: trimCatalog,
  llmOrphaned: (b) => ({ orphaned: each(G(b, 'orphaned')).map((x) => only(x, 'model_id', 'workflow_count')), total_models: G(b, 'total_models') }),
  llmOverridesMatrix: (b) => ({ overrides: or(G(b, 'overrides'), []), models: each(G(b, 'models')).map((x) => only(x, 'id', 'provider', 'model_id')) }),
  // 키 힌트 · 지문 · 이름은 버린다
  llmCredentials: (b) => ({ enabled: G(b, 'enabled'), credentials: each(G(b, 'credentials')).map((x) => only(x, 'id', 'provider', 'enabled', 'workflow_count', 'rotated_at')) }),
  // 공용 변수는 이름만 온다(값 없음)
  mcpSessions: (b) => rowsOf(b, 'sessions').map((x) => only(x, 'session_id', 'user_id', 'is_shared', 'share_roles', 'sandbox_enabled', 'env_keys')),
  dbConnections: (b) => rowsOf(b, 'data', 'connections').map((x) => only(x, 'id', 'user_id', 'db_type', 'read_only', 'max_rows_limit', 'is_shared', 'share_roles', 'is_active')),
  knowledgeCollections: (b) => rowsOf(b, 'collections', 'items', 'data').map((x) => only(x, 'id', 'collection_name', 'user_id', 'is_shared', 'is_permanent')),
  filestoreStorages: (b) => ({ count: rowsOf(b, 'storages', 'items', 'data', 'users').length }),
  devstudioApps: trimDevstudio,
  errorLogs: trimLogs,
  warnLogs: trimLogs,
  // 알람 규칙: 이름 · 분류 · 심각도만(수신자 · 일정은 버린다)
  alertSettings: (b) => ({ rules: each(G(b, 'rules')).map((r) => only(r, 'id', 'name', 'category', 'severity', 'notification_enabled')) }),
  // 관리 권한: 정의된 권한(자원 → [행위, 설명])과 저장된 권한 줄(id · 자원 · 행위 · 설명)
  permissions: (b) => ({ defined: or(G(b, 'defined_permissions'), {}), db: each(G(b, 'db_permissions')).map((x) => only(x, 'id', 'resource', 'action', 'description')) }),
  // 서비스 응답: 이름 → 응답 · 버전
  serverStatus: (b) => {
    if (!isDict(b)) throw new TypeError('serverStatus is not a dict');
    return Object.fromEntries(Object.entries(b).filter(([, v]) => isDict(v)).map(([k, v]) => [k, only(v, 'health', 'version')]));
  },
};

// 설정 이름이 이 낱말을 포함하면 값을 남기지 않는다(저장소 암호화 키는 설정 API 에 가려지지 않고 온다). 인증서 · 개인키도 값 대신 있는지만
const SECRET_NAME = /API_KEY|SECRET|PASSWORD|TOKEN|ACCESS_KEY|CREDENTIALS|WEBHOOK_URL|ENCRYPTION_KEY|CERT|PEM|PRIVATE/;

function scrubConfig(cfg: Dict) {
  const strip = (name: unknown, row: J) => {
    if (isDict(row) && SECRET_NAME.test(pyStr(or(name, '')))) {
      row.has_value = !!pyStrip(pyStr(or(row.current_value, '')));
      delete row.current_value;
      delete row.default_value;
    }
  };
  arr(g(or(g(cfg, 'persistent_summary'), {}), 'configs')).forEach((row) => strip(g(row, 'env_name'), row));
  const cats = or(g(cfg, 'categories'), {});
  if (isDict(cats)) Object.values(cats).forEach((cat) => {
    const rows = or(g(or(cat, {}), 'configs'), {});
    if (isDict(rows)) Object.entries(rows).forEach(([name, row]) => strip(name, row));
  });
  return cfg;
}

// ── 제품 관리 화면 목록(화면 계약의 표 · 목록 요소가 부르는 GET) ──
// 따로 옮기는 어댑터가 없는 화면도 그 화면 목록을 그대로 온톨로지에 올린다. 칸을 보수적으로 남긴다:
// id 류 칸, 숫자 · 참거짓, 한 줄 40자 이하 값만. 이름 · 메일 · 내용 · 주소 · 경로 · 사유 류 칸은 버린다
const SCREEN_ROWS = 30;
const DROP = new RegExp('pass|secret|token|credential|api_?key|private|e-?mail|mail|phone|tel|(^|_)ip($|_)|addr|content|message|body|question|answer|'
  + 'text|prompt|memo|note|comment|reason|desc|detail|url|uri|host|path|file|name|nick|display|author|creator|_by$|owner|evidence|'
  + 'payload|query|sql|header|cookie|session|subject|title|label|value|config|env|log|error|trace|pod|node|worker|instance|container|cluster|namespace|'
  + 'input|output|summary|preview|sample|snippet|response|request|result_text|keyword|meta|publisher', 'iu');
// 이름에 key 가 든 칸의 글 값(배포 키 등)도 버린다. 참거짓 · 숫자(has_key 등)는 남긴다.
const KEY_NAME = /key/iu;
const TITLE = ['name', 'title', 'label', 'collection_name', 'server_name', 'model_name', 'display_name'];
const PERSON = /user_?name|full_?name|display_name|owner_name|nickname|author|creator/iu;
const AUTHORED = /question|answer|content|message|inquiry|feedback|comment|body/iu;
const SKIP_PATH = /export|excel|download|stream|\/count$/;
const ROLE_ORDER: Record<string, number> = { table: 0, row: 1, heading: 2, region: 3, tab: 4 };
// 하위 dict 의 키가 값(역할 · 사용자 · 그룹 이름 등)인 칸은 펼치지 않는다
const KEYED = /perm|share|role|user|member|acl|group|owner|grant|allow|deny/iu;

interface ScreenList { id: string; quiet?: true; title?: string; menu?: J; paths?: string[]; writes?: boolean }

/** 화면마다 목록 GET 하나: 경로 변수 없음, 들어오자마자 보이는 보기에서 부름, 내보내기 · 내려받기 · 스트림 아님. 표 · 행 · 제목 · 영역 순으로 고른다 */
function screenLists(screens: ScreenContract[] | null, permissions: J): ScreenList[] {
  // 이 설치가 정의한 권한 자원(읽었으면): 그 목록에 없는 권한의 화면은 이 설치에 없는 화면이라 부르지 않는다
  const perm = or(permissions, {});
  const defined = or(g(perm, 'defined'), {});
  const here = new Set<J>([...(isDict(defined) ? Object.keys(defined) : arr(defined)), ...arr(or(g(perm, 'db'), [])).map((x) => g(x, 'resource'))]);
  const out: ScreenList[] = [];
  for (const sc of screens ?? []) {
    if (sc?.scope !== 'admin' || !truthy(sc.menu)) continue;
    if (here.size && truthy(sc.resource) && !here.has(sc.resource)) continue;
    const apis: ScreenApi[] = arr(sc.apis).filter((a) => isDict(a) && typeof a.path === 'string');
    const cands = apis.filter((a) => a.method === 'GET' && a.entry !== false && !a.path.includes('{') && !a.path.includes('$') && !a.path.includes(':') && !SKIP_PATH.test(a.path))
      .sort((a, b) => (ROLE_ORDER[a.role ?? ''] ?? 9) - (ROLE_ORDER[b.role ?? ''] ?? 9));
    // 그 화면의 목록이 읽기만 해도 기록이 남는 경로면 화면째 읽지 않는다
    if (cands.some((a) => quiet(a.path))) {
      out.push({ id: sc.id, quiet: true });
      continue;
    }
    const paths = cands.map((a) => a.path).slice(0, 3);
    if (!paths.length) continue;
    out.push({ id: sc.id, title: sc.title, menu: sc.menu, paths, writes: apis.some((a) => a.method !== 'GET') });
  }
  return out;
}

/** 한 줄의 값: 한 단계 아래 dict 까지 펼친다(cpu.usage_percent) */
function flatRow(x: J, prefix = ''): Dict {
  const out: Dict = {};
  for (const [k, v] of Object.entries(isDict(x) ? x : {})) {
    if (isDict(v) && !prefix) {
      if (!KEYED.test(k)) Object.assign(out, flatRow(v, `${k}.`));
    } else if (!isDict(v) && !Array.isArray(v)) {
      out[prefix + k] = v;
    }
  }
  return out;
}

/** 목록 응답 → 줄 SCREEN_ROWS 개와 전체 수. 목록이 아니면 맨 위 값들을 한 줄로 */
function trimScreen(body: J) {
  let rows: J = null;
  let total: J = null;
  if (Array.isArray(body)) rows = body;
  else if (isDict(body)) {
    const lists = Object.values(body).filter((v) => Array.isArray(v) && v.length && isDict(v[0]));
    rows = lists.length ? lists[0] : null;
    const pg = isDict(body.pagination) ? body.pagination : {};
    total = isPyInt(g(body, 'total')) ? body.total : g(pg, 'total');
    if (rows === null) rows = [body];
  }
  const list: Dict[] = arr(rows).filter(isDict);
  const authored = list.slice(0, 20).some((r) => Object.keys(r).some((k) => AUTHORED.test(k)));
  const out = list.slice(0, SCREEN_ROWS).map((r) => {
    const f = flatRow(r);
    // 행 키는 그 줄 자신의 id 만(다른 _id 칸은 파드 · 사용자 같은 남의 이름일 수 있다)
    const idKey = ['id', 'uuid'].find((k) => g(f, k) !== null && g(f, k) !== '');
    const key = idKey ? mask(pyStr(f[idKey])) : null;
    let title: string | null = null;
    if (!authored) {
      const t = TITLE.find((k) => own(f, k) && typeof f[k] === 'string' && cpLen(f[k]) > 0 && cpLen(f[k]) <= 50 && !f[k].includes('\n') && !PERSON.test(k));
      title = t ? mask(f[t]) : null;
    }
    const keep: [string, J][] = [];
    for (const [k, v] of Object.entries(f)) {
      if ((k === 'id' || k.endsWith('_id') || k.endsWith('.id')) && v !== null && v !== '') keep.push([k, isPyInt(v) ? v : cpSlice(mask(pyStr(v)), 64)]);
      else if (DROP.test(k)) continue;
      else if (isNum(v)) keep.push([k, v]);
      else if (typeof v === 'string' && !KEY_NAME.test(k) && cpLen(v) > 0 && cpLen(v) <= 40 && !v.includes('\n')) keep.push([k, mask(v)]);
    }
    return { key, title, fields: Object.fromEntries(keep.slice(0, 14)) };
  });
  return { rows: out, total: isPyInt(total) ? total : list.length };
}

// ── 활동 기록 ──
// 덧말(detail)은 사람이 쓴 글이 아닌 것만: 관리자 감사의 요청 경로 · 오류의 엔드포인트 · 결재 요청의 행위 이름 · 경보 대상 · 정책 감지 출처 · 문의 분류.
// 결재 처리 메모 · 오류 문장 · 실패 사유 · 접속 IP · CLI 계정은 버린다. 칸의 뜻은 이 제품 판이 아는 분류(ACT_KNOWN)에만 적용한다
const ACT_DAYS = 30;
const ACT_PAGE = 100;
// 이어 쓰는 활동 기록의 꼴. trimAct 가 남기는 칸이 바뀌면 올린다(옛 꼴로 자른 지난 날을 잇지 않게)
const ACT_FORMAT = 'act-1';

/** 다음 읽기에 이을 활동 기록: 확정된 날(읽은 날의 어제 이전)만. 그날 기록은 더 늘지 않는다 */
export interface ActivityCarry { format: string; days: Record<string, Dict> }
export function activityCarry(raw: { data: Dict }): ActivityCarry | null {
  const days = g(or(raw.data.activity, {}), 'days');
  if (!isDict(days)) return null;
  const done = Object.entries(days).filter(([, v]) => isDict(v) && v.final === true);
  return done.length ? { format: ACT_FORMAT, days: Object.fromEntries(done) as Record<string, Dict> } : null;
}
const ACT_EXTRA = new Set(['area', 'action', 'target_type', 'action_type', 'action_label', 'rule_id', 'level', 'workflow_id', 'provider', 'purpose', 'superuser', 'source', 'detected', 'rating']);
const ACT_KNOWN = new Set<J>(['access', 'approval', 'policy', 'alarm', 'audit', 'error', 'agent', 'llm_cli', 'support', 'feedback']);

function trimAct(x: J): Dict {
  const cat = g(x, 'category');
  const out: Dict = {};
  ['id', 'category', 'event', 'status', 'severity', 'at', 'actor', 'subject'].forEach((k) => { const v = g(x, k); if (v !== null && v !== '') out[k] = v; });
  const extra = or(g(x, 'extra'), {});
  if (!ACT_KNOWN.has(cat)) {
    // 이 판이 모르는 분류: 제목 · 덧말은 가려서 남기고, 덧칸은 이름 · 글이 아닌 짧은 값만
    ['subject', 'detail'].forEach((k) => { const v = g(x, k); if (v !== null && v !== '') out[k] = mask(k === 'detail' ? pyStr(v).split('?')[0] : v); });
    const ex: Dict = {};
    Object.entries(isDict(extra) ? extra : {}).forEach(([k, v]) => {
      if (!DROP.test(k) && (isNum(v) || (typeof v === 'string' && !KEY_NAME.test(k) && cpLen(v) > 0 && cpLen(v) <= 40 && !v.includes('\n')))) ex[k] = isNum(v) ? v : mask(v);
    });
    if (truthy(ex)) out.extra = ex;
    return out;
  }
  if (truthy(g(x, 'detail')) && (['audit', 'error', 'alarm', 'policy', 'support'].includes(cat) || g(x, 'event') === 'approval_requested')) out.detail = cpSlice(pyStr(x.detail).split('?')[0], 200);
  if (cat === 'error' || cat === 'support') delete out.subject; // 오류 문장 · 문의 제목
  const ex: Dict = {};
  Object.entries(isDict(extra) ? extra : {}).forEach(([k, v]) => { if (ACT_EXTRA.has(k) && v !== null && v !== '') ex[k] = v; });
  if (truthy(ex)) out.extra = ex;
  return out;
}

// ── 에이전트 정의 ──
// 정의 전체는 크고 프롬프트 · 비밀값이 들어 있어 노드 이름 · 자원 식별자 · 연결만 남긴다.
// 비밀값(password · api_key 등)은 값을 버리고 「평문으로 채워져 있는 칸 이름」만 남긴다.
// 모델 칸은 제공사 이름을 적지 않고 모양으로 고른다(<제공사>_model · <제공사>_deployment · model_name 등, 값이 글자인 칸)
const DEF_KEEP = new Set<J>(['provider', 'enable_memory', 'enable_self_evolution', 'tool_exposure', 'max_iterations', 'cli_max_budget_usd',
  'context_window', 'enable_compaction', 'max_tokens', 'output_length_mode',
  'collection_name', 'tool_id', 'connection_id', 'session_id', 'host', 'database', 'smtp_host', 'preset', 'search_method', 'use_guarder']);
const MODEL_FIELD = /(^|_)(model|deployment)(_name|_id)?$/iu;
const DEF_SECRET = /(password|passwd|api_key|apikey|secret|token)$/iu;

function pickParams(ps: J[]): Dict {
  const out: Dict = {};
  ps.forEach((pp) => {
    const id = g(pp, 'id'), v = g(pp, 'value');
    if (DEF_KEEP.has(id) || (MODEL_FIELD.test(pyStr(or(id, ''))) && !isNum(v))) out[String(id)] = v;
  });
  const rcpt = ps.find((pp) => g(pp, 'id') === 'recipient');
  if (rcpt !== undefined) {
    out.recipient_domains = sortedSet(pyStr(or(g(rcpt, 'value'), '')).split(/[,; ]+/).filter((x) => x.includes('@')).map((x) => pyStrip(x.split('@').pop() ?? '')));
  }
  out.plain_secrets = ps.filter((pp) => DEF_SECRET.test(pyStr(or(g(pp, 'id'), ''))) && !!pyStrip(pyStr(or(g(pp, 'value'), '')))).map((pp) => g(pp, 'id'));
  // 모델 주소는 값 대신 채워졌는지만
  if (ps.some((pp) => g(pp, 'id') === 'base_url')) out.base_url_set = ps.some((pp) => g(pp, 'id') === 'base_url' && !!pyStrip(pyStr(or(g(pp, 'value'), ''))));
  return out;
}

function definitionOf(body: J) {
  const content = or(g(body, 'content'), {});
  const nodes = arr(g(content, 'nodes')).map((n) => {
    const d = or(g(n, 'data'), {});
    return { id: g(n, 'id'), fn: g(d, 'id'), name: g(d, 'nodeName'), params: pickParams(arr(or(g(d, 'parameters'), []))) };
  });
  const edges = arr(g(content, 'edges')).map((e) => ({ from: g(or(g(e, 'source'), {}), 'nodeId'), to: g(or(g(e, 'target'), {}), 'nodeId'), port: g(or(g(e, 'target'), {}), 'portId') }));
  // kept: 남긴 칸 이름. 칸이 없는 노드는 그 칸을 저장하지 않은 것이고(노드 기본값으로 실행), 앞 판 수집본은 그 칸을 남기지 않았을 수 있다
  return { nodes, edges, kept: [...DEF_KEEP].map(String).sort() };
}

// ── 시각 ──
const p2 = (n: number) => String(n).padStart(2, '0');
/** 그 시각에서 n 일 전의 날짜(이 브라우저의 시간대) */
const dayOf = (now: Date, n: number) => {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
};
/** 시각 표기(초까지, 오프셋 포함): 2026-12-05T20:17:00+09:00 */
const stampOf = (d: Date) => {
  const off = -d.getTimezoneOffset();
  const a = Math.abs(off);
  return `${dayOf(d, 0)}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}${off >= 0 ? '+' : '-'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
};

/** 관리 API 를 읽어 어댑터가 받는 원본을 만든다. failed 는 읽지 못한 원본 키(응답 코드 · shape, absent · quiet 는 뺀다) */
export async function collect(opt: CollectOptions): Promise<AdminRaw & { failed: string[] }> {
  const now = opt.now ?? new Date();
  const day = (n: number) => dayOf(now, n);
  const stamp = () => stampOf(opt.now ?? new Date());
  const doc = opt.screens ?? null;
  const screens = doc && Array.isArray(doc.screens) ? doc.screens : null;
  const complete = !!doc && !truthy(doc.skipped);
  const apiPaths = doc && doc.source === 'code' && truthy(doc.apiPaths) ? arr(doc.apiPaths).map((x) => { const s = String(x); return s.includes(' ') ? s.slice(s.indexOf(' ') + 1) : s; }) : null;

  const sources = SOURCES(day);
  // 원본 키 → 이 설치에서 읽는 경로(null 이면 이 설치에 없음)
  const where: Record<string, string | null> = {};
  Object.entries(sources).forEach(([k, [op, known]]) => { where[k] = apiOf(screens, op, known, complete, apiPaths); });
  Object.entries(MORE).forEach(([k, [op, known]]) => { where[k] = apiOf(screens, op, known, complete, apiPaths); });
  /** 원본 k 의 경로(경로 변수는 ids 로 차례로 채운다) + 쿼리. 이 설치에 없는 원본이면 null */
  const src = (k: string, ids: unknown[] = [], query = ''): string | null => {
    const path = where[k];
    if (path === null || path === undefined) return null;
    let i = 0;
    return path.split('/').map((s) => (PARAM.test(s) && i < ids.length ? pyStr(ids[i++]) : s)).join('/') + (query ? `?${query}` : '');
  };

  const data: Dict = {};
  const status: Record<string, St> = {};
  // 끝까지 읽지 못한 원본: 읽은 수 · 전체 수
  const partial: Record<string, { kept: number; total: number | null }> = {};
  // 어느 원본 키를 어느 API 경로에서 읽었는지(그래프의 출처 단계가 화면 계약의 API 와 잇는다)
  const urls: Record<string, string> = {};

  // ── 요청: 동시에 concurrency 개까지, 먼저 부른 차례대로. 뒤로 미룬 요청(활동 기록)은 기다리는 다른 요청이 없을 때 보낸다 ──
  const limit = Math.max(1, Math.floor(opt.concurrency ?? 4));
  const waiting: (() => void)[] = [];
  const later: (() => void)[] = [];
  let active = 0, total = 0, done = 0;
  const stopIfAborted = () => {
    if (opt.signal?.aborted) throw opt.signal.reason ?? new DOMException('수집을 멈췄습니다', 'AbortError');
  };
  const call = async (url: string, defer = false): Promise<{ status: number; body: unknown }> => {
    stopIfAborted();
    total++;
    opt.onProgress?.(done, total);
    if (active < limit) active++;
    else await new Promise<void>((resolve) => (defer ? later : waiting).push(resolve));
    try {
      stopIfAborted();
      let r: { status: number; body: unknown } | undefined;
      try {
        r = await opt.get(url);
      } catch {
        r = undefined; // 연결 실패 · 시간 초과는 0
      }
      return r && typeof r.status === 'number' ? { status: r.status, body: r.body } : { status: 0, body: null };
    } finally {
      const next = waiting.shift() ?? later.shift();
      if (next) next();
      else active--;
      done++;
      opt.onProgress?.(done, total);
    }
  };
  /** GET 한 번 → (상태, 200 이면 본문). 읽지 않을 경로는 부르지 않고 'quiet'. defer: 뒤로 미룬 요청 */
  const read = async (url: string, key?: string, defer = false): Promise<[St, J]> => {
    const path = pathOf(url);
    if (key && !own(urls, key)) urls[key] = path;
    if (quiet(path)) return ['quiet', null];
    const r = await call(url, defer);
    return [r.status, r.status === 200 ? (r.body ?? null) : null];
  };
  /** 쪽 단위로 끝까지(서버가 주는 전체 수까지, 200쪽까지). 첫 쪽의 나머지 칸(건수 등)은 그대로 둔다 */
  const paged = async (url: string, rowsKey: string): Promise<[St, J]> => {
    let st: St = 0, body: J = null;
    const got: J[] = [];
    for (let page = 1; page <= 200; page++) {
      const [s, one] = await read(`${url}&page=${page}`);
      st = s;
      if (!isDict(one)) break;
      body = or(body, one);
      const rows = or(one[rowsKey], []);
      got.push(...arr(rows));
      const tot = g(or(g(one, 'pagination'), {}), 'total_count');
      if (!truthy(rows) || (isPyInt(tot) && got.length >= Number(tot))) break;
    }
    return [st, isDict(body) ? { ...body, [rowsKey]: got } : body];
  };
  /** 건 단위(limit · offset)로 끝까지. 전체 수(total)가 있으면 그 수까지, 없으면 더 있음(has_more)이 꺼질 때까지(서버가 offset 을 돌려줄 때만 넘긴다).
   *  다 읽지 못하면(상한 · 뒤 쪽 실패 · 넘기지 못하는 서버) 읽은 만큼 두고 partial 에 남긴다. 첫 쪽의 나머지 칸은 그대로 둔다 */
  const byOffset = async (url: string, k: string): Promise<[St, J]> => {
    const [rowsKey, size] = OFFSET[k];
    let st: St = 0, body: J = null, total: number | null = null, left = false;
    const got: J[] = [];
    for (let i = 0; i < OFFSET_PAGES; i++) {
      const [s, one] = await read(`${url}${url.includes('?') ? '&' : '?'}limit=${size}&offset=${got.length}`, k);
      if (!isDict(one)) {
        if (body === null) st = s;
        else left = true;
        break;
      }
      st = s;
      body = or(body, one);
      const rows = arr(one[rowsKey]);
      got.push(...rows);
      total = isPyInt(g(one, 'total')) ? Number(one.total) : null;
      left = total !== null ? got.length < total : truthy(g(one, 'has_more'));
      if (!rows.length || !left || (total === null && !own(one, 'offset'))) break;
    }
    if (left) partial[k] = { kept: got.length, total };
    return [st, isDict(body) ? { ...body, [rowsKey]: got } : body];
  };
  const trimmed = (k: string, body: J): J => {
    try {
      return TRIM[k](body);
    } catch (e) {
      // 응답 모양이 예상과 다르면 그 원본만 버리고 계속 간다
      status[k] = `shape:${e instanceof Error ? e.name : 'Error'}`;
      return null;
    }
  };
  /** 상세들의 상태: 처음으로 200 이 아닌 것, 없으면 200 */
  const firstBad = (codes: St[]): St => codes.find((c) => c !== 200) ?? 200;

  // ── 1. 목록 원본 ──
  const first: Record<string, [St, J]> = {};
  await Promise.all(Object.entries(sources).map(async ([k, [, , q]]) => {
    const u = src(k, [], q);
    if (u === null) {
      first[k] = ['absent', null];
    } else if (own(PAGED, k)) {
      if (!own(urls, k)) urls[k] = pathOf(u);
      first[k] = await paged(u, PAGED[k]);
    } else if (own(OFFSET, k)) {
      first[k] = await byOffset(u, k);
    } else {
      first[k] = await read(u, k);
    }
  }));
  for (const k of Object.keys(sources)) {
    const [st, body] = first[k];
    status[k] = st;
    data[k] = body !== null && own(TRIM, k) ? trimmed(k, body) : body;
  }
  // 최근분만 읽는 백엔드 로그: 전체 수보다 적게 읽었으면 일부만 읽은 원본이다
  ['errorLogs', 'warnLogs'].forEach((k) => {
    const v = data[k];
    if (isDict(v) && isPyInt(v.total) && Number(v.total) > arr(v.logs).length) partial[k] = { kept: arr(v.logs).length, total: Number(v.total) };
  });
  // 세션이 끝났으면(목록 원본 대부분이 401) 빈 그래프를 내지 않는다
  const tried = Object.keys(sources).filter((k) => typeof status[k] === 'number');
  const denied = tried.filter((k) => status[k] === 401);
  if (tried.length && denied.length * 2 > tried.length) {
    throw new CollectError('unauthorized', `관리 API 가 인증을 거부했습니다(${denied.length}/${tried.length}). 다시 로그인한 뒤 읽어 주세요.`);
  }
  // 비밀값은 값을 버리고 있는지만 남긴다: 설정, 배포 키
  if (isDict(data.config) && truthy(data.config)) scrubConfig(data.config);
  arr(g(or(data.agents, {}), 'workflows')).forEach((a) => { if (isDict(a)) { const has = truthy(a.deploy_key); delete a.deploy_key; a.has_deploy_key = has; } });
  arr(g(or(data.riskAgents, {}), 'workflows')).forEach((a) => { if (isDict(a)) { const has = truthy(a.deployKey); delete a.deployKey; a.has_deploy_key = has; } });

  // ── 2. 쪽 · 상세 원본(서로 기대지 않는 것은 함께 읽는다) ──
  // 결재 로그는 쪽 단위로 끝까지 읽는다(200건씩)
  const approvalLog = (async (): Promise<[St, J]> => {
    const rows: J[] = [];
    let off = 0, tot: J = null, st: St = 'absent';
    while (src('approvalLog')) {
      let body: J;
      [st, body] = await read(src('approvalLog', [], `limit=200&offset=${off}`) as string, 'approvalLog');
      if (!truthy(body)) break;
      rows.push(...arr(own(body, 'rows') ? body.rows : []));
      tot = own(body, 'total') ? body.total : rows.length;
      if (!truthy(g(body, 'rows')) || !(rows.length < Number(tot))) break;
      off += 200;
    }
    return [st, { rows, total: tot !== null ? tot : rows.length }];
  })();

  // 제품 관리 화면 목록(따로 옮기는 어댑터가 없는 화면): 후보를 차례로 불러 처음 읽힌 것
  const screenReads = Promise.all(screenLists(screens, data.permissions).map(async (sc): Promise<[string, St, J]> => {
    const k = `screen:${sc.id}`;
    if (sc.quiet) return [k, 'quiet', undefined];
    let st: St = 0, body: J = null;
    for (const path of sc.paths ?? []) {
      delete urls[k];
      [st, body] = await read(`${path}${path.includes('?') ? '&' : '?'}page=1&page_size=${SCREEN_ROWS}&limit=${SCREEN_ROWS}`, k);
      if (body !== null) break;
    }
    if (body === null) return [k, st, undefined];
    try {
      return [k, st, { title: sc.title, menu: sc.menu, writes: sc.writes, ...trimScreen(body) }];
    } catch (e) {
      return [k, `shape:${e instanceof Error ? e.name : 'Error'}`, undefined];
    }
  }));

  // 시스템 알람 이력(14일, 20건씩 5쪽까지): 규칙 · 심각도 · 발생 · 확인 여부 · 대상 종류와 id 만(제목 · 이름 · 증거는 버린다)
  const alertHistory = (async (): Promise<[St, J]> => {
    const items: J[] = [];
    let st: St = 'absent';
    if (!src('alertHistory')) return [st, { items }];
    let total = 0;
    for (let page = 1; page < 6; page++) {
      let body: J;
      [st, body] = await read(src('alertHistory', [], `status=all&days=14&page=${page}`) as string, 'alertHistory');
      const got = or(g(or(body, {}), 'items'), []);
      total = pyInt(or(g(or(body, {}), 'total'), 0)) || total;
      arr(got).forEach((x) => {
        const target = or(g(x, 'target_display'), {});
        items.push({ id: g(x, 'id'), rule_id: g(x, 'rule_id'), severity: g(x, 'severity'), occurred_at: g(x, 'occurred_at'), ack: truthy(g(x, 'acknowledged_at')),
          target: { kind: g(target, 'kind'), ref: g(target, 'reference') }, workflow: g(or(g(x, 'workflow_display'), {}), 'reference') });
      });
      if (!truthy(got) || items.length >= (pyInt(or(g(or(body, {}), 'total'), 0)) || 0)) break;
    }
    if (total > items.length) partial.alertHistory = { kept: items.length, total };
    return [st, { items }];
  })();

  // 양식 상세(단계 · 블록: 평가지가 들어 있는지)
  const forms = src('formDetails') ? arr(g(or(data.approvalForms, {}), 'forms')).filter((x) => g(x, 'id') !== null) : [];
  const formReads = Promise.all(forms.map((f) => read(src('formDetails', [f.id]) as string, 'formDetails')));

  // 역할마다 부여된 관리 권한(「자원:행위」). 권한이 하나도 없는 역할은 부르지 않는다
  const roles = src('rolePermissions') ? arr(g(or(data.roles, {}), 'roles')).filter((x) => g(x, 'id') !== null) : [];
  const roleReads = Promise.all(roles.map(async (r): Promise<[St, string[] | null] | null> => {
    if (!truthy(g(r, 'permission_count'))) return null;
    const [s, body] = await read(src('rolePermissions', [r.id]) as string, 'rolePermissions');
    return [s, isDict(body) ? sortedSet(arr(or(body.permissions, [])).filter((x) => truthy(g(x, 'resource'))).map((x) => `${pyStr(g(x, 'resource'))}:${pyStr(g(x, 'action'))}`)) : null];
  }));

  // 데이터 분류마다 열람이 허용된 역할(역할 id 만, 사람은 수만)
  const cats = src('dataCategoryGrants') ? arr(g(or(data.dataCategories, {}), 'categories')).filter((x) => g(x, 'id') !== null) : [];
  const grantReads = Promise.all(cats.map(async (c): Promise<[St, J]> => {
    const [s, body] = await read(src('dataCategoryGrants', [c.id]) as string, 'dataCategoryGrants');
    if (!isDict(body)) return [s, null];
    const rid = (x: J) => (isDict(x) ? or(or(g(x, 'subject_id'), g(x, 'role_id')), g(x, 'id')) : x);
    const roleIds = arr(or(body.roles, [])).map((x) => pyStr(rid(x))).filter((x) => /^\d+$/.test(x)).map((x) => parseInt(x, 10));
    return [s, { roles: sortedSet(roleIds), users: pyLen(or(body.users, [])) }];
  }));

  // 토큰 한도 정책(꺼진 정책 포함, 200건씩 20쪽까지). 대상 이름 · 메모 · 만든 사람은 버린다. 이어서 활성 정책의 구성원 사용량(정책당 한 번, 50개까지)
  const tokenPolicies = (async () => {
    const policies: Dict[] = [];
    let st: St = 'absent';
    for (let page = 1; page <= 20 && src('tokenPolicies'); page++) {
      let body: J;
      [st, body] = await read(src('tokenPolicies', [], `page=${page}&page_size=200`) as string, 'tokenPolicies');
      if (!isDict(body)) break;
      const got = or(body.policies, []);
      arr(got).forEach((x) => policies.push(only(x, 'id', 'name', 'target_type', 'target_id', 'period_type', 'scope', 'agent_deploy_scope', 'model_provider', 'model_id',
        'token_limit', 'action_on_exceed', 'is_active')));
      if (!truthy(got) || page >= (pyInt(or(g(or(g(body, 'pagination'), {}), 'total_pages'), 1)) || 0)) break;
    }
    const active = src('tokenPolicyMembers') ? policies.filter((x) => truthy(x.is_active) && g(x, 'id') !== null).slice(0, 50) : [];
    const members = await Promise.all(active.map((pol) => read(src('tokenPolicyMembers', [pol.id]) as string, 'tokenPolicyMembers')));
    const byPolicy: Dict = {};
    const codes: St[] = src('tokenPolicyMembers') ? [] : ['absent'];
    members.forEach(([s, body], i) => {
      codes.push(s);
      if (isDict(body)) byPolicy[pyStr(active[i].id)] = {
        members: arr(or(body.members, [])).map((m) => only(m, 'user_id', 'used_tokens', 'included', 'governing')),
        member_count: g(body, 'member_count'), pool_used_tokens: g(body, 'pool_used_tokens') };
    });
    return { st, policies, members: byPolicy, membersSt: firstBad(codes) };
  })();

  // 실행 통계(90일): 요약 · 일별 · 실행 상위(서버 상한 50개) · 상태 · 실행 방식. 워크플로 이름은 버리고 식별자만 남긴다
  const top = (rows: J) => arr(or(rows, [])).map((x) => only(x, 'workflow_id', 'user_id', 'executions', 'avg_time_ms', 'max_peak_ram'));
  const executionStats = (async (): Promise<[St, J]> => {
    if (!src('executionStats')) return ['absent', undefined];
    const [st, body] = await read(src('executionStats', [], 'days=90&top_n=50') as string, 'executionStats');
    if (!isDict(body)) return [st, undefined];
    const tw = or(body.top_workflows, {});
    return [st, { ...only(body, 'summary', 'status_distribution', 'execution_type_distribution'),
      daily: arr(or(g(or(g(body, 'time_series'), {}), 'daily'), [])).map((x) => only(x, 'date', 'executions')),
      by_executions: top(g(tw, 'by_executions')), by_avg_time: top(g(tw, 'by_avg_time')) }];
  })();
  // 실패 통계(90일): 요약 · 상태 · 실패 상위(서버 상한 50개)
  const failureStats = (async (): Promise<[St, J]> => {
    if (!src('failureStats')) return ['absent', undefined];
    const [st, body] = await read(src('failureStats', [], 'days=90&top_n=50') as string, 'failureStats');
    if (!isDict(body)) return [st, undefined];
    return [st, { ...only(body, 'summary', 'status_distribution'),
      top: arr(or(body.top_failing_workflows, [])).map((x) => only(x, 'workflow_id', 'failures', 'error_count', 'partial_count')) }];
  })();
  // 토큰 사용량(90일): 사용자별 합계와 그 사용자가 실행한 Geny 별 횟수 · 토큰(200명씩 20쪽까지). 사람 이름은 버린다
  const tokenUsage = (async (): Promise<[St, J]> => {
    const users: Dict[] = [];
    let st: St = 'absent';
    for (let page = 1; page <= 20 && src('tokenUsage'); page++) {
      let body: J;
      [st, body] = await read(src('tokenUsage', [], `page=${page}&page_size=200&start_date=${day(90)}&end_date=${day(0)}`) as string, 'tokenUsage');
      if (!isDict(body)) break;
      const got = or(body.users, []);
      arr(got).forEach((x) => {
        const wu = or(g(x, 'workflow_usage'), {});
        users.push({ ...only(x, 'user_id', 'total_interactions', 'total_input_tokens', 'total_output_tokens', 'total_tokens', 'last_interaction'),
          workflow_usage: Object.fromEntries(Object.entries(isDict(wu) ? wu : {}).map(([n, v]) => [n, only(v, 'usage_count', 'input_tokens', 'output_tokens', 'total_tokens')])) });
      });
      if (!truthy(got) || page >= (pyInt(or(g(or(g(body, 'pagination'), {}), 'total_pages'), 1)) || 0)) break;
    }
    return [st, { users, days: 90 }];
  })();

  // 모델 → 그 모델을 쓰는 에이전트(사용 수 큰 순 60개까지). 색인의 워크플로 가운데 에이전트 관리 목록에 있는 것만 남긴다
  const wf = arr(g(or(data.agents, {}), 'workflows'));
  const listedIds = new Set<J>(wf.map((a) => g(a, 'workflow_id')));
  const count = (x: J) => pyInt(or(g(x, 'workflow_count'), 0)) || 0;
  const used = src('llmCatalogWorkflows') ? arr(g(or(data.llmCatalog, {}), 'items')).filter((x) => count(x) > 0 && g(x, 'id') !== null) : [];
  const usedTop = [...used].sort((a, b) => count(b) - count(a)).slice(0, 60);
  const modelReads = Promise.all(usedTop.map(async (it): Promise<[St, J[] | null]> => {
    const [s, body] = await read(src('llmCatalogWorkflows', [it.id]) as string, 'llmCatalogWorkflows');
    return [s, isDict(body) ? sortedSet(arr(or(body.workflows, [])).map((w) => g(w, 'workflow_id')).filter((w) => listedIds.has(w))) : null];
  }));

  // 결재 · 공유 · 도구 판정에 걸리는 에이전트만 정의를 읽는다(엔진 · 쓰는 모델 · 연결된 도구 노드 · 기억 사용). 결재 로그를 읽은 뒤에
  const definitions = approvalLog.then(async ([, log]) => {
    const seen = new Set<J>();
    arr(g(or(data.toolPermLogs, {}), 'logs')).forEach((x) => seen.add(g(x, 'workflow_id')));
    arr(g(or(data.toolPermExceptions, {}), 'exceptions')).forEach((x) => seen.add(g(x, 'workflow_id')));
    arr(g(or(data.inspections, {}), 'inspections')).forEach((x) => seen.add(g(x, 'workflowId')));
    arr(g(or(data.riskAgents, {}), 'workflows')).forEach((x) => { if (truthy(g(x, 'riskLevel'))) seen.add(g(x, 'workflowId')); });
    // 결재 문서의 대상 워크플로: app.* 는 workflow_id=<id>, agent.deploy 는 workflow:<id>
    arr(g(log, 'rows')).forEach((r) => {
      const m = /workflow_id=([^,|]+)|workflow:([^,|]+)/.exec(pyStr(or(g(r, 'target_ref'), '')));
      if (m) seen.add(m[1] ?? m[2]);
    });
    // 한도 초과 · 임박 · 개별 한도 · 보류 파일이 있는 Geny(40개까지)
    const hot = arr(g(or(data.genyLimits, {}), 'items')).filter((x) => listedIds.has(g(x, 'workflow_id'))
      && (['over', 'near'].includes(g(x, 'status')) || truthy(g(x, 'workspace_custom')) || truthy(g(x, 'sandbox_custom')) || (pyInt(or(g(x, 'held_files'), 0)) || 0) > 0)).map((x) => g(x, 'workflow_id'));
    hot.slice(0, 40).forEach((id) => seen.add(id));
    const pick = src('definitions') ? wf.filter((a) => truthy(g(a, 'workflow_id'))
      && (g(a, 'deployment_stage') !== 'idle' || truthy(g(a, 'is_shared')) || truthy(g(a, 'is_frozen')) || seen.has(g(a, 'workflow_id')))) : [];
    const defs = await Promise.all(pick.map(async (a) => {
      const [, body] = await read(src('definitions', [a.workflow_id], `user_id=${pyStr(or(g(a, 'user_id'), ''))}`) as string, 'definitions');
      if (!truthy(body)) return null;
      try {
        return definitionOf(body);
      } catch {
        return null;
      }
    }));
    const out: Dict = {};
    pick.forEach((a, i) => { if (defs[i] !== null) out[String(a.workflow_id)] = defs[i]; });
    return out;
  });

  // 활동 기록(최근 ACT_DAYS 일): 관리 대시보드 「전체 로그」를 하루씩 읽는다. 이 API 는 조회만 한다(쓰기 없음).
  // 한 번에 1000줄(쪽 × 크기)까지라, 하루가 넘치면 분류별로 다시 읽고 분류 하나가 넘치면 최근 1000줄만 남긴다(truncated).
  // 처음 읽을 때 요청 시간의 절반 가까이가 이 기록이라 뒤로 미룬다(나머지를 먼저 다 읽어 판을 먼저 보일 수 있게)
  const actUrl = src('activity');
  const actRead = async (d: string, cat = 'all') => {
    const got: J[] = [];
    let first: J = null;
    for (let page = 1; ; page++) {
      const [st, body] = await read(`${actUrl}?date_from=${d}&date_to=${d}&category=${cat}&page=${page}&page_size=${ACT_PAGE}`, 'activity', true);
      if (st !== 200 || !isDict(body) || truthy(body.failed)) return null;
      first = or(first, body);
      got.push(...arr(or(body.items, [])));
      if (!truthy(body.has_more)) {
        const counts: Record<string, J> = {};
        arr(or(g(first, 'categories'), [])).forEach((c) => { counts[String(g(c, 'key'))] = own(c, 'count') ? c.count : 0; });
        return { items: got, total: g(first, 'total'), counts, capped: truthy(body.capped) };
      }
    }
  };
  const actFull = async (d: string) => {
    const r = await actRead(d);
    if (r === null) return null;
    const trunc: string[] = [];
    let items = r.items;
    if (r.capped) {
      items = [];
      for (const [cat, n] of Object.entries(r.counts)) {
        if (!truthy(n)) continue;
        const one = await actRead(d, cat);
        if (one === null) return null;
        items.push(...one.items);
        if (one.capped) trunc.push(cat);
      }
    }
    return { items: items.map(trimAct), counts: r.counts, ...(trunc.length ? { truncated: trunc } : {}) };
  };
  // 앞서 읽은 확정된 날(오늘이 아닌 날)은 그대로 잇는다
  const carried = opt.carry && opt.carry.format === ACT_FORMAT ? opt.carry.days : {};
  const kept = (d: string, i: number): Dict | null => { const x = carried[d]; return i >= 1 && isDict(x) && x.final === true && Array.isArray(x.items) ? x : null; };
  const activity = actUrl ? Promise.all(Array.from({ length: ACT_DAYS }, (_, i) => kept(day(i), i) ?? actFull(day(i)))) : Promise.resolve(null);
  // 나머지를 기다리는 동안 활동 기록이 멈춤(수집 중단)으로 끝나도 처리하지 않은 거절로 남지 않게 한다. 결과는 아래에서 기다린다
  activity.catch(() => undefined);

  const [log, screenRes, alerts, formRes, roleRes, grantRes, tok, exec, fail, usage, modelRes, defs] = await Promise.all([
    approvalLog, screenReads, alertHistory, formReads, roleReads, grantReads, tokenPolicies, executionStats, failureStats, tokenUsage, modelReads, definitions]);

  // 원본 수집기와 같은 차례로 넣는다
  [status.approvalLog, data.approvalLog] = log;
  screenRes.forEach(([k, st, v]) => { status[k] = st; if (v !== undefined) data[k] = v; });
  [status.alertHistory, data.alertHistory] = alerts;
  data.formDetails = {};
  formRes.forEach(([, body], i) => { if (truthy(body)) data.formDetails[pyStr(forms[i].id)] = body; });
  data.rolePermissions = {};
  const roleCodes: St[] = src('rolePermissions') ? [] : ['absent'];
  roleRes.forEach((r, i) => {
    if (r === null) { data.rolePermissions[pyStr(roles[i].id)] = []; return; }
    roleCodes.push(r[0]);
    if (r[1] !== null) data.rolePermissions[pyStr(roles[i].id)] = r[1];
  });
  status.rolePermissions = firstBad(roleCodes);
  data.dataCategoryGrants = {};
  const grantCodes: St[] = src('dataCategoryGrants') ? [] : ['absent'];
  grantRes.forEach(([s, v], i) => { grantCodes.push(s); if (v !== null) data.dataCategoryGrants[pyStr(cats[i].id)] = v; });
  status.dataCategoryGrants = firstBad(grantCodes);
  status.tokenPolicies = tok.st;
  data.tokenPolicies = { policies: tok.policies };
  data.tokenPolicyMembers = tok.members;
  status.tokenPolicyMembers = tok.membersSt;
  status.executionStats = exec[0];
  if (exec[1] !== undefined) data.executionStats = exec[1];
  status.failureStats = fail[0];
  if (fail[1] !== undefined) data.failureStats = fail[1];
  [status.tokenUsage, data.tokenUsage] = usage;
  data.llmCatalogWorkflows = {};
  const modelCodes: St[] = src('llmCatalogWorkflows') ? [] : ['absent'];
  modelRes.forEach(([s, ids], i) => { modelCodes.push(s); if (ids !== null) data.llmCatalogWorkflows[pyStr(usedTop[i].id)] = ids.filter((w) => listedIds.has(w)); });
  status.llmCatalogWorkflows = firstBad(modelCodes);
  data.definitions = defs;
  const failedOf = () => Object.entries(status).filter(([, s]) => s !== 200 && s !== 'absent' && s !== 'quiet').map(([k]) => k);
  // 활동 기록을 뺀 나머지는 다 읽었다
  opt.onEarly?.({ readAt: stamp(), base: '', data: { ...data }, status: { ...status }, urls: Object.fromEntries(Object.entries(urls).filter(([k]) => k !== 'activity')), failed: failedOf(), ...(Object.keys(partial).length ? { partial: { ...partial } } : {}) });

  const act = await activity;
  const days: Dict = {};
  let actSt: St = actUrl ? 200 : 'absent';
  (act ?? []).forEach((r, i) => {
    if (r === null) actSt = 0;
    else days[day(i)] = { ...r, final: i >= 1, readAt: g(r, 'readAt') ?? stamp() };
  });
  status.activity = actSt;
  data.activity = { days: Object.fromEntries(Object.entries(days).sort(([a], [b]) => cmp(b, a))), windowDays: ACT_DAYS };

  return { readAt: stamp(), base: '', data, status, urls, failed: failedOf(), ...(Object.keys(partial).length ? { partial } : {}) };
}
