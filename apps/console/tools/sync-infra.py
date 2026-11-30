# -*- coding: utf-8 -*-
"""Collect 단계(인프라): XGEN 설치의 클러스터 · 호스트 · 모델 서빙 · 네트워크 · 저장소 사실을 읽기만 해서 한 파일로 저장한다.

    python tools/sync-infra.py [<원본 폴더>]      →  <원본 폴더>/infra.json   (기본 <설치 폴더>/.live-raw)

읽는 길은 셋이고 되는 만큼 쓴다.
  ssh      이 머신 → 점프호스트 → 노드(설치 파일 ssh.jump · ssh.host). kubectl get · top · version 과 호스트 읽기 명령(nvidia-smi · df · free …)만.
           점프호스트에서 200 의 22 번이 열리지 않으면 로그인 시도 없이 건너뛴다. 호스트 키는 known_hosts 와 같아야 한다.
  argocd   그 설치의 ArgoCD REST API. 저장한 토큰이 살아 있으면 로그인하지 않고(<원본 폴더>/argocd-session.json), 거부되면 로그인 1회 뒤 GET 만. ArgoCD 앱이 관리하는 자원의 live manifest 와 파드.
           ssh 가 됐으면 건너뛴다(kubectl 이 더 넓게 본다). ArgoCD 밖 자원(xgen-system 등)은 이 길로 보이지 않는다.
  product  그 설치의 XGEN 관리 API. 로그인 1회 뒤 GET 만. 노드 CPU · 메모리 · 디스크, GPU, xgen-model 이 올린 모델, 샌드박스 워커, 모델 주소 설정.

주소 · 자격을 찾는 곳 · 네임스페이스 · 회사 도메인은 설치 파일에서 읽는다(tools/install.py). 자격은 출력 · 저장하지 않는다. 인증이 한 번 거절되면 그 길은 다시 시도하지 않는다.
비밀값은 남기지 않는다: Secret 은 이름 · 종류 · 키 이름만, ConfigMap · env · 제품 설정은 이름이 비밀값 낱말을 품으면 값 대신 "<set>".
읽지 못한 것은 meta.missing 에 이유와 함께 적는다(0 이나 빈 목록과 구분).
"""
import hashlib
from http.cookiejar import CookieJar
import ipaddress
import json
import re
import ssl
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
PRODUCT_NS, PLATFORM_NS = NS.get("product", "xgen"), NS.get("platform", "xgen-system")
COMPANY_DOMAINS = tuple(INSTALL.get("companyDomains") or [])
CTX = ssl.create_default_context()
meta = {"commands": [], "missing": [], "routes": {}, "authFailures": {}}

