import { useEffect, useMemo, useState, type JSX } from 'react';
import { ABSTRACT_TYPES, ACTION_TYPES, AT, LINK_COLOR, LINK_TYPES, OBJECT_TYPES, OT, TYPE_PARENT, ancestors, inheritedProps } from '../model/schema';
import { CATEGORY_LABEL, RULES } from '../model/rules';
import { runChecks } from '../model/checks';
import type { Ontology } from '../useOntology';

type Tab = 'objects' | 'links' | 'actions' | 'rules' | 'checks' | 'menus';

export function SchemaPage({ ont, focusType }: { ont: Ontology; focusType?: string }) {
  const [tab, setTab] = useState<Tab>('objects');
  const [typeId, setTypeId] = useState(focusType ?? 'Agent');
  useEffect(() => { if (focusType) { setTypeId(focusType); setTab('objects'); } }, [focusType]);
  const checks = useMemo(() => runChecks(ont.world), [ont]);
  const passed = (cs: ReturnType<typeof runChecks>) => cs.filter((c) => !c.violations.length).length;

  const tabs: [Tab, string][] = [
    ['objects', `Object Type ${OBJECT_TYPES.length}`],
    ['links', `Link Type ${LINK_TYPES.length - 1}`],
    ['actions', `Action Type ${ont.world.ofType('ApprovalAction').length}`],
    ['rules', `규칙 ${RULES.length}`],
    ['checks', `정합성 검사 ${passed(checks)}/${checks.length}`],
    ['menus', `관리 화면 ${ont.data.menus.length}`],
  ];

  return (
    <div className="page">
      <div className="subtabs">
        {tabs.map(([k, v]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{v}</button>
        ))}
      </div>

      {tab === 'objects' && (
        <div className="schema-split">
          <div className="card type-list">
            <TypeTree selected={typeId} onSelect={setTypeId} counts={(id) => ont.world.ofType(id).length} />
          </div>
          {AT[typeId] ? <AbstractDetail id={typeId} onSelect={setTypeId} ont={ont} /> : <TypeDetail id={typeId} onSelect={setTypeId} />}
        </div>
      )}

      {tab === 'links' && (
        <div className="card">
          <table className="table">
            <thead><tr><th>Link Type</th><th>그룹</th><th>출발 타입</th><th>도착 타입</th><th>다중도</th><th>원천</th><th>건수</th></tr></thead>
            <tbody>
              {LINK_TYPES.map((l) => (
                <tr key={l.id}>
                  <td><b>{l.label}</b> <span className="mono muted">{l.id}</span>{l.quiet ? <div className="muted sm">선택한 경우에만 맵에 표시</div> : null}{l.group === 'gap' ? <div className="muted sm">규칙 판정으로 생성</div> : null}</td>
                  <td><span className="edge-swatch" style={{ background: LINK_COLOR[l.group], borderStyle: l.group === 'gap' ? 'dashed' : 'solid' }} />{l.group}</td>
                  <td className="sm">{l.from.map((x) => OT[x]?.label ?? '모든 타입').join(' · ')}</td>
                  <td className="sm">{l.to.map((x) => OT[x]?.label ?? '통제 타입').join(' · ')}</td>
                  <td>{l.card}</td>
                  <td className="mono sm">{l.source}</td>
                  <td>{l.group === 'gap' ? ont.findings.reduce((s, f) => s + f.affected.length, 0) : ont.world.links.filter((x) => x.type === l.id).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'actions' && (
        <div className="card">
          {/* 이 설치의 결재 대상 행위(데이터): 제품에 있는가 · 결재 필수 · 결재선 고정 · 대상 종류(그 행위에 걸린 항목의 종류). 콘솔이 정한 행위 정의(변경 내용 · 기준안)는 key 가 같을 때만 곁들인다 */}
          <table className="table">
            <thead><tr><th>행위</th><th>대상</th><th>이 설치</th><th>변경 내용(콘솔 정의)</th><th>기준안(콘솔 정의)</th></tr></thead>
            <tbody>
              {ont.world.ofType('ApprovalAction').map((o) => {
                const key = String(o.props.key ?? '');
                const def = ACTION_TYPES.find((a) => a.key === key);
                const targets = [...new Set(ont.world.in(o.id, 'gatedBy').map((x) => (x.type === 'ResourceKind' && x.props.instanceType ? String(x.props.instanceType) : x.type)))];
                const state = o.props.exists === false ? '제품에 없음' : [o.props.required === true ? '결재 필수' : '결재 필수 꺼짐', o.props.lineLocked === true ? '결재선 고정' : '', o.props.alwaysRequired === true ? '요청 자체가 결재' : ''].filter(Boolean).join(' · ');
                return (
                  <tr key={o.id}>
                    <td><b>{o.title}</b> <span className="mono muted">{key}</span>{o.props.domain ? <span className="muted sm"> · {String(o.props.domain)}</span> : null}</td>
                    <td>{targets.map((t) => OT[t]?.label ?? t).join(' · ') || <span className="muted">대상 확인 안 됨</span>}</td>
                    <td className={`sm ${o.props.exists === false ? 'bad-text' : ''}`}>{state}</td>
                    <td className="sm">{def?.effect ?? <span className="muted">콘솔 정의 없음</span>}</td>
                    <td className="sm">{def?.baseline ?? ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'rules' && (
        <div className="card">
          <table className="table">
            <thead><tr><th>규칙</th><th>분류</th><th>조건</th><th className="num">현행</th></tr></thead>
            <tbody>
              {RULES.map((r) => {
                const g = ont.findings.filter((f) => f.rule === r.id).length;
                return (
                  <tr key={r.id}>
                    <td><b>{r.title}</b> <span className="mono muted">{r.id}</span></td>
                    <td className="sm">{CATEGORY_LABEL[r.category]}</td>
                    <td className="sm">{r.when}</td>
                    <td className="num">{g ? `${g.toLocaleString('ko-KR')}건` : <span className="muted">-</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'checks' && (
        <div className="card">
          <table className="table">
            <thead><tr><th>검사</th><th>검사 내용</th><th>결과</th></tr></thead>
            <tbody>
              {checks.map((c) => {
                const cell = (x: typeof c) => x.violations.length
                  ? <div><span className={`chip ${x.level === 'error' ? 'chip-bad' : 'chip-warn'}`}>{x.violations.length}건</span><div className="muted sm">{x.violations.slice(0, 3).map((v) => `${v.obj ?? `${v.link?.from}→${v.link?.to}`}: ${v.msg}`).join(' / ')}</div></div>
                  : <span className="muted">통과</span>;
                return (
                  <tr key={c.id}>
                    <td><b>{c.label}</b>{c.level === 'warn' ? <span className="muted sm"> (경고)</span> : null}</td>
                    <td className="sm">{c.desc}</td>
                    <td>{cell(c)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'menus' && (
        <div className="card">
          <table className="table menu-map">
            <thead><tr><th>관리 화면</th><th>Object Type</th></tr></thead>
            <tbody>
              {ont.data.menus.map((m) => (
                <tr key={m.menu}>
                  <td className="menu-name">{m.menu}</td>
                  <td className="menu-types">{m.types.map((t) => OT[t].label).join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function TypeTree({ selected, onSelect, counts }: { selected: string; onSelect: (id: string) => void; counts: (id: string) => number }) {
  const childrenOf = (id: string) => [
    ...ABSTRACT_TYPES.filter((a) => a.parent === id).map((a) => ({ id: a.id, abs: true })),
    ...OBJECT_TYPES.filter((t) => TYPE_PARENT[t.id] === id).map((t) => ({ id: t.id, abs: false })),
  ];
  const sum = (id: string): number => (AT[id] ? childrenOf(id).reduce((acc, c) => acc + sum(c.id), 0) : counts(id));
  const node = (id: string, abs: boolean, depth: number): JSX.Element => {
    const label = abs ? AT[id].label : OT[id].label;
    const n = sum(id);
    return (
      <div key={id}>
        <button className={`type-item ${selected === id ? 'on' : ''} ${abs ? 'abs' : ''}`} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => onSelect(id)}>
          <span>{label}</span>
          <span className="muted sm right">{n}</span>
        </button>
        {childrenOf(id).map((c) => node(c.id, c.abs, depth + 1))}
      </div>
    );
  };
  return <div className="type-tree">{node('GovObject', true, 0)}</div>;
}

function Crumb({ id, onSelect }: { id: string; onSelect: (id: string) => void }) {
  const chain = [...ancestors(id)].reverse();
  return (
    <div className="crumb">
      {chain.map((a) => (
        <span key={a.id}><button className="link-btn" onClick={() => onSelect(a.id)}>{a.label}</button> › </span>
      ))}
      <b>{AT[id]?.label ?? OT[id]?.label}</b>
    </div>
  );
}

function AbstractDetail({ id, onSelect, ont }: { id: string; onSelect: (id: string) => void; ont: Ontology }) {
  const a = AT[id];
  const subs = ABSTRACT_TYPES.filter((x) => x.parent === id);
  const leaves = OBJECT_TYPES.filter((t) => TYPE_PARENT[t.id] === id);
  const below = (pid: string): string[] => [...OBJECT_TYPES.filter((t) => TYPE_PARENT[t.id] === pid).map((t) => t.id), ...ABSTRACT_TYPES.filter((x) => x.parent === pid).flatMap((x) => below(x.id))];
  const all = below(id);
  return (
    <div className="card">
      <Crumb id={id} onSelect={onSelect} />
      <div className="card-head"><h3>{a.label} <span className="muted sm">상위 분류</span></h3></div>
      <p>{a.desc}</p>
      {(a.props?.length || inheritedProps(id).length) ? (
        <>
          <h4 className="sub-h">공통 속성</h4>
          <table className="table">
            <thead><tr><th>키</th><th>이름</th><th>형식</th><th>정의 위치</th></tr></thead>
            <tbody>
              {[...inheritedProps(id), ...(a.props ?? []).map((prop) => ({ from: a, prop }))].map(({ from, prop }) => (
                <tr key={from.id + prop.key}><td className="mono">{prop.key}</td><td>{prop.label}{prop.desc ? <div className="muted sm">{prop.desc}</div> : null}</td><td className="mono">{prop.type}</td><td>{from.label}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      {a.links?.length ? (
        <>
          <h4 className="sub-h">공통 Link Type</h4>
          <div>{a.links.map((l) => <span key={l} className="type-chip">{LINK_TYPES.find((x) => x.id === l)?.label} <span className="mono muted">{l}</span></span>)}</div>
        </>
      ) : null}
      <h4 className="sub-h">하위 분류 · 타입</h4>
      <table className="table">
        <thead><tr><th>이름</th><th>종류</th><th>설명</th><th>건수</th></tr></thead>
        <tbody>
          {subs.map((s) => {
            const ids = below(s.id);
            return (
              <tr key={s.id} className="clickable" onClick={() => onSelect(s.id)}>
                <td><b>{s.label}</b></td><td>상위 분류</td><td className="sm">{s.desc}</td>
                <td>{ids.reduce((n, t) => n + ont.world.ofType(t).length, 0)}</td>
              </tr>
            );
          })}
          {leaves.map((t) => (
            <tr key={t.id} className="clickable" onClick={() => onSelect(t.id)}>
              <td><b>{t.label}</b> <span className="mono muted">{t.apiName}</span></td>
              <td>Object Type</td><td className="sm">{t.desc}</td>
              <td>{ont.world.ofType(t.id).length}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted sm note">하위 Object Type {all.length}개 · 전체 {all.reduce((n, t) => n + ont.world.ofType(t).length, 0)}개</p>
    </div>
  );
}

function TypeDetail({ id, onSelect }: { id: string; onSelect: (id: string) => void }) {
  const t = OT[id];
  const inh = inheritedProps(id);
  return (
    <div className="card">
      <Crumb id={id} onSelect={onSelect} />
      <div className="card-head">
        <h3>{t.label} <span className="mono muted">{t.apiName}</span></h3>
        <span className="muted">원천 <span className="mono">{t.source}</span></span>
      </div>
      <p>{t.desc}</p>
      <h4 className="sub-h">속성</h4>
      <table className="table">
        <thead><tr><th>키</th><th>이름</th><th>형식</th><th>값</th><th>원천</th></tr></thead>
        <tbody>
          {inh.map(({ from, prop }) => (
            <tr key={'i' + prop.key} className="inherited">
              <td className="mono">{prop.key}{prop.required ? <span className="req"> 필수</span> : null}</td>
              <td>{prop.label} <span className="muted sm">({from.label} 상속)</span></td>
              <td className="mono">{prop.type}</td><td className="sm">-</td><td className="sm">-</td>
            </tr>
          ))}
          {t.props.map((p) => (
            <tr key={p.key}>
              <td className="mono">{p.key}{p.required ? <span className="req"> 필수</span> : null}</td>
              <td>{p.label}{p.desc ? <div className="muted sm">{p.desc}</div> : null}</td>
              <td className="mono">{p.type}</td>
              <td className="sm">{p.options ? Object.entries(p.options).map(([k, v]) => `${v}(${k})`).join(' · ') : '-'}</td>
              <td className="mono sm">{p.source ?? '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h4 className="sub-h">Link Type</h4>
      <table className="table">
        <thead><tr><th>방향</th><th>Link Type</th><th>상대 타입</th><th>다중도</th></tr></thead>
        <tbody>
          {LINK_TYPES.filter((l) => l.from.includes(t.id)).map((l) => (
            <tr key={'o' + l.id}><td>출발</td><td><b>{l.label}</b> <span className="mono muted">{l.id}</span></td><td>{l.to.map((x) => OT[x]?.label ?? x).join(' · ')}</td><td>{l.card}</td></tr>
          ))}
          {LINK_TYPES.filter((l) => l.to.includes(t.id)).map((l) => (
            <tr key={'i' + l.id}><td>도착</td><td><b>{l.label}</b> <span className="mono muted">{l.id}</span></td><td>{l.from.map((x) => OT[x]?.label ?? x).join(' · ')}</td><td>{l.card}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
