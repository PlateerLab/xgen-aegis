// 설치 데이터(화면이 보는 판): 이 화면이 지금 보는 판 하나. 판을 받아 오는 쪽이 putLive 로 바꿔 끼운다.
// 공개 사이트는 data/live.json 을 받아 오고(site/data.ts), 제품 안에 붙인 화면은 관리자 세션으로 읽어 만든 판을 넣는다.
import { caseFromSnapshot, type LiveSnapshot } from '../adapters/xgenAdmin';
import type { CaseData } from '../model/world';

/** 지금 화면이 보는 판과 그 판으로 만든 데이터(putLive 가 채운다) */
export const LIVE = {} as { snap: LiveSnapshot; data: CaseData };

/** 판을 바꿔 끼운다(종류 · 조작 · 설정 이름표를 함께 등록한다) */
export function putLive(s: LiveSnapshot): void {
  LIVE.snap = s;
  LIVE.data = caseFromSnapshot(s);
}
