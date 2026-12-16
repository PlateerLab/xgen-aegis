"""관제 대화 색인의 종류 말(index.py _class_hits).

종류는 그래프의 종류 이름으로만 찾는다(손으로 만든 별칭 표 없음). 여러 낱말 종류 이름은 붙여 써도(「MCP서버」 · 「보완항목」) 찾고,
여러 종류가 함께 쓰는 낱말(「서버」)만으로는 어느 종류인지 정하지 않는다.
그래프는 이 파일에서 만든 작은 합성 그래프다(설치 데이터 없음).
"""
from xgen_operations_intelligence_server import index as A

GRAPH = {
    "readAt": "2026-12-01T00:00:00Z",
    "product": "XGEN",
    "types": {
        "Agent": {"label": "에이전트", "group": "agent"},
        "McpServer": {"label": "MCP 서버", "group": "asset"},
        "SshServer": {"label": "SSH 서버", "group": "asset"},
        "ApprovalAction": {"label": "결재 대상 행위", "group": "control"},
    },
    "groups": {"agent": "에이전트", "asset": "데이터 · 모델", "control": "통제"},
    "nodes": [
        {"id": "agent:a1", "type": "Agent", "title": "보고서 작성 도우미", "attrs": [], "ops": []},
        {"id": "mcp:m1", "type": "McpServer", "title": "사내 문서 검색", "attrs": [], "ops": []},
        {"id": "ssh:s1", "type": "SshServer", "title": "배치 서버 접속", "attrs": [], "ops": []},
        {"id": "aa:x1", "type": "ApprovalAction", "title": "에이전트 배포", "attrs": [], "ops": []},
    ],
    "edges": [{"s": "agent:a1", "p": "사용", "o": "mcp:m1"}],
    "gaps": [
        {"id": "gap:g1", "rule": "share-no-approval", "title": "결재 없이 공유된 에이전트", "severity": "낮음", "category": "공유",
         "kind": "product", "fix": "공유에 결재를 건다", "where": "에이전트", "anchor": "agent:a1", "affected": ["agent:a1"]},
    ],
}


def classes(q):
    return A.explore(A.GovernanceIndex(GRAPH), q)["classes"]


def test_multi_word_type_names_are_found_without_spaces():
    for q, t in (("MCP서버 목록", "McpServer"), ("ssh서버 몇 개", "SshServer"), ("결재대상행위 목록", "ApprovalAction"), ("보완항목 몇 개야", A.GAP)):
        assert t in classes(q), q


def test_a_word_shared_by_several_types_does_not_pick_one():
    got = classes("서버 목록")
    assert "McpServer" not in got and "SshServer" not in got, got


def test_types_are_not_read_from_an_alias_table():
    g = {**GRAPH, "types": {**GRAPH["types"], "McpServer": {**GRAPH["types"]["McpServer"], "aliases": ["엠씨피"]}}}
    assert "McpServer" not in A.explore(A.GovernanceIndex(g), "엠씨피 목록")["classes"]
