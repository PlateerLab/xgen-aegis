"""대화 색인의 보완 항목 종류 말(xgen_operations_intelligence_server/index.py GAP_LABEL · GAP_KEYS · GAP_WORDS).

종류 이름 「보완 항목」, 예전 표기 「통제 공백」, 줄인 말로 보완 항목 종류를 부르고, 끝 낱말 「항목」만으로는 부르지 않는다.
그래프는 이 파일에서 만든 작은 합성 그래프다(설치 데이터 없음).
"""
from xgen_operations_intelligence_server import agent as G
from xgen_operations_intelligence_server import index as A

GRAPH = {
    "readAt": "2026-12-01T00:00:00Z",
    "product": "XGEN",
    "types": {
        "Agent": {"label": "에이전트", "group": "agent"},
        "Setting": {"label": "설정", "group": "control"},
    },
    "groups": {"agent": "에이전트", "control": "통제"},
    "nodes": [
        {"id": "agent:a1", "type": "Agent", "title": "보고서 작성 도우미", "attrs": [["공유", "예"]], "ops": []},
        {"id": "agent:a2", "type": "Agent", "title": "일정 정리 비서", "attrs": [["공유", "아니요"]], "ops": []},
        {"id": "setting:s1", "type": "Setting", "title": "가드레일 판단 실패 시 동작", "attrs": [["값", "통과"]], "ops": []},
    ],
    "edges": [],
    "gaps": [
        {"id": "gap:g1", "rule": "fail-open", "title": "가드레일 판단 실패 시 통과", "severity": "높음", "category": "가드레일",
         "kind": "setting", "fix": "실패하면 막기로 바꾼다", "where": "설정", "anchor": "setting:s1", "affected": ["agent:a1", "agent:a2"]},
        {"id": "gap:g2", "rule": "share-no-approval", "title": "결재 없이 공유된 에이전트", "severity": "낮음", "category": "공유",
         "kind": "product", "fix": "공유에 결재를 건다", "where": "에이전트", "anchor": "agent:a1", "affected": ["agent:a1"]},
    ],
}


def test_gap_kind_is_read_from_its_label_and_old_words():
    i = A.GovernanceIndex(GRAPH)
    assert i.type_label[A.GAP] == "보완 항목"
    for q in ("보완 항목 몇 개야", "보완항목 몇 개", "통제 공백 몇 개야", "통제공백 몇 개", "공백 목록", "보완 목록"):
        assert A.GAP in A.explore(i, q)["classes"], q


def test_item_alone_does_not_read_as_the_gap_kind():
    # 끝 낱말 「항목」은 어느 항목에나 쓰는 말이라 보완 항목 종류로 읽지 않는다
    i = A.GovernanceIndex(GRAPH)
    assert "항목" not in i.part_words
    for q in ("모든 항목 보여줘", "에이전트 항목 목록"):
        assert A.GAP not in A.explore(i, q)["classes"], q


def test_gap_count_filter_and_sort_take_the_new_and_old_name():
    i = A.GovernanceIndex(GRAPH)
    s = G.Session(i)
    assert i.gap_count["agent:a1"] > i.gap_count["agent:a2"]
    for key in (A.GAP_LABEL, "통제 공백"):
        assert s.find_items("에이전트", [[key, ">", str(i.gap_count["agent:a2"])]])["count"] == 1, key
        r = s.find_items("에이전트", sort_by=key)
        assert [it["id"] for it in r["items"]] == ["agent:a1", "agent:a2"], key
        assert r["items"][0]["attrs"][key] == str(i.gap_count["agent:a1"]), key
