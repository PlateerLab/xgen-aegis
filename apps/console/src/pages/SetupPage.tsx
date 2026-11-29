import { useMemo, useState } from 'react';
import { useManage } from '../custom';
import { evaluate } from '../model/rules';
import { applyPatches, diff, type DiffRow } from '../model/world';
import { KIND_LABEL, RULES, SEVERITY_LABEL } from '../model/rules';
import { levelName, patchesOf, type Applied, type Ontology } from '../useOntology';
import { approvalSteps, type ApprovalStep } from '../ui/Panel';

interface Props {
  ont: Ontology;
  applied: Applied | null;
  onApply: (a: Applied) => void;
  onReset: () => void;
  onGo: (page: 'map' | 'matrix') => void;
}

const STEPS = ['통제 수준 선택', '결재 담당자 확인', '변경 사항 미리보기', '적용'];

const ruleTitle = (id: string) => RULES.find((r) => r.id === id)?.title ?? id;

// 적용 체크리스트(CSV, 엑셀에서 바로 열림): 화면 경로 순서대로 「지금 값 → 바꿀 값」과 수준 · 선행 조건 · 확인 칸, 적용 뒤에도 남는 것
function downloadChecklist(caseName: string, level: string, rows: (DiffRow & { levelLabel: string; pending: string[] })[], left: { title: string; fix: string; kind: string; where: string }[]) {
  const q = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['순서', '화면', '항목', '현재 값', '변경 값', '구분', '수준', '선행 조건', '확인'].map(q).join(',')];
  [...rows].sort((a, b) => a.where.localeCompare(b.where)).forEach((r, i) => lines.push([String(i + 1), r.where, r.item, r.before, r.after, KIND_LABEL[r.kind] ?? r.kind, r.levelLabel, r.pending.map(ruleTitle).join(' · '), ''].map(q).join(',')));
  lines.push('');
  lines.push(['잔여 통제 공백', '화면', '통제 공백', '조치', '', '구분', ''].map(q).join(','));
  left.forEach((f, i) => lines.push([String(i + 1), f.where, f.title, f.fix, '', KIND_LABEL[f.kind as keyof typeof KIND_LABEL] ?? f.kind, ''].map(q).join(',')));
  const blob = new Blob([String.fromCharCode(0xfeff) + lines.join(String.fromCharCode(13, 10))], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${caseName} 적용 체크리스트 · ${level}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function SetupPage({ ont, applied, onApply, onReset, onGo }: Props) {
  const { data, base } = ont;
  const localChanges = useManage().changes.length;
  const bl = data.baseline;
  const [step, setStep] = useState(0);
  const [strict, setStrict] = useState<string[]>(applied?.strict ?? []);
  const [withProduct, setWithProduct] = useState(applied?.withProduct ?? false);
  const [showBase, setShowBase] = useState(false);
  const choice: Applied = useMemo(() => ({ withProduct, strict }), [withProduct, strict]);
  const level = levelName(data, choice);
  const patches = useMemo(() => patchesOf(data, choice), [data, choice]);
  const preview = useMemo(() => {
    const w = applyPatches(data, patches);
    const after = evaluate(w);
    const before = evaluate(base);
    const rows = diff(base, patches);
    const closed = before.filter((f) => !after.some((a) => a.id === f.id && a.title === f.title));
    return { after, before, rows, closed };
  }, [data, base, patches]);

  // 선행 조건 중 현행에 통제 공백이 남아 있는 규칙
  const pending = (req?: string[]) => (req ?? []).filter((r) => ont.baseFindings.some((f) => f.rule === r));
  const optionLabel = (id?: string) => bl.options.find((o) => o.id === id)?.label ?? id ?? '';
  const levelOf = (r: DiffRow) => (r.tier === 'strict' ? optionLabel(r.option) : '기준안');
  const count = (ps: typeof bl.patches) => `설정 ${ps.filter((p) => p.kind === 'setting').length}건 · 제품 보강 ${ps.filter((p) => p.kind === 'product').length}건`;
  const allIds = bl.options.map((o) => o.id);
  const allOn = allIds.length > 0 && allIds.every((id) => strict.includes(id));
  const toggle = (id: string) => setStrict((s) => allIds.filter((x) => (x === id ? !s.includes(id) : s.includes(x))));

  const lines = base.ofType('ApprovalLine');
  const person = (p: { title: string; props: Record<string, unknown> }) => (p.props.department ? `${p.title}(${String(p.props.department)})` : p.title);
  // 지정 방식: 역할이 있으면 역할, 사용자가 있으면 사용자 지정, 비운 차례만 있으면 요청자 지정
  const howOf = (steps: ApprovalStep[]) => [...new Set(steps.map((s) => (!s.who ? '요청자 지정' : s.who.type === 'Role' ? '역할' : '사용자 지정')))].join(' · ') || '-';
  const roleApprover = withProduct && patches.some((p) => p.op === 'set' && p.prop === 'approverType' && p.value === 'role');

  const isApplied = !!applied && applied.withProduct === withProduct && applied.strict.length === strict.length && strict.every((id) => applied.strict.includes(id));

  return (
    <div className="page">
      <ol className="stepper">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''}>
            <button onClick={() => setStep(i)}><span className="step-no">{i + 1}</span>{s}</button>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <section className="card">
          <div className="card-head"><h3>기준안</h3><span className="muted">{data.name}</span></div>
          <div className="preset on">
            <div className="preset-sum">{bl.summary}</div>
            {showBase ? <ul>{bl.bullets.map((b) => <li key={b}>{b}</li>)}</ul> : null}
            <div className="muted sm">
              {count(bl.patches.filter((p) => (p.tier ?? 'base') === 'base'))}
              <button type="button" className="btn-text sm" style={{ marginLeft: 8 }} onClick={() => setShowBase(!showBase)}>{showBase ? '접기' : `항목 ${bl.bullets.length}개 보기`}</button>
            </div>
          </div>

          <h4 className="sub-h">
            강화 선택
            <button className="btn-text" style={{ marginLeft: 10 }} onClick={() => setStrict(allOn ? [] : allIds)}>{allOn ? '강화 해제' : '전체 강화'}</button>
          </h4>
          <div className="presets">
            {bl.options.map((o) => {
              const ps = bl.patches.filter((p) => p.tier === 'strict' && p.option === o.id);
              const left = pending([...new Set(ps.flatMap((p) => p.requires ?? []))]);
              const on = strict.includes(o.id);
              return (
                <label key={o.id} className={`preset ${on ? 'on' : ''}`} title={o.desc}>
                  <div className="preset-name"><input type="checkbox" checked={on} onChange={() => toggle(o.id)} /> {o.label}</div>
                  <div className="muted sm note">{count(ps)}</div>
                  {left.length > 0 && <div className="sm bad-text">먼저 정리할 것: {left.map(ruleTitle).join(' · ')}</div>}
                </label>
              );
            })}
          </div>
          <label className="check">
            <input type="checkbox" checked={withProduct} onChange={(e) => setWithProduct(e.target.checked)} />
            제품 보강 항목 포함
          </label>
          <div className="card-foot"><button className="btn primary" onClick={() => setStep(1)}>다음</button></div>
        </section>
      )}

      {step === 1 && (
        <section className="card">
          <div className="card-head">
            <h3>결재 담당자 확인</h3>
          </div>
          <table className="table">
            <thead><tr><th>결재선</th><th>차례</th><th>지정 방식</th><th>차례별 결재자</th></tr></thead>
            <tbody>
              {lines.map((l) => {
                const steps = approvalSteps(base, l);
                return (
                  <tr key={l.id}>
                    <td><b>{l.title}</b></td>
                    <td>{steps.length ? `${steps.length}단계` : '-'}</td>
                    <td>{howOf(steps)}{roleApprover && l.props.approverType !== 'role' ? <div className="muted sm">제품 보강 적용 시 역할</div> : null}</td>
                    <td>
                      {steps.length ? steps.map((s) => (
                        <div key={s.order} className="resolve">
                          {s.order}차 {!s.who ? <span className="muted">요청 시 요청자가 지정</span>
                            : s.who.type !== 'Role' ? person(s.who)
                              : <>{s.who.title} <span className="muted">· </span>{s.members.length ? s.members.map(person).join(', ') : <span className="bad-text">담당자 없음</span>}{s.members.length > 1 ? <span className="muted sm"> · 기안자 부서 기준 선택</span> : null}</>}
                        </div>
                      )) : <span className="muted">결재자가 지정되지 않았습니다.</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="card-foot">
            <button className="btn" onClick={() => setStep(0)}>이전</button>
            <button className="btn primary" onClick={() => setStep(2)}>다음</button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="card">
          <div className="card-head">
            <h3>변경 사항 미리보기</h3>
            <span className="muted">{level} · 통제 공백 {preview.before.length} → {preview.after.length}</span>
            <button className="btn" onClick={() => downloadChecklist(data.name, level, preview.rows.map((r) => ({ ...r, levelLabel: levelOf(r), pending: pending(r.requires) })), preview.after)}>적용 체크리스트 다운로드</button>
          </div>
          {localChanges > 0 && <p className="muted sm" style={{ margin: '0 0 10px' }}>로컬 변경 {localChanges}건은 통제 수준 적용 뒤에 적용됩니다.</p>}
          <div className="tiles small">
            <div className="tile"><div className="tile-label">해소되는 통제 공백</div><div className="tile-value ok">{preview.closed.length}</div></div>
            <div className="tile"><div className="tile-label">잔여 · 설정으로 해결</div><div className="tile-value">{preview.after.filter((f) => f.kind === 'setting').length}</div></div>
            <div className="tile"><div className="tile-label">잔여 · 제품 보강</div><div className="tile-value">{preview.after.filter((f) => f.kind === 'product').length}</div></div>
            <div className="tile"><div className="tile-label">잔여 · 운영 조치</div><div className="tile-value">{preview.after.filter((f) => f.kind === 'ops').length}</div></div>
          </div>
          <table className="table diff">
            <thead><tr><th>화면</th><th>항목</th><th>현재 값</th><th>변경 값</th><th>구분</th><th>수준</th></tr></thead>
            <tbody>
              {preview.rows.map((r, i) => {
                const left = pending(r.requires);
                return (
                  <tr key={i}>
                    <td className="muted">{r.where}</td>
                    <td>
                      {r.item}
                      {left.length > 0 && <div className="muted sm">먼저 정리할 것: {left.map(ruleTitle).join(' · ')}</div>}
                    </td>
                    <td className="before">{r.before}</td>
                    <td className="after">{r.after}</td>
                    <td className="sm">{KIND_LABEL[r.kind]}</td>
                    <td className="sm">{levelOf(r)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {preview.after.length > 0 && (
            <>
              <h4 className="sub-h">잔여 통제 공백</h4>
              <ul className="finding-list">
                {preview.after.map((f) => (
                  <li key={f.id}><span className={`sm ${f.severity === 'high' ? 'bad-text' : 'muted'}`}>{SEVERITY_LABEL[f.severity]}</span>{f.title}</li>
                ))}
              </ul>
            </>
          )}
          <div className="card-foot">
            <button className="btn" onClick={() => setStep(1)}>이전</button>
            <button className="btn primary" onClick={() => setStep(3)}>다음</button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="card">
          <div className="card-head"><h3>적용</h3><span className="muted">실제 설정은 바뀌지 않습니다</span></div>
          {isApplied ? (
            <div className="applied">
              <div className="applied-title">적용 완료</div>
              <p>통제 공백이 {preview.before.length}건에서 {preview.after.length}건으로 변경되었습니다.</p>
              <div className="card-foot left">
                <button className="btn primary" onClick={() => onGo('map')}>온톨로지 맵 보기</button>
                <button className="btn" onClick={() => onGo('matrix')}>통제 매트릭스 보기</button>
                <button className="btn danger" onClick={onReset}>현행으로 되돌리기</button>
              </div>
            </div>
          ) : (
            <div className="applied">
              <p>{level} 적용 시 항목 {preview.rows.length}개가 변경되고 통제 공백 {preview.closed.length}건이 해소됩니다.</p>
              <div className="card-foot left">
                <button className="btn primary" onClick={() => onApply(choice)}>적용</button>
                <button className="btn" onClick={() => setStep(2)}>이전</button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
