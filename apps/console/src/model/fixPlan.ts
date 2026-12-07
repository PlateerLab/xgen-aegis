// 조치 계획: 통제 공백 하나를 실제로 닫는 콘솔 조작의 차례. 엔진이 조작을 그래프에 돌려 보고 그 규칙을 다시 판정해 공백이 사라지는 것만 낸다.
// 설치 · 규칙마다 따로 적지 않는다. 조작(manage.ts 의 OPS, 화면 계약 조작 포함)과 규칙(rules.ts 의 RULES)만 쓴다.
// 찾는 자리(앞 자리에서 찾으면 멈춘다):
//   1. 기준 항목(그 공백을 고치는 자리): 조작 하나, 같은 조작을 다른 선택지로 여러 번, 조작 둘
//   2. 기준 항목과 이어진 통제 쪽 항목(사람 · 에이전트가 아닌 것): 조작 하나, 같은 조작을 같은 종류의 다른 항목에도
//   3. 빠진 통제 기록 새로 만들기(그 항목을 고르는 칸이 있는 등록 조작)
//   4. 사람 · 에이전트 쪽: 그 상태 · 공유 · 배포 · 쓰는 항목을 바꿔 공백의 대상에서 빠지게 하는 조치(subjectSide 로 표시).
//      1 ~ 3 에서는 사람 · 에이전트의 속성이나 그쪽에서 나가는 연결을 바꾸는 조작을 쓰지 않는다(에이전트를 다른 모델로 옮겨 닫는 것 같은)
// 쓰지 않는 조작: 지우기 · 되돌리기 어려운 조작 · 기록만 남는 조작 · 통제를 푸는 쪽 값(그 조작의 결재 판정이 「푸는 쪽」이라 한 값)
// 입력 값은 칸이 주는 선택지 · 예/아니요 · 고를 수 있는 항목 · 설치가 준 기본값 · 지금 값의 반대 값(켜기/끄기)에서만 고른다(임의 숫자를 지어내지 않는다).
// 결재가 걸리는 조작은 결재 요청이 되고, 승인되면 닫힌다(gate: pending). 계획대로 하면 새로 생기는 다른 공백은 opens 로 함께 낸다.
import { disabledOf, fieldsOf, initialValues, opsFor, optionsFor, ownerOf, presetFor, runOp, shortcutsFor, type Field, type OpDef, type Values } from './manage';
import { judge, RULES, type Finding, type Rule } from './rules';
import { World, applyOps, type Obj, type Op } from './world';

export interface PlanStep {
  target: string;
  op: string;
  label: string;
  values: Values;
  summary: string;
  /** direct: 바로 적용, pending: 결재를 거쳐 적용 */
  gate: 'direct' | 'pending';
}
export interface Plan {
  finding: string;
  steps: PlanStep[];
  /** 사람 · 에이전트 쪽을 바꾸는 조치(상태 · 공유 · 배포 · 쓰는 항목을 바꿔 공백의 대상에서 빠지게 함). 통제 쪽 조치를 못 찾았을 때만 낸다 */
  subjectSide: boolean;
  /** 계획대로 하면 새로 생기는 다른 통제 공백(제목) */
  opens: string[];
}

/** 데이터에 실어 보내는 꼴(주기 작업이 찾은 계획): 단계는 대상 · 조작 · 값만, 이름 · 요약은 화면이 다시 돌려 채운다 */
export interface ShippedPlan {
  steps: { target: string; op: string; values: Values }[];
  subjectSide?: boolean;
  opens?: string[];
}
/** 계획을 실어 보내는 꼴로 */
export const shipPlan = (p: Plan): ShippedPlan => ({ steps: p.steps.map((s) => ({ target: s.target, op: s.op, values: s.values })), ...(p.subjectSide ? { subjectSide: true } : {}), ...(p.opens.length ? { opens: p.opens } : {}) });

const RULE = new Map<string, Rule>(RULES.map((r) => [r.id, r]));
const SUBJECT = new Set(['Person', 'Agent', 'AgentApp']);
const PAIRS = [['true', 'false'], ['on', 'off'], ['enabled', 'disabled'], ['yes', 'no']];

