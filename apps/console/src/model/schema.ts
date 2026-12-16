// 운영 인텔리전스 그래프 스키마.
// 오브젝트 타입(속성 포함) · 링크 타입(정의역 · 치역 · 다중도) · 액션 타입(결재가 걸리는 행위) 을 한곳에 규정한다.
// 실데이터와 시험 데이터(Geny · 캔버스)는 이 스키마의 인스턴스일 뿐이고, 규칙은 스키마의 속성과 링크만 보고 판정한다.

export type Group = 'subject' | 'agent' | 'means' | 'asset' | 'control' | 'evidence' | 'infra';

/** 그룹. former 는 예전 이름으로, 대화에서 예전 이름으로 말해도 같은 그룹으로 읽는다(화면에는 label 만 쓴다) */
export const GROUPS: { id: Group; label: string; col: number; desc: string; former?: string[] }[] = [
  { id: 'subject', label: '사용자 · 조직', col: 0, desc: '부서 · 역할 · 사용자', former: ['주체'] },
  { id: 'agent', label: '에이전트', col: 1, desc: '에이전트 · 앱 · 배포 단계 · 위험 등급' },
  { id: 'means', label: '도구 · 자원', col: 2, desc: '도구 묶음 · 샌드박스 · 작업 공간 · 보관본 · 기억 · 예약 · 외부 노출 경로 · 자원 종류', former: ['실행 수단'] },
  { id: 'asset', label: '데이터 · 모델', col: 2, desc: 'DB · 컬렉션 · API · MCP · SSH · 모델 · 데이터 분류', former: ['자산'] },
  { id: 'control', label: '통제', col: 3, desc: '결재 · 정책 · 설정 · 토큰 한도 · 인증 키' },
  { id: 'evidence', label: '로그', col: 4, desc: '결재 문서 · 평가 · 점검 · 이벤트 · 사본 기록 · 토큰 사용량 · 한도 변경 · 활동 기록', former: ['기록'] },
  { id: 'infra', label: '인프라', col: 5, desc: '서버 · GPU · 워크로드 · 모델 서빙 · 네트워크 · 저장소 · 배포 앱' },
];

export type PropType = 'string' | 'int' | 'bool' | 'enum' | 'date' | 'list';

export interface PropDef {
  key: string;
  label: string;
  type: PropType;
  options?: Record<string, string>;
  required?: boolean;
  source?: string;
  desc?: string;
  /** 측정값 · 식별값: 직접 수정 입력 칸을 내지 않는다. */
  readonly?: boolean;
  /** 관측값: 시간이 지나며 저절로 바뀌는 측정(사용량 · 재시작 수 · 사용률 · 건수 · 응답 여부). 통제 상태가 아니라
   *  변경 이력에 세지 않고, 이 값만 바뀐 판은 올리기 주기마다 한 번 싣는다(build-live) */
  observed?: boolean;
}

export interface ObjectType {
  id: string;
  label: string;
  apiName: string;
  group: Group;
  badge: string;
  color: string;
  source: string;
  desc: string;
  props: PropDef[];
  /** 기록형 항목: 짝이 되는 id(에이전트 · 사용자 · 워크로드)가 원본에 있을 때만 링크가 생긴다. 링크 없이 혼자 있어도 정상이다(로그 · 알림 · 화면 목록 줄) */
  standalone?: boolean;
  /** 쌓이는 기록(활동 기록): 새 줄이 늘면 데이터는 바뀐 것이지만 「바뀐 것」 이력(통제 상태의 변화)에는 세지 않는다 */
  history?: boolean;
}

const STAGE = { idle: '개발 중', pending: '결재 진행 중', deployed: '배포됨', rejected: '반려', revoked: '배포 해제', unknown: '미확인' };
const GRADE = { none: '평가 전', low: '저위험', medium: '중위험', high: '고위험', critical: '초고위험', unknown: '미확인' };
// 자원 · 인증 키가 놓이는 단위(자원 종류와 인증 토큰 · 키가 함께 쓴다)
const UNIT = { install: '설치 전체', user: '사용자', agent: '에이전트', agent_user: '에이전트 × 사용자', conversation: '대화', app: '앱', call: '호출 · 턴' };
// 토큰 한도 정책의 대상 유형(token_quota_policies.target_type)
const TARGET = { all_users: '모든 사용자', non_superusers: '모든 비 관리자', role_total: '역할(전체)', role: '역할(개별)', user: '사용자' };

/** 꺼짐을 뜻하는 설정 값(빈 값 · false · off · Disable …). 켜고 끄는 값 대신 방식을 고르는 설정(Disable · AES-256 · 다른 방식)도 이것으로 가른다 */
export const isOffValue = (v: unknown) => /^(|0|false|no|off|none|disable|disabled)$/i.test(String(v ?? '').trim());
/** 켜는 값: 설치가 알려 준 선택지 가운데 꺼짐이 아닌 첫 값, 선택지가 없으면 true */
export const onValueOf = (options: unknown) => (Array.isArray(options) ? options.map(String).find((x) => !isOffValue(x)) : undefined) ?? 'true';

