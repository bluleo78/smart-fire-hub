import type { Query, QueryClient } from '@tanstack/react-query';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { useState } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { TooltipProvider } from '@/components/ui/tooltip';
import { AuthContext } from '@/hooks/auth-context-value';
import { ONTOLOGY_FAIL, ontologyHandlers, type OntologyRecord } from '@/test/msw/ontologyHandlers';
import { renderScreen } from '@/test/renderScreen';
import { pressTab, tapKey } from '@/test/tabPress';
import { testAuthValue } from '@/test/testAuthValue';
import type { GraphData, OntologySchema } from '@/types/ontology';

import { createDataset } from '../../../e2e/factories/dataset.factory';
import { createOntologySummaries } from '../../../e2e/factories/mapping.factory';
import { createEntityTypeMutation, createOntologyGraph, createOntologySchema } from '../../../e2e/factories/ontology.factory';
import { ADMIN_PERMISSION_CODES, chooseOption, createGate, permissionsHandler, sleep } from './adminShared.test-helpers';
import { resetConnectionAfterEach, setOnline } from './adminTest.test-helpers';
import OntologyPage from './OntologyPage';
import { lastOntologyStorageKey } from './ontologySelection';
import { captureOntologyWrite, expectGraphControls, expectNodeCount, expectOnlyExpanded, nodeCountOf, openDrawerOf, renderOntology } from './ontologyTest.test-helpers';

const GRAPH = createOntologyGraph();
const instanceGraph = () => screen.getByTestId('instance-graph');
const typeButton = (name: RegExp) => within(screen.getByTestId('type-filter-list')).getByRole('button', { name });

// 온톨로지 기억 키 — 화면 테스트의 로그인 사용자·테넌트(testAuthValue)로 만든다
const LAST_ONTOLOGY_KEY = lastOntologyStorageKey(testAuthValue.user!.id, testAuthValue.activeTenantId)!;
const combobox = () => screen.getByRole('combobox', { name: '지식 모델 선택' });

/** 타입 칩 전부 */
const chips = () => within(screen.getByTestId('type-filter-list')).getAllByRole('button');

/** 칩을 하나씩 눌러 모두 끈다 — 매 클릭 뒤 눌림 해제를 확인해 다음 클릭이 갱신된 화면을 누르게 한다 */
async function turnAllChipsOff(user: ReturnType<typeof renderOntology>['user']) {
  for (const chip of chips()) {
    await user.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'false');
  }
}

/** 서버의 그래프 읽기 제한 응답(WD-28) */
const RESTRICTED = {
  status: 403,
  body: {
    status: 403,
    error: 'Forbidden',
    message: '이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 표시할 수 없습니다.',
    code: 'GRAPH_READ_RESTRICTED',
  },
};

describe('온톨로지 — 그래프 탐색 렌더', () => {
  it('모킹 그래프의 노드 수만큼 그려지고 타입 필터는 6타입이다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(within(screen.getByTestId('type-filter-list')).getAllByRole('button')).toHaveLength(6);
    expect(screen.getByRole('tab', { name: '그래프 탐색' })).toHaveAttribute('aria-selected', 'true');
  });

  it('비관리자(USER)도 그래프 탐색이 렌더된다', async () => {
    renderOntology('explore', { admin: false, handlers: ontologyHandlers() });
    expect(await screen.findByTestId('type-filter-panel')).toBeInTheDocument();
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
  });

  it('대체 노드 목록이 전체 노드·관계 수를 접근 가능한 이름으로 노출한다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const list = screen.getByTestId('instance-graph-node-list');
    expect(list).toHaveAttribute('aria-label', `지식그래프 노드 ${GRAPH.nodes.length}개, 관계 ${GRAPH.edges.length}개`);
    const items = list.querySelectorAll('[data-graph-item]');
    expect(items).toHaveLength(GRAPH.nodes.length);
    // incident-1 은 OCCURRED_AT/CAUSED_BY/RESULTED_IN/VIOLATED 4개 관계를 갖는다
    expect(items[0]).toHaveTextContent(`${GRAPH.nodes[0].name} (Incident) — 관계 4개`);
    // roving tabIndex — 탭 스톱은 첫 항목 1개뿐
    expect(items[0]).toHaveAttribute('tabindex', '0');
    expect(items[1]).toHaveAttribute('tabindex', '-1');
    // 캔버스 자체는 대체 텍스트가 없으므로 접근성 트리에서 제외된다
    expect(instanceGraph().querySelectorAll(':scope > div[aria-hidden="true"]')).toHaveLength(1);
  });

  it('자기 자신을 잇는 관계는 대체 목록에서 한 번만 센다 (WD-1998)', async () => {
    // incident-1 에는 자기 관계 1개와 건물로 가는 보통 관계 1개만 남긴다 — 합은 2(자기 관계를 두 번 세면 3)
    const edge = (type: string, objectKey: string) => ({ ...GRAPH.edges[0], type, subjectKey: GRAPH.nodes[0].key, objectKey });
    const building = GRAPH.nodes.find((n) => n.name === '강남타워')!;
    const graph = createOntologyGraph({ edges: [edge('RELATED_TO', GRAPH.nodes[0].key), edge('OCCURRED_AT', building.key)] });
    renderOntology('explore', { handlers: ontologyHandlers({ graph }) });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const items = [...screen.getByTestId('instance-graph-node-list').querySelectorAll('[data-graph-item]')];
    const labels = items.map((i) => i.textContent);
    expect(labels).toContain('강남구 오피스텔 화재(2026-03-02) (Incident) — 관계 2개');
    expect(labels).toContain('강남타워 (Building) — 관계 1개');
  });
});

describe('온톨로지 — 노드 상세 서랍(대체 목록 경로)', () => {

  it('노드를 열면 서랍에 이름과 인접 관계(나가는·들어오는)가 표시된다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const drawer = await openDrawerOf(user, '강남타워');
    expect(drawer).toHaveTextContent('강남타워');
    expect(drawer).toHaveTextContent('HAS_EQUIPMENT');
    expect(drawer).toHaveTextContent('스프링클러설비');
    expect(drawer).toHaveTextContent('OCCURRED_AT');
  });

  it('서랍 관계를 누르면 인접 노드 상세로 바뀐다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const drawer = await openDrawerOf(user, '강남타워');
    await user.click(within(drawer).getByRole('button', { name: '스프링클러설비' }));
    expect(within(drawer).getByRole('heading')).toHaveTextContent('Equipment');
    expect(drawer).toHaveTextContent('스프링클러설비');
  });

  it('노드의 schemaVersion 이 현재 스키마와 같으면 구버전 표시 없이 버전만 노출된다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await openDrawerOf(user, '강남구 오피스텔 화재');
    const badge = screen.getByTestId('node-schema-version');
    expect(badge).toHaveTextContent(/^적재 시점 스키마 v1$/);
    expect(badge).not.toHaveTextContent('구버전');
  });

  it('노드에 schemaVersion 이 없으면(레거시) 버전 표시가 나타나지 않는다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await openDrawerOf(user, '송파구 아파트 화재');
    expect(screen.queryByTestId('node-schema-version')).not.toBeInTheDocument();
  });

  it('노드의 schemaVersion 이 현재 스키마보다 낮으면 구버전 표시가 강조된다', async () => {
    // 구버전 배지 기준은 /ontologies 목록에서 파생한 schemaVersionByOntologyId 맵이다(#678) — id=1 항목을 v2 로 올린다
    const summaries = createOntologySummaries().map((o) => (o.id === 1 ? { ...o, schemaVersion: 2 } : o));
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({ summaries, schemas: { 1: createOntologySchema({ schemaVersion: 2 }) } }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await openDrawerOf(user, '강남타워');
    expect(screen.getByTestId('node-schema-version')).toHaveTextContent('적재 시점 스키마 v1(구버전)');
  });

  it('다른 온톨로지로 바꾸면 이전 온톨로지에서 연 노드 서랍이 닫힌다 (WD-1678)', async () => {
    // #677 전환 테스트와 같은 방식 — 두 번째 온톨로지(건축물 대장)의 스키마·그래프를 따로 깔아
    // 전환 후 재조회 결과가 확실히 달라지게 한다
    const second = createOntologySchema({
      domain: '건축물 대장',
      entities: [
        { type: 'Zoning', description: '용도지역', naming: '본문 표기 보존', resolution: 'exact', properties: [] },
        { type: 'Permit', description: '인허가', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
      ],
      relations: [],
    });
    const secondGraph: GraphData = {
      nodes: [
        { key: 'zoning:1', type: 'Zoning', name: '제1종일반주거', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 },
        { key: 'permit:1', type: 'Permit', name: '건축허가', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 },
        { key: 'permit:2', type: 'Permit', name: '사용승인', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 },
      ],
      edges: [],
    };
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({
        schemas: { 1: createOntologySchema(), 2: second },
        graph: (id) => (id === 2 ? secondGraph : GRAPH),
      }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await openDrawerOf(user, GRAPH.nodes[0].name);
    // 온톨로지 선택을 다른 항목으로 바꾼다 — 기존 #677 전환 테스트와 같은 방식으로 콤보/리스트에서 선택
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    // 전환 후: 서랍이 닫혀 있고(Drawer 요소 표시 없음) 그래프는 새 온톨로지로 재조회된다
    await waitFor(() => expect(screen.queryByTestId('node-detail-drawer')).not.toBeInTheDocument());
    await expectNodeCount('instance-graph', secondGraph.nodes.length);
    // 리셋이 이후 선택 진입을 막지 않는지 — 새 온톨로지 그래프에서 노드를 다시 열 수 있어야 한다
    const newDrawer = await openDrawerOf(user, secondGraph.nodes[0].name);
    expect(newDrawer).toHaveTextContent('제1종일반주거');
  });

  // (WD-1796) 이름의 노드 행만 펼침이고 열린 서랍을 가리키는가 — null 이면 모두 접힘
  const expectExpandedNode = (name: string | null) => expectOnlyExpanded('instance-graph-node-list', name, 'node-detail-drawer');

  it('노드 행이 상세 패널의 열림을 펼침 상태로 드러내고 닫으면 접힌다 (WD-1796)', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expectExpandedNode(null);

    await openDrawerOf(user, GRAPH.nodes[0].name);
    expectExpandedNode(GRAPH.nodes[0].name);
    // 같은 행을 다시 눌러도 닫히지 않는다(토글이 아니다)
    await openDrawerOf(user, GRAPH.nodes[0].name);
    expectExpandedNode(GRAPH.nodes[0].name);

    const drawer = await openDrawerOf(user, GRAPH.nodes[1].name);
    expectExpandedNode(GRAPH.nodes[1].name);

    await user.click(within(drawer).getByRole('button', { name: '닫기' }));
    expect(screen.queryByTestId('node-detail-drawer')).not.toBeInTheDocument();
    expectExpandedNode(null);
  });

  it('서랍 안 관계 버튼으로 옮기면 펼침 표시도 그 노드 행으로 옮겨 간다 (WD-1796)', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const drawer = await openDrawerOf(user, GRAPH.nodes[0].name);

    await user.click(within(drawer).getByRole('button', { name: '강남타워' }));
    expectExpandedNode('강남타워');
  });
});

describe('온톨로지 — 표 투영 노드 출처·속성(WD-382)', () => {
  /** 표(데이터셋) 투영 노드 하나를 기본 그래프에 더한다 — 청크가 없고 출처 데이터셋만 있다 */
  const withTableNode = (extra: Record<string, unknown>) => {
    const tableNode = { ...GRAPH.nodes[0], key: 'incident-table', name: '표 화재사건8', sourceChunkCount: 0, ...extra };
    return { nodes: [...GRAPH.nodes, tableNode], edges: GRAPH.edges };
  };

  it('표 투영 노드는 출처 데이터셋 이름과 적재된 속성을 보이고 「출처 청크 0개」를 보이지 않는다', async () => {
    const graph = withTableNode({ sourceDatasetIds: [999, 7], properties: { 피해액: 9077284, 원인: '누전' } });
    const { user } = renderOntology('explore', {
      handlers: [
        http.get('/api/v1/datasets/999', () => HttpResponse.json(createDataset({ id: 999, name: 'QA 화재 시각' }))),
        ...ontologyHandlers({ graph }),
      ],
    });
    await expectNodeCount('instance-graph', graph.nodes.length);
    const drawer = await openDrawerOf(user, '표 화재사건8');
    // 데이터셋 이름은 비동기로 채워지므로 이름이 뜰 때까지 기다린 뒤 전체 문구를 본다
    const provenance = within(drawer).getByTestId('node-source-datasets');
    await waitFor(() => expect(provenance).toHaveTextContent('출처 데이터셋: QA 화재 시각 외 1개'));
    expect(within(provenance).getByRole('link', { name: 'QA 화재 시각' })).toHaveAttribute('href', '/data/datasets/999');
    expect(within(drawer).queryByText(/출처 청크/)).not.toBeInTheDocument();
    const props = within(drawer).getByTestId('node-properties');
    expect([...props.querySelectorAll('dt')].map((el) => el.textContent)).toEqual(['피해액', '원인']);
    expect([...props.querySelectorAll('dd')].map((el) => el.textContent)).toEqual(['9,077,284', '누전']);
  });

  it('데이터셋 이름을 못 읽으면(권한 없음) id 로 출처를 보인다', async () => {
    const graph = withTableNode({ sourceDatasetIds: [999] });
    const { user } = renderOntology('explore', {
      handlers: [
        http.get('/api/v1/datasets/999', () => HttpResponse.json({ message: '권한이 없습니다' }, { status: 403 })),
        ...ontologyHandlers({ graph }),
      ],
    });
    await expectNodeCount('instance-graph', graph.nodes.length);
    const drawer = await openDrawerOf(user, '표 화재사건8');
    await waitFor(() => expect(within(drawer).getByTestId('node-source-datasets')).toHaveTextContent(/^출처 데이터셋: 데이터셋 #999$/));
  });

  it('문서 노드는 지금처럼 청크 수로 출처를 보이고 속성 칸이 없다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const docNode = GRAPH.nodes[0];
    const drawer = await openDrawerOf(user, docNode.name);
    expect(within(drawer).getByText(`출처 청크 ${docNode.sourceChunkCount}개`)).toBeInTheDocument();
    expect(within(drawer).queryByTestId('node-source-datasets')).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId('node-properties')).not.toBeInTheDocument();
  });
});

