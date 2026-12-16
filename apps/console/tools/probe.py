# -*- coding: utf-8 -*-
"""붙이기 진단: 설치 파일 하나로 그 설치에 무엇이 붙고 무엇이 안 붙는지 본다. 한 바퀴(tools/cycle.py)를 올리지 않고 돌린 뒤
읽은 것을 모아 보고한다. 새 설치에 처음 붙일 때, 설치 파일을 고친 뒤 확인할 때 쓴다(제품에는 GET 만).

    OPS_INTEL_HOME=<설치 폴더> [OPS_INTEL_INSTALL=<설치 파일>] python tools/probe.py [--no-run]
      → <설치 폴더>/.live-raw/readiness.json 과 화면 출력. --no-run 은 돌리지 않고 지난 바퀴의 결과만 모은다

보는 것: 로그인 · 인증 방식, 관리 API 원본(읽음 · 이 설치에 없음 · 실패 · 앞 판 값 · 일부만), 화면 계약(계약 파일 · 코드에서 뽑음 · 없음),
인프라 길(어느 길이 됐나, 못 읽은 구역), 가지(저장소마다 · 어디서 알았나 · 서빙 번들과 맞나), 제품 레포(가지 참조가 있나),
제품 사실(근거 줄 확인), 판정(통제 공백 · 판정 못 한 규칙). 각 줄에 무엇을 고치면 붙는지 적는다.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install  # noqa: E402

if sys.stdout:
    sys.stdout.reconfigure(encoding="utf-8")
TOOLS = Path(__file__).resolve().parent
HOME = install.home()
RAW = HOME / ".live-raw"
INST = install.load()


def read(name):
    try:
        return json.loads((RAW / name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def main():
    if "--no-run" not in sys.argv:
        env = {**os.environ, "OPS_INTEL_HOME": str(HOME), "OPS_INTEL_INSTALL": str(install.path()), "OPS_INTEL_NO_PUBLISH": "1", "PYTHONIOENCODING": "utf-8"}
        r = subprocess.run([sys.executable, str(TOOLS / "cycle.py")], env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode != 0:
            print("한 바퀴가 끝까지 가지 못했습니다(아래 보고는 거기까지 읽은 것):", (r.stdout or r.stderr).strip().splitlines()[-1:] if (r.stdout or r.stderr) else "")
    raw, infra, br, screens, facts, live = read("raw.json"), read("infra.json"), read("branches.json"), read("screens.json"), read("facts.json"), None
    try:
        live = json.loads((HOME / "public" / "data" / "live.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    rep, todo = {"install": INST.get("name"), "product": INST.get("product")}, []
    # 로그인 · 원본
    if raw:
        st = raw.get("status") or {}
        ok = sorted(k for k, v in st.items() if v == 200)
        absent = sorted(k for k, w in (raw.get("sources") or {}).items() if w.get("from") == "absent")
        failed = {k: v for k, v in st.items() if v not in (200, "quiet", "absent")}
        rep["login"] = raw.get("auth")
        rep["sources"] = {"read": len(ok), "absent": absent, "failed": failed, "carried": sorted(raw.get("carried") or {}), "partial": raw.get("partial") or {}}
        if failed:
            todo.append(f"관리 API {len(failed)}개를 읽지 못함: 4xx 면 이 판의 경로 · 권한(수집 계정 역할), 5xx · 0 이면 서버 상태를 본다 ({', '.join(f'{k}:{v}' for k, v in list(failed.items())[:8])})")
    else:
        todo.append("관리 API 를 읽지 못함(raw.json 없음): 제품 주소 · 계정(OPS_INTEL_USER · OPS_INTEL_PASSWORD 또는 credentials.product) · login.kind 를 본다")
    # 화면 계약
    if screens:
        rep["screens"] = {"source": screens.get("source", "contracts"), "ref": screens.get("ref"), "refFrom": screens.get("refFrom"), "count": len(screens.get("screens") or []), "skipped": screens.get("skipped") or []}
        if not screens.get("screens"):
            todo.append("화면 계약이 비어 있음: 프론트 레포(repos) · 가지를 본다")
    else:
        rep["screens"] = None
        todo.append("화면 계약 없음: 설치 파일 repos 에 xgen-frontend 레포가 있고 가지를 알아야 한다(아래 가지 줄)")
    # 인프라
    if infra:
        meta = infra.get("meta") or {}
        rep["infra"] = {"source": infra.get("source"), "routes": {k: (v or {}).get("ok") for k, v in (meta.get("routes") or {}).items()}, "missing": [f"{m.get('section')}: {m.get('what')} ({m.get('why')})" for m in meta.get("missing") or []][:20]}
        if not any((v or {}).get("ok") for k, v in (meta.get("routes") or {}).items() if k != "product"):
            todo.append("클러스터 길이 하나도 안 됨: 설치 파일 infra.routes · kubectl(「k3s kubectl」 등) · kubeconfig · ssh · argocd 를 본다")
    else:
        rep["infra"] = None
        todo.append("인프라를 읽지 못함: 설치 파일 infra · ssh · argocd 를 본다")
    # 가지
    if br:
        rep["branches"] = {"repos": br.get("repos"), "default": br.get("default"), "fingerprint": br.get("fingerprint"), "unsure": br.get("unsure")}
        fp = br.get("fingerprint") or {}
        if fp.get("chosen"):
            todo.append(f"이미지 · 설치 파일이 말하는 프론트 가지({fp['chosen']['branch']})와 서빙 번들이 가장 잘 맞는 가지({fp['branch']})가 다름: 설치 파일 branch 를 본다")
        if not br.get("repos") and not br.get("default"):
            todo.append("가지를 모름: 설치 파일에 branch 를 적거나 레포 모음(repos)의 프론트 레포에 원격 가지 참조가 있어야 번들 지문이 된다")
    # 레포 · 사실
    base = install.repos(INST)
    if base and br:
        miss = [r for r, v in (br.get("repos") or {}).items() if install.has_branch(base / r, v["branch"], remote_ok=False) is False]
        rep["repos"] = {"folder": str(base), "missingRefs": miss}
        if miss:
            todo.append(f"제품 레포에 그 가지 참조가 없음({', '.join(miss)}): 다음 바퀴의 레포 받기가 받는다(설치 파일 credentials.git 토큰 필요)")
    if facts:
        res = list((facts.get("results") or {}).values())
        rep["facts"] = {k: res.count(k) for k in ("same", "changed", "gone", "unknown")}
    # 판정
    if live:
        u = live.get("unread") or {}
        rep["judge"] = {"objects": len(live.get("objects") or []), "unjudgedRules": len(u.get("rules") or []), "readAt": live.get("readAt")}
    rep["todo"] = todo
    (RAW / "readiness.json").write_text(json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")
    s = rep.get("sources") or {}
    print(f"설치 {rep['install']} · {rep['product']}")
    print(f"  로그인 {rep.get('login')} · 원본 읽음 {s.get('read', 0)} · 이 설치에 없음 {len(s.get('absent') or [])} · 실패 {len(s.get('failed') or {})} · 앞 판 값 {len(s.get('carried') or [])} · 일부만 {len(s.get('partial') or {})}")
    if rep.get("screens"):
        print(f"  화면 계약 {rep['screens']['source']} · {rep['screens']['ref']}({rep['screens']['refFrom']}) · 화면 {rep['screens']['count']}")
    if rep.get("infra"):
        print(f"  인프라 {rep['infra']['source']} · 길 {rep['infra']['routes']} · 못 읽은 구역 {len(rep['infra']['missing'])}")
    if rep.get("branches"):
        b = rep["branches"]
        print(f"  가지 {sorted({v['branch'] + '(' + v['from'] + ')' for v in (b['repos'] or {}).values()})} · 기본 {b['default']} · 지문 {(b['fingerprint'] or {}).get('branch')} {(b['fingerprint'] or {}).get('score')}")
    if rep.get("facts"):
        print(f"  제품 사실 근거 줄 {rep['facts']}")
    if rep.get("judge"):
        print(f"  판정 항목 {rep['judge']['objects']} · 판정 못 한 규칙 {rep['judge']['unjudgedRules']}")
    for t in todo:
        print("  할 일:", t)
    print(f"→ {RAW / 'readiness.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
