// 관제 대화창: 질문 한 줄로 그래프를 찾아 나간다. 답은 그래프에서 강조되고, 답의 항목을 누르면 그 항목으로 이동한다.
// 고른 항목은 입력 창 위 카드에 보이고, 카드의 이어 묻기(통제 공백 · 모델 · 서버 등)로 계속 따라간다.
// 화면 규칙으로 셀 수 있는 질문은 화면이 계산하고, 그 밖은 대화 서버(붙인 곳이 정한 host().chat)가 도구를 불러 답한다.

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { GROUPS, OBJECT_TYPES, OT, fmtValue, type Group } from '../model/schema';
import { CATEGORY_LABEL, RULES, SEVERITY_LABEL, basisNoteOf, partialNoteOf, type Category, type Finding } from '../model/rules';
import { ask, examples, searchObjects, type Answer, type AnswerRow } from '../model/search';
import { itemGaps } from '../model/lineage';
import type { Ontology } from '../useOntology';
import { DecideBar, OpButton, opLabel, opOpen } from './ManageKit';
import { fieldsOf, initialValues, opById, opGroups, opsFor, optionsFor, ownerOf, presetFor, type OpDef, type RunResult, type Values } from '../model/manage';
import { useManage } from '../custom';
import { LIVE } from '../cases/live';
import { World, applyOps, type Obj } from '../model/world';
import { planFor, replayPlan, type Plan } from '../model/fixPlan';
import type { ScreenOpen } from './ManageScreen';
import { screenCalled, screenNamed } from '../model/screenName';
import { host } from '../host';
import { ResizeHandle, type useWidth } from './resize';
import './chat.css';

export type ChatCommand =
  | { view: 'orbit' | 'flat' | 'explore' | 'schema' }
  | { groups: Group[] | null }
  | { full: boolean }
  | { screen: 'close' }
  | { reset: true };

/** 바깥(개요의 타일 · 메뉴)에서 대화에 넣는 질문. answer 가 있으면 그 답을 그대로 쓴다. */
export interface ChatIntent { id: number; text: string; answer?: Answer }

export interface ChatFocus { nodes: Set<string>; links: Set<string> | null; /** 답의 근거 항목(찾은 항목). 그래프에 1 · 2 … 번호로 찍는다 */ marks?: string[] }

interface Msg {
  id: number; who: 'me' | 'bot'; text: string; answer?: Answer; links?: string[]; examples?: string[]; ops?: { target: string; ids: string[]; auto?: string };
  /** 답을 기다리는 중(점 세 개) */
  pending?: boolean;
  /** 화면 규칙으로 답했을 때 omnifuse 가 함께 찾은 근거(답 목록에 없는 것) */
  extra?: AnswerRow[];
  /** GPT 가 제안한 조치(사람이 눌러 적용 · 결재) */
  proposals?: Proposal[];
  /** 적용했거나 취소한 제안(target + op) */
  done?: string[];
  /** 뒤에 새 제안이 나와 닫힌 제안 */
  stale?: boolean;
  /** 목록을 처음부터 다 펼친다 */
  full?: boolean;
  /** 결재 문서(승인 · 반려 · 회수 단추를 붙인다) */
  decide?: string[];
  /** 말풍선 아래 한 줄: 어느 엔진으로 찾았는가 */
  engine?: string;
  /** 옴니퓨즈가 질문의 이름을 이은 항목(답 위에 「찾은 항목」으로). 빈 배열이면 이름이 맞는 항목이 없었다 */
  found?: string[];
}

interface OmniItem { id: string; title: string; type: string; typeLabel: string; line: string; gap?: { severity: string; fix: string; anchor: string | null; affected: string[] } }
interface Omni { answer: string; items: OmniItem[]; focus: string[]; relations: string[]; version: string; took: number; enumerated: number; llm: boolean; exact: string[] }
/** 대화 모델이 제안한 조치. values 는 말에서 읽은 입력 값(이 화면 안에서는 바로 적용하고, 제품 화면을 열 때는 함께 보인다) */
type Proposal = { target: string; op: string; label: string; reason: string; values?: Values };
/** general: 대화 모델이 이 설치의 그래프를 묻지 않는 일반 질문(개념 · 인사 · 쓰는 법)으로 보고 글로만 답했다 */
interface Gpt { answer: string; general?: boolean; found?: string[]; items: OmniItem[]; list?: OmniItem[]; focus: string[]; named: string[]; proposals: Proposal[]; tools: string[]; model: string; took: number }
/** 대화 서버(host().chat) 답. 대화 서버가 없으면 null, 답을 못 받으면 failed 와 그 사유 */
async function gptAsk(body: Record<string, unknown>): Promise<Gpt | { failed: string } | null> {
  const r = await host().chat?.ask(body);
  if (!r) return null;
  return r.ok ? (r.data as Gpt) : { failed: r.message };
}
const omnifuse = async (q: string, scope?: string[]) => ((await host().chat?.search(q, scope)) ?? null) as Omni | null;

interface Props {
  ont: Ontology;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** 답의 근거 항목을 그래프에서 강조(null 이면 해제) */
  onFocus: (f: ChatFocus | null) => void;
  /** 그래프가 지금 대화의 답을 강조 중인가(빈 곳을 눌러 끄면 false) */
  focused: boolean;
  onCommand: (c: ChatCommand) => void;
  /** 바깥(대시보드의 타일 · 표 줄 · 메뉴)에서 넣은 질문 */
  intent?: ChatIntent | null;
  /** 관리 화면 창 열기(항목 · 제안 조치 · 화면 이름) */
  onScreen: (r: ScreenOpen) => void;
  /** 관리 화면 창이 열려 있는가(「화면 닫아」 의 답) */
  screenOpen?: boolean;
  /** 관리 화면 창에서 끝난 조작(결과를 대화에 잇는다. 이 화면 안의 모의 변경일 때만) */
  opDone?: { id: number; r: RunResult } | null;
  /** 옆에 붙은 대화(대시보드 오른쪽): 그래프가 없어 답은 이 창과 관리 화면 창에 보인다 */
  side?: boolean;
  /** 그래프 위 답 카드의 너비(손잡이로 바꾼다). 옆에 붙은 대화는 그 열이 너비를 정한다 */
  cardSize?: ReturnType<typeof useWidth>;
}

// 화면을 옮겨도 대화가 남도록 모듈에 둔다(새로 고침하면 비운다)
let store: Msg[] = [];
let seq = 1;
let lastIntent = 0;
let recent: string[] = [];
// 조치 이름을 입력해 바로 연 입력 창(대화창을 다시 그려도 다시 열지 않는다)
const autoUsed = new Set<number>();

const LIST = 6;
const HITS = 5;
const SEV: Record<Finding['severity'], number> = { high: 0, mid: 1, low: 2 };
const NOT_READ = '질문에서 항목 이름이나 종류를 찾지 못했습니다. 이름이나 종류(에이전트, 사용자, 모델, 서버, 워크로드 등)를 넣어 다시 질문하십시오.';
// 대화 모델의 답을 받지 못한 경우: 질문을 못 읽은 것이 아니다
const LATE = '대화 모델의 답을 받지 못했습니다(늦거나 잠깐 끊김). 같은 질문을 다시 보내십시오. 항목 이름이나 종류를 넣어 물으면 화면에서 바로 계산해 답합니다.';
// 종류를 부르는 말(스키마의 종류 이름) → 종류 id: 「그 사용자」 · 「그 에이전트」는 앞 대화의 그 종류 항목, 종류 말 하나만 물으면 고른 항목에 이어 묻는다
const TYPE_WORD = new Map<string, string>();
OBJECT_TYPES.forEach((t) => [t.label].forEach((x) => { if (x.length >= 2 && !TYPE_WORD.has(x)) TYPE_WORD.set(x, t.id); }));
const TYPE_WORD_RE = [...TYPE_WORD.keys()].sort((a, b) => b.length - a.length).map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
// 고른 항목에 이어 물을 종류: 그 항목에 바로 이어진 항목의 종류(많은 순, 답이 있는 것만 카드에 보인다)
const FOLLOW_MAX = 4;

