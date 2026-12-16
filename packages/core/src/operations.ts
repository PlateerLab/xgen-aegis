/**
 * One call to plug the console into a host: read through the adapter, read the lists of screens no source covers, build the graph,
 * find which source makes which type, link the host's screens to types, and bind every write action of every screen.
 * Re-run `load()` whenever the host may have changed.
 */

import { actionsFor, bindActions, collectionActions, decide, propose, type Action, type ApprovalPolicy, type Mode, type Proposal } from './actions.ts';
import type { HostAdapter } from './adapter.ts';
import { Graph, type Item, type Snapshot } from './graph.ts';
import { dropCoveredLists, listGraph, readLists } from './lists.ts';
import { discoverProvenance, type Provenance, type RawRead } from './provenance.ts';
import { linkScreens, screenOf, type Menu, type Screen } from './screens.ts';

export interface LoadOptions {
  /** mock (default): approving simulates and nothing is sent to the host. live: approving calls the host through the adapter. */
  mode?: Mode;
  /** Who may approve what (default: an action that cannot be undone needs a named approver). */
  policy?: ApprovalPolicy;
}

export interface Operations {
  /** In mock mode, simulated changes are applied here (through the adapter's simulate) and the graph is replaced. */
  graph: Graph;
  mode: Mode;
  /** Proposals approved in mock mode, in order. */
  simulated: Proposal[];
  screens: Screen[];
  menus: Menu[];
  provenance: Provenance;
  urls: RawRead['urls'];
  readAt: string;
  /** Screen lists dropped because another source already makes that resource. */
  coveredLists: string[];
  /** Display name of an item type (adapter labels, screen titles for screen lists, else the type). */
  label(type: string): string;
  /** Home screen of an item type. */
  screenOf(type: string): Menu | undefined;
  /** Every write action of a screen, bound to the types whose rows it works on (empty types: an action on the screen). */
  actionsOf(menu: Menu): Action[];
  /** Actions one item allows (from its screens' contracts). */
  actionsFor(item: Item | string): Action[];
  /** Actions on a screen itself (create, run, page settings). */
  collectionActions(menu: Menu): Action[];
  propose(action: Action, target?: Item | string, input?: unknown, reason?: string): Proposal;
  /** Approve or reject. Live: runs the host call through the adapter. Mock: simulates it. The approval policy is checked first. */
  decide(p: Proposal, approve: boolean, by?: string): Promise<Proposal>;
}

export async function load(adapter: HostAdapter, options: LoadOptions = {}): Promise<Operations> {
  const mode = options.mode ?? 'mock';
  const [raw, screens] = await Promise.all([adapter.read(), adapter.screens()]);
  // screens the adapter does not read still have a list: read it (GET only) and keep the rows as items of that screen
  if (adapter.get) {
    const lists = await readLists((p) => adapter.get!(p), screens, adapter.lists);
    Object.assign(raw.data, lists.data);
    Object.assign(raw.urls, lists.urls);
  }
  const listLabels: Record<string, string> = {};
  const toGraph = (r: RawRead): Snapshot => {
    const base = adapter.toGraph(r);
    const l = listGraph(r, base, adapter.lists);
    Object.assign(listLabels, l.labels);
    return { items: [...base.items, ...l.items], links: [...base.links, ...l.links] };
  };
  const coveredLists = adapter.get ? dropCoveredLists(raw, toGraph) : [];
  let snapshot = toGraph(raw);
  const graph = new Graph(snapshot);
  const provenance = discoverProvenance(toGraph, raw);
  const menus = linkScreens(screens, provenance, raw.urls);
  const label = (t: string) => adapter.labels?.[t] ?? listLabels[t] ?? t;
  const bound = bindActions(menus, screens, provenance, raw.urls, (t) => [t, label(t)]);
  const item = (x: Item | string | undefined) => (typeof x === 'string' ? self.graph.get(x) : x);
  const self: Operations = {
    graph,
    mode,
    simulated: [],
    screens,
    menus,
    provenance,
    urls: raw.urls,
    readAt: new Date().toISOString(),
    coveredLists,
    label,
    screenOf: (type) => screenOf(menus, type),
    actionsOf: (m) => bound.get(m.menu) ?? [],
    actionsFor: (x) => {
      const it = item(x);
      return it ? actionsFor(it, menus, bound) : [];
    },
    collectionActions: (m) => collectionActions(m, bound),
    propose: (action, target, input, reason) => propose(action, item(target), input, reason),
    decide: async (p, approve, by) => {
      if (approve && mode === 'live' && !adapter.call) return { ...p, status: 'failed' as const, error: 'This adapter only proposes: it has no call().' };
      const r = await decide(p, approve, (m, path, input, action) => adapter.call!(m, path, input, action), by, { mode, policy: options.policy });
      if (r.status === 'simulated') {
        self.simulated.push(r);
        if (adapter.simulate) {
          snapshot = adapter.simulate(r, snapshot);
          self.graph = new Graph(snapshot);
        }
      }
      return r;
    },
  };
  return self;
}
