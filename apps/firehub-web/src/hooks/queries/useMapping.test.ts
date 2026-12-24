/**
 * WD-129: 매핑 저장이 지식 모델 삭제 확인 창의 매핑 사용처 캐시를 무효화하는지 검증한다.
 * 사용자가 "매핑에서 먼저 빼 주세요" 안내를 따라 매핑을 고쳐 저장한 뒤 편집기로 돌아왔을 때, 낡은 "사용 중" 캐시가
 * 확인 버튼을 계속 막으면 되돌릴 길이 없다(서버 409 와 달리 화면이 스스로 풀지 못한다).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mappingApi } from '@/api/mapping';
import type { BindOntologyResponse, MappingResponse } from '@/types/mapping';

import { useActivateMapping, useBindOntology, useMapping, useSaveMapping } from './useMapping';
import { mappingUsageQueryKey } from './useOntologyElement';
import { REVIEW_ITEMS_QUERY_KEY } from './useReviewItems';

vi.mock('@/api/mapping', () => ({
  mappingApi: { getMapping: vi.fn(), saveMapping: vi.fn(), activateMapping: vi.fn(), bindOntology: vi.fn() },
}));

describe('useSaveMapping', () => {
  it('저장에 성공하면 모든 온톨로지의 매핑 사용처 캐시를 무효화한다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // 바인딩된 온톨로지 id 를 저장 훅은 모른다 — 서로 다른 두 온톨로지의 사용처가 모두 무효화돼야 한다.
    queryClient.setQueryData(mappingUsageQueryKey(1), { entityTypes: {}, properties: {}, relations: {} });
    queryClient.setQueryData(mappingUsageQueryKey(2), { entityTypes: {}, properties: {}, relations: {} });
    const saved: MappingResponse = {
      datasetId: 5,
      ontologyId: 1,
      spec: { entities: [], relations: [] },
      status: 'draft',
    };
    vi.mocked(mappingApi.saveMapping).mockResolvedValue({ data: saved } as Awaited<
      ReturnType<typeof mappingApi.saveMapping>
    >);

    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useSaveMapping(5), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ entities: [], relations: [] });
    });

    expect(queryClient.getQueryState(mappingUsageQueryKey(1))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(mappingUsageQueryKey(2))?.isInvalidated).toBe(true);
  });
});

/** WD-1792 리뷰 후속: 저장·활성화 전에 떠난 조회가 응답보다 늦게 도착해도 옛 값이 응답을 덮으면 안 된다. */
describe('저장·활성화 응답과 늦은 조회', () => {
  const body = (status: MappingResponse['status'], nameColumn: string): MappingResponse => ({
    datasetId: 5,
    ontologyId: 1,
    spec: { entities: [{ entityType: 'Incident', nameColumn, properties: [] }], relations: [] },
    status,
  });
  type Reply = Awaited<ReturnType<typeof mappingApi.getMapping>>;

  it.each([
    ['저장', 'draft'],
    ['활성화', 'active'],
  ] as const)('%s 전에 떠난 매핑 조회가 뒤늦게 도착해도 응답 값이 남고, 매핑을 다시 읽는다', async (label, status) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body('draft', 'old') } as Reply);
    vi.mocked(mappingApi.saveMapping).mockResolvedValue({ data: body(status, 'new') } as Reply);
    vi.mocked(mappingApi.activateMapping).mockResolvedValue({ data: body(status, 'new') } as Reply);
    const { result } = renderHook(
      () => ({ mapping: useMapping(5), save: useSaveMapping(5), activate: useActivateMapping(5) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.mapping.data?.spec.entities[0].nameColumn).toBe('old'));

    // 두 번째 조회는 붙잡아 두고, 끊은 뒤 다시 읽는 세 번째 조회는 그사이 밖에서 바뀐 값을 준다
    let replyLate: (reply: Reply) => void = () => {};
    let replyFresh: (reply: Reply) => void = () => {};
    vi.mocked(mappingApi.getMapping)
      .mockReturnValueOnce(new Promise((resolve) => (replyLate = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (replyFresh = resolve)));
    act(() => void queryClient.invalidateQueries({ queryKey: ['datasets', 5, 'mapping'] }));
    await act(async () => {
      if (label === '저장') await result.current.save.mutateAsync({ entities: [], relations: [] });
      else await result.current.activate.mutateAsync();
    });
    await act(async () => replyLate({ data: body('draft', 'old') } as Reply));

    // 늦은 응답이 캐시를 덮지 않았는지는 바로 보고, 화면 값은 구독 알림이 다음 타이머에 그려지므로 기다린다
    expect(queryClient.getQueryData(['datasets', 5, 'mapping'])).toEqual(body(status, 'new'));
    await waitFor(() => expect(result.current.mapping.data).toEqual(body(status, 'new')));
    // 끊은 조회가 더 새 값을 가져오던 것일 수 있으므로 다시 읽는다
    await act(async () => replyFresh({ data: body(status, 'newer') } as Reply));
    await waitFor(() => expect(result.current.mapping.data).toEqual(body(status, 'newer')));
  });
});

