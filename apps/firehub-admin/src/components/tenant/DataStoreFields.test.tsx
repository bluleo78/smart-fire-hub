import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { type FieldPath, FormProvider, useForm } from 'react-hook-form';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { tenantsApi } from '@/api/tenants';
import { DataStoreFields } from '@/components/tenant/DataStoreFields';
import type { CreateTenantFormData } from '@/lib/validations/tenant';

// 네트워크를 만들지 않는다 — 백엔드 목록은 고정 응답으로 받고 연결 테스트는 호출하지 않는다(WD-1578).
vi.mock('@/api/tenants', () => ({
  tenantsApi: {
    dataStoreBackends: vi.fn().mockResolvedValue({
      data: [
        { backend: 'POSTGRESQL', available: true },
        { backend: 'TIBERO', available: true },
        { backend: 'MYSQL', available: true },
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
function Harness({
  errorPaths = [],
  backend = 'TIBERO',
  port = '',
  mode = 'DBA_AUTO',
}: {
  errorPaths?: FieldPath<CreateTenantFormData>[];
  backend?: CreateTenantFormData['dataStore']['backend'];
  port?: string;
  mode?: CreateTenantFormData['dataStore']['mode'];
}) {
  const methods = useForm<CreateTenantFormData>({
    defaultValues: {
      dataStore: {
        backend,
        host: '',
        port,
        database: '',
        tablespace: '',
        mode,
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
  return renderHarness({ errorPaths });
}

/** 하네스 props 를 그대로 넘겨 그린다(MySQL 처럼 초기 저장소 종류·포트가 다른 경우). */
function renderHarness(props: React.ComponentProps<typeof Harness> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness {...props} />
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

describe('MySQL 저장소 입력 칸(WD-1514)', () => {
  // Radix Select 는 jsdom 에 없는 포인터 캡처·스크롤 API 를 쓴다 — 시험에서만 빈 구현을 채운다.
  beforeAll(() => {
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.setPointerCapture ??= () => {};
    Element.prototype.releasePointerCapture ??= () => {};
    Element.prototype.scrollIntoView ??= () => {};
  });

  it('MySQL 이면 호스트·포트(3306)·방식·DBA 계정·비밀번호·연결 테스트가 보이고 SID·테이블스페이스는 없다', () => {
    renderHarness({ backend: 'MYSQL', port: '3306' });
    expect(screen.getByLabelText('호스트')).toBeInTheDocument();
    expect(screen.getByLabelText('포트')).toHaveValue('3306');
    expect(screen.getByRole('combobox', { name: '프로비저닝 방식' })).toBeInTheDocument();
    expect(screen.getByLabelText('DBA 계정')).toBeInTheDocument();
    expect(screen.getByLabelText('DBA 비밀번호')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '연결 테스트' })).toBeInTheDocument();
    expect(screen.queryByLabelText('SID')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('테이블스페이스')).not.toBeInTheDocument();
  });

  it('Tibero 는 SID·테이블스페이스 칸이 그대로 있다', () => {
    renderHarness({ backend: 'TIBERO', port: '8629' });
    expect(screen.getByLabelText('SID')).toBeInTheDocument();
    expect(screen.getByLabelText('테이블스페이스')).toBeInTheDocument();
  });

  it('MySQL 스크립트 방식이면 Tibero 와 같은 안내 배너가 보인다', () => {
    renderHarness({ backend: 'MYSQL', port: '3306', mode: 'SCRIPT' });
    expect(
      screen.getByText(/생성하면 DBA 가 실행할 스크립트가 한 번만 표시됩니다/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '연결 테스트' })).not.toBeInTheDocument();
  });

  it('MySQL 에서 Tibero 로 바꾸면 포트가 8629 가 되고 SID·테이블스페이스 칸이 다시 보인다', async () => {
    const user = userEvent.setup();
    renderHarness({ backend: 'MYSQL', port: '3306' });
    await user.click(screen.getByRole('combobox', { name: '저장소 종류' }));
    await user.click(await screen.findByRole('option', { name: 'Tibero' }));
    await waitFor(() => expect(screen.getByLabelText('SID')).toBeInTheDocument());
    expect(screen.getByLabelText('포트')).toHaveValue('8629');
    expect(screen.getByLabelText('테이블스페이스')).toBeInTheDocument();
  });

  it('Tibero 에서 MySQL 로 바꾸면 포트가 3306 이 된다', async () => {
    const user = userEvent.setup();
    renderHarness({ backend: 'TIBERO', port: '8629' });
    await user.click(screen.getByRole('combobox', { name: '저장소 종류' }));
    await user.click(await screen.findByRole('option', { name: 'MySQL' }));
    await waitFor(() => expect(screen.queryByLabelText('SID')).not.toBeInTheDocument());
    expect(screen.getByLabelText('포트')).toHaveValue('3306');
  });

  it('MySQL 연결 테스트 요청에는 database 키가 없다', async () => {
    const user = userEvent.setup();
    vi.mocked(tenantsApi.testDataStore).mockResolvedValue({
      data: {
        ok: true,
        serverVersion: '8.4.0',
        missingPrivileges: [],
        message: null,
      },
    } as never);
    renderHarness({ backend: 'MYSQL', port: '3306' });
    await user.type(screen.getByLabelText('호스트'), 'db.example.com');
    await user.type(screen.getByLabelText('DBA 계정'), 'root');
    await user.type(screen.getByLabelText('DBA 비밀번호'), 'pw');
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));
    await waitFor(() => expect(tenantsApi.testDataStore).toHaveBeenCalled());
    const body = vi.mocked(tenantsApi.testDataStore).mock.calls[0][0];
    expect(body).toEqual({
      backend: 'MYSQL',
      host: 'db.example.com',
      port: 3306,
      credentials: { username: 'root', password: 'pw' },
    });
    expect(Object.keys(body)).not.toContain('database');
  });
});
