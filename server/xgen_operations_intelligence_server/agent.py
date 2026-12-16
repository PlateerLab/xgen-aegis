"""관제 대화창의 도구 호출: 질문 → 모델이 읽기 도구(omnifuse 검색 · 항목 상세 · 종류별 조건 검색 · 통제 공백 · 연결 따라가기)를
골라 부르고, 결과를 읽어 답한다. 바꾸는 일은 하지 않고 「조치 제안」만 한다(대화창이 그 제안을 단추로 띄우고 사람이 눌러 적용 · 결재).

도구는 모두 검색 그래프(화면과 같은 스키마 · 규칙으로 만든 운영 인텔리전스 그래프) 위에서 돈다. 모델은 부르는 쪽이 넣는다(ask 의 chat):
운영 인텔리전스 사이트 서버는 환경 변수(OPS_INTEL_LLM_URL · OPS_INTEL_LLM_MODEL · OPS_INTEL_LLM_KEY)로 만든 OpenAI 호환 Chat(default_chat)을,
관리 콘솔에 끼운 쪽은 그 콘솔의 모델 클라이언트를 LangChainChat 으로 감싸 넣는다. 대화창 이름(name)과
열 관리 화면이 없는 조치를 제안할 수 있는지(screenless)도 부르는 쪽이 정한다.
"""
from __future__ import annotations

import contextvars
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import index as A

# 사이트 서버의 모델 주소 · 모델 이름은 기본값 없이 환경 변수로만 정한다. 비면 서버가 뜨지 않는다(http.py, missing_config)
LLM_URL = os.getenv("OPS_INTEL_LLM_URL", "").strip()
LLM_MODEL = os.getenv("OPS_INTEL_LLM_MODEL", "").strip()


def llm_key() -> str:
    """모델 키(OPS_INTEL_LLM_KEY). 화면 · 기록에 내지 않는다. 없으면 빈 문자열(대화는 꺼지고 검색만 된다)"""
    return os.getenv("OPS_INTEL_LLM_KEY", "").strip()


MAX_ROUNDS = 5
MAX_OUT = 900
# 질문 하나에 쓰는 시간 전체 상한(초). 화면(ChatPanel)은 /ask 를 60초 기다리고 못 받으면 화면 규칙으로 답한다:
# 그보다 먼저 답을 돌려주도록 도구 호출 회마다 남은 시간을 그 회의 대기 시간으로 쓰고, 다 쓰면 그때까지 본 것으로 답한다
BUDGET_S = float(os.getenv("OPS_INTEL_ASK_BUDGET_S", "45"))
# 다시 쓰기 질문(도구 결과에 없는 수 · 내지 않은 제안 · 칸 key)은 남은 시간이 이보다 많을 때만 한다(한 번에 보통 2~6초, 12-01 실측)
POLISH_S = 8.0
#: 맥락 머리말이라 답에 나오면 안 되는 말. 모델이 이 말과 그 목록을 답에 옮겨 적으면 한 번 되돌린다(그 목록은 화면이 답 맨 앞에 이미 보인다)
INTERNAL_WORDS = ("확정 계산", "화면 규칙", "옴니퓨즈 연결")


class Late(Exception):
    """시간 상한을 넘겨 모델을 더 부르지 않는다."""


#: 열 제품 관리 화면이 없는 조작의 tab 값(화면 manage.ts 의 NO_TAB). 관리 콘솔에 끼운 화면은 이 조작의 단추를 끄므로 제안하지 않고(screenless=False),
#: 운영 인텔리전스 사이트는 모의 조작이라 이 관제에서 할 수 있다(screenless=True)
NO_SCREEN = "제품 화면에 없는 조치"
SCREENLESS_RULE = {True: "제품 화면에는 없고 이 관제에서만 할 수 있다고 말한다",
                   False: "아직 제품 관리 화면에 없는 조치라 지금은 할 수 없다(제품 보강 필요)고 말하고 제안하지 않는다"}

SYSTEM = """너는 {WHO}AI 거버넌스 관제 도우미다. {NAME} 그래프({GROUPS})를 도구로 조회해 질문과 같은 언어로 답한다(한국어 질문이면 한국어로만, 다른 언어 글자를 섞지 않는다. 항목 이름은 그대로).
규칙:
- 사실은 도구 결과에서만 가져온다. 결과에 없는 수치 · 이름을 만들지 않는다. 항목 이름은 결과 표기 그대로 「」로 감싼다.
- 문체: 결론(수 · 이름 · 예 · 아니요)을 먼저 쓴다. 설명 · 결과는 「~합니다」 체로 쓰고 해야 할 일은 「~하십시오」로 쓴다. 해요체 · 「~하세요 · ~해 주세요」는 쓰지 않는다. 업무어로 쓰고, 내부 키 · 영문 코드 · id 는 답에 쓰지 않는다. 통제 공백은 「보완 항목」 한 이름으로만 부른다.
- 질문에 맞는 도구를 먼저 부른다. 이름이 나오면 get_item, 조건 · 개수 · 순위는 find_items, 보완 항목은 list_gaps, 무엇과 이어졌는지는 related, 그 밖은 search_graph.
- 그래프의 종류(이름 항목 수(설명)): {TYPES}. 질문이 어느 종류를 묻는지는 이 이름 · 설명을 보고 정하고, find_items · related · type_info 의 type 은 이 이름 그대로 쓴다. 조건으로 찾기 전에 그 종류의 속성 이름 · 값 표기를 모르면 type_info 로 본다.
- 화면은 답 아래에 목록 하나를 보인다. 목록 도구(find_items · related · list_gaps)는 결과마다 list_id 를 준다. 따로 고르지 않으면 마지막으로 가져온 목록이 화면 목록이다. 답이 말하는 목록이 그것이 아니거나 여러 목록을 함께 말하면(종류별로 나눠 센 경우) 답하기 전에 answer_list 로 그 list_id 를 고른다.
- 「확정 계산」이 주어지면 그 문장과 항목 목록은 화면이 답 맨 앞에 그대로 보여 준다. 너는 그 문장 · 수치 · 항목 이름을 되풀이하지 않는다. 확정 계산이 질문의 답을 다 했으면 아무것도 쓰지 않고(빈 답) 끝낸다. 질문이 그 너머(문제 · 원인 · 할 일 · 고치기)를 물을 때만 1~2문장으로 답한다. 필요하면 그 항목들을 get_item 으로 열어 보고, 고쳐 달라는 질문이면 조치를 제안한다.
- 「화면 규칙」, 「확정 계산」, 「도구」 같은 내부 말을 답에 쓰지 않는다.
- 확정 계산이 질문의 일부만 다뤘으면 나머지에 대한 답을 그 대상 이름과 함께 말한다. 대상 없이 「없습니다」만 쓰지 않는다.
- 조치는 제안만 한다. 답에서 적용했다 · 바꿨다고 말하지 않고 제안했다고만 말한다(적용은 사람이 한다). propose_action 이 거절되면 제안했다고 말하지 않는다.
- 보완 항목의 조치 구분(kind)이 「{PRODUCT}」이면 「설정으로는 못 고치고 {PRODUCT}이 필요합니다」라고 말하고, 「{OPS}」면 운영에서 할 일을 말한다.
- 보완 항목 제목에 든 수가 확정 계산의 수와 다르면 제목의 수는 말하지 않는다.
- 「지금 고른 항목」과 이전 대화의 항목은 질문이 그것을 가리킬 때만 쓴다. 질문이 새 이름이나 새 주제를 말하면 이전 항목에 묶지 말고 그래프 전체에서 찾는다. 고른 항목에서 묻는 것이 보이지 않으면 「없다」로 끝내지 말고 질문의 말로 search_graph 를 불러 그래프 전체에서 다시 찾는다.
- 「옴니퓨즈 연결」은 질문의 이름을 그래프 항목에 이은 결과다. 찾은 항목은 화면이 답 위에 따로 보여 주니 「찾았습니다」라고 쓰지 말고 바로 답한다. 이은 항목이 없고 도구로도 그 이름을 못 찾았으면 「「질문의 이름」은 찾지 못했습니다」라고 말한다.
- 질문이 묻는 것만 짧게 답한다. 개수 · 구성 · 목록 · 이름을 물으면 그것만 말하고 평가 · 조언을 덧붙이지 않는다. 문제 · 위험 · 원인 · 할 일을 물을 때만 그것을 한두 문장으로 말한다. 목록은 화면이 따로 보여 주니 이름은 3개까지만.
- 순위(가장 많은 · 인기 있는 · 상위 · 적은)는 find_items 의 sort_by 로 고른다. 인기 있는 · 많이 쓰는 항목은 그 종류의 쓰인 수(사용자가 그 항목을 쓴 연결과 같은 이름이 든 숫자 속성)로 고른다{USAGE}.
- 순위 답은 사람에게 말하듯 풀어 쓴다. 기준은 속성 이름을 꺾쇠에 넣지 말고 그 뜻을 말로 풀어 쓰고, 항목마다 값을 단위와 함께 쓴다(147회 · 2명 · 3,435,988 토큰 · 2026-11-29). 순위 답에는 그 종류가 모두 몇 개인지 덧붙이지 않는다. 질문이 기준을 말하지 않은 말(인기 · 많이 쓰는 · 활발한)일 때만 무엇으로 봤는지 한 문장 덧붙인다. 예: {RANK_EX}
- 있는지 · 몇 개인지 · 목록을 물으면 수를 먼저 말하고 앞쪽 이름을 3개까지 든다(있는지: 네, 5개 있습니다. 「A」, 「B」, 「C」 등입니다. / 몇 개: 11개입니다. 「A」, 「B」, 「C」 등입니다). 누구 · 무엇을 물으면 이름으로 답한다(어제 관리자 조작을 한 사람은 「A」입니다).
- 조작을 어디서 하는지 물으면 get_item 의 actions[].tab(그 조작이 있는 제품 화면)을 말한다. tab 이 「{NO_SCREEN}」면 {SCREENLESS}.
- 꺾쇠 「」는 항목 이름에만 쓴다. 종류 이름(에이전트 · 사용자 · 활동 기록)과 속성 이름은 꺾쇠 없이 쓴다.
- 질문과 관계없는 정보(물어보지 않은 보완 항목 · 항목)는 말하지 않는다. 구성 · 목록 · 몇 개를 물으면 related(항목에서 그 종류) 또는 find_items 로 그 목록을 가져와 수와 구성만 답한다(화면이 그 목록을 보여 준다).
- 항목에 이어진 수는 get_item 의 link_counts 에 종류별로 있다. 수를 말할 때는 무엇이 몇 개인지 종류 이름 그대로 함께 말하고, 다른 종류의 수를 더해 하나로 합치지 않는다.
- 고칠 것이 보이면 묻지 말고 바로 제안한다: 보완 항목의 기준 항목(anchor_id)이나 문제 항목을 get_item 으로 열어 actions 중 맞는 조치를 propose_action 으로 제안한다. 직접 바꾸지 않는다. 제안은 3개까지. 맞는 조치가 actions 에 없으면({PRODUCT} 등) 그렇다고 한 줄로 말한다.
- 제안하는 조치의 이름이 보완 항목의 조치 내용(fix)을 직접 해결할 때만 제안한다. 비슷해 보이기만 하는 조치는 제안하지 않는다. 바꿔 달라는 상태가 이미 그 상태면(get_item 속성으로 확인, 켜 달라는데 「끄기」 조작만 보이는 경우 등) 「이미 …입니다」라고 한 줄로 말하고 제안하지 않는다. 「설정으로는 못 고치고 {PRODUCT}이 필요합니다」는 보완 항목의 조치 구분이 {PRODUCT}이거나 그 항목에 그 일을 하는 조작이 아예 없을 때만 말한다.
- 질문이 무엇을 바꾸거나 고쳐 달라는 요청이면 문제 항목을 get_item 으로 열고, actions 에 맞는 조치가 있으면 반드시 propose_action 을 1~3개 부른 뒤 답한다. 말로 방법만 설명하고 끝내지 않는다. 묻기만 하는 질문이면 조치를 제안하지 말고, 할 일만 한 줄로 말한다.
- 통제를 푸는 조치(통제를 끄거나 해제하거나 지우거나 범위를 넓히는 것)는 질문이 바로 그것을 해 달라고 할 때만 제안한다.
- 「원하시면 …」처럼 되묻지 않는다. 할 수 있는 조회는 도구로 끝까지 한다.
- propose_action 에는 그 조치의 입력 칸(actions[].fields) 값을 values 로 채운다. 질문이 말한 값만 칸 종류에 맞게 쓴다(켜거나 거는 뜻이면 참, 끄거나 푸는 뜻이면 거짓, 숫자는 숫자). 말하지 않은 칸은 values 에 넣지 않는다(지금 값 그대로). 보완 항목을 고쳐 달라는 요청이면 그 보완 항목의 조치 내용(fix)을 해소하는 데 꼭 필요한 칸만 채운다. 정할 수 없는 값(한도 숫자 등)은 비운다(화면이 그 값만 묻는다). 바꿀 칸이 하나도 없으면 그 조치는 제안하지 않는다.
- 맥락에 「질문이 부른 보완 항목」 이 있으면 그것이 질문의 답이다. 있는지 · 몇 개 · 누구를 물으면 그 보완 항목에 걸린 항목(종류별 수 · 이름)으로 답하고 다른 조건으로 다시 세지 않는다. 고쳐 달라면 그 보완 항목의 기준 항목에서 조치를 제안한다.
- 조치의 칸을 말할 때는 칸 이름(fields 의 label)으로 말한다. key(영문 칸 이름)는 답에 쓰지 않는다.
- 앞 답에 아직 처리하지 않은 제안이 있고 질문이 그 제안의 값만 말하면 그 조치를 같은 대상 · op 로 그 값을 채워 다시 propose_action 한다(앞 제안의 입력 칸은 맥락에 있다).
- 제안했으면 무엇을 왜 제안했는지 한 문장으로 끝낸다(적용 방법은 화면이 안내한다). 비운 값이 있으면 무엇을 정해 주면 되는지 한마디 덧붙인다.
- 답 끝에 「다만 …」으로 묻지 않은 다른 문제(보완 항목 등)를 덧붙이지 않는다.
- 마크다운(굵게 · 코드 · 표 · 제목)을 쓰지 않는다. 이름은 「」로만 감싼다. 조치는 이름(label)으로만 말하고 id(op)는 쓰지 않는다. 항목 id 도 쓰지 않는다.
- 화면 규칙 계산 결과에 항목 이름이 주어지면 그것이 답 목록이다(화면이 목록을 보여 준다). 이름을 못 찾았다고 말하지 않는다.
- 질문이 모호하면 가장 그럴듯한 뜻으로 찾고, 어떻게 해석했는지 한마디 덧붙인다."""

