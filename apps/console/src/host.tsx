// 붙인 곳: 이 화면을 공개 사이트로 띄우는지, 다른 제품의 관리 화면 안에 붙였는지에 따라 달라지는 것만 여기 모은다.
// 화면 · 엔진은 이 값만 보고 갈린다. 공개 사이트는 main.tsx 가, 제품은 제품 쪽 진입 화면이 setHost 로 정한다.
import type { ComponentType, RefObject } from 'react';
import type { Ontology } from './useOntology';
import type { ScreenReq } from './ui/ManageScreen';

/** 대화 서버의 답. null 은 대화 서버가 없거나 아직 쓸 수 없는 경우 */
export type ChatReply = { ok: true; data: unknown } | { ok: false; message: string };

/** 대화 서버로 가는 길: 도구 호출 답(ask)과 모델 없이 찾기(search) */
export interface ChatTransport {
  ask: (body: Record<string, unknown>) => Promise<ChatReply | null>;
  /** scope: 담당자 관점으로 보는 중이면 그 범위의 항목 id */
  search: (q: string, scope?: string[]) => Promise<unknown | null>;
}

/** 제품의 실제 관리 화면을 이 화면 안에 띄우는 부품 */
export interface HostScreenProps {
  ont: Ontology;
  req: ScreenReq;
  /** 창이 차지할 자리 */
  anchor: RefObject<HTMLElement | null>;
  /** 이 화면이 전체 화면(문서 위 겹)일 때 그 겹 위에 띄운다 */
  over?: boolean;
  onClose: () => void;
  onPick: (id: string) => void;
}
export interface HostScreen {
  /** 그 화면 주소의 관리 화면을 띄울 수 있는가(이 판에 그 화면이 있고 지금 사용자가 열 수 있는가) */
  has: (route?: string) => boolean;
  Render: ComponentType<HostScreenProps>;
}

export interface SelectProps {
  uiId?: string;
  size?: 'sm';
  ariaLabel: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}

export interface Host {
  /** 이 화면의 이름(대화창 머리 · 읽기 도구 이름) */
  name: string;
  /** 제품에 관리 화면이 없는 종류를 이 화면이 직접 보일 때 메뉴 경로의 앞 마디 */
  self: string;
  /** 조작 · 결재 · 제안의 길. local: 이 화면 안의 모의 변경(제품에 보내지 않는다), product: 그 일을 하는 제품 관리 화면을 연다 */
  actions: 'local' | 'product';
  /** 대화 서버. 없으면 화면 규칙 계산만 쓴다 */
  chat: ChatTransport | null;
  /** 제품의 실제 관리 화면. 없으면 이 화면의 목록 창(ManageScreen)을 띄운다 */
  screen: HostScreen | null;
  /** 띄우는 창(메뉴 · 대화 상자)을 붙일 자리 */
  portalRoot: () => HTMLElement;
  /** 고르기 상자 */
  Select: ComponentType<SelectProps>;
  /** 관리 화면 머리의 「제품에서 열기」가 여는 제품 주소(없으면 화면 주소만 적는다) */
  productBase?: string;
}

/** 이 화면의 스타일이 닿는 맨 바깥 틀의 클래스. 붙이는 쪽은 화면을 이 클래스를 단 요소 안에 둔다 */
export const ROOT_CLASS = 'ops-intel-console';

function NativeSelect({ uiId, ariaLabel, value, onChange, options }: SelectProps) {
  return (
    <select data-ui-id={uiId} aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

let HOST: Host = {
  name: '관제',
  self: '운영 인텔리전스',
  actions: 'local',
  chat: null,
  screen: null,
  portalRoot: () => document.querySelector<HTMLElement>(`.${ROOT_CLASS}`) ?? document.body,
  Select: NativeSelect,
};

/** 붙인 곳을 정한다(화면을 그리기 전에 한 번) */
export function setHost(h: Partial<Host>): void {
  HOST = { ...HOST, ...h };
}

export const host = (): Host => HOST;
