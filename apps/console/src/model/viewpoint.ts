// 관점: 대시보드를 보는 담당자(시스템 개발자 · 플랫폼 개발자 · 거버넌스 담당자 · 정보보호 담당자, 고르지 않으면 전체).
// 설치마다 다른 제품 역할로 고르지 않고 이 넷으로 고른다. 제품 역할은 그래프의 항목과 대시보드 「제품 역할별 층」 표로 본다.
//   화면  그 담당자가 맡는 제품 관리설정 화면(화면 주소의 view 이름). 제품 코드의 이름이라 설치가 달라도 같다. 끝이 * 이면 그 이름으로 시작하는 화면 전부
//   종류  그 담당자가 다루는 항목 종류. 관리설정 화면이 없는 서버 · 워크로드 · 오류 같은 것도 여기서 정한다
// 항목은 이렇게 가른다:
//   운영 설정    설정 카탈로그 값(설정 분류에 든 설정)은 시스템 구성 값이라 시스템 개발자. 그 밖의 설정은 그 설정을 바꾸는 화면(props.menu)이 관점의 화면이면,
//               화면이 없거나 어느 관점도 맡지 않는 화면의 설정(제품 코드의 공통 동작 등)은 플랫폼 개발자.
//               어느 설정이든 그 설정이 정하는 대상(나가는 연결)이 범위 안에 있는 관점에도 든다
//               (카탈로그 값의 화면은 설치가 화면 하나로 정한 것이라 값마다의 화면이 아니다: 계약 없는 설치는 그 화면을 코드에서 어림한다)
//   설정 분류    범위 안 설정과 이어져 있으면
//   화면 목록 항목 그 목록을 가진 화면(설치가 화면 계약에서 만든 종류)이 관점의 화면이면
//   그 밖       종류로
// 통제 공백은 고칠 자리(기준 항목, 없으면 대상)가 범위 안에 있으면 그 관점에 든다. 판정은 설치 전체에서 한 결과를 쓴다
import type { Finding } from './rules';
import type { CaseData, Menu, Obj, World } from './world';

export interface Viewpoint {
  id: string;
  label: string;
  desc: string;
  views: string[];
  types: string[];
}

export const VIEWPOINTS: Viewpoint[] = [
  {
    id: 'system',
    label: '시스템 개발자',
    desc: '시스템 · 환경 설정, 서버 · 워크로드 · 모델 서빙 · 네트워크 · 저장소 · 플랫폼 서비스 · 샌드박스 · 모델 · MCP · DB 연결 · 오류 · 장애 알림',
    views: [
      'admin-system-*', 'admin-anomaly-alerts', 'admin-backend-logs', 'admin-sidebar-settings', 'admin-app-*',
      'admin-setting-llm', 'admin-setting-vl', 'admin-setting-embed', 'admin-setting-audio', 'admin-setting-infra', 'admin-setting-vm', 'admin-setting-image-providers',
      'admin-database', 'admin-db-connection', 'admin-db-batch', 'admin-mcp-*', 'admin-install-files',
    ],
    types: ['InfraNode', 'Gpu', 'Workload', 'ModelServing', 'NetPolicy', 'NetEntry', 'Volume', 'DeployApp', 'PlatformService', 'ErrorGroup', 'AlertIncident', 'Sandbox', 'LlmModel', 'McpServer', 'DbConnection', 'SshServer', 'ResourceChange'],
  },
  {
    id: 'platform',
    label: '플랫폼 개발자',
    desc: '에이전트, 노드 · 도구 · MCP · 모델 · 지식 · 샌드박스 · 작업 공간 · 보관본 · 기억 · 예약 · 외부 노출 · 자원',
    views: [
      'admin-agentflow-management', 'admin-agent-resources', 'admin-node-management', 'admin-prompt-store', 'admin-agentflow-tester', 'admin-agent-dev-plan',
      'admin-board-config', 'admin-terminal-link', 'admin-chat-label', 'admin-tool-permission', 'agent-apps', 'admin-mcp-*',
      'admin-knowledge-*', 'admin-file-storage', 'admin-filestore', 'admin-db-collection', 'admin-api-tool',
      'admin-setting-llm', 'admin-setting-vl', 'admin-setting-embed', 'admin-setting-audio', 'admin-setting-image-providers', 'admin-setting-vm',
    ],
    types: ['Agent', 'AgentApp', 'ToolBundle', 'AgentTool', 'AgentSandbox', 'Workspace', 'Snapshot', 'AgentMemory', 'Schedule', 'Exposure', 'ResourceKind', 'ResourceChange', 'DbConnection', 'Collection', 'FileStore', 'ApiTool', 'McpServer', 'SshServer', 'LlmModel', 'ToolException', 'ToolDecision', 'ReleaseRecord'],
  },
  {
    id: 'governance',
    label: '거버넌스 담당자',
    desc: '결재 · 통제 정책 · 위험도 평가 · 점검 · 변경 이력 · 품질 · 토큰 한도 · 대상 에이전트',
    views: [
      'gov-*', 'admin-approval-*', 'admin-agentflow-management', 'admin-chat-monitoring', 'admin-feedback-monitoring', 'admin-agentflow-tester',
      'admin-agent-retention', 'admin-user-token-dashboard', 'admin-dashboard', 'admin-setting-guarder', 'admin-tool-permission',
    ],
    types: ['Agent', 'AgentApp', 'ApprovalAction', 'ApprovalLine', 'ApprovalForm', 'EvaluationForm', 'ControlPolicy', 'ToolException', 'ToolDecision', 'TokenDepth', 'TokenQuotaPolicy', 'QuotaUsage', 'ResourceKind', 'ApprovalRequest', 'RiskAssessment', 'Inspection', 'PolicyEvent', 'ReleaseRecord'],
  },
  {
    id: 'security',
    label: '정보보호 담당자',
    desc: '사용자 · 역할 · 관리 권한 · 인증 키 · 로그인 · 데이터 분류 · 데이터 연결 · 외부 전송 · 외부 노출 · 네트워크 · 감사 기록',
    views: [
      'admin-users', 'admin-role-management', 'admin-active-sessions', 'admin-data-access-control', 'admin-privacy-*', 'admin-db-audit',
      'admin-setting-guarder', 'gov-control-policy', 'admin-tool-permission',
    ],
    types: ['Department', 'Role', 'Person', 'ManageRight', 'AuthKey', 'DataCategory', 'DbConnection', 'FileStore', 'Collection', 'Exposure', 'NetPolicy', 'NetEntry', 'SshServer', 'LlmModel', 'ControlPolicy', 'PolicyEvent', 'Activity'],
  },
];

