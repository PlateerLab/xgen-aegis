# 대화 답 목록 · 답 글 시험(agent.ask). 답 목록은 모델이 도구로 실제로 찾은 목록이다. 질문 속 종류 낱말(항목 이름 속 「업무」, 꾸밈말 「모델」)로 목록을 바꾸지 않는다.
# 코드는 답 글을 덧붙이거나 고치지 않는다(제안은 proposals 구조로만 간다). 어긋나 보이면 그 사실을 주고 모델이 다시 쓴다.
# 그래프는 별칭 「업무」 가 결재 대상 행위를 가리키는 합성 그래프, 모델은 차례로 답하는 가짜 모델이다
import copy
import json

from xgen_aegis_server import agent as G
from xgen_aegis_server import index as A

LABEL = {"Agent": "에이전트", "Person": "사용자", "LlmModel": "LLM 모델", "ApprovalAction": "결재 대상 행위"}
ALIASES = {"Agent": ["에이전트", "agent"], "Person": ["사용자", "누가"], "LlmModel": ["llm모델", "모델"], "ApprovalAction": ["결재대상행위", "결재", "업무"]}
GROUP = {"Agent": "agent", "Person": "subject", "LlmModel": "asset", "ApprovalAction": "control"}
GRAPH = {
    "readAt": "2026-12-07T00:00:00Z",
    "types": {t: {"label": LABEL[t], "group": GROUP[t], "aliases": ALIASES[t]} for t in LABEL},
    "groups": {"subject": "사용자 · 조직", "agent": "에이전트", "asset": "데이터 · 모델", "control": "통제"},
    "labels": {"severity": ["높음", "보통", "낮음"], "kind": {"setting": "설정으로 해결", "product": "제품 보강", "ops": "운영 조치"}},
    "nodes": [
        {"id": "wf-1", "type": "Agent", "title": "업무 보고 봇", "attrs": [["배포 단계", "배포됨"]],
         "ops": [{"op": "agent.share", "label": "공유 설정", "fields": [{"key": "shared", "label": "공유", "kind": "bool", "now": "true"}]}]},
        {"id": "wf-2", "type": "Agent", "title": "일정 비서", "attrs": [["배포 단계", "개발 중"]], "ops": []},
        {"id": "u-1", "type": "Person", "title": "사용자 갑", "attrs": [], "ops": []},
        {"id": "llm-1", "type": "LlmModel", "title": "외부 대화 모델", "attrs": [["내부 · 외부", "외부"]], "ops": []},
        {"id": "act-deploy", "type": "ApprovalAction", "title": "에이전트 배포", "attrs": [["결재 필수", "예"]], "ops": []},
    ],
    "edges": [
        {"s": "u-1", "p": "소유", "o": "wf-1"}, {"s": "u-1", "p": "소유", "o": "wf-2"},
        {"s": "wf-1", "p": "사용", "o": "llm-1"}, {"s": "wf-2", "p": "사용", "o": "llm-1"},
        {"s": "wf-1", "p": "결재 대상", "o": "act-deploy"}, {"s": "wf-2", "p": "결재 대상", "o": "act-deploy"},
    ],
    "gaps": [],
}


