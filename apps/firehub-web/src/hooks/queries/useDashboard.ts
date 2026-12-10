import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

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
  });
}

/**
 * 무한 쿼리 페이지들을 한 목록으로 평탄화하되 `${eventType}-${id}` 키가 같은 항목은 첫 등장만 남긴다.
 * 서버가 오프셋 페이징이라 페이지 사이에 새 활동이 생기면 경계 항목이 다음 페이지에 다시 오고,
 * 그대로 그리면 같은 항목이 두 번 보이며 React 중복 key 경고가 난다 (WD-1312).
 */
export function flattenActivityPages(pages: ActivityFeedResponse[]): ActivityItem[] {
  const seen = new Set<string>();
  const result: ActivityItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      const key = `${item.eventType}-${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

/**
 * 불러온 페이지들 사이에 목록이 바뀐 것(드리프트)인지 판정한다 (WD-1312/WD-1391).
 * totalCount 가 다르거나, 양쪽 다 listVersion 이 있는데 서로 다르면 드리프트다.
 * 하나라도 listVersion 이 없거나 null 이면(api 가 아직 안 올라간 혼합 배포) totalCount 로만 판정한다.
 * 페이지가 1개뿐이면 자기 자신과만 비교하므로 false.
 */
export function hasActivityFeedDrift(pages: ActivityFeedResponse[]): boolean {
  const first = pages[0];
  const firstVersion = first.listVersion;
  return pages.some(
    (p) =>
      p.totalCount !== first.totalCount ||
      (firstVersion != null && p.listVersion != null && p.listVersion !== firstVersion),
  );
}
