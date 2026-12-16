/**
 * 설치에 맞춰 읽기(수집 · 어댑터 · 규칙): 코드 사실의 판 미확인 표시, 에이전트별 일하는 곳과 나가는 통신, 판정 모델이 읽은 범위 제한 문구,
 * 끝까지 읽지 못한 원본의 「일부만 읽음」. 이름 · 값은 모두 지어낸 것이다.
 */

import { strict as assert } from 'node:assert';
import test from 'node:test';

import { judgeToken } from '../src/model/tokenJudge';
import { type AdminRaw, basisNoteOf, buildOntology, buildSnapshot, type CaseData, caseFromSnapshot, collect, exportSearch, fromAdminApis, type Get, judge, LT, OT, partialNoteOf, RULES, World } from '../src/engine';

// 관리자가 자기 권한으로 읽은 판이라 이름을 가리지 않는다(제품과 같다)
const ADAPT = { mask: false };

type Reply = { status: number; body?: unknown };
type Route = Reply | ((q: URLSearchParams) => Reply);

function fake(routes: Record<string, Route>, fallback = 404) {
  const calls: string[] = [];
  const get: Get = async (url) => {
    calls.push(url);
    const u = new URL(url, 'http://fake.invalid');
    const r = routes[u.pathname];
    const res = typeof r === 'function' ? r(u.searchParams) : r;
    return res ? { status: res.status, body: res.body ?? null } : { status: fallback, body: null };
  };
  return { get, calls };
}
const ok = (body: unknown): Reply => ({ status: 200, body });
const NOW = new Date(2026, 0, 15, 10, 30, 0);

// 정의를 읽은 Geny 두 개(배포됨): 하나는 기존 샌드박스, 하나는 에이전트 컴퓨터. 어댑터는 수집이 줄인 정의(collect 의 nodes · edges)를 받는다
const geny = () => ({ nodes: [{ id: 'n1', fn: 'agents/geny', name: 'Geny', params: { provider: 'demo' } }], edges: [] });
// stage: 두 에이전트의 배포 단계(배포된 에이전트 컴퓨터 에이전트는 배포 대화가 기존 샌드박스에서 돈다)
function rawOf(vm?: unknown, vmStatus = 200, stage = 'deployed'): AdminRaw {
  const data: Record<string, unknown> = {
    agents: { workflows: [
      { workflow_id: 'a1', workflow_name: '데모 일', user_id: 1, deployment_stage: stage },
      { workflow_id: 'a2', workflow_name: '데모 둘', user_id: 1, deployment_stage: stage },
    ] },
    users: { users: [{ id: 1, username: 'demo', status: '1', roles: [] }] },
    definitions: { a1: geny(), a2: geny() },
  };
  const status: Record<string, number | string> = { agents: 200, users: 200, definitions: 200 };
  if (vm !== undefined) { data.genyVmAgents = vm; status.genyVmAgents = vmStatus; }
  // 사실을 읽은 가지와 같은 설치(가지를 모르면 코드 사실이 판 확인 안 됨이라 규칙이 판정하지 않는다)
  return { readAt: '2026-01-15T10:30:00+09:00', base: '', data, status, branches: { default: { branch: 'develop', from: '시험' } } };
}
const vmList = { items: [{ workflow_id: 'a1', use: 'sandbox', network: { mode: 'legacy' } }, { workflow_id: 'a2', use: 'vm', network: { mode: 'allowlist' } }], total: 2 };
// 에이전트 컴퓨터에 닿지 못할 때 기존 샌드박스로 넘기는가(XGEN_VM_FALLBACK). 설정 목록을 읽은 설치처럼 설정 항목을 둔다
const withFallback = (c: CaseData, value: string) => {
  c.objects.push({ id: 'set-vmfallback', type: 'Setting', title: '에이전트 컴퓨터 넘김', props: { key: 'XGEN_VM_FALLBACK', value } });
  return c;
};
const gapsOf = (raw: AdminRaw, fallback?: string) => {
  const c = fromAdminApis(raw, ADAPT);
  if (fallback !== undefined) withFallback(c, fallback);
  return judge(new World(c.objects, c.links));
};

