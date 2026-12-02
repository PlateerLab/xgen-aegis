// 제품 관리 화면 목록을 제품 소스에서 읽는다. 손으로 적은 메뉴 표를 두지 않는다.
//   화면: 기능마다 있는 화면 계약(features/<기능>/contracts/screen.contract.ts)의 제목 · 주소 · 요소별 API(메서드 · 경로) · 권한
//   메뉴 위치: 권한 분류표(packages/admin-setting-shared/src/permission-taxonomy.ts)의 「분류 › 메뉴」 중, 그 화면 요소가 쓰는 권한 자원이 속한 곳
// 제품 레포의 작업 트리는 건드리지 않고 git 참조(기본 origin/develop)에서 읽는다.
// 사용: node tools/scan-screens.mjs <프론트 레포> [git 참조] [출력] [참조를 정한 곳(설치 이미지 · 환경 변수 · 기본값)]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { PICK_ROLES } from './roles.mjs';

const [repo, ref = 'origin/develop', out = `${process.env.AEGIS_HOME ?? '.'}/.live-raw/screens.json`, refFrom = null] = process.argv.slice(2);
if (!repo) {
  console.log('사용: node tools/scan-screens.mjs <프론트 레포> [git 참조] [출력] [참조를 정한 곳]');
  process.exit(1);
}
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 256 << 20 });
const show = (p) => git('show', `${ref}:${p}`);

