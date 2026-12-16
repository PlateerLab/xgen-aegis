import { useEffect, useMemo, useRef, useState } from 'react';
import type { Category } from './model/rules';
import { staleOf } from './model/manage';
import { DataPage } from './pages/DataPage';
import { Dashboard } from './pages/Dashboard';
import { roleLayer } from './model/roleLayer';
import { VIEWPOINTS } from './model/viewpoint';
import { DeskPage } from './pages/DeskPage';
import { GenyFlowPage } from './pages/GenyFlowPage';
import { InfraPage } from './pages/InfraPage';
import { MapPage } from './pages/MapPage';
import { MatrixPage } from './pages/MatrixPage';
import { Overview } from './pages/Overview';
import { ResourcePage } from './pages/ResourcePage';
import { SchemaPage } from './pages/SchemaPage';
import { SetupPage } from './pages/SetupPage';
import { TasksPage } from './pages/TasksPage';
import { MODEL, buildOntology, levelName, scopeOntology, useOntology, type Applied } from './useOntology';
import type { LiveSnapshot } from './adapters/xgenAdmin';
import { LIVE, putLive } from './cases/live';
import { fetchLive, fetchLiveMeta } from './site/data';
import { LivePanel } from './ui/LivePanel';
import { HelpButton } from './ui/Help';
import type { ChatCommand } from './ui/ChatPanel';
import { ChangeChip, ChangesPanel } from './ui/ManageKit';
import { ManageProvider, useManage } from './custom';
import { agentsFor } from './model/lineage';
import type { MapView } from './pages/MapPage';

type Page = 'dashboard' | 'overview' | 'desk' | 'resources' | 'infra' | 'map' | 'flow' | 'matrix' | 'setup' | 'tasks' | 'schema' | 'data';
const PAGES: [Page, string][] = [
  ['map', '관제'],
  ['dashboard', '대시보드'],
  ['overview', '개요'],
  ['desk', '사용자별 관리'],
  ['resources', '자원'],
  ['infra', '인프라'],
  ['matrix', '통제 매트릭스'],
  ['setup', '체계 수립'],
  ['flow', 'Agent 동작'],
  ['tasks', '제품 과제'],
  ['schema', '스키마'],
  ['data', '데이터'],
];
// 관제(그래프 + 대화)가 첫 화면이고, 나머지는 머리 줄의 「요소」 메뉴에서 연다(왼쪽 관리 탭의 「화면」 과 헷갈리지 않게). 앞쪽은 관리 작업, 뒤쪽은 참고
const MANAGE: Page[] = ['overview', 'desk', 'resources', 'infra', 'matrix', 'setup'];
const REFER: Page[] = ['flow', 'tasks', 'schema', 'data'];
const NAV_KEY = 'ops-intel-nav-open';
// 설치의 첫 화면(설치 파일 console.home: 「dashboard」 면 대시보드, 아니면 관제 그래프). 주소에 화면이 있으면 그 화면
// 대시보드는 그것을 첫 화면으로 고른 설치에만, 보는 역할(담당자로 보기 · 제품 역할별 층)은 설치 파일이 console.roleLayers 로 켠 설치에만 둔다
// 데이터를 받은 뒤(main.tsx 가 판을 끼운 뒤) 정해지므로 쓸 때마다 읽는다
const hasDashboard = () => LIVE.snap?.console?.home === 'dashboard';
const hasRoleView = () => LIVE.snap?.console?.roleLayers === true;
const homePage = (): Page => (hasDashboard() ? 'dashboard' : 'map');

// 왼쪽 메뉴는 데이터의 관리 화면(실데이터는 제품 화면 계약에서 찾은 것)으로 만든다.
// 이 관제는 제품 관리 화면 전체를 한데 묶어 보고 고치는 자리라 제품 메뉴들 위의 큰 탭으로 둔다. 탭 이름은 설치 파일의 console.title, 없으면 제품 메뉴 이름
const selfTitle = () => LIVE.snap?.console?.title || '운영 인텔리전스';
const splitMenu = (menu: string): [string, string] => { const i = menu.indexOf(' > '); return i < 0 ? ['그 밖의 화면', menu] : [menu.slice(0, i), menu.slice(i + 3)]; };

