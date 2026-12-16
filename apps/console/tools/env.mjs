// 예전 이름(AEGIS_*)으로 준 환경 변수도 읽는다. 환경 변수를 읽는 모듈보다 먼저 부른다
for (const [k, v] of Object.entries(process.env)) {
  const m = /^(VITE_)?AEGIS_(.+)$/.exec(k);
  if (m) process.env[`${m[1] ?? ''}OPS_INTEL_${m[2]}`] ??= v;
}
