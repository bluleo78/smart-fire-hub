import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
// 앱 셸과 함께 올리는 시험(WD-1762)이 ThemeProvider 를 쓰므로 원본은 두고 useTheme 만 바꾼다.
vi.mock('next-themes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next-themes')>()),
  useTheme: () => ({ resolvedTheme: 'light' }),
}));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { ontologyHandlers } from '@/test/msw/ontologyHandlers';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { createArchivedOntologySummary, createOntologySummaries } from '../../../e2e/factories/mapping.factory';
import { createOntologySchema } from '../../../e2e/factories/ontology.factory';
import { advance, fakeIntervals } from '../pipeline/pipelineTest.test-helpers';
import { ADMIN_PERMISSION_CODES, chooseOption } from './adminShared.test-helpers';
import { expectNodeCount, expectOnlyExpanded, renderOntology } from './ontologyTest.test-helpers';

type User = ReturnType<typeof renderOntology>['user'];

/** 대체 타입 목록에서 이름이 맞는 항목 — 칩·검색에 걸러지면 없다 */
const listItem = (name: string) =>
  [...(screen.queryByTestId('schema-graph-type-list')?.querySelectorAll<HTMLElement>('[data-graph-item]') ?? [])].find((el) =>
    el.textContent?.startsWith(name),
  );

/** 읽기 모드 대체 타입 목록(키보드 접근 경로)에서 이름이 맞는 항목을 Enter 로 연다 */
async function openType(user: User, name: string, nodeCount = 6) {
  await expectNodeCount('schema-graph', nodeCount);
  const item = listItem(name);
  expect(item).toBeDefined();
  item!.focus();
  await user.keyboard('{Enter}');
}

const panel = () => screen.getByTestId('type-detail-panel');
const modelTab = () => screen.getByRole('tab', { name: /지식 모델/ });
const typeChip = (name: RegExp) => within(screen.getByTestId('type-filter-list')).getByRole('button', { name });

