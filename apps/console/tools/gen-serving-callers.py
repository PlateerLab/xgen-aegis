# -*- coding: utf-8 -*-
"""모델 서빙 주소를 호출하는 서비스 표 생성: 서빙 주소 설정 키를 어느 서비스의 코드가 읽는지 저장소에서 찾아 src/adapters/servingCallers.ts 를 만든다.

    python tools/gen-serving-callers.py [인프라 원본(infra.json)] [저장소 모음 폴더]
    (기본: <설치 폴더(AEGIS_HOME)>/.live-raw/infra.json, 저장소 모음 폴더는 환경 변수 AEGIS_REPOS)

- 서비스 저장소(origin/develop)의 코드에서 설정 키 이름을 찾는다. 설정 정의만 있는 설정 저장 서비스(xgen-core)는 다른 서비스가 하나도 읽지 않는 경우에만 호출 서비스로 둔다.
- 모델 카탈로그의 주소는 카탈로그 표를 읽는 서비스가 호출한다.
- 저장소 이름이 곧 워크로드 이름이다.
"""
import io
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOME = Path(os.environ.get("AEGIS_HOME") or ".").resolve()
infra = json.load(io.open(sys.argv[1] if len(sys.argv) > 1 else HOME / ".live-raw" / "infra.json", encoding="utf-8"))
REPOS = Path(sys.argv[2] if len(sys.argv) > 2 else os.environ.get("AEGIS_REPOS") or sys.exit("저장소 모음 폴더를 줍니다(인자 또는 AEGIS_REPOS)."))
SERVICES = ["xgen-workflow", "xgen-documents", "xgen-model", "xgen-mcp-station", "xgen-backend-gateway", "xgen-devstudio"]
STORE = "xgen-core"


def readers(word, repos):
    out = []
    for r in repos:
        if not (REPOS / r / ".git").exists():
            continue
        p = subprocess.run(["git", "-C", str(REPOS / r), "grep", "-l", "-F", word, "origin/develop", "--", "*.py", "*.rs", "*.ts"], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if p.stdout.strip():
            out.append(r)
    return out


keys = sorted({m["configKey"] for m in infra.get("modelServing") or [] if m.get("configKey")})
table = {}
for k in keys:
    found = readers(k, SERVICES) or readers(k, [STORE])
    if found:
        table[k] = found
catalog = readers("llm_model_catalog", SERVICES) or readers("llm_model_catalog", [STORE])
out = [
    "// 모델 서빙 주소를 호출하는 서비스. tools/gen-serving-callers.py 가 서비스 저장소의 코드에서 만든다(직접 고치지 않는다).",
    "// 키: 서빙 주소 설정 키, 값: 그 키를 읽는 서비스(워크로드 이름).",
    f"export const SERVING_CALLERS: Record<string, string[]> = {json.dumps(table, ensure_ascii=False)};",
    "/** 모델 카탈로그의 주소를 읽는 서비스. */",
    f"export const CATALOG_CALLERS: string[] = {json.dumps(catalog, ensure_ascii=False)};",
]
io.open(ROOT / "src/adapters/servingCallers.ts", "w", encoding="utf-8", newline="").write("\n".join(out) + "\n")
print("keys", len(keys), "mapped", len(table), "| catalog", catalog)
for k, v in table.items():
    print(" ", k, v)
print("unmapped", [k for k in keys if k not in table])
