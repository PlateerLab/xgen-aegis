import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GROUPS, LINK_TYPES, LT, OBJECT_TYPES, OT, type Group } from '../model/schema';
import { CATEGORY_LABEL, type Category } from '../model/rules';
import type { Answer } from '../model/search';
import { Graph, type GEdge, type GNode } from '../ui/Graph';
import { Panel } from '../ui/Panel';
import { ChatPanel, type ChatCommand, type ChatFocus, type ChatIntent } from '../ui/ChatPanel';
import { ResizeHandle, useWidth } from '../ui/resize';
import { ManageScreen, screenReqOf, type ScreenOpen, type ScreenReq } from '../ui/ManageScreen';
import type { RunResult } from '../model/manage';
import { itemGaps } from '../model/lineage';
import { host } from '../host';
import '../ui/orbit.css';
import { Explorer, RootList } from '../ui/Explorer';
import { GROUP_COLOR, buildView, bundleTypes } from '../ui/graphData';
import type { Ontology } from '../useOntology';

const OntoGraph2D = lazy(() => import('../ui/OntoGraph2D'));
// 전체 그래프(궤도 그리기)는 고를 때만 불러온다
const OrbitGraph = lazy(() => import('../ui/OrbitGraph'));

export type MapView = 'explore' | 'universe' | 'schema';

interface Props {
  ont: Ontology;
  selected: string | null;
  onPick: (id: string | null) => void;
  /** 개요 등에서 넘어온 통제 공백 질문(대화에 넣고 비운다) */
  question?: Category | 'all' | null;
  onQuestion?: (q: Category | 'all' | null) => void;
  view: MapView;
  onView: (v: MapView) => void;
  /** 왼쪽 메뉴에서 고른 관리 화면(대화에 그 화면의 항목을 넣고 비운다) */
  menuFocus?: { label: string; types: string[]; menu?: string; id?: number } | null;
  onMenuFocus?: (m: null) => void;
  root: string;
  onRoot: (id: string) => void;
  hubFocus: string | null;
  onHubFocus: (id: string | null) => void;
  /** 전체 화면(왼쪽 메뉴를 숨기고 관제 화면만) */
  full?: boolean;
  onFull?: (on: boolean) => void;
  /** 방금 동기화로 추가 · 변경된 항목(그래프에서 잠시 빛나게) */
  flash?: { ids: Set<string>; at: number } | null;
  /** 대시보드에서 넘어온 역할 층(대화에 그 층의 항목을 넣고 그래프에서 드러낸 뒤 비운다) */
  lens?: { id: number; label: string; ids: string[]; text: string } | null;
  onLens?: () => void;
  /** 붙인 곳의 조작 단추 · 결재 · 상세가 부른 관리 화면(ManageProvider 의 open) */
  screenReq?: { id: number; open: ScreenOpen } | null;
  /** 붙인 곳의 다른 탭 대화가 넘긴 보기 말(이 탭으로 오며 한 번 따른다) */
  cmd?: { id: number; c: ChatCommand } | null;
}

const ALL_GROUPS: Group[] = GROUPS.map((g) => g.id);