describe('온톨로지 — 타입 필터와 이름 검색', () => {
  it('기본(전체 표시)에서 타입을 누르면 그 타입만 숨겨지고, 다시 누르면 전체로 돌아온다(#404)', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const buildings = GRAPH.nodes.filter((n) => n.type === 'Building').length;
    expect(typeButton(/Building/)).toHaveAttribute('aria-pressed', 'true');
    await user.click(typeButton(/Building/));
    expect(typeButton(/Building/)).toHaveAttribute('aria-pressed', 'false');
    await expectNodeCount('instance-graph', GRAPH.nodes.length - buildings);
    await user.click(typeButton(/Building/));
    expect(typeButton(/Building/)).toHaveAttribute('aria-pressed', 'true');
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
  });

  it('resolution 그룹 헤더가 보이고 「전체」 리셋이 필터를 복원한다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const panel = screen.getByTestId('type-filter-panel');
    expect(within(panel).getByText('정확 매칭')).toBeInTheDocument();
    expect(within(panel).getByText('임베딩 해소')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
    await user.click(typeButton(/Building/));
    await expectNodeCount('instance-graph', GRAPH.nodes.length - 1);
    await user.click(within(panel).getByRole('button', { name: '전체' }));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
  });

  it('대체 노드 목록은 이름 검색·타입 필터 결과와 동기화된다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const list = screen.getByTestId('instance-graph-node-list');
    await user.type(screen.getByPlaceholderText('이름 검색'), '강남');
    await expectNodeCount('instance-graph', 2);
    expect(list.querySelectorAll('[data-graph-item]')).toHaveLength(2);
    expect(list).toHaveAttribute('aria-label', expect.stringMatching(/노드 2개/));
    // Incident 를 끄면 검색 결과 중 Building 만 남는다(교집합 1건)
    await user.click(typeButton(/^Incident/));
    await expectNodeCount('instance-graph', 1);
    const items = list.querySelectorAll('[data-graph-item]');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(/강남타워 \(Building\)/);
  });

  it('타입별 개수 배지는 이름 검색 결과를 반영한다(#413)', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(typeButton(/^Incident/)).toHaveTextContent('Incident2');
    expect(typeButton(/^Building/)).toHaveTextContent('Building1');
    await user.type(screen.getByPlaceholderText('이름 검색'), '존재하지않는이름XYZ123');
    expect(await screen.findByTestId('instance-graph-no-results')).toHaveTextContent('에 대한 결과가 없습니다.');
    expect(typeButton(/^Incident/)).toHaveTextContent('Incident0');
    expect(typeButton(/^Building/)).toHaveTextContent('Building0');
    await user.clear(screen.getByPlaceholderText('이름 검색'));
    await user.type(screen.getByPlaceholderText('이름 검색'), '강남');
    await waitFor(() => expect(typeButton(/^Incident/)).toHaveTextContent('Incident1'));
    expect(typeButton(/^Building/)).toHaveTextContent('Building1');
  });

  it('이름 검색으로 상대 노드가 가려져도 관계 수는 실제 값을 유지한다(#405)', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await user.type(screen.getByPlaceholderText('이름 검색'), '2026-03');
    await expectNodeCount('instance-graph', 1);
    const items = screen.getByTestId('instance-graph-node-list').querySelectorAll('[data-graph-item]');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(/관계 4개/);
  });

  it('온톨로지를 바꾸면 그 온톨로지 경로로 그래프를 재조회하고 캔버스·타입 필터가 함께 바뀐다(#677)', async () => {
    const second = createOntologySchema({
      domain: '건축물 대장',
      entities: [
        { type: 'Zoning', description: '용도지역', naming: '본문 표기 보존', resolution: 'exact', properties: [] },
        { type: 'Permit', description: '인허가', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
      ],
      relations: [],
    });
    const secondGraph: GraphData = {
      nodes: [
        { key: 'zoning:1', type: 'Zoning', name: '제1종일반주거', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 },
        { key: 'permit:1', type: 'Permit', name: '건축허가', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 },
        { key: 'permit:2', type: 'Permit', name: '사용승인', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 },
      ],
      edges: [],
    };
    const record: OntologyRecord = { graphPaths: [] };
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({
        schemas: { 1: createOntologySchema(), 2: second },
        graph: (id) => (id === 2 ? secondGraph : GRAPH),
        record,
      }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(within(screen.getByTestId('type-filter-list')).getAllByRole('button')).toHaveLength(6);
    expect(record.graphPaths).toEqual(['/api/v1/ontology/1/graph']);

    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));

    await waitFor(() => expect(within(screen.getByTestId('type-filter-list')).getAllByRole('button')).toHaveLength(2));
    expect(typeButton(/^Zoning/)).toBeInTheDocument();
    expect(typeButton(/^Permit/)).toBeInTheDocument();
    expect(within(screen.getByTestId('type-filter-list')).queryByRole('button', { name: /^Incident/ })).not.toBeInTheDocument();
    await expectNodeCount('instance-graph', secondGraph.nodes.length);
    expect(record.graphPaths).toContain('/api/v1/ontology/2/graph');
  });
});

