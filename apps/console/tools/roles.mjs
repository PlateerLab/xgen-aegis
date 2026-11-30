// 화면 계약 요소 역할 중 「고르는 칸」(선택 · 필터 · 검색 · 입력). 이 칸이 부르는 GET 은 고를 거리를 읽는 것이라 화면 목록과 가른다.
// scan-screens(같은 GET 을 여러 요소가 부를 때 어느 역할로 둘지)와 build-live(화면 ↔ 원본 잇기)가 같이 쓴다
export const PICK_ROLES = new Set(['switch', 'checkbox', 'combobox', 'listbox', 'radio', 'radiogroup', 'textbox', 'spinbutton', 'searchbox']);
