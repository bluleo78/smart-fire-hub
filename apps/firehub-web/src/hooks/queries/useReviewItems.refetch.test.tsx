/**
 * useReviewItemsPending 주기 재조회 옵션 테스트 (WD-1717)
 *
 * AI 검수 목록은 체류 중 다른 세션의 처리·등록을 반영해야 하므로 호출처가 넘긴 refetchInterval 주기마다
 * 다시 조회한다. 옵션 없는 호출은 폴링하지 않으며, 여러 페이지를 불러온 뒤에도 모든 페이지를 다시 받아 낡지 않게 한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getPendingMock = vi.fn();
vi.mock('../../api/reviewItems', () => ({
  reviewItemsApi: {
    getPending: (itemType: unknown, page: unknown, size: unknown) => getPendingMock(itemType, page, size),
  },
}));

import { LIST_SYNC_INTERVAL_MS } from './listSync';
import { useReviewItemsPending } from './useReviewItems';

/** 테스트마다 새 QueryClient 로 감싸 캐시가 다른 테스트로 새지 않게 한다 */
function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('useReviewItemsPending 주기 재조회 (WD-1717)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getPendingMock.mockReset();
    getPendingMock.mockImplementation(() => Promise.resolve({ data: [] }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refetchInterval 을 넘기면 60초마다 다시 조회한다', async () => {
    const { result } = renderHook(
      () => useReviewItemsPending('synonym_merge', { refetchInterval: LIST_SYNC_INTERVAL_MS }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getPendingMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(LIST_SYNC_INTERVAL_MS);
    await waitFor(() => expect(getPendingMock).toHaveBeenCalledTimes(2));
    expect(getPendingMock.mock.calls[1]).toEqual(['synonym_merge', 0, 50]);
  });

  it('옵션이 없으면 폴링하지 않는다', async () => {
    const { result } = renderHook(() => useReviewItemsPending('synonym_merge'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    await vi.advanceTimersByTimeAsync(LIST_SYNC_INTERVAL_MS);
    expect(getPendingMock).toHaveBeenCalledTimes(1);
  });

  it('두 페이지를 불러온 뒤 재조회는 두 페이지를 모두 다시 받는다', async () => {
    getPendingMock.mockImplementation((_t: unknown, page: number) =>
      Promise.resolve({ data: page === 0 ? Array.from({ length: 50 }, (_, i) => ({ id: i })) : [{ id: 100 }] }),
    );
    const { result } = renderHook(
      () => useReviewItemsPending('synonym_merge', { refetchInterval: LIST_SYNC_INTERVAL_MS }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    act(() => {
      void result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    getPendingMock.mockClear();

    await vi.advanceTimersByTimeAsync(LIST_SYNC_INTERVAL_MS);
    await waitFor(() => expect(getPendingMock).toHaveBeenCalledTimes(2));
    expect(getPendingMock.mock.calls.map((c) => c[1])).toEqual([0, 1]);
  });
});
