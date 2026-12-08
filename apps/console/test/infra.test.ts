/**
 * 제품 안 인프라 수집(src/live/collectInfra.ts): 관리자 세션의 GET 만으로 서버 · GPU · 네트워크 정책 · 모델 서빙 · 데이터 서비스 · 샌드박스 워커를 만들고,
 * 어댑터가 모델에서 서빙 · 서버 · GPU 까지 잇는지 본다. tools/sync-infra.py 가 제품 길만 읽은 때와 같은 규칙이다. 이름 · 값은 모두 지어낸 것이다.
 */

import { strict as assert } from 'node:assert';
import test from 'node:test';

import { collect, companyDomainsOf, fromAdminApis, type Get } from '../src/engine';

type Reply = { status: number; body?: unknown };

function fake(routes: Record<string, Reply>, fallback = 404) {
  const calls: string[] = [];
  const get: Get = async (url) => {
    calls.push(url);
    const r = routes[new URL(url, 'http://fake.invalid').pathname];
    return r ? { status: r.status, body: r.body ?? null } : { status: fallback, body: null };
  };
  return { get, calls };
}
const ok = (body: unknown): Reply => ({ status: 200, body });
const NOW = new Date(2026, 0, 15, 10, 30, 0);

// 클러스터 현황 API(GET /api/admin/system/cluster) 응답: 그 설치의 Prometheus 가 모은 노드 상태 · 네트워크 정책 · GPU(DCGM)
const CLUSTER = {
  source: 'prometheus', available: true, read_at: '2026-01-15T01:30:00+00:00',
  nodes: [{ name: 'node-a', internal_ip: '10.0.0.5', kubelet_version: 'v1.33.5', os_image: 'Demo OS 1', kernel_version: '6.8.0', container_runtime: 'containerd://2.1.4',
    conditions: { Ready: 'true', DiskPressure: 'false' }, unschedulable: false, capacity: { cpu: 16, memory: 68719476736, example_com_gpu: 1 }, allocatable: { cpu: 16 },
    taints: [{ key: 'gpu', value: '', effect: 'NoSchedule' }], usage: { cpu_cores: 3.5, memory_bytes: 10737418240 } }],
  pods: [],
  network_policies: [{ namespace: 'app', name: 'deny-all', ingress_rules: 0, egress_rules: 0 }],
  gpus: [{ uuid: 'GPU-1', node: 'node-a', gpu: '0', model: 'Demo GPU', utilization_pct: 91, memory_used_mib: 20480, memory_free_mib: 4096, temperature_c: 70 }],
  missing: [],
};
const PRODUCT: Record<string, Reply> = {
  '/api/admin/system/status': ok({ cpu: { core_count: 16, usage_percent: 20, load_average: [1, 1, 1] }, memory: { total: 100, used: 50, available: 50, percent: 50 },
    disk: [{ device: '/dev/demo1', mountpoint: '/', fstype: 'ext4', total: 1000, used: 900, free: 100, percent: 90 }], uptime: 1768440000 }),
  '/api/model-serving/status': ok({ gpu_info: { gpus: [{ id: 0, device_name: 'Demo GPU', memory_total_gb: 24, memory_used_gb: 20, memory_free_gb: 4, utilization_pct: 83.3 }] } }),
  '/api/cluster/servers': ok({ servers: [{ node: 'node-a', pod_name: 'model-0', gpu: { count: 1 },
    loaded_models: [{ name: '/models/models--demo--asr-1/snapshots/abc', model_type: 'stt', backend: 'demo-runtime', state: 'loaded' }] }] }),
  '/api/llm/status': ok({ providers: { demo: { configured: true, enabled: true, available: true } }, current_provider: 'demo' }),
  '/api/admin/llm-catalog': ok({ items: [{ id: 3, provider: 'demo', model_id: 'demo-chat', enabled: true, workflow_count: 2, capabilities: { kind: 'chat', api_key: 'planted-2' } }] }),
  '/api/config/persistent': ok({ persistent_summary: { configs: [
    { env_name: 'DEMO_API_BASE_URL', config_path: 'demo.api_base_url', current_value: 'http://10.0.0.5:8000/v1' },
    { env_name: 'DEMO_MODEL', config_path: 'demo.model', current_value: 'demo-chat' },
    { env_name: 'DEMO_API_KEY', config_path: 'demo.api_key', current_value: 'planted-1' },
    { env_name: 'EMBEDDING_PROVIDER', config_path: 'embedding.provider', current_value: 'custom' },
    { env_name: 'EMBEDDING_CUSTOM_URL', config_path: 'embedding.custom.url', current_value: 'https://embed.corp.example/v1' },
    { env_name: 'EMBEDDING_OTHER_URL', config_path: 'embedding.other.url', current_value: 'https://api.vendor.example/v1' },
    { env_name: 'VECTOR_HOST', config_path: 'vectordb.qdrant.host', current_value: 'qdrant.data.svc.cluster.local' },
  ] } }),
  '/api/server-status': ok({ qdrant: { health: true }, 'demo-core': { health: true, version: '2.0.0' } }),
  '/api/agentflow/geny-resources/sandboxes': ok({ enabled: true, namespace: 'jobs', pod_count: 1, pods: [{ pod: 'w-1', owner: 7, ready: true, memory: { used: 1, limit: 2 } }] }),
  // 그 모델을 쓰는 배포된 에이전트(정의의 에이전트 노드)
  '/api/admin/agentflow/all-list': ok({ workflows: [{ workflow_id: 'a1', workflow_name: '데모 일', user_id: 1, deployment_stage: 'deployed' }], pagination: { total_count: 1 } }),
  '/api/admin/agentflow/load/a1': ok({ content: { nodes: [{ id: 'n1', data: { id: 'agents/geny', nodeName: 'Geny', parameters: [
    { id: 'provider', value: 'demo' }, { id: 'demo_model', value: 'demo-chat' }] } }], edges: [] } }),
};

