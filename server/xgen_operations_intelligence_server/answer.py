"""대화창이 읽는 답 모양: 도구 호출 답(agent.ask)과 omnifuse 검색 답을 화면 칸으로 바꾼다.

사이트 서버(http.py)와 관리 콘솔에 끼운 쪽이 같은 모양을 쓴다. 칸 이름 · 값은 화면 대화창(ChatPanel)이 읽는 그대로다.
"""
from __future__ import annotations

import time
from typing import Any, Dict, List

from . import index as A


def focus_of(idx: A.GovernanceIndex, items: List[Dict[str, Any]]) -> List[str]:
    """화면 그래프에 강조할 항목: 통제 공백은 그래프 노드가 아니라 기준 · 대상 항목으로 바꾼다."""
    out: List[str] = []
    for it in items:
        g = it.get("gap")
        out += ([g["anchor"]] if g and g.get("anchor") else []) + (g["affected"][:10] if g else [it["id"]])
    return list(dict.fromkeys(x for x in out if x))


def ask_reply(idx: A.GovernanceIndex, r: Dict[str, Any]) -> Dict[str, Any]:
    """agent.ask 의 결과 → 대화창 답(근거 항목 · 강조 · 답 목록 · 조치 제안)."""
    items = [A.item(idx, u) for u in r["ids"]]
    return {"engine": r["model"], "model": r["model"], "readAt": idx.read_at, "answer": r["answer"], "found": r["found"], "items": items, "focus": focus_of(idx, items),
            "named": r["named"], "list": [A.item(idx, u, (r.get("sort") or {}).get("attr", "")) for u in r["list"]], "proposals": r["proposals"], "tools": r["tools"], "took": r["took"],
            **({"general": True} if r.get("general") else {})}


def search_reply(idx: A.GovernanceIndex, q: str, version: str) -> Dict[str, Any]:
    """omnifuse 탐색만으로 낸 답(모델 0회). version 은 답에 적는 검색 엔진 판."""
    t0 = time.perf_counter()
    ex = A.explore(idx, q)
    answer = A.plain_answer(idx, ex)
    items = [A.item(idx, u) for u in A.cited(idx, ex, answer)[:30]]
    return {"engine": "xgen-omnifuse", "version": version, "readAt": idx.read_at, "answer": answer, "llm": False,
            "items": items, "focus": focus_of(idx, items), "relations": ex.get("relations", [])[:20],
            "classes": ex.get("classes", []), "enumerated": len(ex.get("enumerated") or []), "exact": ex.get("exact", []),
            "took": round((time.perf_counter() - t0) * 1000)}
