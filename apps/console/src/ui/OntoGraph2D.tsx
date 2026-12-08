// 온톨로지 그래프 2D: 캔버스 + d3 힘 배치. 그룹(사용자 · 조직, 에이전트, 데이터 · 모델, 도구 · 자원, 통제, 로그)마다 군집으로 모이고,
// 군집은 옅은 외곽과 이름으로 묶인다. 자리를 잡으면 멈추고, 큰 타입은 묶음으로 접혔다가 누르면 펼쳐진다.
// 고르면 그 항목과 1홉만 남고 나머지는 흐려진다. 통제 공백은 빨간 점선, 공백이 걸린 항목은 빨간 고리.

import { useEffect, useMemo, useRef } from 'react';
import ForceGraph from 'force-graph';
import { LINK_COLOR, type Group } from '../model/schema';
import { GROUP_COLOR, GROUP_LABEL, clusterCenters, type VLink, type VNode } from './graphData';

type N = VNode & { x?: number; y?: number; vx?: number; vy?: number; fx?: number; fy?: number };
type L = Omit<VLink, 'source' | 'target'> & { source: string | N; target: string | N };

export interface Graph2DProps {
  nodes: VNode[];
  links: VLink[];
  selected: string | null;
  focus: Set<string> | null;
  focusLinks: Set<string> | null;
  onSelect: (id: string | null) => void;
  onBundle: (type: string) => void;
  layoutKey: string;
}

const idOf = (x: string | N) => (typeof x === 'string' ? x : x.id);
const FONT = "'Pretendard Variable', Pretendard, sans-serif";
// 강조된 항목 · 연결이 이보다 많으면 이름표를 붙이지 않는다(관리 질문 · 검색 답이 수백 개를 강조하면 글자가 화면을 덮는다)
const LABEL_MAX = 40;

