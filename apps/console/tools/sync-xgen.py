# -*- coding: utf-8 -*-
"""Collect 단계: XGEN 설치의 관리 API 를 읽기만 해서(GET 만, 쓰기 0회) 원본 응답을 한 파일로 저장한다.

    python tools/sync-xgen.py <원본 폴더> [--install <설치 파일>]      →  <원본 폴더>/raw.json

어느 설치를 읽는지(주소 · 자격을 찾는 곳 · 읽지 않을 경로 · 수집 계정 로그인이 울리는 알림)는 설치 파일 하나에 있다(OPS_INTEL_INSTALL, 없으면 <설치 폴더>/install.json).
자격은 환경 변수 OPS_INTEL_USER · OPS_INTEL_PASSWORD, 없으면 설치 파일이 가리키는 자격 파일 줄에서 읽고 출력하지 않는다(tools/install.py).
로그인은 세션이 끝났을 때만 한다: 로그인 쿠키를 <원본 폴더>/session.json 에 두고 다음 판에 다시 쓴다(로그인마다 제품에 접속 기록 · 알림이 남는다).
읽기는 브라우저 화면을 띄우지 않고 같은 쿠키로 GET 만 보낸다. 읽기만 해도 제품 감사 기록이 남는 경로(PRODUCT_QUIET, 설치 파일 quietPaths, 활동 기록에서 배운 경로)는 읽지 않는다.
원본마다 부르는 경로는 이 설치의 화면 계약(<원본 폴더>/screens.json)에서 그 원본을 읽는 요소의 경로다. 계약에 그 요소가 없는 원본은 이 설치에 없는 것으로 두고 부르지 않는다(status absent).
원본에는 실제 사람 이름 · 메일 · 에이전트 이름이 들어 있으므로 공개 폴더에 두지 않는다.
공개 사이트용 데이터는 tools/build-live.mjs 가 어댑터(src/adapters/xgenAdmin.ts)로 옮기면서 이름을 가린다.

비밀값은 원본에도 남기지 않는다: 설정 중 이름이 키 · 토큰 · 비밀번호인 줄, 배포 키, 모델 카탈로그의 접속 키는 값을 버리고 「있는가」만 남긴다.
자원 · 토큰 · 모델 응답은 어댑터가 쓰는 칸만 남긴다(사람 이름 · 사유 · 메모는 버린다).
로그인 뒤 첫 호출이 401 · 403 이면 다시 시도하지 않고 끝낸다(raw.json 을 쓰지 않는다).
첫 호출은 인증을 말해 주는 응답(200 · 401 · 403)이 나올 때까지 원본 몇 개를 차례로 부른다(이 설치에 없는 경로 404 · 서버 오류는 인증을 말해 주지 않는다).
읽는 중에 인증이 끊겨 401 · 403 이 여럿 나오면 그 판도 쓰지 않는다(빈 판이 올라가지 않게, 앞 판 그대로).
"""
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import install  # noqa: E402  설치 파일(tools/install.py)
import prompt_text  # noqa: E402
OUT = Path(install.args()[0])
OUT.mkdir(parents=True, exist_ok=True)
INSTALL = install.load()
BASE = INSTALL["product"].rstrip("/")
LOGIN = INSTALL.get("login") or {}
# 로그인 방식(설치 파일 login.kind):
#   browser-form  제품 로그인 화면을 브라우저로 채운다(화면이 비밀번호를 바꿔 보내는 설치도 그 화면 그대로). 기본
#   token         로그인하지 않고 액세스 토큰(환경 변수 OPS_INTEL_TOKEN)을 Bearer 로 보낸다
#   session       운영자가 브라우저로 로그인해 저장한 세션 파일(login.session, Playwright storage state)을 쓴다(SSO 설치). 끝나면 멈춘다
# 그 밖의 방식은 읽는 척하지 않고 이름을 대고 멈춘다
KIND = LOGIN.get("kind", "browser-form")
if KIND not in ("browser-form", "token", "session"):
    print(f"지원하지 않는 로그인 방식: {KIND} (지원: browser-form · token · session). raw.json 은 그대로입니다.")
    sys.exit(1)
if KIND == "token" and not os.environ.get("OPS_INTEL_TOKEN"):
    sys.exit("로그인 방식 token 은 환경 변수 OPS_INTEL_TOKEN 이 있어야 합니다. raw.json 은 그대로입니다.")
if KIND == "session" and not (LOGIN.get("session") and Path(LOGIN["session"]).is_file()):
    sys.exit("로그인 방식 session 은 설치 파일 login.session(저장한 세션 파일)이 있어야 합니다. raw.json 은 그대로입니다.")
# 읽기만 해도 제품에 기록이 남는 GET(제품 사실, 설치마다 같다): xgen-core 의 DB 관리 감사 · 배치 · 예약 조회는 부를 때마다
# db_admin_audit_logs 에 조회 기록을 남긴다(service/admin_db_jobs/audit_log_helper.py write_admin_db_audit). 설치 파일 quietPaths 로 더 뺄 수 있다.
# 다른 판에서 새로 생긴 그런 경로는 활동 기록에서 배운다(QUIET_LEARNED: 수집 계정이 읽은 그 경로 · 그 시각에 수집 계정 이름의 감사 줄이 남은 경로)
PRODUCT_QUIET = ["/api/admin/database-audit/*", "/api/admin/database-batch/*", "/api/admin/database-schedule/*"]
QUIET_FILE = OUT / "quiet-learned.json"
try:
    QUIET_LEARNED = json.loads(QUIET_FILE.read_text(encoding="utf-8"))
except (OSError, ValueError):
    QUIET_LEARNED = {}
QUIET = PRODUCT_QUIET + (INSTALL.get("quietPaths") or []) + sorted(QUIET_LEARNED.get("paths") or {})


def quiet(path):
    """읽지 않을 경로: 그대로 같거나, 「…/*」 로 적은 묶음 아래, 또는 경로 변수({id})가 든 틀에 맞는 것."""
    path = path.split("?")[0]
    return any(path == q or (q.endswith("/*") and path.startswith(q[:-1])) or ("{" in q and install.fits(q, path)) for q in QUIET)
SESSION = Path(LOGIN["session"]) if KIND == "session" else OUT / "session.json"
# 브라우저가 API 에 쓰는 액세스 토큰(로그인 응답 · 로컬 저장소에서 잡은 것). 쿠키만으로 거부되는 설치는 이것을 Bearer 로 붙인다
BEARER_FILE = OUT / "session-bearer.json"

if KIND == "browser-form":
    _acct = install.product_account(INSTALL)
    if not _acct:
        sys.exit("제품 계정을 찾지 못했습니다(OPS_INTEL_USER · OPS_INTEL_PASSWORD 또는 설치 파일 credentials.product).")
    EMAIL, PW = _acct
else:
    EMAIL, PW = (os.environ.get("OPS_INTEL_USER") or ""), None
pace = install.pacer(INSTALL)

