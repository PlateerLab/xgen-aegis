// 고립 Object(링크가 하나도 없는 것)를 통제 수준별로 출력한다. 사용: node tools/orphans.mjs
import { createServer } from 'vite';
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const m = await server.ssrLoadModule('/src/useOntology.ts');
const C = await server.ssrLoadModule('/src/model/checks.ts');
const data = m.MODEL.data;
const all = m.allStrict(data);
for (const [name, a] of [['현행', null], ['기준안+보강', { withProduct: true, strict: [] }], ['전체 강화+보강', { withProduct: true, strict: all }]]) {
  const w = m.buildOntology(data, a).world;
  const r = C.runChecks(w).find((x) => x.id === 'orphan');
  console.log(name, r.violations.length, r.violations.map((v) => `${w.get(v.obj).type}:${v.obj}:${w.get(v.obj).title}`).join(' | '));
}
await server.close();
