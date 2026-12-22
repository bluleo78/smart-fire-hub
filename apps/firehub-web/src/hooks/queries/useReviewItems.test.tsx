/**
 * 검수 항목 승인·거부 뒤 그래프 캐시 무효화 테스트 (WD-1691)
 *
 * 승인(적재·정정 적용)은 Neo4j 노드를 만들므로 그래프 탐색 캐시가 낡는다 — 승인 성공 뒤 모든 온톨로지의
 * 그래프 캐시를 무효화해야 한다. 거부는 그래프를 바꾸지 않으므로 무효화하지 않는다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { server, startMswServer } from '@/test/msw/server';
import { createTestQueryClient } from '@/test/renderScreen';

import { useApproveReviewItem, useRejectReviewItem } from './useReviewItems';

/** 캐시를 미리 채운 QueryClient 와 wrapper 를 만든다. */
function setup() {
  startMswServer();
  server.use(
    http.post('*/graphrag/review-items/:id/approve', () => HttpResponse.json({ id: 7, status: 'approved' })),
    http.post('*/graphrag/review-items/:id/reject', () => HttpResponse.json({ id: 7, status: 'rejected' })),
  );
  const client = createTestQueryClient();
  client.setQueryData(['ontology', 'graph', 1], { nodes: [], edges: [] });
  client.setQueryData(['ontology', 'graph', 2], { nodes: [], edges: [] });
  client.setQueryData(['reviewItems', 'pending', 'all'], { pages: [], pageParams: [] });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe('검수 항목 mutation 과 그래프 캐시 (WD-1691)', () => {
  it('승인 성공 뒤 모든 온톨로지 그래프 캐시를 무효화한다 (WD-1691)', async () => {
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useApproveReviewItem(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: 7 });
    });

    await waitFor(() => {
      expect(client.getQueryState(['ontology', 'graph', 1])?.isInvalidated).toBe(true);
    });
    expect(client.getQueryState(['ontology', 'graph', 2])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['reviewItems', 'pending', 'all'])?.isInvalidated).toBe(true);
  });

  it('거부 뒤에는 그래프 캐시를 무효화하지 않는다 (WD-1691)', async () => {
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useRejectReviewItem(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(7);
    });

    expect(client.getQueryState(['reviewItems', 'pending', 'all'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['ontology', 'graph', 1])?.isInvalidated).toBe(false);
    expect(client.getQueryState(['ontology', 'graph', 2])?.isInvalidated).toBe(false);
  });
});
