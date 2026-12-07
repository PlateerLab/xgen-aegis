// 사례 데이터의 형태와, 데이터를 다루는 작은 엔진(색인 · 수정안 적용).

import type { ContractAction } from './manage';
import type { DynamicType } from './schema';
import { LT, OT, fmtValue } from './schema';

export type Val = string | number | boolean | string[] | null;

export interface Obj {
  id: string;
  type: string;
  title: string;
  props: Record<string, Val>;
}

export interface Link {
  type: string;
  from: string;
  to: string;
  order?: number;
  /** 이 연결을 만든 원본을 끝까지 읽지 못했다(tools/build-live.mjs). 그 연결 종류를 골라 읽은 규칙은 「일부만 읽음」 */
  partial?: boolean;
}

/** 통제 수준: 기준안(base) 또는 강화 선택(strict). */
export type Tier = 'base' | 'strict';

interface PatchMeta {
  kind: 'setting' | 'product';
  where: string;
  /** 없으면 base. */
  tier?: Tier;
  /** tier=strict 이면 필수. StrictOption.id */
  option?: string;
  /** 이 패치 전에 0건이어야 하는 규칙 id. */
  requires?: string[];
}

export interface PropPatch extends PatchMeta {
  op: 'set';
  obj: string;
  prop: string;
  value: Val;
}

export interface LinkPatch extends PatchMeta {
  op: 'add' | 'remove';
  link: Link;
  label: string;
}

export type Patch = PropPatch | LinkPatch;

/** 기준안 위에 통제별로 켜는 강화 선택. */
export interface StrictOption {
  id: string;
  label: string;
  desc: string;
}

/** 체계 하나: 기준안 패치와 강화 선택 패치(tier · option 으로 구분). */
export interface Baseline {
  summary: string;
  bullets: string[];
  options: StrictOption[];
  patches: Patch[];
}

export interface Step {
  step: string;
  who: string;
  state: 'done' | 'now' | 'wait';
  at?: string;
}

export interface CaseData {
  id: 'live' | 'geny' | 'bank';
  name: string;
  short: string;
  /** 데이터 원본 이름(실데이터만) */
  source?: string;
  basis: string;
  desc: string;
  objects: Obj[];
  links: Link[];
  baseline: Baseline;
  /** 거버넌스가 흩어져 있는 관리 화면과 그 화면이 다루는 오브젝트 타입. 실데이터는 제품 화면 계약에서 찾는다(tools/scan-screens.mjs · build-live). */
  menus: Menu[];
  /** 실데이터에서 생긴 종류(제품 화면 목록 줄). 스냅숏과 함께 와서 스키마에 등록한다 */
  types?: DynamicType[];
  steps: Record<string, Step[]>;
}

export interface Menu {
  /** 「분류 > 화면」 */
  menu: string;
  types: string[];
  /** 제품 안의 화면 주소(예: /admin?view=…). 실데이터에서만 */
  route?: string;
  /** 제품의 어느 화면인가: admin(관리설정 사이드바) · main(사용자 화면). 왼쪽 탭은 관리설정 화면만 */
  scope?: string | null;
  /** 이 화면이 대표 화면인 종류 */
  primary?: string[];
  /** 화면 계약의 쓰기 API(조작). 모의로만 적용한다 */
  actions?: ContractAction[];
}

export class World {
  readonly objects: Obj[];
  readonly links: Link[];
  private readonly map: Map<string, Obj>;
  // 출발 · 도착 Object 별 링크 색인(links 순서 그대로). out · in 이 링크 전체를 매번 훑지 않게 한다.
  private readonly outIdx = new Map<string, Link[]>();
  private readonly inIdx = new Map<string, Link[]>();
  /** 읽기 추적 중이면 규칙이 본 미연결 항목(props.unread · 판 확인 안 됨) id 를 모은다 */
  private seen?: Set<string>;
  /** 읽기 추적 중이면 규칙이 항목마다 훑다가 값을 몰라 건너뛴 항목 id 를 모은다(known) */
  private skipped?: Set<string>;
  /** 읽기 추적 중이면 규칙이 찾았는데 이 설치에 없는 설정 · 결재 행위 키를 모은다 */
  private missed?: Set<string>;
  /** 일부만 읽은 원본이 만든 연결 종류 */
  private readonly partialLinks: Set<string>;

