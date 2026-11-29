// 캔버스 회귀 시험 데이터(화면에는 안 나옴): 데이터 분류 · 2단계 배포 승인 같은 높은 통제가 같은 스키마와 같은 기준안(buildBaseline)에 담기는지 확인한다. 금융권 배포판(캔버스 에이전트 + 배포 승인 모드)의 거버넌스 장치를 같은 스키마의 인스턴스로 옮긴 것.
// 설정 키와 기본값은 금융권 배포판 코드 기준(DEPLOYMENT_MODE=FULL_ACCEPT, REQUIRE_RE_DEPLOY_ACCEPT=true, SHARE_POLICY=INDEPENDENT,
// XGEN_SHARED_DEFINITION_WRITE_ONLY=true, XGEN_API_TARGET_ALLOW_HOSTS 빈 값). 부서 · 업무 · 담당자 이름과 수치는 가상 값이다.

import { buildBaseline } from '../model/baseline';
import type { CaseData, Link, Obj } from '../model/world';

const o = (id: string, type: string, title: string, props: Obj['props'] = {}): Obj => ({ id, type, title, props });
const l = (type: string, from: string, to: string, order?: number): Link => ({ type, from, to, order });

const objects: Obj[] = [
  o('jd-digital', 'Department', '디지털영업부', { code: 'DG2', headcount: 14 }),
  o('jd-loan', 'Department', '여신관리부', { code: 'LN1', headcount: 11 }),
  o('jd-comp', 'Department', '준법감시부', { code: 'CP1', headcount: 6 }),
  o('jd-audit', 'Department', '감사부', { code: 'AU1', headcount: 8 }),
  o('jd-it', 'Department', 'IT운영부', { code: 'IT1', headcount: 16 }),
  o('jd-risk', 'Department', '리스크관리부', { code: 'RK1', headcount: 7 }),

  o('jr-staff', 'Role', '현업 사용자', { key: 'staff', permissions: ['main.agentflow:read'] }),
  o('jr-maker', 'Role', '에이전트 제작자', { key: 'agent_maker', permissions: ['main.agentflow:manage'] }),
  o('jr-sys', 'Role', '시스템 관리자', { key: 'system_admin', permissions: ['admin.agentflow-manage:manage'] }),
  o('jr-gov', 'Role', '거버넌스 담당', { key: 'GOVERNANCE_ADMIN', permissions: ['admin.governance:manage'] }),
  o('jr-lead', 'Role', '부서장', { key: 'dept_lead', permissions: ['main.board:read'] }),

  o('jp-dg', 'Person', '디지털영업2부 담당자', { department: '디지털영업부', isSuperuser: false, status: 'active' }),
  o('jp-ln', 'Person', '여신관리부 담당자', { department: '여신관리부', isSuperuser: false, status: 'active' }),
  o('jp-cp', 'Person', '준법감시부 담당자', { department: '준법감시부', isSuperuser: false, status: 'active' }),
  o('jp-au', 'Person', '감사부 담당자', { department: '감사부', isSuperuser: false, status: 'active' }),
  o('jp-it', 'Person', 'IT운영부 담당자', { department: 'IT운영부', isSuperuser: true, status: 'active' }),
  o('jp-rk', 'Person', '리스크관리부 담당자', { department: '리스크관리부', isSuperuser: false, status: 'active' }),

  o('ja-overdue', 'Agent', '연체 Report 에이전트', { engine: 'canvas', stage: 'deployed', riskGrade: 'medium', runs90d: 380, shared: true, promptScope: true }),
  o('ja-rule', 'Agent', '내규 QA 에이전트', { engine: 'canvas', stage: 'deployed', riskGrade: 'low', runs90d: 2140, shared: true, promptScope: true }),
  o('ja-audit', 'Agent', '상시감사 AI 점검', { engine: 'canvas', stage: 'pending', riskGrade: 'none', runs90d: 41, shared: false, promptScope: true }),
  o('ja-comp', 'Agent', '준법감시 DW 조회', { engine: 'canvas', stage: 'idle', riskGrade: 'none', runs90d: 22, shared: false, promptScope: true }),
  o('ja-board', 'Agent', '업무 현황판 에이전트', { engine: 'canvas', stage: 'deployed', riskGrade: 'none', runs90d: 655, shared: true, promptScope: false }),
  o('ja-phishing', 'Agent', '보이스피싱 지급정지 에이전트', { engine: 'canvas', stage: 'deployed', riskGrade: 'high', runs90d: 118, shared: true, promptScope: true }),
  o('ja-terminal', 'Agent', '단말 화면 안내 에이전트', { engine: 'canvas', stage: 'idle', riskGrade: 'none', runs90d: 64, shared: true, promptScope: false }),

  o('jt-terminal', 'AgentTool', '단말 화면 호출', { family: '웹소켓 · 단말 화면 ID', location: 'server', judged: false }),
  o('jt-form', 'AgentTool', '문서 양식 편집', { family: 'batch_edit · query_result_fill', location: 'server', judged: false }),
  o('jsch-daily', 'Schedule', '매일 08:30 연체 Report', { cron: '매일 08:30' }),

  o('jdb-info', 'DbConnection', '정보계 DB', { dbType: 'Oracle', access: 'read_only', masked: true, rowCap: 1000 }),
  o('jdb-board', 'DbConnection', '현황판 집계 DB', { dbType: 'PostgreSQL', access: 'read_write', masked: false, rowCap: 0 }),
  o('jkb-rule', 'Collection', '사내 규정 · 내규', { docs: 1460, piiCheck: true }),
  o('japi-mail', 'ApiTool', '사내 메일 발송 API', { host: '메일 시스템', approvedOnly: false, registeredBy: 'user' }),
  o('japi-axon', 'ApiTool', '감사 시나리오 API', { host: '감사 시스템', approvedOnly: true, registeredBy: 'admin' }),
  o('japi-dw', 'ApiTool', '감사 DW 원장 조회 API', { host: '감사 DW', approvedOnly: true, registeredBy: 'admin' }),
  o('jllm', 'LlmModel', '사내 LLM(Qwen 27B)', { provider: 'vLLM', network: 'closed' }),
  o('jdc-personal', 'DataCategory', '개인정보', { sensitivity: 'personal' }),
  o('jdc-credit', 'DataCategory', '신용정보', { sensitivity: 'credit' }),

  o('jact-deploy', 'ApprovalAction', '에이전트 배포', { key: 'agent.deploy', exists: true, required: true, lineLocked: true }),
  o('jact-redeploy', 'ApprovalAction', '에이전트 재배포', { key: 'agent.redeploy', exists: true, required: true, lineLocked: true }),
  o('jact-dbwrite', 'ApprovalAction', 'DB 쓰기', { key: 'db.write', exists: true, required: true, lineLocked: true }),
  o('jact-api', 'ApprovalAction', 'API 도구 등록', { key: 'api.register', exists: false, required: false, lineLocked: false }),
  o('jline-deploy', 'ApprovalLine', '배포 승인(2단계)', { order: '시스템 관리자 → 거버넌스 담당', approverType: 'role', external: false }),
  o('jline-batch', 'ApprovalLine', 'DB 쓰기 배치 승인', { order: '시스템 관리자', approverType: 'role', external: false }),
  o('jform-deploy', 'ApprovalForm', '배포 승인 요청', { steps: '요청 사유 → 관리자 승인 → 거버넌스 승인', hasEvaluation: false }),
  o('jeval', 'EvaluationForm', 'AI 위험도 평가지', { weights: '합법성 · 신뢰성 · 신의성실 · 보안성', grades: '초고위험 · 고위험 · 중위험 · 저위험', inApproval: false }),

  o('jcp-pii', 'ControlPolicy', '개인정보 마스킹', { policyType: 'pii', enabled: true, points: ['chat_input', 'model_input', 'output', 'upload'], failOpen: false, onGeny: false, exists: true }),
  o('jcp-forbid', 'ControlPolicy', '금칙어', { policyType: 'forbidden', enabled: true, points: ['chat_input'], failOpen: false, onGeny: false, exists: true }),
  o('jcp-guard', 'ControlPolicy', '가드레일(Qwen3Guard)', { policyType: 'guarder', enabled: true, points: ['chat_input', 'output'], failOpen: true, onGeny: false, exists: true }),
  o('jcp-prompt', 'ControlPolicy', '프롬프트 보호', { policyType: 'prompt', enabled: true, points: ['output'], failOpen: false, onGeny: false, exists: true }),

  o('jset-mode', 'Setting', '배포 승인 모드', { key: 'DEPLOYMENT_MODE', value: 'FULL_ACCEPT', menu: '환경 설정 > 전체 설정', exists: true }),
  o('jset-redeploy', 'Setting', '배포 재승인 요구', { key: 'REQUIRE_RE_DEPLOY_ACCEPT', value: 'true', menu: '환경 설정 > 전체 설정', exists: true }),
  o('jset-share', 'Setting', '공유 정책', { key: 'SHARE_POLICY', value: 'INDEPENDENT', menu: '환경 설정 > 전체 설정', exists: true }),
  o('jset-def', 'Setting', '공유 에이전트 설계 조회 제한', { key: 'XGEN_SHARED_DEFINITION_WRITE_ONLY', value: 'true', menu: '환경 설정 > 전체 설정', exists: true }),
  o('jset-hosts', 'Setting', 'API 도구 대상 허용 호스트', { key: 'XGEN_API_TARGET_ALLOW_HOSTS', value: '', menu: '환경 설정 > 전체 설정', exists: true }),
  o('jset-toolperm', 'Setting', '도구 권한 판정', { key: 'TOOL_PERMISSION', value: '', menu: '(기능 없음)', exists: false }),

  o('jreq-overdue', 'ApprovalRequest', '연체 Report 에이전트 배포', { status: 'approved', step: '2/2', waitDays: 0 }),
  o('jreq-audit', 'ApprovalRequest', '상시감사 AI 점검 배포', { status: 'pending', step: '거버넌스 승인', waitDays: 9 }),
  o('jreq-board', 'ApprovalRequest', '업무 현황판 에이전트 배포', { status: 'approved', step: '2/2', waitDays: 0 }),
  o('jra-overdue', 'RiskAssessment', '연체 Report 위험도', { grade: 'medium', score: 44, impact: 'DEPARTMENT' }),
  o('jra-rule', 'RiskAssessment', '내규 QA 위험도', { grade: 'low', score: 18, impact: 'EMPLOYEES' }),
  o('jra-phishing', 'RiskAssessment', '보이스피싱 지급정지 위험도', { grade: 'high', score: 66, impact: 'CUSTOMER' }),
  o('jinsp-phishing', 'Inspection', '보이스피싱 에이전트 월 점검', { cycle: 'monthly', result: 'needs-improvement', due: '2026-12-05' }),
  o('jinsp-overdue', 'Inspection', '연체 Report 반기 점검', { cycle: 'semi-annual', result: 'normal', due: '2027-03-10' }),
  o('jpe-pii', 'PolicyEvent', '개인정보 가림 기록', { count30d: 37, enforced: true }),
];