// 주소: #/화면[/고른 점[/가운데 Geny]] (사람별 탐색과 사용자별 관리만 뒤 두 칸을 쓴다. 공유 링크 · 뒤로 가기).
// 사용자별 관리는 #/desk/<사용자 또는 inbox>[/<고른 항목>]
// 예전 주소(#/live/map/...)는 앞의 사례 칸을 건너뛰고 읽는다
function readHash(): { p: Page; r: string | null; f: string | null } {
  const seg = window.location.hash.replace(/^#\/?/, '').split('/');
  if (['live', 'geny', 'bank'].includes(seg[0])) seg.shift();
  const [p, r, f] = seg;
  const dec = (x?: string) => { try { return x ? decodeURIComponent(x) : null; } catch { return null; } };
  return { p: (PAGES.some(([k]) => k === p) && (p !== 'dashboard' || hasDashboard()) ? p : homePage()) as Page, r: dec(r), f: dec(f) };
}
const has = (id: string | null) => !!id && MODEL.data.objects.some((o) => o.id === id);
// 상세 서랍이 있는 화면: 변경 목록에서 대상을 누르면 그 화면에서 상세를 연다
const DRAWER_PAGES: Page[] = ['map', 'resources', 'infra', 'data', 'desk'];

interface Desk { view: 'users' | 'inbox'; user: string | null }

const fmtTime = (iso: string) => (iso ? iso.slice(5, 16).replace('T', ' ') : '');

export default function App() {
  return <ManageProvider><AppInner /></ManageProvider>;
}

function AppInner() {
  const mg = useManage();
  const init = readHash();
  const initMap = init.p === 'map';
  const [page, setPage] = useState<Page>(init.p);
  const HOME = homePage();
  // 보는 역할: 머리 줄 · 대시보드에서 고른 담당자(model/viewpoint.ts). 고르면 메뉴 · 관제 그래프 · 요소 · 대화가 그 담당자가 맡는 범위로 바뀐다
  const [roleLens, setRoleLens] = useState<string | null>(null);
  const [lensReq, setLensReq] = useState<{ id: number; label: string; ids: string[]; text: string } | null>(null);
  // 대시보드 대화가 넘긴 보기 말(관제로 오며 한 번 따른다)
  const [mapCmd, setMapCmd] = useState<{ id: number; c: ChatCommand } | null>(null);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [live, setLive] = useState<LiveSnapshot>(LIVE.snap);
  const [liveVersion, setLiveVersion] = useState(0);
  const [liveNote, setLiveNote] = useState<string | null>(null);
  // 방금 동기화로 추가 · 변경된 항목(관제 그래프에서 잠시 빛나게)
  const [flash, setFlash] = useState<{ ids: Set<string>; at: number } | null>(null);
  const [liveOpen, setLiveOpen] = useState(false);
  // 사용자별 관리 주소로 들어오면 고른 항목을 주소에서 되살린다(로컬에서 만든 Object 일 수 있어, 있는지는 그래프가 만들어진 뒤에 본다)
  const [selected, setSelected] = useState<string | null>(init.p === 'desk' ? init.f : null);
  const [desk, setDesk] = useState<Desk>(init.p === 'desk' ? { view: init.r === 'inbox' ? 'inbox' : 'users', user: init.r === 'inbox' ? null : init.r } : { view: 'users', user: null });
  const [changesOpen, setChangesOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [question, setQuestion] = useState<Category | 'all' | null>(null);
  const [mapView, setMapView] = useState<MapView>(initMap && init.r ? 'explore' : 'universe');
  const defaultRoot = () => {
    const w = buildOntology(MODEL.data, null).world;
    // 점수는 사용자마다 한 번만 계산한다(비교 함수 안에서 계산하면 첫 화면이 몇 초 멈춘다)
    const score = (p: string) => agentsFor(w, p).length * 10 + w.out(p, 'owns').filter((x) => x.type === 'Agent').length;
    return w.ofType('Person').map((x) => [x.id, score(x.id)] as const).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  };
  const [root, setRoot] = useState<string>(() => (initMap && has(init.r) ? init.r! : defaultRoot()));
  // 사람별 탐색에서 가운데에 둔 Geny(없으면 둘레 보기). 고른 점을 바꾸면 비운다
  const [hubFocus, setHubFocus] = useState<string | null>(() => (initMap && has(init.f) ? init.f : null));
  const chooseRoot = (id: string) => { setRoot(id); setHubFocus(null); };
  const [focusType, setFocusType] = useState<string | undefined>(undefined);
  const [menuFocus, setMenuFocus] = useState<{ label: string; types: string[]; menu?: string; id?: number } | null>(null);
  const [openCats, setOpenCats] = useState<Set<string>>(() => new Set());
  // 왼쪽 XGEN 메뉴: 기본은 접어 그래프에 자리를 주고, 펼치거나 접은 것은 기억한다
  const [navOpen, setNavOpenRaw] = useState(() => { try { return localStorage.getItem(NAV_KEY) === '1'; } catch { return false; } });
  const setNavOpen = (on: boolean) => { setNavOpenRaw(on); try { localStorage.setItem(NAV_KEY, on ? '1' : '0'); } catch { /* 이번 화면에서만 */ } };
  // 전체 화면: 온톨로지 맵만 화면 전체로 쓰고, 검색 · 상세 · 관리 조작 · 결재는 그 안에서 한다
  const [full, setFull] = useState(false);
  const [navMenu, setNavMenu] = useState(false);
  const setFullScreen = (on: boolean) => {
    setFull(on);
    try {
      if (on && !document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => undefined);
      if (!on && document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    } catch { /* 브라우저 전체 화면을 못 쓰는 경우에도 화면 배치는 전체 화면으로 둔다 */ }
  };
  useEffect(() => {
    // 브라우저 전체 화면을 Esc 로 끝낸 경우 화면 배치도 되돌린다
    const onFs = () => { if (!document.fullscreenElement) setFull(false); };
    // 입력 창 · 조작 창이 열려 있지 않은 경우 Esc 로 전체 화면을 닫는다
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.mg-overlay') && !(e.target instanceof HTMLInputElement)) setFull(false); };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('fullscreenchange', onFs); document.removeEventListener('keydown', onKey); };
  }, []);
  const menusOf = (label: string) => data.menus.filter((m) => splitMenu(m.menu).includes(label));
  const typesFor = (label: string) => [...new Set(menusOf(label).flatMap((m) => m.types))];
  // 메뉴 화면을 누르면 관제에서 그 화면의 항목을 강조하고, 그래프 위에 그 관리 화면을 띄운다
  // 메뉴 항목은 자기 「분류 > 화면」 전체로 연다(같은 이름의 화면이 두 분류에 있을 수 있다). 데이터가 없는 화면도 조작을 쓸 수 있게 연다
  const openMenu = (label: string, menu?: string) => {
    const m = menu ? data.menus.find((x) => x.menu === menu) : undefined;
    const types = m ? m.types : typesFor(label);
    if (!m && !types.length) return;
    const ms = m ? [m] : menusOf(label);
    setMenuFocus({ label, types, menu: ms.length === 1 ? ms[0].menu : undefined, id: Date.now() });
    setQuestion(null);
    setSelected(null);
    setMapView('universe');
    setPage('map');
  };
  // 실시간 반영: 1분마다 작은 판 정보(data/live-meta.json)만 읽고, 판이 바뀌었으면 data/live.json 을 받아 그래프 · 규칙을 다시 돌린다(새로 고침 없이).
  // 판 정보가 없는 사이트면 전체를 받아 비교한다. 탭이 가려져 있는 동안은 읽지 않고, 다시 보이면 바로 한 번 읽는다
  useEffect(() => {
    let stop = false;
    const checked = (at?: string) => setLive((prev) => (prev.checkedAt === at ? prev : { ...prev, checkedAt: at }));
    const tick = async () => {
      if (document.hidden) return;
      const m = await fetchLiveMeta();
      if (stop) return;
      if (m && m.readAt === LIVE.snap.readAt) return checked(m.checkedAt);
      const s = await fetchLive();
      if (stop || !s) return;
      if (s.readAt === LIVE.snap.readAt) return checked(s.checkedAt);
      putLive(s);
      setLiveVersion((v) => v + 1);
      setLive(s);
      const c = s.changes[0];
      if (c) { const parts = ([['추가', c.added.length], ['삭제', c.removed.length], ['변경', c.changed.length], ['보완 항목 추가', c.opened.length], [c.opened.length ? '해소' : '보완 항목 해소', c.closed.length]] as const).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`); if (parts.length) setLiveNote(`새 데이터 · ${parts.join(' · ')}`); const ids = new Set([...c.added.map((x) => x.id), ...c.changed.map((x) => x.id)]); if (ids.size) setFlash({ ids, at: performance.now() }); }
    };
    const t = window.setInterval(tick, 60000);
    const onShow = () => { if (!document.hidden) void tick(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { stop = true; window.clearInterval(t); document.removeEventListener('visibilitychange', onShow); };
  }, []);
  useEffect(() => { if (!liveNote) return; const t = window.setTimeout(() => setLiveNote(null), 8000); return () => window.clearTimeout(t); }, [liveNote]);

  const ont = useOntology(applied, liveVersion, mg.changes);
  const view = useMemo(() => scopeOntology(ont, roleLens), [ont, roleLens]);
  const data = view.data;
  // 분류 › 화면 메뉴 트리(제품 메뉴 순서 그대로)와 이 도구 자리
  // 왼쪽 탭은 제품 관리설정(관리자 사이드바)의 화면만. 사용자 화면(scope main)은 탭에 두지 않고 대화 · 항목에서 열 때만 쓴다
  const sidebar = useMemo(() => {
    const cats = new Map<string, string[]>();
    data.menus.filter((m) => m.scope !== 'main').forEach((m) => {
      const [cat, pg] = splitMenu(m.menu);
      const items = cats.get(cat) ?? [];
      if (!items.includes(pg)) items.push(pg);
      cats.set(cat, items);
    });
    return [...cats.entries()].map(([label, items]) => ({ label, items }));
  }, [data.menus]);
  // 로컬 변경 가운데 결재 대기 중인 것과, 대상 Object 가 사라졌거나 스키마에서 빠진 속성을 가리키는 것
  const pendingCount = mg.changes.filter((c) => c.state === 'pending').length;
  const staleCount = useMemo(() => staleOf(mg.changes, ont.world).length, [mg.changes, ont.world]);
  const world = useRef(ont.world);
  world.current = ont.world;

  // 방금 한 일 한 줄: 6초 동안 보이고, 통제 공백 수가 어떻게 바뀌었는지 붙인다(앞의 수는 직전 화면의 값)
  const gapCount = useRef(ont.findings.length);
  useEffect(() => {
    if (!mg.notice) { setToast(null); return; }
    const before = gapCount.current;
    const after = ont.findings.length;
    setToast(mg.notice.delta ? `${mg.notice.text} · 보완 항목 ${before}건${before === after ? ' 그대로' : ` → ${after}건`}` : mg.notice.text);
    const t = window.setTimeout(mg.clearNotice, 6000);
    return () => window.clearTimeout(t);
  }, [mg.notice]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { gapCount.current = ont.findings.length; });

  // 고른 항목이 그래프에서 사라지면(삭제 조작 · 되돌리기 · 다시 동기화 · 역할 범위 밖) 상세를 닫는다
  useEffect(() => { if (selected && !view.world.has(selected)) setSelected(null); }, [selected, view.world]);
  // 사람별 탐색의 가운데 사람이 역할 범위 밖이면 범위 안 사람으로 옮긴다
  useEffect(() => { if (root && !view.world.has(root)) chooseRoot(view.world.ofType('Person')[0]?.id ?? ''); }, [view.world]); // eslint-disable-line react-hooks/exhaustive-deps

  // 화면(탭)을 바꾸면 변경 이력 · 로컬 변경 서랍을 닫는다
  useEffect(() => { setLiveOpen(false); setChangesOpen(false); }, [page]);

  // 고른 점 · 가운데 Geny(사용자별 관리는 사용자 · 항목)가 바뀌면 새 기록(뒤로 가기로 돌아옴), 화면만 바뀌면 바꿔 쓰기
  const lastNav = useRef({ page: '', nav: '' });
  useEffect(() => {
    const enc = encodeURIComponent;
    const deskHead = desk.view === 'inbox' ? 'inbox' : desk.user;
    const nav = page === 'map' && mapView === 'explore' ? `/${enc(root)}${hubFocus ? `/${enc(hubFocus)}` : ''}`
      : page === 'desk' && deskHead ? `/${enc(deskHead)}${selected ? `/${enc(selected)}` : ''}`
        : '';
    const h = `#/${page}${nav}`;
    const last = lastNav.current;
    lastNav.current = { page, nav };
    if (window.location.hash === h) return;
    if (nav && last.page === page && last.nav && nav !== last.nav) window.history.pushState(null, '', h);
    else window.history.replaceState(null, '', h);
  }, [page, mapView, root, hubFocus, desk, selected]);

  // 주소의 #/화면 을 바꾸면 따라간다(공유 링크 · 뒤로 가기)
  useEffect(() => {
    const onHash = () => {
      const { p, r, f } = readHash();
      if (p === 'map' && has(r)) { lastNav.current = { page: p, nav: `/${encodeURIComponent(r!)}${f ? `/${encodeURIComponent(f)}` : ''}` }; setRoot(r!); setHubFocus(has(f) ? f : null); }
      if (p === 'desk') {
        // 사용자 · 항목은 지금 그래프에서 확인한다(로컬에서 만든 Object 도 항목이 될 수 있다)
        const w = world.current;
        if (r === 'inbox') setDesk((d) => ({ view: 'inbox', user: d.user }));
        else if (r && w.has(r)) setDesk({ view: 'users', user: r });
        else setDesk((d) => ({ view: 'users', user: d.user }));
        setSelected(f && w.has(f) ? f : null);
      }
      setPage(p);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // 화면을 바꾸면 고른 항목을 비운다(다른 화면의 상세가 따라오지 않게). 개요처럼 항목을 고르면서 화면을 넘기는 경우는 남긴다
  const keepSelected = useRef(false);
  const go = (p: Page, q?: Category | 'all') => {
    if (p !== page && !keepSelected.current) setSelected(null);
    keepSelected.current = false;
    setPage(p);
    if (q) {
      setQuestion(q);
      setSelected(null);
      setMapView('universe');
    }
  };

  return (
    <div className={`shell ${navOpen ? '' : 'nav-collapsed'} ${full && page === 'map' ? 'full' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <span className="logo">XGEN</span>
          <span className="workroom">작업실</span>
          <button className="nav-fold" onClick={() => setNavOpen(!navOpen)} title={navOpen ? '메뉴 접기' : '메뉴 펼치기'}>{navOpen ? '‹' : '›'}</button>
        </div>
        <nav>
          <button type="button" className={`nav-top ${page === 'map' || page === 'dashboard' ? 'on' : ''}`} title="제품 관리 화면 전체를 한데 묶어 보고 고칩니다" onClick={() => { setMenuFocus(null); go(HOME); }}>
            <span>{selfTitle()}</span>
            <span className="new">새 메뉴</span>
          </button>
          {/* 제품 메뉴에 이 관제의 구역이 있으면 위의 큰 탭과 같은 자리라 한 번만 보인다 */}
          {sidebar.filter((s) => s.label !== selfTitle()).map((s) => {
            const open = openCats.has(s.label);
            return (
              <div key={s.label} className={`nav-sec ${open ? 'open' : ''}`}>
                <div className="nav-head clickable" onClick={() => setOpenCats((o) => { const n = new Set(o); if (n.has(s.label)) n.delete(s.label); else n.add(s.label); return n; })}>
                  <span>{s.label}</span>
                  <span className="chev">{open ? '⌃' : '⌄'}</span>
                </div>
                {open && (
                  <div className="nav-items">
                    {s.items.map((i) => (
                      <div key={i} className={`nav-item clickable ${menuFocus?.label === i ? 'sel' : ''}`} title="그래프 위에 이 관리 화면을 띄웁니다" onClick={() => openMenu(i, s.label === '그 밖의 화면' ? i : `${s.label} > ${i}`)}>
                        {i}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">데이터 원본 {live.source ?? '제품 관리 API'} · 사용자명 비식별화</div>
      </aside>

      <main className="main">
        <header className="top">
          <div className="top-title mg-top-title">
            <h1><button type="button" className="top-home" title={HOME === 'dashboard' ? '대시보드로' : '관제 그래프로'} onClick={() => { setFull(false); setMapView('universe'); go(HOME); setSelected(null); }}>XGEN {selfTitle()}</button></h1>
            <nav className="top-nav" aria-label="요소">
              {(HOME === 'dashboard' ? (['dashboard', 'map'] as Page[]) : (['map'] as Page[])).map((k) => (
                <button key={k} type="button" className={page === k ? 'on' : ''} onClick={() => go(k)}>{k === 'map' ? '관제' : '대시보드'}</button>
              ))}
              <div className="top-more" onMouseLeave={() => setNavMenu(false)}>
                <button type="button" className={page !== 'map' && page !== 'dashboard' ? 'on' : ''} aria-haspopup="menu" aria-expanded={navMenu} onClick={() => setNavMenu(!navMenu)}>
                  {page !== 'map' && page !== 'dashboard' ? PAGES.find(([k]) => k === page)?.[1] : '요소'} ▾
                </button>
                {navMenu && (
                  <div className="top-menu" role="menu">
                    {[MANAGE, REFER].map((group, gi) => (
                      <div key={gi} className="top-menu-group">
                        {PAGES.filter(([k]) => group.includes(k)).map(([k, v]) => (
                          <button key={k} type="button" role="menuitem" className={page === k ? 'on' : ''} onClick={() => { setNavMenu(false); if (k === 'desk') setDesk((d) => ({ ...d, view: 'users' })); go(k); }}>{v}</button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </nav>
          </div>
          {/* 방금 한 일 · 동기화 반영 알림: 머리 줄 안에 두어 탭 · 버튼을 가리지 않는다 */}
          {toast
            ? <div className="live-toast mg-notice" data-mg="notice" role="status" title={toast} onClick={mg.clearNotice}>{toast}</div>
            : liveNote && <button type="button" className="live-toast" role="status" title={`${liveNote} · 변경 이력 보기`} onClick={() => { setLiveOpen(true); setChangesOpen(false); setLiveNote(null); }}>{liveNote}</button>}
          <div className="top-right mg-top">
            {hasRoleView() && (
              <label className={`role-view ${roleLens ? 'on' : ''}`} title="역할을 고르면 메뉴 · 관제 그래프 · 요소 · 대화가 그 담당자가 맡는 범위로 바뀝니다(맡는 관리설정 화면, 다루는 항목, 그 항목에 걸린 보완 항목)">
                <span>보는 역할</span>
                <select value={roleLens ?? ''} onChange={(e) => { setRoleLens(e.target.value || null); setSelected(null); setMenuFocus(null); }}>
                  <option value="">전체</option>
                  {VIEWPOINTS.map((v) => <option key={v.id} value={v.id} title={v.desc}>{v.label}</option>)}
                </select>
                {view.scope && <span className="role-view-n">{view.world.objects.length.toLocaleString()}개 · 보완 항목 {view.findings.length}</span>}
              </label>
            )}
            <HelpButton page={page} />
            {applied ? (
              <span className="state-chip applied">
                적용 · {levelName(data, applied)}
                <button className="btn-text" onClick={() => setApplied(null)}>되돌리기</button>
              </span>
            ) : null}
            <ChangeChip count={mg.changes.length} pending={pendingCount} stale={staleCount} open={changesOpen} onToggle={() => { setChangesOpen(!changesOpen); setLiveOpen(false); }} />
            {/* 설치를 아직 읽지 않았으면(설치 데이터 없음) 보이는 것은 예시 조직이다: 그 설치의 것처럼 보이지 않게 머리 줄에 적는다 */}
            {live.source === '예시'
              ? <span className="live-chip" title="설치 데이터가 없어 제품 예시를 보입니다">예시 데이터 · 설치를 읽지 않음</span>
              : <button className="live-chip" onClick={() => { setLiveOpen(!liveOpen); setChangesOpen(false); }} title="변경 이력"><span className="live-dot" />동기화 {fmtTime(live.checkedAt ?? live.readAt)}</button>}
          </div>
        </header>

        {liveOpen && <LivePanel snap={live} onClose={() => setLiveOpen(false)} onPick={(id) => { setPage('map'); setMapView('explore'); chooseRoot(id); setSelected(id); setLiveOpen(false); }} />}
        {changesOpen && (
          <ChangesPanel
            ont={view}
            onClose={() => setChangesOpen(false)}
            onSelect={(id) => { if (!DRAWER_PAGES.includes(page)) setPage('data'); setSelected(id); }}
          />
        )}
        <div className={`content ${page === 'map' || page === 'desk' || page === 'dashboard' ? 'content-map' : ''}`}>
          {page === 'overview' && <Overview ont={view} onGo={go} onSelect={(id) => { keepSelected.current = true; setSelected(id); }} />}
          {page === 'dashboard' && (
            <Dashboard
              ont={ont}
              live={live}
              roleView={hasRoleView()}
              role={roleLens}
              onRole={setRoleLens}
              onLens={(id) => {
                const l = roleLayer(ont.world, id, ont.findings);
                if (!l) return;
                // 제품 역할의 층은 설치 전체 그래프에서 본다
                setRoleLens(null);
                setLensReq({ id: Date.now(), label: `역할 「${l.role.title}」 의 층`, ids: [...l.ids], text: `역할 「${l.role.title}」 의 층은 구성원 ${l.members.length}명, 범위 에이전트 ${l.agents.length}개, 바꾸는 통제 ${l.canChange.length}개, 보기만 ${l.viewOnly.length}개, 범위 안 보완 항목 ${l.gaps.length}건입니다.` });
                setSelected(null);
                setMapView('universe');
                setPage('map');
              }}
              view={view}
              selected={selected}
              onPick={setSelected}
              onCenter={(id) => { chooseRoot(id); setSelected(null); setMapView('explore'); setPage('map'); }}
              onGo={(c, q) => { if (c) setMapCmd({ id: Date.now(), c }); go('map', q); }}
            />
          )}
          {page === 'desk' && (
            <DeskPage
              ont={view}
              view={desk.view}
              onView={(view) => { setDesk((d) => ({ ...d, view })); setSelected(null); }}
              user={desk.user}
              onUser={(user) => { setDesk({ view: 'users', user }); setSelected(null); }}
              selected={selected}
              onSelect={setSelected}
              onCenter={(id) => { chooseRoot(id); setSelected(null); setMapView('explore'); setPage('map'); }}
            />
          )}
          {page === 'resources' && <ResourcePage ont={view} selected={selected} onSelect={setSelected} onCenter={(id) => { chooseRoot(id); setSelected(null); setMapView('explore'); setPage('map'); }} />}
          {page === 'infra' && <InfraPage ont={view} selected={selected} onSelect={setSelected} onCenter={(id) => { setSelected(id); setMapView('universe'); setPage('map'); }} />}
          {page === 'map' && (
            <MapPage lens={lensReq} onLens={() => setLensReq(null)} ont={view} selected={selected} onPick={setSelected} question={question} onQuestion={(q) => { setQuestion(q); setSelected(null); if (q) setMenuFocus(null); }} view={mapView} onView={(v) => { setMapView(v); setSelected(null); }} menuFocus={menuFocus} onMenuFocus={() => setMenuFocus(null)} root={root} onRoot={(id) => { chooseRoot(id); setSelected(null); }} hubFocus={hubFocus} onHubFocus={setHubFocus} full={full} onFull={setFullScreen} flash={flash} cmd={mapCmd} />
          )}
          {page === 'matrix' && <MatrixPage ont={view} applied={!!applied} onSelect={(id) => { setSelected(id); setPage('data'); }} />}
          {page === 'setup' && (
            <SetupPage
              ont={view}
              applied={applied}
              onApply={setApplied}
              onReset={() => setApplied(null)}
              onGo={(p) => go(p)}
            />
          )}
          {page === 'flow' && <GenyFlowPage ont={view} onFocus={(t) => { setFocusType(t); setPage('schema'); }} />}
          {page === 'tasks' && <TasksPage ont={view} />}
          {page === 'schema' && <SchemaPage ont={view} focusType={focusType} />}
          {page === 'data' && <DataPage ont={view} selected={selected} onSelect={setSelected} />}
        </div>
      </main>
    </div>
  );
}
