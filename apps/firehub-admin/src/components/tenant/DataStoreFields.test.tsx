import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { type FieldPath, FormProvider, useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';

import { DataStoreFields } from '@/components/tenant/DataStoreFields';
import type { CreateTenantFormData } from '@/lib/validations/tenant';

// 네트워크를 만들지 않는다 — 백엔드 목록은 고정 응답으로 받고 연결 테스트는 호출하지 않는다(WD-1578).
vi.mock('@/api/tenants', () => ({
  tenantsApi: {
    dataStoreBackends: vi.fn().mockResolvedValue({
      data: [
        { backend: 'POSTGRESQL', available: true },
        { backend: 'TIBERO', available: true },
      ],
    }),
    testDataStore: vi.fn(),
  },
}));

/** setError 로 넣는 가짜 오류 문구 — 컴포넌트는 이 문구를 오류 노드에 그대로 보여 준다. */
const ERROR_TEXT = '잘못된 입력입니다.';

/**
 * 여섯 칸의 라벨·자기 오류 노드 id·오류 출처 필드명 — 오류 노드 id 는 칸 id(htmlFor) 기준,
 * 오류 출처는 필드명 기준이라 SID 칸만 둘이 다르다(data-store-sid ≠ database).
 */
const FIELDS = [
  { label: '호스트', errorId: 'data-store-host-error', path: 'dataStore.host' },
  { label: '포트', errorId: 'data-store-port-error', path: 'dataStore.port' },
  { label: 'SID', errorId: 'data-store-sid-error', path: 'dataStore.database' },
  { label: '테이블스페이스', errorId: 'data-store-tablespace-error', path: 'dataStore.tablespace' },
  { label: 'DBA 계정', errorId: 'data-store-dba-username-error', path: 'dataStore.dbaUsername' },
  { label: 'DBA 비밀번호', errorId: 'data-store-dba-password-error', path: 'dataStore.dbaPassword' },
] as const;

/**
 * 오류를 넣어 볼 폼 하네스 — defaultValues 는 테넌트 생성 폼과 같게 두고(저장소 종류 TIBERO·DBA_AUTO),
 * 마운트 직후 useEffect 에서 errorPaths 칸에 오류를 넣은 뒤 FormProvider 로 DataStoreFields 를 감싼다(WD-1578).
 */
function Harness({ errorPaths = [] }: { errorPaths?: FieldPath<CreateTenantFormData>[] }) {
  const methods = useForm<CreateTenantFormData>({
    defaultValues: {
      dataStore: {
        backend: 'TIBERO',
        host: '',
        port: '',
        database: '',
        tablespace: '',
        mode: 'DBA_AUTO',
        dbaUsername: '',
        dbaPassword: '',
      },
      vectorStore: { enabled: false, host: '', grpcPort: '', tls: false, apiKey: '' },
      name: '',
      slug: '',
      ownerUserId: 1,
    },
  });
  const { setError } = methods;
  useEffect(() => {
    errorPaths.forEach((path) => setError(path, { message: ERROR_TEXT }));
  }, [errorPaths, setError]);
  return (
    <FormProvider {...methods}>
      <DataStoreFields />
    </FormProvider>
  );
}

function renderFields(errorPaths?: FieldPath<CreateTenantFormData>[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness errorPaths={errorPaths} />
    </QueryClientProvider>,
  );
}

/** 칸에 오류 속성이 붙지 않고 오류 노드도 없다 — 속성 조건과 오류 노드 표시 조건이 같은 식임을 지킨다. */
function expectNoError(field: (typeof FIELDS)[number]) {
  const input = screen.getByLabelText(field.label);
  expect(input).not.toHaveAttribute('aria-invalid');
  expect(input).not.toHaveAttribute('aria-describedby');
  expect(document.getElementById(field.errorId)).not.toBeInTheDocument();
}

describe('데이터 저장소 오류 칸의 aria 연결(WD-1578)', () => {
  it('오류가 뜬 칸이 오류 문구에 aria 로 연결된다', () => {
    renderFields(FIELDS.map((field) => field.path));
    for (const field of FIELDS) {
      const input = screen.getByLabelText(field.label);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAttribute('aria-describedby', field.errorId);
      // aria-describedby 가 가리키는 노드가 실제로 DOM 에 있어야 끊긴 참조가 아니다(SID 칸은 칸 id ≠ 필드명).
      expect(document.getElementById(field.errorId)).toBeInTheDocument();
    }
    // 여섯 칸의 오류 문구가 모두 실제로 그려져 있다(같은 문구를 쓰므로 개수로 센다).
    expect(screen.getAllByText(ERROR_TEXT)).toHaveLength(FIELDS.length);
  });

  it('오류가 없으면 속성이 없다', () => {
    renderFields();
    for (const field of FIELDS) expectNoError(field);
    expect(screen.queryByText(ERROR_TEXT)).not.toBeInTheDocument();
  });

  it('부분 오류 — 호스트만 오류면 호스트 칸만 속성이 붙는다', () => {
    renderFields(['dataStore.host']);
    const host = screen.getByLabelText('호스트');
    expect(host).toHaveAttribute('aria-invalid', 'true');
    expect(host).toHaveAttribute('aria-describedby', 'data-store-host-error');
    expect(document.getElementById('data-store-host-error')).toBeInTheDocument();

    // 오류 없는 칸엔 속성이 붙지 않는다 — 붙으면 가리키는 노드가 없어 끊긴 참조가 된다.
    for (const field of FIELDS) {
      if (field.errorId === 'data-store-host-error') continue;
      expectNoError(field);
    }
  });
});
