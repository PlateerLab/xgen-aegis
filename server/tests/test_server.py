# 대화 서버 시험. 그래프는 콘솔의 제품 예시로 만든 것이다(설치 데이터 없이 export-search 를 돌린 결과):
#   cd apps/console && OPS_INTEL_HOME=<없는 폴더> node tools/export-search.mjs ../../server/tests/fixtures/example-graph.json
import sys
import subprocess
import os
import importlib
import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from xgen_operations_intelligence_server import agent as G
from xgen_operations_intelligence_server import index as A

GRAPH = Path(__file__).parent / "fixtures" / "example-graph.json"
CORE = Path(__file__).parent / "fixtures" / "core-graph.json"
SITE_KEY = "k" * 32
RAW = json.loads(GRAPH.read_text(encoding="utf-8"))


def idx() -> A.GovernanceIndex:
    return A.index_from(str(GRAPH))


def first(type_id: str) -> dict:
    return next(n for n in RAW["nodes"] if n["type"] == type_id)


def test_search_finds_an_item_by_its_name_and_answers_without_an_llm():
    i = idx()
    agent = first("Agent")
    ex = A.explore(i, f"{agent['title']} 에 걸린 통제 공백")
    assert agent["id"] in ex["exact"]
    assert agent["title"] in A.plain_answer(i, ex)
    assert agent["id"] in A.cited(i, ex)


def test_items_carry_what_the_console_shows():
    i = idx()
    agent = first("Agent")
    it = A.item(i, agent["id"])
    assert {"id", "title", "type", "typeLabel", "line"} <= set(it)
    assert it["title"] == agent["title"] and it["typeLabel"] == RAW["types"]["Agent"]["label"]


def test_find_items_counts_by_attribute_like_the_graph():
    s = G.Session(idx())
    label = RAW["types"]["Agent"]["label"]
    agents = [n for n in RAW["nodes"] if n["type"] == "Agent"]
    attr, value = agents[0]["attrs"][0]
    want = sum(1 for n in agents if dict(n["attrs"]).get(attr) == value)
    r = s.find_items(label, [[attr, "=", value]])
    assert r["count"] == want
    assert s.find_items(label, [[attr, "=", "값이 없는 값"]])["count"] == 0


def test_types_are_found_by_their_names_without_an_alias_table():
    # 종류를 가리키는 말은 그래프의 종류 이름이다(손으로 만든 별칭 표 없음). 예전 그래프의 types[].aliases 는 읽지 않는다
    s = G.Session(idx())
    present = {n["type"] for n in RAW["nodes"]}
    assert present and all(t in s.types(RAW["types"][t]["label"]) for t in present)
    old = json.loads(GRAPH.read_text(encoding="utf-8"))
    old["types"]["DbConnection"]["aliases"] = ["디비"]
    i = A.GovernanceIndex(old)
    assert "디비" not in {w for w, _ in i.class_words} and G.Session(i).types("디비") == []


def test_multi_word_type_names_are_found_without_spaces():
    # 여러 낱말 종류 이름을 붙여 써도 그 종류로 읽는다(「MCP서버」 · 「SSH서버」: 「서버」는 여러 종류가 같이 쓰는 낱말이라 낱말만으로는 못 찾는다)
    i = idx()
    for q, t in (("MCP서버 목록", "McpServer"), ("SSH서버 목록", "SshServer"), ("결재대상행위 몇 개", "ApprovalAction")):
        assert A.explore(i, q)["classes"][:1] == [t], q
        assert A.explore(i, q.replace("서버", " 서버").replace("결재대상행위", "결재 대상 행위"))["classes"][:1] == [t], q


