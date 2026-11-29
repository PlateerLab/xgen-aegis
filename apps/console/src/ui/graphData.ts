// 2D · 3D 그래프가 같이 쓰는 데이터 준비: 큰 타입은 묶음으로 접고(누르면 펼침), 접힌 쪽으로 가는 선은 합친다.
// 컬렉션 온톨로지 엔진 기준과 같다: 6개 이상인 무리는 묶음, 강조 · 선택이 닿는 무리는 자동으로 펼친다.

import { GROUPS, OT, type Group, type LinkGroup } from '../model/schema';
import type { GEdge, GNode } from './Graph';

export const BUNDLE_MIN = 6;
/** 묶지 않는 그룹: 에이전트와 자산은 늘 낱개로 보인다. */
const NEVER_BUNDLE: Group[] = ['agent', 'asset'];

export const GROUP_COLOR: Record<Group, string> = {
  subject: '#8b5cf6',
  agent: '#305eeb',
  means: '#0ea5a4',
  asset: '#f59e0b',
  control: '#e11d48',
  evidence: '#64748b',
  infra: '#0f766e',
};

export interface VNode {
  id: string;
  type: string;
  group: Group;
  label: string;
  sub?: string;
  color: string;
  badge: string;
  typeLabel: string;
  flagged: number;
  bundle?: { count: number; members: string[] };
  agent: boolean;
  degree: number;
  x?: number;
  y?: number;
  z?: number;
}

export interface VLink {
  id: string;
  source: string;
  target: string;
  label: string;
  group: LinkGroup;
  quiet?: boolean;
  weight: number;
  members: string[];
}

export function bundleTypes(nodes: GNode[]): string[] {
  const count = new Map<string, number>();
  nodes.forEach((n) => count.set(n.type, (count.get(n.type) ?? 0) + 1));
  return [...count.entries()].filter(([t, c]) => c >= BUNDLE_MIN && !NEVER_BUNDLE.includes(OT[t].group)).map(([t]) => t);
}

export function buildView(nodes: GNode[], edges: GEdge[], collapsed: Set<string>): { nodes: VNode[]; links: VLink[] } {
  const rep = new Map<string, string>();
  const out: VNode[] = [];
  const bundles = new Map<string, VNode>();
  nodes.forEach((n) => {
    const t = OT[n.type];
    if (collapsed.has(n.type)) {
      const id = `B:${n.type}`;
      rep.set(n.id, id);
      if (!bundles.has(id)) {
        const b: VNode = { id, type: n.type, group: t.group, label: t.label, color: t.color, badge: t.badge, typeLabel: '묶음', flagged: 0, bundle: { count: 0, members: [] }, agent: false, degree: 0 };
        bundles.set(id, b);
        out.push(b);
      }
      const b = bundles.get(id)!;
      b.bundle!.count += 1;
      b.bundle!.members.push(n.id);
      b.flagged += n.flagged ?? 0;
    } else {
      rep.set(n.id, n.id);
      out.push({ id: n.id, type: n.type, group: t.group, label: n.title, sub: n.sub, color: t.color, badge: n.badge, typeLabel: n.typeLabel, flagged: n.flagged ?? 0, agent: n.type === 'Agent', degree: 0 });
    }
  });
  bundles.forEach((b) => { b.label = `${b.label} ${b.bundle!.count}`; });
  const merged = new Map<string, VLink>();
  edges.forEach((e) => {
    const s = rep.get(e.from);
    const t = rep.get(e.to);
    if (!s || !t || s === t) return;
    const key = `${s}|${t}|${e.group}`;
    const cur = merged.get(key);
    if (cur) { cur.weight += 1; cur.members.push(e.id); if (cur.label !== e.label) cur.label = cur.label.includes(e.label) ? cur.label : `${cur.label} · ${e.label}`; }
    else merged.set(key, { id: key, source: s, target: t, label: e.label, group: e.group, quiet: e.quiet, weight: 1, members: [e.id] });
  });
  const links = [...merged.values()];
  const deg = new Map<string, number>();
  links.filter((l) => !l.quiet && l.group !== 'gap').forEach((l) => { deg.set(l.source, (deg.get(l.source) ?? 0) + 1); deg.set(l.target, (deg.get(l.target) ?? 0) + 1); });
  out.forEach((n) => { n.degree = deg.get(n.id) ?? 0; });
  return { nodes: out, links };
}

/** 군집 중심: 그룹 순서대로 원 위에 놓는다(배치는 데이터의 그룹이 정한다). */
export function clusterCenters(radius: number): Record<Group, { x: number; y: number; z: number }> {
  // 에이전트가 가운데, 나머지 그룹이 둘레에 선다
  const ring: Group[] = ['asset', 'means', 'infra', 'control', 'evidence', 'subject'];
  const out = { agent: { x: 0, y: 0, z: 0 } } as Record<Group, { x: number; y: number; z: number }>;
  ring.forEach((g, i) => {
    const a = -Math.PI / 2 + (i / ring.length) * Math.PI * 2;
    out[g] = { x: Math.cos(a) * radius, y: Math.sin(a) * radius, z: (i % 2 ? 1 : -1) * radius * 0.3 };
  });
  return out;
}

export const GROUP_LABEL = Object.fromEntries(GROUPS.map((g) => [g.id, g.label])) as Record<Group, string>;
