# -*- coding: utf-8 -*-
"""설치가 돌리는 제품 가지를 한 곳에서 정한다: 저장소마다 가지와 어디서 알았는지.

    python tools/branches.py <원본 폴더>     → <원본 폴더>/branches.json

주기의 다른 단계(레포 받기 · 화면 목록 · 묶음 정의 · 사실 확인 · 오류 출처)와 어댑터가 모두 이 파일만 읽는다.
정하는 순서(앞에서 정해진 저장소는 뒤에서 바꾸지 않는다):
  1. 설치 파일   branches {저장소: 가지} · branch(모든 저장소)
  2. 이미지      인프라 원본(ArgoCD 앱 · 워크로드 컨테이너)의 이미지에서 후보를 낸다. 경로 마디(<레지스트리>/<제품>/<가지>/<저장소>:<태그>)와
                 태그(<가지>-<아키텍처>, 폐쇄망 경로 <레지스트리>/<제품>/<저장소>:<가지>-<아키텍처>). 그 저장소에 실제로 있는 가지만 쓴다
                 (원격 추적 참조, 없으면 원격에 묻는다). 저장소를 볼 수 없으면 경로 마디가 셋 이상인 경로의 마디만 쓴다
  3. 번들 지문   서빙 중인 프론트 번들의 API 경로(served.json, tools/scan-served.py)가 가장 잘 맞는 프론트 가지.
                 위에서 정하지 못한 저장소의 기본값이 된다(제품은 사이트마다 한 가지로 저장소 전체를 빌드한다)
  4. 모름        가지가 없는 저장소는 레포 · 사실 · 오류 출처 단계가 읽지 않는다(develop 같은 기본값으로 채우지 않는다)
번들이 있으면 정한 프론트 가지가 번들과 맞는지도 남긴다(check): 이미지가 말하는 가지와 실제 서빙하는 코드가 다르면 보이게.
"""
import hashlib
import json
import re
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install  # noqa: E402

if sys.stdout:
    sys.stdout.reconfigure(encoding="utf-8")
FRONT_REPO = "xgen-frontend"
ARCH = re.compile(r"[-_.](amd64|arm64|x86_64|aarch64|x64)$", re.I)
# 지문에서 코드 API 를 읽지 않는 파일(문서 · 시험)
CODE_SPEC = [".", ":!*.md", ":!**/docs/**", ":!**/*.test.*", ":!**/*.spec.*", ":!**/e2e/**", ":!**/__tests__/**"]


def images(infra, namespaces=()):
    """설치의 제품 이미지. 설치 파일에 제품 네임스페이스가 있으면 그 네임스페이스의 워크로드 · 그곳에 배포하는 ArgoCD 앱만 본다
    (한 클러스터에 설치가 여럿이면 다른 설치의 이미지가 섞인다)"""
    ns = set(namespaces)
    out = []
    for app in infra.get("argocd") or []:
        if not ns or app.get("destinationNamespace") in ns:
            out += [str(x) for x in app.get("images") or []]
    for w in infra.get("workloads") or []:
        if not ns or w.get("namespace") in ns:
            out += [str(c.get("image")) for c in w.get("containers") or [] if c.get("image")]
    return list(dict.fromkeys(out))


def candidates(img):
    """이미지 하나 → (저장소, [가지 후보], 경로 마디로 정해진 후보). 다이제스트 · 레지스트리는 뺀다."""
    name = img.split("@")[0]
    head, _, tag = name.rpartition(":") if ":" in name.rsplit("/", 1)[-1] else (name, "", "")
    segs = head.split("/")
    path = segs[1:] if len(segs) > 1 and ("." in segs[0] or ":" in segs[0] or segs[0] == "localhost") else segs
    if not path:
        return None, [], None
    repo = path[-1]
    out, by_path = [], None
    if len(path) >= 3:
        by_path = path[-2]
        out.append(by_path)
    t = ARCH.sub("", tag)
    # 태그의 앞부분들(「site-dev-20261125」 → site-dev-20261125, site-dev, site): 실제 가지인 것만 남는다
    parts = t.split("-")
    out += ["-".join(parts[:i]) for i in range(len(parts), 0, -1) if t and t not in ("latest",)]
    return repo, [c for c in dict.fromkeys(out) if c and c != "latest"], by_path


def code_apis(front, ref, cache):
    sha = (install.git(front, "rev-parse", "--verify", "-q", f"{ref}^{{commit}}") or "").strip()
    if not sha:
        return None
    if sha not in cache:
        out = install.git(front, "grep", "-h", "-o", "-E", r"""["'`]/api/[A-Za-z0-9_./${}:-]+""", sha, "--", *CODE_SPEC, timeout=300)
        cache[sha] = sorted(install.api_literals(out or ""))
    return set(cache[sha])


