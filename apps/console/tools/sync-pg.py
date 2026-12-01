# -*- coding: utf-8 -*-
"""Collect 단계(DB): XGEN 설치의 PostgreSQL 을 읽기만 해서(SELECT 만) 거버넌스 관련 표를 한 파일로 저장한다.

    python tools/sync-pg.py <원본 폴더>      →  <원본 폴더>/pg.json

길: 이 머신 → 점프호스트 → 노드(둘 다 SSH, 설치 파일 ssh) → PostgreSQL 서비스로 가는 SSH 터널. 파드에 들어가지 않고 kubectl 은 get 만 쓴다.
SSH 주소 · 자격을 찾는 곳은 설치 파일(tools/install.py)에서, DB 계정은 클러스터 시크릿에서 실행할 때 읽고 출력 · 저장하지 않는다.
DB 자리(네임스페이스 · 서비스 · 시크릿)는 설치 파일 namespaces.platform · postgres 에 있으면 그것, 없으면 클러스터의 CloudNativePG Cluster 에서 찾고, 못 찾으면 멈춘다.
날짜 창은 설치의 시간대(설치 파일 timezone, 없으면 이 머신의 UTC 오프셋)로 센다.
세션은 읽기 전용 · 문장 제한 15초. 이름이 비밀값인 칸은 값 대신 「있는가」만, 긴 글 · JSON 칸은 고른 것만 가져온다.
호스트 키가 known_hosts 와 다르거나 인증이 거부되면 다시 시도하지 않고 끝낸다(pg.json 을 쓰지 않는다).
SYNC_PG_DSN 을 주면 SSH 없이 그 DB 에 바로 붙는다(쿼리 시험용. 원본 폴더를 꼭 준다).
"""
import base64
import json
import os
import re
import socket
import sys
import threading
import time
from datetime import date, datetime, timedelta
from datetime import time as dtime
from decimal import Decimal
from pathlib import Path
from uuid import UUID

import paramiko
import psycopg
from psycopg.rows import dict_row

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import install  # noqa: E402  설치 파일(tools/install.py)
INSTALL = install.load()
JUMP = install.ssh_target(INSTALL, "jump")
HOST = install.ssh_target(INSTALL, "host")
# 설치 파일에 적힌 DB 자리만 쓴다. 빠진 값은 개발 설치의 이름으로 채우지 않고 클러스터에서 찾는다(find_pg)
NS = (INSTALL.get("namespaces") or {}).get("platform")
SERVICE, SECRET = (INSTALL.get("postgres") or {}).get("service"), (INSTALL.get("postgres") or {}).get("secret")
DSN = os.environ.get("SYNC_PG_DSN")
_pos = install.args()
if DSN and not _pos:
    sys.exit("SYNC_PG_DSN 으로 돌릴 때는 원본 폴더를 줍니다.")
OUT = Path(_pos[0]) if _pos else install.home() / ".live-raw"

# 값이 숫자 · 참거짓 · 시각인 칸은 이름에 token · key 가 들어 있어도 비밀값이 아니다
PLAIN_TYPES = {"smallint", "integer", "bigint", "numeric", "real", "double precision", "boolean", "date", "interval",
               "time without time zone", "timestamp without time zone", "timestamp with time zone"}
SECRET_COL = re.compile(r"pass|secret|token|key|credential|hash|sha\d*$|_enc$|private|webhook|signature|salt|cookie", re.I)
SECRET_NAME = r"API_KEY|SECRET|PASSWORD|PASSWD|TOKEN|ACCESS_KEY|CREDENTIAL|WEBHOOK|ENCRYPTION_KEY|PRIVATE|KEYRING|SIGNING|_KEY$"
SECRET_VALUE = r"^(sk-|eyJ|ghp_|glpat-|xox[abp]-|AKIA|-----BEGIN)"
CONFIG_RELATED = r"approval|share|tool_?perm|sandbox|guard|pii|forbidden|smtp|mail|storage|encrypt|token|quota|governance|risk|deploy|limit|retention|audit|workspace|policy"
D30, D90 = "now() - interval '30 days'", "now() - interval '90 days'"
# 하루 단위 표(usage_date)의 창: 설치의 시간대로 오늘을 센다. 설치 파일 timezone(IANA 이름)이 있으면 그 이름, 없으면 이 머신의 UTC 오프셋
_TZ = INSTALL.get("timezone")
if _TZ and not re.fullmatch(r"[A-Za-z0-9_/+-]+", _TZ):
    sys.exit(f"설치 파일 timezone 값이 시간대 이름이 아닙니다: {_TZ!r}")
