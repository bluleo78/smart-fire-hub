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

import type { ReviewItemResponse } from '../../types/reviewItem';

const getPendingMock = vi.fn();
vi.mock('../../api/reviewItems', () => ({
  reviewItemsApi: {
    getPending: (itemType: unknown, after: unknown, size: unknown) => getPendingMock(itemType, after, size),
  },
}));

import { LIST_SYNC_INTERVAL_MS } from './listSync';
import { flattenUniquePending, splitMissingPendingIds, useReviewItemsPending } from './useReviewItems';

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

  // WD-1717 리뷰 후속 4: 행이 보이는 채 재조회가 403 이면 다시 해도 같으므로 주기를 멈춘다(형제 useAnalytics 와 같게).
  // 500 같은 일시 실패는 이어 가 다음 주기에 스스로 회복한다.
  it.each([
    { status: 403, pauses: true },
    { status: 500, pauses: false },
  ])('pauseOnError 면 보이는 행이 있는 채 $status 재조회 뒤 주기를 멈추는가: $pauses', async ({ status, pauses }) => {
    const err = Object.assign(new Error(String(status)), { isAxiosError: true, response: { status, data: {} } });
    getPendingMock.mockImplementationOnce(() => Promise.resolve({ data: [{ id: 1 }] }));
    const { result } = renderHook(
      () => useReviewItemsPending('synonym_merge', { refetchInterval: LIST_SYNC_INTERVAL_MS, pauseOnError: true }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    getPendingMock.mockImplementation(() => Promise.reject(err));

    await vi.advanceTimersByTimeAsync(LIST_SYNC_INTERVAL_MS);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data?.pages.flat()).toHaveLength(1);
    const calls = getPendingMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(LIST_SYNC_INTERVAL_MS * 2);
    if (pauses) expect(getPendingMock).toHaveBeenCalledTimes(calls);
    else await waitFor(() => expect(getPendingMock.mock.calls.length).toBeGreaterThan(calls));
  });
});

// WD-1717 리뷰 후속 2: 재조회 중 목록이 바뀌어 경계 항목이 두 페이지에 걸쳐 오면 한 번만 남긴다
describe('flattenUniquePending', () => {
  it('같은 id 는 처음 것만 남기고 순서를 지킨다', () => {
    const r = (id: number) => ({ id }) as ReviewItemResponse;
    expect(flattenUniquePending([[r(1), r(2), r(3)], [r(3), r(4)]])?.map((x) => x.id)).toEqual([1, 2, 3, 4]);
  });

  it('페이지가 없으면 undefined', () => {
    expect(flattenUniquePending(undefined)).toBeUndefined();
  });
});

// WD-1717 리뷰 후속 1: 직전 목록에서 빠진 id 를 처리됨/아직 모름으로 가른다
describe('splitMissingPendingIds', () => {
  it('다음 페이지가 없으면 빠진 id 는 모두 처리됨이다', () => {
    expect(splitMissingPendingIds({ ids: [1, 2, 3], uncertain: [] }, [1, 3], false)).toEqual({ removed: [2], uncertain: [] });
  });

  it('앞에 새 항목이 들어와 꼬리가 밀렸으면 그 꼬리는 아직 모름으로 둔다', () => {
    expect(splitMissingPendingIds({ ids: [1, 2, 3], uncertain: [] }, [9, 1, 2], true)).toEqual({ removed: [], uncertain: [3] });
  });

  it('남은 항목보다 앞에서 빠진 id 는 다음 페이지가 있어도 처리됨이다', () => {
    expect(splitMissingPendingIds({ ids: [1, 2, 3], uncertain: [] }, [9, 1, 3], true)).toEqual({ removed: [2], uncertain: [] });
  });

  it('새 항목이 없으면 꼬리가 빠져도 밀린 것이 아니다(처리됨)', () => {
    expect(splitMissingPendingIds({ ids: [1, 2, 3], uncertain: [] }, [1, 2], true)).toEqual({ removed: [3], uncertain: [] });
  });

  it('꼬리에서 빠진 수가 새 항목 수보다 많으면 경계에 가까운 것만 아직 모름이다', () => {
    expect(splitMissingPendingIds({ ids: [1, 2, 3, 4], uncertain: [] }, [9, 1], true)).toEqual({ removed: [2, 3], uncertain: [4] });
  });

  it('아직 모름이던 id 는 「더 보기」로 다음 페이지만 붙었는데도 없으면 처리됨이다', () => {
    // 직전 길이(2) 안에 새 id 가 없다 — 다음 페이지 [5, 6] 이 뒤에 붙었을 뿐
    expect(splitMissingPendingIds({ ids: [9, 1], uncertain: [3] }, [9, 1, 5, 6], true)).toEqual({ removed: [3], uncertain: [] });
  });

  it('아직 모름이던 id 가 다시 보이면 어느 쪽에도 넣지 않는다', () => {
    expect(splitMissingPendingIds({ ids: [9, 1], uncertain: [3] }, [9, 1, 3], false)).toEqual({ removed: [], uncertain: [] });
  });

  it('아직 모름이던 id 는 같은 목록 재조회에서는 그대로 넘긴다(다음 페이지에 있을 수 있다)', () => {
    expect(splitMissingPendingIds({ ids: [9, 1], uncertain: [3] }, [9, 1], true)).toEqual({ removed: [], uncertain: [3] });
  });

  it('아직 모름이던 id 는 새 항목이 또 들어오면 다시 넘긴다', () => {
    expect(splitMissingPendingIds({ ids: [9, 1], uncertain: [3] }, [8, 9], true)).toEqual({ removed: [], uncertain: [3, 1] });
  });
});
