# 관리 콘솔이 넣는 모델(LangChainChat)로 도는 대화 루프 시험. 가짜 LangChain 채팅 모델이 도구 호출 · 글 답을 차례로 돌려준다.
# 그래프는 이 파일에서 만든 작은 합성 그래프다(설치 데이터 없음).
import copy
import json
import time
from typing import Any, List

import pytest
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field

from xgen_operations_intelligence_server import agent as G
from xgen_operations_intelligence_server import index as A

RULE = "판단하지 못한 경우 통과하는 동작"

GRAPH = {
    "readAt": "2026-12-01T00:00:00Z",
    "product": "XGEN",
    "types": {
        "Agent": {"label": "에이전트", "group": "agent"},
        "Model": {"label": "모델", "group": "model"},
        "Person": {"label": "사용자", "group": "subject"},
        "Setting": {"label": "설정", "group": "control"},
    },
    "groups": {"subject": "주체", "agent": "에이전트", "model": "모델", "control": "통제"},
    "labels": {"severity": ["높음", "보통", "낮음"], "kind": {"setting": "설정으로 해결", "product": "제품 보강", "ops": "운영 조치"}},
    "nodes": [
        {"id": "agent:a1", "type": "Agent", "title": "보고서 작성 도우미", "attrs": [["공유", "예"], ["90일 실행", "147"]],
         "ops": [{"op": "agent.share", "label": "공유 설정", "fields": [{"key": "shared", "label": "공유", "kind": "bool", "now": "true"}]}]},
        {"id": "agent:a2", "type": "Agent", "title": "일정 정리 비서", "attrs": [["공유", "아니요"], ["90일 실행", "12"]],
         "ops": [{"op": "agent.share", "label": "공유 설정", "fields": [{"key": "shared", "label": "공유", "kind": "bool", "now": "false"}]}]},
        {"id": "model:m1", "type": "Model", "title": "test-model-large", "attrs": [["제공자", "시험"]], "ops": []},
        {"id": "person:p1", "type": "Person", "title": "사용자 1", "attrs": [["역할", "관리자"]], "ops": []},
        {"id": "setting:s1", "type": "Setting", "title": "가드레일 판단 실패 시 동작", "attrs": [["값", "통과"]],
         "ops": [{"op": "guard.fail_closed", "label": "실패하면 막기", "fields": [{"key": "value", "label": "실패하면 막기", "kind": "bool", "now": "false"}]}]},
    ],
    "edges": [
        {"s": "agent:a1", "p": "사용", "o": "model:m1"},
        {"s": "agent:a2", "p": "사용", "o": "model:m1"},
        {"s": "person:p1", "p": "실행", "o": "agent:a1"},
    ],
    "gaps": [
        {"id": "gap:g1", "rule": "fail-open", "ruleTitle": RULE, "title": "가드레일 판단 실패 시 통과", "severity": "높음", "category": "가드레일",
         "kind": "setting", "fix": "실패하면 막기로 바꾼다", "where": "설정", "anchor": "setting:s1", "affected": ["agent:a1", "agent:a2"]},
        {"id": "gap:g2", "rule": "fail-open", "ruleTitle": RULE, "title": "토큰 한도 판단 실패 시 통과", "severity": "보통", "category": "토큰",
         "kind": "setting", "fix": "실패하면 막기로 바꾼다", "where": "설정", "anchor": "setting:s1", "affected": ["agent:a1"]},
        {"id": "gap:g3", "rule": "share-no-approval", "ruleTitle": "결재 없이 공유", "title": "결재 없이 공유된 에이전트", "severity": "낮음", "category": "공유",
         "kind": "product", "fix": "공유에 결재를 건다", "where": "에이전트", "anchor": "agent:a1", "affected": ["agent:a1"]},
    ],
}

class ScriptedChat(BaseChatModel):
    """도구 호출 → 마지막 글 답을 차례로 돌려주는 가짜 채팅 모델. 받은 메시지 · 실린 도구를 남긴다."""

    replies: List[Any] = Field(default_factory=list)
    seen: List[Any] = Field(default_factory=list)
    bound: List[Any] = Field(default_factory=list)
    refuse_tool_history_without_tools: bool = False
    delay_s: float = 0.0

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        self.bound.append([t["function"]["name"] for t in tools])
        return self.bind(tools=tools, **kwargs)

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        if self.delay_s:
            time.sleep(self.delay_s)
        has_tools = bool(kwargs.get("tools"))
        self.seen.append((list(messages), has_tools))
        if self.refuse_tool_history_without_tools and not has_tools and any(isinstance(m, ToolMessage) for m in messages):
            raise ValueError("tool history needs tool definitions")
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        return ChatResult(generations=[ChatGeneration(message=copy.deepcopy(reply))])


def call(name, args, n=0):
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": f"c{n}", "type": "tool_call"}])



# ── 색인 · 도구(모델 없음) ──


