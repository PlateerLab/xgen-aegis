// 온톨로지 검색 시험: 관리 질문을 지금 스냅숏에 던지고, 답을 검색 엔진과 따로 계산한 기대값과 맞춘다.
// 기대값은 스냅숏의 Object · Link 를 이 파일에서 직접 훑어 구한다(통제 공백 · 토큰 한도 밖은 다른 화면과 같은 판정 모듈을 쓴다).
// 사용: (사이트 루트에서) node tools/search-try.mjs            시험 전체, 하나라도 틀리면 종료 코드 1
//       node tools/search-try.mjs "질문" ...                    답과 목록만 출력
import { putInstallData, ssrServer } from './ssr.mjs';

const server = await ssrServer();
const R = await server.ssrLoadModule('/src/model/rules.ts');
const W = await server.ssrLoadModule('/src/model/world.ts');
const L = await server.ssrLoadModule('/src/model/lineage.ts');
const T = await server.ssrLoadModule('/src/model/tokenJudge.ts');
const S = await server.ssrLoadModule('/src/model/search.ts');
// 화면과 같은 판: 설치 폴더(OPS_INTEL_HOME)의 public/data/live.json, 없으면 제품 예시
const snap = await putInstallData(server);
const w = new W.World(snap.objects, snap.links);
const findings = R.evaluate(w);

// ── 스냅숏 색인(엔진과 따로) ──
const byId = new Map(snap.objects.map((o) => [o.id, o]));
const outIdx = new Map();
const inIdx = new Map();
snap.links.forEach((l) => {
  (outIdx.get(l.from) ?? outIdx.set(l.from, []).get(l.from)).push(l);
  (inIdx.get(l.to) ?? inIdx.set(l.to, []).get(l.to)).push(l);
});
const out = (id, type) => (outIdx.get(id) ?? []).filter((l) => !type || l.type === type).map((l) => l.to);
const inn = (id, type) => (inIdx.get(id) ?? []).filter((l) => !type || l.type === type).map((l) => l.from);
const ofType = (t) => snap.objects.filter((o) => o.type === t);
const ids = (xs) => xs.map((o) => (typeof o === 'string' ? o : o.id));
const typeOf = (id) => byId.get(id)?.type;
const title = (id) => byId.get(id)?.title ?? id;
const uniq = (xs) => [...new Set(xs)];
const ko = (a, b) => a.localeCompare(b, 'ko', { numeric: true });
const agents = ofType('Agent');
const agentsUsing = (modelIds) => agents.filter((a) => out(a.id, 'uses').some((m) => modelIds.includes(m)));
const assessed = (a) => (a.props.riskGrade && a.props.riskGrade !== 'none') || out(a.id, 'assessedAs').length > 0;
const extAgent = (a) => out(a.id, 'uses').some((m) => typeOf(m) === 'LlmModel' && byId.get(m).props.network === 'external');
const gaps = (id) => (typeOf(id) === 'Agent' ? L.agentGaps(w, findings, id) : findings.filter((f) => f.affected.includes(id) || f.anchor === id));
const pct = (o) => (o.props.quotaMB > 0 && typeof o.props.usedMB === 'number' ? Math.floor((o.props.usedMB / o.props.quotaMB) * 100) : null);
const overOf = (agentId, type) => out(agentId).filter((r) => typeOf(r) === type).some((r) => (pct(byId.get(r)) ?? 0) >= 100);
/** 값이 큰 순(같으면 이름 순), 0 · 값 없음 제외. most 면 공동 1위 전부. */
const rank = (xs, val, top, most) => {
  const vs = xs.map((o) => [o.id, val(o)]).filter(([, v]) => typeof v === 'number' && v > 0).sort((a, b) => b[1] - a[1] || ko(title(a[0]), title(b[0])));
  return most ? vs.filter(([, v]) => v === vs[0][1]).map(([id]) => id) : vs.slice(0, top).map(([id]) => id);
};
// 인프라 사슬: 모델 → 서빙 주소(응답하는 서빙 포함) → 워크로드 · 서버
const servingsOf = (modelIds) => {
  const s = new Set(modelIds.flatMap((m) => out(m, 'servedBy')));
  [...s].forEach((x) => { out(x, 'answeredBy').forEach((y) => s.add(y)); inn(x, 'answeredBy').forEach((y) => s.add(y)); });
  return [...s];
};
const serversOfAgent = (a) => {
  const sv = servingsOf(out(a, 'uses').filter((m) => typeOf(m) === 'LlmModel'));
  const wls = uniq([
    ...sv.flatMap((s) => out(s, 'hostedBy')).filter((x) => typeOf(x) === 'Workload'),
    ...sv.flatMap((s) => inn(s, 'readsServing')),
    ...out(a, 'runsIn').flatMap((r) => out(r, 'deployedAs')),
    ...inn(a, 'owns').flatMap((p) => inn(p, 'workerFor')),
  ]);
  return uniq([...sv.flatMap((s) => out(s, 'hostedBy')).filter((x) => typeOf(x) === 'InfraNode'), ...wls.flatMap((x) => out(x, 'runsOn'))]);
};

