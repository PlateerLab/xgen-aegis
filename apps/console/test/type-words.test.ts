/**
 * 종류를 가리키는 말(src/model/search.ts): 손으로 만든 별칭 표 없이 스키마의 종류 이름 · id 로만 종류를 정하고,
 * 그 밖의 말로는 틀린 확정 답을 내지 않고 대화 모델에 넘긴다(generic). 이름 · 값은 모두 지어낸 것이다.
 */

import { strict as assert } from 'node:assert';
import test from 'node:test';

import { ask, examples, GROUPS, type Link, type Obj, World } from '../src/engine';

const o = (id: string, type: string, title: string, props: Obj['props'] = {}): Obj => ({ id, type, title, props });
const uses = (from: string, to: string): Link => ({ type: 'uses', from, to });

const w = new World([
  o('ag-1', 'Agent', '보고서 도우미'),
  o('ag-2', 'Agent', '일정 비서'),
  o('mcp-1', 'McpServer', '사내 문서 MCP'),
  // 「MCP 서버」 안의 「mcp」 와 같은 키 · 이름의 항목
  o('tb-mcp', 'ToolBundle', '외부 MCP 서버', { key: 'mcp' }),
  o('rk-mcp', 'ResourceKind', 'MCP', { key: 'mcp' }),
  o('aa-1', 'ApprovalAction', '에이전트 배포', { exists: true }),
  o('aa-2', 'ApprovalAction', '데이터 반출', { exists: false }),
], [uses('ag-1', 'mcp-1')]);
const a = (q: string) => ask(w, [], q);

test('여러 낱말 종류 이름 안의 항목 이름 · 종류 이름의 한 낱말은 항목으로 읽지 않는다', () => {
  const r = a('MCP 서버를 쓰는 에이전트');
  assert.equal(r?.generic, undefined);
  assert.deepEqual(r?.rows.map((x) => x.id), ['ag-1']);
  assert.deepEqual(a('MCP 서버를 쓰지 않는 에이전트')?.rows.map((x) => x.id), ['ag-2']);
});

test('「제품에 없는 · 기능이 없는」 조건은 속성 이름표가 아니라 키(exists)로 찾는다', () => {
  for (const q of ['제품에 없는 결재 대상 행위', '기능이 없는 결재 대상 행위']) {
    const r = a(q);
    assert.ok(r && !r.generic, q);
    assert.deepEqual(r.rows.map((x) => x.id), ['aa-2'], q);
  }
});

test('그룹 지표는 그룹 이름으로 답하고, 그룹의 예전 이름으로 물어도 같은 지표로 읽는다', () => {
  const asset = GROUPS.find((g) => g.id === 'asset')!;
  assert.ok(asset.former?.includes('자산'));
  const now = a(`${asset.label}이 가장 많은 에이전트`);
  const old = a('자산이 가장 많은 에이전트');
  assert.ok(now && !now.generic && old && !old.generic);
  assert.equal(now.text, old.text);
  assert.ok(now.text.startsWith(`${asset.label}이 가장 많은 에이전트는`));
});

test('조사와 같은 글자로 끝나는 낱말은 끝 글자까지 떼지 않는다(「한도가」 의 「도」)', () => {
  const limits = new World([o('set-1', 'Setting', '에이전트별 토큰 한도', { key: 'A_LIMIT', exists: true }), o('set-2', 'Setting', '전체 토큰 한도', { key: 'B_LIMIT', exists: true }), o('r-1', 'Role', '심사부')], []);
  const r = ask(limits, [], '토큰 한도가 걸린 역할은?');
  assert.ok(r && r.text.includes('「토큰한도」'), r?.text);
  // 조사 없이 끝 글자가 조사와 같은 말, 조사가 두 겹인 말
  const bare = ask(limits, [], '토큰 한도 걸린 역할은?');
  assert.ok(bare && bare.text.includes('「토큰한도」'), bare?.text);
  const twice = ask(limits, [], '토큰 한도에서 걸린 역할은?');
  assert.ok(twice && twice.text.includes('「토큰한도」'), twice?.text);
});

test('자주 쓰는 질문: 모델 id 가 빈 값이면 모델 이름으로 묻고, 이름도 없으면 그 질문을 만들지 않는다', () => {
  const ag = o('a-1', 'Agent', '상담 봇');
  const named = examples(new World([ag, o('m-1', 'LlmModel', 'auto · 기본', { modelId: '' })], [uses('a-1', 'm-1')]));
  assert.ok(named.some((q) => q.startsWith('auto · 기본') && q.includes('쓰는 에이전트 중 위험도 평가가 없는')), named.join(' | '));
  const blank = examples(new World([ag, o('m-1', 'LlmModel', '', { modelId: '' })], [uses('a-1', 'm-1')]));
  assert.ok(!blank.some((q) => q.startsWith('를') || q.startsWith('을')), blank.join(' | '));
});
