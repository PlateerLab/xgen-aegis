// 온톨로지 그래프: React Flow 위에 열 배치. 항목을 누르면 그 항목과 1홉만 남고 나머지는 흐려지며 선에 관계 이름이 붙는다.
// 「결재자 · 적용 · 설정 · 기록」 같은 조용한 선은 항목을 고를 때만 보인다. 통제 공백은 빨간 점선이다.

import { FLOW_LABELS } from './flowLabels';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { LINK_COLOR, type LinkGroup } from '../model/schema';
import type { Tone } from '../model/describe';
import { COL_LABELS, colOf, layout, textWidth } from './layout';

export type GNode = {
  id: string;
  type: string;
  title: string;
  sub?: string;
  tone?: Tone;
  chips?: { text: string; tone: Tone }[];
  flagged?: number;
  card?: boolean;
  badge: string;
  color: string;
  typeLabel: string;
};

export interface GEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  group: LinkGroup;
  quiet?: boolean;
}

type NData = GNode & { dim: boolean; picked: boolean; hit: boolean; header?: string };
type FNode = Node<NData>;

const CARD_W = 236;
const CARD_H = 74;
const PILL_H = 40;

const sizeOf = (n: GNode) => {
  if (n.card) return { w: CARD_W, h: CARD_H };
  const w = Math.max(textWidth(n.title, 12.5), textWidth(n.sub ?? '', 11)) + 56;
  return { w: Math.min(250, Math.max(140, Math.ceil(w))), h: PILL_H };
};

const Handles = () => (
  <>
    <Handle id="t" type="target" position={Position.Left} className="h-hidden" />
    <Handle id="s" type="source" position={Position.Right} className="h-hidden" />
    <Handle id="tr" type="target" position={Position.Right} className="h-hidden" />
  </>
);

const AgentCard = memo(({ data }: NodeProps<FNode>) => (
  <div className={`g-card ${data.dim ? 'is-dim' : ''} ${data.picked ? 'is-picked' : data.hit ? 'is-hit' : ''}`} style={{ width: CARD_W, borderLeftColor: data.color }}>
    <div className="g-card-top">
      <span className="g-type">{data.typeLabel}</span>
      {data.flagged ? <span className="g-flag" title="보완 항목">{data.flagged}</span> : null}
    </div>
    <div className="g-card-title" title={data.title}>{data.title}</div>
    <div className="g-card-chips">
      {data.sub ? <span className="g-owner">{data.sub}</span> : null}
      {data.chips?.filter((c) => !c.text.startsWith('보완 항목')).map((c) => (
        <span key={c.text} className={`chip chip-${c.tone}`}>{c.text}</span>
      ))}
    </div>
    <Handles />
  </div>
));

const Pill = memo(({ data, width }: NodeProps<FNode>) => (
  <div className={`g-pill ${data.dim ? 'is-dim' : ''} ${data.picked ? 'is-picked' : data.hit ? 'is-hit' : ''}`} style={{ width }}>
    <span className="g-badge" style={{ background: data.color }}>{data.badge}</span>
    <span className="g-pill-text">
      <span className="g-pill-title" title={data.title}>{data.title}</span>
      {data.sub ? <span className={`g-pill-sub tone-${data.tone ?? 'none'}`} title={data.sub}>{data.sub}</span> : null}
    </span>
    {data.flagged ? <span className="g-flag" title="보완 항목">{data.flagged}</span> : null}
    <Handles />
  </div>
));

const Header = memo(({ data }: NodeProps<FNode>) => <div className="g-header">{data.header}</div>);

const nodeTypes = { card: AgentCard, pill: Pill, header: Header };

