/**
 * WD-129: 매핑 저장이 지식 모델 삭제 확인 창의 매핑 사용처 캐시를 무효화하는지 검증한다.
 * 사용자가 "매핑에서 먼저 빼 주세요" 안내를 따라 매핑을 고쳐 저장한 뒤 편집기로 돌아왔을 때, 낡은 "사용 중" 캐시가
 * 확인 버튼을 계속 막으면 되돌릴 길이 없다(서버 409 와 달리 화면이 스스로 풀지 못한다).
 */
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mappingApi } from '@/api/mapping';
import type { BindOntologyResponse, MappingResponse } from '@/types/mapping';

import {
  mappingFreshness,
  useActivateMapping,
  useBinding,
  useBindOntology,
  useMapping,
  useMappingInDoubt,
  useSaveMapping,
} from './useMapping';
import { mappingUsageQueryKey } from './useOntologyElement';
import { REVIEW_ITEMS_QUERY_KEY } from './useReviewItems';

vi.mock('@/api/mapping', () => ({
  mappingApi: {
    getMapping: vi.fn(),
    getBinding: vi.fn(),
    saveMapping: vi.fn(),
    activateMapping: vi.fn(),
    bindOntology: vi.fn(),
  },
}));

/** 훅을 띄울 쿼리 클라이언트와 Provider — 실패를 바로 보게 재시도를 끈다 */
function createQueryHarness() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  return { queryClient, wrapper };
}

// 호출 수를 세는 시험이 있어 앞 시험의 호출 기록·남은 Once 응답을 지운다
beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(() => {
  onlineManager.setOnline(true);
});

/** WD-1899: 화면의 매핑이 최신인지 가르는 판정 — 위 조건부터 처음 맞는 것이 이긴다 */
describe('mappingFreshness (WD-1899)', () => {
  const saved: MappingResponse = {
    datasetId: 5,
    ontologyId: 1,
    spec: { entities: [], relations: [] },
    status: 'draft',
    updatedAt: '2026-12-24T01:00:00.000001',
  };

  it.each([
    ['받은 매핑', saved, false, 'idle', false, 'verified'],
    ['받은 「없음」', null, false, 'idle', false, 'verified'],
    ['다시 읽는 중', saved, false, 'fetching', false, 'checking'],
    ['실패 뒤 다시 읽는 중', saved, true, 'fetching', false, 'checking'],
    ['오프라인으로 멈춤', saved, true, 'paused', false, 'paused'],
    ['다시 읽기 실패', saved, true, 'idle', false, 'failed'],
    ['최신인지 모름 표시', saved, false, 'idle', true, 'failed'],
    ['아직 값 없음', undefined, false, 'idle', false, 'checking'],
    ['최신인지 모름 표시가 있어도 다시 읽는 중', saved, false, 'fetching', true, 'checking'],
  ] as const)('%s', (_name, data, isError, fetchStatus, inDoubt, expected) => {
    expect(mappingFreshness({ data, isError, fetchStatus }, inDoubt)).toBe(expected);
  });
});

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
      updatedAt: '2026-12-24T01:00:00.000001',
    };
    vi.mocked(mappingApi.saveMapping).mockResolvedValue({ data: saved } as Awaited<
      ReturnType<typeof mappingApi.saveMapping>
    >);

    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useSaveMapping(5), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ spec: { entities: [], relations: [] }, base: null });
    });

    expect(queryClient.getQueryState(mappingUsageQueryKey(1))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(mappingUsageQueryKey(2))?.isInvalidated).toBe(true);
  });
});

