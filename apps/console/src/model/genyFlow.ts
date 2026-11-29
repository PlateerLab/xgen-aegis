// develop 코드 기준으로 Agent Geny 한 턴이 도는 순서와 통제 지점.
// 2026-11-26 에 아래 버전의 코드를 직접 읽어 정리했다. ref 는 저장소 약칭:경로:줄.
//   wf = xgen-workflow(develop b5c77e2), core = xgen-core(develop ab6bf8c), sbx = xgen-workflow-sandbox(develop 424db07)
//   rt = xgen-agent-runtime v4.110.2, rsi = xgen-agent-runtime-rsi v0.12.1, mem = xgen-agent-memory v1.11.1, sdk = xgen-sdk v2.26.0 (GitHub PlateerLab)

import { fmtSetting, fmtValue } from './schema';
import { coverage } from './tokenJudge';
import type { Val, World } from './world';

export type ControlKind = 'identity' | 'approval' | 'toolperm' | 'content' | 'isolation' | 'budget' | 'record';
export type CtrlState = 'on' | 'off' | 'config' | 'none';

export const CONTROL_KIND: Record<ControlKind, { label: string }> = {
  identity: { label: '신원 · 접근' },
  approval: { label: '결재 · 발행본' },
  toolperm: { label: '도구 권한' },
  content: { label: '내용 통제' },
  isolation: { label: '격리 · 전송' },
  budget: { label: '사용량 · 한도' },
  record: { label: '기록' },
};

/** current: 이 통제 지점의 지금 값(적용한 수준이 반영된 데이터에서 읽음). */
export interface Control { kind: ControlKind; text: string; state: CtrlState; ref?: string; current?: (w: World) => string }
export interface FlowStep { no: number; title: string; where: string; what: string; controls: Control[]; types?: string[] }

const has = (v: Val | undefined, x: string) => Array.isArray(v) && v.includes(x);
const POLICY_ORDER = ['pii', 'forbidden'];

/** 개인정보 · 금칙어 중 켜져 있고 채팅 입력 자리에 적용된 것. */
function chatInputCurrent(w: World): string {
  const on = w.ofType('ControlPolicy')
    .filter((p) => POLICY_ORDER.includes(String(p.props.policyType)) && p.props.enabled === true && has(p.props.points, 'chat_input'))
    .map((p) => String(p.props.policyType));
  const names = POLICY_ORDER.filter((t) => on.includes(t)).map((t) => fmtValue('ControlPolicy', 'policyType', t));
  return names.length ? `${names.join(' · ')} 켜짐` : '꺼짐';
}

/** 개인정보 통제가 모델 입력 자리에 적용되어 있는가. */
function modelInputCurrent(w: World): string {
  return w.ofType('ControlPolicy').some((p) => p.props.policyType === 'pii' && p.props.enabled === true && has(p.props.points, 'model_input')) ? '켜짐' : '꺼짐';
}

const settingCurrent = (key: string) => (w: World) => fmtSetting(w.setting(key)?.props.value, key);

/** 모든 모델 층에서 어느 활성 정책에도 지배되지 않는 사용자 수. */
const uncoveredCurrent = (w: World) => (w.ofType('TokenDepth').length ? `한도 밖 사용자 ${coverage(w).uncovered.length.toLocaleString('ko-KR')}명` : '-');

export const SOURCES = [
  { repo: 'xgen-workflow', host: '제품 저장소', version: 'develop b5c77e2', role: 'Geny 노드 · 실행 게이트 · 런타임 호스트(도구 조립 · 판정 · 통제 정책 · 샌드박스 연결)' },
  { repo: 'xgen-core', host: '제품 저장소', version: 'develop ab6bf8c', role: '운영 설정 · 결재 기록 · 거버넌스 감사 표' },
  { repo: 'xgen-workflow-sandbox', host: '제품 저장소', version: 'develop 424db07', role: '파일 · 셸 · 만든 도구가 실행되는 샌드박스 러너' },
  { repo: 'xgen-agent-runtime', host: 'GitHub PlateerLab', version: 'v4.110.2', role: '턴 루프 · 도구 라우터 · 권한 매트릭스 · 실행 전 승인 · 결과 필터 · 기억 공급' },
  { repo: 'xgen-agent-runtime-rsi', host: 'GitHub PlateerLab', version: 'v0.12.1', role: 'Agent Geny RSI 노드의 두 번째 런타임(자기 개선)' },
  { repo: 'xgen-agent-memory', host: 'GitHub PlateerLab', version: 'v1.11.1', role: '기억 검색 색인(SQLite)' },
  { repo: 'xgen-sdk', host: 'GitHub PlateerLab', version: 'v2.26.0', role: '결재 엔진 · 통제 정책 공용 모듈 · 공유 판정' },
];

