/**
 * 목록·스키마 자리의 오프라인 보류 연결 대기(WD-1705) — 캐시 없이 오프라인이면
 * 「지식 모델 없음」·끝없는 스켈레톤으로 오인되던 두 자리가 공용 useOfflinePaused 로 판정돼
 * 연결 대기 안내(ConnectionWaitingNotice)를 보이는지 검증한다.
 * 파일 머리 vi.mock 은 ontology-explore-states.test.tsx 와 같다(cytoscape 가짜 4개·next-themes·useCanvasBackground).
 */
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { http, HttpResponse } from 'msw';

import { ONTOLOGY_FAIL, ontologyHandlers } from '@/test/msw/ontologyHandlers';

import { createOntologySummaries } from '../../../e2e/factories/mapping.factory';
import { createOntologyGraph } from '../../../e2e/factories/ontology.factory';
import { expectNodeCount, nodeCountOf, renderOntology } from './ontologyTest.test-helpers';

const GRAPH = createOntologyGraph();

// 테스트가 끊은 연결이 다음 테스트로 새지 않게 되돌린다(실패로 끝나도)
afterEach(() => onlineManager.setOnline(true));

/** 오프라인에서 재조회를 일으켜 받아 둔 데이터를 든 채 조회가 실제로 보류(paused)됐는지 기다린다(WD-1705 리뷰) —
 *  setOnline(false) 만으로는 쿼리가 보류되지 않아 isPaused 가 계속 거짓이고, 「캐시가 있으면 안내가 덮지 않는다」는
 *  판정(data 확인)을 시험하지 못한다. 그래서 invalidate 로 보류를 만들고, 보류 상태가 된 것을 먼저 확인한다. */
async function pauseQueriesOffline(queryClient: QueryClient, queryKey: readonly unknown[]) {
  act(() => onlineManager.setOnline(false));
  act(() => { void queryClient.invalidateQueries({ queryKey }); });
  await waitFor(() =>
    expect(
      queryClient.getQueryCache().findAll({ queryKey }).some((q) => q.state.fetchStatus === 'paused' && q.state.data !== undefined),
    ).toBe(true),
  );
}

