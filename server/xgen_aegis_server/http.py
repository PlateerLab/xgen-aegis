"""Aegis 관제 대화창의 검색 서버: 질문 → omnifuse(Aegis 항목 · 연결 · 통제 공백 그래프) → 답 · 근거 항목 · 강조할 항목 · 관계.

    AEGIS_GRAPH=<search-graph.json> AEGIS_ORIGINS=<사이트 주소> AEGIS_LLM_URL=... AEGIS_LLM_MODEL=... AEGIS_LLM_KEY=... python -m xgen_aegis_server.http
    127.0.0.1:7842(AEGIS_PORT). 그래프는 콘솔의 tools/export-search.mjs 가 만든다
    GET  /health   엔진 · 판 · 그래프 크기
    POST /search   {"q": "질문"} → {"answer", "items", "focus", "relations", ...}

그래프 파일은 10분 동기화(live-cycle)가 새로 쓰고, 바뀌면 다음 요청에서 색인을 다시 만든다.
다른 설치도 같은 서버를 쓸 수 있다(AEGIS_SITES). 그 설치 사이트는 자기 주소에서 요청을 받아 사이트 이름 · 열쇠를 붙여 넘기고,
서버는 열쇠가 맞을 때만 그 설치의 그래프로 답한다(로그인을 건 사이트의 그래프가 열린 서버 주소로 새지 않게).
공개 사이트에서 부르므로 허용 출처 · 질문 길이 · 요청 수를 제한한다. 읽기 전용이며 아무것도 쓰지 않는다.
    POST /ask      {"q", "selected"?, "history"?, "local"?, "local_ids"?, "scope"?, "general"?} → GPT 도구 호출 답(aegis_agent) · 근거 항목 · 조치 제안.
                   general: 일반 질문(개념 · 인사 · 쓰는 법)을 글로만 받을 수 있다는 화면 표시. 그렇게 답하면 {"general": true}
    scope(항목 id 목록)가 있으면 그 범위 안 항목 · 보완 항목만으로 찾고 답한다(콘솔에서 역할로 볼 때). /search 도 같다
GPT 키는 AEGIS_LLM_KEY(없으면 대화만 꺼지고 검색은 된다). GPT 질문은 IP 당 분당 · 하루 전체 상한을 따로 둔다(비용 상한).
"""
from __future__ import annotations

import hmac
import importlib.metadata
import json
import os
import sys
import threading
import time
from collections import OrderedDict, defaultdict, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import agent as G
from . import index as A

# 검색 그래프 파일(콘솔 tools/export-search.mjs 가 만든다). 기본값 없이 환경 변수로만 정한다
GRAPH = os.getenv("AEGIS_GRAPH", "").strip()
# 이 서버는 터널 · 역방향 프록시 뒤에 둔다(기본 127.0.0.1). 컨테이너면 AEGIS_HOST=0.0.0.0
HOST = os.getenv("AEGIS_HOST", "127.0.0.1")
PORT = int(os.getenv("AEGIS_PORT", "7842"))
# 허용 출처(쉼표로 여럿)는 기본값 없이 환경 변수로만 정한다. 비면 서버가 뜨지 않는다
ORIGINS = {o.strip() for o in os.getenv("AEGIS_ORIGINS", "").split(",") if o.strip()}
# 같은 서버를 쓰는 다른 설치 사이트: {"이름": {"graph": 검색 그래프 파일, "key": 열쇠}}. 요청 머리 X-Aegis-Site · X-Aegis-Key 로 고른다
SITES = {str(k): {"graph": str(v.get("graph") or ""), "key": str(v.get("key") or "")}
         for k, v in json.loads(os.getenv("AEGIS_SITES", "").strip() or "{}").items()}
MAX_Q = 300
# 요청 본문 상한: 역할 범위(항목 id 목록)를 실어 보내므로 질문만보다 크다
MAX_BODY = int(os.getenv("AEGIS_MAX_BODY", str(512 * 1024)))
MAX_SCOPE = 20000


def scope_of(body: dict) -> "list[str] | None":
    s = body.get("scope")
    if not isinstance(s, list) or not s:
        return None
    return [str(x) for x in s[:MAX_SCOPE]]


def index_for(graph: str, body: dict):
    scope = scope_of(body)
    return A.index_scoped(graph, scope) if scope else A.index_from(graph)
