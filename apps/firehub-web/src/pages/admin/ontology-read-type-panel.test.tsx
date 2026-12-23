import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { ontologyHandlers } from '@/test/msw/ontologyHandlers';

import { createArchivedOntologySummary } from '../../../e2e/factories/mapping.factory';
import { createOntologySchema } from '../../../e2e/factories/ontology.factory';
import { advance, fakeIntervals } from '../pipeline/pipelineTest.test-helpers';
import { chooseOption } from './adminShared.test-helpers';
import { expectNodeCount, renderOntology } from './ontologyTest.test-helpers';

type User = ReturnType<typeof renderOntology>['user'];

/** 대체 타입 목록에서 이름이 맞는 항목 — 칩·검색에 걸러지면 없다 */
const listItem = (name: string) =>
  [...(screen.queryByTestId('schema-graph-type-list')?.querySelectorAll<HTMLElement>('[data-graph-item]') ?? [])].find((el) =>
    el.textContent?.startsWith(name),
  );

/** 읽기 모드 대체 타입 목록(키보드 접근 경로)에서 이름이 맞는 항목을 Enter 로 연다 */
async function openType(user: User, name: string) {
  await expectNodeCount('schema-graph', 6);
  const item = listItem(name);
  expect(item).toBeDefined();
  item!.focus();
  await user.keyboard('{Enter}');
}

const panel = () => screen.getByTestId('type-detail-panel');
const modelTab = () => screen.getByRole('tab', { name: /지식 모델/ });
const typeChip = (name: RegExp) => within(screen.getByTestId('type-filter-list')).getByRole('button', { name });

describe('온톨로지 — 읽기 모드 타입 상세 패널(WD-1680)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('타입을 누르면 읽기 전용 패널이 뜨고 탭은 지식 모델에 그대로 있다', async () => {
    const { user, location } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    expect(within(panel()).getByRole('heading', { name: 'Incident' })).toBeInTheDocument();
    expect(location()).toBe('/knowledge-graph/model?ontology=1');
  });

  it('「그래프 탐색에서 보기」는 그래프 탐색으로 가 그 타입만 걸러 보이고 패널은 닫힌다', async () => {
    const { user, location } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    await user.click(within(panel()).getByRole('button', { name: '그래프 탐색에서 보기' }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    await expectNodeCount('instance-graph', 2);
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
  });

  it('X 버튼과 Esc 로 닫힌다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    await user.click(within(panel()).getByRole('button', { name: '상세 패널 닫기' }));
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    await openType(user, 'Incident');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
  });

  it('열린 채 다른 타입을 누르면 내용이 교체된다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    await openType(user, 'Building');
    expect(within(panel()).getByRole('heading', { name: 'Building' })).toBeInTheDocument();
    expect(screen.getAllByTestId('type-detail-panel')).toHaveLength(1);
  });

  it('이미 열린 타입을 목록에서 다시 열면 제목으로 초점이 가고 닫으면 그 항목으로 돌아온다(WD-1738)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    await openType(user, 'Incident');
    expect(within(panel()).getByRole('heading', { name: 'Incident' })).toHaveFocus();
    await user.click(within(panel()).getByRole('button', { name: '상세 패널 닫기' }));
    expect(listItem('Incident')).toHaveFocus();
  });

  // WD-1743: 연 항목이 걸러져 사라지면 돌아갈 자리가 없으므로 「지식 모델」 탭이 초점을 받는다.
  it.each(['타입 칩을 꺼', '타입 검색에 걸리지 않아'])('%s 연 항목이 사라진 뒤 X 로 닫으면 초점이 「지식 모델」 탭에 있다(WD-1743)', async (how) => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    if (how === '타입 칩을 꺼') await user.click(typeChip(/^Incident/));
    else await user.type(screen.getByRole('textbox', { name: '타입 검색' }), '없는타입');
    await waitFor(() => expect(listItem('Incident')).toBeUndefined());
    expect(panel()).toBeInTheDocument();
    await user.click(within(panel()).getByRole('button', { name: '상세 패널 닫기' }));
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    expect(modelTab()).toHaveFocus();
  });

  // 유지 확인용 — 패널 밖에 있는 초점은 Esc 로 닫아도 빼앗지 않는다(WD-1738).
  it('연 항목이 사라진 뒤 칩에 초점을 둔 채 Esc 로 닫으면 초점은 칩에 남는다(WD-1743)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    const chip = typeChip(/^Incident/);
    await user.click(chip);
    await waitFor(() => expect(listItem('Incident')).toBeUndefined());
    expect(panel()).toBeInTheDocument();
    expect(chip).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    expect(chip).toHaveFocus();
  });

  it('수정 모드를 켜면 패널이 사라지고 인스펙터가 뜨며, 끄면 패널 없이 돌아온다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    const toggle = await screen.findByRole('button', { name: '수정 모드' });
    await user.click(toggle);
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    expect(await screen.findByTestId('model-inspector')).toBeInTheDocument();
    await user.click(toggle);
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('model-inspector')).not.toBeInTheDocument();
  });

  it('온톨로지를 바꾸면 패널이 닫힌다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    await chooseOption(user, screen.getByRole('combobox', { name: '온톨로지 선택' }), '건축물 대장');
    await waitFor(() => expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument());
  });

  it('스키마를 다시 받았을 때 열린 타입이 빠져 있으면 오류 없이 패널이 닫힌다', async () => {
    // 60초 폴링을 가짜 시계로 앞당겨 재조회를 만든다(화면을 올리기 전에 켠다)
    fakeIntervals();
    const base = createOntologySchema();
    const schemas = { 1: base };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await openType(user, 'Incident');
    // 다른 세션이 Incident 를 삭제한 스키마로 서버 쪽을 바꾼다
    schemas[1] = createOntologySchema({
      schemaVersion: 2,
      entities: base.entities.filter((e) => e.type !== 'Incident'),
      relations: base.relations.filter((r) => r.subject !== 'Incident' && r.object !== 'Incident'),
    });
    await advance(60_000);
    await vi.waitFor(() => expect(screen.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5'));
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
  });

  it('그래프 탐색 탭에 갔다 돌아와도 패널이 다시 열리지 않는다', async () => {
    const { user, location } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    await user.click(screen.getByRole('tab', { name: /그래프 탐색/ }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    await user.click(screen.getByRole('tab', { name: /지식 모델/ }));
    await waitFor(() => expect(location()).toBe('/knowledge-graph/model?ontology=1'));
    await expectNodeCount('schema-graph', 6);
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
  });

  it('보관(archived) 온톨로지에서는 관리자도 패널을 본다', async () => {
    const archived = createArchivedOntologySummary({ id: 1 });
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ summaries: [archived] }) });
    await openType(user, 'Incident');
    expect(panel()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '수정 모드' })).not.toBeInTheDocument();
  });
});
