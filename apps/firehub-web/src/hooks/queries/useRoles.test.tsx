/**
 * useRoles 선택 폴링 옵션 (WD-1611) — 역할 관리 목록이 체류 중 다른 세션의 생성·삭제를 반영하도록
 * 옵션을 받는다. 옵션을 준 호출처만 폴링하고, 옵션이 없으면 폴링하지 않으며,
 * pauseOnError 면 행 없이 실패한 동안 주기 재조회를 멈추되, 받아 둔 행이 있는 배경 재조회 실패에는 멈추지 않는지 검증한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getRolesMock = vi.fn();
// ROLE_LIST_KEY 등 실제 export 는 유지하고 rolesApi.getRoles 만 가로챈다.
vi.mock('../../api/roles', async () => {
  const actual = await vi.importActual<typeof import('../../api/roles')>('../../api/roles');
  return {
    ...actual,
    rolesApi: {
      ...actual.rolesApi,
      getRoles: (...args: unknown[]) => getRolesMock(...args),
    },
  };
});

import { ROLE_LIST_POLL_MS, useRoles } from './useRoles';

describe('useRoles 선택 폴링 옵션 (WD-1611)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getRolesMock.mockReset();
    getRolesMock.mockResolvedValue({ data: [] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 가짜 시계를 ms 만큼 흘리고 그사이 쿼리 갱신을 act 로 감싼다 */
  async function tick(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  function setup(options?: { refetchInterval?: number; pauseOnError?: boolean }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useRoles(options), { wrapper });
    return client;
  }

  it('refetchInterval 을 주면 그 주기마다 목록을 다시 부른다', async () => {
    const client = setup({ refetchInterval: ROLE_LIST_POLL_MS });
    await tick(0);
    expect(getRolesMock).toHaveBeenCalledTimes(1);

    await tick(ROLE_LIST_POLL_MS);
    expect(getRolesMock).toHaveBeenCalledTimes(2);
    await tick(ROLE_LIST_POLL_MS);
    expect(getRolesMock).toHaveBeenCalledTimes(3);
    client.clear();
  });

  it('옵션 없이 부르면 시간이 지나도 다시 부르지 않는다', async () => {
    const client = setup();
    await tick(0);
    expect(getRolesMock).toHaveBeenCalledTimes(1);
    await tick(3 * ROLE_LIST_POLL_MS);
    expect(getRolesMock).toHaveBeenCalledTimes(1);
    client.clear();
  });

  it('pauseOnError 면 조회가 실패한 동안 주기 재조회를 멈춘다', async () => {
    getRolesMock.mockRejectedValue(new Error('boom'));
    const client = setup({ refetchInterval: ROLE_LIST_POLL_MS, pauseOnError: true });
    await tick(0);
    expect(getRolesMock).toHaveBeenCalledTimes(1);
    await tick(3 * ROLE_LIST_POLL_MS);
    expect(getRolesMock).toHaveBeenCalledTimes(1);
    client.clear();
  });

  it('pauseOnError 여도 받아 둔 행이 있으면 배경 재조회가 한 번 실패한 뒤 다음 주기에 다시 부른다', async () => {
    // 첫 조회 성공(행 1개) → 두 번째(배경) 실패 → 세 번째 성공 — 한 번의 실패로 남은 체류 내내 동기화가 꺼지지 않아야 한다(WD-1611 리뷰)
    getRolesMock
      .mockResolvedValueOnce({ data: [{ id: 1, name: 'ADMIN' }] })
      .mockRejectedValueOnce(new Error('502'))
      .mockResolvedValue({ data: [{ id: 1, name: 'ADMIN' }] });
    const client = setup({ refetchInterval: ROLE_LIST_POLL_MS, pauseOnError: true });
    await tick(0);
    expect(getRolesMock).toHaveBeenCalledTimes(1);
    await tick(ROLE_LIST_POLL_MS);
    expect(getRolesMock).toHaveBeenCalledTimes(2);
    await tick(ROLE_LIST_POLL_MS);
    expect(getRolesMock).toHaveBeenCalledTimes(3);
    client.clear();
  });
});