// ── 시험 질문과 기대값 ──
// 시험 대상(모델 · 에이전트 · 사용자 · 워크로드)은 설치마다 다르다: 질문 꼴만 정해 두고 대상은 판에서 고른다.
// 그 꼴에 맞는 대상이 없는 판이면 그 질문은 건너뛰고 꼴을 적는다
const SKIPPED = [];
const when = (subject, shape, make) => (subject ? make(subject) : (SKIPPED.push(shape), null));
const byCount = (xs, n, name = (x) => x.title) => xs.map((x) => ({ x, n: n(x) })).filter((r) => r.n > 0).sort((a, b) => b.n - a.n || ko(name(a.x), name(b.x)))[0]?.x;
const loneTitle = (xs) => xs.filter((x) => xs.filter((y) => y.title === x.title).length === 1);
// 모델: 이름(모델 id · 끝 마디)이 하나뿐인 모델을 쓰는 에이전트가 많은 순으로, 꼴마다 다른 모델
const models = ofType('LlmModel').filter((m) => typeof m.props.modelId === 'string' && m.props.modelId);
const idOf = (m) => m.props.modelId;
const tailOf = (m) => idOf(m).split('/').pop();
const usersOf = (ms) => agentsUsing(ms.map((m) => m.id));
const sameId = (id) => models.filter((m) => idOf(m) === id);
const loneModels = models.filter((m) => sameId(idOf(m)).length === 1 && models.filter((x) => tailOf(x) === tailOf(m)).length === 1 && usersOf([m]).length)
  .sort((a, b) => usersOf([b]).length - usersOf([a]).length || ko(idOf(a), idOf(b)));
const plainModel = loneModels.find((m) => !idOf(m).includes('/'));
const otherModel = loneModels.find((m) => m !== plainModel && !idOf(m).includes('/'));
const prefixed = loneModels.find((m) => m !== plainModel && m !== otherModel && m.props.provider && !idOf(m).includes('/'));
const slashed = loneModels.find((m) => idOf(m).includes('/'));
// 제공자만 다른 같은 id 의 모델
const twinId = [...new Set(models.map(idOf))].filter((id) => sameId(id).length > 1 && usersOf(sameId(id)).length).sort(ko)[0];
// 계열 이름(모델 id 마디의 앞 글자, 그 자체가 모델 이름은 아닌 것): 모델이 가장 많은 계열. 그 계열의 모델은 id 마디나 제공사 이름이 그 글자로 시작하는 모델(claude_code 로 부르는 모델도 claude)
const inFamily = (f) => models.filter((m) => [...idOf(m).toLowerCase().split('/'), String(m.props.provider ?? '').toLowerCase()].some((x) => x.startsWith(f)));
const families = [...new Set(models.flatMap((m) => idOf(m).toLowerCase().split('/').map((x) => /^[a-z]{3,}/.exec(x)?.[0]).filter(Boolean)))]
  .filter((f) => !models.some((m) => [idOf(m), tailOf(m)].some((x) => x.toLowerCase() === f)));