const norm = (s: string) => s.trim().replace(/\s+/g, ' ');
/** 받침이 있으면 a(은 · 을), 없으면 b(는 · 를). 숫자는 읽는 소리로, 영문은 받침 없음으로 본다. */
const josa = (w: string, a: string, b: string) => {
  const c = w.trim().slice(-1);
  const k = c.charCodeAt(0) - 0xac00;
  if (k >= 0 && k <= 11171) return k % 28 ? a : b;
  return /[013678]/.test(c) ? a : b;
};
const plain = (s: string) => s.replace(/[\s?？.!]/g, '');
/** 고른 항목에 이어 보완 항목을 묻는 말. 예전 말 「통제 공백」 으로 물어도 같은 답을 낸다 */
const GAP_ASK = ['보완 항목', '통제 공백'];
// 열린 제안에 대한 짧은 대답(말로 적용 · 취소). 「전부 · 모두」가 앞에 오면 모두
const YES = /^(전부|모두|다)?(응|네|넵|예|ㅇㅇ|ㅇㅋ|좋아|좋아요|그래|그렇게해|진행|진행해|진행해줘|적용|적용해|적용해줘|해줘|바꿔|바꿔줘|ok|okay|yes|go)(요|주세요)?$/i;
const NO = /^(아니|아뇨|아니요|취소|취소해|그만|하지마|됐어|no)/i;
// 같은 항목에 같은 조작을 값만 바꿔 여러 번 하는 제안(역할 여럿에서 권한 빼기)이 있어 값까지 가른다
const pkey = (p: { target: string; op: string; values?: Values }) => `${p.target}|${p.op}|${JSON.stringify(p.values ?? {})}`;
const count = (n: number) => n.toLocaleString('ko-KR');

/** 통제 공백 목록 답: 심각도 높은 순, 근거는 대상 · 기준 항목, 강조 연결은 통제 공백 연결.
 *  scope 를 주면(고른 항목과 그 이웃) 그 안의 대상만 강조한다(설치 전체에 걸친 보완 항목이 그래프 전체를 켜지 않게). */
function gapAnswer(fs: Finding[], head: string, scope?: Set<string>): { answer: Answer; links: string[] } {
  const list = [...fs].sort((a, b) => SEV[a.severity] - SEV[b.severity]);
  const nodes = new Set<string>(scope ? [...scope].slice(0, 1) : []);
  const links: string[] = [];
  list.forEach((f) => {
    f.affected.forEach((a) => { if (scope && !scope.has(a)) return; nodes.add(a); links.push(`gap:${f.id}:${a}`); });
    if (f.anchor) nodes.add(f.anchor);
  });
  const high = list.filter((f) => f.severity === 'high').length;
  const text = list.length ? `${head}은 ${count(list.length)}건입니다${high && !head.includes('위험 높음') ? `. 위험 높음 ${count(high)}건` : ''}.` : `${head}은 없습니다.`;
  return { answer: { text, rows: [], nodes: [...nodes], findings: list }, links };
}

/** 화면 조작 말(보기 바꾸기 · 그룹만 보기 · 처음으로). 해당 없으면 null. */
function readCommand(text: string): { cmd: ChatCommand; reply: string } | null {
  const t = plain(text);
  if (/^(평면|평면으로|평면보기|그룹별(그래프)?)(로)?(보여줘|바꿔줘|봐)?$/.test(t)) return { cmd: { view: 'flat' }, reply: '그룹별 그래프로 바꿨습니다. 같은 데이터를 그룹별 군집으로 보여 줍니다.' };
  if (/^(궤도|궤도로|궤도보기|전체그래프)(로)?(보여줘|바꿔줘|봐)?$/.test(t)) return { cmd: { view: 'orbit' }, reply: '전체 그래프로 바꿨습니다.' };
  if (/^사용자별(탐색|관계도)?(로)?(보여줘|바꿔줘)?$/.test(t)) return { cmd: { view: 'explore' }, reply: '사용자별 탐색으로 바꿨습니다. 왼쪽 목록에서 사용자를 선택하면 그 사용자가 실행할 수 있는 에이전트가 표시됩니다.' };
  if (/^스키마(그래프)?(로)?(보여줘|바꿔줘)?$/.test(t)) return { cmd: { view: 'schema' }, reply: 'Object Type 과 Link Type 의 스키마 그래프입니다.' };
  if (/^전체화면(닫기|끄기|나가기)$/.test(t)) return { cmd: { full: false }, reply: '전체 화면을 닫았습니다.' };
  if (/^전체화면(으로)?(보여줘|켜줘)?$/.test(t)) return { cmd: { full: true }, reply: '전체 화면입니다. Esc 로 닫습니다.' };
  if (/^(처음으로|초기화|다시시작|강조해제|전체보기|모두보기)$/.test(t)) return { cmd: { reset: true }, reply: '처음 화면으로 돌렸습니다.' };
  if (/^(관리)?화면(을)?(닫기|닫아|닫아줘|닫아주세요|꺼|꺼줘|내려|내려줘)$/.test(t)) return { cmd: { screen: 'close' }, reply: '관리 화면 창을 닫았습니다.' };
  // 그룹 이름과 예전 이름(GROUPS former) 어느 쪽으로 말해도 그 그룹
  const g = GROUPS.find((x) => [x.label, ...(x.former ?? [])].some((name) => new RegExp(`^${plain(name).replace(/·/g, '')}(그룹)?만(보여줘|봐)?$`).test(t.replace(/·/g, ''))));
  if (g) return { cmd: { groups: [g.id] }, reply: `${g.label}만 보여 줍니다(${g.desc}). 「전체 보기」로 되돌립니다.` };
  return null;
}