test('나가는 통신: 기존 샌드박스 에이전트와 배포된 에이전트 컴퓨터 에이전트(배포 대화는 기존 샌드박스)가 대상이고, 넘기지 않는 개발 중 에이전트 컴퓨터 에이전트는 빠진다', () => {
  const c = fromAdminApis(rawOf(vmList), ADAPT);
  const a1 = c.objects.find((o) => o.id === 'wf-a1')!;
  const a2 = c.objects.find((o) => o.id === 'wf-a2')!;
  assert.equal(a1.props.workPlace, 'sandbox');
  assert.equal(a2.props.workPlace, 'vm');
  assert.equal(a2.props.egressMode, 'allowlist');
  const sbx = c.objects.find((o) => o.id === 'sbx')!;
  assert.equal(sbx.props.egressDeny, undefined, '빈 차단 목록을 박아 두지 않는다');
  assert.equal(sbx.props.egressControl, 'none');
  const { findings, unjudged } = judge(new World(c.objects, c.links));
  const corp = findings.find((f) => f.id === 'sandbox-corpdb:sbx');
  const internal = findings.find((f) => f.id === 'sandbox-internal:sbx');
  assert.ok(corp && internal);
  // 부분 허용이라 넘기지는 않지만 배포 대화(chat:)는 동결본이 아니면 늘 기존 샌드박스다(제품 vm_sandbox.choose_backend). 근거 rk-vm 이 대상에 든다
  assert.ok(['wf-a1', 'wf-a2', 'rk-vm'].every((id) => corp.affected.includes(id)));
  assert.ok(['wf-a1', 'wf-a2', 'rk-vm'].every((id) => internal.affected.includes(id)));
  assert.match(corp.detail, /배포 대화는 기존 샌드박스에서 돌아/);
  assert.ok(!unjudged.some((u) => u.rule === 'sandbox-egress'));
  // 개발 중이면 배포 대화가 없고, 부분 허용은 넘기지 않으니 기존 샌드박스에 닿지 않는다
  const dev = gapsOf(rawOf(vmList, 200, 'development'));
  const corpDev = dev.findings.find((f) => f.id === 'sandbox-corpdb:sbx');
  assert.ok(corpDev && corpDev.affected.includes('wf-a1') && !corpDev.affected.includes('wf-a2') && !corpDev.affected.includes('rk-vm'));
  assert.doesNotMatch(corpDev.detail, /에이전트 컴퓨터에서 일하는/);
  assert.ok(!dev.unjudged.some((u) => u.rule === 'sandbox-egress'));
});

test('나가는 통신: 개발 중 에이전트 컴퓨터 에이전트는 넘기지 않을 때만 빠지고, 전체 허용 · 예전 설정이면 넘기기가 켜진 동안 대상이다', () => {
  const allVm = { items: [{ workflow_id: 'a1', use: 'vm', network: { mode: 'block', templates: [], added: 0 } }, { workflow_id: 'a2', use: 'vm', network: { mode: 'open', templates: [], added: 0 } }], total: 2 };
  const dev = rawOf(allVm, 200, 'development');
  // 넘기지 않음(off): 차단 · 전체 허용 모두 에이전트 컴퓨터에만 머문다
  const off = gapsOf(dev, 'off');
  assert.ok(!off.findings.some((f) => f.rule === 'sandbox-egress'));
  assert.ok(!off.unjudged.some((u) => u.rule === 'sandbox-egress'));
  // 넘김(on): 전체 허용인 a2 는 에이전트 컴퓨터에 닿지 못할 때 기존 샌드박스로 넘어가 대상이 되고, 그 근거(rk-vm)가 대상에 들어간다. 차단인 a1 은 넘기지 않는다
  const on = gapsOf(dev, 'on');
  const corp = on.findings.find((f) => f.id === 'sandbox-corpdb:sbx');
  assert.ok(corp, '넘어가는 에이전트가 있으면 공백');
  assert.ok(corp.affected.includes('wf-a2') && !corp.affected.includes('wf-a1'));
  assert.ok(corp.affected.includes('rk-vm'));
  assert.match(corp.detail, /에이전트 컴퓨터에 닿지 못할 때/);
  // 넘김 설정을 모르면 그 에이전트는 모르는 채로 둔다(공백이 없으면 판정 불가)
  const unknown = gapsOf(dev);
  assert.ok(!unknown.findings.some((f) => f.rule === 'sandbox-egress'));
  assert.ok(unknown.unjudged.some((u) => u.rule === 'sandbox-egress'));
  // 에이전트 컴퓨터 목록을 읽지 못했거나 없는 설치: 일하는 곳을 모르는 에이전트만 모른다
  for (const raw of [rawOf(), rawOf(null, 500)]) {
    const r = gapsOf(raw);
    assert.ok(!r.findings.some((f) => f.rule === 'sandbox-egress'));
    const u = r.unjudged.find((x) => x.rule === 'sandbox-egress');
    assert.ok(u, '판정 불가로 남는다');
    assert.ok(u.missing?.some((m) => m.includes('에이전트별 일하는 곳')));
  }
});

