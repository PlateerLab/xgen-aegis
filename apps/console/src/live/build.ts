// 판 만들기: 관리 API 원본(collect.ts) → 어댑터 → 관리 화면 잇기(화면 계약) → 앞 판과 비교 → 화면이 보는 판(LiveSnapshot).
// 관리자 화면 안에서 돈다(Web Worker). 제품 사실은 사실을 읽은 가지(develop) 코드 기준으로 판정하고, 서버가 자기 커밋을 알려 주지 않아 이 서버 판은 미확인으로 적는다.
// 붙인 곳이 자기 가지의 코드로 다시 확인한 사실(facts)을 넘기면 그 가지 기준으로 판정한다.
// 이름은 가리지 않는다: 관리자가 자기 권한으로 읽은 것을 자기 화면에 보인다.
import { diffSnapshots, fromAdminApis, isEmptyChange, type AdaptOptions, type AdminRaw, type LiveSnapshot } from '../adapters/xgenAdmin';
import { FACT_BASIS } from '../cases/geny';
import { runChecks } from '../model/checks';
import { judge, evaluate } from '../model/rules';
import { BASE_TYPE_IDS, LT, OBJECT_TYPES, OT, inheritedProps } from '../model/schema';
import { World, type CaseData, type Link, type Obj } from '../model/world';
import type { ScreensDoc } from './collect';

/** 붙인 곳은 관리자가 자기 권한으로 읽은 것을 자기 화면에 보이므로 이름을 가리지 않는다 */
const ADAPT: AdaptOptions = { mask: false };

type J = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Screen = ScreensDoc['screens'][number];
type Api = Screen['apis'][number];

// 화면 계약 요소 역할 중 「고르는 칸」(선택 · 필터 · 검색 · 입력). 이 칸이 부르는 GET 은 고를 거리를 읽는 것이라 화면 목록과 가른다
const PICK_ROLES = new Set(['switch', 'checkbox', 'combobox', 'listbox', 'radio', 'radiogroup', 'textbox', 'spinbutton', 'searchbox']);

/** 제품 가지 하나에서 다시 확인한 사실: 가지 이름 · 근거 판 표시 글 · 근거 줄 확인 결과(tools/scan-facts.mjs) · 그 가지에 없거나 다른 사실(AdminRaw.factOverlays 의 한 가지) */
export interface HostFacts {
  branch: string;
  from: string;
  results: Record<string, string>;
  overlays?: NonNullable<AdminRaw['factOverlays']>[string];
}

export interface BuildInput {
  raw: AdminRaw;
  screens: ScreensDoc | null;
  /** 앞 판(이 브라우저에 남긴 것). 바뀐 것 이력을 잇는다 */
  prev?: LiveSnapshot | null;
  /** 붙인 곳이 자기 제품 가지의 코드로 다시 확인한 사실. 없으면 사실을 읽은 가지(develop) 기준으로 판정한다 */
  facts?: HostFacts | null;
  /** 진행 알림(단계 이름) */
  onStep?: (step: string) => void;
}

export interface BuildResult {
  snap: LiveSnapshot;
  /** 정합성 검사 오류(있어도 판은 보인다: 관리자가 읽은 것을 숨기지 않는다) */
  errors: string[];
}

// 경로 맞추기: 화면 계약의 경로 변수({id} · ${id} · :id)는 아무 마디와 맞는다
const segs = (p: string) => p.split('?')[0].replace(/\/+$/, '').split('/');
const param = (s: string) => /^(\{.*\}|\$\{.*\}|:\w+|<.*>|\[.*\])$/.test(s);
// 같은 자원을 다루는 API: 원본 경로와 마지막 마디만 다르거나(목록 · 단건) 그 아래. 「/api/<영역>」 만 같은 것은 빼고 본다
const kin = (tpl: string, path: string) => {
  const a = segs(tpl), b = segs(path);
  let n = 0;
  while (n < Math.min(a.length, b.length) && (a[n] === b[n] || param(a[n]))) n++;
  return n >= Math.max(b.length - 1, 4);
};

