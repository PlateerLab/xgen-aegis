# -*- coding: utf-8 -*-
"""설치가 돌리는 제품 판의 도구 묶음 정의(xgen-workflow service/tool_permission/kinds.py)를 읽어 kinds.json 으로 낸다.

    python tools/scan-kinds.py <제품 workflow 레포> <git 참조> <출력 kinds.json> [정한 곳]

작업 트리는 건드리지 않고 git 참조에서 읽는다(git show). 파일은 실행하지 않고 구문만 읽는다(ast):
ToolKind(id, 이름, 설명, node_ids=(…), node_prefixes=(…), geny_families=(…), locked=…) 를 모은다.
어댑터는 이 표로 워크플로 노드 → 도구 묶음, Geny 기본 도구 패밀리 → 묶음, 잠긴 묶음을 정한다.
"""
import ast
import json
import subprocess
import sys
import time
from pathlib import Path

PATH = "service/tool_permission/kinds.py"


def lit(node):
    """상수 · 상수 튜플만 값으로 읽는다(그 밖은 None)."""
    try:
        return ast.literal_eval(node)
    except (ValueError, SyntaxError):
        return None


def kinds_of(src: str):
    out = []
    for node in ast.walk(ast.parse(src)):
        if not (isinstance(node, ast.Call) and getattr(node.func, "id", None) == "ToolKind"):
            continue
        args = [lit(a) for a in node.args]
        kw = {k.arg: lit(k.value) for k in node.keywords if k.arg}
        if not args or not isinstance(args[0], str):
            continue
        out.append({
            "id": args[0],
            "name": args[1] if len(args) > 1 and isinstance(args[1], str) else kw.get("name") or args[0],
            "nodeIds": list(kw.get("node_ids") or ()),
            "nodePrefixes": list(kw.get("node_prefixes") or ()),
            "families": list(kw.get("geny_families") or ()),
            "locked": bool(kw.get("locked") or False),
        })
    return out


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        return 2
    repo, ref, out = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
    origin = sys.argv[4] if len(sys.argv) > 4 else ""
    git = lambda *a: subprocess.run(["git", "-C", str(repo), *a], capture_output=True, text=True, encoding="utf-8", errors="replace")  # noqa: E731
    head = git("rev-parse", "--verify", "-q", ref).stdout.strip()
    src = git("show", f"{ref}:{PATH}")
    if not head or src.returncode != 0:
        print(f"읽지 못함: {ref}:{PATH} {src.stderr.strip()[-160:]}")
        return 1
    kinds = kinds_of(src.stdout)
    if not kinds:
        print(f"묶음 정의를 찾지 못함: {ref}:{PATH}")
        return 1
    doc = {"repo": repo.name, "path": PATH, "ref": ref, "refFrom": origin, "head": head[:12], "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "kinds": kinds}
    out.write_bytes(json.dumps(doc, ensure_ascii=False, indent=1).encode("utf-8"))
    print(f"도구 묶음 {len(kinds)}개 · {ref}@{head[:8]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
