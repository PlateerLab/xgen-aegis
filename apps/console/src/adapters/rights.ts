// 설치의 관리 구조를 그 설치에서 읽어 옮긴다(손으로 적은 목록이 없다).
// - 관리 권한: 설치가 정의한 권한 자원과 행위(/api/admin/permissions)와 역할마다 부여된 권한(roles/{id}/permissions).
//   메뉴 이름은 그 설치가 돌리는 프론트 판의 권한 분류표(screens.json places), 화면이 있는지는 그 판의 화면 계약에서 본다.
// - 설정 분류: 설치가 가진 운영 설정 전부를 설치의 분류(config categories)대로 묶는다. 의미를 아는 설정(운영 설정 Object)은 그 분류에 잇는다.
import type { Obj } from '../model/world';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

interface Ctx {
  o: (id: string, type: string, title: string, props?: Obj['props']) => string;
  l: (type: string, from: string, to: string) => void;
  has: (id: string) => boolean;
  objects: Obj[];
  /** 그 설치의 프론트 판 화면 계약(tools/scan-screens.mjs 의 screens.json) */
  screens?: J;
}

/** 보는 행위: 이 밖의 행위(manage · write · update · delete · create · approve …)는 바꾸는 권한으로 센다(모르는 행위는 넓게 본다) */
const VIEW = new Set(['read', 'monitor']);
const isView = (action: string) => VIEW.has(action);
// 제품 설명의 긴 대시는 가운뎃점으로(공개 문구 표기)
const tidy = (s: string) => s.replace(/\s*—\s*/g, ' · ').trim();

export function addRights(d: Record<string, J>, ctx: Ctx): void {
  const perm = d.permissions;
  if (!perm) return;
  const acts = new Map<string, Map<string, string>>();
  const put = (r: unknown, a: unknown, desc: unknown) => {
    if (typeof r !== 'string' || !r || typeof a !== 'string' || !a) return;
    const m = acts.get(r) ?? new Map<string, string>();
    if (!m.get(a)) m.set(a, tidy(String(desc ?? '')));
    acts.set(r, m);
  };
  const defined: Record<string, [string, string][]> = perm.defined ?? {};
  Object.entries(defined).forEach(([r, xs]) => (xs ?? []).forEach((x) => put(r, x?.[0], x?.[1])));
  (perm.db ?? []).forEach((x: J) => put(x.resource, x.action, x.description));

  const places: Record<string, { path: string[] }> = ctx.screens?.places ?? {};
  const withScreen = new Set<string>(((ctx.screens?.screens ?? []) as J[]).flatMap((s) => [s.resource, ...(s.rights ?? [])]).filter(Boolean));
  // 역할 → 부여된 권한. 읽기만 있으면 조회, 그 밖의 행위가 하나라도 있으면 변경
  const grants: Record<string, string[]> = d.rolePermissions ?? {};
  const view = new Map<string, Set<string>>(), change = new Map<string, Set<string>>();
  Object.entries(grants).forEach(([rid, list]) => (list ?? []).forEach((p) => {
    const i = p.lastIndexOf(':');
    const r = p.slice(0, i), a = p.slice(i + 1);
    const to = isView(a) ? view : change;
    to.set(r, new Set([...(to.get(r) ?? []), rid]));
    put(r, a, '');
  }));

  // 이름: 제품 메뉴 이름. 한 메뉴를 여러 권한 자원이 같이 쓰면 설치가 적은 설명(「… 조회」 를 뗀 것)으로 가르고, 메뉴가 없으면 그 설명, 그것도 없으면 자원 키
  const descOf = (m: Map<string, string>) => (m.get('read') || [...m.values()].find(Boolean) || '').replace(/\s*(목록\s*)?조회$/, '').trim();
  const perSection = new Map<string, number>();
  acts.forEach((_m, r) => { const sec = places[r]?.path?.[1]; if (sec) perSection.set(sec, (perSection.get(sec) ?? 0) + 1); });
  const named = new Map<string, number>();
  const nameOf = new Map<string, string>();
  acts.forEach((m, r) => {
    const sec = places[r]?.path?.[1];
    // 설명이 메뉴 이름으로 시작하면(「Agent 관리 · 워크플로우 …」) 그 앞부분은 떼고 붙인다
    const desc = sec && descOf(m).startsWith(sec) ? descOf(m).slice(sec.length).replace(/^[\s·]+/, '') : descOf(m);
    const base = sec ? ((perSection.get(sec) ?? 0) > 1 && desc && desc !== sec ? `${sec} · ${desc}` : sec) : desc || r;
    nameOf.set(r, base);
    named.set(base, (named.get(base) ?? 0) + 1);
  });
  acts.forEach((m, r) => {
    const id = `mr-${r}`;
    const pl = places[r]?.path;
    const base = (named.get(nameOf.get(r)!) ?? 0) > 1 ? `${nameOf.get(r)} (${r})` : nameOf.get(r)!;
    const changers = [...(change.get(r) ?? [])].filter((rid) => ctx.has(`r-${rid}`));
    const viewers = [...(view.get(r) ?? [])].filter((rid) => ctx.has(`r-${rid}`) && !changers.includes(rid));
    ctx.o(id, 'ManageRight', /권한$/.test(base) ? base : `${base} 권한`, {
      resource: r,
      scope: r.startsWith('admin.') ? 'admin' : r.startsWith('main.') ? 'main' : 'other',
      menu: pl ? pl.join(' > ') : '',
      actions: [...m].map(([a, ds]) => (ds ? `${a}(${ds})` : a)).join(' · '),
      defined: r in defined,
      screen: withScreen.has(r),
      viewRoles: viewers.length,
      changeRoles: changers.length,
    });
    changers.forEach((rid) => ctx.l('mayChange', `r-${rid}`, id));
    viewers.forEach((rid) => ctx.l('mayView', `r-${rid}`, id));
  });
  // 역할의 권한 속성(「자원:행위」 목록)
  ctx.objects.filter((x) => x.type === 'Role').forEach((x) => {
    const rid = x.id.slice(2);
    if (grants[rid]) x.props.permissions = grants[rid];
  });
}