/** WD-1887: 화면이 보고 있던 매핑을 기준으로 저장하고, 그사이 바뀌었으면(409 EDIT_CONFLICT) 다시 읽는다. */
describe('useSaveMapping — 기준 버전과 편집 충돌(WD-1887)', () => {
  type Reply = Awaited<ReturnType<typeof mappingApi.getMapping>>;
  const spec = { entities: [], relations: [] };
  const base: MappingResponse = {
    datasetId: 5,
    ontologyId: 1,
    spec,
    status: 'active',
    updatedAt: '2026-12-24T01:00:00.123456',
  };

  /** 저장 본문을 돌려준다 */
  async function sentBody(from: MappingResponse | null) {
    const { wrapper } = createQueryHarness();
    vi.mocked(mappingApi.saveMapping).mockResolvedValue({ data: base } as Reply);
    const { result } = renderHook(() => useSaveMapping(5), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ spec, base: from });
    });
    return vi.mocked(mappingApi.saveMapping).mock.calls[0][1];
  }

  it('보고 있던 매핑이 있으면 그 updatedAt 을 글자 그대로 싣는다', async () => {
    expect(await sentBody(base)).toStrictEqual({ ...spec, expectedUpdatedAt: '2026-12-24T01:00:00.123456' });
  });

  it('보고 있던 매핑이 없으면 expectedAbsent 만 싣는다', async () => {
    expect(await sentBody(null)).toStrictEqual({ ...spec, expectedAbsent: true });
  });

  /** 매핑·연결을 읽어 둔 뒤 저장이 주어진 오류로 실패하게 한다 */
  async function failSave(status: number, code?: string) {
    const { wrapper } = createQueryHarness();
    vi.mocked(mappingApi.getMapping).mockResolvedValue({ data: base } as Reply);
    vi.mocked(mappingApi.getBinding).mockResolvedValue({ data: { datasetId: 5, ontologyId: 1 } } as Awaited<
      ReturnType<typeof mappingApi.getBinding>
    >);
    const error = { isAxiosError: true, response: { status, data: { code } } };
    vi.mocked(mappingApi.saveMapping).mockRejectedValue(error);
    const { result } = renderHook(() => ({ binding: useBinding(5), mapping: useMapping(5), save: useSaveMapping(5) }), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.binding.data).toBeDefined();
      expect(result.current.mapping.data).toBeDefined();
    });
    await act(async () => {
      await expect(result.current.save.mutateAsync({ spec, base })).rejects.toBe(error);
    });
  }

  it('409 EDIT_CONFLICT 면 매핑과 연결을 다시 읽는다', async () => {
    await failSave(409, 'EDIT_CONFLICT');
    expect(mappingApi.getMapping).toHaveBeenCalledTimes(2);
    expect(mappingApi.getBinding).toHaveBeenCalledTimes(2);
  });

  // 다른 사람이 재연결해 매핑이 지워졌을 때: 매핑의 「없음」이 먼저 와도 연결을 받기 전에 저장이 끝나면 옛 연결 기준 편집의 저장이 풀린다
  it('409 EDIT_CONFLICT 뒤 연결 다시 읽기가 늦으면 그동안 저장 중으로 남는다', async () => {
    const { wrapper } = createQueryHarness();
    type Binding = Awaited<ReturnType<typeof mappingApi.getBinding>>;
    let replyBinding: (reply: Binding) => void = () => {};
    vi.mocked(mappingApi.getBinding)
      .mockResolvedValueOnce({ data: { datasetId: 5, ontologyId: 1 } } as Binding)
      .mockReturnValueOnce(new Promise((resolve) => (replyBinding = resolve)));
    vi.mocked(mappingApi.getMapping)
      .mockResolvedValueOnce({ data: base } as Reply)
      .mockRejectedValue({ isAxiosError: true, response: { status: 404 } });
    const error = { isAxiosError: true, response: { status: 409, data: { code: 'EDIT_CONFLICT' } } };
    vi.mocked(mappingApi.saveMapping).mockRejectedValue(error);
    const { result } = renderHook(() => ({ binding: useBinding(5), mapping: useMapping(5), save: useSaveMapping(5) }), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.binding.data).toBeDefined();
      expect(result.current.mapping.data).toBeDefined();
    });
    let rejected: unknown;
    let finished: Promise<void> = Promise.resolve();
    act(() => {
      finished = result.current.save.mutateAsync({ spec, base }).then(
        () => {},
        (e: unknown) => {
          rejected = e;
        },
      );
    });

    // 매핑은 「없음」으로 이미 왔고 연결만 남았다
    await waitFor(() => expect(result.current.mapping.data).toBeNull());
    expect(result.current.save.isPending).toBe(true);
    expect(rejected).toBeUndefined();

    await act(async () => replyBinding({ data: { datasetId: 5, ontologyId: 1 } } as Binding));
    await act(() => finished);
    expect(rejected).toBe(error);
    await waitFor(() => expect(result.current.save.isPending).toBe(false));
  });

  // 다시 읽기가 실패해도 저장이 받는 오류는 원래 409 다
  it('409 EDIT_CONFLICT 뒤 다시 읽기가 모두 실패해도 원래 오류로 끝난다', async () => {
    const { wrapper } = createQueryHarness();
    vi.mocked(mappingApi.getBinding)
      .mockResolvedValueOnce({ data: { datasetId: 5, ontologyId: 1 } } as Awaited<ReturnType<typeof mappingApi.getBinding>>)
      .mockRejectedValue(new Error('network'));
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: base } as Reply).mockRejectedValue(new Error('network'));
    const error = { isAxiosError: true, response: { status: 409, data: { code: 'EDIT_CONFLICT' } } };
    vi.mocked(mappingApi.saveMapping).mockRejectedValue(error);
    const { result } = renderHook(() => ({ binding: useBinding(5), mapping: useMapping(5), save: useSaveMapping(5) }), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.binding.data).toBeDefined();
      expect(result.current.mapping.data).toBeDefined();
    });

    await act(async () => {
      await expect(result.current.save.mutateAsync({ spec, base })).rejects.toBe(error);
    });

    expect(mappingApi.getBinding).toHaveBeenCalledTimes(2);
    expect(mappingApi.getMapping).toHaveBeenCalledTimes(2);
  });

  it.each([
    [400, undefined],
    [409, 'OTHER'],
    [500, undefined],
  ])('%s(%s) 로 실패하면 다시 읽지 않는다', async (status, code) => {
    await failSave(status, code);
    expect(mappingApi.getMapping).toHaveBeenCalledTimes(1);
    expect(mappingApi.getBinding).toHaveBeenCalledTimes(1);
  });
});

