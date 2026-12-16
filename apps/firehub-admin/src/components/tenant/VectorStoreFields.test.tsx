import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { type FieldPath, FormProvider, useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';

import { VectorStoreFields } from '@/components/tenant/VectorStoreFields';
import type { CreateTenantFormData } from '@/lib/validations/tenant';

// 네트워크를 만들지 않는다 — 전용 Qdrant 지원 여부는 고정 응답, 연결 확인은 호출하지 않는다(WD-1578).
vi.mock('@/api/tenants', () => ({
  tenantsApi: {
    vectorStoreOptions: vi.fn().mockResolvedValue({ data: { dedicatedSupported: true } }),
    testVectorStore: vi.fn(),
  },
}));

/** setError 로 넣는 가짜 오류 문구 — 컴포넌트는 이 문구를 오류 노드에 그대로 보여 준다. */
const ERROR_TEXT = '잘못된 입력입니다.';

/** 세 칸의 라벨·자기 오류 노드 id·오류 출처 필드명. */
const FIELDS = [
  { label: 'Qdrant 호스트', errorId: 'vector-store-host-error', path: 'vectorStore.host' },
  { label: 'gRPC 포트', errorId: 'vector-store-grpc-port-error', path: 'vectorStore.grpcPort' },
  { label: 'Qdrant API 키', errorId: 'vector-store-api-key-error', path: 'vectorStore.apiKey' },
] as const;

/**
 * 오류를 넣어 볼 폼 하네스 — defaultValues 는 테넌트 생성 폼과 같게 두되 「전용 Qdrant 사용」을
 * 켜 두고, 마운트 직후 useEffect 에서 errorPaths 칸에 오류를 넣은 뒤 FormProvider 로 VectorStoreFields 를
 * 감싼다(WD-1578). 섹션 칸은 `enabled` 일 때만 그려지므로 꺼 두면 검사할 칸이 없다.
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
      vectorStore: { enabled: true, host: '', grpcPort: '', tls: false, apiKey: '' },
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
      <VectorStoreFields />
    </FormProvider>
  );
}

/** 벡터 저장소 칸이 그려진 뒤 돌려준다 — 전용 Qdrant 지원 여부 조회가 끝나기 전은 섹션이 null 이다. */
async function renderFields(errorPaths?: FieldPath<CreateTenantFormData>[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <Harness errorPaths={errorPaths} />
    </QueryClientProvider>,
  );
  await screen.findByLabelText('Qdrant 호스트');
  return view;
}

/** 칸에 오류 속성이 붙지 않고 오류 노드도 없다 — 속성 조건과 오류 노드 표시 조건이 같은 식임을 지킨다. */
function expectNoError(field: (typeof FIELDS)[number]) {
  const input = screen.getByLabelText(field.label);
  expect(input).not.toHaveAttribute('aria-invalid');
  expect(input).not.toHaveAttribute('aria-describedby');
  expect(document.getElementById(field.errorId)).not.toBeInTheDocument();
}

describe('벡터 저장소 오류 칸의 aria 연결(WD-1578)', () => {
  it('오류가 뜬 칸이 오류 문구에 aria 로 연결된다', async () => {
    await renderFields(FIELDS.map((field) => field.path));
    for (const field of FIELDS) {
      const input = screen.getByLabelText(field.label);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAttribute('aria-describedby', field.errorId);
      // aria-describedby 가 가리키는 노드가 실제로 DOM 에 있어야 끊긴 참조가 아니다.
      expect(document.getElementById(field.errorId)).toBeInTheDocument();
    }
    // 세 칸의 오류 문구가 모두 실제로 그려져 있다(같은 문구를 쓰므로 개수로 센다).
    expect(screen.getAllByText(ERROR_TEXT)).toHaveLength(FIELDS.length);
  });

  it('오류가 없으면 속성이 없다', async () => {
    await renderFields();
    for (const field of FIELDS) expectNoError(field);
    expect(screen.queryByText(ERROR_TEXT)).not.toBeInTheDocument();
  });

  it('부분 오류 — API 키만 오류면 API 키 칸만 속성이 붙는다', async () => {
    await renderFields(['vectorStore.apiKey']);
    const apiKey = screen.getByLabelText('Qdrant API 키');
    expect(apiKey).toHaveAttribute('aria-invalid', 'true');
    expect(apiKey).toHaveAttribute('aria-describedby', 'vector-store-api-key-error');
    expect(document.getElementById('vector-store-api-key-error')).toBeInTheDocument();

    // 오류 없는 칸엔 속성이 붙지 않는다 — 붙으면 가리키는 노드가 없어 끊긴 참조가 된다.
    for (const field of FIELDS) {
      if (field.errorId === 'vector-store-api-key-error') continue;
      expectNoError(field);
    }
  });
});