const family = byCount(families.filter((f) => inFamily(f).length > 1 && usersOf(inFamily(f)).length), (f) => inFamily(f).length, (f) => f);
// 에이전트: 이름이 하나뿐인 에이전트 가운데 실행한 사람 · 소유자가 가장 많은 것, 서버까지 이어진 첫 에이전트
const loneAgents = loneTitle(agents);
const someAgent = byCount(loneAgents, (a) => inn(a.id, 'ran').filter((x) => typeOf(x) === 'Person').length + inn(a.id, 'owns').length);
const serverAgent = loneAgents.filter((a) => serversOfAgent(a.id).length).sort((a, b) => ko(a.title, b.title))[0];
// 사용자는 설치마다 다르고 이름은 가명이다(실행한 에이전트가 가장 많은 사람, 에이전트를 가장 많이 가진 사람, 연결이 있는 다른 사람)
const people = ofType('Person');
const runner = byCount(people, (p) => out(p.id, 'ran').length);
const ownerOfMany = byCount(people, (p) => out(p.id, 'owns').filter((x) => typeOf(x) === 'Agent').length);
const linked = people.filter((p) => p.id !== runner?.id && out(p.id).length + inn(p.id).length > 0).sort((a, b) => ko(a.title, b.title))[0];
const role = ofType('Role').find((r) => inn(r.id, 'hasRole').length > 0);
// 인프라: 모델 서빙을 맡은 워크로드(쓰는 에이전트가 가장 많은 것), 저장소를 가장 많이 붙인 워크로드, 클러스터 밖 서버
const workloads = loneTitle(ofType('Workload'));
const agentsOnWl = (id) => agents.filter((a) => servingsOf(out(a.id, 'uses')).some((x) => out(x, 'hostedBy').includes(id)));
const volumesOf = (id) => out(id, 'mounts').filter((x) => typeOf(x) === 'Volume');
const modelWl = byCount(workloads, (x) => agentsOnWl(x.id).length);
const storageWl = byCount(workloads, (x) => volumesOf(x.id).length);
const outsideNode = ofType('InfraNode').find((n) => n.props.scope === 'outside' && inn(n.id, 'hostedBy').length > 0);
// 오류 묶음: 로그 함수 이름이 하나뿐이고 오류 낸 워크로드가 이어진 것
const errorGroups = ofType('ErrorGroup').filter((e) => typeof e.props.func === 'string' && e.props.func);
const errGroup = errorGroups.filter((e) => out(e.id, 'raisedBy').length && errorGroups.filter((x) => x.props.func === e.props.func).length === 1).sort((a, b) => ko(a.props.func, b.props.func))[0];

