// 도구가 콘솔 모듈(src)을 노드에서 읽는 vite 서버. 도구는 ssrLoadModule 만 하므로 브라우저용 의존성 최적화 · HMR 웹소켓은 띄우지 않는다
// (띄우면 도구를 부를 때마다 의존성을 다시 훑고, 다른 vite 가 쓰는 HMR 포트와 부딪힌다)
import './env.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'vite';

export const ssrServer = () =>
  createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] } });

/** 설치 데이터(<설치 폴더>/public/data/live.json)를 화면과 같은 자리(cases/live 의 LIVE, useOntology 의 MODEL)에 끼운다.
 *  설치 데이터가 없으면 제품 예시(화면과 같다). 끼운 판을 돌려준다 */
export async function putInstallData(server, home = process.env.OPS_INTEL_HOME ?? '.') {
  const file = resolve(home, 'public/data/live.json');
  const D = await server.ssrLoadModule('/src/site/data.ts');
  const L = await server.ssrLoadModule('/src/cases/live.ts');
  D.putSiteLive(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
  return L.LIVE.snap;
}
