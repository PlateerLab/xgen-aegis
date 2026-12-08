// 에이전트 정의(관리 API 정의 읽기의 본문)에서 에이전트 노드의 시스템 프롬프트를 꺼낸다. 범위 제한 판정에 보낼 글이고, 판에는 남기지 않는다.
// 사이트 주기의 tools/prompt_text.py 와 같은 규칙이다.

/**
 * 에이전트 노드에서 시스템 프롬프트로 쓰이는 칸(앞의 것이 이긴다). 옛 캔버스 Agent(agents/xgen 계열) 저장본의 default_prompt 는
 * 실행 때 system_prompt 를 대신한다(xgen-workflow editor/deprecated/agent_xgen/agent_xgen.py 의 execute)
 */
export const PROMPT_FIELDS = ['default_prompt', 'system_prompt'] as const;

interface DefinitionBody { content?: { nodes?: { data?: { functionId?: unknown; parameters?: { id?: unknown; value?: unknown }[] } }[] } }

/** 에이전트 노드(functionId agents)의 시스템 프롬프트 칸을 노드 순서대로 이은 글. 그런 칸이 없으면 null */
export function systemPrompt(body: unknown): string | null {
  const nodes = (body as DefinitionBody | null)?.content?.nodes ?? [];
  const parts = nodes.filter((n) => n?.data?.functionId === 'agents').flatMap((n) => {
    // 실행기는 칸 목록을 {id: 값} 으로 받는다: 같은 id 가 둘이면 뒤의 것이 남는다
    const ps = [...(n.data?.parameters ?? [])].reverse();
    const field = PROMPT_FIELDS.find((f) => ps.some((p) => p?.id === f));
    return field === undefined ? [] : [String(ps.find((p) => p?.id === field)?.value || '').trim()];
  });
  return parts.length ? parts.join('\n\n') : null;
}
