// 거버넌스 기준 대조: 국내외 기준이 요구하는 항목마다 운영 인텔리전스가 판정하는 규칙과 지금의 통제 공백, 남은 것을 보여 준다.
// 항목 · 근거 조항 · 판정은 src/model/frameworks.ts(조사 문서에서 생성), 통제 공백 수는 지금 findings 에서 센다.

import { useMemo, useState } from 'react';
import { FW_AREAS, FW_ITEMS, FW_SOURCES, FW_STATUS_LABEL, type FwStatus } from '../model/frameworks';
import { RULES } from '../model/rules';
import type { Ontology } from '../useOntology';
import './framework.css';

const TONE: Record<FwStatus, string> = { have: 'chip-ok', part: 'chip-warn', none: 'chip-muted' };
const KIND: Record<string, string> = { product: '제품 보강', ops: '운영 절차' };
type Filter = 'all' | FwStatus | 'fin';
const FILTERS: [Filter, string][] = [['all', '전체'], ['have', '있음'], ['part', '일부'], ['none', '없음'], ['fin', '금융권 강화 대상']];

export function FrameworkView({ ont, onRule }: { ont: Ontology; onRule?: (anchor: string) => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showSources, setShowSources] = useState(false);
  const ruleTitle = useMemo(() => new Map(RULES.map((r) => [r.id, r.title])), []);
  const gapsByRule = useMemo(() => {
    const m = new Map<string, typeof ont.findings>();
    ont.findings.forEach((f) => { const l = m.get(f.rule); if (l) l.push(f); else m.set(f.rule, [f]); });
    return m;
  }, [ont.findings]);
  const count = (s: FwStatus) => FW_ITEMS.filter((x) => x.status === s).length;
  const items = FW_ITEMS.filter((x) => (filter === 'all' ? true : filter === 'fin' ? x.fin : x.status === filter));
  const toggle = (id: string) => { const n = new Set(open); if (n.has(id)) n.delete(id); else n.add(id); setOpen(n); };
  const gapCount = (rules: string[]) => rules.reduce((s, r) => s + (gapsByRule.get(r)?.length ?? 0), 0);
  return (
    <>
      <div className="lead">
        <div className="legend-row">
          <span className="cell-legend ok">있음 {count('have')}</span>
          <span className="cell-legend warn">일부 {count('part')}</span>
          <span className="cell-legend na">없음 {count('none')}</span>
          <button className="btn-text" aria-expanded={showSources} onClick={() => setShowSources(!showSources)}>{showSources ? '대조한 기준 접기' : '대조한 기준 보기'}</button>
        </div>
      </div>
      {showSources && (
        <div className="card fw-sources">
          <table className="table">
            <thead><tr><th>기준</th><th>발행</th><th>성격</th></tr></thead>
            <tbody>{FW_SOURCES.map((s) => <tr key={s.name}><td><b>{s.name}</b></td><td>{s.issued}</td><td>{s.kind}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <div className="card">
        <div className="card-head">
          <h3>기준 대조</h3>
          <div className="seg small">{FILTERS.map(([k, label]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{label}</button>)}</div>
        </div>
        {FW_AREAS.map((a) => {
          const list = items.filter((x) => x.area === a.id);
          if (!list.length) return null;
          const all = FW_ITEMS.filter((x) => x.area === a.id);
          return (
            <div key={a.id} className="fw-area">
              <div className="fw-area-head">
                <b>{a.label}</b>
                <span className="muted sm">있음 {all.filter((x) => x.status === 'have').length} · 일부 {all.filter((x) => x.status === 'part').length} · 없음 {all.filter((x) => x.status === 'none').length}</span>
              </div>
              <table className="table fw-table">
                <thead><tr><th>항목</th><th>판정</th><th>판정 규칙</th><th>보완 항목</th><th>남은 과제</th><th /></tr></thead>
                <tbody>
                  {list.flatMap((x) => {
                    const gaps = gapCount(x.rules);
                    const row = (
                      <tr key={x.id} className="clickable" onClick={() => toggle(x.id)}>
                        <td className="fw-title"><b>{x.title}</b>{x.fin ? <span className="chip chip-muted fw-fin">금융권</span> : null}<div className="muted sm">{x.control}</div></td>
                        <td><span className={`chip ${TONE[x.status]}`}>{FW_STATUS_LABEL[x.status]}</span></td>
                        <td>{x.rules.length ? `${x.rules.length}개` : <span className="muted">-</span>}</td>
                        <td>{gaps ? `${gaps.toLocaleString('ko-KR')}건` : <span className="muted">-</span>}</td>
                        <td className="fw-missing">{x.missing ? <>{x.missingKind ? <span className="chip chip-muted">{KIND[x.missingKind]}</span> : null} {x.missing}</> : <span className="muted">-</span>}</td>
                        <td><button className="btn-text" aria-expanded={open.has(x.id)}>{open.has(x.id) ? '접기' : '근거'}</button></td>
                      </tr>
                    );
                    if (!open.has(x.id)) return [row];
                    return [row, (
                      <tr key={`${x.id}:d`} className="fw-detail">
                        <td colSpan={6}>
                          <dl className="kv">
                            <div className="kv-row"><dt>근거 조항</dt><dd>{x.basis}</dd></div>
                            <div className="kv-row"><dt>증적</dt><dd>{x.evidence}</dd></div>
                            {x.rules.length > 0 && (
                              <div className="kv-row">
                                <dt>판정 규칙</dt>
                                <dd className="fw-rules">
                                  {x.rules.map((r) => {
                                    const fs = gapsByRule.get(r) ?? [];
                                    const anchor = fs.find((f) => f.anchor)?.anchor;
                                    return (
                                      <button key={r} className={`chip ${fs.length ? 'chip-bad' : 'chip-ok'} fw-rule`} disabled={!anchor || !onRule} onClick={(e) => { e.stopPropagation(); if (anchor && onRule) onRule(anchor); }}>
                                        {ruleTitle.get(r) ?? r}{fs.length ? ` · 보완 항목 ${fs.length}` : ' · 보완 항목 없음'}
                                      </button>
                                    );
                                  })}
                                </dd>
                              </div>
                            )}
                          </dl>
                        </td>
                      </tr>
                    )];
                  })}
                </tbody>
              </table>
            </div>
          );
        })}
      </div>
    </>
  );
}