/** 다른 세션이 타입(과 그 관계)을 지운 스키마로 서버 쪽을 바꾸고 60초 폴링을 앞당겨 화면에 반영한다 — fakeIntervals() 를 먼저 켜 둔다 */
async function dropType(schemas: Record<number, ReturnType<typeof createOntologySchema>>, name: string) {
  const current = schemas[1];
  const next = createOntologySchema({
    schemaVersion: current.schemaVersion + 1,
    entities: current.entities.filter((e) => e.type !== name),
    relations: current.relations.filter((r) => r.subject !== name && r.object !== name),
  });
  schemas[1] = next;
  await advance(60_000);
  await vi.waitFor(() => expect(screen.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(next.entities.length)));
}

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
    await chooseOption(user, screen.getByRole('combobox', { name: '지식 모델 선택' }), '건축물 대장');
    await waitFor(() => expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument());
    // 사용자가 온톨로지를 바꿔 닫힌 것은 「저절로 사라짐」이 아니다 — 초점은 고른 상자에 남는다(WD-1762).
    expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toHaveFocus();
  });

  it('스키마를 다시 받았을 때 열린 타입이 빠져 있으면 오류 없이 패널이 닫힌다', async () => {
    // 60초 폴링을 가짜 시계로 앞당겨 재조회를 만든다(화면을 올리기 전에 켠다)
    fakeIntervals();
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await openType(user, 'Incident');
    await dropType(schemas, 'Incident');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
  });

  // 유지 확인용 — 드릴다운 뒤의 초점은 앱 셸의 라우트 이동 처리(WD-1542)가 새 화면 제목에 둔다. 앱 셸이 있어야 해 renderPage 로 올린다.
  it('「그래프 탐색에서 보기」를 Enter 로 누르면 초점이 새 화면 제목에 있다(WD-1762)', async () => {
    const { user, location } = renderPage('/knowledge-graph/model?ontology=1', {
      permissions: ADMIN_PERMISSION_CODES,
      handlers: ontologyHandlers(),
    });
    await screen.findByTestId('schema-graph-type-list', undefined, { timeout: PAGE_LOAD_TIMEOUT });
    await openType(user, 'Incident');
    within(panel()).getByRole('button', { name: '그래프 탐색에서 보기' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    const pageTitle = () => screen.getByRole('heading', { level: 1, name: '지식그래프' });
    await waitFor(() => expect(pageTitle()).toHaveFocus());

    // 패널에 초점을 둔 채 브라우저 이동으로 떠났다가 초점 없이(body) 돌아와도, 앞서 닫힌 패널의 기록으로 「지식 모델」 탭이 초점을 가져가지 않는다.
    // 빈 곳을 눌러 초점을 body 로 — 입력이 있어야 이동 뒤의 제목 초점 처리가 끝나 초점을 되잡지 않는다.
    const dropFocus = async () => {
      await user.click(document.body);
      expect(document.body).toHaveFocus();
    };
    const go = async (move: () => void, path: string) => {
      move();
      await waitFor(() => expect(location()).toBe(path));
      await waitFor(() => expect(pageTitle()).toHaveFocus());
    };
    await dropFocus();
    await go(() => window.history.back(), '/knowledge-graph/model?ontology=1');
    // 드릴다운이 건 필터(Incident 만)는 돌아와도 남아 있다.
    await openType(user, 'Incident', 1);
    await go(() => window.history.forward(), '/knowledge-graph/explore?ontology=1');
    await dropFocus();
    await go(() => window.history.back(), '/knowledge-graph/model?ontology=1');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
  }, 30_000);

  // WD-1762: 패널이 저절로 사라지면 패널 안의 초점이 body 로 떨어지므로 「지식 모델」 탭이 받는다. 두 번째 사라짐도 같다.
  it('패널 안에 초점이 있을 때 보던 타입이 사라지면 초점이 「지식 모델」 탭에 있다(WD-1762)', async () => {
    fakeIntervals();
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await openType(user, 'Incident');
    expect(within(panel()).getByRole('heading', { name: 'Incident' })).toHaveFocus();
    await dropType(schemas, 'Incident');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    await vi.waitFor(() => expect(modelTab()).toHaveFocus());
    await openType(user, 'Building', 5);
    expect(within(panel()).getByRole('heading', { name: 'Building' })).toHaveFocus();
    await dropType(schemas, 'Building');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    await vi.waitFor(() => expect(modelTab()).toHaveFocus());
  });

  // WD-1762: 타입이 아니라 온톨로지가 통째로 지워져 다른 온톨로지로 넘어가도 패널은 저절로 닫힌 것이다.
  it('패널 안에 초점이 있을 때 보던 온톨로지가 삭제되면 초점이 「지식 모델」 탭에 있다(WD-1762)', async () => {
    fakeIntervals();
    let summaries = createOntologySummaries();
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ summaries: () => summaries }) });
    await openType(user, 'Incident');
    summaries = summaries.filter((o) => o.id !== 1);
    await advance(60_000);
    await vi.waitFor(() => expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument());
    await vi.waitFor(() => expect(modelTab()).toHaveFocus());
  });

  // 유지 확인용 — 패널 밖 컨트롤에 둔 초점은 빼앗지 않는다.
  it('패널 밖 칩에 초점이 있으면 타입이 사라져도 초점이 그대로다(WD-1762)', async () => {
    fakeIntervals();
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await openType(user, 'Incident');
    const chip = typeChip(/^Building/);
    chip.focus();
    await dropType(schemas, 'Incident');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    expect(chip).toHaveFocus();
  });

  // 유지 확인용 — 캔버스 빈 곳을 누른 것처럼 초점이 body 면 옮기지 않는다.
  it('초점이 body 에 있으면 타입이 사라져도 옮기지 않는다(WD-1762)', async () => {
    fakeIntervals();
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await openType(user, 'Incident');
    (document.activeElement as HTMLElement).blur();
    await dropType(schemas, 'Incident');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });

  // WD-1785: 마지막 타입이 삭제되면 캔버스가 빈 상태 화면으로 바뀌어 타입 목록도 함께 사라진다.
  it.each([
    ['타입 목록 항목', '「지식 모델」 탭으로 옮긴다', () => listItem('Incident')!, modelTab],
    [
      '온톨로지 선택 상자',
      '그대로 둔다',
      () => screen.getByRole('combobox', { name: '지식 모델 선택' }),
      () => screen.getByRole('combobox', { name: '지식 모델 선택' }),
    ],
  ])('%s에 초점이 있을 때 마지막 타입이 삭제되면 초점을 %s(WD-1785)', async (_where, _what, focusTarget, expected) => {
    fakeIntervals();
    const full = createOntologySchema();
    const schemas = { 1: createOntologySchema({ entities: full.entities.filter((e) => e.type === 'Incident'), relations: [] }) };
    renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await expectNodeCount('schema-graph', 1);
    const target = focusTarget();
    target.focus();
    expect(target).toHaveFocus();
    schemas[1] = createOntologySchema({ schemaVersion: schemas[1].schemaVersion + 1, entities: [], relations: [] });
    await advance(60_000);
    await vi.waitFor(() => expect(screen.queryByTestId('schema-graph')).not.toBeInTheDocument());
    await vi.waitFor(() => expect(expected()).toHaveFocus());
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

  // WD-1806: 열린 타입의 목록 항목이 펼침 상태를 알리고, 패널과 aria-controls 로 이어진다.
  const expectExpandedType = (name: string | null) =>
    expectOnlyExpanded('schema-graph-type-list', name && `${name} —`, 'type-detail-panel');

  it('열린 타입의 항목만 펼침이고 다른 타입으로 옮기거나 닫으면 함께 바뀐다(WD-1806)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    expectExpandedType(null);
    await openType(user, 'Incident');
    expectExpandedType('Incident');
    // 열린 항목을 다시 눌러도 닫히지 않는다.
    await openType(user, 'Incident');
    expect(within(panel()).getByRole('heading', { name: 'Incident' })).toBeInTheDocument();
    expectExpandedType('Incident');
    await openType(user, 'Building');
    expectExpandedType('Building');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('type-detail-panel')).not.toBeInTheDocument();
    expectExpandedType(null);
  });

  it('검색에 걸러진 동안은 펼친 항목이 없고 다시 나오면 펼침이다(WD-1806)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    const search = within(screen.getByTestId('type-filter-panel')).getByRole('textbox', { name: '타입 검색' });
    await user.type(search, 'Building');
    await waitFor(() => expect(listItem('Incident')).toBeUndefined());
    expect(panel()).toBeInTheDocument();
    expectExpandedType(null);
    await user.clear(search);
    await waitFor(() => expect(listItem('Incident')).toBeDefined());
    expectExpandedType('Incident');
  });

  it('다른 세션이 이름을 바꾸면 새 이름의 항목이 펼침이다(WD-1806)', async () => {
    fakeIntervals();
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await openType(user, 'Incident');
    const current = schemas[1];
    const rename = (name: string) => (name === 'Incident' ? 'Accident' : name);
    schemas[1] = createOntologySchema({
      schemaVersion: current.schemaVersion + 1,
      entities: current.entities.map((e) => ({ ...e, type: rename(e.type) })),
      relations: current.relations.map((r) => ({ ...r, subject: rename(r.subject), object: rename(r.object) })),
    });
    await advance(60_000);
    // 타입 개수가 그대로라 노드 수가 아니라 새 이름의 항목이 나타나기를 기다린다.
    await vi.waitFor(() => expect(listItem('Accident')).toBeDefined());
    expectExpandedType('Accident');
  });

  it('다른 세션이 열린 타입을 지우면 모두 접힘이다(WD-1806)', async () => {
    fakeIntervals();
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await openType(user, 'Incident');
    await dropType(schemas, 'Incident');
    expectExpandedType(null);
  });

  it('수정 모드로 바꾸면 펼침 속성이 사라진다(WD-1806)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await openType(user, 'Incident');
    await user.click(await screen.findByRole('button', { name: '수정 모드' }));
    expect(await screen.findByTestId('model-inspector')).toBeInTheDocument();
    const items = [...screen.getByTestId('schema-graph-type-list').querySelectorAll('[data-graph-item]')];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item).not.toHaveAttribute('aria-expanded');
      expect(item).not.toHaveAttribute('aria-controls');
    }
  });
});
