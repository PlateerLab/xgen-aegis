// Geny 회귀 시험 데이터(화면에는 안 나옴): 플랫폼 고정 사실(코드에서 읽은 설정 · 도구 · 노출 경로 · 메뉴)의 원본이자 엔진 회귀 시험용 데이터.
// develop 코드의 거버넌스 장치를 온톨로지 인스턴스로 옮긴 것. 코드 사실 오브젝트(CODE_FACT_IDS)와 CODE_FACT_LINKS 는 실데이터 어댑터도 그대로 가져온다.
// 운영 값(결재 필수 여부 · 공유 정책 · 면제 · 도구 권한 · 통제 정책 · 메일 도메인)은 2026-11-25 관리 화면과 설정 API 에서 읽은 값이다.
// 자원 종류 · 토큰 관리 뎁스 · 인증 토큰 · 키는 xgen-workflow develop b5c77e2 · xgen-workflow-sandbox develop 424db07 코드에서 읽은 사실이다(근거 속성에 파일 · 줄).
// 조직 · 사용자 · 에이전트 이름과 수치는 가상 값이다.

import { FACT_EVIDENCE } from './geny-evidence';
import { buildBaseline } from '../model/baseline';
import type { CaseData, Link, Obj } from '../model/world';

const o = (id: string, type: string, title: string, props: Obj['props'] = {}): Obj => ({ id, type, title, props });

/** 이 파일의 제품 코드 사실을 읽은 판(가지 · 저장소별 커밋). 어댑터는 설치가 돌리는 제품 판(인프라의 제품 이미지 경로)과 맞춰 보고,
 * 다르거나 알 수 없으면 사실에 「판 확인 안 됨」을 붙인다(규칙은 그 항목으로 공백을 열거나 닫지 않는다) */
export const FACT_BASIS = { branch: 'develop', commits: { 'xgen-workflow': 'b5c77e2', 'xgen-workflow-sandbox': '424db07', 'xgen-core': 'ab6bf8c', 'xgen-mcp-station': '4113af5' } as Record<string, string> };

/** 근거 글의 저장소 표시(model/evidence.ts): 제품 저장소 이름(제품이 정한 이름이라 설치마다 같다) */
export const EVIDENCE_REPOS: Record<string, string> = { WF: 'xgen-workflow', SBX: 'xgen-workflow-sandbox', CORE: 'xgen-core', MCP: 'xgen-mcp-station' };

/** 서버에서 도는 MCP(mcp-station) 사실: MCP 서버 프로세스가 스테이션의 환경 변수 전체(플랫폼 비밀값 포함)를 물려받고, 세션 생성 API 에 인증이 없다.
 * 어댑터가 판 확인을 거쳐 정의에 연결된 서버 MCP 에 붙인다(확인 안 된 판이면 「판 확인 안 됨」) */
export const MCP_SERVER_FACTS = { props: { location: 'server', hostSecrets: true, hostAuth: false }, evidence: 'MCP service/mcp_manager/process_manager.py:188 · controller/mcpController.py:193-194' };

/** 설명 글 속 배포 값 자리 {KEY:코드 기본값}. 설치 값(vals)을 알면 그 값, 모르면 코드 기본값이라고 적는다. vals 가 없으면(시험 데이터) 코드 기본값 그대로 */
export function fillDeploy(t: string, vals?: Map<string, string>, verified = true): string {
  return t.replace(/\{([A-Z0-9_]+):([^}]*)\}/g, (_m, k: string, def: string) => {
    const v = vals?.get(k);
    if (v !== undefined && v !== '') return /^\d+$/.test(v) ? Number(v).toLocaleString('ko-KR') : v;
    return vals ? `${def}(코드 기본값${verified ? '' : ', 판 확인 안 됨'})` : def;
  });
}
/** 배포 값 자리가 있는 사실의 원문(아이디 → 속성 → 글). 어댑터가 설치 값으로 다시 채운다 */
export const DEPLOY_TEMPLATES: Record<string, Record<string, string>> = {};
const l = (type: string, from: string, to: string, order?: number): Link => ({ type, from, to, order });

/** 도구 묶음의 성격(xgen-workflow service/tool_permission/kinds.py). */
export const BUNDLE_EFFECTS: Record<string, string[]> = { rag: ['read'], rag_index: ['write'], db: ['read', 'database'], file: ['read', 'write'], web: ['read', 'write', 'outbound', 'http'], msg: ['outbound'], git: ['read', 'write', 'outbound'], work: ['read', 'write', 'outbound'], api: ['read', 'write', 'outbound', 'http'], mcp: ['read', 'write', 'outbound'], image: ['write'], workflow: ['execute'], ssh: ['execute', 'remote'], pgmcp: ['read', 'write', 'database'] };
/** 따로 준비할 것 없이 켜져 있는 Geny 기본 도구 패밀리(제품 사실: builtin_tools.py 웹 도구). */
export const ALWAYS_ON_FAMILIES: string[] = ['web'];
/** 코드에서 잠근 묶음(역할 설정이나 워크플로 예외로 열 수 없다, 제품 사실). */
export const CODE_LOCKED_BUNDLES: string[] = ['pgmcp'];

/** 제품 결재 행위와 자원 종류의 연결(자원 종류 아이디, 행위 키). 그 키의 결재 대상 행위 Object 가 있는 데이터에서만 잇는다. */
export const RESOURCE_GATES: [string, string][] = [
  ['rk-sandbox', 'agent.resources'], ['rk-workspace', 'agent.resources'], ['rk-reslimit', 'agent.resources'],
  ['rk-toolperm', 'toolperm.policy'], ['rk-toolperm', 'toolperm.exception'], ['rk-toolstore', 'tool.publish'],
  ['rk-mcp', 'mcp.connect'], ['rk-ssh', 'ssh.register'], ['rk-schedule', 'job.create'],
  ['rk-db', 'db.create'], ['rk-db', 'db.share'],
  ['rk-collection', 'collection.create'], ['rk-collection', 'collection.upload'], ['rk-collection', 'collection.update'],
  ['rk-filestore', 'filestore.upload'], ['rk-filestore', 'filestore.embed'],
  ['rk-appshare', 'app.share'], ['rk-appapi', 'app.api_deploy'], ['rk-appapi', 'app.api_redeploy'],
  ['rk-appserver', 'app.server_deploy'], ['rk-appserver', 'app.server_redeploy'],
  ['rk-release', 'agent.deploy'], ['rk-release', 'agent.redeploy'], ['rk-agentshare', 'agent.share'],
  ['rk-apitool', 'api.register'], ['rk-voicebot', 'agent.deploy'], ['rk-vm', 'agent.computer_spec'], ['rk-vm', 'agent.network'],
];

/** 운영 설정이 닿는 대상(설정 아이디, 대상 아이디). 이 파일의 links 와 어댑터가 함께 쓰고, 양끝이 있는 것만 잇는다. */
export const SETTING_TARGETS: [string, string][] = [
  // 제품에 없는 통제
  ['set-runnerguard', 'sbx'], ['set-runnerguard', 'rk-runner'], ['set-podsecrets', 'rk-podsecret'], ['set-podsecrets', 'sbx'],
  ['set-reslimitfail', 'rk-sandbox'], ['set-reslimitfail', 'rk-workspace'], ['set-snapover', 'rk-snapshot'],
  ['set-pkgallow', 'rk-pkg'], ['set-pkgallow', 'rk-pyenv'], ['set-pkgallow', 'gt-pkg'],
  ['set-defview', 'rk-agentshare'], ['set-sharepublic', 'rk-chatshare'], ['set-sharepublic', 'rk-appshare'], ['set-agentscope', 'rk-release'],
  ['set-convmodel', 'rk-model'], ['set-llmkeyfail', 'rk-llmkey'],
  ['set-tq-install', 'td-1'], ['set-tq-agent', 'td-6'], ['set-tq-audit', 'td-1'], ['set-tq-audit', 'rk-quota'],
  ['set-turntokens', 'td-7'], ['set-turntokens', 'rk-turn'], ['set-turncost', 'td-7'], ['set-outputgate', 'rk-output'],
  ['set-reslimitadmin', 'rk-reslimit'], ['set-resaudit', 'rk-reslimit'], ['set-resview', 'rk-reslimit'],
  // 배포 값
  ['set-sbxrole', 'sbx'], ['set-sbxrole', 'rk-runner'], ['set-sbxtoken', 'sbx'], ['set-sbxtoken', 'key-runner'],
  ['set-pkgindex', 'rk-pkgindex'], ['set-pkgindex', 'rk-pyenv'], ['set-turnidle', 'td-7'], ['set-turnwall', 'td-7'],
  ['set-appllm', 'rk-appllm'], ['set-appllm', 'gt-app'], ['set-gc', 'rk-wsversions'],
  // 관리 화면 값
  ['set-wsdefault', 'rk-workspace'], ['set-wsdefault', 'rk-reslimit'], ['set-wsmax', 'rk-reslimit'],
  ['set-sbxdefault', 'rk-sandbox'], ['set-sbxdefault', 'rk-reslimit'], ['set-sbxmax', 'rk-reslimit'],
  ['set-encrypt', 'rk-workspace'], ['set-encrypt', 'rk-snapshot'], ['set-encrypt', 'rk-filestore'],
  ['set-aichatquota', 'td-1'],
  ['set-llmdisabled', 'rk-model'], ['set-llmbinding', 'rk-llmkey'], ['set-inactivity', 'key-session'], ['set-impersonate', 'key-session'],
  ['set-toolfamilies', 'rk-builtin'], ['set-agentbuilder', 'rk-agentbuilder'], ['set-agentbuilder', 'gt-self'],
  ['set-kbttl', 'rk-collection'], ['set-fsttl', 'rk-filestore'],
  // 공유 권한 방식 · 배포 해제된 에이전트의 공유
  ['set-shareperm', 'rk-agentshare'], ['set-shareundeploy', 'rk-agentshare'],
  // 에이전트 컴퓨터(VM): 실행 위치 · 넘김 · 네트워크 · 나가는 통신 · 앱 서빙 · 항상 켜 두기
  ['set-vmbackend', 'rk-vm'], ['set-vmbackend', 'sbx'], ['set-vmfallback', 'rk-vm'], ['set-vmnetwork', 'rk-vm'], ['set-vmegress', 'rk-vm'], ['set-vmegress', 'rk-outbound'],
  ['set-vmappserving', 'rk-vm'], ['set-vmappserving', 'rk-appshare'], ['set-vmalwayson', 'rk-vm'],
  // LLM CLI · 세션
  ['set-refreshrotate', 'key-session'],
  // 배포 값 스위치
  ['set-freeze', 'rk-copy'], ['set-freeze', 'rk-freezesnap'], ['set-appsenabled', 'rk-app'], ['set-appllmenabled', 'rk-appllm'], ['set-appidle', 'rk-app'],
  ['set-workcache', 'rk-sandbox'], ['set-mcplogkeep', 'rk-mcp'],
  // 기존 설정이 닿는 자원 종류 · 뎁스(set-rsi 는 RSI Geny 가 있는 데이터에서만 대상이 생기도록 두지 않는다)
  ['set-quotafail', 'td-1'], ['set-quotafail', 'rk-appllm'], ['set-egress', 'rk-outbound'], ['set-memscope', 'rk-memory'],
  ['set-recall', 'rk-toolstore'], ['set-rsirec', 'rk-evolution'], ['set-deployfb', 'rk-release'], ['set-deployfb', 'rk-retired'],
  ['set-sharerun', 'rk-agentshare'], ['set-share', 'rk-agentshare'], ['set-unclassified', 'rk-builtin'],
  ['set-frozenfail', 'rk-chatsbx'], ['set-frozenfail', 'rk-copy'], ['set-confine', 'rk-isolation'], ['set-toolperm', 'rk-toolperm'],
];

/** RESOURCE_GATES 를 그 데이터에 있는 결재 대상 행위 Object 로 풀어 gatedBy 링크로 만든다. */
export function gateLinks(objects: Obj[]): Link[] {
  const ids = new Set(objects.map((x) => x.id));
  const byKey = new Map(objects.filter((x) => x.type === 'ApprovalAction').map((x) => [String(x.props.key), x.id]));
  return RESOURCE_GATES.filter(([r, key]) => ids.has(r) && byKey.has(key)).map(([r, key]) => l('gatedBy', r, byKey.get(key)!));
}

