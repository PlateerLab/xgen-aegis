// 오브젝트 한 줄 요약(그래프 알약의 부제)과 상태 색.

import { fmtMB, fmtSetting, fmtTokens, fmtValue, usageState } from './schema';
import type { Finding } from './rules';
import type { Obj, World } from './world';
import { itemGaps } from './lineage';

export type Tone = 'ok' | 'warn' | 'bad' | 'muted' | 'info';

export interface Summary {
  sub: string;
  tone?: Tone;
  chips: { text: string; tone: Tone }[];
}

const STAGE_TONE: Record<string, Tone> = { deployed: 'ok', pending: 'info', idle: 'muted', rejected: 'bad', revoked: 'muted' };

export function summarize(o: Obj, w: World, findings: Finding[]): Summary {
  const chips: Summary['chips'] = [];
  const p = o.props;
  let sub = '';
  let tone: Tone | undefined;
  switch (o.type) {
    case 'Agent': {
      const owner = w.in(o.id, 'owns')[0];
      sub = owner ? `${owner.title}` : '';
      chips.push({ text: fmtValue('Agent', 'stage', p.stage), tone: STAGE_TONE[String(p.stage)] ?? 'muted' });
      if (p.variant && p.variant !== 'original') chips.push({ text: fmtValue('Agent', 'variant', p.variant), tone: 'info' });
      if (p.riskGrade && p.riskGrade !== 'none') chips.push({ text: fmtValue('Agent', 'riskGrade', p.riskGrade), tone: p.riskGrade === 'high' || p.riskGrade === 'critical' ? 'bad' : p.riskGrade === 'medium' ? 'warn' : 'ok' });
      else if (p.stage === 'deployed') chips.push({ text: '등급 없음', tone: 'bad' });
      break;
    }
    case 'Person': sub = String(p.department ?? ''); break;
    case 'Department': sub = `${p.headcount ?? ''}명`; break;
    case 'Role': sub = String(p.key ?? ''); break;
    case 'ApprovalAction': {
      if (p.exists === false) { sub = '결재 행위 없음'; tone = 'bad'; break; }
      if (!p.required) { sub = '결재 안 함'; tone = 'warn'; break; }
      const line = w.out(o.id, 'routesTo')[0];
      sub = `필수 · ${line ? line.title : '결재선 요청자 선택'}`;
      tone = 'ok';
      break;
    }
    case 'ApprovalLine': {
      sub = `${p.order ?? ''}`;
      tone = p.approverType === 'role' ? 'ok' : undefined;
      break;
    }
    case 'ApprovalForm': sub = p.hasEvaluation ? '평가지 포함' : '평가지 없음'; tone = p.hasEvaluation ? 'ok' : 'warn'; break;
    case 'EvaluationForm': sub = p.inApproval ? '배포 결재 안에서 작성' : '결재와 별도 작성'; tone = p.inApproval ? 'ok' : 'warn'; break;
    case 'ControlPolicy': {
      if (!p.enabled) { sub = '사용 안 함'; tone = 'bad'; break; }
      sub = fmtValue('ControlPolicy', 'points', p.points);
      if (p.failOpen) { sub += ' · 실패한 경우 통과'; tone = 'warn'; } else tone = 'ok';
      break;
    }
    case 'Setting': {
      if (p.exists === false) { sub = p.value ? `${fmtSetting(p.value, String(p.key))} · 스위치 없음` : '기능 없음'; tone = 'bad'; break; }
      sub = fmtSetting(p.value, String(p.key));
      break;
    }
    case 'ToolBundle': {
      const roles = w.in(o.id, 'allows').length;
      const judge = w.setting('TOOL_PERMISSION');
      if (p.locked) { sub = '잠김 · 열 수 없음'; tone = 'bad'; }
      else if (judge?.props.value === 'off') { sub = '판정 사용 안 함'; tone = 'muted'; }
      else sub = roles ? `허용 역할 ${roles}개` : '허용 역할 없음(기본 닫힘)';
      if (p.hitl) sub += ' · 실행 전 확인';
      break;
    }
    case 'AgentTool': sub = `${fmtValue('AgentTool', 'location', p.location)}${p.releaseTurn === 'removed' ? ' · 제한 턴 제외' : ''}`; break;
    case 'Sandbox': {
      const deny = (p.egressDeny as string[] | undefined) ?? [];
      sub = `${fmtValue('Sandbox', 'mode', p.mode)} · ${deny.length ? `차단 ${fmtValue('Sandbox', 'egressDeny', deny)}` : p.egressControl === 'none' ? fmtValue('Sandbox', 'egressControl', 'none') : '나가는 통신 통제 확인 안 됨'}`;
      tone = deny.includes('corp_db') && deny.includes('platform_internal') ? 'ok' : 'warn';
      break;
    }
    case 'AgentApp': {
      const api = !p.apiStage || p.apiStage === 'none' ? fmtValue('AgentApp', 'apiStage', 'none') : `API ${fmtValue('AgentApp', 'apiStage', p.apiStage)}`;
      sub = `${fmtValue('AgentApp', 'audience', p.audience)} · ${api}`;
      if (p.audience === 'public') tone = 'warn';
      break;
    }
    case 'Exposure': {
      const auth = (p.auth as string[] | undefined) ?? [];
      sub = `${fmtValue('Exposure', 'auth', auth)}${p.versionPinned ? ' · 버전 고정' : ''}`;
      if ((auth.includes('none') || auth.includes('share_token')) && p.rateLimited !== true) tone = 'bad';
      break;
    }
    case 'ReleaseRecord': sub = `${p.fromVersion ?? ''} · ${p.at ?? ''}`; if (Array.isArray(p.warnings) && p.warnings.length) tone = 'warn'; break;
    case 'SshServer': sub = `${fmtValue('SshServer', 'registeredBy', p.registeredBy)} 등록`; break;
    case 'AgentSandbox':
    case 'Workspace': {
      const limit = p.quotaMB === 0 ? '제한 없음' : typeof p.quotaMB === 'number' ? `한도 ${fmtMB(p.quotaMB)}` : '';
      sub = [typeof p.usedMB === 'number' ? `사용 ${fmtMB(p.usedMB)}` : '', limit].filter(Boolean).join(' / ');
      if (typeof p.heldFiles === 'number' && p.heldFiles > 0) sub += ` · 보류 ${p.heldFiles.toLocaleString('ko-KR')}개`;
      const state = usageState(o);
      tone = state === 'over' ? 'bad' : state === 'near' || state === 'unlimited' ? 'warn' : undefined;
      break;
    }
    case 'Snapshot': sub = [typeof p.sizeMB === 'number' ? fmtMB(p.sizeMB) : '', typeof p.partitions === 'number' ? `구획 ${p.partitions}` : ''].filter(Boolean).join(' · '); break;
    case 'AgentMemory': sub = p.readOnly ? '읽기 전용' : '에이전트 기억'; break;
    case 'ResourceKind': sub = `${fmtValue('ResourceKind', 'unit', p.unit)} · ${fmtValue('ResourceKind', 'limitBy', p.limitBy)}`; tone = p.limitBy === 'none' ? 'warn' : undefined; break;
    case 'TokenDepth': {
      const n = w.in(o.id, 'atDepth').filter((x) => x.props.active === true).length;
      sub = n ? `정책 ${n}개` : '정책 없음';
      break;
    }
    case 'TokenQuotaPolicy': {
      if (p.active !== true) { sub = p.origin === 'recommended' ? '권고 · 미등록' : '꺼짐'; tone = 'muted'; break; }
      sub = `${fmtValue('TokenQuotaPolicy', 'period', p.period)} · ${fmtValue('TokenQuotaPolicy', 'scope', p.scope)} · 한도 ${fmtTokens(p.tokenLimit)} · ${fmtValue('TokenQuotaPolicy', 'onExceed', p.onExceed)}`;
      tone = p.onExceed === 'warn' ? 'warn' : undefined;
      break;
    }
    case 'AuthKey': {
      sub = `${fmtValue('AuthKey', 'storage', p.storage)} · ${fmtValue('AuthKey', 'lifetime', p.lifetime)}`;
      tone = p.adminReadable === true ? 'bad' : (p.storage === 'plain' || p.storage === 'env') && p.lifetime === 'none' ? 'warn' : undefined;
      break;
    }
    case 'QuotaUsage': sub = `${fmtTokens(p.usedTokens)} 토큰`; break;
    case 'ResourceChange': {
      // 값이 없는 한도는 플랫폼 기본값을 따르는 상태다
      const mb = (key: 'fromMB' | 'toMB') => (typeof p[key] === 'number' ? fmtValue('ResourceChange', key, p[key]) : '기본값');
      sub = `${fmtValue('ResourceChange', 'target', p.target)} · ${mb('fromMB')} → ${mb('toMB')} · ${p.at ?? ''}`;
      break;
    }
    case 'Schedule': sub = `${p.cron ?? ''}${p.runsVersion ? ' · ' + fmtValue('Schedule', 'runsVersion', p.runsVersion) : ''}`; break;
    case 'DbConnection': sub = `${p.dbType} · ${fmtValue('DbConnection', 'access', p.access)}`; tone = p.access === 'read_only' ? undefined : 'warn'; break;
    case 'Collection': sub = `문서 ${fmtValue('Collection', 'docs', p.docs)}건`; break;
    case 'FileStore': sub = `보관 ${p.retentionDays}일`; break;
    case 'ApiTool': sub = p.approvedOnly ? '승인된 호출만' : `${fmtValue('ApiTool', 'registeredBy', p.registeredBy)} 등록`; tone = p.approvedOnly ? 'ok' : undefined; break;
    case 'McpServer': sub = `${fmtValue('McpServer', 'location', p.location)} · ${fmtValue('McpServer', 'catalog', p.catalog)}`; break;
    case 'LlmModel': {
      sub = `${p.provider} · ${fmtValue('LlmModel', 'network', p.network)}`;
      if (p.catalog && p.catalog !== 'enabled') sub += ` · ${fmtValue('LlmModel', 'catalog', p.catalog)}`;
      tone = p.network === 'external' ? 'warn' : undefined;
      break;
    }
    case 'DataCategory': sub = fmtValue('DataCategory', 'sensitivity', p.sensitivity); tone = p.sensitivity === 'personal' || p.sensitivity === 'credit' ? 'warn' : undefined; break;
    case 'ApprovalRequest': {
      // 진행 중인 문서는 대기 일수를, 로컬에서 만든 문서는 앞에 「로컬」을 보인다
      const state = p.status === 'pending' && typeof p.waitDays === 'number' ? `결재 대기 ${p.waitDays.toLocaleString('ko-KR')}일` : fmtValue('ApprovalRequest', 'status', p.status);
      sub = `${p.local === true ? '로컬 · ' : ''}${state} · ${p.step}`;
      tone = p.status === 'approved' ? 'ok' : p.status === 'pending' ? 'info' : p.status === 'canceled' ? 'muted' : 'bad';
      break;
    }
    case 'RiskAssessment': sub = `${fmtValue('RiskAssessment', 'grade', p.grade)} · ${p.score}점`; tone = p.grade === 'high' || p.grade === 'critical' ? 'bad' : p.grade === 'medium' ? 'warn' : 'ok'; break;
    case 'Inspection': sub = `${fmtValue('Inspection', 'cycle', p.cycle)} · ${fmtValue('Inspection', 'result', p.result)}`; tone = p.result === 'overdue' || p.result === 'urgent-action' ? 'bad' : p.result === 'needs-improvement' ? 'warn' : 'ok'; break;
    case 'PolicyEvent': sub = `30일 ${p.count30d}건`; break;
    case 'ToolException': sub = `${fmtValue('ToolException', 'status', p.status)} · ${p.version ?? ''} · ~${p.until ?? ''}`; tone = p.status === 'active' ? 'info' : p.status === 'version_changed' ? 'warn' : 'muted'; break;
    case 'ToolDecision': sub = typeof p.policyChanges === 'number' ? `설정 변경 ${p.policyChanges}건` : `통과 ${p.pass} · 위반 ${p.violation} · 막힘 ${p.blocked}`; break;
  }
  const hits = itemGaps(w, findings, o.id).length;
  if (hits && o.type === 'Agent') chips.push({ text: `보완 항목 ${hits}`, tone: 'bad' });
  return { sub, tone, chips };
}
