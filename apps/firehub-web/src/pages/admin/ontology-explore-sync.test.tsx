/**
 * 그래프 탐색의 원본 데이터 변경 반영 상태(WD-1834) — 배너·다시 시도·반영 뒤 그래프 다시 받기.
 */
import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { graphSyncsKey } from '@/hooks/queries/useGraphSyncs';
import { ontologyGraphKey } from '@/hooks/queries/useOntology';
import { ontologyHandlers, type OntologyRecord } from '@/test/msw/ontologyHandlers';
import type { GraphSyncStatus } from '@/types/ontology';

import { createGraphSyncStatus, createOntologyGraph } from '../../../e2e/factories/ontology.factory';
import { createGate, sleep } from './adminShared.test-helpers';
import { expectNodeCount, nodeCountOf, renderOntology } from './ontologyTest.test-helpers';

const GRAPH = createOntologyGraph();
/** 반영 뒤의 그래프 — 노드가 하나 적어 옛 그래프와 구별된다 */
const NEXT_GRAPH = { nodes: GRAPH.nodes.slice(1), edges: [] };

const SYNCING = createGraphSyncStatus({ state: 'SYNCING' });
const SYNCED_AGAIN = createGraphSyncStatus({ lastSyncedAt: '2026-01-02T09:00:00' });
const FAILED = createGraphSyncStatus({ state: 'FAILED', lastError: '적재 실패' });

const banner = () => screen.queryByTestId('graph-sync-banner');

/** 창으로 돌아온 것처럼 해 폴링 주기를 기다리지 않고 상태를 다시 묻게 한다(그래프 쿼리는 포커스 재조회를 하지 않는다) */
function refocus() {
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
}

