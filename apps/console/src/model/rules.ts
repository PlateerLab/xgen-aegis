// 규칙: 스키마의 속성과 링크만 보고 통제 공백을 찾는다. 사례 이름으로 갈라지는 규칙은 없다.
// 같은 규칙이 실데이터 · dev-Geny 예시 · 은행 사례에서 다른 결과를 내는 것이 곧 사례의 차이다.

import type { Obj } from './world';
import { fmtMB, fmtSetting, fmtValue, NEAR_PCT, POLICY, partialLabel, placeOfType, usageState, isOffValue } from './schema';
import { World } from './world';
import { runners } from './toolJudge';
import { coverage, membersOf } from './tokenJudge';
import { INFRA_RULES } from './rulesInfra';

export type Severity = 'high' | 'mid' | 'low';
export type FindingKind = 'setting' | 'product' | 'ops';
export type Category = 'approval' | 'tool' | 'content' | 'isolation' | 'evidence' | 'budget' | 'access';

export interface Finding {
  id: string;
  rule: string;
  title: string;
  severity: Severity;
  kind: FindingKind;
  category: Category;
  affected: string[];
  anchor?: string;
  detail: string;
  fix: string;
  where: string;
  /** 이 공백을 낸 규칙이 훑은 종류 가운데 원본을 일부만 읽은 종류(읽은 것만으로 낸 공백) */
  partial?: string[];
}

export interface Rule {
  id: string;
  title: string;
  category: Category;
  when: string;
  run: (w: World) => Finding[];
}

export const CATEGORY_LABEL: Record<Category, string> = {
  approval: '결재 누락',
  tool: '도구 권한 판정 누락',
  content: '내용 통제 누락',
  isolation: '샌드박스 · 외부 전송 · 외부 노출',
  evidence: '평가 · 점검 · 기록 누락',
  budget: '자원 · 토큰 한도 누락',
  access: '관리 권한 분리 누락',
};

/** 화면이 통제 공백을 주제별로 세는 규칙 묶음(자원 · 토큰 한도 · 모델 · 인증 토큰과 키). */
export const RESOURCE_RULES: string[] = ['resource-quota', 'resource-nolimit', 'resource-unmanaged', 'resource-unlogged', 'resource-invisible', 'resource-orphan', 'runner-token', 'pkg-public', 'storage-encryption', 'vm-backend'];
export const TOKEN_RULES: string[] = ['token-uncovered', 'token-warn-only', 'token-zero-limit', 'token-attribution', 'turn-budget', 'aichat-quota'];
export const MODEL_RULES: string[] = ['model-external', 'model-no-quota', 'model-unlisted', 'model-endpoint-override', 'llm-key-shared'];
export const KEY_RULES: string[] = ['auth-key', 'admin-session'];

export const KIND_LABEL: Record<FindingKind, string> = { setting: '설정으로 해결', product: '제품 보강', ops: '운영 조치' };
export const SEVERITY_LABEL: Record<Severity, string> = { high: '높음', mid: '보통', low: '낮음' };

/** 결재 행위의 무게: 행위 키 끝의 동사(제품의 이름 짓는 관례)로 정한다. 바깥이나 다른 사람에게 여는 행위는 높음,
 * 만들기 · 올리기 · 고치기는 낮음, 그 밖은 보통. 설치에 새 행위가 생겨도 같은 기준을 쓴다 */
const OPEN_VERB = /(deploy|release|share|publish|connect|register|write|network|expose)$/;
const LIGHT_VERB = /(create|upload|update|embed)$/;
const actionWeight = (key: string): Severity => { const verb = key.split('.').pop() ?? ''; return OPEN_VERB.test(verb) ? 'high' : LIGHT_VERB.test(verb) ? 'low' : 'mid'; };
/** 바깥에 닿는 묶음: 외부 전송 · 실행 · 회사 DB 접근 성격(배포 API 가 배포 단위 허용 범위 없이 쓰면 안 된다). */
const reachesOut = (b: Obj) => list(b.props.effects).some((e) => e === 'outbound' || e === 'execute' || e === 'database');
/** 밖으로 내보내기만 하는 묶음(메일 · 메시지 보내기). */
const sendsOut = (b: Obj) => { const fx = list(b.props.effects); return fx.includes('outbound') && !fx.includes('read'); };

const agents = (w: World) => w.ofType('Agent');
const ids = (xs: Obj[]) => [...new Set(xs.map((x) => x.id))];
const agentsUsing = (w: World, types: string[]) => agents(w).filter((a) => w.out(a.id).some((o) => types.includes(o.type)));
const policy = (w: World, t: string) => w.find('ControlPolicy', (o) => o.props.policyType === t);
const hasPoint = (o: Obj | undefined, p: string) => Array.isArray(o?.props.points) && (o!.props.points as string[]).includes(p);
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
/** 이름의 마지막 글자 받침에 맞는 조사(이/가 · 은/는 · 을/를). */
const josa = (s: string, withFinal: string, without: string) => {
  const c = s.charCodeAt(s.length - 1);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? withFinal : without;
};
/** 「으로 · 로」: 받침이 없거나 ㄹ 받침이면 「로」. */
const euro = (s: string) => {
  const c = s.charCodeAt(s.length - 1);
  const final = c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 : 0;
  return final && final !== 8 ? '으로' : '로';
};
/** 자원 종류를 자원 키로 찾는다. */
const kindOf = (w: World, key: string) => w.find('ResourceKind', (o) => o.props.key === key);
/** 자원 종류를 다루는 도구(handles)를 쓰는 에이전트. */
const kindAgents = (w: World, kinds: Obj[]) => kinds.flatMap((k) => w.in(k.id, 'handles')).flatMap((t) => w.in(t.id, 'callsTool')).filter((a) => a.type === 'Agent');
/** 샌드박스 · 작업 공간 · 보관본을 가진 에이전트. */
const resourceAgents = (w: World, x: Obj) => [...w.in(x.id, 'hasResource'), ...w.in(x.id, 'storesIn')].filter((a) => a.type === 'Agent');
/** 모델을 쓰는 에이전트. */
const modelUsers = (w: World, m: Obj) => w.in(m.id, 'uses').filter((a) => a.type === 'Agent');
/**
 * 그 모델에만 적용되는 활성 차단 정책이 그 모델을 쓰는 사용자 전체에 닿음(통제 매트릭스 · 권고 정책 생성도 같은 조건을 쓴다).
 * 대상 유형이 모든 사용자 · 모든 비 관리자인 정책이 있거나, 역할 · 사용자 정책의 대상이 그 모델을 쓰는 Geny 의 소유자를 모두 포함하는 경우다.
 */
export const modelCapped = (w: World, m: Obj) => {
  const caps = w.in(m.id, 'forModel').filter((p) => p.props.active === true && p.props.onExceed === 'block' && Number(p.props.tokenLimit) >= 1);
  if (!caps.length) return false;
  if (caps.some((p) => p.props.targetType === 'all_users' || p.props.targetType === 'non_superusers')) return true;
  const owners = ids(modelUsers(w, m).flatMap((a) => w.in(a.id, 'owns').filter((x) => x.type === 'Person')));
  if (!owners.length) return false;
  const covered = new Set(caps.flatMap((p) => { const t = w.out(p.id, 'limits')[0]; return !t ? [] : t.type === 'Person' ? [t.id] : w.in(t.id, 'hasRole').map((x) => x.id); }));
  return owners.every((id) => covered.has(id));
};
/** 숫자 값인 운영 설정의 값. 비어 있거나 숫자가 아니면 null. */
const settingNum = (s: Obj | undefined) => {
  const v = String(s?.props.value ?? '').trim();
  return v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
};
export type ControlState = 'missing' | 'open' | 'closed';
/**
 * 통제 설정의 상태(통제 매트릭스도 같은 판정을 쓴다). missing: 제품에 없음, open: 제품에 있지만 닫힌 값이 아님, closed: 통제 적용.
 * 회사 상한은 상한 밖 묶음이 하나라도 있으면, 한 턴 한도는 값이 0 이 아니면 닫힌 것으로 본다. 설정 Object 가 없으면 null.
 */
export function controlState(w: World, key: string): ControlState | null {
  const s = w.setting(key);
  if (!s) return null;
  if (s.props.exists === false) return 'missing';
  // 통제 값은 그 설정의 사실이 적는다(closedValue · closedWhen). 통제 값을 모르는 설정은 판정하지 않는다
  const value = String(s.props.value ?? '').trim();
  if (s.props.closedWhen === 'set') return value ? 'closed' : 'open';
  if (s.props.closedWhen === 'nonzero') return settingNum(s) === 0 ? 'open' : 'closed';
  if (typeof s.props.closedValue !== 'string') return null;
  return value === s.props.closedValue ? 'closed' : 'open';
}
/** 열린 통제 설정의 분류 · 조치 · 위치: 제품에 없으면 제품 보강, 제품에 있으면 닫힌 값으로 변경한다. */
const controlFix = (s: Obj, state: ControlState, productFix: string, settingFix?: string): Pick<Finding, 'kind' | 'fix' | 'where'> => {
  if (state === 'missing') return { kind: 'product', fix: productFix, where: '제품 보강' };
  const closed = fmtSetting(s.props.closedValue, String(s.props.key));
  return { kind: 'setting', fix: settingFix ?? `${s.title} 값을 「${closed}」${euro(closed)} 변경합니다.`, where: String(s.props.menu ?? '') };
};
/** 외부에서 열 수 있는 앱(API 가 열렸거나 공유 범위가 있음). */
const appOpen = (x: Obj) => x.props.apiStage === 'open' || (x.props.audience != null && x.props.audience !== 'none');
/** 도구 권한 판정 기능이 제품에 있음. */
const tpExists = (w: World) => {
  const s = w.setting('TOOL_PERMISSION');
  return s && s.props.exists !== false ? s : undefined;
};
/** 일하는 곳을 읽지 못한 에이전트가 있을 때 판정 불가 · 공백 설명에 쓰는 이름(읽지 못한 원본이지 없는 값이 아니다). */
const PLACE_UNREAD = 'partial:에이전트별 일하는 곳(에이전트 컴퓨터 목록)';
/** 공백을 낸 규칙이 일부 에이전트를 정하지 못했을 때 설명 끝에 붙이는 말(일부만 읽음). */
const placeNote = (n: number) => (n ? ` 일하는 곳을 확인하지 못한 에이전트 ${n}개는 빼고 판정했습니다(일부만 읽음).` : '');
/**
 * 에이전트가 나가는 통신을 막는 장치가 없는 기존 샌드박스에서 일할 수 있는가(참 · 거짓, 읽은 값으로 정하지 못하면 undefined).
 * 에이전트 컴퓨터(vm) 에이전트도 기존 샌드박스에 닿는 길이 둘 있다(제품 vm_sandbox.choose_backend):
 * 동결본이 아닌 에이전트의 배포 대화(chat:)는 늘 기존 샌드박스이고, 나가는 통신을 좁히지 않은(전체 허용 · 예전 설정) 에이전트는
 * 넘기기(XGEN_VM_FALLBACK, 빈 값은 켬)가 꺼져 있지 않으면 컴퓨터에 닿지 않거나 준비하지 못할 때 기존 샌드박스로 넘어간다.
 */
const inSandbox = (w: World, a: Obj): boolean | undefined => {
  if (a.props.workPlace === 'sandbox') return true;
  if (a.props.workPlace !== 'vm') return undefined;
  // 동결본의 배포 대화는 동결 기록(vm_frozen)이 정하고 관리 API 로 읽지 못한다
  const stage = a.props.stage;
  const chat = stage === 'deployed' ? (a.props.variant === 'frozen' ? undefined : true) : stage === undefined || stage === 'unknown' ? undefined : false;
  if (chat) return true;
  const mode = a.props.egressMode;
  let fallback: boolean | undefined;
  if (mode === 'block' || mode === 'allowlist') fallback = false;
  else if (mode === 'open' || mode === 'legacy') {
    const s = w.find('Setting', (x) => x.props.key === 'XGEN_VM_FALLBACK');
    fallback = s ? !/^(off|0|false|no)$/i.test(String(s.props.value ?? '').trim()) : undefined;
  }
  if (fallback) return true;
  return chat === false && fallback === false ? false : undefined;
};

/** 기존 샌드박스에 닿는 에이전트 가운데 에이전트 컴퓨터에서 일하는 에이전트: 그 근거(코드 사실 rk-vm)와, 어느 길로 닿는지 적는 말 */
const vmVia = (w: World, here: Obj[]): { kind?: Obj; via: string } => {
  const vm = here.filter((a) => a.props.workPlace === 'vm');
  if (!vm.length) return { via: '' };
  const chat = vm.filter((a) => a.props.stage === 'deployed' && a.props.variant !== 'frozen').length;
  const fallback = vm.length - chat;
  const via = [
    chat ? ` 에이전트 컴퓨터에서 일하는 에이전트 ${chat}개도 배포 대화는 기존 샌드박스에서 돌아 같은 경로가 열립니다.` : '',
    fallback ? ` 에이전트 컴퓨터에서 일하는 에이전트 ${fallback}개는 에이전트 컴퓨터에 닿지 못할 때 기존 샌드박스로 넘어가 같은 경로가 열립니다.` : '',
  ].join('');
  return { kind: kindOf(w, 'vm'), via };
};

/** 외부 노출 경로 하위 판정: 조건 · 등급 · 분류 · 제목 · 설명 · 조치. */
const EXPOSURE_CHECKS: { id: string; hit: (e: Obj, auth: string[]) => boolean; severity: Severity; category: Category; title: string; detail: string; fix: string }[] = [
  {
    id: 'exposure-anon', hit: (e, auth) => (auth.includes('none') || auth.includes('share_token')) && e.props.rateLimited !== true, severity: 'high', category: 'isolation',
    title: '로그인 없이 서버 코드 실행',
    detail: '로그인하지 않은 호출자가 요청 한도 없이 에이전트 · 앱의 서버 코드를 실행합니다. 주인 권한으로 실행되고, LLM 비용은 주인 할당량에서 나갑니다.',
    fix: '요청 한도를 두고, 기계 호출은 키 · 버전이 있는 주소로만 받습니다.',
  },
  {
    id: 'exposure-unpinned', hit: (e) => e.props.versionPinned === false, severity: 'mid', category: 'isolation',
    title: '버전 고정 없음',
    detail: '에이전트가 앱 파일을 고치면 그 즉시 이 경로의 응답이 바뀝니다. 결재를 거친 버전이 아닌 작업본이 응답합니다.',
    fix: '승인된 버전으로만 응답하게 합니다.',
  },
  {
    id: 'exposure-keyplain', hit: (e) => e.props.keyStorage === 'plain', severity: 'mid', category: 'isolation',
    title: '키 원문 보관',
    detail: '배포 키를 원문으로 저장하고, 주인은 원문을 다시 조회할 수 있습니다.',
    fix: '발급 시 한 번만 보여 주고 해시만 저장합니다.',
  },
  {
    id: 'exposure-unmetered', hit: (e) => e.props.metered === false, severity: 'mid', category: 'evidence',
    title: '호출 기록 없음',
    detail: '호출마다 누가 · 언제 · 무엇을 불렀는지 남지 않습니다.',
    fix: '호출 기록(키 끝자리 · 시각 · 상태 · 토큰)을 남깁니다.',
  },
  {
    id: 'exposure-keyshared', hit: (e, auth) => (auth.includes('deploy_key') || auth.includes('app_key')) && e.props.keyPerCaller === false, severity: 'low', category: 'isolation',
    title: '호출자 공용 키',
    detail: '키 하나를 여러 호출자가 함께 써서 호출자를 구분하거나 한 호출자만 차단할 수 없습니다.',
    fix: '호출자(연동)별 키를 발급하고 키별 한도를 둡니다.',
  },
  {
    id: 'exposure-convid', hit: (e) => e.props.conversationId === 'caller_scoped', severity: 'mid', category: 'isolation',
    title: '호출자가 정하는 대화 id',
    detail: '연동 호출자가 보낸 대화 id 로 대화 기록 · 첨부 · 샌드박스를 나눕니다. 같은 id 를 쓰는 최종 사용자끼리 기록이 섞이고, id 를 아는 사용자는 다른 대화에 들어갈 수 있습니다.',
    fix: '대화 id 를 서버가 발급하고 호출 주체(연동별 키 또는 세션)에 연결합니다.',
  },
  {
    id: 'exposure-noexpiry', hit: (e) => e.props.expiry === false, severity: 'low', category: 'evidence',
    title: '만료 없음',
    detail: '외부 노출에 만료 · 재승인 주기가 없어 한 번 열면 끌 때까지 열려 있습니다.',
    fix: '노출마다 만료일을 두고 만료 전에 재승인합니다.',
  },
];

