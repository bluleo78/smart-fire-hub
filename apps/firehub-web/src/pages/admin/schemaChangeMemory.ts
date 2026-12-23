import type { QueryClient } from '@tanstack/react-query';

/** 온톨로지 스키마의 마지막으로 본 버전과, 그 버전이 바뀐 것을 안 시각(처음 본 버전이면 0). */
type SchemaChange = { version: number; changedAt: number };

/**
 * 스키마가 바뀐 시각을 쿼리 캐시와 같은 수명으로 기억한다(WD-1741, graphDenialMemory 와 같은 방식). 컴포넌트 상태에 두면 다른
 * 온톨로지에 다녀오거나 화면을 떠났다 돌아올 때 사라져, 편집 직후에 받은 옛 그래프를 최신으로 믿게 된다.
 */
let memory = new WeakMap<QueryClient, Map<number, SchemaChange>>();

/** 지금 본 버전을 적고, 앞서 본 버전과 달라졌으면 true. 처음 본 온톨로지는 바뀐 것이 아니다. */
export function noteSchemaVersion(client: QueryClient, ontologyId: number, version: number): boolean {
  let changes = memory.get(client);
  if (!changes) memory.set(client, (changes = new Map()));
  const prev = changes.get(ontologyId);
  if (prev?.version === version) return false;
  changes.set(ontologyId, { version, changedAt: prev ? Date.now() : 0 });
  return prev !== undefined;
}

/** 스키마가 마지막으로 바뀐 것을 안 시각. 바뀐 적이 없으면 0. */
export function schemaChangedAt(client: QueryClient, ontologyId: number): number {
  return memory.get(client)?.get(ontologyId)?.changedAt ?? 0;
}

/** 기억을 모두 비운다 — E2E 앱 이어 쓰기(resetAppStateForE2E)는 같은 QueryClient 를 계속 써서 WeakMap 만으로는 지워지지 않는다. */
export function resetSchemaChangeMemoryForTest(): void {
  memory = new WeakMap();
}
