import { useMemo, useState } from 'react';
import { OT } from '../model/schema';
import { buildTree, countNodes, type TreeDef, type TreeNode } from '../model/trees';
import type { Ontology } from '../useOntology';
import { itemGaps } from '../model/lineage';

interface Props {
  ont: Ontology;
  def: TreeDef;
  selected: string | null;
  onSelect: (id: string) => void;
}

export function TreeView({ ont, def, selected, onSelect }: Props) {
  const nodes = useMemo(() => buildTree(def, ont.world), [def, ont.world]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(nodes.map((n) => n.key)));
  const all = useMemo(() => {
    const keys: string[] = [];
    const walk = (ns: TreeNode[]) => ns.forEach((n) => { keys.push(n.key); n.groups.forEach((g) => walk(g.children)); });
    walk(nodes);
    return keys;
  }, [nodes]);
  const toggle = (k: string) => {
    const s = new Set(open);
    if (s.has(k)) s.delete(k);
    else s.add(k);
    setOpen(s);
  };
  const findings = ont.findings;

  const row = (n: TreeNode) => {
    const t = OT[n.obj.type];
    const sm = ont.summaries.get(n.obj.id);
    const hasKids = n.groups.length > 0;
    const isOpen = open.has(n.key);
    const f = itemGaps(ont.world, findings, n.obj.id).length;
    return (
      <div key={n.key} className="tree-node">
        <div className={`tree-row ${selected === n.obj.id ? 'on' : ''}`} style={{ paddingLeft: 8 + n.depth * 22 }}>
          <button className="tree-caret" onClick={() => hasKids && toggle(n.key)} aria-label={isOpen ? '접기' : '펼치기'} disabled={!hasKids}>
            {hasKids ? (isOpen ? '▾' : '▸') : '·'}
          </button>
          <button className="tree-label" onClick={() => onSelect(n.obj.id)}>
            <span className="tree-title">{n.obj.title}</span>
            <span className="tree-type">{t.label}</span>
            {sm?.sub ? <span className={`tree-sub tone-${sm.tone ?? 'none'}`}>{sm.sub}</span> : null}
            {f ? <span className="tree-sub">보완 항목 {f.toLocaleString('ko-KR')}</span> : null}
          </button>
        </div>
        {hasKids && isOpen && n.groups.map((g) => (
          <div key={g.label}>
            <div className="tree-group" style={{ paddingLeft: 34 + n.depth * 22 }}>{g.label} {g.children.length}</div>
            {g.children.map(row)}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="tree">
      <div className="tree-head">
        <div>
          <b>{def.label}</b> <span className="muted sm">{def.desc}</span>
        </div>
        <div className="tree-actions">
          <span className="muted sm">항목 {countNodes(nodes)}</span>
          <button className="btn-text" onClick={() => setOpen(new Set(all))}>모두 펼치기</button>
          <button className="btn-text" onClick={() => setOpen(new Set())}>모두 접기</button>
        </div>
      </div>
      {nodes.length ? nodes.map(row) : <div className="muted">해당 항목이 없습니다.</div>}
    </div>
  );
}
