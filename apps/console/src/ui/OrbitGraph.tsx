// 전체 그래프: 설치 전체를 우주 공간의 궤도로 그린다(캔버스 2D + 직접 계산한 원근 투영, 추가 라이브러리 없음).
// 가운데는 통제(결재 · 정책 · 설정) 핵이고, 그 둘레를 에이전트, 도구 · 자원, 데이터 · 모델, 사용자 · 조직, 로그 그룹이 기울기가 다른 궤도로 돈다.
// 항목의 궤도 위 자리는 데이터로 정해진 고정 값이다(물리 시뮬레이션 없음). 움직이는 것은 궤도의 공전, 연결선을 따라
// 이동하는 빛, 시점이다. 항목에 올리면 공전이 느려지고, 고르면 그 항목이 앞 가운데로 오도록 시점이 이동한다.

import { useEffect, useMemo, useRef, useState } from 'react';
import { OT, type Group } from '../model/schema';
import { GROUP_LABEL, type VLink, type VNode } from './graphData';
import './orbit.css';

export interface OrbitProps {
  nodes: VNode[];
  links: VLink[];
  selected: string | null;
  focus: Set<string> | null;
  focusLinks: Set<string> | null;
  onSelect: (id: string | null) => void;
  /** 방금 동기화로 추가 · 변경된 항목(잠시 빛나게). at 은 performance.now() 기준 */
  flash?: { ids: Set<string>; at: number } | null;
  /** 대화 답의 근거 항목: 차례대로 1 · 2 … 번호를 찍는다(답 카드의 번호와 같다) */
  marks?: string[] | null;
}

type P3 = [number, number, number];
// 동기화로 바뀐 항목을 빛나게 두는 시간과 색
const FLASH_MS = 9000;
const FLASH = '#7cf0c0';
const FOCUS_EDGE_MAX = 80;
// 답의 근거 번호 색(답 카드의 번호와 같은 색)
const MARK = '#fbbf24';

// 어두운 배경에서 읽히는 그룹 색(화면 다른 곳의 그룹 색을 밝게 한 값)
const COLOR: Record<Group, string> = { subject: '#a78bfa', agent: '#60a5fa', means: '#2dd4bf', asset: '#fbbf24', control: '#fb7185', evidence: '#a3b1c6', infra: '#34d399' };
// 궤도: 가운데(통제)에서 가까운 순. 반지름 · 기울기 · 승교점 · 공전 주기(초) · 띠 두께
const RINGS: { g: Group; r: number; incl: number; node: number; period: number; band: number }[] = [
  { g: 'agent', r: 185, incl: 0.2, node: 0.3, period: 44, band: 12 },
  { g: 'means', r: 255, incl: -0.32, node: 1.4, period: 62, band: 14 },
  { g: 'asset', r: 325, incl: 0.42, node: 2.6, period: 84, band: 16 },
  { g: 'infra', r: 395, incl: -0.3, node: 3.3, period: 98, band: 16 },
  { g: 'subject', r: 465, incl: -0.16, node: 4.0, period: 112, band: 24 },
  { g: 'evidence', r: 545, incl: 0.28, node: 5.1, period: 148, band: 28 },
];
// 화면 맞춤 기준: 가장 바깥 궤도의 반지름
const OUTER_R = Math.max(...RINGS.map((r) => r.r));
const CORE_R = 64;
const SHELL_R = 96;
const FOCAL = 2000;
const GAP = '#ff6b6b';
// 부하 상한: 옅은 연결선 수, 초당 그리는 장 수, 캔버스 화소 수
const WEB_MAX = 420;
const FRAME_MS = 1000 / 24;
const PIXEL_BUDGET = 3_200_000;
// 이 반지름(화면 화소)보다 작은 항목은 빛 번짐을 그리지 않는다
const GLOW_MIN_R = 2.3;
const FONT = "'Pretendard Variable', Pretendard, sans-serif";

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 10000) / 10000; };
const rotX = (p: P3, a: number): P3 => { const c = Math.cos(a), s = Math.sin(a); return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c]; };
const rotY = (p: P3, a: number): P3 => { const c = Math.cos(a), s = Math.sin(a); return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c]; };

