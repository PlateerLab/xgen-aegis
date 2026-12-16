// 대화 서버(xgen_operations_intelligence_server · 붙인 곳의 대화 서버)가 읽는 검색 그래프: 항목(이름 · 종류 · 요약 속성 · 조작) · 연결(관계 이름) · 통제 공백(대상 · 기준 연결 · 조치 차례).
// 화면과 같은 스키마 · 규칙 모듈로 만든다(종류 이름 · 값 표기 · 통제 공백 판정이 화면과 같다). 판(LiveSnapshot)을 caseFromSnapshot 으로 등록한 뒤 부른다.
// 공개 사이트는 tools/export-search.mjs 가, 붙인 곳은 화면 안에서 이 함수를 부른다.
import type { LiveSnapshot } from '../adapters/xgenAdmin';
import { summarize } from '../model/describe';
import { agentGaps } from '../model/lineage';
import { NO_TAB, SHORTCUTS, fieldsOf, initialValues, opById, opsFor, optionsFor, ownerOf, tabOf, type Field, type OpCtx, type OpDef } from '../model/manage';
import { replayPlan } from '../model/fixPlan';
import { CATEGORY_LABEL, KIND_LABEL, RULES, SEVERITY_LABEL, basisNoteOf, evaluate, itemBasisNote, partialNoteOf } from '../model/rules';
import { BASE_TYPE_IDS, GROUPS, LT, OBJECT_TYPES, OT, fmtValue } from '../model/schema';
import { World } from '../model/world';

// 속성 값 하나의 최대 길이(넘으면 자른다)
const VALUE_MAX = 160;
const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

export interface SearchGraph {
  readAt: string;
  product?: string;
  types: Record<string, { label: string; group: string; desc?: string; screenList?: true }>;
  groups: Record<string, string>;
  labels: { severity: string[]; kind: Record<string, string> };
  nodes: unknown[];
  edges: { s: string; p: string; o: string }[];
  gaps: unknown[];
}

