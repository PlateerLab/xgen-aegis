# XGEN Operations Intelligence console (운영 인텔리전스)

The console for one XGEN installation: everything its admin screens govern, in one knowledge graph, with the gaps the rules find,
one chat box, and the installation's own screens and actions (simulated, never sent).

- **Adapter** (`src/adapters`): XGEN admin APIs, infrastructure (cluster, nodes, GPUs, model serving, network, storage,
  delivery apps) and logs and alerts become items and links. The last 30 days of activity (logins, approvals, policy hits,
  alerts, admin actions, errors, agent failures) become *activity* items, one per day, person, event and target, linked to
  the person who acted and what they acted on.
- **Rules** (`src/model/rules*.ts`, `tokenJudge.ts`, `toolJudge.ts`): about a hundred governance rules over the graph.
  A rule that would read an item whose source could not be read this time (*unread*), a product fact not confirmed for
  this install's version (*unverified*), or a setting this install does not have, is not judged: it neither opens nor
  closes a gap, and the console lists it as not judged.
- **Question engine** (`src/model/search.ts`): Korean questions over the graph, without a server.
- **Management** (`src/model/manage.ts`): every write action in the screen contracts, applied to a local copy only.
- **Collectors** (`tools/`): read an installation with GET only and keep what they read in the install folder.

## One install file

Everything that differs between installations is in one file: product address, how to log in (`login.kind`:
`browser-form` fills the product's login screen, `token` sends `OPS_INTEL_TOKEN`, `session` uses a browser session the
operator saved, for SSO installs), where the credentials are (`credentials.productUser` picks one account on a line that
holds several), the infrastructure routes (`infra.routes` in order of `kubectl` with `infra.kubeconfig` / `infra.context`,
`ssh` through `ssh.jump` to `ssh.host`, `argocd`; `infra.kubectl` is the command on that server, `k3s kubectl` on k3s
nodes), namespaces (`namespaces.product` also tells this install's images from another install's on the same cluster),
company domains, paths never to read, the alert rules the collector account's own login sets off, the request pace for a
shared server (`limits.rps`), the branch when nothing else tells it (`branch`, or `branches` per repo), the console's
first page (`console.home`: `dashboard` or the graph; the dashboard exists only on installs that choose it), whether the
console offers the role view (`console.roleLayers`: off unless set), the name on the console's own tab (`console.title`:
`운영 인텔리전스`, Operations Intelligence, unless set) and the operator policy (`policy`: near-limit percent, superuser
share, days an approval may wait). Start from [`install.example.json`](install.example.json).

To see what an installation gives before scheduling it, run `OPS_INTEL_HOME=<install folder> python tools/probe.py`: one pass
without publishing, then a report (`.live-raw/readiness.json`) of login and auth mode, sources read / not in this install /
failed, the screen contract and where it came from, infrastructure routes, branches and where they came from, product
fact evidence, rules not judged, and what to change for each gap. Python dependencies are pinned in
[`tools/requirements.txt`](tools/requirements.txt) (with the steps for a closed network).

## Read from the install, not written in code

- **Settings**: every key in the install's config catalog becomes a setting with the install's value, default, label,
  description and options (option labels from the catalog, or from `value=meaning` in its description). A key the install
  does not have is not invented.
- **Deploy values** (runner and workload settings with no admin screen) are read from the install's ConfigMaps, container
  environment and runner config, and fill the `{KEY:default}` slots in product facts.
- **Branch**: one place decides which branch each product repo runs (`tools/branches.py` → `.live-raw/branches.json`), in
  this order: the install file; the install's images (path `<registry>/<product>/<branch>/<repo>:<tag>` or a tag
  `<branch>-<arch>` as in closed-network registries, a candidate counts only if the repo has that branch); the bundle the
  install serves (`tools/scan-served.py` reads the API paths in the login page's shared bundle, without logging in, and the
  frontend branch whose code calls them best is the default for the other repos); else unknown, and nothing is filled in
  with develop. When the images name one branch and the served bundle fits another, the report says so.
- **Deployed code**: facts, screens, tool bundle definitions and error sources are read at the commit the install runs,
  not at the branch tip. Tags like `latest` do not name a commit, so the branch step keeps an upper bound per repo: the
  earliest start of the pods running that repo's image, and for the front end the time a new served bundle was first seen
  when that came after the last infrastructure read. The last first-parent commit before it is read
  (`branches.deployed_ref`); without a bound the tip is read. Commits merged but not yet deployed do not move anything.
- **Screens, menus, permissions, actions** come from the screen contracts and permission taxonomy of the frontend branch
  the install runs. A branch without contract files (site branches cut before the contracts) gets the same shape from its
  code: API functions (`client.get('/api/…')`, path constants resolved), the admin feature modules' sidebar items with their
  Korean titles, the features they import, and the taxonomy's menu permissions. An admin API that no code on that branch
  calls (nor any API of its feature family) is a source this install does not have, not a failed one.
  A gap's fix location is the management screen of its item's type.
