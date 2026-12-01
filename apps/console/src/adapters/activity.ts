// 활동 기록을 온톨로지 항목으로 옮긴다. 원본은 관리 대시보드 「전체 로그」(로그인 · 결재 · 정책 감지 · 경보 · 관리자 감사 · 오류 · 에이전트 실패 · CLI 실패 · 문의 · 피드백)를
// 동기화가 하루씩 옮겨 가며 쌓은 최근 30일이다(tools/sync-xgen.py activity). 같은 날 · 같은 사람 · 같은 사건 · 같은 대상을 한 항목으로 묶고 건수 · 처음 · 마지막 시각을 둔다.
// 한 사람(사용자)과 대상(Geny · 사용자 · 역할 · 설정 · 결재 문서)에 이어 「지난주 이 사람이 무엇을 했나」, 「이 Geny 를 누가 건드렸나」를 같은 그래프에서 따라간다.
// 사람은 그 사용자 항목의 이름(공개 데이터에서는 가명)으로만 보인다. 사용자 목록에 없는 계정(없는 아이디로 로그인 실패 등)은 이름 대신 「등록되지 않은 계정」이다.

import type { Obj } from '../model/world';
import { OT } from '../model/schema';

type J = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Ctx {
  objects: Obj[];
  has: (id: string) => boolean;
  o: (id: string, type: string, title: string, props?: Obj['props']) => string;
  l: (type: string, from: string, to: string) => void;
  /** 이름 · 문구 가리기(사람 이름 → 가명, 바꾸기 목록) */
  scrub: (s: string) => string;
  users: J[];
  roles: J[];
  /** 에이전트 목록 원본(workflow_id · workflow_name) */
  agents: J[];
  /** 결재 로그 원본(id · title) */
  requests: J[];
  /** 수집 계정과 그 계정의 로그인이 울리는 알림 규칙 */
  collector?: { user_id?: string | number | null; loginAlertRules?: string[] };
}

const options = (key: string): Record<string, string> => (OT.Activity?.props.find((p) => p.key === key)?.options ?? {}) as Record<string, string>;
// 결과 표기(원본 상태 값 → 말). 모르는 값은 원문 그대로
const RESULT: Record<string, string> = {
  success: '성공', failure: '실패', warning: '경고', info: '정보', open: '미확인', acknowledged: '확인함', approved: '승인', rejected: '반려', canceled: '취소', cancelled: '취소',
  pending: '대기', ERROR: '오류', CRITICAL: '심각', partial: '일부 실패', error: '오류', invalid_credentials: '비밀번호 틀림', inactive: '비활성 계정', locked: '잠김',
  ip_denied: '접속 IP 차단', logout: '로그아웃', force_logout: '강제 로그아웃', rate_limited: '호출 한도', budget_exceeded: '예산 초과', abandoned: '중단', other: '기타', pii: '개인정보',
};
// 관리 작업 코드(role_permission_update · log_archive_download)는 낱말마다 말로 옮긴다(제품 대시보드 [전체 로그]가 작업 코드의 낱말을 옮겨 보이는 것과 같은 방식).
// 모르는 낱말은 그대로 둔다
const WORD: Record<string, string> = {
  role: '역할', permission: '권한', user: '사용자', users: '사용자', config: '설정', persistent: '', setting: '설정', llm: '모델', model: '모델', audio: '음성', image: '이미지',
  catalog: '카탈로그', log: '로그', logs: '로그', archive: '보관본', agent: '에이전트', agentflow: '에이전트', workflow: '워크플로', vm: '가상 머신', computer: '컴퓨터', server: '서버',
  runtime: '실행 환경', widget: '위젯', policy: '정책', approval: '결재', line: '결재선', form: '양식', token: '토큰', quota: '한도', key: '키', group: '그룹', session: '세션',
  update: '변경', change: '변경', create: '생성', created: '생성', delete: '삭제', deleted: '삭제', register: '등록', registered: '등록', remove: '제거', removed: '제거',
  assign: '부여', approve: '승인', reject: '반려', download: '내려받기', access: '열람', read: '조회', search: '검색', backup: '백업', restore: '복원', restored: '복원', refresh: '새로 고침',
  set: '설정', default: '기본값',
  revoke: '회수', suspend: '정지', unsuspend: '정지 해제', purge: '비우기', cleanup: '정리', import: '가져오기', export: '내보내기', reset: '초기화', enable: '켜기', disable: '끄기',
  lock: '잠금', unlock: '잠금 해제',
};
const actionLabel = (code: string) => code.split(/[._\s-]+/).filter(Boolean).map((w) => WORD[w.toLowerCase()] ?? w).filter(Boolean).filter((w, i, a) => a[i - 1] !== w).join(' ');
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();
/** 묶음 id: 묶음이 수백 개라 짧은 해시는 겹친다. FNV-1a 두 갈래(64비트)를 자르지 않고 쓴다 */
const fnv = (s: string, seed: number) => { let h = seed >>> 0; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h.toString(36); };
const groupId = (k: string) => `ev-${fnv(k, 2166136261)}${fnv(k, 0x9747b28c)}`;
const cut = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 사건: 로그인 줄은 원본 사건 이름 대신 결과로 가른다(정상 로그아웃도 원본에서는 login_failed 로 온다), 결재 처리는 승인 · 반려로 */
function eventOf(x: J): string {
  if (x.category === 'access') return x.status === 'success' ? 'login' : x.status === 'logout' ? 'logout' : x.status === 'force_logout' ? 'force_logout' : 'login_failed';
  if (x.event === 'approval_decided') return x.status === 'rejected' ? 'approval_rejected' : 'approval_approved';
  return String(x.event ?? x.category ?? '');
}

