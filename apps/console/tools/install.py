# -*- coding: utf-8 -*-
"""설치 파일: 어느 XGEN 설치를 읽는가. 설치마다 다른 값(주소 · 자격을 찾는 곳 · 서버 · 네임스페이스 · 회사 도메인 · 시간대 · 서비스 저장소 폴더)은 이 파일로만 온다.
적지 않은 값은 개발 설치의 값으로 채우지 않는다: 설치에서 찾거나(수집기마다) 읽지 못한 것으로 남긴다.

    --install <설치 파일>  또는  환경 변수 AEGIS_INSTALL, 없으면 <설치 폴더(AEGIS_HOME, 없으면 지금 폴더)>/install.json

자격은 환경 변수가 먼저다(AEGIS_USER · AEGIS_PASSWORD, AEGIS_ARGOCD_USER · AEGIS_ARGOCD_PASSWORD).
없으면 설치 파일 credentials.file 의 줄에서 찾는다(줄 모양은 그 파일의 표: | **이름** `주소` | `계정` / `비번` |). 값은 출력하지 않는다.
"""
import json
import os
import re
import sys
from datetime import datetime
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


def now(inst):
    """지금 시각(설치의 시간대). 설치 파일 timezone(IANA 이름)이 있으면 그것, 없으면 이 머신의 시간대.
    이름이 틀리면 여기서 멈춘다(다른 시간대로 바꿔 채우지 않는다). 날짜 창 · 시각 표기가 모두 이것을 쓴다."""
    name = (inst or {}).get("timezone")
    if name:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo(name))
    return datetime.now().astimezone()


def stamp(inst):
    """지금 시각 표기(초까지, 오프셋 포함)."""
    return now(inst).isoformat(timespec="seconds")


def repos(inst):
    """제품 서비스 저장소 모음 폴더(AEGIS_REPOS, 없으면 설치 파일 repos). 없으면 None(코드에서 읽는 사실은 읽지 않은 채로 둔다)."""
    p = os.environ.get("AEGIS_REPOS") or (inst or {}).get("repos")
    return Path(p) if p and Path(p).is_dir() else None


# ---------------------------------------------------------------- 화면 계약(screens.json)으로 원본 경로 찾기

_PARAM = re.compile(r"^(\{.*\}|\$\{.*\}|:\w+|<.*>|\[.*\])$")


def _segs(p):
    return str(p).split("?")[0].rstrip("/").split("/")


def same_api(a, b):
    """경로가 같은가(경로 변수 이름은 따지지 않는다: …/{id} 와 …/{form_id} 는 같다)."""
    x, y = _segs(a), _segs(b)
    return len(x) == len(y) and all(p == q or (_PARAM.match(p) and _PARAM.match(q)) for p, q in zip(x, y))


def fits(tpl, path):
    """실제 경로가 틀(경로 변수는 아무 마디)에 맞는가."""
    x, y = _segs(tpl), _segs(path)
    return len(x) == len(y) and all(p == q or _PARAM.match(p) for p, q in zip(x, y))


def load_screens(folder):
    """원본 폴더의 화면 계약. 못 읽으면 None."""
    try:
        return json.loads((Path(folder) / "screens.json").read_text(encoding="utf-8"))["screens"]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def screens_complete(folder):
    """화면 계약을 빠짐없이 읽었는가(scan-screens 가 못 읽은 계약이 없음). 못 읽은 판이면 계약에 없는 원본도 그 설치에 없다고 볼 수 없다."""
    try:
        return not json.loads((Path(folder) / "screens.json").read_text(encoding="utf-8")).get("skipped")
    except (OSError, ValueError):
        return False


def api_of(screens, op, known, complete=True):
    """원본 하나를 이 설치의 어느 경로로 읽는가: {path, from, screen, op}.
    op 는 그 원본을 읽는 화면 요소(api-client 함수 이름)다. 이 설치의 화면 계약에 그 요소가 있으면 그 요소가 부르는 경로를 쓴다(판마다 경로가 바뀌어도 따라간다).
    함수 이름이 바뀌었어도 아는 경로가 계약의 GET 에 있으면 그 경로. 둘 다 없으면 이 설치에 없는 원본이라 path 가 None(from absent, 부르지 않는다).
    op 가 없는 원본(관리 화면이 부르지 않는 API)은 이 제품 판에서 아는 경로이고 from named(계약 밖), 계약을 못 읽었으면 from contract-unread."""
    if op is None:
        return {"path": known, "from": "named", "screen": None, "op": None}
    if screens is None:
        return {"path": known, "from": "contract-unread", "screen": None, "op": op}
    gets = [(sc.get("id"), a) for sc in screens for a in sc.get("apis") or [] if a.get("method") == "GET"]
    hits = [(sid, a) for sid, a in gets if a.get("operation") == op]
    src = "contract"
    if not hits:
        hits, src = [(sid, a) for sid, a in gets if same_api(a.get("path"), known)], "contract-path"
    if not hits:
        # 계약을 다 읽지 못한 판이면 없는 것이 아니라 못 읽은 것이다: 아는 경로로 읽는다
        return {"path": None, "from": "absent", "screen": None, "op": op} if complete else {"path": known, "from": "contract-unread", "screen": None, "op": op}
    # 같은 함수가 화면마다 다른 경로를 부르면 아는 경로와 같은 것, 없으면 아는 경로와 앞 마디가 가장 많이 같은 것
    def near(h):
        x, y = _segs(h[1]["path"]), _segs(known)
        n = 0
        while n < min(len(x), len(y)) and (x[n] == y[n] or (_PARAM.match(x[n]) and _PARAM.match(y[n]))):
            n += 1
        return (not same_api(h[1]["path"], known), -n, h[1]["path"], h[0])
    sid, a = sorted(hits, key=near)[0]
    return {"path": str(a["path"]).split("?")[0], "from": src, "screen": sid, "op": op}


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


def git_header(inst):
    """제품 레포를 받을 때 쓰는 인증 헤더(값은 출력하지 않는다). 환경 변수 AEGIS_GIT_TOKEN, 없으면 설치 파일 credentials.git 표지가 든 줄의
    토큰(백틱 안 16자 이상). 사용자 이름은 credentials.gitUser(기본 oauth2: GitLab 토큰). 없으면 빈 문자열(레포에 정해 둔 인증을 쓴다)"""
    import base64
    cred = inst.get("credentials") or {}
    tok = os.environ.get("AEGIS_GIT_TOKEN", "")
    if not tok and cred.get("git"):
        tok = next((t for t in re.findall(r"`([^`]+)`", _line(inst, cred["git"])) if re.fullmatch(r"[A-Za-z0-9_.\-]{16,}", t)), "")
    if not tok:
        return ""
    return "AUTHORIZATION: basic " + base64.b64encode(f"{cred.get('gitUser') or 'oauth2'}:{tok}".encode()).decode()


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