/** WD-1887 리뷰 후속: 활성화도 보고 있던 버전을 보내고, 거절되면 저장과 같이 다시 읽는다. */
describe('useActivateMapping — 기준 버전과 편집 충돌(WD-1887)', () => {
  type Reply = Awaited<ReturnType<typeof mappingApi.getMapping>>;
  const base: MappingResponse = {
    datasetId: 5,
    ontologyId: 1,
    spec: { entities: [], relations: [] },
    status: 'draft',
    updatedAt: '2026-12-24T01:00:00.123456',
  };

  it.each([
    [409, 'EDIT_CONFLICT', 2],
    [409, undefined, 1],
    [400, undefined, 1],
  ])('%s(%s) 로 실패하면 매핑·연결 조회는 모두 %s번이다', async (status, code, reads) => {
    const { wrapper } = createQueryHarness();
    vi.mocked(mappingApi.getMapping).mockResolvedValue({ data: base } as Reply);
    vi.mocked(mappingApi.getBinding).mockResolvedValue({ data: { datasetId: 5, ontologyId: 1 } } as Awaited<
      ReturnType<typeof mappingApi.getBinding>
    >);
    const error = { isAxiosError: true, response: { status, data: { code } } };
    vi.mocked(mappingApi.activateMapping).mockRejectedValue(error);
    const { result } = renderHook(
      () => ({ binding: useBinding(5), mapping: useMapping(5), activate: useActivateMapping(5) }),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.binding.data).toBeDefined();
      expect(result.current.mapping.data).toBeDefined();
    });

    await act(async () => {
      await expect(result.current.activate.mutateAsync(base)).rejects.toBe(error);
    });

    expect(mappingApi.activateMapping).toHaveBeenCalledWith(5, '2026-12-24T01:00:00.123456');
    expect(mappingApi.getMapping).toHaveBeenCalledTimes(reads);
    expect(mappingApi.getBinding).toHaveBeenCalledTimes(reads);
  });
});

