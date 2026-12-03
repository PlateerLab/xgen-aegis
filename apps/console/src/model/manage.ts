// 관리 조작 엔진: 조작 정의 표(OPS), 변경 묶음(ChangeSet)의 생성 · 결재 판정 · 적용 순서 · 저장 형식.
// React 를 쓰지 않는 순수 모듈이다(화면과 검사 스크립트가 함께 쓴다). 실제 환경에는 아무것도 쓰지 않는다.
// 기존 Object 는 아이디가 아니라 키(행위 키 · 설정 키 · 묶음 키 · 뎁스 키 · 자원 키)로 찾는다.

import { controlState } from './rules';
import { LT, NEAR_PCT, OBJECT_TYPES, OT, fmtMB, fmtSetting, fmtTokens, fmtValue, propLabel, type PropDef } from './schema';
import { World, applyOps, type Link, type Obj, type Op, type Val } from './world';

// ── 형 ──

export type Via = 'admin' | 'deploy' | 'none';
export type ChangeState = 'direct' | 'pending' | 'approved' | 'rejected' | 'canceled';
export type Decision = 'approve' | 'reject' | 'cancel';

/** 옛 직접 수정 한 건(속성 값 하나). 옛 저장 값과 옛 설정 파일을 읽는 데만 쓴다. */
export interface PropEdit {
  obj: string;
  prop: string;
  value: Val;
}

export interface ChangeSet {
  id: string;            // 'chg-<seq>'
  at: string;            // 만든 시각(ISO). 옛 직접 수정에서 옮긴 것은 ''
  opId: string;          // 조작 id. 속성 입력은 'prop.edit'
  target: string | null; // 대상 Object id(새로 만드는 조작은 새 Object 의 id)
  label: string;         // 화면 라벨(명사구)
  summary: string;       // 무엇을 어떻게 바꿨나 한 줄
  ops: Op[];             // 비어 있을 수 있다(기록만 남는 조작)
  menu: string;          // 대응 제품 메뉴
  api: string;           // 대응 API
  via: Via;
  action?: string;       // 걸린 결재 대상 행위 key
  gateUnknown?: string[]; // 결재 대상인지 정하지 못한 조작의 후보 행위 key(결재 없이 적용됨)
  state: ChangeState;
  exempt?: boolean;      // 결재 필수였으나 슈퍼유저 면제로 바로 적용됨
  actor?: string | null; // 요청자 Person id
  doc?: { obj: Obj; links: Link[] };   // 결재 문서(결재를 탄 묶음만)
  decidedAt?: string;
  note?: string;         // 반려 사유
}

export type Gate =
  | { kind: 'none' }                                            // 결재 대상 아님
  | { kind: 'missing'; action: string }                         // 결재 행위가 제품에 없음: 바로 적용
  | { kind: 'off'; action: string }                             // 결재 필수 꺼짐: 바로 적용
  | { kind: 'exempt'; action: string }                          // 결재 필수이나 슈퍼유저 면제: 바로 적용
  | { kind: 'unknown'; action: ''; candidates: string[] }      // 결재 대상인지 정하지 못함(후보 행위가 여럿이고 하는 일 낱말로 가르지 못함): 결재 없이 적용하되 확인 안 됨으로 보인다
  | { kind: 'required'; action: string; line: string | null; blocked?: boolean; exemptUnknown?: boolean };  // 결재 대기 문서 생성. blocked 는 결재선이 없어 요청할 수 없음, exemptUnknown 은 슈퍼유저 면제 여부를 모름

export type RunResult = { ok: true; change: ChangeSet } | { ok: false; error: string };

export type FieldKind = 'select' | 'multi' | 'number' | 'text' | 'date' | 'bool' | 'pick' | 'picks';
export type FieldValue = string | number | boolean | string[] | null;
export type Values = Record<string, FieldValue>;
export interface OpCtx { w: World; target: Obj | null; actor: string | null }

export interface Field {
  key: string;
  label: string;                                   // 명사구
  kind: FieldKind;                                 // pick: 대상 하나 고르기, picks: 여러 개
  options?: Record<string, string> | ((ctx: OpCtx) => Record<string, string>);   // select · multi
  pickTypes?: string[];                            // pick · picks 의 Object Type
  pickFilter?: (o: Obj, ctx: OpCtx) => boolean;
  pickDisabled?: (o: Obj, ctx: OpCtx) => string | null;   // 고를 수 없는 사유(「잠긴 묶음」)
  unit?: string;                                   // 'MB' · '토큰' · '일' · '초' · 'USD' …
  required?: boolean;
  initial?: (ctx: OpCtx) => FieldValue;
  hint?: string;                                   // 한 문장
  showIf?: (v: Values) => boolean;                 // 다른 입력 값에 따라 보이는 칸
}

export type Area = 'approval' | 'line' | 'request' | 'tool' | 'user' | 'resource' | 'token' | 'agent' | 'asset' | 'policy' | 'fin' | 'infra' | 'screen';
export const AREA_LABEL: Record<Area, string> = {
  approval: '결재 정책', line: '결재선 · 양식', request: '결재 문서', tool: '도구 통제', user: '사용자 · 역할', resource: '샌드박스 · 자원',
  token: '토큰', agent: '에이전트 · 외부 노출', asset: '자산', policy: '통제 정책 · 운영 설정', fin: '금융권 요구', infra: '인프라', screen: '제품 화면 조작',
};

/** 조작이 하는 일의 꼴: 줄의 값 바꾸기 · 새 줄 · 줄 지우기 · 그 밖의 실행(기록만). 대상 종류와 이 꼴로 조작을 찾는다(조작 id 로 찾지 않는다) */
export type OpKind = 'update' | 'create' | 'delete' | 'run';

export interface OpDef {
  id: string;
  area: Area;
  types: string[];                                 // 대상 Object Type. ['*'] 는 대상 없이 새로 만드는 조작
  label: string | ((ctx: OpCtx) => string);        // 상태에 따라 바뀌는 라벨은 함수
  when?: (ctx: OpCtx) => boolean;                  // 버튼을 낼 조건
  disabled?: (ctx: OpCtx) => string | null;        // 버튼은 내되 누를 수 없는 사유
  fields?: Field[] | ((ctx: OpCtx) => Field[]);
  confirm?: 'plain' | 'danger' | ((ctx: OpCtx) => 'plain' | 'danger' | null);   // 확인 창. danger 는 삭제 · 회수 · 초기화
  confirmText?: (ctx: OpCtx) => string;            // 확인 창 본문 한 문장
  validate?: (v: Values, ctx: OpCtx) => string | null;
  build: (v: Values, ctx: OpCtx, newId: (prefix: string) => string) => { ops: Op[]; summary: string; target?: string; anchor?: string };
  /** 결재가 걸릴 수 있는 경우(제품 규칙: 푸는 쪽만 결재 등). false 는 결재 대상이 아닌 조작(중지 · 해제 · 키 재발급). 없으면 늘.
   *  어느 결재 대상 행위인지는 설치의 결재 행위(대상 종류 · 키 낱말)에서 찾는다(actionOf) */
  gate?: false | ((v: Values, ctx: OpCtx) => boolean);
  /** 이 조작이 하는 일의 낱말(결재 행위 키의 낱말과 맞춘다). 없으면 조작 id · API 경로 끝 마디의 낱말 */
  verbs?: string[] | ((v: Values, ctx: OpCtx) => string[]);
  /** 대응 제품 메뉴. 없으면 그 API 를 부르는 화면(화면 계약) → 그 종류의 대표 화면(menuOf) */
  menu?: string | ((ctx: OpCtx) => string);
  api: string | ((ctx: OpCtx) => string);
  via: Via | ((v: Values, ctx: OpCtx) => Via);
  /** 온톨로지를 바꾸지 않고 기록만 남는 조작(키 재발급 · 반입 요청). */
  recordOnly?: boolean;
  /** 이 조작의 API 를 실제로 부르는 제품 관리 화면(탭) 메뉴. 화면 계약에서 찾는다(registerContractOps).
   *  null 은 제품 화면에 없는 조치(어느 화면도 부르지 않는 API · 제품에 없는 조치), undefined 는 화면 계약을 모름(제품 예시 데이터) */
  tab?: string | null | ((ctx: OpCtx) => string);
  /** 하는 일의 꼴과 만드는 종류(대상 종류 + 꼴로 조작을 찾는다) */
  kind?: OpKind;
  makes?: string;
  /** 바꾸는 속성(한 속성만 바꾸는 조작). 속성 입력의 제품 대응 · 결재 판정이 이 조작을 따른다 */
  sets?: string;
  /** 화면 계약의 조작이면 그 계약 요소와 효과 */
  contract?: ContractAction;
  /** 제품 API 는 있으나 어느 화면 계약에도 없는 조치(화면 계약이 오면 정해진다) */
  offContract?: boolean;
}

// ── 제품 화면(화면 계약) ──

type LiveMenu = { menu: string; types?: string[]; primary?: string[]; actions?: ContractAction[] };
// 지금 제품 메뉴(화면 계약). registerContractOps 가 채운다
let LIVE_MENUS: LiveMenu[] = [];
const pageOf = (x: string) => x.split('>').pop()!.trim();
/** 그 종류의 대표 화면(화면 계약의 primary). 없으면 그 종류를 보이는 화면이 하나뿐일 때 그 화면, 아니면 '' (지어 내지 않는다) */
export function homeMenu(types: string[]): string {
  const home = LIVE_MENUS.find((m) => types.some((t) => m.primary?.includes(t)));
  if (home) return home.menu;
  const shows = LIVE_MENUS.filter((m) => types.some((t) => m.types?.includes(t)));
  return shows.length === 1 ? shows[0].menu : '';
}

const DAY = 86400000;
const STATES: ChangeState[] = ['direct', 'pending', 'approved', 'rejected', 'canceled'];
const OP_KINDS = ['set', 'addLink', 'removeLink', 'addObject', 'removeObject'];
const NO_CHANGE = '온톨로지 변경 없음';

const set = (obj: string, prop: string, value: Val): Op => ({ op: 'set', obj, prop, value });
const add = (type: string, from: string, to: string, order?: number): Op => ({ op: 'addLink', link: order === undefined ? { type, from, to } : { type, from, to, order } });
const del = (type: string, from: string, to = ''): Op => ({ op: 'removeLink', link: { type, from, to } });
const make = (id: string, type: string, title: string, props: Record<string, Val>): Op => ({ op: 'addObject', obj: { id, type, title, props } });
const drop = (id: string): Op => ({ op: 'removeObject', id });

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []);
const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const isCount = (n: number) => Number.isInteger(n) && n >= 0;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const optionsOf = (type: string, key: string): Record<string, string> => OT[type]?.props.find((p) => p.key === key)?.options ?? {};
/** 값을 모르는 항목: 이번 판에 원본을 읽지 못했거나(unread) 설치가 다른 제품 판이라 확인하지 못한 사실(unverified) */
const unknownValue = (o?: Obj | null) => o?.props.unread === true || o?.props.unverified === true;

/** 낱말: 영문은 낙타 표기 · 구분자로 나누고 복수형을 걷는다(policies → policy). 결재 행위 키 · API 경로 · 조작 이름을 맞출 때 쓴다 */
const stem = (x: string) => x.replace(/ies$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
const wordsOf = (s: unknown): string[] => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9가-힣]+/).filter((x) => x.length >= 2).map(stem);

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** 받침에 따라 조사를 고른다(한글이 아니면 둘 다 적는다). */
const josa = (word: string, a: string, b: string) => {
  const c = word.charCodeAt(word.length - 1);
  if (!(c >= 0xac00 && c <= 0xd7a3)) return `${a}(${b})`;
  return (c - 0xac00) % 28 ? a : b;
};

const ERR = {
  empty: (label: string) => `${label}${josa(label, '이', '가')} 입력되지 않아 적용하지 못했습니다. 값을 입력해 주세요.`,
  number: (label: string, int = true) => `${label} 값이 올바르지 않아 적용하지 못했습니다. 0 이상의 ${int ? '정수' : '숫자'}를 입력해 주세요.`,
  same: '변경된 값이 없어 적용하지 못했습니다. 값을 변경해 주세요.',
  target: '대상 항목이 없어 적용하지 못했습니다. 대상을 다시 선택해 주세요.',
  state: '대상의 상태가 조건에 맞지 않아 적용하지 못했습니다. 대상의 상태를 확인해 주세요.',
  quotaMB: '한도 값이 올바르지 않아 변경하지 못했습니다. 0 이상의 정수를 입력해 주세요.',
  quotaOrder: '기본 한도가 사용자 최대보다 커서 변경하지 못했습니다. 사용자 최대 이하의 값을 입력해 주세요.',
  frozen: '고정본의 자원이어서 용량을 변경하지 못했습니다. 원본 에이전트에서 변경해 주세요.',
  tokenLimit: '한도가 1 미만이어서 정책을 저장하지 못했습니다. 1 이상의 정수를 입력해 주세요.',
  tokenTarget: '대상이 선택되지 않아 정책을 저장하지 못했습니다. 대상을 선택해 주세요.',
  noLine: '결재선이 지정되지 않아 요청하지 못했습니다. 기본 결재선을 지정해 주세요.',
  fixedBundle: '코드에서 고정한 묶음이어서 잠금을 해제하지 못했습니다. 다른 묶음을 선택해 주세요.',
  unknown: '값을 확인하지 못한 항목이어서 적용하지 못했습니다. 다시 동기화한 뒤 시도해 주세요.',
};

// ── 결재 판정 ──

/** 대상의 소유자: 소유 Link 의 사용자, 없으면 그 Object 를 가진 에이전트의 소유자. 없으면 null(운영 관리자). */
export function ownerOf(w: World, id: string): string | null {
  const direct = w.in(id, 'owns').find((p) => p.type === 'Person');
  if (direct) return direct.id;
  const agent = [...w.in(id, 'hasResource'), ...w.in(id, 'storesIn'), ...w.out(id, 'builtBy')].find((a) => a.type === 'Agent');
  return agent ? w.in(agent.id, 'owns').find((p) => p.type === 'Person')?.id ?? null : null;
}

/** 결재 대상인지 정하지 못한 조작의 행위 표시(앞에 붙는 표). 뒤는 후보 행위 key(쉼표) */
const UNKNOWN = '?';
export const isUnknownAction = (a?: string | null) => !!a && a.startsWith(UNKNOWN);
/** 슈퍼유저 결재 면제는 제품 규칙(결재 엔진의 면제 스위치)이다. 그 설정이 이 설치에 없으면 면제는 없다 */
const EXEMPT_KEY = 'APPROVAL_SUPERUSER_EXEMPT';

export function gateOf(w: World, action: string | undefined, actor: string | null): Gate {
  if (!action) return { kind: 'none' };
  if (isUnknownAction(action)) return { kind: 'unknown', action: '', candidates: action.slice(UNKNOWN.length).split(',').filter(Boolean) };
  const a = w.action(action);
  if (!a || a.props.exists === false) return { kind: 'missing', action };
  if (a.props.required !== true) return { kind: 'off', action };
  const superuser = !!actor && w.get(actor)?.props.isSuperuser === true;
  const ex = w.setting(EXEMPT_KEY);
  // 면제 스위치 값을 모르면(미연결 · 다른 판) 면제를 가정하지 않고, 결재 필수로 두되 확인 안 됨을 함께 보인다
  const exemptUnknown = superuser && !!ex && ex.props.exists !== false && unknownValue(ex);
  if (superuser && !exemptUnknown && !!ex && ex.props.exists !== false && str(ex.props.value) === 'true') return { kind: 'exempt', action };
  const line = w.out(a.id, 'routesTo')[0]?.id ?? null;
  // 제품은 결재선이 없으면 요청을 받지 않는다(428). 결재자가 소유자인 행위는 결재선이 필요 없다
  const base = { kind: 'required' as const, action, line, ...(exemptUnknown ? { exemptUnknown: true } : {}) };
  return line || a.props.approverRule === 'owner' ? base : { ...base, blocked: true };
}

/** 그 종류에 걸릴 수 있는 결재 대상 행위: 그 종류 항목(또는 그 종류를 관리 대상으로 둔 자원 종류)의 gatedBy 가 가리키는 행위(설치 데이터) */
const GATES = new WeakMap<World, Map<string, Obj[]>>();
function gatesOfType(w: World, type: string): Obj[] {
  let m = GATES.get(w);
  if (!m) { m = new Map(); GATES.set(w, m); }
  if (!m.has(type)) m.set(type, w.ofType('ApprovalAction').filter((a) => w.in(a.id, 'gatedBy').some((x) => x.type === type || (x.type === 'ResourceKind' && x.props.instanceType === type))));
  return m.get(type)!;
}
/** 대상의 결재 대상 행위(대상의 gatedBy: 설치가 그 항목에 이은 것). 새로 만드는 조작은 만드는 종류의 것 */
function gateCandidates(w: World, target: Obj | null, makes?: string): Obj[] {
  if (target) return w.out(target.id, 'gatedBy').filter((a) => a.type === 'ApprovalAction');
  return makes ? gatesOfType(w, makes) : [];
}
/** 결재 행위 key 의 하는 일 낱말(앞 마디는 영역): agent.share → share, app.api_deploy → api · deploy */
const actionVerbs = (a: Obj) => wordsOf(str(a.props.key).split('.').slice(1).join(' ').replace(/_/g, ' '));
const text = <T,>(x: T | ((c: OpCtx) => T), c: OpCtx): T => (typeof x === 'function' ? (x as (c: OpCtx) => T)(c) : x);
const apiText = (def: OpDef, c: OpCtx) => { try { return text(def.api, c); } catch { return ''; } };
export const fieldsOf = (def: OpDef, ctx: OpCtx): Field[] => (typeof def.fields === 'function' ? def.fields(ctx) : def.fields ?? []);
export const optionsFor = (f: Field, ctx: OpCtx): Record<string, string> => (typeof f.options === 'function' ? f.options(ctx) : f.options ?? {});

