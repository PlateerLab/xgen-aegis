// 전체 관리 「인프라」: 요약 · 서버 · GPU · 모델 서빙 · 워크로드 · 네트워크 · 저장소 · 배포를 구역 탭으로 하나씩 보여 준다.
// 숫자는 모두 world · findings 에서 계산한다(관리 조작을 적용하면 다시 계산된다). 줄을 선택하면 상세가 열리고, 상세의 연결로 이어서 탐색한다.
// 색은 문제 값에만 쓰고, 용량 막대는 서버 · GPU 구역에만 둔다.

import { useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { OT, fmtValue } from '../model/schema';
import { OUTSIDE } from '../model/search';
import { SEVERITY_LABEL, type Finding, type Severity } from '../model/rules';
import { NODE_METRICS, alertPctOf, clusterNodes, isInfraFinding } from '../model/rulesInfra';
import type { Obj, World } from '../model/world';
import { OpBar } from '../ui/ManageKit';
import { Panel } from '../ui/Panel';
import type { Ontology } from '../useOntology';
import '../resource.css';
import './infra.css';

interface Props {
  ont: Ontology;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onCenter: (id: string) => void;
}

type Pick = (id: string, row?: HTMLElement) => void;
interface CardProps { ont: Ontology; gaps: Map<string, Finding[]>; selected: string | null; onPick: Pick; onCenter: (id: string) => void }

type Section = 'summary' | 'node' | 'serving' | 'workload' | 'network' | 'storage';
const SECTIONS: [Section, string][] = [['summary', '요약'], ['node', '서버 · GPU'], ['serving', '모델 서빙'], ['workload', '워크로드'], ['network', '네트워크'], ['storage', '저장소 · 배포']];
/** 중심 이동으로 다른 화면에 다녀와도 보던 구역을 유지한다. */
let lastSection: Section = 'summary';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const cnt = (n: number) => n.toLocaleString('ko-KR');
const stop = (fn: () => void) => (e: MouseEvent) => { e.stopPropagation(); fn(); };
const SEV: Record<Severity, number> = { high: 0, mid: 1, low: 2 };
const DASH = <span className="muted">-</span>;
/** 문제 값만 색 글자로 표시한다. */
const flag = (text: ReactNode, tone: 'bad' | 'warn' = 'bad', title?: string) => <span className={`inf-flag ${tone}`} title={title}>{text}</span>;
const onOff = (v: unknown, on = '제한', off = '없음') => (v === true ? on : v === false ? off : <span className="muted">확인 안 됨</span>);

/** 인프라 규칙이 낸 통제 공백을, 기준이거나 대상인 Object 별로 묶는다. */
function indexGaps(findings: Finding[]): Map<string, Finding[]> {
  const m = new Map<string, Finding[]>();
  findings.filter(isInfraFinding).forEach((f) => {
    new Set(f.anchor ? [...f.affected, f.anchor] : f.affected).forEach((id) => { const l = m.get(id); if (l) l.push(f); else m.set(id, [f]); });
  });
  return m;
}

/** 통제 공백 건수: 심각도 높음이 섞인 경우만 색으로 표시한다. */
function GapCount({ list }: { list?: Finding[] }) {
  if (!list?.length) return DASH;
  const title = list.map((f) => f.title).join('\n');
  return list.some((f) => f.severity === 'high') ? flag(cnt(list.length), 'bad', title) : <span title={title}>{cnt(list.length)}</span>;
}

function Meter({ label, value, limit }: { label: string; value: number | null; limit: number }) {
  if (value === null) return <span className="muted">확인 안 됨</span>;
  const tone = value >= 100 ? 'bad' : value >= limit ? 'warn' : '';
  return (
    <span className="inf-meter">
      <span className="inf-bar" role="img" aria-label={`${label} ${value}%`}><span className={`inf-fill ${tone}`} style={{ width: `${Math.min(100, value)}%` }} /><span className="inf-mark" style={{ left: `${limit}%` }} /></span>
      <span className={`inf-meter-value ${tone}`}>{value}%</span>
    </span>
  );
}

function Row({ o, selected, onPick, children }: { o: Obj; selected: string | null; onPick: Pick; children: ReactNode }) {
  return <tr data-id={o.id} className={`clickable ${selected === o.id ? 'row-on' : ''}`} onClick={(e) => onPick(o.id, e.currentTarget)}>{children}</tr>;
}

/** 표 머리: [이름, 'num'(오른쪽 정렬 숫자) · 'ops'(조작 칸)] */
type Col = [string, ('num' | 'ops')?];

function TableCard({ title, count, note, actions, cols, rows, empty }: { title: string; count?: number; note?: string; actions?: ReactNode; cols: Col[]; rows: ReactNode[]; empty: string }) {
  return (
    <section className="card">
      <div className="card-head">
        <h3>{title}{count === undefined ? null : <span className="inf-count">{cnt(count)}</span>}</h3>
        {note || actions ? <div className="res-head-actions">{note ? <span className="muted sm">{note}</span> : null}{actions}</div> : null}
      </div>
      {rows.length === 0 ? <div className="muted res-empty">{empty}</div> : (
        <div className="res-table-wrap">
          <table className="table res-table">
            <thead><tr>{cols.map(([h, c], i) => <th key={i} className={c ? `res-${c}` : undefined}>{h}</th>)}</tr></thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function names(list: Obj[], limit = 3) {
  if (!list.length) return <span className="muted">없음</span>;
  return <>{list.slice(0, limit).map((x) => x.title).join(' · ')}{list.length > limit ? ` 외 ${cnt(list.length - limit)}개` : ''}</>;
}

// ── 요약 ──

function summarize(w: World, gaps: Map<string, Finding[]>, findings: Finding[]) {
  const wl = w.ofType('Workload');
  const sv = w.ofType('ModelServing').filter((s) => s.props.active === true);
  const node = clusterNodes(w)[0];
  const gpus = w.ofType('Gpu');
  const known = wl.filter((x) => typeof x.props.egressPolicy === 'boolean');
  return {
    nodes: clusterNodes(w).length, outsideNodes: w.ofType('InfraNode').length - clusterNodes(w).length,
    cpuReq: num(node?.props.cpuRequestPct), memUsed: num(node?.props.memUsedPct), disk: num(node?.props.diskUsedPct), limit: alertPctOf(node),
    gpus: gpus.length, gpuMax: gpus.length ? Math.max(...gpus.map((g) => num(g.props.memUsedPct) ?? 0)) : null,
    workloads: wl.length, notReady: wl.filter((x) => (num(x.props.ready) ?? 0) < (num(x.props.desired) ?? 0)).length,
    sandbox: wl.filter((x) => x.props.role === 'sandbox').length,
    serving: sv.length, outside: sv.filter((s) => OUTSIDE.includes(String(s.props.location))).length, inCluster: sv.filter((s) => s.props.location === 'cluster').length,
    policed: known.filter((x) => x.props.ingressPolicy === true || x.props.egressPolicy === true).length, known: known.length,
    entries: w.ofType('NetEntry').filter((e) => e.props.open !== false).length,
    gaps: findings.filter(isInfraFinding).length, high: findings.filter((f) => isInfraFinding(f) && f.severity === 'high').length,
    touched: gaps.size,
  };
}

function Tile({ label, pre, value, unit, sub, tone, onClick }: { label: string; pre?: string; value: number | null; unit: string; sub: string; tone?: 'bad'; onClick?: () => void }) {
  const body = (
    <>
      <div className="tile-label">{label}</div>
      <div className={`tile-value ${tone ?? ''}`}>{pre ? <span className="res-pre">{pre}</span> : null}{value === null ? '-' : <>{cnt(value)}<span className="res-unit">{unit}</span></>}</div>
      <div className="tile-sub">{sub}</div>
    </>
  );
  return onClick ? <button type="button" className="tile tile-btn" onClick={onClick}>{body}</button> : <div className="tile">{body}</div>;
}

type GapKey = 'severity' | 'title' | 'targets';

function GapTable({ list, selected, onPick }: { list: Finding[]; selected: string | null; onPick: Pick }) {
  const [sort, setSort] = useState<{ key: GapKey; desc: boolean }>({ key: 'severity', desc: false });
  const [cur, setCur] = useState<string | null>(null);
  const rows = useMemo(() => {
    const by = (a: Finding, b: Finding) => (sort.key === 'severity' ? SEV[a.severity] - SEV[b.severity] : sort.key === 'targets' ? a.affected.length - b.affected.length : a.title.localeCompare(b.title, 'ko'));
    return [...list].sort((a, b) => (sort.desc ? -1 : 1) * by(a, b) || SEV[a.severity] - SEV[b.severity] || b.affected.length - a.affected.length);
  }, [list, sort]);
  const head = (key: GapKey, label: string, cls?: string) => {
    const on = sort.key === key;
    return (
      <th className={cls} aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
        <button type="button" className={`inf-sort ${on ? 'on' : ''}`} onClick={() => setSort(on ? { key, desc: !sort.desc } : { key, desc: key === 'targets' })}>
          {label}<span className="inf-sort-mark" aria-hidden>{on ? (sort.desc ? '↓' : '↑') : ''}</span>
        </button>
      </th>
    );
  };
  return (
    <section className="card">
      <div className="card-head"><h3>인프라 통제 공백<span className="inf-count">{cnt(list.length)}</span></h3></div>
      {list.length === 0 ? <div className="muted res-empty">해당 항목이 없습니다.</div> : (
        <div className="res-table-wrap">
          <table className="table res-table inf-gaps">
            <thead><tr>{head('severity', '심각도')}{head('title', '통제 공백')}{head('targets', '대상 수', 'res-num')}</tr></thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.id} data-id={f.id} title={f.fix} className={`${f.anchor ? 'clickable' : ''} ${cur === f.id && f.anchor === selected ? 'row-on' : ''}`}
                  onClick={(e) => { if (!f.anchor) return; setCur(f.id); onPick(f.anchor, e.currentTarget); }}>
                  <td><span className={`inf-sev ${f.severity}`}>{SEVERITY_LABEL[f.severity]}</span></td>
                  <td className="inf-gap-title">{f.title}</td>
                  <td className="res-num">{cnt(f.affected.length)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ── 서버 · GPU ──

function NodeSection({ ont, gaps, selected, onPick }: CardProps) {
  const w = ont.world;
  const nodes = w.ofType('InfraNode');
  const gpus = w.ofType('Gpu');
  return (
    <>
      <TableCard title="서버" count={nodes.length} note="세로선: 용량 경고 기준" empty="수집된 서버가 없습니다."
        cols={[['서버'], ...NODE_METRICS.map(([, label]): Col => [label]), ['워크로드', 'num'], ['통제 공백', 'num'], ['', 'ops']]}
        rows={nodes.map((n) => {
          const outside = n.props.scope === 'outside';
          const limit = alertPctOf(n);
          return (
            <Row key={n.id} o={n} selected={selected} onPick={onPick}>
              <td className="res-name"><b>{n.title}</b><div className="muted sm">{outside ? '클러스터 밖' : `CPU ${cnt(num(n.props.cpuCores) ?? 0)}코어 · 메모리 ${cnt(num(n.props.memoryGB) ?? 0)}GB · 디스크 ${cnt(num(n.props.diskGB) ?? 0)}GB`}</div></td>
              {outside
                ? <td colSpan={NODE_METRICS.length} className="muted">용량 수집 안 됨 · 서빙 주소 {names(w.in(n.id, 'hostedBy'))}</td>
                : NODE_METRICS.map(([k, label]) => <td key={k}><Meter label={label} value={num(n.props[k])} limit={limit} /></td>)}
              <td className="res-num">{outside ? DASH : cnt(w.in(n.id, 'runsOn').length)}</td>
              <td className="res-num"><GapCount list={gaps.get(n.id)} /></td>
              <td className="res-ops">{outside ? null : <OpBar ont={ont} target={n.id} compact max={1} />}</td>
            </Row>
          );
        })} />
      <TableCard title="GPU" count={gpus.length} empty="수집된 GPU가 없습니다."
        cols={[['GPU'], ['서버'], ['메모리', 'num'], ['메모리 사용'], ['사용 워크로드'], ['통제 공백', 'num']]}
        rows={gpus.map((g) => {
          const host = w.in(g.id, 'hasGpu')[0];
          return (
            <Row key={g.id} o={g} selected={selected} onPick={onPick}>
              <td className="res-name"><b>{g.title}</b>{g.props.model ? <div className="muted sm">{String(g.props.model)}</div> : null}</td>
              <td>{host ? host.title : DASH}</td>
              <td className="res-num">{num(g.props.memoryGB) === null ? DASH : `${cnt(num(g.props.memoryGB)!)}GB`}</td>
              <td><Meter label="메모리 사용" value={num(g.props.memUsedPct)} limit={alertPctOf(host)} /></td>
              <td>{names(w.in(g.id, 'usesGpu'))}</td>
              <td className="res-num"><GapCount list={gaps.get(g.id)} /></td>
            </Row>
          );
        })} />
    </>
  );
}

// ── 모델 서빙 ──

type ServingFilter = 'active' | 'outside' | 'all';
const SERVING_FILTERS: [ServingFilter, string][] = [['active', '사용 중'], ['outside', '클러스터 밖'], ['all', '전체']];

function ServingSection({ ont, gaps, selected, onPick, onCenter }: CardProps) {
  const w = ont.world;
  const [filter, setFilter] = useState<ServingFilter>('active');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const rows = useMemo(() => w.ofType('ModelServing').map((o) => {
    const models = w.in(o.id, 'servedBy');
    const agents = [...new Map(models.flatMap((m) => w.in(m.id, 'uses').filter((a) => a.type === 'Agent')).map((a) => [a.id, a])).values()];
    return { o, models, agents, host: w.out(o.id, 'hostedBy')[0], gaps: gaps.get(o.id)?.length ?? 0 };
  }).filter((r) => (filter === 'all' ? true : filter === 'active' ? r.o.props.active === true : OUTSIDE.includes(String(r.o.props.location))))
    .sort((a, b) => b.gaps - a.gaps || b.agents.length - a.agents.length || a.o.title.localeCompare(b.o.title, 'ko')), [w, gaps, filter]);
  const toggle = (id: string) => { const n = new Set(open); if (n.has(id)) n.delete(id); else n.add(id); setOpen(n); };
  const links = (label: string, list: Obj[]) => (list.length ? (
    <div className="inf-links"><span className="inf-links-label">{label}</span>{list.map((a) => <button key={a.id} type="button" className="btn-text inf-link" onClick={() => onPick(a.id)}>{a.title}</button>)}</div>
  ) : null);
  return (
    <TableCard title="모델 서빙" count={rows.length} empty="조건에 맞는 서빙 주소가 없습니다."
      actions={<div className="seg small res-seg">{SERVING_FILTERS.map(([k, label]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{label}</button>)}</div>}
      cols={[['서빙 주소'], ['용도'], ['위치'], ['사용 중'], ['모델 적재'], ['실행 위치'], ['사용 Geny', 'num'], ['통제 공백', 'num'], ['', 'ops']]}
      rows={rows.flatMap(({ o, models, agents, host }) => {
        const v = (key: string) => (o.props[key] === undefined ? '-' : fmtValue(o.type, key, o.props[key]));
        const row = (
          <Row key={o.id} o={o} selected={selected} onPick={onPick}>
            <td className="res-name"><b>{o.title}</b><div className="muted sm">{v('origin')}{models.length ? ` · 연결 모델 ${cnt(models.length)}개` : ''}</div>{o.props.addressMatch === false ? <div className="sm">{flag('설정 · 카탈로그 주소 다름', 'warn')}</div> : null}</td>
            <td>{v('purpose')}</td>
            <td>{v('location')}</td>
            <td>{o.props.active === true ? '예' : o.props.active === false ? '아니요' : '-'}</td>
            <td>{o.props.loaded && o.props.loaded !== 'yes' ? flag(v('loaded')) : v('loaded')}</td>
            <td>{host ? <button className="btn-text inf-link" onClick={stop(() => onPick(host.id))}>{host.title}</button> : DASH}</td>
            <td className="res-num">
              {agents.length ? <button type="button" className="btn-text inf-link" aria-expanded={open.has(o.id)} aria-label={`사용 Geny ${cnt(agents.length)}개 ${open.has(o.id) ? '접기' : '펼치기'}`} title={open.has(o.id) ? '접기' : '펼치기'} onClick={stop(() => toggle(o.id))}>{cnt(agents.length)}</button>
                : num(o.props.agents) ? <span title="설치 전체 기준">{cnt(num(o.props.agents)!)}<span className="muted sm"> (설치 전체)</span></span> : DASH}
            </td>
            <td className="res-num"><GapCount list={gaps.get(o.id)} /></td>
            <td className="res-ops"><button className="btn-text inf-link" onClick={stop(() => onCenter(o.id))}>중심 이동</button></td>
          </Row>
        );
        if (!open.has(o.id)) return [row];
        return [row, (
          <tr key={`${o.id}:agents`} className="res-sub">
            <td colSpan={9}>{links('모델', models)}{links('Geny', agents)}</td>
          </tr>
        )];
      })} />
  );
}

// ── 워크로드 ──

// 워크로드 역할 순서: 스키마 선택지 순서, 그 뒤에 선택지에 없는 역할(설치가 새로 준 값도 숨기지 않는다)
const roleRank = (r: string) => { const ks = Object.keys(OT.Workload?.props.find((p) => p.key === 'role')?.options ?? {}); const i = ks.indexOf(r); return i < 0 ? ks.length : i; };

function WorkloadSection({ ont, gaps, selected, onPick, onCenter }: CardProps) {
  const w = ont.world;
  const [role, setRole] = useState<string>('all');
  const all = useMemo(() => w.ofType('Workload').sort((a, b) => roleRank(String(a.props.role)) - roleRank(String(b.props.role)) || (gaps.get(b.id)?.length ?? 0) - (gaps.get(a.id)?.length ?? 0) || a.title.localeCompare(b.title, 'ko')), [w, gaps]);
  const roles = [...new Set(all.map((x) => String(x.props.role ?? '')).filter(Boolean))].sort((a, b) => roleRank(a) - roleRank(b));
  const rows = role === 'all' ? all : all.filter((x) => x.props.role === role);
  return (
    <TableCard title="워크로드" count={rows.length} empty="수집된 워크로드가 없습니다."
      actions={(
        <div className="seg small res-seg">
          <button className={role === 'all' ? 'on' : ''} onClick={() => setRole('all')}>전체</button>
          {roles.map((r) => <button key={r} className={role === r ? 'on' : ''} onClick={() => setRole(r)}>{fmtValue('Workload', 'role', r)}</button>)}
        </div>
      )}
      cols={[['워크로드'], ['역할 · 구역'], ['파드', 'num'], ['재시작', 'num'], ['이미지 버전'], ['들어오는 통신'], ['나가는 통신'], ['서버 접근'], ['평문 비밀값', 'num'], ['통제 공백', 'num'], ['', 'ops']]}
      rows={rows.map((o) => {
        const secrets = Array.isArray(o.props.secretKeys) ? o.props.secretKeys.length : 0;
        const owner = w.out(o.id, 'workerFor')[0];
        return (
          <Row key={o.id} o={o} selected={selected} onPick={onPick}>
            <td className="res-name"><b>{o.title}</b>{owner ? <div className="muted sm">{owner.title} · 앱 {cnt(num(o.props.appsRunning) ?? 0)}개 · 메모리 {num(o.props.memUsedPct) ?? '-'}%</div> : null}</td>
            <td>{fmtValue(o.type, 'role', o.props.role)}<div className="muted sm">{String(o.props.namespace ?? '-')}</div></td>
            <td className="res-num">{num(o.props.ready) ?? '-'}/{num(o.props.desired) ?? '-'}</td>
            <td className="res-num">{num(o.props.restarts) === null ? DASH : cnt(num(o.props.restarts)!)}</td>
            <td>{o.props.imagePinned === undefined ? DASH : o.props.imagePinned === true ? '고정' : flag('고정 안 됨', 'warn', String(o.props.imageTag ?? ''))}</td>
            <td>{onOff(o.props.ingressPolicy)}</td>
            <td>{onOff(o.props.egressPolicy)}</td>
            <td>{o.props.hostAccess === undefined ? DASH : o.props.hostAccess === 'wide' ? flag('서버 전체') : fmtValue(o.type, 'hostAccess', o.props.hostAccess)}</td>
            <td className="res-num">{secrets ? flag(`${cnt(secrets)}종`) : DASH}</td>
            <td className="res-num"><GapCount list={gaps.get(o.id)} /></td>
            <td className="res-ops"><button className="btn-text inf-link" onClick={stop(() => onCenter(o.id))}>중심 이동</button></td>
          </Row>
        );
      })} />
  );
}

// ── 네트워크 · 저장소 · 배포 ──

function NetworkSection({ ont, gaps, selected, onPick }: CardProps) {
  const w = ont.world;
  const entries = w.ofType('NetEntry');
  const policies = w.ofType('NetPolicy');
  return (
    <>
      <TableCard title="네트워크 진입점" count={entries.length} empty="수집된 진입점이 없습니다."
        cols={[['진입점'], ['종류'], ['상태'], ['암호화'], ['진입 대상'], ['통제 공백', 'num'], ['', 'ops']]}
        rows={entries.map((o) => (
          <Row key={o.id} o={o} selected={selected} onPick={onPick}>
            <td className="res-name"><b>{o.title}</b></td>
            <td>{fmtValue(o.type, 'kind', o.props.kind)}</td>
            <td>{o.props.open === false ? '닫힘' : '열림'}</td>
            <td>{o.props.tls === true ? '적용' : <span className="muted">진입점에서 안 함</span>}</td>
            <td>{names(w.out(o.id, 'routesIn'))}</td>
            <td className="res-num"><GapCount list={gaps.get(o.id)} /></td>
            <td className="res-ops"><OpBar ont={ont} target={o.id} compact max={1} /></td>
          </Row>
        ))} />
      <TableCard title="네트워크 정책" count={policies.length} empty="적용된 네트워크 정책이 없습니다."
        cols={[['정책'], ['구역'], ['들어오는 통신'], ['나가는 통신'], ['적용 대상'], ['', 'ops']]}
        rows={policies.map((o) => (
          <Row key={o.id} o={o} selected={selected} onPick={onPick}>
            <td className="res-name"><b>{o.title}</b></td>
            <td>{String(o.props.namespace ?? '-')}</td>
            <td>{o.props.ingress === true ? '제한' : DASH}</td>
            <td>{o.props.egress === true ? '제한' : DASH}</td>
            <td>{names(w.out(o.id, 'protects'))}</td>
            <td className="res-ops"><OpBar ont={ont} target={o.id} compact max={1} /></td>
          </Row>
        ))} />
    </>
  );
}

function StorageSection({ ont, gaps, selected, onPick }: CardProps) {
  const w = ont.world;
  const volumes = w.ofType('Volume');
  const apps = w.ofType('DeployApp').sort((a, b) => Number(b.props.sync === 'OutOfSync') - Number(a.props.sync === 'OutOfSync'));
  return (
    <>
      <TableCard title="저장소" count={volumes.length} empty="수집된 저장소가 없습니다."
        cols={[['저장소'], ['종류'], ['상태'], ['사용 워크로드', 'num'], ['통제 공백', 'num'], ['', 'ops']]}
        rows={volumes.map((o) => (
          <Row key={o.id} o={o} selected={selected} onPick={onPick}>
            <td className="res-name"><b>{o.title}</b></td>
            <td>{fmtValue(o.type, 'kind', o.props.kind)}</td>
            <td>{o.props.healthy === false ? flag('상태 확인 실패') : o.props.healthy === true || o.props.bound === true ? '정상' : <span className="muted">확인 안 됨</span>}</td>
            <td className="res-num">{cnt(w.in(o.id, 'mounts').length)}</td>
            <td className="res-num"><GapCount list={gaps.get(o.id)} /></td>
            <td className="res-ops"><OpBar ont={ont} target={o.id} compact max={1} /></td>
          </Row>
        ))} />
      <TableCard title="배포 앱" count={apps.length} empty="수집된 배포 앱이 없습니다."
        cols={[['배포 앱'], ['동기화 상태'], ['자동 동기화'], ['마지막 배포'], ['통제 공백', 'num'], ['', 'ops']]}
        rows={apps.map((o) => (
          <Row key={o.id} o={o} selected={selected} onPick={onPick}>
            <td className="res-name"><b>{o.title}</b></td>
            <td>{o.props.sync === 'OutOfSync' ? flag(fmtValue(o.type, 'sync', o.props.sync), 'warn') : fmtValue(o.type, 'sync', o.props.sync)}</td>
            <td>{o.props.autoSync === true ? '켜짐' : '꺼짐'}</td>
            <td>{String(o.props.lastDeployed ?? '-')}</td>
            <td className="res-num"><GapCount list={gaps.get(o.id)} /></td>
            <td className="res-ops"><OpBar ont={ont} target={o.id} compact max={1} /></td>
          </Row>
        ))} />
    </>
  );
}

// ── 화면 ──

export function InfraPage({ ont, selected, onSelect, onCenter }: Props) {
  const { world: w, findings } = ont;
  const gaps = useMemo(() => indexGaps(findings), [findings]);
  const s = useMemo(() => summarize(w, gaps, findings), [w, gaps, findings]);
  const list = useMemo(() => findings.filter(isInfraFinding), [findings]);
  const [section, setSection] = useState<Section>(lastSection);
  const sel = selected && w.has(selected) ? selected : null;
  const pick: Pick = (id, row) => { onSelect(id); if (row) requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' })); };
  const go = (k: Section) => { lastSection = k; setSection(k); };
  const card = { ont, gaps, selected: sel, onPick: pick, onCenter };
  if (!s.nodes && !s.workloads) {
    return <div className="page"><div className="card muted res-empty">수집된 인프라 데이터가 없습니다. 인프라 동기화를 실행한 뒤 다시 확인해 주세요.</div></div>;
  }
  const pct = (v: number | null) => (v === null ? '-' : `${v}%`);
  return (
    <div className="res-shell">
      <div className="res-main">
        <div className={`page res-page ${sel ? 'has-drawer' : ''}`}>
          <div className="seg res-seg inf-nav" role="tablist" aria-label="인프라 구역">
            {SECTIONS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={section === k} className={section === k ? 'on' : ''} onClick={() => go(k)}>{label}</button>)}
          </div>
          <div role="tabpanel" className="inf-panel" data-section={section}>
            {section === 'summary' && (
              <>
                <div className="tiles res-tiles inf-tiles">
                  <Tile label="서버" pre="CPU 요청" value={s.cpuReq} unit="%" tone={s.cpuReq !== null && s.cpuReq >= s.limit ? 'bad' : undefined} sub={`메모리 ${pct(s.memUsed)} · 디스크 ${pct(s.disk)}`} onClick={() => go('node')} />
                  <Tile label="GPU" pre="메모리 최대" value={s.gpuMax} unit="%" tone={s.gpuMax !== null && s.gpuMax >= s.limit ? 'bad' : undefined} sub={`GPU ${cnt(s.gpus)}장`} onClick={() => go('node')} />
                  <Tile label="워크로드" value={s.workloads} unit="개" sub={s.notReady ? `준비 안 됨 ${cnt(s.notReady)}` : ''} onClick={() => go('workload')} />
                  <Tile label="모델 서빙" pre="사용 중" value={s.serving} unit="개" sub={`클러스터 밖 ${cnt(s.outside)}`} onClick={() => go('serving')} />
                  <Tile label="네트워크 정책" pre="적용" value={s.policed} unit="개" tone={s.policed < s.known ? 'bad' : undefined} sub={`워크로드 ${cnt(s.known)}개 중`} onClick={() => go('network')} />
                  <Tile label="통제 공백" value={s.gaps} unit="건" tone={s.gaps ? 'bad' : undefined} sub={`높음 ${cnt(s.high)}`} />
                </div>
                <GapTable list={list} selected={sel} onPick={pick} />
              </>
            )}
            {section === 'node' && <NodeSection {...card} />}
            {section === 'serving' && <ServingSection {...card} />}
            {section === 'workload' && <WorkloadSection {...card} />}
            {section === 'network' && <NetworkSection {...card} />}
            {section === 'storage' && <StorageSection {...card} />}
          </div>
        </div>
      </div>
      {sel && (
        <div className="drawer res-drawer">
          <Panel ont={ont} id={sel} onSelect={onSelect} onClose={() => onSelect(null)} onRecenter={onCenter} />
        </div>
      )}
    </div>
  );
}