/** 핵을 감싸는 격자 구(정이십면체를 한 번 나눈 것). */
function icosphere(): { v: P3[]; e: [number, number][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  const norm = (p: P3): P3 => { const l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l]; };
  const v: P3[] = ([[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]] as P3[]).map(norm);
  const f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const mid = new Map<string, number>();
  const m = (a: number, b: number) => {
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!mid.has(k)) { mid.set(k, v.length); v.push(norm([(v[a][0] + v[b][0]) / 2, (v[a][1] + v[b][1]) / 2, (v[a][2] + v[b][2]) / 2])); }
    return mid.get(k)!;
  };
  const edges = new Set<string>();
  const add = (a: number, b: number) => edges.add(a < b ? `${a}|${b}` : `${b}|${a}`);
  f.forEach(([a, b, c]) => {
    const ab = m(a, b), bc = m(b, c), ca = m(c, a);
    [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]].forEach(([x, y, z]) => { add(x, y); add(y, z); add(z, x); });
  });
  return { v, e: [...edges].map((k) => k.split('|').map(Number) as [number, number]) };
}
const SHELL = icosphere();

/** 색마다 한 번 그려 두는 빛 번짐(매 프레임 그림자 효과를 쓰지 않으려고). */
const sprites = new Map<string, HTMLCanvasElement>();
function glow(color: string): HTMLCanvasElement {
  let c = sprites.get(color);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, color);
    grad.addColorStop(0.25, color + 'cc');
    grad.addColorStop(0.6, color + '33');
    grad.addColorStop(1, color + '00');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    sprites.set(color, c);
  }
  return c;
}

// hist: 쌓이는 기록(스키마 history: 활동 기록). 평소에는 그리지 않고 강조 범위(고른 항목 · 이웃 · 대화의 답)에 들 때만 그린다
interface Body { n: VNode; ring: number; a: number; r: number; y: number; base: P3; size: number; hist: boolean }

