/**
 * 보완 항목을 묻는 말(src/model/search.ts): 화면 말 「보완 항목」과 예전 말 「통제 공백」을 같은 질문으로 읽는다.
 * 이름 · 값은 모두 지어낸 것이다.
 */

import { strict as assert } from 'node:assert';
import test from 'node:test';

import { ask, type Finding, type Obj, World } from '../src/engine';

const o = (id: string, title: string): Obj => ({ id, type: 'Agent', title, props: {} });
const w = new World([o('ag-1', '보고서 도우미'), o('ag-2', '일정 비서')], []);
const gap = { id: 'g1', rule: 'r', title: '결재 없이 공유된 에이전트', severity: 'high', kind: 'setting', category: 'approval', affected: ['ag-1'], anchor: 'ag-1', detail: '', fix: '', where: '' } as Finding;
const rows = (q: string) => ask(w, [gap], q)?.rows.map((r) => r.id);

test('보완 항목 · 통제 공백 어느 말로 물어도 같은 항목을 고르고, 답은 보완 항목으로 말한다', () => {
  assert.deepEqual(rows('보완 항목이 있는 에이전트'), ['ag-1']);
  assert.deepEqual(rows('통제 공백이 있는 에이전트'), ['ag-1']);
  assert.deepEqual(rows('보완 항목이 없는 에이전트'), ['ag-2']);
  assert.equal(ask(w, [gap], '보고서 도우미 보완 항목')?.text, '「보고서 도우미」의 보완 항목은 1건입니다.');
  assert.equal(ask(w, [gap], '보고서 도우미의 통제 공백')?.text, '「보고서 도우미」의 보완 항목은 1건입니다.');
});
