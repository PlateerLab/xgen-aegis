/**
 * Ask the chat server (server/, LLM tool calling) and get the same Answer shape as the graph-only `ask`.
 * The server names actions by id; they are matched back to the actions the item allows here.
 * When the server cannot be reached, the graph-only answer is returned instead.
 */

import { ask as askLocal, type Answer, type Words } from './ask.ts';
import type { Operations } from './operations.ts';
import type { Finding } from './rules.ts';

interface ServerAnswer {
  answer: string;
  found: string[];
  /** the items the answer rests on; control gaps are `gap:<rule>` */
  items: { id: string }[];
  list: { id: string }[];
  proposals: { target: string; op: string; label: string; reason: string; values?: Record<string, unknown> }[];
}

export async function askServer(url: string, ops: Operations, findings: Finding[], question: string, opt: { selected?: string | null; history?: { role: string; text: string; proposals?: unknown[] }[]; labels?: Record<string, string>; words?: Words; timeoutMs?: number } = {}): Promise<Answer> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opt.timeoutMs ?? 45000);
  try {
    const r = await fetch(`${url.replace(/\/$/, '')}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: question, selected: opt.selected ?? null, history: opt.history ?? [] }),
      signal: ctl.signal,
    });
    if (!r.ok) throw new Error(`server ${r.status}`);
    const s = (await r.json()) as ServerAnswer;
    const g = ops.graph;
    return {
      text: s.answer,
      found: s.found.filter((x) => g.has(x)),
      list: s.list.map((x) => x.id).filter((x) => g.has(x)),
      findings: findings.filter((f) => s.items.some((x) => x.id === `gap:${f.rule}`)),
      // an action's one input is the field `value` (the server reads the graph's actions that way)
      proposals: s.proposals.flatMap((p) => {
        const action = ops.actionsFor(p.target).find((a) => a.id === p.op);
        return action ? [{ target: p.target, action, reason: p.reason, ...(p.values?.value !== undefined ? { input: p.values.value } : {}) }] : [];
      }),
    };
  } catch {
    return askLocal(ops, findings, question, opt.labels, opt.words);
  } finally {
    clearTimeout(timer);
  }
}
