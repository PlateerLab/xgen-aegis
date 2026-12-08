// 인프라 규칙: 서버 · GPU · 워크로드 · 모델 서빙 · 네트워크 · 저장소 · 배포 앱의 속성과 링크만 보고 통제 공백을 찾는다.
// 인프라 Object 가 없는 데이터에서는 아무것도 내지 않는다.

import type { Finding, Rule } from './rules';
import { NEAR_PCT, placeOfType } from './schema';
import type { Obj, World } from './world';

const DEPLOY = '배포 저장소(배포 값)';
const cnt = (n: number) => n.toLocaleString('ko-KR');
const ids = (xs: Obj[]) => [...new Set(xs.map((x) => x.id))];
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const workloads = (w: World) => w.ofType('Workload');
/** 클러스터 노드(용량 · 워크로드가 수집되는 서버). */
export const clusterNodes = (w: World) => w.ofType('InfraNode').filter((n) => n.props.scope !== 'outside');
/** 그 서빙 주소로 호출하는 모델과 그 모델을 쓰는 에이전트. */
const servingUsers = (w: World, s: Obj) => { const models = w.in(s.id, 'servedBy'); return [...models, ...models.flatMap((m) => w.in(m.id, 'uses').filter((a) => a.type === 'Agent'))]; };
/** 서버의 용량 경고 기준(%). 값이 없으면 자원 한도와 같은 임박 기준을 쓴다. */
export const alertPctOf = (node: Obj | undefined) => num(node?.props.alertPct) ?? NEAR_PCT;
/** 서버의 용량 지표: [속성 키, 화면 이름] */
export const NODE_METRICS: [string, string][] = [['cpuRequestPct', 'CPU 요청'], ['memRequestPct', '메모리 요청'], ['cpuUsedPct', 'CPU 사용'], ['memUsedPct', '메모리 사용'], ['diskUsedPct', '디스크 사용']];