// TS 파일 하나를 값으로 읽는다. 타입은 지우고, 바깥 import 는 무엇을 물어도 빈 값을 돌려주는 대역으로 둔다(계약 · 분류표는 리터럴이다)
const blank = () => new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : blank()), apply: () => blank() });
function load(path) {
  const js = ts.transpileModule(show(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, { module, exports: module.exports, require: () => blank() });
  return module.exports;
}

// 값 속을 돌며 조건에 맞는 객체를 모은다(요소가 탭 · 보기 아래 어디에 있든)
function walk(x, hit, out = []) {
  if (Array.isArray(x)) x.forEach((y) => walk(y, hit, out));
  else if (x && typeof x === 'object') {
    if (hit(x)) out.push(x);
    Object.values(x).forEach((y) => walk(y, hit, out));
  }
  return out;
}

const files = git('ls-tree', '-r', '--name-only', ref).split('\n');
const scopes = load('packages/admin-setting-shared/src/permission-taxonomy.ts').PERMISSION_SCOPES ?? {};
// 권한 자원 → 메뉴 위치(분류 › 메뉴)
const place = new Map();
// order: 분류표의 차례(제품 메뉴 순서)
let seq = 0;
for (const [scope, s] of Object.entries(scopes)) {
  for (const c of s.categories ?? []) for (const sec of c.sections ?? []) { seq++; for (const r of sec.resources ?? []) if (!place.has(r)) place.set(r, { scope, path: [c.label, sec.label], order: seq }); }
}

const screens = [];
const skipped = [];
for (const f of files.filter((x) => /^features\/[^/]+\/contracts\/screen\.contract\.ts$/.test(x))) {
  const feature = f.split('/')[1];
  let c;
  try {
    c = load(f).default;
  } catch (e) {
    skipped.push(`${feature}: ${String(e).slice(0, 80)}`);
    continue;
  }
  if (!c || typeof c !== 'object') continue;
  const src = show(f);
  // 화면 주소: 계약 머리 주석에 적힌 것(「(/admin?view=…)」), 없으면 기능 id
  const route = /\((\/(?:admin|main)\?view=[\w-]+)\)/.exec(src)?.[1] ?? `/${feature.startsWith('main-') ? 'main' : 'admin'}?view=${c.featureId ?? feature}`;
  const els = walk(c, (o) => 'uiId' in o);
  // 요소가 놓인 보기(view: 탭 · 표 · 상세 창)와, 그 보기를 여는 요소의 보기(revealBy 가 가리키는 요소). 줄 조작이 어느 목록의 줄에 붙는지 build-live 가 이것으로 가른다
  const viewOf = new Map(els.filter((e) => typeof e.view === 'string').map((e) => [e.uiId, e.view]));
  const openers = new Map();
  els.filter((e) => typeof e.view === 'string' && Array.isArray(e.revealBy)).forEach((e) => e.revealBy.forEach((u) => {
    const v = viewOf.get(u);
    if (v && v !== e.view) openers.set(e.view, new Set([...(openers.get(e.view) ?? []), v]));
  }));
  const reach = (v) => (typeof v === 'string' ? [v, ...(openers.get(v) ?? [])] : []);
  const apis = new Map();
  els.filter((e) => e.api && typeof e.api.path === 'string').forEach((e) => {
    const k = `${e.api.method ?? 'GET'} ${e.api.path}`;
    const views = [...new Set([...(apis.get(k)?.views ?? []), ...reach(e.view)])];
    // 그 API 를 부르는 요소들이 요구하는 권한 자원(「자원:행위」의 자원)
    const perms = [...new Set([...(apis.get(k)?.perms ?? []), ...(Array.isArray(e.permissions) ? e.permissions : []).map((p) => String(p).split(':')[0])])];
    const one = { method: e.api.method ?? 'GET', path: e.api.path, operation: e.api.operation ?? null, action: e.action ?? null, name: e.name ?? null, role: e.role ?? null, views, perms };
    // 같은 GET 을 고르는 칸(필터 · 검색)과 읽기 요소(새로고침 · 표)가 함께 부르면 읽기 요소의 역할로 둔다: 고르는 칸만 부르는 GET 이 아니라 그 화면의 목록이다.
    // 쓰기 흐름 속 조회(고른 사용자 이름 불러오기 등)는 목록이 아니다
    const listRead = one.method === 'GET' && !PICK_ROLES.has(String(one.role ?? '')) && one.action !== 'write';
    if (!apis.has(k) || (listRead && PICK_ROLES.has(String(apis.get(k).role ?? '')))) apis.set(k, one);
    else Object.assign(apis.get(k), { views, perms });
  });
  // 메뉴 위치: 요소들이 가장 많이 쓰는 권한 자원 중 분류표에 있는 것
  const n = new Map();
  const used = new Map();
  els.flatMap((e) => (Array.isArray(e.permissions) ? e.permissions : [])).forEach((p) => {
    const r = String(p).split(':')[0];
    used.set(r, (used.get(r) ?? 0) + 1);
    if (place.has(r)) n.set(r, (n.get(r) ?? 0) + 1);
  });
  const top = [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  // 화면의 권한 자원: 요소들이 가장 많이 쓰는 권한 자원(분류표에 있는 것 먼저). 설치의 권한 목록과 맞춰 그 설치에 이 화면이 있는지 가른다
  const resource = top ?? [...used.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // 바꾸는 권한: 읽기가 아닌 요소가 요구하는 권한 자원(이 화면에서 통제를 바꾸려면 필요한 권한)
  const rights = [...new Set(els.filter((e) => e.action && e.action !== 'read').flatMap((e) => (Array.isArray(e.permissions) ? e.permissions : []).map((p) => String(p).split(':')[0])))];
  // 메뉴 이름: 분류는 권한 분류표, 화면 이름은 계약의 제목(한 메뉴 권한을 여러 화면이 같이 쓰기도 한다).
  // 요소 권한이 분류표에 없으면 분류표에서 화면 제목과 같은 이름의 메뉴를 찾는다
  const title = c.title ?? feature;
  const at = top ? place.get(top) : [...place.values()].find((p) => p.path[1] === title);
  screens.push({
    id: c.featureId ?? feature, title, description: c.description ?? '', route,
    scope: at?.scope ?? null, menu: at ? [at.path[0], title] : null, order: at?.order ?? 9999, resource, rights, apis: [...apis.values()],
  });
}
const at = git('log', '-1', '--format=%cI', ref).trim();
const head = git('rev-parse', ref).trim();
// 권한 자원 → 메뉴 위치(분류 › 메뉴): 화면이 없는 권한 자원에도 제품 메뉴 이름을 붙인다
const places = Object.fromEntries([...place].map(([r, x]) => [r, { scope: x.scope, path: x.path, order: x.order }]));
// 못 읽은 계약도 남긴다: 그 판에서는 계약에 없는 원본을 「이 설치에 없음」으로 볼 수 없다(install.api_of)
writeFileSync(out, JSON.stringify({ ref, refFrom, head, at, screens, places, skipped }, null, 1), 'utf8');
console.log(`화면 ${screens.length} · 메뉴 위치 있음 ${screens.filter((s) => s.menu).length} · API ${screens.reduce((a, s) => a + s.apis.length, 0)} · 못 읽음 ${skipped.length} → ${out}`);
skipped.slice(0, 5).forEach((x) => console.log('  못 읽음', x));
