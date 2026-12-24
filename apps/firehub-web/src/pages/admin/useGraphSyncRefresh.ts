import { useEffect, useEffectEvent, useRef } from 'react';

import { parseUtcDate } from '@/lib/formatters';
import type { GraphSyncStatus } from '@/types/ontology';

/** 서버와 시계가 어긋날 수 있어, 반영이 lastSyncedAt 보다 이만큼 늦게 끝났을 수 있다고 본다(첫 관찰에서만 쓴다). */
const CLOCK_MARGIN_MS = 30_000;

/**
 * 데이터셋의 lastSyncedAt 이 바뀌면(= 반영이 실제로 끝나면) 그래프를 다시 받는다(WD-1834).
 * 그래프는 수 MB 라 폴링하지 않는다. SYNCING → SYNCED 전이만 보면 폴링 사이에 시작해 끝난 반영을 놓치므로 시각을 비교한다.
 *
 * 화면의 그래프를 요청한 시각이 반영보다 앞서면 다시 받는다. 받는 중이면 버리지 않고 끝난 뒤에 견준다 — 반영이 잇달아 끝날
 * 때마다 버리면 그래프가 끝내 오지 않고, HTTP 요청은 중단되지 않아 서버의 큰 조회만 겹친다.
 * 실패하면 요청한 시각이 그대로라, 다음에 상태를 물을 때(syncsUpdatedAt) 다시 받는다.
 */
export function useGraphSyncRefresh({
  ontologyId,
  syncs,
  syncsUpdatedAt,
  graphUpdatedAt,
  graphRequestedAt,
  graphFetching,
  canRetry,
  refetchGraph,
}: {
  ontologyId: number | null | undefined;
  /** 지금 화면의 반영 상태 — undefined 면 쉰다 */
  syncs: GraphSyncStatus[] | undefined;
  /** 상태를 받은 시각 — 내용이 같으면 syncs 참조가 그대로라, 다시 물었다는 것을 이 값으로 안다 */
  syncsUpdatedAt: number;
  /** 화면의 그래프를 받은 시각(ms) — 없으면 0 */
  graphUpdatedAt: number;
  /** 화면의 그래프를 요청한 시각(ms) — 없으면 0 */
  graphRequestedAt: number;
  graphFetching: boolean;
  /** 실패한 받기를 상태를 물을 때마다 되풀이해도 되는가 */
  canRetry: boolean;
  /** 그래프를 받는다. 진행 중인 요청이 있으면 합류해야 한다. */
  refetchGraph: () => void;
}): void {
  // 온톨로지별 datasetId → lastSyncedAt. 온톨로지를 바꾼 것을 반영으로 보지 않게 따로 기억한다.
  const seen = useRef(new Map<number, Map<number, string | null>>());
  // 온톨로지별 마지막 반영이 끝난 시각(이 브라우저의 시계).
  const syncedAt = useRef(new Map<number, number>());

  const refetchIfBehind = useEffectEvent(() => {
    if (ontologyId == null || !syncs || graphFetching) return;
    if ((syncedAt.current.get(ontologyId) ?? 0) > graphRequestedAt) refetchGraph();
  });

  const onSyncs = useEffectEvent(() => {
    if (ontologyId == null || !syncs) return;
    const before = seen.current.get(ontologyId);
    seen.current.set(ontologyId, new Map(syncs.map((s) => [s.datasetId, s.lastSyncedAt])));

    const synced = syncs.filter((s) => s.lastSyncedAt !== null && before?.get(s.datasetId) !== s.lastSyncedAt);
    if (synced.length > 0) {
      // 바뀐 것을 보았으면 방금 끝난 것이다. 첫 관찰은 견줄 상태가 없어 서버가 적은 시각을 쓴다.
      const latest = Math.max(...synced.map((s) => parseUtcDate(s.lastSyncedAt as string).getTime()));
      syncedAt.current.set(ontologyId, before ? Date.now() : Math.min(Date.now(), latest + CLOCK_MARGIN_MS));
    }
    if ((before && synced.length > 0) || canRetry) refetchIfBehind();
  });

  // 그래프가 새로 왔다 — 받는 사이 끝난 반영이 있으면 이어서 한 번 더 받는다.
  useEffect(() => {
    if (graphUpdatedAt > 0) refetchIfBehind();
  }, [graphUpdatedAt]);

  useEffect(() => onSyncs(), [ontologyId, syncs, syncsUpdatedAt]);
}
