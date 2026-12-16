# -*- coding: utf-8 -*-
"""한 설치의 실시간 반영 한 바퀴: 읽기 → 옮기기 → 검색 그래프 → 올리기. 작업 스케줄러 · cron 이 주기마다(예: 10분) 부른다.

    OPS_INTEL_HOME=<설치 폴더> [OPS_INTEL_INSTALL=<설치 파일>] python tools/cycle.py

한 바퀴:
  수집     tools/sync-xgen.py(관리 API GET)
  인프라   tools/sync-infra.py 를 한 시간에 한 번(길은 설치 파일 infra: kubectl · ssh · argocd). 못 읽으면 앞 판
  번들     tools/scan-served.py: 설치가 서빙하는 프론트 번들의 API 경로(번들이 바뀌었을 때만 받는다)
  가지     tools/branches.py: 저장소마다 가지(설치 파일 → 이미지 → 번들 지문 → 모름). 아래 단계는 모두 이것만 쓴다
  레포     가지를 아는 제품 레포를 한 시간에 한 번 받는다(원격 참조만)
  화면     프론트 가지의 커밋이 바뀌었을 때만 tools/scan-screens.mjs(가지를 모르면 앞 판 그대로, 다른 가지로 채우지 않는다)
  묶음     workflow 가지의 커밋이 바뀌었을 때만 tools/scan-kinds.py
  사실 확인 제품 사실의 근거 줄이 설치 가지에서 그대로인가(tools/scan-facts.mjs, 저장소가 바뀌었을 때만)
  오류 출처 오류 로그의 함수를 설치 가지에서 정의한 제품 저장소(tools/scan-errors.py, 바뀌었을 때만)
  옮기기   tools/build-live.mjs → public/data/live.json · live-meta.json(판이 같으면 live.json 은 그대로)
  검색     판이 바뀌었으면 tools/export-search.mjs → .live-raw/search-graph.json(대화 서버가 읽는다)
  올리기   설치 파일 publish: dir 이 있으면 그 폴더 data/ 에 공개 데이터를 끼우고, command 가 있으면 판이 바뀌었거나
           every 초(기본 1800)가 지났을 때 그 명령을 설치 폴더에서 돌린다(사이트에 올리는 일은 설치마다 다르다)

설치 파일에서 읽는 것: repos(제품 레포 모음 폴더, 없으면 레포 · 화면 · 묶음 단계를 건너뛴다), publish, credentials.git(레포 받기 토큰 줄 표지).
로그: <설치 폴더>/.live-raw/cycle.log(단계별 걸린 초를 끝에 붙인다). 한 단계가 걸려도 주기가 멈추지 않게 단계마다 시간 제한을 둔다.
"""
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import branches
import install

CONSOLE = Path(__file__).resolve().parent.parent
TOOLS = CONSOLE / "tools"
HOME = install.home()
INSTALL = install.load()
RAW = HOME / ".live-raw"
STATE = RAW / "cycle-state.json"
LOG = RAW / "cycle.log"
PUB = HOME / "public" / "data"
NODE = shutil.which("node") or "node"
RAW.mkdir(parents=True, exist_ok=True)
if sys.stdout:
    sys.stdout.reconfigure(encoding="utf-8")
# 콘솔 도구가 이 설치를 읽고 쓰게 한다(설치 폴더 · 설치 파일)
ENV = {**os.environ, "OPS_INTEL_HOME": str(HOME), "OPS_INTEL_INSTALL": str(install.path()), "PYTHONIOENCODING": "utf-8"}
# XGEN 제품 레포 이름(제품이 정한 이름이라 설치마다 같다). 관리 화면 목록은 프론트 레포의 화면 계약, 도구 묶음 정의는 workflow 레포에서 읽는다
FRONT_REPO, WORKFLOW_REPO = "xgen-frontend", "xgen-workflow"
STEPS = []