test('회사 도메인은 제품 주소의 상위 도메인이다(IP · 한 마디 이름은 없음)', () => {
  assert.deepEqual(companyDomainsOf('console.corp.example'), ['corp.example']);
  assert.deepEqual(companyDomainsOf('corp.example'), ['corp.example']);
  assert.deepEqual(companyDomainsOf('10.0.0.9'), []);
  assert.deepEqual(companyDomainsOf('localhost'), []);
});

test('클러스터 현황 API 가 있는 판: 서버 · GPU 사용률 · 네트워크 정책을 채우고, 모델 서빙 · 데이터 서비스 · 샌드박스 워커는 제품 응답에서 만든다', async () => {
  const { get, calls } = fake({ ...PRODUCT, '/api/admin/system/cluster': ok(CLUSTER) });
  const raw = await collect({ get, now: NOW, companyDomains: companyDomainsOf('console.corp.example') });
  const infra = raw.infra!;
  assert.ok(calls.some((c) => c.startsWith('/api/admin/system/cluster')));
  // 서버: 노드 상태(용량의 GPU 자원 이름은 노드 객체 꼴로) · 호스트(CPU · 메모리 · 디스크와 GPU, 연산 사용률 · 온도는 DCGM)
  const node = infra.cluster!.nodes[0];
  assert.deepEqual([node.name, node.internalIP, node.capacity['example.com/gpu'], node.conditions.map((x: { type: string; status: string }) => `${x.type}=${x.status}`)],
    ['node-a', '10.0.0.5', '1', ['DiskPressure=False', 'Ready=True']]);
  assert.deepEqual(node.taints, [{ key: 'gpu', effect: 'NoSchedule' }]);
  const gpu = infra.hosts![0].gpus[0];
  assert.deepEqual([infra.hosts![0].name, gpu.memoryUsedPct, gpu.utilizationPct, gpu.reportedUtilizationPct, gpu.temperatureC], ['node-a', 83.3, 91, 83.3, 70]);
  // 네트워크 정책: 이름과 규칙 수만, 모든 네임스페이스를 본다
  assert.deepEqual(infra.network!.networkPolicies.map((p: { name: string; policyTypes: unknown }) => [p.name, p.policyTypes]), [['deny-all', null]]);
  assert.equal(infra.network!.policyCoverage.allNamespaces, true);
  // 모델 서빙: 모델 서버가 올린 모델은 그 노드에서, 노드 주소를 가리키는 설정은 그 노드의 프로세스로, 공인 주소는 회사 도메인과 외부 제공사로 가른다
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const by = new Map<string, any>(infra.modelServing!.map((m: { id: string }) => [m.id, m]));
  assert.equal(by.get('model-server/demo/asr-1').runsOn.node, 'node-a');
  const chat = by.get('config/demo.api_base_url');
  assert.deepEqual([chat.kind, chat.model, chat.location, chat.runsOn.node, chat.apiKeySet, chat.active.default], ['llm', 'demo-chat', 'internal-network', 'node-a', true, true]);
  assert.deepEqual([by.get('config/embedding.custom.url').detail, by.get('config/embedding.custom.url').active.selected], ['company domain (public DNS)', true]);
  assert.deepEqual([by.get('config/embedding.other.url').detail, by.get('config/embedding.other.url').active.selected], ['third-party service', false]);
  // 데이터 서비스: 판을 말하지 않는 구성 요소(qdrant)의 설정 주소
  assert.deepEqual(infra.storage!.dataServices.map((s: { role: string; namespace: string; productHealth: boolean }) => [s.role, s.namespace, s.productHealth]), [['qdrant', 'data', true]]);
  // 샌드박스 워커: 사람 이름 없이 번호만, 워커 네임스페이스의 정책(모든 네임스페이스를 보았으니 없음이 확정)
  assert.equal(infra.sandbox!.workers.pods[0].ownerId, 7);
  assert.deepEqual(infra.sandbox!.networkPoliciesInWorkerNamespace, []);
  // 인프라 GET 은 실패 목록에 넣지 않는다(사이트 수집기와 같다). 비밀값은 결과 어디에도 없다
  assert.deepEqual(raw.failed.filter((k) => /cluster|serving|system/i.test(k)), []);
  assert.ok(!JSON.stringify(raw).includes('planted'), '심은 비밀값이 결과 어디에도 없어야 한다');

  // 어댑터: 모델 → 서빙 → 서버 → GPU 로 잇고, GPU 연산 사용률을 읽었다고 적는다
  const world = fromAdminApis(raw, { mask: false });
  const objs = new Map(world.objects.map((o) => [o.id, o]));
  const linked = (type: string, from: string) => world.links.filter((l) => l.type === type && l.from === from).map((l) => l.to);
  const server = world.objects.find((o) => o.type === 'InfraNode' && o.props.scope === 'cluster')!;
  assert.deepEqual(linked('hasGpu', server.id).map((id) => [objs.get(id)!.type, objs.get(id)!.props.utilKnown]), [['Gpu', true]]);
  const model = world.objects.find((o) => o.type === 'LlmModel' && o.props.modelId === 'demo-chat')!;
  const serving = linked('servedBy', model.id);
  assert.ok(serving.length > 0, '모델이 서빙 주소와 이어진다');
  assert.ok(serving.some((s) => linked('hostedBy', s).includes(server.id)), '노드 주소를 가리키는 서빙은 그 서버에서 돈다');
  // 정책을 모든 네임스페이스에서 읽었으니 정책이 없는 워커 네임스페이스의 워커는 나가는 통신 제한이 없다고 판정한다
  assert.equal(world.objects.find((o) => o.id === 'wl-sbx-worker-1')!.props.egressPolicy, false);
});