export interface GraphProps {
  nodes: GNode[];
  edges: GEdge[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** 관리 질문 등으로 강조할 항목. 있으면 나머지가 흐려진다. */
  focus?: Set<string> | null;
  focusEdges?: Set<string> | null;
  layoutKey: string;
}

function GraphInner({ nodes, edges, selected, onSelect, focus, focusEdges, layoutKey }: GraphProps) {
  const [hover, setHover] = useState<string | null>(null);
  const active = selected ?? hover;
  const { fitView } = useReactFlow();

  const placed = useMemo(() => {
    const ln = nodes.map((n) => ({ id: n.id, type: n.type, ...sizeOf(n) }));
    return { ...layout(ln, edges.filter((e) => !e.quiet && e.group !== 'gap').map((e) => ({ from: e.from, to: e.to }))), sizes: new Map(ln.map((n) => [n.id, n])) };
  }, [nodes, edges]);

  const neighbors = useMemo(() => {
    if (!active) return null;
    const s = new Set<string>([active]);
    edges.forEach((e) => {
      if (e.from === active) s.add(e.to);
      if (e.to === active) s.add(e.from);
    });
    return s;
  }, [active, edges]);

  const computed: FNode[] = useMemo(() => {
    const top = Math.min(...[...placed.pos.values()].map((p) => p.y), 0);
    const headers: FNode[] = [];
    const cols = new Set([...placed.pos.values()].map((p) => p.col));
    cols.forEach((c) => {
      const label = COL_LABELS[c] ?? '';
      headers.push({
        id: `__h${c}`, type: 'header', position: { x: placed.colX[c], y: top - 50 }, draggable: false, selectable: false,
        data: { id: '', type: '', title: '', badge: '', color: '', typeLabel: '', dim: false, picked: false, hit: false, header: label },
        style: { width: placed.colW[c] },
      });
    });
    return [
      ...headers,
      ...nodes.map((n) => {
        const p = placed.pos.get(n.id)!;
        const sz = placed.sizes.get(n.id)!;
        const inFocus = focus ? focus.has(n.id) : true;
        const dim = neighbors ? !neighbors.has(n.id) : !inFocus;
        return {
          id: n.id,
          type: n.card ? 'card' : 'pill',
          position: { x: p.x, y: p.y },
          width: sz.w,
          height: sz.h,
          data: { ...n, dim, picked: n.id === selected, hit: !!focus && focus.has(n.id) && !neighbors },
        } as FNode;
      }),
    ];
  }, [nodes, placed, neighbors, focus, selected]);

  const [rfNodes, setNodes, onNodesChange] = useNodesState<FNode>([]);
  const lastLayout = useRef<string>('');
  useEffect(() => {
    const key = layoutKey + '|' + nodes.length;
    const reset = key !== lastLayout.current;
    lastLayout.current = key;
    setNodes((prev) => {
      if (reset) return computed;
      const prevPos = new Map(prev.map((n) => [n.id, n.position]));
      return computed.map((n) => ({ ...n, position: prevPos.get(n.id) ?? n.position }));
    });
    if (reset) requestAnimationFrame(() => fitView({ padding: 0.03, duration: 0 }));
  }, [computed, layoutKey, nodes.length, setNodes, fitView]);

  const rfEdges: Edge[] = useMemo(() => {
    const col = new Map(nodes.map((n) => [n.id, colOf(n.type)]));
    return edges
      .filter((e) => col.has(e.from) && col.has(e.to))
      .filter((e) => {
        const incident = !!active && (e.from === active || e.to === active);
        if (e.quiet) return incident;
        // 통제 공백 선은 관리 질문을 고르거나 항목을 눌렀을 때만 보인다
        if (e.group === 'gap') return incident || (!!focusEdges && focusEdges.has(e.id));
        return true;
      })
      .map((e) => {
        const cf = col.get(e.from)!;
        const ct = col.get(e.to)!;
        const incident = active ? e.from === active || e.to === active : false;
        const inFocus = focusEdges ? focusEdges.has(e.id) : false;
        const color = LINK_COLOR[e.group];
        const reversed = cf > ct;
        const same = cf === ct;
        const opacity = active ? (incident ? 1 : 0.06) : focusEdges ? (inFocus ? 1 : 0.08) : 0.42;
        const marker = { type: MarkerType.ArrowClosed, color, width: 14, height: 14 };
        return {
          id: e.id,
          source: reversed ? e.to : e.from,
          target: reversed ? e.from : e.to,
          sourceHandle: 's',
          targetHandle: same ? 'tr' : 't',
          label: incident || (inFocus && e.group === 'gap' && (focusEdges?.size ?? 0) <= 8) ? e.label : undefined,
          labelStyle: { fontSize: 11, fill: e.group === 'gap' ? '#b63030' : '#40444d', fontWeight: 600 },
          labelBgStyle: { fill: '#ffffff', fillOpacity: 0.92 },
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 4,
          style: {
            stroke: color,
            strokeWidth: incident || inFocus ? 2 : e.group === 'gap' ? 1.6 : 1.1,
            strokeDasharray: e.group === 'gap' ? '6 4' : e.quiet ? '2 3' : undefined,
            opacity,
          },
          markerEnd: reversed ? undefined : marker,
          markerStart: reversed ? marker : undefined,
          zIndex: incident || inFocus ? 10 : 0,
        } as Edge;
      });
  }, [edges, nodes, active, focusEdges]);

  return (
    <ReactFlow<FNode>
      ariaLabelConfig={FLOW_LABELS}
      nodes={rfNodes}
      edges={rfEdges}
      nodeTypes={nodeTypes}
      onNodesChange={onNodesChange}
      onNodeClick={(_, n) => n.type !== 'header' && onSelect(n.id === selected ? null : n.id)}
      onPaneClick={() => onSelect(null)}
      onNodeMouseEnter={(_, n) => n.type !== 'header' && setHover(n.id)}
      onNodeMouseLeave={() => setHover(null)}
      minZoom={0.15}
      maxZoom={1.8}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      elementsSelectable={false}
      fitView
    >
      <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#e4e7ec" />
      <Controls showInteractive={false} position="bottom-left" />
    </ReactFlow>
  );
}

export function Graph(props: GraphProps) {
  return (
    <ReactFlowProvider>
      <GraphInner {...props} />
    </ReactFlowProvider>
  );
}
