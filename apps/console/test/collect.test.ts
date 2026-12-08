/**
 * 제품 안 수집(src/product/collect.ts): 관리 API 를 가짜로 세워 GET 만 부르는지, 비밀값을 버리는지, 화면 계약대로 읽는지 본다.
 * 이름 · 값은 모두 지어낸 것이다.
 */

import { strict as assert } from 'node:assert';
import test from 'node:test';

import { activityCarry, collect, CollectError, systemPrompt, type Get, type ScreensDoc } from '../src/engine';

type Reply = { status: number; body?: unknown };
type Route = Reply | ((q: URLSearchParams) => Reply);

/** 경로 → 응답. 없는 경로는 404 */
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
const dayBefore = (n: number) => {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const pathsOf = (calls: string[]) => calls.map((c) => c.split('?')[0]);

test('비밀값: 설정 · 배포 키 · 카탈로그 접속 키 · 정의 속 비밀 칸은 「있는가」만 남는다', async () => {
  const { get } = fake({
    '/api/config/persistent': ok({
      persistent_summary: { configs: [
        { env_name: 'DEMO_API_KEY', current_value: 'planted-1', default_value: 'planted-2' },
        { env_name: 'DEMO_SMTP_PASSWORD', current_value: '  ', default_value: 'planted-3' },
        { env_name: 'DEMO_TITLE', current_value: 'Sample Console' },
      ] },
      categories: { mail: { configs: { DEMO_WEBHOOK_URL: { current_value: 'https://hooks.example.invalid/planted-4' }, DEMO_LIMIT: { current_value: 5 } } } },
    }),
    '/api/admin/agentflow/all-list': ok({ workflows: [{ workflow_id: 'wf-a', user_id: 7, deploy_key: 'planted-5', deployment_stage: 'idle' }], pagination: { total_count: 1 } }),
    '/api/admin/governance/monitoring/agentflows': ok({ workflows: [{ workflowId: 'wf-a', deployKey: 'planted-6', riskLevel: 'high' }] }),
    '/api/admin/llm-catalog': ok({ items: [{ id: 1, provider: 'custom', model_id: 'demo-model', workflow_count: 0,
      capabilities: { kind: 'chat', base_url: 'http://Model-Host.example.invalid:8000/v1', api_key: 'planted-7' } }] }),
    '/api/admin/agentflow/load/wf-a': ok({ content: { nodes: [{ id: 'n1', data: { id: 'agents/demo', nodeName: 'Demo', parameters: [
      { id: 'api_key', value: 'planted-8' }, { id: 'demo_model', value: 'demo-model' }, { id: 'base_url', value: 'http://planted-9.example.invalid' },
      { id: 'recipient', value: 'a@one.example, b@two.example;c@one.example' }, { id: 'system_prompt', value: 'planted-10' },
    ] } }], edges: [] } }),
  });
  const raw = await collect({ get, now: NOW });
  const cfg = raw.data.config;
  const rows = cfg.persistent_summary.configs;
  assert.deepEqual(rows[0], { env_name: 'DEMO_API_KEY', has_value: true });
  assert.deepEqual(rows[1], { env_name: 'DEMO_SMTP_PASSWORD', has_value: false });
  assert.equal(rows[2].current_value, 'Sample Console');
  assert.deepEqual(cfg.categories.mail.configs.DEMO_WEBHOOK_URL, { has_value: true });
  assert.equal(cfg.categories.mail.configs.DEMO_LIMIT.current_value, 5);
  assert.equal(raw.data.agents.workflows[0].has_deploy_key, true);
  assert.equal('deploy_key' in raw.data.agents.workflows[0], false);
  assert.equal(raw.data.riskAgents.workflows[0].has_deploy_key, true);
  assert.deepEqual(raw.data.llmCatalog.items[0].capabilities, { kind: 'chat', base_url_host: 'model-host.example.invalid', has_api_key: true });
  const params = raw.data.definitions['wf-a'].nodes[0].params;
  assert.deepEqual(params, { demo_model: 'demo-model', recipient_domains: ['one.example', 'two.example'], plain_secrets: ['api_key'], base_url_set: true });
  assert.ok(!JSON.stringify(raw).includes('planted'), '심은 비밀값이 결과 어디에도 없어야 한다');
});

test('읽기만 해도 감사 기록이 남는 경로는 부르지 않는다(quiet)', async () => {
  const screens: ScreensDoc = {
    screens: [
      { id: 'db-audit', title: 'DB 감사', scope: 'admin', menu: ['데이터', '감사'], apis: [{ method: 'GET', path: '/api/admin/database-audit/logs', operation: 'listDemoAudit', role: 'table' }] },
      { id: 'notices', title: '공지', scope: 'admin', menu: ['운영', '공지'], apis: [
        { method: 'GET', path: '/api/admin/notice/list', operation: 'listDemoNotices', role: 'table' },
        { method: 'POST', path: '/api/admin/notice', operation: 'createDemoNotice', role: 'button' },
      ] },
    ],
    skipped: ['못 읽은 계약'],
  };
  const { get, calls } = fake({ '/api/admin/notice/list': ok({ items: [{ id: 3, title: '점검 안내', is_pinned: true, deploy_key: 'dk-demo', has_key: true }], total: 1 }) });
  const raw = await collect({ get, now: NOW, screens });
  assert.equal(raw.status?.['screen:db-audit'], 'quiet');
  assert.ok(!calls.some((c) => c.startsWith('/api/admin/database-audit/')));
  assert.ok(calls.includes('/api/admin/notice/list?page=1&page_size=30&limit=30'));
  // 화면 목록 줄도 키 이름 칸의 값은 버리고 참거짓만 남긴다
  assert.deepEqual(raw.data['screen:notices'], { title: '공지', menu: ['운영', '공지'], writes: true, rows: [{ key: '3', title: '점검 안내', fields: { id: 3, is_pinned: true, has_key: true } }], total: 1 });
  assert.equal(raw.urls?.['screen:notices'], '/api/admin/notice/list');
  assert.ok(!raw.failed.includes('screen:db-audit'));
});

test('창 · 하위 화면 안에서만 부르는 GET 은 화면 목록으로 읽지 않는다(고른 항목 값이 있어야 부른다)', async () => {
  const screens: ScreensDoc = {
    screens: [
      { id: 'members', title: '구성원', scope: 'admin', menu: ['사용자', '구성원'], apis: [
        { method: 'GET', path: '/api/admin/member/move-preview', operation: 'previewDemoMove', role: 'region', entry: false },
        { method: 'GET', path: '/api/admin/member/list', operation: 'listDemoMembers', role: 'table', entry: true },
      ] },
      { id: 'stats', title: '실행 통계', scope: 'admin', menu: ['운영', '실행 통계'], apis: [{ method: 'GET', path: '/api/admin/run/performance', operation: 'getDemoPerformance', role: 'region', entry: false }] },
    ],
  };
  const { get, calls } = fake({ '/api/admin/member/list': ok({ items: [{ id: 1, is_active: true }], total: 1 }) });
  const raw = await collect({ get, now: NOW, screens });
  assert.ok(calls.includes('/api/admin/member/list?page=1&page_size=30&limit=30'));
  assert.ok(!pathsOf(calls).some((c) => c.endsWith('/move-preview') || c.endsWith('/performance')));
  assert.equal(raw.status?.['screen:stats'], undefined);
});

test('404 는 그 원본의 상태로 남고 값은 비며, get 이 던져도 수집은 계속된다', async () => {
  const { get } = fake({
    '/api/admin/approval/policies': ok({ policies: [] }),
    '/api/admin/roles': () => { throw new Error('연결 끊김'); },
  });
  const raw = await collect({ get, now: NOW });
  assert.equal(raw.status?.piis, 404);
  assert.equal(raw.data.piis, null);
  assert.equal(raw.status?.executionStats, 404);
  assert.equal('executionStats' in raw.data, false);
  assert.equal(raw.status?.roles, 0);
  assert.equal(raw.status?.approvalPolicies, 200);
  assert.ok(raw.failed.includes('piis') && raw.failed.includes('roles') && !raw.failed.includes('approvalPolicies'));
  assert.equal(raw.urls?.piis, '/api/config/piis/list');
});

test('결재 로그는 200건씩 끝까지, 에이전트 목록은 쪽 단위로 끝까지 읽는다', async () => {
  const all = Array.from({ length: 450 }, (_, i) => ({ id: i + 1, action_type: 'demo.action', target_ref: `workflow_id=wf-${i % 3}` }));
  const agents = Array.from({ length: 5 }, (_, i) => ({ workflow_id: `wf-${i}`, deployment_stage: 'idle' }));
  const { get, calls } = fake({
    '/api/admin/approval/log': (q) => {
      const off = Number(q.get('offset')), lim = Number(q.get('limit'));
      return ok({ rows: all.slice(off, off + lim), total: all.length });
    },
    '/api/admin/agentflow/all-list': (q) => {
      const page = Number(q.get('page'));
      return ok({ workflows: agents.slice((page - 1) * 2, page * 2), pagination: { total_count: agents.length } });
    },
  });
  const raw = await collect({ get, now: NOW });
  assert.deepEqual(calls.filter((c) => c.startsWith('/api/admin/approval/log')), [
    '/api/admin/approval/log?limit=200&offset=0', '/api/admin/approval/log?limit=200&offset=200', '/api/admin/approval/log?limit=200&offset=400']);
  assert.equal(raw.data.approvalLog.rows.length, 450);
  assert.equal(raw.data.approvalLog.total, 450);
  assert.equal(raw.status?.approvalLog, 200);
  assert.equal(raw.urls?.approvalLog, '/api/admin/approval/log');
  assert.deepEqual(calls.filter((c) => c.startsWith('/api/admin/agentflow/all-list')).map((c) => new URL(c, 'http://x.invalid').searchParams.get('page')), ['1', '2', '3']);
  assert.equal(raw.data.agents.workflows.length, 5);
});

test('정의는 결재 · 공유 · 배포 · 한도에 걸리는 에이전트만 읽는다', async () => {
  const ids = ['wf-deployed', 'wf-idle', 'wf-shared', 'wf-logref', 'wf-hot'];
  const { get, calls } = fake({
    '/api/admin/agentflow/all-list': ok({ workflows: [
      { workflow_id: 'wf-deployed', user_id: 1, deployment_stage: 'deployed' },
      { workflow_id: 'wf-idle', user_id: 2, deployment_stage: 'idle' },
      { workflow_id: 'wf-shared', user_id: 3, deployment_stage: 'idle', is_shared: true },
      { workflow_id: 'wf-logref', user_id: 4, deployment_stage: 'idle' },
      { workflow_id: 'wf-hot', user_id: 5, deployment_stage: 'idle' },
    ], pagination: { total_count: 5 } }),
    '/api/admin/approval/log': ok({ rows: [{ id: 1, target_ref: 'workflow_id=wf-logref,version=2' }], total: 1 }),
    '/api/agentflow/geny-resources/limits': ok({ items: [{ workflow_id: 'wf-hot', status: 'over' }, { workflow_id: 'wf-idle', status: 'ok' }] }),
    ...Object.fromEntries(ids.map((id) => [`/api/admin/agentflow/load/${id}`, ok({ content: { nodes: [], edges: [] } })])),
  });
  const raw = await collect({ get, now: NOW });
  assert.deepEqual(Object.keys(raw.data.definitions).sort(), ['wf-deployed', 'wf-hot', 'wf-logref', 'wf-shared']);
  assert.ok(!calls.some((c) => c.startsWith('/api/admin/agentflow/load/wf-idle')));
  assert.ok(calls.includes('/api/admin/agentflow/load/wf-shared?user_id=3'));
  assert.equal(raw.urls?.definitions?.startsWith('/api/admin/agentflow/load/'), true);
});

test('에이전트 목록은 엔진을 가리지 않고 읽고, 정의에는 캔버스 노드의 안전 필터 칸과 남긴 칸 이름(kept)을 둔다', async () => {
  const { get, calls } = fake({
    '/api/admin/agentflow/all-list': ok({ workflows: [
      { workflow_id: 'wf-geny', user_id: 1, deployment_stage: 'deployed', has_agent_geny: true },
      { workflow_id: 'wf-canvas', user_id: 2, deployment_stage: 'deployed', has_agent_geny: false },
    ], pagination: { total_count: 2 } }),
    '/api/admin/agentflow/load/wf-geny': ok({ content: { nodes: [], edges: [] } }),
    '/api/admin/agentflow/load/wf-canvas': ok({ content: { nodes: [{ id: 'n1', data: { id: 'agents/xgen', nodeName: 'Agent', parameters: [
      { id: 'use_guarder', value: true }, { id: 'default_prompt', value: '프롬프트 글' }] } }], edges: [] } }),
  });
  const raw = await collect({ get, now: NOW });
  const list = calls.filter((c) => c.startsWith('/api/admin/agentflow/all-list'));
  assert.ok(list.length > 0 && list.every((c) => !new URL(c, 'http://x.invalid').searchParams.has('node_type')));
  assert.deepEqual(Object.keys(raw.data.definitions).sort(), ['wf-canvas', 'wf-geny']);
  const def = raw.data.definitions['wf-canvas'];
  assert.equal(def.nodes[0].params.use_guarder, true);
  assert.ok(def.kept.includes('use_guarder'));
  // 프롬프트 글은 정의에 남지 않는다
  assert.ok(!JSON.stringify(def).includes('프롬프트 글'));
});

test('활동 기록은 오늘부터 30일을 하루씩 읽고, 넘친 날은 분류별로 다시 읽는다', async () => {
  const capped = dayBefore(3);
  const { get, calls } = fake({
    '/api/dashboard/admin-overview/logs': (q) => {
      const day = q.get('date_from');
      const cat = q.get('category');
      const page = Number(q.get('page'));
      if (day === capped && cat === 'all') return ok({ items: [], total: 1200, has_more: false, capped: true, categories: [{ key: 'audit', count: 2 }, { key: 'error', count: 0 }] });
      if (day === capped) return ok({ items: [{ id: `${day}-a1`, category: 'audit', detail: '/api/demo?x=1' }, { id: `${day}-a2`, category: 'audit' }], total: 2, has_more: false });
      if (day === dayBefore(0) && page === 1) return ok({ items: [{ id: 'e1', category: 'error', subject: '오류 문장', detail: '/api/demo' }], total: 2, has_more: true, categories: [{ key: 'error', count: 2 }] });
      return ok({ items: [{ id: `${day}-p${page}`, category: 'access', actor: 'demo-user' }], total: 1, has_more: false, categories: [{ key: 'access', count: 1 }] });
    },
  });
  const raw = await collect({ get, now: NOW });
  const reads = calls.filter((c) => c.startsWith('/api/dashboard/admin-overview/logs')).map((c) => new URL(c, 'http://x.invalid').searchParams);
  const days = [...new Set(reads.map((q) => q.get('date_from')))];
  assert.equal(days.length, 30);
  assert.deepEqual(days.sort().reverse(), Array.from({ length: 30 }, (_, i) => dayBefore(i)));
  assert.ok(reads.every((q) => q.get('date_from') === q.get('date_to') && q.get('page_size') === '100'));
  assert.ok(reads.some((q) => q.get('date_from') === capped && q.get('category') === 'audit'));
  assert.ok(!reads.some((q) => q.get('category') === 'error'));
  const act = raw.data.activity;
  assert.equal(act.windowDays, 30);
  assert.deepEqual(Object.keys(act.days), Array.from({ length: 30 }, (_, i) => dayBefore(i)));
  assert.equal(act.days[dayBefore(0)].final, false);
  assert.equal(act.days[dayBefore(1)].final, true);
  // 오늘은 두 쪽, 오류 줄은 제목(오류 문장)을 버린다
  assert.deepEqual(act.days[dayBefore(0)].items.map((x: { id: string }) => x.id), ['e1', `${dayBefore(0)}-p2`]);
  assert.equal('subject' in act.days[dayBefore(0)].items[0], false);
  assert.deepEqual(act.days[capped].items.map((x: { id: string }) => x.id), [`${capped}-a1`, `${capped}-a2`]);
  assert.equal(act.days[capped].items[0].detail, '/api/demo');
  assert.equal(raw.status?.activity, 200);
});

test('앞서 읽은 활동 기록의 확정된 날은 다시 읽지 않고 잇는다(오늘 · 확정 전 날 · 꼴이 다른 기록은 다시 읽는다)', async () => {
  const logs = (q: URLSearchParams) => ok({ items: [{ id: `${q.get('date_from')}-new`, category: 'access', actor: 'demo-user' }], total: 1, has_more: false, categories: [{ key: 'access', count: 1 }] });
  const first = fake({ '/api/dashboard/admin-overview/logs': logs });
  const before = await collect({ get: first.get, now: NOW });
  const carry = activityCarry(before);
  assert.ok(carry);
  // 오늘은 확정 전이라 잇지 않는다
  assert.equal(Object.keys(carry.days).length, 29);
  assert.ok(!(dayBefore(0) in carry.days));
  // 이틀 뒤 다시 읽기: 창 안의 확정된 날 27일은 잇고, 오늘 · 어제 · 앞 읽기의 오늘(확정 전이던 날)은 읽는다
  const later = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + 2, 9, 0, 0);
  const second = fake({ '/api/dashboard/admin-overview/logs': logs });
  const after = await collect({ get: second.get, now: later, carry });
  const read = second.calls.filter((c) => c.startsWith('/api/dashboard/admin-overview/logs')).map((c) => new URL(c, 'http://x.invalid').searchParams.get('date_from'));
  const day = (n: number) => { const d = new Date(later.getFullYear(), later.getMonth(), later.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  assert.deepEqual([...new Set(read)].sort(), [day(2), day(1), day(0)].sort());
  const act = after.data.activity;
  assert.equal(Object.keys(act.days).length, 30);
  // 이은 날은 앞 읽기의 줄 · 읽은 시각 그대로
  assert.deepEqual(act.days[day(5)].items, before.data.activity.days[day(5)].items);
  assert.equal(act.days[day(5)].readAt, before.data.activity.days[day(5)].readAt);
  assert.equal(act.days[day(0)].final, false);
  // 꼴이 다르면(옛 판이 자른 기록) 잇지 않고 30일을 다 읽는다
  const third = fake({ '/api/dashboard/admin-overview/logs': logs });
  await collect({ get: third.get, now: later, carry: { ...carry, format: 'old' } });
  assert.equal(new Set(third.calls.filter((c) => c.startsWith('/api/dashboard/admin-overview/logs')).map((c) => new URL(c, 'http://x.invalid').searchParams.get('date_from'))).size, 30);
});

test('활동 기록은 기다리는 다른 요청이 없을 때 보내고, 나머지를 다 읽은 때 활동 기록 없는 원본을 먼저 넘긴다', async () => {
  const log = Array.from({ length: 450 }, (_, i) => ({ id: i + 1, action_type: 'demo.action' }));
  const { get, calls } = fake({
    '/api/admin/approval/log': (q) => ok({ rows: log.slice(Number(q.get('offset')), Number(q.get('offset')) + Number(q.get('limit'))), total: log.length }),
    '/api/dashboard/admin-overview/logs': (q) => ok({ items: [{ id: `${q.get('date_from')}-1`, category: 'access', actor: 'demo-user' }], total: 1, has_more: false, categories: [{ key: 'access', count: 1 }] }),
  });
  const early: { raw: Awaited<ReturnType<typeof collect>>; calls: number }[] = [];
  const raw = await collect({ get, now: NOW, concurrency: 2, onEarly: (r) => early.push({ raw: r, calls: calls.length }) });
  const isAct = (c: string) => c.startsWith('/api/dashboard/admin-overview/logs');
  // 결재 로그의 다음 쪽(앞 쪽을 읽은 뒤에 정해지는 요청)이 줄 서 있던 활동 기록 30일보다 먼저 나간다
  const last = calls.indexOf('/api/admin/approval/log?limit=200&offset=400');
  assert.ok(last > 0);
  assert.ok(calls.slice(0, last).filter(isAct).length < 10, `결재 로그 마지막 쪽 앞의 활동 기록 요청 ${calls.slice(0, last).filter(isAct).length}개`);
  assert.equal(calls.filter(isAct).length, 30);
  // 먼저 넘긴 원본: 한 번, 활동 기록만 없고 나머지는 다 읽은 그대로
  assert.equal(early.length, 1);
  const e = early[0].raw;
  assert.ok(calls.slice(early[0].calls).some(isAct), '활동 기록 일부는 먼저 넘긴 뒤에 읽는다');
  assert.equal(e.data.activity, undefined);
  assert.equal(e.status?.activity, undefined);
  assert.equal(e.urls?.activity, undefined);
  assert.equal(e.data.approvalLog.rows.length, 450);
  const { activity, ...rest } = raw.data;
  assert.deepEqual(e.data, rest);
  assert.equal(Object.keys(activity.days).length, 30);
  assert.equal(raw.status?.activity, 200);
  // 넘기지 않으면 결과는 같다
  const plain = fake({
    '/api/admin/approval/log': (q) => ok({ rows: log.slice(Number(q.get('offset')), Number(q.get('offset')) + Number(q.get('limit'))), total: log.length }),
    '/api/dashboard/admin-overview/logs': (q) => ok({ items: [{ id: `${q.get('date_from')}-1`, category: 'access', actor: 'demo-user' }], total: 1, has_more: false, categories: [{ key: 'access', count: 1 }] }),
  });
  const again = await collect({ get: plain.get, now: NOW, concurrency: 2 });
  assert.deepEqual(again.data, raw.data);
});

test('목록 원본 대부분이 401 이면 빈 그래프 대신 unauthorized 를 던진다', async () => {
  const { get, calls } = fake({}, 401);
  await assert.rejects(collect({ get, now: NOW }), (e: unknown) => e instanceof CollectError && e.code === 'unauthorized');
  assert.ok(!calls.some((c) => c.startsWith('/api/dashboard/admin-overview/logs')), '상세 · 활동 기록은 부르지 않는다');
});

test('화면 계약을 주면 계약의 경로를 쓰고, 빠짐없이 읽은 계약에 없는 원본은 부르지 않는다', async () => {
  const screens: ScreensDoc = {
    screens: [{ id: 'roles', title: '역할', scope: 'admin', menu: ['사용자', '역할'], apis: [{ method: 'GET', path: '/api/admin/v2/roles', operation: 'getAllRoles', role: 'table' }] }],
    skipped: [],
  };
  const { get, calls } = fake({ '/api/admin/v2/roles': ok({ roles: [{ id: 1, name: '관리', permission_count: 0 }] }) });
  const raw = await collect({ get, now: NOW, screens });
  assert.equal(raw.status?.roles, 200);
  assert.equal(raw.urls?.roles, '/api/admin/v2/roles');
  assert.deepEqual(raw.data.rolePermissions, {});
  assert.equal(raw.status?.users, 'absent');
  assert.ok(!pathsOf(calls).includes('/api/admin/user/all-users'));
  // 함수 이름이 없는 원본(계약 밖)은 아는 경로로 읽는다
  assert.ok(pathsOf(calls).includes('/api/admin/permissions'));
  assert.ok(!raw.failed.includes('users'));
});

test('동시 요청은 concurrency 를 넘지 않고, 진행은 끝에 done === total', async () => {
  let inFlight = 0, peak = 0;
  let last: [number, number] = [0, 0];
  const get: Get = async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 1));
    inFlight--;
    return { status: 404, body: null };
  };
  await collect({ get, now: NOW, concurrency: 3, onProgress: (d, t) => { last = [d, t]; } });
  assert.ok(peak <= 3 && peak > 1, `peak ${peak}`);
  assert.equal(last[0], last[1]);
});

