// 통제 매트릭스: 자원 · 행위(행) × 통제 수단(열). 칸은 온톨로지의 속성과 링크에서 계산한다.

import { controlState, modelCapped } from './rules';
import { fmtValue, usageState } from './schema';
import { coverage } from './tokenJudge';
import type { Obj, World } from './world';

export type CellTone = 'ok' | 'warn' | 'bad' | 'na';
export interface Cell { tone: CellTone; text: string }
export interface Row { id: string; label: string; type: string; cells: Cell[] }

export const COLS = ['사전 결재', '실행 판정(도구 권한)', '내용 통제', '격리 · 외부 전송', '기록 · 점검', '한도 · 사용량'];

const ok = (text: string): Cell => ({ tone: 'ok', text });
const warn = (text: string): Cell => ({ tone: 'warn', text });
const bad = (text: string): Cell => ({ tone: 'bad', text });
const na = (text = '해당 없음'): Cell => ({ tone: 'na', text });

function approval(w: World, key: string): Cell {
  const a = w.action(key);
  // 그 행위가 이 설치 결재 목록에도, 제품 사실에도 없다
  if (!a) return na('이 설치에 없는 행위');
  if (a.props.exists === false) return bad('결재 행위 없음');
  if (!a.props.required) return warn('결재 안 함');
  if (a.props.approverRule === 'owner') return ok('필수 · 대상 자원 주인');
  const line = w.out(a.id, 'routesTo')[0];
  const form = line ? w.out(line.id, 'usesForm')[0] : undefined;
  return ok(`필수 · ${line?.title ?? '결재선 요청자 선택'}${form?.props.hasEvaluation ? ' · 평가지' : ''}`);
}

function judge(w: World, bundle: string): Cell {
  const s = w.setting('TOOL_PERMISSION');
  if (!s || s.props.exists === false) return bad('도구 권한 기능 없음');
  if (s.props.value === 'off') return bad('판정 사용 안 함');
  const observe = w.ofType('Role').some((r) => r.props.toolMode === 'observe') || w.setting('TOOL_PERMISSION_DEFAULT_MODE')?.props.value === 'observe';
  if (observe) return warn(`${bundle} 묶음 · 기록만인 역할 있음`);
  return ok(`${bundle} 묶음 · 막기`);
}

function content(w: World, point: string, label: string): Cell {
  const pii = w.objects.find((o) => o.type === 'ControlPolicy' && o.props.policyType === 'pii');
  if (!pii || !pii.props.enabled) return bad('개인정보 통제 없음');
  const pts = (pii.props.points as string[]) ?? [];
  if (pts.includes(point)) return ok(`${label} 개인정보 통제`);
  return point === 'sandbox' || point === 'memory' ? bad('통제 정책 미적용') : warn(`${label} 통제 꺼짐`);
}

/** 컬렉션의 업로드 개인정보 검사(값을 모르는 컬렉션은 확인 안 됨으로) */
function piiCheckCell(cols: Obj[]): Cell {
  const on = cols.filter((c) => c.props.piiCheck === true).length;
  const off = cols.filter((c) => c.props.piiCheck === false).length;
  if (!on && !off) return na('업로드 개인정보 검사 확인 안 됨');
  return off ? warn(`업로드 개인정보 검사 없음 ${off}개`) : ok('업로드 개인정보 검사');
}
/** MCP 서버가 실행되는 곳(설치가 알려 준 위치) */
function mcpWhere(servers: Obj[]): Cell {
  const pc = servers.filter((x) => x.props.location === 'user_pc').length;
  if (pc) return warn(`사용자 PC 에서 실행 ${pc}개`);
  return servers.some((x) => x.props.location === 'server') ? ok('서버에서 실행') : na('실행 위치 확인 안 됨');
}