def test_index_finds_an_item_by_name_and_answers_without_a_model():
    i = A.GovernanceIndex(GRAPH)
    ex = A.explore(i, "보고서 작성 도우미 에 걸린 통제 공백")
    assert "agent:a1" in ex["exact"]
    assert "보고서 작성 도우미" in A.plain_answer(i, ex)
    assert "agent:a1" in A.cited(i, ex)
    it = A.item(i, "agent:a1")
    assert {"id", "title", "type", "typeLabel", "line"} <= set(it) and it["typeLabel"] == "에이전트"
    gap = A.item(i, "gap:g1")
    assert gap["gap"]["anchor"] == "setting:s1" and gap["gap"]["affected"] == ["agent:a1", "agent:a2"]
    assert len(i.chunks) == len(GRAPH["nodes"]) + len(GRAPH["gaps"])


def test_tools_count_list_and_propose_on_the_graph():
    s = G.Session(A.GovernanceIndex(GRAPH))
    assert s.find_items("에이전트", [["공유", "=", "예"]])["count"] == 1
    assert s.find_items("에이전트", [["공유", "=", "없는 값"]])["count"] == 0
    r = s.list_gaps(rule=RULE, limit=30)
    assert r["count"] == 2 and {g["id"] for g in r["gaps"]} == {"gap:g1", "gap:g2"}
    found = s.search_graph("가드레일 판단 실패 시 통과")
    assert {"rule": RULE, "gaps": 2} in found.get("gap_rules", [])
    it = s.get_item("보고서 작성 도우미")
    assert it["id"] == "agent:a1" and it["actions"] == GRAPH["nodes"][0]["ops"]
    assert "error" in s.get_item("이런 이름은 없다")
    assert not s.propose_action("agent:a1", "없는 조치", "x").get("ok")
    assert s.propose_action("agent:a1", "agent.share", "시험", {"shared": "off"}) == {"ok": True}
    assert s.proposals[0]["values"] == {"shared": False}


def test_answer_list_is_every_match_while_the_model_sees_a_few():
    # 모델에게는 앞 몇 개만 주고, 화면이 보일 답 목록은 조건에 맞는 것 전부다(답의 「41개」와 목록 수가 같게)
    graph = copy.deepcopy(GRAPH)
    graph["nodes"] += [{"id": f"agent:x{i}", "type": "Agent", "title": f"시험 에이전트 {i}", "attrs": [["공유", "예"]], "ops": []} for i in range(40)]
    s = G.Session(A.GovernanceIndex(graph))
    r = s.find_items("에이전트", [["공유", "=", "예"]], limit=10)
    assert r["count"] == 41 and len(r["items"]) == 10 and len(s.last_list) == 41


def test_actions_without_a_product_screen_follow_the_host():
    # 관리 콘솔에 끼운 쪽(screenless=False)은 열 관리 화면이 없는 조치를 제안하지 않고, 모의 조작인 사이트(기본)는 제안한다
    graph = copy.deepcopy(GRAPH)
    graph["nodes"][2]["ops"] = [{"op": "model.retire", "label": "모델 내리기", "tab": G.NO_SCREEN, "fields": []}]
    s = G.Session(A.GovernanceIndex(graph), screenless=False)
    r = s.propose_action("model:m1", "model.retire", "시험")
    assert "error" in r and not s.proposals
    s = G.Session(A.GovernanceIndex(graph))
    assert s.propose_action("model:m1", "model.retire", "시험") == {"ok": True}
    # 모델이 받는 말의 이름은 부르는 쪽이 정한다(관리 콘솔은 그 메뉴 이름, 없으면 운영 인텔리전스)
    assert "운영 인텔리전스" not in G.SYSTEM + json.dumps(G.TOOLS, ensure_ascii=False)
    assert "{NO_SCREEN}" in G.SYSTEM and "{SCREENLESS}" in G.SYSTEM
    assert G.vocab(A.GovernanceIndex(graph), "관제 도우미")["WHO"].startswith("XGEN 관제 도우미") and G.vocab(A.GovernanceIndex(graph))["NAME"] == "운영 인텔리전스"


def test_answer_that_copies_the_computed_list_is_sent_back_once():
    # 화면이 확정 계산(문장 · 목록)을 답 맨 앞에 보이므로, 모델이 그 머리말 · 목록을 옮겨 적으면 한 번 되돌려 다시 쓰게 한다
    model = ScriptedChat(replies=[AIMessage(content="확정 계산: 항목: 「보고서 작성 도우미」, 「일정 정리 비서」"), AIMessage(content="")])
    r = G.ask(A.GovernanceIndex(GRAPH), "공유한 에이전트는?", chat=G.LangChainChat(model), local="에이전트 2개입니다.", local_ids=["agent:a1", "agent:a2"])
    assert r["answer"] == "" and len(model.seen) == 2
    assert "내부 말" in model.seen[1][0][-1].content
    # 도구 결과 없이 글을 쓴 답(대상 없는 「없습니다」 등)도 한 번 되돌린다(답의 낱말이 아니라 도구를 부르지 않은 것으로 본다)
    model = ScriptedChat(replies=[AIMessage(content="없습니다."), AIMessage(content="")])
    assert G.ask(A.GovernanceIndex(GRAPH), "공유한 에이전트는?", chat=G.LangChainChat(model), local="에이전트 2개입니다.", local_ids=["agent:a1"])["answer"] == ""
    assert "도구로 확인하지 않고" in model.seen[1][0][-1].content


