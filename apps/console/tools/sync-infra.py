# -*- coding: utf-8 -*-
"""Collect 단계(인프라): XGEN 설치의 클러스터 · 호스트 · 모델 서빙 · 네트워크 · 저장소 사실을 읽기만 해서 한 파일로 저장한다.

    python tools/sync-infra.py [<원본 폴더>]      →  <원본 폴더>/infra.json   (기본 <설치 폴더>/.live-raw)

읽는 길은 셋이고 되는 만큼 쓴다.
  ssh      이 머신 → 점프호스트 → 노드(설치 파일 ssh.jump · ssh.host). kubectl get · top · version 과 호스트 읽기 명령(nvidia-smi · df · free …)만.
           점프호스트에서 노드의 22 번이 열리지 않으면 로그인 시도 없이 건너뛴다. 호스트 키는 known_hosts 와 같아야 한다.
  argocd   그 설치의 ArgoCD REST API. 저장한 토큰이 살아 있으면 로그인하지 않고(<원본 폴더>/argocd-session.json), 거부되면 로그인 1회 뒤 GET 만. ArgoCD 앱이 관리하는 자원의 live manifest 와 파드.
           ssh 가 됐으면 건너뛴다(kubectl 이 더 넓게 본다). ArgoCD 밖 자원(데이터 서비스가 도는 플랫폼 네임스페이스 등)은 이 길로 보이지 않는다.
  product  그 설치의 XGEN 관리 API. 로그인 1회 뒤 GET 만. 노드 CPU · 메모리 · 디스크, GPU, 제품 모델 서버가 올린 모델, 샌드박스 워커, 모델 주소 설정.
           클러스터 현황 API 가 있는 판이면 그 설치의 Prometheus 가 모은 노드 상태 · 파드별 사용량 · 전체 네임스페이스의 네트워크 정책 · GPU 사용률도.

주소 · 자격을 찾는 곳 · 네임스페이스 · 회사 도메인은 설치 파일에서 읽는다(tools/install.py). 자격은 출력 · 저장하지 않는다. 인증이 한 번 거절되면 그 길은 다시 시도하지 않는다.
모델 서빙 · 데이터 서비스 · 샌드박스 러너는 이름으로 찾지 않고 설치가 말하는 것(제품 설정 · 상태 보고 · 샌드박스 응답의 주소와 파드)으로 찾는다.
서빙 주소를 읽는 서비스는 그 설치의 이미지가 말하는 가지의 서비스 저장소 코드에서 찾는다(OPS_INTEL_REPOS 또는 설치 파일 repos).
비밀값은 남기지 않는다: Secret 은 이름 · 종류 · 키 이름만, ConfigMap · env · 제품 설정은 이름이 비밀값 낱말을 품으면 값 대신 "<set>".
읽지 못한 것은 meta.missing 에 이유와 함께 적는다(0 이나 빈 목록과 구분).
"""
from http.cookiejar import CookieJar
import ipaddress
import json
import re
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install  # noqa: E402  설치 파일(tools/install.py)
INSTALL = install.load()
JUMP_IP, JUMP_PORT = install.ssh_target(INSTALL, "jump") or (None, None)
HOST_IP = (install.ssh_target(INSTALL, "host") or (None, None))[0]
ARGOCD = (INSTALL.get("argocd") or "").rstrip("/")
PRODUCT = INSTALL["product"].rstrip("/")
NS = INSTALL.get("namespaces") or {}
# 설치 파일에 적힌 네임스페이스만 쓴다. 없으면 개발 설치의 이름으로 채우지 않는다(kubectl 은 전체 네임스페이스를 읽고, 플랫폼 네임스페이스는 데이터 서비스 주소에서 찾는다)
PRODUCT_NS, PLATFORM_NS = NS.get("product"), NS.get("platform")
COMPANY_DOMAINS = tuple(INSTALL.get("companyDomains") or [])
# 인프라 길(설치 파일 infra): routes(쓸 길과 순서), kubectl(그 서버에서 kubectl 을 부르는 말, k3s 노드는 「k3s kubectl」),
# kubeconfig · context(이 머신의 kubectl 길). 클러스터 객체를 다 보는 길(kubectl · ssh)과 ArgoCD 가 관리하는 것만 보는 길(argocd)을 가른다
INFRA = INSTALL.get("infra") or {}
KUBECTL = str(INFRA.get("kubectl") or "kubectl")
FULL_VIEW = ("ssh", "kubectl")
CTX = ssl.create_default_context()
meta = {"commands": [], "missing": [], "routes": {}, "authFailures": {}}

SECRET_NAME = re.compile(r"pass|secret|token|key|credential|authorization|webhook|dsn", re.I)
URL_USERINFO = re.compile(r"://([^/\s:@]+):([^@\s/]+)@")
ARG_SECRET = re.compile(r"(--?(?:api[-_]?key|hf[-_]?token|token|password)[= ]+)\S+", re.I)


def missing(section, what, why):
    meta["missing"].append({"section": section, "what": what, "why": why})


# ---------------------------------------------------------------- 자격 · 비밀값 가리기

def creds():
    return {"jump": install.ssh_account(INSTALL, "jump"), "host": install.ssh_account(INSTALL, "host"),
            "argocd": install.argocd_account(INSTALL), "product": install.product_account(INSTALL)}


def mask(name, value):
    """이름이 비밀값 낱말을 품으면 값 대신 있는지만. 주소 안의 계정:비번도 가린다."""
    if isinstance(value, (dict, list)):
        return value
    if SECRET_NAME.search(str(name or "")):
        return "<set>" if str(value if value is not None else "").strip() not in ("", "None") else "<empty>"
    return URL_USERINFO.sub(r"://\1:<set>@", value) if isinstance(value, str) else value


def clean_args(args):
    if not args:
        return None
    return [URL_USERINFO.sub(r"://\1:<set>@", ARG_SECRET.sub(r"\1<set>", str(a)))[:300] for a in args]


# ---------------------------------------------------------------- HTTP (argocd · product)

# 제품 길은 쿠키 세션: 로그인 응답의 세션 쿠키를 같은 opener 로 이어 보낸다
PRODUCT_OPENER = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))


def http(via, base, path, token=None, body=None, timeout=40):
    req = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", "Accept": "application/json",
                                          **({"Authorization": "Bearer " + token} if token else {})})
    try:
        with (PRODUCT_OPENER.open(req, timeout=timeout) if via == "product" else urllib.request.urlopen(req, timeout=timeout, context=CTX)) as r:
            st, raw = r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        st, raw = e.code, ""
    except Exception:  # noqa: BLE001  연결 실패 · 시간 초과는 0 으로 적고 계속 간다
        st, raw = 0, ""
    try:
        data = json.loads(raw) if raw else None
    except json.JSONDecodeError:
        data = None
    meta["commands"].append(f"{via} {'POST' if body is not None else 'GET'} {path.split('?')[0]}{' (login)' if body is not None else ''} -> {st}")
    return st, data


# ---------------------------------------------------------------- ssh 길 (kubectl + 호스트)

GO_SECRETS = ("'{{range .items}}{{.metadata.namespace}}|{{.metadata.name}}|{{.type}}|"
              "{{range $k, $v := .data}}{{$k}},{{end}}{{\"\\n\"}}{{end}}'")
HOST_CMDS = [
    ("hostname", "hostname"),
    ("nproc", "nproc"),
    ("free", "free -m"),
    ("df", "df -hP"),
    ("uptime", "uptime"),
    ("ipaddr", "ip -br addr"),
    ("gpu", "nvidia-smi --query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu,temperature.gpu --format=csv,noheader,nounits"),
    ("gpuapps", "nvidia-smi --query-compute-apps=pid,process_name,used_memory,gpu_uuid --format=csv,noheader,nounits"),
    ("gpucgroup", "for p in $(nvidia-smi --query-compute-apps=pid --format=csv,noheader); do echo \"$p $(tr '\\n' ' ' < /proc/$p/cgroup)\"; done"),
    ("listen", "ss -ltnH"),
]


def host_cmds(ports):
    """호스트 읽기 명령. 모델 서버 프로세스는 실행 파일 이름으로 찾지 않는다: GPU 를 쓰는 프로세스와,
    제품 설정 · 카탈로그의 모델 주소가 가리키는 이 노드의 포트에서 듣는 프로세스(ports)다."""
    listen = f"ss -ltnpH '( {' or '.join(f'sport = :{x}' for x in sorted(ports))} )' | grep -o 'pid=[0-9]*' | cut -d= -f2" if ports else "true"
    return HOST_CMDS + [("modelps", f"for p in $( (nvidia-smi --query-compute-apps=pid --format=csv,noheader; {listen}) | sort -u); do ps -o pid=,user=,args= -p $p | cut -c1-700; done")]
KUBE_CMDS = [
    ("version", "kubectl version -o json"),
    ("nodes", "kubectl get nodes -o json"),
    ("pods", "kubectl get pods -A -o json"),
    ("workloads", "kubectl get deployments,statefulsets,daemonsets -A -o json"),
    ("net", "kubectl get services,ingresses,networkpolicies -A -o json"),
    ("istio", "kubectl get gateways.networking.istio.io,virtualservices.networking.istio.io -A -o json"),
    ("cilium", "kubectl get ciliumnetworkpolicies.cilium.io,ciliumclusterwidenetworkpolicies.cilium.io -A -o json"),
    ("storage", "kubectl get persistentvolumeclaims,persistentvolumes,storageclasses -A -o json"),
    ("config", f"kubectl get configmaps,roles,rolebindings {'-n ' + PRODUCT_NS if PRODUCT_NS else '-A'} -o json"),
    ("hpa", "kubectl get horizontalpodautoscalers -A -o json"),
    ("secrets", "kubectl get secrets -A -o go-template=" + GO_SECRETS),
    ("topnodes", "kubectl top nodes --no-headers"),
    ("toppods", "kubectl top pods -A --no-headers"),
    ("apps", "kubectl get applications.argoproj.io -A -o json"),
]
KUBE_CMDS = [(k, KUBECTL + c[len("kubectl"):]) for k, c in KUBE_CMDS]


def remote_script(cmds):
    return "; ".join(f"echo '@@BEGIN {k}'; ( {c} ) 2>/dev/null; echo \"@@END {k} $?\"" for k, c in cmds)


def parse_sections(text):
    """@@BEGIN 이름 … @@END 이름 rc 로 나눈다."""
    out = {}
    for m in re.finditer(r"^@@BEGIN (\w+)\n(.*?)^@@END \1 (\d+)$", text, re.S | re.M):
        out[m.group(1)] = (int(m.group(3)), m.group(2))
    return out


def ssh_connect(cred):
    """(jump, host) 를 돌려준다. 닿지 않거나 인증이 거절되면 host 는 None 이고 이유를 meta 에 적는다."""
    import logging

    import paramiko

    logging.getLogger("paramiko").setLevel(logging.CRITICAL)  # 닫힌 채널을 stderr 에 따로 찍지 않게
    route = meta["routes"]["ssh"] = {"path": f"this machine -> {JUMP_IP}:{JUMP_PORT} -> {HOST_IP}:22", "ok": False}
    if not cred["jump"] or not cred["host"]:
        route["why"] = "ssh account rows not found in the credentials file"
        return None, None
    known = Path.home() / ".ssh" / "known_hosts"

    def client():
        c = paramiko.SSHClient()
        if known.is_file():
            c.load_host_keys(str(known))
        c.set_missing_host_key_policy(paramiko.RejectPolicy())
        return c

    jump = client()
    try:
        jump.connect(JUMP_IP, port=JUMP_PORT, username=cred["jump"][0], password=cred["jump"][1], timeout=20, look_for_keys=False, allow_agent=False)
    except paramiko.AuthenticationException:
        meta["authFailures"]["jump"] = 1
        route["why"] = "jump host rejected the login (1 attempt, not retried)"
        return None, None
    except Exception as e:  # noqa: BLE001
        route["why"] = f"jump host not reachable or host key not accepted: {type(e).__name__} {str(e)[:100]}".strip()
        return None, None
    meta["commands"].append(f"ssh login {JUMP_IP}:{JUMP_PORT} -> ok")
    try:
        ch = jump.get_transport().open_channel("direct-tcpip", (HOST_IP, 22), ("127.0.0.1", 0), timeout=10)
    except Exception as e:  # noqa: BLE001  22 번이 닫혀 있거나 응답이 없다: 로그인은 시도하지 않는다
        why = str(getattr(e, "text", "") or type(e).__name__)[:80]
        meta["commands"].append(f"ssh tcp {HOST_IP}:22 via jump -> closed ({why})")
        route["why"] = f"{HOST_IP}:22 is not reachable from the jump host ({why}); no login attempted"
        return jump, None
    host = client()
    try:
        host.connect(HOST_IP, username=cred["host"][0], password=cred["host"][1], sock=ch, timeout=20, look_for_keys=False, allow_agent=False)
    except paramiko.AuthenticationException:
        meta["authFailures"]["host"] = 1
        route["why"] = f"host {HOST_IP} rejected the login (1 attempt, not retried)"
        return jump, None
    except Exception as e:  # noqa: BLE001
        route["why"] = f"host {HOST_IP} session failed or host key differs from known_hosts: {type(e).__name__} {str(e)[:100]}".strip()
        return jump, None
    meta["commands"].append(f"ssh login {HOST_IP}:22 via jump -> ok")
    route["ok"] = True
    return jump, host


def ssh_run(client, cmds, timeout=180):
    _in, out, _err = client.exec_command(remote_script(cmds), timeout=timeout)
    secs = parse_sections(out.read().decode("utf-8", "replace"))
    for k, c in cmds:
        rc = secs.get(k, (None, ""))[0]
        meta["commands"].append(f"ssh {c.split(' -o go-template')[0][:110]} -> rc {rc}")
    return secs