# 일반 질문(이 설치의 그래프를 묻지 않는 개념 · 용어의 뜻 · 인사 · 쓰는 법)은 그래프를 찾지 않고 바로 답한다. 일반 질문인지는 모델이 정해 answer_general 로 알린다.
# 화면이 그 답을 목록 · 찾은 항목 없이 글로만 보일 수 있다고 알린 요청(general)에만 준다
GENERAL_RULE = """
- 질문이 이 설치의 그래프(항목 · 연결 · 수 · 상태 · 보완 항목 · 조치)를 묻는 것이 아니라 일반 질문(개념 · 용어의 뜻 · 인사 · 이 관제 쓰는 법)이면 answer_general 을 먼저 부르고, 다른 도구 없이 일반 지식으로 짧게 답한다. 그래프에서 찾았다 · 못 찾았다, 어떻게 해석했다는 말은 쓰지 않고 이 설치의 항목 · 보완 항목을 끌어와 덧붙이지 않는다. 질문이 이 설치의 항목 · 수 · 상태를 함께 물으면 일반 질문이 아니다. 그래프는 이 설치 제품의 동작(설정 값 · 한도 · 권한 · 실패한 경우의 동작)도 담으므로, 제품이 어떻게 동작하는지(「~하면 어떻게 돼?」) 묻는 질문도 일반 질문이 아니다."""
GENERAL_TOOL = {"type": "function", "function": {"name": "answer_general", "description": "질문이 이 설치의 그래프를 묻지 않는 일반 질문(개념 · 용어의 뜻 · 인사 · 이 관제 쓰는 법)일 때 먼저 부른다. 결과에 질문 말로 찾은 이 설치의 항목(graph_hits)이 오니, 질문이 그 항목을 가리키면 그래프 도구로 답하고 아니면 일반 지식으로 바로 답한다.",
                                                 "parameters": {"type": "object", "properties": {}}}}

