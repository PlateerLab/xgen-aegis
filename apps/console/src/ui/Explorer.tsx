// 사람별 탐색 화면: 왼쪽 목록에서 사람(또는 Geny · 통제)을 고른다. 기본은 가운데 모아 보기(HubView, 한 화면에 들어옴),
// 보조로 계보(사람 → Geny → 구성 → 통제 · 공백, 왼쪽에서 오른쪽)와 표. 위에는 지나온 경로.

import { FLOW_LABELS } from './flowLabels';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { OT, fmtValue } from '../model/schema';
import { KIND_LABEL, SEVERITY_LABEL, basisNoteOf, partialNoteOf } from '../model/rules';
import { RESULT_LABEL } from '../model/toolJudge';
import { COL_TITLE, agentGaps, agentKind, agentsFor, itemGaps, kindCounts, buildLineage, componentsOf, modelOf, pathTo, type LNode } from '../model/lineage';
import { deskHash, touched } from '../model/manage';
import { runners, judge } from '../model/toolJudge';
import type { Ontology } from '../useOntology';
import { useManage } from '../custom';
import { host } from '../host';
import type { Tone } from '../model/describe';
import { HubView } from './HubView';

type Card = {
  kind: 'person' | 'agent' | 'comp' | 'ctrl' | 'gap' | 'more';
  onRecenter?: () => void;
  lines?: string[];
  title: string;
  typeLabel: string;
  sub?: string;
  tone?: Tone;
  chips: { text: string; tone: Tone }[];
  flagged: number;
  relation?: string;
  expanded?: boolean;
  onToggle?: () => void;
  selected: boolean;
  onPath: boolean;
  hit: boolean;
  isRoot: boolean;
};
type CardNode = Node<Card, 'card'>;

const COL_X = [0, 250, 560, 860];
const W = [210, 270, 260, 300];
const TOTAL_W = COL_X[3] + W[3];
const ROW = 88;

const Hs = () => (
  <>
    <Handle type="target" position={Position.Left} className="h-hidden" />
    <Handle type="source" position={Position.Right} className="h-hidden" />
  </>
);

// 카드는 타입 이름 · 이름 · 부제 · 통제 공백 수를 글자로만 보인다(색 배지 · 색 테두리 없이)
const CardView = memo(({ data }: NodeProps<CardNode>) => (
  <div className={`ex-card ex-${data.kind} ${data.selected ? 'sel' : ''} ${data.onPath ? 'path' : ''} ${data.hit ? 'hit' : ''} ${data.isRoot ? 'root' : ''}`}>
    <div className="ex-top">
      <span className="ex-type">{data.typeLabel}{data.relation ? ` · ${data.relation}` : ''}</span>
      {data.flagged ? <span className="ex-flag">보완 항목 {data.flagged}</span> : null}
      {data.onRecenter ? <button data-ui-id="ao-explore-center" className="ex-center" title="이 항목을 중심으로 이동" onClick={(e) => { e.stopPropagation(); data.onRecenter!(); }}>중심 이동</button> : null}
    </div>
    <div className="ex-title" title={data.title}>{data.title}</div>
    {data.sub ? <div className={`ex-sub tone-${data.tone ?? 'none'}`} title={data.sub}>{data.sub}</div> : null}
    {data.chips.length ? <div className="ex-chips">{data.chips.map((c, i) => <span key={i}>{c.text}</span>)}</div> : null}
    {data.lines?.length ? <ul className="ex-lines">{data.lines.map((l, i) => <li key={i}>{l}</li>)}</ul> : null}
    {data.onToggle && data.kind !== 'more' ? (
      <button data-ui-id="ao-explore-toggle" className="ex-toggle" onClick={(e) => { e.stopPropagation(); data.onToggle!(); }}>{data.expanded ? '접기' : '구성 · 통제 펼치기'}</button>
    ) : null}
    <Hs />
  </div>
));

const HeadView = memo(({ data }: NodeProps<Node<{ title: string }, 'head'>>) => <div className="ex-head">{data.title}</div>);
const nodeTypes = { card: CardView, head: HeadView };

