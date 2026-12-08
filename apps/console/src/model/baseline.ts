// 체계 하나(기준안)와 통제별 강화 선택. 실데이터 · Geny 시험 데이터 · 캔버스 시험 데이터가 같은 함수를 쓴다.
// 오브젝트는 아이디가 아니라 키(행위 키 · 설정 키 · 묶음 키 · 정책 종류 · 노출 경로)로 찾는다. 설치마다 다른 것은 조직 값(OrgValues)뿐이다.
// 대상이 없거나 값이 이미 같으면 패치를 만들지 않는다. 배열 순서: 기준안 설정 → 기준안 제품 보강 → 강화(STRICT_OPTIONS 순서, 각 옵션 안에서 설정 → 제품 보강).

import { placeOfType, isOffValue, onValueOf } from './schema';
import { World, type Baseline, type Link, type Obj, type Patch, type StrictOption, type Tier, type Val } from './world';

export interface OrgValues {
  mailDomain?: string;
  apiHosts?: string;
  /** 역할 id → 허용 묶음 id */
  grants?: Record<string, string[]>;
  /** 「모든 사용자」 권고 정책의 월 한도(토큰). 없으면 권고 정책의 값을 그대로 둔다. */
  tokenMonthly?: number;
}

export const STRICT_OPTIONS: StrictOption[] = [
  { id: 'upload-approval', label: '파일 업로드 결재', desc: '파일 저장소 업로드 · 임베딩을 결재 필수 · 결재선 고정으로 두고 에이전트 결과물 저장에도 같은 결재를 적용합니다.' },
  { id: 'toolperm-enforce', label: '도구 권한 막기', desc: '역할과 기본 적용 방식을 막기로 둡니다.' },
  { id: 'content', label: '내용 통제 확대', desc: '개인정보 · 금칙어 통제를 모델 입력 · 업로드까지 적용하고, 가드레일을 캔버스 에이전트 노드에도 켜며 가드레일이 실패한 경우 막습니다.' },
  { id: 'sandbox', label: '샌드박스 강화', desc: '셸 격리를 필수로 두고 바깥 인터넷 · 공용 패키지 저장소 연결을 차단하며 패키지는 허용 목록과 사내 미러로만 설치합니다.' },
  { id: 'toolperm-fine', label: '도구 권한 세분화', desc: '읽기 · 쓰기 묶음을 나누고, 회사 상한을 둡니다.' },
  { id: 'outbound-confirm', label: '외부 전송 확인', desc: '메시지 보내기 도구는 실행 전 사용자 확인을 거칩니다.' },
  { id: 'token', label: '토큰 한도 강화', desc: '경고만인 한도를 차단으로 두고 AI Chat 과 실행 한 번의 비용에도 한도를 적용합니다.' },
  { id: 'model', label: '모델 통제 강화', desc: '외부 모델은 지정한 역할만 사용하고 모델별 한도와 에이전트별 LLM 키를 둡니다.' },
  { id: 'resource', label: '자원 변경 결재', desc: '자원 삭제 · 초기화와 패키지 설치를 결재 대상으로 둡니다.' },
  { id: 'share', label: '공유 범위 제한', desc: '공유받은 에이전트의 정의 조회를 제한하고 대화 · 앱 공유의 누구나 범위를 차단합니다.' },
  { id: 'promotion', label: '운영 반입 통제', desc: '승인된 자원만 운영 환경에 반입하고 부서용 · 개인형 에이전트를 구분합니다.' },
  { id: 'storage', label: '저장소 암호화', desc: '저장소 암호화를 켜고 워커 파드의 비밀값을 Secret 참조로 전달합니다.' },
];

// 패치 위치: 그 종류의 관리 화면(설치의 화면 계약에서 찾은 것, buildBaseline 안에서 정한다). 배포 값은 관리 화면이 없다
const SB = '샌드박스 배포 값';
const PR = '제품 보강';
/** 가드레일 모듈의 내장 제공자(제품 사실). 설치가 선택지를 알려 주지 않을 때만, 제품 판을 확인한 경우에 쓴다 */
const GUARD_PROVIDER = 'qwen3guard';

/** 강화 선택 「파일 업로드 결재」가 다루는 행위(기준안은 두지 않는다). */
const UPLOAD_KEYS = ['filestore.upload', 'filestore.embed'];
/** 기준안은 설치의 결재 행위를 모두 결재 필수로 둔다(새 행위도: 무엇이 퍼지는지 모르는 행위는 막는 쪽으로). 강화 선택이 다루는 행위만 뺀다 */
const mustRequire = (key: unknown) => !UPLOAD_KEYS.includes(String(key));

/** 제품에 없는 결재 행위 중 강화 선택이 추가하는 것(행위 키 → 강화 선택). 나머지는 기준안 제품 보강이 추가한다. */
const STRICT_ACTION: Record<string, string> = { 'resource.purge': 'resource', 'package.install': 'resource', 'model.change': 'model', 'chat.share': 'share', 'env.promote': 'promotion' };

