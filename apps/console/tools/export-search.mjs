// 옴니퓨즈 검색 서버가 읽는 Aegis 그래프: 항목(이름 · 종류 · 요약 속성) · 연결(관계 이름) · 통제 공백(대상 · 기준 연결).
// 화면과 같은 스키마 · 규칙 모듈로 만든다(종류 이름 · 값 표기 · 통제 공백 판정이 화면과 같다).
// 사용: AEGIS_HOME=<설치 폴더> node tools/export-search.mjs [출력 경로]   기본 <설치 폴더>/.live-raw/search-graph.json
import { renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { putInstallData, ssrServer } from './ssr.mjs';

const HOME = resolve(process.env.AEGIS_HOME ?? '.');
const OUT = process.argv[2] ?? resolve(HOME, '.live-raw/search-graph.json');
const server = await ssrServer();
try {
  const S = await server.ssrLoadModule('/src/model/schema.ts');
  const R = await server.ssrLoadModule('/src/model/rules.ts');
  const W = await server.ssrLoadModule('/src/model/world.ts');
  const D = await server.ssrLoadModule('/src/model/describe.ts');
  const M = await server.ssrLoadModule('/src/model/manage.ts');
  const L = await server.ssrLoadModule('/src/model/lineage.ts');
  const P = await server.ssrLoadModule('/src/model/fixPlan.ts');
  // 설치 데이터가 없으면 제품 예시(화면과 같다). 대화 서버 시험 그래프(server/tests/fixtures/example-graph.json)는 이것으로 만든다
  const snap = await putInstallData(server, HOME);
  if (snap.source === '예시') console.log('설치 데이터(public/data/live.json) 없음: 제품 예시로 만듭니다');
  // 데이터와 함께 온 종류(제품 화면 목록 줄)와 화면 계약의 조작을 등록한다(화면과 같은 정의)
  S.registerTypes(snap.types ?? []);
  M.registerContractOps(snap.menus ?? []);
  const w = new W.World(snap.objects, snap.links);
  const findings = R.evaluate(w);
  const empty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  // 속성: 값이 있는 것 전부(앞 몇 개로 자르면 뒤 속성을 「없다」고 답한다), 화면 표기 그대로, 긴 값은 자른다
  const VALUE_MAX = 160;
  const nodes = w.objects.map((o) => {
    const t = S.OT[o.type];
    const attrs = [];
    for (const p of t?.props ?? []) {
      const v = o.props[p.key];
      if (empty(v)) continue;
      let s = String(S.fmtValue(o.type, p.key, v, o) ?? '').replace(/\s+/g, ' ').trim();
      if (!s || s === '-') continue;
      if (s.length > VALUE_MAX) s = s.slice(0, VALUE_MAX - 1) + '…';
      attrs.push([p.label, s]);
    }
    // 물려받은 표시: 끝까지 읽지 못한 원본에서 만든 항목
    if (o.props.partialRead === true) attrs.push(['일부만 읽음', '이 종류의 원본을 끝까지 읽지 못했습니다']);
    const sum = D.summarize(o, w, findings);
    // 이 항목에 할 수 있는 조작(관제 대화창의 GPT 가 조치를 제안할 때 고르는 목록). 이름은 대상 상태에 따라 바뀐다
    const ctx = { w, target: o, actor: M.ownerOf(w, o.id) };
    // 입력 칸(키 · 이름 · 종류 · 고를 수 있는 값 · 지금 값): GPT 가 말에 나온 값을 채워 제안하면 대화에서 바로 적용한다.
    // 항목 고르기 칸(pick · picks)은 고를 수 있는 항목(그 종류의 항목 id=이름, 40개까지)을 값 목록으로 넘긴다: 「결재선은 결재선 A로」 처럼 이름으로 말하면 채운다
    const pickOptions = (f) => (f.pickTypes ?? []).flatMap((t) => w.ofType(t)).slice(0, 40).map((x) => `${x.id}=${x.title}`);
    const fieldsFor = (d, c) => {
      try {
        const init = M.initialValues(d, c);
        // 꼭 채울 칸 먼저, 10개까지(고르는 칸이 늘어 한도 같은 값 칸이 밀려나지 않게)
        const fs = M.fieldsOf(d, c);
        return [...fs.filter((f) => f.required), ...fs.filter((f) => !f.required)].slice(0, 10).map((f) => ({
          key: f.key, label: f.label, kind: f.kind, ...(f.required ? { required: true } : {}),
          ...(f.kind === 'select' || f.kind === 'multi' ? { options: Object.entries(M.optionsFor(f, c)).slice(0, 12).map(([k, v]) => `${k}=${v}`) } : {}),
          ...(f.kind === 'pick' || f.kind === 'picks' ? { options: pickOptions(f) } : {}),
          ...(init[f.key] !== null && init[f.key] !== undefined && init[f.key] !== '' ? { now: init[f.key] } : {}),
        }));
      } catch { return []; }
    };
    // 조작의 제품 화면(탭): 그 API 를 부르는 관리 화면 메뉴, 없으면 「제품 화면에 없는 조치」(화면 계약을 모르면 싣지 않는다)
    const tabFor = (d, c) => { const t = M.tabOf(d, c); return t === undefined ? {} : { tab: t ?? M.NO_TAB }; };
    const ops = M.opsFor(w, o.id).map((d) => ({ op: d.id, label: typeof d.label === 'function' ? d.label(ctx) : d.label, ...tabFor(d, ctx), fields: fieldsFor(d, ctx) }));
    // 바로 가기 조작(대상 없이 여는 「새 정책」 등. 화면은 이 항목으로 채워 연다)
    for (const d of (M.SHORTCUTS[o.type] ?? []).map(M.opById).filter(Boolean)) {
      if (ops.some((x) => x.op === d.id)) continue;
      const c = { w, target: null, actor: ctx.actor };
      ops.push({ op: d.id, label: typeof d.label === 'function' ? d.label(c) : d.label, shortcut: true, ...tabFor(d, c), fields: fieldsFor(d, c) });
    }
    // 통제 공백 수: 화면과 같은 기준(에이전트는 구성 포함)
    const gaps = o.type === 'Agent' ? L.agentGaps(w, findings, o.id).length : findings.filter((f) => f.affected.includes(o.id) || f.anchor === o.id).length;
    return { id: o.id, type: o.type, typeLabel: t?.label ?? o.type, group: t?.group ?? '', title: o.title, attrs, sub: sum.sub ?? '', ops, gaps };
  });
  const edges = w.links.map((l) => ({ s: l.from, p: S.LT[l.type]?.label ?? l.type, o: l.to }));
  const ruleTitle = new Map(R.RULES.map((r) => [r.id, r.title]));
  const gaps = findings.map((f) => ({
    id: `gap:${f.id}`, rule: f.rule, title: f.title, severity: R.SEVERITY_LABEL[f.severity] ?? f.severity, category: R.CATEGORY_LABEL[f.category] ?? f.category,
    kind: R.KIND_LABEL[f.kind] ?? f.kind, fix: f.fix ?? '', where: f.where ?? '', anchor: f.anchor ?? null, affected: f.affected ?? [],
    // 규칙 이름과 설명: 공백 제목(「… 9명」)과 다른 말로 물어도(「권한을 나눠 줄 수 있는 일반 사용자 있어?」) 검색이 그 공백을 찾게
    ruleTitle: ruleTitle.get(f.rule) ?? '', detail: f.detail ?? '',
    // 일부만 읽은 원본으로 낸 공백: 모델이 단정하지 않고 그대로 들어 말하게 한다
    ...(R.partialNoteOf(f) ? { partial: R.partialNoteOf(f) } : {}),
    // 이 공백을 닫는 검증된 조치 차례(주기 작업이 찾아 데이터에 실은 계획을 이 그래프에 다시 돌려 본 것): 대화 모델이 이 차례로 제안한다
    ...(() => {
      const p = snap.plans?.[f.id] ? P.replayPlan(w, f, snap.plans[f.id]) : null;
      return p ? { plan: p.steps.map((s) => ({ target: s.target, op: s.op, label: s.label, summary: s.summary, ...(s.gate === 'pending' ? { approval: true } : {}) })), ...(p.subjectSide ? { planSubjectSide: true } : {}) } : {};
    })(),
  }));
  // 종류 이름 · 설명(desc)은 대화 모델이 질문이 어느 종류를 묻는지 고를 때 본다(검색 서버 종류 목록). 손으로 만든 별칭 표는 넘기지 않는다
  const types = Object.fromEntries(S.OBJECT_TYPES.map((t) => [t.id, { label: t.label, group: t.group, ...(t.desc ? { desc: t.desc } : {}), ...(S.BASE_TYPE_IDS.has(t.id) ? {} : { screenList: true }) }]));
  // 심각도(높은 것부터) · 조치 구분 표기: 검색 서버가 정렬 · 말에 같은 표기를 쓴다
  const labels = { severity: Object.values(R.SEVERITY_LABEL), kind: R.KIND_LABEL };
  // product: 이 그래프가 지키는 설치 이름(동기화 주소의 첫 마디, 공개 파일의 source 와 같다). 대화 서버가 「<설치>를 지키는 Aegis」로 소개한다
  const out = { readAt: snap.readAt, ...(snap.source ? { product: snap.source } : {}), types, groups: Object.fromEntries(S.GROUPS.map((g) => [g.id, g.label])), labels, nodes, edges, gaps };
  writeFileSync(OUT + '.tmp', JSON.stringify(out));
  renameSync(OUT + '.tmp', OUT);
  console.log(`search-graph ${nodes.length} 항목 · ${edges.length} 연결 · ${gaps.length} 통제 공백 → ${OUT}`);
} finally {
  await server.close();
}