type Ctx = { w: World; target: Obj | null; actor: string | null };
const ctxOf = (w: World, t: Obj | null): Ctx => ({ w, target: t, actor: t ? ownerOf(w, t.id) : null });
const usable = (def: OpDef, c: Ctx) => {
  if (def.kind === 'delete' || def.recordOnly) return false;
  const conf = typeof def.confirm === 'function' ? def.confirm(c) : def.confirm;
  return conf !== 'danger' && !disabledOf(def, c);
};
/** 그 값이 통제를 푸는 쪽인가: 조작의 결재 판정이 값에 따라 갈리는 조작만 안다(푸는 쪽만 결재).
 *  운영 설정은 판정이 「모름」도 결재로 보내므로 여기서 가르지 않는다(공백이 닫히고 다른 공백을 키우지 않는지로 본다) */
const loosens = (def: OpDef, v: Values, c: Ctx) => c.target?.type !== 'Setting' && typeof def.gate === 'function' && def.gate(v, c);

/** 입력 칸 하나에 넣어 볼 값 */
function tries(f: Field, c: Ctx, near: Set<string>, now: unknown): unknown[] {
  if (f.kind === 'select') return Object.keys(optionsFor(f, c));
  if (f.kind === 'bool') return [true, false];
  if (f.kind === 'multi') { const ks = Object.keys(optionsFor(f, c)); return [ks, ...ks.map((k) => [k])]; }
  if (f.kind === 'pick' || f.kind === 'picks') {
    const all = (f.pickTypes ?? []).flatMap((t) => c.w.ofType(t)).filter((x) => (!f.pickFilter || f.pickFilter(x, c)) && !f.pickDisabled?.(x, c));
    const first = [...all.filter((x) => near.has(x.id)), ...all.filter((x) => !near.has(x.id))].slice(0, 8);
    if (f.kind === 'pick') return first.map((x) => x.id);
    const nearIds = all.filter((x) => near.has(x.id)).map((x) => x.id);
    return [all.map((x) => x.id), ...(nearIds.length && nearIds.length < all.length ? [nearIds] : []), ...first.map((x) => [x.id]), []];
  }
  if (f.kind === 'number' || f.kind === 'text') {
    const out: unknown[] = [];
    const dflt = c.target?.props.defaultValue;
    if (dflt !== undefined && dflt !== null && String(dflt) !== String(now ?? '')) out.push(f.kind === 'number' ? Number(dflt) : String(dflt));
    const pair = PAIRS.find((p) => p.includes(String(now ?? '').toLowerCase()));
    if (pair && f.kind === 'text') out.push(pair.find((x) => x !== String(now).toLowerCase()));
    return out;
  }
  return [];
}

function variants(def: OpDef, c: Ctx, near: Set<string>, note: string, preset: Values = {}): Values[] {
  const fs = fieldsOf(def, c);
  const base = initialValues(def, c, preset);
  // 꼭 채울 글 칸이 비어 있으면 공백 이름으로(사유 · 메모 · 이름)
  fs.filter((f) => f.required && f.kind === 'text' && !base[f.key]).forEach((f) => { base[f.key] = note; });
  const out: Values[] = [base];
  for (const f of fs) {
    if (f.key in preset) continue;
    for (const v of tries(f, c, near, base[f.key]).slice(0, 10)) out.push({ ...base, [f.key]: v as Values[string] });
  }
  return out;
}

type Cand = { step: PlanStep; w: World; left: number; def: OpDef };

/** 공백 하나를 닫는 조작 차례. 못 찾으면 null. budget 은 돌려 볼 조작 수의 상한 */
export function planFor(w0: World, f: Finding, budget = 600): Plan | null {
  return planIn(w0, f, budget, 0)?.plan ?? null;
}

