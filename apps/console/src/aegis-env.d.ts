/// <reference types="vite/client" />
// 빌드 때 vite.config.ts 가 이어 주는 설치 데이터(<설치 폴더>/public/data/live.json, 없으면 null)
declare module 'aegis:snapshot' {
  const snap: unknown;
  export default snap;
}
