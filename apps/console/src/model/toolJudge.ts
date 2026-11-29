// 도구 권한 판정 시험: dev 에 올라간 「역할별 에이전트 도구 권한」의 판정 순서를 온톨로지 위에서 그대로 돌린다.
// 순서(xgen-workflow service/tool_permission/decide.py, 컨플루언스 「25. dev」 4절)
//   0 판정 스위치가 꺼져 있으면 판정도 기록도 하지 않는다
//   1 확인된 사람이 없으면 막힘(기록만이어도)
//   2 잠긴 묶음(PostgreSQL 직접 접속)이면 막힘(예외로도 열지 않음)
//   3 이 사람 · 이 워크플로의 지금 판으로 준 예외가 있으면 통과
//   4 이 사람의 역할 중 이 묶음을 허용한 역할이 있으면 통과(역할 여럿이면 합침)
//   5 허용 밖이면: 설정한 역할 중 하나라도 막기면 막힘, 모두 기록만이면 위반(통과), 설정한 역할이 없으면 기본 적용 방식
//   6 배포 실행: 배포 단위 허용 묶음 밖이면 막힘(공개 배포의 허용 목록과 같은 방식)
// 슈퍼유저도 같은 순서를 거친다.

import type { Obj, World } from './world';

export type JudgeResult = 'off' | 'pass' | 'violation' | 'blocked';

export interface Judgement {
  bundle: string;
  result: JudgeResult;
  step: number;
  reason: string;
}

export const RESULT_LABEL: Record<JudgeResult, string> = { off: '판정 안 함', pass: '통과', violation: '위반(통과)', blocked: '막힘' };

/** 에이전트 없이 사용자 × 묶음을 판정한다: 0 스위치, 2 잠긴 묶음, 4 역할 허용, 5 적용 방식. 워크플로 예외는 보지 않는다. */
export function judgeUser(w: World, personId: string, bundleId: string): Judgement {
  const sw = w.setting('TOOL_PERMISSION');
  const b = w.get(bundleId);
  const name = b?.title ?? bundleId;
  if (!sw || sw.props.exists === false) return { bundle: name, result: 'off', step: 0, reason: '도구 권한 기능이 없습니다' };
  if (sw.props.value === 'off') return { bundle: name, result: 'off', step: 0, reason: '판정 스위치가 꺼져 있어 판정도 기록도 하지 않습니다' };
  if (b?.props.locked) return { bundle: name, result: 'blocked', step: 2, reason: '잠긴 묶음이라 역할 설정이나 예외로 열 수 없음' };
  const roles = w.out(personId, 'hasRole');
  const allowing = roles.filter((r) => w.out(r.id, 'allows').some((t) => t.id === bundleId));
  if (allowing.length) return { bundle: name, result: 'pass', step: 4, reason: `역할 허용(${allowing.map((r) => r.title).join(', ')})` };
  const configured = roles.filter((r) => r.props.toolMode === 'observe' || r.props.toolMode === 'enforce');
  if (configured.some((r) => r.props.toolMode === 'enforce')) return { bundle: name, result: 'blocked', step: 5, reason: '역할 허용 밖, 막기인 역할 있음' };
  if (configured.length) return { bundle: name, result: 'violation', step: 5, reason: '역할 허용 밖, 설정한 역할이 모두 기록만' };
  const def = w.setting('TOOL_PERMISSION_DEFAULT_MODE')?.props.value;
  return def === 'enforce'
    ? { bundle: name, result: 'blocked', step: 5, reason: '설정한 역할이 없어 기본 적용 방식(막기)' }
    : { bundle: name, result: 'violation', step: 5, reason: '설정한 역할이 없어 기본 적용 방식(기록만)' };
}

/** 이 사용자가 받은 워크플로 예외(사용 중인 것 먼저). */
export function exceptionsOf(w: World, personId: string): Obj[] {
  return w.in(personId, 'exceptionFor')
    .filter((x) => x.type === 'ToolException')
    .sort((a, b) => Number(b.props.status === 'active') - Number(a.props.status === 'active'));
}

export function judge(w: World, personId: string | null, agentId: string, bundleId: string): Judgement {
  // 0 · 2 · 4 · 5 단계는 judgeUser 가 정하고, 여기서는 그 사이의 1(신원) · 3(예외)만 끼운다
  const base = judgeUser(w, personId ?? '', bundleId);
  if (base.step === 0) return base;
  if (!personId || !w.get(personId)) return { bundle: base.bundle, result: 'blocked', step: 1, reason: '확인된 사용자가 없는 호출' };
  if (base.step === 2) return base;
  // 같은 사용자 · 에이전트 · 묶음의 예외가 여럿이면 사용 중인 것을 고른다(제품 store.active_exception 과 같은 방식).
  const ex = exceptionsOf(w, personId).find((x) =>
    w.out(x.id, 'exceptionOn').some((a) => a.id === agentId) &&
    w.out(x.id, 'opens').some((t) => t.id === bundleId));
  if (ex?.props.status === 'active') return { bundle: base.bundle, result: 'pass', step: 3, reason: `워크플로 예외 허용(${ex.props.version}, ~${ex.props.until})` };
  if (!ex || base.step === 4) return base;
  return { ...base, reason: `${base.reason} · 예외는 ${ex.props.status === 'version_changed' ? '버전이 바뀌어' : '끝나'} 쓰지 않음` };
}

