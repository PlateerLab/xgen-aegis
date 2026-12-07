import { useMemo, useState } from 'react';
import { OBJECT_TYPES, OT, ancestors, fmtValue } from '../model/schema';
import { TREES } from '../model/trees';
import { itemGaps } from '../model/lineage';
import { Panel } from '../ui/Panel';
import { TreeView } from '../ui/TreeView';
import type { Ontology } from '../useOntology';

export function DataPage({ ont, selected, onSelect }: { ont: Ontology; selected: string | null; onSelect: (id: string | null) => void }) {
  const { world: w, findings } = ont;
  const present = OBJECT_TYPES.filter((t) => w.ofType(t.id).length);
  const [mode, setMode] = useState<'tree' | 'table'>('tree');
  // 시작 항목이 없는 계층(예: 부서가 없는 설치의 조직 계층)은 탭을 내지 않고, 처음에는 항목이 있는 첫 계층을 연다
  const trees = useMemo(() => TREES.filter((x) => x.roots(w).length > 0), [w]);
  const [treeId, setTreeId] = useState(() => trees[0]?.id ?? TREES[0].id);
  const [typeId, setTypeId] = useState(present[0]?.id ?? 'Agent');
  const t = OT[typeId];
  const rows = useMemo(() => w.ofType(typeId), [w, typeId]);
  const tree = trees.find((x) => x.id === treeId) ?? trees[0];
  return (
    <div className="page data-page">
      <div className="data-bar">
        <div className="seg">
          <button className={mode === 'tree' ? 'on' : ''} onClick={() => setMode('tree')}>계층</button>
          <button className={mode === 'table' ? 'on' : ''} onClick={() => setMode('table')}>목록</button>
        </div>
        {mode === 'tree' && (
          <div className="subtabs inline">
            {trees.map((x) => (
              <button key={x.id} className={tree?.id === x.id ? 'on' : ''} onClick={() => setTreeId(x.id)}>{x.label}</button>
            ))}
          </div>
        )}
        {mode === 'table' && (
          <label className="q-select type-select">
            <span className="muted sm">Object Type</span>
            <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
              {present.map((x) => <option key={x.id} value={x.id}>{x.label} {w.ofType(x.id).length.toLocaleString('ko-KR')}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="data-body">
        {mode === 'tree' ? (
          <div className="card tree-card">
            {tree
              ? <TreeView key={`${ont.data.id}:${tree.id}`} ont={ont} def={tree} selected={selected} onSelect={(id) => onSelect(id)} />
              : <div className="muted tree-empty">해당 항목이 없습니다.</div>}
          </div>
        ) : (
          <div className="card table-scroll">
            <div className="table-caption">
              <span className="crumb">{[...ancestors(t.id)].reverse().map((a) => a.label).join(' › ')} › <b>{t.label}</b></span>
              <span className="muted sm">원천 <span className="mono">{t.source}</span></span>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>이름<div className="mono muted sm">title · id</div></th>
                  {t.props.map((p) => <th key={p.key}>{p.label}<div className="mono muted sm">{p.key}</div></th>)}
                  <th className="num">Link</th>
                  <th className="num">보완 항목</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => {
                  const n = w.links.filter((l) => l.from === o.id || l.to === o.id).length;
                  const f = itemGaps(w, findings, o.id).length;
                  return (
                    <tr key={o.id} className={`clickable ${selected === o.id ? 'row-on' : ''}`} onClick={() => onSelect(o.id)}>
                      <td><b>{o.title}</b><div className="mono muted sm">{o.id}</div></td>
                      {t.props.map((p) => <td key={p.key} className="sm">{fmtValue(o.type, p.key, o.props[p.key], o)}</td>)}
                      <td className="num">{n.toLocaleString('ko-KR')}</td>
                      <td className="num">{f ? f.toLocaleString('ko-KR') : <span className="muted">-</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {selected && w.get(selected) && <Panel ont={ont} id={selected} onSelect={onSelect} onClose={() => onSelect(null)} />}
      </div>
    </div>
  );
}
