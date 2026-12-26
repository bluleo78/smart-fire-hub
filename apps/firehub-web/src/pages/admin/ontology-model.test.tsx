import { act, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { PageErrorBoundary } from '@/components/PageErrorBoundary';
import { createTypePalette } from '@/lib/ontology-colors';
import { cytoscapeFakeState } from '@/test/cytoscapeFake';
import { ONTOLOGY_FAIL, ontologyHandlers, type OntologyRecord } from '@/test/msw/ontologyHandlers';

import { createOntologySummaries } from '../../../e2e/factories/mapping.factory';
import { createEntityTypeMutation, createOntologySchema } from '../../../e2e/factories/ontology.factory';
import { advance, fakeIntervals } from '../pipeline/pipelineTest.test-helpers';
import { chooseOption, createGate, fill } from './adminShared.test-helpers';
import SchemaGraph from './components/SchemaGraph';
import { field, saveChip } from './ontologyEditorTest.test-helpers';
import { captureOntologyWrite, expectNodeCount, expectTypeFilterControls, renderOntology } from './ontologyTest.test-helpers';

const SCHEMA = createOntologySchema();
const typeList = () => screen.getByTestId('type-filter-list');
const typeButtons = () => within(typeList()).queryAllByRole('button');
const typeButton = (name: RegExp) => within(typeList()).getByRole('button', { name });

describe('온톨로지 — 지식 모델 렌더', () => {
  it('범례 6타입과 스키마 6노드가 그려지고 대체 타입 목록이 요약·관계 수를 알린다', async () => {
    renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', SCHEMA.entities.length);
    expect(typeButtons()).toHaveLength(6);
    const list = screen.getByTestId('schema-graph-type-list');
    expect(list).toHaveAttribute('aria-label', `지식 모델 타입 ${SCHEMA.entities.length}개, 관계 ${SCHEMA.relations.length}개`);
    // Incident 는 OCCURRED_AT/CAUSED_BY/RESULTED_IN/VIOLATED 4개 트리플의 주체다
    expect(list.querySelector('[data-graph-item]')).toHaveTextContent('Incident — 관계 4개');
  });

  it('자기 자신을 잇는 관계는 대체 목록에서 한 번만 센다 (WD-1998)', async () => {
    const schema = createOntologySchema({
      relations: [
        { id: 1, subject: 'Incident', relation: 'RELATED_TO', object: 'Incident', description: '연관 사건', subjectTypeId: 1, objectTypeId: 1 },
        { id: 2, subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: '사건이 발생한 장소', subjectTypeId: 1, objectTypeId: 2 },
      ],
    });
    renderOntology('model', { handlers: ontologyHandlers({ schemas: { 1: schema } }) });
    await expectNodeCount('schema-graph', 6);
    const list = screen.getByTestId('schema-graph-type-list');
    expect(list).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 2개');
    const labels = [...list.querySelectorAll('[data-graph-item]')].map((el) => el.textContent);
    expect(labels).toContain('Incident — 관계 2개');
    expect(labels).toContain('Building — 관계 1개');
    expect(labels).toContain('Cause — 관계 0개');
  });

  it('스키마 탭에서도 타입 필터를 끄면 캔버스·대체 목록에서 그 타입이 사라지고 다시 켜면 복구된다(#411)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    const list = screen.getByTestId('schema-graph-type-list');
    // Building 은 OCCURRED_AT·HAS_EQUIPMENT 2개 트리플의 끝점 — 꺼지면 노드 6→5, 관계 6→4
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 5);
    expect(list).toHaveAttribute('aria-label', '지식 모델 타입 5개, 관계 4개');
    expect([...list.querySelectorAll('[data-graph-item]')].some((el) => el.textContent?.includes('Building'))).toBe(false);
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 6);
    expect(list).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');
  });

  it('빈 초안 온톨로지로 전환하면 타입 필터 패널에 이전 온톨로지의 타입이 남지 않는다(#407)', async () => {
    const { user } = renderOntology('model', {
      handlers: ontologyHandlers({
        schemas: { 1: createOntologySchema(), 2: createOntologySchema({ domain: '테스트', entities: [], relations: [] }) },
      }),
    });
    await waitFor(() => expect(typeButtons()).toHaveLength(6));
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(typeButtons()).toHaveLength(0));
    expect(within(typeList()).queryByText('Incident')).not.toBeInTheDocument();
  });

  it('타입 필터가 부분 선택된 상태에서 새 타입을 추가해도 그 타입은 자동으로 숨겨지지 않는다(#412)', async () => {
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema() };
    const created = http.post('/api/v1/ontology/1/entity-types', () => {
      // 서버가 새 타입을 가진 스키마를 돌려주도록 저장소를 갱신한다 — 응답 뒤 재조회가 새 타입을 본다
      schemas[1] = createOntologySchema({
        schemaVersion: 2,
        entities: [...SCHEMA.entities, { id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }],
      });
      return HttpResponse.json(createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }));
    });
    const { user } = renderOntology('model', { handlers: [created, ...ontologyHandlers({ schemas })] });
    await waitFor(() => expect(typeButtons()).toHaveLength(6));
    // Damage 를 꺼서 부분 선택 상태를 만든다(빈 Set 이 아니게)
    await user.click(typeButton(/^Damage/));
    expect(typeButton(/^Damage/)).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await user.click(await screen.findByRole('button', { name: '타입 추가' }));
    await user.type(await screen.findByLabelText(/타입 이름/), 'Sensor');
    await user.click(screen.getByRole('button', { name: '타입 만들기' }));
    expect(await screen.findByTestId('outline-entity-7')).toBeInTheDocument();
    // 수정 모드를 종료해 필터 패널로 돌아온다
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await waitFor(() => expect(typeButton(/^Sensor/)).toHaveAttribute('aria-pressed', 'true'));
    expect(typeButton(/^Damage/)).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('온톨로지 — 지식 모델 타입 0개 선택 안내(WD-1641)', () => {
  /** 타입 칩을 하나씩 눌러 모두 끈다 — 매 클릭 뒤 눌림 해제를 확인해 다음 클릭이 갱신된 화면을 누르게 한다 */
  async function turnAllChipsOff(user: ReturnType<typeof renderOntology>['user']) {
    for (const chip of typeButtons()) {
      await user.click(chip);
      expect(chip).toHaveAttribute('aria-pressed', 'false');
    }
  }

  it('칩을 모두 끄면 「선택한 타입이 없습니다.」와 「타입 필터 초기화」가 보이고, 누르면 타입이 돌아온다 (WD-1641)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    expect(screen.queryByTestId('schema-graph-no-types')).not.toBeInTheDocument();
    await turnAllChipsOff(user);

    // DelayedStatus 는 낭독 지연 뒤 문구 노드를 갈아 끼운다 — find 로 잡은 노드는 단언 전에 떨어질 수 있어 단언까지 함께 기다린다
    await waitFor(() => expect(screen.getByText('선택한 타입이 없습니다.')).toBeInTheDocument());
    for (const chip of typeButtons()) expect(chip).toHaveAttribute('aria-pressed', 'false');
    await expectNodeCount('schema-graph', 0);

    await user.click(within(screen.getByTestId('schema-graph-no-types')).getByRole('button', { name: '타입 필터 초기화' }));
    for (const chip of typeButtons()) expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('선택한 타입이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schema-graph-no-types')).not.toBeInTheDocument();
    await expectNodeCount('schema-graph', 6);
  });

  it('「타입 필터 초기화」를 누르면 안내가 사라져도 초점이 타입 검색 입력으로 간다 (WD-1641)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await turnAllChipsOff(user);
    await user.click(await screen.findByRole('button', { name: '타입 필터 초기화' }));
    expect(screen.queryByTestId('schema-graph-no-types')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '타입 검색' })).toHaveFocus();
  });

  it('필터 패널을 접은 채 초기화하면 초점이 body 로 떨어지지 않고 「지식 모델」 탭으로 간다 (WD-1641)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await turnAllChipsOff(user);
    await user.click(screen.getByRole('button', { name: '타입 필터 접기' }));
    await user.click(await screen.findByRole('button', { name: '타입 필터 초기화' }));
    expect(screen.queryByTestId('schema-graph-no-types')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '지식 모델' })).toHaveFocus();
  });

  it('수정 모드(필터 패널이 없음)에서 초기화해도 초점이 「지식 모델」 탭으로 간다 (WD-1641)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await turnAllChipsOff(user);
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await user.click(await screen.findByRole('button', { name: '타입 필터 초기화' }));
    expect(screen.queryByTestId('schema-graph-no-types')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '지식 모델' })).toHaveFocus();
  });

  it('칩이 일부만 꺼진 상태에서는 0개 안내를 띄우지 않는다 (WD-1641)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 5);
    expect(screen.queryByTestId('schema-graph-no-types')).not.toBeInTheDocument();
    expect(screen.queryByText('선택한 타입이 없습니다.')).not.toBeInTheDocument();
  });

  it('켜 둔 타입이 하나뿐인데 그 타입이 삭제돼 보이는 타입이 0개가 되면 빈 캔버스 대신 안내를 띄운다 (WD-1641)', async () => {
    // 필터 {Building} → 수정 모드에서 Building 삭제 → 사라진 이름이 Set 에서 빠져 0개 선택이 된다(#412 동기화, WD-1641)
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema() };
    const removed = http.delete('/api/v1/ontology/1/entity-types/2', () => {
      schemas[1] = createOntologySchema({
        schemaVersion: 2,
        entities: SCHEMA.entities.filter((e) => e.type !== 'Building'),
        relations: SCHEMA.relations.filter((r) => r.subject !== 'Building' && r.object !== 'Building'),
      });
      return HttpResponse.json({ schemaVersion: 2, deletedRelationIds: [1, 4] });
    });
    const { user } = renderOntology('model', { handlers: [removed, ...ontologyHandlers({ schemas })] });
    await expectNodeCount('schema-graph', 6);
    await turnAllChipsOff(user);
    await user.click(typeButton(/^Building/));
    expect(typeButton(/^Building/)).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await user.click(await screen.findByTestId('outline-entity-2'));
    await user.click(await screen.findByTestId('entity-delete-trigger'));
    await user.click(screen.getByTestId('entity-delete-confirm'));
    await waitFor(() => expect(screen.queryByTestId('outline-entity-2')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '수정 모드' }));

    // 스키마에는 타입이 5개 남아 있으나 필터가 가리키는 타입은 없다 — 캔버스가 말없이 비지 않고 안내와 초기화 수단이 보인다
    await expectNodeCount('schema-graph', 0);
    await waitFor(() => expect(screen.getByText('선택한 타입이 없습니다.')).toBeInTheDocument());
    await user.click(within(screen.getByTestId('schema-graph-no-types')).getByRole('button', { name: '타입 필터 초기화' }));
    await expectNodeCount('schema-graph', 5);
    expect(screen.queryByTestId('schema-graph-no-types')).not.toBeInTheDocument();
  });

  it('꺼 둔 타입이 삭제돼 남은 타입이 모두 켜져 있으면 필터가 전체로 돌아가 「전체」 버튼이 사라진다 (WD-1641)', async () => {
    // Building 만 끈 부분 선택 → Building 삭제 → 사라진 이름을 빼면 남은 5개가 모두 켜진 것이므로 null(전체)로 정규화된다
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema() };
    const removed = http.delete('/api/v1/ontology/1/entity-types/2', () => {
      schemas[1] = createOntologySchema({
        schemaVersion: 2,
        entities: SCHEMA.entities.filter((e) => e.type !== 'Building'),
        relations: SCHEMA.relations.filter((r) => r.subject !== 'Building' && r.object !== 'Building'),
      });
      return HttpResponse.json({ schemaVersion: 2, deletedRelationIds: [1, 4] });
    });
    const { user } = renderOntology('model', { handlers: [removed, ...ontologyHandlers({ schemas })] });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    const panel = screen.getByTestId('type-filter-panel');
    expect(within(panel).getByRole('button', { name: '전체' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await user.click(await screen.findByTestId('outline-entity-2'));
    await user.click(await screen.findByTestId('entity-delete-trigger'));
    await user.click(screen.getByTestId('entity-delete-confirm'));
    await waitFor(() => expect(screen.queryByTestId('outline-entity-2')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '수정 모드' }));

    await expectNodeCount('schema-graph', 5);
    const panelAfter = screen.getByTestId('type-filter-panel');
    expect(within(panelAfter).queryByRole('button', { name: '전체' })).not.toBeInTheDocument();
  });

  it('스키마를 다시 불러오는 동안 목록이 잠깐 비어도 부분 선택이 전체로 풀리지 않는다 (WD-1641 리뷰 후속)', async () => {
    // Building 만 끈 부분 선택 → 스키마 캐시를 초기화해 다시 불러옴(그사이 selectedSchema 없음) → 같은 목록.
    // 로딩 중 [] 를 이전 목록으로 삼으면 돌아온 6개가 모두 「새 타입」으로 보여 Building 이 다시 켜졌다.
    // 다시 불러오는 응답을 문으로 잡아 둬, 스키마가 없는 렌더가 실제로 그려지게 한다(바로 응답하면 한 번에 묶여 안 보인다)
    let hold: Promise<void> = Promise.resolve();
    const held = http.get('/api/v1/ontology/1', async () => {
      await hold;
      return HttpResponse.json(SCHEMA);
    });
    const { user, queryClient } = renderOntology('model', { handlers: [held, ...ontologyHandlers()] });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 5);

    const gate = createGate();
    hold = gate.promise;
    act(() => void queryClient.resetQueries({ queryKey: ['ontology', 1] }));
    await waitFor(() => expect(screen.queryByTestId('schema-graph')).not.toBeInTheDocument());
    await act(async () => gate.release());
    await expectNodeCount('schema-graph', 5);
    expect(typeButton(/^Building/)).toHaveAttribute('aria-pressed', 'false');
    expect(within(screen.getByTestId('type-filter-panel')).getByRole('button', { name: '전체' })).toBeInTheDocument();
  });

  it('부분 선택 중 스키마 타입이 모두 사라지면 걸 필터가 없으니 좁은 화면 필터 배너도 사라진다 (WD-1641 리뷰 후속)', async () => {
    // Building 만 끈 부분 선택 → 다른 세션이 타입을 모두 지움 → 옛 이름만 남은 Set 이 필터로 남지 않고 전체(null)로 돌아간다
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema() };
    const { user, queryClient } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    expect(screen.getByTestId('active-type-filter-chip')).toBeInTheDocument();

    schemas[1] = createOntologySchema({ schemaVersion: 2, entities: [], relations: [] });
    await act(() => queryClient.invalidateQueries({ queryKey: ['ontology', 1] }));
    expect(await screen.findByText('아직 엔티티 타입이 없습니다')).toBeInTheDocument();
    expect(screen.queryByTestId('active-type-filter-chip')).not.toBeInTheDocument();
  });

  it('스키마 타입이 0개면 0개 안내를 띄우지 않는다 (WD-1641)', async () => {
    renderOntology('model', {
      handlers: ontologyHandlers({
        schemas: { 1: createOntologySchema({ entities: [], relations: [] }), 2: createOntologySchema() },
      }),
    });
    // 타입이 없는 스키마는 캔버스 대신 빈 상태 CTA 를 그린다 — 그 화면이 뜬 뒤에도 0개 안내는 없어야 한다
    expect(await screen.findByText('아직 엔티티 타입이 없습니다')).toBeInTheDocument();
    expect(screen.queryByTestId('schema-graph-no-types')).not.toBeInTheDocument();
    expect(screen.queryByText('선택한 타입이 없습니다.')).not.toBeInTheDocument();
  });
});