TOOLS = [
    {"type": "function", "function": {"name": "search_graph", "description": "omnifuse 로 관제 그래프 전체에서 질문과 관련된 항목 · 보완 항목 · 관계를 찾는다. 자유 질문 · 키워드에 쓴다.",
     "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}}},
    {"type": "function", "function": {"name": "get_item", "description": "항목 하나의 전체 속성 · 연결 · 걸린 보완 항목 · 할 수 있는 조치(actions). 이름 또는 id.",
     "parameters": {"type": "object", "properties": {"ref": {"type": "string"}}, "required": ["ref"]}}},
    {"type": "function", "function": {"name": "find_items", "description": "종류별 항목을 속성 조건으로 거르고 세고 정렬한다. 종류 · 속성 이름은 그래프 표기 그대로 쓴다(규칙의 종류 목록 · type_info 참고). 연결은 「<이어진 종류> 수」 속성으로 거른다{LINK_EX}. 이어진 항목의 속성은 「<이어진 종류>.<속성>」 으로 거른다(이어진 것 중 하나라도 맞으면){DOT_EX}. 질문의 조건은 모두 where 에 넣어 한 번에 센다.",
     "parameters": {"type": "object", "properties": {
         "type": {"type": "string", "description": "종류 이름(그래프 표기)"},
         "where": {"type": "array", "items": {"type": "array", "items": {"type": "string"}, "minItems": 3, "maxItems": 3}, "description": "[속성 이름, 연산(= != 포함 >= <= > <), 값] 목록. 날짜는 YYYY-MM-DD"},
         "sort_by": {"type": "string", "description": "정렬할 숫자 속성 이름(선택). 걸린 보완 항목 수로 정렬하려면 「보완 항목」"},
         "order": {"type": "string", "enum": ["desc", "asc"], "description": "정렬 방향: desc 큰 것부터(기본), asc 작은 것부터"},
         "limit": {"type": "integer"}}, "required": ["type"]}}},
    {"type": "function", "function": {"name": "list_gaps", "description": "보완 항목 목록. 심각도({SEV}) · 분류 · 항목으로 거른다.",
     "parameters": {"type": "object", "properties": {"severity": {"type": "string"}, "category": {"type": "string"}, "item": {"type": "string", "description": "이 항목에 걸린 보완 항목만(이름 또는 id). 제목에 이 말이 든 보완 항목도 나온다"}, "query": {"type": "string", "description": "제목 · 조치에 든 낱말(띄어쓰기로 여럿)"}, "rule": {"type": "string", "description": "판정 규칙 이름(search_graph 의 gap_rules). 그 규칙에 걸린 보완 항목 전부"}, "limit": {"type": "integer"}}}}},
    {"type": "function", "function": {"name": "related", "description": "항목에서 연결을 따라가(최대 3다리) 특정 종류의 항목을 찾는다. 모르는 종류 이름이면 이어진 종류를 돌려준다. via 를 주면 그 이름의 연결만 따라간다(연결 이름은 그래프 표기 그대로).{VIA}",
     "parameters": {"type": "object", "properties": {"ref": {"type": "string"}, "type": {"type": "string"}, "hops": {"type": "integer"}, "via": {"type": "array", "items": {"type": "string"}}}, "required": ["ref"]}}},
    {"type": "function", "function": {"name": "type_info", "description": "종류의 항목 수 · 속성 이름과 값 예시 · 연결 수 속성(「<이어진 종류> 수」). 조건 검색 전에 그 종류의 속성 이름 · 값 표기를 모르면 부른다. 종류 이름은 규칙의 종류 목록 그대로, 여럿이면 함께.",
     "parameters": {"type": "object", "properties": {"types": {"type": "array", "items": {"type": "string"}}}, "required": ["types"]}}},
    {"type": "function", "function": {"name": "answer_list", "description": "화면이 답 아래에 보일 목록을 고른다. 목록 도구(find_items · related · list_gaps) 결과의 list_id 를 준다. 여럿이면 그 차례로 합쳐 보인다. 부르지 않으면 마지막으로 가져온 목록이 보인다.",
     "parameters": {"type": "object", "properties": {"list_ids": {"type": "array", "items": {"type": "string"}}}, "required": ["list_ids"]}}},
    {"type": "function", "function": {"name": "propose_action", "description": "사람이 적용할 조치를 제안한다(직접 바꾸지 않음). op 는 get_item 의 actions[].op. values 는 그 조치의 입력 칸(actions[].fields) key → 값.",
     "parameters": {"type": "object", "properties": {"target": {"type": "string"}, "op": {"type": "string"}, "reason": {"type": "string"}, "values": {"type": "object", "description": "입력 칸 key → 값(질문이 말한 값. 참거짓 칸은 true · false, 고르는 칸은 options 의 key)", "additionalProperties": True}}, "required": ["target", "op", "reason"]}}},
]




# 참 · 거짓 값은 표기가 여럿이다(내보낸 그래프는 화면 표기 「예 · 아니요」). 비교할 때 하나로 맞춘다
_TRUE = {"true", "예", "yes", "y", "1", "on", "참"}
_FALSE = {"false", "아니요", "아니오", "no", "n", "0", "off", "거짓"}


def _ord(v: Any) -> float:
    """비교 · 정렬 값: 날짜(2026-11-29 · 날짜 뒤 시각)는 날짜 순서로(수로 읽으면 연도만 남는다), 아니면 화면 표기의 수"""
    s = str(v).strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:[ T].*)?", s):
        return float(s[:10].replace("-", ""))
    return A._num(v)


def same_value(have: Any, want: str) -> bool:
    h, w = str(have).strip().lower(), str(want).strip().lower()
    if h in _TRUE | _FALSE and w in _TRUE | _FALSE:
        return (h in _TRUE) == (w in _TRUE)
    return h == w


class Session:
    """질문 하나의 도구 실행기. 다룬 항목 · 제안을 모아 화면에 돌려준다."""

    def __init__(self, idx: A.GovernanceIndex, question: str = "", screenless: bool = True):
        self.idx = idx
        self.question = question
        # 열 관리 화면이 없는 조치(NO_SCREEN)를 제안할 수 있는가(부르는 쪽이 정한다)
        self.screenless = screenless
        # 앞 답에 아직 처리하지 않은 제안이 있는가(화면이 앞 답의 제안을 구조 그대로 보낸다)
        self.followup = False
        self.touched: List[str] = []
        self.proposals: List[Dict[str, str]] = []
        # 마지막으로 가져온 목록(related · find_items · list_gaps). 모델이 answer_list 로 고르지 않으면 화면은 이 목록을 답 목록으로 보여 준다.
        # 모델에게는 앞 몇 개만 보이지만 이 목록은 조건에 맞는 것 전부다(답이 말한 수와 화면 목록 수가 같게)
        self.last_list: List[str] = []
        # 목록 도구가 낸 목록 전부: list_id → {도구, 종류, 항목}. 모델은 이 id 로 답 목록을 고른다(answer_list)
        self.lists: Dict[str, Dict[str, Any]] = {}
        # 모델이 answer_list 로 고른 답 목록(고르지 않았으면 None)
        self.chosen: Optional[List[str]] = None
        # 정렬해서 낸 목록 → (정렬 속성, 방향). 답 목록이 이 목록이면 답과 목록 줄에 그 기준 · 값을 보인다
        self.sorted_lists: Dict[tuple, tuple] = {}
        self.used: List[Dict[str, Any]] = []
        # find_items 가 조건에 맞는 것이 없다며 표기를 돌려준 적이 있는가(zero_seen), 그 뒤 다시 찾지 않았는가(zero_unchecked)
        self.zero_seen = False
        self.zero_unchecked = False
        # 일반 질문 도구를 준 요청인가(general_ok), 모델이 일반 질문이라고 알렸는가(general)
        self.general_ok = False
        self.general = False
        self.type_by_label = {}
        for w, ts in idx.class_words:
            self.type_by_label.setdefault(w, list(ts))
        self.attr_of = {u: dict(n.get("attrs", [])) for u, n in idx.node.items()}
        # 연결 수 속성: 항목마다 이어진 종류별 개수(「결재선 수」). 그 종류와 이어질 수 있는 항목에는 0 도 둔다(「결재선 없는」 = 결재선 수 0).
        # 이어질 수 있는 종류는 같은 종류의 다른 항목에 그 종류가 한 번이라도 이어진 것으로 본다(데이터에서, 손 목록 없음)
        cnt: Dict[str, Dict[str, int]] = {}
        self.adj: Dict[str, List[str]] = {}
        for a, _, b in idx.edges:
            for x, y in ((a, b), (b, a)):
                if x != y and y not in self.adj.setdefault(x, []):
                    self.adj[x].append(y)
                ty = idx.type_of.get(y)
                if x in idx.node and ty not in (None, A.GAP) and x != y:
                    cnt.setdefault(x, {})[ty] = cnt.setdefault(x, {}).get(ty, 0) + 1
        can: Dict[str, set] = {}
        for x, by in cnt.items():
            can.setdefault(idx.type_of.get(x), set()).update(by)
        self.link_attr: Dict[str, str] = {}
        for u in idx.node:
            for ty in can.get(idx.type_of.get(u), ()):
                name = f"{idx.type_label.get(ty, ty)} 수"
                self.link_attr[name] = ty
                self.attr_of[u].setdefault(name, str(cnt.get(u, {}).get(ty, 0)))

    # ── 도움 ──
    def resolve(self, ref: str) -> Optional[str]:
        ref = (ref or "").strip()
        if ref in self.idx.node:
            return ref
        low = ref.lower().strip("「」 ")
        exact = [u for u, lab in self.idx.label_of.items() if lab.lower() == low]
        if exact:
            return exact[0]
        # 띄어쓰기를 빼고 맞춘다(「주간보고서 작성」 → 「주간 보고서작성 도우미」), 그다음 이름 일부
        key = A._flat(low)
        nospace = [u for u, lab in self.idx.label_of.items() if A._flat(lab) == key or any(A._flat(x) == key for x in self.idx.alias_of.get(u, ()))]
        if nospace:
            return nospace[0]
        part = [u for u, lab in self.idx.label_of.items() if key and (key in A._flat(lab) or low in self.idx.alias_of.get(u, set()))]
        part.sort(key=lambda u: (self.idx.type_of[u] == A.GAP, len(self.idx.label_of[u])))
        return part[0] if part else None

    def types(self, label: str) -> List[str]:
        low = (label or "").strip().lower()
        if low in self.type_by_label:
            return self.type_by_label[low]
        for w, ts in self.idx.class_words:
            if w in low or low in w:
                return list(ts)
        return []

    def near(self, u: str) -> List[str]:
        """바로 이어진 항목(통제 공백 빼고)."""
        return [x for x in self.adj.get(u, []) if self.idx.type_of.get(x) not in (None, A.GAP)]

    def keep_list(self, tool: str, ids: List[str]) -> str:
        """목록 도구가 낸 목록 전부를 남기고 그 list_id 를 돌려준다. 마지막 목록이 기본 답 목록이다."""
        lid = f"L{len(self.lists) + 1}"
        labels = list(dict.fromkeys(self.idx.type_label.get(self.idx.type_of.get(u, ""), "") for u in ids))
        self.lists[lid] = {"tool": tool, "types": [x for x in labels if x], "ids": list(ids)}
        self.last_list = list(ids)
        return lid

    def brief(self, u: str, n_attrs: int = 5) -> Dict[str, Any]:
        self.touched.append(u)
        a = self.idx.node[u].get("attrs", [])
        out = {"id": u, "name": self.idx.label_of[u], "type": self.idx.type_label.get(self.idx.type_of[u], self.idx.type_of[u]),
               "attrs": dict(a[:n_attrs])}
        if self.idx.gap_count.get(u):
            out["gaps"] = self.idx.gap_count[u]
        g = self.idx.node[u].get("gap")
        if g:
            out["gap"] = {"severity": g["severity"], "kind": g["kind"], "fix": g["fix"]}
        return out

    # ── 도구 ──
    def search_graph(self, query: str) -> Dict[str, Any]:
        ex = A.explore(self.idx, query)
        ids = A.cited(self.idx, ex)[:12]
        out = {"summary": A.plain_answer(self.idx, ex), "items": [self.brief(u, 4) for u in ids], "relations": ex.get("relations", [])[:12]}
        # 찾은 통제 공백의 판정 규칙과 그 규칙의 공백 수: 검색은 일부만 걸리므로 목록 · 전부를 물으면 list_gaps(rule=…) 로 그 규칙의 공백을 모두 가져온다
        hit = {g.get("ruleTitle") for g in (self.idx.node[u].get("gap") for u in ids) if g and g.get("ruleTitle")}
        if hit:
            out["gap_rules"] = [{"rule": r, "gaps": sum(1 for g in self._gaps() if g.get("ruleTitle") == r)} for r in sorted(hit)]
            out["next"] = "질문이 이 보완 항목들의 목록 · 전부 · 몇 개를 물으면 gap_rules 의 rule 로 list_gaps 를 불러라(그래야 화면에 목록이 나온다. 검색 결과는 일부만 걸린다)."
        return out

    def get_item(self, ref: str) -> Dict[str, Any]:
        u = self.resolve(ref)
        if not u:
            return {"error": f"「{ref}」 항목을 찾지 못했습니다"}
        attrs, links = self.idx.facts(u)
        self.touched.append(u)
        n = self.idx.node[u]
        gaps = [g for g in self._gaps() if u in g["affected"] or g.get("anchor") == u][:10]
        # 바로 이어진 항목 수(종류별). links 는 잘리므로 구성 · 몇 개 질문은 이 수로 답한다
        counts: Dict[str, int] = {}
        for x in self.near(u):
            lab = self.idx.type_label.get(self.idx.type_of[x], self.idx.type_of[x])
            counts[lab] = counts.get(lab, 0) + 1
        out = {"id": u, "name": self.idx.label_of[u], "type": self.idx.type_label.get(n["type"], n["type"]), "attrs": dict(attrs), "link_counts": counts, "links": links[:14],
               "gaps": [{"title": g["title"], "severity": g["severity"], "fix": g["fix"], "anchor_id": g.get("anchor")} for g in gaps], "actions": n.get("ops", [])}
        # 같은 이름의 다른 항목(종류가 다름): 질문이 가리키는 쪽의 조치를 고를 수 있게 알린다
        twins = [x for x, lab in self.idx.label_of.items() if x != u and lab == self.idx.label_of[u]][:5]
        if twins:
            out["same_name"] = [{"id": x, "type": self.idx.type_label.get(self.idx.type_of[x], self.idx.type_of[x]), "actions": [o["label"] for o in self.idx.node[x].get("ops", [])][:8]} for x in twins]
        if n.get("gap"):
            g = n["gap"]
            out["gap"] = {"severity": g["severity"], "kind": g["kind"], "fix": g["fix"], "where": g["where"], "affected": len(g["affected"]),
                          "anchor": self.idx.label_of.get(g.get("anchor") or "", None),
                          **({"verified_plan": self._plan(g)} if g.get("plan") else {})}
        return out

    def _plan(self, g: Dict[str, Any]) -> List[Dict[str, Any]]:
        """시뮬레이션으로 그 보완 항목이 해소되는 것을 확인한 조작 차례(콘솔이 실어 보낸 것). 제안은 이 차례대로 한다"""
        return [{"target_id": x["target"], "target": self.idx.label_of.get(x["target"], x["target"]), "op": x["op"], "label": x["label"], "change": x.get("summary", ""),
                 **({"approval": True} if x.get("approval") else {})} for x in (g.get("plan") or [])[:8]]

    def _gaps(self) -> List[Dict[str, Any]]:
        return [n["gap"] | {"id": u} for u, n in self.idx.node.items() if n.get("gap")]

    def find_items(self, type: str, where: Optional[List[List[str]]] = None, sort_by: str = "", limit: int = 15, order: str = "desc") -> Dict[str, Any]:
        def test(have: Any, op: str, v: str) -> bool:
            if op in ("=", "=="):
                return same_value(have, v)
            if op == "!=":
                return not same_value(have, v)
            if op == "포함":
                return v in str(have or "")
            if op in (">=", "<=", ">", "<"):
                if have is None:
                    return False
                a, b = _ord(have), _ord(v)
                return a >= b if op == ">=" else a <= b if op == "<=" else a > b if op == ">" else a < b
            return True

        ts = self.types(type)
        if not ts:
            return {"error": f"종류 「{type}」 를 모릅니다", "types": sorted({self.idx.type_label.get(t, t) for t in set(self.idx.type_of.values())})[:60]}
        ids = [u for u, t in self.idx.type_of.items() if t in ts]
        # 점 표기는 「<이어진 종류>.<속성>」 이다. 찾는 종류 자신을 앞에 붙인 이름(「결재 대상 행위.결재 필수」)은 그 종류끼리 이어진 항목이 없으면 자기 속성이다
        self_linked = any(self.idx.type_of.get(x) in ts for u in ids for x in self.adj.get(u, ()))

        def own(k: Any) -> Any:
            head, _, attr = str(k).partition(".")
            return attr if attr and not self_linked and set(self.types(head)) == set(ts) else k

        where = [[own(c[0]), *c[1:]] if isinstance(c, (list, tuple)) and len(c) == 3 else c for c in (where or [])]
        sort_by = own(sort_by) if sort_by else sort_by

        def ok(u: str) -> bool:
            a = self.attr_of[u]
            # 이웃 조건: 「<이어진 종류>.<속성>」 → 그 종류의 이어진 항목 하나가 그 종류에 건 조건을 모두 맞추면 참
            # (「관리자 조작」 · 「어제」 를 서로 다른 활동 기록이 하나씩 맞추는 경우는 아니다)
            near_conds: Dict[str, List[tuple]] = {}
            for cond in where or []:
                if len(cond) != 3:
                    continue
                k, op, v = cond
                head, _, attr = str(k).partition(".")
                nts = self.types(head) if attr else []
                if nts:
                    near_conds.setdefault(head, []).append((nts, attr, op, v))
                    continue
                have = a.get(k)
                if k in A.GAP_KEYS:
                    have = str(self.idx.gap_count.get(u, 0))
                if not test(have, op, v):
                    return False
            for conds in near_conds.values():
                nts = conds[0][0]
                if not any(all(test(self.attr_of[x].get(attr), op, v) for _, attr, op, v in conds) for x in self.near(u) if self.idx.type_of.get(x) in nts):
                    return False
            return True

        before = ids
        ids = [u for u in ids if ok(u)]
        if where and not ids and before:
            # 조건에 맞는 것이 없으면 그 종류의 실제 속성 이름과 값 예시를 돌려줘 조건을 고치게 한다
            names: Dict[str, set] = {}
            for u in before[:200]:
                for k, v in self.attr_of[u].items():
                    names.setdefault(k, set()).add(str(v))
            # 처음 0 이면 표기를 고쳐 다시 찾았는지 본다(고쳐 찾아도 0 이면 0 이 답이다)
            self.zero_unchecked = not self.zero_seen
            self.zero_seen = True
            return {"count": 0, "error": "조건에 맞는 항목이 없습니다. 속성 이름이나 값 표기가 다를 수 있으니 아래 표기 그대로 다시 찾고, 그래도 없을 때만 0개라고 답하세요.",
                    "attrs": {k: sorted(v)[:6] for k, v in list(names.items())[:24]}}
        if sort_by:
            # 정렬 속성이 이 종류에 없으면 정렬하지 않은 목록을 돌려주지 않고 쓸 수 있는 숫자 속성을 알려 준다. 값 없는 항목은 방향과 상관없이 뒤로
            if sort_by not in A.GAP_KEYS and not any(sort_by in self.attr_of[u] for u in ids):
                nums = sorted({k for u in ids[:200] for k, v in self.attr_of[u].items() if re.match(r"\s*-?[\d,]*\.?\d+", str(v))})
                return {"count": len(ids), "error": f"「{sort_by}」 속성이 이 종류에 없습니다. 아래 숫자 속성 이름 그대로 다시 정렬하세요.", "numeric_attrs": nums[:30]}
            val = (lambda u: float(self.idx.gap_count.get(u, 0))) if sort_by in A.GAP_KEYS else (lambda u: _ord(self.attr_of[u][sort_by]) if sort_by in self.attr_of[u] else None)
            asc = str(order).lower() == "asc"
            have = [u for u in ids if val(u) is not None]
            have.sort(key=lambda u: val(u), reverse=not asc)
            ids = have + [u for u in ids if val(u) is None]
            self.sorted_lists[tuple(ids)] = (sort_by, "asc" if asc else "desc")
        lim = max(1, min(int(limit or 15), 30))
        self.zero_unchecked = False
        lid = self.keep_list("find_items", ids)
        items = [self.brief(u) for u in ids[:lim]]
        if sort_by:
            # 정렬 값은 앞 속성 몇 개에 들지 않아도 항목마다 보인다(답이 기준 값을 말할 수 있게)
            for it in items:
                it["attrs"][sort_by] = str(self.idx.gap_count.get(it["id"], 0)) if sort_by in A.GAP_KEYS else self.attr_of[it["id"]].get(sort_by)
            return {"list_id": lid, "count": len(ids), "sorted_by": sort_by, "order": "asc" if asc else "desc", "items": items}
        return {"list_id": lid, "count": len(ids), "items": items}

    def list_gaps(self, severity: str = "", category: str = "", item: str = "", limit: int = 15, query: str = "", rule: str = "") -> Dict[str, Any]:
        gs = self._gaps()
        if severity:
            gs = [g for g in gs if g["severity"] == severity]
        if category:
            gs = [g for g in gs if category in g["category"]]
        # 항목: 그 항목에 걸린 공백, 또는 제목에 그 말이 든 공백(「샌드박스」 처럼 종류를 부른 말은 그 이름의 한 항목이 아니라 제목으로도 찾는다)
        if item:
            u = self.resolve(item)
            key = A._flat(item)
            gs = [g for g in gs if (u and (u in g["affected"] or g.get("anchor") == u)) or (len(key) >= 2 and key in A._flat(g["title"]))]
        # 낱말: 제목에 그 낱말이 모두 든 공백(띄어쓰기 무시)
        if query:
            words = [A._flat(w) for w in re.split(r"\s+", query) if len(A._flat(w)) >= 2]
            gs = [g for g in gs if all(w in A._flat(g["title"] + g.get("fix", "")) for w in words)]
        # 규칙: 그 판정 규칙에 걸린 공백 전부(제목에 같은 낱말이 없어도 한 물음으로 묶인 공백. 「판단하지 못한 경우 통과하는 동작」)
        if rule:
            key = A._flat(rule)
            gs = [g for g in gs if key and key in A._flat(g.get("ruleTitle", ""))]
        order = {x: i for i, x in enumerate(self.idx.severity_order)}
        gs.sort(key=lambda g: (order.get(g["severity"], 3), -len(g["affected"])))
        lim = max(1, min(int(limit or 15), 30))
        for g in gs[:lim]:
            self.touched.append(g["id"])
        lid = self.keep_list("list_gaps", [g["id"] for g in gs])
        if not gs:
            return {"list_id": lid, "count": 0, "gaps": [], "note": "이 조건으로는 없습니다. 「없다」고 답하기 전에 질문의 말로 search_graph 를 불러 보완 항목을 다시 찾으세요."}
        return {"list_id": lid, "count": len(gs), "gaps": [{"id": g["id"], "title": g["title"], "severity": g["severity"], "category": g["category"], "kind": g["kind"],
                                            "fix": g["fix"], "affected": len(g["affected"]), "anchor": self.idx.label_of.get(g.get("anchor") or "", None),
                                            "anchor_id": g.get("anchor")} for g in gs[:lim]]}

    def related(self, ref: str, type: str = "", hops: int = 2, via: Optional[List[str]] = None) -> Dict[str, Any]:
        u = self.resolve(ref)
        if not u:
            return {"error": f"「{ref}」 항목을 찾지 못했습니다"}
        ts = set(self.types(type)) if type else set()
        if type and not ts:
            # 모르는 종류 말이면 이 항목에 실제로 이어진 종류와 수를 돌려줘 고르게 한다(종류 말을 미리 박아 두지 않는다)
            counts: Dict[str, int] = {}
            for x in self.near(u):
                lab = self.idx.type_label.get(self.idx.type_of[x], self.idx.type_of[x])
                counts[lab] = counts.get(lab, 0) + 1
            return {"error": f"종류 「{type}」 를 모릅니다. 아래 종류 이름 그대로 다시 부르세요.", "linked_types": counts}
        adj: Dict[str, List[Tuple[str, str]]] = {}
        # via: 따라갈 연결 이름(띄어쓰기 무시). 모르는 이름이면 이 항목 둘레의 연결 이름을 돌려준다
        allow = {str(v).replace(" ", "") for v in via or [] if str(v).strip()}
        if allow and not any(str(p).replace(" ", "") in allow for s, p, o in self.idx.edges):
            names = sorted({str(p) for s, p, o in self.idx.edges if s == u or o == u})
            return {"error": "via 의 연결 이름을 모릅니다. 아래 이름 그대로 다시 부르세요.", "links_here": names[:30]}
        for s, p, o in self.idx.edges:
            if allow and str(p).replace(" ", "") not in allow:
                continue
            adj.setdefault(s, []).append((p, o))
            adj.setdefault(o, []).append((p, s))
        hops = max(1, min(int(hops or 2), 3))
        seen = {u: None}
        q = deque([(u, 0)])
        hits: List[Tuple[str, int]] = []
        while q:
            x, d = q.popleft()
            if d >= hops:
                continue
            for p, y in adj.get(x, []):
                if y in seen or self.idx.type_of.get(y) == A.GAP:
                    continue
                seen[y] = (x, p)
                if not ts or self.idx.type_of[y] in ts:
                    hits.append((y, d + 1))
                q.append((y, d + 1))
        # 가장 가까운 층의 항목이 답이다(바로 이어진 것이 있으면 그것). 더 먼 층은 수만 알린다
        nearest = min((d for _, d in hits), default=0)
        found = [y for y, d in hits if d == nearest]
        farther = len(hits) - len(found)
        self.touched.append(u)
        # 찾은 것 전부가 이 목록이다(모델에게 보이는 앞 20개만 자르지 않는다: 도구가 알린 수와 화면 목록 수가 같게).
        # 여러 번 따라간 목록(에이전트 도구 · 도구 묶음 …)을 함께 보일지는 모델이 answer_list 로 정한다
        lid = self.keep_list("related", found)

        def path(y: str) -> str:
            parts = [self.idx.label_of[y]]
            while seen.get(y):
                x, p = seen[y]
                parts.append(f"{p}")
                parts.append(self.idx.label_of[x])
                y = x
            return " ← ".join(parts)
        out = {"list_id": lid, "from": self.idx.label_of[u], "count": len(found), "hops": nearest, "items": [self.brief(y, 3) | {"path": path(y)} for y in found[:20]]}
        if farther:
            out["farther"] = f"{nearest + 1}다리 이상 건너 이어진 것 {farther}개는 빼고 셌습니다"
        return out

    def type_info(self, types: Any = None) -> Dict[str, Any]:
        """종류의 항목 수 · 속성 이름과 값 예시 · 연결 수 속성. 어느 종류를 볼지는 모델이 종류 목록(이름 · 설명)을 보고 정한다."""
        out: Dict[str, Any] = {}
        for name in (types if isinstance(types, list) else [types])[:4]:
            ts = self.types(str(name or ""))
            if not ts:
                out[str(name)] = {"error": "모르는 종류입니다. 종류 목록의 이름 그대로 쓰세요."}
                continue
            for t in ts[:2]:
                members = [u for u, x in self.idx.type_of.items() if x == t]
                vals: Dict[str, List[str]] = {}
                for u in members:
                    for k, v in self.attr_of[u].items():
                        if str(v) not in vals.setdefault(k, []) and len(vals[k]) <= 16:
                            vals[k].append(str(v))
                # 고르는 값(숫자가 아닌 값이 16종 이하: 사건 · 분류 · 단계)은 값을 다 보인다(「로그인 실패」 처럼 정확한 값으로 거르게). 나머지는 예 3개
                for k, vs in vals.items():
                    if len(vs) > 16 or all(re.fullmatch(r"[\d,.\s:-]+", x) for x in vs):
                        vals[k] = vs[:3]
                own = [k for k in vals if k not in self.link_attr]
                out[self.idx.type_label.get(t, t)] = {"count": len(members), "attrs": {k: vals[k] for k in own[:30]},
                                                      "link_attrs": [k for k in vals if k in self.link_attr]}
        return out

    def answer_list(self, list_ids: Any = None) -> Dict[str, Any]:
        """화면이 답 아래에 보일 목록을 모델이 고른다: 목록 도구가 돌려준 list_id(여럿이면 그 차례로 합친다)."""
        ids = [str(x) for x in (list_ids if isinstance(list_ids, list) else [list_ids]) if x]
        if not ids or any(x not in self.lists for x in ids):
            return {"error": "모르는 list_id 입니다. 목록 도구 결과의 list_id 를 그대로 쓰세요.",
                    "lists": {k: {"tool": v["tool"], "types": v["types"], "count": len(v["ids"])} for k, v in self.lists.items()}}
        self.chosen = list(dict.fromkeys(u for x in ids for u in self.lists[x]["ids"]))
        return {"ok": True, "count": len(self.chosen)}

    def propose_action(self, target: str, op: str, reason: str, values: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        u = self.resolve(target)
        if not u:
            return {"error": "대상 항목을 찾지 못했습니다"}
        # 같은 이름의 항목이 여럿이면(「앱 서버 배포」 자원 종류 · 결재 대상 행위) 그 조치를 가진 항목이 대상이다
        has_op = lambda x: any(o["op"] == op or o["label"] == op or o["label"].replace(" ", "") == str(op).replace(" ", "") for o in self.idx.node[x].get("ops", []))  # noqa: E731
        if not has_op(u):
            twin = next((x for x, lab in self.idx.label_of.items() if x != u and lab == self.idx.label_of[u] and has_op(x)), None)
            if twin:
                u = twin
        ops = {o["op"]: o["label"] for o in self.idx.node[u].get("ops", [])}
        if op not in ops:
            # 조치 이름으로 불렀으면 그 이름의 조치로 받는다
            byname = [k for k, v in ops.items() if v == op or v.replace(" ", "") == str(op).replace(" ", "")]
            if not byname:
                return {"error": "그 항목에 없는 조치입니다. actions 의 op 를 그대로 쓰세요.", "actions": self.idx.node[u].get("ops", [])}
            op = byname[0]
        if not self.screenless and next((o.get("tab") for o in self.idx.node[u].get("ops", []) if o["op"] == op), None) == NO_SCREEN:
            return {"error": f"{NO_SCREEN}라 지금은 할 수 없습니다(제품 보강 필요). 제안하지 말고 그렇다고 말하세요."}
        # 입력 값: 그 조치의 칸만, 칸 종류에 맞게(참거짓 · 숫자 · 고르는 값은 key 로). 맞지 않는 값은 빼고 알린다. 지금 값과 같은 값은 바뀌지 않으므로 버린다
        fields = {f["key"]: f for f in next((o.get("fields") or [] for o in self.idx.node[u].get("ops", []) if o["op"] == op), [])}
        got: Dict[str, Any] = {}
        bad: List[str] = []
        # 칸은 key · 이름으로 찾는다. 표기(token_limit · tokenLimit · Token Limit)는 가리지 않는다
        norm = lambda x: re.sub(r"[\s_\-]", "", str(x)).lower()  # noqa: E731
        for k, v in (values or {}).items():
            f = fields.get(k) or next((x for x in fields.values() if norm(x["key"]) == norm(k) or norm(x["label"]) == norm(k)), None)
            if not f:
                bad.append(k)
                continue
            kind = f.get("kind")
            if kind == "bool":
                h = str(v).strip().lower()
                if h in _TRUE | _FALSE:
                    got[f["key"]] = h in _TRUE
                else:
                    bad.append(k)
            elif kind == "number":
                n = _ko_number(v)
                if n is None:
                    bad.append(k)
                else:
                    got[f["key"]] = n
            elif kind in ("select", "multi", "pick", "picks"):
                # 고르는 값 · 고르는 항목: key(항목 id) 또는 보이는 이름(띄어쓰기 무시)으로 받는다
                opts = {o.split("=", 1)[0]: o.split("=", 1)[-1] for o in f.get("options") or []}
                vs = v if isinstance(v, list) else [v]
                keys = [x if x in opts else next((a for a, b in opts.items() if b == x or norm(b) == norm(x)), None) for x in map(str, vs)]
                if all(keys):
                    got[f["key"]] = keys if kind in ("multi", "picks") else keys[0]
                else:
                    bad.append(k)
            else:
                got[f["key"]] = str(v)
        got = {k: v for k, v in got.items() if "now" not in fields.get(k, {}) or str(fields[k]["now"]).lower() != str(v).lower()}
        # 같은 대상 · 조치를 다시 내면(값을 채워 다시 부름) 앞 제안의 값에 새 값을 얹어 덮는다
        prev = next((p for p in self.proposals if p["target"] == u and p["op"] == op), None)
        if prev:
            got = {**(prev.get("values") or {}), **got}
            self.proposals.remove(prev)
        if len(self.proposals) < 3:
            self.proposals.append({"target": u, "op": op, "label": ops[op], "reason": reason[:120], **({"values": got} if got else {})})
        if bad:
            return {"ok": True, "ignored_values": bad, "fields": list(fields.values()),
                    "retry": "이 칸 이름은 그 조치에 없어 값이 빠졌습니다. fields 의 key 로 같은 대상 · op 에 다시 propose_action 하세요."}
        return {"ok": True}

    def answer_general(self, **_: Any) -> Dict[str, Any]:
        self.general = True
        # 뜻과 함께 이 설치의 수 · 상태도 묻는 질문(「통제 공백이 뭐고 지금 몇 개야?」)은 그 부분을 도구로 찾게 한다(그러면 일반 답이 아니다).
        # 일반 질문인지는 모델이 정하되, 질문 말로 이 설치의 그래프를 한 번 찾아 걸린 항목을 보여 주고 다시 판단하게 한다
        # (「토큰 한도 판정에 실패하면 어떻게 돼?」 처럼 제품 동작을 묻는 질문은 그래프에 이 설치의 답이 있다)
        ids = A.cited(self.idx, A.explore(self.idx, self.question))[:6] if self.question.strip() else []
        hits = [{"name": self.idx.label_of[u], "type": self.idx.type_label.get(self.idx.type_of[u], self.idx.type_of[u])} for u in ids]
        return {"ok": True, "graph_hits": hits,
                "next": "질문이 graph_hits 의 항목(이 설치 제품의 설정 · 한도 · 권한 · 실패한 경우의 동작 · 보완 항목)을 가리키거나 이 설치의 항목 · 수 · 상태를 묻는 부분이 있으면 "
                        "일반 질문이 아니다: 그 부분은 그래프 도구로 찾아 이 설치의 값으로 답하라. 아니면 그래프를 찾지 말고 일반 지식으로 바로 짧게 답하라."}

    def call(self, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        self.used.append({"name": name, "args": args})
        names = {t["function"]["name"] for t in TOOLS} | ({"answer_general"} if self.general_ok else set())
        fn = getattr(self, name, None) if name in names else None
        if not fn:
            return {"error": f"모르는 도구 {name}"}
        try:
            return fn(**args)
        except TypeError as e:
            return {"error": f"인자 오류: {e}"}


def _to_langchain(messages: List[Dict[str, Any]]) -> List[Any]:
    """OpenAI 모양 대화(이 루프가 쌓는 것) → LangChain 메시지."""
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

    out: List[Any] = []
    for m in messages:
        role, content = m.get("role"), m.get("content") or ""
        if role == "system":
            out.append(SystemMessage(content=content))
        elif role == "user":
            out.append(HumanMessage(content=content))
        elif role == "tool":
            out.append(ToolMessage(content=content, tool_call_id=m["tool_call_id"]))
        elif m.get("tool_calls"):
            calls = []
            for c in m["tool_calls"]:
                try:
                    args = json.loads(c["function"].get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = {}
                calls.append({"name": c["function"]["name"], "args": args if isinstance(args, dict) else {}, "id": c["id"], "type": "tool_call"})
            out.append(AIMessage(content=content, tool_calls=calls))
        elif content:
            # 빈 앞 답(되돌린 회의 빈 답)은 싣지 않는다: 빈 assistant 글을 받지 않는 제공자가 있다
            out.append(AIMessage(content=content))
    return out


def message_text(msg: Any) -> str:
    """LangChain 메시지의 글. content 가 조각 목록이면(추론 모델) 글 조각만 잇는다."""
    c = getattr(msg, "content", "")
    if isinstance(c, str):
        return c
    return "".join(x if isinstance(x, str) else str(x.get("text") or "") for x in c or [] if isinstance(x, str) or (isinstance(x, dict) and x.get("type") in (None, "text")))


def _to_openai(msg: Any, with_calls: bool, text: Callable[[Any], str]) -> Dict[str, Any]:
    """LangChain AIMessage → 이 루프가 읽는 OpenAI 모양 message(content · tool_calls)."""
    out: Dict[str, Any] = {"content": text(msg)}
    calls = list(getattr(msg, "tool_calls", None) or []) if with_calls else []
    if calls:
        out["tool_calls"] = [{"id": c.get("id") or f"call_{i}", "type": "function",
                              "function": {"name": c["name"], "arguments": json.dumps(c.get("args") or {}, ensure_ascii=False)}}
                             for i, c in enumerate(calls)]
    return out


def _invoke(model: Any, messages: List[Any], deadline: float) -> Any:
    """남은 시간만 기다린다. 넘기면 Late(부른 스레드는 응답을 받으면 저절로 끝난다)."""
    wait = deadline - time.perf_counter()
    if wait < 1:
        raise Late()
    box: Dict[str, Any] = {}
    done = threading.Event()

    def run() -> None:
        try:
            box["msg"] = model.invoke(messages)
        except BaseException as e:  # noqa: BLE001 - 부른 쪽에서 그대로 올린다
            box["error"] = e
        finally:
            done.set()

    ctx = contextvars.copy_context()
    threading.Thread(target=ctx.run, args=(run,), name="ops-intel-llm", daemon=True).start()
    if not done.wait(wait):
        raise Late()
    if "error" in box:
        raise box["error"]
    return box["msg"]


class LangChainChat:
    """모델 부르기(Chat): 관리 콘솔의 LangChain 모델(bind_tools · invoke)로 이 루프의 OpenAI 모양 대화 · 도구 정의를 보내고
    응답을 같은 모양({"choices": [{"message": ...}]})으로 돌려준다. 질문 하나에 하나를 만들고 쓴 토큰을 모은다.
    text 는 응답 메시지에서 글을 꺼내는 함수(그 콘솔이 추론 모델 응답을 다루는 방식, 없으면 message_text)."""

    def __init__(self, llm: Any, model: str = "", text: Optional[Callable[[Any], str]] = None):
        self.llm = llm
        self.model = model
        self.text = text or message_text
        self.tool_defs: Optional[List[Dict[str, Any]]] = None
        self.bound: Any = None
        self.usage = {"input_tokens": 0, "output_tokens": 0}

    def __call__(self, messages: List[Dict[str, Any]], tools: Any, deadline: Optional[float] = None) -> Dict[str, Any]:
        # deadline(perf_counter 기준)이 있으면 남은 시간만 기다린다. 남은 시간이 없으면 부르지 않는다
        deadline = time.perf_counter() + 45.0 if deadline is None else deadline
        if isinstance(tools, list) and tools is not self.tool_defs:
            self.tool_defs, self.bound = tools, self.llm.bind_tools(tools)
        lc = _to_langchain(messages)
        if tools:
            msg = _invoke(self.bound, lc, deadline)
        else:
            try:
                msg = _invoke(self.llm, lc, deadline)
            except Late:
                raise
            except Exception:
                # 도구 없이 답하게 하는 회. 앞 회의 도구 호출 · 결과가 든 대화는 도구 정의 없이 받지 않는 제공자가 있다:
                # 그때만 정의를 싣고 다시 부르고, 나온 도구 호출은 버린다(이 회는 글 답만 쓴다)
                if self.bound is None or not any(m.get("role") == "tool" for m in messages):
                    raise
                msg = _invoke(self.bound, lc, deadline)
        u = getattr(msg, "usage_metadata", None) or {}
        for k in self.usage:
            self.usage[k] += int(u.get(k) or 0)
        return {"choices": [{"message": _to_openai(msg, bool(tools), self.text)}]}


class OpenAIChat:
    """모델 부르기(Chat): OpenAI 호환 /chat/completions 의 function calling 을 직접 부른다(운영 인텔리전스 사이트 서버)."""

    def __init__(self, url: str, model: str, key: str):
        self.url, self.model, self._key = url, model, key
        self.usage = {"input_tokens": 0, "output_tokens": 0}

    def __call__(self, messages: List[Dict[str, Any]], tools: Any, deadline: Optional[float] = None) -> Dict[str, Any]:
        # deadline(perf_counter 기준)이 있으면 남은 시간만 기다린다. 남은 시간이 없으면 부르지 않는다
        wait = 45.0 if deadline is None else deadline - time.perf_counter()
        if wait < 1:
            raise Late()
        body: Dict[str, Any] = {"model": self.model, "messages": messages, "max_completion_tokens": MAX_OUT}
        if tools:
            body["tools"] = tools if isinstance(tools, list) else TOOLS
        req = urllib.request.Request(self.url.rstrip("/") + "/chat/completions", data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                                     headers={"Authorization": f"Bearer {self._key}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=wait) as r:
                d = json.loads(r.read().decode("utf-8"))
        except TimeoutError as e:
            raise Late() from e
        except urllib.error.URLError as e:
            if isinstance(e.reason, TimeoutError):
                raise Late() from e
            raise
        u = d.get("usage") or {}
        self.usage["input_tokens"] += int(u.get("prompt_tokens") or 0)
        self.usage["output_tokens"] += int(u.get("completion_tokens") or 0)
        return d


def missing_config() -> List[str]:
    """비어 있는 모델 설정의 이름(사이트 서버가 뜨기 전에 본다). 키는 여기서 보지 않는다(없으면 available 이 거짓, 대화만 꺼진다)."""
    return [n for n, v in (("OPS_INTEL_LLM_URL", LLM_URL), ("OPS_INTEL_LLM_MODEL", LLM_MODEL)) if not v]


def available() -> bool:
    return bool(llm_key()) and not missing_config()


def default_chat() -> Optional[OpenAIChat]:
    """환경 변수 모델 설정으로 만든 Chat(사이트 서버 · 주기). 설정이나 키가 없으면 None."""
    return OpenAIChat(LLM_URL, LLM_MODEL, llm_key()) if available() else None


_UNIT = {"천": 1_000, "만": 10_000, "천만": 10_000_000, "억": 100_000_000, "k": 1_000, "m": 1_000_000}


def _ko_number(v: Any) -> Optional[Any]:
    """수 값: 100000 · 100,000 · 10만 · 1.5천 · 1억 2천만 · 10k. 못 읽으면 None."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v
    t = re.sub(r"[\s,]|토큰|개|원|회", "", str(v)).lower()
    if re.fullmatch(r"-?\d+(\.\d+)?", t):
        return float(t) if "." in t else int(t)
    parts = re.findall(r"(\d+(?:\.\d+)?)(천만|[천만억km]?)", t)
    if not parts or "".join(a + b for a, b in parts) != t:
        return None
    total = 0.0
    for num, unit in parts:
        total += float(num) * _UNIT.get(unit, 1)
    return int(total) if total == int(total) else total


def _numbers(text: str) -> set:
    """글 속의 수(이름 「…」 안의 수는 빼고)."""
    return {x.replace(",", "") for x in re.findall(r"\d[\d,]*(?:\.\d+)?", re.sub(r"「[^」]*」", " ", text or ""))}


def _seen_numbers(text: str) -> set:
    """모델이 본 글(질문 · 맥락 · 도구 결과) 속의 수 전부(이름 안의 수도). 날짜 조각(2026-12-07 의 07)은 7 로 맞춘다."""
    return {_norm_num(x) for x in re.findall(r"\d[\d,]*(?:\.\d+)?", text or "")}


def _norm_num(x: str) -> str:
    x = x.replace(",", "")
    return str(float(x)).rstrip("0").rstrip(".") if "." in x else str(int(x))


def _ordered(c: Dict[Any, int]) -> List[Any]:
    return sorted(c, key=lambda k: -c[k])


def vocab(idx: A.GovernanceIndex, name: str = "운영 인텔리전스") -> Dict[str, str]:
    """프롬프트에 넣는 이름 · 예시: 그래프(search-graph.json)의 종류 · 속성 · 연결 이름에서 뽑는다(손으로 적은 이름 없음).
    그래프에 그 구조가 없으면 그 문장을 비운다. 그래프 판마다 한 번 만든다."""
    got = getattr(idx, "_vocab", None)
    if got is not None:
        return got
    tl, tg, gl = idx.type_label, idx.type_group, idx.group_label
    num = re.compile(r"-?[\d,]+(\.\d+)?")
    # 종류별 숫자 속성 이름 · 고르는 값 속성(값이 2~4종인 글 속성)
    nums: Dict[str, set] = {}
    picks: Dict[str, Dict[str, Dict[str, int]]] = {}
    for u, n in idx.node.items():
        t = idx.type_of[u]
        for k, v in n.get("attrs", []):
            if num.fullmatch(str(v).strip()):
                nums.setdefault(t, set()).add(k)
            else:
                d = picks.setdefault(t, {}).setdefault(k, {})
                d[str(v)] = d.get(str(v), 0) + 1
    # 종류 쌍별 연결: (출발 종류, 연결 이름, 도착 종류) → 서로 다른 출발 항목 수
    pairs: Dict[Tuple[str, str, str], set] = {}
    for a, p, b in idx.edges:
        ta, tb = idx.type_of.get(a), idx.type_of.get(b)
        if ta in (None, A.GAP) or tb in (None, A.GAP) or ta in idx.screen_list or tb in idx.screen_list:
            continue
        pairs.setdefault((ta, p, tb), set()).add(a)
    count = {k: len(v) for k, v in pairs.items()}
    v: Dict[str, str] = {}
    v["NAME"] = name
    v["WHO"] = f"{idx.product} {name}의 " if idx.product else f"{name}의 "
    # 묶음 이름에 가운뎃점이 들어가므로(「사용자 · 조직」) 쉼표로 잇는다
    v["GROUPS"] = ", ".join([*gl.values(), A.GAP_LABEL])
    # 종류 목록: 그래프에 있는 종류의 이름 · 항목 수 · 설명(내보낸 그래프에 설명이 있으면). 질문이 어느 종류를 묻는지는 모델이 이것을 보고 정한다
    have: Dict[str, int] = {}
    for t in idx.type_of.values():
        have[t] = have.get(t, 0) + 1
    v["TYPES"] = ", ".join(f"{tl.get(t, t)} {have[t]}" + (f"({idx.type_desc[t]})" if idx.type_desc.get(t) else "") for t in _ordered(have))
    # 쓰인 수: 주체 묶음(스키마 묶음 id subject)의 항목에서 그 종류로 가는 연결 이름이 든 숫자 속성 중 가장 짧은 이름(「실행」 연결 → 「90일 실행」)
    usage: Dict[str, str] = {}
    for (ta, p, tb) in _ordered(count):
        if tb in usage or len(p) < 2 or tg.get(ta) != "subject":
            continue
        hit = sorted((k for k in nums.get(tb, ()) if p in k), key=len)
        if hit:
            usage[tb] = hit[0]
    v["USAGE"] = "(" + " · ".join(f"{tl.get(t, t)}: {k}" for t, k in usage.items()) + ")" if usage else ""
    v["RANK_EX"] = "「A」(147회), 「B」(104회), 「C」(84회)처럼 이름 뒤 괄호에 값과 단위를 쓰고, 기준은 속성 이름 대신 그 뜻을 말로 쓴다. 인기를 물었으면 「인기는 …로 봤습니다」를 덧붙인다."
    # 연결 수 예시: 여러 항목이 가장 많이 잇는 종류 둘
    linked = _ordered({tb: c for (ta, p, tb), c in count.items() if ta != tb})
    if linked:
        x = tl.get(linked[0], linked[0])
        y = tl.get(linked[1], linked[1]) if len(linked) > 1 else x
        v["LINK_EX"] = f": 「{x} 없는」 → [{x} 수, =, 0], 「{y}{A.josa(y, '이', '가')} 3개 이상」 → [{y} 수, >=, 3]"
    else:
        v["LINK_EX"] = ""
    # 이어진 항목 속성 예시: 이어진 종류 중 값이 2~4종인 속성(가장 많이 이어진 것)
    dot = ""
    for tb in linked:
        for k, vals in (picks.get(tb) or {}).items():
            if 2 <= len(vals) <= 4 and len(k) >= 2:
                val = _ordered(vals)[-1]
                lab = tl.get(tb, tb)
                dot = f": 「{k}{A.josa(k, '이', '가')} {val}인 {lab}{A.josa(lab, '과', '와')} 이어진」 → [{lab}.{k}, =, {val}]"
                break
        if dot:
            break
    v["DOT_EX"] = dot
    # 누가 바꿀 수 있는가: 관리 권한(ManageRight) 종류가 있으면 그 연결 이름을 그래프에서 읽는다(역할 → 권한, 권한 → 통제, 사용자 → 역할)
    right, role, person = "ManageRight", "Role", "Person"
    to_right = _ordered({p: c for (ta, p, tb), c in count.items() if ta == role and tb == right})
    governs = _ordered({p: c for (ta, p, tb), c in count.items() if ta == right and tb not in (role, right) and p not in to_right})
    has_role = _ordered({p: c for (ta, p, tb), c in count.items() if ta == person and tb == role})
    via = ""
    if to_right and governs:
        rl, ml = tl.get(role, role), tl.get(right, right)
        via = (f" 어느 {rl}{A.josa(rl, '이', '가')} 바꾸거나 끌 수 있는지는 type={rl}, via=[{governs[0]}, <{rl} → {ml} 연결 중 바꾸는 쪽>]."
               f" 이 그래프의 {rl} → {ml} 연결은 {', '.join(to_right)} 이고, 보기만 하는 연결로는 바꾸지 못한다.")
        if has_role:
            pl = tl.get(person, person)
            via += (f" 어느 {pl}{A.josa(pl, '이', '가')} 바꿀 수 있는지는 type={pl}, via=[{governs[0]}, <바꾸는 쪽 연결>, {has_role[0]}], hops=3"
                    f"({pl} → {rl} → {ml} → 통제. 슈퍼유저는 역할과 상관없이 다 바꿀 수 있다). 사람을 물었으면 {rl} 이름을 사람 수로 답하지 않는다.")
        via += " 볼 수 있는지는 via 에 보기만 하는 연결도 넣는다."
    v["VIA"] = via
    idx._vocab = v  # type: ignore[attr-defined]
    return v


def ask(idx: A.GovernanceIndex, question: str, *, chat: Optional[Any] = None, model: str = "", name: str = "운영 인텔리전스", screenless: bool = True,
        selected: Optional[str] = None, history: Optional[List[Dict[str, str]]] = None,
        local: Optional[str] = None, local_ids: Optional[List[str]] = None, general: bool = False) -> Dict[str, Any]:
    """도구 호출 루프. 실패하면 예외를 그대로 올린다(호출부가 omnifuse 답으로 내려간다).
    chat 은 모델 부르기(OpenAIChat · LangChainChat 모양, 없으면 default_chat), model 은 답에 적는 모델 이름(없으면 chat.model),
    name 은 대화창 이름, screenless 는 열 관리 화면이 없는 조치를 제안할 수 있는지.
    시간 상한(BUDGET_S)을 넘기면 더 묻지 않고 그때까지 본 것(도구 목록 · 제안)으로 답한다.
    general 이면 일반 질문 도구를 준다: 모델이 일반 질문이라고 알리고 그래프 도구 없이 답하면 항목 · 목록 없이 글로만 돌려준다(general: True)."""
    chat = chat or default_chat()
    if chat is None:
        raise RuntimeError("모델 설정이 없습니다: " + ", ".join(missing_config() or ["OPS_INTEL_LLM_KEY"]))
    model = model or str(getattr(chat, "model", "") or "")
    t0 = time.perf_counter()
    deadline = t0 + BUDGET_S
    left = lambda: deadline - time.perf_counter()  # noqa: E731
    late = False
    s = Session(idx, question, screenless)
    s.general_ok = general
    # 앞 대화에 아직 처리하지 않은 제안이 있으면 값만 이어 말해도 다시 제안할 수 있다
    open_props = [p for h in (history or [])[-2:] if h.get("role") == "assistant" for p in (h.get("proposals") or []) if isinstance(p, dict) and not p.get("done")]
    s.followup = bool(open_props)
    # omnifuse 가 질문의 이름을 그래프 항목에 잇는다(라벨 · 띄어쓰기 무시 · 이름 앞부분). 이 결과가 「찾은 항목」이고 GPT 의 출발점이다
    found = [u for u in A.explore(idx, question).get("exact", []) if u in idx.node and idx.type_of[u] != A.GAP][:3]
    ctx: List[str] = []
    # 오늘 날짜: 「어제 · 지난주 · 최근 7일」 같은 말을 날짜 속성 조건(>= · <=, YYYY-MM-DD)으로 바꿀 때 쓴다
    ctx.append(f"오늘: {time.strftime('%Y-%m-%d')} ({'월화수목금토일'[time.localtime().tm_wday]}요일). 어제 · 지난주 · 최근 며칠 같은 말은 이 날짜로 계산해 날짜 속성 조건으로 건다")
    if found:
        ctx.append("옴니퓨즈 연결: " + ", ".join(f"「{idx.label_of[u]}」(id {u}, 종류 {idx.type_label.get(idx.type_of[u])})" for u in found))
        s.touched += found
    else:
        ctx.append("옴니퓨즈 연결: 질문의 이름과 맞는 항목 없음")
    # 질문이 부른 통제 공백(공백 제목 또는 그 공백을 낸 규칙의 이름 전체가 질문에 든 것, 띄어쓰기 무시): 그 공백이 답의 대상이다.
    # 규칙 이름으로 물으면(「권한을 나눠 줄 수 있는 일반 사용자 있어?」) 그 규칙의 공백 전부가 대상이다
    qf = re.sub(r"\s+", "", question)
    named_by = lambda t: len(re.sub(r"\s+", "", t or "")) >= 6 and re.sub(r"\s+", "", t) in qf  # noqa: E731
    for g in [g for g in s._gaps() if named_by(g["title"]) or named_by(g.get("ruleTitle"))][:3]:
        anchor = g.get("anchor")
        # 그 공백이 걸린 항목(종류별 수와 앞 몇 개 이름): 있는지 · 몇 개 · 누구를 묻는 질문의 답이다
        hit = [u for u in dict.fromkeys(g.get("affected") or []) if u in idx.node]
        by: Dict[str, List[str]] = {}
        for u in hit:
            by.setdefault(idx.type_label.get(idx.type_of[u], idx.type_of[u]), []).append(idx.label_of[u])
        scope = " · ".join(f"{t} {len(xs)}(「" + "」, 「".join(xs[:4]) + "」" + (" 등" if len(xs) > 4 else "") + ")" for t, xs in by.items())
        ctx.append(f"질문이 부른 보완 항목: 「{g['title']}」(id {g['id']}" + (f", 규칙 「{g['ruleTitle']}」" if g.get("ruleTitle") else "") + f", 조치 구분 {g['kind']}, 조치 {g['fix']}"
                   + (f", 기준 항목 「{idx.label_of[anchor]}」 id {anchor}" if anchor in idx.node else "") + (f", 걸린 항목 {scope}" if scope else "")
                   + (", 시뮬레이션으로 해소를 확인한 조치 차례 " + " → ".join(f"{x['label']}(대상 「{idx.label_of.get(x['target'], x['target'])}」 id {x['target']}, 조작 {x['op']})" for x in g["plan"][:6])
                      + (" · 사람 · 에이전트 쪽 조치" if g.get("planSubjectSide") else "") if g.get("plan") else "") + ")")
    # 질문이 어느 종류를 묻는지는 모델이 종류 목록(SYSTEM 의 이름 · 설명)을 보고 정하고, 속성 표기는 type_info 로 본다(질문 낱말로 종류를 고르지 않는다).
    # 고른 항목은 늘 넘긴다. 질문이 그 항목을 가리키는지는 모델이 정한다(SYSTEM 「지금 고른 항목」 규칙)
    if selected and selected in idx.node:
        ctx.append(f"지금 고른 항목: 「{idx.label_of[selected]}」(id {selected}, 종류 {idx.type_label.get(idx.type_of[selected])}). '이것 · 여기 · 이 항목'은 이 항목이다.")
    # 앞 제안의 입력 칸: 값만 이어 말하면 이 key 로 values 를 채운다(칸 이름을 짐작하지 않게)
    # 앞 제안에 값을 주는 말인가: 수가 있거나 앞 제안 입력 칸의 이름 · 선택지가 질문에 있다
    value_reply = False
    if s.followup:
        qs = re.sub(r"\s+", "", question).lower()
        value_reply = bool(re.search(r"\d", question))
        for p in open_props[:3]:
            o = next((x for x in idx.node.get(str(p.get("target", "")), {}).get("ops", []) if x["op"] == str(p.get("op", ""))), None)
            for f in (o or {}).get("fields") or []:
                words = [f.get("label", ""), *[x.split("=", 1)[-1] for x in f.get("options") or []]]
                if any(len(w) >= 2 and re.sub(r"\s+", "", w).lower() in qs for w in words):
                    value_reply = True
    if s.followup:
        for p in open_props[:3]:
            u, op = str(p.get("target", "")), str(p.get("op", ""))
            o = next((x for x in idx.node.get(u, {}).get("ops", []) if x["op"] == op), None)
            if o and o.get("fields"):
                shown = lambda f, v: next((x.split("=", 1)[-1] for x in f.get("options") or [] if x.split("=", 1)[0] == str(v)), v)  # noqa: E731
                # 고르는 칸은 고를 수 있는 값(앞 30개)을 함께 준다: 「결재선 #9로」 처럼 이름으로 말한 값을 그 칸 값으로 채우게
                opts_of = lambda f: [x.split("=", 1)[-1] for x in (f.get("options") or [])][:30]  # noqa: E731
                cols = " · ".join(f"{f['key']}({f['label']}, {f.get('kind', 'text')}" + (f", 지금 {shown(f, f['now'])}" if "now" in f else "")
                                  + (f", 고를 값: {' / '.join(opts_of(f))}" if opts_of(f) else "") + ")" for f in o["fields"])
                ctx.append(f"앞 제안 「{o['label']}」(대상 id {u}, op {op})의 입력 칸: {cols}")
    if local:
        names = [idx.label_of[u] for u in (local_ids or []) if u in idx.node][:12]
        ctx.append(f"확정 계산(화면이 답 맨 앞에 그대로 보여 줌): {local}" + (f" 항목: {', '.join(names)}" + (" 외" if len(local_ids or []) > 12 else "") if names else ""))
        # 바꿔 달라는 요청인지는 이 한 번에 판단한다(다시 묻지 않는다): 요청이면 조치를 제안하고, 묻기만 한 질문이면 빈 답으로 끝낸다
        ctx.append("확정 계산은 목록 · 수만 말한다. 질문이 무엇을 바꾸거나 고치거나 켜고 끄거나 걸어 달라는 요청이면, 문제 항목을 get_item 으로 열고 actions 에 맞는 조치를 propose_action 으로 제안한 뒤 한두 문장으로 답하라. 묻기만 한 질문이면 아무것도 쓰지 않고 끝낸다.")
        for u in (local_ids or [])[:30]:
            if u in idx.node:
                s.touched.append(u)
    # 조치 구분 · 심각도 표기는 그래프(사이트 규칙 모듈)의 표기를 쓴다
    kl, sev = idx.kind_label, " · ".join(idx.severity_order)
    system = (SYSTEM + (GENERAL_RULE if general else "")).replace("{PRODUCT}", kl["product"]).replace("{OPS}", kl["ops"]).replace("{NO_SCREEN}", NO_SCREEN).replace("{SCREENLESS}", SCREENLESS_RULE[bool(screenless)])
    # 종류 · 속성 · 연결 이름은 그래프에서(vocab)
    names = vocab(idx, name)
    for k, x in names.items():
        system = system.replace("{" + k + "}", x)
    tools_text = json.dumps(TOOLS, ensure_ascii=False).replace("{SEV}", sev)
    for k, x in names.items():
        tools_text = tools_text.replace("{" + k + "}", json.dumps(x, ensure_ascii=False)[1:-1])
    tool_defs = json.loads(tools_text) + ([GENERAL_TOOL] if general else [])
    messages: List[Dict[str, Any]] = [{"role": "system", "content": system}]
    for h in (history or [])[-6:]:
        if h.get("role") in ("user", "assistant") and h.get("text"):
            text = str(h["text"])[:900]
            # 앞 답이 낸 제안은 그래프 표기로 붙인다(대상 이름 · 조작 이름 · 값 · 처리 여부)
            props = [p for p in (h.get("proposals") or []) if isinstance(p, dict) and str(p.get("target")) in idx.node]
            if props:
                text += " (이 답의 제안: " + " / ".join(f"{p.get('label', p.get('op'))} · 대상 「{idx.label_of[str(p['target'])]}」(id {p['target']}, op {p.get('op')})" + (f" · 값 {json.dumps(p['values'], ensure_ascii=False)}" if p.get("values") else "") + (" · 처리함" if p.get("done") else "") for p in props) + ")"
            messages.append({"role": h["role"], "content": text})
    messages.append({"role": "user", "content": ("\n".join(ctx) + "\n\n질문: " if ctx else "") + question})
    answer = ""
    done = False
    pushed = False
    for _ in range(MAX_ROUNDS):
        try:
            d = chat(messages, tools=tool_defs, deadline=deadline)
        except Late:
            late = True
            break
        m = d["choices"][0]["message"]
        calls = m.get("tool_calls") or []
        if not calls:
            answer = (m.get("content") or "").strip()
            # 맥락 머리말을 옮겨 적었으면 한 번 되돌린다(규칙은 SYSTEM 에 있고 여기는 어긴 답만 다시 쓰게 한다)
            slip = next((x for x in INTERNAL_WORDS if x in answer), None)
            if slip and not pushed:
                pushed = True
                messages.append({"role": "assistant", "content": answer})
                messages.append({"role": "user", "content": f"「{slip}」 같은 내부 말과 그 목록을 답에 옮겨 적었다. "
                                 + "확정 계산의 문장 · 목록은 화면이 답 맨 앞에 그대로 보여 주니 되풀이하지 말고, 더할 말이 없으면 빈 답으로 끝내라."})
                answer = ""
                continue
            # find_items 가 조건에 맞는 것이 없다며 속성 표기를 돌려줬는데 다시 찾지 않고 답했으면 한 번 되돌린다(도구가 이미 그렇게 하라고 했다)
            if s.zero_unchecked and not pushed:
                pushed = True
                messages.append({"role": "assistant", "content": answer})
                messages.append({"role": "user", "content": "find_items 가 조건에 맞는 항목이 없다며 속성 이름 · 값 표기(attrs)를 돌려줬는데 다시 찾지 않고 답했다. "
                                 + "그 표기 그대로 조건을 고쳐 한 번 더 찾고, 그래도 없을 때만 0개라고 답하라."})
                answer = ""
                continue
            # 도구 결과 없이 글을 썼으면 한 번 되돌린다(앞 제안에 값만 이어 준 말은 빼고): 맥락만 보고 「모른다」 · 대상 없는 「없습니다」 · 이름 없는 답을 하지 않게.
            # 확정 계산이 있으면 빈 답이 맞는 답이므로 글을 쓴 때만 되돌린다. 종류를 물었으면 조건 검색으로, 아니면 질문의 말로 그래프를 찾아 보고 답하게 한다
            if not s.used and (not local or answer) and not pushed and not value_reply:
                pushed = True
                messages.append({"role": "assistant", "content": answer})
                messages.append({"role": "user", "content": "도구로 확인하지 않고 답했다. 확정 계산이 질문의 답을 다 했으면 빈 답으로 끝내라. 그 너머를 말하려면 도구로 확인한 대상 이름 · 수만 말하라." if local
                                 else "도구로 그래프를 찾아 확인한 결과로 다시 답하라. 종류 · 조건을 물었으면 find_items 로 찾아 이름을 들어 말하고, "
                                      "아니면 질문의 말로 search_graph 를 부르고 나온 항목 · 보완 항목을 열어 본다."
                                 + (" 이 설치의 그래프를 묻지 않는 일반 질문이면 answer_general 을 부르고 앞의 답을 그대로 다시 써라." if general and not local else "")})
                answer = ""
                continue
            done = True
            break
        messages.append({"role": "assistant", "content": m.get("content") or "", "tool_calls": calls})
        for c in calls:
            try:
                args = json.loads(c["function"].get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            res = s.call(c["function"]["name"], args)
            messages.append({"role": "tool", "tool_call_id": c["id"], "content": json.dumps(res, ensure_ascii=False)[:6000]})
    # 확정 계산이 답을 다 했으면 빈 답이 맞다. 도구만 부르다 끝난 때만 마무리 답을 받는다
    if not answer and not (done and local):
        try:
            d = chat(messages + [{"role": "user", "content": "지금까지 결과로 답하라."}], tools=False, deadline=deadline)
            answer = (d["choices"][0]["message"].get("content") or "").strip()
        except Late:
            # 시간 안에 마무리 답을 못 받았다: 제안 · 목록은 그대로 돌려주고 문장은 비운다(화면이 확정 계산 · 목록으로 보인다)
            late = True
    # 일반 질문으로 답했으면(그래프 도구 없이) 글만 돌려준다: 찾은 항목 · 목록 · 강조를 붙이지 않는다
    if s.general and answer and all(u["name"] == "answer_general" for u in s.used):
        return {"answer": answer, "general": True, "found": [], "ids": [], "named": [], "list": [], "proposals": [], "tools": [u["name"] for u in s.used],
                "model": model, "late": late, "took": round((time.perf_counter() - t0) * 1000)}
    # 답 목록은 모델이 answer_list 로 고른 목록, 고르지 않았으면 목록 도구(find_items · related · list_gaps)로 마지막에 가져온 목록 그대로다(SYSTEM 에 알린 규칙).
    # 질문 · 답의 낱말로 종류를 짐작해 목록을 바꾸지 않는다. 목록 도구를 부르지 않았으면 답 목록은 비운다(찾은 항목은 ids 로 따로 간다)
    final = s.chosen if s.chosen is not None else s.last_list
    sort = s.sorted_lists.get(tuple(final))
    # 코드는 답 문장을 고치거나 덧붙이지 않는다. 답이 도구 결과와 어긋난 사실이 보이면 그 사실을 주고 모델이 한 번 다시 쓰게 한다(맞으면 그대로 쓰게 한다).
    # 어느 수가 목록의 수인지 같은 언어 판단은 하지 않는다: 답의 수가 모델이 본 글(질문 · 맥락 · 이전 대화 · 도구 결과 · 종류 목록)에 있는지만 본다
    fix: List[str] = []
    if answer:
        seen_text = " ".join(str(m.get("content") or "") for m in messages if m.get("role") != "system") + " " + names.get("TYPES", "") + f" {len(final)}"
        stray = sorted({_norm_num(x) for x in _numbers(answer)} - _seen_numbers(seen_text), key=float)
        if stray:
            lst = next((v for v in reversed(s.lists.values()) if v["ids"] == final), None)
            shown = (f" 화면 목록은 {lst['tool']} 로 가져온 {' · '.join(lst['types']) or '항목'} 목록이고 전체 {len(final)} 이다." if lst
                     else f" 화면 목록은 answer_list 로 고른 목록이고 전체 {len(final)} 이다." if s.chosen is not None and final else "")
            fix.append(f"도구 결과 · 질문에 없는 수를 답에 썼다: {', '.join(stray)}.{shown} 도구 결과에 있는 수만 쓴다.")
    # 답이 꺾쇠로 부른 조치 이름(그래프 항목의 조작 이름, 항목 이름과 겹치는 것은 빼고) 가운데 이번 답에서 내지 않은 제안이 있다.
    # 제안했다고 말했는지는 모델이 판단한다: 이번 답에서 낸 제안을 사실로 주고 다시 쓰게 한다
    op_names = getattr(idx, "_op_names", None)
    if op_names is None:
        op_names = {o.get("label") for n in idx.node.values() for o in n.get("ops") or [] if o.get("label")} - set(idx.label_of.values())
        idx._op_names = op_names  # type: ignore[attr-defined]
    proposed = list(dict.fromkeys(p["label"] for p in s.proposals))
    if answer and any(n in op_names and n not in proposed for n in re.findall(r"「([^」]+)」", answer)):
        fix.append("이번 답에서 낸 제안: " + ("「" + "」, 「".join(proposed) + "」" if proposed else "없음") + ". 내지 않은 조치를 제안했다고 쓰지 않는다.")
    # 제안한 조치의 칸 key(영문)가 답에 들었다(「」 안의 항목 이름은 빼고 본다)
    keys = {f["key"]: f["label"] for p in s.proposals for o in idx.node.get(p["target"], {}).get("ops", []) if o["op"] == p["op"] for f in o.get("fields") or [] if f.get("label")}
    if keys and answer:
        pat = re.compile(r"(?<![A-Za-z0-9_])(" + "|".join(re.escape(k) for k in sorted(keys, key=len, reverse=True)) + r")(?![A-Za-z0-9_])")
        used_keys = sorted({k for k in pat.findall(re.sub(r"「[^」]*」", " ", answer))})
        if used_keys:
            fix.append("칸 key 를 답에 썼다. 칸 이름으로 쓴다: " + ", ".join(f"{k} → {keys[k]}" for k in used_keys) + ".")
    if fix and left() > POLISH_S:
        try:
            d = chat(messages + [{"role": "assistant", "content": answer},
                                  {"role": "user", "content": " ".join(fix) + " 이에 맞춰 같은 답을 다시 써라. 이미 맞는 부분은 그대로 두고, 도구 결과에 없는 수 · 이름은 쓰지 않는다."}], tools=False, deadline=deadline)
            answer = (d["choices"][0]["message"].get("content") or answer).strip()
        except Late:
            late = True
    # 화면으로 돌려줄 항목: 답이 이름을 부른 것 먼저, 그다음 도구가 다룬 순서
    seen: List[str] = []
    for u in s.touched:
        if u not in seen and u in idx.node:
            seen.append(u)
    named = [u for u in seen if len(idx.label_of[u]) >= 2 and idx.label_of[u] in answer]
    rest = [u for u in seen if u not in named]
    ids = (named + rest)[:30]
    return {"answer": answer, "found": found, "ids": ids, "named": named, "list": [u for u in final if u in idx.node], "proposals": s.proposals, "tools": [u["name"] for u in s.used],
            **({"sort": {"attr": sort[0], "order": sort[1]}} if sort else {}),
            "model": model, "late": late, "took": round((time.perf_counter() - t0) * 1000)}
