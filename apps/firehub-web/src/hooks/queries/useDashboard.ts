import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { dashboardApi } from '../../api/dashboard';
import type {
  ActivityFeedParams,
  ActivityFeedResponse,
  ActivityItem,
  SystemHealthResponse,
} from '../../types/dashboard';
import { DATASET_LIST_KEY } from './useDatasets';

/** 홈 통계(최근 임포트·실행) 쿼리 키 — 무효화하는 곳(건강 총계 동기화)과 같은 키를 쓰게 내보낸다 (WD-1564) */
export const DASHBOARD_STATS_KEY = ['dashboard', 'stats'] as const;
/** 활동 피드 쿼리 키 접두 — 필터·크기 조건이 뒤에 붙으므로 무효화는 이 접두로 한다 (WD-1564) */
export const DASHBOARD_ACTIVITY_KEY = ['dashboard', 'activity'] as const;
/**
 * 홈 화면 조회들의 폴링 주기(건강·주의 항목·대시보드 목록) — 한 화면의 수치가 같은 박자로 갱신되게 한곳에 둔다 (WD-1599)
 */
export const HOME_POLL_MS = 60_000;

export function useDashboardStats() {
  return useQuery({
    queryKey: DASHBOARD_STATS_KEY,
    queryFn: () => dashboardApi.getStats().then(r => r.data),
  });
}

export function useSystemHealth() {
  return useQuery({
    queryKey: ['dashboard', 'health'],
    queryFn: () => dashboardApi.getHealth().then(r => r.data),
    refetchInterval: HOME_POLL_MS,
  });
}

/**
 * 시스템 건강 총계(데이터셋·파이프라인)가 바뀌면 같은 홈 화면의 연관 조회를 함께 무효화한다 (WD-1564).
 *
 * - 왜: 건강 조회만 60초 폴링이라, 그사이 데이터셋이 생기거나 지워지면 건강 카드만 새 수치를 보이고
 *   최근 데이터셋 목록·활동 피드·통계는 옛 값으로 남아 한 화면에서 수치가 어긋난다.
 * - 건강 총계를 목록 총계와 직접 비교하지 않는다(정의가 달라 무한 재조회 위험) — 건강 응답의 직전 값과만 비교한다.
 * - 첫 응답에서는 무효화하지 않는다(ref 가 비어 있음). 총계가 같으면 요청 0 — 조회 실패로 이전 data 가
 *   유지되는 동안에도 값이 같아 무효화되지 않는다.
 */
export function useRefreshHomeOnHealthChange(health: SystemHealthResponse | undefined): void {
  const queryClient = useQueryClient();
  const previousTotals = useRef<{ datasets: number; pipelines: number } | null>(null);

  useEffect(() => {
    if (!health) return;
    const totals = {
      datasets: health.datasetHealth.total,
      pipelines: health.pipelineHealth.total,
    };
    const previous = previousTotals.current;
    previousTotals.current = totals;
    if (!previous) return;
    const datasetsChanged = previous.datasets !== totals.datasets;
    const pipelinesChanged = previous.pipelines !== totals.pipelines;
    if (!datasetsChanged && !pipelinesChanged) return;
    // cancelRefetch: false — 홈에 다시 들어와 마운트 조회가 이미 진행 중이면 그 요청을 끊고 다시 보내지 않고 그대로 쓴다
    // (캐시된 옛 건강 응답 뒤에 새 응답이 오면 같은 순간 마운트 조회와 겹쳐 같은 요청이 두 번 나가던 것을 막는다)
    const options = { cancelRefetch: false };
    // 데이터셋 목록은 데이터셋 총계가 바뀔 때만 — 파이프라인만 바뀌었으면 데이터셋 수치는 그대로다
    if (datasetsChanged) void queryClient.invalidateQueries({ queryKey: DATASET_LIST_KEY }, options);
    // 활동 피드·통계(최근 임포트·실행)는 데이터셋·파이프라인 어느 쪽 변화도 담으므로 함께 다시 불러온다
    void queryClient.invalidateQueries({ queryKey: DASHBOARD_ACTIVITY_KEY }, options);
    void queryClient.invalidateQueries({ queryKey: DASHBOARD_STATS_KEY }, options);
  }, [health, queryClient]);
}

export function useAttentionItems() {
  return useQuery({
    queryKey: ['dashboard', 'attention'],
    queryFn: () => dashboardApi.getAttention().then(r => r.data),
    refetchInterval: HOME_POLL_MS,
  });
}