interface Props {
  ont: Ontology;
  selected: string | null;
  onSelect: (id: string | null) => void;
  focus: Set<string> | null;
  root: string;
  onRoot: (id: string) => void;
  hubFocus: string | null;
  onHubFocus: (id: string | null) => void;
}

function Inner({ ont, selected, onSelect, focus, root, onRoot, hubFocus, onHubFocus }: Props) {
  const { world: w, findings, summaries } = ont;
  const mg = useManage();
  // 로컬 변경이 닿은 Object: 속성이 바뀌었거나 로컬에서 만든 것
  const local = useMemo(() => {
    const t = touched(mg.changes);
    const ids = new Set(t.objects);
    t.props.forEach((k) => ids.add(k.slice(0, k.lastIndexOf('|'))));
    return ids;
  }, [mg.changes]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selKey, setSelKey] = useState<string | null>(null);
  const [more, setMore] = useState<Set<string>>(new Set());
  // 보기: 가운데 모아 보기(기본) · 계보(왼쪽에서 오른쪽) · 표
  const [mode, setMode] = useState<'hub' | 'lineage' | 'table'>('hub');
  const table = mode === 'table';
  const { setViewport } = useReactFlow();
  const canvasRef = useRef<HTMLDivElement>(null);

  // 뿌리가 바뀌면 공백이 가장 많은 Geny 하나를 펼쳐 둔다
  useEffect(() => {
    const list = agentsFor(w, root).map((x) => x.id);
    const score = (a: string) => findings.filter((f) => f.affected.includes(a)).length;
    const first = [...list].sort((a, b) => score(b) - score(a))[0];
    const init = list.length <= 1 ? list : first ? [first] : [];
    lastBand.current = init.length === 1 ? init[0] : null;
    setExpanded(new Set(init));
    setSelKey(null);
    setMore(new Set());
  }, [root, w]); // eslint-disable-line react-hooks/exhaustive-deps

  const lin = useMemo(() => buildLineage(w, findings, root, expanded, more), [w, findings, root, expanded, more]);
  const path = useMemo(() => new Set(pathTo(lin, selKey)), [lin, selKey]);

  const nodes: CardNode[] = useMemo(() => {
    // 띠(Geny 하나) 높이를 정하고 위에서부터 쌓는다
    const bandRows = new Map<string, number>();
    lin.agents.forEach((a) => {
      const c = lin.nodes.filter((n) => n.band === a && n.col === 2).length;
      const k = lin.nodes.filter((n) => n.band === a && n.col === 3).length;
      bandRows.set(a, Math.max(1.6, c, k));
    });
    const top = new Map<string, number>();
    let y = 0;
    lin.agents.forEach((a) => { top.set(a, y); y += bandRows.get(a)! * ROW + 34; });
    const pos = new Map<string, { x: number; y: number }>();
    const idx = new Map<string, number>();
    lin.nodes.forEach((n) => {
      if (n.col === 0) return;
      const t = top.get(n.band) ?? 0;
      if (n.col === 1) { pos.set(n.key, { x: COL_X[1], y: t }); return; }
      const k = `${n.band}:${n.col}`;
      const i = idx.get(k) ?? 0;
      idx.set(k, i + 1);
      pos.set(n.key, { x: COL_X[n.col], y: t + i * ROW });
    });
    lin.nodes.filter((n) => n.col === 0).forEach((n) => {
      const mine = lin.edges.filter((e) => e.from === n.key).map((e) => pos.get(e.to)?.y ?? 0);
      pos.set(n.key, { x: COL_X[0], y: mine.length ? Math.min(...mine) : 0 });
    });

    const heads = COL_TITLE.map((t, i) => ({ id: `H:${i}`, type: 'head', position: { x: COL_X[i], y: -56 }, data: { title: t, selected: false } as unknown as Card, draggable: false, selectable: false, width: W[i] }) as unknown as CardNode);
    return [...heads, ...lin.nodes.map((n) => {
      const p = pos.get(n.key)!;
      return { id: n.key, type: 'card', position: p, data: toCard(n), draggable: false, width: W[n.col] } as CardNode;
    })];

    function toCard(n: LNode): Card {
      const common = { selected: selKey === n.key, onPath: path.has(n.key), isRoot: n.objId === root && !n.gaps };
      if (n.more !== undefined) {
        const open = n.more < 0;
        return { ...common, kind: 'more', title: open ? '통제 접기' : `통제 ${n.more}개 더 보기`, typeLabel: '통제', chips: [], flagged: 0, hit: false,
          onToggle: () => { const x = new Set(more); if (x.has(n.band)) x.delete(n.band); else x.add(n.band); setMore(x); }, expanded: open };
      }
      if (n.gaps) {
        const g = n.gaps;
        const c = (k: string) => g.filter((f) => f.kind === k).length;
        return { ...common, kind: 'gap', title: `보완 항목 ${g.length}`, typeLabel: '규칙 점검 결과', chips: [
          { text: `높음 ${g.filter((f) => f.severity === 'high').length}`, tone: 'bad' }, { text: `설정 ${c('setting')}`, tone: 'info' }, { text: `제품 보강 ${c('product')}`, tone: 'muted' }, { text: `운영 ${c('ops')}`, tone: 'muted' }],
          lines: g.slice(0, 3).map((f) => f.title).concat(g.length > 3 ? [`외 ${g.length - 3}건`] : []), flagged: 0, hit: false };
      }
      if (n.finding) {
        const f = n.finding;
        // 근거 판(코드 사실의 판 확인) · 일부만 읽은 원본으로 낸 보완 항목은 칩으로 함께 보인다
        const notes = [basisNoteOf(w, f), partialNoteOf(f)].filter((x): x is string => !!x).map((text) => ({ text, tone: 'muted' as const }));
        return { ...common, kind: 'gap', title: f.title, typeLabel: '보완 항목', sub: f.fix, chips: [{ text: SEVERITY_LABEL[f.severity], tone: f.severity === 'high' ? 'bad' : f.severity === 'mid' ? 'warn' : 'muted' }, { text: KIND_LABEL[f.kind], tone: 'info' }, ...notes], flagged: 0, hit: false };
      }
      const o = w.get(n.objId!)!;
      const t = OT[o.type];
      const s = summaries.get(o.id);
      const flagged = n.col === 3 ? (n.gapCount ?? 0) : itemGaps(w, findings, o.id).length;
      const chips = [...(s?.chips ?? []).filter((c) => !c.text.startsWith('보완 항목'))];
      if (n.judge) chips.push({ text: `도구 권한 ${RESULT_LABEL[n.judge.result]}`, tone: n.judge.result === 'pass' ? 'ok' : n.judge.result === 'blocked' ? 'bad' : n.judge.result === 'violation' ? 'warn' : 'muted' });
      if (o.type === 'Agent' && !expanded.has(o.id)) {
        const comps = componentsOf(w, o.id);
        const gates = w.out(o.id, 'gatedBy').length;
        chips.push({ text: `구성 ${comps.length} · 결재 ${gates}`, tone: 'muted' });
      }
      const kind = n.col === 0 ? 'person' : n.col === 1 ? 'agent' : n.col === 2 ? 'comp' : 'ctrl';
      let sub = s?.sub;
      if (o.type === 'Person') sub = `${o.props.department ?? ''} · ${w.out(o.id, 'hasRole').map((r) => r.title).join(', ')}`;
      return {
        ...common, kind, title: o.title, typeLabel: t.label, sub, tone: s?.tone, chips, flagged,
        relation: n.relation && n.col === 1 ? n.relation : undefined,
        expanded: o.type === 'Agent' ? expanded.has(o.id) : undefined,
        onRecenter: n.objId !== root ? () => onRoot(o.id) : undefined,
        onToggle: o.type === 'Agent' ? () => { const x = new Set(expanded); if (x.has(o.id)) { x.delete(o.id); lastBand.current = null; } else { x.add(o.id); lastBand.current = o.id; } setExpanded(x); } : undefined,
        hit: !!focus && focus.has(o.id),
      };
    }
  }, [lin, w, findings, summaries, expanded, selKey, path, focus, root]);

  const edges: Edge[] = useMemo(() => lin.edges.map((e) => {
    const on = path.has(e.from) && path.has(e.to);
    // 연결은 회색, 통제 공백 연결만 파선
    const color = e.kind === 'control' ? '#b4bfd0' : '#94a3b8';
    return {
      id: e.key, source: e.from, target: e.to, type: 'smoothstep',
      label: on || e.kind === 'gap' ? e.label : undefined,
      labelStyle: { fontSize: 10.5, fill: '#475569', fontWeight: 600 },
      labelBgStyle: { fill: '#fff', fillOpacity: 0.9 }, labelBgPadding: [3, 1] as [number, number], labelBgBorderRadius: 3,
      style: { stroke: color, strokeWidth: on ? 2.4 : 1.2, strokeDasharray: e.kind === 'gap' ? '5 4' : undefined, opacity: selKey && !on ? 0.35 : 0.8 },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 12, height: 12 },
      pathOptions: { borderRadius: 14 },
    } as Edge;
  }), [lin, path, selKey]);

  // 뿌리가 바뀌면 전체를, Geny 하나를 펼치면 그 Geny 띠(사람 · Geny · 구성 · 통제)를 화면에 맞춘다
  const lastBand = useRef<string | null>(null);
  useEffect(() => {
    // 폭에 맞춘 읽기 좋은 배율로, 펼친 Geny 띠의 위쪽부터 보여 준다. 나머지는 끌거나 축소해서 본다.
    if (mode !== 'lineage') return;
    requestAnimationFrame(() => {
      const box = canvasRef.current?.getBoundingClientRect();
      if (!box) return;
      const zoom = Math.max(0.62, Math.min(1, (box.width - 48) / TOTAL_W));
      const band = lastBand.current;
      const ys = nodes.filter((n) => n.type === 'card' && (band && expanded.has(band) ? lin.nodes.find((x) => x.key === n.id)?.band === band : true)).map((n) => n.position.y);
      const top = ys.length ? Math.min(...ys) : 0;
      setViewport({ x: 24 + Math.max(0, (box.width - 48 - TOTAL_W * zoom) / 2), y: 64 - (top - (band ? 0 : 0)) * zoom, zoom }, { duration: 300 });
    });
  }, [root, expanded, more, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // 목록 보기: 통제 공백 많은 순. 공백은 Geny 마다 한 번만 계산한다(비교 함수 안에서 계산하지 않는다)
  const tableRows = useMemo(() => (table ? agentsFor(w, root).map((x) => ({ ...x, fs: agentGaps(w, findings, x.id) })).sort((x, y) => y.fs.length - x.fs.length) : []), [table, w, findings, root]);

  const crumbs = pathTo(lin, selKey).map((k) => lin.nodes.find((n) => n.key === k)).filter(Boolean) as LNode[];
  const titleOf = (n: LNode) => (n.gaps ? `보완 항목 ${n.gaps.length}` : n.more !== undefined ? '통제' : n.finding ? n.finding.title : w.get(n.objId!)?.title ?? '');
  const runner = lin.person;

  return (
    <div className="ex-main">
      <div className="ex-bar">
        <div className="ex-crumbs">
          <span className="muted sm">경로</span>
          <button data-ui-id="ao-crumb-root" className="crumb-btn root" onClick={() => { setSelKey(null); onSelect(null); if (w.get(root)?.type !== 'Agent') onHubFocus(null); }}>{w.get(root)?.title}</button>
          {mode === 'hub' && hubFocus && hubFocus !== root ? (
            <span><span className="crumb-sep">›</span><button data-ui-id="ao-crumb-focus" className="crumb-btn" onClick={() => onSelect(hubFocus)}>{w.get(hubFocus)?.title}</button></span>
          ) : null}
          {mode === 'lineage' && crumbs.slice(1).map((n) => (
            <span key={n.key}><span className="crumb-sep">›</span><button data-ui-id="ao-crumb-item" className="crumb-btn" onClick={() => { setSelKey(n.key); onSelect(n.objId ?? null); }}>{titleOf(n)}</button></span>
          ))}
        </div>
        <div className="ex-actions">
          {w.get(root)?.type === 'Person' && (host().actions === 'product'
            ? <button type="button" data-ui-id="ao-explore-root-screen" className="btn-text" title="이 사용자를 다루는 제품 관리 화면을 엽니다" onClick={() => mg.open?.({ focus: root })}>관리 화면에서 열기</button>
            : <button type="button" data-ui-id="ao-explore-root-screen" className="btn-text" onClick={() => { window.location.hash = deskHash(root); }}>사용자별 관리</button>)}
          {mode === 'lineage' && <button data-ui-id="ao-lineage-expand" className="btn-text" onClick={() => { lastBand.current = null; setExpanded(new Set(lin.agents)); }}>모두 펼치기</button>}
          {mode === 'lineage' && <button data-ui-id="ao-lineage-collapse" className="btn-text" onClick={() => { lastBand.current = null; setExpanded(new Set()); }}>모두 접기</button>}
          <div className="seg small">
            <button data-ui-id="ao-explore-mode-hub" className={mode === 'hub' ? 'on' : ''} onClick={() => setMode('hub')}>관계도</button>
            <button data-ui-id="ao-explore-mode-lineage" className={mode === 'lineage' ? 'on' : ''} onClick={() => { if (hubFocus) { setExpanded(new Set([hubFocus])); lastBand.current = hubFocus; setSelKey(`A:${hubFocus}`); } setMode('lineage'); }}>계보</button>
            <button data-ui-id="ao-explore-mode-table" className={mode === 'table' ? 'on' : ''} onClick={() => setMode('table')}>목록</button>
          </div>
        </div>
      </div>
      {/* 모아 보기는 서랍이 그림 위에 덮이고(고른 카드를 옆으로 옮겨 보임), 계보 · 표는 서랍이 자리를 차지해 그림을 밀어낸다 */}
      <div className={mode === 'hub' ? 'ex-stage' : 'ex-stage side'}>
      {mode === 'hub' ? (
        <div className="ex-canvas">
          <HubView ont={ont} root={root} focus={hubFocus} onFocus={onHubFocus} selected={selected} onSelect={onSelect} onRoot={onRoot} />
        </div>
      ) : !table ? (
        <div className="ex-canvas" ref={canvasRef}>
          <ReactFlow<CardNode>
            ariaLabelConfig={FLOW_LABELS}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodeClick={(_, n) => { if ((n.type as string) === 'head') return; const ln = lin.nodes.find((x) => x.key === n.id); if (ln?.more !== undefined) { (n.data as Card).onToggle?.(); return; } setSelKey(n.id); onSelect(ln?.objId ?? null); }}
            zoomOnDoubleClick={false}
            onNodeDoubleClick={(_, n) => { const ln = lin.nodes.find((x) => x.key === n.id); if (ln?.objId) onRoot(ln.objId); }}
            onPaneClick={() => { setSelKey(null); onSelect(null); }}
            nodesConnectable={false}
            elementsSelectable={false}
            minZoom={0.15}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#e4e7ec" />
            <Controls showInteractive={false} position="bottom-right" fitViewOptions={{ padding: 0.08, duration: 300 }} />
          </ReactFlow>
          <div className="ex-tip">클릭: 상세 · 더블클릭: 중심 이동 · 휠: 확대 축소</div>
        </div>
      ) : (
        <div className="ex-table card">
          <table className="table">
            <thead><tr><th>에이전트</th><th>모델</th><th>관계</th><th>배포</th><th>위험</th><th>결재 대상 행위</th><th>도구 권한{runner ? `(${w.get(runner)?.title} 기준)` : '(소유자 기준)'}</th><th>적용 통제 정책</th><th>보완 항목</th></tr></thead>
            <tbody>
              {tableRows.map(({ id, relation, fs }) => {
                const a = w.get(id)!;
                const gates = w.out(id, 'gatedBy');
                const req = gates.filter((g) => g.props.exists !== false && g.props.required).length;
                const who = runner ?? w.in(id, 'owns')[0]?.id ?? null;
                const js = componentsOf(w, id).filter((c) => c.obj.type === 'ToolBundle').map((c) => judge(w, who, id, c.obj.id));
                const cnt = (r: string) => js.filter((j) => j.result === r).length;
                const model = modelOf(w, id);
                return (
                  <tr data-ui-id="ao-explore-row" key={id} className="clickable" onClick={() => onSelect(id)}>
                    <td><b>{a.title}</b>{local.has(id) ? <> <span className="chip chip-info">로컬 변경</span></> : null}<div className="muted sm">{[agentKind(a), w.in(id, 'owns')[0]?.title].filter(Boolean).join(' · ')}</div></td>
                    <td className="sm">{model ? <>{String(model.props.modelId ?? model.title)}{model.props.network === 'external' ? <> <span className="chip chip-warn">외부</span></> : null}</> : '-'}</td>
                    <td className="sm">{relation || '-'}</td>
                    <td className="sm">{fmtValue('Agent', 'stage', a.props.stage)}</td>
                    <td className="sm">{fmtValue('Agent', 'riskGrade', a.props.riskGrade)}</td>
                    <td className="sm">필수 {req} · 안 함 {gates.length - req}</td>
                    <td className="sm">{js.length ? (js[0].result === 'off' ? '판정 안 함' : `통과 ${cnt('pass')} · 위반 ${cnt('violation')} · 막힘 ${cnt('blocked')}`) : '-'}</td>
                    <td className="sm">{w.in(id, 'appliesTo').map((p) => p.title).join(', ') || '-'}</td>
                    <td>{fs.length ? fs.length : <span className="muted">-</span>}<div className="muted sm">{fs.slice(0, 2).map((f) => f.title).join(' · ')}</div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      </div>
    </div>
  );
}

export function Explorer(props: Props) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}

/** 왼쪽 목록: 사람 · 에이전트 · 통제 · 모델 중 하나를 뿌리로 고른다. 처음 탭은 지금 뿌리의 타입을 따른다. 에이전트는 종류별로 묶는다. */
export function RootList({ ont, root, onRoot, onCollapse }: { ont: Ontology; root: string; onRoot: (id: string) => void; onCollapse?: () => void }) {
  const { world: w, findings } = ont;
  const [tab, setTab] = useState<'person' | 'agent' | 'control' | 'model'>(() => {
    const t = w.get(root)?.type;
    return !t || t === 'Person' ? 'person' : t === 'Agent' ? 'agent' : t === 'LlmModel' ? 'model' : 'control';
  });
  const [q, setQ] = useState('');
  const match = (s: string) => !q.trim() || s.toLowerCase().includes(q.trim().toLowerCase());
  // 에이전트 공백은 구성 포함(모아 보기 · 상세 · 표와 같은 수)
  const gapsOfAgents = (ids: string[]) => new Set(ids.flatMap((a) => agentGaps(w, findings, a).map((f) => f.id))).size;
  const people = w.ofType('Person').filter((p) => match(p.title + (p.props.department ?? '')));
  // 부서가 없는 데이터(실데이터)는 에이전트를 실행할 수 있는 사람과 그렇지 않은 사람으로 나눈다
  const grp = (p: (typeof people)[number]) => (p.props.department ? String(p.props.department) : agentsFor(w, p.id).length ? '에이전트 실행 가능 사용자' : '결재 · 역할만 연결된 사용자');
  const depts = [...new Set(people.map(grp))].sort((a, b) => (a.startsWith('결재') ? 1 : 0) - (b.startsWith('결재') ? 1 : 0));
  const p0 = (p: { id: string }) => (w.ofType('Person').length > 30 ? agentsFor(w, p.id).length : 0);
  const agents = w.ofType('Agent').filter((a) => match(a.title + agentKind(a)));
  const kinds = kindCounts(agents);
  // 통제: 스키마 분류가 「통제」 인 종류 전부(설치가 가진 설정 · 권한까지 숨기지 않는다)
  const controls = w.objects.filter((o) => OT[o.type]?.group === 'control' && match(o.title));
  // 모델: 사용 에이전트 많은 순. 통제 공백은 그 모델이 기준인 것
  const models = tab === 'model' ? w.ofType('LlmModel').filter((m) => match(m.title)).map((m) => ({ m, users: w.in(m.id, 'uses').length, gaps: findings.filter((f) => f.anchor === m.id).length })).sort((a, b) => b.users - a.users) : [];
  return (
    <aside className="ex-left">
      {onCollapse ? <button data-ui-id="ao-explore-fold" className="ex-fold" onClick={onCollapse} title="목록 접기">‹ 목록 접기</button> : null}
      <div className="seg small full">
        <button data-ui-id="ao-root-tab-person" className={tab === 'person' ? 'on' : ''} onClick={() => setTab('person')}>사용자</button>
        <button data-ui-id="ao-root-tab-agent" className={tab === 'agent' ? 'on' : ''} onClick={() => setTab('agent')}>에이전트</button>
        <button data-ui-id="ao-root-tab-control" className={tab === 'control' ? 'on' : ''} onClick={() => setTab('control')}>통제</button>
        <button data-ui-id="ao-root-tab-model" className={tab === 'model' ? 'on' : ''} onClick={() => setTab('model')}>모델</button>
      </div>
      <input data-ui-id="ao-root-search" className="search full" placeholder="이름 검색" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="ex-list">
        {tab === 'person' && depts.map((d) => (
          <div key={d}>
            <div className="ex-group">{d}</div>
            {people.filter((p) => grp(p) === d).sort((a, b) => (p0(b) - p0(a))).map((p) => {
              const ag = agentsFor(w, p.id).map((x) => x.id);
              const own = w.out(p.id, 'owns').filter((x) => x.type === 'Agent').length;
              const g = gapsOfAgents(ag);
              return (
                <button data-ui-id="ao-root-item" key={p.id} className={`ex-item ${root === p.id ? 'on' : ''}`} onClick={() => onRoot(p.id)}>
                  <span className="ex-item-title">{p.title}{p.props.isSuperuser ? <span className="muted sm"> · 슈퍼유저</span> : null}</span>
                  <span className="ex-item-sub">{w.out(p.id, 'hasRole').map((r) => r.title).join(', ')}</span>
                  <span className="ex-item-meta">에이전트 {ag.length}{own ? ` (소유 ${own})` : ''}{g ? ` · 보완 항목 ${g}` : null}</span>
                </button>
              );
            })}
          </div>
        ))}
        {tab === 'agent' && kinds.map(([k, n]) => (
          <div key={k}>
            <div className="ex-group">{k} {n}</div>
            {agents.filter((a) => agentKind(a) === k).map((a) => {
              const g = gapsOfAgents([a.id]);
              return (
                <button data-ui-id="ao-root-item" key={a.id} className={`ex-item ${root === a.id ? 'on' : ''}`} onClick={() => onRoot(a.id)}>
                  <span className="ex-item-title">{a.title}</span>
                  <span className="ex-item-sub">{w.in(a.id, 'owns')[0]?.title} · {fmtValue('Agent', 'stage', a.props.stage)} · 실행 가능 사용자 {runners(w, a.id).length}</span>
                  {g ? <span className="ex-item-meta">보완 항목 {g}</span> : null}
                </button>
              );
            })}
          </div>
        ))}
        {tab === 'control' && controls.map((c) => {
          const s = ont.summaries.get(c.id);
          return (
            <button data-ui-id="ao-root-item" key={c.id} className={`ex-item ${root === c.id ? 'on' : ''}`} onClick={() => onRoot(c.id)}>
              <span className="ex-item-title">{c.title} <span className="muted sm">{OT[c.type].label}</span></span>
              <span className={`ex-item-sub tone-${s?.tone ?? 'none'}`}>{s?.sub}</span>
              <span className="ex-item-meta">대상 에이전트 {agentsFor(w, c.id).length}</span>
            </button>
          );
        })}
        {tab === 'model' && models.map(({ m, users, gaps }) => (
          <button data-ui-id="ao-root-item" key={m.id} className={`ex-item ${root === m.id ? 'on' : ''}`} onClick={() => onRoot(m.id)}>
            <span className="ex-item-title">{m.title}</span>
            <span className="ex-item-sub">{[fmtValue(m.type, 'network', m.props.network), fmtValue(m.type, 'catalog', m.props.catalog)].filter((x) => x !== '-').join(' · ')}</span>
            <span className="ex-item-meta">에이전트 {users}{gaps ? ` · 보완 항목 ${gaps}` : null}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}
