/**
 * 대시보드 수치의 바탕: 제품 역할 하나의 권한 범위(src/model/roleLayer.ts)와 담당자 관점으로 줄인 판(useOntology.ts scopeOntology).
 * 이름 · 값은 모두 지어낸 것이다.
 */

import { strict as assert } from 'node:assert';
import test from 'node:test';

import { type CaseData, type Finding, type Link, type Obj, type Ontology, roleLayer, rolesOf, scopeOntology, World } from '../src/engine';

const o = (id: string, type: string, props: Obj['props'] = {}): Obj => ({ id, type, title: id, props });
const l = (type: string, from: string, to: string): Link => ({ type, from, to });

const objects: Obj[] = [
  o('role-lead', 'Role'), o('role-dev', 'Role'),
  o('p-lead', 'Person'), o('p-dev', 'Person'), o('p-none', 'Person'),
  o('ag-dev', 'Agent', { stage: 'deployed' }), o('ag-shared', 'Agent'),
  o('mr-change', 'ManageRight', { menu: '결재 설정 > 결재선' }), o('mr-view', 'ManageRight', { menu: '보안 > 정책' }),
  o('line-1', 'ApprovalLine'), o('policy-1', 'ControlPolicy'),
  o('bundle-1', 'ToolBundle'), o('model-1', 'LlmModel'), o('cat-1', 'DataCategory'), o('quota-1', 'TokenQuotaPolicy'),
];
const links: Link[] = [
  l('hasRole', 'p-lead', 'role-lead'), l('hasRole', 'p-dev', 'role-dev'),
  l('supervises', 'role-lead', 'role-dev'),
  l('owns', 'p-dev', 'ag-dev'), l('sharedWith', 'ag-shared', 'role-lead'),
  l('mayChange', 'role-lead', 'mr-change'), l('mayView', 'role-lead', 'mr-view'), l('mayView', 'role-lead', 'mr-change'),
  l('governs', 'mr-change', 'line-1'), l('governs', 'mr-view', 'policy-1'), l('governs', 'mr-view', 'line-1'),
  l('allows', 'role-lead', 'bundle-1'), l('allowsModel', 'role-lead', 'model-1'), l('grantedTo', 'cat-1', 'role-lead'), l('limits', 'quota-1', 'role-lead'),
];
const gap = (id: string, anchor: string, affected: string[]): Finding => ({ id, rule: id, title: id, severity: 'high', kind: 'setting', category: 'approval', affected, anchor, detail: '', fix: '', where: '' } as Finding);

test('역할 층: 변경 권한이 바꾸는 통제와 조회 전용을 가르고, 감독하는 한 단계 아래 사람의 에이전트까지 범위에 넣는다', () => {
  const w = new World(objects, links);
  const layer = roleLayer(w, 'role-lead', [gap('g-line', 'line-1', ['line-1']), gap('g-other', 'p-none', ['p-none'])]);
  assert.ok(layer);
  assert.deepEqual(layer.members.map((x) => x.id), ['p-lead']);
  assert.deepEqual(layer.supervises.map((x) => x.id), ['role-dev']);
  // 조회 · 변경 둘 다 있는 권한은 변경으로만 센다
  assert.deepEqual(layer.rightsView.map((x) => x.id), ['mr-view']);
  assert.deepEqual(layer.canChange.map((x) => x.id), ['line-1']);
  // 변경으로 바꾸는 통제는 조회 전용에서 뺀다
  assert.deepEqual(layer.viewOnly.map((x) => x.id), ['policy-1']);
  assert.deepEqual(layer.menus, ['결재 설정 > 결재선', '보안 > 정책']);
  assert.deepEqual(layer.agents.map((x) => x.id).sort(), ['ag-dev', 'ag-shared']);
  assert.deepEqual([layer.bundles, layer.models, layer.dataCategories, layer.quotas].map((xs) => xs.map((x) => x.id)), [['bundle-1'], ['model-1'], ['cat-1'], ['quota-1']]);
  assert.deepEqual(layer.gaps.map((f) => f.id), ['g-line']);
  // 역할이 아닌 항목 · 없는 항목은 층이 없다
  assert.equal(roleLayer(w, 'p-lead'), null);
  assert.equal(roleLayer(w, 'nope'), null);
  // 구성원 많은 순, 같으면 이름 순
  assert.deepEqual(rolesOf(w).map((x) => x.id), ['role-dev', 'role-lead']);
});

test('담당자 관점: 그 관점의 종류만 남기고, 통제 공백은 기준 항목이 범위 안인 것만, 대상은 범위 안 것만 남긴다', () => {
  const data: CaseData = { id: 'live', name: '', short: '', basis: '', desc: '', objects, links, menus: [], baseline: { summary: '', bullets: [], options: [], patches: [] }, steps: {} };
  const world = new World(objects, links);
  const findings = [gap('g-person', 'p-none', ['p-none', 'ag-dev']), gap('g-line', 'line-1', ['line-1'])];
  const ont: Ontology = { data, base: world, world, findings, unjudged: [], baseFindings: findings, summaries: new Map(objects.map((x) => [x.id, { sub: '', chips: [] } as never])) };

  assert.equal(scopeOntology(ont, null), ont);
  assert.equal(scopeOntology(ont, 'nope'), ont);

  // 정보보호 담당자: 사용자 · 역할 · 관리 권한 · 데이터 분류 · 모델은 남고 에이전트 · 결재선은 빠진다
  const sec = scopeOntology(ont, 'security');
  const ids = new Set(sec.world.objects.map((x) => x.id));
  assert.ok(['p-lead', 'role-lead', 'mr-change', 'cat-1', 'model-1'].every((id) => ids.has(id)));
  assert.ok(!ids.has('ag-dev') && !ids.has('line-1'));
  assert.ok(sec.world.links.every((x) => ids.has(x.from) && ids.has(x.to)));
  assert.deepEqual(sec.findings.map((f) => f.id), ['g-person']);
  assert.deepEqual(sec.findings[0].affected, ['p-none']);
  assert.ok([...sec.summaries.keys()].every((id) => ids.has(id)));

  // 거버넌스 담당자: 결재선 공백은 남고 사용자 공백은 빠진다
  const gov = scopeOntology(ont, 'governance');
  assert.deepEqual(gov.findings.map((f) => f.id), ['g-line']);
  assert.ok(gov.world.has('ag-dev') && !gov.world.has('p-lead'));
});
