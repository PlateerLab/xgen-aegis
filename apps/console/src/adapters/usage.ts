// 실행 · 토큰 사용량(관리 API 의 실행 통계 · 장애 통계 · 사용자 토큰 사용량)을 에이전트와 사용자의 속성 · 「실행」 Link 로 옮긴다.
// 사용량은 (실행한 사용자, 에이전트 이름)으로 집계되어 온다. 이름이 같은 에이전트가 여럿이면 실행한 사용자의 것, 그 다음 하나뿐인 것으로 맞추고, 맞추지 못한 것은 사용자 합계에만 남긴다.

import type { Link, Obj } from '../model/world';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

export interface UsageCtx {
  objects: Obj[];
  links: Link[];
  has: (id: string) => boolean;
  l: (type: string, from: string, to: string) => void;
  /** workflow_id → 에이전트 Object id */
  agentId: (workflowId: string) => string;
}

const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0);

export function addUsage(d: Record<string, J>, c: UsageCtx): void {
  const users: J[] = d.tokenUsage?.users ?? [];
  const wf: J[] = d.agents?.workflows ?? [];
  if (!users.length && !d.executionStats && !d.failureStats) return;
  const byName = new Map<string, J[]>();
  wf.forEach((a) => { const k = String(a.workflow_name ?? ''); byName.set(k, [...(byName.get(k) ?? []), a]); });
  const obj = new Map(c.objects.map((x) => [x.id, x]));
  const agent = new Map<string, { runs: number; tokens: number; runners: Set<string> }>();
  users.forEach((u) => {
    const pid = `u-${u.user_id}`;
    const person = obj.get(pid);
    const ran = new Set<string>();
    Object.entries((u.workflow_usage ?? {}) as Record<string, J>).forEach(([name, v]) => {
      const cands = byName.get(name) ?? [];
      const own = cands.filter((a) => a.user_id === u.user_id);
      const hit = own.length === 1 ? own[0] : cands.length === 1 ? cands[0] : null;
      if (!hit) return;
      const aid = c.agentId(String(hit.workflow_id));
      const cur = agent.get(aid) ?? { runs: 0, tokens: 0, runners: new Set<string>() };
      cur.runs += int(v.usage_count);
      cur.tokens += int(v.total_tokens);
      cur.runners.add(pid);
      agent.set(aid, cur);
      ran.add(aid);
    });
    if (!person) return;
    person.props.runs90d = int(u.total_interactions);
    person.props.tokens90d = int(u.total_tokens);
    person.props.agentsRun90d = Object.keys(u.workflow_usage ?? {}).length;
    if (typeof u.last_interaction === 'string' && /^\d{4}-\d{2}-\d{2}/.test(u.last_interaction)) person.props.lastRun = u.last_interaction.slice(0, 10);
    ran.forEach((aid) => { if (c.has(aid)) c.l('ran', pid, aid); });
  });
  agent.forEach((v, aid) => {
    const a = obj.get(aid);
    if (!a) return;
    a.props.runs90d = v.runs;
    a.props.tokens90d = v.tokens;
    a.props.runners90d = v.runners.size;
  });
  // 실행 시간 · 실패 수는 상위 목록(서버 상한 50개)에 든 에이전트만 채운다
  (d.executionStats?.by_executions ?? []).concat(d.executionStats?.by_avg_time ?? []).forEach((x: J) => {
    const a = obj.get(c.agentId(String(x.workflow_id)));
    if (a && typeof x.avg_time_ms === 'number') a.props.avgRunSec = Math.round(x.avg_time_ms / 1000);
  });
  (d.failureStats?.top ?? []).forEach((x: J) => {
    const a = obj.get(c.agentId(String(x.workflow_id)));
    if (a) a.props.failures90d = int(x.failures);
  });
}

/** 설치 전체의 90일 실행 · 실패 요약(개요와 문서에 쓴다). 읽지 못한 값은 null. */
export function usageSummary(d: Record<string, J>): { executions: number | null; activeUsers: number | null; failureRate: number | null; tokens: number | null } {
  const users: J[] = d.tokenUsage?.users ?? [];
  return {
    executions: d.executionStats?.summary ? int(d.executionStats.summary.total_executions) : null,
    activeUsers: d.executionStats?.summary ? int(d.executionStats.summary.active_users) : null,
    failureRate: typeof d.failureStats?.summary?.failure_rate === 'number' ? d.failureStats.summary.failure_rate : null,
    tokens: users.length ? users.reduce((s, u) => s + int(u.total_tokens), 0) : null,
  };
}
