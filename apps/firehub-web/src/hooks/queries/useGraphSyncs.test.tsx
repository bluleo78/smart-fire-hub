// 표 그래프 반영 상태의 폴링 주기와 「다시 시도」 캐시 갱신을 검증한다(WD-1834).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ontologyHandlers, type OntologyRecord } from '@/test/msw/ontologyHandlers';
import { server } from '@/test/msw/server';
import { createTestQueryClient } from '@/test/renderScreen';
import type { GraphSyncState, GraphSyncStatus } from '@/types/ontology';

import { createGraphSyncStatus } from '../../../e2e/factories/ontology.factory';
import { graphSyncsKey, useGraphSyncs, useRetryGraphSyncs } from './useGraphSyncs';

const sync = (datasetId: number, state: GraphSyncState) =>
  createGraphSyncStatus({ datasetId, datasetName: `데이터셋 ${datasetId}`, state, lastSyncedAt: null });

function setup() {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('useGraphSyncs 폴링 (WD-1834)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 첫 응답까지 기다린 훅과 요청 기록을 돌려준다. */
  async function load(state: GraphSyncState) {
    const record: OntologyRecord = {};
    server.use(...ontologyHandlers({ record, graphSyncs: [sync(1, state)] }));
    const { wrapper } = setup();
    const view = renderHook(() => useGraphSyncs(1, { enabled: true }), { wrapper });
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
    expect(record.graphSyncCalls).toBe(1);
    return record;
  }

  it('반영 중인 것이 있으면 3초 뒤에 다시 묻는다', async () => {
    const record = await load('SYNCING');
    // 3초가 되기 전에는 묻지 않는다
    await advance(2_500);
    expect(record.graphSyncCalls).toBe(1);
    await advance(500);
    await waitFor(() => expect(record.graphSyncCalls).toBe(2));
  });

  it('반영 중인 것이 없으면 10초 뒤에 다시 묻는다', async () => {
    const record = await load('SYNCED');
    await advance(5_000);
    expect(record.graphSyncCalls).toBe(1);
    await advance(5_000);
    await waitFor(() => expect(record.graphSyncCalls).toBe(2));
  });

  /** 늘 실패하는 응답을 걸고 호출 수를 센다. */
  async function failWith(status: number) {
    let calls = 0;
    server.use(
      http.get('*/ontology/:id/graph-syncs', () => {
        calls += 1;
        return HttpResponse.json({ message: '실패' }, { status });
      }),
    );
    const { wrapper } = setup();
    const view = renderHook(() => useGraphSyncs(1, { enabled: true }), { wrapper });
    await waitFor(() => expect(view.result.current.isPending).toBe(false));
    return Object.assign(() => calls, { view });
  }

  it.each([403, 404])('%i 이면 상태가 없는 것(null)으로 두고 더 묻지 않는다', async (status) => {
    const calls = await failWith(status);
    expect(calls.view.result.current.data).toBeNull();
    await advance(60_000);
    expect(calls()).toBe(1);
  });

  it('500 이면 계속 묻는다', async () => {
    const calls = await failWith(500);
    await advance(10_000);
    await waitFor(() => expect(calls()).toBe(2));
  });

  it.each([
    ['enabled 가 false', 1, false],
    ['온톨로지 id 가 없음', null, true],
  ])('%s 이면 묻지 않는다', async (_name, id, enabled) => {
    const record: OntologyRecord = {};
    server.use(...ontologyHandlers({ record }));
    const { wrapper } = setup();
    renderHook(() => useGraphSyncs(id, { enabled }), { wrapper });
    await advance(30_000);
    expect(record.graphSyncCalls).toBeUndefined();
  });
});