// (WD-1748) 상세에 열린 노드가 이름 검색·타입 필터로 그래프에 숨으면 까닭과 「그래프에서 보기」를 보인다.
describe('숨은 노드 안내 (WD-1748)', () => {
  const TITLE = '그래프에 숨겨진 노드';
  const searchBox = () => screen.getByPlaceholderText('이름 검색');
  const showButton = () => screen.getByRole('button', { name: '그래프에서 보기' });
  const allOn = () => {
    for (const chip of chips()) expect(chip).toHaveAttribute('aria-pressed', 'true');
  };

  async function open() {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    return user;
  }
  type User = Awaited<ReturnType<typeof open>>;

  /** 노드 `from` 을 열고 관계 버튼으로 `to` 로 옮긴 서랍 */
  async function follow(user: User, from: string, to: string) {
    const drawer = await openDrawerOf(user, from);
    await user.click(within(drawer).getByRole('button', { name: to }));
    return drawer;
  }

  it('검색에 걸린 노드로 옮기면 까닭을 보이되 검색은 그대로이고, 버튼을 누르면 검색만 푼다', async () => {
    const user = await open();
    await user.type(searchBox(), '강남');
    await expectNodeCount('instance-graph', 2);
    const drawer = await follow(user, '강남타워', '스프링클러설비');

    expect(within(drawer).getByText(TITLE)).toBeInTheDocument();
    expect(within(drawer).getByText('이름 검색 「강남」')).toBeInTheDocument();
    expect(searchBox()).toHaveValue('강남');
    await expectNodeCount('instance-graph', 2);

    await user.click(showButton());

    expect(searchBox()).toHaveValue('');
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByTestId('node-detail-drawer')).toHaveTextContent('스프링클러설비');
  });

  it('타입 필터에 걸리면 그 타입만 켜고 다른 꺼진 타입은 그대로 둔다', async () => {
    const user = await open();
    await user.click(typeButton(/^Equipment/));
    await user.click(typeButton(/^Cause/));
    await follow(user, '강남타워', '스프링클러설비');
    expect(screen.getByText('타입 필터 「Equipment」 꺼짐')).toBeInTheDocument();

    await user.click(showButton());

    expect(typeButton(/^Equipment/)).toHaveAttribute('aria-pressed', 'true');
    expect(typeButton(/^Cause/)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('꺼진 타입이 그것뿐이면 버튼으로 전체가 되어 「전체」 버튼이 사라진다', async () => {
    const user = await open();
    await user.click(typeButton(/^Equipment/));
    await follow(user, '강남타워', '스프링클러설비');

    await user.click(showButton());

    allOn();
    expect(within(screen.getByTestId('type-filter-panel')).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
  });

  it('검색과 타입 필터에 모두 걸리면 까닭 둘을 보이고 한 번에 푼다', async () => {
    const user = await open();
    await user.type(searchBox(), '강남');
    await user.click(typeButton(/^Equipment/));
    await follow(user, '강남타워', '스프링클러설비');
    expect(screen.getByText('이름 검색 「강남」 · 타입 필터 「Equipment」 꺼짐')).toBeInTheDocument();

    await user.click(showButton());

    expect(searchBox()).toHaveValue('');
    allOn();
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('검색에만 걸렸으면 버튼이 꺼 둔 타입을 켜지 않는다', async () => {
    const user = await open();
    await user.type(searchBox(), '강남');
    await user.click(typeButton(/^Cause/));
    await follow(user, '강남타워', '스프링클러설비');

    await user.click(showButton());

    expect(searchBox()).toHaveValue('');
    expect(typeButton(/^Cause/)).toHaveAttribute('aria-pressed', 'false');
  });

  it('타입에만 걸렸으면 버튼이 검색어를 지우지 않는다', async () => {
    const user = await open();
    await user.type(searchBox(), '강남');
    await user.click(typeButton(/^Building/));
    await follow(user, '강남구 오피스텔 화재(2026-03-02)', '강남타워');
    expect(screen.getByText('타입 필터 「Building」 꺼짐')).toBeInTheDocument();

    await user.click(showButton());

    expect(searchBox()).toHaveValue('강남');
    await expectNodeCount('instance-graph', 2);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('검색에 맞는 노드로 옮기면 안내가 없다', async () => {
    const user = await open();
    await user.type(searchBox(), '강남');
    const drawer = await follow(user, '강남구 오피스텔 화재(2026-03-02)', '강남타워');
    expect(within(drawer).getByRole('heading')).toHaveTextContent('Building');
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('노드를 연 채 검색어를 바꾸면 안내가 따라 나타나고 사라지며, 앞뒤 공백은 무시한다', async () => {
    const user = await open();
    await openDrawerOf(user, '강남타워');

    await user.type(searchBox(), '  강남 ');
    expect(screen.queryByText(TITLE)).toBeNull();

    await user.clear(searchBox());
    await user.type(searchBox(), ' 누전 ');
    expect(screen.getByText('이름 검색 「누전」')).toBeInTheDocument();

    await user.clear(searchBox());
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('모든 타입을 끈 때 버튼을 누르면 그 노드의 타입만 켜진다', async () => {
    const user = await open();
    await openDrawerOf(user, '강남타워');
    await turnAllChipsOff(user);
    await expectNodeCount('instance-graph', 0);

    await user.click(showButton());

    for (const chip of chips())
      expect(chip).toHaveAttribute('aria-pressed', /^Building/.test(chip.textContent ?? '') ? 'true' : 'false');
    await expectNodeCount('instance-graph', 1);
  });

  // (WD-1808) 「타입 묶기」가 켜져 있으면 버튼이 묶기도 끄므로, 까닭 끝에 미리 알린다.
  const groupButton = () => screen.getByRole('button', { name: '타입 묶기' });

  it('묶기를 켠 채 검색에 걸리면 까닭 끝에 묶기를 더하고, 버튼으로 검색과 묶기를 함께 푼다', async () => {
    const user = await open();
    await user.click(groupButton());
    await user.type(searchBox(), '강남');
    const drawer = await follow(user, '강남타워', '스프링클러설비');
    expect(within(drawer).getByText('이름 검색 「강남」 · 타입 묶기 켜짐')).toBeInTheDocument();

    await user.click(showButton());

    expect(searchBox()).toHaveValue('');
    expect(groupButton()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByTestId('node-detail-drawer')).toHaveTextContent('스프링클러설비');
  });

  it('묶기를 켠 채 타입 필터에 걸리면 까닭에 묶기를 더하고, 버튼으로 그 타입만 켜며 묶기를 푼다', async () => {
    const user = await open();
    await user.click(groupButton());
    await user.click(typeButton(/^Equipment/));
    await user.click(typeButton(/^Cause/));
    await follow(user, '강남타워', '스프링클러설비');
    expect(screen.getByText('타입 필터 「Equipment」 꺼짐 · 타입 묶기 켜짐')).toBeInTheDocument();

    await user.click(showButton());

    expect(typeButton(/^Equipment/)).toHaveAttribute('aria-pressed', 'true');
    expect(typeButton(/^Cause/)).toHaveAttribute('aria-pressed', 'false');
    expect(groupButton()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('검색·타입 필터·묶기 셋 모두 걸리면 까닭 셋을 보이고 한 번에 푼다', async () => {
    const user = await open();
    await user.click(groupButton());
    await user.type(searchBox(), '강남');
    await user.click(typeButton(/^Equipment/));
    await follow(user, '강남타워', '스프링클러설비');
    expect(screen.getByText('이름 검색 「강남」 · 타입 필터 「Equipment」 꺼짐 · 타입 묶기 켜짐')).toBeInTheDocument();

    await user.click(showButton());

    expect(searchBox()).toHaveValue('');
    allOn();
    expect(groupButton()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('묶기만 켜져 있으면 안내가 없고 묶기도 그대로다', async () => {
    const user = await open();
    await user.click(groupButton());
    await follow(user, '강남타워', '스프링클러설비');

    expect(screen.queryByText(TITLE)).toBeNull();
    expect(groupButton()).toHaveAttribute('aria-pressed', 'true');
  });

  it('안내가 보이는 동안 묶기를 켜고 끄면 까닭이 바로 바뀐다', async () => {
    const user = await open();
    await user.type(searchBox(), '강남');
    await follow(user, '강남타워', '스프링클러설비');
    expect(screen.getByText('이름 검색 「강남」')).toBeInTheDocument();

    await user.click(groupButton());
    expect(screen.getByText('이름 검색 「강남」 · 타입 묶기 켜짐')).toBeInTheDocument();

    await user.click(groupButton());
    expect(screen.getByText('이름 검색 「강남」')).toBeInTheDocument();
  });
});

describe('타입 필터 0개 허용 (WD-1641)', () => {
  it('칩을 모두 끄면 모두 꺼진 채 0건 안내와 「타입 필터 초기화」가 보인다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await turnAllChipsOff(user);
    // 마지막 칩을 꺼도 전체로 튀지 않는다 — 모든 칩이 꺼진 채로 남는다
    for (const chip of chips()) expect(chip).toHaveAttribute('aria-pressed', 'false');
    await expectNodeCount('instance-graph', 0);
    expect(await screen.findByText('선택한 타입에 맞는 노드가 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '타입 필터 초기화' })).toBeInTheDocument();
  });

  it('0개 상태에서 「전체」·「타입 필터 초기화」를 누르면 모두 켜지고 「전체」가 사라진다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const panel = screen.getByTestId('type-filter-panel');
    await turnAllChipsOff(user);
    await user.click(within(panel).getByRole('button', { name: '전체' }));
    // WD-1986: 사라진 「전체」 대신 같은 패널의 「타입 검색」 입력이 초점을 받는다.
    expect(within(panel).getByRole('textbox', { name: '타입 검색' })).toHaveFocus();
    for (const chip of chips()) expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
    await expectNodeCount('instance-graph', GRAPH.nodes.length);

    await turnAllChipsOff(user);
    await user.click(await screen.findByRole('button', { name: '타입 필터 초기화' }));
    for (const chip of chips()) expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
  });

  it('0개 상태에서 칩 하나를 켜면 그 타입만 켜진다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await turnAllChipsOff(user);
    await user.click(typeButton(/^Building/));
    for (const chip of chips()) {
      expect(chip).toHaveAttribute('aria-pressed', /^Building/.test(chip.textContent ?? '') ? 'true' : 'false');
    }
    await expectNodeCount('instance-graph', GRAPH.nodes.filter((n) => n.type === 'Building').length);
  });

  it('처음에는 모든 칩이 켜져 있고 「전체」 버튼이 없다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(chips()).toHaveLength(6);
    for (const chip of chips()) expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByTestId('type-filter-panel')).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
  });

  it('칩 하나를 껐다 다시 켜면 「전체」 버튼이 사라진다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const panel = screen.getByTestId('type-filter-panel');
    await user.click(typeButton(/^Building/));
    expect(within(panel).getByRole('button', { name: '전체' })).toBeInTheDocument();
    await user.click(typeButton(/^Building/));
    expect(within(panel).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
  });

  it('0개 상태에서 새 타입이 생기면 새 타입만 켜진 채 나타난다', async () => {
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema() };
    const created = http.post('/api/v1/ontology/1/entity-types', () => {
      // 서버가 새 타입을 가진 스키마를 돌려주도록 저장소를 갱신한다 — 응답 뒤 재조회가 새 타입을 본다
      schemas[1] = createOntologySchema({
        schemaVersion: 2,
        entities: [...createOntologySchema().entities, { id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }],
      });
      return HttpResponse.json(createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }));
    });
    const { user } = renderOntology('model', { handlers: [created, ...ontologyHandlers({ schemas })] });
    await waitFor(() => expect(chips()).toHaveLength(6));
    await turnAllChipsOff(user);

    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await user.click(await screen.findByRole('button', { name: '타입 추가' }));
    await user.type(await screen.findByLabelText(/타입 이름/), 'Sensor');
    await user.click(screen.getByRole('button', { name: '타입 만들기' }));
    expect(await screen.findByTestId('outline-entity-7')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await waitFor(() => expect(typeButton(/^Sensor/)).toHaveAttribute('aria-pressed', 'true'));
    for (const chip of chips()) {
      if (!/^Sensor/.test(chip.textContent ?? '')) expect(chip).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('0개 상태에서 다른 온톨로지로 바꾸면 새 타입이 모두 켜진 null(전체)이라 「전체」 버튼이 없다 (WD-1641)', async () => {
    const second = createOntologySchema({
      domain: '건축물 대장',
      entities: [
        { type: 'Zoning', description: '용도지역', naming: '본문 표기 보존', resolution: 'exact', properties: [] },
        { type: 'Permit', description: '인허가', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
      ],
      relations: [],
    });
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({ schemas: { 1: createOntologySchema(), 2: second } }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await turnAllChipsOff(user);

    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(chips()).toHaveLength(2));
    // 새 온톨로지의 타입이 전부 켜진 채라면 「전체」 상태(null)여야 한다 — 모두 담은 Set 이면 「전체」 버튼·좁은 화면 배너가 헛되이 남는다
    for (const chip of chips()) expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByTestId('type-filter-panel')).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
  });

  it('지식 모델 탭에서 칩 하나를 껐다 「전체」로 돌리면 그 타입 노드가 다시 활성이다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 5);
    await user.click(within(screen.getByTestId('type-filter-panel')).getByRole('button', { name: '전체' }));
    await expectNodeCount('schema-graph', 6);
    expect(screen.getByTestId('schema-graph-type-list')).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');
  });

  it('지식 모델 탭에서 칩을 모두 끄면 노드 0개이고 「전체」로 돌리면 모두 돌아온다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await turnAllChipsOff(user);
    await expectNodeCount('schema-graph', 0);
    await user.click(within(screen.getByTestId('type-filter-panel')).getByRole('button', { name: '전체' }));
    await expectNodeCount('schema-graph', 6);
  });

  it('0개 상태면 좁은 화면 배너가 「선택한 타입 없음」과 「전체 보기」를 보이고 「만 보는 중」은 뺀다 (WD-1641)', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    // 처음(null)에는 배너가 없다
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
    await turnAllChipsOff(user);
    // 640px 미만 표시는 CSS(sm:hidden)라 happy-dom 이 계산하지 않는다 — DOM 존재·문구로 확인한다
    const banner = screen.getByTestId('active-type-filter-chip');
    // 캔버스 위에 뜨는 칩이라 접기 버튼을 옮길 때 피할 대상 표식을 단다(WD-1896)
    expect(banner).toHaveAttribute('data-graph-overlay');
    expect(within(banner).getByTestId('active-type-filter-label')).toHaveTextContent('선택한 타입 없음');
    expect(within(banner).queryByTestId('active-type-filter-suffix')).not.toBeInTheDocument();
    expect(banner).not.toHaveTextContent('만 보는 중');
    await user.click(within(banner).getByRole('button', { name: '전체 보기' }));
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
    for (const chip of chips()) expect(chip).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('온톨로지 — 지식 모델 → 그래프 탐색 드릴다운', () => {
  /** 지식 모델 탭의 대체 타입 목록에서 두 번째 타입(Building)을 키보드로 드릴다운한다 */
  async function drillDownBuilding(user: ReturnType<typeof renderOntology>['user']) {
    await waitFor(() => expect(screen.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6'));
    const list = screen.getByTestId('schema-graph-type-list');
    list.querySelector<HTMLElement>('[data-graph-item]')!.focus();
    await user.keyboard('{ArrowDown}');
    expect(list.querySelectorAll('[data-graph-item]')[1]).toHaveFocus();
    await user.keyboard('{Enter}');
    // WD-1680: 읽기 모드에서 타입을 열면 상세 패널이 뜨고, 그래프 탐색은 패널 버튼으로 간다
    await user.click(within(await screen.findByTestId('type-detail-panel')).getByRole('button', { name: '그래프 탐색에서 보기' }));
  }

  it('키보드로 타입을 드릴다운하면 그래프 탐색 탭으로 가 그 타입만 걸러 보인다', async () => {
    const { user, location } = renderOntology('model', { handlers: ontologyHandlers() });
    await drillDownBuilding(user);
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    await expectNodeCount('instance-graph', 1);
    expect(typeButton(/^Building/)).toHaveAttribute('aria-pressed', 'true');
  });

  it('드릴다운으로 걸린 타입 필터를 칩으로 알리고 「전체 보기」로 푼다(WD-384)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
    await drillDownBuilding(user);
    await expectNodeCount('instance-graph', 1);
    const chip = screen.getByTestId('active-type-filter-chip');
    expect(chip).toHaveTextContent('Building만 보는 중');
    await user.click(within(chip).getByRole('button', { name: '전체 보기' }));
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
    await waitFor(() => expect(instanceGraph()).not.toHaveAttribute('data-node-count', '1'));
  });

  it('드릴다운 필터가 걸렸어도 그래프 조회가 실패하면 필터 칩을 띄우지 않는다(WD-870)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ graph: () => ONTOLOGY_FAIL }) });
    await drillDownBuilding(user);
    expect(await screen.findByText('그래프를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  it('타입이 하나뿐인 온톨로지에서 드릴다운하면 필터가 걸리지 않아 「전체」 버튼·필터 배너가 없다 (WD-1654)', async () => {
    // 타입 1개 = 그 타입만 고르는 것이 곧 「전부 켬」이다 — 필터가 걸린 것처럼 보이면 안 된다.
    const base = createOntologySchema();
    const single = createOntologySchema({ entities: base.entities.filter((e) => e.type === 'Building'), relations: [] });
    const { user, location } = renderOntology('model', {
      handlers: ontologyHandlers({ schemas: { 1: single, 2: base } }),
    });
    await waitFor(() => expect(screen.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '1'));
    const item = screen.getByTestId('schema-graph-type-list').querySelector<HTMLElement>('[data-graph-item]');
    expect(item).not.toBeNull();
    item!.focus();
    await user.keyboard('{Enter}');
    await user.click(within(await screen.findByTestId('type-detail-panel')).getByRole('button', { name: '그래프 탐색에서 보기' }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    // 필터가 걸리지 않았으니 그래프는 걸러지지 않은 전체 노드를 보여준다(모의 그래프 전체)
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('type-filter-panel')).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
    expect(typeButton(/^Building/)).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('온톨로지 — 목록 게이트(없음·로딩·오류·권한)', () => {
  it('지식 모델이 하나도 없으면 그래프를 조회하지 않고 빈 상태를 보여준다', async () => {
    const record: OntologyRecord = { graphPaths: [] };
    renderOntology('explore', { handlers: ontologyHandlers({ summaries: [], record }) });
    expect(await screen.findByText('아직 지식 모델이 없습니다')).toBeInTheDocument();
    expect(screen.queryByTestId('instance-graph')).not.toBeInTheDocument();
    expectGraphControls(0);
    // 고를 온톨로지가 없으면 그래프를 물어보지도 않는다 — 화면만 비우면 남의 그래프가 네트워크로 내려온다
    expect(record.graphPaths).toEqual([]);
  });

  it('지식 모델이 없을 때 지식 모델 탭에서 그래프 탐색 탭으로 바꿔도 그래프를 묻지 않는다 (WD-1691 리뷰 후속)', async () => {
    const record: OntologyRecord = { graphPaths: [] };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ summaries: [], record }) });
    expect(await screen.findByText('아직 지식 모델이 없습니다')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    expect(await screen.findByText('아직 지식 모델이 없습니다')).toBeInTheDocument();
    await sleep(50);
    // 탭 전환 재조회는 enabled 를 무시하는 refetch 라 온톨로지가 없으면 /ontology/null/graph 가 나가던 틈
    expect(record.graphPaths).toEqual([]);
  });

  it('목록이 아직 도착하지 않은 동안에는 「지식 모델 없음」을 단정하지 않는다', async () => {
    const gate = createGate();
    const handlers = [
      http.get('/api/v1/ontologies', async () => {
        await gate.promise;
        return HttpResponse.json(createOntologySummaries());
      }),
      ...ontologyHandlers(),
    ];
    renderOntology('explore', { handlers });
    // 로딩 상태를 긍정으로 지목한다 — 문구 부재만 보면 렌더 전에 거짓 통과한다
    expect(await screen.findByTestId('graph-loading')).toBeInTheDocument();
    expect(screen.queryByText('아직 지식 모델이 없습니다')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('이름 검색')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '타입 묶기' })).not.toBeInTheDocument();
    // 자리 잡기(WD-1041) — 살아 있는 패널은 없고 스켈레톤과 비활성 토글만 있다
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('type-filter-panel-skeleton')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^타입 필터 (접기|펼치기)$/ })).toBeDisabled();

    act(() => gate.release());
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByText('아직 지식 모델이 없습니다')).not.toBeInTheDocument();
    expectGraphControls(1);
  });

  it('목록 조회가 실패하면 「없음」이 아니라 에러와 재시도를 보여주고, 재시도로 회복된다', async () => {
    let failing = true;
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({ summaries: () => (failing ? ONTOLOGY_FAIL : createOntologySummaries()) }),
    });
    expect(await screen.findByText('지식 모델 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('아직 지식 모델이 없습니다')).not.toBeInTheDocument();
    expectGraphControls(0);
    failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expectGraphControls(1);
  });

  it.each(['explore', 'model'] as const)('목록이 403 이면 %s 탭에 재시도 대신 권한 안내를 보인다(WD-126)', async (view) => {
    const record: OntologyRecord = {};
    const forbidden = http.get('/api/v1/ontologies', () => {
      record.listCalls = (record.listCalls ?? 0) + 1;
      return HttpResponse.json({ message: 'Missing required permission: dataset:read' }, { status: 403 });
    });
    renderOntology(view, { handlers: [forbidden, ...ontologyHandlers()] });
    expect(await screen.findByTestId('ontology-forbidden')).toHaveTextContent(
      '지식그래프를 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.',
    );
    expect(screen.queryByText('지식 모델 목록을 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expectGraphControls(0);
    expect(record.listCalls).toBe(1);
  });
});

describe('온톨로지 — 그래프 조회 실패·읽기 제한', () => {
  it('그래프 조회가 실패하면 에러 문구(알림)를 보이고 눌러도 반응 없는 컨트롤은 숨긴다(WD-870)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ graph: () => ONTOLOGY_FAIL }) });
    // 스키마는 정상이라 타입 필터는 그대로
    expect(await screen.findByTestId('type-filter-panel')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    const message = await screen.findByText('그래프를 불러오지 못했습니다.');
    // 알림 역할이 문구에만 있다 — 재시도 버튼 이름이 알림에 섞이지 않는다(WD-529)
    expect(screen.getByRole('alert')).toHaveTextContent(/^그래프를 불러오지 못했습니다\.$/);
    expect(message).toBe(screen.getByRole('alert'));
    expect(screen.queryByTestId('instance-graph')).not.toBeInTheDocument();
    expectGraphControls(0, { slotKept: true });
    expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // 지식 모델 탭은 판정 대상이 아니다
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    expect(await screen.findByTestId('type-filter-panel')).toBeInTheDocument();
  });

  it('에러 뒤 「다시 시도」를 누르면 그래프를 다시 조회해 정상 렌더한다', async () => {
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
    await screen.findByText('그래프를 불러오지 못했습니다.');
    expectGraphControls(0, { slotKept: true });
    const before = calls;
    failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByText('그래프를 불러오지 못했습니다.')).not.toBeInTheDocument();
    expectGraphControls(1);
    expect(calls).toBeGreaterThan(before);
  });

  it('그래프 읽기가 제한된 온톨로지는 오류 대신 자물쇠 안내를 보여 준다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ graph: RESTRICTED }) });
    // 스키마(지식 모델)는 판정 대상이 아니다
    await waitFor(() => expect(screen.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6'));
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    const notice = await screen.findByTestId('graph-read-restricted');
    expect(notice).toHaveTextContent('이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 표시할 수 없습니다.');
    expect(notice.querySelectorAll('svg.lucide-lock')).toHaveLength(1);
    expect(notice.className).toContain('bg-muted');
    expect(notice.className).not.toContain('destructive');
    expect(screen.queryByTestId('instance-graph')).not.toBeInTheDocument();
    expect(screen.queryByText('그래프를 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
    expectGraphControls(0, { slotKept: true });
    expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toBeInTheDocument();
  });

  it('읽기 제한 온톨로지에서 제한 없는 온톨로지로 바꾸면 그래프 컨트롤이 다시 나타난다', async () => {
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({ graph: (id) => (id === 1 ? RESTRICTED : GRAPH) }),
    });
    expect(await screen.findByTestId('graph-read-restricted')).toBeInTheDocument();
    expectGraphControls(0, { slotKept: true });
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(screen.queryByTestId('graph-read-restricted')).not.toBeInTheDocument());
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expectGraphControls(1);
  });
});

describe('온톨로지 — 선택 보존(주소 쿼리·기억값, WD-1692)', () => {
  // WD-1706 무효 요청 안내 배너 — 없으면 null, 있으면 원문(주소 쿼리 값)을 그대로 실은 안내다
  const banner = () => screen.queryByTestId('ontology-request-missing-banner');
  const BANNER = (raw: string) => `요청한 지식 모델(${raw})을 찾을 수 없어 다른 지식 모델을 표시합니다.`;
  // 브라우저 뒤로가기·앞으로가기(또는 주소 이동)와 같은 popstate 로 주소를 바꾼다
  const navigateTo = (path: string) =>
    act(() => {
      window.history.pushState(null, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  // 앱 안 링크처럼 새 이동 key 를 단 기록 항목을 쌓는다(라우터 push 와 같은 모양 — state 없는 pushState 는 key 가 'default' 라 첫 진입과 같아진다)
  const linkTo = (path: string, key: string) =>
    act(() => {
      // idx 는 지금 기록 위치 다음으로 — 라우터가 popstate 때 이 값으로 이동 칸 수를 계산한다
      const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
      window.history.pushState({ usr: null, key, idx }, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  // 오프라인 시험이 끊은 연결이 다음 시험으로 새지 않게 되돌린다(실패로 끝나도)
  resetConnectionAfterEach();

  it('쿼리 ?ontology=<둘째 활성 온톨로지 id> 로 열면 그 온톨로지가 선택된다', async () => {
    const record: OntologyRecord = {};
    const { location } = renderOntology('explore', { search: '?ontology=2', handlers: ontologyHandlers({ record }) });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    await waitFor(() => expect(record.graphPaths).toContain('/api/v1/ontology/2/graph'));
    // 폴백(첫 활성 = 1)으로 먼저 그래프를 조회하지 않는다 — 처음부터 주소의 온톨로지로 연다
    expect(record.graphPaths).not.toContain('/api/v1/ontology/1/graph');
    expect(location()).toBe('/knowledge-graph/explore?ontology=2');
  });

  it('온톨로지를 고르면 주소 쿼리가 바뀐다(기록을 쌓지 않는다)', async () => {
    const { user, location } = renderOntology('explore', { handlers: ontologyHandlers() });
    // 쿼리 없이 열면 폴백(첫 활성)으로 주소를 고친다 — 그래도 기억값은 만들지 않는다(직접 고른 것이 아니다)
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBeNull();
    const historyLength = window.history.length;
    await user.click(combobox());
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=2'));
    expect(window.history.length).toBe(historyLength);
    expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBe('2');
  });

  it('쿼리 없이 열면 기억값의 온톨로지가 열리고 주소에 쿼리가 붙는다', async () => {
    localStorage.setItem(LAST_ONTOLOGY_KEY, '2');
    const { location } = renderOntology('explore', { handlers: ontologyHandlers() });
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=2'));
    expect(combobox()).toHaveTextContent('건축물 대장');
    expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBe('2');
  });

  it('주소 쿼리가 기억값보다 앞선다(기억값은 건드리지 않는다)', async () => {
    localStorage.setItem(LAST_ONTOLOGY_KEY, '1');
    const { location } = renderOntology('explore', { search: '?ontology=2', handlers: ontologyHandlers() });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    expect(location()).toBe('/knowledge-graph/explore?ontology=2');
    expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBe('1');
  });

  it.each(['99999', 'abc', '-5', '1.5'])('없는 id·숫자 아닌 값(%s)은 폴백으로 열리고 주소가 폴백 id 로 고쳐진다', async (raw) => {
    const { location } = renderOntology('explore', { search: `?ontology=${raw}`, handlers: ontologyHandlers() });
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    expect(combobox()).toHaveTextContent('화재조사 보고서');
    // 잘못된 주소를 고친 것뿐 — 사용자가 고른 것이 아니므로 기억값을 새로 만들지 않는다
    expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBeNull();
  });

  it('기억값이 없는 id 면 폴백으로 열리고 기억값이 폴백 id 로 바뀐다', async () => {
    localStorage.setItem(LAST_ONTOLOGY_KEY, '99999');
    const { location } = renderOntology('explore', { handlers: ontologyHandlers() });
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    await waitFor(() => expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBe('1'));
    expect(combobox()).toHaveTextContent('화재조사 보고서');
  });

  it('지식 모델 탭으로 가도 ?ontology 가 유지된다', async () => {
    const { user, location } = renderOntology('explore', { search: '?ontology=2', handlers: ontologyHandlers() });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=2'));
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
  });

  it('보관 온톨로지도 쿼리로 복원된다', async () => {
    const summaries = createOntologySummaries([
      ...createOntologySummaries(),
      { id: 3, domain: '보관된 모델', schemaVersion: 1, status: 'archived', entityCount: 6, datasetCount: 0, updatedAt: '2026-09-01T09:00:00Z' },
    ]);
    const record: OntologyRecord = {};
    const { location } = renderOntology('explore', {
      search: '?ontology=3',
      handlers: ontologyHandlers({ summaries, record, schemas: { 1: createOntologySchema(), 3: createOntologySchema() } }),
    });
    await waitFor(() => expect(combobox()).toHaveTextContent('보관된 모델'));
    await waitFor(() => expect(record.graphPaths).toContain('/api/v1/ontology/3/graph'));
    expect(location()).toBe('/knowledge-graph/explore?ontology=3');
  });

  it('선택한 온톨로지가 목록에서 사라지면 주소·기억값이 폴백 id 로 바뀐다', async () => {
    let dropSecond = false;
    const { user, location, queryClient } = renderOntology('explore', {
      handlers: ontologyHandlers({ summaries: () => createOntologySummaries().filter((o) => !dropSecond || o.id !== 2) }),
    });
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    await user.click(combobox());
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=2'));
    expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBe('2');
    // 다른 세션이 지운 것을 다음 조회(폴링)가 알려 준 상황
    dropSecond = true;
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    await waitFor(() => expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBe('1'));
    expect(combobox()).toHaveTextContent('화재조사 보고서');
  });

  it('폴링으로 목록 앞에 새 활성 온톨로지가 끼어들어도 보던(폴백) 온톨로지가 바뀌지 않는다 (WD-1605)', async () => {
    let prepend = false;
    const extra = { id: 9, domain: '새 모델', schemaVersion: 1, status: 'active' as const, entityCount: 0, datasetCount: 0, updatedAt: '2026-10-01T09:00:00Z' };
    const { location, queryClient } = renderOntology('explore', {
      handlers: ontologyHandlers({ summaries: () => (prepend ? [extra, ...createOntologySummaries()] : createOntologySummaries()) }),
    });
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    prepend = true;
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(queryClient.getQueryData<unknown[]>(['ontologies', 'all'])).toHaveLength(3));
    expect(location()).toBe('/knowledge-graph/explore?ontology=1');
    expect(combobox()).toHaveTextContent('화재조사 보고서');
    expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBeNull();
  });

  it('localStorage 가 throw 해도 화면이 렌더된다', async () => {
    const boom = () => {
      throw new Error('storage blocked');
    };
    const spies = [vi.spyOn(localStorage, 'getItem').mockImplementation(boom), vi.spyOn(localStorage, 'setItem').mockImplementation(boom)];
    try {
      const { user, location } = renderOntology('explore', { handlers: ontologyHandlers() });
      await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
      await expectNodeCount('instance-graph', GRAPH.nodes.length);
      await user.click(combobox());
      await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
      await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=2'));
      expect(combobox()).toHaveTextContent('건축물 대장');
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it('목록에 없는 id 로 열면 대체한 사실을 안내하고 주소는 폴백 id 로 고쳐진다', async () => {
    const { location } = renderOntology('explore', { search: '?ontology=99999', handlers: ontologyHandlers() });
    expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER('99999'));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    expect(combobox()).toHaveTextContent('화재조사 보고서');
    expect(banner()).toBeInTheDocument(); // 주소가 고쳐진 뒤에도 안내는 남는다
    // 스크린리더가 읽도록 상태 알림(role=status)으로 그린다 — 이슈가 지적한 「알림 0건」의 회귀 방지
    expect(within(banner()!).getByRole('status')).toHaveTextContent(BANNER('99999'));
  });

  it('캐시의 옛 목록에 없는 id 라도 목록을 다시 받는 중이면 안내·주소 교체 없이 새 목록을 기다린다', async () => {
    // 다른 세션이 만든 온톨로지(9) — 처음 받은 목록(캐시)에는 없고, 다시 받는 목록에만 있다
    const extra = { id: 9, domain: '새 모델', schemaVersion: 1, status: 'active' as const, entityCount: 0, datasetCount: 0, updatedAt: '2026-10-01T09:00:00Z' };
    const gate = createGate();
    let listCalls = 0;
    const gatedList = http.get('/api/v1/ontologies', async () => {
      listCalls += 1;
      if (listCalls === 1) return HttpResponse.json(createOntologySummaries());
      await gate.promise; // 두 번째 조회는 붙잡아 「다시 받는 중」 구간을 만든다
      return HttpResponse.json([...createOntologySummaries(), extra]);
    });
    const { location, queryClient } = renderOntology('explore', { search: '?ontology=2', handlers: [gatedList, ...ontologyHandlers()] });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    // 목록 재조회를 일으킨 채로 공유받은 주소(?ontology=9)로 이동한다
    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['ontologies'] });
    });
    await waitFor(() => expect(listCalls).toBe(2));
    navigateTo('/knowledge-graph/explore?ontology=9');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=9'));
    expect(banner()).toBeNull(); // 옛 목록만으로 「없다」고 단정하지 않는다
    act(() => gate.release());
    await waitFor(() => expect(combobox()).toHaveTextContent('새 모델'));
    expect(location()).toBe('/knowledge-graph/explore?ontology=9');
    expect(banner()).toBeNull();
  });

  it.each(['abc', '-5'])('숫자로 볼 수 없거나 양수가 아닌 값(%s)도 안내한다', async (raw) => {
    renderOntology('explore', { search: `?ontology=${raw}`, handlers: ontologyHandlers() });
    expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER(raw));
  });

  it('목록이 비어 있으면 무효 id 라도 안내하지 않는다(판단할 목록이 없다)', async () => {
    let requested = false;
    renderOntology('explore', {
      search: '?ontology=99999',
      handlers: ontologyHandlers({ summaries: () => { requested = true; return []; } }),
    });
    await waitFor(() => expect(requested).toBe(true));
    // 빈 목록이 화면에 반영된 것(빈 상태)을 긍정으로 기다린 뒤 본다 — 빈 act 는 반영 전에 거짓 통과할 수 있다
    expect(await screen.findByText('아직 지식 모델이 없습니다')).toBeInTheDocument();
    expect(banner()).toBeNull();
  });

  it('주소로 열었던 유효한 온톨로지가 목록에서 사라져도(삭제·갱신) 안내하지 않는다', async () => {
    let dropSecond = false;
    const { queryClient } = renderOntology('explore', {
      search: '?ontology=2',
      handlers: ontologyHandlers({ summaries: () => createOntologySummaries().filter((o) => !dropSecond || o.id !== 2) }),
    });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    dropSecond = true;
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(combobox()).toHaveTextContent('화재조사 보고서'));
    expect(banner()).toBeNull();
  });

  it('안내가 뜬 뒤 뒤로가기로 유효한 id 의 주소에 가면 옛 안내가 사라진다', async () => {
    const { location } = renderOntology('explore', { search: '?ontology=99999', handlers: ontologyHandlers() });
    await screen.findByTestId('ontology-request-missing-banner');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    expect(banner()).toBeInTheDocument(); // 정규화가 주소를 폴백 id 로 고쳐도 안내는 남는다
    // 브라우저 뒤로가기·앞으로가기와 같은 popstate 로 다른 유효 id 의 주소로 이동한다
    navigateTo('/knowledge-graph/explore?ontology=2');
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    await waitFor(() => expect(banner()).toBeNull());
  });

  it('쿼리 없이 열면(기억값·폴백) 안내가 없다', async () => {
    const { location } = renderOntology('explore', { handlers: ontologyHandlers() });
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1')); // 주소 정규화가 끝나는 것만 확인
    expect(banner()).toBeNull();
  });

  it('유효한 id 로 열면 안내가 없다', async () => {
    renderOntology('explore', { search: '?ontology=2', handlers: ontologyHandlers() });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    expect(banner()).toBeNull();
  });

  it('안내가 뜬 뒤 콤보박스로 직접 고르면 안내가 사라진다', async () => {
    const { user } = renderOntology('explore', { search: '?ontology=99999', handlers: ontologyHandlers() });
    await screen.findByTestId('ontology-request-missing-banner');
    await user.click(combobox());
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(banner()).toBeNull());
  });

  // ── WD-1706 리뷰 후속 ──
  // 「일정 시간 동안 바뀌지 않는다」를 본다 — 조건이 짧은 시간 안에 참이 되면 실패한다
  const staysFalse = (check: () => void) => expect(waitFor(check, { timeout: 300 })).rejects.toThrow();
  // 받아 둔 목록(data)을 든 채 온톨로지 목록 조회가 주어진 상태(재조회 실패·오프라인 보류)가 될 때까지 기다린다
  const waitListState = (queryClient: QueryClient, match: (state: Query['state']) => boolean) =>
    waitFor(() =>
      expect(queryClient.getQueryCache().findAll({ queryKey: ['ontologies'] }).some((q) => q.state.data !== undefined && match(q.state))).toBe(true),
    );

  it('목록이 캐시돼 다시 받는 중이어도 숫자가 아닌 id 는 바로 안내한다(주소가 먼저 고쳐져 안내를 놓치지 않는다)', async () => {
    const gate = createGate();
    let listCalls = 0;
    const gatedList = http.get('/api/v1/ontologies', async () => {
      listCalls += 1;
      if (listCalls > 1) await gate.promise; // 두 번째 조회부터 붙잡아 「캐시 + 다시 받는 중」 구간을 만든다
      return HttpResponse.json(createOntologySummaries());
    });
    const { location, queryClient } = renderOntology('explore', { search: '?ontology=2', handlers: [gatedList, ...ontologyHandlers()] });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['ontologies'] });
    });
    try {
      await waitFor(() => expect(listCalls).toBe(2));
      navigateTo('/knowledge-graph/explore?ontology=abc');
      // 숫자가 아닌 원문은 어떤 목록에도 없으므로 재조회를 기다리지 않고 안내한다
      expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER('abc'));
      await waitFor(() => expect(location()).toMatch(/\?ontology=\d+$/));
      expect(banner()).toHaveTextContent(BANNER('abc')); // 주소가 폴백 id 로 고쳐진 뒤에도 남는다
    } finally {
      act(() => gate.release()); // 단언이 실패해도 붙잡은 요청을 풀어 다음 시험으로 새지 않게 한다
    }
  });

  it('목록 재조회가 실패한 동안에는 캐시의 옛 목록으로 「없는 id」를 단정하지 않고, 새 목록을 받으면 판정한다', async () => {
    let failing = false;
    const { location, queryClient } = renderOntology('explore', {
      search: '?ontology=2',
      handlers: ontologyHandlers({ summaries: () => (failing ? ONTOLOGY_FAIL : createOntologySummaries()) }),
    });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    failing = true;
    await act(() => queryClient.invalidateQueries({ queryKey: ['ontologies'] }).catch(() => {}));
    await waitListState(queryClient, (s) => s.status === 'error');
    navigateTo('/knowledge-graph/explore?ontology=9');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=9'));
    await staysFalse(() => expect(banner()).not.toBeNull()); // 거짓 안내 없음
    expect(location()).toBe('/knowledge-graph/explore?ontology=9'); // 공유받은 주소도 그대로
    // 회복 — 새로 받은 목록에도 9 가 없으면 그때 안내한다
    failing = false;
    await act(() => queryClient.invalidateQueries({ queryKey: ['ontologies'] }));
    expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER('9'));
    await waitFor(() => expect(location()).not.toBe('/knowledge-graph/explore?ontology=9'));
  });

  it('오프라인으로 목록 조회가 보류(paused)된 동안에는 「없는 id」를 단정하지 않고, 연결되면 판정한다', async () => {
    const { location, queryClient } = renderOntology('explore', { search: '?ontology=2', handlers: ontologyHandlers() });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    act(() => setOnline(false));
    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['ontologies'] });
    });
    await waitListState(queryClient, (s) => s.fetchStatus === 'paused');
    navigateTo('/knowledge-graph/explore?ontology=9');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=9'));
    await staysFalse(() => expect(banner()).not.toBeNull());
    expect(location()).toBe('/knowledge-graph/explore?ontology=9');
    act(() => setOnline(true));
    expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER('9'));
  });

  it('무효 링크가 폴백 주소로 고쳐진 뒤 같은 주소로 다시 이동하면 옛 안내가 사라진다', async () => {
    const { location } = renderOntology('explore', { search: '?ontology=99999', handlers: ontologyHandlers() });
    await screen.findByTestId('ontology-request-missing-banner');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    // 앱 안 링크처럼 같은 ?ontology=1 로 새로 이동한다 — 주소 값은 같아도 새 이동이라 다시 판정한다
    linkTo('/knowledge-graph/explore?ontology=1', 'in-app-link');
    await waitFor(() => expect(banner()).toBeNull());
    expect(combobox()).toHaveTextContent('화재조사 보고서');
  });

  it('안내가 뜬 뒤 탭을 바꿔도 안내가 남는다(같은 주소의 다른 보기)', async () => {
    const { user, location } = renderOntology('explore', { search: '?ontology=99999', handlers: ontologyHandlers() });
    await screen.findByTestId('ontology-request-missing-banner');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    // 라우터 이동은 transition 이라 window 주소가 먼저 바뀌고 화면 반영은 뒤따른다 — 정규화 주소가 화면에 반영(커밋)된
    // 뒤에 탭을 눌러야 「고쳐진 주소에서의 탭 전환」을 시험한다(안 그러면 탭이 옛 ?ontology=99999 를 들고 간다)
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=1'));
    await staysFalse(() => expect(banner()).toBeNull());
    expect(banner()).toHaveTextContent(BANNER('99999'));
  });

  // ── WD-1706 수정 요청 ──

  it('탭 전환 기록 항목으로 뒤로가기해 돌아오면 그 뒤 다른 링크가 띄운 안내를 이어 가지 않는다', async () => {
    const { user, location } = renderOntology('explore', { search: '?ontology=2', handlers: ontologyHandlers() });
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    // 안내 없는 채 탭을 바꾼다 — 이 기록 항목에는 「이어 갈 안내 없음」이 실린다
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=2'));
    // 앱 안 링크로 없는 id 로 이동 → 안내, 주소는 폴백 id 로 고쳐진다(replace — 기록이 쌓이지 않는다)
    linkTo('/knowledge-graph/model?ontology=99999', 'missing-link');
    expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER('99999'));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=1'));
    // 뒤로가기 → 탭 전환 항목(model?ontology=2)으로 돌아온다 — 온톨로지 2 화면에 99999 안내가 남으면 틀린 안내다
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=2'));
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    await waitFor(() => expect(banner()).toBeNull());
  });

  it('목록 재조회 실패로 판정을 미루는 동안 새 주소로 이동하면 옛 요청의 안내를 지운다', async () => {
    let failing = false;
    const { location, queryClient } = renderOntology('explore', {
      search: '?ontology=99999',
      handlers: ontologyHandlers({ summaries: () => (failing ? ONTOLOGY_FAIL : createOntologySummaries()) }),
    });
    expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER('99999'));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    failing = true;
    await act(() => queryClient.invalidateQueries({ queryKey: ['ontologies'] }).catch(() => {}));
    await waitListState(queryClient, (s) => s.status === 'error');
    linkTo('/knowledge-graph/explore?ontology=9', 'pending-link');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=9'));
    // 주소는 ?ontology=9 인데 안내가 99999 를 말하면 틀린 안내다 — 판정은 미뤄도 옛 안내는 지운다
    await waitFor(() => expect(banner()).toBeNull());
    expect(location()).toBe('/knowledge-graph/explore?ontology=9'); // 판정 보류 — 주소는 그대로
    // 회복 — 새 목록에도 9 가 없으면 그때 9 를 안내한다
    failing = false;
    await act(() => queryClient.invalidateQueries({ queryKey: ['ontologies'] }));
    expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER('9'));
  });

  it('지식 모델 탭에서도 같은 안내를 보여 준다', async () => {
    renderOntology('model', { search: '?ontology=99999', handlers: ontologyHandlers() });
    expect(await screen.findByTestId('ontology-request-missing-banner')).toHaveTextContent(BANNER('99999'));
  });
});

// (WD-1700) 다른 세션이 타입 이름을 바꾸면 칩(60초 폴링하는 스키마)과 노드 타입(폴링하지 않는 그래프)이 갈라진다.
// 다시 받는 조건(시점·횟수)은 useGraphSchemaResync.test.tsx, 실제 60초 폴링까지의 연결은 e2e ontology-explore-type-resync 가 맡는다.
// 여기서는 폴링 대신 스키마 재조회를 직접 일으켜 화면의 반응을 본다.
const OLD_TYPE = 'Incident';
const NEW_TYPE = 'IncidentREN';

/** OLD_TYPE 의 이름만 바꾼 스키마 — id 는 그대로라 「같은 타입의 이름 변경」이 된다 */
function renamedSchema(): OntologySchema {
  const base = createOntologySchema();
  const rename = (t: string) => (t === OLD_TYPE ? NEW_TYPE : t);
  return {
    ...base,
    entities: base.entities.map((e) => ({ ...e, type: rename(e.type) })),
    relations: base.relations.map((r) => ({ ...r, subject: rename(r.subject), object: rename(r.object) })),
  };
}
const RENAMED_GRAPH: GraphData = { ...GRAPH, nodes: GRAPH.nodes.map((n) => (n.type === OLD_TYPE ? { ...n, type: NEW_TYPE } : n)) };

const graphError = (status: number) => ({ status, body: { status, message: '그래프 조회 실패' } });
const DENIALS = [
  { name: '열람 제한(GRAPH_READ_RESTRICTED)', response: RESTRICTED, restricted: true },
  { name: '권한 없음', response: graphError(403), restricted: false },
];
const deniedNotice = (restricted: boolean) =>
  restricted ? screen.queryByTestId('graph-read-restricted') : screen.queryByText('그래프를 불러오지 못했습니다.');

/** 시험 중간에 응답을 바꿀 수 있는 서버 — graph 는 지금 값을 돌려주고 record 가 요청을 센다 */
function resyncServer() {
  const server = {
    schemas: { 1: createOntologySchema() } as Record<number, OntologySchema>,
    graph: GRAPH as GraphData | ReturnType<typeof graphError>,
    record: {} as OntologyRecord,
    handlers: () => ontologyHandlers({ schemas: server.schemas, graph: () => server.graph, record: server.record }),
    graphCalls: () => server.record.graphPaths?.length ?? 0,
  };
  return server;
}
type ResyncView = Pick<ReturnType<typeof renderOntology>, 'queryClient'>;

/** 60초 폴링이 스키마를 다시 받는 것과 같은 동작 */
const pollSchema = ({ queryClient }: ResyncView) =>
  act(() => queryClient.refetchQueries({ queryKey: ['ontology', 1], exact: true }));
const refetchGraphNow = ({ queryClient }: ResyncView) =>
  act(() => queryClient.refetchQueries({ queryKey: ['ontology', 'graph', 1] }));
/** 「아무 일도 일어나지 않는다」를 보기 전에 (잘못 건) 0초 타이머·요청이 돌 시간을 준다 */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));