// ── 플랫폼 사실: 자원 종류(코드에서 읽은 단위 · 한도 출처 · 변경 권한 · 남는 기록). 건수는 실데이터 어댑터가 채운다 ──
type RkText = { limit: string; changeBy: string; records: string; onFail: string; evidence: string; facts?: Obj['props'] };
const rk = (key: string, family: string, unit: string, title: string, limitBy: string, changeLog: string, adminView: boolean, t: RkText, instanceType = '') => {
  if (/\{[A-Z0-9_]+:/.test(t.limit)) DEPLOY_TEMPLATES[`rk-${key}`] = { limit: t.limit };
  return o(`rk-${key}`, 'ResourceKind', title, { key, family, unit, instanceType, limitBy, limit: fillDeploy(t.limit), changeBy: t.changeBy, changeLog, records: t.records, adminView, onFail: t.onFail, evidence: t.evidence, ...t.facts });
};
const DEPLOY_ONLY = '배포 설정으로만 변경합니다.';
/** 사용자 전용 워커 파드의 한도 글(유휴 회수 시간은 파드 재고 응답의 값) */
const WORKER_POD_LIMIT = 'CPU {SANDBOX_WORKER_CPU_LIMIT:2,000m} · 메모리 {SANDBOX_WORKER_MEM_LIMIT:32Gi} · 디스크 {SANDBOX_WORKER_DISK_LIMIT:30Gi} 이고 유휴 {SANDBOX_WORKER_IDLE_TTL_S:600}초 뒤 회수합니다(배포 값 SANDBOX_WORKER_*).';
const UNSEEN = '확인하지 못했습니다.';

const RESOURCE_KINDS: Obj[] = [
  // 샌드박스 계열
  rk('runner', 'sandbox', 'install', '러너 서비스 역할', 'na', 'none', true, {
    limit: '역할은 배포 값 SANDBOX_ROLE(control · worker · legacy, 기본 legacy)로 정합니다. 결재 대상이 아닌 배포 값입니다.',
    changeBy: DEPLOY_ONLY,
    records: '파드 로그와 러너 상태 조회(/health)에만 남습니다.',
    onFail: '역할을 지정하지 않은 경우 격리 없는 공용 파드로 기동하고 오류 로그만 남깁니다. workflow 가 러너에 연결하지 못한 경우 실행을 중단합니다.',
    evidence: 'SBX app/core/settings.py:103-123,217-219 · app/main.py:150-158 · WF editor/geny_bridge/sandbox_mount.py:15-20,38-67',
  }, 'Sandbox'),
  rk('workerpod', 'sandbox', 'user', '사용자 전용 워커 파드', 'deploy', 'log', true, {
    limit: WORKER_POD_LIMIT,
    changeBy: '한도는 배포 설정으로만 변경합니다. 파드 삭제는 관리자 쓰기 권한(admin.agentflow-manage:write)으로 결재 없이 실행합니다.',
    records: '파드 라벨과 파드 로그에 남고 삭제는 workflow 로그에만 남습니다. 감사 표 기록은 없습니다.',
    onFail: '디스크 한도를 넘은 경우 파드가 축출되어 그 사용자의 모든 실행이 중단됩니다. 암호화 설정을 판정하지 못한 경우 파드를 만들지 않습니다.',
    evidence: 'SBX app/runner/orchestrator.py:1-21,231-285,288-319 · app/core/settings.py:145-165 · WF controller/workflow/endpoints/geny_resources.py:1066-1070',
  }),
  rk('podsecret', 'sandbox', 'user', '워커 파드에 실리는 자격증명', 'na', 'none', false, {
    limit: '파드 명세에 저장소 접근 키 · 저장소 루트 계정 · 저장소 암호화 키 · 러너 내부 토큰이 값으로 실립니다. DB · Redis 자격은 싣지 않습니다.',
    changeBy: DEPLOY_ONLY,
    records: '파드 명세에 값이 그대로 남아 네임스페이스에서 파드를 조회할 수 있는 계정에 보입니다.',
    onFail: '해당 없음',
    evidence: 'SBX app/runner/orchestrator.py:72-114,195-221,245-266',
  }),
  rk('sandbox', 'sandbox', 'agent_user', '샌드박스', 'instance', 'partial', true, {
    limit: '에이전트별 한도 → 플랫폼 기본값 → 배포 값({AGENT_RESOURCE_SANDBOX_DEFAULT_MB:20,480}MB) 순으로 적용하고 주인이 올릴 수 있는 상한은 {AGENT_RESOURCE_SANDBOX_MAX_MB:61,440}MB 입니다. 0 은 제한 없음입니다.',
    changeBy: '한도는 주인(상한 안에서) · 슈퍼유저 · 관리자 쓰기 권한이 변경합니다. 용량 변경만 결재 대상이고 비우기 · 삭제는 결재 없이 실행합니다.',
    records: '한도 변경은 변경 이력 표(agent_resource_limit_changes)와 결재 원장에 남습니다. 비우기 · 삭제는 러너 로그에만 남습니다.',
    onFail: '한도를 넘은 경우 삭제 명령만 실행합니다. 한도 표를 읽지 못한 경우 배포 설정 값으로 진행하고, 사용량을 측정하기 전에는 통과합니다.',
    evidence: 'SBX app/runner/quota_gate.py:1-12,68-82 · app/runner/sessions.py:2086-2115 · WF editor/geny_bridge/agent_resource_limits.py:1-18,36-47,452-495',
  }, 'AgentSandbox'),
  rk('sbxmem', 'sandbox', 'conversation', '샌드박스 메모리', 'deploy', 'none', false, {
    limit: '세션 상한은 {SANDBOX_SESSION_MEM_LIMIT:16Gi} 입니다(배포 값 SANDBOX_SESSION_MEM_LIMIT). 파드 한도의 90%에 닿으면 가장 큰 명령 하나를 중단합니다.',
    changeBy: DEPLOY_ONLY,
    records: '러너 로그와 중단된 명령 결과의 사유 문구에만 남습니다.',
    onFail: '감시가 동작하지 않는 경우 커널이 그룹 전체를 종료해 같은 사용자의 다른 대화도 함께 중단됩니다.',
    evidence: 'SBX app/runner/memguard.py:1-54,391-461 · app/core/settings.py:154-160',
  }),
  rk('chatsbx', 'sandbox', 'conversation', '대화 샌드박스', 'deploy', 'log', false, {
    limit: '유휴 {SANDBOX_CHAT_SESSION_TTL_S:3,600}초 뒤 삭제합니다(배포 값 SANDBOX_CHAT_SESSION_TTL_S). 작업 공간 한도와 샌드박스 한도 판정의 대상이 아닙니다.',
    changeBy: DEPLOY_ONLY,
    records: '러너 로그에만 남습니다.',
    onFail: '실행 중인 경우 회수하지 않습니다. 대화 id 가 비어 있는 경우 에이전트 단위 샌드박스를 사용합니다.',
    evidence: 'SBX app/runner/sessions.py:218-249,2233-2276 · app/core/settings.py:96-101 · WF editor/geny_bridge/agent_resource_limits.py:211-213',
  }),
  rk('snapshot', 'sandbox', 'agent_user', '보관본', 'deploy', 'log', true, {
    limit: '보관 상한은 {SANDBOX_SNAPSHOT_MAX_GB:20}GB(배포 값 SANDBOX_SNAPSHOT_MAX_GB, 샌드박스 한도가 더 크면 그 값)이고 보관 주기는 300초입니다.',
    changeBy: '상한과 주기는 배포 설정으로만 변경합니다. 목록 조회는 관리자 읽기, 정리는 관리자 쓰기 권한으로 결재 없이 실행합니다.',
    records: '러너 로그와 저장소 객체에만 남습니다.',
    onFail: '상한을 넘은 경우 보관을 건너뛰고 경고만 남깁니다. 저장소가 응답하지 않는 경우 보관본이 없다고 판정하지 않고 실행을 중단합니다.',
    evidence: 'SBX app/storage/snapshots.py:1-30,57-67,792-798 · app/core/settings.py:57-70 · WF controller/workflow/endpoints/geny_resources.py:912-928,995-998',
  }, 'Snapshot'),
  rk('pyenv', 'sandbox', 'install', '파이썬 환경', 'deploy', 'partial', true, {
    limit: '환경 캐시 {SANDBOX_ENV_CACHE_MAX_GB:20}GB · 빌드 {SANDBOX_ENV_BUILD_TIMEOUT_S:900}초(배포 값)이고 패키지는 256개까지입니다. 설치를 제한하는 허용 목록이 없습니다.',
    changeBy: '에이전트가 도구로 직접 만듭니다. 캐시 삭제는 관리자 쓰기 권한으로 실행합니다.',
    records: '환경 표(geny_tool_environments)에 상태 · 크기 · 마지막 사용 시각이 남습니다. 관리자의 캐시 삭제 · 회수는 프로세스 로그에만 남습니다.',
    onFail: '환경을 복원하지 못한 경우 도구 실행은 오류로 끝나고 셸은 기본 인터프리터로 실행됩니다.',
    evidence: 'SBX app/runner/envs.py:244-308,382-426 · app/core/settings.py:41-49 · WF editor/geny_bridge/python_env.py:1-7',
  }),
  rk('pkg', 'sandbox', 'agent', '즉석 설치 · 시스템 패키지', 'code', 'none', false, {
    limit: '시스템 패키지는 64개까지이고 선언한 패키지는 연결할 때마다 다시 적용합니다. 파이썬 · npm 즉석 설치에는 개수 한도가 없습니다.',
    changeBy: '에이전트가 실행 중 직접 설치합니다(워커 파드는 root 로 실행).',
    records: '작업 공간의 선언 파일 외에 설치 기록이 없습니다.',
    onFail: '공용 파드에서는 시스템 패키지를 설치하지 못하고 사유를 반환합니다.',
    evidence: 'WF editor/geny_bridge/system_packages.py:1-32,44-56 · SBX app/runner/overlay.py:48-52 · app/runner/exec.py:270-309',
  }),
  rk('pkgindex', 'sandbox', 'install', '패키지 저장소', 'deploy', 'none', false, {
    limit: '배포 값 PIP_INDEX_URL · UV_INDEX_URL · NPM_CONFIG_REGISTRY 등으로 지정합니다. 지정하지 않은 경우 공용 저장소를 사용합니다.',
    changeBy: DEPLOY_ONLY,
    records: '기록이 없습니다.',
    onFail: '저장소에 연결하지 못한 경우 에이전트에게 관리자 문의 안내를 반환합니다.',
    evidence: 'SBX app/runner/package_index.py:1-17,25-51,58-78 · app/runner/orchestrator.py:83-84',
  }),
  rk('isolation', 'sandbox', 'install', '실행 격리', 'deploy', 'none', false, {
    limit: '배포 값 SANDBOX_SHELL_CONFINE(off · auto · require, 기본 auto)로 정합니다. 명령마다 세션 계정과 마운트 격리를 적용합니다.',
    changeBy: DEPLOY_ONLY,
    records: '러너 상태 조회(/health)의 격리 상태에만 표시됩니다.',
    onFail: '계정 격리와 마운트 격리를 모두 적용하지 못한 경우 명령을 실행하지 않습니다.',
    evidence: 'SBX app/runner/confine.py:1-52,67-86 · app/runner/identity.py:1-27 · app/api/routes.py:66-79',
  }),
  rk('terminal', 'sandbox', 'agent', 'IDE 터미널', 'deploy', 'none', false, {
    limit: '에이전트당 8개 · 파드당 64개이고 조회하는 사용자가 없으면 1,800초 뒤 닫습니다(배포 값).',
    changeBy: '한도는 배포 설정으로만 변경합니다. 주인 또는 슈퍼유저만 엽니다.',
    records: '터미널에서 변경한 파일은 출처 ide 로 작업 공간 색인에 남습니다. 터미널에서 실행한 명령과 한도 변경 기록은 없습니다.',
    onFail: '권한이 없는 경우 열지 않습니다.',
    evidence: 'SBX app/core/settings.py:178-184 · app/runner/terminals.py:65-80 · WF controller/workflow/endpoints/geny_ide.py:26,51',
  }),
  rk('vm', 'sandbox', 'install', '에이전트 컴퓨터(VM)', 'setting', 'table', true, {
    limit: '관리자 설정 XGEN_SANDBOX_BACKEND 가 vm 이면 모든 에이전트가, 에이전트마다 고름이면 지정된 에이전트가 자기 컴퓨터(VM)에서 실행됩니다. 네트워크(proxy · nat · none), 나가는 통신 정책(차단 · 부분 허용 · 전체 허용), 사용자당 항상 켜 두기 한도, 앱 서빙 위치를 설정으로 정합니다. 값이 비어 있으면 기존 샌드박스를 사용합니다.',
    changeBy: '관리자 설정으로 변경합니다. 에이전트마다의 사양 · 나가는 통신 · 실행 환경은 관리자가 바로 바꾸고, 관리자가 아닌 주인은 사유를 적어 결재로 요청합니다(사양 변경 · 에이전트 컴퓨터 사용은 agent.computer_spec, 없으면 agent.resources · 나가는 대상 추가는 agent.network). 관리자의 조건 규칙이 자동 승인할 수 있습니다. XGEN_VM_USE_APPROVAL 을 off 로 두면 주인이 결재 없이 에이전트 컴퓨터로 바꾸고, 기존 샌드박스로 되돌리기는 늘 결재 없이 합니다.',
    records: 'control 이 본 일(컴퓨터 생성 · 삭제 · 복원 · 이동 · 사양 변경 · 나가는 통신 변경 · 보관 등)은 30초마다 관리자 감사 로그 표(admin_audit_logs)에 시스템 수행자로 옮겨 남고, 관리자 조작(컴퓨터 삭제 · 백업 · 사양 · 나가는 통신 · 실행 환경 변경 등)은 수행자 · 접속 주소와 함께 남습니다. 기록에 실패해도 조작은 진행합니다.',
    onFail: 'VM 서버에 연결하지 못한 경우 기존 샌드박스로 넘겨 실행하고, 넘어간 턴은 작업 공간 원본만으로 실행합니다(XGEN_VM_FALLBACK 을 off 로 두면 실패로 알립니다). 나가는 통신 정책이 차단 · 부분 허용인 에이전트는 넘기지 않습니다.',
    evidence: 'CORE@6cab9fe config/sub_config/geny_vm_config.py:46-62,63-77,88-104,121-131,231-242,287-301,326-335,346-355 · WF@501adaf7 editor/geny_bridge/vm_sandbox.py:139-160,179-181,218-227,799-813 · editor/geny_bridge/vm_runtime.py:12-17,81-83 · controller/workflow/endpoints/geny_agent_resources.py:483-510,561-579,610-628,763-790,1125-1148,1406-1409 · editor/geny_bridge/vm_resources.py:741-791 · editor/geny_bridge/vm_network.py:651,959-964 · service/approval/service.py:310-329,680-730 · service/vm_audit.py:1-17,39-73,149-186,195-211,424-468,500-524 · main.py:895-905 · controller/workflow/endpoints/geny_resources.py:2056-2061,2759-2770',
  }),

  // 저장 · 기억
  rk('workspace', 'storage', 'agent', '작업 공간', 'instance', 'partial', true, {
    limit: '에이전트별 한도 → 플랫폼 기본값 → 배포 값({AGENT_RESOURCE_WORKSPACE_DEFAULT_MB:10,240}MB) 순으로 적용하고 주인이 올릴 수 있는 상한은 {AGENT_RESOURCE_WORKSPACE_MAX_MB:102,400}MB 입니다. 파일 하나는 1,024MB 까지입니다.',
    changeBy: '한도는 주인(상한 안에서) · 슈퍼유저 · 관리자 쓰기 권한이 변경합니다. 용량 변경만 결재 대상이고 삭제 · 회수는 결재 없이 실행합니다.',
    records: '한도 변경은 변경 이력 표와 결재 원장에, 파일은 출처 · 버전과 함께 색인에 남습니다. 삭제 · 회수는 workflow 로그에만 남습니다.',
    onFail: '한도에 닿은 경우 파일을 삭제하지 않고 보류합니다. 사용량을 읽지 못한 경우 모두 저장합니다.',
    evidence: 'WF editor/geny_bridge/workspace_store.py:13-22,56-75 · agent_resource_limits.py:1-18,208-253 · controller/workflow/endpoints/geny_resources.py:1133-1151',
  }, 'Workspace'),
  rk('wsversions', 'storage', 'install', '버전 보관과 blob 회수', 'deploy', 'log', true, {
    limit: '이전 버전은 5개 · {XGEN_CLOUD_GC_VERSION_DAYS:90}일 보관하고 회수 한 번에 10,000개 · 전체의 25%까지 삭제합니다(XGEN_CLOUD_GC_*).',
    changeBy: '값은 설정 저장소와 환경 변수로 정하고 관리 화면 항목이 없습니다. 회수 실행은 관리자 쓰기 권한으로 결재 없이 실행합니다.',
    records: 'workflow 로그에만 남습니다.',
    onFail: '참조 집합을 모으지 못한 경우 삭제하지 않습니다. 후보가 상한이나 비율을 넘은 경우 중단하고 보고만 합니다.',
    evidence: 'WF editor/geny_bridge/blob_gc.py:1-65,78-106 · controller/workflow/endpoints/geny_resources.py:1157-1161,1286-1304',
  }),
  rk('reslimit', 'storage', 'install', '에이전트 자원 한도 정책', 'policy', 'table', true, {
    limit: '작업 공간 · 샌드박스의 기본 한도와 사용자 최대 네 값을 정합니다.',
    changeBy: '기본값과 사용자 최대는 관리자 쓰기 권한이 결재 없이 변경하고 저장 즉시 모든 에이전트에 적용됩니다.',
    records: '정책 표(agent_resource_policy)와 변경 이력 표에 변경 주체 · 사유 · 이전 값과 변경 값이 남습니다.',
    onFail: '결재 정책을 읽지 못한 경우 결재 없이 변경합니다. 결재선이 없는 경우 변경을 거부합니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/agent_resource_limits.py:44-47,108-140,352-361,386-424,452-495,576-632 · controller/workflow/endpoints/geny_resources.py:664,1565-1596 · controller/workflow/endpoints/geny_agent_resources.py:320-368 · service/approval/service.py:521-547',
  }),
  rk('memory', 'storage', 'agent', '에이전트 기억', 'none', 'none', true, {
    limit: '용량 한도가 없습니다.',
    changeBy: '쓰기는 주인 · 슈퍼유저(노트 편집은 읽기 · 쓰기 공유도), 초기화는 주인만 실행합니다. 결재 대상이 아닙니다.',
    records: '기억 내용(노트 · 벡터 · 문서) 외에 변경 감사 기록이 없습니다.',
    onFail: '기억 표에 쓰지 못한 경우 5분 동안 기억 없이 실행합니다.',
    evidence: 'WF editor/geny_bridge/memory_vault.py:1-28,91-95,262-270,513-528 · controller/workflow/endpoints/geny_memory.py:40,52,615',
  }, 'AgentMemory'),
  rk('convmemory', 'storage', 'conversation', '대화 기억(단기)', 'na', 'none', false, {
    limit: '한도가 없습니다. 대화를 삭제하면 그 대화의 기록과 기억 지도 노트를 함께 삭제합니다.',
    changeBy: '대화 삭제 권한을 따릅니다.',
    records: '대화 기억 표(geny_memory_turns · geny_memory_summaries)에 내용이 남습니다.',
    onFail: '정리에 실패해도 대화 삭제는 진행하고 로그만 남깁니다.',
    evidence: 'WF editor/geny_bridge/memory_vault.py:600-634 · controller/chatController.py:812-816',
  }),
  rk('memorymap', 'storage', 'agent', '기억 지도', 'code', 'none', false, {
    limit: '답 유효기간 14일 · 선조회 8초 · 노트 300개까지 조회합니다(코드 상수).',
    changeBy: '에이전트 편집 권한으로 노드 설정에서 켭니다(기본 꺼짐).',
    records: '답 노트가 기억 노트로 남습니다.',
    onFail: '선조회가 시간을 넘은 경우 기억 없이 실행합니다.',
    evidence: 'WF editor/geny_bridge/memory_map.py:1-58',
  }),

  // 도구 · 연결
  rk('builtin', 'tool', 'install', '기본 도구 패밀리', 'deploy', 'none', false, {
    limit: '패밀리 8종(웹 · 파싱 · SSH · 워크플로 · 파일 · 셸 · 음성 · 에이전트 만들기)을 설정 값 GENY_TOOLS_<패밀리>_ENABLED 로 켜고 끕니다. 설정하지 않은 패밀리는 허용입니다. 관리 화면의 설정 목록에는 이 키가 없습니다.',
    changeBy: DEPLOY_ONLY,
    records: '기록이 없습니다.',
    onFail: '설정을 읽지 못한 경우 환경 변수를 따르고 그 값도 없으면 허용합니다.',
    evidence: 'WF editor/geny_bridge/builtin_tools.py:1-36,61-70,91-101 · agent_builder.py:45',
  }, 'AgentTool'),
  rk('toolperm', 'tool', 'install', '역할별 도구 권한', 'policy', 'table', true, {
    limit: '묶음 14종을 역할별로 허용하고 적용 방식(기록만 · 막기)을 정합니다. 파일 · 셸 · 파싱 · 음성 패밀리는 판정하지 않습니다.',
    changeBy: '역할 관리 권한으로 결재 없이 변경합니다.',
    records: '판정 기록 표(tool_permission_logs)에 통과 · 막힘 · 위반(통과) · 설정 변경이 남습니다.',
    onFail: '신원 없는 호출과 잠긴 묶음은 항상 막습니다. 막기가 적용될 수 있는 상태에서 정책을 읽지 못한 경우 막습니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/tool_permission_wrap.py:1-15,53-57 · service/tool_permission/guard.py:1-19 · service/tool_permission/kinds.py:1-14,36-104 · controller/node/toolPermissionController.py:41-42,135-156,178-197',
  }, 'ToolBundle'),
  rk('forged', 'tool', 'agent', '자작 도구', 'code', 'table', true, {
    limit: '실행 시간은 기본 60초 · 최대 600초이고 출력은 200,000자까지입니다(코드 상수).',
    changeBy: '에이전트가 직접 만들고 화면에서는 주인과 읽기 · 쓰기 공유 사용자가 변경합니다. 등록은 결재 대상이 아닙니다.',
    records: '도구 표(geny_tool_specs)에 호출 수 · 오류 수 · 마지막 사용 시각이 남습니다.',
    onFail: UNSEEN,
    evidence: 'WF@501adaf7 editor/geny_bridge/forged_tools.py:1-20,40-53,418-444 · editor/geny_bridge/server_host.py:58-73 · controller/workflow/endpoints/geny_tools.py:261-332 · pyproject.toml:90 · ART@v4.111.2 src/xgen_agent_runtime/host/forged_tools.py:80-90,216-219',
  }),
  rk('usertool', 'tool', 'user', '공용 도구', 'code', 'table', false, {
    limit: '번들은 5MiB 까지입니다(코드 상수).',
    changeBy: '본인이 자작 도구를 공용 도구로 승격합니다. 결재 대상이 아닙니다.',
    records: '공용 도구 표(geny_user_tools)와 번들 아티팩트가 남습니다.',
    onFail: UNSEEN,
    evidence: 'WF editor/geny_bridge/user_tools.py:1-21,44-48 · SBX app/runner/shared_tools.py:43-47',
  }),
  rk('toolstore', 'tool', 'install', '도구 스토어', 'na', 'table', true, {
    limit: '한도가 없습니다. 게시물은 게시 시점의 사본이고 승인 전에는 목록에 보이지 않습니다.',
    changeBy: '게시자 본인이 게시하고, 결재 목록에서 도구 게시가 필수이면 결재를 거칩니다.',
    records: '스토어 표(geny_tool_store_meta)의 결재 상태와 결재 원장에 남습니다.',
    onFail: '결재 정책을 읽지 못한 경우 결재 필수로 둡니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/tool_store.py:1-16,61,64-82,159-167 · service/approval/service.py:200-214',
  }),
  rk('mcp', 'tool', 'install', 'MCP', 'na', 'table', true, {
    limit: '한도가 없습니다. 도구 권한 묶음 mcp 로 판정합니다.',
    changeBy: 'MCP 관리 권한(admin.mcp-station:manage)으로 결재 없이 등록합니다.',
    records: '호출 기록 표(mcp_call_logs)에 호출 1건마다 한 행이 남습니다(인자와 결과는 저장하지 않음).',
    onFail: UNSEEN,
    evidence: 'WF controller/mcpController.py:250,279,333 · service/mcp_usage/schema.py:1-19 · service/tool_permission/kinds.py:84-87',
  }, 'McpServer'),
  rk('ssh', 'tool', 'user', 'SSH 서버', 'code', 'none', false, {
    limit: '사용자당 50대 · 개인키 32KiB 까지입니다(코드 상수). 개인 설정이 없는 사용자는 배포 값 GENY_SSH_SERVERS 의 전역 목록을 같은 자격증명으로 사용합니다.',
    changeBy: '본인만 등록하고 삭제합니다. 결재 대상이 아닙니다.',
    records: '서버 등록 정보(자격증명은 암호문)와 도구 판정 기록이 남습니다. 접속 · 명령 기록은 없습니다.',
    onFail: '개인 설정 조회에 실패한 경우 전역 목록을 사용합니다.',
    evidence: 'WF editor/geny_bridge/user_ssh_store.py:1-13,30-40 · builtin_tools.py:88,144-199 · controller/workflow/endpoints/user_ssh.py:9,50-123',
  }, 'SshServer'),
  rk('pcfolder', 'tool', 'conversation', '사용자 PC 폴더', 'code', 'partial', false, {
    limit: '대화당 폴더 32개까지입니다(코드 상수). 범위는 기기가 호출마다 자기 장부로 다시 확인합니다.',
    changeBy: '본인이 대화에 폴더를 연결합니다.',
    records: '대화 · 기기별 폴더 연결 표(xgen_conversation_folders)만 남습니다. 기기에서 실행한 도구 호출 기록은 없습니다.',
    onFail: '응답하지 않는 기기는 런타임이 판정합니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/user_pc.py:1-16 · editor/geny_bridge/conversation_folders.py:1-18,29-34',
  }),
  rk('db', 'tool', 'user', 'DB 연결', 'instance', 'table', true, {
    limit: '연결마다 읽기 전용 · 허용 쿼리 종류 · 행 수 상한을 정합니다.',
    changeBy: 'DB 연결 관리 권한으로 생성 · 공유하고 결재를 거칩니다.',
    records: '연결 표, 에이전트 DB 트랜잭션 로그, 결재 원장에 남습니다. 에이전트의 데이터 조회는 데이터 접근 기록(agent_data_access_logs)에 에이전트 · 데이터 원본 · 사용자 · 부서 · 행 수 · IP 로 남습니다.',
    onFail: '결재 정책을 읽지 못한 경우 결재 없이 진행합니다.',
    evidence: 'WF controller/workflow/dbConnection/dbConnectionController.py:1137,1690-1717,2341-2346 · service/approval/service.py:115-136 · service/citation/schema.py:46-63',
  }, 'DbConnection'),
  rk('apitool', 'tool', 'user', 'API 도구', 'none', 'partial', true, {
    limit: '등록 개수 한도가 없습니다. 호출 대상은 바깥 HTTP 호출 정책의 허용 호스트로 제한합니다.',
    changeBy: '사용자가 직접 등록 · 수정 · 삭제합니다. 결재 대상이 아닙니다.',
    records: '등록한 도구 정의가 저장되고 호출은 도구 권한 판정 기록(API 묶음)에 남습니다. 등록 · 변경 이력은 남지 않습니다.',
    onFail: UNSEEN,
    evidence: 'WF controller/tools/toolStorageController.py:709,912,1143',
  }, 'ApiTool'),
  rk('collection', 'tool', 'user', '지식 컬렉션', 'setting', 'table', true, {
    limit: '보관 기한을 관리자 설정으로 정합니다(KNOWLEDGE_TTL_*).',
    changeBy: '생성 · 문서 업로드 · 갱신은 결재를 거칩니다.',
    records: '컬렉션의 결재 상태와 결재 원장에 남습니다. 에이전트의 검색은 데이터 접근 기록(agent_data_access_logs)에 남습니다.',
    onFail: '적용에 실패해도 결재를 되돌리지 않고 적용 오류로 남깁니다.',
    evidence: 'WF service/approval/service.py:21-27,98-112,139-158,235-258',
  }, 'Collection'),
  rk('filestore', 'tool', 'user', '파일 저장소', 'setting', 'table', true, {
    limit: '보관 기한을 관리자 설정으로 정합니다(FILESTORE_TTL_*).',
    changeBy: '업로드 · 임베딩은 결재를 거칩니다. 에이전트 결과물 저장은 결재를 거치지 않습니다.',
    records: '업로드 요청 표(filestore_upload_requests)와 결재 원장에 남습니다.',
    onFail: '적용에 실패해도 결재를 되돌리지 않고 적용 오류로 남깁니다.',
    evidence: 'WF service/approval/service.py:259-273 · service/agent_outputs.py:1-13 · controller/workflow/endpoints/filestore_preview.py:80',
  }, 'FileStore'),

  // 실행 · 예약 · 앱
  rk('schedule', 'exec', 'user', '예약 작업', 'none', 'table', false, {
    limit: '개수 한도가 없습니다. 최소 간격은 60초입니다.',
    changeBy: '에이전트를 실행할 권한이 있는 사용자가 도구로 등록합니다. 결재 대상이 아닙니다.',
    records: '예약 표(geny_agent_tasks)와 실행 로그(schedule_execution_logs)에 남습니다. 설치 전체 목록 API 가 없어 건별 조회는 에이전트별 작업 목록으로만 할 수 있습니다.',
    onFail: '권한이 없는 경우 등록하지 않습니다.',
    evidence: 'WF editor/geny_bridge/agent_jobs.py:1-21,176,462-514 · service/schedule/scheduler_service.py:242-244',
  }, 'Schedule'),
  rk('trigger', 'exec', 'conversation', '트리거 큐', 'code', 'table', false, {
    limit: '실행 30분을 넘은 항목은 중단으로 표시하고 대기는 15분까지입니다(코드 상수).',
    changeBy: '시스템이 처리합니다.',
    records: '예약 표(geny_agent_tasks)에 trigger 종류로 남습니다.',
    onFail: '파드가 종료된 경우 다음 등록 때 회수합니다.',
    evidence: 'WF editor/geny_bridge/trigger_queue.py:1-32,47-55',
  }),
  rk('turn', 'exec', 'call', '턴과 실행 예산', 'code', 'table', false, {
    limit: '턴 하나에 모델 호출 5,000회 · 도구 호출 20,000회 · 결과 1GiB, 유휴 600초 · 상한 43,200초입니다. 토큰 · 비용 한도는 0(무제한)으로 고정되어 있습니다.',
    changeBy: '시간 두 값만 배포 설정으로 변경하고 횟수 · 토큰 · 비용 · 동시 실행 값은 코드 상수입니다.',
    records: '실행 기록 표(execution_io · execution_meta)에 남습니다.',
    onFail: '예산을 넘은 경우 턴을 종료합니다. 입장 제어 저장소에 연결하지 못한 경우 실행하지 않습니다.',
    evidence: 'WF editor/geny_bridge/server_host.py:30-56,843-855 · service/execution_budget/budget.py:11-32,116-131 · service/execution_budget/admission.py:130-137',
  }),
  rk('app', 'exec', 'app', '앱', 'code', 'table', false, {
    limit: '에이전트당 200개, 파일 합계 4MiB, 포트 20000~29999 입니다(코드 상수).',
    changeBy: '에이전트가 도구로 만들고 실행합니다. 서빙 중지와 공개는 주인이 실행합니다.',
    records: '앱 폴더가 작업 공간 색인에, 실행 로그가 앱 로그 파일에 남습니다. 앱 폴더의 상태 파일(SQLite)은 색인에 들어가지 않습니다.',
    onFail: '한도를 넘은 샌드박스에서는 앱을 시작하지 않습니다.',
    evidence: 'WF editor/geny_bridge/apps.py:26-50,607 · app_tools.py:1-28 · SBX app/runner/services.py:73-100',
  }, 'AgentApp'),
  rk('appdata', 'exec', 'app', '앱 데이터(상태 파일)', 'code', 'none', false, {
    limit: '앱 폴더의 SQLite 같은 상태 파일은 작업 공간 색인에 들어가지 않습니다. 앱 API 배포를 봉인할 때 파일당 2GiB 까지 사본을 만듭니다(코드 상수).',
    changeBy: '에이전트와 앱 서버 코드가 직접 씁니다. 결재 대상이 아닙니다.',
    records: '작업 공간 색인과 변경 이력에 남지 않습니다. 에이전트가 파일 저장소 · DB 자료를 앱 데이터로 옮기면 공유 링크와 앱 API 로 나갈 수 있습니다.',
    onFail: UNSEEN,
    evidence: 'SBX app/runner/runtime_snapshot.py:1-16,36',
  }),
  rk('appshare', 'exec', 'app', '앱 공유 링크 · 앱 스토어', 'na', 'table', false, {
    limit: '공유 범위는 XGEN 사용자 또는 누구나이고 기본값은 누구나입니다. 만료가 없습니다.',
    changeBy: '주인만 링크를 만들고 범위를 넓히는 경우 앱 공유 결재를 거칩니다.',
    records: '앱 폴더의 공유 표식 파일, 앱 스토어 표, 결재 원장에 남습니다.',
    onFail: '결재 정책을 읽지 못한 경우 결재 없이 진행합니다.',
    evidence: 'WF editor/geny_bridge/apps.py:609-621 · controller/workflow/endpoints/agent_apps.py:3590-3686 · app_store.py:1-19',
  }),
  rk('appapi', 'exec', 'app', '앱 API 배포', 'na', 'table', false, {
    limit: '앱당 키 하나(해시 보관)이고 만료가 없습니다.',
    changeBy: '주인이 배포하고 앱 API 배포 · 재배포 결재를 거칩니다.',
    records: '배포 기록 파일(deploy.json)과 결재 원장에 남습니다.',
    onFail: '결재 정책을 읽지 못한 경우 결재 없이 진행합니다. 러너에 연결하지 못한 경우 봉인하지 않습니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/app_deploy.py:1-38,80-87,98-100,143-165 · controller/workflow/endpoints/agent_apps.py:2804-2836,2846-2881,3059-3067,3157-3237,3317-3338 · service/approval/service.py:161-165,215-224,521-541',
  }),
  rk('appserver', 'exec', 'app', '앱 서버 배포', 'setting', 'table', true, {
    limit: '내보내는 소스는 64MiB · 파일 2,000개까지입니다. 자격증명 · 로그 · DB 파일은 포함하지 않습니다.',
    changeBy: '요청은 주인, 배포는 슈퍼유저가 실행하고 앱 서버 배포 결재를 거칩니다.',
    records: '배포 요청 표(devstudio_deploy_requests)에 결재 id · 고정 소스 · 결정자가 남습니다.',
    onFail: '그 결재를 기다리는 요청이 없는 경우 통과합니다.',
    evidence: 'WF controller/workflow/utils/devstudio_requests.py:1-22,29 · devstudio_export.py:12-42 · service/approval/service.py:177-187',
  }),
  rk('appllm', 'exec', 'app', '앱 LLM', 'deploy', 'table', false, {
    limit: '앱마다 분당 60회 · 동시 8건 · 출력 32,768 토큰입니다(XGEN_APP_LLM_*). 토큰은 에이전트 주인의 사용량으로 집계됩니다.',
    changeBy: '설정 저장소 값과 환경 변수로 정하고 관리 화면 항목이 없습니다.',
    records: '주인의 토큰 사용량 표(token_usage_daily)에 남습니다.',
    onFail: '한도 판정에 실패한 경우 막지 않고 통과합니다. 사용량 기록에 실패해도 응답은 반환합니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/app_llm.py:1-35,73-85,114-148,976-993,996-1034 · service/config/reader.py:47-49',
  }),

  // 배포 · 공유 · 사본
  rk('release', 'release', 'agent', '에이전트 배포와 발행본', 'code', 'table', true, {
    limit: '키 없는 공개 배포는 분당 10회이고 공개할 수 있는 노드만 허용합니다(코드 상수).',
    changeBy: '주인만 배포하고 에이전트 배포 · 재배포 결재를 거칩니다.',
    records: '배포 표(deploy_meta) · 버전 표 · 결재 원장에 남습니다.',
    onFail: '결재 정책을 읽지 못한 경우 결재 없이 진행합니다.',
    evidence: 'WF controller/workflow/utils/deploy_approval.py:1-55 · service/deployment_policy.py:1-6,43-44 · editor/geny_bridge/deploy_publish.py:1-22',
  }),
  rk('agentshare', 'release', 'agent', '에이전트 공유', 'setting', 'table', true, {
    limit: '공유 정책 · 공유 권한 방식 · 배포 해제 시 동작을 관리자 설정으로 정합니다.',
    changeBy: '주인만 대상과 권한을 정하고 범위를 넓히는 경우 에이전트 공유 결재를 거칩니다.',
    records: '에이전트의 공유 대상(share_users · share_roles)과 결재 원장에 남습니다.',
    onFail: '결재 정책을 읽지 못한 경우 결재 없이 진행합니다. 공유 정책 설정을 읽지 못한 경우 기본값을 적용합니다.',
    evidence: 'WF service/agent_share.py:1-20,35,319-358 · controller/helper/utils/share_policy_helpers.py:1-52',
  }),
  rk('chatshare', 'release', 'conversation', '대화 공유', 'na', 'partial', false, {
    limit: '공유 범위는 XGEN 사용자 또는 누구나이고 만료가 없습니다. 누구나 범위를 차단하는 설정이 없습니다.',
    changeBy: '대화 주인만 링크를 만들고 끊습니다. 결재 대상이 아닙니다.',
    records: '공유 표(chat_shares)에 범위 · 생성 시각 · 회수 시각이 남습니다. 열람 기록은 없습니다.',
    onFail: '해당 없음',
    evidence: 'WF controller/chatShareController.py:1-19,78-83,305-308 · service/chat_share/store.py:30-35,66-70',
  }),
  rk('copy', 'release', 'agent', '사본(고정 · 복제)', 'code', 'partial', true, {
    limit: '고정본은 편집할 수 없고 기억은 읽기 전용입니다. 자격증명 · 캐시 경로 20개는 사본에서 제외합니다.',
    changeBy: '고정은 주인 또는 슈퍼유저, 복제는 주인과 공유받은 사용자가 실행합니다. 결재 대상이 아닙니다.',
    records: '고정은 진화 이력과 운영 이력에 남고(쓰기 실패는 무시) 복제는 새 에이전트 행 외에 기록이 없습니다.',
    onFail: '고정 여부를 읽지 못한 경우 고정본이 아닌 것으로 판정합니다.',
    evidence: 'WF editor/geny_bridge/freeze.py:1-10,98,507,660-677 · agent_clone.py:1-28 · SBX app/storage/snapshots.py:323-357',
  }),
  rk('freezesnap', 'release', 'agent', '동결 보관본', 'code', 'partial', true, {
    limit: '고정본마다 기계 상태 사본 하나를 불변 키로 보관합니다. 자격증명 · 캐시 경로 20개는 제외합니다. 고정 기능은 설정 값 AGENT_FREEZE_ENABLED 로 켜고 끕니다(끄지 않은 경우 켜짐).',
    changeBy: '고정할 때 만들고 고정본을 삭제할 때 삭제합니다. 덮어쓸 수 없습니다. 결재 대상이 아닙니다.',
    records: '진화 이력(geny_evolution_log)과 운영 이력(governance_operation_logs)에 남고 쓰기 실패는 무시합니다.',
    onFail: '실행 중인 경우 고정하지 않습니다. 저장소가 응답하지 않는 경우 고정을 중단합니다.',
    evidence: 'SBX app/storage/snapshots.py:323-357,379 · app/api/routes.py:1501-1554 · WF editor/geny_bridge/freeze.py:1-10,98,507,660-677 · controller/workflow/endpoints/agent_freeze.py:22',
  }),
  rk('teamsroom', 'release', 'agent', 'Teams 방 실행', 'none', 'table', true, {
    limit: '방에 등록한 에이전트를 방 구성원 누구나 실행합니다. 실행 기록과 토큰 사용량은 방장 명의로 집계되고 구성원별 한도가 없습니다.',
    changeBy: '방장이 에이전트를 방에 등록합니다. 결재 대상이 아닙니다.',
    records: '실행 기록(execution_meta · execution_io · node_performance)이 방장 명의로 남습니다.',
    onFail: '방장의 사용량 한도 판정에 실패한 경우 실행하지 않습니다.',
    evidence: 'WF service/teams/execution_service.py:409-470,518-527',
  }),
  rk('voicebot', 'release', 'conversation', '음성봇 실시간 연결', 'na', 'na', true, {
    limit: 'WebSocket 주소(/api/agentflow/ws/voicebot)로 로그인 세션 또는 배포 키를 받아 에이전트를 실행합니다. 연결 수 한도는 확인하지 못했습니다.',
    changeBy: '배포 키를 가진 호출자가 연결합니다. 에이전트 배포 결재를 따릅니다.',
    records: UNSEEN,
    onFail: UNSEEN,
    evidence: 'WF controller/workflow/endpoints/voicebot_ws.py:116-124,269-270,343',
  }),
  rk('agentstore', 'release', 'install', '에이전트 스토어 게시', 'na', 'table', true, {
    limit: '한도가 없습니다. 게시 경로에 결재 호출이 없습니다.',
    changeBy: '주인만 게시합니다. 결재 대상이 아닙니다.',
    records: '스토어 표(workflow_store_meta)에 게시자와 게시 버전이 남습니다.',
    onFail: '에이전트의 배포 권한이 회수된 경우 게시를 거부합니다.',
    evidence: 'WF controller/workflow/endpoints/store.py:708-760',
  }),
  rk('retired', 'release', 'agent', '발행본 보존과 회수', 'deploy', 'table', false, {
    limit: '재배포로 교체된 발행본은 대화가 끝난 뒤 7일 동안 보관본과 기억을 유지합니다(XGEN_DEPLOY_RETIRED_KEEP_S). 가리키는 배포가 없는 발행본은 600초 뒤 회수합니다.',
    changeBy: DEPLOY_ONLY,
    records: '에이전트 메타데이터의 표식(발행 대상 · 교체 시각 · 자원 회수 시각)에 남습니다.',
    onFail: '잠금을 사용하지 못한 경우 600초 유예 뒤에 회수합니다.',
    evidence: 'WF editor/geny_bridge/deploy_publish.py:63-78,622-632',
  }),
  rk('guestsession', 'release', 'conversation', '배포 대화 세션', 'code', 'none', false, {
    limit: '수명은 3,600초입니다(코드 상수). 배포 정책이 변경되면 그 세션은 통과하지 못합니다.',
    changeBy: '시스템이 방문자에게 발급합니다.',
    records: '세션 저장소(Redis)에 토큰 해시만 두고 표 기록은 없습니다.',
    onFail: '배포가 해제됐거나 주인 계정이 비활성인 경우 거부합니다. 확인이나 저장에 실패한 경우 실행하지 않습니다.',
    evidence: 'WF service/deploy_sessions.py:1-6,21,29-41,44-63,105-106',
  }),

  // 모델 · 사용량
  rk('model', 'model', 'agent', '모델', 'policy', 'table', true, {
    limit: '선택할 수 있는 모델은 카탈로그의 사용 여부 · 허용 역할 · 역할별 모델 · 사용하지 않는 제공사로 정합니다. 모델별 토큰 한도는 토큰 한도 정책의 모델별 제어로 적용합니다.',
    changeBy: '카탈로그와 역할별 모델은 LLM 설정 권한(admin.setting-llm:manage)으로 결재 없이 변경합니다. 대화에서는 실행하는 사용자가 모델을 선택합니다.',
    records: '카탈로그 변경은 관리자 감사 로그에, 대화에서 선택한 모델은 대화 모델 표에 남습니다.',
    onFail: '역할별 모델 값의 형식이 깨진 경우 실행을 중단합니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/conversation_model.py:1-25,37,522-537 · service/llm/role_override_reader.py:1-22,46-67 · service/llm/catalog_reader.py:400-421 · controller/workflow/utils/quota_check.py:19,546 · CORE@6cab9fe controller/admin/adminLlmCatalogController.py:19-20,299-303,506-511,642 · controller/admin/adminRoleLlmOverrideController.py:105,133',
  }, 'LlmModel'),
  rk('quota', 'model', 'user', '사용량 한도(토큰)', 'policy', 'partial', true, {
    limit: '대상 유형 5종(사용자 · 역할(개별) · 역할(전체) · 모든 비 관리자 · 모든 사용자)에 기간 · 범위 · 배포 상태 범위 · 모델별로 한도를 정합니다. 에이전트 단위 한도는 없습니다.',
    changeBy: '토큰 한도 정책 권한(admin.user-token-policy:manage)으로 결재 없이 변경하고 저장 즉시 적용됩니다.',
    records: '사용량 표와 한도 감사 표(token_quota_audit_logs)에 남지만 감사 표를 조회하는 화면과 API 가 없습니다.',
    onFail: '실행 입구는 정책 저장소 장애나 형식 오류가 있는 경우 실행하지 않습니다. 앱 LLM 과 RSI 정리는 판정에 실패한 경우 통과합니다.',
    // 한도 0 인 활성 정책은 정책을 읽는 단계의 형식 오류(한도 1 이상)라 판정 불가
    evidence: 'WF controller/workflow/utils/quota_check.py:1-36,84-92,164,172-174,529,740-781 · quota_resolution.py:11-48,63-72 · CORE controller/admin/adminUserTokenPolicyController.py:320-372',
    facts: { zeroLimit: 'unavailable' },
  }, 'TokenQuotaPolicy'),
  rk('llmkey', 'model', 'install', 'LLM 키', 'setting', 'table', true, {
    limit: '관리자 설정 LLM_CREDENTIAL_BINDING_ENABLED 로 에이전트별 키 선택을 켭니다. 키 선택 순서는 노드에 입력한 키 → 에이전트가 선택한 키 → 공용 키 → 환경 변수입니다.',
    changeBy: '관리자가 키를 등록합니다. 에이전트마다 쓸 키는 에이전트 소유자나 관리자가 고르고, 소유자는 허용 역할에 든 키만 고를 수 있습니다. 결재 대상이 아닙니다.',
    records: '키 표(비밀은 암호문) · 에이전트별 선택 표 · 키 이벤트 표(llm_credential_events)에 남습니다.',
    onFail: '선택 조회에 실패한 경우 마지막으로 확인한 값으로, 그 값이 없으면 공용 키로 진행합니다. 선택한 키가 삭제됐거나 꺼진 경우 실행을 중단합니다.',
    evidence: 'WF@501adaf7 service/llm_credentials/resolver.py:1-15,29,72-93,132-153,209-258 · service/llm_credentials/store.py:1-9,25-28,117-136,429-459 · service/llm_credentials/admin.py:3-7,66-72,103-168,294-313 · controller/workflow/endpoints/llm_credentials.py:37-38,72-98,118-129,140-182 · editor/nodes/xgen/agent/agent_geny.py:1308-1330 · editor/nodes/xgen/agent/helper/functions.py:1437-1460 · CORE@6cab9fe config/sub_config/llm_config.py:65-76',
  }),
  rk('auxmodel', 'model', 'install', '본 모델 말고 불리는 모델', 'deploy', 'none', false, {
    limit: '기억 증류는 그 턴의 모델을, 이력 압축 요약은 GENY_SUMMARY_MODEL, 음성 받아쓰기는 GENY_STT_MODEL, 그림 읽기는 그림 읽기 모델, 기억 임베딩은 XGEN_DOCS_EMBEDDING_PROVIDER 로 정한 모델을 호출합니다. 별도 한도는 없습니다.',
    changeBy: '배포 설정으로 변경합니다. 관리 화면의 음성 설정 키(GENY_STT_BASE_URL · GENY_STT_MODEL_NAME)는 Geny 음성 도구가 읽는 키(GENY_STT_API_URL · GENY_STT_MODEL)와 이름이 다릅니다.',
    records: '보조 호출만 구분한 XGEN 쪽 기록은 없습니다. 제공사가 xgen_router 이면 기억 증류 호출에 그 턴 번호와 응답 후 표시(x-xlr-turn-phase: post)를 실어 보냅니다. 압축 요약 토큰은 같은 턴의 사용량에 합산됩니다.',
    onFail: '임베딩 서비스를 사용할 수 없는 경우 기억은 키워드 검색으로 동작합니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/memory_llm.py:1-12,79-81,91-97,175-197 · editor/geny_bridge/server_host.py:330-334,1076-1093 · service/llm/router_turn.py:11-14,133-148 · service/llm/xgen_router.py:110-119 · editor/geny_bridge/embedding_client.py:1-25,40 · editor/geny_bridge/builtin_tools.py:212-222 · editor/geny_bridge/image_reading.py:1-4 · CORE@6cab9fe config/sub_config/stt_config.py:200-215',
  }),

  // 대화 · 세션
  rk('attachment', 'session', 'conversation', '첨부와 업로드', 'deploy', 'table', false, {
    limit: '그림 한 장 20MiB · 턴 합계 40MiB · 파일 하나 1,024MB 까지입니다.',
    changeBy: DEPLOY_ONLY,
    records: '작업 공간 색인의 출처와 정책 로그에 남습니다.',
    onFail: UNSEEN,
    evidence: 'WF editor/geny_bridge/attachment_input.py:28-29,280-281 · workspace_sync.py:604-611 · upload_policy.py:1-12',
  }),
  rk('evolution', 'session', 'agent', '자가 진화', 'code', 'table', true, {
    limit: '에이전트당 재생 세계 60개 · 정리 기록 200건까지입니다(코드 상수). 정리에 쓰는 토큰은 에이전트 주인의 사용량으로 집계됩니다.',
    changeBy: '에이전트가 직접 변경하고 사용자가 되돌립니다. 다른 에이전트를 수정하는 경우 대화 안의 승인 코드가 필요합니다(결재 아님).',
    records: '진화 이력 표(geny_evolution_log)와 RSI 표 다섯 개, 버전 표에 남습니다.',
    onFail: '주인이 한도를 넘은 경우 정리를 건너뛰고 한도 판정에 실패한 경우 통과합니다.',
    evidence: 'WF@501adaf7 editor/geny_bridge/rsi_evolution.py:1-21,39-44,575-606 · editor/geny_bridge/rsi_checkpoints.py:1-18 · editor/geny_bridge/agent_builder.py:15-24,45',
  }),
  rk('agentbuilder', 'session', 'user', '에이전트 만들기', 'deploy', 'table', false, {
    limit: '사용자당 하루 20개까지입니다(GENY_AGENT_BUILDER_DAILY_LIMIT). 배포 대화와 고정본 대화에는 없습니다. 관리 화면의 설정 목록에는 이 키가 없습니다.',
    changeBy: DEPLOY_ONLY,
    records: '새 에이전트 행의 메타데이터 표식으로 당일 생성 수를 집계합니다.',
    onFail: '설정을 읽지 못한 경우 기본 20개를 적용합니다.',
    evidence: 'WF service/agent_create/for_user.py:29,98-116 · editor/geny_bridge/server_host.py:89-92 · agent_builder.py:15-24,45,355',
  }),
  rk('output', 'session', 'agent', '결과물 건네기', 'code', 'table', false, {
    limit: '파일 하나 64MiB 까지입니다(코드 상수).',
    changeBy: '에이전트가 도구로 실행합니다. 파일 저장소 업로드 결재를 거치지 않습니다.',
    records: '파일 저장소의 결과물 폴더와 작업 공간 색인에 남습니다.',
    onFail: '러너 세션이 없는 경우 workflow 파드의 작업 폴더에서 읽고 씁니다.',
    evidence: 'WF editor/geny_bridge/share_file_tool.py:1-19,38-40 · table_export_tool.py:1-16 · service/agent_outputs.py:1-13',
  }),
  rk('apifile', 'session', 'user', 'API 응답 파일 산출물', 'deploy', 'table', false, {
    limit: '시험 파일은 24시간, 실행 파일은 30일 뒤 만료합니다(배포 값).',
    changeBy: DEPLOY_ONLY,
    records: '산출물 표(api_file_artifacts)에 사용자 · 범위 · 버킷이 남습니다.',
    onFail: UNSEEN,
    evidence: 'WF service/api_file_artifacts.py:1-5,23-37,39-45,317,451',
  }),
  rk('device', 'session', 'user', '기기 연결과 파일 옮기기', 'code', 'none', false, {
    limit: '전송 한 번에 파일 300개 · 파일 하나 1GiB · 합계 4GiB 이고 임대는 15초입니다(코드 상수).',
    changeBy: '본인이 기기를 연결합니다.',
    records: '전송 권한 상태는 세션 저장소(Redis)에만 두고 표 기록은 확인하지 못했습니다.',
    onFail: '권한 상태를 저장소에 둘 수 없는 경우 프로세스 메모리로 대체하지 않습니다.',
    evidence: 'WF@501adaf7 service/connector_mcp/workspace_transfer_capability.py:1-8,28-35,78-100,144-150,165-182 · controller/tools/connectorMcpWebSocket.py:756-771,1062-1073,1078-1096',
  }),
  rk('outbound', 'session', 'install', '바깥 HTTP 호출 정책', 'deploy', 'none', false, {
    limit: 'workflow 파드에서 나가는 호출의 허용 호스트를 배포 값으로 정합니다. 샌드박스 셸에서 나가는 통신은 이 정책을 거치지 않습니다.',
    changeBy: DEPLOY_ONLY,
    records: UNSEEN,
    onFail: UNSEEN,
    evidence: 'WF service/security/outbound_http/policy.py:11-13,120,145 · SBX app/runner/envs.py:547',
  }),
  rk('session', 'session', 'conversation', '활성 세션', 'code', 'log', true, {
    limit: '사용자당 동시 실행 4개 · 에이전트당 32개 · 대화당 1턴입니다(코드 상수).',
    changeBy: '세션 종료는 관리자 쓰기 권한으로 결재 없이 실행합니다.',
    records: '실행 로그에 남고 세션 종료는 workflow 로그에만 남습니다.',
    onFail: '입장 제어 저장소에 연결하지 못한 경우 실행하지 않습니다.',
    evidence: 'WF controller/workflow/endpoints/geny_resources.py:238,956 · service/execution_budget/admission.py:130-138',
  }),
];

// ── 플랫폼 사실: 토큰 관리 뎁스(넓은 범위부터). priority 는 판정 우선순위(1 이 가장 먼저, 0 은 정책 대상 유형이 아님) ──
const TQ_SCREEN = 'Agent 운영 > 사용자 토큰 대시보드 > 정책 설정';
type TdText = { control: string; screen?: string; defaults: string; onFail: string; missing: string; evidence: string };
const td = (level: number, title: string, key: string, priority: number, measure: string, t: TdText) =>
  o(`td-${level}`, 'TokenDepth', title, { key, level, priority, measure, control: t.control, screen: t.screen ?? TQ_SCREEN, defaults: t.defaults, onFail: t.onFail, missing: t.missing, evidence: t.evidence });

const TOKEN_DEPTHS: Obj[] = [
  td(1, '설치 전체', 'all_users', 5, 'per_user', {
    control: '「모든 사용자」 정책(슈퍼유저를 포함한 사용자 각자에게 같은 한도), AI Chat 한도 적용 대상, 한도 판정에 실패한 경우의 동작',
    defaults: '등록된 정책이 없으면 한도 없이 통과합니다. AI Chat 한도 적용 대상은 게스트만입니다.',
    onFail: '실행 입구는 정책 저장소 장애나 형식 오류가 있는 경우 실행하지 않습니다. 앱 LLM 과 RSI 정리는 통과합니다.',
    missing: '설치 전체 합산 한도, 금액 한도, 부서 단위 한도, 한도 변경 · 차단 기록 조회, 한도 임박 알림 기준',
    evidence: 'WF quota_resolution.py:16-18,68,191-192 · CORE token_quota.py:73',
  }),
  td(2, '비 관리자 전체', 'non_superusers', 4, 'per_user', {
    control: '「모든 비 관리자」 정책(슈퍼유저를 제외한 사용자 각자)',
    defaults: '기본으로 등록되는 정책이 없습니다.',
    onFail: '슈퍼유저 여부를 읽지 못한 경우 실행하지 않습니다.',
    missing: '',
    evidence: 'WF quota_resolution.py:188-189 · quota_check.py:198-217',
  }),
  td(3, '역할(전체 풀)', 'role_total', 3, 'pool', {
    control: '「역할(전체)」 정책. 구성원이 한도 하나를 함께 사용합니다. 사용자 · 역할(개별) 정책 대상자는 풀 합산에서 제외됩니다.',
    defaults: '기본으로 등록되는 정책이 없습니다.',
    onFail: '구성원이나 역할을 읽지 못한 경우 실행하지 않습니다.',
    missing: '풀 안 개인별 상한',
    evidence: 'WF quota_check.py:635-664 · quota_resolution.py:197-226',
  }),
  td(4, '역할(개별)', 'role', 2, 'per_user', {
    control: '「역할(개별)」 정책(구성원 각자). 게스트 역할 기본 정책(일 100,000 토큰, 차단)',
    defaults: '게스트 역할에만 일 100,000 토큰 차단 정책이 기본으로 등록됩니다.',
    onFail: '역할을 읽지 못한 경우 실행하지 않습니다.',
    missing: '',
    evidence: 'WF quota_resolution.py:180-182 · CORE guest_account.py:43,80-90',
  }),
  td(5, '사용자', 'user', 1, 'per_user', {
    control: '「사용자」 정책(층마다 활성 1건)',
    defaults: '기본으로 등록되는 정책이 없습니다.',
    onFail: '판정에 실패한 경우 실행하지 않습니다.',
    missing: '사용자 본인의 남은 한도 조회 화면',
    evidence: 'WF quota_resolution.py:176-178 · CORE adminUserTokenPolicyController.py:597-618',
  }),
  td(6, '에이전트 · 모델', 'agent_model', 0, 'na', {
    control: '정책의 「모델별 제어」(그 모델 층을 따로 판정)와 「배포 상태 범위」(전체 · 미배포만 · 배포만). 노드 값: 최대 도구 반복 · 컨텍스트 창 · 자동 압축 · 답변 길이(max_tokens · 길이 방식) · CLI 실행당 비용 상한',
    screen: `${TQ_SCREEN} · 에이전트 편집기`,
    defaults: '모든 모델 · 전체 범위이고 최대 도구 반복 20회, 컨텍스트 창 자동입니다.',
    onFail: '에이전트 노드의 모델 층 판정에 실패한 경우 턴이 오류로 끝납니다. 앱 LLM 과 RSI 정리는 통과합니다.',
    missing: '에이전트별 토큰 한도, 배포 호출자(키)별 한도, 앱별 토큰 한도, 노드 값(답변 길이 · 반복 수)의 상한을 관리자가 잠그는 수단, Teams 방 구성원별 한도(방장 명의로 집계)',
    evidence: 'WF quota_resolution.py:31-48,287-358 · quota_tracking.py:135-175',
  }),
  td(7, '실행(턴)', 'turn', 0, 'per_run', {
    control: '실행 예산: 모델 호출 5,000회 · 도구 호출 20,000회 · 결과 1GiB · 유휴 600초 · 상한 43,200초. 사용자당 동시 4 · 에이전트당 32 · 대화당 1턴. 컨텍스트 창은 노드 값 → 서버 실측 → 카탈로그 → 모델 표 → 32,000 토큰 순',
    screen: '코드 고정 · 배포 설정',
    defaults: '토큰 한도와 비용 한도는 0(무제한)입니다. 모델 호출 5,000회, 도구 호출 20,000회, 유휴 600초, 상한 43,200초입니다.',
    onFail: '입장 제어 저장소에 연결하지 못한 경우 실행하지 않습니다.',
    missing: '한 턴의 토큰 한도 · 비용 한도 설정(칸은 있으나 0 고정)',
    evidence: 'WF budget.py:23-32,128 · server_host.py:30-56,843-855 · RT host/context_budget.py:56-82',
  }),
];

// ── 플랫폼 사실: 인증 토큰 · 키(사용량 토큰과 다른 갈래). 보관 · 수명 · 교체 · 발급 기록은 코드에서 읽은 값 ──
const key = (id: string, title: string, unit: string, storage: string, lifetime: string, ttl: string, rotation: string, issueLog: string, evidence: string, more: Obj['props'] = {}) =>
  o(`key-${id}`, 'AuthKey', title, { unit, storage, lifetime, ttl, rotation, issueLog, adminReadable: false, emptyOpen: false, evidence, ...more });

const AUTH_KEYS: Obj[] = [
  key('runner', '러너 내부 토큰', 'install', 'env', 'none', '', 'none', 'none', 'SBX app/core/settings.py:125-131 · app/main.py:40-58', { emptyOpen: true }),
  key('deploy', '에이전트 배포 키', 'agent', 'plain', 'none', '', 'manual', 'log', 'WF@501adaf7 controller/workflow/endpoints/deploy.py:1170-1173,1214-1232,1305-1364 · CORE@6cab9fe controller/admin/adminWorkflowController.py:1976-1981,2964-2968', { adminReadable: true }),
  key('deploy-session', '배포 대화 세션 토큰', 'conversation', 'hashed', 'fixed', '3,600초', 'auto', 'none', 'WF service/deploy_sessions.py:21,44-63'),
  key('app', '앱 키', 'app', 'hashed', 'none', '', 'manual', 'log', 'WF editor/geny_bridge/app_deploy.py:64-71,126-145'),
  key('app-share', '앱 공유 링크 토큰', 'app', 'plain', 'none', '', 'manual', 'log', 'WF editor/geny_bridge/apps.py:609-626,873-938'),
  key('app-view', '앱 보기 토큰', 'app', 'signed', 'fixed', '8시간', 'auto', 'none', 'WF controller/workflow/utils/app_view_token.py:38-49,105-134'),
  key('app-llm', '앱 LLM 토큰', 'app', 'signed', 'none', '', 'none', 'none', 'WF@501adaf7 editor/geny_bridge/app_llm.py:18-21,211-288'),
  key('chat-share', '대화 공유 토큰', 'conversation', 'plain', 'none', '', 'manual', 'table', 'WF controller/chatShareController.py:304-363 · service/chat_share/store.py:30-35'),
  key('api-file', 'API 파일 산출물 접근 토큰', 'conversation', 'hashed', 'fixed', '시험 24시간 · 실행 30일', 'auto', 'table', 'WF service/api_file_artifacts.py:316-321'),
  key('transfer', '작업 공간 전송 권한', 'call', 'hashed', 'session', '임대 15초', 'auto', 'table', 'WF service/connector_mcp/workspace_transfer_capability.py:28-35'),
  key('llm', 'LLM 제공사 키', 'install', 'encrypted', 'unknown', '', 'manual', 'table', 'WF@501adaf7 service/llm_credentials/store.py:1-9,117-136,183-243,281-283,429-459 · service/llm_credentials/secrets.py:1-8,25-33 · service/llm_credentials/admin.py:143-152 · service/llm_credentials/resolver.py:188-206 · controller/workflow/endpoints/llm_credentials.py:135-163,180-182 · CORE@6cab9fe service/database/models/llm_credential.py:9-11,24-83,160-175'),
  key('ssh', 'SSH 자격', 'user', 'encrypted', 'none', '', 'manual', 'none', 'WF editor/geny_bridge/user_ssh_store.py:11-13'),
  key('session', '사용자 · 관리자 세션', 'user', 'hashed', 'fixed', 'access 480분 · refresh 7일 · 사용자당 세션 5개(MAX_SESSIONS_PER_USER)', 'manual', 'table', 'GW src/middleware/session_config.rs:13-41 · src/routes/security.rs:19-26,1682-1700 · CORE config/sub_config/app_config.py:345-370'),
  key('storage-enc', '저장소 암호화 키', 'install', 'plain', 'none', '', 'none', 'none', 'CORE secret_mask.py · config/sub_config/app_config.py:472', { adminReadable: true }),
  key('vllm-manual', '직접 등록 vLLM 모델 키', 'install', 'plain', 'none', '', 'manual', 'table', 'CORE controller/admin/adminLlmCatalogController.py:166-167,713', { adminReadable: true }),
  key('devstudio', 'DevStudio 연동 토큰', 'install', 'env', 'none', '', 'none', 'none', 'WF controller/workflow/utils/devstudio_client.py:49-53'),
  key('mcp-session', 'MCP 세션 토큰', 'conversation', 'unknown', 'unknown', '', 'unknown', 'unknown', 'xgen-mcp-station(확인 범위 밖)'),
  key('ssh-global', '전역 SSH 서버 자격', 'install', 'env', 'none', '', 'none', 'none', 'WF editor/geny_bridge/builtin_tools.py:88,144-199'),
  key('vm-control', '에이전트 컴퓨터 control 토큰', 'install', 'unknown', 'none', '', 'manual', 'table', 'CORE@6cab9fe config/sub_config/geny_vm_config.py:27-33,169-189,200-222 · controller/helper/secret_mask.py:12-26 · controller/config/configBaseController.py:393-401,417-431 · WF@501adaf7 editor/geny_bridge/vm_sandbox.py:124-136,453-476', { emptyOpen: null }),
  key('device-code', '사용자 PC 연결 일회용 코드', 'call', 'hashed', 'fixed', '최대 300초 · 한 번 쓰면 삭제', 'auto', 'log', 'GW src/routes/security.rs:2947-2959,3041-3078,3255-3301'),
];

// ── 플랫폼 사실: 제품에 없는 결재 대상 행위(자원 · 토큰 · 모델 · 공유 · 반입) ──
// 없을 때의 심각도: 운영 · 비용에 바로 닿는 행위는 높음, 그 밖은 보통(제품 사실)
const MID_MISSING = ['resource.purge', 'package.install', 'tool.register', 'agent.store_publish', 'model.change', 'config.change', 'agent.self_change', 'app.create', 'teams.invite', 'agent.freeze', 'agent.duplicate'];
const missingAct = (id: string, title: string, actKey: string) => o(id, 'ApprovalAction', title, { key: actKey, exists: false, severity: MID_MISSING.includes(actKey) ? 'mid' : 'high' });
const RESOURCE_ACTIONS: Obj[] = [
  missingAct('act-res-policy', '자원 기본 한도 변경', 'resource.policy'),
  missingAct('act-res-purge', '자원 삭제 · 초기화', 'resource.purge'),
  missingAct('act-pkg-install', '패키지 설치', 'package.install'),
  missingAct('act-tool-register', '만든 도구 · 공용 도구 등록', 'tool.register'),
  missingAct('act-chat-share', '대화 공유', 'chat.share'),
  missingAct('act-model-change', '모델 · LLM 키 등록 변경', 'model.change'),
  missingAct('act-quota-policy', '토큰 한도 정책 변경', 'quota.policy'),
  missingAct('act-store-publish', '에이전트 스토어 게시', 'agent.store_publish'),
  missingAct('act-env-promote', '운영 환경 반입', 'env.promote'),
  missingAct('act-config-change', '운영 설정 · 배포 값 변경', 'config.change'),
  missingAct('act-self-change', '에이전트 자기 변경 · 에이전트 만들기', 'agent.self_change'),
  missingAct('act-device-link', '기기 연결', 'device.link'),
  missingAct('act-app-create', '앱 만들기 · 실행', 'app.create'),
  missingAct('act-control-policy', '통제 정책 변경', 'control.policy'),
  missingAct('act-teams-invite', 'Teams 방 에이전트 등록', 'teams.invite'),
];

// ── 플랫폼 사실: 운영 설정. 제품에 없는 통제(exists false)와 배포 값(관리 화면에 없어 코드 기본값으로 둔다) ──
const NONE_MENU = '(적용 기능 없음)';
const DEPLOY_MENU = '(배포 설정 · 관리 화면 없음)';
const SBX_MENU = '샌드박스 배포 값';
const missingSet = (id: string, title: string, setKey: string, value: string, area: string, menu: string, behavior: string, failOpen = false) =>
  o(id, 'Setting', title, { key: setKey, value, menu, exists: false, ...(failOpen ? { failOpen: true } : {}), area, behavior });
const deploySet = (id: string, title: string, setKey: string, value: string, area: string, menu: string, behavior: string, more: Obj['props'] = {}) =>
  o(id, 'Setting', title, { key: setKey, value, codeDefault: value, readFrom: 'code', menu, exists: true, area, behavior, ...more });

const PLATFORM_SETTINGS: Obj[] = [
  missingSet('set-runnerguard', '러너 기동 안전 검사', 'RUNNER_UNSAFE_START', 'allow', 'isolation', '(샌드박스 러너 기동)', '러너는 내부 토큰이 빈 값이거나 역할을 선언하지 않아도 기동합니다. 역할을 지정하지 않은 경우 격리 없는 공용 파드로 실행되고 오류 로그만 남습니다.', true),
  missingSet('set-podsecrets', '워커 파드 비밀값 전달', 'SANDBOX_WORKER_SECRET_REF', 'env_value', 'isolation', '(샌드박스 러너 기동)', '워커 파드 명세에 저장소 루트 계정 · 저장소 암호화 키 · 러너 내부 토큰이 값으로 기록됩니다. 네임스페이스에서 파드를 조회할 수 있는 계정이 그 값을 읽을 수 있습니다.'),
  missingSet('set-reslimitfail', '자원 한도를 읽지 못한 경우', 'RESOURCE_LIMIT_ON_ERROR', 'deploy_default', 'budget', '(자원 한도 공통 동작)', '에이전트 자원 한도 표를 읽지 못한 경우 배포 설정 값으로 진행하고 사용량을 측정하기 전에는 한도 판정을 통과합니다. 용량 결재 정책을 읽지 못한 경우 결재 없이 한도를 변경합니다.', true),
  missingSet('set-snapover', '보관 상한을 넘은 경우', 'SANDBOX_SNAPSHOT_ON_OVERSIZE', 'skip', 'evidence', '(보관본 공통 동작)', '보관 상한을 넘은 샌드박스는 보관을 건너뛰고 경고 로그만 남깁니다. 그 상태에서 파드가 교체되면 작업 공간에 없는 파일은 사라집니다.', true),
  missingSet('set-pkgallow', '패키지 허용 목록', 'SANDBOX_PACKAGE_ALLOWLIST', 'none', 'isolation', NONE_MENU, '에이전트가 실행 중 파이썬 패키지와 시스템 패키지를 직접 설치하며 설치를 제한하는 허용 목록이 없습니다.'),
  missingSet('set-defview', '공유 에이전트 정의 조회 제한', 'XGEN_SHARED_DEFINITION_WRITE_ONLY', 'false', 'content', NONE_MENU, '공유 권한은 읽기와 읽기 · 쓰기 둘뿐입니다. 읽기 공유를 받은 사용자가 기본정보(완성된 턴 프롬프트 · 연결 도구 · 스킬)와 기억 · 작업 · 도구 · 자원을 조회할 수 있습니다.'),
  missingSet('set-sharepublic', '공유의 누구나 범위 차단', 'SHARE_PUBLIC_AUDIENCE', 'allowed', 'isolation', NONE_MENU, '대화 주인과 앱 주인이 공유 범위를 누구나로 선택할 수 있고 앱 공유의 기본값은 누구나입니다. 누구나 범위를 차단하는 관리자 설정이 없습니다.'),
  missingSet('set-agentscope', '부서용 · 개인형 구분', 'AGENT_USAGE_SCOPE', 'none', 'approval', NONE_MENU, '에이전트에 부서용 · 개인형을 구분하는 항목이 없습니다. 구분 기준은 주인과 공유 대상뿐입니다.'),
  // 노드 값(use_guarder)을 쓰는 캔버스 에이전트 노드 종류(agent_xgen.py:120 · agent_xgen_react.py:181, node_composer.py:467-470 이 계속 등록한다)
  o('set-canvasguard', 'Setting', '캔버스 에이전트 가드레일 일괄 적용', { key: 'CANVAS_AGENT_GUARDER', value: 'node_opt_in', menu: NONE_MENU, exists: false, area: 'content', nodes: ['agents/xgen', 'agents/xgen_react'], behavior: '캔버스 에이전트 노드(Agent Xgen)는 노드의 「안전 필터 적용」을 켠 경우에만 입력을 가드레일로 판정하고 기본값은 꺼짐입니다. 모든 캔버스 에이전트에 가드레일을 적용하는 관리자 설정이 없고, Agent Geny 는 이 값을 쓰지 않습니다.' }),
  missingSet('set-convmodel', '대화의 모델 변경 제한', 'CONVERSATION_MODEL_SWITCH', 'allowed', 'budget', NONE_MENU, '실행하는 사용자가 대화에서 모델을 선택하면 다음 턴부터 그 모델로 실행됩니다. 고정본 · 배포 대화만 변경할 수 없고 관리자가 변경을 제한하는 설정이 없습니다.'),
  missingSet('set-llmkeyfail', 'LLM 키 선택 조회에 실패한 경우', 'LLM_CREDENTIAL_ON_ERROR', 'shared_key', 'budget', '(LLM 키 공통 동작)', '에이전트가 선택한 LLM 키의 조회에 실패한 경우 마지막으로 확인한 값으로, 그 값이 없으면 공용 키로 진행합니다.', true),
  missingSet('set-tq-install', '설치 전체 합산 한도', 'TOKEN_QUOTA_INSTALL_TOTAL', 'none', 'budget', NONE_MENU, '「모든 사용자」 정책은 사용자 각자에게 같은 한도를 적용합니다. 설치 전체 사용량을 합산해 제한하는 한도와 금액 · 부서 단위 한도가 없습니다.'),
  missingSet('set-tq-agent', '에이전트별 토큰 한도', 'TOKEN_QUOTA_PER_AGENT', 'none', 'budget', NONE_MENU, '토큰 한도 정책의 대상 유형에 에이전트가 없습니다. 에이전트별 · 배포 호출자(키)별 · 앱별 토큰 한도를 설정할 수 없습니다.'),
  missingSet('set-tq-audit', '한도 변경 · 차단 기록 조회', 'TOKEN_QUOTA_AUDIT_VIEW', 'none', 'evidence', NONE_MENU, '한도 정책 변경과 차단 · 경고 기록은 표에 저장되지만 조회하는 관리 화면과 API 가 없습니다.'),
  missingSet('set-turntokens', '한 턴 토큰 한도', 'EXECUTION_MAX_TOKENS', '0', 'budget', '(실행 예산 코드 고정)', '한 턴의 토큰 한도는 0(무제한)으로 고정되어 있고 변경하는 설정이 없습니다. 실행 중인 턴은 사용량 한도로 중단되지 않습니다.'),
  missingSet('set-turncost', '한 턴 비용 한도', 'EXECUTION_MAX_COST', '0', 'budget', '(실행 예산 코드 고정)', '한 턴의 비용 한도는 0(무제한)으로 고정되어 있고 변경하는 설정이 없습니다.'),
  missingSet('set-outputgate', '에이전트 결과물 저장 결재', 'AGENT_OUTPUT_UPLOAD_APPROVAL', 'bypass', 'approval', NONE_MENU, '에이전트가 결과물을 사용자의 파일 저장소 「결과물」 폴더에 저장하는 경로는 파일 저장소 업로드 결재를 거치지 않습니다.'),
  missingSet('set-reslimitadmin', '자원 한도 관리 화면', 'RESOURCE_LIMIT_ADMIN', 'none', 'budget', NONE_MENU, '워커 파드 자원 · 터미널 수 · 환경 캐시 같은 한도는 배포 설정이나 코드 상수로만 정해지고 관리 화면 · 권한 키 · 변경 이력이 없습니다. 에이전트별 작업 공간 · 샌드박스 저장 한도와 이를 따르는 보관 상한만 관리 화면에서 바꾸고 변경 이력이 남습니다.'),
  missingSet('set-resaudit', '자원 관리 행위 감사 기록', 'RESOURCE_ADMIN_AUDIT', 'none', 'evidence', NONE_MENU, '파드 삭제 · 샌드박스 비우기 · 작업 공간 회수 · 세션 종료 · 환경 캐시 삭제는 프로세스 로그에만 남습니다. 실행한 관리자와 시각을 조회하는 감사 표가 없습니다(한도 변경은 변경 이력 표에 남습니다).'),
  missingSet('set-resview', '자원 현황 관리 화면', 'RESOURCE_ADMIN_VIEW', 'none', 'evidence', NONE_MENU, '개인 SSH 서버 · 대화 공유 링크 · 사용자 PC 폴더는 본인만 조회할 수 있습니다. 예약 작업은 에이전트별 · 사용자별 목록과 주인 정보 없이 이름과 다음 실행 시각만 주는 스케줄러 상태 API 만 있습니다. 관리자가 전체 현황을 확인하는 목록이 없습니다.'),
  deploySet('set-sbxrole', '러너 역할', 'SANDBOX_ROLE', 'legacy', 'isolation', SBX_MENU, 'control 은 사용자별 워커 파드를 만들어 명령을 실행하고 legacy 는 한 파드가 모든 소유자를 같은 계정으로 실행합니다. 값을 지정하지 않은 경우 legacy 로 기동합니다.', { evidence: 'SBX@d856c63 app/core/settings.py:217-218' }),
  deploySet('set-sbxtoken', '러너 내부 토큰', 'SANDBOX_INTERNAL_TOKEN', 'empty', 'isolation', SBX_MENU, '값이 있는 경우 러너 API 와 workflow 내부 API(색인 · 배포 발행 · 예약 멈춤)가 내부 토큰 헤더를 요구합니다. 빈 값인 경우 이 API 들이 인증 없이 열리고, 값이 설정됐는지 알려 주는 API 가 없습니다.'),
  deploySet('set-pkgindex', '패키지 저장소', 'PIP_INDEX_URL', 'public', 'isolation', SBX_MENU, '패키지 저장소 주소를 지정하지 않은 경우 공용 저장소에서 설치합니다. 러너가 워커 파드에 같은 값을 전달합니다.'),
  deploySet('set-turnidle', '턴 유휴 제한', 'GENY_TURN_IDLE_TIMEOUT_S', '600', 'budget', DEPLOY_MENU, '턴이 아무 동작 없이 이 시간을 넘으면 종료합니다.'),
  deploySet('set-turnwall', '턴 상한', 'GENY_TURN_MAX_WALL_S', '43200', 'budget', DEPLOY_MENU, '턴 하나가 실행될 수 있는 최대 시간입니다.'),
  deploySet('set-appllm', '앱 LLM 요청 한도', 'XGEN_APP_LLM_RPM', '60', 'budget', DEPLOY_MENU, '앱마다 분당 요청 수와 동시 호출 8건을 제한합니다. 토큰은 에이전트 주인의 사용량으로 집계됩니다.'),
  deploySet('set-gc', '작업 공간 버전 보관', 'XGEN_CLOUD_GC_VERSION_DAYS', '90', 'evidence', DEPLOY_MENU, '작업 공간 파일의 이전 버전을 보관하는 기간입니다. 하루 한 번 도는 자동 회수와 관리자가 실행하는 회수가 기간이 지난 버전을 삭제합니다.'),
  deploySet('set-freeze', '에이전트 고정 기능', 'AGENT_FREEZE_ENABLED', 'true', 'approval', DEPLOY_MENU, '끄지 않은 경우 켜져 있습니다. 관리 화면의 설정 목록에는 이 키가 없습니다.'),
  deploySet('set-appsenabled', '앱 기능', 'XGEN_APPS_ENABLED', 'true', 'isolation', DEPLOY_MENU, '에이전트가 앱을 만들고 실행하는 기능입니다. 기본은 켜짐이고 비상용으로만 끕니다.'),
  deploySet('set-appllmenabled', '앱 LLM 기능', 'XGEN_APP_LLM_ENABLED', 'true', 'budget', DEPLOY_MENU, '앱 코드가 플랫폼 LLM 을 호출하는 기능입니다. 기본은 켜짐이고 비상용으로만 끕니다.'),
  deploySet('set-appidle', '앱 유휴 종료', 'SANDBOX_APP_IDLE_TTL_S', '0', 'budget', SBX_MENU, '0 은 유휴 상태에서도 앱을 내리지 않습니다.'),
  deploySet('set-workcache', '작업 캐시 상한', 'SANDBOX_WORK_CACHE_MAX_GB', '10', 'budget', SBX_MENU, '러너 작업 트리의 디스크 사용량을 견주는 상한입니다. 넘어도 지우지 않고 로그와 관리 화면에 초과로만 알립니다.'),
  deploySet('set-mcplogkeep', 'MCP 호출 기록 보존', 'MCP_CALL_LOG_RETENTION_DAYS', '90', 'evidence', DEPLOY_MENU, '이 기간이 지난 MCP 호출 기록을 삭제합니다.'),
];

// 권고 정책: 패치는 Object 를 만들지 못하므로 「모든 사용자」 한도를 꺼진 채로 두고 기준안이 켠다. 한도 값은 조직마다 직접 수정한다
/** 쓰이는 외부 모델의 권고 월 한도(토큰). 실데이터 어댑터와 시험 데이터가 같은 값을 쓴다 */
export const REC_MODEL_LIMIT = 10000000;
const REC_ALL = o('tq-rec-all', 'TokenQuotaPolicy', '권고 · 모든 사용자 월 한도', { targetType: 'all_users', period: 'monthly', scope: 'total', deployScope: 'all', tokenLimit: 30000000, onExceed: 'block', active: false, origin: 'recommended' });

/** 실데이터 어댑터가 그대로 가져오는 플랫폼 사실의 아이디(자원 종류 · 뎁스 · 인증 키 · 제품에 없는 행위 · 설정 · 권고 정책). */
export const PLATFORM_FACT_IDS: string[] = [...RESOURCE_KINDS, ...TOKEN_DEPTHS, ...AUTH_KEYS, ...RESOURCE_ACTIONS, ...PLATFORM_SETTINGS, REC_ALL].map((x) => x.id);

/** 관리 화면 값으로 읽는 설정. 어댑터는 관리 API 값으로, 이 파일은 시험 값(test)으로 같은 아이디 · 키의 Object 를 만든다. */
export const ADMIN_SETTINGS: { id: string; title: string; key: string; menu: string; test: string }[] = [
  { id: 'set-wsdefault', title: '작업 공간 기본 한도', key: 'AGENT_RESOURCE_WORKSPACE_DEFAULT_MB', menu: 'Agent 운영 > Agent 자원 관리', test: '10240' },
  { id: 'set-wsmax', title: '작업 공간 사용자 최대', key: 'AGENT_RESOURCE_WORKSPACE_MAX_MB', menu: 'Agent 운영 > Agent 자원 관리', test: '102400' },
  { id: 'set-sbxdefault', title: '샌드박스 기본 한도', key: 'AGENT_RESOURCE_SANDBOX_DEFAULT_MB', menu: 'Agent 운영 > Agent 자원 관리', test: '20480' },
  { id: 'set-sbxmax', title: '샌드박스 사용자 최대', key: 'AGENT_RESOURCE_SANDBOX_MAX_MB', menu: 'Agent 운영 > Agent 자원 관리', test: '61440' },
  { id: 'set-encrypt', title: '저장소 암호화', key: 'XGEN_STORAGE_ENCRYPTION_ENABLED', menu: '환경 설정 > 전체 설정', test: 'false' },
  { id: 'set-aichatquota', title: 'AI Chat 토큰 한도 적용 대상', key: 'AI_CHAT_QUOTA_SCOPE', menu: '환경 설정 > 전체 설정', test: 'guest' },
  { id: 'set-llmdisabled', title: '사용하지 않는 제공사', key: 'LLM_DISABLED_PROVIDERS', menu: '환경 설정 > LLM', test: '' },
  { id: 'set-llmbinding', title: '이름 붙인 LLM 키 사용', key: 'LLM_CREDENTIAL_BINDING_ENABLED', menu: '환경 설정 > LLM', test: 'false' },
  { id: 'set-inactivity', title: '비활동 세션 만료', key: 'INACTIVITY_TIMEOUT_MIN', menu: '환경 설정 > 전체 설정', test: '0' },
  { id: 'set-impersonate', title: '슈퍼유저 대리 로그인', key: 'SUPERUSER_IMPERSONATION_ENABLED', menu: '환경 설정 > 전체 설정', test: 'false' },
  { id: 'set-toolfamilies', title: '기본 도구 패밀리', key: 'GENY_TOOLS_<FAMILY>_ENABLED', menu: DEPLOY_MENU, test: 'web,parsing,ssh,workflow,filesystem,shell,agent_builder' },
  { id: 'set-agentbuilder', title: '에이전트 만들기 하루 한도', key: 'GENY_AGENT_BUILDER_DAILY_LIMIT', menu: DEPLOY_MENU, test: '20' },
  { id: 'set-kbttl', title: '지식 컬렉션 보관 기한', key: 'KNOWLEDGE_TTL_MAX_DAYS', menu: '지식 운영 > 컬렉션', test: '90' },
  { id: 'set-fsttl', title: '파일 저장소 보관 기한', key: 'FILESTORE_TTL_MAX_DAYS', menu: '지식 운영 > 파일 저장소 관리', test: '90' },
  { id: 'set-shareperm', title: '공유 권한 범위', key: 'SHARE_PERMISSION_MODE', menu: '환경 설정 > 전체 설정', test: 'READ_ONLY' },
  { id: 'set-shareundeploy', title: '배포 해제된 에이전트의 공유', key: 'SHARE_ON_UNDEPLOY', menu: '환경 설정 > 전체 설정', test: 'SUSPEND' },
  { id: 'set-vmbackend', title: '에이전트 실행 위치', key: 'XGEN_SANDBOX_BACKEND', menu: '환경 설정 > 전체 설정', test: '' },
  { id: 'set-vmfallback', title: 'VM 서버에 연결하지 못한 경우', key: 'XGEN_VM_FALLBACK', menu: '환경 설정 > 전체 설정', test: '' },
  { id: 'set-vmnetwork', title: '에이전트 컴퓨터의 네트워크', key: 'XGEN_VM_NETWORK', menu: '환경 설정 > 전체 설정', test: '' },
  { id: 'set-vmegress', title: '에이전트 컴퓨터의 나가는 통신 정책', key: 'XGEN_VM_EGRESS_MODE', menu: '환경 설정 > 전체 설정', test: '' },
  { id: 'set-vmappserving', title: '공유 주소가 서빙하는 앱', key: 'XGEN_VM_APP_SERVING', menu: '환경 설정 > 전체 설정', test: '' },
  { id: 'set-vmalwayson', title: '항상 켜 두기 한도(사용자당)', key: 'XGEN_VM_ALWAYS_ON_MAX_PER_USER', menu: '환경 설정 > 전체 설정', test: '' },
  { id: 'set-refreshrotate', title: 'refresh 토큰 회전', key: 'REFRESH_ROTATION_MODE', menu: '환경 설정 > 전체 설정', test: 'off' },
];

// 양끝이 모두 코드 사실 또는 실데이터와 같은 아이디(set-toolperm · set-tpdefault)인 링크. 이 파일의 links 와 어댑터가 함께 쓴다.
export const CODE_FACT_LINKS: Link[] = [
  l('runsIn', 'gt-fs', 'sbx'), l('runsIn', 'gt-pkg', 'sbx'), l('runsIn', 'gt-forge', 'sbx'), l('runsIn', 'gt-app', 'sbx'),
  // 앱 코드의 플랫폼 LLM 호출도 사용량 한도 판정 실패 시 통과한다(app_llm.py:970-980)
  l('configures', 'set-quotafail', 'gt-app'),
  l('configures', 'set-confine', 'sbx'), l('configures', 'set-egress', 'sbx'), l('configures', 'set-recall', 'gt-forge'),
  l('configures', 'set-tpscope', 'set-toolperm'), l('configures', 'set-unclassified', 'set-toolperm'), l('configures', 'set-newtool', 'set-toolperm'), l('configures', 'set-ceiling', 'set-toolperm'),
  l('gatedBy', 'gt-job', 'act-job-create'), l('gatedBy', 'ssh-personal', 'act-ssh'),
  l('gatedBy', 'set-toolperm', 'act-toolperm'), l('gatedBy', 'set-tpdefault', 'act-toolperm'), l('gatedBy', 'set-ceiling', 'act-toolperm'),
  // 내장 도구가 다루는 자원 종류(server_host.py 도구 등록부). Geny → 내장 도구 → 자원 종류로 Geny 별 자원에 닿는다
  ...['rk-sandbox', 'rk-workspace', 'rk-pyenv', 'rk-pkg', 'rk-terminal', 'rk-sbxmem', 'rk-attachment', 'rk-output'].map((r) => l('handles', 'gt-fs', r)),
  l('handles', 'gt-pkg', 'rk-pkg'),
  ...['rk-memory', 'rk-memorymap', 'rk-auxmodel'].map((r) => l('handles', 'gt-read', r)),
  ...['rk-forged', 'rk-usertool', 'rk-toolstore'].map((r) => l('handles', 'gt-forge', r)),
  l('handles', 'gt-job', 'rk-schedule'), l('handles', 'gt-job', 'rk-trigger'),
  ...['rk-memory', 'rk-convmemory', 'rk-auxmodel'].map((r) => l('handles', 'gt-memory', r)),
  l('handles', 'gt-self', 'rk-evolution'), l('handles', 'gt-self', 'rk-agentbuilder'),
  l('handles', 'gt-app', 'rk-app'), l('handles', 'gt-app', 'rk-appllm'),
  l('handles', 'gt-device', 'rk-pcfolder'), l('handles', 'gt-device', 'rk-device'),
  ...['gt-fs', 'gt-pkg', 'gt-read', 'gt-forge', 'gt-job', 'gt-memory', 'gt-self', 'gt-app', 'gt-device'].map((t) => l('handles', t, 'rk-builtin')),
  l('handles', 'tb-api', 'rk-apifile'),
  // 제품에 없는 결재 대상 행위가 걸려야 할 자원 종류 · 뎁스 · 내장 도구
  l('gatedBy', 'rk-reslimit', 'act-res-policy'),
  ...['rk-workerpod', 'rk-sandbox', 'rk-snapshot', 'rk-workspace', 'rk-wsversions', 'rk-memory', 'rk-session'].map((r) => l('gatedBy', r, 'act-res-purge')),
  ...['rk-pyenv', 'rk-pkg', 'gt-pkg', 'gt-fs'].map((r) => l('gatedBy', r, 'act-pkg-install')),
  ...['rk-forged', 'rk-usertool', 'gt-forge'].map((r) => l('gatedBy', r, 'act-tool-register')),
  l('gatedBy', 'rk-chatshare', 'act-chat-share'),
  ...['rk-model', 'rk-llmkey'].map((r) => l('gatedBy', r, 'act-model-change')),
  ...['rk-quota', 'td-1', 'td-2', 'td-3', 'td-4', 'td-5'].map((r) => l('gatedBy', r, 'act-quota-policy')),
  l('gatedBy', 'rk-agentstore', 'act-store-publish'),
  ...['rk-release', 'rk-appserver', 'rk-mcp', 'rk-toolstore', 'rk-apitool'].map((r) => l('gatedBy', r, 'act-env-promote')),
  // 고정 · 복제(사본과 동결 보관본)
  ...['rk-copy', 'rk-freezesnap'].map((r) => l('gatedBy', r, 'act-freeze')), l('gatedBy', 'rk-copy', 'act-duplicate'),
  // 자기 변경 · 에이전트 만들기, 기기 연결, 앱 만들기 · 실행, Teams 방 등록, 통제 정책 변경
  ...['rk-evolution', 'rk-agentbuilder', 'gt-self'].map((r) => l('gatedBy', r, 'act-self-change')),
  ...['rk-device', 'rk-pcfolder', 'gt-device'].map((r) => l('gatedBy', r, 'act-device-link')),
  ...['rk-app', 'rk-appdata', 'gt-app'].map((r) => l('gatedBy', r, 'act-app-create')),
  l('gatedBy', 'rk-teamsroom', 'act-teams-invite'),
  ...['cp-pii', 'cp-forbid', 'cp-guard'].map((r) => l('gatedBy', r, 'act-control-policy')),
  l('handles', 'tb-api', 'rk-apitool'),
  // 인증 토큰 · 키가 증명하는 대상. 노출 경로가 빠진 데이터에서도 키가 자원 종류 쪽 링크로 남는다
  l('authenticates', 'key-runner', 'sbx'),
  l('authenticates', 'key-deploy', 'ex-agent-api'), l('authenticates', 'key-deploy', 'rk-release'),
  l('authenticates', 'key-deploy-session', 'ex-agent-api'), l('authenticates', 'key-deploy-session', 'ex-agent-public'), l('authenticates', 'key-deploy-session', 'rk-guestsession'),
  l('authenticates', 'key-app', 'ex-app-api'), l('authenticates', 'key-app', 'rk-appapi'),
  l('authenticates', 'key-app-share', 'ex-app-share'), l('authenticates', 'key-app-share', 'rk-appshare'),
  l('authenticates', 'key-app-view', 'rk-app'), l('authenticates', 'key-app-llm', 'rk-appllm'), l('authenticates', 'key-chat-share', 'rk-chatshare'),
  l('authenticates', 'key-api-file', 'rk-apifile'), l('authenticates', 'key-transfer', 'rk-device'),
  l('authenticates', 'key-llm', 'rk-llmkey'),
  l('authenticates', 'key-ssh', 'ssh-personal'), l('authenticates', 'key-session', 'rk-session'),
  l('authenticates', 'key-storage-enc', 'rk-workspace'), l('authenticates', 'key-storage-enc', 'rk-snapshot'), l('authenticates', 'key-storage-enc', 'rk-llmkey'),
  l('authenticates', 'key-vllm-manual', 'rk-model'), l('authenticates', 'key-devstudio', 'rk-appserver'), l('authenticates', 'key-mcp-session', 'rk-mcp'),
  l('authenticates', 'key-ssh-global', 'ssh-personal'), l('authenticates', 'key-ssh-global', 'rk-ssh'), l('authenticates', 'key-vm-control', 'rk-vm'),
  l('authenticates', 'key-device-code', 'rk-device'), l('authenticates', 'key-deploy', 'rk-voicebot'),
  // 권고 정책의 뎁스
  l('atDepth', 'tq-rec-all', 'td-1'),
];
// 제품 결재 행위(RESOURCE_GATES)도, 위의 제품에 없는 행위도 걸리지 않은 자원 종류: 한도 · 동작이 운영 설정이나 배포 값 · 코드 값으로만 정해진다
const GATED_KINDS = new Set([...RESOURCE_GATES.map(([r]) => r), ...CODE_FACT_LINKS.filter((x) => x.type === 'gatedBy').map((x) => x.from)]);
CODE_FACT_LINKS.push(...RESOURCE_KINDS.filter((k) => !GATED_KINDS.has(k.id)).map((k) => l('gatedBy', k.id, 'act-config-change')));

// 에이전트 노드 값(시험 Geny 가 모두 같은 기본값)과 일하는 곳(시험 Geny 는 모두 기존 샌드박스)
const RUN = { maxIterations: 20, contextWindow: 0, compaction: true, workPlace: 'sandbox' };
const tq = (id: string, name: string, targetType: string, period: string, deployScope: string, tokenLimit: number, onExceed: string, more: Obj['props'] = {}) =>
  o(id, 'TokenQuotaPolicy', name, { targetType, period, scope: 'total', deployScope, tokenLimit, onExceed, active: true, origin: 'synced', ...more });
// 정책 기준 사용량(아이디, 정책, 사용자, 토큰). 사용량 0 은 두지 않는다
const USAGES: [string, string, string, number][] = [
  ['qu-han', 'tq-user-han', 'p-han', 400000], ['qu-staff-lee', 'tq-role-staff', 'p-lee', 250000], ['qu-staff-new', 'tq-role-staff', 'p-new', 10000],
  ['qu-nonsu-park', 'tq-nonsu', 'p-park', 310000], ['qu-ext-jung', 'tq-model-ext', 'p-jung', 120000], ['qu-ext-han', 'tq-model-ext', 'p-han', 20000],
];
const tb =(id: string, title: string, key: string, locked = false) => o(id, 'ToolBundle', title, { key, locked, hitl: false, effects: BUNDLE_EFFECTS[key] ?? [], rwSplit: false, ...(CODE_LOCKED_BUNDLES.includes(key) ? { codeLocked: true } : {}) });


// ── 제품 코드 값의 뜻: 제품 사실(과 이 파일의 시험 값) 운영 설정에 선택지 이름 · 단위 · 통제 값을 붙인다 ──
// 설치가 그 키를 설정 카탈로그로 알려 주면 설치의 선택지 · 이름표가 이것을 대신한다(어댑터 addSettings)
const VALUE_WORDS: Record<string, string> = {
  observe: '기록만', enforce: '막기', auto: '가능한 경우', require: '필수', allowlist: '허용 목록', pass: '결재 없이 통과', block: '막음',
  live_original: '원본으로 실행', continue: '턴 계속', stop: '턴 멈춤', owner_full: '주인 권한 · 전체 도구', guest_rules: '게스트 규칙',
  agent: '에이전트 단위', agent_user: '에이전트 × 사용자 단위', none: '없음', required: '필수', allow: '막지 않고 진행', ssh: '상한 밖: SSH 서버 접속',
  narrowest: '가장 좁은 묶음으로 판정', unjudged: '판정 없이 실행', all: '모두 허용', read_only: '읽기만 허용', hold: '확인 전까지 막음',
  global: '모든 역할', scoped: '감독 범위 안', publication: '승인된 발행본으로 실행', all_turns: '모든 턴 녹화', owner_turns: '주인 턴만 녹화',
  recall: '설치 사본 회수', deny_internal: '회사 DB · 플랫폼 내부 차단', refuse_start: '기동 거부', env_value: '파드 명세에 값으로', secret_ref: 'Secret 참조',
  deploy_default: '배포 설정 값으로 진행', skip: '보관 건너뜀', alert_hold: '알림 · 파드 교체 보류', allowed: '허용', blocked: '차단',
  department_personal: '부서용 · 개인형 구분', catalog_locked: '정의의 모델로 고정', shared_key: '공용 키로 진행', limited: '한도 설정',
  bypass: '결재 없이 저장', follow_filestore: '파일 저장소 결재를 따름', empty: '빈 값', public: '공용 저장소', mirror: '사내 미러',
  node_opt_in: '노드에서 켠 경우만',
};
const KEY_VALUES: Record<string, Record<string, string>> = {
  AI_CHAT_QUOTA_SCOPE: { guest: '게스트만', all: '모든 사용자', off: '적용 안 함' },
  SANDBOX_ROLE: { legacy: '공용 파드', control: '사용자별 워커 파드', worker: '워커' },
  SANDBOX_INTERNAL_TOKEN: { empty: '빈 값', set: '설정됨' },
  PIP_INDEX_URL: { public: '공용 저장소', mirror: '사내 미러' },
  XGEN_SHARED_DEFINITION_WRITE_ONLY: { true: '조회 제한', false: '조회 가능' },
  SANDBOX_SHELL_CONFINE: { off: '꺼짐', auto: '가능한 경우', require: '필수' },
  SHARE_POLICY: { INDEPENDENT: '배포와 무관하게 공유', DEPLOY_GATED: '배포 승인 후 공유' },
  SHARE_PERMISSION_MODE: { READ_ONLY: '읽기만', READ_WRITE_ALLOWED: '읽기 · 쓰기 허용' },
  SHARE_ON_UNDEPLOY: { SUSPEND: '공유 중지 후 재배포 시 복원', REVOKE: '공유 설정 삭제', RETAIN: '기존 공유 유지' },
  XGEN_SANDBOX_BACKEND: { '': '기존 샌드박스(값 없음)', sandbox: '기존 샌드박스(파드)', vm: '에이전트 컴퓨터(VM)', agent: '에이전트마다 고름' },
  XGEN_VM_FALLBACK: { '': '기존 샌드박스로 넘김(값 없음)', on: '기존 샌드박스로 넘김', off: '넘기지 않음' },
  XGEN_VM_NETWORK: { '': 'proxy(값 없음)', proxy: 'proxy · 웹만, 허용 목록 적용', nat: 'nat · 모든 공인 주소', none: 'none · 바깥과 통신하지 않음' },
  XGEN_VM_EGRESS_MODE: { '': '정책 없음(네트워크 설정만 적용)', block: '차단 · 플랫폼 주소만', allowlist: '부분 허용', open: '전체 허용' },
  XGEN_VM_APP_SERVING: { '': '작업 중인 앱(값 없음)', workspace: '작업 중인 앱', release: '배포 버전(에이전트의 컴퓨터)', dedicated: '배포 버전(앱 서빙 컴퓨터)' },
  REFRESH_ROTATION_MODE: { off: '회전 안 함', browser: '브라우저 로그인만 회전', enforce: '모든 클라이언트 회전' },
  SANDBOX_EGRESS_POLICY: { '': '차단 없음', deny_internal: '회사 DB · 플랫폼 내부 차단', allowlist: '허용 목록' },
};
const KEY_UNIT: Record<string, { unit?: string; zero?: string }> = {
  INACTIVITY_TIMEOUT_MIN: { zero: '꺼짐' }, EXECUTION_MAX_TOKENS: { zero: '0(무제한)' }, EXECUTION_MAX_COST: { zero: '0(무제한)' },
  GENY_AGENT_BUILDER_DAILY_LIMIT: { unit: '개/일' },
  XGEN_VM_ALWAYS_ON_MAX_PER_USER: { unit: '대', zero: '꺼짐' }, SANDBOX_APP_IDLE_TTL_S: { zero: '0(유휴에도 종료 안 함)' },
};
/** 통제 설정의 통제 값: 그 값이어야 통제가 적용된다(closedValue), 값이 있으면(set) · 0 이 아니면(nonzero) 적용. severity 는 제품에 없을 때의 심각도 */
const KEY_CONTROL: Record<string, { closedValue?: string; closedWhen?: string; severity?: string }> = {
  SANDBOX_WORKER_SECRET_REF: { severity: 'high', closedValue: 'secret_ref' }, SANDBOX_PACKAGE_ALLOWLIST: { severity: 'mid', closedValue: 'allowlist' },
  XGEN_SHARED_DEFINITION_WRITE_ONLY: { severity: 'mid', closedValue: 'true' }, SHARE_PUBLIC_AUDIENCE: { severity: 'high', closedValue: 'blocked' },
  AGENT_USAGE_SCOPE: { severity: 'mid', closedValue: 'department_personal' }, CONVERSATION_MODEL_SWITCH: { severity: 'mid', closedValue: 'catalog_locked' },
  TOKEN_QUOTA_INSTALL_TOTAL: { severity: 'mid', closedValue: 'on' }, TOKEN_QUOTA_PER_AGENT: { severity: 'high', closedValue: 'on' },
  TOKEN_QUOTA_AUDIT_VIEW: { severity: 'mid', closedValue: 'on' }, EXECUTION_MAX_TOKENS: { severity: 'mid', closedValue: 'limited', closedWhen: 'nonzero' },
  EXECUTION_MAX_COST: { severity: 'low', closedValue: 'limited', closedWhen: 'nonzero' }, AGENT_OUTPUT_UPLOAD_APPROVAL: { severity: 'low', closedValue: 'follow_filestore' },
  TOOL_STORE_RECALL: { closedValue: 'recall' }, RSI_TURN_RECORDING: { closedValue: 'owner_turns' }, RESOURCE_LIMIT_ADMIN: { closedValue: 'on' },
  RESOURCE_ADMIN_AUDIT: { closedValue: 'on' }, RESOURCE_ADMIN_VIEW: { closedValue: 'on' }, TOOL_PERMISSION_CEILING: { closedWhen: 'set' },
};
const PLAIN_VALUES = new Set(['', 'true', 'false', 'on', 'off']);
/** 이 파일의 운영 설정에 값의 뜻을 붙인다(값 · 통제 값 · 키의 알려진 선택지). */
function meanSettings(objs: Obj[]): void {
  objs.filter((x) => x.type === 'Setting').forEach((x) => {
    const k = String(x.props.key);
    const ctl = KEY_CONTROL[k] ?? {};
    Object.entries(ctl).forEach(([a, v]) => { if (v !== undefined) x.props[a] = v; });
    const known = KEY_VALUES[k] ?? {};
    const vals = [...new Set([...Object.keys(known), String(x.props.value ?? ''), ...(ctl.closedValue ? [ctl.closedValue] : [])])]
      .filter((v) => known[v] !== undefined || (!PLAIN_VALUES.has(v) && VALUE_WORDS[v] !== undefined));
    if (vals.length) { x.props.optionValues = vals; x.props.optionLabels = vals.map((v) => known[v] ?? VALUE_WORDS[v] ?? v); }
    const u = KEY_UNIT[k];
    if (u?.unit) x.props.unit = u.unit;
    if (u?.zero) x.props.zero = u.zero;
  });
}

const objects: Obj[] = [
  o('dept-digital', 'Department', '디지털영업부', { code: 'D210', headcount: 18 }),
  o('dept-loan', 'Department', '여신심사부', { code: 'L110', headcount: 12 }),
  o('dept-comp', 'Department', '준법감시부', { code: 'C010', headcount: 7 }),
  o('dept-audit', 'Department', '감사부', { code: 'A010', headcount: 9 }),
  o('dept-it', 'Department', 'IT기획부', { code: 'T100', headcount: 15 }),
  o('dept-sec', 'Department', '정보보호부', { code: 'S100', headcount: 6 }),

  o('role-staff', 'Role', '현업 사용자', { key: 'staff', permissions: ['main.agentflow:read'], toolMode: 'unset' }),
  o('role-maker', 'Role', '에이전트 제작자', { key: 'agent_maker', permissions: ['main.agentflow:manage'], toolMode: 'unset' }),
  o('role-lead', 'Role', '부서장', { key: 'dept_lead', permissions: ['main.agentflow:read'], toolMode: 'unset' }),
  o('role-gov', 'Role', '거버넌스 담당', { key: 'gov_role', permissions: ['admin.governance:manage', 'admin.monitoring:manage'], toolMode: 'unset' }),
  o('role-it', 'Role', 'IT 관리자', { key: 'it_admin', permissions: ['admin.agentflow-manage:manage', 'admin.role:manage'], toolMode: 'unset' }),
  o('role-sec', 'Role', '정보보호 담당', { key: 'sec_officer', permissions: ['admin.governance-pii:manage'], toolMode: 'unset' }),

  o('p-han', 'Person', '한지원', { department: '디지털영업부', isSuperuser: false, status: 'active' }),
  o('p-kang', 'Person', '강태오', { department: '디지털영업부', isSuperuser: false, status: 'inactive' }),
  o('p-lee', 'Person', '이도윤', { department: '여신심사부', isSuperuser: false, status: 'active' }),
  o('p-moon', 'Person', '문가람', { department: '여신심사부', isSuperuser: false, status: 'active' }),
  o('p-park', 'Person', '박서연', { department: '준법감시부', isSuperuser: false, status: 'active' }),
  o('p-jung', 'Person', '정하은', { department: '감사부', isSuperuser: false, status: 'active' }),
  o('p-choi', 'Person', '최민재', { department: 'IT기획부', isSuperuser: true, status: 'active' }),
  o('p-yoon', 'Person', '윤소희', { department: '정보보호부', isSuperuser: false, status: 'active' }),
  o('p-new', 'Person', '신규 입사자', { department: '디지털영업부', isSuperuser: false, status: 'active' }),
  o('p-guest', 'Person', '협력사 계정', { department: 'IT기획부', isSuperuser: false, status: 'active' }),

  o('ag-report', 'Agent', '일일 연체 리포트 Geny', { engine: 'geny', stage: 'deployed', riskGrade: 'medium', runs90d: 412, shared: true, promptScope: 'limited', modelEndpoint: 'catalog', ...RUN }),
  o('ag-loan', 'Agent', '여신 심사 보조 Geny', { engine: 'geny', stage: 'pending', riskGrade: 'none', runs90d: 37, shared: false, promptScope: 'limited', modelEndpoint: 'catalog', ...RUN }),
  o('ag-rule', 'Agent', '내규 QA Geny', { engine: 'geny', stage: 'deployed', riskGrade: 'none', runs90d: 1284, shared: true, promptScope: 'open', modelEndpoint: 'catalog', ...RUN }),
  o('ag-audit', 'Agent', '상시감사 점검 Geny', { engine: 'geny', stage: 'deployed', riskGrade: 'high', runs90d: 96, shared: true, promptScope: 'limited', modelEndpoint: 'catalog', ...RUN }),
  o('ag-terminal', 'Agent', '단말 화면 안내 Geny', { engine: 'geny', stage: 'idle', riskGrade: 'none', runs90d: 58, shared: false, promptScope: 'limited', modelEndpoint: 'override', ...RUN }),
  o('ag-mkt', 'Agent', '상품 안내 문구 Geny', { engine: 'geny', stage: 'idle', riskGrade: 'none', runs90d: 203, shared: true, promptScope: 'open', modelEndpoint: 'catalog', ...RUN }),
  o('ag-month', 'Agent', '월말 집계 Geny', { engine: 'geny', stage: 'idle', riskGrade: 'none', runs90d: 12, shared: false, promptScope: 'limited', modelEndpoint: 'catalog', ...RUN }),
  o('ag-rsi', 'Agent', '자기 개선 실험 Geny(RSI)', { engine: 'geny_rsi', stage: 'idle', riskGrade: 'none', runs90d: 26, shared: false, promptScope: 'open', modelEndpoint: 'catalog', ...RUN }),
  o('ag-personal', 'Agent', '개인 업무 Geny', { engine: 'geny', stage: 'idle', riskGrade: 'none', runs90d: 89, shared: false, promptScope: 'open', modelEndpoint: 'catalog', ...RUN }),
  o('ag-report-pub', 'Agent', '연체 리포트 Geny 배포본', { engine: 'geny', stage: 'idle', variant: 'publication', shared: false, runs90d: 0, ...RUN }),
  o('ag-personal-frozen', 'Agent', '개인 업무 Geny 고정본', { engine: 'geny', stage: 'idle', variant: 'frozen', shared: false, runs90d: 0, ...RUN }),
  o('rel-report-pub', 'ReleaseRecord', '연체 리포트 Geny 배포본 기록', { at: '2026-09-26', fromVersion: 'v3', definitionHash: 'sha-report-v3', warnings: [], envListed: false }),
  o('rel-personal-frozen', 'ReleaseRecord', '개인 업무 Geny 고정본 기록', { at: '2026-11-02', fromVersion: 'v5', definitionHash: 'sha-personal-v5', warnings: ['보관본 없이 색인만으로 고정'], envListed: false }),
  o('app-report-board', 'AgentApp', '연체 현황 화면', { kind: 'service', audience: 'public', apiStage: 'open' }),

  tb('tb-rag', '문서 검색(RAG)', 'rag'),
  tb('tb-db', '회사 DB 조회', 'db'),
  tb('tb-file', '파일 저장소', 'file'),
  tb('tb-msg', '메시지 보내기', 'msg'),
  tb('tb-api', '외부 API 호출', 'api'),
  tb('tb-mcp', '외부 MCP 서버', 'mcp'),
  tb('tb-web', '웹 검색 · 웹 읽기', 'web'),
  tb('tb-ssh', 'SSH 서버 접속', 'ssh'),
  tb('tb-workflow', '다른 워크플로 실행', 'workflow'),
  tb('tb-rag-index', '문서 모음에 저장(색인)', 'rag_index'),
  tb('tb-git', '코드 저장소', 'git'),
  tb('tb-work', '업무 도구', 'work'),
  tb('tb-image', '이미지 생성', 'image'),
  tb('tb-pgmcp', 'PostgreSQL 직접 접속', 'pgmcp', true),
  // 에이전트 도구(server_host.py:60-95 · user_pc.py:1-17). family 'memory' 는 규칙이 찾는 값이라 그대로 둔다.
  // gate: 설치가 그 도구를 끌 수 있는 스위치(builtin_tools.py 패밀리 설정 · 배포 값). 패키지 설치 · 도구 만들기 · 예약 작업 · 사용자 PC 는 끄는 스위치가 없다
  o('gt-fs', 'AgentTool', '셸 · 파일 쓰기 · 파이썬 환경', { family: 'Bash · Write · Edit · NotebookEdit · PythonEnv', location: 'sandbox', mutates: 'sandbox', releaseTurn: 'removed', judged: false, gate: 'shell|filesystem', evidence: 'WF editor/geny_bridge/builtin_tools.py:62-70,121-124' }),
  // 시스템 패키지는 주인의 영구 상태 묶음(GUEST_EXCLUDED_TOOLS, server_host.py:69-74)
  o('gt-pkg', 'AgentTool', '시스템 패키지 설치', { family: 'SystemPackages', location: 'sandbox', mutates: 'owner_state', releaseTurn: 'removed', judged: false }),
  // 제한 턴에도 남는 읽기 도구(웹 조회는 묶음 tb-web)
  o('gt-read', 'AgentTool', '파일 읽기 · 기억 읽기', { family: '파일 읽기 · 파일 찾기 · 기억 읽기 · 기억 검색', location: 'sandbox', mutates: 'none', releaseTurn: 'kept', gate: 'filesystem', evidence: 'WF editor/geny_bridge/builtin_tools.py:62-70,121-124' }),
  o('gt-forge', 'AgentTool', '도구 만들기', { family: 'ForgeTool · DeleteForgedTool', location: 'sandbox', mutates: 'owner_state', releaseTurn: 'removed', judged: false }),
  o('gt-job', 'AgentTool', '예약 작업 등록', { family: 'JobSchedule · JobList · JobCancel', location: 'server', mutates: 'owner_state', releaseTurn: 'removed', judged: false }),
  o('gt-memory', 'AgentTool', '기억 쓰기', { family: 'memory', location: 'server', mutates: 'owner_state', releaseTurn: 'removed', judged: false }),
  o('gt-self', 'AgentTool', '자기 설정 변경 · 에이전트 만들기', { family: 'WorkflowSelf · agent_builder', location: 'server', mutates: 'owner_state', releaseTurn: 'removed', judged: false, gate: 'agent_builder', evidence: 'WF editor/geny_bridge/agent_builder.py:45' }),
  o('gt-app', 'AgentTool', '앱 만들기 · 배포', { family: 'AppCreate · AppPublish · AppDeploy · AppDelete', location: 'sandbox', mutates: 'owner_state', releaseTurn: 'removed', judged: false, gate: 'env:XGEN_APPS_ENABLED', evidence: 'WF editor/geny_bridge/app_tools.py:92-94' }),
  o('gt-device', 'AgentTool', '사용자 PC 도구', { family: 'UserPc · _UserPcRun · Shell · CopyToWorkspace · CopyFromWorkspace · 커넥터 브라우저 · mcp_local_*', location: 'user_pc', judged: false }),
  // 나가는 통신: 기존 샌드박스(파드)에는 막는 장치가 없다(근거 geny-evidence 의 sbx, vm_network.py:21-22). 차단 목록을 비운 값으로 박아 두지 않는다
  o('sbx', 'Sandbox', '샌드박스 러너', { mode: 'control', confine: 'auto', egressControl: 'none', releaseScope: 'conversation' }),
  // Geny 별 자원: 한도 임박(연체 리포트 샌드박스) · 한도 초과와 보류 파일(연체 리포트 작업 공간) · 제한 없음(개인 업무 샌드박스)
  o('sbx-report', 'AgentSandbox', '연체 리포트 Geny 샌드박스', { quotaMB: 20480, custom: false, usedMB: 18000, pods: 2 }),
  o('sbx-personal', 'AgentSandbox', '개인 업무 Geny 샌드박스', { quotaMB: 0, custom: true, usedMB: 12000, pods: 1 }),
  o('ws-report', 'Workspace', '연체 리포트 Geny 작업 공간', { quotaMB: 10240, custom: false, usedMB: 10300, files: 412, heldFiles: 3 }),
  o('ws-personal', 'Workspace', '개인 업무 Geny 작업 공간', { quotaMB: 32768, custom: true, usedMB: 2100, files: 96, heldFiles: 0 }),
  o('snap-report', 'Snapshot', '연체 리포트 Geny 보관본', { sizeMB: 9000, partitions: 2, store: 'minio' }),
  o('mem-report', 'AgentMemory', '연체 리포트 Geny 기억', { readOnly: false }),
  o('mem-personal', 'AgentMemory', '개인 업무 Geny 기억', { readOnly: false }),
  o('mem-personal-frozen', 'AgentMemory', '개인 업무 Geny 고정본 기억', { readOnly: true }),
  o('sch-daily', 'Schedule', '매일 08:00 연체 리포트', { cron: '매일 08:00', runsVersion: 'original', runsAs: 'creator', kind: 'agent', checked: true }),
  o('sch-cleanup', 'Schedule', '매주 월 09:00 정리 스크립트', { cron: '매주 월 09:00', runsVersion: 'original', runsAs: 'creator', kind: 'script', checked: false }),
  // 외부 노출 경로(코드 사실, xgen-workflow a3d799e5). 값을 확인하지 못한 칸은 비워 둔다.
  o('ex-agent-api', 'Exposure', '에이전트 배포 API', { path: 'agent_api', auth: ['deploy_key', 'login'], versionPinned: true, rateLimited: false, keyStorage: 'plain', keyPerCaller: false, metered: true, conversationId: 'caller_scoped', expiry: false, quotaOwner: 'owner', callerQuota: false }),
  o('ex-agent-public', 'Exposure', '공개 배포', { path: 'agent_public', auth: ['none'], versionPinned: true, rateLimited: true, keyStorage: 'none', conversationId: 'server_issued', expiry: false, quotaOwner: 'owner', callerQuota: false }),
  o('ex-app-share', 'Exposure', '앱 공유 링크', { path: 'app_share', auth: ['share_token'], versionPinned: false, rateLimited: false, keyStorage: 'none', metered: false, conversationId: 'none', expiry: false, quotaOwner: 'owner', callerQuota: false }),
  o('ex-app-api', 'Exposure', '앱 API', { path: 'app_api', auth: ['app_key'], versionPinned: true, rateLimited: false, keyStorage: 'hashed', keyPerCaller: false, metered: false, conversationId: 'none', expiry: false, quotaOwner: 'owner', callerQuota: false }),
  ...RESOURCE_KINDS,

  o('db-dw', 'DbConnection', '정보계 DW', { dbType: 'PostgreSQL', access: 'read_only', masked: true, rowCap: 1000 }),
  o('db-loan', 'DbConnection', '여신 원장', { dbType: 'Oracle', access: 'read_only', masked: false, rowCap: 1000 }),
  o('db-audit', 'DbConnection', '감사 DW 뷰', { dbType: 'Oracle', access: 'read_only', masked: true, rowCap: 1000 }),
  o('kb-loan', 'Collection', '여신 내규', { docs: 214, piiCheck: true }),
  o('kb-rule', 'Collection', '사내 규정집', { docs: 1032, piiCheck: true }),
  o('kb-product', 'Collection', '상품 설명서', { docs: 86, piiCheck: true }),
  o('st-ai', 'FileStore', 'AI 생성문서 저장소', { retentionDays: 90 }),
  o('api-audit', 'ApiTool', '감사 시나리오 조회 API', { host: '감사 시스템', approvedOnly: false, registeredBy: 'user' }),
  o('mcp-terminal', 'McpServer', '단말 화면 호출', { location: 'user_pc', catalog: 'none' }),
  o('ssh-personal', 'SshServer', '사용자 개인 SSH 서버', { registeredBy: 'user' }),
  o('llm-main', 'LlmModel', '사내 LLM', { provider: 'vLLM', modelId: 'qwen-27b', network: 'closed', catalog: 'enabled', roleScope: 'all', maxContext: 32000 }),
  o('llm-ext', 'LlmModel', 'openai · gpt-ext', { provider: 'openai', modelId: 'gpt-ext', network: 'external', catalog: 'enabled', roleScope: 'all', tokens30d: 1400000 }),
  o('llm-ext2', 'LlmModel', 'anthropic · claude-ext', { provider: 'anthropic', modelId: 'claude-ext', network: 'external', catalog: 'disabled', roleScope: 'roles' }),

  o('act-deploy', 'ApprovalAction', '에이전트 배포', { key: 'agent.deploy', exists: true, required: true, lineLocked: false }),
  o('act-redeploy', 'ApprovalAction', '에이전트 재배포', { key: 'agent.redeploy', exists: true, required: false, lineLocked: false }),
  o('act-share', 'ApprovalAction', '에이전트 공유', { key: 'agent.share', exists: true, required: false, lineLocked: false }),
  o('act-db-create', 'ApprovalAction', 'DB 연결 생성', { key: 'db.create', exists: true, required: true, lineLocked: false }),
  o('act-db-share', 'ApprovalAction', 'DB 연결 공유', { key: 'db.share', exists: true, required: true, lineLocked: false }),
  o('act-kb-create', 'ApprovalAction', '지식 컬렉션 생성', { key: 'collection.create', exists: true, required: false, lineLocked: false }),
  o('act-kb-upload', 'ApprovalAction', '지식 문서 업로드', { key: 'collection.upload', exists: true, required: true, lineLocked: false }),
  o('act-fs-upload', 'ApprovalAction', '파일 저장소 업로드', { key: 'filestore.upload', exists: true, required: false, lineLocked: false }),
  o('act-tool', 'ApprovalAction', '도구 스토어 게시', { key: 'tool.publish', exists: true, required: false, lineLocked: false }),
  o('act-app-share', 'ApprovalAction', '앱 공유', { key: 'app.share', exists: true, required: false, lineLocked: false }),
  o('act-app-api', 'ApprovalAction', '앱 API 배포', { key: 'app.api_deploy', exists: true, required: false, lineLocked: false }),
  o('act-app-apire', 'ApprovalAction', '앱 API 재배포', { key: 'app.api_redeploy', exists: true, required: true, lineLocked: false }),
  o('act-mcp', 'ApprovalAction', 'MCP 연결', { key: 'mcp.connect', exists: false, severity: 'high' }),
  o('act-api', 'ApprovalAction', 'API 도구 등록', { key: 'api.register', exists: false, severity: 'high' }),
  o('act-toolex', 'ApprovalAction', '워크플로 예외 부여', { key: 'toolperm.exception', exists: false, severity: 'high' }),
  o('act-toolperm', 'ApprovalAction', '도구 권한 완화', { key: 'toolperm.policy', exists: false, severity: 'high' }),
  o('act-job-create', 'ApprovalAction', '예약 작업 등록', { key: 'job.create', exists: false, severity: 'high' }),
  o('act-ssh', 'ApprovalAction', 'SSH 서버 등록', { key: 'ssh.register', exists: false, severity: 'high' }),
  // 고정 · 복제는 결재 행위가 없다. 기준안은 원본 주인이 아닌 경우만 결재로 두므로 대상 링크(gatedBy)는 두지 않고 규칙 copy-owner-shift 가 본다
  o('act-freeze', 'ApprovalAction', '에이전트 고정', { key: 'agent.freeze', exists: false, severity: 'mid' }),
  o('act-duplicate', 'ApprovalAction', '에이전트 복제', { key: 'agent.duplicate', exists: false, severity: 'mid' }),
  // 자원 용량 변경은 제품에 있는 행위다(실데이터 아이디는 act-agent.resources)
  o('act-resources', 'ApprovalAction', '자원 용량 변경', { key: 'agent.resources', exists: true, required: false, lineLocked: false }),
  ...RESOURCE_ACTIONS,

  o('line-basic', 'ApprovalLine', '기본 결재선', { order: '부서장 → IT 관리자', approverType: 'person', external: false }),
  o('line-agent', 'ApprovalLine', 'AI Agent 배포 결재선', { order: '부서장 → IT 관리자 → 거버넌스 담당', approverType: 'person', external: false }),
  o('line-asset', 'ApprovalLine', '자산 등록 결재선', { order: 'IT 관리자 → 정보보호 담당', approverType: 'person', external: false }),
  o('line-kb', 'ApprovalLine', '지식 등록 결재선', { order: '부서장 → 거버넌스 담당', approverType: 'person', external: false }),
  o('form-basic', 'ApprovalForm', '기본 결재(2단계)', { steps: '기안 → 검토', hasEvaluation: false }),
  o('form-agent', 'ApprovalForm', 'AI Agent 배포 결재(3단계)', { steps: '기안 → 검토 → 위험도 평가 및 최종 결정', hasEvaluation: true }),
  o('form-doc', 'ApprovalForm', '문서 검토 결재(3단계)', { steps: '기안 → 검토 → 확인', hasEvaluation: false }),
  o('eval-ai', 'EvaluationForm', 'AI 위험도 평가지', { weights: '합법성 20 · 신뢰성 30 · 신의성실 20 · 보안성 30', grades: '초고위험 75+ · 고위험 50+ · 중위험 25+ · 저위험', inApproval: true }),

  o('cp-pii', 'ControlPolicy', '개인정보 마스킹', { policyType: 'pii', enabled: true, points: ['chat_input'], failOpen: false, onGeny: true }),
  o('cp-forbid', 'ControlPolicy', '금칙어', { policyType: 'forbidden', enabled: true, points: ['chat_input'], failOpen: false, onGeny: true }),
  o('cp-guard', 'ControlPolicy', '가드레일', { policyType: 'guarder', enabled: false, points: [], failOpen: true, onGeny: false, exists: true }),
  o('cp-prompt', 'ControlPolicy', '프롬프트 보호', { policyType: 'prompt', enabled: false, points: [], failOpen: false, onGeny: false, exists: false }),

  o('tx-mkt', 'ToolException', '한지원 · 상품 안내 문구 Geny · 웹 읽기', { status: 'active', version: 'v1.0', until: '2026-12-01', reason: '공개 상품 비교 페이지 읽기' }),
  o('tx-personal', 'ToolException', '한지원 · 개인 업무 Geny · SSH', { status: 'version_changed', version: 'v1.0', until: '2026-12-10', reason: '점검 서버 로그 받기' }),
  // 같은 대상의 예외가 둘(이전 버전 · 지금 버전). 이전 버전을 먼저 둬야 예외 선택 순서를 시험한다.
  o('tx-audit-old', 'ToolException', '정하은 · 상시감사 점검 Geny · SSH(이전 버전)', { status: 'version_changed', version: 'v1.0', until: '2026-12-20', reason: '점검 서버 로그 받기' }),
  o('tx-audit', 'ToolException', '정하은 · 상시감사 점검 Geny · SSH', { status: 'active', version: 'v1.1', until: '2026-12-20', reason: '점검 서버 로그 받기' }),

  o('set-share', 'Setting', '공유 정책', { key: 'SHARE_POLICY', value: 'INDEPENDENT', menu: '환경 설정 > 전체 설정', exists: true }),
  o('set-exempt', 'Setting', '슈퍼유저 결재 면제', { key: 'APPROVAL_SUPERUSER_EXEMPT', value: 'true', menu: '결재 설정 > 결재 목록 설정', exists: true }),
  o('set-toolperm', 'Setting', '도구 권한 판정', { key: 'TOOL_PERMISSION', value: 'off', menu: '사용자 / 접근제어 > 도구 권한', exists: true }),
  o('set-tpdefault', 'Setting', '기본 적용 방식', { key: 'TOOL_PERMISSION_DEFAULT_MODE', value: 'observe', menu: '사용자 / 접근제어 > 도구 권한', exists: true }),
  o('set-apfail', 'Setting', '결재 규칙이 없는 경우', { key: 'APPROVAL_POLICY_MISSING', value: 'pass', menu: '(결재 엔진 공통 동작)', exists: false, failOpen: true, area: 'approval', behavior: '결재 규칙 표에 행이 없는 경우 결재가 필요 없는 것으로 봅니다. 배포 결재 호출부는 규칙을 읽지 못해도 진행합니다. 새 설치는 규칙이 비어 있어 모든 행위가 결재 없이 열립니다.' }),
  o('set-deployfb', 'Setting', '배포 발행본이 없는 경우', { key: 'DEPLOY_PUBLICATION_FALLBACK', value: 'live_original', menu: '(배포 실행 공통 동작)', exists: false, failOpen: true, area: 'isolation', behavior: 'API 키 배포 대화가 쓸 발행본이 없거나 조회에 실패한 경우 결재를 거친 사본 대신 원본(라이브) 정의로 답합니다(공개 배포는 발행본이 없으면 실행하지 않습니다). 승인 뒤 발행까지(15초 주기, 원본에 진행 중인 대화가 있으면 끝난 뒤 최대 5분 더) 원본이 응답하고, 그동안 게스트 대화는 원본의 기억 · 작업 공간 · 에이전트 단위 샌드박스를 씁니다. 기억 쓰기 도구는 제외되지만 읽기 전용 처리와 증류 끄기는 고정본에만 적용됩니다.' }),
  o('set-frozenfail', 'Setting', '제한 턴 정책 적용에 실패한 경우', { key: 'RESTRICTED_TURN_ON_ERROR', value: 'continue', menu: '(제한 턴 공통 동작)', exists: false, failOpen: true, area: 'isolation', behavior: 'API 키 배포 대화에서 도구를 제외하다 오류가 나도 턴을 이어 갑니다(공개 배포는 막습니다). 고정 여부 조회가 실패하면 고정본이 아닌 것으로 30초 동안 그대로 판정해, 사내 고정본 대화의 도구 제외 · 기억 읽기 전용 · 대화별 샌드박스와 RSI 고정본 정리 제외가 함께 풀리고 고정본 IDE 의 쓰기와 터미널이 열립니다. 배포 대화는 도구 제외는 유지되고 기억 · 샌드박스 격리가 풀립니다. 대화 id 가 비었거나 default 인 경우 에이전트 단위 샌드박스를 씁니다.' }),
  o('set-subagent', 'Setting', '배포 턴의 하위 에이전트', { key: 'SUBAGENT_DEPLOY_MODE', value: 'owner_full', menu: '(하위 에이전트 공통 동작)', exists: false, failOpen: true, area: 'tool', behavior: 'API 키 배포에서 호출한 하위 에이전트는 배포 주인 권한 · 전체 도구 · 원본 정의로 실행됩니다(공개 배포는 하위 에이전트 노드를 막습니다).' }),
  o('set-rsi', 'Setting', 'RSI 런타임 도구 보안', { key: 'RSI_TOOL_SECURITY', value: 'none', menu: '(Agent Geny RSI 노드)', exists: false, failOpen: true, area: 'isolation', behavior: 'RSI 런타임(v0.12.1)에는 실행 전 승인 · 결과 필터 필수 · 실행 예산 · 이벤트 가림 설정이 없고, 샌드박스가 없으면 셸이 서버 파드에서 경고만 남기고 실행됩니다.' }),
  o('set-memscope', 'Setting', '기억 단위', { key: 'GENY_MEMORY_SCOPE', value: 'agent', menu: '(런타임 기억 공통 동작)', exists: false, area: 'content', behavior: '기억은 에이전트(워크플로) 단위로 만들어집니다.' }),
  o('set-subypass', 'Setting', '슈퍼유저 자원 접근 검사 생략', { key: 'SUPERUSER_RESOURCE_BYPASS', value: 'on', menu: '(자원 공유 검사 공통 동작)', exists: false, area: 'tool', behavior: 'MCP 세션 · API 도구 · 에이전트 작업 공간과 IDE 에서 슈퍼유저는 소유 · 공유 검사를 생략하고 사유를 남기지 않습니다.' }),
  o('set-tpscope', 'Setting', '도구 권한 변경 범위', { key: 'TOOL_PERMISSION_ADMIN_SCOPE', value: 'global', menu: '사용자 / 접근제어 > 도구 권한', exists: false, area: 'tool', behavior: '역할 관리 권한 하나로 모든 역할의 허용 묶음 · 기본 적용 방식 · 예외를 변경합니다. 역할 부여에 적용되는 감독 범위와 위임 상한을 보지 않습니다.' }),
  o('set-sharerun', 'Setting', '공유 실행 버전', { key: 'SHARED_RUN_VERSION', value: 'live_original', menu: '(공유 실행 공통 동작)', exists: false, area: 'approval', behavior: '공유받은 사용자는 원본으로 실행합니다. 배포 승인 뒤의 손 수정 · WorkflowSelf 커밋 · RSI 자동 채택이 검토 없이 반영됩니다.' }),
  o('set-recall', 'Setting', '도구 게시 회수', { key: 'TOOL_STORE_RECALL', value: 'none', menu: '(도구 스토어 공통 동작)', exists: false, area: 'evidence', behavior: '게시를 내려도 내려받은 사본은 계속 쓰입니다. 관리자가 사본을 회수하는 수단과 도구 기준 호출 기록이 없습니다.' }),
  o('set-quotafail', 'Setting', 'LLM 사용량 한도 판정에 실패한 경우', { key: 'LLM_QUOTA_ON_ERROR', value: 'allow', menu: '(사용량 한도 공통 동작)', exists: false, failOpen: true, area: 'budget', behavior: '앱 LLM · RSI 정리는 주인 할당량, 품질 평가는 평가를 돌린 사용자의 할당량 판정에 실패한 경우 막지 않습니다. 실행 입구와 AI Chat 은 같은 실패에서 실행하지 않고, 에이전트 노드의 모델 층 판정은 턴이 오류로 끝납니다.' }),
  o('set-rsirec', 'Setting', 'RSI 턴 녹화', { key: 'RSI_TURN_RECORDING', value: 'all_turns', menu: '(Agent Geny RSI 노드)', exists: false, area: 'content', behavior: '앞 대화 · 입력 · 기억 검색 결과 · 도구 결과 원문과 답을 에이전트당 60개까지 남깁니다. 키 · 자격 증명만 제외하고 개인정보 통제는 적용되지 않으며, 에이전트 · 고정본을 삭제해도 RSI 표 다섯 개가 남습니다. 고정 · 게스트 턴의 녹화 여부는 런타임 코드로 확인되지 않았습니다.' }),
  o('set-unclassified', 'Setting', '묶음 밖 도구', { key: 'TOOL_PERMISSION_UNCLASSIFIED', value: 'unjudged', menu: '사용자 / 접근제어 > 도구 권한', exists: false, failOpen: true, area: 'tool', behavior: '어느 묶음에도 들지 않는 노드와 기본 도구 패밀리는 판정 · 기록 없이 실행됩니다.' }),
  o('set-newtool', 'Setting', '새 도구 기본값', { key: 'TOOL_NEW_ACTION_DEFAULT', value: 'all', menu: '사용자 / 접근제어 > 도구 권한', exists: false, failOpen: true, area: 'tool', behavior: '이미 분류된 노드 · MCP 서버에 새로 생긴 도구는 그 묶음을 허용한 역할에 바로 열립니다.' }),
  o('set-ceiling', 'Setting', '회사 상한', { key: 'TOOL_PERMISSION_CEILING', value: '', menu: '사용자 / 접근제어 > 도구 권한', exists: false, area: 'tool', behavior: '역할 허용 묶음을 합친 결과를 회사 상한으로 다시 제한하는 설정이 없습니다. 잠긴 묶음은 코드에 고정된 PostgreSQL 직접 접속 하나입니다.' }),
  o('set-maker', 'Setting', '에이전트 제작 권한 관리', { key: 'AGENT_PERMISSION_MANAGEMENT', value: 'false', menu: '환경 설정 > 전체 설정', exists: true }),
  // 셸 격리는 배포 값(코드 기본값 auto). 설치의 배포 값을 읽으면 그 값, 못 읽으면 코드 기본값으로 판정하지 않는다
  o('set-confine', 'Setting', '셸 격리', { key: 'SANDBOX_SHELL_CONFINE', value: 'auto', codeDefault: 'auto', readFrom: 'code', menu: '샌드박스 배포 값', exists: true, evidence: 'SBX@d856c63 app/runner/confine.py:81' }),
  o('set-egress', 'Setting', '샌드박스 바깥 연결 차단', { key: 'SANDBOX_EGRESS_POLICY', value: '', menu: '(적용 기능 없음)', exists: false }),
  o('set-guard', 'Setting', '가드레일 제공자', { key: 'GUARDER_PROVIDER', value: 'none', menu: '환경 설정 > 가드레일', exists: true }),
  o('set-smtp', 'Setting', '메일 허용 도메인', { key: 'SMTP_ALLOWED_DOMAINS', value: '', menu: '환경 설정 > 전체 설정', exists: true }),
  ...PLATFORM_SETTINGS,
  ...ADMIN_SETTINGS.map((x) => o(x.id, 'Setting', x.title, { key: x.key, value: x.test, menu: x.menu, exists: true })),

  ...TOKEN_DEPTHS,
  REC_ALL,
  // 등록된 토큰 한도 정책: 사용자 · 역할(개별, 경고만) · 역할(전체 풀, 초과) · 모든 비 관리자(배포 에이전트만) · 모델별(gpt-ext). 마지막은 모델별 권고 정책
  tq('tq-user-han', '한지원 월 한도', 'user', 'monthly', 'all', 1000000, 'block'),
  tq('tq-role-staff', '현업 사용자 일 한도', 'role', 'daily', 'all', 200000, 'warn'),
  tq('tq-pool-maker', '에이전트 제작자 월 풀', 'role_total', 'monthly', 'all', 5000000, 'block', { poolUsed: 5200000 }),
  tq('tq-nonsu', '비 관리자 배포 실행 일 한도', 'non_superusers', 'daily', 'deployed', 300000, 'block'),
  tq('tq-model-ext', 'gpt-ext 월 한도', 'all_users', 'monthly', 'all', 100000, 'block'),
  tq('tq-rec-m-ext2', '권고 · claude-ext 월 한도', 'all_users', 'monthly', 'all', REC_MODEL_LIMIT, 'block', { active: false, origin: 'recommended' }),
  ...AUTH_KEYS,

  o('req-report', 'ApprovalRequest', '연체 리포트 Geny 배포', { status: 'approved', step: '3/3', waitDays: 0 }),
  o('req-loan', 'ApprovalRequest', '여신 심사 보조 Geny 배포', { status: 'pending', step: '2차 검토', waitDays: 6 }),
  o('req-rule', 'ApprovalRequest', '내규 QA Geny 배포', { status: 'approved', step: '2/2', waitDays: 0 }),
  o('req-audit', 'ApprovalRequest', '상시감사 점검 Geny 배포', { status: 'approved', step: '3/3', waitDays: 0 }),
  o('req-dbaudit', 'ApprovalRequest', '감사 DW 뷰 DB 연결 생성', { status: 'approved', step: '2/2', waitDays: 0 }),
  o('req-kb', 'ApprovalRequest', '여신 내규 문서 업로드', { status: 'pending', step: '1차', waitDays: 43 }),
  o('ra-report', 'RiskAssessment', '연체 리포트 Geny 위험도', { grade: 'medium', score: 48, impact: 'DEPARTMENT' }),
  o('ra-audit', 'RiskAssessment', '상시감사 Geny 위험도', { grade: 'high', score: 61, impact: 'EMPLOYEES' }),
  o('insp-report', 'Inspection', '연체 리포트 Geny 반기 점검', { cycle: 'semi-annual', result: 'normal', due: '2027-04-02' }),
  o('insp-audit', 'Inspection', '상시감사 Geny 분기 점검', { cycle: 'quarterly', result: 'overdue', due: '2026-10-30' }),
  o('pe-pii', 'PolicyEvent', '개인정보 탐지 기록', { count30d: 12, enforced: true }),
  o('rc-1', 'ResourceChange', '한도 변경 #1', { target: 'workspace', fromMB: 10240, toMB: 32768, source: 'owner', platform: false, at: '2026-11-10' }),
  o('rc-2', 'ResourceChange', '한도 변경 #2', { target: 'sandbox', fromMB: 20480, toMB: 0, source: 'admin', platform: false, at: '2026-11-12' }),
];
// 토큰 사용량 기록의 이름은 정책 · 사용자 이름에서 만든다
const titleOf = (id: string) => objects.find((x) => x.id === id)?.title ?? id;
objects.push(...USAGES.map(([id, policy, person, usedTokens]) => o(id, 'QuotaUsage', `사용량 · ${titleOf(policy)} · ${titleOf(person)}`, { usedTokens })));

const baseLinks: Link[] = [
  l('memberOf', 'p-han', 'dept-digital'), l('memberOf', 'p-kang', 'dept-digital'), l('memberOf', 'p-lee', 'dept-loan'),
  l('memberOf', 'p-moon', 'dept-loan'), l('memberOf', 'p-park', 'dept-comp'), l('memberOf', 'p-jung', 'dept-audit'),
  l('memberOf', 'p-choi', 'dept-it'), l('memberOf', 'p-yoon', 'dept-sec'), l('memberOf', 'p-new', 'dept-digital'), l('memberOf', 'p-guest', 'dept-it'),
  l('hasRole', 'p-han', 'role-staff'), l('hasRole', 'p-han', 'role-maker'), l('hasRole', 'p-kang', 'role-lead'), l('hasRole', 'p-kang', 'role-maker'),
  l('hasRole', 'p-lee', 'role-staff'), l('hasRole', 'p-lee', 'role-maker'), l('hasRole', 'p-moon', 'role-lead'), l('hasRole', 'p-park', 'role-gov'),
  l('hasRole', 'p-jung', 'role-staff'), l('hasRole', 'p-jung', 'role-maker'), l('hasRole', 'p-choi', 'role-it'), l('hasRole', 'p-choi', 'role-maker'),
  l('hasRole', 'p-yoon', 'role-sec'), l('hasRole', 'p-new', 'role-staff'),

  l('owns', 'p-han', 'ag-report'), l('owns', 'p-lee', 'ag-loan'), l('owns', 'p-park', 'ag-rule'), l('owns', 'p-jung', 'ag-audit'),
  l('owns', 'p-choi', 'ag-terminal'), l('owns', 'p-kang', 'ag-mkt'), l('owns', 'p-han', 'ag-personal'),
  l('owns', 'p-han', 'ag-report-pub'), l('owns', 'p-choi', 'ag-personal-frozen'),
  l('owns', 'p-choi', 'db-dw'), l('owns', 'p-choi', 'db-loan'), l('owns', 'p-jung', 'db-audit'),
  l('sharedWith', 'ag-report', 'role-staff'), l('sharedWith', 'ag-rule', 'role-staff'), l('sharedWith', 'ag-audit', 'dept-audit'), l('sharedWith', 'ag-mkt', 'role-staff'),
  l('sharedWith', 'db-dw', 'role-maker'), l('sharedWith', 'db-loan', 'role-maker'),

  // 사본(배포본 · 고정본)과 그 기록
  l('derivedFrom', 'ag-report-pub', 'ag-report'), l('derivedFrom', 'ag-personal-frozen', 'ag-personal'),
  l('releasedAs', 'ag-report-pub', 'rel-report-pub'), l('releasedAs', 'ag-personal-frozen', 'rel-personal-frozen'),
  l('callsTool', 'ag-personal-frozen', 'gt-memory'),
  // 에이전트 앱
  l('builtBy', 'app-report-board', 'ag-report'), l('runsIn', 'app-report-board', 'sbx'),
  l('gatedBy', 'app-report-board', 'act-app-share'), l('gatedBy', 'app-report-board', 'act-app-api'), l('gatedBy', 'app-report-board', 'act-app-apire'),
  // 외부 노출
  l('exposes', 'ex-agent-api', 'ag-report'), l('exposes', 'ex-agent-api', 'ag-audit'), l('exposes', 'ex-agent-public', 'ag-rule'),
  l('exposes', 'ex-app-share', 'app-report-board'), l('exposes', 'ex-app-api', 'app-report-board'),
  l('deployAllows', 'ag-rule', 'tb-rag'),

  l('uses', 'ag-report', 'db-dw'), l('uses', 'ag-report', 'st-ai'), l('uses', 'ag-report', 'llm-main'),
  l('callsTool', 'ag-report', 'tb-db'), l('callsTool', 'ag-report', 'tb-file'), l('callsTool', 'ag-report', 'tb-msg'),
  l('callsTool', 'ag-report', 'gt-fs'), l('callsTool', 'ag-report', 'gt-job'), l('callsTool', 'ag-report', 'gt-app'), l('runsIn', 'ag-report', 'sbx'), l('storesIn', 'ag-report', 'ws-report'),
  l('triggers', 'sch-daily', 'ag-report'),
  l('uses', 'ag-loan', 'kb-loan'), l('uses', 'ag-loan', 'db-loan'), l('uses', 'ag-loan', 'llm-main'),
  l('callsTool', 'ag-loan', 'tb-rag'), l('callsTool', 'ag-loan', 'tb-db'), l('callsTool', 'ag-loan', 'tb-file'), l('callsTool', 'ag-loan', 'gt-fs'),
  l('runsIn', 'ag-loan', 'sbx'),
  l('uses', 'ag-rule', 'kb-rule'), l('uses', 'ag-rule', 'llm-main'), l('callsTool', 'ag-rule', 'tb-rag'),
  l('uses', 'ag-audit', 'api-audit'), l('uses', 'ag-audit', 'db-audit'), l('uses', 'ag-audit', 'llm-ext'),
  l('callsTool', 'ag-audit', 'tb-api'), l('callsTool', 'ag-audit', 'tb-db'),
  l('uses', 'ag-terminal', 'mcp-terminal'), l('uses', 'ag-terminal', 'llm-ext2'), l('callsTool', 'ag-terminal', 'gt-device'), l('callsTool', 'ag-terminal', 'tb-web'),
  l('uses', 'ag-mkt', 'kb-product'), l('uses', 'ag-mkt', 'llm-ext'), l('callsTool', 'ag-mkt', 'tb-rag'), l('callsTool', 'ag-mkt', 'tb-web'),
  l('owns', 'p-choi', 'ag-month'), l('uses', 'ag-month', 'llm-main'), l('callsTool', 'ag-month', 'tb-pgmcp'),
  l('callsTool', 'ag-report', 'tb-workflow'), l('callsAgent', 'ag-report', 'ag-month'),
  l('owns', 'p-choi', 'ag-rsi'), l('uses', 'ag-rsi', 'llm-main'), l('callsTool', 'ag-rsi', 'gt-fs'), l('callsTool', 'ag-rsi', 'gt-forge'),
  l('callsTool', 'ag-mkt', 'gt-memory'), l('triggers', 'sch-cleanup', 'ag-personal'),
  l('uses', 'ag-personal', 'llm-main'), l('callsTool', 'ag-personal', 'tb-web'), l('callsTool', 'ag-personal', 'tb-ssh'), l('callsTool', 'ag-personal', 'gt-fs'),
  l('callsTool', 'ag-personal', 'gt-forge'), l('callsTool', 'ag-personal', 'gt-memory'), l('callsTool', 'ag-personal', 'gt-self'), l('runsIn', 'ag-personal', 'sbx'), l('storesIn', 'ag-personal', 'ws-personal'),
  l('uses', 'ag-personal', 'ssh-personal'),
  l('callsTool', 'ag-personal', 'gt-pkg'), l('callsTool', 'ag-rsi', 'gt-pkg'), l('callsTool', 'ag-personal', 'gt-read'), l('callsTool', 'ag-personal-frozen', 'gt-read'),
  // 예약 작업은 등록자 신원으로 실행된다(agent_jobs.py:196-199)
  l('owns', 'p-han', 'sch-daily'), l('owns', 'p-han', 'sch-cleanup'),
  ...CODE_FACT_LINKS,

  l('gatedBy', 'ag-report', 'act-deploy'), l('gatedBy', 'ag-loan', 'act-deploy'), l('gatedBy', 'ag-rule', 'act-deploy'), l('gatedBy', 'ag-audit', 'act-deploy'),
  l('gatedBy', 'ag-report', 'act-redeploy'), l('gatedBy', 'ag-rule', 'act-redeploy'), l('gatedBy', 'ag-audit', 'act-redeploy'),
  l('gatedBy', 'ag-report', 'act-share'), l('gatedBy', 'ag-rule', 'act-share'), l('gatedBy', 'ag-audit', 'act-share'), l('gatedBy', 'ag-mkt', 'act-share'),
  l('gatedBy', 'db-dw', 'act-db-create'), l('gatedBy', 'db-loan', 'act-db-create'), l('gatedBy', 'db-audit', 'act-db-create'),
  l('gatedBy', 'db-dw', 'act-db-share'), l('gatedBy', 'db-loan', 'act-db-share'), l('gatedBy', 'db-audit', 'act-db-share'),
  l('gatedBy', 'kb-loan', 'act-kb-create'), l('gatedBy', 'kb-rule', 'act-kb-create'), l('gatedBy', 'kb-product', 'act-kb-create'),
  l('gatedBy', 'kb-loan', 'act-kb-upload'), l('gatedBy', 'kb-rule', 'act-kb-upload'), l('gatedBy', 'kb-product', 'act-kb-upload'),
  l('gatedBy', 'sch-daily', 'act-job-create'), l('gatedBy', 'sch-cleanup', 'act-job-create'),
  l('exceptionFor', 'tx-mkt', 'p-han'), l('exceptionOn', 'tx-mkt', 'ag-mkt'), l('opens', 'tx-mkt', 'tb-web'),
  l('exceptionFor', 'tx-personal', 'p-han'), l('exceptionOn', 'tx-personal', 'ag-personal'), l('opens', 'tx-personal', 'tb-ssh'),
  l('exceptionFor', 'tx-audit-old', 'p-jung'), l('exceptionOn', 'tx-audit-old', 'ag-audit'), l('opens', 'tx-audit-old', 'tb-ssh'),
  l('exceptionFor', 'tx-audit', 'p-jung'), l('exceptionOn', 'tx-audit', 'ag-audit'), l('opens', 'tx-audit', 'tb-ssh'),
  l('gatedBy', 'tx-mkt', 'act-toolex'), l('gatedBy', 'tx-personal', 'act-toolex'), l('gatedBy', 'tx-audit-old', 'act-toolex'), l('gatedBy', 'tx-audit', 'act-toolex'),
  l('gatedBy', 'st-ai', 'act-fs-upload'), l('gatedBy', 'gt-forge', 'act-tool'), l('gatedBy', 'api-audit', 'act-api'),

  l('routesTo', 'act-deploy', 'line-basic'), l('routesTo', 'act-kb-upload', 'line-basic'),
  l('usesForm', 'line-basic', 'form-basic'), l('usesForm', 'line-agent', 'form-agent'), l('usesForm', 'line-asset', 'form-basic'), l('usesForm', 'line-kb', 'form-doc'),
  l('evaluates', 'form-agent', 'eval-ai'),
  l('approver', 'line-basic', 'role-lead', 1), l('approver', 'line-basic', 'role-it', 2),
  l('approver', 'line-agent', 'role-lead', 1), l('approver', 'line-agent', 'role-it', 2), l('approver', 'line-agent', 'role-gov', 3),
  l('approver', 'line-asset', 'role-it', 1), l('approver', 'line-asset', 'role-sec', 2),
  l('approver', 'line-kb', 'role-lead', 1), l('approver', 'line-kb', 'role-gov', 2),

  ...['ag-report', 'ag-loan', 'ag-rule', 'ag-audit', 'ag-terminal', 'ag-mkt', 'ag-month', 'ag-rsi', 'ag-personal'].map((a) => l('appliesTo', 'cp-pii', a)),
  l('appliesTo', 'cp-forbid', 'ag-mkt'), l('appliesTo', 'cp-forbid', 'ag-rule'),
  l('configures', 'set-share', 'act-share'), l('configures', 'set-exempt', 'act-deploy'), l('configures', 'set-smtp', 'tb-msg'),
  ...['tb-rag', 'tb-rag-index', 'tb-web', 'tb-file', 'tb-db', 'tb-msg', 'tb-git', 'tb-work', 'tb-api', 'tb-mcp', 'tb-image', 'tb-workflow', 'tb-ssh', 'tb-pgmcp'].map((b) => l('configures', 'set-toolperm', b)),
  l('configures', 'set-apfail', 'act-deploy'),
  ...['ag-report', 'ag-rule', 'ag-audit'].map((a) => l('configures', 'set-deployfb', a)),
  ...['ag-report', 'ag-rule', 'ag-audit', 'ag-report-pub', 'ag-personal-frozen'].map((a) => l('configures', 'set-frozenfail', a)),
  l('configures', 'set-subagent', 'ag-report'), l('configures', 'set-rsi', 'ag-rsi'),
  l('configures', 'set-quotafail', 'ag-report'), l('configures', 'set-quotafail', 'ag-rsi'), l('configures', 'set-rsirec', 'ag-rsi'),
  ...['ag-report', 'ag-rule', 'ag-audit', 'ag-mkt'].map((a) => l('configures', 'set-sharerun', a)), l('configures', 'set-subypass', 'api-audit'),
  ...['ag-mkt', 'ag-personal', 'ag-report'].map((a) => l('configures', 'set-memscope', a)), l('configures', 'set-guard', 'cp-guard'), l('configures', 'set-tpdefault', 'set-toolperm'), l('configures', 'set-maker', 'role-maker'),
  l('assessedWith', 'ra-report', 'eval-ai'), l('assessedWith', 'ra-audit', 'eval-ai'),

  l('recordedAs', 'ag-report', 'req-report'), l('recordedAs', 'ag-loan', 'req-loan'), l('recordedAs', 'ag-rule', 'req-rule'),
  l('recordedAs', 'ag-audit', 'req-audit'), l('recordedAs', 'db-audit', 'req-dbaudit'), l('recordedAs', 'kb-loan', 'req-kb'),
  l('routesTo', 'req-report', 'line-agent'), l('routesTo', 'req-loan', 'line-basic'), l('routesTo', 'req-rule', 'line-basic'),
  l('routesTo', 'req-audit', 'line-agent'), l('routesTo', 'req-dbaudit', 'line-asset'), l('routesTo', 'req-kb', 'line-basic'),
  l('assessedAs', 'ag-report', 'ra-report'), l('assessedAs', 'ag-audit', 'ra-audit'),
  l('inspectedBy', 'ag-report', 'insp-report'), l('inspectedBy', 'ag-audit', 'insp-audit'),
  l('logs', 'cp-pii', 'pe-pii'),

  // Geny 별 자원: 샌드박스 · 보관본 · 기억, 용량 변경 결재, 기본 한도 설정, 실행 구획, 한도 변경 기록
  l('hasResource', 'ag-report', 'sbx-report'), l('hasResource', 'ag-report', 'snap-report'), l('hasResource', 'ag-report', 'mem-report'),
  l('hasResource', 'ag-personal', 'sbx-personal'), l('hasResource', 'ag-personal', 'mem-personal'), l('hasResource', 'ag-personal-frozen', 'mem-personal-frozen'),
  ...['sbx-report', 'sbx-personal', 'ws-report', 'ws-personal'].map((r) => l('gatedBy', r, 'act-resources')),
  l('configures', 'set-sbxdefault', 'sbx-report'), l('configures', 'set-wsdefault', 'ws-report'),
  l('execIn', 'p-han', 'sbx-report'), l('execIn', 'p-han', 'sbx-personal'), l('execIn', 'p-new', 'sbx-report'),
  l('logs', 'ws-personal', 'rc-1'), l('logs', 'sbx-personal', 'rc-2'),
  // 토큰 한도 정책: 뎁스 · 한도 대상 · 대상 모델 · 사용량 · 변경 결재
  l('atDepth', 'tq-user-han', 'td-5'), l('atDepth', 'tq-role-staff', 'td-4'), l('atDepth', 'tq-pool-maker', 'td-3'), l('atDepth', 'tq-nonsu', 'td-2'),
  l('atDepth', 'tq-model-ext', 'td-1'), l('atDepth', 'tq-rec-m-ext2', 'td-1'),
  l('limits', 'tq-user-han', 'p-han'), l('limits', 'tq-role-staff', 'role-staff'), l('limits', 'tq-pool-maker', 'role-maker'),
  l('forModel', 'tq-model-ext', 'llm-ext'), l('forModel', 'tq-rec-m-ext2', 'llm-ext2'),
  ...USAGES.flatMap(([id, policy, person]) => [l('logs', policy, id), l('usageOf', id, person)]),
  ...['tq-user-han', 'tq-role-staff', 'tq-pool-maker', 'tq-nonsu', 'tq-model-ext'].map((x) => l('gatedBy', x, 'act-quota-policy')),
  // 쓰이는 외부 모델의 등록 · 변경, 역할별 허용 모델
  l('gatedBy', 'llm-ext', 'act-model-change'), l('gatedBy', 'llm-ext2', 'act-model-change'), l('allowsModel', 'role-maker', 'llm-ext2'),
];

// 근거 글이 따로 없는 사실에 근거 줄을 붙인다(geny-evidence.ts)
objects.forEach((x) => { if (!x.props.evidence && FACT_EVIDENCE[x.id]) x.props.evidence = FACT_EVIDENCE[x.id]; });

// 자원 종류 ↔ 제품 결재 행위, 설정 ↔ 대상은 양끝이 이 데이터에 있는 것만 잇는다
const ids = new Set(objects.map((x) => x.id));
const links: Link[] = [
  ...baseLinks,
  ...gateLinks(objects),
  ...SETTING_TARGETS.filter(([s, t]) => ids.has(s) && ids.has(t)).map(([s, t]) => l('configures', s, t)),
];

meanSettings(objects);

export const GENY: CaseData = {
  id: 'geny',
  name: 'Geny 회귀 시험 데이터',
  short: 'Geny 시험',
  basis: 'develop 코드 기준',
  desc: 'Agent Geny 와 결재 엔진(결재 목록 · 결재선 · 양식 · 평가지), 도구 권한, 샌드박스와 Geny 별 자원, 토큰 한도 정책, 통제 정책, 외부 노출 경로를 develop 코드 기준으로 옮긴 시험 데이터입니다. 조직 · 사용자 · 에이전트 이름과 수치는 가상 값입니다.',
  objects,
  links,
  baseline: buildBaseline(objects, links, {
    mailDomain: 'bank.example',
    grants: {
      'role-staff': ['tb-rag', 'tb-file', 'tb-web'],
      'role-maker': ['tb-rag', 'tb-file', 'tb-web', 'tb-db', 'tb-api', 'tb-msg', 'tb-mcp'],
      'role-gov': ['tb-rag', 'tb-file'],
      'role-it': ['tb-rag', 'tb-file', 'tb-web', 'tb-db', 'tb-api', 'tb-mcp', 'tb-workflow', 'tb-git'],
    },
  }),
  menus: [
    { menu: '사용자 / 접근제어 > 사용자 관리 · 역할/권한 관리', types: ['Person', 'Role', 'Department'] },
    { menu: '사용자 / 접근제어 > 도구 권한', types: ['ToolBundle', 'Role', 'ToolException', 'ToolDecision', 'DbConnection'] },
    { menu: '결재 설정 > 결재 목록 설정', types: ['ApprovalAction'] },
    { menu: '결재 설정 > 결재선 관리', types: ['ApprovalLine'] },
    { menu: '결재 설정 > 결재 양식 관리', types: ['ApprovalForm', 'EvaluationForm'] },
    { menu: '결재 설정 > 결재 로그', types: ['ApprovalRequest'] },
    { menu: 'Agent 운영 > Agent 관리', types: ['Agent', 'AgentApp', 'AgentTool', 'Schedule', 'Exposure', 'ReleaseRecord', 'AgentMemory'] },
    { menu: 'Agent 운영 > Agent 자원 관리', types: ['Sandbox', 'AgentSandbox', 'Workspace', 'Snapshot', 'ResourceKind', 'ResourceChange'] },
    { menu: 'Agent 운영 > 사용자 토큰 대시보드', types: ['TokenQuotaPolicy', 'TokenDepth', 'QuotaUsage'] },
    { menu: 'AI 거버넌스 > 점검 이력 관리', types: ['Inspection'] },
    { menu: 'AI 거버넌스 > AI 서비스 변경 이력', types: ['RiskAssessment', 'Agent'] },
    { menu: 'AI 거버넌스 > 통제 정책 관리', types: ['ControlPolicy', 'PolicyEvent'] },
    { menu: '환경 설정 > 가드레일', types: ['ControlPolicy'] },
    { menu: '환경 설정 > 전체 설정', types: ['Setting'] },
    { menu: '환경 설정 > LLM', types: ['LlmModel', 'AuthKey'] },
    { menu: '데이터 관리 > DB 연결 · 데이터 감사 로그', types: ['DbConnection'] },
    { menu: 'MCP 관리 > MCP 서버 · 카탈로그', types: ['McpServer'] },
    { menu: '지식 운영 > 지식 컬렉션 · 파일 저장소', types: ['Collection', 'FileStore'] },
  ],
  steps: {
    'req-report': [
      { step: '기안', who: '한지원', state: 'done', at: '09-21' },
      { step: '1차 부서장', who: '강태오', state: 'done', at: '09-22' },
      { step: '2차 IT 관리자', who: '최민재', state: 'done', at: '09-24' },
      { step: '3차 거버넌스 담당 · 위험도 평가', who: '박서연', state: 'done', at: '09-26' },
    ],
    'req-loan': [
      { step: '기안', who: '이도윤', state: 'done', at: '11-19' },
      { step: '1차 부서장', who: '문가람', state: 'done', at: '11-20' },
      { step: '2차 IT 관리자', who: '최민재', state: 'now' },
    ],
    'req-rule': [
      { step: '기안', who: '박서연', state: 'done', at: '08-27' },
      { step: '1차 부서장', who: '준법감시부장', state: 'done', at: '08-28' },
      { step: '2차 IT 관리자', who: '최민재', state: 'done', at: '08-29' },
    ],
    'req-audit': [
      { step: '기안', who: '정하은', state: 'done', at: '10-14' },
      { step: '1차 부서장', who: '감사부장', state: 'done', at: '10-15' },
      { step: '2차 IT 관리자', who: '최민재', state: 'done', at: '10-16' },
      { step: '3차 거버넌스 담당 · 위험도 평가', who: '박서연', state: 'done', at: '10-17' },
    ],
    'req-dbaudit': [
      { step: '기안', who: '정하은', state: 'done', at: '10-08' },
      { step: '1차 IT 관리자', who: '최민재', state: 'done', at: '10-09' },
      { step: '2차 정보보호 담당', who: '윤소희', state: 'done', at: '10-10' },
    ],
    'req-kb': [
      { step: '기안', who: '이도윤', state: 'done', at: '10-13' },
      { step: '1차 부서장', who: '문가람', state: 'now' },
      { step: '2차 IT 관리자', who: '최민재', state: 'wait' },
    ],
  },
};
