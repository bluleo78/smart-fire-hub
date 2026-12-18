import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { tenantsApi } from '@/api/tenants';
import { TenantDataStoreCard } from '@/components/tenant/TenantDataStoreCard';
import type { TenantDataStoreResponse } from '@/types/platform';

// 네트워크를 만들지 않는다 — 저장소 조회는 시험마다 고정 응답을 준다.
vi.mock('@/api/tenants', () => ({
  tenantsApi: {
    dataStore: vi.fn(),
    verifyDataStore: vi.fn(),
    reissueDataStoreScript: vi.fn(),
  },
}));

/** 외부 저장소 응답의 공통 기본값 — 시험이 backend·database·tablespace 만 덮어쓴다. */
function store(overrides: Partial<TenantDataStoreResponse>): TenantDataStoreResponse {
  return {
    backend: 'TIBERO',
    host: 'db.example.com',
    port: 8629,
    database: 'tibero',
    schemaName: 'GENIA_T7',
    tablespace: 'USR',
    mode: 'DBA_AUTO',
    status: 'READY',
    accountUsernames: ['GENIA_T7'],
    ...overrides,
  };
}

function renderCard(response: TenantDataStoreResponse) {
  vi.mocked(tenantsApi.dataStore).mockResolvedValue({
    data: response,
  } as never);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TenantDataStoreCard tenantId={7} canManage={false} />
    </QueryClientProvider>,
  );
}

describe('TenantDataStoreCard 저장소 정보(WD-1514)', () => {
  it('MySQL 이면 테이블스페이스 줄이 없고 접속 정보는 host:port/스키마 이다', async () => {
    renderCard(
      store({
        backend: 'MYSQL',
        port: 3306,
        database: 'GENIA_T7',
        tablespace: null,
      }),
    );
    expect(await screen.findByText('db.example.com:3306/GENIA_T7')).toBeInTheDocument();
    expect(screen.getByText('MySQL')).toBeInTheDocument();
    expect(screen.queryByText('테이블스페이스')).not.toBeInTheDocument();
  });

  it('Tibero 이면 테이블스페이스 줄이 있다', async () => {
    renderCard(store({}));
    expect(await screen.findByText('db.example.com:8629/tibero')).toBeInTheDocument();
    expect(screen.getByText('테이블스페이스')).toBeInTheDocument();
    expect(screen.getByText('USR')).toBeInTheDocument();
  });
});
