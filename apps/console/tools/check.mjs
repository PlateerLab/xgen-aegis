// 배포 전 검사: 화면 데이터(XGEN 실데이터)와 엔진 회귀 시험 데이터 둘(Geny 시험 데이터 · 캔버스 시험 데이터, 화면에는 안 나옴)의
// 모든 상태(현행 · 기준안 · 전체 강화, 각각 제품 보강 포함 여부)에서 스키마 정합성 검사와 규칙 판정을 돌린다.
// 오류 등급 위반, 수준 단조(강화할수록 공백이 늘지 않음) 위반, 판정 사례 실패, 관리 엔진 시험 실패가 하나라도 있으면 실패로 끝난다. 사용: pnpm run check
import { putInstallData, ssrServer } from './ssr.mjs';

const server = await ssrServer();
// 화면 데이터: 설치 폴더(OPS_INTEL_HOME)의 public/data/live.json, 없으면 제품 예시(화면과 같은 규칙)
const SNAP = await putInstallData(server);
const m = await server.ssrLoadModule('/src/useOntology.ts');
const SETS = {
  live: m.MODEL.data,
  geny: (await server.ssrLoadModule('/src/cases/geny.ts')).GENY,
  bank: (await server.ssrLoadModule('/src/cases/bank.ts')).BANK,
};
const c = await server.ssrLoadModule('/src/model/checks.ts');
const t = await server.ssrLoadModule('/src/model/trees.ts');
let fail = 0;
for (const id of Object.keys(SETS)) {
  const all = SETS[id].baseline.options.map((o) => o.id);
  const states = [['현행', null], ['기준안', { withProduct: false, strict: [] }], ['기준안+보강', { withProduct: true, strict: [] }], ['전체 강화', { withProduct: false, strict: all }], ['전체 강화+보강', { withProduct: true, strict: all }]];
  const n = {};
  for (const [name, s] of states) {
    const o = m.buildOntology(SETS[id], s);
    const rs = c.runChecks(o.world);
    const errs = rs.filter((r) => r.level === 'error' && r.violations.length);
    const warns = rs.filter((r) => r.level === 'warn' && r.violations.length);
    const k = { setting: 0, product: 0, ops: 0 };
    o.findings.forEach((f) => k[f.kind]++);
    n[name] = { all: o.findings.length, setting: k.setting };
    const trees = t.TREES.map((d) => `${d.id}:${t.countNodes(t.buildTree(d, o.world))}`).join(' ');
    console.log(`${id.padEnd(5)} ${name.padEnd(14)} 오브젝트 ${o.world.objects.length} 링크 ${o.world.links.length} | 검사 ${rs.length - errs.length - warns.length}/${rs.length} | 공백 ${o.findings.length} (설정 ${k.setting} · 보강 ${k.product} · 운영 ${k.ops}) | 계층 ${trees}`);
    [...errs, ...warns].forEach((r) => console.log(`   [${r.level}] ${r.label}: ${r.violations.slice(0, 5).map((v) => (v.obj ?? `${v.link.type}:${v.link.from}->${v.link.to}`) + ' ' + v.msg).join(' | ')}`));
    fail += errs.length;
  }
  // 수준 단조: 기준안은 현행 설정 공백을 줄이고, 전체 강화는 설정 공백을 남기지 않으며, 강화와 제품 보강은 공백을 늘리지 않는다
  const mono = [
    [n['현행'].setting === 0 || n['기준안'].setting < n['현행'].setting, `설정(기준안) ${n['기준안'].setting} < 설정(현행) ${n['현행'].setting}`],
    [n['전체 강화'].setting === 0, `설정(전체 강화) ${n['전체 강화'].setting} === 0`],
    [n['전체 강화+보강'].all <= n['기준안+보강'].all, `전체(전체 강화+보강) ${n['전체 강화+보강'].all} <= 전체(기준안+보강) ${n['기준안+보강'].all}`],
    [n['기준안+보강'].all < n['현행'].all, `전체(기준안+보강) ${n['기준안+보강'].all} < 전체(현행) ${n['현행'].all}`],
  ];
  for (const [ok, why] of mono) {
    if (!ok) fail++;
    console.log(`${id.padEnd(5)} 수준 단조 ${ok ? '통과' : '실패'} · ${why}`);
  }
}
// 판정 사례: 도구 권한 판정 순서(공지 · 컨플루언스 「25. dev」 4절), DB 연결 열기, 배포 실행의 허용 범위,
// 토큰 한도 판정 순서(지배 군 · 배포 상태 범위 · 할당량 주체 · 모델 층 · 판정 불가 · 경로별 면제)와 한도 밖 사용자
const MODS = {
  toolJudge: await server.ssrLoadModule('/src/model/toolJudge.ts'),
  tokenJudge: await server.ssrLoadModule('/src/model/tokenJudge.ts'),
};
const G = SETS.geny;
const ALL = G.baseline.options.map((o) => o.id);
// edits: 직접 수정 배열({ obj, prop, value }). 수준 패치 뒤에 적용된다
const W = (strict, withProduct = false, edits = []) => m.buildOntology(G, strict === null ? null : { withProduct, strict }, edits).world;
const ZERO_LIMIT = W(null, false, [{ obj: 'tq-user-han', prop: 'tokenLimit', value: 0 }]);
// mod 는 판정 모듈(기본 toolJudge). want · step 이 있으면 결과와 끝난 단계를 비교하고, check 가 있으면 그 조건도 함께 본다
const cases = [
  { name: '스위치 꺼짐이면 판정하지 않음', fn: 'judge', w: W(null), args: ['p-han', 'ag-mkt', 'tb-web'], want: 'off', step: 0 },
  { name: '역할 허용이면 통과(역할 합침)', fn: 'judge', w: W([]), args: ['p-lee', 'ag-loan', 'tb-db'], want: 'pass', step: 4 },
  { name: '설정한 역할이 없으면 기본 적용 방식(기록만)', fn: 'judge', w: W([]), args: ['p-moon', 'ag-loan', 'tb-db'], want: 'violation', step: 5 },
  { name: '설정한 역할이 없으면 기본 적용 방식(막기)', fn: 'judge', w: W(ALL), args: ['p-moon', 'ag-loan', 'tb-db'], want: 'blocked', step: 5 },
  { name: '설정한 역할이 모두 기록만이면 위반(통과)', fn: 'judge', w: W([]), args: ['p-kang', 'ag-mkt', 'tb-git'], want: 'violation', step: 5 },
  { name: '지금 버전의 워크플로 예외는 막기보다 먼저 통과', fn: 'judge', w: W(ALL), args: ['p-han', 'ag-mkt', 'tb-web'], want: 'pass', step: 3 },
  { name: '버전이 바뀐 예외는 쓰지 않고 막기', fn: 'judge', w: W(ALL), args: ['p-han', 'ag-personal', 'tb-ssh'], want: 'blocked', step: 5 },
  { name: '신원 없는 호출은 막힘', fn: 'judge', w: W([]), args: [null, 'ag-month', 'tb-pgmcp'], want: 'blocked', step: 1 },
  { name: '잠긴 묶음은 슈퍼유저도 막힘', fn: 'judge', w: W([]), args: ['p-choi', 'ag-month', 'tb-pgmcp'], want: 'blocked', step: 2 },
  { name: '같은 대상 예외가 여럿이면 사용 중인 예외로 통과', fn: 'judge', w: W(ALL), args: ['p-jung', 'ag-audit', 'tb-ssh'], want: 'pass', step: 3 },
  { name: '회사 상한 밖 묶음은 역할 · 예외로 열 수 없음', fn: 'judge', w: W(ALL, true), args: ['p-han', 'ag-personal', 'tb-ssh'], want: 'blocked', step: 2 },
  { name: 'DB 연결의 주인도 공유 대상도 아니면 막힘', fn: 'dbAccess', w: W(null), args: ['p-moon', 'db-loan'], want: 'blocked', step: 2 },
  { name: '공유 대상 역할이면 읽기 전용 연결을 엶', fn: 'dbAccess', w: W(null), args: ['p-lee', 'db-loan'], want: 'pass', step: 4 },
  { name: '배포 실행은 배포 단위 허용 범위 밖이면 막힘', fn: 'judgeDeploy', w: W([], true), args: ['ag-report', 'tb-web'], want: 'blocked', step: 6 },
  { name: '사용자 정책이 역할 정책보다 먼저 적용', mod: 'tokenJudge', fn: 'judgeToken', w: W(null), args: ['p-han', 'ag-personal', 'llm-main'], want: 'pass', step: 8, check: (r) => r.layers[0].group === 'user' },
  { name: '경고만 정책은 초과해도 통과', mod: 'tokenJudge', fn: 'judgeToken', w: W(null), args: ['p-lee', 'ag-loan', 'llm-main'], want: 'warn', step: 8 },
  { name: '역할(전체) 풀은 합산 사용량으로 차단', mod: 'tokenJudge', fn: 'judgeToken', w: W(null), args: ['p-kang', 'ag-mkt', null], want: 'blocked', step: 8, check: (r) => r.layers[0].group === 'role_total' },
  { name: '슈퍼유저도 실행 경로에서는 판정 대상', mod: 'tokenJudge', fn: 'judgeToken', w: W(null), args: ['p-choi', 'ag-month', 'llm-main'], want: 'blocked', step: 8 },
  { name: '배포 범위 정책은 미배포 실행에서 빠짐', mod: 'tokenJudge', fn: 'judgeToken', w: W(null), args: ['p-moon', 'ag-loan', 'llm-main'], want: 'nolimit', step: 5 },
  { name: '배포 실행에는 배포 범위 정책이 적용', mod: 'tokenJudge', fn: 'judgeToken', w: W(null), args: ['p-moon', 'ag-report', 'llm-main'], want: 'pass', step: 8, check: (r) => r.layers[0].group === 'non_superusers' },
  { name: '배포 호출은 주인 할당량으로 판정', mod: 'tokenJudge', fn: 'judgeToken', w: W(null), args: [null, 'ag-rule', 'llm-main', 'deploy'], want: 'blocked', step: 8, check: (r) => r.payer === 'p-park' },
  { name: '모델 층은 모든 모델 층과 따로 판정', mod: 'tokenJudge', fn: 'judgeToken', w: W(null), args: ['p-jung', 'ag-audit', 'llm-ext'], want: 'blocked', step: 8, check: (r) => r.layers[0].result === 'pass' && r.layers[1].result === 'blocked' },
  { name: '한도 0 인 활성 정책이 있으면 판정 불가', mod: 'tokenJudge', fn: 'judgeToken', w: ZERO_LIMIT, args: ['p-lee', 'ag-loan', 'llm-main'], want: 'unavailable', step: 2 },
  { name: '앱 LLM 은 판정에 실패한 경우 통과', mod: 'tokenJudge', fn: 'judgeToken', w: ZERO_LIMIT, args: [null, 'ag-report', 'llm-main', 'app_llm'], want: 'pass', step: 2 },
  { name: 'AI Chat 은 슈퍼유저 면제', mod: 'tokenJudge', fn: 'judgeToken', w: W(null, false, [{ obj: 'set-aichatquota', prop: 'value', value: 'all' }]), args: ['p-choi', 'ag-month', null, 'ai_chat'], want: 'nolimit', step: 0 },
  { name: '현행에는 한도 밖 사용자가 있음', mod: 'tokenJudge', fn: 'coverage', w: W(null), args: [], check: (r) => r.uncovered.includes('p-guest') && r.uncovered.includes('p-moon') },
  { name: '기준안 적용 뒤 한도 밖 사용자 없음', mod: 'tokenJudge', fn: 'coverage', w: W([]), args: [], check: (r) => r.uncovered.length === 0 },
];
let passed = 0;
for (const { name, mod = 'toolJudge', fn, w, args, want, step, check } of cases) {
  const run = MODS[mod][fn];
  if (typeof run !== 'function') {
    fail++;
    console.log(`판정 실패 · ${name}: 판정 함수 ${fn} 없음`);
    continue;
  }
  const r = run(w, ...args);
  const ok = (want === undefined || (r.result === want && r.step === step)) && (!check || check(r) === true);
  if (ok) passed++;
  else fail++;
  // 판정 결과가 없는 사례(한도 밖 사용자 계산)는 사용자 수를 적는다
  const got = 'result' in r ? `${r.result}/${r.step} ${r.reason}` : `한도 밖 ${r.uncovered.length}명 · 경고만 ${r.warnOnly.length}명 · 차단 한도 ${r.covered.length}명`;
  console.log(`판정 ${ok ? '통과' : '실패'} · ${name}: ${got}`);
}
console.log(`판정 사례 ${passed}/${cases.length}`);