export const FLOW: FlowStep[] = [
  {
    no: 1, title: '진입과 신원', where: 'wf controller/workflow/endpoints/execution.py',
    what: '캔버스 · 채팅, 기기 앱 대화(Dex · CLI · VS Code), 배포 링크 · API, 예약 작업, 하위 에이전트 호출 중 하나로 턴이 시작됩니다. 진입 경로에 따라 실행 신원과 실행 버전이 정해집니다.',
    controls: [
      { kind: 'identity', state: 'on', text: '캔버스 · 채팅은 로그인 필수입니다. 소유자 · 공유받은 사용자 · 감독 역할 · 슈퍼유저만 실행합니다.', ref: 'wf execution.py:363-391' },
      { kind: 'identity', state: 'on', text: '배포 링크 · API 는 배포 여부와 API 키를 먼저 확인합니다. 실행 신원은 배포 주인이고 방문자는 수행자로 따로 기록합니다. 호출자가 보낸 모델 · 키 · 주소 값은 삭제합니다.', ref: 'wf execution.py:279-355' },
      { kind: 'identity', state: 'config', text: '배포 대화 id: 게스트 대화는 서버가 발급한 세션(1시간)을 쓰고, API 키 연동은 호출자가 보낸 id 를 에이전트별로 그대로 씁니다.', ref: 'wf execution.py:300-322 · deploy_sessions.py:48-77' },
      { kind: 'identity', state: 'none', text: '예약 실행(등록자) · 앱 공유 링크 · 앱 API 키(주인)는 계정의 활성 여부를 확인하지 않습니다. 에이전트 배포 대화는 세션 발급 시 주인 계정을 확인합니다.', ref: '코드 판독(dev 미시험) · wf deploy_sessions.py:29-41' },
      { kind: 'content', state: 'on', text: 'API 키 없는 공개 배포는 도구 허용 목록을 적용하고 기억을 끕니다.', ref: 'wf service/deployment_policy.py:330-350' },
    ],
    types: ['Person', 'Agent', 'Exposure', 'ApprovalAction'],
  },
  {
    no: 2, title: '실행 게이트', where: 'wf controller/workflow/utils/execution_core.py',
    what: '그래프를 읽기 전에 채팅 입력 · 사용량 · 정지 여부를 확인하고, 배포 대화는 발행본으로 전환합니다.',
    controls: [
      { kind: 'content', state: 'config', text: '채팅 입력 차단(통제 정책 채팅 입력 자리). 판단하지 못하면 막습니다.', ref: 'wf execution_core.py:700-731', current: chatInputCurrent },
      { kind: 'budget', state: 'on', text: '사용자 토큰 한도는 모든 모델 층만 판정합니다. 지배 군은 사용자 → 역할(개별) → 역할(전체) → 모든 비 관리자 → 모든 사용자 순으로 하나만 적용되고, 판정에 실패한 경우 실행하지 않습니다.', ref: 'wf execution_core.py:823-874 · quota_resolution.py:161-194', current: uncoveredCurrent },
      { kind: 'identity', state: 'on', text: '관리자가 정지한 에이전트 확인. 판단하지 못하면 통과합니다.', ref: 'wf execution_core.py:877-911' },
      { kind: 'approval', state: 'on', text: '배포 대화는 발행본으로 전환합니다. 발행본이 없거나 조회에 실패한 경우 원본 정의로 답합니다.', ref: 'wf execution_core.py:925-931 · deploy_publish.py:510-603' },
      { kind: 'approval', state: 'none', text: '발행본은 승인 뒤 그 시점의 원본으로 만들어 결재가 본 정의와 다를 수 있습니다. 결재 요청에는 워크플로 id 와 이름만 담깁니다.', ref: 'wf deploy_approval.py:151 · deploy_publish.py:169-170' },
      { kind: 'approval', state: 'on', text: '고정본 · 배포본은 모델 · 프롬프트 · 도구 · 기억 · 작업 공간 · 실행 환경을 한 시점에 담은 사본입니다. 대화 기록 · 업로드 폴더 · 자격 증명은 담지 않습니다.', ref: 'wf freeze.py:457-503,571-600' },
    ],
    types: ['ControlPolicy', 'Agent', 'Setting'],
  },
  {
    no: 3, title: 'Geny 실행기와 공급 노드', where: 'wf editor/geny/executor.py',
    what: '에이전트에 연결된 DB · API · MCP · 문서 · 파일 노드를 도구로 준비합니다.',
    controls: [
      { kind: 'toolperm', state: 'off', text: '공급 노드마다 역할 도구 권한을 판정합니다. 막히면 그 노드만 제외하고 나머지 도구로 이어 갑니다. 판정에 필요한 값을 읽지 못한 경우 막기가 적용될 수 있으면 막고, 모두 기록만이면 위반으로 남깁니다. 신원 없음과 잠긴 묶음은 언제나 막습니다.', ref: 'wf executor.py:315-347 · service/tool_permission/store.py:42-44 · guard.py:96-124,141-159', current: settingCurrent('TOOL_PERMISSION') },
      { kind: 'identity', state: 'on', text: '공급 노드에 실행자 신원을 강제 적용합니다.', ref: 'wf editor/geny/identity.py:254-283' },
      { kind: 'identity', state: 'on', text: 'DB 연결은 자격 증명 브로커가 소유 · 공유 · 활성 · 읽기 전용을 확인하고 읽기 전용 연결만 엽니다.', ref: 'wf service/db_connections/credential_broker.py' },
    ],
    types: ['ToolBundle', 'DbConnection', 'ApiTool', 'McpServer', 'Collection'],
  },
  {
    no: 4, title: '턴 조립', where: 'wf editor/nodes/xgen/agent/agent_geny.py _execute_turn',
    what: '모델을 선택하고 한도를 확인한 뒤 배포 · 고정 턴 규칙과 통제 정책을 적용합니다.',
    controls: [
      { kind: 'toolperm', state: 'on', text: '모델은 역할별 허용 목록 안에서만 선택합니다. 배포 턴은 주인의 역할로 판정합니다.', ref: 'wf agent_geny.py:2213 · service/llm/active_selection.py:145-260' },
      { kind: 'budget', state: 'on', text: '모델별 토큰 한도는 이번 턴 모델이 정해진 뒤 그 모델 층을 따로 판정합니다. 대화에서 선택한 모델이 반영됩니다(고정본 · 배포 대화는 변경 불가).', ref: 'wf agent_geny.py:2223-2227 · conversation_model.py:1-25' },
      { kind: 'approval', state: 'on', text: '고정 · 게스트 턴 규칙: 기억 쓰기 · 기억 고정, 도구 만들기 · 삭제, 앱, 시스템 패키지, 셸 · 파일 쓰기 · 파이썬 환경, 에이전트 만들기, 작업 예약을 제외하고, 게스트 턴은 SSH 서버 목록도 제외합니다. 읽기 · 웹 조회 · 기억 읽기는 남습니다. 적용 중 오류가 나도 턴을 진행합니다.', ref: 'wf agent_geny.py:2284-2296 · server_host.py:68-92,1247-1260' },
      { kind: 'isolation', state: 'none', text: '고정 여부 조회가 실패하면 고정본이 아닌 것으로 30초 동안 판정해 도구 제외 · 기억 읽기 전용 · 대화별 샌드박스가 풀립니다.', ref: 'wf freeze.py:27,77-93 · server_host.py:219-228,421-425 · memory_vault.py:512-520' },
      { kind: 'content', state: 'config', text: '통제 정책 모델 입력 자리: 입력 · DB 기억 이력 · 컨텍스트 · 그래프 도구 결과를 가립니다. 판단하지 못하면 막습니다.', ref: 'wf agent_geny.py:2328 · sdk control_policy/settings.py:49-91', current: modelInputCurrent },
      { kind: 'content', state: 'none', text: '가드레일(Qwen3Guard)을 호출하지 않습니다. use_guarder 는 사용하지 않는 이전 값으로 처리합니다.', ref: 'wf editor/geny_bridge/legacy_ports.py:62' },
    ],
    types: ['LlmModel', 'ControlPolicy', 'Setting'],
  },
  {
    no: 5, title: '런타임 턴 시작', where: 'rt host/turn_executor.py run(host, **kwargs)',
    what: '런타임이 호스트에서 모델 · 도구 · 샌드박스 · 기억을 받아 파이프라인을 구성합니다(입력 → 컨텍스트 → 시스템 → API → 도구 → 반복 → 기억 → 응답).',
    controls: [
      { kind: 'toolperm', state: 'on', text: '도구는 그래프 도구 · 기기 도구 · 예약 도구 · 호스트 스킬 · 기본 도구 · 만든 도구 · 기억 도구 순으로 등록됩니다. 예약 턴에서는 JobSchedule 을 제외합니다.', ref: 'rt turn_executor.py:384-821' },
      { kind: 'toolperm', state: 'on', text: '숨은 도구 목록(ToolSearch)은 토큰 절약 수단이며 권한 경계가 아닙니다. 모든 호출은 라우터를 거칩니다.', ref: 'rt turn_executor.py:335-336' },
      { kind: 'approval', state: 'on', text: '자기 변경(WorkflowSelf)은 배포 · 게스트 · 고정 턴에서 막습니다. 도구 만들기 · 패키지 설치는 런타임 정책 밖이라 호스트가 제외합니다.', ref: 'rt host/_constants.py:189-212' },
      { kind: 'approval', state: 'none', text: '주인 · 쓰기 권한 사용자 턴의 WorkflowSelf 커밋은 공유 원본에 바로 저장되어 공유받은 사용자의 다음 턴부터 검토 없이 반영됩니다.', ref: 'wf workflow_self.py:1115-1150' },
      { kind: 'identity', state: 'on', text: '도구 보안 설정: 사용자 · 워크플로 · 대화 신원이 없으면 실패, 게스트는 승인 필요 도구 사용 불가, 승인 저장소(Redis, 120초, 판단하지 못하면 막음), 결과 필터 필수.', ref: 'wf server_host.py:747-902 · rt tools/base.py:233-241' },
      { kind: 'budget', state: 'config', text: '실행 예산: 턴 하나에 모델 호출 5,000회 · 도구 호출 20,000회 · 결과 1GiB, 유휴 600초 · 상한 43,200초입니다. 토큰 · 비용 한도는 0(무제한)으로 고정되어 있고 변경하는 설정이 없습니다.', ref: 'wf server_host.py:30-56,843-855 · budget.py:128', current: settingCurrent('EXECUTION_MAX_TOKENS') },
      { kind: 'content', state: 'on', text: '외부 결과 표식: MCP · 네트워크 · RAG · 사용자 파일 도구의 결과 앞에 「신뢰하지 않는 외부 데이터」 표식과 무결성 값을 붙이고, 상태를 바꾸려는 외부 결과는 보류합니다. 호스트가 모든 진입 경로(채팅 · 배포 · 예약 · 하위 에이전트)에서 켭니다.', ref: 'rt tools/routers.py:539-626 · wf server_host.py:899' },
    ],
    types: ['AgentTool', 'ToolBundle'],
  },
  {
    no: 6, title: '도구 호출', where: 'rt stages/s10_tool router → 호스트 감싸기',
    what: '모델이 선택한 도구가 권한 확인을 거쳐 실행됩니다.',
    controls: [
      { kind: 'toolperm', state: 'off', text: '런타임 권한 매트릭스는 기본 허용이고 규칙이 비어 있습니다.', ref: 'rt permission/matrix.py:59-172' },
      { kind: 'toolperm', state: 'off', text: '기본 도구 중 웹 · SSH · Atlassian · Google 은 역할 도구 권한 판정으로 감쌉니다. 판정을 적용하지 못한 기본 도구는 이 턴에서 제외하고, 제외하지 못한 경우 턴을 멈춥니다. 파일 · 셸 · 파싱 · 기억 · 만든 도구 · 앱 · 작업 · WorkflowSelf · 런타임 MCP 는 판정 밖입니다.', ref: 'wf server_host.py:1211-1229 · service/tool_permission/kinds.py:9-11 · tool_permission_wrap.py:37-67,124-159' },
      { kind: 'toolperm', state: 'none', text: '사용자 기기 도구(연결 폴더 파일 · 셸, 파일 이동, 커넥터 브라우저, 로컬 MCP)는 도구 권한 판정 밖입니다.', ref: 'wf user_pc.py:1-17 · tool_permission_wrap.py:72-83' },
      { kind: 'approval', state: 'none', text: '실행 전 사람 승인(mandatory_approval) 장치는 있지만 켠 도구가 0개이고 HITL 단계는 등록되지 않습니다. 승인자는 요청한 본인과 같은 주체여야 해 권한 분리가 없습니다.', ref: 'rt tools/base.py:69 · permission/approval.py:168,203-206' },
      { kind: 'approval', state: 'on', text: '앱 API 배포 도구(AppDeploy)는 앱 상태와 규격을 확인해 요청 글만 만듭니다. 봉인 · 키 발급 · 열기는 사용자가 확인 카드에서 누르는 경우에 일어나며 에이전트 주인과 슈퍼유저만 할 수 있습니다. 함께 편집 권한자와 고정본은 거절하고, 게스트 · 고정 턴에는 이 도구가 없습니다.', ref: 'wf app_tools.py:1151-1259 · agent_apps.py:2582-2611 · server_host.py:68-71' },
      { kind: 'isolation', state: 'on', text: '셸은 샌드박스에서만 실행되고 샌드박스가 없으면 거절합니다. 샌드박스는 실행 사용자 기준으로 나뉘고 고정본은 대화 단위로 나뉩니다.', ref: 'rt bash_tool.py:1238-1287 · wf sandbox_mount.py:409-445' },
      { kind: 'isolation', state: 'config', text: '러너 내부 토큰: 값이 있는 경우 러너 API 가 내부 토큰 헤더를 요구합니다. 빈 값인 경우 같은 파드의 앱 · 셸이 러너 API 를 인증 없이 호출할 수 있습니다.', ref: 'sbx app/main.py:40-58', current: settingCurrent('SANDBOX_INTERNAL_TOKEN') },
      { kind: 'budget', state: 'config', text: '샌드박스 한도: 한도를 넘으면 삭제 명령만 실행합니다. 한도를 읽지 못한 경우 배포 설정 값으로 진행합니다.', ref: 'sbx app/runner/quota_gate.py:68-82 · wf agent_resource_limits.py:8-10' },
      { kind: 'budget', state: 'config', text: '보관본: 턴 끝 · 유휴 주기 · 파드 회수 직전에 보관하고, 상한을 넘으면 보관을 건너뜁니다.', ref: 'sbx app/storage/snapshots.py:898-904' },
      { kind: 'isolation', state: 'none', text: '외부 통신: 웹 가져오기는 사설 IP 만 막고, 셸 송신은 통제하지 않습니다(샌드박스 네트워크 정책 칸은 읽지 않음, 송신 검토 단계 미등록).', ref: 'rt tools/sandbox.py:7,37 · s11_tool_review reviewers.py:385-436' },
      { kind: 'isolation', state: 'config', text: '메일 허용 도메인은 메일 발송 노드에만 적용되고 Geny 기본 도구 gmail_send 는 대상이 아닙니다.', ref: 'wf editor/nodes/xgen/tool/xgen_smtp.py:275-310', current: settingCurrent('SMTP_ALLOWED_DOMAINS') },
      { kind: 'isolation', state: 'config', text: 'SSH 는 샌드박스가 아니라 workflow 파드에서 접속합니다. 게스트 턴에는 서버 목록을 제공하지 않습니다.', ref: 'wf server_host.py:1247-1262' },
    ],
    types: ['ToolBundle', 'AgentTool', 'AgentApp', 'Sandbox', 'ToolException', 'Setting'],
  },
  {
    no: 7, title: '도구 결과', where: 'rt routers.py 결과 필터 → wf control_policy.py',
    what: '도구 결과가 대화와 이벤트에 들어가기 전에 가립니다.',
    controls: [
      { kind: 'content', state: 'config', text: '결과 필터(개인정보 · 금칙어)는 웹 · Atlassian · Google · MCP · 오디오 결과와 그래프 · 하위 에이전트 도구에만 적용합니다. 셸 · 파일 · SSH · 기기 · 기억 · 만든 도구 결과는 제외합니다.', ref: 'wf control_policy.py:9-14,600-770 · rt routers.py:565-667' },
      { kind: 'record', state: 'config', text: '도구 이벤트 가림은 입력만 가리고, 완료 이벤트에는 결과가 8000자까지 실립니다.', ref: 'rt executors.py:120-227' },
    ],
    types: ['ControlPolicy', 'PolicyEvent'],
  },
  {
    no: 8, title: '하위 에이전트', where: 'wf editor/nodes/xgen/tool/sub_agent.py',
    what: '다른 에이전트를 도구처럼 호출합니다. 신원은 런타임이 넘기지 않고 호스트가 정합니다.',
    controls: [
      { kind: 'identity', state: 'on', text: '부모의 실행자 신원을 강제 적용하고, 실행 권한을 다시 확인하고, 순환 호출을 거절합니다. 깊이는 3까지입니다.', ref: 'wf identity.py:150-163 · sub_agent.py:40,253-257' },
      { kind: 'identity', state: 'none', text: 'API 키 배포에서 호출한 하위 에이전트는 배포 주인 권한 · 전체 도구 · 원본 정의로 실행됩니다. 공개 배포는 하위 에이전트 노드를 막습니다.', ref: 'wf sub_agent.py:57-61 · deployment_policy.py:62-72' },
      { kind: 'toolperm', state: 'off', text: '하위 에이전트 호출은 「다른 워크플로 실행」 묶음으로 노드를 불러오는 시점에 한 번만 판정합니다.', ref: 'wf executor.py:319' },
    ],
    types: ['Agent', 'ToolBundle', 'Setting'],
  },
  {
    no: 9, title: '기억', where: 'rt memory · host/distill.py · mem engine.py',
    what: '턴 시작 전에 기억을 불러오고, 턴이 끝나면 기록 · 요약합니다.',
    controls: [
      { kind: 'content', state: 'none', text: '기억은 사용자가 아니라 에이전트(워크플로) 단위입니다. 쓰기에 개인정보 필터가 없고 보관 기한이 없습니다(삭제만 가능).', ref: 'rt turn_executor.py:631-654 · memory_tools.py:182-240 · mem engine.py:594-640' },
      { kind: 'content', state: 'on', text: '배포 · 고정 턴은 기억 쓰기 · 기억 고정(memory_pin)을 제외하고, 공개 배포는 기억을 끕니다.', ref: 'wf server_host.py:68-92,672-719' },
    ],
    types: ['AgentTool', 'Setting'],
  },
  {
    no: 10, title: '예약 작업', where: 'wf editor/geny_bridge/agent_jobs.py · service/schedule',
    what: '사용자 없이 정해진 시각에 실행됩니다.',
    controls: [
      { kind: 'identity', state: 'on', text: '작업을 만든 턴의 실행자 신원으로 실행됩니다(공유받은 사용자가 만든 경우 그 사용자). 실행마다 실행 권한을 다시 확인합니다.', ref: 'wf agent_jobs.py:196-199,563-575 · scheduler_service.py:1013-1031' },
      { kind: 'identity', state: 'none', text: '예약 실행은 등록자 계정의 활성 여부를 확인하지 않습니다.', ref: '코드 판독(dev 미시험)' },
      { kind: 'approval', state: 'none', text: '에이전트 원본(라이브) 정의로 실행됩니다. 셸 · 쓰기 · 도구 만들기가 그대로 있고 JobSchedule 만 제외합니다.', ref: 'wf server_host.py:1153-1160' },
      { kind: 'toolperm', state: 'none', text: '도구 · 스크립트 종류의 예약은 모델을 거치지 않고 샌드박스에서 바로 실행되어 사용량 · 정지 확인 · 통제 정책 · 도구 권한을 모두 건너뜁니다.', ref: 'wf service/schedule/workflow_executor.py:50-67 · job_exec.py:85-200' },
    ],
    types: ['Schedule'],
  },
  {
    no: 11, title: '종료와 기록', where: 'wf agent_geny.py _wrap_turn_stream · execution_core.py',
    what: '응답을 반환하고 기록을 남깁니다.',
    controls: [
      { kind: 'record', state: 'on', text: '도구 구간 · 사용량 · 오류를 트레이스에 남기고 실행 입출력을 저장합니다. 배포는 배포 사용량으로 집계하고 수행자와 주인을 함께 기록합니다.', ref: 'wf agent_geny.py:2394-2499 · execution_core.py:2060-2196' },
      { kind: 'record', state: 'config', text: '도구 권한 판정 기록, 통제 정책 이벤트(원문은 암호화 증거). 기록에 실패해도 실행은 막지 않습니다.', ref: 'wf service/tool_permission/guard.py:58-90 · sdk control_policy/events.py:164-205 · guard.py:11,91-93' },
      { kind: 'record', state: 'none', text: 'RSI 턴 녹화: 대화 원문을 에이전트당 60개까지 녹화하고, 에이전트를 삭제해도 RSI 표 다섯 개가 남습니다. 고정 · 게스트 턴의 녹화 여부는 런타임 코드로 확인되지 않았습니다.', ref: 'wf server_host.py:245-256 · rsi_evolution.py:42-44 · freeze.py:680-697' },
      { kind: 'approval', state: 'on', text: '고정 턴은 발행하지 않습니다.', ref: 'wf server_host.py:1264-1312' },
    ],
    types: ['ToolDecision', 'PolicyEvent', 'ApprovalRequest'],
  },
  {
    no: 12, title: 'RSI 런타임(Agent Geny RSI 노드)', where: 'rsi turn_executor.py · kernel · consolidate',
    what: '같은 실행 계약의 두 번째 런타임입니다. 런타임 4.90.0 을 바탕으로 합니다.',
    controls: [
      { kind: 'identity', state: 'none', text: '실행 전 승인 · 결과 필터 필수 · 실행 예산 · 이벤트 가림 설정이 없고, 결과 필터는 실패한 경우 통과합니다.', ref: 'rsi assembly.py:176-190' },
      { kind: 'isolation', state: 'none', text: '샌드박스가 없으면 셸이 서버 파드에서 경고만 남기고 실행됩니다.', ref: 'rsi base/tools/built_in/bash_tool.py:1157,1195-1210' },
      { kind: 'approval', state: 'none', text: '턴 뒤 요령 변경안이 점수로 자동 채택되어 다음 턴부터 적용되고, 끄는 스위치는 없습니다. 공유 원본인 경우 공유 사용자에게도 다음 턴부터 반영됩니다. 정리는 고정 턴만 건너뛰므로 발행본이 없어 원본이 응답하는 동안에는 게스트 · API 키 턴의 신호로도 채택됩니다.', ref: 'rsi consolidate/consolidator.py:501-546 · docs/design/35-risks-safety-governance.md · wf rsi_evolution.py:611-700 · server_host.py:254-256' },
      { kind: 'approval', state: 'on', text: '자동 개선이 바꾸는 것은 요령(지시 블록 · 압축 · 완료 점검 · 반복 정지 · 도구 노출 시점 · 절차 문서 · 구성요소 켜기)뿐입니다. 권한 확인 · 샌드박스 · 사용량 기록 · 사용자 거부 처리 · 고정본 쓰기 차단 · 모델 · 자격 증명 · 노드 설정 · 기억 · 판정 모델은 바뀌지 않으며, 요령 파일(.xgr)은 에이전트가 쓸 수 없습니다.', ref: '문서 x1901101094 · wf geny_workspace_internal.py:345-348 · editor/nodes/xgen/file_system/filestore_copy.py:127' },
      { kind: 'record', state: 'on', text: '채택 · 거절 근거와 버전 계보가 남고 [하네스] 탭에서 되돌립니다. 자기 에이전트의 고정 · 복제는 계보를 복사하고, 고정본은 정리하지 않으며(고정 여부 조회가 실패하면 30초 동안 이 제외도 풀림), 기억은 되돌리지 않고, 전사 보기는 없습니다.', ref: 'wf rsi_evolution.py:1-21,246-310,619 · agent_clone.py:20,317' },
      { kind: 'budget', state: 'config', text: '정리는 주인 모델 · 키로 실행됩니다. 주인 토큰 한도를 넘으면 건너뛰고, 한도 판정이 실패하거나 주인을 찾지 못한 경우 통과하며, 관리자가 끄는 스위치는 없습니다.', ref: 'wf rsi_evolution.py:575-609' },
    ],
    types: ['Agent', 'Setting'],
  },
];