// WD-1705 — 캐시 없이 오프라인이면 목록 게이트가 「지식 모델 없음」으로 떨어진다: 연결 대기로 고친다.
describe('온톨로지 — 목록 게이트 오프라인 보류(WD-1705)', () => {

  it('목록 캐시 없이 오프라인으로 열면 「아직 지식 모델이 없습니다」 대신 연결 대기를 보이고, 연결되면 그래프가 그려진다', async () => {
    const { queryClient } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length); // 목록·권한을 받아 둔다
    act(() => onlineManager.setOnline(false));
    // resetQueries 로 목록 데이터만 비운다(권한 캐시는 남김) — removeQueries 는 observer 에 통보를 주지 않아
    // 재렌더가 없어 안내가 그려지지 않는다. reset 은 data 를 undefined 로 되돌리고 통보를 주어
    // 오프라인 보류(캐시 없음) 조건이 실제로 화면에 반영된다(WD-1705 판정).
    act(() => { void queryClient.resetQueries({ queryKey: ['ontologies'] }); });
    const notice = await screen.findByTestId('ontology-list-offline');
    expect(await within(notice).findByRole('status')).toHaveTextContent(
      '인터넷 연결이 없어 지식 모델 목록을 불러오지 못하고 있습니다.',
    );
    expect(screen.queryByText('아직 지식 모델이 없습니다')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 지식 모델' })).not.toBeInTheDocument();
    // 컨트롤 크롬도 로딩과 같이 기다린다(WD-1705 리뷰 중요) — 오프라인 보류 구간에 빈 필터 패널이
    // 살아 나오고 검색·묶기·토글이 눌리면 안내와 다른 두 상태가 한 화면에 섞인다.
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('type-filter-panel-skeleton')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '타입 필터 접기' })).toBeDisabled();
    expect(screen.queryByPlaceholderText('이름 검색')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '타입 묶기' })).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByTestId('ontology-list-offline')).not.toBeInTheDocument();
    // 연결되면 크롬도 다시 산다 — 스켈레톤이 남거나 토글이 계속 죽어 있지 않다.
    expect(await screen.findByTestId('type-filter-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('type-filter-panel-skeleton')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '타입 필터 접기' })).toBeEnabled();
    expect(screen.getByPlaceholderText('이름 검색')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '타입 묶기' })).toBeInTheDocument();
  });

  it('타입 필터가 걸린 채 목록 캐시 없이 오프라인이 되면 좁은 화면 필터 칩도 연결 대기 안내 위에 남지 않는다', async () => {
    const { user, queryClient } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await user.click(within(screen.getByTestId('type-filter-list')).getByRole('button', { name: /^Building/ }));
    expect(screen.getByTestId('active-type-filter-chip')).toBeInTheDocument();
    act(() => onlineManager.setOnline(false));
    act(() => { void queryClient.resetQueries({ queryKey: ['ontologies'] }); });
    await screen.findByTestId('ontology-list-offline');
    // 640px 미만 표시는 CSS(sm:hidden)라 happy-dom 이 계산하지 않는다 — DOM 존재로 확인한다
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
  });

  it('오프라인이어도 목록 데이터가 있으면 기존 화면을 유지한다(안내가 데이터를 덮지 않는다)', async () => {
    const { queryClient } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await pauseQueriesOffline(queryClient, ['ontologies']); // 목록 조회
    expect(screen.queryByTestId('ontology-list-offline')).not.toBeInTheDocument();
    // 받아 둔 목록이 있으면 크롬도 그대로다 — 기다림(스켈레톤·비활성 토글)으로 바뀌지 않는다.
    expect(screen.getByTestId('type-filter-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('type-filter-panel-skeleton')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '타입 필터 접기' })).toBeEnabled();
    expect(screen.getByPlaceholderText('이름 검색')).toBeInTheDocument();
    expect(screen.queryByText('아직 지식 모델이 없습니다')).not.toBeInTheDocument();
    expect(nodeCountOf('instance-graph')).toBe(String(GRAPH.nodes.length));
  });
});

// WD-1705 — 캐시 없이 오프라인이면 스키마 탭이 끝없는 스켈레톤에 갇힌다: 연결 대기로 고친다.
describe('온톨로지 — 스키마 자리 오프라인 보류(WD-1705)', () => {

  it('목록은 받아 둔 채 오프라인에서 스키마 없는 온톨로지로 바꾸면 스켈레톤 대신 연결 대기를 보이고, 연결되면 스키마가 그려진다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6); // 온톨로지 1 스키마 확보
    act(() => onlineManager.setOnline(false));
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' })); // id 2 — 스키마 캐시 없음
    const notice = await screen.findByTestId('ontology-schema-offline');
    expect(await within(notice).findByRole('status')).toHaveTextContent(
      '인터넷 연결이 없어 지식 모델을 불러오지 못하고 있습니다.',
    );
    expect(screen.queryByTestId('graph-loading')).not.toBeInTheDocument();
    // 왼쪽 타입 필터도 스키마를 기다린다(WD-1705 코드 리뷰) — 빈 타입 목록·검색이 안내 옆에 살아 있으면 두 상태가 섞인다.
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('type-filter-panel-skeleton')).toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByText('아직 엔티티 타입이 없습니다')).toBeInTheDocument(); // id 2 빈 스키마
    expect(screen.queryByTestId('ontology-schema-offline')).not.toBeInTheDocument();
  });

  it('스키마가 이미 있으면 오프라인이어도 보던 스키마를 유지한다', async () => {
    const { queryClient } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await pauseQueriesOffline(queryClient, ['ontology']); // 선택한 온톨로지의 스키마 조회
    expect(screen.queryByTestId('ontology-schema-offline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ontology-list-offline')).not.toBeInTheDocument();
    expect(nodeCountOf('schema-graph')).toBe('6');
  });
});

