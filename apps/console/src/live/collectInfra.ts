// Collect 단계(제품 안 · 인프라): 관리자 세션으로 읽은 제품 관리 API 응답만으로 인프라 원본(InfraRaw)을 만든다(GET 만, 쓰기 0회).
// tools/sync-infra.py 가 클러스터 길(kubectl · ssh · ArgoCD) 없이 제품 길만 읽은 때와 같은 값을 낸다: 노드 상태 · 네트워크 정책 · GPU 사용률은
// 클러스터 현황 API(그 설치의 Prometheus), 호스트 · GPU 메모리는 시스템 상태 · 모델 서버 응답, 모델 서빙 · 데이터 서비스는 제품 설정 · 모델 카탈로그,
// 샌드박스 워커는 샌드박스 응답에서. 쿠버네티스 객체(워크로드 · 서비스 · 볼륨 · 배포 앱)는 이 길로 보이지 않아 빈 목록이다.
// 어댑터(adapters/infra.ts)가 읽는 칸만 만든다. 사이트 원본 파일의 읽은 길 기록(meta) · 사용량 표(usage) · 서빙 주소를 읽는 워크로드 표(servingCallers, 서비스 저장소 코드에서 정함)는 두지 않는다.

import type { InfraRaw } from '../adapters/infra';
import { arr, cpLen, g, isDict, or, pyInt, pyStr, pyStrip, truthy, PY_WS, type Dict, type J } from './py';

// 원본 → (그 원본을 읽는 관리 화면 요소의 api-client 함수 이름, 이 제품 판에서 아는 경로). tools/sync-infra.py PRODUCT_GETS 와 같다
export const INFRA_GETS: Record<string, [string | null, string]> = {
  systemStatus: ['getSystemStatus', '/api/admin/system/status'],
  serverStatus: ['getServerStatus', '/api/server-status'],
  clusterServers: [null, '/api/cluster/servers'],
  servingStatus: [null, '/api/model-serving/status'],
  servingList: [null, '/api/management/list'],
  servingBackends: [null, '/api/management/backends'],
  localModels: [null, '/api/models/local'],
  llmStatus: [null, '/api/llm/status'],
  llmCatalog: [null, '/api/admin/llm-catalog'],
  config: ['fetchAllConfigs', '/api/config/persistent'],
  sandboxes: ['fetchSandboxInventory', '/api/agentflow/geny-resources/sandboxes'],
  cluster: [null, '/api/admin/system/cluster'],
};

const PROM = 'product-api (prometheus)';
const URL_USERINFO = /:\/\/([^/\s:@]+):([^@\s/]+)@/g;
const SECRET_NAME = /pass|secret|token|key|credential|authorization|webhook|dsn/i;
const HAS_WS = new RegExp(`[${PY_WS}]`);
const HTTP = /^https?:\/\//;

/** 제품이 놓인 주소의 상위 도메인(dev.example.com → example.com). 공인 주소 가운데 이 도메인 아래 주소는 외부 제공사가 아니라 회사 도메인으로 본다.
 *  IP · 한 마디 이름은 없다. 두 마디 이름은 그대로 */
export function companyDomainsOf(hostname: string): string[] {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!h || ipv4(h) || h.includes(':')) return [];
  const parts = h.split('.');
  return parts.length < 2 ? [] : [parts.length === 2 ? h : parts.slice(1).join('.')];
}

// ── Python 값(같은 결과를 내려고) ──
/** round(x, n): 소수 자리 반올림, 정확히 반이면 짝수 쪽 */
const pyRound = (x: number, n = 0): number => {
  const exact = x.toFixed(Math.min(100, n + 30));
  const dot = exact.indexOf('.');
  const rest = exact.slice(dot + 1 + n);
  if (/^50*$/.test(rest)) {
    const down = Number(exact.slice(0, dot + 1 + n).replace(/\.$/, ''));
    const unit = 10 ** -n;
    const last = Math.round(Math.abs(down) / unit) % 2;
    return last === 0 ? down : Number((down + Math.sign(x || 1) * unit).toFixed(n));
  }
  return Number(x.toFixed(n));
};
/** datetime.fromtimestamp(t, timezone.utc).isoformat() */
const isoUtc = (t: number): string => {
  let sec = Math.floor(t);
  let micro = pyRound((t - sec) * 1e6);
  if (micro >= 1e6) { sec += 1; micro -= 1e6; }
  const d = new Date(sec * 1000).toISOString().slice(0, 19);
  return `${d}${micro ? `.${String(micro).padStart(6, '0')}` : ''}+00:00`;
};
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const lower = (v: unknown) => pyStr(or(v, '')).toLowerCase();
const maskUrl = (v: string) => v.replace(URL_USERINFO, '://$1:<set>@');
/** mask(name, value): 이름이 비밀값 낱말을 품으면 값 대신 있는지만 */
const mask = (name: string, value: J): J => {
  if (Array.isArray(value) || isDict(value)) return value;
  if (SECRET_NAME.test(name)) return ['', 'None'].includes(pyStrip(pyStr(value === null || value === undefined ? '' : value))) ? '<empty>' : '<set>';
  return typeof value === 'string' ? maskUrl(value) : value;
};

