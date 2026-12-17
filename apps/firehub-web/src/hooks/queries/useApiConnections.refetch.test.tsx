/**
 * useApiConnections 선택 폴링 옵션 (WD-1607) — API 연결 목록 화면이 체류 중 다른 세션의 생성·삭제를 반영하도록
 * 옵션을 받는다. 옵션을 준 호출처만 그 주기로 폴링하고, 옵션이 없으면 폴링하지 않는지 검증한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getAllMock = vi.fn();
vi.mock('../../api/api-connections', () => ({
  apiConnectionsApi: {
    getAll: (...args: unknown[]) => getAllMock(...args),
  },
}));

import { useApiConnections } from './useApiConnections';

describe('useApiConnections 선택 폴링 옵션 (WD-1607)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getAllMock.mockReset();
    getAllMock.mockResolvedValue({
      data: { content: [], totalElements: 0, totalPages: 0, number: 0, size: 20 },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(options?: { refetchInterval?: number }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useApiConnections({ page: 0 }, options), { wrapper });
    return client;
  }

  it('refetchInterval 을 주면 그 주기마다 다시 조회한다 (WD-1607)', async () => {
    const client = setup({ refetchInterval: 60_000 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getAllMock).toHaveBeenCalledTimes(1);

    // 지터 여유를 두고 진행한다
    await act(async () => {
      await vi.advanceTimersByTimeAsync(66_000);
    });
    expect(getAllMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    // 폴링은 같은 params 로만 조회한다
    expect(getAllMock.mock.calls[1][0]).toEqual({ page: 0 });
    client.clear();
  });

  it('옵션이 없으면 폴링하지 않는다 (WD-1607)', async () => {
    const client = setup();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(130_000);
    });
    expect(getAllMock).toHaveBeenCalledTimes(1);
    client.clear();
  });
});
