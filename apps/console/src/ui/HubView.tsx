// 가운데 모아 보기(사람별 탐색의 기본 보기). 자리는 hubLayout.ts 가 정하고, 여기서는 카드 모양 · 선 · 누르기만 맡는다.
// 사람 · 통제 · 모델을 고르면 가운데에 그 점, 둘레에 Geny. Geny 를 누르면 그 Geny 가 가운데로 오고 왼쪽에 구성, 오른쪽에 통제, 아래에 공백.
// 상세는 캔버스 위에 덮는 서랍이라 그림 배율이 줄지 않는다. 서랍이 열리면 고른 카드를 서랍 왼쪽 빈 곳 가운데로 옮긴다.

import { FLOW_LABELS } from './flowLabels';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Background, BackgroundVariant, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStoreApi, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { OT, fmtValue, usageState } from '../model/schema';
import type { Finding } from '../model/rules';
import { RESULT_LABEL } from '../model/toolJudge';
import { agentGaps, agentKind, agentsFor, modelOf } from '../model/lineage';
import type { Ontology } from '../useOntology';
import { buildHub, type HubNode } from './hubLayout';

type View = {
  n: HubNode;
  title: string;
  typeLabel: string;
  badge: string;
  sub?: string;
  /** 부제 색(자원이 한도를 넘었거나 임박한 경우) */
  subTone?: 'bad' | 'warn';
  lines?: string[];
  stats?: string[];
  /** 카드 오른쪽 위 통제 공백 수 */
  pill?: string;
  selected: boolean;
  onRecenter?: () => void;
};
type HubFlowNode = Node<View, 'hub'>;

const gapPill = (n: number, prefix = '보완 항목') => `${prefix} ${n}`;
const kinds = (fs: Finding[]) => [fs.filter((f) => f.kind === 'setting').length, fs.filter((f) => f.kind === 'product').length, fs.filter((f) => f.kind === 'ops').length] as [number, number, number];
const VIA: Record<string, string> = { uses: '사용', callsTool: '도구', runsIn: '실행 환경', storesIn: '작업 공간', hasResource: '자원', triggers: '예약', callsAgent: '하위 에이전트' };
// 타입 이름이 이미 말하는 연결은 붙이지 않는다(결재 대상 행위 · 결재 대상, 도구 묶음 · 도구, 운영 설정 · 설정, 샌드박스 · 자원)
const REDUNDANT: Record<string, string> = { ApprovalAction: '결재 대상', ToolBundle: '도구', Setting: '설정', AgentTool: '도구', ToolException: '예외', AgentSandbox: '자원', Workspace: '작업 공간', Snapshot: '자원', AgentMemory: '자원' };
const DRAWER = 396;
// 맞춤 여백(위는 범례 높이에 따라 정함)
const SIDE = { right: 60, bottom: 22, left: 22 } as const;

/** 카드 크기가 정해져 있으니 맞춤 화면을 그리기 전에 계산한다(그린 뒤 맞추면 첫 화면이 잠깐 맞춤 전 배율로 보인다) */
function fitTo(ns: HubNode[], W: number, H: number, top: number) {
  const x0 = Math.min(...ns.map((n) => n.x - n.w / 2));
  const x1 = Math.max(...ns.map((n) => n.x + n.w / 2));
  const y0 = Math.min(...ns.map((n) => n.y - n.h / 2));
  const y1 = Math.max(...ns.map((n) => n.y + n.h / 2));
  const aw = Math.max(1, W - SIDE.left - SIDE.right);
  const ah = Math.max(1, H - top - SIDE.bottom);
  const zoom = Math.max(0.2, Math.min(1.1, aw / (x1 - x0), ah / (y1 - y0)));
  return { x: SIDE.left + (aw - (x1 - x0) * zoom) / 2 - x0 * zoom, y: top + (ah - (y1 - y0) * zoom) / 2 - y0 * zoom, zoom };
}

