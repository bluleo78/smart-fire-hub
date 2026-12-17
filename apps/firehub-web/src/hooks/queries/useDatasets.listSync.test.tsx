/**
 * 관리 목록 훅의 주기 재조회 옵션 테스트 (WD-1600)
 *
 * 데이터셋·카테고리 관리 화면은 체류 중 다른 세션의 생성·삭제를 반영해야 하므로 호출처가 넘긴
 * refetchInterval 주기마다 다시 조회한다. 옵션을 넘기지 않은 호출(홈·생성 폼 등)은 폴링하지 않는다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getDatasetsMock = vi.fn();
const getCategoriesMock = vi.fn();
vi.mock('../../api/datasets', () => ({
  datasetsApi: { getDatasets: (params: unknown) => getDatasetsMock(params) },
  categoriesApi: { getCategories: () => getCategoriesMock() },
}));

import { LIST_SYNC_INTERVAL_MS } from './listSync';
import { useCategories, useDatasets } from './useDatasets';

/** 테스트마다 새 QueryClient 로 감싸 캐시가 다른 테스트로 새지 않게 한다 */
function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('관리 목록 주기 재조회 (WD-1600)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getDatasetsMock.mockReset();
    getCategoriesMock.mockReset();
    getDatasetsMock.mockImplementation(() =>
      Promise.resolve({ data: { content: [], page: 1, size: 10, totalElements: 0, totalPages: 0 } }),
    );
    getCategoriesMock.mockImplementation(() => Promise.resolve({ data: [] }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('주기 상수는 홈 건강 폴링과 같은 60초이다', () => {
    expect(LIST_SYNC_INTERVAL_MS).toBe(60_000);
  });

  it('useCategories 에 refetchInterval 을 넘기면 그 주기마다 다시 조회한다', async () => {
    const { result } = renderHook(() => useCategories({ refetchInterval: LIST_SYNC_INTERVAL_MS }), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getCategoriesMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await waitFor(() => expect(getCategoriesMock).toHaveBeenCalledTimes(2));
  });

  it('useDatasets 에 refetchInterval 을 넘기면 같은 params 로 다시 조회한다', async () => {
    const params = { page: 1, size: 10, categoryId: 2 };
    const { result } = renderHook(() => useDatasets(params, { refetchInterval: LIST_SYNC_INTERVAL_MS }), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getDatasetsMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await waitFor(() => expect(getDatasetsMock).toHaveBeenCalledTimes(2));
    expect(getDatasetsMock.mock.calls[0][0]).toEqual(params);
    expect(getDatasetsMock.mock.calls[1][0]).toEqual(params);
  });

  it('옵션을 넘기지 않으면 시간이 지나도 다시 조회하지 않는다', async () => {
    const ds = renderHook(() => useDatasets({ page: 1, size: 10 }), { wrapper: wrapper() });
    const cat = renderHook(() => useCategories(), { wrapper: wrapper() });
    await waitFor(() => expect(ds.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(cat.result.current.isSuccess).toBe(true));

    await vi.advanceTimersByTimeAsync(120_000);
    expect(getDatasetsMock).toHaveBeenCalledTimes(1);
    expect(getCategoriesMock).toHaveBeenCalledTimes(1);
  });
});