/** WD-1792 리뷰 후속: 저장·활성화 전에 떠난 조회가 응답보다 늦게 도착해도 옛 값이 응답을 덮으면 안 된다. */
describe('저장·활성화 응답과 늦은 조회', () => {
  const body = (status: MappingResponse['status'], nameColumn: string): MappingResponse => ({
    datasetId: 5,
    ontologyId: 1,
    spec: { entities: [{ entityType: 'Incident', nameColumn, properties: [] }], relations: [] },
    status,
    updatedAt: '2026-12-24T01:00:00.000001',
  });
  type Reply = Awaited<ReturnType<typeof mappingApi.getMapping>>;

  it.each([
    ['저장', 'draft'],
    ['활성화', 'active'],
  ] as const)('%s 전에 떠난 매핑 조회가 뒤늦게 도착해도 응답 값이 남고, 매핑을 다시 읽는다', async (label, status) => {
    const { queryClient, wrapper } = createQueryHarness();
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
      if (label === '저장') await result.current.save.mutateAsync({ spec: { entities: [], relations: [] }, base: null });
      else await result.current.activate.mutateAsync(body('draft', 'old'));
    });
    await act(async () => replyLate({ data: body('draft', 'old') } as Reply));

    // 늦은 응답이 캐시를 덮지 않았는지는 바로 보고, 화면 값은 구독 알림이 다음 타이머에 그려지므로 기다린다
    expect(queryClient.getQueryData(['datasets', 5, 'mapping'])).toEqual(body(status, 'new'));
    await waitFor(() => expect(result.current.mapping.data).toEqual(body(status, 'new')));
    // 끊은 조회가 더 새 값을 가져오던 것일 수 있으므로 다시 읽는다
    await act(async () => replyFresh({ data: body(status, 'newer') } as Reply));
    await waitFor(() => expect(result.current.mapping.data).toEqual(body(status, 'newer')));
  });

  // ---- WD-1845: 요청 중에 끝난 조회(밖의 변경)를 늦은 응답이 덮지 않는다 ----

  /** 'old' 를 읽어 둔 뒤 저장·활성화 요청을 붙잡아 놓은 상태를 만든다. */
  async function startHeldRequest(label: '저장' | '활성화', status: MappingResponse['status']) {
    const { queryClient, wrapper } = createQueryHarness();
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body('draft', 'old') } as Reply);
    let reply: (reply: Reply) => void = () => {};
    const held = new Promise<Reply>((resolve) => (reply = resolve));
    const request = label === '저장' ? mappingApi.saveMapping : mappingApi.activateMapping;
    vi.mocked(request).mockReturnValueOnce(held);
    const { result } = renderHook(
      () => ({ mapping: useMapping(5), inDoubt: useMappingInDoubt(5), save: useSaveMapping(5), activate: useActivateMapping(5) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.mapping.data?.spec.entities[0].nameColumn).toBe('old'));

    const progress: { done: boolean; value?: MappingResponse } = { done: false };
    let finished: Promise<void> = Promise.resolve();
    act(() => {
      const pending =
        label === '저장'
          ? result.current.save.mutateAsync({ spec: { entities: [], relations: [] }, base: null })
          : result.current.activate.mutateAsync(body('draft', 'old'));
      finished = pending.then((value) => {
        progress.done = true;
        progress.value = value;
      });
    });
    await waitFor(() => expect(request).toHaveBeenCalled());

    return {
      progress,
      inDoubt: () => result.current.inDoubt,
      cached: () => queryClient.getQueryData(['datasets', 5, 'mapping']),
      /** 요청 중에 매핑 조회가 한 번 끝난 상황 */
      refetch: () => act(() => queryClient.invalidateQueries({ queryKey: ['datasets', 5, 'mapping'] })),
      /** 요청 중에 매핑 조회가 떠난 상황 — 끝나기를 기다리지 않는다 */
      startRefetch: () =>
        act(() => {
          void queryClient.invalidateQueries({ queryKey: ['datasets', 5, 'mapping'] });
        }),
      respond: () => act(async () => reply({ data: body(status, 'new') } as Reply)),
      finish: () => act(() => finished),
    };
  }

  const requests = [
    ['저장', 'draft'],
    ['활성화', 'active'],
  ] as const;

  it.each(requests)('%s 요청하는 사이 끝난 조회가 다른 값을 가져왔으면 응답이 덮지 않고 다시 읽는다', async (label, status) => {
    const held = await startHeldRequest(label, status);
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body('draft', 'outside') } as Reply);
    await held.refetch();
    expect(held.cached()).toEqual(body('draft', 'outside'));
    let replyFresh: (reply: Reply) => void = () => {};
    vi.mocked(mappingApi.getMapping).mockReturnValueOnce(new Promise((resolve) => (replyFresh = resolve)));

    await held.respond();

    await waitFor(() => expect(mappingApi.getMapping).toHaveBeenCalledTimes(3));
    expect(held.cached()).toEqual(body('draft', 'outside'));
    // 다시 읽기가 끝나기 전에는 저장을 마친 것으로 보지 않는다
    expect(held.progress.done).toBe(false);
    await act(async () => replyFresh({ data: body('draft', 'outside2') } as Reply));
    await held.finish();
    expect(held.cached()).toEqual(body('draft', 'outside2'));
    expect(held.progress.value).toEqual(body(status, 'new'));
  });

  it.each(requests)('%s 요청하는 사이 끝난 조회가 요청 전과 같은 값이면 응답이 남는다', async (label, status) => {
    const held = await startHeldRequest(label, status);
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body('draft', 'old') } as Reply);
    await held.refetch();

    await held.respond();
    await held.finish();

    expect(held.cached()).toEqual(body(status, 'new'));
  });

  it.each(requests)('%s 요청하는 사이 끝난 조회가 이미 응답과 같은 값이면 그대로 둔다', async (label, status) => {
    const held = await startHeldRequest(label, status);
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body(status, 'new') } as Reply);
    await held.refetch();

    await held.respond();
    await held.finish();

    expect(held.cached()).toEqual(body(status, 'new'));
    expect(mappingApi.getMapping).toHaveBeenCalledTimes(2);
  });

  it.each(requests)('%s 뒤 다시 읽기가 실패해도 끝나고, 새로 받을 때까지 최신인지 모르는 상태로 남는다', async (label, status) => {
    const held = await startHeldRequest(label, status);
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body('draft', 'outside') } as Reply);
    await held.refetch();
    vi.mocked(mappingApi.getMapping).mockRejectedValueOnce(new Error('network'));

    await held.respond();
    await held.finish();

    expect(mappingApi.getMapping).toHaveBeenCalledTimes(3);
    expect(held.progress.done).toBe(true);
    expect(held.cached()).toEqual(body('draft', 'outside'));
    await waitFor(() => expect(held.inDoubt()).toBe(true));
    // 같은 값이라도 새로 받으면 풀린다
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body('draft', 'outside') } as Reply);
    await held.refetch();
    await waitFor(() => expect(held.inDoubt()).toBe(false));
  });

  it.each(requests)('%s 직후 오프라인이 돼 다시 읽기가 멈추면 연결될 때까지 최신인지 모르는 상태로 남는다', async (label, status) => {
    const held = await startHeldRequest(label, status);
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body('draft', 'outside') } as Reply);
    await held.refetch();
    act(() => onlineManager.setOnline(false));

    await held.respond();
    await held.finish();

    expect(mappingApi.getMapping).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(held.inDoubt()).toBe(true));
    vi.mocked(mappingApi.getMapping).mockResolvedValue({ data: body('draft', 'outside2') } as Reply);
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(held.inDoubt()).toBe(false));
    expect(held.cached()).toEqual(body('draft', 'outside2'));
  });

  it.each(requests)('%s 응답이 끊은 조회를 다시 읽다 실패해도 최신인지 모르는 상태로 남는다', async (label, status) => {
    const held = await startHeldRequest(label, status);
    // 밖의 변경을 알리는 조회가 응답이 올 때까지 끝나지 않는다
    vi.mocked(mappingApi.getMapping).mockReturnValueOnce(new Promise(() => {}));
    held.startRefetch();
    await waitFor(() => expect(mappingApi.getMapping).toHaveBeenCalledTimes(2));
    vi.mocked(mappingApi.getMapping).mockRejectedValueOnce(new Error('network'));

    await held.respond();
    await held.finish();

    await waitFor(() => expect(mappingApi.getMapping).toHaveBeenCalledTimes(3));
    expect(held.cached()).toEqual(body(status, 'new'));
    await waitFor(() => expect(held.inDoubt()).toBe(true));
  });

  it.each(requests)('%s 응답 전에 밖의 변경을 알리는 조회가 실패했으면 응답 뒤 다시 읽는다', async (label, status) => {
    const held = await startHeldRequest(label, status);
    vi.mocked(mappingApi.getMapping).mockRejectedValueOnce(new Error('network'));
    await held.refetch();
    vi.mocked(mappingApi.getMapping).mockResolvedValueOnce({ data: body('draft', 'outside') } as Reply);

    await held.respond();
    await held.finish();

    await waitFor(() => expect(held.cached()).toEqual(body('draft', 'outside')));
    await waitFor(() => expect(held.inDoubt()).toBe(false));
  });

  it.each(requests)('%s 응답 전에 오프라인으로 멈춘 조회를 버리지 않고, 연결되면 다시 읽는다', async (label, status) => {
    const held = await startHeldRequest(label, status);
    act(() => onlineManager.setOnline(false));
    held.startRefetch();

    await held.respond();
    await held.finish();

    expect(held.cached()).toEqual(body(status, 'new'));
    await waitFor(() => expect(held.inDoubt()).toBe(true));
    vi.mocked(mappingApi.getMapping).mockResolvedValue({ data: body('draft', 'outside') } as Reply);
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(held.cached()).toEqual(body('draft', 'outside')));
  });
});

