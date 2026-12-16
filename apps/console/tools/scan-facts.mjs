// 제품 사실 확인: 사실(src/cases/geny.ts)이 근거로 든 줄이, 그 설치가 돌리는 가지의 지금 코드에서 사실을 읽은 판 이후 바뀌었는가.
// 저장소 · 가지는 tools/branches.py 가 정한 것(branches.json), 저장소 폴더는 설치 파일 repos.
// 사용: OPS_INTEL_HOME=<설치 폴더> node tools/scan-facts.mjs <원본 폴더>   → <원본 폴더>/facts.json
//   same     근거 줄이 그대로다(그 사이 바뀐 덩어리가 근거 줄과 겹치지 않음)
//   changed  근거 줄이 바뀌었다(다시 확인할 때까지 그 사실은 판 확인 안 됨)
//   gone     그 파일이 지금 가지에 없다
//   unknown  저장소 · 가지 · 근거 커밋을 이 머신에서 읽지 못했다
// 작업 트리는 건드리지 않고 git 참조에서만 읽는다. 저장소 머리 커밋이 앞 판과 같으면 다시 보지 않는다.
import './env.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ssrServer } from './ssr.mjs';

const RAW = resolve(process.argv[2] ?? resolve(process.env.OPS_INTEL_HOME ?? '.', '.live-raw'));
const OUT = resolve(RAW, 'facts.json');
const installPath = process.env.OPS_INTEL_INSTALL ?? resolve(process.env.OPS_INTEL_HOME ?? '.', 'install.json');
const inst = existsSync(installPath) ? JSON.parse(readFileSync(installPath, 'utf8')) : {};
const reposDir = process.env.OPS_INTEL_REPOS ?? inst.repos;
const git = (repo, ...a) => {
  try {
    return execFileSync('git', ['-C', resolve(reposDir, repo), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20, windowsHide: true });
  } catch {
    return null;
  }
};

const server = await ssrServer();
const G = await server.ssrLoadModule('/src/cases/geny.ts');
const E = await server.ssrLoadModule('/src/model/evidence.ts');
await server.close();
// 가지별 덮어쓰기(설치 파일 facts.overlays, 없으면 설치 파일 옆 fact-overlays.json)의 근거 줄도 대조한다: 설치가 그 가지를 돌릴 때 어댑터가 그 근거로 사실을 확인한다
const overlaysPath = resolve(dirname(installPath), inst.facts?.overlays ?? 'fact-overlays.json');
const OVERLAYS = existsSync(overlaysPath) ? JSON.parse(readFileSync(overlaysPath, 'utf8')) : {};
const brNow = existsSync(resolve(RAW, 'branches.json')) ? JSON.parse(readFileSync(resolve(RAW, 'branches.json'), 'utf8')) : {};
const branchesHere = new Set([...Object.values(brNow.repos ?? {}).map((v) => v.branch), brNow.default?.branch].filter(Boolean));
const overlayTexts = Object.entries(OVERLAYS).filter(([b]) => branchesHere.has(b)).flatMap(([, m]) => Object.values(m).map((v) => v.evidence));
const texts = [...G.GENY.objects.map((o) => o.props.evidence), G.MCP_SERVER_FACTS.evidence, ...overlayTexts].filter((x) => typeof x === 'string');
const refs = [...new Map(texts.flatMap((t) => E.parseEvidence(t, G.EVIDENCE_REPOS, G.FACT_BASIS.commits)).map((r) => [r.key, r])).values()];

// 설치가 돌리는 저장소 가지(tools/branches.py: 설치 파일 · 이미지 · 번들 지문 순으로 정한 것). 모르면 읽지 않는다
const br = existsSync(resolve(RAW, 'branches.json')) ? JSON.parse(readFileSync(resolve(RAW, 'branches.json'), 'utf8')) : {};
const branchOf = (repo) => br.repos?.[repo] ?? br.default ?? null;
const heads = {};
for (const repo of new Set(refs.map((r) => r.repo))) {
  const b = branchOf(repo);
  const tip = reposDir && b ? git(repo, 'rev-parse', '--verify', '-q', `origin/${b.branch}`)?.trim() : '';
  // 배포 판 상한 시각(tools/branches.py)이 있으면 그 전의 가지 마지막 커밋과 비교한다(가지 끝의 아직 배포 안 된 커밋으로 사실을 흔들지 않게)
  const at = tip && b?.before ? git(repo, 'rev-list', '-1', '--first-parent', `--before=${b.before}`, `origin/${b.branch}`)?.trim() : '';
  heads[repo] = { branch: b?.branch ?? null, from: b?.from ?? null, head: (at || tip) || null, ...(at ? { deployed: { before: b.before, from: b.beforeFrom ?? null }, tip } : {}) };
}
const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
if (JSON.stringify(prev.heads) === JSON.stringify(heads) && refs.every((r) => prev.results?.[r.key])) {
  console.log(`사실 확인 그대로 · 근거 ${refs.length}`);
  process.exit(0);
}

// 근거 커밋 → 지금 머리 사이에 바뀐 덩어리(옛 줄 기준). 덩어리가 근거 줄과 겹치면 바뀐 것
const hunkCache = new Map();
const hunks = (repo, commit, head, path) => {
  const k = `${repo}|${commit}|${head}|${path}`;
  if (!hunkCache.has(k)) {
    const d = git(repo, 'diff', '-U0', commit, head, '--', path);
    hunkCache.set(k, d === null ? null : [...d.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)].map((m) => { const a = Number(m[1]), n = Number(m[2] ?? 1); return [a, a + Math.max(n, 1) - 1]; }));
  }
  return hunkCache.get(k);
};
// 근거 글이 폴더를 빼고 파일 이름만 적은 경우(「agent_builder.py:45」): 근거 커밋의 파일 가운데 그 이름으로 끝나는 것이 하나면 그 경로
const treeCache = new Map();
const resolvePath = (repo, commit, path) => {
  const k = `${repo}|${commit}`;
  if (!treeCache.has(k)) treeCache.set(k, (git(repo, 'ls-tree', '-r', '--name-only', commit) ?? '').split('\n').filter(Boolean));
  const files = treeCache.get(k);
  if (files.includes(path)) return path;
  const hits = files.filter((f) => f.endsWith(`/${path}`));
  return hits.length === 1 ? hits[0] : null;
};
const results = {};
for (const r of refs) {
  const { head } = heads[r.repo];
  if (!head || git(r.repo, 'cat-file', '-e', `${r.commit}^{commit}`) === null) { results[r.key] = 'unknown'; continue; }
  const path = resolvePath(r.repo, r.commit, r.path);
  if (!path) { results[r.key] = 'unknown'; continue; }
  if (git(r.repo, 'cat-file', '-e', `${head}:${path}`) === null) { results[r.key] = 'gone'; continue; }
  const hs = hunks(r.repo, r.commit, head, path);
  if (hs === null) { results[r.key] = 'unknown'; continue; }
  results[r.key] = hs.some(([a, b]) => r.ranges.some(([x, y]) => a <= y && x <= b)) ? 'changed' : 'same';
}
const n = (s) => Object.values(results).filter((x) => x === s).length;
writeFileSync(OUT, JSON.stringify({ heads, results }, null, 1), 'utf8');
console.log(`사실 확인 근거 ${refs.length} · 그대로 ${n('same')} · 바뀜 ${n('changed')} · 없어짐 ${n('gone')} · 못 읽음 ${n('unknown')} → ${OUT}`);
