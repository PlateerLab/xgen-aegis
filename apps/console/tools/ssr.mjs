// 도구가 콘솔 모듈(src)을 노드에서 읽는 vite 서버. 도구는 ssrLoadModule 만 하므로 브라우저용 의존성 최적화 · HMR 웹소켓은 띄우지 않는다
// (띄우면 도구를 부를 때마다 의존성을 다시 훑고, 다른 vite 가 쓰는 HMR 포트와 부딪힌다)
import { createServer } from 'vite';

export const ssrServer = () =>
  createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] } });
