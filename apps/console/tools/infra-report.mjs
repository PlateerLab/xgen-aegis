// 인프라 · 사용량 점검: 지금 스냅숏(public/data/live.json)의 인프라 Object 수, 인프라 통제 공백, 사용량이 채워진 수를 출력한다.
// 사용: node tools/infra-report.mjs
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const R = await server.ssrLoadModule('/src/model/rules.ts');
const I = await server.ssrLoadModule('/src/model/rulesInfra.ts');
const W = await server.ssrLoadModule('/src/model/world.ts');
const S = await server.ssrLoadModule('/src/model/schema.ts');

const snap = JSON.parse(readFileSync(`${process.env.AEGIS_HOME ?? '.'}/public/data/live.json`, 'utf8'));
const w = new W.World(snap.objects, snap.links);
const infraTypes = S.OBJECT_TYPES.filter((t) => t.group === 'infra').map((t) => t.id);
console.log('인프라 Object:', infraTypes.map((t) => `${S.OT[t].label} ${w.ofType(t).length}`).join(' · '));
const linkCount = (t) => snap.links.filter((l) => l.type === t).length;
console.log('인프라 Link:', ['servedBy', 'hostedBy', 'answeredBy', 'runsOn', 'hasGpu', 'usesGpu', 'deployedAs', 'workerFor', 'protects', 'routesIn', 'mounts', 'managedBy'].map((t) => `${S.LT[t].label} ${linkCount(t)}`).join(' · '));
const findings = R.evaluate(w);
const infra = findings.filter(I.isInfraFinding);
console.log(`통제 공백 전체 ${findings.length}건 · 인프라 ${infra.length}건`);
infra.forEach((f) => console.log(`  [${f.severity}] ${f.title} (대상 ${f.affected.length})`));
const agents = w.ofType('Agent');
const people = w.ofType('Person');
console.log(`사용량: 에이전트 ${agents.filter((a) => typeof a.props.runs90d === 'number').length}/${agents.length} · 사용자 ${people.filter((p) => typeof p.props.runs90d === 'number').length}/${people.length} · 실행 Link ${linkCount('ran')}`);
const chain = w.ofType('LlmModel').filter((m) => w.out(m.id, 'servedBy').length).length;
console.log(`모델 → 서빙으로 이어진 모델 ${chain}/${w.ofType('LlmModel').length}`);
await server.close();
