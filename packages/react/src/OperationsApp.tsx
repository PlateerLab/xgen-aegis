/**
 * Drop-in governance console for any host: give it an adapter (and your rules), get the host's own menu tree, the graph,
 * one chat box, and the host's screens opened over the graph (80% of it) with their actions. In mock mode (the default) an
 * approved action is simulated: nothing is sent to the host and the change shows in the graph (adapter simulate). In live mode
 * it runs through the adapter, then everything is read again. Saying yes in the chat approves a safe change whose value is decided; a risky one, or
 * one that still needs a value, opens its screen with the action ready instead.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ask as askLocal, evaluate, load, type Operations, type Answer, type ApprovalPolicy, type Finding, type HostAdapter, type Mode, type Proposal, type Rule, type Words } from '@xgen-operations-intelligence/core';
import { OperationsChat, type ChatOpen, type ChatProposal, type ChatTurn } from './OperationsChat.tsx';
import { OperationsGraph } from './OperationsGraph.tsx';
import { OperationsScreen } from './OperationsScreen.tsx';
import { UI, type UiWords } from './words.ts';

export interface OperationsAppProps {
  adapter: HostAdapter;
  rules?: Rule[];
  /** Answer questions (e.g. through the LLM server). Defaults to the graph-only answer. */
  ask?(question: string, ops: Operations, findings: Finding[], history: ChatTurn[]): Promise<Answer>;
  /** Who approves from the chat (kept on the proposal). */
  user?: string;
  /** mock (default): approving simulates, nothing is sent to the host. live: approving calls the host. */
  mode?: Mode;
  /** Who may approve what (default: an action that cannot be undone needs a named approver). */
  policy?: ApprovalPolicy;
  /** Wording of the graph-only answer. */
  answerWords?: Words;
  words?: UiWords;
  title?: string;
  hostBase?: string;
}

interface Open { menu: string; focus?: string | null; action?: string | null; input?: unknown; result?: ChatOpen['result']; id: number }

// display names of every type (adapter labels and screen-list titles), for the graph-only answer
const listLabels = (a: Operations) => Object.fromEntries(a.graph.types().map((t) => [t, a.label(t)]));