export const OBJECT_TYPES: ObjectType[] = [
  {
    id: 'Department', label: '부서', apiName: 'department', group: 'subject', badge: '부서', color: '#542aa6',
    source: 'users.department · department_code', desc: '사용자가 속한 조직 단위',
    props: [
      { key: 'code', label: '부서 코드', type: 'string', source: 'users.department_code' },
      { key: 'headcount', label: '인원', type: 'int' },
    ],
  },
  {
    id: 'Role', label: '역할', apiName: 'role', group: 'subject', badge: '역할', color: '#783ced',
    source: 'roles · role_permissions', desc: '권한 · 도구 묶음 · 결재 단계가 지정되는 단위',
    props: [
      { key: 'key', label: '역할 이름', type: 'string', required: true, source: 'roles.name' },
      { key: 'permissions', label: '주요 권한', type: 'list', source: 'role_permissions' },
      { key: 'guest', label: '게스트 역할', type: 'bool', readonly: true, source: 'roles.name = guest', desc: '게스트 가입 계정에 시스템이 부여하는 역할이고 AI Chat 토큰 한도의 기본 적용 대상입니다' },
      { key: 'toolMode', label: '도구 권한 적용 방식', type: 'enum', options: { unset: '설정 안 함(기본 닫힘)', observe: '기록만', enforce: '막기' }, source: 'tool_permission_policies.mode', desc: '역할이 여럿인 경우 허용 묶음은 합치고, 하나라도 막기인 경우 막기를 따릅니다' },
    ],
  },
  {
    id: 'Person', label: '사용자', apiName: 'person', group: 'subject', badge: '사용자', color: '#9061f0',
    source: 'users · user_roles', desc: '에이전트를 만들고 쓰고 결재하는 사용자',
    props: [
      { key: 'department', label: '부서', type: 'string', source: 'users.department' },
      { key: 'isSuperuser', label: '슈퍼유저', type: 'bool', source: 'users.is_superuser' },
      { key: 'draftGeny', label: '작업 중 Geny', type: 'int', observed: true, readonly: true, desc: '배포 · 공유 · 판정 기록이 없어 소유자만 쓰는 Geny 수' },
      { key: 'draftCanvas', label: '작업 중 캔버스 에이전트', type: 'int', observed: true, readonly: true, desc: '배포 · 공유 · 판정 기록이 없어 소유자만 쓰는 캔버스 에이전트 수' },
      { key: 'draftUnknown', label: '작업 중 에이전트(종류 확인 안 됨)', type: 'int', observed: true, readonly: true, desc: '배포 · 공유 · 판정 기록이 없어 소유자만 쓰는 에이전트 가운데 관리 목록에 Geny 노드 여부가 없어 종류를 확인하지 못한 수' },
      { key: 'status', label: '상태', type: 'enum', options: { active: '사용 중', pending: '가입 승인 대기', inactive: '비활성' } },
      { key: 'runs90d', label: '90일 실행', type: 'int', observed: true, readonly: true, source: 'execution_io', desc: '이 사용자가 실행한 횟수(작업 중 에이전트 포함)' },
      { key: 'tokens90d', label: '90일 토큰', type: 'int', observed: true, readonly: true, source: 'execution_io' },
      { key: 'agentsRun90d', label: '90일 실행 에이전트', type: 'int', observed: true, readonly: true, source: 'execution_io', desc: '이 사용자가 실행한 에이전트 수' },
      { key: 'lastRun', label: '마지막 실행', type: 'date', observed: true, readonly: true, source: 'execution_io' },
    ],
  },
  {
    id: 'Agent', label: '에이전트', apiName: 'agent', group: 'agent', badge: 'AG', color: '#305eeb',
    source: 'workflow_meta · deploy_meta', desc: 'Geny 노드 또는 캔버스로 만든 에이전트',
    props: [
      { key: 'engine', label: '엔진', type: 'enum', options: { geny: 'Agent Geny', geny_rsi: 'Agent Geny RSI', canvas: '캔버스 에이전트' }, required: true, source: 'workflow 노드(agents/geny · agents/geny-rsi, 없으면 캔버스) · 관리 목록 has_agent_geny' },
      { key: 'kind', label: '에이전트 종류', type: 'string', readonly: true, source: '정의의 에이전트 노드(agents/…) · 노드 목록(nodeNameKo)', desc: '이 설치의 노드 목록에 있는 에이전트 노드 이름입니다. 노드 목록을 조회하지 못한 경우 정의에 저장된 노드 이름입니다' },
      { key: 'kindNodes', label: '에이전트 노드', type: 'list', readonly: true, source: '정의의 노드 id(agents/…)' },
      { key: 'kindStatus', label: '에이전트 노드 상태', type: 'enum', readonly: true, options: { recommended: '권장', beta: '베타', legacy: '지원 종료', disabled: '비활성', missing: '노드 목록에 없음' }, source: '노드 목록(catalogStatus · disable)', desc: '에이전트 노드를 여럿 쓰는 경우 가장 낮은 상태입니다. 값이 없는 경우 확인하지 못함' },
      { key: 'stage', label: '배포 단계', type: 'enum', options: STAGE, required: true, source: 'deploy_meta.deployment_stage' },
      { key: 'riskGrade', label: '위험 등급', type: 'enum', options: GRADE, source: 'governance_risk_assessments' },
      { key: 'runs90d', label: '90일 실행', type: 'int', observed: true, readonly: true, source: 'execution_io' },
      { key: 'tokens90d', label: '90일 토큰', type: 'int', observed: true, readonly: true, source: 'execution_io' },
      { key: 'runners90d', label: '90일 실행 사용자', type: 'int', observed: true, readonly: true, source: 'execution_io', desc: '이 에이전트를 실행한 사용자 수' },
      { key: 'avgRunSec', label: '평균 실행 시간(초)', type: 'int', observed: true, readonly: true, source: 'node_performance', desc: '실행 상위 에이전트만 집계됩니다' },
      { key: 'failures90d', label: '90일 실패', type: 'int', observed: true, readonly: true, source: 'agent_traces', desc: '오류 또는 일부 실패로 끝난 실행 수(실패 상위 에이전트만 집계됩니다)' },
      { key: 'shared', label: '공유', type: 'bool', source: 'workflow_meta.is_shared' },
      { key: 'sharePermission', label: '공유 권한', type: 'enum', readonly: true, options: { read: '읽기', read_write: '읽기 · 쓰기' }, source: 'workflow_meta.share_permissions', desc: '읽기 · 쓰기 공유를 받은 사용자는 워크플로 내용을 수정할 수 있습니다' },
      { key: 'usageScope', label: '용도 구분', type: 'enum', options: { none: '미지정', department: '부서용', personal: '개인형' }, desc: '제품에 구분 항목이 없어 로컬에서만 지정합니다' },
      { key: 'apps', label: '앱 수', type: 'int', readonly: true, source: '자원 관리 API(apps)', desc: '이 에이전트가 만든 앱 수' },
      { key: 'outputLength', label: '답변 길이', type: 'string', readonly: true, source: 'Geny 노드 max_tokens · output_length_mode', desc: '노드 값이고 관리자가 상한을 잠그는 수단이 없습니다' },
      { key: 'workPlace', label: '일하는 곳', type: 'enum', readonly: true, options: { sandbox: '기존 샌드박스', vm: '에이전트 컴퓨터' }, source: '에이전트 컴퓨터 관리 API(use)', desc: '값이 없는 경우 확인하지 못함. 에이전트 컴퓨터 에이전트도 배포 대화와 컴퓨터에 닿지 않을 때의 넘기기는 기존 샌드박스에서 실행됩니다' },
      { key: 'egressMode', label: '나가는 통신 정책', type: 'enum', readonly: true, options: { block: '차단', allowlist: '부분 허용', open: '전체 허용', legacy: '예전 설정(전역)' }, source: '에이전트 컴퓨터 관리 API(network.mode)', desc: '에이전트 컴퓨터에서 일하는 에이전트만. 사설 대역은 명시한 대상만 열립니다' },
      { key: 'egressPublic', label: '모든 공인 주소로 나감', type: 'bool', readonly: true, source: '에이전트 컴퓨터 관리 API(network.mode · 기본 통신 설정 legacy_open)', desc: '전체 허용이거나, 정책 · 관리자 기본값이 없어 예전 전역 설정이 모든 공인 주소를 여는 경우 예. 값이 없는 경우 확인하지 못함' },
      { key: 'variant', label: '사본 종류', type: 'enum', options: { original: '원본', frozen: '고정본', publication: '배포본' }, source: 'metadata.frozen · published_for', desc: '값이 없는 경우 원본' },
      { key: 'plainSecrets', label: '평문 비밀값', type: 'list', desc: '워크플로 노드 칸에 평문으로 들어 있는 비밀값의 칸 이름(값은 읽지 않음)', source: 'workflow 노드 parameters' },
      { key: 'modelEndpoint', label: '모델 주소', type: 'enum', readonly: true, options: { catalog: '카탈로그 주소', override: '직접 지정' }, source: 'Geny 노드 base_url', desc: '노드에 주소를 직접 넣은 경우 카탈로그의 서빙 주소를 거치지 않습니다' },
      { key: 'maxIterations', label: '최대 도구 반복', type: 'int', readonly: true, source: '에이전트 노드 max_iterations' },
      { key: 'contextWindow', label: '컨텍스트 창(토큰)', type: 'int', readonly: true, source: '에이전트 노드 context_window', desc: '0 은 자동 감지' },
      { key: 'compaction', label: '컨텍스트 자동 압축', type: 'bool', readonly: true, source: 'Geny 노드 enable_compaction' },
      { key: 'promptScope', label: '조회 · 답변 범위 제한', type: 'enum', readonly: true, options: { limited: '제한함', open: '제한 없음', unclear: '판정 불가' }, source: '에이전트 노드 시스템 프롬프트 칸(system_prompt, 옛 캔버스 Agent 는 default_prompt)(판정 모델)', desc: '판정 모델이 시스템 프롬프트를 읽고 조회 · 답변 대상을 정한 업무 · 데이터 범위로 한정하는 지시가 있는지 판정합니다. 배포된 에이전트만 판정합니다' },
      { key: 'promptScopeWhy', label: '범위 판정 근거', type: 'string', observed: true, readonly: true, source: '판정 모델', desc: '판정 모델이 쓴 근거 한 문장. 판정하지 못한 경우 그 까닭' },
      { key: 'promptScopeBy', label: '범위 판정 모델', type: 'string', observed: true, readonly: true, source: '판정 모델' },
      { key: 'promptScopeAt', label: '범위 판정일', type: 'date', observed: true, readonly: true, source: '판정 모델' },
      { key: 'guarder', label: '안전 필터 적용', type: 'bool', source: '캔버스 에이전트 노드 use_guarder · 에이전트별 관리(agent-policies/agents guarder_enabled)', desc: '입력이 가드레일 판정을 거치는가입니다. 노드마다 정하는 판은 노드 값(기본값 꺼짐), 관리자가 에이전트별로 정하는 판은 그 값(기본값 적용)입니다(설정 set-canvasguard 의 에이전트별 값). 값이 없는 경우 확인하지 못함' },
    ],
  },
  {
    id: 'AgentApp', label: '에이전트 앱', apiName: 'agentApp', group: 'agent', badge: 'APP', color: '#2563eb',
    source: 'apps/<slug>/app.json · .share.json · .deploy/<slug>/deploy.json', desc: '에이전트가 만든 앱(화면 · 서버 코드)',
    props: [
      { key: 'kind', label: '종류', type: 'enum', options: { service: '서버 앱', project: '사이트', component: '화면 컴포넌트' }, source: 'app.json(manifest kind)' },
      { key: 'audience', label: '공유 범위', type: 'enum', options: { none: '공유 안 함', users: 'XGEN 사용자', public: '누구나' }, source: '.share.json' },
      { key: 'apiStage', label: 'API 단계', type: 'enum', options: { none: 'API 없음', pending: '결재 진행 중', open: '열림', stopped: '중지' }, source: 'deploy.json' },
    ],
  },
  {
    id: 'ToolBundle', label: '도구 묶음', apiName: 'toolBundle', group: 'means', badge: '묶음', color: '#0e7490',
    source: 'tool_permission kinds', desc: '역할별로 허용하는 도구의 묶음',
    props: [
      { key: 'key', label: '묶음 키', type: 'string', required: true, desc: '설치가 정한 묶음 아이디(이름은 설치가 준 이름)' },
      { key: 'locked', label: '잠김', type: 'bool', desc: '역할 설정이나 예외로 열 수 없는 묶음(코드 고정 또는 회사 상한 밖)' },
      { key: 'hitl', label: '실행 전 사용자 확인', type: 'bool', source: 'runtime mandatory_approval' },
      { key: 'effects', label: '성격', type: 'list', options: { read: '읽기', write: '쓰기 · 삭제', execute: '실행', outbound: '외부 전송', database: '회사 DB 접근', http: 'HTTP 호출', remote: '원격 서버 실행' }, source: 'kinds.py' },
      { key: 'effectsUnknown', label: '성격 모름', type: 'bool', readonly: true, desc: '제품 사실 표에 없는 묶음이거나 제품 판을 확인하지 못해 성격을 모릅니다' },
      { key: 'codeLocked', label: '코드에서 잠금', type: 'bool', readonly: true, desc: '제품 코드가 잠근 묶음(제품 사실)' },
      { key: 'rwSplit', label: '읽기 · 쓰기 분리', type: 'bool' },
    ],
  },
  {
    id: 'AgentTool', label: '에이전트 도구', apiName: 'agentTool', group: 'means', badge: '도구', color: '#0891b2',
    source: 'geny_bridge builtin_tools · 노드 카탈로그', desc: '파일 · 셸 · 도구 만들기 · 기억 · 앱 · 사용자 PC 같은 실행 도구',
    props: [
      { key: 'family', label: '도구', type: 'string' },
      { key: 'location', label: '실행 위치', type: 'enum', options: { server: '서버', sandbox: '샌드박스', user_pc: '사용자 PC' } },
      { key: 'mutates', label: '변경 대상', type: 'enum', options: { none: '변경 없음', sandbox: '샌드박스 변경', owner_state: '주인의 영구 상태 변경' } },
      { key: 'releaseTurn', label: '제한 턴', type: 'enum', options: { removed: '제외', kept: '유지' }, source: 'server_host.py RESTRICTED_TURN_EXCLUDED_TOOLS', desc: '고정본 · 배포 대화에서 제외되는가' },
      { key: 'judged', label: '도구 권한 판정 대상', type: 'bool' },
      { key: 'gate', label: '켜는 스위치', type: 'string', readonly: true, desc: '이 도구를 거는 설치 값(도구 패밀리 설정 · 배포 값, | 는 하나라도 켜져 있으면). 비면 끄는 스위치가 없다(제품 사실)' },
    ],
  },
  {
    id: 'Sandbox', label: '샌드박스 러너', apiName: 'sandboxRunner', group: 'means', badge: '러너', color: '#115e59',
    source: 'xgen-workflow-sandbox', desc: '사용자별 워커 파드를 만들고 명령을 격리 실행하는 러너 서비스',
    props: [
      { key: 'mode', label: '운영 방식', type: 'enum', options: { none: '없음', legacy: '공용 파드', control: '사용자별 워커 파드', unknown: '확인 안 됨' }, source: 'SANDBOX_ROLE' },
      { key: 'confine', label: '셸 격리', type: 'enum', options: { off: '꺼짐', auto: '가능한 경우', require: '필수', unknown: '확인 안 됨' }, source: 'SANDBOX_SHELL_CONFINE' },
      { key: 'egressControl', label: '나가는 통신 통제', type: 'enum', readonly: true, options: { none: '막는 장치 없음' }, source: '제품 코드(editor/geny_bridge/vm_network.py)', desc: '기존 샌드박스(파드)에는 나가는 통신을 막는 장치가 없습니다' },
      { key: 'egressDeny', label: '바깥 연결 차단', type: 'list', options: { corp_db: '회사 DB 대역', platform_internal: '플랫폼 내부 서비스', internet: '바깥 인터넷', pkg_public: '공용 패키지 저장소' }, source: 'NetworkPolicy(파드 샌드박스에는 차단 설정이 없음)' },
      { key: 'releaseScope', label: '사본 샌드박스 단위', type: 'enum', options: { conversation: '대화마다 새로', agent: '에이전트 단위' }, source: 'sandbox_mount owner 축' },
    ],
  },
  {
    id: 'AgentSandbox', label: '샌드박스', apiName: 'agentSandbox', group: 'means', badge: 'SBX', color: '#0f766e',
    source: 'agent_resource_limits · 샌드박스 파드 재고', desc: '에이전트의 실행 공간(작업 트리 · 홈 · 세션)과 그 디스크 한도',
    props: [
      { key: 'quotaMB', label: '한도(MB)', type: 'int', source: 'agent_resource_limits.sandbox_quota_bytes', desc: '0 은 제한 없음' },
      { key: 'custom', label: '개별 한도', type: 'bool', desc: '플랫폼 기본값이 아닌 이 에이전트만의 한도인가' },
      { key: 'usedMB', label: '사용량(MB)', type: 'int', observed: true, readonly: true, desc: '파드마다 있는 트리 가운데 가장 큰 것' },
      { key: 'pods', label: '트리가 있는 파드', type: 'int', observed: true, readonly: true },
    ],
  },
  {
    id: 'Workspace', label: '작업 공간', apiName: 'workspace', group: 'means', badge: 'WS', color: '#0d9488',
    source: 'geny_workspace_entries · agent_resource_limits', desc: '에이전트별 작업 파일 저장 공간과 그 한도',
    props: [
      { key: 'quotaMB', label: '한도(MB)', type: 'int', source: 'agent_resource_limits.workspace_quota_bytes', desc: '0 은 제한 없음' },
      { key: 'custom', label: '개별 한도', type: 'bool', desc: '플랫폼 기본값이 아닌 이 에이전트만의 한도인가' },
      { key: 'usedMB', label: '사용량(MB)', type: 'int', observed: true, readonly: true },
      { key: 'files', label: '파일 수', type: 'int', observed: true, readonly: true },
      { key: 'heldFiles', label: '보류 파일', type: 'int', readonly: true, desc: '한도에 닿아 저장하지 않고 보류한 파일 수' },
    ],
  },
  {
    id: 'Snapshot', label: '보관본', apiName: 'snapshot', group: 'means', badge: '보관', color: '#0e7c86',
    source: 'geny-resources/sandboxes/snapshots', desc: '샌드박스 상태를 저장소에 보관한 사본',
    props: [
      { key: 'sizeMB', label: '크기(MB)', type: 'int', observed: true, readonly: true },
      { key: 'partitions', label: '실행 사용자 구획', type: 'int', readonly: true },
      { key: 'store', label: '저장소', type: 'enum', readonly: true, options: { minio: '공유 저장소', local: '파드 로컬' } },
    ],
  },
  {
    id: 'AgentMemory', label: '기억', apiName: 'agentMemory', group: 'means', badge: '기억', color: '#2a9d8f',
    source: 'geny_memory_notes · vectors · documents', desc: '에이전트 단위로 쌓이는 노트 · 벡터 · 문서 기억',
    props: [{ key: 'readOnly', label: '읽기 전용', type: 'bool', readonly: true, desc: '고정본의 기억은 읽기 전용입니다' }],
  },
  {
    id: 'Schedule', label: '예약 작업', apiName: 'schedule', group: 'means', badge: '일정', color: '#14b8a6',
    source: 'geny_agent_tasks · schedule_sessions', desc: '정해진 시각에 에이전트를 실행하는 작업',
    props: [
      { key: 'cron', label: '주기', type: 'string' },
      { key: 'runsVersion', label: '실행 버전', type: 'enum', options: { original: '에이전트 원본', publication: '승인된 발행본' } },
      { key: 'runsAs', label: '실행 신원', type: 'enum', options: { owner: '워크플로 주인', creator: '작업을 만든 실행자', unknown: '확인 안 됨', none: '신원 없음' }, desc: '도구 권한 판정은 신원 없는 호출을 막습니다' },
      { key: 'kind', label: '작업 종류', type: 'enum', options: { agent: '에이전트 실행', tool: '도구 실행', script: '스크립트 실행' }, source: 'geny_agent_tasks.kind' },
      { key: 'checked', label: '통제 적용', type: 'bool', desc: '통제 정책 · 도구 권한 · 사용량 판정을 거치는가' },
    ],
  },
  {
    id: 'Exposure', label: '외부 노출 경로', apiName: 'exposure', group: 'means', badge: '노출', color: '#0369a1',
    source: '코드 사실(deploy_auth.py · execution.py · agent_apps.py)', desc: '바깥에서 에이전트 · 앱을 호출하는 경로와 그 인증 · 버전 고정 · 요청 한도 · 키 보관 · 호출 기록 · 토큰 할당량 주체',
    props: [
      { key: 'path', label: '경로', type: 'enum', required: true, options: { agent_api: '에이전트 배포 API', agent_public: '공개 배포', openai_compat: 'OpenAI 호환 API', webhook: '웹훅', app_share: '앱 공유 링크', app_api: '앱 API' }, desc: 'OpenAI 호환 · 웹훅은 에이전트 배포 API 와 같은 배포 키와 같은 실행 경로를 쓰는 어댑터' },
      { key: 'auth', label: '인증', type: 'list', options: { none: '인증 없음', share_token: '공유 토큰', login: '로그인', deploy_key: '배포 키', app_key: '앱 키' } },
      { key: 'versionPinned', label: '버전 고정', type: 'bool', desc: '승인된 버전으로만 응답하는가' },
      { key: 'rateLimited', label: '요청 한도', type: 'bool' },
      { key: 'keyStorage', label: '키 보관', type: 'enum', options: { none: '해당 없음', hashed: '해시 보관', plain: '원문 보관' } },
      { key: 'keyPerCaller', label: '호출자별 키', type: 'bool' },
      { key: 'metered', label: '호출 기록', type: 'bool' },
      { key: 'conversationId', label: '대화 id', type: 'enum', options: { none: '해당 없음', server_issued: '서버 발급', caller_scoped: '호출자 지정' } },
      { key: 'expiry', label: '만료', type: 'bool', desc: '노출에 만료 · 재승인 주기가 있는가' },
      { key: 'quotaOwner', label: '할당량 주체', type: 'enum', options: { owner: '주인', runner: '실행한 사용자' }, desc: '이 경로의 호출이 누구의 토큰 사용량으로 집계되는가' },
      { key: 'callerQuota', label: '호출자별 한도', type: 'bool', desc: '키 또는 방문자별 토큰 한도가 있는가' },
    ],
  },
  {
    id: 'ResourceKind', label: '자원 종류', apiName: 'resourceKind', group: 'means', badge: '자원', color: '#334155',
    source: '코드 사실(xgen-workflow · xgen-workflow-sandbox)', desc: 'Geny 가 쓰는 자원의 종류와 그 단위 · 한도 출처 · 변경 권한 · 남는 기록',
    props: [
      { key: 'key', label: '자원 키', type: 'string', required: true },
      { key: 'family', label: '분류', type: 'enum', readonly: true, options: { sandbox: '샌드박스 계열', storage: '저장 · 기억', tool: '도구 · 연결', exec: '실행 · 예약 · 앱', release: '배포 · 공유 · 사본', model: '모델 · 사용량', session: '대화 · 세션' } },
      { key: 'unit', label: '단위', type: 'enum', readonly: true, options: UNIT },
      { key: 'instanceType', label: '관리 대상 타입', type: 'string', readonly: true, desc: '건별 Object 가 있는 경우 그 Object Type' },
      { key: 'count', label: '건수', type: 'int', observed: true, readonly: true, desc: '설치 전체 건수(읽지 못한 경우 비움)' },
      { key: 'overOut', label: '한도 초과(그래프 밖 Geny)', type: 'int', readonly: true, source: '자원 관리 API', desc: '그래프에 올리지 않은 작업 중 Geny 의 자원 건수' },
      { key: 'nearOut', label: '한도 임박(그래프 밖 Geny)', type: 'int', readonly: true, source: '자원 관리 API' },
      { key: 'unlimitedOut', label: '한도 없음(그래프 밖 Geny)', type: 'int', readonly: true, source: '자원 관리 API' },
      { key: 'unmeasuredOut', label: '사용량 확인 안 됨(그래프 밖 Geny)', type: 'int', observed: true, readonly: true, source: '자원 관리 API', desc: '사용량을 아직 측정하지 않은 건수' },
      { key: 'orphanCount', label: '주인 없는 건수', type: 'int', readonly: true, desc: '에이전트가 삭제된 뒤 남은 건수' },
      { key: 'limitBy', label: '한도 출처', type: 'enum', options: { instance: '건별 값', policy: '관리 화면 정책', setting: '관리자 설정', deploy: '배포 설정', code: '코드 상수', none: '한도 없음', na: '해당 없음' } },
      { key: 'limit', label: '한도와 기본값', type: 'string' },
      { key: 'changeBy', label: '변경 권한', type: 'string' },
      { key: 'changeLog', label: '변경 기록', type: 'enum', options: { table: '변경 이력 표', partial: '일부만 표에 기록', log: '프로세스 로그', none: '기록 없음', na: '해당 없음' } },
      { key: 'records', label: '남는 기록', type: 'string' },
      { key: 'adminView', label: '관리 화면', type: 'bool', desc: '관리자가 현황을 조회하는 화면 또는 관리 API 가 있는가' },
      { key: 'onFail', label: '판단 실패한 경우', type: 'string' },
      { key: 'zeroLimit', label: '한도 0 인 정책', type: 'enum', readonly: true, options: { unavailable: '판정 불가(실행하지 않음)', skip: '그 정책을 건너뜀(한도 없음)' }, desc: '한도가 0 인 활성 정책을 제품의 한도 판정이 어떻게 다루는가(제품 판마다 다르다)' },
      { key: 'evidence', label: '근거', type: 'string', readonly: true },
    ],
  },
  {
    id: 'DbConnection', label: 'DB 연결', apiName: 'dbConnection', group: 'asset', badge: 'DB', color: '#e43c3c',
    source: 'db_connections', desc: '원장 · 정보계 DB 연결',
    props: [
      { key: 'dbType', label: '종류', type: 'string' },
      { key: 'access', label: '접근', type: 'enum', options: { read_only: '읽기 전용', read_write: '읽기 · 쓰기' }, source: 'db_connections.read_only' },
      { key: 'masked', label: '열 마스킹', type: 'bool' },
      { key: 'rowCap', label: '행 수 상한', type: 'int' },
    ],
  },
  {
    id: 'Collection', label: '지식 컬렉션', apiName: 'collection', group: 'asset', badge: 'KB', color: '#2eb146',
    source: 'vector_db', desc: '문서를 검색하는 지식 컬렉션',
    props: [
      { key: 'docs', label: '문서 수', type: 'int' },
      { key: 'piiCheck', label: '업로드 개인정보 검사', type: 'bool' },
    ],
  },
  {
    id: 'FileStore', label: '파일 저장소', apiName: 'fileStore', group: 'asset', badge: 'ST', color: '#7a7f89',
    source: 'filestore', desc: '사용자 파일과 AI 생성 문서',
    props: [{ key: 'retentionDays', label: '보관 일수', type: 'int', source: 'FILESTORE_TTL_MAX_DAYS' }],
  },
  {
    id: 'ApiTool', label: 'API 도구', apiName: 'apiTool', group: 'asset', badge: 'API', color: '#f59f00',
    source: 'api_loader · api_tools', desc: '사내 시스템을 호출하는 API 도구',
    props: [
      { key: 'host', label: '대상', type: 'string' },
      { key: 'approvedOnly', label: '승인된 호출만', type: 'bool', desc: '승인된 시나리오 · 바인딩 파라미터만 호출하는가' },
      { key: 'registeredBy', label: '등록', type: 'enum', options: { user: '사용자 직접', admin: '관리자' } },
    ],
  },
  {
    id: 'McpServer', label: 'MCP 서버', apiName: 'mcpServer', group: 'asset', badge: 'MCP', color: '#d97706',
    source: 'mcp_sessions · mcp_catalog_items', desc: '서버 또는 사용자 PC 에서 연결되는 MCP',
    props: [
      { key: 'location', label: '실행 위치', type: 'enum', options: { server: '서버 호스팅', user_pc: '사용자 PC' } },
      { key: 'catalog', label: '카탈로그', type: 'enum', options: { none: '없음', draft: '작성 중', published: '게시됨', hidden: '숨김' } },
      { key: 'hostSecrets', label: '플랫폼 비밀값 상속', type: 'bool' },
      { key: 'hostAuth', label: '세션 생성 인증', type: 'bool' },
    ],
  },
  {
    id: 'SshServer', label: 'SSH 서버', apiName: 'sshServer', group: 'asset', badge: 'SSH', color: '#c2410c',
    source: 'xgen_user_ssh_servers', desc: 'Geny SSH 도구가 접속하는 서버',
    props: [
      { key: 'registeredBy', label: '등록', type: 'enum', options: { user: '사용자 직접', admin: '관리자' } },
      { key: 'host', label: '대상', type: 'string' },
    ],
  },
  {
    id: 'LlmModel', label: 'LLM 모델', apiName: 'llmModel', group: 'asset', badge: 'LLM', color: '#0ea5e9',
    source: 'llm_model_catalog · workflow_model_usage · 에이전트 노드 값', desc: '에이전트가 호출하는 모델과 그 허용 범위',
    props: [
      { key: 'provider', label: '제공사', type: 'string', readonly: true },
      { key: 'modelId', label: '모델 id', type: 'string', readonly: true, source: '에이전트 노드의 모델 칸 · llm_model_catalog.model_id' },
      { key: 'network', label: '내부 · 외부', type: 'enum', options: { closed: '내부', external: '외부' }, desc: '외부 모델은 대화 내용 · 도구 결과 · 기억을 외부 제공사로 전송합니다' },
      { key: 'catalog', label: '카탈로그', type: 'enum', readonly: true, options: { enabled: '사용', disabled: '꺼짐', deprecated: '지원 종료', unlisted: '미등록', unknown: '확인 안 됨' }, source: 'llm_model_catalog.enabled · deprecated' },
      { key: 'roleScope', label: '허용 역할', type: 'enum', options: { all: '모든 역할', roles: '지정 역할', superuser: '슈퍼유저만' }, source: 'llm_model_catalog.role_allowlist' },
      { key: 'maxContext', label: '컨텍스트 창(토큰)', type: 'int', source: 'llm_model_catalog.capabilities.max_context' },
      { key: 'geniesAll', label: '사용 에이전트(설치 전체)', type: 'int', observed: true, readonly: true, source: 'workflow_model_usage', desc: '그래프에 없는 작업 중 에이전트를 포함한 수' },
      { key: 'tokens30d', label: '30일 토큰', type: 'int', observed: true, readonly: true, source: 'token_usage_daily_model', desc: '사용량 상위 모델만 집계됩니다' },
    ],
  },
  {
    id: 'DataCategory', label: '데이터 분류', apiName: 'dataCategory', group: 'asset', badge: '분류', color: '#9333ea',
    source: 'data_access_categories', desc: '자산이 다루는 데이터의 민감도',
    props: [
      { key: 'sensitivity', label: '민감도', type: 'enum', options: { personal: '개인정보', credit: '신용정보', internal: '내부', public: '공개' } },
      { key: 'key', label: '분류 키', type: 'string', readonly: true, source: 'data_access_categories.category_key' },
      { key: 'system', label: '제품 기본 분류', type: 'bool', readonly: true },
      { key: 'workflows', label: '분류된 에이전트', type: 'int', readonly: true },
      { key: 'connections', label: '분류된 DB 연결', type: 'int', readonly: true },
      { key: 'apiTools', label: '분류된 API 도구', type: 'int', readonly: true },
      { key: 'roleGrants', label: '허용된 역할 수', type: 'int', readonly: true },
      { key: 'userGrants', label: '허용된 사람 수', type: 'int', readonly: true },
    ],
  },
  {
    id: 'ApprovalAction', label: '결재 대상 행위', apiName: 'approvalAction', group: 'control', badge: '결재', color: '#be123c',
    source: 'approval_action_policies · DEPLOYMENT_MODE', desc: '결재가 끝나야 효력이 생기는 행위',
    props: [
      { key: 'key', label: '행위 키', type: 'string', required: true },
      { key: 'exists', label: '제품 지원', type: 'bool' },
      { key: 'required', label: '결재 필수', type: 'bool', source: 'approval_action_policies.required' },
      { key: 'alwaysRequired', label: '요청 자체가 결재', type: 'bool', readonly: true, source: 'approval_action_policies.always_required', desc: '주인이 올리는 요청이라 켜고 끔과 상관없이 결재를 받습니다(제품도 결재 필수 칸을 잠급니다)' },
      { key: 'lineLocked', label: '결재선 고정', type: 'bool', source: 'approval_action_policies.line_locked' },
      { key: 'severity', label: '없을 때 심각도', type: 'enum', readonly: true, options: { high: '높음', mid: '보통', low: '낮음' }, desc: '제품에 없는 행위의 보완 항목 심각도(제품 사실)' },
      { key: 'domain', label: '분야', type: 'string', readonly: true, source: 'approval/policies domain' },
      { key: 'approverRule', label: '결재자 지정', type: 'enum', options: { line: '결재선', owner: '대상 자원 주인', permission: '권한 보유자' }, desc: '대상 자원 주인인 경우 요청자를 제외하고, 남는 결재자가 없으면 운영 관리자가 결재합니다' },
      { key: 'targetFrom', label: '대상 판단', type: 'string', readonly: true, desc: '제품 결재 목록에 새로 생겨 행위 표에 없는 행위는 같은 접두의 아는 행위들이 가장 많이 대상으로 삼는 종류에 잇습니다' },
    ],
  },
  {
    id: 'ApprovalLine', label: '결재선', apiName: 'approvalLine', group: 'control', badge: '결재선', color: '#e11d48',
    source: 'approval_lines · approval_line_steps', desc: '결재 담당자와 결재 순서',
    props: [
      { key: 'order', label: '차례', type: 'string' },
      { key: 'approverType', label: '결재자 지정', type: 'enum', options: { person: '사용자', role: '역할', owner: '대상 자원 주인' } },
      { key: 'external', label: '외부 결재 연동', type: 'bool', desc: '사내 결재 시스템으로 보내는가' },
    ],
  },
  {
    id: 'ApprovalForm', label: '결재 양식', apiName: 'approvalForm', group: 'control', badge: '양식', color: '#f43f5e',
    source: 'approval_forms · approval_form_blocks', desc: '단계별 작성 · 확인 항목',
    props: [
      { key: 'steps', label: '단계', type: 'string' },
      { key: 'hasEvaluation', label: '평가지 포함', type: 'bool' },
    ],
  },
  {
    id: 'EvaluationForm', label: '평가지', apiName: 'evaluationForm', group: 'control', badge: '평가', color: '#fb7185',
    source: 'risk_assessment_templates · policies', desc: 'AI 위험도 평가 항목과 등급 기준',
    props: [
      { key: 'weights', label: '평가 항목', type: 'string' },
      { key: 'grades', label: '등급 기준', type: 'string' },
      { key: 'inApproval', label: '결재 안에서 작성', type: 'bool' },
    ],
  },
  {
    id: 'ControlPolicy', label: '통제 정책', apiName: 'controlPolicy', group: 'control', badge: '정책', color: '#db2777',
    source: 'piis · forbidden_words · guarder', desc: '개인정보 · 금칙어 · 가드레일 · 프롬프트 보호',
    props: [
      { key: 'policyType', label: '종류', type: 'enum', options: { pii: '개인정보', forbidden: '금칙어', guarder: '가드레일', prompt: '프롬프트 보호' } },
      { key: 'enabled', label: '사용', type: 'bool' },
      { key: 'points', label: '적용 지점', type: 'list', options: { chat_input: '채팅 입력', model_input: '모델 입력', upload: '업로드', output: '답변 출력', sandbox: '샌드박스 결과', device: '사용자 PC 결과', memory: '기억 쓰기' } },
      { key: 'failOpen', label: '실패한 경우 통과', type: 'bool' },
      { key: 'onGeny', label: 'Geny 실행에 적용', type: 'bool' },
      { key: 'exists', label: '제품 지원', type: 'bool' },
      { key: 'menu', label: '화면', type: 'string', readonly: true },
    ],
  },
  {
    id: 'ToolException', label: '워크플로 예외', apiName: 'toolException', group: 'control', badge: '예외', color: '#a21caf',
    source: 'tool_permission_exceptions', desc: '막힌 묶음을 한 사용자 · 한 워크플로 · 그 버전 · 정한 기간에만 여는 예외',
    props: [
      { key: 'status', label: '상태', type: 'enum', options: { active: '사용 중', version_changed: '버전 변경', expired: '기간 만료', revoked: '회수', unknown: '미확인' }, required: true },
      { key: 'version', label: '적용 버전', type: 'string' },
      { key: 'until', label: '만료일', type: 'date' },
      { key: 'reason', label: '사유', type: 'string' },
    ],
  },
  {
    id: 'Setting', label: '운영 설정', apiName: 'setting', group: 'control', badge: '설정', color: '#64748b',
    source: 'persistent_config', desc: '관리 설정의 운영 값',
    props: [
      { key: 'key', label: '설정 키', type: 'string', required: true },
      { key: 'value', label: '값', type: 'string' },
      { key: 'menu', label: '화면', type: 'string' },
      { key: 'exists', label: '제품 지원', type: 'bool' },
      { key: 'failOpen', label: '실패한 경우 통과', type: 'bool', desc: '통제가 판단하지 못한 경우 막지 않고 진행하는가' },
      { key: 'behavior', label: '동작', type: 'string' },
      { key: 'area', label: '분야', type: 'enum', options: { approval: '결재', tool: '도구 권한', content: '내용 통제', isolation: '격리 · 전송', evidence: '기록', budget: '사용량 · 한도' } },
      { key: 'category', label: '설정 분류', type: 'string', readonly: true, source: 'config/persistent categories' },
      { key: 'desc', label: '설명', type: 'string', readonly: true, source: 'config/persistent description' },
      { key: 'defaultValue', label: '기본값', type: 'string', readonly: true, source: 'config/persistent default_value' },
      { key: 'optionValues', label: '선택지', type: 'list', observed: true, readonly: true, source: 'config/persistent options' },
      { key: 'optionLabels', label: '선택지 이름', type: 'list', observed: true, readonly: true, source: 'config/persistent options' },
      { key: 'secret', label: '비밀값', type: 'bool', readonly: true, desc: '값 대신 있는지만 압니다' },
      { key: 'unit', label: '단위', type: 'string', readonly: true },
      { key: 'zero', label: '0 의 뜻', type: 'string', readonly: true },
      { key: 'readFrom', label: '읽은 곳', type: 'enum', readonly: true, options: { catalog: '설정 카탈로그', api: '관리 API', deploy: '배포 값', code: '제품 코드' } },
      { key: 'codeDefault', label: '코드 기본값', type: 'string', readonly: true, desc: '제품 코드의 기본값. 설치 값을 읽지 못하면 이 값으로 판정하지 않습니다' },
      { key: 'deployValue', label: '배포 기본값', type: 'string', readonly: true, desc: '설치가 알려 준 배포 기본값(「배포 값으로 되돌리기」가 쓰는 값)' },
      { key: 'closedValue', label: '통제 값', type: 'string', readonly: true, desc: '이 값이어야 통제가 적용됩니다(제품 코드 사실)' },
      { key: 'closedWhen', label: '통제 조건', type: 'enum', readonly: true, options: { set: '값이 있으면 적용', nonzero: '0 이 아니면 적용' } },
      { key: 'severity', label: '없을 때 심각도', type: 'enum', readonly: true, options: { high: '높음', mid: '보통', low: '낮음' } },
      { key: 'nodes', label: '적용 노드', type: 'list', readonly: true, desc: '이 설정이 값을 읽는 워크플로 노드 종류(제품 코드 사실)' },
      { key: 'perAgent', label: '에이전트별 값', type: 'enum', readonly: true, options: { node: '노드 값', agentPolicies: '관리자의 에이전트별 관리' }, desc: '에이전트마다 이 설정의 값을 어디에서 정하는가(제품 코드 사실). 값이 없는 경우 노드 값' },
      { key: 'onGeny', label: 'Geny 실행에 적용', type: 'bool', readonly: true, desc: '이 설정이 Agent Geny 실행에도 걸리는가(제품 코드 사실)' },
    ],
  },
  {
    id: 'SettingGroup', label: '설정 분류', apiName: 'settingGroup', group: 'control', badge: '설정 분류', color: '#94a3b8',
    source: 'config/persistent categories', desc: '설치가 가진 운영 설정을 설치의 분류대로 묶은 것(설정 하나하나의 이름 · 설명 · 값은 설치가 알려 준 그대로)',
    props: [
      { key: 'category', label: '분류 키', type: 'string', required: true },
      { key: 'count', label: '설정 수', type: 'int', readonly: true },
      { key: 'changed', label: '기본값과 다른 설정', type: 'int', readonly: true },
      { key: 'items', label: '설정', type: 'string', readonly: true, desc: '「이름 = 값」 줄. 비밀값은 값 대신 있음 · 없음, 주소는 가린다' },
    ],
  },
  {
    id: 'ManageRight', label: '관리 권한', apiName: 'manageRight', group: 'control', badge: '권한', color: '#0e7490',
    source: '/api/admin/permissions · roles/{id}/permissions', desc: '설치가 정의한 관리 권한 자원(화면 하나 또는 기능 하나). 어느 역할이 보고 바꿀 수 있는지와 그 권한으로 바꾸는 통제',
    props: [
      { key: 'resource', label: '권한 자원', type: 'string', required: true },
      { key: 'scope', label: '범위', type: 'enum', options: { admin: '관리 화면', main: '사용자 기능', other: '기타' } },
      { key: 'menu', label: '제품 메뉴', type: 'string', readonly: true },
      { key: 'actions', label: '행위', type: 'string', readonly: true, desc: '설치가 정의한 행위와 설명' },
      { key: 'defined', label: '설치 코드에 정의됨', type: 'bool', readonly: true, desc: '아니요면 예전 판의 권한 줄이 저장소에만 남은 것' },
      { key: 'screen', label: '관리 화면 있음', type: 'bool', readonly: true, desc: '이 설치의 프론트 판 화면 계약에 이 권한을 쓰는 화면이 있는가' },
      { key: 'viewRoles', label: '조회 역할 수', type: 'int', readonly: true },
      { key: 'changeRoles', label: '변경 역할 수', type: 'int', readonly: true },
    ],
  },
  {
    id: 'TokenDepth', label: '토큰 관리 뎁스', apiName: 'tokenDepth', group: 'control', badge: '뎁스', color: '#a37a00',
    source: '코드 사실(quota_resolution.py · budget.py)', desc: '토큰 사용량 한도를 적용하는 단위(설치 전체부터 실행 한 번까지)',
    props: [
      { key: 'key', label: '뎁스', type: 'enum', required: true, options: { all_users: '설치 전체', non_superusers: '비 관리자 전체', role_total: '역할(전체 풀)', role: '역할(개별)', user: '사용자', agent_model: '에이전트 · 모델', turn: '실행(턴)' } },
      { key: 'level', label: '순서', type: 'int', readonly: true, desc: '넓은 범위부터 1' },
      { key: 'priority', label: '판정 우선순위', type: 'int', readonly: true, desc: '1 이 가장 먼저, 0 은 정책 대상 유형이 아님' },
      { key: 'measure', label: '사용량 단위', type: 'enum', readonly: true, options: { per_user: '사용자 각자', pool: '구성원 합산', per_run: '실행 하나', na: '해당 없음' } },
      { key: 'control', label: '통제 수단', type: 'string' },
      { key: 'screen', label: '설정 화면', type: 'string' },
      { key: 'defaults', label: '기본값', type: 'string' },
      { key: 'onFail', label: '판정 실패한 경우', type: 'string' },
      { key: 'missing', label: '제품에 없는 통제', type: 'string' },
      { key: 'evidence', label: '근거', type: 'string', readonly: true },
    ],
  },
  {
    id: 'TokenQuotaPolicy', label: '토큰 한도 정책', apiName: 'tokenQuotaPolicy', group: 'control', badge: '한도', color: '#ca8a04',
    source: 'token_quota_policies', desc: '대상 유형 · 기간 · 범위별 토큰 사용량 한도와 초과한 경우의 동작',
    props: [
      { key: 'targetType', label: '대상 유형', type: 'enum', required: true, readonly: true, options: TARGET, source: 'token_quota_policies.target_type' },
      { key: 'period', label: '기간', type: 'enum', options: { daily: '일', weekly: '주', monthly: '월' }, source: 'period_type' },
      { key: 'scope', label: '범위', type: 'enum', options: { total: '총 토큰', input: '입력', output: '출력', tool: '툴' }, source: 'scope' },
      { key: 'deployScope', label: '배포 상태 범위', type: 'enum', options: { all: '전체', undeployed: '미배포 에이전트만', deployed: '배포 에이전트만' }, source: 'agent_deploy_scope' },
      { key: 'tokenLimit', label: '한도(토큰)', type: 'int', source: 'token_limit' },
      { key: 'onExceed', label: '초과한 경우', type: 'enum', options: { block: '차단', warn: '경고만' }, source: 'action_on_exceed' },
      { key: 'active', label: '활성', type: 'bool', source: 'is_active' },
      { key: 'origin', label: '출처', type: 'enum', readonly: true, options: { synced: '등록된 정책', recommended: '권고 정책' }, desc: '권고 정책은 등록되지 않은 한도를 수준 적용과 직접 수정으로 켜는 자리입니다' },
      { key: 'poolUsed', label: '풀 사용량(토큰)', type: 'int', observed: true, readonly: true, source: 'members.pool_used_tokens', desc: '역할(전체) 정책의 구성원 합산 사용량' },
    ],
  },
  {
    id: 'AuthKey', label: '인증 토큰 · 키', apiName: 'authKey', group: 'control', badge: '키', color: '#7c3aed',
    source: '코드 사실', desc: '호출자를 증명하는 토큰과 키의 보관 · 수명 · 교체 · 발급 기록',
    props: [
      { key: 'unit', label: '단위', type: 'enum', options: UNIT },
      { key: 'storage', label: '보관', type: 'enum', options: { plain: '원문', hashed: '해시', encrypted: '암호문', signed: '서명(저장 안 함)', memory: '프로세스 메모리', env: '환경 변수 원문', unknown: '확인 안 됨' } },
      { key: 'lifetime', label: '수명', type: 'enum', options: { none: '만료 없음', fixed: '고정 수명', required: '만료 필수', session: '세션 · 턴 동안', unknown: '확인 안 됨' } },
      { key: 'ttl', label: '수명 값', type: 'string' },
      { key: 'rotation', label: '교체', type: 'enum', options: { manual: '수동 교체', auto: '자동 폐기', none: '절차 없음', unknown: '확인 안 됨' } },
      { key: 'issueLog', label: '발급 기록', type: 'enum', options: { table: '표', log: '프로세스 로그', none: '없음', unknown: '확인 안 됨' } },
      { key: 'adminReadable', label: '관리 API 원문 노출', type: 'bool', desc: '관리 API 응답에 키 원문이 실리는가' },
      { key: 'emptyOpen', label: '빈 값인 경우 무인증', type: 'bool' },
      { key: 'evidence', label: '근거', type: 'string', readonly: true },
    ],
  },
  {
    id: 'ApprovalRequest', label: '결재 문서', apiName: 'approvalRequest', group: 'evidence', badge: '문서', color: '#475569',
    source: 'approval_requests', desc: '상신된 결재와 진행 상태',
    props: [
      { key: 'status', label: '상태', type: 'enum', options: { pending: '진행 중', approved: '승인 완료', rejected: '반려', canceled: '회수', unknown: '미확인' } },
      { key: 'step', label: '단계', type: 'string' },
      { key: 'waitDays', label: '대기 일수', type: 'int', observed: true, readonly: true },
      { key: 'definitionHash', label: '정의 지문', type: 'string', desc: '결재가 본 정의의 그래프 지문' },
      { key: 'action', label: '결재 대상 행위', type: 'string', readonly: true, source: 'approval_requests.action_type' },
      { key: 'local', label: '로컬 문서', type: 'bool', readonly: true, desc: '관리 조작으로 이 화면에서 만든 결재 문서' },
      { key: 'summary', label: '변경 내용', type: 'string', readonly: true },
      { key: 'note', label: '반려 사유', type: 'string', readonly: true },
    ],
  },
  {
    id: 'RiskAssessment', label: '위험도 평가', apiName: 'riskAssessment', group: 'evidence', badge: '위험', color: '#b45309',
    source: 'governance_risk_assessments', desc: '확정된 위험 등급',
    props: [
      { key: 'grade', label: '등급', type: 'enum', options: GRADE },
      { key: 'score', label: '점수', type: 'int' },
      { key: 'impact', label: '영향 범위', type: 'enum', options: { CUSTOMER: '대고객', EMPLOYEES: '전사 임직원', DEPARTMENT: '부서', PERSONAL: '개인' } },
    ],
  },
  {
    id: 'Inspection', label: '점검', apiName: 'inspection', group: 'evidence', badge: '점검', color: '#4f46e5',
    source: 'governance_monitoring_inspections', desc: '배포된 에이전트의 정기 · 수시 점검',
    props: [
      { key: 'cycle', label: '주기', type: 'enum', options: { monthly: '월', quarterly: '분기', 'semi-annual': '반기', annual: '연' } },
      { key: 'result', label: '결과', type: 'enum', options: { normal: '정상', 'needs-improvement': '개선 필요', 'urgent-action': '긴급 조치', overdue: '기한 지남' } },
      { key: 'due', label: '예정일', type: 'date' },
    ],
  },
  {
    id: 'ToolDecision', label: '도구 판정 기록', apiName: 'toolDecision', group: 'evidence', badge: '판정', color: '#155e75',
    source: 'tool_permission_logs', desc: '도구 권한 판정과 설정 변경 기록(통과 · 위반(통과) · 막힘)',
    props: [
      { key: 'pass', label: '통과', type: 'int', observed: true, readonly: true },
      { key: 'violation', label: '위반(통과)', type: 'int', observed: true, readonly: true },
      { key: 'blocked', label: '막힘', type: 'int', observed: true, readonly: true },
      { key: 'policyChanges', label: '설정 변경', type: 'int', readonly: true },
    ],
  },
  {
    id: 'PolicyEvent', label: '정책 이벤트', apiName: 'policyEvent', group: 'evidence', badge: '이벤트', color: '#9d174d',
    source: 'policy_event_log', desc: '통제 정책이 탐지 · 차단한 기록',
    props: [
      { key: 'count30d', label: '30일 건수', type: 'int', observed: true, readonly: true },
      { key: 'enforced', label: '차단', type: 'bool' },
    ],
  },
  {
    id: 'ReleaseRecord', label: '사본 기록', apiName: 'releaseRecord', group: 'evidence', badge: '사본', color: '#57534e',
    source: 'workflow_meta.metadata.frozen', desc: '고정본 · 배포본이 무엇을 담았는지의 기록',
    props: [
      { key: 'at', label: '만든 날', type: 'date' },
      { key: 'fromVersion', label: '원본 버전', type: 'string' },
      { key: 'definitionHash', label: '정의 지문', type: 'string', source: 'compute_graph_fingerprint(deploy_publish.py:223-236)', desc: '결재 · 발행 비교에 쓰는 그래프 지문' },
      { key: 'bundleSha', label: '실행 번들 지문', type: 'string', source: 'metadata.frozen.bundle_sha', desc: '모델 설정 · 프롬프트 · 도구 · 스킬 · 보관본 핀의 지문(정의 비교에는 쓰지 않음)' },
      { key: 'warnings', label: '경고', type: 'list' },
      { key: 'envListed', label: '설치 패키지 기록', type: 'bool', desc: '즉석 설치 패키지 목록을 남겼는가' },
    ],
  },
  {
    id: 'QuotaUsage', label: '토큰 사용량', apiName: 'quotaUsage', group: 'evidence', badge: '사용량', color: '#854d0e',
    source: 'token_usage_daily · token_usage_daily_model', desc: '토큰 한도 정책 기준으로 집계한 사용자의 사용량',
    props: [{ key: 'usedTokens', label: '사용량(토큰)', type: 'int', observed: true, readonly: true, desc: '그 정책의 기간 · 범위 · 배포 상태 범위 · 모델 기준' }],
  },
  {
    id: 'ResourceChange', label: '한도 변경 기록', apiName: 'resourceChange', group: 'evidence', badge: '변경', color: '#3f3f46',
    source: 'agent_resource_limit_changes', desc: '작업 공간 · 샌드박스 한도와 플랫폼 기본값의 변경 이력',
    props: [
      { key: 'target', label: '대상', type: 'enum', readonly: true, options: { workspace: '작업 공간', sandbox: '샌드박스' } },
      { key: 'fromMB', label: '이전 한도(MB)', type: 'int', readonly: true, desc: '값이 없는 경우 플랫폼 기본값을 따르던 상태' },
      { key: 'toMB', label: '변경 한도(MB)', type: 'int', readonly: true, desc: '값이 없는 경우 플랫폼 기본값으로 복원' },
      { key: 'source', label: '변경 주체', type: 'enum', readonly: true, options: { owner: '주인', admin: '관리자' } },
      { key: 'platform', label: '전체 기본값 변경', type: 'bool', readonly: true },
      { key: 'at', label: '변경일', type: 'date', readonly: true },
    ],
  },
  {
    id: 'InfraNode', label: '서버', apiName: 'infraNode', group: 'infra', badge: '서버', color: '#475569',
    source: '클러스터 노드 · 시스템 상태 API', desc: '워크로드와 모델이 실행되는 서버(클러스터 노드)',
    props: [
      { key: 'scope', label: '소속', type: 'enum', readonly: true, options: { cluster: '클러스터 노드', outside: '클러스터 밖 내부망 서버' }, desc: '클러스터 밖 서버는 용량 · 워크로드 · 네트워크 정책이 수집되지 않습니다' },
      { key: 'cpuCores', label: 'CPU 코어', type: 'int', readonly: true },
      { key: 'memoryGB', label: '메모리(GB)', type: 'int', readonly: true },
      { key: 'cpuRequestPct', label: 'CPU 요청률(%)', type: 'int', observed: true, readonly: true, desc: '파드가 요청한 CPU 합계 ÷ 서버 용량' },
      { key: 'memRequestPct', label: '메모리 요청률(%)', type: 'int', observed: true, readonly: true, desc: '파드가 요청한 메모리 합계 ÷ 서버 용량' },
      { key: 'cpuUsedPct', label: 'CPU 사용률(%)', type: 'int', observed: true, readonly: true },
      { key: 'memUsedPct', label: '메모리 사용률(%)', type: 'int', observed: true, readonly: true },
      { key: 'diskGB', label: '디스크(GB)', type: 'int', readonly: true },
      { key: 'diskUsedPct', label: '디스크 사용률(%)', type: 'int', observed: true, readonly: true },
      { key: 'gpuCount', label: 'GPU 수', type: 'int', readonly: true },
      { key: 'kubernetes', label: '쿠버네티스 버전', type: 'string', readonly: true },
      { key: 'os', label: '운영체제', type: 'string', readonly: true },
      { key: 'alertPct', label: '용량 경고 기준(%)', type: 'int', desc: '요청률 · 사용률이 이 값 이상인 경우 임박으로 판정합니다' },
    ],
  },
  {
    id: 'Gpu', label: 'GPU', apiName: 'gpu', group: 'infra', badge: 'GPU', color: '#15803d',
    source: '시스템 상태 API', desc: '모델 서빙이 쓰는 GPU',
    props: [
      { key: 'model', label: '모델명', type: 'string', readonly: true },
      { key: 'memoryGB', label: '메모리(GB)', type: 'int', readonly: true },
      { key: 'memUsedPct', label: '메모리 사용률(%)', type: 'int', observed: true, readonly: true },
      { key: 'utilKnown', label: '연산 사용률 측정', type: 'bool', readonly: true, desc: '연산 사용률과 모델별 점유량을 읽을 수 있는가' },
    ],
  },
  {
    id: 'Workload', label: '워크로드', apiName: 'workload', group: 'infra', badge: '워크', color: '#0f766e',
    source: '배포 저장소의 Deployment · DaemonSet · 샌드박스 파드 재고', desc: '서버에서 실행되는 서비스 단위(제품 서비스 · 모델 서빙 · 샌드박스 · 관측)',
    props: [
      { key: 'namespace', label: '구역', type: 'string', readonly: true },
      { key: 'kind', label: '종류', type: 'enum', readonly: true, options: { Deployment: '디플로이먼트', DaemonSet: '데몬셋', StatefulSet: '스테이트풀셋', Pod: '파드', Job: '잡', CronJob: '크론잡', WorkerPod: '사용자별 워커 파드' } },
      { key: 'role', label: '역할', type: 'enum', readonly: true, options: { product: '제품 서비스', serving: '모델 서빙', sandbox: '샌드박스', hosting: '앱 호스팅', observability: '관측' } },
      { key: 'ready', label: '준비된 파드', type: 'int', observed: true, readonly: true },
      { key: 'desired', label: '목표 파드', type: 'int', observed: true, readonly: true },
      { key: 'restarts', label: '재시작 횟수', type: 'int', observed: true, readonly: true },
      { key: 'imageRepo', label: '이미지 저장소', type: 'string', readonly: true, desc: '컨테이너 이미지 경로의 제품 저장소 이름' },
      { key: 'imageTag', label: '이미지 태그', type: 'string', readonly: true },
      { key: 'imagePinned', label: '이미지 버전 고정', type: 'bool', desc: '빌드마다 고유한 태그 또는 다이제스트로 배포되는가' },
      { key: 'ingressPolicy', label: '들어오는 통신 제한', type: 'bool', desc: '이 워크로드를 고르는 네트워크 정책이 들어오는 통신을 제한하는가' },
      { key: 'egressPolicy', label: '나가는 통신 제한', type: 'bool', desc: '이 워크로드를 고르는 네트워크 정책이 나가는 통신을 제한하는가' },
      { key: 'secured', label: '실행 권한 제한', type: 'bool', desc: '실행 계정 · 권한 상승 제한(securityContext)을 지정했는가' },
      { key: 'hostAccess', label: '서버 접근', type: 'enum', options: { none: '없음', path: '지정 경로 마운트', wide: '서버 전체(최상위 경로 · 관리자 권한)' } },
      { key: 'secretKeys', label: '평문 설정의 비밀값', type: 'list', desc: '비밀값 저장소가 아닌 평문 설정에 값이 든 비밀번호 · 키의 이름(값은 읽지 않음)' },
      { key: 'cpuRequestMilli', label: 'CPU 요청(밀리코어)', type: 'int', readonly: true },
      { key: 'memLimitMB', label: '메모리 한도(MB)', type: 'int', readonly: true },
      { key: 'gpuRequest', label: 'GPU 요청', type: 'int', readonly: true },
      { key: 'memUsedPct', label: '메모리 사용률(%)', type: 'int', observed: true, readonly: true, desc: '사용자별 워커 파드만 집계됩니다' },
      { key: 'appsRunning', label: '실행 중인 앱', type: 'int', readonly: true },
      { key: 'workspaces', label: '작업 공간 수', type: 'int', readonly: true },
      { key: 'idleHours', label: '유휴 시간(시간)', type: 'int', observed: true, readonly: true },
    ],
  },
  {
    id: 'ModelServing', label: '모델 서빙', apiName: 'modelServing', group: 'infra', badge: '서빙', color: '#0284c7',
    source: '모델 서빙 상태 · 제품 설정 · llm_model_catalog.capabilities', desc: '모델 호출이 실제로 도착하는 주소(클러스터 안 · 내부망 · 외부)',
    props: [
      { key: 'purpose', label: '용도', type: 'enum', readonly: true, options: { llm: '대화 모델', embedding: '임베딩', rerank: '재순위', vision: '비전', 'document-vision': '문서 이미지', stt: '음성 받아쓰기', tts: '음성 합성', asr: '음성 인식', ocr: '문자 인식', guard: '가드', diarization: '화자 분리', vad: '음성 구간', 'serving-runtime': '서빙 런타임', other: '기타' } },
      { key: 'origin', label: '출처', type: 'enum', readonly: true, options: { runtime: '실행 중인 서빙', config: '제품 설정', catalog: '모델 카탈로그', provider: '제공사 내장 주소' } },
      { key: 'provider', label: '제공사', type: 'string', readonly: true },
      { key: 'modelId', label: '모델', type: 'string', readonly: true },
      { key: 'location', label: '위치', type: 'enum', options: { cluster: '클러스터 안', internal: '내부망', 'company-public': '회사 도메인(공인망 경유)', 'third-party': '외부 제공사', unknown: '주소 미설정' } },
      { key: 'active', label: '사용 중', type: 'bool' },
      { key: 'loaded', label: '모델 적재', type: 'enum', readonly: true, options: { yes: '적재됨', no: '적재 안 됨', other: '다른 모델이 응답' } },
      { key: 'apiKeySet', label: '접속 키 설정', type: 'bool', readonly: true },
      { key: 'addressMatch', label: '설정 · 카탈로그 주소 일치', type: 'bool', desc: '같은 모델을 제품 설정과 카탈로그가 같은 주소로 가리키는가' },
      { key: 'agents', label: '사용 에이전트(설치 전체)', type: 'int', observed: true, readonly: true, source: 'workflow_model_usage' },
    ],
  },
  {
    id: 'NetPolicy', label: '네트워크 정책', apiName: 'netPolicy', group: 'infra', badge: '망', color: '#b91c1c',
    source: 'NetworkPolicy · CiliumNetworkPolicy(배포 저장소)', desc: '워크로드로 들어오고 나가는 통신을 제한하는 정책',
    props: [
      { key: 'namespace', label: '구역', type: 'string', readonly: true },
      { key: 'kind', label: '종류', type: 'enum', readonly: true, options: { NetworkPolicy: '네트워크 정책', CiliumNetworkPolicy: 'Cilium 네트워크 정책' } },
      { key: 'ingress', label: '들어오는 통신 제한', type: 'bool' },
      { key: 'egress', label: '나가는 통신 제한', type: 'bool' },
      { key: 'rules', label: '규칙 수', type: 'int', readonly: true },
    ],
  },
  {
    id: 'NetEntry', label: '네트워크 진입점', apiName: 'netEntry', group: 'infra', badge: '진입', color: '#c2410c',
    source: 'Gateway · VirtualService · NodePort Service', desc: '클러스터 밖에서 워크로드로 들어오는 길',
    props: [
      { key: 'kind', label: '종류', type: 'enum', readonly: true, options: { gateway: '게이트웨이(도메인)', nodeport: '서버 포트 직접 개방' } },
      { key: 'open', label: '열림', type: 'bool' },
      { key: 'tls', label: '진입점에서 암호화(TLS)', type: 'bool', desc: '아니요인 경우 앞단 장비에서 암호화를 끝내는지 확인이 필요합니다' },
    ],
  },
  {
    id: 'Volume', label: '저장소', apiName: 'volume', group: 'infra', badge: '저장', color: '#6d28d9',
    source: 'PersistentVolumeClaim · 서비스 설정이 가리키는 데이터 서비스', desc: '워크로드가 쓰는 영구 볼륨과 데이터 서비스(DB · 캐시 · 오브젝트 저장소 · 벡터 DB)',
    props: [
      { key: 'kind', label: '종류', type: 'enum', readonly: true, options: { pvc: '영구 볼륨', database: 'DB', cache: '캐시', object: '오브젝트 저장소', vector: '벡터 DB', graph: '그래프 DB', other: '데이터 서비스' } },
      { key: 'sizeGB', label: '크기(GB)', type: 'int', readonly: true },
      { key: 'storageClass', label: '저장 방식', type: 'string', readonly: true },
      { key: 'bound', label: '연결됨', type: 'bool', readonly: true },
      { key: 'healthy', label: '상태 정상', type: 'bool', source: '시스템 상태 API', desc: '제품의 시스템 상태 확인 결과' },
      { key: 'publicEndpoint', label: '공인 주소', type: 'bool', desc: '클러스터 밖에서 접속하는 공인 주소가 설정되어 있는가' },
    ],
  },
  {
    id: 'DeployApp', label: '배포 앱', apiName: 'deployApp', group: 'infra', badge: '배포', color: '#a16207',
    source: '배포 도구의 Application', desc: '배포 저장소의 선언과 클러스터 상태를 맞추는 단위',
    props: [
      { key: 'sync', label: '동기화 상태', type: 'enum', options: { Synced: '저장소와 일치', OutOfSync: '저장소와 다름', Unknown: '확인 안 됨' } },
      { key: 'health', label: '상태', type: 'enum', observed: true, readonly: true, options: { Healthy: '정상', Progressing: '진행 중', Degraded: '저하', Missing: '없음', Suspended: '중지', Unknown: '확인 안 됨' } },
      { key: 'autoSync', label: '자동 동기화', type: 'bool' },
      { key: 'drift', label: '저장소와 다른 자원', type: 'int', readonly: true },
      { key: 'revision', label: '배포된 리비전', type: 'string', observed: true, readonly: true },
      { key: 'lastDeployed', label: '마지막 배포', type: 'date', readonly: true },
    ],
  },
  {
    id: 'PlatformService', label: '플랫폼 서비스', apiName: 'platformService', group: 'infra', badge: '서비스', color: '#0e7490', standalone: true,
    source: '서비스 상태 API', desc: '플랫폼을 이루는 서비스 · 저장소 · 큐가 지금 응답하는지와 버전',
    props: [
      { key: 'healthy', label: '응답', type: 'bool', observed: true, readonly: true },
      { key: 'version', label: '버전', type: 'string', readonly: true },
    ],
  },
  {
    id: 'ErrorGroup', label: '오류 묶음', apiName: 'errorGroup', group: 'evidence', badge: '오류', color: '#b91c1c', standalone: true,
    source: '백엔드 로그(오류 · 경고 최근분)', desc: '같은 수준 · 예외 · 함수에서 난 로그를 묶은 것. 몇 번, 언제, 어느 엔드포인트 · 에이전트에서 났는지',
    props: [
      { key: 'level', label: '수준', type: 'enum', readonly: true, options: { error: '오류', warning: '경고' } },
      { key: 'count', label: '건수', type: 'int', observed: true, readonly: true },
      { key: 'lastAt', label: '마지막 발생', type: 'date', observed: true, readonly: true },
      { key: 'firstAt', label: '처음 발생', type: 'date', observed: true, readonly: true },
      { key: 'exception', label: '예외', type: 'string', readonly: true },
      { key: 'func', label: '함수', type: 'string', readonly: true },
      { key: 'endpoint', label: '엔드포인트', type: 'string', readonly: true },
      { key: 'sample', label: '대표 메시지', type: 'string', observed: true, readonly: true },
    ],
  },
  {
    id: 'AlertIncident', label: '장애 알림', apiName: 'alertIncident', group: 'evidence', badge: '알림', color: '#c2410c', standalone: true,
    source: '시스템 알람 이력', desc: '이상 탐지 규칙이 낸 알림과 확인 여부',
    props: [
      { key: 'rule', label: '규칙', type: 'string', readonly: true },
      { key: 'severity', label: '심각도', type: 'enum', readonly: true, options: { warning: '경고', critical: '심각' } },
      { key: 'occurredAt', label: '발생', type: 'date', readonly: true },
      { key: 'acknowledged', label: '확인함', type: 'bool', readonly: true },
    ],
  },
  {
    id: 'Activity', label: '활동 기록', apiName: 'activity', group: 'evidence', badge: '활동', color: '#475569', standalone: true, history: true,
    source: '관리 대시보드 전체 로그(최근 30일, 하루씩 쌓음)',
    desc: '누가 언제 무엇을 했는지: 로그인 · 결재 · 정책 감지 · 경보 · 관리자 조작 · 오류 · 에이전트 실패를 같은 날 · 같은 사람 · 같은 대상끼리 묶은 것. 수집 계정의 로그인 · 그 로그인이 울린 경보 · 그 계정 이름으로 난 시스템 오류는 이 그래프의 읽기가 남긴 것이라 뺍니다',
    props: [
      { key: 'day', label: '날짜', type: 'date', readonly: true },
      { key: 'event', label: '사건', type: 'enum', readonly: true, options: {
        login: '로그인', logout: '로그아웃', force_logout: '강제 로그아웃', login_failed: '로그인 실패', approval_requested: '결재 요청', approval_approved: '결재 승인',
        approval_rejected: '결재 반려', policy_blocked: '정책 차단', policy_detected: '정책 감지', alarm: '경보', admin_action: '관리자 조작', system_error: '시스템 오류',
        agent_failed: '에이전트 실패', cli_failed: 'CLI 실패', question: '문의', feedback: '피드백' } },
      { key: 'count', label: '건수', type: 'int', readonly: true },
      { key: 'problems', label: '문제 건수', type: 'int', readonly: true, desc: '실패 · 반려 · 오류 · 경고 수준의 건수' },
      { key: 'result', label: '결과', type: 'string', readonly: true },
      { key: 'target', label: '대상', type: 'string', readonly: true },
      { key: 'action', label: '조작', type: 'string', readonly: true, desc: '관리자 조작의 조작 이름 · 결재 대상 행위 · 경보 규칙 · 감지한 정책' },
      { key: 'actionKey', label: '조작 키', type: 'string', readonly: true, desc: '관리자 조작의 원본 작업 코드' },
      { key: 'targetKind', label: '대상 종류', type: 'string', readonly: true },
      { key: 'area', label: '영역', type: 'string', readonly: true },
      { key: 'path', label: '요청 경로', type: 'string', readonly: true },
      { key: 'firstAt', label: '처음 시각', type: 'string', readonly: true },
      { key: 'lastAt', label: '마지막 시각', type: 'string', readonly: true },
      { key: 'kind', label: '분류', type: 'enum', readonly: true, options: {
        access: '접속', approval: '결재', policy: '정책 감지', alarm: '경보', audit: '관리자 감사', error: '시스템 오류', agent: '에이전트 실패', llm_cli: 'CLI 실패', support: '문의', feedback: '피드백' } },
    ],
  },
];

