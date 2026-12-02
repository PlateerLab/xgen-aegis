// 제품 코드 사실의 근거 글: 「<저장소 표시>[@커밋] 경로:줄,줄-줄 · 경로:줄 · <다른 표시> 경로:줄」.
// 표시가 없는 조각은 앞 조각의 저장소를 잇는다. 커밋을 적지 않으면 그 저장소의 사실 판(FACT_BASIS)이다.
// tools/scan-facts.mjs 가 근거 줄이 설치가 돌리는 가지에서 그대로인지 보고, 어댑터는 바뀐 근거가 있는 사실을 「판 확인 안 됨」으로 둔다.

export interface EvidenceRef {
  repo: string;
  commit: string;
  path: string;
  /** [시작 줄, 끝 줄] */
  ranges: [number, number][];
  /** 확인 결과를 찾는 열쇠(저장소@커밋:경로:줄) */
  key: string;
}

/** 근거 글 → 근거 줄들. prefixes: 저장소 표시 → 저장소, commits: 저장소 → 사실 판 커밋. 읽지 못한 조각은 뺀다 */
export function parseEvidence(text: unknown, prefixes: Record<string, string>, commits: Record<string, string>): EvidenceRef[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  const out: EvidenceRef[] = [];
  let repo = '';
  let commit = '';
  for (const raw of text.split(/\s+·\s+/)) {
    let part = raw.trim();
    const head = /^([A-Z]+)(?:@([0-9a-f]{6,40}))?\s+/.exec(part);
    if (head && prefixes[head[1]]) {
      repo = prefixes[head[1]];
      commit = head[2] ?? commits[repo] ?? '';
      part = part.slice(head[0].length);
    }
    const m = /^([\w./-]+\.\w+):([\d,\s-]+)/.exec(part);
    if (!repo || !commit || !m) continue;
    const ranges = m[2].split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const [a, b] = s.split('-').map((x) => Number(x));
      return [a, Number.isFinite(b) ? b : a] as [number, number];
    }).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
    if (!ranges.length) continue;
    out.push({ repo, commit, path: m[1], ranges, key: `${repo}@${commit}:${m[1]}:${ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',')}` });
  }
  return out;
}