export function OperationsApp({ adapter, rules = [], ask, answerWords, words = UI, title = 'Operations Intelligence', hostBase, user = 'chat', mode = 'mock', policy }: OperationsAppProps) {
  const [ops, setOps] = useState<Operations | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<Set<string> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [notes, setNotes] = useState<{ id: number; text: string }[]>([]);
  const [cats, setCats] = useState<Set<string>>(new Set());

  const reload = useCallback(async () => {
    try {
      setOps(await load(adapter, { mode, policy }));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [adapter, mode, policy]);
  useEffect(() => { void reload(); }, [reload]);

  const findings = useMemo(() => (ops ? evaluate(ops.graph, rules) : []), [ops, rules]);
  // the host menu tree, as the host orders it
  const tree = useMemo(() => {
    const m = new Map<string, { page: string; menu: string }[]>();
    for (const x of ops?.menus ?? []) {
      const [cat, page] = x.menu.includes(' > ') ? x.menu.split(' > ') : ['', x.menu];
      m.set(cat, [...(m.get(cat) ?? []), { page, menu: x.menu }]);
    }
    return [...m.entries()];
  }, [ops]);

  if (error) return <div className="ops-app ops-pad">{error}</div>;
  if (!ops) return <div className="ops-app ops-pad">{words.thinking}</div>;

  const openTarget = (t: ChatOpen) => {
    const item = t.focus ? ops.graph.get(t.focus) : undefined;
    // an answer's items open on the screen of the type most of them are
    const counts = new Map<string, number>();
    (t.result?.ids ?? []).forEach((id) => { const x = ops.graph.get(id); if (x) counts.set(x.type, (counts.get(x.type) ?? 0) + 1); });
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    // the screen that holds the action (an item can show on several), else the item's home screen
    const menu = t.menu ?? (item && t.action ? ops.menus.find((m) => m.types.includes(item.type) && ops.actionsOf(m).some((a) => a.id === t.action))?.menu : undefined) ?? (item ? ops.screenOf(item.type)?.menu : undefined) ?? (top ? ops.screenOf(top)?.menu : undefined);
    if (item) setSelected(item.id);
    if (menu) setOpen({ menu, focus: item?.id ?? null, action: t.action ?? null, input: t.input, result: t.result, id: Date.now() });
  };
  const outcome = (r: Proposal) => {
    const what = `${r.action.label}${r.target ? ` · ${ops.graph.get(r.target)?.title ?? r.target}` : ''}${r.input !== undefined ? ` → ${String(r.input)}` : ''}`;
    const head = { applied: words.applied, simulated: words.simulated, rejected: words.rejected, blocked: words.blocked }[r.status as string] ?? words.failed;
    return `${head}: ${what}${r.error ? ` (${r.error})` : ''}`;
  };
  // after a decision: live reads the host again; mock keeps the simulated graph (reading again would drop it)
  const settle = async (r: Proposal) => {
    if (r.status === 'applied') await reload();
    if (r.status === 'simulated' && ops) setOps({ ...ops });
  };
  const decide = async (p: Proposal, approve: boolean) => {
    const r = await ops.decide(p, approve, user);
    setProposals((ps) => ps.map((x) => (x.id === p.id ? r : x)));
    setNotes((n) => [...n, { id: Date.now(), text: outcome(r) }]);
    await settle(r);
  };
  // yes from the chat: a safe change with its value runs now; a risky one or one without a value waits on its screen
  const applyFromChat = async (c: ChatProposal): Promise<string> => {
    const needs = c.action.input !== 'none' && c.input === undefined;
    if (c.action.risky || needs) {
      openTarget({ focus: c.target, action: c.action.id, input: c.input });
      return `${words.proposed} ${c.action.label} · ${ops.graph.get(c.target)?.title ?? c.target}`;
    }
    const r = await ops.decide(ops.propose(c.action, c.target, c.input, c.reason), true, user);
    setProposals((ps) => [...ps, r]);
    await settle(r);
    return outcome(r);
  };
  const menu = open ? ops.menus.find((m) => m.menu === open.menu) : undefined;

  return (
    <div className="ops-app">
      <nav className="ops-nav" aria-label={words.menu}>
        <div className="ops-nav-title">{title}</div>
        <button type="button" className={`ops-nav-self ${open ? '' : 'on'}`} onClick={() => { setOpen(null); setFocus(null); }}>{words.self}</button>
        {tree.map(([cat, pages]) => (
          <div key={cat || '_'} className="ops-nav-sec">
            {cat && <button type="button" className="ops-nav-cat" aria-expanded={cats.has(cat)} onClick={() => setCats((s) => { const n = new Set(s); if (n.has(cat)) n.delete(cat); else n.add(cat); return n; })}>{cat}</button>}
            {(!cat || cats.has(cat)) && pages.map((p) => (
              <button key={p.menu} type="button" className={`ops-nav-item ${open?.menu === p.menu ? 'on' : ''}`} onClick={() => {
                const m = ops.menus.find((x) => x.menu === p.menu)!;
                setFocus(new Set(m.types.flatMap((t) => ops.graph.ofType(t).map((x) => x.id))));
                setOpen({ menu: p.menu, id: Date.now() });
              }}>{p.page}</button>
            ))}
          </div>
        ))}
      </nav>
      <main className="ops-stage">
        <OperationsGraph ops={ops} findings={findings} focus={focus} selected={selected} onSelect={(id) => setSelected(id)} onClear={() => { setFocus(null); setSelected(null); }} />
        {menu && open && (
          <OperationsScreen key={open.id} ops={ops} menu={menu} findings={findings} proposals={proposals} focus={open.focus} action={open.action} input={open.input} result={open.result} hostBase={hostBase} words={words}
            onPropose={(p) => { setProposals((ps) => [...ps, p]); setNotes((n) => [...n, { id: Date.now(), text: `${words.proposed} ${p.action.label}` }]); }}
            onDecide={(p, ok) => void decide(p, ok)} onSelect={setSelected} onClose={() => setOpen(null)} />
        )}
      </main>
      <aside className="ops-side">
        <OperationsChat ops={ops} words={words} notes={notes} onFocus={(ids) => setFocus(ids.length ? new Set(ids) : null)} onSelect={setSelected} onOpen={openTarget} onApply={applyFromChat}
          ask={(q, history) => (ask ? ask(q, ops, findings, history) : Promise.resolve(askLocal(ops, findings, q, { ...listLabels(ops), ...adapter.labels }, answerWords)))} />
      </aside>
    </div>
  );
}