export const RULES: Rule[] = [
  {
    id: 'approval-missing', title: '결재 행위가 없는 통로', category: 'approval',
    when: '결재 대상 행위.제품 지원 = 아니요 이고 그 행위를 거쳐야 할 대상이 있는 경우',
    run: (w) => w.ofType('ApprovalAction').filter((a) => a.props.exists === false).flatMap((a) => {
      const gated = w.in(a.id, 'gatedBy');
      if (!gated.length) return [];
      return [{
        id: `approval-missing:${a.props.key}`, rule: 'approval-missing', title: `${a.title}에 결재가 없음`, severity: (a.props.severity as Severity | undefined) ?? actionWeight(String(a.props.key)), kind: 'product' as const, category: 'approval' as const,
        affected: ids([...gated, ...gated.flatMap((g) => w.in(g.id, 'uses')), ...gated.filter((g) => g.type === 'AgentTool').flatMap((g) => w.in(g.id, 'callsTool')), ...gated.flatMap((g) => resourceAgents(w, g))]), anchor: a.id,
        detail: `${a.title}${josa(a.title, '은', '는')} 결재를 거치는 행위로 정의되어 있지 않습니다. 승인된 것만 운영에 들어오게 하려면 이 통로에도 결재가 필요합니다.`,
        fix: `결재 대상 행위에 「${a.title}」${josa(a.title, '을', '를')} 추가하고 결재선을 지정합니다.`,
        where: placeOfType('ApprovalAction'),
      }];
    }),
  },
  {
    id: 'approval-off', title: '결재 미설정 행위', category: 'approval',
    when: '결재 대상 행위.결재 필수 = 아니요 이고 그 행위를 거치는 대상이 있는 경우(에이전트 공유 제외)',
    run: (w) => w.ofType('ApprovalAction').filter((a) => a.props.exists !== false && a.props.required === false && a.props.key !== 'agent.share').flatMap((a) => {
      const gated = w.in(a.id, 'gatedBy');
      if (!gated.length) return [];
      const key = String(a.props.key);
      // 첫 배포는 결재 필수가 아닌데 재배포는 결재 필수인 역전
      const pair = /deploy$/.test(key) && !/redeploy$/.test(key) ? w.action(key.replace(/deploy$/, 'redeploy')) : undefined;
      const reversed = !!pair && pair.props.exists !== false && pair.props.required === true;
      // 누구나 볼 수 있게 열린 앱을 거치는 행위는 높음
      const publicApp = gated.some((g) => g.type === 'AgentApp' && g.props.audience === 'public');
      return [{
        id: `approval-off:${key}`, rule: 'approval-off', title: `${a.title}에 결재를 설정하지 않음`,
        severity: publicApp ? 'high' as const : actionWeight(key),
        kind: 'setting' as const, category: 'approval' as const, affected: ids(gated), anchor: a.id,
        detail: `${a.title}${josa(a.title, '이', '가')} 결재 없이 바로 효력을 가집니다.${reversed ? ' 재배포는 결재 필수인데 첫 배포는 결재 필수가 아닙니다.' : ''}${publicApp ? ' 누구나 볼 수 있게 공유된 앱이 있습니다.' : ''}`,
        fix: `${a.title}${josa(a.title, '을', '를')} 결재 필수로 두고 결재선을 지정합니다.`,
        where: placeOfType('ApprovalAction'),
      }];
    }),
  },
  {
    id: 'share-before-deploy', title: '배포 결재 없이 공유', category: 'approval',
    when: '설정 SHARE_POLICY = INDEPENDENT 이고 공유 = 예 · 배포 단계 ≠ 배포됨 인 에이전트가 있는 경우',
    run: (w) => {
      const s = w.setting('SHARE_POLICY');
      if (!s || s.props.value !== 'INDEPENDENT') return [];
      const share = w.action('agent.share');
      if (share?.props.required) return [];
      const hit = agents(w).filter((a) => a.props.shared && a.props.stage !== 'deployed');
      if (!hit.length) return [];
      return [{
        id: 'share-before-deploy', rule: 'share-before-deploy', title: '배포 결재 없이 공유로 열림', severity: 'high', kind: 'setting', category: 'approval',
        affected: ids(hit), anchor: share?.id ?? s.id,
        detail: '공유 정책이 배포와 무관해서, 결재 전 에이전트도 공유로 여러 사용자가 씁니다. 공유 대신 결재를 거친 배포로 여는 것이 권고 방향입니다.',
        fix: `${s.title} 값을 「배포 승인 후 공유」로 변경해 공유가 배포 결재를 따르게 합니다.`,
        where: placeOfType('Setting'),
      }];
    },
  },
  {
    id: 'superuser-exempt', title: '슈퍼유저 결재 면제', category: 'approval',
    when: '설정 APPROVAL_SUPERUSER_EXEMPT = true 인 경우',
    run: (w) => {
      const s = w.setting('APPROVAL_SUPERUSER_EXEMPT');
      if (!s || s.props.value !== 'true') return [];
      return [{
        id: 'superuser-exempt', rule: 'superuser-exempt', title: '슈퍼유저는 결재 없이 실행', severity: 'mid', kind: 'setting', category: 'approval',
        affected: ids(w.ofType('ApprovalAction').filter((a) => a.props.required)), anchor: s.id,
        detail: '슈퍼유저는 결재 필수 행위도 결재 없이 실행합니다. 관리자 계정으로 만든 에이전트는 결재 기록이 남지 않습니다.',
        fix: '슈퍼유저 면제를 해제합니다.',
        where: placeOfType('ApprovalAction'),
      }];
    },
  },
  {
    id: 'line-unlocked', title: '요청자가 선택하는 결재선', category: 'approval',
    when: '결재 대상 행위.결재 필수 = 예 이고 결재선 고정 = 아니요 인 경우',
    run: (w) => {
      const hit = w.ofType('ApprovalAction').filter((a) => a.props.exists !== false && a.props.required && !a.props.lineLocked);
      if (!hit.length) return [];
      return [{
        id: 'line-unlocked', rule: 'line-unlocked', title: '필수 결재의 결재선을 요청자가 선택', severity: 'high', kind: 'setting', category: 'approval',
        affected: ids(hit), anchor: hit[0].id,
        detail: `결재 필수 행위 ${hit.length}개가 결재선을 고정하지 않았습니다. 고정하지 않으면 기본 결재선은 결재 창을 미리 채울 뿐이고, 요청자가 공용 결재선이나 직접 만든 결재선으로 변경해 상신합니다.`,
        fix: '필수 행위마다 기본 결재선을 정하고 「결재선 고정」을 켭니다.',
        where: placeOfType('ApprovalAction'),
      }];
    },
  },
  {
    id: 'required-no-line', title: '기본 결재선 없는 필수 결재', category: 'approval',
    when: '결재 대상 행위.결재 필수 = 예 이고 기본 결재선이 없는 경우',
    run: (w) => {
      // 결재선으로 결재자를 정하는 행위만(자원 주인 · 권한 보유자가 결재하는 제품 판은 결재선이 없다)
      const hit = w.ofType('ApprovalAction').filter((a) => a.props.exists !== false && a.props.required && (a.props.approverRule ?? 'line') === 'line' && !w.out(a.id, 'routesTo').length);
      if (!hit.length) return [];
      return [{
        id: 'required-no-line', rule: 'required-no-line', title: '필수 결재인데 기본 결재선이 없음', severity: 'mid', kind: 'setting', category: 'approval',
        affected: ids(hit), anchor: hit[0].id,
        detail: `${hit.map((a) => a.title).join(', ')} 은(는) 결재가 필수인데 기본 결재선이 비어 있어, 요청마다 요청자가 결재선을 처음부터 선택합니다.`,
        fix: '행위마다 기본 결재선을 정하고 고정합니다.',
        where: placeOfType('ApprovalAction'),
      }];
    },
  },
  {
    id: 'superuser-many', title: '슈퍼유저 과다', category: 'approval',
    when: '사용자 중 슈퍼유저 비율이 운영 정책의 기준(기본 20%)을 넘는 경우(사용자가 기준 수 이상일 때)',
    run: (w) => {
      const ppl = w.ofType('Person');
      const su = ppl.filter((p) => p.props.isSuperuser);
      if (ppl.length < POLICY.superuserMin || (su.length / ppl.length) * 100 <= POLICY.superuserShare) return [];
      const ex = w.setting('APPROVAL_SUPERUSER_EXEMPT')?.props.value === 'true';
      return [{
        id: 'superuser-many', rule: 'superuser-many', title: `슈퍼유저 ${su.length}명(${Math.round((su.length / ppl.length) * 100)}%)`, severity: ex ? 'high' : 'mid', kind: 'ops', category: 'approval',
        affected: ids(su), anchor: w.setting('APPROVAL_SUPERUSER_EXEMPT')?.id,
        detail: `슈퍼유저는 관리 화면 권한 검사를 건너뜁니다${ex ? '. 결재 면제가 켜져 있어 결재 필수 행위도 결재 없이 실행합니다' : ''}. 시험 계정이 슈퍼유저로 남아 있으면 결재 · 권한 설계가 그만큼 비어 있습니다.`,
        fix: '운영자 몇 명만 슈퍼유저로 두고, 나머지는 역할(거버넌스 · 시스템 관리)로 옮깁니다.',
        where: placeOfType('Person'),
      }];
    },
  },
  {
    id: 'plain-secret', title: '노드 평문 비밀값', category: 'isolation',
    when: '에이전트.평문 비밀값이 비어 있지 않은 경우',
    run: (w) => {
      const hit = agents(w).filter((a) => Array.isArray(a.props.plainSecrets) && a.props.plainSecrets.length);
      if (!hit.length) return [];
      return [{
        id: 'plain-secret', rule: 'plain-secret', title: '워크플로 노드에 비밀번호가 평문으로 저장', severity: 'high', kind: 'product', category: 'isolation',
        affected: ids(hit), anchor: hit[0].id,
        detail: `${hit.length}개 에이전트의 노드 칸(${[...new Set(hit.flatMap((a) => a.props.plainSecrets as string[]))].join(', ')})에 비밀값이 평문으로 들어 있습니다. 워크플로 정의를 읽을 수 있는 사용자(관리자 · 공유받은 편집자)는 그 값을 그대로 봅니다.`,
        fix: '노드의 비밀값 칸을 자격 증명 저장소(LLM 자격 증명 · DB 연결처럼) 참조로 변경하고, 이미 저장된 비밀번호는 교체합니다.',
        where: '제품 보강(워크플로 노드 매개변수)',
      }];
    },
  },
  {
    id: 'approver-person', title: '사용자로 고정된 결재선', category: 'approval',
    when: '결재선.결재자 지정 = 사용자 인 경우',
    run: (w) => {
      const hit = w.ofType('ApprovalLine').filter((l) => l.props.approverType === 'person');
      if (!hit.length) return [];
      return [{
        id: 'approver-person', rule: 'approver-person', title: '결재선 단계가 사용자로 고정', severity: 'low', kind: 'product', category: 'approval',
        affected: ids(hit),
        detail: '결재선 단계에는 특정 사용자만 지정됩니다. 담당자가 바뀌면 결재선을 하나씩 수정해야 하고 부서 · 역할 기준 결재선을 만들 수 없습니다.',
        fix: '결재선 단계를 역할 또는 대상 자원 주인으로 지정하고, 요청자는 자동 제외하며, 남는 결재자가 없는 경우 대체 역할이 결재합니다.',
        where: placeOfType('ApprovalLine'),
      }];
    },
  },
  {
    id: 'schedule-original', title: '원본으로 실행되는 예약 작업', category: 'approval',
    when: '예약 작업.실행 버전 = 에이전트 원본 인 경우',
    run: (w) => w.ofType('Schedule').filter((s) => s.props.runsVersion === 'original').map((s) => ({
      id: `schedule-original:${s.id}`, rule: 'schedule-original', title: `예약 작업 「${s.title}」${josa(s.title, '이', '가')} 승인된 발행본이 아닌 원본으로 실행`, severity: 'mid' as const, kind: 'product' as const, category: 'approval' as const,
      affected: ids([s, ...w.out(s.id, 'triggers')]), anchor: w.action('agent.deploy')?.id,
      detail: '배포 결재는 그 시점의 버전을 엽니다. 예약 작업은 에이전트 원본을 실행하므로 결재 뒤 변경된 내용도 사용자 확인 없이 그대로 실행됩니다.',
      fix: '예약 작업이 승인된 발행본으로 실행되게 합니다.',
      where: placeOfType('ScheduledJob'),
    })),
  },
  {
    id: 'release-unapproved-definition', title: '결재가 본 정의와 배포 정의 불일치', category: 'approval',
    when: '배포된 에이전트의 승인 결재에 정의 지문이 없거나 배포본 지문과 다른 경우, 또는 결재 진행 중인 에이전트가 자기 변경(WorkflowSelf) 도구를 쓰고 진행 중인 결재에 정의 지문이 없는 경우',
    run: (w) => {
      const out: Finding[] = [];
      const selfEdit = (a: Obj) => w.out(a.id, 'callsTool').some((t) => String(t.props.family ?? '').includes('WorkflowSelf'));
      const waiting = agents(w).filter((a) => a.props.stage === 'pending' && selfEdit(a) &&
        !w.out(a.id, 'recordedAs').some((r) => r.props.status === 'pending' && String(r.props.definitionHash ?? '')));
      if (waiting.length) out.push({
        id: 'release-unapproved-definition:pending', rule: 'release-unapproved-definition', title: '결재 진행 중 자기 변경이 결재 대상 정의를 변경할 수 있음', severity: 'high', kind: 'product', category: 'approval',
        affected: ids(waiting), anchor: w.action('agent.deploy')?.id,
        detail: '결재 진행 중에도 주인 턴의 WorkflowSelf 커밋은 원본에 바로 저장되고 결재 회수 판정을 거치지 않습니다. 결재 요청에 정의 지문이 없어 결재자가 본 정의와 승인 뒤 발행되는 정의가 달라집니다.',
        fix: '결재 요청 시 정의 지문을 고정하고, WorkflowSelf 커밋도 결재 회수 판정을 거치게 합니다.',
        where: '제품 보강',
      });
      const hit = agents(w).filter((a) => {
        if (a.props.stage !== 'deployed') return false;
        const ok = w.out(a.id, 'recordedAs').filter((r) => r.props.status === 'approved');
        if (!ok.length) return false;
        const hs = ok.map((r) => String(r.props.definitionHash ?? '')).filter(Boolean);
        if (!hs.length) return true;
        const pubHashes = w.in(a.id, 'derivedFrom').filter((c) => c.props.variant === 'publication').flatMap((c) => w.out(c.id, 'releasedAs')).map((r) => String(r.props.definitionHash ?? '')).filter(Boolean);
        return pubHashes.some((h) => !hs.includes(h));
      });
      if (hit.length) out.push({
        id: 'release-unapproved-definition', rule: 'release-unapproved-definition', title: '결재가 본 정의와 배포 정의가 다를 수 있음', severity: 'high', kind: 'product', category: 'approval',
        affected: ids(hit), anchor: w.action('agent.deploy')?.id,
        detail: '결재 요청에 정의 버전 · 지문이 고정되지 않고, 발행은 승인 이후 그 시점의 원본으로 이뤄집니다. 승인 뒤 발행 전에 원본을 고친 경우, 결재 대기 중 WorkflowSelf 가 커밋한 경우 결재자가 보지 않은 정의가 배포됩니다.',
        fix: '결재 요청 시 정의 버전과 그래프 지문을 고정하고 그 버전으로 발행합니다. 지문이 다르면 재결재합니다.',
        where: '제품 보강',
      });
      return out;
    },
  },
  {
    id: 'copy-owner-shift', title: '다른 주인에게 넘어간 사본', category: 'approval',
    when: '고정 · 복제 사본의 주인이 원본 주인과 다르고 사본이 기억 · 작업 공간을 가지며, 그 고정 · 복제 행위가 결재 필수가 아닌 경우',
    run: (w) => {
      const gated = (key: string) => { const a = w.action(key); return !!a && a.props.exists !== false && a.props.required === true; };
      const hit = agents(w).filter((c) => {
        const orig = w.out(c.id, 'derivedFrom');
        if (!orig.length) return false;
        if (c.props.variant === 'frozen' ? gated('agent.freeze') : c.props.variant !== 'publication' && gated('agent.duplicate')) return false;
        const co = w.in(c.id, 'owns').map((p) => p.id);
        const oo = orig.flatMap((o) => w.in(o.id, 'owns')).map((p) => p.id);
        if (!co.length || !oo.length || co.some((p) => oo.includes(p))) return false;
        return w.out(c.id, 'callsTool').some((t) => t.props.family === 'memory') || w.out(c.id, 'storesIn').length > 0;
      });
      if (!hit.length) return [];
      return [{
        id: 'copy-owner-shift', rule: 'copy-owner-shift', title: '원본 주인이 아닌 사용자가 기억 · 작업 파일 사본을 소유', severity: 'mid', kind: 'product', category: 'approval',
        affected: ids(hit), anchor: hit[0].id,
        detail: '고정 · 복제로 만든 사본의 주인이 원본 주인과 다릅니다. 기억 · 작업 파일이 결재와 기록 없이 다른 사용자에게 복사됩니다.',
        fix: '원본 주인이 아닌 사용자의 고정 · 복제는 결재 대상으로 두거나 사본 주인을 원본 주인으로 둡니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'share-original', title: '공유 사용자가 원본으로 실행', category: 'approval',
    when: '공유 실행 버전 = 원본으로 실행이고 공유된 에이전트가 있는 경우',
    run: (w) => {
      const s = w.setting('SHARED_RUN_VERSION');
      const hit = agents(w).filter((a) => a.props.shared === true);
      if (!s || s.props.value !== 'live_original' || !hit.length) return [];
      return [{
        id: 'share-original', rule: 'share-original', title: '공유받은 사용자가 검토되지 않은 원본으로 실행', severity: 'high', kind: 'product', category: 'approval',
        affected: ids(hit), anchor: s.id,
        detail: '공유받은 사용자는 원본으로 실행합니다. 배포 승인 뒤의 손 수정 · WorkflowSelf 커밋 · RSI 자동 채택이 검토 없이 다음 턴부터 반영됩니다.',
        fix: '공유 사용자는 승인된 발행본으로 실행하고, 원본 변경은 재배포 결재로 반영합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'tool-permission', title: '도구 권한 판정', category: 'tool',
    when: '도구 권한 판정이 없거나(제품 지원 = 아니요) 꺼진 경우, 또는 켜져 있어도 역할 적용 방식 · 기본 적용 방식에 기록만이 있는 경우',
    run: (w) => {
      const s = w.setting('TOOL_PERMISSION');
      const all = agents(w);
      if (!s || !all.length) return [];
      if (s.props.exists === false)
        return [{
          id: 'tool-permission', rule: 'tool-permission', title: '도구 권한 판정 기능이 없음', severity: 'high', kind: 'product', category: 'tool',
          affected: ids(all), anchor: s.id,
          detail: '역할별로 에이전트가 쓸 수 있는 도구 묶음(DB · 메일 · API · MCP)을 정하고 실행 직전에 판정하는 장치가 없습니다.',
          fix: '도구 권한(역할별 허용 묶음 · 실행 직전 판정 · 사용 기록)을 추가합니다.',
          where: placeOfType('ToolBundle'),
        }];
      if (s.props.value === 'off')
        return [{
          id: 'tool-permission', rule: 'tool-permission', title: '도구 권한 판정이 꺼져 있음', severity: 'high', kind: 'setting', category: 'tool',
          affected: ids(all), anchor: s.id,
          detail: `판정이 꺼져 있어 누가 어떤 도구 묶음을 쓰든 판정도 기록도 하지 않습니다.${w.links.some((x) => x.type === 'allows') ? '' : ' 역할별 허용 묶음도 비어 있습니다.'} 판정이 꺼진 경우 실행자 신원이 없는 MCP · API 도구 호출은 소유 · 공유 검사도 생략합니다.`,
          fix: '판정을 켜고 역할별 허용 묶음을 지정합니다. 처음에는 기록만으로 위반을 모은 뒤 막기로 변경합니다.',
          where: placeOfType('ToolBundle'),
        }];
      const observe = w.ofType('Role').filter((r) => r.props.toolMode === 'observe');
      const def = w.setting('TOOL_PERMISSION_DEFAULT_MODE');
      if (observe.length || def?.props.value === 'observe') {
        // 판정 기록은 묶음과 링크가 없어 기록 이름 끝의 묶음 이름으로 찾는다
        const bundleName = (d: Obj) => w.ofType('ToolBundle').find((b) => d.title.endsWith(` · ${b.title}`))?.title ?? d.title;
        const viol = w.out(s.id, 'logs').filter((d) => d.type === 'ToolDecision' && Number(d.props.violation) > 0);
        return [{
          id: 'tool-permission', rule: 'tool-permission', title: '도구 권한이 기록만인 역할이 있음', severity: 'mid', kind: 'setting', category: 'tool',
          affected: ids(all), anchor: s.id,
          detail: `기록만인 역할: ${observe.map((r) => r.title).join(', ') || '없음'}. 역할을 설정하지 않은 사용자에게 적용하는 기본 적용 방식: ${fmtSetting(def?.props.value)}. 허용 밖 도구 호출도 실행되고 위반(통과)으로만 남습니다.${viol.length ? ` 위반(통과)이 쌓인 묶음: ${viol.map((d) => `${bundleName(d)} ${Number(d.props.violation)}건`).join(' · ')}.` : ''}`,
          fix: '사용 기록에서 위반을 확인한 뒤 역할을 막기로 변경하고, 꼭 필요한 곳은 워크플로 예외로 엽니다.',
          where: placeOfType('ToolBundle'),
        }];
      }
      return [];
    },
  },
  {
    id: 'locked-bundle', title: '잠긴 묶음', category: 'tool',
    when: '도구 권한 판정이 있고 도구 묶음.잠김 = 예 인 묶음을 쓰는 에이전트가 있는 경우, 또는 코드에서 잠근 묶음 · 회사 상한 밖 묶음의 잠김 = 아니요 인 경우',
    run: (w) => {
      if (!tpExists(w)) return [];
      const out: Finding[] = [];
      const bundles = w.ofType('ToolBundle');
      const locked = bundles.filter((b) => b.props.locked);
      const hit = agents(w).filter((a) => w.out(a.id, 'callsTool').some((t) => locked.includes(t)));
      // 회사 상한 밖 묶음(상한 설정 값에 키가 있음)과 코드에 고정된 묶음은 조치가 다르다
      const outside = String(w.setting('TOOL_PERMISSION_CEILING')?.props.value ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      const lockedBy = (b: Obj) => (outside.includes(String(b.props.key)) ? '회사 상한 밖' : '코드 고정');
      if (hit.length) {
        const used = locked.filter((b) => hit.some((a) => w.out(a.id, 'callsTool').includes(b)));
        const byCeiling = used.filter((b) => outside.includes(String(b.props.key)));
        const byCode = used.filter((b) => !byCeiling.includes(b));
        out.push({
          id: 'locked-bundle', rule: 'locked-bundle', title: '잠긴 묶음을 쓰는 에이전트', severity: 'mid', kind: 'ops', category: 'tool',
          affected: ids([...hit, ...used]), anchor: used[0].id,
          detail: `판정을 켜는 즉시 이 에이전트는 막힙니다. 쓰는 잠긴 묶음: ${used.map((b) => `${b.title}(${lockedBy(b)})`).join(', ')}. 잠긴 묶음은 역할 설정이나 워크플로 예외로도 열 수 없습니다.`,
          fix: [
            // 회사 DB 에 바로 닿는 고정 묶음은 등록한 DB 연결로 옮긴다(성격으로 판단)
            byCode.some((b) => list(b.props.effects).includes('database')) ? '켜기 전에 DB 연결 관리에 등록한 연결과 회사 DB 조회 노드로 변경합니다.' : '',
            byCode.some((b) => !list(b.props.effects).includes('database')) ? '코드에 고정된 묶음을 쓰지 않게 정리합니다.' : '',
            byCeiling.length ? '회사 상한 밖 묶음을 쓰는 에이전트와 사용 중인 워크플로 예외를 먼저 정리하거나 상한을 조정합니다(도구 권한 완화 결재).' : '',
          ].filter(Boolean).join(' '),
          where: placeOfType('ToolDecision'),
        });
      }
      // 잠금 대상(코드에서 잠근 묶음 · 회사 상한 밖 묶음)이 잠겨 있지 않으면 역할 설정과 예외로 열 수 있게 된다
      const open = bundles.filter((b) => b.props.locked !== true && (b.props.codeLocked === true || outside.includes(String(b.props.key))));
      if (open.length) out.push({
        id: 'bundle-unlocked', rule: 'locked-bundle', title: `잠금 대상인데 잠기지 않은 묶음 ${open.length}개`, severity: 'high', kind: 'setting', category: 'tool',
        affected: ids([...open, ...open.flatMap((b) => [...w.in(b.id, 'callsTool'), ...w.in(b.id, 'allows'), ...w.in(b.id, 'opens')])]), anchor: open[0].id,
        detail: `${open.map((b) => `${b.title}(${lockedBy(b)})`).join(', ')} 묶음이 잠겨 있지 않아 역할 설정과 워크플로 예외로 허용할 수 있습니다.`,
        fix: '묶음을 잠급니다.',
        where: placeOfType('ToolBundle'),
      });
      return out;
    },
  },
  {
    id: 'schedule-identity', title: '예약 실행 신원 미확인', category: 'tool',
    when: '도구 권한 판정이 있고 예약 작업.실행 신원 = 확인 안 됨 또는 신원 없음 인 경우',
    run: (w) => {
      const s = tpExists(w);
      if (!s) return [];
      return w.ofType('Schedule').filter((x) => x.props.runsAs === 'unknown' || x.props.runsAs === 'none').map((x) => ({
        id: `schedule-identity:${x.id}`, rule: 'schedule-identity', title: '예약 실행이 어떤 신원으로 실행되는지 확인되지 않음', severity: 'mid' as const, kind: 'ops' as const, category: 'tool' as const,
        affected: ids([x, ...w.out(x.id, 'triggers')]), anchor: s.id,
        detail: '도구 권한 판정은 신원 없는 호출을 기록만이어도 막습니다. 예약 실행이 신원 없이 실행되는 경우 판정을 켠 뒤 멈춥니다.',
        fix: '판정을 켜기 전에 예약 실행이 워크플로 주인의 신원으로 실행되는지 확인합니다.',
        where: placeOfType('ScheduledJob'),
      }));
    },
  },
  {
    id: 'exception-stale', title: '버전이 바뀐 워크플로 예외', category: 'tool',
    when: '워크플로 예외.상태 = 버전 변경 인 경우',
    run: (w) => {
      const hit = w.ofType('ToolException').filter((x) => x.props.status === 'version_changed');
      if (!hit.length) return [];
      return [{
        id: 'exception-stale', rule: 'exception-stale', title: '버전이 바뀌어 쓰이지 않는 워크플로 예외', severity: 'low', kind: 'ops', category: 'tool',
        affected: ids(hit.flatMap((x) => w.out(x.id, 'exceptionOn'))), anchor: hit[0].id,
        detail: '예외는 부여한 시점의 버전에 지정됩니다. 워크플로를 수정해 저장하면 그 예외는 쓰이지 않습니다.',
        fix: '새 버전에 다시 부여하거나 회수합니다.',
        where: placeOfType('ToolException'),
      }];
    },
  },
  {
    id: 'deploy-scope', title: '배포 단위 도구 범위 없음', category: 'tool',
    when: '키 · 로그인으로 호출하는 배포가 배포 허용 묶음 밖의 바깥 묶음을 쓰는 경우',
    run: (w) => {
      const api = w.ofType('Exposure').filter((e) => e.props.path === 'agent_api');
      const outside = (a: Obj) => w.out(a.id, 'callsTool').filter((t) => t.type === 'ToolBundle' && reachesOut(t) && !w.out(a.id, 'deployAllows').includes(t));
      const hit = ids(api.flatMap((e) => w.out(e.id, 'exposes'))).map((id) => w.get(id)!).filter((a) =>
        a.type === 'Agent' && a.props.stage === 'deployed' && outside(a).length > 0);
      if (!hit.length) return [];
      const bundles = ids(hit.flatMap(outside)).map((id) => w.get(id)!);
      return [{
        id: 'deploy-scope', rule: 'deploy-scope', title: '배포 API 가 배포 단위 허용 범위 밖 묶음을 사용', severity: 'mid', kind: 'product', category: 'tool',
        affected: ids([...hit, ...bundles]), anchor: api[0].id,
        detail: `키 · 로그인으로 호출하는 배포가 배포 단위 허용 범위 밖의 바깥 묶음(${bundles.map((b) => b.title).join(', ')})을 씁니다. Geny 기본 웹 도구도 웹 묶음으로 켜져 있습니다. 배포 호출자는 주인 신원으로 실행되고, 권한은 결재 시점이 아니라 주인의 현재 역할을 따릅니다.`,
        fix: '배포 결재에서 배포 단위 허용 묶음을 정하고 그 범위로만 실행합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'release-tool-open', title: '제한 턴에 남은 변경 도구', category: 'tool',
    when: '고정본 · 배포본 · 배포된 에이전트가 변경 도구를 제한 턴에서 제외하지 않는 경우',
    run: (w) => {
      const open = (a: Obj) => w.out(a.id, 'callsTool').filter((t) => t.type === 'AgentTool' && t.props.mutates != null && t.props.mutates !== 'none' && t.props.releaseTurn !== 'removed');
      const hit = agents(w).filter((a) => (a.props.variant === 'frozen' || a.props.variant === 'publication' || a.props.stage === 'deployed') && open(a).length > 0);
      if (!hit.length) return [];
      return [{
        id: 'release-tool-open', rule: 'release-tool-open', title: '제한 턴에서 제외되지 않는 변경 도구', severity: 'high', kind: 'product', category: 'tool',
        affected: ids([...hit, ...hit.flatMap(open)]), anchor: w.setting('RESTRICTED_TURN_ON_ERROR')?.id,
        detail: '고정본 · 배포본 · 배포 대화에서 주인의 상태나 샌드박스를 변경하는 도구가 제외되지 않습니다.',
        fix: '변경 도구는 제한 턴에서 제외합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'unjudged-db', title: '셸 · 만든 도구의 회사 DB 연결', category: 'tool',
    when: '판정 기능이 있고, 나가는 통신을 막는 장치가 없는 기존 샌드박스에서 판정 밖 도구를 쓸 수 있는 에이전트(에이전트 컴퓨터 에이전트의 배포 대화 · 넘기기 포함)를 회사 DB 를 허용받지 않은 사용자가 실행할 수 있는 경우',
    run: (w) => {
      const s = tpExists(w);
      if (!s) return [];
      const un = (a: Obj) => w.out(a.id, 'callsTool').filter((t) => t.type === 'AgentTool' && t.props.judged === false);
      const out: Finding[] = [];
      // 셸 · 만든 도구로 회사 DB 에 직접 연결(역할은 DB 를 막아도 샌드박스가 막지 않음). 판정 스위치와 무관한 경로라 스위치 값을 보지 않는다
      const dbAllowed = (pid: string) => w.out(pid, 'hasRole').some((r) => w.out(r.id, 'allows').some((b) => list(b.props.effects).includes('database')));
      // 기존 샌드박스에 닿을 수 있는 에이전트만(inSandbox). 정하지 못한 에이전트는 그 에이전트만 모르고, 수를 공백 설명에 남긴다
      const unknown = agents(w).filter((a) => un(a).some((t) => t.props.location === 'sandbox') && inSandbox(w, a) === undefined);
      const rows = agents(w).flatMap((a) => {
        if (inSandbox(w, a) !== true) return [];
        const tools = un(a).filter((t) => t.props.location === 'sandbox');
        if (!tools.length) return [];
        const sbs = ids([...w.out(a.id, 'runsIn'), ...tools.flatMap((t) => w.out(t.id, 'runsIn'))].filter((x) => x.type === 'Sandbox')).map((id) => w.get(id)!);
        const open = sbs.filter((x) => x.props.egressControl === 'none' && !list(x.props.egressDeny).includes('corp_db'));
        if (!open.length || !runners(w, a.id).some((pid) => !dbAllowed(pid))) return [];
        const vk = vmVia(w, [a]).kind;
        return [a, ...tools, ...open, ...(vk ? [vk] : [])];
      });
      if (rows.length) out.push({
        id: 'unjudged-db', rule: 'unjudged-db', title: '회사 DB 를 허용받지 않은 사용자가 셸 · 만든 도구로 DB 에 접근 가능', severity: 'high', kind: 'product', category: 'tool',
        affected: ids(rows), anchor: s.id,
        detail: `역할로 회사 DB 조회를 막아도 샌드박스의 셸 · 파이썬 · 만든 도구는 판정 밖이고, 샌드박스가 회사 DB 대역을 차단하지 않아 같은 DB 에 직접 연결됩니다.${placeNote(unknown.length)}`,
        fix: '셸 · 코드 실행을 판정 대상 묶음으로 두거나 샌드박스에서 회사 DB 대역을 차단합니다.',
        where: '제품 보강',
      });
      else if (unknown.length) w.need(PLACE_UNREAD);
      return out;
    },
  },
  {
    id: 'unjudged-tool', title: '역할 판정 밖 도구', category: 'tool',
    when: '판정 기능이 있고 역할 판정 밖 도구를 쓰는 에이전트가 있는 경우',
    run: (w) => {
      const s = tpExists(w);
      if (!s) return [];
      const un = (a: Obj) => w.out(a.id, 'callsTool').filter((t) => t.type === 'AgentTool' && t.props.judged === false);
      const out: Finding[] = [];
      const users = (pred: (t: Obj) => boolean) => {
        const hit = agents(w).filter((a) => un(a).some(pred));
        return { hit, tools: ids(hit.flatMap((a) => un(a).filter(pred))) };
      };
      const srv = users((t) => t.props.location !== 'user_pc');
      if (srv.hit.length) out.push({
        id: 'unjudged-tool', rule: 'unjudged-tool', title: `역할로 제한할 수 없는 도구 ${srv.tools.length}개`, severity: 'mid', kind: 'product', category: 'tool',
        affected: [...srv.tools, ...ids(srv.hit)], anchor: s.id,
        detail: '셸 · 파일 쓰기, 시스템 패키지, 도구 만들기, 자기 설정 변경, 기억 쓰기, 앱, 예약 등록은 역할 판정 밖이라 게스트 · 고정 턴에서만 제외됩니다.',
        fix: '이 도구들을 도구 권한 묶음으로 판정합니다.',
        where: '제품 보강',
      });
      const pc = users((t) => t.props.location === 'user_pc');
      if (pc.hit.length) out.push({
        id: 'unjudged-device', rule: 'unjudged-tool', title: '사용자 PC 도구가 판정 · 기록 밖', severity: 'mid', kind: 'product', category: 'tool',
        affected: [...pc.tools, ...ids(pc.hit)], anchor: s.id,
        detail: '사용자 PC 의 파일 · 셸 · 파일 이동 · 브라우저 · 로컬 MCP 도구는 도구 권한 판정 · 사용 기록 · 결과 필터 밖이며, 작업 공간과 PC 사이 파일 이동이 기록되지 않습니다.',
        fix: '사용자 PC 도구를 묶음으로 판정하고 파일 이동을 사용 기록에 남깁니다. 로컬 MCP 는 허용 목록으로만 연결합니다.',
        where: '제품 보강',
      });
      return out;
    },
  },
  {
    id: 'superuser-bypass', title: '자원 접근 검사를 생략하는 슈퍼유저', category: 'tool',
    when: '슈퍼유저 자원 접근 검사 생략 = 켜짐이고 슈퍼유저가 있는 경우',
    run: (w) => {
      const s = w.setting('SUPERUSER_RESOURCE_BYPASS');
      const su = w.ofType('Person').filter((p) => p.props.isSuperuser === true);
      if (!s || s.props.value !== 'on' || !su.length) return [];
      return [{
        id: 'superuser-bypass', rule: 'superuser-bypass', title: `슈퍼유저 ${su.length}명이 소유 · 공유 검사 없이 자원에 접근`, severity: 'mid', kind: 'product', category: 'tool',
        affected: ids(su), anchor: s.id,
        detail: '도구 권한 판정과 DB 연결 브로커는 슈퍼유저도 판정하지만, MCP 세션 · API 도구 · 에이전트 작업 공간과 IDE 는 슈퍼유저인 경우 소유 · 공유 검사를 생략하고 사유도 남기지 않습니다.',
        fix: '슈퍼유저 분기를 제거하고, 다른 사용자의 자원 접근은 사유 입력과 기록을 요구합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'toolperm-admin-scope', title: '감독 범위 없는 도구 권한 변경', category: 'tool',
    when: '판정 기능이 있고 도구 권한 변경 범위 = 모든 역할인 경우',
    run: (w) => {
      const s = w.setting('TOOL_PERMISSION_ADMIN_SCOPE');
      if (!s || s.props.value !== 'global' || !tpExists(w)) return [];
      return [{
        id: 'toolperm-admin-scope', rule: 'toolperm-admin-scope', title: '역할 관리 권한 하나로 모든 역할의 도구 권한 변경', severity: 'mid', kind: 'product', category: 'tool',
        affected: ids(w.ofType('Role').filter((r) => r.props.toolMode === 'observe' || r.props.toolMode === 'enforce')), anchor: s.id,
        detail: '역할 관리 권한 하나로 모든 역할의 허용 묶음 · 기본 적용 방식 · 예외를 변경합니다. 역할 부여에 적용되는 감독 범위와 위임 상한을 보지 않아 자기 역할이나 자기 자신에게도 묶음을 열 수 있습니다.',
        fix: '도구 권한 변경에도 감독 범위 · 위임 상한을 적용하고, 본인과 자기 역할은 대상에서 제외합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'bundle-mixed', title: '읽기 · 쓰기가 한 묶음', category: 'tool',
    when: '허용되거나 쓰이는 묶음에 읽기와 쓰기 · 보내기가 함께 있고 나눌 수 없는 경우',
    run: (w) => {
      const s = tpExists(w);
      if (!s) return [];
      const hit = w.ofType('ToolBundle').filter((b) => {
        const fx = list(b.props.effects);
        return (w.in(b.id, 'allows').length > 0 || w.in(b.id, 'callsTool').length > 0) && b.props.locked !== true &&
          fx.includes('read') && (fx.includes('write') || fx.includes('outbound')) && b.props.rwSplit !== true;
      });
      if (!hit.length) return [];
      return [{
        id: 'bundle-mixed', rule: 'bundle-mixed', title: `읽기만 허용해도 쓰기 · 보내기가 함께 열리는 묶음 ${hit.length}개`, severity: 'low', kind: 'product', category: 'tool',
        affected: ids(hit), anchor: s.id,
        detail: `${hit.map((b) => b.title).join(', ')} 묶음은 읽기와 쓰기 · 보내기 도구를 함께 담고 있어 읽기만 허용할 수 없습니다. MCP 서버 도구는 서버 단위로 한 묶음에 들어갑니다.`,
        fix: '연결 서비스 묶음을 읽기와 쓰기로 나누고 도구마다 분류를 확정합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'ceiling-missing', title: '회사 상한 없음', category: 'tool',
    when: '도구 권한 판정 기능이 있고 회사 상한이 없거나 비어 있는데 역할을 둘 이상 가진 사용자가 있는 경우',
    run: (w) => {
      const c = w.setting('TOOL_PERMISSION_CEILING');
      const state = controlState(w, 'TOOL_PERMISSION_CEILING');
      if (!tpExists(w) || !c || !state || state === 'closed') return [];
      const hit = w.ofType('Person').filter((p) => w.out(p.id, 'hasRole').length >= 2);
      if (!hit.length) return [];
      return [{
        id: 'ceiling-missing', rule: 'ceiling-missing', title: '역할이 늘수록 허용 범위만 넓어짐', severity: 'low', category: 'tool',
        affected: ids(hit), anchor: c.id,
        detail: '역할 허용 묶음을 합친 결과를 회사 상한으로 다시 제한하지 않아 역할이 늘수록 허용 범위만 넓어집니다.',
        ...controlFix(c, state, '도구 권한 화면에 회사 상한을 두고, 상한 변경은 도구 권한 완화 결재를 거칩니다.', '회사 상한에 상한 밖 묶음을 지정합니다.'),
      }];
    },
  },
  {
    id: 'role-missing', title: '도구 권한을 정한 역할이 없는 사용자', category: 'tool',
    when: '판정 기능이 있고, 활성 사용자 중 가진 역할 어디에도 도구 권한 적용 방식(기록만 · 막기)이 정해지지 않은 사용자가 있는 경우',
    run: (w) => {
      const s = tpExists(w);
      if (!s) return [];
      const configured = (r: Obj) => r.props.toolMode === 'observe' || r.props.toolMode === 'enforce';
      const hit = w.ofType('Person').filter((p) => p.props.status === 'active' && !w.out(p.id, 'hasRole').some(configured));
      if (!hit.length) return [];
      const none = hit.filter((p) => !w.out(p.id, 'hasRole').length).length;
      const def = w.setting('TOOL_PERMISSION_DEFAULT_MODE');
      return [{
        id: 'role-missing', rule: 'role-missing', title: `도구 권한을 정한 역할이 없는 사용자 ${hit.length}명(역할 없음 ${none} · 도구 권한 미설정 역할만 ${hit.length - none})`, severity: def?.props.value === 'enforce' ? 'high' : 'mid', kind: 'ops', category: 'tool',
        affected: ids(hit), anchor: (def ?? s).id,
        detail: `역할이 없는 사용자 ${none}명과 도구 권한을 정하지 않은 역할만 가진 사용자 ${hit.length - none}명은 기본 적용 방식(${fmtSetting(def?.props.value)})으로 판정됩니다. 기본 적용 방식을 막기로 변경하면 이 사용자들의 묶음 호출이 모두 막힙니다.`,
        fix: '기록만 기간의 사용 기록을 확인해 역할을 지정하거나 역할에 도구 권한을 정한 뒤 막기로 변경합니다.',
        where: placeOfType('Person'),
      }];
    },
  },
  {
    id: 'grant-open', title: '권한을 나눠 줄 수 있는 일반 사용자', category: 'access',
    when: '관리 권한을 바꾸는 권한(그 설치 화면 계약에서 관리 권한을 바꾸는 API 가 요구하는 권한)을 슈퍼유저가 아닌 활성 사용자가 역할로 가진 경우',
    // 어느 권한이 권한을 바꾸는지는 적어 두지 않는다: 관리 권한(ManageRight)을 바꾸는 통제(governs)로 이어진 권한이 그것이다
    run: (w) => w.ofType('ManageRight').filter((r) => w.out(r.id, 'governs').some((x) => x.type === 'ManageRight')).flatMap((r) => {
      const roles = w.in(r.id, 'mayChange').filter((x) => x.type === 'Role');
      const held = new Set(roles.map((x) => x.id));
      const people = w.ofType('Person').filter((p) => p.props.status === 'active' && p.props.isSuperuser !== true && w.out(p.id, 'hasRole').some((x) => held.has(x.id)));
      if (!people.length) return [];
      const used = roles.filter((x) => people.some((p) => w.out(p.id, 'hasRole').some((y) => y.id === x.id)));
      return [{
        id: `grant-open:${r.id}`, rule: 'grant-open', title: `${r.title}${josa(r.title, '을', '를')} 가진 일반 사용자 ${people.length}명`,
        severity: 'high' as Severity, kind: 'setting' as FindingKind, category: 'access' as Category,
        affected: ids([...people, ...used]), anchor: r.id,
        detail: `${r.title}${josa(r.title, '이', '가')} 있으면 자기 역할에 어떤 관리 권한이든 더할 수 있어 결재 · 통제 정책 · 도구 권한을 스스로 풀 수 있습니다. 이 권한을 가진 역할 ${used.length}개를 슈퍼유저가 아닌 활성 사용자 ${people.length}명이 가지고 있습니다.`,
        fix: `걸린 역할(${used.slice(0, 3).map((x) => `「${x.title}」`).join(', ')}${used.length > 3 ? ` 등 ${used.length}개` : ''})에서 이 권한을 뺍니다(역할에서 이 권한 빼기). 꼭 필요하면 운영 관리자만 가진 역할에만 둡니다.`,
        where: String(r.props.menu || placeOfType('Role')),
      }];
    }),
  },
  {
    id: 'fail-open', title: '판단하지 못한 경우 통과하는 동작', category: 'approval',
    when: '운영 설정.실패한 경우 통과 = 예 인 경우(결재 규칙 없음 · 발행본 없음 · 도구 제외 실패 · 하위 에이전트 실행처럼 막지 않고 진행하는 동작)',
    // 설정이 닿는 대상(configures)이 하나도 없으면 내지 않는다. 설정한 도구를 쓰는 에이전트와 설정한 러너에서 실행되는 에이전트도 대상이다
    run: (w) => w.known('Setting', (s) => s.props.failOpen === true && w.out(s.id, 'configures').length > 0).map((s) => ({
      id: `fail-open:${s.id}`, rule: 'fail-open', title: `${s.title}: ${fmtSetting(s.props.value, String(s.props.key ?? ''))}`,
      severity: (s.props.area === 'isolation' || s.props.area === 'tool' ? 'high' : 'mid') as Severity, kind: (s.props.exists === false ? 'product' : 'setting') as FindingKind, category: ((s.props.area as Category) ?? 'approval'),
      affected: ids([
        ...w.out(s.id, 'configures'),
        ...w.out(s.id, 'configures').filter((x) => x.type === 'AgentTool').flatMap((t) => w.in(t.id, 'callsTool')),
        ...w.out(s.id, 'configures').filter((x) => x.type === 'Sandbox').flatMap((x) => w.in(x.id, 'runsIn')).filter((a) => a.type === 'Agent'),
      ]), anchor: s.id,
      detail: String(s.props.behavior ?? ''),
      fix: s.props.exists === false ? '막는 쪽을 기본으로 두는 스위치를 제품에 두고 막음으로 켭니다.' : '막는 쪽으로 변경합니다.',
      where: s.props.exists === false ? '제품 보강' : String(s.props.menu ?? ''),
    })),
  },
  {
    id: 'memory-shared', title: '공유받은 사용자가 함께 쓰는 기억', category: 'content',
    when: '설정 「기억 단위」 = 에이전트 단위 이고 공유 = 예 · 배포 단계 ≠ 배포됨 인 에이전트가 기억 도구를 쓰는 경우',
    run: (w) => {
      const s = w.setting('GENY_MEMORY_SCOPE');
      if (!s || s.props.value !== 'agent') return [];
      const hit = agents(w).filter((a) => a.props.shared && a.props.stage !== 'deployed' && w.out(a.id, 'callsTool').some((t) => t.props.family === 'memory'));
      if (!hit.length) return [];
      return [{
        id: 'memory-shared', rule: 'memory-shared', title: '공유받은 사용자끼리 기억을 함께 씀', severity: 'mid', kind: 'product', category: 'content',
        affected: ids(hit), anchor: s.id,
        detail: '기억은 사용자가 아니라 에이전트(워크플로) 단위로 만들어집니다. 배포 전에 공유된 에이전트는 공유받은 사용자들이 한 기억을 함께 읽고 씁니다. 기억 쓰기에는 개인정보 필터가 없고 보관 기한도 없습니다.',
        fix: '기억을 에이전트 × 사용자 단위로 나누고, 기억 쓰기에도 통제 정책을 적용합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'schedule-bypass', title: '통제를 건너뛰는 예약 작업', category: 'tool',
    when: '예약 작업.작업 종류 = 도구 실행 · 스크립트 실행 이고 통제 적용 = 아니요 인 경우',
    run: (w) => w.ofType('Schedule').filter((s) => (s.props.kind === 'tool' || s.props.kind === 'script') && s.props.checked !== true).map((s) => ({
      id: `schedule-bypass:${s.id}`, rule: 'schedule-bypass', title: '도구 · 스크립트 예약 작업은 통제 판정을 모두 건너뜀', severity: 'high' as const, kind: 'product' as const, category: 'tool' as const,
      affected: ids([s, ...w.out(s.id, 'triggers')]), anchor: w.setting('TOOL_PERMISSION')?.id,
      detail: '도구 · 스크립트 종류의 예약 작업은 모델을 거치지 않고 샌드박스에서 바로 실행되어, 사용량 · 정지 확인 · 통제 정책 · 도구 권한 판정을 하나도 거치지 않습니다.',
      fix: '도구 · 스크립트 예약도 도구 권한 판정과 통제 정책을 거치게 합니다.',
      where: '제품 보강',
    })),
  },
  {
    id: 'pii-points', title: '개인정보 · 금칙어 통제', category: 'content',
    when: '통제 정책(개인정보 · 금칙어).사용 = 아니요 이거나 통제 정책(개인정보).적용 지점에 모델 입력 또는 업로드가 없는 경우',
    run: (w) => {
      const out: Finding[] = [];
      // 사용을 중지한 정책: 그 정책을 적용받던 에이전트(적용 대상을 지정하지 않았으면 전체)가 대상이다
      const stopped = (x: Obj) => x.props.exists !== false && !x.props.enabled;
      const applied = (x: Obj) => (w.out(x.id, 'appliesTo').length ? w.out(x.id, 'appliesTo') : agents(w));
      const p = policy(w, 'pii');
      if (p && stopped(p)) out.push({
        id: 'pii-points', rule: 'pii-points', title: '개인정보 통제 사용 중지', severity: 'high', kind: 'setting', category: 'content',
        affected: ids(applied(p)), anchor: p.id,
        detail: '개인정보 통제 정책의 사용을 중지해 적용 지점 어디에서도 개인정보를 가리지 않습니다.',
        fix: '개인정보 통제 정책을 사용으로 변경합니다.',
        where: placeOfType('ControlPolicy'),
      });
      else if (p?.props.enabled && !(hasPoint(p, 'model_input') && hasPoint(p, 'upload'))) out.push({
        id: 'pii-points', rule: 'pii-points', title: '개인정보 통제가 채팅 입력에만 적용', severity: 'mid', kind: 'setting', category: 'content',
        affected: ids(agentsUsing(w, ['DbConnection', 'ApiTool', 'Collection', 'McpServer'])), anchor: p.id,
        detail: 'DB 조회 결과 · 문서 컨텍스트 · 도구 결과가 모델에 들어갈 때와 업로드에는 개인정보 통제가 꺼져 있습니다.',
        fix: '모델 입력 마스킹과 업로드 개인정보 제거를 켭니다.',
        where: placeOfType('ControlPolicy'),
      });
      const f = policy(w, 'forbidden');
      if (f && stopped(f)) out.push({
        id: 'forbidden-off', rule: 'pii-points', title: '금칙어 통제 사용 중지', severity: 'mid', kind: 'setting', category: 'content',
        affected: ids(applied(f)), anchor: f.id,
        detail: '금칙어 통제 정책의 사용을 중지해 적용 지점 어디에서도 금칙어를 검사하지 않습니다.',
        fix: '금칙어 통제 정책을 사용으로 변경합니다.',
        where: placeOfType('ControlPolicy'),
      });
      return out;
    },
  },
  {
    id: 'pii-sandbox', title: '샌드박스 · 사용자 PC · 기억 도구의 내용 통제', category: 'content',
    when: '샌드박스 · 사용자 PC 에서 실행되는 도구나 기억 도구를 쓰는 에이전트가 있는데 통제 정책(개인정보).적용 지점에 그 자리(샌드박스 결과 · 사용자 PC 결과 · 기억 쓰기)가 없는 경우',
    run: (w) => {
      const p = policy(w, 'pii');
      // 도구가 실행되는 자리 → 통제 정책이 적용되어야 하는 지점
      const pointOf = (t: Obj) => (t.props.family === 'memory' ? 'memory' : t.props.location === 'user_pc' ? 'device' : t.props.location === 'sandbox' ? 'sandbox' : '');
      const tools = w.ofType('AgentTool').filter((t) => pointOf(t) && w.in(t.id, 'callsTool').length > 0 && !hasPoint(p, pointOf(t)));
      if (!p || !tools.length) return [];
      const hit = agents(w).filter((a) => w.out(a.id, 'callsTool').some((t) => tools.includes(t)));
      const LABEL: Record<string, string> = { sandbox: '샌드박스 결과', device: '사용자 PC 결과', memory: '기억 쓰기' };
      const missing = [...new Set(tools.map(pointOf))].map((x) => LABEL[x]);
      return [{
        id: 'pii-sandbox', rule: 'pii-sandbox', title: '샌드박스 · 사용자 PC 도구와 기억에 통제 정책 미적용', severity: 'mid', kind: 'product', category: 'content',
        affected: ids([...tools, ...hit]), anchor: p.id,
        detail: `통제 정책은 사용자 입력 · 대화 이력 · 문서 컨텍스트 · 외부 도구 결과에 적용됩니다. 적용되지 않는 자리: ${missing.join(', ')}.`,
        fix: '파일 · 셸 결과, 사용자 PC 도구 결과와 기억 쓰기에도 개인정보 · 금칙어 정책을 적용합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'guarder', title: '가드레일', category: 'content',
    when: '통제 정책(가드레일).사용 = 아니요 이거나 실패한 경우 통과 = 예 인 경우',
    run: (w) => {
      const g = policy(w, 'guarder');
      if (!g) return [];
      if (g.props.enabled && !g.props.failOpen) return [];
      return [{
        id: 'guarder', rule: 'guarder', title: g.props.enabled ? '가드레일이 실패한 경우 통과' : '가드레일 미사용', severity: 'mid', kind: 'setting', category: 'content',
        affected: ids(agents(w).filter((a) => a.props.stage === 'deployed')), anchor: g.id,
        detail: g.props.enabled ? '판정 모델이 응답하지 못하면 판정 없이 통과시킵니다.' : '가드레일 제공자가 지정되지 않았습니다.',
        fix: '가드레일을 사용으로 두고 「실패한 경우 통과」를 아니요로 변경합니다.',
        where: placeOfType('ControlPolicy'),
      }];
    },
  },
  {
    id: 'guarder-geny', title: 'Geny 실행의 가드레일', category: 'content',
    when: '통제 정책(가드레일).Geny 실행에 적용 = 아니요 이고 엔진 = Agent Geny 인 에이전트가 있는 경우',
    run: (w) => {
      const g = policy(w, 'guarder');
      const geny = agents(w).filter((a) => a.props.engine === 'geny');
      if (!g || g.props.onGeny || !geny.length) return [];
      return [{
        id: 'guarder-geny', rule: 'guarder-geny', title: '가드레일이 Geny 실행에 적용되지 않음', severity: 'mid', kind: 'product', category: 'content',
        affected: ids(geny), anchor: g.id,
        detail: '가드레일은 캔버스 에이전트 노드와 실행 기록 검사에만 쓰이고 Geny 실행에는 적용되지 않습니다.',
        fix: 'Geny 의 입력 · 출력에도 가드레일 판정을 적용합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'guarder-canvas', title: '에이전트별 가드레일', category: 'content',
    when: '통제 정책(가드레일).사용 = 예 이고 안전 필터 적용 = 아니요 인 에이전트가 있는 경우',
    // 에이전트별 값은 사실 set-canvasguard 가 정한 곳(노드의 「안전 필터 적용」 또는 관리자의 에이전트별 관리)에서 읽는다. 가드레일이 꺼져 있으면 규칙 guarder 가 본다
    run: (w) => {
      const g = policy(w, 'guarder');
      const off = agents(w).filter((a) => a.props.guarder === false);
      if (!g || !g.props.enabled || !off.length) return [];
      const s = w.known('Setting', (x) => x.props.key === 'CANVAS_AGENT_GUARDER')[0];
      const hit = s ? off.filter((a) => w.in(a.id, 'configures').some((x) => x.id === s.id)) : [];
      if (!s || !hit.length) return [];
      const who = hit.every((a) => a.props.engine === 'canvas') ? '캔버스 에이전트' : '에이전트';
      const byAdmin = s.props.perAgent === 'agentPolicies';
      const menu = String(s.props.menu ?? '에이전트별 관리');
      return [{
        id: 'guarder-canvas', rule: 'guarder-canvas', title: `가드레일을 거치지 않는 ${who}`, severity: 'mid', kind: 'setting', category: 'content',
        affected: ids(hit), anchor: s.id,
        detail: byAdmin
          ? `${who} ${hit.length}개는 「${menu}」에서 가드레일 적용이 꺼져 있어 입력이 가드레일 판정을 거치지 않습니다. 이 값은 관리자가 에이전트마다 정하고 기본값은 적용입니다.`
          : `${who} ${hit.length}개는 노드의 「안전 필터 적용」이 꺼져 있어 입력이 가드레일 판정을 거치지 않습니다. 이 값은 노드마다 정하고 기본값은 꺼짐입니다.`,
        fix: byAdmin ? `「${menu}」에서 그 에이전트의 가드레일을 적용합니다.` : '캔버스 에이전트 노드의 「안전 필터 적용」을 켭니다.',
        where: byAdmin ? menu : '캔버스 에이전트 노드',
      }];
    },
  },
  {
    id: 'prompt-protect', title: '시스템 프롬프트 보호', category: 'content',
    when: '통제 정책(프롬프트 보호).사용 = 아니요 이고 배포된 에이전트가 있는 경우',
    run: (w) => {
      const p = policy(w, 'prompt');
      if (!p || p.props.enabled) return [];
      // 제품에 없으면 제품 보강, 제품에 있는데 사용을 중지했으면 설정으로 해결
      const missing = p.props.exists === false;
      return [{
        id: 'prompt-protect', rule: 'prompt-protect', title: missing ? '시스템 프롬프트 노출 방지 장치가 없음' : '시스템 프롬프트 보호 사용 중지', severity: 'mid', kind: missing ? 'product' : 'setting', category: 'content',
        affected: ids(agents(w).filter((a) => a.props.stage === 'deployed')), anchor: p.id,
        detail: missing ? '프롬프트 끝단 고정 규칙과 답변 유출 검사가 없습니다.' : '프롬프트 보호 정책의 사용을 중지해 프롬프트 끝단 고정 규칙과 답변 유출 검사가 적용되지 않습니다.',
        fix: missing ? '프롬프트 조립 끝에 고정 규칙을 두고 답변 유출 검사를 추가합니다.' : '프롬프트 보호 정책을 사용으로 변경합니다.',
        where: missing ? '제품 보강' : placeOfType('ControlPolicy'),
      }];
    },
  },
  {
    id: 'prompt-scope', title: '조회 · 답변 범위 제한', category: 'content',
    when: '에이전트.배포 단계 = 배포됨 이고 판정 모델이 시스템 프롬프트를 읽고 에이전트.조회 · 답변 범위 제한 = 제한 없음 으로 판정한 경우',
    run: (w) => {
      // 판정하지 못한 에이전트(판정 불가 · 판정 없음)는 그 에이전트만 모른다
      const dep = agents(w).filter((a) => a.props.stage === 'deployed');
      const hit = dep.filter((a) => a.props.promptScope === 'open');
      const unknown = dep.filter((a) => a.props.promptScope !== 'open' && a.props.promptScope !== 'limited').length;
      if (!hit.length) {
        if (unknown) w.need('partial:에이전트별 시스템 프롬프트 판정');
        return [];
      }
      const by = [...new Set(hit.map((a) => String(a.props.promptScopeBy ?? '')).filter(Boolean))].join(' · ');
      const at = [...new Set(hit.map((a) => String(a.props.promptScopeAt ?? '')).filter(Boolean))].sort();
      const when = at.length > 1 ? `${at[0]} ~ ${at[at.length - 1]}` : at[0] ?? '';
      const basis = [by && `판정 모델 ${by}`, when && `판정일 ${when}`].filter(Boolean).join(' · ');
      return [{
        id: 'prompt-scope', rule: 'prompt-scope', title: '조회 · 답변 범위 제한 없이 배포', severity: 'mid', kind: 'ops', category: 'content',
        affected: ids(hit), anchor: w.action('agent.deploy')?.id,
        detail: `시스템 프롬프트에 조회 · 답변 범위를 한정하는 지시가 없는 채로 배포되었습니다. 판정 모델이 에이전트마다 시스템 프롬프트를 읽고 판정했습니다${basis ? `(${basis})` : ''}. 에이전트별 근거는 범위 판정 근거 항목에서 확인할 수 있습니다.${unknown ? ` 판정하지 못한 에이전트 ${unknown}개는 빼고 판정했습니다(일부만 읽음).` : ''}`,
        fix: '에이전트가 다루는 업무 · 데이터 범위와 범위 밖 요청의 처리 방법을 시스템 프롬프트에 명시하고 재배포 결재를 상신합니다.',
        where: placeOfType('Agent'),
      }];
    },
  },
  {
    id: 'rsi-records', title: 'RSI 턴 녹화 보존', category: 'content',
    when: 'RSI 턴 녹화 통제가 없거나 적용되지 않고 Agent Geny RSI 에이전트가 있는 경우',
    run: (w) => {
      const s = w.setting('RSI_TURN_RECORDING');
      const state = controlState(w, 'RSI_TURN_RECORDING');
      const hit = agents(w).filter((a) => a.props.engine === 'geny_rsi');
      if (!s || !state || state === 'closed' || !hit.length) return [];
      return [{
        id: 'rsi-records', rule: 'rsi-records', title: 'RSI 녹화가 개인정보 통제 밖이고 삭제 뒤에도 남음', severity: 'mid', category: 'content',
        affected: ids(hit), anchor: s.id,
        detail: 'RSI 녹화(에이전트당 60개)는 대화 원문을 담고, 키 · 자격 증명 외에는 개인정보 통제가 적용되지 않습니다. 에이전트 · 고정본을 삭제해도 RSI 표 다섯 개가 남습니다. 고정 · 게스트 턴의 녹화 여부는 런타임 코드로 확인되지 않았습니다.',
        ...controlFix(s, state, '삭제 시 RSI 표를 함께 정리하고, 고정 · 게스트 턴은 녹화하지 않습니다.'),
      }];
    },
  },
  {
    id: 'sandbox', title: '샌드박스 격리', category: 'isolation',
    when: '샌드박스가 공용 파드이거나, 셸 격리가 가능한 경우에만 적용되거나, 외부 노출 앱이 작업 샌드박스에서 실행되거나, 사본 샌드박스가 대화를 넘어 유지되는 경우',
    run: (w) => w.ofType('Sandbox').flatMap((s) => {
      const inside = w.in(s.id, 'runsIn');
      const users = ids(inside);
      const out: Finding[] = [];
      if (s.props.mode === 'legacy') out.push({
        id: `sandbox-legacy:${s.id}`, rule: 'sandbox', title: '샌드박스를 여러 사용자가 한 파드에서 함께 씀', severity: 'high', kind: 'setting', category: 'isolation',
        affected: [s.id, ...users], anchor: w.setting('SANDBOX_ROLE')?.id,
        detail: '공용 파드(legacy)에서는 사용자 사이의 파일 · 프로세스 격리가 없습니다.',
        fix: `${w.setting('SANDBOX_ROLE')?.title ?? '러너 역할'} 값을 「${fmtSetting('control', 'SANDBOX_ROLE')}」로 변경합니다.`,
        where: '',
      });
      if (s.props.confine !== 'require') out.push({
        id: `sandbox-confine:${s.id}`, rule: 'sandbox', title: s.props.confine === 'off' ? '셸 격리 꺼짐' : s.props.confine === 'unknown' ? '셸 격리 설정을 확인하지 못함' : '셸 격리가 가능한 경우에만 적용', severity: s.props.confine === 'off' ? 'high' : 'low', kind: 'setting', category: 'isolation',
        affected: [s.id], anchor: w.setting('SANDBOX_SHELL_CONFINE')?.id,
        detail: s.props.confine === 'off' ? '명령을 세션 계정 · 마운트 격리 없이 실행합니다.' : `${s.props.confine === 'unknown' ? '배포 값을 알려 주는 API 가 없어 설정 값을 확인하지 못했습니다. 기본값은 가능한 경우입니다. ' : ''}격리 도구를 쓸 수 없는 환경에서는 격리 없이 셸이 실행됩니다.`,
        fix: `${w.setting('SANDBOX_SHELL_CONFINE')?.title ?? '셸 격리'} 값을 「${fmtSetting('require', 'SANDBOX_SHELL_CONFINE')}」로 변경합니다.`,
        where: '',
      });
      const apps = inside.filter((x) => x.type === 'AgentApp' && w.in(x.id, 'exposes').length > 0);
      if (apps.length && inside.some((x) => x.type === 'Agent')) out.push({
        id: `sandbox-app:${s.id}`, rule: 'sandbox', title: '외부 호출을 받는 앱이 작업 샌드박스에서 함께 실행', severity: 'mid', kind: 'product', category: 'isolation',
        affected: [s.id, ...users], anchor: apps[0].id,
        detail: '사용자 · 경로 수준으로만 분리되어 앱 폭주 시 주인 턴과 함께 느려지고, 주인 파드가 재시작되면 서빙이 중단되며, 같은 파드의 셸이 다음 복원 전까지 봉인 버전의 로컬 사본을 변경할 수 있습니다.',
        fix: '외부에 연 앱은 전용 서빙 자리에서 실행합니다.',
        where: '제품 보강',
      });
      if (s.props.releaseScope !== 'conversation' && inside.some((x) => x.type === 'Agent' && (x.props.variant === 'frozen' || x.props.variant === 'publication'))) out.push({
        id: `sandbox-release:${s.id}`, rule: 'sandbox', title: '사본의 샌드박스가 대화를 넘어 유지', severity: 'high', kind: 'product', category: 'isolation',
        affected: [s.id, ...users], anchor: w.setting('RESTRICTED_TURN_ON_ERROR')?.id,
        detail: '고정본 · 배포본 대화가 에이전트 단위 샌드박스를 이어 써서 파일 · 패키지 · 사용자 정보가 다음 대화로 넘어갑니다.',
        fix: '사본의 샌드박스는 대화마다 고정 시점 보관본에서 새로 만듭니다.',
        where: '제품 보강',
      });
      return out;
    }),
  },
  {
    id: 'sandbox-egress', title: '샌드박스 바깥 연결', category: 'isolation',
    when: '나가는 통신을 막는 장치가 없는 기존 샌드박스에서 일할 수 있는 에이전트(에이전트 컴퓨터 에이전트의 배포 대화 · 넘기기 포함)가 있는 경우',
    run: (w) => {
      const out: Finding[] = [];
      w.ofType('Sandbox').forEach((s) => {
        // 기존 샌드박스에 닿을 수 있는 에이전트만(inSandbox). 정하지 못한 에이전트는 그 에이전트만 모르고, 수를 공백 설명에 남긴다
        const all = w.in(s.id, 'runsIn').filter((x) => x.type === 'Agent');
        const here = all.filter((a) => inSandbox(w, a) === true);
        const unknown = all.filter((a) => inSandbox(w, a) === undefined);
        // 막는 장치가 없다는 것은 제품 코드 사실(sbx 근거 vm_network.py). 차단 대상(egressDeny)은 네트워크 정책을 둔 경우의 값(기준안 · 조치가 그래프 사본에 둔다)
        const deny = list(s.props.egressDeny);
        if (s.props.egressControl !== 'none') return;
        if (!here.length) {
          if (unknown.length && (!deny.includes('corp_db') || !deny.includes('platform_internal'))) w.need(PLACE_UNREAD);
          return;
        }
        const egressSet = w.setting('SANDBOX_EGRESS_POLICY')?.id;
        // 에이전트 컴퓨터 에이전트가 들어 있으면 그 근거(rk-vm)를 대상에 넣고 어느 길로 닿는지 적는다
        const { kind: vmKind, via } = vmVia(w, here);
        // 대상 목록에 붙이는 DB 연결은 공백이 있는지 가르는 데 쓰지 않는다(그 원본을 일부만 읽어도 이 공백의 판정은 그대로다)
        const dbs = w.listing(() => here.flatMap((a) => w.out(a.id, 'uses').filter((x) => x.type === 'DbConnection')));
        if (!deny.includes('corp_db')) out.push({
          id: `sandbox-corpdb:${s.id}`, rule: 'sandbox-egress', title: '샌드박스에서 회사 DB 대역 연결 가능', severity: 'high', kind: 'product', category: 'isolation',
          affected: ids([s, ...here, ...(vmKind ? [vmKind] : []), ...dbs]), anchor: egressSet,
          detail: `노드는 역할 · 연결 공유로 통제되지만 샌드박스 코드는 네트워크로 막아야 같은 자산에 가는 두 경로의 통제가 일치합니다. 셸 · 파이썬이 회사 DB 에 직접 연결해 역할 통제를 우회합니다.${via}${placeNote(unknown.length)}`,
          fix: '샌드박스 워커 파드에 회사 DB 대역 차단 네트워크 정책을 적용합니다.',
          where: '제품 보강',
        });
        if (!deny.includes('platform_internal')) out.push({
          id: `sandbox-internal:${s.id}`, rule: 'sandbox-egress', title: '샌드박스에서 플랫폼 내부 서비스 연결 가능', severity: 'high', kind: 'product', category: 'isolation',
          affected: ids([s, ...here, ...(vmKind ? [vmKind] : [])]), anchor: egressSet,
          detail: `샌드박스 코드가 core · Redis · 플랫폼 DB · MCP 스테이션에 직접 연결할 수 있습니다(구조 판독, 시험 전). core · workflow 는 서명된 신원만 믿지만, MCP 스테이션은 호출자가 보낸 슈퍼유저 값으로 검증을 생략하는 것으로 읽힙니다(7월 버전 기준).${via}${placeNote(unknown.length)}`,
          fix: '샌드박스 워커 파드에서 플랫폼 내부 서비스 연결을 차단합니다.',
          where: '제품 보강',
        });
      });
      return out;
    },
  },
  {
    id: 'vm-egress', title: '에이전트 컴퓨터 바깥 연결', category: 'isolation',
    when: '에이전트 컴퓨터에서 일하는 에이전트의 나가는 통신 정책이 전체 허용이거나, 정책 · 관리자 기본값이 없고 예전 전역 설정이 모든 공인 주소를 여는 경우',
    run: (w) => {
      const out: Finding[] = [];
      // 에이전트 컴퓨터는 그 에이전트의 나가는 통신 정책 값대로: 전체 허용, 또는 정책 · 관리자 기본값이 없고 예전 전역 설정이 모든 공인 주소를 여는 경우(egressPublic).
      // 차단 · 부분 허용은 플랫폼 주소와 관리자가 지목한(또는 결재로 연) 대상만 열려 통제된 것으로 본다. 값을 읽지 못한 에이전트는 그 에이전트만 모른다
      const vm = agents(w).filter((a) => a.props.workPlace === 'vm');
      const pub = vm.filter((a) => a.props.egressPublic === true);
      const vmUnknown = vm.filter((a) => a.props.egressPublic === undefined).length;
      const vmSet = w.find('Setting', (x) => x.props.key === 'XGEN_VM_EGRESS_MODE');
      if (pub.length) out.push({
        id: 'vm-egress-public', rule: 'vm-egress', title: '에이전트 컴퓨터에서 모든 공인 주소로 나갈 수 있음', severity: 'mid', kind: 'ops', category: 'isolation',
        affected: ids(pub), anchor: vmSet?.id,
        detail: `나가는 통신 정책이 전체 허용이거나, 정책과 관리자 기본값이 없어 예전 전역 설정이 모든 공인 주소를 엽니다. 에이전트 코드가 바깥 인터넷 어디로든 데이터를 보낼 수 있습니다. 사설 대역은 따로 지목한 대상만 열립니다.${vmUnknown ? ` 나가는 통신 정책을 확인하지 못한 에이전트 ${vmUnknown}개는 빼고 판정했습니다(일부만 읽음).` : ''}`,
        fix: '이 에이전트들의 나가는 통신 정책을 차단 또는 부분 허용으로 변경합니다. 정책을 정하지 않은 에이전트는 관리자 기본값을 정합니다.',
        where: String(vmSet?.props.menu ?? ''),
      });
      else if (vmUnknown) w.need('partial:에이전트 컴퓨터의 나가는 통신 정책(에이전트 컴퓨터 목록 · 기본 통신 설정)');
      return out;
    },
  },
  {
    id: 'smtp', title: '메일 허용 도메인', category: 'isolation',
    when: '설정 SMTP_ALLOWED_DOMAINS 가 비어 있고 메일 도구 묶음을 쓰는 에이전트가 있는 경우',
    run: (w) => {
      const s = w.setting('SMTP_ALLOWED_DOMAINS');
      // 이 설정이 닿는 묶음을 쓰는 에이전트
      const hit = s ? ids(w.out(s.id, 'configures').filter((b) => b.type === 'ToolBundle').flatMap((b) => w.in(b.id, 'callsTool')).filter((a) => a.type === 'Agent')).map((id) => w.get(id)!) : [];
      if (!s || s.props.value || !hit.length) return [];
      return [{
        id: 'smtp', rule: 'smtp', title: '메일 허용 도메인이 비어 있음', severity: 'mid', kind: 'setting', category: 'isolation',
        affected: ids(hit), anchor: s.id,
        detail: '허용 도메인이 비어 있어 메일 발송 노드가 사외 주소로도 보낼 수 있습니다(수신자 수 상한만 있음). 이 값은 메일 발송 노드에만 적용되고 Geny 기본 도구 gmail_send 는 대상이 아닙니다.',
        fix: `${s.title}에 사내 도메인을 추가합니다.`,
        where: placeOfType('Setting'),
      }];
    },
  },
  {
    id: 'api-hosts', title: 'API 도구 대상 호스트', category: 'isolation',
    when: '설정 XGEN_API_TARGET_ALLOW_HOSTS 가 비어 있고 API 도구를 쓰는 에이전트가 있는 경우',
    run: (w) => {
      const s = w.setting('XGEN_API_TARGET_ALLOW_HOSTS');
      const hit = agentsUsing(w, ['ApiTool']);
      if (!s || s.props.value || !hit.length) return [];
      return [{
        id: 'api-hosts', rule: 'api-hosts', title: 'API 도구 대상 허용 호스트가 비어 있음', severity: 'mid', kind: 'setting', category: 'isolation',
        affected: ids([...hit, ...hit.flatMap((a) => w.out(a.id, 'uses').filter((o) => o.type === 'ApiTool'))]), anchor: s.id,
        detail: '비워 두면 차단하지 않고 경고 기록만 남깁니다.',
        fix: '호출할 사내 시스템 호스트를 허용 목록에 넣습니다.',
        where: placeOfType('Setting'),
      }];
    },
  },
  {
    id: 'hitl', title: '외부 전송 도구의 사용자 확인', category: 'isolation',
    when: '도구 묶음(msg).실행 전 사용자 확인 = 아니요 이고 그 묶음을 쓰는 에이전트가 있는 경우',
    run: (w) => {
      const b = w.find('ToolBundle', sendsOut);
      const hit = b ? w.in(b.id, 'callsTool').filter((a) => a.type === 'Agent') : [];
      if (!b || b.props.hitl || !hit.length) return [];
      return [{
        id: 'hitl', rule: 'hitl', title: '외부 전송 도구를 사용자 확인 없이 실행', severity: 'low', kind: 'product', category: 'isolation',
        affected: ids(hit), anchor: b.id,
        detail: '메일 발송처럼 밖으로 내보내는 도구도 확인 없이 실행됩니다. 런타임에 실행 전 승인 장치는 있지만 켠 도구가 없고, 켜더라도 승인자는 요청한 본인과 같은 주체여야 해서 권한 분리가 없습니다.',
        fix: '외부 전송 도구는 실행 전 사용자 확인을 거치게 합니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'exposure', title: '외부 노출 경로', category: 'isolation',
    when: '외부 노출 경로가 에이전트 · 앱을 노출하고 인증 · 버전 고정 · 요청 한도 · 키 보관 · 호출 기록 · 대화 id · 만료 중 하나가 빠진 경우',
    run: (w) => w.ofType('Exposure').flatMap((e) => {
      const t = w.out(e.id, 'exposes');
      if (!t.length) return [];
      const auth = list(e.props.auth);
      const affected = ids([e, ...t, ...t.filter((x) => x.type === 'AgentApp').flatMap((x) => w.out(x.id, 'builtBy'))]);
      return EXPOSURE_CHECKS.filter((c) => c.hit(e, auth)).map((c): Finding => ({
        id: `${c.id}:${e.id}`, rule: 'exposure', title: `${e.title}: ${c.title}`, severity: c.severity, kind: 'product', category: c.category,
        affected, anchor: e.id, detail: c.detail, fix: c.fix, where: '제품 보강',
      }));
    }),
  },
  {
    id: 'mcp-host', title: 'MCP 실행 자리 격리', category: 'isolation',
    when: '서버 MCP 의 실행 자리가 플랫폼 비밀값을 물려주거나 세션 생성에 인증이 없는 경우',
    run: (w) => {
      const srv = w.ofType('McpServer').filter((m) => m.props.location === 'server');
      const withUsers = (xs: Obj[]) => ids([...xs, ...xs.flatMap((m) => w.in(m.id, 'uses'))]);
      const secrets = srv.filter((m) => m.props.hostSecrets === true);
      const noAuth = srv.filter((m) => m.props.hostAuth === false);
      const out: Finding[] = [];
      if (secrets.length) out.push({
        id: 'mcp-host-secrets', rule: 'mcp-host', title: '서버 MCP 가 플랫폼 비밀값을 상속', severity: 'high', kind: 'product', category: 'isolation',
        affected: withUsers(secrets), anchor: secrets[0].id,
        detail: 'MCP 스테이션의 자식 프로세스가 파드 환경 변수(Redis · DB · 내부 키)를 그대로 물려받습니다.',
        fix: '자식 프로세스 환경 변수를 허용 목록으로 줄입니다.',
        where: '제품 보강',
      });
      if (noAuth.length) out.push({
        id: 'mcp-host-auth', rule: 'mcp-host', title: 'MCP 세션 생성에 서비스 간 인증 없음', severity: 'mid', kind: 'product', category: 'isolation',
        affected: withUsers(noAuth), anchor: noAuth[0].id,
        detail: '클러스터 안에서 누구나 MCP 세션을 만들고 사용자 id 를 쿼리 값으로 지정합니다.',
        fix: '세션 생성에 서비스 간 인증을 두고, 사용자 id 는 인증된 호출에서만 받습니다.',
        where: '제품 보강',
      });
      return out;
    },
  },
  {
    id: 'eval-in-approval', title: '배포 결재 안의 위험도 평가', category: 'evidence',
    when: '배포 결재가 필수가 아니거나 배포 결재 행위 → 결재선 → 양식 경로에 평가지가 없고, 결재 진행 중인 에이전트가 있는 경우',
    run: (w) => {
      const act = w.action('agent.deploy');
      if (!act || act.props.exists === false) return [];
      // 결재 필수가 꺼져 있으면 결재선에 평가지가 있어도 평가를 거치지 않는다
      const required = act.props.required === true;
      const line = w.out(act.id, 'routesTo')[0];
      const form = line ? w.out(line.id, 'usesForm')[0] : undefined;
      if (required && form?.props.hasEvaluation) return [];
      const pending = agents(w).filter((a) => a.props.stage === 'pending');
      if (!pending.length) return [];
      const ev = w.ofType('EvaluationForm')[0];
      const engine = ev?.props.inApproval !== false;
      return [{
        id: 'eval-in-approval', rule: 'eval-in-approval', title: required ? '배포 결재에 위험도 평가지가 없음' : '배포가 위험도 평가를 거치지 않음', severity: 'high', kind: engine ? 'setting' : 'product', category: 'evidence',
        affected: ids(pending), anchor: ev?.id ?? act.id,
        detail: !required
          ? '에이전트 배포가 결재 필수가 아니어서 위험도 평가지를 거치지 않고 배포됩니다. 위험 등급이 없으면 점검 주기도 정해지지 않습니다.'
          : engine
            ? '에이전트 배포가 평가지 없는 결재선으로 가서, 위험 등급 없이 배포될 수 있습니다. 위험 등급이 없으면 점검 주기도 정해지지 않습니다.'
            : '위험도 평가가 배포 승인과 다른 화면에서 따로 이뤄집니다. 승인과 평가가 하나의 결재 문서로 연결되지 않습니다.',
        fix: !engine ? '결재 엔진으로 옮겨 배포 결재 마지막 단계에서 평가지를 채우게 합니다.' : required ? '에이전트 배포를 평가지가 있는 결재선에 고정합니다.' : '에이전트 배포를 결재 필수로 두고 평가지가 있는 결재선에 고정합니다.',
        where: placeOfType('ApprovalAction'),
      }];
    },
  },
  {
    id: 'risk-missing', title: '위험도 평가 없는 운영', category: 'evidence',
    when: '에이전트.배포 단계 = 배포됨 이고 위험도 평가가 없는 경우',
    run: (w) => {
      const hit = agents(w).filter((a) => a.props.stage === 'deployed' && !w.out(a.id, 'assessedAs').length);
      if (!hit.length) return [];
      return [{
        id: 'risk-missing', rule: 'risk-missing', title: '위험도 평가 없이 운영 중인 에이전트', severity: 'mid', kind: 'ops', category: 'evidence',
        affected: ids(hit), anchor: w.ofType('EvaluationForm')[0]?.id,
        detail: '위험 등급 없이 배포되어 운영 중입니다.',
        fix: '재평가 결재를 상신해 위험 등급을 확정합니다.',
        where: placeOfType('RiskAssessment'),
      }];
    },
  },
  {
    id: 'sensitive-no-risk', title: '민감 데이터를 쓰는 미평가 에이전트', category: 'evidence',
    when: '에이전트가 쓰는 자산이 데이터 분류(개인정보 · 신용정보)로 분류되어 있고 위험도 평가가 없는 경우',
    run: (w) => {
      const hit = agents(w).filter((a) => !w.out(a.id, 'assessedAs').length && w.out(a.id, 'uses').some((asset) => w.out(asset.id, 'classifiedAs').some((c) => c.props.sensitivity === 'personal' || c.props.sensitivity === 'credit')));
      if (!hit.length) return [];
      const cats = ids(hit.flatMap((a) => w.out(a.id, 'uses').flatMap((x) => w.out(x.id, 'classifiedAs'))));
      return [{
        id: 'sensitive-no-risk', rule: 'sensitive-no-risk', title: '개인 · 신용정보를 쓰는데 위험도 평가가 없음', severity: 'high', kind: 'ops', category: 'evidence',
        affected: ids(hit), anchor: cats[0],
        detail: '개인정보 또는 신용정보로 분류된 자산을 쓰는 에이전트에 위험도 평가가 없습니다.',
        fix: '위험도 평가를 먼저 끝내고 배포 · 공유합니다.',
        where: placeOfType('RiskAssessment'),
      }];
    },
  },
  {
    id: 'inspection-overdue', title: '점검 기한 초과', category: 'evidence',
    when: '점검.결과 = 기한 지남 인 경우',
    run: (w) => w.ofType('Inspection').filter((i) => i.props.result === 'overdue').map((i) => ({
      id: `overdue:${i.id}`, rule: 'inspection-overdue', title: '점검 기한이 지난 에이전트', severity: 'mid' as const, kind: 'ops' as const, category: 'evidence' as const,
      affected: ids(w.in(i.id, 'inspectedBy')), anchor: i.id,
      detail: `${i.props.due ?? ''} 예정이던 점검이 등록되지 않았습니다.`,
      fix: '점검을 등록하고 결과를 남깁니다.',
      where: placeOfType('Inspection'),
    })),
  },
  {
    id: 'request-stale', title: '오래 멈춘 결재', category: 'evidence',
    when: '결재 문서.상태 = 진행 중 이고 대기 일수가 운영 정책의 기준(기본 30일)을 넘는 경우',
    run: (w) => w.ofType('ApprovalRequest').filter((r) => r.props.status === 'pending' && Number(r.props.waitDays) > POLICY.approvalWaitDays).map((r) => ({
      id: `stale:${r.id}`, rule: 'request-stale', title: `${r.props.waitDays}일째 처리되지 않은 결재`, severity: 'low' as const, kind: 'ops' as const, category: 'evidence' as const,
      affected: ids(w.in(r.id, 'recordedAs')), anchor: r.id,
      detail: `「${r.title}」 결재가 ${r.props.step} 단계에서 멈춰 있습니다.`,
      fix: '결재자를 변경하거나 회수 후 다시 상신합니다.',
      where: placeOfType('ApprovalRequest'),
    })),
  },
  {
    id: 'exposure-no-record', title: '승인 기록 없이 열려 있는 배포 · 앱', category: 'evidence',
    when: '배포된 에이전트, API 가 열리거나 공유된 앱에 승인된 결재 문서가 연결되어 있지 않은 경우(예약 작업 · 도구 게시물은 결재 행위 규칙이 봄)',
    run: (w) => {
      const targets = [...agents(w).filter((a) => a.props.stage === 'deployed'), ...w.ofType('AgentApp').filter(appOpen)];
      const hit = targets.filter((x) => !w.out(x.id, 'recordedAs').some((r) => r.props.status === 'approved'));
      if (!hit.length) return [];
      return [{
        id: 'exposure-no-record', rule: 'exposure-no-record', title: `승인 기록 없이 열려 있는 배포 · 앱 ${hit.length}개`, severity: 'mid', kind: 'ops', category: 'evidence',
        affected: ids(hit), anchor: w.action('agent.deploy')?.id,
        detail: `${hit.length}개 대상이 외부에 열려 있지만 승인된 결재 문서가 연결되어 있지 않아 누가 허락했는지 확인할 수 없습니다.`,
        fix: '결재 문서를 찾아 연결하거나 재배포 결재로 승인 기록을 남깁니다.',
        where: placeOfType('ApprovalRequest'),
      }];
    },
  },
  {
    id: 'owner-inactive', title: '비활성 사용자가 소유한 노출 대상', category: 'evidence',
    when: '비활성 사용자가 공유된 에이전트 · 열린 앱을 소유하거나 예약 작업을 등록한 경우(에이전트 배포는 세션 발급 시 주인 활성을 확인하므로 제외)',
    run: (w) => w.ofType('Person').filter((p) => p.props.status === 'inactive').flatMap((p) => {
      const ags = w.out(p.id, 'owns').filter((x) => x.type === 'Agent');
      const exposed = ids([
        ...ags.filter((a) => a.props.shared === true),
        ...ags.flatMap((a) => w.in(a.id, 'builtBy')).filter(appOpen),
        ...w.out(p.id, 'owns').filter((x) => x.type === 'Schedule'),
      ]);
      if (!exposed.length) return [];
      return [{
        id: `owner-inactive:${p.id}`, rule: 'owner-inactive', title: `${p.title}: 비활성 사용자의 노출 대상 ${exposed.length}개`, severity: 'high' as const, kind: 'ops' as const, category: 'evidence' as const,
        affected: [p.id, ...exposed], anchor: p.id,
        detail: '비활성 사용자가 소유한 공유 에이전트 · 열린 앱과 등록한 예약 작업이 계속 열려 있습니다. 예약 실행(등록자) · 앱 공유 링크 · 앱 API 키는 계정의 활성 여부를 확인하지 않습니다.',
        fix: '다른 사용자에게 이관하거나 정지합니다.',
        where: placeOfType('Person'),
      }];
    }),
  },
  {
    id: 'release-incomplete', title: '불완전한 사본', category: 'evidence',
    when: '사본 기록에 경고가 남아 있는 경우',
    run: (w) => {
      const recs = w.ofType('ReleaseRecord').filter((r) => list(r.props.warnings).length > 0);
      if (!recs.length) return [];
      return [{
        id: 'release-incomplete', rule: 'release-incomplete', title: '경고가 남은 고정본 · 배포본', severity: 'mid', kind: 'ops', category: 'evidence',
        affected: ids([...recs, ...recs.flatMap((r) => w.in(r.id, 'releasedAs'))]), anchor: recs[0].id,
        detail: '보관본 없이 색인만으로 고정했거나 원본 발행 · 자산 복사에 실패한 사본입니다.',
        fix: '원본에서 다시 고정하거나 재배포합니다.',
        where: placeOfType('Agent'),
      }];
    },
  },
  {
    id: 'release-env-unlisted', title: '설치 패키지가 기록되지 않은 사본', category: 'evidence',
    when: '사본 기록에 즉석 설치 패키지 목록이 없는 경우',
    run: (w) => {
      const recs = w.ofType('ReleaseRecord').filter((r) => r.props.envListed === false);
      if (!recs.length) return [];
      return [{
        id: 'release-env-unlisted', rule: 'release-env-unlisted', title: `설치 패키지가 기록되지 않은 사본 ${recs.length}개`, severity: 'low', kind: 'product', category: 'evidence',
        affected: ids(recs.flatMap((r) => w.in(r.id, 'releasedAs'))), anchor: recs[0].id,
        detail: '즉석 설치 패키지가 사본 기록에 없어 보관본이 사라지면 같은 환경을 재현할 수 없습니다.',
        fix: '고정 시 설치된 패키지 목록을 사본 기록에 남깁니다.',
        where: '제품 보강',
      }];
    },
  },
  {
    id: 'tool-recall', title: '게시 회수 수단 없음', category: 'evidence',
    when: '도구 게시 회수 기능이 없거나 꺼져 있고 도구 게시 행위가 있는 경우',
    run: (w) => {
      const s = w.setting('TOOL_STORE_RECALL');
      const state = controlState(w, 'TOOL_STORE_RECALL');
      const pub = w.action('tool.publish');
      if (!s || !state || state === 'closed' || !pub || pub.props.exists === false) return [];
      const targets = w.out(s.id, 'configures');
      return [{
        id: 'tool-recall', rule: 'tool-recall', title: '내려받은 도구를 회수할 수 없음', severity: 'mid', category: 'evidence',
        affected: ids([...targets, ...targets.flatMap((t) => w.in(t.id, 'callsTool'))]), anchor: s.id,
        detail: '도구 스토어 게시를 내려도 내려받은 사본은 계속 쓰이고, 관리자가 사본을 회수하는 수단과 도구 기준 호출 기록이 없습니다.',
        ...controlFix(s, state, '게시를 회수하면 설치 사본을 비활성화하고 도구 기준 호출 기록을 남깁니다.'),
      }];
    },
  },
  // ── 자원: 샌드박스 · 작업 공간의 한도, 자원 종류의 한도 출처 · 관리 화면 · 감사 기록 ──
  {
    id: 'resource-quota', title: '자원 한도', category: 'budget',
    when: '샌드박스 · 작업 공간의 사용량이 한도에 닿았거나 한도가 없는 경우',
    run: (w) => {
      const inst = [...w.ofType('AgentSandbox'), ...w.ofType('Workspace')];
      const withAgents = (xs: Obj[]) => ids([...xs, ...xs.flatMap((x) => resourceAgents(w, x))]);
      const gate = w.action('agent.resources')?.id;
      const out: Finding[] = [];
      inst.filter((x) => usageState(x) === 'over').forEach((x) => out.push({
        id: `resource-over:${x.id}`, rule: 'resource-quota', title: `${x.title}: 한도 초과`, severity: 'high', kind: 'ops', category: 'budget',
        affected: withAgents([x]), anchor: gate,
        detail: `사용량 ${fmtMB(x.props.usedMB)}, 한도 ${fmtMB(x.props.quotaMB)}입니다. ${x.type === 'AgentSandbox' ? '한도를 넘은 샌드박스는 삭제 명령만 실행합니다.' : '한도에 닿은 작업 공간은 새 파일을 저장하지 않고 보류합니다.'}`,
        fix: '용량을 정리하거나 용량 변경을 상신합니다.',
        where: placeOfType('ResourceKind'),
      }));
      const near = inst.filter((x) => usageState(x) === 'near');
      if (near.length) out.push({
        id: 'resource-near', rule: 'resource-quota', title: `한도 임박 자원 ${near.length}개`, severity: 'low', kind: 'ops', category: 'budget',
        affected: withAgents(near), anchor: gate,
        detail: `사용량이 한도의 ${NEAR_PCT}% 이상입니다. 한도를 넘으면 샌드박스는 삭제 명령만 실행하고 작업 공간은 새 파일을 저장하지 않고 보류합니다.`,
        fix: '용량을 정리하거나 용량 변경을 상신합니다.',
        where: placeOfType('ResourceKind'),
      });
      const defaultOf = (type: string) => w.setting(type === 'AgentSandbox' ? 'AGENT_RESOURCE_SANDBOX_DEFAULT_MB' : 'AGENT_RESOURCE_WORKSPACE_DEFAULT_MB');
      const free = inst.filter((x) => x.props.quotaMB === 0);
      if (free.length) out.push({
        id: 'resource-unlimited', rule: 'resource-quota', title: `한도 없는 자원 ${free.length}개`, severity: 'mid', kind: 'setting', category: 'budget',
        affected: withAgents(free), anchor: defaultOf(free[0].type)?.id ?? gate,
        detail: '제한 없음으로 둔 자원은 파드 디스크 한도까지 사용하고, 그 한도를 넘으면 같은 사용자의 모든 실행이 중단됩니다.',
        fix: '플랫폼 기본값 이하의 한도를 지정합니다.',
        where: placeOfType('ResourceKind'),
      });
      const zero = ['AgentSandbox', 'Workspace'].map(defaultOf).filter((s): s is Obj => !!s && settingNum(s) === 0);
      if (zero.length) {
        const targets = zero.flatMap((s) => w.out(s.id, 'configures'));
        out.push({
          id: 'resource-unlimited:default', rule: 'resource-quota', title: '자원 기본 한도가 제한 없음', severity: 'high', kind: 'setting', category: 'budget',
          affected: ids([...zero, ...targets, ...targets.flatMap((x) => resourceAgents(w, x))]), anchor: zero[0].id,
          detail: `${zero.map((s) => s.title).join(' · ')} 값이 제한 없음입니다. 개별 한도를 지정하지 않은 자원은 파드 디스크 한도까지 사용하고, 그 한도를 넘으면 같은 사용자의 모든 실행이 중단됩니다.`,
          fix: '기본 한도를 지정합니다.',
          where: placeOfType('ResourceKind'),
        });
      }
      const held = w.ofType('Workspace').filter((x) => Number(x.props.heldFiles) > 0);
      if (held.length) out.push({
        id: 'resource-held', rule: 'resource-quota', title: `보류 파일이 있는 작업 공간 ${held.length}개`, severity: 'mid', kind: 'ops', category: 'budget',
        affected: withAgents(held), anchor: gate,
        detail: `한도에 닿아 작업 공간에 저장하지 않고 보류한 파일이 ${held.reduce((n, x) => n + Number(x.props.heldFiles), 0).toLocaleString('ko-KR')}개 있습니다. 보류한 파일은 삭제되지 않으며 용량을 확보한 뒤 다시 저장됩니다.`,
        fix: '용량을 정리하거나 용량 변경을 상신합니다.',
        where: placeOfType('ResourceKind'),
      });
      return out;
    },
  },
  {
    id: 'resource-nolimit', title: '한도 없는 자원 종류', category: 'budget',
    when: '자원 종류.한도 출처 = 한도 없음 인 경우',
    run: (w) => w.ofType('ResourceKind').filter((k) => k.props.limitBy === 'none').map((k) => ({
      id: `resource-nolimit:${k.props.key}`, rule: 'resource-nolimit', title: `${k.title}에 한도가 없음`,
      severity: (k.props.key === 'memory' || k.props.key === 'schedule' ? 'mid' : 'low') as Severity, kind: 'product' as const, category: 'budget' as const,
      affected: ids([k, ...kindAgents(w, [k])]), anchor: k.id,
      detail: String(k.props.limit ?? ''),
      fix: '에이전트별 또는 사용자별 한도와 초과한 경우의 동작을 둡니다.',
      where: '제품 보강',
    })),
  },
  {
    id: 'resource-unmanaged', title: '관리 화면에서 변경할 수 없는 한도', category: 'budget',
    when: '설정 RESOURCE_LIMIT_ADMIN 이 제품에 없거나 꺼져 있고 한도 출처가 배포 설정 · 코드 상수인 자원 종류가 있는 경우',
    run: (w) => {
      const s = w.setting('RESOURCE_LIMIT_ADMIN');
      const state = controlState(w, 'RESOURCE_LIMIT_ADMIN');
      const hit = w.ofType('ResourceKind').filter((k) => k.props.limitBy === 'deploy' || k.props.limitBy === 'code');
      if (!s || !state || state === 'closed' || !hit.length) return [];
      return [{
        id: 'resource-unmanaged', rule: 'resource-unmanaged', title: `관리 화면에서 한도를 변경할 수 없는 자원 ${hit.length}종`, severity: 'low', category: 'budget',
        affected: ids(hit), anchor: s.id,
        detail: '한도가 배포 설정이나 코드 상수로만 정해져 관리 화면 · 권한 키 · 변경 이력이 없습니다.',
        ...controlFix(s, state, '한도를 운영 설정으로 두고 변경 이력을 남깁니다.'),
      }];
    },
  },
  {
    id: 'resource-unlogged', title: '감사 기록에 남지 않는 자원 관리 행위', category: 'evidence',
    when: '설정 RESOURCE_ADMIN_AUDIT 이 제품에 없거나 꺼져 있고, 결재 대상 행위가 연결된 자원 종류의 변경 기록이 일부 · 프로세스 로그 · 없음인 경우',
    run: (w) => {
      const s = w.setting('RESOURCE_ADMIN_AUDIT');
      const state = controlState(w, 'RESOURCE_ADMIN_AUDIT');
      const hit = w.ofType('ResourceKind').filter((k) => ['partial', 'log', 'none'].includes(String(k.props.changeLog)) && w.out(k.id, 'gatedBy').length > 0);
      if (!s || !state || state === 'closed' || !hit.length) return [];
      return [{
        id: 'resource-unlogged', rule: 'resource-unlogged', title: `삭제 · 변경이 감사 기록에 남지 않는 자원 ${hit.length}종`, severity: 'mid', category: 'evidence',
        affected: ids(hit), anchor: s.id,
        detail: '삭제 · 회수 · 세션 종료 · 환경 캐시 삭제와 배포 값 변경이 프로세스 로그에만 남거나 기록되지 않아 누가 언제 실행했는지 조회할 수 없습니다.',
        ...controlFix(s, state, '자원 관리 행위를 감사 표에 남깁니다.'),
      }];
    },
  },
  {
    id: 'resource-invisible', title: '현황을 볼 수 없는 자원', category: 'evidence',
    when: '설정 RESOURCE_ADMIN_VIEW 가 제품에 없거나 꺼져 있고, 결재 대상 행위가 연결된 자원 종류 중 관리 화면 = 아니요 이고 단위가 설치 전체가 아닌 것이 있는 경우',
    run: (w) => {
      const s = w.setting('RESOURCE_ADMIN_VIEW');
      const state = controlState(w, 'RESOURCE_ADMIN_VIEW');
      const hit = w.ofType('ResourceKind').filter((k) => k.props.adminView === false && k.props.unit !== 'install' && w.out(k.id, 'gatedBy').length > 0);
      if (!s || !state || state === 'closed' || !hit.length) return [];
      return [{
        id: 'resource-invisible', rule: 'resource-invisible', title: `관리자가 현황을 볼 수 없는 자원 ${hit.length}종`, severity: 'low', category: 'evidence',
        affected: ids(hit), anchor: s.id,
        detail: '개인 SSH 서버 · 예약 작업 · 대화 공유 링크처럼 본인만 조회할 수 있어 관리자가 전체 현황을 확인할 수 없습니다.',
        ...controlFix(s, state, '관리자용 목록 조회를 둡니다.'),
      }];
    },
  },
  {
    id: 'resource-orphan', title: '주인 없는 자원', category: 'evidence',
    when: '자원 종류.주인 없는 건수 > 0 인 경우',
    run: (w) => w.ofType('ResourceKind').filter((k) => Number(k.props.orphanCount) > 0).map((k) => ({
      id: `resource-orphan:${k.props.key}`, rule: 'resource-orphan', title: `${k.title}: 주인 없는 ${Number(k.props.orphanCount).toLocaleString('ko-KR')}건`, severity: 'low' as const, kind: 'ops' as const, category: 'evidence' as const,
      affected: [k.id], anchor: k.id,
      detail: '에이전트가 삭제된 뒤에도 자원이 남아 있습니다.',
      fix: '비활성 자원 정리를 실행합니다.',
      where: placeOfType('ResourceKind'),
    })),
  },
  {
    id: 'runner-token', title: '러너 내부 토큰', category: 'isolation',
    when: '설정 SANDBOX_INTERNAL_TOKEN 의 값이 설정됨이 아닌 경우',
    run: (w) => {
      const s = w.setting('SANDBOX_INTERNAL_TOKEN');
      if (!s || s.props.value === 'set') return [];
      const empty = s.props.value === 'empty';
      const sbs = w.out(s.id, 'configures').filter((x) => x.type === 'Sandbox');
      return [{
        id: 'runner-token', rule: 'runner-token', title: empty ? '러너 내부 토큰이 빈 값' : '러너 내부 토큰 설정을 확인하지 못함', severity: 'high', kind: 'setting', category: 'isolation',
        affected: ids([...w.out(s.id, 'configures'), ...sbs.flatMap((x) => w.in(x.id, 'runsIn')).filter((a) => a.type === 'Agent')]), anchor: s.id,
        detail: `${empty ? '' : '값이 설정됐는지 알려 주는 API 가 없어 설정 여부를 확인하지 못했습니다. '}빈 값인 경우 러너 API 와 내부 색인 API 가 인증 없이 열려, 같은 파드의 앱 · 셸이 다른 소유자의 작업 트리를 읽고 삭제할 수 있습니다.`,
        fix: '러너 · 워커 · workflow 에 같은 토큰 값을 설정합니다.',
        where: '',
      }];
    },
  },
  {
    id: 'pkg-public', title: '패키지 저장소', category: 'isolation',
    when: '설정 PIP_INDEX_URL 의 값이 사내 미러가 아닌 경우',
    run: (w) => {
      const s = w.setting('PIP_INDEX_URL');
      if (!s || s.props.value === 'mirror') return [];
      const open = s.props.value === 'public';
      const pkg = kindOf(w, 'pkg');
      return [{
        id: 'pkg-public', rule: 'pkg-public', title: open ? '패키지를 공용 저장소에서 설치' : '패키지 저장소 설정을 확인하지 못함', severity: 'low', kind: 'setting', category: 'isolation',
        affected: ids(pkg ? kindAgents(w, [pkg]) : []), anchor: s.id,
        detail: open ? '에이전트가 설치하는 패키지를 공용 저장소에서 그대로 받습니다.' : '패키지 저장소 주소를 확인하지 못했습니다. 주소를 지정하지 않은 경우 에이전트가 설치하는 패키지를 공용 저장소에서 그대로 받습니다.',
        fix: '사내 미러 주소를 설정합니다.',
        where: '',
      }];
    },
  },
  {
    id: 'control-missing', title: '제품에 없거나 적용되지 않는 통제 설정', category: 'budget',
    when: '통제를 정하는 운영 설정이 제품에 없거나 통제를 적용하는 값이 아니고 그 설정이 닿는 대상이 있는 경우(비밀값 전달 · 패키지 허용 목록 · 공유 범위 · 에이전트 용도 구분 · 모델 변경 제한 · 토큰 한도 단위 · 실행 예산 · 결과물 저장 결재)',
    // 제품에 추가한 한 턴 한도의 값(0 은 무제한)은 규칙 turn-budget 이 본다
    // 대상: 없을 때의 심각도를 사실이 적은 통제 설정(severity)
    run: (w) => w.known('Setting', (s) => s.props.failOpen !== true && typeof s.props.severity === 'string' && w.out(s.id, 'configures').length > 0).flatMap((s) => {
      const key = String(s.props.key);
      const state = controlState(w, key);
      if (!state || state === 'closed' || (state === 'open' && s.props.closedWhen === 'nonzero')) return [];
      const targets = w.out(s.id, 'configures');
      const closed = fmtSetting(s.props.closedValue, key);
      const value = fmtSetting(s.props.value, key);
      return [{
        id: `control-missing:${s.id}`, rule: 'control-missing', title: state === 'missing' ? `${s.title} 없음` : `${s.title}: ${value}`, severity: s.props.severity as Severity, category: ((s.props.area as Category) ?? 'isolation'),
        affected: ids([...targets, ...kindAgents(w, targets.filter((x) => x.type === 'ResourceKind'))]), anchor: s.id,
        detail: state === 'missing' ? String(s.props.behavior ?? '') : `설정은 제품에 있지만 값이 「${value}」${josa(value, '이어서', '여서')} 통제가 적용되지 않습니다.`,
        ...controlFix(s, state, `설정을 제품에 추가하고 「${closed}」${euro(closed)} 둡니다.`),
      }];
    }),
  },
  {
    id: 'storage-encryption', title: '저장소 암호화', category: 'isolation',
    when: '설정 XGEN_STORAGE_ENCRYPTION_ENABLED 가 꺼져 있는 경우',
    run: (w) => {
      const s = w.setting('XGEN_STORAGE_ENCRYPTION_ENABLED');
      // 켜고 끄는 값(true · false)인 판과 방식을 고르는 판(Disable · AES-256 · 다른 방식)이 있다: 꺼짐 값일 때만
      if (!s || !isOffValue(s.props.value)) return [];
      return [{
        id: 'storage-encryption', rule: 'storage-encryption', title: '저장소 암호화 꺼짐', severity: 'high', kind: 'setting', category: 'isolation',
        affected: ids([...w.out(s.id, 'configures'), ...w.ofType('Workspace'), ...w.ofType('Snapshot')]), anchor: s.id,
        detail: '작업 공간 파일과 보관본이 평문으로 저장됩니다. 켠 뒤에 쓰는 객체부터 암호화됩니다.',
        fix: '저장소 암호화를 켭니다.',
        where: placeOfType('Setting'),
      }];
    },
  },
  // ── 토큰 한도: 뎁스별 정책의 적용 범위 · 초과한 경우의 동작 · 외부 호출의 할당량 주체 · 실행 예산 ──
  {
    id: 'token-uncovered', title: '토큰 한도 밖 사용자', category: 'budget',
    when: '모든 모델 층에서 어느 활성 정책에도 지배되지 않는 사용자가 있는 경우',
    run: (w) => {
      const people = coverage(w).uncovered.map((id) => w.get(id)).filter((p): p is Obj => !!p);
      if (!people.length) return [];
      const onlySuper = people.every((p) => p.props.isSuperuser === true) && w.ofType('TokenQuotaPolicy').some((p) => p.props.active === true && p.props.targetType === 'non_superusers');
      return [{
        id: onlySuper ? 'token-uncovered:superuser' : 'token-uncovered', rule: 'token-uncovered', title: onlySuper ? `슈퍼유저 ${people.length}명이 토큰 한도 밖` : `토큰 한도 밖 사용자 ${people.length}명`, severity: 'high', kind: w.ofType('TokenQuotaPolicy').some((p) => p.props.origin === 'recommended' && p.props.targetType === 'all_users') ? 'setting' : 'ops', category: 'budget',
        affected: ids([...people, ...people.flatMap((p) => w.out(p.id, 'owns')).filter((a) => a.type === 'Agent')]), anchor: w.ofType('TokenDepth').find((d) => d.props.key === 'all_users')?.id,
        detail: `${onlySuper ? '「모든 비 관리자」 정책은 슈퍼유저에게 적용되지 않습니다. ' : ''}정책이 없는 사용자의 실행은 한도 판정을 통과합니다. 배포 · 앱 호출은 주인 할당량으로 잡히므로 주인이 한도 밖이면 외부 호출도 한도가 없습니다.`,
        fix: '「모든 사용자」 차단 정책을 등록합니다.',
        where: placeOfType('TokenQuotaPolicy'),
      }];
    },
  },
  {
    id: 'token-warn-only', title: '경고만인 토큰 한도', category: 'budget',
    when: '활성 정책.초과한 경우 = 경고만 인 경우',
    run: (w) => w.ofType('TokenQuotaPolicy').filter((p) => p.props.active === true && p.props.onExceed === 'warn' && Number(p.props.tokenLimit) >= 1).map((p) => ({
      id: `token-warn-only:${p.id}`, rule: 'token-warn-only', title: `${p.title}: 초과해도 경고만`, severity: 'mid' as const, kind: 'setting' as const, category: 'budget' as const,
      affected: [p.id, ...new Set(membersOf(w, p.id).filter((m) => m.included).map((m) => m.person))], anchor: p.id,
      detail: '한도를 넘어도 실행을 막지 않고 알림만 남깁니다. 이 정책이 지배하는 사용자에게는 아래 뎁스의 차단 정책이 적용되지 않습니다.',
      fix: '초과한 경우를 차단으로 변경합니다.',
      where: placeOfType('TokenQuotaPolicy'),
    })),
  },
  {
    id: 'token-zero-limit', title: '한도 0 인 활성 정책', category: 'budget',
    when: '활성 정책.한도 < 1 인 경우',
    run: (w) => {
      const all = w.ofType('TokenDepth').find((d) => d.props.key === 'all_users');
      const zero = w.ofType('TokenQuotaPolicy').filter((p) => p.props.active === true && Number(p.props.tokenLimit) < 1);
      if (!zero.length) return [];
      // 한도 0 을 제품이 어떻게 다루는지는 판마다 다르다(사용량 한도 자원의 사실): 판정 불가로 모든 실행을 막거나, 그 정책만 건너뛴다
      const skip = w.find('ResourceKind', (k) => k.props.key === 'quota')?.props.zeroLimit === 'skip';
      return zero.map((p) => ({
        id: `token-zero-limit:${p.id}`, rule: 'token-zero-limit', title: `${p.title}: 한도 0`, severity: 'high' as const, kind: 'setting' as const, category: 'budget' as const,
        affected: ids(all && !skip ? [p, all] : [p]), anchor: p.id,
        detail: skip
          ? '한도가 0 인 정책은 한도 판정에서 건너뜁니다. 막으려던 대상이 오히려 이 정책의 한도 없이 실행됩니다(관리 화면은 0 을 저장할 수 있습니다).'
          : '한도가 0 인 활성 정책이 하나라도 있으면 대상이 아닌 사용자까지 모든 실행이 판정 불가로 중단됩니다.',
        fix: skip ? '막으려면 정책을 비활성으로 두고 사용 권한을 거두고, 한도를 주려면 1 이상으로 변경합니다.' : '한도를 1 이상으로 변경하거나 정책을 비활성으로 둡니다.',
        where: placeOfType('TokenQuotaPolicy'),
      }));
    },
  },
  {
    id: 'token-attribution', title: '호출자별 한도 없는 외부 호출', category: 'budget',
    when: '외부 노출 경로.할당량 주체 = 주인 이고 호출자별 한도 = 아니요 이며 노출하는 대상이 있는 경우',
    run: (w) => w.ofType('Exposure').filter((e) => e.props.quotaOwner === 'owner' && e.props.callerQuota === false).flatMap((e) => {
      const t = w.out(e.id, 'exposes');
      if (!t.length) return [];
      return [{
        id: `token-attribution:${e.id}`, rule: 'token-attribution', title: `${e.title}: 호출이 주인 할당량으로 집계`, severity: 'mid' as const, kind: 'product' as const, category: 'budget' as const,
        affected: ids([e, ...t, ...t.filter((x) => x.type === 'AgentApp').flatMap((x) => w.out(x.id, 'builtBy'))]), anchor: e.id,
        detail: '방문자 · 연동 호출의 토큰이 주인 사용량으로 잡히고 호출자별 한도가 없습니다. 한 호출자가 주인 한도를 소진하면 주인의 다른 실행도 차단됩니다.',
        fix: '키 또는 방문자별 한도와 사용량 기록을 둡니다.',
        where: '제품 보강',
      }];
    }),
  },
  {
    id: 'turn-budget', title: '실행 한 번의 토큰 · 비용 한도', category: 'budget',
    when: '제공사 분류의 실행당 비용 상한 설정(…_MAX_BUDGET_USD)이 0 이고 그 제공사 모델을 쓰는 Geny 가 있는 경우, 또는 0 이 무제한인 한 턴 한도 설정이 제품에 있고 값이 0 인 경우',
    run: (w) => {
      const out: Finding[] = [];
      // 실행당 비용 상한: 설정이 속한 설치 분류가 곧 제공사다(설정 카탈로그의 분류)
      w.known('Setting', (s) => /_MAX_BUDGET_USD$/.test(String(s.props.key)) && s.props.exists !== false && !!s.props.category).filter((s) => settingNum(s) === 0).forEach((s) => {
        const cat = String(s.props.category).toLowerCase();
        const models = w.ofType('LlmModel').filter((m) => String(m.props.provider ?? '').toLowerCase() === cat && modelUsers(w, m).length > 0);
        if (!models.length) return;
        out.push({
          id: `turn-budget:${s.props.key}`, rule: 'turn-budget', title: `${s.title}: ${fmtSetting(s.props.value, String(s.props.key))}`, severity: 'low', kind: 'setting', category: 'budget',
          affected: ids([...models, ...models.flatMap((m) => modelUsers(w, m))]), anchor: s.id,
          detail: '실행 한 번이 쓰는 비용에 상한이 없습니다.',
          fix: `${s.title}${josa(s.title, '을', '를')} 0 보다 크게 설정합니다.`,
          where: String(s.props.menu ?? ''),
        });
      });
      // 한 턴 한도(0 이 무제한): 제품에 없는 동안은 규칙 control-missing 이 보고, 제품에 추가한 뒤에는 값 0 을 여기서 본다
      w.known('Setting', (t) => t.props.closedWhen === 'nonzero').forEach((t) => {
        const key = String(t.props.key);
        if (controlState(w, key) !== 'open') return;
        out.push({
          id: `turn-budget:${key}`, rule: 'turn-budget', title: `${t.title}: ${fmtSetting(t.props.value, key)}`, severity: (t.props.severity as Severity) ?? 'mid', kind: 'setting', category: 'budget',
          affected: ids(w.out(t.id, 'configures')), anchor: t.id,
          detail: `${t.title} 값이 0(무제한)이어서 실행 중인 턴이 이 한도로 중단되지 않습니다.`,
          fix: `${t.title}${josa(t.title, '을', '를')} 1 이상으로 설정합니다.`,
          where: String(t.props.menu ?? ''),
        });
      });
      return out;
    },
  },
  {
    id: 'aichat-quota', title: 'AI Chat 한도 대상', category: 'budget',
    when: '설정 AI_CHAT_QUOTA_SCOPE 가 모든 사용자가 아닌 경우',
    run: (w) => {
      const s = w.setting('AI_CHAT_QUOTA_SCOPE');
      if (!s || s.props.value === 'all') return [];
      return [{
        id: 'aichat-quota', rule: 'aichat-quota', title: 'AI Chat 토큰이 한도 · 집계 밖', severity: 'mid', kind: 'setting', category: 'budget',
        affected: ids(w.ofType('TokenDepth').filter((d) => d.props.key === 'all_users')), anchor: s.id,
        detail: `${s.props.value === 'off' ? '사용자가' : '게스트가 아닌 사용자가'} AI Chat 으로 쓴 토큰은 한도 판정과 사용량 집계에 들어가지 않습니다.`,
        fix: '적용 대상을 모든 사용자로 변경합니다.',
        where: placeOfType('Setting'),
      }];
    },
  },
  // ── 모델: 외부 모델의 허용 범위 · 모델별 한도 · 카탈로그 · 주소 직접 지정 · LLM 키 ──
  {
    id: 'model-external', title: '외부 모델 사용 범위', category: 'isolation',
    when: 'LLM 모델.내부 · 외부 = 외부 이고 허용 역할 = 모든 역할 이며 그 모델을 쓰는 Geny 가 있는 경우',
    run: (w) => w.ofType('LlmModel').filter((m) => m.props.network === 'external' && m.props.roleScope === 'all').flatMap((m) => {
      const users = modelUsers(w, m);
      if (!users.length) return [];
      return [{
        id: `model-external:${m.id}`, rule: 'model-external', title: `${m.title}: 외부 모델을 모든 역할이 사용`, severity: users.some((a) => a.props.stage === 'deployed') ? 'high' as const : 'mid' as const, kind: 'setting' as const, category: 'isolation' as const,
        affected: ids([m, ...users]), anchor: m.id,
        detail: '대화 내용 · 도구 결과 · 기억이 외부 제공사로 전송됩니다. 허용 역할을 지정하지 않아 모든 사용자가 이 모델을 선택할 수 있습니다.',
        fix: '허용 역할을 지정합니다.',
        where: placeOfType('Setting'),
      }];
    }),
  },
  {
    id: 'model-no-quota', title: '모델별 한도 없음', category: 'budget',
    when: '외부 모델을 쓰는 Geny 가 있고 그 모델에만 적용되는 활성 차단 정책이 없는 경우',
    run: (w) => {
      // 토큰 한도 정책을 싣지 않은 데이터에서는 내지 않는다
      if (!w.ofType('TokenDepth').length) return [];
      return w.ofType('LlmModel').filter((m) => m.props.network === 'external' && !modelCapped(w, m)).flatMap((m) => {
        const users = modelUsers(w, m);
        if (!users.length) return [];
        return [{
          id: `model-no-quota:${m.id}`, rule: 'model-no-quota', title: `${m.title}: 모델별 토큰 한도 없음`, severity: 'mid' as const, kind: 'setting' as const, category: 'budget' as const,
          affected: ids([m, ...users]), anchor: m.id,
          detail: '이 모델의 사용량에는 모델별 한도가 없어 전체 한도 안에서 제한 없이 쓰입니다.',
          fix: '모델별 제어 정책을 등록합니다.',
          where: placeOfType('TokenQuotaPolicy'),
        }];
      });
    },
  },
  {
    id: 'model-unlisted', title: '카탈로그 밖 모델', category: 'evidence',
    when: 'LLM 모델.카탈로그 = 꺼짐 · 지원 종료 · 미등록 이고 그 모델을 쓰는 Geny 가 있는 경우',
    run: (w) => w.ofType('LlmModel').filter((m) => ['disabled', 'deprecated', 'unlisted'].includes(String(m.props.catalog))).flatMap((m) => {
      const users = modelUsers(w, m);
      if (!users.length) return [];
      return [{
        id: `model-unlisted:${m.id}`, rule: 'model-unlisted', title: `${m.title}: 카탈로그에서 ${fmtValue('LlmModel', 'catalog', m.props.catalog)}`, severity: 'mid' as const, kind: 'ops' as const, category: 'evidence' as const,
        affected: ids([m, ...users]), anchor: m.id,
        detail: '에이전트가 카탈로그에서 쓸 수 없는 모델을 가리킵니다.',
        fix: '모델을 다시 지정합니다.',
        where: placeOfType('Setting'),
      }];
    }),
  },
  {
    id: 'model-endpoint-override', title: '모델 주소 직접 지정', category: 'isolation',
    when: '에이전트.모델 주소 = 직접 지정 인 경우',
    run: (w) => {
      const hit = agents(w).filter((a) => a.props.modelEndpoint === 'override');
      if (!hit.length) return [];
      return [{
        id: 'model-endpoint-override', rule: 'model-endpoint-override', title: `모델 주소를 직접 지정한 Geny ${hit.length}개`, severity: 'high', kind: 'ops', category: 'isolation',
        affected: ids([...hit, ...hit.flatMap((a) => w.out(a.id, 'uses')).filter((x) => x.type === 'LlmModel')]), anchor: kindOf(w, 'model')?.id,
        detail: '노드에 주소를 직접 넣으면 카탈로그가 정한 서빙 주소와 허용 범위를 거치지 않습니다.',
        fix: '카탈로그에 등록된 모델로 변경합니다.',
        where: placeOfType('Agent'),
      }];
    },
  },
  {
    id: 'llm-key-shared', title: '공용 LLM 키', category: 'budget',
    when: '설정 LLM_CREDENTIAL_BINDING_ENABLED 가 꺼져 있는 경우',
    run: (w) => {
      const s = w.setting('LLM_CREDENTIAL_BINDING_ENABLED');
      if (!s || String(s.props.value) === 'true') return [];
      const key = kindOf(w, 'llmkey');
      return [{
        id: 'llm-key-shared', rule: 'llm-key-shared', title: '모든 에이전트가 공용 LLM 키 사용', severity: 'low', kind: 'setting', category: 'budget',
        affected: key ? [key.id] : [], anchor: s.id,
        detail: '키가 에이전트별로 나뉘지 않아 청구 · 회수 · 한도를 키 단위로 구분할 수 없습니다.',
        fix: '이름 붙인 LLM 키를 켜고 에이전트에 키를 지정합니다.',
        where: placeOfType('Setting'),
      }];
    },
  },
  // ── 인증 토큰 · 키: 사용량 토큰과 다른 갈래(보관 · 수명 · 교체 · 발급 기록 · 관리자 세션) ──
  {
    id: 'auth-key', title: '인증 토큰 · 키', category: 'isolation',
    when: '인증 토큰 · 키가 관리 API 응답에 원문으로 실리거나, 빈 값인 경우 인증 없이 열리거나, 원문으로 보관하면서 만료가 없거나, 교체 절차 또는 발급 · 교체 기록이 없는 경우',
    run: (w) => {
      const keys = w.known('AuthKey');
      const withTargets = (xs: Obj[]) => ids([...xs, ...xs.flatMap((k) => w.out(k.id, 'authenticates'))]);
      const names = (xs: Obj[]) => xs.map((k) => k.title).join(' · ');
      const out: Finding[] = keys.filter((k) => k.props.adminReadable === true).map((k) => ({
        id: `key-admin-readable:${k.id}`, rule: 'auth-key', title: `${k.title}: 관리 API 응답에 원문 노출`, severity: 'high', kind: 'product', category: 'isolation',
        affected: withTargets([k]), anchor: k.id,
        detail: '조회 권한만으로 키 원문을 읽을 수 있습니다.',
        fix: '관리 API 응답에서 값을 제외하고 설정 여부만 돌려줍니다.',
        where: '제품 보강',
      }));
      keys.filter((k) => k.props.emptyOpen === true).forEach((k) => out.push({
        id: `key-empty-open:${k.id}`, rule: 'auth-key', title: `${k.title}: 빈 값인 경우 인증 없이 열림`, severity: 'mid', kind: 'product', category: 'isolation',
        affected: withTargets([k]), anchor: k.id,
        detail: '값을 설정하지 않아도 서비스가 기동하고, 그 경우 이 키로 보호하는 API 가 인증 없이 열립니다.',
        fix: '값이 비어 있으면 기동을 거부합니다.',
        where: '제품 보강',
      }));
      // 노출 경로를 인증하는 키의 원문 보관은 외부 노출 경로 규칙이 본다
      const plain = keys.filter((k) => (k.props.storage === 'plain' || k.props.storage === 'env') && k.props.lifetime === 'none' && !w.out(k.id, 'authenticates').some((x) => x.type === 'Exposure'));
      if (plain.length) out.push({
        id: 'key-plain-noexpiry', rule: 'auth-key', title: `원문으로 보관하고 만료가 없는 키 ${plain.length}종`, severity: 'mid', kind: 'product', category: 'isolation',
        affected: withTargets(plain), anchor: plain[0].id,
        detail: `유출된 경우 교체 전까지 계속 유효합니다. 대상: ${names(plain)}.`,
        fix: '해시로 보관하고 만료를 둡니다.',
        where: '제품 보강',
      });
      const fixed = keys.filter((k) => k.props.rotation === 'none');
      if (fixed.length) out.push({
        id: 'key-no-rotation', rule: 'auth-key', title: `교체 절차가 없는 키 ${fixed.length}종`, severity: 'low', kind: 'product', category: 'isolation',
        affected: withTargets(fixed), anchor: fixed[0].id,
        detail: `유출이 의심되는 경우에도 키를 교체하는 절차가 없습니다. 대상: ${names(fixed)}.`,
        fix: '교체 절차를 둡니다.',
        where: '제품 보강',
      });
      const unlogged = keys.filter((k) => (k.props.issueLog === 'log' || k.props.issueLog === 'none') && k.props.unit !== 'call');
      if (unlogged.length) out.push({
        id: 'key-unlogged', rule: 'auth-key', title: `발급 · 교체 기록이 없는 키 ${unlogged.length}종`, severity: 'low', kind: 'product', category: 'evidence',
        affected: withTargets(unlogged), anchor: unlogged[0].id,
        detail: `키를 누가 언제 발급하고 교체했는지 조회할 수 없습니다. 대상: ${names(unlogged)}.`,
        fix: '발급 · 교체를 감사 표에 남깁니다.',
        where: '제품 보강',
      });
      return out;
    },
  },
  {
    id: 'admin-session', title: '관리자 세션', category: 'isolation',
    when: '설정 INACTIVITY_TIMEOUT_MIN = 0 이거나 SUPERUSER_IMPERSONATION_ENABLED = true 인 경우',
    run: (w) => {
      // 대상은 그 설정이 닿는 세션 키
      const out: Finding[] = [];
      const idle = w.setting('INACTIVITY_TIMEOUT_MIN');
      if (idle && settingNum(idle) === 0) out.push({
        id: 'admin-session:inactivity', rule: 'admin-session', title: '비활동 세션 만료 꺼짐', severity: 'mid', kind: 'setting', category: 'isolation',
        affected: ids(w.out(idle.id, 'configures')), anchor: idle.id,
        detail: '자리를 비운 세션이 만료되지 않습니다.',
        // 권고 값은 설치가 알려 준 기본값(0 보다 클 때)
        fix: Number(idle.props.defaultValue) > 0 ? `${idle.title}${josa(idle.title, '을', '를')} 제품 기본값 ${fmtSetting(idle.props.defaultValue, 'INACTIVITY_TIMEOUT_MIN')}${euro(fmtSetting(idle.props.defaultValue, 'INACTIVITY_TIMEOUT_MIN'))} 설정합니다.` : `${idle.title}${josa(idle.title, '을', '를')} 0 보다 크게 설정합니다.`,
        where: placeOfType('Setting'),
      });
      const imp = w.setting('SUPERUSER_IMPERSONATION_ENABLED');
      if (imp && String(imp.props.value) === 'true') out.push({
        id: 'admin-session:impersonation', rule: 'admin-session', title: '슈퍼유저 대리 로그인 허용', severity: 'mid', kind: 'setting', category: 'isolation',
        affected: ids(w.out(imp.id, 'configures')), anchor: imp.id,
        detail: '슈퍼유저가 다른 사용자로 로그인할 수 있습니다.',
        fix: '대리 로그인을 끕니다.',
        where: placeOfType('Setting'),
      });
      const rot = w.setting('REFRESH_ROTATION_MODE');
      if (rot && rot.props.exists !== false && String(rot.props.value) === 'off') out.push({
        id: 'admin-session:rotation', rule: 'admin-session', title: 'refresh 토큰 회전 꺼짐', severity: 'low', kind: 'setting', category: 'isolation',
        affected: ids(w.out(rot.id, 'configures')), anchor: rot.id,
        detail: 'refresh 토큰을 갱신해도 새 토큰으로 바꾸지 않아 탈취된 토큰이 다시 쓰여도 탐지하지 못합니다.',
        fix: 'refresh 토큰 회전을 브라우저 로그인 이상으로 켭니다.',
        where: placeOfType('Setting'),
      });
      return out;
    },
  },
  // ── 공유 권한 · 용도 구분 · 에이전트 컴퓨터 ──
  {
    id: 'share-write', title: '읽기 · 쓰기 공유', category: 'approval',
    when: '설정 SHARE_PERMISSION_MODE = READ_WRITE_ALLOWED 이고 공유된 Geny 가 있는 경우',
    run: (w) => {
      const s = w.setting('SHARE_PERMISSION_MODE');
      if (!s || s.props.exists === false || s.props.value !== 'READ_WRITE_ALLOWED') return [];
      const shared = agents(w).filter((a) => a.props.shared === true);
      if (!shared.length) return [];
      const rw = shared.filter((a) => a.props.sharePermission === 'read_write');
      return [{
        id: 'share-write', rule: 'share-write', title: rw.length ? `읽기 · 쓰기로 공유된 Geny ${rw.length}개` : '공유에 읽기 · 쓰기 권한을 줄 수 있음', severity: rw.length ? 'high' : 'mid', kind: 'setting', category: 'approval',
        affected: ids([...(rw.length ? rw : shared), ...w.out(s.id, 'configures')]), anchor: s.id,
        detail: '읽기 · 쓰기 공유를 받은 사용자는 워크플로 내용을 수정할 수 있고 그 Geny 의 기억 노트 · 작업 파일 · 도구가 함께 바뀝니다. 배포된 에이전트를 수정하면 배포가 해제될 수 있습니다.',
        fix: '공유 권한 범위를 읽기만으로 둡니다.',
        where: placeOfType('Setting'),
      }];
    },
  },
  {
    id: 'agent-scope', title: '에이전트 용도 구분', category: 'approval',
    when: '설정 AGENT_USAGE_SCOPE 가 적용 중이고, 배포 · 공유된 Geny 의 용도 구분이 미지정이거나 개인형 Geny 가 배포 · 공유되어 있는 경우',
    run: (w) => {
      if (controlState(w, 'AGENT_USAGE_SCOPE') !== 'closed') return [];
      const s = w.setting('AGENT_USAGE_SCOPE');
      const open = agents(w).filter((a) => (!a.props.variant || a.props.variant === 'original') && (a.props.stage === 'deployed' || a.props.shared === true));
      const unset = open.filter((a) => !a.props.usageScope || a.props.usageScope === 'none');
      const personal = open.filter((a) => a.props.usageScope === 'personal');
      const out: Finding[] = [];
      if (unset.length) out.push({
        id: 'agent-scope:unset', rule: 'agent-scope', title: `용도 구분이 미지정인 배포 · 공유 Geny ${unset.length}개`, severity: 'mid', kind: 'ops', category: 'approval',
        affected: ids(unset), anchor: s?.id,
        detail: '부서용 · 개인형 구분이 없어 구분별 결재선과 공유 범위를 적용할 수 없습니다.',
        fix: '에이전트마다 용도 구분을 지정합니다.',
        where: placeOfType('Agent'),
      });
      if (personal.length) out.push({
        id: 'agent-scope:personal', rule: 'agent-scope', title: `배포 · 공유된 개인형 Geny ${personal.length}개`, severity: 'high', kind: 'ops', category: 'approval',
        affected: ids(personal), anchor: s?.id,
        detail: '개인형 에이전트는 소유자만 사용하는 용도인데 배포되거나 공유되어 다른 사용자가 실행할 수 있습니다.',
        fix: '부서용으로 변경해 결재를 거치거나 공유 · 배포를 해제합니다.',
        where: placeOfType('Agent'),
      });
      return out;
    },
  },
  {
    id: 'vm-backend', title: '에이전트 컴퓨터(VM) 설정', category: 'isolation',
    when: '설정 XGEN_SANDBOX_BACKEND 가 에이전트 컴퓨터(VM)를 쓰는 값(vm · 에이전트마다 고름 등, 비어 있거나 기존 샌드박스가 아닌 값)이고, VM 서버에 연결하지 못한 경우 기존 샌드박스로 넘기거나 나가는 통신이 모든 공인 주소로 열려 있는 경우',
    run: (w) => {
      const backend = w.setting('XGEN_SANDBOX_BACKEND');
      // 비어 있거나 기존 샌드박스면 VM 을 쓰지 않는다. 그 밖의 값(vm · 에이전트마다 고름 · 설치가 새로 둔 값)은 VM 을 쓰는 에이전트가 있을 수 있다
      if (!backend || ['', 'sandbox'].includes(String(backend.props.value ?? ''))) return [];
      const kind = kindOf(w, 'vm');
      const fallback = w.setting('XGEN_VM_FALLBACK');
      const egress = w.setting('XGEN_VM_EGRESS_MODE');
      const net = w.setting('XGEN_VM_NETWORK');
      const mode = String(egress?.props.value ?? '');
      const out: Finding[] = [];
      // 나가는 통신 정책이 차단 · 부분 허용이면 기존 샌드박스로 넘기지 않는다
      if (fallback && fallback.props.value !== 'off' && mode !== 'block' && mode !== 'allowlist') out.push({
        id: 'vm-backend:fallback', rule: 'vm-backend', title: 'VM 서버에 연결하지 못한 경우 기존 샌드박스로 넘김', severity: 'mid', kind: 'setting', category: 'isolation',
        affected: ids([fallback, ...(kind ? [kind] : []), ...w.ofType('Sandbox')]), anchor: fallback.id,
        detail: '넘어간 턴은 바깥 연결 차단 설정이 없는 파드 샌드박스에서 작업 공간 원본만으로 실행됩니다.',
        fix: '넘기지 않음으로 두거나 나가는 통신 정책을 차단 · 부분 허용으로 둡니다.',
        where: placeOfType('Setting'),
      });
      const open = mode === 'open' || (mode === '' && net?.props.value === 'nat');
      const anchor = mode === 'open' ? egress : net;
      if (open && anchor) out.push({
        id: 'vm-backend:egress', rule: 'vm-backend', title: '에이전트 컴퓨터가 모든 공인 주소로 통신', severity: 'high', kind: 'setting', category: 'isolation',
        affected: ids([anchor, ...(kind ? [kind] : [])]), anchor: anchor.id,
        detail: '에이전트 컴퓨터의 나가는 통신이 모든 공인 주소로 열려 있습니다.',
        fix: '나가는 통신 정책을 부분 허용으로 두고 허용 템플릿을 지정합니다.',
        where: placeOfType('Setting'),
      });
      return out;
    },
  },
];
RULES.push(...INFRA_RULES);

const ORDER: Record<FindingKind, number> = { setting: 0, product: 1, ops: 2 };
const SEV: Record<Severity, number> = { high: 0, mid: 1, low: 2 };

/** 판정하지 못한 규칙: 그 규칙이 본 항목 중 원본을 읽지 못한(미연결) 것이 있다. 공백을 열지도 닫지도 않는다 */
export interface Unjudged {
  rule: string;
  title: string;
  /** 규칙이 본 미연결 항목 */
  unread: string[];
  /** 규칙이 찾았는데 이 설치에 없는 설정 · 결재 행위 키(「setting:KEY」 · 「action:KEY」) */
  missing?: string[];
}

export function judge(w: World): { findings: Finding[]; unjudged: Unjudged[] } {
  const findings: Finding[] = [];
  const unjudged: Unjudged[] = [];
  RULES.forEach((r) => {
    const { result, unread, skipped, missing } = w.track(() => r.run(w));
    // 미연결 항목을 봤거나, 찾는 설정 · 행위가 이 설치에 없거나 항목마다 훑다 값을 몰라 건너뛴 항목이 있어 아무 공백도 내지 못했으면
    // 판정하지 못한 것이다(없다고 통과로 보지 않는다)
    if (unread.length) unjudged.push({ rule: r.id, title: r.title, unread, ...(missing.length ? { missing } : {}) });
    else if (!result.length && (missing.length || skipped.length)) unjudged.push({ rule: r.id, title: r.title, unread: skipped, ...(missing.length ? { missing } : {}) });
    else {
      // 일부만 읽은 원본의 종류를 훑고 낸 공백은 읽은 것만으로 낸 것이다(그 종류를 적는다)
      const part = missing.filter((m) => m.startsWith('partial:')).map((m) => m.slice('partial:'.length));
      findings.push(...(part.length ? result.map((f) => ({ ...f, partial: part })) : result));
    }
  });
  // 조치 위치를 적지 않은 공백은 기준 항목이 있는 화면(그 항목의 메뉴, 없으면 그 종류의 관리 화면)
  findings.forEach((f) => { if (!f.where && f.anchor) { const a = w.get(f.anchor); f.where = String(a?.props.menu ?? '') || placeOfType(a?.type ?? ''); } });
  findings.sort((a, b) => SEV[a.severity] - SEV[b.severity] || ORDER[a.kind] - ORDER[b.kind]);
  return { findings, unjudged };
}

/** 보완 항목의 근거 판: 기준 · 대상 항목 가운데 근거 줄 확인 결과(staleRefs)가 있는 제품 코드 사실이 있으면 그 말.
 *  결과가 모두 unknown(설치의 판을 확인하지 못함)이면 「근거: <가지> 코드 기준, 이 서버 판 미확인」, 바뀌거나 없어진 줄이 있으면 「근거 재확인 필요」 */
export function basisNoteOf(w: World, f: Finding): string | null {
  return basisNote([...new Set([f.anchor, ...f.affected])].flatMap((id) => { const o = id ? w.get(id) : undefined; return o && list(o.props.staleRefs).length ? [o] : []; }));
}
/** 항목 하나의 근거 판(그 항목이 제품 코드 사실일 때) */
export const itemBasisNote = (o: Obj): string | null => basisNote(list(o.props.staleRefs).length ? [o] : []);
function basisNote(facts: Obj[]): string | null {
  if (!facts.length) return null;
  const refs = facts.flatMap((o) => list(o.props.staleRefs));
  if (!refs.every((r) => String(r).endsWith('(unknown)'))) return '근거 재확인 필요';
  // 사실을 읽은 가지: 근거 판(basis)의 앞 마디(「develop · 저장소@커밋 …」, 다시 읽은 사실은 「<가지> 에서 다시 읽음」)
  const branch = String(facts[0].props.basis ?? '').split(' · ')[0].replace(/ 에서 다시 읽음$/, '').trim();
  return `근거: ${branch ? `${branch} ` : ''}코드 기준, 이 서버 판 미확인`;
}
/** 보완 항목이 일부만 읽은 원본(항목 종류 · 연결 종류)으로 낸 것이면 그 말 */
export const partialNoteOf = (f: Finding): string | null => (f.partial?.length ? `일부만 읽음(${f.partial.map(partialLabel).join(', ')})` : null);

export function evaluate(w: World): Finding[] {
  return judge(w).findings;
}
