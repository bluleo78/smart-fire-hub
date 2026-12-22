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
    getPending: (itemType: unknown, after: unknown, size: unknown) => getPendingMock(itemType, after, size),
  },
}));

import { LIST_SYNC_INTERVAL_MS } from './listSync';
import { useReviewItemsPending } from './useReviewItems';

/** id 순으로 createdAt 도 늘어나는 가짜 행 — 마이크로초까지 있는 문자열이라 커서가 그대로 전달되는지도 본다 */
function row(id: number) {
  const seconds = String(Math.floor(id / 60)).padStart(2, '0') + ':' + String(id % 60).padStart(2, '0');
  return { id, createdAt: `2026-07-23T09:${seconds}.123456` };
}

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
    expect(getPendingMock.mock.calls[1]).toEqual(['synonym_merge', undefined, 50]);
  });

  it('옵션이 없으면 폴링하지 않는다', async () => {
    const { result } = renderHook(() => useReviewItemsPending('synonym_merge'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    await vi.advanceTimersByTimeAsync(LIST_SYNC_INTERVAL_MS);
    expect(getPendingMock).toHaveBeenCalledTimes(1);
  });

  it('두 페이지를 불러온 뒤 재조회는 두 페이지를 모두 다시 받는다', async () => {
    getPendingMock.mockImplementation((_t: unknown, after: unknown) =>
      Promise.resolve({ data: after === undefined ? Array.from({ length: 50 }, (_, i) => row(i)) : [row(100)] }),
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
    expect(getPendingMock.mock.calls.map((c) => c[1])).toEqual([
      undefined,
      { afterCreatedAt: row(49).createdAt, afterId: 49 },
    ]);
  });

  it('재조회의 첫 요청과 둘째 요청 사이에 앞 항목이 처리돼도 경계 항목이 남는다 (WD-1721)', async () => {
    // 서버처럼 커서 뒤(숫자면 offset)에서 size 건을 잘라 준다. 잘라 낸 뒤에 onServed 를 불러 「응답 직후 처리」를 흉내 낸다
    let items = Array.from({ length: 100 }, (_, i) => row(i + 1));
    let onServed: (() => void) | undefined;
    getPendingMock.mockImplementation((_t: unknown, after: number | { afterId: number } | undefined, size: number) => {
      const start =
        typeof after === 'number' ? after * size : after ? items.findIndex((it) => it.id > after.afterId) : 0;
      const data = start < 0 ? [] : items.slice(start, start + size);
      onServed?.();
      onServed = undefined;
      return Promise.resolve({ data });
    });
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

    onServed = () => {
      items = items.filter((it) => it.id !== 1);
    };
    await vi.advanceTimersByTimeAsync(LIST_SYNC_INTERVAL_MS);
    await waitFor(() => expect(getPendingMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.isFetching).toBe(false));

    const ids = result.current.data!.pages.flat().map((it) => it.id);
    expect(ids).toContain(51);
    expect(new Set(ids).size).toBe(ids.length);

    // 마지막 페이지가 정확히 50건이면 「더 보기」를 한 번 더 받아 빈 응답으로 끝난다
    expect(result.current.hasNextPage).toBe(true);
    act(() => {
      void result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  });
});