// ── 주소 ──
const ipv4 = (h: string) => /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(h);
// ipaddress 의 is_private(IPv4): 사설 · 루프백 · 링크 로컬 · 문서용 · 예약 대역
const PRIVATE4: [number, number][] = [[0x00000000, 8], [0x0a000000, 8], [0x7f000000, 8], [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 29], [0xc00000aa, 31],
  [0xc0000200, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24], [0xf0000000, 4], [0xffffffff, 32]];
const private4 = (h: string) => {
  const n = h.split('.').reduce((a, x) => a * 256 + Number(x), 0);
  return PRIVATE4.some(([net, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(net / 2 ** (32 - bits)));
};
/** urllib.parse.urlsplit 의 hostname(소문자) · port · scheme */
const splitUrl = (url: string) => {
  const full = url.includes('://') ? url : `http://${url}`;
  const scheme = full.slice(0, full.indexOf(':')).toLowerCase();
  const netloc = full.slice(full.indexOf('://') + 3).split(/[/?#]/)[0];
  const hp = netloc.slice(netloc.lastIndexOf('@') + 1);
  const v6 = /^\[([^\]]*)\](?::(.*))?$/.exec(hp);
  const host = (v6 ? v6[1] : hp.split(':')[0]).toLowerCase();
  const portText = v6 ? v6[2] : hp.includes(':') ? hp.slice(hp.indexOf(':') + 1) : undefined;
  const port = portText && /^\d+$/.test(portText) ? Number(portText) : null;
  return { scheme, host, port };
};
interface Loc { host: string; port: number; scheme: string; location: string; detail: string }
/** 주소가 어디를 가리키나: in-cluster / internal-network / public-internet (+ 세부) */
const locate = (url: string, serviceNames: Set<string>, nodeIps: Set<string>, company: string[]): Loc => {
  const u = splitUrl(url);
  const host = u.host;
  const base = { host, port: u.port || (u.scheme === 'https' ? 443 : 80), scheme: u.scheme };
  if (['localhost', '127.0.0.1', '0.0.0.0'].includes(host)) return { ...base, location: 'in-cluster', detail: 'pod-local (same pod as the caller)' };
  const v6 = host.includes(':') && /^[0-9a-f:.]+$/.test(host);
  if (ipv4(host) || v6) {
    if (nodeIps.has(host)) return { ...base, location: 'internal-network', detail: 'cluster node address (a process on the node, outside or beside Kubernetes)' };
    const priv = ipv4(host) ? private4(host) : host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
    return { ...base, location: priv ? 'internal-network' : 'public-internet', detail: priv ? 'private IP on another host' : 'public IP' };
  }
  if (host.endsWith('.svc.cluster.local') || host.endsWith('.svc') || !host.includes('.')) {
    return { ...base, location: 'in-cluster', detail: serviceNames.has(host.split('.')[0]) ? 'cluster service' : 'service name that is not among the services read' };
  }
  return { ...base, location: 'public-internet', detail: company.some((d) => host.endsWith(d)) ? 'company domain (public DNS)' : 'third-party service' };
};
/** 값이 주소(URL · 호스트:포트 · IP · 점으로 이은 호스트 이름)이면 그 호스트(소문자), 아니면 null */
const addrHost = (v: J): string | null => {
  if (typeof v !== 'string') return null;
  const s = pyStrip(v);
  if (!s || s === '<set>' || s === '<empty>' || cpLen(s) > 300 || HAS_WS.test(s)) return null;
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(?:[^@/]*@)?([A-Za-z0-9_.-]+)(:\d+)?(?:[/?#].*)?$/.exec(s);
  if (!m) return null;
  const [, scheme, h, port] = m;
  // 판 번호(v1.7.0) · 소수(0.5) 같은 값은 주소가 아니다: 스킴 · 포트가 있거나, IP 이거나, 마지막 마디가 글자로 시작하는 이름만
  if (!(scheme || port || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h) || /\.[A-Za-z][A-Za-z0-9-]*$/.test(h))) return null;
  return h.toLowerCase();
};
/** <서비스>.<네임스페이스>.svc… 모양이면 그 네임스페이스 */
const svcNs = (host: string | null): string | null => /^[a-z0-9-]+\.([a-z0-9-]+)\.svc(\.|$)/.exec(host ?? '')?.[1] ?? null;
const shortModel = (name: J) => {
  const s = pyStr(or(name, ''));
  const m = /models--([^/]+)--([^/]+)\/snapshots/.exec(s);
  return m ? `${m[1]}/${m[2]}` : s.slice(s.lastIndexOf('/') + 1);
};

// ── 클러스터 현황 API(Prometheus) ──
/** kube-state-metrics 자원 이름(ephemeral_storage · <회사>_com_gpu)과 수 → 노드 객체의 자원 이름과 수량 글자 */
const fromKsm = (res: J): Dict => {
  const out: Dict = {};
  Object.entries(isDict(res) ? res : {}).forEach(([k0, v]) => {
    let k = k0;
    if (k.endsWith('_gpu')) k = `${k.slice(0, -4).replace(/_/g, '.')}/gpu`;
    else if (k === 'ephemeral_storage') k = 'ephemeral-storage';
    else if (!['cpu', 'memory', 'pods'].includes(k)) return;
    out[k] = v === null || v === undefined ? null : Number.isInteger(Number(v)) ? String(Math.trunc(Number(v))) : pyStr(v);
  });
  return out;
};
/** 노드 한 칸을 Prometheus 의 노드 상태로(제품 길만 읽은 때는 노드 객체가 없어 이것이 전부다) */
const viewNode = (c: Dict): Dict => ({
  name: c.name, roles: null, internalIP: or(c.internal_ip, null), kubeletVersion: g(c, 'kubelet_version'), osImage: g(c, 'os_image'), kernelVersion: g(c, 'kernel_version'),
  containerRuntime: g(c, 'container_runtime'), architecture: null, capacity: fromKsm(g(c, 'capacity')), allocatable: fromKsm(g(c, 'allocatable')), labels: null, source: PROM,
  taints: arr(g(c, 'taints')).map((t) => Object.fromEntries(Object.entries(isDict(t) ? t : {}).filter(([, v]) => truthy(v)))),
  unschedulable: g(c, 'unschedulable'),
  conditions: Object.entries(isDict(g(c, 'conditions')) ? c.conditions : {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([t, s]) => { const x = pyStr(s); return { type: t, status: x.charAt(0).toUpperCase() + x.slice(1).toLowerCase(), reason: null }; }),
});

// ── 모델 서빙 주소를 담는 제품 설정 칸 ──
interface Cls { kind: string; provider: string; statusKey: string | null; scope: string; active: Dict | null }
/** 제품 설정에서 모델 서빙 주소를 담는 칸을 이 설치가 말하는 것으로 가른다(묶음 이름 목록을 적지 않는다). tools/sync-infra.py model_config 와 같은 규칙 */
function modelConfig(product: Dict) {
  const rows = arr(g(or(g(or(product.config, {}), 'persistent_summary'), {}), 'configs'));
  const llm = or(product.llmStatus, {});
  const catalog = arr(g(or(product.llmCatalog, {}), 'items'));
  const statusKeys = new Set(Object.keys(isDict(g(llm, 'providers')) ? llm.providers : {}).map((k) => k.toLowerCase()));
  const llmNames = new Set([...statusKeys, ...catalog.map((c) => lower(g(c, 'provider'))).filter((x) => x !== '')]);
  const pathOf = (r: J) => lower(g(r, 'config_path')).split('.');
  const paths = rows.map(pathOf);
  const scopes = new Map<string, J>();
  rows.forEach((r) => {
    const seg = pathOf(r);
    if (seg.length >= 2 && seg[seg.length - 1].endsWith('provider') && typeof g(r, 'current_value') === 'string') scopes.set(seg.slice(0, -1).join('.'), r.current_value);
  });
  const sub = new Set<string>();
  scopes.forEach((_v, sc) => {
    const n = sc.split('.').length;
    paths.forEach((p) => { if (p.length > n + 1 && p.slice(0, n).join('.') === sc && !scopes.has(p.slice(0, n + 1).join('.'))) sub.add(p[n]); });
  });
  const byGroup = new Map<string, string[][]>();
  paths.forEach((p) => byGroup.set(p[0], [...(byGroup.get(p[0]) ?? []), p]));
  /** 묶음 → 상태 보고의 제공사 이름: 같은 이름, 없으면 묶음의 칸 이름이 「<제공사>_」 로 시작하는 것 */
  const statusKey = (group: string): string | null => {
    if (statusKeys.has(group)) return group;
    const leaves = (byGroup.get(group) ?? []).filter((p) => p.length === 2).map((p) => p[1]);
    return [...statusKeys].sort().find((k) => leaves.some((f) => f.startsWith(`${k}_`))) ?? null;
  };
  const classify = (path: string): Cls | null => {
    const seg = path.toLowerCase().split('.');
    let scope: string | null = null;
    scopes.forEach((_v, sc) => {
      const n = sc.split('.').length;
      if (seg.slice(0, n).join('.') === sc && seg.length > n && (scope === null || sc.length > scope.length)) scope = sc;
    });
    if (scope !== null) {
      const sc: string = scope;
      const n = sc.split('.').length;
      const provider = seg.length > n + 1 ? seg[n] : sc.split('.').slice(-1)[0];
      const sel = scopes.get(sc);
      const s = lower(sel);
      return { kind: sc.split('.').slice(-1)[0], provider, statusKey: null, scope: sc, active: { selectedProvider: sel, selected: s === provider || s.startsWith(`${provider}_`) } };
    }
    const group = seg[0];
    const sk = statusKey(group);
    if (llmNames.has(group) || sk) return { kind: 'llm', provider: group, statusKey: sk || group, scope: group, active: null };
    if ((byGroup.get(group) ?? []).some((p) => p.slice(1, -1).some((x) => llmNames.has(x)))) return { kind: 'llm', provider: group, statusKey: null, scope: group, active: null };
    if (sub.has(group)) return { kind: 'other', provider: group, statusKey: null, scope: group, active: null };
    return null;
  };
  /** 묶음의 켜짐 칸(…is_available · …enabled, 참거짓)이 있으면 그 값 */
  const groupEnabled = (group: string): Dict | null => {
    const r = rows.find((x) => { const p = pathOf(x); return p[0] === group && /^(is_)?(available|enabled)$/.test(p[p.length - 1]) && typeof g(x, 'current_value') === 'boolean'; });
    return r ? { enabled: r.current_value } : null;
  };
  return { classify, groupEnabled, statusKeys };
}

function modelServing(product: Dict, nodeNames: string[], nodeIps: Set<string>, company: string[]): Dict[] {
  const out: Dict[] = [];
  const svcNames = new Set<string>();
  const rows = arr(g(or(g(or(product.config, {}), 'persistent_summary'), {}), 'configs'));
  const catalog = arr(g(or(product.llmCatalog, {}), 'items'));
  const llm = or(product.llmStatus, {});
  const { classify, groupEnabled, statusKeys } = modelConfig(product);
  const groups = new Set(rows.map((r) => lower(g(r, 'config_path')).split('.')[0]));
  const providerName = (c: J) => lower(g(c, 'provider'));
  /** 설정 묶음 → 모델 카탈로그의 제공사. 이름이 같거나 상태 보고 이름이 같은 것, 없으면 다른 묶음 · 제공사가 차지하지 않은 카탈로그 제공사 중 모델 이름이 묶음 이름으로 시작하는 것 */
  const catRef = (group: string, sk: string | null): Dict => {
    const names = new Set([group, sk].filter((x): x is string => x !== null));
    let items = catalog.filter((c) => names.has(providerName(c)));
    if (!items.length) {
      const free = new Set(catalog.filter((c) => !statusKeys.has(providerName(c)) && !groups.has(providerName(c)) && lower(g(c, 'model_id')).startsWith(group)).map((c) => pyStr(g(c, 'provider'))));
      items = free.size === 1 ? catalog.filter((c) => free.has(pyStr(g(c, 'provider')))) : [];
    }
    const provider = items.length ? pyStr(g(items[0], 'provider')) : group;
    const src = 'product admin api /api/admin/llm-catalog';
    if (!items.length) return { source: src, provider, catalogIds: [], pg: null };
    return { source: src, provider, catalogIds: items.map((c) => g(c, 'id')),
      models: items.map((c) => ({ id: g(c, 'id'), model: g(c, 'model_id'), enabled: g(c, 'enabled'), agents: g(c, 'workflow_count') })),
      enabledModels: items.filter((c) => truthy(g(c, 'enabled'))).length, agents: items.reduce((n, c) => n + (pyInt(or(g(c, 'workflow_count'), 0)) || 0), 0), pg: null };
  };

  // 1) 제품 모델 서버가 올린 모델(/api/cluster/servers). 이 길에서는 그 파드가 든 워크로드를 모른다
  const servers = arr(g(or(product.clusterServers, {}), 'servers'));
  const loaded = or(g(or(product.servingList, {}), 'models'), {});
  servers.forEach((s) => arr(g(s, 'loaded_models')).forEach((lm) => {
    const full = or(isDict(loaded) ? g(loaded, pyStr(g(lm, 'name'))) : null, {});
    out.push({ id: `model-server/${shortModel(g(lm, 'name'))}`, kind: g(lm, 'model_type'), provider: null, runtime: g(lm, 'backend'),
      model: shortModel(g(lm, 'name')), modelPath: g(lm, 'name'), baseUrl: g(full, 'endpoint'), port: g(full, 'port'), location: 'in-cluster',
      detail: 'process inside the product model server pod, reached through its service',
      state: g(lm, 'state'), isRunning: g(full, 'is_running'), maxModelLen: g(lm, 'max_model_len'),
      startedAt: isNumber(g(full, 'started_at')) ? isoUtc(full.started_at) : null,
      runsOn: { node: g(s, 'node'), pod: g(s, 'pod_name'), workload: null, gpuIds: g(full, 'gpu_ids'), podGpuCount: g(or(g(s, 'gpu'), {}), 'count') },
      source: 'product admin api /api/cluster/servers + /api/management/list', modelConfigRef: null });
  }));

  // 2) 제품 설정이 가리키는 주소(*_URL · *_ENDPOINT). 같은 묶음의 모델 이름 · 키 유무 · 지금 고른 제공사를 붙인다
  const covered = new Set<string>();
  const providers: Dict = isDict(g(llm, 'providers')) ? llm.providers : {};
  const lowProviders = Object.fromEntries(Object.entries(providers).map(([k, v]) => [k.toLowerCase(), v]));
  rows.forEach((r) => {
    const path = pyStr(or(g(r, 'config_path'), ''));
    const value = g(r, 'current_value');
    if (typeof value !== 'string' || !HTTP.test(value)) return;
    const cl = classify(path);
    if (!cl) return;
    const seg = path.split('.');
    const parent = seg.slice(0, -1).join('.');
    const sib = rows.filter((x) => pyStr(or(g(x, 'config_path'), '')).startsWith(`${parent}.`));
    const leaf = (x: J) => pyStr(g(x, 'config_path')).split('.').slice(-1)[0];
    const modelRow = sib.find((x) => /model(_name|_default)?$|image_text_model_name$/.test(leaf(x)) && !leaf(x).includes('provider'));
    const model = modelRow ? g(modelRow, 'current_value') : null;
    const key = sib.find((x) => /api_key$/.test(pyStr(g(x, 'config_path'))));
    let active: Dict | null;
    if (cl.kind === 'llm' && cl.statusKey !== null && statusKeys.has(cl.statusKey)) {
      const st = or(lowProviders[cl.statusKey], {});
      active = { configured: g(st, 'configured'), enabled: g(st, 'enabled'), available: g(st, 'available'), default: lower(g(llm, 'current_provider')) === cl.statusKey };
      covered.add(cl.statusKey);
    } else {
      // 상태 보고에 없는 묶음은 그 묶음의 켜짐 칸, 없으면 모름(null)
      active = cl.active ?? groupEnabled(seg[0].toLowerCase());
    }
    const loc = locate(value, svcNames, nodeIps, company);
    out.push({ id: `config/${path}`, kind: cl.kind, provider: cl.provider, model: truthy(model) ? model : null, baseUrl: maskUrl(value), ...loc,
      active, apiKeySet: key ? mask('api_key', g(key, 'current_value')) === '<set>' || truthy(g(key, 'has_value')) : null,
      configKey: g(r, 'env_name'), configScope: cl.scope,
      runsOn: nodeIps.has(loc.host) ? { node: nodeNames[0] ?? null, note: 'process on the cluster node; which process and GPU is readable only on the host' } : null,
      source: 'product admin api /api/config/persistent',
      modelConfigRef: cl.kind === 'llm' ? catRef(seg[0].toLowerCase(), cl.statusKey) : { source: 'product admin api /api/config/persistent', configPath: parent, pg: null } });
  });
  // 3) 주소가 설정에 없는 LLM 제공자(코드 기본값 · CLI)
  Object.entries(providers).forEach(([p, st]) => {
    if (covered.has(p.toLowerCase())) return;
    out.push({ id: `provider/${p}`, kind: 'llm', provider: p, model: null, baseUrl: null, location: 'unknown', detail: 'no base URL in product config (built-in default or CLI)',
      active: { configured: g(st, 'configured'), enabled: g(st, 'enabled'), available: g(st, 'available'), default: g(llm, 'current_provider') === p },
      source: 'product admin api /api/llm/status', modelConfigRef: catRef(p.toLowerCase(), p.toLowerCase()) });
  });
  // 4) 카탈로그에 모델별로 따로 적힌 주소
  catalog.forEach((c) => {
    const caps = or(g(c, 'capabilities'), {});
    const url = g(caps, 'base_url');
    if (typeof url !== 'string' || !HTTP.test(url)) return;
    out.push({ id: `catalog/${pyStr(g(c, 'id'))}`, kind: 'llm', role: g(caps, 'kind'), provider: g(c, 'provider'), model: g(c, 'model_id'),
      baseUrl: maskUrl(url), ...locate(url, svcNames, nodeIps, company),
      active: { enabled: g(c, 'enabled') }, apiKeySet: pyStrip(pyStr(or(g(caps, 'api_key'), ''))) !== '',
      source: 'product admin api /api/admin/llm-catalog (capabilities.base_url)',
      modelConfigRef: { source: 'product admin api /api/admin/llm-catalog', provider: g(c, 'provider'), catalogIds: [g(c, 'id')], agents: g(c, 'workflow_count'), pg: null } });
  });
  return out;
}

/** 데이터 서비스: 제품 상태 보고(/api/server-status)의 구성 요소 중 판(version)을 말하지 않는 것이 엔진이고, 그 이름을 마디로 품은 제품 설정 칸의 주소가 그 엔진의 주소다.
 *  그 주소들이 가리키는 네임스페이스를 가리키는 다른 설정 주소도 데이터 서비스다(이름은 주소의 첫 마디). tools/sync-infra.py build_data_services 의 제품 설정 몫 */
function dataServices(product: Dict, nodeIps: Set<string>, company: string[]): { dataServices: Dict[]; platformNamespaces: string[] } {
  const status: Dict = Object.fromEntries(Object.entries(isDict(product.serverStatus) ? product.serverStatus : {}).filter(([, v]) => isDict(v)).map(([k, v]) => [k.toLowerCase(), v]));
  const comps = Object.keys(status).filter((k) => !truthy(g(status[k], 'version'))).sort((a, b) => b.length - a.length);
  const found = new Map<string, { engine: string; value: string; groups: Set<string> }>();
  const add = (engine: string, value: string, group: string) => {
    const k = JSON.stringify([engine, value]);
    if (!found.has(k)) found.set(k, { engine, value, groups: new Set() });
    if (group) found.get(k)!.groups.add(group);
  };
  const compOf = (words: string[], host: string) => comps.find((c) => words.includes(c) || host.split('.')[0].startsWith(c)) ?? null;
  const rows = arr(g(or(g(or(product.config, {}), 'persistent_summary'), {}), 'configs'));
  const addrs = rows.map((r) => ({ seg: lower(g(r, 'config_path')).split('.'), v: g(r, 'current_value'), h: addrHost(g(r, 'current_value')) }));
  addrs.forEach(({ seg, v, h }) => { const c = h ? compOf(seg.slice(0, -1), h) : null; if (c) add(c, v, seg[0]); });
  const platform = new Set([...found.values()].map((e) => svcNs(addrHost(e.value))).filter((x): x is string => x !== null));
  addrs.forEach(({ seg, v, h }) => {
    if (!h || !platform.has(svcNs(h) ?? '')) return;
    const hit = [...found.values()].find((e) => e.value === v);
    if (hit) add(hit.engine, v, seg[0]);
    else add(seg.length >= 3 ? seg[1] : h.split('.')[0], v, seg[0]);
  });
  const sorted = [...found.values()].sort((a, b) => (a.engine < b.engine ? -1 : a.engine > b.engine ? 1 : a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  return {
    dataServices: sorted.map((e) => ({ role: e.engine, address: e.value, referencedBy: [], configGroups: [...e.groups].sort(), namespace: svcNs(addrHost(e.value)),
      public: locate(e.value, new Set(), nodeIps, company).location === 'public-internet', productHealth: e.engine in status ? g(status[e.engine], 'health') : null })),
    platformNamespaces: [...platform].sort(),
  };
}

/** 호스트 한 칸: 제품이 보고한 노드 CPU · 메모리 · 디스크와 제품 모델 서버가 본 GPU. GPU 연산 사용률 · 온도는 클러스터 현황 API(DCGM)에서만 */
function productHost(product: Dict, nodeName: string | null, ip: string | null, view: Dict | null): Dict | null {
  const ss = or(product.systemStatus, {});
  const sv = or(product.servingStatus, {});
  const be = or(product.servingBackends, {});
  const dcgm = new Map<string, J>(arr(g(view, 'gpus')).filter((x) => g(x, 'node') === nodeName).map((x) => [pyStr(g(x, 'gpu')), x]));
  if (!truthy(ss) && !truthy(sv)) return null;
  const cpu = or(g(ss, 'cpu'), {});
  const mem = or(g(ss, 'memory'), {});
  const disks = new Map<string, Dict>();
  arr(g(ss, 'disk')).forEach((d) => {
    const k = pyStr(g(d, 'device'));
    if (!disks.has(k)) disks.set(k, { device: g(d, 'device'), fstype: g(d, 'fstype'), totalBytes: g(d, 'total'), usedBytes: g(d, 'used'), freeBytes: g(d, 'free'), usedPct: g(d, 'percent'), seenAtMounts: [] });
    disks.get(k)!.seenAtMounts.push(g(d, 'mountpoint'));
  });
  const pci = arr(g(or(g(be, 'gpu_info'), {}), 'all_gpus')).map((x) => g(x, 'pci_bus_id'));
  const gpus = arr(g(or(g(sv, 'gpu_info'), {}), 'gpus')).map((x, i) => {
    const tot = g(x, 'memory_total_gb');
    const used = g(x, 'memory_used_gb');
    const d = or(dcgm.get(pyStr(g(x, 'id'))), {});
    // 제품의 utilization_pct 는 메모리 사용률과 같은 값으로 온다(연산 사용률이 아니다)
    return { index: g(x, 'id'), name: g(x, 'device_name'), memoryTotalGb: tot, memoryUsedGb: used, memoryFreeGb: g(x, 'memory_free_gb'),
      memoryUsedPct: truthy(tot) && used !== null ? pyRound((100 * used) / tot, 1) : null, utilizationPct: g(d, 'utilization_pct'),
      reportedUtilizationPct: g(x, 'utilization_pct'), temperatureC: g(d, 'temperature_c'), pciBusId: i < pci.length ? pci[i] : null };
  });
  const measured = gpus.length > 0 && gpus.every((x) => x.utilizationPct !== null);
  const up = g(ss, 'uptime');
  return {
    name: nodeName, ip,
    source: 'product admin api (/api/admin/system/status and /api/model-serving/status, as seen from the pods that answer them)' + (measured ? '; GPU utilization and temperature from the product cluster api (DCGM)' : ''),
    cpuCount: g(cpu, 'core_count'), cpuUsagePct: g(cpu, 'usage_percent'), loadAvg: g(cpu, 'load_average'),
    memory: truthy(mem) ? { totalBytes: g(mem, 'total'), usedBytes: g(mem, 'used'), availableBytes: g(mem, 'available'), usedPct: g(mem, 'percent') } : null,
    disks: truthy(ss) ? [...disks.values()] : null,
    // 이 칸은 가동 시간이 아니라 시각(epoch 초)으로 온다
    bootTime: isNumber(up) && up > 1e9 ? isoUtc(up) : null,
    gpus: truthy(sv) ? gpus : null, gpuProcesses: null, modelProcesses: null, listening: null, interfaces: null,
  };
}

/** 샌드박스: 제품 샌드박스 응답의 워커(사람 이름은 버리고 번호만). 러너 워크로드 · 워커 파드 명세는 쿠버네티스 객체라 이 길로 보이지 않는다 */
function sandbox(product: Dict, policies: Dict[], allPolicies: boolean): Dict {
  const sb = or(product.sandboxes, {});
  const out: Dict = { control: [], controlFoundBy: null, controlRbac: [], config: {}, workers: null, workerSpec: null, networkPoliciesSelectingWorkers: null, egressControl: null };
  if (truthy(sb)) {
    const pick = (d: J, ...ks: string[]) => Object.fromEntries(ks.map((k) => [k, g(or(d, {}), k)]));
    out.workers = { source: 'product admin api /api/agentflow/geny-resources/sandboxes', enabled: g(sb, 'enabled'), role: g(sb, 'role'), namespace: g(sb, 'namespace'),
      countNow: g(sb, 'pod_count'), unreachable: g(sb, 'unreachable_count'), idleTtlSec: g(sb, 'worker_idle_ttl_s'), workspaces: g(sb, 'workspace_count'),
      appsRunning: g(sb, 'apps_running'), memoryUsedBytes: g(sb, 'memory_used'), memoryLimitBytes: g(sb, 'memory_limit'),
      coresUsed: g(sb, 'cores_used'), coresLimit: g(sb, 'cores_limit'), overCapPods: arr(or(g(sb, 'over_cap_pods'), [])).length,
      pods: arr(g(sb, 'pods')).map((p) => ({ pod: g(p, 'pod'), ownerId: g(p, 'owner'), phase: g(p, 'phase'), ready: g(p, 'ready'), ageSec: g(p, 'age_s'), idleSec: g(p, 'idle_s'), busy: g(p, 'busy'),
        memory: pick(g(p, 'memory'), 'used', 'limit', 'peak'), cpu: pick(g(p, 'cpu'), 'cores_used', 'limit_cores'),
        workspaceBytesUsed: g(p, 'bytes_used'), workspaceBytesCap: g(p, 'bytes_cap'), workspaces: arr(or(g(p, 'workspaces'), [])).length,
        appsRunning: g(p, 'apps_running'), snapshotStore: g(p, 'snapshot_store') })) };
  }
  // 워커 네임스페이스: 제품 응답이 말하는 것만(이름을 지어 채우지 않는다)
  const ns = or(g(sb, 'namespace'), null);
  out.workerNamespace = ns;
  if (truthy(ns)) {
    const inNs = policies.filter((p) => p.namespace === ns).map((p) => p.name);
    out.networkPoliciesInWorkerNamespace = inNs;
    const scope = allPolicies ? '' : ' among the ArgoCD-managed resources read (a policy created outside ArgoCD would not be visible on this route)';
    out.egressControl = !inNs.length ? `no NetworkPolicy in namespace ${pyStr(ns)}${scope}`
      : `namespace ${pyStr(ns)} has NetworkPolicies [${inNs.map((x) => `'${pyStr(x)}'`).join(', ')}]; worker pod labels were not readable, so whether they select the workers is unknown`;
  } else {
    out.networkPoliciesInWorkerNamespace = null;
  }
  return out;
}

/** 제품 GET 응답(INFRA_GETS 의 키 → 본문, 설정은 비밀값을 지운 것)으로 인프라 원본을 만든다 */
export function buildInfra(product: Dict, readAt: string, companyDomains: string[] = []): InfraRaw {
  // 클러스터 현황: 제품이 그 설치의 Prometheus 에서 읽어 준 것. 읽을 수 없으면(이 API 가 없는 판 · Prometheus 를 못 읽음) 노드 · 정책 · GPU 사용률은 비운다
  const view: Dict | null = isDict(product.cluster) && truthy(product.cluster.available) ? product.cluster : null;
  const nodes = arr(g(view, 'nodes')).filter(isDict).map(viewNode).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const nodeNames = nodes.map((n) => pyStr(n.name));
  const nodeIps = new Set<string>(nodes.map((n) => n.internalIP).filter(truthy).map(pyStr));
  const host = productHost(product, nodeNames[0] ?? null, [...nodeIps].sort()[0] ?? null, view);
  // 네트워크 정책: 이름과 규칙 수만(선택자 · 상대 · 정책 종류는 모른다). 모든 네임스페이스를 본다
  const viewPols = !!view && !arr(g(view, 'missing')).some((m) => g(m, 'section') === 'network_policies');
  const policies: Dict[] = viewPols ? arr(g(view, 'network_policies')).map((p) => ({ namespace: g(p, 'namespace'), name: g(p, 'name'), kind: 'NetworkPolicy', selector: null, policyTypes: null,
    ingress: null, egress: null, ingressRules: g(p, 'ingress_rules'), egressRules: g(p, 'egress_rules'), argocdApp: null, source: PROM })) : [];
  return {
    readAt,
    cluster: { name: null, serverVersion: null, nodes, nodeCount: nodes.length, gpuRequestedByPods: 0, namespacesSeen: [], argocdCache: null, source: nodes.length ? PROM : null },
    hosts: host ? [host] : [],
    workloads: [],
    modelServing: modelServing(product, nodeNames, nodeIps, companyDomains),
    network: { services: [], ingresses: [], gateways: [], virtualServices: [], nodePorts: [], networkPolicies: policies, policyCoverage: { allNamespaces: viewPols } },
    storage: { pvcs: [], ...dataServices(product, nodeIps, companyDomains) },
    sandbox: sandbox(product, policies, viewPols),
    argocd: [],
    config: { configMaps: [], secrets: [] },
  };
}