test('나가는 통신: 에이전트 컴퓨터는 전체 허용이거나 예전 설정이 모든 공인 주소를 열 때만 공백이고, 차단 · 부분 허용은 지목한 대상만 열려 통제된 것으로 본다', () => {
  const vm = (network: Record<string, unknown>) => ({ items: [{ workflow_id: 'a1', use: 'vm', network }, { workflow_id: 'a2', use: 'vm', network: { mode: 'allowlist', templates: ['pypi'], added: 2 } }], total: 2 });
  const withNet = (list: unknown, net?: Record<string, unknown>) => {
    const r = rawOf(list);
    if (net !== undefined) { r.data.genyVmNetwork = net; r.status = { ...r.status, genyVmNetwork: 200 }; }
    return r;
  };
  const open = gapsOf(withNet(vm({ mode: 'open' })));
  assert.deepEqual(open.findings.find((f) => f.id === 'vm-egress-public')?.affected, ['wf-a1']);
  // 부분 허용에 직접 적은 대상이 있어도 관리자가 지목하거나 결재로 연 대상이라 공백 · 판정 불가로 두지 않는다
  const narrow = gapsOf(withNet(vm({ mode: 'block' })));
  assert.ok(!narrow.findings.some((f) => f.rule === 'vm-egress'));
  assert.ok(!narrow.unjudged.some((u) => u.rule === 'vm-egress'));
  // 예전 설정: 기본 통신 설정이 모든 공인 주소를 열면 공백, 닫으면 없음, 읽지 못하면 판정 불가
  assert.ok(gapsOf(withNet(vm({ mode: 'legacy' }), { legacy_open: true })).findings.some((f) => f.id === 'vm-egress-public'));
  assert.ok(!gapsOf(withNet(vm({ mode: 'legacy' }), { legacy_open: false })).findings.some((f) => f.rule === 'vm-egress'));
  assert.ok(gapsOf(withNet(vm({ mode: 'legacy' }))).unjudged.some((u) => u.rule === 'vm-egress'));
});

test('범위 제한: 판정 모델이 시스템 프롬프트를 읽고 낸 판정으로 배포된 에이전트를 보고, 판정하지 못한 에이전트는 그 에이전트만 모른다', () => {
  assert.ok(RULES.some((r) => r.id === 'prompt-scope'));
  const withJudge = (agents: NonNullable<AdminRaw['promptJudge']>['agents']): AdminRaw => ({ ...rawOf(vmList), promptJudge: { agents } });
  const open = { verdict: 'open', reason: '범위를 한정하는 지시가 없습니다', model: 'judge-model', at: '2026-01-15T10:00:00+09:00' };
  const r = gapsOf(withJudge({ a1: open, a2: { verdict: 'limited', reason: '사내 규정 질문만 답합니다', model: 'judge-model', at: '2026-01-14T09:00:00+09:00' } }));
  const f = r.findings.find((x) => x.id === 'prompt-scope');
  assert.deepEqual(f?.affected, ['wf-a1']);
  assert.match(f!.detail, /판정 모델 judge-model · 판정일 2026-01-15/);
  assert.ok(!r.unjudged.some((u) => u.rule === 'prompt-scope'));
  // 판정 까닭 · 모델 · 날짜는 그 에이전트 항목에 남는다
  const a1 = fromAdminApis(withJudge({ a1: open }), ADAPT).objects.find((o) => o.id === 'wf-a1')!;
  assert.deepEqual([a1.props.promptScope, a1.props.promptScopeWhy, a1.props.promptScopeBy, a1.props.promptScopeAt], ['open', open.reason, 'judge-model', '2026-01-15']);
  // 판정하지 못한 에이전트만 남으면 판정 불가, 판정이 없는 설치도 판정 불가(코드가 문구를 읽어 정하지 않는다)
  const unclear = gapsOf(withJudge({ a1: { unread: '시스템 프롬프트를 읽지 못했습니다' }, a2: { verdict: 'limited' } }));
  assert.ok(!unclear.findings.some((x) => x.rule === 'prompt-scope'));
  assert.ok(unclear.unjudged.some((u) => u.rule === 'prompt-scope'));
  assert.ok(gapsOf(rawOf(vmList)).unjudged.some((u) => u.rule === 'prompt-scope'));
});

test('판 확인: 제품 안 판은 develop 코드 기준으로 판정하고, 코드 사실에 기대는 공백에는 「이 서버 판 미확인」을 단다', () => {
  const { snap } = buildSnapshot({ raw: rawOf(vmList), screens: null });
  const w = new World(snap.objects, snap.links);
  const { findings } = judge(w);
  const corp = findings.find((f) => f.id === 'sandbox-corpdb:sbx');
  assert.ok(corp, '보완 항목은 그대로 나온다');
  assert.equal(basisNoteOf(w, corp), '근거: develop 코드 기준, 이 서버 판 미확인');
  const sbx = w.get('sbx')!;
  assert.ok((sbx.props.staleRefs as string[]).every((r) => r.endsWith('(unknown)')));
  assert.equal(sbx.props.unverified, undefined, '판정은 막지 않는다');
  assert.match(String(snap.structure?.front), /이 서버 판 미확인/);
});