def parse_host(secs, name=None, ip=None):
    """호스트 읽기 명령의 출력 → hosts[] 한 칸. 실패한 명령의 칸은 None."""
    def text(k):
        rc, body = secs.get(k, (1, ""))
        return body.strip() if rc == 0 and body.strip() else None

    host = {"name": name or text("hostname"), "ip": ip, "source": "ssh host commands"}
    host["cpuCount"] = int(text("nproc")) if (text("nproc") or "").isdigit() else None
    mem = re.search(r"^Mem:\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+\s+\d+\s+(\d+)", text("free") or "", re.M)
    host["memory"] = ({"totalMiB": int(mem.group(1)), "usedMiB": int(mem.group(2)), "availableMiB": int(mem.group(4)),
                       "usedPct": round(100 * int(mem.group(2)) / int(mem.group(1)), 1)} if mem else None)
    disks = []
    for ln in (text("df") or "").splitlines()[1:]:
        p = ln.split()
        # 실제 블록 장치만(파드 · 컨테이너 마운트 · tmpfs · loop 는 뺀다)
        if len(p) >= 6 and p[0].startswith("/dev/") and not p[0].startswith("/dev/loop") and not re.search(r"/kubelet/|/containerd/|/docker/", p[5]):
            disks.append({"device": p[0], "size": p[1], "used": p[2], "avail": p[3], "usedPct": float(p[4].rstrip("%")) if p[4].rstrip("%").isdigit() else None, "mount": p[5]})
    host["disks"] = disks if text("df") else None
    up = text("uptime")
    la = re.search(r"load average:\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)", up or "")
    host["uptime"] = up
    host["loadAvg"] = [float(la.group(i)) for i in (1, 2, 3)] if la else None
    host["interfaces"] = ([{"name": p[0], "state": p[1], "addrs": p[2:]} for p in (ln.split() for ln in (text("ipaddr") or "").splitlines()) if len(p) >= 2
                           and not re.match(r"veth|cali|lxc|flannel|cni|cilium", p[0])] if text("ipaddr") else None)
    def num(x):  # nvidia-smi 는 못 읽는 칸을 [N/A] 로 준다
        return float(x) if re.fullmatch(r"\d+(\.\d+)?", x) else None

    gpus, by_uuid = [], {}
    for ln in (text("gpu") or "").splitlines():
        p = [x.strip() for x in ln.split(",")]
        if len(p) >= 7 and p[0].isdigit():
            tot, used = num(p[3]), num(p[4])
            by_uuid[p[1]] = int(p[0])
            gpus.append({"index": int(p[0]), "name": p[2], "memoryTotalMiB": tot, "memoryUsedMiB": used, "memoryUsedPct": round(100 * used / tot, 1) if tot and used is not None else None,
                         "utilizationPct": num(p[5]), "temperatureC": num(p[6])})
    host["gpus"] = gpus if text("gpu") else None
    cg = {}
    for ln in (text("gpucgroup") or "").splitlines():
        pid, _, rest = ln.partition(" ")
        m = re.search(r"pod([0-9a-f]{8}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{12})", rest)
        cg[pid] = m.group(1).replace("_", "-") if m else None
    procs = []
    for ln in (text("gpuapps") or "").splitlines():
        p = [x.strip() for x in ln.split(",")]
        if len(p) >= 4 and p[0].isdigit():
            procs.append({"pid": int(p[0]), "process": p[1], "usedMemoryMiB": num(p[2]), "gpu": by_uuid.get(p[3]), "podUid": cg.get(p[0]), "pod": None})
    host["gpuProcesses"] = procs if secs.get("gpuapps", (1, ""))[0] == 0 else None
    host["modelProcesses"] = ([{"pid": int(p[0]), "user": p[1], "args": clean_args([p[2]])[0]} for p in (ln.split(None, 2) for ln in (text("modelps") or "").splitlines())
                               if len(p) == 3 and p[0].isdigit()] if "modelps" in secs else None)
    host["listening"] = sorted({ln.split()[3] for ln in (text("listen") or "").splitlines() if len(ln.split()) >= 4}) if text("listen") else None
    return host


def collect_ssh(cred, ports=()):
    """kubectl 목록(K8s 객체) · Secret 이름 · top · 호스트 한 칸. 길이 막히면 None. ports: 모델 주소가 가리키는 이 노드의 포트"""
    jump = host = None
    try:
        jump, host = ssh_connect(cred)
        if not host:
            missing("route", "ssh (kubectl + host commands)", meta["routes"]["ssh"].get("why"))
            return None
        hsecs = ssh_run(host, host_cmds(ports), 90)
        ksecs = ssh_run(host, KUBE_CMDS, 240)
    except Exception as e:  # noqa: BLE001
        meta["routes"].setdefault("ssh", {})["ok"] = False
        missing("route", "ssh (kubectl + host commands)", f"failed mid-run: {type(e).__name__}: {str(e)[:120]}")
        return None
    finally:
        for c in (host, jump):
            if c:
                c.close()
    return ssh_bundle(hsecs, ksecs)


def collect_local():
    """이 머신의 kubectl 로 같은 목록을 읽는다(설치 파일 infra.kubeconfig · infra.context, 클러스터 안에서 돌면 그 서비스 계정). 호스트 명령은 없다.
    첫 명령(version)이 안 되면 길이 막힌 것으로 본다."""
    import shlex
    flags = (["--kubeconfig", str(INFRA["kubeconfig"])] if INFRA.get("kubeconfig") else []) + (["--context", str(INFRA["context"])] if INFRA.get("context") else [])
    lead = len(shlex.split(KUBECTL))
    route = meta["routes"]["kubectl"] = {"path": "this machine kubectl" + (f" (context {INFRA['context']})" if INFRA.get("context") else ""), "ok": False}
    ksecs = {}
    for k, c in KUBE_CMDS:
        args = shlex.split(c)
        try:
            r = subprocess.run(args[:lead] + flags + args[lead:], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=240)
            ksecs[k] = (r.returncode, r.stdout)
        except (OSError, subprocess.TimeoutExpired) as e:
            ksecs[k] = (1, "")
            if k == "version":
                route["why"] = f"{type(e).__name__}"
        meta["commands"].append(f"kubectl {c.split(' -o go-template')[0][len(KUBECTL) + 1:][:100]} -> rc {ksecs[k][0]}")
        if k == "version" and ksecs[k][0] != 0:
            route.setdefault("why", "kubectl version failed (no kubeconfig, context or access)")
            missing("route", "kubectl (this machine)", route["why"])
            return None
    route["ok"] = True
    out = ssh_bundle({}, ksecs, "kubectl")
    out["host"] = None
    return out


def ssh_bundle(hsecs, ksecs, route="ssh"):
    """명령 출력(구역별) → K8s 객체 목록 · Secret 이름 · top · 호스트 한 칸."""
    objs, out = [], {"route": route}
    for k in ("nodes", "pods", "workloads", "net", "istio", "cilium", "storage", "config", "hpa", "apps"):
        rc, body = ksecs.get(k, (1, ""))
        try:
            objs += (json.loads(body).get("items") or []) if rc == 0 else []
        except json.JSONDecodeError:
            rc = 1
        if rc != 0:
            missing("cluster", f"kubectl list '{k}'", "command failed or the resource type is not installed")
    out["objs"] = objs
    rc, body = ksecs.get("version", (1, ""))
    try:
        out["serverVersion"] = ((json.loads(body) if rc == 0 else {}).get("serverVersion") or {}).get("gitVersion")
    except json.JSONDecodeError:
        out["serverVersion"] = None
    out["secrets"] = [{"namespace": p[0], "name": p[1], "type": p[2], "keys": sorted(x for x in p[3].split(",") if x)}
                      for p in (ln.split("|") for ln in ksecs.get("secrets", (1, ""))[1].splitlines()) if len(p) == 4]

    def top(k, n):
        rc, body = ksecs.get(k, (1, ""))
        return [ln.split()[:n] for ln in body.splitlines() if ln.strip()] if rc == 0 else None

    tn, tp = top("topnodes", 5), top("toppods", 4)
    out["top"] = {"nodes": [dict(zip(("name", "cpu", "cpuPct", "memory", "memoryPct"), r)) for r in tn] if tn is not None else None,
                  "pods": [dict(zip(("namespace", "name", "cpu", "memory"), r)) for r in tp] if tp is not None else None}
    if tn is None:
        missing("usage", "kubectl top", "metrics API not available")
    node = next((o for o in objs if o.get("kind") == "Node"), {})
    out["host"] = parse_host(hsecs, (node.get("metadata") or {}).get("name"), HOST_IP)
    uid = {o["metadata"].get("uid"): f"{o['metadata'].get('namespace')}/{o['metadata']['name']}" for o in objs if o.get("kind") == "Pod"}
    for p in out["host"].get("gpuProcesses") or []:
        p["pod"] = uid.get(p.pop("podUid"))
    return out


# ---------------------------------------------------------------- argocd 길

def collect_argocd(cred, state_dir):
    """ArgoCD 앱이 관리하는 자원의 live manifest + 그 앱의 파드. 길이 막히면 None."""
    route = meta["routes"]["argocd"] = {"base": ARGOCD, "ok": False}
    sess = state_dir / "argocd-session.json"
    apps = None
    try:
        tok = json.loads(sess.read_text(encoding="utf-8")).get("token")
    except (OSError, ValueError):
        tok = None
    if tok:
        st, apps = http("argocd", ARGOCD, "/api/v1/applications", tok)
        if st != 200:
            tok, apps = None, None
    if not tok:
        if not cred["argocd"]:
            route["why"] = "argocd account not found in the credentials file"
            missing("route", "argocd api", route["why"])
            return None
        st, body = http("argocd", ARGOCD, "/api/v1/session", body={"username": cred["argocd"][0], "password": cred["argocd"][1]})
        tok = (body or {}).get("token")
        if st != 200 or not tok:
            if st in (401, 403):
                meta["authFailures"]["argocd"] = 1
            route["why"] = f"login returned {st} (1 attempt, not retried)"
            missing("route", "argocd api", route["why"])
            return None
        sess.write_text(json.dumps({"token": tok, "at": install.stamp(INSTALL)}), encoding="utf-8")
        _st, apps = http("argocd", ARGOCD, "/api/v1/applications", tok)
    route["ok"] = True
    _st, clusters = http("argocd", ARGOCD, "/api/v1/clusters", tok)
    objs, pod_nodes, tree_hosts = [], [], {}
    for a in (apps or {}).get("items") or []:
        name = a["metadata"]["name"]
        a["kind"] = "Application"
        objs.append(a)
        _st, tree = http("argocd", ARGOCD, f"/api/v1/applications/{name}/resource-tree", tok)
        _st, managed = http("argocd", ARGOCD, f"/api/v1/applications/{name}/managed-resources", tok, timeout=90)
        for it in (managed or {}).get("items") or []:
            if it.get("kind") in ("Application",) or not it.get("liveState"):
                continue
            live = json.loads(it["liveState"])
            live["_app"] = name
            objs.append(live)
        for n in (tree or {}).get("nodes") or []:
            if n.get("kind") == "Pod":
                pod_nodes.append((name, n))
        for h in (tree or {}).get("hosts") or []:
            tree_hosts.setdefault(h.get("name"), h)
    for app, n in pod_nodes:
        q = urllib.parse.urlencode({"name": n["name"], "namespace": n.get("namespace") or "", "resourceName": n["name"], "version": "v1", "kind": "Pod", "group": ""})
        _st, res = http("argocd", ARGOCD, f"/api/v1/applications/{app}/resource?{q}", tok)
        if res and res.get("manifest"):
            pod = json.loads(res["manifest"])
        else:  # manifest 를 못 읽으면 트리에 있는 만큼만
            info = {i.get("name"): i.get("value") for i in n.get("info") or []}
            pod = {"kind": "Pod", "metadata": {"name": n["name"], "namespace": n.get("namespace"), "uid": n.get("uid"), "creationTimestamp": n.get("createdAt"),
                                               "labels": (n.get("networkingInfo") or {}).get("labels") or {}},
                   "spec": {"nodeName": info.get("Node"), "containers": [{"name": "", "image": i} for i in n.get("images") or []]},
                   "status": {"phase": info.get("Status Reason")}}
        pod["_app"] = app
        objs.append(pod)
    info = (((clusters or {}).get("items") or [{}])[0].get("info")) or {}
    return {"route": "argocd", "objs": objs, "serverVersion": info.get("serverVersion"), "treeHosts": list(tree_hosts.values()),
            "cache": info.get("cacheInfo"), "secrets": None, "top": None, "host": None}


# ---------------------------------------------------------------- product 길

# 제품 길에서 읽는 것 → (그것을 읽는 관리 화면 요소의 api-client 함수 이름, 이 제품 판에서 아는 경로).
# 경로는 이 설치의 화면 계약에서 찾고(install.api_of), 계약에 그 요소가 없으면 부르지 않는다. 함수 이름이 None 인 것은 관리 화면 계약에 없는 API(계약 밖)다
PRODUCT_GETS = {
    "systemStatus": ("getSystemStatus", "/api/admin/system/status"),
    "serverStatus": ("getServerStatus", "/api/server-status"),
    "clusterServers": (None, "/api/cluster/servers"),
    "servingStatus": (None, "/api/model-serving/status"),
    "servingList": (None, "/api/management/list"),
    "servingBackends": (None, "/api/management/backends"),
    "localModels": (None, "/api/models/local"),
    "llmStatus": (None, "/api/llm/status"),
    "llmCatalog": (None, "/api/admin/llm-catalog"),
    "config": ("fetchAllConfigs", "/api/config/persistent"),
    "sandboxes": ("fetchSandboxInventory", "/api/agentflow/geny-resources/sandboxes"),
    "cluster": (None, "/api/admin/system/cluster"),
}


def product_miss(k, st):
    missing("product", PRODUCT_GETS.get(k, (None, k))[1], "not in this install's screen contracts (not called)" if st == "absent" else f"HTTP {st}")