/** 조작의 하는 일 낱말: 조작이 밝힌 낱말, 없으면 조작 id · 계약 조작 이름 · API 경로 끝 마디(마지막 경로 변수 뒤)의 낱말과 꼴 */
function verbsOf(def: OpDef, v: Values, ctx: OpCtx): Set<string> {
  if (def.verbs) return new Set((typeof def.verbs === 'function' ? def.verbs(v, ctx) : def.verbs).map(stem));
  const tails = apiText(def, ctx).split(' · ').flatMap((x) => {
    const segs = x.replace(/^[A-Z]+\s+/, '').split('?')[0].split('/').filter(Boolean);
    const at = segs.map((s) => /^[{:$]/.test(s)).lastIndexOf(true);
    return segs.slice(at >= 0 ? at + 1 : -2);
  });
  return new Set([...(def.contract ? [] : wordsOf(def.id)), ...tails.flatMap(wordsOf), ...(def.contract?.opWords ?? []).map(stem), ...(def.kind === 'create' ? ['create'] : [])]);
}

/**
 * 조작에 걸리는 결재 대상 행위 key. 설치의 결재 행위 가운데 이 대상(종류)을 대상으로 둔 것을 찾고, 여럿이면 행위 key 의 낱말이 조작의 하는 일과 맞는 것.
 * 하나로 정하지 못하면 「결재 대상 확인 안 됨」(UNKNOWN + 후보)을 돌려준다: 결재가 없다고도, 있다고도 지어 내지 않는다
 */
export function actionOf(def: OpDef, v: Values, ctx: OpCtx): string | undefined {
  if (def.gate === false || (typeof def.gate === 'function' && !def.gate(v, ctx))) return undefined;
  const cands = gateCandidates(ctx.w, ctx.target, def.makes ?? def.contract?.makes);
  if (!cands.length) return undefined;
  const words = verbsOf(def, v, ctx);
  const score = (a: Obj) => { const vs = actionVerbs(a); return vs.length ? vs.filter((x) => words.has(x)).length / vs.length : 0; };
  const best = Math.max(...cands.map(score));
  const top = cands.filter((a) => score(a) === best);
  if (best > 0 && top.length === 1) return str(top[0].props.key);
  // 낱말이 맞는 행위가 없을 때: 후보가 하나뿐이고 지우는 조작이 아니면 그 행위(그 대상에 걸린 결재가 그것 하나)
  if (best === 0 && cands.length === 1 && def.kind !== 'delete') return str(cands[0].props.key);
  return `${UNKNOWN}${top.map((a) => str(a.props.key)).join(',')}`;
}

// ── 운영 설정 값(설치가 준 값 목록 · 단위 · 기본값 · 어디서 읽었나) ──

/** 설정 값의 선택지: 설치 카탈로그(또는 제품 사실)가 준 값 목록 · 이름. 없으면 null(글로 입력) */
export function settingOptions(o: Obj): Record<string, string> | null {
  const vs = Array.isArray(o.props.optionValues) ? o.props.optionValues.map(String) : null;
  if (!vs?.length) return null;
  const ls = Array.isArray(o.props.optionLabels) ? o.props.optionLabels.map(String) : [];
  return Object.fromEntries(vs.map((v, i) => [v, ls[i] || fmtSetting(v, str(o.props.key))]));
}
/** 설정의 값 입력 칸: 비밀값은 있음 · 없음만, 선택지가 있으면 그 값, 단위가 있으면 숫자, 아니면 글 */
function settingField(o: Obj, label: string): Field {
  const cur = str(o.props.value);
  const unit = str(o.props.unit) || undefined;
  const hint = str(o.props.zero) ? `0 은 ${str(o.props.zero)}입니다.` : undefined;
  if (o.props.secret === true) return { key: 'value', label, kind: 'select', required: true, options: { set: '설정됨', '': '비어 있음' }, initial: () => cur };
  const opts = settingOptions(o);
  if (opts) {
    const options = cur in opts || cur === '' ? opts : { [cur]: fmtSetting(cur, str(o.props.key)), ...opts };
    return { key: 'value', label, kind: 'select', required: true, options, initial: () => (o.props.exists === false ? str(o.props.defaultValue) || Object.keys(opts).at(-1) || null : cur) };
  }
  if (unit && (cur === '' || Number.isFinite(Number(cur)))) return { key: 'value', label, kind: 'number', unit, required: true, hint, initial: () => (cur !== '' ? Number(cur) : null) };
  return { key: 'value', label, kind: 'text', hint, initial: () => cur };
}
/** 설정 값 바꾸기가 그 통제를 조이는 쪽인가: 규칙의 통제 상태(controlState)로 본다. 닫힌 값으로 가면 조임, 닫힌 값에서 벗어나면 풂, 닫힌 값이 없는 설정은 모름(null) */
function settingTightens(w: World, o: Obj, next: string): boolean | null {
  const key = str(o.props.key);
  const after = controlState(new World([{ ...o, props: { ...o.props, value: next, exists: true } }], []), key);
  if (after === 'closed') return true;
  return controlState(w, key) === 'closed' ? false : null;
}
/** 설정 값 바꾸기에 결재가 걸릴 수 있는가: 조이는 쪽이 아니면(푸는 쪽 · 모름) 건다 */
const settingGate = (v: Values, c: OpCtx) => !!c.target && settingTightens(c.w, c.target, str(v.value)) !== true;

/** 설정 키 → 그 설정을 바꾸는 화면 계약 조작(키 · 값 줄을 키 · 이름으로 묶은 것) */
const SETTING_OP = new Map<string, OpDef>();
/** 그 원본의 줄 전부를 쓰는 설정 저장 조작(대표 화면의 「값 변경」 같은 것) */
let SETTING_POOL: OpDef[] = [];
/** 그 설정을 보이는 제품 화면(설정의 메뉴가 화면 계약 · 등록부에 있는 화면일 때) */
const settingMenu = (o: Obj): string => { const m = str(o.props.menu); return LIVE_MENUS.some((x) => x.menu === m) ? m : ''; };
/** 설정 하나를 바꾸는 화면 계약 조작: 키 · 이름으로 묶은 조작, 아니면 원본의 줄 전부를 쓰는 조작 가운데 그 설정을 보이는 화면의 것.
 *  원본 전체를 읽고 한 갈래만 보이는 화면(모델별 설정 화면 등)의 저장 조작이 다른 화면의 설정을 맡지 않게 한다 */
const settingOpFor = (o: Obj | null | undefined): OpDef | undefined => {
  if (!o) return undefined;
  const key = str(o.props.key);
  return SETTING_OP.get(key) ?? SETTING_POOL.find((d) => d.contract?.keys?.includes(key) && d.tab === settingMenu(o));
};
/** 운영 설정의 대응 제품 메뉴 · API · 구분. 화면 계약의 조작이 그 설정을 쓰면 그 화면 · API, 배포 값에서 읽은 설정은 배포 값, 제품에 없으면 없음.
 *  조작을 모르면 메뉴는 그 설정을 보이는 화면 */
export function settingRef(o: Obj): { menu: string; api: string; via: Via } {
  const key = str(o.props.key);
  if (o.props.exists === false) return { menu: '', api: '설정 없음', via: 'none' };
  const op = settingOpFor(o);
  if (op?.contract) return { menu: str(op.tab), api: `${op.contract.method} ${fillPath(op.contract.path, o)}`, via: 'admin' };
  if (o.props.readFrom === 'deploy') return { menu: '', api: `환경 변수 ${key}`, via: 'deploy' };
  return { menu: settingMenu(o), api: '대응 API 확인 안 됨', via: 'none' };
}

// ── 속성 입력의 제품 대응 ──

type Ref = { menu: string; api: string; via: Via };
/** '종류.속성' → 그 속성 하나를 바꾸는 조작(화면 계약 조작 먼저, 그다음 같은 속성을 바꾸는 손 조작. registerContractOps 가 채운다) */
const PROP_OP = new Map<string, OpDef>();
/** 속성 하나의 대응 제품 메뉴 · API · 구분: 그 속성을 바꾸는 조작의 화면 · API. 어느 조작도 바꾸지 않으면 그 종류의 대표 화면과 「대응 API 확인 안 됨」 */
export function propRef(type: string, prop: string, o?: Obj): Ref {
  if (type === 'Setting' && prop === 'value' && o) { const r = settingRef(o); return { ...r, menu: r.menu || homeMenu([type]) }; }
  const op = PROP_OP.get(`${type}.${prop}`);
  if (op) {
    const ctx: OpCtx = { w: null as unknown as World, target: o ?? null, actor: null };
    return { menu: menuOf(op, ctx), api: apiText(op, ctx), via: typeof op.via === 'function' ? 'admin' : op.via };
  }
  return { menu: homeMenu([type]), api: '대응 API 확인 안 됨', via: 'none' };
}

/** 속성 값 변경에 걸리는 결재 대상 행위: 그 속성을 바꾸는 조작의 판정을 따른다(조작이 없으면 대상의 결재 대상 행위에서 속성 이름 낱말로 찾는다). */
function propAction(w: World, o: Obj, prop: string, value: Val): string | undefined {
  const ctx: OpCtx = { w, target: o, actor: ownerOf(w, o.id) };
  const op = o.type === 'Setting' && prop === 'value' ? settingOpFor(o) ?? SETTING_VALUE_DEF : PROP_OP.get(`${o.type}.${prop}`);
  // 조작의 입력 칸 이름으로 값을 넘긴다(조작의 결재 조건이 그 칸을 읽는다)
  const v: Values = { value: value as FieldValue, [prop]: value as FieldValue };
  if (op) {
    const f = fieldsOf(op, ctx)[0];
    return actionOf(op, f ? { ...v, [f.key]: value as FieldValue } : v, ctx);
  }
  return actionOf({ id: prop, area: 'policy', types: [o.type], label: '', build: () => ({ ops: [], summary: '' }), api: '', via: 'none', kind: 'update' }, v, ctx);
}

// ── 결재 문서 ──

/** 결재선의 결재 순서(순서 값 오름차순). */
function stepsOf(w: World, lineId: string): { order: number; who: Obj }[] {
  return w.outLinks(lineId, 'approver')
    .map((l, i) => ({ order: l.order ?? i + 1, who: w.get(l.to) }))
    .filter((s): s is { order: number; who: Obj } => !!s.who)
    .sort((a, b) => a.order - b.order);
}

/** 「k/n」 단계 글에서 지금 단계와 전체 단계 수(읽지 못하면 1). */
function stepOf(step: unknown, fallbackTotal = 1): { current: number; total: number } {
  const [a, b] = str(step).split('/');
  const current = parseInt(a, 10) || 1;
  return { current, total: parseInt(b ?? '', 10) || Math.max(current, fallbackTotal) };
}

function makeDoc(w: World, seq: number, gate: Extract<Gate, { kind: 'required' }>, target: { id: string; type: string; title: string } | null, anchor: string | undefined, actor: string | null, summary: string): { obj: Obj; links: Link[] } {
  const id = `req-local-${seq}`;
  const action = w.action(gate.action);
  const n = gate.line ? Math.max(1, stepsOf(w, gate.line).length) : 1;
  const obj: Obj = {
    id, type: 'ApprovalRequest', title: `${action?.title ?? gate.action} 요청${target ? ` · ${target.title}` : ''}`,
    props: { status: 'pending', step: `1/${n}`, waitDays: 0, action: gate.action, local: true, summary },
  };
  const recordable = (type?: string) => !!type && LT.recordedAs.from.includes(type);
  const links: Link[] = [];
  // 대상 Link 가 뒤에 와서, 대상이 그래프에 생기면 기준(anchor) Link 를 대신한다(결재 기록은 문서 하나에 하나)
  if (anchor && anchor !== target?.id && recordable(w.get(anchor)?.type)) links.push({ type: 'recordedAs', from: anchor, to: id });
  if (target && recordable(target.type)) links.push({ type: 'recordedAs', from: target.id, to: id });
  if (gate.line) links.push({ type: 'routesTo', from: id, to: gate.line });
  if (actor && LT.requestedBy) links.push({ type: 'requestedBy', from: id, to: actor });
  return { obj, links };
}

/** 결재 문서 하나의 결재 대상 행위 · 대상 · 결재선 · 결재 순서 · 요청자 · 지금 결재할 사용자. 동기화된 문서는 대상에서 추정한다. */
export function requestInfo(w: World, requestId: string): {
  action: Obj | undefined; target: Obj | undefined; line: Obj | undefined;
  steps: { order: number; who: Obj }[]; current: number;
  requester: Obj | undefined; approvers: Obj[];
  fallbackAdmin: boolean; local: boolean;
} {
  const doc = w.get(requestId);
  const target = w.in(requestId, 'recordedAs')[0];
  let action: Obj | undefined;
  const key = doc?.props.action;
  if (typeof key === 'string' && key) action = w.action(key);
  else if (doc && target) {
    const gates = w.out(target.id, 'gatedBy');
    // 문서 제목이 「행위 이름 요청」이면 그 행위, 대상에 걸린 결재 행위가 하나면 그것. 정하지 못하면 비워 둔다(지어 내지 않는다)
    action = gates.find((a) => doc.title.startsWith(`${a.title} 요청`)) ?? (gates.length === 1 ? gates[0] : undefined);
  }
  const line = w.out(requestId, 'routesTo')[0] ?? (action ? w.out(action.id, 'routesTo')[0] : undefined);
  const steps = line ? stepsOf(w, line.id) : [];
  const pending = doc?.props.status === 'pending';
  const current = pending ? stepOf(doc?.props.step).current : 0;
  const ownerId = target ? ownerOf(w, target.id) : null;
  const requester = w.out(requestId, 'requestedBy')[0] ?? (ownerId ? w.get(ownerId) : undefined);
  let approvers: Obj[] = [];
  if (pending) {
    if (action?.props.approverRule === 'owner') approvers = ownerId && ownerId !== requester?.id ? [w.get(ownerId)].filter((p): p is Obj => !!p) : [];
    else approvers = steps.filter((s) => s.order === current).flatMap((s) => (s.who.type === 'Role' ? w.in(s.who.id, 'hasRole') : [s.who]));
  }
  return { action, target, line, steps, current, requester, approvers, fallbackAdmin: pending && approvers.length === 0, local: doc?.props.local === true };
}

/** 이 사용자가 요청한 결재 문서와, 지금 결재할 차례인 결재 문서. */
export function requestsOf(w: World, personId: string): { asked: Obj[]; toDecide: Obj[] } {
  const asked: Obj[] = [];
  const toDecide: Obj[] = [];
  w.ofType('ApprovalRequest').forEach((r) => {
    const info = requestInfo(w, r.id);
    if (info.requester?.id === personId) asked.push(r);
    if (info.approvers.some((p) => p.id === personId)) toDecide.push(r);
  });
  return { asked, toDecide };
}

/** 결재 진행 중을 뜻하는 단계 값(스키마 선택지의 키). 단계 속성은 선택지가 진행 차례대로 적혀 있다(개발 중 → 결재 진행 중 → 배포됨) */
const PENDING = 'pending';
/**
 * 동기화된 결재 문서의 승인 · 반려 · 회수가 대상에 반영되는 것(행위 key 마다 적지 않고 대상의 스키마에서 읽는다).
 * 지금 결재 진행 중인 단계 속성은 승인이면 선택지 차례의 다음 값, 반려면 반려 값(없으면 앞 값), 회수면 앞 값으로.
 * 승인한 행위 key 의 하는 일 낱말로 시작하는 예/아니요 속성은 켠다(에이전트 공유 승인 → 공유 예)
 */
export function requestEffect(target: Obj, action: Obj | undefined, d: Decision): Op[] {
  const ops: Op[] = [];
  for (const p of OT[target.type]?.props ?? []) {
    if (p.type !== 'enum' || target.props[p.key] !== PENDING || !p.options) continue;
    const keys = Object.keys(p.options);
    const i = keys.indexOf(PENDING);
    const next = d === 'approve' ? keys[i + 1] : d === 'reject' && 'rejected' in p.options ? 'rejected' : keys[i - 1];
    if (next) ops.push(set(target.id, p.key, next));
  }
  if (d === 'approve' && action && !ops.length) {
    const verbs = actionVerbs(action).filter((x) => x.length >= 4);
    (OT[target.type]?.props ?? []).filter((p) => p.type === 'bool' && !p.readonly && verbs.some((x) => p.key.toLowerCase().startsWith(x))).forEach((p) => { if (target.props[p.key] !== true) ops.push(set(target.id, p.key, true)); });
  }
  return ops;
}

const DECIDED: Record<Decision, ChangeState> = { approve: 'approved', reject: 'rejected', cancel: 'canceled' };
const DECIDE_LABEL: Record<Decision, string> = { approve: '승인', reject: '반려', cancel: '회수' };

/** 결재 문서를 승인 · 반려 · 회수한다. 로컬 문서는 그 묶음의 상태를 바꾸고, 동기화된 문서는 바로 적용 묶음을 하나 더한다. */
export function decide(w: World, changes: ChangeSet[], requestId: string, d: Decision, seq: number, note?: string, now: string = new Date().toISOString()): ChangeSet[] {
  const i = changes.findIndex((c) => c.doc?.obj.id === requestId);
  if (i >= 0) {
    const c = changes[i];
    if (c.state !== 'pending') return changes;
    const next: ChangeSet = { ...c, state: DECIDED[d], decidedAt: now };
    if (d === 'reject' && note) next.note = note;
    // 적용은 목록 순서대로이므로, 승인한 묶음은 끝으로 옮겨 나중에 승인한 값이 남게 한다
    return d === 'approve' ? [...changes.filter((_x, k) => k !== i), next] : changes.map((x, k) => (k === i ? next : x));
  }
  const doc = w.get(requestId);
  if (!doc || doc.type !== 'ApprovalRequest' || doc.props.status !== 'pending') return changes;
  const info = requestInfo(w, requestId);
  const ops: Op[] = [set(requestId, 'status', DECIDED[d])];
  if (d === 'approve') { const { total } = stepOf(doc.props.step, info.steps.length); ops.push(set(requestId, 'step', `${total}/${total}`)); }
  if (d === 'reject' && note) ops.push(set(requestId, 'note', note));
  const effect = info.target ? requestEffect(info.target, info.action, d) : [];
  const effectText = effect.map((p) => (p.op === 'set' && info.target ? `${info.target.title} ${propLabel(info.target.type, p.prop)} ${fmtValue(info.target.type, p.prop, info.target.props[p.prop])} → ${fmtValue(info.target.type, p.prop, p.value)}` : '')).filter(Boolean).join(' · ');
  const change: ChangeSet = {
    id: `chg-${seq}`, at: now, opId: `request.${d}`, target: requestId, label: DECIDE_LABEL[d],
    summary: `${fmtValue('ApprovalRequest', 'status', 'pending')} → ${fmtValue('ApprovalRequest', 'status', DECIDED[d])} · ${effectText || '대상 반영 없음'}`,
    ops: [...ops, ...effect], menu: '결재함(받은 결재)', api: d === 'cancel' ? 'POST /api/approval/requests/{request_id}/cancel' : 'POST /api/approval/requests/{request_id}/decide',
    via: 'admin', state: 'direct',
  };
  if (d === 'reject' && note) change.note = note;
  return [...changes, change];
}

// ── 조작 실행 ──


/** 입력 칸의 초기값(미리 채울 값이 있으면 그 값이 먼저). */
export function initialValues(def: OpDef, ctx: OpCtx, preset: Values = {}): Values {
  const v: Values = {};
  fieldsOf(def, ctx).forEach((f) => {
    v[f.key] = f.key in preset ? preset[f.key] : f.initial ? f.initial(ctx) : f.kind === 'multi' || f.kind === 'picks' ? [] : f.kind === 'bool' ? false : null;
  });
  // 입력 칸에 없는 미리 채울 값도 그대로 넘긴다(같은 뜻의 다른 이름을 받는 조작이 있다)
  Object.keys(preset).forEach((k) => { if (!(k in v)) v[k] = preset[k]; });
  return v;
}


/** 입력 칸 공통 검증: 필수 입력, 숫자 형, 고른 대상의 존재와 고를 수 없는 사유. */
function checkFields(fields: Field[], v: Values, ctx: OpCtx): string | null {
  for (const f of fields) {
    if (f.showIf && !f.showIf(v)) continue;
    const x = v[f.key];
    const many = f.kind === 'multi' || f.kind === 'picks';
    const blankOk = f.kind === 'select' && '' in optionsFor(f, ctx);
    const empty = many ? list(x).length === 0 : f.kind === 'bool' ? false : x === null || x === undefined || (str(x) === '' && !blankOk);
    if (empty) { if (f.required) return ERR.empty(f.label); continue; }
    if (f.kind === 'number') {
      const n = num(x);
      const int = f.unit !== 'USD';
      if (!(Number.isFinite(n) && n >= 0) || (int && !Number.isInteger(n))) return ERR.number(f.label, int);
    }
    if (f.kind === 'select' && !(str(x) in optionsFor(f, ctx))) return ERR.empty(f.label);
    if (f.kind === 'pick' || f.kind === 'picks') {
      for (const id of list(x)) {
        const o = ctx.w.get(id);
        if (!o || (f.pickTypes && !f.pickTypes.includes(o.type))) return ERR.empty(f.label);
        const why = f.pickDisabled?.(o, ctx);
        if (why) return `${why}${josa(why, '이어서', '여서')} 적용하지 못했습니다. 다른 ${f.label}${josa(f.label, '을', '를')} 선택해 주세요.`;
      }
    }
  }
  return null;
}

/** 이 변경이 그래프를 실제로 바꾸는가(같은 값 · 이미 있는 Link 만이면 아니다). */
function effective(w: World, ops: Op[]): boolean {
  if (!ops.length) return false;
  if (ops.some((p) => (p.op === 'addObject' && !w.has(p.obj.id)) || (p.op === 'removeObject' && w.has(p.id)))) return true;
  const r = applyOps(w.objects, w.links, ops);
  if (r.links.length !== w.links.length) return true;
  const after = new Map(r.objects.map((o) => [o.id, o]));
  if (ops.some((p) => p.op === 'set' && !same(w.get(p.obj)?.props, after.get(p.obj)?.props))) return true;
  const key = (l: Link) => `${l.type}|${l.from}|${l.to}|${l.order ?? ''}`;
  const before = new Set(w.links.map(key));
  return r.links.some((l) => !before.has(key(l)));
}

/** 조작 하나를 변경 묶음으로 만든다. 검증에 걸리면 아무것도 만들지 않는다. seq 는 이 묶음이 쓸 번호다. */
export function runOp(w: World, def: OpDef, values: Values, ctx: { target: string | null; actor?: string | null }, seq: number, now: string = new Date().toISOString()): RunResult {
  const target = ctx.target ? w.get(ctx.target) ?? null : null;
  if (ctx.target && !target) return { ok: false, error: ERR.target };
  const fresh = def.types.includes('*');
  if (!fresh && (!target || !def.types.includes(target.type))) return { ok: false, error: ERR.target };
  const actor = ctx.actor === undefined ? (target ? ownerOf(w, target.id) : null) : ctx.actor;
  const oc: OpCtx = { w, target: fresh ? null : target, actor };
  if ((def.when && !def.when(oc)) || disabledOf(def, oc)) return { ok: false, error: unknownValue(oc.target) && !def.recordOnly ? ERR.unknown : ERR.state };
  const error = def.validate?.(values, oc) ?? checkFields(fieldsOf(def, oc), values, oc);
  if (error) return { ok: false, error };

  const used = new Map<string, number>();
  const newId = (prefix: string) => {
    const n = (used.get(prefix) ?? 0) + 1;
    used.set(prefix, n);
    return n === 1 ? `${prefix}-local-${seq}` : `${prefix}-local-${seq}-${n}`;
  };
  const built = def.build(values, oc, newId);
  if (!def.recordOnly && !effective(w, built.ops)) return { ok: false, error: ERR.same };

  const action = actionOf(def, values, oc);
  const gate = gateOf(w, action, actor);
  if (gate.kind === 'required' && gate.blocked) return { ok: false, error: ERR.noLine };
  const targetId = built.target ?? oc.target?.id ?? null;
  const change: ChangeSet = {
    id: `chg-${seq}`, at: now, opId: def.id, target: targetId, label: text(def.label, oc), summary: built.summary || NO_CHANGE, ops: built.ops,
    menu: menuOf(def, oc), api: text(def.api, oc), via: typeof def.via === 'function' ? def.via(values, oc) : def.via, state: 'direct',
  };
  if (action && gate.kind === 'unknown') change.gateUnknown = gate.candidates;
  else if (action) change.action = action;
  if (actor) change.actor = actor;
  if (gate.kind === 'exempt') change.exempt = true;
  if (gate.kind === 'required') {
    const existing = targetId ? w.get(targetId) : undefined;
    const made = built.ops.find((p): p is Extract<Op, { op: 'addObject' }> => p.op === 'addObject' && p.obj.id === targetId)?.obj;
    const t = existing ?? made;
    change.state = 'pending';
    change.doc = makeDoc(w, seq, gate, t ? { id: t.id, type: t.type, title: t.title } : null, built.anchor, actor, change.summary);
  }
  return { ok: true, change };
}

/** 상세의 속성 입력 하나를 변경 묶음으로 만든다. 결재가 걸리는 속성이면 결재 판정을 거친다. */
export function propChange(w: World, obj: string, prop: string, value: Val, seq: number, now: string = new Date().toISOString()): RunResult {
  const o = w.get(obj);
  if (!o) return { ok: false, error: ERR.target };
  const def = OT[o.type]?.props.find((p) => p.key === prop);
  const label = def?.label ?? prop;
  if (def?.type === 'int' && !(typeof value === 'number' && Number.isFinite(value))) return { ok: false, error: `${label} 값이 올바르지 않아 변경하지 못했습니다. 숫자를 입력해 주세요.` };
  if (o.type === 'TokenQuotaPolicy' && prop === 'tokenLimit' && !(Number.isInteger(value) && Number(value) >= 1)) return { ok: false, error: ERR.tokenLimit };
  if (same(o.props[prop], value)) return { ok: false, error: ERR.same };
  if (unknownValue(o)) return { ok: false, error: ERR.unknown };
  if (o.type === 'ToolBundle' && prop === 'locked' && codeLocked(o) && value !== true) return { ok: false, error: ERR.fixedBundle };
  // 건별 한도는 조작 버튼(용량 변경 · 기본값 복원)과 같은 변경을 만든다: 한도 · 개별 한도 여부 · 한도 변경 기록
  let ops: Op[] = [set(obj, prop, value)];
  if ((o.type === 'AgentSandbox' || o.type === 'Workspace') && (prop === 'quotaMB' || prop === 'custom')) {
    if (agentOfResource(w, o.id)?.props.variant === 'frozen') return { ok: false, error: ERR.frozen };
    const rc = () => `rc-local-${seq}`;
    if (prop === 'quotaMB') {
      if (!isCount(Number(value))) return { ok: false, error: ERR.quotaMB };
      ops = quotaOps(o, Number(value), true, rc);
    } else if (value === true) ops = quotaOps(o, typeof o.props.quotaMB === 'number' ? o.props.quotaMB : 0, true, rc).filter((x) => !(x.op === 'set' && x.prop === 'quotaMB'));
    else ops = quotaOps(o, settingNumber(w, defaultKeyOf(o)) ?? 0, false, rc);
    // 속성 입력 묶음은 첫 변경이 그 속성이어야 한다(isPropEdit)
    const first = (x: Op) => Number(x.op === 'set' && x.prop === prop);
    ops = [...ops].sort((a, b) => first(b) - first(a));
  }
  const ref = propRef(o.type, prop, o);
  const action = propAction(w, o, prop, value);
  const actor = ownerOf(w, obj);
  const gate = gateOf(w, action, actor);
  if (gate.kind === 'required' && gate.blocked) return { ok: false, error: ERR.noLine };
  const change: ChangeSet = {
    id: `chg-${seq}`, at: now, opId: 'prop.edit', target: obj, label: '속성 변경',
    summary: `${label} ${fmtValue(o.type, prop, o.props[prop], o)} → ${fmtValue(o.type, prop, value, o)}`,
    ops, menu: ref.menu, api: ref.api, via: ref.via, state: 'direct',
  };
  if (action && gate.kind === 'unknown') change.gateUnknown = gate.candidates;
  else if (action) change.action = action;
  if (actor) change.actor = actor;
  if (gate.kind === 'exempt') change.exempt = true;
  if (gate.kind === 'required') {
    change.state = 'pending';
    change.doc = makeDoc(w, seq, gate, { id: o.id, type: o.type, title: o.title }, undefined, actor, change.summary);
  }
  return { ok: true, change };
}

/** 그 속성의 속성 입력 묶음인가. */
export function isPropEdit(c: ChangeSet, obj: string, prop: string): boolean {
  const p = c.ops[0];
  return c.opId === 'prop.edit' && p?.op === 'set' && p.obj === obj && p.prop === prop;
}

/**
 * 속성 입력을 묶음 목록에 넣는다. 같은 속성에 바로 적용 중인 묶음이 있으면 그 자리에서 값만 바꾸고(원래 값으로 돌아오면 지운다),
 * 결재 대기 중인 묶음이 있으면 그 결재를 회수하고 새로 올린다. seq 는 지금까지 쓴 번호이고, 새 묶음을 만든 경우에만 늘어난다.
 */
export function editProp(w: World, changes: ChangeSet[], obj: string, prop: string, value: Val, seq: number, now: string = new Date().toISOString()): { result: RunResult; changes: ChangeSet[]; seq: number } {
  const result = propChange(w, obj, prop, value, seq + 1, now);
  if (!result.ok) return { result, changes, seq };
  const o = w.get(obj) as Obj;
  const prev = [...changes].reverse().find((c) => isPropEdit(c, obj, prop) && (c.state === 'direct' || c.state === 'pending'));
  if (prev?.state === 'direct' && result.change.state === 'direct') {
    // 요약의 이전 값은 처음 입력하기 전의 값으로 둔다(옛 형식처럼 요약이 빈 묶음은 빈 채로 둔다)
    const tail = ` → ${fmtValue(o.type, prop, o.props[prop], o)}`;
    const after = ` → ${fmtValue(o.type, prop, value, o)}`;
    const head = prev.summary.endsWith(tail) ? prev.summary.slice(0, -tail.length) : '';
    if (head && after === ` → ${head.slice(propLabel(o.type, prop).length + 1)}`) return { result, changes: changes.filter((c) => c !== prev), seq };
    const kept: ChangeSet = { ...prev, at: now, ops: result.change.ops, summary: head ? `${head}${after}` : prev.summary ? result.change.summary : '' };
    return { result: { ok: true, change: kept }, changes: changes.map((c) => (c === prev ? kept : c)), seq };
  }
  const rest = prev?.state === 'pending' ? changes.map((c) => (c === prev ? { ...c, state: 'canceled' as const, decidedAt: now } : c)) : changes;
  return { result, changes: [...rest, result.change], seq: seq + 1 };
}

/** 새 결재 요청이 올라오면 같은 조작 · 같은 대상의 앞선 결재 대기를 회수한다(제품은 대상 하나에 대기 결재 하나만 둔다). */
export function supersede(changes: ChangeSet[], made: ChangeSet, now: string = new Date().toISOString()): ChangeSet[] {
  if (made.state !== 'pending' || !made.target) return changes;
  return changes.map((c) => (c.id !== made.id && c.state === 'pending' && c.opId === made.opId && c.target === made.target ? { ...c, state: 'canceled' as const, decidedAt: now } : c));
}

// ── 적용 순서 · 저장 형식 ──

export const isApplied = (c: ChangeSet) => c.state === 'direct' || c.state === 'approved';

/** 변경 묶음을 만든 순서대로 변경(Op) 목록으로 편다. 적용 중인 묶음의 변경과, 결재를 탄 묶음의 결재 문서(상태 반영)를 낸다. */
export function expand(changes: ChangeSet[], now: number = Date.now()): Op[] {
  const out: Op[] = [];
  for (const c of changes) {
    if (isApplied(c)) out.push(...c.ops);
    if (!c.doc) continue;
    const status = c.state === 'direct' ? 'approved' : c.state;
    const at = Date.parse(c.at);
    const props: Record<string, Val> = { ...c.doc.obj.props, status, waitDays: status === 'pending' && Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / DAY)) : 0 };
    if (status === 'approved') { const { total } = stepOf(props.step); props.step = `${total}/${total}`; }
    if (c.note) props.note = c.note;
    out.push({ op: 'addObject', obj: { ...c.doc.obj, props } }, ...c.doc.links.map((link): Op => ({ op: 'addLink', link })));
  }
  return out;
}

