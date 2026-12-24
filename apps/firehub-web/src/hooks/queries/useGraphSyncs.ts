// 표 데이터 변경이 그래프에 반영되는 상태를 조회·다시 시도하는 훅(WD-1834).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ontologyApi } from '@/api/ontology';
import { handleApiError, isRetryableLoadError } from '@/lib/api-error';
import type { GraphSyncStatus } from '@/types/ontology';

/** 반영 중인 것이 있을 때의 폴링 주기. */
const GRAPH_SYNC_ACTIVE_POLL_MS = 3_000;
/** 평소 폴링 주기 — 서버가 변경을 10초 이상 묶었다 돌리므로 짧은 반영도 이 주기에 보인다. */
const GRAPH_SYNC_IDLE_POLL_MS = 10_000;

export const graphSyncsKey = (ontologyId: number | null) => ['ontology', 'graph-syncs', ontologyId] as const;

/**
 * 온톨로지의 반영 상태 목록. 탭이 숨으면 폴링은 멈춘다(TanStack 기본).
 * 403·404 처럼 다시 해도 같은 오류는 null(볼 수 있는 상태가 없음)로 둔다 — 오류로 두면 옛 상태가 캐시에 남아,
 * 뒤이은 일시 오류 때 감춘 배너가 되살아난다.
 */
export function useGraphSyncs(ontologyId: number | null | undefined, options: { enabled: boolean }) {
  return useQuery({
    queryKey: graphSyncsKey(ontologyId ?? null),
    queryFn: async (): Promise<GraphSyncStatus[] | null> => {
      try {
        return (await ontologyApi.listGraphSyncs(ontologyId as number)).data;
      } catch (error) {
        if (isRetryableLoadError(error)) throw error;
        return null;
      }
    },
    enabled: options.enabled && ontologyId != null,
    // 상태는 늘 바뀔 수 있어 화면에 들어오거나(staleTime 0) 창으로 돌아올 때마다 다시 묻는다.
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) => {
      // 볼 수 없는 상태(null)면 멈추고, 일시 오류면 마지막 상태를 둔 채 계속 묻는다.
      const { data } = query.state;
      if (data === null) return false;
      return data?.some((s) => s.state === 'SYNCING') ? GRAPH_SYNC_ACTIVE_POLL_MS : GRAPH_SYNC_IDLE_POLL_MS;
    },
  });
}

/**
 * 실패한 데이터셋들의 반영을 한꺼번에 다시 돌린다. 변수는 datasetId 목록이다.
 * retrying 은 지금 온톨로지에 보낸 요청이 나가 있는 중인지다 — isPending 은 온톨로지를 바꿔도 앞의 요청 때문에 참이다.
 */
export function useRetryGraphSyncs(ontologyId: number | null | undefined) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    // 일부가 실패해도 성공한 것은 화면에 반영해야 하므로 모두 끝까지 기다린다.
    mutationFn: (datasetIds: number[]) =>
      Promise.allSettled(datasetIds.map((id) => ontologyApi.retryGraphSync(id).then((r) => r.data))),
    // 요청 중에 온톨로지를 바꿔도 보낸 쪽의 캐시를 고치도록 잡아 둔다.
    onMutate: () => ({ ontologyId }),
    onSuccess: async (results, _datasetIds, context) => {
      const key = graphSyncsKey(context.ontologyId ?? null);
      const updated = new Map(
        results.flatMap((r) => (r.status === 'fulfilled' ? [[r.value.datasetId, r.value] as const] : [])),
      );
      // 먼저 출발한 조회가 남아 있으면 옛 상태가 방금 넣은 값을 되돌릴 수 있어 취소한 뒤 덮어쓴다.
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<GraphSyncStatus[] | null>(key, (old) => old?.map((s) => updated.get(s.datasetId) ?? s));
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) handleApiError(failed.reason, '그래프 반영을 다시 시도하지 못했습니다.');
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  return { ...mutation, retrying: mutation.isPending && mutation.context?.ontologyId === ontologyId };
}
