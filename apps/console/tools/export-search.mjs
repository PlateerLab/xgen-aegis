// 옴니퓨즈 검색 서버가 읽는 운영 인텔리전스 그래프를 설치 폴더에 쓴다. 만드는 일은 화면과 같은 모듈(src/live/exportSearch.ts)이 한다.
// 사용: OPS_INTEL_HOME=<설치 폴더> node tools/export-search.mjs [출력 경로]   기본 <설치 폴더>/.live-raw/search-graph.json
import './env.mjs';
import { renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { putInstallData, ssrServer } from './ssr.mjs';

const HOME = resolve(process.env.OPS_INTEL_HOME ?? '.');
const OUT = process.argv[2] ?? resolve(HOME, '.live-raw/search-graph.json');
const server = await ssrServer();
try {
  const E = await server.ssrLoadModule('/src/live/exportSearch.ts');
  // 설치 데이터가 없으면 제품 예시(화면과 같다). 대화 서버 시험 그래프(server/tests/fixtures/example-graph.json)는 이것으로 만든다.
  // 판을 등록할 때(caseFromSnapshot) 데이터와 함께 온 종류 · 화면 계약의 조작도 등록된다
  const snap = await putInstallData(server, HOME);
  if (snap.source === '예시') console.log('설치 데이터(public/data/live.json) 없음: 제품 예시로 만듭니다');
  const out = E.exportSearch(snap);
  writeFileSync(OUT + '.tmp', JSON.stringify(out));
  renameSync(OUT + '.tmp', OUT);
  console.log(`search-graph ${out.nodes.length} 항목 · ${out.edges.length} 연결 · ${out.gaps.length} 통제 공백 → ${OUT}`);
} finally {
  await server.close();
}
