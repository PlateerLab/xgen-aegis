import { useMemo } from 'react';
import { LIVE } from './cases/live';
import { summarize, type Summary } from './model/describe';
import { evaluate, judge, type Finding, type Unjudged } from './model/rules';
import { applyPatches, type CaseData, type Patch, World } from './model/world';
import { expand, normalize, type ChangeSet, type PropEdit } from './model/manage';
import { viewpointOf, viewpointScope } from './model/viewpoint';

// 화면이 보는 데이터는 하나(XGEN 실데이터). 사이트가 열린 뒤에도 새 판으로 바뀐다(App.tsx 가 새 판을 받아 cases/live 의 putLive 로 바꿔 끼움).
// 통제 수준이 높은 설치(금융권 등)는 별도 데이터가 아니라 기준안의 강화 선택으로 다룬다.
export const MODEL: { data: CaseData } = LIVE;

/** 적용 상태: 기준안 위에 켠 강화 선택(option id)과 제품 보강 포함 여부. */
export interface Applied {
  withProduct: boolean;
  strict: string[];
}

export function patchesOf(c: CaseData, a: Applied | null): Patch[] {
  if (!a) return [];
  return c.baseline.patches.filter((p) => (a.withProduct || p.kind === 'setting') && ((p.tier ?? 'base') === 'base' || (!!p.option && a.strict.includes(p.option))));
}

export function allStrict(c: CaseData): string[] {
  return c.baseline.options.map((o) => o.id);
}

/** 통제 수준 이름: 현행 · 기준안 · 기준안 + 강화 n · 전체 강화, 제품 보강을 넣으면 뒤에 붙는다. */
export function levelName(c: CaseData, a: Applied | null): string {
  if (!a) return '현행';
  const n = c.baseline.options.filter((o) => a.strict.includes(o.id)).length;
  const head = n === 0 ? '기준안' : n === c.baseline.options.length ? '전체 강화' : `기준안 + 강화 ${n}`;
  return a.withProduct ? `${head} + 제품 보강` : head;
}

export interface Ontology {
  data: CaseData;
  base: World;
  world: World;
  findings: Finding[];
  /** 원본을 읽지 못한(미연결) 항목을 봐서 판정하지 못한 규칙 */
  unjudged: Unjudged[];
  baseFindings: Finding[];
  summaries: Map<string, Summary>;
  /** 관점(담당자)으로 보는 중이면 그 관점과 남긴 항목(대화 서버도 이 범위 안에서 찾는다) */
  scope?: { view: string; label: string; ids: string[] };
  /** 범위로 자른 판이면 자르기 전 그래프(조치 계획은 설치 전체에서 찾고 돌려 본다) */
  whole?: World;
}

/** 관점 하나(model/viewpoint.ts)의 범위로 자른 온톨로지. 판정은 설치 전체에서 한 결과를 쓰고(일부만 보고 다시 판정하면 범위 밖 항목이 없어 거짓 공백이 난다)
 *  범위에 걸린 통제 공백만 남긴다. 메뉴는 그 관점이 맡는 제품 관리설정 화면만 */
export function scopeOntology(ont: Ontology, viewId: string | null): Ontology {
  const v = viewpointOf(viewId);
  if (!v) return ont;
  const { ids, gaps, menus } = viewpointScope(ont.world, v, ont.data, ont.findings);
  const keep = (w: World) => new World(w.objects.filter((o) => ids.has(o.id)), w.links.filter((x) => ids.has(x.from) && ids.has(x.to)));
  // 범위 안 공백은 범위를 정할 때 고른 것(그 뒤에 더한 기준 항목으로 다시 고르지 않는다), 대상은 범위 안 것만
  const gapIds = new Set(gaps.map((f) => f.id));
  const trim = (fs: Finding[]) => fs.filter((f) => gapIds.has(f.id)).map((f) => ({ ...f, affected: f.affected.filter((a) => ids.has(a)) }));
  return {
    ...ont,
    data: { ...ont.data, objects: ont.data.objects.filter((o) => ids.has(o.id)), links: ont.data.links.filter((x) => ids.has(x.from) && ids.has(x.to)), menus },
    base: keep(ont.base),
    world: keep(ont.world),
    findings: trim(ont.findings),
    baseFindings: trim(ont.baseFindings),
    summaries: new Map([...ont.summaries].filter(([k]) => ids.has(k))),
    scope: { view: v.id, label: v.label, ids: [...ids] },
    whole: ont.world,
  };
}

/** 로컬 변경은 통제 수준 패치 뒤에, 만든 순서대로 적용한다(관리자가 바꾼 값이 마지막 값). 옛 형식({ obj, prop, value })도 받는다. */
export function buildOntology(c: CaseData, a: Applied | null, changes: (ChangeSet | PropEdit)[] = [], now?: number): Ontology {
  const base = new World(c.objects, c.links);
  const world = applyPatches(c, patchesOf(c, a), expand(normalize(changes), now));
  const { findings, unjudged } = judge(world);
  const baseFindings = a || changes.length ? evaluate(base) : findings;
  const summaries = new Map(world.objects.map((o) => [o.id, summarize(o, world, findings)]));
  return { data: c, base, world, findings, unjudged, baseFindings, summaries };
}

export function useOntology(applied: Applied | null, version = 0, changes: ChangeSet[] = []) {
  return useMemo(() => buildOntology(MODEL.data, applied, changes), [applied, version, changes]); // eslint-disable-line react-hooks/exhaustive-deps
}