describe('온톨로지 — 이름 바꾼 타입의 필터 이어받기(WD-1653)', () => {
  /**
   * 수정 모드로 들어가 Building(id 2)의 타입 이름을 바꾸고 저장 칩이 「저장됨」이 되길 기다린 뒤 수정 모드를 나온다.
   * 필터 패널은 수정 모드에서 사라지므로, 칩 상태는 나온 뒤에 본다.
   */
  async function renameBuilding(
    user: ReturnType<typeof renderOntology>['user'],
    to: string,
    schemas: Record<number, ReturnType<typeof createOntologySchema>>,
  ) {
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await user.click(await screen.findByTestId('outline-entity-2'));
    await screen.findByTestId('entity-inspector');
    await fill(user, field('타입 이름'), to);
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.getByTestId('outline-entity-2')).toHaveTextContent(to);
    // 서버처럼 이후의 스키마 조회도 새 이름을 돌려준다 — 수정 모드를 나오면 다시 받을 수 있다(WD-1700)
    const rename = (t: string) => (t === 'Building' ? to : t);
    schemas[1] = createOntologySchema({
      entities: SCHEMA.entities.map((e) => ({ ...e, type: rename(e.type) })),
      relations: SCHEMA.relations.map((r) => ({ ...r, subject: rename(r.subject), object: rename(r.object) })),
    });
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
  }

  /** Building(id 2) 이름 변경 PATCH 를 받아 주는 핸들러 */
  const renameHandler = (to: string) =>
    captureOntologyWrite('patch', '/api/v1/ontology/1/entity-types/2', {
      body: createEntityTypeMutation({ id: 2, type: to, description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [] }),
    }).handler;

  it('부분 선택에서 꺼 둔 타입 이름을 바꾸면 새 이름도 꺼진 채 남는다 (WD-1653)', async () => {
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: [renameHandler('Bldg'), ...ontologyHandlers({ schemas })] });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 5);

    await renameBuilding(user, 'Bldg', schemas);

    // 이름만 바뀐 같은 타입이다 — 꺼 둔 채로 이어받아 다시 보이지 않는다
    expect(typeButton(/^Bldg/)).toHaveAttribute('aria-pressed', 'false');
    expect(within(screen.getByTestId('type-filter-panel')).getByRole('button', { name: '전체' })).toBeInTheDocument();
    await expectNodeCount('schema-graph', 5);
  });

  it('한 번의 갱신에 삭제와 그 이름으로의 이름 변경이 함께 와도 꺼 둔 타입이 켜지지 않는다 (WD-1653)', async () => {
    // Building(id 2)만 끈 부분 선택 → 다른 세션에서 Cause(id 3)를 지우고 Building 을 「Cause」로 바꿔, 다시 받은 스키마
    // 한 번에 두 변화가 함께 온다. 이름으로만 보면 켜져 있던 「Cause」 이름을 물려받아 꺼 둔 Building 이 켜진다.
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema() };
    const { user, queryClient } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 5);

    schemas[1] = createOntologySchema({
      schemaVersion: 2,
      entities: SCHEMA.entities
        .filter((e) => e.type !== 'Cause')
        .map((e) => (e.type === 'Building' ? { ...e, type: 'Cause' } : e)),
      relations: SCHEMA.relations.filter((r) => ![r.subject, r.object].some((t) => t === 'Cause' || t === 'Building')),
    });
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(typeButtons()).toHaveLength(5));

    // 「Cause」라는 이름은 이제 꺼 둔 Building(id 2)의 것이라 꺼진 채다 — 필터가 전체로 풀리지 않는다
    expect(typeButton(/^Cause/)).toHaveAttribute('aria-pressed', 'false');
    expect(within(screen.getByTestId('type-filter-panel')).getByRole('button', { name: '전체' })).toBeInTheDocument();
  });

  it('0개 선택 중 타입 이름을 바꿔도 0개 선택이 유지된다 (WD-1653)', async () => {
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: [renameHandler('Bldg'), ...ontologyHandlers({ schemas })] });
    await expectNodeCount('schema-graph', 6);
    for (const chip of typeButtons()) {
      await user.click(chip);
      expect(chip).toHaveAttribute('aria-pressed', 'false');
    }
    expect(await screen.findByTestId('schema-graph-no-types')).toBeInTheDocument();

    await renameBuilding(user, 'Bldg', schemas);

    expect(await screen.findByTestId('schema-graph-no-types')).toBeInTheDocument();
    expect(typeButton(/^Bldg/)).toHaveAttribute('aria-pressed', 'false');
    await expectNodeCount('schema-graph', 0);
  });

  it('온톨로지를 바꾸면 id 가 달라도 같은 이름 타입의 꺼짐을 이어받는다 (WD-1653 리뷰 후속)', async () => {
    // 실제 DB 는 온톨로지마다 엔티티 id 가 다르다 — id 로만 이어받으면 다른 온톨로지의 같은 이름 타입을 「새 타입」으로 보아
    // 필터가 전체로 풀린다. id 로 못 찾으면 사라진 같은 이름 타입의 켜짐/꺼짐을 물려받아야 한다.
    const other = createOntologySchema({ entities: SCHEMA.entities.map((e) => ({ ...e, id: (e.id ?? 0) + 100 })) });
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas: { 1: createOntologySchema(), 2: other } }) });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 5);

    await chooseOption(user, screen.getByRole('combobox', { name: '지식 모델 선택' }), '건축물 대장');
    await waitFor(() => expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toHaveTextContent('건축물 대장'));

    await expectNodeCount('schema-graph', 5);
    expect(typeButton(/^Building/)).toHaveAttribute('aria-pressed', 'false');
  });

  it('같은 온톨로지에서 꺼 둔 타입을 지우고 같은 이름으로 다시 만들면 새 타입이라 켜진다 (WD-1653 리뷰 후속)', async () => {
    // 이름 이어받기는 온톨로지 전환(겹치는 id 없음)에만 쓴다 — 같은 온톨로지에서 새 id 로 온 타입은 새 타입이다.
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema() };
    const { user, queryClient } = renderOntology('model', { handlers: ontologyHandlers({ schemas }) });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Building/));
    await expectNodeCount('schema-graph', 5);

    schemas[1] = createOntologySchema({
      schemaVersion: 2,
      entities: SCHEMA.entities.map((e) => (e.type === 'Building' ? { ...e, id: 50 } : e)),
    });
    await act(() => queryClient.invalidateQueries());

    await waitFor(() => expect(typeButton(/^Building/)).toHaveAttribute('aria-pressed', 'true'));
    await expectNodeCount('schema-graph', 6);
  });

  it('켜 둔 타입 이름을 바꾸면 켜진 채 남는다 (WD-1653)', async () => {
    const schemas = { 1: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: [renameHandler('Bldg'), ...ontologyHandlers({ schemas })] });
    await expectNodeCount('schema-graph', 6);
    await user.click(typeButton(/^Cause/));
    expect(typeButton(/^Cause/)).toHaveAttribute('aria-pressed', 'false');

    await renameBuilding(user, 'Bldg', schemas);

    expect(typeButton(/^Bldg/)).toHaveAttribute('aria-pressed', 'true');
    expect(typeButton(/^Cause/)).toHaveAttribute('aria-pressed', 'false');
    await expectNodeCount('schema-graph', 5);
  });
});