const links: Link[] = [
  l('memberOf', 'jp-dg', 'jd-digital'), l('memberOf', 'jp-ln', 'jd-loan'), l('memberOf', 'jp-cp', 'jd-comp'),
  l('memberOf', 'jp-au', 'jd-audit'), l('memberOf', 'jp-it', 'jd-it'), l('memberOf', 'jp-rk', 'jd-risk'),
  l('hasRole', 'jp-dg', 'jr-staff'), l('hasRole', 'jp-dg', 'jr-maker'), l('hasRole', 'jp-ln', 'jr-staff'), l('hasRole', 'jp-ln', 'jr-lead'),
  l('hasRole', 'jp-cp', 'jr-maker'), l('hasRole', 'jp-au', 'jr-maker'), l('hasRole', 'jp-it', 'jr-sys'), l('hasRole', 'jp-it', 'jr-maker'),
  l('hasRole', 'jp-rk', 'jr-gov'),

  l('owns', 'jp-dg', 'ja-overdue'), l('owns', 'jp-cp', 'ja-rule'), l('owns', 'jp-au', 'ja-audit'), l('owns', 'jp-cp', 'ja-comp'),
  l('owns', 'jp-ln', 'ja-board'), l('owns', 'jp-it', 'ja-phishing'), l('owns', 'jp-it', 'ja-terminal'),
  l('sharedWith', 'ja-overdue', 'jd-digital'), l('sharedWith', 'ja-rule', 'jr-staff'), l('sharedWith', 'ja-board', 'jr-lead'),
  l('sharedWith', 'ja-phishing', 'jr-staff'), l('sharedWith', 'ja-terminal', 'jr-staff'),

  l('uses', 'ja-overdue', 'jdb-info'), l('uses', 'ja-overdue', 'japi-mail'), l('uses', 'ja-overdue', 'jllm'), l('callsTool', 'ja-overdue', 'jt-form'),
  l('triggers', 'jsch-daily', 'ja-overdue'),
  l('uses', 'ja-rule', 'jkb-rule'), l('uses', 'ja-rule', 'jllm'),
  l('uses', 'ja-audit', 'japi-axon'), l('uses', 'ja-audit', 'jllm'),
  l('uses', 'ja-comp', 'japi-dw'), l('uses', 'ja-comp', 'jllm'),
  l('uses', 'ja-board', 'jdb-info'), l('uses', 'ja-board', 'jdb-board'), l('uses', 'ja-board', 'jllm'),
  l('uses', 'ja-phishing', 'jdb-info'), l('uses', 'ja-phishing', 'jllm'),
  l('uses', 'ja-terminal', 'jllm'), l('callsTool', 'ja-terminal', 'jt-terminal'),
  l('classifiedAs', 'jdb-info', 'jdc-credit'), l('classifiedAs', 'jdb-info', 'jdc-personal'), l('classifiedAs', 'japi-axon', 'jdc-personal'),
  l('classifiedAs', 'japi-dw', 'jdc-credit'),
  l('grantedTo', 'jdc-credit', 'jr-lead'), l('grantedTo', 'jdc-personal', 'jr-gov'),

  ...['ja-overdue', 'ja-rule', 'ja-audit', 'ja-board', 'ja-phishing'].map((a) => l('gatedBy', a, 'jact-deploy')),
  ...['ja-overdue', 'ja-rule', 'ja-board', 'ja-phishing'].map((a) => l('gatedBy', a, 'jact-redeploy')),
  l('gatedBy', 'jdb-board', 'jact-dbwrite'),
  l('gatedBy', 'japi-mail', 'jact-api'), l('gatedBy', 'japi-axon', 'jact-api'), l('gatedBy', 'japi-dw', 'jact-api'),
  l('routesTo', 'jact-deploy', 'jline-deploy'), l('routesTo', 'jact-redeploy', 'jline-deploy'), l('routesTo', 'jact-dbwrite', 'jline-batch'),
  l('usesForm', 'jline-deploy', 'jform-deploy'),
  l('approver', 'jline-deploy', 'jr-sys', 1), l('approver', 'jline-deploy', 'jr-gov', 2), l('approver', 'jline-batch', 'jr-sys', 1),

  ...['ja-overdue', 'ja-rule', 'ja-audit', 'ja-comp', 'ja-board', 'ja-phishing', 'ja-terminal'].map((a) => l('appliesTo', 'jcp-pii', a)),
  ...['ja-rule', 'ja-phishing', 'ja-terminal'].map((a) => l('appliesTo', 'jcp-guard', a)),
  ...['ja-rule', 'ja-board', 'ja-phishing'].map((a) => l('appliesTo', 'jcp-prompt', a)),
  l('configures', 'jset-mode', 'jact-deploy'), l('configures', 'jset-redeploy', 'jact-redeploy'), l('configures', 'jset-share', 'jact-deploy'),
  l('configures', 'jset-def', 'ja-rule'), l('configures', 'jset-hosts', 'japi-mail'),

  l('recordedAs', 'ja-overdue', 'jreq-overdue'), l('recordedAs', 'ja-audit', 'jreq-audit'), l('recordedAs', 'ja-board', 'jreq-board'),
  l('routesTo', 'jreq-overdue', 'jline-deploy'), l('routesTo', 'jreq-audit', 'jline-deploy'), l('routesTo', 'jreq-board', 'jline-deploy'),
  l('assessedAs', 'ja-overdue', 'jra-overdue'), l('assessedAs', 'ja-rule', 'jra-rule'), l('assessedAs', 'ja-phishing', 'jra-phishing'),
  l('inspectedBy', 'ja-phishing', 'jinsp-phishing'), l('inspectedBy', 'ja-overdue', 'jinsp-overdue'),
  l('logs', 'jcp-pii', 'jpe-pii'),
  l('appliesTo', 'jcp-forbid', 'ja-rule'), l('appliesTo', 'jcp-forbid', 'ja-terminal'),
  l('assessedWith', 'jra-overdue', 'jeval'), l('assessedWith', 'jra-rule', 'jeval'), l('assessedWith', 'jra-phishing', 'jeval'),
];

