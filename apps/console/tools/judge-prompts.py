# -*- coding: utf-8 -*-
"""배포된 에이전트마다 시스템 프롬프트가 조회 · 답변 범위를 제한하는지 판정 모델에게 묻고 <원본 폴더>/prompt-judge.json 에 둔다.

    python tools/judge-prompts.py <원본 폴더> [--install <설치 파일>] [--budget=초]

- 대상은 raw.json 의 배포된 에이전트다. 프롬프트 지문(sync-xgen 이 정의에 남긴 것)이 같은 판정이 있으면 다시 묻지 않는다.
- 판정이 없는 지문만 정의를 다시 읽어(수집과 같은 관리 API · 같은 세션, 로그인은 하지 않는다) 글을 꺼내 묻는다. 글은 파일에 남기지 않는다.
- 판정 모델은 설치 파일 llm 과 credentials.llm(install.llm_env). 판정하지 못한 에이전트는 그 에이전트만 까닭과 함께 남긴다.
"""
import json
import os
import sys
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install  # noqa: E402
import prompt_text  # noqa: E402

WORKERS = 4


def usable(v, model, qv):
    """저장한 판정을 그대로 쓸 수 있는가: 같은 질문 판 · 같은 모델. 지금 모델이 없으면 앞 판정을 쓴다"""
    return bool(v) and (model is None or (v.get("qv") == qv and v.get("model") == model))


def judge_all(deployed, defs, prev, read_text, make_chat, judge, *, qv, budget, stamp):
    """deployed: 배포된 에이전트 줄, defs: 정의(wid → prompt 지문), prev: 앞 판 파일, read_text(줄) → (상태, 글 | None).
    make_chat() → 판정 모델(없으면 None), judge(글, chat, deadline) → 판정. 돌려주는 것: 새 파일 내용"""
    t0 = time.perf_counter()
    end = t0 + budget
    probe = make_chat()
    model = str(getattr(probe, "model", "") or "") if probe is not None else None
    verdicts, agents = dict(prev.get("verdicts") or {}), {}
    stats = {"agents": len(deployed), "reused": 0, "fetched": 0, "calls": 0, "inputTokens": 0, "outputTokens": 0}
    todo = []
    for a in deployed:
        wid = a["workflow_id"]
        d = defs.get(wid)
        fp = (d or {}).get("prompt", False)
        if d is None:
            agents[wid] = {"unread": "에이전트 정의를 읽지 못했습니다."}
        elif fp is None:
            agents[wid] = {"unread": "에이전트 노드에 시스템 프롬프트 칸이 없습니다."}
        elif fp and usable(verdicts.get(fp["sha"]), model, qv):
            agents[wid] = {"sha": fp["sha"], **verdicts[fp["sha"]]}
            stats["reused"] += 1
        else:
            todo.append(a)
    if todo and probe is None:
        agents.update({a["workflow_id"]: {"unread": "판정 모델 설정이 없습니다."} for a in todo})
        todo = []

    def done(f):
        sha = jobs.pop(f)
        r = f.result()
        stats["calls"] += r.get("calls", 0)
        stats["inputTokens"] += (r.get("usage") or {}).get("input_tokens", 0)
        stats["outputTokens"] += (r.get("usage") or {}).get("output_tokens", 0)
        if r.get("verdict") is not None:
            verdicts[sha] = {"verdict": r["verdict"], "reason": r.get("reason") or "", "model": r.get("model") or "", "at": stamp(), "qv": qv}
        else:
            failed[sha] = r.get("error") or "판정하지 못했습니다."
        for wid in waiting.pop(sha):
            agents[wid] = {"sha": sha, **verdicts[sha]} if sha not in failed else {"unread": failed[sha]}

    def attach(wid, sha):
        """같은 지문을 이번 판에 판정했거나 판정하는 중이면 그 결과를 함께 쓴다"""
        if sha in failed:
            agents[wid] = {"unread": failed[sha]}
            return True
        if sha in waiting:
            waiting[sha].append(wid)
        elif usable(verdicts.get(sha), model, qv):
            agents[wid] = {"sha": sha, **verdicts[sha]}
        else:
            return False
        stats["reused"] += 1
        return True

    jobs, waiting, failed, stopped = {}, {}, {}, ""
    with ThreadPoolExecutor(WORKERS) as pool:
        for a in todo:
            wid = a["workflow_id"]
            known = ((defs.get(wid) or {}).get("prompt") or {}).get("sha")
            if known and attach(wid, known):
                continue
            if stopped or time.perf_counter() >= end:
                agents[wid] = {"unread": stopped or "이번 주기의 판정 시간 안에 판정하지 못했습니다."}
                continue
            st, text = read_text(a)
            stats["fetched"] += 1
            if st in (401, 403):
                stopped = "세션이 만료되어 에이전트 정의를 읽지 못했습니다."
                agents[wid] = {"unread": stopped}
                continue
            if text is None:
                agents[wid] = {"unread": "에이전트 정의를 읽지 못했습니다." if st != 200 else "에이전트 노드에 시스템 프롬프트 칸이 없습니다."}
                continue
            sha = prompt_text.fingerprint(text)["sha"]
            if attach(wid, sha):
                continue
            waiting[sha] = [wid]
            jobs[pool.submit(judge, text, make_chat(), end)] = sha
            for f in [f for f in list(jobs) if f.done()]:
                done(f)
        while jobs:
            for f in wait(list(jobs), return_when=FIRST_COMPLETED).done:
                done(f)
    # 지금 어느 정의에도 없는 지문의 판정은 버린다
    live = {(d.get("prompt") or {}).get("sha") for d in defs.values() if isinstance(d, dict)} | {x.get("sha") for x in agents.values()}
    verdicts = {k: v for k, v in verdicts.items() if k in live}
    return {"at": stamp(), "model": model, "qv": qv, "verdicts": verdicts, "agents": agents,
            "stats": {**stats, "seconds": round(time.perf_counter() - t0, 1)}}