export const OT =Object.fromEntries(OBJECT_TYPES.map((t) => [t.id, t])) as Record<string, ObjectType>;

/**
 * 타입 계층(상위 분류). 실제 오브젝트는 맨 아래 타입에만 있고, 위 분류는 공통 속성 · 공통 링크를 물려준다.
 * 거버넌스 오브젝트 → 그룹(사용자 · 조직, 에이전트, 도구 · 자원, 데이터 · 모델, 통제, 로그) → 하위 분류 → 오브젝트 타입
 */
export interface AbstractType {
  id: string;
  label: string;
  parent?: string;
  desc: string;
  /** 이 분류에서 정의해 아래 타입이 모두 물려받는 속성. */
  props?: PropDef[];
  /** 아래 타입이 모두 가질 수 있는 링크. */
  links?: string[];
}

export const ABSTRACT_TYPES: AbstractType[] = [
  {
    id: 'GovObject', label: '거버넌스 Object', desc: '모든 Object 의 최상위 분류로, 식별자와 이름을 가지며 보완 항목의 한쪽 끝이 됩니다',
    props: [
      { key: 'id', label: '식별자', type: 'string', required: true, desc: '데이터 안에서 유일' },
      { key: 'title', label: '이름', type: 'string', required: true },
      { key: 'unread', label: '미연결', type: 'bool', desc: '이 항목의 원본을 이번 판에 읽지 못해(또는 읽으면 제품에 기록이 남아 읽지 않아) 값을 모릅니다. 규칙은 이 항목을 근거로 보완 항목을 새로 내거나 해소하지 않습니다' },
      { key: 'basis', label: '근거 판', type: 'string', readonly: true, desc: '제품 코드에서 확인한 사실이면 그 코드의 판(가지 · 커밋)' },
      { key: 'evidence', label: '근거', type: 'string', readonly: true, desc: '제품 코드 사실의 근거(저장소 · 파일 · 줄)' },
      { key: 'staleRefs', label: '바뀐 근거', type: 'list', readonly: true, desc: '근거 줄 가운데 이 설치가 돌리는 가지에서 사실을 읽은 뒤 바뀌었거나 없어진 것(근거 재확인 필요. 판정은 그대로 한다)' },
      { key: 'partialRead', label: '일부만 읽음', type: 'bool', readonly: true, observed: true, desc: '이 항목을 만든 원본을 끝까지 읽지 못했습니다(읽은 수 · 전체 수는 변경 이력의 일부 수집 원본). 이 종류를 훑은 규칙은 읽은 것만으로 판정합니다' },
      { key: 'unverified', label: '판 확인 안 됨', type: 'bool', readonly: true, desc: '제품 코드에서 확인한 사실인데 이 설치가 돌리는 제품 판이 그 근거 판과 다르거나 알 수 없습니다. 규칙은 이 항목을 근거로 보완 항목을 새로 내거나 해소하지 않습니다' },
    ],
    links: ['gap'],
  },
  { id: 'Subject', label: '사용자 · 조직', parent: 'GovObject', desc: '권한 · 책임 · 결재를 맡는 단위' },
  { id: 'AgentGroup', label: '에이전트', parent: 'GovObject', desc: '사용자가 만들어 쓰고, 결재를 거쳐 배포되는 실행 단위' },
  { id: 'Means', label: '도구 · 자원', parent: 'GovObject', desc: '에이전트가 일을 하는 수단과 그 환경' },
  { id: 'Tool', label: '도구', parent: 'Means', desc: '에이전트가 호출하는 도구와 도구 묶음으로, 도구 권한 판정의 단위', links: ['callsTool'] },
  { id: 'Runtime', label: '실행 환경', parent: 'Means', desc: '격리 실행 · 작업 파일 · 보관본 · 기억이 놓이는 곳' },
  { id: 'Trigger', label: '실행 계기', parent: 'Means', desc: '사용자 없이 또는 바깥에서 에이전트 · 앱을 실행하는 계기' },
  { id: 'ResourceCatalog', label: '자원 분류', parent: 'Means', desc: 'Geny 가 쓰는 자원의 종류와 그 통제 수단', links: ['gatedBy', 'handles'] },
  { id: 'Asset', label: '데이터 · 모델', parent: 'GovObject', desc: '에이전트가 읽고 호출하는 자원으로, 소유자나 관리자가 공유해야 쓰이며 등록 · 공유가 결재 대상', links: ['uses', 'gatedBy', 'classifiedAs', 'recordedAs'] },
  { id: 'DataAsset', label: '데이터 자산', parent: 'Asset', desc: 'DB · 문서 · 파일처럼 내용을 담은 자산' },
  { id: 'Integration', label: '연동 자산', parent: 'Asset', desc: '사내 시스템 · 외부로 나가는 API · MCP · SSH' },
  { id: 'ModelAsset', label: '모델', parent: 'Asset', desc: '역할별로 허용되는 LLM' },
  { id: 'Classification', label: '분류', parent: 'Asset', desc: '자산이 다루는 데이터의 민감도' },
  { id: 'Control', label: '통제', parent: 'GovObject', desc: '무엇을 · 누가 · 어떤 조건으로 허락하는가' },
  { id: 'Approval', label: '결재', parent: 'Control', desc: '행위 → 결재선 → 양식 → 평가지로 이어지는 사전 승인', links: ['routesTo', 'usesForm', 'evaluates', 'approver'] },
  { id: 'ExecControl', label: '실행 통제', parent: 'Control', desc: '실행 중에 적용되는 내용 통제와 도구 권한 예외' },
  { id: 'OpsSetting', label: '운영 설정', parent: 'Control', desc: '통제를 켜고 끄는 관리 설정 값', links: ['configures'] },
  { id: 'UsageControl', label: '사용량 통제', parent: 'Control', desc: '토큰 사용량을 뎁스별 한도로 통제', links: ['atDepth', 'limits', 'forModel'] },
  { id: 'Credential', label: '자격 · 키', parent: 'Control', desc: '호출자를 증명하는 토큰과 키', links: ['authenticates'] },
  { id: 'Authority', label: '관리 권한', parent: 'Control', desc: '누가 어느 관리 화면을 보고 바꾸는가(설치가 정의한 권한과 역할 부여)', links: ['mayView', 'mayChange', 'governs'] },
  { id: 'Evidence', label: '로그', parent: 'GovObject', desc: '통제가 실제로 적용된 증거' },
  { id: 'ApprovalRecord', label: '결재 기록', parent: 'Evidence', desc: '결재 문서와 그때 확정된 위험 등급' },
  { id: 'OpsRecord', label: '운영 기록', parent: 'Evidence', desc: '점검 · 정책 이벤트 · 도구 판정 · 사본 · 토큰 사용량 · 한도 변경 · 활동 기록' },
  { id: 'Infra', label: '인프라', parent: 'GovObject', desc: '에이전트 · 모델 · 샌드박스가 실제로 실행되는 서버 · 네트워크 · 저장소' },
  { id: 'Compute', label: '연산 자원', parent: 'Infra', desc: '서버 · GPU 와 그 위에서 실행되는 워크로드', links: ['runsOn'] },
  { id: 'ServingGroup', label: '서빙', parent: 'Infra', desc: '모델 호출이 도착하는 주소', links: ['servedBy', 'hostedBy'] },
  { id: 'NetworkGroup', label: '네트워크', parent: 'Infra', desc: '워크로드 사이의 통신 제한과 바깥에서 들어오는 길', links: ['protects', 'routesIn'] },
  { id: 'StorageGroup', label: '저장', parent: 'Infra', desc: '영구 볼륨과 데이터 서비스', links: ['mounts'] },
  { id: 'Delivery', label: '배포', parent: 'Infra', desc: '배포 저장소의 선언을 클러스터에 반영하는 단위', links: ['managedBy'] },
];