function hull(points: [number, number][]): [number, number][] {
  if (points.length < 3) return points;
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const pt of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop(); lower.push(pt); }
  const upper: [number, number][] = [];
  for (const pt of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop(); upper.push(pt); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

const radius = (n: N) => (n.bundle ? 9 + Math.min(8, n.bundle.count * 0.5) : n.agent ? 8.5 : 4.5 + Math.min(4, n.degree * 0.35));

export default function OntoGraph2D({ nodes, links, selected, focus, focusLinks, onSelect, onBundle, layoutKey }: Graph2DProps) {
  const el = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraph<N, L> | null>(null);
  const hover = useRef<string | null>(null);
  // 에이전트가 많으면(실데이터) 이름표는 가까이 볼 때만: 늘 켜 두면 서로 덮어 못 읽는다
  const manyAgents = useRef(false);
  const state = useRef({ selected, focus, focusLinks });
  state.current = { selected, focus, focusLinks };
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const fitted = useRef('');

  const neighborsOf = (id: string | null) => {
    if (!id) return null;
    const s = new Set<string>([id]);
    links.forEach((l) => {
      const a = l.source as string;
      const b = l.target as string;
      if (a === id) s.add(b);
      if (b === id) s.add(a);
    });
    return s;
  };
  const nbr = useMemo(() => neighborsOf(selected), [selected, links]); // eslint-disable-line react-hooks/exhaustive-deps
  const nbrRef = useRef(nbr);
  nbrRef.current = nbr;

  // 한 번 만든다
  useEffect(() => {
    if (!el.current) return;
    const g = new ForceGraph<N, L>(el.current)
      .backgroundColor('rgba(0,0,0,0)')
      .nodeId('id')
      .nodeRelSize(1)
      .nodeVal((n) => radius(n) ** 2)
      .linkCurvature((l) => (l.group === 'gap' ? 0.25 : 0.12))
      .linkDirectionalArrowLength((l) => (l.group === 'gap' ? 0 : 3.2))
      .linkDirectionalArrowRelPos(0.92)
      // 자리 잡기: 앞의 100번은 그리지 않고 계산만 하고, 그리면서 도는 것은 160번 또는 4.5초까지(고해상도 화면에서 오래 돌지 않게)
      .warmupTicks(100)
      .cooldownTicks(160)
      .cooldownTime(4500)
      .d3AlphaDecay(0.03)
      .d3VelocityDecay(0.32)
      .minZoom(0.3)
      .maxZoom(6)
      .enableNodeDrag(true)
      .onNodeClick((n) => {
        if (n.bundle) { onBundleRef.current(n.type); return; }
        onSelectRef.current(state.current.selected === n.id ? null : n.id);
      })
      .onBackgroundClick(() => onSelectRef.current(null))
      .onNodeHover((n) => { hover.current = n ? n.id : null; if (el.current) el.current.style.cursor = n ? 'pointer' : 'grab'; redraw(); })
      .onNodeDragEnd((n) => { n.fx = n.x; n.fy = n.y; })
      .onEngineStop(() => {
        g.graphData().nodes.forEach((n) => { if (n.x !== undefined && n.y !== undefined) positions.current.set(n.id, { x: n.x, y: n.y }); });
        if (fitted.current !== keyRef.current) { fitted.current = keyRef.current; g.zoomToFit(500, 40); }
      });

    // 군집 힘: 같은 그룹은 데이터가 정한 중심으로 모인다
    const centers = clusterCenters(360);
    g.d3Force('cluster', ((alpha: number) => {
      g.graphData().nodes.forEach((n) => {
        const c = centers[n.group];
        n.vx = (n.vx ?? 0) + (c.x - (n.x ?? 0)) * 0.1 * alpha;
        n.vy = (n.vy ?? 0) + (c.y - (n.y ?? 0)) * 0.1 * alpha;
      });
    }) as never);
    (g.d3Force('charge') as unknown as { strength: (v: number) => void })?.strength(-70);
    (g.d3Force('link') as unknown as { distance: (f: (l: L) => number) => void })?.distance((l) => (l.group === 'structure' ? 34 : l.group === 'gap' ? 140 : 60));
    (g.d3Force('link') as unknown as { strength: (f: (l: L) => number) => void })?.strength((l) => { const s = l.source as N; const t = l.target as N; if (l.group === 'gap' || l.quiet) return 0; return s.group === t.group ? 0.4 : 0.06; });

    // 군집 외곽과 이름
    g.onRenderFramePre((ctx, scale) => {
      const by = new Map<Group, [number, number][]>();
      g.graphData().nodes.forEach((n) => {
        if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) return;
        if (!by.has(n.group)) by.set(n.group, []);
        const r = radius(n) + 14;
        by.get(n.group)!.push([n.x! - r, n.y!], [n.x! + r, n.y!], [n.x!, n.y! - r], [n.x!, n.y! + r]);
      });
      by.forEach((pts, grp) => {
        const h = hull(pts);
        if (h.length < 3) return;
        const col = GROUP_COLOR[grp];
        ctx.save();
        ctx.beginPath();
        h.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.lineJoin = 'round';
        ctx.fillStyle = col + '12';
        ctx.strokeStyle = col + '14';
        ctx.lineWidth = 24;
        ctx.stroke();
        ctx.fill();
        ctx.setLineDash([6 / scale, 5 / scale]);
        ctx.lineWidth = 1.2 / scale;
        ctx.strokeStyle = col + '88';
        ctx.stroke();
        const top = h.reduce((a, b) => (b[1] < a[1] ? b : a));
        const cx = h.reduce((s, p) => s + p[0], 0) / h.length;
        ctx.setLineDash([]);
        ctx.font = `700 ${13 / Math.max(0.6, Math.min(scale, 1.6))}px ${FONT}`;
        ctx.fillStyle = col;
        ctx.textAlign = 'center';
        ctx.fillText(`${GROUP_LABEL[grp]} ${g.graphData().nodes.filter((n) => n.group === grp).reduce((s, n) => s + (n.bundle ? n.bundle.count : 1), 0)}`, cx, top[1] - 10);
        ctx.restore();
      });
    });

    g.nodeCanvasObject((n, ctx, scale) => drawNode(n, ctx, scale));
    g.nodePointerAreaPaint((n, color, ctx) => { if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) return; ctx.fillStyle = color; ctx.beginPath(); ctx.arc(n.x!, n.y!, radius(n) + 3, 0, Math.PI * 2); ctx.fill(); });
    g.linkColor((l) => linkColor(l));
    g.linkWidth((l) => linkWidth(l));
    g.linkLineDash((l) => (l.group === 'gap' ? [5, 4] : l.quiet ? [2, 3] : null));
    g.linkVisibility((l) => linkVisible(l));
    g.linkDirectionalArrowColor((l) => linkColor(l));
    g.linkCanvasObjectMode(() => 'after');
    g.linkCanvasObject((l, ctx, scale) => drawLinkLabel(l, ctx, scale));
    g.nodeLabel((n) => `<div class="fg-tip"><b>${esc(n.label)}</b><div>${esc(n.bundle ? `${n.bundle.count}개 · 클릭: 펼치기` : `${n.typeLabel}${n.sub ? ' · ' + n.sub : ''}`)}</div>${n.flagged ? `<div class="fg-tip-bad">보완 항목 ${n.flagged}</div>` : ''}</div>`);
    fg.current = g;

    const ro = new ResizeObserver(() => { if (el.current) g.width(el.current.clientWidth).height(el.current.clientHeight); });
    ro.observe(el.current);
    return () => { ro.disconnect(); g._destructor?.(); fg.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onBundleRef = useRef(onBundle);
  onBundleRef.current = onBundle;
  const keyRef = useRef(layoutKey);
  keyRef.current = layoutKey;

  // 데이터가 바뀌면 있던 자리에서 출발한다(필터를 바꿔도 화면이 튀지 않게)
  useEffect(() => {
    const g = fg.current;
    if (!g) return;
    const ns: N[] = nodes.map((n) => {
      const p = positions.current.get(n.id) ?? (n.bundle ? undefined : positions.current.get(`B:${n.type}`));
      return p ? { ...n, x: p.x + (Math.random() - 0.5) * 6, y: p.y + (Math.random() - 0.5) * 6 } : { ...n };
    });
    manyAgents.current = ns.filter((n) => n.agent).length > 15;
    g.graphData({ nodes: ns, links: links.map((l) => ({ ...l })) });
  }, [nodes, links]);

  const redraw = () => { const g = fg.current; if (g) g.nodeCanvasObject(g.nodeCanvasObject()); };
  useEffect(() => { redraw(); }, [selected, focus, focusLinks, nbr]); // eslint-disable-line react-hooks/exhaustive-deps

  // 그림 함수(상태는 ref 로 읽는다)
  function activeSet() {
    const h = hover.current;
    if (nbrRef.current) return nbrRef.current;
    if (h) return neighborsOf(h);
    return state.current.focus;
  }
  function linkActive(l: L) {
    const a = idOf(l.source);
    const b = idOf(l.target);
    const sel = state.current.selected ?? hover.current;
    if (sel) return a === sel || b === sel;
    if (state.current.focusLinks) return l.members.some((m) => state.current.focusLinks!.has(m));
    return false;
  }
  function linkVisible(l: L) {
    if (l.quiet) return linkActive(l);
    if (l.group === 'gap') return linkActive(l);
    return true;
  }
  // 관리 질문 · 검색 답이 연결을 많이 강조한 경우 선을 옅고 가늘게 그린다(빨간 선이 그래프를 덮지 않게)
  function crowded() {
    return !(state.current.selected ?? hover.current) && (state.current.focusLinks?.size ?? 0) > LABEL_MAX;
  }
  function linkColor(l: L) {
    const act = linkActive(l);
    const any = !!(state.current.selected ?? hover.current ?? state.current.focus);
    const base = LINK_COLOR[l.group];
    if (act) return crowded() ? base + '33' : base;
    return base + (any ? '14' : '55');
  }
  function linkWidth(l: L) {
    return (linkActive(l) && !crowded() ? 1.8 : 0.7) + Math.min(2, (l.weight - 1) * 0.3);
  }
  // 연결 이름: 여러 건이 합쳐진 연결은 건수로(통제 공백은 「통제 공백 n건」), 긴 이름은 줄인다
  function linkText(l: L) {
    const first = l.label.split(' · ')[0];
    const text = l.weight > 1 ? (l.group === 'gap' ? `보완 항목 ${l.weight}건` : `${first} 외 ${l.weight - 1}건`) : first;
    return text.length > 20 ? text.slice(0, 19) + '…' : text;
  }
  function drawLinkLabel(l: L, ctx: CanvasRenderingContext2D, scale: number) {
    if (!linkActive(l)) return;
    if (crowded()) return;
    const s = l.source as N;
    const t = l.target as N;
    if (!Number.isFinite(s.x) || !Number.isFinite(t.x) || !Number.isFinite(s.y) || !Number.isFinite(t.y)) return;
    const mx = (s.x! + t.x!) / 2;
    const my = (s.y! + t.y!) / 2;
    const fs = 10 / Math.max(0.8, scale);
    ctx.font = `600 ${fs}px ${FONT}`;
    const w = ctx.measureText(linkText(l)).width;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillRect(mx - w / 2 - 3, my - fs * 0.7, w + 6, fs * 1.4);
    ctx.fillStyle = l.group === 'gap' ? '#b63030' : '#40444d';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(linkText(l), mx, my);
  }
  function drawNode(n: N, ctx: CanvasRenderingContext2D, scale: number) {
    // 자리를 잡기 전 첫 프레임에는 좌표가 없다
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) return;
    const act = activeSet();
    const dim = act ? !act.has(n.id) && !(n.bundle && n.bundle.members.some((m) => act.has(m))) : false;
    const picked = state.current.selected === n.id;
    const r = radius(n);
    const x = n.x!;
    const y = n.y!;
    ctx.save();
    ctx.globalAlpha = dim ? 0.12 : 1;
    // 빛
    if (!dim) {
      const glow = ctx.createRadialGradient(x, y, r * 0.4, x, y, r * (picked ? 3.4 : 2.4));
      glow.addColorStop(0, n.color + (picked ? 'aa' : '55'));
      glow.addColorStop(1, n.color + '00');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, r * (picked ? 3.4 : 2.4), 0, Math.PI * 2);
      ctx.fill();
    }
    // 몸통
    const body = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
    body.addColorStop(0, '#ffffff');
    body.addColorStop(0.25, n.color);
    body.addColorStop(1, shade(n.color, -0.25));
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = (picked ? 2.4 : 1.2) / Math.max(0.7, scale * 0.6);
    ctx.strokeStyle = picked ? '#111827' : '#ffffff';
    ctx.stroke();
    if (n.bundle) {
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = n.color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(x, y, r + 3.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#fff';
      ctx.font = `800 ${Math.max(5, r * 0.8)}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(n.bundle.count), x, y + 0.5);
    }
    // 통제 공백 고리
    if (n.flagged && !dim) {
      ctx.strokeStyle = '#e43c3c';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, y, r + (n.bundle ? 6.5 : 3), -Math.PI / 2, -Math.PI / 2 + Math.min(Math.PI * 2, (Math.PI * 2 * n.flagged) / 8));
      ctx.stroke();
    }
    // 이름표: 에이전트 · 묶음 · 고른 것과 이웃은 늘, 나머지는 가까이 볼 때
    const showLabel = !dim && ((n.agent && (!manyAgents.current || scale > 1.5)) || n.bundle || picked || (act && act.size <= LABEL_MAX && act.has(n.id)) || scale > 2.2);
    if (showLabel) {
      const fs = (n.agent || n.bundle ? 11.5 : 10) / Math.max(0.75, Math.min(scale, 2.2));
      ctx.font = `${n.agent || n.bundle ? 700 : 500} ${fs}px ${FONT}`;
      const text = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label;
      const w = ctx.measureText(text).width;
      const ty = y + r + fs * 0.9 + 2;
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.beginPath();
      roundRect(ctx, x - w / 2 - 4, ty - fs * 0.7, w + 8, fs * 1.4, fs * 0.5);
      ctx.fill();
      ctx.fillStyle = n.agent ? '#1d3fb0' : '#1d1f23';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, ty);
    }
    ctx.restore();
  }

  const zoomBy = (k: number) => { const g = fg.current; if (g) g.zoom(Math.max(0.3, Math.min(6, g.zoom() * k)), 250); };
  return (
    <>
      <div ref={el} className="fg-wrap" />
      <div className="zoom-ctl">
        <button data-ui-id="ao-zoom-in" title="확대" onClick={() => zoomBy(1.4)}>+</button>
        <button data-ui-id="ao-zoom-out" title="축소" onClick={() => zoomBy(1 / 1.4)}>−</button>
        <button data-ui-id="ao-zoom-fit" title="전체 맞춤" onClick={() => fg.current?.zoomToFit(400, 40)}>⤢</button>
      </div>
    </>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function shade(hex: string, amt: number) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v + 255 * amt)));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