export default function OrbitGraph({ nodes, links, selected, focus, focusLinks, onSelect, flash = null, marks = null }: OrbitProps) {
  // 시점 · 확대 · 공전 위치: 새 데이터로 장면을 다시 만들어도 이어 간다(처음 한 번만 멀리서 다가온다)
  const view = useRef({ cam: { yaw: 0.6, pitch: 0.46, zoom: 0.45 }, userZoom: 1, t: 0 });
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [hoverLabel, setHoverLabel] = useState<string | null>(null);
  // 지나온 경로: 이어진 항목을 차례로 고르면 쌓이고, 이어지지 않은 항목을 고르면 새로 시작한다
  const [trail, setTrail] = useState<string[]>([]);
  useEffect(() => {
    setTrail((t) => {
      if (!selected) return [];
      const at = t.indexOf(selected);
      if (at >= 0) return t.slice(0, at + 1);
      const last = t[t.length - 1];
      const joined = !!last && links.some((l) => (l.source === last && l.target === selected) || (l.target === last && l.source === selected));
      return joined ? [...t, selected].slice(-6) : [selected];
    });
  }, [selected, links]);
  const live = useRef({ selected, focus, focusLinks, playing, flash, marks });
  live.current = { selected, focus, focusLinks, playing, flash, marks };

  // 자리: 통제는 핵의 구면, 나머지는 그룹별 궤도 띠. 같은 타입끼리 이웃하게 정렬한다
  const scene = useMemo(() => {
    const bodies: Body[] = [];
    const by = new Map<Group, VNode[]>();
    nodes.forEach((n) => { if (!by.has(n.group)) by.set(n.group, []); by.get(n.group)!.push(n); });
    by.forEach((xs) => xs.sort((a, b) => a.type.localeCompare(b.type) || a.label.localeCompare(b.label, 'ko')));
    const core = by.get('control') ?? [];
    core.forEach((n, i) => {
      const k = (i + 0.5) / core.length;
      const phi = Math.acos(1 - 2 * k);
      const th = Math.PI * (1 + Math.sqrt(5)) * i;
      bodies.push({ n, ring: -1, a: 0, r: 0, y: 0, base: [CORE_R * Math.cos(th) * Math.sin(phi), CORE_R * Math.cos(phi), CORE_R * Math.sin(th) * Math.sin(phi)], size: 2.6 + Math.min(2.4, n.degree * 0.05), hist: false });
    });
    RINGS.forEach((ring, ri) => {
      const all = by.get(ring.g) ?? [];
      // 쌓이는 기록은 따로 고리 전체에 고르게 놓는다(다른 항목의 자리 간격은 기록이 없을 때와 같다)
      const hist = (n: VNode) => !!OT[n.type]?.history;
      [all.filter((n) => !hist(n)), all.filter(hist)].forEach((xs, h) => xs.forEach((n, i) => {
        const a = ((i + h * 0.5) / Math.max(1, xs.length)) * Math.PI * 2;
        bodies.push({ n, ring: ri, a, r: ring.r + (hash(n.id) - 0.5) * 2 * ring.band, y: (hash(n.id + 'y') - 0.5) * ring.band, base: [0, 0, 0], size: n.agent ? 3.6 : 2.1 + Math.min(1.8, n.degree * 0.12), hist: h === 1 });
      }));
    });
    const index = new Map(bodies.map((b, i) => [b.n.id, i]));
    // 통제 공백이 많이 걸린 항목 몇 개만 고리가 뛴다(전부 뛰면 화면이 붉게 덮인다)
    const hot = new Set([...bodies].filter((b) => b.n.flagged > 0).sort((a, b) => b.n.flagged - a.n.flagged).slice(0, 14).map((b) => b.n.id));
    const edges = links.filter((l) => index.has(l.source) && index.has(l.target)).map((l) => ({ l, s: index.get(l.source)!, t: index.get(l.target)! }));
    const near = new Map<number, number[]>();
    edges.forEach((e, i) => { if (!near.has(e.s)) near.set(e.s, []); if (!near.has(e.t)) near.set(e.t, []); near.get(e.s)!.push(i); near.get(e.t)!.push(i); });
    // 배경 별과 궤도 먼지(자리는 고정, 반짝임 · 공전만)
    const stars = Array.from({ length: 320 }, (_, i) => { const u = hash('s' + i), v = hash('t' + i); const th = u * Math.PI * 2, ph = Math.acos(2 * v - 1); return { p: [1500 * Math.sin(ph) * Math.cos(th), 1500 * Math.cos(ph), 1500 * Math.sin(ph) * Math.sin(th)] as P3, tw: hash('w' + i) * 6.28, s: 0.5 + hash('z' + i) * 1.2 }; });
    const dust = RINGS.flatMap((ring, ri) => Array.from({ length: 46 }, (_, i) => ({ ring: ri, a: hash(`d${ri}-${i}`) * Math.PI * 2, r: ring.r + (hash(`e${ri}-${i}`) - 0.5) * 2.4 * ring.band, y: (hash(`f${ri}-${i}`) - 0.5) * ring.band * 1.4 })));
    // 평소에 깔리는 옅은 연결선은 표본만 그린다(전부 그리면 선 긋는 일이 프레임의 대부분을 차지한다). 실제 연결은 올리거나 고르면 전부 보인다
    const plain = edges.map((e, i) => (e.l.quiet || e.l.group === 'gap' || bodies[e.s].hist || bodies[e.t].hist ? -1 : i)).filter((i) => i >= 0);
    const webStep = Math.max(1, Math.ceil(plain.length / WEB_MAX));
    const web = plain.filter((_, i) => i % webStep === 0);
    return { bodies, index, edges, near, stars, dust, hot, web };
  }, [nodes, links]);

  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const ctx = cv.getContext('2d')!;
    let W = 0, H = 0, raf = 0, last = performance.now(), t = view.current.t;
    // 처음에는 멀리서 다가오며 시작한다. userZoom 은 사용자가 휠로 정한 배율. 둘 다 장면을 다시 만들어도 남는다
    const cam = view.current.cam;
    let userZoom = view.current.userZoom;
    let speed = 1;
    // 연결선을 따라 이동하는 빛: 어느 연결에서 언제 출발했는지만 기억한다
    const pulses: { e: number; t0: number; dur: number }[] = [];
    const flow = scene.edges.map((e, i) => (e.l.quiet || scene.bodies[e.s].hist || scene.bodies[e.t].hist ? -1 : i)).filter((i) => i >= 0);
    let spawn = 0;
    const wx = new Float32Array(scene.bodies.length), wz = new Float32Array(scene.bodies.length);
    const sx = new Float32Array(scene.bodies.length), sy = new Float32Array(scene.bodies.length), sz = new Float32Array(scene.bodies.length), sk = new Float32Array(scene.bodies.length);
    // 이번 장에 그린 항목(가린 기록은 올리거나 누를 수 없다)
    const drawn = new Uint8Array(scene.bodies.length);
    let hover = -1;
    let drag: { x: number; y: number; moved: boolean } | null = null;

    const resize = () => {
      const r = el.getBoundingClientRect();
      W = r.width; H = r.height;
      // 화면 배율대로 그린다(최대 2, 화면 화소보다 거칠게는 그리지 않는다). 아주 큰 화면만 전체 화소 수 상한으로 줄인다
      const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1, Math.sqrt(PIXEL_BUDGET / Math.max(1, W * H))));
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      cv.style.width = `${W}px`; cv.style.height = `${H}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    const project = (p: P3): [number, number, number, number] => {
      const q = rotX(rotY(p, cam.yaw), cam.pitch);
      const k = FOCAL / (FOCAL + q[2]);
      // 궤도는 위에서 비스듬히 봐 가로로 긴 타원이라, 가로 · 세로 중 먼저 차는 쪽에 맞춘다
      const fit = Math.min(W / (OUTER_R * 2.45), H / (OUTER_R * 1.47)) * cam.zoom;
      return [W / 2 + q[0] * k * fit, H / 2 + q[1] * k * fit, q[2], k * fit];
    };
    const ringPoint = (ri: number, a: number, r: number, y: number): P3 => {
      const ring = RINGS[ri];
      return rotY(rotX([r * Math.cos(a), y, r * Math.sin(a)], ring.incl), ring.node);
    };

    let tick = 0;
    let order: number[] = [];
    let still = '';
    let stillFocus: unknown = null;
    let stillLinks: unknown = null;
    // 강조 범위 안의 연결(답 항목끼리). 강조가 바뀔 때만 다시 센다
    let focusSeen: Set<string> | null = null;
    let focusEdges: number[] = [];
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      // 초당 24장만 그린다(천천히 도는 장면이라 차이가 거의 없고, 그리는 장 수가 곧 부하다)
      if (now - last < FRAME_MS - 4) return;
      const dt = Math.min(80, now - last);
      last = now;
      tick += 1;
      const { selected: sel, focus: fc, focusLinks: fl, playing: play, flash: fx, marks: mk } = live.current;
      const flashing = !!fx && now - fx.at < FLASH_MS;
      const selIdx = sel ? scene.index.get(sel) ?? -1 : -1;
      // 일시 정지 중에는 바뀐 것이 없으면 다시 그리지 않는다
      const sig = `${hover}|${selIdx}|${cam.yaw.toFixed(4)}|${cam.pitch.toFixed(4)}|${cam.zoom.toFixed(3)}|${userZoom}|${W}x${H}|${!!drag}`;
      if (!play && !flashing && speed < 0.002 && sig === still && fc === stillFocus && fl === stillLinks) return;
      still = sig; stillFocus = fc; stillLinks = fl;
      if (fc !== focusSeen) {
        focusSeen = fc;
        focusEdges = [];
        // 강조 항목이 많으면(통제 공백 전체 등) 연결선은 그리지 않고 항목만 밝힌다
        if (fc && fc.size <= FOCUS_EDGE_MAX) scene.edges.forEach((e, i) => { if (fc.has(scene.bodies[e.s].n.id) && fc.has(scene.bodies[e.t].n.id)) focusEdges.push(i); });
      }
      // 공전 속도: 평소 1, 항목에 올리면 천천히(누를 수 있게), 고르면 더 천천히, 끄는 중 · 일시 정지는 멈춤. 값은 부드럽게 바뀐다
      const want = !play || drag ? 0 : selIdx >= 0 ? 0.18 : hover >= 0 ? 0.12 : 1;
      speed += (want - speed) * Math.min(1, dt / 260);
      t += (dt / 1000) * speed;
      view.current.t = t;
      if (selIdx < 0 && !drag) cam.yaw += dt * 0.00009 * speed;
      cam.zoom += ((selIdx >= 0 ? Math.max(userZoom, 1.5) : userZoom) - cam.zoom) * Math.min(1, dt / 420);

      // 배경은 .orbit 의 CSS 그라디언트다. 캔버스는 지우기만 한다(매 프레임 화면 전체를 칠하지 않는다)
      ctx.clearRect(0, 0, W, H);
      scene.stars.forEach((s) => {
        const [x, y, z] = project(s.p);
        if (z < -FOCAL * 0.9) return;
        ctx.globalAlpha = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(now / 900 + s.tw));
        ctx.fillStyle = '#dbe6ff';
        ctx.fillRect(x, y, s.s, s.s);
      });
      ctx.globalAlpha = 1;

      // 강조 범위: 올린 항목 · 고른 항목과 그 이웃, 관리 질문 · 검색 결과
      const lead = hover >= 0 ? hover : selIdx;
      let active: Set<number> | null = null;
      const withFocus = !!fc && (lead < 0 || lead === selIdx);
      if (lead >= 0) {
        active = new Set([lead]);
        (scene.near.get(lead) ?? []).forEach((ei) => { active!.add(scene.edges[ei].s); active!.add(scene.edges[ei].t); });
        if (withFocus) fc!.forEach((id) => { const i = scene.index.get(id); if (i !== undefined) active!.add(i); });
      } else if (fc) {
        active = new Set();
        fc.forEach((id) => { const i = scene.index.get(id); if (i !== undefined) active!.add(i); });
      }

      // 자리 계산
      const coreSpin = t * (Math.PI * 2 / 32);
      scene.bodies.forEach((b, i) => {
        // 가린 기록(강조 범위 밖)은 자리도 셈하지 않는다
        if (b.hist && i !== lead && !active?.has(i)) { sz[i] = -1e9; return; }
        const p = b.ring < 0 ? rotY(b.base, coreSpin) : ringPoint(b.ring, b.a + t * (Math.PI * 2 / RINGS[b.ring].period), b.r, b.y);
        wx[i] = p[0]; wz[i] = p[2];
        const [x, y, z, k] = project(p);
        sx[i] = x; sy[i] = y; sz[i] = z; sk[i] = k;
      });

      // 궤도 고리와 먼지
      RINGS.forEach((ring, ri) => {
        ctx.beginPath();
        for (let i = 0; i <= 120; i++) { const [x, y] = project(ringPoint(ri, (i / 120) * Math.PI * 2, ring.r, 0)); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
        ctx.strokeStyle = COLOR[ring.g] + '2e';
        ctx.lineWidth = 1;
        ctx.stroke();
      });
      scene.dust.forEach((d) => {
        const [x, y, , k] = project(ringPoint(d.ring, d.a + t * (Math.PI * 2 / (RINGS[d.ring].period * 0.6)), d.r, d.y));
        ctx.globalAlpha = 0.24;
        ctx.fillStyle = COLOR[RINGS[d.ring].g];
        ctx.fillRect(x, y, 1.1 * k + 0.4, 1.1 * k + 0.4);
      });
      ctx.globalAlpha = 1;

      // 핵: 빛과 격자 구
      const [cx, cy, , ck] = project([0, 0, 0]);
      const hr = 190 * ck;
      ctx.globalAlpha = 0.42;
      ctx.drawImage(glow('#7896ff'), cx - hr, cy - hr, hr * 2, hr * 2);
      ctx.globalAlpha = 0.5;
      ctx.drawImage(glow(COLOR.control), cx - hr * 0.62, cy - hr * 0.62, hr * 1.24, hr * 1.24);
      ctx.globalAlpha = 1;
      const sv = SHELL.v.map((v) => project(rotY(rotX([v[0] * SHELL_R, v[1] * SHELL_R, v[2] * SHELL_R], 0.3), -coreSpin * 0.6)));
      ctx.beginPath();
      SHELL.e.forEach(([a, b]) => { ctx.moveTo(sv[a][0], sv[a][1]); ctx.lineTo(sv[b][0], sv[b][1]); });
      ctx.strokeStyle = 'rgba(190,205,255,0.34)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      // 고른 항목으로 시점 이동: 그 항목이 화면 앞 가운데로 오도록 돌린다(다음 프레임부터 반영)
      if (selIdx >= 0 && !drag) {
        let d = Math.atan2(wx[selIdx], -wz[selIdx]) - cam.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        cam.yaw += d * Math.min(1, dt / 380);
      }

      // 연결선: 평소에는 아주 옅게 한 번에, 강조 범위는 색을 넣어 따로
      if (!active) {
        ctx.beginPath();
        for (const i of scene.web) { const e = scene.edges[i]; ctx.moveTo(sx[e.s], sy[e.s]); ctx.lineTo(sx[e.t], sy[e.t]); }
        ctx.strokeStyle = 'rgba(150,175,255,0.1)';
        ctx.lineWidth = 0.6;
        ctx.stroke();
      }
      if (lead >= 0) {
        (scene.near.get(lead) ?? []).forEach((ei) => {
          const e = scene.edges[ei];
          const gap = e.l.group === 'gap';
          ctx.beginPath(); ctx.moveTo(sx[e.s], sy[e.s]); ctx.lineTo(sx[e.t], sy[e.t]);
          ctx.strokeStyle = gap ? GAP + 'cc' : COLOR[scene.bodies[e.s === lead ? e.t : e.s].n.group] + 'b0';
          ctx.setLineDash(gap ? [5, 4] : []);
          ctx.lineWidth = 1.1;
          ctx.stroke();
        });
        ctx.setLineDash([]);
      }
      // 대화의 답: 답 항목끼리의 연결을 밝게(통제 공백 연결은 아래에서 붉은 점선으로)
      {
        if (withFocus && focusEdges.length) {
          ctx.beginPath();
          for (const ei of focusEdges) { const e = scene.edges[ei]; if (e.l.group === 'gap') continue; ctx.moveTo(sx[e.s], sy[e.s]); ctx.lineTo(sx[e.t], sy[e.t]); }
          ctx.strokeStyle = 'rgba(170,195,255,0.72)';
          ctx.lineWidth = 1.15;
          ctx.stroke();
        }
      }
      if (withFocus && fl) {
        ctx.beginPath();
        scene.edges.forEach((e) => { if (e.l.members.some((m) => fl.has(m)) || fl.has(e.l.id)) { ctx.moveTo(sx[e.s], sy[e.s]); ctx.lineTo(sx[e.t], sy[e.t]); } });
        ctx.strokeStyle = GAP + '99';
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 0.9;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 연결선을 따라 이동하는 빛: 출발 항목의 색으로, 통제 공백 연결은 붉게. 강조 중에는 강조 범위의 연결에서만 출발한다
      if (play && flow.length) {
        spawn += dt * 0.026;
        while (spawn >= 1 && pulses.length < 90) {
          spawn -= 1;
          const pool = lead >= 0 ? (withFocus && focusEdges.length ? [...(scene.near.get(lead) ?? []), ...focusEdges] : (scene.near.get(lead) ?? [])) : focusEdges.length ? focusEdges : flow;
          if (!pool.length) break;
          pulses.push({ e: pool[Math.floor(Math.random() * pool.length)], t0: now, dur: 1100 + Math.random() * 900 });
        }
        if (spawn > 4) spawn = 0;
      }
      for (let i = pulses.length - 1; i >= 0; i--) {
        const q = pulses[i];
        const u = (now - q.t0) / q.dur;
        if (u >= 1) { pulses.splice(i, 1); continue; }
        const e = scene.edges[q.e];
        const u0 = Math.max(0, u - 0.12);
        const ax = sx[e.s] + (sx[e.t] - sx[e.s]) * u0, ay = sy[e.s] + (sy[e.t] - sy[e.s]) * u0;
        const bx = sx[e.s] + (sx[e.t] - sx[e.s]) * u, by = sy[e.s] + (sy[e.t] - sy[e.s]) * u;
        const col = e.l.group === 'gap' ? GAP : COLOR[scene.bodies[e.s].n.group];
        ctx.globalAlpha = Math.sin(Math.PI * u) * (active && !(active.has(e.s) && active.has(e.t)) ? 0.15 : 0.9);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(bx, by, 1.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 항목: 먼 것부터
      if (tick % 6 === 1 || order.length !== scene.bodies.length) order = Array.from({ length: scene.bodies.length }, (_, i) => i).sort((a, b) => sz[b] - sz[a]);
      const pulse = 0.5 + 0.5 * Math.sin(now / 520);
      order.forEach((i) => {
        const b = scene.bodies[i];
        drawn[i] = b.hist && i !== lead && !active?.has(i) ? 0 : 1;
        if (!drawn[i]) return;
        const on = !active || active.has(i);
        const r = Math.max(0.8, b.size * sk[i] * (i === lead ? 1.6 : 1));
        const col = COLOR[b.n.group];
        const dim = on ? 1 : 0.2;
        ctx.globalAlpha = dim;
        if (r < 1.25 && i !== lead) {
          // 멀리 있는 작은 항목은 빛 번짐 없이 또렷한 점 하나(원보다 가벼운 사각 점)
          ctx.fillStyle = col;
          ctx.fillRect(sx[i] - 1.3, sy[i] - 1.3, 2.6, 2.6);
        } else if (r < GLOW_MIN_R && i !== lead && !b.n.agent && !(active && on)) {
          // 작은 항목은 빛 번짐 없이 원만 그린다(빛 번짐을 겹쳐 그리는 일이 프레임 비용의 대부분이다)
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.arc(sx[i], sy[i], r, 0, Math.PI * 2); ctx.fill();
        } else {
          // 빛 번짐은 작고 옅게, 속은 그룹 색으로 꽉 채우고 가운데만 희게(뿌옇게 번지지 않게)
          const g = r * 3.2;
          ctx.globalAlpha = dim * 0.7;
          ctx.drawImage(glow(col), sx[i] - g, sy[i] - g, g * 2, g * 2);
          ctx.globalAlpha = dim;
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.arc(sx[i], sy[i], r * 0.95, 0, Math.PI * 2); ctx.fill();
          if (on) { ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(sx[i], sy[i], r * 0.42, 0, Math.PI * 2); ctx.fill(); }
        }
        if (scene.hot.has(b.n.id)) {
          ctx.globalAlpha = on ? 0.55 + 0.4 * pulse : 0.14;
          ctx.strokeStyle = GAP;
          ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.arc(sx[i], sy[i], r * (2.0 + 0.7 * pulse), 0, Math.PI * 2); ctx.stroke();
        } else if (b.n.flagged > 0 && (b.n.agent || b.ring < 0)) {
          ctx.globalAlpha = on ? 0.38 : 0.1;
          ctx.strokeStyle = GAP;
          ctx.lineWidth = 0.8;
          ctx.beginPath(); ctx.arc(sx[i], sy[i], r * 1.5, 0, Math.PI * 2); ctx.stroke();
        }
      });
      ctx.globalAlpha = 1;
      // 방금 동기화로 추가 · 변경된 항목: 퍼지는 고리로 잠시 표시
      if (flashing) {
        const u = (now - fx!.at) / FLASH_MS;
        const wave = (now - fx!.at) % 1400 / 1400;
        ctx.strokeStyle = FLASH;
        ctx.lineWidth = 1.6;
        fx!.ids.forEach((id) => {
          const i = scene.index.get(id);
          if (i === undefined) return;
          const r0 = Math.max(4, scene.bodies[i].size * sk[i] * 1.8);
          ctx.globalAlpha = (1 - u) * (1 - wave) * 0.95;
          ctx.beginPath(); ctx.arc(sx[i], sy[i], r0 + wave * 18, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = (1 - u) * 0.9;
          ctx.beginPath(); ctx.arc(sx[i], sy[i], r0, 0, Math.PI * 2); ctx.stroke();
        });
        ctx.globalAlpha = 1;
      }
      if (lead >= 0) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(sx[lead], sy[lead], Math.max(7, scene.bodies[lead].size * sk[lead] * 2.6), 0, Math.PI * 2); ctx.stroke();
      }

      // 이름: 궤도 이름과, 올린 · 고른 항목과 그 이웃(가까운 것 몇 개)
      ctx.font = `600 12px ${FONT}`;
      ctx.textBaseline = 'middle';
      RINGS.forEach((ring, ri) => {
        const [x, y] = project(ringPoint(ri, -0.5, ring.r + ring.band + 14, 0));
        ctx.fillStyle = COLOR[ring.g] + 'cc';
        ctx.fillText(GROUP_LABEL[ring.g], x, y);
      });
      ctx.fillStyle = COLOR.control + 'dd';
      ctx.fillText(GROUP_LABEL.control, cx - 12, cy - (SHELL_R + 16) * ck);
      // 이름표 자리: 항목 오른쪽 위 → 오른쪽 아래 → 왼쪽 위 → 왼쪽 아래. 먼저 놓인 이름표와 겹치면 다음 자리, 네 자리가 다 겹치면 그 이름표는 뺀다
      // (가운데에 몰린 답 항목의 이름표가 서로 덮어 읽을 수 없게 되지 않게). 고른 항목은 먼저 놓아 늘 보인다
      const placed: [number, number, number, number][] = [];
      const hits = (x: number, y: number, w: number, h: number) => placed.some(([a, b, c, d]) => x < a + c && a < x + w && y < b + d && b < y + h);
      const tag = (i: number, strong: boolean) => {
        const text = scene.bodies[i].n.label;
        ctx.font = `${strong ? 700 : 500} ${strong ? 13 : 11.5}px ${FONT}`;
        const w = ctx.measureText(text).width + 12;
        const fit = (x: number, y: number): [number, number] => [Math.max(6, Math.min(W - w - 6, x)), y];
        const spots = [fit(sx[i] + 10, sy[i] - 22), fit(sx[i] + 10, sy[i] + 4), fit(sx[i] - 10 - w, sy[i] - 22), fit(sx[i] - 10 - w, sy[i] + 4)];
        const at = spots.find(([x, y]) => !hits(x - 2, y - 2, w + 4, 24)) ?? (strong ? spots[0] : null);
        if (!at) return;
        placed.push([at[0], at[1], w, 20]);
        ctx.fillStyle = strong ? 'rgba(15,23,42,0.92)' : 'rgba(15,23,42,0.7)';
        ctx.beginPath(); ctx.roundRect(at[0], at[1], w, 20, 6); ctx.fill();
        ctx.fillStyle = strong ? '#ffffff' : '#cbd5e1';
        ctx.fillText(text, at[0] + 6, at[1] + 10);
      };
      if (lead >= 0) {
        tag(lead, true);
        [...(active ?? [])].filter((i) => i !== lead).sort((a, b) => sz[a] - sz[b]).slice(0, 14).forEach((i) => tag(i, false));
      } else if (fc && active) {
        // 대화의 답: 가까운 답 항목 몇 개에 이름표
        [...active].sort((a, b) => sz[a] - sz[b]).slice(0, 12).forEach((i) => tag(i, false));
      } else if (flashing && now - fx!.at < FLASH_MS * 0.6) {
        // 방금 바뀐 항목의 이름(몇 개만)
        [...fx!.ids].map((id) => scene.index.get(id)).filter((i): i is number => i !== undefined).slice(0, 6).forEach((i) => tag(i, false));
      }
      // 답의 근거 항목 번호(답 카드의 1 · 2 와 같다): 노란 고리와 번호 원
      if (fc && mk?.length) {
        ctx.font = `700 11px ${FONT}`;
        ctx.textAlign = 'center';
        mk.forEach((id, k) => {
          const i = scene.index.get(id);
          if (i === undefined || !drawn[i]) return;
          const r = Math.max(8, scene.bodies[i].size * sk[i] * 2.6);
          ctx.strokeStyle = MARK;
          ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(sx[i], sy[i], r, 0, Math.PI * 2); ctx.stroke();
          const bx = sx[i] + r * 0.72 + 4, by = sy[i] - r * 0.72 - 4;
          ctx.fillStyle = MARK;
          ctx.beginPath(); ctx.arc(bx, by, 8.5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#0b1020';
          ctx.fillText(String(k + 1), bx, by + 0.5);
        });
        ctx.textAlign = 'start';
      }
    };
    raf = requestAnimationFrame(frame);

    const pick = (ev: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      const x = ev.clientX - r.left, y = ev.clientY - r.top;
      let best = -1, bd = 1e9;
      for (let i = 0; i < scene.bodies.length; i++) {
        if (!drawn[i]) continue;
        const d = Math.hypot(sx[i] - x, sy[i] - y);
        const lim = Math.max(9, scene.bodies[i].size * sk[i] * 2.2);
        if (d < lim && d < bd) { bd = d; best = i; }
      }
      return best;
    };
    const move = (ev: PointerEvent) => {
      if (drag) {
        const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        cam.yaw += dx * 0.005;
        cam.pitch = Math.max(-1.2, Math.min(1.2, cam.pitch + dy * 0.005));
        drag.x = ev.clientX; drag.y = ev.clientY;
        return;
      }
      const h = pick(ev);
      if (h !== hover) { hover = h; cv.style.cursor = h >= 0 ? 'pointer' : 'grab'; setHoverLabel(h >= 0 ? `${scene.bodies[h].n.typeLabel} · ${scene.bodies[h].n.label}` : null); }
    };
    const down = (ev: PointerEvent) => { drag = { x: ev.clientX, y: ev.clientY, moved: false }; cv.setPointerCapture(ev.pointerId); cv.style.cursor = 'grabbing'; };
    const up = (ev: PointerEvent) => {
      const d = drag;
      drag = null;
      cv.style.cursor = 'grab';
      if (d && !d.moved) { const h = pick(ev); onSelect(h >= 0 ? scene.bodies[h].n.id : null); }
    };
    const leave = () => { if (!drag && hover >= 0) { hover = -1; setHoverLabel(null); } };
    const wheel = (ev: WheelEvent) => { ev.preventDefault(); userZoom = Math.max(0.5, Math.min(3.2, userZoom * (ev.deltaY < 0 ? 1.12 : 0.89))); view.current.userZoom = userZoom; };
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointerleave', leave);
    cv.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      cv.removeEventListener('pointermove', move);
      cv.removeEventListener('pointerdown', down);
      cv.removeEventListener('pointerup', up);
      cv.removeEventListener('pointerleave', leave);
      cv.removeEventListener('wheel', wheel);
    };
  }, [scene, onSelect]);

  return (
    <div className="orbit" ref={wrap} data-flash={flash ? flash.ids.size : 0} data-zoom={view.current.userZoom}>
      <canvas ref={canvas} aria-label="전체 그래프" />
      <div className="orbit-legend">
        <b>전체 그래프</b>
        {(['control', ...RINGS.map((r) => r.g)] as Group[]).map((g) => <span key={g}><i style={{ background: COLOR[g] }} />{GROUP_LABEL[g]}</span>)}
        <span><i className="orbit-gap" />보완 항목</span>
      </div>
      {trail.length > 1 && (
        <div className="orbit-trail">
          <span>경로</span>
          {trail.map((id, i) => (
            <span key={id} style={{ display: 'contents' }}>
              {i > 0 ? <span>›</span> : null}
              <button data-ui-id="ao-trail-item" className={i === trail.length - 1 ? 'on' : ''} onClick={() => onSelect(id)}>{nodes.find((n) => n.id === id)?.label ?? id}</button>
            </span>
          ))}
        </div>
      )}
      <div className="orbit-foot">
        <button data-ui-id="ao-orbit-play" onClick={() => setPlaying(!playing)}>{playing ? '일시 정지' : '재생'}</button>
        {hoverLabel ? <span>{hoverLabel}</span> : null}
      </div>
    </div>
  );
}