SECRET_NAME = re.compile(r"pass|secret|token|key|credential|authorization|webhook|dsn", re.I)
URL_USERINFO = re.compile(r"://([^/\s:@]+):([^@\s/]+)@")
ARG_SECRET = re.compile(r"(--?(?:api[-_]?key|hf[-_]?token|token|password)[= ]+)\S+", re.I)
MODEL_IMAGE = re.compile(r"vllm|text-generation-inference|/tgi|ollama|triton|llama|whisper|xgen-model|sglang|omnivoice", re.I)
# 제품 설정에서 모델 서빙으로 보는 묶음(config_path 첫 마디) → 종류
MODEL_CATS = {"openai": "llm", "anthropic": "llm", "gemini": "llm", "deepseek": "llm", "openrouter": "llm", "vllm": "llm", "sgl": "llm",
              "azure_foundry": "llm", "vertex": "llm", "aws": "llm", "xgen_router": "llm", "claude_code": "llm", "codex": "llm",
              "embedding": "embedding", "stt": "stt", "tts": "tts", "vision_language": "vision", "guarder": "guard", "document_processor": "document-vision"}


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
    ("modelps", "ps -eo pid,user,args | grep -E 'vllm|text-generation|ollama|tritonserver|llama-server|llama_cpp|whisper|omnivoice|paddleocr|sglang' | grep -v grep | cut -c1-700"),
    ("listen", "ss -ltnH"),
]
KUBE_CMDS = [
    ("version", "kubectl version -o json"),
    ("nodes", "kubectl get nodes -o json"),
    ("pods", "kubectl get pods -A -o json"),
    ("workloads", "kubectl get deployments,statefulsets,daemonsets -A -o json"),
    ("net", "kubectl get services,ingresses,networkpolicies -A -o json"),
    ("istio", "kubectl get gateways.networking.istio.io,virtualservices.networking.istio.io -A -o json"),
    ("cilium", "kubectl get ciliumnetworkpolicies.cilium.io,ciliumclusterwidenetworkpolicies.cilium.io -A -o json"),
    ("storage", "kubectl get persistentvolumeclaims,persistentvolumes,storageclasses -A -o json"),
    ("config", f"kubectl get configmaps,roles,rolebindings -n {PRODUCT_NS} -o json"),
    ("hpa", "kubectl get horizontalpodautoscalers -A -o json"),
    ("secrets", "kubectl get secrets -A -o go-template=" + GO_SECRETS),
    ("topnodes", "kubectl top nodes --no-headers"),
    ("toppods", "kubectl top pods -A --no-headers"),
    ("apps", "kubectl get applications.argoproj.io -A -o json"),
]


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
        route["why"] = f"jump host not reachable or host key not accepted: {type(e).__name__}"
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
        meta["authFailures"]["host200"] = 1
        route["why"] = "host 200 rejected the login (1 attempt, not retried)"
        return jump, None
    except Exception as e:  # noqa: BLE001
        route["why"] = f"host 200 session failed or host key differs from known_hosts: {type(e).__name__}"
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


def collect_ssh(cred):
    """kubectl 목록(K8s 객체) · Secret 이름 · top · 호스트 한 칸. 길이 막히면 None."""
    jump = host = None
    try:
        jump, host = ssh_connect(cred)
        if not host:
            missing("route", "ssh (kubectl + host commands)", meta["routes"]["ssh"].get("why"))
            return None
        hsecs = ssh_run(host, HOST_CMDS, 90)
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


def ssh_bundle(hsecs, ksecs):
    """명령 출력(구역별) → K8s 객체 목록 · Secret 이름 · top · 호스트 한 칸."""
    objs, out = [], {"route": "ssh"}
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
        sess.write_text(json.dumps({"token": tok, "at": time.strftime("%Y-%m-%dT%H:%M:%S+09:00")}), encoding="utf-8")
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

PRODUCT_GETS = {
    "systemStatus": "/api/admin/system/status",
    "serverStatus": "/api/server-status",
    "clusterServers": "/api/cluster/servers",
    "servingStatus": "/api/model-serving/status",
    "servingList": "/api/management/list",
    "servingBackends": "/api/management/backends",
    "localModels": "/api/models/local",
    "llmStatus": "/api/llm/status",
    "llmCatalog": "/api/admin/llm-catalog",
    "config": "/api/config/persistent",
    "sandboxes": "/api/agentflow/geny-resources/sandboxes",
}


