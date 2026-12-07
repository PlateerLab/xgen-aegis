# -*- coding: utf-8 -*-
"""거버넌스 기준 대조표 생성: 조사 문서의 「거버넌스 항목 표」와 「현재 모델 대조」를 읽어 src/model/frameworks.ts 를 만든다.

    python tools/gen-frameworks.py <조사 문서(RESEARCH-FRAMEWORKS.md)>

- 항목 · 근거 조항 · 통제 대상은 조사 문서 그대로 옮긴다.
- 판정 규칙은 「모델에 있는 것」 칸에 적힌 규칙 가운데 지금 rules.ts · rulesInfra.ts 에 있는 것만 싣고, 조사 뒤에 생긴 규칙은 아래 ADDED 로 더한다.
- 판정(있음 · 일부 · 없음)은 조사 문서 값을 쓰되, 조사 뒤 모델이 바뀐 항목은 아래 STATUS 로 고친다.
"""
import io
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
src = io.open(sys.argv[1], encoding="utf-8").read()
rule_ids = set()
for f in ("src/model/rules.ts", "src/model/rulesInfra.ts"):
    rule_ids |= set(re.findall(r"^    id: '([a-z0-9-]+)', title:", io.open(ROOT / f, encoding="utf-8").read(), flags=re.M))

# 조사(11-26 새벽) 뒤에 생긴 규칙: 자원 · 토큰 · 모델 · 인증 키 · 인프라
ADDED = {
    "G3": ["resource-invisible", "serving-unmanaged-host", "infra-gpu-unmeasured"],
    "A3": ["exception-stale", "release-incomplete", "infra-image-unpinned", "infra-drift", "serving-mismatch", "serving-not-loaded"],
    "P1": ["release-tool-open", "schedule-bypass", "unjudged-db"],
    "P4": ["auth-key", "admin-session", "llm-key-shared", "runner-token", "infra-secret-in-config"],
    "P5": ["resource-orphan"],
    "X1": ["pkg-public", "infra-sandbox-network", "infra-netpolicy", "infra-outbound-wildcard", "infra-host-access", "infra-unsecured", "infra-nodeport", "sandbox-egress", "vm-egress"],
    "X4": ["storage-encryption"],
    "X5": ["model-external", "model-endpoint-override", "serving-external-aux", "infra-storage-public"],
    "O1": ["resource-unlogged"],
    "O2": ["token-attribution"],
    "O5": ["token-uncovered", "token-warn-only", "token-zero-limit", "turn-budget", "aichat-quota", "model-no-quota", "resource-quota", "resource-nolimit", "resource-unmanaged", "control-missing", "infra-capacity"],
    "I3": ["infra-single-node", "infra-data-unhealthy"],
    "S1": ["model-unlisted", "serving-unmanaged-host"],
}
# 조사 뒤 판정이 바뀐 항목: (판정, 남은 것)
STATUS = {
    "O5": ("있음", "-"),
    "I3": ("일부", "[운영] 에이전트 정지 시 대체 절차, 모델 장애 시 대체 모델"),
    "X5": ("일부", "[제품] 민감 분류 자산을 쓰는 에이전트가 외부 모델을 부르는지 판정하는 규칙"),
    "S1": ("일부", "[제품] 모델 등록 · 교체 결재 행위, 제공자 평가 상태"),
}
# 남은 것의 표기를 화면 말투로 다듬은 항목: (구분, 글). 조사 문서의 메모(규칙 이름 · 다른 항목 번호)는 싣지 않는다
MISSING = {
    "G1": ("ops", "정책 문서와 설정의 조항별 대응표"),
    "G3": ("", ""),
    "R2": ("product", "평가 항목에 에이전트 능력(쓰기 도구 · 외부 전송 · 자율 실행) 자동 반영"),
    "R4": ("ops", "개인 · 소비자 영향 평가서"),
    "A3": ("product", "모델 교체를 재결재 대상으로 지정"),
    "A4": ("", ""),
    "P3": ("product", "에이전트 자체 신원(현재는 모두 주인 권한으로 실행), 위임 기록"),
    "C1": ("product", "검색 문서 · 웹 · 메일 · MCP 결과에 가드레일 적용"),
    "O4": ("ops", "시험 · 레드팀 결과 기록과 배포 결재 연결"),
    "I2": ("ops", "사고 기록(영향 · 조치 · 보고)"),
    "S2": ("product", "도구 · 패키지의 서명 · 출처 확인"),
    "S3": ("product", "외부 에이전트 호출 통제, 호출 한도"),
}
AREAS = [("G", "거버넌스 체계"), ("R", "위험 · 영향 평가"), ("A", "사전 승인 · 변경 관리"), ("P", "권한 · 신원"), ("X", "실행 격리 · 데이터"),
         ("C", "내용 통제 · 사람 확인"), ("O", "운영 감시 · 기록"), ("I", "사고 대응 · 중단"), ("U", "이용자 보호 · 투명성"), ("S", "공급망 · 외부")]