/** 계획과 그 계획이 그래프에 하는 변경. depth 는 새로 연 공백을 이어서 닫는 깊이 */
function planIn(w0: World, f: Finding, budget: number, depth: number): { plan: Plan; ops: Op[] } | null {
  const rule = RULE.get(f.rule);
  if (!rule) return null;
  let spent = 0;
  let seq = 0;
  // 단계마다 돌려 본 변경(계획 전체를 다시 적용해 새로 생기는 공백을 볼 때)
  const made = new Map<PlanStep, Op[]>();
  const note = `보완 항목 조치: ${f.title}`.slice(0, 60);
  const sizeOf = (w: World): number => {
    const g = rule.run(w).find((x) => x.id === f.id);
    return g ? Math.max(1, g.affected.length) : 0;
  };
  const start = sizeOf(w0);
  if (!start) return null;
  // 같은 규칙의 공백들과 지금 크기(계획이 다른 공백을 키우지 않는지 볼 때)
  const sizes = new Map(rule.run(w0).map((g) => [g.id, g.affected.length]));
  const anchor = f.anchor ? w0.get(f.anchor) ?? null : null;
  const near = new Set<string>([f.anchor ?? '', ...f.affected].filter(Boolean));
  if (anchor) [...w0.out(anchor.id), ...w0.in(anchor.id)].forEach((x) => near.add(x.id));
  const objs = (ids: string[]) => [...new Set(ids)].map((id) => w0.get(id)).filter((x): x is Obj => !!x);
  const around = objs([...f.affected.slice(0, 40), ...(anchor ? [...w0.out(anchor.id), ...w0.in(anchor.id)].slice(0, 30).map((x) => x.id) : [])]).filter((x) => x.id !== f.anchor);
  const control = around.filter((x) => !SUBJECT.has(x.type));
  const subject = around.filter((x) => SUBJECT.has(x.type));

  // 지금 찾는 자리가 사람 · 에이전트 쪽인가(아니면 그쪽을 바꾸는 조작을 쓰지 않는다)
  let subjects = false;
  const touchesSubject = (w: World, ops: Op[]) => ops.some((p) => SUBJECT.has(w.get(p.op === 'set' ? p.obj : p.op === 'addLink' || p.op === 'removeLink' ? p.link.from : '')?.type ?? ''));
  /** w 에서 조작 하나를 값과 함께 돌린다 */
  const run = (w: World, def: OpDef, t: Obj | null, v: Values): { step: PlanStep; w: World } | null => {
    if (spent++ >= budget) return null;
    const c = ctxOf(w, t);
    if (loosens(def, v, c)) return null;
    const r = runOp(w, def, v, { target: t ? t.id : null }, 800000 + seq++, '2026-01-01T00:00:00Z');
    if (!r.ok || !r.change.ops.length || r.change.ops.some((p: Op) => p.op === 'removeObject')) return null;
    if (!subjects && touchesSubject(w, r.change.ops)) return null;
    const after = applyOps(w.objects, w.links, r.change.ops);
    const step: PlanStep = { target: t ? t.id : r.change.target ?? '', op: def.id, label: r.change.label, values: v, summary: r.change.summary, gate: r.change.state === 'pending' ? 'pending' : 'direct' };
    made.set(step, r.change.ops);
    return { step, w: new World(after.objects, after.links) };
  };
  /** 항목들에 낼 수 있는 조작을 값마다 한 번씩 */
  const singles = (w: World, ts: Obj[]): Cand[] => {
    const out: Cand[] = [];
    for (const t0 of ts) {
      const t = w.get(t0.id);
      if (!t) continue;
      for (const def of opsFor(w, t.id)) {
        const c = ctxOf(w, t);
        if (!usable(def, c)) continue;
        const seen = new Set<string>();
        for (const v of variants(def, c, near, note)) {
          const k = JSON.stringify(v);
          if (seen.has(k)) continue;
          seen.add(k);
          const r = run(w, def, t, v);
          if (r) out.push({ ...r, left: sizeOf(r.w), def });
          if (spent >= budget) return out;
        }
      }
    }
    return out;
  };
  /** 공백을 줄인 조작을 이어서: 같은 항목에 다른 선택지로(값 여럿) · 같은 종류의 다른 항목에 같은 값으로 */
  const extend = (c: Cand, pool: Obj[], before: PlanStep[] = []): PlanStep[] | null => {
    const steps = [...before, c.step];
    let cur = c.w;
    let left = c.left;
    const t0 = w0.get(c.step.target);
    // 같은 항목 · 다른 선택지: 고른 값이 처음 값과 다른 칸 하나를 다른 선택지로
    const base = t0 ? initialValues(c.def, ctxOf(w0, t0)) : {};
    const key = Object.keys(c.step.values).find((k) => JSON.stringify(c.step.values[k]) !== JSON.stringify(base[k]));
    const field = t0 && key ? fieldsOf(c.def, ctxOf(w0, t0)).find((x) => x.key === key) : undefined;
    if (t0 && field && (field.kind === 'select' || field.kind === 'pick')) {
      for (const v of tries(field, ctxOf(cur, cur.get(t0.id) ?? t0), near, null)) {
        if (!left || v === c.step.values[field.key]) continue;
        const d = opsFor(cur, t0.id).find((x) => x.id === c.def.id);
        const r = d && run(cur, d, cur.get(t0.id)!, { ...c.step.values, [field.key]: v as Values[string] });
        if (!r) continue;
        const l1 = sizeOf(r.w);
        if (l1 >= left) continue;
        steps.push(r.step); cur = r.w; left = l1;
      }
      if (!left) return steps;
    }
    // 같은 종류의 다른 항목 · 같은 조작 차례(같은 값)
    if (!t0) return null;
    for (const t of pool.filter((x) => x.type === t0.type && x.id !== t0.id)) {
      if (!left || steps.length >= 60 || spent >= budget) break;
      let w1 = cur;
      const add: PlanStep[] = [];
      for (const s of [...before, c.step]) {
        const d = opsFor(w1, t.id).find((x) => x.id === s.op);
        const r = d && run(w1, d, w1.get(t.id)!, s.values);
        if (!r) continue;
        add.push(r.step); w1 = r.w;
      }
      const l1 = add.length ? sizeOf(w1) : left;
      if (l1 >= left) continue;
      steps.push(...add); cur = w1; left = l1;
    }
    return left === 0 ? steps : null;
  };
  /** 같은 규칙의 다른 공백을 키우거나 새로 만들지 않는가(대상을 옆 항목으로 옮겨 닫는 것은 조치가 아니다) */
  const fair = (steps: PlanStep[] | null): steps is PlanStep[] => {
    if (!steps) return false;
    // 같은 항목에 같은 조작을 결재로 두 번 올리면 뒤 요청이 앞 요청을 회수한다(재요청 규칙): 그런 계획은 그대로 적용할 수 없다
    const asked = steps.filter((s) => s.gate === 'pending').map((s) => `${s.target}|${s.op}`);
    if (new Set(asked).size !== asked.length) return false;
    const a = applyOps(w0.objects, w0.links, steps.flatMap((s) => made.get(s) ?? []));
    return rule.run(new World(a.objects, a.links)).every((g) => g.id === f.id || (sizes.has(g.id) && g.affected.length <= sizes.get(g.id)!));
  };
  /** 한 자리의 찾기: 조작 하나 → 이어서 → (기준 항목이면) 조작 둘 */
  const search = (ts: Obj[], pool: Obj[], pairs: boolean): PlanStep[] | null => {
    const cands = singles(w0, ts);
    const done = cands.find((c) => c.left === 0 && fair([c.step]));
    if (done) return [done.step];
    for (const c of cands.filter((x) => x.left < start).sort((a, b) => a.left - b.left).slice(0, 6)) {
      const e = extend(c, pool);
      if (fair(e)) return e;
    }
    if (!pairs) return null;
    for (const c1 of cands.slice(0, 24)) {
      if (spent >= budget) break;
      const c2s = singles(c1.w, ts);
      const d2 = c2s.find((c) => c.left === 0 && fair([c1.step, c.step]));
      if (d2) return [c1.step, d2.step];
      for (const c2 of c2s.filter((x) => x.left < start).sort((a, b) => a.left - b.left).slice(0, 3)) {
        const e = extend(c2, pool, [c1.step]);
        if (fair(e)) return e;
      }
    }
    return null;
  };
  /** 빠진 통제 기록을 새로 만드는 조작: 공백의 기준 · 대상 항목을 고르는 칸이 있는 등록 조작 */
  const creates = (): PlanStep[] | null => {
    for (const t of objs([f.anchor ?? '', ...f.affected.slice(0, 10)].filter(Boolean))) {
      for (const def of shortcutsFor(t.type)) {
        const c = ctxOf(w0, null);
        if (!usable(def, c)) continue;
        for (const v of variants(def, c, near, note, presetFor(def, t)).slice(0, 12)) {
          const r = run(w0, def, null, v);
          if (r && sizeOf(r.w) === 0 && fair([r.step])) return [r.step];
          if (spent >= budget) return null;
        }
      }
    }
    return null;
  };
  const finish = (first: PlanStep[], subjectSide: boolean): { plan: Plan; ops: Op[] } => {
    // 계획대로 한 그래프를 전체 판정해 새로 생기는 공백을 본다. 새 공백이 통제 쪽 조치로 닫히면 그 단계를 이어 붙이고(한 번), 남는 것은 함께 알린다
    const steps = [...first];
    const ops = first.flatMap((s) => made.get(s) ?? []);
    const at = (xs: Op[]) => { const a = applyOps(w0.objects, w0.links, xs); return new World(a.objects, a.links); };
    const before = new Set(judge(w0).findings.map((x) => x.id));
    const fresh = (w: World) => judge(w).findings.filter((x) => !before.has(x.id));
    let opened = fresh(at(ops));
    if (depth === 0) {
      for (const g of opened.slice(0, 4)) {
        const next = planIn(at(ops), g, Math.floor(budget / 2), depth + 1);
        if (!next || next.plan.subjectSide || next.plan.opens.length) continue;
        steps.push(...next.plan.steps);
        ops.push(...next.ops);
      }
      opened = fresh(at(ops));
    }
    return { plan: { finding: f.id, steps, subjectSide, opens: opened.map((x) => x.title) }, ops };
  };
  // 이어서 할 후보: 기준 항목과 통제 쪽 항목(같은 종류끼리 같은 조작을 잇는다)
  const pool = anchor ? [anchor, ...control] : control;
  const a = anchor ? search([anchor], pool, true) : null;
  if (a) return finish(a, false);
  const b = control.length ? search(control, pool, false) : null;
  if (b) return finish(b, false);
  const c = creates();
  if (c) return finish(c, false);
  subjects = true;
  const d = subject.length ? search(subject, subject, false) : null;
  if (d) return finish(d, true);
  return null;
}