def test_a_gap_from_a_partly_read_source_says_so():
    # 일부만 읽은 원본으로 낸 공백(검색 그래프 gaps[].partial)은 항목 속성에 그 말을 싣는다(모델이 읽은 것만으로 낸 판정임을 알게)
    raw = json.loads(GRAPH.read_text(encoding="utf-8"))
    g = raw["gaps"][0]
    g["partial"] = "일부만 읽음(사용자)"
    assert G.Session(A.GovernanceIndex(raw)).get_item(g["id"])["attrs"]["원본 읽기"] == "일부만 읽음(사용자)"
    assert "원본 읽기" not in G.Session(idx()).get_item(g["id"])["attrs"]


def test_list_gaps_and_get_item():
    s = G.Session(idx())
    assert s.list_gaps(limit=3)["count"] == len(RAW["gaps"])
    agent = first("Agent")
    it = s.get_item(agent["title"])
    assert it["id"] == agent["id"] and it["actions"] == agent["ops"]
    assert "error" in s.get_item("이런 이름은 없다")


def test_propose_only_actions_the_item_has():
    s = G.Session(idx())
    agent = first("Agent")
    assert not s.propose_action(agent["id"], "없는 조치", "x").get("ok")
    op = agent["ops"][0]["op"]
    r = s.propose_action(agent["id"], op, "시험")
    assert r.get("ok"), r
    assert s.proposals and s.proposals[0]["target"] == agent["id"] and s.proposals[0]["op"] == op


