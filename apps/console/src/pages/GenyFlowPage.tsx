import { useState } from 'react';
import { CONTROL_KIND, ENTRIES, FLOW, SOURCES, VERIFIED, type ControlKind } from '../model/genyFlow';
import { OT } from '../model/schema';
import { ROUTES, TOKEN_STEPS, type RouteFact, type TokenRoute } from '../model/tokenJudge';
import type { Ontology } from '../useOntology';

const ROUTE_PAYER: Record<RouteFact['payer'], string> = { runner: '실행한 사용자', owner: '주인' };
const ROUTE_LAYERS: Record<RouteFact['layers'], string> = { entry_node: '입구와 노드', both: '두 층 동시', general: '모든 모델만' };
// 지배 군을 정하는 단계(TOKEN_STEPS 의 no). 이 줄에 뎁스를 판정 우선순위 순으로 보여 준다
const GROUP_STEP = 5;

export function GenyFlowPage({ ont, onFocus }: { ont: Ontology; onFocus: (typeOrId: string) => void }) {
  const [kind, setKind] = useState<ControlKind | null>(null);
  // 단계는 제목만 보이고 누르면 펼친다. 통제 구분을 고르면 걸린 단계를 모두 펼친다
  const [openStep, setOpenStep] = useState<number | null>(null);
  const shown = FLOW.filter((s) => !kind || s.controls.some((c) => c.kind === kind));
  const depths = ont.world.ofType('TokenDepth')
    .filter((d) => Number(d.props.priority) > 0)
    .sort((a, b) => Number(a.props.priority) - Number(b.props.priority));
  return (
    <div className="page">
      <div className="card">
        <div className="card-head">
          <h3>실행 단계별 통제 지점</h3>
          <div className="legend">
            {(Object.keys(CONTROL_KIND) as ControlKind[]).map((k) => (
              <button key={k} className={`legend-item ${!kind || kind === k ? 'on' : ''}`} onClick={() => setKind(kind === k ? null : k)}>{CONTROL_KIND[k].label}</button>
            ))}
          </div>
        </div>
        <ol className="flow">
          {shown.map((s) => {
            const open = !!kind || openStep === s.no;
            const none = s.controls.filter((c) => c.state === 'none').length;
            return (
            <li key={s.no} className={`flow-step ${open ? 'open' : ''}`}>
              <div className="flow-no">{s.no}</div>
              <div className="flow-body">
                <button type="button" className="flow-title flow-toggle" aria-expanded={open} onClick={() => setOpenStep(openStep === s.no ? null : s.no)}>
                  {s.title}
                  <span className="flow-count muted sm">통제 {s.controls.length}{none ? <span className="bad-text"> · 없음 {none}</span> : null}</span>
                </button>
                {open ? (
                <>
                <div className="flow-what">{s.what} <span className="muted sm mono">{s.where}</span></div>
                {s.controls.filter((c) => !kind || c.kind === kind).map((c, i) => (
                  <div key={i} className={`flow-ctrl state-${c.state}`} title={c.ref}>
                    <span className="flow-kind">{CONTROL_KIND[c.kind].label}</span>
                    <span className="flow-ctrl-text">{c.text}</span>
                    <span className={`chip ${c.state === 'on' ? 'chip-ok' : c.state === 'off' ? 'chip-warn' : c.state === 'none' ? 'chip-bad' : 'chip-muted'}`}>
                      {c.state === 'on' ? '기본 사용' : c.state === 'off' ? '기본 미사용' : c.state === 'none' ? '없음' : '설정에 따름'}
                    </span>
                    {c.current && <span className="chip chip-muted">현재 값 · {c.current(ont.world)}</span>}
                  </div>
                ))}
                {s.types?.length ? (
                  <div className="flow-types">
                    <span className="muted sm">관련 타입</span>
                    {s.types.map((t) => (
                      <button key={t} className="type-chip as-btn" onClick={() => onFocus(t)}>{OT[t]?.label ?? t}</button>
                    ))}
                  </div>
                ) : null}
                </>
                ) : null}
              </div>
            </li>
            );
          })}
        </ol>
      </div>

      <div className="card">
        <div className="card-head"><h3>진입 경로별 차이</h3></div>
        <table className="table">
          <thead><tr><th>진입 경로</th><th>실행 버전</th><th>실행 신원</th><th>도구 차이</th><th>결재</th><th>할당량</th></tr></thead>
          <tbody>
            {ENTRIES.map((e) => (
              <tr key={e.name}><td><b>{e.name}</b></td><td className="sm">{e.version}</td><td className="sm">{e.identity}</td><td className="sm">{e.tools}</td><td className="sm">{e.approval}</td><td className="sm">{e.quota}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <div className="card-head"><h3>토큰 한도 판정 순서</h3></div>
        <ol className="steps" start={TOKEN_STEPS[0].no} style={{ marginBottom: 14 }}>
          {TOKEN_STEPS.map((s) => (
            <li key={s.no}>
              {s.title}
              {s.no === GROUP_STEP && depths.length > 0 && (
                <div className="flow-types">
                  {depths.map((d, i) => (
                    <span key={d.id}>
                      {i > 0 && <span className="muted sm">→ </span>}
                      <button className="type-chip as-btn" onClick={() => onFocus('TokenDepth')}>{d.title}</button>
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
        <table className="table">
          <thead><tr><th>경로</th><th>할당량 주체</th><th>판정 층</th><th>판정 실패한 경우</th><th>슈퍼유저</th></tr></thead>
          <tbody>
            {(Object.keys(ROUTES) as TokenRoute[]).map((k) => (
              <tr key={k}>
                <td><b>{ROUTES[k].label}</b><div className="mono muted sm">{ROUTES[k].ref}</div></td>
                <td className="sm">{ROUTE_PAYER[ROUTES[k].payer]}</td>
                <td className="sm">{ROUTE_LAYERS[ROUTES[k].layers]}</td>
                <td><span className={`chip ${ROUTES[k].failOpen ? 'chip-warn' : 'chip-ok'}`}>{ROUTES[k].failOpen ? '통과' : '막음'}</span></td>
                <td><span className={`chip ${ROUTES[k].superuserExempt ? 'chip-warn' : 'chip-muted'}`}>{ROUTES[k].superuserExempt ? '면제' : '판정 대상'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <div className="card-head"><h3>코드 검증 결과</h3></div>
        <table className="table">
          <thead><tr><th>검증 항목</th><th>출처</th><th>결과</th><th>근거</th><th>지식 그래프 반영</th></tr></thead>
          <tbody>
            {VERIFIED.map((v) => (
              <tr key={v.claim}>
                <td>{v.claim}</td>
                <td className="sm">{v.from}</td>
                <td><span className={`chip ${v.result === 'TRUE' ? 'chip-ok' : v.result === 'FALSE' ? 'chip-bad' : 'chip-warn'}`}>{v.result === 'TRUE' ? '일치' : v.result === 'FALSE' ? '불일치 · 수정' : '부분 일치'}</span></td>
                <td className="sm">{v.evidence}</td>
                <td className="sm">{v.ontology}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <div className="card-head"><h3>구성 요소 버전</h3></div>
        <table className="table">
          <thead><tr><th>저장소</th><th>위치</th><th>버전</th><th>역할</th></tr></thead>
          <tbody>
            {SOURCES.map((s) => (
              <tr key={s.repo}><td><b>{s.repo}</b></td><td className="sm">{s.host}</td><td className="mono">{s.version}</td><td className="sm">{s.role}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
