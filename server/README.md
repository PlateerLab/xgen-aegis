# xgen-operations-intelligence-server

The chat server behind the console's chat panel: OmniFuse search over the installation's Operations Intelligence graph (`/search`) and
LLM tool calling that reads the graph and only proposes actions (`/ask`). See the main README.

The graph file comes from the console: `OPS_INTEL_HOME=<install folder> node apps/console/tools/export-search.mjs <out>`.
The server re-indexes it when the file changes.

```bash
pip install -e ".[dev]" && pytest
OPS_INTEL_GRAPH=search-graph.json OPS_INTEL_ORIGINS=https://console.example \
OPS_INTEL_LLM_URL=https://api.openai.com/v1 OPS_INTEL_LLM_MODEL=<model> OPS_INTEL_LLM_KEY=<key> \
python -m xgen_operations_intelligence_server.http
```

| Setting | |
|---|---|
| `OPS_INTEL_GRAPH` | search graph file (required) |
| `OPS_INTEL_ORIGINS` | console origins allowed to call, comma separated (required) |
| `OPS_INTEL_LLM_URL`, `OPS_INTEL_LLM_MODEL` | an OpenAI compatible `/chat/completions` endpoint and model (required) |
| `OPS_INTEL_LLM_KEY` | its key. Without it `/ask` answers 503 naming the missing setting and `/search` still works |
| `OPS_INTEL_HOST`, `OPS_INTEL_PORT` | bind address, default `127.0.0.1:7842` (put it behind a tunnel or reverse proxy) |
| `OPS_INTEL_RATE`, `OPS_INTEL_RATE_ASK`, `OPS_INTEL_ASK_DAILY` | requests per IP per minute, chat questions per IP per minute, chat questions per day |
| `OPS_INTEL_ASK_BUDGET_S` | time limit for one chat question in seconds (default 45) |
| `OPS_INTEL_MAX_BODY` | request body limit in bytes (default 512 KiB). `/search` and `/ask` take an optional `scope`, the item ids a console role view shows, and answer only from those items and their gaps |
| `OPS_INTEL_SITES` | other installations sharing this server, JSON `{"<site>": {"graph": "<file>", "key": "<at least 24 chars>"}}`. The site's own host forwards `/health`, `/search`, `/ask` with headers `X-Ops-Intel-Site` and `X-Ops-Intel-Key` (and `X-Ops-Intel-Client-IP` for rate limits); a wrong key gets 403. Keep the key on the site's server side (for example a Worker secret) so a site behind a login does not leak its graph through this open address |

## Inside a host console

A console that keeps its own chat backend imports the engine instead of running this server. It indexes the graph its
admin screen uploads, passes its own model and says how its screens work:

```python
from xgen_operations_intelligence_server import agent, answer, index

idx = index.GovernanceIndex(graph)                       # the search graph the console built
chat = agent.LangChainChat(llm, model="provider/model")   # any LangChain chat model with bind_tools
r = agent.ask(idx, question, chat=chat, name="<menu name>", screenless=False)
reply = answer.ask_reply(idx, r)                    # the shape the chat panel reads
```

`name` is what the assistant calls the console's graph (`운영 인텔리전스` by default). `screenless=False` keeps the assistant from
proposing actions that have no host screen to open (the standalone console simulates them, so its default is `True`).
`answer.search_reply(idx, q, version)` gives the model-free search answer.

The tests run on a graph made from the console's product example (`tests/fixtures/example-graph.json`):
`cd apps/console && OPS_INTEL_HOME=<a folder without data> node tools/export-search.mjs ../../server/tests/fixtures/example-graph.json`.