test('시스템 프롬프트: 에이전트 노드의 default_prompt(옛 캔버스 Agent) 또는 system_prompt 를 노드 순서대로 잇는다(tools/prompt_text.py 와 같은 규칙)', () => {
  const body = (nodes: unknown[]) => ({ content: { nodes } });
  const agent = (parameters: unknown[]) => ({ data: { functionId: 'agents', parameters } });
  assert.equal(systemPrompt(body([agent([{ id: 'system_prompt', value: ' 가 ' }, { id: 'x', value: 'y' }]),
    { data: { functionId: 'tools', parameters: [{ id: 'system_prompt', value: '도구' }] } }, agent([{ id: 'system_prompt', value: '나' }])])), '가\n\n나');
  assert.equal(systemPrompt(body([agent([{ id: 'system_prompt', value: null }])])), '');
  assert.equal(systemPrompt(body([agent([{ id: 'model', value: 'x' }])])), null);
  assert.equal(systemPrompt({}), null);
  assert.equal(systemPrompt(body([agent([{ id: 'default_prompt', value: ' 다 ' }])])), '다');
  assert.equal(systemPrompt(body([agent([{ id: 'system_prompt', value: '라' }, { id: 'default_prompt', value: '마' }])])), '마');
  assert.equal(systemPrompt(body([agent([{ id: 'system_prompt', value: '바' }, { id: 'system_prompt', value: '사' }])])), '사');
});

