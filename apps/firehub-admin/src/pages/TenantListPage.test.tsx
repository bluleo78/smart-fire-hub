import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TenantListPage from '@/pages/TenantListPage';
import type { TenantSummaryResponse } from '@/types/platform';

// 네트워크를 만들지 않는다 — 목록 조회만 모킹해 응답을 시험 중에 바꾼다(WD-1612).
const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }));
vi.mock('@/api/tenants', () => ({ tenantsApi: { list: listMock } }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ hasPermission: () => false }) }));

const tenant = (over: Partial<TenantSummaryResponse>): TenantSummaryResponse => ({
  id: 1,
  slug: 'hanbit',
  name: '한빛소방서',
  status: 'ACTIVE',
  memberCount: 3,
  createdAt: '2026-03-03T00:00:00Z',
  ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <TenantListPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** 가짜 시계를 ms 만큼 앞당기고, 주기 콜백이 부른 조회가 끝나도록 act 로 감싼다 */
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('테넌트 목록 체류 중 동기화 (WD-1612)', () => {
  beforeEach(() => {
    // React Query 의 주기(setInterval)와 디바운스(setTimeout)만 가짜로 — Date 는 건드리지 않는다
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    listMock.mockReset();
    // jsdom 에 없는 ResizeObserver — 표 가로 넘침 감시(table.tsx)가 쓰므로 아무것도 안 하는 것으로 대신한다
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('목록에 머무는 동안 60초 뒤 다시 조회해 다른 세션이 만든 테넌트와 정지 상태를 반영한다 (WD-1612)', async () => {
    listMock
      .mockResolvedValueOnce({ data: [tenant({})] })
      .mockResolvedValue({
        data: [
          tenant({ status: 'SUSPENDED' }),
          tenant({ id: 3, slug: 'newbie', name: '새테넌트', createdAt: '2026-06-01T00:00:00Z' }),
        ],
      });
    renderPage();
    await advance(0);
    const row = () => screen.getByRole('row', { name: /한빛소방서/ });
    expect(row()).toBeInTheDocument();
    expect(within(row()).queryByText('정지됨')).toBeNull();
    expect(listMock).toHaveBeenCalledTimes(1);

    // 60초 전에는 다시 부르지 않는다
    await advance(30_000);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('새테넌트')).toBeNull();

    await advance(31_000);
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('새테넌트')).toBeInTheDocument();
    expect(within(row()).getByText('정지됨')).toBeInTheDocument();
  });

  it('조회 실패(403)면 60초가 지나도 다시 부르지 않는다 (WD-1612)', async () => {
    listMock.mockRejectedValue({ response: { status: 403, data: {} } });
    renderPage();
    await advance(0);
    expect(listMock).toHaveBeenCalledTimes(1);

    await advance(180_000);
    expect(listMock).toHaveBeenCalledTimes(1);
  });
});