def fingerprint(front, served, inst, cache):
    """번들 API 가 가장 잘 맞는 프론트 가지. 점수 = 번들 API 가운데 그 가지 코드에 있는 몫. 거의 같은(0.5% 안) 가지끼리는
    코드 API 가 적은 쪽(번들에 더 꼭 맞는 쪽, 위 가지를 품은 아래 가지가 아니라)을 고른다. 위 후보 셋은 원격에서 새로 받아 다시 잰다"""
    names = [x.strip() for x in (install.git(front, "for-each-ref", "--format=%(refname:strip=3)", "refs/remotes/origin") or "").splitlines()]
    names = [n for n in names if n and "/" not in n and n != "HEAD"]

    def score(names):
        out = []
        for n in names:
            code = code_apis(front, f"refs/remotes/origin/{n}", cache)
            if code:
                out.append((len(served & code) / len(served), -len(code), n))
        return sorted(out, reverse=True)

    first = score(names)
    for _, _, n in first[:3]:
        install.git(front, "fetch", "-q", "--no-auto-maintenance", "origin", f"+refs/heads/{n}:refs/remotes/origin/{n}", inst=inst, timeout=600)
    again = score([n for _, _, n in first[:3]])
    if not again:
        return None
    top = again[0][0]
    pick = sorted([x for x in again if top - x[0] <= 0.005], key=lambda x: x[1], reverse=True)[0]
    return {"branch": pick[2], "score": round(pick[0], 3), "codeApis": -pick[1], "others": [[n, round(s, 3)] for s, _, n in again if n != pick[2]]}


def rollouts(infra, namespaces=()):
    """제품 네임스페이스 워크로드의 이미지마다 그 파드가 가장 먼저 뜬 시각. 지금 도는 판은 이 시각 전에 합쳐진 커밋이다
    (이미지 태그가 latest 꼴이라 태그로는 커밋을 모른다)"""
    out = {}
    for w in infra.get("workloads") or []:
        if namespaces and w.get("namespace") not in namespaces:
            continue
        starts = [p["startedAt"] for p in w.get("pods") or [] if p.get("startedAt")]
        if not starts:
            continue
        t = min(starts, key=when)
        for c in w.get("containers") or []:
            if c.get("image") and (c["image"] not in out or when(t) < when(out[c["image"]])):
                out[c["image"]] = t
    return out


def when(iso):
    return datetime.fromisoformat(str(iso).replace("Z", "+00:00"))