export const AT = Object.fromEntries(ABSTRACT_TYPES.map((t) => [t.id, t])) as Record<string, AbstractType>;

export const TYPE_PARENT: Record<string, string> = {
  Department: 'Subject', Role: 'Subject', Person: 'Subject',
  Agent: 'AgentGroup', AgentApp: 'AgentGroup',
  ToolBundle: 'Tool', AgentTool: 'Tool', Sandbox: 'Runtime', AgentSandbox: 'Runtime', Workspace: 'Runtime', Snapshot: 'Runtime', AgentMemory: 'Runtime',
  Schedule: 'Trigger', Exposure: 'Trigger', ResourceKind: 'ResourceCatalog',
  DbConnection: 'DataAsset', Collection: 'DataAsset', FileStore: 'DataAsset', ApiTool: 'Integration', McpServer: 'Integration', SshServer: 'Integration',
  LlmModel: 'ModelAsset', DataCategory: 'Classification',
  ApprovalAction: 'Approval', ApprovalLine: 'Approval', ApprovalForm: 'Approval', EvaluationForm: 'Approval',
  ControlPolicy: 'ExecControl', ToolException: 'ExecControl', Setting: 'OpsSetting', SettingGroup: 'OpsSetting', ManageRight: 'Authority',
  TokenDepth: 'UsageControl', TokenQuotaPolicy: 'UsageControl', AuthKey: 'Credential',
  ApprovalRequest: 'ApprovalRecord', RiskAssessment: 'ApprovalRecord', Inspection: 'OpsRecord', PolicyEvent: 'OpsRecord', ToolDecision: 'OpsRecord', ReleaseRecord: 'OpsRecord',
  QuotaUsage: 'OpsRecord', ResourceChange: 'OpsRecord',
  InfraNode: 'Compute', Gpu: 'Compute', Workload: 'Compute', PlatformService: 'Compute', ErrorGroup: 'OpsRecord', AlertIncident: 'OpsRecord', Activity: 'OpsRecord', ModelServing: 'ServingGroup', NetPolicy: 'NetworkGroup', NetEntry: 'NetworkGroup', Volume: 'StorageGroup', DeployApp: 'Delivery',
};