CODE = {"있음": "have", "일부": "part", "없음": "none"}


def rows(section_start, section_end, cols):
    part = src[src.index(section_start):src.index(section_end)]
    out = []
    for line in part.splitlines():
        if not re.match(r"^\| [A-Z]\d+ \|", line):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= cols:
            out.append(cells)
    return out


# 기준 문서 안의 적용 예는 「적용 예」로 적는다
items = {r[0]: {"id": r[0], "area": r[0][0], "title": r[1], "basis": r[2].replace("사례", "적용 예"), "control": r[3], "evidence": r[4], "fin": "★" in r[5]} for r in rows("## 3. 거버넌스 항목 표", "## 4. 현재 모델 대조", 6)}
for r in rows("## 4. 현재 모델 대조", "분야별 집계", 4):
    it = items[r[0]]
    status, missing = STATUS.get(r[0], (r[1], r[3]))
    kind = "product" if missing.startswith("[제품]") else "ops" if missing.startswith("[운영]") else ""
    found = []
    for tok in re.findall(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)+|\b(?:sandbox|smtp|hitl|guarder|exposure)\b", r[2]):
        # exposure-keyshared 같은 하위 판정은 규칙 exposure 에 속한다
        rid = tok if tok in rule_ids else tok.split("-")[0] if tok.split("-")[0] in rule_ids else None
        if rid and rid not in found:
            found.append(rid)
    for rid in ADDED.get(r[0], []):
        assert rid in rule_ids, rid
        if rid not in found:
            found.append(rid)
    text = "" if missing == "-" else re.sub(r"^\[(제품|운영)\]\s*", "", missing)
    if r[0] in MISSING:
        kind, text = MISSING[r[0]]
    it.update({"status": CODE[status], "rules": found, "missing": text, "missingKind": kind})
assert all("status" in it for it in items.values()), [k for k, v in items.items() if "status" not in v]

sources = []
part = src[src.index("## 1. 조사한 기준과 효력"):src.index("## 2. 기준별로")]
for line in part.splitlines():
    cells = [c.strip() for c in line.strip().strip("|").split("|")]
    if len(cells) >= 4 and cells[0] not in ("기준", "---") and not set(cells[0]) <= set("-"):
        sources.append({"name": cells[0], "issued": cells[1], "kind": cells[2].split(".")[0]})

out = [
    "// 거버넌스 기준 대조표. tools/gen-frameworks.py 가 조사 문서에서 만든다(직접 고치지 않는다).",
    "// 항목마다 근거 조항, 플랫폼에서 통제하는 것, 그 항목을 판정하는 규칙, 판정(있음 · 일부 · 없음), 남은 것을 둔다.",
    "",
    "export type FwStatus = 'have' | 'part' | 'none';",
    "export interface FwItem { id: string; area: string; title: string; basis: string; control: string; evidence: string; fin: boolean; status: FwStatus; rules: string[]; missing: string; missingKind: 'product' | 'ops' | '' }",
    "",
    "export const FW_STATUS_LABEL: Record<FwStatus, string> = { have: '있음', part: '일부', none: '없음' };",
    f"export const FW_AREAS: {{ id: string; label: string }}[] = {json.dumps([{'id': a, 'label': b} for a, b in AREAS], ensure_ascii=False)};",
    f"export const FW_SOURCES: {{ name: string; issued: string; kind: string }}[] = {json.dumps(sources, ensure_ascii=False)};",
    "export const FW_ITEMS: FwItem[] = [",
]
for it in items.values():
    out.append("  " + json.dumps(it, ensure_ascii=False) + ",")
out.append("];")
io.open(ROOT / "src/model/frameworks.ts", "w", encoding="utf-8", newline="").write("\n".join(out) + "\n")
by = {}
for it in items.values():
    by[it["status"]] = by.get(it["status"], 0) + 1
print("items", len(items), by, "| sources", len(sources), "| rules used", len({r for it in items.values() for r in it["rules"]}), "of", len(rule_ids))
print("unused rules:", sorted(rule_ids - {r for it in items.values() for r in it["rules"]}))
