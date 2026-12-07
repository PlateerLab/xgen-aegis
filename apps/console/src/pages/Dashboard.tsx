import { useEffect, useMemo, useState } from 'react';
import { KIND_LABEL, SEVERITY_LABEL, partialNoteOf } from '../model/rules';
import { roleLayer, rolesOf, type RoleLayer } from '../model/roleLayer';
import { OT } from '../model/schema';
import { VIEWPOINTS, viewpointOf } from '../model/viewpoint';
import type { Obj } from '../model/world';
import type { LiveSnapshot } from '../adapters/xgenAdmin';
import type { Ontology } from '../useOntology';
import type { RunResult } from '../model/manage';
import { ChatPanel, type ChatIntent } from '../ui/ChatPanel';
import { ManageScreen, screenReqOf, type ScreenOpen, type ScreenReq } from '../ui/ManageScreen';
import { Panel } from '../ui/Panel';

// 대시보드: 설치 한 벌을 숫자와 표로 본다(그래프가 첫 화면이 아닌 설치의 첫 화면, 설치 파일 console.home).
// 역할(담당자, model/viewpoint.ts)을 고르면 그 담당자가 맡는 화면 · 항목 · 통제 공백만 센다(머리 줄의 보는 역할과 같은 고르기).
// 「역할별 층」 표는 제품 역할(보는 메뉴 · 바꾸는 통제 · 감독 범위의 사람과 에이전트 · 허용된 도구 · 모델 · 데이터)이고, 행을 누르면 그 역할의 층을 아래에 펼친다(onLens 는 관제 그래프에서)
// 오른쪽은 관제와 같은 대화(같은 대화 기록): 답의 결과 창 · 제안 적용 · 관리 화면 조작 · 결재 · 항목 상세 조작을 대시보드에서 한다

interface Props {
  ont: Ontology;
  live: LiveSnapshot & { checkedAt?: string };
  /** 설치가 보는 역할을 켰나(설치 파일 console.roleLayers): 꺼져 있으면 역할 칩 · 제품 역할별 층을 두지 않는다 */
  roleView: boolean;
  /** 보는 역할(담당자 관점 id) */
  role: string | null;
  onRole: (id: string | null) => void;
  /** 관제 그래프에서 제품 역할 하나의 층을 본다 */
  onLens: (id: string) => void;
  /** 대화 · 조치 · 숫자가 쓰는 판(역할로 보는 중이면 그 범위) */
  view: Ontology;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** 사람 중심으로 관제 그래프에서 보기 */
  onCenter: (id: string) => void;
  onGo: (page: 'map', q?: 'all') => void;
}

const t = (iso?: string) => (iso ? iso.slice(5, 16).replace('T', ' ') : '');
const n = (x: number) => x.toLocaleString('ko-KR');
/** 항목들을 종류 이름으로 세어 많은 순 「종류 수」 */
const byType = (xs: Obj[]) => {
  const m = new Map<string, number>();
  xs.forEach((x) => m.set(x.type, (m.get(x.type) ?? 0) + 1));
  return [...m].sort((a, b) => b[1] - a[1]).map(([ty, c]) => ({ label: OT[ty]?.label ?? ty, count: c }));
};