def run(monkeypatch, question: str, steps: list, graph: dict = GRAPH, **kw) -> tuple:
    """모델 대신: 도구 호출(이름, 인자)을 차례로 돌려주고, 다 쓰면 마지막 글을 낸다. 받은 대화를 seen 에 남긴다."""
    it = iter(steps)
    seen: list = []

    def chat(messages, tools, deadline=None):
        seen.append(list(messages))
        step = next(it, steps[-1])
        if isinstance(step, str):
            return {"choices": [{"message": {"content": step}}]}
        name, args = step
        return {"choices": [{"message": {"content": "", "tool_calls": [{"id": f"c{len(seen)}", "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}}]}}]}
    monkeypatch.setattr(G, "_chat", chat)
    return G.ask(A.AegisIndex(graph), question, **kw), seen


def test_item_name_word_is_not_read_as_a_type(monkeypatch):
    # 「업무 보고 봇」 의 「업무」 는 결재 대상 행위의 별칭이지만 항목 이름 안의 낱말이다. 모델이 그 결재 대상 행위를 열어 봤어도
    # 답 목록은 모델이 related 로 가져온 에이전트 목록이다
    r, seen = run(monkeypatch, "사용자 갑이 만든 업무 보고 봇 알려줘", [
        ("get_item", {"ref": "에이전트 배포"}),
        ("related", {"ref": "사용자 갑", "type": "에이전트"}),
        "「업무 보고 봇」은 「사용자 갑」이 만든 에이전트입니다.",
    ])
    assert r["list"] == ["wf-1", "wf-2"]
    # 맥락의 「질문에 나온 종류」 에도 결재 대상 행위가 들지 않는다
    assert "질문에 나온 종류: 결재 대상 행위" not in seen[0][-1]["content"]


def test_modifier_type_word_does_not_replace_the_found_list(monkeypatch):
    # 「에이전트 중 외부 모델 쓰는 것」: 질문 뒤쪽 종류 낱말은 「모델」 이지만 모델이 마지막에 찾은 것은 에이전트 목록이다
    r, _ = run(monkeypatch, "에이전트 중 외부 모델 쓰는 것", [
        ("find_items", {"type": "LLM 모델", "where": [["내부 · 외부", "=", "외부"]]}),
        ("related", {"ref": "외부 대화 모델", "type": "에이전트"}),
        "외부 모델을 쓰는 에이전트는 2개입니다.",
    ])
    assert r["list"] == ["wf-1", "wf-2"]


def test_find_items_list_is_kept_when_the_answer_counts_in_other_words(monkeypatch):
    # 답이 「2가지」 처럼 수를 다른 말로 세도, 질문 뒤쪽 종류(결재)의 항목을 열어 봤어도 답 목록은 find_items 목록이다
    r, seen = run(monkeypatch, "에이전트 중 결재 걸린 것 몇 개야?", [
        ("get_item", {"ref": "에이전트 배포"}),
        ("find_items", {"type": "에이전트", "where": [["결재 대상 행위 수", ">=", "1"]]}),
        "결재가 걸린 에이전트는 2가지입니다.",
    ])
    assert r["list"] == ["wf-1", "wf-2"] and r["answer"] == "결재가 걸린 에이전트는 2가지입니다."
    # 답의 수가 목록 수와 같으므로 다시 쓰게 하지 않는다(도구 두 번 + 답 한 번)
    assert len(seen) == 3


def test_answer_count_mismatch_is_rewritten_by_the_model_not_the_code(monkeypatch):
    # 답의 수가 도구 결과 어디에도 없으면 코드는 답을 고치지 않고 그 수와 화면 목록(도구 · 종류 · 전체 수)을 주어 모델이 한 번 다시 쓰게 한다
    r, seen = run(monkeypatch, "배포된 에이전트 몇 개야?", [
        ("find_items", {"type": "에이전트", "where": [["배포 단계", "=", "배포됨"]]}),
        "배포된 에이전트는 3개입니다.",
        "배포된 에이전트는 1개입니다.",
    ])
    assert r["list"] == ["wf-1"] and r["answer"] == "배포된 에이전트는 1개입니다."
    fix = seen[-1][-1]["content"]
    assert "없는 수를 답에 썼다: 3." in fix and "find_items 로 가져온 에이전트 목록이고 전체 1" in fix


def test_code_does_not_append_a_proposal_sentence(monkeypatch):
    # 제안은 proposals 구조로만 간다. 답에 「…제안했습니다」 문장을 코드가 덧붙이지 않는다
    r, _ = run(monkeypatch, "업무 보고 봇 공유 꺼 줘", [
        ("get_item", {"ref": "업무 보고 봇"}),
        ("propose_action", {"target": "wf-1", "op": "agent.share", "reason": "공유 끄기", "values": {"shared": False}}),
        "「업무 보고 봇」의 공유를 끄는 조치를 준비했습니다.",
    ])
    assert [(p["target"], p["op"]) for p in r["proposals"]] == [("wf-1", "agent.share")]
    assert r["answer"] == "「업무 보고 봇」의 공유를 끄는 조치를 준비했습니다." and "제안했습니다" not in r["answer"]
    # 「…하면 됩니다」 꼴 답을 보고 다시 묻는 부름도 없다(도구 한 번 + 답 한 번)
    r, seen = run(monkeypatch, "업무 보고 봇 공유는 어떻게 꺼?", [
        ("get_item", {"ref": "업무 보고 봇"}),
        "「업무 보고 봇」의 공유는 공유 설정에서 끄면 됩니다.",
    ])
    assert r["answer"] == "「업무 보고 봇」의 공유는 공유 설정에서 끄면 됩니다." and len(seen) == 2


def test_field_key_in_the_answer_is_rewritten_by_the_model(monkeypatch):
    # 답에 칸 key(영문)가 들면 코드는 바꿔 넣지 않고 key → 칸 이름을 주어 모델이 한 번 다시 쓰게 한다
    r, seen = run(monkeypatch, "업무 보고 봇 공유 꺼 줘", [
        ("get_item", {"ref": "업무 보고 봇"}),
        ("propose_action", {"target": "wf-1", "op": "agent.share", "reason": "공유 끄기", "values": {"shared": False}}),
        "「업무 보고 봇」의 shared 값을 끄는 조치를 제안했습니다.",
        "「업무 보고 봇」의 공유를 끄는 조치를 제안했습니다.",
    ])
    assert "shared → 공유" in seen[-1][-1]["content"]
    assert r["answer"] == "「업무 보고 봇」의 공유를 끄는 조치를 제안했습니다."


def test_digit_josa_reads_nine_as_vowel_ending():
    # 9 는 「구」 라 받침이 없다(「결재선 #9와」)
    assert A.josa("결재선 #9", "과", "와") == "와" and A.josa("결재선 #3", "과", "와") == "과"


def test_model_picks_the_answer_list_by_list_id(monkeypatch):
    # 에이전트 목록(L1)을 찾고 그 모델을 따로 열어 봐도(L2), 답이 말하는 목록은 모델이 answer_list 로 고른다
    r, seen = run(monkeypatch, "에이전트 중 외부 모델 쓰는 것", [
        ("find_items", {"type": "에이전트", "where": [["LLM 모델.내부 · 외부", "=", "외부"]]}),
        ("related", {"ref": "업무 보고 봇", "type": "LLM 모델"}),
        ("answer_list", {"list_ids": ["L1"]}),
        "외부 모델을 쓰는 에이전트는 2개입니다.",
    ])
    assert r["list"] == ["wf-1", "wf-2"] and r["answer"] == "외부 모델을 쓰는 에이전트는 2개입니다." and len(seen) == 4
    # 고르지 않으면 마지막 목록이 화면 목록이다(SYSTEM 에 알린 규칙). 답의 2 는 도구가 알린 수라 다시 쓰게 하지 않는다
    r, seen = run(monkeypatch, "에이전트 중 외부 모델 쓰는 것", [
        ("find_items", {"type": "에이전트", "where": [["LLM 모델.내부 · 외부", "=", "외부"]]}),
        ("related", {"ref": "업무 보고 봇", "type": "LLM 모델"}),
        "외부 모델을 쓰는 에이전트는 2개입니다.",
    ])
    assert r["list"] == ["llm-1"] and r["answer"] == "외부 모델을 쓰는 에이전트는 2개입니다." and len(seen) == 3
    assert "answer_list" in seen[0][0]["content"] and "list_id" in seen[0][0]["content"]


def test_lists_keep_every_item(monkeypatch):
    # 한 사용자가 에이전트 40개를 가졌다: 도구가 알린 40 과 화면 목록 40 이 같고, 맞는 답 「40개」 를 다시 쓰게 하지 않는다(related · find_items 모두)
    g = copy.deepcopy(GRAPH)
    g["nodes"] += [{"id": f"wf-x{i}", "type": "Agent", "title": f"에이전트 가{i}", "attrs": [["배포 단계", "배포됨"]], "ops": []} for i in range(40)]
    g["nodes"].append({"id": "u-2", "type": "Person", "title": "사용자 을", "attrs": [], "ops": []})
    g["edges"] += [{"s": "u-2", "p": "소유", "o": f"wf-x{i}"} for i in range(40)]
    r, seen = run(monkeypatch, "사용자 을이 소유한 에이전트 몇 개야?", [("related", {"ref": "사용자 을", "type": "에이전트"}), "「사용자 을」이 소유한 에이전트는 40개입니다."], g)
    assert len(r["list"]) == 40 and r["answer"].endswith("40개입니다.") and len(seen) == 2
    r, seen = run(monkeypatch, "배포된 에이전트 몇 개야?", [("find_items", {"type": "에이전트", "where": [["배포 단계", "=", "배포됨"]]}), "배포된 에이전트는 41개입니다."], g)
    assert len(r["list"]) == 41 and len(seen) == 2


def test_numbers_the_tools_reported_are_not_rewritten(monkeypatch):
    # 속성 이름의 수(90일 실행), 종류별로 나눠 센 수(에이전트 2개와 모델 1개)는 도구 결과에 있는 수다: 다시 쓰게 하지 않는다
    g = copy.deepcopy(GRAPH)
    g["nodes"][0]["attrs"].append(["90일 실행", "12"])
    r, seen = run(monkeypatch, "배포된 에이전트 알려줘", [("find_items", {"type": "에이전트", "where": [["배포 단계", "=", "배포됨"]]}),
                                                     "「업무 보고 봇」이 배포되어 있으며 최근 90일 동안 12회 실행되었습니다."], g)
    assert r["answer"].endswith("12회 실행되었습니다.") and len(seen) == 2
    r, seen = run(monkeypatch, "사용자 갑 에이전트와 그 모델", [
        ("related", {"ref": "사용자 갑", "type": "에이전트"}),
        ("related", {"ref": "업무 보고 봇", "type": "LLM 모델"}),
        ("answer_list", {"list_ids": ["L1", "L2"]}),
        "에이전트 2개와 모델 1개입니다.",
    ])
    assert r["list"] == ["wf-1", "wf-2", "llm-1"] and r["answer"] == "에이전트 2개와 모델 1개입니다." and len(seen) == 4


def test_sorted_answer_in_its_own_words_is_kept(monkeypatch):
    # 정렬 기준을 속성 이름 그대로 쓰지 않고 풀어 써도 다시 쓰게 하지 않는다(기준은 sort 구조로 화면에 간다)
    g = copy.deepcopy(GRAPH)
    g["nodes"][0]["attrs"].append(["90일 실행", "147"])
    g["nodes"][1]["attrs"].append(["90일 실행", "3"])
    r, seen = run(monkeypatch, "가장 많이 쓰는 에이전트는?", [("find_items", {"type": "에이전트", "sort_by": "90일 실행"}),
                                                       "최근 석 달 동안 가장 많이 실행된 에이전트는 「업무 보고 봇」(147회)입니다."], g)
    assert r["sort"] == {"attr": "90일 실행", "order": "desc"} and r["answer"].endswith("(147회)입니다.") and len(seen) == 2


def test_claimed_proposal_that_was_not_made_is_sent_back(monkeypatch):
    # 낸 제안이 없는데 답이 조작 이름 「공유 설정」 을 꺾쇠로 불렀다: 코드는 문장을 지우지 않고 「이번 답에서 낸 제안: 없음」 을 주어 다시 쓰게 한다
    r, seen = run(monkeypatch, "업무 보고 봇 공유 꺼 줘", [
        ("get_item", {"ref": "업무 보고 봇"}),
        "「업무 보고 봇」의 「공유 설정」 조치를 제안했습니다.",
        "「업무 보고 봇」의 공유는 지금 켜져 있습니다.",
    ])
    assert r["proposals"] == [] and r["answer"] == "「업무 보고 봇」의 공유는 지금 켜져 있습니다."
    assert "이번 답에서 낸 제안: 없음" in seen[-1][-1]["content"]


def test_proposals_survive_an_empty_late_answer(monkeypatch):
    # 제안을 낸 뒤 시간 상한에 걸려 답 글을 못 받아도 제안은 그대로 간다(코드가 문장을 지어 붙이지 않는다. 화면은 제안만으로도 답을 보인다)
    steps = [("get_item", {"ref": "업무 보고 봇"}), ("propose_action", {"target": "wf-1", "op": "agent.share", "reason": "공유 끄기", "values": {"shared": False}})]

    def chat(messages, tools, deadline=None):
        if not steps:
            raise G.Late()
        name, args = steps.pop(0)
        return {"choices": [{"message": {"content": "", "tool_calls": [{"id": name, "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}}]}}]}
    monkeypatch.setattr(G, "_chat", chat)
    r = G.ask(A.AegisIndex(GRAPH), "업무 보고 봇 공유 꺼 줘")
    assert r["answer"] == "" and r["late"] and [(p["target"], p["op"]) for p in r["proposals"]] == [("wf-1", "agent.share")]


def test_model_reads_types_from_the_catalogue_not_from_question_words(monkeypatch):
    # 종류는 SYSTEM 의 종류 목록(이름 · 수 · 설명)과 type_info 로 모델이 고른다. 질문 낱말로 고른 「질문에 나온 종류」 힌트는 없다
    g = copy.deepcopy(GRAPH)
    g["types"]["Agent"]["desc"] = "Geny 노드 또는 캔버스로 만든 에이전트"
    r, seen = run(monkeypatch, "사용자 갑이 만든 업무 보고 봇 알려줘", [("type_info", {"types": ["에이전트"]}), ""], g, selected="llm-1")
    system, ctx = seen[0][0]["content"], seen[0][-1]["content"]
    assert "에이전트 2(Geny 노드 또는 캔버스로 만든 에이전트)" in system and "결재 대상 행위 1" in system
    assert "질문에 나온 종류" not in ctx
    # 고른 항목은 질문이 다른 종류를 말해도 넘긴다(가리키는지는 모델이 정한다)
    assert "지금 고른 항목: 「외부 대화 모델」" in ctx
    info = json.loads(seen[1][-1]["content"])
    assert info["에이전트"]["count"] == 2 and info["에이전트"]["attrs"]["배포 단계"] == ["배포됨", "개발 중"]
