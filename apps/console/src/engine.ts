// 화면 없이 쓰는 입구: 관리 API 수집 · 판 만들기 · 검색 그래프 · 어댑터 · 규칙. React 와 CSS 를 끌어오지 않아 Web Worker · 서버에서도 쓴다.
export { caseFromSnapshot, fromAdminApis, diffSnapshots, type AdaptOptions, type AdminRaw, type LiveSnapshot } from './adapters/xgenAdmin';
export { LIVE, putLive } from './cases/live';
export { activityCarry, collect, CollectError, type ActivityCarry, type CollectOptions, type Get, type ScreenApi, type ScreenContract, type ScreensDoc } from './live/collect';
export { buildSnapshot, type BuildInput, type BuildResult } from './live/build';
export { exportSearch, type SearchGraph } from './live/exportSearch';
export { evaluate, judge, type Finding, type Unjudged } from './model/rules';
export { World, type CaseData, type Link, type Obj } from './model/world';