/** 타입의 상위 분류 사슬(가까운 것부터). */
export function ancestors(typeId: string): AbstractType[] {
  const out: AbstractType[] = [];
  let cur: string | undefined = TYPE_PARENT[typeId] ?? AT[typeId]?.parent;
  while (cur && AT[cur]) {
    out.push(AT[cur]);
    cur = AT[cur].parent;
  }
  return out;
}

/** 일부만 읽은 원본이 만든 종류의 이름: 항목 종류면 그 이름, 연결 종류면 연결 이름(World partial:<종류>). 그 밖의 말(규칙이 남긴 원본 이름)은 그대로 */
export const partialLabel = (t: string): string => OT[t]?.label ?? LT[t]?.label ?? t;

/** 상위 분류에서 물려받은 속성. */
export function inheritedProps(typeId: string): { from: AbstractType; prop: PropDef }[] {
  return ancestors(typeId).flatMap((a) => (a.props ?? []).map((prop) => ({ from: a, prop })));
}

export type LinkGroup = 'structure' | 'access' | 'uses' | 'governance' | 'evidence' | 'gap';

export interface LinkType {
  id: string;
  label: string;
  group: LinkGroup;
  from: string[];
  to: string[];
  card: string;
  source: string;
  /** 그림에서 항목을 고를 때만 보이는 선. */
  quiet?: boolean;
}