def main():
    inst = install.load()
    raw = Path(install.args()[0]) if install.args() else install.home() / ".live-raw"
    base = install.repos(inst)
    try:
        infra = json.loads((raw / "infra.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        infra = {}
    try:
        served_doc = json.loads((raw / "served.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        served_doc = {}
    served = set(served_doc.get("apis") or [])
    out_f = raw / "branches.json"
    try:
        prev = json.loads(out_f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    product_ns = [v for k, v in (inst.get("namespaces") or {}).items() if k == "product" and v]
    imgs = images(infra, product_ns)
    roll = rollouts(infra, product_ns)
    sig = hashlib.sha1(json.dumps([inst.get("branch"), inst.get("branches"), imgs, sorted(served), sorted(roll.items()), served_doc.get("since")]).encode()).hexdigest()[:16]
    # 이미지 · 번들 · 설치 파일이 그대로고 한 시간이 안 됐으면 다시 정하지 않는다(가지 이름은 원격에서 사라질 수 있어 한 시간마다 확인)
    if prev.get("sig") == sig and time.time() - prev.get("checked", 0) < 3600:
        print(f"가지 그대로 · {summary(prev)}")
        return 0
    repos = {}
    for r, b in (inst.get("branches") or {}).items():
        repos[r] = {"branch": b, "from": "설치 파일"}
    if inst.get("branch"):
        default = {"branch": inst["branch"], "from": "설치 파일"}
    else:
        default = None
    unsure = {}
    for img in imgs:
        repo, cands, by_path = candidates(img)
        if not repo or repo in repos or not cands:
            continue
        repo_dir = base / repo if base else None
        if base and not (repo_dir / ".git").exists():
            continue  # 저장소 모음에 없는 이미지(모니터링 · 데이터 서비스 등)는 제품 저장소가 아니다
        if repo_dir and (repo_dir / ".git").exists():
            hit = next((c for c in cands if install.has_branch(repo_dir, c, inst)), None)
            if hit:
                repos[repo] = {"branch": hit, "from": "이미지 경로" if hit == by_path else "이미지 태그"}
            else:
                unsure[repo] = cands
        elif by_path:
            # 저장소를 볼 수 없으면 확인 없이 경로 마디(제품/가지/저장소 꼴)만 쓴다
            repos[repo] = {"branch": by_path, "from": "이미지 경로(확인 못 함)"}
        else:
            unsure[repo] = cands
    fp, cache_f = None, raw / "fingerprint-cache.json"
    front = base / FRONT_REPO if base else None
    if served and front and (front / ".git").exists():
        try:
            cache = json.loads(cache_f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            cache = {}
        fp = fingerprint(front, served, inst, cache)
        cache_f.write_text(json.dumps(cache), encoding="utf-8")
        # 정한 프론트 가지가 번들과 얼마나 맞나(이미지 · 설치 파일이 말하는 가지와 실제 서빙하는 코드가 다르면 보이게)
        chosen = (repos.get(FRONT_REPO) or default or {}).get("branch")
        if fp and chosen and chosen != fp["branch"]:
            code = code_apis(front, f"refs/remotes/origin/{chosen}", cache)
            fp["chosen"] = {"branch": chosen, "score": round(len(served & code) / len(served), 3) if code else None}
    if not default and fp:
        default = {"branch": fp["branch"], "from": "번들 지문"}
    # 배포 판 상한: 그 저장소 이미지의 파드가 뜬 시각(그 전에 합쳐진 커밋만 돌 수 있다). 가지 끝에는 아직 배포 안 된 커밋이 있을 수 있다
    infra_at = infra.get("readAt")
    for img, t in roll.items():
        repo = candidates(img)[0]
        e = repos.get(repo)
        if e and (not e.get("before") or when(t) < when(e["before"])):
            e["before"], e["beforeFrom"] = t, f"파드 시작(인프라 {infra_at})"
    # 프론트: 인프라를 읽은 뒤에 서빙 번들이 바뀌었으면 그 바뀐 것을 처음 본 시각이 상한이다(인프라를 못 읽는 동안에도 재배포를 따라간다)
    since = served_doc.get("since")
    if since and (not infra_at or when(since) > when(infra_at)):
        e = repos.get(FRONT_REPO) or (dict(default) if default else None)
        if e:
            e["before"], e["beforeFrom"] = since, "서빙 번들이 바뀐 것을 처음 본 시각"
            repos[FRONT_REPO] = e
    doc = {"at": install.stamp(inst), "checked": time.time(), "sig": sig, "repos": repos, "default": default,
           "fingerprint": fp, "unsure": unsure, "images": len(imgs), "servedApis": len(served)}
    out_f.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"가지 {summary(doc)} → {out_f}")
    return 0


def summary(d):
    by = {}
    for r, v in (d.get("repos") or {}).items():
        by.setdefault(f"{v['branch']}({v['from']})", []).append(r)
    parts = [f"{k} {len(v)}" for k, v in by.items()]
    if d.get("default"):
        parts.append(f"나머지 {d['default']['branch']}({d['default']['from']})")
    fp = d.get("fingerprint")
    if fp:
        parts.append(f"지문 {fp['branch']} {fp['score']}" + (f" · 정한 가지 {fp['chosen']['branch']} {fp['chosen']['score']}" if fp.get("chosen") else ""))
    if d.get("unsure"):
        parts.append(f"못 정함 {', '.join(d['unsure'])}")
    return " · ".join(parts) or "모름"


def deployed_ref(raw, repo, repo_dir):
    """그 저장소에서 읽을 판: (참조, 설명). 배포 판 상한 시각이 있으면 그 전의 가지 마지막 커밋(합치기 첫 부모 줄), 없으면 가지 끝.
    사실 확인 · 화면 기록 · 묶음 정의 · 오류 출처가 같은 판을 읽는다. 가지를 모르면 (None, None)"""
    try:
        d = json.loads((Path(raw) / "branches.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, None
    v = (d.get("repos") or {}).get(repo) or d.get("default")
    if not v:
        return None, None
    tip = f"origin/{v['branch']}"
    if v.get("before") and repo_dir and (Path(repo_dir) / ".git").exists():
        sha = subprocess.run(["git", "-C", str(repo_dir), "rev-list", "-1", "--first-parent", f"--before={v['before']}", f"refs/remotes/{tip}"],
                             capture_output=True, text=True, encoding="utf-8", errors="replace").stdout.strip()
        if sha:
            return sha, f"{v['branch']} 배포 판({v.get('beforeFrom')} {v['before']} 전)"
    return tip, f"{v['branch']} 가지 끝({v['from']})"


def branch_of(raw, repo):
    """다른 도구가 쓰는 조회: 그 저장소의 (가지, 어디서). 없으면 (None, None)"""
    try:
        d = json.loads((Path(raw) / "branches.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, None
    v = (d.get("repos") or {}).get(repo) or d.get("default")
    return (v["branch"], v["from"]) if v else (None, None)


if __name__ == "__main__":
    sys.exit(main())
