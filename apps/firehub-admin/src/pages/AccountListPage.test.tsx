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

// 파일 안 모든 describe 가 쓰는 공통 세팅 — describe 마다 복사하면 세팅이 어긋나기 쉬워 한곳에 둔다.
// React Query 의 주기(setInterval)와 디바운스(setTimeout)만 가짜로 — Date 는 건드리지 않는다.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  listMock.mockReset();
  // jsdom 에 없는 ResizeObserver — 표 가로 넘침 감시(table.tsx)가 쓰므로 아무것도 안 하는 것으로 대신한다
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('계정 목록 체류 중 동기화 (WD-1612)', () => {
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

describe('계정 이름 칸 말줄임 (WD-1628)', () => {
  it('80자 이름이 max-w-[16rem]·truncate 로 줄고 전문은 title 에 남으며, 운영자 Badge 는 말줄임 span 밖에 그대로 있다 (WD-1628)', async () => {
    // 긴 이름이 상태·소속·생성일 열을 밀어내는 회귀를 막는 단언 — 이름 칸 폭 제한이 있는지 본다
    const longName = '가'.repeat(80);
    listMock.mockResolvedValue(pageOf([account({ name: longName, operator: true })]));
    renderPage();
    await advance(0);

    // 이름 전문 + userId 를 합친 title 을 가진 말줄임 span 을 찾는다 — 칸 title 을 없애 두 title 이 겹치지 않게 됐다(WD-1628 리뷰 지적 5)
    const nameSpan = screen.getByTitle(`${longName} (userId: 10)`);
    expect(nameSpan).toHaveClass('max-w-[16rem]', 'truncate');

    // 운영자 Badge 가 이름 잘림에 함께 잘리지 않도록 — Badge 는 말줄임 span 의 바깥 sibling 으로 렌더되어야 한다
    const row = screen.getByRole('row', { name: /운영자/ });
    const badge = within(row).getByText('운영자');
    expect(nameSpan).not.toContainElement(badge);
  });
});

describe('계정 아이디·이메일 줄 말줄임 (WD-1644)', () => {
  it('120자 아이디와 이메일이 각각 max-w-[13rem]·truncate 로 줄고 전문은 title 에 남는다 (WD-1644)', async () => {
    // 긴 아이디·이메일이 소속·상태·생성일·작업 열을 밀어내는 회귀를 막는다 — 두 줄 모두 폭 제한이 있는지 본다
    const username = 'a'.repeat(108) + '@example.com';
    const email = 'b'.repeat(108) + '@example.com';
    listMock.mockResolvedValue(pageOf([account({ username, email })]));
    renderPage();
    await advance(0);

    const usernameLine = screen.getByText(username);
    expect(usernameLine).toHaveClass('max-w-[13rem]', 'truncate');
    expect(usernameLine).toHaveAttribute('title', username);

    // 이메일 보조 줄 — 보이는 글자는 「이메일 」 접두어가 붙지만 title 은 전문(주소)만 담는다
    const emailLine = screen.getByText(`이메일 ${email}`);
    expect(emailLine).toHaveClass('max-w-[13rem]', 'truncate');
    expect(emailLine).toHaveAttribute('title', email);
  });
});