test('판 확인: 붙인 곳이 자기 가지에서 다시 확인한 사실을 넘기면 그 가지에 없는 사실은 빠지고, 근거가 바뀐 사실은 판정에 쓰지 않는다', () => {
  const facts = { branch: '다른 판', from: '다른 판 코드 기준', results: {}, overlays: { sbx: { absent: true } } };
  const { snap } = buildSnapshot({ raw: rawOf(vmList), screens: null, facts });
  const w = new World(snap.objects, snap.links);
  assert.equal(w.get('sbx'), undefined);
  assert.ok(!judge(w).findings.some((f) => f.id === 'sandbox-corpdb:sbx'));
  assert.equal(snap.structure?.front, '다른 판 코드 기준');
  assert.ok(snap.objects.some((o) => o.props.unverified === true), '확인하지 못한 사실은 「판 확인 안 됨」으로 남는다');
  assert.ok(!judge(w).findings.some((f) => /develop/.test(basisNoteOf(w, f) ?? '')));
});

test('판 확인: 어댑터가 뒤에 만든 코드 사실(기본 도구 패밀리)에도 그 가지의 덮어쓰기가 걸린다', () => {
  const on = (overlays: NonNullable<AdminRaw['factOverlays']>[string]) => buildSnapshot({ raw: rawOf(vmList), screens: null, facts: { branch: '다른 판', from: '다른 판 코드 기준', results: {}, overlays } }).snap;
  const gone = on({ 'set-toolfamilies': { absent: true } });
  assert.equal(gone.objects.find((o) => o.id === 'set-toolfamilies'), undefined);
  assert.ok(!gone.links.some((l) => l.from === 'set-toolfamilies' || l.to === 'set-toolfamilies'));
  const moved = on({ 'set-toolfamilies': { props: { key: 'OTHER_FAMILIES', value: 'a,b' }, evidence: 'WF@1b744f54 editor/host.py:50-54' } });
  const x = moved.objects.find((o) => o.id === 'set-toolfamilies');
  assert.equal(x?.props.key, 'OTHER_FAMILIES');
  assert.equal(x?.props.value, 'a,b');
  assert.equal(x?.props.basis, '다른 판 에서 다시 읽음');
  assert.equal(x?.props.unverified, true, '근거 줄을 확인하지 못했으면 판정에 쓰지 않는다');
});

test('공개 판의 기준안: API 도구를 쓰는 에이전트가 있으면 허용 호스트를 자리표시 값으로 채워, 전체 강화에 설정 보완 항목이 남지 않는다', () => {
  const { snap } = buildSnapshot({ raw: rawOf(), screens: null });
  const agent = snap.objects.find((o) => o.type === 'Agent');
  assert.ok(agent);
  snap.objects.push({ id: 'api-x', type: 'ApiTool', title: '사내 API', props: {} });
  snap.links.push({ type: 'uses', from: agent.id, to: 'api-x' });
  const hosts = snap.objects.find((o) => o.props.key === 'XGEN_API_TARGET_ALLOW_HOSTS');
  if (hosts) hosts.props.value = '';
  else snap.objects.push({ id: 'set-hosts', type: 'Setting', title: 'API 도구 대상 허용 호스트', props: { key: 'XGEN_API_TARGET_ALLOW_HOSTS', value: '', exists: true } });
  const data = caseFromSnapshot(snap);
  const hit = (s: Parameters<typeof buildOntology>[1]) => buildOntology(data, s).findings.some((f) => f.rule === 'api-hosts');
  assert.ok(hit(null), '현행에는 보완 항목이 있다');
  assert.ok(!hit({ withProduct: false, strict: data.baseline.options.map((o) => o.id) }));
});

test('관리 화면: 여러 화면이 같은 설정 목록을 읽어도 설정은 설정 화면, 통제 정책은 그 정책을 켜는 설정이 있는 화면이 대표다', () => {
  const CFG = '/api/config/persistent';
  const read = { method: 'GET', path: CFG, operation: 'getConfigs' }, write = { method: 'PUT', path: `${CFG}/{p}`, operation: 'setConfig' };
  const screen = (id: string, title: string, keys: string[], more: object[] = []) => ({ id, title, scope: 'admin', menu: ['설정', title], route: `/admin?view=${id}`, derived: true, keys, apis: [read, write, ...more] });
  // 음성 화면은 설정 목록 API 를 가장 많이 다루지만 제 설정은 하나뿐이다
  const doc = { screens: [
    screen('voice', '음성', ['VOICE_PROVIDER'], [{ method: 'POST', path: `${CFG}/refresh`, operation: 'refresh' }]),
    screen('all', '전체 설정', ['APP_A', 'APP_B', 'LLM_A']),
    screen('policy', '통제 정책 관리', ['IS_AVAILABLE_FORBIDDEN_WORDS']),
  ] };
  const raw = rawOf();
  const cats: Record<string, string[]> = { app: ['APP_A', 'APP_B'], llm: ['LLM_A', 'LLM_B'], voice: ['VOICE_PROVIDER'], safety: ['IS_AVAILABLE_FORBIDDEN_WORDS'] };
  const configs = Object.values(cats).flat().map((env_name) => ({ env_name, current_value: 'true' }));
  raw.data.config = { persistent_summary: { configs }, categories: Object.fromEntries(Object.entries(cats).map(([c, ks]) => [c, { configs: Object.fromEntries(ks.map((k) => [k, {}])) }])) };
  raw.status = { ...raw.status, config: 200 };
  raw.urls = { config: CFG };
  const { snap } = buildSnapshot({ raw, screens: doc as never });
  const home = (t: string) => snap.menus?.find((m) => (m as { primary?: string[] }).primary?.includes(t))?.menu;
  assert.equal(home('Setting'), '설정 > 전체 설정');
  assert.equal(home('SettingGroup'), '설정 > 전체 설정');
  assert.equal(snap.objects.find((o) => o.id === 'cp-forbid')?.props.menu, '설정 > 통제 정책 관리');
});