/**
 * 활동 피드 무한 스크롤 훅 (이슈 #226)
 *
 * - 기존 `useQuery` + `setActivityParams(size+=20)` 방식은 새 queryKey로 fetch가
 *   발생할 때마다 리스트가 재마운트/스크롤 리셋되어 사용자가 다시 끝까지 스크롤해야 했음.
 * - `useInfiniteQuery`로 page-by-page 누적 fetch하고, HomePage에서 모든 페이지의
 *   `items`를 평탄화하여 렌더하면 스크롤 위치가 자연스럽게 보존된다.
 * - `getNextPageParam`은 서버 `hasMore` 플래그로 다음 페이지 존재 여부를 판단한다.
 *
 * @param params - type/severity/size (page는 내부 관리)
 */
export function useActivityFeed(params: Omit<ActivityFeedParams, 'page'>) {
  const size = params.size ?? 20;
  return useInfiniteQuery({
    queryKey: [...DASHBOARD_ACTIVITY_KEY, { type: params.type, severity: params.severity, size }],
    queryFn: ({ pageParam }) =>
      dashboardApi
        .getActivity({ ...params, page: pageParam, size })
        .then(r => r.data),
    initialPageParam: 0,
    getNextPageParam: (lastPage: ActivityFeedResponse, allPages) =>
      lastPage.hasMore ? allPages.length : undefined,
    // 필터를 바꿔 새 조건을 처음 불러오는 동안 이전 조건의 목록을 placeholder 로 남긴다 — Skeleton 으로 갈아 끼우며
    // 행을 통째로 다시 마운트하던 비용을 없앤다. 호출처는 isPlaceholderData 로 이 상태를 구분해야 한다 (WD-1392)
    placeholderData: keepPreviousData,
  });
}

/**
 * 활동 항목을 구분하는 키 — 대상 종류(entityType)와 id. eventType 은 쓰지 않는다: 파이프라인 항목은 실행 상태에 따라
 * eventType 이 바뀌어(PIPELINE_RUNNING → PIPELINE_COMPLETED) 같은 실행이 페이지마다 다른 키가 되기 때문이다.
 * 파이프라인 id 는 실행 id, 데이터셋 id 는 감사 로그 id 라 entityType 으로 나누면 서로 겹치지 않는다 (WD-1312 리뷰 후속).
 */
export function activityItemKey(item: ActivityItem): string {
  return `${item.entityType}-${item.id}`;
}

/**
 * 무한 쿼리 페이지들을 한 목록으로 평탄화하되 키(activityItemKey)가 같은 항목은 첫 등장만 남긴다.
 * 서버가 오프셋 페이징이라 페이지 사이에 새 활동이 생기면 경계 항목이 다음 페이지에 다시 오고,
 * 그대로 그리면 같은 항목이 두 번 보이며 React 중복 key 경고가 난다 (WD-1312).
 */
export function flattenActivityPages(pages: ActivityFeedResponse[]): ActivityItem[] {
  const seen = new Set<string>();
  const result: ActivityItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      const key = activityItemKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

/**
 * 불러온 페이지들 사이에 목록이 바뀌었는지(드리프트) 본다 (WD-1312/WD-1391).
 * - 페이지마다 totalCount 가 다르다 — 그사이 항목이 늘거나 줄었다.
 * - 양쪽 다 listVersion 이 있는데 서로 다르다 — 총 건수가 같고 경계 겹침도 없는 변화(앞쪽 추가 + 받은 쪽 안 삭제)도
 *   잡는다(WD-1391). 하나라도 listVersion 이 없거나 null 이면(api 가 아직 안 올라간 혼합 배포) 이 판정은 건너뛴다.
 * - 총 건수는 같아도 같은 항목(activityItemKey)이 두 페이지에 걸쳐 나온다 — 앞쪽에 추가·뒤쪽에 삭제가 함께 일어나
 *   오프셋이 밀린 경우로, 겹친 만큼 다른 항목이 빠져 있으므로 다시 불러와야 한다(WD-1312 리뷰 후속).
 * 페이지가 없거나 1개뿐이면 비교할 대상이 없어 false.
 */
export function hasActivityFeedDrift(pages: ActivityFeedResponse[]): boolean {
  if (pages.length === 0) return false;
  const first = pages[0];
  const firstVersion = first.listVersion;
  const changed = pages.some(
    (p) =>
      p.totalCount !== first.totalCount ||
      (firstVersion != null && p.listVersion != null && p.listVersion !== firstVersion),
  );
  if (changed) return true;
  const keys = pages.flatMap((p) => p.items.map(activityItemKey));
  return new Set(keys).size !== keys.length;
}
