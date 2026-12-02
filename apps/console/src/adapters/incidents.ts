// 장애 · 로그를 온톨로지 항목으로 옮긴다: 플랫폼 서비스(응답 · 버전), 오류 묶음(백엔드 로그 오류 · 경고를 수준 · 예외 · 함수로 묶음),
// 장애 알림(시스템 알람 이력). 원본은 제품의 시스템 상태 화면들이 부르는 API 다(동기화가 가리고 줄인 것).
// 대화창에서 「최근 장애」, 「이 에이전트 왜 실패해」를 서버 로그를 보지 않고 같은 그래프 안에서 묻게 한다.

import type { Obj } from '../model/world';
import { brand } from './infra';

type J = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Ctx {
  objects: Obj[];
  has: (id: string) => boolean;
  o: (id: string, type: string, title: string, props?: Obj['props']) => string;
  l: (type: string, from: string, to: string) => void;
  /** 이름 · 문구 가리기(사람 이름 · 바꾸기 목록) */
  scrub: (s: string) => string;
  short: (s: string) => string;
  /** 수집 계정과 그 계정의 로그인이 울리는 알림 규칙 */
  collector?: { user_id?: string | number | null; loginAlertRules?: string[] };
  /** 오류 함수 → 그 함수를 정의 · 기록하는 제품 저장소(tools/scan-errors.py, 설치가 돌리는 가지에서 찾은 것) */
  errorSources?: Record<string, string>;
}

const day = (iso: unknown) => (typeof iso === 'string' ? iso.slice(0, 10) : undefined);

export function addIncidents(d: Record<string, J>, c: Ctx): void {
  // 플랫폼 서비스: 같은 이름의 워크로드가 있으면 잇는다
  const status: Record<string, J> = d.serverStatus ?? {};
  const workloads = c.objects.filter((x) => x.type === 'Workload');
  Object.entries(status).forEach(([name, s]) => {
    const id = c.o(`svc-${c.short(name)}`, 'PlatformService', brand(name), { healthy: s?.health === true, ...(s?.version ? { version: String(s.version) } : {}) });
    workloads.filter((w) => w.title === brand(name)).forEach((w) => c.l('runsAs', id, w.id));
  });

  // 오류 묶음: 수준 · 예외 · 함수가 같은 로그(최근분)를 하나로
  const groups = new Map<string, J[]>();
  for (const [level, key] of [['error', 'errorLogs'], ['warning', 'warnLogs']] as const) {
    for (const x of (d[key]?.logs ?? []) as J[]) {
      const sig = `${level}|${x.exc ?? ''}|${x.fn ?? x.endpoint ?? ''}`;
      groups.set(sig, [...(groups.get(sig) ?? []), { ...x, level }]);
    }
  }
  groups.forEach((xs, sig) => {
    const [level, exc, fn] = sig.split('|');
    const at = xs.map((x) => String(x.at ?? '')).filter(Boolean).sort();
    const endpoint = [...new Set(xs.map((x) => x.endpoint).filter(Boolean))][0];
    const id = c.o(`err-${c.short(sig)}`, 'ErrorGroup', `${exc || (level === 'error' ? '오류' : '경고')} · ${fn || endpoint || '알 수 없음'}`, {
      level, count: xs.length, ...(at.length ? { firstAt: day(at[0]), lastAt: day(at[at.length - 1]) } : {}),
      ...(exc ? { exception: exc } : {}), ...(fn ? { func: fn } : {}), ...(endpoint ? { endpoint: String(endpoint) } : {}),
      ...(xs[xs.length - 1]?.msg ? { sample: c.scrub(String(xs.find((x) => x.msg)?.msg ?? '')) } : {}),
    });
    [...new Set(xs.map((x) => x.wid).filter(Boolean))].forEach((wid) => c.l('errorIn', id, `wf-${wid}`));
    // 오류를 낸 워크로드: 그 함수의 제품 저장소 이미지를 돌리는 워크로드(저장소를 하나로 좁히지 못한 함수는 잇지 않는다)
    const repo = fn ? c.errorSources?.[fn] : undefined;
    if (repo) c.objects.filter((x) => x.type === 'Workload' && x.props.imageRepo === repo).forEach((w) => c.l('raisedBy', id, w.id));
  });

  // 장애 알림: 규칙 이름은 알람 설정에서, 대상은 사용자 · 에이전트로 잇는다
  const ruleName = new Map<string, string>(((d.alertSettings?.rules ?? []) as J[]).map((r) => [String(r.id), String(r.name ?? r.id)]));
  // 동기화가 수집 계정으로 로그인할 때 제품이 울리는 알림(슈퍼관리자 업무 외 로그인 등)은 이 그래프가 만든 것이라 장애로 올리지 않는다
  const me = c.collector?.user_id;
  const selfRules = new Set((c.collector?.loginAlertRules ?? []).map(String));
  const selfLogin = (x: J) => me !== undefined && me !== null && selfRules.has(String(x.rule_id)) && x.target?.kind === 'user' && String(x.target.ref) === String(me);
  ((d.alertHistory?.items ?? []) as J[]).filter((x) => !selfLogin(x)).forEach((x) => {
    const rule = ruleName.get(String(x.rule_id)) ?? String(x.rule_id);
    const id = c.o(`alert-${x.id}`, 'AlertIncident', `${rule} #${x.id}`, {
      rule, severity: x.severity === 'critical' ? 'critical' : 'warning', ...(day(x.occurred_at) ? { occurredAt: day(x.occurred_at) } : {}), acknowledged: !!x.ack,
    });
    if (x.target?.kind === 'user' && x.target.ref) c.l('alertOn', id, `u-${x.target.ref}`);
    if (x.workflow) c.l('alertOn', id, `wf-${x.workflow}`);
  });
}