def test_own_type_prefix_reads_the_items_own_attribute():
    # 점 표기는 「<이어진 종류>.<속성>」 이다. 찾는 종류 자신을 붙여도(「에이전트.공유」) 그 종류끼리 이어진 항목이 없으면 자기 속성으로 센다
    s = G.Session(A.GovernanceIndex(GRAPH))
    assert s.find_items("에이전트", [["에이전트.공유", "=", "예"]])["count"] == 1
    assert s.find_items("에이전트", [["공유", "=", "예"]], sort_by="에이전트.90일 실행")["sorted_by"] == "90일 실행"
    # 같은 종류끼리 이어져 있으면(하위 에이전트) 점 표기는 그대로 이어진 항목의 속성이다
    graph = copy.deepcopy(GRAPH)
    graph["edges"].append({"s": "agent:a1", "p": "하위 에이전트", "o": "agent:a2"})
    s = G.Session(A.GovernanceIndex(graph))
    assert [it["id"] for it in s.find_items("에이전트", [["에이전트.공유", "=", "아니요"]])["items"]] == ["agent:a1"]


def test_zero_result_is_rechecked_once_before_answering():
    # find_items 가 조건에 맞는 것이 없다며 표기를 돌려줬는데 다시 찾지 않고 「없습니다」로 답하면 한 번 되돌린다
    model = ScriptedChat(replies=[call("find_items", {"type": "에이전트", "where": [["공유됨", "=", "예"]]}), AIMessage(content="공유한 에이전트는 없습니다."),
                                  call("find_items", {"type": "에이전트", "where": [["공유", "=", "예"]]}, 1), AIMessage(content="공유한 에이전트는 1개입니다.")])
    r = G.ask(A.GovernanceIndex(GRAPH), "공유한 에이전트는?", chat=G.LangChainChat(model))
    assert r["answer"] == "공유한 에이전트는 1개입니다." and r["list"] == ["agent:a1"]
    assert "다시 찾지 않고" in model.seen[2][0][-1].content
    # 고쳐 찾아도 0 이면 그 답을 그대로 쓴다(두 번 되돌리지 않는다)
    model = ScriptedChat(replies=[call("find_items", {"type": "에이전트", "where": [["공유", "=", "없는 값"]]}), AIMessage(content="없습니다."),
                                  call("find_items", {"type": "에이전트", "where": [["공유", "=", "없는 값"]]}, 1), AIMessage(content="0개입니다.")])
    assert G.ask(A.GovernanceIndex(GRAPH), "공유한 에이전트는?", chat=G.LangChainChat(model))["answer"] == "0개입니다." and len(model.seen) == 4


# ── 모델 부르기(LangChain) ──


def test_chat_without_tools_retries_with_definitions_when_the_provider_needs_them():
    model = ScriptedChat(replies=[AIMessage(content="정리한 답")], refuse_tool_history_without_tools=True)
    c = G.LangChainChat(model)
    defs = [G.TOOLS[0]]
    history = [{"role": "system", "content": "s"}, {"role": "user", "content": "q"},
               {"role": "assistant", "content": "", "tool_calls": [{"id": "c0", "type": "function", "function": {"name": "search_graph", "arguments": "{\"query\": \"x\"}"}}]},
               {"role": "tool", "tool_call_id": "c0", "content": "{}"}]
    c(history, tools=defs)
    d = c(history + [{"role": "user", "content": "지금까지 결과로 답하라."}], tools=False)
    assert d["choices"][0]["message"] == {"content": "정리한 답"}
    # 도구 없이 먼저 부르고, 거절되면 정의를 실어 다시 부른다
    assert [has for _, has in model.seen] == [True, False, True]
    sent = model.seen[0][0]
    assert isinstance(sent[2], AIMessage) and sent[2].tool_calls[0]["args"] == {"query": "x"}
    assert isinstance(sent[3], ToolMessage) and sent[3].tool_call_id == "c0"


def test_chat_stops_waiting_at_the_deadline():
    c = G.LangChainChat(ScriptedChat(replies=[AIMessage(content="늦은 답")], delay_s=5))
    t0 = time.perf_counter()
    with pytest.raises(G.Late):
        c([{"role": "user", "content": "q"}], tools=False, deadline=time.perf_counter() + 1.5)
    assert time.perf_counter() - t0 < 3
    with pytest.raises(G.Late):
        c([{"role": "user", "content": "q"}], tools=False, deadline=time.perf_counter() + 0.5)