RATE = int(os.getenv("AEGIS_RATE", "60"))  # IP 당 분당 요청 수
RATE_ASK = int(os.getenv("AEGIS_RATE_ASK", "20"))  # GPT 질문: IP 당 분당
ASK_DAILY = int(os.getenv("AEGIS_ASK_DAILY", "1500"))  # GPT 질문: 하루 전체 상한(비용 상한)
_day = {"date": "", "n": 0}
VERSION = importlib.metadata.version("xgen-omnifuse")
_hits: dict = defaultdict(deque)
_hits_lock = threading.Lock()


def allowed(ip: str, kind: str = "search") -> bool:
    now = time.time()
    with _hits_lock:
        q = _hits[(kind, ip)]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= (RATE_ASK if kind == "ask" else RATE):
            return False
        if kind == "ask":
            today = time.strftime("%Y-%m-%d")
            if _day["date"] != today:
                _day.update(date=today, n=0)
            if _day["n"] >= ASK_DAILY:
                return False
            _day["n"] += 1
        q.append(now)
        return True


def focus_of(idx, items: list) -> list:
    """화면 그래프에 강조할 항목: 통제 공백은 그래프 노드가 아니라 기준 · 대상 항목으로 바꾼다."""
    out: list = []
    for it in items:
        g = it.get("gap")
        out += ([g["anchor"]] if g and g.get("anchor") else []) + (g["affected"][:10] if g else [it["id"]])
    return list(dict.fromkeys(x for x in out if x))


# 같은 데이터 판에서 앞 대화 없이 같은 질문이면 같은 답(GPT 가 판마다 다른 조건을 골라 수가 바뀌지 않게). 데이터가 바뀌면 판 시각이 달라 새로 답한다
_ANSWERS: "OrderedDict[tuple, dict]" = OrderedDict()


def note(msg: str) -> None:
    """요청 한 줄 기록(serve.log): 언제 · 얼마나 걸렸는지 · 어떻게 끝났는지. 질문은 앞 30자만"""
    print(f"{time.strftime('%m-%d %H:%M:%S')} {msg}", flush=True)


def ask(body: dict, graph: str = "") -> dict:
    """GPT 도구 호출 답. 고른 항목 · 최근 대화 · 화면 규칙 계산을 함께 넘긴다."""
    graph = graph or GRAPH
    idx = index_for(graph, body)
    scope = scope_of(body)
    hist = [h for h in (body.get("history") or []) if isinstance(h, dict)][-6:]
    local_ids = [str(x) for x in (body.get("local_ids") or [])][:60]
    key = (graph, hash(tuple(sorted(scope))) if scope else 0, idx.read_at, " ".join(str(body["q"]).split()), body.get("selected"), body.get("local") or "", tuple(local_ids), bool(body.get("general"))) if not hist else None
    if key in _ANSWERS:
        _ANSWERS.move_to_end(key)
        note(f"ask 같은 답 다시 씀 · {str(body['q'])[:30]}")
        return {**_ANSWERS[key], "took": 0}
    r = G.ask(idx, str(body["q"]), selected=body.get("selected"), history=hist, local=body.get("local") or None, local_ids=local_ids, general=bool(body.get("general")))
    items = [A.item(idx, u) for u in r["ids"]]
    out = {"engine": r["model"], "model": r["model"], "readAt": idx.read_at, "answer": r["answer"], "found": r["found"], "items": items, "focus": focus_of(idx, items),
           "named": r["named"], "list": [A.item(idx, u, (r.get("sort") or {}).get("attr", "")) for u in r["list"]], "proposals": r["proposals"], "tools": r["tools"], "took": r["took"],
           **({"general": True} if r.get("general") else {})}
    note(f"ask {r['took']}ms · 도구 {len(r['tools'])} · 제안 {len(r['proposals'])}{' · 시간 상한' if r.get('late') else ''} · {str(body['q'])[:30]}")
    # 시간 상한으로 줄인 답은 다시 쓰지 않는다(다음에 같은 질문이면 다시 묻는다)
    if key is not None and out["answer"] and not r.get("late"):
        _ANSWERS[key] = out
        while len(_ANSWERS) > 300:
            _ANSWERS.popitem(last=False)
    return out


