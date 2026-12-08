// 실데이터 「바뀐 것」: 읽을 때마다 앞 판과 비교한 차이(증분)를 시간 순으로 보여 준다.
import { useEffect, useRef } from 'react';
import type { LiveSnapshot } from '../adapters/xgenAdmin';
import { OBJECT_TYPES, OT, fmtSetting, fmtValue, propLabel } from '../model/schema';

const TYPE = Object.fromEntries(OBJECT_TYPES.map((t) => [t.id, t.label]));
const t = (iso: string) => iso.slice(5, 16).replace('T', ' ');
const LIST_LIMIT = { changed: 8, added: 6, removed: 6, gaps: 4 };
type Item = { type: string; props: Record<string, unknown> };
/** 이름(title)이거나 지금 스키마에 있는 속성인가. 스키마에서 빠진 옛 속성의 변경은 보이지 않는다. */
const known = (o: Item | undefined, prop: string) => prop === 'title' || !!OT[o?.type ?? '']?.props.some((p) => p.key === prop);
/** 바뀐 값: 예 / 아니요, 값 목록 · 운영 설정 값의 이름, 숫자는 단위와 천 단위 구분으로 적는다. */
const val = (o: Item | undefined, prop: string, v: string) => {
  if (v === '') return '(빈 값)';
  if (v === 'true') return '예';
  if (v === 'false') return '아니요';
  const type = o?.type ?? '';
  if (type === 'Setting' && prop === 'value') return fmtSetting(v, typeof o?.props.key === 'string' ? o.props.key : undefined);
  const def = OT[type]?.props.find((p) => p.key === prop);
  // 목록 값은 비교할 때 「, 」로 이어 적혀 있다
  if (def?.options) return def.type === 'list' ? v.split(', ').map((x) => def.options![x] ?? x).join(' · ') : def.options[v] ?? v;
  return /^-?\d+(\.\d+)?$/.test(v) ? fmtValue(type, prop, Number(v)) : v;
};

/** 이번 판에 다 읽지 못한 원본: 일부만 읽은 목록(최근 몇 건 · 상한), 읽지 못한 원본 수, 그 가운데 앞 판 값을 이은 원본 */
const readNote = (snap: LiveSnapshot) => {
  const u = snap.unread;
  if (!u) return '';
  // 업무 이름으로 적는다: 그 원본이 만드는 종류와 그 원본을 읽는 관리 화면(내부 원본 키는 적지 않는다).
  // 같은 이름이 여럿이면(오류 로그 · 경고 로그 → 오류 묶음) 건수를 합쳐 한 번만 적는다. 이름을 모르는 원본(「수집 원본」)끼리는 합치지 않는다
  const name = (p: { type?: string; name?: string }) => {
    const ty = p.type ? TYPE[p.type] : undefined;
    const m = p.name?.split(' > ').pop();
    return ty && m ? `${ty}(${m})` : ty || m || '';
  };
  const sum = new Map<string, { n: string; kept: number; total: number | null }>();
  (u.partial ?? []).forEach((p, i) => {
    const key = name(p) || `#${i}`;
    const s = sum.get(key);
    sum.set(key, s ? { ...s, kept: s.kept + p.kept, total: s.total === null || p.total === null ? null : s.total + p.total } : { n: name(p) || '수집 원본', kept: p.kept, total: p.total });
  });
  const part = [...sum.values()].map((p) => `${p.n} ${p.total === null ? `${p.kept.toLocaleString('ko-KR')}건(전체 수 확인 못 함)` : `${p.total.toLocaleString('ko-KR')}건 중 ${p.kept.toLocaleString('ko-KR')}건`}`);
  const failed = Object.keys(u.failed ?? {}).length;
  // 앞 판 값을 이은 원본: 그 값 가운데 가장 오래된 것을 읽은 시각
  const kept = Object.values(u.carried ?? {}).sort()[0];
  return [part.length ? `일부 수집 원본: ${part.join(' · ')}` : '', failed ? `수집 실패 원본 ${failed}개` : '',
    kept ? `그 가운데 ${Object.keys(u.carried ?? {}).length}개는 이전 수집 값(${t(kept)} 기준)` : ''].filter(Boolean).join(' · ');
};
/** 읽지 못한 원본과 그 응답(마우스를 올리면 보인다). 앞 판 값을 이은 원본은 그 값을 읽은 시각 */
const failedOf = (snap: LiveSnapshot) => Object.entries(snap.unread?.failed ?? {})
  .map(([k, v]) => `${k} ${v}${snap.unread?.carried?.[k] ? ` · 이전 수집 값(${t(snap.unread.carried[k])} 기준)` : ''}`).join('\n') || undefined;

