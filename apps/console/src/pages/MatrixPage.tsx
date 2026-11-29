import { useMemo, useState } from 'react';
import { COLS, matrix } from '../model/matrix';
import type { Ontology } from '../useOntology';
import { FrameworkView } from './FrameworkView';

export function MatrixPage({ ont, applied, onSelect }: { ont: Ontology; applied: boolean; onSelect?: (id: string) => void }) {
  const [view, setView] = useState<'matrix' | 'framework'>('matrix');
  const rows = useMemo(() => matrix(ont.world), [ont.world]);
  const before = useMemo(() => (applied ? matrix(ont.base) : null), [applied, ont.base]);
  const count = (t: string) => rows.reduce((s, r) => s + r.cells.filter((c) => c.tone === t).length, 0);
  const seg = (
    <div className="seg mx-seg">
      <button className={view === 'matrix' ? 'on' : ''} onClick={() => setView('matrix')}>통제 매트릭스</button>
      <button className={view === 'framework' ? 'on' : ''} onClick={() => setView('framework')}>기준 대조</button>
    </div>
  );
  if (view === 'framework') return <div className="page">{seg}<FrameworkView ont={ont} onRule={onSelect} /></div>;
  return (
    <div className="page">
      {seg}
      <div className="lead">
        <div className="legend-row">
          <span className="cell-legend ok">적용 {count('ok')}</span>
          <span className="cell-legend warn">미흡 {count('warn')}</span>
          <span className="cell-legend bad">미적용 {count('bad')}</span>
          <span className="cell-legend na">해당 없음 {count('na')}</span>
        </div>
      </div>
      <div className="card">
        <table className="matrix">
          <thead>
            <tr>
              <th>자원 · 행위</th>
              {COLS.map((c) => <th key={c}>{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const prev = before?.find((b) => b.id === r.id);
              return (
                <tr key={r.id}>
                  <td className="row-head">{r.label}</td>
                  {r.cells.map((c, i) => {
                    const p = prev?.cells[i];
                    const changed = p && (p.text !== c.text || p.tone !== c.tone);
                    return (
                      <td key={i}>
                        <div className={`cell ${c.tone}`} title={c.tone === 'na' ? c.text : undefined}>{c.tone === 'na' ? '-' : c.text}</div>
                        {changed && <div className={`cell-prev ${p!.tone}`}>이전: {p!.text}</div>}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