export function ChatPanel({ ont, selected, onSelect, onFocus, focused, onCommand, intent = null, onScreen, screenOpen = false, opDone = null, side = false, cardSize }: Props) {
  const { world: w, findings } = ont;
  // 조작의 길: 이 화면 안의 모의 변경(local) 또는 제품 관리 화면 열기(product)
  const product = host().actions === 'product';
  const [msgs, setMsgsRaw] = useState<Msg[]>(store);
  const setMsgs = (f: (m: Msg[]) => Msg[]) => setMsgsRaw((m) => { store = f(m); return store; });
  const [active, setActive] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [hit, setHit] = useState(-1);
  const [drop, setDrop] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  // 그래프 위 답 카드: 열림 · 지난 대화 펼침. 새 말 · 새로 고른 항목이 생기면 다시 연다
  const [card, setCard] = useState(true);
  const [history, setHistory] = useState(false);
  useEffect(() => { setCard(true); }, [msgs.length, selected]);
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const samples = useMemo(() => examples(w).slice(0, 4), [w]);
  // 바꿔 달라는 말의 예: 이 그래프에서 조작이 있는 통제 항목 둘(항목 이름 + 그 항목의 첫 조작 이름). 항목 이름을 적어 두지 않는다
  const changeSamples = useMemo(() => {
    const out: string[] = [];
    for (const o of w.objects) {
      if (out.length >= 2) break;
      if (OT[o.type]?.group !== 'control') continue;
      const d = opsFor(w, o.id)[0];
      if (d) out.push(`${o.title} ${typeof d.label === 'function' ? d.label({ w, target: o, actor: null }) : d.label}`);
    }
    return out;
  }, [w]);
  const hits = useMemo(() => (text.trim().length >= 1 ? searchObjects(w, text, HITS) : []), [w, text]);
  const sel = selected ? w.get(selected) : undefined;
  // 최근에 고른 항목(새것이 앞). 「이 에이전트」처럼 종류를 말하면 그 종류의 가장 최근 항목을 가리킨다
  useEffect(() => { if (selected) recent = [selected, ...recent.filter((x) => x !== selected)].slice(0, 12); }, [selected]);

  // 새 말이 오면 맨 아래로
  // 새 답이 오면 그 질문이 맨 위에 오게(답 첫머리가 스크롤 없이 보이게). 기다림 · 다른 알림은 그 말풍선이 보이게
  const lastKey = msgs.length ? `${msgs[msgs.length - 1].id}:${msgs[msgs.length - 1].pending ? 'p' : 'd'}` : '';
  useEffect(() => {
    const el = log.current;
    const last = msgs[msgs.length - 1];
    if (!el || !last) return;
    const prev = msgs[msgs.length - 2];
    const anchor = last.who === 'bot' && !last.pending && prev?.who === 'me' ? prev.id : last.id;
    const node = el.querySelector<HTMLElement>(`[data-mid="${anchor}"]`);
    if (!node) return;
    const top = node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 8;
    // 말풍선이 화면보다 짧으면 맨 아래까지만
    el.scrollTo({ top: Math.min(top, el.scrollHeight), behavior: 'smooth' });
  }, [lastKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // 「/」로 입력 창
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !(t instanceof HTMLInputElement) && !(t instanceof HTMLTextAreaElement) && !(t instanceof HTMLSelectElement)) { e.preventDefault(); input.current?.focus(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const show = (m: Msg | null) => {
    setActive(m?.id ?? null);
    if (!m?.answer || !m.answer.nodes.length) { onFocus(null); return; }
    // 새 답이 앞에 고른 항목과 상관없으면 고른 것을 풀어 새 답의 강조가 앞 항목의 선 밑에 묻히지 않게 한다
    if (selected && !m.answer.nodes.includes(selected) && !(m.found ?? []).includes(selected)) onSelect(null);
    onFocus({ nodes: new Set(m.answer.nodes), links: m.links?.length ? new Set(m.links) : null, marks: (m.found ?? []).filter((id) => w.has(id)) });
  };

  const post = (q: string, bot: Omit<Msg, 'id' | 'who'>) => {
    const me: Msg = { id: seq++, who: 'me', text: q };
    const reply: Msg = { id: seq++, who: 'bot', ...bot };
    setMsgs((m) => [...m, me, reply]);
    show(reply);
    // 답이 하나면 그 항목으로 바로 간다
    const rows = reply.answer?.rows ?? [];
    if (rows.length === 1 && !reply.answer?.findings?.length) onSelect(rows[0].id);
  };

  /** 대화의 조치가 끝나면 그 결과를 대화에 잇는다: 바로 적용이면 무엇이 바뀌었는지, 결재 대상이면 결재 대기 문서와 결재 단추. */
  const mg = useManage();
  /** 제안 조치를 대화에서 바로 적용한다(말에서 읽은 값으로). 지우기 · 회수 같은 위험 조작이나 입력이 모자라면 관리 화면 입력 창으로. 적용하면 그 화면을 띄워 바뀐 줄을 보인다.
   *  base 는 이 조치를 돌릴 그래프(여러 제안을 한 번에 적용할 때 앞 제안이 바로 적용된 그래프), 돌려주는 값은 이 조치까지 바로 적용된 그래프 */
  const applyProposal = (mid: number, pp: Proposal, base: World = w): World => {
    const def = opById(pp.op);
    const o = base.get(pp.target);
    if (!def || !o) return base;
    if (host().actions === 'product') { openProposal(mid, pp, def, o); return base; }
    const star = def.types.includes('*');
    const actor = ownerOf(base, pp.target);
    const ctx = { w: base, target: star ? null : o, actor };
    const preset: Values = { ...(star ? presetFor(def, o) : {}), ...(pp.values ?? {}) };
    setMsgs((ms) => ms.map((x) => (x.id === mid ? { ...x, done: [...(x.done ?? []), pkey(pp)] } : x)));
    const conf = typeof def.confirm === 'function' ? def.confirm(ctx) : def.confirm;
    if (conf === 'danger') {
      onScreen({ focus: pp.target, op: pp.op, preset });
      setMsgs((m) => [...m, { id: seq++, who: 'bot', text: `「${pp.label}」${josa(pp.label, '은', '는')} 되돌리기 어려운 조작이라 관리 화면의 확인 창에서 마저 확인하십시오.` }]);
      return base;
    }
    const r = mg.run(base, def, initialValues(def, ctx, preset), { target: star ? null : pp.target, actor });
    if (r.ok) {
      afterOp(r);
      // 그 답의 결과 창에서 적용했으면 같은 창(답의 줄 · 남은 제안)을 유지하고 바뀐 줄을 짚는다
      const lp = lastPop.current;
      if (lp && lp.mid === mid) {
        lp.open = { ...lp.open, focus: pp.target, proposals: (lp.open.proposals ?? []).filter((x) => x.key !== pkey(pp)) };
        onScreen(lp.open);
      } else onScreen({ focus: pp.target });
      if (r.change.state !== 'direct') return base;
      const a = applyOps(base.objects, base.links, r.change.ops);
      return new World(a.objects, a.links);
    }
    setMsgs((m) => [...m, { id: seq++, who: 'bot', text: `「${pp.label}」${josa(pp.label, '을', '를')} 바로 적용하지 못했습니다. ${r.error} 관리 화면 입력 창에서 마저 입력하십시오.` }]);
    onScreen({ focus: pp.target, op: pp.op, preset });
    return base;
  };
  /** 제품에 붙인 화면: 제안 조치는 그 일을 하는 제품 관리 화면에서 한다. 그 화면을 대상 · 말에서 읽은 값과 함께 띄우고 대화에 한 줄 남긴다.
   *  저장은 제품 화면의 버튼으로 한다(결재 대상이면 제품이 결재를 건다). 바뀐 값은 다시 읽은 뒤 그래프에 나온다 */
  const openProposal = (mid: number, pp: Proposal, def: OpDef, o: Obj) => {
    const preset: Values = { ...(def.types.includes('*') ? presetFor(def, o) : {}), ...(pp.values ?? {}) };
    const r = opOpen(w, def, pp.target, ownerOf(w, pp.target), preset);
    const text = r.open
      ? `「${pp.label}」${josa(pp.label, '은', '는')} 제품 관리 화면에서 합니다. 띄운 화면에서 값을 확인하고 저장하십시오. 저장한 값은 [새로고침] 후 반영됩니다.`
      : `「${pp.label}」${josa(pp.label, '은', '는')} 지금 할 수 없습니다: ${r.off}`;
    setMsgs((ms) => [...ms.map((x) => (x.id === mid ? { ...x, done: [...(x.done ?? []), pkey(pp)] } : x)), { id: seq++, who: 'bot', text }]);
    if (!r.open) return;
    const lp = lastPop.current;
    if (lp && lp.mid === mid) {
      lp.open = { ...lp.open, ...r.open, proposals: (lp.open.proposals ?? []).filter((x) => x.key !== pkey(pp)) };
      onScreen(lp.open);
    } else onScreen(r.open);
  };
  /** 아직 적용 · 취소하지 않은 제안이 있는 가장 최근 답 */
  const openProposals = () => {
    const m = [...msgs].reverse().find((x) => x.who === 'bot' && !x.stale && (x.proposals ?? []).some((pp) => w.has(pp.target) && !(x.done ?? []).includes(pkey(pp))));
    return m ? { m, list: (m.proposals ?? []).filter((pp) => w.has(pp.target) && !(m.done ?? []).includes(pkey(pp))) } : null;
  };
  /** 제안 값 요약: 「칸 지금 → 바꿀 값」 */
  const valuesText = (pp: Proposal) => {
    const def = opById(pp.op);
    const o = w.get(pp.target);
    if (!def || !o || !pp.values) return '';
    const ctx = { w, target: def.types.includes('*') ? null : o, actor: ownerOf(w, pp.target) };
    const fields = fieldsOf(def, ctx);
    const now = initialValues(def, ctx);
    // 고르는 항목 칸(결재선 등)은 항목 id 대신 이름으로 보인다
    const named = (x: unknown) => w.get(String(x))?.title ?? String(x);
    const show = (f: (typeof fields)[number] | undefined, v: unknown) => (typeof v === 'boolean' ? (v ? '예' : '아니요')
      : f && (f.kind === 'pick' || f.kind === 'picks') ? (v === null || v === undefined || v === '' ? '-' : Array.isArray(v) ? v.map(named).join(', ') : named(v))
        : Array.isArray(v) ? v.join(', ') : f && (f.kind === 'select' || f.kind === 'multi') ? optionsFor(f, ctx)[String(v)] ?? String(v) : String(v ?? '-'));
    // 새로 만드는 조치는 값만, 바꾸는 조치는 지금 값과 다른 칸만 「지금 → 바꿀 값」
    const fresh = def.types.includes('*');
    return Object.entries(pp.values)
      .filter(([k, v]) => fresh || JSON.stringify(now[k] ?? null) !== JSON.stringify(v ?? null))
      .map(([k, v]) => {
        const f = fields.find((x) => x.key === k);
        // 지금 값이 빈 칸(고를 대상을 정하는 칸 등)은 고른 값만
        const empty = now[k] === null || now[k] === undefined || now[k] === '' || (Array.isArray(now[k]) && !(now[k] as unknown[]).length);
        return fresh || empty ? `${f?.label ?? k} ${show(f, v)}` : `${f?.label ?? k} ${show(f, now[k])} → ${show(f, v)}`;
      }).join(' · ');
  };
  const afterOp = (r: RunResult) => {
    if (!r.ok) return;
    const c = r.change;
    const reply: Msg = c.state === 'pending' && c.doc
      ? { id: seq++, who: 'bot', text: `「${c.label}」${josa(c.label, '은', '는')} 결재 대상이라 결재 대기 문서를 만들었습니다. 승인되면 값이 바뀝니다.`, decide: [c.doc.obj.id] }
      : { id: seq++, who: 'bot', text: `「${c.label}」${josa(c.label, '을', '를')} 적용했습니다. ${c.summary}` };
    setMsgs((m) => [...m, reply]);
  };
  useEffect(() => { if (opDone) afterOp(opDone.r); }, [opDone?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 진행 중인 결재 문서(새것 먼저) */
  const pendingDocs = () => w.ofType('ApprovalRequest').filter((r) => r.props.status === 'pending').sort((a, b) => Number(b.props.local === true) - Number(a.props.local === true));

  /** 제안 취소(대화의 「취소」 · 화면의 [취소]): 그 제안을 닫고 한 줄 남긴다. 화면에 띄운 제안이면 화면에서도 내린다 */
  const lastPop = useRef<{ mid: number; open: ScreenOpen } | null>(null);
  // 화면에 띄운 제안의 [적용] · [취소]는 나중에 눌리므로 그때의 그래프로 적용하도록 늘 최신 함수를 부른다
  const live = useRef({ applyProposal, dropProposals: (mid: number, list: Proposal[]) => dropProposals(mid, list) });
  const dropProposals = (mid: number, list: Proposal[], q?: string) => {
    setMsgs((ms) => [...ms.map((x) => (x.id === mid ? { ...x, done: [...(x.done ?? []), ...list.map(pkey)] } : x)), ...(q ? [{ id: seq++, who: 'me' as const, text: q }] : []), { id: seq++, who: 'bot' as const, text: '제안을 취소했습니다. 바뀐 것은 없습니다.' }]);
    const lp = lastPop.current;
    if (lp && lp.mid === mid) {
      lp.open = { ...lp.open, proposals: (lp.open.proposals ?? []).filter((p) => !list.some((x) => pkey(x) === p.key)) };
      // 대화로 취소했으면 창에서도 내린다(창의 [취소]는 창이 스스로 내린다)
      if (q) onScreen(lp.open);
    }
  };
  /** 답이 오면 그 결과를 관리 화면 창(그래프의 80%)으로 바로 띄운다: 제안이 있으면 대상 줄과 제안(적용 · 취소), 목록이면 그 항목들, 이름만 찾았으면 그 항목, 항목 없이 화면만 짚었으면 그 화면.
   * 보는 자리에서 바로 조치하게 한다(줄마다 조작, 제안은 창 맨 위) */
  const popResult = (q: string, reply: Msg) => {
    const open = (reply.proposals ?? []).filter((pp) => w.has(pp.target));
    const ids = (reply.answer?.rows ?? []).map((r) => r.id).filter((id) => w.has(id));
    const found = (reply.found ?? []).filter((id) => w.has(id));
    // hint: 답 글과 줄 설명(창이 답이 말한 속성을 먼저 보이게)
    const hint = [reply.text, ...(reply.answer?.rows ?? []).slice(0, 8).flatMap((r) => r.facts.map((f) => f.text))].join(' ');
    // 제안이 있으면 그 대상 줄이 먼저(답 목록이 다른 종류여도 대상 줄이 빠지지 않게)
    const targets = open.map((p) => p.target);
    const result = { q, text: reply.text.split('\n')[0], ids: [...new Set([...targets, ...(ids.length ? ids : found)])], hint };
    if (!result.ids.length) {
      const menu = screenNamed(ont.data.menus, reply.text);
      if (menu) onScreen({ menu });
      return;
    }
    const req: ScreenOpen = {
      focus: open[0]?.target ?? (result.ids.length === 1 ? result.ids[0] : null),
      result,
      proposals: open.map((pp) => ({ key: pkey(pp), label: pp.label, target: pp.target, detail: valuesText(pp), apply: () => live.current.applyProposal(reply.id, pp), cancel: () => live.current.dropProposals(reply.id, [pp]) })),
    };
    lastPop.current = { mid: reply.id, open: req };
    onScreen(req);
  };
  live.current = { applyProposal, dropProposals: (mid: number, list: Proposal[]) => dropProposals(mid, list) };
  /** 질문 말풍선과 기다림 말풍선(점 세 개)을 올리고, 답이 오면 그 자리를 채운다. 일반 질문에도 맞게 「찾는 중」 같은 말은 쓰지 않는다 */
  const postLater = (q: string, work: () => Promise<Omit<Msg, 'id' | 'who'>>) => {
    const me: Msg = { id: seq++, who: 'me', text: q };
    const wait: Msg = { id: seq++, who: 'bot', text: '', pending: true };
    setMsgs((m) => [...m, me, wait]);
    void work().then((bot) => {
      const reply: Msg = { ...wait, ...bot, pending: false };
      // 새 제안이 나오면 앞의 열린 제안은 닫는다(말로 「적용해」 하면 새 제안이 적용된다)
      setMsgs((m) => m.map((x) => (x.id === wait.id ? reply : reply.proposals?.length && x.proposals?.length && x.who === 'bot' ? { ...x, stale: true } : x)));
      show(reply);
      const rows = reply.answer?.rows ?? [];
      if (rows.length === 1 && !reply.answer?.findings?.length) onSelect(rows[0].id);
      popResult(q, reply);
    });
  };

  const selGaps = (): Finding[] => (!sel ? [] : itemGaps(w, findings, sel.id));
  /** 질문이 부른 보완 항목(제목을 그대로 담은 질문: 대시보드 · 보완 항목 목록에서 누름, 「조치하기」)의 검증된 조치 계획을 제안으로.
   *  조작을 시뮬레이션해 그 보완 항목이 해소되는 차례만 낸다(model/fixPlan.ts). 주기 작업이 실어 온 계획을 지금 그래프에 다시 돌려 보고, 맞지 않으면 여기서 찾는다.
   *  역할로 보는 중이어도 설치 전체 그래프에서 찾고 돌려 본다(범위 밖 항목을 바꾸는 계획은 내지 않는다) */
  const planProposals = (q: string): Proposal[] => {
    const whole = ont.whole ?? w;
    return findings.filter((f) => f.title.length >= 6 && q.includes(f.title)).slice(0, 2).flatMap((f) => {
      const shipped = LIVE.snap?.plans?.[f.id];
      const p: Plan | null = (shipped && replayPlan(whole, f, shipped)) || planFor(whole, f, 250);
      if (!p || p.steps.some((s) => !w.has(s.target))) return [];
      const n = p.steps.length;
      const why = `시뮬레이션 결과, ${n > 1 ? `아래 ${n}단계를 순서대로 처리하면` : '이대로 처리하면'} 「${f.title}」 항목이 해소됩니다`
        + (p.steps.some((s) => s.gate === 'pending') ? ' · 결재가 필요한 단계는 승인 후 적용' : '')
        + (p.subjectSide ? ' · 사용자 · 에이전트 쪽을 바꾸는 조치(통제 설정은 그대로)' : '')
        + (p.opens.length ? ` · 대신 새로 생기는 보완 항목: ${p.opens.slice(0, 2).join(', ')}` : '');
      return p.steps.map((s, i) => ({ target: s.target, op: s.op, label: s.label, values: s.values, reason: i === 0 ? why : `${i + 1}/${n}단계` }));
    });
  };
  const postGaps = (q: string) => {
    if (!sel) return;
    const scope = new Set([sel.id, ...w.out(sel.id).map((x) => x.id), ...w.in(sel.id).map((x) => x.id)]);
    const g = gapAnswer(selGaps(), `「${sel.title}」의 보완 항목`, scope);
    post(q, { text: g.answer.text, answer: g.answer, links: g.links });
  };

  // 고른 항목에서 고를 수 있는 통제 · 관리 설정(조작)
  const selOps = useMemo(() => (sel ? opsFor(w, sel.id).map((d) => ({ d, label: opLabel(w, d, sel.id) })) : []), [sel, w]);
  const postOps = (q: string, only?: string) => {
    if (!sel) { post(q, { text: '먼저 그래프나 답에서 항목을 선택하십시오. 선택한 항목에서 변경할 수 있는 통제 · 관리 설정을 표시합니다.' }); return; }
    if (!selOps.length) { post(q, { text: `「${sel.title}」에서 바로 바꿀 수 있는 설정은 없습니다. [상세]에서 연결된 결재 대상 행위와 통제를 확인하십시오.` }); return; }
    const one = only ? selOps.find((x) => x.d.id === only) : null;
    if (host().actions === 'product') {
      // 말로 고른 조치 하나는 그 일을 하는 제품 관리 화면을 바로 연다(저장 · 결재는 제품 화면이 한다)
      const r = one ? opOpen(w, one.d, sel.id, ownerOf(w, sel.id)) : null;
      post(q, {
        text: one
          ? (r?.open ? `「${sel.title}」의 「${one.label}」${josa(one.label, '을', '를')} 하는 제품 관리 화면을 엽니다.` : `「${sel.title}」의 「${one.label}」${josa(one.label, '은', '는')} 지금 할 수 없습니다: ${r?.off ?? ''}`)
          : `「${sel.title}」에서 고를 수 있는 통제 · 관리 설정 ${selOps.length}가지입니다.`,
        ops: { target: sel.id, ids: one ? [one.d.id] : selOps.map((x) => x.d.id) },
      });
      if (r?.open) onScreen(r.open);
      return;
    }
    post(q, {
      // 입력할 값이 있는 조치는 입력 창을 열고, 켜기 · 끄기처럼 값이 없는 조치는 바로 실행한다(결재 대상이면 결재 요청)
      text: one
        ? (fieldsOf(one.d, { w, target: sel, actor: ownerOf(w, sel.id) }).length ? `「${sel.title}」의 「${one.label}」 입력 창을 엽니다.` : `「${sel.title}」에 「${one.label}」${josa(one.label, '을', '를')} 실행합니다. 결과는 아래와 [로컬 변경]에 나옵니다.`)
        : `「${sel.title}」에서 변경할 수 있는 통제 · 관리 설정은 ${selOps.length}가지입니다.`,
      ops: { target: sel.id, ids: one ? [one.d.id] : selOps.map((x) => x.d.id), auto: one?.d.id },
    });
  };

  /** 고른 항목을 가리키는 말(이것 · 여기 · 선택한 항목 · 이 에이전트 등)을 그 이름으로 바꾼다. */
  const resolve = (q: string) => {
    if (!sel) return q;
    let out = q.replace(new RegExp(`^(이|그)\\s*(${TYPE_WORD_RE})(의|에서|이|가|은|는)?\\s*`), (_m, _a, word: string) => {
      const hit = recent.map((id) => w.get(id)).find((o) => o && o.type === TYPE_WORD.get(word));
      return `${(hit ?? sel).title} `;
    });
    out = out.replace(/^(이것|이거|여기|거기|선택한\s*항목|이\s*항목)(의|에서|이|가|은|는)?\s*/, `${sel.title} `);
    // 고른 항목이 있을 때 종류 말 하나만 물으면 그 항목에 이어 묻는다
    // 「이름 샌드박스」가 다른 항목의 이름과 겹치지 않게 「이름 의 샌드박스」로 묻는다
    if (out === q && (GAP_ASK.includes(q) || TYPE_WORD.has(q))) out = GAP_ASK.includes(q) ? `${sel.title} ${q}` : `${sel.title} 의 ${q}`;
    return out;
  };

  const run = (raw: string, preset?: Answer) => {
    const q = norm(raw);
    if (!q) return;
    setText('');
    setDrop(false);
    setHit(-1);
    if (preset) { post(q, { text: preset.text, answer: preset }); return; }
    // 열린 제안에 대한 짧은 대답: 「적용해 · 응」은 적용, 「취소 · 아니」는 취소
    const pend = openProposals();
    if (pend && (YES.test(plain(q)) || NO.test(plain(q)))) {
      if (NO.test(plain(q))) {
        dropProposals(pend.m.id, pend.list, q);
        return;
      }
      setMsgs((ms) => [...ms, { id: seq++, who: 'me', text: q }]);
      // 여럿이면 차례로: 앞 제안이 바로 적용된 그래프 위에서 다음 제안을 돌린다(조치 계획의 단계는 앞 단계를 전제로 한다)
      // 제품 관리 화면은 한 번에 하나를 연다: 첫 제안부터
      (/^(전부|모두|다)/.test(plain(q)) && host().actions === 'local' ? pend.list : pend.list.slice(0, 1)).reduce((cur, pp) => applyProposal(pend.m.id, pp, cur), w);
      return;
    }
    // 열린 제안이 없는데 「적용해 · 응」만 말하면 질문으로 넘기지 않는다(무엇을 바꿀지 모르는 채 다른 화면이 열리지 않게)
    if (!pend && YES.test(plain(q))) {
      post(q, { text: '지금 적용할 제안이 없습니다. 변경할 내용을 입력하십시오.', examples: changeSamples.length ? changeSamples : samples });
      return;
    }
    const c = readCommand(q);
    if (c) {
      onCommand(c.cmd);
      if ('reset' in c.cmd) { onSelect(null); onFocus(null); setActive(null); }
      post(q, { text: 'screen' in c.cmd && !screenOpen ? '열려 있는 관리 화면 창이 없습니다.' : c.reply });
      return;
    }
    // 관리 화면 열기: 「<화면 이름>」 · 「<화면 이름> 열어줘」 · 「<화면 이름> 어디 있어」, 고른 항목이 있으면 「관리 화면」
    const screenHit = screenCalled(ont.data.menus, q);
    if (screenHit) {
      onScreen({ menu: screenHit });
      post(q, { text: `「${screenHit.replace('>', '›')}」 화면을 열었습니다. 그래프 위 화면에서 바로 바꿀 수 있습니다.` });
      return;
    }
    if (/^(관리화면|관리화면열어줘|화면열어줘|관리화면보여줘)$/.test(plain(q)) && sel) {
      onScreen({ focus: sel.id });
      post(q, { text: `「${sel.title}」이(가) 속한 관리 화면을 열었습니다.` });
      return;
    }
    // 앞 답을 목록으로
    if (/^(목록|리스트|전부|다|나머지)(으로|로)?(보여|정리|알려|펼쳐|다보여)/.test(plain(q))) {
      const prev = [...msgs].reverse().find((m) => m.who === 'bot' && ((m.answer?.rows.length ?? 0) > 0 || (m.answer?.findings?.length ?? 0) > 0));
      if (prev?.answer) {
        const n = prev.answer.rows.length + (prev.answer.findings?.length ?? 0);
        post(q, { text: `앞 답의 목록 ${count(n)}개입니다.`, answer: { ...prev.answer, text: '' }, links: prev.links, full: true });
        return;
      }
    }
    // 결재 대기 문서
    if (/^(결재대기|결재할것|결재할문서|결재함|결재목록|대기중인결재|진행중인결재)(목록|보기)?$/.test(plain(q))) {
      const docs = pendingDocs();
      post(q, docs.length
        ? { text: `진행 중인 결재 문서 ${docs.length}건입니다. 여기서 승인 · 반려 · 회수합니다.`, decide: docs.slice(0, 6).map((d) => d.id), answer: { text: '', rows: docs.map((d) => ({ id: d.id, path: [], facts: [] })), nodes: docs.map((d) => d.id) } }
        : { text: '진행 중인 결재 문서가 없습니다.' });
      return;
    }
    // 조치 목록 · 조치 이름
    if (/^(조치|설정|관리|조작|관리설정|통제설정|할수있는(조치|것|거)|뭘할수있어|고칠수있는(것|거))(목록|보기)?$/.test(plain(q))) { postOps(q); return; }
    const named = selOps.find((x) => plain(x.label) === plain(q));
    if (named) { postOps(q, named.d.id); return; }
    if (/^(도움말|무엇을물을수있어|뭘물어볼수있어|예시|사용법)/.test(plain(q))) {
      post(q, { text: '이름이나 관리 질문을 입력하면 답을 그래프에서 강조합니다. 항목을 선택한 뒤에는 「보완 항목」, 「서버」처럼 짧게 이어 물을 수 있습니다. 「그룹별 그래프로」, 「인프라만」, 「처음으로」로 보기를 바꿉니다.', examples: samples });
      return;
    }
    const resolved = resolve(q);
    if (sel && GAP_ASK.some((g) => plain(resolved) === plain(`${sel.title} ${g}`))) { postGaps(q); return; }
    // 통제 공백 전체 · 위험 높음 · 분류별
    const t = plain(resolved);
    const cat = (Object.keys(CATEGORY_LABEL) as Category[]).find((k) => t === plain(CATEGORY_LABEL[k]) || GAP_ASK.some((g) => t === plain(`${CATEGORY_LABEL[k]} ${g}`)));
    if (/^(보완항목|보완|통제공백|공백)(전체|모두|목록)?$/.test(t)) { const g = gapAnswer(findings, '보완 항목'); post(q, { text: g.answer.text, answer: g.answer, links: g.links }); return; }
    if (/^(위험높음|높음|심각도높음|위험높은)(보완항목|통제공백)?$/.test(t)) { const g = gapAnswer(findings.filter((f) => f.severity === 'high'), '위험 높음 보완 항목'); post(q, { text: g.answer.text, answer: g.answer, links: g.links }); return; }
    if (cat) { const g = gapAnswer(findings.filter((f) => f.category === cat), `「${CATEGORY_LABEL[cat]}」 보완 항목`); post(q, { text: g.answer.text, answer: g.answer, links: g.links }); return; }
    // 최근 대화와 고른 항목은 늘 넘긴다. 쓸지는 서버가 질문이 가리키는 종류로, 모델이 질문의 뜻으로 정한다(낱말 목록 · 글자 수로 가르지 않는다).
    // 답이 낸 제안은 구조 그대로(대상 · 조작 · 이름 · 값 · 처리 여부): 값만 이어 말하면 그 제안을 그 값으로 다시 낸다
    const history = msgs.filter((m) => !m.pending && m.text).slice(-6).map((m) => ({
      role: m.who === 'me' ? 'user' : 'assistant',
      text: m.text,
      ...((m.proposals ?? []).length ? { proposals: (m.proposals ?? []).map((pp) => ({ target: pp.target, op: pp.op, label: pp.label, values: pp.values, done: (m.done ?? []).includes(pkey(pp)) || !!m.stale })) } : {}),
    }));
    const planned = planProposals(resolved);
    // 검증된 조치 계획을 앞에, 대화 모델의 제안은 같은 것을 빼고 뒤에
    const withPlan = (r: Omit<Msg, 'id' | 'who'>): Omit<Msg, 'id' | 'who'> => (planned.length
      ? { ...r, proposals: [...planned, ...(r.proposals ?? []).filter((x) => !planned.some((y) => y.target === x.target && y.op === x.op))] } : r);
    postLater(q, async () => withPlan(await (async (): Promise<Omit<Msg, 'id' | 'who'>> => {
      // 규칙 이름으로 물었는데(「권한을 나눠 줄 수 있는 일반 사용자 있어?」) 화면 규칙이 확정 계산을 못 하면 그 규칙이 낸 통제 공백이 확정 답이다(화면이 센다).
      // 화면 규칙이 셀 수 있는 질문(「네트워크 정책 없는 워크로드」 18개)은 그 계산을 그대로 쓴다. 대화 모델은 그 위에 설명 · 조치만 덧붙인다
      const computed = ask(w, findings, resolved);
      const byRule = computed && !computed.generic ? undefined : RULES.find((r) => plain(r.title).length >= 6 && plain(resolved).includes(plain(r.title)));
      const a = byRule ? gapAnswer(findings.filter((f) => f.rule === byRule.id), `「${byRule.title}」 보완 항목`).answer : computed;
      // 화면 규칙이 이름 · 종류만 읽은 일반 답이면 확정 계산이 아니다: GPT 답 · 목록을 앞세우고 규칙 답은 GPT 가 없을 때만 쓴다
      // 질문이 보완 항목 제목을 그대로 담으면(「조치하기」 · 보완 항목 이름으로 묻기) 제목 속 낱말을 종류로 읽은 계산은 쓰지 않는다
      const namesGap = findings.some((f) => f.title.length >= 6 && resolved.includes(f.title));
      const rule = a && !a.generic && !namesGap ? a : null;
      // 역할로 보는 중이면 그 범위를 넘겨 서버도 범위 안 항목 · 공백만 찾는다. general: 일반 질문이면 글로만 받는다(아래)
      const reply = await gptAsk({ q: resolved, selected: sel?.id ?? null, history, local: rule?.text ?? null, local_ids: rule ? rule.rows.map((r) => r.id).slice(0, 60) : [], general: true, ...(ont.scope ? { scope: ont.scope.ids } : {}) });
      const g = reply && 'failed' in reply ? null : reply;
      const failed = reply && 'failed' in reply ? reply.failed : null;
      // 대화 모델이 일반 질문(개념 · 용어의 뜻 · 인사 · 쓰는 법)으로 답했으면 그 글만: 화면 규칙 계산 · 찾은 항목 · 목록 · 강조를 붙이지 않는다
      if (g?.general && g.answer) return { text: g.answer, engine: `대화 모델 ${g.model} · 일반 질문 · ${(g.took / 1000).toFixed(1)}초` };
      // GPT 빈 답은 「화면 규칙 계산이 답을 다 했다」는 뜻이다. 시간 상한에 걸려 글 없이 제안만 온 답도 제안을 보인다(서버는 답 글을 지어 붙이지 않는다)
      if (g && (g.answer || rule || g.proposals.length)) {
        // 답 목록은 질문에 맞는 것만: 화면 규칙이 계산한 목록이 있으면 그것(정확), 없으면 GPT 가 가져온 목록(연결 따라가기 · 조건 검색 · 통제 공백), 그것도 없으면 답이 이름을 부른 항목
        const named = new Set(g.named);
        const src = g.list && g.list.length ? g.list : g.items.filter((it) => named.has(it.id));
        const gRows: AnswerRow[] = src.filter((it) => !it.gap && w.has(it.id)).map((it) => ({ id: it.id, path: [], facts: it.line ? [{ text: it.line }] : [] }));
        const gGaps = src.filter((it) => it.gap).map((it) => findings.find((f) => `gap:${f.id}` === it.id)).filter((f): f is Finding => !!f);
        const rows = rule && rule.rows.length ? rule.rows : gRows;
        // 화면 규칙이 목록을 낸 질문이면 그 목록만(GPT 가 조회 중에 들춘 통제 공백을 앞에 끼우지 않는다)
        const fs = rule ? rule.findings ?? [] : gGaps;
        // 그래프 강조는 답 목록(과 이름을 이은 항목)과 같다. 목록이 없을 때만 서버가 다룬 항목(통제 공백의 기준 · 대상 포함)
        const nodes = rule && rule.nodes.length ? rule.nodes : rows.length ? [...new Set([...(g.found ?? []), ...rows.map((r) => r.id)])].filter((id) => w.has(id)) : g.focus.filter((id) => w.has(id));
        const links = fs.flatMap((f) => f.affected.map((x) => `gap:${f.id}:${x}`));
        const tools = [...new Set(g.tools)].join(' · ') || '도구 없음';
        // 화면 규칙이 계산한 질문은 그 문장(정확한 수치)을 맨 앞에, GPT 는 문제 · 할 일만 덧붙인다(같은 문장을 되풀이하면 뺀다)
        const more = rule ? g.answer.split(rule.text).join('').trim() : g.answer;
        const text = rule ? (more ? `${rule.text}

${more}` : rule.text) : g.answer;
        return {
          text, answer: { text, rows, nodes, findings: fs.length ? fs : undefined }, links,
          proposals: g.proposals.filter((p) => w.has(p.target)),
          found: g.found?.filter((id) => w.has(id)),
          engine: `대화 모델 ${g.model} · ${tools} · ${(g.took / 1000).toFixed(1)}초${rule ? ' · 화면 규칙 계산 참고' : ''}`,
        };
      }
      const o = await omnifuse(resolved, ont.scope?.ids);
      const engine = o ? `대화 모델 응답 없음 · 옴니퓨즈 ${o.version} · 근거 ${o.items.length} · ${o.took}ms` : '검색 서버에 닿지 않아 화면 규칙으로 답했습니다';
      // 대화 모델 없이 답할 때: 보완 항목 제목을 담은 질문(「조치하기」 · 보완 항목 이름으로 묻기)은 제목 속 낱말을 종류로 읽은 화면 규칙 계산을 쓰지 않는다
      // omnifuse 근거 → 답 목록 줄 · 통제 공백(그래프에 있는 항목만)
      const oRows: AnswerRow[] = (o?.items ?? []).filter((it) => !it.gap && w.has(it.id)).map((it) => ({ id: it.id, path: [], facts: it.line ? [{ text: it.line }] : [] }));
      const oGaps = (o?.items ?? []).filter((it) => it.gap).map((it) => findings.find((f) => `gap:${f.id}` === it.id)).filter((f): f is Finding => !!f);
      // 화면 규칙이 이름 · 종류만 읽은 일반 답인데 omnifuse 가 이름 · 통제 공백을 짚었으면 omnifuse 답이 맞다
      if (a && !namesGap && !(a.generic && o && (oGaps.length || (o.exact ?? []).length))) {
        // 조건 · 개수를 화면 규칙이 정확히 계산한 질문: 그 계산을 답으로, omnifuse 가 함께 찾은 근거는 덧붙인다
        const have = new Set(a.rows.map((r) => r.id));
        const links = a.findings?.flatMap((f) => f.affected.map((x) => `gap:${f.id}:${x}`)) ?? [];
        return { text: a.text, answer: a, links, extra: oRows.filter((r) => !have.has(r.id)), engine: o ? `화면 규칙 계산 + ${engine}` : engine };
      }
      if (o && (oRows.length || oGaps.length)) {
        const nodes = o.focus.filter((id) => w.has(id));
        const links = oGaps.flatMap((f) => f.affected.map((x) => `gap:${f.id}:${x}`));
        return { text: o.answer || `관련 항목 ${oRows.length + oGaps.length}개를 찾았습니다.`, answer: { text: o.answer, rows: oRows, nodes, findings: oGaps.length ? oGaps : undefined }, links, engine };
      }
      // 근거가 없으면 이름이 맞는 항목으로 간다
      const first = searchObjects(w, resolved, 1)[0];
      if (first) {
        onSelect(first.id);
        return { text: `「${first.title}」(${first.sub})로 이동했습니다.`, engine };
      }
      return { text: failed !== null ? `${LATE}${failed ? ` (${failed})` : ''}` : NOT_READ, examples: samples, engine };
    })()));
  };

  // 바깥에서 넣은 질문(같은 것을 두 번 넣지 않는다)
  useEffect(() => {
    if (!intent || intent.id === lastIntent) return;
    lastIntent = intent.id;
    run(intent.text, intent.answer);
  }, [intent]); // eslint-disable-line react-hooks/exhaustive-deps

  // 고른 항목의 이어 묻기: 답이 있는 것만, 건수와 함께
  const follow = useMemo(() => {
    if (!sel) return [];
    const out: { q: string; label: string; n: number }[] = [];
    const own = (a: Answer | null) => !!a && a.text.includes(`「${sel.title}」`);
    const gaps = selGaps().length;
    if (gaps) out.push({ q: `${sel.title} 보완 항목`, label: '보완 항목', n: gaps });
    if (selOps.length) out.push({ q: '조치', label: '조치', n: selOps.length });
    const near = new Map<string, number>();
    w.links.forEach((l) => { const o = l.from === sel.id ? w.get(l.to) : l.to === sel.id ? w.get(l.from) : undefined; if (o && o.type !== sel.type) near.set(o.type, (near.get(o.type) ?? 0) + 1); });
    for (const word of [...near.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => OT[t]?.label).filter((x): x is string => !!x)) {
      if (out.length > FOLLOW_MAX) break;
      const a = ask(w, findings, `${sel.title} 의 ${word}`);
      if (own(a) && a!.rows.length) out.push({ q: `${sel.title} 의 ${word}`, label: word, n: a!.rows.length });
    }
    return out;
  }, [sel, w, findings, selOps]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickHit = (id: string) => { setText(''); setDrop(false); setHit(-1); onSelect(id); };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setDrop(false); setHit(-1); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (!hits.length) return;
    e.preventDefault();
    setDrop(true);
    setHit((i) => (e.key === 'ArrowDown' ? (i + 1) % hits.length : i <= 0 ? hits.length - 1 : i - 1));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (drop && hit >= 0 && hit < hits.length) { pickHit(hits[hit].id); return; }
    run(text);
  };
  const toggle = (id: number) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const clearAll = () => { setMsgs(() => []); setActive(null); onFocus(null); };

  const renderMsg = (m: Msg) => {
          if (m.who === 'me') return <div key={m.id} data-mid={m.id} className="msg me"><p className="chat-text">{m.text}</p></div>;
          const a = m.answer;
          const all = open.has(m.id) || !!m.full;
          const fs = a?.findings ?? [];
          const rows = a?.rows ?? [];
          const rest = Math.max(fs.length, rows.length) - LIST;
          const on = active === m.id && focused;
          return (
            <div data-ui-id="ao-chat-answer" key={m.id} data-mid={m.id} className={`msg bot ${on ? 'active' : ''} ${!side && a && a.nodes.length && !on ? 'reshow' : ''}`} title={!side && a && a.nodes.length && !on ? '누르면 이 답을 그래프에 다시 표시합니다' : undefined} onClick={(e) => { if (a && a.nodes.length && !on && !(e.target as HTMLElement).closest('button')) show(m); }}>
              {(m.found?.length ?? 0) > 0 && (
                <div className="chat-found">
                  <span className="chat-found-head">찾은 항목</span>
                  {m.found!.filter((id) => w.has(id)).map((id, k) => (
                    <button data-ui-id="ao-chat-found" key={id} type="button" className="chat-found-item" onClick={() => onSelect(id)}>
                      <span className="chat-num" aria-label={`근거 ${k + 1}`}>{k + 1}</span>{w.get(id)!.title}<span className="muted"> · {OT[w.get(id)!.type]?.label ?? w.get(id)!.type}</span>
                    </button>
                  ))}
                </div>
              )}
              {m.pending
                ? <div className="chat-typing" role="status" aria-label="답을 기다리는 중"><span /><span /><span /></div>
                : <p className="chat-text">{m.text}</p>}
              {fs.length > 0 && (
                <ul className="chat-list">
                  {(all ? fs : fs.slice(0, LIST)).map((f) => {
                    const target = [f.anchor, ...f.affected].find((x): x is string => !!x && w.has(x));
                    return (
                      <li key={f.id}>
                        <button data-ui-id="ao-chat-gap" type="button" className="chat-row" title={f.fix} disabled={!target} onClick={() => target && onSelect(target)}>
                          <span className={`chat-sev ${f.severity === 'high' ? 'bad-text' : 'muted'}`}>{SEVERITY_LABEL[f.severity]}</span>
                          <span className="chat-name">{f.title}</span>
                        </button>
                        {/* 근거 판(코드 사실의 판 확인) · 일부만 읽은 원본으로 낸 보완 항목 */}
                        {basisNoteOf(w, f) || partialNoteOf(f) ? <div className="muted sm">{[basisNoteOf(w, f), partialNoteOf(f)].filter(Boolean).join(' · ')}</div> : null}
                      </li>
                    );
                  })}
                </ul>
              )}
              {rows.length > 0 && (() => {
                // 줄마다 같은 종류 · 같은 설명이면 목록 위에 한 번만 쓰고 줄에는 다른 것만 남긴다
                const live = rows.filter((r) => w.has(r.id));
                const factOf = (r: AnswerRow) => (r.facts.find((f) => f.bad) ?? r.facts[0])?.text ?? '';
                const t0 = live[0] ? w.get(live[0].id)!.type : '';
                const sameType = live.length > 1 && live.every((r) => w.get(r.id)!.type === t0);
                const sameFact = live.length > 1 && !!factOf(live[0]) && live.every((r) => factOf(r) === factOf(live[0]));
                return (
                  <>
                    {(sameType || sameFact) && <div className="chat-list-cap">{[sameType ? `모두 ${OT[t0]?.label ?? t0}` : '', sameFact ? factOf(live[0]) : ''].filter(Boolean).join(' · ')}</div>}
                    <ul className="chat-list">
                      {(all ? live : live.slice(0, LIST)).map((r) => {
                        const o = w.get(r.id)!;
                        const sub = [sameType ? '' : OT[o.type]?.label ?? o.type, sameFact ? '' : factOf(r)].filter(Boolean).join(' · ');
                        return (
                          <li key={r.id}>
                            <button data-ui-id="ao-chat-row" type="button" className={`chat-row ${selected === r.id ? 'on' : ''}`} onClick={() => onSelect(r.id)}>
                              <span className="chat-name">{o.title}</span>
                              {sub && <span className="chat-sub">{sub}</span>}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                );
              })()}
              {rest > 0 && (
                <div className="chat-foot">
                  <button data-ui-id="ao-chat-more" type="button" className="btn-text sm" onClick={() => toggle(m.id)}>{all ? '접기' : `${count(rest)}개 더 보기`}</button>
                </div>
              )}
              {m.extra && m.extra.length > 0 && (
                <details className="chat-extra">
                  <summary>함께 찾은 근거 {count(m.extra.length)}</summary>
                  <ul className="chat-list">
                    {m.extra.slice(0, 12).map((r) => {
                      const o = w.get(r.id);
                      return o ? (
                        <li key={r.id}>
                          <button data-ui-id="ao-chat-row" type="button" className={`chat-row ${selected === r.id ? 'on' : ''}`} onClick={() => onSelect(r.id)}>
                            <span className="chat-name">{o.title}</span>
                            <span className="chat-sub">{OT[o.type]?.label ?? o.type}{r.facts[0] ? ` · ${r.facts[0].text}` : ''}</span>
                          </button>
                        </li>
                      ) : null;
                    })}
                  </ul>
                </details>
              )}
              {m.proposals && m.proposals.length > 0 && (
                <div className="chat-proposals">
                  <div className="chat-proposals-head">제안 조치</div>
                  {m.proposals.filter((pp) => w.has(pp.target)).map((pp) => {
                    // 바로 가기 조작(대상 없이 여는 「새 정책」 등)은 그 항목으로 채워 연다
                    const def = opById(pp.op);
                    const star = !!def?.types.includes('*');
                    const gone = (m.done ?? []).includes(pkey(pp)) || !!m.stale;
                    const vals = valuesText(pp);
                    return (
                    <div key={pkey(pp)} className={`chat-proposal ${gone ? 'done' : ''}`}>
                      <div className="chat-proposal-title"><b>{pp.label}</b><span className="chat-sub"> · {w.get(pp.target)!.title}</span></div>
                      {vals && <div className="chat-proposal-vals">{vals}</div>}
                      <div className="chat-proposal-why">{pp.reason}</div>
                      {!gone && (
                        <div className="chat-proposal-acts">
                          <button type="button" data-ui-id={product ? 'ao-chat-proposal-open' : 'ao-chat-proposal-apply'} className="btn primary sm chat-apply" onClick={() => applyProposal(m.id, pp)}>{product ? '관리 화면에서 처리' : '적용'}</button>
                          {product ? null : star
                            ? <OpButton ont={ont} op={pp.op} target={null} actor={ownerOf(w, pp.target)} preset={def ? { ...presetFor(def, w.get(pp.target)!), ...(pp.values ?? {}) } : undefined} className="chat-op" label="입력 창에서" onDone={afterOp} />
                            : <button type="button" className="chat-op" onClick={() => onScreen({ focus: pp.target, op: pp.op, preset: pp.values })}>화면에서 보기</button>}
                        </div>
                      )}
                      {gone && <div className="chat-proposal-done">{(m.done ?? []).includes(pkey(pp)) ? '처리함' : '새 제안으로 바뀜'}</div>}
                    </div>
                    );
                  })}
                  {!m.stale && (m.proposals ?? []).some((pp) => w.has(pp.target) && !(m.done ?? []).includes(pkey(pp))) && (
                    <div className="chat-proposal-hint">{product
                      ? '[관리 화면에서 처리]를 누르거나 「응」 · 「진행해」라고 하면 그 일을 하는 제품 관리 화면이 열리고, 「취소」라고 하면 그만둡니다. 다른 값으로 바꾸려면 그 값을 입력하십시오.'
                      : '[적용]을 누르거나 「적용해」 · 「응」이라고 하면 바로 바뀌고, 「취소」라고 하면 그만둡니다. 다른 값으로 바꾸려면 그 값을 입력하십시오. 이 관제 안의 변경이며 제품에는 보내지 않습니다.'}</div>
                  )}
                </div>
              )}
              {(() => {
                // 조치하기: 설정 · 운영으로 고칠 수 있는 공백이 있으면 그 공백을, 아니면 찾은 항목을 고쳐 달라고 묻는다(제품 보강만 필요한 공백에는 내지 않는다)
                if (m.pending || m.proposals?.length) return null;
                const fix = fs.find((f) => f.kind !== 'product');
                const item = !fs.length && m.found?.length ? w.get(m.found[0]) : undefined;
                if (!fix && !item) return null;
                return <button data-ui-id="ao-chat-cta" type="button" className="chat-cta" onClick={() => run(fix ? `「${fix.title}」 고쳐줘` : `「${item!.title}」 고칠 것 있으면 고쳐줘`)}>조치하기</button>;
              })()}
              {m.decide && m.decide.filter((id) => w.has(id)).map((id) => (
                <div key={id} className="chat-decide">
                  <div className="chat-decide-head">
                    <span className={`chat-decide-state ${w.get(id)!.props.status === 'pending' ? 'wait' : ''}`}>{fmtValue('ApprovalRequest', 'status', w.get(id)!.props.status)}</span>
                    <span className="chat-name">{w.get(id)!.title}</span>
                    <span className="chat-sub">{String(w.get(id)!.props.summary ?? '')}</span>
                  </div>
                  <DecideBar ont={ont} request={id} compact />
                </div>
              ))}
              {m.engine && <div className="chat-engine">{m.engine}</div>}
              {m.ops && w.has(m.ops.target) && (
                <div className="chat-ops">
                  {(() => {
                    // 제품 화면(탭)별로 묶어 보인다. 제품 화면에 없는 조치는 맨 뒤에 따로
                    const t = w.get(m.ops!.target) ?? null;
                    const defs = m.ops!.ids.map(opById).filter((d): d is OpDef => !!d);
                    const groups = opGroups(defs, (d) => ({ w, target: d.types.includes('*') ? null : t, actor: null }));
                    return groups.flatMap((g) => [
                      ...(groups.length > 1 && g.title ? [<div key={`head:${g.menu ?? g.title}`} className="chat-ops-head" title={g.menu ?? undefined}>{g.title}</div>] : []),
                      ...g.defs.map((d) => (
                        <OpButton key={d.id} ont={ont} op={d.id} target={m.ops!.target} className="chat-op" auto={m.ops!.auto === d.id && !autoUsed.has(m.id)} onAuto={() => autoUsed.add(m.id)} onDone={afterOp} />
                      )),
                    ]);
                  })()}
                </div>
              )}
              {m.examples && (
                <div className="chat-examples">
                  {m.examples.map((s) => <button data-ui-id="ao-chat-example" key={s} type="button" className="chat-example" onClick={() => run(s)}>{s}</button>)}
                </div>
              )}
            </div>
          );
  };
  const pick = sel ? (
        <div className="chat-pick" aria-label="고른 항목">
          <div className="chat-pick-head">
            <span className="chat-pick-type">{OT[sel.type]?.label ?? sel.type}</span>
            <b className="chat-pick-name" title={sel.title}>{sel.title}</b>
            <button data-ui-id="ao-chat-unselect" type="button" className="icon-btn" aria-label="선택 해제" onClick={() => onSelect(null)}>×</button>
          </div>
          {ont.summaries.get(sel.id)?.sub ? <div className="chat-pick-sub">{ont.summaries.get(sel.id)!.sub}</div> : null}
          <div className="chat-pick-acts">
            {follow.map((f) => (
              <button data-ui-id="ao-chat-follow" key={f.q} type="button" className={`chat-follow ${f.label === '보완 항목' ? 'gap' : f.label === '조치' ? 'act' : ''}`} onClick={() => run(f.q)}>{f.label} {count(f.n)}</button>
            ))}
            <span className="chat-pick-right">
              <button data-ui-id="ao-chat-detail" type="button" className="chat-follow chat-detail" onClick={() => onScreen({ focus: sel.id })}>관리 화면</button>
            </span>
          </div>
        </div>
      ) : null;
  // 그래프 위 답 카드: 평소에는 이번 질문과 그 답만, 「대화 N」 을 누르면 지난 대화까지
  const asked = msgs.filter((m) => m.who === 'me').length;
  const lastAsk = msgs.map((m) => m.who).lastIndexOf('me');
  const shown = history ? msgs : msgs.slice(Math.max(0, lastAsk));

  const form = (
    <form data-ui-id="ao-chat-form" className="chat-form" onSubmit={submit} role="search">
      {drop && hits.length > 0 && (
        <div className="chat-drop" role="listbox" id="chat-drop">
          {hits.map((h, i) => (
            <button data-ui-id="ao-chat-hit" key={h.id} type="button" role="option" aria-selected={i === hit} className={`chat-hit ${i === hit ? 'on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pickHit(h.id)}>
              <span>{h.title}</span><span className="muted sm">{h.sub}</span>
            </button>
          ))}
        </div>
      )}
      {asked > 0 && (
        <button data-ui-id="ao-chat-history" type="button" className="chat-hist" aria-expanded={card && history} title={card && history ? '이번 답만 보기' : '지난 대화 펼치기'} onClick={() => { setHistory(!(card && history)); setCard(true); }}>대화 {count(asked)} {card && history ? '▾' : '▴'}</button>
      )}
      <input data-ui-id="ao-chat-input"
        ref={input}
        className="chat-input"
        value={text}
        placeholder={sel ? `「${sel.title}」에 이어 묻기. 예: 보완 항목` : '예: 외부 모델을 쓰는 에이전트 중 위험도 평가가 없는 에이전트는?'}
        aria-label={`${host().name} 질문`}
        role="combobox"
        aria-expanded={drop && hits.length > 0}
        aria-controls="chat-drop"
        autoComplete="off"
        onChange={(e) => { setText(e.target.value); setDrop(true); setHit(-1); }}
        onBlur={() => setDrop(false)}
        onKeyDown={onKey}
      />
      <button data-ui-id="ao-chat-send" type="submit" className="chat-arrow" disabled={!text.trim()} aria-label="보내기" title="보내기"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
    </form>
  );
  const showCard = (side || card) && (msgs.length > 0 || !!sel);
  return (
    <div className={`chat ${side ? 'side' : 'dock'}`}>
      {showCard && (
        <div className={side ? 'chat-pane' : 'chat-card'} role="region" aria-label={`${host().name} 답`}>
          {!side && cardSize && <ResizeHandle size={cardSize} label="답 카드 너비" />}
          <div className="chat-head">
            <b><span className="chat-card-dot" aria-hidden="true" />{!side && focused && active !== null ? '그래프 표시 결과' : host().name}</b>
            <span className="chat-head-acts">
              {msgs.length > 0 && <button data-ui-id="ao-chat-clear" type="button" className="btn-text sm" onClick={clearAll}>대화 초기화</button>}
              {!side && <button data-ui-id="ao-chat-card-close" type="button" className="icon-btn" aria-label="답 카드 닫기" title="닫기(지난 대화는 아래 「대화」 에서 다시 엽니다)" onClick={() => setCard(false)}>×</button>}
            </span>
          </div>
          {msgs.length > 0 && <div className="chat-log" ref={log} aria-live="polite">{shown.map(renderMsg)}</div>}
          {pick}
        </div>
      )}
      <div className="chat-bar">
        {msgs.length === 0 && !sel && (
          <div className="chat-intro">
            <p>{side ? '관리 항목이나 현황을 질문하십시오. 결과와 관련 관리 화면을 함께 표시합니다.' : product ? '이름이나 관리 질문을 입력하면 답을 그래프에 표시하고, 조치가 필요한 항목은 그 관리 화면을 엽니다.' : '이름이나 관리 질문을 입력하면 답을 그래프에 표시하고, 조치도 바로 할 수 있습니다.'}</p>
            <div className="chat-chips">
              {samples.map((x) => <button data-ui-id="ao-chat-chip" key={x} type="button" className="chat-chip" onClick={() => run(x)}>{x}</button>)}
            </div>
          </div>
        )}
        {form}
      </div>
    </div>
  );
}