describe('온톨로지 — 지식 모델 타입 필터 결과 안내(WD-1660)', () => {
  /** 필터 결과 안내 영역 — sr-only 래퍼 안의 status */
  const filterStatus = () => screen.getByTestId('schema-graph-filter-status');

  it('처음 열 때는 안내하지 않는다', async () => {
    renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    expect(within(filterStatus()).queryByRole('status')).toBeNull();
  });

  it('칩을 끄면 남은 타입·관계 수를 status 로 한 번 안내하고, 다시 켜면 전체 수를 다시 안내한다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);

    // Damage 는 RESULTED_IN 1개 트리플의 끝점 — 꺼지면 타입 6→5, 관계 6→5
    await user.click(typeButton(/^Damage/));
    const off = await screen.findByText('타입 필터 적용 — 지식 모델 타입 5개, 관계 5개');
    const offRegion = off.closest('[role="status"]');
    expect(offRegion).toHaveAttribute('aria-live', 'polite');
    expect(filterStatus()).toContainElement(offRegion as HTMLElement);
    // 한 번만 안내한다 — 같은 문구가 영역 안에 중복되지 않는다
    expect(screen.getAllByText('타입 필터 적용 — 지식 모델 타입 5개, 관계 5개')).toHaveLength(1);

    await user.click(typeButton(/^Damage/));
    const on = await screen.findByText('타입 필터 적용 — 지식 모델 타입 6개, 관계 6개');
    expect(on.closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByText('타입 필터 적용 — 지식 모델 타입 5개, 관계 5개')).not.toBeInTheDocument();
  });

  it('칩을 모두 끄면 이 영역은 비우고(0개 안내는 「선택한 타입이 없습니다.」 오버레이가 맡는다), 「타입 필터 초기화」를 누르면 전체 수를 안내한다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    for (const chip of typeButtons()) {
      await user.click(chip);
      expect(chip).toHaveAttribute('aria-pressed', 'false');
    }
    await screen.findByTestId('schema-graph-no-types');
    // 겹치는 polite 안내를 내지 않는다 — 필터 결과 영역은 비고, 낡은 개수(1개 등)도 남지 않는다
    expect(filterStatus()).toBeEmptyDOMElement();
    expect(screen.queryByText(/타입 필터 적용 — 지식 모델 타입 0개/)).not.toBeInTheDocument();

    await user.click(within(screen.getByTestId('schema-graph-no-types')).getByRole('button', { name: '타입 필터 초기화' }));
    const reset = await screen.findByText('타입 필터 적용 — 지식 모델 타입 6개, 관계 6개');
    expect(filterStatus()).toContainElement(reset);
  });
});

