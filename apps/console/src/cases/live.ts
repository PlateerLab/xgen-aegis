// 설치 데이터(화면이 보는 데이터): 사이트의 data/live.json(tools/build-live.mjs 가 만든 판). 앱이 뜰 때 한 번 받고(main.tsx),
// 열린 뒤에는 작은 판 정보(data/live-meta.json)만 1분마다 보고 판이 바뀌었을 때만 다시 받는다(App.tsx). 받지 못하면 제품 예시(GENY)를 보인다.
// 빌드에는 데이터가 들어가지 않는다: 같은 빌드를 어느 설치의 데이터 옆에 두어도 그 설치를 보인다.
import { caseFromSnapshot, type LiveSnapshot } from '../adapters/xgenAdmin';
import type { CaseData } from '../model/world';
import { GENY } from './geny';

const EXAMPLE: LiveSnapshot = {
  readAt: '', source: '예시', basis: GENY.basis, desc: GENY.desc, objects: GENY.objects, links: GENY.links, menus: GENY.menus, types: GENY.types ?? [], changes: [],
};
const DATA = `${import.meta.env.BASE_URL}data/`;

/** 지금 화면이 보는 판과 그 판으로 만든 데이터(putLive 가 채운다) */
export const LIVE = {} as { snap: LiveSnapshot; data: CaseData };

/** 판을 바꿔 끼운다. 판이 없으면 제품 예시 */
export function putLive(s: LiveSnapshot | null): void {
  LIVE.snap = s ?? EXAMPLE;
  LIVE.data = caseFromSnapshot(LIVE.snap);
}

async function getJson<T>(name: string, cache: RequestCache): Promise<T | null> {
  try {
    const r = await fetch(DATA + name, { cache });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

/** 판 정보(바뀐 시각 · 확인한 시각). 이 파일이 없는 사이트면 null */
export const fetchLiveMeta = () => getJson<Pick<LiveSnapshot, 'readAt' | 'checkedAt'>>('live-meta.json', 'no-store');

/** 설치 데이터 전체와 그 판을 확인한 시각(판 정보에만 있다). 서버가 판이 같다고 하면(304) 브라우저에 있는 사본을 쓴다 */
export async function fetchLive(): Promise<LiveSnapshot | null> {
  const [s, m] = await Promise.all([getJson<LiveSnapshot>('live.json', 'no-cache'), fetchLiveMeta()]);
  return s && m?.readAt === s.readAt ? { ...s, checkedAt: m.checkedAt } : s;
}
