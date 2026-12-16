"""운영 인텔리전스 거버넌스 그래프 위의 omnifuse 검색(자원 찾기 · 질문).

제주 관리 설정 에이전트 온톨로지의 어댑터(xgen-documents `service/ontology/agent_omnifuse.py`)와 같은 방식이다.
문서 청크가 없으므로 **항목 하나가 근거 한 줄**이다: 이름 · 종류 · 요약 속성 · 1홉 관계(상대 이름까지)를 한 줄로 만들어
어휘 색인에 넣고, 그래프 저장소에는 운영 인텔리전스 항목 · 종류 노드 · 연결 · 통제 공백(대상 · 기준 연결)을 그대로 올린다.
엔진 알고리즘(어휘 검색 + 라벨 링킹 1홉 + 종류 전수 + 그래프 융합 + MMR + 적응형 컷 + personalized PageRank)은
라이브러리 것을 그대로 쓰고, 이 모듈은 어댑터(항목 → 근거 한 줄, 종류 별칭, 집계 정렬, 시드 항목 주입)와 프롬프트만 맡는다.
라이브러리는 공개 API(GraphStore · VectorStore 프로토콜, prompt_builder, synthesize=False)로만 쓴다.

입력은 `tools/export-search.mjs` 가 화면과 같은 스키마 · 규칙 모듈로 만든 `search-graph.json` 이다.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import threading
import time
from collections import OrderedDict, defaultdict
from typing import Any, Dict, List, Optional, Set, Tuple

from omnifuse.backends.memory import InMemoryGraph, InMemoryVector
from omnifuse.models import Chunk, Node, Triple
from omnifuse.oneshot import OmniFuse

SEED_LIMIT = int(os.getenv("OPS_INTEL_SEEDS", "30"))
VECTOR_K = int(os.getenv("OPS_INTEL_VECTOR_K", "60"))
CLASS_LIST_CAP = int(os.getenv("OPS_INTEL_CLASS_LIST", "150"))
NAMES_CAP = 8
PASSAGE_MAX = 420
NEIGHBORS_EXACT_CAP = 400
PPR_WEIGHT = 0.3
GAP = "ControlGap"
GAP_LABEL = "보완 항목"
#: 보완 항목 수 속성 · 정렬 기준으로 받는 이름(예전 표기 「통제 공백」도 받는다)
GAP_KEYS = (GAP_LABEL, "통제 공백")
#: 보완 항목 종류를 부르는 다른 말(예전 표기와 줄인 말). 종류 이름의 끝 낱말 「항목」은 「이 항목」처럼 어디에나 쓰여 잇지 않는다
GAP_WORDS = ("통제 공백", "공백", "보완")
# 집계 · 순위 말
AGG_HINT = ("가장", "많이", "몇 ", "몇개", "상위", "순위", "개수", "제일", "최다", "top", "가장 적", "얼마나")
# 어휘 검색에서 빼는 조작어(이름에 이 말이 든 항목이 근거를 차지하지 않게)
STOP_WORDS = {"쓰는", "쓰고", "사용", "상위", "목록", "무엇", "어떤", "어느", "관련", "중에", "중", "알려줘", "보여줘", "있는", "없는", "전체"}


_BYTES = {"kb": 1 / 1024, "mb": 1.0, "gb": 1024.0, "tb": 1024.0 * 1024}


def _num(v: Any) -> float:
    """화면 표기 값의 수. 용량 단위는 MB 로 맞춘다(「1.4 GB」 > 「843 MB」), 붙여 쓴 단위(「1,234토큰」)도 읽는다."""
    m = re.match(r"\s*(-?[\d,]*\.?\d+)\s*([A-Za-z]+)?", str(v))
    if not m:
        return 0.0
    try:
        n = float(m.group(1).replace(",", ""))
    except ValueError:
        return 0.0
    return n * _BYTES.get((m.group(2) or "").lower(), 1.0)


def _names(phrase: str, labels: List[str], unit: str = "개") -> str:
    names = ", ".join(labels[:NAMES_CAP])
    more = f" 외 {len(labels) - NAMES_CAP}" if len(labels) > NAMES_CAP else ""
    return f"{phrase} {len(labels)}{unit}: {names}{more}" if len(labels) > 1 else f"{phrase}: {names}"


def query_terms(question: str) -> List[str]:
    try:
        from omnifuse.text import tokenize_query
        toks = tokenize_query(question)
    except Exception:
        return []
    stems = [t[1:] for t in toks if t.startswith("#") and len(t) >= 3]
    latin = [t for t in toks if not t.startswith("#") and t.isascii() and len(t) >= 2]
    out = list(dict.fromkeys(stems + latin)) or list(dict.fromkeys(t for t in toks if not t.startswith("#") and len(t) >= 2))
    return out[:12]


_CORE_INPUT = {"toggle": "bool", "choice": "text", "text": "text"}


def from_core(data: Dict[str, Any]) -> Dict[str, Any]:
    """코어 패키지(@xgen-operations-intelligence/core 의 toSearchGraph: 어느 관리 콘솔에나 붙이는 쪽)가 만든 그래프를 이 색인이 읽는 모양
    (콘솔 tools/export-search.mjs)으로 맞춘다. 코어 그래프는 연결이 [from, 관계, to] 줄이고, 항목의 조치가 actions(입력 칸 하나),
    통제 공백에 분류 · 조치 구분 · 위치가 없다. 이미 콘솔 모양이면 그대로 돌려준다."""
    nodes, edges = data.get("nodes") or [], data.get("edges") or []
    if not any("actions" in n for n in nodes) and not (edges and isinstance(edges[0], list)):
        return data
    types = data.get("types") or {}

    def ops(n: Dict[str, Any]) -> List[Dict[str, Any]]:
        out = []
        for a in n.get("actions") or []:
            kind = _CORE_INPUT.get(str(a.get("input")))
            field = {"key": "value", "label": a["label"], "kind": kind, **({"now": a["now"]} if a.get("now") is not None else {})}
            out.append({"op": a["id"], "label": a["label"], "fields": [field] if kind else []})
        return out

    gaps = [{"id": g["id"] if str(g["id"]).startswith("gap:") else f"gap:{g['id']}", "rule": g["id"], "title": g["title"], "severity": g.get("severity", ""),
             "category": g.get("category", ""), "kind": g.get("kind", ""), "fix": g.get("fix", ""), "where": g.get("where", ""),
             "anchor": g.get("anchor"), "affected": g.get("affected") or []} for g in data.get("gaps") or []]
    # 심각도 차례: 코어 규칙의 심각도(높은 것부터). 그래프에 나온 값만
    order = [s for s in ("high", "medium", "low") if any(g["severity"] == s for g in gaps)]
    return {**data,
            "nodes": [{**{k: v for k, v in n.items() if k != "actions"}, "typeLabel": (types.get(n["type"]) or {}).get("label", n["type"]), "ops": ops(n)} for n in nodes],
            "edges": [{"s": e[0], "p": e[1], "o": e[2]} if isinstance(e, list) else e for e in edges],
            "gaps": gaps,
            "labels": data.get("labels") or {"severity": order + sorted({g["severity"] for g in gaps} - set(order)), "kind": {}}}


class GovernanceIndex:
    """search-graph.json 한 벌의 omnifuse 색인(항목 근거 한 줄 + 그래프). 코어 그래프도 읽는다(from_core)."""

    def __init__(self, data: Dict[str, Any]):
        data = from_core(data)
        self.read_at = data.get("readAt")
        # 심각도(높은 것부터) · 조치 구분 표기(사이트 규칙 모듈의 표기). 옛 그래프 파일이면 기본 표기
        lab = data.get("labels") or {}
        self.severity_order: List[str] = list(lab.get("severity") or ["높음", "보통", "낮음"])
        self.kind_label: Dict[str, str] = dict(lab.get("kind") or {"setting": "설정으로 해결", "product": "제품 보강", "ops": "운영 조치"})
        types = data.get("types", {})
        self.type_label: Dict[str, str] = {k: v["label"] for k, v in types.items()}
        # 종류의 묶음(주체 · 에이전트 · 통제 …)과 묶음 표기, 관제하는 제품 이름: 그래프에 있는 그대로(없으면 비움)
        self.type_group: Dict[str, str] = {k: str(v.get("group") or "") for k, v in types.items()}
        self.group_label: Dict[str, str] = {str(k): str(v) for k, v in (data.get("groups") or {}).items()}
        self.product: str = str(data.get("product") or "")
        self.type_label[GAP] = GAP_LABEL
        # 종류 설명(검색 그래프 types[].desc, 스키마 종류의 desc). 대화 모델이 질문이 어느 종류를 묻는지 고를 때 본다(없으면 비움)
        self.type_desc: Dict[str, str] = {k: str(v.get("desc") or "") for k, v in types.items()}
        # 화면 목록 종류(화면 제목이 이름이라 낱말이 일반적이다): 앞/뒤 낱말 잇기에서 뺀다
        self.screen_list = {k for k, v in types.items() if v.get("screenList")}
        self.node: Dict[str, Dict[str, Any]] = {}
        for n in data["nodes"]:
            self.node[n["id"]] = n
        for g in data.get("gaps", []):
            self.node[g["id"]] = {
                "id": g["id"], "type": GAP, "typeLabel": GAP_LABEL, "title": g["title"], "sub": g["severity"],
                "attrs": [["심각도", g["severity"]], ["분류", g["category"]], ["조치 구분", g["kind"]], ["조치", g["fix"]], ["위치", g["where"]]]
                # 규칙 이름 · 설명도 색인한다(제목과 다른 말로 물어도 찾게). 일부만 읽은 원본으로 낸 공백이면 그 종류(「일부만 읽음(사용자)」, 모델이 단정하지 않게)
                + [[k, g[f]] for k, f in (("규칙", "ruleTitle"), ("설명", "detail"), ("원본 읽기", "partial")) if g.get(f)],
                "gap": g,
            }
        self.label_of = {u: str(n["title"]) for u, n in self.node.items()}
        self.type_of = {u: n["type"] for u, n in self.node.items()}
        # 이름 조각 별칭: 「anthropic · claude-opus-4-7」 은 「claude-opus-4-7」 로도 짚는다(4글자 이상 조각만)
        self.alias_of: Dict[str, Set[str]] = {}
        for u, lab in self.label_of.items():
            parts = {p.strip().lower() for p in lab.split(" · ")} if " · " in lab else set()
            self.alias_of[u] = {p for p in parts if len(p) >= 4}
        # 엣지: 항목 연결 + 통제 공백 → 대상 · 기준
        edges: List[Tuple[str, str, str]] = [(e["s"], e["p"], e["o"]) for e in data["edges"] if e["s"] in self.node and e["o"] in self.node]
        self.gap_count: Dict[str, int] = defaultdict(int)
        for g in data.get("gaps", []):
            for a in dict.fromkeys(g["affected"]):
                if a in self.node:
                    edges.append((g["id"], "대상", a))
                    self.gap_count[a] += 1
            if g.get("anchor") and g["anchor"] in self.node:
                edges.append((g["id"], "기준", g["anchor"]))
                self.gap_count[g["anchor"]] += 1
        # 화면과 같은 기준의 통제 공백 수(에이전트는 구성 포함)를 내보낸 값이 있으면 그것을 쓴다
        for u, nd in self.node.items():
            if isinstance(nd.get("gaps"), int):
                self.gap_count[u] = nd["gaps"]
        self.edges = edges
        rel_out: Dict[str, Dict[str, List[str]]] = defaultdict(lambda: defaultdict(list))
        rel_in: Dict[str, Dict[str, List[str]]] = defaultdict(lambda: defaultdict(list))
        self.rel_triples: Dict[str, List[str]] = defaultdict(list)
        self.deg: Dict[str, int] = defaultdict(int)
        for s, p, o in edges:
            rel_out[s][f"{p} → {self.type_label.get(self.type_of[o], '')}"].append(o)
            rel_in[o][f"{self.type_label.get(self.type_of[s], '')} ← {p}"].append(s)
            t = f"{self.label_of[s]} → {p} → {self.label_of[o]}"
            self.rel_triples[s].append(t)
            self.rel_triples[o].append(t)
            self.deg[s] += 1
            self.deg[o] += 1
        self.rel_out, self.rel_in = rel_out, rel_in
        # 그래프: 항목 · 종류 노드(종류 전수) · 연결
        onodes = [Node(id=u, label=self.label_of[u], kind="instance") for u in self.node]
        present = set(self.type_of.values())
        onodes += [Node(id=f"C:{t}", label=self.type_label.get(t, t), kind="class") for t in present]
        triples = [Triple(u, "instanceOf", f"C:{self.type_of[u]}") for u in self.node]
        triples += [Triple(s, p, o) for s, p, o in edges]
        self.graph = InMemoryGraph(onodes, triples)
        self.chunks: List[Chunk] = []
        self.id_of_text: Dict[str, str] = {}
        for u in self.node:
            text = self.passage(u)
            self.chunks.append(Chunk(id=u, text=text, entities=[u], title=self.label_of[u], meta={"type": self.type_of[u]}))
            self.id_of_text[text] = u
        self.chunk_of = {c.id: c for c in self.chunks}
        self.vector = InMemoryVector(self.chunks)
        # 종류 말 → 종류 id(긴 말 먼저). 종류를 가리키는 말은 그래프의 종류 이름이다(손으로 만든 별칭 표를 두지 않는다.
        # 그 밖의 말로 찾을 종류는 대화 모델이 종류 목록의 이름 · 설명을 보고 정한다)
        words: Dict[str, Set[str]] = defaultdict(set)
        for t in present:
            lab = self.type_label.get(t, t).lower()
            words[lab].add(t)
        # 여러 낱말 종류 이름의 첫 낱말 · 끝 낱말이 그 종류에만 있으면 그 낱말로도 잇는다(「오류」 → 오류 묶음, 「서빙」 → 모델 서빙).
        # 그 낱말을 함께 쓰는 종류가 둘 이상이면(「결재 문서」 · 「결재 대상 행위」) 잇지 않는다
        self.part_words: Set[str] = set()
        for pick in (0, -1):
            part: Dict[str, Set[str]] = defaultdict(set)
            for t in present:
                if t in self.screen_list or t == GAP:
                    continue
                parts = self.type_label.get(t, t).lower().split()
                if len(parts) >= 2 and len(parts[pick]) >= 2:
                    part[parts[pick]].add(t)
            for h, ts in part.items():
                if len(ts) == 1 and h not in words:
                    words[h] |= ts
                    self.part_words.add(h)
        # 보완 항목은 이름 그대로와 정한 말(GAP_WORDS)로만 잇는다. 한 낱말은 다른 종류의 앞/뒤 낱말처럼 명사로 쓰인 경우만
        if GAP in present:
            for h in GAP_WORDS:
                if h not in words:
                    words[h].add(GAP)
                    if " " not in h:
                        self.part_words.add(h)
        self.class_words = sorted(words.items(), key=lambda kv: -len(kv[0]))
        # 화면 목록 줄 종류의 이름이 실제 항목 이름과 같으면(「가드레일」 목록 화면 · 가드레일 통제 정책) 그 말은 항목 이름으로 읽는다
        item_labels = {self.label_of[u].lower() for u in self.node if self.type_of[u] not in self.screen_list}
        self.shadow_words: Set[str] = {w for w, ts in words.items() if ts and all(t in self.screen_list for t in ts) and w in item_labels}
        self.built_at = time.time()

    # 항목 → 속성 · 연결
    def facts(self, u: str) -> Tuple[List[Tuple[str, str]], List[str]]:
        n = self.node[u]
        attrs = [(k, v) for k, v in n.get("attrs", [])]
        if self.gap_count.get(u) and self.type_of[u] != GAP:
            attrs.append((GAP_LABEL, f"{self.gap_count[u]}건"))
        links: List[str] = []
        for rel in (self.rel_out.get(u, {}), self.rel_in.get(u, {})):
            for phrase, ids in rel.items():
                links.append(_names(phrase, [self.label_of[x] for x in dict.fromkeys(ids)]))
        return attrs, links

    def passage(self, u: str) -> str:
        attrs, links = self.facts(u)
        out = f"「{self.label_of[u]}」 (종류: {self.type_label.get(self.type_of[u], self.type_of[u])})"
        if attrs:
            out += " " + ", ".join(f"{k}={v}" for k, v in attrs)
        for p in links:
            if len(out) + 3 + len(p) > PASSAGE_MAX:
                break
            out += " | " + p
        return out

    # 집계 정렬: 질문 낱말이 이름에 든 숫자 속성(가장 짧은 이름 먼저), 없으면 통제 공백 수
    def metric_keys(self, u: str, ql: str) -> List[str]:
        words = [w for w in re.findall(r"[가-힣A-Za-z0-9]+", ql) if len(w) >= 2]
        nums = [(k, v) for k, v in self.node[u].get("attrs", []) if re.fullmatch(r"-?[\d,]+(\.\d+)?", str(v).strip())]
        hit = [k for k, _ in nums if any(w in k for w in words)]
        return sorted(dict.fromkeys(hit), key=len)

    def metric(self, u: str, ql: str) -> float:
        attrs = dict(self.node[u].get("attrs", []))
        keys = self.metric_keys(u, ql)
        return _num(attrs.get(keys[0], 0)) if keys else float(self.gap_count.get(u, 0))

    def decorate(self, u: str, ql: str) -> str:
        attrs = dict(self.node[u].get("attrs", []))
        bits: List[str] = [f"{k} {attrs[k]}" for k in self.metric_keys(u, ql)[:2]]
        if self.gap_count.get(u):
            bits.append(f"{GAP_LABEL} {self.gap_count[u]}")
        return self.label_of[u] + (f"({', '.join(bits)})" if bits else "")


def _flat(x: str) -> str:
    """이름 맞추기용: 소문자, 띄어쓰기 · 하이픈 · 밑줄 · 점 · 가운뎃점 뺌(「Claude Sonnet 4.6」 = 「claude-sonnet-4-6」)."""
    return re.sub(r"[\s\-_.·]+", "", x.lower())


def _noun_at(text: str, end: int) -> bool:
    nxt = text[end:end + 1]
    return not nxt or not ("가" <= nxt <= "힣") or nxt in "은는이가을를의에도만와과로들랑나"


class GovernanceGraph:
    """omnifuse GraphStore. 질문 하나의 수명. 라벨 링킹에 정확 일치 · 종류 말을, 전수에 집계 정렬을 얹는다."""

    def __init__(self, idx: GovernanceIndex, question: str):
        self.idx = idx
        self.q = question
        self.ql = question.lower()
        self.agg = any(h in self.ql for h in AGG_HINT)
        self.seed_ids: List[str] = []
        self.exact_ids: List[str] = []
        self.class_ids: List[str] = []
        self._seeded = False
        self.words = query_terms(question)
        alias = {w for w, _ in idx.class_words}
        self.content_words = [w for w in self.words if w not in alias and w not in STOP_WORDS]

    def _class_hits(self) -> List[str]:
        found: Dict[str, int] = {}
        taken: List[Tuple[int, int]] = []
        part = getattr(self.idx, "part_words", set())
        shadow = getattr(self.idx, "shadow_words", set())
        # 띄어쓰기를 뺀 질문과 그 글자의 원문 위치: 여러 낱말 종류 이름을 붙여 써도(「MCP서버」 · 「보완항목」) 찾는다
        at = [i for i, ch in enumerate(self.ql) if not ch.isspace()]
        flat = "".join(self.ql[i] for i in at)
        for w, ts in self.idx.class_words:
            if w in shadow:
                continue
            pos, end = self.ql.rfind(w), -1
            if pos < 0 and " " in w:
                fw = "".join(w.split())
                j = flat.rfind(fw)
                if j >= 0:
                    pos, end = at[j], at[j + len(fw) - 1] + 1
            # 종류 이름의 한 낱말(「오류」 · 「배포」)은 명사로 쓰인 경우만: 뒤가 끝 · 띄어쓰기 · 조사 · 문장 부호(「배포된」 · 「서빙하는」의 줄기는 아니다)
            while w in part and pos >= 0 and not _noun_at(self.ql, pos + len(w)):
                pos = self.ql.rfind(w, 0, pos)
            if pos < 0 or any(a <= pos < b for a, b in taken):
                continue
            taken.append((pos, end if end > 0 else pos + len(w)))
            for t in ts:
                found[f"C:{t}"] = max(found.get(f"C:{t}", -1), pos)
        # 질문 뒤쪽(주어) 종류 먼저
        return [u for u, _ in sorted(found.items(), key=lambda kv: -kv[1])]

    def seeds(self, limit: int = SEED_LIMIT) -> List[Tuple[Node, float]]:
        idx = self.idx
        hit: Dict[str, int] = {}
        prefix: Dict[str, str] = {}
        kind_words = {w for w, _ in idx.class_words} - getattr(idx, "shadow_words", set())
        flat_kinds = {_flat(w) for w in kind_words}
        qn = _flat(self.ql)
        for u, lab in idx.label_of.items():
            # 이름 끝 괄호 설명(「금칙어(규칙 4개)」)을 뺀 이름으로도 맞춘다
            for nm in (lab.lower(), re.sub(r"\s*\([^)]*\)\s*$", "", lab.lower()), *idx.alias_of.get(u, ())):
                # 종류 말과 같은 이름 · 조각(「에이전트」, 「모델」)은 이름이 아니라 종류로 본다. 띄어쓰기는 빼고 맞춘다
                key = _flat(nm)
                if len(key) >= 2 and key in qn and nm not in kind_words:
                    hit[u] = max(hit.get(u, 0), len(key))
            # 이름 앞부분이 질문에 그대로 들면(「위해상품판매여부」 ⊂ 「위해상품판매여부점검」) 그 항목으로 본다
            full = "".join(lab.lower().split())
            if u not in hit and len(full) >= 8 and idx.type_of[u] != GAP:
                cut = max(6, int(len(full) * 0.7))
                # 그 앞부분이 종류 이름이면(「토큰 한도 정책」 ⊂ 「토큰 한도 정책 변경」) 질문은 종류를 말한 것이다
                if full[:cut] in qn and not any(full[:cut] in k for k in flat_kinds):
                    hit[u] = cut
                    prefix[u] = full[:cut]
        # 앞부분 일치는 정확히 맞는 이름이 그 앞부분을 덮으면 버린다(「점검」이 맞으면 「점검_시연 기억」 · 「점검 작업 공간」은 아니다)
        whole = {"".join(self.idx.label_of[u].lower().split()) for u in hit if u not in prefix}
        hit = {u: v for u, v in hit.items() if u not in prefix or not any(prefix[u] in n or n in prefix[u] for n in whole)}
        exact = sorted(hit, key=lambda u: -hit[u])
        # 긴 이름 안에 든 짧은 이름(예: 「서버」 ⊂ 「내부망 서버 1」)은 빼고, 종류 말과 같은 이름은 종류로 본다
        alias = {w for w, _ in idx.class_words} - getattr(idx, "shadow_words", set())
        keep: List[str] = []
        for u in exact:
            lab = idx.label_of[u].lower()
            if lab in alias:
                continue
            if any(lab in idx.label_of[k].lower() and lab != idx.label_of[k].lower() for k in keep):
                continue
            keep.append(u)
        exact = keep
        bm = [(n, s) for n, s in idx.graph.search_labels(self.q, limit=limit * 2) if n.kind != "class"]
        classes = self._class_hits()
        out: List[Tuple[Node, float]] = []
        seen: Set[str] = set()

        def add(u: str, sc: float, label: Optional[str] = None, kind: str = "instance") -> None:
            if u in seen:
                return
            seen.add(u)
            out.append((Node(id=u, label=label or idx.label_of.get(u, u), kind=kind), sc))

        for u in exact:
            add(u, 1.0)
        self.class_ids = []
        if classes and (self.agg or not exact):
            for cu in classes:
                add(cu, 0.9, label=idx.type_label.get(cu[2:], cu), kind="class")
            self.class_ids = list(classes)
            if self.agg:
                t = classes[0][2:]
                top = sorted((u for u, c in idx.type_of.items() if c == t), key=lambda u: -idx.metric(u, self.ql))
                for u in top[:max(4, limit // 3)]:
                    add(u, 0.8)
        top_bm = bm[0][1] if bm else 1.0
        for n, s in bm:
            add(n.id, 0.3 + 0.4 * (s / top_bm if top_bm else 0.0))
        out = out[:limit]
        self.exact_ids = list(exact)
        self.seed_ids = [n.id for n, _ in out]
        self._seeded = True
        return out

    def search_labels(self, query: str, *, limit: int = 30) -> List[Tuple[Node, float]]:
        return self.seeds(limit)

    def class_instances(self, class_id: str, *, limit: int = 1000) -> List[Node]:
        t = class_id[2:]
        ids = sorted((u for u, c in self.idx.type_of.items() if c == t), key=lambda u: -self.idx.metric(u, self.ql))
        return [Node(id=u, label=self.idx.decorate(u, self.ql), kind="instance") for u in ids[:limit]]

    def neighbors(self, node_id: str, *, hops: int = 1, limit: int = 100) -> List[Tuple[str, str, str]]:
        cap = max(limit, NEIGHBORS_EXACT_CAP) if node_id in self.exact_ids else limit
        out = []
        for t in self.idx.rel_triples.get(node_id, [])[:cap]:
            s, p, o = (x.strip() for x in t.split("→", 2))
            out.append((s, p, o))
        return out

    def all_edges(self, limit: int = 80000) -> List[Tuple[str, str]]:
        return [(s, o) for s, _, o in self.idx.edges[:limit]]

    def node_specificity(self, node_ids: List[str]) -> Dict[str, float]:
        return {u: (0.0 if u.startswith("C:") else 1.0 / (1.0 + math.log1p(self.idx.deg.get(u, 0)))) for u in node_ids}

    def neighbor_ids(self, node_id: str, *, limit: int = 100, direction: str = "both") -> List[str]:
        return self.idx.graph.neighbor_ids(node_id, limit=limit, direction=direction)

    def count_class(self, class_id: str) -> int:
        return self.idx.graph.count_class(class_id)

    def get_node(self, node_id: str) -> Optional[Node]:
        return self.idx.graph.get_node(node_id)


class SeededVector:
    """omnifuse VectorStore. 어휘 검색 결과에 라벨 링킹 시드의 근거 한 줄을 얹는다(제주 어댑터와 같은 자리)."""

    def __init__(self, idx: GovernanceIndex, g: GovernanceGraph):
        self.idx, self.g = idx, g

    def search(self, query: str, *, limit: int = 20) -> List[Tuple[Chunk, float]]:
        if not self.g._seeded:
            self.g.seeds()
        base = self.idx.vector.search(query, limit=limit) if (self.g.content_words or not self.g.agg) else []
        top = base[0][1] if base else 1.0
        have = {c.id for c, _ in base}
        out = list(base)
        seeds = [u for u in self.g.seed_ids if u in self.idx.chunk_of and u not in have]
        for i, u in enumerate(seeds):
            out.append((self.idx.chunk_of[u], top * max(0.6, 0.95 - 0.01 * i)))
        out.sort(key=lambda t: -t[1])
        out = out[:max(limit, len(seeds) + min(limit, len(base)))]
        if PPR_WEIGHT > 0 and self.g.exact_ids and len(out) > 1:
            try:
                from omnifuse.graph_rank import blend_ppr, ppr_chunk_scores, ppr_seeds
                mass = ppr_seeds(self.g, query, limit=SEED_LIMIT)
                ids = [c.id for c, _ in out]
                ppr = ppr_chunk_scores(self.g, mass, ids, chunk_entities={i: [i] for i in ids}) if mass else {}
                if ppr:
                    mx = max(sc for _, sc in out) or 1.0
                    scores = {c.id: sc / mx for c, sc in out}
                    blend_ppr(scores, ppr, weight=PPR_WEIGHT)
                    out = sorted(((c, scores[c.id] * mx) for c, _ in out), key=lambda t: -t[1])
            except Exception:
                pass
        return out

    def fetch(self, ids: List[str]) -> List[Chunk]:
        return [self.idx.chunk_of[i] for i in ids if i in self.idx.chunk_of]


def prompt_builder(g: GovernanceGraph, rel_cap: int):
    """거버넌스 그래프용 프롬프트. 근거는 청크가 아니라 항목 한 줄이다. 잘라 쓴 관계는 used 로 돌려준다."""
    used: Dict[str, List[str]] = {"relations": []}

    def build(question: str, evidence: list, relations: list, class_seed: str) -> str:
        exact = {g.idx.label_of[u] for u in g.exact_ids}
        rels = list(relations or [])
        if exact and rels:
            def touch(r: str) -> bool:
                p = [x.strip() for x in r.split("→")]
                return len(p) >= 3 and (p[0] in exact or p[-1] in exact)
            rels = [r for r in rels if touch(r)] + [r for r in rels if not touch(r)]
        rels = rels[:rel_cap]
        used["relations"] = rels
        parts = [f"질문: {question}"]
        if class_seed:
            parts.append("[종류 전수 - 이름 뒤 괄호는 집계값. 개수 · 순위 질문은 이 목록의 순서로 답하라]\n" + class_seed)
        if rels:
            parts.append("[관계 - 그래프 1홉. 누가 무엇을 쓰고 소유하는지, 보완 항목이 어디에 걸렸는지는 여기서 답하라]\n" + "\n".join(rels))
        if evidence:
            parts.append("[항목 - 이름 · 종류 · 속성 · 연결. 수치와 이름은 여기서 그대로 인용하라]\n" + "\n".join(evidence))
        return "\n\n".join(parts)

    return build, used


SYSTEM = ("너는 AI 거버넌스 관제 도우미다. 주어진 근거(항목 · 관계 · 종류 전수)만으로 한국어로 짧게 답한다. "
          "근거에 없는 사실을 만들지 않는다. 항목 이름은 근거의 표기 그대로 쓴다. 보완 항목이 있으면 무엇을 고쳐야 하는지 한 줄 덧붙인다.")

_lock = threading.Lock()
# 그래프 파일마다 색인 하나(한 서버를 여러 설치 사이트가 같이 쓴다). 파일이 바뀌면 그 파일 색인만 다시 만든다
_cache: Dict[str, Any] = {}


# 범위(역할로 보기)마다 색인 하나. 그래프 파일 · 범위가 같으면 다시 쓴다(최근 것 몇 개만 둔다)
_scoped: "OrderedDict[tuple, GovernanceIndex]" = OrderedDict()
SCOPED_KEEP = 16


def _load(path: str) -> "tuple[float, Dict[str, Any], GovernanceIndex]":
    mt = os.path.getmtime(path)
    with _lock:
        hit = _cache.get(path)
        if hit and hit[0] == mt:
            return hit
        with open(path, encoding="utf-8") as f:
            data = from_core(json.load(f))
        _cache[path] = (mt, data, GovernanceIndex(data))
        return _cache[path]


def index_from(path: str) -> GovernanceIndex:
    return _load(path)[2]


def index_scoped(path: str, scope: List[str]) -> GovernanceIndex:
    """범위 안 항목만 남긴 색인: 항목 · 연결(두 끝이 범위 안) · 통제 공백(기준이나 대상이 범위 안, 대상은 범위 안 것만).
    콘솔이 역할로 볼 때 보내는 범위(그 역할에게 보이는 항목)를 그대로 따른다."""
    mt, data, _ = _load(path)
    ids = set(scope)
    key = (path, mt, hashlib.sha1("\n".join(sorted(ids)).encode("utf-8")).hexdigest())
    with _lock:
        if key in _scoped:
            _scoped.move_to_end(key)
            return _scoped[key]
    gaps = [{**g, "affected": [a for a in g.get("affected") or [] if a in ids]}
            for g in data.get("gaps") or [] if g.get("anchor") in ids or any(a in ids for a in g.get("affected") or [])]
    sub = {**data, "nodes": [n for n in data["nodes"] if n["id"] in ids],
           "edges": [e for e in data["edges"] if e["s"] in ids and e["o"] in ids], "gaps": gaps}
    idx = GovernanceIndex(sub)
    with _lock:
        _scoped[key] = idx
        while len(_scoped) > SCOPED_KEEP:
            _scoped.popitem(last=False)
    return idx


def explore(idx: GovernanceIndex, question: str, *, evidence_k: int = 24, rel_limit: int = 80) -> Dict[str, Any]:
    """omnifuse 원샷 탐색(LLM 0회). 근거 · 관계 · 종류 전수 · 순위 항목과 합성용 프롬프트를 돌려준다."""
    g = GovernanceGraph(idx, question)
    build, used = prompt_builder(g, rel_limit)
    fuse = OmniFuse(g, SeededVector(idx, g), None, vector_k=VECTOR_K, sem_ratio=0.55, sem_min=4, sem_max=40, mmr_lambda=0.72,
                    evidence_k=evidence_k, rel_limit=max(rel_limit * 4, 300), seed_label_limit=SEED_LIMIT,
                    class_list_cap=CLASS_LIST_CAP, graph_fusion=True, fusion_direction="both",
                    system_prompt=SYSTEM, prompt_builder=build)
    res = fuse.search(question, synthesize=False)
    relations = list(used["relations"] or res.relations or [])
    ranked = [c.id for c in (res.chunks or [])]
    evidence = [idx.id_of_text[t] for t in (res.evidence or []) if t in idx.id_of_text]
    if not g.exact_ids and not g.class_ids:
        texts = [idx.chunk_of[u].text for u in evidence if u in idx.chunk_of]
        if not any(w in t for w in g.words for t in texts):
            return {"prompt": "", "system": res.system, "relations": [], "class_seed": "", "ranked": [], "evidence": [],
                    "seeds": [], "enumerated": [], "words": g.words, "classes": [], "agg": g.agg}
    enumerated: List[str] = []
    if res.class_seed and g.class_ids:
        t = g.class_ids[0][2:]
        enumerated = sorted((u for u, c in idx.type_of.items() if c == t), key=lambda u: -idx.metric(u, g.ql))
    return {"prompt": res.prompt or "", "system": res.system or "", "relations": relations, "class_seed": res.class_seed or "",
            "ranked": ranked, "evidence": evidence, "seeds": [s for s in g.seed_ids if not s.startswith("C:")],
            "enumerated": enumerated, "words": g.words, "classes": [c[2:] for c in g.class_ids], "agg": g.agg,
            "exact": list(g.exact_ids)}


def cited(idx: GovernanceIndex, ex: Dict[str, Any], answer: str = "", limit: int = 40) -> List[str]:
    """답이 이름을 부른 항목 먼저, 그다음 이름 시드 · 전수 · 근거 · 순위 항목. 그래프 강조에 그대로 쓴다."""
    order = list(dict.fromkeys((ex.get("exact") or []) + (ex.get("enumerated") or [])[:CLASS_LIST_CAP]
                               + (ex.get("evidence") or []) + (ex.get("seeds") or []) + (ex.get("ranked") or [])))
    order = [u for u in order if u in idx.node]
    hit = [u for u in order if answer and len(idx.label_of[u]) >= 2 and idx.label_of[u] in answer]
    hs = set(hit)
    return (hit + [u for u in order if u not in hs])[:limit]


def josa(word: str, a: str, b: str) -> str:
    """받침이 있으면 a(은 · 과), 없으면 b(는 · 와). 숫자는 읽는 소리로, 영문은 받침 없음으로 본다."""
    c = word.rstrip()[-1:] if word else ""
    if "가" <= c <= "힣":
        return a if (ord(c) - 0xAC00) % 28 else b
    return a if c in "013678" else b


def plain_answer(idx: GovernanceIndex, ex: Dict[str, Any]) -> str:
    """LLM 답이 없을 때의 한두 문장: 순위 질문은 상위 항목, 아니면 찾은 통제 공백 · 항목을 센다. 종류 전수는 끝에 수를 붙인다."""
    if ex.get("enumerated") and ex.get("classes") and ex.get("agg"):
        lab = idx.type_label.get(ex["classes"][0], ex["classes"][0])
        ids = ex["enumerated"]
        return f"{lab} {len(ids)}개 중 상위는 " + ", ".join(idx.label_of[u] for u in ids[:5]) + "입니다."
    ids = [u for u in dict.fromkeys(ex.get("evidence") or ex.get("ranked") or []) if u in idx.node]
    gaps = [u for u in ids if idx.type_of[u] == GAP]
    others = [u for u in ids if idx.type_of[u] != GAP]
    by: Dict[str, int] = defaultdict(int)
    for u in others:
        by[idx.type_label.get(idx.type_of[u], idx.type_of[u])] += 1
    kinds = ", ".join(f"{k} {v}" for k, v in sorted(by.items(), key=lambda kv: -kv[1])[:5])
    head = ""
    if ex.get("exact"):
        name = idx.label_of[ex["exact"][0]]
        head = f"「{name}」{josa(name, '과', '와')} 연결된 근거입니다. "
    if gaps and others:
        out = f"{head}관련 보완 항목 {len(gaps)}건과 항목 {len(others)}개({kinds})를 찾았습니다."
    elif gaps:
        out = f"{head}관련 보완 항목 {len(gaps)}건을 찾았습니다."
    elif others:
        out = f"{head}관련 항목 {len(others)}개({kinds})를 찾았습니다."
    else:
        out = ""
    if ex.get("enumerated") and ex.get("classes"):
        lab = idx.type_label.get(ex["classes"][0], ex["classes"][0])
        out = (out + " " if out else "") + f"{lab}{josa(lab, '은', '는')} 모두 {len(ex['enumerated'])}개입니다."
    return out


def item(idx: GovernanceIndex, u: str, first: str = "") -> Dict[str, Any]:
    """목록 한 줄. first: 답 목록을 정렬한 속성(그 값이 줄 맨 앞에 온다. 정렬 기준이 줄에 보이게)."""
    attrs, _ = idx.facts(u)
    short = [f"{k} {v}" for k, v in attrs if len(str(v)) <= 24 and k != first][:3]
    if first:
        v = idx.gap_count.get(u, 0) if first in GAP_KEYS else dict(attrs).get(first)
        if v is not None:
            short = [f"{first} {v}", *short[:2]]
    g = idx.node[u].get("gap")
    out = {"id": u, "title": idx.label_of[u], "type": idx.type_of[u], "typeLabel": idx.type_label.get(idx.type_of[u], idx.type_of[u]),
           "line": " · ".join(short)}
    if g:
        # 통제 공백은 화면 그래프의 노드가 아니다: 기준 · 대상 항목으로 강조하고 고른다
        out["gap"] = {"severity": g["severity"], "fix": g["fix"], "anchor": g.get("anchor"), "affected": list(dict.fromkeys(g["affected"]))[:30]}
    return out