afterEach(() => {
  // navigator.onLine 덮어쓰기는 단언이 실패해도 다음 시험에 남지 않게 여기서 되돌린다
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe('온톨로지 탐색 — 원본 데이터 변경 반영 상태(WD-1834)', () => {
  it('반영 중이면 배너를 보이고, 반영이 끝나면 배너가 사라지며 그래프가 새로고침 없이 바뀐다', async () => {
    let syncs: GraphSyncStatus[] = [SYNCING];
    let graph = GRAPH;
    renderOntology('explore', { handlers: ontologyHandlers({ graphSyncs: () => syncs, graph: () => graph }) });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(await screen.findByTestId('graph-sync-syncing')).toHaveTextContent('원본 데이터 변경 반영 중 — 화재 출동 내역');

    syncs = [SYNCED_AGAIN];
    graph = NEXT_GRAPH;
    refocus();
    await waitFor(() => expect(banner()).not.toBeInTheDocument());
    await expectNodeCount('instance-graph', NEXT_GRAPH.nodes.length);
  });

  it('실패 배너의 「다시 시도」는 재시도를 요청하고 「반영 중」으로 바뀐다', async () => {
    let syncs: GraphSyncStatus[] = [FAILED];
    const retried: string[] = [];
    const { user } = renderOntology('explore', {
      handlers: [
        http.post('/api/v1/datasets/:id/graph-sync/retry', ({ request }) => {
          retried.push(new URL(request.url).pathname);
          syncs = [SYNCING];
          return HttpResponse.json(SYNCING);
        }),
        ...ontologyHandlers({ graphSyncs: () => syncs }),
      ],
    });
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('graph-sync-syncing')).toBeInTheDocument();
    expect(screen.queryByTestId('graph-sync-failed')).not.toBeInTheDocument();
    expect(retried).toEqual(['/api/v1/datasets/11/graph-sync/retry']);
  });

  it('다시 시도할 권한이 없으면 실패 배너에 단추가 없다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers({ graphSyncs: [{ ...FAILED, canRetry: false }] }) });
    expect(await screen.findByTestId('graph-sync-failed')).toHaveTextContent('원본 데이터 변경 반영 실패 — 화재 출동 내역');
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('그래프를 받는 도중 반영이 끝나면 받던 것을 먼저 보이고, 끝난 뒤 한 번 더 받는다', async () => {
    const first = createGate();
    const second = createGate();
    let syncs: GraphSyncStatus[] = [SYNCING];
    let graphCalls = 0;
    const { queryClient } = renderOntology('explore', {
      handlers: [
        http.get('/api/v1/ontology/:id/graph', async () => {
          graphCalls += 1;
          const old = graphCalls === 1;
          await (old ? first : second).promise;
          return HttpResponse.json(old ? GRAPH : NEXT_GRAPH);
        }),
        ...ontologyHandlers({ graphSyncs: () => syncs }),
      ],
    });
    await screen.findByTestId('graph-sync-syncing');
    expect(screen.getByTestId('graph-loading')).toBeInTheDocument();

    syncs = [SYNCED_AGAIN];
    refocus();
    await waitFor(() => expect(queryClient.getQueryData(graphSyncsKey(1))).toEqual([SYNCED_AGAIN]));
    expect(graphCalls).toBe(1);

    act(() => first.release());
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await waitFor(() => expect(graphCalls).toBe(2));
    act(() => second.release());
    await expectNodeCount('instance-graph', NEXT_GRAPH.nodes.length);
    expect(graphCalls).toBe(2);
  });

  it('반영 뒤 그래프 받기가 실패하면 다음에 상태를 물을 때 다시 받는다', async () => {
    let syncs: GraphSyncStatus[] = [SYNCING];
    let graph: () => Response = () => HttpResponse.json(GRAPH);
    const { queryClient } = renderOntology('explore', {
      handlers: [
        http.get('/api/v1/ontology/:id/graph', () => graph()),
        ...ontologyHandlers({ graphSyncs: () => syncs }),
      ],
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await screen.findByTestId('graph-sync-syncing');

    syncs = [SYNCED_AGAIN];
    graph = () => HttpResponse.json({ message: '실패' }, { status: 500 });
    refocus();
    await waitFor(() => expect(queryClient.getQueryState(ontologyGraphKey(1))).toMatchObject({ status: 'error', fetchStatus: 'idle' }));

    graph = () => HttpResponse.json(NEXT_GRAPH);
    refocus();
    await expectNodeCount('instance-graph', NEXT_GRAPH.nodes.length);
  });

  it('받는 도중 지식 모델 탭으로 가면 보이지 않는 그래프를 더 받지 않는다', async () => {
    const gate = createGate();
    let syncs: GraphSyncStatus[] = [SYNCING];
    let graphCalls = 0;
    const { user, queryClient } = renderOntology('explore', {
      handlers: [
        http.get('/api/v1/ontology/:id/graph', async () => {
          graphCalls += 1;
          await gate.promise;
          return HttpResponse.json(GRAPH);
        }),
        ...ontologyHandlers({ graphSyncs: () => syncs }),
      ],
    });
    await screen.findByTestId('graph-sync-syncing');
    syncs = [SYNCED_AGAIN];
    refocus();
    await waitFor(() => expect(queryClient.getQueryData(graphSyncsKey(1))).toEqual([SYNCED_AGAIN]));

    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    await screen.findByTestId('schema-graph');
    act(() => gate.release());
    await waitFor(() => expect(queryClient.getQueryState(ontologyGraphKey(1))?.status).toBe('success'));
    await act(() => sleep(100));
    expect(graphCalls).toBe(1);

    // 돌아오면 반영 뒤의 그래프를 받는다
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(graphCalls).toBe(2));
    await act(() => sleep(100));
    expect(graphCalls).toBe(2);
  });

  it('지식 모델 탭에서는 상태를 묻지 않고 배너도 없다', async () => {
    const record: OntologyRecord = {};
    renderOntology('model', { handlers: ontologyHandlers({ record, graphSyncs: [FAILED] }) });
    await screen.findByTestId('schema-graph');
    expect(record.graphSyncCalls).toBeUndefined();
    expect(banner()).not.toBeInTheDocument();
  });

  it('그래프 읽기 제한이면 배너가 없다', async () => {
    renderOntology('explore', {
      handlers: ontologyHandlers({
        graphSyncs: [FAILED],
        graph: { status: 403, body: { status: 403, code: 'GRAPH_READ_RESTRICTED', message: '제한' } },
      }),
    });
    expect(await screen.findByTestId('graph-read-restricted')).toBeInTheDocument();
    expect(banner()).not.toBeInTheDocument();
  });

  it('오프라인이면 받아 둔 상태가 있어도 배너를 감춘다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers({ graphSyncs: [FAILED] }) });
    await screen.findByTestId('graph-sync-failed');
    act(() => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
    });
    await waitFor(() => expect(banner()).not.toBeInTheDocument());
  });

  it('상태 조회가 403 이어도 그래프는 그대로 보인다', async () => {
    let asked = false;
    renderOntology('explore', {
      handlers: [
        http.get('/api/v1/ontology/:id/graph-syncs', () => {
          asked = true;
          return HttpResponse.json({ message: '권한이 없습니다.' }, { status: 403 });
        }),
        ...ontologyHandlers(),
      ],
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await waitFor(() => expect(asked).toBe(true));
    await act(() => sleep(100));
    expect(nodeCountOf('instance-graph')).toBe(String(GRAPH.nodes.length));
    expect(banner()).not.toBeInTheDocument();
  });

  /** SYNCING 배너를 받은 뒤 상태 조회가 status 로 실패하게 하고, 그 오류가 쿼리에 반영될 때까지 기다린다 */
  async function failAfterSyncing(status: number) {
    let failing = 0;
    const answers: number[] = [];
    const { queryClient } = renderOntology('explore', {
      handlers: [
        // 실패로 바꾸기 전에는 아무것도 돌려주지 않아 아래 ontologyHandlers 의 응답으로 넘어간다
        http.get('/api/v1/ontology/:id/graph-syncs', () => {
          if (!failing) return undefined;
          answers.push(failing);
          return HttpResponse.json({ message: '실패' }, { status: failing });
        }),
        ...ontologyHandlers({ graphSyncs: [SYNCING] }),
      ],
    });
    await screen.findByTestId('graph-sync-syncing');
    failing = status;
    refocus();
    await waitFor(() => expect(answers).toEqual([status]));
    await waitFor(() => expect(queryClient.getQueryState(graphSyncsKey(1))?.fetchStatus).toBe('idle'));
    return { answerWith: (next: number) => (failing = next), answers };
  }

  it.each([403, 404])('상태를 받은 뒤 조회가 %i 로 막히면 옛 상태의 배너를 감춘다', async (status) => {
    await failAfterSyncing(status);
    await waitFor(() => expect(banner()).not.toBeInTheDocument());
  });

  it('403 으로 감춘 배너는 그 뒤 조회가 500 으로 실패해도 되살아나지 않는다', async () => {
    const { answerWith, answers } = await failAfterSyncing(403);
    await waitFor(() => expect(banner()).not.toBeInTheDocument());
    answerWith(500);
    refocus();
    await waitFor(() => expect(answers).toEqual([403, 500]));
    await act(() => sleep(100));
    expect(banner()).not.toBeInTheDocument();
  });

  it('상태를 받은 뒤 조회가 500 이면 마지막 상태의 배너를 그대로 둔다', async () => {
    await failAfterSyncing(500);
    await act(() => sleep(100));
    expect(screen.getByTestId('graph-sync-syncing')).toBeInTheDocument();
  });

  it('온톨로지를 바꾸면 앞의 배너가 사라지고, 캐시에 옛 상태가 있어도 새 그래프는 한 번만 받는다', async () => {
    const record: OntologyRecord = {};
    const { user, queryClient } = renderOntology('explore', {
      handlers: ontologyHandlers({
        record,
        // 2 의 스키마는 타입이 없다 — 같은 그래프를 주면 스키마 어긋남 재조회(WD-1700)가 섞이므로 빈 그래프를 준다
        graph: (id) => (id === 1 ? GRAPH : { nodes: [], edges: [] }),
        // 2 의 서버 상태는 캐시(아래)와 반영 시각이 다르지만 방금 끝난 것은 아니다
        graphSyncs: (id) => (id === 1 ? [SYNCING] : [SYNCED_AGAIN]),
      }),
    });
    await screen.findByTestId('graph-sync-syncing');
    // 앞서 2 를 봤을 때 남은 캐시를 흉내 낸다 — 이것을 기준으로 삼으면 그래프를 두 번 받는다
    queryClient.setQueryData(graphSyncsKey(2), [createGraphSyncStatus()]);

    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(banner()).not.toBeInTheDocument());
    await waitFor(() => expect(queryClient.getQueryData(graphSyncsKey(2))).toEqual([SYNCED_AGAIN]));
    await act(() => sleep(100));
    expect(record.graphPaths?.filter((p) => p === '/api/v1/ontology/2/graph')).toHaveLength(1);
  });
});
