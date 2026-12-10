import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { dashboardApi } from '../../api/dashboard';
import type { ActivityFeedParams, ActivityFeedResponse, ActivityItem } from '../../types/dashboard';

export function useDashboardStats() {
  return useQuery({
    queryKey: ['dashboard', 'stats'],
    queryFn: () => dashboardApi.getStats().then(r => r.data),
  });
}

export function useSystemHealth() {
  return useQuery({
    queryKey: ['dashboard', 'health'],
    queryFn: () => dashboardApi.getHealth().then(r => r.data),
    refetchInterval: 60_000,
  });
}

export function useAttentionItems() {
  return useQuery({
    queryKey: ['dashboard', 'attention'],
    queryFn: () => dashboardApi.getAttention().then(r => r.data),
    refetchInterval: 60_000,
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
    queryKey: ['dashboard', 'activity', { type: params.type, severity: params.severity, size }],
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