# 날짜 창은 설치의 시간대로 센다(install.now)
TODAY = install.now(INSTALL).date()
# 원본 → (그 원본을 읽는 관리 화면 요소의 api-client 함수 이름, 이 제품 판에서 아는 경로, 덧붙일 쿼리).
# 경로는 이 설치의 화면 계약(screens.json, 이 설치가 돌리는 프론트 판)에서 그 요소가 부르는 경로를 쓴다(install.api_of). 계약에 그 요소가 없으면 이 설치에 없는 원본이라 부르지 않는다.
# 함수 이름이 None 인 원본은 관리 화면 계약에 없는 API 다: 아는 경로로 부르고 계약 밖(named)으로 남긴다
SOURCES = {
    "approvalPolicies": ("listApprovalPolicies", "/api/admin/approval/policies", ""),
    "approvalLines": ("listSharedApprovalLines", "/api/admin/approval/lines", ""),
    "approvalForms": ("listApprovalForms", "/api/admin/approval/forms", "include_inactive=true"),
    "evaluationActive": (None, "/api/admin/approval/evaluation-forms/active", ""),
    "toolPermOverview": ("getToolPermissionOverview", "/api/node/tool-permission/overview", ""),
    "toolPermExceptions": ("listToolPermissionExceptions", "/api/node/tool-permission/exceptions", ""),
    "toolPermLogs": ("listToolPermissionLogs", "/api/node/tool-permission/logs", ""),
    # 에이전트는 엔진을 가리지 않고 전부(Geny · 캔버스). 엔진은 어댑터가 정의의 노드와 목록의 has_agent_geny 로 정한다
    "agents": ("getAllAgentflowMetaAdmin", "/api/admin/agentflow/all-list", "page_size=500"),
    "config": ("fetchAllConfigs", "/api/config/persistent", ""),
    "users": ("getAllUsers", "/api/admin/user/all-users", "page_size=500"),
    "roles": ("getAllRoles", "/api/admin/roles", ""),
    # 이 설치가 정의한 관리 권한(자원 · 행위 · 설명). 설치의 버전마다 다르다: 화면 · 조작이 이 설치에 있는지를 여기서 가른다
    "permissions": (None, "/api/admin/permissions", ""),
    "piis": ("getPIIsList", "/api/config/piis/list", ""),
    "forbiddenWords": (None, "/api/config/forbidden-words/list", ""),
    "riskAgents": ("getMonitoringAgentflows", "/api/admin/governance/monitoring/agentflows", ""),
    "inspections": ("getInspections", "/api/admin/governance/monitoring/inspections", ""),
    "genySummary": ("fetchAgentResourceSummary", "/api/agentflow/geny-resources/summary", ""),
    # Geny 자원: 에이전트별 작업 공간 · 샌드박스 · 보관본 사용량과 한도, 파드 재고, 보관본 목록, 활성 세션
    "genyLimits": ("fetchAgentUsageOverview", "/api/agentflow/geny-resources/limits", "limit=2000"),
    "genySandboxes": ("fetchSandboxInventory", "/api/agentflow/geny-resources/sandboxes", ""),
    "genySnapshots": ("fetchSandboxSnapshots", "/api/agentflow/geny-resources/sandboxes/snapshots", ""),
    "genyWorkspaces": ("fetchWorkspaceUsage", "/api/agentflow/geny-resources/workspaces", "limit=1000"),
    "genyAgents": ("fetchActiveAgents", "/api/agentflow/geny-resources/agents", ""),
    # 에이전트마다 일하는 곳(기존 샌드박스 · 에이전트 컴퓨터)과 나가는 통신 정책, 에이전트 컴퓨터의 기본 통신 정책(쪽은 아래 OFFSET 으로 끝까지)
    "genyVmAgents": ("fetchVmAgentReview", "/api/agentflow/geny-resources/vm/agents", ""),
    "genyVmNetwork": ("fetchVmNetworkDefaults", "/api/agentflow/geny-resources/vm/network", ""),
    # 토큰 사용량(한도 정책과 구성원 사용량은 아래에서 쪽 · 정책 단위로 읽는다)
    "tokenSummary": ("getUserTokenUsageSummary", "/api/admin/user-token/summary", ""),
    "adminOverview": ("fetchAdminOverview", "/api/dashboard/admin-overview", f"date_from={TODAY - timedelta(days=30)}&date_to={TODAY}"),
    # 모델: 카탈로그 · 카탈로그 밖 모델 · 역할별 모델 · 이름 붙인 LLM 키
    "llmCatalog": (None, "/api/admin/llm-catalog", ""),
    "llmOrphaned": (None, "/api/admin/llm-catalog/orphaned-workflows", ""),
    "llmOverridesMatrix": (None, "/api/admin/llm-model-overrides/matrix", ""),
    "llmCredentials": (None, "/api/agentflow/llm-credentials", ""),
    # 다른 자원의 주인 · 공유 · 건수
    "mcpSessions": ("listMCPSessions", "/api/mcp/sessions", ""),
    "dbConnections": ("listDBConnections", "/api/admin/database-connection/list", ""),
    "knowledgeCollections": ("fetchAdminCollections", "/api/retrieval/admin/knowledge/collections", "status=all"),
    "filestoreStorages": ("listAdminFilestoreStorages", "/api/filestore/admin/storages", "limit=500"),
    "devstudioApps": ("listAdminServerApps", "/api/agentflow/devstudio/admin/apps", ""),
    # 장애 · 로그(제품 「시스템 상태」 화면들이 부르는 API): 백엔드 로그 오류 · 경고 최근분, 시스템 알람 규칙, 서비스 응답
    "errorLogs": ("getBackendLogs", "/api/admin/base/backend/logs", "page=1&page_size=500&level=error&sort_field=created_at&sort_order=desc"),
    "warnLogs": ("getBackendLogs", "/api/admin/base/backend/logs", "page=1&page_size=300&level=warning&sort_field=created_at&sort_order=desc"),
    "alertSettings": (None, "/api/admin/anomaly-alerts/settings", ""),
    "serverStatus": ("getServerStatus", "/api/server-status", ""),
    # 역할 감독(위 역할 → 바로 아래 역할) · 데이터 분류(데이터 접근 제어). 이 기능이 없는 설치는 계약 · 코드가 부르지 않아 「이 설치에 없음」
    "roleSupervision": ("getAllSupervisions", "/api/admin/roles/supervision", ""),
    "dataCategories": ("getDataCategories", "/api/admin/data-categories", ""),
    # 관리자가 에이전트별로 정하는 통제(가드레일 적용 여부). 이 화면이 없는 설치는 계약 · 코드가 부르지 않아 「이 설치에 없음」
    "agentPolicies": ("listAgentPolicyAgents", "/api/admin/governance/agentflow-approval/agent-policies/agents", ""),
    # 노드 목록(관리자가 끈 노드 포함): 에이전트 종류의 이름 · 권장 여부 · 비활성 여부
    "nodeCatalog": ("getNodes", "/api/node/get", "include_disabled=true"),
}
# 위 목록 다음에 따로 읽는 원본(쪽 · 건 단위로 읽어 쿼리 · 경로 변수를 그때 붙인다)
MORE = {
    "approvalLog": ("listApprovalLog", "/api/admin/approval/log"),
    "alertHistory": ("getAnomalyHistory", "/api/admin/anomaly-alerts/history"),
    "formDetails": ("getApprovalForm", "/api/admin/approval/forms/{id}"),
    "rolePermissions": ("getRolePermissions", "/api/admin/roles/{id}/permissions"),
    "dataCategoryGrants": ("getDataCategoryGrants", "/api/admin/data-categories/{id}/grants"),
    "tokenPolicies": ("listTokenQuotaPolicies", "/api/admin/user-token/policy"),
    "tokenPolicyMembers": ("getTokenQuotaPolicyMembers", "/api/admin/user-token/policy/{id}/members"),
    "executionStats": (None, "/api/admin/agentflow/execution-stats/overview"),
    "failureStats": (None, "/api/admin/agentflow/failure-logs/overview"),
    "tokenUsage": ("getUserTokenUsage", "/api/admin/user-token/usage"),
    "llmCatalogWorkflows": (None, "/api/admin/llm-catalog/{id}/workflows"),
    "definitions": ("loadAgentflowAdmin", "/api/admin/agentflow/load/{id}"),
    "activity": ("fetchAdminLogs", "/api/dashboard/admin-overview/logs"),
}
SCREENS = install.load_screens(OUT)
SCREENS_COMPLETE = install.screens_complete(OUT)
# 코드에서 뽑은 계약 판이면 그 판 프론트 코드 전체의 API 경로(코드 어디서도 부르지 않는 원본은 이 설치에 없다)
SCREEN_PATHS = install.load_api_paths(OUT)
# 원본 키 → 이 설치에서 읽는 경로와 근거(contract · contract-path · named · contract-unread · absent)
WHERE = {k: install.api_of(SCREENS, op, known, SCREENS_COMPLETE, SCREEN_PATHS) for k, (op, known, *_q) in {**SOURCES, **MORE}.items()}


def src(k, *ids, query=""):
    """원본 k 의 이 설치 경로(경로 변수는 ids 로 차례로 채운다) + 쿼리. 이 설치에 없는 원본이면 None."""
    path = WHERE[k]["path"]
    if path is None:
        return None
    vals = iter(ids)
    path = "/".join(str(next(vals, s)) if install._PARAM.match(s) else s for s in path.split("/"))
    return path + (f"?{query}" if query else "")
# 쪽 단위로 끝까지 읽는 목록: 원본 키 → 줄이 든 칸
PAGED = {"agents": "workflows", "users": "users"}
# 건 단위(limit · offset)로 끝까지 읽는 목록: 원본 키 → (줄이 든 칸, 한 번에 읽는 수(서버 상한)). 서버가 주는 전체 수(total) 또는 더 있음(has_more)까지
OFFSET = {"toolPermLogs": ("logs", 200), "dbConnections": ("data", 500), "genyVmAgents": ("items", 200), "agentPolicies": ("items", 200)}
# 건 단위로 읽는 횟수 상한. 넘으면 읽은 만큼만 두고 「일부만 읽음」으로 남긴다
OFFSET_PAGES = 50
data, status, urls, reads = {}, {}, {}, []
# 일부만 읽은 원본(원본 키 → 읽은 수 · 전체 수). 조용히 자르지 않고 화면 · 판정이 「일부」임을 알게 남긴다
partial = {}


def cut(k, kept, total):
    if isinstance(total, int) and total > kept:
        partial[k] = {"kept": kept, "total": total}


def only(d, *names):
    """dict 에서 그 칸만 남긴다."""
    return {k: d.get(k) for k in names if k in d} if isinstance(d, dict) else {}


def rows_of(body, *names):
    """목록 응답의 줄: 그대로 목록이거나, 이름 붙은 칸 아래 목록."""
    if isinstance(body, list):
        return body
    if isinstance(body, dict):
        for n in names:
            if isinstance(body.get(n), list):
                return body[n]
    return []


def trim_limits(b):
    return {
        "items": [only(x, "workflow_id", "user_id", "files", "workspace_bytes", "sandbox_bytes", "sandbox_largest_bytes", "snapshot_bytes", "pods", "apps",
                       "workspace_quota_bytes", "workspace_custom", "sandbox_quota_bytes", "sandbox_custom", "held_files", "status", "orphan") for x in b.get("items") or []],
        "total_agents": b.get("total_agents"),
        "totals": b.get("totals"),
        "policy": b.get("policy"),
        # 행위자 · 사유는 버린다
        "changes": [only(x, "workflow_id", "kind", "from_bytes", "to_bytes", "source", "created_at") for x in b.get("changes") or []],
        # 읽지 못한 축의 이름만(사용량이 0 인 것과 구분)
        "errors": sorted((b.get("errors") or {}).keys()),
    }


def trim_sandboxes(b):
    return {
        **only(b, "enabled", "role", "worker_idle_ttl_s", "pod_count", "workspace_count"),
        "over_cap_pods": len(b.get("over_cap_pods") or []),
        "pods": [{"owner": p.get("owner"), "envs_cached": p.get("envs_cached"),
                  "workspaces": [only(w, "owner", "scope") for w in p.get("workspaces") or []]} for p in b.get("pods") or []],
        "error": bool(b.get("error")),
    }


def trim_snapshots(b):
    return {"entries": [only(x, "scope", "owner", "bytes", "partitions", "orphan") for x in b.get("entries") or []],
            **only(b, "count", "store", "orphan_count"), "error": bool(b.get("error"))}


def trim_overview(b):
    tokens = (((b.get("sections") or {}).get("tokens") or {}).get("data")) or {}
    # 사용자별 상위 목록(top_users)은 버린다
    return {"sections": {"tokens": {"data": only(tokens, "total", "input", "output", "users", "by_model")}}}


def trim_caps(c):
    """모델 카탈로그의 capabilities 는 가려지지 않고 온다(직접 등록한 모델의 접속 키 · 주소). 허용한 칸만 남긴다."""
    if not isinstance(c, dict):
        return {}
    out = only(c, "kind", "cli_backend", "supports_vision", "max_context")
    host = urlparse(str(c.get("base_url") or "")).hostname
    if host:
        out["base_url_host"] = host
    out["has_api_key"] = bool(str(c.get("api_key") or "").strip())
    return out