const CASES = [
  // 이름(모델 id · 제공사 접두 · 일부) → 관계
  when(plainModel, '모델 id', (m) => ({ q: `${idOf(m)} 를 쓰는 에이전트`, want: usersOf([m]) })),
  // 모델 id 가 같은 모델이 여럿일 수 있다(제공자만 다른 같은 id): 그 id 의 모델 전부
  when(twinId, '제공자만 다른 같은 모델 id', (id) => ({ q: `${id} 를 쓰는 에이전트 중 위험도 평가가 없는 에이전트는?`, want: usersOf(sameId(id)).filter((a) => !assessed(a)), base: usersOf(sameId(id)).length })),
  when(otherModel, '모델 id(사용하는)', (m) => ({ q: `${idOf(m)} 을 사용하는 에이전트`, want: usersOf([m]) })),
  when(prefixed, '제공사 접두 모델 id', (m) => ({ q: `${m.props.provider}/${idOf(m)} 쓰는 에이전트`, want: usersOf([m]) })),
  when(family, '모델 계열 이름', (f) => ({ q: `${f} 을 쓰는 에이전트`, want: usersOf(inFamily(f)) })),
  when(slashed, '조직 접두 모델 id', (m) => ({ q: `${idOf(m)} 모델을 쓰는 에이전트`, want: usersOf([m]) })),
  { q: 'MCP 서버를 쓰지 않는 에이전트', want: agents.filter((a) => !out(a.id, 'uses').some((x) => typeOf(x) === 'McpServer')) },
  { q: 'API 도구 사용 에이전트', want: agents.filter((a) => out(a.id, 'uses').some((x) => typeOf(x) === 'ApiTool')) },
  // 사용자 · 역할
  when(runner, '실행한 사람', (p) => ({ q: `${p.title} 이 실행한 에이전트`, want: out(p.id, 'ran') })),
  when(ownerOfMany, '에이전트 소유자', (p) => ({ q: `${p.title}이 소유한 에이전트`, want: out(p.id, 'owns').filter((x) => typeOf(x) === 'Agent') })),
  when(runner, '사용자의 에이전트', (p) => ({ q: `${p.title} 의 에이전트`, want: L.agentsFor(w, p.id).map((x) => x.id) })),
  when(linked, '사용자 이름만', (p) => ({ q: p.title, want: uniq([...out(p.id), ...inn(p.id)]), seedOnly: true })),
  when(role, '역할', (r) => ({ q: `${r.title} 의 사용자`, want: inn(r.id, 'hasRole') })),
  when(someAgent, '에이전트를 실행한 사용자', (a) => ({ q: `${a.title} 를 실행한 사용자`, want: inn(a.id, 'ran').filter((x) => typeOf(x) === 'Person') })),
  when(someAgent, '에이전트 소유자', (a) => ({ q: `${a.title} 의 소유자`, want: inn(a.id, 'owns') })),
  // 조건 표
  { q: '외부 모델을 쓰는 에이전트 중 위험도 평가가 없는 에이전트는?', want: agents.filter((a) => extAgent(a) && !assessed(a)), base: agents.filter(extAgent).length },
  { q: '배포된 에이전트', want: agents.filter((a) => a.props.stage === 'deployed') },
  { q: '배포 안 된 에이전트', want: agents.filter((a) => a.props.stage !== 'deployed') },
  { q: '에이전트 중 배포된 것은?', want: agents.filter((a) => a.props.stage === 'deployed'), base: agents.length },
  { q: '공유된 에이전트 중 외부 모델을 쓰는 에이전트 몇 개', want: agents.filter((a) => a.props.shared === true && extAgent(a)), base: agents.filter((a) => a.props.shared === true).length },
  { q: '평문 비밀값이 있는 에이전트', want: agents.filter((a) => Array.isArray(a.props.plainSecrets) && a.props.plainSecrets.length) },
  { q: '실패가 있는 에이전트', want: agents.filter((a) => a.props.failures90d > 0) },
  { q: '보완 항목 높음 에이전트', want: agents.filter((a) => gaps(a.id).some((f) => f.severity === 'high')) },
  { q: '샌드박스 한도 초과 에이전트', want: agents.filter((a) => overOf(a.id, 'AgentSandbox')) },
  { q: '한도 초과 작업 공간', want: ofType('Workspace').filter((x) => (pct(x) ?? 0) >= 100) },
  { q: '토큰 한도 정책 밖 사용자', want: T.coverage(w).uncovered },
  { q: '슈퍼유저 사용자 몇 명', want: ofType('Person').filter((p) => p.props.isSuperuser === true) },
  { q: '비활성 사용자', want: ofType('Person').filter((p) => p.props.status === 'inactive') },
  // 결재 필수 스위치가 있는(제품에 있는) 행위 가운데 꺼진 것. 제품에 없는 행위는 스위치가 없어 어느 쪽에도 넣지 않는다
  { q: '결재 필수 아닌 결재 대상 행위', want: ofType('ApprovalAction').filter((x) => x.props.exists !== false && x.props.required === false) },
  // 속성 이름 없이 쓴 「제품에 없는 · 기능이 없는」: 제품 지원 속성(키 exists)이 아니요인 것(값을 모르는 항목은 빼고)
  { q: '제품에 없는 결재 대상 행위', want: ofType('ApprovalAction').filter((x) => x.props.exists === false) },
  { q: '기능이 없는 운영 설정', want: ofType('Setting').filter((x) => x.props.exists === false) },
  { q: '결재 필수가 꺼진 결재 대상 행위 결재 필수로 바꿔줘', want: ofType('ApprovalAction').filter((x) => x.props.exists !== false && x.props.required === false) },
  { q: '네트워크 정책 없는 워크로드', want: ofType('Workload').filter((x) => inn(x.id, 'protects').length === 0) },
  { q: '클러스터 밖 서빙', want: ofType('ModelServing').filter((x) => ['third-party', 'company-public'].includes(x.props.location)) },
  // 집계
  { q: '토큰을 가장 많이 쓰는 에이전트 5개', want: rank(agents, (a) => a.props.tokens90d, 5), ordered: true },
  { q: '보완 항목이 가장 많은 에이전트', want: rank(agents, (a) => gaps(a.id).length, 1, true), ordered: true },
  { q: '실행이 가장 많은 사용자 3명', want: rank(ofType('Person'), (p) => p.props.runs90d, 3), ordered: true },
  { q: '실패가 가장 많은 에이전트', want: rank(agents, (a) => a.props.failures90d, 1, true), ordered: true },
  { q: '자산이 가장 많은 에이전트', want: rank(agents, (a) => uniq([...out(a.id), ...inn(a.id)].filter((x) => ['asset'].includes(groupOf(typeOf(x))))).length, 1, true), ordered: true },
  { q: '가장 많이 쓰는 LLM 모델', want: rank(ofType('LlmModel'), (m) => uniq([...out(m.id), ...inn(m.id)].filter((x) => typeOf(x) === 'Agent')).length, 1, true), ordered: true },
  { q: '외부 모델을 쓰는 에이전트 중 토큰을 가장 많이 쓰는 에이전트', want: rank(agents.filter(extAgent), (a) => a.props.tokens90d, 1, true), ordered: true, base: agents.filter(extAgent).length },
  // 인프라 사슬
  when(modelWl, '모델 서빙 워크로드', (x) => ({ q: `${x.title} 을 쓰는 에이전트`, want: agentsOnWl(x.id) })),
  { q: 'GPU 를 쓰는 워크로드', want: ofType('Workload').filter((x) => out(x.id, 'usesGpu').length > 0) },
  when(serverAgent, '에이전트의 서버', (a) => ({ q: `${a.title} 의 서버`, want: serversOfAgent(a.id) })),
  when(outsideNode, '클러스터 밖 서버의 서빙', (n) => ({ q: `${n.title} 의 모델 서빙`, want: inn(n.id, 'hostedBy').filter((x) => typeOf(x) === 'ModelServing') })),
  when(storageWl, '워크로드의 저장소', (x) => ({ q: `${x.title} 가 쓰는 저장소`, want: volumesOf(x.id) })),
  // 「서비스」는 종류 이름(플랫폼 서비스)의 한 낱말이라 다른 항목 이름(「서비스계정 키」)에 붙지 않는다. 읽지 못한 말로 남아 계산은 그대로 하되 대화 모델에 넘긴다
  when(storageWl, '서비스라 부른 워크로드의 저장소', (x) => ({ q: `${x.title} 서비스가 쓰는 저장소`, want: volumesOf(x.id), generic: true })),
  when(errGroup, '오류 낸 워크로드', (e) => ({ q: `${e.props.func} 오류가 난 워크로드`, want: out(e.id, 'raisedBy') })),
  // 통제 공백 묻기
  when(someAgent, '에이전트의 보완 항목', (a) => ({ q: `${a.title} 의 보완 항목`, wantFindings: L.agentGaps(w, findings, a.id).map((f) => f.id) })),
  // 스키마 종류 이름이 아닌 말(종류 이름의 한 낱말 · 예전 별칭 · 설치 화면 이름)로 종류를 부르거나, 종류 없이 선택지 이름만 말한 질문:
  // 화면 규칙은 확정 답을 내지 않고 대화 모델에 넘긴다(일반 답이거나 답 없음). 그 말을 항목 이름 · 속성 키로 읽어 틀린 확정 답을 내지 않는다
  { q: '가장 많이 쓰는 모델', generic: true },
  { q: 'MCP 를 쓰는 에이전트', generic: true },
  { q: '데이터베이스를 쓰는 에이전트', generic: true },
  { q: '결재요청 목록', generic: true },
  when(outsideNode, '종류 이름의 한 낱말로 부른 서빙', (n) => ({ q: `${n.title} 의 서빙`, generic: true })),
].filter(Boolean);