function shown(row: J): string {
  if (row && 'has_value' in row && !('current_value' in row)) return row.has_value ? '(비밀값 있음)' : '(비밀값 없음)';
  const v = row?.current_value;
  if (v === null || v === undefined || v === '') return '(비어 있음)';
  if (typeof v === 'boolean') return v ? '켜짐' : '꺼짐';
  if (typeof v === 'number') return String(v);
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  // 비밀 이름이 아니어도 인증서 · 키 모양이면 값을 싣지 않는다
  if (/-----BEGIN|PRIVATE KEY/.test(s)) return '(인증서 · 키 값 있음)';
  if (ADDRESS.test(s)) return '(주소)';
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}

// 설정 값의 공개 표기: 비밀값은 있음 · 없음, 주소 · 메일 · IP 는 가린다, 긴 글은 줄인다
const ADDRESS = /:\/\/|@|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.[a-z]{2,}\b/i;
// ── 운영 설정: 설치의 설정 카탈로그(키 · 현재값 · 기본값 · 이름표 · 설명 · 선택지)에서 키마다 하나 ──
/** 설치가 적은 글(설명 · 이름표) 속 주소 · 메일 · IP 를 가린다 */
const maskText = (t: string) => t
  .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)"'`,]+/gi, '(주소)')
  .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '(주소)')
  .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '(주소)')
  .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi, (m) => (/^[\w-]+\.(py|ts|js|json|yaml|yml|md)$/i.test(m) ? m : '(주소)'));
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = (v: J): string => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'boolean' || typeof v === 'number' ? String(v) : JSON.stringify(v));
/** 규칙이 비교하는 값: 비밀값은 있음(set) · 없음(''), 주소 · 메일 · IP 는 가리되 비어 있음 · 모두(*)는 그대로 */
export function settingValue(row: J): string {
  if (row && 'has_value' in row && !('current_value' in row)) return row.has_value ? 'set' : '';
  const s = plain(row?.current_value);
  if (s === '' || s === '*') return s;
  if (/-----BEGIN|PRIVATE KEY/.test(s)) return 'set';
  return ADDRESS.test(s) ? '(주소)' : s;
}
/** 선택지: 설치가 이름표를 주면 그것, 값만 주면 설명의 「값=뜻」 앞부분(없으면 값 그대로) */
function optionsOf(row: J): { values: string[]; labels: string[] } | undefined {
  const opts: J[] = Array.isArray(row?.options) ? row.options : [];
  if (!opts.length) return undefined;
  const desc = String(row?.description ?? '');
  const values = opts.map((x) => plain(typeof x === 'object' && x ? x.value : x));
  const labels = opts.map((x, i) => {
    if (typeof x === 'object' && x?.label) return maskText(tidy(String(x.label)));
    const m = new RegExp(`(?:^|[\\s.(·,])${esc(values[i])}\\s*=\\s*([^.;,\\n(]+)`).exec(desc);
    const t = m ? m[1].trim().replace(/(합니다|입니다|됩니다)$/, '').trim() : '';
    return t ? maskText(t.length > 28 ? `${t.slice(0, 28)}…` : t) : values[i];
  });
  return { values, labels };
}
/** 0 의 뜻: 설명의 「0 = 비활성」 · 「0 이면 기능을 끕니다」 */
function zeroOf(desc: string): string | undefined {
  const m = /(?:^|[^0-9.])0\s*(?:=|이면|은|:)\s*([^.;,\n(]+)/.exec(desc);
  return m ? `0(${m[1].trim().replace(/(합니다|입니다|됩니다)$/, '').trim()})` : undefined;
}
/** 설치의 설정 카탈로그를 운영 설정 Object 로 옮긴다. 이미 있는 설정(관리 API · 제품 사실)은 그 키의 설치 값으로 덮는다
 * (제품에 없다고 적은 사실도 설치에 그 키가 있으면 있는 설정이 된다). menuOf 는 그 설정을 보이는 화면(설정 키 → 메뉴, 모르면 '') */
export function addSettings(d: Record<string, J>, ctx: Ctx & { menuOf: (key: string) => string; idOf: (key: string) => string }): void {
  const cats: Record<string, J> = d.config?.categories ?? {};
  const byKey = new Map(ctx.objects.filter((x) => x.type === 'Setting').map((x) => [String(x.props.key), x]));
  Object.entries(cats).forEach(([cat, c]) => Object.entries((c?.configs ?? {}) as Record<string, J>).forEach(([k, row]) => {
    const secret = !!row && 'has_value' in row && !('current_value' in row);
    const desc = row?.description ? maskText(tidy(String(row.description))) : '';
    const op = secret ? undefined : optionsOf(row);
    const props: Obj['props'] = Object.fromEntries(Object.entries({
      key: k, value: settingValue(row), exists: true, readFrom: 'catalog', category: cat, menu: ctx.menuOf(k) || undefined,
      desc: desc || undefined, defaultValue: secret ? undefined : settingValue({ current_value: row?.default_value }),
      optionValues: op?.values, optionLabels: op?.labels, zero: zeroOf(desc), secret: secret || undefined,
    }).filter(([, v]) => v !== undefined && v !== '')) as Obj['props'];
    if (props.value === undefined) props.value = '';
    const s = byKey.get(k);
    if (s) {
      // 설치 값이 사실을 대신한다: 없다는 설명 · 실패한 경우 통과(값이 정한다) · 판 표시는 뗀다
      ['behavior', 'failOpen', 'unread', 'unverified', 'codeDefault'].forEach((x) => delete s.props[x]);
      Object.assign(s.props, props);
      if (row?.label) s.title = maskText(tidy(String(row.label)));
    } else {
      ctx.o(ctx.idOf(k), 'Setting', maskText(tidy(String(row?.label || k))), props);
    }
  }));
}

export function addSettingGroups(d: Record<string, J>, ctx: Ctx): void {
  const cats: Record<string, J> = d.config?.categories ?? {};
  const settingByKey = new Map(ctx.objects.filter((x) => x.type === 'Setting').map((x) => [String(x.props.key), x]));
  Object.entries(cats).forEach(([cat, c]) => {
    const rows = Object.entries((c?.configs ?? {}) as Record<string, J>);
    if (!rows.length) return;
    const id = `sg-${cat}`;
    const changed = rows.filter(([, r]) => 'current_value' in r && JSON.stringify(r.current_value) !== JSON.stringify(r.default_value)).length;
    ctx.o(id, 'SettingGroup', `${cat} 설정`, {
      category: cat,
      count: rows.length,
      changed,
      items: rows.map(([k, r]) => `${tidy(String(r?.label || k))} = ${shown(r)}`).join('\n'),
    });
    rows.forEach(([k]) => {
      const s = settingByKey.get(k);
      if (!s) return;
      s.props.category = cat;
      ctx.l('inGroup', s.id, id);
    });
  });
}