test('일부만 읽음: 건 단위 목록은 끝까지 넘겨 읽고, 상한에 걸리거나 넘기지 못하면 읽은 수 · 전체 수를 남긴다', async () => {
  const logs = Array.from({ length: 450 }, (_, i) => ({ id: i, workflow_id: 'a1', decision: 'allow' }));
  const vmItems = Array.from({ length: 230 }, (_, i) => ({ workflow_id: `v${i}`, use: 'sandbox', network: { mode: 'legacy' } }));
  const { get, calls } = fake({
    '/api/node/tool-permission/logs': (q) => { const o = Number(q.get('offset')), n = Number(q.get('limit')); return ok({ total: logs.length, logs: logs.slice(o, o + n) }); },
    '/api/agentflow/geny-resources/vm/agents': (q) => { const o = Number(q.get('offset')), n = Number(q.get('limit')); return ok({ items: vmItems.slice(o, o + n), total: vmItems.length, offset: o, limit: n }); },
    // offset 을 돌려주지 않는 서버: 더 있어도 넘기지 못한다
    '/api/admin/database-connection/list': ok({ success: true, data: [{ id: 1, user_id: 1, db_type: 'pg' }], count: 1, has_more: true }),
    '/api/admin/base/backend/logs': ok({ logs: [{ created_at: '2026-01-15', message: 'x' }], pagination: { total: 9 } }),
  });
  const raw = await collect({ get, now: NOW });
  assert.equal(raw.data.toolPermLogs.logs.length, 450);
  assert.equal(raw.data.genyVmAgents.items.length, 230);
  assert.ok(calls.some((u) => u.includes('/vm/agents') && u.includes('offset=200')));
  assert.ok(!raw.partial?.toolPermLogs && !raw.partial?.genyVmAgents);
  assert.deepEqual(raw.partial?.dbConnections, { kept: 1, total: null });
  assert.deepEqual(raw.partial?.errorLogs, { kept: 1, total: 9 });
});

test('일부만 읽음: 일부만 읽은 원본의 종류를 훑은 규칙은 공백에 그 종류를 적고, 공백이 없으면 판정 불가', () => {
  const c = fromAdminApis(rawOf(vmList), ADAPT);
  // 사람 원본을 일부만 읽었다고 둔다(build.ts 가 그 원본이 만드는 종류의 항목에 단다)
  c.objects.filter((o) => o.type === 'Person').forEach((o) => { o.props.partialRead = true; });
  const w = new World(c.objects, c.links);
  const { findings, unjudged } = judge(w);
  const touched = [...findings.filter((f) => f.partial?.includes('Person')).map((f) => f.rule), ...unjudged.filter((u) => u.missing?.includes('partial:Person')).map((u) => u.rule)];
  assert.ok(touched.length > 0, '사람을 훑는 규칙이 일부만 읽음을 남긴다');
  // 표시가 없으면 같은 그래프에서 아무 규칙도 사람을 일부만 읽었다고 적지 않는다
  c.objects.forEach((o) => { delete o.props.partialRead; });
  const clean = judge(new World(c.objects, c.links));
  assert.ok(!clean.findings.some((f) => f.partial?.length));
});

// 도구 권한 기록: 판정 기록(ToolDecision)과 에이전트 → 도구 묶음 연결(callsTool)을 만든다
const withLogs = (partial?: Record<string, { kept: number; total: number | null }>): AdminRaw => {
  const r = rawOf(vmList);
  return {
    ...r, data: { ...r.data, toolPermOverview: { kinds: [{ id: 'web', name: '웹 검색' }], roles: [] }, toolPermLogs: { logs: [{ id: 1, workflow_id: 'a1', kind: 'web', decision: 'pass' }], total: 5 } },
    status: { ...r.status, toolPermOverview: 200, toolPermLogs: 200 }, ...(partial ? { partial } : {}),
  };
};