def scripted(monkeypatch, steps):
    """모델 대신: 도구 호출을 차례로 돌려주고, 다 쓰면 마지막 글을 답으로 낸다."""
    it = iter(steps)

    def chat(messages, tools, deadline=None):
        step = next(it, steps[-1])
        if isinstance(step, str):
            return {"choices": [{"message": {"content": step}}]}
        calls = [{"id": f"c{n}", "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}} for n, (name, args) in enumerate(step)]
        return {"choices": [{"message": {"content": "", "tool_calls": calls}}]}
    monkeypatch.setattr(G, "default_chat", lambda: chat)


def test_ask_runs_the_tools_and_returns_found_items_and_proposals(monkeypatch):
    i = idx()
    agent = first("Agent")
    op = agent["ops"][0]
    scripted(monkeypatch, [
        [("get_item", {"ref": agent["title"]})],
        [("propose_action", {"target": agent["id"], "op": op["op"], "reason": "시험"})],
        f"「{agent['title']}」에 「{op['label']}」을 제안했습니다.",
    ])
    r = G.ask(i, f"{agent['title']} 고쳐 줘")
    assert r["found"] == [agent["id"]]
    assert r["tools"][:2] == ["get_item", "propose_action"]
    assert [p["op"] for p in r["proposals"]] == [op["op"]]
    assert agent["id"] in r["ids"]


def test_general_question_is_answered_in_words_without_graph_items(monkeypatch):
    i = idx()
    seen = []
    scripted(monkeypatch, [[("answer_general", {})], "온톨로지는 대상과 그 관계를 정해 둔 지식 구조입니다."])
    chat = G.default_chat()
    monkeypatch.setattr(G, "default_chat", lambda: lambda messages, tools, deadline=None: (seen.append([t["function"]["name"] for t in tools or []]), chat(messages, tools, deadline))[1])
    r = G.ask(i, "온톨로지가 뭐야?", general=True)
    assert r["general"] and r["answer"].startswith("온톨로지는")
    assert r["found"] == [] and r["ids"] == [] and r["list"] == [] and r["tools"] == ["answer_general"]
    assert "answer_general" in seen[0]
    # 화면이 글로만 받을 수 있다고 알리지 않은 요청에는 그 도구를 주지 않는다(옛 화면은 지금처럼 그래프를 찾아 답한다)
    seen.clear()
    scripted(monkeypatch, [[("search_graph", {"query": "온톨로지"})], "그래프에서 찾은 답"])
    chat = G.default_chat()
    monkeypatch.setattr(G, "default_chat", lambda: lambda messages, tools, deadline=None: (seen.append([t["function"]["name"] for t in tools or []]), chat(messages, tools, deadline))[1])
    r = G.ask(i, "온톨로지가 뭐야?")
    assert not r.get("general") and all("answer_general" not in x for x in seen)


def test_general_call_shows_graph_items_the_question_names():
    # 모델이 일반 질문이라 불러도 질문 말로 찾은 이 설치의 항목을 돌려줘, 제품 동작을 묻는 질문이면 그래프로 답하게 한다
    i = idx()
    name = next(lab for u, lab in i.label_of.items() if i.type_of[u] == "Setting" and len(lab) >= 4)
    s = G.Session(i, f"{name} 은 실패하면 어떻게 돼?")
    s.general_ok = True
    r = s.call("answer_general", {})
    assert r["ok"] and name in [h["name"] for h in r["graph_hits"]]


def test_gaps_of_one_rule_are_listed_together():
    # 검색은 한 규칙의 공백 일부만 걸 수 있다: 걸린 공백의 규칙과 그 규칙의 공백 수를 알려 주고, list_gaps(rule) 가 그 규칙의 공백을 모두 돌려준다
    i = idx()
    s = G.Session(i, "")
    gaps = s._gaps()
    rule = next(g["ruleTitle"] for g in gaps if g.get("ruleTitle"))
    same = {g["id"] for g in gaps if g.get("ruleTitle") == rule}
    r = s.list_gaps(rule=rule, limit=30)
    assert r["count"] == len(same) and {g["id"] for g in r["gaps"]} == same
    title = next(g["title"] for g in gaps if g.get("ruleTitle") == rule)
    found = s.search_graph(title)
    assert {"rule": rule, "gaps": len(same)} in found.get("gap_rules", [])


@pytest.fixture()
def server(monkeypatch):
    monkeypatch.setenv("OPS_INTEL_GRAPH", str(GRAPH))
    monkeypatch.setenv("OPS_INTEL_ORIGINS", "http://allowed.example")
    monkeypatch.setenv("OPS_INTEL_LLM_URL", "http://llm.example/v1")
    monkeypatch.setenv("OPS_INTEL_LLM_MODEL", "some-model")
    monkeypatch.delenv("OPS_INTEL_LLM_KEY", raising=False)
    monkeypatch.setenv("OPS_INTEL_SITES", json.dumps({"other": {"graph": str(CORE), "key": SITE_KEY}}))
    importlib.reload(G)
    from xgen_operations_intelligence_server import http as H
    H = importlib.reload(H)
    srv = H.ThreadingHTTPServer(("127.0.0.1", 0), H.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def call(url, body=None, origin=None, headers=None):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", **({"Origin": origin} if origin else {}), **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, dict(r.headers), json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), json.loads(e.read())


def test_http_health_search_and_ask_without_a_key(server):
    st, _, h = call(server + "/health")
    assert st == 200 and h["ok"] and h["items"] == len(RAW["nodes"]) + len(RAW["gaps"]) and h["gpt"] is False
    agent = first("Agent")
    st, headers, r = call(server + "/search", {"q": agent["title"]}, origin="http://allowed.example")
    # 콘솔 대화창(ChatPanel)이 읽는 칸
    assert st == 200 and {"answer", "items", "focus", "relations", "version", "took", "enumerated", "llm", "exact"} <= set(r)
    assert agent["id"] in r["exact"] and headers.get("Access-Control-Allow-Origin") == "http://allowed.example"
    _, headers, _ = call(server + "/search", {"q": agent["title"]}, origin="http://other.example")
    assert "Access-Control-Allow-Origin" not in headers
    # 키가 없으면 대화만 꺼지고 무엇이 빠졌는지 말한다
    st, _, r = call(server + "/ask", {"q": "몇 개야"})
    assert st == 503 and r["missing"] == ["OPS_INTEL_LLM_KEY"]
    st, _, _ = call(server + "/search", {"q": ""})
    assert st == 400


def test_another_site_gets_its_own_graph_only_with_its_key(server):
    core = json.loads(CORE.read_text(encoding="utf-8"))
    site = {"X-Ops-Intel-Site": "other", "X-Ops-Intel-Key": SITE_KEY}
    st, _, h = call(server + "/health", headers=site)
    assert st == 200 and h["items"] == len(core["nodes"]) + len(core["gaps"])
    st, _, r = call(server + "/search", {"q": "Report writer tools"}, headers=site)
    assert st == 200 and r["exact"] == ["agent:a1"]
    # 같은 질문이라도 사이트 머리가 없으면 이 서버의 그래프로 답한다
    st, _, r = call(server + "/search", {"q": "Report writer tools"})
    assert st == 200 and "agent:a1" not in r["exact"]
    # 열쇠가 틀리거나 없는 사이트는 그래프를 보지 못한다
    for bad in ({"X-Ops-Intel-Site": "other", "X-Ops-Intel-Key": "x" * 32}, {"X-Ops-Intel-Site": "other"}, {"X-Ops-Intel-Site": "none", "X-Ops-Intel-Key": SITE_KEY}):
        assert call(server + "/health", headers=bad)[0] == 403
        assert call(server + "/search", {"q": "Report writer tools"}, headers=bad)[0] == 403
        assert call(server + "/ask", {"q": "Report writer tools"}, headers=bad)[0] == 403


def test_scope_limits_search_and_gaps_to_the_role_view(server):
    agents = [n for n in RAW["nodes"] if n["type"] == "Agent"]
    keep, out = agents[0], agents[1]
    gap = next(g for g in RAW["gaps"] if keep["id"] in g["affected"])
    scope = [keep["id"], gap["anchor"]]
    i = A.index_scoped(str(GRAPH), scope)
    assert out["id"] not in i.node and keep["id"] in i.node
    assert all(set(g["affected"]) <= set(scope) for g in (n["gap"] for n in i.node.values() if n.get("gap")))
    assert A.index_scoped(str(GRAPH), list(reversed(scope))) is i
    st, _, r = call(server + "/search", {"q": out["title"], "scope": scope})
    assert st == 200 and out["id"] not in r["exact"] and all(it["id"] in scope or it["id"].startswith("gap") for it in r["items"])
    st, _, r = call(server + "/search", {"q": out["title"]})
    assert out["id"] in r["exact"]
    i2 = A.index_scoped(str(CORE), ["agent:a1"])
    assert list(i2.node) and "agent:a1" in i2.node


def test_reads_the_core_graph_too():
    # @xgen-operations-intelligence/core 의 toSearchGraph 로 만든 그래프(examples/demo/export-graph.ts): 연결이 줄, 조치는 입력 칸 하나
    i = A.index_from(str(Path(__file__).parent / "fixtures" / "core-graph.json"))
    assert A.explore(i, "Report writer tools")["exact"] == ["agent:a1"]
    s = G.Session(i)
    it = s.get_item("Shell helper")
    shared = next(a for a in it["actions"] if a["label"] == "Shared")
    assert shared["fields"] == [{"key": "value", "label": "Shared", "kind": "bool", "now": "true"}]
    assert s.propose_action("Shell helper", "Shared", "x", {"value": "off"}) == {"ok": True}
    assert s.proposals[0]["values"] == {"value": False}
    # 지금 값과 같은 값은 제안에 싣지 않는다
    s2 = G.Session(i)
    s2.propose_action("Shell helper", "Shared", "x", {"value": "on"})
    assert "values" not in s2.proposals[0]
    assert [g["severity"] for g in s.list_gaps()["gaps"]] == ["high", "medium"]


def test_variables_under_the_former_prefix_still_work():
    code = "import xgen_operations_intelligence_server as s; from xgen_operations_intelligence_server import http; print(http.GRAPH, http.PORT)"
    env = {**{k: v for k, v in os.environ.items() if not k.startswith(("AEGIS_", "OPS_INTEL_"))}, "AEGIS_GRAPH": "old.json", "AEGIS_PORT": "7999", "OPS_INTEL_PORT": "8001"}
    r = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=60)
    assert r.stdout.split() == ["old.json", "8001"], r.stderr
