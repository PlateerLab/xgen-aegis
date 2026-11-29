// 따로 옮기는 어댑터가 없는 제품 관리 화면의 목록 줄을, 그 화면 이름의 종류로 온톨로지에 올린다.
// 동기화가 화면 계약의 표 · 목록 요소가 부르는 GET 을 골라 읽고 칸을 줄인 것(sync-xgen trim_screen)을 받는다.
// 속성 형식은 값에서 정하고, 에이전트 · 사용자 id 칸이 있으면 그 항목과 잇는다(이 어댑터가 아는 id 규칙: wf-<workflow_id> · u-<user_id>).

import { OT, registerTypes, type DynamicType, type PropDef, type PropType } from '../model/schema';
import type { Obj } from '../model/world';

type J = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Ctx {
  o: (id: string, type: string, title: string, props?: Obj['props']) => string;
  l: (type: string, from: string, to: string) => void;
  has: (id: string) => boolean;
  scrub: (s: string) => string;
  short: (s: string) => string;
  /** 계정 이름 · 아이디 · 메일(값이 이것과 통째로 같으면 가린다) */
  accounts?: Set<string>;
  /** 줄 이름을 그대로 보일지(공개 주소는 자원 이름을 가리는 방침이라 번호로) */
  named?: boolean;
}

// 흔한 칸 이름의 화면 표기(그 밖은 칸 이름 그대로)
const COLUMN: Record<string, string> = {
  created_at: '만든 시각', updated_at: '바뀐 시각', status: '상태', state: '상태', is_active: '사용 중', active: '사용 중', enabled: '켜짐', is_enabled: '켜짐',
  count: '수', type: '종류', kind: '종류', role: '역할', version: '버전', priority: '우선순위', category: '분류', level: '수준', is_shared: '공유',
};
const AGENT_KEYS = /^(workflow_?id|agentflow_?id|wf_?id)$/i;
const USER_KEYS = /^(user_?id|owner_?id|created_?by(_?id)?|changed_?by(_?id)?|updated_?by(_?id)?|requester_?id)$/i;
// id 칸(밑줄 · 점 · 낙타 표기): 속성으로 두지 않고 잇기에만 쓴다
const isId = (k: string) => k === 'id' || /(_id|\.id|[a-z]Id|[a-z]By)$/.test(k);
const propKey = (k: string) => k.replace(/[^A-Za-z0-9_]/g, '_');
const DAY = /^\d{4}-\d{2}-\d{2}/;

function kindOf(v: unknown): PropType {
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'string';
  return DAY.test(String(v)) ? 'date' : 'string';
}

function coerce(t: PropType, v: unknown): string | number | boolean {
  if (t === 'bool') return v === true;
  if (t === 'int') return Number(v);
  if (t === 'date') return String(v).slice(0, 10);
  return typeof v === 'number' && !Number.isInteger(v) ? String(Math.round(v * 100) / 100) : String(v);
}

/** 화면 목록 줄 → 항목. 만든 종류 정의를 돌려준다(스키마에도 등록한다). */
export function addScreenLists(d: Record<string, J>, c: Ctx): DynamicType[] {
  const types: DynamicType[] = [];
  const hide = (s: string) => (c.accounts?.has(s.trim()) ? '사용자' : c.scrub(s));
  for (const [k, v] of Object.entries(d)) {
    if (!k.startsWith('screen:') || !Array.isArray(v?.rows) || !v.rows.length) continue;
    const fid = k.slice('screen:'.length);
    const type = `Scr_${fid.replace(/[^A-Za-z0-9]/g, '_')}`;
    const rows: J[] = v.rows;
    // 속성: 줄마다 형식이 다르면 글로
    const kinds = new Map<string, PropType>();
    rows.forEach((r) => Object.entries(r.fields ?? {}).forEach(([f, x]) => {
      if (isId(f) || x === null || x === undefined || x === '') return;
      const t = kindOf(x);
      kinds.set(f, kinds.has(f) && kinds.get(f) !== t ? 'string' : t);
    }));
    const props: PropDef[] = [{ key: 'key', label: '키', type: 'string', readonly: true },
      ...[...kinds.entries()].map(([f, t]) => ({ key: propKey(f), label: COLUMN[f] ?? f, type: t, readonly: true }))];
    const menu: string[] = Array.isArray(v.menu) ? v.menu : [];
    const label = Object.values(OT).some((t) => t.id !== type && t.label === v.title) ? `${v.title} 목록` : String(v.title);
    const def: DynamicType = {
      id: type, label, group: v.writes ? 'control' : 'evidence', parent: v.writes ? 'OpsSetting' : 'OpsRecord', props,
      desc: `제품 「${menu.join(' › ')}」 화면의 목록(${rows.length}개${typeof v.total === 'number' && v.total > rows.length ? ` · 전체 ${v.total}개` : ''}). 따로 옮기는 어댑터가 없어 화면 목록을 그대로 올린 항목입니다.`,
      source: `제품 화면 계약(${fid})의 목록 API`,
    };
    registerTypes([def]);
    types.push(def);
    rows.forEach((r, i) => {
      const key = r.key ? hide(String(r.key)) : String(i + 1);
      const p: Obj['props'] = { key };
      Object.entries(r.fields ?? {}).forEach(([f, x]) => {
        const t = kinds.get(f);
        if (t && x !== null && x !== undefined && x !== '') p[propKey(f)] = t === 'string' ? hide(String(coerce(t, x))) : coerce(t, x);
      });
      const title = r.title && c.named ? hide(String(r.title)) : `${v.title} #${i + 1}`;
      const id = c.o(`scr-${c.short(fid)}-${c.short(key)}-${i}`, type, title || `${v.title} #${i + 1}`, p);
      Object.entries(r.fields ?? {}).forEach(([f, x]) => {
        if (x === null || x === undefined || x === '') return;
        if (AGENT_KEYS.test(f)) c.l('refersTo', id, `wf-${x}`);
        if (USER_KEYS.test(f)) c.l('refersTo', id, `u-${x}`);
      });
    });
  }
  return types;
}
