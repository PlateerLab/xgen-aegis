# -*- coding: utf-8 -*-
"""설치 파일: 어느 XGEN 설치를 읽는가. 설치마다 다른 값(주소 · 자격을 찾는 곳 · 서버 · 네임스페이스 · 회사 도메인)은 이 파일로만 온다.

    --install <설치 파일>  또는  환경 변수 AEGIS_INSTALL, 없으면 <설치 폴더(AEGIS_HOME, 없으면 지금 폴더)>/install.json

자격은 환경 변수가 먼저다(AEGIS_USER · AEGIS_PASSWORD, AEGIS_ARGOCD_USER · AEGIS_ARGOCD_PASSWORD).
없으면 설치 파일 credentials.file 의 줄에서 찾는다(줄 모양은 그 파일의 표: | **이름** `주소` | `계정` / `비번` |). 값은 출력하지 않는다.
"""
import json
import os
import re
import sys
from pathlib import Path


def path(argv=None):
    argv = sys.argv if argv is None else argv
    if "--install" in argv:
        return Path(argv[argv.index("--install") + 1])
    return Path(os.environ.get("AEGIS_INSTALL") or home() / "install.json")


def home():
    """설치 폴더: 설치 파일 · 원본(.live-raw) · 공개 데이터(public/data)가 있는 곳."""
    return Path(os.environ.get("AEGIS_HOME") or ".").resolve()


def load(argv=None):
    return json.loads(path(argv).read_text(encoding="utf-8"))


def args(argv=None):
    """--install 값과 -- 로 시작하는 옵션을 뺀 위치 인자."""
    argv = list(sys.argv if argv is None else argv)[1:]
    out, skip = [], False
    for a in argv:
        if skip:
            skip = False
        elif a == "--install":
            skip = True
        elif not a.startswith("--"):
            out.append(a)
    return out


def _lines(inst):
    f = (inst.get("credentials") or {}).get("file")
    return Path(f).read_text(encoding="utf-8").splitlines() if f and Path(f).is_file() else []


def _line(inst, *markers):
    return next((l for l in _lines(inst) if all(m in l for m in markers if m)), "")


def product_account(inst):
    if os.environ.get("AEGIS_USER") and os.environ.get("AEGIS_PASSWORD"):
        return os.environ["AEGIS_USER"], os.environ["AEGIS_PASSWORD"]
    marker = (inst.get("credentials") or {}).get("product")
    toks = re.findall(r"`([^`]+)`", _line(inst, marker)) if marker else []
    # 줄 모양: | dev `host` (… 브랜치 …) | `공용id`/`pw` · 개인 `id`/`pw` |  → 마지막 두 값이 개인 계정
    return (toks[-2], toks[-1]) if len(toks) >= 2 else None


def argocd_account(inst):
    if os.environ.get("AEGIS_ARGOCD_USER") and os.environ.get("AEGIS_ARGOCD_PASSWORD"):
        return os.environ["AEGIS_ARGOCD_USER"], os.environ["AEGIS_ARGOCD_PASSWORD"]
    markers = (inst.get("credentials") or {}).get("argocd") or []
    m = re.search(r"ArgoCD `([^`]+)` / `([^`]+)`", _line(inst, *markers)) if markers else None
    return (m.group(1), m.group(2)) if m else None


def ssh_target(inst, role):
    """(ip, port) of ssh.jump · ssh.host, 없으면 None."""
    v = (inst.get("ssh") or {}).get(role)
    if not v:
        return None
    ip, _, port = str(v).partition(":")
    return ip, int(port or 22)


def ssh_account(inst, role):
    """서버 접속 표의 그 줄: | **이름** `IP[:포트]` | `계정` / `비번` … |  (이름 표지는 credentials.<role>)."""
    t = ssh_target(inst, role)
    marker = (inst.get("credentials") or {}).get(role)
    if not t or not marker:
        return None
    for line in _lines(inst):
        if line.lstrip().startswith("|") and marker in line and t[0] in line:
            toks = [x for x in re.findall(r"`([^`]+)`", line) if not x.startswith(t[0])]
            if len(toks) >= 2:
                return toks[0], toks[1]
    return None
