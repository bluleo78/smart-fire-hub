import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

/**
 * 그 키의 요청이 진행 중인 대상(작업·양식·실행) id 들 — 화면은 행·상세마다 이 목록에 있는지 본다 (WD-1904, WD-1903, WD-2020).
 * useMutation 의 isPending·variables 는 마지막 요청만 알고 그 화면이 언마운트되면 사라지므로, mutation 캐시에서 읽는다.
 * useMutationState 를 쓰지 않는 이유: 첫 렌더와 구독 사이에 끝난 요청을 놓쳐, 캐시에 다음 변화가 있을 때까지 버튼이 잠긴 채 남는다.
 * useSyncExternalStore 는 구독 직후 값을 다시 읽는다. 스냅샷은 값으로 비교되게 문자열로 만든다.
 */
export function usePendingIds(mutationKey: readonly unknown[]): number[] {
  const mutationCache = useQueryClient().getMutationCache();
  const subscribe = useCallback(
    (onChange: () => void) => mutationCache.subscribe(notifyManager.batchCalls(onChange)),
    [mutationCache],
  );
  const snapshot = useSyncExternalStore(subscribe, () =>
    mutationCache
      .findAll({ mutationKey, status: 'pending' })
      .map((mutation) => {
        // 변수는 id 자체이거나 id 를 담은 객체다 — 복제는 작업 객체, 양식 저장은 { id, data }, 삭제·실행·취소는 id
        const variables = mutation.state.variables as number | { id: number };
        return typeof variables === 'number' ? variables : variables.id;
      })
      .join(','),
  );
  return snapshot ? snapshot.split(',').map(Number) : [];
}