export const INFRA_RULES: Rule[] = [
  {
    id: 'infra-sandbox-network', title: '샌드박스의 통신 제한 없음', category: 'isolation',
    when: '워크로드.역할 = 샌드박스 이고 나가는 통신 제한 = 아니요 인 경우',
    run: (w) => {
      const hit = workloads(w).filter((x) => x.props.role === 'sandbox' && x.props.egressPolicy === false);
      if (workloads(w).some((x) => x.props.role === 'sandbox' && x.props.egressPolicy === undefined)) w.need('partial:네트워크 정책(ArgoCD 밖 정책은 보이지 않음)');
      if (!hit.length) return [];
      const people = hit.flatMap((x) => w.out(x.id, 'workerFor'));
      return [{
        id: 'infra-sandbox-network', rule: 'infra-sandbox-network', title: `나가는 통신 제한이 없는 샌드박스 워크로드 ${cnt(hit.length)}개`, severity: 'high', kind: 'ops', category: 'isolation',
        affected: ids([...hit, ...people]), anchor: hit[0].id,
        detail: '에이전트가 만든 코드와 설치한 패키지가 실행되는 곳인데 네트워크 정책이 없어 내부망의 다른 서비스와 외부 주소로 제한 없이 통신할 수 있습니다. 배포 저장소가 관리하는 정책 기준입니다.',
        fix: '샌드박스 러너와 워커를 고르는 네트워크 정책을 적용해 나가는 통신을 필요한 주소로 제한합니다.',
        where: DEPLOY,
      }];
    },
  },
  {
    id: 'infra-netpolicy', title: '네트워크 정책 없는 워크로드', category: 'isolation',
    when: '워크로드.역할 ≠ 샌드박스 이고 들어오는 통신 제한 = 아니요 · 나가는 통신 제한 = 아니요 인 경우',
    run: (w) => {
      const hit = workloads(w).filter((x) => x.props.role !== 'sandbox' && x.props.ingressPolicy === false && x.props.egressPolicy === false);
      // 정책을 다 읽지 못한 워크로드(ArgoCD 밖 정책은 안 보임)는 「없음」으로 세지 않는다: 하나도 못 내면 판정 못 함
      if (workloads(w).some((x) => x.props.role !== 'sandbox' && x.props.egressPolicy === undefined)) w.need('partial:네트워크 정책(ArgoCD 밖 정책은 보이지 않음)');
      if (!hit.length) return [];
      const core = hit.filter((x) => x.props.role === 'product' || x.props.role === 'serving');
      return [{
        id: 'infra-netpolicy', rule: 'infra-netpolicy', title: `네트워크 정책이 없는 워크로드 ${cnt(hit.length)}개`, severity: core.length ? 'mid' : 'low', kind: 'ops', category: 'isolation',
        affected: ids(hit), anchor: (core[0] ?? hit[0]).id,
        detail: `같은 클러스터의 어느 파드에서든 이 워크로드로 접속할 수 있고, 이 워크로드에서 나가는 통신도 제한되지 않습니다.${core.length ? ` 제품 · 모델 서빙 워크로드가 ${cnt(core.length)}개 포함됩니다.` : ''}`,
        fix: '워크로드별로 필요한 통신만 허용하는 네트워크 정책을 적용합니다.',
        where: DEPLOY,
      }];
    },
  },
  {
    id: 'infra-outbound-wildcard', title: '내부 주소 호출 허용이 전체', category: 'isolation',
    when: '설정 XGEN_OUTBOUND_INTERNAL_HOSTS = * 이고 XGEN_OUTBOUND_ALLOW_WILDCARDS = true 인 경우',
    run: (w) => {
      const hosts = w.setting('XGEN_OUTBOUND_INTERNAL_HOSTS');
      const wild = w.setting('XGEN_OUTBOUND_ALLOW_WILDCARDS');
      if (!hosts || hosts.props.value !== '*' || wild?.props.value !== 'true') return [];
      const callers = w.ofType('Agent').filter((a) => w.out(a.id, 'uses').some((x) => x.type === 'ApiTool') || w.out(a.id, 'callsTool').some((t) => t.type === 'ToolBundle' && Array.isArray(t.props.effects) && (t.props.effects as string[]).includes('http')));
      return [{
        id: 'infra-outbound-wildcard', rule: 'infra-outbound-wildcard', title: '모든 내부 주소로 호출이 허용됨', severity: 'mid', kind: 'ops', category: 'isolation',
        affected: ids([hosts, ...w.out(hosts.id, 'configures'), ...callers]), anchor: hosts.id,
        detail: 'API 도구와 HTTP 노드가 호출할 수 있는 내부 주소 목록이 전체(*)로 설정되어 있습니다. 에이전트가 내부망의 관리 화면 · 데이터 서비스 · 모델 서빙 주소를 직접 호출할 수 있습니다.',
        fix: '허용 목록을 실제로 호출하는 내부 주소로 한정하고 와일드카드 사용을 끕니다.',
        where: '(배포 설정 · 워크플로 서비스)',
      }];
    },
  },
  {
    id: 'serving-mismatch', title: '설정과 카탈로그의 서빙 주소 불일치', category: 'evidence',
    when: '모델 서빙.설정 · 카탈로그 주소 일치 = 아니요 인 경우',
    run: (w) => {
      const hit = w.ofType('ModelServing').filter((s) => s.props.addressMatch === false);
      if (!hit.length) return [];
      const byModel = new Map<string, Obj[]>();
      hit.forEach((s) => { const k = String(s.props.modelId ?? s.id); byModel.set(k, [...(byModel.get(k) ?? []), s]); });
      return [...byModel.entries()].map(([model, list]) => {
        const users = list.flatMap((s) => servingUsers(w, s));
        const anchor = list.find((s) => s.props.origin === 'catalog') ?? list[0];
        return {
          id: `serving-mismatch:${anchor.id}`, rule: 'serving-mismatch', title: `${model}: 제품 설정과 카탈로그의 서빙 주소가 다름`, severity: 'mid' as const, kind: 'ops' as const, category: 'evidence' as const,
          affected: ids([...list, ...users]), anchor: anchor.id,
          detail: '같은 모델을 제품 설정과 모델 카탈로그가 서로 다른 주소로 가리킵니다. 에이전트는 카탈로그 주소로 호출하므로 설정 화면에서 보이는 주소와 실제 호출 주소가 다릅니다.',
          fix: '실제로 서빙 중인 주소로 두 값을 맞춥니다.',
          where: placeOfType('LlmModel'),
        };
      });
    },
  },
  {
    id: 'serving-not-loaded', title: '모델이 올라 있지 않은 서빙 주소', category: 'evidence',
    when: '모델 서빙.모델 적재 = 적재 안 됨 · 다른 모델이 응답 이고 사용 중 = 예 인 경우',
    run: (w) => w.ofType('ModelServing').filter((s) => (s.props.loaded === 'no' || s.props.loaded === 'other') && s.props.active !== false).map((s) => {
      const users = servingUsers(w, s);
      const agents = users.filter((x) => x.type === 'Agent');
      const other = w.out(s.id, 'answeredBy')[0];
      return {
        id: `serving-not-loaded:${s.id}`, rule: 'serving-not-loaded', title: `${String(s.props.modelId ?? s.title)}: ${other ? '다른 모델이 응답하는 주소' : '모델이 올라 있지 않은 주소'}`,
        severity: agents.length || Number(s.props.agents) > 0 ? 'mid' as const : 'low' as const, kind: 'ops' as const, category: 'evidence' as const,
        affected: ids([s, ...(other ? [other] : []), ...users]), anchor: s.id,
        detail: other ? `카탈로그가 가리키는 주소에는 ${other.title}${/[가-힣]$/.test(other.title) ? '' : ' 모델'}이 올라 있습니다. 이 모델을 고른 에이전트의 호출은 실패하거나 다른 모델이 응답합니다.` : '카탈로그가 가리키는 주소에 이 모델이 올라 있지 않습니다. 이 모델을 고른 에이전트의 호출은 실패합니다.',
        fix: '모델을 그 주소에 올리거나 카탈로그 주소를 실제 서빙 주소로 변경합니다.',
        where: placeOfType('LlmModel'),
      };
    }),
  },
  {
    id: 'serving-unmanaged-host', title: '관리 범위 밖 서버의 모델 서빙', category: 'evidence',
    when: '사용 중인 모델 서빙의 실행 위치가 클러스터 밖 내부망 서버인 경우',
    run: (w) => w.ofType('InfraNode').filter((n) => n.props.scope === 'outside').flatMap((n) => {
      const served = w.in(n.id, 'hostedBy').filter((s) => s.props.active !== false);
      if (!served.length) return [];
      const users = served.flatMap((s) => servingUsers(w, s));
      const agents = Math.max(users.filter((x) => x.type === 'Agent').length, ...served.map((s) => num(s.props.agents) ?? 0));
      return [{
        id: `serving-unmanaged-host:${n.id}`, rule: 'serving-unmanaged-host', title: `${n.title}: 용량과 통신 제한이 수집되지 않는 서빙 서버`, severity: agents > 0 ? 'mid' as const : 'low' as const, kind: 'ops' as const, category: 'evidence' as const,
        affected: ids([n, ...served, ...users]), anchor: n.id,
        detail: `클러스터 밖 내부망 서버에서 모델을 서빙합니다${agents > 0 ? `(사용 에이전트 ${cnt(agents)}개)` : ''}. 이 서버의 GPU · 메모리 사용량, 접속 제한, 배포 이력은 배포 저장소와 시스템 상태에서 확인할 수 없습니다.`,
        fix: '서빙 서버를 수집 대상에 넣거나, 클러스터의 모델 서빙으로 옮깁니다.',
        where: placeOfType('LlmModel'),
      }];
    }),
  },
  {
    id: 'serving-external-aux', title: '외부로 전송되는 보조 모델 호출', category: 'isolation',
    when: '모델 서빙.용도 ≠ 대화 모델 이고 사용 중 = 예 · 위치 = 외부 제공사 또는 회사 도메인(공인망 경유) 인 경우',
    run: (w) => {
      const hit = w.ofType('ModelServing').filter((s) => s.props.purpose !== 'llm' && s.props.active === true && (s.props.location === 'third-party' || s.props.location === 'company-public'));
      if (!hit.length) return [];
      const third = hit.filter((s) => s.props.location === 'third-party');
      return [{
        id: 'serving-external-aux', rule: 'serving-external-aux', title: `클러스터 밖으로 나가는 보조 모델 호출 ${cnt(hit.length)}종`, severity: third.length ? 'mid' : 'low', kind: 'ops', category: 'isolation',
        affected: ids(hit), anchor: (third[0] ?? hit[0]).id,
        detail: `임베딩 · 비전 · 음성 같은 보조 모델 호출에는 문서 본문과 이미지 · 음성이 그대로 실립니다.${third.length ? ` 외부 제공사로 가는 호출이 ${cnt(third.length)}종 있습니다.` : ' 회사 도메인이지만 공인망을 거쳐 전송됩니다.'}`,
        fix: '클러스터 안 또는 내부망의 서빙 주소로 변경하거나, 외부 전송이 필요한 용도와 데이터 범위를 정해 승인 기록을 남깁니다.',
        where: placeOfType('Setting'),
      }];
    },
  },
  {
    id: 'infra-capacity', title: '서버 · GPU 용량 임박', category: 'budget',
    when: '서버의 요청률 · 사용률 또는 GPU 메모리 사용률 ≥ 용량 경고 기준 인 경우',
    run: (w) => clusterNodes(w).flatMap((n) => {
      const limit = alertPctOf(n);
      const over = NODE_METRICS.map(([k, label]) => [label, num(n.props[k])] as const).filter((x): x is readonly [string, number] => x[1] !== null && x[1] >= limit);
      const gpus = w.out(n.id, 'hasGpu').filter((g) => (num(g.props.memUsedPct) ?? 0) >= limit);
      if (!over.length && !gpus.length) return [];
      const parts = [...over.map(([label, v]) => `${label} ${v}%`), ...gpus.map((g) => `${g.title} 메모리 ${g.props.memUsedPct}%`)];
      const full = over.some(([, v]) => v >= 100) || gpus.some((g) => Number(g.props.memUsedPct) >= 100);
      return [{
        id: `infra-capacity:${n.id}`, rule: 'infra-capacity', title: `${n.title}: ${parts.join(' · ')}`, severity: full ? 'high' as const : 'mid' as const, kind: 'ops' as const, category: 'budget' as const,
        affected: ids([n, ...gpus, ...w.in(n.id, 'runsOn')]), anchor: n.id,
        detail: `용량 경고 기준 ${limit}% 이상입니다. 요청률이 차면 새 파드가 배치되지 않아 샌드박스 워커와 재배포가 대기합니다.`,
        fix: '워크로드의 요청량을 실제 사용량에 맞추거나 서버를 증설합니다.',
        where: DEPLOY,
      }];
    }),
  },
  {
    id: 'infra-secret-in-config', title: '평문 설정에 든 비밀값', category: 'isolation',
    when: '워크로드.평문 설정의 비밀값 이 1개 이상인 경우',
    run: (w) => {
      const hit = workloads(w).filter((x) => Array.isArray(x.props.secretKeys) && x.props.secretKeys.length > 0);
      if (!hit.length) return [];
      const names = [...new Set(hit.flatMap((x) => x.props.secretKeys as string[]))].sort();
      return [{
        id: 'infra-secret-in-config', rule: 'infra-secret-in-config', title: `비밀값이 평문 설정에 들어 있는 워크로드 ${cnt(hit.length)}개`, severity: 'high', kind: 'ops', category: 'isolation',
        affected: ids(hit), anchor: hit[0].id,
        detail: `비밀번호 · 접속 키 ${cnt(names.length)}종(${names.slice(0, 4).join(', ')}${names.length > 4 ? ' 등' : ''})이 비밀값 저장소가 아닌 평문 설정에 들어 있어, 배포 저장소와 클러스터 설정을 읽을 수 있는 사람은 값을 볼 수 있습니다.`,
        fix: '비밀값을 비밀값 저장소(Secret)로 옮기고 값을 교체합니다.',
        where: DEPLOY,
      }];
    },
  },
  {
    id: 'infra-host-access', title: '서버 전체에 접근하는 워크로드', category: 'isolation',
    when: '워크로드.서버 접근 = 서버 전체 인 경우',
    run: (w) => {
      const hit = workloads(w).filter((x) => x.props.hostAccess === 'wide');
      if (!hit.length) return [];
      return [{
        id: 'infra-host-access', rule: 'infra-host-access', title: `서버 전체에 접근하는 워크로드 ${cnt(hit.length)}개`, severity: 'mid', kind: 'ops', category: 'isolation',
        affected: ids(hit), anchor: hit[0].id,
        detail: '서버의 최상위 경로를 마운트하거나 관리자 권한(SYS_ADMIN)으로 실행됩니다. 이 워크로드가 침해되면 같은 서버의 다른 워크로드와 데이터가 함께 노출됩니다.',
        fix: '필요한 경로만 읽기 전용으로 마운트하고 추가 권한을 제거합니다.',
        where: DEPLOY,
      }];
    },
  },
  {
    id: 'infra-unsecured', title: '실행 권한 제한이 없는 워크로드', category: 'isolation',
    when: '워크로드.실행 권한 제한 = 아니요 인 경우',
    run: (w) => {
      const hit = workloads(w).filter((x) => x.props.secured === false);
      if (!hit.length) return [];
      return [{
        id: 'infra-unsecured', rule: 'infra-unsecured', title: `실행 권한 제한이 없는 워크로드 ${cnt(hit.length)}개`, severity: 'low', kind: 'ops', category: 'isolation',
        affected: ids(hit), anchor: hit[0].id,
        detail: '실행 계정 · 권한 상승 · 파일 시스템 쓰기 제한(securityContext)을 지정하지 않아 이미지의 기본 계정과 권한으로 실행됩니다.',
        fix: '일반 계정으로 실행하고 권한 상승을 막는 값을 지정합니다.',
        where: DEPLOY,
      }];
    },
  },
  {
    id: 'infra-nodeport', title: '서버 포트로 직접 열린 서비스', category: 'isolation',
    when: '네트워크 진입점.종류 = 서버 포트 직접 개방 이고 열림 = 예 인 경우',
    run: (w) => {
      const hit = w.ofType('NetEntry').filter((e) => e.props.kind === 'nodeport' && e.props.open !== false);
      if (!hit.length) return [];
      return [{
        id: 'infra-nodeport', rule: 'infra-nodeport', title: `서버 포트로 직접 열린 서비스 ${cnt(hit.length)}개`, severity: 'mid', kind: 'ops', category: 'isolation',
        affected: ids([...hit, ...hit.flatMap((e) => w.out(e.id, 'routesIn'))]), anchor: hit[0].id,
        detail: '게이트웨이와 로그인 화면을 거치지 않고 서버 주소와 포트로 바로 접속됩니다. 서버가 있는 망에 닿는 사람은 누구나 접속할 수 있습니다.',
        fix: '서버 포트 개방을 닫고 게이트웨이 경로로 옮기거나 접근 가능한 주소를 제한합니다.',
        where: DEPLOY,
      }];
    },
  },
  {
    id: 'infra-image-unpinned', title: '배포 버전을 특정할 수 없는 워크로드', category: 'evidence',
    when: '워크로드.이미지 버전 고정 = 아니요 인 경우',
    run: (w) => {
      const hit = workloads(w).filter((x) => x.props.imagePinned === false);
      if (!hit.length) return [];
      return [{
        id: 'infra-image-unpinned', rule: 'infra-image-unpinned', title: `배포 버전을 특정할 수 없는 워크로드 ${cnt(hit.length)}개`, severity: 'mid', kind: 'ops', category: 'evidence',
        affected: ids(hit), anchor: hit[0].id,
        detail: '이미지 태그가 latest 계열이어서 같은 태그로 다른 빌드가 배포됩니다. 지금 실행 중인 코드가 어느 빌드인지와 되돌릴 기준 버전이 기록에 남지 않습니다.',
        fix: '빌드마다 고유한 태그 또는 다이제스트로 배포합니다.',
        where: DEPLOY,
      }];
    },
  },
  {
    id: 'infra-drift', title: '배포 저장소와 다른 상태로 운영', category: 'evidence',
    when: '배포 앱.동기화 상태 = 저장소와 다름 인 경우',
    run: (w) => {
      const hit = w.ofType('DeployApp').filter((a) => a.props.sync === 'OutOfSync');
      if (!hit.length) return [];
      return [{
        id: 'infra-drift', rule: 'infra-drift', title: `배포 저장소와 다른 상태로 운영 중인 앱 ${cnt(hit.length)}개`, severity: 'mid', kind: 'ops', category: 'evidence',
        affected: ids([...hit, ...hit.flatMap((a) => w.in(a.id, 'managedBy'))]), anchor: hit[0].id,
        detail: '배포 저장소에 승인되어 기록된 선언과 클러스터의 실제 상태가 다릅니다. 저장소 변경이 아직 반영되지 않았거나 클러스터에서 직접 변경된 값이 있습니다.',
        fix: '차이를 확인해 저장소 상태로 동기화하거나, 직접 변경한 값을 저장소에 반영합니다.',
        where: '배포 도구(동기화)',
      }];
    },
  },
  {
    id: 'infra-data-unhealthy', title: '상태 확인이 실패한 저장소', category: 'evidence',
    when: '저장소.상태 정상 = 아니요 인 경우',
    run: (w) => {
      const hit = w.ofType('Volume').filter((v) => v.props.healthy === false);
      if (!hit.length) return [];
      return [{
        id: 'infra-data-unhealthy', rule: 'infra-data-unhealthy', title: `상태 확인이 실패한 저장소 ${cnt(hit.length)}개`, severity: 'mid', kind: 'ops', category: 'evidence',
        affected: ids([...hit, ...hit.flatMap((v) => w.in(v.id, 'mounts'))]), anchor: hit[0].id,
        detail: '제품의 시스템 상태 확인에서 이 저장소가 정상으로 응답하지 않습니다. 저장소가 실제로 내려갔거나 상태 확인 설정이 맞지 않는 경우입니다.',
        fix: '저장소 상태와 상태 확인 주소를 점검합니다.',
        where: '',
      }];
    },
  },
  {
    id: 'infra-storage-public', title: '공인 주소가 설정된 저장소', category: 'isolation',
    when: '저장소.공인 주소 = 예 인 경우',
    run: (w) => {
      const hit = w.ofType('Volume').filter((v) => v.props.publicEndpoint === true);
      if (!hit.length) return [];
      return [{
        id: 'infra-storage-public', rule: 'infra-storage-public', title: `공인 주소가 설정된 저장소 ${cnt(hit.length)}개`, severity: 'low', kind: 'ops', category: 'isolation',
        affected: ids(hit), anchor: hit[0].id,
        detail: '오브젝트 저장소에 클러스터 밖에서 접속하는 공인 주소가 설정되어 있습니다. 파일 내려받기 주소가 이 경로로 발급됩니다.',
        fix: '공인 주소로 접근할 수 있는 버킷과 주소 유효 시간을 제한합니다.',
        where: DEPLOY,
      }];
    },
  },
  {
    id: 'infra-gpu-unmeasured', title: '모델별 GPU 사용량 확인 불가', category: 'evidence',
    when: 'GPU.연산 사용률 측정 = 아니요 이고 그 GPU 를 쓰는 워크로드가 있는 경우',
    run: (w) => {
      const hit = w.ofType('Gpu').filter((g) => g.props.utilKnown === false && w.in(g.id, 'usesGpu').length > 0);
      if (!hit.length) return [];
      return [{
        id: 'infra-gpu-unmeasured', rule: 'infra-gpu-unmeasured', title: '모델별 GPU 사용량을 확인할 수 없음', severity: 'low', kind: 'product', category: 'evidence',
        affected: ids([...hit, ...hit.flatMap((g) => w.in(g.id, 'usesGpu'))]), anchor: hit[0].id,
        detail: '시스템 상태 API 가 GPU 메모리 사용률만 제공하고 연산 사용률과 모델별 점유량은 제공하지 않습니다. 어느 모델이 GPU 를 얼마나 쓰는지 관리 화면에서 확인할 수 없습니다.',
        fix: '시스템 상태에 GPU 연산 사용률과 모델별 메모리 점유량을 추가합니다.',
        where: '',
      }];
    },
  },
  {
    id: 'infra-single-node', title: '서버 1대 구성', category: 'evidence',
    when: '서버가 1대이고 그 서버에서 실행되는 워크로드가 있는 경우',
    run: (w) => {
      const nodes = clusterNodes(w);
      if (nodes.length !== 1) return [];
      const on = w.in(nodes[0].id, 'runsOn');
      if (!on.length) return [];
      return [{
        id: 'infra-single-node', rule: 'infra-single-node', title: `모든 워크로드 ${cnt(on.length)}개가 서버 1대에서 실행됨`, severity: 'low', kind: 'ops', category: 'evidence',
        affected: ids([nodes[0], ...on]), anchor: nodes[0].id,
        detail: '서버 1대가 멈추면 제품 서비스 · 모델 서빙 · 샌드박스가 함께 멈춥니다.',
        fix: '운영 환경에서는 서버를 2대 이상으로 구성하고 워크로드를 분산합니다.',
        where: DEPLOY,
      }];
    },
  },
];

export const INFRA_RULE_IDS: string[] = INFRA_RULES.map((r) => r.id);
/** 인프라 화면의 통제 공백 수(인프라 규칙이 낸 것). */
export const isInfraFinding = (f: Finding) => INFRA_RULE_IDS.includes(f.rule);