/** 관제: 전체 폭 그래프 하나와 그 위의 대화(아래 입력 막대 · 오른쪽 위 답 카드). 질문의 답을 그래프에서 강조하고, 고른 항목의 이어 묻기 · 조작은 답 카드에서, 상세는 오른쪽 구역에서 한다. */
export function MapPage({ ont, selected, onPick: onSelect, question = null, onQuestion, view, onView, menuFocus, onMenuFocus, root, onRoot, hubFocus, onHubFocus, full = false, onFull, flash = null, lens = null, onLens, screenReq = null, cmd = null }: Props) {
  // 사람 목록: 좁은 화면(1360 미만)에서는 접어 두고 그림에 자리를 준다
  const [listOpen, setListOpen] = useState(() => window.innerWidth >= 1360);
  const [groups, setGroups] = useState<Set<Group>>(new Set(ALL_GROUPS));
  // 대화의 답(그래프에서 강조)
  const [askFocus, setAskFocus] = useState<ChatFocus | null>(null);
  const [intent, setIntent] = useState<ChatIntent | null>(null);
  // 오른쪽 구역: 대화창 또는 고른 항목의 상세 전체
  const [detail, setDetail] = useState(false);
  const [viewMenu, setViewMenu] = useState(false);
  // 관리 화면 모달(대화에서 연다)과 그 안에서 끝난 조작(대화에 잇는다). 붙인 곳에 그 화면의 관리 화면이 있으면 그 화면을 띄운다
  const [screen, setScreen] = useState<ScreenReq | null>(null);
  const [opDone, setOpDone] = useState<{ id: number; r: RunResult } | null>(null);
  const openScreen = (r: ScreenOpen) => {
    const req = screenReqOf(ont, r);
    if (!req) return;
    if (req.focus) onSelect(req.focus);
    setScreen(req);
  };
  const menuBox = useRef<HTMLDivElement>(null);
  // 붙인 곳의 관리 화면 창 자리(입력 막대 위 · 답 카드 왼쪽). 창은 문서 맨 위에 이 자리 크기로 뜬다
  const slot = useRef<HTMLDivElement>(null);
  const Real = host().screen?.Render;
  const side = useWidth('ops-intel-chat-w', 420, 340, () => Math.max(360, window.innerWidth * 0.55));
  // 답 카드 너비: 카드 왼쪽 가장자리를 끌어 바꾼다. 관리 화면 창 자리도 카드 왼쪽까지로 따라간다(--chat-card-w)
  const card = useWidth('ops-intel-chat-card-w', 400, 320, () => Math.max(340, window.innerWidth * 0.5));
  // 대화창 접기: 접으면 그래프가 넓어지고 오른쪽에 펼치기 손잡이만 남는다(접은 상태는 기억한다)
  const { world: w, findings, summaries, data } = ont;

  // 개요의 타일 · 통제 공백 질문은 대화창의 질문으로 넣는다
  useEffect(() => {
    if (!question) return;
    setIntent({ id: Date.now(), text: question === 'all' ? '보완 항목 전체' : `${CATEGORY_LABEL[question]} 보완 항목` });
    onQuestion?.(null);
  }, [question]); // eslint-disable-line react-hooks/exhaustive-deps
  // 왼쪽 메뉴의 관리 화면은 그 화면이 다루는 항목을 대화창에 보인다
  useEffect(() => {
    if (!menuFocus) return;
    if (menuFocus.menu) openScreen({ menu: menuFocus.menu });
    if (!menuFocus.types.length) { onMenuFocus?.(null); return; }
    setGroups((g) => new Set([...g, ...menuFocus.types.map((t) => OT[t].group)]));
    const objs = menuFocus.types.flatMap((t) => w.ofType(t));
    const answer: Answer = {
      text: `「${menuFocus.label}」 화면이 다루는 항목은 ${menuFocus.types.map((t) => `${OT[t].label} ${w.ofType(t).length}개`).join(', ')}입니다.`,
      rows: objs.map((o) => ({ id: o.id, path: [], facts: [] })),
      nodes: objs.map((o) => o.id),
    };
    setIntent({ id: Date.now(), text: `「${menuFocus.label}」 화면의 항목`, answer });
    onMenuFocus?.(null);
  }, [menuFocus?.id ?? menuFocus]); // eslint-disable-line react-hooks/exhaustive-deps
  // 역할 층: 그 층의 항목을 대화 답으로 넣어 그래프에서 드러낸다(층의 종류 묶음은 켠다)
  useEffect(() => {
    if (!lens) return;
    const objs = lens.ids.map((id) => w.get(id)).filter((o): o is NonNullable<typeof o> => !!o);
    setGroups((g) => new Set([...g, ...objs.map((o) => OT[o.type]?.group).filter(Boolean)]));
    const answer: Answer = { text: lens.text, rows: objs.map((o) => ({ id: o.id, path: [], facts: [] })), nodes: objs.map((o) => o.id) };
    setIntent({ id: Date.now(), text: lens.label, answer });
    onLens?.();
  }, [lens?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // 선택을 풀면 상세 전체를 닫고 대화창으로 돌아온다
  useEffect(() => { if (!selected) setDetail(false); }, [selected]);
  // 보기 메뉴: 바깥을 누르면 닫는다
  useEffect(() => {
    if (!viewMenu) return;
    const close = (e: MouseEvent) => { if (menuBox.current && !menuBox.current.contains(e.target as Node)) setViewMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [viewMenu]);

  const visible = useMemo(() => w.objects.filter((o) => groups.has(OT[o.type].group)), [w, groups]);
  const vis = useMemo(() => new Set(visible.map((o) => o.id)), [visible]);

  const gnodes: GNode[] = useMemo(() => visible.map((o) => {
    const t = OT[o.type];
    const s = summaries.get(o.id)!;
    const flagged = itemGaps(w, findings, o.id).length;
    return { id: o.id, type: o.type, title: o.title, sub: s.sub, tone: s.tone, chips: s.chips, flagged, card: o.type === 'Agent', badge: t.badge, color: t.color, typeLabel: t.label };
  }), [visible, summaries, findings]);

  const gedges: GEdge[] = useMemo(() => {
    const out: GEdge[] = w.links
      .filter((l) => vis.has(l.from) && vis.has(l.to))
      .map((l, i) => ({ id: `l${i}`, from: l.from, to: l.to, label: LT[l.type]?.label ?? l.type, group: LT[l.type]?.group ?? 'uses', quiet: LT[l.type]?.quiet }));
    findings.forEach((f) => {
      if (!f.anchor || !vis.has(f.anchor)) return;
      f.affected.forEach((a) => {
        if (a === f.anchor || !vis.has(a)) return;
        out.push({ id: `gap:${f.id}:${a}`, from: a, to: f.anchor!, label: f.title, group: 'gap' });
      });
    });
    return out;
  }, [w, vis, findings]);

  const focus = askFocus?.nodes ?? null;
  const focusLinks = askFocus?.links ?? null;

  // 그룹별 그래프: 큰 타입은 묶음으로. 고른 것 · 강조가 닿는 타입은 펼친다.
  const [opened, setOpened] = useState<Set<string>>(new Set());
  useEffect(() => { setOpened(new Set()); }, [data.id]);
  const collapsed = useMemo(() => {
    const want = new Set(bundleTypes(gnodes));
    opened.forEach((t) => want.delete(t));
    if (selected && w.get(selected)) want.delete(w.get(selected)!.type);
    focus?.forEach((id) => { const o = w.get(id); if (o) want.delete(o.type); });
    return want;
  }, [gnodes, opened, selected, focus, w]);
  const viewData = useMemo(() => buildView(gnodes, gedges, collapsed), [gnodes, gedges, collapsed]);
  // 그리기 방식: 전체 그래프(궤도, 기본) 또는 그룹별 그래프(군집). 전체 그래프는 묶음 없이 전부 궤도에 올린다
  const [orbit, setOrbit] = useState(true);
  const orbitData = useMemo(() => (orbit ? buildView(gnodes, gedges, new Set()) : null), [orbit, gnodes, gedges]);

  // 스키마 그래프
  const schemaGraph = useMemo(() => {
    const counts = new Map<string, number>();
    w.objects.forEach((o) => counts.set(o.type, (counts.get(o.type) ?? 0) + 1));
    const nodes: GNode[] = OBJECT_TYPES.map((t) => ({
      id: `T:${t.id}`, type: t.id, title: t.label, sub: `${t.apiName} · 속성 ${t.props.length} · ${counts.get(t.id) ?? 0}개`,
      tone: counts.get(t.id) ? undefined : 'muted', badge: t.badge, color: t.color, typeLabel: 'Object Type',
    }));
    const edges: GEdge[] = [];
    LINK_TYPES.filter((l) => l.group !== 'gap').forEach((l) => l.from.forEach((f) => l.to.forEach((to) => {
      edges.push({ id: `S:${l.id}:${f}:${to}`, from: `T:${f}`, to: `T:${to}`, label: `${l.label}(${l.card})`, group: l.group, quiet: l.quiet });
    })));
    return { nodes, edges };
  }, [w, data]);

  const toggle = (g: Group) => {
    const n = new Set(groups);
    if (n.has(g)) n.delete(g);
    else n.add(g);
    if (n.size) setGroups(n);
  };
  const command = (c: ChatCommand) => {
    if ('view' in c) {
      if (c.view === 'orbit' || c.view === 'flat') { setOrbit(c.view === 'orbit'); onView('universe'); }
      else onView(c.view);
    } else if ('groups' in c) setGroups(new Set(c.groups ?? ALL_GROUPS));
    else if ('full' in c) onFull?.(c.full);
    else if ('screen' in c) setScreen(null);
    else { setGroups(new Set(ALL_GROUPS)); setOrbit(true); onView('universe'); }
  };
  // 붙인 곳이 부른 관리 화면 · 다른 탭 대화가 넘긴 보기 말은 한 번씩 따른다
  useEffect(() => { if (screenReq) openScreen(screenReq.open); }, [screenReq?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (cmd) command(cmd.c); }, [cmd?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // 그래프의 빈 곳을 누르면 선택과 대화의 강조를 함께 끈다. 그래프의 그리기 효과가 이 함수에 걸려 있어 고정해 둔다(바뀌면 시점이 처음으로 돌아간다)
  const pickGraph = useCallback((id: string | null) => { onSelect(id); if (!id) setAskFocus(null); }, [onSelect]);
  const selType = selected?.startsWith('T:') ? selected.slice(2) : null;
  const realSel = selected && w.get(selected) ? selected : null;

  const graph = (
    <>
      {view === 'explore' && <Explorer ont={ont} selected={selected} onSelect={pickGraph} focus={focus} root={root} onRoot={onRoot} hubFocus={hubFocus} onHubFocus={onHubFocus} />}
      {view === 'universe' && (
        <Suspense fallback={<div className="muted" style={{ padding: 20 }}>그래프를 불러오는 중입니다.</div>}>
          {orbit && orbitData ? (
            <OrbitGraph nodes={orbitData.nodes} links={orbitData.links} selected={selected && vis.has(selected) ? selected : null} focus={focus} focusLinks={focusLinks} marks={askFocus?.marks ?? null} onSelect={pickGraph} flash={flash} />
          ) : (
            <OntoGraph2D
              nodes={viewData.nodes}
              links={viewData.links}
              selected={selected && vis.has(selected) ? selected : null}
              focus={focus}
              focusLinks={focusLinks}
              onSelect={pickGraph}
              onBundle={(t) => setOpened(new Set([...opened, t]))}
              layoutKey={`${data.id}|${[...groups].sort().join(',')}`}
            />
          )}
        </Suspense>
      )}
      {view === 'schema' && <Graph nodes={schemaGraph.nodes} edges={schemaGraph.edges} selected={selected} onSelect={pickGraph} layoutKey="schema" />}
    </>
  );

  // 보기: 그리는 방식 · 그룹, 옆에 전체 화면 단추. 대화창에서 「그룹별 그래프로」, 「인프라만」처럼 말로도 바꾼다
  const viewBox = (
    <div className={`ctl-view ${view !== 'universe' ? 'low' : orbit ? '' : 'low right'}`} ref={menuBox}>
      {onFull && (
        <button data-ui-id="ao-full" type="button" className="ctl-view-btn ctl-full-btn" aria-pressed={full} aria-label={full ? '화면 줄이기' : '전체 화면'} title={full ? '화면 줄이기(Esc)' : '전체 화면: 그래프와 대화만'} onClick={() => { setViewMenu(false); onFull(!full); }}>
          {full ? <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4v3a2 2 0 0 1-2 2H4M15 4v3a2 2 0 0 0 2 2h3M15 20v-3a2 2 0 0 1 2-2h3M9 20v-3a2 2 0 0 0-2-2H4" /></svg> : <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3" /></svg>}
        </button>
      )}
      <button data-ui-id="ao-view-menu" type="button" className="ctl-view-btn ctl-menu-btn" aria-expanded={viewMenu} onClick={() => setViewMenu(!viewMenu)}>보기 ▾</button>
      {viewMenu && (
        <div className="ctl-view-menu" role="menu">
          <div className="ctl-view-sec">그래프</div>
          <button data-ui-id="ao-view-orbit" type="button" role="menuitemradio" aria-checked={view === 'universe' && orbit} onClick={() => { command({ view: 'orbit' }); setViewMenu(false); }}>전체 그래프</button>
          <button data-ui-id="ao-view-flat" type="button" role="menuitemradio" aria-checked={view === 'universe' && !orbit} onClick={() => { command({ view: 'flat' }); setViewMenu(false); }}>그룹별 그래프</button>
          <button data-ui-id="ao-view-explore" type="button" role="menuitemradio" aria-checked={view === 'explore'} onClick={() => { onView('explore'); setViewMenu(false); }}>사용자별 탐색</button>
          <button data-ui-id="ao-view-schema" type="button" role="menuitemradio" aria-checked={view === 'schema'} onClick={() => { onView('schema'); setViewMenu(false); }}>스키마 그래프</button>
          {view === 'universe' && (
            <>
              <div className="ctl-view-sec">그룹</div>
              {GROUPS.map((g) => (
                <button data-ui-id="ao-view-group" key={g.id} type="button" role="menuitemcheckbox" aria-checked={groups.has(g.id)} title={g.desc} onClick={() => toggle(g.id)}>
                  {!orbit && <span className="legend-dot" style={{ background: GROUP_COLOR[g.id] }} />}{g.label}
                </button>
              ))}
              {!orbit && <button data-ui-id="ao-view-bundles" type="button" onClick={() => setOpened(collapsed.size ? new Set(bundleTypes(gnodes)) : new Set())}>{collapsed.size ? '묶음 모두 펼치기' : '묶음 모두 접기'}</button>}
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className={`map ctl ${full ? 'full' : ''}`}>
      <div className="map-body">
        {view === 'explore' && (listOpen
          ? <RootList ont={ont} root={root} onRoot={onRoot} onCollapse={() => setListOpen(false)} />
          : <button data-ui-id="ao-explore-rail" className="ex-rail" onClick={() => setListOpen(true)} title="목록 펼치기"><span>목록</span><b>›</b></button>)}
        <div className="graph-wrap" style={{ ['--chat-card-w' as string]: `${card.width}px` }}>
          {graph}
          {viewBox}
          {screen && (Real && host().screen?.has(screen.route)
            ? (
              <>
                <div ref={slot} className="rs-slot" aria-hidden="true" />
                <Real ont={ont} req={screen} anchor={slot} over={full} onClose={() => setScreen(null)} onPick={(id) => onSelect(id)} />
              </>
            )
            : (
              <ManageScreen
                ont={ont}
                req={screen}
                onClose={() => setScreen(null)}
                onSelect={(id) => onSelect(id)}
                onDetail={(id) => { onSelect(id); setDetail(true); }}
                onDone={(r) => setOpDone({ id: Date.now(), r })}
              />
            ))}
          {/* 대화: 그래프 아래 입력 막대와 오른쪽 위 답 카드. 관리 화면 창은 답 카드 왼쪽 · 입력 막대 위에 떠 대화를 가리지 않는다 */}
          <ChatPanel ont={ont} selected={realSel} onSelect={onSelect} onFocus={setAskFocus} focused={askFocus !== null} onCommand={command} intent={intent} onScreen={openScreen} opDone={opDone} screenOpen={!!screen} cardSize={card} />
        </div>
        {/* 오른쪽 구역은 상세 · 종류 설명을 열 때만 */}
        {((view === 'schema' && selType) || (detail && realSel)) && (
          <aside className="ctl-side" style={{ width: side.width }}>
            <ResizeHandle size={side} label="오른쪽 구역 너비" />
            {view === 'schema' && selType ? <TypePanel typeId={selType} ont={ont} onClose={() => onSelect(null)} />
              : <Panel ont={ont} id={realSel!} onSelect={onSelect} onClose={() => setDetail(false)} onRecenter={(id) => { onRoot(id); onView('explore'); }} fill />}
          </aside>
        )}
      </div>
    </div>
  );
}

export function TypePanel({ typeId, ont, onClose }: { typeId: string; ont: Ontology; onClose: () => void }) {
  const t = OT[typeId];
  const outs = LINK_TYPES.filter((l) => l.from.includes(typeId));
  const ins = LINK_TYPES.filter((l) => l.to.includes(typeId));
  const count = ont.world.ofType(typeId).length;
  return (
    <aside className="panel">
      <div className="panel-head">
        <div className="panel-title">
          <div className="panel-type">Object Type <span className="mono">{t.apiName}</span></div>
          <div className="panel-name">{t.label}</div>
        </div>
        <button data-ui-id="ao-type-close" className="icon-btn" onClick={onClose} aria-label="닫기">×</button>
      </div>
      <div className="panel-body">
        <p className="muted">{t.desc}. 원천 <span className="mono">{t.source}</span>. 항목 {count}개.</p>
        <section>
          <h4>속성 {t.props.length}</h4>
          <table className="mini">
            <thead><tr><th>키</th><th>이름</th><th>형식</th></tr></thead>
            <tbody>
              {t.props.map((p) => (
                <tr key={p.key}>
                  <td className="mono">{p.key}{p.required ? ' *' : ''}</td>
                  <td>{p.label}{p.options ? <div className="muted sm">{Object.values(p.options).join(' · ')}</div> : null}</td>
                  <td className="mono">{p.type}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section>
          <h4>출발 Link Type</h4>
          {outs.map((l) => <div key={l.id} className="rel-line"><b>{l.label}</b> <span className="mono">{l.id}</span> → {l.to.map((x) => OT[x]?.label ?? x).join(' · ')} <span className="muted">({l.card})</span></div>)}
          <h4>도착 Link Type</h4>
          {ins.map((l) => <div key={l.id} className="rel-line">{l.from.map((x) => OT[x]?.label ?? x).join(' · ')} → <b>{l.label}</b> <span className="muted">({l.card})</span></div>)}
        </section>
      </div>
    </aside>
  );
}
