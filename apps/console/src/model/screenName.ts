// 말 속의 관리 화면 이름 → 화면 메뉴. 사용자 화면(scope main)은 관제 창에 띄우지 않아 뺀다.
import type { Menu } from './world';

// 띄어쓰기 · 빗금 · 물음표는 화면 이름을 가르지 않는다(「역할 권한 관리」 = 「역할/권한 관리」)
const flat = (x: string) => x.toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
const page = (m: Menu) => flat(m.menu.split('>').pop() ?? '');

/** 질문이 열어 달라고 한 관리 화면: 화면 이름만 적었거나, 이름과 함께 열기 · 보기를 말했거나, 이름으로 시작해 어디인지 물었을 때(이름이 겹치면 가장 긴 이름) */
export function screenCalled(menus: Menu[], q: string): string | null {
  const said = flat(q);
  const opens = /(열어|화면|보여|띄워|가자|들어가)/.test(q);
  const where = /(어디|어딨)/.test(q);
  const hits = menus.filter((m) => m.scope !== 'main' && page(m) && (said === page(m) || (page(m).length >= 3 && ((opens && said.includes(page(m))) || (where && said.startsWith(page(m)))))));
  return hits.sort((a, b) => page(b).length - page(a).length)[0]?.menu ?? null;
}

/** 답 글이 「」 안에 이름을 적은 관리 화면. 여럿을 적었으면 어느 화면을 말하는지 정할 수 없어 null */
export function screenNamed(menus: Menu[], text: string): string | null {
  const said = new Set([...text.matchAll(/「([^」]+)」/g)].map((m) => flat(m[1])));
  const hits = menus.filter((m) => m.scope !== 'main' && page(m) && (said.has(flat(m.menu)) || said.has(page(m))));
  return hits.length === 1 ? hits[0].menu : null;
}