test('클러스터 현황 API 가 없는 판(404): 서버 · 정책 칸은 비우고, 호스트 GPU 메모리 · 모델 서빙은 제품 응답으로 만든다', async () => {
  const { get } = fake(PRODUCT);
  const raw = await collect({ get, now: NOW });
  const infra = raw.infra!;
  assert.deepEqual([infra.cluster!.nodes.length, infra.network!.networkPolicies.length, infra.network!.policyCoverage.allNamespaces], [0, 0, false]);
  const gpu = infra.hosts![0].gpus[0];
  assert.deepEqual([infra.hosts![0].name, gpu.memoryUsedPct, gpu.utilizationPct, gpu.temperatureC], [null, 83.3, null, null]);
  // 회사 도메인을 모르면 공인 주소는 외부 제공사로 본다
  const custom = infra.modelServing!.find((m: { id: string }) => m.id === 'config/embedding.custom.url');
  assert.equal(custom.detail, 'third-party service');
  // 정책을 다 보지 못했으니 워커의 나가는 통신 제한은 모른다
  assert.equal(fromAdminApis(raw, { mask: false }).objects.find((o) => o.id === 'wl-sbx-worker-1')!.props.egressPolicy, undefined);
  assert.ok(!raw.failed.includes('cluster'));
});