/** product: 이 그래프가 지키는 설치 이름(대화 서버가 「<설치> 운영 인텔리전스」로 소개한다). 없으면 판의 source */
export function exportSearch(snap: LiveSnapshot, opt: { product?: string } = {}): SearchGraph {
  const w = new World(snap.objects, snap.links);
  const findings = evaluate(w);
  const labelOf = (d: OpDef, c: OpCtx) => (typeof d.label === 'function' ? d.label(c) : d.label);
  // 항목 고르기 칸(pick · picks)은 고를 수 있는 항목(그 종류의 항목 id=이름, 40개까지)을 값 목록으로 넘긴다
  const pickOptions = (f: Field) => (f.pickTypes ?? []).flatMap((t) => w.ofType(t)).slice(0, 40).map((x) => `${x.id}=${x.title}`);
  // 입력 칸(키 · 이름 · 종류 · 고를 수 있는 값 · 지금 값): 꼭 채울 칸 먼저, 10개까지
  const fieldsFor = (d: OpDef, c: OpCtx) => {
    try {
      const init = initialValues(d, c);
      const fs = fieldsOf(d, c);
      return [...fs.filter((f) => f.required), ...fs.filter((f) => !f.required)].slice(0, 10).map((f) => ({
        key: f.key, label: f.label, kind: f.kind, ...(f.required ? { required: true } : {}),
        ...(f.kind === 'select' || f.kind === 'multi' ? { options: Object.entries(optionsFor(f, c)).slice(0, 12).map(([k, v]) => `${k}=${v}`) } : {}),
        ...(f.kind === 'pick' || f.kind === 'picks' ? { options: pickOptions(f) } : {}),
        ...(init[f.key] !== null && init[f.key] !== undefined && init[f.key] !== '' ? { now: init[f.key] } : {}),
      }));
    } catch { return []; }
  };
  // 조작의 제품 화면(탭): 그 API 를 부르는 관리 화면 메뉴, 없으면 「제품 화면에 없는 조치」
  const tabFor = (d: OpDef, c: OpCtx) => { const t = tabOf(d, c); return t === undefined ? {} : { tab: t ?? NO_TAB }; };
  const nodes = w.objects.map((o) => {
    const t = OT[o.type];
    const attrs: [string, string][] = [];
    for (const p of t?.props ?? []) {
      const v = o.props[p.key];
      if (empty(v)) continue;
      let s = String(fmtValue(o.type, p.key, v, o) ?? '').replace(/\s+/g, ' ').trim();
      if (!s || s === '-') continue;
      if (s.length > VALUE_MAX) s = `${s.slice(0, VALUE_MAX - 1)}…`;
      attrs.push([p.label, s]);
    }
    // 물려받은 표시: 코드 사실의 판 확인 결과, 끝까지 읽지 못한 원본에서 만든 항목(내부 근거 줄은 넘기지 않는다)
    const basis = itemBasisNote(o);
    if (basis) attrs.push(['근거 판', basis]);
    if (o.props.partialRead === true) attrs.push(['일부만 읽음', '이 종류의 원본을 끝까지 읽지 못했습니다']);
    const sum = summarize(o, w, findings);
    const ctx: OpCtx = { w, target: o, actor: ownerOf(w, o.id) };
    const ops: Record<string, unknown>[] = opsFor(w, o.id).map((d) => ({ op: d.id, label: labelOf(d, ctx), ...tabFor(d, ctx), fields: fieldsFor(d, ctx) }));
    // 바로 가기 조작(대상 없이 여는 「새 정책」 등)
    for (const d of (SHORTCUTS[o.type] ?? []).map(opById).filter((x): x is OpDef => !!x)) {
      if (ops.some((x) => x.op === d.id)) continue;
      const c: OpCtx = { w, target: null, actor: ctx.actor };
      ops.push({ op: d.id, label: labelOf(d, c), shortcut: true, ...tabFor(d, c), fields: fieldsFor(d, c) });
    }
    // 통제 공백 수: 화면과 같은 기준(에이전트는 구성 포함)
    const gaps = o.type === 'Agent' ? agentGaps(w, findings, o.id).length : findings.filter((f) => f.affected.includes(o.id) || f.anchor === o.id).length;
    return { id: o.id, type: o.type, typeLabel: t?.label ?? o.type, group: t?.group ?? '', title: o.title, attrs, sub: sum.sub ?? '', ops, gaps };
  });
  const edges = w.links.map((l) => ({ s: l.from, p: LT[l.type]?.label ?? l.type, o: l.to }));
  const ruleTitle = new Map(RULES.map((r) => [r.id, r.title]));
  const gaps = findings.map((f) => ({
    id: `gap:${f.id}`, rule: f.rule, title: f.title, severity: SEVERITY_LABEL[f.severity] ?? f.severity, category: CATEGORY_LABEL[f.category] ?? f.category,
    kind: KIND_LABEL[f.kind] ?? f.kind, fix: f.fix ?? '', where: f.where ?? '', anchor: f.anchor ?? null, affected: f.affected ?? [],
    ruleTitle: ruleTitle.get(f.rule) ?? '', detail: f.detail ?? '',
    // 근거 판(코드 사실이 이 서버 판에서 확인되지 않음)과 일부만 읽은 원본: 모델이 단정하지 않고 그대로 들어 말하게 한다
    ...(basisNoteOf(w, f) ? { basis: basisNoteOf(w, f) } : {}),
    ...(partialNoteOf(f) ? { partial: partialNoteOf(f) } : {}),
    // 이 공백을 닫는 검증된 조치 차례(주기 작업이 찾아 데이터에 실은 계획을 이 그래프에 다시 돌려 본 것): 대화 모델이 이 차례로 제안한다
    ...(() => {
      const shipped = snap.plans?.[f.id];
      const p = shipped ? replayPlan(w, f, shipped) : null;
      return p ? { plan: p.steps.map((s) => ({ target: s.target, op: s.op, label: s.label, summary: s.summary, ...(s.gate === 'pending' ? { approval: true } : {}) })), ...(p.subjectSide ? { planSubjectSide: true } : {}) } : {};
    })(),
  }));
  // 종류 이름 · 설명(desc)은 대화 모델이 질문이 어느 종류를 묻는지 고를 때 본다(검색 서버 종류 목록). 손으로 만든 별칭 표는 넘기지 않는다
  const types = Object.fromEntries(OBJECT_TYPES.map((t) => [t.id, { label: t.label, group: t.group, ...(t.desc ? { desc: t.desc } : {}), ...(BASE_TYPE_IDS.has(t.id) ? {} : { screenList: true as const }) }]));
  const labels = { severity: Object.values(SEVERITY_LABEL) as string[], kind: KIND_LABEL as Record<string, string> };
  const product = opt.product ?? snap.source;
  return { readAt: snap.readAt, ...(product ? { product } : {}), types, groups: Object.fromEntries(GROUPS.map((g) => [g.id, g.label])), labels, nodes, edges, gaps };
}
