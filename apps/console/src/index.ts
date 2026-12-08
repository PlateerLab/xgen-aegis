// 관제 화면을 다른 관리 콘솔에 붙이는 입구. 붙이는 곳은 setHost 로 이름 · 대화 · 관리 화면 · 선택 상자를 넘기고,
// 화면의 맨 바깥 요소에 ROOT_CLASS 를 달고 '@xgen-aegis/console/styles.css' 를 불러온다. 화면 없는 일은 '@xgen-aegis/console/engine'.
export * from './engine';
export { ROOT_CLASS, host, setHost, type ChatReply, type ChatTransport, type Host, type HostScreen, type HostScreenProps, type SelectProps } from './host';
export { buildOntology, scopeOntology, useOntology, type Ontology } from './useOntology';
export { ManageProvider, useManage } from './custom';
export { Dashboard } from './pages/Dashboard';
export { MapPage, type MapView } from './pages/MapPage';
export { ChatPanel, type ChatCommand, type ChatFocus, type ChatIntent } from './ui/ChatPanel';
export { HelpButton, TERMS } from './ui/Help';
export { LivePanel } from './ui/LivePanel';
export { ManageScreen, screenReqOf, type ScreenOpen, type ScreenReq } from './ui/ManageScreen';
export { Panel } from './ui/Panel';
export { agentsFor } from './model/lineage';
export { fieldsOf, opById, optionsFor, ownerOf } from './model/manage';
export { OT, fmtValue } from './model/schema';
