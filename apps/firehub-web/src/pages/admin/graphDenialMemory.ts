import type { QueryClient } from '@tanstack/react-query';

/** 그래프 읽기 거절 한 건(WD-1700) — 거절됐을 때 캐시에 있던 데이터의 시각과, 열람 제한 안내를 보일지. */
export type GraphDenial = { dataUpdatedAt: number; restricted: boolean };

/**
 * 거절 기억의 수명을 쿼리 캐시에 맞춘다(WD-1700). TanStack 은 조회가 실패해도 옛 데이터를 남기고 error 에는 마지막 것만 담으므로,
 * 컴포넌트 상태에 적으면 「403 → 500」 뒤 화면을 떠났다 돌아올 때 캐시의 그래프가 다시 보인다. QueryClient 를 키로 둔 WeakMap 이라
 * 클라이언트가 버려지면 함께 사라지고, 조회가 성공해 dataUpdatedAt 이 바뀌면 그 기록은 더 맞지 않는다.
 */
const memory = new WeakMap<QueryClient, Map<number, GraphDenial>>();

/** 온톨로지의 거절을 적는다. 같은 값을 다시 적어도 결과가 같아 렌더 중에 불러도 된다. */
export function rememberGraphDenial(client: QueryClient, ontologyId: number, denial: GraphDenial): void {
  let denials = memory.get(client);
  if (!denials) memory.set(client, (denials = new Map()));
  denials.set(ontologyId, denial);
}

/** 지금 캐시의 데이터(dataUpdatedAt)에 대한 거절 기록. 그 뒤 조회가 성공했으면 undefined. */
export function recallGraphDenial(
  client: QueryClient,
  ontologyId: number,
  dataUpdatedAt: number,
): GraphDenial | undefined {
  const denial = memory.get(client)?.get(ontologyId);
  return denial?.dataUpdatedAt === dataUpdatedAt ? denial : undefined;
}
