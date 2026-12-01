// 데이터 계층: 같은 그래프를 링크를 따라 위에서 아래로 펼친 여섯 가지 보기.
// 층마다 어떤 링크를 어느 방향으로 따라가는지만 정의하고, 내용은 사례 데이터에서 나온다.

import { LT } from './schema';
import type { Obj, World } from './world';

export interface Step {
  link: string;
  dir: 'out' | 'in';
  label?: string;
}

export interface TreeDef {
  id: string;
  label: string;
  desc: string;
  roots: (w: World) => Obj[];
  /** levels[d] = 깊이 d 의 항목에서 자식으로 따라갈 링크들 */
  levels: Step[][];
}

const AGENT_PARTS: Step[] = [
  { link: 'uses', dir: 'out', label: '사용 자산' },
  { link: 'callsTool', dir: 'out', label: '사용 도구' },
  { link: 'callsAgent', dir: 'out', label: '하위 에이전트' },
  { link: 'runsIn', dir: 'out', label: '실행 환경' },
  { link: 'storesIn', dir: 'out', label: '작업 공간' },
  { link: 'hasResource', dir: 'out', label: '자원' },
  { link: 'triggers', dir: 'in', label: '예약 작업' },
  { link: 'gatedBy', dir: 'out', label: '결재 대상 행위' },
  { link: 'appliesTo', dir: 'in', label: '적용 통제 정책' },
  { link: 'exceptionOn', dir: 'in', label: '워크플로 예외' },
  { link: 'recordedAs', dir: 'out', label: '결재 기록' },
  { link: 'assessedAs', dir: 'out', label: '위험도 평가' },
  { link: 'inspectedBy', dir: 'out', label: '점검' },
  { link: 'builtBy', dir: 'in', label: '만든 앱' },
  { link: 'exposes', dir: 'in', label: '외부 노출 경로' },
  { link: 'derivedFrom', dir: 'out', label: '원본' },
  { link: 'releasedAs', dir: 'out', label: '사본 기록' },
];