// 관리 엔진 시험: 로컬 변경 묶음의 옛 형식 읽기 · 적용 규칙 · 결재 대기 · 승인 · 반려 · 회수 · 되돌리기 · 검증 · 판정 연동.
// 대상은 아이디가 아니라 타입 · 키로 찾는다. 조작 전수와 완화 단조는 세 데이터 모두, 나머지는 Geny 시험 데이터로 돌린다
const MG = await server.ssrLoadModule('/src/model/manage.ts');
const { World, applyOps } = await server.ssrLoadModule('/src/model/world.ts');
const NOW = '2026-11-26T05:00:00.000Z';
const errsOf = (w) => c.runChecks(w).filter((r) => r.level === 'error' && r.violations.length).map((r) => `${r.label} ${r.violations.length}건`).join(' · ');
// 저장소(custom.tsx)와 같은 순서: 조작마다 지금 그래프에서 묶음을 만들고, 번호는 새 묶음이 생길 때만 늘린다
const desk = (data, applied = null) => {
  const st = { seq: 0, changes: [] };
  const ont = () => m.buildOntology(data, applied, st.changes, Date.parse(NOW));
  const run = (id, values, ctx) => {
    const r = MG.runOp(ont().world, MG.opById(id), values, ctx, st.seq + 1, NOW);
    if (r.ok) { st.seq += 1; st.changes = [...MG.supersede(st.changes, r.change, NOW), r.change]; }
    return r;
  };
  const put = (obj, prop, value) => {
    const next = MG.editProp(ont().world, st.changes, obj, prop, value, st.seq, NOW);
    st.seq = next.seq;
    st.changes = next.changes;
    return next.result;
  };
  const decide = (req, d, note) => {
    const next = MG.decide(ont().world, st.changes, req, d, st.seq + 1, note, NOW);
    if (next.length > st.changes.length) st.seq += 1;
    st.changes = next;
  };
  const undo = (id) => { st.changes = st.changes.filter((x) => x.id !== id); };
  return { st, ont, run, put, decide, undo };
};
// 화면 계약에서 온 조작(실데이터의 계약을 등록한 뒤라 시험 데이터에도 같은 종류 · 같은 키의 줄에 낸다). 조작 id 가 아니라 대상 종류 + 꼴 + 바꾸는 속성으로 찾는다
const ctxOf = (w, o) => ({ w, target: o, actor: null });
// 설치 데이터가 없는 판(제품 예시)에는 화면 계약이 없어 계약 조작도 없다: 그 조작이 있어야 도는 시험은 건너뛰고(이유를 적는다), 계약이 있는데 조작이 없으면 실패
const HAS_CONTRACT = (SNAP.menus ?? []).some((x) => x.actions?.length);
// 화면 계약 파일이 없어 코드에서 뽑은 판: 조작에 칸 정보가 없어(어느 값을 바꾸는지 모름) 조작을 찾아 쓰는 시험은 판정하지 않는다
const FROM_CODE = SNAP.structure?.screens === 'code';
class NoContract extends Error {}
// 설치 계약이 있어도 그 종류를 다루는 조작이 하나도 없으면(제품에 그 기능이 없는 판: 결재 엔진이 없는 사이트 가지 등) 건너뛴다.
// 그 종류의 조작은 있는데 이 조작만 없으면 실패다(계약 판의 회귀)
const typed = (type) => (SNAP.menus ?? []).some((m) => (m.actions ?? []).some((a) => (a.types ?? []).includes(type)));
const need = (d, what, type) => {
  if (d) return d;
  if (!HAS_CONTRACT) throw new NoContract(what);
  if (FROM_CODE) throw new NoContract(`${what} · 코드에서 뽑은 화면 기록이라 조작의 칸 정보가 없음`);
  if (type && !typed(type)) throw new NoContract(`${what} · 이 설치 계약에 그 종류의 조작이 없음`);
  throw new Error(`조작 없음: ${what}`);
};
const REQUIRED = () => need(MG.opFor('ApprovalAction', 'update', { sets: 'required' }), '결재 필수 바꾸기', 'ApprovalAction');
const settingOp = (w, o) => need(MG.opFor('Setting', 'update', { sets: 'value', ctx: ctxOf(w, o) }), '설정 값 바꾸기', 'Setting');
const REVOKE = () => need(MG.opFor('ToolException', 'update', { sets: 'status' }), '예외 회수', 'ToolException');
/** 결재 대기가 된 조작은 승인까지 한다(적용된 결과를 보는 시험용). */
const settle = (s, r) => {
  if (r.ok && r.change.state === 'pending') s.decide(r.change.doc.obj.id, 'approve');
  return r;
};
// 결재가 걸린 상태: 「에이전트 자원 용량 변경」 결재 필수를 켜고, 슈퍼유저 결재 면제를 exempt 값으로 맞춘다
const gatedDesk = (exempt = false) => {
  const s = desk(G);
  const w = s.ont().world;
  const act = w.action('agent.resources');
  const ex = w.setting('APPROVAL_SUPERUSER_EXEMPT');
  if (act.props.required !== true) s.run(REQUIRED().id, {}, { target: act.id });
  if (!w.out(act.id, 'routesTo').length) s.run('approval.line.set', { line: w.ofType('ApprovalLine')[0].id }, { target: act.id });
  if ((ex.props.value === 'true') !== exempt) s.run(settingOp(w, ex).id, {}, { target: ex.id });
  return s;
};
const moreQuota = (o) => ({ quota: Number(o.props.quotaMB) + 1024 });
// 용량을 바꿀 수 있는 첫 샌드박스(고정본의 자원은 조작이 막힌다)
const pickSandbox = (w) => w.ofType('AgentSandbox').find((x) => !MG.opById('res.quota').validate(moreQuota(x), { w, target: x, actor: null }));
const userQuota = (person, tokenLimit) => ({ targetType: 'user', targetUser: person, period: 'daily', scope: 'total', deployScope: 'all', tokenLimit, onExceed: 'block', model: null, name: '' });

let engineTotal = 0;
let enginePassed = 0;
let engineSkipped = 0;
// fn 은 [통과 여부, 덧붙일 글]을 돌려준다. 예외는 실패로 센다(화면 계약이 없어 못 도는 시험은 건너뜀)
const engine = (name, fn) => {
  let ok = false;
  let note = '';
  try { [ok, note = ''] = fn(); } catch (e) {
    if (e instanceof NoContract) {
      engineSkipped++;
      console.log(`엔진 건너뜀 · ${name}: 화면 계약 없음(${e.message})`);
      return;
    }
    note = `예외 ${e.message}`;
  }
  engineTotal++;
  if (ok === true) enginePassed++;
  else fail++;
  console.log(`엔진 ${ok === true ? '통과' : '실패'} · ${name}${note ? `: ${note}` : ''}`);
};