  constructor(objects: Obj[], links: Link[]) {
    this.objects = objects;
    this.links = links;
    this.map = new Map(objects.map((o) => [o.id, o]));
    this.partialLinks = new Set(links.filter((l) => l.partial).map((l) => l.type));
    const push = (idx: Map<string, Link[]>, id: string, l: Link) => {
      const list = idx.get(id);
      if (list) list.push(l);
      else idx.set(id, [l]);
    };
    links.forEach((l) => { push(this.outIdx, l.from, l); push(this.inIdx, l.to, l); });
  }

  /** fn 을 돌리는 동안 본 미연결 항목 id. 규칙이 그 값을 보고 판정했는지 안다 */
  track<T>(fn: () => T): { result: T; unread: string[]; skipped: string[]; missing: string[] } {
    const prev = this.seen, prevSkipped = this.skipped, prevMissed = this.missed;
    this.seen = new Set();
    this.skipped = new Set();
    this.missed = new Set();
    try {
      const result = fn();
      return { result, unread: [...this.seen], skipped: [...this.skipped], missing: [...this.missed] };
    } finally {
      this.seen = prev;
      this.skipped = prevSkipped;
      this.missed = prevMissed;
    }
  }

  private saw<T extends Obj | undefined>(o: T): T {
    if (this.seen && o && (o.props.unread === true || o.props.unverified === true)) this.seen.add(o.id);
    return o;
  }

  private sawAll(os: Obj[]): Obj[] {
    if (this.seen) os.forEach((o) => this.saw(o));
    return os;
  }

  /** 그 종류를 만든 원본을 일부만 읽었으면(props.partialRead, tools/build-live.mjs) 규칙이 그 종류를 훑었음을 남긴다(partial:<종류>) */
  private sawPartial(os: Obj[]): void {
    const o = this.missed ? os.find((x) => x.props.partialRead === true) : undefined;
    if (o) this.missed!.add(`partial:${o.type}`);
  }

  /** 대상 목록을 모으는 읽기: 공백이 있는지 가르는 데 쓰지 않아 일부만 읽은 원본 · 없는 설정을 남기지 않는다 */
  listing<T>(fn: () => T): T {
    const m = this.missed;
    this.missed = undefined;
    try {
      return fn();
    } finally {
      this.missed = m;
    }
  }

  get(id: string) {
    return this.saw(this.map.get(id));
  }

  has(id: string) {
    return this.map.has(id);
  }

  ofType(type: string) {
    const all = this.objects.filter((o) => o.type === type);
    this.sawPartial(all);
    return this.sawAll(all);
  }

  /** 항목마다 따로 공백을 내는 규칙의 훑기: 그 종류에서 match(값이 아닌 사실만 보는 조건)에 드는 항목 중 값을 아는 것만 돌려준다.
   *  원본을 읽지 못한 항목은 그 항목만 모르고(읽은 항목의 공백까지 숨기지 않는다), 규칙이 공백을 하나도 내지 못한 경우에만
   *  그 항목 때문에 판정 못 함이 된다 */
  known(type: string, match: (o: Obj) => boolean = () => true) {
    const all = this.objects.filter((o) => o.type === type && match(o));
    this.sawPartial(all);
    const unknown = (o: Obj) => o.props.unread === true || o.props.unverified === true;
    if (this.skipped) all.filter(unknown).forEach((o) => this.skipped!.add(o.id));
    return all.filter((o) => !unknown(o));
  }

  // 연결 종류를 골라 읽은 경우만 일부만 읽은 원본을 남긴다(연결 전부를 훑는 것은 그 원본을 읽으려는 것이 아니다)
  out(id: string, type?: string) {
    const os = (this.outIdx.get(id) ?? []).filter((l) => !type || l.type === type).map((l) => this.map.get(l.to)!).filter(Boolean);
    if (type) { this.sawPartial(os); if (this.partialLinks.has(type)) this.missed?.add(`partial:${type}`); }
    return this.sawAll(os);
  }

