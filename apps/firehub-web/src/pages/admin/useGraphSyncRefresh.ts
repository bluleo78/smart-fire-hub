import { useEffect, useRef } from 'react';

import { parseUtcDate } from '@/lib/formatters';
import type { GraphSyncStatus } from '@/types/ontology';

/** 첫 관찰에서 그래프를 받은 시각보다 앞서 끝났어도 놓쳤을 수 있다고 보는 범위. */
const RECENT_SYNC_MS = 30_000;

/**
 * 데이터셋의 lastSyncedAt 이 바뀌면(= 반영이 실제로 끝나면) 그래프를 다시 받는다(WD-1834).
 * 그래프는 수 MB 라 폴링하지 않는다. SYNCING → SYNCED 전이만 보면 폴링 사이에 시작해 끝난 반영을 놓치므로 시각을 비교한다.
 */
export function useGraphSyncRefresh({
  ontologyId,
  syncs,
  graphUpdatedAt,
  refetchGraph,
}: {
  ontologyId: number | null | undefined;
  syncs: GraphSyncStatus[] | undefined;
  /** 화면의 그래프를 받은 시각(ms) — 아직 없거나 받는 중이면 undefined */
  graphUpdatedAt: number | undefined;
  refetchGraph: () => void;
}): void {
  // 온톨로지별 datasetId → lastSyncedAt. 온톨로지를 바꾼 것을 반영으로 보지 않게 따로 기억한다.
  const seen = useRef(new Map<number, Map<number, string | null>>());

  // 콜백 참조나 그래프 시각이 바뀌어도 아래 effect 가 다시 돌지 않게 ref 로 둔다.
  const latest = useRef({ graphUpdatedAt, refetchGraph });
  useEffect(() => {
    latest.current = { graphUpdatedAt, refetchGraph };
  });

  useEffect(() => {
    if (ontologyId == null || !syncs) return;
    const before = seen.current.get(ontologyId);
    seen.current.set(ontologyId, new Map(syncs.map((s) => [s.datasetId, s.lastSyncedAt])));

    const changed = syncs.some((s) => {
      if (s.lastSyncedAt === null) return false;
      if (before) return before.get(s.datasetId) !== s.lastSyncedAt;
      // 첫 관찰: 그래프를 읽은 뒤에 끝난 반영이 있으면 받는다. 상태 조회가 늦게 성공해도 놓치지 않게 그래프를 받은 시각과 견준다.
      // 서버와 시계가 어긋날 수 있어 조금 앞선 것까지 받는다.
      const base = latest.current.graphUpdatedAt ?? Date.now();
      return parseUtcDate(s.lastSyncedAt).getTime() >= base - RECENT_SYNC_MS;
    });
    if (changed) latest.current.refetchGraph();
  }, [ontologyId, syncs]);
}