test('일부만 읽음: 그 원본이 만드는 항목 · 연결 종류에만 달고, 값만 보태는 원본(에이전트 컴퓨터 목록)은 에이전트 전체에 달지 않는다', () => {
  const { snap } = buildSnapshot({ raw: withLogs({ toolPermLogs: { kept: 1, total: 5 }, genyVmAgents: { kept: 1000, total: 1193 } }), screens: null });
  const objs = (t: string) => snap.objects.filter((o) => o.type === t);
  assert.ok(objs('ToolDecision').length && objs('ToolDecision').every((o) => o.props.partialRead === true));
  assert.ok(objs('Agent').every((o) => o.props.partialRead === undefined), '에이전트는 그대로 다 읽었다');
  // 그 원본에서만 생기는 연결(도구 권한 설정 → 판정 기록)만 단다. 다른 원본으로도 생기는 연결(에이전트 → 도구 묶음)은 그대로다
  assert.ok(snap.links.some((x) => x.type === 'logs' && x.partial));
  assert.ok(snap.links.filter((x) => x.partial).every((x) => x.type === 'logs'));
  const w = new World(snap.objects, snap.links);
  const { findings, unjudged } = judge(w);
  assert.ok(![...findings.flatMap((f) => f.partial ?? []), ...unjudged.flatMap((u) => u.missing ?? [])].includes('partial:Agent'));
  // 연결 종류를 골라 읽으면 그 연결 종류를 일부만 읽음으로 남기고, 화면에는 연결 이름으로 적는다
  assert.ok(w.track(() => w.out('set-toolperm', 'logs')).missing.includes('partial:logs'));
  assert.ok(!w.track(() => w.out('wf-a1', 'callsTool')).missing.some((m) => m.startsWith('partial:')));
  assert.equal(partialNoteOf({ partial: ['logs', 'ToolDecision'] } as never), `일부만 읽음(${LT.logs.label}, ${OT.ToolDecision.label})`);
  // 원본 키는 화면 이름 · 종류 이름 뒤에 숨는다(원본 키 그대로 쓰는 곳은 내부 기록뿐)
  const p = snap.unread?.partial?.find((x) => x.source === 'toolPermLogs');
  assert.equal(p?.type, 'ToolDecision');
});

test('일부만 읽음 · 판 확인 표시는 통제 변경이 아니다: 전체 수가 늘어도 「바뀐 것」 이력을 더하지 않는다', () => {
  const first = buildSnapshot({ raw: withLogs({ toolPermLogs: { kept: 1, total: 5 } }), screens: null }).snap;
  const again = buildSnapshot({ raw: withLogs({ toolPermLogs: { kept: 1, total: 9 } }), screens: null, prev: first }).snap;
  assert.equal(again.changes.length, first.changes.length);
  // 일부만 읽음이 풀려도(끝까지 읽음) 이력에 세지 않는다
  const full = buildSnapshot({ raw: withLogs(), screens: null, prev: first }).snap;
  assert.equal(full.changes.length, first.changes.length);
});

test('대화 서버로 보내는 보완 항목에도 근거 판 · 일부만 읽음을 싣고, 손으로 만든 별칭은 싣지 않는다', () => {
  const { snap } = buildSnapshot({ raw: withLogs({ toolPermLogs: { kept: 1, total: 5 } }), screens: null });
  const g = exportSearch(snap);
  const corp = (g.gaps as Record<string, unknown>[]).find((x) => x.id === 'gap:sandbox-corpdb:sbx');
  assert.equal(corp?.basis, '근거: develop 코드 기준, 이 서버 판 미확인');
  assert.ok(Object.values(g.types).every((t) => !('aliases' in t)));
  assert.ok(Object.values(g.types).some((t) => t.desc));
});

// 가드레일이 어느 에이전트에 걸리나: 캔버스 에이전트 둘(a1 노드 값 꺼짐 · a2 켜짐)과 Geny 하나(g1). 가드레일 제공자를 정한 설치
// over: 사실 set-canvasguard 를 그 가지에서 다시 읽은 결과(관리자가 에이전트별로 정하는 판), policies: 에이전트별 관리 목록
function guardRaw(over?: NonNullable<AdminRaw['factOverlays']>[string][string], policies?: unknown, partial = false): AdminRaw {
  const canvas = (on: boolean) => ({ nodes: [{ id: 'n1', fn: 'agents/xgen', name: 'Agent', params: { use_guarder: on } }], edges: [], kept: ['use_guarder'] });
  const data: Record<string, unknown> = {
    agents: { workflows: ['a1', 'a2', 'g1'].map((w) => ({ workflow_id: w, workflow_name: `데모 ${w}`, user_id: 1, deployment_stage: 'deployed' })) },
    users: { users: [{ id: 1, username: 'demo', status: '1', roles: [] }] },
    definitions: { a1: canvas(false), a2: canvas(true), g1: geny() },
    config: { persistent_summary: { configs: [{ env_name: 'GUARDER_PROVIDER', current_value: 'demo-guard' }] } },
  };
  const status: Record<string, number | string> = { agents: 200, users: 200, definitions: 200, config: 200 };
  if (policies !== undefined) { data.agentPolicies = policies; status.agentPolicies = 200; }
  return {
    readAt: '2026-01-15T10:30:00+09:00', base: '', data, status, branches: { default: { branch: 'develop', from: '시험' } },
    ...(over ? { factOverlays: { develop: { 'set-canvasguard': over } } } : {}),
    ...(partial ? { partial: { agentPolicies: { kept: 2, total: 9 } } } : {}),
  };
}
const BY_ADMIN = {
  title: '에이전트별 가드레일 적용',
  props: { perAgent: 'agentPolicies', onGeny: true, exists: true, value: 'agent_policy', menu: '통제 정책 관리 > 에이전트별 관리', nodes: ['agents/xgen', 'agents/xgen_react', 'agents/geny'] },
};
const guardOf = (c: CaseData) => Object.fromEntries(['a1', 'a2', 'g1'].map((w) => [w, c.objects.find((o) => o.id === `wf-${w}`)?.props.guarder]));