/** 옛 직접 수정을 변경 묶음으로 옮긴다(요약 · 제품 대응은 화면이 describeChange 로 채운다). */
export function fromEdits(edits: PropEdit[]): ChangeSet[] {
  return edits.map((e, i) => ({
    id: `chg-${i + 1}`, at: '', opId: 'prop.edit', target: e.obj, label: '속성 변경', summary: '',
    ops: [set(e.obj, e.prop, e.value)], menu: '', api: '', via: 'admin', state: 'direct',
  }));
}

const isEdit = (x: unknown): x is PropEdit => !!x && typeof (x as PropEdit).obj === 'string' && typeof (x as PropEdit).prop === 'string' && !Array.isArray((x as { ops?: unknown }).ops);

/** 옛 형식({ obj, prop, value })이 섞인 배열을 변경 묶음 배열로 맞춘다. 이미 묶음뿐이면 그대로 돌려준다. */
export function normalize(items: (ChangeSet | PropEdit)[] = []): ChangeSet[] {
  if (!items.some(isEdit)) return items as ChangeSet[];
  return items.map((x, i) => (isEdit(x) ? { ...fromEdits([x])[0], id: `chg-${i + 1}` } : x));
}

export function toFile(changes: ChangeSet[], seq: number): { kind: 'xgen-aegis-changes'; version: 2; exportedAt: string; seq: number; changes: ChangeSet[] } {
  return { kind: 'xgen-aegis-changes', version: 2, exportedAt: new Date().toISOString(), seq, changes };
}

const isObj = (x: unknown): x is Obj => !!x && typeof (x as Obj).id === 'string' && typeof (x as Obj).type === 'string' && typeof (x as Obj).title === 'string' && typeof (x as Obj).props === 'object' && (x as Obj).props !== null;
const isLink = (x: unknown): x is Link => !!x && typeof (x as Link).type === 'string' && typeof (x as Link).from === 'string' && typeof (x as Link).to === 'string';
function isOp(x: unknown): x is Op {
  const p = x as { op?: string; obj?: unknown; prop?: unknown; link?: unknown; id?: unknown };
  if (!p || typeof p.op !== 'string' || !OP_KINDS.includes(p.op)) return false;
  if (p.op === 'set') return typeof p.obj === 'string' && typeof p.prop === 'string';
  if (p.op === 'addObject') return isObj(p.obj);
  if (p.op === 'removeObject') return typeof p.id === 'string';
  return isLink(p.link);
}

/** 설정 파일(또는 저장된 값)을 읽는다. 받는 꼴: 변경 묶음 파일(v2), 옛 직접 수정 파일(v1), { obj, prop, value } 배열. */
export function parseFile(json: unknown): { seq: number; changes: ChangeSet[] } {
  const j = json as { seq?: unknown; changes?: unknown; edits?: unknown } | null;
  const legacy = Array.isArray(j) ? j : Array.isArray(j?.edits) ? (j!.edits as unknown[]) : null;
  if (legacy) {
    const changes = fromEdits(legacy.filter(isEdit));
    return { seq: changes.length, changes };
  }
  if (!j || !Array.isArray(j.changes)) throw new Error('설정 파일 형식이 아닙니다');
  const s = (x: unknown) => (typeof x === 'string' ? x : '');
  const changes: ChangeSet[] = [];
  (j.changes as Partial<ChangeSet>[]).forEach((c) => {
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.ops) || !c.ops.every(isOp)) return;
    const doc = c.doc && isObj(c.doc.obj) && Array.isArray(c.doc.links) && c.doc.links.every(isLink) ? c.doc : undefined;
    const state = STATES.includes(c.state as ChangeState) ? (c.state as ChangeState) : 'direct';
    // 결재를 탄 상태인데 결재 문서가 없으면 승인할 수도 되돌릴 근거도 없어 버린다
    if (state !== 'direct' && !doc) return;
    const out: ChangeSet = {
      id: c.id, at: s(c.at), opId: s(c.opId) || 'prop.edit', target: typeof c.target === 'string' ? c.target : null, label: s(c.label), summary: s(c.summary),
      ops: c.ops, menu: s(c.menu), api: s(c.api), via: c.via === 'deploy' || c.via === 'none' ? c.via : 'admin', state,
    };
    if (typeof c.action === 'string') out.action = c.action;
    if (Array.isArray(c.gateUnknown)) out.gateUnknown = c.gateUnknown.map(String);
    if (c.exempt === true) out.exempt = true;
    if (typeof c.actor === 'string') out.actor = c.actor;
    if (doc) out.doc = doc;
    if (typeof c.decidedAt === 'string') out.decidedAt = c.decidedAt;
    if (typeof c.note === 'string') out.note = c.note;
    changes.push(out);
  });
  const maxId = changes.reduce((m, c) => Math.max(m, parseInt(c.id.replace(/^chg-/, ''), 10) || 0), 0);
  return { seq: Math.max(typeof j.seq === 'number' && Number.isFinite(j.seq) ? j.seq : 0, maxId), changes };
}

/** 대상 없음: 적용 중인데 대상이 최종 그래프에 없는 묶음(다시 동기화로 사라진 Object, 스키마에서 빠진 속성). 대상을 지우는 조작은 뺀다. */
export function staleOf(changes: ChangeSet[], w: World): ChangeSet[] {
  return changes.filter((c) => {
    if (!isApplied(c) || !c.target) return false;
    if (c.ops.some((p) => p.op === 'removeObject' && p.id === c.target)) return false;
    const o = w.get(c.target);
    if (!o) return true;
    return c.opId === 'prop.edit' && c.ops.some((p) => p.op === 'set' && !OT[o.type]?.props.some((d) => d.key === p.prop));
  });
}

/** 바뀐 값 강조: 적용 중인 묶음이 바꾼 속성('<obj>|<prop>')과 로컬에서 만든 Object(결재 문서 포함). */
export function touched(changes: ChangeSet[]): { props: Set<string>; objects: Set<string> } {
  const props = new Set<string>();
  const objects = new Set<string>();
  changes.forEach((c) => {
    if (c.doc) objects.add(c.doc.obj.id);
    if (!isApplied(c)) return;
    c.ops.forEach((p) => {
      if (p.op === 'set') props.add(`${p.obj}|${p.prop}`);
      else if (p.op === 'addObject') objects.add(p.obj.id);
    });
  });
  return { props, objects };
}

/** 변경 한 줄의 표시 값. 옛 직접 수정처럼 요약 · 제품 대응이 빈 묶음은 지금 그래프에서 채운다. */
export function describeChange(c: ChangeSet, w: World): { label: string; summary: string; menu: string; api: string; via: Via; targetTitle: string } {
  const t = c.target ? w.get(c.target) : undefined;
  const made = c.ops.find((p): p is Extract<Op, { op: 'addObject' }> => p.op === 'addObject' && p.obj.id === c.target)?.obj;
  let { summary, menu, api, via } = c;
  const first = c.ops[0];
  if (c.opId === 'prop.edit' && first?.op === 'set' && t && (!summary || !menu)) {
    if (!summary) summary = `${propLabel(t.type, first.prop)} ${fmtValue(t.type, first.prop, first.value, t)}`;
    if (!menu) ({ menu, api, via } = propRef(t.type, first.prop, t));
  }
  // 삭제한 대상은 그래프에 없어 이름을 못 찾는다. 요약에 이름이 있으니 아이디를 내지 않는다
  const removed = !t && !made && c.ops.some((x) => x.op === 'removeObject' && x.id === c.target);
  return { label: c.label || '속성 변경', summary: summary || NO_CHANGE, menu, api, via, targetTitle: t?.title ?? made?.title ?? (removed ? '' : c.target ?? '') };
}

/** 사용자별 관리 화면의 주소. */
export function deskHash(user?: string | null, item?: string | null): string {
  return `#/desk${user ? `/${encodeURIComponent(user)}${item ? `/${encodeURIComponent(item)}` : ''}` : ''}`;
}

// ── 조작 정의 표 ──

type OpRef = Pick<OpDef, 'api' | 'via'> & Partial<Pick<OpDef, 'menu' | 'gate' | 'verbs' | 'kind' | 'makes' | 'sets'>>;
/** 대상이 있는 조작에서만 쓴다(types 가 맞는 대상에서만 불린다). */
const tgt = (c: OpCtx) => c.target as Obj;
const exists = (c: OpCtx) => c.target?.props.exists !== false;
const titles = (w: World, ids: string[]) => ids.map((id) => w.get(id)?.title ?? id).join(' · ');
const yn = (b: boolean) => (b ? '예' : '아니요');

/** 예 / 아니요 속성 하나를 뒤집는 조작. labels 는 [예로 바꾸는 라벨, 아니요로 바꾸는 라벨]. */
function toggle(id: string, area: Area, type: string, prop: string, labels: [string, string], ref: OpRef, extra: Partial<OpDef> = {}): OpDef {
  return {
    id, area, types: [type],
    label: (c) => (c.target?.props[prop] === true ? labels[1] : labels[0]),
    build: (_v, c) => {
      const cur = tgt(c).props[prop] === true;
      return { ops: [set(tgt(c).id, prop, !cur)], summary: `${propLabel(type, prop)} ${yn(cur)} → ${yn(!cur)}` };
    },
    ...ref, ...extra,
  };
}

/** 값 목록 속성 하나를 선택 하나로 바꾸는 조작. */
function choose(id: string, area: Area, type: string, prop: string, label: string, ref: OpRef, extra: Partial<OpDef> = {}, options?: Record<string, string>): OpDef {
  return {
    id, area, types: [type], label,
    fields: [{ key: prop, label: propLabel(type, prop), kind: 'select', options: options ?? optionsOf(type, prop), required: true, initial: (c) => { const v = str(c.target?.props[prop]); return v in (options ?? optionsOf(type, prop)) ? v : null; } }],
    build: (v, c) => ({ ops: [set(tgt(c).id, prop, str(v[prop]))], summary: `${propLabel(type, prop)} ${fmtValue(type, prop, tgt(c).props[prop])} → ${fmtValue(type, prop, str(v[prop]))}` }),
    ...ref, ...extra,
  };
}

/** 배포 값 설정을 출처로 둔 속성(스키마 속성의 source 가 설정 키)을 바꾸는 조작: 그 설정이 있으면 설정 값도 같이 바꾼다. 선택지는 스키마 값 목록(확인 안 됨 값 빼고) */
function mirrored(id: string, area: Area, type: string, prop: string, label: string): OpDef {
  const key = OT[type]?.props.find((p) => p.key === prop)?.source ?? '';
  const options = Object.fromEntries(Object.entries(optionsOf(type, prop)).filter(([k]) => k !== 'unknown'));
  return choose(id, area, type, prop, label, { api: key ? `환경 변수 ${key}` : '대응 API 확인 안 됨', via: key ? 'deploy' : 'none', sets: prop }, {
    build: (v, c) => {
      const s = key ? c.w.setting(key) : undefined;
      const next = str(v[prop]);
      return { ops: [set(tgt(c).id, prop, next), ...(s ? [set(s.id, 'value', next)] : [])], summary: `${propLabel(type, prop)} ${fmtValue(type, prop, tgt(c).props[prop])} → ${fmtValue(type, prop, next)}` };
    },
  }, options);
}

/** 고른 대상으로 Link 를 추가하는 조작(대상 → 고른 것). */
function addLinks(id: string, area: Area, types: string[], link: string, label: OpDef['label'], field: Pick<Field, 'label' | 'pickTypes'> & Partial<Field>, ref: OpRef, extra: Partial<OpDef> = {}): OpDef {
  return {
    id, area, types, label,
    fields: [{ key: 'targets', kind: 'picks', required: true, pickFilter: (o, c) => !c.w.out(tgt(c).id, link).some((x) => x.id === o.id), ...field }],
    build: (v, c) => ({ ops: list(v.targets).map((to) => add(link, tgt(c).id, to)), summary: `${field.label} 추가 · ${titles(c.w, list(v.targets))}` }),
    ...ref, ...extra,
  };
}

/** 지금 연결된 것 가운데 고른 것의 Link 를 지우는 조작. */
function removeLinks(id: string, area: Area, types: string[], link: string, label: string, fieldLabel: string, ref: OpRef, extra: Partial<OpDef> = {}): OpDef {
  return {
    id, area, types, label,
    when: (c) => c.w.out(tgt(c).id, link).length > 0,
    fields: [{ key: 'targets', label: fieldLabel, kind: 'multi', required: true, options: (c) => Object.fromEntries(c.w.out(tgt(c).id, link).map((o) => [o.id, o.title])) }],
    build: (v, c) => ({ ops: list(v.targets).map((to) => del(link, tgt(c).id, to)), summary: `${fieldLabel} 제외 · ${titles(c.w, list(v.targets))}` }),
    ...ref, ...extra,
  };
}

/** 그 종류를 관리 대상으로 둔 자원 종류(결재 대기 문서를 달 기준). 자원 종류의 「관리 대상 타입」 속성에서 찾는다 */
const kindOf = (w: World, type: string) => w.ofType('ResourceKind').find((k) => k.props.instanceType === type);
/** 새 항목의 결재 대상 Link: 설치에서 그 종류에 걸린 결재 대상 행위 전부(행위 key 를 적지 않는다). */
const gated = (w: World, from: string, type: string): Op[] => gatesOfType(w, type).map((a) => add('gatedBy', from, a.id));

/** 자산 등록 조작. props 는 입력 값에서 Object 속성을 만든다. */
function register(id: string, type: string, prefix: string, label: string, fields: Field[], props: (v: Values) => Record<string, Val>, ref: OpRef, title: (v: Values) => string = (v) => str(v.name)): OpDef {
  return {
    id, area: 'asset', types: ['*'], label, fields, kind: 'create', makes: type,
    build: (v, c, newId) => {
      const oid = newId(prefix);
      const owner = str(v.owner);
      return {
        ops: [make(oid, type, title(v), props(v)), ...(owner && LT.owns.to.includes(type) ? [add('owns', owner, oid)] : []), ...gated(c.w, oid, type)],
        summary: `${OT[type].label} ${title(v)} 등록`, target: oid, anchor: kindOf(c.w, type)?.id,
      };
    },
    ...ref,
  };
}

const nameField: Field = { key: 'name', label: '이름', kind: 'text', required: true };
const ownerField = (required: boolean): Field => ({ key: 'owner', label: '소유자', kind: 'pick', pickTypes: ['Person'], required });
const shareTypes = ['Role', 'Department'];

// 결재선
const relink = (lineId: string, who: Obj[]): Op[] => [
  del('approver', lineId),
  ...who.map((p, i) => add('approver', lineId, p.id, i + 1)),
  set(lineId, 'order', who.map((p) => p.title).join(' → ')),
  ...(who.length ? [set(lineId, 'approverType', who.some((p) => p.type === 'Role') ? 'role' : 'person')] : []),
];
const stepOptions = (c: OpCtx) => Object.fromEntries(stepsOf(c.w, tgt(c).id).map((s, i) => [s.who.id, `${i + 1}차 ${s.who.title}`]));

