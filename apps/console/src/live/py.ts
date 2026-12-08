// Python 값 규칙: 원본 수집기(tools/sync-xgen.py · tools/sync-infra.py)와 같은 값을 내려고 TS 수집기(collect.ts · collectInfra.ts)가 함께 쓴다.

/* eslint-disable @typescript-eslint/no-explicit-any */
export type J = any; // 관리 API 응답(형식 없는 JSON)
export type Dict = Record<string, J>;

export const own = (o: unknown, k: string) => typeof o === 'object' && o !== null && Object.prototype.hasOwnProperty.call(o, k);
export const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isNum = (v: unknown): v is number | boolean => typeof v === 'number' || typeof v === 'boolean';
/** Python 참거짓: None · False · 0 · '' · 빈 목록 · 빈 dict 는 거짓 */
export const truthy = (v: unknown): boolean =>
  v === null || v === undefined || v === false || v === 0 || v === '' ? false : Array.isArray(v) ? v.length > 0 : isDict(v) ? Object.keys(v).length > 0 : true;
/** a or b */
export const or = (a: J, b: J): J => (truthy(a) ? a : b);
/** d.get(k): dict 가 아니면 None(흐름 쪽, 모양이 달라도 계속 간다) */
export const g = (d: unknown, k: string): J => (isDict(d) && own(d, k) ? d[k] : null);
/** d.get(k): dict 가 아니면 멈춘다(줄이기 쪽, 그 원본만 shape 로 버린다) */
export const G = (d: unknown, k: string): J => {
  if (!isDict(d)) throw new TypeError(`'${Array.isArray(d) ? 'list' : typeof d}' has no get(${k})`);
  return own(d, k) ? d[k] : null;
};
/** for x in (v or []): 목록 · dict 키 · 글자. 그 밖은 멈춘다 */
export const each = (v: J): J[] => {
  if (!truthy(v)) return [];
  if (Array.isArray(v)) return v;
  if (isDict(v)) return Object.keys(v);
  if (typeof v === 'string') return Array.from(v);
  throw new TypeError(`'${typeof v}' is not iterable`);
};
/** 흐름 쪽 목록: 목록이 아니면 빈 목록 */
export const arr = (v: J): J[] => (Array.isArray(v) ? v : []);
export const cpLen = (s: string) => Array.from(s).length;
export const cpSlice = (s: string, n: number) => Array.from(s).slice(0, n).join('');
export const pyLen = (v: J): number => {
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'string') return cpLen(v);
  if (isDict(v)) return Object.keys(v).length;
  throw new TypeError(`'${typeof v}' has no len()`);
};
/** str(v) */
export const pyStr = (v: unknown): string =>
  v === null || v === undefined ? 'None' : v === true ? 'True' : v === false ? 'False' : typeof v === 'string' ? v : typeof v === 'number' ? String(v) : JSON.stringify(v);
/** int(v), 못 바꾸면 NaN */
export const pyInt = (v: unknown): number =>
  typeof v === 'boolean' ? Number(v) : typeof v === 'number' ? Math.trunc(v) : typeof v === 'string' && /^\s*[-+]?\d+\s*$/.test(v) ? parseInt(v, 10) : NaN;
/** isinstance(v, int) (bool 포함) */
export const isPyInt = (v: unknown): v is number | boolean => typeof v === 'boolean' || (typeof v === 'number' && Number.isInteger(v));
export const cmp = (a: J, b: J) => (a < b ? -1 : a > b ? 1 : 0);
/** sorted(set(xs)) */
export const sortedSet = (xs: J[]) => [...new Set(xs)].sort(cmp);
// Python 의 공백(str.isspace) · 줄 바꿈(splitlines)
export const PY_WS = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
export const PY_STRIP = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, 'g');
export const PY_LINES = /\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/;
export const pyStrip = (s: string) => s.replace(PY_STRIP, '');
/** dict 에서 그 칸만 남긴다(dict 가 아니면 빈 dict) */
export const only = (d: unknown, ...names: string[]): Dict => {
  const out: Dict = {};
  if (isDict(d)) names.forEach((k) => { if (own(d, k)) out[k] = d[k]; });
  return out;
};
/** 목록 응답의 줄: 그대로 목록이거나, 이름 붙은 칸 아래 목록 */
export const rowsOf = (body: J, ...names: string[]): J[] => {
  if (Array.isArray(body)) return body;
  if (isDict(body)) for (const n of names) if (own(body, n) && Array.isArray(body[n])) return body[n];
  return [];
};
