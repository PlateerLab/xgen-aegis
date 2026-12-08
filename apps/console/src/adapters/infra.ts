// 인프라 원본(tools/sync-infra.py 가 읽기만 해서 만든 infra.json)을 온톨로지 Object · Link 로 옮긴다.
// 공개 파일에 서버 주소 · 호스트 이름 · 도메인 · 파드 이름이 남지 않도록 이름은 역할과 순번으로 바꾸고, 주소는 위치 분류만 남긴다.
// 읽지 못한 값은 0 이나 「아니요」로 채우지 않고 비운다.

import type { Obj } from '../model/world';
import { NEAR_PCT } from '../model/schema';

/** 화면에 보이는 이름 속 제품 이름은 대문자 XGEN 으로(쿠버네티스 이름 xgen-core → XGEN-core). 찾기 · 잇기는 원래 이름으로 한다 */
export const brand = (s: string) => s.replace(/(^|[^A-Za-z0-9])xgen(?=$|[^A-Za-z0-9])/gi, '$1XGEN');

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

export interface InfraRaw {
  readAt?: string;
  cluster?: J;
  hosts?: J[];
  workloads?: J[];
  modelServing?: J[];
  network?: J;
  storage?: J;
  sandbox?: J;
  argocd?: J[];
  config?: J;
  /** 서빙 주소 설정 키 → 그 키를 읽는 워크로드(수집기가 그 설치의 이미지 가지 · 서비스 저장소 코드에서 주기마다 정한다) */
  servingCallers?: { byKey?: Record<string, string[]>; catalog?: string[] };
}

export interface InfraCtx {
  objects: Obj[];
  has: (id: string) => boolean;
  o: (id: string, type: string, title: string, props?: Obj['props']) => string;
  l: (type: string, from: string, to: string) => void;
  /** (제공사, 모델 id) → LLM 모델 Object id */
  modelKey: (provider: string, modelId: string) => string;
  /** 제공사 이름 정리(한도 판정과 같은 규칙) */
  providerOf: (provider: unknown) => string;
}

const GB = 1073741824;
const MB = 1048576;
const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);
const filled = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== null)) as Obj['props'];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** '500m' · '2' → 밀리코어 */
const milli = (v: unknown) => { const s = String(v ?? ''); if (!s) return 0; return s.endsWith('m') ? Number(s.slice(0, -1)) || 0 : Math.round((Number(s) || 0) * 1000); };
/** '8Gi' · '128Mi' → MB */
const memMB = (v: unknown) => {
  const m = /^([\d.]+)\s*(Ki|Mi|Gi|Ti|K|M|G|T)?$/.exec(String(v ?? ''));
  if (!m) return 0;
  const unit: Record<string, number> = { Ki: 1 / 1024, Mi: 1, Gi: 1024, Ti: 1048576, K: 1 / 1000, M: 1, G: 1000, T: 1000000 };
  return Math.round(Number(m[1]) * (m[2] ? unit[m[2]] : 1 / MB));
};
/** 모델 파일 경로(models--조직--이름/snapshots/…)는 조직/이름으로 줄인다. */
const modelName = (v: unknown) => {
  const s = String(v ?? '').trim();
  const m = /models--([^/]+?)--([^/]+)/.exec(s);
  return m ? `${m[1]}/${m[2]}` : s;
};

/** 워크로드 역할을 이름 대신 데이터로 정한다: 샌드박스 러너(제품 샌드박스 응답의 제어 워크로드) · 모델 서빙(서빙 주소가 도는 워크로드) ·
 * 앱 호스팅(제품 설정의 앱 런타임 주소 *_RUNTIME_ENDPOINT 가 가리키는 구역) · 관측(표준 수집 주소 OTEL_EXPORTER_OTLP_ENDPOINT 가 가리키는 구역) · 그 밖은 제품 서비스 */
interface RoleCtx { sandbox: Set<string>; serving: Set<string>; hostingNs: Set<string>; obsNs: Set<string> }
const svcNs = (raw: InfraRaw | undefined, key: RegExp) => new Set<string>((raw?.config?.configMaps ?? []).flatMap((m: J) => Object.entries(m.data ?? {})
  .filter(([k]) => key.test(k)).map(([, v]) => /[a-z0-9-]+\.([a-z0-9-]+)\.svc/.exec(String(v))?.[1]).filter((x): x is string => !!x)));