_off = int(install.now(INSTALL).utcoffset().total_seconds() // 60)
ZONE = f"'{_TZ}'" if _TZ else f"INTERVAL '{'+' if _off >= 0 else '-'}{abs(_off) // 60:02d}:{abs(_off) % 60:02d}'"
DAY30, DAY90 = (f"to_char((now() AT TIME ZONE {ZONE})::date - {n}, 'YYYY-MM-DD')" for n in (30, 90))
FULL_SCAN_MAX = 3_000_000


def stop(msg):
    print(msg)
    sys.exit(1)


def ssh_account(role):
    """설치 파일이 가리키는 자격 파일의 그 서버 줄(tools/install.py)."""
    acct = install.ssh_account(INSTALL, role)
    if not acct:
        stop(f"설치 파일 credentials.{role} 의 SSH 줄을 찾지 못했습니다.")
    return acct


def ssh(role, sock=None):
    ip, port = install.ssh_target(INSTALL, role)
    marker = role
    user, pw = ssh_account(role)
    c = paramiko.SSHClient()
    c.load_host_keys(os.path.expanduser("~/.ssh/known_hosts"))
    try:
        c.connect(ip, port=port, username=user, password=pw, sock=sock, timeout=20, banner_timeout=30, auth_timeout=30,
                  look_for_keys=False, allow_agent=False)
    except paramiko.AuthenticationException:
        stop(f"{marker} SSH 인증이 거부되어 멈춥니다. 다시 시도하지 않았습니다.")
    except paramiko.SSHException as exc:
        stop(f"{marker} SSH 연결 실패(인증 전): {type(exc).__name__} {str(exc)[:160]}")
    return c, user


def remote(host, cmd):
    _in, out, err = host.exec_command(cmd, timeout=40)
    data = out.read().decode("utf-8", "replace").strip()
    if out.channel.recv_exit_status() != 0:
        stop("원격 명령 실패: " + cmd.split(" -o ")[0] + " | " + err.read().decode("utf-8", "replace").strip()[:200])
    return data


class Tunnel(threading.Thread):
    """127.0.0.1 의 임시 포트 → SSH 채널 → 목적지. 프로세스가 끝나면 같이 닫힌다."""

    def __init__(self, transport, dest):
        super().__init__(daemon=True)
        self.transport, self.dest = transport, dest
        self.srv = socket.socket()
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen(2)
        self.port = self.srv.getsockname()[1]
        self.error = None

    def run(self):
        while True:
            try:
                client, addr = self.srv.accept()
            except OSError:
                return
            try:
                chan = self.transport.open_channel("direct-tcpip", self.dest, addr, timeout=20)
            except Exception as exc:
                self.error = f"{type(exc).__name__} {exc}"
                client.close()
                continue
            for src, dst in ((client, chan), (chan, client)):
                threading.Thread(target=self.pipe, args=(src, dst), daemon=True).start()

    @staticmethod
    def pipe(src, dst):
        try:
            while True:
                data = src.recv(65536)
                if not data:
                    break
                dst.sendall(data)
        except (OSError, EOFError):
            pass
        finally:
            for s in (src, dst):
                try:
                    s.close()
                except OSError:
                    pass


def find_pg(host):
    """설치 파일에 없는 DB 자리를 클러스터에서 찾는다: CloudNativePG Cluster(설치 파일 네임스페이스가 있으면 그 안)가 하나면
    그 쓰기 서비스(status.writeService, 없으면 운영자 규칙 <이름>-rw)와 앱 계정 시크릿(spec.bootstrap.initdb.secret.name, 없으면 <이름>-app).
    없거나 여럿이면 멈춘다(다른 이름으로 채우지 않는다). 설치 파일에 적힌 값은 그대로 둔다."""
    _in, out, err = host.exec_command("kubectl get clusters.postgresql.cnpg.io -A -o json", timeout=40)
    text = out.read().decode("utf-8", "replace")
    try:
        items = (json.loads(text).get("items") or []) if out.channel.recv_exit_status() == 0 else []
    except ValueError:
        items = []
    items = [c for c in items if not NS or (c.get("metadata") or {}).get("namespace") == NS]
    if len(items) != 1:
        stop(f"설치 파일에 DB 자리(namespaces.platform · postgres.service · postgres.secret)가 없고, 클러스터에서 CloudNativePG Cluster 를 하나로 찾지 못했습니다({len(items)}개). "
             "설치 파일에 적어 주세요. " + err.read().decode("utf-8", "replace").strip()[:160])
    md, spec, st = items[0].get("metadata") or {}, items[0].get("spec") or {}, items[0].get("status") or {}
    app_secret = (((spec.get("bootstrap") or {}).get("initdb") or {}).get("secret") or {}).get("name")
    return NS or md.get("namespace"), SERVICE or st.get("writeService") or f"{md.get('name')}-rw", SECRET or app_secret or f"{md.get('name')}-app"


def open_db():
    """(연결, 길 설명, 닫을 것들). 인증 실패는 한 번으로 끝낸다."""
    opts = "-c default_transaction_read_only=on -c statement_timeout=15000"
    common = dict(connect_timeout=20, application_name="agent-gov-ontology-sync", options=opts, autocommit=True, row_factory=dict_row)
    if DSN:
        return psycopg.connect(DSN, **common), {"via": "SYNC_PG_DSN"}, []
    jump, jump_user = ssh("jump")
    try:
        chan = jump.get_transport().open_channel("direct-tcpip", (HOST[0], HOST[1]), ("127.0.0.1", 0), timeout=20)
    except Exception as exc:
        stop(f"점프호스트에서 {HOST[0]}:{HOST[1]} 로 가는 길이 막혀 있습니다(인증 시도 없음): {type(exc).__name__} {exc}")
    host, host_user = ssh("host", sock=chan)
    ns, service, secret = (NS, SERVICE, SECRET) if NS and SERVICE and SECRET else find_pg(host)
    ip = remote(host, f"kubectl -n {ns} get svc {service} -o jsonpath='{{.spec.clusterIP}}'")
    enc = remote(host, f"kubectl -n {ns} get secret {secret} -o jsonpath='{{.data.username}} {{.data.password}} {{.data.dbname}}'").split()
    if not re.fullmatch(r"[0-9.]+", ip) or len(enc) != 3:
        stop(f"서비스 {service} 의 주소나 시크릿 {secret} 의 username · password · dbname 을 읽지 못했습니다.")
    user, pw, db = (base64.b64decode(x).decode("utf-8") for x in enc)
    tunnel = Tunnel(host.get_transport(), (ip, 5432))
    tunnel.start()
    try:
        conn = psycopg.connect(host="127.0.0.1", port=tunnel.port, dbname=db, user=user, password=pw, sslmode="require", gssencmode="disable", **common)
    except psycopg.OperationalError as exc:
        text = str(exc).strip().splitlines()[-1][:200] if str(exc).strip() else type(exc).__name__
        if "authentication failed" in str(exc):
            stop("PostgreSQL 인증이 거부되어 멈춥니다. 다시 시도하지 않았습니다.")
        stop(f"PostgreSQL 연결 실패: {text} | 터널: {tunnel.error or 'ok'}")
    route = {"via": "ssh-tunnel", "jump": f"{jump_user}@{JUMP[0]}:{JUMP[1]}", "host": f"{host_user}@{HOST[0]}",
             "service": f"{service}.{ns} ({ip}:5432)", "database": db, "user": user, "credentialSource": f"secret {ns}/{secret}",
             "foundBy": "install file" if NS and SERVICE and SECRET else "CloudNativePG Cluster"}
    return conn, route, [host, jump]


def plain(o):
    if isinstance(o, (datetime, date, dtime)):
        return o.isoformat()
    if isinstance(o, timedelta):
        return o.total_seconds()
    if isinstance(o, Decimal):
        return int(o) if o == o.to_integral_value() else float(o)
    if isinstance(o, UUID):
        return str(o)
    if isinstance(o, (bytes, memoryview)):
        return None
    return str(o)


def as_dict(text):
    try:
        v = json.loads(text) if text else None
    except ValueError:
        return {}
    return v if isinstance(v, dict) else {}


class Collector:
    def __init__(self, cur):
        self.cur = cur
        self.tables, self.sql, self.counts, self.missing, self.errors, self.capped, self.skipped, self.used = {}, {}, {}, [], {}, {}, {}, set()
        cur.execute("SET default_transaction_read_only = on")
        cur.execute("SET statement_timeout = '15s'")
        cur.execute("SHOW default_transaction_read_only")
        if cur.fetchone()["default_transaction_read_only"] != "on":
            stop("읽기 전용 세션이 아니어서 멈춥니다.")
        cur.execute("SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position")
        self.cols = {}
        for r in cur.fetchall():
            self.cols.setdefault(r["table_name"], {})[r["column_name"]] = r["data_type"]
        cur.execute("SELECT n.nspname AS schema, c.relname AS name, c.reltuples::bigint AS reltuples FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                    "WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_toast' ORDER BY 1, 2")
        self.estimates = [[r["schema"], r["name"], r["reltuples"]] for r in cur.fetchall()]
        self.est = {name: n for schema, name, n in self.estimates if schema == "public"}

    def lacks(self, key, needs):
        """needs: 표 이름 또는 표.칸. 없으면 그 키를 null 로 두고 어디를 봤는지 남긴다."""
        for need in needs:
            table, _, col = need.partition(".")
            self.used.add(table)
            if table not in self.cols or (col and col not in self.cols[table]):
                self.tables[key] = None
                self.missing.append({"key": key, "need": need, "lookedIn": "public (information_schema.columns)"})
                return True
        return False

    def run(self, key, sql, needs=(), limit=None, full_scan=None):
        if self.lacks(key, needs):
            return None
        if full_scan and self.est.get(full_scan, 0) > FULL_SCAN_MAX:
            self.tables[key] = None
            self.errors[key] = f"skipped: {full_scan} has about {self.est[full_scan]} rows and the query has no time filter"
            return None
        if limit:
            sql += f" LIMIT {limit + 1}"
        self.sql[key] = " ".join(sql.split())
        try:
            self.cur.execute(sql)
            rows = self.cur.fetchall()
        except psycopg.Error as exc:
            self.tables[key] = None
            self.errors[key] = f"{type(exc).__name__}: {str(exc).strip().splitlines()[0][:200]}"
            return None
        if limit and len(rows) > limit:
            rows, self.capped[key] = rows[:limit], limit
        self.tables[key], self.counts[key] = rows, len(rows)
        return rows

    def dump(self, key, table, text=(), jsonb=(), drop=(), flag=(), keep=(), extra=None, order="id", limit=5000, cap=300):
        """표의 줄을 그대로. 비밀값 이름은 has_<칸>, 글(text) · JSON 칸은 고른 것만, 문자열은 cap 자까지."""
        if self.lacks(key, [table]):
            return None
        parts, skipped = [], []
        for c, t in self.cols[table].items():
            q = f'"{c}"'
            if c in drop:
                continue
            if c in flag or (c not in keep and t not in PLAIN_TYPES and SECRET_COL.search(c)):
                parts.append(f"({q} IS NOT NULL AND {q}::text <> '') AS \"has_{c}\"")
            elif t == "bytea" or (t == "text" and c not in text) or (t in ("json", "jsonb") and c not in jsonb):
                skipped.append(c)
            elif t in ("text", "character varying", "character"):
                parts.append(f"left({q}::text, {cap}) AS {q}")
            elif t in ("json", "jsonb", "ARRAY"):
                parts.append(f"CASE WHEN pg_column_size({q}) <= 8192 THEN {q} END AS {q}")
            else:
                parts.append(q)
        parts += [f'{expr} AS "{name}"' for name, expr in (extra or {}).items()]
        if skipped:
            self.skipped[key] = skipped
        by = f' ORDER BY "{order}" DESC' if order in self.cols[table] else ""
        return self.run(key, f'SELECT {", ".join(parts)} FROM "{table}"{by}', limit=limit)


def collect(c):
    io = "execution_io"
    # 1. 사람 · 역할
    c.dump("users", "users", drop=("preferences", "pending_sso_code", "last_login_ip", "last_login_mac"), limit=20000)
    c.dump("roles", "roles", text=("description",))
    c.dump("userRoles", "user_roles", limit=50000)
    c.dump("permissions", "permissions", limit=20000)
    c.dump("rolePermissions", "role_permissions", limit=50000)
    c.dump("userPermissions", "user_permissions", limit=50000)
    c.dump("roleSupervision", "role_supervision")

    # 2. 에이전트(워크플로)
    rows = c.dump("workflows", "workflow_meta", jsonb=("share_permissions", "share_users"), limit=20000,
                  extra={"is_frozen": "(COALESCE(metadata, '') LIKE '%\"frozen\"%')", "metadata_head": "left(metadata, 4000)"}
                  if "metadata" in c.cols.get("workflow_meta", {}) else None)
    for r in rows or []:
        meta = as_dict(r.pop("metadata_head", None))
        frozen = meta.get("frozen") if isinstance(meta.get("frozen"), dict) else {}
        r["metadata_keys"] = sorted(meta)
        r["frozen"] = {k: frozen.get(k) for k in ("from_workflow_id", "seq", "at", "by", "pending") if k in frozen} or None
    c.dump("deployMeta", "deploy_meta", text=("public_policy",), drop=("deploy_start_msg", "deploy_error_msg", "deploy_msg_selection", "deploy_img", "deploy_style"), limit=20000)
    c.run("workflowVersions", "SELECT workflow_id, count(*) AS versions, max(version) AS latest_version, max(version) FILTER (WHERE current_use) AS current_version, "
          "max(created_at) AS last_version_at FROM workflow_version GROUP BY workflow_id ORDER BY workflow_id",
          needs=["workflow_version.workflow_id", "workflow_version.version", "workflow_version.current_use"], limit=20000, full_scan="workflow_version")
    c.dump("workflowModelUsage", "workflow_model_usage", limit=50000)
    c.dump("workflowLlmCredentials", "workflow_llm_credentials", limit=20000)

    # 3. 실행(최근 90일 창 안에서만 센다)
    c.run("executionsByWorkflow", f"SELECT workflow_id, count(*) AS runs_90d, count(*) FILTER (WHERE created_at >= {D30}) AS runs_30d, max(created_at) AS last_run_at, "
          f"count(DISTINCT user_id) AS users_90d, count(DISTINCT user_id) FILTER (WHERE created_at >= {D30}) AS users_30d "
          f"FROM {io} WHERE created_at >= {D90} GROUP BY workflow_id ORDER BY runs_90d DESC",
          needs=[f"{io}.workflow_id", f"{io}.user_id", f"{io}.created_at"], limit=20000)
    c.run("executionsByWorkflowEntry", "SELECT io.workflow_id, COALESCE(substring(io.interaction_id from '^[A-Za-z]{1,12}[_-]'), '') AS interaction_prefix, "
          f"COALESCE(em.execution_type, '') AS execution_type, count(*) AS runs_90d, count(*) FILTER (WHERE io.created_at >= {D30}) AS runs_30d "
          f"FROM {io} io LEFT JOIN execution_meta em ON em.id = io.execution_meta_id WHERE io.created_at >= {D90} GROUP BY 1, 2, 3 ORDER BY runs_90d DESC",
          needs=[f"{io}.interaction_id", f"{io}.execution_meta_id", "execution_meta.execution_type"], limit=20000)
    c.run("executionsByUser", f"SELECT user_id, count(*) AS runs_90d, count(*) FILTER (WHERE created_at >= {D30}) AS runs_30d, count(DISTINCT workflow_id) AS workflows_90d, "
          f"max(created_at) AS last_run_at FROM {io} WHERE created_at >= {D90} GROUP BY user_id ORDER BY runs_90d DESC",
          needs=[f"{io}.user_id", f"{io}.workflow_id", f"{io}.created_at"], limit=20000)
    c.run("executionSessionsByWorkflow", "SELECT workflow_id, count(*) AS sessions, count(*) FILTER (WHERE execution_type = 'schedule') AS schedule_sessions, "
          "min(created_at) AS first_at, max(updated_at) AS last_activity_at FROM execution_meta GROUP BY workflow_id ORDER BY sessions DESC",
          needs=["execution_meta.workflow_id", "execution_meta.execution_type", "execution_meta.updated_at"], limit=20000, full_scan="execution_meta")

    # 4. 토큰(관리 화면의 사용자 토큰 대시보드와 같은 표 · 같은 식: 입력 + 출력)
    tok = lambda col, since=None: f"COALESCE(sum(COALESCE({col}, 0))" + (f" FILTER (WHERE created_at >= {since})" if since else "") + ", 0)"
    model = "COALESCE(NULLIF(model_name, ''), NULLIF(token_model, ''), '')" if "token_model" in c.cols.get(io, {}) else "COALESCE(model_name, '')"
    c.run("tokenUsage", f"SELECT user_id, workflow_id, COALESCE(provider, '') AS provider, {model} AS model, "
          f"count(*) AS interactions_90d, {tok('input_tokens')} AS input_tokens_90d, {tok('output_tokens')} AS output_tokens_90d, "
          f"{tok('COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)')} AS total_tokens_90d, "
          f"count(*) FILTER (WHERE created_at >= {D30}) AS interactions_30d, {tok('input_tokens', D30)} AS input_tokens_30d, {tok('output_tokens', D30)} AS output_tokens_30d, "
          f"{tok('COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)', D30)} AS total_tokens_30d "
          f"FROM {io} WHERE created_at >= {D90} AND user_id IS NOT NULL GROUP BY 1, 2, 3, 4 ORDER BY total_tokens_90d DESC",
          needs=[f"{io}.input_tokens", f"{io}.output_tokens", f"{io}.provider", f"{io}.model_name"], limit=20000)
    day = lambda col, since=None: f"COALESCE(sum({col})" + (f" FILTER (WHERE usage_date >= {since})" if since else "") + ", 0)"
    daily = ", ".join(f"{day(col, since)} AS {name}_{label}" for label, since in (("90d", None), ("30d", DAY30))
                      for col, name in (("interaction_count", "interactions"), ("input_tokens", "input_tokens"), ("output_tokens", "output_tokens"),
                                        ("tool_tokens", "tool_tokens"), ("total_tokens", "total_tokens"), ("total_tokens_deployed", "total_tokens_deployed")))
    daily_needs = ["usage_date", "interaction_count", "input_tokens", "output_tokens", "tool_tokens", "total_tokens", "total_tokens_deployed"]
    c.run("tokenUsageDaily", f"SELECT user_id, {daily}, max(usage_date) AS last_usage_date FROM token_usage_daily WHERE usage_date >= {DAY90} GROUP BY user_id ORDER BY 2 DESC",
          needs=[f"token_usage_daily.{x}" for x in daily_needs], limit=20000)
    c.run("tokenUsageDailyModel", f"SELECT user_id, model_provider, model_id, {daily}, max(usage_date) AS last_usage_date FROM token_usage_daily_model "
          f"WHERE usage_date >= {DAY90} GROUP BY 1, 2, 3 ORDER BY 4 DESC", needs=[f"token_usage_daily_model.{x}" for x in daily_needs + ["model_provider", "model_id"]], limit=20000)
    c.dump("tokenQuotaPolicies", "token_quota_policies")
    c.run("tokenQuotaAuditByAction", f"SELECT action, count(*) AS n, count(*) FILTER (WHERE created_at >= {D30}) AS n_30d, max(created_at) AS last_at "
          "FROM token_quota_audit_logs GROUP BY action ORDER BY n DESC", needs=["token_quota_audit_logs.action"], full_scan="token_quota_audit_logs")

    # 5. 예약 작업(Geny 의 예약은 schedule_sessions 에 산다. 워크플로 id 는 workflow_request 글 안에 있다)
    sched = c.cols.get("schedule_sessions", {})
    rows = c.dump("schedules", "schedule_sessions", extra={
        **({"workflow_id": "substring(workflow_request from '\"workflow_id\"\\s*:\\s*\"([^\"]+)\"')"} if "workflow_request" in sched else {}),
        **({"schedule_config_head": "left(schedule_config, 2000)"} if "schedule_config" in sched else {}),
        **({"metadata_head": "left(metadata, 2000)"} if "metadata" in sched else {})})
    for r in rows or []:
        cfg, meta = as_dict(r.pop("schedule_config_head", None)), as_dict(r.pop("metadata_head", None))
        r.update({k: cfg.get(k) for k in ("schedule_type", "cron_expression", "interval_seconds", "timezone")})
        r.update({k: meta.get(k) for k in ("created_by_agent", "job_kind", "notify")})
    c.run("scheduleRuns", f"SELECT session_id, status, count(*) AS runs_90d, count(*) FILTER (WHERE created_at >= {D30}) AS runs_30d, max(started_at) AS last_started_at "
          f"FROM schedule_execution_logs WHERE created_at >= {D90} GROUP BY 1, 2 ORDER BY runs_90d DESC",
          needs=["schedule_execution_logs.session_id", "schedule_execution_logs.status", "schedule_execution_logs.started_at"], limit=20000)
    c.run("genyAgentTasks", "SELECT workflow_id, user_id, kind, status, count(*) AS n, max(created_at) AS last_created_at FROM geny_agent_tasks GROUP BY 1, 2, 3, 4 ORDER BY n DESC",
          needs=["geny_agent_tasks.workflow_id", "geny_agent_tasks.user_id", "geny_agent_tasks.kind", "geny_agent_tasks.status"], limit=5000, full_scan="geny_agent_tasks")
    c.dump("dbScheduleQueries", "db_schedule_queries")

    # 6. 결재
    c.dump("approvalActionPolicies", "approval_action_policies")
    c.dump("approvalLines", "approval_lines", text=("followup_line_ids",))
    c.dump("approvalLineSteps", "approval_line_steps", order="line_id", limit=20000)
    c.dump("approvalForms", "approval_forms")
    c.dump("approvalFormSteps", "approval_form_steps", order="form_id", limit=20000)
    c.dump("approvalFormBlocks", "approval_form_blocks", order="form_id", limit=20000)
    c.dump("approvalRequests", "approval_requests", drop=("cancel_note", "apply_error"), limit=5000)
    c.dump("approvalRequestSteps", "approval_request_steps", drop=("note",), order="request_id", limit=30000)
    c.dump("approvalRequestStepChanges", "approval_request_step_changes", limit=5000)
    c.dump("approvalRequestFollowups", "approval_request_followups", limit=5000)
    c.run("approvalRequestBlocks", "SELECT request_id, block_type, count(*) AS blocks, count(*) FILTER (WHERE data IS NOT NULL AND data <> '') AS filled "
          "FROM approval_request_blocks GROUP BY 1, 2 ORDER BY request_id DESC",
          needs=["approval_request_blocks.request_id", "approval_request_blocks.block_type", "approval_request_blocks.data"], limit=30000, full_scan="approval_request_blocks")
    c.dump("approvalPolicyHistory", "approval_policy_history", limit=2000)

    # 7. 도구 권한
    c.dump("toolPermissionPolicies", "tool_permission_policies", jsonb=("kinds",), order="role_name")
    c.dump("toolPermissionSettings", "tool_permission_settings", keep=("key",), order="key")
    c.dump("toolPermissionExceptions", "tool_permission_exceptions", drop=("reason",))
    c.run("toolPermissionLogs", "SELECT roles, user_id, is_superuser, kind, decision, mode, surface, count(*) AS n, max(ts) AS last_ts "
          f"FROM tool_permission_logs WHERE ts >= {D30} GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY n DESC",
          needs=[f"tool_permission_logs.{x}" for x in ("roles", "user_id", "is_superuser", "kind", "decision", "mode", "surface", "ts")], limit=20000)

    # 8. 자원 한도와 저장된 사용량
    c.dump("resourcePolicy", "agent_resource_policy", drop=("updated_by_name",))
    c.dump("resourceLimits", "agent_resource_limits", drop=("updated_by_name",), limit=20000)
    c.dump("resourceLimitChanges", "agent_resource_limit_changes", drop=("actor_name",))
    live = "COALESCE(is_dir, 0) = 0 AND COALESCE(deleted, 0) = 0"
    c.run("workspaceUsage", f"SELECT workflow_id, count(*) FILTER (WHERE {live}) AS files, COALESCE(sum(size) FILTER (WHERE {live}), 0) AS bytes "
          "FROM geny_workspace_entries GROUP BY workflow_id ORDER BY bytes DESC",
          needs=[f"geny_workspace_entries.{x}" for x in ("workflow_id", "is_dir", "deleted", "size")], limit=20000, full_scan="geny_workspace_entries")

    # 9. 거버넌스 기록
    c.dump("riskAssessments", "governance_risk_assessments", limit=20000)
    c.dump("riskHistory", "governance_risk_history")
    c.dump("inspections", "governance_monitoring_inspections")
    c.dump("inspectionLogs", "governance_monitoring_inspection_logs")
    c.dump("reviewHistory", "governance_review_history")
    c.dump("appliedPolicies", "agent_applied_policies", limit=20000)
    for key, table in (("piiPolicies", "piis"), ("forbiddenWords", "forbidden_words")):
        c.dump(key, table, flag=("regex_pattern",), jsonb=("model_input_targets",),
               extra={"regex_pattern_length": "length(regex_pattern)"} if "regex_pattern" in c.cols.get(table, {}) else None)
    c.dump("riskPolicies", "risk_assessment_policies")
    c.dump("riskTemplates", "risk_assessment_templates")
    pel = [f"policy_event_log.{x}" for x in ("policy_type", "source", "policy_names", "total_detected", "created_at")]
    c.run("policyEventsByPolicyDay", "SELECT policy_type, source, COALESCE(pn, '') AS policy_name, created_at::date AS day, count(*) AS events "
          f"FROM policy_event_log LEFT JOIN LATERAL unnest(policy_names) AS pn ON true WHERE created_at >= {D30} GROUP BY 1, 2, 3, 4 ORDER BY day DESC, events DESC", needs=pel, limit=20000)
    c.run("policyEventsByDay", "SELECT policy_type, source, created_at::date AS day, count(*) AS events, COALESCE(sum(total_detected), 0) AS detected, "
          f"count(DISTINCT workflow_id) AS workflows, count(DISTINCT user_id) AS users FROM policy_event_log WHERE created_at >= {D30} GROUP BY 1, 2, 3 ORDER BY day DESC",
          needs=pel + ["policy_event_log.workflow_id", "policy_event_log.user_id"], limit=20000)
    c.run("adminAuditByAction", f"SELECT category, action, status, count(*) AS n, max(created_at) AS last_at FROM admin_audit_logs WHERE created_at >= {D30} "
          "GROUP BY 1, 2, 3 ORDER BY n DESC", needs=["admin_audit_logs.category", "admin_audit_logs.action", "admin_audit_logs.status"], limit=5000)
    c.run("governanceAuditByAction", f"SELECT category, action, count(*) AS n, max(created_at) AS last_at FROM governance_audit_logs WHERE created_at >= {D30} "
          "GROUP BY 1, 2 ORDER BY n DESC", needs=["governance_audit_logs.category", "governance_audit_logs.action"], limit=5000)

    # 10. 자산
    host_of = lambda expr: f"substring({expr} from '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/:?#@]+)')"
    c.dump("dbConnections", "db_connections", flag=("db_host", "db_username", "additional_hosts"), text=("allowed_query_types", "denied_operations"), jsonb=("share_permissions",))
    c.dump("collections", "vector_db", jsonb=("share_permissions",), limit=20000)
    atc = c.cols.get("api_tool_collections", {})
    c.dump("apiToolCollections", "api_tool_collections", extra={"base_url_host": host_of("base_url")} if "base_url" in atc else None)
    c.dump("apiTools", "tools", jsonb=("share_permissions",), limit=20000, extra={"api_url_host": host_of("api_url")} if "api_url" in c.cols.get("tools", {}) else None)
    c.dump("mcpSessions", "mcp_sessions", jsonb=("share_permissions",))
    c.dump("mcpItems", "mcp_items", drop=("server_command", "working_dir", "icon_url"))
    c.dump("mcpCatalogItems", "mcp_catalog_items", text=("visible_roles",), drop=("icon_url", "homepage_url", "docs_url"))
    c.dump("sshServers", "xgen_user_ssh_servers", flag=("host", "username"), drop=("name", "description", "port"))
    c.dump("sshSettings", "xgen_user_ssh_settings", limit=20000)
    caps = c.cols.get("llm_model_catalog", {}).get("capabilities") in ("json", "jsonb")
    c.dump("llmModels", "llm_model_catalog", jsonb=("role_allowlist",), extra={
        "capability_kind": "capabilities->>'kind'", "capability_cli_backend": "capabilities->>'cli_backend'", "capability_supports_vision": "capabilities->>'supports_vision'",
        "capability_max_context": "capabilities->>'max_context'", "base_url_host": host_of("capabilities->>'base_url'"),
        "has_api_key": "(COALESCE(btrim(capabilities->>'api_key'), '') <> '')"} if caps else None)
    c.dump("llmProviders", "llm_provider_catalog", jsonb=("role_allowlist",))
    c.dump("roleModelOverrides", "role_llm_model_override", limit=20000)
    c.dump("llmCredentials", "llm_credentials", jsonb=("allowed_roles",), drop=("fingerprint", "slug", "label"))
    c.dump("apps", "geny_app_store")
    c.dump("devstudioDeployRequests", "devstudio_deploy_requests")
    c.dump("chatShares", "chat_shares", drop=("title", "user_name"))
    c.dump("workspaceShares", "geny_workspace_shares")
    c.dump("ragApprovalRequests", "rag_approval_requests", drop=("summary", "decision_note"))
    c.dump("userTools", "geny_user_tools", drop=("entrypoint",))

    # 11. 설정(이름이나 값이 비밀값으로 보이면 DB 안에서 값을 가린다)
    simple = r"COALESCE(config_value, '') ~* '^(true|false|-?[0-9]+(\.[0-9]+)?)$'"
    hidden = f"(((env_name ~* '{SECRET_NAME}' OR config_path ~* '{SECRET_NAME}') AND NOT {simple}) OR COALESCE(config_value, '') ~ '{SECRET_VALUE}')"
    c.run("config", "SELECT id, env_name, config_path, data_type, category, updated_at, (config_value IS NOT NULL AND config_value <> '') AS has_value, "
          f"{hidden} AS masked, CASE WHEN {hidden} THEN NULL ELSE left(config_value, 2000) END AS config_value FROM persistent_configs "
          f"WHERE env_name ~* '{CONFIG_RELATED}' OR config_path ~* '{CONFIG_RELATED}' OR COALESCE(category, '') ~* '{CONFIG_RELATED}' ORDER BY config_path",
          needs=[f"persistent_configs.{x}" for x in ("env_name", "config_path", "config_value", "data_type", "category")], limit=5000)

    # 정의 글을 훑는 쿼리라 마지막에 둔다(관리 화면의 Geny 판정과 같은 조건)
    c.run("agentGenyWorkflowIds", "SELECT workflow_id FROM workflow_meta WHERE workflow_data LIKE '%\"agents/geny\"%' ORDER BY workflow_id",
          needs=["workflow_meta.workflow_data"], limit=20000, full_scan="workflow_meta")


def main():
    started = time.time()
    conn, route, closers = open_db()
    cur = conn.cursor()
    cur.execute("SELECT current_database() AS database, current_user AS \"user\", current_setting('server_version') AS version, pg_is_in_recovery() AS standby")
    server = cur.fetchone()
    c = Collector(cur)
    collect(c)
    conn.close()
    for x in closers:
        x.close()
    raw = {"readAt": install.stamp(INSTALL), "source": "postgres", "tables": c.tables,
           "meta": {"route": route, "server": server, "sql": c.sql, "rowCounts": c.counts, "missing": c.missing, "errors": c.errors, "capped": c.capped,
                    "skippedColumns": c.skipped, "columns": {t: c.cols[t] for t in sorted(c.used) if t in c.cols}, "tableEstimates": c.estimates,
                    "seconds": round(time.time() - started, 1)}}
    OUT.mkdir(parents=True, exist_ok=True)
    text = json.dumps(raw, ensure_ascii=False, default=plain)
    (OUT / "pg.json").write_text(text, encoding="utf-8")
    for k in c.tables:
        print(f"{k:28s} {c.counts.get(k, 'null')}{' (capped)' if k in c.capped else ''}")
    print("missing", len(c.missing), "| errors", len(c.errors), "| bytes", len(text.encode("utf-8")), "| seconds", raw["meta"]["seconds"], "| saved", OUT / "pg.json")
    for k, v in c.errors.items():
        print("error", k, v)


if __name__ == "__main__":
    main()
