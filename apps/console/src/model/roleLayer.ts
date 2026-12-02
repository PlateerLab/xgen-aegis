// 역할 층: 역할 하나가 그래프에서 보고 · 바꾸고 · 다루는 범위. 제품의 권한 계산을 그래프의 링크로 따라 한다(설치가 알려 준 것만 쓴다).
//   메뉴        그 역할의 조회 · 변경 권한(관리 권한)이 가리키는 제품 메뉴
//   바꾸는 통제  변경 권한이 바꾸는 통제(governs)
//   보기만      조회 권한만 있는 권한이 다루는 통제(바꾸는 통제는 뺀다)
//   범위 사람    구성원과 이 역할이 감독하는 역할(한 단계)의 구성원. 제품은 감독 범위를 바로 아래 한 단계로 본다
//   범위 에이전트 범위 사람이 가진 에이전트와 이 역할에 공유된 에이전트
//   허용        도구 묶음(allows) · 모델(allowsModel) · 데이터 분류(grantedTo) · 토큰 한도 정책(limits)
// 역할 하나만 본다: 사람마다 따로 준 · 막은 권한과 슈퍼유저는 사람 항목에서 본다
import type { Finding } from './rules';
import type { Obj, World } from './world';

export interface RoleLayer {
  role: Obj;
  members: Obj[];
  supervises: Obj[];
  supervisedBy: Obj[];
  rightsChange: Obj[];
  rightsView: Obj[];
  menus: string[];
  canChange: Obj[];
  viewOnly: Obj[];
  scopePeople: Obj[];
  agents: Obj[];
  bundles: Obj[];
  models: Obj[];
  dataCategories: Obj[];
  quotas: Obj[];
  /** 층에 든 항목 전부(역할 자신 포함): 그래프에서 이 층만 드러낼 때 */
  ids: Set<string>;
  /** 층의 항목에 걸린 통제 공백 */
  gaps: Finding[];
}

const uniq = (xs: Obj[]) => [...new Map(xs.map((x) => [x.id, x])).values()];

export function roleLayer(w: World, roleId: string, findings: Finding[] = []): RoleLayer | null {
  const role = w.get(roleId);
  if (!role || role.type !== 'Role') return null;
  const members = w.in(roleId, 'hasRole').filter((x) => x.type === 'Person');
  const supervises = w.out(roleId, 'supervises').filter((x) => x.type === 'Role');
  const supervisedBy = w.in(roleId, 'supervises').filter((x) => x.type === 'Role');
  const rightsChange = w.out(roleId, 'mayChange');
  const changeIds = new Set(rightsChange.map((x) => x.id));
  const rightsView = w.out(roleId, 'mayView').filter((x) => !changeIds.has(x.id));
  const menus = [...new Set([...rightsChange, ...rightsView].map((r) => String(r.props.menu ?? '')).filter(Boolean))].sort();
  const canChange = uniq(rightsChange.flatMap((r) => w.out(r.id, 'governs')));
  const canIds = new Set(canChange.map((x) => x.id));
  const viewOnly = uniq(rightsView.flatMap((r) => w.out(r.id, 'governs'))).filter((x) => !canIds.has(x.id));
  const scopePeople = uniq([...members, ...supervises.flatMap((r) => w.in(r.id, 'hasRole').filter((x) => x.type === 'Person'))]);
  const agents = uniq([
    ...scopePeople.flatMap((p) => w.out(p.id, 'owns').filter((x) => x.type === 'Agent')),
    ...w.in(roleId, 'sharedWith').filter((x) => x.type === 'Agent'),
  ]);
  const bundles = w.out(roleId, 'allows');
  const models = w.out(roleId, 'allowsModel');
  const dataCategories = w.in(roleId, 'grantedTo');
  const quotas = w.in(roleId, 'limits');
  const ids = new Set<string>([roleId, ...[members, supervises, supervisedBy, rightsChange, rightsView, canChange, viewOnly, scopePeople, agents, bundles, models, dataCategories, quotas].flat().map((x) => x.id)]);
  const gaps = findings.filter((f) => f.affected.some((a) => ids.has(a)) || (f.anchor && ids.has(f.anchor)));
  return { role, members, supervises, supervisedBy, rightsChange, rightsView, menus, canChange, viewOnly, scopePeople, agents, bundles, models, dataCategories, quotas, ids, gaps };
}

/** 그래프의 역할 전부(구성원 수 · 이름 순) */
export const rolesOf = (w: World) => w.ofType('Role').slice().sort((a, b) => w.in(b.id, 'hasRole').length - w.in(a.id, 'hasRole').length || a.title.localeCompare(b.title, 'ko'));
