// 스키마 정합성 검사: 데이터가 스키마(타입 · 속성 · 형 · 값 목록 · 링크 정의역/치역 · 다중도)를 지키는가.
// 화면의 「스키마 > 정합성 검사」와 배포 전 검사 스크립트가 같은 함수를 쓴다.

import { LT, OT, TYPE_PARENT, inheritedProps } from './schema';
import type { Link, World } from './world';

export interface Violation {
  obj?: string;
  link?: Link;
  msg: string;
}

export interface CheckResult {
  id: string;
  label: string;
  desc: string;
  level: 'error' | 'warn';
  violations: Violation[];
}

const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

function typeOk(t: string, v: unknown): boolean {
  if (v === undefined || v === null) return true;
  switch (t) {
    case 'int': return typeof v === 'number' && Number.isInteger(v);
    case 'bool': return typeof v === 'boolean';
    case 'list': return Array.isArray(v);
    case 'date': return isDate(v);
    default: return typeof v === 'string';
  }
}

export function runChecks(w: World): CheckResult[] {
  const results: CheckResult[] = [];
  const add = (id: string, label: string, desc: string, level: 'error' | 'warn', violations: Violation[]) => results.push({ id, label, desc, level, violations });

  add('type', 'Object Type 정의', '모든 Object 의 타입이 Object Type 목록과 타입 계층에 있습니다.', 'error',
    w.objects.filter((o) => !OT[o.type] || !TYPE_PARENT[o.type]).map((o) => ({ obj: o.id, msg: `정의되지 않은 Object Type ${o.type}` })));

  const ids = new Map<string, number>();
  w.objects.forEach((o) => ids.set(o.id, (ids.get(o.id) ?? 0) + 1));
  add('id', '식별자 중복 없음', '상속 속성 「식별자」가 중복되지 않습니다.', 'error',
    [...ids.entries()].filter(([, n]) => n > 1).map(([id, n]) => ({ obj: id, msg: `${n}회 사용` })));

  add('title', '이름 입력', '상속 속성 「이름」이 비어 있지 않습니다.', 'error',
    w.objects.filter((o) => !o.title?.trim()).map((o) => ({ obj: o.id, msg: '이름 없음' })));

  const req: Violation[] = [];
  const unknown: Violation[] = [];
  const typed: Violation[] = [];
  const enums: Violation[] = [];
  w.objects.forEach((o) => {
    const t = OT[o.type];
    if (!t) return;
    t.props.filter((p) => p.required).forEach((p) => {
      if (o.props[p.key] === undefined || o.props[p.key] === null || o.props[p.key] === '') req.push({ obj: o.id, msg: `필수 속성 ${p.key} 없음` });
    });
    const inherited = new Set(inheritedProps(o.type).map((x) => x.prop.key));
    Object.entries(o.props).forEach(([k, v]) => {
      const def = t.props.find((p) => p.key === k);
      if (!def) {
        if (!inherited.has(k)) unknown.push({ obj: o.id, msg: `스키마에 없는 속성 ${k}` });
        return;
      }
      if (!typeOk(def.type, v)) typed.push({ obj: o.id, msg: `${k} 형이 ${def.type} 가 아님` });
      if (def.options && def.type === 'enum' && typeof v === 'string' && !(v in def.options)) enums.push({ obj: o.id, msg: `${k}=${v} 는 값 목록 밖` });
      if (def.options && def.type === 'list' && Array.isArray(v)) v.forEach((x) => { if (!(String(x) in def.options!)) enums.push({ obj: o.id, msg: `${k} 의 ${x} 는 값 목록 밖` }); });
    });
  });
  add('required', '필수 속성 입력', '스키마에서 필수로 정한 속성이 모든 Object 에 있습니다.', 'error', req);
  add('unknown', '정의된 속성만 사용', 'Object 가 스키마에 정의되지 않은 속성을 갖지 않습니다.', 'error', unknown);
  add('types', '속성 형 일치', '정수 · 예/아니요 · 목록 · 날짜(YYYY-MM-DD) · 문자 형이 스키마와 일치합니다.', 'error', typed);
  // 제품 버전이 새 값을 내면 값 목록 밖이 된다. 그 값은 원문 그대로 보이고, 배포를 멈추지 않고 알린다
  add('enum', '값 목록 준수', '값 목록이 정해진 속성은 목록 안의 값만 사용합니다(목록 밖의 값은 원문 그대로 보이고 알림만 냅니다).', 'warn', enums);

  const dangling: Violation[] = [];
  const domain: Violation[] = [];
  w.links.forEach((l) => {
    const lt = LT[l.type];
    const f = w.get(l.from);
    const t = w.get(l.to);
    if (!lt || !f || !t) { dangling.push({ link: l, msg: `${!lt ? '정의되지 않은 Link Type' : '존재하지 않는 Object 연결'}` }); return; }
    if (!lt.from.includes(f.type)) domain.push({ link: l, msg: `${lt.label}: ${OT[f.type].label} 에서 출발할 수 없음` });
    if (!lt.to.includes(t.type)) domain.push({ link: l, msg: `${lt.label}: ${OT[t.type].label} 에 도착할 수 없음` });
  });
  add('dangling', '링크 양끝 존재', '모든 링크의 양끝 Object 가 존재합니다.', 'error', dangling);
  add('domain', '링크 정의역 · 치역 준수', 'Link Type 이 허용한 Object Type 끼리만 연결합니다.', 'error', domain);

  const card: Violation[] = [];
  const byType = new Map<string, Link[]>();
  w.links.forEach((l) => { if (!byType.has(l.type)) byType.set(l.type, []); byType.get(l.type)!.push(l); });
  byType.forEach((ls, type) => {
    const c = LT[type]?.card ?? '';
    const count = (key: (l: Link) => string) => {
      const m = new Map<string, number>();
      ls.forEach((l) => m.set(key(l), (m.get(key(l)) ?? 0) + 1));
      return [...m.entries()].filter(([, n]) => n > 1);
    };
    if (c.startsWith('N:1') || c === '1:1') count((l) => l.from).forEach(([id, n]) => card.push({ obj: id, msg: `${LT[type].label}(${c}) 출발 링크 ${n}개` }));
    if (c === '1:N' || c === '1:1') count((l) => l.to).forEach(([id, n]) => card.push({ obj: id, msg: `${LT[type].label}(${c}) 도착 링크 ${n}개` }));
  });
  add('card', '다중도 준수', 'N:1 · 1:N · 1:1 로 정한 링크가 그 수를 넘지 않습니다.', 'error', card);

  const seen = new Set<string>();
  const dup: Violation[] = [];
  w.links.forEach((l) => {
    const k = `${l.type}|${l.from}|${l.to}`;
    if (seen.has(k)) dup.push({ link: l, msg: '같은 링크 중복' });
    seen.add(k);
  });
  add('dup', '링크 중복 없음', '같은 두 Object 사이에 같은 Link Type 이 한 번만 있습니다.', 'error', dup);

  const linked = new Set(w.links.flatMap((l) => [l.from, l.to]));
  add('orphan', '고립 Object 없음', '모든 Object 가 링크 하나 이상으로 그래프에 연결되어 있습니다(제품에 없는 통제, 역할 없는 활성 사용자, 기록형 항목(로그 · 알림 · 화면 목록 줄)은 제외).', 'warn',
    // 제품에 아직 없는 통제(제품에 있음 = 아니요)는 붙을 링크가 없는 것이 맞다. 역할 없는 활성 사용자는 규칙 role-missing 이 따로 낸다.
    // 기록형 항목(standalone)은 짝 id 가 원본에 있을 때만 링크가 생기므로 혼자 있어도 정상이다
    w.objects.filter((o) => !linked.has(o.id) && o.props.exists !== false && !(o.type === 'Person' && o.props.status === 'active') && !OT[o.type]?.standalone).map((o) => ({ obj: o.id, msg: '링크 없음' })));

  return results;
}