def trim_catalog(b):
    return {"items": [{**only(x, "id", "provider", "model_id", "display_name", "enabled", "deprecated", "role_allowlist", "workflow_count"),
                       "provider_info": only(x.get("provider_info"), "kind") if x.get("provider_info") else None,
                       "capabilities": trim_caps(x.get("capabilities"))} for x in rows_of(b, "items")]}


def trim_devstudio(b):
    rows = rows_of(b, "items")
    by = {}
    for x in rows:
        by[str(x.get("status"))] = by.get(str(x.get("status")), 0) + 1
    return {"count": len(rows), "by_status": by}


# 로그 문구 가리기: 주소의 호스트 · IP · 메일 · 긴 토큰 · 사용자 경로. 첫 줄만, 200자까지
_MASKS = [
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"), "<메일>"),
    (re.compile(r"(https?|postgres(?:ql)?|redis|mongodb|amqp)://[^\s/'\"]+"), r"\1://<호스트>"),
    (re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b"), "<IP>"),
    (re.compile(r"(?i)(bearer|token|key|secret|password|passwd)([=: ]+)[^\s,;]+"), r"\1\2<가림>"),
    (re.compile(r"[A-Za-z0-9_\-]{32,}"), "<긴 값>"),
    (re.compile(r"(?i)(/home/|/Users/|C:\\Users\\)[^/\\\s]+"), r"\1<사용자>"),
]


def mask(text):
    t = str(text or "").strip().splitlines()[0] if str(text or "").strip() else ""
    for rx, to in _MASKS:
        t = rx.sub(to, t)
    return t[:200]


def trim_logs(b):
    """백엔드 로그: 시각 · 함수 · 엔드포인트(쿼리 뺌) · 예외 종류 · 에이전트 id · 가린 첫 줄. 사용자 id · 워크플로 이름 · 상호작용 id 는 버린다."""
    out = []
    for x in b.get("logs") or []:
        m = x.get("metadata")
        if isinstance(m, str):
            try:
                m = json.loads(m)
            except ValueError:
                m = {}
        m = m if isinstance(m, dict) else {}
        out.append({"at": x.get("created_at"), "fn": x.get("function_name"), "endpoint": str(x.get("api_endpoint") or "").split("?")[0][:80] or None,
                    "exc": m.get("exception_type"), "wid": m.get("workflow_id"), "msg": mask(m.get("exception_details") or x.get("message"))})
    return {"total": (b.get("pagination") or {}).get("total"), "logs": out}


TRIM = {
    # 감독 관계는 역할 id 쌍만, 데이터 분류는 이름 · 키 · 연결 수만(설명 글은 버린다)
    "roleSupervision": lambda b: {"supervisions": [only(x, "supervisor_role_id", "target_role_id") for x in b.get("supervisions") or []]},
    "dataCategories": lambda b: {"categories": [only(x, "id", "name", "category_key", "is_system", "user_grant_count", "role_grant_count", "workflow_count",
                                                     "connection_count", "api_tool_count", "updated_at") for x in b.get("categories") or []]},
    "genyLimits": trim_limits,
    "genySandboxes": trim_sandboxes,
    "genySnapshots": trim_snapshots,
    "genyWorkspaces": lambda b: only(b, "total_agents", "total_files", "total_bytes", "retention_days"),
    "genyAgents": lambda b: only(b, "total", "running", "orphan_count"),
    # 에이전트별 일하는 곳과 나가는 통신 방식만(이름 · 주인 · 허용 대상 · 비밀값 이름은 버린다), 기본 정책은 방식만
    "genyVmAgents": lambda b: {"items": [{**only(x, "workflow_id", "use"), "network": only(x.get("network") or {}, "mode", "inherited")} for x in b.get("items") or []],
                               "total": b.get("total")},
    # 에이전트 id 와 가드레일 적용 여부만(에이전트 이름 · 주인 · 예외 수는 버린다)
    "agentPolicies": lambda b: {"items": [only(x, "workflow_id", "guarder_enabled") for x in b.get("items") or []], "total": b.get("total")},
    # 에이전트 노드(기능 묶음 agents)만: id · 이름 · 권장 여부 · 비활성 여부 · 용도(입출력 · 칸 정의 · 설명은 버린다)
    "nodeCatalog": lambda b: {"items": [only(n, "id", "nodeName", "nodeNameKo", "catalogStatus", "disable", "usageLabelKo")
                                        for c in (b if isinstance(b, list) else []) if isinstance(c, dict) for f in (c.get("functions") or [])
                                        if isinstance(f, dict) and f.get("functionId") == "agents" for n in (f.get("nodes") or [])]},
    # 기본 정책 방식과, 정책 · 기본값이 없는 에이전트가 예전 전역 설정으로 모든 공인 주소에 나가는가(legacy_open)
    "genyVmNetwork": lambda b: {"default": only(b.get("default") or {}, "mode"), "legacy_open": b.get("legacy_open")},
    "tokenSummary": lambda b: only(b, "summary"),
    "adminOverview": trim_overview,
    "llmCatalog": trim_catalog,
    "llmOrphaned": lambda b: {"orphaned": [only(x, "model_id", "workflow_count") for x in b.get("orphaned") or []], "total_models": b.get("total_models")},
    "llmOverridesMatrix": lambda b: {"overrides": b.get("overrides") or [], "models": [only(x, "id", "provider", "model_id") for x in b.get("models") or []]},
    # 키 힌트 · 지문 · 이름은 버린다
    "llmCredentials": lambda b: {"enabled": b.get("enabled"), "credentials": [only(x, "id", "provider", "enabled", "workflow_count", "rotated_at") for x in b.get("credentials") or []]},
    # 공용 변수는 이름만 온다(값 없음)
    "mcpSessions": lambda b: [only(x, "session_id", "user_id", "is_shared", "share_roles", "sandbox_enabled", "env_keys") for x in rows_of(b, "sessions")],
    "dbConnections": lambda b: [only(x, "id", "user_id", "db_type", "read_only", "max_rows_limit", "is_shared", "share_roles", "is_active") for x in rows_of(b, "data", "connections")],
    "knowledgeCollections": lambda b: [only(x, "id", "collection_name", "user_id", "is_shared", "is_permanent") for x in rows_of(b, "collections", "items", "data")],
    "filestoreStorages": lambda b: {"count": len(rows_of(b, "storages", "items", "data", "users"))},
    "devstudioApps": trim_devstudio,
    "errorLogs": trim_logs,
    "warnLogs": trim_logs,
    # 알람 규칙: 이름 · 분류 · 심각도만(수신자 · 일정은 버린다)
    "alertSettings": lambda b: {"rules": [only(r, "id", "name", "category", "severity", "notification_enabled") for r in b.get("rules") or []]},
    # 관리 권한: 정의된 권한(자원 → [행위, 설명])과 저장된 권한 줄(id · 자원 · 행위 · 설명)
    "permissions": lambda b: {"defined": b.get("defined_permissions") or {}, "db": [only(x, "id", "resource", "action", "description") for x in b.get("db_permissions") or []]},
    # 서비스 응답: 이름 → 응답 · 버전
    "serverStatus": lambda b: {k: only(v, "health", "version") for k, v in b.items() if isinstance(v, dict)},
}

# ── 제품 관리 화면 목록(화면 계약의 표 · 목록 요소가 부르는 GET) ──
# 따로 옮기는 어댑터가 없는 화면도 그 화면 목록을 그대로 온톨로지에 올린다. 공개 사이트로 가므로 칸을 보수적으로 남긴다:
# id 류 칸, 숫자 · 참거짓, 한 줄 40자 이하 값만. 이름 · 메일 · 내용 · 주소 · 경로 · 사유 류 칸은 버린다.
SCREEN_ROWS = 30
_DROP = re.compile(r"(?i)pass|secret|token|credential|api_?key|private|e-?mail|mail|phone|tel|(^|_)ip($|_)|addr|content|message|body|question|answer|"
                   r"text|prompt|memo|note|comment|reason|desc|detail|url|uri|host|path|file|name|nick|display|author|creator|_by$|owner|evidence|"
                   r"payload|query|sql|header|cookie|session|subject|title|label|value|config|env|log|error|trace|pod|node|worker|instance|container|cluster|namespace|"
                   r"input|output|summary|preview|sample|snippet|response|request|result_text|keyword|meta|publisher")
_TITLE = ("name", "title", "label", "collection_name", "server_name", "model_name", "display_name")
_PERSON = re.compile(r"(?i)user_?name|full_?name|display_name|owner_name|nickname|author|creator")
_AUTHORED = re.compile(r"(?i)question|answer|content|message|inquiry|feedback|comment|body")
_SKIP_PATH = re.compile(r"export|excel|download|stream|/count$")
_ROLE_ORDER = {"table": 0, "row": 1, "heading": 2, "region": 3, "tab": 4}


def _segs(p):
    return [x for x in p.split("?")[0].rstrip("/").split("/")]


def kin_path(a, b):
    """같은 자원 가족: 마지막 마디만 다르거나 그 아래(「/api/<영역>」 만 같은 것은 아니다)."""
    x, y = _segs(a), _segs(b)
    n = 0
    while n < min(len(x), len(y)) and x[n] == y[n]:
        n += 1
    return n >= max(min(len(x), len(y)) - 1, 4)


def screen_lists(have):
    """화면마다 목록 GET 하나: 경로 변수 없음, 내보내기 · 내려받기 · 스트림 아님, 이미 읽는 경로가 아님. 표 · 행 · 제목 · 영역 순으로 고른다."""
    screens = SCREENS or []
    # 이 설치가 정의한 권한 자원(읽었으면): 그 목록에 없는 권한의 화면은 이 설치에 없는 화면이라 부르지 않는다
    perm = data.get("permissions") or {}
    here = set(perm.get("defined") or {}) | {x.get("resource") for x in perm.get("db") or []}
    out = []
    for sc in screens:
        if sc.get("scope") != "admin" or not sc.get("menu"):
            continue
        if here and sc.get("resource") and sc["resource"] not in here:
            continue
        cands = [a for a in sc["apis"] if a["method"] == "GET" and "{" not in a["path"] and "$" not in a["path"] and ":" not in a["path"] and not _SKIP_PATH.search(a["path"])]
        cands.sort(key=lambda a: _ROLE_ORDER.get(a.get("role"), 9))
        # 겹침(다른 원본이 같은 자원 가족에서 이미 항목을 만듦)은 원본 추적이 있는 build-live 가 가린다
        # 그 화면의 목록이 읽기만 해도 기록이 남는 경로면 화면째 읽지 않는다(남은 후보는 고르는 칸의 GET 이라 그 화면 목록이 아니다)
        if any(quiet(a["path"]) for a in cands):
            out.append({"id": sc["id"], "quiet": True})
            continue
        paths = [a["path"] for a in cands][:3]
        if not paths:
            continue
        out.append({"id": sc["id"], "title": sc["title"], "menu": sc["menu"], "paths": paths, "writes": any(a["method"] != "GET" for a in sc["apis"])})
    return out


# 하위 dict 의 키가 값(역할 · 사용자 · 그룹 이름 등)인 칸은 펼치지 않는다(키 이름 자체가 이름이다)
_KEYED = re.compile(r"(?i)perm|share|role|user|member|acl|group|owner|grant|allow|deny")


def flat_row(x, prefix=""):
    """한 줄의 값: 한 단계 아래 dict 까지 펼친다(cpu.usage_percent)."""
    out = {}
    for k, v in (x or {}).items():
        if isinstance(v, dict) and not prefix:
            if not _KEYED.search(str(k)):
                out.update(flat_row(v, f"{k}."))
        elif not isinstance(v, (dict, list)):
            out[prefix + str(k)] = v
    return out


def trim_screen(body):
    """목록 응답 → 줄 SCREEN_ROWS 개와 전체 수. 목록이 아니면 맨 위 값들을 한 줄로."""
    rows, total = None, None
    if isinstance(body, list):
        rows = body
    elif isinstance(body, dict):
        lists = [v for v in body.values() if isinstance(v, list) and v and isinstance(v[0], dict)]
        rows = lists[0] if lists else None
        pg = body.get("pagination") if isinstance(body.get("pagination"), dict) else {}
        total = body.get("total") if isinstance(body.get("total"), int) else pg.get("total")
        if rows is None:
            rows = [body]
    rows = [r for r in rows or [] if isinstance(r, dict)]
    authored = any(_AUTHORED.search(k) for r in rows[:20] for k in r.keys())
    out = []
    for r in rows[:SCREEN_ROWS]:
        f = flat_row(r)
        # 행 키는 그 줄 자신의 id 만(다른 _id 칸은 파드 · 사용자 같은 남의 이름일 수 있다)
        key = next((mask(str(f[k])) for k in ("id", "uuid") if f.get(k) not in (None, "")), None)
        title = None
        if not authored:
            title = next((mask(f[k]) for k in _TITLE if isinstance(f.get(k), str) and 0 < len(f[k]) <= 50 and "\n" not in f[k] and not _PERSON.search(k)), None)
        keep = {}
        for k, v in f.items():
            if (k == "id" or k.endswith("_id") or k.endswith(".id")) and v not in (None, ""):
                keep[k] = v if isinstance(v, (int, bool)) else mask(str(v))[:64]
            elif _DROP.search(k):
                continue
            elif isinstance(v, bool) or (isinstance(v, (int, float)) and not isinstance(v, bool)):
                keep[k] = v
            elif isinstance(v, str) and 0 < len(v) <= 40 and "\n" not in v:
                keep[k] = mask(v)
        out.append({"key": key, "title": title, "fields": dict(list(keep.items())[:14])})
    return {"rows": out, "total": total if isinstance(total, int) else len(rows)}


def trimmed(k, body):
    try:
        return TRIM[k](body)
    except Exception as exc:  # 응답 모양이 예상과 다르면 그 경로만 버리고 계속 간다
        status[k] = f"shape:{type(exc).__name__}"
        return None


# 설정 이름이 이 낱말을 포함하면 값을 남기지 않는다(저장소 암호화 키는 설정 API 에 가려지지 않고 온다)
# 인증서 · 개인키(PEM) 도 값 대신 있는지만
SECRET_NAME = re.compile(r"API_KEY|SECRET|PASSWORD|TOKEN|ACCESS_KEY|CREDENTIALS|WEBHOOK_URL|ENCRYPTION_KEY|CERT|PEM|PRIVATE")


def scrub_config(cfg):
    def strip(name, row):
        if isinstance(row, dict) and SECRET_NAME.search(str(name or "")):
            row["has_value"] = bool(str(row.get("current_value") or "").strip())
            row.pop("current_value", None)
            row.pop("default_value", None)

    for row in ((cfg.get("persistent_summary") or {}).get("configs") or []):
        strip(row.get("env_name"), row)
    for cat in (cfg.get("categories") or {}).values():
        for name, row in (((cat or {}).get("configs")) or {}).items():
            strip(name, row)
    return cfg


with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    ctx = b.new_context(locale="ko-KR", storage_state=str(SESSION) if SESSION.exists() else None)
    logged_in_at = None
    try:
        bearer = os.environ.get("OPS_INTEL_TOKEN") if KIND == "token" else json.loads(BEARER_FILE.read_text(encoding="utf-8")).get("token")
    except (OSError, ValueError):
        bearer = None
    auth_mode = "bearer" if KIND == "token" else "cookie"

    def token_in(body):
        """로그인 응답 속 액세스 토큰(access_token · accessToken · token, data 안쪽 포함)."""
        for d in (body, (body or {}).get("data") if isinstance(body, dict) else None):
            if isinstance(d, dict):
                for k in ("access_token", "accessToken", "token"):
                    if isinstance(d.get(k), str) and len(d[k]) > 20:
                        return d[k]
        return None

    def login():
        """화면으로 한 번 로그인하고 쿠키를 저장한다(다음 판은 이 쿠키로 읽는다). 로그인 응답 · 로컬 저장소의 액세스 토큰도 잡아 둔다."""
        global logged_in_at, bearer
        if KIND != "browser-form":
            return
        got = {}
        # 죽은 세션의 쿠키를 든 채 로그인 화면에 가면 프론트가 로그인된 줄 알고 다른 화면(SSO 등)으로 보낸다.
        # 이 수집기 브라우저의 쿠키만 비운다(제품의 로그아웃 API 는 부르지 않는다)
        ctx.clear_cookies()
        pg = ctx.new_page()
        pg.set_default_timeout(30000)

        def on_resp(r):
            if r.request.method == "POST" and "login" in r.url.lower():
                try:
                    got.setdefault("token", token_in(r.json()))
                except Exception:  # noqa: BLE001  JSON 이 아닌 응답
                    pass
        pg.on("response", on_resp)
        pg.goto(BASE + LOGIN.get("path", "/login"), wait_until="domcontentloaded")
        pg.wait_for_timeout(2500)
        pg.fill("input[type=email], input[name=email], input[type=text]", EMAIL)
        pg.fill("input[type=password]", PW)
        pg.keyboard.press("Enter")
        pg.wait_for_timeout(4500)
        if not got.get("token"):
            # 화면이 토큰을 로컬 저장소에 두는 설치: 이름에 token 이 든 값 가운데 JWT 꼴
            vals = pg.evaluate("() => Object.keys(localStorage).filter(k => /token/i.test(k)).map(k => localStorage.getItem(k))")
            got["token"] = next((v for v in vals or [] if isinstance(v, str) and re.fullmatch(r"[\w-]+\.[\w-]+\.[\w-]+", v.strip('"'))), None)
            if got["token"]:
                got["token"] = got["token"].strip('"')
        pg.close()
        ctx.storage_state(path=str(SESSION))
        # 새 로그인의 토큰만 쓴다(앞 토큰은 거부된 것이다). 못 잡으면 쿠키로 읽는다
        bearer = got.get("token")
        if bearer:
            BEARER_FILE.write_text(json.dumps({"token": bearer}), encoding="utf-8")
        logged_in_at = install.stamp(INSTALL)

    def get(url):
        """인증을 붙여 GET 한 번(설치 파일 limits.rps 간격). 쿠키로 거부되면 잡아 둔 액세스 토큰으로 다시 한 번 부르고, 되면 그 뒤로 토큰을 쓴다."""
        global auth_mode
        pace()
        hdr = {"Accept": "application/json"}
        if auth_mode == "bearer" and bearer:
            hdr["Authorization"] = f"Bearer {bearer}"
        r = ctx.request.get(BASE + url, headers=hdr, timeout=30000, fail_on_status_code=False)
        if r.status in (401, 403) and auth_mode == "cookie" and bearer:
            pace()
            r2 = ctx.request.get(BASE + url, headers={**hdr, "Authorization": f"Bearer {bearer}"}, timeout=30000, fail_on_status_code=False)
            if r2.status not in (401, 403):
                auth_mode = "bearer"
                return r2
        return r

    def fetch(url, key=None):
        # 어느 원본 키를 어느 API 경로에서 읽었는지 남긴다(제품 화면 계약의 API 와 이어 종류 → 관리 화면을 찾는다)
        if key:
            urls.setdefault(key, urlparse(url).path)
        if quiet(urlparse(url).path):
            return "quiet", None
        # 읽은 경로 · 시각(읽기가 남긴 감사 줄을 활동 기록에서 찾을 때 쓴다)
        reads.append((urlparse(url).path, round(time.time(), 1)))
        try:
            r = get(url)
            st, text = r.status, r.text()
        except Exception:  # noqa: BLE001  연결 실패 · 시간 초과는 0
            return 0, None
        try:
            return st, (json.loads(text) if st == 200 else None)
        except json.JSONDecodeError:
            return st, None

    def paged(url, rows_key):
        """쪽 단위로 끝까지(서버가 주는 전체 수까지). 첫 쪽의 나머지 칸(건수 등)은 그대로 둔다."""
        st, body, page, got = None, None, 1, []
        while page <= 200:
            st, one = fetch(f"{url}&page={page}")
            if not isinstance(one, dict):
                break
            body = body or one
            rows = one.get(rows_key) or []
            got += rows
            total = (one.get("pagination") or {}).get("total_count")
            if not rows or (isinstance(total, int) and len(got) >= total):
                break
            page += 1
        if isinstance(body, dict):
            body = {**body, rows_key: got}
        return st, body

    def offset_paged(url, k):
        """건 단위(limit · offset)로 끝까지(install.offset_read, OFFSET_PAGES 쪽까지). 다 읽지 못하면 읽은 만큼 두고 읽은 수 · 전체 수를 partial 에 남긴다"""
        rows_key, size = OFFSET[k]
        st, body, left = install.offset_read(fetch, url, rows_key, size, OFFSET_PAGES)
        if left:
            partial[k] = left
        return st, body

    # 첫 호출: 인증을 가르는 원본. 앞 판에서 읽힌(200) 원본을 먼저, 이 설치에 있는 원본 가운데 몇 개
    try:
        _prev_status = json.loads((OUT / "raw.json").read_text(encoding="utf-8")).get("status") or {}
    except (OSError, ValueError):
        _prev_status = {}
    PROBES = sorted([k for k in SOURCES if WHERE[k]["path"] and k not in PAGED and k not in OFFSET], key=lambda k: 0 if _prev_status.get(k) == 200 else 1)[:6]
    FIRST = PROBES[0] if PROBES else next(k for k in SOURCES if WHERE[k]["path"])
    probed = {}

    def first_read():
        """판정 원본을 모두 부른다. 하나라도 401 · 403 이면 인증이 끊긴 것(인증 없이 200 을 주는 공개 경로에 속지 않게), 아니면 200 이 있으면 살아 있음.
        404 · 서버 오류는 인증을 말해 주지 않는다. 부른 결과는 아래 읽기에서 다시 쓴다(같은 원본을 두 번 부르지 않게)"""
        global FIRST
        got = []
        for k in PROBES or [FIRST]:
            probed[k] = fetch(src(k, query=SOURCES[k][2]), k)
            got.append((k, *probed[k]))
        pick = next((g for g in got if g[1] in (401, 403)), None) or next((g for g in got if g[1] == 200), None) or got[-1]
        FIRST = pick[0]
        return pick[1], pick[2]

    # 저장한 쿠키가 살아 있으면 로그인하지 않는다. 거부되면 한 번만 로그인하고, 그래도 거부되면 멈춘다(다시 시도하면 계정이 잠길 수 있다)
    st0, body0 = first_read() if SESSION.exists() else (401, None)
    if st0 in (401, 403):
        login()
        probed.clear()
        st0, body0 = first_read()
    if st0 in (401, 403):
        print(f"{FIRST:20s} {st0}")
        print({"browser-form": "로그인 뒤 첫 호출이 거부되어 멈춥니다. 다시 시도하지 않았고 raw.json 은 그대로입니다.",
               "token": "액세스 토큰(OPS_INTEL_TOKEN)이 거부되어 멈춥니다. raw.json 은 그대로입니다.",
               "session": "저장한 세션(login.session)이 거부되어 멈춥니다. 브라우저로 다시 로그인해 세션을 저장하십시오. raw.json 은 그대로입니다."}[KIND])
        b.close()
        sys.exit(1)

    # 앞 판(읽은 경로 · 실패한 읽기 · 사용량 통계를 이어 쓴다)
    try:
        prev = json.loads((OUT / "raw.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    # 실패한 읽기는 한동안 다시 부르지 않는다: 부를 때마다 제품 오류 로그에 한 줄씩 남는다. 그동안 그 원본의 상태는 실패 그대로(미연결).
    # 요청이 틀린 것(4xx: 없는 경로 · 빠진 인자)은 하루, 서버 오류(5xx)는 1시간. 인증 · 호출 한도(401 · 403 · 408 · 429)는 일시적이라 막지 않는다.
    # 게이트웨이가 서비스에 닿지 못한 것(502 · 503 · 504)은 그 경로가 아니라 서비스가 잠시 없는 것이라 막지 않는다(막으면 서비스가 돌아온 뒤에도 한 시간을 못 읽는다)
    UNAVAILABLE = (502, 503, 504)
    bad_for = lambda st: 3600 if st >= 500 else 86400  # noqa: E731
    bad_paths = {p: v for p, v in (prev.get("badPaths") or {}).items()
                 if v.get("status") not in UNAVAILABLE and time.time() - v.get("at", 0) < bad_for(v.get("status", 500))}

    def bad(path, st):
        if isinstance(st, int) and st >= 400 and st not in (401, 403, 408, 429, *UNAVAILABLE):
            bad_paths[path.split("?")[0]] = {"status": st, "at": time.time()}

    # 서버가 잠시 답하지 못한 원본(연결 실패 · 시간 초과 · 호출 한도 · 5xx)은 앞 판에 읽은 값을 이어 쓰고 그 값을 읽은 시각을 남긴다(raw.carried).
    # 읽지 못한 것이 「없음」이 되어 판에서 사라지지 않게. 없는 경로 · 권한 없음(4xx)과 응답 모양이 바뀐 것은 제품의 답이라 잇지 않는다
    carried = {}

    def transient(st):
        return isinstance(st, int) and (st == 0 or st in (408, 429) or st >= 500)

    def carry():
        prev_st, prev_carried = prev.get("status") or {}, prev.get("carried") or {}
        for k, st in status.items():
            old = (prev.get("data") or {}).get(k)
            if k in carried or not transient(st) or old is None or not (prev_st.get(k) == 200 or k in prev_carried):
                continue
            data[k] = old
            carried[k] = prev_carried.get(k) or prev.get("readAt")
            # 그 값을 읽은 경로도 앞 판 것(화면 원본은 후보 경로를 차례로 불러 마지막에 실패한 경로가 남는다)
            if (prev.get("urls") or {}).get(k):
                urls[k] = prev["urls"][k]

    for k, (_op, _known, q) in SOURCES.items():
        u = src(k, query=q)
        if u is None:
            # 이 설치의 화면 계약에 그 원본을 읽는 요소가 없다: 이 설치에 없는 원본이라 부르지 않는다
            status[k], data[k] = "absent", None
            continue
        if k in probed:
            status[k], body = probed[k]
        elif k not in PAGED and u.split("?")[0] in bad_paths:
            urls.setdefault(k, u.split("?")[0])
            status[k], body = bad_paths[u.split("?")[0]]["status"], None
        elif k in PAGED:
            urls.setdefault(k, urlparse(u).path)
            status[k], body = paged(u, PAGED[k])
        elif k in OFFSET:
            urls.setdefault(k, urlparse(u).path)
            status[k], body = offset_paged(u, k)
            bad(u, status[k])
        else:
            status[k], body = fetch(u, k)
            bad(u, status[k])
        data[k] = trimmed(k, body) if body is not None and k in TRIM else body
    # 한 쪽만 읽는 목록(최근 몇 건)은 전체 수와 대 본다(건 단위로 끝까지 읽는 목록은 offset_paged 가 남긴다)
    for k, rows in (("errorLogs", "logs"), ("warnLogs", "logs")):
        if isinstance(data.get(k), dict):
            cut(k, len(data[k].get(rows) or []), data[k].get("total"))
    # 비밀값은 값을 버리고 있는지만 남긴다: 설정, 배포 키
    if data.get("config"):
        scrub_config(data["config"])
    for a in (data.get("agents") or {}).get("workflows", []):
        a["has_deploy_key"] = bool(a.pop("deploy_key", None))
    for a in (data.get("riskAgents") or {}).get("workflows", []):
        a["has_deploy_key"] = bool(a.pop("deployKey", None))
    # 결재 로그는 쪽 단위로 끝까지 읽는다(200건씩)
    rows, off, total, st = [], 0, None, "absent"
    while src("approvalLog"):
        st, body = fetch(src("approvalLog", query=f"limit=200&offset={off}"), "approvalLog")
        if not body:
            break
        rows += body.get("rows", [])
        total = body.get("total", len(rows))
        if not body.get("rows") or len(rows) >= total:
            break
        off += 200
    status["approvalLog"], data["approvalLog"] = st, {"rows": rows, "total": total if total is not None else len(rows)}
    # 제품 관리 화면 목록(따로 옮기는 어댑터가 없는 화면). 이미 읽는 경로는 건너뛴다.
    # 후보를 차례로 부르면 필수 인자가 없는 후보(422) · 없는 경로(404)가 주기마다 제품 오류 로그에 한 줄씩 남는다:
    # 앞 판에 읽힌 경로를 먼저 부르고, 실패한 후보는 하루 동안 다시 부르지 않는다(위 bad_paths)
    for sc in screen_lists(set(urls.values())):
        k = f"screen:{sc['id']}"
        if sc.get("quiet"):
            status[k] = "quiet"
            continue
        good = (prev.get("urls") or {}).get(k) if (prev.get("status") or {}).get(k) == 200 else None
        body = None
        for path in sorted(sc["paths"], key=lambda p: p != good):
            urls.pop(k, None)
            if path in bad_paths:
                urls[k], status[k] = path, bad_paths[path]["status"]
                continue
            status[k], body = fetch(path + ("&" if "?" in path else "?") + f"page=1&page_size={SCREEN_ROWS}&limit={SCREEN_ROWS}", k)
            if body is not None:
                break
            bad(path, status[k])
        if body is not None:
            try:
                data[k] = {"title": sc["title"], "menu": sc["menu"], "writes": sc["writes"], **trim_screen(body)}
            except Exception as exc:  # 모양이 예상과 다르면 그 화면만 버린다
                status[k] = f"shape:{type(exc).__name__}"
    # 시스템 알람 이력(14일, 20건씩 5쪽까지): 규칙 · 심각도 · 발생 · 확인 여부 · 대상 종류와 id 만(제목 · 이름 · 증거는 버린다)
    alerts, st, total = [], "absent", 0
    for page in range(1, 6) if src("alertHistory") else ():
        st, body = fetch(src("alertHistory", query=f"status=all&days=14&page={page}"), "alertHistory")
        got = (body or {}).get("items") or []
        # 뒤 쪽을 못 읽어도 앞 쪽이 알려 준 전체 수로 모자란 수를 남긴다
        total = int((body or {}).get("total") or 0) or total
        alerts += [{"id": x.get("id"), "rule_id": x.get("rule_id"), "severity": x.get("severity"), "occurred_at": x.get("occurred_at"),
                    "ack": bool(x.get("acknowledged_at")),
                    "target": {"kind": (x.get("target_display") or {}).get("kind"), "ref": (x.get("target_display") or {}).get("reference")},
                    "workflow": (x.get("workflow_display") or {}).get("reference")} for x in got]
        if not got or len(alerts) >= int((body or {}).get("total") or 0):
            break
    if src("alertHistory"):
        cut("alertHistory", len(alerts), total)
    status["alertHistory"], data["alertHistory"] = st, {"items": alerts}
    # 목록을 읽지 못했으면 앞 판 목록으로 상세를 잇는다(상세는 목록 줄의 변경 표시를 본다)
    carry()
    # 목록 줄마다 따로 부르는 상세(양식 상세 · 역할 권한 · 모델별 Geny · 에이전트 정의)는 수가 많다. 목록 줄의 변경 표시(수정 시각 · 수)가
    # 앞 판과 같으면 앞 판의 상세를 그대로 쓰고 부르지 않는다. 한 시간에 한 번은 모두 다시 읽는다(표시가 놓친 변경이 한 시간을 넘게 남지 않게).
    # 그때 표시는 같은데 상세가 달랐던 수를 원본별로 남긴다(raw.details.missed: 0 이 아니면 그 원본의 표시를 믿을 수 없다)
    prev_det = prev.get("details") or {}
    det_all = time.time() - (prev_det.get("readAt") or 0) >= 3600
    details = {"readAt": time.time() if det_all else prev_det["readAt"], "marks": {}, "missed": {} if det_all else dict(prev_det.get("missed") or {})}

    def detail(k, item_id, mark, read):
        """원본 k 의 상세 하나. read() → (상태, 옮긴 값 또는 None). 표시가 앞 판과 같으면 부르지 않고 (200, 앞 판 값)"""
        iid = str(item_id)
        old = ((prev.get("data") or {}).get(k) or {}).get(iid)
        same = old is not None and ((prev_det.get("marks") or {}).get(k) or {}).get(iid) == mark
        details["marks"].setdefault(k, {})[iid] = mark
        if same and not det_all:
            urls.setdefault(k, urlparse(src(k, item_id)).path)
            return 200, old
        st, val = read()
        if same and val is not None and val != old:
            details["missed"][k] = details["missed"].get(k, 0) + 1
        # 서버가 잠시 답하지 못한 상세는 앞 판 상세를 잇는다(정의를 읽지 못한 에이전트가 판에서 빠지지 않게)
        if val is None and old is not None and transient(st):
            return st, old
        return st, val

    # 양식 상세(단계 · 블록: 평가지가 들어 있는지)
    data["formDetails"] = {}
    for f in [x for x in (data.get("approvalForms") or {}).get("forms", []) if x.get("id") is not None and src("formDetails")]:
        s, body = detail("formDetails", f["id"], [f.get("updated_at"), f.get("block_count"), f.get("line_count"), f.get("approver_steps")],
                         lambda: fetch(src("formDetails", f["id"]), "formDetails"))
        if body:
            data["formDetails"][str(f["id"])] = body
    # 역할마다 부여된 관리 권한(「자원:행위」). 권한이 하나도 없는 역할은 부르지 않는다
    data["rolePermissions"], codes = {}, [] if src("rolePermissions") else ["absent"]

    def role_perms(r):
        s, body = fetch(src("rolePermissions", r["id"]), "rolePermissions")
        return s, sorted({f"{x.get('resource')}:{x.get('action')}" for x in body.get("permissions") or [] if x.get("resource")}) if isinstance(body, dict) else None

    for r in [x for x in (data.get("roles") or {}).get("roles", []) if x.get("id") is not None and src("rolePermissions")]:
        if not r.get("permission_count"):
            data["rolePermissions"][str(r["id"])] = []
            continue
        s, perms = detail("rolePermissions", r["id"], [r.get("updated_at"), r.get("permission_count")], lambda: role_perms(r))
        codes.append(s)
        if perms is not None:
            data["rolePermissions"][str(r["id"])] = perms
    status["rolePermissions"] = next((c for c in codes if c != 200), 200)
    # 데이터 분류마다 열람이 허용된 역할(역할 id 만, 사람은 수만). 분류의 변경 표시(수정 시각 · 허용 수)가 그대로면 앞 판을 쓴다
    data["dataCategoryGrants"], codes = {}, [] if src("dataCategoryGrants") else ["absent"]

    def grants_of(c):
        s, body = fetch(src("dataCategoryGrants", c["id"]), "dataCategoryGrants")
        if not isinstance(body, dict):
            return s, None
        rid = lambda x: x.get("subject_id") or x.get("role_id") or x.get("id") if isinstance(x, dict) else x  # noqa: E731
        return s, {"roles": sorted({int(rid(x)) for x in body.get("roles") or [] if str(rid(x)).isdigit()}), "users": len(body.get("users") or [])}

    for c in [x for x in (data.get("dataCategories") or {}).get("categories", []) if x.get("id") is not None and src("dataCategoryGrants")]:
        s, g = detail("dataCategoryGrants", c["id"], [c.get("updated_at"), c.get("role_grant_count"), c.get("user_grant_count")], lambda: grants_of(c))
        codes.append(s)
        if g is not None:
            data["dataCategoryGrants"][str(c["id"])] = g
    status["dataCategoryGrants"] = next((c for c in codes if c != 200), 200)
    # 토큰 한도 정책(꺼진 정책 포함, 200건씩 끝까지). 대상 이름 · 메모 · 만든 사람은 버린다
    policies, page, st = [], 1, None if src("tokenPolicies") else "absent"
    while page <= 20 and src("tokenPolicies"):
        st, body = fetch(src("tokenPolicies", query=f"page={page}&page_size=200"), "tokenPolicies")
        if not isinstance(body, dict):
            break
        got = body.get("policies") or []
        policies += [only(x, "id", "name", "target_type", "target_id", "period_type", "scope", "agent_deploy_scope", "model_provider", "model_id",
                          "token_limit", "action_on_exceed", "is_active") for x in got]
        if not got or page >= int((body.get("pagination") or {}).get("total_pages") or 1):
            break
        page += 1
    status["tokenPolicies"], data["tokenPolicies"] = st, {"policies": policies}
    # 정책 목록을 읽지 못했으면 앞 판 목록으로 구성원을 읽는다(구성원 읽기도 실패하면 아래에서 앞 판 값을 잇는다)
    carry()
    policies = data["tokenPolicies"]["policies"]
    # 활성 정책의 구성원 사용량(정책당 한 번, 50개까지). 사람 이름은 버린다
    data["tokenPolicyMembers"], codes = {}, [] if src("tokenPolicyMembers") else ["absent"]
    active = [x for x in policies if x.get("is_active") and x.get("id") is not None and src("tokenPolicyMembers")]
    cut("tokenPolicyMembers", min(len(active), 50), len(active))
    for pol in active[:50]:
        s, body = fetch(src("tokenPolicyMembers", pol["id"]), "tokenPolicyMembers")
        codes.append(s)
        if isinstance(body, dict):
            data["tokenPolicyMembers"][str(pol["id"])] = {
                "members": [only(m, "user_id", "used_tokens", "included", "governing") for m in body.get("members") or []],
                "member_count": body.get("member_count"), "pool_used_tokens": body.get("pool_used_tokens")}
    status["tokenPolicyMembers"] = next((c for c in codes if c != 200), 200)
    # 사용량 통계(90일 집계)는 1시간에 한 번만 다시 읽는다. 그 사이에는 앞 판의 값을 그대로 옮긴다(10분 주기마다 집계 조회를 반복하지 않는다)
    USAGE_KEYS = ("executionStats", "failureStats", "tokenUsage")
    usage_at = prev.get("usageReadAt") or 0
    reuse = time.time() - usage_at < 3600 and all(k in (prev.get("data") or {}) for k in USAGE_KEYS)
    # 실행 통계(90일): 요약 · 일별 · 실행 상위(서버 상한 50개) · 상태 · 실행 방식. 워크플로 이름은 버리고 식별자만 남긴다
    top = lambda rows: [only(x, "workflow_id", "user_id", "executions", "avg_time_ms", "max_peak_ram") for x in rows or []]
    status["executionStats"], body = (200, None) if reuse else fetch(src("executionStats", query="days=90&top_n=50"), "executionStats") if src("executionStats") else ("absent", None)
    if isinstance(body, dict):
        tw = body.get("top_workflows") or {}
        data["executionStats"] = {**only(body, "summary", "status_distribution", "execution_type_distribution"),
                                  "daily": [only(x, "date", "executions") for x in (body.get("time_series") or {}).get("daily") or []],
                                  "by_executions": top(tw.get("by_executions")), "by_avg_time": top(tw.get("by_avg_time"))}
    # 실패 통계(90일): 요약 · 상태 · 실패 상위(서버 상한 50개)
    status["failureStats"], body = (200, None) if reuse else fetch(src("failureStats", query="days=90&top_n=50"), "failureStats") if src("failureStats") else ("absent", None)
    if isinstance(body, dict):
        data["failureStats"] = {**only(body, "summary", "status_distribution"),
                                "top": [only(x, "workflow_id", "failures", "error_count", "partial_count") for x in body.get("top_failing_workflows") or []]}
    # 토큰 사용량(90일): 사용자별 합계와 그 사용자가 실행한 Geny 별 횟수 · 토큰(200명씩 끝까지). 사람 이름은 버린다
    usage, page, st = [], 1, 200 if reuse else None if src("tokenUsage") else "absent"
    while page <= 20 and not reuse and src("tokenUsage"):
        st, body = fetch(src("tokenUsage", query=f"page={page}&page_size=200&start_date={TODAY - timedelta(days=90)}&end_date={TODAY}"), "tokenUsage")
        if not isinstance(body, dict):
            break
        got = body.get("users") or []
        usage += [{**only(x, "user_id", "total_interactions", "total_input_tokens", "total_output_tokens", "total_tokens", "last_interaction"),
                   "workflow_usage": {n: only(v, "usage_count", "input_tokens", "output_tokens", "total_tokens") for n, v in (x.get("workflow_usage") or {}).items()}}
                  for x in got]
        if not got or page >= int((body.get("pagination") or {}).get("total_pages") or 1):
            break
        page += 1
    status["tokenUsage"], data["tokenUsage"] = st, {"users": usage, "days": 90}
    if reuse:
        for k in USAGE_KEYS:
            data[k] = prev["data"][k]
            # 앞 판 값을 쓴 원본도 읽은 경로를 그대로 남긴다(경로가 빠진 판과 있는 판이 번갈면 원본 → 관리 화면 연결이 시간마다 바뀐다)
            if (prev.get("urls") or {}).get(k):
                urls.setdefault(k, prev["urls"][k])
    else:
        usage_at = time.time()
    wf = (data.get("agents") or {}).get("workflows", [])
    # 모델 → 그 모델을 쓰는 에이전트(사용 수 큰 순 60개까지). 색인의 워크플로 가운데 에이전트 관리 목록에 있는 것만 남긴다
    listed_ids = {a.get("workflow_id") for a in wf}
    data["llmCatalogWorkflows"], codes = {}, [] if src("llmCatalogWorkflows") else ["absent"]
    used = [x for x in (data.get("llmCatalog") or {}).get("items", []) if int(x.get("workflow_count") or 0) > 0 and x.get("id") is not None and src("llmCatalogWorkflows")]

    def model_agents(it):
        s, body = fetch(src("llmCatalogWorkflows", it["id"]), "llmCatalogWorkflows")
        return s, sorted({w.get("workflow_id") for w in body.get("workflows") or [] if w.get("workflow_id") in listed_ids}) if isinstance(body, dict) else None

    cut("llmCatalogWorkflows", min(len(used), 60), len(used))
    for it in sorted(used, key=lambda x: -int(x.get("workflow_count") or 0))[:60]:
        s, ids = detail("llmCatalogWorkflows", it["id"], [it.get("workflow_count")], lambda: model_agents(it))
        codes.append(s)
        if ids is not None:
            # 앞 판 값이면 지금 관리 목록에 없는 것은 뺀다
            data["llmCatalogWorkflows"][str(it["id"])] = [w for w in ids if w in listed_ids]
    status["llmCatalogWorkflows"] = next((c for c in codes if c != 200), 200)
    # 결재 · 공유 · 도구 판정에 걸리는 에이전트만 정의를 읽는다(엔진 · 쓰는 모델 · 연결된 도구 노드 · 기억 사용)
    seen = {x.get("workflow_id") for x in (data.get("toolPermLogs") or {}).get("logs", [])}
    seen |= {x.get("workflow_id") for x in (data.get("toolPermExceptions") or {}).get("exceptions", [])}
    seen |= {x.get("workflowId") for x in (data.get("inspections") or {}).get("inspections", [])}
    seen |= {x.get("workflowId") for x in (data.get("riskAgents") or {}).get("workflows", []) if x.get("riskLevel")}
    # 결재 문서의 대상 워크플로: app.* 는 workflow_id=<id>, agent.deploy 는 workflow:<id>
    seen |= {m.group(1) or m.group(2) for r in (data.get("approvalLog") or {}).get("rows", []) for m in [re.search(r"workflow_id=([^,|]+)|workflow:([^,|]+)", str(r.get("target_ref") or ""))] if m}
    # 한도 초과 · 임박 · 개별 한도 · 보류 파일이 있는 Geny(40개까지): 화면의 자원 숫자가 설치 전체와 맞도록 그래프에 올린다
    hot = [x.get("workflow_id") for x in (data.get("genyLimits") or {}).get("items", [])
           if x.get("workflow_id") in listed_ids and (x.get("status") in ("over", "near") or x.get("workspace_custom") or x.get("sandbox_custom") or int(x.get("held_files") or 0) > 0)]
    cut("genyLimits", min(len(hot), 40), len(hot))
    seen |= set(hot[:40])
    pick = [a for a in wf if a.get("workflow_id") and (a.get("deployment_stage") != "idle" or a.get("is_shared") or a.get("is_frozen") or a.get("workflow_id") in seen)]
    data["definitions"] = {}

    def definition(a):
        s, body = fetch(src("definitions", a["workflow_id"], query=f"user_id={a.get('user_id') or ''}"), "definitions")
        if not body:
            return s, None
        content = body.get("content") or {}
        # 정의 전체는 크고 프롬프트 · 비밀값이 들어 있어 노드 이름 · 자원 식별자 · 연결만 남긴다.
        # 비밀값(password · api_key 등)은 값을 버리고 「평문으로 채워져 있는 칸 이름」만 남긴다.
        # 모델 칸은 제공사 이름을 적지 않고 모양으로 고른다(<제공사>_model · <제공사>_deployment · model_name 등, 값이 글자인 칸): 새 제공사 노드의 모델 칸도 남는다
        keep = ("provider", "enable_memory", "enable_self_evolution", "tool_exposure", "max_iterations", "cli_max_budget_usd",
                "context_window", "enable_compaction", "max_tokens", "output_length_mode",
                "collection_name", "tool_id", "connection_id", "session_id", "host", "database", "smtp_host", "preset", "search_method", "use_guarder")
        model_field = re.compile(r"(^|_)(model|deployment)(_name|_id)?$", re.I)
        secret = re.compile(r"(password|passwd|api_key|apikey|secret|token)$", re.I)

        def pick_params(ps):
            out = {pp.get("id"): pp.get("value") for pp in ps if pp.get("id") in keep
                   or (model_field.search(str(pp.get("id") or "")) and not isinstance(pp.get("value"), (bool, int, float)))}
            if any(pp.get("id") == "recipient" for pp in ps):
                rcpt = next(str(pp.get("value") or "") for pp in ps if pp.get("id") == "recipient")
                out["recipient_domains"] = sorted({x.split("@")[-1].strip() for x in re.split(r"[,; ]+", rcpt) if "@" in x})
            out["plain_secrets"] = [pp.get("id") for pp in ps if secret.search(str(pp.get("id") or "")) and str(pp.get("value") or "").strip()]
            # 모델 주소는 값 대신 채워졌는지만
            if any(pp.get("id") == "base_url" for pp in ps):
                out["base_url_set"] = any(pp.get("id") == "base_url" and str(pp.get("value") or "").strip() for pp in ps)
            return out

        nodes = [{"id": n.get("id"), "fn": (n.get("data") or {}).get("id"), "name": (n.get("data") or {}).get("nodeName"),
                  "params": pick_params((n.get("data") or {}).get("parameters") or [])}
                 for n in content.get("nodes", [])]
        edges = [{"from": (e.get("source") or {}).get("nodeId"), "to": (e.get("target") or {}).get("nodeId"), "port": (e.get("target") or {}).get("portId")}
                 for e in content.get("edges", [])]
        text = prompt_text.system_prompt(content)
        # kept: 남긴 칸 이름. 칸이 없는 노드는 그 칸을 저장하지 않은 것이고(노드 기본값으로 실행), 앞 판 수집본은 그 칸을 남기지 않았을 수 있다
        return s, {"nodes": nodes, "edges": edges, "kept": sorted(keep), "prompt": prompt_text.fingerprint(text) if text is not None else None}

    for a in pick if src("definitions") else ():
        _s, defn = detail("definitions", a["workflow_id"], [a.get("updated_at"), a.get("node_count"), a.get("edge_count")], lambda: definition(a))
        if defn is not None:
            data["definitions"][a["workflow_id"]] = defn
    # 활동 기록(최근 ACT_DAYS 일): 관리 대시보드 「전체 로그」(로그인 · 결재 · 정책 감지 · 경보 · 관리자 감사 · 오류 · 에이전트 실패 · CLI 실패 · 문의 · 피드백)를
    # 하루씩 옮겨 가며 읽어 앞 판 위에 쌓는다. 지난 날은 끝난 뒤 한 번 다 읽으면 다시 읽지 않고, 오늘은 주기마다 새 줄만(앞 판에 있는 줄이 나올 때까지) 읽는다.
    # 창은 하루씩 민다(ACT_DAYS 를 넘은 날은 버린다). 이 API 는 조회만 한다(xgen-core dashboardLogController, 쓰기 없음).
    # 한 번에 1000줄(쪽 × 크기)까지라, 하루가 넘치면 분류별로 다시 읽고 분류 하나가 넘치면 최근 1000줄만 남긴다(truncated)
    ACT_DAYS, ACT_PAGE = 30, 100
    act_url = src("activity")
    act_prev = (prev.get("data") or {}).get("activity") or {}
    act_keep = {str(TODAY - timedelta(days=i)) for i in range(ACT_DAYS)}
    act_days = {k: v for k, v in (act_prev.get("days") or {}).items() if k in act_keep}
    # 덧말(detail)은 사람이 쓴 글이 아닌 것만: 관리자 감사의 요청 경로 · 오류의 엔드포인트 · 결재 요청의 행위 이름 · 경보 대상(user:<id> · agent:<id>) · 정책 감지 출처 · 문의 분류.
    # 결재 처리 메모 · 오류 문장 · 실패 사유 · 접속 IP · CLI 계정은 버린다. 칸의 뜻은 이 제품 판이 아는 분류(ACT_KNOWN)에만 적용한다
    ACT_EXTRA = {"area", "action", "target_type", "action_type", "action_label", "rule_id", "level", "workflow_id", "provider", "purpose", "superuser", "source", "detected", "rating"}
    ACT_KNOWN = {"access", "approval", "policy", "alarm", "audit", "error", "agent", "llm_cli", "support", "feedback"}

    def trim_act(x):
        cat = x.get("category")
        out = {k: x.get(k) for k in ("id", "category", "event", "status", "severity", "at", "actor", "subject") if x.get(k) not in (None, "")}
        if cat not in ACT_KNOWN:
            # 이 판이 모르는 분류(응답의 분류 목록에 새로 생긴 것): 제목 · 덧말은 가려서 남기고(한 묶음으로 뭉개지지 않게), 덧칸은 이름 · 글이 아닌 짧은 값만
            for k in ("subject", "detail"):
                if x.get(k) not in (None, ""):
                    out[k] = mask(str(x[k]).split("?")[0] if k == "detail" else x[k])
            ex = {k: (v if isinstance(v, (bool, int, float)) else mask(v)) for k, v in (x.get("extra") or {}).items()
                  if not _DROP.search(str(k)) and (isinstance(v, (bool, int, float)) or (isinstance(v, str) and 0 < len(v) <= 40 and "\n" not in v))}
            if ex:
                out["extra"] = ex
            return out
        if x.get("detail") and (cat in ("audit", "error", "alarm", "policy", "support") or x.get("event") == "approval_requested"):
            out["detail"] = str(x["detail"]).split("?")[0][:200]
        if cat in ("error", "support"):
            out.pop("subject", None)  # 오류 문장 · 문의 제목
        ex = {k: v for k, v in (x.get("extra") or {}).items() if k in ACT_EXTRA and v not in (None, "")}
        if ex:
            out["extra"] = ex
        return out

    def act_read(day, cat="all", known=None):
        """하루(한 분류)의 줄을 최근부터 쪽 단위로. known 이 있으면 그 id 가 나오는 쪽에서 멈춘다. 읽지 못하면 None"""
        got, page, first = [], 1, None
        while True:
            st, body = fetch(f"{act_url}?date_from={day}&date_to={day}&category={cat}&page={page}&page_size={ACT_PAGE}", "activity")
            if st != 200 or not isinstance(body, dict) or body.get("failed"):
                return None
            first = first or body
            rows = body.get("items") or []
            got += rows
            if not body.get("has_more") or (known and any(r.get("id") in known for r in rows)):
                return {"items": got, "total": first.get("total"), "counts": {c.get("key"): c.get("count", 0) for c in first.get("categories") or []},
                        "capped": bool(body.get("capped")) and not body.get("has_more")}
            page += 1

    def act_full(day):
        r = act_read(day)
        if r is None:
            return None
        trunc = []
        if r["capped"]:
            r["items"] = []
            for cat, n in r["counts"].items():
                if not n:
                    continue
                one = act_read(day, cat)
                if one is None:
                    return None
                r["items"] += one["items"]
                if one["capped"]:
                    trunc.append(cat)
        return {"items": [trim_act(x) for x in r["items"]], "counts": r["counts"], **({"truncated": trunc} if trunc else {})}

    act_st = 200
    for i in range(ACT_DAYS) if act_url else ():
        day = str(TODAY - timedelta(days=i))
        old = act_days.get(day)
        # 끝난 날(어제 이전)은 끝난 뒤 한 번 읽었으면 그대로 둔다
        if i >= 1 and old and old.get("final"):
            continue
        new = None
        if i == 0 and old:
            # 오늘: 새 줄만 읽어 앞 판에 더한다. 더한 수가 서버의 하루 전체 수와 다르면 그날을 다시 다 읽는다
            r = act_read(day, known={x.get("id") for x in old.get("items") or []})
            if r is not None:
                seen = {x.get("id") for x in old["items"]}
                items = [trim_act(x) for x in r["items"] if x.get("id") not in seen] + old["items"]
                if len(items) == r["total"] and not old.get("truncated"):
                    new = {"items": items, "counts": r["counts"]}
        if new is None:
            new = act_full(day)
        if new is None:
            act_st = 0
            continue
        act_days[day] = {**new, "final": i >= 1, "readAt": install.stamp(INSTALL)}
    status["activity"] = act_st if act_url else "absent"
    data["activity"] = {"days": dict(sorted(act_days.items(), reverse=True)), "windowDays": ACT_DAYS}
    # 인프라 동기화가 쓸 제품 GET(호스트 · GPU · 모델 서빙 · 샌드박스 워커 · 클러스터 현황). 그 스크립트는 직접 로그인하지 못해(브라우저 세션 전용) 이 세션으로 1시간에 한 번 읽어 둔다.
    # 목록은 sync-infra 의 PRODUCT_GETS 하나뿐이다(여기서 다시 적지 않는다). 설정 응답은 같은 비밀값 지우기를 거친다
    pinfra = OUT / "product-infra.json"
    if not pinfra.exists() or time.time() - pinfra.stat().st_mtime > 3600:
        import importlib.util
        spec = importlib.util.spec_from_file_location("sync_infra", Path(__file__).resolve().parent / "sync-infra.py")
        si = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(si)
        got, miss, where = {}, {}, {}
        for k, (op, known) in si.PRODUCT_GETS.items():
            # 경로는 이 설치의 화면 계약에서(위 원본과 같은 규칙). 이 설치에 없는 것은 부르지 않는다
            where[k] = install.api_of(SCREENS, op, known, SCREENS_COMPLETE, SCREEN_PATHS)
            if not where[k]["path"]:
                miss[k] = "absent"
                continue
            st, body = fetch(where[k]["path"])
            if st == 200 and body is not None:
                got[k] = scrub_config(body) if k == "config" and isinstance(body, dict) else body
            else:
                miss[k] = st
        pinfra.write_text(json.dumps({"readAt": install.stamp(INSTALL), "data": got, "missing": miss, "sources": where}, ensure_ascii=False), encoding="utf-8")
    ctx.storage_state(path=str(SESSION))
    b.close()

# 수집 계정: 그 계정의 로그인이 울리는 알림(설치 파일 loginAlertRules)은 어댑터가 장애 알림에서 뺀다. 메일은 남기지 않고 id 만
# 수집 계정은 로그인에 쓴 값(메일 또는 아이디)으로 찾는다
me_row = next((u for u in (data.get("users") or {}).get("users", []) if EMAIL.lower() in (str(u.get("email") or "").lower(), str(u.get("username") or "").lower())), None)
me = (me_row or {}).get("id")
collector = {"user_id": me, "loginAlertRules": INSTALL.get("loginAlertRules") or [], "loggedInAt": logged_in_at}


def learn_quiet():
    """읽기만 해도 감사 줄을 남기는 경로를 배운다: 오늘 · 어제 활동 기록의 관리자 감사 줄 중 행위자가 수집 계정이고, 그 경로를 이번 판이나 앞 판에 읽은 시각과 20초 안에 맞는 줄.
    수집 계정이 사람 계정이기도 해서 사람의 조작과 우연히 겹친 줄 하나로는 배우지 않는다: 서로 다른 판(60초 넘게 떨어진 읽기)의 줄 두 개가 맞으면 그 경로를 읽지 않는 목록에 넣는다.
    경로 변수가 있는 원본(…/{id})이면 그 틀째 넣는다. 배운 목록 · 증거 · 이번 판의 읽기는 원본 폴더의 quiet-learned.json 에 둔다(다음 판이 읽는다)"""
    names = {str(me_row.get(k) or "").strip().lower() for k in ("username", "email", "full_name")} - {""} if me_row else set()
    log = {}
    for path, t in [tuple(x) for x in (QUIET_LEARNED.get("lastReads") or [])] + reads:
        log.setdefault(path, []).append(t)
    tpls = [w["path"] for w in WHERE.values() if w["path"] and "{" in w["path"]]
    learned, cand = dict(QUIET_LEARNED.get("paths") or {}), dict(QUIET_LEARNED.get("candidates") or {})
    for day in (str(TODAY), str(TODAY - timedelta(days=1))):
        for x in ((data.get("activity") or {}).get("days") or {}).get(day, {}).get("items") or []:
            path = str(x.get("detail") or "").split("?")[0]
            if x.get("category") != "audit" or not names or str(x.get("actor") or "").strip().lower() not in names or not path.startswith("/"):
                continue
            try:
                at = datetime.fromisoformat(str(x.get("at"))).timestamp()
            except ValueError:
                continue
            hit = next((t for t in log.get(path, []) if abs(t - at) <= 20), None)
            if hit is None:
                continue
            pat = next((tp for tp in tpls if install.fits(tp, path)), path)
            ev = cand.setdefault(pat, {})
            ev[str(x.get("id"))] = hit
            if len(ev) >= 2 and max(ev.values()) - min(ev.values()) > 60 and pat not in learned:
                learned[pat] = {"learnedAt": install.stamp(INSTALL), "evidence": sorted(ev)[:5]}
    out = {"paths": learned, "candidates": {k: v for k, v in cand.items() if k not in learned},
           "lastReads": [[p, t] for p, t in reads]}
    QUIET_FILE.write_bytes(json.dumps(out, ensure_ascii=False).encode("utf-8"))
    return sorted(set(learned) - set(QUIET_LEARNED.get("paths") or {}))


# 읽는 중에 인증이 끊겼으면(401 · 403 이 여럿이고 부른 원본의 30% 이상) 이번 판은 쓰지 않는다. 앞 판이 그대로 남고 주기는 올리지 않는다
denied = [k for k, x in status.items() if x in (401, 403)]
tried = [k for k, x in status.items() if isinstance(x, int)]
if len(denied) >= 3 and len(denied) * 10 >= len(tried) * 3:
    print(f"인증 거부 {len(denied)}/{len(tried)}({', '.join(denied[:5])} …): 읽는 중 인증이 끊겼습니다. raw.json 은 그대로입니다.")
    sys.exit(1)
new_quiet = learn_quiet()
carry()
raw = {"readAt": install.stamp(INSTALL), "usageReadAt": usage_at, "details": details, "partial": partial, "carried": carried, "auth": {"kind": KIND, "mode": auth_mode}, "base": BASE, "install": INSTALL.get("name"), "collector": collector,
       "status": status, "urls": urls, "badPaths": bad_paths,
       # 원본마다 이 설치의 어느 경로로 읽었나(화면 계약의 요소 · 계약 밖 · 이 설치에 없음)
       "sources": WHERE, "quietLearned": sorted(QUIET_LEARNED.get("paths") or {}) + new_quiet, "data": data}
(OUT / "raw.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
for k, s in status.items():
    print(f"{k:20s} {s}")
print("forms", len(data["formDetails"]), "| agents", len(wf), "| definitions", len(data["definitions"]), "| saved", OUT / "raw.json")
print("login", "this run" if logged_in_at else "reused session", "| collector id", "found" if me is not None else "not found")
print("sources", {f: sum(1 for w in WHERE.values() if w["from"] == f) for f in sorted({w["from"] for w in WHERE.values()})},
      "| absent", [k for k, w in WHERE.items() if w["from"] == "absent"], "| quiet learned now", new_quiet)
print("policies", len(policies), "| members", len(data["tokenPolicyMembers"]), "| catalog", len((data.get("llmCatalog") or {}).get("items", [])),
      "| limits", len((data.get("genyLimits") or {}).get("items", [])))
