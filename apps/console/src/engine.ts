// 화면 없이 쓰는 입구: 관리 API 수집 · 판 만들기 · 검색 그래프 · 어댑터 · 규칙 · 질문 엔진. React 와 CSS 를 끌어오지 않아 Web Worker · 서버 · 시험에서도 쓴다.
export { caseFromSnapshot, fromAdminApis, diffSnapshots, type AdaptOptions, type AdminRaw, type LiveSnapshot } from './adapters/xgenAdmin';
export { LIVE, putLive } from './cases/live';
export { activityCarry, collect, CollectError, type ActivityCarry, type CollectOptions, type Get, type ScreenApi, type ScreenContract, type ScreensDoc } from './live/collect';
export { companyDomainsOf } from './live/collectInfra';
export { buildSnapshot, type BuildInput, type BuildResult, type HostFacts } from './live/build';
export { PROMPT_FIELDS, systemPrompt } from './live/prompt';
export { exportSearch, type SearchGraph } from './live/exportSearch';
export { MODEL, buildOntology, scopeOntology, type Ontology } from './ontology';
export { RULES, basisNoteOf, evaluate, itemBasisNote, judge, partialNoteOf, type Finding, type Unjudged } from './model/rules';
export { GROUPS, LT, OBJECT_TYPES, OT, fmtValue } from './model/schema';
export { ask, examples, searchObjects, type Answer } from './model/search';
export { roleLayer, rolesOf, type RoleLayer } from './model/roleLayer';
export { World, type CaseData, type Link, type Obj } from './model/world';