test('가드레일: 노드마다 정하는 판은 캔버스 에이전트 노드의 「안전 필터 적용」 값이고, 에이전트별 관리 목록이 있어도 쓰지 않는다', () => {
  const c = fromAdminApis(guardRaw(undefined, { items: [{ workflow_id: 'a2', guarder_enabled: false }], total: 1 }), ADAPT);
  assert.deepEqual(guardOf(c), { a1: false, a2: true, g1: undefined });
  assert.equal(c.objects.find((o) => o.id === 'cp-guard')?.props.onGeny, false);
  const { findings } = judge(new World(c.objects, c.links));
  const f = findings.find((x) => x.rule === 'guarder-canvas');
  assert.deepEqual(f?.affected, ['wf-a1']);
  assert.equal(f?.title, '가드레일을 거치지 않는 캔버스 에이전트');
  assert.equal(f?.where, '캔버스 에이전트 노드');
  assert.ok(findings.some((x) => x.rule === 'guarder-geny'), 'Geny 실행에는 가드레일이 걸리지 않는다');
});

test('가드레일: 관리자가 에이전트별로 정하는 판은 그 목록 값이고(목록에 없으면 기본 적용), Geny 실행에도 걸린다', () => {
  const c = fromAdminApis(guardRaw(BY_ADMIN, { items: [{ workflow_id: 'a1', guarder_enabled: true }, { workflow_id: 'g1', guarder_enabled: false }], total: 2 }), ADAPT);
  // a1 은 노드 값이 꺼져 있어도 관리자 값(적용), a2 는 목록에 없어 기본 적용, g1 은 관리자가 끔
  assert.deepEqual(guardOf(c), { a1: true, a2: true, g1: false });
  assert.equal(c.objects.find((o) => o.id === 'cp-guard')?.props.onGeny, true);
  assert.equal(c.objects.find((o) => o.id === 'set-canvasguard')?.title, '에이전트별 가드레일 적용');
  const { findings } = judge(new World(c.objects, c.links));
  const f = findings.find((x) => x.rule === 'guarder-canvas');
  assert.deepEqual(f?.affected, ['wf-g1']);
  assert.equal(f?.title, '가드레일을 거치지 않는 에이전트');
  assert.equal(f?.where, '통제 정책 관리 > 에이전트별 관리');
  assert.match(f?.detail ?? '', /기본값은 적용/);
  assert.ok(!findings.some((x) => x.rule === 'guarder-geny'));
});

test('가드레일: 에이전트별 관리 목록을 읽지 못했으면 모르고, 일부만 읽었으면 목록에 없는 에이전트만 모른다', () => {
  assert.deepEqual(guardOf(fromAdminApis(guardRaw(BY_ADMIN), ADAPT)), { a1: undefined, a2: undefined, g1: undefined });
  const part = fromAdminApis(guardRaw(BY_ADMIN, { items: [{ workflow_id: 'g1', guarder_enabled: false }], total: 9 }, true), ADAPT);
  assert.deepEqual(guardOf(part), { a1: undefined, a2: undefined, g1: false });
});