export function buildSnapshot({ raw: input, screens: screensIn, prev = null, facts = null, onStep }: BuildInput): BuildResult {
  const step = (s: string) => onStep?.(s);
  // 제품 안에서 도는 판이라 사실을 읽은 가지(develop)로 판정한다. 다만 서버가 자기 커밋을 알려 주지 않아 이 서버가 그 판인지는 확인하지 못한다:
  // 근거 줄 확인 결과를 비워 두어(모두 unknown) 코드 사실마다 「근거 재확인 필요」(staleRefs)를 달고, 보완 항목은 그대로 내되 근거가 이 서버 판 미확인임을 적는다.
  // 붙인 곳이 자기 가지에서 다시 확인한 사실을 넘기면 그 가지로 판정한다: 근거가 확인되지 않은 사실은 판정에 쓰지 않고, 그 가지에 없는 사실은 뺀다
  const raw: AdminRaw = {
    ...input, data: { ...input.data }, urls: { ...(input.urls ?? {}) },
    ...(facts
      ? { branches: { default: { branch: facts.branch, from: facts.from } }, facts: { results: facts.results }, factOverlays: { [facts.branch]: facts.overlays ?? {} } }
      : { branches: { default: { branch: FACT_BASIS.branch, from: `${FACT_BASIS.branch} 코드 기준(서버가 커밋을 알려 주지 않아 이 서버 판 미확인)` } }, facts: { results: {} } }),
  };
  const status = raw.status ?? {};
  const bad = Object.entries(status).filter(([, s]) => s !== 200 && s !== 'quiet' && s !== 'absent');
  const quiet = Object.entries(status).filter(([, s]) => s === 'quiet').map(([k]) => k);
  const absent = Object.entries(status).filter(([, s]) => s === 'absent').map(([k]) => k);
  const urls = raw.urls as Record<string, string>;

  // 항목마다 그 항목을 만들거나 값을 보태는 원본 키, 그중 그 키를 빼면 항목이 아예 사라지는 키
  const feedersOf = new Map<string, string[]>();
  const makersOf = new Map<string, string[]>();
  // 관리 화면 목록: 설치가 정의한 권한 목록에 권한 자원이 없는 화면은 이 설치에 없는 화면이다
  const screensDoc = screensIn ? { ...screensIn, screens: [...screensIn.screens] } : null;
  const envRes = new Set<string>([
    ...Object.keys(raw.data.permissions?.defined ?? {}),
    ...((raw.data.permissions?.db ?? []) as J[]).map((x) => x.resource),
    ...Object.values((raw.data.rolePermissions ?? {}) as Record<string, J[]>).flat().map((p) => String(p).replace(/:[^:]*$/, '')),
  ].filter(Boolean));
  const notHere = screensDoc && envRes.size ? screensDoc.screens.filter((x) => x.resource && !envRes.has(x.resource)) : [];
  if (screensDoc) {
    screensDoc.screens = screensDoc.screens.filter((x) => !notHere.includes(x));
    raw.screens = screensDoc;
  }
  step('그래프');
  let c: CaseData = fromAdminApis(raw, ADAPT);
  // 화면 목록(screen:*)이 다른 원본과 같은 경로이고 그 원본이 이미 항목을 만들면 그 화면 목록은 뺀다(같은 자원을 두 번 올리지 않는다)
  {
    const same = (a: string, b: string) => String(a).split('?')[0].replace(/\/+$/, '') === String(b).split('?')[0].replace(/\/+$/, '');
    const own = (objs: Obj[]) => objs.filter((o) => !String(o.type).startsWith('Scr_')).length;
    const baseN = own(c.objects);
    const makesItems = new Map<string, boolean>();
    const makes = (k: string) => {
      if (!makesItems.has(k)) {
        let n = baseN;
        try { n = own(fromAdminApis({ ...raw, data: { ...raw.data, [k]: undefined } }, ADAPT).objects); } catch { n = -1; }
        makesItems.set(k, n < baseN);
      }
      return makesItems.get(k)!;
    };
    const dup = Object.keys(urls).filter((s) => s.startsWith('screen:') && raw.data[s] && Object.keys(urls).some((k) => !k.startsWith('screen:') && same(urls[s], urls[k]) && makes(k)));
    if (dup.length) {
      dup.forEach((s) => { raw.data[s] = undefined; delete urls[s]; });
      c = fromAdminApis(raw, ADAPT);
    }
  }
  // 일부만 읽은 원본: 그 원본이 만드는 항목의 종류와 연결에만 단다(그 원본을 빼고 어댑터를 다시 돌려 사라지는 것).
  // 값만 보태는 원본(에이전트 컴퓨터 목록 → 에이전트의 일하는 곳)은 못 읽은 항목의 값이 비어 그 항목이 판정 불가로 드러나므로 종류에 달지 않는다.
  // 그 종류를 훑은 규칙은 「일부만 읽음」(공백이 없으면 판정 불가). 읽은 수 · 전체 수는 항목에 두지 않는다(새로 고칠 때마다 늘어 바뀐 것으로 세지 않게).
  // 관리 화면 잇기(아래)가 더하는 연결과 섞이지 않게 어댑터 결과만으로 여기서 정하고, 표시는 판정 직전에 단다
  const lk = (x: Link) => `${x.type}|${x.from}|${x.to}`;
  const madeBy = new Map<string, string[]>();
  const partialTypes = new Set<string>();
  const partialLinks = new Set<string>();
  Object.keys(raw.partial ?? {}).forEach((k) => {
    let n: CaseData;
    try { n = fromAdminApis({ ...raw, data: { ...raw.data, [k]: undefined } }, ADAPT); } catch { return; }
    const ids = new Set(n.objects.map((o) => o.id));
    const links = new Set(n.links.map(lk));
    const types = new Set(c.objects.filter((o) => !ids.has(o.id)).map((o) => o.type));
    const lost = c.links.filter((x) => !links.has(lk(x)));
    types.forEach((t) => partialTypes.add(t));
    lost.forEach((x) => partialLinks.add(lk(x)));
    madeBy.set(k, [...types, ...new Set(lost.map((x) => x.type))]);
  });
  // 원본 키 → 그 원본이 만드는(가장 가까운) 종류, 그 원본을 읽는 관리 화면. 일부만 읽은 원본을 화면에 업무 이름으로 적을 때 쓴다
  const sourceHome = new Map<string, string>();
  const sourceMenu = new Map<string, string>();
  step('관리 화면 잇기');
  const menus = screensDoc ? screenMenus(screensDoc.screens) : prev?.menus ?? [];
  // 바꾸는 통제: 통제 항목마다 그 항목을 다루는 관리 화면에서 그 항목을 바꾸는 데 드는 권한
  {
    const byId = new Map((screensDoc?.screens ?? []).map((x) => [x.id, x]));
    const byMenu = new Map(menus.map((m) => [m.menu, m]));
    const home = new Map<string, J>();
    menus.forEach((m: J) => (m.primary ?? []).forEach((t: string) => { if (!home.has(t)) home.set(t, m); }));
    const rights = new Set(c.objects.filter((o) => o.type === 'ManageRight').map((o) => o.id));
    const to = new Set<string>(LT.governs?.to ?? []);
    const have = new Set(c.links.map((x) => `${x.type}|${x.from}|${x.to}`));
    const same = (tpl: string, p: string) => { const a = segs(tpl), b = segs(p); return (a.length === b.length || (a.length === b.length + 1 && param(a[a.length - 1]))) && b.every((x, i) => x === a[i] || param(a[i])); };
    const writesTo = (sc: Screen, keys: string[]) => keys.map((k) => urls[k]).filter(Boolean).map((p) => {
      const w = sc.apis.filter((a) => a.method !== 'GET' && a.action !== 'read');
      const exact = w.filter((a) => same(a.path, p));
      return new Set((exact.length ? exact : w.filter((a) => kin(a.path, p))).flatMap((a) => a.perms ?? []));
    }).filter((x) => x.size);
    const rightsAt = (sc: Screen, o: Obj) => {
      const made = writesTo(sc, makersOf.get(o.id) ?? []);
      const per = made.length ? made : writesTo(sc, feedersOf.get(o.id) ?? []);
      const common = per.length ? [...per[0]].filter((r) => per.every((x) => x.has(r))) : [];
      return common.length ? common : [...new Set(per.flatMap((x) => [...x]))];
    };
    const screenOf = (m: J) => m && byId.get(/view=([\w-]+)/.exec(m.route ?? '')?.[1] ?? '');
    c.objects.filter((o) => to.has(o.type) && o.props.exists !== false).forEach((o) => {
      const shared = o.type === 'Setting' || o.type === 'SettingGroup';
      const main = screenOf((o.type === 'Setting' && typeof o.props.menu === 'string' && byMenu.get(o.props.menu)) || home.get(o.type));
      const others = shared ? [] : menus.filter((m: J) => (m.types ?? []).includes(o.type)).map(screenOf).filter((sc: Screen | undefined): sc is Screen => !!sc && sc !== main);
      const rs = new Set([...(main ? (rightsAt(main, o).length ? rightsAt(main, o) : main.rights ?? []) : []), ...others.flatMap((sc: Screen) => rightsAt(sc, o))]);
      [...rs].map((r) => `mr-${r}`).filter((r) => rights.has(r) && !have.has(`governs|${r}|${o.id}`)).forEach((r) => {
        c.links.push({ type: 'governs', from: r, to: o.id } as Link);
        have.add(`governs|${r}|${o.id}`);
      });
    });
  }
  // 일부만 읽은 원본 표시를 단다(어댑터 결과만으로 앞에서 정한 항목 종류 · 연결)
  c.objects.filter((o) => partialTypes.has(o.type)).forEach((o) => { o.props.partialRead = true; });
  c.links.filter((x) => partialLinks.has(lk(x))).forEach((x) => { x.partial = true; });
  step('판정');
  // 판정하지 못한 규칙(원본 미연결 항목을 본 규칙)은 열림 · 닫힘을 세지 않는다
  const judged = judge(new World(c.objects, c.links));
  const unjudged = new Set(judged.unjudged.map((u) => u.rule));
  const prevGaps = prev ? evaluate(new World(prev.objects, prev.links)).filter((f) => !unjudged.has(f.rule)).map((f) => f.title) : [];
  // 쌓이는 기록(스키마 history: 활동 기록)은 「바뀐 것」 이력에 세지 않는다(이력은 통제 상태의 변화다)
  const hist = new Set(OBJECT_TYPES.filter((t) => t.history).map((t) => t.id));
  const histIds = (s: { objects: Obj[] } | null) => new Set((s?.objects ?? []).filter((o) => hist.has(o.type)).map((o) => o.id));
  const govOnly = (s: { objects: Obj[]; links: Link[] } | null, ids: Set<string>) => s && { objects: s.objects.filter((o) => !ids.has(o.id)), links: s.links.filter((x) => !ids.has(x.from) && !ids.has(x.to)) };
  const [histPrev, histNext] = [histIds(prev), histIds(c)];
  // 관측값(사용량 · 건수 · 판 확인 · 일부만 읽음 …)은 통제 변경이 아니다: 이력에 넣지 않는다(물려받은 속성 포함)
  const observed = (t: string, k: string) => !!(OT[t]?.props.find((p) => p.key === k) ?? inheritedProps(t).find((x) => x.prop.key === k)?.prop)?.observed;
  const change = diffSnapshots(govOnly(prev, histPrev), govOnly(c, histNext)!, raw.readAt, prevGaps, judged.findings.map((f) => f.title), observed);
  // 화면 목록 항목(scr-)의 이름 · 속성 변경은 이력에 값을 남기지 않는다
  change.changed = (change.changed ?? []).filter((x) => !String(x.id).startsWith('scr-'));
  for (const k of ['added', 'removed'] as const) change[k] = (change[k] ?? []).map((x) => (typeof x === 'object' && String(x.id).startsWith('scr-') ? { ...x, title: '화면 목록 항목' } : x));
  const govSame = !!prev && isEmptyChange(change);
  const changes = govSame ? prev!.changes : [change, ...(prev?.changes ?? [])].slice(0, 60);
  // 미연결: 이번 판에 읽지 못한 원본 · 일부러 읽지 않은 원본과, 그래서 판정하지 못한 규칙
  // 일부만 읽은 원본의 이름: 그 원본을 읽는 관리 화면(화면 계약), 없으면 그 원본이 만드는 종류
  const partial = Object.entries(raw.partial ?? {}).map(([k, v]) => {
    const type = madeBy.get(k)?.find((t) => OT[t]) ?? sourceHome.get(k);
    const name = sourceMenu.get(k);
    return { source: k, ...(type ? { type } : {}), ...(name ? { name } : {}), kept: v.kept, total: v.total };
  });
  const unread = { failed: Object.fromEntries(bad), quiet, ...(absent.length ? { absent } : {}), ...(partial.length ? { partial } : {}), rules: judged.unjudged.map((u) => ({ rule: u.rule, title: u.title, objects: u.unread, ...(u.missing?.length ? { missing: u.missing } : {}) })) };
  const structure = { front: raw.branches?.default?.from ?? null, head: null, frontFrom: null, screens: screensDoc?.source ?? null, rights: envRes.size, notHere: notHere.map((x) => x.title), kinds: null };
  const snap = { readAt: raw.readAt, source: c.source, basis: c.basis, desc: c.desc, objects: c.objects, links: c.links, menus, structure, types: c.types ?? [], unread, changes } as LiveSnapshot;
  // 정합성 검사: 어댑터가 스키마와 다른 항목을 만들었는지(오류는 판과 함께 돌려준다)
  const errors = runChecks(new World(c.objects, c.links)).filter((r) => r.level === 'error' && r.violations.length)
    .map((r) => `${r.label}: ${r.violations.slice(0, 3).map((v) => (v.obj ?? `${v.link?.type}:${v.link?.from}->${v.link?.to}`) + ' ' + v.msg).join(' | ')}`);
  return { snap, errors };

  // 관리 화면: 제품 화면 계약의 API 와 원본 키를 읽은 API(raw.urls)를 이어 종류 → 화면을 찾는다.
  // 원본 키가 어떤 종류를 만드는지는 그 키를 빼고 어댑터를 다시 돌려 줄어드는 종류로 안다(키마다 손으로 적지 않는다)
  function screenMenus(screens: Screen[]): J[] {
    // 종류별 지문: 그 종류 항목들의 이름 · 속성 전체
    const sig = (res: CaseData) => {
      const ids: Record<string, Set<string>> = {}, all: Record<string, string[]> = {}, item = new Map<string, string>(), props = new Map<string, Obj['props']>();
      res.objects.forEach((o) => {
        const j = JSON.stringify([o.id, o.title, o.props]);
        (ids[o.type] ??= new Set()).add(o.id);
        (all[o.type] ??= []).push(j);
        item.set(o.id, j);
        props.set(o.id, o.props);
      });
      return { ids, item, props, all: Object.fromEntries(Object.entries(all).map(([t, xs]) => [t, xs.sort().join('\n')])) as Record<string, string> };
    };
    const base = sig(c);
    const typeOf = new Map(c.objects.map((o) => [o.id, o.type]));
    // feeds: 값이 바뀌는 종류, lost: 그 키를 빼면 사라지는 항목 수(종류별), rows: 사라지거나 값이 바뀌는 항목 비율, propsBy: 그 키가 채우는 속성
    const feeds: Record<string, string[]> = {}, lost: Record<string, Record<string, number>> = {}, rows: Record<string, Record<string, number>> = {}, propsBy: Record<string, Record<string, Set<string>>> = {};
    for (const k of Object.keys(urls)) {
      let n;
      try {
        n = sig(fromAdminApis({ ...raw, data: { ...raw.data, [k]: undefined } }, ADAPT));
      } catch {
        continue;
      }
      feeds[k] = Object.keys(base.all).filter((t) => n.all[t] !== base.all[t]);
      const pb: Record<string, Set<string>> = (propsBy[k] = {});
      base.item.forEach((j, id) => {
        if (n.item.get(id) !== j) feedersOf.set(id, [...(feedersOf.get(id) ?? []), k]);
        if (!n.item.has(id)) makersOf.set(id, [...(makersOf.get(id) ?? []), k]);
        if (n.item.get(id) === j) return;
        const before = base.props.get(id) ?? {}, after = n.props.get(id);
        Object.keys(before).filter((p) => !after || JSON.stringify(after[p]) !== JSON.stringify(before[p])).forEach((p) => (pb[typeOf.get(id)!] ??= new Set()).add(p));
      });
      lost[k] = Object.fromEntries(Object.entries(base.ids).map(([t, xs]) => [t, [...xs].filter((x) => !n.ids[t]?.has(x)).length]).filter(([, v]) => (v as number) > 0));
      rows[k] = Object.fromEntries(feeds[k].map((t) => [t, [...base.ids[t]].filter((x) => n.item.get(x) !== base.item.get(x)).length / base.ids[t].size]));
    }
    // 원본 k 의 줄이 종류 t 의 항목인가: 그 원본이 t 항목을 만들거나, t 항목의 과반을 바꾼다
    const rowsOf = (k: string, t: string) => !!lost[k]?.[t] || (rows[k]?.[t] ?? 0) >= 0.5;
    // 종류에 가까운 원본: 그 종류 항목을 가장 많이 생기게 하는 원본이 집이고, 값만 바꾸는 원본은 그다음(좁을수록 가깝다)
    const dist = (k: string, t: string) => (!feeds[k]?.includes(t) ? Infinity : lost[k][t] ? (100000 - lost[k][t]) * 100 + feeds[k].length : 1e8 + feeds[k].length);
    Object.keys(feeds).forEach((k) => { const t = Object.keys(base.all).filter((x) => dist(k, x) < Infinity).sort((a, b) => dist(k, a) - dist(k, b))[0]; if (t) sourceHome.set(k, t); });
    const hit = (tpl: string, path: string) => { const a = segs(tpl), b = segs(path); return a.length === b.length && a.every((s, i) => s === b[i] || param(s)); };
    // 그 원본 경로 아래(하위 자원)
    const under = (tpl: string, path: string) => { const a = segs(tpl), b = segs(path); return a.length > b.length && b.every((x, i) => x === a[i] || param(a[i])); };
    // 고르는 칸이 부르는 GET: 그 화면에 표 · 영역 같은 목록이 따로 있으면 고를 거리를 읽는 것이다(목록이 그것뿐이면 그 화면의 목록이다)
    const pickGet = (a: Api) => a.method === 'GET' && PICK_ROLES.has(String(a.role ?? ''));
    const listed = new Set(screens.filter((x) => x.apis.some((a) => a.method === 'GET' && !pickGet(a))).map((x) => x.id));
    const picks = (a: Api, sid: string) => pickGet(a) && listed.has(sid);
    const byMenu = new Map<string, J>();
    for (const s of screens) {
      // 화면과 원본을 잇는다: 그 경로를 읽거나(GET) 그 경로 아래 하위 자원을 다루는 화면. 고르는 칸의 GET 은 그 화면 자기 목록(screen:<화면>)일 때만
      const keys = Object.keys(feeds).filter((k) => s.apis.some((a) => (!picks(a, s.id) || k === `screen:${s.id}`) && ((a.method === 'GET' && hit(a.path, urls[k])) || under(a.path, urls[k]))));
      if (!keys.some((k) => feeds[k].length)) continue;
      const menu = s.menu ? s.menu.join(' > ') : s.title;
      const m = byMenu.get(menu) ?? { menu, route: s.route, order: s.order ?? 9999, scope: s.scope ?? null, sources: [], apis: [], ids: [] };
      m.sources = [...new Set([...m.sources, ...keys])];
      m.apis.push(...s.apis.map((a) => ({ ...a, sid: s.id })));
      m.ids.push(s.id);
      byMenu.set(menu, m);
    }
    // 그 원본 자원을 바꾸는 API 가 있는가, 그 자원 API 를 몇 개 다루는가
    const writes = (m: J, k: string) => m.apis.some((a: Api) => a.method !== 'GET' && kin(a.path, urls[k]));
    const handles = (m: J, k: string) => m.apis.filter((a: Api) => kin(a.path, urls[k])).length;
    const menus = [...byMenu.values()];
    const near = (m: J, t: string) => Math.min(...m.sources.map((k: string) => dist(k, t)));
    // 항목이 스스로 적은 화면(운영 설정의 「화면」) 가운데 가장 많은 것
    const toldBy = (os: Obj[]) => {
      const n = new Map<string, number>();
      os.forEach((o) => { if (typeof o.props.menu === 'string' && byMenu.has(o.props.menu)) n.set(o.props.menu, (n.get(o.props.menu) ?? 0) + 1); });
      return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
    };
    for (const t of Object.keys(base.all)) {
      const ranked = menus.map((m) => ({ m, d: near(m, t) })).filter((x) => x.d < Infinity);
      if (!ranked.length) continue;
      const best = Math.min(...ranked.map((x) => x.d));
      // 가장 가까운 화면들 가운데 그 원본 자원을 바꾸는 화면 → 그 자원 API 를 가장 많이 다루는 화면 → 원본이 적은 화면 → API 가 많은 화면이 대표다
      const home = (m: J) => m.sources.filter((k: string) => dist(k, t) === best);
      const w = (m: J) => Number(home(m).some((k: string) => writes(m, k)));
      const h = (m: J) => home(m).reduce((n: number, k: string) => n + handles(m, k), 0);
      // 화면 목록(screen:<화면>)이 만든 종류는 그 화면이 대표다
      const mine = (m: J) => Number(home(m).some((k: string) => k.startsWith('screen:') && (m.ids ?? []).includes(k.slice(7))));
      const owners = ranked.filter((x) => x.d === best && mine(x.m));
      // 항목이 자기 화면을 적은 종류는 그 화면이 대표다. 같은 원본을 여러 화면이 읽으면(설정 목록) 적지 않은 종류도 그 원본의 항목이 적은 화면을 따른다
      const told = toldBy(c.objects.filter((o) => o.type === t)) ?? toldBy(c.objects.filter((o) => (makersOf.get(o.id) ?? []).some((k) => dist(k, t) === best)));
      const says = (m: J) => Number(m.menu === told);
      const top = (owners.length ? owners : ranked.filter((x) => x.d === best || says(x.m))).sort((a, b) => says(b.m) - says(a.m) || mine(b.m) - mine(a.m) || w(b.m) - w(a.m) || h(b.m) - h(a.m) || a.m.sources.length - b.m.sources.length || b.m.apis.length - a.m.apis.length);
      top.forEach((x) => { x.m.types = [...(x.m.types ?? []), t]; });
      top[0].m.primary = [...(top[0].m.primary ?? []), t];
      // 그 종류를 가장 좁게 다루는 원본을 그대로 읽는 화면도 그 종류를 보인다(대표는 그대로)
      const own = Object.keys(feeds).filter((k) => feeds[k].includes(t) && rowsOf(k, t));
      const width = Math.min(...own.map((k) => feeds[k].length));
      const narrow = own.filter((k) => feeds[k].length === width);
      if (!owners.length) menus.filter((m) => !(m.types ?? []).includes(t) && m.apis.some((a: Api & { sid: string }) => a.method === 'GET' && !picks(a, a.sid) && narrow.some((k) => hit(a.path, urls[k])))).forEach((m) => { m.types = [...(m.types ?? []), t]; });
    }
    // 관리 화면은 데이터가 없어도 싣는다(그 화면을 열 수 있게)
    for (const sc of screens.filter((x) => x.scope === 'admin' && x.menu)) {
      const name = sc.menu!.join(' > ');
      if (!byMenu.has(name)) {
        const m = { menu: name, route: sc.route, order: sc.order ?? 9999, scope: sc.scope, sources: [], apis: [...sc.apis], screens: [sc.id], types: [], tab: true };
        byMenu.set(name, m);
        menus.push(m);
      }
    }
    // 조작: 화면 계약의 쓰기 API. 경로 변수가 있고 그 경로가 이 화면 종류를 만드는 원본과 같은 자원이면 그 종류의 줄 조작, 아니면 화면 조작
    const INPUT: Record<string, string> = { switch: 'toggle', checkbox: 'toggle', combobox: 'choice', listbox: 'choice', radio: 'choice', radiogroup: 'choice', textbox: 'text' };
    const makes = (t: string) => Object.keys(feeds).filter((k) => urls[k] && feeds[k].includes(t) && rowsOf(k, t));
    const TYPED = new Set(['textbox', 'combobox', 'listbox', 'radio', 'radiogroup', 'spinbutton', 'searchbox']);
    const DOES = /(시작|저장|삭제|추가|변경|등록|실행|열람|재시작|해제|설정|만들기|복제|게시|확인|적용|중지|취소|초기화|검사|시험|발급|교체|로그아웃|로그인|생성|수정)$/;
    const VERB: [RegExp, string][] = [[/simulat|dry.?run/i, '시험'], [/validat|check/i, '검사'], [/restart/i, '재시작'], [/build|bundle/i, '만들기'], [/test/i, '시험'], [/sync/i, '동기화'], [/reset/i, '초기화']];
    const tidyLabel = (a: Api) => {
      let n = String(a.name ?? '').replace(/\{[^}]*\}\s*(·\s*)?/g, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
      if (n && TYPED.has(String(a.role ?? '')) && !DOES.test(n)) {
        const v = VERB.find(([re]) => re.test(String(a.operation ?? '')))?.[1] ?? ({ POST: '추가', PUT: '변경', PATCH: '변경', DELETE: '삭제' } as Record<string, string>)[a.method] ?? '실행';
        n = `${n} · ${v}`;
      }
      return n;
    };
    const eq = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i] || param(x) || param(b[i]));
    const ownOf = (p: string) => {
      const s = segs(p);
      const li = s.length - 1 - [...s].reverse().findIndex(param);
      const hasP = s.some(param);
      const pre = hasP ? s.slice(0, li) : s;
      const tiers: string[][] = [[], [], [], []];
      Object.keys(feeds).filter((k) => urls[k]).forEach((k) => {
        const u = segs(urls[k]);
        if (eq(u, pre)) tiers[0].push(k);
        else if ((!hasP || li === s.length - 1) && pre.length >= 4 && eq(u.slice(0, -1), pre)) tiers[1].push(k);
        else if (!hasP && eq(u, pre.slice(0, -1))) tiers[2].push(k);
        else if (!hasP && u.length === pre.length && pre.length > 3 && eq(u.slice(0, -1), pre.slice(0, -1))) tiers[3].push(k);
      });
      const at = tiers.findIndex((x) => x.length);
      return at < 0 ? { keys: [] as string[], tier: -1 } : { keys: tiers[at], tier: at };
    };
    // 낱말: 영문은 낙타 표기 · 구분자로 나누고 복수형을 걷는다(policies → policy). 한글은 띄어 쓴 마디
    const stem = (x: string) => x.replace(/ies$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
    const wordsOf = (s: unknown) => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9가-힣]+/).filter((x) => x.length >= 2).map(stem);
    const rowTypeOf = (keys: string[], text: string[]) => {
      const fedRows = (k: string, t: string) => (lost[k]?.[t] ?? 0) > 0 || [...(propsBy[k]?.[t] ?? [])].some((p) => OT[t]?.props.some((d) => d.key === p && !d.readonly));
      const ts = [...new Set(keys.flatMap((k) => feeds[k] ?? []))].filter((t) => OT[t] && keys.some((k) => fedRows(k, t)));
      const tw = new Set(text);
      const named = (t: string) => { const ws = wordsOf(OT[t].apiName); return ws.length ? ws.filter((w) => tw.has(w)).length / ws.length : 0; };
      const made = (t: string) => Math.max(...keys.map((k) => lost[k]?.[t] ?? 0));
      const share = (t: string) => Math.max(...keys.map((k) => rows[k]?.[t] ?? 0));
      const schema = (t: string) => Number(BASE_TYPE_IDS.has(t));
      return ts.sort((x, y) => named(y) - named(x) || schema(y) - schema(x) || made(y) - made(x) || share(y) - share(x))[0] ?? null;
    };
    const flat = (s: unknown) => String(s ?? '').replace(/\([^)]*\)/g, '').replace(/[\s·]+/g, '').toLowerCase();
    // 이름이 맞다: 요소 이름과 속성 · 항목 이름이 같거나, 짧은 쪽의 띄어 쓴 마디가 모두 긴 쪽에 든다
    const named = (el: unknown, name: unknown) => {
      const [x, y] = [flat(el), flat(name)];
      if (!x || !y) return false;
      if (x === y) return true;
      const [a, b] = String(el).length <= String(name).length ? [el, name] : [name, el];
      const ws = String(a).replace(/\([^)]*\)/g, '').split(/[\s·]+/).filter((w) => w.length >= 2);
      return ws.length >= 2 && ws.every((w) => flat(b).includes(flat(w)));
    };
    // 값 한 칸으로 읽히는 항목(설정처럼 키 · 값 줄): 값을 바꾸는 쓰기는 그 줄의 「값」 을 바꾼다
    const kvType = (t: string) => ['key', 'value'].every((k) => OT[t]?.props.some((p) => p.key === k));
    const writable = (t: string, keys: string[]) => (OT[t]?.props ?? []).filter((p) => !p.readonly && p.key !== 'key' && !(p.required && p.type === 'string') && keys.some((k) => propsBy[k]?.[t]?.has(p.key)));
    const fits = (p: J, input: string) => (input === 'toggle' ? p.type === 'bool' : input === 'choice' ? p.type === 'enum' || p.type === 'list' : input === 'text' ? p.type === 'string' || p.type === 'int' : true);
    const overlap = (p: J, text: string[]) => { const ws = wordsOf(String(p.source ?? '').split(/[ ·,]/)[0]); return ws.length ? ws.filter((w) => text.includes(w)).length / ws.length : 0; };
    // 조작 하나의 효과: kind(update · create · delete · run), 바꾸는 속성(sets) · 값(value), 만드는 종류(makes), 쓰는 줄(keys · rows), 근거(basis)
    const bindEffect = (a: Api & { input: string }, types: string[], row: Obj | null = null): J => {
      const own = ownOf(a.path);
      const s0 = segs(a.path);
      const last = s0[s0.length - 1];
      const endsRow = param(last);
      const name = a.name ?? '';
      const text = wordsOf(`${a.operation ?? ''} ${a.path}`);
      const why = own.keys.length ? [`원본 ${own.keys.join(' · ')}`] : [];
      const out = (fx: J) => ({ ...fx, basis: why.join(' · ') });
      if (a.method === 'POST' && !s0.some(param) && own.tier >= 0 && own.tier <= 1) {
        const t = rowTypeOf(own.keys, text);
        if (t && !kvType(t)) { why.push(`새 ${OT[t].label}`); return out({ kind: 'create', makes: t }); }
        return out({ kind: 'run' });
      }
      const t = types.length === 1 ? types[0] : null;
      if (!t) return out({ kind: 'run' });
      const made = c.objects.filter((o) => o.type === t && own.keys.some((k) => (makersOf.get(o.id) ?? []).includes(k)));
      const pool = made.length && made.length < base.ids[t].size ? made : null;
      const onRow = endsRow && own.tier >= 0 && own.tier <= 1;
      if (kvType(t)) {
        const keyed = !endsRow ? c.objects.filter((o) => o.type === t && o.props.key === last) : [];
        const hits = keyed.length ? keyed : row ? [row] : (pool ?? made).filter((o) => named(name, o.title));
        const fx: J = { kind: 'update', sets: ['value'] };
        if (hits.length) { fx.keys = hits.map((o) => o.props.key); fx.by = keyed.length ? 'key' : 'name'; why.push(`${keyed.length ? '경로의 키' : '요소 이름'}가 맞는 줄 ${hits.length}`); }
        else if (onRow && pool) { fx.keys = pool.map((o) => o.props.key); fx.by = 'pool'; why.push(`이 원본의 줄 ${pool.length}`); }
        else return out({ kind: 'run' });
        if (a.method === 'DELETE') fx.value = '';
        return out(fx);
      }
      if (pool && pool.length <= 500) why.push(`이 원본의 줄 ${pool.length}`);
      const keyed2 = OT[t]?.props.some((p) => p.key === 'key');
      const rowsFx = pool && pool.length <= 500 ? (keyed2 ? { keys: pool.map((o) => String(o.props.key)) } : { rows: pool.map((o) => o.id) }) : {};
      const cands = writable(t, own.keys.length ? own.keys : Object.keys(propsBy));
      const byOption = cands.filter((p) => p.type === 'enum').flatMap((p) => Object.entries(p.options ?? {}).filter(([, l]) => flat(l) === flat(name)).map(([v]) => [p, v] as const));
      if (byOption.length === 1) {
        const [p, v] = byOption[0];
        why.push(`요소 이름 = 「${p.label}」 선택지 「${(p.options as Record<string, string>)[v]}」`);
        return out({ kind: 'update', sets: [p.key], value: v, ...rowsFx });
      }
      const byName = cands.filter((p) => fits(p, a.input) && (named(name, p.label) || (p.type === 'bool' && flat(p.label).length >= 2 && flat(name).includes(flat(p.label)))));
      if (byName.length === 1) {
        const p = byName[0];
        why.push(`요소 이름 = 속성 「${p.label}」`);
        return out({ kind: 'update', sets: [p.key], ...(p.type === 'bool' && a.method === 'DELETE' ? { value: false } : {}), ...rowsFx });
      }
      if (a.method === 'DELETE' && onRow) return out({ kind: 'delete', ...rowsFx });
      if (a.input !== 'none' && a.method !== 'DELETE') {
        const scored = cands.filter((p) => fits(p, a.input)).map((p) => [p, overlap(p, text)] as const).filter(([, v]) => v >= 0.5).sort((x, y) => y[1] - x[1]);
        if (scored.length && (scored.length === 1 || scored[0][1] > scored[1][1])) { why.push(`속성 출처 ${scored[0][0].source}`); return out({ kind: 'update', sets: [scored[0][0].key], ...rowsFx }); }
      }
      return out({ kind: 'run' });
    };
    // 여러 화면이 같이 쓰는 쓰기 API: 그 종류의 대표 화면에서만 줄 조작으로 묶고 다른 화면에서는 화면 조작으로 둔다
    const norm = (p: string) => `${p}`.replace(/\$?\{[^}]*\}|:\w+/g, '{}').replace(/\/+$/, '');
    const sharedBy = new Map<string, number>();
    const acting = screens.filter((x) => x.menu && (x.scope === 'admin' || byMenu.has(x.menu.join(' > '))));
    acting.forEach((x) => new Set(x.apis.filter((a) => a.method !== 'GET' && a.action !== 'read').map((a) => `${a.method} ${norm(a.path)}`)).forEach((k) => sharedBy.set(k, (sharedBy.get(k) ?? 0) + 1)));
    for (const sc of acting) {
      const m = byMenu.get(sc.menu!.join(' > '));
      const seenKey = new Set((m.actions ?? []).map((a: J) => `${a.method} ${a.path}`));
      const labels = new Set((m.actions ?? []).map((a: J) => a.label));
      for (const a of sc.apis.filter((x) => x.method !== 'GET' && x.action !== 'read')) {
        const key = `${a.method} ${a.path}`;
        if (seenKey.has(key)) continue;
        seenKey.add(key);
        const hasParam = segs(a.path).some(param);
        let types: string[] = hasParam ? (m.types ?? []).filter((t: string) => makes(t).some((k) => kin(a.path, urls[k]))) : [];
        const own = hasParam ? ownOf(a.path) : { keys: [], tier: -1 };
        const rowType = own.tier >= 0 && own.tier <= 1 ? rowTypeOf(own.keys, wordsOf(`${a.operation ?? ''} ${a.path}`)) : null;
        const listed1 = rowType ? [rowType] : [];
        if (listed1.length === 1) types = listed1;
        else if (types.length && a.views?.length) {
          const read = sc.apis.filter((x) => x.method === 'GET' && (x.views ?? []).some((v) => a.views!.includes(v)) && Object.values(urls).some((u) => hit(x.path, u)));
          const same = (p: string, q: string) => { const x = segs(p), y = segs(q); let n = 0; while (n < Math.min(x.length, y.length) && x[n] === y[n] && !param(x[n])) n++; return n; };
          const under2 = read.filter((g) => same(g.path, a.path) === segs(g.path).length);
          const pool = under2.length ? under2 : read;
          const best = Math.max(0, ...pool.map((g) => same(g.path, a.path)));
          const near2 = pool.filter((g) => same(g.path, a.path) === best);
          const madeBy = (g: Api) => types.filter((t) => makes(t).some((k) => hit(g.path, urls[k]))).join(',');
          types = !under2.length && new Set(near2.map(madeBy)).size > 1 ? [] : types.filter((t) => makes(t).some((k) => near2.some((g) => hit(g.path, urls[k]))));
        } else if (types.length && (sharedBy.get(`${a.method} ${norm(a.path)}`) ?? 0) > 1) {
          types = types.filter((t) => (m.primary ?? []).includes(t));
        }
        if (types.length > 1) {
          const text = `${a.operation ?? ''} ${a.path}`.toLowerCase();
          const named2 = types.filter((t) => { const api = String(OT[t]?.apiName ?? '').toLowerCase(); return api.length >= 3 && text.includes(api); });
          if (named2.length) types = named2;
          else {
            const srcs = Object.keys(urls).filter((k) => kin(a.path, urls[k]));
            const score = (t: string) => Math.max(0, ...srcs.map((k) => lost[k]?.[t] ?? 0));
            types = [types.reduce((x, y) => (score(y) > score(x) ? y : x))];
          }
        }
        let label = tidyLabel(a) || String(a.operation || key);
        if (labels.has(label)) label = `${label} (${a.operation || a.method})`;
        labels.add(label);
        const input = INPUT[String(a.role)] ?? 'none';
        let hint: Obj | null = null;
        if (!types.length && (input !== 'none' || a.method === 'PUT')) {
          const pw = new Set(wordsOf(a.path));
          const keyIn = (o: Obj) => { const kw = wordsOf(String(o.props.key).replace(/_/g, ' ')); return kw.length > 0 && kw.filter((w) => pw.has(w)).length * 2 >= kw.length; };
          const byName = input !== 'none' ? c.objects.filter((o) => kvType(o.type) && named(a.name ?? '', o.title) && keyIn(o)) : [];
          const keyed = c.objects.filter((o) => kvType(o.type) && o.props.key === segs(a.path)[segs(a.path).length - 1]);
          const one = keyed.length === 1 ? keyed : byName.length === 1 ? byName : [];
          if (one.length) { types = [one[0].type]; hint = keyed.length === 1 ? null : one[0]; }
        }
        let fx = bindEffect({ ...a, input }, types, hint);
        if (types.length === 1 && fx.by !== 'name' && fx.by !== 'key' && (sharedBy.get(`${a.method} ${norm(a.path)}`) ?? 0) > 1 && !(m.primary ?? []).includes(types[0])) {
          types = [];
          fx = { kind: fx.kind === 'create' ? fx.kind : 'run', ...(fx.makes ? { makes: fx.makes } : {}), basis: fx.basis };
        }
        const effect = Object.fromEntries(Object.entries(fx).filter(([, v]) => v !== undefined && v !== ''));
        (m.actions ??= []).push({ id: `ca:${sc.id}:${key}`, label, method: a.method, path: a.path, input, risky: a.method === 'DELETE', types, ...(a.operation ? { opWords: [...new Set(wordsOf(a.operation))] } : {}), ...(a.name ? { name: a.name } : {}), ...effect });
      }
    }
    // 원본마다 그 원본을 읽는 관리 화면: 그 원본이 만드는 종류를 보이는 화면, 그중 원본을 적게 읽는(좁은) 화면
    Object.keys(feeds).forEach((k) => {
      const at = menus.filter((m) => (m.sources ?? []).includes(k));
      const home = sourceHome.get(k);
      const best = at.sort((a, b) => Number((b.types ?? []).includes(home)) - Number((a.types ?? []).includes(home)) || a.sources.length - b.sources.length || a.order - b.order)[0];
      if (best) sourceMenu.set(k, best.menu);
    });
    return menus.filter((m) => m.types?.length || m.actions?.length || m.tab).sort((a, b) => a.order - b.order)
      .map(({ sources: _s, apis: _a, order: _o, screens: _sc, ids: _i, tab: _t, ...m }) => ({ ...m, types: m.types ?? [] }));
  }
}
