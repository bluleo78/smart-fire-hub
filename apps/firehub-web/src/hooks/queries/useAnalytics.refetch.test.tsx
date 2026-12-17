/**
 * useAnalytics 폴링(재조회 주기) 테스트 — 같은 모킹·가짜 타이머를 쓰므로 한 파일에 둔다(파일을 잘게 나누지 않는다).
 *
 * useChartData 자동 새로고침 주기 회귀 테스트 (#778)
 *
 * 대시보드 자동 새로고침은 위젯별 useChartData 의 refetchInterval 이 담당한다.
 * 과거엔 렌더마다 다른 지터 주기를 계산해, 주기보다 자주 다시 렌더되면 TanStack 이 타이머를 계속
 * 재시작해서 자동 새로고침이 영영 발화하지 않았다. 잦은 재렌더 속에서도 주기마다 재조회되는지 검증한다.
 *
 * useDashboards 선택 폴링 옵션 (WD-1599) — 홈이 다른 세션의 대시보드 생성·삭제를 반영하려면 목록을 주기적으로
 * 다시 불러야 한다. 옵션을 준 호출처만 그 주기로 폴링하고, 옵션이 없는 다른 화면은 폴링하지 않는지 검증한다.
 *
 * useSavedQueries 선택 폴링 옵션 (WD-1602) — 저장 쿼리 목록 화면이 체류 중 다른 세션의 생성·삭제를 반영하도록
 * 같은 모양의 옵션을 받는다. 옵션을 준 호출처만 폴링하고 옵션이 없으면 폴링하지 않는지 검증한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getChartDataMock = vi.fn();
const listDashboardsMock = vi.fn();
const listQueriesMock = vi.fn();
const listChartsMock = vi.fn();
vi.mock('../../api/analytics', () => ({
  analyticsApi: {
    getChartData: (...args: unknown[]) => getChartDataMock(...args),
    listDashboards: (...args: unknown[]) => listDashboardsMock(...args),
    listQueries: (...args: unknown[]) => listQueriesMock(...args),
    listCharts: (...args: unknown[]) => listChartsMock(...args),
  },
}));

import {
  SAVED_QUERY_LIST_POLL_MS,
  useChartData,
  useCharts,
  useDashboards,
  useSavedQueries,
} from './useAnalytics';

describe('useChartData — 자동 새로고침 주기 (#778)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getChartDataMock.mockReset();
    getChartDataMock.mockResolvedValue({ data: { chart: null, queryResult: null } });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('주기(5초)보다 자주(1초마다) 다시 렌더돼도 주기마다 재조회한다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { rerender } = renderHook(() => useChartData(1, { refetchInterval: 5_000 }), { wrapper });

    // 최초 조회
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getChartDataMock).toHaveBeenCalledTimes(1);

    // 13초 동안 1초마다 재렌더 — 지터 최대(+10%)여도 5.5초·11초에 두 번 발화해야 한다
    for (let i = 0; i < 13; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      rerender();
    }
    expect(getChartDataMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    client.clear();
  });
});

describe('useDashboards — 선택 폴링 (WD-1599)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listDashboardsMock.mockReset();
    listDashboardsMock.mockResolvedValue({
      data: { content: [], totalElements: 0, page: 0, size: 5, totalPages: 0 },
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
    renderHook(() => useDashboards({ page: 0, size: 5 }, options), { wrapper });
    return client;
  }

  it('refetchInterval 을 주면 그 주기마다 목록을 다시 부른다', async () => {
    const client = setup({ refetchInterval: 60_000 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listDashboardsMock).toHaveBeenCalledTimes(1);

    // 주기 직전까지는 다시 부르지 않고, 주기가 되면 정확히 한 번 더 부른다 — 주기 값 자체를 고정한다
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_999);
    });
    expect(listDashboardsMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(listDashboardsMock).toHaveBeenCalledTimes(2);
    client.clear();
  });

  it('옵션 없이 부르면 시간이 지나도 다시 부르지 않는다', async () => {
    const client = setup();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(listDashboardsMock).toHaveBeenCalledTimes(1);
    client.clear();
  });
});

describe('useSavedQueries 선택 폴링 옵션 (WD-1602)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listQueriesMock.mockReset();
    listQueriesMock.mockResolvedValue({
      data: { content: [], totalElements: 0, totalPages: 0, number: 0, size: 10 },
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
    renderHook(() => useSavedQueries({ page: 0 }, options), { wrapper });
    return client;
  }

  it('refetchInterval 을 주면 그 주기마다 목록을 다시 부른다', async () => {
    const client = setup({ refetchInterval: SAVED_QUERY_LIST_POLL_MS });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listQueriesMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVED_QUERY_LIST_POLL_MS);
    });
    expect(listQueriesMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVED_QUERY_LIST_POLL_MS);
    });
    expect(listQueriesMock).toHaveBeenCalledTimes(3);
    client.clear();
  });

  it('옵션 없이 부르면 시간이 지나도 다시 부르지 않는다', async () => {
    const client = setup();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listQueriesMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(listQueriesMock).toHaveBeenCalledTimes(1);
    client.clear();
  });
});

/** WD-1603: 차트 목록도 옵션을 준 호출처(차트 목록 화면)만 폴링하고, 옵션 없는 호출처는 폴링하지 않는지 검증한다. */
describe('useCharts — 선택 폴링 (WD-1603)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listChartsMock.mockReset();
    listChartsMock.mockResolvedValue({
      data: { content: [], totalElements: 0, page: 0, size: 10, totalPages: 0 },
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
    renderHook(() => useCharts({ page: 0, size: 10 }, options), { wrapper });
    return client;
  }

  it('refetchInterval 을 주면 그 주기마다 목록을 다시 부른다', async () => {
    const client = setup({ refetchInterval: 60_000 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listChartsMock).toHaveBeenCalledTimes(1);

    // 주기 직전까지는 다시 부르지 않고, 주기가 되면 정확히 한 번 더 부른다 — 주기 값 자체를 고정한다
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_999);
    });
    expect(listChartsMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(listChartsMock).toHaveBeenCalledTimes(2);
    client.clear();
  });

  it('옵션 없이 부르면 시간이 지나도 다시 부르지 않는다', async () => {
    const client = setup();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(listChartsMock).toHaveBeenCalledTimes(1);
    client.clear();
  });
});
