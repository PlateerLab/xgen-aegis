// 공개 사이트의 대화 서버(운영 인텔리전스 항목 · 연결 · 통제 공백 그래프). 빌드 때 VITE_OPS_INTEL_SEARCH 로 준다. 없으면 그래프 안 엔진만 쓴다
import type { ChatReply, ChatTransport } from '../host';

const SEARCH_API = String(import.meta.env.VITE_OPS_INTEL_SEARCH ?? '').replace(/\/+$/, '');
/** 대화 서버가 질문 하나에 쓰는 시간 상한은 45초다(서버 agent.py 의 BUDGET_S). 화면은 그보다 넉넉히 기다린다 */
const ASK_WAIT_MS = 60000;
/** 서버 오류가 이보다 빨리 돌아왔으면 한 번 다시 묻는다(잠깐 실패. 다시 물어도 기다림 안에 든다) */
const ASK_RETRY_MS = 15000;

async function ask(body: Record<string, unknown>): Promise<ChatReply | null> {
  let message = '';
  for (let n = 0; n < 2; n++) {
    const t0 = performance.now();
    const ctl = new AbortController();
    const t = window.setTimeout(() => ctl.abort(), ASK_WAIT_MS);
    try {
      const r = await fetch(`${SEARCH_API}/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
      if (r.ok) return { ok: true, data: await r.json() };
      message = `응답 ${r.status}`;
      if (r.status < 500 || performance.now() - t0 > ASK_RETRY_MS) break;
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
      break;
    } finally {
      window.clearTimeout(t);
    }
  }
  return { ok: false, message };
}

async function search(q: string, scope?: string[]): Promise<unknown | null> {
  const ctl = new AbortController();
  const t = window.setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`${SEARCH_API}/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(scope ? { q, scope } : { q }), signal: ctl.signal });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(t);
  }
}

/** 대화 서버 주소가 있으면 그 길, 없으면 null(화면 규칙 계산만) */
export const siteChat = (): ChatTransport | null => (SEARCH_API ? { ask, search } : null);