/** WD-1845: 연결의 온톨로지가 바뀌면 캐시된 매핑(없음=null 포함)은 옛 연결 기준이라 다시 읽어야 한다. */
describe('useBinding', () => {
  type Binding = Awaited<ReturnType<typeof mappingApi.getBinding>>;
  type Reply = Awaited<ReturnType<typeof mappingApi.getMapping>>;
  const binding = (ontologyId: number) => ({ data: { datasetId: 5, ontologyId } }) as Binding;
  const notFound = { isAxiosError: true, response: { status: 404 } };

  async function setup() {
    const { queryClient, wrapper } = createQueryHarness();
    const { result } = renderHook(() => ({ binding: useBinding(5), mapping: useMapping(5) }), { wrapper });
    await waitFor(() => {
      expect(result.current.binding.data?.ontologyId).toBe(1);
      expect(result.current.mapping.data).toBeNull();
    });
    const refetchBinding = () =>
      act(() => queryClient.invalidateQueries({ queryKey: ['datasets', 5, 'ontology-binding'] }));
    return { queryClient, result, refetchBinding };
  }

  it('연결의 온톨로지가 바뀌면 매핑을 다시 읽는다 — 매핑이 없던(null) 데이터셋도', async () => {
    vi.mocked(mappingApi.getBinding).mockResolvedValueOnce(binding(1)).mockResolvedValue(binding(2));
    vi.mocked(mappingApi.getMapping).mockRejectedValueOnce(notFound);
    const { queryClient, result, refetchBinding } = await setup();
    let replyMapping: (reply: Reply) => void = () => {};
    vi.mocked(mappingApi.getMapping).mockReturnValueOnce(new Promise((resolve) => (replyMapping = resolve)));

    await refetchBinding();

    // 새 연결이 화면에 보일 때 매핑은 이미 다시 읽는 중이다
    await waitFor(() => expect(result.current.binding.data?.ontologyId).toBe(2));
    expect(queryClient.isFetching({ queryKey: ['datasets', 5, 'mapping'] })).toBe(1);
    const next: MappingResponse = {
      datasetId: 5,
      ontologyId: 2,
      spec: { entities: [], relations: [] },
      status: 'draft',
      updatedAt: '2026-12-24T01:00:00.000001',
    };
    await act(async () => replyMapping({ data: next } as Reply));
    await waitFor(() => expect(result.current.mapping.data).toEqual(next));
  });

  it('온톨로지가 그대로면 매핑을 다시 읽지 않는다', async () => {
    vi.mocked(mappingApi.getBinding).mockResolvedValue(binding(1));
    vi.mocked(mappingApi.getMapping).mockRejectedValue(notFound);
    const { refetchBinding } = await setup();

    await refetchBinding();

    expect(mappingApi.getBinding).toHaveBeenCalledTimes(2);
    expect(mappingApi.getMapping).toHaveBeenCalledTimes(1);
  });

  it('첫 조회에서는 매핑을 무효화하지 않는다', async () => {
    const { queryClient, wrapper } = createQueryHarness();
    // 매핑만 캐시에 있고 연결은 처음 읽는 상태. 매핑 조회를 함께 올리면 진행 중인 GET 이 무효화를 가려 버린다.
    queryClient.setQueryData(['datasets', 5, 'mapping'], null);
    vi.mocked(mappingApi.getBinding).mockResolvedValue(binding(1));
    const { result } = renderHook(() => useBinding(5), { wrapper });

    await waitFor(() => expect(result.current.data?.ontologyId).toBe(1));

    expect(queryClient.getQueryState(['datasets', 5, 'mapping'])?.isInvalidated).toBe(false);
  });

  it('매핑의 첫 조회가 진행 중일 때 온톨로지가 바뀌면 그 요청을 끊고 다시 읽는다', async () => {
    const { queryClient, wrapper } = createQueryHarness();
    const mappingOf = (ontologyId: number): MappingResponse => ({
      datasetId: 5,
      ontologyId,
      spec: { entities: [], relations: [] },
      status: 'draft',
      updatedAt: '2026-12-24T01:00:00.000001',
    });
    vi.mocked(mappingApi.getBinding).mockResolvedValueOnce(binding(1)).mockResolvedValue(binding(2));
    let replyOld: (reply: Reply) => void = () => {};
    vi.mocked(mappingApi.getMapping)
      .mockReturnValueOnce(new Promise((resolve) => (replyOld = resolve)))
      .mockResolvedValue({ data: mappingOf(2) } as Reply);
    const { result } = renderHook(() => ({ binding: useBinding(5), mapping: useMapping(5) }), { wrapper });
    await waitFor(() => expect(result.current.binding.data?.ontologyId).toBe(1));
    expect(result.current.mapping.data).toBeUndefined();

    await act(() => queryClient.invalidateQueries({ queryKey: ['datasets', 5, 'ontology-binding'] }));

    await waitFor(() => expect(mappingApi.getMapping).toHaveBeenCalledTimes(2));
    // 옛 연결 기준 응답이 뒤늦게 도착해도 캐시에 들어가지 않는다
    await act(async () => replyOld({ data: mappingOf(1) } as Reply));
    await waitFor(() => expect(result.current.mapping.data).toEqual(mappingOf(2)));
    expect(queryClient.getQueryData(['datasets', 5, 'mapping'])).toEqual(mappingOf(2));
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
      returned = await result.current.mutateAsync({ ontologyId: 2, base: { ontologyId: 1 } });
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
      returned = await result.current.mutateAsync({ ontologyId: 1, base: { ontologyId: 1 } });
    });
    expect(returned).toBeNull();
    expect(queryClient.getQueryState(['datasets', 5, 'ontology-binding'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['datasets', 5, 'mapping'])?.isInvalidated).toBe(false);
  });

  const BINDING = ['datasets', 5, 'ontology-binding'];
  const MAPPING = ['datasets', 5, 'mapping'];

  it('연결하면 다시 읽기를 기다리지 않고 새 연결을 캐시에 넣는다 — 응답 본문이 없어도 (WD-1892)', async () => {
    const { queryClient, result } = setup(undefined);
    await act(async () => {
      await result.current.mutateAsync({ ontologyId: 2, base: { ontologyId: 1 } });
    });
    expect(queryClient.getQueryData(BINDING)).toEqual({ datasetId: 5, ontologyId: 2 });
    expect(queryClient.getQueryState(BINDING)?.isInvalidated).toBe(true);
  });

  it('온톨로지가 바뀌면 본문이 없어도 매핑을 무효화한다 — 매핑이 없던(null) 데이터셋도 (WD-1892)', async () => {
    const { queryClient, result } = setup(undefined);
    queryClient.setQueryData(MAPPING, null);
    await act(async () => {
      await result.current.mutateAsync({ ontologyId: 2, base: { ontologyId: 1 } });
    });
    expect(queryClient.getQueryState(MAPPING)?.isInvalidated).toBe(true);
    // 지워진 매핑이 있다는 표시가 없으면 사용처는 그대로다
    expect(queryClient.getQueryState(mappingUsageQueryKey(1))?.isInvalidated).toBe(false);
  });

  it('새 연결이 캐시에 들어올 때 매핑은 이미 낡음으로 표시돼 있다 (WD-1892)', async () => {
    const { queryClient, result } = setup(undefined);
    // 연결 캐시가 처음 새 값이 된 순간의 매핑 상태를 적어 둔다
    let staleAtBind: boolean | undefined;
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (staleAtBind !== undefined) return;
      if (queryClient.getQueryData<{ ontologyId: number }>(BINDING)?.ontologyId !== 2) return;
      staleAtBind = queryClient.getQueryState(MAPPING)?.isInvalidated;
    });
    await act(async () => {
      await result.current.mutateAsync({ ontologyId: 2, base: { ontologyId: 1 } });
    });
    unsubscribe();
    expect(staleAtBind).toBe(true);
  });

  it('연결을 바꾸기 전에 떠난 연결 조회가 늦게 와도 새 연결을 덮지 않는다 (WD-1892)', async () => {
    type Binding = Awaited<ReturnType<typeof mappingApi.getBinding>>;
    const binding = (ontologyId: number) => ({ data: { datasetId: 5, ontologyId } }) as Binding;
    const { queryClient, wrapper } = createQueryHarness();
    vi.mocked(mappingApi.getBinding).mockResolvedValueOnce(binding(1));
    vi.mocked(mappingApi.bindOntology).mockResolvedValue({ data: undefined } as unknown as Awaited<
      ReturnType<typeof mappingApi.bindOntology>
    >);
    const { result } = renderHook(() => ({ binding: useBinding(5), bind: useBindOntology(5) }), { wrapper });
    await waitFor(() => expect(result.current.binding.data?.ontologyId).toBe(1));

    // 옛 답(1)을 줄 조회를 붙잡아 두고, 연결 뒤의 다시 읽기는 실패시킨다
    let replyLate: (reply: Binding) => void = () => {};
    vi.mocked(mappingApi.getBinding)
      .mockReturnValueOnce(new Promise((resolve) => (replyLate = resolve)))
      .mockRejectedValue(new Error('network'));
    act(() => void queryClient.invalidateQueries({ queryKey: BINDING }));
    await act(async () => {
      await result.current.bind.mutateAsync({ ontologyId: 2, base: { ontologyId: 1 } });
    });
    // 새 연결의 매핑은 이미 「없음」으로 확인했다
    queryClient.setQueryData(MAPPING, null);
    await act(async () => replyLate(binding(1)));

    await waitFor(() => expect(result.current.binding.isError).toBe(true));
    expect(result.current.binding.data?.ontologyId).toBe(2);
    // 버려진 옛 답과 새 연결의 차이를 「밖에서 바뀜」으로 보고 확인한 매핑을 다시 흔들지 않는다
    expect(queryClient.getQueryState(MAPPING)?.isInvalidated).toBe(false);
  });

  it('WD-1770: 연결하면 AI 검수 목록 캐시를 무효화한다 — 매핑이 지워지지 않은 첫 연결에서도', async () => {
    const { queryClient, result } = setup(undefined);
    // 캐시된 「지식 모델을 연결하세요」 사유가 남으면 연결한 뒤에도 승인 버튼이 잠겨 보인다.
    queryClient.setQueryData([REVIEW_ITEMS_QUERY_KEY, 'pending'], []);
    await act(async () => {
      await result.current.mutateAsync({ ontologyId: 1, base: { ontologyId: 1 } });
    });
    expect(queryClient.getQueryState([REVIEW_ITEMS_QUERY_KEY, 'pending'])?.isInvalidated).toBe(true);
  });
});