describe('지식 모델 SchemaGraph — 검색 결과 안내·요약(WD-1697)', () => {
  // 검색어는 OntologyPage 가 내려 주는 props 라(타입 검색은 패널·아웃라인의 입력), 여기서는 SchemaGraph 를 직접 그려
  // rerender 로 검색어 변화를 흉내 낸다. 칩 필터 안내(WD-1660)와 같은 status 영역·같은 문구 형식을 쓰는지 본다.
  const palette = createTypePalette(SCHEMA.entities.map((e) => e.type));
  // onTypeClick 을 넘겨야 GraphKeyboardList 가 항목을 버튼([data-graph-item])으로 그린다 — 실제 화면(읽기 모드
  // 드릴다운)이 그렇다. 안 넘기면 정적 li 로 그려져 그 셀렉터로는 항목 수를 셀 수 없다(WD-1701).
  const graph = (props: { typeSearch?: string; relationSearch?: string; activeTypes?: Set<string> | null } = {}) => (
    <SchemaGraph schema={SCHEMA} palette={palette} onTypeClick={() => {}} {...props} />
  );
  const filterStatus = () => screen.getByTestId('schema-graph-filter-status');
  /** sr-only 요약 — GraphKeyboardList 의 그룹 이름 */
  const summary = () => screen.getByTestId('schema-graph-type-list');
  /** 대체 목록 항목 — 요약 개수와 실제 항목 수를 함께 세는 검증용(WD-1701, 두 시험이 공용으로 쓴다) */
  const items = () => summary().querySelectorAll('[data-graph-item]');

  it('처음 그릴 때는 검색어가 있어도 낭독하지 않고, 요약은 검색 반영 개수다', () => {
    render(graph({ typeSearch: 'Inc' }));
    expect(within(filterStatus()).queryByRole('status')).toBeNull();
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 1개, 관계 6개');
  });

  it('타입 검색이 바뀌면 남은 타입 수를 한 번 낭독하고(관계 수는 그대로), 지우면 전체 수를 다시 낭독한다', async () => {
    const { rerender } = render(graph());
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');

    rerender(graph({ typeSearch: 'Inc' }));
    const hit = await screen.findByText('타입 검색 — 지식 모델 타입 1개, 관계 6개');
    expect(hit.closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
    expect(filterStatus()).toContainElement(hit);
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 1개, 관계 6개');

    rerender(graph({ typeSearch: '' }));
    await screen.findByText('타입 검색 — 지식 모델 타입 6개, 관계 6개');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');
  });

  it('검색 결과가 0건이면 부분 결과 문구를 내지 않는다(0건 안내와 겹치지 않게)', async () => {
    const { rerender } = render(graph({ typeSearch: 'Inc' }));
    rerender(graph({ typeSearch: 'zzz' }));
    // 지연 낭독 노드가 들어올 시간을 준 뒤에도 영역이 비어 있다
    await new Promise((r) => setTimeout(r, 150));
    expect(filterStatus()).toBeEmptyDOMElement();
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 0개, 관계 6개');

    rerender(graph({ relationSearch: 'nothing-matches' }));
    await new Promise((r) => setTimeout(r, 150));
    expect(filterStatus()).toBeEmptyDOMElement();
  });

  it('관계 검색이 바뀌면 「관계 검색 — …」 으로 남은 관계 수를 낭독한다(트리플 문자열 소문자 부분일치)', async () => {
    const { rerender } = render(graph());
    rerender(graph({ relationSearch: '→ caused' }));
    await screen.findByText('관계 검색 — 지식 모델 타입 6개, 관계 1개');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 1개');
  });

  it('칩을 하나 끈 상태에서 검색하면 개수가 두 조건의 교집합이다', async () => {
    const withoutDamage = new Set(SCHEMA.entities.map((e) => e.type).filter((t) => t !== 'Damage'));
    const { rerender } = render(graph({ activeTypes: withoutDamage }));
    // 'e' 를 품은 타입: Incident·Cause·Damage(꺼짐)·Equipment·Regulation → 4개. 관계는 Damage 끝점 하나가 빠져 5개
    rerender(graph({ activeTypes: withoutDamage, typeSearch: 'E' }));
    await screen.findByText('타입 검색 — 지식 모델 타입 4개, 관계 5개');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 4개, 관계 5개');

    // Equipment 가 들어간 트리플 2개 중 Damage 와 무관하므로 둘 다 남는다
    rerender(graph({ activeTypes: withoutDamage, typeSearch: 'E', relationSearch: 'equipment' }));
    await screen.findByText('관계 검색 — 지식 모델 타입 4개, 관계 2개');
  });

  it('칩과 검색이 한 렌더에서 함께 바뀌면 칩 접두사를 쓴다', async () => {
    const withoutDamage = new Set(SCHEMA.entities.map((e) => e.type).filter((t) => t !== 'Damage'));
    const { rerender } = render(graph());
    rerender(graph({ activeTypes: withoutDamage, typeSearch: 'E' }));
    await screen.findByText('타입 필터 적용 — 지식 모델 타입 4개, 관계 5개');
  });

  it('공백만 더한 입력은 새로 낭독하지 않고, 같은 검색어를 지웠다 다시 치면 다시 낭독한다', async () => {
    const { rerender } = render(graph());
    rerender(graph({ typeSearch: 'Inc' }));
    // 지연 뒤 낭독 노드(announceKey 를 key 로 쓰는 노드)로 바뀔 때까지 기다린다
    await waitFor(() => expect(screen.getByText('타입 검색 — 지식 모델 타입 1개, 관계 6개')).not.toHaveAttribute('aria-hidden'));
    const first = screen.getByText('타입 검색 — 지식 모델 타입 1개, 관계 6개');

    rerender(graph({ typeSearch: '  Inc ' }));
    await new Promise((r) => setTimeout(r, 150));
    // seq 가 그대로라 같은 노드가 남는다 — 새 노드가 들어오지 않으니 다시 낭독되지 않는다
    expect(screen.getByText('타입 검색 — 지식 모델 타입 1개, 관계 6개')).toBe(first);

    // 대소문자만 바꿔 결과가 같으면 다시 낭독하지 않는다(리뷰 Minor 1)
    rerender(graph({ typeSearch: 'inc' }));
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getByText('타입 검색 — 지식 모델 타입 1개, 관계 6개')).toBe(first);

    rerender(graph({ typeSearch: '' }));
    await screen.findByText('타입 검색 — 지식 모델 타입 6개, 관계 6개');
    rerender(graph({ typeSearch: 'Inc' }));
    await waitFor(() => {
      const again = screen.getByText('타입 검색 — 지식 모델 타입 1개, 관계 6개');
      expect(again).not.toBe(first);
      expect(again).not.toHaveAttribute('aria-hidden');
    });
  });

  it('검색어를 가진 채 첫 렌더여도 개수와 항목 수가 같다 — 0건이면 빈 안내까지 보인다(WD-1701)', () => {
    // 이슈 원상: 검색어가 이미 걸린 첫 렌더에서 라벨(1개)과 실제 항목(8개)이 어긋났다
    const { unmount } = render(graph({ typeSearch: 'Inc' }));
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 1개, 관계 6개');
    expect(items()).toHaveLength(1);
    expect(items()[0]).toHaveTextContent('Incident');
    unmount();

    render(graph({ typeSearch: 'zzz' }));
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 0개, 관계 6개');
    expect(items()).toHaveLength(0);
    // 0건이면 목록 자리에 빈 안내가 보인다(브리프 Review Focus 1)
    expect(screen.getByText('표시할 항목이 없습니다.')).toBeInTheDocument();
  });

  it('요약 개수와 실제 항목 수가 같다 — 검색어가 있으면 목록도 함께 줄고(0건이면 비어 있고), 지우면 돌아온다(WD-1701)', () => {
    const { rerender } = render(graph());
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');
    expect(items()).toHaveLength(6);

    rerender(graph({ typeSearch: 'Inc' }));
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 1개, 관계 6개');
    expect(items()).toHaveLength(1);
    expect(items()[0]).toHaveTextContent('Incident');

    rerender(graph({ typeSearch: 'zzz' }));
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 0개, 관계 6개');
    expect(items()).toHaveLength(0);

    // 칩 교집합 — 칩으로 끈 타입은 검색이래도 목록에 없다
    const withoutDamage = new Set(SCHEMA.entities.map((e) => e.type).filter((t) => t !== 'Damage'));
    rerender(graph({ activeTypes: withoutDamage, typeSearch: 'E' }));
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 4개, 관계 5개');
    expect(items()).toHaveLength(4);
    expect([...items()].some((el) => el.textContent?.includes('Damage'))).toBe(false);

    // 관계 검색은 타입 목록을 줄이지 않는다(칩 ∩ 타입 검색 4개는 그대로) — 요약 라벨의 타입 개수도 그대로여야 한다
    rerender(graph({ activeTypes: withoutDamage, typeSearch: 'E', relationSearch: '→ caused' }));
    expect(items()).toHaveLength(4);
    expect(summary().getAttribute('aria-label')).toContain('타입 4개');

    rerender(graph());
    expect(items()).toHaveLength(6);
  });
});