test('에이전트별 통제: 그 화면이 있는 판만 끝까지 읽고 에이전트 id 와 가드레일 적용 여부만 남기며, 화면이 없는 판은 부르지 않는다', async () => {
  const P = '/api/admin/governance/agentflow-approval/agent-policies/agents';
  const rows = Array.from({ length: 230 }, (_, i) => ({ workflow_id: `w${i}`, workflow_name: `데모 이름 ${i}`, user_id: 7, pii_excluded_count: 1, forbidden_excluded_count: 0, guarder_enabled: i !== 3 }));
  const route = (q: URLSearchParams) => { const o = Number(q.get('offset')), n = Number(q.get('limit')); return ok({ items: rows.slice(o, o + n), total: rows.length }); };
  const policyScreen: ScreensDoc = { screens: [{ id: 'gov-policy', title: '통제 정책 관리', scope: 'admin', menu: ['거버넌스', '통제 정책 관리'], apis: [
    { method: 'GET', path: P, operation: 'listAgentPolicyAgents', role: 'table', entry: false },
  ] }] };
  const a = fake({ [P]: route });
  const raw = await collect({ get: a.get, now: NOW, screens: policyScreen });
  assert.equal(raw.status?.agentPolicies, 200);
  assert.equal(raw.data.agentPolicies.items.length, 230);
  assert.ok(a.calls.some((u) => u.startsWith(P) && u.includes('offset=200')), '서버 상한(200)을 넘는 목록은 넘겨 읽는다');
  assert.deepEqual(raw.data.agentPolicies.items[3], { workflow_id: 'w3', guarder_enabled: false });
  assert.ok(!JSON.stringify(raw.data.agentPolicies).includes('데모 이름'), '에이전트 이름은 버린다');
  assert.ok(!raw.partial?.agentPolicies);
  // 그 화면이 없는 판(계약을 빠짐없이 읽었는데 그 요소가 없다)은 부르지 않는다
  const noticeScreen: ScreensDoc = { screens: [{ id: 'notices', title: '공지', scope: 'admin', menu: ['운영', '공지'], apis: [{ method: 'GET', path: '/api/admin/notice/list', operation: 'listDemoNotices', role: 'table' }] }] };
  const b = fake({ [P]: route });
  const none = await collect({ get: b.get, now: NOW, screens: noticeScreen });
  assert.ok(!pathsOf(b.calls).includes(P));
  assert.equal(none.status?.agentPolicies, 'absent');
  assert.ok(!none.failed.includes('agentPolicies'));
});