  in(id: string, type?: string) {
    const os = (this.inIdx.get(id) ?? []).filter((l) => !type || l.type === type).map((l) => this.map.get(l.from)!).filter(Boolean);
    if (type) { this.sawPartial(os); if (this.partialLinks.has(type)) this.missed?.add(`partial:${type}`); }
    return this.sawAll(os);
  }

  /** 이 Object 에서 나가는 Link 그대로(순서 값이 필요한 결재자 Link 등). */
  outLinks(id: string, type?: string) {
    return (this.outIdx.get(id) ?? []).filter((l) => !type || l.type === type);
  }

  /** 이 Object 로 들어오는 Link 그대로. */
  inLinks(id: string, type?: string) {
    return (this.inIdx.get(id) ?? []).filter((l) => !type || l.type === type);
  }

  p<T extends Val>(id: string, key: string): T | undefined {
    return this.saw(this.map.get(id))?.props[key] as T | undefined;
  }

  /** 그 종류에서 조건에 맞는 첫 항목(본 것만 읽기 추적에 남는다). */
  find(type: string, pred: (o: Obj) => boolean) {
    return this.saw(this.objects.find((o) => o.type === type && pred(o)));
  }

  /** 설정 키로 운영 설정 오브젝트를 찾는다. */
  setting(key: string) {
    const o = this.objects.find((x) => x.type === 'Setting' && x.props.key === key);
    if (!o) this.missed?.add(`setting:${key}`);
    return this.saw(o);
  }

  /** 규칙이 판정에 필요한 원본을 다 읽지 못했음을 남긴다(아무 공백도 못 내면 「판정 못 함」). 키는 partial:<무엇> */
  need(key: string): void {
    this.missed?.add(key);
  }

  action(key: string) {
    const o = this.objects.find((x) => x.type === 'ApprovalAction' && x.props.key === key);
    if (!o) this.missed?.add(`action:${key}`);
    return this.saw(o);
  }
}

const sameLink = (a: Link, b: Link) => a.type === b.type && a.from === b.from && a.to === b.to;

/** 로컬 변경 하나. 관리 조작은 이 다섯 종류의 묶음이다. */
export type Op =
  | { op: 'set'; obj: string; prop: string; value: Val }   // value 가 null 이면 그 속성을 지운다
  | { op: 'addLink'; link: Link }
  | { op: 'removeLink'; link: Link }                        // link.to 가 '' 이면 type · from 이 같은 Link 전부
  | { op: 'addObject'; obj: Obj }
  | { op: 'removeObject'; id: string };                     // Object 와 양끝 Link 를 함께 지운다

/** 변경을 순서대로 적용한 사본을 돌려준다. 대상이 없는 변경은 건너뛰어 끊긴 Link · 중복 Object 가 생기지 않는다. */
export function applyOps(objects: Obj[], links: Link[], ops: Op[]): { objects: Obj[]; links: Link[] } {
  const objs = objects.map((o) => ({ ...o, props: { ...o.props } }));
  const idx = new Map(objs.map((o) => [o.id, o]));
  let ls = [...links];
  for (const p of ops) {
    if (p.op === 'set') {
      const o = idx.get(p.obj);
      if (!o) continue;
      if (p.value === null) delete o.props[p.prop];
      else o.props[p.prop] = p.value;
    } else if (p.op === 'addObject') {
      if (idx.has(p.obj.id)) continue;
      const o = { ...p.obj, props: { ...p.obj.props } };
      objs.push(o);
      idx.set(o.id, o);
    } else if (p.op === 'removeObject') {
      const i = objs.findIndex((o) => o.id === p.id);
      if (i < 0) continue;
      objs.splice(i, 1);
      idx.delete(p.id);
      ls = ls.filter((l) => l.from !== p.id && l.to !== p.id);
    } else if (p.op === 'addLink') {
      const l = p.link;
      if (!idx.has(l.from) || !idx.has(l.to) || ls.some((x) => sameLink(x, l))) continue;
      // 다중도가 하나로 정해진 쪽은 기존 Link 를 교체한다(결재선 · 양식 · 정책 대상 변경이 추가 하나로 끝난다)
      const card = LT[l.type]?.card ?? '';
      if (card.startsWith('N:1') || card === '1:1') ls = ls.filter((x) => !(x.type === l.type && x.from === l.from));
      if (card === '1:N' || card === '1:1') ls = ls.filter((x) => !(x.type === l.type && x.to === l.to));
      ls.push(l);
    } else {
      const l = p.link;
      ls = ls.filter((x) => !(x.type === l.type && x.from === l.from && (!l.to || x.to === l.to)));
    }
  }
  return { objects: objs, links: ls };
}