export function Dashboard({ ont, live, roleView, role, onRole, onLens, view, selected, onSelect, onCenter, onGo }: Props) {
  const { world: w, findings, unjudged } = ont;
  // 대화 · 관리 화면 창 · 항목 상세(관제 화면과 같은 동작)
  const [intent, setIntent] = useState<ChatIntent | null>(null);
  const [screen, setScreen] = useState<ScreenReq | null>(null);
  const [opDone, setOpDone] = useState<{ id: number; r: RunResult } | null>(null);
  const [detail, setDetail] = useState(false);
  const realSel = selected && view.world.has(selected) ? selected : null;
  useEffect(() => { if (!selected) setDetail(false); }, [selected]);
  const openScreen = (r: ScreenOpen) => {
    const req = screenReqOf(view, r);
    if (!req) return;
    if (req.focus) onSelect(req.focus);
    setScreen(req);
  };
  /** 항목을 고르고 상세(속성 · 연결 · 조작)를 연다. 대화창에도 그 항목의 이어 묻기 · 조작이 뜬다 */
  const showItem = (id: string) => { if (!view.world.has(id)) return; onSelect(id); setDetail(true); };
  /** 대화에 질문을 넣는다(답 · 결과 창 · 조치하기) */
  const ask = (text: string) => setIntent({ id: Date.now(), text });
  const roles = useMemo(() => rolesOf(w), [w]);
  const layers = useMemo(() => roles.map((r) => roleLayer(w, r.id, findings)).filter((x): x is RoleLayer => !!x), [w, roles, findings]);
  const vp = viewpointOf(role);
  // 「역할별 층」 표에서 펼친 제품 역할
  const [roleRow, setRoleRow] = useState<string | null>(null);
  const cur = roleRow ? layers.find((l) => l.role.id === roleRow) ?? null : null;
  const sw = view.world;
  const vpWaiting = sw.ofType('ApprovalRequest').filter((r) => r.props.status === 'pending').length;
  const people = w.ofType('Person');
  const agents = w.ofType('Agent');
  const deployed = agents.filter((a) => a.props.stage === 'deployed').length;
  const high = findings.filter((f) => f.severity === 'high').length;
  const waiting = w.ofType('ApprovalRequest').filter((r) => r.props.status === 'pending').length;
  const unread = live.unread;
  const failed = Object.keys(unread?.failed ?? {}).length;
  const carried = Object.keys(unread?.carried ?? {}).length;
  const partial = (unread?.partial ?? []).length;
  const maxChange = Math.max(1, ...layers.map((l) => l.canChange.length));
  const noRole = people.filter((p) => !w.out(p.id, 'hasRole').length && p.props.isSuperuser !== true).length;
  const gaps = vp ? view.findings : findings;

  return (
    <div className="dash-wrap">
      <div className="dash-main">
    <div className="page dash">
      <div className="dash-head">
        <div>
          <h2>{vp ? `${vp.label} 대시보드` : '설치 대시보드'}</h2>
          <div className="muted sm">
            데이터 기준 {t(live.readAt)} · 최종 확인 {t(live.checkedAt ?? live.readAt)}
            {live.structure?.front ? ` · 프론트 ${live.structure.front}` : ''}
            {failed ? ` · 수집 실패 ${failed}개${carried ? `(이전 수집 값 ${carried})` : ''}` : ''}
            {partial ? ` · 일부 수집 ${partial}개` : ''}
          </div>
        </div>
      </div>

      {roleView && (
        <div className="dash-roles" role="tablist" aria-label="역할로 보기">
          <button type="button" role="tab" aria-selected={!vp} className={`chip-btn ${!vp ? 'on' : ''}`} onClick={() => onRole(null)}>전체</button>
          {VIEWPOINTS.map((v) => (
            <button key={v.id} type="button" role="tab" title={v.desc} aria-selected={vp?.id === v.id} className={`chip-btn ${vp?.id === v.id ? 'on' : ''}`} onClick={() => onRole(v.id)}>{v.label}</button>
          ))}
        </div>
      )}
      {vp && <div className="muted sm">{vp.desc}</div>}

      {vp ? (
        <div className="tiles">
          <div className="tile"><div className="tile-label">맡는 관리 화면</div><div className="tile-value">{n(view.data.menus.length)}</div></div>
          <div className="tile"><div className="tile-label">다루는 항목</div><div className="tile-value">{n(sw.objects.length)}</div><div className="tile-sub">{byType(sw.objects).slice(0, 3).map((x) => `${x.label} ${n(x.count)}`).join(' · ')}</div></div>
          <button className="tile tile-btn" title="대화에서 보완 항목과 조치를 봅니다" onClick={() => ask('보완 항목 전체')}>
            <div className="tile-label">보완 항목</div><div className={`tile-value ${view.findings.length ? 'bad' : 'ok'}`}>{n(view.findings.length)}</div>
            <div className="tile-sub">위험 높음 {n(view.findings.filter((f) => f.severity === 'high').length)}</div>
          </button>
          <button className="tile tile-btn" title="대화에서 결재 대기 건을 보고 결재합니다" onClick={() => ask('결재 대기')}><div className="tile-label">결재 대기</div><div className="tile-value">{n(vpWaiting)}<span className="tile-of">건</span></div></button>
        </div>
      ) : (
        <div className="tiles">
          <div className="tile"><div className="tile-label">사용자</div><div className="tile-value">{n(people.length)}</div><div className="tile-sub">역할 없음 {n(noRole)}</div></div>
          <div className="tile"><div className="tile-label">역할</div><div className="tile-value">{n(roles.length)}</div><div className="tile-sub">감독 관계 {n(w.links.filter((x) => x.type === 'supervises').length)}</div></div>
          <div className="tile"><div className="tile-label">에이전트</div><div className="tile-value">{n(agents.length)}</div><div className="tile-sub">배포 {n(deployed)}</div></div>
          <button className="tile tile-btn" title="대화에서 보완 항목과 조치를 봅니다" onClick={() => ask('보완 항목 전체')}>
            <div className="tile-label">보완 항목</div><div className={`tile-value ${findings.length ? 'bad' : 'ok'}`}>{n(findings.length)}</div>
            <div className="tile-sub">위험 높음 {n(high)}{unjudged.length ? ` · 판정 못 함 ${n(unjudged.length)}` : ''}</div>
          </button>
          <div className="tile"><div className="tile-label">관리 권한</div><div className="tile-value">{n(w.ofType('ManageRight').length)}</div><div className="tile-sub">바꾸는 통제 {n(w.links.filter((x) => x.type === 'governs').length)}</div></div>
          <button className="tile tile-btn" title="대화에서 결재 대기 건을 보고 결재합니다" onClick={() => ask('결재 대기')}><div className="tile-label">결재 대기</div><div className="tile-value">{n(waiting)}<span className="tile-of">건</span></div></button>
          <div className="tile"><div className="tile-label">데이터 분류</div><div className="tile-value">{n(w.ofType('DataCategory').length)}</div></div>
          <div className="tile"><div className="tile-label">도구 묶음</div><div className="tile-value">{n(w.ofType('ToolBundle').length)}</div><div className="tile-sub">역할에 허용 {n(w.links.filter((x) => x.type === 'allows').length)}</div></div>
        </div>
      )}

      {roleView && !vp && layers.length > 0 && (
        <section className="card">
          <div className="card-head"><h3>제품 역할별 층</h3><span className="muted sm">행을 누르면 그 역할의 층을 아래에 펼칩니다</span></div>
          <div className="dash-scroll">
          <table className="table dash-layers">
            <thead>
              <tr>
                <th>역할</th><th>구성원</th><th>감독하는 역할</th><th>보는 메뉴</th><th>바꾸는 통제</th><th>보기만</th>
                <th>범위 에이전트</th><th>도구 묶음</th><th>모델</th><th>데이터 분류</th><th>범위 안 보완 항목</th>
              </tr>
            </thead>
            <tbody>
              {layers.map((l) => (
                <tr key={l.role.id} className={`clickable ${cur?.role.id === l.role.id ? 'sel' : ''}`} onClick={() => setRoleRow(cur?.role.id === l.role.id ? null : l.role.id)}>
                  <td><b>{l.role.title}</b></td>
                  <td>{n(l.members.length)}</td>
                  <td>{l.supervises.map((r) => r.title).join(', ') || <span className="muted">없음</span>}</td>
                  <td>{n(l.menus.length)}</td>
                  <td>
                    <div className="dash-bar" title={`바꾸는 통제 ${n(l.canChange.length)}개`}>
                      <span style={{ width: `${(l.canChange.length / maxChange) * 100}%` }} />
                      <em>{n(l.canChange.length)}</em>
                    </div>
                  </td>
                  <td>{n(l.viewOnly.length)}</td>
                  <td>{n(l.agents.length)}</td>
                  <td>{n(l.bundles.length)}</td>
                  <td>{n(l.models.length)}</td>
                  <td>{n(l.dataCategories.length)}</td>
                  <td className={l.gaps.some((f) => f.severity === 'high') ? 'bad-text' : ''}>{n(l.gaps.length)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <div className="muted sm ov-more">
            제품 권한 계산을 그래프로 따라 한 값입니다: 역할의 조회 · 변경 권한, 감독 관계는 바로 아래 역할 한 단계, 에이전트는 범위 사람이 가진 것과 그 역할에 공유된 것.
            사람마다 따로 준 · 막은 권한과 슈퍼유저는 사람 항목에서 봅니다.
          </div>
        </section>
      )}

      {roleView && !vp && cur && (
        <div className="dash-grid">
          <section className="card">
            <div className="card-head"><h3>「{cur.role.title}」 감독 관계</h3><button className="btn-text" onClick={() => onLens(cur.role.id)}>관제 그래프에서 이 층 보기</button></div>
            <div className="dash-kv"><span className="muted">이 역할이 감독</span>{cur.supervises.map((r) => <button key={r.id} className="chip-btn" onClick={() => setRoleRow(r.id)}>{r.title}</button>)}{!cur.supervises.length && <span className="muted">없음</span>}</div>
            <div className="dash-kv"><span className="muted">이 역할을 감독</span>{cur.supervisedBy.map((r) => <button key={r.id} className="chip-btn" onClick={() => setRoleRow(r.id)}>{r.title}</button>)}{!cur.supervisedBy.length && <span className="muted">없음</span>}</div>
            <div className="card-head dash-sub"><h3>보는 관리 메뉴 {n(cur.menus.length)}</h3></div>
            <ul className="dash-list">{cur.menus.map((m) => <li key={m}>{m}</li>)}</ul>
          </section>
          <section className="card">
            <div className="card-head"><h3>바꾸는 통제 {n(cur.canChange.length)}</h3></div>
            <table className="table"><tbody>{byType(cur.canChange).map((x) => <tr key={x.label}><td>{x.label}</td><td className="num">{n(x.count)}</td></tr>)}</tbody></table>
            <div className="card-head dash-sub"><h3>보기만 {n(cur.viewOnly.length)}</h3></div>
            <table className="table"><tbody>{byType(cur.viewOnly).map((x) => <tr key={x.label}><td>{x.label}</td><td className="num">{n(x.count)}</td></tr>)}</tbody></table>
          </section>
          <section className="card">
            <div className="card-head"><h3>허용된 것</h3></div>
            {[['도구 묶음', cur.bundles], ['모델', cur.models], ['데이터 분류', cur.dataCategories], ['토큰 한도 정책', cur.quotas]].map(([label, xs]) => (
              <div key={label as string} className="dash-kv">
                <span className="muted">{label as string}</span>
                {(xs as Obj[]).map((x) => <button key={x.id} className="chip-btn" onClick={() => showItem(x.id)}>{x.title}</button>)}
                {!(xs as Obj[]).length && <span className="muted">없음</span>}
              </div>
            ))}
          </section>
        </div>
      )}

      <section className="card">
        <div className="card-head">
          <h3>{vp ? `맡는 보완 항목 ${n(gaps.length)}` : '주요 보완 항목'}</h3>
          <button className="btn-text" onClick={() => onGo('map', 'all')}>관제 그래프에서 보기</button>
        </div>
        <table className="table ov-findings">
          <thead><tr><th>심각도</th><th>보완 항목</th><th>조치 구분</th></tr></thead>
          <tbody>
            {gaps.slice(0, 12).map((f) => (
              <tr key={f.id} className="clickable" title="대화에서 이 보완 항목과 조치를 봅니다" onClick={() => ask(f.title)}>
                <td className={f.severity === 'high' ? 'bad-text' : 'muted'}>{SEVERITY_LABEL[f.severity]}</td>
                <td>
                  {f.title}
                  {/* 일부만 읽은 원본으로 낸 공백 */}
                  {partialNoteOf(f) ? <div className="muted sm">{partialNoteOf(f)}</div> : null}
                </td>
                <td className="muted">{KIND_LABEL[f.kind]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {gaps.length > 12 && <div className="muted sm ov-more">외 {n(gaps.length - 12)}건</div>}
        {!vp && unjudged.length > 0 &&<div className="muted sm ov-more">이번 판에 판정하지 않은 규칙 {n(unjudged.length)}개(사유는 개요 화면)</div>}
      </section>

      {!vp && live.changes?.length > 0 && (
        <section className="card">
          <div className="card-head"><h3>최근 변경</h3></div>
          <table className="table">
            <thead><tr><th>기준 시각</th><th>추가</th><th>삭제</th><th>변경</th><th>보완 항목 추가</th><th>보완 항목 해소</th></tr></thead>
            <tbody>
              {live.changes.slice(0, 5).map((c) => (
                <tr key={c.at}><td>{t(c.at)}</td><td>{n(c.added.length)}</td><td>{n(c.removed.length)}</td><td>{n(c.changed.length)}</td><td>{n(c.opened?.length ?? 0)}</td><td>{n(c.closed?.length ?? 0)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
        {screen && (
          <ManageScreen ont={view} req={screen} onClose={() => setScreen(null)} onSelect={(id) => onSelect(id)} onDetail={showItem} onDone={(r) => setOpDone({ id: Date.now(), r })} />
        )}
        {detail && realSel && (
          <aside className="dash-side ctl-side">
            <Panel ont={view} id={realSel} onSelect={(id) => onSelect(id)} onClose={() => setDetail(false)} onRecenter={onCenter} fill />
          </aside>
        )}
      </div>
      <aside className="dash-chat" aria-label="대화">
        <ChatPanel side ont={view} selected={realSel} onSelect={(id) => onSelect(id)} onFocus={() => undefined} focused={false} onCommand={() => onGo('map')} intent={intent} onScreen={openScreen} opDone={opDone} />
      </aside>
    </div>
  );
}
