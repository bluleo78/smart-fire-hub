import {
  type DefaultOptions,
  type FetchQueryOptions,
  onlineManager,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';

import { shouldRetryQuery } from './query-retry';

/**
 * 앱(main.tsx)과 시험용 클라이언트(test/renderScreen.tsx)가 함께 쓰는 TanStack Query 기본값.
 * 한 곳에 두어, 시험이 앱과 다른 동작을 검증해 결함을 놓치지 않게 한다 (WD-1901).
 */
export const APP_QUERY_DEFAULTS: DefaultOptions = {
  queries: {
    // 재시도 판정과 그 까닭은 lib/query-retry.ts
    retry: shouldRetryQuery,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  },
  mutations: {
    // 기본값(online)이면 오프라인에서 누른 저장·삭제가 안내 없이 멈췄다가, 그만둔 뒤에도 연결되면 뒤늦게 나간다
    // (WD-1803·WD-1816·WD-1882·WD-1901). 바로 시도해 실패시켜 화면이 알리고 사용자가 다시 정하게 한다.
    // 뒤늦게 보내도 되는 mutation 만 그 훅에서 'online' 으로 되돌린다.
    networkMode: 'always',
  },
};

/**
 * 저장이 기다리는 조회는 이 함수로 읽는다 (WD-1901). 그냥 fetchQuery 를 쓰면 오프라인에서 조회가 멈춰(paused)
 * 저장이 안내 없이 기다리다가, 연결되면 뒤늦게 실행된다.
 * - 오프라인이면 조회하지 않고 바로 거부한다.
 * - 기다리는 중에 끊겨도 바로 거부한다. 같은 키로 이미 진행 중인 조회(useQuery)에 합류하면 그 조회의 설정을 따라
 *   연결을 기다리므로, 조회 옵션만으로는 막을 수 없어 연결 상태를 직접 지켜본다.
 * 버려진 조회는 뒤늦게 끝나도 캐시만 채우며, race 가 그 실패까지 받아 처리되지 않은 거부가 남지 않는다.
 */
export async function fetchQueryForSave<T, TKey extends QueryKey = QueryKey>(
  client: QueryClient,
  options: FetchQueryOptions<T, Error, T, TKey>,
): Promise<T> {
  const offlineError = () => new Error('오프라인 상태라 저장에 필요한 값을 읽을 수 없습니다.');
  if (!onlineManager.isOnline()) throw offlineError();
  let unsubscribe = () => {};
  const disconnected = new Promise<never>((_, reject) => {
    unsubscribe = onlineManager.subscribe((online) => {
      if (!online) reject(offlineError());
    });
  });
  try {
    return await Promise.race([client.fetchQuery(options), disconnected]);
  } finally {
    unsubscribe();
  }
}
