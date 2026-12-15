/**
 * 홈 수치 동기화 (WD-1564) — 시스템 건강 조회(60초 폴링)가 바뀐 총계를 받으면 같은 화면의
 * 최근 데이터셋 「총 N개」·활동 피드·통계도 함께 다시 불러와 어긋남이 없어야 한다.
 * 판정(「테스트 종류 판정」WD-1429): 캐시 갱신 → vitest.
 */
import type { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { authHandlers, shellHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import { createDashboardHealth, createDashboardStats } from '../../e2e/factories/dashboard.factory';
import { createDatasets } from '../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../e2e/fixtures/api-mock';
import HomePage from './HomePage';

const API = '/api/v1';

/** 가변 총계로 건강·데이터셋 목록을 응답하는 핸들러와 요청 수 계수기를 만든다. */
function setup(initial: number) {
  const state = { count: initial, pipelines: 0, datasetRequests: 0, activityRequests: 0, statsRequests: 0 };
  const handlers = [
    http.get(`${API}/dashboard/health`, () => {
      const health = createDashboardHealth();
      health.datasetHealth.total = state.count;
      health.pipelineHealth.total = state.pipelines;
      return HttpResponse.json(health);
    }),
    http.get(`${API}/datasets`, () => {
      state.datasetRequests += 1;
      return HttpResponse.json(
        createPageResponse(createDatasets(state.count).slice(0, 5), { size: 5, totalElements: state.count }),
      );
    }),
    http.get(`${API}/dashboard/activity`, () => {
      state.activityRequests += 1;
      return HttpResponse.json({ items: [], totalCount: 0, hasMore: false });
    }),
    http.get(`${API}/dashboard/stats`, () => {
      state.statsRequests += 1;
      return HttpResponse.json(createDashboardStats());
    }),
  ];
  return { state, handlers };
}

/** 홈을 띄우고 첫 조회(최근 데이터셋 「총 N개」·활동 피드·통계)가 모두 끝날 때까지 기다린다. */
async function renderHome(initial: number) {
  const { state, handlers } = setup(initial);
  const view = renderScreen(<HomePage />, {
    path: '/',
    handlers: [...handlers, ...authHandlers(), ...shellHandlers],
  });
  await screen.findByText(`총 ${initial}개`);
  await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
  return { state, queryClient: view.queryClient };
}

/** 건강 조회를 한 번 다시 부르고, 그 결과로 일어난 렌더·효과·무효화 재조회까지 모두 끝낸다. */
async function refetchHealth(queryClient: QueryClient) {
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: ['dashboard', 'health'] });
  });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

describe('홈 — 건강 총계 변화 시 연관 조회 동기화 (WD-1564)', () => {
  it('건강 조회가 늘어난 데이터셋 총계를 받으면 최근 데이터셋 「총 N개」·활동 피드·통계도 함께 갱신된다', async () => {
    const { state, queryClient } = await renderHome(3);
    const activityBefore = state.activityRequests;
    const statsBefore = state.statsRequests;

    state.count = 4;
    await refetchHealth(queryClient);

    expect(await screen.findByText('총 4개')).toBeInTheDocument();
    expect(state.activityRequests).toBeGreaterThan(activityBefore);
    expect(state.statsRequests).toBeGreaterThan(statsBefore);
  });

  it('데이터셋이 지워져 총계가 줄어도 최근 데이터셋 「총 N개」가 함께 갱신된다', async () => {
    const { state, queryClient } = await renderHome(4);

    state.count = 3;
    await refetchHealth(queryClient);

    expect(await screen.findByText('총 3개')).toBeInTheDocument();
  });

  it('건강 총계가 그대로면 데이터셋 목록·활동 피드·통계를 다시 부르지 않는다', async () => {
    const { state, queryClient } = await renderHome(3);
    const before = { ...state };

    await refetchHealth(queryClient);

    expect(state.datasetRequests).toBe(before.datasetRequests);
    expect(state.activityRequests).toBe(before.activityRequests);
    expect(state.statsRequests).toBe(before.statsRequests);
  });

  it('파이프라인 총계만 바뀌면 활동 피드·통계만 다시 부르고 데이터셋 목록은 그대로 둔다', async () => {
    const { state, queryClient } = await renderHome(3);
    const before = { ...state };

    state.pipelines = 1;
    await refetchHealth(queryClient);

    expect(state.activityRequests).toBeGreaterThan(before.activityRequests);
    expect(state.statsRequests).toBeGreaterThan(before.statsRequests);
    expect(state.datasetRequests).toBe(before.datasetRequests);
  });
});
