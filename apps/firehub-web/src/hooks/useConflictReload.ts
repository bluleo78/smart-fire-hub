import { type Query, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useCloseGeneration } from './useCloseGeneration';
import { useIsMounted } from './useIsMounted';

/** 임시 조회 키를 호출마다 다르게 만드는 번호 — 진행 중인 앞선 다시 불러오기에 합쳐지지 않게 한다 */
let reloadSequence = 0;

/** 한 번의 다시 불러오기에서 읽는 최대 횟수 — 더 새 조회가 계속 끼어들어도 창이 끝없이 잠기지 않게 한다 */
const MAX_READS = 3;

/** 부른 때의 실제 쿼리 상태를 기준으로 잡고, 그 뒤에 더 새 조회·값이 생겼는지 알려 주는 함수를 돌려준다 */
function watchNewer(findQuery: () => Query | undefined): () => boolean {
  const before = findQuery();
  const promiseBefore = before?.promise;
  const updatesBefore = before?.state.dataUpdateCount ?? 0;
  const invalidatedBefore = before?.state.isInvalidated ?? false;
  // promise 는 조회를 새로 시작할 때만 바뀌어, 조회 전부터 돌던 것(취소만 한다)과 그 뒤 시작한 것이 갈린다.
  // 조회 없이 무효화·직접 쓰기만 된 경우는 isInvalidated·dataUpdateCount 로 잡는다
  return () => {
    const query = findQuery();
    if (!query) return false;
    return (
      query.promise !== promiseBefore ||
      query.state.dataUpdateCount !== updatesBefore ||
      (!invalidatedBefore && query.state.isInvalidated)
    );
  };
}

/**
 * 편집 충돌 창 「다시 불러오기」 공용 훅 (WD-1740).
 *
 * 무엇을: 조회 중 창을 닫았는지(화면을 떠나 언마운트된 것도 닫힘으로 본다, WD-1746) 판정하고(capture), 최신 값을 받아 창이 그대로일 때만 캐시에 쓴다(fetchLatest).
 * 왜: 조회가 도는 동안 사용자가 창을 닫고 계속 입력하거나 다시 저장해 새 충돌 창을 열 수 있다. 늦게 온 응답·실패가
 *   입력값·캐시·새 창을 건드리면 안 된다. fetchQuery·refetch·invalidateQueries 는 응답이 오는 즉시 캐시를 바꿔
 *   폼이 따라 바뀌므로 실제 키와 겹치지 않는 임시 키로 조회하고 닫힘을 확인한 뒤에 실제 키에 쓴다.
 *   임시 키를 거치는 까닭은 QueryClient 의 기본 재시도(shouldRetryQuery)를 그대로 받기 위해서다.
 */
export function useConflictReload(open: boolean): {
  /** 「다시 불러오기」를 누른 때를 잡는다. isDismissed() 는 그 뒤 창이 닫힌 적이 있거나 언마운트됐으면 true */
  capture: () => { isDismissed: () => boolean };
  /** 최신 값을 (기본 재시도로) 받아 캐시에 쓰고 돌려준다. 읽는 사이 더 새 조회가 있었으면 그것까지 다시 읽는다. 그사이 창이 닫혔으면 캐시를 쓰지 않고(실패도 삼키고) undefined */
  fetchLatest: <T>(queryKey: QueryKey, queryFn: () => Promise<T>) => Promise<T | undefined>;
} {
  const queryClient = useQueryClient();
  const { capture: captureGeneration } = useCloseGeneration(open);

  const isMounted = useIsMounted();

  const capture = useCallback(() => {
    const { isStale } = captureGeneration();
    // 언마운트는 open 이 false 로 바뀌지 않아 세대가 오르지 않으므로 따로 본다(WD-1746)
    return { isDismissed: () => !isMounted() || isStale() };
  }, [captureGeneration, isMounted]);

  const fetchLatest = useCallback(
    async <T,>(queryKey: QueryKey, queryFn: () => Promise<T>): Promise<T | undefined> => {
      const { isDismissed } = capture();
      const findQuery = () => queryClient.getQueryCache().find({ queryKey, exact: true });
      for (let read = 1; ; read += 1) {
        const hasNewer = watchNewer(findQuery);
        let latest: T;
        try {
          reloadSequence += 1;
          // 닫혀도 요청이 끝날 때까지 기다린다 — 버튼 잠금이 유지돼 요청이 겹치지 않는다(WD-678)
          latest = await queryClient.fetchQuery({
            queryKey: ['conflict-reload', reloadSequence, ...queryKey],
            queryFn: () => queryFn(),
            staleTime: 0,
            gcTime: 0,
          });
        } catch (error) {
          // 닫은 뒤의 실패는 알릴 곳이 없으므로 삼킨다(토스트·목록 이동 방지)
          if (isDismissed()) return undefined;
          throw error;
        }
        if (isDismissed()) {
          // 떠난 화면에는 지킬 입력이 없다 — 옛 값임을 아는 캐시를 낡은 것으로 표시해 다음에 열 때 다시 받게 한다.
          // 그사이 다시 열어 고치는 중일 수 있으므로 지금 바로 조회하지는 않는다(refetchType none, WD-1746)
          if (!isMounted()) void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
          return undefined;
        }
        // 취소가 상태를 되돌리므로 판정은 취소 전에 한다
        const newerBeforeCancel = hasNewer();
        // 진행 중이던 옛 조회가 뒤늦게 끝나 새 값을 덮지 않게 먼저 취소한다
        await queryClient.cancelQueries({ queryKey, exact: true });
        if (isDismissed()) return undefined;
        // 읽는 사이 더 새 조회가 있었으면 받은 값이 낡았을 수 있어 창을 연 채 다시 읽는다. 값을 돌려준 뒤 재조회하면
        // 창이 닫힌 다음 새로 친 입력을 늦은 응답이 덮는다(WD-1740 리뷰 후속).
        const newer = newerBeforeCancel || hasNewer();
        if (newer && read < MAX_READS) continue;
        queryClient.setQueryData<T>(queryKey, latest);
        // 횟수를 다 썼으면 받은 값으로 끝내되 낡음 표시만 남긴다(바로 재조회하지 않는다) — 다음 저장이 낡은 기준이면 서버가 다시 충돌로 알린다
        if (newer) void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
        return latest;
      }
    },
    [capture, isMounted, queryClient],
  );

  return { capture, fetchLatest };
}