- **Tool bundles** (which workflow nodes and Geny tool families fall in which bundle, which bundles code locks) come from
  `service/tool_permission/kinds.py` at the workflow branch the install runs (`tools/scan-kinds.py`).
- **Product facts** (what the product code does where the install cannot tell: fail-open behaviour, missing controls,
  resource kinds, code defaults) carry their evidence lines (repo@commit path:lines, `src/cases/geny.ts` and
  `src/cases/geny-evidence.ts`). Each cycle checks those lines on the branch the install runs. On the branch the facts were
  read from, a changed line only marks the fact for recheck; on another branch a fact counts only when all its lines are
  unchanged there. A branch whose code differs gets its own re-read facts, kept with the installation
  (`fact-overlays.json` next to the install file, or `facts.overlays`): per branch and fact id, evidence at that branch's
  commits, changed values, or `absent` (not in this branch). They apply when the install runs that branch.
- Meanings that differ by install follow the install: a switch that selects a method (Disable / AES-256 / another method) is off only
  on its off value and the baseline turns it on with the install's first on option; approvals whose approvers come from
  permissions rather than approval lines are not reported for missing lines.
- **Roles as layers** (`src/model/roleLayer.ts`): for one role, the admin menus its view and change permissions open, the
  controls those permissions change or only show, the people in its supervision scope (its members and the roles it
  supervises, one level, as the product computes it), their agents and the agents shared with the role, and the tool
  bundles, models, data categories and token policies granted to it. The dashboard lists every product role's layer (a row
  opens it) and the graph can show one layer.
- **View as one owner** (`src/model/viewpoint.ts`, on installs with `console.roleLayers`; so is the dashboard's product role
  table): the header's role picker and the dashboard chips choose one of four
  owners, or everything: system developer, platform developer, governance officer, information security officer. Each owns
  a set of the product's admin screens (by the screen's view name in the product code, so the same on every install) and a
  set of item types. Catalog settings go to the system developer, other settings follow the screen that changes them (or
  the platform developer for code behaviours without a screen), and any setting also joins the owner of what it configures.
  The pick scopes the whole console (left tabs, graph, element pages, dashboard, chat) to those items and the gaps whose
  fix point is among them, as judged on the whole install; every gap belongs to at least one owner. The chat sends that
  scope and the search server answers from those items only.
- **Dashboard with the chat**: the dashboard has the console chat on its right, the same conversation as on the graph, with
  the same actions: the result window, proposals to apply, management screens and their operations, approvals and the item
  detail. Gap and approval tiles ask the chat.
- **Verified fix plans** (`src/model/fixPlan.ts`): for each gap the engine searches the console operations that close it and
  keeps only what it has run on the graph and seen close the gap: one operation on the gap's fix point, the same operation on
  several options or items of the same kind, or two operations in a row; then other control items near it, then registering
  the missing control record, and only last the people and agents themselves (marked as such). It never uses deletes,
  risky or record-only operations or the loosening side of an operation, rejects plans that move the gap onto another item
  of the same rule, and when a plan opens another gap it appends the steps that close that one too. The cycle finds plans
  for every gap in a new snapshot (`build-live`, `OPS_INTEL_PLAN_SECONDS` caps the time) and ships them in the data; the console
  runs a shipped plan again on its current graph before offering it, and searches again if local changes broke it. Asking
  about a gap (a dashboard row, "fix this") puts the plan's steps in the chat as proposals to apply, with or without the chat
  model, and the search graph hands the same plan to the chat model.
- **Each setting on its own screen**: the screens that read the whole settings catalog are told apart by the setting keys their
  feature code names (`scan-screens` records them per screen): a setting belongs to the narrowest screen that names its key,
  the rest to the catalog screen. The settings catalog save of one screen only acts on that screen's settings, and a
  management screen lists only its own settings.
- A rule that looks up a setting or approval action this install does not have, and so finds nothing, is reported as
  *not judged* rather than passed.

Credentials come from the environment first (`OPS_INTEL_USER` / `OPS_INTEL_PASSWORD`, `OPS_INTEL_ARGOCD_USER` / `OPS_INTEL_ARGOCD_PASSWORD`),
else from the file the install file points at. They are never printed or stored.

## Reading leaves no trace

- The collector logs in only when its saved session has ended (`<install folder>/.live-raw/session.json`), and reads with
  the same cookies without opening any page. ArgoCD tokens are reused the same way.
- GETs that write an audit row in XGEN on every read (DB management audit, batch and schedule lists) are never read.
- Alerts that the collector account's own login sets off are left out of the graph.
- Per-item details (agent definitions, role permissions, the agents of each model, approval form details) are read again
  only when their list row's change marks (update time, counts) differ from the last read, and all of them once an hour.
  `.live-raw/raw.json` `details.missed` counts details that had changed while their marks had not.
- Lists that page by limit and offset (tool permission decisions, DB connections, the agent computer list) are read to
  the end, up to 50 pages, by the total or `has_more` the server gives.