describe('온톨로지 — 지식 모델 타입·관계 검색 결과 안내(WD-1697)', () => {
  // 화면 전체 시험 — 패널(읽기)·아웃라인(편집)의 검색 입력이 OntologyPage 를 거쳐 SchemaGraph 의
  // 낭독(status)·sr-only 요약에 닿는지, 입력이 사라질 때 낡은 검색어가 남지 않는지 본다.
  const filterStatus = () => screen.getByTestId('schema-graph-filter-status');
  const summary = () => screen.getByTestId('schema-graph-type-list');
  const panelSearch = () => within(screen.getByTestId('type-filter-panel')).getByLabelText('타입 검색');
  const outlineTypeSearch = () => screen.getByRole('textbox', { name: '타입 검색' });
  const outlineRelationSearch = () => screen.getByRole('textbox', { name: '관계 검색' });

  it('처음 열 때는 검색 안내를 낭독하지 않는다', async () => {
    renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await new Promise((r) => setTimeout(r, 150));
    expect(filterStatus()).toBeEmptyDOMElement();
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');
  });

  it('읽기 모드 「타입 검색」에 치면 남은 타입 수를 낭독하고 요약도 줄며, 지우면 전체 수를 다시 낭독한다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await user.type(panelSearch(), 'Inc');
    const hit = await screen.findByText('타입 검색 — 지식 모델 타입 1개, 관계 6개');
    expect(filterStatus()).toContainElement(hit);
    expect(hit.closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 1개, 관계 6개');

    await user.clear(panelSearch());
    await screen.findByText('타입 검색 — 지식 모델 타입 6개, 관계 6개');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');
  });

  it('0건 검색이면 부분 결과 문구 없이 기존 0건 안내만 낸다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await user.type(panelSearch(), 'ZZZZ');
    const panelStatus = await within(screen.getByTestId('type-filter-panel')).findByRole('status');
    expect(panelStatus).toHaveTextContent("'ZZZZ'에 대한 결과가 없습니다.");
    await new Promise((r) => setTimeout(r, 150));
    expect(filterStatus()).toBeEmptyDOMElement();
    expect(screen.queryByText(/타입 검색 — 지식 모델/)).not.toBeInTheDocument();
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 0개, 관계 6개');
  });

  it('검색어를 친 채 수정 모드로 바꿔 패널이 사라지면 요약이 전체 개수로 돌아간다(낡은 검색어 없음)', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await user.type(panelSearch(), 'Inc');
    await screen.findByText('타입 검색 — 지식 모델 타입 1개, 관계 6개');
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await waitFor(() => expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument());
    // 아웃라인의 타입 검색은 비어 있다 — 캔버스 요약도 그와 같아야 한다
    expect(outlineTypeSearch()).toHaveValue('');
    await waitFor(() => expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개'));
  });

  it('수정 모드 아웃라인의 「타입 검색」·「관계 검색」도 각각 안내하고, 읽기 모드로 돌아가면 검색어가 남지 않는다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await user.click(screen.getByRole('button', { name: '수정 모드' }));

    await user.type(await screen.findByRole('textbox', { name: '타입 검색' }), 'Inc');
    await screen.findByText('타입 검색 — 지식 모델 타입 1개, 관계 6개');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 1개, 관계 6개');

    await user.type(outlineRelationSearch(), '→ caused');
    await screen.findByText('관계 검색 — 지식 모델 타입 1개, 관계 1개');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 1개, 관계 1개');

    // 수정 모드를 끄면 아웃라인이 사라진다 — 두 검색어 모두 비워져 전체 개수로 돌아간다
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await waitFor(() => expect(screen.getByTestId('type-filter-panel')).toBeInTheDocument());
    expect(panelSearch()).toHaveValue('');
    await waitFor(() => expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개'));
  });

  it('그래프 탐색 탭에 다녀와도 캔버스 요약이 패널에 남은 검색어와 어긋나지 않는다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await expectNodeCount('schema-graph', 6);
    await user.type(panelSearch(), 'Inc');
    await screen.findByText('타입 검색 — 지식 모델 타입 1개, 관계 6개');
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await screen.findByTestId('instance-graph');
    // 그래프 탐색 탭에서 검색어를 바꿔도(지식 모델 캔버스는 없다) 돌아오면 패널의 현재 값이 반영된다
    await user.clear(panelSearch());
    await user.type(panelSearch(), 'Bui');
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    // 검색은 캔버스 노드를 거르지 않는다(낭독·요약만) — 캔버스가 다시 그려질 때까지 기다린다
    await expectNodeCount('schema-graph', 6);
    expect(panelSearch()).toHaveValue('Bui');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 1개, 관계 6개');
  });

  it('목록 재조회 실패로 패널·캔버스가 사라졌다 회복돼도 낡은 검색어가 남지 않고 소음 낭독이 없다', async () => {
    let failing = false;
    // 생성 성공 응답의 id 는 지금 선택된 온톨로지와 같게 둬 온톨로지 전환이 끼지 않게 한다(WD-915 시험과 같은 계기)
    const create = http.post('/api/v1/ontologies', () => HttpResponse.json(1, { status: 201 }));
    const { user } = renderOntology('model', {
      handlers: [create, ...ontologyHandlers({ summaries: () => (failing ? ONTOLOGY_FAIL : createOntologySummaries()) })],
    });
    await expectNodeCount('schema-graph', 6);
    await user.type(panelSearch(), 'Inc');
    await screen.findByText('타입 검색 — 지식 모델 타입 1개, 관계 6개');
    failing = true;
    await user.click(screen.getByRole('button', { name: '새 지식 모델' }));
    const dialog = await screen.findByTestId('ontology-create-dialog');
    await user.type(within(dialog).getByLabelText(/도메인/), '새도메인');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await screen.findByText('지식 모델 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await expectNodeCount('schema-graph', 6);
    // 회복된 패널의 검색은 비어 있다 — 캔버스도 검색 없는 전체 개수로 그려지고, 사라진 'Inc' 가 남았다가
    // 지워지며 생기는 「타입 검색 — …」 소음 낭독도 없어야 한다
    expect(panelSearch()).toHaveValue('');
    expect(summary()).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');
    await new Promise((r) => setTimeout(r, 150));
    expect(filterStatus()).toBeEmptyDOMElement();
  });
});