export function addActivity(d: Record<string, J>, c: Ctx): void {
  const days: Record<string, J> = d.activity?.days ?? {};
  if (!Object.keys(days).length) return;
  const label = options('event');
  // 이름 → 사용자 id(아이디 · 표시 이름 · 메일). 두 사람이 같은 이름이면 잇지 않는다
  const byName = new Map<string, string | null>();
  c.users.forEach((u) => [u.username, u.full_name, u.email].forEach((n) => {
    const k = norm(n);
    if (!k) return;
    byName.set(k, byName.has(k) && byName.get(k) !== String(u.id) ? null : String(u.id));
  }));
  const userOf = (name: unknown) => byName.get(norm(name)) ?? null;
  const titleOf = new Map(c.objects.map((x) => [x.id, x.title]));
  const roleOf = new Map<string, string>();
  c.roles.forEach((r) => [r.name, r.display_name].forEach((n) => { if (norm(n)) roleOf.set(norm(n), `r-${r.id}`); }));
  const agentByName = new Map<string, string | null>();
  c.agents.forEach((a) => { const k = norm(a.workflow_name); if (k) agentByName.set(k, agentByName.has(k) ? null : `wf-${a.workflow_id}`); });
  const reqByTitle = new Map<string, string | null>();
  c.requests.forEach((r) => { const k = norm(r.title); if (k) reqByTitle.set(k, reqByTitle.has(k) ? null : `req-${r.id}`); });
  const settingByKey = new Map(c.objects.filter((x) => x.type === 'Setting' && x.props.key).map((x) => [String(x.props.key), x.id]));
  // 수집 계정: 그 계정의 로그인 · 그 계정 이름으로 난 시스템 오류(동기화 읽기가 낸 것)와, 그 로그인이 울린 경보(설치 파일 loginAlertRules)는 이 그래프가 만든 것이라 뺀다
  const me = c.collector?.user_id === undefined || c.collector?.user_id === null ? null : String(c.collector.user_id);
  const selfRules = new Set((c.collector?.loginAlertRules ?? []).map(String));
  const mine = (x: J) => me !== null && (((x.category === 'access' || x.category === 'error') && userOf(x.actor) === me)
    || (x.category === 'alarm' && selfRules.has(String(x.extra?.rule_id)) && String(x.detail ?? '') === `user:${me}`));

  interface Group { day: string; cat: string; ev: string; uid: string | null; who: string; what: string; targets: string[]; extra: Record<string, string>; xs: J[] }
  const groups = new Map<string, Group>();
  for (const day of Object.values(days)) {
    for (const x of (day?.items ?? []) as J[]) {
      if (!x?.at || mine(x)) continue;
      const cat = String(x.category ?? '');
      const ev = eventOf(x);
      const uid = x.actor ? userOf(x.actor) : null;
      const who = uid && titleOf.has(`u-${uid}`) ? titleOf.get(`u-${uid}`)! : x.actor ? (cat === 'access' ? '등록되지 않은 계정' : '알 수 없는 사용자') : '';
      const targets: string[] = [];
      const extra: Record<string, string> = {};
      let what = '';
      let key = '';
      const ex = x.extra ?? {};
      if (cat === 'approval') {
        what = String(ex.action_label ?? x.detail ?? '');
        const req = reqByTitle.get(norm(x.subject));
        if (req) targets.push(req);
        key = String(x.subject ?? '');
        if (what) extra.action = what;
      } else if (cat === 'policy') {
        what = c.scrub(String(x.subject ?? ''));
        key = what;
        if (what) extra.action = what;
      } else if (cat === 'alarm') {
        // 경보 대상은 user:<id> · agent:<워크플로 id> 일 때만 잇는다(서버 이름 같은 다른 대상은 이름을 쓰지 않는다)
        const rule = c.scrub(String(x.subject ?? ex.rule_id ?? ''));
        const m = /^(user|agent):(.+)$/.exec(String(x.detail ?? ''));
        if (m) targets.push(m[1] === 'user' ? `u-${m[2]}` : `wf-${m[2]}`);
        const tt = targets[0] ? titleOf.get(targets[0]) ?? '' : '';
        what = [rule, tt].filter(Boolean).join(' · ');
        key = String(x.detail ?? '');
        if (rule) extra.action = rule;
        extra.target = tt;
      } else if (cat === 'audit') {
        const kind = String(ex.target_type ?? '');
        const sub = String(x.subject ?? '');
        const tu = kind === 'user' ? userOf(sub) : null;
        const tr = kind === 'role' ? roleOf.get(norm(sub)) : undefined;
        const tw = kind === 'workflow' ? agentByName.get(norm(sub)) : undefined;
        const ts = settingByKey.get(sub);
        const tid = tu ? `u-${tu}` : tr ?? tw ?? ts;
        if (tid) targets.push(tid);
        // 대상 표기: 그래프 항목이면 그 이름(사람은 가명), 아니면 가린 원문. 사용자 대상인데 목록에 없는 계정은 이름을 쓰지 않는다
        const shown = tid && titleOf.has(tid) ? titleOf.get(tid)! : kind === 'user' ? '' : c.scrub(sub);
        const code = String(ex.action ?? '');
        what = [actionLabel(code), shown].filter(Boolean).join(' · ');
        key = `${code}|${sub}`;
        extra.target = shown;
        if (code) Object.assign(extra, { action: actionLabel(code), actionKey: code });
        if (kind) extra.targetKind = kind;
        if (ex.area) extra.area = String(ex.area);
        if (x.detail) extra.path = c.scrub(String(x.detail));
      } else if (cat === 'error') {
        what = c.scrub(String(x.detail ?? ''));
        key = what;
      } else if (cat === 'agent' || cat === 'feedback') {
        const wid = ex.workflow_id ? `wf-${ex.workflow_id}` : agentByName.get(norm(x.subject)) ?? undefined;
        if (wid) targets.push(wid);
        what = wid && titleOf.has(wid) ? titleOf.get(wid)! : c.scrub(String(x.subject ?? ''));
        key = wid ?? what;
      } else if (cat === 'llm_cli') {
        what = c.scrub(String(x.subject ?? ''));
        key = what;
        if (ex.provider) extra.area = String(ex.provider);
      } else if (cat === 'support') {
        what = c.scrub(String(x.detail ?? ''));
        key = what;
      } else if (cat !== 'access') {
        // 이 판이 모르는 분류(응답의 분류 목록에 새로 생긴 것): 동기화가 가려 둔 제목(없으면 덧말)으로 묶어 한 묶음으로 뭉개지지 않게 한다
        what = c.scrub(String(x.subject ?? x.detail ?? ''));
        key = what;
        if (ex.action) extra.action = c.scrub(String(ex.action));
        if (ex.area) extra.area = String(ex.area);
        if (String(x.detail ?? '').startsWith('/')) extra.path = c.scrub(String(x.detail));
      }
      const day10 = String(x.at).slice(0, 10);
      const gk = [day10, cat, ev, uid ?? `?${norm(x.actor)}`, key].join('|');
      const g = groups.get(gk) ?? { day: day10, cat, ev, uid, who, what, targets, extra, xs: [] };
      g.xs.push(x);
      groups.set(gk, g);
    }
  }
  // 새 날짜부터(같은 날은 마지막 시각이 늦은 것부터)
  const sorted = [...groups.entries()].map(([k, g]) => ({ k, g, last: g.xs.map((x) => String(x.at)).sort().pop() ?? '' }))
    .sort((a, b) => (a.g.day === b.g.day ? b.last.localeCompare(a.last) : b.g.day.localeCompare(a.g.day)));
  for (const { k, g } of sorted) {
    const at = g.xs.map((x) => String(x.at).slice(11, 16)).sort();
    const res = new Map<string, number>();
    g.xs.forEach((x) => { const r = RESULT[String(x.status)] ?? String(x.status ?? ''); if (r) res.set(r, (res.get(r) ?? 0) + 1); });
    const n = g.xs.length;
    const name = [`${g.day.slice(5)} ${label[g.ev] ?? g.ev}`, g.who, cut(g.what)].filter(Boolean).join(' · ') + (n > 1 ? ` ${n}건` : '');
    // 대상: 분류가 따로 정한 대상(경보는 대상 사람 · Geny 만), 없으면 제목에 쓴 대상
    const { target = g.what, ...extra } = g.extra;
    const id = c.o(groupId(k), 'Activity', name, {
      day: g.day, event: g.ev, count: n, problems: g.xs.filter((x) => x.severity === 'warning' || x.severity === 'error').length,
      ...(res.size ? { result: [...res.entries()].map(([r, m]) => (res.size > 1 || n > 1 ? `${r} ${m}` : r)).join(' · ') } : {}),
      ...(target ? { target } : {}),
      ...extra,
      firstAt: at[0], lastAt: at[at.length - 1], kind: g.cat,
    });
    if (g.uid) c.l('actedBy', id, `u-${g.uid}`);
    g.targets.forEach((t) => c.l('actedOn', id, t));
  }
}