const anyQuota = G.objects.find((o) => o.type === 'TokenQuotaPolicy' && Number(o.props.tokenLimit) >= 1);
const oldEdit = { obj: anyQuota.id, prop: 'tokenLimit', value: 0 };
engine('옛 형식 읽기(배열)', () => [m.buildOntology(G, null, [oldEdit]).world.get(anyQuota.id).props.tokenLimit === 0]);
engine('옛 형식 읽기(파일)', () => {
  const one = (r) => r.changes.length === 1 && r.changes[0].opId === 'prop.edit' && r.changes[0].state === 'direct';
  let refused = false;
  try { MG.parseFile({ x: 1 }); } catch { refused = true; }
  return [one(MG.parseFile({ kind: 'xgen-aegis-edits', version: 1, edits: [oldEdit] })) && one(MG.parseFile([oldEdit])) && refused];
});
engine('저장 형식 왕복', () => {
  const s = gatedDesk();
  const sbx = pickSandbox(s.ont().world);
  s.run('res.quota', moreQuota(sbx), { target: sbx.id });
  const back = MG.parseFile(JSON.parse(JSON.stringify(MG.toFile(s.st.changes, s.st.seq))));
  return [s.st.changes.some((x) => x.doc) && JSON.stringify(back.changes) === JSON.stringify(s.st.changes) && back.seq === s.st.seq, `변경 ${back.changes.length}건`];
});
engine('변경 적용 규칙', () => {
  const w0 = new World(G.objects, G.links);
  const act = w0.ofType('ApprovalAction').find((a) => w0.out(a.id, 'routesTo').length);
  const other = w0.ofType('ApprovalLine').find((l) => l.id !== w0.out(act.id, 'routesTo')[0].id);
  const gone = w0.ofType('Snapshot')[0] ?? w0.ofType('AgentSandbox')[0];
  const flipped = act.props.required !== true;
  const steps = [
    ['속성 변경', { op: 'set', obj: act.id, prop: 'required', value: flipped }, (w) => w.get(act.id).props.required === flipped],
    ['N:1 Link 교체', { op: 'addLink', link: { type: 'routesTo', from: act.id, to: other.id } }, (w) => w.out(act.id, 'routesTo').map((x) => x.id).join() === other.id],
    ['끝이 없는 Link', { op: 'addLink', link: { type: 'routesTo', from: act.id, to: 'no-such-line' } }, (w) => w.links.length === G.links.length],
    ['Object 삭제', { op: 'removeObject', id: gone.id }, (w) => !w.has(gone.id) && !w.links.some((l) => l.from === gone.id || l.to === gone.id)],
    ['같은 아이디 Object 추가', { op: 'addObject', obj: { ...act, title: '겹침' } }, (w) => w.objects.length === G.objects.length && w.get(act.id).title === act.title],
  ];
  const bad = steps.filter(([, op, expect]) => {
    const r = applyOps(G.objects, G.links, [op]);
    const w = new World(r.objects, r.links);
    return !expect(w) || errsOf(w);
  }).map(([name]) => name);
  return [bad.length === 0, bad.join(' · ')];
});
engine('바로 적용', () => {
  const s = desk(G);
  const w = s.ont().world;
  const act = w.ofType('ApprovalAction').find((a) => a.props.exists !== false && a.props.required !== true && MG.applies(REQUIRED(), ctxOf(w, a)));
  const r = s.run(REQUIRED().id, {}, { target: act.id });
  return [r.ok && r.change.state === 'direct' && s.ont().world.get(act.id).props.required === true, r.ok ? `${act.title} · ${r.change.summary}` : r.error];
});
engine('결재 대기', () => {
  const s = gatedDesk();
  const sbx = pickSandbox(s.ont().world);
  const r = s.run('res.quota', moreQuota(sbx), { target: sbx.id });
  const w = s.ont().world;
  const doc = r.ok && r.change.doc ? w.get(r.change.doc.obj.id) : undefined;
  return [r.ok && r.change.state === 'pending' && !!doc && doc.props.status === 'pending' && doc.props.local === true
    && w.in(doc.id, 'recordedAs').some((x) => x.id === sbx.id) && w.get(sbx.id).props.quotaMB === sbx.props.quotaMB && !errsOf(w), r.ok ? doc?.title ?? '결재 문서 없음' : r.error];
});
engine('승인', () => {
  const s = gatedDesk();
  const sbx = pickSandbox(s.ont().world);
  const logs = s.ont().world.ofType('ResourceChange').length;
  const r = s.run('res.quota', moreQuota(sbx), { target: sbx.id });
  s.decide(r.change.doc.obj.id, 'approve');
  const w = s.ont().world;
  return [s.st.changes.at(-1).state === 'approved' && w.get(sbx.id).props.quotaMB === moreQuota(sbx).quota && w.ofType('ResourceChange').length === logs + 1
    && w.get(r.change.doc.obj.id).props.status === 'approved' && !errsOf(w), `한도 ${sbx.props.quotaMB} → ${w.get(sbx.id).props.quotaMB} MB`];
});
engine('반려 · 회수', () => {
  const s = gatedDesk();
  const sbx = pickSandbox(s.ont().world);
  const first = s.run('res.quota', moreQuota(sbx), { target: sbx.id });
  s.decide(first.change.doc.obj.id, 'reject', '사유');
  const second = s.run('res.quota', moreQuota(sbx), { target: sbx.id });
  s.decide(second.change.doc.obj.id, 'cancel');
  const w = s.ont().world;
  const [rejected, canceled] = [w.get(first.change.doc.obj.id), w.get(second.change.doc.obj.id)];
  return [w.get(sbx.id).props.quotaMB === sbx.props.quotaMB && rejected.props.status === 'rejected' && rejected.props.note === '사유' && canceled.props.status === 'canceled' && !errsOf(w)];
});
engine('되돌리기', () => {
  const size = (o) => `보완 항목 ${o.findings.length} · Object ${o.world.objects.length} · Link ${o.world.links.length}`;
  const before = size(m.buildOntology(G, null));
  const s = gatedDesk();
  const sbx = pickSandbox(s.ont().world);
  const r = s.run('res.quota', moreQuota(sbx), { target: sbx.id });
  s.decide(r.change.doc.obj.id, 'approve');
  const changed = size(s.ont());
  s.st.changes.map((x) => x.id).forEach(s.undo);
  return [changed !== before && size(s.ont()) === before, `${changed} → ${size(s.ont())}`];
});
engine('슈퍼유저 면제', () => {
  const s = gatedDesk(true);
  const w = s.ont().world;
  const superuser = w.ofType('Person').find((p) => p.props.isSuperuser === true);
  const sbx = pickSandbox(w);
  const r = s.run('res.quota', moreQuota(sbx), { target: sbx.id, actor: superuser.id });
  return [r.ok && r.change.state === 'direct' && r.change.exempt === true && s.ont().world.get(sbx.id).props.quotaMB === moreQuota(sbx).quota, r.ok ? `요청자 ${superuser.title}` : r.error];
});
engine('결재 행위 없음 → 추가', () => {
  const s = desk(G);
  const w0 = s.ont().world;
  const person = w0.ofType('Person').find((p) => p.props.isSuperuser !== true);
  const missing = MG.gateOf(w0, 'quota.policy', person.id).kind === 'missing';
  const direct = s.run('quota.create', userQuota(person.id, 1000), { target: null, actor: person.id });
  s.run('approval.action.add', { line: w0.ofType('ApprovalLine')[0].id }, { target: w0.action('quota.policy').id });
  const gated = s.run('quota.create', userQuota(person.id, 2000), { target: null, actor: person.id });
  const doc = gated.change.doc.obj.id;
  const depth = w0.ofType('TokenDepth').find((d) => d.props.key === 'user');
  const recorded = (w) => w.in(doc, 'recordedAs').map((x) => x.id).join();
  const w1 = s.ont().world;
  const atDepth = recorded(w1) === depth.id && !w1.has(gated.change.target);
  s.decide(doc, 'approve');
  const w2 = s.ont().world;
  return [missing && direct.ok && direct.change.state === 'direct' && gated.change.state === 'pending' && atDepth && recorded(w2) === gated.change.target && !errsOf(w1) && !errsOf(w2),
    `승인 전 ${depth.title} · 승인 뒤 ${w2.get(gated.change.target)?.title}`];
});
engine('검증', () => {
  const s = desk(G);
  const w = s.ont().world;
  const [person, agent] = [w.ofType('Person')[0], w.ofType('Agent')[0]];
  const bundle = (locked) => w.ofType('ToolBundle').find((b) => (b.props.locked === true) === locked);
  const grant = (b, until) => s.run('tool.exception.grant', { person: person.id, agent: agent.id, bundle: b.id, version: 'v1', until, reason: '시험' }, { target: null });
  const used = [...w.ofType('DbConnection'), ...w.ofType('LlmModel')].find((x) => w.in(x.id, 'uses').length);
  const line = w.ofType('ApprovalLine').find((l) => w.in(l.id, 'routesTo').some((a) => a.type === 'ApprovalAction'));
  const tried = [
    ['한도 0', s.run('quota.create', { ...userQuota(null, 0), targetType: 'all_users' }, { target: null })],
    ['잠긴 묶음', grant(bundle(true), '2099-12-31')],
    ['지난 만료일', grant(bundle(false), '2020-01-01')],
    ['쓰이는 자산 삭제', s.run(need(MG.opFor(used.type, 'delete', { ctx: ctxOf(w, used) }), '자산 삭제', used.type).id, {}, { target: used.id })],
    ['기본 결재선으로 쓰이는 결재선 삭제', s.run(need(MG.opFor('ApprovalLine', 'delete'), '결재선 삭제', 'ApprovalLine').id, {}, { target: line.id })],
  ];
  const applied = tried.filter(([, r]) => r.ok).map(([name]) => name);
  return [applied.length === 0 && s.st.changes.length === 0, applied.length ? `적용됨 ${applied.join(' · ')}` : ''];
});

// 조작 전수: 조작마다 조건에 맞는 첫 대상에 초기값(빈 칸은 첫 선택지 · 첫 대상)으로 실행하고 그 묶음 하나를 적용한 그래프의 정합성을 본다.
// flip 이면 지금 값과 다른 값을 넣는다(초기값 그대로면 바뀐 것이 없어 적용되지 않는 조작)
const firstPick = (f, ctx, taken = []) => (f.pickTypes ?? []).flatMap((ty) => ctx.w.ofType(ty)).find((o) => !taken.includes(o.id) && (!f.pickFilter || f.pickFilter(o, ctx)) && !f.pickDisabled?.(o, ctx))?.id ?? null;
const fill = (def, ctx, flip) => {
  const v = MG.initialValues(def, ctx);
  for (const f of MG.fieldsOf(def, ctx)) {
    if (f.showIf && !f.showIf(v)) continue;
    const cur = v[f.key];
    const empty = cur === null || cur === undefined || cur === '' || (Array.isArray(cur) && !cur.length);
    const keys = Object.keys(MG.optionsFor(f, ctx));
    if (f.kind === 'select') v[f.key] = empty ? keys[0] ?? null : flip ? keys.find((k) => k !== cur) ?? cur : cur;
    else if (f.kind === 'multi') v[f.key] = empty ? keys.slice(0, 1) : !flip ? cur : cur.length > 1 ? cur.slice(1) : keys.filter((k) => !cur.includes(k)).slice(0, 1);
    else if (f.kind === 'number') v[f.key] = empty ? 1000 : flip ? Number(cur) + 1 : cur;
    else if (f.kind === 'date') v[f.key] = empty ? '2099-12-31' : cur;
    else if (f.kind === 'text') v[f.key] = empty && f.required ? '시험' : flip ? `${cur ?? ''}시험` : cur;
    else if (f.kind === 'pick') v[f.key] = empty ? firstPick(f, ctx) : flip ? firstPick(f, ctx, [cur]) ?? cur : cur;
    else if (f.kind === 'picks') v[f.key] = empty ? [firstPick(f, ctx)].filter(Boolean) : flip ? cur.slice(1) : cur;
  }
  return v;
};
/** 필수로 골라야 하는데 고를 선택지 · 대상이 이 데이터에 없는가. */
const unfillable = (def, ctx) => {
  const v = fill(def, ctx, false);
  return MG.fieldsOf(def, ctx).some((f) => f.required && (!f.showIf || f.showIf(v)) && ['pick', 'picks', 'select', 'multi'].includes(f.kind) && (v[f.key] === null || v[f.key] === undefined || (Array.isArray(v[f.key]) && !v[f.key].length)));
};
const UNCHANGED = '변경된 값이 없어';
const NO_LINE = '결재선이 지정되지 않아';
const FIXED_BUNDLE = '코드에서 고정한 묶음';
// 값을 읽지 못한 항목(그 설치가 알려 주지 않는 값)에는 조작을 적용하지 않는다(제품과 같다)
const UNKNOWN_VALUE = '값을 확인하지 못한 항목';
for (const [id, data] of Object.entries(SETS)) {
  engine(`조작 전수(${id})`, () => {
    const w = m.buildOntology(data, null).world;
    const done = [];
    const skipped = [];
    const failed = [];
    for (const def of MG.OPS) {
      try {
        const ctxOf = (o) => ({ w, target: o, actor: o ? MG.ownerOf(w, o.id) : null });
        const runnable = (x) => MG.applies(def, x) && !def.disabled?.(x) && !def.validate?.(fill(def, x, false), x) && !unfillable(def, x);
        const ctx = (def.types.includes('*') ? [null] : def.types.flatMap((ty) => w.ofType(ty))).map(ctxOf).find(runnable);
        if (!ctx) { skipped.push(def.id); continue; }
        const go = (flip) => MG.runOp(w, def, fill(def, ctx, flip), { target: ctx.target?.id ?? null }, 900, NOW);
        let r = go(false);
        if (!r.ok && r.error.startsWith(UNCHANGED)) r = go(true);
        // 값을 바꿔 넣어도 그대로면 이 데이터에는 바꿀 선택지가 없는 조작이다(양식이 하나뿐인 경우 등)
        if (!r.ok && r.error.startsWith(UNCHANGED)) { skipped.push(def.id); continue; }
        // 결재 필수인데 기본 결재선이 없는 행위는 요청을 받지 않는다(제품과 같다)
        if (!r.ok && r.error.startsWith(NO_LINE)) { skipped.push(`${def.id}(결재선 미지정)`); continue; }
        if (!r.ok && r.error.startsWith(UNKNOWN_VALUE)) { skipped.push(`${def.id}(값 확인 안 됨)`); continue; }
        if (!r.ok) { failed.push(`${def.id} ${r.error}`); continue; }
        // 결재 대기는 문서만 올린 그래프와 승인된 그래프를 모두 본다
        const states = r.change.state === 'pending' ? ['pending', 'approved'] : [r.change.state];
        const broken = states.map((state) => errsOf(m.buildOntology(data, null, [{ ...r.change, state }], Date.parse(NOW)).world)).find(Boolean);
        if (broken) failed.push(`${def.id} ${broken}`);
        else done.push(def.id);
      } catch (e) { failed.push(`${def.id} 예외 ${e.message}`); }
    }
    return [failed.length === 0, `실행 ${done.length} · 건너뜀 ${skipped.length}${skipped.length ? `(${skipped.join(', ')})` : ''}${failed.length ? ` · 실패 ${failed.join(' | ')}` : ''}`];
  });
}
// 완화 단조: 통제를 푸는 조작(판정 스위치 끄기 · 내용 통제 사용 중지 · 묶음 잠금 해제)은 통제 공백 수를 줄이지 않는다.
// 스위치가 꺼진 데이터는 켠 뒤에 끄고, 코드에서 고정한 묶음은 조작 버튼과 상세의 속성 입력 모두 잠금 해제를 거절해야 한다
for (const [id, data] of Object.entries(SETS)) {
  engine(`완화 단조(${id})`, () => {
    const w = m.buildOntology(data, null).world;
    const tp = w.setting('TOOL_PERMISSION');
    // 화면 계약의 스위치 조작은 값 없이 뒤집고, 손 조작(값 변경)은 지금 값의 반대 값을 넣는다
    const flipSwitch = (s) => {
      const op = settingOp(w, tp);
      const now = s.ont().world.get(tp.id);
      const next = String(now?.props.value ?? '') === 'on' ? 'off' : 'on';
      return s.run(op.id, MG.fieldsOf(op, ctxOf(s.ont().world, now)).length ? { value: next } : {}, { target: tp.id });
    };
    // [이름, 준비(없으면 null), 완화 조작]
    const loosen = [
      ...(tp && tp.props.exists !== false ? [['판정 스위치 끄기', (s) => { if (tp.props.value !== 'on') settle(s, flipSwitch(s)); }, flipSwitch]] : []),
      ...w.ofType('ControlPolicy').filter((p) => p.props.exists !== false && p.props.enabled === true).map((p) => [`${p.title} 사용 중지`, null, (s) => s.run('policy.toggle', {}, { target: p.id })]),
      ...w.ofType('ToolBundle').filter((b) => b.props.locked === true).map((b) => [`${b.title} 잠금 해제`, null, (s) => { const r = s.run('tool.bundle.lock', {}, { target: b.id }); return r.ok ? r : s.put(b.id, 'locked', false); }]),
    ];
    const rows = loosen.map(([name, prepare, act]) => {
      const s = desk(data);
      prepare?.(s);
      const before = s.ont().findings.length;
      const r = settle(s, act(s));
      const refused = !r.ok && r.error.startsWith(FIXED_BUNDLE);
      return { name, ok: r.ok || refused, refused, before, after: s.ont().findings.length, error: r.ok ? '' : r.error };
    });
    const bad = rows.filter((r) => !r.ok || r.after < r.before);
    return [bad.length === 0, rows.map((r) => `${r.name} ${r.refused ? '거절(코드 고정)' : r.ok ? `${r.before} → ${r.after}` : r.error}`).join(' · ') || '대상 없음'];
  });
}