export const viewpointOf = (id: string | null) => VIEWPOINTS.find((v) => v.id === id) ?? null;

/** 제품 화면 주소의 화면 이름(/admin?view=<이름>) */
export const viewOf = (m: Menu) => /[?&]view=([^&#]+)/.exec(m.route ?? '')?.[1] ?? '';

const matches = (pats: string[], view: string) => !!view && pats.some((p) => (p.endsWith('*') ? view.startsWith(p.slice(0, -1)) : view === p));

/** 그 관점이 맡는 제품 관리설정 화면 */
export const viewpointMenus = (v: Viewpoint, menus: Menu[]) => menus.filter((m) => m.scope !== 'main' && matches(v.views, viewOf(m)));

const SHARED_STORE = new Set(['Setting', 'SettingGroup']);

/** 관점 하나로 볼 때 남길 항목과 그 범위의 통제 공백 */
export function viewpointScope(w: World, v: Viewpoint, data: CaseData, findings: Finding[]): { ids: Set<string>; gaps: Finding[]; menus: Menu[] } {
  const menus = viewpointMenus(v, data.menus);
  const mine = new Set(menus.map((m) => m.menu));
  const placed = new Set(VIEWPOINTS.flatMap((x) => viewpointMenus(x, data.menus)).map((m) => m.menu));
  // 화면 목록 항목: 설치가 화면 계약에서 만든 종류. 그 목록을 가진(대표 화면인) 화면을 따른다
  const screenTypes = new Set((data.types ?? []).map((t) => t.id));
  const screenOf = new Map<string, string[]>();
  data.menus.forEach((m) => (m.primary ?? []).filter((t) => screenTypes.has(t)).forEach((t) => screenOf.set(t, [...(screenOf.get(t) ?? []), m.menu])));
  const types = new Set(v.types);
  const ids = new Set<string>();
  const settings: Obj[] = [];
  const groups: Obj[] = [];
  w.objects.forEach((o) => {
    if (o.type === 'Setting') {
      const catalog = [...w.out(o.id), ...w.in(o.id)].some((x) => x.type === 'SettingGroup');
      const menu = typeof o.props.menu === 'string' && placed.has(o.props.menu) ? o.props.menu : '';
      if (catalog ? v.id === 'system' : menu ? mine.has(menu) : v.id === 'platform') ids.add(o.id);
      else settings.push(o);
      return;
    }
    if (o.type === 'SettingGroup') return void groups.push(o);
    const owners = screenOf.get(o.type);
    if (owners) {
      if (owners.some((m) => mine.has(m))) ids.add(o.id);
      return;
    }
    if (!SHARED_STORE.has(o.type) && types.has(o.type)) ids.add(o.id);
  });
  settings.forEach((o) => { if (w.out(o.id).some((x) => !SHARED_STORE.has(x.type) && ids.has(x.id))) ids.add(o.id); });
  groups.forEach((o) => { if ([...w.out(o.id), ...w.in(o.id)].some((x) => x.type === 'Setting' && ids.has(x.id))) ids.add(o.id); });
  const gaps = findings.filter((f) => (f.anchor && w.has(f.anchor) ? ids.has(f.anchor) : f.affected.some((a) => ids.has(a))));
  return { ids, gaps, menus };
}
