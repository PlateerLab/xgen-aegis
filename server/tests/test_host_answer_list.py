"""관제 대화의 답 목록(agent.ask 의 머리 종류 고르기, 관리 콘솔이 넣는 모델 LangChainChat).

답 목록은 모델이 목록 도구로 실제로 가져온 목록이다. 대상을 종류 이름이 아닌 말(「도우미」 · 「업무」)로 불러 꾸밈말의 종류
(「모델을 쓰는」 의 모델)가 질문에 나와도 그 종류로 목록을 바꾸지 않는다.
그래프는 이 파일에서 만든 작은 합성 그래프, 모델은 차례로 답하는 가짜 채팅 모델이다.
"""
import copy
from typing import Any

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field

from xgen_operations_intelligence_server import agent as G
from xgen_operations_intelligence_server import index as A

GRAPH = {
    "readAt": "2026-12-01T00:00:00Z",
    "product": "XGEN",
    "types": {
        "Agent": {"label": "에이전트", "group": "agent"},
        "Model": {"label": "모델", "group": "model"},
    },
    "groups": {"agent": "에이전트", "model": "모델"},
    "labels": {"severity": ["높음", "보통", "낮음"], "kind": {"setting": "설정으로 해결", "product": "제품 보강", "ops": "운영 조치"}},
    "nodes": [
        {"id": "agent:a1", "type": "Agent", "title": "보고서 작성 도우미", "attrs": [["공유", "예"]], "ops": []},
        {"id": "agent:a2", "type": "Agent", "title": "일정 정리 비서", "attrs": [["공유", "아니요"]], "ops": []},
        {"id": "model:m1", "type": "Model", "title": "test-model-large", "attrs": [["제공자", "시험"]], "ops": []},
    ],
    "edges": [
        {"s": "agent:a1", "p": "사용", "o": "model:m1"},
        {"s": "agent:a2", "p": "사용", "o": "model:m1"},
    ],
    "gaps": [],
}


class ScriptedChat(BaseChatModel):
    """도구 호출 → 마지막 글 답을 차례로 돌려주는 가짜 채팅 모델(tests/test_agent_ontology.py 의 것과 같다)."""

    replies: list[Any] = Field(default_factory=list)

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        return self.bind(tools=tools, **kwargs)

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        return ChatResult(generations=[ChatGeneration(message=copy.deepcopy(reply))])


def call(name, args, n=0):
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": f"c{n}", "type": "tool_call"}])


def ask(answer: str):
    # 모델을 하나 열어 보고(그 항목이 「다룬 항목」 에 남는다) 에이전트 목록을 센 뒤 답한다
    replies = [call("get_item", {"ref": "test-model-large"}, 0), call("find_items", {"type": "에이전트", "where": []}, 1), AIMessage(content=answer)]
    return G.ask(A.GovernanceIndex(GRAPH), "모델을 쓰는 도우미는?", chat=G.LangChainChat(ScriptedChat(replies=replies)))


def test_answer_that_names_the_tool_list_keeps_it():
    assert ask("2개입니다. 「보고서 작성 도우미」, 「일정 정리 비서」입니다.")["list"] == ["agent:a1", "agent:a2"]
    # 이름 하나와 목록 수가 같아도 그 목록이다
    assert ask("2개입니다. 「보고서 작성 도우미」 등입니다.")["list"] == ["agent:a1", "agent:a2"]


def test_answer_that_does_not_name_the_tool_list_still_uses_the_tool_list():
    # 답이 도구 목록을 말하지 않아도 답 목록은 모델이 도구로 가져온 목록이다(질문의 종류 낱말로 바꾸지 않는다)
    assert ask("쓰는 모델은 하나입니다.")["list"] == ["agent:a1", "agent:a2"]