test('노드 목록: 그 화면이 있는 판만 관리자가 끈 노드까지 읽고, 에이전트 노드의 id · 이름 · 상태만 남긴다', async () => {
  const P = '/api/node/get';
  const body = [{ categoryId: 'xgen', functions: [
    { functionId: 'agents', functionName: 'Agents', nodes: [
      { id: 'agents/geny', nodeName: 'Agent Geny', nodeNameKo: '에이전트 Geny', catalogStatus: 'recommended', disable: false, usageLabelKo: '범용', parameters: [{ id: 'system_prompt', value: '비밀 지시' }], description_ko: '설명' },
      { id: 'agents/planflow', nodeName: 'Agent Planflow', nodeNameKo: '에이전트 Planflow', disable: true },
    ] },
    { functionId: 'tools', nodes: [{ id: 'tools/send_email', nodeName: 'Send Email', disable: false }] },
  ] }];
  const nodeScreen: ScreensDoc = { screens: [{ id: 'nodes', title: '노드 관리', scope: 'admin', menu: ['설정', '노드 관리'], apis: [{ method: 'GET', path: P, operation: 'getNodes', role: 'table' }] }] };
  const a = fake({ [P]: (q) => (q.get('include_disabled') === 'true' ? ok(body) : ok([])) });
  const raw = await collect({ get: a.get, now: NOW, screens: nodeScreen });
  assert.equal(raw.status?.nodeCatalog, 200);
  assert.deepEqual(raw.data.nodeCatalog, { items: [
    { id: 'agents/geny', nodeName: 'Agent Geny', nodeNameKo: '에이전트 Geny', catalogStatus: 'recommended', disable: false, usageLabelKo: '범용' },
    { id: 'agents/planflow', nodeName: 'Agent Planflow', nodeNameKo: '에이전트 Planflow', disable: true },
  ] });
  const noticeScreen: ScreensDoc = { screens: [{ id: 'notices', title: '공지', scope: 'admin', menu: ['운영', '공지'], apis: [{ method: 'GET', path: '/api/admin/notice/list', operation: 'listDemoNotices', role: 'table' }] }] };
  const b = fake({ [P]: () => ok(body) });
  const none = await collect({ get: b.get, now: NOW, screens: noticeScreen });
  assert.ok(!pathsOf(b.calls).includes(P));
  assert.equal(none.status?.nodeCatalog, 'absent');
});