/** 화면을 띄워 그래프가 그려진 뒤 첫 노드(Incident)의 상세를 연다 */
async function openWithDrawer(server: ReturnType<typeof resyncServer>) {
  const view = renderOntology('explore', { handlers: server.handlers() });
  await expectNodeCount('instance-graph', GRAPH.nodes.length);
  await openDrawerOf(view.user, GRAPH.nodes[0].name);
  return view;
}

describe('온톨로지 — 타입 이름 재동기화(WD-1700)', () => {
  it('이름이 바뀌면 그래프를 다시 받아 열린 노드 상세가 새 타입 이름을 보인다', async () => {
    const server = resyncServer();
    const view = await openWithDrawer(server);
    const drawer = () => screen.getByTestId('node-detail-drawer');
    expect(within(drawer()).getByText(OLD_TYPE, { exact: true })).toBeInTheDocument();

    server.schemas[1] = renamedSchema();
    server.graph = RENAMED_GRAPH;
    await pollSchema(view);

    await waitFor(() => expect(within(drawer()).getByText(NEW_TYPE, { exact: true })).toBeInTheDocument());
    expect(within(drawer()).queryByText(OLD_TYPE, { exact: true })).not.toBeInTheDocument();
  });

  it('다시 받은 그래프에서 고른 노드가 사라지면 상세를 닫는다', async () => {
    const server = resyncServer();
    const view = await openWithDrawer(server);
    const gone = GRAPH.nodes[0].key;

    server.graph = {
      nodes: GRAPH.nodes.filter((n) => n.key !== gone),
      edges: GRAPH.edges.filter((e) => e.subjectKey !== gone && e.objectKey !== gone),
    };
    await refetchGraphNow(view);

    await waitFor(() => expect(screen.queryByTestId('node-detail-drawer')).not.toBeInTheDocument());
  });

  it('상세 안에 초점이 있는 채 노드가 사라지면 초점이 body 로 떨어지지 않는다', async () => {
    const server = resyncServer();
    const view = await openWithDrawer(server);
    within(screen.getByTestId('node-detail-drawer')).getByRole('button', { name: '닫기' }).focus();

    server.graph = { nodes: GRAPH.nodes.slice(1), edges: [] };
    await refetchGraphNow(view);

    await waitFor(() => expect(screen.queryByTestId('node-detail-drawer')).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });

  it('수정 모드에서 쓴 재동기화는 수정 모드를 나오면 다시 시도한다', async () => {
    const server = resyncServer();
    const view = renderOntology('model', { handlers: server.handlers() });
    const toggle = await screen.findByRole('button', { name: '수정 모드' });
    await waitFor(() => expect(server.graphCalls()).toBe(1));
    await view.user.click(toggle);

    server.graph = { ...GRAPH, nodes: GRAPH.nodes.map((n, i) => (i === 0 ? { ...n, type: '새타입' } : n)) };
    await refetchGraphNow(view);
    await settle();
    const whilePaused = server.graphCalls();

    await view.user.click(toggle);
    await waitFor(() => expect(server.graphCalls()).toBeGreaterThan(whilePaused));
  });

  it('이름이 그대로면 스키마를 다시 받아도 그래프는 다시 받지 않는다', async () => {
    const server = resyncServer();
    const view = renderOntology('explore', { handlers: server.handlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const base = createOntologySchema();

    for (const round of [1, 2]) {
      server.schemas[1] = { ...base, entities: base.entities.map((e) => ({ ...e, description: `설명 ${round}` })) };
      await pollSchema(view);
      await settle();
    }
    expect(server.graphCalls()).toBe(1);
  });

  it('자동 재조회가 일시 오류(500)면 보던 그래프와 컨트롤이 남는다', async () => {
    const server = resyncServer();
    const view = renderOntology('explore', { handlers: server.handlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);

    server.schemas[1] = renamedSchema();
    server.graph = graphError(500);
    await pollSchema(view);
    await waitFor(() => expect(view.queryClient.getQueryState(['ontology', 'graph', 1])?.status).toBe('error'));
    await settle();

    expect(screen.queryByText('그래프를 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(screen.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(GRAPH.nodes.length));
    expectGraphControls(1);
  });

  it.each(DENIALS)('자동 재조회가 403 $name 이면 그래프와 열린 노드 상세를 숨긴다', async ({ response, restricted }) => {
    const server = resyncServer();
    const view = await openWithDrawer(server);

    server.schemas[1] = renamedSchema();
    server.graph = response;
    await pollSchema(view);

    await waitFor(() => expect(deniedNotice(restricted)).toBeInTheDocument());
    expect(screen.queryByTestId('instance-graph')).not.toBeInTheDocument();
    expect(screen.queryByTestId('node-detail-drawer')).not.toBeInTheDocument();
  });

  // 거절 뒤의 재시도가 일시 오류로 끝나도 TanStack 은 옛 데이터를 남기므로, 마지막 오류만 보면 숨긴 그래프가 되살아난다.
  it.each(DENIALS)('403 $name 뒤 재시도가 500 이어도 성공할 때까지 계속 숨긴다', async ({ response, restricted }) => {
    const server = resyncServer();
    const view = await openWithDrawer(server);
    server.schemas[1] = renamedSchema();
    server.graph = response;
    await pollSchema(view);
    await waitFor(() => expect(deniedNotice(restricted)).toBeInTheDocument());

    server.graph = graphError(500);
    await refetchGraphNow(view);
    await settle();
    expect(deniedNotice(restricted)).toBeInTheDocument();
    expect(screen.queryByTestId('instance-graph')).not.toBeInTheDocument();
    expect(screen.queryByTestId('node-detail-drawer')).not.toBeInTheDocument();

    server.graph = RENAMED_GRAPH;
    await refetchGraphNow(view);
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(deniedNotice(restricted)).not.toBeInTheDocument();
  });

  it.each(DENIALS)('403 $name 뒤 500 이 난 채 화면을 떠났다 돌아와도 숨긴다', async ({ response, restricted }) => {
    const server = resyncServer();
    /** 화면만 내렸다 다시 올린다 — QueryClient(캐시)는 그대로라 메뉴를 오간 것과 같다 */
    function Leavable() {
      const [shown, setShown] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setShown((v) => !v)}>
            화면 전환
          </button>
          {shown && <OntologyPage />}
        </>
      );
    }
    const view = renderScreen(<Leavable />, {
      path: '/knowledge-graph/explore',
      route: '/knowledge-graph/:view',
      handlers: [permissionsHandler(ADMIN_PERMISSION_CODES), ...server.handlers()],
      auth: { isAdmin: true },
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    server.graph = response;
    await refetchGraphNow(view);
    await waitFor(() => expect(deniedNotice(restricted)).toBeInTheDocument());
    server.graph = graphError(500);
    await refetchGraphNow(view);

    const toggle = screen.getByRole('button', { name: '화면 전환' });
    await view.user.click(toggle);
    const before = server.graphCalls();
    await view.user.click(toggle);
    // 돌아오면 오류 상태의 캐시를 다시 받는다(500) — 그 응답까지 본 뒤에 판정한다.
    await waitFor(() => expect(server.graphCalls()).toBeGreaterThan(before));
    await settle();

    expect(deniedNotice(restricted)).toBeInTheDocument();
    expect(screen.queryByTestId('instance-graph')).not.toBeInTheDocument();
  });

  it.each(DENIALS)('받은 데이터 없이 403 $name 이면 이름이 바뀌어도 그래프를 다시 받지 않는다', async ({ response, restricted }) => {
    const server = resyncServer();
    server.graph = response;
    const view = renderOntology('explore', { handlers: server.handlers() });
    await waitFor(() => expect(deniedNotice(restricted)).toBeInTheDocument());
    await screen.findByTestId('type-filter-panel-empty-slot');
    await settle();

    server.schemas[1] = renamedSchema();
    await pollSchema(view);
    await settle();

    // 다시 받으면 조회가 pending 으로 돌아가 안내 위에 스켈레톤·컨트롤이 번쩍인다.
    expect(server.graphCalls()).toBe(1);
    expect(deniedNotice(restricted)).toBeInTheDocument();
  });

  it('첫 그래프 응답을 기다리는 중 이름이 바뀌면 그 요청에 합류하지 않고 새로 받는다', async () => {
    const server = resyncServer();
    const gate = createGate();
    let calls = 0;
    const view = renderOntology('explore', {
      handlers: [
        // 첫 요청만 붙잡아, 변경 전에 시작한 옛 응답이 늦게 오는 상황을 만든다.
        http.get('/api/v1/ontology/:id/graph', async () => {
          calls += 1;
          if (calls > 1) return HttpResponse.json(RENAMED_GRAPH);
          await gate.promise;
          return HttpResponse.json(GRAPH);
        }),
        ...server.handlers(),
      ],
    });
    // 패널은 스키마 응답 전에도 그려지므로, 옛 이름이 화면에 반영된 것까지 본 뒤 이름을 바꾼다.
    await waitFor(() => expect(typeButton(new RegExp(`^${OLD_TYPE}\\s*\\d*$`))).toBeInTheDocument());
    expect(calls).toBe(1);

    server.schemas[1] = renamedSchema();
    await pollSchema(view);

    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(calls).toBe(2);
    act(() => gate.release());
    await settle();
    // 늦게 온 옛 응답은 버려진다.
    expect(screen.getByTestId('instance-graph-node-list')).toHaveTextContent(`(${NEW_TYPE})`);
  });

  // 같은 세션의 이름 변경은 뮤테이션(useOntologyElement)이 그래프를 무효화한 뒤 스키마 캐시를 고친다 — 그 순서를 그대로 재현한다.
  const renameInThisSession = ({ queryClient }: ResyncView) =>
    act(async () => {
      void queryClient.invalidateQueries({ queryKey: ['ontology', 'graph', 1] });
      queryClient.setQueryData(['ontology', 1], renamedSchema());
    });

  /** heldCall 번째 요청만 붙잡아 heldBody 를 돌려준다. 그 앞 요청은 옛 그래프, 뒤 요청은 새 그래프다. */
  function gatedGraph(heldCall: number, heldBody: GraphData) {
    const gate = createGate();
    const counter = { calls: 0 };
    const handler = http.get('/api/v1/ontology/:id/graph', async () => {
      counter.calls += 1;
      if (counter.calls !== heldCall) return HttpResponse.json(counter.calls < heldCall ? GRAPH : RENAMED_GRAPH);
      await gate.promise;
      return HttpResponse.json(heldBody);
    });
    return { gate, counter, handler };
  }

  it('이 세션에서 이름을 바꾸면 무효화로 시작한 요청에 합류해 그래프를 한 번만 받는다', async () => {
    const server = resyncServer();
    const { gate, counter, handler } = gatedGraph(2, RENAMED_GRAPH);
    const view = renderOntology('explore', { handlers: [handler, ...server.handlers()] });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);

    await renameInThisSession(view);
    await settle();
    expect(counter.calls).toBe(2);

    act(() => gate.release());
    await waitFor(() => expect(screen.getByTestId('instance-graph-node-list')).toHaveTextContent(`(${NEW_TYPE})`));
  });

  it('첫 그래프 응답을 기다리는 중 이 세션에서 이름을 바꾸면 옛 요청에 합류하지 않고 새로 받는다', async () => {
    const server = resyncServer();
    const { gate, counter, handler } = gatedGraph(1, GRAPH);
    const view = renderOntology('explore', { handlers: [handler, ...server.handlers()] });
    await waitFor(() => expect(typeButton(new RegExp(`^${OLD_TYPE}\\s*\\d*$`))).toBeInTheDocument());

    await renameInThisSession(view);

    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(counter.calls).toBe(2);
    act(() => gate.release());
    await settle();
    expect(screen.getByTestId('instance-graph-node-list')).toHaveTextContent(`(${NEW_TYPE})`);
  });
});

describe('그래프 다시 받기 (WD-1691)', () => {
  const SECOND_SCHEMA = createOntologySchema({
    domain: '건축물 대장',
    entities: [{ type: 'Zoning', description: '용도지역', naming: '본문 표기 보존', resolution: 'exact', properties: [] }],
    relations: [],
  });
  const SECOND_GRAPH: GraphData = {
    nodes: [{ key: 'zoning:1', type: 'Zoning', name: '제1종일반주거', sourceChunkCount: 1, schemaVersion: null, ontologyId: 2 }],
    edges: [],
  };

  /** 1번 온톨로지 그래프의 쿼리 키 */
  const GRAPH_KEY = ['ontology', 'graph', 1];

  /** 온톨로지별 그래프 요청 수를 세고, holdOn 번째 1번 온톨로지 요청은 gate 가 풀릴 때까지 붙잡는다. 2번의 응답은 second 로 바꾼다 */
  function countingGraph(holdOn: number | null, gate: Promise<void>, second: () => Response = () => HttpResponse.json(SECOND_GRAPH)) {
    const calls: Record<number, number> = { 1: 0, 2: 0 };
    const handler = http.get('/api/v1/ontology/:id/graph', async ({ params }) => {
      const id = Number(params.id);
      calls[id] += 1;
      if (id === 1 && calls[1] === holdOn) await gate;
      return id === 2 ? second() : HttpResponse.json(GRAPH);
    });
    return { calls, handler };
  }

  it('온톨로지 A→B→A 로 돌아오면 A 그래프를 한 번 다시 받고, 받는 동안 캐시 그래프가 보인다', async () => {
    const gate = createGate();
    const { calls, handler } = countingGraph(2, gate.promise);
    const { user } = renderOntology('explore', {
      handlers: [handler, ...ontologyHandlers({ schemas: { 1: createOntologySchema(), 2: SECOND_SCHEMA } })],
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(calls[1]).toBe(1);

    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await expectNodeCount('instance-graph', SECOND_GRAPH.nodes.length);

    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '화재조사 보고서' }));
    // 두 번째 A 요청이 나갔고 응답은 붙잡혀 있다 — 그 동안 캐시 그래프가 그려져 있고 스켈레톤은 없다
    await waitFor(() => expect(calls[1]).toBe(2));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByTestId('graph-loading')).not.toBeInTheDocument();
    act(() => gate.release());
    // 응답이 도착한 뒤에도 노드 수가 그대로다
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
  });

  it('화면을 떠났다 다시 마운트하면 그래프를 다시 받는다', async () => {
    const gate = createGate();
    gate.release();
    const { calls, handler } = countingGraph(null, gate.promise);
    const view = renderOntology('explore', { handlers: [handler, ...ontologyHandlers()] });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(calls[1]).toBe(1);

    // 같은 queryClient 로 화면만 내렸다가 다시 올린다 — 캐시는 남고 staleTime 0 이라 마운트 때 다시 받아야 한다
    const shell = (child: React.ReactNode) => (
      <QueryClientProvider client={view.queryClient}>
        <AuthContext.Provider value={{ ...testAuthValue, isAdmin: true }}>
          <BrowserRouter>
            <TooltipProvider delayDuration={0}>{child}</TooltipProvider>
          </BrowserRouter>
        </AuthContext.Provider>
      </QueryClientProvider>
    );
    view.rerender(shell(<div />));
    view.rerender(shell(<Routes><Route path="/knowledge-graph/:view" element={<OntologyPage />} /></Routes>));

    await waitFor(() => expect(calls[1]).toBe(2));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
  });

  // 리뷰 후속 — 탭만 바뀌면 같은 쿼리라 staleTime 0 옵션이 들어와도 TanStack 이 다시 받지 않던 틈을 막는다
  it('지식 모델 탭에서 그래프 탐색 탭으로 바꾸면 그래프를 한 번 다시 받고, 받는 동안 캐시 그래프가 보인다', async () => {
    const gate = createGate();
    const { calls, handler } = countingGraph(2, gate.promise);
    const view = renderOntology('model', { handlers: [handler, ...ontologyHandlers()] });
    const { user } = view;
    await expectNodeCount('schema-graph', 6);
    await waitFor(() => expect(calls[1]).toBe(1));
    await waitFor(() => expect(view.queryClient.getQueryState(GRAPH_KEY)?.status).toBe('success'));

    // 받은 지 30초가 지난 그래프여야 다시 받는다(WD-1741) — 타이머는 그대로 두고 Date 만 31초 흘린다
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 31_000);
      await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    } finally {
      vi.useRealTimers();
    }
    // 두 번째 요청이 나갔고 응답은 붙잡혀 있다 — 그 동안 캐시 그래프가 그려지고 스켈레톤은 없다
    await waitFor(() => expect(calls[1]).toBe(2));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByTestId('graph-loading')).not.toBeInTheDocument();
    act(() => gate.release());
    await expectNodeCount('instance-graph', GRAPH.nodes.length);

    // 그래프 탐색 → 지식 모델로 나가는 전환은 다시 받지 않는다
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    await expectNodeCount('schema-graph', 6);
    expect(calls[1]).toBe(2);
  });

  /** 지식 모델 탭으로 열고 1번 온톨로지 그래프를 성공적으로 받을 때까지 기다린다(WD-1741) */
  async function openModelWithGraph(handler: ReturnType<typeof http.get>) {
    const view = renderOntology('model', { handlers: [handler, ...ontologyHandlers()] });
    await expectNodeCount('schema-graph', 6);
    await waitFor(() => expect(view.queryClient.getQueryState(GRAPH_KEY)?.status).toBe('success'));
    return view;
  }

  it('받은 지 30초 안의 그래프는 탭을 왕복해도 다시 받지 않는다 (WD-1741)', async () => {
    const { calls, handler } = countingGraph(null, Promise.resolve());
    const { user, queryClient } = await openModelWithGraph(handler);

    for (let round = 0; round < 2; round += 1) {
      await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
      await expectNodeCount('instance-graph', GRAPH.nodes.length);
      // 다시 받았다면 진행 중이거나 요청 수가 늘어 있다
      expect(queryClient.isFetching({ queryKey: GRAPH_KEY })).toBe(0);
      expect(calls[1]).toBe(1);
      await user.click(screen.getByRole('tab', { name: '지식 모델' }));
      await expectNodeCount('schema-graph', 6);
    }
  });

  it('30초 안이라도 무효화된 그래프는 탭을 바꾸면 다시 받는다 (WD-1741)', async () => {
    const { calls, handler } = countingGraph(null, Promise.resolve());
    const { user, queryClient } = await openModelWithGraph(handler);
    await act(() => queryClient.invalidateQueries({ queryKey: ['ontology', 'graph'], refetchType: 'none' }));
    expect(calls[1]).toBe(1);

    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(calls[1]).toBe(2));
  });

  /** 온톨로지(기본 1번)의 스키마가 새 버전으로 바뀐 것처럼 캐시를 고친다(폴링·편집 응답이 하는 일) */
  const bumpSchema = (queryClient: QueryClient, id = 1) =>
    act(() => {
      queryClient.setQueryData<OntologySchema>(['ontology', id], (old) => old && { ...old, schemaVersion: old.schemaVersion + 1 });
    });

  it('재조회를 건너뛴 뒤 스키마 변경이 도착하면 그래프를 한 번 다시 받는다 (WD-1741)', async () => {
    const { calls, handler } = countingGraph(null, Promise.resolve());
    const { user, queryClient } = await openModelWithGraph(handler);
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(calls[1]).toBe(1);

    bumpSchema(queryClient);
    await waitFor(() => expect(calls[1]).toBe(2));
    // 건너뛴 몫은 한 번뿐이다 — 그 뒤의 스키마 변경은 원래대로 그래프를 다시 받지 않는다
    bumpSchema(queryClient);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(calls[1]).toBe(2);
  });

  // 건너뛴 기록은 그 온톨로지의 것이다 — 탭을 둔 채 온톨로지를 바꾸면 새 온톨로지의 스키마 변경에 쓰지 않는다
  it.each([
    // 빈 그래프 — 스키마에 없는 타입의 노드가 있으면 이름 재동기화(WD-1700)가 따로 다시 받는다
    { name: '받은 그래프', second: () => HttpResponse.json({ nodes: [], edges: [] }) },
    { name: '읽기 제한', second: () => HttpResponse.json(RESTRICTED.body, { status: RESTRICTED.status }) },
  ])('재조회를 건너뛴 뒤 바꾼 온톨로지는 스키마가 바뀌어도 그래프를 다시 받지 않는다 — $name (WD-1741)', async ({ second }) => {
    const { calls, handler } = countingGraph(null, Promise.resolve(), second);
    const { user, queryClient } = await openModelWithGraph(handler);
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(calls[1]).toBe(1);

    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(calls[2]).toBe(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(queryClient.getQueryData(['ontology', 2])).toBeDefined();

    bumpSchema(queryClient, 2);
    // 캐시 알림은 다음 태스크에 화면으로 온다 — 재조회가 나갈 틈을 준 뒤 요청 수를 본다
    await act(() => sleep(100));
    expect(calls[2]).toBe(1);
  });

  it('스키마가 바뀐 뒤 다른 온톨로지에 다녀와도 그래프 탐색으로 바꾸면 다시 받는다 (WD-1741)', async () => {
    const { calls, handler } = countingGraph(null, Promise.resolve());
    const { user, queryClient } = await openModelWithGraph(handler);
    bumpSchema(queryClient);
    for (const name of ['건축물 대장', '화재조사 보고서']) {
      await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
      await user.click(await screen.findByRole('option', { name }));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    }
    expect(calls[1]).toBe(1);

    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(calls[1]).toBe(2));
  });

  it('30초 안이라도 직전 재조회가 실패한 그래프는 탭을 바꾸면 다시 받는다 (WD-1741)', async () => {
    let calls = 0;
    let failing = false;
    const handler = http.get('/api/v1/ontology/:id/graph', () => {
      calls += 1;
      return failing ? HttpResponse.json({ message: '그래프 조회 실패' }, { status: 500 }) : HttpResponse.json(GRAPH);
    });
    const { user, queryClient } = await openModelWithGraph(handler);

    failing = true;
    await act(() => queryClient.refetchQueries({ queryKey: GRAPH_KEY }));
    // 실패한 배경 재조회는 데이터를 남긴 채 status 만 error 가 된다
    await waitFor(() => expect(queryClient.getQueryState(GRAPH_KEY)?.status).toBe('error'));
    expect(queryClient.getQueryData(GRAPH_KEY)).toBeDefined();
    failing = false;
    const before = calls;

    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(calls).toBe(before + 1));
  });
});