function groupOf(type) {
  return { DbConnection: 'asset', Collection: 'asset', FileStore: 'asset', ApiTool: 'asset', McpServer: 'asset', SshServer: 'asset', LlmModel: 'asset', DataCategory: 'asset' }[type] ?? '';
}

const show = (a) => {
  console.log(`  ${a.text}`);
  a.rows.slice(0, 5).forEach((r) => console.log(`    ${title(r.id)} · ${r.facts.map((f) => f.text).join(' · ')}${r.path.length > 1 ? `  [${[r.path[0].from, ...r.path.map((p) => p.to)].map(title).join(' › ')}]` : ''}`));
  if (a.rows.length > 5) console.log(`    나머지 ${a.rows.length - 5}개`);
};

const asked = process.argv.slice(2);
if (asked.length) {
  for (const q of asked) {
    const a = S.ask(w, findings, q);
    console.log(`Q ${q}`);
    if (a) show(a);
    else console.log(`  (질문으로 읽지 못함) 이름 검색: ${S.searchObjects(w, q, 3).map((h) => h.title).join(' | ')}`);
  }
  await server.close();
  process.exit(0);
}

let fail = 0;
for (const c of CASES) {
  const a = S.ask(w, findings, c.q);
  const errs = [];
  // 대화 모델에 넘길 질문: 확정 답(generic 이 아닌 답)을 내면 틀림. 기대 목록이 없으면 답이 없어도 맞음
  if (c.generic && a && !a.generic) errs.push(`확정 답으로 냄(대화 모델에 넘겨야 함): ${a.text}`);
  if (!a) { if (!(c.generic && !c.want)) errs.push('답 없음'); }
  else if (c.generic && !c.want) { /* 넘긴 것만 본다 */ }
  else if (c.wantFindings) {
    const got = (a.findings ?? []).map((f) => f.id).sort();
    const want = [...c.wantFindings].sort();
    if (JSON.stringify(got) !== JSON.stringify(want)) errs.push(`보완 항목 ${got.length}건, 기대 ${want.length}건`);
    if (!a.text.includes(`${want.length.toLocaleString('ko-KR')}건`) && want.length) errs.push(`문장에 건수 없음: ${a.text}`);
  } else {
    const want = ids(c.want);
    const got = a.rows.map((r) => r.id);
    const same = c.ordered ? JSON.stringify(got) === JSON.stringify(want) : JSON.stringify([...got].sort()) === JSON.stringify([...want].sort());
    if (!same) {
      const miss = want.filter((x) => !got.includes(x)).map(title);
      const extra = got.filter((x) => !want.includes(x)).map(title);
      errs.push(`결과 ${got.length}개, 기대 ${want.length}개${miss.length ? ` · 빠짐 ${miss.slice(0, 4).join(', ')}` : ''}${extra.length ? ` · 더함 ${extra.slice(0, 4).join(', ')}` : ''}${c.ordered ? ` · 순서 ${got.slice(0, 5).map(title).join(' > ')}` : ''}`);
    }
    // 문장: 건수(집계는 이름) · 「~ 중」의 앞 집합 수
    const n = want.length.toLocaleString('ko-KR');
    if (!c.ordered && !c.seedOnly && !(want.length ? a.text.includes(`${n}개`) || a.text.includes(`${n}명`) : a.text.includes('없습니다'))) errs.push(`문장에 건수 없음: ${a.text}`);
    if (c.ordered && want.length && !a.text.includes(want.length === 1 || c.q.includes('가장') && !/[0-9]/.test(c.q) ? `「${title(want[0])}」` : `${n}`)) errs.push(`문장에 답 없음: ${a.text}`);
    if (c.base !== undefined && !a.text.includes(`${c.base.toLocaleString('ko-KR')}`)) errs.push(`앞 집합 수(${c.base}) 없음: ${a.text}`);
    // 근거: 답 항목은 모두 근거 노드에 들고, 경로는 실제 Link 로 이어진다
    if (!got.every((x) => a.nodes.includes(x))) errs.push('근거 노드에 답 항목이 빠짐');
    a.rows.forEach((r) => r.path.forEach((p) => {
      if (!snap.links.some((l) => (l.from === p.from && l.to === p.to) || (l.from === p.to && l.to === p.from))) errs.push(`경로가 Link 가 아님: ${title(p.from)} › ${title(p.to)}`);
    }));
  }
  if (errs.length) fail++;
  console.log(`${errs.length ? '틀림' : '맞음'}  ${c.q}`);
  if (a) show(a);
  errs.forEach((e) => console.log(`  ! ${e}`));
}
console.log(`\n시험 ${CASES.length}개 · 맞음 ${CASES.length - fail} · 틀림 ${fail}${SKIPPED.length ? ` · 이 판에 대상이 없어 건너뜀 ${SKIPPED.length}(${SKIPPED.join(', ')})` : ''}`);
await server.close();
process.exit(fail ? 1 : 0);