export function matrix(w: World): Row[] {
  const rows: Row[] = [];
  // 제품 동작을 적은 칸(기록이 남는다 등)은 제품 코드 사실이다: 설치가 그 사실의 판을 돌리는 것을 확인한 경우에만 보인다
  const factsOk = !w.objects.some((o) => o.props.unverified === true && typeof o.props.basis === 'string');
  const fact = (c: Cell): Cell => (factsOk ? c : na('제품 판 확인 안 됨'));
  const has = (t: string) => w.ofType(t).length > 0;
  const guard = w.objects.find((o) => o.type === 'ControlPolicy' && o.props.policyType === 'guarder');
  const geny = w.ofType('Agent').some((a) => a.props.engine === 'geny');
  const guardCell = (): Cell => {
    if (!guard || !guard.props.enabled) return warn('채팅 입력만 · 가드레일 없음');
    if (geny && !guard.props.onGeny) return warn('가드레일이 Geny 에 미적용');
    if (guard.props.failOpen) return warn('가드레일 실패한 경우 통과');
    return ok('채팅 입력 · 가드레일');
  };
  const sbx = w.ofType('Sandbox')[0];
  const egress = (): Cell => {
    if (!sbx) return na();
    const deny = (sbx.props.egressDeny as string[]) ?? [];
    return deny.includes('corp_db') && deny.includes('platform_internal')
      ? ok(`회사 DB · 플랫폼 내부 차단 · 셸 격리 ${fmtValue('Sandbox', 'confine', sbx.props.confine)}`)
      : bad('회사 DB · 플랫폼 내부 연결 열림');
  };
  // 외부 노출 경로는 경로 종류로 찾는다
  const exposure = (path: string) => w.ofType('Exposure').find((e) => e.props.path === path);
  const metered = (e: ReturnType<typeof exposure>): Cell => (!e ? na() : e.props.metered ? ok('호출 기록') : warn('호출 기록 없음'));
  // 자원 종류는 자원 키로, 통제 설정은 설정 키로 찾는다. 통제 설정은 제품에 있고 통제를 적용하는 값인 경우만 적용된 것으로 본다
  const kind = (key: string) => w.objects.find((o) => o.type === 'ResourceKind' && o.props.key === key);
  const closed = (key: string) => controlState(w, key) === 'closed';
  const limitOf = (k: Obj | undefined, none: string): Cell => (!k ? na() : k.props.limitBy === 'none' ? bad(none) : ok('한도 설정'));
  // 한도 칸: 초과 → 제한 없음 → 임박 순으로 가장 심각한 상태를 표시한다
  const usage = (xs: Obj[]): Cell => {
    if (!xs.length) return na();
    const n = (state: string) => xs.filter((x) => usageState(x) === state).length;
    if (n('over')) return bad(`한도 초과 ${n('over')}개`);
    if (n('unlimited')) return warn(`한도 없음 ${n('unlimited')}개`);
    if (n('near')) return warn(`임박 ${n('near')}개`);
    return n('ok') ? ok(`한도 안 ${n('ok')}개`) : na('사용량 확인 안 됨');
  };
  const encrypt = (): Cell => {
    const s = w.setting('XGEN_STORAGE_ENCRYPTION_ENABLED');
    return !s ? na() : String(s.props.value) === 'true' ? ok('저장소 암호화') : warn('평문 저장');
  };
  const sandboxes = w.ofType('AgentSandbox');

  if (has('Agent')) {
    rows.push({ id: 'deploy', label: '에이전트 배포', type: 'Agent', cells: [approval(w, 'agent.deploy'), na('실행은 아래 행'), guardCell(), na(), fact(ok('결재 기록 · 변경 이력 · 점검')), na()] });
    rows.push({ id: 'redeploy', label: '에이전트 재배포', type: 'Agent', cells: [approval(w, 'agent.redeploy'), na(), na(), na(), fact(ok('발행 버전 기록')), na()] });
    const share = w.setting('SHARE_POLICY');
    const shareAct = w.action('agent.share');
    rows.push({
      id: 'share', label: '에이전트 공유', type: 'Agent', cells: [
        share?.props.value === 'DEPLOY_GATED' ? (w.setting('SHARED_RUN_VERSION')?.props.value === 'live_original' ? warn('배포 결재를 따름 · 공유 사용자는 원본 실행') : ok('배포 결재를 따름')) : shareAct?.props.required ? approval(w, 'agent.share') : bad('배포와 무관하게 공유'),
        na(), na(), na(), shareAct?.props.required ? ok('결재 기록') : warn('공유 설정 기록만'), na(),
      ],
    });
  }
  if (w.action('app.share')) {
    const ex = exposure('app_share');
    rows.push({ id: 'app-share', label: '앱 공유', type: 'AgentApp', cells: [
      approval(w, 'app.share'), na('판정 대상 아님'), na(),
      !ex ? na() : ex.props.versionPinned && ex.props.rateLimited ? ok('버전 고정 · 요청 한도') : bad('작업본 응답 · 요청 한도 없음'),
      metered(ex), na(),
    ] });
  }
  if (w.action('app.api_deploy')) {
    const ex = exposure('app_api');
    rows.push({ id: 'app-api', label: '앱 API 배포', type: 'AgentApp', cells: [
      approval(w, 'app.api_deploy'), na('앱 키 인증'), na(),
      !ex ? na() : ex.props.keyPerCaller ? ok('호출자별 키 · 해시 보관') : warn('앱당 키 하나'),
      metered(ex), na(),
    ] });
  }
  if (has('DbConnection')) {
    const dbs = w.ofType('DbConnection');
    const rw = dbs.filter((d) => d.props.access === 'read_write').length;
    rows.push({ id: 'db', label: 'DB 연결', type: 'DbConnection', cells: [
      w.action('db.create') ? approval(w, 'db.create') : w.action('db.write') ? approval(w, 'db.write') : na('관리자 등록'),
      judge(w, 'db'), content(w, 'model_input', '모델 입력'),
      rw ? warn(`읽기 · 쓰기 연결 ${rw}개`) : dbs.some((d) => !(Number(d.props.rowCap) > 0)) ? warn(`행 수 상한 없는 연결 ${dbs.filter((d) => !(Number(d.props.rowCap) > 0)).length}개`) : ok('읽기 전용 · 행 수 상한'),
      fact(ok('데이터 감사 로그')), na(),
    ] });
  }
  if (has('Collection')) rows.push({ id: 'kb', label: '지식 컬렉션', type: 'Collection', cells: [
    w.action('collection.create') ? (w.action('collection.create')!.props.required ? approval(w, 'collection.create') : warn('생성 결재 안 함 · 업로드 필수')) : na('결재 대상 아님'),
    judge(w, 'rag'), piiCheckCell(w.ofType('Collection')), na(), fact(ok('업로드 이력')), na(),
  ] });
  if (has('FileStore')) rows.push({ id: 'fs', label: '파일 저장소', type: 'FileStore', cells: [approval(w, 'filestore.upload'), judge(w, 'file'), content(w, 'upload', '업로드'), na(), fact(ok('파일 이력 · 보관 기한')), na()] });
  if (has('ApiTool')) {
    const hosts = w.setting('XGEN_API_TARGET_ALLOW_HOSTS');
    const approved = w.ofType('ApiTool').filter((a) => a.props.approvedOnly).length;
    rows.push({ id: 'api', label: 'API 도구', type: 'ApiTool', cells: [
      approval(w, 'api.register'), judge(w, 'api'), content(w, 'model_input', '도구 결과'),
      hosts ? (hosts.props.value ? ok('대상 호스트 허용 목록') : warn('대상 호스트 비어 있음 · 경고만')) : approved ? ok(`승인된 호출만 ${approved}개`) : warn('호출 대상 제한 없음'),
      fact(ok('호출 기록')), na(),
    ] });
  }
  if (has('McpServer')) rows.push({ id: 'mcp', label: 'MCP 서버', type: 'McpServer', cells: [approval(w, 'mcp.connect'), judge(w, 'mcp'), content(w, 'model_input', '도구 결과'), mcpWhere(w.ofType('McpServer')), fact(ok('MCP 호출 기록')), na()] });
  const sbxTools = w.ofType('AgentTool').filter((t) => t.props.location === 'sandbox');
  if (sbxTools.length) rows.push({ id: 'shell', label: '샌드박스 도구(셸 · 파일 쓰기 · 도구 만들기 · 앱)', type: 'AgentTool', cells: [
    w.action('tool.publish') ? (w.action('tool.publish')!.props.required ? ok('만든 도구 게시는 결재') : warn('만든 도구 게시 결재 안 함')) : na(),
    na('샌드박스 안 · 판정 대상 아님'), content(w, 'sandbox', '샌드박스 결과'), egress(), fact(ok('샌드박스 사용 현황')), usage(sandboxes),
  ] });
  // Geny 자원 · 모델 · 토큰 한도: 그 Object 가 있는 데이터에서만 행을 만든다
  if (sandboxes.length) rows.push({ id: 'sandbox', label: '샌드박스', type: 'AgentSandbox', cells: [
    approval(w, 'agent.resources'), na('샌드박스 안 · 판정 대상 아님'), content(w, 'sandbox', '샌드박스 결과'), egress(),
    closed('RESOURCE_ADMIN_AUDIT') ? ok('한도 변경 이력') : warn('삭제 · 초기화는 로그만'), usage(sandboxes),
  ] });
  if (has('Workspace')) {
    const spaces = w.ofType('Workspace');
    const over = spaces.filter((x) => usageState(x) === 'over').length;
    const held = spaces.reduce((n, x) => n + (Number(x.props.heldFiles) || 0), 0);
    rows.push({ id: 'workspace', label: '작업 공간', type: 'Workspace', cells: [
      approval(w, 'agent.resources'), na(), content(w, 'upload', '업로드'), encrypt(), fact(ok('파일 출처 · 버전 · 한도 변경 이력')),
      over ? bad(`한도 초과 ${over}개${held ? ` · 보류 파일 ${held}개` : ''}`) : held ? warn(`보류 파일 ${held}개`) : usage(spaces),
    ] });
  }
  if (has('Snapshot')) rows.push({ id: 'snapshot', label: '보관본', type: 'Snapshot', cells: [
    approval(w, 'resource.purge'), na(), na(), encrypt(),
    closed('RESOURCE_ADMIN_AUDIT') ? ok('삭제 · 회수 기록') : warn('프로세스 로그만'),
    closed('RESOURCE_LIMIT_ADMIN') ? ok('운영 설정 상한') : warn('배포 설정 상한'),
  ] });
  const pkg = kind('pkg');
  if (pkg) rows.push({ id: 'package', label: '패키지 · 파이썬 환경', type: 'ResourceKind', cells: [
    approval(w, 'package.install'), na('판정 대상 아님'), na(),
    !closed('SANDBOX_PACKAGE_ALLOWLIST') ? bad('허용 목록 없음') : w.setting('PIP_INDEX_URL')?.props.value === 'mirror' ? ok('허용 목록 · 사내 미러') : warn('허용 목록 · 공용 저장소'),
    pkg.props.changeLog === 'none' ? warn('설치 기록 없음') : ok('설치 기록'), na(),
  ] });
  if (has('LlmModel')) {
    // 쓰이는 외부 모델만 센다(규칙 model-external · model-no-quota 와 같은 대상)
    const external = w.ofType('LlmModel').filter((m) => m.props.network === 'external' && w.in(m.id, 'uses').some((a) => a.type === 'Agent'));
    const open = external.filter((m) => m.props.roleScope === 'all').length;
    const uncapped = external.filter((m) => !modelCapped(w, m)).length;
    rows.push({ id: 'model', label: '모델', type: 'LlmModel', cells: [
      approval(w, 'model.change'),
      open ? warn(`외부 모델 ${open}개 모든 역할 허용`) : external.length ? ok('허용 역할 지정') : na('외부 모델 없음'),
      content(w, 'model_input', '모델 입력'),
      external.length ? warn(`외부 모델 ${external.length}개 사용`) : ok('내부 모델만'),
      fact(ok('카탈로그 변경 기록')),
      uncapped ? warn(`모델별 한도 없음 ${uncapped}개`) : external.length ? ok('모델별 한도 설정') : na('외부 모델 없음'),
    ] });
  }
  if (has('TokenQuotaPolicy')) {
    const cov = coverage(w);
    rows.push({ id: 'token-user', label: '토큰 한도(사용자 · 역할)', type: 'TokenQuotaPolicy', cells: [
      approval(w, 'quota.policy'), na(), na(), na(),
      closed('TOKEN_QUOTA_AUDIT_VIEW') ? ok('변경 · 차단 기록 조회') : warn('기록 조회 화면 없음'),
      cov.uncovered.length ? bad(`한도 밖 사용자 ${cov.uncovered.length}명`) : cov.warnOnly.length ? warn(`경고만 ${cov.warnOnly.length}명`) : ok('모든 사용자 차단 한도'),
    ] });
  }
  if (has('Exposure')) {
    // 노출하는 대상이 있는 경로만 본다
    const open = w.ofType('Exposure').filter((e) => w.out(e.id, 'exposes').length > 0);
    rows.push({ id: 'token-deploy', label: '토큰 한도(배포 · 앱 호출)', type: 'Exposure', cells: [
      na('배포 결재를 따름'), na(), na(), na(),
      !open.length ? na() : open.every((e) => e.props.metered) ? ok('호출 기록') : warn('호출 기록 없음'),
      !open.length ? na() : open.every((e) => e.props.callerQuota === true) ? ok('호출자별 한도') : bad('주인 할당량 · 호출자별 한도 없음'),
    ] });
  }
  if (w.ofType('TokenDepth').some((d) => d.props.key === 'turn')) rows.push({ id: 'turn', label: '실행 예산(턴)', type: 'TokenDepth', cells: [
    na('결재 대상 아님'), na(), na(), na(), fact(ok('실행 기록')),
    closed('EXECUTION_MAX_TOKENS') ? ok('토큰 · 비용 한도') : warn('횟수 · 시간 한도만'),
  ] });
  if (kind('chatshare')) rows.push({ id: 'chat-share', label: '대화 공유', type: 'ResourceKind', cells: [
    approval(w, 'chat.share'), na(), na(),
    closed('SHARE_PUBLIC_AUDIENCE') ? ok('누구나 범위 차단') : bad('누구나 범위 허용'),
    fact(warn('열람 기록 없음')), na(),
  ] });
  if (w.ofType('AgentTool').some((t) => t.props.family === 'memory')) rows.push({ id: 'memory', label: 'Geny 기억', type: has('AgentMemory') ? 'AgentMemory' : 'AgentTool', cells: [na('결재 대상 아님'), na('판정 대상 아님'), content(w, 'memory', '기억 쓰기'), na(), fact(ok('기억 기록')), limitOf(kind('memory'), '용량 한도 없음')] });
  const msg = w.objects.find((o) => o.type === 'ToolBundle' && Array.isArray(o.props.effects) && (o.props.effects as string[]).includes('outbound') && !(o.props.effects as string[]).includes('read'));
  if (msg) {
    const smtp = w.setting('SMTP_ALLOWED_DOMAINS');
    rows.push({ id: 'mail', label: '메일 발송', type: 'ToolBundle', cells: [
      na('결재 대상 아님'), judge(w, msg.title), content(w, 'model_input', '보낼 내용'),
      smtp?.props.value ? (msg.props.hitl ? ok(`${smtp.props.value} · 발송 전 확인`) : warn(`${smtp.props.value} · 확인 없이 발송`)) : bad('허용 도메인 없음'),
      fact(warn('발송 기록만')), na(),
    ] });
  }
  if (has('Schedule')) {
    const sch = w.ofType('Schedule');
    const orig = sch.filter((s) => s.props.runsVersion === 'original').length;
    const pub = sch.filter((s) => s.props.runsVersion === 'publication').length;
    rows.push({ id: 'schedule', label: '예약 작업', type: 'Schedule', cells: [
      orig ? bad('에이전트 원본으로 실행') : pub ? ok('승인된 발행본으로 실행') : na('실행 버전 기록 없음'),
      w.setting('TOOL_PERMISSION')?.props.exists === false ? bad('도구 권한 기능 없음') : judge(w, '에이전트'), content(w, 'model_input', '모델 입력'), na(), fact(ok('예약 실행 이력')),
      limitOf(kind('schedule'), '개수 한도 없음'),
    ] });
  }
  if (has('ToolException')) {
    const ex = w.ofType('ToolException');
    const act = ex.filter((x) => x.props.status === 'active').length;
    const stale = ex.filter((x) => x.props.status === 'version_changed').length;
    rows.push({ id: 'exception', label: '워크플로 예외', type: 'ToolException', cells: [
      approval(w, 'toolperm.exception'), ok(`사용자 · 워크플로 · 버전 · 기간 지정(사용 중 ${act})`), na(), na(),
      stale ? warn(`버전 변경 ${stale}건 · 부여 · 회수 기록`) : ok('부여 · 회수 기록'), na(),
    ] });
  }
  if (has('DataCategory')) {
    const grants = w.links.filter((l) => l.type === 'grantedTo').length;
    rows.push({ id: 'category', label: '데이터 분류', type: 'DataCategory', cells: [na('결재 대상 아님'), grants ? ok(`역할별 열람 허용 ${grants}건`) : warn('열람 허용 없음'), fact(ok('분류별 마스킹')), na(), fact(ok('데이터 접근 기록')), na()] });
  }
  return rows;
}
