/**
 * 앱의 mutation 기본값 시험 (WD-1901) — TanStack Query 의 기본(online)은 오프라인에서 누른 저장·삭제를 멈춰 두었다가
 * 연결되면 뒤늦게 보낸다. 사용자가 그만둔 삭제가 나중에 실행되지 않게, 앱 기본값은 바로 시도해 실패시킨다.
 * 시험용 클라이언트가 앱과 같은 기본값(lib/query-client.ts)을 쓰므로 여기서 훅을 그대로 돌려 본다.
 */
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { APP_QUERY_DEFAULTS } from '@/lib/query-client';
import { server } from '@/test/msw/server';
import { createTestQueryClient } from '@/test/renderScreen';
import { captureRequests, expectNoRequest } from '@/test/screenAssertions';

import { useDeleteChart, useDeleteDashboard, useDeleteSavedQuery } from './useAnalytics';
import { useDeleteDataRows, useDeleteDataset } from './useDatasets';
import { useDeleteDocument } from './useDocuments';
import { useDeleteOntology } from './useOntology';
import { useDeletePipeline } from './usePipelines';
import { useCloneProactiveJob, useDeleteProactiveJob, useMarkAsRead } from './useProactiveMessages';

/** 훅마다 mutate 인자 모양이 달라, 표의 각 줄이 「실행」과 상태만 내놓는 얇은 훅을 만든다 */
function probe<TVariables>(
  mutation: { mutate: (variables: TVariables) => void; isError: boolean; isPaused: boolean },
  variables: TVariables,
) {
  return { run: () => mutation.mutate(variables), isError: mutation.isError, isPaused: mutation.isPaused };
}

/** 훅을 시험용 클라이언트 위에 올린다 */
function renderMutation(useProbe: () => ReturnType<typeof probe>) {
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, ...renderHook(useProbe, { wrapper }) };
}

describe('앱 mutation 기본값 (WD-1901)', () => {
  it('앱과 시험용 클라이언트의 mutation 기본값은 networkMode always 하나다', () => {
    expect(APP_QUERY_DEFAULTS.mutations).toEqual({ networkMode: 'always' });
    expect(createTestQueryClient().getDefaultOptions().mutations).toEqual(APP_QUERY_DEFAULTS.mutations);
  });

  it.each([
    { name: 'useDeleteDataRows', method: 'post', path: '/datasets/1/data/delete', useProbe: () => probe(useDeleteDataRows(1), [1]) },
    { name: 'useDeleteDataset', method: 'delete', path: '/datasets/1', useProbe: () => probe(useDeleteDataset(), 1) },
    { name: 'useDeleteDocument', method: 'delete', path: '/datasets/1/documents/2', useProbe: () => probe(useDeleteDocument(1), 2) },
    { name: 'useDeletePipeline', method: 'delete', path: '/pipelines/1', useProbe: () => probe(useDeletePipeline(), 1) },
    { name: 'useDeleteOntology', method: 'delete', path: '/ontology/1', useProbe: () => probe(useDeleteOntology(), 1) },
    { name: 'useDeleteDashboard', method: 'delete', path: '/analytics/dashboards/1', useProbe: () => probe(useDeleteDashboard(), 1) },
    { name: 'useDeleteChart', method: 'delete', path: '/analytics/charts/1', useProbe: () => probe(useDeleteChart(), 1) },
    { name: 'useDeleteSavedQuery', method: 'delete', path: '/analytics/queries/1', useProbe: () => probe(useDeleteSavedQuery(), 1) },
    { name: 'useDeleteProactiveJob', method: 'delete', path: '/proactive/jobs/1', useProbe: () => probe(useDeleteProactiveJob(), 1) },
  ])('$name: 오프라인이면 바로 실패하고, 연결돼도 뒤늦게 나가지 않는다', async ({ method, path, useProbe }) => {
    const req = captureRequests(method, path, () => HttpResponse.error());
    server.use(req.handler);
    const { queryClient, result } = renderMutation(useProbe);
    try {
      act(() => onlineManager.setOnline(false));
      act(() => result.current.run());

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(queryClient.isMutating()).toBe(0);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await expectNoRequest(req.calls, 300, { from: 1 });
  });

  it('useCloneProactiveJob: 이름이 겹친 뒤 끊기면 이름 목록을 기다리지 않고 번호 순으로 시도해 끝난다', async () => {
    const names: string[] = [];
    // 첫 생성은 이름 겹침(409)으로 거절하면서 연결을 끊는다 — 그 뒤의 생성은 망 오류다
    const create = captureRequests('post', '/proactive/jobs', (call) => {
      names.push((call.body as { name: string }).name);
      if (names.length > 1) return HttpResponse.error();
      act(() => onlineManager.setOnline(false));
      return HttpResponse.json({ status: 409, code: 'DUPLICATE_NAME', message: '이미 있는 이름입니다.' }, { status: 409 });
    });
    const list = captureRequests('get', '/proactive/jobs', () => []);
    server.use(create.handler, list.handler);
    const job = { id: 1, name: '작업', prompt: 'p', templateId: null, cronExpression: '0 9 * * *', timezone: 'Asia/Seoul', triggerType: 'SCHEDULE' as const, config: {} };
    const { queryClient, result } = renderMutation(() => probe(useCloneProactiveJob(), job));
    try {
      act(() => result.current.run());

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(queryClient.isMutating()).toBe(0);
      expect(names).toEqual(['작업 (복사본)', '작업 (복사본 2)']);
      expect(list.calls).toHaveLength(0);
    } finally {
      // 조회가 멈춰 남았다면 온라인으로 되돌릴 때 되살아나지 않게 먼저 지운다
      await queryClient.cancelQueries();
      act(() => onlineManager.setOnline(true));
    }
  });

  it('useMarkAsRead: 오프라인이면 멈춰 두었다가 연결되면 보낸다', async () => {
    const req = captureRequests('put', '/proactive/messages/1/read');
    server.use(req.handler);
    const { result } = renderMutation(() => probe(useMarkAsRead(), 1));
    try {
      act(() => onlineManager.setOnline(false));
      act(() => result.current.run());

      await waitFor(() => expect(result.current.isPaused).toBe(true));
      await expectNoRequest(req.calls);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await waitFor(() => expect(req.calls).toHaveLength(1));
  });
});
