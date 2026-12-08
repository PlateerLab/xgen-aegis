// 전체 관리 「자원」 토큰 탭의 실행 · 토큰 사용량(90일): 많이 쓰는 Geny 와 사용자. 줄을 선택하면 상세가 열린다.
// 값은 에이전트 · 사용자의 속성(90일 실행 · 토큰 · 실패)에서 읽는다. 사용 기록이 없는 데이터에서는 내지 않는다.

import { useMemo, useState } from 'react';
import { fmtTokens } from '../model/schema';
import { agentKind, modelOf } from '../model/lineage';
import type { Obj } from '../model/world';
import type { Ontology } from '../useOntology';

type Sort = 'tokens90d' | 'runs90d' | 'failures90d';
const SORTS: [Sort, string][] = [['tokens90d', '토큰 많은 순'], ['runs90d', '실행 많은 순'], ['failures90d', '실패 많은 순']];
const TOP = 10;
const num = (o: Obj, key: string): number | null => (typeof o.props[key] === 'number' ? (o.props[key] as number) : null);
const cnt = (n: number | null) => (n === null ? '-' : n.toLocaleString('ko-KR'));

export function UsageCard({ ont, selected, onPick }: { ont: Ontology; selected: string | null; onPick: (id: string, row?: HTMLElement) => void }) {
  const w = ont.world;
  const [sort, setSort] = useState<Sort>('tokens90d');
  const [all, setAll] = useState(false);
  const agents = useMemo(() => w.ofType('Agent').filter((a) => num(a, 'runs90d') !== null || num(a, 'failures90d') !== null), [w]);
  const people = useMemo(() => w.ofType('Person').filter((p) => num(p, 'runs90d') !== null).sort((a, b) => (num(b, 'tokens90d') ?? 0) - (num(a, 'tokens90d') ?? 0)), [w]);
  const rows = useMemo(() => [...agents].sort((a, b) => (num(b, sort) ?? -1) - (num(a, sort) ?? -1)), [agents, sort]);
  if (!agents.length && !people.length) return null;
  const total = (list: Obj[], key: string) => list.reduce((s, o) => s + (num(o, key) ?? 0), 0);
  const shown = all ? rows : rows.slice(0, TOP);
  const shownPeople = all ? people : people.slice(0, TOP);
  return (
    <section className="card">
      <div className="card-head">
        <h3>실행 · 토큰 사용량(90일)</h3>
        <div className="res-head-actions">
          <span className="muted sm">사용자 {cnt(people.length)}명 · 실행 {cnt(total(people, 'runs90d'))}회 · 토큰 {fmtTokens(total(people, 'tokens90d'))}</span>
          <select className="res-select" aria-label="에이전트 정렬" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            {SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </div>
      </div>
      <div className="usage-grid">
        <div className="res-table-wrap">
          <table className="table res-table" data-res="usage-agents">
            <thead><tr><th>에이전트</th><th>모델</th><th className="res-num">실행(회)</th><th className="res-num">토큰</th><th className="res-num">사용자(명)</th><th className="res-num">실패(회)</th></tr></thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id} data-id={a.id} className={`clickable ${selected === a.id ? 'row-on' : ''}`} onClick={(e) => onPick(a.id, e.currentTarget)}>
                  <td className="res-name"><b>{a.title}</b><div className="muted sm">{agentKind(a)}</div></td>
                  <td>{String(modelOf(w, a.id)?.props.modelId ?? '-')}</td>
                  <td className="res-num">{cnt(num(a, 'runs90d'))}</td>
                  <td className="res-num">{num(a, 'tokens90d') === null ? '-' : fmtTokens(num(a, 'tokens90d'))}</td>
                  <td className="res-num">{cnt(num(a, 'runners90d'))}</td>
                  <td className="res-num">{cnt(num(a, 'failures90d'))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="res-table-wrap">
          <table className="table res-table" data-res="usage-people">
            <thead><tr><th>사용자</th><th className="res-num">실행(회)</th><th className="res-num">토큰</th><th className="res-num">에이전트(개)</th><th>마지막 실행</th></tr></thead>
            <tbody>
              {shownPeople.map((p) => (
                <tr key={p.id} data-id={p.id} className={`clickable ${selected === p.id ? 'row-on' : ''}`} onClick={(e) => onPick(p.id, e.currentTarget)}>
                  <td className="res-name"><b>{p.title}</b></td>
                  <td className="res-num">{cnt(num(p, 'runs90d'))}</td>
                  <td className="res-num">{fmtTokens(num(p, 'tokens90d') ?? 0)}</td>
                  <td className="res-num">{cnt(num(p, 'agentsRun90d'))}</td>
                  <td>{typeof p.props.lastRun === 'string' ? p.props.lastRun.slice(5) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {(rows.length > TOP || people.length > TOP) && <button className="btn-text res-rest" onClick={() => setAll(!all)}>{all ? '상위만 보기' : `전체 보기(에이전트 ${cnt(rows.length)}개 · 사용자 ${cnt(people.length)}명)`}</button>}
      <p className="muted sm usage-note">소유자만 쓰는 작업 중 에이전트의 실행은 에이전트별 값에서 제외하고 사용자 합계에 포함합니다.</p>
    </section>
  );
}