def collect_product(cred, state_dir):
    route = meta["routes"]["product"] = {"base": PRODUCT, "ok": False}
    # 데이터 동기화가 브라우저 세션으로 읽어 둔 판(2시간 안)이 있으면 로그인하지 않고 그것을 쓴다
    saved = state_dir / "product-infra.json"
    try:
        if saved.exists() and time.time() - saved.stat().st_mtime < 7200:
            got = json.loads(saved.read_text(encoding="utf-8"))
            route.update(ok=True, via="browser session of sync-xgen", readAt=got.get("readAt"))
            for k, st in (got.get("missing") or {}).items():
                missing("product", PRODUCT_GETS.get(k, k), f"HTTP {st}")
            meta["commands"].append(f"product read from {saved.name} ({got.get('readAt')})")
            return got.get("data") or {}
    except (OSError, ValueError):
        pass
    if not cred["product"]:
        route["why"] = "product account not found in the credentials file"
        missing("route", "product admin api", route["why"])
        return {}
    # 브라우저 로그인(쿠키 세션). 응답에 토큰은 없고 세션 쿠키가 온다(제품 api-client auth.ts login)
    st, body = http("product", PRODUCT, "/api/auth/browser/login", body={"email": cred["product"][0], "password": hashlib.sha256(cred["product"][1].encode()).hexdigest()})
    tok = None
    if st != 200 or not (body or {}).get("success"):
        if st in (400, 401, 403):
            meta["authFailures"]["product"] = 1
        route["why"] = f"login returned {st} (1 attempt, not retried)"
        missing("route", "product admin api", route["why"])
        return {}
    route["ok"] = True
    out = {}
    for k, path in PRODUCT_GETS.items():
        st, data = http("product", PRODUCT, path, tok)
        if st == 200 and data is not None:
            out[k] = data
        else:
            missing("product", path, f"HTTP {st}")
    return out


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
                               "scope": "all namespaces (kubectl)" if route == "ssh" else "resources managed by ArgoCD apps only; policies created outside ArgoCD and namespaces without an ArgoCD app are not visible"},
            "nodePorts": [{"service": f"{s['namespace']}/{s['name']}", "nodePort": p["nodePort"], "port": p["port"]} for s in services for p in s["ports"] if p.get("nodePort")],
            "controllers": {"istio": {"present": bool(kinds & {"Gateway", "VirtualService", "DestinationRule"}) or "istio-system" in ns_seen,
                                      "evidence": sorted(kinds & {"Gateway", "VirtualService", "DestinationRule"})},
                            "cilium": {"present": bool(kinds & {"CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy"}), "evidence": sorted(k for k in kinds if str(k).startswith("Cilium"))},
                            "ingressClasses": sorted({i["class"] for i in ingresses if i["class"]})}}


