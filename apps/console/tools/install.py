# -*- coding: utf-8 -*-
"""설치 파일: 어느 XGEN 설치를 읽는가. 설치마다 다른 값(주소 · 자격을 찾는 곳 · 서버 · 네임스페이스 · 회사 도메인 · 시간대 · 서비스 저장소 폴더)은 이 파일로만 온다.
적지 않은 값은 개발 설치의 값으로 채우지 않는다: 설치에서 찾거나(수집기마다) 읽지 못한 것으로 남긴다.

    --install <설치 파일>  또는  환경 변수 OPS_INTEL_INSTALL, 없으면 <설치 폴더(OPS_INTEL_HOME, 없으면 지금 폴더)>/install.json

자격은 환경 변수가 먼저다(OPS_INTEL_USER · OPS_INTEL_PASSWORD, OPS_INTEL_ARGOCD_USER · OPS_INTEL_ARGOCD_PASSWORD).
없으면 설치 파일 credentials.file 의 줄에서 찾는다(줄 모양은 그 파일의 표: | **이름** `주소` | `계정` / `비번` |). 값은 출력하지 않는다.
"""
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

# 예전 이름(AEGIS_*)으로 준 환경 변수도 읽는다
for _k, _v in list(os.environ.items()):
    if _k.startswith("AEGIS_"):
        os.environ.setdefault("OPS_INTEL_" + _k[6:], _v)


def path(argv=None):
    argv = sys.argv if argv is None else argv
    if "--install" in argv:
        return Path(argv[argv.index("--install") + 1])
    return Path(os.environ.get("OPS_INTEL_INSTALL") or home() / "install.json")


def home():
    """설치 폴더: 설치 파일 · 원본(.live-raw) · 공개 데이터(public/data)가 있는 곳."""
    return Path(os.environ.get("OPS_INTEL_HOME") or ".").resolve()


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
    """제품 서비스 저장소 모음 폴더(OPS_INTEL_REPOS, 없으면 설치 파일 repos). 없으면 None(코드에서 읽는 사실은 읽지 않은 채로 둔다)."""
    p = os.environ.get("OPS_INTEL_REPOS") or (inst or {}).get("repos")
    return Path(p) if p and Path(p).is_dir() else None


def pacer(inst):
    """제품에 보내는 요청 간격: 설치 파일 limits.rps(초당 요청 수, 공용 · 데모 서버를 아끼는 값). 없으면 간격을 두지 않는다.
    돌려주는 함수를 요청마다 앞에서 부른다."""
    rps = float(((inst or {}).get("limits") or {}).get("rps") or 0)
    gap, last = (1.0 / rps if rps > 0 else 0.0), [0.0]

    def wait():
        if gap:
            d = last[0] + gap - time.monotonic()
            if d > 0:
                time.sleep(d)
            last[0] = time.monotonic()
    return wait


def offset_read(fetch, url, rows_key, size, pages=50):
    """건 단위(limit · offset)로 끝까지 읽는다. 전체 수(total)가 있으면 그 수까지, 없으면 더 있음(has_more)이 꺼질 때까지(서버가 offset 을 돌려줄 때만 넘긴다).
    fetch(url) → (응답 코드, 본문). 돌려주는 것: (첫 쪽 응답 코드, 첫 쪽의 나머지 칸 + 모은 줄, 다 읽지 못했으면 {kept, total} 아니면 None).
    다 읽지 못한 것(쪽 상한 · 뒤 쪽 실패 · 넘기지 못하는 서버)은 읽은 만큼 두고 읽은 수 · 전체 수(모르면 None)를 남긴다.
    첫 쪽이 dict 가 아니면(맨 목록을 주는 서버 · 실패) 그대로 돌려준다. 서버가 돌려준 offset 이 부른 것과 다르면 넘겨 읽지 못하는 서버로 보고 멈춘다"""
    st, body, got, total, left = None, None, [], None, False
    for _ in range(pages):
        s, one = fetch(f"{url}{'&' if '?' in url else '?'}limit={size}&offset={len(got)}")
        if not isinstance(one, dict):
            if body is None:
                return s, one, None
            left = True
            break
        if body is None:
            st, body = s, one
        if "offset" in one and one.get("offset") != len(got):
            left = True
            break
        rows = one.get(rows_key) or []
        got += rows
        t = one.get("total")
        total = t if isinstance(t, int) and not isinstance(t, bool) else None
        left = len(got) < total if total is not None else bool(one.get("has_more"))
        if not rows or not left or (total is None and "offset" not in one):
            break
    return st, {**body, rows_key: got}, ({"kept": len(got), "total": total} if left else None)


