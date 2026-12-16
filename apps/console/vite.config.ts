import './tools/env.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 설치 폴더(OPS_INTEL_HOME, 없으면 이 앱 폴더): public/ 은 사이트에 그대로 실린다(data/live.json · live-meta.json, 화면이 뜰 때 받는다).
// 빌드에는 데이터가 들어가지 않는다. OPS_INTEL_OUT 으로 빌드 결과를 설치 폴더 쪽에 둘 수 있다. 대화 서버 주소는 VITE_OPS_INTEL_SEARCH(없으면 그래프 안 엔진만)
const here = fileURLToPath(new URL('.', import.meta.url));
const home = resolve(process.env.OPS_INTEL_HOME ?? here);

export default defineConfig({
  plugins: [react()],
  publicDir: resolve(home, 'public'),
  build: { outDir: process.env.OPS_INTEL_OUT ? resolve(process.env.OPS_INTEL_OUT) : resolve(here, 'dist'), emptyOutDir: true, chunkSizeWarningLimit: 1200 },
});