def log(msg):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    if sys.stdout:
        print(line)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def run(args, timeout=None, **kw):
    """하위 명령. timeout 을 넘기면 그 프로세스 트리를 끊고 124 로 돌려준다(한 단계가 걸리면 주기 전체가 멈춘다)."""
    kw.setdefault("env", ENV)
    win = os.name == "nt"
    p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace",
                         creationflags=0x08000000 if win else 0, start_new_session=not win, **kw)
    try:
        out, err = p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        if win:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True, creationflags=0x08000000)
        else:
            os.killpg(p.pid, signal.SIGKILL)
        out, err = p.communicate()
        return subprocess.CompletedProcess(args, 124, out or "", (err or "") + f" 시간 제한 {timeout}초를 넘겨 끊음")
    return subprocess.CompletedProcess(args, p.returncode, out, err)


def timed(name, fn, *a, **kw):
    t = time.time()
    try:
        return fn(*a, **kw)
    finally:
        STEPS.append(f"{name} {time.time() - t:.0f}")


def tail(r, n=1):
    return " ".join((r.stdout or r.stderr or "").strip().splitlines()[-n:])


def masked(text):
    return re.sub(r"//[^@/\s]+@", "//***@", text or "")


def infra():
    try:
        return json.loads((RAW / "infra.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def branch_of(repo):
    """그 저장소의 (가지, 어디서 알았나). tools/branches.py 가 정한 것만(모르면 (None, None))."""
    return branches.branch_of(RAW, repo)


def wanted_repos():
    """받을 제품 레포: 가지를 정한 저장소, 화면 · 묶음 저장소, 사실 확인이 근거로 쓰는 저장소(앞 판 facts.json)."""
    try:
        d = json.loads((RAW / "branches.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        d = {}
    try:
        facts = list((json.loads((RAW / "facts.json").read_text(encoding="utf-8")).get("heads") or {}).keys())
    except (OSError, ValueError):
        facts = []
    return list(dict.fromkeys([*(d.get("repos") or {}).keys(), FRONT_REPO, WORKFLOW_REPO, *facts]))


def git_fetch(repo, remote, branch):
    """원격 참조만 받는다. 설치 파일의 git 토큰이 있으면 헤더로(자격 창 · 터미널 질문은 끈다). 받은 뒤 git 이 붙여 돌리는
    자동 정리(gc · maintenance)는 하지 않는다: 큰 레포에서 몇 분씩 걸려 받기가 시간 제한에 걸린다."""
    auth = install.git_header(INSTALL)
    # 받을 가지를 원격 추적 가지로 명시한다: 레포의 fetch 설정이 다른 가지만 받게 돼 있으면(단일 가지로 받은 레포)
    # 「fetch origin develop」 은 FETCH_HEAD 만 바꾸고 origin/develop 은 그대로 낡는다(12-02 샌드박스 레포가 9월에 멈춰 있었다)
    refspec = f"+refs/heads/{branch}:refs/remotes/{remote}/{branch}"
    args = ["git", "-C", str(repo), "-c", "credential.helper=", "-c", "core.askPass="] + (["-c", f"http.extraheader={auth}"] if auth else []) \
        + ["fetch", "-q", "--no-auto-maintenance", remote, refspec]
    return run(args, timeout=300, env={**ENV, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"})


def fetch_repos():
    """가지를 아는 레포를 한 시간에 한 번 받는다. 인증이 거부된 레포만 하루 쉰다(같은 거부를 되풀이하지 않게)."""
    base = install.repos(INSTALL)
    if not base:
        return
    state_f = RAW / "repo-fetch.json"
    try:
        failed = json.loads(state_f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        failed = {}
    for repo in wanted_repos():
        branch = branch_of(repo)[0]
        git_dir = base / repo / ".git"
        if not branch:
            continue
        if not git_dir.exists() or time.time() - failed.get(repo, 0) < 86400:
            continue
        fetched = git_dir / "FETCH_HEAD"
        if fetched.exists() and time.time() - fetched.stat().st_mtime < 3600:
            continue
        f = git_fetch(base / repo, "origin", branch)
        denied = f.returncode != 0 and re.search(r"Authentication failed|access denied|HTTP Basic|\b40[13]\b", f.stderr or "", re.I)
        if denied:
            failed[repo] = time.time()
        if f.returncode != 0:
            log(f"제품 레포 {repo}: origin/{branch} 받기 실패{' · 하루 쉼' if denied else ''} · 아는 참조로 {masked(f.stderr.strip())[-100:]}")
        else:
            failed.pop(repo, None)
    state_f.write_text(json.dumps(failed), encoding="utf-8")


def sync_infra():
    """인프라는 천천히 바뀐다: 1시간에 한 번만 다시 읽고, 읽지 못하면 앞 판(infra.json)을 그대로 쓴다.
    읽지 못하면 6시간 쉰다(ssh 길에서 실패하는 로그인을 주기마다 되풀이해 서버 계정이 잠기지 않게). 바로 다시 읽으려면 infra-wait.json 을 지운다."""
    cur = RAW / "infra.json"
    if cur.exists() and time.time() - cur.stat().st_mtime < 3600:
        return
    wait = RAW / "infra-wait.json"
    try:
        if time.time() < json.loads(wait.read_text(encoding="utf-8")).get("until", 0):
            return
    except (OSError, ValueError):
        pass
    tmp = RAW / "infra-next"
    new = {}
    r = run([sys.executable, str(TOOLS / "sync-infra.py"), str(tmp)], timeout=900)
    nxt = tmp / "infra.json"
    try:
        new = json.loads(nxt.read_text(encoding="utf-8"))
        ok = r.returncode == 0 and len(new.get("workloads") or []) > 0
        # 새 판이 호스트(서버 · GPU)를 못 읽었는데 앞 판에는 있으면 바꾸지 않는다(제품 길이 막힌 판으로 서버 · GPU · 모델 서빙이 사라지지 않게)
        if ok and not new.get("hosts") and infra().get("hosts"):
            ok = False
            log("infra: 새 판에 호스트가 없어 앞 판을 그대로 씀")
    except (OSError, ValueError):
        ok = False
    if ok:
        shutil.copyfile(nxt, cur)
        wait.unlink(missing_ok=True)
    else:
        why = "; ".join(f"{k} {v.get('why')}" for k, v in ((new.get("meta") or {}).get("routes") or {}).items() if not v.get("ok") and v.get("why"))
        wait.write_text(json.dumps({"until": time.time() + 6 * 3600, "why": why}, ensure_ascii=False), encoding="utf-8")
        log(f"infra 읽기 실패 · 앞 판 유지 · 6시간 뒤 다시 {why[:240]} {r.stderr.strip()[-160:]}")
    shutil.rmtree(tmp, ignore_errors=True)


def repo_dir(env_name, name):
    base = install.repos(INSTALL)
    return Path(os.environ[env_name]) if os.environ.get(env_name) else base / name if base else None


def sync_screens():
    """프론트 가지의 커밋이 바뀌었을 때만 화면 목록(.live-raw/screens.json)을 다시 만든다. 가지는 환경 변수(OPS_INTEL_FRONTEND_REF), 아니면
    tools/branches.py 가 정한 것. 가지를 모르거나 레포가 없으면 앞 판을 그대로 쓴다(다른 가지의 화면 계약으로 채우지 않는다)."""
    front = repo_dir("OPS_INTEL_FRONTEND", FRONT_REPO)
    if not front or not (front / ".git").exists():
        return
    branch, known = branch_of(FRONT_REPO)
    env_ref = os.environ.get("OPS_INTEL_FRONTEND_REF")
    if not env_ref and not branch:
        log("화면 목록: 프론트 가지를 모름(설치 파일 · 이미지 · 번들 지문 모두 없음) · 앞 판 그대로")
        return
    cur = RAW / "screens.json"
    try:
        prev = json.loads(cur.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    fetched = front / ".git" / "FETCH_HEAD"
    remote, _, br = (env_ref or f"origin/{branch}").partition("/")
    if not fetched.exists() or time.time() - fetched.stat().st_mtime > 3600 or prev.get("label") != f"{remote}/{br}":
        f = git_fetch(front, remote, br)
        if f.returncode != 0:
            log(f"화면 목록: {remote}/{br} 받기 실패 · 아는 참조로 {masked(f.stderr.strip())[-160:]}")
    # 읽을 판: 환경 변수, 아니면 배포 판(배포 판 상한 시각 전의 가지 마지막 커밋), 그것도 모르면 가지 끝
    ref, origin = (env_ref, "환경 변수") if env_ref else branches.deployed_ref(RAW, FRONT_REPO, front)
    head = run(["git", "-C", str(front), "rev-parse", "--verify", "-q", ref]).stdout.strip()
    if not head:
        # 정한 가지가 레포에 없으면 앞 판 그대로 둔다(다른 가지로 바꿔 읽지 않는다)
        log(f"화면 목록: {ref}({origin}) 가 프론트 레포에 없음 · 앞 판 그대로")
        return
    # 옛 기록에 화면별 설정 키(keysRead)가 없으면 같은 판이어도 한 번 다시 읽는다(설정마다 보이는 화면을 가를 때 쓴다)
    if head and prev.get("head") == head and prev.get("ref") == ref and "places" in prev and prev.get("keysRead"):
        return
    r = run([NODE, str(TOOLS / "scan-screens.mjs"), str(front), ref, str(cur), origin, f"{remote}/{br}"], timeout=600, cwd=str(CONSOLE))
    log(f"화면 목록 {'다시 읽음' if r.returncode == 0 else '실패 · 앞 판 유지'} {tail(r)}")
    return r.returncode == 0


def sync_kinds():
    """그 설치가 돌리는 workflow 가지의 도구 묶음 정의(.live-raw/kinds.json)를 가지 · 커밋이 바뀌었을 때만 다시 읽는다.
    가지를 모르거나 레포가 없으면 앞 판을 그대로 쓴다(어댑터는 앞 판도 없으면 제품 사실 표를 판을 확인한 경우에만 쓴다)."""
    wf = repo_dir("OPS_INTEL_WORKFLOW_REPO", WORKFLOW_REPO)
    branch, known = branch_of(WORKFLOW_REPO)
    if not wf or not (wf / ".git").exists() or not branch:
        return
    ref, known = branches.deployed_ref(RAW, WORKFLOW_REPO, wf)
    cur = RAW / "kinds.json"
    try:
        prev = json.loads(cur.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    head = run(["git", "-C", str(wf), "rev-parse", "--verify", "-q", ref]).stdout.strip()
    if not head or (prev.get("ref") == ref and str(prev.get("head", "")) and head.startswith(str(prev.get("head")))):
        return
    r = run([sys.executable, str(TOOLS / "scan-kinds.py"), str(wf), ref, str(cur), known], timeout=600)
    log(f"묶음 정의 {'다시 읽음' if r.returncode == 0 else '실패 · 앞 판 유지'} {tail(r)}")


def publish(changed):
    """설치 파일 publish 대로 올린다: dir 에 공개 데이터를 끼우고(판 정보는 데이터 뒤에), command 는 판이 바뀌었거나 every 초가 지났을 때만.
    돌려주는 값: (올렸나, 결과 한 줄). 올릴 것이 없으면 (None, 까닭)"""
    if os.environ.get("OPS_INTEL_NO_PUBLISH"):
        return None, "올리지 않음(진단 실행)"
    pub = INSTALL.get("publish") or {}
    if pub.get("dir"):
        data = (HOME / pub["dir"]) / "data"
        data.mkdir(parents=True, exist_ok=True)
        for name in ("live.json", "live-meta.json"):
            if (PUB / name).exists():
                shutil.copyfile(PUB / name, data / name)
    if not pub.get("command"):
        return None, "올리는 명령 없음(publish.command)"
    st = json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {}
    if not changed and time.time() - st.get("deployed", 0) <= int(pub.get("every") or 1800):
        return None, "그대로 · 올리지 않음"
    cmd = [sys.executable if c == "python" else c for c in pub["command"]]
    r = run(cmd, timeout=int(pub.get("timeout") or 600), cwd=str(HOME))
    if r.returncode == 0:
        st["deployed"] = time.time()
        STATE.write_text(json.dumps(st), encoding="utf-8")
    return r.returncode == 0, " | ".join((r.stdout + r.stderr).strip().splitlines()[-3:])


def main():
    r = timed("수집", run, [sys.executable, str(TOOLS / "sync-xgen.py"), str(RAW)], 900)
    if r.returncode != 0:
        log(f"sync 실패 {r.stderr.strip()[-200:]} | 초: {' · '.join(STEPS)}")
        return 1
    timed("인프라", sync_infra)
    # 서빙 번들 · 가지: 아래 단계(레포 · 화면 · 묶음 · 사실 · 오류)가 쓰는 저장소 가지를 한 곳에서 정한다
    b = timed("번들", run, [sys.executable, str(TOOLS / "scan-served.py"), str(RAW)], 300)
    if b.returncode != 0:
        log(f"서빙 번들 실패 · 앞 판 유지 {(b.stderr or b.stdout).strip()[-160:]}")
    g = timed("가지", run, [sys.executable, str(TOOLS / "branches.py"), str(RAW)], 900)
    if g.returncode != 0:
        log(f"가지 판정 실패 · 앞 판 유지 {(g.stderr or g.stdout).strip()[-160:]}")
    timed("레포", fetch_repos)
    rescanned = timed("화면", sync_screens)
    # 이번 바퀴에 화면 계약을 새로 읽었고 앞의 수집이 계약 없이 읽은 원본이 있으면(처음 붙인 설치 · 가지가 바뀐 설치) 새 계약으로 한 번 더 읽는다
    try:
        unread_contract = any(w.get("from") == "contract-unread" for w in (json.loads((RAW / "raw.json").read_text(encoding="utf-8")).get("sources") or {}).values())
    except (OSError, ValueError):
        unread_contract = False
    if rescanned and unread_contract:
        r = timed("수집 다시", run, [sys.executable, str(TOOLS / "sync-xgen.py"), str(RAW)], 900)
        if r.returncode != 0:
            log(f"새 계약으로 다시 수집 실패 · 앞 수집 유지 {r.stderr.strip()[-160:]}")
    timed("묶음", sync_kinds)
    # 제품 사실 확인: 사실의 근거 줄이 설치 가지에서 그대로인가(저장소 머리가 그대로면 다시 보지 않는다)
    f = timed("사실 확인", run, [NODE, str(TOOLS / "scan-facts.mjs"), str(RAW)], 600, cwd=str(CONSOLE))
    if f.returncode != 0:
        log(f"사실 확인 실패 · 앞 판 유지 {(f.stderr or f.stdout).strip()[-160:]}")
    # 오류 출처: 오류 로그의 함수 → 설치 가지에서 그 함수를 정의한 제품 저장소(저장소 커밋 · 함수가 그대로면 다시 찾지 않는다)
    e = timed("오류 출처", run, [sys.executable, str(TOOLS / "scan-errors.py"), str(RAW)], 600)
    if e.returncode != 0:
        log(f"오류 출처 실패 · 앞 판 유지 {e.stderr.strip()[-160:]}")
    # 배포된 에이전트의 시스템 프롬프트를 판정 모델이 읽고 조회 · 답변 범위 제한을 판정한다(프롬프트가 바뀐 에이전트만 다시 묻는다)
    j = timed("프롬프트 판정", run, [sys.executable, str(TOOLS / "judge-prompts.py"), str(RAW), "--budget=240"], 300)
    if j.returncode != 0:
        log(f"프롬프트 판정 실패 · 앞 판 유지 {(j.stderr or j.stdout).strip()[-160:]}")
    r = timed("옮기기", run, [NODE, str(TOOLS / "build-live.mjs"), str(RAW / "raw.json")], 900, cwd=str(CONSOLE))
    out = r.stdout.strip().splitlines()
    if r.returncode not in (0, 3):
        log(f"build-live 멈춤({r.returncode}) {' | '.join(out[-2:])} {r.stderr.strip()[-200:]} | 초: {' · '.join(STEPS)}")
        return 1
    changed = r.returncode == 0
    # 대화 서버의 검색 그래프(서버가 바뀐 파일을 다음 요청에서 다시 색인한다). 실패해도 주기는 계속한다
    if changed or not (RAW / "search-graph.json").exists():
        e = timed("검색 그래프", run, [NODE, str(TOOLS / "export-search.mjs"), str(RAW / "search-graph.json")], 600, cwd=str(CONSOLE))
        if e.returncode != 0:
            log(f"search-graph 실패 {(e.stderr or e.stdout).strip()[-160:]}")
    ok, how = timed("올림", publish, changed)
    head = "바뀜" if changed else "확인 시각만" if ok is not None else "그대로"
    log(f"{head}{'' if ok is None else ' · 올림 ' + ('ok' if ok else 'FAIL')} | {' / '.join(out) if ok is not None or changed else (out[0] if out else '')} | {how} | 초: {' · '.join(STEPS)}")
    return 0 if ok is not False else 1


if __name__ == "__main__":
    sys.exit(main())