describe('기준 시각·새로고침 (WD-1691)', () => {
  const REFRESH = { name: '그래프 새로고침' };
  const NEW_NODE = { key: 'building:new', type: 'Building', name: '신축타워', sourceChunkCount: 1, schemaVersion: null, ontologyId: 1 };
  const GRAPH_PLUS: GraphData = { ...GRAPH, nodes: [...GRAPH.nodes, NEW_NODE] };

  /** 그래프 요청 수를 세고, 요청 번호별 응답(status·body·gate)을 시험이 정한다 */
  function graphServer(respond: (n: number) => { status?: number; body?: GraphData; gate?: Promise<void> }) {
    const state = { calls: 0 };
    const handler = http.get('/api/v1/ontology/:id/graph', async () => {
      state.calls += 1;
      const r = respond(state.calls);
      if (r.gate) await r.gate;
      if (r.status && r.status >= 400) return HttpResponse.json({ status: r.status, message: '그래프 조회 실패' }, { status: r.status });
      return HttpResponse.json(r.body ?? GRAPH);
    });
    return { state, handler };
  }
  const open = (handler: ReturnType<typeof graphServer>['handler'], extra: Parameters<typeof ontologyHandlers>[0] = {}) =>
    renderOntology('explore', { handlers: [handler, ...ontologyHandlers(extra)] });

  it('툴바에 「방금 기준」이 보이고 1분 뒤 「1분 전 기준」으로 바뀐다', async () => {
    // 시계·10초 타이머만 가짜로 — 네트워크·마이크로태스크는 그대로 흘러야 MSW 응답이 온다
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const { handler } = graphServer(() => ({}));
      open(handler);
      await expectNodeCount('instance-graph', GRAPH.nodes.length);
      expect(await screen.findByText('방금 기준')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText('1분 전 기준')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('[그래프 새로고침]을 누르면 그래프를 한 번 다시 받아 새 노드가 보이고 이름 검색으로 찾는다', async () => {
    const { state, handler } = graphServer((n) => ({ body: n === 1 ? GRAPH : GRAPH_PLUS }));
    const { user } = open(handler);
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(state.calls).toBe(1);

    await user.click(screen.getByRole('button', REFRESH));
    await expectNodeCount('instance-graph', GRAPH_PLUS.nodes.length);
    expect(state.calls).toBe(2);
    await user.type(screen.getByPlaceholderText('이름 검색'), '신축타워');
    await expectNodeCount('instance-graph', 1);
    expect(within(screen.getByTestId('instance-graph-node-list')).getByText(/^신축타워/)).toBeInTheDocument();
    expect(screen.getByText('방금 기준')).toBeInTheDocument();
  });

  it('받는 중에는 버튼이 비활성이고 「갱신 중」이 보이며 다시 눌러도 요청이 겹치지 않는다', async () => {
    const gate = createGate();
    const { state, handler } = graphServer((n) => (n === 2 ? { gate: gate.promise } : {}));
    const { user } = open(handler);
    await expectNodeCount('instance-graph', GRAPH.nodes.length);

    await user.click(screen.getByRole('button', REFRESH));
    await waitFor(() => expect(state.calls).toBe(2));
    expect(await screen.findByText('갱신 중')).toBeInTheDocument();
    const button = screen.getByRole('button', REFRESH);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
    expect(state.calls).toBe(2);

    act(() => gate.release());
    await waitFor(() => expect(screen.getByRole('button', REFRESH)).toHaveAttribute('aria-disabled', 'false'));
    expect(state.calls).toBe(2);
  });

  it('새로고침이 500 이면 보던 그래프·노드 수가 그대로이고 「새로고침 실패」, 다시 누르면 재시도한다', async () => {
    const { state, handler } = graphServer((n) => (n === 2 ? { status: 500 } : n === 3 ? { body: GRAPH_PLUS } : {}));
    const { user } = open(handler);
    await expectNodeCount('instance-graph', GRAPH.nodes.length);

    await user.click(screen.getByRole('button', REFRESH));
    expect(await screen.findByText('새로고침 실패')).toBeInTheDocument();
    // 스크린리더용 알림은 실패일 때만 채워진다
    expect(screen.getByText('그래프 새로고침 실패')).toHaveAttribute('role', 'status');
    // 오류 화면으로 바뀌지 않고 보던 그래프가 남는다
    expect(screen.queryByText('그래프를 불러오지 못했습니다.')).not.toBeInTheDocument();
    await expectNodeCount('instance-graph', GRAPH.nodes.length);

    await user.click(screen.getByRole('button', REFRESH));
    await expectNodeCount('instance-graph', GRAPH_PLUS.nodes.length);
    expect(state.calls).toBe(3);
    expect(screen.queryByText('새로고침 실패')).not.toBeInTheDocument();
  });

  it('인스펙터를 연 채 새로고침하면 남은 노드는 열린 채이고 검색어·타입 필터도 그대로, 사라진 노드면 닫힌다', async () => {
    const keep = GRAPH.nodes[0];
    const gone = GRAPH.nodes[1];
    const without = (key: string): GraphData => ({
      nodes: GRAPH.nodes.filter((n) => n.key !== key),
      edges: GRAPH.edges.filter((e) => e.subjectKey !== key && e.objectKey !== key),
    });
    const { handler } = graphServer((n) => ({ body: n === 2 ? GRAPH_PLUS : n === 3 ? without(gone.key) : GRAPH }));
    const { user } = open(handler);
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    // 타입 필터 하나를 끈다 — 새로고침 뒤에도 꺼진 채여야 한다(activeTypes 리셋 회귀 방지)
    const offType = GRAPH.nodes.map((n) => n.type).find((t) => t !== keep.type && t !== gone.type && t !== NEW_NODE.type)!;
    const offRe = new RegExp(`^${offType}`);
    const visible = (g: GraphData) => g.nodes.filter((n) => n.type !== offType).length;
    await user.click(typeButton(offRe));
    expect(typeButton(offRe)).toHaveAttribute('aria-pressed', 'false');
    await expectNodeCount('instance-graph', visible(GRAPH));
    await user.type(screen.getByPlaceholderText('이름 검색'), keep.name);
    await waitFor(() => expect(Number(nodeCountOf('instance-graph'))).toBeGreaterThan(0));
    const before = nodeCountOf('instance-graph');
    await openDrawerOf(user, keep.name);

    // 남은 노드 — 새 노드가 늘어도 인스펙터·검색어 유지
    await user.click(screen.getByRole('button', REFRESH));
    await waitFor(() => expect(screen.getByRole('button', REFRESH)).toHaveAttribute('aria-disabled', 'false'));
    expect(screen.getByTestId('node-detail-drawer')).toBeInTheDocument();
    expect(typeButton(offRe)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByPlaceholderText('이름 검색')).toHaveValue(keep.name);
    expect(nodeCountOf('instance-graph')).toBe(before);

    // 사라진 노드 — 검색을 비우고 사라질 노드를 연 뒤 새로고침하면 닫힌다
    await user.clear(screen.getByPlaceholderText('이름 검색'));
    await expectNodeCount('instance-graph', visible(GRAPH_PLUS));
    expect(typeButton(offRe)).toHaveAttribute('aria-pressed', 'false');
    await openDrawerOf(user, gone.name);
    await user.click(screen.getByRole('button', REFRESH));
    await waitFor(() => expect(screen.queryByTestId('node-detail-drawer')).not.toBeInTheDocument());
  });

  it('읽기 제한·조회 실패·오프라인 대기·온톨로지 없음에서는 기준 시각과 버튼이 없다', async () => {
    const gone = () => {
      expect(screen.queryByRole('button', REFRESH)).not.toBeInTheDocument();
      expect(screen.queryByText(/기준$/)).not.toBeInTheDocument();
    };
    // 읽기 제한(403)
    const restricted = renderOntology('explore', { handlers: ontologyHandlers({ graph: RESTRICTED }) });
    await waitFor(() => expectGraphControls(0, { slotKept: true }));
    gone();
    restricted.unmount();

    // 조회 실패(캐시 없음)
    const failed = renderOntology('explore', { handlers: ontologyHandlers({ graph: () => ONTOLOGY_FAIL }) });
    await screen.findByText('그래프를 불러오지 못했습니다.');
    gone();
    failed.unmount();

    // 온톨로지 없음
    const none = renderOntology('explore', { handlers: ontologyHandlers({ summaries: [] }) });
    expect(await screen.findByText('아직 지식 모델이 없습니다')).toBeInTheDocument();
    gone();
    none.unmount();

    // 오프라인 — 보던 그래프는 남되 컨트롤은 숨는다, 연결되면 다시 보인다
    const { handler } = graphServer(() => ({}));
    open(handler);
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.getByRole('button', REFRESH)).toBeInTheDocument();
    act(() => setOnline(false));
    await waitFor(gone);
    act(() => setOnline(true));
    expect(await screen.findByRole('button', REFRESH)).toBeInTheDocument();
  });
});

const tabOf = (name: '그래프 탐색' | '지식 모델') => screen.getByRole('tab', { name });

describe('탭 잇달아 누르기 (WD-1757)', () => {
  /** 지식 모델 탭으로 열고 주소 정규화(?ontology=)까지 끝난 뒤를 시작점으로 삼는다 */
  const openModel = async () => {
    const view = renderOntology('model', { handlers: ontologyHandlers() });
    await waitFor(() => expect(view.location()).toBe('/knowledge-graph/model?ontology=1'));
    await expectNodeCount('schema-graph', 6);
    return view;
  };
  /** 주소와 선택된 탭이 함께 기대한 보기인지 본다 */
  const expectView = (view: 'model' | 'explore') => {
    expect(window.location.pathname).toBe(`/knowledge-graph/${view}`);
    expect(tabOf(view === 'model' ? '지식 모델' : '그래프 탐색')).toHaveAttribute('aria-selected', 'true');
  };

  it('전환이 끝나기 전에 원래 탭을 다시 누르면 원래 탭에 남는다 (WD-1757)', async () => {
    await openModel();
    act(() => {
      pressTab(tabOf('그래프 탐색'));
      pressTab(tabOf('지식 모델'));
    });
    expectView('model');
  });

  // 「지식 모델」은 둘째(마지막) 탭이라 ←·→(순환)·End·PageDown 이 그리로 옮긴다
  it.each(['ArrowLeft', 'ArrowRight', 'End', 'PageDown'])('전환이 끝나기 전에 %s 키로 돌아와도 원래 탭에 남는다 (WD-1757)', async (key) => {
    await openModel();
    const explore = tabOf('그래프 탐색');
    // 초점은 Radix 가 타이머에서 옮긴다. 아주 빨리 떼면 뗌이 그보다 먼저 옛 탭에 온다
    await act(async () => {
      pressTab(explore);
      tapKey(explore, key);
      await sleep(0);
    });
    expect(tabOf('지식 모델')).toHaveFocus();
    expectView('model');
  });

  it('이동 키를 잇달아 눌러도 마지막 키가 고른 탭에 남는다 (WD-1757)', async () => {
    await openModel();
    const explore = tabOf('그래프 탐색');
    // 앞 키의 타이머가 뒤 키의 대기를 끄면 뒤 키의 초점 이동이 무시된다
    await act(async () => {
      pressTab(explore);
      fireEvent.keyDown(explore, { key: 'Home' });
      fireEvent.keyDown(explore, { key: 'End' });
      await sleep(0);
    });
    expect(tabOf('지식 모델')).toHaveFocus();
    expectView('model');
  });

  it('주소가 정해진 꼴이 아니어도 이미 선택된 탭을 누르면 이력이 늘지 않는다 (WD-1757)', async () => {
    // 끝에 / 가 붙은 주소도 같은 「지식 모델」 화면이다
    const view = renderOntology('model', { handlers: ontologyHandlers(), search: '/?ontology=1' });
    await expectNodeCount('schema-graph', 6);
    const historyLength = window.history.length;
    act(() => pressTab(tabOf('지식 모델')));
    expect(view.location()).toBe('/knowledge-graph/model/?ontology=1');
    expect(window.history.length).toBe(historyLength);
  });

  it('Ctrl+클릭은 탭을 옮기지 않는다 (WD-1757)', async () => {
    await openModel();
    const explore = tabOf('그래프 탐색');
    // Radix 가 Ctrl+누름의 기본 동작을 막아 초점도 옮겨 가지 않는다
    act(() => {
      fireEvent.mouseDown(explore, { ctrlKey: true });
      fireEvent.mouseUp(explore, { ctrlKey: true });
      fireEvent.click(explore, { ctrlKey: true });
    });
    expectView('model');
  });

  it('탭에 초점을 둔 채 Alt+← 로 뒤로 가도 이동을 되돌리지 않는다 (WD-1757)', async () => {
    await openModel();
    const explore = tabOf('그래프 탐색');
    // Alt+화살표는 이력 이동이라, 곧바로 코드가 옛 탭에 초점을 줘도 옮기지 않는다
    act(() => {
      pressTab(explore);
      fireEvent.keyDown(explore, { key: 'ArrowLeft', altKey: true });
      tabOf('지식 모델').focus();
    });
    expectView('explore');
    act(() => explore.focus());
    fireEvent.keyDown(explore, { key: 'ArrowLeft', altKey: true });
    act(() => window.history.back());
    await waitFor(() => expectView('model'));
  });

  it('탭을 한 번 누르면 이력이 한 칸만 는다 (WD-1757)', async () => {
    await openModel();
    const historyLength = window.history.length;
    act(() => pressTab(tabOf('그래프 탐색')));
    expectView('explore');
    expect(window.history.length).toBe(historyLength + 1);
    // 이미 선택된 탭을 다시 눌러도 이동하지 않는다
    act(() => pressTab(tabOf('그래프 탐색')));
    expectView('explore');
    expect(window.history.length).toBe(historyLength + 1);
  });

  it('전환 중에 코드가 옛 탭으로 초점만 돌려주면 이동을 되돌리지 않는다 (WD-1757)', async () => {
    await openModel();
    const model = tabOf('지식 모델');
    act(() => {
      pressTab(tabOf('그래프 탐색'));
      model.focus();
    });
    expectView('explore');
  });

  // 지연 로딩 화면으로 가는 동안 — 주소는 이미 다음 화면이고 이 화면이 아직 보인다
  it('다른 화면으로 떠나는 중에 지금 선택된 탭을 누르면 떠나는 이동을 되돌리지 않는다 (WD-1823)', async () => {
    const { location } = await openModel();
    act(() => {
      window.history.pushState(null, '', '/next-page');
      pressTab(tabOf('지식 모델'));
    });
    expect(location()).toBe('/next-page');
  });

  it('다른 화면으로 떠나는 중에 다른 탭을 누르면 이 화면에 남아 그 탭이 열린다 (WD-1823)', async () => {
    await openModel();
    act(() => {
      window.history.pushState(null, '', '/next-page');
      pressTab(tabOf('그래프 탐색'));
    });
    expectView('explore');
  });

  // 토스트는 닫힐 때 초점을 누르기 전 자리(다른 탭일 수 있다)로 되돌린다
  it('밖에서 돌아온 초점은 보던 탭을 바꾸지 않는다 (WD-1850)', async () => {
    await openModel();
    act(() => combobox().focus());
    act(() => tabOf('그래프 탐색').focus());
    expectView('model');
    expect(tabOf('지식 모델')).toHaveFocus();
  });

  it('떠나는 중에 밖에서 돌아온 초점은 이동을 되돌리지 않는다 (WD-1850)', async () => {
    const { location } = await openModel();
    act(() => combobox().focus());
    act(() => {
      window.history.pushState(null, '', '/next-page');
      tabOf('그래프 탐색').focus();
    });
    expect(location()).toBe('/next-page');
  });
});

describe('온톨로지 선택과 탭을 잇달아 (WD-1822)', () => {
  /**
   * 지식 모델 탭(온톨로지 1)에서 콤보박스를 열어 둔 상태를 시작점으로 삼는다.
   * 열린 동안 바깥은 aria-hidden 이 되므로 탭 요소는 열기 전에 잡아 둔다.
   */
  const openPicker = async () => {
    const view = renderOntology('model', { search: '?ontology=1', handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    const explore = tabOf('그래프 탐색');
    await view.user.click(combobox());
    const option = await screen.findByRole('option', { name: '건축물 대장' });
    return { ...view, explore, option };
  };

  /** 두 동작의 결과가 모두 남았는지, 이력은 탭 이동 한 칸만 늘었는지 본다 */
  const expectBoth = async (location: () => string, historyLength: number) => {
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
    expect(location()).toBe('/knowledge-graph/explore?ontology=2');
    expect(tabOf('그래프 탐색')).toHaveAttribute('aria-selected', 'true');
    expect(window.history.length).toBe(historyLength + 1);
  };

  it('온톨로지를 고르고 바로 그래프 탐색을 눌러도 둘 다 남는다 (WD-1822)', async () => {
    const { location, explore, option } = await openPicker();
    const historyLength = window.history.length;
    act(() => {
      fireEvent.click(option);
      pressTab(explore);
    });
    await expectBoth(location, historyLength);
    // 선택은 replace 라, 뒤로 가면 고른 온톨로지의 지식 모델이다
    act(() => window.history.back());
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=2'));
  });

  it('그래프 탐색을 누르고 바로 온톨로지를 골라도 둘 다 남는다 (WD-1822)', async () => {
    const { location, explore, option } = await openPicker();
    const historyLength = window.history.length;
    act(() => {
      pressTab(explore);
      fireEvent.click(option);
    });
    await expectBoth(location, historyLength);
  });

  it('온톨로지를 골라도 다른 쿼리는 남는다 (WD-1822)', async () => {
    const { user, location } = renderOntology('model', { search: '?ontology=1&x=1', handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await chooseOption(user, combobox(), '건축물 대장');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=2&x=1'));
  });

  // ── 주소 정규화가 방금 한 이동과 겹칠 때 (WD-1822) ──

  /** 첫 목록 응답을 붙잡아 두는 핸들러 — 목록이 「도착하는 순간」을 시험이 정한다 */
  const gatedList = () => {
    const gate = createGate();
    let calls = 0;
    const handler = http.get('/api/v1/ontologies', async () => {
      calls += 1;
      await gate.promise;
      return HttpResponse.json(createOntologySummaries());
    });
    return { gate, handler, requested: () => waitFor(() => expect(calls).toBe(1)) };
  };

  /**
   * 사용자의 이동과 목록 도착을 act 하나에 겹친다. act 가 끝날 때까지 라우터 transition 은 그려지지 않아,
   * 목록이 도착한 렌더(급한 갱신)와 그 정규화 effect 는 옛 주소를 보고 돈다.
   */
  const arriveWhileMoving = (queryClient: QueryClient, gate: ReturnType<typeof createGate>, move: () => void) =>
    act(async () => {
      move();
      gate.release();
      const arrived = () =>
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['ontologies'] })
          .some((q) => q.state.data !== undefined && q.state.fetchStatus === 'idle');
      for (let i = 0; i < 100 && !arrived(); i += 1) await sleep(5);
      expect(arrived()).toBe(true);
      // TanStack 은 구독자 알림을 타이머(0ms)로 보낸다 — 그것까지 이 act 안에서 받는다
      await sleep(0);
    });

  /** 목록을 붙잡은 채 지식 모델 탭을 열어, 탭만 그려지고 목록 요청이 나간 상태를 시작점으로 삼는다 */
  const openWaitingModel = async (search?: string) => {
    const list = gatedList();
    const view = renderOntology('model', { search, handlers: [list.handler, ...ontologyHandlers()] });
    await list.requested();
    await screen.findByRole('tab', { name: '그래프 탐색' });
    return { ...view, gate: list.gate };
  };

  it.each([
    ['쿼리 없는 주소', undefined, false],
    ['없는 id 의 주소', '?ontology=99999', true],
  ])('%s에서 목록 도착과 탭 누름이 겹쳐도 누른 탭에 남는다 (WD-1822)', async (_name, search, missing) => {
    const { location, queryClient, gate } = await openWaitingModel(search);
    const historyLength = window.history.length;
    await arriveWhileMoving(queryClient, gate, () => pressTab(tabOf('그래프 탐색')));
    await waitFor(() => expect(combobox()).toBeInTheDocument());
    expect(location()).toBe('/knowledge-graph/explore?ontology=1');
    expect(tabOf('그래프 탐색')).toHaveAttribute('aria-selected', 'true');
    // 늘어난 이력은 탭 이동 한 칸뿐 — 정규화는 replace 다
    expect(window.history.length).toBe(historyLength + 1);
    // 없는 id 였다면 주소를 고친 뒤에도 안내가 남는다(WD-1706)
    if (missing) expect(screen.getByTestId('ontology-request-missing-banner')).toHaveTextContent('99999');
    else expect(screen.queryByTestId('ontology-request-missing-banner')).not.toBeInTheDocument();
  });

  it('정규화가 돌기 전에 주소가 다른 온톨로지로 옮겨졌으면 덮어쓰지 않는다 (WD-1822)', async () => {
    const { location, queryClient, gate } = await openWaitingModel();
    await arriveWhileMoving(queryClient, gate, () => {
      // 앱 안 이동·뒤로가기와 같은 popstate
      window.history.pushState(null, '', '/knowledge-graph/model?ontology=2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(location()).toBe('/knowledge-graph/model?ontology=2');
    await waitFor(() => expect(combobox()).toHaveTextContent('건축물 대장'));
  });

  /** 이 화면 밖(AI 검수)으로 나갈 링크와 함께 지식 모델 탭을 연다 */
  const renderWithExit = (search: string, handlers: RequestHandler[]) =>
    renderScreen(
      <>
        <Link to="/knowledge-graph/review">검수로 이동</Link>
        <Routes>
          <Route path="/knowledge-graph/review" element={<div>검수 화면</div>} />
          <Route path="/knowledge-graph/:view" element={<OntologyPage />} />
        </Routes>
      </>,
      {
        path: `/knowledge-graph/model${search}`,
        handlers: [permissionsHandler(ADMIN_PERMISSION_CODES), ...handlers],
        auth: { isAdmin: true },
      },
    );

  it('다른 화면으로 옮기는 중에 목록이 도착해도 끌어오지 않고, 사라진 기억값은 정리한다 (WD-1822)', async () => {
    localStorage.setItem(LAST_ONTOLOGY_KEY, '99999');
    onTestFinished(() => localStorage.removeItem(LAST_ONTOLOGY_KEY));
    const list = gatedList();
    const { location, queryClient } = renderWithExit('', [list.handler, ...ontologyHandlers()]);
    await list.requested();
    await screen.findByRole('tab', { name: '그래프 탐색' });
    await arriveWhileMoving(queryClient, list.gate, () => fireEvent.click(screen.getByRole('link', { name: '검수로 이동' })));
    expect(location()).toBe('/knowledge-graph/review');
    expect(await screen.findByText('검수 화면')).toBeInTheDocument();
    // 주소를 고치지 않는 경우에도 목록에 없는 기억값은 보여 주던 온톨로지로 덮는다
    expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBe('1');
  });

  it('온톨로지를 만드는 중에 다른 화면으로 떠났으면 끌고 돌아오지 않고, 새 온톨로지를 기억만 한다 (WD-1822)', async () => {
    onTestFinished(() => localStorage.removeItem(LAST_ONTOLOGY_KEY));
    const gate = createGate();
    const create = captureOntologyWrite('post', '/api/v1/ontologies', { status: 201, body: 2, gate: gate.promise });
    const { user, location } = renderWithExit('?ontology=1', [create.handler, ...ontologyHandlers()]);
    await expectNodeCount('schema-graph', 6);
    await user.click(screen.getByRole('button', { name: '새 지식 모델' }));
    await user.type(screen.getByLabelText(/^도메인/), '소방 점검');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('link', { name: '검수로 이동' }));
    expect(await screen.findByText('검수 화면')).toBeInTheDocument();
    const historyLength = window.history.length;
    gate.release();
    // 기억값이 새 id 로 바뀌면 생성 뒤처리(onCreated)가 돈 것이다
    await waitFor(() => expect(localStorage.getItem(LAST_ONTOLOGY_KEY)).toBe('2'));
    await act(() => sleep(0));
    expect(location()).toBe('/knowledge-graph/review');
    expect(screen.getByText('검수 화면')).toBeInTheDocument();
    expect(window.history.length).toBe(historyLength);
  });
});