/** WD-1919: 「변경」 창이 알린 연결·매핑을 기준으로 보내고, 그사이 바뀌었으면(409 EDIT_CONFLICT) 다시 읽는다. */
describe('useBindOntology — 기준과 편집 충돌(WD-1919)', () => {
  type Reply = Awaited<ReturnType<typeof mappingApi.getMapping>>;
  type Binding = Awaited<ReturnType<typeof mappingApi.getBinding>>;
  type Bound = Awaited<ReturnType<typeof mappingApi.bindOntology>>;
  const saved: MappingResponse = {
    datasetId: 5,
    ontologyId: 1,
    spec: { entities: [], relations: [] },
    status: 'draft',
    updatedAt: '2026-12-24T01:00:00.123456',
  };

  it.each([
    [
      '알린 매핑이 있으면 그 updatedAt 을 글자 그대로',
      { ontologyId: 1, mapping: saved },
      { ontologyId: 2, expectedOntologyId: 1, expectedMappingUpdatedAt: '2026-12-24T01:00:00.123456' },
    ],
    ['「없음」을 알렸으면 expectedMappingAbsent 를', { ontologyId: 1, mapping: null }, { ontologyId: 2, expectedOntologyId: 1, expectedMappingAbsent: true }],
    ['「연결 없음」을 보였으면 expectedOntologyAbsent 를', { ontologyId: null }, { ontologyId: 2, expectedOntologyAbsent: true }],
    ['매핑을 모르면 연결 기준만', { ontologyId: 1, mapping: undefined }, { ontologyId: 2, expectedOntologyId: 1 }],
  ])('%s 싣는다', async (_name, base, body) => {
    const { wrapper } = createQueryHarness();
    vi.mocked(mappingApi.bindOntology).mockResolvedValue({ data: undefined } as unknown as Bound);
    const { result } = renderHook(() => useBindOntology(5), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ ontologyId: 2, base });
    });

    expect(vi.mocked(mappingApi.bindOntology).mock.calls[0]).toStrictEqual([5, body]);
  });

  it.each([
    [409, 'EDIT_CONFLICT', 2],
    [409, 'OTHER', 1],
    [500, undefined, 1],
  ])('%s(%s) 로 실패하면 연결·매핑 조회는 모두 %s번이다', async (status, code, reads) => {
    const { wrapper } = createQueryHarness();
    vi.mocked(mappingApi.getMapping).mockResolvedValue({ data: saved } as Reply);
    vi.mocked(mappingApi.getBinding).mockResolvedValue({ data: { datasetId: 5, ontologyId: 1 } } as Binding);
    const error = { isAxiosError: true, response: { status, data: { code } } };
    vi.mocked(mappingApi.bindOntology).mockRejectedValue(error);
    const { result } = renderHook(
      () => ({ binding: useBinding(5), mapping: useMapping(5), bind: useBindOntology(5) }),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.binding.data).toBeDefined();
      expect(result.current.mapping.data).toBeDefined();
    });

    await act(async () => {
      await expect(result.current.bind.mutateAsync({ ontologyId: 2, base: { ontologyId: 1 } })).rejects.toBe(error);
    });

    expect(mappingApi.getMapping).toHaveBeenCalledTimes(reads);
    expect(mappingApi.getBinding).toHaveBeenCalledTimes(reads);
  });
});