/** 한도 없는 자원에 두는 기본 한도: 타입 → 기본 한도 설정 키(그 설정이 제한 없음이면 설치의 배포 기본값으로). */
const RES_DEFAULT: Record<string, string> = { Workspace: 'AGENT_RESOURCE_WORKSPACE_DEFAULT_MB', AgentSandbox: 'AGENT_RESOURCE_SANDBOX_DEFAULT_MB' };

/** 제품 보강으로 생기는 설정의 닫힌 값(판단하지 못한 경우 막는 쪽). TOOL_PERMISSION_CEILING 은 강화(toolperm-fine).
 *  새 도구 기본값은 확인 전까지 막음. 읽기만 허용(read_only)은 도구마다 읽기 · 쓰기 분류(T37)가 생긴 뒤에 고를 수 있다. */
const CLOSE: Record<string, string> = {
  APPROVAL_POLICY_MISSING: 'block',
  DEPLOY_PUBLICATION_FALLBACK: 'block',
  RESTRICTED_TURN_ON_ERROR: 'stop',
  SUBAGENT_DEPLOY_MODE: 'guest_rules',
  RSI_TOOL_SECURITY: 'required',
  LLM_QUOTA_ON_ERROR: 'block',
  TOOL_PERMISSION_UNCLASSIFIED: 'narrowest',
  TOOL_NEW_ACTION_DEFAULT: 'hold',
  GENY_MEMORY_SCOPE: 'agent_user',
  SHARED_RUN_VERSION: 'publication',
  RSI_TURN_RECORDING: 'owner_turns',
  TOOL_STORE_RECALL: 'recall',
  SUPERUSER_RESOURCE_BYPASS: 'off',
  TOOL_PERMISSION_ADMIN_SCOPE: 'scoped',
  SANDBOX_EGRESS_POLICY: 'deny_internal',
  RUNNER_UNSAFE_START: 'refuse_start',
  RESOURCE_LIMIT_ON_ERROR: 'block',
  SANDBOX_SNAPSHOT_ON_OVERSIZE: 'alert_hold',
  LLM_CREDENTIAL_ON_ERROR: 'block',
  TOKEN_QUOTA_PER_AGENT: 'on',
  TOKEN_QUOTA_AUDIT_VIEW: 'on',
  RESOURCE_LIMIT_ADMIN: 'on',
  RESOURCE_ADMIN_AUDIT: 'on',
  RESOURCE_ADMIN_VIEW: 'on',
};

/** 강화 선택의 제품 보강으로 생기는 설정의 닫힌 값(강화 선택 → 설정 키 → 값). */
const STRICT_CLOSE: Record<string, Record<string, string>> = {
  'upload-approval': { AGENT_OUTPUT_UPLOAD_APPROVAL: 'follow_filestore' },
  sandbox: { SANDBOX_PACKAGE_ALLOWLIST: 'allowlist' },
  token: { TOKEN_QUOTA_INSTALL_TOTAL: 'on', EXECUTION_MAX_TOKENS: 'limited', EXECUTION_MAX_COST: 'limited' },
  model: { CONVERSATION_MODEL_SWITCH: 'catalog_locked' },
  share: { XGEN_SHARED_DEFINITION_WRITE_ONLY: 'true', SHARE_PUBLIC_AUDIENCE: 'blocked' },
  promotion: { AGENT_USAGE_SCOPE: 'department_personal' },
  storage: { SANDBOX_WORKER_SECRET_REF: 'secret_ref' },
};

const SUMMARY = '배포 · 공유 · 자산 등록 · 외부 노출 · 자원 용량을 결재로 연결하고, 토큰 한도는 모든 사용자에게 적용하며, 도구 권한은 기록만부터 시작합니다.';
const BULLETS = [
  '배포 · 재배포 · 공유 · 컬렉션 · 도구 게시 · 앱 공유 · 앱 API 배포 결재 필수, 결재선 고정',
  '배포는 위험도 평가지가 있는 결재선으로',
  '공유는 배포 결재를 따르고 공유 권한은 읽기만',
  '슈퍼유저도 결재를 거침(결재 면제 해제)',
  '도구 권한 켜기, 허용 묶음이 있는 역할은 기록만',
  '메일은 사내 도메인으로만',
  '에이전트 자원 용량 변경 결재 필수, 한도 없는 자원에 기본 한도 적용',
  '모든 사용자에게 토큰 한도 적용(차단)',
  '샌드박스 러너는 사용자별 워커 파드 · 내부 토큰 설정',
  '비활동 세션 만료 30분, refresh 토큰 회전',
  '제품 보강: 판단하지 못한 경우 막기, 샌드박스의 회사 DB · 플랫폼 내부 연결 차단, 결재 행위 추가, 호출자별 토큰 한도, 관리 API 의 키 원문 제외',
];

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const union = (...xs: unknown[]) => [...new Set(xs.flatMap((x) => (Array.isArray(x) ? x.map(String) : [])))];
/** 설정 값이 숫자 0 인가(빈 값은 0 이 아니다). */
const isZero = (v: unknown) => String(v ?? '').trim() !== '' && Number(v) === 0;

