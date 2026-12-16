# -*- coding: utf-8 -*-
"""서빙 중인 프론트: 설치가 실제로 내주는 로그인 화면의 공용 번들에서 API 경로를 읽는다(로그인 전, 정적 파일 GET 만).

    python tools/scan-served.py <원본 폴더>     → <원본 폴더>/served.json

제품 레포에 닿지 못하거나 이미지로 가지를 알 수 없는 설치(ArgoCD 밖 · 독립 인스턴스)도 「무엇을 돌리는가」를 그 설치 자신에게서 안다.
tools/branches.py 가 이 목록을 가지별 프론트 코드의 API 와 대조해(번들 지문) 가지를 정하고, 정한 가지가 번들과 맞는지 확인한다.
번들 목록(청크 이름)이 앞 판과 같으면 다시 받지 않는다(재배포하면 청크 이름이 바뀐다). 요청 간격은 설치 파일 limits.rps 를 따른다.
"""
import hashlib
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install  # noqa: E402

if sys.stdout:
    sys.stdout.reconfigure(encoding="utf-8")
INSTALL = install.load()
OUT = Path(install.args()[0]) if install.args() else install.home() / ".live-raw"
BASE = INSTALL["product"].rstrip("/")
LOGIN = (INSTALL.get("login") or {}).get("path") or "/login"
pace = install.pacer(INSTALL)


def get(url):
    pace()
    req = urllib.request.Request(url, headers={"User-Agent": "xgen-operations-intelligence"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.geturl(), r.read().decode("utf-8", "replace")


def main():
    final, html = get(BASE + LOGIN)
    origin = "{0.scheme}://{0.netloc}".format(urllib.parse.urlparse(final))
    # 같은 출처의 정적 번들만(다른 출처 스크립트는 그 설치의 코드가 아니다)
    chunks = sorted({c for c in re.findall(r'["\'](/_next/static/[^"\']+?\.js)["\']', html)})
    sig = hashlib.sha1("\n".join(chunks).encode()).hexdigest()[:16]
    out = OUT / "served.json"
    try:
        prev = json.loads(out.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    if prev.get("sig") == sig and prev.get("apis"):
        print(f"서빙 번들 그대로 · API {len(prev['apis'])}")
        return 0
    apis, failed = set(), 0
    for c in chunks:
        try:
            _, js = get(origin + c)
        except Exception:  # noqa: BLE001  한 청크를 못 받아도 나머지로 본다(받은 수를 남긴다)
            failed += 1
            continue
        apis |= install.api_literals(js)
    # since: 이 서명(번들 판)을 처음 본 시각. 번들이 바뀌면 지금, 같은 번들을 다시 읽은 것이면 앞 판 그대로
    since = (prev.get("since") or prev.get("at")) if prev.get("sig") == sig else install.stamp(INSTALL)
    doc = {"at": install.stamp(INSTALL), "since": since, "base": BASE, "origin": origin, "sig": sig, "chunks": len(chunks), "failed": failed, "apis": sorted(apis)}
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"서빙 번들 {len(chunks)}개(못 받음 {failed}) · API {len(apis)} → {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