const QUOTA_RUNNER = '실행한 사용자 · 입구(모든 모델) + 노드(그 모델) · 판정 실패한 경우 막음';
const QUOTA_DEPLOY = '배포 주인 · 입구 + 노드 · 막음';
const QUOTA_APP = '에이전트 주인 · 두 층 동시 · 판정 실패한 경우 통과, 앱당 분당 60회 · 동시 8';

/** quota: 토큰 할당량 주체 · 판정 층 · 판정 실패한 경우의 동작. */
export const ENTRIES = [
  { name: '캔버스 · 채팅', version: '원본', identity: '실행한 사용자(로그인)', tools: '없음', approval: '없음(공유받은 경우 실행)', quota: QUOTA_RUNNER },
  { name: '기기 앱 대화(Dex · CLI · VS Code)', version: '원본', identity: '실행한 사용자(로그인)', tools: '없음(사용자 기기 도구 추가: 연결 폴더 파일 · 셸, 파일 이동, 브라우저, 로컬 MCP). 고정본 IDE 는 읽기 전용(쓰기 409 · 터미널 없음)', approval: '없음(공유받은 경우 실행)', quota: QUOTA_RUNNER },
  { name: '고정본 대화(사내)', version: '고정본', identity: '실행한 사용자(로그인)', tools: '배포 대화와 같은 도구 제외(SSH 는 사용 가능)', approval: '없음', quota: QUOTA_RUNNER },
  { name: '배포 링크 · API(키 필요)', version: '발행본(없거나 조회에 실패한 경우 원본)', identity: '배포 주인(방문자는 수행자로 기록)', tools: '기억 쓰기 · 기억 고정(memory_pin), 도구 만들기 · 삭제, 앱 만들기 · 발행 · 배포 · 삭제, 시스템 패키지, 셸 · 파일 쓰기 · 파이썬 환경, 에이전트 만들기, 작업 예약(제외 중 오류가 나도 진행), SSH(서버 목록 없음)', approval: '에이전트 배포 결재를 거친 배포만', quota: QUOTA_DEPLOY },
  { name: '공개 배포(키 없음)', version: '발행본', identity: '배포 주인', tools: '허용 목록 밖 전부, 기억 끔(실패한 경우 막음)', approval: '에이전트 배포 결재를 거친 배포만', quota: QUOTA_DEPLOY },
  { name: '앱 API(키)', version: '봉인 버전(승인된 버전으로만 되돌림)', identity: '주인(호출자 신원 없음, 앱 키 인증은 xgen-workflow), LLM 비용은 주인 할당량', tools: '앱 코드만(에이전트 루프 없음)', approval: 'app.api_deploy · app.api_redeploy(결재 제목에 버전 · 끝점, 대기 결재는 앱당 하나)', quota: QUOTA_APP },
  { name: '앱 공유 링크(토큰)', version: '작업본', identity: '주인(호출자는 누구나 또는 로그인한 XGEN 사용자), LLM 비용은 주인 할당량', tools: '앱 코드 · api 처리기', approval: 'app.share', quota: QUOTA_APP },
  { name: '예약 작업(에이전트)', version: '원본', identity: '작업을 만든 실행자', tools: 'JobSchedule 만', approval: '없음', quota: '예약을 등록한 사용자 · 입구 + 노드 · 막음' },
  { name: '예약 작업(도구 · 스크립트)', version: '모델을 거치지 않음', identity: '작업을 만든 실행자', tools: '판정을 모두 건너뜀', approval: '없음', quota: '판정 없음' },
  { name: '하위 에이전트', version: '원본', identity: '부모 실행자(부모가 API 키 배포인 경우 주인)', tools: '공개 배포에서만 막힘', approval: '없음', quota: '상위 실행의 사용자 · 입구 + 노드 · 막음' },
  { name: 'RSI 정리', version: '해당 없음', identity: '에이전트 주인', tools: '해당 없음', approval: '없음', quota: '에이전트 주인 · 두 층 동시 · 판정 실패한 경우 통과, 초과한 경우 정리 건너뜀' },
  { name: 'AI Chat', version: '해당 없음', identity: '요청한 사용자(로그인)', tools: '화면 · 캔버스 조작 도구(에이전트 실행 경로 아님)', approval: '없음', quota: '요청한 사용자 · 모든 모델 · 기본은 게스트만 대상, 슈퍼유저 면제' },
  { name: 'Teams 방 실행', version: '원본', identity: '방장(방 구성원이 실행, 실행 기록은 방장 명의)', tools: '없음(캔버스 · 채팅과 같은 실행 코어)', approval: '없음(방에 등록된 에이전트를 구성원이 실행)', quota: '방장 · 입구 + 노드 · 막음' },
];