def search(q: str, graph: str = "", body: "dict | None" = None) -> dict:
    t0 = time.perf_counter()
    idx = index_for(graph or GRAPH, body or {})
    ex = A.explore(idx, q)
    answer = A.plain_answer(idx, ex)
    llm = False
    ids = A.cited(idx, ex, answer)
    items = [A.item(idx, u) for u in ids[:30]]
    # 화면 그래프에 강조할 항목: 통제 공백은 그래프 노드가 아니라 기준 · 대상 항목으로 바꾼다
    return {"engine": "xgen-omnifuse", "version": VERSION, "readAt": idx.read_at, "answer": answer, "llm": llm,
            "items": items, "focus": focus_of(idx, items), "relations": ex.get("relations", [])[:20],
            "classes": ex.get("classes", []), "enumerated": len(ex.get("enumerated") or []), "exact": ex.get("exact", []),
            "took": round((time.perf_counter() - t0) * 1000)}


class Handler(BaseHTTPRequestHandler):
    server_version = "aegis-search"

    def _cors(self) -> None:
        origin = self.headers.get("Origin", "")
        if origin in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Max-Age", "600")

    def _json(self, code: int, obj: dict) -> None:
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt: str, *args) -> None:  # 질문 내용은 남기지 않는다
        pass

    def _site(self) -> "tuple[str, str] | None":
        """요청한 설치의 (그래프, 질문한 사람 IP). 사이트 머리가 없으면 이 서버의 그래프, 열쇠가 틀리면 None"""
        name = self.headers.get("X-Aegis-Site", "")
        ip = self.headers.get("CF-Connecting-IP") or self.client_address[0]
        if not name:
            return GRAPH, ip
        site = SITES.get(name)
        if not site or not site["key"] or not hmac.compare_digest(self.headers.get("X-Aegis-Key", ""), site["key"]):
            return None
        # 사이트가 넘긴 질문자 IP(요청 수 제한용)는 열쇠가 맞을 때만 믿는다
        return site["graph"], self.headers.get("X-Aegis-Client-IP") or ip

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:
        if self.path.split("?")[0] != "/health":
            return self._json(404, {"error": "not found"})
        site = self._site()
        if site is None:
            return self._json(403, {"error": "forbidden"})
        try:
            idx = A.index_from(site[0])
            return self._json(200, {"ok": True, "engine": "xgen-omnifuse", "version": VERSION, "readAt": idx.read_at,
                                    "items": len(idx.chunks), "edges": len(idx.edges), "gpt": G.available(), "model": G.LLM_MODEL})
        except Exception as e:
            return self._json(503, {"ok": False, "error": type(e).__name__})

    def do_POST(self) -> None:
        path = self.path.split("?")[0]
        if path not in ("/search", "/ask"):
            return self._json(404, {"error": "not found"})
        kind = "ask" if path == "/ask" else "search"
        site = self._site()
        if site is None:
            return self._json(403, {"error": "forbidden"})
        graph, ip = site
        if not allowed(ip, kind):
            return self._json(429, {"error": "too many requests"})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n <= 0 or n > MAX_BODY:
                return self._json(400, {"error": "bad request"})
            body = json.loads(self.rfile.read(n).decode("utf-8"))
            q = str(body.get("q", "")).strip()
        except Exception:
            return self._json(400, {"error": "bad request"})
        if not q or len(q) > MAX_Q:
            return self._json(400, {"error": "bad question"})
        try:
            if kind == "ask":
                if not G.available():
                    return self._json(503, {"error": "gpt off", "missing": G.missing_config() or ["AEGIS_LLM_KEY"]})
                body["q"] = q
                return self._json(200, ask(body, graph))
            return self._json(200, search(q, graph, body))
        except Exception as e:
            note(f"{kind} 실패 {type(e).__name__}: {str(e)[:120]} · {q[:30]}")
            return self._json(502 if kind == "ask" else 500, {"error": type(e).__name__})


def main() -> None:
    # 꼭 정해야 하는 설정이 비었으면 이름을 대고 멈춘다(기본값으로 조용히 뜨지 않는다)
    need = ([] if GRAPH else ["AEGIS_GRAPH"]) + ([] if ORIGINS else ["AEGIS_ORIGINS"]) + G.missing_config()
    need += [f"AEGIS_SITES.{n}" for n, s in SITES.items() if not s["graph"] or len(s["key"]) < 24]
    if need:
        print(f"설정 없음: {', '.join(need)}. 환경 변수로 정한 뒤 다시 띄워 주세요.", file=sys.stderr, flush=True)
        sys.exit(2)
    A.index_from(GRAPH)
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    sites = f" · 사이트 {', '.join(SITES)}" if SITES else ""
    print(f"aegis-search on {HOST}:{PORT} · xgen-omnifuse {VERSION} · {GRAPH}{sites} · 대화 {'켜짐' if G.available() else '꺼짐(AEGIS_LLM_KEY 없음)'}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
