import { onlineManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { ONTOLOGY_FAIL, ontologyHandlers, type OntologyRecord } from '@/test/msw/ontologyHandlers';

import { createOntologyGraph } from '../../../e2e/factories/ontology.factory';
import { createGate } from './adminShared.test-helpers';
import { expectGraphControls, expectNodeCount, nodeCountOf, renderOntology } from './ontologyTest.test-helpers';

const GRAPH = createOntologyGraph();
const EMPTY = { nodes: [], edges: [] };
const searchBox = () => screen.getByPlaceholderText('이름 검색');

const SECOND_GRAPH = {
  nodes: [
    { key: 'zoning:1', type: 'Zoning', name: '제1종일반주거', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 },
    { key: 'permit:1', type: 'Permit', name: '건축허가', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 },
  ],
  edges: [],
};

/** 그래프 응답을 gate 로 붙잡는 핸들러 — 응답 전 구간(로딩)을 시간에 기대지 않고 만든다 */
function heldGraph(gate: ReturnType<typeof createGate>, status: number, body: unknown) {
  return http.get('/api/v1/ontology/:id/graph', async () => {
    await gate.promise;
    return HttpResponse.json(body as object, { status });
  });
}

describe('온톨로지 탐색 — 0건 빈 상태(WD-1353)', () => {
  it('그래프가 0건이면 제목·설명과 「지식 모델로 이동」을 보인다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers({ graph: EMPTY }) });
    const empty = await screen.findByTestId('instance-graph-empty');
    expect(empty).toHaveTextContent('적재된 그래프가 없습니다');
    expect(empty).toHaveTextContent('지식 모델에 연결한 데이터가 적재되면 이곳에 그래프가 표시됩니다.');
    expect(within(empty).getByRole('button', { name: '지식 모델로 이동' })).toBeVisible();
  });

  it('「지식 모델로 이동」을 누르면 지식 모델 탭으로 간다', async () => {
    const { user, location } = renderOntology('explore', { handlers: ontologyHandlers({ graph: EMPTY }) });
    const empty = await screen.findByTestId('instance-graph-empty');
    await user.click(within(empty).getByRole('button', { name: '지식 모델로 이동' }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=1'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 화면은 기다려 읽는다 (WD-1663)
    await waitFor(() => expect(screen.getByRole('tab', { name: '지식 모델' })).toHaveAttribute('aria-selected', 'true'));
  });

  it('그래프 조회가 실패하면 빈 상태가 아니라 오류와 재시도를 보이고, 재시도로 오류가 사라진다', async () => {
    let failing = true;
    let calls = 0;
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({
        graph: () => {
          calls += 1;
          return failing ? ONTOLOGY_FAIL : GRAPH;
        },
      }),
    });
    // 실패는 「적재된 그래프 없음」으로 오해되지 않게 빈 상태가 아니라 오류 안내로 보인다
    expect(await screen.findByText('그래프를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('instance-graph-empty')).not.toBeInTheDocument();
    const before = calls;
    failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(calls).toBeGreaterThan(before);
    expect(screen.queryByText('그래프를 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('instance-graph-empty')).not.toBeInTheDocument();
  });
});

describe('온톨로지 탐색 — 0건 컨트롤 숨김(WD-1354)', () => {
  it('그래프 0건이면 이름 검색·타입 묶기·타입 필터·접기 토글을 숨기고 자리만 지킨다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers({ graph: EMPTY }) });
    await waitFor(() => expect(nodeCountOf('instance-graph')).toBe('0'));
    // 이름 검색·타입 묶기는 보이지 않게 자리만 지킨다(지우면 툴바·제목이 밀린다)
    expect(searchBox().closest('.invisible')).not.toBeNull();
    expect(screen.getByRole('button', { name: '타입 묶기' }).closest('.invisible')).not.toBeNull();
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    for (const el of screen.queryAllByRole('button', { name: /타입 필터 (접기|펼치기)/ })) expect(el.closest('.invisible')).not.toBeNull();
    // 패널 자리는 같은 폭의 빈 칸으로 남는다(낭독 대상 아님)
    expect(screen.getByTestId('type-filter-panel-empty-slot')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('instance-graph-empty')).toBeInTheDocument();
    // 온톨로지 선택기는 다른 온톨로지로 가는 출구라 유지한다
    expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toBeInTheDocument();
  });

  it('노드가 있으면 컨트롤이 그대로 보인다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expectGraphControls(1);
    expect(searchBox().closest('.invisible')).toBeNull();
  });

  it('노드가 있는 그래프의 검색 0건에서는 이름 검색·타입 필터가 남는다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await user.type(searchBox(), 'zzzznotfound');
    expect(await screen.findByTestId('instance-graph-no-results')).toBeInTheDocument();
    expect(searchBox()).toBeVisible();
    expect(screen.getByTestId('type-filter-panel')).toBeInTheDocument();
  });

  it('응답 전에는 컨트롤이 그려져 있고, 0건 응답이 오면 자리만 남기고 비운다', async () => {
    const gate = createGate();
    renderOntology('explore', { handlers: [heldGraph(gate, 200, EMPTY), ...ontologyHandlers()] });
    expect(await screen.findByTestId('graph-loading')).toBeInTheDocument();
    // 스키마 응답이 도착하면 패널이 그려진다 — 그래프 응답은 계속 붙잡혀 있다
    expect(await screen.findByTestId('type-filter-panel')).toBeInTheDocument();
    expect(searchBox().closest('.invisible')).toBeNull();
    act(() => gate.release());
    expect(await screen.findByTestId('instance-graph-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    expectGraphControls(0, { slotKept: true });
  });

  it.each([
    {
      name: '조회 실패(500)',
      status: 500,
      body: { status: 500, error: 'Internal Server Error', message: '그래프를 불러오지 못했습니다.' },
      expectBody: async () => expect((await screen.findAllByRole('alert')).some((a) => a.textContent?.includes('그래프를 불러오지 못했습니다.'))).toBe(true),
    },
    {
      name: '읽기 제한(403)',
      status: 403,
      body: { status: 403, error: 'Forbidden', code: 'GRAPH_READ_RESTRICTED', message: '이 그래프를 볼 권한이 없습니다.' },
      expectBody: async () => expect(await screen.findByTestId('graph-read-restricted')).toBeInTheDocument(),
    },
  ])('응답 전에는 컨트롤이 그려져 있고 $name 응답에도 컨트롤 자리를 지킨다(WD-1372)', async ({ status, body, expectBody }) => {
    const gate = createGate();
    renderOntology('explore', { handlers: [heldGraph(gate, status, body), ...ontologyHandlers()] });
    expect(await screen.findByTestId('graph-loading')).toBeInTheDocument();
    // 스키마 응답이 도착하면 패널이 그려진다 — 그래프 응답은 계속 붙잡혀 있다
    expect(await screen.findByTestId('type-filter-panel')).toBeInTheDocument();
    expect(searchBox().closest('.invisible')).toBeNull();
    act(() => gate.release());
    await expectBody();
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('type-filter-panel-empty-slot')).toHaveAttribute('aria-hidden', 'true');
    expectGraphControls(0, { slotKept: true });
  });
});

describe('온톨로지 탐색 — 검색 0건(WD-1127)', () => {
  /** 노드가 그려진 탐색 화면 — 검색 0건 오버레이를 만들 준비 */
  async function openExplore() {
    const view = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    return view;
  }

  it('검색 0건 — 검색어 인용·안내 문구를 보이고 「검색 초기화」로 노드가 돌아온다', async () => {
    const { user } = await openExplore();
    await user.type(searchBox(), 'zzzznotfound');
    const overlay = await screen.findByTestId('instance-graph-no-results');
    expect(overlay).toHaveTextContent("'zzzznotfound'");
    expect(overlay).toHaveTextContent('에 대한 결과가 없습니다.');
    expect(overlay).toHaveTextContent('다른 키워드로 검색해 보세요.');
    await user.click(within(overlay).getByRole('button', { name: '검색 초기화' }));
    expect(searchBox()).toHaveValue('');
    expect(screen.queryByTestId('instance-graph-no-results')).not.toBeInTheDocument();
    expect(Number(nodeCountOf('instance-graph'))).toBeGreaterThan(0);
  });

  it('앞뒤 공백이 섞인 검색어도 인용은 trim 한 값이다', async () => {
    const { user } = await openExplore();
    await user.type(searchBox(), '  zzzznotfound  ');
    expect(await screen.findByTestId('instance-graph-no-results')).toHaveTextContent("'zzzznotfound'");
  });

  it('타입 필터가 걸린 상태의 검색 0건 — 검색 쪽 안내(「타입 필터 초기화」 없음)', async () => {
    const { user } = await openExplore();
    const building = within(screen.getByTestId('type-filter-list')).getByRole('button', { name: /^Building/ });
    await user.click(building);
    // 전체 활성에서 첫 클릭은 그 타입만 끈다(#404)
    expect(building).toHaveAttribute('aria-pressed', 'false');
    await user.type(searchBox(), 'zzzznotfound');
    const overlay = await screen.findByTestId('instance-graph-no-results');
    expect(within(overlay).getByRole('button', { name: '검색 초기화' })).toBeVisible();
    expect(within(overlay).queryByRole('button', { name: '타입 필터 초기화' })).not.toBeInTheDocument();
  });

  it('검색어가 다른 타입 노드에만 맞아 타입 필터가 0건으로 만들면 타입 안내 — 「타입 필터 초기화」로 복구한다', async () => {
    const { user } = await openExplore();
    const building = within(screen.getByTestId('type-filter-list')).getByRole('button', { name: /^Building/ });
    await user.click(building);
    expect(building).toHaveAttribute('aria-pressed', 'false');
    // 끈 타입의 노드('강남타워')만 맞는 검색어를 쓴다
    await user.type(searchBox(), '강남타워');
    const overlay = await screen.findByTestId('instance-graph-no-results');
    expect(overlay).toHaveTextContent('선택한 타입에 맞는 노드가 없습니다.');
    expect(within(overlay).queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    await user.click(within(overlay).getByRole('button', { name: '타입 필터 초기화' }));
    expect(screen.queryByTestId('instance-graph-no-results')).not.toBeInTheDocument();
    expect(Number(nodeCountOf('instance-graph'))).toBeGreaterThan(0);
  });
});

// WD-1704 — 오프라인으로 그래프 조회가 보류되면 빈 스켈레톤 대신 연결 대기 안내를 보인다.
// 보류(paused) 쿼리는 isLoading·isError 모두 거짓이라 안내가 없으면 스켈레톤만 계속 보였다.
describe('온톨로지 탐색 — 오프라인 보류(WD-1704)', () => {
  // 테스트가 끊은 연결은 다음 테스트로 넘기지 않는다
  afterEach(() => onlineManager.setOnline(true));

  it('오프라인에서 다른 온톨로지로 바꾸면 연결 대기 안내를 보이고, 연결되면 새 그래프를 그린다', async () => {
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({ graph: (id) => (id === 2 ? SECOND_GRAPH : GRAPH) }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    // 목록·스키마는 이미 받아 둔 상태에서 연결만 끊는다 — 전환한 온톨로지의 그래프만 캐시가 없다
    act(() => onlineManager.setOnline(false));
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    const offline = await screen.findByTestId('graph-offline');
    // DelayedStatus 는 지연 뒤 문구 노드를 갈아 끼우므로 낭독 노드가 나타날 때까지 기다린다(WD-815)
    expect(await within(offline).findByRole('status')).toHaveTextContent(
      '인터넷 연결이 없어 그래프를 불러오지 못하고 있습니다.',
    );
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('graph-loading')).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    await expectNodeCount('instance-graph', SECOND_GRAPH.nodes.length);
    expect(screen.queryByTestId('graph-offline')).not.toBeInTheDocument();
  });

  it('이미 받은 그래프가 있으면 오프라인이 되어도 보던 그래프를 유지한다', async () => {
    const record: OntologyRecord = {};
    const { queryClient } = renderOntology('explore', { handlers: ontologyHandlers({ graph: GRAPH, record }) });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const before = record.graphPaths?.length ?? 0;
    act(() => onlineManager.setOnline(false));
    // 오프라인에서 받은 그래프를 무효화하면 재조회가 보류(isPaused)되지만 data 는 남는다 —
    // 「데이터 없음」 조건이 빠지면 안내가 그래프를 덮어 버리는 회귀를 여기서 잡는다(WD-1704)
    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['ontology', 'graph'] });
    });
    await waitFor(() =>
      expect(queryClient.getQueryCache().findAll({ queryKey: ['ontology', 'graph'] }).some((q) => q.state.fetchStatus === 'paused')).toBe(true),
    );
    expect(record.graphPaths?.length ?? 0).toBe(before);
    expect(screen.queryByTestId('graph-offline')).not.toBeInTheDocument();
    expect(nodeCountOf('instance-graph')).toBe(String(GRAPH.nodes.length));
  });
});
