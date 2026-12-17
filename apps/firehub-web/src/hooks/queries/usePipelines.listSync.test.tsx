/**
 * 파이프라인 목록 훅의 주기 재조회 옵션 테스트 (WD-1606)
 *
 * 파이프라인 목록 화면은 체류 중 다른 세션의 생성·삭제를 반영해야 하므로 호출처가 넘긴
 * refetchInterval 주기마다 같은 params 로 다시 조회한다. 옵션을 넘기지 않은 호출은 폴링하지 않는다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getPipelinesMock = vi.fn();
vi.mock('../../api/pipelines', () => ({
  pipelinesApi: { getPipelines: (params: unknown) => getPipelinesMock(params) },
}));

import { LIST_SYNC_INTERVAL_MS } from './listSync';
import { usePipelines } from './usePipelines';

/** 테스트마다 새 QueryClient 로 감싸 캐시가 다른 테스트로 새지 않게 한다 */
function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('파이프라인 목록 주기 재조회 (WD-1606)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getPipelinesMock.mockReset();
    getPipelinesMock.mockImplementation(() =>
      Promise.resolve({ data: { content: [], page: 1, size: 10, totalElements: 0, totalPages: 0 } }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refetchInterval 을 넘기면 그 주기마다 같은 params 로 다시 조회한다', async () => {
    const params = { page: 1, size: 10 };
    const { result } = renderHook(() => usePipelines(params, { refetchInterval: LIST_SYNC_INTERVAL_MS }), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getPipelinesMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await waitFor(() => expect(getPipelinesMock).toHaveBeenCalledTimes(2));
    expect(getPipelinesMock.mock.calls[0][0]).toEqual(params);
    expect(getPipelinesMock.mock.calls[1][0]).toEqual(params);
  });

  it('옵션을 넘기지 않으면 시간이 지나도 다시 조회하지 않는다', async () => {
    const { result } = renderHook(() => usePipelines({ page: 0, size: 10 }), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    await vi.advanceTimersByTimeAsync(120_000);
    expect(getPipelinesMock).toHaveBeenCalledTimes(1);
  });
});