// 손 조작이 부르는 제품 API(그 조작이 하는 일의 사실. 메뉴 · 화면은 화면 계약에서 찾는다)
const AP_API = 'PUT /api/admin/approval/policies/{action_type}';
const LINE_API = 'PUT /api/admin/approval/lines/{line_id}';
const FORM_API = 'PUT /api/admin/approval/forms/{form_id}';
const ROLE_TOOL_API = 'PUT /api/node/tool-permission/roles/{role_name}';
const MODEL_API = 'PATCH /api/admin/llm-catalog/{id}';
const DB_API = 'PATCH /api/admin/database-connection/{connection_id}';
const RES_LIMIT: OpRef = { api: 'PUT /api/agentflow/{workflow_id}/resources/limits', via: 'admin' };
const TQ_EDIT: OpRef = { api: 'PATCH /api/admin/user-token/policy/{id}', via: 'admin' };

// 도구 통제
/** 코드에서 잠근 묶음: 설치 가지의 묶음 정의(또는 판을 확인한 제품 사실)가 잠근 것(데이터의 codeLocked) */
const codeLocked = (o?: Obj | null) => !!o && o.props.locked === true && o.props.codeLocked === true;
const lockedReason = (o: Obj) => (o.props.locked === true ? '잠긴 묶음' : null);
const MODE_LABEL: Record<string, string> = { unset: '설정 안 함', observe: '기록만', enforce: '막기' };

// 샌드박스 · 자원
const settingValue = (w: World, key: string) => w.setting(key)?.props.value;
const agentOfResource = (w: World, id: string) => [...w.in(id, 'hasResource'), ...w.in(id, 'storesIn')].find((a) => a.type === 'Agent');
const isFrozen = (c: OpCtx) => agentOfResource(c.w, tgt(c).id)?.props.variant === 'frozen';
/** 이 샌드박스와 같은 에이전트의 보관본. */
const snapshotsOf = (c: OpCtx) => { const agent = agentOfResource(c.w, tgt(c).id); return agent ? c.w.out(agent.id, 'hasResource').filter((x) => x.type === 'Snapshot') : []; };
const resTarget = (o: Obj) => (o.type === 'Workspace' ? 'workspace' : 'sandbox');
/** 자원 기본 한도 정책의 네 값(제품 규칙: 자원 한도 정책 API 가 함께 저장하는 설정 키) */
const RES_KEYS = { wsDefault: 'AGENT_RESOURCE_WORKSPACE_DEFAULT_MB', wsMax: 'AGENT_RESOURCE_WORKSPACE_MAX_MB', sbxDefault: 'AGENT_RESOURCE_SANDBOX_DEFAULT_MB', sbxMax: 'AGENT_RESOURCE_SANDBOX_MAX_MB' } as const;
const RES_KEY_SET = new Set<string>(Object.values(RES_KEYS));
const defaultKeyOf = (o: Obj) => (o.type === 'Workspace' ? RES_KEYS.wsDefault : RES_KEYS.sbxDefault);
/** 기본 한도 정책의 자원 종류: 네 설정이 모두 설정하는(configures) 자원 종류(설치 데이터의 연결) */
export const resPolicyKind = (w: World) => {
  const sets = Object.values(RES_KEYS).map((k) => w.setting(k)).filter((x): x is Obj => !!x);
  if (sets.length < Object.keys(RES_KEYS).length) return undefined;
  return w.out(sets[0].id, 'configures').find((k) => k.type === 'ResourceKind' && sets.every((s) => w.out(s.id, 'configures').some((x) => x.id === k.id)));
};
const isResPolicyTarget = (c: OpCtx) => (c.target?.type === 'ResourceKind' ? c.target.id === resPolicyKind(c.w)?.id : RES_KEY_SET.has(str(c.target?.props.key)));
/** 배포 설정 값(설치의 배포 기본값, 설정의 deployValue). 하나라도 모르면 null: 복원을 내지 않는다(값을 지어 내지 않는다) */
const deployLimits = (w: World): Record<keyof typeof RES_KEYS, number> | null => {
  const out = Object.fromEntries(RES_FIELDS.map((k) => { const v = str(w.setting(RES_KEYS[k])?.props.deployValue); return [k, v !== '' && Number.isFinite(Number(v)) ? Number(v) : null]; }));
  return Object.values(out).every((x) => x !== null) ? (out as Record<keyof typeof RES_KEYS, number>) : null;
};
const RES_FIELD_LABEL: Record<keyof typeof RES_KEYS, string> = { wsDefault: '작업 공간 기본', wsMax: '작업 공간 사용자 최대', sbxDefault: '샌드박스 기본', sbxMax: '샌드박스 사용자 최대' };
const RES_FIELDS = Object.keys(RES_KEYS) as (keyof typeof RES_KEYS)[];
const settingNumber = (w: World, key: string): number | null => { const v = str(settingValue(w, key)); const n = Number(v); return v !== '' && Number.isFinite(n) ? n : null; };

/** 기본 한도 네 값을 바꾸는 변경: 바뀐 설정 값, 바뀐 종류마다 한도 변경 기록, 기록 Link. */
function resPolicyOps(c: OpCtx, next: Record<keyof typeof RES_KEYS, number>, newId: (p: string) => string): { ops: Op[]; summary: string } {
  const ops: Op[] = [];
  const parts: string[] = [];
  const cur = Object.fromEntries(RES_FIELDS.map((k) => [k, settingNumber(c.w, RES_KEYS[k])])) as Record<keyof typeof RES_KEYS, number | null>;
  RES_FIELDS.forEach((k) => {
    const s = c.w.setting(RES_KEYS[k]);
    if (!s || cur[k] === next[k]) return;
    ops.push(set(s.id, 'value', String(next[k])));
    parts.push(`${RES_FIELD_LABEL[k]} ${fmtSetting(s.props.value, RES_KEYS[k])} → ${fmtSetting(String(next[k]), RES_KEYS[k])}`);
  });
  const kind = resPolicyKind(c.w)?.id;
  ([['workspace', 'wsDefault', 'wsMax'], ['sandbox', 'sbxDefault', 'sbxMax']] as const).forEach(([target, d, m]) => {
    if (cur[d] === next[d] && cur[m] === next[m]) return;
    const id = newId('rc');
    const props: Record<string, Val> = { target, toMB: next[d], source: 'admin', platform: true, at: today() };
    if (cur[d] !== null) props.fromMB = cur[d];
    ops.push(make(id, 'ResourceChange', `한도 변경 · ${target === 'workspace' ? '작업 공간' : '샌드박스'} 기본 한도`, props));
    if (kind) ops.push(add('logs', kind, id));
    // 개별 한도가 아닌 건은 기본 한도를 따른다(고정본의 자원은 그대로)
    if (cur[d] !== next[d]) {
      c.w.ofType(target === 'workspace' ? 'Workspace' : 'AgentSandbox').forEach((x) => {
        if (x.props.custom === true || typeof x.props.quotaMB !== 'number' || x.props.quotaMB === next[d] || agentOfResource(c.w, x.id)?.props.variant === 'frozen') return;
        ops.push(set(x.id, 'quotaMB', next[d]));
      });
    }
  });
  return { ops, summary: parts.join(' · ') };
}

/** 건별 한도 변경: 한도 · 개별 한도 여부, 한도 변경 기록, 기록 Link. 개별 한도가 아니면(기본값 복원) 기록에 변경 한도를 적지 않는다. */
function quotaOps(o: Obj, quota: number, custom: boolean, newId: (p: string) => string): Op[] {
  const id = newId('rc');
  const props: Record<string, Val> = { target: resTarget(o), source: 'admin', platform: false, at: today() };
  if (typeof o.props.quotaMB === 'number') props.fromMB = o.props.quotaMB;
  if (custom) props.toMB = quota;
  return [set(o.id, 'quotaMB', quota), set(o.id, 'custom', custom), make(id, 'ResourceChange', `한도 변경 · ${o.title}`, props), add('logs', o.id, id)];
}

// 토큰
const TARGET_LABEL = optionsOf('TokenQuotaPolicy', 'targetType');
const needsRole = (t: unknown) => t === 'role' || t === 'role_total';
const quotaTarget = (v: Values) => (needsRole(v.targetType) ? str(v.targetRole) || str(v.target) : v.targetType === 'user' ? str(v.targetUser) || str(v.target) : '');
const limitError = (v: Values) => (v.tokenLimit !== null && v.tokenLimit !== undefined && str(v.tokenLimit) !== '' && !(Number.isInteger(num(v.tokenLimit)) && num(v.tokenLimit) >= 1) ? ERR.tokenLimit : null);
const quotaCommon = (init: (key: string, fallback: string) => (c: OpCtx) => FieldValue): Field[] => [
  { key: 'period', label: '기간', kind: 'select', options: optionsOf('TokenQuotaPolicy', 'period'), required: true, initial: init('period', 'monthly') },
  { key: 'scope', label: '범위', kind: 'select', options: optionsOf('TokenQuotaPolicy', 'scope'), required: true, initial: init('scope', 'total') },
  { key: 'model', label: '모델', kind: 'pick', pickTypes: ['LlmModel'], hint: '선택하지 않은 경우 모든 모델에 적용합니다.', initial: (c) => (c.target ? c.w.out(c.target.id, 'forModel')[0]?.id ?? null : null) },
  { key: 'deployScope', label: '배포 상태 범위', kind: 'select', options: optionsOf('TokenQuotaPolicy', 'deployScope'), required: true, initial: init('deployScope', 'all') },
  { key: 'tokenLimit', label: '한도', kind: 'number', unit: '토큰', required: true, initial: (c) => (typeof c.target?.props.tokenLimit === 'number' ? c.target.props.tokenLimit : null) },
  { key: 'onExceed', label: '초과한 경우', kind: 'select', options: optionsOf('TokenQuotaPolicy', 'onExceed'), required: true, initial: init('onExceed', 'block') },
];
const QUOTA_PROPS = ['period', 'scope', 'deployScope', 'onExceed'];
const quotaLine = (v: Values) => `${fmtValue('TokenQuotaPolicy', 'period', str(v.period))} · ${fmtValue('TokenQuotaPolicy', 'scope', str(v.scope))} · 한도 ${fmtTokens(num(v.tokenLimit))} 토큰 · ${fmtValue('TokenQuotaPolicy', 'onExceed', str(v.onExceed))}`;

// 에이전트 · 외부 노출
const isOriginal = (c: OpCtx) => !c.target?.props.variant || c.target.props.variant === 'original';
const exposuresOf = (c: OpCtx) => c.w.in(tgt(c).id, 'exposes');
const AUDIENCE_RANK: Record<string, number> = { none: 0, users: 1, public: 2 };
const APP_API = '/api/agentflow/agent-apps/{workflow_id}/{slug}';
/** 앱 · 대화 공유의 누구나 범위 차단 스위치(제품 규칙) */
const PUBLIC_SHARE_KEY = 'SHARE_PUBLIC_AUDIENCE';

// 자산(스키마의 사용 Link 가 가리키는 종류)
const ASSET_TYPES = LT.uses.to.filter((t) => t !== 'LlmModel');
const SHARE_API: Record<string, string> = { DbConnection: DB_API, McpServer: 'PATCH /api/mcp/sessions/{session_id}/share', Collection: 'PATCH /api/retrieval/collections/{collection_name}' };
const STOP_API: Record<string, string> = { DbConnection: `${DB_API}(is_active)`, McpServer: 'DELETE /api/mcp/sessions/{session_id}' };
const DELETE_API: Record<string, string> = {
  DbConnection: 'DELETE /api/admin/database-connection/{connection_id}', LlmModel: 'DELETE /api/admin/llm-catalog/{id}', ApiTool: 'DELETE /api/tools/storage/delete/{function_id}',
  McpServer: 'DELETE /api/mcp/sessions/{session_id}', Collection: 'DELETE /api/retrieval/collections', SshServer: 'DELETE /api/agentflow/user-ssh/servers/{name}', FileStore: '확인 필요',
};
const usersOf = (c: OpCtx) => c.w.in(tgt(c).id, 'uses').filter((a) => a.type === 'Agent');
const SCOPE_RANK: Record<string, number> = { superuser: 0, roles: 1, all: 2 };

// 통제 정책 · 운영 설정
/** 그 종류의 대표 화면의 화면 계약 쓰기 API 가운데 낱말이 맞는 것(통제 정책의 종류 · 연결 출처 낱말). 없으면 undefined */
const screenApi = (type: string, words: string[], not: string[] = []): ContractAction | undefined => {
  const ws = new Set(words.map(stem));
  const home = LIVE_MENUS.find((m) => m.primary?.includes(type));
  const hit = (a: ContractAction) => { const aw = new Set([...wordsOf(a.path), ...(a.opWords ?? []).map(stem)]); return [...ws].some((x) => aw.has(x)) && !not.some((x) => aw.has(stem(x))); };
  return (home?.actions ?? []).find((a) => a.method !== 'DELETE' && hit(a));
};
/** 통제 정책을 바꾸는 제품 API: 대표 화면의 쓰기 API 중 그 정책 종류 낱말이 경로에 든 것(만들기 · 지우기는 아니다) */
const policyApi = (c: OpCtx) => (c.target && c.target.props.exists !== false ? screenApi('ControlPolicy', wordsOf(c.target.props.policyType), ['create', 'delete']) : undefined);
/** 통제 정책의 적용 대상을 바꾸는 제품 API: 적용 Link 의 출처 낱말(policy_targets)이 든 쓰기 API */
const targetApi = (c: OpCtx) => (c.target && c.target.props.exists !== false ? screenApi('ControlPolicy', wordsOf(LT.appliesTo.source).filter((x) => x !== 'policy')) : undefined);
const apiOf = (a?: ContractAction) => (a ? `${a.method} ${a.path}` : '대응 API 확인 안 됨');
/** 설정 키를 출처로 둔 속성(스키마 속성의 source 가 그 키): 설정 값과 그 속성은 같은 값이다(러너 운영 방식 ↔ SANDBOX_ROLE) */
const mirrorsOf = (key: string): { type: string; prop: PropDef }[] => OBJECT_TYPES.flatMap((t) => t.props.filter((p) => p.source === key).map((prop) => ({ type: t.id, prop })));
const castTo = (p: PropDef, v: string): Val => (p.type === 'int' ? Number(v) : p.type === 'bool' ? v === 'true' : v);
/** 설정 값을 바꾸는 변경: 값, 제품에 없던 통제는 있음으로, 닫는 값이면 실패한 경우 통과를 끈다, 그 키를 출처로 둔 속성도 같은 값으로 */
function settingOps(w: World, o: Obj, next: string): Op[] {
  const key = str(o.props.key);
  return [
    set(o.id, 'value', next),
    ...(o.props.exists === false ? [set(o.id, 'exists', true)] : []),
    ...(o.props.failOpen === true && settingTightens(w, o, next) === true ? [set(o.id, 'failOpen', false)] : []),
    ...mirrorsOf(key).flatMap(({ type, prop }) => w.ofType(type).map((x) => set(x.id, prop.key, castTo(prop, next)))),
  ];
}
const settingNext = (v: Values, c: OpCtx) => (fieldsOf(SETTING_VALUE_DEF, c)[0]?.kind === 'number' ? String(num(v.value)) : str(v.value));