/** 실어 온 계획(단계의 대상 · 조작 · 값)을 지금 그래프에 다시 돌려 본다. 단계가 다 서고 공백이 닫히면 이름 · 요약을 채운 계획, 아니면 null.
 *  주기 작업이 미리 찾은 계획을 화면이 쓰기 전에(로컬 변경 · 다른 판이면 맞지 않을 수 있다) */
export function replayPlan(w0: World, f: Finding, shipped: ShippedPlan): Plan | null {
  const rule = RULE.get(f.rule);
  if (!rule || !shipped.steps.length) return null;
  let w = w0;
  const steps: PlanStep[] = [];
  let seq = 0;
  for (const s of shipped.steps) {
    const t = w.get(s.target);
    const def = t ? opsFor(w, t.id).find((d) => d.id === s.op) : undefined;
    const r = def ? runOp(w, def, s.values, { target: s.target }, 810000 + seq++, '2026-01-01T00:00:00Z') : null;
    if (!r || !r.ok) return null;
    steps.push({ target: s.target, op: s.op, label: r.change.label, values: s.values, summary: r.change.summary, gate: r.change.state === 'pending' ? 'pending' : 'direct' });
    const a = applyOps(w.objects, w.links, r.change.ops);
    w = new World(a.objects, a.links);
  }
  if (rule.run(w).some((g) => g.id === f.id)) return null;
  return { finding: f.id, steps, subjectSide: !!shipped.subjectSide, opens: shipped.opens ?? [] };
}
