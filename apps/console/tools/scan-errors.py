# -*- coding: utf-8 -*-
"""오류 출처: 백엔드 로그(관리 API)의 오류 · 경고가 어느 제품 저장소에서 나왔는가. 로그 줄에는 서비스 칸이 없고 함수 이름 · 경로만 있다.
그 함수를 정의하거나(def / async def) 그 이름으로 로그를 남기는(function_name="…") 저장소를 그 설치가 돌리는 가지에서 찾는다.

    python tools/scan-errors.py <원본 폴더>     → <원본 폴더>/error-sources.json

- 저장소 · 가지는 tools/branches.py 가 정한 것(branches.json), 저장소 폴더는 설치 파일 repos.
- 여러 저장소에 같은 함수가 있으면 그 오류의 경로(api/<마디>/…)를 라우터로 갖는 저장소로 좁힌다. 그래도 여럿이거나 없으면 잇지 않는다(추측하지 않는다).
- 저장소 커밋 · 함수 목록이 앞 판과 같으면 다시 찾지 않는다. 작업 트리는 건드리지 않고 git 참조에서만 읽는다.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import branches  # noqa: E402
import install  # noqa: E402

RAW = Path(install.args()[0])
OUT = RAW / "error-sources.json"
INSTALL = install.load()
FLAGS = 0x08000000 if sys.platform == "win32" else 0


def git(repo, *a):
    r = subprocess.run(["git", "-C", str(repo), *a], capture_output=True, text=True, encoding="utf-8", errors="replace", creationflags=FLAGS, timeout=300)
    return r.stdout if r.returncode in (0, 1) else ""


def main():
    raw = json.loads((RAW / "raw.json").read_text(encoding="utf-8"))
    base = install.repos(INSTALL)
    if not base:
        print("저장소 폴더 없음(설치 파일 repos): 오류 출처를 찾지 않음")
        return 0
    # 오류 묶음 열쇠: 함수 이름(없으면 경로)과 경로의 첫 마디
    logs = [x for k in ("errorLogs", "warnLogs") for x in ((raw.get("data") or {}).get(k) or {}).get("logs") or []]
    fns = sorted({str(x["fn"]) for x in logs if x.get("fn") and re.fullmatch(r"[A-Za-z_]\w*", str(x["fn"]))})
    seg = {}
    for x in logs:
        parts = [p for p in str(x.get("endpoint") or "").strip("/").split("/") if p and p != "api" and not p.startswith("v") and re.fullmatch(r"[a-z][\w-]*", p)]
        if x.get("fn") and parts:
            seg.setdefault(str(x["fn"]), set()).add(parts[0])
    # 설치가 돌리는 저장소 · 가지(tools/branches.py). 이미지로 정한 저장소가 없으면 기본 가지(번들 지문 · 설치 파일)를 가진 저장소 모음의 레포
    try:
        br = json.loads((RAW / "branches.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        br = {}
    repos = {r: branches.deployed_ref(RAW, r, base / r)[0] for r in (br.get("repos") or {}) if (base / r / ".git").exists()}
    if not repos and br.get("default"):
        d = br["default"]["branch"]
        repos = {x.name: f"origin/{d}" for x in base.iterdir() if (x / ".git").exists() and git(x, "rev-parse", "--verify", "-q", f"refs/remotes/origin/{d}").strip()}
    heads = {r: git(base / r, "rev-parse", "--verify", "-q", ref).strip() for r, ref in repos.items()}
    heads = {r: h for r, h in heads.items() if h}
    try:
        prev = json.loads(OUT.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    if prev.get("heads") == heads and prev.get("fnsSeen") == fns:
        print(f"오류 출처 그대로 · 함수 {len(fns)} · 저장소 {len(heads)}")
        return 0
    found = {fn: [] for fn in fns}
    if fns:
        alt = "|".join(re.escape(f) for f in fns)
        pat = rf"(def|async def)\s+({alt})\b|function_name\s*=\s*[\"']({alt})[\"']"
        for r, h in heads.items():
            for line in git(base / r, "grep", "-h", "-E", pat, h, "--", "*.py").splitlines():
                m = re.search(pat, line)
                if m:
                    fn = m.group(2) or m.group(3)
                    if r not in found[fn]:
                        found[fn].append(r)
    out = {}
    for fn, rs in found.items():
        if len(rs) > 1 and seg.get(fn):
            # 그 오류 경로의 첫 마디를 라우터 경로로 갖는 저장소로 좁힌다
            seg_alt = "|".join(re.escape(s) for s in seg[fn])
            route = rf"(prefix\s*=\s*|@\w+\.(get|post|put|patch|delete)\()\s*[\"'](/api)?/({seg_alt})\b"
            narrowed = [r for r in rs if git(base / r, "grep", "-l", "-E", route, heads[r], "--", "*.py").strip()]
            rs = narrowed if len(narrowed) == 1 else []
        if len(rs) == 1:
            out[fn] = rs[0]
    OUT.write_text(json.dumps({"heads": heads, "refs": repos, "fnsSeen": fns, "sources": out}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"오류 출처 {len(out)}/{len(fns)} · 저장소 {len(heads)} → {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