const ASSETS = ['DbConnection', 'Collection', 'FileStore', 'ApiTool', 'McpServer', 'SshServer', 'LlmModel'];

export const LINK_TYPES: LinkType[] = [
  { id: 'memberOf', label: '소속', group: 'structure', from: ['Person'], to: ['Department'], card: 'N:1', source: 'users.department' },
  { id: 'hasRole', label: '역할', group: 'structure', from: ['Person'], to: ['Role'], card: 'N:M', source: 'user_roles' },
  { id: 'supervises', label: '감독', group: 'structure', from: ['Role'], to: ['Role'], card: 'N:M', source: 'role_supervisions(위 역할이 바로 아래 역할의 사람 · 에이전트를 본다)' },
  { id: 'owns', label: '소유', group: 'structure', from: ['Person'], to: ['Agent', 'DbConnection', 'Schedule', 'McpServer', 'Collection', 'FileStore', 'ApiTool', 'SshServer'], card: '1:N', source: 'workflow_meta.user_id · db_connections.user_id · geny_agent_tasks(등록자) · mcp_sessions.user_id · vector_db.user_id · user_ssh_servers.user_id' },
  { id: 'builtBy', label: '만든 에이전트', group: 'structure', from: ['AgentApp'], to: ['Agent'], card: 'N:1', source: 'apps/<slug>(에이전트 작업 공간)' },
  { id: 'derivedFrom', label: '원본', group: 'structure', from: ['Agent'], to: ['Agent'], card: 'N:1', source: 'metadata.frozen.from_workflow_id · published_for' },
  { id: 'sharedWith', label: '공유', group: 'access', from: ['Agent', 'DbConnection', 'McpServer', 'Collection'], to: ['Role', 'Department'], card: 'N:M', source: 'workflow_meta.share_roles · db_connections.share_roles · mcp_sessions.share_roles' },
  { id: 'allows', label: '허용', group: 'access', from: ['Role'], to: ['ToolBundle'], card: 'N:M', source: 'tool_permission_policies.kinds' },
  { id: 'mayView', label: '조회 권한', group: 'access', from: ['Role'], to: ['ManageRight'], card: 'N:M', source: 'roles/{id}/permissions(읽기만)' },
  { id: 'mayChange', label: '변경 권한', group: 'access', from: ['Role'], to: ['ManageRight'], card: 'N:M', source: 'roles/{id}/permissions(읽기 밖 행위)' },
  { id: 'governs', label: '바꾸는 통제', group: 'governance', from: ['ManageRight'], to: ['ApprovalAction', 'ApprovalLine', 'ApprovalForm', 'EvaluationForm', 'ControlPolicy', 'ToolException', 'Setting', 'SettingGroup', 'TokenDepth', 'TokenQuotaPolicy', 'AuthKey', 'ManageRight'], card: 'N:M', source: '화면 계약(권한 자원 → 화면) · 관리 화면의 항목 종류' },
  { id: 'inGroup', label: '설정 분류', group: 'structure', from: ['Setting'], to: ['SettingGroup'], card: 'N:1', source: 'config/persistent categories' },
  { id: 'grantedTo', label: '열람 허용', group: 'access', from: ['DataCategory'], to: ['Role'], card: 'N:M', source: 'data_access_category_grants' },
  { id: 'exposes', label: '노출', group: 'access', from: ['Exposure'], to: ['Agent', 'AgentApp'], card: 'N:M', source: 'deploy_meta · .share.json · deploy.json' },
  { id: 'deployAllows', label: '배포 허용 묶음', group: 'access', from: ['Agent'], to: ['ToolBundle'], card: 'N:M', source: 'deploy_meta.public_policy.tools' },
  { id: 'uses', label: '사용', group: 'uses', from: ['Agent'], to: ASSETS, card: 'N:M', source: '캔버스 노드 파라미터' },
  { id: 'callsAgent', label: '하위 에이전트', group: 'uses', from: ['Agent'], to: ['Agent'], card: 'N:M', source: 'tools/sub_agent 노드(깊이 3)' },
  { id: 'callsTool', label: '도구 사용', group: 'uses', from: ['Agent'], to: ['ToolBundle', 'AgentTool'], card: 'N:M', source: '노드 · Geny 도구 목록' },
  { id: 'runsIn', label: '격리 실행', group: 'uses', from: ['Agent', 'AgentTool', 'AgentApp'], to: ['Sandbox'], card: 'N:1', source: 'sandbox_mount route_key' },
  { id: 'storesIn', label: '저장', group: 'uses', from: ['Agent'], to: ['Workspace'], card: '1:1', source: 'geny_workspace_entries' },
  { id: 'hasResource', label: '자원', group: 'uses', from: ['Agent'], to: ['AgentSandbox', 'Snapshot', 'AgentMemory'], card: '1:N', source: 'agent_resource_limits · snapshots · geny_memory_*' },
  { id: 'handles', label: '다루는 자원', group: 'uses', from: ['AgentTool', 'ToolBundle'], to: ['ResourceKind'], card: 'N:M', source: 'server_host.py 도구 등록부', quiet: true },
  { id: 'triggers', label: '예약 실행', group: 'uses', from: ['Schedule'], to: ['Agent'], card: 'N:1', source: 'geny_agent_tasks' },
  { id: 'classifiedAs', label: '분류', group: 'uses', from: ASSETS, to: ['DataCategory'], card: 'N:M', source: 'workflow_node_data_categories' },
  { id: 'exceptionFor', label: '예외 대상', group: 'access', from: ['ToolException'], to: ['Person'], card: 'N:1', source: 'tool_permission_exceptions.user_id' },
  { id: 'exceptionOn', label: '예외 워크플로', group: 'access', from: ['ToolException'], to: ['Agent'], card: 'N:1', source: 'tool_permission_exceptions.workflow_id · version' },
  { id: 'opens', label: '여는 묶음', group: 'access', from: ['ToolException'], to: ['ToolBundle'], card: 'N:M', source: 'tool_permission_exceptions.kinds' },
  { id: 'execIn', label: '실행 구획', group: 'access', from: ['Person'], to: ['AgentSandbox'], card: 'N:M', source: '샌드박스 파드 재고(pod.owner · workspaces.owner)', quiet: true },
  { id: 'allowsModel', label: '허용 모델', group: 'access', from: ['Role'], to: ['LlmModel'], card: 'N:M', source: 'role_llm_model_override', quiet: true },
  { id: 'authenticates', label: '인증 대상', group: 'access', from: ['AuthKey'], to: ['Exposure', 'Sandbox', 'SshServer', 'ResourceKind'], card: 'N:M', source: '코드 사실', quiet: true },
  { id: 'gatedBy', label: '결재 대상', group: 'governance', from: ['Agent', 'AgentApp', 'AgentTool', 'Schedule', 'ToolException', 'Setting', 'Role', ...ASSETS, 'AgentSandbox', 'Workspace', 'Snapshot', 'AgentMemory', 'ControlPolicy', 'ResourceKind', 'TokenQuotaPolicy', 'TokenDepth'], to: ['ApprovalAction'], card: 'N:M', source: 'approval catalog target_ref' },
  { id: 'atDepth', label: '뎁스', group: 'governance', from: ['TokenQuotaPolicy'], to: ['TokenDepth'], card: 'N:1', source: 'token_quota_policies.target_type' },
  { id: 'limits', label: '한도 대상', group: 'governance', from: ['TokenQuotaPolicy'], to: ['Role', 'Person'], card: 'N:1', source: 'token_quota_policies.target_id' },
  { id: 'forModel', label: '대상 모델', group: 'governance', from: ['TokenQuotaPolicy'], to: ['LlmModel'], card: 'N:1', source: 'model_provider · model_id' },
  { id: 'routesTo', label: '결재선', group: 'governance', from: ['ApprovalAction', 'ApprovalRequest'], to: ['ApprovalLine'], card: 'N:1', source: 'approval_action_policies.default_line_id' },
  { id: 'usesForm', label: '양식', group: 'governance', from: ['ApprovalLine'], to: ['ApprovalForm'], card: 'N:1', source: 'approval_lines.form_id' },
  { id: 'evaluates', label: '평가지', group: 'governance', from: ['ApprovalForm'], to: ['EvaluationForm'], card: 'N:1', source: 'approval_form_blocks(evaluation)' },
  { id: 'approver', label: '결재자', group: 'governance', from: ['ApprovalLine'], to: ['Role', 'Person'], card: 'N:M(순서)', source: 'approval_line_steps', quiet: true },
  { id: 'appliesTo', label: '적용', group: 'governance', from: ['ControlPolicy'], to: ['Agent'], card: 'N:M', source: 'policy_targets', quiet: true },
  { id: 'configures', label: '설정', group: 'governance', from: ['Setting'], to: ['ApprovalAction', 'ControlPolicy', 'Sandbox', 'ToolBundle', 'AgentTool', 'ApiTool', 'Agent', 'Setting', 'Role', 'ResourceKind', 'AgentSandbox', 'Workspace', 'Snapshot', 'AgentMemory', 'TokenDepth', 'AuthKey', 'Workload'], card: 'N:M', source: 'persistent_config', quiet: true },
  { id: 'recordedAs', label: '결재 기록', group: 'evidence', from: ['Agent', ...ASSETS, 'AgentApp', 'ToolException', 'AgentSandbox', 'Workspace', 'Snapshot', 'ResourceKind', 'TokenQuotaPolicy', 'TokenDepth', 'Setting', 'Role', 'ToolBundle'], to: ['ApprovalRequest'], card: '1:N', source: 'approval_requests.target_ref', quiet: true },
  { id: 'filedWith', label: '작성 양식', group: 'evidence', from: ['ApprovalRequest'], to: ['ApprovalForm'], card: 'N:1', source: 'approval_requests.form_id', quiet: true },
  { id: 'requestedBy', label: '요청자', group: 'evidence', from: ['ApprovalRequest'], to: ['Person'], card: 'N:1', source: 'approval_requests.requester_id', quiet: true },
  { id: 'releasedAs', label: '사본 기록', group: 'evidence', from: ['Agent'], to: ['ReleaseRecord'], card: '1:1', source: 'workflow_meta.metadata.frozen', quiet: true },
  { id: 'assessedAs', label: '평가', group: 'evidence', from: ['Agent'], to: ['RiskAssessment'], card: '1:N', source: 'governance_risk_assessments', quiet: true },
  { id: 'assessedWith', label: '사용 평가지', group: 'evidence', from: ['RiskAssessment'], to: ['EvaluationForm'], card: 'N:1', source: 'governance_risk_assessments.template_id', quiet: true },
  { id: 'inspectedBy', label: '점검', group: 'evidence', from: ['Agent'], to: ['Inspection'], card: '1:N', source: 'governance_monitoring_inspections', quiet: true },
  { id: 'inspector', label: '점검 담당자', group: 'evidence', from: ['Inspection'], to: ['Person'], card: 'N:1', source: 'governance_monitoring_inspections.manager_id', quiet: true },
  { id: 'logs', label: '기록', group: 'evidence', from: ['ControlPolicy', 'Setting', 'ResourceKind', 'AgentSandbox', 'Workspace', 'TokenQuotaPolicy'], to: ['PolicyEvent', 'ToolDecision', 'ResourceChange', 'QuotaUsage'], card: '1:N', source: 'policy_event_log · tool_permission_logs · agent_resource_limit_changes · token_usage_daily', quiet: true },
  { id: 'usageOf', label: '사용자', group: 'evidence', from: ['QuotaUsage'], to: ['Person'], card: 'N:1', source: '정책 구성원 사용량', quiet: true },
  { id: 'ran', label: '실행', group: 'uses', from: ['Person'], to: ['Agent'], card: 'N:M', source: 'execution_io(90일)', quiet: true },
  { id: 'servedBy', label: '서빙 주소', group: 'uses', from: ['LlmModel'], to: ['ModelServing'], card: 'N:M', source: 'llm_model_catalog.capabilities.base_url · 제공사 설정' },
  { id: 'readsServing', label: '서빙 주소 참조', group: 'uses', from: ['Workload'], to: ['ModelServing'], card: 'N:M', source: '서비스 코드의 서빙 주소 설정 키 · 모델 카탈로그 참조', quiet: true },
  { id: 'hostedBy', label: '실행 위치', group: 'structure', from: ['ModelServing'], to: ['Workload', 'InfraNode'], card: 'N:1', source: '모델 서빙 상태' },
  { id: 'answeredBy', label: '응답하는 서빙', group: 'structure', from: ['ModelServing'], to: ['ModelServing'], card: 'N:1', source: '모델 서빙 상태(포트별 적재 모델)' },
  { id: 'runsOn', label: '실행 서버', group: 'structure', from: ['Workload'], to: ['InfraNode'], card: 'N:M', source: '파드가 놓인 노드' },
  { id: 'hasGpu', label: 'GPU', group: 'structure', from: ['InfraNode'], to: ['Gpu'], card: '1:N', source: '시스템 상태 API' },
  { id: 'usesGpu', label: 'GPU 사용', group: 'uses', from: ['Workload'], to: ['Gpu'], card: 'N:M', source: '컨테이너의 GPU 요청' },
  { id: 'deployedAs', label: '실행 워크로드', group: 'structure', from: ['Sandbox'], to: ['Workload'], card: 'N:M', source: '러너 배포 · 사용자별 워커 파드' },
  { id: 'workerFor', label: '워커 주인', group: 'access', from: ['Workload'], to: ['Person'], card: 'N:1', source: '샌드박스 파드 재고(pod.owner)', quiet: true },
  { id: 'protects', label: '통신 제한 대상', group: 'governance', from: ['NetPolicy'], to: ['Workload'], card: 'N:M', source: '네트워크 정책의 파드 선택' },
  { id: 'routesIn', label: '진입 대상', group: 'access', from: ['NetEntry'], to: ['Workload'], card: 'N:M', source: 'VirtualService 경로 · NodePort Service 선택' },
  { id: 'mounts', label: '저장소 사용', group: 'uses', from: ['Workload'], to: ['Volume'], card: 'N:M', source: '볼륨 마운트 · 서비스 설정의 저장소 주소', quiet: true },
  { id: 'managedBy', label: '배포 앱', group: 'governance', from: ['Workload'], to: ['DeployApp'], card: 'N:1', source: '배포 도구의 관리 자원', quiet: true },
  { id: 'runsAs', label: '워크로드', group: 'structure', from: ['PlatformService'], to: ['Workload'], card: 'N:M', source: '서비스 이름 = 워크로드 이름' },
  { id: 'errorIn', label: '오류 난 에이전트', group: 'uses', from: ['ErrorGroup'], to: ['Agent'], card: 'N:M', source: '로그 metadata.workflow_id' },
  { id: 'raisedBy', label: '오류 낸 워크로드', group: 'uses', from: ['ErrorGroup'], to: ['Workload'], card: 'N:M', source: '로그의 함수 이름 → 설치 가지에서 그 함수를 정의 · 기록하는 제품 저장소(scan-errors) → 그 저장소 이미지를 돌리는 워크로드' },
  { id: 'alertOn', label: '알림 대상', group: 'governance', from: ['AlertIncident'], to: ['Person', 'Agent'], card: 'N:1', source: '알림 대상 · 워크플로' },
  { id: 'actedBy', label: '한 사람', group: 'evidence', from: ['Activity'], to: ['Person'], card: 'N:1', source: '전체 로그의 행위자(사용자 아이디 · 이름)' },
  { id: 'actedOn', label: '활동 대상', group: 'evidence', from: ['Activity'], to: ['Agent', 'Person', 'Role', 'Setting', 'ApprovalRequest'], card: 'N:M', source: '전체 로그의 대상(경보 대상 · 워크플로 · 감사 대상 · 결재 문서)' },
  { id: 'refersTo', label: '가리키는 항목', group: 'uses', from: [], to: ['Agent', 'Person'], card: 'N:M', source: '제품 화면 목록 줄의 에이전트 · 사용자 id', quiet: true },
  { id: 'gap', label: '보완 항목', group: 'gap', from: ['*'], to: ['*'], card: '규칙이 만듦', source: '규칙 판정' },
];