engine('판정 연동', () => {
  const s = desk(G, { withProduct: false, strict: [] });
  const w = s.ont().world;
  const judge = (who, agent, bundle) => MODS.toolJudge.judge(s.ont().world, who, agent, bundle);
  // 역할이 있는 사용자 × 에이전트가 쓰는 잠기지 않은 묶음 가운데 역할 허용 밖(5단계)으로 끝나는 첫 조합
  const [p, a, b] = w.ofType('Person').filter((x) => w.out(x.id, 'hasRole').length)
    .flatMap((x) => w.ofType('Agent').flatMap((y) => w.out(y.id, 'callsTool').filter((z) => z.type === 'ToolBundle' && z.props.locked !== true).map((z) => [x, y, z])))
    .find(([x, y, z]) => judge(x.id, y.id, z.id).step === 5);
  const granted = settle(s, s.run('tool.exception.grant', { person: p.id, agent: a.id, bundle: b.id, version: 'v1', until: '2099-12-31', reason: '시험' }, { target: null }));
  const byException = judge(p.id, a.id, b.id);
  settle(s, s.run(REVOKE().id, {}, { target: granted.change.target }));
  settle(s, s.run('tool.role.allow', { bundles: [b.id] }, { target: w.out(p.id, 'hasRole')[0].id }));
  const byRole = judge(p.id, a.id, b.id);
  // 사용자 정책이 없는 사용자에게 사용자 정책을 만들면 그 정책이 지배 군이 된다
  const fresh = w.ofType('Person').find((x) => !w.in(x.id, 'limits').length);
  const group = () => MODS.tokenJudge.judgeToken(s.ont().world, fresh.id, a.id, null).layers[0]?.group;
  const groupBefore = group();
  settle(s, s.run('quota.create', userQuota(fresh.id, 1000), { target: null, actor: fresh.id }));
  return [byException.result === 'pass' && byException.step === 3 && byRole.result === 'pass' && byRole.step === 4 && groupBefore !== 'user' && group() === 'user',
    `워크플로 예외 ${byException.result}/${byException.step} · 역할 허용 ${byRole.result}/${byRole.step} · 지배 군 ${groupBefore} → ${group()}`];
});
engine('적용 순서', () => {
  const s = desk(G, { withProduct: false, strict: [] });
  const act = s.ont().world.action('agent.deploy');
  const r = s.run(REQUIRED().id, {}, { target: act.id });
  const now = s.ont().world.get(act.id).props.required;
  return [act.props.required === true && r.ok && now === false, `기준안 결재 필수 ${act.props.required} → 로컬 변경 뒤 ${now}`];
});
engine('결재선 없는 결재 필수는 요청 거절', () => {
  const s = desk(G);
  const w = s.ont().world;
  const act = w.action('agent.resources');
  if (act.props.required !== true) s.run(REQUIRED().id, {}, { target: act.id });
  if (s.ont().world.out(act.id, 'routesTo').length) s.run('approval.line.clear', {}, { target: act.id });
  const sbx = pickSandbox(s.ont().world);
  const n = s.st.changes.length;
  const byOp = s.run('res.quota', moreQuota(sbx), { target: sbx.id });
  const byProp = s.put(sbx.id, 'quotaMB', moreQuota(sbx).quota);
  return [!byOp.ok && byOp.error.startsWith(NO_LINE) && !byProp.ok && byProp.error.startsWith(NO_LINE) && s.st.changes.length === n, byOp.ok ? '조작 버튼이 적용됨' : byProp.ok ? '속성 입력이 적용됨' : ''];
});
engine('속성 입력과 조작 버튼의 결재 판정 일치', () => {
  // 한도: 속성 입력도 결재 대기가 되고 조작 버튼과 같은 변경(한도 · 개별 한도 · 한도 변경 기록 · 기록 Link)을 만든다
  const s = gatedDesk();
  const sbx = pickSandbox(s.ont().world);
  const kinds = (c) => c.ops.map((x) => (x.op === 'set' ? `set:${x.prop}` : x.op === 'addObject' ? `add:${x.obj.type}` : `${x.op}:${x.link?.type ?? ''}`)).sort().join();
  const byProp = s.put(sbx.id, 'quotaMB', moreQuota(sbx).quota);
  const byOp = MG.runOp(s.ont().world, MG.opById('res.quota'), moreQuota(sbx), { target: sbx.id }, 990, NOW);
  const quotaSame = byProp.ok && byOp.ok && byProp.change.state === 'pending' && byOp.change.state === 'pending' && kinds(byProp.change) === kinds(byOp.change) && byProp.change.action === byOp.change.action;
  // 잠긴 묶음: 코드에서 고정한 묶음은 속성 입력으로도 풀 수 없다
  const t = desk(G);
  const w = t.ont().world;
  const fixed = w.ofType('ToolBundle').find((b) => b.props.key === 'pgmcp' && b.props.locked === true);
  const unlock = fixed ? t.put(fixed.id, 'locked', false) : { ok: false, error: FIXED_BUNDLE };
  // 회수된 예외를 속성 입력으로 되살리면 워크플로 예외 부여 결재를 탄다(행위를 추가한 뒤)
  const act = w.action('toolperm.exception');
  if (act.props.exists === false) t.run('approval.action.add', { line: w.ofType('ApprovalLine')[0].id }, { target: act.id });
  const person = w.ofType('Person').find((x) => x.props.isSuperuser !== true) ?? w.ofType('Person')[0];
  const agent = w.ofType('Agent')[0];
  const bundle = w.ofType('ToolBundle').find((b) => b.props.locked !== true);
  const granted = settle(t, t.run('tool.exception.grant', { person: person.id, agent: agent.id, bundle: bundle.id, version: 'v1', until: '2099-12-31', reason: '시험' }, { target: null, actor: person.id }));
  settle(t, t.run(REVOKE().id, {}, { target: granted.change.target }));
  const revive = t.put(granted.change.target, 'status', 'active');
  const gate = MG.gateOf(t.ont().world, 'toolperm.exception', null);
  const reviveGated = revive.ok && (gate.kind !== 'required' || revive.change.state === 'pending') && revive.change.action === 'toolperm.exception';
  return [quotaSame && !unlock.ok && unlock.error.startsWith(FIXED_BUNDLE) && reviveGated,
    `한도 ${byProp.ok ? byProp.change.state : byProp.error} · 고정 묶음 ${unlock.ok ? '풀림' : '거절'} · 예외 되살리기 ${revive.ok ? revive.change.state : revive.error}`];
});
engine('재요청은 앞 결재 대기를 회수', () => {
  const s = gatedDesk();
  const sbx = pickSandbox(s.ont().world);
  const first = s.run('res.quota', moreQuota(sbx), { target: sbx.id });
  const second = s.run('res.quota', { quota: Number(sbx.props.quotaMB) + 2048 }, { target: sbx.id });
  const states = s.st.changes.filter((c) => c.opId === 'res.quota').map((c) => c.state).join();
  const w = s.ont().world;
  return [first.ok && second.ok && states === 'canceled,pending' && w.get(first.change.doc.obj.id).props.status === 'canceled' && w.get(second.change.doc.obj.id).props.status === 'pending' && !errsOf(w), states];
});
engine('승인한 순서대로 적용', () => {
  // 조작 버튼(용량 변경)과 속성 입력은 조작이 달라 둘 다 결재 대기로 남는다. 나중에 승인한 값이 남아야 한다
  const s = gatedDesk();
  const sbx = pickSandbox(s.ont().world);
  const a = s.run('res.quota', { quota: Number(sbx.props.quotaMB) + 1024 }, { target: sbx.id });
  const b = s.put(sbx.id, 'quotaMB', Number(sbx.props.quotaMB) + 2048);
  s.decide(b.change.doc.obj.id, 'approve');
  s.decide(a.change.doc.obj.id, 'approve');
  const got = s.ont().world.get(sbx.id).props.quotaMB;
  return [a.ok && b.ok && got === Number(sbx.props.quotaMB) + 1024 && !errsOf(s.ont().world), `한도 ${got} MB`];
});
engine('기본 한도 변경이 건별 한도에 반영', () => {
  const s = desk(G);
  const w = s.ont().world;
  const cur = (k) => Number(w.setting(k).props.value);
  const keys = { wsDefault: 'AGENT_RESOURCE_WORKSPACE_DEFAULT_MB', wsMax: 'AGENT_RESOURCE_WORKSPACE_MAX_MB', sbxDefault: 'AGENT_RESOURCE_SANDBOX_DEFAULT_MB', sbxMax: 'AGENT_RESOURCE_SANDBOX_MAX_MB' };
  const next = { wsDefault: cur(keys.wsDefault), wsMax: cur(keys.wsMax), sbxDefault: cur(keys.sbxDefault) + 1024, sbxMax: cur(keys.sbxMax) };
  const kind = MG.resPolicyKind(w);
  const follow = w.ofType('AgentSandbox').filter((x) => x.props.custom !== true && typeof x.props.quotaMB === 'number' && !MG.opById('res.quota').validate({ quota: 1 }, { w, target: x, actor: null }));
  const custom = w.ofType('AgentSandbox').filter((x) => x.props.custom === true);
  const r = settle(s, s.run('res.policy', next, { target: kind.id }));
  const after = s.ont().world;
  const followed = follow.every((x) => after.get(x.id).props.quotaMB === next.sbxDefault);
  const kept = custom.every((x) => after.get(x.id).props.quotaMB === x.props.quotaMB);
  return [r.ok && follow.length > 0 && followed && kept && !errsOf(after), r.ok ? `기본 한도를 따르는 샌드박스 ${follow.length}개 → ${next.sbxDefault} MB · 개별 한도 ${custom.length}개 그대로` : r.error];
});
engine('동기화 문서 승인', () => {
  const s = desk(G);
  const w = s.ont().world;
  const req = w.ofType('ApprovalRequest').find((r) => r.props.status === 'pending' && w.in(r.id, 'recordedAs')[0]?.props.stage === 'pending');
  const target = w.in(req.id, 'recordedAs')[0];
  s.decide(req.id, 'approve');
  const after = s.ont().world;
  const made = s.st.changes[0];
  return [s.st.changes.length === 1 && made.opId === 'request.approve' && after.get(req.id).props.status === 'approved' && after.get(target.id).props.stage === 'deployed' && !errsOf(after), made?.summary ?? ''];
});
engine('화면 계약 조작이 그래프를 바꿈(live)', () => {
  // 효과가 정해진 계약 조작(값 · 새로 · 지우기)은 첫 대상에 실행하면 그래프가 바뀌고 통제 공백이 다시 계산된다
  if (!HAS_CONTRACT) throw new NoContract('계약 조작');
  const data = SETS.live;
  const w = m.buildOntology(data, null).world;
  const defs = MG.OPS.filter((d) => d.contract && d.kind && d.kind !== 'run');
  const changed = [];
  const failed = [];
  for (const def of defs) {
    const ctx = (def.types.includes('*') ? [null] : def.types.flatMap((ty) => w.ofType(ty))).map((o) => ({ w, target: o, actor: null })).find((x) => MG.applies(def, x) && !MG.disabledOf(def, x) && !def.validate?.(fill(def, x, false), x) && !unfillable(def, x));
    if (!ctx) continue;
    let r = MG.runOp(w, def, fill(def, ctx, false), { target: ctx.target?.id ?? null }, 901, NOW);
    if (!r.ok && r.error.startsWith(UNCHANGED)) r = MG.runOp(w, def, fill(def, ctx, true), { target: ctx.target?.id ?? null }, 901, NOW);
    if (!r.ok) { failed.push(`${def.label} ${r.error}`); continue; }
    const after = m.buildOntology(data, null, [{ ...r.change, state: 'direct' }], Date.parse(NOW));
    if (r.change.ops.length && after.world !== w && !errsOf(after.world)) changed.push(def.label); else failed.push(`${def.label} 변경 없음`);
  }
  const all = MG.OPS.filter((d) => d.contract).length;
  return [defs.length > 0 && failed.length === 0, `그래프를 바꾸는 계약 조작 ${defs.length}/${all} · 실행해 바뀜 ${changed.length}${failed.length ? ` · 실패 ${failed.join(' | ')}` : ''}`];
});
engine('설치가 준 설정 선택지 · 단위로 값 입력', () => {
  const w0 = m.buildOntology(G, null).world;
  // 선택지가 아직 없는 설정(제품 사실이 값 이름표를 붙인 설정은 빼고)
  const o = w0.ofType('Setting').find((x) => x.props.exists !== false && !(Array.isArray(x.props.optionValues) && x.props.optionValues.length) && !MG.opsFor(w0, x.id).some((d) => d.contract));
  const edits = [{ obj: o.id, prop: 'optionValues', value: ['a', 'b'] }, { obj: o.id, prop: 'optionLabels', value: ['가', '나'] }];
  const w = m.buildOntology(G, null, edits).world;
  const def = MG.opsFor(w, o.id).find((d) => d.sets === 'value');
  const f = MG.fieldsOf(def, { w, target: w.get(o.id), actor: null })[0];
  const unit = m.buildOntology(G, null, [{ obj: o.id, prop: 'unit', value: '일' }, { obj: o.id, prop: 'value', value: '30' }]).world;
  const g = MG.fieldsOf(def, { w: unit, target: unit.get(o.id), actor: null })[0];
  const plain = MG.fieldsOf(def, { w: w0, target: o, actor: null })[0];
  return [f.kind === 'select' && MG.optionsFor(f, { w, target: null, actor: null }).b === '나' && g.kind === 'number' && g.unit === '일' && plain.kind === 'text', `${o.title}: 선택지 ${f.kind} · 단위 ${g.kind}(${g.unit}) · 없으면 ${plain.kind}`];
});
engine('결재 대상 확인 안 됨', () => {
  // 대상에 걸린 결재 행위가 여럿이고 하는 일 낱말로 가르지 못하면 지어 내지 않고 확인 안 됨(결재 없이 적용, 후보를 남긴다)
  const s = desk(G);
  const w = s.ont().world;
  const def = MG.opById('agent.scope');
  const agent = w.ofType('Agent').find((a) => w.out(a.id, 'gatedBy').length >= 2 && MG.applies(def, ctxOf(w, a)));
  const r = s.run('agent.scope', fill(def, ctxOf(w, agent), true), { target: agent.id });
  return [r.ok && r.change.state === 'direct' && !r.change.action && (r.change.gateUnknown ?? []).length >= 2, r.ok ? `후보 ${(r.change.gateUnknown ?? []).join(', ')}` : r.error];
});
engine('배포 설정 값은 설치가 준 값만', () => {
  const w0 = m.buildOntology(G, null).world;
  const kind = MG.resPolicyKind(w0);
  const def = MG.opById('res.policy.reset');
  const without = MG.disabledOf(def, ctxOf(w0, kind));
  const keys = ['AGENT_RESOURCE_WORKSPACE_DEFAULT_MB', 'AGENT_RESOURCE_WORKSPACE_MAX_MB', 'AGENT_RESOURCE_SANDBOX_DEFAULT_MB', 'AGENT_RESOURCE_SANDBOX_MAX_MB'];
  const edits = keys.map((k, i) => ({ obj: w0.setting(k).id, prop: 'deployValue', value: String(1024 * (i + 1)) }));
  const w = m.buildOntology(G, null, edits).world;
  const r = MG.runOp(w, def, {}, { target: kind.id }, 902, NOW);
  const set = r.ok ? r.change.ops.filter((x) => x.op === 'set' && x.prop === 'value').map((x) => x.value) : [];
  return [!!without && r.ok && set.includes('1024'), `배포 값 없음: ${without ?? '허용됨'} · 있음: ${set.join(', ')}`];
});
const A = await server.ssrLoadModule('/src/adapters/xgenAdmin.ts');
const EV = await server.ssrLoadModule('/src/model/evidence.ts');
const SE = await server.ssrLoadModule('/src/model/search.ts');
const SC = await server.ssrLoadModule('/src/model/schema.ts');
engine('관측값은 통제 변경이 아님', () => {
  // 재시작 수(관측값)만 바뀐 판은 변경 이력에 없고, 설정 값이 바뀐 판은 남는다
  const obs = (t, k) => !!SC.OT[t]?.props.find((p) => p.key === k)?.observed;
  const wl = { id: 'wl-x', type: 'Workload', title: 'x', props: { restarts: 1 } };
  const st = { id: 'set-x', type: 'Setting', title: 'y', props: { key: 'Y', value: 'a' } };
  const prev = { objects: [wl, st], links: [] };
  const onlyObs = A.diffSnapshots(prev, { objects: [{ ...wl, props: { restarts: 9 } }, st], links: [] }, NOW, [], [], obs);
  const gov = A.diffSnapshots(prev, { objects: [wl, { ...st, props: { key: 'Y', value: 'b' } }], links: [] }, NOW, [], [], obs);
  return [A.isEmptyChange(onlyObs) && gov.changed.length === 1, `관측값만: ${onlyObs.changed.length}건 · 설정 값: ${gov.changed.length}건`];
});
engine('근거 글 읽기', () => {
  // 저장소 표시가 없는 조각은 앞 표시를 잇고, @커밋이 없으면 사실 판 커밋
  const refs = EV.parseEvidence('SBX app/a.py:1-3,9 · b.py:5 · WF@abc1234 x/y.py:7', { SBX: 'sbx', WF: 'wf' }, { sbx: 'c0ffee1', wf: 'dead123' });
  const keys = refs.map((r) => r.key);
  return [keys.join('|') === 'sbx@c0ffee1:app/a.py:1-3,9|sbx@c0ffee1:b.py:5|wf@abc1234:x/y.py:7', keys.join(' · ')];
});
engine('항목 상태를 물으면 지금 값으로 답함', () => {
  const o = m.buildOntology(G, null);
  const w = o.world;
  const set = w.ofType('Setting').find((x) => x.props.readFrom !== 'code' && typeof x.props.value === 'string' && x.props.value && x.title.length >= 4);
  const a = SE.ask(w, o.findings, `${set.title} 지금 어떤 상태야?`);
  return [!!a && a.nodes?.[0] === set.id && /지금 「/.test(a.text), a ? a.text : '답 없음'];
});
engine('보완 항목 · 통제 공백 어느 말로 물어도 같은 항목을 고르고, 답은 보완 항목으로 말함', () => {
  // 화면 말 「보완 항목」과 예전 말 「통제 공백」을 같은 질문으로 읽는다. 이름 · 값은 모두 지어낸 것이다
  const ag = (id, title) => ({ id, type: 'Agent', title, props: {} });
  const w = new World([ag('ag-1', '보고서 도우미'), ag('ag-2', '일정 비서')], []);
  const gap = { id: 'g1', rule: 'r', title: '결재 없이 공유된 에이전트', severity: 'high', kind: 'setting', category: 'approval', affected: ['ag-1'], anchor: 'ag-1', detail: '', fix: '', where: '' };
  const rows = (q) => (SE.ask(w, [gap], q)?.rows ?? []).map((r) => r.id).join(',');
  const said = (q) => SE.ask(w, [gap], q)?.text ?? '';
  const one = '「보고서 도우미」의 보완 항목은 1건입니다.';
  const ok = rows('보완 항목이 있는 에이전트') === 'ag-1' && rows('통제 공백이 있는 에이전트') === 'ag-1' && rows('보완 항목이 없는 에이전트') === 'ag-2'
    && said('보고서 도우미 보완 항목') === one && said('보고서 도우미의 통제 공백') === one;
  return [ok, `새 말 ${rows('보완 항목이 있는 에이전트') || '없음'} · 예전 말 ${rows('통제 공백이 있는 에이전트') || '없음'} · 답 ${said('보고서 도우미의 통제 공백') || '없음'}`];
});
const VP = await server.ssrLoadModule('/src/model/viewpoint.ts');
engine('역할(담당자)로 보기: 범위 안 항목 · 맡는 관리설정 화면 · 설치 전체 판정의 보완 항목만', () => {
  // 담당자마다 자른 온톨로지가 범위 밖 항목 · 끊긴 연결 · 범위 밖 대상을 가리키는 공백 · 다시 판정한 공백 · 맡지 않는 화면 · 사용자 화면을 갖지 않는다(설치 판 · 예시 판 모두)
  // 그리고 통제 공백은 하나도 빠짐없이 어느 담당자에게든 든다(전체에서만 보이는 공백이 없다)
  const bad = [];
  let n = 0;
  for (const [name, d] of Object.entries(SETS)) {
    const o = m.buildOntology(d, null);
    const full = new Set(o.findings.map((f) => f.id));
    const seen = new Set();
    for (const p of VP.VIEWPOINTS) {
      n++;
      const v = m.scopeOntology(o, p.id);
      v.findings.forEach((f) => seen.add(f.id));
      const ids = new Set(v.scope?.ids ?? []);
      const w = v.world;
      const menus = new Set(VP.viewpointMenus(p, o.data.menus).map((x) => x.menu));
      if (v.scope?.view !== p.id || w.objects.some((x) => !ids.has(x.id))) bad.push(`${p.label}: 범위 밖 항목`);
      if (w.links.some((x) => !w.has(x.from) || !w.has(x.to))) bad.push(`${p.label}: 끊긴 연결`);
      if (v.findings.some((f) => !full.has(f.id) || (f.anchor && !w.has(f.anchor)) || f.affected.some((a) => !w.has(a)))) bad.push(`${p.label}: 보완 항목이 범위 밖을 가리킴`);
      if (v.data.menus.some((x) => !menus.has(x.menu) || x.scope === 'main')) bad.push(`${p.label}: 맡지 않는 화면`);
    }
    const miss = o.findings.filter((f) => !seen.has(f.id));
    if (miss.length) bad.push(`${name}: 어느 담당자에도 없는 보완 항목 ${miss.length}(${miss[0].title})`);
  }
  return [n > 0 && bad.length === 0, `담당자 ${VP.VIEWPOINTS.length} × 판 3${bad.length ? ` · ${bad.slice(0, 3).join(' | ')}` : ''}`];
});
const FP = await server.ssrLoadModule('/src/model/fixPlan.ts');
const R = await server.ssrLoadModule('/src/model/rules.ts');
engine('조치 계획: 보완 항목을 실제로 해소하고 · 지우지 않고 · 같은 규칙의 다른 보완 항목을 키우지 않음', () => {
  // 판마다 「설정으로 해결」 공백의 조치 계획을 찾아, 실어 보내는 꼴로 바꾼 뒤 처음 그래프에 다시 돌려 본다
  const bad = [];
  const cover = [];
  for (const [name, d] of Object.entries(SETS)) {
    const o = m.buildOntology(d, null);
    const fs = o.findings.filter((f) => f.kind === 'setting').slice(0, 40);
    let found = 0;
    for (const f of fs) {
      const p = FP.planFor(o.world, f, 300);
      if (!p) continue;
      found++;
      const back = FP.replayPlan(o.world, f, FP.shipPlan(p));
      if (!back) { bad.push(`${name}: 다시 돌리면 해소 안 됨 ${f.title}`); continue; }
      if (p.steps.some((s) => MG.opById(s.op)?.kind === 'delete')) bad.push(`${name}: 지우기 조작 ${f.title}`);
      // 같은 규칙의 다른 공백이 커지지 않는다
      let w = o.world;
      for (const s of p.steps) { const r = MG.runOp(w, MG.opById(s.op), s.values, { target: s.target }, 990000, '2026-01-01T00:00:00Z'); if (r.ok) { const a = applyOps(w.objects, w.links, r.change.ops); w = new World(a.objects, a.links); } }
      const rule = R.RULES.find((x) => x.id === f.rule);
      const before = new Map(rule.run(o.world).map((g) => [g.id, g.affected.length]));
      rule.run(w).forEach((g) => { if (g.id === f.id || !before.has(g.id) || g.affected.length > before.get(g.id)) bad.push(`${name}: 같은 규칙 보완 항목이 남거나 커짐 ${g.title}`); });
    }
    cover.push(`${name} ${found}/${fs.length}`);
  }
  return [bad.length === 0, `설정으로 해결 보완 항목의 계획 ${cover.join(' · ')}${bad.length ? ` · ${bad.slice(0, 3).join(' | ')}` : ''}`];
});
engine('설정 카탈로그 저장 조작은 그 설정을 보이는 화면 것만', () => {
  // 원본의 줄 전부를 쓰는 저장 조작(by pool)이 다른 화면의 설정에 붙으면, 그 화면 이름으로 결재 · 대응 메뉴가 잘못 남는다
  const o = m.buildOntology(SETS.live, null);
  const bad = o.world.ofType('Setting').flatMap((s) => MG.opsFor(o.world, s.id).filter((d) => d.contract?.by === 'pool' && d.tab !== s.props.menu).map((d) => `${s.title} → ${d.tab}`));
  const pooled = MG.OPS.filter((d) => d.contract?.by === 'pool').length;
  if (!pooled) throw new NoContract('원본의 줄 전부를 쓰는 설정 저장 조작이 없는 판');
  return [bad.length === 0, `줄 전부 저장 조작 ${pooled}개${bad.length ? ` · 다른 화면 설정에 붙음 ${bad.length}(${bad.slice(0, 2).join(' | ')})` : ''}`];
});
const propsOf = (w, change) => new World(w.objects.map((x) => (change[x.id] ? { ...x, props: { ...x.props, ...change[x.id] } } : x)), w.links);
engine('못 읽은 항목은 그 항목만 모름: 항목마다 판정하는 규칙이 읽은 항목의 보완 항목을 숨기지 않음', () => {
  // 상관없는 설정 하나를 못 읽어도 실패한 경우 통과 공백은 그대로, 공백을 낼 설정을 모두 못 읽으면 그 규칙은 판정 못 함(없다고 통과로 보지 않는다)
  const o = m.buildOntology(G, null);
  const hits = o.findings.filter((f) => f.rule === 'fail-open');
  const other = o.world.objects.find((x) => x.type === 'Setting' && x.props.failOpen !== true && !hits.some((f) => f.anchor === x.id));
  const a = R.judge(propsOf(o.world, { [other.id]: { unread: true } }));
  const b = R.judge(propsOf(o.world, Object.fromEntries(hits.map((f) => [f.anchor, { unread: true }]))));
  const kept = hits.length > 0 && hits.every((f) => a.findings.some((g) => g.id === f.id)) && !a.unjudged.some((u) => u.rule === 'fail-open');
  const held = !b.findings.some((f) => f.rule === 'fail-open') && b.unjudged.some((u) => u.rule === 'fail-open');
  return [kept && held, `실패한 경우 통과 보완 항목 ${hits.length}개 · 다른 설정을 못 읽어도 ${kept ? '그대로' : '숨음'} · 보완 항목 낼 설정을 모두 못 읽으면 ${held ? '판정 못 함' : '잘못 판정'}`];
});
engine('일하는 곳을 못 읽은 에이전트는 없는 값으로 보지 않고, 에이전트 컴퓨터 에이전트는 기존 샌드박스에 닿는 길과 정책 값으로 판정', () => {
  const o = m.buildOntology(G, null);
  const ag = o.world.ofType('Agent');
  const rules = ['sandbox-egress', 'unjudged-db', 'vm-egress'];
  const all = (props) => R.judge(propsOf(o.world, Object.fromEntries(ag.map((a) => [a.id, props]))));
  const hits = (j) => j.findings.filter((f) => rules.includes(f.rule)).map((f) => f.id);
  const base = hits(R.judge(o.world));
  // 못 읽음: 샌드박스 두 규칙은 판정 불가이고 까닭은 모두 partial:(화면이 「이 설치에 없는」으로 말하지 않는다)
  const none = all({ workPlace: undefined });
  const un = none.unjudged.filter((u) => rules.includes(u.rule));
  const unread = un.length === 2 && un.every((u) => u.rule !== 'vm-egress' && (u.missing ?? []).length > 0 && u.missing.every((k) => k.startsWith('partial:')));
  // 모두 에이전트 컴퓨터 · 전체 허용: 배포 대화는 기존 샌드박스라 그 공백이 남고, 전체 허용 공백이 더해진다
  const open = hits(all({ workPlace: 'vm', egressMode: 'open', egressPublic: true }));
  const kept = base.length > 0 && base.every((id) => open.includes(id)) && open.includes('vm-egress-public');
  // 정책 값을 못 읽은 에이전트 컴퓨터 에이전트: 샌드박스 공백이 있어도 에이전트 컴퓨터 규칙은 따로 판정 불가(partial:)
  const vmUnread = all({ workPlace: 'vm', egressMode: 'legacy', egressPublic: undefined }).unjudged.find((u) => u.rule === 'vm-egress');
  const held = !!vmUnread && (vmUnread.missing ?? []).length > 0 && vmUnread.missing.every((k) => k.startsWith('partial:'));
  // 모두 에이전트 컴퓨터 · 부분 허용 · 배포 안 됨: 기존 샌드박스에 닿는 길이 없어 세 규칙 모두 닫힘(판정 불가도 아님)
  const shut = all({ workPlace: 'vm', egressMode: 'allowlist', egressPublic: false, stage: 'idle' });
  const closed = hits(shut).length === 0 && !shut.unjudged.some((u) => rules.includes(u.rule));
  return [unread && kept && held && closed, `못 읽음 ${unread ? 'partial 로 판정 불가' : `잘못(${un.map((u) => `${u.rule}:${(u.missing ?? []).join('|')}`).join(', ')})`} · 전체 허용 ${kept ? '샌드박스 보완 항목 유지 + 전체 허용 보완 항목' : `잘못(${open.join(', ')})`} · 정책 못 읽음 ${held ? 'partial 로 판정 불가' : '잘못'} · 부분 허용 ${closed ? '해소' : `잘못(${hits(shut).join(', ')})`}`];
});
engine('조회 · 답변 범위 제한은 판정 모델의 값으로: 제한 없음만 보완 항목이고, 판정하지 못한 에이전트는 그 에이전트만 모름', () => {
  const o = m.buildOntology(G, null);
  const dep = o.world.ofType('Agent').filter((a) => a.props.stage === 'deployed');
  const set = (fn) => R.judge(propsOf(o.world, Object.fromEntries(dep.map((a, i) => [a.id, fn(i)]))));
  const find = (j) => j.findings.find((f) => f.rule === 'prompt-scope');
  const held = (j) => j.unjudged.find((u) => u.rule === 'prompt-scope');
  const by = { promptScopeBy: 'judge-model', promptScopeAt: '2026-01-15' };
  // 판정이 없는 설치(판정 단계를 돌리지 않음)는 통과로 보지 않고 판정 불가
  const none = set(() => ({ promptScope: undefined }));
  const unread = !find(none) && (held(none)?.missing ?? []).includes('partial:에이전트별 시스템 프롬프트 판정');
  const all = set(() => ({ promptScope: 'limited', ...by }));
  const closed = !find(all) && !held(all);
  // 첫 에이전트만 제한 없음, 둘째는 판정 불가: 제한 없음만 걸고 설명에 판정 모델 · 판정일과 뺀 수를 적는다
  const f = find(set((i) => ({ promptScope: i === 0 ? 'open' : i === 1 ? 'unclear' : 'limited', ...by })));
  const hit = !!f && f.affected.length === 1 && f.affected[0] === dep[0].id && f.detail.includes('판정 모델 judge-model · 판정일 2026-01-15') && f.detail.includes('1개는 빼고');
  // 수집한 판정 파일(prompt-judge.json)에서 값 · 근거 · 판정 모델 · 판정일을 옮기고, 판정하지 못한 에이전트는 판정 불가와 그 까닭
  const def = () => ({ content: { nodes: [{ id: 'n1', data: { id: 'agents/geny', nodeName: 'Geny', parameters: [] } }], edges: [] } });
  const raw = {
    readAt: '2026-01-15T10:30:00+09:00', base: '',
    data: {
      agents: { workflows: [{ workflow_id: 'a1', workflow_name: '데모 일', user_id: 1, deployment_stage: 'deployed' }, { workflow_id: 'a2', workflow_name: '데모 둘', user_id: 1, deployment_stage: 'deployed' }] },
      users: { users: [{ id: 1, username: 'demo', status: '1', roles: [] }] },
      definitions: { a1: def(), a2: def() },
    },
    status: { agents: 200, users: 200, definitions: 200 },
    promptJudge: { agents: { a1: { verdict: 'open', reason: '홍길동 담당 업무만 정했습니다.', model: 'judge-model', at: '2026-01-15T10:00:00+09:00' }, a2: { unread: '에이전트 정의를 읽지 못했습니다.' } } },
  };
  const c = A.fromAdminApis(raw, { mask: true, agentName: (s) => s.replace('홍길동', '이순신') });
  const a1 = c.objects.find((x) => x.id === 'wf-a1')?.props ?? {};
  const a2 = c.objects.find((x) => x.id === 'wf-a2')?.props ?? {};
  const moved = a1.promptScope === 'open' && a1.promptScopeWhy === '이순신 담당 업무만 정했습니다.' && a1.promptScopeBy === 'judge-model' && a1.promptScopeAt === '2026-01-15'
    && a2.promptScope === 'unclear' && a2.promptScopeWhy === '에이전트 정의를 읽지 못했습니다.' && a2.promptScopeBy === undefined;
  return [dep.length >= 2 && unread && closed && hit && moved,
    `판정 없음 ${unread ? '판정 불가' : '잘못'} · 모두 제한함 ${closed ? '해소' : '잘못'} · 제한 없음 하나 ${hit ? '그 에이전트만 · 판정 모델 · 판정일 · 뺀 수' : `잘못(${f?.affected.join(',')} ${f?.detail})`} · 판정 파일 ${moved ? '옮김(근거는 이름 바꾸기 거침)' : `잘못(${JSON.stringify([a1, a2])})`}`];
});
engine('한도 0 인 정책의 설명은 그 판의 제품 동작(사용량 한도 자원의 사실)을 따름', () => {
  const o = m.buildOntology(G, null);
  const p = o.world.objects.find((x) => x.type === 'TokenQuotaPolicy' && x.props.active === true);
  const quota = o.world.objects.find((x) => x.type === 'ResourceKind' && x.props.key === 'quota');
  const zero = (fact) => R.judge(propsOf(o.world, { [p.id]: { tokenLimit: 0 }, [quota.id]: { zeroLimit: fact } })).findings.find((f) => f.id === `token-zero-limit:${p.id}`);
  const stop = zero('unavailable'), skip = zero('skip');
  return [!!stop && !!skip && /판정 불가/.test(stop.detail) && /건너뜁니다/.test(skip.detail), `판정 불가 판: ${stop?.detail.slice(0, 24) ?? '보완 항목 없음'} · 건너뛰는 판: ${skip?.detail.slice(0, 24) ?? '보완 항목 없음'}`];
});
engine('일부만 읽은 원본: 그 종류 · 연결을 골라 읽은 규칙만 「일부만 읽음」을 달고, 보완 항목이 없으면 판정 불가', () => {
  const o = m.buildOntology(G, null);
  const marked = (type) => new World(o.world.objects.map((x) => (x.type === type ? { ...x, props: { ...x.props, partialRead: true } } : x)), o.world.links);
  // 사용자 원본을 일부만 읽었다고 둔다: 사용자를 훑는 규칙은 공백에 그 종류를 적거나(읽은 것만으로 판정) 공백이 없으면 판정 불가
  const j = R.judge(marked('Person'));
  const noted = j.findings.filter((f) => f.partial?.includes('Person')).length;
  const held = j.unjudged.filter((u) => u.missing?.includes('partial:Person')).length;
  // 표시가 없으면 같은 그래프에서 아무 공백도 일부만 읽었다고 적지 않는다
  const clean = !R.judge(o.world).findings.some((f) => f.partial?.length);
  // 연결: 그 연결 종류를 골라 읽은 경우만 남기고, 연결 전부를 훑는 것(종류 없이)은 남기지 않는다
  const l0 = o.world.links[0];
  const lw = new World(o.world.objects, o.world.links.map((x) => (x === l0 ? { ...x, partial: true } : x)));
  const picked = lw.track(() => lw.out(l0.from, l0.type)).missing.includes(`partial:${l0.type}`);
  const swept = !lw.track(() => lw.out(l0.from)).missing.some((k) => k.startsWith('partial:'));
  // 대상 목록만 모으는 읽기(DB 연결을 공백 대상에 붙이기)는 판정에 쓰지 않아 남기지 않는다
  const corp = R.judge(marked('DbConnection')).findings.find((f) => f.id === 'sandbox-corpdb:sbx');
  const listed = !!corp && corp.affected.some((id) => o.world.get(id)?.type === 'DbConnection') && !(corp.partial ?? []).includes('DbConnection');
  // 화면 말: 항목 종류 · 연결 종류 이름으로 적는다(규칙이 남긴 원본 이름은 그대로)
  const note = R.partialNoteOf({ partial: ['logs', 'ToolDecision', '네트워크 정책'] });
  const named = note === `일부만 읽음(${SC.LT.logs.label}, ${SC.OT.ToolDecision.label}, 네트워크 정책)`;
  return [noted + held > 0 && clean && picked && swept && listed && named,
    `사용자 일부만 읽음: 보완 항목에 적음 ${noted} · 판정 불가 ${held} · 표시 없으면 ${clean ? '없음' : '잘못 적음'} · 연결 ${picked && swept ? '고른 종류만' : '잘못'} · DB 연결 대상 목록 ${listed ? '판정에 안 씀' : '잘못'} · ${note}`];
});
engine('일부만 읽은 원본은 그 원본이 만드는 항목 · 연결 종류에만 달고, 값만 보태는 원본(에이전트 컴퓨터 목록)은 달지 않음', () => {
  // 도구 권한 기록(판정 기록 · 그 연결을 만드는 원본)과 에이전트 컴퓨터 목록(에이전트에 일하는 곳 값만 보탬)을 일부만 읽은 설치. 이름 · 값은 지어낸 것이다
  const def = () => ({ content: { nodes: [{ id: 'n1', data: { id: 'agents/geny', nodeName: 'Geny', parameters: [{ id: 'provider', value: 'demo' }] } }], edges: [] } });
  const raw = {
    readAt: '2026-01-15T10:30:00+09:00', base: '',
    data: {
      agents: { workflows: [{ workflow_id: 'a1', workflow_name: '데모 일', user_id: 1, deployment_stage: 'deployed' }, { workflow_id: 'a2', workflow_name: '데모 둘', user_id: 1, deployment_stage: 'deployed' }] },
      users: { users: [{ id: 1, username: 'demo', status: '1', roles: [] }] },
      definitions: { a1: def(), a2: def() },
      toolPermOverview: { kinds: [{ id: 'web', name: '웹 검색' }], roles: [] },
      toolPermLogs: { logs: [{ id: 1, workflow_id: 'a1', kind: 'web', decision: 'pass' }], total: 5 },
      genyVmAgents: { items: [{ workflow_id: 'a1', use: 'sandbox', network: { mode: 'legacy' } }, { workflow_id: 'a2', use: 'vm', network: { mode: 'allowlist' } }], total: 9 },
    },
    status: { agents: 200, users: 200, definitions: 200, toolPermOverview: 200, toolPermLogs: 200, genyVmAgents: 200 },
    partial: { toolPermLogs: { kept: 1, total: 5 }, genyVmAgents: { kept: 2, total: 9 } },
  };
  const opt = { mask: false };
  const c = A.fromAdminApis(raw, opt);
  const pm = A.partialMarks(c, Object.keys(raw.partial), (k) => A.fromAdminApis({ ...raw, data: { ...raw.data, [k]: undefined } }, opt));
  pm.mark();
  const of = (t) => c.objects.filter((x) => x.type === t);
  const td = of('ToolDecision').length > 0 && of('ToolDecision').every((x) => x.props.partialRead === true);
  const agents = of('Agent').length === 2 && of('Agent').every((x) => x.props.partialRead === undefined);
  // 그 원본에서만 생기는 연결(도구 권한 설정 → 판정 기록)에 달고, 그 원본이 만들지 않는 연결에는 달지 않는다
  const logs = c.links.some((x) => x.type === 'logs' && x.partial) && c.links.some((x) => !x.partial);
  const madeBy = pm.madeBy.get('toolPermLogs')?.[0] === 'ToolDecision' && pm.madeBy.get('genyVmAgents')?.length === 0;
  const j = R.judge(new World(c.objects, c.links));
  const noAgent = ![...j.findings.flatMap((f) => f.partial ?? []), ...j.unjudged.flatMap((u) => u.missing ?? [])].includes('partial:Agent') && !j.findings.some((f) => f.partial?.includes('Agent'));
  // 일부만 읽음은 관측값이다(물려받은 속성): 전체 수가 늘거나 풀려도 통제 변경 이력에 세지 않는다(build-live 의 observed)
  const observed = SC.inheritedProps('ToolDecision').some((x) => x.prop.key === 'partialRead' && x.prop.observed === true);
  return [td && agents && logs && madeBy && noAgent && observed,
    `판정 기록 ${td ? '표시' : '잘못'} · 에이전트 ${agents ? '그대로' : '잘못 표시'} · 연결 ${logs ? '그 원본 것만' : '잘못'} · 원본 종류 ${madeBy ? 'toolPermLogs → 판정 기록, 에이전트 컴퓨터 목록 → 없음' : '잘못'} · 에이전트 일부만 읽음 ${noAgent ? '없음' : '잘못'} · 관측값 ${observed ? '예' : '아니요'}`];
});
engine('엔진은 정의의 노드로 정함: Geny 런타임 사실 · 자원은 Geny 에만, 캔버스 노드의 안전 필터는 캔버스 에이전트에 닿음', () => {
  // 이름 · 값은 지어낸 것이다. 정의는 수집기(sync-xgen.py definition)가 남기는 모양(노드 fn · params)
  const node = (fn, params) => ({ id: fn, fn, name: fn, params: { plain_secrets: [], ...params } });
  const def = (...nodes) => ({ nodes, edges: [], kept: ['provider', 'use_guarder'] });
  const wf = (id, stage, more = {}) => ({ workflow_id: id, workflow_name: `데모 ${id}`, user_id: 1, deployment_stage: stage, is_deployed: stage === 'deployed', ...more });
  const model = { provider: 'openai', openai_model: 'demo-model' };
  const raw = (guard, branches) => ({
    readAt: '2026-01-15T10:30:00+09:00', base: '', branches,
    data: {
      agents: { workflows: [
        wf('g1', 'deployed', { has_agent_geny: true }), wf('c1', 'deployed', { has_agent_geny: false }), wf('c2', 'deployed', { has_agent_geny: false }),
        wf('c3', 'deployed', { has_agent_geny: false }), wf('c4', 'deployed', { has_agent_geny: false }), wf('d1', 'idle', { has_agent_geny: false }), wf('d2', 'idle', { has_agent_geny: true }), wf('d3', 'idle'),
      ] },
      users: { users: [{ id: 1, username: 'demo', status: '1', roles: [] }] },
      config: { persistent_summary: { configs: [{ env_name: 'GUARDER_PROVIDER', current_value: guard }] } },
      definitions: {
        g1: def(node('agents/geny', { ...model, enable_memory: true })),
        c1: def(node('agents/xgen', { ...model, use_guarder: false }), node('api_loader/APICallingTool', { tool_id: 'demo' })),
        // 칸을 저장하지 않은 노드는 노드 기본값(꺼짐)으로 실행된다
        c2: def(node('agents/xgen_react', { ...model, use_guarder: true }), node('agents/xgen', model)),
        c4: def(node('agents/xgen', { ...model, use_guarder: true })),
        // 안전 필터 칸을 남기지 않던 수집본(kept 없음): 값을 모른다
        c3: { nodes: [node('agents/xgen', model)], edges: [] },
      },
    },
    status: { agents: 200, users: 200, config: 200, definitions: 200 },
  });
  const onBasis = { default: { branch: 'develop' } };
  const opt = { mask: false };
  const c = A.fromAdminApis(raw('qwen3guard', onBasis), opt);
  const get = (id) => c.objects.find((x) => x.id === id);
  const has = (type, from, to) => c.links.some((x) => x.type === type && x.from === from && x.to === to);
  const out = (from, type) => c.links.filter((x) => x.from === from && x.type === type).map((x) => x.to);
  const engines = ['g1', 'c1', 'c2', 'c3', 'c4'].map((k) => get(`wf-${k}`)?.props.engine).join(',') === 'geny,canvas,canvas,canvas,canvas';
  // Geny 런타임(샌드박스 실행 · 기본 도구 · 작업 공간 · 기억 · 고정 여부 조회 실패)은 Geny 에만
  const geny = has('runsIn', 'wf-g1', 'sbx') && out('wf-g1', 'callsTool').some((t) => t.startsWith('gt-')) && !!get('ws-g1') && !!get('mem-g1') && has('configures', 'set-frozenfail', 'wf-g1');
  const canvas = ['c1', 'c2', 'c3', 'c4'].every((k) => !out(`wf-${k}`, 'runsIn').length && !out(`wf-${k}`, 'callsTool').some((t) => t.startsWith('gt-'))
    && !get(`ws-${k}`) && !get(`sbx-${k}`) && !has('configures', 'set-frozenfail', `wf-${k}`));
  // 엔진과 상관없는 통제(배포 발행본 · 개인정보 · 모델)는 둘 다 받는다
  const common = ['g1', 'c1'].every((k) => has('configures', 'set-deployfb', `wf-${k}`) && has('appliesTo', 'cp-pii', `wf-${k}`) && out(`wf-${k}`, 'uses').some((t) => t.startsWith('llm-')));
  const guarder = get('wf-c1').props.guarder === false && get('wf-c2').props.guarder === false && get('wf-c3').props.guarder === undefined && get('wf-c4').props.guarder === true
    && ['c1', 'c2', 'c3', 'c4'].every((k) => has('configures', 'set-canvasguard', `wf-${k}`)) && !has('configures', 'set-canvasguard', 'wf-g1');
  const rule = (r) => { const j = R.judge(new World(r.objects, r.links)); return { f: j.findings.find((f) => f.rule === 'guarder-canvas'), u: j.unjudged.find((u) => u.rule === 'guarder-canvas') }; };
  const on = rule(c);
  const fired = !!on.f && on.f.affected.join(',') === 'wf-c1,wf-c2';
  // 가드레일이 꺼진 설치는 규칙 guarder 가 보고, 제품 판을 확인하지 못한 설치(노드 값을 쓰지 않는 판일 수 있음)는 노드 값을 쓰지 않는다
  const off = rule(A.fromAdminApis(raw('none', onBasis), opt));
  const uc = A.fromAdminApis(raw('qwen3guard', null), opt);
  const unv = rule(uc);
  const quiet = !off.f && !off.u && !unv.f && !unv.u && uc.objects.every((x) => x.props.guarder === undefined);
  // 강화 「내용 통제 확대」가 노드의 안전 필터를 켠다
  const patched = c.baseline.patches.some((p) => p.op === 'set' && p.obj === 'wf-c1' && p.prop === 'guarder' && p.value === true && p.option === 'content');
  const u = get('u-1')?.props ?? {};
  const drafts = u.draftGeny === 1 && u.draftCanvas === 1 && u.draftUnknown === 1;
  return [engines && geny && canvas && common && guarder && fired && quiet && patched && drafts,
    `엔진 ${engines ? '노드대로' : '잘못'} · Geny 런타임 ${geny ? 'Geny 에' : '빠짐'} · 캔버스 ${canvas ? 'Geny 런타임 없음' : '잘못 붙음'} · 공통 통제 ${common ? '둘 다' : '잘못'} · 안전 필터 ${guarder ? '노드 값대로' : '잘못'} · 규칙 ${fired ? '끈 노드만' : `잘못(${on.f?.affected.join(',') ?? '없음'})`} · 꺼짐 · 판 미확인 ${quiet ? '보완 항목 없음 · 노드 값 안 씀' : '잘못'} · 강화 ${patched ? '켬' : '없음'} · 작업 중 ${drafts ? '엔진별' : JSON.stringify([u.draftGeny, u.draftCanvas, u.draftUnknown])}`];
});
engine('종류를 가리키는 말은 스키마의 이름과 id 뿐: 손으로 만든 별칭 표가 없고 종류 찾기는 그대로', () => {
  const o = m.buildOntology(G, null);
  const n = o.world.ofType('DbConnection').length;
  const all = (q) => { const a = SE.ask(o.world, o.findings, q); return !!a && a.rows.length === n && a.rows.every((r) => o.world.get(r.id)?.type === 'DbConnection'); };
  // 별칭으로만 부르던 말(「디비」)은 종류로 읽지 않는다(그 말로 찾을 종류는 대화 모델이 종류 이름 · 설명을 보고 정한다)
  const alias = SE.ask(o.world, o.findings, '디비 목록');
  const gone = SC.TYPE_ALIASES === undefined && !(alias?.rows.length && alias.rows.every((r) => o.world.get(r.id)?.type === 'DbConnection'));
  return [n > 0 && all('DB 연결') && all('dbconnection') && gone, `DB 연결 ${n}개 · 이름 ${all('DB 연결') ? '찾음' : '못 찾음'} · id ${all('dbconnection') ? '찾음' : '못 찾음'} · 별칭 표 ${gone ? '없음' : '남음'}`];
});
engine('「제품에 없는 · 기능이 없는」 조건은 제품 지원 속성(키 exists)으로 읽음: 속성 이름표가 바뀌어도 빠지지 않음', () => {
  // 그 속성이 있는 종류마다(스키마에서 고른다) 두 말로 물어, 조건을 빼지 않고 제품 지원이 아니요인 항목만 고르는지 본다
  const o = m.buildOntology(G, null);
  const w = o.world;
  const types = SC.OBJECT_TYPES.filter((t) => t.props.some((p) => p.key === 'exists' && p.type === 'bool') && w.ofType(t.id).some((x) => x.props.exists === false));
  const bad = [];
  types.forEach((t) => ['제품에 없는', '기능이 없는'].forEach((say) => {
    const q = `${say} ${t.label}`;
    const a = SE.ask(w, o.findings, q);
    const want = w.ofType(t.id).filter((x) => x.props.exists === false).map((x) => x.id).sort().join(',');
    if (!a || a.generic || a.rows.map((r) => r.id).sort().join(',') !== want) bad.push(`${q}: ${a ? a.text : '답 없음'}`);
  }));
  return [types.length > 0 && bad.length === 0, `종류 ${types.map((t) => t.label).join(' · ')}${bad.length ? ` · ${bad.slice(0, 2).join(' | ')}` : ''}`];
});
engine('종류 이름 안의 항목 이름 · 종류 이름의 한 낱말은 항목으로 읽지 않음: 틀린 확정 답 대신 대화 모델에 넘김', () => {
  // 「MCP 서버」 안의 「mcp」(도구 묶음 키 · 자원 종류 이름)는 이름이 아니라 종류 이름의 일부다. 「mcp」만 말하면 어느 종류인지 몰라 확정 답을 내지 않는다
  // 종류도 이름도 없이 선택지 이름만 말한 질문(활동 기록 사건 「결재 요청」)도 확정 답을 내지 않는다
  const o = m.buildOntology(G, null);
  const w = o.world;
  const mcp = SC.OBJECT_TYPES.find((t) => t.id === 'McpServer');
  const users = w.ofType('Agent').filter((a) => w.out(a.id, 'uses').some((x) => x.type === 'McpServer')).map((a) => a.id).sort().join(',');
  const full = SE.ask(w, o.findings, `${mcp.label}를 쓰는 에이전트`);
  const fullOk = !!full && !full.generic && full.rows.map((r) => r.id).sort().join(',') === users;
  const part = SE.ask(w, o.findings, `${mcp.label.split(' ')[0]} 를 쓰는 에이전트`);
  const option = Object.values(SC.OT.Activity?.props.find((p) => p.key === 'event')?.options ?? {}).find((l) => /\s/.test(l));
  const opt = option ? SE.ask(w, o.findings, `${option.replace(/\s+/g, '')} 목록`) : null;
  const partOk = !part || !!part.generic;
  const optOk = !option || !opt || !!opt.generic;
  return [fullOk && partOk && optOk, `「${mcp.label}」 ${fullOk ? '종류로 읽음' : `잘못(${full?.text ?? '답 없음'})`} · 「${mcp.label.split(' ')[0]}」만 ${partOk ? '넘김' : `확정 답(${part.text})`} · 선택지 「${option ?? '없음'}」만 ${optOk ? '넘김' : `확정 답(${opt.text})`}`];
});
console.log(`엔진 시험 ${enginePassed}/${engineTotal}${engineSkipped ? ` · 건너뜀 ${engineSkipped}(화면 계약이 없거나 그 종류의 조작이 없는 판: 그 기능이 있는 설치 데이터로 돌리면 함께 돈다, OPS_INTEL_HOME=<설치 폴더>)` : ''}`);
await server.close();
if (fail) { console.error(`검사 실패 ${fail}건`); process.exit(1); }
console.log('검사 통과');