const roleCtx = (raw: InfraRaw | undefined): RoleCtx => ({
  sandbox: new Set<string>((raw?.sandbox?.control ?? []).map((x: J) => String(x.id))),
  serving: new Set<string>((raw?.modelServing ?? []).map((m: J) => m.runsOn?.workload).filter(Boolean).map(String)),
  hostingNs: svcNs(raw, /RUNTIME_ENDPOINT$/i),
  obsNs: svcNs(raw, /^OTEL_EXPORTER_OTLP(_TRACES)?_ENDPOINT$/i),
});
const ROLE_OF = (w: J, r: RoleCtx): string => {
  if (r.serving.has(String(w.id))) return 'serving';
  if (r.sandbox.has(String(w.id))) return 'sandbox';
  if (r.obsNs.has(String(w.namespace))) return 'observability';
  if (r.hostingNs.has(String(w.namespace))) return 'hosting';
  return 'product';
};
const PURPOSES = ['llm', 'embedding', 'rerank', 'vision', 'document-vision', 'stt', 'tts', 'asr', 'ocr', 'guard', 'diarization', 'vad', 'serving-runtime'];
// 수집기는 용도를 설치가 부르는 이름(제품 설정의 선택 범위 이름)으로 둔다. 이름이 다른 것만 용도로 옮기고, 모르는 이름은 기타
const PURPOSE_ALIAS: Record<string, string> = { reranker: 'rerank', vision_language: 'vision', guarder: 'guard', document_processor: 'document-vision' };
const purposeOf = (k: unknown) => { const s = String(k ?? ''); return PURPOSES.includes(s) ? s : PURPOSE_ALIAS[s] ?? 'other'; };
const PURPOSE_LABEL: Record<string, string> = {
  llm: '대화 모델', embedding: '임베딩', rerank: '재순위', vision: '비전', 'document-vision': '문서 이미지', stt: '음성 받아쓰기', tts: '음성 합성', asr: '음성 인식',
  ocr: '문자 인식', guard: '가드', diarization: '화자 분리', vad: '음성 구간', 'serving-runtime': '서빙 런타임', other: '기타',
};
// 데이터 서비스 종류: 수집기가 설치에서 찾은 엔진 이름(상태 보고 · 주소)과 제품 설정 묶음 이름으로 정한다. 모르는 엔진은 「데이터 서비스」(other)로 그대로 올린다.
// 역할 낱말(database · cache …)은 앞 판 모양의 원본도 같은 종류로 읽게 둔다
const DATA_KIND: Record<string, string> = {
  postgres: 'database', postgresql: 'database', mysql: 'database', mariadb: 'database', mongodb: 'database', database: 'database',
  redis: 'cache', valkey: 'cache', memcached: 'cache', cache: 'cache',
  minio: 'object', s3: 'object', 'object-storage': 'object', objectstore: 'object',
  qdrant: 'vector', milvus: 'vector', weaviate: 'vector', pgvector: 'vector', chroma: 'vector', vectordb: 'vector', vector: 'vector', 'vector-db': 'vector',
  fuseki: 'graph', neo4j: 'graph', jena: 'graph', graph: 'graph', 'graph-db': 'graph', 'triple-store': 'graph',
};
const dataKind = (s: J) => [...(s.configGroups ?? []), s.role, String(s.address ?? '').replace(/^[a-z]+:\/\//, '').split(/[.:/]/)[0]]
  .map((x) => DATA_KIND[String(x ?? '').toLowerCase()]).find(Boolean) ?? 'other';
/** 자원 이름이 …/gpu 인 한도 · 요청의 합(장치 회사 이름을 적지 않는다) */
const gpus = (res: J) => Object.entries(res ?? {}).filter(([k]) => k.endsWith('/gpu')).reduce((n, [, v]) => n + (Number(v) || 0), 0);
const DATA_LABEL: Record<string, string> = { database: 'DB', cache: '캐시', object: '오브젝트 저장소', vector: '벡터 DB', graph: '그래프 DB', other: '데이터 서비스' };
// 값이 채워진 경우 비밀값으로 보는 설정 이름
const SECRET_NAME = /API_KEY|SECRET|PASSWORD|TOKEN|ACCESS_KEY|CREDENTIALS|FERNET|PRIVATE/;
// 아웃바운드(내부 주소 호출) 설정: 배포 값 중 이름에 OUTBOUND 낱말이 든 키를 모두 읽는다. 아는 키(xgen-workflow service/security/outbound_http/policy.py)는 뜻을 붙인다
const OUTBOUND_KNOWN: Record<string, [string, string]> = {
  XGEN_OUTBOUND_INTERNAL_HOSTS: ['내부 주소 호출 허용 목록', 'API 도구 · HTTP 노드가 호출할 수 있는 내부 주소 목록입니다. * 는 모든 내부 주소를 허용합니다.'],
  XGEN_OUTBOUND_ALLOW_WILDCARDS: ['허용 목록의 와일드카드 사용', '허용 목록에 * 패턴을 쓸 수 있게 합니다(개발 환경 값과 함께 켜진 경우에만 적용).'],
};
const isOutbound = (k: string) => k.toUpperCase().split(/[_.-]/).includes('OUTBOUND');

export function addInfra(raw: InfraRaw | undefined, c: InfraCtx): void {
  const roles = roleCtx(raw);
  if (!raw || !Array.isArray(raw.workloads)) return;
  const { o, l } = c;
  // 네트워크 정책을 클러스터 전체에서 읽었는가(ssh 길 kubectl, 또는 제품 클러스터 현황 API 의 이름 목록). 아니면 보인 정책만 안다
  const allPolicies = (raw as J).meta?.routes?.ssh?.ok === true || raw.network?.policyCoverage?.allNamespaces === true;
  // 선택자를 모르는 정책(이름만 읽음)이 있는 구역은 고르는 정책이 안 보여도 「없음」이라 하지 않는다
  const blindNs = new Set<string>(((raw.network?.networkPolicies ?? []) as J[]).filter((p) => !Array.isArray(p.policyTypes)).map((p) => String(p.namespace)));

  // ── 서버 · GPU ──
  const nodeId = new Map<string, string>();
  const nodes: J[] = raw.cluster?.nodes ?? [];
  const hosts: J[] = raw.hosts ?? [];
  nodes.forEach((n, i) => {
    const h = hosts.find((x) => x.name === n.name) ?? {};
    const id = `node-${i + 1}`;
    nodeId.set(n.name, id);
    const disk = (h.disks ?? [])[0];
    const gpus: J[] = h.gpus ?? [];
    o(id, 'InfraNode', nodes.length > 1 ? `서버 ${i + 1}` : '서버', filled({
      scope: 'cluster',
      cpuCores: pct(n.capacity?.cpu !== undefined ? milli(n.capacity.cpu) / 1000 : Number(h.cpuCount)),
      // 노드 용량은 길마다 꼴이 다르다(ArgoCD 길은 바이트 수, kubectl 길은 「131663060Ki」 같은 수량 글자)
      memoryGB: n.capacity?.memory ? Math.round(memMB(n.capacity.memory) / 1024) : undefined,
      cpuRequestPct: pct(n.requested?.cpuPctOfCapacity),
      memRequestPct: pct(n.requested?.memoryPctOfCapacity),
      cpuUsedPct: pct(h.cpuUsagePct),
      memUsedPct: pct(h.memory?.usedPct),
      diskGB: disk?.totalBytes ? Math.round(disk.totalBytes / GB) : undefined,
      diskUsedPct: pct(disk?.usedPct),
      gpuCount: gpus.length || undefined,
      kubernetes: n.kubeletVersion ? String(n.kubeletVersion) : undefined,
      os: n.osImage ? String(n.osImage) : undefined,
      alertPct: NEAR_PCT,
    }));
    gpus.forEach((g) => {
      const gid = `gpu-${i + 1}-${g.index}`;
      o(gid, 'Gpu', `GPU ${Number(g.index) + 1} · ${String(g.name ?? '').replace(/^NVIDIA\s+(GeForce\s+)?/i, '')}`, filled({
        model: g.name ? String(g.name) : undefined,
        memoryGB: pct(g.memoryTotalGb),
        memUsedPct: pct(g.memoryUsedPct),
        utilKnown: typeof g.utilizationPct === 'number',
      }));
      l('hasGpu', id, gid);
    });
  });
  const gpusOf = (node: string) => c.objects.filter((x) => x.type === 'Gpu' && x.id.startsWith(`gpu-${nodeId.get(node)?.slice(5)}-`)).map((x) => x.id);

  // ── 배포 앱(배포 저장소의 선언과 클러스터 상태를 맞추는 단위) ──
  const appId = new Map<string, string>();
  (raw.argocd ?? []).forEach((a) => {
    const id = `dapp-${slug(String(a.name))}`;
    appId.set(a.name, id);
    o(id, 'DeployApp', brand(String(a.name)), filled({
      sync: ['Synced', 'OutOfSync'].includes(a.sync) ? a.sync : 'Unknown',
      health: ['Healthy', 'Progressing', 'Degraded', 'Missing', 'Suspended'].includes(a.health) ? a.health : 'Unknown',
      autoSync: a.autoSync === true,
      drift: Array.isArray(a.outOfSync) ? a.outOfSync.length : undefined,
      revision: a.revision ? String(a.revision).slice(0, 7) : undefined,
      lastDeployed: a.lastOperation?.finishedAt ? String(a.lastOperation.finishedAt).slice(0, 10) : undefined,
    }));
  });

  // ── 워크로드 ──
  // 평문 설정(ConfigMap) · 직접 적은 환경 값에 든 비밀값 이름
  const secretKeysOf = new Map<string, string[]>();
  (raw.config?.configMaps ?? []).forEach((m: J) => {
    const keys = Object.entries(m.data ?? {}).filter(([k, v]) => v === '<set>' && SECRET_NAME.test(k)).map(([k]) => k);
    if (keys.length) secretKeysOf.set(`${m.namespace}/${m.name}`, keys);
  });
  const wlId = new Map<string, string>();
  const wlOfConfig = new Map<string, string[]>();
  // 컨트롤러 없이 뜬 파드(샌드박스 워커 · 디버그 파드, 클러스터를 다 읽는 길에서만 보인다)는 이름에 무작위 꼬리 · 노드 이름이 붙어 판마다 바뀐다:
  // 생성 이름(앞부분)마다 한 워크로드로 묶고(파드 수는 복제 수) 노드 이름은 가린다
  const nodeNames = ((raw.cluster?.nodes ?? []) as J[]).map((n) => String(n.name ?? '')).filter((n) => n.length >= 3);
  const baseOf = (name: string) => nodeNames.reduce((s, n) => s.split(n).join('node'), name).replace(/-[0-9a-f]{8,}$/, '').replace(/-[a-z0-9]{5}$/, '');
  const workloads: J[] = [];
  const bare = new Map<string, J[]>();
  ((raw.workloads ?? []) as J[]).forEach((w) => {
    if (w.kind !== 'Pod') { workloads.push(w); return; }
    const k = `${w.namespace}/Pod/${baseOf(String(w.name))}`;
    bare.set(k, [...(bare.get(k) ?? []), w]);
  });
  const podAlias = new Map<string, string>();
  bare.forEach((ws, k) => {
    ws.forEach((w) => podAlias.set(w.id, k));
    workloads.push({
      ...ws[0], id: k, name: k.split('/Pod/')[1], pods: ws.flatMap((w) => w.pods ?? []), nodes: [...new Set(ws.flatMap((w) => w.nodes ?? []))],
      restarts: ws.reduce((s, w) => s + (Number(w.restarts) || 0), 0),
      replicas: { desired: ws.length, ready: ws.reduce((s, w) => s + (Number(w.replicas?.ready) || 0), 0), available: null, updated: null },
    });
  });
  workloads.forEach((w) => {
    const id = `wl-${slug(`${w.namespace}-${w.name}`)}`;
    wlId.set(w.id, id);
    const cons: J[] = (w.containers ?? []).filter((x: J) => !x.init);
    const types = new Set<string>((w.networkPolicies ?? []).flatMap((p: J) => p.policyTypes ?? []));
    // 정책이 안 보인 것은 클러스터 전체를 읽었을 때만 「없음」이다. ArgoCD 길은 ArgoCD 가 관리하는 정책만 보여 「확인 안 됨」
    const policy = (k: string) => (types.has(k) ? true : allPolicies && !blindNs.has(String(w.namespace)) ? false : undefined);
    const hostPaths: string[] = (w.volumes ?? []).filter((v: J) => v.type === 'hostPath').map((v: J) => String(v.detail));
    const wide = hostPaths.includes('/') || w.hostNetwork === true || w.hostPID === true
      || cons.some((x) => x.securityContext?.privileged === true || (x.securityContext?.capabilitiesAdd ?? []).includes('SYS_ADMIN'));
    const secrets = new Set<string>();
    cons.forEach((x) => {
      (x.envFrom ?? []).filter((e: J) => e.kind === 'configMap').forEach((e: J) => {
        const key = `${w.namespace}/${e.name}`;
        wlOfConfig.set(key, [...(wlOfConfig.get(key) ?? []), id]);
        (secretKeysOf.get(key) ?? []).forEach((k) => secrets.add(k));
      });
      (x.env ?? []).filter((e: J) => e.value === '<set>' && SECRET_NAME.test(String(e.name))).forEach((e: J) => secrets.add(String(e.name)));
    });
    const sum = (key: string, conv: (v: unknown) => number, from: 'requests' | 'limits') => cons.reduce((s, x) => s + conv(x[from]?.[key]), 0);
    o(id, 'Workload', brand(String(w.name)), filled({
      namespace: brand(String(w.namespace)),
      kind: String(w.kind ?? ''),
      role: ROLE_OF(w, roles),
      ready: pct(w.replicas?.ready),
      desired: pct(w.replicas?.desired),
      restarts: pct(w.restarts),
      imageTag: cons[0]?.tag ? String(cons[0].tag) : undefined,
      // 이미지 경로의 저장소 이름(…/<가지>/<저장소>:<태그> 의 <저장소>): 오류 로그의 함수를 정의한 제품 저장소와 이 워크로드를 잇는다
      imageRepo: cons[0]?.image ? /\/?([^/:]+)(?::[^/]*)?$/.exec(String(cons[0].image))?.[1] : undefined,
      imagePinned: cons.length ? cons.every((x) => !!x.digest || (!!x.tag && !/^latest/i.test(String(x.tag)))) : undefined,
      ingressPolicy: policy('Ingress'),
      egressPolicy: policy('Egress'),
      secured: cons.length ? cons.every((x) => x.securityContext?.set === true) : undefined,
      hostAccess: wide ? 'wide' : hostPaths.length ? 'path' : 'none',
      cpuRequestMilli: sum('cpu', milli, 'requests') || undefined,
      memLimitMB: sum('memory', memMB, 'limits') || undefined,
      gpuRequest: cons.reduce((n, x) => n + gpus(x.requests), 0) || undefined,
      secretKeys: [...secrets].sort(),
    }));
    (w.nodes ?? []).forEach((n: string) => { const nid = nodeId.get(n); if (nid) l('runsOn', id, nid); });
    if (w.argocdApp && appId.has(w.argocdApp)) l('managedBy', id, appId.get(w.argocdApp)!);
    if (cons.some((x) => gpus(x.requests) > 0)) (w.nodes ?? []).forEach((n: string) => gpusOf(n).forEach((g) => l('usesGpu', id, g)));
  });

  // ── 샌드박스: 러너(제어) 워크로드와 사용자별 워커 ──
  const runner = c.objects.find((x) => x.type === 'Sandbox');
  (raw.sandbox?.control ?? []).forEach((x: J) => { const id = wlId.get(x.id); if (runner && id) l('deployedAs', runner.id, id); });
  const workers = raw.sandbox?.workers ?? {};
  // 워커 구역: 제품 응답의 값, 없으면 수집기가 러너 설정 · 설치 파일에서 읽은 값, 워커 파드를 읽었으면 그 구역. 모르면 비워 두고 정책 판정도 하지 않는다
  const workerNs = String(workers.namespace ?? raw.sandbox?.workerNamespace ?? (raw.sandbox?.workerSpec ?? [])[0]?.id?.split('/')[0] ?? '');
  // 묶은 파드를 가리키던 것(저장소 · 서빙 · 러너)은 묶음 워크로드로
  podAlias.forEach((to, from) => { const id = wlId.get(to); if (id) wlId.set(from, id); });
  // 워커가 있는 구역에 정책이 하나도 없으면 워커도 제한이 없다(워커를 고르는 정책을 읽은 경우에는 그 값을 따른다)
  const workerPolicies: J[] | null = Array.isArray(raw.sandbox?.networkPoliciesSelectingWorkers) ? raw.sandbox!.networkPoliciesSelectingWorkers : null;
  const nsPolicies = (raw.network?.networkPolicies ?? []).filter((p: J) => p.namespace === workerNs);
  const workerTypes = new Set<string>((workerPolicies ?? []).flatMap((p: J) => p.policyTypes ?? []));
  const workerKnown = workerPolicies !== null || (allPolicies && !!workerNs && nsPolicies.length === 0);
  const controlNode = (raw.sandbox?.control?.[0]?.nodes ?? [])[0];
  (workers.pods ?? []).forEach((p: J, i: number) => {
    const id = `wl-sbx-worker-${i + 1}`;
    const idle = typeof p.idleSec === 'number' ? Math.round(p.idleSec / 3600) : undefined;
    o(id, 'Workload', `샌드박스 워커 ${i + 1}`, filled({
      namespace: brand(String(workerNs)), kind: 'WorkerPod', role: 'sandbox',
      ready: p.ready === true ? 1 : 0, desired: 1,
      ingressPolicy: workerKnown ? workerTypes.has('Ingress') : undefined,
      egressPolicy: workerKnown ? workerTypes.has('Egress') : undefined,
      memLimitMB: p.memory?.limit ? Math.round(p.memory.limit / MB) : undefined,
      memUsedPct: p.memory?.limit ? Math.round((p.memory.used / p.memory.limit) * 100) : undefined,
      appsRunning: pct(p.appsRunning),
      workspaces: pct(p.workspaces),
      idleHours: idle,
    }));
    if (runner) l('deployedAs', runner.id, id);
    if (controlNode && nodeId.has(controlNode)) l('runsOn', id, nodeId.get(controlNode)!);
    if (p.ownerId !== undefined && c.has(`u-${p.ownerId}`)) l('workerFor', id, `u-${p.ownerId}`);
  });

  // ── 네트워크: 정책 · 바깥에서 들어오는 길 ──
  (raw.network?.networkPolicies ?? []).forEach((p: J) => {
    const id = `np-${slug(`${p.namespace}-${p.name}-${p.kind === 'CiliumNetworkPolicy' ? 'c' : 'k'}`)}`;
    // 이름과 규칙 수만 읽은 정책(제품 클러스터 현황 API)은 정책 종류를 모른다
    const typed = Array.isArray(p.policyTypes);
    o(id, 'NetPolicy', brand(String(p.name)), filled({
      namespace: brand(String(p.namespace)),
      kind: p.kind === 'CiliumNetworkPolicy' ? 'CiliumNetworkPolicy' : 'NetworkPolicy',
      ingress: typed ? p.policyTypes.includes('Ingress') : undefined,
      egress: typed ? p.policyTypes.includes('Egress') : undefined,
      rules: Array.isArray(p.ingress) || Array.isArray(p.egress) ? (p.ingress ?? []).length + (p.egress ?? []).length : pct((p.ingressRules ?? 0) + (p.egressRules ?? 0)),
    }));
    workloads.filter((w) => w.namespace === p.namespace && (w.networkPolicies ?? []).some((x: J) => x.name === p.name && x.kind === p.kind)).forEach((w) => l('protects', id, wlId.get(w.id)!));
  });
  const services: J[] = raw.network?.services ?? [];
  /** 서비스 이름(또는 FQDN) → 그 서비스가 고르는 워크로드 */
  const targetsOf = (ref: string, ns: string): string[] => {
    const [name, nsRef] = ref.split(':')[0].split('.');
    const svc = services.find((s) => s.name === name && s.namespace === (nsRef && nsRef !== 'svc' ? nsRef : ns));
    const sel = Object.entries(svc?.selector ?? {});
    if (!svc || !sel.length) return [];
    return workloads.filter((w) => w.namespace === svc.namespace && sel.every(([k, v]) => w.podLabels?.[k] === v)).map((w) => wlId.get(w.id)!);
  };
  (raw.network?.gateways ?? []).forEach((g: J, i: number) => {
    const id = `ne-gw-${i + 1}`;
    const servers: J[] = g.servers ?? [];
    o(id, 'NetEntry', (raw.network.gateways.length > 1 ? `서비스 도메인 게이트웨이 ${i + 1}` : '서비스 도메인 게이트웨이'), { kind: 'gateway', open: true, tls: servers.length > 0 && servers.every((s) => s.tls === true || s.protocol === 'HTTPS') });
    (raw.network?.virtualServices ?? []).filter((v: J) => v.namespace === g.namespace && (v.gateways ?? []).includes(g.name))
      .flatMap((v: J) => (v.http ?? []).flatMap((h: J) => (h.to ?? []).flatMap((t: string) => targetsOf(t, v.namespace))))
      .forEach((w: string) => l('routesIn', id, w));
  });
  (raw.network?.nodePorts ?? []).forEach((n: J) => {
    const [ns, name] = String(n.service).split('/');
    const id = `ne-port-${slug(`${ns}-${name}`)}`;
    o(id, 'NetEntry', `서버 포트 · ${name}`, { kind: 'nodeport', open: true, tls: false });
    targetsOf(name, ns).forEach((w) => l('routesIn', id, w));
  });

  // ── 저장소: 영구 볼륨과 데이터 서비스 ──
  (raw.storage?.pvcs ?? []).forEach((v: J) => {
    const id = `vol-${slug(`${v.namespace}-${v.name}`)}`;
    o(id, 'Volume', brand(String(v.name)), filled({ kind: 'pvc', sizeGB: Math.round(memMB(v.size) / 1024) || undefined, storageClass: v.storageClass ? String(v.storageClass) : undefined, bound: v.phase === 'Bound' }));
    (v.usedBy ?? []).forEach((w: string) => { const wid = wlId.get(w); if (wid) l('mounts', wid, id); });
  });
  const dataServices: J[] = raw.storage?.dataServices ?? [];
  // 공인 주소 줄은 Object 로 두지 않고(도메인을 싣지 않는다) 같은 엔진(앞 판 모양이면 같은 종류) 저장소의 속성으로만 남긴다
  const isPublic = (s: J) => s.public === true || String(s.role).includes('public endpoint');
  const publicOf = new Set(dataServices.filter(isPublic).map((s) => (s.public === true ? String(s.role) : dataKind({ role: String(s.role).split(' ')[0] }))));
  dataServices.filter((s) => !isPublic(s)).forEach((s: J) => {
    const name = String(s.address ?? '').replace(/^[a-z]+:\/\//, '').split(/[.:/]/)[0];
    if (!name) return;
    const kind = dataKind(s);
    const id = `vol-svc-${slug(name)}`;
    o(id, 'Volume', `${DATA_LABEL[kind]} · ${name}`, filled({ kind, healthy: typeof s.productHealth === 'boolean' ? s.productHealth : undefined, publicEndpoint: publicOf.has(String(s.role)) || publicOf.has(kind) ? true : undefined }));
    (s.referencedBy ?? []).flatMap((cm: string) => wlOfConfig.get(cm) ?? []).forEach((w: string) => l('mounts', w, id));
  });

  // ── 모델 서빙: 실행 중인 서빙 · 제품 설정 · 모델 카탈로그가 가리키는 주소 ──
  const serving: J[] = raw.modelServing ?? [];
  const originOf = (id: string) => (id.startsWith('config/') ? 'config' : id.startsWith('catalog/') ? 'catalog' : id.startsWith('provider/') ? 'provider' : 'runtime');
  const locationOf = (m: J) => (m.location === 'in-cluster' ? 'cluster' : m.location === 'internal-network' ? 'internal'
    : m.location === 'public-internet' ? (String(m.detail).startsWith('company') ? 'company-public' : 'third-party') : 'unknown');
  const isActive = (m: J) => { const a = m.active; return !a ? undefined : a.selected === true || a.default === true || (a.enabled === true && a.configured !== false && a.available !== false); };
  const addr = (m: J) => (m.host ? `${m.host}:${m.port ?? ''}` : null);
  // 같은 모델을 제품 설정과 카탈로그가 서로 다른 주소로 가리키는가
  const mismatch = new Set<string>();
  serving.filter((m) => originOf(m.id) === 'catalog' && addr(m)).forEach((cat) => {
    serving.filter((m) => originOf(m.id) === 'config' && m.kind === cat.kind && addr(m) && c.providerOf(m.provider) === c.providerOf(cat.provider) && String(m.model ?? '') === String(cat.model ?? '') && addr(m) !== addr(cat))
      .forEach((cfg) => { mismatch.add(cat.id); mismatch.add(cfg.id); });
  });
  // 클러스터 밖 내부망 주소로 서빙하는 서버: 주소는 싣지 않고 순번으로만 둔다(용량 · 정책은 수집되지 않는다)
  // 주소가 클러스터 노드의 주소이면 그 노드의 프로세스다
  const nodeOfIp = new Map<string, string>(nodes.filter((n) => n.internalIP && nodeId.has(n.name)).map((n) => [String(n.internalIP), nodeId.get(n.name)!]));
  const outsideHosts = [...new Set(serving.filter((m) => m.location === 'internal-network' && m.host && !nodeOfIp.has(String(m.host)) && !m.runsOn?.node && !m.runsOn?.workload).map((m) => String(m.host)))].sort();
  const outsideId = new Map(outsideHosts.map((h, i) => [h, `node-out-${i + 1}`]));
  outsideHosts.forEach((h, i) => o(outsideId.get(h)!, 'InfraNode', `내부망 서버 ${i + 1}`, { scope: 'outside' }));
  const svId = new Map<string, string>();
  const count: Record<string, number> = {};
  serving.forEach((m) => {
    const origin = originOf(m.id);
    const purpose = purposeOf(m.kind);
    const model = modelName(m.model);
    const id = `sv-${origin}-${slug(m.id.replace(/^[a-z]+\//, ''))}`;
    svId.set(m.id, id);
    const base = origin === 'runtime' ? (model || `${m.provider} 서빙`) : origin === 'catalog' ? `카탈로그 · ${model}` : origin === 'provider' ? `${m.provider} · 내장 주소` : `${PURPOSE_LABEL[purpose]} 설정 · ${m.provider}`;
    count[base] = (count[base] ?? 0) + 1;
    const loaded = m.isRunning === true || m.modelLoaded === true ? 'yes' : m.modelLoaded === false ? (m.portServes ? 'other' : 'no') : undefined;
    o(id, 'ModelServing', brand(count[base] > 1 ? `${base} (${count[base]})` : base), filled({
      purpose, origin,
      provider: String(m.provider ?? ''),
      modelId: model || undefined,
      location: locationOf(m),
      active: origin === 'runtime' ? m.isRunning !== false : isActive(m),
      loaded,
      apiKeySet: typeof m.apiKeySet === 'boolean' ? m.apiKeySet : undefined,
      addressMatch: origin === 'config' || origin === 'catalog' ? (addr(m) ? !mismatch.has(m.id) : undefined) : undefined,
      agents: pct(m.modelConfigRef?.agents),
    }));
    const on = m.runsOn;
    if (on?.workload && wlId.has(on.workload)) l('hostedBy', id, wlId.get(on.workload)!);
    else if (on?.node && nodeId.has(on.node)) l('hostedBy', id, nodeId.get(on.node)!);
    else if (m.host && nodeOfIp.has(String(m.host))) l('hostedBy', id, nodeOfIp.get(String(m.host))!);
    else if (m.host && outsideId.has(String(m.host))) l('hostedBy', id, outsideId.get(String(m.host))!);
  });
  // 서빙 주소를 읽는 워크로드: 수집기가 그 설치의 이미지 가지 · 서비스 저장소 코드에서 정한 표(설정 키를 읽는 워크로드, 카탈로그 주소는 카탈로그를 읽는 워크로드).
  // 표가 없는 원본(저장소를 못 읽고 앞 판도 없음)은 잇지 않는다
  const callers = raw.servingCallers ?? {};
  serving.forEach((m) => {
    const origin = originOf(m.id);
    const wls = origin === 'config' ? callers.byKey?.[String(m.configKey ?? '')] : origin === 'catalog' ? callers.catalog : undefined;
    (wls ?? []).forEach((w) => { const wid = wlId.get(w); if (wid) l('readsServing', wid, svId.get(m.id)!); });
  });
  // 다른 모델이 응답하는 주소: 그 주소에 실제로 올라 있는 서빙으로 잇는다
  serving.filter((m) => m.portServes && svId.has(m.portServes)).forEach((m) => l('answeredBy', svId.get(m.id)!, svId.get(m.portServes)!));
  // LLM 모델 → 서빙: 카탈로그 주소가 있으면 그 주소, 없으면 그 제공사의 설정 · 내장 주소
  const llm = serving.filter((m) => m.kind === 'llm');
  c.objects.filter((x) => x.type === 'LlmModel').forEach((mo) => {
    const provider = String(mo.props.provider ?? '');
    const mid = String(mo.props.modelId ?? '');
    const cats = llm.filter((m) => originOf(m.id) === 'catalog' && c.modelKey(m.provider, String(m.model ?? '')) === mo.id);
    const cfgs = llm.filter((m) => originOf(m.id) !== 'catalog' && originOf(m.id) !== 'runtime');
    // 제공사 이름이 같은 설정이 있으면 그것, 없으면 이름 정리 뒤 같은 것(같은 모델을 가리키는 설정은 늘 잇는다)
    const exact = cfgs.filter((m) => String(m.provider).toLowerCase() === provider);
    const alias = exact.length ? exact : cfgs.filter((m) => c.providerOf(m.provider) === provider && String(m.model ?? '') === mid);
    const fallback = alias.length ? alias : cfgs.filter((m) => c.providerOf(m.provider) === provider);
    [...cats, ...(cats.length ? fallback.filter((m) => mismatch.has(m.id)) : fallback)].forEach((m) => l('servedBy', mo.id, svId.get(m.id)!));
  });

  // ── 내부 주소 호출 설정(배포 값: ConfigMap 과 컨테이너에 직접 적은 환경 값) ──
  const cms: J[] = (raw.config?.configMaps ?? []).filter((m: J) => !roles.obsNs.has(String(m.namespace)));
  const envs = workloads.flatMap((w) => ((w.containers ?? []) as J[]).flatMap((x) => (x.env ?? []).filter((e: J) => 'value' in e).map((e: J) => ({ w, name: String(e.name), value: e.value }))));
  const outKeys = [...new Set([...cms.flatMap((m) => Object.keys(m.data ?? {})), ...envs.map((e) => e.name)].filter(isOutbound))].sort();
  outKeys.forEach((key) => {
    const v = String(cms.find((m) => m.data && key in m.data)?.data[key] ?? envs.find((e) => e.name === key)?.value ?? '');
    const owners = [...new Set([...cms.filter((m) => m.data && key in m.data).flatMap((m) => wlOfConfig.get(`${m.namespace}/${m.name}`) ?? []),
      ...envs.filter((e) => e.name === key).map((e) => wlId.get(e.w.id)!)])];
    // 목록 값(쉼표로 이은 값 · 주소 · *)은 주소를 싣지 않고 「전체(*)」인지와 건수만 남긴다
    const items = v.split(',').map((x) => x.trim()).filter(Boolean);
    const list = items.length > 1 || /\*|[a-z0-9-]+\.[a-z]|\d+\.\d+\.\d+\.\d+/i.test(v);
    const value = list ? (items.includes('*') ? '*' : `${items.length}개 주소`) : v;
    const [title, behavior] = OUTBOUND_KNOWN[key] ?? [key, '배포 값의 내부 주소 호출 설정입니다.'];
    const names = owners.map((x) => c.objects.find((ob) => ob.id === x)?.title).filter(Boolean);
    const id = `set-infra-${slug(key)}`;
    o(id, 'Setting', title, { key, value, menu: `(배포 설정${names.length ? ` · ${names.join(' · ')}` : ''})`, exists: true, area: 'isolation', behavior });
    owners.forEach((w: string) => l('configures', id, w));
  });
}