export function LivePanel({ snap, onClose, onPick: onSelect }: { snap: LiveSnapshot & { checkedAt?: string }; onClose: () => void; onPick: (id: string) => void }) {
  const objOf = new Map<string, Item>(snap.objects.map((o) => [o.id, o]));
  const close = useRef(onClose);
  close.current = onClose;
  // Esc 로 닫는다(관리 창이 떠 있으면 그 창이 먼저 받는다)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="live-panel" data-ui-id="ao-live" role="dialog" aria-label="변경 이력">
      <div className="live-head">
        <div>
          <b>변경 이력</b>
          <div className="muted sm">최근 변경 {t(snap.readAt)} · 최근 동기화 {t(snap.checkedAt ?? snap.readAt)}</div>
          {readNote(snap) && <div className="muted sm" title={failedOf(snap)}>{readNote(snap)}</div>}
        </div>
        <button data-ui-id="ao-live-close" className="btn-text" onClick={onClose}>닫기</button>
      </div>
      <div className="live-body">
        {snap.changes.map((c, i) => {
          const changed = c.changed.filter((x) => known(objOf.get(x.id), x.prop));
          const first = i === snap.changes.length - 1 && !c.removed.length && !c.changed.length;
          const hidden = Math.max(0, changed.length - LIST_LIMIT.changed) + Math.max(0, c.added.length - LIST_LIMIT.added) + Math.max(0, c.removed.length - LIST_LIMIT.removed);
          return (
            <div key={c.at + i} className="live-item">
              <div className="live-at">{t(c.at)}{first ? ' · 최초 동기화' : ''}</div>
              <div className="live-sum">
                <span>추가 {c.added.length.toLocaleString('ko-KR')}</span><span>삭제 {c.removed.length.toLocaleString('ko-KR')}</span><span>변경 {changed.length.toLocaleString('ko-KR')}</span>
                <span>Link +{c.links.added.toLocaleString('ko-KR')} −{c.links.removed.toLocaleString('ko-KR')}</span>
                {c.opened.length ? <span className="bad-text">보완 항목 추가 {c.opened.length.toLocaleString('ko-KR')}</span> : null}
                {c.closed.length ? <span>보완 항목 해소 {c.closed.length.toLocaleString('ko-KR')}</span> : null}
              </div>
              {!first ? (
                <ul className="live-list">
                  {changed.slice(0, LIST_LIMIT.changed).map((x, j) => {
                    const o = objOf.get(x.id);
                    return <li key={'c' + j}><button data-ui-id="ao-live-item" className="link" onClick={() => onSelect(x.id)}>{x.title}</button> · {x.prop === 'title' ? '이름' : propLabel(o?.type ?? '', x.prop)}: <s>{val(o, x.prop, x.from)}</s> → <b>{val(o, x.prop, x.to)}</b></li>;
                  })}
                  {c.added.slice(0, LIST_LIMIT.added).map((x) => <li key={'a' + x.id}>+ {TYPE[x.type] ?? x.type} <button data-ui-id="ao-live-item" className="link" onClick={() => onSelect(x.id)}>{x.title}</button></li>)}
                  {c.removed.slice(0, LIST_LIMIT.removed).map((x) => <li key={'r' + x.id}>− {TYPE[x.type] ?? x.type} {x.title}</li>)}
                  {c.opened.slice(0, LIST_LIMIT.gaps).map((x) => <li key={'o' + x} className="bad-text">보완 항목 추가 · {x}</li>)}
                  {c.closed.slice(0, LIST_LIMIT.gaps).map((x) => <li key={'d' + x}>보완 항목 해소 · {x}</li>)}
                  {hidden ? <li className="muted">외 {hidden.toLocaleString('ko-KR')}건</li> : null}
                  {!changed.length && !c.added.length && !c.removed.length && !c.opened.length && !c.closed.length ? <li className="muted">표시할 변경이 없습니다.</li> : null}
                </ul>
              ) : (
                <div className="muted sm">최초 동기화로 변경 이력이 없습니다.</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
