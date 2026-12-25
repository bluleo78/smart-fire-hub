/**
 * 대시보드/홈 도메인 모킹 데이터 팩토리
 * src/types/dashboard.ts 타입 기반으로 테스트용 활동 피드 객체를 생성한다.
 * overrides 파라미터로 특정 필드만 덮어쓸 수 있다.
 */

import type { ActivityFeedResponse, ActivityItem, DashboardStatsResponse, SystemHealthResponse } from '@/types/dashboard';

/** 활동 피드 항목 생성 */
export function createActivityItem(overrides?: Partial<ActivityItem>): ActivityItem {
  return {
    id: 1,
    eventType: 'DATASET_CREATED',
    title: '데이터셋 생성 항목',
    description: 'desc',
    severity: 'INFO',
    entityType: 'DATASET',
    entityId: 1,
    occurredAt: '2026-05-15T10:00:00',
    isResolved: true,
    ...overrides,
  };
}

/**
 * 활동 피드 응답 생성 — totalCount 는 items 길이로 맞춘다.
 * listVersion 은 고정 상수 'v1' (WD-1391) — 호출마다 다른 값을 주면 모든 홈 spec 이 다시 불러오기를 일으킨다.
 */
export function createActivityFeedResponse(
  items: ActivityItem[] = [createActivityItem()],
  overrides?: Partial<ActivityFeedResponse>,
): ActivityFeedResponse {
  return { items, totalCount: items.length, hasMore: false, listVersion: 'v1', ...overrides };
}

/** 홈 대시보드 통계 응답 — E2E setupHomeMocks 와 vitest MSW 기본 핸들러가 같은 본문을 쓴다. */
export function createDashboardStats(overrides?: Partial<DashboardStatsResponse>): DashboardStatsResponse {
  return {
    totalDatasets: 10,
    sourceDatasets: 6,
    derivedDatasets: 4,
    totalPipelines: 5,
    activePipelines: 3,
    recentImports: [],
    recentExecutions: [],
    ...overrides,
  };
}

/** 홈 대시보드 헬스 응답 — 파이프라인·데이터셋 상태 요약과 추이. */
export function createDashboardHealth(overrides?: Partial<SystemHealthResponse>): SystemHealthResponse {
  return {
    pipelineHealth: { total: 5, healthy: 3, failing: 1, running: 0, disabled: 1, trend: [1, 3, 2, 4, 1, 2, 3] },
    datasetHealth: { total: 10, fresh: 8, stale: 1, empty: 1, trend: [2, 1, 3, 2, 4, 1, 2] },
    ...overrides,
  };
}
