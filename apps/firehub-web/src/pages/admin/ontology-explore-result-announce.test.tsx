import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { ontologyHandlers } from '@/test/msw/ontologyHandlers';
import { renderScreen } from '@/test/renderScreen';
import type { GraphData } from '@/types/ontology';

import { createOntologyGraph } from '../../../e2e/factories/ontology.factory';
import { ADMIN_PERMISSION_CODES, permissionsHandler } from './adminShared.test-helpers';
import { resetJudgementForTest } from './components/instance-graph-announce';
import OntologyPage from './OntologyPage';
import { expectNodeCount, nodeCountOf, renderOntology } from './ontologyTest.test-helpers';

const GRAPH = createOntologyGraph();
const searchBox = () => screen.getByPlaceholderText('이름 검색');
const typeButton = (name: RegExp) => within(screen.getByTestId('type-filter-list')).getByRole('button', { name });

/** 결과 안내 영역 안 role="status" 의 텍스트 — 영역·상태가 아직 없으면 null (WD-1682) */
const resultStatusText = () => {
  const region = screen.queryByTestId('instance-graph-result-status');
  const status = region ? within(region).queryByRole('status') : null;
  return status?.textContent ?? null;
};

/** 안내 status 안쪽의 문구 노드 — seq 가 바뀌면 새 노드로 갈아껴지는지(재낭독) 확인할 때 쓴다 */
const resultInnerNode = () =>
  screen.getByTestId('instance-graph-result-status').querySelector('[role="status"] > div');