def collect_product(cred, state_dir):
    route = meta["routes"]["product"] = {"base": PRODUCT, "ok": False}
    # 데이터 동기화가 브라우저 세션으로 읽어 둔 판(2시간 안)이 있으면 로그인하지 않고 그것을 쓴다
    saved = state_dir / "product-infra.json"
    try:
        if saved.exists() and time.time() - saved.stat().st_mtime < 7200:
            got = json.loads(saved.read_text(encoding="utf-8"))
            route.update(ok=True, via="browser session of sync-xgen", readAt=got.get("readAt"))
            for k, st in (got.get("missing") or {}).items():
                product_miss(k, st)
            meta["commands"].append(f"product read from {saved.name} ({got.get('readAt')})")
            return got.get("data") or {}
    except (OSError, ValueError):
        pass
    # 인프라 수집은 제품에 로그인하지 않는다(쓰기 요청 0): 데이터 동기화(sync-xgen, GET 만)가 저장한 판이 없거나 2시간이 넘었으면 읽지 못한 것으로 둔다
    route["why"] = "no recent product read from sync-xgen (product-infra.json missing or older than 2 h); infra sync never logs in"
    missing("route", "product admin api", route["why"])
    return {}


# 제품 클러스터 현황 API 의 구역 → infra.json 구역
VIEW_SECTION = {"nodes": "cluster", "nodes.usage": "usage", "pods": "usage", "pods.usage": "usage", "pods.requests": "usage", "pods.limits": "usage",
                "network_policies": "network", "gpus": "hosts", "all": "cluster"}
PROM = "product-api (prometheus)"


def cluster_view(product):
    """제품이 그 설치의 Prometheus 에서 읽어 준 클러스터 현황과, 쓸 수 없으면 그 이유."""
    path = PRODUCT_GETS["cluster"][1]
    view = product.get("cluster")
    if not isinstance(view, dict):
        st = next((m["why"] for m in meta["missing"] if m["section"] == "product" and m["what"] == path), "not read by the data sync yet" if product else "product api not read")
        return None, f"product cluster api {path}: {st}"
    for m in view.get("missing") or []:
        missing(VIEW_SECTION.get(m.get("section"), "cluster"), f"prometheus {m.get('section')}: {m.get('query') or 'all queries'}", f"product cluster api {path}: {m.get('reason')}")
    if not view.get("available"):
        return None, f"product cluster api {path}: prometheus not readable ({', '.join(sorted({str(m.get('reason')) for m in view.get('missing') or []})) or 'no reason given'})"
    return view, None


def from_ksm(res):
    """kube-state-metrics 자원 이름(ephemeral_storage · <회사>_com_gpu)과 수 → 노드 객체의 자원 이름과 수량 글자."""
    out = {}
    for k, v in (res or {}).items():
        if k.endswith("_gpu"):
            k = k[:-len("_gpu")].replace("_", ".") + "/gpu"
        elif k == "ephemeral_storage":
            k = "ephemeral-storage"
        elif k not in ("cpu", "memory", "pods"):
            continue
        out[k] = None if v is None else str(int(v)) if float(v).is_integer() else str(v)
    return out


def view_node(n, c):
    """노드 한 칸을 Prometheus 의 노드 상태로 채운다(다른 길로 읽은 용량은 그대로)."""
    n["internalIP"] = c.get("internal_ip") or n.get("internalIP")
    n["capacity"] = {**from_ksm(c.get("capacity")), **{k: v for k, v in (n.get("capacity") or {}).items() if v is not None}}
    n["allocatable"] = n.get("allocatable") or from_ksm(c.get("allocatable"))
    n["taints"] = [{k: v for k, v in t.items() if v} for t in c.get("taints") or []]
    n["unschedulable"] = c.get("unschedulable")
    n["conditions"] = [{"type": t, "status": str(s).capitalize(), "reason": None} for t, s in sorted((c.get("conditions") or {}).items())]
    n["source"] = f"{n['source']} + {PROM}" if n.get("source") else PROM


def view_top(view):
    """Prometheus 사용량 → kubectl top 과 같은 꼴(노드 백분율은 할당 가능량 대비)."""
    def cores(v):
        return None if v is None else f"{round(v * 1000)}m"

    def mib(v):
        return None if v is None else f"{round(v / 2 ** 20)}Mi"

    def pct(v, of):
        return f"{round(100 * v / float(of))}%" if v is not None and of else None

    nodes = []
    for n in view.get("nodes") or []:
        u, a = n.get("usage") or {}, n.get("allocatable") or {}
        if u.get("cpu_cores") is not None or u.get("memory_bytes") is not None:
            nodes.append({"name": n["name"], "cpu": cores(u.get("cpu_cores")), "cpuPct": pct(u.get("cpu_cores"), a.get("cpu")),
                          "memory": mib(u.get("memory_bytes")), "memoryPct": pct(u.get("memory_bytes"), a.get("memory"))})
    pods = [{"namespace": p["namespace"], "name": p["name"], "cpu": cores(p.get("cpu_cores")), "memory": mib(p.get("memory_bytes"))}
            for p in view.get("pods") or [] if p.get("cpu_cores") is not None or p.get("memory_bytes") is not None]
    return {"nodes": nodes or None, "pods": pods or None}


def view_policies(view, policies):
    """다른 길로 읽지 못한 네트워크 정책: Prometheus 의 이름과 규칙 수만(선택자 · 상대 · 정책 종류는 모른다)."""
    seen = {(p["namespace"], p["name"]) for p in policies if p["kind"] == "NetworkPolicy"}
    return [{"namespace": p["namespace"], "name": p["name"], "kind": "NetworkPolicy", "selector": None, "policyTypes": None, "ingress": None, "egress": None,
             "ingressRules": p.get("ingress_rules"), "egressRules": p.get("egress_rules"), "argocdApp": None, "source": PROM}
            for p in view.get("network_policies") or [] if (p["namespace"], p["name"]) not in seen]


# ---------------------------------------------------------------- K8s 객체 → 보기

def of_kind(objs, *kinds):
    return [o for o in objs if o.get("kind") in kinds]


def ref(o):
    md = o.get("metadata") or {}
    return f"{md.get('namespace') or '-'}/{o.get('kind')}/{md.get('name')}"


def sel_match(sel, labels):
    """K8s 라벨 선택자. 빈 선택자는 모두와 맞는다."""
    if sel is None:
        return False
    for k, v in (sel.get("matchLabels") or {}).items():
        if labels.get(k) != v:
            return False
    for ex in sel.get("matchExpressions") or []:
        k, op, vals = ex.get("key"), ex.get("operator"), ex.get("values") or []
        if (op == "In" and labels.get(k) not in vals) or (op == "NotIn" and labels.get(k) in vals) \
                or (op == "Exists" and k not in labels) or (op == "DoesNotExist" and k in labels):
            return False
    return True


def split_image(image):
    name, _, digest = str(image or "").partition("@")
    head, sep, tag = name.rpartition(":")
    if not sep or "/" in tag:
        head, tag = name, None
    return {"image": image, "name": head, "tag": tag, "digest": digest or None}


def env_view(c):
    out = []
    for e in c.get("env") or []:
        vf = e.get("valueFrom") or {}
        if "value" in e or not vf:
            out.append({"name": e.get("name"), "value": mask(e.get("name"), e.get("value"))})
        elif vf.get("secretKeyRef"):
            out.append({"name": e.get("name"), "from": "secret", "ref": vf["secretKeyRef"].get("name"), "refKey": vf["secretKeyRef"].get("key")})
        elif vf.get("configMapKeyRef"):
            out.append({"name": e.get("name"), "from": "configMap", "ref": vf["configMapKeyRef"].get("name"), "refKey": vf["configMapKeyRef"].get("key")})
        else:
            k = next(iter(vf))
            out.append({"name": e.get("name"), "from": k, "ref": (vf[k] or {}).get("fieldPath") or (vf[k] or {}).get("resource")})
    return out


def container_view(c, init=False):
    sc, res = c.get("securityContext") or {}, c.get("resources") or {}
    caps = sc.get("capabilities") or {}
    return {**split_image(c.get("image")), "container": c.get("name"), "init": init,
            "ports": [p.get("containerPort") for p in c.get("ports") or []],
            "requests": res.get("requests") or {}, "limits": res.get("limits") or {},
            "command": clean_args(c.get("command")), "args": clean_args(c.get("args")),
            "envFrom": [{"kind": "secret" if e.get("secretRef") else "configMap", "name": (e.get("secretRef") or e.get("configMapRef") or {}).get("name"),
                         "optional": (e.get("secretRef") or e.get("configMapRef") or {}).get("optional")} for e in c.get("envFrom") or []],
            "env": env_view(c),
            "mounts": [{"volume": m.get("name"), "path": m.get("mountPath"), "readOnly": m.get("readOnly")} for m in c.get("volumeMounts") or []],
            # 안 적힌 칸은 None(런타임 · 이미지 기본값을 따른다)
            "securityContext": {"set": bool(sc), "runAsUser": sc.get("runAsUser"), "runAsNonRoot": sc.get("runAsNonRoot"), "privileged": sc.get("privileged"),
                                "allowPrivilegeEscalation": sc.get("allowPrivilegeEscalation"), "readOnlyRootFilesystem": sc.get("readOnlyRootFilesystem"),
                                "capabilitiesAdd": caps.get("add"), "capabilitiesDrop": caps.get("drop")}}


def volume_view(v):
    for kind in ("hostPath", "persistentVolumeClaim", "emptyDir", "configMap", "secret", "projected", "nfs", "csi", "downwardAPI"):
        if kind in v:
            body = v[kind] or {}
            detail = {"hostPath": body.get("path"), "persistentVolumeClaim": body.get("claimName"), "configMap": body.get("name"), "secret": body.get("secretName"),
                      "emptyDir": body.get("sizeLimit") or body.get("medium"), "nfs": body.get("server")}.get(kind)
            return {"name": v.get("name"), "type": kind, "detail": detail}
    return {"name": v.get("name"), "type": next((k for k in v if k != "name"), "unknown"), "detail": None}


def podspec_view(ps):
    psc = ps.get("securityContext") or {}
    return {"serviceAccount": ps.get("serviceAccountName") or "default", "automountServiceAccountToken": ps.get("automountServiceAccountToken"),
            "hostNetwork": bool(ps.get("hostNetwork")), "hostPID": bool(ps.get("hostPID")), "hostIPC": bool(ps.get("hostIPC")),
            "runtimeClass": ps.get("runtimeClassName"), "nodeSelector": ps.get("nodeSelector"), "priorityClass": ps.get("priorityClassName"),
            "tolerations": [t.get("key") or t.get("operator") for t in ps.get("tolerations") or []] or None,
            "imagePullSecrets": [s.get("name") for s in ps.get("imagePullSecrets") or []],
            "podSecurityContext": {k: psc[k] for k in ("runAsUser", "runAsGroup", "runAsNonRoot", "fsGroup", "seccompProfile", "sysctls") if k in psc},
            "volumes": [volume_view(v) for v in ps.get("volumes") or []],
            "containers": [container_view(c, True) for c in ps.get("initContainers") or []] + [container_view(c) for c in ps.get("containers") or []]}


def pod_row(p):
    md, spec, st = p.get("metadata") or {}, p.get("spec") or {}, p.get("status") or {}
    cs = st.get("containerStatuses") or []
    owner = (md.get("ownerReferences") or [{}])[0]
    return {"namespace": md.get("namespace"), "name": md.get("name"), "uid": md.get("uid"), "labels": md.get("labels") or {},
            "node": spec.get("nodeName"), "hostIP": st.get("hostIP"), "podIP": st.get("podIP"), "phase": st.get("phase"),
            "ready": f"{sum(1 for c in cs if c.get('ready'))}/{len(spec.get('containers') or [])}" if cs else None,
            "restarts": sum(int(c.get("restartCount") or 0) for c in cs) if cs else None,
            "createdAt": md.get("creationTimestamp"), "startedAt": st.get("startTime"), "qosClass": st.get("qosClass"),
            "ownerKind": owner.get("kind"), "ownerName": owner.get("name"), "app": p.get("_app"), "_spec": spec}


def pod_brief(r):
    return {k: r[k] for k in ("name", "node", "phase", "ready", "restarts", "startedAt", "podIP", "qosClass")}


def build_workloads(objs, pods, policies):
    hpas = {((h.get("metadata") or {}).get("namespace"), ((h.get("spec") or {}).get("scaleTargetRef") or {}).get("name")): h.get("spec") or {} for h in of_kind(objs, "HorizontalPodAutoscaler")}
    out, claimed = [], set()
    for o in of_kind(objs, "Deployment", "StatefulSet", "DaemonSet"):
        md, spec, st = o.get("metadata") or {}, o.get("spec") or {}, o.get("status") or {}
        tpl = spec.get("template") or {}
        labels = (tpl.get("metadata") or {}).get("labels") or {}
        mine = [r for r in pods if r["namespace"] == md.get("namespace") and sel_match(spec.get("selector") or {"matchLabels": labels}, r["labels"])]
        claimed |= {(r["namespace"], r["name"]) for r in mine}
        if o["kind"] == "DaemonSet":
            reps = {"desired": st.get("desiredNumberScheduled"), "ready": st.get("numberReady", 0), "available": st.get("numberAvailable", 0), "updated": st.get("updatedNumberScheduled", 0)}
        else:
            reps = {"desired": spec.get("replicas"), "ready": st.get("readyReplicas", 0), "available": st.get("availableReplicas", 0), "updated": st.get("updatedReplicas", 0)}
        hpa = hpas.get((md.get("namespace"), md.get("name")))
        out.append({"id": ref(o), "namespace": md.get("namespace"), "kind": o["kind"], "name": md.get("name"), "createdAt": md.get("creationTimestamp"),
                    "replicas": reps, "hpa": {"min": hpa.get("minReplicas"), "max": hpa.get("maxReplicas")} if hpa else None,
                    "podLabels": labels, **podspec_view(tpl.get("spec") or {}),
                    "pods": [pod_brief(r) for r in mine], "nodes": sorted({r["node"] for r in mine if r["node"]}),
                    "restarts": sum(r["restarts"] or 0 for r in mine) if mine else None,
                    "networkPolicies": policy_names(policies, md.get("namespace"), labels), "argocdApp": o.get("_app")})
    # 워크로드에 속하지 않는 파드(샌드박스 워커처럼 API 로 바로 만든 것)
    for r in pods:
        if (r["namespace"], r["name"]) not in claimed:
            out.append({"id": f"{r['namespace']}/Pod/{r['name']}", "namespace": r["namespace"], "kind": "Pod", "name": r["name"], "createdAt": r["createdAt"],
                        "replicas": {"desired": 1, "ready": int(r["phase"] == "Running" and len(set((r["ready"] or "0/1").split("/"))) == 1), "available": None, "updated": None},
                        "hpa": None, "podLabels": r["labels"], **podspec_view(r["_spec"]), "pods": [pod_brief(r)], "nodes": [r["node"]] if r["node"] else [],
                        "restarts": r["restarts"], "networkPolicies": policy_names(policies, r["namespace"], r["labels"]), "ownerKind": r["ownerKind"], "argocdApp": r["app"]})
    return out


