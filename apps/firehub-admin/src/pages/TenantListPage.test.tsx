import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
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

describe('테넌트 목록 체류 중 동기화 (WD-1612)', () => {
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

describe('테넌트 이름 칸 말줄임 (WD-1628)', () => {
  it('150자 이름도 이름 링크가 inline-block·max-w-[20rem]·truncate 로 줄고, 전문은 title 에 남는다 (WD-1628)', async () => {
    // 긴 이름이 상태·멤버·생성일 열을 밀어내는 회귀를 막는 단언 — 이름 칸 폭 제한이 있는지 본다
    const longName = '가'.repeat(150);
    listMock.mockResolvedValue({ data: [tenant({ name: longName })] });
    renderPage();
    await advance(0);

    // 접근 이름이 정확히 전문과 같은 링크만 잡는다 — 이 버전의 ByRoleOptions 에 exact 가 없어 앵커 정규식으로 대체한다
    const link = screen.getByRole('link', { name: new RegExp(`^${longName}$`) });
    // inline-block + align-bottom — 링크가 칸 폭 전체가 아니라 글자 폭만 차지해야 행 빈 곳 클릭이 링크로 번지지 않는다(WD-1628 리뷰 지적 4)
    expect(link).toHaveClass('inline-block', 'align-bottom', 'max-w-[20rem]', 'truncate');
    // 잘린 이름의 전문이 호버 title 로 보이는지
    expect(link).toHaveAttribute('title', longName);
  });
});

describe('테넌트 식별자 칸 말줄임 (WD-1644)', () => {
  it('64자 slug 가 block·max-w-[16rem]·truncate 로 줄고 전문은 title 에 남는다 (WD-1644)', async () => {
    // 긴 식별자가 상태·멤버·생성일 열을 밀어내는 회귀를 막는 단언 — 식별자 칸 폭 제한이 있는지 본다
    const slug = 'a'.repeat(64);
    listMock.mockResolvedValue({ data: [tenant({ slug })] });
    renderPage();
    await advance(0);

    const slugEl = screen.getByText(slug);
    expect(slugEl).toHaveClass('block', 'max-w-[16rem]', 'truncate');
    expect(slugEl).toHaveAttribute('title', slug);
  });
});

describe('테넌트 행 가운데 버튼 떼기 (WD-1728)', () => {
  it('칸에서는 mouseup 기본 동작을 막고 이름 링크에서는 막지 않는다 (WD-1728)', async () => {
    // 고른 글자 붙여넣기는 리눅스에서만 일어나 E2E 는 다른 운영체제에서 거짓 통과한다 — 막는지 자체를 여기서 본다
    listMock.mockResolvedValue({ data: [tenant({})] });
    renderPage();
    await advance(0);
    /** 가운데(또는 지정) 버튼 mouseup 을 보내고 기본 동작이 막혔는지 돌려준다 */
    const isPrevented = (el: Element, button = 1) => {
      const event = createEvent.mouseUp(el, { button });
      fireEvent(el, event);
      return event.defaultPrevented;
    };

    expect(isPrevented(screen.getByText('hanbit'))).toBe(true);
    expect(isPrevented(screen.getByText('hanbit'), 0)).toBe(false);
    expect(isPrevented(screen.getByRole('link', { name: '한빛소방서' }))).toBe(false);
  });
});
