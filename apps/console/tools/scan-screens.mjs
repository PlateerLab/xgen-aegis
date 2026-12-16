// 제품 관리 화면 목록을 제품 소스에서 읽는다. 손으로 적은 메뉴 표를 두지 않는다.
//   화면: 기능마다 있는 화면 계약(features/<기능>/contracts/screen.contract.ts)의 제목 · 주소 · 요소별 API(메서드 · 경로) · 권한
//   메뉴 위치: 권한 분류표(packages/admin-setting-shared/src/permission-taxonomy.ts)의 「분류 › 메뉴」 중, 그 화면 요소가 쓰는 권한 자원이 속한 곳
// 제품 레포의 작업 트리는 건드리지 않고 git 참조(기본 origin/develop)에서 읽는다.
// 사용: node tools/scan-screens.mjs <프론트 레포> [git 참조] [출력] [참조를 정한 곳(설치 이미지 · 환경 변수 · 기본값)]
import './env.mjs';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { PICK_ROLES } from './roles.mjs';

const [repo, ref = 'origin/develop', out = `${process.env.OPS_INTEL_HOME ?? '.'}/.live-raw/screens.json`, refFrom = null, label = null] = process.argv.slice(2);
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
// 설정 키 모양 낱말(대문자 · 밑줄): 화면 기능 코드가 글자 그대로 적은 것. 설정 카탈로그 전체를 읽는 화면들 가운데 어느 화면이 그 설정을 보이는지 가를 때(build-live)
const KEY_RE = /['"`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)['"`]/g;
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
  const keys = new Set();
  files.filter((x) => x.startsWith(`features/${feature}/src/`) && /\.tsx?$/.test(x) && !/\.(test|spec|stories)\.tsx?$/.test(x)).forEach((x) => { for (const m of show(x).matchAll(KEY_RE)) keys.add(m[1]); });
  screens.push({
    id: c.featureId ?? feature, title, description: c.description ?? '', route,
    scope: at?.scope ?? null, menu: at ? [at.path[0], title] : null, order: at?.order ?? 9999, resource, rights, apis: [...apis.values()],
    ...(keys.size ? { keys: [...keys].sort().slice(0, 400) } : {}),
  });
}
// 계약 파일이 없는 판(화면 계약이 생기기 전 가지 · 다른 사이트 가지): 같은 꼴을 그 판의 코드에서 뽑는다
//   API 함수   내보낸 함수 안에서 <클라이언트>.<get|post|put|patch|delete>('/api/…') 를 부르는 것 → 함수 이름 · 메서드 · 경로
//   화면       기능 모듈의 sidebarItems { id, titleKey } (제목은 그 판의 ko 문구), 주소 /admin?view=<id>
//   메뉴       그 판의 기능 등록부(apps/*/src/features/*registry.ts)가 실제로 불러오는(import) 기능만, 등록부의 섹션 순서 · 섹션 제목 · 등록 순서.
//              관리자 사이드바의 거버넌스 묶음(여러 gov 섹션을 한 섹션으로, 허용 항목만 정한 순서로)도 등록부의 상수대로. 등록부에 없는 화면은 그 설치에 없다
//   화면 API   그 기능 소스가 부르는 API 함수(이름이 나오는 것)와 소스에서 직접 부르는 「/api/…」
//   권한       분류표 ADMIN_ITEM_PERMISSION_PREFIXES[화면 id] 의 권한 자원(메뉴 위치 · 바꾸는 권한)
// 요소 단위 정보(어느 칸 · 표 · 입력)가 없어 조작은 기록만 되는 꼴이 된다. 못 다 뽑았을 수 있어 「다 읽음」으로 보지 않는다(skipped 에 남김)
let derived = false;
let apiPaths = null;
if (!files.some((x) => /^features\/[^/]+\/contracts\/screen\.contract\.ts$/.test(x))) {
  derived = true;
  const srcFiles = files.filter((x) => /^(packages|features)\/[^/]+\/src\/.+\.tsx?$/.test(x) && !/\.(test|spec|stories)\.tsx?$/.test(x) && !/\/__tests__\//.test(x));
  const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
  // 경로 글자. 같은 파일의 경로 상수(const BASE = '/api/…')로 시작하는 템플릿 · 이어 붙이기는 그 상수를 풀어 잇는다
  const pathOf = (a, consts = new Map()) => {
    if (!a) return null;
    if (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) return a.text;
    if (ts.isIdentifier(a)) return consts.get(a.text) ?? null;
    if (ts.isTemplateExpression(a)) {
      const lead = !a.head.text && ts.isIdentifier(a.templateSpans[0]?.expression) ? consts.get(a.templateSpans[0].expression.text) : null;
      if (lead) return lead + a.templateSpans[0].literal.text + a.templateSpans.slice(1).map((s) => `{p}${s.literal.text}`).join('');
      return a.head.text + a.templateSpans.map((s) => `{p}${s.literal.text}`).join('');
    }
    if (ts.isBinaryExpression(a) && a.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = pathOf(a.left, consts);
      if (l === null) return null;
      const r = pathOf(a.right, consts);
      return l + (r ?? '{p}');
    }
    return null;
  };
  // 파일 하나의 API 부르기: [함수 이름(내보낸 함수 안이면), 메서드, 경로]
  const callsIn = (text, name) => {
    const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const out = [];
    // 이 파일의 경로 상수(문자열 · 그 상수로 시작하는 템플릿)
    const consts = new Map();
    const grab = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const v = pathOf(node.initializer, consts);
        if (v && v.startsWith('/api/')) consts.set(node.name.text, v);
      }
      ts.forEachChild(node, grab);
    };
    grab(sf);
    const visit = (node, fn) => {
      let f = fn;
      if (ts.isFunctionDeclaration(node) && node.name) f = node.name.text;
      else if (ts.isVariableDeclaration(node) && node.name && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) f = node.name.text;
      else if (ts.isMethodDeclaration(node) && node.name && ts.isIdentifier(node.name)) f = node.name.text;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && METHODS.has(node.expression.name.text)) {
        const p = pathOf(node.arguments[0], consts);
        // 빗금 없이 끝에 붙은 템플릿 자리는 쿼리 문자열이다(「…/list${qs}」)
        if (p && p.startsWith('/api/')) out.push([f, node.expression.name.text.toUpperCase(), p.split('?')[0].replace(/([^/])\{p\}$/, '$1')]);
      }
      ts.forEachChild(node, (c) => visit(c, f));
    };
    visit(sf, null);
    return out;
  };
  const textOf = new Map(srcFiles.map((f) => [f, show(f)]));
  const apiFns = new Map();
  // API 를 부르는 이름 있는 함수: api-client 먼저, 그다음 다른 패키지 · 기능(같은 이름이면 앞의 것)
  for (const f of [...srcFiles].sort((a, b) => (b.startsWith('packages/api-client/') ? 1 : 0) - (a.startsWith('packages/api-client/') ? 1 : 0))) {
    for (const [fn, method, path] of callsIn(textOf.get(f), f)) if (fn && !apiFns.has(fn)) apiFns.set(fn, { method, path });
  }
  // 다른 이름으로 다시 내보내거나 들여온 API 함수(export { a as b } · import { a as b }): 화면은 바꾼 이름으로 부른다
  for (const f of srcFiles) {
    for (const blk of textOf.get(f).matchAll(/\b(?:export|import)\s*(?:type\s*)?\{([^}]*)\}/g)) {
      for (const part of blk[1].split(',')) {
        const m = /^\s*(\w+)\s+as\s+(\w+)\s*$/.exec(part);
        if (m && apiFns.has(m[1]) && !apiFns.has(m[2])) apiFns.set(m[2], apiFns.get(m[1]));
      }
    }
  }
  // ko 문구(기능 · 공용 locales/ko.ts 를 합친 것)
  const ko = {};
  const merge = (a, b) => { for (const [k, v] of Object.entries(b ?? {})) { if (v && typeof v === 'object' && !Array.isArray(v)) merge((a[k] ??= {}), v); else if (!(k in a)) a[k] = v; } };
  for (const f of files.filter((x) => /(^|\/)locales\/ko\.ts$/.test(x) && (x.startsWith('features/') || x.startsWith('packages/')))) {
    try { const m = load(f); merge(ko, m.default ?? m.ko ?? Object.values(m)[0]); } catch { /* 문구 파일 하나를 못 읽어도 나머지로 */ }
  }
  const say = (key) => { const v = String(key ?? '').split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), ko); return typeof v === 'string' ? v : null; };
  const tax = load('packages/admin-setting-shared/src/permission-taxonomy.ts');
  const itemPrefix = tax.ADMIN_ITEM_PERMISSION_PREFIXES ?? {};
  const fnRe = apiFns.size ? new RegExp(`\\b(${[...apiFns.keys()].sort((a, b) => b.length - a.length).map((x) => x.replace(/[$]/g, '\\$')).join('|')})\\b`, 'g') : null;
  const features = [...new Set(srcFiles.filter((x) => x.startsWith('features/')).map((x) => x.split('/')[1]))];
  // 기능 패키지 이름(features/<기능>/package.json 의 name) → 기능. 화면을 선언한 기능이 가져다 쓰는(import) 기능도 그 화면의 소스다
  // (한 화면을 여러 기능 패키지로 나눠 오케스트레이터가 모으는 판이 있다)
  const pkgOf = new Map();
  for (const feature of features) {
    try { const n = JSON.parse(show(`features/${feature}/package.json`)).name; if (n) pkgOf.set(n, feature); } catch { /* package.json 없는 기능 */ }
  }
  const importsOf = (feature) => {
    const out = new Set();
    srcFiles.filter((x) => x.startsWith(`features/${feature}/src/`)).forEach((f) => {
      for (const m of textOf.get(f).matchAll(/from\s+['"]([^'"]+)['"]/g)) { const dep = pkgOf.get(m[1]) ?? pkgOf.get(m[1].split('/').slice(0, 2).join('/')); if (dep && dep !== feature) out.add(dep); }
    });
    return out;
  };
  const reach = (feature) => {
    const seen = new Set([feature]);
    let edge = [feature];
    for (let d = 0; d < 3 && edge.length; d++) edge = edge.flatMap((x) => [...importsOf(x)].filter((y) => !seen.has(y) && seen.add(y)));
    return [...seen];
  };
  // 기능 모듈마다 사이드바 항목. 항목을 선언한 객체의 섹션(adminSection: 관리자 사이드바, sidebarSection: 사용자 사이드바)을 함께 적는다
  const declared = new Map();
  for (const feature of features) {
    const idx = srcFiles.find((x) => x.startsWith(`features/${feature}/src/`) && /^features\/[^/]+\/src\/index\.tsx?$/.test(x));
    if (!idx) continue;
    const sf = ts.createSourceFile(idx, textOf.get(idx), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const items = [];
    const visit = (node) => {
      if (ts.isPropertyAssignment(node) && node.name?.getText?.(sf) === 'sidebarItems' && ts.isArrayLiteralExpression(node.initializer)) {
        const owner = ts.isObjectLiteralExpression(node.parent) ? node.parent.properties.filter(ts.isPropertyAssignment) : [];
        const sec = owner.find((x) => ['adminSection', 'sidebarSection'].includes(x.name.getText(sf)) && ts.isStringLiteral(x.initializer));
        node.initializer.elements.filter(ts.isObjectLiteralExpression).forEach((o) => {
          const v = Object.fromEntries(o.properties.filter(ts.isPropertyAssignment).map((p) => [p.name.getText(sf), ts.isStringLiteral(p.initializer) ? p.initializer.text : null]));
          if (v.id) items.push({ ...v, section: sec ? sec.initializer.text : null, admin: sec ? sec.name.getText(sf) === 'adminSection' : /\badminSection\s*:/.test(textOf.get(idx)) });
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (items.length) declared.set(feature, items);
  }
  // 제품 사이드바: 기능 등록부를 읽는다. 상수(문자열 · 문자열 배열 · 문자열 Set · { id, titleKey } 배열)와 불러오는 패키지(등록 순서), 사용자 사이드바의 섹션 순서와 섹션 제목 문구 키
  const regFiles = files.filter((x) => /^apps\/[^/]+\/src\/features\/[\w-]*registry\.tsx?$/.test(x));
  const C = new Map();
  const imported = [];
  // 탭 플러그인 묶음: 등록부가 불러온 패키지 묶음 뒤에 register<종류>Plugin 으로 등록하는 것(종류 → 패키지들)
  const pluginPkgs = new Map();
  let mainOrder = null;
  let mainKey = null;
  for (const f of regFiles) {
    const sf = ts.createSourceFile(f, show(f), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const val = (n) => {
      if (!n) return undefined;
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
      if (ts.isIdentifier(n)) return C.get(n.text);
      if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n)) return val(n.expression);
      if (ts.isArrayLiteralExpression(n)) return n.elements.map(val);
      if (ts.isNewExpression(n) && n.expression.getText(sf) === 'Set') return val(n.arguments?.[0]) ?? [];
      if (ts.isObjectLiteralExpression(n)) return Object.fromEntries(n.properties.filter(ts.isPropertyAssignment).map((x) => [x.name.getText(sf), val(x.initializer)]));
      return undefined;
    };
    const visit = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !ts.isArrayLiteralExpression(node.initializer) || (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isArrayLiteralExpression(node.initializer) && !node.initializer.elements.some((e) => ts.isCallExpression(e)))) {
        const v = val(node.initializer);
        if (v !== undefined) C.set(node.name.text, v);
      }
      if (ts.isPropertyDeclaration(node) && node.name?.getText?.(sf) === 'sectionOrder' && node.initializer) mainOrder = val(node.initializer);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) imported.push(node.arguments[0].text);
      if (ts.isTemplateExpression(node) && node.templateSpans.length === 1 && /sidebar\.$/.test(node.head.text) && ts.isIdentifier(node.templateSpans[0].expression)) mainKey = [node.head.text, node.templateSpans[0].literal.text];
      // 패키지 묶음(import() 배열) 다음 문장들에서 register<종류>Plugin 을 부르면 그 묶음은 그 종류의 탭 플러그인이다(다음 묶음이 나오기 전까지)
      if (ts.isArrayLiteralExpression(node) && node.elements.some(isImport)) {
        const pkgs = node.elements.filter(isImport).map((e) => e.arguments[0].text);
        let st = node;
        while (st.parent && !ts.isBlock(st.parent) && !ts.isSourceFile(st.parent)) st = st.parent;
        const list = st.parent?.statements ?? [];
        for (const next of list.slice(list.indexOf(st) + 1)) {
          if (hasImportArray(next)) break;
          for (const kind of pluginKinds(next)) pkgs.forEach((x) => pluginPkgs.set(kind, [...new Set([...(pluginPkgs.get(kind) ?? []), x])]));
        }
      }
      ts.forEachChild(node, visit);
    };
    const isImport = (e) => ts.isCallExpression(e) && e.expression.kind === ts.SyntaxKind.ImportKeyword && e.arguments[0] && ts.isStringLiteral(e.arguments[0]);
    const hasImportArray = (n) => { let hit = false; const v = (x) => { if (hit) return; if (ts.isArrayLiteralExpression(x) && x.elements.some(isImport)) hit = true; else ts.forEachChild(x, v); }; v(n); return hit; };
    const pluginKinds = (n) => { const out = new Set(); const v = (x) => { if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression)) { const m = /^register(\w+)Plugin$/.exec(x.expression.name.text); if (m) out.add(m[1]); } ts.forEachChild(x, v); }; v(n); return out; };
    visit(sf);
  }
  // 탭 플러그인을 꺼내 쓰는 기능(get<종류>Plugins): 그 화면의 API 에 플러그인 패키지의 API 를 더한다
  const plugged = new Map();
  for (const [kind, pkgs] of pluginPkgs) {
    const re = new RegExp(`\\bget${kind}Plugins\\b`);
    const hosts = features.filter((ft) => srcFiles.some((f) => f.startsWith(`features/${ft}/src/`) && re.test(textOf.get(f))));
    const fs = pkgs.map((x) => pkgOf.get(x) ?? pkgOf.get(x.split('/').slice(0, 2).join('/'))).filter(Boolean);
    hosts.forEach((h) => plugged.set(h, [...new Set([...(plugged.get(h) ?? []), ...fs.filter((x) => x !== h)])]));
  }
  const adminOrder = [...C.values()].find((v) => Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object' && x.id && x.titleKey)) ?? null;
  const gov = { merge: new Set(C.get('GOVERNANCE_MERGE_SOURCE_SECTION_IDS') ?? []), into: C.get('GOVERNANCE_ACCORDION_SECTION_ID'), allow: C.get('GOVERNANCE_SIDEBAR_ITEM_IDS_ALLOWED'), order: C.get('GOVERNANCE_ITEM_ORDER') ?? [] };
  const rank = (id) => (gov.order.includes(id) ? gov.order.indexOf(id) : 1000);
  // 섹션마다 항목(등록 순서). 등록부가 같은 패키지를 여러 번 불러오면(기능 + 탭) 처음 것
  const slot = new Map();
  if (imported.length && (adminOrder || mainOrder)) {
    const bucket = new Map();
    const seenFeature = new Set();
    for (const pkg of imported) {
      const feature = pkgOf.get(pkg) ?? pkgOf.get(pkg.split('/').slice(0, 2).join('/'));
      if (!feature || seenFeature.has(feature)) continue;
      seenFeature.add(feature);
      for (const it of declared.get(feature) ?? []) {
        if (!it.section) continue;
        const sec = it.admin && gov.merge.has(it.section) ? gov.into : it.section;
        if (it.admin && sec === gov.into && Array.isArray(gov.allow) && !gov.allow.includes(it.id)) continue;
        const key = `${it.admin ? 'admin' : 'main'}:${sec}`;
        if (!bucket.has(key)) bucket.set(key, []);
        bucket.get(key).push({ ...it, feature });
      }
    }
    const sections = [
      ...(adminOrder ?? []).map((x) => ({ key: `admin:${x.id}`, titleKey: x.titleKey, scope: 'admin' })),
      ...(mainOrder ?? []).filter((x) => typeof x === 'string').map((id) => ({ key: `main:${id}`, titleKey: mainKey ? `${mainKey[0]}${id}${mainKey[1]}` : null, scope: 'main' })),
    ];
    sections.forEach((sec, si) => {
      let items = bucket.get(sec.key) ?? [];
      if (sec.key === `admin:${gov.into}` && gov.order.length) items = [...items].sort((a, b) => rank(a.id) - rank(b.id));
      // 섹션 제목: 등록부의 문구 키, 없으면 분류표에서 그 섹션 항목의 메뉴 위치
      const first = items.map((it) => (itemPrefix[it.id] ?? itemPrefix[`admin-${it.id}`] ?? [])).flat().map((x) => String(x).replace(/[:.*]+$/, '')).find((r) => place.has(r));
      const title = (sec.titleKey && say(sec.titleKey)) ?? (first ? place.get(first).path[0] : sec.key.split(':')[1]);
      items.forEach((it, ii) => slot.set(`${sec.scope}:${it.feature}:${it.id}`, { menu: [title, say(it.titleKey) ?? it.id], order: si * 1000 + ii, scope: sec.scope }));
    });
  }
  let notRegistered = 0;
  for (const [feature, items] of declared) {
    const own = [...new Set([feature, ...(plugged.get(feature) ?? [])].flatMap(reach))].flatMap((x) => srcFiles.filter((f) => f.startsWith(`features/${x}/src/`)));
    const apis = new Map();
    const keys = new Set();
    for (const f of own) {
      const text = textOf.get(f);
      for (const [fn, method, path] of callsIn(text, f)) apis.set(`${method} ${path}`, { method, path, operation: null });
      for (const m of fnRe ? text.matchAll(fnRe) : []) { const a = apiFns.get(m[1]); if (a) apis.set(`${a.method} ${a.path}`, { ...a, operation: m[1] }); }
      for (const m of text.matchAll(KEY_RE)) keys.add(m[1]);
    }
    for (const it of items) {
      // 관리 화면 항목(adminSection 객체)은 /admin, 그 밖은 사용자 화면 /main. 등록부가 있으면 등록부의 자리(섹션 · 차례), 등록부에 없으면 그 설치에 없는 화면
      const admin = it.admin;
      const at2 = slot.get(`${admin ? 'admin' : 'main'}:${feature}:${it.id}`);
      if (slot.size && !at2) { notRegistered++; continue; }
      // 메뉴 권한: 분류표의 그 화면 id, 없으면 「admin-」 을 붙인 id(분류표가 거버넌스 화면을 그렇게 적는다)
      const prefixes = itemPrefix[it.id] ?? itemPrefix[`admin-${it.id}`] ?? [];
      const resource = (Array.isArray(prefixes) ? prefixes : [prefixes]).map((p) => String(p).replace(/[:.*]+$/, '')).find((r) => place.has(r)) ?? null;
      const title = say(it.titleKey) ?? it.id;
      // 분류표에 권한 자원이 없으면 분류표에서 화면 제목과 같은 이름의 메뉴(계약 판과 같은 대체)
      const at = resource ? place.get(resource) : [...place.values()].find((x) => x.path[1] === title) ?? null;
      // 조작 이름: 계약의 요소 이름이 없어 하는 일(메서드)과 함수 이름으로 적는다(「삭제 · deleteDataCategory」)
      const VERB = { GET: '조회', POST: '실행', PUT: '수정', PATCH: '수정', DELETE: '삭제' };
      const list = [...apis.values()].map((a) => ({ ...a, action: a.method === 'GET' ? 'read' : 'write', name: `${VERB[a.method] ?? a.method} · ${a.operation ?? a.path}`, role: null, views: [], perms: resource ? [resource] : [] }));
      screens.push({
        id: it.id, title, description: say(it.descriptionKey) ?? '', route: `/${admin ? 'admin' : 'main'}?view=${it.id}`,
        scope: at2?.scope ?? at?.scope ?? null, menu: at2?.menu ?? (at ? [at.path[0], title] : null), order: at2?.order ?? at?.order ?? 9999, resource,
        rights: resource && list.some((a) => a.method !== 'GET') ? [resource] : [], apis: list, derived: true,
        ...(keys.size ? { keys: [...keys].sort().slice(0, 400) } : {}),
      });
    }
  }
  // 권한 자원의 메뉴 위치도 등록부의 자리로 맞춘다(그 자원을 쓰는 화면 가운데 앞선 자리). 관리 권한의 「제품 메뉴」 와 역할 범위의 메뉴가 왼쪽 탭 이름과 같게
  if (slot.size) {
    for (const sc of screens.filter((x) => x.derived && x.resource && x.menu).sort((a, b) => b.order - a.order)) {
      place.set(sc.resource, { ...(place.get(sc.resource) ?? {}), scope: sc.scope, path: sc.menu, order: sc.order });
    }
  }
  skipped.push(`계약 파일이 없는 판: 코드(API 함수 · 기능 모듈 · 기능 등록부 · 권한 분류표)에서 뽑음${slot.size ? `, 등록부에 없는 화면 ${notRegistered}개는 뺌` : ', 기능 등록부를 못 찾아 메뉴는 권한 분류표로'}`);
  // 그 판 프론트 코드 어디에서든 부르는 API 경로(화면에 묶이지 않은 것 포함): 수집기가 「이 설치에 없는 원본」을 가른다(install.api_of)
  apiPaths = [...new Set(srcFiles.flatMap((f) => callsIn(textOf.get(f), f).map(([, m, p]) => `${m} ${p}`)))].sort();
}
const at = git('log', '-1', '--format=%cI', ref).trim();
const head = git('rev-parse', ref).trim();
// 권한 자원 → 메뉴 위치(분류 › 메뉴): 화면이 없는 권한 자원에도 제품 메뉴 이름을 붙인다
const places = Object.fromEntries([...place].map(([r, x]) => [r, { scope: x.scope, path: x.path, order: x.order }]));
// 못 읽은 계약도 남긴다: 그 판에서는 계약에 없는 원본을 「이 설치에 없음」으로 볼 수 없다(install.api_of)
writeFileSync(out, JSON.stringify({ ref, refFrom, ...(label ? { label } : {}), head, at, source: derived ? 'code' : 'contracts', keysRead: true, screens, places, skipped, ...(apiPaths ? { apiPaths } : {}) }, null, 1), 'utf8');
console.log(`화면 ${screens.length} · 메뉴 위치 있음 ${screens.filter((s) => s.menu).length} · API ${screens.reduce((a, s) => a + s.apis.length, 0)} · 못 읽음 ${skipped.length} → ${out}`);
skipped.slice(0, 5).forEach((x) => console.log('  못 읽음', x));