export const LT = Object.fromEntries(LINK_TYPES.map((l) => [l.id, l])) as Record<string, LinkType>;

/** 실데이터에서 생긴 종류: 따로 옮기는 어댑터가 없는 제품 관리 화면의 목록 줄(화면 계약의 표 · 목록 API). 데이터와 함께 온다. */
export interface DynamicType {
  id: string;
  label: string;
  group: Group;
  /** 타입 계층의 상위 분류 */
  parent: string;
  desc: string;
  source: string;
  props: PropDef[];
}

/** 실데이터에서 생긴 종류를 스키마에 더한다(같은 id 는 한 번만). 동기화 · 화면 · 검색 그래프가 같은 정의를 쓴다. */
/** 스키마에 처음부터 있는 종류(화면 목록처럼 실행 중에 등록한 종류와 구분) */
export const BASE_TYPE_IDS: ReadonlySet<string> = new Set(OBJECT_TYPES.map((t) => t.id));

export function registerTypes(defs: DynamicType[] = []): void {
  for (const d of defs) {
    if (OT[d.id]) continue;
    // 화면 목록 줄은 id 칸이 다른 항목을 가리킬 때만 잇는다(혼자 있어도 정상)
    const t: ObjectType = { id: d.id, label: d.label, apiName: d.id, group: d.group, badge: d.label.slice(0, 2), color: '#64748b', source: d.source, desc: d.desc, props: d.props, standalone: true };
    OBJECT_TYPES.push(t);
    OT[d.id] = t;
    TYPE_PARENT[d.id] = d.parent;
    if (!LT.refersTo.from.includes(d.id)) LT.refersTo.from.push(d.id);
  }
}

export const LINK_COLOR: Record<LinkGroup, string> = {
  structure: '#a78bfa',
  access: '#db2777',
  uses: '#94a3b8',
  governance: '#e11d48',
  evidence: '#64748b',
  gap: '#e43c3c',
};

/**
 * 액션 타입: 오브젝트의 속성을 바꾸는 행위와, 그 행위에 걸리는 결재.
 * 지금 XGEN 의 통제(current)와 기준안이 요구하는 수준(baseline)을 함께 적는다. 중지 · 공유 해제 · 키 재발급 · 삭제는 결재 대상이 아니다.
 */
export interface ActionType {
  key: string;
  label: string;
  target: string;
  effect: string;
  current: string;
  baseline: string;
}