export function buildBaseline(objects: Obj[], links: Link[], org: OrgValues = {}): Baseline {
  const w = new World(objects, links);
  const AP = placeOfType('ApprovalAction'), LN = placeOfType('ApprovalLine'), FM = placeOfType('ApprovalForm'), TP = placeOfType('ToolBundle');
  const ENV = placeOfType('Setting'), GD = placeOfType('ControlPolicy'), CP = placeOfType('ControlPolicy'), RES = placeOfType('ResourceKind'), TQ = placeOfType('TokenQuotaPolicy');
  // 제품 코드 사실을 확인한 설치인가(아니면 사실에 기대는 값 · 묶음은 고르지 않는다)
  const factsOk = !objects.some((o) => o.props.unverified === true && typeof o.props.basis === 'string');
  const out: Patch[] = [];
  // 지금 만드는 패치의 수준 · 강화 선택 · 선행 조건
  let cur: { tier: Tier; option?: string; requires?: string[] } = { tier: 'base' };
  const meta = () => ({ ...(cur.tier === 'strict' ? { tier: cur.tier, option: cur.option } : {}), ...(cur.requires ? { requires: cur.requires } : {}) });

  // 기준안이 이미 만든 값: 강화가 같은 값을 다시 내지 않게 한다(설정 강화는 기준안 설정 뒤, 제품 보강 강화는 기준안 전체 뒤 값과 비교)
  const baseSetting = new Map<string, Val>();
  const baseAll = new Map<string, Val>();
  const before = (k: string, kind: 'setting' | 'product', orig: Val) => {
    const m = cur.tier === 'base' ? (kind === 'setting' ? null : baseAll) : kind === 'setting' ? baseSetting : baseAll;
    return m?.has(k) ? m.get(k) : orig;
  };
  const record = (k: string, kind: 'setting' | 'product', v: Val) => {
    if (cur.tier !== 'base') return;
    if (kind === 'setting') baseSetting.set(k, v);
    baseAll.set(k, v);
  };
  const set = (o: Obj | undefined, prop: string, value: Val, where: string, kind: 'setting' | 'product') => {
    if (!o) return;
    // 설치의 설정 카탈로그가 선택지를 알려 준 설정은 그 안의 값으로만 바꾼다(제품 사실의 이름표는 값의 뜻일 뿐 선택지 전체가 아니다)
    const opts = o.type === 'Setting' && prop === 'value' && kind === 'setting' && o.props.readFrom === 'catalog' && Array.isArray(o.props.optionValues) ? (o.props.optionValues as string[]) : [];
    if (opts.length && !opts.includes(String(value))) return;
    const k = `${o.id}|${prop}`;
    if (same(before(k, kind, o.props[prop]), value)) return;
    record(k, kind, value);
    out.push({ op: 'set', obj: o.id, prop, value, kind, where, ...meta() });
  };
  const add = (type: string, from: string, to: string, label: string, where: string, kind: 'setting' | 'product') => {
    const k = `${type}|${from}|${to}`;
    if (w.links.some((x) => x.type === type && x.from === from && x.to === to) || before(k, kind, false) === true) return;
    record(k, kind, true);
    out.push({ op: 'add', link: { type, from, to }, label, kind, where, ...meta() });
  };
  /** 기존 결재선이 있으면 비우고 연결, 없으면 연결만. */
  const route = (a: Obj, line: Obj, label: string, kind: 'setting' | 'product') => {
    if (w.out(a.id, 'routesTo').some((x) => x.id === line.id)) return;
    if (w.out(a.id, 'routesTo').length) out.push({ op: 'remove', link: { type: 'routesTo', from: a.id, to: '' }, label: `${a.title} 결재선 비우기`, kind, where: AP, ...meta() });
    out.push({ op: 'add', link: { type: 'routesTo', from: a.id, to: line.id }, label, kind, where: AP, ...meta() });
  };

  const actions = w.ofType('ApprovalAction');
  const setting = (key: string) => w.setting(key);
  const policies = (t: string) => w.ofType('ControlPolicy').filter((x) => x.props.policyType === t);
  const hasEval = (line: Obj) => w.out(line.id, 'usesForm').some((f) => w.out(f.id, 'evaluates').length > 0);
  const evalLine = w.ofType('ApprovalLine').find(hasEval);
  const deployAct = w.action('agent.deploy');
  const curDeploy = deployAct ? w.out(deployAct.id, 'routesTo')[0] : undefined;
  const deployLine = evalLine ?? curDeploy;
  const routed = new Set<string>();
  const sandboxes = w.ofType('Sandbox');
  const quotas = w.ofType('TokenQuotaPolicy');
  const forModel = (p: Obj) => w.out(p.id, 'forModel').length > 0;
  /** 제품에 있는 설정만 값을 바꾼다(제품에 없는 설정은 제품 보강이 닫는다). */
  const setValue = (key: string, value: string, where: string) => {
    const s = setting(key);
    if (s && s.props.exists !== false) set(s, 'value', value, where, 'setting');
  };
  /** 제품에 없는 결재 행위 추가: 제품 지원 · 결재 필수 · 결재선 고정 · 결재선을 함께 낸다.
   *  워크플로 예외는 대상 자원 주인이 결재한다(문서 n24: 워크플로 주인, DB 항목이면 DB 연결 주인도, 요청자 제외) */
  const addAction = (a: Obj) => {
    set(a, 'exists', true, AP, 'product');
    set(a, 'required', true, AP, 'product');
    set(a, 'lineLocked', true, AP, 'product');
    if (a.props.key === 'toolperm.exception') set(a, 'approverRule', 'owner', AP, 'product');
    else if (deployLine && !w.out(a.id, 'routesTo').length) add('routesTo', a.id, deployLine.id, `${a.title} → ${deployLine.title}`, AP, 'product');
  };
  const missingActions = actions.filter((a) => a.props.exists === false);
  /** 제품에 없는 설정 추가: 값 → 닫힌 값, 제품 지원 → 예, 실패한 경우 통과 → 아니요. 닿는 대상이 없는 설정(이 데이터에 대상 에이전트가 없는 경우)은 추가하지 않는다. */
  const closeSettings = (closed: Record<string, string>) => w.ofType('Setting').filter((s) => s.props.exists === false && String(s.props.key) in closed && w.out(s.id, 'configures').length > 0).forEach((s) => {
    set(s, 'value', closed[String(s.props.key)], PR, 'product');
    set(s, 'exists', true, PR, 'product');
    if (s.props.failOpen === true) set(s, 'failOpen', false, PR, 'product');
  });

  // ── 기준안 · 설정 ──
  // B1 퍼지는 행위는 결재 필수
  const live = actions.filter((a) => a.props.exists !== false);
  live.filter((a) => mustRequire(a.props.key) && a.props.required !== true).forEach((a) => set(a, 'required', true, AP, 'setting'));
  // B2a 배포는 위험도 평가지가 있는 결재선으로
  if (deployAct && deployAct.props.exists !== false && evalLine && curDeploy?.id !== evalLine.id) {
    route(deployAct, evalLine, `${deployAct.title} → 위험도 평가지가 있는 결재선`, 'setting');
    routed.add(deployAct.id);
  }
  // B2b 필수가 될 행위 중 기본 결재선이 없는 것 → 배포 결재선, B2c 결재선 고정
  const mustGate = live.filter((a) => a.props.required === true || mustRequire(a.props.key));
  if (deployLine) mustGate.filter((a) => !routed.has(a.id) && !w.out(a.id, 'routesTo').length).forEach((a) => add('routesTo', a.id, deployLine.id, `${a.title} → ${deployLine.title}`, AP, 'setting'));
  mustGate.filter((a) => a.props.lineLocked !== true).forEach((a) => set(a, 'lineLocked', true, AP, 'setting'));
  // B3 공유는 배포 결재를 따름
  set(setting('SHARE_POLICY'), 'value', 'DEPLOY_GATED', ENV, 'setting');
  // B3c 공유 권한은 읽기만(읽기 · 쓰기 공유를 받은 사용자가 워크플로 · 기억 · 작업 파일을 변경한다)
  if (setting('SHARE_PERMISSION_MODE')?.props.value === 'READ_WRITE_ALLOWED') setValue('SHARE_PERMISSION_MODE', 'READ_ONLY', ENV);
  // B3d 권한을 바꾸는 권한(관리 권한을 바꾸는 통제로 이어진 권한)은 슈퍼유저만 가진 역할에만 남긴다
  const plain = (role: Obj) => w.in(role.id, 'hasRole').some((p) => p.type === 'Person' && p.props.status === 'active' && p.props.isSuperuser !== true);
  w.ofType('ManageRight').filter((r) => w.out(r.id, 'governs').some((x) => x.type === 'ManageRight')).forEach((r) => {
    w.in(r.id, 'mayChange').filter((x) => x.type === 'Role' && plain(x)).forEach((role) => {
      const k = `mayChange|${role.id}|${r.id}`;
      if (before(k, 'setting', true) === false) return;
      record(k, 'setting', false);
      out.push({ op: 'remove', link: { type: 'mayChange', from: role.id, to: r.id }, label: `${role.title}에서 ${r.title} 빼기`, kind: 'setting', where: String(r.props.menu || placeOfType('Role')), ...meta() });
    });
  });
  // B3b 슈퍼유저 결재 면제 해제(문서 n16 · x1936326657: 고객사 운영은 끄는 것을 기본으로)
  set(setting('APPROVAL_SUPERUSER_EXEMPT'), 'value', 'false', AP, 'setting');
  // B4 도구 권한 판정 켜기(먼저 잠긴 묶음 · 예약 실행 신원 정리)
  const tp = setting('TOOL_PERMISSION');
  if (tp && tp.props.exists !== false) {
    cur = { tier: 'base', requires: ['locked-bundle', 'schedule-identity'] };
    set(tp, 'value', 'on', TP, 'setting');
    cur = { tier: 'base' };
  }
  // B5 역할별 허용 묶음, 허용 묶음이 있는 역할은 기록만
  const grantedRoles = new Set<string>();
  Object.entries(org.grants ?? {}).forEach(([rid, bids]) => {
    const r = w.get(rid);
    if (!r || r.type !== 'Role') return;
    bids.forEach((bid) => {
      const b = w.get(bid);
      if (!b || b.type !== 'ToolBundle') return;
      grantedRoles.add(rid);
      add('allows', rid, bid, `${r.title} 허용 묶음 · ${b.title}`, TP, 'setting');
    });
  });
  const allowRoles = w.ofType('Role').filter((r) => grantedRoles.has(r.id) || w.out(r.id, 'allows').length > 0);
  allowRoles.filter((r) => r.props.toolMode !== 'observe' && r.props.toolMode !== 'enforce').forEach((r) => set(r, 'toolMode', 'observe', TP, 'setting'));
  // B6 · B7 조직 값
  const smtp = setting('SMTP_ALLOWED_DOMAINS');
  if (org.mailDomain && smtp && !String(smtp.props.value ?? '').trim()) set(smtp, 'value', org.mailDomain, ENV, 'setting');
  const hosts = setting('XGEN_API_TARGET_ALLOW_HOSTS');
  if (org.apiHosts && hosts && !String(hosts.props.value ?? '').trim()) set(hosts, 'value', org.apiHosts, ENV, 'setting');
  // B8 켜진 가드레일은 실패한 경우 막기
  policies('guarder').filter((g) => g.props.enabled === true && g.props.failOpen === true).forEach((g) => set(g, 'failOpen', false, GD, 'setting'));
  // B9 공용 파드로 운영하는 러너는 사용자별 워커 파드로
  sandboxes.filter((s) => s.props.mode === 'legacy').forEach((s) => set(s, 'mode', 'control', SB, 'setting'));
  if (setting('SANDBOX_ROLE')?.props.value === 'legacy') setValue('SANDBOX_ROLE', 'control', SB);
  // B10 러너 내부 토큰 설정(빈 값이면 러너 API 가 인증 없이 열린다)
  setValue('SANDBOX_INTERNAL_TOKEN', 'set', SB);
  // B11 자원 기본 한도가 제한 없음이면 기본값으로, B12 한도 없는 샌드박스 · 작업 공간에 그 종류의 기본 한도 적용.
  // 사용량이 기본 한도 이상인 자원은 사용량보다 큰 가장 가까운 1,024MB 배수로 둔다(한도 초과가 새로 발생하지 않게)
  Object.entries(RES_DEFAULT).forEach(([type, key]) => {
    const s = setting(key);
    // 설치가 알려 준 배포 기본값(없으면 기본 한도를 정하지 못해 이 패치를 내지 않는다)
    const fallback = Number(s?.props.deployValue);
    if (isZero(s?.props.value) && fallback > 0) setValue(key, String(fallback), RES);
    const valueMB = Number(s?.props.value);
    const limit = valueMB > 0 ? valueMB : fallback;
    if (!(limit > 0)) return;
    w.ofType(type).filter((r) => r.props.quotaMB === 0).forEach((r) => {
      const used = Number(r.props.usedMB ?? 0);
      set(r, 'quotaMB', used >= limit ? (Math.floor(used / 1024) + 1) * 1024 : limit, RES, 'setting');
    });
  });
  // B13 모든 사용자 권고 정책 활성(모든 사용자 · 모든 모델 · 전체 배포 범위의 활성 차단 정책이 이미 있으면 켜지 않는다)
  const coversAll = (p: Obj) => p.props.active === true && p.props.targetType === 'all_users' && p.props.deployScope === 'all' && p.props.onExceed === 'block' && Number(p.props.tokenLimit) >= 1 && !forModel(p);
  if (!quotas.some(coversAll)) quotas.filter((p) => p.props.origin === 'recommended' && !forModel(p) && p.props.active !== true).forEach((p) => {
    if (org.tokenMonthly && org.tokenMonthly >= 1) set(p, 'tokenLimit', Math.round(org.tokenMonthly), TQ, 'setting');
    set(p, 'active', true, TQ, 'setting');
  });
  // B14 한도 0 인 활성 정책은 비활성(하나라도 있으면 모든 실행이 판정 불가로 중단된다)
  quotas.filter((p) => p.props.active === true && Number(p.props.tokenLimit) < 1).forEach((p) => set(p, 'active', false, TQ, 'setting'));
  // B15 비활동 세션 만료 30분, 슈퍼유저 대리 로그인 끄기
  // 비활동 만료: 설치가 알려 준 기본값(0 보다 클 때), 없으면 30분
  { const idle = setting('INACTIVITY_TIMEOUT_MIN'); if (isZero(idle?.props.value)) setValue('INACTIVITY_TIMEOUT_MIN', Number(idle?.props.defaultValue) > 0 ? String(idle!.props.defaultValue) : '30', ENV); }
  if (setting('SUPERUSER_IMPERSONATION_ENABLED')?.props.value === 'true') setValue('SUPERUSER_IMPERSONATION_ENABLED', 'false', ENV);
  // B16 refresh 토큰 회전 켜기(브라우저 로그인)
  if (setting('REFRESH_ROTATION_MODE')?.props.value === 'off') setValue('REFRESH_ROTATION_MODE', 'browser', ENV);
  // B17 에이전트 컴퓨터를 쓰는 설치: 모든 공인 주소로 열린 나가는 통신은 부분 허용으로, 넘김은 끔
  if (setting('XGEN_SANDBOX_BACKEND')?.props.value === 'vm') {
    const egress = String(setting('XGEN_VM_EGRESS_MODE')?.props.value ?? '');
    if (egress === 'open' || (egress === '' && setting('XGEN_VM_NETWORK')?.props.value === 'nat')) setValue('XGEN_VM_EGRESS_MODE', 'allowlist', ENV);
    else if (egress === '' && setting('XGEN_VM_FALLBACK')?.props.value !== 'off') setValue('XGEN_VM_FALLBACK', 'off', ENV);
  }

  // ── 기준안 · 제품 보강 ──
  // P0 배포 결재 양식에 평가지 연결(평가지가 있는 결재선이 없는 경우)
  if (!evalLine && curDeploy) {
    const form = w.out(curDeploy.id, 'usesForm')[0];
    const ev = w.ofType('EvaluationForm')[0];
    if (form && ev) {
      set(form, 'hasEvaluation', true, FM, 'product');
      set(ev, 'inApproval', true, FM, 'product');
      add('evaluates', form.id, ev.id, '배포 결재 양식에 평가지 연결', FM, 'product');
    }
  }
  // P1 제품에 없는 결재 행위 추가(강화 선택이 추가하는 행위는 그 선택에서)
  missingActions.filter((a) => !(String(a.props.key) in STRICT_ACTION)).forEach(addAction);
  // P2 결재선 단계는 역할로
  w.ofType('ApprovalLine').filter((x) => x.props.approverType === 'person').forEach((x) => set(x, 'approverType', 'role', LN, 'product'));
  // P3 판단하지 못한 경우 막는 설정 추가
  closeSettings(CLOSE);
  // P4 도구 권한 기능 추가
  if (tp && tp.props.exists === false) {
    set(tp, 'exists', true, TP, 'product');
    set(tp, 'value', 'on', TP, 'product');
  }
  // P5 샌드박스 공통 차단(회사 DB 대역 · 플랫폼 내부)
  const commonDeny = (s: Obj) => union(s.props.egressDeny, ['corp_db', 'platform_internal']);
  sandboxes.forEach((s) => set(s, 'egressDeny', commonDeny(s), PR, 'product'));
  // P6 예약 작업은 승인된 발행본으로, 도구 · 스크립트 작업도 통제를 거침
  w.ofType('Schedule').forEach((s) => {
    if (s.props.runsVersion === 'original') set(s, 'runsVersion', 'publication', placeOfType('Agent'), 'product');
    if ((s.props.kind === 'tool' || s.props.kind === 'script') && s.props.checked !== true) set(s, 'checked', true, PR, 'product');
  });
  // P7 노드 평문 비밀값 제거
  w.ofType('Agent').filter((a) => Array.isArray(a.props.plainSecrets) && a.props.plainSecrets.length).forEach((a) => set(a, 'plainSecrets', [], '제품 보강(노드 비밀값 → 자격 증명 저장소 참조)', 'product'));
  // P8 판정 밖 도구를 도구 권한 묶음으로
  w.ofType('AgentTool').filter((t) => t.props.judged === false).forEach((t) => set(t, 'judged', true, '제품 보강(도구 권한 묶음)', 'product'));
  // P9 서버 MCP 실행 자리 격리
  w.ofType('McpServer').filter((m) => m.props.location === 'server').forEach((m) => {
    set(m, 'hostSecrets', false, PR, 'product');
    set(m, 'hostAuth', true, PR, 'product');
  });
  // P10 외부 노출 경로
  w.ofType('Exposure').forEach((e) => {
    if (e.props.keyStorage === 'plain') set(e, 'keyStorage', 'hashed', PR, 'product');
    if (e.props.conversationId === 'caller_scoped') set(e, 'conversationId', 'server_issued', PR, 'product');
    if ((e.props.path === 'agent_api' || e.props.path === 'app_api') && e.props.keyPerCaller === false) set(e, 'keyPerCaller', true, PR, 'product');
    if (e.props.path === 'app_api' && e.props.metered === false) set(e, 'metered', true, PR, 'product');
    if (e.props.expiry === false) set(e, 'expiry', true, PR, 'product');
  });
  // P11 배포 API 로 열린 에이전트는 배포 단위 허용 묶음
  const apiExposed = new Set(w.ofType('Exposure').filter((e) => e.props.path === 'agent_api').flatMap((e) => w.out(e.id, 'exposes').map((x) => x.id)));
  w.ofType('Agent').filter((a) => a.props.stage === 'deployed' && apiExposed.has(a.id) && !w.out(a.id, 'deployAllows').length).forEach((a) => {
    w.out(a.id, 'callsTool').filter((t) => t.type === 'ToolBundle').forEach((b) => add('deployAllows', a.id, b.id, `${a.title} 배포 허용 묶음 · ${b.title}`, '제품 보강(배포 채널 설정)', 'product'));
  });
  // P12 사본 기록에 설치 패키지
  w.ofType('ReleaseRecord').filter((r) => r.props.envListed === false).forEach((r) => set(r, 'envListed', true, PR, 'product'));
  // P13 결재 문서에 정의 지문(그래프 지문). 진행 중인 배포 결재도 상신 시 고정한다
  w.ofType('Agent').filter((a) => a.props.stage === 'deployed').forEach((a) => {
    const pub = w.in(a.id, 'derivedFrom').find((c) => c.props.variant === 'publication');
    const hash = (pub && w.out(pub.id, 'releasedAs').map((r) => String(r.props.definitionHash ?? '')).find(Boolean)) || '결재 시 기록';
    w.out(a.id, 'recordedAs').filter((r) => r.props.status === 'approved' && !r.props.definitionHash).forEach((r) => set(r, 'definitionHash', hash, PR, 'product'));
  });
  w.ofType('Agent').filter((a) => a.props.stage === 'pending').forEach((a) => {
    w.out(a.id, 'recordedAs').filter((r) => r.props.status === 'pending' && !r.props.definitionHash).forEach((r) => set(r, 'definitionHash', '상신 시 기록', PR, 'product'));
  });
  // P14 한도 없는 자원 종류에 관리 화면 정책 한도
  w.ofType('ResourceKind').filter((r) => r.props.limitBy === 'none').forEach((r) => set(r, 'limitBy', 'policy', PR, 'product'));
  // P15 주인 할당량으로 집계되는 외부 호출에 호출자별 한도
  w.ofType('Exposure').filter((e) => e.props.quotaOwner === 'owner' && e.props.callerQuota === false).forEach((e) => set(e, 'callerQuota', true, PR, 'product'));
  // P16 관리 API 응답에서 키 원문 제외, P17 원문 보관 키에 만료(노출 경로의 키는 P10 이 닫는다), P18 교체 절차와 발급 기록
  w.ofType('AuthKey').forEach((k) => {
    if (k.props.adminReadable === true) set(k, 'adminReadable', false, PR, 'product');
    // 빈 값인 경우 기동을 거부하면 무인증으로 열리지 않는다
    if (k.props.emptyOpen === true) set(k, 'emptyOpen', false, PR, 'product');
    const plain = k.props.storage === 'plain' || k.props.storage === 'env';
    if (plain && k.props.lifetime === 'none' && !w.out(k.id, 'authenticates').some((x) => x.type === 'Exposure')) set(k, 'lifetime', 'fixed', PR, 'product');
    if (k.props.rotation === 'none') set(k, 'rotation', 'manual', PR, 'product');
    if ((k.props.issueLog === 'log' || k.props.issueLog === 'none') && k.props.unit !== 'call') set(k, 'issueLog', 'table', PR, 'product');
  });

  // 시스템 상태가 GPU 연산 사용률과 모델별 점유량을 제공하게 되면 측정 가능해진다
  w.ofType('Gpu').filter((g) => g.props.utilKnown === false).forEach((g) => set(g, 'utilKnown', true, PR, 'product'));

  // ── 강화 선택 ──
  const strict = (option: string, requires?: string[]) => { cur = { tier: 'strict', option, ...(requires ? { requires } : {}) }; };
  /** 그 강화 선택이 추가하는 제품에 없는 결재 행위와 설정. */
  const strictProduct = (option: string) => {
    missingActions.filter((a) => STRICT_ACTION[String(a.props.key)] === option).forEach(addAction);
    closeSettings(STRICT_CLOSE[option] ?? {});
  };

  strict('upload-approval');
  ['filestore.upload', 'filestore.embed'].forEach((key) => {
    const a = w.action(key);
    if (!a || a.props.exists === false) return;
    set(a, 'required', true, AP, 'setting');
    set(a, 'lineLocked', true, AP, 'setting');
    if (deployLine && !w.out(a.id, 'routesTo').length) add('routesTo', a.id, deployLine.id, `${a.title} → ${deployLine.title}`, AP, 'setting');
  });
  strictProduct('upload-approval');

  strict('toolperm-enforce', ['role-missing']);
  allowRoles.forEach((r) => set(r, 'toolMode', 'enforce', TP, 'setting'));
  set(setting('TOOL_PERMISSION_DEFAULT_MODE'), 'value', 'enforce', TP, 'setting');

  strict('content');
  const piiSet = new Map(policies('pii').map((p) => [p.id, union(p.props.points, ['chat_input', 'model_input', 'upload'])]));
  policies('pii').forEach((p) => set(p, 'points', piiSet.get(p.id)!, CP, 'setting'));
  policies('forbidden').forEach((p) => set(p, 'points', union(p.props.points, ['chat_input', 'model_input']), CP, 'setting'));
  policies('guarder').forEach((g) => {
    set(g, 'enabled', true, GD, 'setting');
    set(g, 'failOpen', false, GD, 'setting');
  });
  const guard = setting('GUARDER_PROVIDER');
  // 가드레일 제공자: 설치가 알려 준 선택지 가운데 첫 제공자, 선택지가 없으면 제품 사실의 내장 제공자(제품 판을 확인한 경우만)
  const guardOpts = (Array.isArray(guard?.props.optionValues) ? (guard!.props.optionValues as string[]) : []).filter((v) => v && v !== 'none');
  const guardPick = guardOpts[0] ?? (factsOk ? GUARD_PROVIDER : undefined);
  if (guard && guardPick && ['', 'none'].includes(String(guard.props.value ?? ''))) set(guard, 'value', guardPick, GD, 'setting');
  // 캔버스 에이전트는 노드의 안전 필터 적용을 켜야 가드레일을 거친다
  w.ofType('Agent').filter((a) => a.props.engine === 'canvas' && a.props.guarder === false).forEach((a) => set(a, 'guarder', true, '캔버스 에이전트 노드', 'setting'));
  policies('pii').forEach((p) => set(p, 'points', union(piiSet.get(p.id), ['sandbox', 'device', 'memory']), PR, 'product'));
  policies('guarder').forEach((g) => set(g, 'onGeny', true, PR, 'product'));
  policies('prompt').filter((p) => p.props.exists === false).forEach((p) => {
    set(p, 'exists', true, PR, 'product');
    set(p, 'enabled', true, PR, 'product');
    w.ofType('Agent').filter((a) => a.props.stage === 'deployed').forEach((a) => add('appliesTo', p.id, a.id, '프롬프트 보호 적용 · 배포된 에이전트', PR, 'product'));
  });

  strict('sandbox');
  set(setting('SANDBOX_SHELL_CONFINE'), 'value', 'require', SB, 'setting');
  sandboxes.forEach((s) => set(s, 'confine', 'require', SB, 'setting'));
  setValue('PIP_INDEX_URL', 'mirror', SB);
  sandboxes.forEach((s) => set(s, 'egressDeny', union(commonDeny(s), ['internet', 'pkg_public']), PR, 'product'));
  set(setting('SANDBOX_EGRESS_POLICY'), 'value', 'allowlist', PR, 'product');
  strictProduct('sandbox');

  // 회사 상한이 SSH 를 잠그면 SSH 를 쓰는 에이전트와 사용 중인 예외가 바로 막히므로 잠긴 묶음 정리가 먼저다
  strict('toolperm-fine', ['locked-bundle']);
  w.ofType('ToolBundle').filter((b) => {
    const fx = Array.isArray(b.props.effects) ? b.props.effects : [];
    return b.props.locked !== true && fx.includes('read') && (fx.includes('write') || fx.includes('outbound'));
  }).forEach((b) => set(b, 'rwSplit', true, PR, 'product'));
  const ceiling = setting('TOOL_PERMISSION_CEILING');
  set(ceiling, 'exists', true, PR, 'product');
  // 회사 상한 밖에 두는 묶음: 원격 서버에서 실행하는 성격의 묶음(제품 사실)
  const remote = w.ofType('ToolBundle').filter((b) => Array.isArray(b.props.effects) && (b.props.effects as string[]).includes('remote'));
  if (remote.length) set(ceiling, 'value', remote.map((b) => String(b.props.key)).join(','), PR, 'product');
  remote.forEach((b) => set(b, 'locked', true, PR, 'product'));

  strict('outbound-confirm');
  // 밖으로 내보내기만 하는 묶음(메일 · 메시지 보내기)은 실행 전 사용자 확인
  w.ofType('ToolBundle').filter((b) => { const fx = Array.isArray(b.props.effects) ? (b.props.effects as string[]) : []; return fx.includes('outbound') && !fx.includes('read'); }).forEach((b) => set(b, 'hitl', true, PR, 'product'));

  strict('token');
  quotas.filter((p) => p.props.active === true && Number(p.props.tokenLimit) >= 1 && p.props.onExceed === 'warn').forEach((p) => set(p, 'onExceed', 'block', TQ, 'setting'));
  setValue('AI_CHAT_QUOTA_SCOPE', 'all', ENV);
  // 제공사의 실행당 비용 상한이 0(상한 없음)이면 5 USD
  w.ofType('Setting').filter((x) => /_MAX_BUDGET_USD$/.test(String(x.props.key)) && isZero(x.props.value)).forEach((x) => setValue(String(x.props.key), '5', String(x.props.menu ?? ENV)));
  strictProduct('token');

  strict('model');
  w.ofType('LlmModel').filter((m) => m.props.network === 'external' && m.props.roleScope === 'all' && w.in(m.id, 'uses').some((a) => a.type === 'Agent')).forEach((m) => set(m, 'roleScope', 'roles', placeOfType('LlmModel'), 'setting'));
  quotas.filter((p) => p.props.origin === 'recommended' && forModel(p)).forEach((p) => set(p, 'active', true, TQ, 'setting'));
  setValue('LLM_CREDENTIAL_BINDING_ENABLED', 'true', ENV);
  strictProduct('model');

  strict('resource');
  strictProduct('resource');

  strict('share');
  strictProduct('share');

  strict('promotion');
  strictProduct('promotion');

  strict('storage');
  // 켜는 값은 설치의 선택지에서(켜고 끄는 판은 true, 방식을 고르는 판은 꺼짐이 아닌 첫 방식)
  { const enc = setting('XGEN_STORAGE_ENCRYPTION_ENABLED'); if (enc && isOffValue(enc.props.value)) setValue('XGEN_STORAGE_ENCRYPTION_ENABLED', onValueOf(enc.props.optionValues), ENV); }
  strictProduct('storage');

  return { summary: SUMMARY, bullets: BULLETS, options: STRICT_OPTIONS, patches: out };
}