// 에이전트 종류: 정의의 에이전트 노드를 설치의 노드 목록(이름 · 상태)으로 부른다. 목록을 못 읽은 설치는 저장된 노드 이름 가운데 가장 많은 것
function kindRaw(catalog?: unknown): AdminRaw {
  const one = (fn: string, name: string) => ({ id: `n-${fn}`, fn, name, params: {} });
  const data: Record<string, unknown> = {
    agents: { workflows: ['x1', 'x2', 'p1', 'g1', 'h1', 'r1', 'm1'].map((w) => ({ workflow_id: w, workflow_name: `데모 ${w}`, user_id: 1, deployment_stage: 'deployed' })) },
    users: { users: [{ id: 1, username: 'demo', status: '1', roles: [] }] },
    definitions: {
      // 사용자가 노드 이름을 바꾼 x2(「상담 에이전트」)가 있어도 저장된 이름 가운데 가장 많은 것은 「Agent Xgen」
      x1: { nodes: [one('agents/xgen', 'Agent Xgen')], edges: [] },
      x2: { nodes: [one('agents/xgen', '상담 에이전트')], edges: [] },
      m1: { nodes: [one('agents/xgen', 'Agent Xgen'), one('agents/harness', 'Agent Harness')], edges: [] },
      p1: { nodes: [one('agents/planflow', 'Agent Planflow')], edges: [] },
      g1: geny(),
      h1: { nodes: [one('agents/harness', 'Agent Harness')], edges: [] },
      r1: { nodes: [{ id: 'n1', fn: 'retrieval/search', name: '검색', params: {} }], edges: [] },
    },
  };
  const status: Record<string, number | string> = { agents: 200, users: 200, definitions: 200 };
  if (catalog !== undefined) { data.nodeCatalog = catalog; status.nodeCatalog = 200; }
  return { readAt: '2026-01-15T10:30:00+09:00', base: '', data, status, branches: { default: { branch: 'develop', from: '시험' } } };
}
const CATALOG = { items: [
  { id: 'agents/geny', nodeName: 'Agent Geny', nodeNameKo: '에이전트 Geny', catalogStatus: 'recommended', disable: false },
  { id: 'agents/xgen', nodeName: 'Agent Xgen', nodeNameKo: '에이전트 Xgen', catalogStatus: 'legacy', disable: false },
  { id: 'agents/planflow', nodeName: 'Agent Planflow', nodeNameKo: '에이전트 Planflow', catalogStatus: null, disable: true },
] };
const kindsOf = (c: CaseData) => Object.fromEntries(c.objects.filter((o) => o.type === 'Agent').map((o) => [o.id.slice(3), [o.props.kind, o.props.kindStatus ?? null]]));

test('에이전트 종류: 노드 목록의 이름 · 상태를 그대로 쓰고, 목록에 없는 노드 · 끈 노드 · 에이전트 노드가 없는 흐름을 가른다', () => {
  const c = fromAdminApis(kindRaw(CATALOG), ADAPT);
  assert.deepEqual(kindsOf(c), {
    x1: ['에이전트 Xgen', 'legacy'], x2: ['에이전트 Xgen', 'legacy'], p1: ['에이전트 Planflow', 'disabled'], g1: ['에이전트 Geny', 'recommended'],
    // 목록에 없는 노드는 노드 id 에 「노드 목록에 없음」, 두 노드를 쓰는 흐름은 두 이름과 낮은 상태
    h1: ['agents/harness', 'missing'], m1: ['agents/harness · 에이전트 Xgen', 'missing'],
    r1: ['에이전트 노드 없음', null],
  });
  assert.deepEqual(c.objects.find((o) => o.id === 'wf-m1')?.props.kindNodes, ['agents/harness', 'agents/xgen']);
  // 엔진(Geny 런타임 판정)은 그대로
  assert.equal(c.objects.find((o) => o.id === 'wf-g1')?.props.engine, 'geny');
  assert.equal(c.objects.find((o) => o.id === 'wf-x1')?.props.engine, 'canvas');
});

test('에이전트 종류: 노드 목록을 읽지 못한 설치는 저장된 노드 이름으로 부르고 상태는 비운다', () => {
  const c = fromAdminApis(kindRaw(), ADAPT);
  assert.deepEqual(kindsOf(c), {
    x1: ['Agent Xgen', null], x2: ['Agent Xgen', null], p1: ['Agent Planflow', null], g1: ['Geny', null],
    h1: ['Agent Harness', null], m1: ['Agent Harness · Agent Xgen', null], r1: ['에이전트 노드 없음', null],
  });
});

test('AI Chat 한도: 적용 대상 설정이 없거나 적용 안 함이면 게스트를 말하지 않고, 게스트만 대상인 판에서만 게스트를 가린다', () => {
  const on = (value?: string) => {
    const c = fromAdminApis(rawOf(vmList), ADAPT);
    c.objects = c.objects.filter((o) => o.props.key !== 'AI_CHAT_QUOTA_SCOPE');
    if (value !== undefined) c.objects.push({ id: 'set-aichatquota', type: 'Setting', title: 'AI Chat 토큰 한도 적용 대상', props: { key: 'AI_CHAT_QUOTA_SCOPE', value } });
    const w = new World(c.objects, c.links);
    const person = c.objects.find((o) => o.type === 'Person')!.id;
    const gap = judge(w).findings.find((f) => f.rule === 'aichat-quota');
    return { reason: judgeToken(w, person, 'a1', null, 'ai_chat').reason, detail: gap?.detail };
  };
  assert.equal(on().reason, 'AI Chat 한도 적용 안 함');
  assert.equal(on('off').reason, 'AI Chat 한도 적용 안 함');
  assert.doesNotMatch(on('off').detail ?? '게스트', /게스트/);
  assert.equal(on('guest').reason, 'AI Chat 한도는 게스트만 대상');
  assert.match(on('guest').detail ?? '', /게스트가 아닌 사용자가 AI Chat/);
});