export const BANK: CaseData = {
  id: 'bank',
  name: '캔버스 회귀 시험 데이터',
  short: '캔버스 시험',
  basis: '캔버스 에이전트 · 배포 승인 모드',
  desc: '캔버스 에이전트와 배포 승인 모드(관리자 → 거버넌스 2단계), 위험도 평가 화면, 데이터 분류 · 열람 허용, 승인 시나리오 API 가 있는 설치 기준 데이터입니다. 시스템 이름은 일반 이름으로 바꿨고, 담당자 이름과 수치는 가상 값입니다.',
  objects,
  links,
  baseline: buildBaseline(objects, links, { apiHosts: '메일 시스템, 감사 시스템, 감사 DW' }),
  menus: [
    { menu: '사용자 관리 · 역할 관리', types: ['Person', 'Role', 'Department'] },
    { menu: 'Agent 관리(+ 온톨로지 탭)', types: ['Agent', 'Schedule', 'AgentTool'] },
    { menu: 'AI 거버넌스 > 배포 승인', types: ['ApprovalAction', 'ApprovalLine', 'ApprovalRequest'] },
    { menu: 'AI 거버넌스 > 위험도 평가', types: ['RiskAssessment', 'EvaluationForm'] },
    { menu: 'AI 거버넌스 > 점검 이력', types: ['Inspection'] },
    { menu: 'AI 거버넌스 > 통제 정책', types: ['ControlPolicy', 'PolicyEvent'] },
    { menu: '데이터 접근 통제', types: ['DataCategory'] },
    { menu: 'API 도구', types: ['ApiTool'] },
    { menu: 'DB 연결 · DB 쓰기 배치 결재', types: ['DbConnection', 'ApprovalAction'] },
    { menu: '지식 컬렉션', types: ['Collection'] },
    { menu: '환경 설정 > 전체 설정', types: ['Setting'] },
  ],
  steps: {
    'jreq-overdue': [
      { step: '요청', who: '디지털영업2부 담당자', state: 'done', at: '09-30' },
      { step: '1단계 시스템 관리자', who: 'IT운영부 담당자', state: 'done', at: '10-01' },
      { step: '2단계 거버넌스 담당', who: '리스크관리부 담당자', state: 'done', at: '10-02' },
    ],
    'jreq-audit': [
      { step: '요청', who: '감사부 담당자', state: 'done', at: '11-14' },
      { step: '1단계 시스템 관리자', who: 'IT운영부 담당자', state: 'done', at: '11-15' },
      { step: '2단계 거버넌스 담당', who: '리스크관리부 담당자', state: 'now' },
    ],
    'jreq-board': [
      { step: '요청', who: '여신관리부 담당자', state: 'done', at: '10-20' },
      { step: '1단계 시스템 관리자', who: 'IT운영부 담당자', state: 'done', at: '10-20' },
      { step: '2단계 거버넌스 담당', who: '리스크관리부 담당자', state: 'done', at: '10-21' },
    ],
  },
};
