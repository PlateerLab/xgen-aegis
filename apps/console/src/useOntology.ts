import { useMemo } from 'react';
import type { ChangeSet } from './model/manage';
import { MODEL, buildOntology, type Applied } from './ontology';

export * from './ontology';

/** 지금 판의 그래프. version 이 바뀌면(새로 읽은 판) · 통제 수준 · 로컬 변경이 바뀌면 다시 만든다 */
export function useOntology(applied: Applied | null, version = 0, changes: ChangeSet[] = []) {
  return useMemo(() => buildOntology(MODEL.data, applied, changes), [applied, version, changes]); // eslint-disable-line react-hooks/exhaustive-deps
}
