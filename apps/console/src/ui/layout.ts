// 열 배치: 열은 오브젝트 타입의 그룹이 정하고(사용자 · 조직 → 에이전트 → 도구 · 자원, 데이터 · 모델 → 통제 → 로그),
// 열 안의 순서는 타입 묶음을 지키면서 이웃의 평균 높이(무게중심)로 몇 번 정렬한다. 한 번 자리 잡으면 움직이지 않는다.

import { OBJECT_TYPES, OT } from '../model/schema';

export interface LNode { id: string; type: string; w: number; h: number }
export interface LLink { from: string; to: string }
export interface Placed { x: number; y: number; col: number }

const COL_GAP = 96;
const ROW_GAP = 8;
const BLOCK_GAP = 18;

/** 열 이름. 통제는 결재 대상 행위 → 결재선 · 양식 → 정책 · 설정 세 열로 펼쳐 세로 길이를 줄인다. */
export const COL_LABELS = ['사용자 · 조직', '에이전트', '데이터 · 모델', '도구 · 자원', '결재 대상 행위', '결재선 · 양식', '정책 · 설정 · 예외', '로그'];

const COL_BY_TYPE: Record<string, number> = {
  ApprovalAction: 4,
  ApprovalLine: 5,
  ApprovalForm: 5,
  EvaluationForm: 5,
  ControlPolicy: 6,
  ToolException: 6,
  Setting: 6,
};
const COL_BY_GROUP: Record<string, number> = { subject: 0, agent: 1, asset: 2, means: 3, control: 6, evidence: 7 };

export function colOf(type: string) {
  return COL_BY_TYPE[type] ?? COL_BY_GROUP[OT[type]?.group ?? 'subject'] ?? 0;
}

export function layout(nodes: LNode[], links: LLink[]): { pos: Map<string, Placed>; colX: number[]; colW: number[]; height: number } {
  const cols = new Map<number, LNode[]>();
  nodes.forEach((n) => {
    const c = colOf(n.type);
    if (!cols.has(c)) cols.set(c, []);
    cols.get(c)!.push(n);
  });
  const typeOrder = new Map(OBJECT_TYPES.map((t, i) => [t.id, i]));
  const nbrs = new Map<string, string[]>();
  links.forEach((l) => {
    if (!nbrs.has(l.from)) nbrs.set(l.from, []);
    if (!nbrs.has(l.to)) nbrs.set(l.to, []);
    nbrs.get(l.from)!.push(l.to);
    nbrs.get(l.to)!.push(l.from);
  });

  const colIdx = [...cols.keys()].sort((a, b) => a - b);
  const y = new Map<string, number>();
  const place = () => {
    colIdx.forEach((c) => {
      const list = cols.get(c)!;
      const total = list.reduce((s, n) => s + n.h + ROW_GAP, 0) + BLOCK_GAP * new Set(list.map((n) => n.type)).size;
      let cur = -total / 2;
      let prevType = '';
      list.forEach((n) => {
        if (n.type !== prevType && prevType) cur += BLOCK_GAP;
        prevType = n.type;
        y.set(n.id, cur + n.h / 2);
        cur += n.h + ROW_GAP;
      });
    });
  };
  // 처음 순서: 타입 순서 → 이름
  colIdx.forEach((c) => cols.get(c)!.sort((a, b) => (typeOrder.get(a.type)! - typeOrder.get(b.type)!) || a.id.localeCompare(b.id)));
  place();
  for (let it = 0; it < 6; it++) {
    colIdx.forEach((c) => {
      const list = cols.get(c)!;
      const bary = (n: LNode) => {
        const ns = (nbrs.get(n.id) ?? []).filter((m) => y.has(m) && colOf(nodes.find((x) => x.id === m)?.type ?? '') !== c);
        return ns.length ? ns.reduce((s, m) => s + y.get(m)!, 0) / ns.length : y.get(n.id)!;
      };
      const b = new Map(list.map((n) => [n.id, bary(n)]));
      list.sort((p, q) => (typeOrder.get(p.type)! - typeOrder.get(q.type)!) || (b.get(p.id)! - b.get(q.id)!));
    });
    place();
  }

  const colW: number[] = [];
  const colX: number[] = [];
  let x = 0;
  const maxCol = Math.max(...colIdx, 0);
  for (let c = 0; c <= maxCol; c++) {
    const list = cols.get(c) ?? [];
    const w = list.length ? Math.max(...list.map((n) => n.w)) : 0;
    colW[c] = w;
    colX[c] = x;
    x += w + (w ? COL_GAP : 0);
  }
  const pos = new Map<string, Placed>();
  let minY = Infinity;
  let maxY = -Infinity;
  nodes.forEach((n) => {
    const c = colOf(n.type);
    const yy = y.get(n.id)!;
    pos.set(n.id, { x: colX[c] + (colW[c] - n.w) / 2, y: yy - n.h / 2, col: c });
    minY = Math.min(minY, yy - n.h / 2);
    maxY = Math.max(maxY, yy + n.h / 2);
  });
  return { pos, colX, colW, height: maxY - minY };
}

const isWide = (ch: string) => /[ᄀ-ᇿ㄰-㆏가-힯一-鿿]/.test(ch);
export const textWidth = (s: string, px = 12.5) => [...s].reduce((w, ch) => w + (isWide(ch) ? px : px * 0.58), 0);
