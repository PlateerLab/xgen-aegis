// 제품 보강 과제: 규칙이 「제품 보강」으로 가른 공백을 레포 단위 과제로. 지금 사례에서 그 규칙이 몇 건인지 함께 보여 준다.
import { useState } from 'react';
import { TASKS, taskCovers } from '../model/tasks';
import type { Ontology } from '../useOntology';

export function TasksPage({ ont }: { ont: Ontology }) {
  const [open, setOpen] = useState<string | null>(null);
  const count = (t: (typeof TASKS)[number]) => ont.findings.filter((f) => taskCovers(t, f)).reduce((n, f) => n + Math.max(1, f.affected.length), 0);
  const productGaps = ont.findings.filter((f) => f.kind === 'product');
  const loose = productGaps.filter((f) => !TASKS.some((t) => taskCovers(t, f)));
  return (
    <div className="page">
      {loose.length ? <div className="lead"><p className="muted sm">과제 미지정 제품 보강: {loose.map((f) => f.title).join(', ')}</p></div> : null}
      <table className="table tasks">
        <thead><tr><th>번호</th><th>과제</th><th>저장소</th><th>규모</th><th className="num">해당 대상</th></tr></thead>
        <tbody>
          {TASKS.map((t) => {
            const n = count(t);
            return [
              <tr key={t.id} className={`clickable ${open === t.id ? 'on' : ''}`} onClick={() => setOpen(open === t.id ? null : t.id)}>
                <td className="mono">{t.id}</td>
                <td><b>{t.title}</b></td>
                <td className="muted sm">{t.repo}</td>
                <td>{t.size}</td>
                <td className="num">{t.rules.length ? (n ? n.toLocaleString('ko-KR') : <span className="muted">0</span>) : <span className="muted sm">규칙 없음</span>}</td>
              </tr>,
              open === t.id ? (
                <tr key={t.id + '-d'} className="task-detail">
                  <td />
                  <td colSpan={4}>
                    <dl className="task-dl">
                      <dt>문제</dt><dd>{t.problem}</dd>
                      <dt>근거</dt><dd className="mono sm">{t.evidence}</dd>
                      <dt>개선 방향</dt><dd>{t.direction}</dd>
                      <dt>완료 기준</dt><dd>{t.done}</dd>
                      {t.rules.length ? <><dt>규칙</dt><dd className="mono sm">{t.rules.join(', ')}</dd></> : null}
                    </dl>
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}