describe('useRetryGraphSyncs (WD-1834)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 실패 두 건을 캐시에 넣고, 다시 시도 요청을 받는 핸들러를 건다. failing 의 id 는 500. */
  function retrySetup(failing: number[] = []) {
    const posted: number[] = [];
    server.use(
      http.post('*/datasets/:id/graph-sync/retry', ({ params }) => {
        const id = Number(params.id);
        posted.push(id);
        return failing.includes(id)
          ? HttpResponse.json({ message: '다시 시도 실패' }, { status: 500 })
          : HttpResponse.json(sync(id, 'SYNCING'));
      }),
    );
    const { client, wrapper } = setup();
    client.setQueryData(graphSyncsKey(7), [sync(1, 'FAILED'), sync(2, 'FAILED')]);
    const states = () => client.getQueryData<GraphSyncStatus[]>(graphSyncsKey(7))?.map((s) => s.state);
    return { client, wrapper, posted, states };
  }

  it('모두 보내고 응답으로 캐시의 행을 바꾼 뒤 상태를 무효화한다', async () => {
    const error = vi.spyOn(toast, 'error');
    const { client, wrapper, posted, states } = retrySetup();
    const { result } = renderHook(() => useRetryGraphSyncs(7), { wrapper });

    await act(() => result.current.mutateAsync([1, 2]));

    expect(posted.sort()).toEqual([1, 2]);
    expect(states()).toEqual(['SYNCING', 'SYNCING']);
    expect(client.getQueryState(graphSyncsKey(7))?.isInvalidated).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it('일부만 실패하면 성공한 행만 바꾸고 한 번 알린다', async () => {
    const error = vi.spyOn(toast, 'error');
    const { wrapper, states } = retrySetup([2]);
    const { result } = renderHook(() => useRetryGraphSyncs(7), { wrapper });

    await act(() => result.current.mutateAsync([1, 2]));

    expect(states()).toEqual(['SYNCING', 'FAILED']);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith('다시 시도 실패');
  });

  it('요청 중에 온톨로지를 바꿔도 보낸 쪽 온톨로지의 캐시를 고친다', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client, wrapper, states } = retrySetup();
    let received = false;
    // 뒤에 건 핸들러가 먼저 받는다 — 바꾸기 전까지 응답을 붙잡는다
    server.use(
      http.post('*/datasets/:id/graph-sync/retry', async () => {
        received = true;
        await gate;
        return HttpResponse.json(sync(1, 'SYNCING'));
      }),
    );
    client.setQueryData(graphSyncsKey(8), [sync(1, 'FAILED')]);
    const view = renderHook((id: number) => useRetryGraphSyncs(id), { wrapper, initialProps: 7 });

    act(() => view.result.current.mutate([1]));
    await waitFor(() => expect(received).toBe(true));
    expect(view.result.current.retrying).toBe(true);
    view.rerender(8);
    // 보낸 요청은 7 의 것이라 8 의 「다시 시도」를 막지 않는다
    expect(view.result.current.isPending).toBe(true);
    expect(view.result.current.retrying).toBe(false);
    release();
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));

    expect(states()).toEqual(['SYNCING', 'FAILED']);
    expect(client.getQueryData<GraphSyncStatus[]>(graphSyncsKey(8))?.map((s) => s.state)).toEqual(['FAILED']);
    expect(client.getQueryState(graphSyncsKey(8))?.isInvalidated).toBe(false);
  });

  it('먼저 출발한 상태 조회가 늦게 끝나도 다시 시도한 결과를 옛 상태로 되돌리지 않는다', async () => {
    const { client, wrapper, states } = retrySetup();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // 화면 관찰자가 없는 조회 — 무효화가 대신 끊어 주지 않으므로, 다시 시도가 직접 취소해야 한다.
    const stale = client
      .fetchQuery({
        queryKey: graphSyncsKey(7),
        queryFn: async () => {
          await gate;
          return [sync(1, 'FAILED'), sync(2, 'FAILED')];
        },
        staleTime: 0,
      })
      .catch(() => undefined);
    const { result } = renderHook(() => useRetryGraphSyncs(7), { wrapper });

    await act(() => result.current.mutateAsync([1]));
    release();
    await act(() => stale);

    expect(states()).toEqual(['SYNCING', 'FAILED']);
  });
});