/** 이 사용자가 이 모델을 쓸 수 있는가: 카탈로그 상태 → 허용 역할(모든 역할 · 지정 역할 · 슈퍼유저만) → 역할별 허용.
 *  슈퍼유저는 카탈로그에서 켜진 모델을 모두 쓴다(wf service/llm/catalog_reader.py:11-17,387). */
export function modelAccess(w: World, personId: string, modelId: string): { allowed: boolean; reason: string } {
  const m = w.get(modelId);
  const catalog = m?.props.catalog;
  if (catalog === 'disabled') return { allowed: false, reason: '카탈로그에서 꺼진 모델' };
  if (catalog === 'deprecated') return { allowed: false, reason: '카탈로그에서 지원 종료된 모델' };
  if (catalog === 'unlisted') return { allowed: false, reason: '카탈로그에 없는 모델' };
  if (!m || catalog !== 'enabled') return { allowed: false, reason: '카탈로그 확인 안 됨' };
  const scope = m.props.roleScope ?? 'all';
  if (scope === 'all') return { allowed: true, reason: '모든 역할 허용' };
  const allowed = new Set(w.in(modelId, 'allowsModel').map((r) => r.id));
  const roles = w.out(personId, 'hasRole').filter((r) => allowed.has(r.id));
  if (roles.length) return { allowed: true, reason: `역할 허용(${roles.map((r) => r.title).join(', ')})` };
  const superuser = w.get(personId)?.props.isSuperuser === true;
  if (scope === 'superuser') return { allowed: superuser, reason: '슈퍼유저만 허용' };
  return superuser ? { allowed: true, reason: '슈퍼유저 허용' } : { allowed: false, reason: '지정 역할 밖' };
}

/** DB 연결 브로커 판정(credential_broker.py:61-92): 주인 또는 공유 대상 역할, 읽기 전용만 연다. 주인을 모르면 판정하지 않는다(null).
 *  제품은 DB 연결을 역할(share_roles)로만 공유하므로 부서 공유는 보지 않는다. */
export function dbAccess(w: World, personId: string | null, dbId: string): Judgement | null {
  const db = w.get(dbId);
  const name = db?.title ?? dbId;
  const owners = w.in(dbId, 'owns').filter((p) => p.type === 'Person').map((p) => p.id);
  if (!owners.length) return null;
  if (!personId || !w.get(personId)) return { bundle: name, result: 'blocked', step: 1, reason: '확인된 사용자가 없는 호출' };
  const isOwner = owners.includes(personId);
  const roles = new Set(w.out(personId, 'hasRole').map((r) => r.id));
  const shared = w.out(dbId, 'sharedWith').some((t) => t.type === 'Role' && roles.has(t.id));
  if (!isOwner && !shared) return { bundle: name, result: 'blocked', step: 2, reason: 'DB 연결의 주인도 공유 대상도 아님' };
  if (db?.props.access !== 'read_only') return { bundle: name, result: 'blocked', step: 3, reason: '읽기 전용 연결이 아님(연결 브로커는 읽기 전용만 엶)' };
  return { bundle: name, result: 'pass', step: 4, reason: isOwner ? 'DB 연결 주인 · 읽기 전용' : 'DB 연결 공유 대상 · 읽기 전용' };
}

/** 배포 실행 판정: 배포 단위 허용 묶음(deployAllows)이 있으면 그 밖은 막고, 안이면 주인 신원으로 judge. */
export function judgeDeploy(w: World, agentId: string, bundleId: string): Judgement {
  const allows = w.out(agentId, 'deployAllows');
  if (allows.length && !allows.some((b) => b.id === bundleId)) {
    return { bundle: w.get(bundleId)?.title ?? bundleId, result: 'blocked', step: 6, reason: '배포 단위로 승인된 도구 범위 밖' };
  }
  const owner = w.in(agentId, 'owns').find((p) => p.type === 'Person')?.id ?? null;
  return judge(w, owner, agentId, bundleId);
}

/** 이 에이전트를 실행할 수 있는 사람(소유자 · 공유 대상 역할 · 공유 부서 · 예외를 받은 사람). */
export function runners(w: World, agentId: string): string[] {
  const owner = w.in(agentId, 'owns').map((p) => p.id);
  const viaRole = w.out(agentId, 'sharedWith').flatMap((t) => (t.type === 'Role' ? w.in(t.id, 'hasRole') : t.type === 'Department' ? w.in(t.id, 'memberOf') : [])).map((p) => p.id);
  const viaEx = w.in(agentId, 'exceptionOn').flatMap((x) => w.out(x.id, 'exceptionFor')).map((p) => p.id);
  return [...new Set([...owner, ...viaEx, ...viaRole])];
}