def peers(rule, key):
    out = []
    for p in rule.get(key) or []:
        if p.get("ipBlock"):
            out.append({"ipBlock": p["ipBlock"].get("cidr"), "except": p["ipBlock"].get("except")})
        else:
            out.append({k: p[k] for k in ("namespaceSelector", "podSelector") if k in p})
    return out or "any"


def build_policies(objs):
    out = []
    for o in of_kind(objs, "NetworkPolicy"):
        md, spec = o.get("metadata") or {}, o.get("spec") or {}
        types = spec.get("policyTypes") or (["Ingress"] + (["Egress"] if "egress" in spec else []))
        out.append({"namespace": md.get("namespace"), "name": md.get("name"), "kind": "NetworkPolicy", "selector": spec.get("podSelector") or {}, "policyTypes": types,
                    "ingress": [{"from": peers(r, "from"), "ports": [f"{p.get('port')}/{p.get('protocol', 'TCP')}" for p in r.get("ports") or []] or "any"} for r in spec.get("ingress") or []],
                    "egress": [{"to": peers(r, "to"), "ports": [f"{p.get('port')}/{p.get('protocol', 'TCP')}" for p in r.get("ports") or []] or "any"} for r in spec.get("egress") or []],
                    "argocdApp": o.get("_app")})
    for o in of_kind(objs, "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy"):
        md, spec = o.get("metadata") or {}, o.get("spec") or {}
        out.append({"namespace": md.get("namespace"), "name": md.get("name"), "kind": o["kind"], "selector": spec.get("endpointSelector") or {},
                    "policyTypes": [t for t, k in (("Ingress", "ingress"), ("Egress", "egress")) if k in spec],
                    "ingress": spec.get("ingress") or [], "egress": spec.get("egress") or [], "argocdApp": o.get("_app")})
    return out


def policy_names(policies, namespace, labels):
    return [{"name": p["name"], "kind": p["kind"], "policyTypes": p["policyTypes"]} for p in policies
            if (p["namespace"] == namespace or p["kind"] == "CiliumClusterwideNetworkPolicy") and sel_match(p["selector"], labels)]


def build_network(objs, workloads, policies, route):
    services = []
    for o in of_kind(objs, "Service"):
        md, spec = o.get("metadata") or {}, o.get("spec") or {}
        services.append({"namespace": md.get("namespace"), "name": md.get("name"), "type": spec.get("type"), "clusterIP": spec.get("clusterIP"), "headless": spec.get("clusterIP") == "None",
                         "ports": [{"name": p.get("name"), "port": p.get("port"), "targetPort": p.get("targetPort"), "nodePort": p.get("nodePort"), "protocol": p.get("protocol")} for p in spec.get("ports") or []],
                         "selector": spec.get("selector"), "externalIPs": spec.get("externalIPs"), "argocdApp": o.get("_app")})
    ingresses = []
    for o in of_kind(objs, "Ingress"):
        md, spec = o.get("metadata") or {}, o.get("spec") or {}
        ingresses.append({"namespace": md.get("namespace"), "name": md.get("name"), "class": spec.get("ingressClassName"),
                          "rules": [{"host": r.get("host"), "paths": [{"path": p.get("path"), "service": ((p.get("backend") or {}).get("service") or {}).get("name"),
                                                                        "port": (((p.get("backend") or {}).get("service") or {}).get("port") or {}).get("number")} for p in (r.get("http") or {}).get("paths") or []]}
                                    for r in spec.get("rules") or []], "tls": [t.get("hosts") for t in spec.get("tls") or []]})
    gateways = [{"namespace": (o.get("metadata") or {}).get("namespace"), "name": (o.get("metadata") or {}).get("name"), "selector": (o.get("spec") or {}).get("selector"),
                 "servers": [{"hosts": s.get("hosts"), "port": (s.get("port") or {}).get("number"), "protocol": (s.get("port") or {}).get("protocol"), "tls": bool(s.get("tls"))} for s in (o.get("spec") or {}).get("servers") or []]}
                for o in of_kind(objs, "Gateway")]
    routes = []
    for o in of_kind(objs, "VirtualService"):
        md, spec = o.get("metadata") or {}, o.get("spec") or {}
        routes.append({"namespace": md.get("namespace"), "name": md.get("name"), "hosts": spec.get("hosts"), "gateways": spec.get("gateways"),
                       "http": [{"match": [next(iter((m.get("uri") or {}).items()), ("any", "*")) for m in h.get("match") or []] or "default",
                                 "to": [f"{(r.get('destination') or {}).get('host')}:{((r.get('destination') or {}).get('port') or {}).get('number')}" for r in h.get("route") or []]} for h in spec.get("http") or []]})
    kinds = {o.get("kind") for o in objs}
    ns_seen = {(o.get("metadata") or {}).get("namespace") for o in objs}
    without = [{"id": w["id"], "namespace": w["namespace"], "kind": w["kind"], "name": w["name"]} for w in workloads if not w["networkPolicies"]]
    no_egress = [w["id"] for w in workloads if not any("Egress" in p["policyTypes"] for p in w["networkPolicies"])]
    return {"services": services, "ingresses": ingresses, "gateways": gateways, "virtualServices": routes,
            "destinationRules": [ref(o) for o in of_kind(objs, "DestinationRule")],
            "networkPolicies": policies,
            "workloadsWithoutNetworkPolicy": without, "workloadsWithoutEgressPolicy": no_egress,
            "policyCoverage": {"workloads": len(workloads), "withPolicy": len(workloads) - len(without), "withoutPolicy": len(without), "withEgressPolicy": len(workloads) - len(no_egress),
                               "scope": "all namespaces (kubectl)" if route in FULL_VIEW else "resources managed by ArgoCD apps only; policies created outside ArgoCD and namespaces without an ArgoCD app are not visible"},
            "nodePorts": [{"service": f"{s['namespace']}/{s['name']}", "nodePort": p["nodePort"], "port": p["port"]} for s in services for p in s["ports"] if p.get("nodePort")],
            "controllers": {"istio": {"present": bool(kinds & {"Gateway", "VirtualService", "DestinationRule"}) or "istio-system" in ns_seen,
                                      "evidence": sorted(kinds & {"Gateway", "VirtualService", "DestinationRule"})},
                            "cilium": {"present": bool(kinds & {"CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy"}), "evidence": sorted(k for k in kinds if str(k).startswith("Cilium"))},
                            "ingressClasses": sorted({i["class"] for i in ingresses if i["class"]})}}


def addr_host(v):
    """값이 주소(URL · 호스트:포트 · IP · 점으로 이은 호스트 이름)이면 그 호스트(소문자), 아니면 None."""
    if not isinstance(v, str):
        return None
    v = v.strip()
    if not v or v in ("<set>", "<empty>") or len(v) > 300 or any(c.isspace() for c in v):
        return None
    m = re.match(r"^(?:([a-z][a-z0-9+.-]*)://)?(?:[^@/]*@)?([A-Za-z0-9_.-]+)(:\d+)?(?:[/?#].*)?$", v)
    if not m:
        return None
    scheme, h, port = m.groups()
    # 판 번호(v1.7.0) · 소수(0.5) 같은 값은 주소가 아니다: 스킴 · 포트가 있거나, IP 이거나, 마지막 마디가 글자로 시작하는 이름만
    if not (scheme or port or re.fullmatch(r"\d{1,3}(?:\.\d{1,3}){3}", h) or re.search(r"\.[A-Za-z][A-Za-z0-9-]*$", h)):
        return None
    return h.lower()


def svc_ns(host):
    """<서비스>.<네임스페이스>.svc… 모양이면 그 네임스페이스."""
    m = re.match(r"^[a-z0-9-]+\.([a-z0-9-]+)\.svc(\.|$)", host or "")
    return m.group(1) if m else None


def workloads_of_host(host, services, workloads):
    """주소의 호스트가 클러스터 서비스이면 그 서비스가 고르는 워크로드. <이름> 만 적힌 주소는 그 이름의 서비스가 있는 모든 네임스페이스에서 찾는다."""
    if not host:
        return []
    name, ns = host.split(".")[0], svc_ns(host)
    out = []
    for s in services:
        if s["name"] != name or (ns and s["namespace"] != ns) or not s.get("selector"):
            continue
        out += [w for w in workloads if w["namespace"] == s["namespace"] and all(w["podLabels"].get(k) == v for k, v in s["selector"].items())]
    return list({w["id"]: w for w in out}.values())


def build_data_services(configmaps, workloads, services, product, svc_names, node_ips):
    """데이터 서비스: 키 이름 목록을 적지 않고 설치가 말하는 것으로 정한다.
    1) 제품 상태 보고(/api/server-status)의 구성 요소 중 판(version)을 말하지 않는 것(제품 서비스는 자기 판을 말한다)이 데이터 서비스 엔진이다.
       그 이름을 낱말로 품은 배포 설정 키(REDIS_HOST · MINIO_ENDPOINT …)와 마디로 품은 제품 설정 칸(vectordb.qdrant.host)의 주소가 그 엔진의 주소다.
    2) 그 주소들이 가리키는 네임스페이스(플랫폼 네임스페이스, 설치 파일 namespaces.platform 도)를 가리키는 다른 주소도 데이터 서비스다(상태 보고에 없는 엔진, 이름은 주소의 첫 마디).
    3) 주소를 못 찾은 엔진은 플랫폼 네임스페이스에서 그 이름으로 시작하는 서비스(kubectl 길에서만 보인다).
    종류(DB · 캐시 · 오브젝트 · 벡터 · 그래프)는 어댑터가 엔진 · 설정 묶음 이름으로 정한다."""
    status = {k.lower(): v for k, v in (product.get("serverStatus") or {}).items() if isinstance(v, dict)}
    wl_names = {w["name"] for w in workloads}
    comps = sorted((k for k, v in status.items() if not v.get("version") and k not in wl_names), key=len, reverse=True)
    found = {}

    def add(engine, value, ref=None, group=None):
        e = found.setdefault((engine, value), {"referencedBy": set(), "configGroups": set()})
        if ref:
            e["referencedBy"].add(ref)
        if group:
            e["configGroups"].add(group)

    def comp_of(words, host):
        return next((c for c in comps if c in words or host.split(".")[0].startswith(c)), None)

    rows = ((product.get("config") or {}).get("persistent_summary") or {}).get("configs") or []
    cm_addrs = [(f"{cm['namespace']}/{cm['name']}", k, v, addr_host(v)) for cm in configmaps for k, v in cm["data"].items()]
    cfg_addrs = [(str(r.get("config_path") or "").lower().split("."), r.get("current_value"), addr_host(r.get("current_value"))) for r in rows]
    for ref, k, v, h in cm_addrs:
        c = comp_of(k.lower().split("_"), h) if h else None
        if c:
            add(c, v, ref=ref)
    for seg, v, h in cfg_addrs:
        c = comp_of(seg[:-1], h) if h else None
        if c:
            add(c, v, group=seg[0])
    platform = {svc_ns(addr_host(v)) for _e, v in found} - {None} | ({PLATFORM_NS} if PLATFORM_NS else set())
    for ref, k, v, h in cm_addrs:
        if h and svc_ns(h) in platform:
            hit = next((key for key in found if key[1] == v), None)
            add(*(hit or (h.split(".")[0], v)), ref=ref)
    for seg, v, h in cfg_addrs:
        if h and svc_ns(h) in platform:
            hit = next((key for key in found if key[1] == v), None)
            add(*(hit or (seg[1] if len(seg) >= 3 else h.split(".")[0], v)), group=seg[0])
    have = {e for e, _v in found}
    for c in [c for c in comps if c not in have]:
        for s in services:
            if s["namespace"] in platform and s["name"].startswith(c):
                add(c, f"{s['name']}.{s['namespace']}.svc")
    out = []
    for (engine, value), e in sorted(found.items()):
        h = addr_host(value)
        out.append({"role": engine, "address": value, "referencedBy": sorted(e["referencedBy"]), "configGroups": sorted(e["configGroups"]),
                    "namespace": svc_ns(h), "public": locate(value, svc_names, node_ips)["location"] == "public-internet",
                    "productHealth": status[engine].get("health") if engine in status else None})
    missing_engines = [c for c in comps if c not in {x["role"] for x in out}]
    if missing_engines:
        missing("storage", f"addresses of data services the product reports ({', '.join(missing_engines)})", "no deployment setting or product setting names them and no service in the platform namespace was read")
    return out, sorted(platform)


def build_storage(objs, workloads, configmaps, product, services, node_ips):
    used = {}
    for w in workloads:
        for v in w["volumes"]:
            if v["type"] == "persistentVolumeClaim":
                used.setdefault((w["namespace"], v["detail"]), []).append(w["id"])
    pvs = {(o.get("metadata") or {}).get("name"): o for o in of_kind(objs, "PersistentVolume")}
    pvcs = []
    for o in of_kind(objs, "PersistentVolumeClaim"):
        md, spec, st = o.get("metadata") or {}, o.get("spec") or {}, o.get("status") or {}
        pv = (pvs.get(spec.get("volumeName")) or {}).get("spec") or {}
        pvcs.append({"namespace": md.get("namespace"), "name": md.get("name"), "size": (st.get("capacity") or {}).get("storage") or ((spec.get("resources") or {}).get("requests") or {}).get("storage"),
                     "storageClass": spec.get("storageClassName"), "accessModes": spec.get("accessModes"), "phase": st.get("phase"), "volume": spec.get("volumeName"),
                     "pvPath": (pv.get("hostPath") or pv.get("local") or {}).get("path"), "reclaimPolicy": pv.get("persistentVolumeReclaimPolicy"),
                     "usedBy": used.get((md.get("namespace"), md.get("name")), [])})
    # 데이터 서비스: 설치가 보고 · 설정한 주소(build_data_services) + 제품이 보고한 상태
    data_services, platform = build_data_services(configmaps, workloads, services, product, {s["name"] for s in services}, node_ips)
    return {"pvcs": pvcs, "storageClasses": sorted({p["storageClass"] for p in pvcs if p["storageClass"]}),
            "dataServices": data_services, "platformNamespaces": platform,
            "hostPathVolumes": [{"workload": w["id"], "path": v["detail"]} for w in workloads for v in w["volumes"] if v["type"] == "hostPath"],
            "emptyDirLimits": [{"workload": w["id"], "volume": v["name"], "limit": v["detail"]} for w in workloads for v in w["volumes"] if v["type"] == "emptyDir" and v["detail"]]}