describe('온톨로지 — 지식 모델 탭 목록 게이트', () => {
  it('지식 모델이 하나도 없으면 빈 상태와 생성 CTA 를 보이고 CTA 가 생성 대화상자를 연다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ summaries: [] }) });
    expect(await screen.findByText('아직 지식 모델이 없습니다')).toBeInTheDocument();
    // 끝나지 않는 로딩이 아니다 — 스켈레톤은 사라져 있어야 한다
    expect(screen.queryByTestId('graph-loading')).not.toBeInTheDocument();
    expectTypeFilterControls(0);
    expect(screen.queryAllByTestId('type-filter-panel-empty-slot')).toHaveLength(0);
    await user.click(within(screen.getByTestId('instance-graph-panel')).getByRole('button', { name: '새 지식 모델' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('목록 로딩 게이트에서는 타입 필터 자리를 스켈레톤으로 잡고, 풀리면 패널이 된다(WD-915·WD-1041)', async () => {
    const gate = createGate();
    const slow = http.get('/api/v1/ontologies', async () => {
      await gate.promise;
      return HttpResponse.json(createOntologySummaries());
    });
    renderOntology('model', { handlers: [slow, ...ontologyHandlers()] });
    expect(await screen.findByTestId('graph-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('type-filter-panel-skeleton')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^타입 필터 (접기|펼치기)$/ })).toBeDisabled();
    act(() => gate.release());
    await waitFor(() => expectTypeFilterControls(1));
  });

  it('목록 오류 게이트에서는 타입 필터 패널·접기 토글을 숨기고, 다시 시도로 회복되면 보인다(WD-915)', async () => {
    let failing = true;
    const { user } = renderOntology('model', {
      handlers: ontologyHandlers({ summaries: () => (failing ? ONTOLOGY_FAIL : createOntologySummaries()) }),
    });
    expect(await screen.findByText('지식 모델 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expectTypeFilterControls(0);
    failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expectTypeFilterControls(1));
  });

  /** 「새 지식 모델」 대화상자에서 도메인을 만든다 — 성공이 ['ontologies'] 를 무효화해 목록을 다시 받게 하는 계기다 */
  async function createOntologyViaDialog(user: ReturnType<typeof renderOntology>['user'], domain: string) {
    await user.click(screen.getByRole('button', { name: '새 지식 모델' }));
    const dialog = await screen.findByTestId('ontology-create-dialog');
    await user.type(within(dialog).getByLabelText(/도메인/), domain);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
  }

  it('읽기 모드에서 캐시가 있는 채 목록 재조회가 실패하면 타입 필터 패널·접기 토글을 숨기고, 회복되면 보인다(WD-915)', async () => {
    let failing = false;
    // 생성 성공 응답의 id 는 지금 선택된 온톨로지와 같게 둬 온톨로지 전환이 끼지 않게 한다
    const create = http.post('/api/v1/ontologies', () => HttpResponse.json(1, { status: 201 }));
    const { user } = renderOntology('model', {
      handlers: [create, ...ontologyHandlers({ summaries: () => (failing ? ONTOLOGY_FAIL : createOntologySummaries()) })],
    });
    await waitFor(() => expectTypeFilterControls(1));
    expect(await screen.findByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'false');
    failing = true;
    await createOntologyViaDialog(user, '건축물');
    expect(await screen.findByText('지식 모델 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expectTypeFilterControls(0);
    failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByText('지식 모델 목록을 불러오지 못했습니다.')).not.toBeInTheDocument());
    expectTypeFilterControls(1);
  });

  it('편집 모드 중 목록 재조회가 실패해도 편집기·초안은 닫히지 않고 타입 필터 패널은 숨는다(WD-915)', async () => {
    let failing = false;
    const create = http.post('/api/v1/ontologies', () => HttpResponse.json(1, { status: 201 }));
    const patched = http.patch('/api/v1/ontology/1/entity-types/2', () =>
      HttpResponse.json(createEntityTypeMutation({ id: 2, type: 'Building초안', description: '', naming: '', resolution: 'exact', properties: [] })),
    );
    const { user } = renderOntology('model', {
      handlers: [create, patched, ...ontologyHandlers({ summaries: () => (failing ? ONTOLOGY_FAIL : createOntologySummaries()) })],
    });
    await user.click(await screen.findByRole('button', { name: '수정 모드' }));
    expect(await screen.findByTestId('model-outline')).toBeInTheDocument();
    await user.click(screen.getByTestId('outline-entity-2'));
    const nameInput = await screen.findByLabelText(/타입 이름/);
    await waitFor(() => expect(screen.getByLabelText(/타입 이름/)).toHaveValue('Building'));
    await user.clear(nameInput);
    await user.type(nameInput, 'Building초안');
    await user.tab(); // 칸을 벗어날 때 자동 저장된다

    failing = true;
    await createOntologyViaDialog(user, '건축물');
    expect(await screen.findByText('지식 모델 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    // 편집기·편집 모드·초안이 그대로다
    expect(screen.getByTestId('model-outline')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText(/타입 이름/)).toHaveValue('Building초안');
    expectTypeFilterControls(0);

    failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByText('지식 모델 목록을 불러오지 못했습니다.')).not.toBeInTheDocument());
    expect(screen.getByTestId('model-outline')).toBeInTheDocument();
    expect(screen.getByLabelText(/타입 이름/)).toHaveValue('Building초안');
  });
});

describe('온톨로지 — 빈 상태 CTA', () => {
  it('타입이 하나도 없으면 예시 트리플과 「첫 타입 만들기」만 보이고(AI 초안 버튼 없음), 누르면 수정 모드와 생성 폼이 열린다', async () => {
    const empty = createOntologySchema({ entities: [], relations: [] });
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ schemas: { 1: empty } }) });
    expect(await screen.findByText('아직 엔티티 타입이 없습니다')).toBeInTheDocument();
    expect(screen.getByText('지식 모델은 무엇을 추출할지(타입)와 어떻게 이어질지(관계)로 이루어집니다.')).toBeInTheDocument();
    expect(screen.getByText('Incident → OCCURRED_AT → Building')).toBeInTheDocument();
    // 배관이 없어 넣지 않은 「AI로 초안 생성」이 실수로 다시 생기지 않게 지킨다
    expect(screen.queryByRole('button', { name: /AI로 초안 생성/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '첫 타입 만들기' }));
    expect(screen.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByTestId('entity-inspector-create')).toBeInTheDocument();
  });
});

// WD-1722: 대형 목록 시험용 타입 n 개 — 이름은 `${prefix}1`…`${prefix}n`.
function makeEntities(n: number, prefix = 'Type') {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    type: `${prefix}${i + 1}`,
    description: '',
    naming: '',
    resolution: 'embedding' as const,
    properties: [],
  }));
}

describe('온톨로지 — 타입 필터 대형 목록(WD-1722)', () => {
  it('타입 150개 온톨로지에서 타입 필터 목록은 끝내 150개 칩을 모두 보이고, 검색은 41번째 이후 타입도 찾는다', async () => {
    const entities = makeEntities(150);
    const { user } = renderOntology('model', {
      handlers: ontologyHandlers({ schemas: { 1: createOntologySchema({ entities, relations: [] }) } }),
    });
    // 첫 커밋이 앞 40행인지는 act 없이 그리는 TypeFilterPanel.test.tsx 가 본다 — 여기서는 화면의 끝 상태만 단언한다.
    await waitFor(() => expect(typeButtons()).toHaveLength(150));
    await user.type(within(screen.getByTestId('type-filter-panel')).getByLabelText('타입 검색'), 'Type150');
    await waitFor(() => expect(typeButtons()).toHaveLength(1));
    expect(typeButton(/^Type150/)).toBeInTheDocument();
  });

  it('150개가 다 뜬 뒤 재조회로 151개 목록이 와도 행이 유지된다(처음 채울 때만 앞쪽 행으로 줄인다)', async () => {
    const schemas = { 1: createOntologySchema({ entities: makeEntities(150), relations: [] }) };
    const created = http.post('/api/v1/ontology/1/entity-types', () => {
      schemas[1] = createOntologySchema({ schemaVersion: 2, entities: makeEntities(151), relations: [] });
      return HttpResponse.json(createEntityTypeMutation({ id: 151, type: 'Type151', description: '', naming: '', resolution: 'embedding', properties: [] }));
    });
    const { user } = renderOntology('model', { handlers: [created, ...ontologyHandlers({ schemas })] });
    await waitFor(() => expect(typeButtons()).toHaveLength(150));
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await user.click(await screen.findByRole('button', { name: '타입 추가' }));
    await user.type(await screen.findByLabelText(/타입 이름/), 'Type151');
    await user.click(screen.getByRole('button', { name: '타입 만들기' }));
    expect(await screen.findByTestId('outline-entity-151')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    // 중간 렌더가 40행으로 줄지 않는지는 TypeFilterPanel.test.tsx 가 본다 — 여기서는 끝 상태만 단언한다.
    await waitFor(() => expect(typeButtons()).toHaveLength(151));
    expect(typeButton(/^Type150/)).toBeInTheDocument();
  });
});

describe('온톨로지 — 타입 필터 목록 식별자 전환(WD-1722)', () => {
  // 바뀐 커밋이 앞 40행인지는 TypeFilterPanel.test.tsx 가 본다 — 여기서는 화면의 끝 상태(B 의 칩 전부, A 의 칩 없음)만 단언한다.
  it('큰 온톨로지에서 다른 큰 온톨로지로 바꾸면 타입 필터는 끝내 새 온톨로지의 칩을 모두 보인다', async () => {
    const { user } = renderOntology('model', {
      handlers: ontologyHandlers({
        schemas: {
          1: createOntologySchema({ entities: makeEntities(150, 'Aaa'), relations: [] }),
          2: createOntologySchema({ domain: '건축물 대장', entities: makeEntities(120, 'Bbb'), relations: [] }),
        },
      }),
    });
    await waitFor(() => expect(typeButtons()).toHaveLength(150));
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(typeButtons()).toHaveLength(120));
    expect(typeButton(/^Bbb120/)).toBeInTheDocument();
    expect(within(typeList()).queryByText('Aaa1')).not.toBeInTheDocument();
  });
});

