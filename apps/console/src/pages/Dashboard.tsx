import { useEffect, useMemo, useRef, useState } from 'react';
import type { LiveSnapshot } from '../adapters/xgenAdmin';
import { KIND_LABEL, SEVERITY_LABEL, basisNoteOf, partialNoteOf } from '../model/rules';
import { roleLayer, rolesOf, type RoleLayer } from '../model/roleLayer';
import { OT } from '../model/schema';
import { kindCounts } from '../model/lineage';
import { VIEWPOINTS, viewpointOf } from '../model/viewpoint';
import type { Obj } from '../model/world';
import { host } from '../host';
import type { RunResult } from '../model/manage';
import { ChatPanel, type ChatCommand, type ChatIntent } from '../ui/ChatPanel';
import { ManageScreen, screenReqOf, type ScreenOpen, type ScreenReq } from '../ui/ManageScreen';
import { Panel } from '../ui/Panel';
import { ResizeHandle, useWidth } from '../ui/resize';
import { scopeOntology, type Ontology } from '../useOntology';

// 대시보드: 이 화면의 첫 화면. 설치 한 벌을 숫자와 표로 본다(그래프 탭은 같은 판을 그림으로 본다).
// 담당자(model/viewpoint.ts)를 고르면 그 담당자가 맡는 화면 · 항목 · 통제 공백만 센다. 「역할별 권한 현황」 표는 제품 역할(조회 메뉴 · 변경 권한 · 감독 범위의 사람과 에이전트 · 허용 자원)이고, 행을 누르면 그 역할의 상세를 아래에 펼친다
// 오른쪽은 그래프 탭과 같은 대화(같은 대화 기록): 답 · 제안 · 조치하기 · 결재를 여기서 하고, 관리 화면 창은 왼쪽 본문 자리에 뜬다(붙인 곳에 그 관리 화면이 있으면 그 화면)

interface Props {
  /** 설치 전체 판(역할별 권한 현황 · 전체 수치) */
  ont: Ontology;
  live: LiveSnapshot & { checkedAt?: string };
  /** 설치가 담당자별 보기를 켰나(설치 파일 console.roleLayers): 꺼져 있으면 담당자 칩 · 역할별 권한 현황을 두지 않는다 */
  roleView?: boolean;
  /** 담당자 관점 id(없으면 전체) */
  role: string | null;
  onRole: (id: string | null) => void;
  /** 대화 · 조치 · 숫자가 쓰는 판(담당자로 보는 중이면 그 범위). 넘기지 않으면 여기서 좁힌다 */
  view?: Ontology;
  selected: string | null;
  onPick: (id: string | null) => void;
  /** 그 항목을 가운데로 그래프 탭의 사용자별 탐색을 연다 */
  onCenter: (id: string) => void;
  /** 그래프 탭으로 간다(대화의 보기 · 그룹 · 전체 화면 말은 그 탭에서 한다). q 는 그 탭 대화에 넣을 보완 항목 질문 */
  onGo: (c?: ChatCommand, q?: 'all') => void;
  /** 그래프 탭에서 제품 역할 하나를 고른다 */
  onLens: (roleId: string) => void;
  /** 조작 단추 · 결재 · 상세가 부른 제품 화면(custom.tsx 의 open) */
  screenReq?: { id: number; open: ScreenOpen } | null;
}

const t = (iso?: string) => (iso ? iso.slice(5, 16).replace('T', ' ') : '');
const n = (x: number) => x.toLocaleString('ko-KR');
/** 항목들을 종류 이름으로 세어 많은 순 「종류 수」 */
const byType = (xs: Obj[]) => {
  const m = new Map<string, number>();
  xs.forEach((x) => m.set(x.type, (m.get(x.type) ?? 0) + 1));
  return [...m].sort((a, b) => b[1] - a[1]).map(([ty, c]) => ({ label: OT[ty]?.label ?? ty, count: c }));
};