# ---------------------------------------------------------------- 코드 · 번들 속 API 경로(서빙 번들 지문 · 가지 확인)

_API_LIT = re.compile(r"""["'`](/api/[A-Za-z0-9_\-./${}:]+)""")


def norm_api(p):
    """API 경로 글자 → 비교용 꼴: 경로 변수(${x} · {x} · :x)는 {}, 쿼리 · 끝 빗금 · 잘린 템플릿 꼬리는 뺀다."""
    p = re.sub(r"\$\{[^}]*\}|\{[^}]*\}|:\w+", "{}", str(p).split("?")[0])
    p = re.sub(r"\$\{?.*$", "", p)
    return p.rstrip("/")


def api_literals(text):
    """글(번들 · 소스) 속 「/api/…」 경로 글자들(두 마디 이상)."""
    return {q for q in (norm_api(m) for m in _API_LIT.findall(text)) if q.count("/") >= 2}


def git(repo, *a, inst=None, timeout=120):
    """제품 레포에 git 명령(설치 파일 git 토큰이 있으면 헤더로, 자격 창 · 터미널 질문은 끈다). 실패하면 None"""
    auth = git_header(inst or {}) if inst is not None else ""
    args = ["git", "-C", str(repo), "-c", "credential.helper=", "-c", "core.askPass="] + (["-c", f"http.extraheader={auth}"] if auth else []) + list(a)
    try:
        r = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                           env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"})
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout if r.returncode == 0 else None


def has_branch(repo, branch, inst=None, remote_ok=True):
    """그 레포에 그 가지가 있는가: 원격 추적 참조(origin/<가지>), 없으면 원격에 묻는다(remote_ok). 레포를 볼 수 없으면 None"""
    if not branch or not (Path(repo) / ".git").exists():
        return None
    if git(repo, "rev-parse", "--verify", "-q", f"refs/remotes/origin/{branch}^{{commit}}") is not None:
        return True
    if not remote_ok:
        return False
    out = git(repo, "ls-remote", "--heads", "origin", branch, inst=inst, timeout=60)
    return None if out is None else bool(out.strip())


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