// WD-1705 리뷰 후속 — 스키마 보류는 지식 모델 탭에만 기다림으로 걸고, 오류 뒤 오프라인 재시도는 연결 대기로 보인다.
describe('온톨로지 — 오프라인 보류 리뷰 후속(WD-1705)', () => {
  it('그래프 탐색 탭에서 스키마만 캐시 없이 보류되면 패널은 빈 타입 목록 대신 기다리고, 받아 둔 그래프에 걸린 필터 칩·검색은 그대로다', async () => {
    const { user, queryClient } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await user.click(within(screen.getByTestId('type-filter-list')).getByRole('button', { name: /^Building/ }));
    expect(screen.getByTestId('active-type-filter-chip')).toBeInTheDocument();
    act(() => onlineManager.setOnline(false));
    // 스키마(온톨로지 1)만 비워 캐시 없는 보류를 만든다 — 그래프 캐시는 그대로 둔다
    act(() => { void queryClient.resetQueries({ queryKey: ['ontology', 1], exact: true }); });
    await waitFor(() =>
      expect(queryClient.getQueryState(['ontology', 1])?.fetchStatus).toBe('paused'),
    );
    // 패널: 「타입 0개」로 읽히는 빈 목록 대신 스키마를 기다린다
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('type-filter-panel-skeleton')).toBeInTheDocument();
    // 그래프에 걸린 필터를 알리고 풀 수단(칩)·그래프 도구는 그대로 남는다
    expect(screen.getByTestId('active-type-filter-chip')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('이름 검색')).toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByTestId('type-filter-panel')).toBeInTheDocument();
  });

  it('목록 조회가 오류로 끝난 뒤 오프라인이 되면 눌러도 보류만 되는 「다시 시도」 대신 연결 대기를 보이고, 연결되면 회복한다', async () => {
    let failing = true;
    renderOntology('model', {
      handlers: ontologyHandlers({ summaries: () => (failing ? ONTOLOGY_FAIL : createOntologySummaries()) }),
    });
    expect(await screen.findByText('지식 모델 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    failing = false;
    act(() => onlineManager.setOnline(false));
    expect(await screen.findByTestId('ontology-list-offline')).toBeInTheDocument();
    expect(screen.queryByText('지식 모델 목록을 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    await expectNodeCount('schema-graph', 6);
    expect(screen.queryByTestId('ontology-list-offline')).not.toBeInTheDocument();
  });

  it('스키마 조회가 오류로 끝난 뒤 오프라인이 되면 「다시 시도」 대신 연결 대기를 보이고, 연결되면 스키마가 그려진다', async () => {
    let failing = true;
    const flaky = http.get('/api/v1/ontology/2', () =>
      failing ? HttpResponse.json({ message: '조회 실패' }, { status: 500 }) : undefined,
    );
    const { user } = renderOntology('model', { handlers: [flaky, ...ontologyHandlers()] });
    await expectNodeCount('schema-graph', 6);
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    expect(await screen.findByText('지식 모델을 불러오지 못했습니다.')).toBeInTheDocument();
    failing = false;
    act(() => onlineManager.setOnline(false));
    expect(await screen.findByTestId('ontology-schema-offline')).toBeInTheDocument();
    expect(screen.queryByText('지식 모델을 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByText('아직 엔티티 타입이 없습니다')).toBeInTheDocument();
  });
});

describe('온톨로지 — 되살아나지 않는 오류는 오프라인이어도 오류 안내를 둔다(WD-1705 리뷰 후속)', () => {
  it('스키마가 다시 해도 같은 오류(409)로 끝난 뒤 오프라인이 돼도 「자동으로 다시 불러온다」는 연결 대기로 바꾸지 않는다', async () => {
    const gone = http.get('/api/v1/ontology/2', () => HttpResponse.json({ message: '없음' }, { status: 409 }));
    const { user } = renderOntology('model', { handlers: [gone, ...ontologyHandlers()] });
    await expectNodeCount('schema-graph', 6);
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    expect(await screen.findByText('지식 모델을 불러오지 못했습니다.')).toBeInTheDocument();
    act(() => onlineManager.setOnline(false));
    expect(screen.getByText('지식 모델을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('ontology-schema-offline')).not.toBeInTheDocument();
  });
});