export function Dashboard({ ont, live, roleView = true, role, onRole, view: scoped, selected, onPick: onSelect, onCenter, onGo, onLens, screenReq = null }: Props) {
  const { world: w, findings, unjudged } = ont;
  // 대화 · 조치 · 담당자 수치가 쓰는 판(담당자로 보는 중이면 그 범위)
  const view = useMemo(() => scoped ?? scopeOntology(ont, role), [scoped, ont, role]);
  const [intent, setIntent] = useState<ChatIntent | null>(null);
  const [screen, setScreen] = useState<ScreenReq | null>(null);
  // 대화 열 너비: 왼쪽 가장자리를 끌어 바꾸고 브라우저에 남긴다
  const chatW = useWidth('ops-intel-dash-chat-w', 400, 320, () => Math.max(360, window.innerWidth * 0.6));
  const [detail, setDetail] = useState(false);
  // 이 화면 안 조작이 끝난 결과(대화에 잇는다)
  const [opDone, setOpDone] = useState<{ id: number; r: RunResult } | null>(null);
  // 제품 관리 화면 창의 자리(왼쪽 본문). 창은 문서 맨 위에 이 자리 크기로 뜬다
  const slot = useRef<HTMLDivElement>(null);
  const Real = host().screen?.Render;
  const realSel = selected && view.world.has(selected) ? selected : null;
  useEffect(() => { if (!selected) setDetail(false); }, [selected]);
  const openScreen = (r: ScreenOpen) => {
    const req = screenReqOf(view, r);
    if (!req) return;
    if (req.focus) onSelect(req.focus);
    setScreen(req);
  };
  useEffect(() => { if (screenReq) openScreen(screenReq.open); }, [screenReq?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 항목을 고르고 상세(속성 · 연결 · 조작)를 연다. 대화에도 그 항목의 이어 묻기가 뜬다 */
  const showItem = (id: string) => { if (!view.world.has(id)) return; onSelect(id); setDetail(true); };
  /** 대화에 질문을 넣는다(답 · 관리 화면 창 · 조치하기) */
  const ask = (text: string) => setIntent({ id: Date.now(), text });
  // 대화의 화면 말: 「화면 닫아」 · 「처음으로」 는 여기서, 보기 · 그룹 · 전체 화면 말은 그래프 탭에서 한다
  const command = (c: ChatCommand) => {
    if ('screen' in c || 'reset' in c) { setScreen(null); setDetail(false); }
    else onGo(c);
  };

  const roles = useMemo(() => rolesOf(w), [w]);
  const layers = useMemo(() => roles.map((r) => roleLayer(w, r.id, findings)).filter((x): x is RoleLayer => !!x), [w, roles, findings]);
  const vp = viewpointOf(role);
  // 「역할별 권한 현황」 표에서 펼친 제품 역할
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
        <div className="page dash" data-ui-id="ao-dashboard">
          <div className="dash-head">
            <div>
              <h2>{vp ? `${vp.label} 현황` : '전체 현황'}</h2>
              <div className="muted sm">
                데이터 기준 {t(live.readAt)} · 최종 확인 {t(live.checkedAt ?? live.readAt)}
                {live.structure?.front ? ` · 프론트 ${live.structure.front}` : ''}
                {failed ? ` · 수집 실패 ${failed}개${carried ? `(이전 수집 값 ${carried})` : ''}` : ''}
                {partial ? ` · 일부 수집 ${partial}개` : ''}
              </div>
            </div>
          </div>

          {roleView && <div className="dash-roles" role="group" aria-label="담당자별 보기">
            <button data-ui-id="ao-dash-role-all" type="button" aria-pressed={!vp} className={`chip-btn ${!vp ? 'on' : ''}`} onClick={() => onRole(null)}>전체</button>
            {VIEWPOINTS.map((v) => (
              <button data-ui-id="ao-dash-role" key={v.id} type="button" title={v.desc} aria-pressed={vp?.id === v.id} className={`chip-btn ${vp?.id === v.id ? 'on' : ''}`} onClick={() => onRole(v.id)}>{v.label}</button>
            ))}
          </div>}
          {vp && <div className="muted sm dash-desc">{vp.desc}</div>}

          {vp ? (
            <div className="tiles">
              <div className="tile"><div className="tile-label">담당 관리 메뉴</div><div className="tile-value">{n(view.data.menus.length)}</div></div>
              <div className="tile"><div className="tile-label">관리 대상</div><div className="tile-value">{n(sw.objects.length)}</div><div className="tile-sub">{byType(sw.objects).slice(0, 3).map((x) => `${x.label} ${n(x.count)}`).join(' · ')}</div></div>
              <button data-ui-id="ao-dash-gaps" type="button" className="tile tile-btn" title="대화에서 보완 항목과 조치를 봅니다" onClick={() => ask('보완 항목 전체')}>
                <div className="tile-label">보완 항목</div><div className={`tile-value ${view.findings.length ? 'bad' : 'ok'}`}>{n(view.findings.length)}</div>
                <div className="tile-sub">위험 높음 {n(view.findings.filter((f) => f.severity === 'high').length)}</div>
              </button>
              <button data-ui-id="ao-dash-waiting" type="button" className="tile tile-btn" title="대화에서 결재 대기 건을 봅니다" onClick={() => ask('결재 대기')}><div className="tile-label">결재 대기</div><div className="tile-value">{n(vpWaiting)}<span className="tile-of">건</span></div></button>
            </div>
          ) : (
            <div className="tiles">
              <div className="tile"><div className="tile-label">사용자</div><div className="tile-value">{n(people.length)}</div><div className="tile-sub">역할 미지정 {n(noRole)}</div></div>
              <div className="tile"><div className="tile-label">역할</div><div className="tile-value">{n(roles.length)}</div><div className="tile-sub">감독 관계 {n(w.links.filter((x) => x.type === 'supervises').length)}</div></div>
              <div className="tile"><div className="tile-label">에이전트</div><div className="tile-value">{n(agents.length)}</div><div className="tile-sub" title={kindCounts(agents).map(([k, c]) => `${k} ${n(c)}`).join(' · ')}>배포됨 {n(deployed)} · 종류 {n(kindCounts(agents).length)}</div></div>
              <button data-ui-id="ao-dash-gaps" type="button" className="tile tile-btn" title="대화에서 보완 항목과 조치를 봅니다" onClick={() => ask('보완 항목 전체')}>
                <div className="tile-label">보완 항목</div><div className={`tile-value ${findings.length ? 'bad' : 'ok'}`}>{n(findings.length)}</div>
                <div className="tile-sub">위험 높음 {n(high)}{unjudged.length ? ` · 판정 불가 ${n(unjudged.length)}` : ''}</div>
              </button>
              <div className="tile"><div className="tile-label">관리 권한</div><div className="tile-value">{n(w.ofType('ManageRight').length)}</div><div className="tile-sub">변경 가능 통제 {n(w.links.filter((x) => x.type === 'governs').length)}</div></div>
              <button data-ui-id="ao-dash-waiting" type="button" className="tile tile-btn" title="대화에서 결재 대기 건을 봅니다" onClick={() => ask('결재 대기')}><div className="tile-label">결재 대기</div><div className="tile-value">{n(waiting)}<span className="tile-of">건</span></div></button>
              <div className="tile"><div className="tile-label">데이터 분류</div><div className="tile-value">{n(w.ofType('DataCategory').length)}</div></div>
              <div className="tile"><div className="tile-label">도구 묶음</div><div className="tile-value">{n(w.ofType('ToolBundle').length)}</div><div className="tile-sub">역할 허용 {n(w.links.filter((x) => x.type === 'allows').length)}</div></div>
            </div>
          )}

          {roleView && !vp && layers.length > 0 && (
            <section className="card">
              <div className="card-head"><h3>역할별 권한 현황</h3><span className="muted sm">행을 선택하면 상세 권한을 표시합니다</span></div>
              <div className="dash-scroll">
                <table className="table dash-layers">
                  <thead>
                    <tr>
                      <th>역할</th><th>구성원</th><th>하위 역할</th><th>조회 메뉴</th><th>변경 권한</th><th>조회 전용</th>
                      <th>관할 에이전트</th><th>도구 묶음</th><th>모델</th><th>데이터 분류</th><th>보완 항목</th>
                    </tr>
                  </thead>
                  <tbody>
                    {layers.map((l) => (
                      <tr data-ui-id="ao-dash-layer-row" key={l.role.id} className={`clickable ${cur?.role.id === l.role.id ? 'sel' : ''}`} onClick={() => setRoleRow(cur?.role.id === l.role.id ? null : l.role.id)}>
                        <td><b>{l.role.title}</b></td>
                        <td>{n(l.members.length)}</td>
                        <td>{l.supervises.map((r) => r.title).join(', ') || <span className="muted">없음</span>}</td>
                        <td>{n(l.menus.length)}</td>
                        <td>
                          <div className="dash-bar" title={`변경 권한 ${n(l.canChange.length)}개`}>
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
                역할 관리의 조회 · 변경 권한과 감독 관계를 기준으로 계산했습니다. 사용자별 예외 권한과 슈퍼유저는 사용자 상세에서 확인하세요.
              </div>
            </section>
          )}

          {roleView && !vp && cur && (
            <div className="dash-grid">
              <section className="card">
                <div className="card-head"><h3>{cur.role.title} · 감독 관계</h3><button data-ui-id="ao-dash-lens" type="button" className="btn-text" onClick={() => onLens(cur.role.id)}>그래프에서 보기</button></div>
                <div className="dash-kv"><span className="muted">하위 역할</span>{cur.supervises.map((r) => <button data-ui-id="ao-dash-layer-role" key={r.id} type="button" className="chip-btn" onClick={() => setRoleRow(r.id)}>{r.title}</button>)}{!cur.supervises.length && <span className="muted">없음</span>}</div>
                <div className="dash-kv"><span className="muted">상위 역할</span>{cur.supervisedBy.map((r) => <button data-ui-id="ao-dash-layer-role" key={r.id} type="button" className="chip-btn" onClick={() => setRoleRow(r.id)}>{r.title}</button>)}{!cur.supervisedBy.length && <span className="muted">없음</span>}</div>
                <div className="card-head dash-sub"><h3>조회 메뉴 {n(cur.menus.length)}</h3></div>
                <ul className="dash-list">{cur.menus.map((m) => <li key={m}>{m}</li>)}</ul>
              </section>
              <section className="card">
                <div className="card-head"><h3>변경 권한 {n(cur.canChange.length)}</h3></div>
                <table className="table"><tbody>{byType(cur.canChange).map((x) => <tr key={x.label}><td>{x.label}</td><td className="num">{n(x.count)}</td></tr>)}</tbody></table>
                <div className="card-head dash-sub"><h3>조회 전용 {n(cur.viewOnly.length)}</h3></div>
                <table className="table"><tbody>{byType(cur.viewOnly).map((x) => <tr key={x.label}><td>{x.label}</td><td className="num">{n(x.count)}</td></tr>)}</tbody></table>
              </section>
              <section className="card">
                <div className="card-head"><h3>허용 자원</h3></div>
                {([['도구 묶음', cur.bundles], ['모델', cur.models], ['데이터 분류', cur.dataCategories], ['토큰 한도 정책', cur.quotas]] as const).map(([label, xs]) => (
                  <div key={label} className="dash-kv">
                    <span className="muted">{label}</span>
                    {xs.map((x) => <button data-ui-id="ao-dash-layer-item" key={x.id} type="button" className="chip-btn" onClick={() => showItem(x.id)}>{x.title}</button>)}
                    {!xs.length && <span className="muted">없음</span>}
                  </div>
                ))}
              </section>
            </div>
          )}

          <section className="card">
            <div className="card-head">
              <h3>{vp ? `담당 보완 항목 ${n(gaps.length)}` : '주요 보완 항목'}</h3>
              <button data-ui-id="ao-dash-map" type="button" className="btn-text" onClick={() => onGo(undefined, 'all')}>그래프에서 보기</button>
            </div>
            <table className="table ov-findings">
              <thead><tr><th>위험도</th><th>보완 항목</th><th>조치 유형</th></tr></thead>
              <tbody>
                {gaps.slice(0, 12).map((f) => (
                  <tr data-ui-id="ao-dash-gap-row" key={f.id} className="clickable" title="대화에서 이 보완 항목과 조치를 봅니다" onClick={() => ask(f.title)}>
                    <td className={f.severity === 'high' ? 'bad-text' : 'muted'}>{SEVERITY_LABEL[f.severity]}</td>
                    <td>
                      {f.title}
                      {/* 근거 판(코드 사실의 판 확인) · 일부만 읽은 원본으로 낸 공백 */}
                      {basisNoteOf(w, f) || partialNoteOf(f) ? (
                        <div className="muted sm">{[basisNoteOf(w, f), partialNoteOf(f)].filter(Boolean).join(' · ')}</div>
                      ) : null}
                    </td>
                    <td className="muted">{KIND_LABEL[f.kind]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {gaps.length > 12 && <div className="muted sm ov-more">외 {n(gaps.length - 12)}건</div>}
            {!vp && unjudged.length > 0 && <div className="muted sm ov-more">판정 불가 규칙 {n(unjudged.length)}개</div>}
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
        {screen && (Real && host().screen?.has(screen.route)
          ? (
            <>
              <div ref={slot} className="rs-slot" aria-hidden="true" />
              <Real ont={view} req={screen} anchor={slot} onClose={() => setScreen(null)} onPick={(id) => onSelect(id)} />
            </>
          )
          : <ManageScreen ont={view} req={screen} onClose={() => setScreen(null)} onSelect={(id) => onSelect(id)} onDetail={showItem} onDone={(r) => setOpDone({ id: Date.now(), r })} />)}
        {detail && realSel && (
          <aside className="dash-side ctl-side">
            <Panel ont={view} id={realSel} onSelect={onSelect} onClose={() => setDetail(false)} onRecenter={onCenter} fill />
          </aside>
        )}
      </div>
      <aside className="dash-chat" aria-label="대화" style={{ width: chatW.width }}>
        <ResizeHandle size={chatW} label="대화 너비" />
        <ChatPanel side ont={view} selected={realSel} onSelect={onSelect} onFocus={() => undefined} focused={false} onCommand={command} onScreen={openScreen} screenOpen={!!screen} intent={intent} opDone={opDone} />
      </aside>
    </div>
  );
}