def main():
    raw_dir = Path(install.args()[0])
    inst = install.load()
    budget = next((float(a.split("=", 1)[1]) for a in sys.argv if a.startswith("--budget=")), 240.0)
    raw = json.loads((raw_dir / "raw.json").read_text(encoding="utf-8"))
    out = raw_dir / "prompt-judge.json"
    try:
        prev = json.loads(out.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    # 패키지는 모듈을 읽을 때 환경 변수로 모델 설정을 정한다: 환경을 정한 뒤에 읽는다
    os.environ.update(install.llm_env(inst))
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server"))
    from xgen_operations_intelligence_server import agent, prompt_scope
    from playwright.sync_api import sync_playwright

    deployed = [a for a in ((raw.get("data") or {}).get("agents") or {}).get("workflows") or []
                if a.get("workflow_id") and a.get("deployment_stage") == "deployed"]
    defs = (raw.get("data") or {}).get("definitions") or {}
    tpl = ((raw.get("sources") or {}).get("definitions") or {}).get("path")
    login = inst.get("login") or {}
    kind = login.get("kind", "browser-form")
    state = Path(login["session"]) if kind == "session" else raw_dir / "session.json"
    try:
        bearer = os.environ.get("OPS_INTEL_TOKEN") if kind == "token" else json.loads((raw_dir / "session-bearer.json").read_text(encoding="utf-8")).get("token")
    except (OSError, ValueError):
        bearer = None
    use_bearer = kind == "token" or (raw.get("auth") or {}).get("mode") == "bearer"
    pace = install.pacer(inst)

    with sync_playwright() as p:
        rc = p.request.new_context(storage_state=str(state) if state.is_file() else None)

        def read_text(a):
            if not tpl:
                return None, None
            vals = iter([a["workflow_id"]])
            path = "/".join(str(next(vals, s)) if install._PARAM.match(s) else s for s in tpl.split("/"))
            url = f"{raw['base']}{path}?user_id={a.get('user_id') or ''}"
            hdr = {"Accept": "application/json"}
            try:
                pace()
                r = rc.get(url, headers={**hdr, "Authorization": f"Bearer {bearer}"} if use_bearer and bearer else hdr, timeout=30000, fail_on_status_code=False)
                if r.status in (401, 403) and not use_bearer and bearer:
                    pace()
                    r = rc.get(url, headers={**hdr, "Authorization": f"Bearer {bearer}"}, timeout=30000, fail_on_status_code=False)
                if r.status != 200:
                    return r.status, None
                return 200, prompt_text.system_prompt(r.json().get("content") or {})
            except Exception:  # noqa: BLE001  연결 실패 · 시간 초과 · JSON 아님은 그 에이전트만 못 읽은 것이다
                return 0, None

        res = judge_all(deployed, defs, prev, read_text, agent.default_chat,
                        lambda text, chat, end: prompt_scope.judge(text, chat=chat, deadline=end),
                        qv=prompt_scope.QUESTION_VERSION, budget=budget, stamp=lambda: install.stamp(inst))
        rc.dispose()
    tmp = out.with_suffix(".tmp")
    tmp.write_bytes(json.dumps(res, ensure_ascii=False, indent=1).encode("utf-8"))
    tmp.replace(out)
    n = {}
    for x in res["agents"].values():
        k = x.get("verdict") or "unread"
        n[k] = n.get(k, 0) + 1
    print(f"프롬프트 판정: 배포 {len(deployed)} · {n} · 모델 {res['model'] or '없음'} · {res['stats']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