export const ACTION_TYPES: ActionType[] = [
  { key: 'agent.deploy', label: '에이전트 배포', target: 'Agent', effect: 'stage: 개발 중 → 결재 진행 중 → 배포됨', current: '결재 엔진(결재선 · 양식 · 평가지)', baseline: '결재 필수 · 결재선 고정 · 위험도 평가지가 있는 결재선' },
  { key: 'agent.redeploy', label: '에이전트 재배포', target: 'Agent', effect: '발행 버전 교체', current: '결재 엔진', baseline: '결재 필수 · 결재선 고정' },
  { key: 'agent.share', label: '에이전트 공유', target: 'Agent', effect: 'shared: 꺼짐 → 켜짐', current: '결재 엔진(넓히는 경우만) + 공유 정책', baseline: '결재 필수 · 공유는 배포 결재를 따름' },
  { key: 'agent.resources', label: '자원 용량 변경', target: 'AgentSandbox · Workspace', effect: 'quotaMB 변경(늘리기 · 줄이기 · 기본값으로)', current: '결재 엔진(결재 필수가 꺼져 있으면 즉시 적용, 정책을 읽지 못한 경우 결재 없이 적용)', baseline: '결재 필수 · 결재선 고정' },
  { key: 'agent.freeze', label: '고정', target: 'Agent', effect: '고정본 생성 · 원본 유지 · 사본 주인은 실행한 사용자', current: '결재 없음(소유자 또는 슈퍼유저, 운영 이력 기록 실패 추정)', baseline: '원본 주인이 아닌 경우 결재(제품 보강)' },
  { key: 'agent.duplicate', label: '복제', target: 'Agent', effect: '편집 가능한 새 원본 · 기억 · 도구 · 작업 파일 복사', current: '결재 없음 · 기록 없음', baseline: '원본 주인이 아닌 경우 결재(제품 보강)' },
  { key: 'db.create', label: 'DB 연결 생성', target: 'DbConnection', effect: '연결 활성', current: '결재 엔진', baseline: '결재 필수 · 결재선 고정' },
  { key: 'db.share', label: 'DB 연결 공유', target: 'DbConnection', effect: '공유 범위 확대', current: '결재 엔진', baseline: '결재 필수 · 결재선 고정' },
  { key: 'db.write', label: 'DB 쓰기', target: 'DbConnection', effect: '쓰기 실행', current: '쓰기 경로 없음(연결 브로커는 읽기 전용만 엶)', baseline: '결재 필수(쓰기 경로가 생기는 경우)' },
  { key: 'toolperm.exception', label: '워크플로 예외 부여', target: 'ToolException', effect: '막힌 묶음을 사용자 · 워크플로 · 버전 · 기간으로 엶', current: '결재 없음(역할 관리 권한 관리자가 바로 부여하고 기록)', baseline: '결재 필수(제품 보강) · 대상 자원 주인 결재(DB 항목이면 DB 연결 주인도), 요청자 제외, 남는 결재자가 없으면 운영 관리자' },
  { key: 'toolperm.policy', label: '도구 권한 완화', target: 'Setting · Role', effect: '판정 끄기 · 적용 방식 낮추기 · 허용 묶음 넓히기 · 회사 상한 열기', current: '결재 없음(역할 관리 권한으로 바로 적용)', baseline: '결재 필수(제품 보강) · 강화는 즉시 적용' },
  { key: 'collection.create', label: '지식 컬렉션 생성', target: 'Collection', effect: '컬렉션 생성', current: '결재 엔진', baseline: '결재 필수 · 결재선 고정' },
  { key: 'collection.upload', label: '지식 문서 업로드', target: 'Collection', effect: '검색 대상 추가', current: '결재 엔진', baseline: '결재 필수 · 결재선 고정' },
  { key: 'collection.update', label: '지식 문서 갱신', target: 'Collection', effect: '검색 대상 문서 교체', current: '결재 엔진', baseline: '결재 필수 · 결재선 고정' },
  { key: 'filestore.upload', label: '파일 저장소 업로드', target: 'FileStore', effect: '업로드 요청 → 승인 뒤 파일로 저장(에이전트 결과물 저장은 이 결재를 지나지 않음)', current: '결재 엔진', baseline: '강화 선택(파일 업로드 결재): 결재 필수 · 결재선 고정' },
  { key: 'filestore.embed', label: '파일 저장소 임베딩', target: 'FileStore', effect: '저장된 파일을 검색 대상으로 임베딩', current: '결재 엔진', baseline: '강화 선택(파일 업로드 결재): 결재 필수 · 결재선 고정' },
  { key: 'tool.publish', label: '도구 게시', target: 'AgentTool', effect: '게시물은 먼저 만들고 목록 노출만 승인 뒤', current: '결재 엔진(정책을 읽지 못한 경우 결재 필수로 둠)', baseline: '결재 필수 · 결재선 고정' },
  { key: 'api.register', label: 'API 도구 등록', target: 'ApiTool', effect: '도구 사용 가능', current: '결재 없음', baseline: '결재 필수(제품 보강)' },
  { key: 'mcp.connect', label: 'MCP 연결', target: 'McpServer', effect: '에이전트에 도구 추가', current: '결재 없음(카탈로그 게시만)', baseline: '결재 필수(제품 보강) · 도구별 읽기 · 쓰기 분류 확인' },
  { key: 'ssh.register', label: 'SSH 서버 등록', target: 'SshServer', effect: '접속 대상 서버 추가', current: '결재 없음(사용자 개인 설정)', baseline: '관리자 등록 · 결재 필수(제품 보강)' },
  { key: 'job.create', label: '예약 작업 등록', target: 'Schedule', effect: '스케줄러 등록 · 활성', current: '결재 없음', baseline: '결재 필수(제품 보강)' },
  { key: 'app.share', label: '앱 공유', target: 'AgentApp', effect: '공유 범위를 넓히는 경우 승인 뒤 링크 생성(상신 시점 공유 상태와 다르면 승인해도 반영하지 않음), 좁히기 · 중지 · 링크 교체는 즉시', current: '결재 엔진(넓히는 경우만)', baseline: '결재 필수 · 결재선 고정' },
  { key: 'app.api_deploy', label: '앱 API 배포', target: 'AgentApp', effect: 'API 단계: API 없음 → 결재 진행 중(요청 시 봉인) → 열림, 반려된 버전 번호는 다시 쓰지 않음', current: '결재 엔진', baseline: '결재 필수 · 결재선 고정' },
  { key: 'app.api_redeploy', label: '앱 API 재배포', target: 'AgentApp', effect: '열린 버전 교체, 승인 전까지 이전 버전 응답', current: '결재 엔진', baseline: '결재 필수 · 결재선 고정' },
  { key: 'app.server_deploy', label: '앱 서버 배포', target: 'AgentApp', effect: '앱 서버 기동', current: '결재 엔진 + 슈퍼유저 배포', baseline: '결재 필수 · 결재선 고정' },
  { key: 'app.server_redeploy', label: '앱 서버 재배포', target: 'AgentApp', effect: '고정한 소스 버전 교체', current: '결재 엔진 + 슈퍼유저 배포', baseline: '결재 필수 · 결재선 고정' },
  { key: 'resource.policy', label: '자원 기본 한도 변경', target: 'ResourceKind', effect: '작업 공간 · 샌드박스의 기본 한도와 사용자 최대 변경', current: '결재 없음(admin.agentflow-manage:write, 저장 즉시 모든 에이전트에 적용)', baseline: '결재 필수(제품 보강)' },
  { key: 'resource.purge', label: '자원 삭제 · 초기화', target: 'ResourceKind', effect: '워커 파드 · 샌드박스 · 보관본 · 작업 공간 · 기억 삭제, 버전 회수, 세션 종료', current: '결재 없음(주인의 샌드박스 비우기 · 기억 초기화, 관리자의 삭제 · 회수 · 세션 종료. 프로세스 로그만)', baseline: '강화 선택(자원 변경 결재): 결재 필수(제품 보강)' },
  { key: 'package.install', label: '패키지 설치', target: 'ResourceKind · AgentTool', effect: '파이썬 환경 · 즉석 설치 · 시스템 패키지 추가', current: '결재 없음(에이전트가 실행 중 설치, 허용 목록 없음)', baseline: '강화 선택(자원 변경 결재): 결재 필수(제품 보강)' },
  { key: 'tool.register', label: '만든 도구 · 공용 도구 등록', target: 'ResourceKind · AgentTool', effect: '에이전트가 만든 도구를 등록하거나 사용자의 모든 에이전트에 공용으로 승격', current: '결재 없음(스토어 게시만 결재)', baseline: '결재 필수(제품 보강)' },
  { key: 'chat.share', label: '대화 공유', target: 'ResourceKind', effect: '대화의 한 시점을 링크로 공개(XGEN 사용자 또는 누구나)', current: '결재 없음(대화 주인이 범위 선택)', baseline: '강화 선택(공유 범위 제한): 결재 필수(제품 보강)' },
  { key: 'model.change', label: '모델 · LLM 키 등록 변경', target: 'LlmModel · ResourceKind', effect: '모델 카탈로그 · 허용 역할 · LLM 키 · CLI 계정 변경', current: '결재 없음(admin.setting-llm:manage, 감사 로그만)', baseline: '강화 선택(모델 통제 강화): 결재 필수(제품 보강)' },
  { key: 'quota.policy', label: '토큰 한도 정책 변경', target: 'TokenQuotaPolicy · TokenDepth', effect: '한도 · 기간 · 범위 · 초과한 경우 · 활성 변경', current: '결재 없음(admin.user-token-policy:manage, 저장 즉시 적용)', baseline: '결재 필수(제품 보강)' },
  { key: 'agent.store_publish', label: '에이전트 스토어 게시', target: 'ResourceKind', effect: '에이전트를 스토어 목록에 게시', current: '결재 없음', baseline: '결재 필수(제품 보강)' },
  { key: 'env.promote', label: '운영 환경 반입', target: 'ResourceKind', effect: '승인된 에이전트 · 앱 · MCP · 도구 · API 도구를 운영 환경에 반입', current: '반입 기능 없음', baseline: '강화 선택(운영 반입 통제): 결재 필수(제품 보강)' },
  { key: 'config.change', label: '운영 설정 · 배포 값 변경', target: 'ResourceKind · Setting', effect: '자원의 한도와 동작을 정하는 운영 설정 · 배포 값 변경', current: '결재 없음(관리자 설정 권한 또는 배포 저장소 변경)', baseline: '결재 필수(제품 보강)' },
  { key: 'agent.self_change', label: '에이전트 자기 변경 · 에이전트 만들기', target: 'ResourceKind · AgentTool', effect: '에이전트가 자기 정의를 변경하거나 새 에이전트 생성', current: '결재 없음(하루 생성 한도만)', baseline: '결재 필수(제품 보강)' },
  { key: 'device.link', label: '기기 연결', target: 'ResourceKind · AgentTool', effect: '사용자 PC 를 연결해 폴더와 도구를 에이전트에 공개', current: '결재 없음(본인 연결)', baseline: '결재 필수(제품 보강)' },
  { key: 'app.create', label: '앱 만들기 · 실행', target: 'ResourceKind · AgentTool', effect: '에이전트가 앱을 만들고 서버 코드를 실행', current: '결재 없음(공유 · API 배포만 결재)', baseline: '결재 필수(제품 보강)' },
  { key: 'control.policy', label: '통제 정책 변경', target: 'ControlPolicy', effect: '개인정보 · 금칙어 · 가드레일의 사용 중지 · 적용 지점 축소 · 실패한 경우 통과', current: '결재 없음(통제 정책 관리 권한으로 바로 적용)', baseline: '결재 필수(제품 보강) · 강화는 즉시 적용' },
  { key: 'teams.invite', label: 'Teams 방 에이전트 등록', target: 'ResourceKind', effect: '방 구성원 누구나 그 에이전트를 실행', current: '결재 없음(방장이 등록)', baseline: '결재 필수(제품 보강)' },
];

export function propLabel(typeId: string, key: string) {
  return OT[typeId]?.props.find((p) => p.key === key)?.label ?? key;
}

/** 운영 정책(설치 파일의 policy 칸, 없으면 이 기본값). caseFromSnapshot 이 그 설치의 값으로 바꾼다 */
export const POLICY = { nearPct: 85, superuserShare: 20, superuserMin: 5, approvalWaitDays: 30 };
/** 한도 임박 기준(%): 운영 정책 값. 제품이 한도 상태를 알려 주면 그 상태가 먼저다(usageState) */
export let NEAR_PCT = POLICY.nearPct;
export function setPolicy(p: Partial<typeof POLICY> | undefined): void {
  Object.entries(p ?? {}).forEach(([k, v]) => { if (k in POLICY && typeof v === 'number' && Number.isFinite(v)) (POLICY as Record<string, number>)[k] = v; });
  NEAR_PCT = POLICY.nearPct;
}

export type UsageState = 'over' | 'near' | 'ok' | 'unlimited' | 'unknown';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 사용률(%). 한도가 0(제한 없음)이거나 한도 · 사용량 중 하나가 없으면 null. */
export function usagePct(o: { props: Record<string, unknown> }): number | null {
  const quota = num(o.props.quotaMB);
  const used = num(o.props.usedMB);
  if (quota === null || used === null || quota <= 0) return null;
  return Math.floor((used / quota) * 100);
}

/** 샌드박스 · 작업 공간의 한도 상태. */
export function usageState(o: { props: Record<string, unknown> }): UsageState {
  // 제품이 계산한 한도 상태가 있으면 그것(제품의 임박 기준을 따른다)
  const st = o.props.limitState;
  if (st === 'over' || st === 'near' || st === 'ok' || st === 'unlimited') return st;
  if (o.props.quotaMB === 0) return 'unlimited';
  if (num(o.props.usedMB) === null) return 'unknown';
  const pct = usagePct(o);
  if (pct === null) return 'unknown';
  if (pct >= 100) return 'over';
  return pct >= NEAR_PCT ? 'near' : 'ok';
}

/** 용량 표기: 1,024MB 이상은 GB(소수 한 자리), 값이 없으면 「-」. */
export function fmtMB(mb: unknown): string {
  const n = mb === null || mb === undefined || mb === '' ? NaN : Number(mb);
  if (!Number.isFinite(n)) return '-';
  return n >= 1024 ? `${(n / 1024).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB` : `${n.toLocaleString('ko-KR')} MB`;
}

/** 토큰 수 표기: 쉼표 숫자, 값이 없으면 「-」. */
export function fmtTokens(n: unknown): string {
  const v = n === null || n === undefined || n === '' ? NaN : Number(n);
  return Number.isFinite(v) ? v.toLocaleString('ko-KR') : '-';
}

// 종류 → 그 종류의 관리 화면(설치의 화면 계약에서 찾은 대표 화면 menus[].primary). caseFromSnapshot 이 등록한다.
// 규칙의 조치 위치는 메뉴 이름 대신 이것으로 정한다(그 설치에 그 종류의 화면이 없으면 빈 칸)
const TYPE_PLACE = new Map<string, string>();
export function registerPlaces(menus: { menu: string; primary?: string[] }[]): void {
  TYPE_PLACE.clear();
  menus.forEach((m) => (m.primary ?? []).forEach((t) => { if (!TYPE_PLACE.has(t)) TYPE_PLACE.set(t, m.menu); }));
}
export const placeOfType = (type: string): string => TYPE_PLACE.get(type) ?? '';

// 운영 설정 값의 이름표 · 단위: 설치의 설정 카탈로그(선택지 · 이름표)와 제품 사실이 적은 선택지 · 단위를 설정 키마다 모은다.
// 키마다 손으로 적은 표는 두지 않는다(caseFromSnapshot 이 그 설치의 설정으로 등록한다)
interface SettingMeta { options: Record<string, string>; unit?: string; zero?: string }
const SETTING_META = new Map<string, SettingMeta>();
export function registerSettings(objects: { type: string; props: Record<string, unknown> }[]): void {
  SETTING_META.clear();
  objects.forEach((o) => {
    const key = o.props.key;
    if (o.type !== 'Setting' || typeof key !== 'string') return;
    const vs = Array.isArray(o.props.optionValues) ? (o.props.optionValues as string[]) : [];
    const ls = Array.isArray(o.props.optionLabels) ? (o.props.optionLabels as string[]) : [];
    const options = Object.fromEntries(vs.map((v, i) => [v, ls[i] || v]));
    SETTING_META.set(key, { options, unit: typeof o.props.unit === 'string' ? o.props.unit : undefined, zero: typeof o.props.zero === 'string' ? o.props.zero : undefined });
  });
}
// 키 이름 끝의 단위(설정 이름 짓는 관례): 초 · 분 · 일 · GB · MB · USD
const SUFFIX_UNIT: [RegExp, string][] = [[/_S$|_SEC(ONDS)?$/, '초'], [/_MIN(UTES)?$/, '분'], [/_DAYS?$/, '일'], [/_GB$/, ' GB'], [/_USD$/, ' USD'], [/_RPM$/, '회/분']];
// 값 낱말 중 어느 설정에나 같은 뜻인 것
const PLAIN: Record<string, string> = { '': '비어 있음', true: '켜짐', false: '꺼짐', on: '켜짐', off: '꺼짐', set: '설정됨', unknown: '확인 안 됨' };
const isResourceMB = (key: string) => /_MB$/.test(key);

/** 운영 설정 값의 화면 표기. key 를 넘기면 그 설정 키의 표기(단위 · 값 이름)를 먼저 본다. */
export function fmtSetting(v: unknown, key?: string): string {
  const s = String(v ?? '');
  const meta = key ? SETTING_META.get(key) : undefined;
  if (meta?.options[s]) return meta.options[s];
  const n = s.trim() === '' ? NaN : Number(s);
  if (key && Number.isFinite(n)) {
    if (n === 0 && meta?.zero) return meta.zero;
    if (isResourceMB(key)) return n === 0 ? '제한 없음' : fmtMB(n);
    const unit = meta?.unit ?? SUFFIX_UNIT.find(([re]) => re.test(key))?.[1];
    if (unit) return `${n.toLocaleString('ko-KR')}${unit}`;
  }
  return PLAIN[s] ?? s;
}

// 0 이 「제한 없음」을 뜻하는 용량 속성
const ZERO_UNLIMITED = new Set(['quotaMB', 'fromMB', 'toMB']);

/** 속성 값의 화면 표기. obj 를 넘기면 운영 설정 값을 그 설정 키의 표기로 보여 준다. */
export function fmtValue(typeId: string, key: string, v: unknown, obj?: { props: Record<string, unknown> }): string {
  if (typeId === 'Setting' && key === 'value') return fmtSetting(v, typeof obj?.props.key === 'string' ? obj.props.key : undefined);
  const def = OT[typeId]?.props.find((p) => p.key === key);
  if (v === undefined || v === null || v === '') return '-';
  if (typeof v === 'boolean') return v ? '예' : '아니요';
  if (Array.isArray(v)) return v.map((x) => def?.options?.[x as string] ?? String(x)).join(' · ') || '-';
  if (def?.options && typeof v === 'string') return def.options[v] ?? v;
  if (typeof v === 'number') {
    if (def?.type === 'int' && key.endsWith('MB')) return v === 0 && ZERO_UNLIMITED.has(key) ? '제한 없음' : fmtMB(v);
    if (typeId === 'Agent' && key === 'contextWindow' && v === 0) return '자동';
    return v.toLocaleString('ko-KR');
  }
  return String(v);
}
