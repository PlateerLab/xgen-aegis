import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 설치 폴더(AEGIS_HOME, 없으면 이 앱 폴더): public/ 은 사이트에 그대로 실리고(data/live.json), 그 live.json 이 빌드에 들어가는 첫 판이다.
// AEGIS_OUT 으로 빌드 결과를 설치 폴더 쪽에 둘 수 있다. 대화 서버 주소는 VITE_AEGIS_SEARCH(없으면 그래프 안 엔진만)
const here = fileURLToPath(new URL('.', import.meta.url));
const home = resolve(process.env.AEGIS_HOME ?? here);
const data = resolve(home, 'public/data/live.json');

export default defineConfig({
  plugins: [react()],
  publicDir: resolve(home, 'public'),
  resolve: { alias: { 'aegis:snapshot': existsSync(data) ? data : resolve(here, 'src/cases/no-snapshot.json') } },
  build: { outDir: process.env.AEGIS_OUT ? resolve(process.env.AEGIS_OUT) : resolve(here, 'dist'), emptyOutDir: true, chunkSizeWarningLimit: 1200 },
});
