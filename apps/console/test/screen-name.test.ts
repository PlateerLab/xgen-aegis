/** 말 속의 관리 화면 이름으로 화면을 여는 규칙. 메뉴는 모두 지어낸 것이다. */

import { strict as assert } from 'node:assert';
import test from 'node:test';

import { screenCalled, screenNamed } from '../src/model/screenName';

const menus = [
  { menu: '사용자 / 접근제어 > 역할/권한 관리', scope: 'admin' },
  { menu: '환경 설정 > 전체 설정', scope: 'admin' },
  { menu: '데이터 관리 > DB 연결', scope: 'admin' },
  { menu: '지식 운영 > DB 연결 기록', scope: 'admin' },
  { menu: '작업실 > 채팅 이력', scope: 'main' },
].map((m) => ({ ...m, types: [] })) as never;

test('화면 이름으로 물으면 그 관리 화면을 연다: 이름만, 이름 + 열기 · 보기, 이름으로 시작해 어디', () => {
  assert.equal(screenCalled(menus, '전체 설정'), '환경 설정 > 전체 설정');
  assert.equal(screenCalled(menus, '전체 설정 어디 있어?'), '환경 설정 > 전체 설정');
  assert.equal(screenCalled(menus, '역할 권한 관리 화면 열어줘'), '사용자 / 접근제어 > 역할/권한 관리');
  assert.equal(screenCalled(menus, 'DB 연결 기록 보여줘'), '지식 운영 > DB 연결 기록');
  // 이름이 들어 있어도 항목을 묻는 말이면 열지 않는다
  assert.equal(screenCalled(menus, 'DB 연결을 쓰는 에이전트는?'), null);
  assert.equal(screenCalled(menus, '에이전트가 쓰는 DB 연결은 어디야'), null);
  assert.equal(screenCalled(menus, '채팅 이력 열어줘'), null);
});

test('답이 「화면 이름」 하나를 짚으면 그 화면, 여럿이면 열지 않는다', () => {
  assert.equal(screenNamed(menus, '「역할/권한 관리」 화면에서 바꿀 수 있습니다.'), '사용자 / 접근제어 > 역할/권한 관리');
  assert.equal(screenNamed(menus, '「환경 설정 > 전체 설정」에서 확인하십시오.'), '환경 설정 > 전체 설정');
  assert.equal(screenNamed(menus, '「전체 설정」이나 「DB 연결」에서 확인하십시오.'), null);
  assert.equal(screenNamed(menus, '연결된 항목이 없습니다.'), null);
});