/** 통제 수준 패치를 적용하고, 그 뒤에 로컬 변경(ops)을 적용한다. */
export function applyPatches(c: CaseData, patches: Patch[], ops: Op[] = []): World {
  const objects = c.objects.map((o) => ({ ...o, props: { ...o.props } }));
  const idx = new Map(objects.map((o) => [o.id, o]));
  let links = [...c.links];
  patches.forEach((p) => {
    if (p.op === 'set') {
      const o = idx.get(p.obj);
      if (o) o.props[p.prop] = p.value;
    } else if (p.op === 'add') {
      if (!links.some((l) => sameLink(l, p.link))) links.push(p.link);
    } else {
      links = links.filter((l) => !(l.type === p.link.type && l.from === p.link.from && (!p.link.to || l.to === p.link.to)));
    }
  });
  if (!ops.length) return new World(objects, links);
  const r = applyOps(objects, links, ops);
  return new World(r.objects, r.links);
}

export interface DiffRow {
  where: string;
  item: string;
  before: string;
  after: string;
  kind: 'setting' | 'product';
  tier: Tier;
  option?: string;
  requires?: string[];
}

/** 수정안이 실제로 바꾸는 것만 화면 경로와 함께 뽑는다. */
export function diff(base: World, patches: Patch[]): DiffRow[] {
  const rows: DiffRow[] = [];
  patches.forEach((p) => {
    const meta: Pick<DiffRow, 'kind' | 'tier' | 'option' | 'requires'> = { kind: p.kind, tier: p.tier ?? 'base', option: p.option, requires: p.requires };
    if (p.op === 'set') {
      const o = base.get(p.obj);
      if (!o) return;
      const before = o.props[p.prop];
      if (JSON.stringify(before) === JSON.stringify(p.value)) return;
      const label = OT[o.type]?.props.find((d) => d.key === p.prop)?.label ?? p.prop;
      const item = o.type === 'Setting' && p.prop === 'value' ? `${o.title}(${o.props.key})` : `${o.title} · ${label}`;
      rows.push({ where: p.where, item, before: fmtValue(o.type, p.prop, before, o), after: fmtValue(o.type, p.prop, p.value, o), ...meta });
    } else if (p.op === 'add') {
      // 결재선 바꾸기는 「비우기 + 연결」 두 수정으로 오지만 화면에는 한 줄(이전 결재선 → 새 결재선)로 보인다
      if (base.links.some((l) => sameLink(l, p.link))) return;
      const from = base.get(p.link.from);
      if (p.link.type === 'routesTo') {
        const cur = base.links.filter((l) => l.type === 'routesTo' && l.from === p.link.from).map((l) => base.get(l.to)?.title).filter(Boolean);
        rows.push({ where: p.where, item: `${from?.title ?? p.link.from} 결재선`, before: cur.join(', ') || '지정 안 함', after: base.get(p.link.to)?.title ?? p.link.to, ...meta });
      } else if (p.link.type === 'allows') {
        const prev = rows.find((r) => r.item === `${from?.title} 허용 도구 묶음`);
        const name = base.get(p.link.to)?.title ?? p.link.to;
        if (prev) prev.after += ` · ${name}`;
        else rows.push({ where: p.where, item: `${from?.title} 허용 도구 묶음`, before: '설정 안 함(기본 닫힘)', after: name, ...meta });
      } else {
        rows.push({ where: p.where, item: p.label, before: '없음', after: '연결', ...meta });
      }
    }
  });
  // 같은 항목을 여러 번 바꾸면 마지막 값만 남긴다
  const seen = new Map<string, DiffRow>();
  rows.forEach((r) => seen.set(r.where + r.item, r));
  return [...seen.values()];
}
