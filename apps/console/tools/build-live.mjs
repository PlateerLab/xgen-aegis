// 증분 반영: 원본(raw.json) → 어댑터(이름 가림) → 앞 판과 비교 → 바뀐 것만 기록.
// 사용: (앱 폴더에서) node tools/build-live.mjs [<raw.json>]      설치 폴더 = 환경 변수 OPS_INTEL_HOME(없으면 앱 폴더)
//   읽는 파일: <설치 폴더>/.live-raw/raw.json (기본) 과 그 옆의 infra.json · screens.json · redact.json
//   쓰는 파일: <설치 폴더>/public/data/live.json (사이트가 1분마다 다시 읽고, 앱을 빌드할 때 첫 판으로 들어간다)
//   종료 코드: 0 = 바뀜, 3 = 그대로(배포할 필요 없음)
import './env.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ssrServer } from './ssr.mjs';
import { PICK_ROLES } from './roles.mjs';

const HOME = resolve(process.env.OPS_INTEL_HOME ?? '.');
const rawPath = process.argv[2] ?? resolve(HOME, '.live-raw/raw.json');
const PUB = resolve(HOME, 'public/data/live.json');
const server = await ssrServer();
const A = await server.ssrLoadModule('/src/adapters/xgenAdmin.ts');
const R = await server.ssrLoadModule('/src/model/rules.ts');
const W = await server.ssrLoadModule('/src/model/world.ts');
const C = await server.ssrLoadModule('/src/model/checks.ts');
const S = await server.ssrLoadModule('/src/model/schema.ts');

const raw = JSON.parse(readFileSync(rawPath, 'utf8'));
// 운영 정책(설치 파일의 policy: 한도 임박 기준 · 슈퍼유저 비율 · 결재 대기 일수). 없으면 기본값. 판정과 화면이 같은 값을 쓴다
const installPath = process.env.OPS_INTEL_INSTALL ?? resolve(HOME, 'install.json');
const installDoc = existsSync(installPath) ? JSON.parse(readFileSync(installPath, 'utf8')) : {};
const policy = installDoc.policy ?? undefined;
// 설치의 화면 설정(첫 화면 · 역할 층). 화면이 판과 함께 받아 쓴다
const consoleConf = installDoc.console && typeof installDoc.console === 'object' ? installDoc.console : undefined;
S.setPolicy(policy);
// 읽지 못한 원본(응답 코드)과 일부러 읽지 않은 원본('quiet': 읽기만 해도 제품에 기록이 남는 경로)
// 'absent': 이 설치의 화면 계약에 그 원본을 읽는 요소가 없어 부르지 않은 원본(이 설치에 없는 기능, 실패가 아니다)
const bad = Object.entries(raw.status).filter(([, s]) => s !== 200 && s !== 'quiet' && s !== 'absent');
const quiet = Object.entries(raw.status).filter(([, s]) => s === 'quiet').map(([k]) => k);
const absent = Object.entries(raw.status).filter(([, s]) => s === 'absent').map(([k]) => k);
// 에이전트 이름은 보이게, 사용자 이름은 가린다. 에이전트 이름 속에 든 사람 이름과 바꾸기 목록(원본 폴더의 redact.json: 고객사 이름 등)은 바꿔서 낸다.
// 사람 이름은 글자 종류와 상관없이 그 설치의 사용자 목록에서 온다: 전체 이름, 띄어 쓴 이름의 각 낱말, 한글 3~4자 이름의 이름 부분, 아이디 · 메일 앞부분.
// 계정 표시로 흔한 말(게스트 · 테스트 · admin …)은 사람 이름이 아니다. 시험 · 서비스 계정 이름에 든 제품 낱말(Gateway · security …)도 아니다:
// 제품 자신의 말(화면 계약 · 스키마 · 인프라 이름 · 설정 키)에 있는 로마자 낱말은 낱말 단위로는 가리지 않는다(전체 이름 · 아이디 · 메일은 그대로 가린다)
const NOT_A_NAME = new Set(['게스트', '테스트', '관리자', '사용자', '운영자', 'admin', 'administrator', 'guest', 'test', 'tester', 'user', 'demo', 'root', 'system', 'super', 'superuser', 'dev', 'developer', 'manager', 'operator', 'support', 'service', 'bot']);
const users = raw.data.users?.users ?? [];
const sidePath = (name) => rawPath.replace(/[^/\\]+$/, name);
const productText = [
  existsSync(sidePath('screens.json')) ? readFileSync(sidePath('screens.json'), 'utf8') : '',
  existsSync(sidePath('infra.json')) ? readFileSync(sidePath('infra.json'), 'utf8') : '',
  JSON.stringify(S.OT),
  ((raw.data.config?.persistent_summary?.configs) ?? []).map((x) => x.env_name).join(' '),
].join(' ');
const productWords = new Set((productText.match(/[A-Za-z][A-Za-z0-9]{2,}/g) ?? []).map((w) => w.toLowerCase()));
// 제품 역할 이름과 같은 표시 이름(「도구권한 시연 관리자」 같은 시연 계정)은 역할 · 계정 이름이지 사람 이름이 아니다
const roleNames = new Set((raw.data.roles?.roles ?? []).flatMap((r) => [r.display_name, r.name]).filter(Boolean).map((x) => String(x).trim().toLowerCase()));
const okName = (x) => !!x && (/[가-힣]/.test(x) ? x.length >= 2 : x.length >= 3) && !NOT_A_NAME.has(x.toLowerCase()) && !roleNames.has(x.toLowerCase());
// 사람 계정: 표시 이름이 사람 이름 모양(한글 2~4자, 또는 대문자로 시작하는 로마자 두세 낱말)이다. 그 계정만 이름 낱말 · 아이디 · 메일 앞부분까지 가린다.
// 공용 · 시험 · 서비스 계정(「guide」 「보안 점검」 같은 표시 이름)은 표시 이름 전체만 가린다
const personLike = (full) => !NOT_A_NAME.has(full.toLowerCase()) && (/^[가-힣]{2,4}$/.test(full) || /^[A-Z][a-z]+( [A-Z][a-z]+){1,2}$/.test(full));
// 같은 사람의 둘째 계정처럼 표시 이름 뒤에 차례 숫자 · 괄호가 붙은 것(「홍길동2」 · 「홍길동 (시험)」)은 그 앞이 사람 이름이다.
// 그 이름이 다른 글(결재선 이름 「홍길동결재」 등)에 들어가도 가리고 누출 검사에 걸리게 한다
const bareName = (full) => (/^([가-힣]{2,4}|[A-Z][a-z]+(?: [A-Z][a-z]+){1,2})(?:[\s_-]*\d+|\s*\([^)]*\))$/.exec(full)?.[1] ?? full);
const nameBits = (u) => {
  const shown = typeof u.full_name === 'string' ? u.full_name.trim() : '';
  const full = bareName(shown);
  const out = [shown, full];
  if (personLike(full)) {
    if (/\s/.test(full)) out.push(...full.split(/\s+/).filter((w) => !productWords.has(w.toLowerCase())));
    if (/^[가-힣]{3,4}$/.test(full)) out.push(full.slice(1));
    const acct = [u.username, typeof u.email === 'string' && u.email.includes('@') ? u.email.split('@')[0] : ''].map((x) => String(x ?? '').trim());
    out.push(...acct.filter((x) => !productWords.has(x.toLowerCase())));
  }
  return out.filter(okName);
};
const people = [...new Set(users.flatMap(nameBits))].sort((a, b) => b.length - a.length);
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 한글은 붙여 쓰므로 그대로, 로마자 · 숫자는 낱말 경계로(「Liam」 이 「William」 안에서 바뀌지 않게)
const wordRe = (x) => new RegExp(/^[A-Za-z0-9]/.test(x) ? `(?<![A-Za-z0-9])${esc(x)}(?![A-Za-z0-9])` : esc(x), 'gi');
// 사용자 가명: 번호 대신 누구나 가명으로 아는 옛 인물 이름(홍길동 · 이순신 …)을 사용자 id 순서로 붙인다(id 가 같으면 판이 바뀌어도 같은 가명).
// 실제 사용자 이름과 같거나 실제 이름을 품은 가명은 쓰지 않는다. 다 쓰면 「홍길동 2」 처럼 차례를 붙인다
const realNames = [...new Set(users.flatMap((u) => { const x = String(u.full_name ?? '').trim(); return [x, bareName(x)]; }))].filter((x) => x.length >= 2);
const POOL = ['홍길동', '이순신', '강감찬', '을지문덕', '유관순', '안중근', '김유신', '장영실', '신사임당', '정약용', '허준', '윤봉길', '이황', '정몽주', '최무선', '계백', '연개소문', '장보고', '김정호', '한석봉',
  '황희', '맹사성', '김홍도', '신윤복', '허균', '김시습', '최치원', '서희', '윤관', '최영', '정도전', '권율', '곽재우', '김종서', '성삼문', '박팽년', '조광조', '송시열', '유성룡', '이항복',
  '이덕형', '김만덕', '논개', '허난설헌', '홍대용', '박제가', '정약전', '안창호', '이봉창', '주시경', '방정환', '윤동주', '이육사', '한용운', '김좌진', '홍범도', '신채호', '이상설', '최익현', '전봉준',
  '김대건', '문익점', '정인지', '신숙주', '박연', '온달', '왕건', '설총', '원효', '의상', '혜초', '도선', '지눌', '일연', '이규보', '정철', '윤선도', '김만중', '박세당', '정선',
  '대조영', '을파소', '사명대사', '서산대사', '강수', '김부식', '최충', '김춘추', '박혁거세', '주몽', '온조', '근초고', '광개토', '진흥', '선덕', '원광', '자장', '담징', '왕인', '아직기',
  '양만춘', '흑치상지', '최승로', '양규', '하공진', '김윤후', '배중손', '이색', '이승휴', '안향', '우탁', '김방경', '하륜', '조준', '권근', '변계량', '김담', '이순지', '이지함', '서경덕',
  '조식', '기대승', '이언적', '성혼', '김장생', '송준길', '허목', '윤휴', '박세채', '이익', '안정복', '유형원', '유수원', '홍양호', '이덕무', '유득공', '서유구', '김정희', '신위', '조희룡',
  '최한기', '김병연', '박규수', '오경석', '유홍기', '김홍집', '어윤중', '서재필', '이상재', '남궁억', '지석영', '이위종', '민영환', '최재형', '이회영', '김마리아', '남자현', '권기옥', '나석주', '김원봉',
  '지청천', '이범석', '안재홍', '여운형', '조만식', '이승훈', '양기탁', '전형필', '우장춘', '석주명', '장기려', '이중섭', '박수근', '나혜석', '김소월', '이효석', '현진건', '김유정', '나운규', '안익태',
  '홍난파', '윤심덕', '손기정', '남승룡', '엄복동', '안용복', '김덕령', '정기룡', '이억기', '원균', '정발', '송상현', '신립', '김시민', '조헌', '고경명', '유정', '휴정']
  .filter((x, i, a) => a.indexOf(x) === i && !realNames.some((r) => r === x || x.includes(r) || r.includes(x)));
