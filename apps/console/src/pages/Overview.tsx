import { partialLabel, usageState } from '../model/schema';
import { KIND_LABEL, SEVERITY_LABEL, type Category } from '../model/rules';
import { coverage } from '../model/tokenJudge';
import { kindCounts } from '../model/lineage';
import { useMemo } from 'react';
import { useManage } from '../custom';
import { allStrict, buildOntology, levelName, type Applied, type Ontology } from '../useOntology';

/** 판정하지 않은 까닭: 이 설치에 없는 설정 · 행위, 다 읽지 못한 원본(partial:), 아니면 원본 미연결 · 제품 판 확인 안 됨 */
const whyUnjudged = (u: { unread: string[]; missing?: string[] }) => {
  const miss = u.missing ?? [];
  const absent = miss.filter((x) => !x.startsWith('partial:')).map((x) => x.replace(/^[a-z]+:/, ''));
  const partial = miss.filter((x) => x.startsWith('partial:')).map((x) => partialLabel(x.slice('partial:'.length)));
  if (!u.unread.length && (absent.length || partial.length)) return [absent.length ? `이 설치에 없는 ${absent.join(', ')}` : '', partial.length ? `일부 수집 원본: ${partial.join(', ')}` : ''].filter(Boolean).join(' · ');
  return '수집 실패 원본이 있거나 제품 판 확인 안 됨';
};

interface Props {
  ont: Ontology;
  onGo: (page: 'map' | 'setup' | 'schema' | 'data' | 'flow' | 'resources', q?: Category | 'all') => void;
  onSelect: (id: string) => void;
}