describe('온톨로지 — 그래프 탐색 결과 변경 안내(WD-1682)', () => {
  // 안내 판정값(마지막 낭독 키)은 컴포넌트 로컬 ref 가 아니라 모듈 스코프(instance-graph-announce)라
  // 재마운트(온톨로지 전환)를 넘어 이어진다 — 그만큼 같은 vitest 파일 안의 시트 사이에도 남는다.
  // 앞 시트의 이력이 뒤 시트의 «판정 이력 없는 첫 마운트»(마운트 직후 안내 없음) 조건을 오염시키므로,
  // 시트마다 이력을 비워 모든 마운트가 앱 첫 진입과 같은 출발선에서 시작한다.
  // (파일마다 모듈은 격리되므로 이 파일 밖·다른 테스트 파일로는 오염이 퍼지지 않는다.)
  beforeEach(() => {
    resetJudgementForTest();
  });

  it('mount — 마운트 직후에는 결과 안내를 하지 않는다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    // 디바운스(300ms)·지연 낭독(100ms)까지 지나도 마운트 요약은 낭독되지 않는다 — 초기 렌더는 소음 방지
    await new Promise((resolve) => setTimeout(resolve, 500));
    await waitFor(() => {
      const region = screen.queryByTestId('instance-graph-result-status');
      if (!region) return;
      const status = within(region).queryByRole('status');
      expect(status?.textContent ?? '').toBe('');
    });
  });

  it('mount StrictMode — 개발 StrictMode 의 effect 이중 실행에서도 마운트 직후 안내가 없다', async () => {
    // main.tsx 가 앱 전체를 StrictMode 로 감싼다 — effect 마운트→정리→재실행에서 스킵을 «한 번만
    // 소비»하면 두 번째 실행이 300ms 디바운스 타이머를 예약해 마운트 직후 「전체 — …」가 낭독된다
    // (헬퍼는 StrictMode 를 안 쓰므로 이 경로는 이 시트에서만 잡는다. 운영 빌드에서는 안 일어나는 경로).
    renderScreen(<StrictMode><OntologyPage /></StrictMode>, {
      path: '/knowledge-graph/explore',
      route: '/knowledge-graph/:view',
      handlers: [permissionsHandler(ADMIN_PERMISSION_CODES), ...ontologyHandlers()],
      auth: { isAdmin: true },
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    // 디바운스(300ms)·지연 낭독(100ms)까지 지나도 마운트 요약은 낭독되지 않는다
    await new Promise((resolve) => setTimeout(resolve, 500));
    await waitFor(() => {
      const region = screen.queryByTestId('instance-graph-result-status');
      if (!region) return;
      const status = within(region).queryByRole('status');
      expect(status?.textContent ?? '').toBe('');
    });
  });

  it('search announce — 이름 검색 입력이 결과 요약을 안내한다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await user.type(searchBox(), '강남타워');
    await waitFor(() =>
      expect(resultStatusText()).toMatch(/^이름 검색 "강남타워" — 지식그래프 노드 \d+개, 관계 \d+개$/),
    );
  });

  it('search announce — 결과 수가 같아도 검색어만 바뀌면 다시 안내한다', async () => {
    // 기본 시드에 「같은 수·다른 검색어」 쌍이 없어 전용 그래프를 깐다 — 두 검색 모두 노드 2개·관계 0개라
    // 안내 키에 q 가 빠지면 두 번째 안내가 아예 나오지 않는다(개수 변화에만 기대는 회귀를 잡기 위한 시트).
    const graph: GraphData = {
      nodes: [
        { key: 'incheon-warehouse', type: 'Incident', name: '인천 물류창고 화재', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
        { key: 'incheon-port', type: 'Building', name: '인천 신항', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
        { key: 'daegu-warehouse', type: 'Incident', name: '대구 물류창고 화재', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
      ],
      edges: [],
    };
    const { user } = renderOntology('explore', { handlers: ontologyHandlers({ graph }) });
    await expectNodeCount('instance-graph', 3);
    await user.type(searchBox(), '인천');
    await waitFor(() => expect(resultStatusText()).toMatch(/^이름 검색 "인천" — 지식그래프 노드 2개, 관계 0개$/));
    // 빈 검색어(전체 3건) 중간 상태를 거치지 않고 한 번에 바꾼다 — q 없는 회귀가 중간 안내의 개수 차이로
    // 지나가지 않게 fireEvent.change 로 원자적으로 교체한다
    fireEvent.change(searchBox(), { target: { value: '물류창고' } });
    await waitFor(() => {
      expect(nodeCountOf('instance-graph')).toBe('2');
      expect(resultStatusText()).toMatch(/^이름 검색 "물류창고" — 지식그래프 노드 2개, 관계 0개$/);
    });
  });

  it('filter announce — 타입 칩 토글을 필터·전체 요약으로 안내하고 같은 문구도 재낭독한다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);

    // 칩 1회(끄기): 필터가 걸린 요약을 안내한다
    await user.click(typeButton(/Building/));
    await waitFor(() => expect(resultStatusText()).toMatch(/^타입 필터 적용 — 지식그래프 노드 \d+개, 관계 \d+개$/));
    // 지연 낭독(100ms)이 끝나 문구 노드가 낭독 상태로 갈아껴진 뒤에 참조를 잡는다
    await waitFor(() => expect(resultInnerNode()).not.toHaveAttribute('aria-hidden'));
    const offNode = resultInnerNode();

    // 칩 2회(켜기): 전체 요약으로 바뀐다
    await user.click(typeButton(/Building/));
    await waitFor(() => expect(resultStatusText()).toMatch(/^전체 — 지식그래프 노드 \d+개, 관계 \d+개$/));
    const onNode = resultInnerNode();

    // 칩 3회: 1회 때와 같은 문구가 다시 나와도 seq 가 문구 노드를 새 것으로 바꾼다(재낭독 — 같은 노드 갱신이 아님)
    await user.click(typeButton(/Building/));
    await waitFor(() => expect(resultStatusText()).toMatch(/^타입 필터 적용 — 지식그래프 노드 \d+개, 관계 \d+개$/));
    const reOffNode = resultInnerNode();
    expect(reOffNode).not.toBe(offNode);
    expect(reOffNode).not.toBe(onNode);
  });

  it('clear announces full — 검색을 지우면 전체 요약을 안내한다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await user.type(searchBox(), '강남타워');
    await waitFor(() =>
      expect(resultStatusText()).toMatch(/^이름 검색 "강남타워" — 지식그래프 노드 \d+개, 관계 \d+개$/),
    );
    await user.clear(searchBox());
    await waitFor(() => expect(resultStatusText()).toMatch(/^전체 — 지식그래프 노드 \d+개, 관계 \d+개$/));
  });

  it('0건 — 검색 0건에서 우리 영역은 비고 오버레이 안내만 남는다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await user.type(searchBox(), 'zzzznotfound');
    // 오버레이(검색 0건)의 안내 status 는 그대로 있다 — 두 polite 안내가 겹치지 않게 우리 영역만 비운다
    const overlay = await screen.findByTestId('instance-graph-no-results');
    await waitFor(() => expect(within(overlay).getByRole('status')).toHaveTextContent(/에 대한 결과가 없습니다/));
    await waitFor(() => {
      const region = screen.getByTestId('instance-graph-result-status');
      const status = within(region).queryByRole('status');
      expect(status?.textContent ?? '').toBe('');
    });
  });

  it('remount announce — unmount 후 다른 graph 로 다시 mount 하면 새 그래프 요약을 안내한다', async () => {
    // 온톨로지 전환(캐시 미스)은 로딩 중 <InstanceGraph> 를 unmount 했다가 새 그래프와 함께 재마운트
    // 한다(OntologyPage.renderInstanceTab) — 판정값이 컴포넌트 로컬이면 첫 실행이 «마운트 첫 실행» 스킵을
    // 타 완전히 다른 그래프가 와도 무음이 되어 스펙 발동 범위(«그래프 데이터가 바뀌면 안내»)를 놓친다.
    // 모듈 스코프 판정값(instance-graph-announce)이 재마운트를 넘어 이어지는지 고정하는 시트.
    const first = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    // 첫 마운트(beforeEach 가 이력을 비움)은 안내 없음 — 재마운트 결과와 대조할 기준 상태를 먼저 확정
    expect(resultStatusText()).toBeNull();
    first.unmount();

    // 다른 그래프(노드 3개·관계 0개)와 함께 다시 mount — 남은 이력(첫 그래프의 키·참조)과 다르므로
    // 이력 없는 첫 마운트 스킵이 아니라 «바뀜» 판정을 탄다
    const graph: GraphData = {
      nodes: [
        { key: 'incheon-warehouse', type: 'Incident', name: '인천 물류창고 화재', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
        { key: 'incheon-port', type: 'Building', name: '인천 신항', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
        { key: 'daegu-warehouse', type: 'Incident', name: '대구 물류창고 화재', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
      ],
      edges: [],
    };
    renderOntology('explore', { handlers: ontologyHandlers({ graph }) });
    await expectNodeCount('instance-graph', 3);
    // 300ms 디바운스 뒤 새 그래프의 요약이 낭독된다 — 스킵이었다면 status 노드 자체가 생기지 않는다
    await waitFor(() => expect(resultStatusText()).toMatch(/^전체 — 지식그래프 노드 3개, 관계 0개$/));
  });

  it('first mount — 판정 이력이 없는 첫 마운트는 안내가 없다', async () => {
    // 판정값이 모듈 스코프로 옮겨도 «이력 없음»의 첫 마운트(앱 첫 진입)는 안내하지 않는다 —
    // 마운트 직후 무의미한 낭독 금지. beforeEach 가 이력을 비우지만, 이 시트는 헬퍼를 스스로 다시 불러
    // «이력 없음» 조건이 테스트 순서가 아니라 초기화에 의존함을 명시한다.
    resetJudgementForTest();
    renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    // 디바운스(300ms)·지연 낭독(100ms)까지 지나도 마운트 요약은 낭독되지 않는다
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(resultStatusText()).toBeNull();
  });

  it('debounce — 입력 직후 300ms 안에는 갱신하지 않고 지나면 한 번 안내한다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    // 시계를 재기 전에 직전 상태를 확정한다 — 마운트 스킵 상태(안내 노드 없음)를 확인한 뒤 타이밍을 잰다
    expect(resultStatusText() ?? '').toBe('');
    await user.type(searchBox(), '강남타워');
    // 디바운스(300ms)의 절반 지점 — 아직 이전 상태(안내 없음)여야 한다. 타이머는 예약된 마감 순으로 실행되므로
    // 이 프로브(타이핑 종료 직후 예약 → 마감 +150ms)는 디바운스 타이머(마감 +300ms)보다 먼저 이벤트 큐에
    // 올라와, 환경이 늦게 떠도 «디바운스 전» 판정이 디바운스 콜백보다 먼저 이루어진다(150 vs 300 마진 유지).
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(resultStatusText() ?? '').toBe('');
    // 300ms + ε 지난 뒤 갱신 — waitFor 여유로 느린 환경에서도 최종 상태는 반드시 잡는다
    await waitFor(() =>
      expect(resultStatusText()).toMatch(/^이름 검색 "강남타워" — 지식그래프 노드 \d+개, 관계 \d+개$/),
    );
  });
});