def build_storage(objs, workloads, configmaps, product):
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
    # 데이터 서비스: 앱 ConfigMap 이 가리키는 주소(값이 주소인 칸만) + 제품이 보고한 상태
    roles = {"MINIO_ENDPOINT": "object-storage", "MINIO_PUBLIC_ENDPOINT": "object-storage (public endpoint)", "QDRANT_HOST": "vector-db", "POSTGRES_HOST": "database",
             "REDIS_HOST": "cache", "FUSEKI_URL": "triple-store"}
    seen = {}
    for cm in configmaps:
        for k, role in roles.items():
            v = cm["data"].get(k)
            if v and v not in ("<set>", "<empty>"):
                seen.setdefault((role, v), []).append(f"{cm['namespace']}/{cm['name']}")
    health = product.get("serverStatus") or {}
    hkey = {"object-storage": "minio", "vector-db": "qdrant", "database": "postgres", "cache": "redis"}
    data_services = [{"role": role, "address": addr, "referencedBy": sorted(refs), "namespace": (re.search(r"\.([a-z0-9-]+)\.svc", addr) or [None, None])[1],
                      "productHealth": (health.get(hkey.get(role)) or {}).get("health") if hkey.get(role) in health else None} for (role, addr), refs in sorted(seen.items())]
    return {"pvcs": pvcs, "storageClasses": sorted({p["storageClass"] for p in pvcs if p["storageClass"]}),
            "dataServices": data_services,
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


def build_cluster(k8s, pods, workloads):
    nodes = []
    for o in of_kind(k8s["objs"], "Node"):
        md, st = o.get("metadata") or {}, o.get("status") or {}
        ni, labels = st.get("nodeInfo") or {}, md.get("labels") or {}
        pick = ("cpu", "memory", "pods", "nvidia.com/gpu", "ephemeral-storage")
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
                      "capacity": {"cpu": str((cpu.get("capacity") or 0) // 1000), "memory": str((mem.get("capacity") or 0) // 1000), "pods": None, "nvidia.com/gpu": None},
                      "allocatable": None,
                      "requested": {"cpuMilli": req_cpu, "memoryBytes": req_mem,
                                    "cpuPctOfCapacity": round(100 * req_cpu / cpu["capacity"], 1) if cpu.get("capacity") else None,
                                    "memoryPctOfCapacity": round(100 * req_mem * 1000 / mem["capacity"], 1) if mem.get("capacity") else None},
                      "swapBytes": (si.get("swap") or {}).get("capacity"), "labels": None, "taints": None, "conditions": None, "source": "argocd resource-tree hosts"})
        missing("cluster", f"node {h.get('name')}: roles, labels, taints, conditions, allocatable, nvidia.com/gpu capacity", "Node objects are not readable through ArgoCD; needs kubectl")
    gpu_req = sum(int(c["limits"].get("nvidia.com/gpu") or c["requests"].get("nvidia.com/gpu") or 0) * max(len(w["pods"]), 1) for w in workloads for c in w["containers"])
    return {"name": INSTALL.get("cluster") or INSTALL.get("name"), "serverVersion": k8s.get("serverVersion"), "nodes": nodes, "nodeCount": len(nodes), "gpuRequestedByPods": gpu_req,
            "namespacesSeen": sorted({w["namespace"] for w in workloads if w["namespace"]}),
            "argocdCache": k8s.get("cache"), "source": "kubectl" if k8s["route"] == "ssh" else "argocd-api"}


# ---------------------------------------------------------------- 호스트 · 모델 서빙 · 샌드박스 (product 가 채우는 부분)

def product_host(product, node_name, ip):
    """ssh 가 없을 때의 호스트 한 칸: 제품이 보고한 노드 CPU · 메모리 · 디스크와 xgen-model 이 본 GPU."""
    ss, sv, be = product.get("systemStatus") or {}, product.get("servingStatus") or {}, product.get("servingBackends") or {}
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
        # 제품의 utilization_pct 는 메모리 사용률과 같은 값으로 온다(연산 사용률이 아니다). 연산 사용률은 이 길로 못 읽는다
        gpus.append({"index": g.get("id"), "name": g.get("device_name"), "memoryTotalGb": tot, "memoryUsedGb": used, "memoryFreeGb": g.get("memory_free_gb"),
                     "memoryUsedPct": round(100 * used / tot, 1) if tot and used is not None else None, "utilizationPct": None,
                     "reportedUtilizationPct": g.get("utilization_pct"), "temperatureC": None, "pciBusId": pci[i] if i < len(pci) else None})
    up = ss.get("uptime")
    host = {"name": node_name, "ip": ip, "source": "product admin api (/api/admin/system/status as seen from the xgen-core pod, /api/model-serving/status from the xgen-model pod)",
            "cpuCount": cpu.get("core_count"), "cpuUsagePct": cpu.get("usage_percent"), "loadAvg": cpu.get("load_average"),
            "memory": {"totalBytes": mem.get("total"), "usedBytes": mem.get("used"), "availableBytes": mem.get("available"), "usedPct": mem.get("percent")} if mem else None,
            "disks": list(disks.values()) if ss else None,
            # 이 칸은 가동 시간이 아니라 시각(epoch 초)으로 온다
            "bootTime": datetime.fromtimestamp(up, timezone.utc).isoformat() if isinstance(up, (int, float)) and up > 1e9 else None,
            "gpus": gpus if sv else None, "gpuProcesses": None, "modelProcesses": None, "listening": None, "interfaces": None}
    missing("hosts", "per-process GPU memory, GPU compute utilization and temperature, host network interfaces, model-server processes outside Kubernetes",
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


def build_model_serving(product, workloads, services, node_names, node_ips, host):
    out = []
    svc_names = {s["name"] for s in services}
    rows = ((product.get("config") or {}).get("persistent_summary") or {}).get("configs") or []
    by_path = {str(r.get("config_path") or "").lower(): r for r in rows}
    catalog = (product.get("llmCatalog") or {}).get("items") or []
    llm = product.get("llmStatus") or {}

    def cat_ref(provider):
        provider = {"gemini": "google", "aws": "bedrock"}.get(provider, provider)  # 설정 묶음 이름 → 카탈로그 제공자 이름
        items = [c for c in catalog if str(c.get("provider")) == provider]
        if not items:
            return {"source": "product admin api /api/admin/llm-catalog", "provider": provider, "catalogIds": [], "pg": None}
        return {"source": "product admin api /api/admin/llm-catalog", "provider": provider, "catalogIds": [c.get("id") for c in items],
                "models": [{"id": c.get("id"), "model": c.get("model_id"), "enabled": c.get("enabled"), "agents": c.get("workflow_count")} for c in items],
                "enabledModels": sum(1 for c in items if c.get("enabled")), "agents": sum(int(c.get("workflow_count") or 0) for c in items), "pg": None}

    # 제품 서비스인가: 워크로드 이름이 같거나(기본 설치), 컨테이너 이미지 이름이 그 서비스다(설치가 워크로드 이름을 달리 지은 경우)
    def is_product(w, name):
        return w["name"] == name or any((c["image"] or "").split("@")[0].rsplit(":", 1)[0].rsplit("/", 1)[-1] == name for c in w["containers"])

    # 1) 클러스터 안에서 모델을 올리는 워크로드(xgen-model 등)와 지금 올라 있는 모델
    serving_wl = [w for w in workloads if any(MODEL_IMAGE.search(c["image"] or "") for c in w["containers"])]
    loaded = {}
    for name, m in ((product.get("servingList") or {}).get("models") or {}).items():
        loaded[name] = m
    servers = (product.get("clusterServers") or {}).get("servers") or []
    for w in serving_wl:
        gpu = sum(int(c["limits"].get("nvidia.com/gpu") or 0) for c in w["containers"])
        out.append({"id": f"runtime/{w['id']}", "kind": "serving-runtime", "provider": w["name"], "model": None, "baseUrl": f"http://{w['name']}.{w['namespace']}.svc:{(w['containers'][-1]['ports'] or [None])[0]}",
                    "location": "in-cluster", "detail": "serving workload", "runsOn": {"workload": w["id"], "nodes": w["nodes"], "pods": [p["name"] for p in w["pods"]], "gpuRequest": gpu,
                                                                                      "runtimeClass": w["runtimeClass"], "nodeSelector": w["nodeSelector"]},
                    "images": [c["image"] for c in w["containers"]], "args": w["containers"][-1]["args"], "source": "workload spec"})
    for s in servers:
        for lm in s.get("loaded_models") or []:
            full = loaded.get(lm.get("name")) or {}
            out.append({"id": f"xgen-model/{short_model(lm.get('name'))}", "kind": lm.get("model_type"), "provider": "xgen-model", "runtime": lm.get("backend"), "model": short_model(lm.get("name")),
                        "modelPath": lm.get("name"), "baseUrl": full.get("endpoint"), "port": full.get("port"), "location": "in-cluster", "detail": "process inside the xgen-model pod, reached through the xgen-model service",
                        "state": lm.get("state"), "isRunning": full.get("is_running"), "maxModelLen": lm.get("max_model_len"),
                        "startedAt": datetime.fromtimestamp(full["started_at"], timezone.utc).isoformat() if isinstance(full.get("started_at"), (int, float)) else None,
                        "runsOn": {"node": s.get("node"), "pod": s.get("pod_name"), "workload": next((w["id"] for w in serving_wl if is_product(w, "xgen-model")), None),
                                   "gpuIds": full.get("gpu_ids"), "podGpuCount": (s.get("gpu") or {}).get("count")},
                        "source": "product admin api /api/cluster/servers + /api/management/list", "modelConfigRef": None})
    if product and not servers:
        missing("modelServing", "models loaded by xgen-model", "product api /api/cluster/servers returned no server")

    def on_runtime(loc, model):
        """주소가 서빙 워크로드의 서비스를 가리킬 때: 그 이름으로 올라 있는 모델과, 그 포트에서 지금 도는 모델."""
        wl = next((w for w in serving_wl if w["name"] == loc["host"].split(".")[0]), None)
        if not wl:
            return {}
        mine = [e for e in out if e.get("provider") == "xgen-model" and (e.get("runsOn") or {}).get("workload") == wl["id"]]
        by_model = next((e["id"] for e in mine if model and (e.get("modelPath") == model or e.get("model") == short_model(model))), None)
        return {"servedBy": by_model, "modelLoaded": bool(by_model), "portServes": next((e["id"] for e in mine if e.get("port") == loc["port"]), None)}

    # 2) 제품 설정이 가리키는 주소(*_URL · *_ENDPOINT). 같은 묶음의 모델 이름 · 키 유무 · 지금 고른 제공자를 붙인다
    def val(path):
        r = by_path.get(path.lower())
        return None if r is None else r.get("current_value")

    selected = {"stt": val("stt.provider"), "tts": val("tts.provider"), "embedding": val("embedding.provider"), "vision_language": val("vision_language.model_provider"),
                "guarder": val("guarder.provider"), "document_processor": val("document_processor.image_text_model_provider"), "embedding.reranker": val("embedding.reranker.provider")}
    for r in rows:
        path, value = str(r.get("config_path") or ""), r.get("current_value")
        seg = path.split(".")
        cat = seg[0].lower()
        if cat not in MODEL_CATS or not isinstance(value, str) or not re.match(r"https?://", value):
            continue
        parent = ".".join(seg[:-1])
        sib = [x for x in rows if str(x.get("config_path") or "").startswith(parent + ".")]
        model = next((x.get("current_value") for x in sib if re.search(r"model(_name|_default)?$|image_text_model_name$", str(x.get("config_path")).split(".")[-1])
                      and "provider" not in str(x.get("config_path")).split(".")[-1]), None)
        key = next((x for x in sib if re.search(r"api_key$", str(x.get("config_path")))), None)
        kind = "rerank" if ".reranker." in path else MODEL_CATS[cat]
        provider = cat if kind == "llm" else (seg[-2] if len(seg) >= 3 else cat)
        if kind == "llm":
            st = (llm.get("providers") or {}).get(cat) or {}
            active = {"configured": st.get("configured"), "enabled": st.get("enabled"), "available": st.get("available"), "default": llm.get("current_provider") == cat}
        else:
            sel = selected.get("embedding.reranker" if kind == "rerank" else cat)
            active = {"selectedProvider": sel, "selected": str(sel or "").lower() in (provider.lower(), f"{provider.lower()}_http")}
        loc = locate(value, svc_names, node_ips)
        on_node = loc["host"] in node_ips
        out.append({"id": f"config/{path}", "kind": kind, "provider": provider, "model": model or None, "baseUrl": URL_USERINFO.sub(r"://\1:<set>@", value), **loc,
                    "active": active, "apiKeySet": (mask("api_key", key.get("current_value")) == "<set>" or bool(key.get("has_value"))) if key else None,
                    "configKey": r.get("env_name"), **on_runtime(loc, model),
                    "runsOn": ({"node": node_names[0] if node_names else None, "note": "process on the cluster node; which process and GPU is readable only on the host"} if on_node else
                               ({"workload": next((w["id"] for w in serving_wl if w["name"] == loc["host"].split(".")[0]), None)} if loc["location"] == "in-cluster" and loc["host"].split(".")[0] in svc_names else None)),
                    "source": "product admin api /api/config/persistent",
                    "modelConfigRef": cat_ref(cat) if kind == "llm" else {"source": "product admin api /api/config/persistent", "configPath": parent, "pg": None}})
    # 3) 주소가 설정에 없는 LLM 제공자(코드 기본값 · CLI)
    have = {e["provider"] for e in out if e.get("kind") == "llm"}
    for p, st in (llm.get("providers") or {}).items():
        if p not in have:
            out.append({"id": f"provider/{p}", "kind": "llm", "provider": p, "model": None, "baseUrl": None, "location": "unknown", "detail": "no base URL in product config (built-in default or CLI)",
                        "active": {"configured": st.get("configured"), "enabled": st.get("enabled"), "available": st.get("available"), "default": llm.get("current_provider") == p},
                        "source": "product admin api /api/llm/status", "modelConfigRef": cat_ref(p)})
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


def build_sandbox(objs, workloads, configmaps, policies, product, route):
    control = [w for w in workloads if "sandbox" in w["name"] and w["kind"] != "Pod"]
    sb = product.get("sandboxes") or {}
    worker_names = {p.get("pod") for p in sb.get("pods") or []}
    live_workers = [w for w in workloads if w["kind"] == "Pod" and (w["name"] in worker_names or w["name"].startswith("xgen-sbx-"))]
    sa = {w["serviceAccount"] for w in control}
    bindings = [o for o in of_kind(objs, "RoleBinding", "ClusterRoleBinding") if any(s.get("kind") == "ServiceAccount" and s.get("name") in sa for s in o.get("subjects") or [])]
    role_names = {(b.get("roleRef") or {}).get("name") for b in bindings}
    rules = [{"role": ref(o), "rules": [{"apiGroups": r.get("apiGroups"), "resources": r.get("resources"), "verbs": r.get("verbs")} for r in o.get("rules") or []]}
             for o in of_kind(objs, "Role", "ClusterRole") if (o.get("metadata") or {}).get("name") in role_names]
    cfg = {}
    for cm in configmaps:
        if "sandbox" in cm["name"]:
            cfg.update({k: v for k, v in cm["data"].items() if k.startswith("SANDBOX_") or k.startswith("XGEN_")})
    out = {
        "control": [{k: w[k] for k in ("id", "replicas", "hpa", "serviceAccount", "automountServiceAccountToken", "hostNetwork", "hostPID", "podSecurityContext", "volumes", "networkPolicies", "nodes")}
                    | {"containers": [{k: c[k] for k in ("container", "image", "requests", "limits", "securityContext")} for c in w["containers"]]} for w in control],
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
        ns = sb.get("namespace") or (control[0]["id"].split("/")[0] if control else "xgen")
        in_ns = [p["name"] for p in policies if p["namespace"] == ns]
        out["networkPoliciesInWorkerNamespace"] = in_ns
        scope = "" if route == "ssh" else " among the ArgoCD-managed resources read (a policy created outside ArgoCD would not be visible on this route)"
        out["egressControl"] = (f"no NetworkPolicy in namespace {ns}{scope}" if not in_ns
                                else f"namespace {ns} has NetworkPolicies {in_ns}; worker pod labels were not readable, so whether they select the workers is unknown")
        missing("sandbox", "worker pod spec (securityContext, hostNetwork, hostPath, labels)",
                "worker pods are created by the control pod through the Kubernetes API and are outside ArgoCD; needs kubectl" if route != "ssh" else "no worker pod is running now")
    return out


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
    # --no-ssh: 주기 실행에서는 SSH 로그인을 반복하지 않고 ArgoCD · 제품 API 만 쓴다
    k8s = None if "--no-ssh" in sys.argv else collect_ssh(cred)
    if k8s is None:
        k8s = collect_argocd(cred, state)
    product = collect_product(cred, state)
    if k8s is None:
        k8s = {"route": "none", "objs": [], "serverVersion": None, "secrets": None, "top": None, "host": None}
        missing("cluster", "all Kubernetes objects", "neither ssh nor argocd route worked")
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
    cluster = build_cluster(k8s, pods, workloads)
    node_names = [n["name"] for n in cluster["nodes"]]
    node_ips = {n["internalIP"] for n in cluster["nodes"] if n["internalIP"]} | {r["hostIP"] for r in pods if r["hostIP"]}
    host = k8s.get("host") or product_host(product, node_names[0] if node_names else None, next(iter(sorted(node_ips)), None))
    if host:
        host["documented"] = documented_host()
    network = build_network(objs, workloads, policies, k8s["route"])
    model_serving = build_model_serving(product, workloads, network["services"], node_names, node_ips, host)
    storage = build_storage(objs, workloads, configmaps, product)
    sandbox = build_sandbox(objs, workloads, configmaps, policies, product, k8s["route"])
    sb = sandbox.get("workers") or {}
    usage = {"nodes": (k8s.get("top") or {}).get("nodes"), "pods": (k8s.get("top") or {}).get("pods"),
             "node": {"cpuUsagePct": (host or {}).get("cpuUsagePct"), "loadAvg": (host or {}).get("loadAvg"), "memoryUsedPct": ((host or {}).get("memory") or {}).get("usedPct"),
                      "diskUsedPct": max((d.get("usedPct") or 0 for d in (host or {}).get("disks") or []), default=None)},
             "gpus": [{k: g.get(k) for k in ("index", "name", "memoryUsedPct", "utilizationPct")} for g in (host or {}).get("gpus") or []],
             "requested": next((n.get("requested") for n in cluster["nodes"] if n.get("requested")), None),
             "sandboxWorkers": {k: sb.get(k) for k in ("countNow", "memoryUsedBytes", "memoryLimitBytes", "coresUsed", "coresLimit")} if sb else None}
    if k8s["route"] != "ssh":
        missing("usage", "kubectl top nodes / pods (per-pod CPU and memory)", "metrics API is not readable through ArgoCD or the product API; needs kubectl")
        for what in (f"namespace {PLATFORM_NS} (PostgreSQL, MinIO, Qdrant, Valkey, Fuseki): workloads, services, PVCs, NetworkPolicies",
                     "namespaces kube-system, istio-system, argocd and any other namespace without an ArgoCD app"):
            missing("workloads", what, "not managed by an ArgoCD app; needs kubectl")
    if not (state / "pg.json").is_file():
        missing("modelServing", "modelConfigRef.pg (LLM model config rows from PostgreSQL)", "pg.json was not present when this ran; the product catalog ids are filled instead")

    routes = [r for r in ("ssh", "argocd", "product") if (meta["routes"].get(r) or {}).get("ok")]
    source = "+".join({"ssh": "kubectl+host", "argocd": "argocd-api", "product": "product-api"}[r] for r in routes) or "none"
    # 구역마다 어느 길에서 왔는지(kubectl · argocd · host · product-api)
    kube = {"ssh": "kubectl", "argocd": "argocd"}.get(k8s["route"])
    prod = "product-api" if product else None

    def src(*parts):
        return "+".join(p for p in parts if p) or None

    sources = {"cluster": kube, "hosts": "host" if k8s.get("host") else (prod if host else None), "workloads": kube,
               "modelServing": src(kube, prod, "host" if k8s.get("host") else None), "network": kube, "storage": src(kube, prod), "sandbox": src(kube, prod),
               "argocd": kube, "usage": src("kubectl" if k8s.get("top") else None, "argocd" if usage["requested"] else None, "host" if k8s.get("host") else prod), "config": src(kube, prod)}
    meta["durationSec"] = round(time.time() - t0, 1)
    infra = {"readAt": time.strftime("%Y-%m-%dT%H:%M:%S+09:00"), "source": source, "sources": sources, "cluster": cluster, "hosts": [host] if host else [], "workloads": workloads,
             "modelServing": model_serving, "network": network, "storage": storage, "sandbox": sandbox,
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
    print(f"nodes {cluster['nodeCount']} | gpus {len((host or {}).get('gpus') or [])} | workloads {len(workloads)} | pods {len(pods)} | modelServing {len(model_serving)}")
    print(f"services {len(network['services'])} | routes {len(network['virtualServices']) + len(network['ingresses'])} | netpol {len(policies)} | without netpol {cov['withoutPolicy']}/{cov['workloads']}")
    print(f"pvcs {len(storage['pvcs'])} | sandbox workers {(sandbox.get('workers') or {}).get('countNow')} | argocd apps {len(infra['argocd'])} | saved {out_dir / 'infra.json'}")


if __name__ == "__main__":
    main()
