import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AccountListPage from '@/pages/AccountListPage';
import type { PlatformAccountResponse } from '@/types/platform';

// 네트워크를 만들지 않는다 — 목록 조회만 모킹해 응답을 시험 중에 바꾼다(WD-1612).
const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }));
vi.mock('@/api/accounts', () => ({
  PLATFORM_ACCOUNTS_KEY: 'platform-accounts',
  accountsApi: { list: listMock },
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ hasPermission: () => false }) }));

const account = (over: Partial<PlatformAccountResponse>): PlatformAccountResponse => ({
  id: 10,
  username: 'kim@example.com',
  email: 'kim@example.com',
  name: '김소방',
  active: true,
  operator: false,
  membershipCount: 1,
  createdAt: '2026-03-03T00:00:00Z',
  ...over,
});

/** PageResponse 모양으로 감싼다 */
const pageOf = (content: PlatformAccountResponse[]) => ({
  data: { content, page: 0, size: 20, totalElements: content.length, totalPages: 1 },
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <AccountListPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** 가짜 시계를 ms 만큼 앞당기고, 주기 콜백이 부른 조회가 끝나도록 act 로 감싼다 */
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('계정 목록 체류 중 동기화 (WD-1612)', () => {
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

  it('계정 목록에 머무는 동안 60초 뒤 다시 조회해 새 계정과 비활성 상태를 반영한다 (WD-1612)', async () => {
    listMock
      .mockResolvedValueOnce(pageOf([account({})]))
      .mockResolvedValue(
        pageOf([
          account({ active: false }),
          account({ id: 11, name: '이정지', username: 'lee@example.com', email: 'lee@example.com', active: false }),
        ]),
      );
    renderPage();
    await advance(0);
    const kimRow = () => screen.getByRole('row', { name: /김소방/ });
    expect(kimRow()).toBeInTheDocument();
    expect(within(kimRow()).queryByText('비활성')).toBeNull();
    expect(listMock).toHaveBeenCalledTimes(1);

    // 60초 전에는 다시 부르지 않는다
    await advance(30_000);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('이정지')).toBeNull();

    await advance(31_000);
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('이정지')).toBeInTheDocument();
    expect(within(kimRow()).getByText('비활성')).toBeInTheDocument();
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