const Center = () => (
  <>
    <Handle type="target" position={Position.Top} className="hub-h" />
    <Handle type="source" position={Position.Bottom} className="hub-h" />
  </>
);

// 카드는 타입 이름 · 이름 · 부제 · 통제 공백 수만 글자로 보인다(색 배지 · 색 막대 없이)
const HubCard = memo(({ data: v }: NodeProps<HubFlowNode>) => {
  const k = v.n.kind;
  return (
    <div className={`hub-card hub-${k} ${v.selected ? 'sel' : ''}`} style={{ width: v.n.w, height: v.n.h }}>
      {k === 'center' && v.badge === '사용자' ? <div className="hub-avatar">{v.title.replace(/^사용자 #/, '#').slice(0, 2)}</div> : null}
      <div className="hub-body">
        {k !== 'more' && (
          <div className="hub-top">
            {v.typeLabel ? <span className="hub-type">{v.typeLabel}</span> : null}
            {v.pill ? <span className="hub-gap">{v.pill}</span> : null}
          </div>
        )}
        <div className="hub-title" title={v.title}>{v.title}</div>
        {v.sub ? <div className={`hub-sub ${v.subTone ? `tone-${v.subTone}` : ''}`} title={v.sub}>{v.sub}</div> : null}
        {v.stats?.length ? <div className="hub-stats">{v.stats.map((s, i) => <span key={i}>{s}</span>)}</div> : null}
        {v.lines?.length ? <ul className="hub-lines">{v.lines.map((l, i) => <li key={i}>{l}</li>)}</ul> : null}
      </div>
      {v.onRecenter ? <button data-ui-id="ao-hub-center" className="hub-center-btn" title="이 항목을 중심으로 이동" onClick={(e) => { e.stopPropagation(); v.onRecenter!(); }}>중심 이동</button> : null}
      <Center />
    </div>
  );
});
const nodeTypes = { hub: HubCard };

// 연결은 회색 한 가지에 선 모양(실선 · 파선 · 점선)으로만 나눈다
const EDGE: Record<string, { stroke: string; dash?: string; width: number }> = {
  소유: { stroke: '#64748b', width: 1.5 },
  공유받음: { stroke: '#64748b', dash: '7 5', width: 1.4 },
  예외: { stroke: '#64748b', dash: '2 5', width: 1.8 },
  '': { stroke: '#94a3b8', width: 1.3 },
  comp: { stroke: '#b4bfd0', width: 1.2 },
  ctrl: { stroke: '#c3cad6', width: 1.2 },
  gap: { stroke: '#94a3b8', dash: '6 5', width: 1.3 },
  run: { stroke: '#64748b', width: 1.5 },
};

interface Props {
  ont: Ontology;
  root: string;
  focus: string | null;
  onFocus: (id: string | null) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onRoot: (id: string) => void;
}

function Inner({ ont, root, focus, onFocus, selected, onSelect, onRoot }: Props) {
  const { world: w, findings, summaries } = ont;
  const [page, setPage] = useState(0);
  const [all, setAll] = useState(false);
  // 캔버스 크기와 범례 높이(범례 · 넘김 단추가 카드를 가리지 않게 그만큼 위를 비운다). 재기 전에는 그림을 그리지 않는다
  const legendRef = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number; legend: number } | null>(null);
  const measure = () => {
    const r = wrap.current?.getBoundingClientRect();
    if (!r?.width || !r.height) return;
    const next = { w: Math.round(r.width), h: Math.round(r.height), legend: Math.round(legendRef.current?.getBoundingClientRect().height ?? 40) };
    setBox((b) => (b && b.w === next.w && b.h === next.h && b.legend === next.legend ? b : next));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    const ro = new ResizeObserver(measure);
    if (wrap.current) ro.observe(wrap.current);
    if (legendRef.current) ro.observe(legendRef.current);
    return () => ro.disconnect();
  }, []);
  const aspect = box ? Math.round((box.w / box.h) * 10) / 10 : 1.5;
  // 한 열에 보일 개수: 읽기 좋은 배율(약 0.85)에서 범례 · 여백을 빼고 들어가는 만큼
  const rows = box ? Math.max(4, Math.min(9, Math.floor((box.h - 120) / (86 * 0.85)) - 1)) : 9;
  const top = (box?.legend ?? 40) + 18;
  const PAD = useMemo(() => ({ top: `${top}px` as const, right: `${SIDE.right}px` as const, bottom: `${SIDE.bottom}px` as const, left: `${SIDE.left}px` as const }), [top]);
  const { setViewport, setCenter, getZoom } = useReactFlow();
  const store = useStoreApi();
  useEffect(() => { setPage(0); setAll(false); }, [root]);
  useEffect(() => { setAll(false); }, [focus]);

  const hub = useMemo(() => buildHub(w, findings, root, focus, { page, all, aspect, rows }), [w, findings, root, focus, page, all, aspect, rows]);
  const rootObj = w.get(root);
  const relsUsed = new Set(hub.edges.map((e) => e.rel));

  const nodes: HubFlowNode[] = useMemo(() => hub.nodes.map((n) => {
    const o = n.objId ? w.get(n.objId) : undefined;
    const t = o ? OT[o.type] : undefined;
    let v: View = { n, title: o?.title ?? '', typeLabel: t?.label ?? '', badge: t?.badge ?? '', selected: !!o && selected === o.id };
    if (n.kind === 'center' && o) {
      if (o.type === 'Person') {
        const ag = agentsFor(w, o.id).map((x) => x.id);
        const fs = findings.filter((f) => ag.some((a) => agentGaps(w, [f], a).length));
        v = { ...v, badge: '사용자', typeLabel: '사용자', sub: [o.props.department, w.out(o.id, 'hasRole').map((r) => r.title).join(', ')].filter(Boolean).join(' · ') || '역할 없음',
          stats: [`에이전트 ${ag.length}`, `보완 항목 ${fs.length}`, ...(o.props.isSuperuser ? ['슈퍼유저'] : [])] };
      } else if (o.type === 'Agent') {
        const fs = agentGaps(w, findings, o.id);
        const model = modelOf(w, o.id);
        const modelName = model ? `${model.props.modelId || model.title}${model.props.network === 'external' ? '(외부)' : ''}` : '';
        v = { ...v, typeLabel: agentKind(o), sub: [w.in(o.id, 'owns')[0]?.title, fmtValue('Agent', 'stage', o.props.stage), fmtValue('Agent', 'riskGrade', o.props.riskGrade), modelName].filter(Boolean).join(' · '),
          stats: [`구성 ${hub.compTotal}`, `통제 ${hub.ctrlTotal}`, `보완 항목 ${fs.length}(구성 포함)`] };
      } else {
        const mineAll = findings.filter((f) => f.anchor === o.id);
        v = { ...v, sub: summaries.get(o.id)?.sub, stats: [`${o.type === 'LlmModel' ? '사용' : '대상'} 에이전트 ${hub.agents.length}`, `보완 항목 ${mineAll.length}`] };
      }
    } else if (n.kind === 'agent' && o) {
      const fs = n.gaps ?? [];
      const owner = w.in(o.id, 'owns')[0]?.title;
      const isCtrlRoot = n.scoped !== undefined;
      v = { ...v, typeLabel: n.relation || (owner ? `소유자 ${owner}` : '에이전트'),
        sub: `${agentKind(o)} · ${fmtValue('Agent', 'stage', o.props.stage)}${o.props.shared ? ' · 공유' : ''}${isCtrlRoot ? ` · 전체 보완 항목 ${fs.length}` : ''}`,
        pill: isCtrlRoot ? gapPill(n.scoped ?? 0, '해당 보완 항목') : gapPill(fs.length) };
    } else if (n.kind === 'back' && o) {
      v = { ...v, typeLabel: n.relation === '통제' ? '이전 단계 · 통제 대상 에이전트' : n.relation === '모델' ? '이전 단계 · 모델 사용 에이전트' : n.relation === '소유' ? '이전 단계 · 소유자' : '이전 단계 · 실행 사용자', title: `← ${o.title}` };
    } else if ((n.kind === 'comp' || n.kind === 'ctrl') && o) {
      const s = summaries.get(o.id);
      const via = n.kind === 'comp' ? VIA[n.via ?? ''] : n.via;
      const showVia = via && REDUNDANT[o.type] !== via;
      // 샌드박스 · 작업 공간은 한도를 넘었거나 임박한 경우 부제(사용량 / 한도)에 색을 넣는다
      const usage = o.type === 'AgentSandbox' || o.type === 'Workspace' ? usageState(o) : null;
      v = { ...v, typeLabel: `${t?.label ?? ''}${showVia ? ` · ${via}` : ''}`, sub: n.judge ? `도구 권한: ${RESULT_LABEL[n.judge.result]}` : s?.sub,
        subTone: usage === 'over' ? 'bad' : usage === 'near' ? 'warn' : undefined,
        pill: n.gapCount ? gapPill(n.gapCount) : undefined, onRecenter: () => onRoot(o.id) };
    } else if (n.kind === 'gaps') {
      const fs = n.gaps ?? [];
      const hi = fs.filter((f) => f.severity === 'high').length;
      v = { ...v, title: `보완 항목 ${fs.length}(구성 포함)`, typeLabel: '규칙 점검 결과', badge: '보완',
        stats: [`높음 ${hi}`, `설정 ${kinds(fs)[0]}`, `제품 보강 ${kinds(fs)[1]}`, `운영 ${kinds(fs)[2]}`],
        lines: fs.filter((f) => f.severity === 'high').slice(0, 2).map((f) => f.title) };
    } else if (n.kind === 'more') {
      v = { ...v, title: n.more?.label ?? '', typeLabel: '', badge: '' };
    }
    return { id: n.key, type: 'hub', position: { x: n.x - n.w / 2, y: n.y - n.h / 2 }, data: v, draggable: false, width: n.w, height: n.h } as HubFlowNode;
  }), [hub, w, findings, summaries, selected, root, onRoot]);

  const edges: Edge[] = useMemo(() => hub.edges.map((e) => {
    const s = EDGE[e.rel] ?? EDGE[''];
    return { id: e.key, source: e.from, target: e.to, type: 'straight', style: { stroke: s.stroke, strokeWidth: s.width, strokeDasharray: s.dash } } as Edge;
  }), [hub]);

  // 맞춤 화면. 보기가 바뀌어 다시 그릴 때는 첫 장면부터 이 화면으로, 창 · 범례 크기가 바뀌면 부드럽게 옮긴다.
  // 같은 화면이면 손대지 않는다(1분마다 실데이터를 다시 읽어도 사용자가 옮긴 화면을 되돌리지 않게). 상세 서랍은 덮개라 크기를 바꾸지 않는다
  const flowKey = `${root}|${focus ?? ''}|${page}|${all}|${aspect > 1.75}|${rows}`;
  const vp = useMemo(() => (box ? fitTo(hub.nodes, box.w, box.h, top) : null), [hub, box, top]);
  const vpKey = vp ? `${flowKey}|${vp.x.toFixed(1)}|${vp.y.toFixed(1)}|${vp.zoom.toFixed(3)}` : '';
  const shownKey = useRef('');
  const mountedKey = useRef('');
  useLayoutEffect(() => {
    if (!vp || mountedKey.current === flowKey) return;
    mountedKey.current = flowKey;
    shownKey.current = vpKey;
    store.setState({ transform: [vp.x, vp.y, vp.zoom] });
  }, [flowKey, vpKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!vp || selected || shownKey.current === vpKey) return;
    shownKey.current = vpKey;
    setViewport(vp, { duration: 200 });
  }, [vpKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 서랍이 열리면 고른 카드를 서랍 왼쪽 빈 곳 가운데로(배율은 그대로), 닫히면 다시 전체 맞춤
  const prevSel = useRef<string | null>(null);
  useEffect(() => {
    const was = prevSel.current;
    prevSel.current = selected;
    if (!selected) { if (was && vp) { shownKey.current = vpKey; setViewport(vp, { duration: 250 }); } return; }
    const n = hub.nodes.find((x) => x.objId === selected && x.kind !== 'back') ?? hub.nodes.find((x) => x.key === 'C');
    if (!n) return;
    const z = getZoom();
    setCenter(n.x + DRAWER / 2 / z, n.y, { zoom: z, duration: 250 });
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  // 한 번 누르기(상세)와 두 번 누르기(가운데로)가 엇갈리지 않게, 구성 · 통제의 상세는 잠깐 미뤘다 연다
  const pending = useRef(0);
  const onClick = (n: HubFlowNode) => {
    const h = n.data.n;
    if (h.kind === 'more') { setAll(!all); return; }
    if (h.kind === 'agent' && h.objId) { onSelect(null); onFocus(h.objId); return; }
    if (h.kind === 'back' && h.objId) {
      onSelect(null);
      if (h.objId === root) onFocus(null);
      else onRoot(h.objId);
      return;
    }
    if (!h.objId) return;
    if (h.kind === 'comp' || h.kind === 'ctrl') {
      window.clearTimeout(pending.current);
      const id = h.objId;
      pending.current = window.setTimeout(() => onSelect(id), 230);
      return;
    }
    onSelect(h.objId);
  };

  return (
    <div className="hub-wrap" ref={wrap}>
      {vp && (
      <ReactFlow<HubFlowNode>
        ariaLabelConfig={FLOW_LABELS}
        key={flowKey}
        defaultViewport={vp}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodeClick={(_, n) => onClick(n)}
        onNodeDoubleClick={(_, n) => { const h = n.data.n; if ((h.kind === 'comp' || h.kind === 'ctrl') && h.objId) { window.clearTimeout(pending.current); onSelect(null); onRoot(h.objId); } }}
        onPaneClick={() => onSelect(null)}
        zoomOnDoubleClick={false}
        nodesConnectable={false}
        elementsSelectable={false}
        minZoom={0.2}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#e4e7ec" />
        <Controls showInteractive={false} position="bottom-right" fitViewOptions={{ padding: PAD, duration: 300, maxZoom: 1.1 }} />
      </ReactFlow>
      )}
      {hub.pages > 1 && (
        <div className="hub-pager">
          <button data-ui-id="ao-hub-prev" disabled={hub.page === 0} onClick={() => setPage(hub.page - 1)} aria-label="앞 12개">‹</button>
          <span>에이전트 {hub.page * 12 + 1}~{Math.min(hub.agents.length, hub.page * 12 + 12)} / {hub.agents.length}</span>
          <button data-ui-id="ao-hub-next" disabled={hub.page + 1 >= hub.pages} onClick={() => setPage(hub.page + 1)} aria-label="다음 12개">›</button>
        </div>
      )}
      <div className="hub-legend" ref={legendRef}>
        {hub.mode === 'ring' ? (
          <>
            <b>{rootObj?.type === 'Person' ? '실행 가능한 에이전트' : rootObj?.type === 'LlmModel' ? '사용 에이전트' : '통제 대상 에이전트'}</b>
            {relsUsed.has('소유') && <span><i className="ln own" />소유</span>}
            {relsUsed.has('공유받음') && <span><i className="ln shared" />공유받음</span>}
            {relsUsed.has('예외') && <span><i className="ln exc" />예외</span>}
            <span>정렬: 보완 항목 많은 순</span>
          </>
        ) : (
          <>
            <b>{w.get(focus ?? root)?.title}</b>
            <span>왼쪽: 구성 · 오른쪽: 통제 · 아래: 보완 항목</span>
          </>
        )}
        <span className="muted">클릭: 상세 · 더블클릭: 중심 이동</span>
      </div>
    </div>
  );
}

export function HubView(props: Props) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}