- Lists read only in part (the latest error and warning logs, alert history, the first 50 active token policies, 60
  models, 40 resource-heavy agents, or a paged list that still stops short) are recorded with how many were read out of
  how many (`raw.partial`, shown in the change history panel), never cut silently. Only the item and link kinds that
  source makes are marked (`partialRead`, `partial`): a gap from a rule that read them says it was judged from what was
  read, and such a rule that finds nothing is not judged.
- A source the server could not answer this time (no connection, timeout, rate limit, 5xx) keeps the value last read,
  with the time it was read (`raw.carried`, shown in the change history panel next to the failed sources), and so do the
  per-item details under it: an outage does not empty the graph. A 404 or 403 is the product's answer and is not
  carried. Gateway errors (502, 503, 504) do not hold the path back, so the next cycle reads it again.
- Product facts read from the code (`src/cases/geny.ts`) carry their evidence (repo, file, lines). Each cycle
  `tools/scan-facts.mjs` checks those lines on the branch the installation runs: a fact whose lines changed or whose file
  is gone is marked for recheck (`staleRefs`) and the gaps that rely on it say so. An installation on another branch than
  the facts' is not judged on them at all.
- Error logs carry no service, only the function. `tools/scan-errors.py` finds the product repo that defines (or logs
  under) that function on the installation's branch and links the error group to the workloads running that repo's
  image; a function found in several repos is left unlinked rather than guessed.
- Measurements that change by themselves (usage, restarts, utilisation, counts; `observed` in the schema) are not
  governance changes: they stay out of the change history and a version with only those is published at most once per
  `publish.every`. Network policies count as missing only when every policy in that namespace is known in full: the ssh
  route, or the product's cluster status API (`/api/admin/system/cluster`, the names of all policies from the install's
  Prometheus) showing none there beyond those ArgoCD manages. Through ArgoCD alone the rules say they could not judge.
- Activity is read from the admin dashboard's log feed one day at a time and kept in `.live-raw/raw.json` as a rolling
  30-day window: a past day is read once after it ends, today only for its new rows. The collector account's own logins,
  the alerts they set off and the errors its reads cause are left out. New activity changes the data but is not listed as
  a change in the change history (that history is for the governance state).

## Install folder

`OPS_INTEL_HOME` is the installation folder (default: this folder). It holds `install.json` (or set `OPS_INTEL_INSTALL`),
`.live-raw/` (what was read; private) and `public/data/` (the published graph `live.json`, names masked, and `live-meta.json`
with its version times). None of it belongs in this repository.

One pass of the whole chain, for a scheduler (every 10 minutes, for example):

```bash
OPS_INTEL_HOME=/srv/ops-intel/my-install python tools/cycle.py
```

It reads (admin APIs, then product repos, infrastructure hourly, screens and tool bundles when their commit changed, product
fact evidence and error sources), builds the
graph, exports the chat server's graph when the version changed, and publishes as the install file says: `publish.dir` gets
`data/live.json` and `data/live-meta.json`, `publish.command` (run in the install folder) uploads the site when the version
changed or `publish.every` seconds (default 1800) passed. `credentials.git` names the token line for fetching the product repos.
Each step has a time limit and the time it took is written to `.live-raw/cycle.log`. The steps one by one:

```bash
export OPS_INTEL_HOME=/srv/ops-intel/my-install
python tools/sync-xgen.py   $OPS_INTEL_HOME/.live-raw            # admin APIs (GET only)
python tools/sync-infra.py  $OPS_INTEL_HOME/.live-raw --no-ssh   # infrastructure through ArgoCD and the product
node   tools/scan-screens.mjs <xgen-frontend repo> origin/<branch>  # screens and actions from the screen contracts
python tools/scan-kinds.py   <xgen-workflow repo> origin/<branch> $OPS_INTEL_HOME/.live-raw/kinds.json   # tool bundle definitions
node   tools/build-live.mjs                                  # normalize, mask names, check, diff → public/data/live.json
npm run build                                                # the console (OPS_INTEL_OUT for the output folder)
```

The build holds no installation data: the console fetches `data/live.json` once when it opens, then reads only the small
`data/live-meta.json` every minute (not while the tab is hidden) and fetches the graph again only when its version changed.
Publishing new data is replacing those two files next to the build.

Masking: people's names come from the installation's own user list (full names in any script, and for person accounts also
their name words, account ids and mail names); words of the product's own vocabulary are not names. Customer names cannot
be known from the data: put them in `<install folder>/.live-raw/redact.json` (`{"replace": {"Name": "Customer"}}`).
The build stops if a user's name, mail or a listed word is left in the published file.

`VITE_OPS_INTEL_SEARCH` points the chat at a search server; without it the console answers from the graph alone.

## Checks

```bash
npm run typecheck
npm run check     # schema checks and rule results on the installation data, the product example and a bank case
node tools/search-try.mjs   # management questions against the same data, answers compared with values counted separately
```

Both read `OPS_INTEL_HOME/public/data/live.json`, or the product example when there is none. Engine tests that need the
installation's screen contract (approval and setting actions come from it) are reported as skipped on the example, and
search questions pick their subjects (models, agents, workloads, error groups) from the data, skipping a question shape
the data has nothing for.