def load_api_paths(folder):
    """코드에서 뽑은 계약 판(screens.json source=code)의 프론트 코드 전체 API(「메서드 경로」). 계약 판이거나 없으면 None"""
    try:
        d = json.loads((Path(folder) / "screens.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return [x.split(" ", 1)[1] for x in d.get("apiPaths") or []] if d.get("source") == "code" and d.get("apiPaths") else None


def api_of(screens, op, known, complete=True, paths=None):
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
        # 계약을 다 읽지 못한 판이면 없는 것이 아니라 못 읽은 것이다: 아는 경로로 읽는다.
        # 다만 그 판 프론트 코드 어디에서도 그 경로를 부르지 않으면(코드에서 뽑은 계약 판의 paths) 그 설치에 없는 원본이다
        # 같은 기능 묶음(경로 앞 네 마디, /api/<모듈>/<기능>)의 API 를 코드가 하나라도 부르면 없다고 보지 않는다(경로를 못 다 뽑았을 수 있다)
        family = "/".join(_segs(known)[:4])
        if not complete and paths is not None and not any(same_api(p, known) or "/".join(_segs(p)[:4]) == family for p in paths):
            return {"path": None, "from": "absent", "screen": None, "op": op}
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
    """제품 수집 계정. 환경 변수(OPS_INTEL_USER · OPS_INTEL_PASSWORD)가 먼저, 없으면 credentials.product 표지가 든 줄.
    한 줄에 계정이 여럿이면 credentials.productUser 로 고른다(그 값 바로 뒤의 값이 비밀번호). 고르지 않으면 줄의 마지막 두 값"""
    if os.environ.get("OPS_INTEL_USER") and os.environ.get("OPS_INTEL_PASSWORD"):
        return os.environ["OPS_INTEL_USER"], os.environ["OPS_INTEL_PASSWORD"]
    cred = inst.get("credentials") or {}
    marker = cred.get("product")
    toks = re.findall(r"`([^`]+)`", _line(inst, marker)) if marker else []
    user = cred.get("productUser")
    if user:
        i = toks.index(user) if user in toks else -1
        return (toks[i], toks[i + 1]) if 0 <= i < len(toks) - 1 else None
    return (toks[-2], toks[-1]) if len(toks) >= 2 else None


def git_header(inst):
    """제품 레포를 받을 때 쓰는 인증 헤더(값은 출력하지 않는다). 환경 변수 OPS_INTEL_GIT_TOKEN, 없으면 설치 파일 credentials.git 표지가 든 줄의
    토큰(백틱 안 16자 이상). 사용자 이름은 credentials.gitUser(기본 oauth2: GitLab 토큰). 없으면 빈 문자열(레포에 정해 둔 인증을 쓴다)"""
    import base64
    cred = inst.get("credentials") or {}
    tok = os.environ.get("OPS_INTEL_GIT_TOKEN", "")
    if not tok and cred.get("git"):
        tok = next((t for t in re.findall(r"`([^`]+)`", _line(inst, cred["git"])) if re.fullmatch(r"[A-Za-z0-9_.\-]{16,}", t)), "")
    if not tok:
        return ""
    return "AUTHORIZATION: basic " + base64.b64encode(f"{cred.get('gitUser') or 'oauth2'}:{tok}".encode()).decode()


def llm_env(inst):
    """판정 모델 설정(OPS_INTEL_LLM_URL · OPS_INTEL_LLM_MODEL · OPS_INTEL_LLM_KEY). 환경 변수가 먼저, 없으면 설치 파일 llm.url · llm.model 과
    credentials.llm 표지가 든 줄의 키(백틱 안 20자 이상). 찾은 값만 돌려준다(값은 출력하지 않는다)"""
    llm = inst.get("llm") or {}
    out = {"OPS_INTEL_LLM_URL": os.environ.get("OPS_INTEL_LLM_URL") or llm.get("url") or "",
           "OPS_INTEL_LLM_MODEL": os.environ.get("OPS_INTEL_LLM_MODEL") or llm.get("model") or "",
           "OPS_INTEL_LLM_KEY": os.environ.get("OPS_INTEL_LLM_KEY") or ""}
    marker = (inst.get("credentials") or {}).get("llm")
    if not out["OPS_INTEL_LLM_KEY"] and marker:
        out["OPS_INTEL_LLM_KEY"] = next((t for t in re.findall(r"`([^`]+)`", _line(inst, marker)) if re.fullmatch(r"[A-Za-z0-9_\-]{20,}", t)), "")
    return {k: v for k, v in out.items() if v}


def argocd_account(inst):
    if os.environ.get("OPS_INTEL_ARGOCD_USER") and os.environ.get("OPS_INTEL_ARGOCD_PASSWORD"):
        return os.environ["OPS_INTEL_ARGOCD_USER"], os.environ["OPS_INTEL_ARGOCD_PASSWORD"]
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
    """서버 접속 계정. 환경 변수 OPS_INTEL_SSH_<ROLE>_USER · OPS_INTEL_SSH_<ROLE>_PASSWORD(ROLE 은 JUMP · HOST)가 먼저,
    없으면 서버 접속 표의 그 줄: | **이름** `IP[:포트]` | `계정` / `비번` … |  (이름 표지는 credentials.<role>)."""
    env = f"OPS_INTEL_SSH_{role.upper()}_"
    if os.environ.get(env + "USER") and os.environ.get(env + "PASSWORD"):
        return os.environ[env + "USER"], os.environ[env + "PASSWORD"]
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
