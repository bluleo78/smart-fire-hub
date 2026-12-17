/**
 * useUsers 주기 재조회 옵션 테스트 (WD-1610)
 *
 * 사용자 관리 목록은 체류 중 다른 세션의 멤버 추가·제거를 반영해야 하므로 호출처가 넘긴
 * refetchInterval 주기마다 같은 params 로 다시 조회한다. 옵션 없는 호출(감사 로그 사용자 필터 등)은 폴링하지 않는다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getUsersMock = vi.fn();
vi.mock('../../api/users', () => ({
  usersApi: { getUsers: (params: unknown) => getUsersMock(params) },
}));

import { LIST_SYNC_INTERVAL_MS } from './useDatasets';
import { useUsers } from './useUsers';

/** 테스트마다 새 QueryClient 로 감싸 캐시가 다른 테스트로 새지 않게 한다 */
function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('useUsers 주기 재조회 (WD-1610)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getUsersMock.mockReset();
    getUsersMock.mockImplementation(() =>
      Promise.resolve({ data: { content: [], page: 0, size: 10, totalElements: 0, totalPages: 0 } }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refetchInterval 을 넘기면 60초마다 같은 params 로 다시 조회한다', async () => {
    const params = { search: 'kim', page: 0, size: 10 };
    const { result } = renderHook(() => useUsers(params, { refetchInterval: LIST_SYNC_INTERVAL_MS }), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getUsersMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await waitFor(() => expect(getUsersMock).toHaveBeenCalledTimes(2));
    expect(getUsersMock.mock.calls[1][0]).toEqual(params);
  });

  it('옵션이 없으면 폴링하지 않는다', async () => {
    const { result } = renderHook(() => useUsers({ page: 0, size: 10 }), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    await vi.advanceTimersByTimeAsync(60_000);
    expect(getUsersMock).toHaveBeenCalledTimes(1);
  });
});