describe('온톨로지 — 타입 필터 검색 0건(WD-1128)', () => {
  const searchInput = () => within(screen.getByTestId('type-filter-panel')).getByLabelText('타입 검색');

  it('타입 검색 0건이면 검색어를 인용하고 검색 초기화로 되돌린다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await waitFor(() => expect(typeButtons()).toHaveLength(6));
    const panel = screen.getByTestId('type-filter-panel');
    await user.type(searchInput(), 'zzzznotfound');
    // 검색어는 따옴표와 함께 span 으로 쪼개져 있어 role=status(스크린리더 안내)의 전체 문구로 단언한다
    const status = await within(panel).findByRole('status');
    expect(status).toHaveTextContent("'zzzznotfound'에 대한 결과가 없습니다.");
    expect(status).toHaveTextContent('다른 키워드로 검색해 보세요.');
    expect(within(panel).getAllByRole('status')).toHaveLength(1);
    await user.click(within(panel).getByRole('button', { name: '검색 초기화' }));
    expect(searchInput()).toHaveValue('');
    expect(typeButtons()).toHaveLength(6);
  });

  it('공백뿐인 검색어는 0건 안내 없이 전체 타입을 보인다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await waitFor(() => expect(typeButtons()).toHaveLength(6));
    const panel = screen.getByTestId('type-filter-panel');
    await user.type(searchInput(), '   ');
    expect(searchInput()).toHaveValue('   ');
    expect(typeButtons()).toHaveLength(6);
    expect(within(panel).queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('status')).not.toBeInTheDocument();
  });

  it('대소문자 섞인 부분 검색어는 일치하는 타입을 보이고 0건 안내를 띄우지 않는다', async () => {
    const { user } = renderOntology('model', { handlers: ontologyHandlers() });
    await waitFor(() => expect(typeButtons()).toHaveLength(6));
    const panel = screen.getByTestId('type-filter-panel');
    await user.type(searchInput(), 'bUILd');
    await waitFor(() => expect(typeButtons()).toHaveLength(1));
    expect(typeButton(/Building/)).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('status')).not.toBeInTheDocument();
  });

  it('그래프 탐색 탭: 패널 0건 안내는 캔버스 노드 수를 바꾸지 않고, 검색 초기화로 되돌린다', async () => {
    const { user } = renderOntology('explore', { handlers: ontologyHandlers() });
    await waitFor(() => expect(screen.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '7'));
    await waitFor(() => expect(typeButtons()).toHaveLength(6));
    await user.type(searchInput(), 'zzzznotfound');
    const group = await screen.findByRole('group', { name: '타입 검색 결과' });
    expect(within(group).getByRole('status', { hidden: true })).toHaveTextContent("'zzzznotfound'에 대한 결과가 없습니다.");
    expect(screen.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '7');
    await user.click(within(group).getByRole('button', { name: '검색 초기화' }));
    expect(searchInput()).toHaveValue('');
    expect(typeButtons()).toHaveLength(6);
  });
});

