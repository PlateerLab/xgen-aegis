"""에이전트 정의(관리 API 정의 응답의 content)에서 에이전트 노드의 시스템 프롬프트를 꺼낸다. 글은 판정할 때만 쓰고 파일에는 지문만 남긴다."""
import hashlib


def system_prompt(content):
    """에이전트 노드(functionId agents)의 system_prompt 칸을 노드 순서대로 이은 글. 그런 칸이 없으면 None"""
    parts = [str(pp.get("value") or "").strip()
             for n in (content or {}).get("nodes") or [] for d in [n.get("data") or {}] if d.get("functionId") == "agents"
             for pp in d.get("parameters") or [] if pp.get("id") == "system_prompt"]
    return "\n\n".join(parts) if parts else None


def fingerprint(text):
    """글의 지문(sha256 앞 16자)과 글자 수"""
    return {"sha": hashlib.sha256(text.encode("utf-8")).hexdigest()[:16], "chars": len(text)}
