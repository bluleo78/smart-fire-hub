import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TenantDetailPage from '@/pages/TenantDetailPage';

// 네트워크를 만들지 않는다 — 상세 조회만 시험 중에 바꾸고, 안의 카드들은 따로 시험하므로 비운다.
const { getMock, membersMock } = vi.hoisted(() => ({ getMock: vi.fn(), membersMock: vi.fn() }));
vi.mock('@/api/tenants', () => ({
  TENANT_MEMBERS_KEY: 'platform-tenant-members',
  tenantsApi: { get: getMock, members: membersMock },
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ hasPermission: () => false }) }));
vi.mock('@/components/tenant/TenantDataStoreCard', () => ({ TenantDataStoreCard: () => null }));
vi.mock('@/components/tenant/TenantVectorStoreCard', () => ({ TenantVectorStoreCard: () => null }));

const TENANT = { id: 1, slug: 'hanbit', name: '한빛소방서', status: 'ACTIVE', memberCount: 0, createdAt: '2026-03-03T00:00:00Z' };

/** 상세를 한 번 받아 그린 뒤, 재조회를 주어진 상태 코드로 실패시킨다 */
async function renderThenFailRefetch(status: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={['/tenants/1']}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/tenants/:id" element={<TenantDetailPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: '한빛소방서' });
  getMock.mockRejectedValue({ isAxiosError: true, response: { status, data: {} } });
  await act(() => client.invalidateQueries({ queryKey: ['platform-tenant', 1] }));
}

beforeEach(() => {
  getMock.mockReset().mockResolvedValue({ data: TENANT });
  membersMock.mockReset().mockResolvedValue({ data: [] });
  // jsdom 에 없는 ResizeObserver — 표 가로 넘침 감시(table.tsx)가 쓰므로 아무것도 안 하는 것으로 대신한다
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

describe('받아 둔 테넌트 상세의 재조회 실패 (WD-1975)', () => {
  it('500 이면 화면을 두고 배너로 알린다', async () => {
    await renderThenFailRefetch(500);
    expect(await screen.findByText(/테넌트 정보를 새로 불러오지 못했습니다/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '한빛소방서' })).toBeInTheDocument();
  });

  it.each([
    [403, '이 작업을 수행할 권한이 없습니다.'],
    [404, '테넌트를 찾을 수 없습니다.'],
  ])('%i 이면 받아 둔 화면을 두지 않는다', async (status, message) => {
    await renderThenFailRefetch(status);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '한빛소방서' })).not.toBeInTheDocument();
  });
});