export interface Verified { claim: string; from: string; result: 'TRUE' | 'FALSE' | 'PARTLY'; evidence: string; ontology: string }

export const VERIFIED: Verified[] = [
  { claim: '가드레일이 Geny 실행에 적용되지 않는다', from: '화면', result: 'TRUE', evidence: 'wf legacy_ports.py:62 use_guarder 를 사용하지 않는 값으로 처리, geny_bridge 에 호출 없음', ontology: '규칙 guarder-geny' },
  { claim: '통제 정책은 샌드박스 파일 · 셸과 기억 결과에 적용되지 않는다', from: '화면', result: 'TRUE', evidence: 'wf control_policy.py:9-14,600-770 (SSH · 기기 결과도 제외)', ontology: '규칙 pii-sandbox' },
  { claim: '기억 쓰기에 개인정보 필터가 없다', from: '근거노트', result: 'TRUE', evidence: 'rt memory_tools.py:182-240, sdk control_policy 에 기억 적용 자리 없음(settings.py:49-60)', ontology: '규칙 pii-sandbox · memory-shared' },
  { claim: '실행 전 사람 승인을 켠 도구가 없다', from: '화면', result: 'TRUE', evidence: 'rt tools/base.py:69 기본 꺼짐, 설정하는 곳 없음, HITL 단계 미등록', ontology: '규칙 hitl(승인자 = 요청자 사실 추가)' },
  { claim: '샌드박스 셸 외부 통신 통제가 없다', from: '화면', result: 'TRUE', evidence: 'rt tools/sandbox.py:7,37 network_policy 를 읽지 않음, 송신 검토 단계 미등록', ontology: '규칙 sandbox(외부 통신)' },
  { claim: '예약 작업은 결재된 버전이 아닌 원본으로 실행된다', from: '근거노트', result: 'TRUE', evidence: 'wf server_host.py:1153-1160, agent_jobs.py:563-575', ontology: '규칙 schedule-original' },
  { claim: '예약 실행이 어떤 신원으로 실행되는지 확인되지 않았다', from: '컨플루언스 25. dev', result: 'FALSE', evidence: 'wf agent_jobs.py:196-199 작업을 만든 턴의 실행자 신원(session.user_id)', ontology: '예약 작업 실행 신원 = 작업을 만든 실행자, 규칙 schedule-identity 는 이 데이터에서 해제' },
  { claim: '배포는 결재 시점 사본으로 답한다', from: '근거노트', result: 'PARTLY', evidence: 'wf deploy_publish.py:510-603 발행본이 없거나 조회에 실패한 경우 원본으로 답함', ontology: '운영 설정 「배포 발행본이 없는 경우」 → 규칙 fail-open · 규칙 release-unapproved-definition' },
  { claim: '배포 턴은 도구 제외에 실패해도 진행한다', from: '근거노트', result: 'PARTLY', evidence: 'wf server_host.py:163-271 API 키 배포만 진행, 공개 배포는 막음', ontology: '운영 설정 「제한 턴 정책 적용에 실패한 경우」 → 규칙 fail-open' },
  { claim: '도구 권한은 세 자리에서 판정하고 파일 · 셸 · 파싱은 판정 밖이다', from: '컨플루언스 25. dev', result: 'TRUE', evidence: 'wf async_workflow_executor.py:1028 · executor.py:319 · tool_permission_wrap.py, kinds.py:9-11 (기억 · 만든 도구 · 앱 · 작업 · WorkflowSelf · 런타임 MCP 도 밖)', ontology: '에이전트 도구.판정 대상 = 아니요 → 규칙 unjudged-tool' },
  { claim: 'SHARE_POLICY 가 INDEPENDENT 인 경우 배포 결재 없이 공유된다', from: '화면', result: 'TRUE', evidence: 'wf access_helpers.py:150-176, sdk agent_share.py:43-48(설정을 읽지 못해도 INDEPENDENT)', ontology: '규칙 share-before-deploy' },
  { claim: '하위 에이전트는 부모 실행자 신원으로 실행된다', from: '조사', result: 'PARTLY', evidence: 'wf identity.py:150-163, 단 sub_agent.py:57-61 부모가 API 키 배포인 경우 주인 권한 · 전체 도구 · 원본', ontology: '링크 하위 에이전트, 운영 설정 「배포 턴의 하위 에이전트」' },
  { claim: '결재 규칙이 없으면 결재 없이 통과한다', from: '컨플루언스 25. dev', result: 'TRUE', evidence: 'sdk approval/policy.py:62-82 행이 없으면 불필요, 읽기 오류는 예외지만 wf deploy_approval.py:47-64 가 통과 처리', ontology: '운영 설정 「결재 규칙이 없는 경우」 → 규칙 fail-open' },
  { claim: '자기 변경은 배포 · 게스트 · 고정 턴에서 막힌다', from: '근거노트', result: 'PARTLY', evidence: 'rt _constants.py:189-212 는 WorkflowSelf 만, 도구 만들기 · 패키지는 호스트가 제외', ontology: '에이전트 도구 「도구 만들기」 → 결재 대상 도구 게시' },
  { claim: '숨은 도구 목록이 권한을 나눈다', from: '조사', result: 'FALSE', evidence: 'rt turn_executor.py:335-336 토큰 절약 수단, 모든 호출이 라우터를 거침', ontology: '판정 근거로 쓰지 않음' },
  { claim: '기억은 사용자별로 나뉜다', from: '조사', result: 'FALSE', evidence: 'rt turn_executor.py:631-633 에이전트(workflow_id) 단위 기억 공급', ontology: '운영 설정 「기억 단위」, 규칙 memory-shared' },
  { claim: '실행 예산의 비용 · 토큰 상한 0 은 무제한이다', from: '조사', result: 'TRUE', evidence: 'rt execution_scope.py:165-167 「max_cost > 0 and …」, wf server_host.py:842-856 max_cost=0 · max_tokens=0 을 넘김. 단 파이프라인 cost_budget_usd=0.0 은 가드에서 즉시 거부라 런타임 안에서 뜻이 갈림(현재 설정하지 않아 None)', ontology: 'Geny 동작 5단계 · 운영 설정 「한 턴 토큰 한도」 「한 턴 비용 한도」 → 규칙 control-missing' },
  { claim: '외부 도구 결과에 신뢰하지 않음 표식을 붙인다', from: '조사', result: 'TRUE', evidence: 'wf server_host.py:899 enforce_external_results=True 를 모든 진입 경로에서, rt routers.py:539-626 표식 · 무결성 값 · 상태 변경 보류', ontology: 'Geny 동작 5단계' },
  { claim: '뒤단 서비스는 사용자 헤더(X-User)를 서명 없이 믿는다', from: '문서 n16', result: 'PARTLY', evidence: 'core · workflow 는 서명 신원 적용(wf main.py:1152-1155 · core main.py:1662-1665 PrincipalMiddleware, sdk principal.py:587-632 서명 없는 신원 헤더는 401). mcp-station 은 7월 버전(로컬 05509d5) 기준이라 최신은 미확인', ontology: '샌드박스 바깥 연결 차단(플랫폼 내부) · 규칙 sandbox' },
  { claim: '도구 권한 정보를 읽지 못해도 꺼짐으로 보지 않는다', from: '문서 n21', result: 'TRUE', evidence: 'wf guard.py:96-124,141-159', ontology: 'Geny 동작 3단계' },
];