describe('온톨로지 — 타입 색상(#396)', () => {
  /** 데모 6종과 이름이 전혀 다른 9타입 — 이름 해시(FNV-1a mod 12)가 서로 겹치지 않는 것만 골랐다(#493) */
  const CUSTOM_TYPE_NAMES = ['FireIncident', 'Facility', 'FireCause', 'District', 'Municipality', 'Ward', 'IncidentStat', 'ResponseMetric', 'SprinklerSystem'];
  const customSchema = () =>
    createOntologySchema({
      domain: '화재안전 통합 v2',
      entities: CUSTOM_TYPE_NAMES.map((type, i) => ({
        id: 100 + i,
        type,
        description: `${type} 설명`,
        naming: '본문 표기 보존',
        resolution: i % 3 === 0 ? ('exact' as const) : ('embedding' as const),
        properties: [],
      })),
      relations: [],
    });
  /** 필터 패널 버튼 앞 색상 점의 배경색을 순서대로 모은다 */
  const dotColors = () => [...typeList().querySelectorAll<HTMLElement>('button > span:first-child')].map((el) => el.style.background);

  async function selectCustomOntology() {
    const view = renderOntology('model', {
      handlers: ontologyHandlers({ schemas: { 1: createOntologySchema(), 2: customSchema() } }),
    });
    await waitFor(() => expect(typeButtons()).toHaveLength(6));
    await view.user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await view.user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await waitFor(() => expect(typeButtons()).toHaveLength(CUSTOM_TYPE_NAMES.length));
    return view;
  }

  it('타입 필터 점이 타입마다 서로 다른 색을 받는다(회색으로 뭉개지지 않는다)', async () => {
    await selectCustomOntology();
    const colors = dotColors();
    expect(colors).toHaveLength(CUSTOM_TYPE_NAMES.length);
    expect(colors.every((c) => c !== '')).toBe(true);
    // 9개 타입이 9개 서로 다른 색(팔레트 12색 이내라 순환도 없다)
    expect(new Set(colors).size).toBe(CUSTOM_TYPE_NAMES.length);
    // 폴백 회색(#64748b)으로 뭉개지면 안 된다 — 예전 구현은 Damage 를 뺀 8개가 전부 이 색이었다
    expect(colors.some((c) => /#64748b|rgb\(100,\s*116,\s*139\)/i.test(c))).toBe(false);
  });

  it('탭을 바꿔도 각 화면 안에서 타입 색은 계속 구분된다', async () => {
    const { user } = await selectCustomOntology();
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(screen.getByTestId('instance-graph')).toBeInTheDocument());
    expect(typeButtons()).toHaveLength(CUSTOM_TYPE_NAMES.length);
    const instanceColors = dotColors();
    expect(new Set(instanceColors).size).toBe(CUSTOM_TYPE_NAMES.length);
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    await waitFor(() => expect(screen.getByTestId('schema-graph')).toBeInTheDocument());
    expect(typeButtons()).toHaveLength(CUSTOM_TYPE_NAMES.length);
    // 되돌아와도 색이 요동치지 않는다
    expect(dotColors()).toEqual(instanceColors);
  });
});

describe('온톨로지 — 다른 세션 변경 반영(WD-1601)', () => {
  // 60초 폴링을 가짜 타이머로 앞당겨 보기 위해 시험마다 켜고, 끝나면 실제 타이머로 되돌린다.
  beforeEach(() => {
    fakeIntervals();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('지식 모델에서 60초 뒤 목록·스키마를 다시 불러 새 타입이 보인다', async () => {
    const record: OntologyRecord = {};
    // 다른 세션이 타입을 하나 더 만든 것처럼 서버 쪽 스키마를 바꿔 둘 수 있게 가변 저장소를 쓴다
    const schemas = { 1: createOntologySchema() };
    renderOntology('model', { handlers: ontologyHandlers({ schemas, record }) });
    await expectNodeCount('schema-graph', 6);
    const list = screen.getByTestId('schema-graph-type-list');
    expect(list).toHaveAttribute('aria-label', '지식 모델 타입 6개, 관계 6개');
    const listCalls = record.listCalls ?? 0;
    const schemaCalls = record.schemaIds?.length ?? 0;

    schemas[1] = createOntologySchema({
      schemaVersion: 2,
      entities: [...SCHEMA.entities, { id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }],
    });
    await advance(60_000);

    await vi.waitFor(() => expect(screen.getByTestId('schema-graph-type-list')).toHaveAttribute('aria-label', '지식 모델 타입 7개, 관계 6개'));
    expect(record.listCalls).toBe(listCalls + 1);
    expect(record.schemaIds?.length).toBeGreaterThan(schemaCalls);
  });

  it('수정 모드에서는 목록·스키마 폴링을 멈추고 끄면 다시 돈다', async () => {
    const record: OntologyRecord = {};
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ record }) });
    await expectNodeCount('schema-graph', 6);
    const counts = () => [record.listCalls ?? 0, record.schemaIds?.length ?? 0];

    // 대조: 보기 모드에서는 60초 뒤 둘 다 늘어난다(폴링이 실제로 돈다)
    let [list, schema] = counts();
    await advance(60_000);
    await vi.waitFor(() => expect(counts()[0]).toBeGreaterThan(list));
    expect(counts()[1]).toBeGreaterThan(schema);

    // 수정 모드에서는 2분이 지나도 늘지 않는다
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    [list, schema] = counts();
    await advance(120_000);
    expect(counts()).toEqual([list, schema]);

    // 수정 모드를 끄면 폴링이 다시 돈다
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await advance(60_000);
    await vi.waitFor(() => expect(counts()[0]).toBeGreaterThan(list));
    expect(counts()[1]).toBeGreaterThan(schema);
  });

  it('수정 모드를 켠 채 그래프 탐색 탭으로 가면 편집기가 안 보이므로 폴링이 다시 돈다(WD-1605)', async () => {
    const record: OntologyRecord = {};
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ record }) });
    await expectNodeCount('schema-graph', 6);
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(screen.getByTestId('instance-graph')).toBeInTheDocument());
    const list = record.listCalls ?? 0;
    const schema = record.schemaIds?.length ?? 0;

    await advance(60_000);
    await vi.waitFor(() => expect(record.listCalls ?? 0).toBeGreaterThan(list));
    expect(record.schemaIds?.length ?? 0).toBeGreaterThan(schema);
  });

  it('수정 모드 중 쓰기 권한을 잃으면 편집기가 닫히므로 토글이 켜진 채여도 폴링이 다시 돈다(WD-1605 리뷰 후속)', async () => {
    const record: OntologyRecord = {};
    let canWrite = true;
    const { user, queryClient } = renderOntology('model', {
      handlers: ontologyHandlers({ record }),
      admin: false,
      // 권한 응답을 시험 중에 바꾼다 — 다른 세션에서 역할이 바뀐 것과 같다
      permissionsHandler: http.get('/api/v1/auth/me/permissions', () =>
        HttpResponse.json(canWrite ? ['dataset:read', 'ontology:write'] : ['dataset:read']),
      ),
    });
    await expectNodeCount('schema-graph', 6);
    await user.click(await screen.findByRole('button', { name: '수정 모드' }));
    const counts = () => [record.listCalls ?? 0, record.schemaIds?.length ?? 0];

    // 대조: 쓰기 권한이 있는 동안 수정 모드면 폴링이 멈춘다
    let [list, schema] = counts();
    await advance(120_000);
    expect(counts()).toEqual([list, schema]);

    // 쓰기 권한을 잃는다 — 편집기 진입점(토글)이 사라진다
    canWrite = false;
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth', 'me', 'permissions'] }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '수정 모드' })).not.toBeInTheDocument());

    // 편집기가 닫혔으니 폴링이 다시 돈다
    [list, schema] = counts();
    await advance(60_000);
    await vi.waitFor(() => expect(counts()[0]).toBeGreaterThan(list));
    expect(counts()[1]).toBeGreaterThan(schema);
  });

  it('수정 모드를 켠 채 온톨로지가 archived 가 되면 토글이 꺼지고 폴링이 다시 돈다(WD-1605)', async () => {
    const record: OntologyRecord = {};
    let archived = false;
    const { user } = renderOntology('model', {
      handlers: ontologyHandlers({
        record,
        // 온톨로지가 하나뿐이어야 보관돼도 다른 온톨로지로 선택이 옮겨 가며 토글이 저절로 꺼지는 일이 없다
        summaries: () => createOntologySummaries().slice(0, 1).map((o) => (archived ? { ...o, status: 'archived' as const } : o)),
      }),
    });
    await expectNodeCount('schema-graph', 6);
    await user.click(screen.getByRole('button', { name: '수정 모드' }));

    // 수정 모드를 켠 채 그래프 탐색 탭으로 가면 폴링이 돌아, 다른 세션이 보관한 응답이 들어온다
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(screen.getByTestId('instance-graph')).toBeInTheDocument());
    archived = true;
    const list = record.listCalls ?? 0;
    await advance(60_000);
    await vi.waitFor(() => expect(record.listCalls ?? 0).toBeGreaterThan(list));

    // 지식 모델 탭으로 돌아온다 — archived 라 토글이 없고, 토글이 꺼졌으니 폴링이 돈다
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    // 다시 활성으로 돌아온 응답이 폴링으로 들어오면 토글은 꺼진 채(aria-pressed=false)로 나타난다
    archived = false;
    await advance(60_000);
    const toggle = await screen.findByRole('button', { name: '수정 모드' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('직접 고르지 않고 폴백 온톨로지를 보는 중 폴링 응답 앞쪽에 새 활성 온톨로지가 생겨도 보던 것이 유지된다(WD-1605)', async () => {
    const record: OntologyRecord = {};
    const base = createOntologySummaries();
    let list = base;
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema(), 3: createOntologySchema() };
    renderOntology('model', { handlers: ontologyHandlers({ record, schemas, summaries: () => list }) });
    await expectNodeCount('schema-graph', 6);
    expect(record.schemaIds).not.toContain(3);

    // 다른 세션이 목록 맨 앞에 활성 온톨로지(id 3)를 만들었다 — 폴백이 첫 활성을 다시 계산하면 3 으로 튄다
    list = [{ ...base[0], id: 3, domain: '새 온톨로지' }, ...base];
    const listCalls = record.listCalls ?? 0;
    await advance(60_000);
    await vi.waitFor(() => expect(record.listCalls ?? 0).toBeGreaterThan(listCalls));
    await advance(60_000);
    expect(record.schemaIds).not.toContain(3);
    // 화면이 보여 주는 온톨로지도 그대로 A(화재조사 보고서)다
    const selector = screen.getByRole('combobox', { name: '지식 모델 선택' });
    expect(selector).toHaveTextContent('화재조사 보고서');
    expect(selector).not.toHaveTextContent('새 온톨로지');
  });

  it('직접 고른 온톨로지가 목록에서 사라지면 옛 폴백이 아니라 첫 활성으로 간다(WD-1605)', async () => {
    const record: OntologyRecord = {};
    const base = createOntologySummaries();
    let list = base;
    const schemas = { 1: createOntologySchema(), 2: createOntologySchema(), 3: createOntologySchema() };
    const { user } = renderOntology('model', { handlers: ontologyHandlers({ record, schemas, summaries: () => list }) });
    await expectNodeCount('schema-graph', 6);

    // 폴백 A(id 1)로 고정된 뒤 앞쪽에 새 활성(id 3)이 생긴다 — A 는 첫 활성이 아니게 된다
    list = [{ ...base[0], id: 3, domain: '새 온톨로지' }, ...base];
    await advance(60_000);
    await vi.waitFor(() => expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toBeInTheDocument());
    // 사용자가 B(id 2)를 직접 고른다
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: '건축물 대장' }));
    await vi.waitFor(() => expect(record.schemaIds).toContain(2));

    // B 가 목록에서 사라지면 옛 폴백(1)이 아니라 첫 활성(3)으로 간다
    list = [list[0], list[1]];
    await advance(60_000);
    await vi.waitFor(() => expect(record.schemaIds).toContain(3));
  });

  it('고정된 폴백 온톨로지가 폴링 응답에서 사라지면 다시 첫 활성으로 폴백한다(WD-1605)', async () => {
    const record: OntologyRecord = {};
    const base = createOntologySummaries();
    let list = base;
    renderOntology('model', { handlers: ontologyHandlers({ record, summaries: () => list }) });
    await expectNodeCount('schema-graph', 6);
    expect(record.schemaIds).not.toContain(2);

    list = base.slice(1);
    await advance(60_000);
    await vi.waitFor(() => expect(record.schemaIds).toContain(2));
  });
});

// 미뤄 둔 요소 반영의 오류는 그 요소를 그리는 동안만 오류 화면으로 이어진다.
describe('지식 모델 캔버스 — 요소 반영 오류 (WD-1699)', () => {
  const ERROR_TITLE = '페이지를 불러오는 중 문제가 발생했습니다';
  const NEXT_SCHEMA = createOntologySchema({ entities: SCHEMA.entities.slice(0, 1), relations: [] });
  const palette = createTypePalette(SCHEMA.entities.map((e) => e.type));
  const ui = (schema: typeof SCHEMA) => (
    <PageErrorBoundary>
      <SchemaGraph schema={schema} palette={palette} />
    </PageErrorBoundary>
  );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(cytoscapeFakeState, { throwOnAdd: true, added: [], batchDepth: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.assign(cytoscapeFakeState, { throwOnAdd: false, added: [], batchDepth: 0 });
  });

  it('지금 요소에서 난 오류는 오류 화면을 띄운다', () => {
    render(ui(SCHEMA));
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.getByText(ERROR_TITLE)).toBeInTheDocument();
  });

  it('오류가 그려지기 전에 요소가 바뀌면 옛 오류를 던지지 않고 새 요소를 그린다', () => {
    const { rerender } = render(ui(SCHEMA));
    act(() => {
      vi.advanceTimersByTime(100); // 옛 요소에서 오류가 난다
      cytoscapeFakeState.throwOnAdd = false;
      rerender(ui(NEXT_SCHEMA)); // 오류 상태가 그려지기 전에 새 스키마가 온다
    });
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.queryByText(ERROR_TITLE)).not.toBeInTheDocument();
    expect(cytoscapeFakeState.added).toEqual([[expect.objectContaining({ data: expect.objectContaining({ label: SCHEMA.entities[0].type }) })]]);
    // batch 가 열린 채 남으면 실제 cytoscape 는 화면을 갱신하지 않는다
    expect(cytoscapeFakeState.batchDepth).toBe(0);
  });
});
