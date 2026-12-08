"""에이전트 정의(관리 API 정의 응답의 content)에서 에이전트 노드의 시스템 프롬프트를 꺼낸다. 글은 판정할 때만 쓰고 파일에는 지문만 남긴다."""
import hashlib

# 에이전트 노드에서 시스템 프롬프트로 쓰이는 칸(앞의 것이 이긴다). 옛 캔버스 Agent(agents/xgen 계열) 저장본의 default_prompt 는
# 실행 때 system_prompt 를 대신한다(xgen-workflow editor/deprecated/agent_xgen/agent_xgen.py 의 execute)
PROMPT_FIELDS = ("default_prompt", "system_prompt")


def node_prompt(data):
    """에이전트 노드 하나의 시스템 프롬프트 글. 그 칸이 없으면 None"""
    ps = {pp.get("id"): pp for pp in data.get("parameters") or []}
    field = next((f for f in PROMPT_FIELDS if f in ps), None)
    return None if field is None else str(ps[field].get("value") or "").strip()


def system_prompt(content):
    """에이전트 노드(functionId agents)의 시스템 프롬프트 칸을 노드 순서대로 이은 글. 그런 칸이 없으면 None"""
    parts = [t for n in (content or {}).get("nodes") or [] for d in [n.get("data") or {}] if d.get("functionId") == "agents"
             for t in [node_prompt(d)] if t is not None]
    return "\n\n".join(parts) if parts else None


def fingerprint(text):
    """글의 지문(sha256 앞 16자)과 글자 수"""
    return {"sha": hashlib.sha256(text.encode("utf-8")).hexdigest()[:16], "chars": len(text)}