export function Overview({ ont, onGo, onSelect }: Props) {
  const { world: w, findings, unjudged, data } = ont;
  const { changes } = useManage();
  const agents = w.ofType('Agent');
  const deployed = agents.filter((a) => a.props.stage === 'deployed').length;
  const acts = w.ofType('ApprovalAction');
  const req = acts.filter((a) => a.props.exists !== false && a.props.required).length;
  const kinds = { setting: 0, product: 0, ops: 0 } as Record<string, number>;
  findings.forEach((f) => (kinds[f.kind] += 1));
  const high = findings.filter((f) => f.severity === 'high').length;
  // 결재 대기: 진행 중인 결재 문서(로컬에서 올린 것 포함)와 가장 오래 기다린 일수
  const waiting = w.ofType('ApprovalRequest').filter((r) => r.props.status === 'pending');
  const longestWait = waiting.reduce((d, r) => Math.max(d, Number(r.props.waitDays) || 0), 0);
  // 토큰 한도: 한도 밖 사용자 · 활성 정책 · 경고만. 토큰 관리 뎁스가 없는 데이터에서는 타일을 그리지 않는다
  const token = useMemo(() => {
    if (!w.ofType('TokenDepth').length) return null;
    const c = coverage(w);
    return { uncovered: c.uncovered.length, warnOnly: c.warnOnly.length, active: w.ofType('TokenQuotaPolicy').filter((p) => p.props.active === true).length };
  }, [w]);
  // 자원 한도: 샌드박스 · 작업 공간의 한도 초과 · 임박 · 한도 없음과 보류 파일. 자원이 없는 데이터에서는 타일을 그리지 않는다
  const resource = useMemo(() => {
    const workspaces = w.ofType('Workspace');
    const all = [...w.ofType('AgentSandbox'), ...workspaces];
    if (!all.length) return null;
    const n = { over: 0, near: 0, ok: 0, unlimited: 0, unknown: 0 };
    all.forEach((r) => (n[usageState(r)] += 1));
    return { ...n, held: workspaces.reduce((s, r) => s + (Number(r.props.heldFiles) || 0), 0) };
  }, [w]);

  // 같은 데이터에 기준안 · 전체 강화를 적용했을 때 남는 공백(설정만 · 제품 보강까지). 로컬 변경은 수준마다 그 뒤에 적용한다(위쪽 타일과 같은 기준)
  const levels = useMemo(() => {
    const all = allStrict(data);
    const states: Applied[] = [{ withProduct: false, strict: [] }, { withProduct: true, strict: [] }, { withProduct: false, strict: all }, { withProduct: true, strict: all }];
    return [
      { id: 'now', name: levelName(data, null), fs: changes.length ? buildOntology(data, null, changes).findings : ont.baseFindings },
      ...states.map((a) => ({ id: levelName(data, a), name: levelName(data, a), fs: buildOntology(data, a, changes).findings })),
    ];
  }, [data, ont.baseFindings, changes]);

  return (
    <div className="page">
      <div className="tiles">
        <div className="tile">
          <div className="tile-label">에이전트</div>
          <div className="tile-value">{agents.length}</div>
          <div className="tile-sub" title={kindCounts(agents).map(([k, c]) => `${k} ${c}`).join(' · ')}>배포 {deployed} · 종류 {kindCounts(agents).length}</div>
        </div>
        <div className="tile">
          <div className="tile-label">결재 필수 행위</div>
          <div className="tile-value">{req}<span className="tile-of"> / {acts.length}</span></div>
          <div className="tile-sub">행위 없음 {acts.filter((a) => a.props.exists === false).length}</div>
        </div>
        <button className="tile tile-btn" onClick={() => onGo('map', 'all')}>
          <div className="tile-label">보완 항목</div>
          <div className="tile-value bad">{findings.length}</div>
          <div className="tile-sub">설정 {kinds.setting} · 제품 {kinds.product} · 운영 {kinds.ops}{unjudged.length ? ` · 판정 못 함 ${unjudged.length}` : ''}</div>
        </button>
        <button className="tile tile-btn" onClick={() => onGo('map', 'all')}>
          <div className="tile-label">위험 높음</div>
          <div className="tile-value">{high}</div>
        </button>
        {token && (
          <button className="tile tile-btn" onClick={() => onGo('resources')}>
            <div className="tile-label">토큰 한도 밖 사용자</div>
            <div className={`tile-value ${token.uncovered ? 'bad' : 'ok'}`}>{token.uncovered}<span className="tile-of">명</span></div>
            <div className="tile-sub">활성 정책 {token.active}</div>
          </button>
        )}
        {resource && (
          <button className="tile tile-btn" onClick={() => onGo('resources')}>
            <div className="tile-label">자원 한도 초과</div>
            <div className={`tile-value ${resource.over ? 'bad' : ''}`}>{resource.over}<span className="tile-of">개</span></div>
            <div className="tile-sub">임박 {resource.near}</div>
          </button>
        )}
        <button className="tile tile-btn" onClick={() => { window.location.hash = '#/desk/inbox'; }}>
          <div className="tile-label">결재 대기</div>
          <div className="tile-value">{waiting.length}<span className="tile-of">건</span></div>
          {waiting.length ? <div className="tile-sub">최장 {longestWait}일</div> : null}
        </button>
      </div>

        <section className="card">
          <div className="card-head">
            <h3>주요 보완 항목</h3>
            <button className="btn-text" onClick={() => onGo('map', 'all')}>온톨로지 맵에서 보기</button>
          </div>
          <table className="table ov-findings">
            <thead><tr><th>심각도</th><th>보완 항목</th><th>조치 구분</th></tr></thead>
            <tbody>
              {findings.slice(0, 10).map((f) => (
                <tr key={f.id} className="clickable" onClick={() => { onSelect(f.affected[0] ?? f.anchor ?? ''); onGo('map'); }}>
                  <td className={f.severity === 'high' ? 'bad-text' : 'muted'}>{SEVERITY_LABEL[f.severity]}</td>
                  <td>{f.title}</td>
                  <td className="muted">{KIND_LABEL[f.kind]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {findings.length > 10 && <div className="muted sm ov-more">외 {(findings.length - 10).toLocaleString('ko-KR')}건</div>}
          {unjudged.length > 0 && (
            <div className="muted sm ov-more">이번 판에 판정하지 않은 규칙 {unjudged.length}개: {unjudged.map((u) => `${u.title}(${whyUnjudged(u)})`).join(' · ')}</div>
          )}
          <div className="card-foot">
            <button className="btn primary" onClick={() => onGo('setup')}>체계 수립 시작</button>
          </div>
        </section>

      <section className="card">
        <div className="card-head">
          <h3>통제 수준별 보완 항목</h3>
          <button className="btn-text" onClick={() => onGo('setup')}>체계 수립</button>
        </div>
        <table className="table">
          <thead>
            <tr><th>통제 수준</th><th>보완 항목</th><th>위험 높음</th><th>설정으로 해결</th><th>제품 보강</th><th>운영 조치</th></tr>
          </thead>
          <tbody>
            {levels.map((b) => (
              <tr key={b.id}>
                <td><b>{b.name}</b></td>
                <td>{b.fs.length}</td>
                <td>{b.fs.filter((f) => f.severity === 'high').length}</td>
                <td>{b.fs.filter((f) => f.kind === 'setting').length}</td>
                <td>{b.fs.filter((f) => f.kind === 'product').length}</td>
                <td>{b.fs.filter((f) => f.kind === 'ops').length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
