import { useState } from 'react';

/**
 * 조회 중에 먼저 풀리는 상태(멈춤·다음 쪽 실패)를 그 조회가 끝날 때까지 붙들어 둔다 (WD-1908 리뷰 후속).
 * 왜: 연결되면 isPaused 가, 전체를 다시 읽으면 isFetchNextPageError 가 응답보다 먼저 풀려 화면이 잠깐 다른 상태로 바뀐다.
 * @param now 지금 그 상태인지
 * @param settled 도는 조회가 없는지(fetchStatus 가 idle) — 끝나면 now 만 본다
 * @param key 조회 키 — 바뀌면 다른 조회이므로 붙들던 것을 버린다
 */
export function useHeldWhileFetching(now: boolean, settled: boolean, key: string): boolean {
  const [heldKey, setHeldKey] = useState<string | null>(null);
  const nextKey = now || (!settled && heldKey === key) ? key : null;
  // 렌더 중에 맞춘다(React 권장 파생 방식) — effect 로 미루면 한 번은 틀린 화면이 그려진다
  if (heldKey !== nextKey) setHeldKey(nextKey);
  return nextKey !== null;
}