/**
 * WD-184: 다른 모델로 다시 연결하면 백엔드가 이전 모델 기준 매핑을 지운다. 캐시된 옛 매핑이 새 모델 아래에 남아 보이지 않게
 * 매핑·사용처 캐시를 무효화하고, 결과를 돌려주어 호출부가 삭제 안내를 띄울 수 있어야 한다.
 */
describe('useBindOntology', () => {
  function setup(response: BindOntologyResponse | undefined) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['datasets', 5, 'ontology-binding'], { datasetId: 5, ontologyId: 1 });
    queryClient.setQueryData(['datasets', 5, 'mapping'], { datasetId: 5, ontologyId: 1 });
    queryClient.setQueryData(mappingUsageQueryKey(1), { entityTypes: {}, properties: {}, relations: {} });
    vi.mocked(mappingApi.bindOntology).mockResolvedValue({ data: response } as Awaited<
      ReturnType<typeof mappingApi.bindOntology>
    >);
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useBindOntology(5), { wrapper });
    return { queryClient, result };
  }

  it('매핑이 지워지면 바인딩·매핑·사용처 캐시를 모두 무효화하고 결과를 돌려준다', async () => {
    const response: BindOntologyResponse = {
      datasetId: 5, ontologyId: 2, mappingRemoved: true, previousOntologyId: 1, previousOntologyName: '건물',
    };
    const { queryClient, result } = setup(response);
    let returned: BindOntologyResponse | null = null;
    await act(async () => {
      returned = await result.current.mutateAsync(2);
    });
    expect(returned).toEqual(response);
    expect(queryClient.getQueryState(['datasets', 5, 'ontology-binding'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['datasets', 5, 'mapping'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(mappingUsageQueryKey(1))?.isInvalidated).toBe(true);
  });

  it('지운 매핑이 없으면 매핑 캐시는 그대로 두고, 본문이 없으면 null 을 돌려준다', async () => {
    const { queryClient, result } = setup(undefined);
    let returned: BindOntologyResponse | null | undefined;
    await act(async () => {
      returned = await result.current.mutateAsync(1);
    });
    expect(returned).toBeNull();
    expect(queryClient.getQueryState(['datasets', 5, 'ontology-binding'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['datasets', 5, 'mapping'])?.isInvalidated).toBe(false);
  });

  it('WD-1770: 연결하면 AI 검수 목록 캐시를 무효화한다 — 매핑이 지워지지 않은 첫 연결에서도', async () => {
    const { queryClient, result } = setup(undefined);
    // 캐시된 「온톨로지를 연결하세요」 사유가 남으면 연결한 뒤에도 승인 버튼이 잠겨 보인다.
    queryClient.setQueryData([REVIEW_ITEMS_QUERY_KEY, 'pending'], []);
    await act(async () => {
      await result.current.mutateAsync(1);
    });
    expect(queryClient.getQueryState([REVIEW_ITEMS_QUERY_KEY, 'pending'])?.isInvalidated).toBe(true);
  });
});