const pseudoOf = new Map();
[...users].sort((a, b) => Number(a.id) - Number(b.id) || String(a.id).localeCompare(String(b.id))).forEach((u) => {
  const k = Number.isFinite(Number(u.id)) ? Math.max(0, Number(u.id) - 1) : pseudoOf.size;
  pseudoOf.set(String(u.id), POOL[k % POOL.length] + (k >= POOL.length ? ` ${Math.floor(k / POOL.length) + 1}` : ''));
});
const personName = (id) => pseudoOf.get(String(id)) ?? `사용자 #${id}`;
// 에이전트 이름 속 사람 이름은 그 사람의 가명으로 바꾼다(누구 것인지 모르는 낱말은 「사용자」)
const ownerOfBit = new Map();
users.forEach((u) => nameBits(u).forEach((b) => { if (!ownerOfBit.has(b)) ownerOfBit.set(b, String(u.id)); }));
const peopleRe = people.map((x) => [wordRe(x), ownerOfBit.has(x) ? personName(ownerOfBit.get(x)) : '사용자']);
const redactPath = rawPath.replace(/[^/\\]+$/, 'redact.json');
const words = existsSync(redactPath) ? Object.entries(JSON.parse(readFileSync(redactPath, 'utf8')).replace ?? {}).sort((a, b) => b[0].length - a[0].length) : [];
const wordsRe = words.map(([from, to]) => [new RegExp(esc(from), 'gi'), to]);
// 같은 글은 같은 결과라 한 번만 바꾼다(어댑터가 글 칸마다 부르고, 원본 출처를 가리느라 어댑터를 원본 수만큼 다시 돌린다)
const shown = new Map();
const agentName = (name) => {
  let s = shown.get(name);
  if (s !== undefined) return s;
  s = name.trim();
  peopleRe.forEach(([re, to]) => { s = s.replace(re, to); });
  wordsRe.forEach(([re, to]) => { s = s.replace(re, to); });
  shown.set(name, s);
  return s;
};
// 인프라 원본(tools/sync-infra.py)이 원본 옆에 있으면 함께 옮긴다
const infraPath = rawPath.replace(/[^/\\]+$/, 'infra.json');
const infraText = existsSync(infraPath) ? readFileSync(infraPath, 'utf8') : '';
if (infraText) raw.infra = JSON.parse(infraText);
// 경로 맞추기: 화면 계약의 경로 변수({id} · ${id} · :id)는 아무 마디와 맞는다
const segs = (p) => p.split('?')[0].replace(/\/+$/, '').split('/');
const param = (s) => /^(\{.*\}|\$\{.*\}|:\w+|<.*>|\[.*\])$/.test(s);
// 같은 자원을 다루는 API: 원본 경로와 마지막 마디만 다르거나(목록 · 단건) 그 아래. 「/api/<영역>」 만 같은 것은 빼고 본다
const kin = (tpl, path) => {
  const a = segs(tpl), b = segs(path);
  let n = 0;
  while (n < Math.min(a.length, b.length) && (a[n] === b[n] || param(a[n]))) n++;
  return n >= Math.max(b.length - 1, 4);
};
// 항목마다 그 항목을 만들거나 값을 보태는 원본 키(그 키를 빼면 사라지거나 바뀌는 항목). 바꾸는 통제의 권한을 API 단위로 좁힐 때 쓴다
const feedersOf = new Map();
// 그중 그 키를 빼면 항목이 아예 사라지는 키(항목을 만드는 원본)
const makersOf = new Map();
// 관리 화면 목록: 그 설치가 돌리는 프론트 판의 화면 계약(tools/scan-screens.mjs → screens.json). 설치가 정의한 권한 목록을 읽었으면
// 그 목록에 권한 자원이 없는 화면은 이 설치에 없는 화면이다(프론트 판이 백엔드보다 앞서거나 다른 가지). 빼고 남긴다
const screensPath = rawPath.replace(/[^/\\]+$/, 'screens.json');
const screensDoc = existsSync(screensPath) ? JSON.parse(readFileSync(screensPath, 'utf8')) : null;
const envRes = new Set([
  ...Object.keys(raw.data.permissions?.defined ?? {}),
  ...(raw.data.permissions?.db ?? []).map((x) => x.resource),
  ...Object.values(raw.data.rolePermissions ?? {}).flat().map((p) => String(p).replace(/:[^:]*$/, '')),
].filter(Boolean));
const notHere = screensDoc && envRes.size ? screensDoc.screens.filter((x) => x.resource && !envRes.has(x.resource)) : [];
if (screensDoc) {
  screensDoc.screens = screensDoc.screens.filter((x) => !notHere.includes(x));
  raw.screens = screensDoc;
}
// 그 설치가 돌리는 제품 판의 도구 묶음 정의(tools/scan-kinds.py). 없으면 어댑터가 제품 사실 표를 쓴다(판을 확인한 경우만)
if (existsSync(sidePath('kinds.json'))) raw.kinds = JSON.parse(readFileSync(sidePath('kinds.json'), 'utf8'));
// 오류 출처(tools/scan-errors.py): 오류 함수 → 그 함수를 정의한 제품 저장소(오류 묶음 → 워크로드)
if (existsSync(sidePath('error-sources.json'))) raw.errorSources = JSON.parse(readFileSync(sidePath('error-sources.json'), 'utf8'));
// 제품 사실 근거 줄 확인(tools/scan-facts.mjs)과 설치가 돌리는 가지(tools/branches.py): 어댑터가 사실마다 그 설치에서 확인됐는지 정한다
if (existsSync(sidePath('facts.json'))) raw.facts = JSON.parse(readFileSync(sidePath('facts.json'), 'utf8'));
if (existsSync(sidePath('branches.json'))) raw.branches = JSON.parse(readFileSync(sidePath('branches.json'), 'utf8'));
// 배포된 에이전트의 시스템 프롬프트 판정(tools/judge-prompts.py): 에이전트마다 판정 · 근거 한 줄 · 판정 모델 · 판정 시각
if (existsSync(sidePath('prompt-judge.json'))) raw.promptJudge = JSON.parse(readFileSync(sidePath('prompt-judge.json'), 'utf8'));
// 가지별 사실 덮어쓰기: 그 설치가 가진 다시 읽은 사실(설치 파일 facts.overlays, 없으면 설치 파일 옆 fact-overlays.json)
const overlaysPath = resolve(dirname(installPath), installDoc.facts?.overlays ?? 'fact-overlays.json');
if (existsSync(overlaysPath)) raw.factOverlays = JSON.parse(readFileSync(overlaysPath, 'utf8'));
let c = A.fromAdminApis(raw, { mask: true, agentName, personName });
// 화면 목록(screen:*)이 다른 원본과 같은 경로이고 그 원본이 이미 항목을 만들면(그 원본을 빼면 항목이 사라지면) 그 화면 목록은 뺀다(같은 자원을 두 번 올리지 않는다).
// 경로가 다르면(같은 자원 가족이라도 이력 · 보존 정책처럼 다른 자원) 남긴다. 사용자 글 칸은 동기화가 이미 버린다(sync-xgen trim_screen)
{
  const same = (a, b) => String(a).split('?')[0].replace(/\/+$/, '') === String(b).split('?')[0].replace(/\/+$/, '');
  const own = (objs) => objs.filter((o) => !String(o.type).startsWith('Scr_')).length;
  const baseN = own(c.objects);
  const makesItems = new Map();
  const makes = (k) => {
    if (!makesItems.has(k)) {
      let n = baseN;
      try { n = own(A.fromAdminApis({ ...raw, data: { ...raw.data, [k]: undefined } }, { mask: true, agentName, personName }).objects); } catch { /* 이 원본 없이 못 돌면 만든다고 본다 */ n = -1; }
      makesItems.set(k, n < baseN);
    }
    return makesItems.get(k);
  };
  const dup = Object.keys(raw.urls ?? {}).filter((s) => s.startsWith('screen:') && raw.data[s] && Object.keys(raw.urls).some((k) => !k.startsWith('screen:') && same(raw.urls[s], raw.urls[k]) && makes(k)));
  if (dup.length) {
    dup.forEach((s) => { raw.data[s] = undefined; delete raw.urls[s]; });
    c = A.fromAdminApis(raw, { mask: true, agentName, personName });
  }
  console.log(`화면 목록 ${Object.keys(raw.urls ?? {}).filter((s) => s.startsWith('screen:')).length}(겹쳐서 뺀 것 ${dup.length})`);
}
// 일부만 읽은 원본: 그 원본이 만드는 항목의 종류와 연결에만 단다(그 원본을 빼고 어댑터를 다시 돌려 사라지는 것, 어댑터 xgenAdmin.ts partialMarks).
// 관리 화면 잇기(아래)가 더하는 연결과 섞이지 않게 어댑터 결과만으로 여기서 정하고, 표시는 판정 직전에 단다
const partialOf = A.partialMarks(c, Object.keys(raw.partial ?? {}), (k) => A.fromAdminApis({ ...raw, data: { ...raw.data, [k]: undefined } }, { mask: true, agentName, personName }));
// 앞 판은 그때의 이름 가리기 · 바꾸기 목록으로 만든 것이라 지금 기준으로 한 번 더 가린다(그 뒤 새로 가리게 된 이름이 앞 판을 거쳐
// 변경 이력의 이전 값으로 공개 파일에 돌아오지 않게). 바꾸기 목록은 글 전체에. 사람 이름은 항목 이름이면 이번 빌드가 그 이름을 가린 결과와
// 같아지는 경우에만(가리지 않는 자리의 흔한 낱말을 바꾸지 않게), 이력 글에는 전체 이름 · 로마자 이름만(누출 검사가 보는 이름과 같다)
const scrub = (text) => wordsRe.reduce((s, [re, to]) => s.replace(re, to), text);
const maskPeople = (x, res = peopleRe) => (typeof x === 'string' ? res.reduce((s, [re, to]) => s.replace(re, to), x) : x);
const fullRe = peopleRe.filter((_r, i) => /^[A-Za-z0-9]/.test(people[i]) || realNames.includes(people[i]));
const prev = existsSync(PUB) ? JSON.parse(scrub(readFileSync(PUB, 'utf8'))) : null;
if (prev) {
  const nowTitle = new Map(c.objects.map((o) => [o.id, o.title]));
  prev.objects.forEach((o) => { const m = maskPeople(o.title); if (m !== o.title && nowTitle.get(o.id) === m) o.title = m; });
  (prev.changes ?? []).forEach((ch) => ['added', 'removed', 'changed'].forEach((k) => (ch[k] ?? []).forEach((x) => {
    if (x && typeof x === 'object') ['title', 'from', 'to'].forEach((f) => { x[f] = maskPeople(x[f], fullRe); });
  })));
}
// 원본 키 → 그 원본이 만드는(가장 가까운) 종류, 그 원본을 읽는 관리 화면. 일부만 읽은 원본을 화면에 업무 이름으로 적을 때 쓴다
const sourceHome = new Map();
const sourceMenu = new Map();
const menus = screensDoc && raw.urls ? screenMenus(screensDoc.screens) : prev?.menus ?? [];
// 바꾸는 통제: 통제 항목마다 그 항목을 다루는 관리 화면(설정은 그 설정의 화면, 나머지는 그 종류의 대표 화면)에서 그 항목을 바꾸는 데 드는 권한.
// 그 항목을 만드는 원본과 같은 자원의 쓰기 API 가 있으면 그 API 들이 요구하는 권한으로 좁히고, 없으면 그 화면에서 바꾸는 데 드는 권한 전부
{
  const byId = new Map((screensDoc?.screens ?? []).map((x) => [x.id, x]));
  const byMenu = new Map(menus.map((m) => [m.menu, m]));
  const home = new Map();
  menus.forEach((m) => (m.primary ?? []).forEach((t) => { if (!home.has(t)) home.set(t, m); }));
  const rights = new Set(c.objects.filter((o) => o.type === 'ManageRight').map((o) => o.id));
  const to = new Set(S.LT.governs?.to ?? []);
  const have = new Set(c.links.map((x) => `${x.type}|${x.from}|${x.to}`));
  let n = 0;
  // 제품에 없는 통제(제품 보강 대상)는 바꿀 화면이 없다
  // 그 원본 경로를 바꾸는 쓰기 API: 같은 경로이거나 그 경로의 한 건(…/{id})인 API 가 있으면 그것만, 없으면 같은 자원의 API(마지막 마디만 다른 것까지)
  const same = (tpl, p) => { const a = segs(tpl), b = segs(p); return (a.length === b.length || (a.length === b.length + 1 && param(a[a.length - 1]))) && b.every((x, i) => x === a[i] || param(a[i])); };
  const writesTo = (sc, keys) => keys.map((k) => raw.urls?.[k]).filter(Boolean).map((p) => {
    const w = sc.apis.filter((a) => a.method !== 'GET' && a.action !== 'read');
    const exact = w.filter((a) => same(a.path, p));
    return new Set((exact.length ? exact : w.filter((a) => kin(a.path, p))).flatMap((a) => a.perms ?? []));
  }).filter((x) => x.size);
  // 원본마다 그 원본 자원을 바꾸는 API 의 권한. 항목을 만드는 원본이 있으면 그 원본으로, 없으면 값을 보태는 원본들로 본다.
  // 원본이 여럿이면 모든 원본에 공통인 권한(넓은 원본 때문에 넓어지지 않게), 공통이 없으면 합친다
  const rightsAt = (sc, o) => {
    const made = writesTo(sc, makersOf.get(o.id) ?? []);
    const per = made.length ? made : writesTo(sc, feedersOf.get(o.id) ?? []);
    const common = per.length ? [...per[0]].filter((r) => per.every((x) => x.has(r))) : [];
    return common.length ? common : [...new Set(per.flatMap((x) => [...x]))];
  };
  const screenOf = (m) => m && byId.get(/view=([\w-]+)/.exec(m.route ?? '')?.[1]);
  c.objects.filter((o) => to.has(o.type) && o.props.exists !== false).forEach((o) => {
    // 운영 설정은 한 설정 저장소의 같은 쓰기 API 를 여러 화면이 같이 쓴다(경로로는 어느 화면의 권한인지 모른다): 그 설정의 화면(없으면 종류의 대표 화면) 하나만 본다.
    // 운영 설정의 「화면」 은 그 설정을 바꾸는 화면이다(관리 권한의 「제품 메뉴」 는 그 권한을 쓰는 화면이라 쓰지 않는다).
    // 그 밖의 통제는 대표 화면과, 그 종류를 보이며 그 항목의 원본을 바꾸는 API 가 있는 다른 화면들
    const shared = o.type === 'Setting' || o.type === 'SettingGroup';
    const main = screenOf((o.type === 'Setting' && typeof o.props.menu === 'string' && byMenu.get(o.props.menu)) || home.get(o.type));
    const others = shared ? [] : menus.filter((m) => (m.types ?? []).includes(o.type)).map(screenOf).filter((sc) => sc && sc !== main);
    const rs = new Set([...(main ? (rightsAt(main, o).length ? rightsAt(main, o) : main.rights ?? []) : []), ...others.flatMap((sc) => rightsAt(sc, o))]);
    [...rs].map((r) => `mr-${r}`).filter((r) => rights.has(r) && !have.has(`governs|${r}|${o.id}`)).forEach((r) => {
      c.links.push({ type: 'governs', from: r, to: o.id });
      have.add(`governs|${r}|${o.id}`);
      n++;
    });
  });
  console.log(`설치 구조: 프론트 ${screensDoc?.label ?? screensDoc?.ref ?? '?'}@${String(screensDoc?.head ?? '').slice(0, 8)} · 권한 자원 ${envRes.size} · 관리 권한 ${rights.size} · 바꾸는 통제 ${n} · 이 설치에 없는 화면 ${notHere.length}${notHere.length ? `(${notHere.map((x) => x.title).join(', ')})` : ''}`);
}
// 일부만 읽은 원본 표시를 단다(어댑터 결과만으로 앞에서 정한 항목 종류 · 연결)
partialOf.mark();
// 판정하지 못한 규칙(원본 미연결 항목을 본 규칙)은 열림 · 닫힘을 세지 않는다: 앞 판의 그 규칙 공백은 이번 판에 닫힌 것이 아니다
const judged = R.judge(new W.World(c.objects, c.links));
const unjudged = new Set(judged.unjudged.map((u) => u.rule));
const prevGaps = prev ? R.evaluate(new W.World(prev.objects, prev.links)).filter((f) => !unjudged.has(f.rule)).map((f) => f.title) : [];
// 쌓이는 기록(스키마 history: 활동 기록)은 「바뀐 것」 이력에 세지 않는다(이력은 통제 상태의 변화다). 기록이 늘면 데이터는 바뀐 것으로 본다(대화 그래프 · 공개 파일이 따라가게)
const hist = new Set(S.OBJECT_TYPES.filter((t) => t.history).map((t) => t.id));
const histIds = (s) => new Set((s?.objects ?? []).filter((o) => hist.has(o.type)).map((o) => o.id));
const govOnly = (s, ids) => s && { objects: s.objects.filter((o) => !ids.has(o.id)), links: s.links.filter((x) => !ids.has(x.from) && !ids.has(x.to)) };
const histSig = (s, ids) => JSON.stringify([(s?.objects ?? []).filter((o) => ids.has(o.id)).map((o) => [o.id, o.title, o.props]), (s?.links ?? []).filter((x) => ids.has(x.from) || ids.has(x.to)).map((x) => [x.type, x.from, x.to])]);
const [histPrev, histNext] = [histIds(prev), histIds(c)];
const histChanged = histSig(prev, histPrev) !== histSig(c, histNext);
// 관측값(스키마 observed: 사용량 · 재시작 수 · 사용률 · 건수 · 일부만 읽음 …)은 통제 변경이 아니다: 이력에 넣지 않고 아래에서 따로 센다(물려받은 속성 포함)
const observed = (t, k) => !!(S.OT[t]?.props.find((p) => p.key === k) ?? S.inheritedProps(t).find((x) => x.prop.key === k)?.prop)?.observed;
const change = A.diffSnapshots(govOnly(prev, histPrev), govOnly(c, histNext), raw.readAt, prevGaps, judged.findings.map((f) => f.title), observed);
const obsChanged = !!prev && A.diffSnapshots(govOnly(prev, histPrev), govOnly(c, histNext), raw.readAt, [], [], (t, k) => !observed(t, k)).changed.length > 0;
// 화면 목록 항목(scr-)의 이름 · 속성 변경은 이력에 값을 남기지 않는다(화면 목록은 칸 줄이기 방침이 바뀔 수 있고, 지난 값이 공개 이력에 남으면 안 된다)
change.changed = (change.changed ?? []).filter((x) => !String(x.id).startsWith('scr-'));
for (const k of ['added', 'removed']) change[k] = (change[k] ?? []).map((x) => (typeof x === 'object' && String(x.id).startsWith('scr-') ? { ...x, title: '화면 목록 항목' } : x));
const govSame = prev && A.isEmptyChange(change);
const same = govSame && !histChanged;
const changes = govSame ? prev.changes : [change, ...(prev?.changes ?? [])].slice(0, 60);
// 관리 화면: 제품 화면 계약(tools/scan-screens.mjs → screens.json)의 API 와 원본 키를 읽은 API(raw.urls)를 이어 종류 → 화면을 찾는다.
// 원본 키가 어떤 종류를 만드는지는 그 키를 빼고 어댑터를 다시 돌려 줄어드는 종류로 안다(키마다 손으로 적지 않는다)
function screenMenus(screens) {
  // 종류별 지문: 그 종류 항목들의 이름 · 속성 전체(키를 빼서 항목이 줄거나 값이 바뀌면 그 키가 그 종류를 만든다)
  const sig = (res) => {
    const ids = {}, all = {}, item = new Map(), props = new Map(), links = new Set();
    res.objects.forEach((o) => {
      const j = JSON.stringify([o.id, o.title, o.props]);
      (ids[o.type] ??= new Set()).add(o.id);
      (all[o.type] ??= []).push(j);
      item.set(o.id, j);
      props.set(o.id, o.props);
    });
    res.links.forEach((x) => links.add(`${x.type}|${x.from}|${x.to}`));
    return { ids, item, props, links, all: Object.fromEntries(Object.entries(all).map(([t, xs]) => [t, xs.sort().join('\n')])) };
  };
  const base = sig(c);
  const typeOf = new Map(c.objects.map((o) => [o.id, o.type]));
  // feeds: 값이 바뀌는 종류, lost: 그 키를 빼면 사라지는 항목 수(종류별)
  // rows: 그 키를 빼면 사라지거나 값이 바뀌는 항목 수(종류별). 과반이면 그 원본의 줄이 그 종류의 항목이다(건수 요약 같은 종류는 일부만 바뀐다)
  // propsBy: 그 키가 채우는 속성(종류별: 그 키를 빼면 값이 바뀌거나 항목째 사라지는 속성)
  const feeds = {}, lost = {}, rows = {}, propsBy = {};
  for (const k of Object.keys(raw.urls ?? {})) {
    let n;
    try {
      n = sig(A.fromAdminApis({ ...raw, data: { ...raw.data, [k]: undefined } }, { mask: true, agentName, personName }));
    } catch {
      continue;
    }
    feeds[k] = Object.keys(base.all).filter((t) => n.all[t] !== base.all[t]);
    const pb = (propsBy[k] = {});
    base.item.forEach((j, id) => {
      if (n.item.get(id) !== j) feedersOf.set(id, [...(feedersOf.get(id) ?? []), k]);
      if (!n.item.has(id)) makersOf.set(id, [...(makersOf.get(id) ?? []), k]);
      if (n.item.get(id) === j) return;
      const before = base.props.get(id) ?? {}, after = n.props.get(id);
      Object.keys(before).filter((p) => !after || JSON.stringify(after[p]) !== JSON.stringify(before[p])).forEach((p) => (pb[typeOf.get(id)] ??= new Set()).add(p));
    });
    lost[k] = Object.fromEntries(Object.entries(base.ids).map(([t, xs]) => [t, [...xs].filter((x) => !n.ids[t]?.has(x)).length]).filter(([, v]) => v > 0));
    rows[k] = Object.fromEntries(feeds[k].map((t) => [t, [...base.ids[t]].filter((x) => n.item.get(x) !== base.item.get(x)).length / base.ids[t].size]));
  }
  // 원본 k 의 줄이 종류 t 의 항목인가: 그 원본이 t 항목을 만들거나, t 항목의 과반을 바꾼다
  const rowsOf = (k, t) => !!lost[k]?.[t] || (rows[k]?.[t] ?? 0) >= 0.5;
  // 종류에 가까운 원본: 그 종류 항목을 가장 많이 생기게 하는 원본이 집이고, 값만 바꾸는 원본은 그다음(좁을수록 가깝다).
  // 에이전트 목록처럼 뿌리 원본은 거의 모든 종류를 바꾸므로 값만 바꾸는 종류에서는 폭으로 밀린다
  const dist = (k, t) => (!feeds[k]?.includes(t) ? Infinity : lost[k][t] ? (100000 - lost[k][t]) * 100 + feeds[k].length : 1e8 + feeds[k].length);
  Object.keys(feeds).forEach((k) => { const t = Object.keys(base.all).filter((x) => dist(k, x) < Infinity).sort((a, b) => dist(k, a) - dist(k, b))[0]; if (t) sourceHome.set(k, t); });
  // 인프라 수집(관리 API 가 아닌 원본)이 만드는 종류: 인프라 원본을 빼면 그 종류의 절반 이상이, 관리 API 원본 어느 것을 뺄 때보다 많이 사라진다. 그 종류는 제품 관리 화면이 다루지 않으므로
  // 집 화면을 두지 않는다(모델 서빙 33개 중 연결 모델이 없어 지워지는 2개 때문에 에이전트 관리 화면이 모델 서빙의 화면이 되지 않게)
  const infraLost = {};
  if (raw.infra) {
    try {
      const n = sig(A.fromAdminApis({ ...raw, infra: undefined }, { mask: true, agentName, personName }));
      Object.entries(base.ids).forEach(([t, xs]) => { infraLost[t] = [...xs].filter((x) => !n.ids[t]?.has(x)).length; });
    } catch { /* 인프라 없이 못 돌면 가르지 않는다 */ }
  }
  const fromInfra = (t) => (infraLost[t] ?? 0) * 2 >= base.ids[t].size && (infraLost[t] ?? 0) > Math.max(0, ...Object.keys(feeds).map((k) => lost[k]?.[t] ?? 0));
  const hit = (tpl, path) => { const a = segs(tpl), b = segs(path); return a.length === b.length && a.every((s, i) => s === b[i] || param(s)); };
  // 그 원본 경로 아래(하위 자원)
  const under = (tpl, path) => { const a = segs(tpl), b = segs(path); return a.length > b.length && b.every((x, i) => x === a[i] || param(a[i])); };
  // 고르는 칸(선택 · 필터 · 검색)이 부르는 GET: 그 화면에 표 · 영역 같은 목록이 따로 있으면 고를 거리를 읽는 것이다(목록이 그것뿐이면 그 화면의 목록이다.
  // 제품 계약은 목록 GET 에 검색 칸 · 선택 칸 역할을 붙이기도 한다)
  const pickGet = (a) => a.method === 'GET' && PICK_ROLES.has(String(a.role ?? ''));
  const listed = new Set(screens.filter((x) => x.apis.some((a) => a.method === 'GET' && !pickGet(a))).map((x) => x.id));
  const picks = (a, sid) => pickGet(a) && listed.has(sid);
  const byMenu = new Map();
  for (const s of screens) {
    // 화면과 원본을 잇는다: 그 경로를 읽거나(GET) 그 경로 아래 하위 자원을 다루는 화면. 고르는 칸의 GET 은 그 화면 자기 목록(screen:<화면>)일 때만
    const keys = Object.keys(feeds).filter((k) => s.apis.some((a) => (!picks(a, s.id) || k === `screen:${s.id}`) && ((a.method === 'GET' && hit(a.path, raw.urls[k])) || under(a.path, raw.urls[k]))));
    if (!keys.some((k) => feeds[k].length)) continue;
    const menu = s.menu ? s.menu.join(' > ') : s.title;
    const m = byMenu.get(menu) ?? { menu, route: s.route, order: s.order ?? 9999, scope: s.scope ?? null, sources: [], apis: [], ids: [] };
    m.sources = [...new Set([...m.sources, ...keys])];
    m.apis.push(...s.apis.map((a) => ({ ...a, sid: s.id })));
    m.ids.push(s.id);
    byMenu.set(menu, m);
  }
  // 그 원본 자원을 바꾸는 API(POST · PUT · PATCH · DELETE)가 있는가, 그 자원 API 를 몇 개 다루는가
  const writes = (m, k) => m.apis.some((a) => a.method !== 'GET' && kin(a.path, raw.urls[k]));
  const handles = (m, k) => m.apis.filter((a) => kin(a.path, raw.urls[k])).length;
  const menus = [...byMenu.values()];
  // 화면이 종류에 얼마나 가까운가: 그 화면이 읽는 원본 중 그 종류에 가장 가까운 원본의 거리
  const near = (m, t) => Math.min(...m.sources.map((k) => dist(k, t)));
  for (const t of Object.keys(base.all)) {
    const ranked = menus.map((m) => ({ m, d: near(m, t) })).filter((x) => x.d < Infinity);
    if (!ranked.length || fromInfra(t)) continue;
    const best = Math.min(...ranked.map((x) => x.d));
    // 가장 가까운 화면들이 그 종류를 다루고, 그중 그 원본 자원을 바꾸는 화면 → 그 자원 API 를 가장 많이 다루는 화면 → 원본이 적은(그 종류에 집중한) 화면 → API 가 많은(그 자원 전체를 다루는) 화면이 대표다
    const home = (m) => m.sources.filter((k) => dist(k, t) === best);
    const w = (m) => Number(home(m).some((k) => writes(m, k)));
    const h = (m) => home(m).reduce((n, k) => n + handles(m, k), 0);
    // 화면 목록(screen:<화면>)이 만든 종류는 그 화면이 대표다(같은 경로를 다른 화면도 읽더라도)
    const mine = (m) => Number(home(m).some((k) => k.startsWith('screen:') && (m.ids ?? []).includes(k.slice(7))));
    // 그 화면이 있으면 그 화면만 그 종류를 보인다(같은 목록을 고르는 칸 · 필터로 부르는 다른 화면에는 붙이지 않는다)
    const owners = ranked.filter((x) => x.d === best && mine(x.m));
    const top = (owners.length ? owners : ranked.filter((x) => x.d === best)).sort((a, b) => mine(b.m) - mine(a.m) || w(b.m) - w(a.m) || h(b.m) - h(a.m) || a.m.sources.length - b.m.sources.length || b.m.apis.length - a.m.apis.length);
    // DEBUG_SCREENS=종류,종류 로 그 종류의 원본 거리와 후보 화면을 찍는다
    if (process.env.DEBUG_SCREENS?.split(",").includes(t)) console.log("[화면]", t, "원본", Object.keys(feeds).filter((k) => dist(k, t) < Infinity).sort((a, b) => dist(a, t) - dist(b, t)).map((k) => `${k}:${dist(k, t)}`).join(" "), "| 후보", top.map((x) => `${x.m.menu} w${w(x.m)} h${h(x.m)} s${x.m.sources.length}`).join(" / "));
    top.forEach((x) => { x.m.types = [...(x.m.types ?? []), t]; });
    top[0].m.primary = [...(top[0].m.primary ?? []), t];
    // 그 종류를 가장 좁게 다루는 원본(바꾸는 종류가 가장 적은 원본)을 그대로 읽는 화면도 그 종류를 보인다(대표는 그대로).
    // 예: DB 연결 항목은 에이전트 정의가 만들지만, DB 연결 목록을 읽는 화면도 그 항목을 다룬다
    const own = Object.keys(feeds).filter((k) => feeds[k].includes(t) && rowsOf(k, t));
    const width = Math.min(...own.map((k) => feeds[k].length));
    const narrow = own.filter((k) => feeds[k].length === width);
    if (!owners.length) menus.filter((m) => !(m.types ?? []).includes(t) && m.apis.some((a) => a.method === 'GET' && !picks(a, a.sid) && narrow.some((k) => hit(a.path, raw.urls[k])))).forEach((m) => { m.types = [...(m.types ?? []), t]; });
  }
  // 제품 메뉴 순서(권한 분류표 차례)로 둔다
  // 왼쪽 관리 탭의 화면은 데이터가 없어도 싣는다(그 화면의 조작을 쓸 수 있게)
  for (const sc of screens.filter((x) => x.scope === 'admin' && x.menu)) {
    const name = sc.menu.join(' > ');
    if (!byMenu.has(name)) {
      const m = { menu: name, route: sc.route, order: sc.order ?? 9999, scope: sc.scope, sources: [], apis: [...sc.apis], screens: [sc.id], types: [], tab: true };
      byMenu.set(name, m);
      menus.push(m);
    }
  }
  // 조작: 화면 계약의 쓰기 API. 경로 변수가 있고 그 경로가 이 화면 종류를 만드는 원본과 같은 자원이면 그 종류의 줄 조작, 아니면 화면 조작
  const INPUT = { switch: 'toggle', checkbox: 'toggle', combobox: 'choice', listbox: 'choice', radio: 'choice', radiogroup: 'choice', textbox: 'text' };
  // 그 종류의 원본: 항목을 만드는 원본과, 그 종류를 가장 좁게 다루는 원본(값만 보태는 원본도)
  const makes = (t) => Object.keys(feeds).filter((k) => raw.urls[k] && feeds[k].includes(t) && rowsOf(k, t));
  // 조작 이름: 계약 요소 이름이 입력칸 이름이면(「새 카테고리 이름」) 하는 일을 붙이고, 자리표시 · 끝 괄호는 걷어 낸다
  const TYPED = new Set(['textbox', 'combobox', 'listbox', 'radio', 'radiogroup', 'spinbutton', 'searchbox']);
  const DOES = /(시작|저장|삭제|추가|변경|등록|실행|열람|재시작|해제|설정|만들기|복제|게시|확인|적용|중지|취소|초기화|검사|시험|발급|교체|로그아웃|로그인|생성|수정)$/;
  const VERB = [[/simulat|dry.?run/i, '시험'], [/validat|check/i, '검사'], [/restart/i, '재시작'], [/build|bundle/i, '만들기'], [/test/i, '시험'], [/sync/i, '동기화'], [/reset/i, '초기화']];
  const tidyLabel = (a) => {
    let n = String(a.name ?? '').replace(/\{[^}]*\}\s*(·\s*)?/g, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    if (n && TYPED.has(String(a.role ?? '')) && !DOES.test(n)) {
      const v = VERB.find(([re]) => re.test(String(a.operation ?? '')))?.[1] ?? ({ POST: '추가', PUT: '변경', PATCH: '변경', DELETE: '삭제' })[a.method] ?? '실행';
      n = `${n} · ${v}`;
    }
    return n;
  };
  let nActions = 0;
  // ── 조작이 바꾸는 것(조작마다 표를 두지 않고 계약 요소와 원본의 출처로 정한다) ──
  // 그 조작 경로의 자원을 만드는 원본(경로 변수는 아무 마디와 맞는다).
  //   줄 경로(…/{id} 로 끝남): 마지막 변수 앞까지와 원본 경로가 같거나(0: …/exceptions/{id} ↔ …/exceptions), 원본 경로의 부모가 그것(1: …/database-connection/{id} ↔ …/list)
  //   줄 아래 경로(…/{id}/rules): 마지막 변수 앞까지와 원본 경로가 같은 것만(0)
  //   변수 없는 경로: 원본 경로와 같거나(0), 원본의 부모이거나(1: …/database-connection/ ↔ …/list), 원본 아래 동작(2: …/llm-catalog/register), 형제(3: …/edit-user ↔ …/all-users)
  const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i] || param(x) || param(b[i]));
  const ownOf = (p) => {
    const s = segs(p);
    const li = s.length - 1 - [...s].reverse().findIndex(param);
    const hasP = s.some(param);
    const pre = hasP ? s.slice(0, li) : s;
    const tiers = [[], [], [], []];
    Object.keys(feeds).filter((k) => raw.urls[k]).forEach((k) => {
      const u = segs(raw.urls[k]);
      if (eq(u, pre)) tiers[0].push(k);
      else if ((!hasP || li === s.length - 1) && pre.length >= 4 && eq(u.slice(0, -1), pre)) tiers[1].push(k);
      else if (!hasP && eq(u, pre.slice(0, -1))) tiers[2].push(k);
      else if (!hasP && u.length === pre.length && pre.length > 3 && eq(u.slice(0, -1), pre.slice(0, -1))) tiers[3].push(k);
    });
    const at = tiers.findIndex((x) => x.length);
    return at < 0 ? { keys: [], tier: -1 } : { keys: tiers[at], tier: at };
  };
  // 원본들이 줄을 만드는(또는 바꿀 수 있는 값을 채우는) 종류 가운데 조작의 줄 종류: 종류의 API 이름 낱말이 조작 경로 · 이름에 많이 든 것,
  // 같으면 스키마 종류(화면 목록 종류보다), 그다음 그 원본이 줄을 많이 만드는 것, 값을 많이 바꾸는 것. 건수만 보태는 원본은 줄 원본이 아니다
  const rowTypeOf = (keys, text) => {
    const fedRows = (k, t) => (lost[k]?.[t] ?? 0) > 0 || [...(propsBy[k]?.[t] ?? [])].some((p) => S.OT[t]?.props.some((d) => d.key === p && !d.readonly));
    const ts = [...new Set(keys.flatMap((k) => feeds[k] ?? []))].filter((t) => S.OT[t] && keys.some((k) => fedRows(k, t)));
    const tw = new Set(text);
    const named = (t) => { const ws = wordsOf(S.OT[t].apiName); return ws.length ? ws.filter((w) => tw.has(w)).length / ws.length : 0; };
    const made = (t) => Math.max(...keys.map((k) => lost[k]?.[t] ?? 0));
    const share = (t) => Math.max(...keys.map((k) => rows[k]?.[t] ?? 0));
    const schema = (t) => Number(S.BASE_TYPE_IDS.has(t));
    return ts.sort((x, y) => named(y) - named(x) || schema(y) - schema(x) || made(y) - made(x) || share(y) - share(x))[0] ?? null;
  };
  // 낱말: 영문은 낙타 표기 · 구분자로 나누고 복수형을 걷는다(policies → policy). 한글은 띄어 쓴 마디
  const stem = (x) => x.replace(/ies$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
  const wordsOf = (s) => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9가-힣]+/).filter((x) => x.length >= 2).map(stem);
  const flat = (s) => String(s ?? '').replace(/\([^)]*\)/g, '').replace(/[\s·]+/g, '').toLowerCase();
  // 이름이 맞다: 요소 이름과 속성 · 항목 이름이 같거나, 짧은 쪽의 띄어 쓴 마디가 모두 긴 쪽에 든다
  const named = (el, name) => {
    const [x, y] = [flat(el), flat(name)];
    if (!x || !y) return false;
    if (x === y) return true;
    const [a, b] = String(el).length <= String(name).length ? [el, name] : [name, el];
    const ws = String(a).replace(/\([^)]*\)/g, '').split(/[\s·]+/).filter((w) => w.length >= 2);
    return ws.length >= 2 && ws.every((w) => flat(b).includes(flat(w)));
  };
  // 값 한 칸으로 읽히는 항목(설정처럼 키 · 값 줄): 값을 바꾸는 쓰기는 그 줄의 「값」 을 바꾼다
  const kvType = (t) => ['key', 'value'].every((k) => S.OT[t]?.props.some((p) => p.key === k));
  // 쓸 수 있는 속성: 측정값 · 식별값이 아니고, 그 원본이 채우는 속성
  // 식별값(키 · 꼭 있는 이름 글)은 바꾸는 속성이 아니다
  const writable = (t, keys) => (S.OT[t]?.props ?? []).filter((p) => !p.readonly && p.key !== 'key' && !(p.required && p.type === 'string') && keys.some((k) => propsBy[k]?.[t]?.has(p.key)));
  const fits = (p, input) => (input === 'toggle' ? p.type === 'bool' : input === 'choice' ? p.type === 'enum' || p.type === 'list' : input === 'text' ? p.type === 'string' || p.type === 'int' : true);
  // 속성 출처 표기(테이블.칸)의 낱말이 조작 경로 · 이름과 겹치는 정도
  const overlap = (p, text) => { const ws = wordsOf(String(p.source ?? '').split(/[ ·,]/)[0]); return ws.length ? ws.filter((w) => text.includes(w)).length / ws.length : 0; };
  // 조작 하나의 효과: kind(update · create · delete · run), 바꾸는 속성(sets) · 값(value), 만드는 종류(makes), 쓰는 줄(keys: 키 · 값 줄의 키, rows: 그 밖의 줄 id), 근거(basis)
  // row: 줄에 묶이지 않은 입력 칸이 이름으로 가리킨 줄(있으면)
  const bindEffect = (a, types, row = null) => {
    const own = ownOf(a.path);
    const s0 = segs(a.path);
    const last = s0.at(-1);
    const endsRow = param(last);
    const name = a.name ?? '';
    const text = wordsOf(`${a.operation ?? ''} ${a.path}`);
    const why = own.keys.length ? [`원본 ${own.keys.join(' · ')}`] : [];
    const out = (fx) => ({ ...fx, basis: why.join(' · ') });
    // 새로 만들기: 변수 없는 경로에 POST 하고, 그 경로가 원본 목록이거나 그 목록의 부모 · 아래 동작인 것. 만드는 종류는 그 원본의 줄 종류
    if (a.method === 'POST' && !s0.some(param) && own.tier >= 0 && own.tier <= 1) {
      const t = rowTypeOf(own.keys, text);
      if (t && !kvType(t)) { why.push(`새 ${S.OT[t].label}`); return out({ kind: 'create', makes: t }); }
      return out({ kind: 'run' });
    }
    const t = types.length === 1 ? types[0] : null;
    if (!t) return out({ kind: 'run' });
    // 그 원본이 만드는 그 종류의 줄(그 종류 전부가 아닐 때만): 설정처럼 여러 원본이 한 종류를 만들 때 이 조작이 쓰는 줄
    const made = c.objects.filter((o) => o.type === t && own.keys.some((k) => (makersOf.get(o.id) ?? []).includes(k)));
    const pool = made.length && made.length < base.ids[t].size ? made : null;
    // 줄 자체를 다루는 쓰기인가: 경로가 그 원본의 줄 경로(0 · 1 단계)
    const onRow = endsRow && own.tier >= 0 && own.tier <= 1;
    if (kvType(t)) {
      // 키 · 값 줄: 경로가 키를 정하면 그 줄, 이름이 가리킨 줄, 경로 변수로 줄을 고르는 쓰기는 이 원본의 줄 전부
      const keyed = !endsRow ? c.objects.filter((o) => o.type === t && o.props.key === last) : [];
      const hit = keyed.length ? keyed : row ? [row] : (pool ?? made).filter((o) => named(name, o.title));
      const fx = { kind: 'update', sets: ['value'] };
      if (hit.length) { fx.keys = hit.map((o) => o.props.key); fx.by = keyed.length ? 'key' : 'name'; why.push(`${keyed.length ? '경로의 키' : '요소 이름'}가 맞는 줄 ${hit.length}`); }
      else if (onRow && pool) { fx.keys = pool.map((o) => o.props.key); fx.by = 'pool'; why.push(`이 원본의 줄 ${pool.length}`); }
      else return out({ kind: 'run' });
      if (a.method === 'DELETE') fx.value = '';
      return out(fx);
    }
    if (pool && pool.length <= 500) why.push(`이 원본의 줄 ${pool.length}`);
    // 쓰는 줄: 종류에 키 속성이 있으면 키(설치가 바뀌어도 같은 줄을 가리킨다), 없으면 id
    const keyed2 = S.OT[t]?.props.some((p) => p.key === 'key');
    const rowsFx = pool && pool.length <= 500 ? (keyed2 ? { keys: pool.map((o) => String(o.props.key)) } : { rows: pool.map((o) => o.id) }) : {};
    const cands = writable(t, own.keys.length ? own.keys : Object.keys(propsBy));
    // 요소 이름이 선택지 이름이면 그 값으로(「회수」 → 상태 회수), 예/아니요 속성 이름이 들면 그 속성(「비활성화」 → 활성 끄기), 속성 이름이면 그 속성
    const byOption = cands.filter((p) => p.type === 'enum').flatMap((p) => Object.entries(p.options ?? {}).filter(([, l]) => flat(l) === flat(name)).map(([v]) => [p, v]));
    if (byOption.length === 1) {
      why.push(`요소 이름 = 「${byOption[0][0].label}」 선택지 「${byOption[0][0].options[byOption[0][1]]}」`);
      return out({ kind: 'update', sets: [byOption[0][0].key], value: byOption[0][1], ...rowsFx });
    }
    const byName = cands.filter((p) => fits(p, a.input) && (named(name, p.label) || (p.type === 'bool' && flat(p.label).length >= 2 && flat(name).includes(flat(p.label)))));
    if (byName.length === 1) {
      const p = byName[0];
      why.push(`요소 이름 = 속성 「${p.label}」`);
      // 지우기 단추가 예/아니요 속성을 말하면(「비활성화」) 줄을 지우지 않고 그 속성을 끈다
      return out({ kind: 'update', sets: [p.key], ...(p.type === 'bool' && a.method === 'DELETE' ? { value: false } : {}), ...rowsFx });
    }
    // 줄 경로의 지우기는 그 줄을 지운다(그 원본의 줄일 때만. 사용자 역할 해제처럼 줄 아래 연결을 지우는 경로는 아니다)
    if (a.method === 'DELETE' && onRow) return out({ kind: 'delete', ...rowsFx });
    if (a.input !== 'none' && a.method !== 'DELETE') {
      // 입력 칸(스위치 · 선택 · 글)인데 이름으로 못 정하면 속성 출처(테이블)가 경로와 가장 많이 겹치는 속성 하나
      const scored = cands.filter((p) => fits(p, a.input)).map((p) => [p, overlap(p, text)]).filter(([, v]) => v >= 0.5).sort((x, y) => y[1] - x[1]);
      if (scored.length && (scored.length === 1 || scored[0][1] > scored[1][1])) { why.push(`속성 출처 ${scored[0][0].source}`); return out({ kind: 'update', sets: [scored[0][0].key], ...rowsFx }); }
    }
    return out({ kind: 'run' });
  };
  // 여러 화면이 같이 쓰는 쓰기 API(설정 저장처럼 경로 변수로 대상을 고르는 것): 각 화면의 단추는 그 화면이 다루는 몇 줄만 바꾼다.
  // 어느 줄인지 계약이 말하지 않으므로, 그 종류의 대표 화면에서만 줄 조작으로 묶고 다른 화면에서는 화면 조작으로 둔다
  const norm = (p) => `${p}`.replace(/\$?\{[^}]*\}|:\w+/g, '{}').replace(/\/+$/, '');
  const sharedBy = new Map();
  // 조작을 뽑는 화면: 관리 탭 전부와, 데이터가 이어져 메뉴에 실린 사용자 화면(Agent 제작 > Agent 목록 등. 공유 · 앱 공개처럼 주인이 거기서 한다)
  const acting = screens.filter((x) => x.menu && (x.scope === 'admin' || byMenu.has(x.menu.join(' > '))));
  acting.forEach((x) => new Set(x.apis.filter((a) => a.method !== 'GET' && a.action !== 'read').map((a) => `${a.method} ${norm(a.path)}`)).forEach((k) => sharedBy.set(k, (sharedBy.get(k) ?? 0) + 1)));
  for (const sc of acting) {
    const m = byMenu.get(sc.menu.join(' > '));
    const seenKey = new Set((m.actions ?? []).map((a) => `${a.method} ${a.path}`));
    const labels = new Set((m.actions ?? []).map((a) => a.label));
    // 쓰기 메서드라도 계약이 읽기라고 적은 요소(미리보기 조회 등)는 조작이 아니다
    for (const a of sc.apis.filter((x) => x.method !== 'GET' && x.action !== 'read')) {
      const key = `${a.method} ${a.path}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      const hasParam = segs(a.path).some(param);
      let types = hasParam ? (m.types ?? []).filter((t) => makes(t).some((k) => kin(a.path, raw.urls[k]))) : [];
      // 경로 변수 앞까지가 어느 원본의 목록 경로 그대로(…/exceptions/{id} ↔ …/exceptions)이거나 그 목록의 부모(…/database-connection/{id} ↔ …/list)이면
      // 그 원본이 만드는 종류가 줄 종류다(같은 탭 옆 목록이나 뿌리 원본보다 먼저 본다). 그 종류가 이 화면 종류에 없어도 그 원본의 줄이다
      const own = hasParam ? ownOf(a.path) : { keys: [], tier: -1 };
      const rowType = own.tier >= 0 && own.tier <= 1 ? rowTypeOf(own.keys, wordsOf(`${a.operation ?? ''} ${a.path}`)) : null;
      const listed = rowType ? [rowType] : [];
      if (listed.length === 1) types = listed;
      // 줄 조작의 대상: 그 단추가 놓인 보기(또는 그 보기를 여는 요소의 보기)에서 우리가 읽은 목록 GET 가운데 조작 경로와 가장 가까운 목록의 줄이다.
      // 가깝다: 목록 경로가 조작 경로의 앞부분 그대로(…/sandboxes → …/sandboxes/pods/{pod}) 인 것 중 가장 긴 것, 없으면 앞부분이 가장 많이 같은 것(경로 변수는 같은 마디로 보지 않는다).
      // 같은 탭의 옆 목록(보관본 · 서버) 단추가 다른 종류의 줄에 붙지 않게. 대상이 없으면 그 화면의 화면 조작으로 남는다. 보기를 모르는 옛 화면 목록은 그대로
      if (listed.length === 1) {
        // 목록 경로로 정한 줄 종류는 그대로 둔다
      } else if (types.length && a.views?.length) {
        const read = sc.apis.filter((x) => x.method === 'GET' && (x.views ?? []).some((v) => a.views.includes(v)) && Object.values(raw.urls).some((u) => hit(x.path, u)));
        const same = (p, q) => { const x = segs(p), y = segs(q); let n = 0; while (n < Math.min(x.length, y.length) && x[n] === y[n] && !param(x[n])) n++; return n; };
        const under = read.filter((g) => same(g.path, a.path) === segs(g.path).length);
        const pool = under.length ? under : read;
        const best = Math.max(0, ...pool.map((g) => same(g.path, a.path)));
        const near = pool.filter((g) => same(g.path, a.path) === best);
        const madeBy = (g) => types.filter((t) => makes(t).some((k) => hit(g.path, raw.urls[k]))).join(',');
        // 앞부분 그대로인 목록이 없고, 가장 가까운 목록이 여럿인데 서로 다른 종류를 보이면 어느 줄인지 정할 수 없다(화면 조작으로)
        types = !under.length && new Set(near.map(madeBy)).size > 1 ? [] : types.filter((t) => makes(t).some((k) => near.some((g) => hit(g.path, raw.urls[k]))));
      } else if (types.length && (sharedBy.get(`${a.method} ${norm(a.path)}`) ?? 0) > 1) {
        // 보기를 모르는 화면: 여러 화면이 같이 쓰는 API 는 그 화면의 대표 종류에만 줄 조작으로
        types = types.filter((t) => (m.primary ?? []).includes(t));
      }
      // 뿌리 원본(에이전트 목록처럼 여러 종류를 함께 생기게 하는 원본) 때문에 여러 종류에 걸리면: 종류의 API 이름이 조작 이름 · 경로에 든 종류로 좁히고,
      // 없으면 그 경로의 원본이 가장 많이 만드는 종류 하나
      if (types.length > 1) {
        const text = `${a.operation ?? ''} ${a.path}`.toLowerCase();
        const named = types.filter((t) => { const api = String(S.OT[t]?.apiName ?? '').toLowerCase(); return api.length >= 3 && text.includes(api); });
        if (named.length) types = named;
        else {
          const srcs = Object.keys(raw.urls).filter((k) => kin(a.path, raw.urls[k]));
          const score = (t) => Math.max(0, ...srcs.map((k) => lost[k]?.[t] ?? 0));
          types = [types.reduce((x, y) => (score(y) > score(x) ? y : x))];
        }
      }
      let label = tidyLabel(a) || String(a.operation || key);
      if (labels.has(label)) label = `${label} (${a.operation || a.method})`;
      labels.add(label);
      const input = INPUT[a.role] ?? 'none';
      // 줄에 묶이지 않은 입력 칸(스위치 · 선택 · 글)이 키 · 값 줄 하나를 이름으로 가리키면 그 줄의 조작이다(「도구 권한 판정」 스위치 → 그 설정)
      let hint = null;
      if (!types.length && (input !== 'none' || a.method === 'PUT')) {
        // 이름이 맞고, 그 줄의 키 낱말 절반 이상이 경로에 든 줄(「도구 권한 판정」 → TOOL_PERMISSION · …/tool-permission/settings)
        const pw = new Set(wordsOf(a.path));
        const keyIn = (o) => { const kw = wordsOf(String(o.props.key).replace(/_/g, ' ')); return kw.length > 0 && kw.filter((w) => pw.has(w)).length * 2 >= kw.length; };
        const byName = input !== 'none' ? c.objects.filter((o) => kvType(o.type) && named(a.name ?? '', o.title) && keyIn(o)) : [];
        const keyed = c.objects.filter((o) => kvType(o.type) && o.props.key === segs(a.path).at(-1));
        const one = keyed.length === 1 ? keyed : byName.length === 1 ? byName : [];
        if (one.length) { types = [one[0].type]; hint = keyed.length === 1 ? null : one[0]; }
      }
      let fx = bindEffect({ ...a, input }, types, hint);
      // 여러 화면이 같이 쓰는 쓰기 API 를 그 종류의 줄 전부에 거는 것은 그 종류의 대표 화면만 한다(다른 화면은 이름 · 키가 맞는 줄만, 없으면 화면 조작)
      if (types.length === 1 && fx.by !== 'name' && fx.by !== 'key' && (sharedBy.get(`${a.method} ${norm(a.path)}`) ?? 0) > 1 && !(m.primary ?? []).includes(types[0])) {
        types = [];
        fx = { kind: fx.kind === 'create' ? fx.kind : 'run', ...(fx.makes ? { makes: fx.makes } : {}), basis: fx.basis };
      }
      const effect = Object.fromEntries(Object.entries(fx).filter(([, v]) => v !== undefined && v !== ''));
      (m.actions ??= []).push({ id: `ca:${sc.id}:${key}`, label, method: a.method, path: a.path, input, risky: a.method === 'DELETE', types, ...(a.operation ? { opWords: [...new Set(wordsOf(a.operation))] } : {}), ...(a.name ? { name: a.name } : {}), ...effect });
      nActions++;
    }
  }
  // 원본마다 그 원본을 읽는 관리 화면: 그 원본이 만드는 종류를 보이는 화면, 그중 원본을 적게 읽는(좁은) 화면
  Object.keys(feeds).forEach((k) => {
    const home = sourceHome.get(k);
    const best = menus.filter((m) => (m.sources ?? []).includes(k)).sort((a, b) => Number((b.types ?? []).includes(home)) - Number((a.types ?? []).includes(home)) || a.sources.length - b.sources.length || a.order - b.order)[0];
    if (best) sourceMenu.set(k, best.menu);
  });
  // 제품 관리 탭은 운영 인텔리전스가 읽는 항목 · 조작이 없어도 싣는다(왼쪽 탭이 제품 사이드바와 같게). 그런 화면은 「읽는 항목 · 조작 없음」 으로 보인다
  const out = menus.filter((m) => m.types?.length || m.actions?.length || m.tab).sort((a, b) => a.order - b.order).map(({ sources, apis, order, screens: _s, ids: _i, tab: _t, ...m }) => ({ ...m, types: m.types ?? [] }));
  const acts = out.flatMap((m) => m.actions ?? []);
  const nKind = (k) => acts.filter((a) => a.kind === k).length;
  console.log(`관리 화면 ${out.length}(제품 화면 계약 ${screens.length}) · 원본 키 ${Object.keys(feeds).length} · 화면 있는 종류 ${out.reduce((a, m) => a + (m.primary?.length ?? 0), 0)}/${Object.keys(base.all).length} · 조작 ${nActions}(줄 ${acts.filter((a) => a.types.length).length}) · 그래프를 바꾸는 조작 ${acts.length - nKind('run')}(값 ${nKind('update')} · 새로 ${nKind('create')} · 지우기 ${nKind('delete')})`);
  return out;
}
// 미연결: 이번 판에 읽지 못한 원본 · 일부러 읽지 않은 원본과, 그래서 판정하지 못한 규칙
// 일부만 읽은 원본(수집기가 남긴 읽은 수 · 전체 수)과 그 이름: 그 원본이 만드는 종류, 그 원본을 읽는 관리 화면(화면 계약)
const partial = Object.entries(raw.partial ?? {}).map(([k, v]) => {
  const type = partialOf.madeBy.get(k)?.find((t) => S.OT[t]) ?? sourceHome.get(k);
  const name = sourceMenu.get(k);
  return { source: k, ...(type ? { type } : {}), ...(name ? { name } : {}), kept: v.kept, total: v.total ?? null };
});
// 읽지 못해 앞 판 값을 이어 쓴 원본(그 값을 읽은 시각): 실패로 남기되 판에서는 빠지지 않는다
const carried = Object.fromEntries(Object.entries(raw.carried ?? {}).filter(([k]) => bad.some(([b]) => b === k)));
const unread = { failed: Object.fromEntries(bad), ...(Object.keys(carried).length ? { carried } : {}), quiet, ...(absent.length ? { absent } : {}), ...(partial.length ? { partial } : {}), rules: judged.unjudged.map((u) => ({ rule: u.rule, title: u.title, objects: u.unread, ...(u.missing?.length ? { missing: u.missing } : {}) })) };
// 설치 구조: 이 판이 읽은 프론트 판(가지 · 커밋, 어디서 정했는지)과 설치의 권한 자원 수, 이 설치에 없어 뺀 화면
const structure = { front: screensDoc?.label ?? screensDoc?.ref ?? null, head: screensDoc?.head ?? null, frontFrom: screensDoc?.refFrom ?? null, screens: screensDoc?.source ?? null, rights: envRes.size, notHere: notHere.map((x) => x.title),
  kinds: raw.kinds ? { ref: raw.kinds.ref, head: raw.kinds.head, from: raw.kinds.refFrom ?? null, count: raw.kinds.kinds.length } : null };
const snap = { readAt: raw.readAt, source: c.source, basis: c.basis, desc: c.desc, objects: c.objects, links: c.links, menus, structure, types: c.types ?? [], unread, ...(policy ? { policy } : {}), ...(consoleConf ? { console: consoleConf } : {}), changes };
// 판이 같으면(통제 · 활동 기록 · 관리 화면 · 설치 구조 · 미연결 · 운영 정책이 모두 같으면) 공개 파일은 앞 판 그대로 둔다: 글자 하나 바뀌지 않아
// 사이트에 다시 올릴 것도, 화면이 다시 받을 것도 없다. 확인한 시각은 판 정보(live-meta.json)에만 쓴다.
// 관측 값(네트워크 누계 같은)과 동기화 시각 글귀만 바뀐 것은 다음 판에 같이 실린다
const restOf = (s) => JSON.stringify([s.source, s.desc, s.menus, s.structure, s.types, s.unread, s.policy ?? null, s.console ?? null]);
const restSame = same && restOf(prev) === restOf(snap);
// 관측값만 바뀐 판은 올리기 주기(설치 파일 publish.every, 기본 1800초)마다 한 번 새 판으로 싣는다(그 사이에는 앞 판 그대로)
const obsDue = obsChanged && Date.parse(raw.readAt) - Date.parse(prev?.readAt ?? '') >= Number(installDoc.publish?.every ?? 1800) * 1000;
const unchanged = restSame && !obsDue;
const out = unchanged ? (({ checkedAt: _old, ...p }) => p)(prev) : snap;
// 정합성 검사: 오류가 있으면 올리지 않는다
const checked = C.runChecks(new W.World(c.objects, c.links));
checked.filter((r) => r.level === 'warn' && r.id === 'enum' && r.violations.length).forEach((r) => console.log(`[warn] ${r.label}: ${r.violations.slice(0, 5).map((v) => `${v.obj} ${v.msg}`).join(' | ')}`));
const errs = checked.filter((r) => r.level === 'error' && r.violations.length);
if (errs.length) {
  errs.forEach((r) => console.log(`[error] ${r.label}: ${r.violations.slice(0, 5).map((v) => (v.obj ?? `${v.link.type}:${v.link.from}->${v.link.to}`) + ' ' + v.msg).join(' | ')}`));
  await server.close();
  process.exit(2);
}
// 통제 공백마다 그 공백을 닫는 콘솔 조작 차례(src/model/fixPlan.ts): 판이 바뀌었거나 앞 판에 계획이 없을 때만 찾는다. 한 판에 쓰는 시간에 상한(OPS_INTEL_PLAN_SECONDS, 기본 90초)
if (!unchanged || !out.plans) {
  const L = await server.ssrLoadModule('/src/cases/live.ts');
  const U = await server.ssrLoadModule('/src/useOntology.ts');
  const P = await server.ssrLoadModule('/src/model/fixPlan.ts');
  L.putLive(out);
  const o = U.buildOntology(L.LIVE.data, null);
  const until = Date.now() + Number(process.env.OPS_INTEL_PLAN_SECONDS ?? 90) * 1000;
  const plans = {};
  let seen = 0;
  for (const f of o.findings) {
    if (Date.now() > until) break;
    seen++;
    const p = P.planFor(o.world, f, 400);
    if (p) plans[f.id] = P.shipPlan(p);
  }
  out.plans = plans;
  console.log(`조치 계획 ${Object.keys(plans).length}/${o.findings.length}${seen < o.findings.length ? ` · 시간 상한으로 ${o.findings.length - seen}개는 찾지 않음` : ''}`);
}
// 공개 파일에 사람 이름 · 메일과 바꾸기로 한 말이 남지 않았는지: 하나라도 있으면 멈춘다(에이전트 이름은 일부러 보인다)
const pub = JSON.stringify(out);
// 계정 표시 이름 · 아이디가 값 전체로 남았는지도 본다. 에이전트 이름과 글자가 같은 것(test 같은 흔한 이름)은 에이전트 이름으로 보인 것이라 뺀다
const agentNames = new Set((raw.data.agents?.workflows ?? []).map((a) => agentName(String(a.workflow_name ?? ''))));
const leaks = [
  ...users.flatMap((u) => [u.full_name, u.username, u.email]),
].filter((x) => typeof x === 'string' && x.length >= 3 && !agentNames.has(x) && !NOT_A_NAME.has(x.trim().toLowerCase()) && !roleNames.has(x.trim().toLowerCase()) && pub.includes(`"${x}"`))
  .concat(users.map((u) => u.email).filter((x) => typeof x === 'string' && x.includes('@') && pub.includes(x)))
  // 사람 이름: 전체 이름(글자 종류 상관없이)과 로마자 이름 낱말이 공개 파일 어디에든 낱말로 남으면 멈춘다.
  // 한글 이름 부분(성 뺀 두 글자)은 흔한 낱말과 겹쳐(「지원」 등) 에이전트 이름에서 바꾸기만 하고 여기서는 보지 않는다
  .concat(people.filter((x) => (/^[A-Za-z0-9]/.test(x) || realNames.includes(x)) && wordRe(x).test(pub)))
  .concat(words.map(([from]) => from).filter((x) => pub.toLowerCase().includes(x.toLowerCase())));
// 인프라 원본의 서버 주소 · 호스트 이름 · 도메인 · 파드 이름이 공개 파일에 남지 않았는지.
// 호스트 이름은 끝 마디 목록(com · net …)으로 고르지 않고 놓인 자리로 찾는다: URL 의 호스트, 호스트:포트 모양, 호스트 · 주소 · 도메인 · 엔드포인트 칸(환경 값은 그 이름)의 값.
// 끝 마디가 무엇이든(.org · .co.jp · .de) 잡힌다. 공개 레지스트리 · 클러스터 안 서비스 이름 · 공개 API 호스트는 뺀다
const HOSTISH = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i;
const HOSTKEY = /host|addr|domain|endpoint|url|uri\b|server|tls/i;
const hostsOf = (node, key = '', out = new Set()) => {
  if (Array.isArray(node)) node.forEach((x) => hostsOf(x, key, out));
  else if (node && typeof node === 'object') Object.entries(node).forEach(([k, v]) => hostsOf(v, k === 'value' && typeof node.name === 'string' ? node.name : k, out));
  else if (typeof node === 'string') {
    for (const m of node.matchAll(/[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([^/:\s?#'"]+)/gi)) out.add(m[1]);
    for (const m of node.matchAll(/(?<![A-Za-z0-9_./\-])((?:[a-z0-9-]+\.)+[a-z]{2,63}):\d{2,5}\b/gi)) out.add(m[1]);
    if (HOSTKEY.test(key)) node.split(/[,\s]+/).forEach((v) => out.add(v.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\*\./, '').split(/[/:?#]/)[0]));
  }
  return out;
};
const infraNames = !raw.infra ? [] : [...new Set([
  ...(infraText.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? []),
  ...[...hostsOf(raw.infra)].map((x) => x.toLowerCase()).filter((x) => HOSTISH.test(x) && !/^(docker|nvcr|registry|ghcr|quay|gcr)\b|\.svc(\.cluster\.local)?$|^api\.|\.k8s\.io$/.test(x)),
  ...(raw.infra.cluster?.nodes ?? []).map((n) => n.name),
  ...(raw.infra.workloads ?? []).flatMap((w) => (w.pods ?? []).map((p) => p.name)),
  ...((raw.infra.sandbox?.workers?.pods ?? []).map((p) => p.pod)),
])].filter((x) => typeof x === 'string' && x.length >= 6);
const pubLower = pub.toLowerCase();
leaks.push(...infraNames.filter((x) => pubLower.includes(x.toLowerCase())));
if (leaks.length) { console.log('[error] 공개 파일에 원본 이름이 남음', leaks.length, '건', process.env.LEAK_DEBUG ? leaks.map((x) => [x.length, snap.objects.filter((o) => JSON.stringify(o).includes(`"${x}"`)).map((o) => o.type + '.' + Object.entries({ title: o.title, ...o.props }).find(([, v]) => JSON.stringify(v).includes(x))?.[0])]) : ''); await server.close(); process.exit(2); }

mkdirSync(dirname(PUB), { recursive: true });
// 같은 글이면 쓰지 않는다(판이 같을 때 파일이 그대로 남는다)
if (!existsSync(PUB) || readFileSync(PUB, 'utf8') !== pub) writeFileSync(PUB, pub, 'utf8');
// 판 정보: 화면은 이 작은 파일만 1분마다 보고 판이 바뀌었을 때만 live.json 을 받는다(live.json 을 쓴 뒤에 쓴다)
writeFileSync(PUB.replace(/\.json$/, '-meta.json'), JSON.stringify({ readAt: out.readAt, checkedAt: raw.readAt }), 'utf8');
const k = { setting: 0, product: 0, ops: 0 };
judged.findings.forEach((f) => { k[f.kind] += 1; });
console.log(`live 오브젝트 ${c.objects.length} 링크 ${c.links.length} | 공백 설정 ${k.setting} · 보강 ${k.product} · 운영 ${k.ops} | 판정 못 한 규칙 ${unjudged.size} | 원본 실패 ${bad.map(([n, s]) => `${n}:${s}`).join(',') || '없음'} | 읽지 않음 ${quiet.length}`);
console.log(unchanged ? 'SAME' : restSame ? 'CHANGED 관측값만' : same ? 'CHANGED 관리 화면 · 구조만' : govSame ? `CHANGED 활동 기록만 ${histNext.size}` : `CHANGED +${change.added.length} -${change.removed.length} ~${change.changed.length} 링크 +${change.links.added} -${change.links.removed} 공백 열림 ${change.opened.length} 닫힘 ${change.closed.length}`);
await server.close();
process.exit(unchanged ? 3 : 0);