def app_view(a):
    md, spec, st = a.get("metadata") or {}, a.get("spec") or {}, a.get("status") or {}
    src = spec.get("source") or {}
    op = st.get("operationState") or {}
    return {"name": md.get("name"), "namespace": md.get("namespace"), "project": spec.get("project"), "destinationNamespace": (spec.get("destination") or {}).get("namespace"),
            "repo": URL_USERINFO.sub(r"://\1:<set>@", str(src.get("repoURL") or "")), "path": src.get("path"), "targetRevision": src.get("targetRevision"),
            "valueFiles": (src.get("helm") or {}).get("valueFiles"), "autoSync": bool((spec.get("syncPolicy") or {}).get("automated")),
            "sync": (st.get("sync") or {}).get("status"), "health": (st.get("health") or {}).get("status"), "revision": (st.get("sync") or {}).get("revision"),
            "reconciledAt": st.get("reconciledAt"), "lastOperation": {"phase": op.get("phase"), "finishedAt": op.get("finishedAt")},
            "outOfSync": [f"{r.get('kind')}/{r.get('name')}" for r in st.get("resources") or [] if r.get("status") == "OutOfSync"],
            "images": (st.get("summary") or {}).get("images")}


def build_cluster(k8s, pods, workloads, view=None, view_why=None):
    nodes = []
    seen = {n["name"]: n for n in (view or {}).get("nodes") or []}
    for o in of_kind(k8s["objs"], "Node"):
        md, st = o.get("metadata") or {}, o.get("status") or {}
        ni, labels = st.get("nodeInfo") or {}, md.get("labels") or {}
        # GPU 는 장치 회사 이름을 적지 않고 노드가 내놓은 …/gpu 자원을 모두
        pick = ("cpu", "memory", "pods", "ephemeral-storage") + tuple(sorted(k for k in (st.get("capacity") or {}) if str(k).endswith("/gpu")))
        nodes.append({"name": md.get("name"), "roles": sorted(k.split("/", 1)[1] for k in labels if k.startswith("node-role.kubernetes.io/")) or ["<none>"],
                      "internalIP": next((a.get("address") for a in st.get("addresses") or [] if a.get("type") == "InternalIP"), None),
                      "kubeletVersion": ni.get("kubeletVersion"), "osImage": ni.get("osImage"), "kernelVersion": ni.get("kernelVersion"),
                      "containerRuntime": ni.get("containerRuntimeVersion"), "architecture": ni.get("architecture"),
                      "capacity": {k: (st.get("capacity") or {}).get(k) for k in pick}, "allocatable": {k: (st.get("allocatable") or {}).get(k) for k in pick},
                      "labels": labels, "taints": (o.get("spec") or {}).get("taints") or [], "unschedulable": bool((o.get("spec") or {}).get("unschedulable")),
                      "conditions": [{"type": c.get("type"), "status": c.get("status"), "reason": c.get("reason")} for c in st.get("conditions") or []], "source": "kubectl get nodes"})
    ip = next((r["hostIP"] for r in pods if r["hostIP"]), None)
    for h in k8s.get("treeHosts") or []:  # argocd 길: 노드 객체는 못 읽고 트리의 노드 요약만 있다
        si = h.get("systemInfo") or {}
        res = {r.get("resourceName"): r for r in h.get("resourcesInfo") or []}
        cpu, mem = res.get("cpu") or {}, res.get("memory") or {}
        req_cpu = (cpu.get("requestedByApp") or 0) + (cpu.get("requestedByNeighbors") or 0)
        req_mem = ((mem.get("requestedByApp") or 0) + (mem.get("requestedByNeighbors") or 0)) // 1000
        nodes.append({"name": h.get("name"), "roles": None, "internalIP": ip, "kubeletVersion": si.get("kubeletVersion"), "osImage": si.get("osImage"),
                      "kernelVersion": si.get("kernelVersion"), "containerRuntime": si.get("containerRuntimeVersion"), "architecture": si.get("architecture"),
                      "capacity": {"cpu": str((cpu.get("capacity") or 0) // 1000), "memory": str((mem.get("capacity") or 0) // 1000), "pods": None},
                      "allocatable": None,
                      "requested": {"cpuMilli": req_cpu, "memoryBytes": req_mem,
                                    "cpuPctOfCapacity": round(100 * req_cpu / cpu["capacity"], 1) if cpu.get("capacity") else None,
                                    "memoryPctOfCapacity": round(100 * req_mem * 1000 / mem["capacity"], 1) if mem.get("capacity") else None},
                      "swapBytes": (si.get("swap") or {}).get("capacity"), "labels": None, "taints": None, "conditions": None, "source": "argocd resource-tree hosts"})
        if h.get("name") in seen:
            view_node(nodes[-1], seen[h.get("name")])
            missing("cluster", f"node {h.get('name')}: roles, labels", "Node objects are not readable through ArgoCD and the product cluster api does not return them; needs kubectl")
        else:
            missing("cluster", f"node {h.get('name')}: roles, labels, taints, conditions, allocatable, GPU capacity",
                    "Node objects are not readable through ArgoCD; needs kubectl" + (f" ({view_why})" if view_why else ""))
    # 클러스터 길로 읽지 못한 노드는 Prometheus 의 노드 상태만으로
    for name in sorted(set(seen) - {n["name"] for n in nodes}):
        c = seen[name]
        nodes.append({"name": name, "roles": None, "internalIP": None, "kubeletVersion": c.get("kubelet_version"), "osImage": c.get("os_image"), "kernelVersion": c.get("kernel_version"),
                      "containerRuntime": c.get("container_runtime"), "architecture": None, "capacity": {}, "allocatable": None, "labels": None, "source": None})
        view_node(nodes[-1], c)
        missing("cluster", f"node {name}: roles, labels", "no cluster route read Node objects and the product cluster api does not return them; needs kubectl")
    gpu_req = sum(gpu_request(w) * max(len(w["pods"]), 1) for w in workloads)
    return {"name": INSTALL.get("cluster") or INSTALL.get("name"), "serverVersion": k8s.get("serverVersion"), "nodes": nodes, "nodeCount": len(nodes), "gpuRequestedByPods": gpu_req,
            "namespacesSeen": sorted({w["namespace"] for w in workloads if w["namespace"]}),
            "argocdCache": k8s.get("cache"), "source": "kubectl" if k8s["route"] in FULL_VIEW else "+".join(x for x in ("argocd-api" if k8s["route"] == "argocd" else None, PROM if seen else None) if x) or None}


# ---------------------------------------------------------------- 호스트 · 모델 서빙 · 샌드박스 (product 가 채우는 부분)

def product_host(product, node_name, ip, view=None):
    """ssh 가 없을 때의 호스트 한 칸: 제품이 보고한 노드 CPU · 메모리 · 디스크와 제품 모델 서버가 본 GPU."""
    ss, sv, be = product.get("systemStatus") or {}, product.get("servingStatus") or {}, product.get("servingBackends") or {}
    dcgm = {str(g.get("gpu")): g for g in (view or {}).get("gpus") or [] if g.get("node") == node_name}
    if not ss and not sv:
        return None
    cpu, mem = ss.get("cpu") or {}, ss.get("memory") or {}
    disks = {}
    for d in ss.get("disk") or []:
        row = disks.setdefault(d.get("device"), {"device": d.get("device"), "fstype": d.get("fstype"), "totalBytes": d.get("total"), "usedBytes": d.get("used"),
                                                 "freeBytes": d.get("free"), "usedPct": d.get("percent"), "seenAtMounts": []})
        row["seenAtMounts"].append(d.get("mountpoint"))
    pci = [g.get("pci_bus_id") for g in (be.get("gpu_info") or {}).get("all_gpus") or []]
    gpus = []
    for i, g in enumerate((sv.get("gpu_info") or {}).get("gpus") or []):
        tot, used = g.get("memory_total_gb"), g.get("memory_used_gb")
        d = dcgm.get(str(g.get("id"))) or {}
        # 제품의 utilization_pct 는 메모리 사용률과 같은 값으로 온다(연산 사용률이 아니다). 연산 사용률 · 온도는 클러스터 현황 API(DCGM)에서만
        gpus.append({"index": g.get("id"), "name": g.get("device_name"), "memoryTotalGb": tot, "memoryUsedGb": used, "memoryFreeGb": g.get("memory_free_gb"),
                     "memoryUsedPct": round(100 * used / tot, 1) if tot and used is not None else None, "utilizationPct": d.get("utilization_pct"),
                     "reportedUtilizationPct": g.get("utilization_pct"), "temperatureC": d.get("temperature_c"), "pciBusId": pci[i] if i < len(pci) else None})
    measured = bool(gpus) and all(g["utilizationPct"] is not None for g in gpus)
    up = ss.get("uptime")
    host = {"name": node_name, "ip": ip, "source": "product admin api (/api/admin/system/status and /api/model-serving/status, as seen from the pods that answer them)"
                                                   + ("; GPU utilization and temperature from the product cluster api (DCGM)" if measured else ""),
            "cpuCount": cpu.get("core_count"), "cpuUsagePct": cpu.get("usage_percent"), "loadAvg": cpu.get("load_average"),
            "memory": {"totalBytes": mem.get("total"), "usedBytes": mem.get("used"), "availableBytes": mem.get("available"), "usedPct": mem.get("percent")} if mem else None,
            "disks": list(disks.values()) if ss else None,
            # 이 칸은 가동 시간이 아니라 시각(epoch 초)으로 온다
            "bootTime": datetime.fromtimestamp(up, timezone.utc).isoformat() if isinstance(up, (int, float)) and up > 1e9 else None,
            "gpus": gpus if sv else None, "gpuProcesses": None, "modelProcesses": None, "listening": None, "interfaces": None}
    missing("hosts", "per-process GPU memory, " + ("" if measured else "GPU compute utilization and temperature, ") + "host network interfaces, model-server processes outside Kubernetes",
            "needs nvidia-smi / ps on the host (ssh route)")
    return host


def documented_host():
    """설치 파일 hostDoc 이 가리키는 머신 표의 그 줄에 적힌 하드웨어 · 버전. 실측과 따로 둔다(source: document)."""
    hd = INSTALL.get("hostDoc") or {}
    doc = Path(hd["file"]) if hd.get("file") else None
    if not doc or not doc.is_file() or not HOST_IP:
        return None
    for i, line in enumerate(doc.read_text(encoding="utf-8").splitlines(), 1):
        cols = [re.sub(r"[*`]", "", c).strip() for c in line.split("|")]
        if len(cols) >= 6 and cols[1].startswith(hd.get("row", "")) and HOST_IP in cols[2]:
            return {"source": "document", "ref": f"{doc}:{i}", "hardware": cols[3], "kubernetes": cols[4]}
    return None


def locate(url, service_names, node_ips):
    """주소가 어디를 가리키나: in-cluster / internal-network / public-internet (+ 세부)."""
    u = urllib.parse.urlsplit(url if "://" in url else "http://" + url)
    host = u.hostname or ""
    port = u.port or (443 if u.scheme == "https" else 80)
    base = {"host": host, "port": port, "scheme": u.scheme}
    if host in ("localhost", "127.0.0.1", "0.0.0.0"):
        return {**base, "location": "in-cluster", "detail": "pod-local (same pod as the caller)"}
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None:
        if host in node_ips:
            return {**base, "location": "internal-network", "detail": "cluster node address (a process on the node, outside or beside Kubernetes)"}
        return {**base, "location": "internal-network" if ip.is_private else "public-internet", "detail": "private IP on another host" if ip.is_private else "public IP"}
    if host.endswith(".svc.cluster.local") or host.endswith(".svc") or "." not in host:
        svc = host.split(".")[0]
        return {**base, "location": "in-cluster", "detail": "cluster service" if svc in service_names else "service name that is not among the services read"}
    return {**base, "location": "public-internet", "detail": "company domain (public DNS)" if COMPANY_DOMAINS and host.endswith(COMPANY_DOMAINS) else "third-party service"}


def short_model(name):
    m = re.search(r"models--([^/]+)--([^/]+)/snapshots", str(name or ""))
    return f"{m.group(1)}/{m.group(2)}" if m else str(name or "").rsplit("/", 1)[-1]


def gpu_request(w):
    """워크로드가 요청하는 GPU 수: 컨테이너마다 자원 이름이 …/gpu 인 한도 · 요청 중 큰 값(장치 회사 이름을 적지 않는다)."""
    def n(res):
        return sum(int(float(v or 0)) for k, v in (res or {}).items() if str(k).endswith("/gpu"))
    return sum(max(n(c["limits"]), n(c["requests"])) for c in w["containers"] if not c.get("init"))


def model_config(product):
    """제품 설정에서 모델 서빙 주소를 담는 칸을 이 설치가 말하는 것으로 가른다(묶음 이름 목록을 적지 않는다).
    - LLM 제공사: /api/llm/status 의 제공사 이름과 모델 카탈로그의 제공사 이름. 설정 묶음(config_path 첫 마디)이 그 이름이거나 그 이름으로 시작하는 칸(aws.bedrock_*)을 가지면 그 제공사의 묶음
    - 선택 범위: 값이 문자열인 「…provider」 칸이 있는 범위(stt · embedding.reranker …). 그 아래 마디가 주소의 제공사이고 그 칸의 값이 고른 제공사
    - 그 밖의 묶음은 LLM 제공사 이름을 아래 마디로 품으면(vast.vllm.*) LLM 묶음, 선택 범위 아래 제공사 이름과 같으면(embedding.reranker.huggingface) 용도를 모르는 모델 묶음
    돌려주는 값: 주소 칸 하나 → {kind, provider, statusKey, scope, selected} 를 주는 함수."""
    rows = ((product.get("config") or {}).get("persistent_summary") or {}).get("configs") or []
    llm = product.get("llmStatus") or {}
    catalog = (product.get("llmCatalog") or {}).get("items") or []
    status_keys = {str(k).lower() for k in (llm.get("providers") or {})}
    llm_names = status_keys | {str(c.get("provider") or "").lower() for c in catalog} - {""}
    paths = [str(r.get("config_path") or "").lower().split(".") for r in rows]
    scopes = {}
    for r in rows:
        seg = str(r.get("config_path") or "").lower().split(".")
        if len(seg) >= 2 and seg[-1].endswith("provider") and isinstance(r.get("current_value"), str):
            scopes[".".join(seg[:-1])] = r.get("current_value")
    sub = {p[len(sc.split("."))] for sc in scopes for p in paths if len(p) > len(sc.split(".")) + 1 and ".".join(p[:len(sc.split("."))]) == sc
           and ".".join(p[:len(sc.split(".")) + 1]) not in scopes}
    by_group = {}
    for p in paths:
        by_group.setdefault(p[0], []).append(p)

    def status_key(group):
        """묶음 → 상태 보고의 제공사 이름: 같은 이름, 없으면 묶음의 칸 이름이 「<제공사>_」 로 시작하는 것(aws.bedrock_endpoint_url → bedrock)."""
        if group in status_keys:
            return group
        leaves = {p[1] for p in by_group.get(group, []) if len(p) == 2}
        return next((k for k in sorted(status_keys) if any(f.startswith(k + "_") for f in leaves)), None)

    def classify(path):
        seg = path.lower().split(".")
        scope = max((sc for sc in scopes if ".".join(seg[:len(sc.split("."))]) == sc and len(seg) > len(sc.split("."))), key=len, default=None)
        if scope:
            n = len(scope.split("."))
            provider = seg[n] if len(seg) > n + 1 else scope.split(".")[-1]
            sel = scopes[scope]
            return {"kind": scope.split(".")[-1], "provider": provider, "statusKey": None, "scope": scope,
                    "active": {"selectedProvider": sel, "selected": str(sel or "").lower() == provider or str(sel or "").lower().startswith(provider + "_")}}
        group = seg[0]
        sk = status_key(group)
        if group in llm_names or sk:
            return {"kind": "llm", "provider": group, "statusKey": sk or group, "scope": group, "active": None}
        if any(x in llm_names for p in by_group.get(group, []) for x in p[1:-1]):
            return {"kind": "llm", "provider": group, "statusKey": None, "scope": group, "active": None}
        if group in sub:
            return {"kind": "other", "provider": group, "statusKey": None, "scope": group, "active": None}
        return None

    def group_enabled(group):
        """묶음의 켜짐 칸(…is_available · …enabled, 참거짓)이 있으면 그 값."""
        v = next((r.get("current_value") for r in rows if str(r.get("config_path") or "").lower().split(".")[0] == group
                  and re.fullmatch(r"(is_)?(available|enabled)", str(r.get("config_path") or "").lower().split(".")[-1]) and isinstance(r.get("current_value"), bool)), None)
        return {"enabled": v} if v is not None else None

    return classify, group_enabled, status_keys


def build_model_serving(product, workloads, services, node_names, node_ips, host):
    out = []
    svc_names = {s["name"] for s in services}
    rows = ((product.get("config") or {}).get("persistent_summary") or {}).get("configs") or []
    catalog = (product.get("llmCatalog") or {}).get("items") or []
    llm = product.get("llmStatus") or {}
    classify, group_enabled, status_keys = model_config(product)
    groups = {str(r.get("config_path") or "").lower().split(".")[0] for r in rows}

    def cat_ref(group, status_key=None):
        """설정 묶음 → 모델 카탈로그의 제공사. 이름이 같거나 상태 보고 이름이 같은 것, 없으면 다른 묶음 · 제공사가 차지하지 않은 카탈로그 제공사 중 모델 이름이 묶음 이름으로 시작하는 것(gemini → google)."""
        names = {group, status_key} - {None}
        items = [c for c in catalog if str(c.get("provider") or "").lower() in names]
        if not items:
            free = {str(c.get("provider")) for c in catalog if str(c.get("provider") or "").lower() not in status_keys | groups and str(c.get("model_id") or "").lower().startswith(group)}
            items = [c for c in catalog if str(c.get("provider")) in free] if len(free) == 1 else []
        provider = str(items[0].get("provider")) if items else group
        if not items:
            return {"source": "product admin api /api/admin/llm-catalog", "provider": provider, "catalogIds": [], "pg": None}
        return {"source": "product admin api /api/admin/llm-catalog", "provider": provider, "catalogIds": [c.get("id") for c in items],
                "models": [{"id": c.get("id"), "model": c.get("model_id"), "enabled": c.get("enabled"), "agents": c.get("workflow_count")} for c in items],
                "enabledModels": sum(1 for c in items if c.get("enabled")), "agents": sum(int(c.get("workflow_count") or 0) for c in items), "pg": None}

    # 1) 모델을 올리는 워크로드: 이름이 아니라 설치가 말하는 것으로 고른다.
    #    제품 모델 서버가 보고한 파드(/api/cluster/servers)가 든 워크로드, 모델 주소(설정 · 카탈로그)가 가리키는 서비스가 고르는 워크로드, GPU 를 요청하는 워크로드
    servers = (product.get("clusterServers") or {}).get("servers") or []
    by_pod = {p["name"]: w for w in workloads for p in w["pods"]}
    model_urls = [r.get("current_value") for r in rows if isinstance(r.get("current_value"), str) and re.match(r"https?://", r["current_value"]) and classify(str(r.get("config_path") or ""))]
    model_urls += [(c.get("capabilities") or {}).get("base_url") for c in catalog if isinstance((c.get("capabilities") or {}).get("base_url"), str)]
    why = {}
    for s in servers:
        if by_pod.get(s.get("pod_name")):
            why.setdefault(by_pod[s["pod_name"]]["id"], "pod reported by the product model server (/api/cluster/servers)")
    for u in model_urls:
        loc = locate(u, svc_names, node_ips)
        if loc["location"] == "in-cluster":
            for w in workloads_of_host(loc["host"], services, workloads):
                why.setdefault(w["id"], "a model address in the product config or catalog points at its service")
    for w in workloads:
        if gpu_request(w):
            why.setdefault(w["id"], "requests GPUs")
    serving_wl = [w for w in workloads if w["id"] in why]
    for w in serving_wl:
        svc = next((s for s in services if s["namespace"] == w["namespace"] and s.get("selector") and all(w["podLabels"].get(k) == v for k, v in s["selector"].items())), None)
        port = (svc["ports"][0]["port"] if svc and svc["ports"] else None)
        out.append({"id": f"runtime/{w['id']}", "kind": "serving-runtime", "provider": w["name"], "model": None,
                    "baseUrl": f"http://{svc['name']}.{w['namespace']}.svc:{port}" if svc else None,
                    "location": "in-cluster", "detail": "serving workload", "servingBecause": why[w["id"]],
                    "runsOn": {"workload": w["id"], "nodes": w["nodes"], "pods": [p["name"] for p in w["pods"]], "gpuRequest": gpu_request(w),
                               "runtimeClass": w["runtimeClass"], "nodeSelector": w["nodeSelector"]},
                    "images": [c["image"] for c in w["containers"]], "args": w["containers"][-1]["args"], "source": "workload spec"})
    loaded_rows = []
    loaded = dict(((product.get("servingList") or {}).get("models") or {}))
    for s in servers:
        wl = by_pod.get(s.get("pod_name"))
        for lm in s.get("loaded_models") or []:
            full = loaded.get(lm.get("name")) or {}
            e = {"id": f"{wl['name'] if wl else 'model-server'}/{short_model(lm.get('name'))}", "kind": lm.get("model_type"), "provider": wl["name"] if wl else None, "runtime": lm.get("backend"),
                 "model": short_model(lm.get("name")), "modelPath": lm.get("name"), "baseUrl": full.get("endpoint"), "port": full.get("port"), "location": "in-cluster",
                 "detail": "process inside the product model server pod, reached through its service",
                 "state": lm.get("state"), "isRunning": full.get("is_running"), "maxModelLen": lm.get("max_model_len"),
                 "startedAt": datetime.fromtimestamp(full["started_at"], timezone.utc).isoformat() if isinstance(full.get("started_at"), (int, float)) else None,
                 "runsOn": {"node": s.get("node"), "pod": s.get("pod_name"), "workload": wl["id"] if wl else None,
                            "gpuIds": full.get("gpu_ids"), "podGpuCount": (s.get("gpu") or {}).get("count")},
                 "source": "product admin api /api/cluster/servers + /api/management/list", "modelConfigRef": None}
            out.append(e)
            loaded_rows.append(e)
    if product and not servers:
        missing("modelServing", "models loaded by the product model server", "product api /api/cluster/servers returned no server")

    def on_runtime(loc, model):
        """주소가 서빙 워크로드의 서비스를 가리킬 때: 그 이름으로 올라 있는 모델과, 그 포트에서 지금 도는 모델."""
        ids = {w["id"] for w in workloads_of_host(loc["host"], services, serving_wl)} if loc["location"] == "in-cluster" else set()
        if not ids:
            return {}
        mine = [e for e in loaded_rows if (e.get("runsOn") or {}).get("workload") in ids]
        by_model = next((e["id"] for e in mine if model and (e.get("modelPath") == model or e.get("model") == short_model(model))), None)
        return {"servedBy": by_model, "modelLoaded": bool(by_model), "portServes": next((e["id"] for e in mine if e.get("port") == loc["port"]), None)}

    # 2) 제품 설정이 가리키는 주소(*_URL · *_ENDPOINT). 같은 묶음의 모델 이름 · 키 유무 · 지금 고른 제공사를 붙인다
    covered = set()
    for r in rows:
        path, value = str(r.get("config_path") or ""), r.get("current_value")
        if not isinstance(value, str) or not re.match(r"https?://", value):
            continue
        cl = classify(path)
        if not cl:
            continue
        seg = path.split(".")
        parent = ".".join(seg[:-1])
        sib = [x for x in rows if str(x.get("config_path") or "").startswith(parent + ".")]
        model = next((x.get("current_value") for x in sib if re.search(r"model(_name|_default)?$|image_text_model_name$", str(x.get("config_path")).split(".")[-1])
                      and "provider" not in str(x.get("config_path")).split(".")[-1]), None)
        key = next((x for x in sib if re.search(r"api_key$", str(x.get("config_path")))), None)
        if cl["kind"] == "llm" and cl["statusKey"] in status_keys:
            st = {str(k).lower(): v for k, v in (llm.get("providers") or {}).items()}.get(cl["statusKey"]) or {}
            active = {"configured": st.get("configured"), "enabled": st.get("enabled"), "available": st.get("available"), "default": str(llm.get("current_provider") or "").lower() == cl["statusKey"]}
            covered.add(cl["statusKey"])
        else:
            # 상태 보고에 없는 묶음은 그 묶음의 켜짐 칸, 없으면 모름(None)
            active = cl["active"] or group_enabled(seg[0].lower())
        loc = locate(value, svc_names, node_ips)
        on_node = loc["host"] in node_ips
        wl = workloads_of_host(loc["host"], services, serving_wl) if loc["location"] == "in-cluster" else []
        out.append({"id": f"config/{path}", "kind": cl["kind"], "provider": cl["provider"], "model": model or None, "baseUrl": URL_USERINFO.sub(r"://\1:<set>@", value), **loc,
                    "active": active, "apiKeySet": (mask("api_key", key.get("current_value")) == "<set>" or bool(key.get("has_value"))) if key else None,
                    "configKey": r.get("env_name"), "configScope": cl["scope"], **on_runtime(loc, model),
                    "runsOn": ({"node": node_names[0] if node_names else None, "note": "process on the cluster node; which process and GPU is readable only on the host"} if on_node else
                               ({"workload": wl[0]["id"]} if wl else None)),
                    "source": "product admin api /api/config/persistent",
                    "modelConfigRef": cat_ref(seg[0].lower(), cl["statusKey"]) if cl["kind"] == "llm" else {"source": "product admin api /api/config/persistent", "configPath": parent, "pg": None}})
    # 3) 주소가 설정에 없는 LLM 제공자(코드 기본값 · CLI)
    for p, st in (llm.get("providers") or {}).items():
        if str(p).lower() not in covered:
            out.append({"id": f"provider/{p}", "kind": "llm", "provider": p, "model": None, "baseUrl": None, "location": "unknown", "detail": "no base URL in product config (built-in default or CLI)",
                        "active": {"configured": st.get("configured"), "enabled": st.get("enabled"), "available": st.get("available"), "default": llm.get("current_provider") == p},
                        "source": "product admin api /api/llm/status", "modelConfigRef": cat_ref(str(p).lower(), str(p).lower())})
    # 4) 카탈로그에 모델별로 따로 적힌 주소
    for c in catalog:
        url = (c.get("capabilities") or {}).get("base_url")
        if isinstance(url, str) and re.match(r"https?://", url):
            loc = locate(url, svc_names, node_ips)
            out.append({"id": f"catalog/{c.get('id')}", "kind": "llm", "role": (c.get("capabilities") or {}).get("kind"), "provider": c.get("provider"), "model": c.get("model_id"),
                        "baseUrl": URL_USERINFO.sub(r"://\1:<set>@", url), **loc, **on_runtime(loc, c.get("model_id")),
                        "active": {"enabled": c.get("enabled")}, "apiKeySet": bool(str((c.get("capabilities") or {}).get("api_key") or "").strip()),
                        "source": "product admin api /api/admin/llm-catalog (capabilities.base_url)",
                        "modelConfigRef": {"source": "product admin api /api/admin/llm-catalog", "provider": c.get("provider"), "catalogIds": [c.get("id")], "agents": c.get("workflow_count"), "pg": None}})
    # 5) 호스트에서 본 모델 서버 프로세스(ssh 길에서만)
    for p in (host or {}).get("modelProcesses") or []:
        a = p["args"]
        g = next((x for x in (host.get("gpuProcesses") or []) if x["pid"] == p["pid"]), None)
        out.append({"id": f"process/{p['pid']}", "kind": "process", "provider": "host process", "model": (re.search(r"--served-model-name[= ](\S+)", a) or re.search(r"--model[= ](\S+)", a) or [None, None])[1],
                    "port": (re.search(r"--port[= ](\d+)", a) or [None, None])[1], "location": "internal-network", "detail": "process on the cluster node", "args": a,
                    "runsOn": {"node": host.get("name"), "pid": p["pid"], "pod": g.get("pod") if g else None, "gpu": g.get("gpu") if g else None, "gpuMemoryMiB": g.get("usedMemoryMiB") if g else None},
                    "source": "ssh ps + nvidia-smi"})
    if not rows and product:
        missing("modelServing", "endpoints referenced by product config", "product api /api/config/persistent not readable")
    return out


def node_model_ports(product):
    """제품 설정 · 카탈로그의 모델 주소 중 ssh 로 읽는 노드(설치 파일 ssh.host)를 가리키는 포트: 그 포트에서 듣는 프로세스를 모델 서버로 본다."""
    if not HOST_IP:
        return set()
    classify = model_config(product)[0]
    rows = ((product.get("config") or {}).get("persistent_summary") or {}).get("configs") or []
    urls = [r.get("current_value") for r in rows if isinstance(r.get("current_value"), str) and re.match(r"https?://", r["current_value"]) and classify(str(r.get("config_path") or ""))]
    urls += [(c.get("capabilities") or {}).get("base_url") for c in (product.get("llmCatalog") or {}).get("items") or [] if isinstance((c.get("capabilities") or {}).get("base_url"), str)]
    out = set()
    for u in urls:
        p = urllib.parse.urlsplit(u)
        if p.hostname == HOST_IP:
            out.add(p.port or (443 if p.scheme == "https" else 80))
    return out


def build_sandbox(objs, workloads, configmaps, policies, product, route, services, all_policies=False):
    sb = product.get("sandboxes") or {}
    # 러너(제어 워크로드): 이름으로 찾지 않는다. 제품 샌드박스 응답이 말하는 제어 파드가 든 워크로드,
    # 없으면 제품의 샌드박스 주소 설정(설정 이름에 sandbox 가 든 URL: 제품 설정 · 배포 설정)이 가리키는 서비스가 고르는 워크로드
    ctl = sb.get("pod")
    control = [w for w in workloads if w["kind"] != "Pod" and ctl and any(p["name"] == ctl for p in w["pods"])]
    found_by = "product sandbox response (control pod)" if control else None
    if not control:
        rows = ((product.get("config") or {}).get("persistent_summary") or {}).get("configs") or []
        urls = [r.get("current_value") for r in rows if re.search("sandbox", f"{r.get('config_path')} {r.get('env_name')}", re.I) and isinstance(r.get("current_value"), str) and "://" in r["current_value"]]
        urls += [v for cm in configmaps for k, v in cm["data"].items() if re.search("sandbox", k, re.I) and isinstance(v, str) and "://" in v]
        hosts = {urllib.parse.urlsplit(u).hostname for u in urls} - {None}
        control = list({w["id"]: w for h in hosts for w in workloads_of_host(h, services, workloads) if w["kind"] != "Pod"}.values())
        found_by = "product sandbox address setting" if control else None
    if not control:
        missing("sandbox", "sandbox runner workload", "the product sandbox response names no control pod among the workloads read and no sandbox address setting points at a service read")
    sa = {w["serviceAccount"] for w in control}
    bindings = [o for o in of_kind(objs, "RoleBinding", "ClusterRoleBinding") if any(s.get("kind") == "ServiceAccount" and s.get("name") in sa for s in o.get("subjects") or [])]
    role_names = {(b.get("roleRef") or {}).get("name") for b in bindings}
    rules = [{"role": ref(o), "rules": [{"apiGroups": r.get("apiGroups"), "resources": r.get("resources"), "verbs": r.get("verbs")} for r in o.get("rules") or []]}
             for o in of_kind(objs, "Role", "ClusterRole") if (o.get("metadata") or {}).get("name") in role_names]
    # 러너 자신의 설정: 러너 컨테이너가 읽는 ConfigMap 과 직접 적은 환경 값(비밀값은 이미 가려져 있다)
    cfg = {}
    for w in control:
        names = {e["name"] for c in w["containers"] for e in c["envFrom"] if e["kind"] == "configMap"}
        for cm in configmaps:
            if cm["namespace"] == w["namespace"] and cm["name"] in names:
                cfg.update(cm["data"])
        cfg.update({e["name"]: e["value"] for c in w["containers"] for e in c["env"] if "value" in e and e.get("value") is not None})
    sb_workers = {p.get("pod") for p in sb.get("pods") or []}
    live_workers = [w for w in workloads if w["kind"] == "Pod" and w["name"] in sb_workers]
    out = {
        "control": [{k: w[k] for k in ("id", "replicas", "hpa", "serviceAccount", "automountServiceAccountToken", "hostNetwork", "hostPID", "podSecurityContext", "volumes", "networkPolicies", "nodes")}
                    | {"containers": [{k: c[k] for k in ("container", "image", "requests", "limits", "securityContext")} for c in w["containers"]]} for w in control],
        "controlFoundBy": found_by,
        "controlRbac": rules,
        "config": cfg,
        "workers": None, "workerSpec": None,
        "networkPoliciesSelectingWorkers": None,
        "egressControl": None,
    }
    if sb:
        out["workers"] = {"source": "product admin api /api/agentflow/geny-resources/sandboxes", "enabled": sb.get("enabled"), "role": sb.get("role"), "namespace": sb.get("namespace"),
                          "countNow": sb.get("pod_count"), "unreachable": sb.get("unreachable_count"), "idleTtlSec": sb.get("worker_idle_ttl_s"), "workspaces": sb.get("workspace_count"),
                          "appsRunning": sb.get("apps_running"), "memoryUsedBytes": sb.get("memory_used"), "memoryLimitBytes": sb.get("memory_limit"),
                          "coresUsed": sb.get("cores_used"), "coresLimit": sb.get("cores_limit"), "overCapPods": len(sb.get("over_cap_pods") or []),
                          # 사람 이름은 버리고 번호만 남긴다
                          "pods": [{"pod": p.get("pod"), "ownerId": p.get("owner"), "phase": p.get("phase"), "ready": p.get("ready"), "ageSec": p.get("age_s"), "idleSec": p.get("idle_s"), "busy": p.get("busy"),
                                    "memory": {k: (p.get("memory") or {}).get(k) for k in ("used", "limit", "peak")}, "cpu": {k: (p.get("cpu") or {}).get(k) for k in ("cores_used", "limit_cores")},
                                    "workspaceBytesUsed": p.get("bytes_used"), "workspaceBytesCap": p.get("bytes_cap"), "workspaces": len(p.get("workspaces") or []),
                                    "appsRunning": p.get("apps_running"), "snapshotStore": p.get("snapshot_store")} for p in sb.get("pods") or []]}
    else:
        missing("sandbox", "worker pods (count, limits, usage)", "product api /api/agentflow/geny-resources/sandboxes not readable")
    if live_workers:
        out["workerSpec"] = [{k: w[k] for k in ("id", "serviceAccount", "automountServiceAccountToken", "hostNetwork", "hostPID", "hostIPC", "runtimeClass", "podSecurityContext", "volumes", "networkPolicies", "podLabels")}
                             | {"containers": [{k: c[k] for k in ("container", "image", "requests", "limits", "securityContext")} for c in w["containers"]]} for w in live_workers]
        out["networkPoliciesSelectingWorkers"] = sorted({p["name"] for w in live_workers for p in w["networkPolicies"]})
        out["egressControl"] = "restricted by NetworkPolicy" if all(any("Egress" in p["policyTypes"] for p in w["networkPolicies"]) for w in live_workers) else "no egress NetworkPolicy selects the worker pods"
    else:
        # 워커 네임스페이스: 제품 응답, 없으면 러너 설정의 …NAMESPACE 값(하나일 때), 없으면 설치 파일 namespaces.product. 이름을 지어 채우지 않는다
        cfg_ns = {v for k, v in cfg.items() if k.upper().endswith("NAMESPACE") and isinstance(v, str) and v not in ("<set>", "<empty>", "")}
        ns = sb.get("namespace") or (next(iter(cfg_ns)) if len(cfg_ns) == 1 else None) or PRODUCT_NS
        out["workerNamespace"] = ns
        if ns:
            in_ns = [p["name"] for p in policies if p["namespace"] == ns]
            out["networkPoliciesInWorkerNamespace"] = in_ns
            scope = "" if all_policies else " among the ArgoCD-managed resources read (a policy created outside ArgoCD would not be visible on this route)"
            out["egressControl"] = (f"no NetworkPolicy in namespace {ns}{scope}" if not in_ns
                                    else f"namespace {ns} has NetworkPolicies {in_ns}; worker pod labels were not readable, so whether they select the workers is unknown")
        else:
            out["networkPoliciesInWorkerNamespace"] = None
            missing("sandbox", "worker namespace", "the product sandbox response, the runner config and the install file do not say it")
        missing("sandbox", "worker pod spec (securityContext, hostNetwork, hostPath, labels)",
                "worker pods are created by the control pod through the Kubernetes API and are outside ArgoCD; needs kubectl" if route != "ssh" else "no worker pod is running now")
    return out


# 모델 카탈로그 표 이름(제품 판의 사실): 이 표를 읽는 서비스가 카탈로그에 적힌 모델 주소를 부른다
CATALOG_TABLE = "llm_model_catalog"


def git(repo, *args):
    p = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    return p.returncode, p.stdout


def serving_callers(workloads, model_serving, state):
    """서빙 주소 설정 키 → 그 키를 읽는 워크로드(주기마다 이 설치에서 다시 정한다).
    - 서비스와 가지: 워크로드 컨테이너 이미지 <레지스트리>/<제품>/<가지>/<서비스>:<태그> 의 마지막 두 마디. 저장소 모음 폴더(OPS_INTEL_REPOS · 설치 파일 repos)에 그 이름의 저장소가 있는 것만 제품 서비스다
    - 그 가지의 원격 참조(없으면 같은 이름의 로컬 가지) 코드(*.py · *.rs · *.ts)에서 키 이름을 찾는다
    - 이 설치의 화면 계약을 만든 커밋(screens.json head)을 가진 저장소는 설정을 보여 주는 화면이라 호출 서비스가 아니다
    - 찾은 키를 모두 적고 있는 서비스는 설정 정의(설정 저장 서비스)다: 다른 서비스가 하나도 읽지 않는 키에서만 호출 서비스로 둔다
    - 모델 카탈로그 주소는 카탈로그 표를 읽는 서비스가 부른다
    저장소 · 가지를 읽지 못한 서비스는 앞 판(원본 폴더 infra.json)의 결과를 그대로 쓰고 kept 와 이유를 남긴다. 앞 판도 없으면 그 서비스는 빠지고 이유가 남는다."""
    keys = sorted({m["configKey"] for m in model_serving if m.get("configKey")})
    repos = install.repos(INSTALL)
    try:
        prev = (json.loads((state / "infra.json").read_text(encoding="utf-8")).get("servingCallers") or {}).get("services") or {}
    except (OSError, ValueError):
        prev = {}
    try:
        screens_head = json.loads((state / "screens.json").read_text(encoding="utf-8")).get("head")
    except (OSError, ValueError):
        screens_head = None
    if not repos:
        why = "no source repos folder (OPS_INTEL_REPOS or install file repos)"
        missing("modelServing", "which service code reads the serving addresses", why + ("; previous result kept" if prev else ""))
    images = {}
    for w in workloads:
        for c in w["containers"]:
            parts = str(c["name"] or "").split("/")
            if c["init"] or len(parts) < 3:
                continue
            one = images.setdefault(parts[-1], {"prefix": "/".join(parts[:-2]), "branches": set(), "workloads": set()})
            one["branches"].add(parts[-2])
            one["workloads"].add(w["id"])
    product_prefixes = {v["prefix"] for n, v in images.items() if repos and (repos / n / ".git").exists()}
    services = {}
    for name, im in sorted(images.items()):
        repo = repos / name if repos else None
        has_repo = bool(repo and (repo / ".git").exists())
        # 제품 서비스가 아닌 이미지(관측 · 외부 도구): 저장소가 없고 제품 이미지 경로도 아니고 앞 판의 서비스도 아니다
        if not has_repo and im["prefix"] not in product_prefixes and name not in prev:
            continue
        info = {"image": f"{im['prefix']}/<branch>/{name}", "branches": sorted(im["branches"]), "workloads": sorted(im["workloads"]), "refs": [], "keys": [], "catalog": False}
        refs = []
        if has_repo:
            remotes = git(repo, "remote")[1].split()
            for br in sorted(im["branches"]):
                ref = next((f"{r}/{br}" for r in remotes if git(repo, "rev-parse", "--verify", "-q", f"refs/remotes/{r}/{br}")[0] == 0), None)
                ref = ref or (br if git(repo, "rev-parse", "--verify", "-q", f"refs/heads/{br}")[0] == 0 else None)
                if ref:
                    refs.append(ref)
        if refs:
            heads = {r: git(repo, "rev-parse", r)[1].strip() for r in refs}
            old = prev.get(name) or {}
            if old.get("heads") == heads and old.get("searched") == keys and old.get("screensHead") == screens_head:
                # 같은 커밋 · 같은 키 · 같은 화면 계약이면 앞 판의 찾은 결과가 그대로다(코드 검색은 저장소마다 수 초가 걸린다)
                info.update({k: old.get(k) for k in ("refs", "keys", "catalog", "ui")})
            else:
                found = set()
                for ref in refs:
                    _rc, txt = git(repo, "grep", "-o", "-h", "-F", *[a for k in keys + [CATALOG_TABLE] for a in ("-e", k)], ref, "--", "*.py", "*.rs", "*.ts")
                    found |= {ln.rsplit(":", 1)[-1].strip() for ln in txt.splitlines() if ln.strip()}
                info.update(refs=[f"{r}@{heads[r][:9]} ({git(repo, 'log', '-1', '--format=%cs', r)[1].strip()})" for r in refs],
                            keys=sorted(found & set(keys)), catalog=CATALOG_TABLE in found,
                            ui=bool(screens_head and git(repo, "cat-file", "-e", f"{screens_head}^{{commit}}")[0] == 0))
            info.update(heads=heads, searched=keys, screensHead=screens_head)
        else:
            why = ("no source repos folder (OPS_INTEL_REPOS or install file repos)" if not repos else
                   f"no repo {name} in the repos folder" if not has_repo else f"branch {', '.join(sorted(im['branches']))} not in repo {name}")
            old = prev.get(name)
            if old and old.get("refs"):
                info.update({k: old.get(k) for k in ("refs", "keys", "catalog", "ui")}, kept=True, why=why + "; previous result kept")
            else:
                info.update(why=why)
            if repos:
                missing("modelServing", f"which code of {name} reads the serving addresses", info["why"])
        services[name] = info
    readers = {n: set(i["keys"]) for n, i in services.items() if not i.get("ui")}
    every = set().union(*readers.values()) if readers else set()
    registry = {n for n, ks in readers.items() if every and ks >= every and len(readers) > 1}
    for n in registry:
        services[n]["registry"] = True

    def pick(names):
        named = [n for n in names if n not in registry] or names
        return sorted({w for n in named for w in services[n]["workloads"]})

    by_key = {k: pick([n for n, ks in readers.items() if k in ks]) for k in keys}
    catalog = pick([n for n, i in services.items() if i.get("catalog") and not i.get("ui")])
    return {"byKey": {k: v for k, v in by_key.items() if v}, "catalog": catalog, "services": services,
            "unmapped": [k for k in keys if not by_key.get(k)]}


# ---------------------------------------------------------------- main

def main():
    sys.stdout.reconfigure(encoding="utf-8")
    paths = install.args()
    out_dir = Path(paths[0]) if paths else install.home() / ".live-raw"
    out_dir.mkdir(parents=True, exist_ok=True)
    # 상태 파일(ArgoCD 세션 · 데이터 동기화가 세션으로 읽어 둔 제품 판 · PostgreSQL 판)은 설치의 원본 폴더에서 읽고 쓴다.
    # 주기는 새 판을 임시 폴더에 받아 확인한 뒤 바꿔 끼우므로, 출력 폴더에서 찾으면 세션 · 제품 판을 못 찾아 매번 다시 로그인하고 서버 · GPU 가 빠진다
    state = install.home() / ".live-raw"
    if not state.is_dir():
        state = out_dir
    t0 = time.time()
    cred = creds()
    # 제품 판을 먼저 읽는다: 호스트 명령이 모델 주소가 가리키는 노드 포트를 쓴다
    product = collect_product(cred, state)
    view, view_why = cluster_view(product)
    # 클러스터 길: 설치 파일 infra.routes 순서(없으면 설치 파일에 적힌 길: kubectl · ssh · argocd). 먼저 되는 길 하나를 쓴다.
    # --no-ssh 는 ssh 를 뺀다(손으로 돌릴 때)
    order = INFRA.get("routes") or [r for r, there in (("kubectl", INFRA.get("kubeconfig") or INFRA.get("context")), ("ssh", JUMP_IP or HOST_IP), ("argocd", ARGOCD)) if there]
    order = [r for r in order if not (r == "ssh" and "--no-ssh" in sys.argv)]
    k8s = None
    for r in order:
        k8s = collect_local() if r == "kubectl" else collect_ssh(cred, node_model_ports(product)) if r == "ssh" else collect_argocd(cred, state) if r == "argocd" else None
        if k8s is not None:
            break
    if k8s is None:
        k8s = {"route": "none", "objs": [], "serverVersion": None, "secrets": None, "top": None, "host": None}
        missing("cluster", "all Kubernetes objects", f"no cluster route worked (tried: {', '.join(order) or 'none configured'})")
    objs = k8s["objs"]

    pods = [pod_row(p) for p in of_kind(objs, "Pod")]
    policies = build_policies(objs)
    workloads = build_workloads(objs, pods, policies)
    configmaps = [{"namespace": (o.get("metadata") or {}).get("namespace"), "name": (o.get("metadata") or {}).get("name"), "argocdApp": o.get("_app"),
                   # 큰 설정 파일(대시보드 · 규칙)은 크기만
                   "data": {k: (mask(k, v) if len(str(v)) <= 400 else f"<{len(str(v))} chars>") for k, v in (o.get("data") or {}).items()}} for o in of_kind(objs, "ConfigMap")]
    secrets = k8s.get("secrets")
    if secrets is None:  # argocd 길: 앱이 관리하는 Secret 과, 워크로드가 가리키는 Secret 이름
        secrets = [{"namespace": (o.get("metadata") or {}).get("namespace"), "name": (o.get("metadata") or {}).get("name"), "type": o.get("type"), "keys": sorted((o.get("data") or {}).keys())} for o in of_kind(objs, "Secret")]
        seen = {(s["namespace"], s["name"]) for s in secrets}
        for w in workloads:
            names = {e["name"] for c in w["containers"] for e in c["envFrom"] if e["kind"] == "secret"} | {e["ref"] for c in w["containers"] for e in c["env"] if e.get("from") == "secret"} \
                    | {v["detail"] for v in w["volumes"] if v["type"] == "secret"} | set(w["imagePullSecrets"])
            for n in sorted(x for x in names if x and (w["namespace"], x) not in seen):
                seen.add((w["namespace"], n))
                secrets.append({"namespace": w["namespace"], "name": n, "type": None, "keys": None, "note": "referenced by a workload; the Secret itself was not read"})
        if k8s["route"] == "argocd":
            missing("config", "Secret types and key names", "Secrets are not managed by the ArgoCD apps read; only names referenced by workloads are listed")
    cluster = build_cluster(k8s, pods, workloads, view, view_why)
    node_names = [n["name"] for n in cluster["nodes"]]
    node_ips = {n["internalIP"] for n in cluster["nodes"] if n["internalIP"]} | {r["hostIP"] for r in pods if r["hostIP"]}
    host = k8s.get("host") or product_host(product, node_names[0] if node_names else None, next(iter(sorted(node_ips)), None), view)
    if host:
        host["documented"] = documented_host()
    network = build_network(objs, workloads, policies, k8s["route"])
    all_policies = k8s["route"] in FULL_VIEW
    view_pols = bool(view) and not all_policies and not any(m.get("section") == "network_policies" for m in view.get("missing") or [])
    if view_pols:
        network["networkPolicies"] = policies + view_policies(view, policies)
        network["policyCoverage"]["scope"] = ("policy names and rule counts: all namespaces (product cluster api, kube-state-metrics); "
                                              "selectors, peers and the workloads they select: resources managed by ArgoCD apps only")
        all_policies = True
    network["policyCoverage"]["allNamespaces"] = all_policies
    model_serving = build_model_serving(product, workloads, network["services"], node_names, node_ips, host)
    callers = serving_callers(workloads, model_serving, state)
    storage = build_storage(objs, workloads, configmaps, product, network["services"], node_ips)
    sandbox = build_sandbox(objs, workloads, configmaps, network["networkPolicies"], product, k8s["route"], network["services"], all_policies)
    sb = sandbox.get("workers") or {}
    top = k8s.get("top") or {}
    vtop = view_top(view) if view else {}
    usage = {"nodes": top.get("nodes") or vtop.get("nodes"), "pods": top.get("pods") or vtop.get("pods"),
             "node": {"cpuUsagePct": (host or {}).get("cpuUsagePct"), "loadAvg": (host or {}).get("loadAvg"), "memoryUsedPct": ((host or {}).get("memory") or {}).get("usedPct"),
                      "diskUsedPct": max((d.get("usedPct") or 0 for d in (host or {}).get("disks") or []), default=None)},
             "gpus": [{k: g.get(k) for k in ("index", "name", "memoryUsedPct", "utilizationPct")} for g in (host or {}).get("gpus") or []],
             "requested": next((n.get("requested") for n in cluster["nodes"] if n.get("requested")), None),
             "sandboxWorkers": {k: sb.get(k) for k in ("countNow", "memoryUsedBytes", "memoryLimitBytes", "coresUsed", "coresLimit")} if sb else None}
    if k8s["route"] not in FULL_VIEW:
        if usage["nodes"] is None or usage["pods"] is None:
            missing("usage", "kubectl top nodes / pods (per-pod CPU and memory)", "metrics API is not readable through ArgoCD; needs kubectl or "
                    + (f"the product cluster api ({view_why})" if view_why else "the usage series of the product cluster api (see the prometheus entries)"))
        # 읽지 못한 네임스페이스: 데이터 서비스가 도는 플랫폼 네임스페이스(주소 · 설치 파일에서)와 ArgoCD 자신의 네임스페이스. 이름을 적어 두지 않고 읽은 것에서 댄다
        seen_ns = set(cluster["namespacesSeen"])
        for ns in [x for x in storage["platformNamespaces"] if x not in seen_ns]:
            engines = sorted({d["role"] for d in storage["dataServices"] if d.get("namespace") == ns})
            missing("workloads", f"namespace {ns} ({', '.join(engines) or 'data services'}): workloads, services, PVCs" + ("" if all_policies else ", NetworkPolicies"),
                    "not managed by an ArgoCD app; needs kubectl")
        others = sorted({a.get("namespace") for a in (app_view(o) for o in of_kind(objs, "Application")) if a.get("namespace")} - seen_ns)
        missing("workloads", f"namespaces without an ArgoCD app ({', '.join(others + ['kube-system'])} and any other)", "not managed by an ArgoCD app; needs kubectl")
    if not (state / "pg.json").is_file():
        missing("modelServing", "modelConfigRef.pg (LLM model config rows from PostgreSQL)", "pg.json was not present when this ran; the product catalog ids are filled instead")

    routes = [r for r in ("kubectl", "ssh", "argocd", "product") if (meta["routes"].get(r) or {}).get("ok")]
    source = "+".join({"kubectl": "kubectl", "ssh": "kubectl+host", "argocd": "argocd-api", "product": "product-api"}[r] for r in routes) or "none"
    # 구역마다 어느 길에서 왔는지(kubectl · argocd · host · product-api)
    kube = {"ssh": "kubectl", "kubectl": "kubectl", "argocd": "argocd"}.get(k8s["route"])
    prod = "product-api" if product else None

    def src(*parts):
        return "+".join(p for p in parts if p) or None

    from_view = {"cluster": PROM in str(cluster["source"]), "network": view_pols, "usage": any(not top.get(k) and bool(vtop.get(k)) for k in ("nodes", "pods"))}
    sources = {"cluster": src(kube, PROM if from_view["cluster"] else None), "hosts": "host" if k8s.get("host") else (prod if host else None), "workloads": kube,
               "modelServing": src(kube, prod, "host" if k8s.get("host") else None), "network": src(kube, PROM if from_view["network"] else None), "storage": src(kube, prod), "sandbox": src(kube, prod),
               "argocd": kube, "usage": src("kubectl" if k8s.get("top") else None, "argocd" if usage["requested"] else None, "host" if k8s.get("host") else prod, PROM if from_view["usage"] else None),
               "config": src(kube, prod),
               "servingCallers": "service repos at the install's image branches" if any(not s.get("kept") and s.get("refs") for s in callers["services"].values()) else None}
    meta["durationSec"] = round(time.time() - t0, 1)
    infra = {"readAt": install.stamp(INSTALL), "source": source, "sources": sources, "cluster": cluster, "hosts": [host] if host else [], "workloads": workloads,
             "modelServing": model_serving, "servingCallers": callers, "network": network, "storage": storage, "sandbox": sandbox,
             "argocd": [app_view(a) for a in of_kind(objs, "Application")], "usage": usage,
             "config": {"configMaps": configmaps, "secrets": secrets,
                        "productServices": product.get("serverStatus"), "localModelFiles": [{k: m.get(k) for k in ("name", "format", "size_mb", "model_type", "path")} for m in (product.get("localModels") or {}).get("models") or []]},
             "meta": meta}
    if not host:
        missing("hosts", "host facts", "neither host commands nor the product system status were readable")
    (out_dir / "infra.json").write_text(json.dumps(infra, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")

    cov = network["policyCoverage"]
    print(f"source {source} | {meta['durationSec']}s | commands {len(meta['commands'])} | missing {len(meta['missing'])} | auth failures {meta['authFailures'] or 0}")
    for r in ("ssh", "argocd", "product"):
        if r in meta["routes"]:
            print(f"route {r:8s} {'ok' if meta['routes'][r].get('ok') else 'skipped: ' + str(meta['routes'][r].get('why'))}")
    print(f"product cluster api {'ok' if view else 'skipped: ' + str(view_why)} | filled {', '.join(k for k, v in from_view.items() if v) or 'nothing'}")
    print(f"nodes {cluster['nodeCount']} | gpus {len((host or {}).get('gpus') or [])} | workloads {len(workloads)} | pods {len(pods)} | modelServing {len(model_serving)}")
    print(f"services {len(network['services'])} | routes {len(network['virtualServices']) + len(network['ingresses'])} | netpol {len(network['networkPolicies'])} | without netpol {cov['withoutPolicy']}/{cov['workloads']}")
    print(f"pvcs {len(storage['pvcs'])} | data services {len(storage['dataServices'])} | sandbox runner {[c['id'] for c in sandbox['control']]} ({sandbox['controlFoundBy']}) | sandbox workers {(sandbox.get('workers') or {}).get('countNow')} | argocd apps {len(infra['argocd'])}")
    print(f"serving callers: keys {len(callers['byKey'])} mapped, unmapped {callers['unmapped']} | catalog {callers['catalog']} | services {[(n, s.get('refs'), 'kept' if s.get('kept') else s.get('why') or 'read') for n, s in callers['services'].items()]}")
    print(f"saved {out_dir / 'infra.json'}")


if __name__ == "__main__":
    main()
