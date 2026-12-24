import { useMemo } from 'react';

import { useColumnStats } from '@/hooks/queries/useDatasets';
import type { ColumnStatsResponse } from '@/types/dataset';

export function useColumnStatsMap(
  datasetId: number,
  enabled = true
): Map<string, ColumnStatsResponse> {
  const { data: columnStats } = useColumnStats(datasetId, enabled);

  return useMemo(() => {
    const map = new Map<string, ColumnStatsResponse>();
    // 꺼진 조회도 캐시의 옛 응답은 data 로 돌려주므로, 0건이 된 뒤 옛 통계가 보이지 않게 켜졌을 때만 채운다 (WD-1852)
    if (enabled && columnStats) {
      for (const s of columnStats) {
        map.set(s.columnName, s);
      }
    }
    return map;
  }, [columnStats, enabled]);
}
