import type { QueryClient } from '@tanstack/react-query';

/**
 * 캐시의 그래프를 「요청한」 시각(WD-1834). TanStack 의 dataUpdatedAt 은 받은 시각이라, 수 MB 를 받는 사이 끝난 반영이
 * 그 그래프에 담겼는지 알 수 없다. 응답에 붙이면 내용이 같아도 그래프 참조가 매번 바뀌므로 쿼리 캐시와 같은 수명으로 따로 적는다.
 */
const memory = new WeakMap<QueryClient, Map<number, number>>();

/** 받기에 성공한 요청이 출발한 시각을 적는다. 취소한 조회의 응답도 늦게 도착하므로(HTTP 는 중단되지 않는다) 되돌리지 않는다. */
export function noteGraphRequest(client: QueryClient, ontologyId: number, requestedAt: number): void {
  let requests = memory.get(client);
  if (!requests) memory.set(client, (requests = new Map()));
  requests.set(ontologyId, Math.max(requests.get(ontologyId) ?? 0, requestedAt));
}

/** 캐시의 그래프를 요청한 시각. 받은 그래프가 없으면(dataUpdatedAt 0) 0, 적힌 적이 없으면 받은 시각이다. */
export function graphRequestedAt(client: QueryClient, ontologyId: number, dataUpdatedAt: number): number {
  return dataUpdatedAt && (memory.get(client)?.get(ontologyId) ?? dataUpdatedAt);
}