export const OPS: OpDef[] = [
  // 1.1 결재 정책
  // 요청 자체가 결재인 행위는 제품이 결재 필수 칸을 잠근다: 끄는 조작을 내지 않는다
  {
    id: 'approval.line.set', area: 'approval', types: ['ApprovalAction'], when: exists,
    label: (c) => (c.w.out(tgt(c).id, 'routesTo').length ? '기본 결재선 변경' : '기본 결재선 지정'),
    fields: [{ key: 'line', label: '결재선', kind: 'pick', pickTypes: ['ApprovalLine'], required: true, initial: (c) => c.w.out(tgt(c).id, 'routesTo')[0]?.id ?? null }],
    build: (v, c) => ({ ops: [add('routesTo', tgt(c).id, str(v.line))], summary: `기본 결재선 ${c.w.out(tgt(c).id, 'routesTo')[0]?.title ?? '지정 안 함'} → ${c.w.get(str(v.line))?.title ?? str(v.line)}` }),
    api: AP_API, via: 'admin',
  },
  {
    id: 'approval.line.clear', area: 'approval', types: ['ApprovalAction'], label: '기본 결재선 해제', confirm: 'plain',
    when: (c) => c.w.out(tgt(c).id, 'routesTo').length > 0,
    confirmText: (c) => `${tgt(c).title}의 기본 결재선 지정을 해제합니다.`,
    validate: (_v, c) => (tgt(c).props.lineLocked === true ? '결재선 고정이 켜져 있어 결재선을 해제하지 못했습니다. 결재선 고정을 먼저 해제해 주세요.' : null),
    build: (_v, c) => ({ ops: [del('routesTo', tgt(c).id)], summary: `기본 결재선 ${c.w.out(tgt(c).id, 'routesTo')[0]?.title ?? ''} → 지정 안 함` }),
    api: AP_API, via: 'admin',
  },
  toggle('approval.lock', 'approval', 'ApprovalAction', 'lineLocked', ['결재선 고정', '결재선 고정 해제'], { api: AP_API, via: 'admin' }, { when: exists }),
  {
    id: 'approval.action.add', area: 'approval', types: ['ApprovalAction'], label: '결재 행위 추가', when: (c) => c.target?.props.exists === false,
    fields: [{ key: 'line', label: '결재선', kind: 'pick', pickTypes: ['ApprovalLine'], hint: '선택한 경우 결재선 고정을 함께 적용합니다.' }],
    build: (v, c) => {
      const id = tgt(c).id;
      const line = str(v.line);
      return { ops: [set(id, 'exists', true), set(id, 'required', true), ...(line ? [set(id, 'lineLocked', true), add('routesTo', id, line)] : [])], summary: `결재 행위 없음 → 결재 필수${line ? ` · ${c.w.get(line)?.title ?? line}` : ''}` };
    },
    api: '결재 카탈로그에 없는 행위', via: 'none',
  },
  choose('approval.approverRule', 'approval', 'ApprovalAction', 'approverRule', '결재자 지정 방식', { api: '대응 칸 없음', via: 'none' }),

  // 1.2 결재선 · 양식
  {
    id: 'line.create', area: 'line', types: ['*'], label: '새 결재선',
    fields: [nameField, { key: 'approver', label: '1차 결재자', kind: 'pick', pickTypes: ['Person', 'Role'], required: true }],
    build: (v, c, newId) => {
      const id = newId('line');
      const who = c.w.get(str(v.approver));
      return {
        ops: [make(id, 'ApprovalLine', str(v.name), { order: who?.title ?? '', approverType: who?.type === 'Role' ? 'role' : 'person', external: false }), add('approver', id, str(v.approver), 1)],
        summary: `결재선 ${str(v.name)} · 1차 ${who?.title ?? ''}`, target: id,
      };
    },
    api: 'POST /api/admin/approval/lines', via: 'admin',
  },
  {
    id: 'line.step.add', area: 'line', types: ['ApprovalLine'], label: '결재자 추가',
    fields: [{ key: 'approver', label: '결재자', kind: 'pick', pickTypes: ['Person', 'Role'], required: true, pickFilter: (o, c) => !c.w.out(tgt(c).id, 'approver').some((x) => x.id === o.id) }],
    build: (v, c) => {
      const who = [...stepsOf(c.w, tgt(c).id).map((s) => s.who), c.w.get(str(v.approver))].filter((p): p is Obj => !!p);
      return { ops: relink(tgt(c).id, who), summary: `${who.length}차 결재자 ${who[who.length - 1]?.title ?? ''} 추가` };
    },
    api: LINE_API, via: 'admin',
  },
  {
    id: 'line.step.move', area: 'line', types: ['ApprovalLine'], label: '결재 순서 변경', when: (c) => stepsOf(c.w, tgt(c).id).length >= 2,
    fields: [
      { key: 'step', label: '단계', kind: 'select', options: stepOptions, required: true },
      { key: 'dir', label: '방향', kind: 'select', options: { up: '앞으로', down: '뒤로' }, required: true, initial: () => 'down' },
    ],
    validate: (v, c) => {
      const ids = stepsOf(c.w, tgt(c).id).map((s) => s.who.id);
      const i = ids.indexOf(str(v.step));
      if (i < 0 || !str(v.dir)) return null;
      return (v.dir === 'up' ? i === 0 : i === ids.length - 1) ? '옮길 자리가 없어 순서를 변경하지 못했습니다. 다른 단계 또는 방향을 선택해 주세요.' : null;
    },
    build: (v, c) => {
      const who = stepsOf(c.w, tgt(c).id).map((s) => s.who);
      const i = who.findIndex((p) => p.id === str(v.step));
      const j = v.dir === 'up' ? i - 1 : i + 1;
      [who[i], who[j]] = [who[j], who[i]];
      return { ops: relink(tgt(c).id, who), summary: `차례 ${who.map((p) => p.title).join(' → ')}` };
    },
    api: LINE_API, via: 'admin',
  },
  {
    id: 'line.step.remove', area: 'line', types: ['ApprovalLine'], label: '결재자 삭제', confirm: 'plain', when: (c) => stepsOf(c.w, tgt(c).id).length > 0,
    fields: [{ key: 'step', label: '단계', kind: 'select', options: stepOptions, required: true }],
    confirmText: () => '선택한 단계의 결재자를 삭제하고 남은 순서를 다시 매깁니다.',
    build: (v, c) => {
      const all = stepsOf(c.w, tgt(c).id).map((s) => s.who);
      const gone = all.find((p) => p.id === str(v.step));
      return { ops: relink(tgt(c).id, all.filter((p) => p.id !== str(v.step))), summary: `결재자 ${gone?.title ?? ''} 삭제` };
    },
    api: LINE_API, via: 'admin',
  },
  {
    id: 'line.form.set', area: 'line', types: ['ApprovalLine'], label: (c) => (c.w.out(tgt(c).id, 'usesForm').length ? '양식 변경' : '양식 연결'),
    fields: [{ key: 'form', label: '양식', kind: 'pick', pickTypes: ['ApprovalForm'], required: true, initial: (c) => c.w.out(tgt(c).id, 'usesForm')[0]?.id ?? null }],
    build: (v, c) => ({ ops: [add('usesForm', tgt(c).id, str(v.form))], summary: `양식 ${c.w.out(tgt(c).id, 'usesForm')[0]?.title ?? '없음'} → ${c.w.get(str(v.form))?.title ?? str(v.form)}` }),
    api: `${LINE_API}/form`, via: 'admin',
  },
  {
    id: 'line.form.clear', area: 'line', types: ['ApprovalLine'], label: '양식 연결 해제', confirm: 'plain', when: (c) => c.w.out(tgt(c).id, 'usesForm').length > 0,
    confirmText: (c) => `${tgt(c).title}의 양식 연결을 해제합니다.`,
    build: (_v, c) => ({ ops: [del('usesForm', tgt(c).id)], summary: `양식 ${c.w.out(tgt(c).id, 'usesForm')[0]?.title ?? ''} → 없음` }),
    api: `${LINE_API}/form`, via: 'admin',
  },
  {
    id: 'form.create', area: 'line', types: ['*'], label: '새 결재 양식',
    fields: [nameField, { key: 'evaluation', label: '평가지 포함', kind: 'bool' }],
    build: (v, c, newId) => {
      const id = newId('form');
      const ev = v.evaluation === true ? c.w.ofType('EvaluationForm')[0] : undefined;
      return {
        ops: [make(id, 'ApprovalForm', str(v.name), { steps: '1단계', hasEvaluation: v.evaluation === true }), ...(ev ? [add('evaluates', id, ev.id)] : [])],
        summary: `결재 양식 ${str(v.name)}${v.evaluation === true ? ' · 평가지 포함' : ''}`, target: id,
      };
    },
    api: 'POST /api/admin/approval/forms', via: 'admin',
  },
  {
    id: 'form.evaluation', area: 'line', types: ['ApprovalForm'], label: (c) => (c.target?.props.hasEvaluation === true ? '평가지 제외' : '평가지 포함'),
    build: (_v, c) => {
      const id = tgt(c).id;
      if (tgt(c).props.hasEvaluation === true) return { ops: [set(id, 'hasEvaluation', false), del('evaluates', id)], summary: '평가지 포함 예 → 아니요' };
      const ev = c.w.ofType('EvaluationForm')[0];
      return { ops: [set(id, 'hasEvaluation', true), ...(ev ? [add('evaluates', id, ev.id), set(ev.id, 'inApproval', true)] : [])], summary: '평가지 포함 아니요 → 예' };
    },
    api: `${FORM_API}(evaluation)`, via: 'admin',
  },

  // 1.4 도구 통제
  {
    id: 'tool.role.allow', area: 'tool', types: ['Role'], label: '허용 묶음 추가',
    fields: [{ key: 'bundles', label: '묶음', kind: 'picks', pickTypes: ['ToolBundle'], required: true, pickFilter: (o, c) => !c.w.out(tgt(c).id, 'allows').some((x) => x.id === o.id), pickDisabled: lockedReason }],
    build: (v, c) => {
      const id = tgt(c).id;
      const unset = !tgt(c).props.toolMode || tgt(c).props.toolMode === 'unset';
      return {
        ops: [...list(v.bundles).map((b) => add('allows', id, b)), ...(unset ? [set(id, 'toolMode', 'observe'), ...gated(c.w, id, 'Role')] : [])],
        summary: `허용 묶음 추가 · ${titles(c.w, list(v.bundles))}${unset ? ' · 적용 방식 설정 안 함 → 기록만' : ''}`,
      };
    },
    api: ROLE_TOOL_API, via: 'admin',
  },
  removeLinks('tool.role.deny', 'tool', ['Role'], 'allows', '허용 묶음 제거', '묶음', { api: ROLE_TOOL_API, via: 'admin', gate: false }),
  {
    id: 'tool.role.mode', area: 'tool', types: ['Role'], label: '적용 방식 변경',
    fields: [{ key: 'mode', label: '적용 방식', kind: 'select', options: MODE_LABEL, required: true, initial: (c) => str(c.target?.props.toolMode) || 'unset' }],
    build: (v, c) => {
      const id = tgt(c).id;
      const cur = str(tgt(c).props.toolMode) || 'unset';
      const next = str(v.mode);
      const links = next === 'unset' ? [del('allows', id), ...gatesOfType(c.w, 'Role').map((a) => del('gatedBy', id, a.id))] : cur === 'unset' ? gated(c.w, id, 'Role') : [];
      return { ops: [set(id, 'toolMode', next), ...links], summary: `적용 방식 ${MODE_LABEL[cur] ?? cur} → ${MODE_LABEL[next] ?? next}` };
    },
    // 제품 규칙: 막기에서 낮추는 쪽만 결재(강화는 바로 적용)
    gate: (v, c) => c.target?.props.toolMode === 'enforce' && v.mode !== 'enforce', sets: 'toolMode',
    api: `${ROLE_TOOL_API} · DELETE /api/node/tool-permission/roles/{role_name}`, via: 'admin',
  },
  {
    id: 'tool.exception.grant', area: 'tool', types: ['*'], label: '워크플로 예외 등록',
    fields: [
      { key: 'person', label: '사용자', kind: 'pick', pickTypes: ['Person'], required: true },
      { key: 'agent', label: '에이전트', kind: 'pick', pickTypes: ['Agent'], required: true },
      { key: 'bundle', label: '묶음', kind: 'pick', pickTypes: ['ToolBundle'], required: true, pickDisabled: lockedReason },
      { key: 'version', label: '적용 버전', kind: 'text', required: true, initial: () => 'v1' },
      { key: 'until', label: '만료일', kind: 'date', required: true },
      { key: 'reason', label: '사유', kind: 'text', required: true },
    ],
    validate: (v) => (str(v.until) && str(v.until) < today() ? '만료일이 지난 날짜여서 예외를 등록하지 못했습니다. 오늘 이후의 날짜를 선택해 주세요.' : null),
    build: (v, c, newId) => {
      const id = newId('tx');
      const [person, agent, bundle] = [str(v.person), str(v.agent), str(v.bundle)];
      return {
        ops: [
          make(id, 'ToolException', `예외 · ${c.w.get(person)?.title ?? person} · ${c.w.get(bundle)?.title ?? bundle}`, { status: 'active', version: str(v.version), until: str(v.until), reason: str(v.reason) }),
          add('exceptionFor', id, person), add('exceptionOn', id, agent), add('opens', id, bundle), ...gated(c.w, id, 'ToolException'),
        ],
        summary: `${c.w.get(person)?.title ?? person} · ${c.w.get(agent)?.title ?? agent} · ${c.w.get(bundle)?.title ?? bundle} · ${str(v.version)} · 만료 ${str(v.until)}`,
        target: id, anchor: agent,
      };
    },
    kind: 'create', makes: 'ToolException', api: 'POST /api/node/tool-permission/exceptions', via: 'admin',
  },
  toggle('tool.bundle.lock', 'tool', 'ToolBundle', 'locked', ['묶음 잠금', '묶음 잠금 해제'], { api: '회사 상한 기능 없음', via: 'none', gate: (_v, c) => c.target?.props.locked === true, verbs: ['policy'], sets: 'locked' }, {
    confirm: (c) => (c.target?.props.locked === true ? 'plain' : null),
    confirmText: () => '잠금을 해제하면 역할 설정과 워크플로 예외로 이 묶음을 허용할 수 있습니다.',
    disabled: (c) => (codeLocked(c.target) ? '코드에서 고정한 묶음' : null),
  }),
  {
    id: 'tool.deploy.allow', area: 'tool', types: ['Agent'], label: '배포 허용 묶음 지정', when: (c) => c.target?.props.stage === 'deployed' && exposuresOf(c).length > 0,
    fields: [{
      key: 'bundles', label: '묶음', kind: 'picks', pickTypes: ['ToolBundle'], hint: '선택하지 않은 경우 배포 실행에 묶음 제한을 두지 않습니다.',
      pickFilter: (o, c) => c.w.out(tgt(c).id, 'callsTool').some((x) => x.id === o.id), initial: (c) => c.w.out(tgt(c).id, 'deployAllows').map((o) => o.id),
    }],
    build: (v, c) => ({ ops: [del('deployAllows', tgt(c).id), ...list(v.bundles).map((b) => add('deployAllows', tgt(c).id, b))], summary: `배포 허용 묶음 ${titles(c.w, list(v.bundles)) || '제한 없음'}` }),
    api: '배포 API 에 대응 칸 없음(공개 배포 정책만)', via: 'none',
  },

  // 1.5 사용자 · 역할
  {
    id: 'user.role.add', area: 'user', types: ['Person'], label: '역할 지정',
    fields: [{ key: 'role', label: '역할', kind: 'pick', pickTypes: ['Role'], required: true, pickFilter: (o, c) => !c.w.out(tgt(c).id, 'hasRole').some((x) => x.id === o.id) }],
    build: (v, c) => ({ ops: [add('hasRole', tgt(c).id, str(v.role))], summary: `역할 ${c.w.get(str(v.role))?.title ?? str(v.role)} 지정` }),
    api: 'POST /api/admin/roles/user', via: 'admin',
  },
  {
    id: 'user.role.remove', area: 'user', types: ['Person'], label: '역할 해제', when: (c) => c.w.out(tgt(c).id, 'hasRole').length > 0,
    fields: [{ key: 'role', label: '역할', kind: 'select', required: true, options: (c) => Object.fromEntries(c.w.out(tgt(c).id, 'hasRole').map((o) => [o.id, o.title])) }],
    build: (v, c) => ({ ops: [del('hasRole', tgt(c).id, str(v.role))], summary: `역할 ${c.w.get(str(v.role))?.title ?? str(v.role)} 해제` }),
    api: 'DELETE /api/admin/roles/user/{user_id}/{role_id}', via: 'admin',
  },
  // 관리 권한: 역할에 주고 빼기. 제품은 역할/권한 관리에서 역할의 권한 목록을 통째로 저장한다(바꾸는 권한이면 변경, 아니면 조회)
  {
    id: 'right.role.grant', area: 'user', types: ['ManageRight'], label: '역할에 이 권한 주기',
    fields: [
      { key: 'role', label: '역할', kind: 'pick', pickTypes: ['Role'], required: true, pickFilter: (o, c) => !c.w.in(tgt(c).id, 'mayChange').some((x) => x.id === o.id) },
      { key: 'change', label: '바꾸기까지', kind: 'bool', initial: () => false },
    ],
    build: (v, c) => {
      const role = str(v.role);
      const change = v.change === true;
      return {
        ops: change ? [del('mayView', role, tgt(c).id), add('mayChange', role, tgt(c).id)] : [add('mayView', role, tgt(c).id)],
        summary: `${c.w.get(role)?.title ?? role}에 ${tgt(c).title} ${change ? '변경' : '조회'} 권한 주기`,
      };
    },
    api: 'PUT /api/admin/roles/{roleId}/permissions', via: 'admin',
  },
  {
    id: 'right.role.revoke', area: 'user', types: ['ManageRight'], label: '역할에서 이 권한 빼기',
    when: (c) => [...c.w.in(tgt(c).id, 'mayChange'), ...c.w.in(tgt(c).id, 'mayView')].some((x) => x.type === 'Role'),
    fields: [{ key: 'role', label: '역할', kind: 'select', required: true, options: (c) => Object.fromEntries([...c.w.in(tgt(c).id, 'mayChange'), ...c.w.in(tgt(c).id, 'mayView')].filter((o) => o.type === 'Role').map((o) => [o.id, o.title])) }],
    build: (v, c) => ({ ops: [del('mayChange', str(v.role), tgt(c).id), del('mayView', str(v.role), tgt(c).id)], summary: `${c.w.get(str(v.role))?.title ?? str(v.role)}에서 ${tgt(c).title} 빼기` }),
    api: 'PUT /api/admin/roles/{roleId}/permissions', via: 'admin',
  },
  toggle('user.superuser', 'user', 'Person', 'isSuperuser', ['슈퍼유저 지정', '슈퍼유저 해제'], { api: 'PUT /api/admin/user/edit-user', via: 'admin' }, {
    confirm: 'plain',
    confirmText: (c) => (c.target?.props.isSuperuser === true ? `${tgt(c).title}의 슈퍼유저 지정을 해제합니다.` : `${tgt(c).title}을(를) 슈퍼유저로 지정합니다.`),
  }),
  choose('user.status', 'user', 'Person', 'status', '상태 변경', { api: 'POST /api/admin/user/approve-user · PUT /api/admin/user/edit-user', via: 'admin' }),
  {
    id: 'user.department', area: 'user', types: ['Person'], label: '부서 변경',
    fields: [{ key: 'department', label: '부서', kind: 'text', hint: '비워 두는 경우 부서 미지정입니다.', initial: (c) => str(c.target?.props.department) }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'department', str(v.department))], summary: `부서 ${str(tgt(c).props.department) || '미지정'} → ${str(v.department) || '미지정'}` }),
    api: 'PUT /api/admin/user/edit-user', via: 'admin',
  },
  addLinks('role.model.allow', 'user', ['Role'], 'allowsModel', '모델 허용', { label: '모델', pickTypes: ['LlmModel'] }, { api: 'PUT /api/admin/llm-model-overrides', via: 'admin' }),
  removeLinks('role.model.deny', 'user', ['Role'], 'allowsModel', '모델 허용 해제', '모델', { api: 'DELETE /api/admin/llm-model-overrides', via: 'admin' }),
  {
    id: 'role.permissions', area: 'user', types: ['Role'], label: '권한 변경',
    fields: [{ key: 'permissions', label: '권한', kind: 'text', hint: '쉼표로 구분해 입력합니다.', initial: (c) => list(c.target?.props.permissions).join(', ') }],
    build: (v, c) => {
      const next = str(v.permissions).split(',').map((x) => x.trim()).filter(Boolean);
      return { ops: [set(tgt(c).id, 'permissions', next)], summary: `주요 권한 ${list(tgt(c).props.permissions).join(', ') || '-'} → ${next.join(', ') || '-'}` };
    },
    api: 'PUT /api/admin/roles/{role_id}/permissions', via: 'admin',
  },

  // 1.6 샌드박스 · 자원
  {
    id: 'res.policy', area: 'resource', types: ['ResourceKind', 'Setting'], label: '기본 한도 변경', when: isResPolicyTarget,
    fields: [
      ...RES_FIELDS.map((k): Field => ({ key: k, label: RES_FIELD_LABEL[k], kind: 'number', unit: 'MB', required: true, hint: '0 은 제한 없음입니다.', initial: (c) => settingNumber(c.w, RES_KEYS[k]) })),
      { key: 'reason', label: '사유', kind: 'text' },
    ],
    validate: (v) => {
      if (RES_FIELDS.some((k) => str(v[k]) !== '' && !isCount(num(v[k])))) return ERR.quotaMB;
      const over = (d: keyof typeof RES_KEYS, m: keyof typeof RES_KEYS) => num(v[d]) > 0 && num(v[m]) > 0 && num(v[d]) > num(v[m]);
      return over('wsDefault', 'wsMax') || over('sbxDefault', 'sbxMax') ? ERR.quotaOrder : null;
    },
    build: (v, c, newId) => resPolicyOps(c, Object.fromEntries(RES_FIELDS.map((k) => [k, num(v[k])])) as Record<keyof typeof RES_KEYS, number>, newId),
    api: 'PUT /api/agentflow/geny-resources/policy', via: 'admin',
  },
  {
    id: 'res.policy.reset', area: 'resource', types: ['ResourceKind', 'Setting'], label: '배포 설정 값 복원', when: isResPolicyTarget, confirm: 'plain',
    // 배포 설정 값은 설치가 알려 준 값(deployValue)만 쓴다: 모르면 복원을 내지 않는다
    disabled: (c) => { const d = deployLimits(c.w); return !d ? '배포 설정 값을 읽지 못함' : RES_FIELDS.every((k) => settingNumber(c.w, RES_KEYS[k]) === d[k]) ? '배포 설정 값과 같음' : null; },
    confirmText: (c) => { const d = deployLimits(c.w)!; return `기본 한도를 배포 설정 값(작업 공간 ${fmtMB(d.wsDefault)} · 최대 ${fmtMB(d.wsMax)}, 샌드박스 ${fmtMB(d.sbxDefault)} · 최대 ${fmtMB(d.sbxMax)})으로 복원합니다.`; },
    build: (_v, c, newId) => resPolicyOps(c, deployLimits(c.w)!, newId),
    api: 'PUT /api/agentflow/geny-resources/policy', via: 'admin',
  },
  {
    id: 'res.quota', area: 'resource', types: ['AgentSandbox', 'Workspace'], label: '용량 변경',
    fields: [
      { key: 'quota', label: '한도', kind: 'number', unit: 'MB', required: true, hint: '0 은 제한 없음입니다.', initial: (c) => (typeof c.target?.props.quotaMB === 'number' ? c.target.props.quotaMB : null) },
      { key: 'reason', label: '사유', kind: 'text' },
    ],
    validate: (v, c) => (isFrozen(c) ? ERR.frozen : str(v.quota) === '' ? null : !isCount(num(v.quota)) ? ERR.quotaMB : num(v.quota) === tgt(c).props.quotaMB && tgt(c).props.custom === true ? ERR.same : null),
    build: (v, c, newId) => ({ ops: quotaOps(tgt(c), num(v.quota), true, newId), summary: `한도 ${fmtValue(tgt(c).type, 'quotaMB', tgt(c).props.quotaMB)} → ${fmtValue(tgt(c).type, 'quotaMB', num(v.quota))}` }),
    kind: 'update', sets: 'quotaMB', ...RES_LIMIT,
  },
  {
    id: 'res.quota.reset', area: 'resource', types: ['AgentSandbox', 'Workspace'], label: '기본값 복원', confirm: 'plain', when: (c) => c.target?.props.custom === true,
    confirmText: (c) => `${tgt(c).title}의 한도를 기본 한도 ${fmtSetting(settingValue(c.w, defaultKeyOf(tgt(c))), defaultKeyOf(tgt(c)))}(으)로 복원합니다.`,
    validate: (_v, c) => (isFrozen(c) ? ERR.frozen : settingNumber(c.w, defaultKeyOf(tgt(c))) === null ? '기본 한도 설정을 읽지 못해 복원하지 못했습니다. 기본 한도 설정을 확인해 주세요.' : null),
    build: (_v, c, newId) => {
      const base = settingNumber(c.w, defaultKeyOf(tgt(c))) ?? 0;
      return { ops: quotaOps(tgt(c), base, false, newId), summary: `한도 ${fmtValue(tgt(c).type, 'quotaMB', tgt(c).props.quotaMB)} → 기본 한도 ${fmtValue(tgt(c).type, 'quotaMB', base)}` };
    },
    ...RES_LIMIT,
  },
  {
    id: 'sbx.reset', area: 'resource', types: ['AgentSandbox'], label: '샌드박스 비우기', confirm: 'danger',
    disabled: (c) => (!Number(tgt(c).props.usedMB) && !Number(tgt(c).props.pods) && !snapshotsOf(c).length ? '비어 있는 샌드박스' : null),
    confirmText: (c) => {
      const agent = agentOfResource(c.w, tgt(c).id);
      const held = agent ? c.w.out(agent.id, 'storesIn').reduce((n, x) => n + (typeof x.props.heldFiles === 'number' ? x.props.heldFiles : 0), 0) : 0;
      return `${tgt(c).title}의 작업 트리와 보관본을 삭제합니다.${held ? ` 보류 파일 ${held.toLocaleString('ko-KR')}개가 있습니다.` : ''}`;
    },
    build: (_v, c) => {
      const snaps = snapshotsOf(c);
      return { ops: [set(tgt(c).id, 'usedMB', 0), set(tgt(c).id, 'pods', 0), ...snaps.map((s) => drop(s.id))], summary: `사용량 ${fmtMB(tgt(c).props.usedMB)} → 0 MB · 보관본 ${snaps.length}개 삭제` };
    },
    verbs: ['purge'],
    api: 'POST /api/agentflow/{workflow_id}/resources/sandbox/reset(주인) · DELETE /api/agentflow/geny-resources/sandboxes/workspaces?owner=(관리자)', via: 'admin',
  },
  {
    id: 'snap.delete', area: 'resource', types: ['Snapshot'], label: '보관본 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}(${fmtMB(tgt(c).props.sizeMB)})을(를) 삭제합니다.`,
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `보관본 ${tgt(c).title} 삭제` }),
    kind: 'delete', verbs: ['purge'], api: 'DELETE /api/agentflow/geny-resources/sandboxes/workspaces?owner=(보관본 전용 삭제 API 없음)', via: 'admin',
  },
  {
    id: 'ws.delete', area: 'resource', types: ['Workspace'], label: '작업 공간 삭제', confirm: 'danger',
    disabled: (c) => (!Number(tgt(c).props.usedMB) && !Number(tgt(c).props.files) && !Number(tgt(c).props.heldFiles) ? '비어 있는 작업 공간' : null),
    confirmText: (c) => {
      const held = typeof tgt(c).props.heldFiles === 'number' ? tgt(c).props.heldFiles as number : 0;
      return `${tgt(c).title}의 파일을 삭제합니다.${held ? ` 보류 파일 ${held.toLocaleString('ko-KR')}개가 있습니다.` : ''}`;
    },
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'usedMB', 0), set(tgt(c).id, 'files', 0), set(tgt(c).id, 'heldFiles', 0)], summary: `사용량 ${fmtMB(tgt(c).props.usedMB)} → 0 MB · 파일 ${Number(tgt(c).props.files ?? 0).toLocaleString('ko-KR')}개 삭제` }),
    verbs: ['purge'], api: 'POST /api/agentflow/geny-resources/workspaces/purge/stream?workflow_id={workflow_id}', via: 'admin',
  },
  {
    id: 'res.orphans.purge', area: 'resource', types: ['ResourceKind'], label: '비활성 자원 정리', confirm: 'danger', when: (c) => Number(c.target?.props.orphanCount) > 0,
    confirmText: (c) => `주인 없는 ${tgt(c).title} ${Number(tgt(c).props.orphanCount).toLocaleString('ko-KR')}건을 삭제합니다.`,
    build: (_v, c) => {
      const o = tgt(c);
      const n = Number(o.props.orphanCount);
      return { ops: [...(typeof o.props.count === 'number' ? [set(o.id, 'count', Math.max(0, o.props.count - n))] : []), set(o.id, 'orphanCount', 0)], summary: `주인 없는 건수 ${n.toLocaleString('ko-KR')}건 → 0건` };
    },
    verbs: ['purge'], via: 'admin',
    // 자원 종류마다 제품 화면의 「비활성 자원 정리」 단추가 부르는 경로: 화면 계약에서 orphan 정리 API 가운데 그 자원 종류의 낱말이 든 것, 없으면 모두
    api: (c) => {
      const all = LIVE_MENUS.flatMap((m) => m.actions ?? []).filter((a) => ['orphan', 'purge'].every((x) => wordsOf(a.path).includes(x)));
      const own = c.target ? [...wordsOf(c.target.props.key), ...wordsOf(c.target.props.instanceType)] : [];
      const mine = all.filter((a) => own.some((x) => wordsOf(a.path).includes(x)));
      return [...new Set((mine.length ? mine : all).map((a) => `${a.method} ${a.path}`))].join(' · ') || '대응 API 확인 안 됨';
    },
  },
  mirrored('runner.mode', 'resource', 'Sandbox', 'mode', '운영 방식 변경'),
  mirrored('runner.confine', 'resource', 'Sandbox', 'confine', '셸 격리 변경'),
  {
    id: 'runner.egress', area: 'resource', types: ['Sandbox'], label: '바깥 연결 차단 변경',
    fields: [{ key: 'deny', label: '차단 대상', kind: 'multi', options: optionsOf('Sandbox', 'egressDeny'), initial: (c) => list(c.target?.props.egressDeny) }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'egressDeny', list(v.deny))], summary: `바깥 연결 차단 ${fmtValue('Sandbox', 'egressDeny', tgt(c).props.egressDeny)} → ${fmtValue('Sandbox', 'egressDeny', list(v.deny))}` }),
    api: 'NetworkPolicy(차단 설정 기능 없음)', via: 'none',
  },

  // 1.7 토큰
  {
    id: 'quota.create', area: 'token', types: ['*'], label: '새 정책',
    fields: [
      { key: 'name', label: '이름', kind: 'text' },
      { key: 'targetType', label: '대상 유형', kind: 'select', options: TARGET_LABEL, required: true, initial: () => 'user' },
      { key: 'targetRole', label: '대상 역할', kind: 'pick', pickTypes: ['Role'], required: true, showIf: (v) => needsRole(v.targetType) },
      { key: 'targetUser', label: '대상 사용자', kind: 'pick', pickTypes: ['Person'], required: true, showIf: (v) => v.targetType === 'user' },
      ...quotaCommon((_k, fallback) => () => fallback),
    ],
    validate: (v) => limitError(v) ?? ((needsRole(v.targetType) || v.targetType === 'user') && !quotaTarget(v) ? ERR.tokenTarget : null),
    build: (v, c, newId) => {
      const id = newId('tq');
      const type = str(v.targetType);
      const target = quotaTarget(v);
      const model = str(v.model);
      const depth = c.w.ofType('TokenDepth').find((d) => d.props.key === type);
      const dup = c.w.ofType('TokenQuotaPolicy').some((p) => p.props.active === true && p.props.targetType === type && QUOTA_PROPS.slice(0, 3).every((k) => p.props[k] === str(v[k]))
        && (c.w.out(p.id, 'limits')[0]?.id ?? '') === target && (c.w.out(p.id, 'forModel')[0]?.id ?? '') === model);
      const head = target ? c.w.get(target)?.title ?? target : TARGET_LABEL[type] ?? type;
      return {
        ops: [
          make(id, 'TokenQuotaPolicy', str(v.name) || `로컬 정책 #${id.split('-').pop()} · ${TARGET_LABEL[type] ?? type}`, {
            targetType: type, period: str(v.period), scope: str(v.scope), deployScope: str(v.deployScope), tokenLimit: num(v.tokenLimit), onExceed: str(v.onExceed), active: true, origin: 'synced',
          }),
          ...(depth ? [add('atDepth', id, depth.id)] : []), ...(target ? [add('limits', id, target)] : []), ...(model ? [add('forModel', id, model)] : []), ...gated(c.w, id, 'TokenQuotaPolicy'),
        ],
        summary: `${head} · ${model ? `${c.w.get(model)?.title ?? model} · ` : ''}${quotaLine(v)}${dup ? ' · 중복 정책 · 가장 낮은 한도 적용' : ''}`,
        target: id, anchor: depth?.id,
      };
    },
    kind: 'create', makes: 'TokenQuotaPolicy', api: 'POST /api/admin/user-token/policy', via: 'admin',
  },
  {
    id: 'quota.edit', area: 'token', types: ['TokenQuotaPolicy'], label: '정책 수정',
    fields: (c) => [
      ...(needsRole(c.target?.props.targetType) || c.target?.props.targetType === 'user'
        ? [{ key: 'target', label: '대상', kind: 'pick', pickTypes: [needsRole(c.target?.props.targetType) ? 'Role' : 'Person'], required: true, initial: (x: OpCtx) => x.w.out(tgt(x).id, 'limits')[0]?.id ?? null } satisfies Field]
        : []),
      ...quotaCommon((key, fallback) => (x) => str(x.target?.props[key]) || fallback),
    ],
    validate: limitError,
    build: (v, c) => {
      const o = tgt(c);
      const ops: Op[] = [];
      const parts: string[] = [];
      QUOTA_PROPS.forEach((k) => {
        if (str(v[k]) === str(o.props[k])) return;
        ops.push(set(o.id, k, str(v[k])));
        parts.push(`${propLabel(o.type, k)} ${fmtValue(o.type, k, o.props[k])} → ${fmtValue(o.type, k, str(v[k]))}`);
      });
      if (num(v.tokenLimit) !== o.props.tokenLimit) { ops.push(set(o.id, 'tokenLimit', num(v.tokenLimit))); parts.push(`한도 ${fmtTokens(o.props.tokenLimit)} → ${fmtTokens(num(v.tokenLimit))} 토큰`); }
      const curTarget = c.w.out(o.id, 'limits')[0];
      if ('target' in v && str(v.target) && str(v.target) !== curTarget?.id) { ops.push(add('limits', o.id, str(v.target))); parts.push(`대상 ${curTarget?.title ?? '없음'} → ${c.w.get(str(v.target))?.title ?? str(v.target)}`); }
      const curModel = c.w.out(o.id, 'forModel')[0];
      if (str(v.model) !== (curModel?.id ?? '')) {
        ops.push(str(v.model) ? add('forModel', o.id, str(v.model)) : del('forModel', o.id));
        parts.push(`모델 ${curModel?.title ?? '모든 모델'} → ${str(v.model) ? c.w.get(str(v.model))?.title ?? str(v.model) : '모든 모델'}`);
      }
      return { ops, summary: parts.join(' · ') };
    },
    ...TQ_EDIT,
  },
  // 끄기는 화면 계약의 「비활성화」(활성 끄기)가 한다. 켜기(권고 정책 적용 포함)는 저장 API 의 활성 칸이라 여기 둔다
  {
    id: 'quota.toggle', area: 'token', types: ['TokenQuotaPolicy'], when: (c) => c.target?.props.active !== true,
    label: (c) => (c.target?.props.origin === 'recommended' ? '권고 정책 적용' : '정책 켜기'),
    validate: (_v, c) => (!(Number(tgt(c).props.tokenLimit) >= 1) ? ERR.tokenLimit : null),
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'active', true)], summary: `활성 ${yn(false)} → ${yn(true)}` }),
    api: 'PATCH /api/admin/user-token/policy/{id}', via: 'admin',
  },

  // 1.8 에이전트 · 외부 노출
  addLinks('agent.share.add', 'agent', ['Agent'], 'sharedWith', (c) => (c.target?.props.shared === true ? '공유 대상 추가' : '공유 켜기'), { label: '공유 대상', pickTypes: shareTypes, required: false }, { api: 'PUT /api/agentflow/share/{workflow_id}', via: 'admin', sets: 'shared' }, {
    when: isOriginal,
    build: (v, c) => ({
      ops: [set(tgt(c).id, 'shared', true), ...list(v.targets).map((to) => add('sharedWith', tgt(c).id, to))],
      summary: `${tgt(c).props.shared === true ? '' : '공유 아니요 → 예 · '}공유 대상 ${titles(c.w, list(v.targets)) || '없음'}`,
    }),
  }),
  removeLinks('agent.share.remove', 'agent', ['Agent'], 'sharedWith', '공유 대상 제거', '공유 대상', { api: 'PUT /api/agentflow/share/{workflow_id}', via: 'admin', gate: false }),
  {
    id: 'agent.share.off', area: 'agent', types: ['Agent'], label: '공유 해제', confirm: 'plain', when: (c) => c.target?.props.shared === true,
    confirmText: (c) => `${tgt(c).title}의 공유를 해제하고 공유 대상을 모두 제외합니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'shared', false), del('sharedWith', tgt(c).id)], summary: `공유 예 → 아니요 · 공유 대상 ${c.w.out(tgt(c).id, 'sharedWith').length}개 제외` }),
    gate: false, sets: 'shared', api: 'PUT /api/agentflow/share/{workflow_id}', via: 'admin',
  },
  {
    id: 'agent.suspend', area: 'agent', types: ['Agent'], label: '배포 중지', confirm: 'plain', when: (c) => c.target?.props.stage === 'deployed',
    confirmText: (c) => `${tgt(c).title}의 배포 효력을 정지합니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'stage', 'revoked')], summary: '배포 단계 배포됨 → 배포 해제' }),
    gate: false, sets: 'stage', api: 'POST /api/admin/agentflow/update/{workflow_id}(효력 정지)', via: 'admin',
  },
  {
    id: 'agent.resume', area: 'agent', types: ['Agent'], label: '배포 중지 해제', confirm: 'plain', when: (c) => c.target?.props.stage === 'revoked',
    confirmText: (c) => `${tgt(c).title}의 배포 효력을 되살립니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'stage', 'deployed')], summary: '배포 단계 배포 해제 → 배포됨' }),
    gate: false, sets: 'stage', api: 'POST /api/admin/agentflow/update/{workflow_id}', via: 'admin',
  },
  {
    id: 'agent.delete', area: 'agent', types: ['Agent'], label: '에이전트 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}와(과) 그 샌드박스 · 작업 공간 · 보관본 · 기억을 삭제합니다.`,
    build: (_v, c) => {
      const parts = [...c.w.out(tgt(c).id, 'hasResource'), ...c.w.out(tgt(c).id, 'storesIn')];
      return { ops: [...parts.map((p) => drop(p.id)), drop(tgt(c).id)], summary: `에이전트 ${tgt(c).title} · 자원 ${parts.length}개 삭제` };
    },
    gate: false, kind: 'delete', api: 'DELETE /api/admin/agentflow/delete/{workflow_id}', via: 'admin',
  },
  {
    id: 'agent.key.rotate', area: 'agent', types: ['Agent'], label: '배포 키 재발급', confirm: 'danger', recordOnly: true, when: (c) => exposuresOf(c).length > 0,
    confirmText: (c) => `${tgt(c).title}의 배포 키를 재발급하면 이전 키로는 호출할 수 없습니다.`,
    build: () => ({ ops: [], summary: NO_CHANGE }),
    gate: false, api: 'POST /api/agentflow/deploy/key-by-id/{workflow_id}/rotate', via: 'admin',
  },
  {
    id: 'agent.expose.stop', area: 'agent', types: ['Agent'], label: '외부 노출 중지', confirm: 'plain', when: (c) => exposuresOf(c).length > 0,
    fields: (c) => (exposuresOf(c).length > 1 ? [{ key: 'path', label: '경로', kind: 'select', required: true, options: (x) => Object.fromEntries(exposuresOf(x).map((e) => [e.id, e.title])) }] : []),
    confirmText: (c) => `${tgt(c).title}의 외부 노출 경로 연결을 중지합니다.`,
    build: (v, c) => {
      const path = str(v.path) || exposuresOf(c)[0]?.id || '';
      return { ops: [del('exposes', path, tgt(c).id)], summary: `외부 노출 경로 ${c.w.get(path)?.title ?? path} 중지` };
    },
    gate: false, api: 'POST /api/agentflow/deploy/status/{workflow_id}', via: 'admin',
  },
  choose('app.share.set', 'agent', 'AgentApp', 'audience', '공유 범위 변경', {
    api: `POST ${APP_API}/share`, via: 'admin',
    // 제품 규칙: 공유 범위를 넓히는 경우만 결재
    gate: (v, c) => (AUDIENCE_RANK[str(v.audience)] ?? 0) > (AUDIENCE_RANK[str(c.target?.props.audience)] ?? 0), verbs: ['share'],
  }, {
    // 제품 규칙: 누구나 범위 차단 스위치(설정이 없으면 차단 기능이 없는 설치). 스위치 값을 모르면 누구나 범위를 열지 않는다
    validate: (v, c) => {
      const s = c.w.setting(PUBLIC_SHARE_KEY);
      if (v.audience !== 'public' || !s || s.props.exists === false) return null;
      if (unknownValue(s)) return '누구나 범위 차단 여부를 확인하지 못해 공유 범위를 변경하지 못했습니다. 다시 동기화한 뒤 시도해 주세요.';
      return s.props.value === 'blocked' ? '누구나 범위가 차단되어 있어 공유 범위를 변경하지 못했습니다. XGEN 사용자 범위를 선택해 주세요.' : null;
    },
  }),
  {
    id: 'app.api.set', area: 'agent', types: ['AgentApp'], label: (c) => (c.target?.props.apiStage === 'open' ? 'API 중지' : 'API 열기'), confirm: 'plain',
    disabled: (c) => (c.target?.props.apiStage === 'pending' ? '결재 진행 중' : null),
    confirmText: (c) => (c.target?.props.apiStage === 'open' ? `${tgt(c).title}의 API 를 중지합니다.` : `${tgt(c).title}의 API 를 엽니다.`),
    build: (_v, c) => {
      const next = tgt(c).props.apiStage === 'open' ? 'stopped' : 'open';
      return { ops: [set(tgt(c).id, 'apiStage', next)], summary: `API 단계 ${fmtValue('AgentApp', 'apiStage', tgt(c).props.apiStage ?? 'none')} → ${fmtValue('AgentApp', 'apiStage', next)}` };
    },
    // 제품 규칙: 여는 쪽만 결재(중지는 바로). 중지된 API 를 다시 여는 것은 재배포
    gate: (_v, c) => c.target?.props.apiStage !== 'open', verbs: (_v, c) => [c.target?.props.apiStage === 'stopped' ? 'redeploy' : 'deploy'],
    api: `POST ${APP_API}/deploy · DELETE ${APP_API}/deploy`, via: 'admin',
  },
  {
    id: 'app.key.rotate', area: 'agent', types: ['AgentApp'], label: '앱 키 재발급', confirm: 'danger', recordOnly: true, when: (c) => c.target?.props.apiStage === 'open',
    confirmText: (c) => `${tgt(c).title}의 앱 키를 재발급하면 이전 키로는 호출할 수 없습니다.`,
    build: () => ({ ops: [], summary: NO_CHANGE }),
    gate: false, api: `POST ${APP_API}/deploy/key/rotate`, via: 'admin',
  },
  {
    id: 'job.delete', area: 'agent', types: ['Schedule'], label: '예약 작업 삭제', confirm: 'danger',
    confirmText: (c) => `${tgt(c).title}을(를) 삭제합니다.`,
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `예약 작업 ${tgt(c).title} 삭제` }),
    gate: false, kind: 'delete', api: 'DELETE /api/agentflow/geny-tasks/{workflow_id}/job/{session_id}', via: 'admin',
  },

  // 1.9 자산
  register('asset.register.db', 'DbConnection', 'db', 'DB 연결 등록', [
    nameField, ownerField(true), { key: 'dbType', label: '종류', kind: 'text' },
    { key: 'access', label: '접근', kind: 'select', options: optionsOf('DbConnection', 'access'), required: true, initial: () => 'read_only' },
    { key: 'rowCap', label: '행 수 상한', kind: 'number', unit: '행', initial: () => 1000 },
  ], (v) => ({ dbType: str(v.dbType), access: str(v.access), ...(str(v.rowCap) !== '' ? { rowCap: num(v.rowCap) } : {}) }),
  { api: 'POST /api/admin/database-connection/', via: 'admin' }),
  register('asset.register.api', 'ApiTool', 'api', 'API 도구 등록', [nameField, { key: 'host', label: '대상', kind: 'text' }, ownerField(false)],
    (v) => ({ host: str(v.host), approvedOnly: false, registeredBy: 'admin' }),
    { api: 'POST /api/tools/storage/save', via: 'admin' }),
  register('asset.register.mcp', 'McpServer', 'mcp', 'MCP 서버 등록', [
    nameField, ownerField(true), { key: 'location', label: '실행 위치', kind: 'select', options: optionsOf('McpServer', 'location'), required: true, initial: () => 'server' },
  ], (v) => ({ location: str(v.location), catalog: 'none', ...(v.location === 'server' ? { hostSecrets: true, hostAuth: false } : {}) }),
  { api: 'POST /api/mcp/sessions', via: 'admin' }),
  register('asset.register.ssh', 'SshServer', 'ssh', 'SSH 서버 등록', [nameField, { key: 'host', label: '대상', kind: 'text' }],
    (v) => ({ registeredBy: 'admin', host: str(v.host) }), { api: '관리자 등록 API 없음', via: 'none' }),
  register('asset.register.collection', 'Collection', 'kb', '지식 컬렉션 생성', [nameField, ownerField(true)],
    () => ({ docs: 0, piiCheck: false }), { api: 'POST /api/retrieval/collections', via: 'admin' }),
  register('asset.register.model', 'LlmModel', 'llm', '모델 등록', [
    { key: 'provider', label: '제공사', kind: 'text', required: true }, { key: 'modelId', label: '모델 id', kind: 'text', required: true },
    { key: 'network', label: '내부 · 외부', kind: 'select', options: optionsOf('LlmModel', 'network'), required: true, initial: () => 'closed' },
  ], (v) => ({ provider: str(v.provider), modelId: str(v.modelId), network: str(v.network), catalog: 'enabled', roleScope: 'all' }),
  // 제품 규칙: 외부 모델 등록만 결재
  { api: 'POST /api/admin/llm-catalog/register', via: 'admin', gate: (v) => v.network === 'external' }, (v) => `${str(v.provider)} · ${str(v.modelId)}`),
  addLinks('asset.share.add', 'asset', ['DbConnection', 'McpServer', 'Collection'], 'sharedWith', '공유 대상 추가', { label: '공유 대상', pickTypes: shareTypes }, {
    api: (c) => SHARE_API[tgt(c).type] ?? '대응 API 확인 안 됨', via: 'admin', verbs: ['share'],
  }),
  removeLinks('asset.share.remove', 'asset', ['DbConnection', 'McpServer', 'Collection'], 'sharedWith', '공유 대상 제거', '공유 대상', { api: (c) => SHARE_API[tgt(c).type] ?? '대응 API 확인 안 됨', via: 'admin', gate: false }),
  {
    id: 'asset.stop', area: 'asset', types: ASSET_TYPES, label: '사용 중지', confirm: 'danger', when: (c) => usersOf(c).length > 0,
    confirmText: (c) => `${tgt(c).title}을(를) 쓰는 에이전트 ${usersOf(c).length}개의 사용을 중지합니다.`,
    build: (_v, c) => ({ ops: usersOf(c).map((a) => del('uses', a.id, tgt(c).id)), summary: `사용 에이전트 ${usersOf(c).length}개 → 0개` }),
    gate: false, api: (c) => STOP_API[tgt(c).type] ?? '중지 기능 없음', via: (_v, c) => (c.target && STOP_API[c.target.type] ? 'admin' : 'none'),
  },
  {
    id: 'asset.delete', area: 'asset', types: [...ASSET_TYPES, 'LlmModel'], label: '삭제', confirm: 'danger',
    confirmText: (c) => `${OT[tgt(c).type].label} ${tgt(c).title}을(를) 삭제합니다.`,
    validate: (_v, c) => (usersOf(c).length ? `사용 중인 에이전트가 ${usersOf(c).length}개 있어 삭제하지 못했습니다. 사용 중지 후 다시 시도해 주세요.` : null),
    build: (_v, c) => ({ ops: [drop(tgt(c).id)], summary: `${OT[tgt(c).type].label} ${tgt(c).title} 삭제` }),
    kind: 'delete', gate: false, api: (c) => DELETE_API[tgt(c).type] ?? '대응 API 확인 안 됨', via: 'admin',
  },
  {
    id: 'asset.classify', area: 'asset', types: [...ASSET_TYPES, 'LlmModel'], label: '데이터 분류 지정', when: (c) => c.w.ofType('DataCategory').length > 0,
    fields: [{ key: 'categories', label: '분류', kind: 'picks', pickTypes: ['DataCategory'], initial: (c) => c.w.out(tgt(c).id, 'classifiedAs').map((o) => o.id) }],
    build: (v, c) => ({ ops: [del('classifiedAs', tgt(c).id), ...list(v.categories).map((x) => add('classifiedAs', tgt(c).id, x))], summary: `데이터 분류 ${titles(c.w, list(v.categories)) || '없음'}` }),
    api: '대응 API 확인 안 됨', via: 'none',
  },
  {
    id: 'model.toggle', area: 'asset', types: ['LlmModel'], label: (c) => (c.target?.props.catalog === 'enabled' ? '모델 끄기' : '모델 켜기'),
    when: (c) => c.target?.props.catalog === 'enabled' || c.target?.props.catalog === 'disabled',
    confirm: (c) => (c.target?.props.catalog === 'enabled' ? 'plain' : null),
    confirmText: (c) => `${tgt(c).title}을(를) 끕니다. 이 모델을 쓰는 Geny 는 ${usersOf(c).length}개입니다.`,
    build: (_v, c) => {
      const next = tgt(c).props.catalog === 'enabled' ? 'disabled' : 'enabled';
      return { ops: [set(tgt(c).id, 'catalog', next)], summary: `카탈로그 ${fmtValue('LlmModel', 'catalog', tgt(c).props.catalog)} → ${fmtValue('LlmModel', 'catalog', next)}` };
    },
    api: MODEL_API, via: 'admin',
  },
  {
    id: 'model.roleScope', area: 'asset', types: ['LlmModel'], label: '허용 역할 변경',
    fields: [
      { key: 'scope', label: '허용 역할', kind: 'select', options: optionsOf('LlmModel', 'roleScope'), required: true, initial: (c) => str(c.target?.props.roleScope) || 'all' },
      { key: 'roles', label: '역할', kind: 'picks', pickTypes: ['Role'], required: true, showIf: (v) => v.scope === 'roles', initial: (c) => c.w.in(tgt(c).id, 'allowsModel').map((o) => o.id) },
    ],
    build: (v, c) => {
      const id = tgt(c).id;
      const next = v.scope === 'roles' ? list(v.roles) : [];
      const cur = c.w.in(id, 'allowsModel').map((r) => r.id);
      return {
        ops: [set(id, 'roleScope', str(v.scope)), ...cur.filter((r) => !next.includes(r)).map((r) => del('allowsModel', r, id)), ...next.filter((r) => !cur.includes(r)).map((r) => add('allowsModel', r, id))],
        summary: `허용 역할 ${fmtValue('LlmModel', 'roleScope', tgt(c).props.roleScope)} → ${fmtValue('LlmModel', 'roleScope', str(v.scope))}${next.length ? ` · ${titles(c.w, next)}` : ''}`,
      };
    },
    // 제품 규칙: 허용 역할을 넓히는 경우만 결재
    gate: (v, c) => (SCOPE_RANK[str(v.scope)] ?? 0) > (SCOPE_RANK[str(c.target?.props.roleScope)] ?? 2), sets: 'roleScope',
    api: `${MODEL_API}(role_allowlist)`, via: 'admin',
  },
  {
    id: 'model.reassign', area: 'asset', types: ['LlmModel'], label: '모델 일괄 재지정', confirm: 'plain', when: (c) => usersOf(c).length > 0,
    fields: [{ key: 'model', label: '새 모델', kind: 'pick', pickTypes: ['LlmModel'], required: true, pickFilter: (o, c) => o.id !== tgt(c).id }],
    confirmText: (c) => `${tgt(c).title}을(를) 쓰는 에이전트 ${usersOf(c).length}개의 모델을 변경합니다.`,
    build: (v, c) => ({
      ops: usersOf(c).flatMap((a) => [del('uses', a.id, tgt(c).id), add('uses', a.id, str(v.model))]),
      summary: `에이전트 ${usersOf(c).length}개 · 모델 ${tgt(c).title} → ${c.w.get(str(v.model))?.title ?? str(v.model)}`,
    }),
    api: 'POST /api/admin/llm-catalog/reassign-model', via: 'admin',
  },

  // 1.10 통제 정책 · 운영 설정
  {
    id: 'setting.value', area: 'policy', types: ['Setting'], kind: 'update', label: (c) => (c.target?.props.exists === false ? '통제 추가' : '값 변경'),
    // 화면 계약의 조작이 이 설정을 쓰면 그 조작이 맡는다(같은 일을 두 이름으로 내지 않는다)
    when: (c) => !settingOpFor(c.target),
    disabled: (c) => (unknownValue(c.target) ? '값을 확인하지 못한 설정' : null),
    fields: (c) => [settingField(tgt(c), tgt(c).title)],
    build: (v, c) => {
      const o = tgt(c);
      const key = str(o.props.key);
      const next = settingNext(v, c);
      return { ops: settingOps(c.w, o, next), summary: `${o.props.exists === false ? '제품에 없음 → ' : `${fmtSetting(o.props.value, key)} → `}${fmtSetting(next, key)}` };
    },
    gate: (v, c) => settingGate({ value: settingNext(v, c) }, c), sets: 'value',
    menu: (c) => settingRef(tgt(c)).menu || homeMenu(['Setting']), api: (c) => settingRef(tgt(c)).api, via: (_v, c) => settingRef(tgt(c)).via,
  },
  // 제품 규칙(결재 대상 행위 「통제 정책 변경」): 사용 중지 · 적용 지점 축소 · 실패한 경우 통과처럼 푸는 쪽만 결재, 강화는 바로 적용
  toggle('policy.toggle', 'policy', 'ControlPolicy', 'enabled', ['정책 사용', '정책 사용 중지'], { api: (c) => apiOf(policyApi(c)), via: (_v, c) => (policyApi(c) ? 'admin' : 'none'), gate: (_v, c) => c.target?.props.enabled === true, sets: 'enabled' }, {
    when: exists, confirm: (c) => (c.target?.props.enabled === true ? 'plain' : null), confirmText: (c) => `${tgt(c).title}의 사용을 중지합니다.`,
  }),
  {
    id: 'policy.points', area: 'policy', types: ['ControlPolicy'], label: '적용 지점 변경',
    fields: [{ key: 'points', label: '적용 지점', kind: 'multi', options: optionsOf('ControlPolicy', 'points'), initial: (c) => list(c.target?.props.points) }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'points', list(v.points))], summary: `적용 지점 ${fmtValue('ControlPolicy', 'points', tgt(c).props.points)} → ${fmtValue('ControlPolicy', 'points', list(v.points))}` }),
    api: (c) => apiOf(policyApi(c)), via: (_v, c) => (policyApi(c) ? 'admin' : 'none'),
    gate: (v, c) => list(c.target?.props.points).some((p) => !list(v.points).includes(p)), sets: 'points',
  },
  toggle('policy.failOpen', 'policy', 'ControlPolicy', 'failOpen', ['실패한 경우 통과', '실패한 경우 막기'], {
    api: (c) => apiOf(policyApi(c)), via: (_v, c) => (policyApi(c) ? 'admin' : 'none'), gate: (_v, c) => c.target?.props.failOpen !== true, sets: 'failOpen',
  }, {
    confirm: (c) => (c.target?.props.failOpen === true ? null : 'plain'), confirmText: (c) => `${tgt(c).title}이(가) 판단하지 못한 경우 막지 않고 통과합니다.`,
  }),
  toggle('policy.onGeny', 'policy', 'ControlPolicy', 'onGeny', ['Geny 실행 적용', 'Geny 실행 제외'], { api: 'Geny 실행 적용 설정 없음', via: 'none', gate: (_v, c) => c.target?.props.onGeny === true, sets: 'onGeny' }),
  addLinks('policy.apply.add', 'policy', ['ControlPolicy'], 'appliesTo', '적용 에이전트 추가', { label: '에이전트', pickTypes: ['Agent'] }, {
    api: (c) => apiOf(targetApi(c)), via: (_v, c) => (targetApi(c) ? 'admin' : 'none'), gate: false,
  }),
  removeLinks('policy.apply.remove', 'policy', ['ControlPolicy'], 'appliesTo', '적용 에이전트 제외', '에이전트', {
    api: (c) => apiOf(targetApi(c)), via: (_v, c) => (targetApi(c) ? 'admin' : 'none'),
  }),
  {
    id: 'policy.add', area: 'policy', types: ['ControlPolicy'], label: '통제 정책 추가', when: (c) => c.target?.props.exists === false,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'exists', true), set(tgt(c).id, 'enabled', true)], summary: '제품에 없음 → 사용' }),
    api: '제품에 없는 통제 정책', via: 'none',
  },

  // 1.11 금융권 요구
  {
    id: 'agent.scope', area: 'fin', types: ['Agent'], label: '용도 구분 변경', when: isOriginal,
    fields: [{ key: 'usageScope', label: '용도 구분', kind: 'select', options: optionsOf('Agent', 'usageScope'), required: true, initial: (c) => str(c.target?.props.usageScope) || 'none', hint: '개인형은 소유자만 사용하는 에이전트입니다.' }],
    build: (v, c) => ({ ops: [set(tgt(c).id, 'usageScope', str(v.usageScope))], summary: `용도 구분 ${fmtValue('Agent', 'usageScope', tgt(c).props.usageScope ?? 'none')} → ${fmtValue('Agent', 'usageScope', str(v.usageScope))}` }),
    api: '대응 API 없음', via: 'none',
  },
  {
    id: 'env.promote.request', area: 'fin', types: ['Agent', 'AgentApp', 'McpServer', 'ApiTool'], label: '운영 환경 반입 요청', recordOnly: true,
    when: (c) => c.target?.type !== 'Agent' || c.target.props.stage === 'deployed',
    fields: [{ key: 'reason', label: '사유', kind: 'text' }],
    build: (v) => ({ ops: [], summary: `운영 환경 반입 요청${str(v.reason) ? ` · ${str(v.reason)}` : ''} · ${NO_CHANGE}` }),
    verbs: ['promote'], api: '반입 기능 없음', via: 'none',
  },

  // 1.12 인프라(배포 값. 여기서는 로컬에만 적용해 판정을 다시 계산한다)
  {
    id: 'infra.netpolicy', area: 'infra', types: ['Workload'], label: '네트워크 정책 설정',
    fields: [
      { key: 'ingress', label: '들어오는 통신 제한', kind: 'bool', initial: (c) => c.target?.props.ingressPolicy === true },
      { key: 'egress', label: '나가는 통신 제한', kind: 'bool', initial: (c) => c.target?.props.egressPolicy === true },
    ],
    build: (v, c, newId) => {
      const o = tgt(c);
      const next = { ingress: v.ingress === true, egress: v.egress === true };
      const ops: Op[] = [set(o.id, 'ingressPolicy', next.ingress), set(o.id, 'egressPolicy', next.egress)];
      // 이 워크로드를 고르는 정책이 아직 없으면 정책을 하나 만든다
      if ((next.ingress || next.egress) && !c.w.in(o.id, 'protects').length) {
        const id = newId('np');
        ops.push(make(id, 'NetPolicy', `${o.title} 통신 제한`, { namespace: str(o.props.namespace), kind: 'NetworkPolicy', ingress: next.ingress, egress: next.egress, rules: Number(next.ingress) + Number(next.egress) }), add('protects', id, o.id));
      }
      return { ops, summary: `들어오는 통신 제한 ${yn(o.props.ingressPolicy === true)} → ${yn(next.ingress)} · 나가는 통신 제한 ${yn(o.props.egressPolicy === true)} → ${yn(next.egress)}` };
    },
    api: 'NetworkPolicy 선언', via: 'deploy',
  },
  toggle('infra.image.pin', 'infra', 'Workload', 'imagePinned', ['이미지 버전 고정', '이미지 버전 고정 해제'], { api: '이미지 태그 값', via: 'deploy' }, { when: (c) => c.target?.props.kind !== 'WorkerPod' }),
  toggle('infra.secure', 'infra', 'Workload', 'secured', ['실행 권한 제한 켜기', '실행 권한 제한 끄기'], { api: 'securityContext 값', via: 'deploy' }, { when: (c) => c.target?.props.kind !== 'WorkerPod' }),
  choose('infra.hostAccess', 'infra', 'Workload', 'hostAccess', '서버 접근 변경', { api: '볼륨 · 권한 값', via: 'deploy' }, { when: (c) => c.target?.props.hostAccess !== undefined && c.target.props.hostAccess !== 'none' }),
  {
    id: 'infra.secret.move', area: 'infra', types: ['Workload'], label: '비밀값 저장소로 이전', confirm: 'plain',
    when: (c) => list(c.target?.props.secretKeys).length > 0,
    confirmText: (c) => `${tgt(c).title}의 평문 설정에 든 비밀값 ${list(tgt(c).props.secretKeys).length}종을 비밀값 저장소로 옮깁니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'secretKeys', [])], summary: `평문 설정의 비밀값 ${list(tgt(c).props.secretKeys).length}종 → 없음` }),
    api: 'Secret 선언 · 값 교체', via: 'deploy',
  },
  toggle('infra.entry.open', 'infra', 'NetEntry', 'open', ['진입점 열기', '진입점 닫기'], { api: 'Service · Gateway 선언', via: 'deploy' }, {
    confirm: (c) => (c.target?.props.open !== false ? 'danger' : null), confirmText: (c) => `${tgt(c).title}${josa(tgt(c).title, '을', '를')} 닫습니다. 이 길로 들어오는 접속이 끊깁니다.`,
  }),
  toggle('infra.entry.tls', 'infra', 'NetEntry', 'tls', ['암호화(TLS) 켜기', '암호화(TLS) 끄기'], { api: 'Gateway 선언', via: 'deploy' }, { when: (c) => c.target?.props.kind === 'gateway' }),
  toggle('infra.serving.active', 'infra', 'ModelServing', 'active', ['서빙 사용', '서빙 사용 중지'], { api: (c) => (c.target?.props.origin === 'catalog' ? MODEL_API : 'PUT /api/config/persistent/{제공사 설정}'), via: 'admin' }, {
    when: (c) => c.target?.props.origin === 'config' || c.target?.props.origin === 'catalog',
    confirm: (c) => (c.target?.props.active === true ? 'plain' : null), confirmText: (c) => `${tgt(c).title}의 사용을 중지합니다.`,
  }),
  choose('infra.serving.location', 'infra', 'ModelServing', 'location', '서빙 위치 변경', { api: (c) => (c.target?.props.origin === 'catalog' ? MODEL_API : 'PUT /api/config/persistent/{제공사 설정}'), via: 'admin' }, {
    when: (c) => c.target?.props.origin === 'config' || c.target?.props.origin === 'catalog',
  }),
  {
    id: 'infra.serving.align', area: 'infra', types: ['ModelServing'], label: '설정 · 카탈로그 주소 맞춤',
    when: (c) => c.target?.props.addressMatch === false,
    build: (_v, c) => {
      // 같은 모델을 가리키는 설정 · 카탈로그 주소를 함께 맞춘다
      const pair = c.w.ofType('ModelServing').filter((x) => x.props.addressMatch === false && x.props.modelId === tgt(c).props.modelId);
      return { ops: pair.map((x) => set(x.id, 'addressMatch', true)), summary: `${str(tgt(c).props.modelId)} 설정 · 카탈로그 주소 일치 아니요 → 예` };
    },
    api: MODEL_API, via: 'admin',
  },
  {
    id: 'infra.serving.reload', area: 'infra', types: ['ModelServing'], label: '모델 적재 주소 정정',
    when: (c) => c.target?.props.loaded === 'no' || c.target?.props.loaded === 'other',
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'loaded', 'yes'), ...(c.w.out(tgt(c).id, 'answeredBy').length ? [del('answeredBy', tgt(c).id)] : [])], summary: `모델 적재 ${fmtValue('ModelServing', 'loaded', tgt(c).props.loaded)} → ${fmtValue('ModelServing', 'loaded', 'yes')}` }),
    api: MODEL_API, via: 'admin',
  },
  {
    id: 'infra.app.sync', area: 'infra', types: ['DeployApp'], label: '저장소 상태로 동기화', confirm: 'plain',
    when: (c) => c.target?.props.sync === 'OutOfSync',
    confirmText: (c) => `${tgt(c).title}${josa(tgt(c).title, '을', '를')} 배포 저장소의 선언 상태로 맞춥니다.`,
    build: (_v, c) => ({ ops: [set(tgt(c).id, 'sync', 'Synced'), set(tgt(c).id, 'drift', 0)], summary: `동기화 상태 ${fmtValue('DeployApp', 'sync', 'OutOfSync')} → ${fmtValue('DeployApp', 'sync', 'Synced')}` }),
    api: '동기화(운영자 실행)', via: 'deploy',
  },
  toggle('infra.app.autosync', 'infra', 'DeployApp', 'autoSync', ['자동 동기화 켜기', '자동 동기화 끄기'], { api: 'Application 동기화 정책', via: 'deploy' }),
  {
    id: 'infra.node.alert', area: 'infra', types: ['InfraNode'], label: '용량 경고 기준 변경',
    fields: [{ key: 'alertPct', label: '용량 경고 기준', kind: 'number', unit: '%', required: true, initial: (c) => (typeof c.target?.props.alertPct === 'number' ? c.target.props.alertPct : NEAR_PCT), hint: '요청률 · 사용률이 이 값 이상인 경우 임박으로 판정합니다.' }],
    validate: (v) => (Number.isInteger(num(v.alertPct)) && num(v.alertPct) >= 1 && num(v.alertPct) <= 100 ? null : '기준 값이 올바르지 않아 변경하지 못했습니다. 1 이상 100 이하의 정수를 입력해 주세요.'),
    build: (v, c) => ({ ops: [set(tgt(c).id, 'alertPct', num(v.alertPct))], summary: `용량 경고 기준 ${tgt(c).props.alertPct ?? NEAR_PCT}% → ${num(v.alertPct)}%` }),
    api: '알림 규칙 값', via: 'deploy',
  },
  toggle('infra.volume.public', 'infra', 'Volume', 'publicEndpoint', ['공인 주소 설정', '공인 주소 해제'], { api: '저장소 공인 주소 값', via: 'deploy' }, { when: (c) => c.target?.props.kind === 'object' }),
];

const OP_BY_ID = new Map(OPS.map((d) => [d.id, d]));
export const opById = (id: string): OpDef | undefined => OP_BY_ID.get(id);
/** 운영 설정의 값 변경(화면 계약의 설정 저장 조작이 쓰지 않는 설정) */
const SETTING_VALUE_DEF = OP_BY_ID.get('setting.value')!;
// 손 조작의 원래 조건(화면 계약 조작이 같은 대상에 같은 일을 하면 비키는 조건을 덧씌운다. 데이터를 다시 읽을 때 처음 조건에서 다시 시작한다)
const HAND_WHEN = new Map(OPS.map((d) => [d.id, d.when]));

/** 이 조작을 이 대상에 낼 수 있는가(대상 타입과 조건). */
export function applies(def: OpDef, ctx: OpCtx): boolean {
  if (def.types.includes('*')) return true;
  return !!ctx.target && def.types.includes(ctx.target.type) && (!def.when || def.when(ctx));
}

/** 버튼은 내되 누를 수 없는 사유: 조작의 사유, 그다음 값을 모르는 대상(미연결 · 다른 제품 판) */
export function disabledOf(def: OpDef, ctx: OpCtx): string | null {
  return def.disabled?.(ctx) ?? (!def.recordOnly && unknownValue(ctx.target) ? '값을 확인하지 못한 항목' : null);
}

/** 제품 화면 계약의 쓰기 API 하나와 그 효과(build-live 가 화면별로 모아 데이터에 싣는다). */
export interface ContractAction {
  id: string;
  label: string;
  method: string;
  path: string;
  /** toggle · choice · text · none (요소 역할에서) */
  input: string;
  risky: boolean;
  /** 이 조작이 다루는 종류(경로가 그 종류의 원본 API 와 같은 자원). 비면 화면 전체 조작 */
  types: string[];
  /** 계약 요소의 이름 그대로와 조작 이름의 낱말(결재 행위 key 와 맞출 때) */
  name?: string;
  opWords?: string[];
  /** 효과: 꼴, 바꾸는 속성 · 정해진 값, 만드는 종류, 쓰는 줄(키 · 값 줄의 키, 그 밖의 줄 id), 그 줄을 정한 방법, 근거 */
  kind?: OpKind;
  sets?: string[];
  value?: Val;
  makes?: string;
  keys?: string[];
  rows?: string[];
  by?: string;
  basis?: string;
}

/** 경로 변수 자리에 대상의 제품 쪽 키(속성 「키」, 없으면 id 의 접두 뒤)를 채운다. 보여 주기만 한다. */
const fillPath = (path: string, o: Obj | null) => {
  const key = o ? String(o.props.key ?? o.id.replace(/^[^-]+-/, '')) : '';
  let done = false;
  return path.replace(/\$?\{[^}]*\}|:[A-Za-z_]+/g, (m) => (o && !done ? ((done = true), key) : m));
};

/** 지우면 다른 통제가 기준을 잃는 연결: 이 항목을 가리키는 통제 Link(결재선 · 양식 · 한도 대상 · 결재자 …)와 에이전트가 쓰는 Link */
const blockersOf = (w: World, o: Obj) => w.links.filter((l) => l.to === o.id && (LT[l.type]?.group === 'governance' || (LT[l.type]?.group === 'uses' && OT[w.get(l.from)?.type ?? '']?.group === 'agent')));
/** 함께 지우는 딸린 항목: 이 항목에서 나가는 1:N · 1:1 구조 · 사용 Link 의 끝(에이전트의 샌드박스 · 작업 공간 …) */
const partsOf = (w: World, o: Obj) => w.links.filter((l) => l.from === o.id && /^1:/.test(LT[l.type]?.card ?? '') && ['structure', 'uses'].includes(LT[l.type]?.group ?? '')).map((l) => l.to);

/** 키 · 값 줄의 두 값(켜고 끄는 스위치가 오가는 값): 설치가 준 값 목록이 둘이면 그 둘, 아니면 예/아니요 꼴 값 */
const twoValues = (o: Obj): [string, string] | null => {
  const opts = settingOptions(o);
  if (opts && Object.keys(opts).length === 2) return Object.keys(opts) as [string, string];
  const v = str(o.props.value);
  const pair = [['true', 'false'], ['on', 'off']].find((x) => x.includes(v));
  return pair ? (pair as [string, string]) : null;
};

/** 화면 계약의 쓰기 요소 하나를 조작으로: build-live 가 정한 효과대로 그래프를 바꾼다(값 바꾸기 · 새로 · 지우기). 효과를 모르면 기록만 남는다. 제품에는 보내지 않는다(모의) */
function contractOp(m: LiveMenu, a: ContractAction): OpDef {
  const kind: OpKind = a.kind ?? 'run';
  const mock = (summary: string, o: Obj | null) => `${summary} · ${a.method} ${fillPath(a.path, o)} (모의, 제품에 보내지 않음)`;
  // 원본의 줄 전부를 쓰는 설정 저장(by pool)은 그 설정을 보이는 화면의 것만 그 설정에 낸다(settingOpFor 와 같은 기준)
  const inRows = (c: OpCtx) => !!c.target && (!a.rows || a.rows.includes(c.target.id)) && (!a.keys || a.keys.includes(str(c.target.props.key)))
    && (a.by !== 'pool' || c.target.type !== 'Setting' || settingMenu(c.target) === m.menu);
  const base: OpDef = {
    id: a.id, area: 'screen', types: a.types.length ? a.types : ['*'], label: a.label, kind, contract: a,
    confirm: a.risky ? 'danger' : 'plain', confirmText: () => '제품에는 보내지 않고 이 화면에만 모의로 남깁니다.',
    build: () => ({ ops: [], summary: mock(a.label, null) }),
    menu: m.menu, tab: m.menu, api: `${a.method} ${a.path}`, via: 'admin',
    ...(a.makes ? { makes: a.makes } : {}), ...(a.sets?.length === 1 ? { sets: a.sets[0] } : {}),
  };
  const prop = a.sets?.length === 1 ? a.sets[0] : '';
  const t = a.types[0] ?? '';
  // 키 · 값 줄(운영 설정): 그 줄의 값을 바꾼다
  if (kind === 'update' && prop === 'value' && a.keys) {
    const flips = (o: Obj) => a.value === undefined && a.input === 'toggle' && !!twoValues(o);
    const nextOf = (v: Values, o: Obj) => (a.value !== undefined ? str(a.value) : flips(o) ? twoValues(o)!.find((x) => x !== str(o.props.value))! : settingNext(v, { w: null as unknown as World, target: o, actor: null }));
    return {
      ...base,
      label: (c) => (c.target && flips(c.target) ? `${a.label} → ${fmtSetting(nextOf({}, c.target), str(c.target.props.key))}` : a.label),
      when: (c) => inRows(c) && c.target?.props.exists !== false,
      fields: (c) => (a.value !== undefined || flips(tgt(c)) ? [] : [settingField(tgt(c), a.label)]),
      build: (v, c) => {
        const o = tgt(c);
        const next = nextOf(v, o);
        return { ops: settingOps(c.w, o, next), summary: mock(`${o.title} ${fmtSetting(o.props.value, str(o.props.key))} → ${fmtSetting(next, str(o.props.key))}`, o) };
      },
      gate: (v, c) => !!c.target && settingGate({ value: nextOf(v, c.target) }, c),
    };
  }
  // 줄의 속성 하나: 정해진 값이면 그 값으로, 예/아니요는 뒤집기, 값 목록은 고르기, 숫자 · 글은 입력
  const def = OT[t]?.props.find((p) => p.key === prop);
  if (kind === 'update' && def) {
    const fixed = a.value !== undefined;
    const flip = !fixed && def.type === 'bool';
    const nextOf = (v: Values, o: Obj): Val => (fixed ? (a.value as Val) : flip ? o.props[prop] !== true : def.type === 'int' ? num(v.value) : def.type === 'list' ? list(v.value) : str(v.value));
    const kindOfField: FieldKind = def.type === 'enum' ? 'select' : def.type === 'list' ? 'multi' : def.type === 'int' ? 'number' : 'text';
    return {
      ...base,
      label: (c) => (flip && c.target ? `${a.label} ${c.target.props[prop] === true ? '끄기' : '켜기'}` : a.label),
      when: (c) => inRows(c) && (!fixed || !same(c.target?.props[prop], a.value)),
      fields: fixed || flip ? [] : [{ key: 'value', label: def.label, kind: kindOfField, required: true, ...(def.options ? { options: def.options } : {}), initial: (c) => (c.target?.props[prop] ?? null) as FieldValue }],
      build: (v, c) => {
        const o = tgt(c);
        const next = nextOf(v, o);
        return { ops: [set(o.id, prop, next)], summary: mock(`${def.label} ${fmtValue(o.type, prop, o.props[prop], o)} → ${fmtValue(o.type, prop, next, o)}`, o) };
      },
    };
  }
  // 줄 지우기: 다른 통제가 이 항목을 기준으로 쓰면 지우지 않는다. 딸린 항목(샌드박스 · 작업 공간 …)은 함께 지운다
  if (kind === 'delete') {
    return {
      ...base, confirm: 'danger', when: inRows,
      confirmText: (c) => `${tgt(c).title}을(를) 지웁니다. 제품에는 보내지 않고 이 화면에만 모의로 남깁니다.`,
      validate: (_v, c) => { const n = blockersOf(c.w, tgt(c)).length; return n ? `이 항목을 기준으로 쓰는 항목이 ${n}개 있어 삭제하지 못했습니다. 연결을 먼저 해제해 주세요.` : null; },
      build: (_v, c) => { const o = tgt(c); const parts = partsOf(c.w, o); return { ops: [...parts.map(drop), drop(o.id)], summary: mock(`${OT[o.type]?.label ?? o.type} ${o.title} 삭제${parts.length ? ` · 딸린 항목 ${parts.length}개` : ''}`, o) }; },
    };
  }
  // 새로 만들기: 이름과 그 종류의 꼭 있는 값(식별 키는 이름으로), 그 종류에 걸린 결재 대상 Link
  if (kind === 'create' && a.makes && OT[a.makes]) {
    const T = OT[a.makes];
    const need = T.props.filter((p) => p.required && !p.readonly && p.key !== 'key');
    const fieldOf = (p: PropDef): Field => ({ key: p.key, label: p.label, kind: p.type === 'enum' ? 'select' : p.type === 'bool' ? 'bool' : p.type === 'int' ? 'number' : p.type === 'date' ? 'date' : 'text', required: true, ...(p.options ? { options: p.options } : {}) });
    return {
      ...base, types: ['*'], confirm: 'plain',
      fields: [nameField, ...need.map(fieldOf)],
      build: (v, c, newId) => {
        const id = newId(T.apiName.replace(/[A-Z].*$/, '') || 'new');
        const props: Record<string, Val> = Object.fromEntries(need.map((p) => [p.key, p.type === 'int' ? num(v[p.key]) : p.type === 'bool' ? v[p.key] === true : str(v[p.key])]));
        if (T.props.some((p) => p.key === 'key')) props.key = str(v.name);
        return { ops: [make(id, T.id, str(v.name), props), ...gated(c.w, id, T.id)], summary: mock(`${T.label} ${str(v.name)}`, null), target: id, anchor: kindOf(c.w, T.id)?.id };
      },
    };
  }
  // 효과를 모르는 조작: 기록만 남는다(입력 칸은 계약 요소의 역할대로)
  const fields: Field[] = a.input === 'toggle' ? [{ key: 'value', label: a.label, kind: 'bool', required: true }] : a.input === 'none' ? [] : [{ key: 'value', label: a.label, kind: 'text', required: true }];
  return {
    ...base, kind: 'run', recordOnly: true, fields,
    build: (v, c) => {
      const raw = v.value;
      const shown = raw === undefined ? '' : ` → ${raw === true ? '예' : raw === false ? '아니요' : String(raw)}`;
      return { ops: [], summary: mock(`${a.label}${shown}`, c.target ?? null) };
    },
  };
}

/**
 * 제품 화면 계약을 읽는다: 메뉴(LIVE_MENUS), 화면 계약의 쓰기 API 를 조작으로(같은 id 는 새 판으로 바꾼다), 손 조작의 제품 화면(탭).
 * 손 조작과 같은 API 를 같은 종류에 쓰는 계약 요소는 손 조작이 그 API 의 입력 창이라 싣지 않고, 계약 조작이 같은 대상에 같은 일(꼴 · 속성)을 하면 손 조작이 비킨다
 */
export function registerContractOps(menus: LiveMenu[] = []): void {
  LIVE_MENUS = menus;
  for (let i = OPS.length - 1; i >= 0; i--) if (OPS[i].contract) { OP_BY_ID.delete(OPS[i].id); OPS.splice(i, 1); }
  SETTING_OP.clear();
  SETTING_POOL = [];
  PROP_OP.clear();
  const hand = OPS.filter((d) => !d.contract);
  hand.forEach((d) => { d.when = HAND_WHEN.get(d.id); });
  // 손 조작이 부르는 API(메서드 + 경로, 경로 변수 이름 · 쿼리 · 덧말은 보지 않음) → 그 조작이 다루는 종류. 한 조작이 API 를 여럿 부르면 「 · 」 로 이어 적는다
  const apiKey = (x: string) => x.trim().replace(/\([^)]*\)/g, '').replace(/\?.*$/, '').replace(/\$?\{[^}]*\}|:\w+/g, '{}').replace(/\/+$/, '');
  // 대상에 따라 API 가 정해지는 손 조작은 속성 값을 자리표시({속성})로 둔 대상으로 펼쳐 본다
  const placeholder = (type: string) => ({ id: '{id}', type, title: '{title}', props: new Proxy({}, { get: (_, k) => (typeof k === 'string' ? `{${k}}` : undefined) }) }) as unknown as Obj;
  const apisOf = (d: OpDef, t: string): string[] => apiText(d, { w: null as unknown as World, target: placeholder(t), actor: null }).split(' · ').filter((x) => /^[A-Z]+ \//.test(x.trim())).map(apiKey);
  const covered = new Map<string, Set<string>>();
  hand.forEach((d) => d.types.forEach((t) => apisOf(d, t).forEach((k) => covered.set(k, new Set([...(covered.get(k) ?? []), d.makes ? `*${d.makes}` : t])))));
  // 손 조작의 제품 화면(탭): 그 API 를 화면 계약의 어느 관리 화면이 부르는가(여럿이면 그 종류의 대표 화면 → 처음 화면). 어느 화면도 부르지 않으면 제품 화면에 없는 조치(null)
  const screensOf = new Map<string, LiveMenu[]>();
  menus.forEach((m) => (m.actions ?? []).forEach((a) => {
    const k = apiKey(`${a.method} ${a.path}`);
    if (!(screensOf.get(k) ?? []).includes(m)) screensOf.set(k, [...(screensOf.get(k) ?? []), m]);
  }));
  hand.forEach((d) => {
    d.offContract = undefined;
    if (!menus.length) { d.tab = undefined; return; }
    const ts = d.types.filter((t) => t !== '*');
    const apis = (ts.length ? ts : ['*']).flatMap((t) => apisOf(d, t));
    const hits = [...new Set(apis.flatMap((k) => screensOf.get(k) ?? []))];
    if (!hits.length) {
      d.tab = null;
      // 제품 API 는 있는데 어느 화면 계약에도 없는 조치
      if (apis.length) d.offContract = true;
    } else if (typeof d.menu === 'function') d.tab = d.menu;
    else d.tab = (hits.find((m) => [...ts, d.makes ?? ''].some((t) => m.primary?.includes(t))) ?? hits[0]).menu;
  });
  for (const m of menus) {
    for (let a of m.actions ?? []) {
      if (OP_BY_ID.has(a.id)) continue;
      const done = covered.get(apiKey(`${a.method} ${a.path}`));
      // 효과를 모르는(기록만 남는) 계약 요소는, 같은 API 를 손 조작이 같은 종류에 이미 내면 그 종류에서는 뺀다(같은 일을 두 이름으로 내지 않는다). 다 빠지면 싣지 않는다.
      // 효과가 정해진 요소는 남긴다: 손 조작이 같은 일을 하면 손 조작이 비킨다(아래)
      if (done && a.types.length && (a.kind ?? 'run') === 'run') {
        a = { ...a, types: a.types.filter((t) => !done.has(t)) };
        if (!a.types.length) continue;
      }
      if (done && a.kind === 'create' && a.makes && done.has(`*${a.makes}`)) continue;
      const def = contractOp(m, a);
      OPS.push(def);
      OP_BY_ID.set(def.id, def);
      if (def.sets && def.kind === 'update') {
        if (a.keys && def.sets === 'value') (a.by === 'pool' ? SETTING_POOL.push(def) : a.keys.forEach((k) => { if (!SETTING_OP.has(k)) SETTING_OP.set(k, def); }));
        else a.types.forEach((t) => { if (!PROP_OP.has(`${t}.${def.sets}`)) PROP_OP.set(`${t}.${def.sets}`, def); });
      }
    }
  }
  // 손 조작이 바꾸는 속성: 계약 조작이 없는 속성만
  hand.forEach((d) => { if (d.sets) d.types.forEach((t) => { if (t !== '*' && !PROP_OP.has(`${t}.${d.sets}`)) PROP_OP.set(`${t}.${d.sets}`, d); }); });
  // 계약 조작이 같은 대상에 같은 일(같은 꼴 · 같은 속성)을 하면 손 조작은 그 대상에서 비킨다
  const contract = OPS.filter((d) => d.contract && !d.types.includes('*'));
  hand.filter((d) => d.kind || d.sets).forEach((d) => {
    const twins = contract.filter((x) => (d.kind ? x.kind === d.kind : x.kind === 'update') && (x.sets ?? '') === (d.sets ?? '') && x.types.some((t) => d.types.includes(t)));
    if (!twins.length) return;
    const own = HAND_WHEN.get(d.id);
    d.when = (c) => (!own || own(c)) && !twins.some((x) => applies(x, c));
  });
}

/** 조작의 제품 화면(탭). null 은 제품 화면에 없는 조치, undefined 는 화면 계약을 모름(제품 예시 데이터). */
export function tabOf(d: OpDef, ctx: OpCtx): string | null | undefined {
  return typeof d.tab === 'function' ? d.tab(ctx) : d.tab;
}

/** 조작의 대응 제품 메뉴: 조작이 밝힌 메뉴, 그 API 를 부르는 화면(탭), 그 종류의 대표 화면 순. 모르면 '' */
export function menuOf(def: OpDef, ctx: OpCtx): string {
  const own = def.menu ? text(def.menu, ctx) : '';
  if (own) return own;
  const tab = tabOf(def, ctx);
  if (tab) return tab;
  return homeMenu(ctx.target ? [ctx.target.type] : def.makes ? [def.makes] : def.types.filter((t) => t !== '*'));
}

export const NO_TAB = '제품 화면에 없는 조치';

/** 조작을 제품 화면(탭)별로 묶는다: 지금 보는 화면(here) 먼저, 그다음 제품 메뉴 순서, 제품 화면에 없는 조치는 맨 뒤(섞지 않는다).
 *  title 은 화면 이름(메뉴의 마지막 마디), menu 는 메뉴 전체. 화면 계약을 모르면 묶지 않고 한 묶음 */
export function opGroups(defs: OpDef[], ctxOf: (d: OpDef) => OpCtx, here?: string | null): { title: string; menu: string | null; defs: OpDef[] }[] {
  const order = new Map(LIVE_MENUS.map((m, i) => [m.menu, i]));
  const by = new Map<string, { title: string; menu: string | null; defs: OpDef[] }>();
  for (const d of defs) {
    const t = tabOf(d, ctxOf(d));
    const k = t === undefined ? '' : t === null ? '\0none' : t;
    if (!by.has(k)) by.set(k, { title: t === undefined ? '' : t === null ? NO_TAB : pageOf(t), menu: t ?? null, defs: [] });
    by.get(k)!.defs.push(d);
  }
  const rank = (k: string) => (k === '\0none' ? 1e9 : k === '' ? -2 : k === here ? -1 : order.get(k) ?? 1e8);
  return [...by.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([, g]) => g);
}

/** 그 Object 에 낼 조작(대상 타입 일치 + 조건). */
export function opsFor(w: World, id: string, actor?: string | null): OpDef[] {
  const target = w.get(id);
  if (!target) return [];
  const ctx: OpCtx = { w, target, actor: actor === undefined ? ownerOf(w, id) : actor };
  return OPS.filter((d) => !d.types.includes('*') && applies(d, ctx));
}

/** 대상 없이 새로 만드는 조작. */
export function opsNew(area?: Area): OpDef[] {
  return OPS.filter((d) => d.types.includes('*') && (!area || d.area === area));
}

/** 대상 종류와 하는 일의 꼴(바꾸는 속성)로 조작을 찾는다. 화면 계약 조작이 먼저다. 대상이 있으면 그 대상에 낼 수 있는 것만 */
export function opFor(type: string, kind: OpKind, opts: { sets?: string; ctx?: OpCtx } = {}): OpDef | undefined {
  const fits = (d: OpDef) => d.kind === kind && (!opts.sets || d.sets === opts.sets) && (kind === 'create' ? d.makes === type : d.types.includes(type)) && (!opts.ctx || applies(d, opts.ctx));
  return OPS.find((d) => d.contract && fits(d)) ?? OPS.find(fits);
}
/** 그 종류를 새로 만드는(등록하는) 조작 */
export const createOpFor = (type: string): OpDef | undefined => opFor(type, 'create');

/** 이 항목에서 바로 여는 새로 만들기 조작: 이 종류를 만드는 조작과, 이 종류를 고르는 칸이 있는 새로 만들기 조작(그 칸을 이 항목으로 채워 연다) */
export function shortcutsFor(type: string): OpDef[] {
  const ctx: OpCtx = { w: null as unknown as World, target: null, actor: null };
  return OPS.filter((d) => d.types.includes('*') && d.kind === 'create' && d.makes !== type && fieldsOf(d, ctx).some((f) => (f.kind === 'pick' || f.kind === 'picks') && f.pickTypes?.includes(type)));
}
/** 내보내는 검색 그래프(tools/export-search.mjs)가 쓰는 꼴: 종류 → 바로 가기 조작 id */
export const SHORTCUTS: Record<string, string[]> = new Proxy({} as Record<string, string[]>, { get: (_, k) => (typeof k === 'string' ? shortcutsFor(k).map((d) => d.id) : undefined) });

/** 바로 가기의 미리 채울 값: 이 항목의 종류를 고르는 칸을 이 항목으로 채우고, 그 칸이 다른 칸 값에 따라 보이면 그 칸이 보이는 선택지를 고른다.
 *  선택지 값이 이 항목의 키와 같은 고르기 칸(토큰 관리 뎁스 → 대상 유형)도 채운다 */
export function presetFor(def: OpDef, target: Obj): Values {
  const ctx: OpCtx = { w: null as unknown as World, target: null, actor: null };
  const fs = fieldsOf(def, ctx);
  const v: Values = {};
  const pick = fs.find((f) => (f.kind === 'pick' || f.kind === 'picks') && f.pickTypes?.includes(target.type));
  if (pick) {
    v[pick.key] = pick.kind === 'picks' ? [target.id] : target.id;
    if (pick.showIf) {
      for (const sel of fs.filter((f) => f.kind === 'select' && f.key !== pick.key)) {
        const opt = Object.keys(optionsFor(sel, ctx)).find((o) => pick.showIf!({ ...v, [sel.key]: o }));
        if (opt !== undefined) { v[sel.key] = opt; break; }
      }
    }
    return v;
  }
  const key = str(target.props.key);
  const sel = key ? fs.find((f) => f.kind === 'select' && key in optionsFor(f, ctx)) : undefined;
  if (sel) v[sel.key] = key;
  return v;
}

/**
 * 건별 Object 가 없어 제품 화면에서만 하는 조작(메뉴 · API 만 보인다): 그 자원 종류를 보이는 관리 화면의 화면 조작 가운데
 * 자원 종류의 키 · 이름 낱말이 조작 경로 · 이름에 든 것. 화면 계약에서 찾는다(자원 종류마다 적지 않는다)
 */
export function productOnlyFor(o: Obj): { label: string; menu: string; api: string }[] {
  if (o.type !== 'ResourceKind' || str(o.props.instanceType)) return [];
  const own = new Set([...wordsOf(o.props.key), ...wordsOf(o.title)]);
  return LIVE_MENUS.filter((m) => m.types?.includes(o.type)).flatMap((m) => (m.actions ?? [])
    .filter((a) => !a.types.length && [...wordsOf(a.path), ...wordsOf(a.label)].some((x) => own.has(x)))
    .map((a) => ({ label: a.label, menu: m.menu, api: `${a.method} ${a.path}` })));
}

/** 금융권 요구의 대상: 콘솔이 정한 업권 요구(설정 키와 결재 대상 행위 key). 설치 사실이 아니라 요구 목록이다. 이 설치에 없는 것은 없다고 보인다(finControls) */
export const FIN_CONTROLS: { settings: string[]; actions: string[] } = {
  settings: ['AGENT_USAGE_SCOPE', 'XGEN_SHARED_DEFINITION_WRITE_ONLY', 'SHARE_PUBLIC_AUDIENCE', 'XGEN_STORAGE_ENCRYPTION_ENABLED', 'SANDBOX_WORKER_SECRET_REF', 'SANDBOX_INTERNAL_TOKEN', 'RUNNER_UNSAFE_START'],
  actions: ['env.promote', 'chat.share'],
};
/** 금융권 요구 줄: 요구마다 이 설치의 항목(없으면 obj 없음). 빠뜨리지 않는다 */
export function finControls(w: World): { key: string; action: boolean; obj?: Obj }[] {
  return [
    ...FIN_CONTROLS.settings.map((key) => ({ key, action: false, obj: w.setting(key) })),
    ...FIN_CONTROLS.actions.map((key) => ({ key, action: true, obj: w.action(key) })),
  ];
}
