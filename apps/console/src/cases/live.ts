// 설치 데이터(화면이 보는 데이터). 앱을 빌드할 때 <설치 폴더>/public/data/live.json(tools/build-live.mjs 가 만든 판)이 첫 판으로 들어가고(vite 의 aegis:snapshot),
// 사이트는 열린 뒤에도 /data/live.json 을 1분마다 다시 읽어 바뀌었으면 그 판으로 바꿔 끼운다(App.tsx). 설치 데이터가 없으면 제품 예시(GENY)를 보인다.
import snap from 'aegis:snapshot';
import { caseFromSnapshot, type LiveSnapshot } from '../adapters/xgenAdmin';
import { GENY } from './geny';

const EXAMPLE: LiveSnapshot = {
  readAt: '', source: '예시', basis: GENY.basis, desc: GENY.desc, objects: GENY.objects, links: GENY.links, menus: GENY.menus, types: GENY.types ?? [], changes: [],
};
export const LIVE_SNAPSHOT = (snap as LiveSnapshot | null) ?? EXAMPLE;
export const LIVE = caseFromSnapshot(LIVE_SNAPSHOT);
