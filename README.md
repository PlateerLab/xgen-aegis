# XGEN Operations Intelligence (운영 인텔리전스)

**AI governance, management and control in one knowledge graph, done by chat.**

In XGEN this is the **Operations Intelligence** (운영 인텔리전스) menu: every element an XGEN admin manages, linked in one
knowledge graph and looked up, analysed, managed and controlled in plain language.

![XGEN Operations Intelligence: one installation's governance on one orbit graph, asked from the bar below](docs/images/graph.png)

An AI platform spreads its governance over many admin screens: who may build and share agents, which models and tools they
use, what needs approval, token limits, policies, and what is failing right now. It plugs into the platform's admin
console through one adapter and puts all of it into **one knowledge graph**: users, roles, agents, models, tools, data, approval
rules, policies, and the platform's own health (services, error logs, alerts), linked to each other. An admin then works from
**one chat box** instead of hopping between screens:

- **Ask** anything about it ("which shared agents use an external model?", "why is Policy checker failing?", "is any service
  down?") and see the answer lit up in the graph, with what was found and the exact list. The answer pops up over the graph as
  the console's own screen with just those rows and their actions (or the proposal's row with the action ready), so the work
  happens where you are looking; the whole screen is one click away.
- **Find gaps**: your governance rules run over the graph and say what is open and what would close it.
- **Act**: an answer that can fix something shows the change itself (*Approval required: false → true*). Say "yes" (or press
  Apply) and a safe change with a decided value goes through; say "no" to drop it, or just say the other value ("make it off
  instead"). Anything that cannot be undone, or still needs a value, opens the console's own screen over the graph (80% of it)
  with the action filled in, and a person approves there. Nothing changes without a person saying so, and by default nothing
  reaches the host at all: approving is simulated until you switch to live (see [Mock and live](#mock-and-live)). An answer
  that finds a control gap but proposes nothing offers one **Fix it** button.
- **Diagnose** without reading server logs: error logs and alerts are items in the same graph, linked to the agents they hit
  and the services they came from.
- **Trace activity**: the last 30 days of logins, approvals, admin actions, alerts and failures are items too, linked to the
  person who acted and what they acted on ("who changed role permissions last week?").

There is no hand-written menu or action table. The library learns the console's screens from the console:

- **Screens and menus** come from *screen contracts* (one small file per admin screen: title, route, and the API each UI
  element calls) and the console's menu tree.
- **Which screen manages which item type** is found by experiment: drop one API source, rebuild the graph, see which types
  change. A source whose rows are a type's items (it makes some of them, or changes most of them) is its home; a summary that
  only adds a count to a few items is not. The screen that reads *and writes* that source is its management screen, and a
  screen's own list makes that screen the home of its rows. A list behind a filter or a picker (the owner dropdown on an agents
  page) does not put users on that page, unless it is the only list the page has (some consoles label a list with the search
  box that loads it).
- **Every screen has something.** A screen the adapter does not read still has a list in its contract: with an optional
  `get(path)` the library reads it (GET only) and keeps the rows as items of that screen, with only safe columns (ids, numbers, flags,
  short words; no secrets, contact details, free text, names or bodies), rows keyed by their own id, and id columns linked to the
  items they point at. A list that repeats a resource another source already makes is dropped. A screen with nothing to list
  still shows up with its actions.
- **Actions** are every write API in every contract (`PUT`, `POST`, `DELETE`). One with a path param works on the rows of the
  type whose source is that resource (when a root source makes several types, the one named in the operation wins); the rest
  are actions on the screen itself. A save endpoint many pages share (one "save setting" API behind switches on several pages)
  works on rows only on the home screen of its type; elsewhere it is that page's button.

```mermaid
flowchart LR
  H[(Admin console APIs)] -- read --> A[Adapter]
  C[Screen contracts + menu tree] -- scan --> A
  A --> G[Graph]
  G --> P[Provenance: source → types]
  P --> S[Screens → types]
  G --> R[Rules → control gaps]
  S & R --> Q[Chat: found · list · proposals]
  Q --> M[Console screen over the graph]
  M -- propose → approve --> A
  A -- call --> H
```

## Screens

The XGEN console (`apps/console`), shown with its built-in example data (`apps/console/src/cases/geny.ts`). The UI is in Korean.

**Ask.** The answer card (top right) numbers what it found, the same numbers light up on the graph, and the console's own
screen opens over the graph with just those rows and their actions.

![An answer with the console's screen opened over the graph](docs/images/answer.png)

**Find gaps.** Governance rules run over the graph; each control gap has a severity and says how it closes (a setting, a
product change, or an operations task).

![Control gaps with severity and how each one closes](docs/images/gaps.png)

**See the schema.** Object types, their properties and where each value is read from, link types, actions, rules and
integrity checks.

![The schema: object types, properties and their sources](docs/images/schema.png)

## Try it

```bash
npm install
npm test                 # core and scan
npm run demo             # http://localhost:5288, a stand-in console with agents, models, users, approval rules
```

The demo console lives in the page (`examples/demo/host.ts`): its API handler, its screen contracts, its menu tree and its
adapter. Ask *"how many Agent"*, press **Fix it**, then say *"yes"*, and watch the gap close. Open *System › Audit log* (a
screen no adapter source reads: its list is read through `get`) or *System › Cache* (nothing to list, one action).
Or ask *"which tools does Shell helper use"* and follow the proposal, or *"why is Policy checker failing? error group"* to see
the failure trace to the error group and the service that is down.

## Packages

| Package | What it does |
|---|---|
| `@xgen-operations-intelligence/core` | Graph, adapter contract, provenance, screen linking, actions and approval, rules, graph-only answers, export for the server. No dependencies. |
| `@xgen-operations-intelligence/scan` | Reads screen contracts and the menu tree from a git ref of the console's repo (the working tree is not touched). CLI `ops-intel-scan`. |
| `@xgen-operations-intelligence/react` | `<OperationsApp adapter rules />`: the console's menu tree, the graph, the chat, and console screens opened over the graph. The parts (`OperationsGraph`, `OperationsChat`, `OperationsScreen`) work on their own. |
| `server/` (`xgen-operations-intelligence-server`, Python) | OmniFuse search over the graph and LLM tool calling (any OpenAI-compatible endpoint). Read tools only; actions are proposed, never run. |
| `apps/console` | The full XGEN Operations Intelligence console for an XGEN installation: the XGEN adapter (admin APIs, infrastructure, logs and alerts), its governance rules, the Korean question engine, mock management actions, and the collectors that read an installation (GET only). One install file says which installation it reads; see [apps/console](apps/console/README.md). |

Packages ship TypeScript sources: use a bundler (Vite, webpack, esbuild), or Node 22.18+ which runs `.ts` directly.

## Plug it in

```ts
import type { HostAdapter } from '@xgen-operations-intelligence/core';
import { screensFromContracts } from '@xgen-operations-intelligence/scan';

export const adapter: HostAdapter = {
  // Read the same APIs the console's screens call. Keep the path each source came from.
  async read() {
    const urls = { agents: '/api/admin/agents/list', rules: '/api/admin/approval/rules' };
    const data = Object.fromEntries(await Promise.all(Object.entries(urls).map(async ([k, u]) => [k, await get(u)])));
    return { data, urls };
  },
  // Turn what was read into items and links. Give items a ref (source + key) so actions can address them.
  toGraph({ data }) {
    const items = data.agents.items.map((a) => ({ id: `agent:${a.id}`, type: 'Agent', title: a.name, props: { shared: a.shared }, ref: { source: 'agents', key: a.id } }));
    return { items, links: [] };
  },
  // The console's screens (or read them once with ops-intel-scan and load the JSON).
  async screens() { return screensFromContracts(CONTRACTS, MENU_TREE); },
  // Run an approved action. You know the console's API, so you build the request body.
  async call(method, path, input, action) { return send(method, path, bodyFor(action.operation, input)); },
  // Optional: one GET, so the library can read the lists of screens read() does not cover.
  async get(path) { return get(path); },
  lists: { rows: 30, named: true },   // named: false numbers the rows instead of showing their names (for a public deployment)
  labels: { Agent: 'Agent' },
};
```

```tsx
import { OperationsApp } from '@xgen-operations-intelligence/react';
import '@xgen-operations-intelligence/react/operations.css';

<OperationsApp adapter={adapter} rules={RULES} />
```

Logs and health are items like any other: read the console's log and status APIs in `read()` and turn them into, say,
`ErrorGroup` items (same level, exception and function) linked to the agents they hit and the services they came from, and
`Service` items with their health (see `examples/demo/host.ts`). The chat can then answer "why is this agent failing" from the
same graph, and the screen that reads those logs becomes their management screen like any other.

Rules are your governance policy, as code over the graph:

```ts
const RULES: Rule[] = [{
  id: 'share-without-approval', title: 'Agents on external models are shared without approval', severity: 'high',
  fix: 'Require approval before an agent is shared.', closeWith: ['Approval required'], closeValue: true,
  check: (g) => g.ofType('Agent').filter((a) => a.props.shared && g.out(a.id, 'uses').some((m) => m.props.external)).map((a) => a.id),
}];
```

`closeWith` names the action label that closes the gap and `closeValue` the value it is given; the chat offers it on the
affected items with that value, and asking about the gap by name ("Fix this: ...") answers with those proposals.

### Mock and live

The console starts in **mock** mode: approving a proposal sends nothing to the host. The proposal is marked `simulated` with the
call it would have made, and if the adapter has `simulate(proposal, snapshot)` the graph shows the change, so gaps can be seen
closing before anything is touched. Switch to **live** when you mean it: approving then calls the host through `call()`.

An **approval policy** is checked before anything runs, in both modes. The default lets an action that cannot be undone
(delete, run) go ahead only with a named approver; pass your own to say who may approve what:

```ts
const ops = await load(adapter, {
  mode: 'live',
  policy: (p, by) => (p.action.risky && !admins.includes(by ?? '') ? { allow: false, reason: 'Only an admin approves this.' } : { allow: true }),
});
// <OperationsApp adapter={adapter} rules={RULES} mode="live" policy={...} user={currentUser} />
```

A proposal the policy stops is `blocked` with the reason; nothing runs.

## Screen contracts

One per admin screen, next to the screen in the console's repo. Elements can sit anywhere in the object (under views, tabs);
every object with a `uiId` counts.

```ts
export default {
  featureId: 'approval-rules',
  title: 'Approval rules',
  route: '/admin?view=approval-rules',
  elements: [
    { uiId: 'rules', role: 'table', name: 'Rule table', permissions: ['admin.approval:read'],
      api: { method: 'GET', path: '/api/admin/approval/rules', operation: 'listRules' } },
    { uiId: 'required', role: 'switch', name: 'Approval required', permissions: ['admin.approval:manage'],
      api: { method: 'PUT', path: '/api/admin/approval/rules/{action}', operation: 'setRule' } },
  ],
};
```

The menu tree lists, per category and menu, the permission resources the menu guards. A screen is placed under the category
whose resources its elements use most, and named by its title.

```bash
ops-intel-scan path/to/console-repo --ref origin/main \
  --contracts "features/*/contracts/screen.contract.ts" \
  --taxonomy packages/permissions/src/menu.ts --taxonomy-export MENU \
  --out screens.json
```

## Search server

```bash
cd server && pip install -e ".[dev]" && pytest
node examples/demo/export-graph.ts graph.json        # or toSearchGraph(ops, findings) from your own code
OPS_INTEL_GRAPH=graph.json OPS_INTEL_ORIGINS=http://localhost:5288 OPS_INTEL_LLM_URL=https://api.openai.com/v1 OPS_INTEL_LLM_MODEL=<model> OPS_INTEL_LLM_KEY=... python -m xgen_operations_intelligence_server.http
```

The server reads both graph files: the core's `toSearchGraph` and the XGEN console's `tools/export-search.mjs`.
Settings are in [server/README.md](server/README.md).

Then open the demo with `?server=http://localhost:7842`.

**Any AI.** The server talks to an OpenAI-compatible `/chat/completions` endpoint with tool calling: point `OPS_INTEL_LLM_URL`,
`OPS_INTEL_LLM_MODEL` and `OPS_INTEL_LLM_KEY` at any provider or gateway that offers one (a hosted API, a self-hosted vLLM or Ollama
server, an LLM proxy). The model only reads through tools and proposes; the console keeps the facts,
the lists and the approvals, so swapping models does not change what is allowed. Without an LLM the chat still answers from
the graph (`ask` in `@xgen-operations-intelligence/core`).

The LLM is grounded before it starts: OmniFuse links the names in the question to items, and the types the question names are
passed with their real attributes and example values, so filters use the right spelling. Each action comes with its input kind
and the item's current value: a proposal carries the value to give, one that equals the current value is not made, and a
follow-up that only changes the value replaces the last proposal. A sentence that claims a proposal the model did not make is
dropped from the answer. A question that is not about the graph (what a term means, a greeting, how to use the console) is
answered in plain words when the request sends `general: true`: the model marks it with the `answer_general` tool, skips the
graph tools, and the reply carries `general: true` with no items, so the console shows only the text. `POST /ask` answers with `answer`, `found`, `items`, `list`, `proposals` (`askServer` in
`@xgen-operations-intelligence/core` turns it into the graph-only answer's shape); `POST /search` is OmniFuse alone. The graph file is re-indexed when it
changes. Questions are rate limited per IP and per day and are not logged. If the server is unreachable the chat answers from
the graph.

## Status

0.1. The core, scanner, React parts and server are tested (`npm test`, `pytest`) and the demo is checked end to end in a
browser (screen lists, an action-only screen, Fix it, yes / no in the chat, the 80% screen, question kept at the top). Approving
is mock by default and an approval policy is checked first. Not yet: approval lines with several approvers, audit history of
proposals, and packaged npm/PyPI releases.

Next: from a diagnosed failure to a fix of the platform itself, in the same chat. An error group already knows its function,
endpoint and the agents it hits; linking it to the code that raises it would let the console propose a code change as one more
action that waits for approval.

## License

Apache License 2.0. See LICENSE.md for details.