export const TREES: TreeDef[] = [
  {
    id: 'org', label: '조직 계층', desc: '부서 → 사용자 → 소유 에이전트 · DB 연결 → 사용 자산 · 도구 · 실행 환경',
    roots: (w) => w.ofType('Department'),
    levels: [
      [{ link: 'memberOf', dir: 'in', label: '소속 사용자' }],
      [{ link: 'owns', dir: 'out', label: '소유 에이전트 · DB 연결' }, { link: 'hasRole', dir: 'out', label: '역할' }],
      AGENT_PARTS.slice(0, 7),
    ],
  },
  {
    id: 'agent', label: '에이전트 구성', desc: '에이전트별 자산 · 도구 · 실행 환경 · 결재 · 통제 · 기록 · 앱 · 외부 노출 경로 · 사본',
    roots: (w) => w.ofType('Agent'),
    levels: [
      AGENT_PARTS,
      [
        { link: 'routesTo', dir: 'out', label: '결재선' },
        { link: 'runsIn', dir: 'out', label: '실행 환경' },
        { link: 'classifiedAs', dir: 'out', label: '데이터 분류' },
        { link: 'opens', dir: 'out', label: '여는 묶음' },
        { link: 'exceptionFor', dir: 'out', label: '예외 대상' },
      ],
    ],
  },
  {
    id: 'approval', label: '결재 계층', desc: '결재 대상 행위 → 결재선 → 양식 → 평가지, 결재 대상 Object',
    roots: (w) => w.ofType('ApprovalAction'),
    levels: [
      [{ link: 'routesTo', dir: 'out', label: '결재선' }, { link: 'gatedBy', dir: 'in', label: '결재 대상 Object' }, { link: 'configures', dir: 'in', label: '관련 설정' }],
      [{ link: 'approver', dir: 'out', label: '결재자' }, { link: 'usesForm', dir: 'out', label: '양식' }],
      [{ link: 'evaluates', dir: 'out', label: '평가지' }],
    ],
  },
  {
    id: 'permission', label: '권한 계층', desc: '역할 → 사용자 · 바꾸는 · 보는 관리 권한 · 허용 도구 묶음 · 열람 허용 데이터 분류 · 공유 자원, 워크플로 예외',
    roots: (w) => [...w.ofType('Role'), ...w.ofType('ToolException')],
    levels: [
      [
        { link: 'hasRole', dir: 'in', label: '역할 보유 사용자' },
        { link: 'mayChange', dir: 'out', label: '바꿀 수 있는 관리 권한' },
        { link: 'mayView', dir: 'out', label: '볼 수 있는 관리 권한' },
        { link: 'allows', dir: 'out', label: '허용 도구 묶음' },
        { link: 'grantedTo', dir: 'in', label: '열람 허용 데이터 분류' },
        { link: 'sharedWith', dir: 'in', label: '공유받은 에이전트 · DB 연결' },
        { link: 'approver', dir: 'in', label: '담당 결재선' },
        { link: 'exceptionFor', dir: 'out', label: '예외 대상' },
        { link: 'exceptionOn', dir: 'out', label: '예외 워크플로' },
        { link: 'opens', dir: 'out', label: '여는 묶음' },
      ],
    ],
  },
  {
    id: 'token', label: '토큰 관리', desc: '뎁스 → 토큰 한도 정책 · 설정 → 대상 · 모델 · 사용량',
    roots: (w) => w.ofType('TokenDepth').sort((a, b) => Number(a.props.level ?? 0) - Number(b.props.level ?? 0)),
    levels: [
      [{ link: 'atDepth', dir: 'in', label: '토큰 한도 정책' }, { link: 'configures', dir: 'in', label: '설정' }, { link: 'gatedBy', dir: 'out', label: '결재 대상 행위' }],
      [{ link: 'limits', dir: 'out', label: '한도 대상' }, { link: 'forModel', dir: 'out', label: '대상 모델' }, { link: 'logs', dir: 'out', label: '사용량' }],
      [{ link: 'usageOf', dir: 'out', label: '사용자' }],
    ],
  },
  {
    id: 'resource', label: '자원', desc: '자원 종류 → 결재 대상 행위 · 설정 · 다루는 도구 · 인증 키 · 기록',
    roots: (w) => w.ofType('ResourceKind'),
    levels: [
      [
        { link: 'gatedBy', dir: 'out', label: '결재 대상 행위' },
        { link: 'configures', dir: 'in', label: '설정' },
        { link: 'handles', dir: 'in', label: '다루는 도구' },
        { link: 'authenticates', dir: 'in', label: '인증 토큰 · 키' },
        { link: 'logs', dir: 'out', label: '기록' },
      ],
      [{ link: 'routesTo', dir: 'out', label: '결재선' }, { link: 'callsTool', dir: 'in', label: '사용 Geny' }],
    ],
  },
];

export interface TreeNode {
  key: string;
  obj: Obj;
  via?: string;
  depth: number;
  groups: { label: string; children: TreeNode[] }[];
}

export function buildTree(def: TreeDef, w: World): TreeNode[] {
  const make = (obj: Obj, depth: number, path: Set<string>, key: string, via?: string): TreeNode => {
    const steps = def.levels[depth] ?? [];
    const groups = steps
      .map((s) => {
        const targets = s.dir === 'out' ? w.out(obj.id, s.link) : w.in(obj.id, s.link);
        const uniq = [...new Map(targets.map((t) => [t.id, t])).values()].filter((t) => !path.has(t.id));
        return {
          label: s.label ?? LT[s.link]?.label ?? s.link,
          children: uniq.map((t) => make(t, depth + 1, new Set([...path, t.id]), `${key}/${s.link}:${t.id}`, s.label)),
        };
      })
      .filter((g) => g.children.length);
    return { key, obj, via, depth, groups };
  };
  return def.roots(w).map((r) => make(r, 0, new Set([r.id]), r.id));
}

export function countNodes(nodes: TreeNode[]): number {
  return nodes.reduce((s, n) => s + 1 + countNodes(n.groups.flatMap((g) => g.children)), 0);
}
