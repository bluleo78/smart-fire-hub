import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { ontologyHandlers } from '@/test/msw/ontologyHandlers';

import {
  createArchivedOntologySummary,
  createDraftOntologySummary,
  createOntologySummaries,
} from '../../../e2e/factories/mapping.factory';
import {
  createEntityTypeMutation,
  createOntologySchema,
  createRelationMutation,
  createVersionOnly,
} from '../../../e2e/factories/ontology.factory';
import { chooseOption, createGate, expectNoRequest, fill } from './adminShared.test-helpers';
import { expectInspectorClosed, field, openEditMode, openEntity, saveChip } from './ontologyEditorTest.test-helpers';
import { captureOntologyWrite, renderOntology } from './ontologyTest.test-helpers';

const SENSOR = { id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding' as const, properties: [] };
const ENTITY_POST = '/api/v1/ontology/1/entity-types';
const RELATION_POST = '/api/v1/ontology/1/relations';
const outlineEntities = () => within(screen.getByTestId('model-outline-entities'));
const outlineRelations = () => within(screen.getByTestId('model-outline-relations'));
const closeButton = () => screen.getByRole('button', { name: '편집 패널 닫기' });

describe('온톨로지 편집기 — 모드 셸', () => {
  it('ADMIN 이 수정 모드를 켜면 아웃라인·캔버스가 나타나고 편집 패널은 숨은 채 붙는다', async () => {
    await openEditMode();
    expect(screen.getByTestId('model-outline')).toBeInTheDocument();
    expect(screen.getByTestId('schema-graph')).toBeInTheDocument();
    // 편집 패널은 DOM 에는 있되, 고른 것이 없으면 빈 채로 숨는다(WD-1961)
    expectInspectorClosed();
    expect(screen.getByTestId('model-inspector-content')).toBeEmptyDOMElement();
  });

  it('수정 모드를 다시 끄면 타입 필터 패널이 돌아오고 인스펙터가 사라지며, 다시 켜면 이전 선택이 새지 않는다', async () => {
    const { user, toggle } = await openEditMode();
    await user.click(screen.getByTestId('outline-entity-2'));
    expect(screen.queryByTestId('type-filter-panel')).not.toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('type-filter-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('model-outline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('model-inspector')).not.toBeInTheDocument();
    await user.click(toggle);
    expectInspectorClosed();
  });

  it('온톨로지를 전환하면 편집 모드가 꺼지고 선택이 초기화된다', async () => {
    const { user } = await openEditMode([], {
      schemas: { 1: createOntologySchema(), 2: createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 }) },
    });
    await user.click(screen.getByTestId('outline-entity-2'));
    expect(field('타입 이름')).toHaveValue('Building');
    // 선택이 다른 온톨로지의 id 를 계속 가리키면 인스펙터가 남의 데이터를 지목한다
    await chooseOption(user, screen.getByRole('combobox', { name: '지식 모델 선택' }), '건축물 대장');
    // 전환 뒤 화면이 다시 그려지므로 토글은 새로 찾는다
    await waitFor(() => expect(screen.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.queryByTestId('model-outline')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '수정 모드' }));
    await screen.findByTestId('model-outline');
    expectInspectorClosed();
  });

  it('비관리자에게는 수정 모드 토글이 보이지 않는다', async () => {
    renderOntology('model', { admin: false, handlers: ontologyHandlers() });
    await screen.findByRole('combobox', { name: '지식 모델 선택' });
    await screen.findByTestId('schema-graph');
    expect(screen.queryByRole('button', { name: '수정 모드' })).not.toBeInTheDocument();
  });

  it('archived 온톨로지에서는 수정 모드 토글이 보이지 않는다', async () => {
    const archived = createArchivedOntologySummary();
    const { user } = renderOntology('model', {
      handlers: ontologyHandlers({
        summaries: [...createOntologySummaries(), createDraftOntologySummary(), archived],
        schemas: { 1: createOntologySchema(), [archived.id]: createOntologySchema({ domain: archived.domain }) },
      }),
    });
    await screen.findByRole('button', { name: '수정 모드' });
    await chooseOption(user, screen.getByRole('combobox', { name: '지식 모델 선택' }), new RegExp(archived.domain.replace(/[()]/g, '\\$&')));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toHaveTextContent(archived.domain));
    expect(screen.queryByRole('button', { name: '수정 모드' })).not.toBeInTheDocument();
  });

  it('끝점이 없는 관계가 섞여도 화면이 크래시하지 않고 경고 흔적을 남긴다(N-3 회귀 가드)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const base = createOntologySchema();
      // 존재하지 않는 타입('유령타입')을 목적어로 가리키는 관계 — 캐시 낙관적 갱신 결함으로만 생길 수 있다(C-2)
      const orphan = { id: 99, subject: 'Incident', relation: 'GHOST', object: '유령타입', description: '', subjectTypeId: 1, objectTypeId: 999 };
      await openEditMode([], { schemas: { 1: createOntologySchema({ relations: [...base.relations, orphan] }), 2: createOntologySchema() } });
      expect(screen.queryByRole('heading', { name: '페이지를 불러오는 중 문제가 발생했습니다' })).not.toBeInTheDocument();
      expect(screen.getByTestId('schema-graph')).toBeInTheDocument();
      // 걸러진 엣지가 조용히 사라지지 않는다 — 원인 추적 단서로 목적어 이름이 경고에 담긴다
      await waitFor(() => expect(warn.mock.calls.some((c) => String(c[0]).includes('유령타입'))).toBe(true));
    } finally {
      warn.mockRestore();
    }
  });
});

describe('온톨로지 편집기 — 편집 패널 열고 닫기(WD-1961)', () => {
  it('타입을 고르면 패널과 닫기 버튼이 나타나고, ✕ 로 닫으면 선택이 풀리며 그 목록 항목에 초점이 간다', async () => {
    const { user } = await openEditMode();
    await user.click(screen.getByTestId('outline-entity-2'));
    expect(screen.getByTestId('model-inspector')).not.toHaveClass('hidden');
    // ✕ 머리줄은 넓은 본문에서도 보인다
    expect(closeButton().parentElement).not.toHaveClass('@min-[856px]/kg-body:hidden');
    await user.click(closeButton());
    expectInspectorClosed();
    expect(screen.getByTestId('outline-entity-2')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('outline-entity-2')).toHaveFocus();
  });

  it('관계를 고른 채 ✕ 로 닫으면 초점이 그 관계 목록 항목으로 간다', async () => {
    const { user } = await openEditMode();
    await user.click(screen.getByTestId('outline-relation-2'));
    await user.click(closeButton());
    expectInspectorClosed();
    expect(screen.getByTestId('outline-relation-2')).toHaveFocus();
  });

  it('고른 타입이 검색으로 걸러진 채 ✕ 로 닫으면 초점이 「타입 추가」로 간다', async () => {
    const { user } = await openEditMode();
    await user.click(screen.getByTestId('outline-entity-2'));
    await user.type(screen.getByRole('textbox', { name: '타입 검색' }), 'Cause');
    expect(screen.queryByTestId('outline-entity-2')).not.toBeInTheDocument();
    await user.click(closeButton());
    expectInspectorClosed();
    expect(screen.getByRole('button', { name: '타입 추가' })).toHaveFocus();
  });

  it('「관계 추가」 폼을 ✕ 로 닫으면 고른 항목이 없으므로 「타입 추가」로 간다', async () => {
    const { user } = await openEditMode();
    await user.click(screen.getByRole('button', { name: '관계 추가' }));
    expect(screen.getByTestId('model-inspector')).not.toHaveClass('hidden');
    await user.click(closeButton());
    expectInspectorClosed();
    expect(screen.getByRole('button', { name: '타입 추가' })).toHaveFocus();
  });

  it.each(['타입 추가', '관계 추가'])('「%s」 폼을 취소하면 패널이 닫힌다', async (add) => {
    const { user } = await openEditMode();
    await user.click(screen.getByRole('button', { name: add }));
    expect(screen.getByTestId('model-inspector')).not.toHaveClass('hidden');
    await user.click(screen.getByRole('button', { name: '취소' }));
    expectInspectorClosed();
  });
});

describe('온톨로지 편집기 — 아웃라인 타입·관계 검색(#415·WD-1178)', () => {
  it('타입 검색어를 입력하면 일치하는 타입만 남고, 지우면 전체가 돌아오며, 0건이면 검색어를 인용한다', async () => {
    const { user } = await openEditMode();
    expect(outlineEntities().getAllByRole('button')).toHaveLength(6);
    await user.type(screen.getByLabelText('타입 검색'), 'build');
    // 부분일치 + 대소문자 무시
    expect(outlineEntities().getAllByRole('button')).toHaveLength(1);
    expect(screen.getByTestId('outline-entity-2')).toHaveTextContent('Building');
    expect(screen.queryByTestId('outline-entity-1')).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText('타입 검색'));
    expect(outlineEntities().getAllByRole('button')).toHaveLength(6);
    await user.type(screen.getByLabelText('타입 검색'), '존재하지않는타입');
    expect(screen.getByTestId('model-outline-entities')).toHaveTextContent("'존재하지않는타입'에 대한 결과가 없습니다.");
    expect(screen.getByTestId('model-outline-entities').querySelectorAll('[data-testid^="outline-entity-"]')).toHaveLength(0);
  });

  it('관계 검색은 subject → relation → object 전체 텍스트를 대상으로 부분일치한다', async () => {
    const { user } = await openEditMode();
    expect(outlineRelations().getAllByRole('button')).toHaveLength(6);
    await user.type(screen.getByLabelText('관계 검색'), 'equipment');
    // HAS_EQUIPMENT(relation 이름)과 GOVERNED_BY(subject 이름 Equipment) 둘 다 맞는다
    expect(outlineRelations().getAllByRole('button')).toHaveLength(2);
    expect(screen.getByTestId('outline-relation-4')).toHaveTextContent('Building → HAS_EQUIPMENT → Equipment');
    expect(screen.getByTestId('outline-relation-6')).toHaveTextContent('Equipment → GOVERNED_BY → Regulation');
    expect(screen.queryByTestId('outline-relation-1')).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText('관계 검색'));
    expect(outlineRelations().getAllByRole('button')).toHaveLength(6);
  });

  it('타입 검색 0건은 「검색 초기화」로 되돌린다(초점 이동은 E2E)', async () => {
    const { user } = await openEditMode();
    await user.type(screen.getByLabelText('타입 검색'), '없는타입');
    const group = within(screen.getByTestId('model-outline-entities')).getByRole('group', { name: '타입 검색 결과' });
    expect(group).toHaveTextContent("'없는타입'에 대한 결과가 없습니다.");
    await user.click(within(group).getByRole('button', { name: '검색 초기화' }));
    expect(outlineEntities().getAllByRole('button')).toHaveLength(6);
    expect(screen.getByLabelText('타입 검색')).toHaveValue('');
  });

  it('관계 검색 0건도 같은 안내이고 검색 초기화는 관계 검색만 비운다', async () => {
    const { user } = await openEditMode();
    await user.type(screen.getByLabelText('타입 검색'), 'build');
    await user.type(screen.getByLabelText('관계 검색'), '없는관계');
    const group = within(screen.getByTestId('model-outline-relations')).getByRole('group', { name: '관계 검색 결과' });
    expect(group).toHaveTextContent("'없는관계'에 대한 결과가 없습니다.");
    await user.click(within(group).getByRole('button', { name: '검색 초기화' }));
    expect(outlineRelations().getAllByRole('button')).toHaveLength(6);
    expect(screen.getByLabelText('관계 검색')).toHaveValue('');
    expect(screen.getByLabelText('타입 검색')).toHaveValue('build');
    expect(outlineEntities().getAllByRole('button')).toHaveLength(1);
  });

  it('공백뿐인 검색어는 0건 안내 없이 전체를 보인다', async () => {
    const { user } = await openEditMode();
    await user.type(screen.getByLabelText('타입 검색'), '   ');
    expect(outlineEntities().getAllByRole('button')).toHaveLength(6);
    expect(within(screen.getByTestId('model-outline-entities')).queryByRole('group', { name: '타입 검색 결과' })).not.toBeInTheDocument();
  });
});

describe('온톨로지 편집기 — 도메인명 자동 저장', () => {
  it('도메인명을 고치면 PATCH 가 그 필드만 담아 나가고, 수정 모드를 껐다 켜도 캐시가 새 값을 보인다', async () => {
    const patch = captureOntologyWrite('patch', '/api/v1/ontology/1', { body: { schemaVersion: 2 } });
    const { user, toggle } = await openEditMode([patch.handler]);
    const input = screen.getByLabelText('도메인');
    expect(input).toHaveValue('화재조사 보고서');
    await fill(user, input, '화재조사 보고서(개정)');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    expect(patch.requests[0]).toEqual({ domain: '화재조사 보고서(개정)', expected: { domain: '화재조사 보고서' } });
    // 껐다 켜면 ModelOutline 이 다시 마운트돼 초기값을 draft 가 아니라 캐시에서 읽는다 — 캐시 갱신을 증명한다
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    await user.click(toggle);
    await user.click(toggle);
    expect(screen.getByLabelText('도메인')).toHaveValue('화재조사 보고서(개정)');
  });

  it('도메인명을 비우면 PATCH 없이 로컬에서 막히고 aria-invalid 가 오류 문구에 이어진다', async () => {
    const patch = captureOntologyWrite('patch', '/api/v1/ontology/1', { body: { schemaVersion: 2 } });
    const { user } = await openEditMode([patch.handler]);
    const input = screen.getByLabelText('도메인');
    await user.clear(input);
    await user.tab();
    expect(await screen.findByText('도메인명을 입력하세요.')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const errorId = input.getAttribute('aria-describedby');
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId!)).toHaveTextContent('도메인명을 입력하세요.');
    await expectNoRequest(patch.requests);
  });

  // WD-1684: 도메인 오류도 role=alert 라이브 리전이어야 스크린리더가 낭독한다. 오류가 없으면 alert 가 없다.
  it('도메인명 오류가 role=alert 로 알려지고, 오류가 없으면 alert 가 없다(WD-1684)', async () => {
    const { user } = await openEditMode();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText('도메인'));
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('도메인명을 입력하세요.');
  });
});

describe('온톨로지 편집기 — 선택 경합(WD-1355·WD-1420)', () => {
  it('타입 이름을 고친 채 아웃라인의 다른 타입을 누르면 A 의 편집이 저장된다', async () => {
    const patch = captureOntologyWrite('patch', '/api/v1/ontology/1/entity-types/1', {
      body: createEntityTypeMutation({ id: 1, type: '사고', description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [] }),
    });
    const { user } = await openEditMode([patch.handler]);
    await user.click(screen.getByTestId('outline-entity-1'));
    expect(field('타입 이름')).toHaveValue('Incident');
    await fill(user, field('타입 이름'), '사고');
    // 아웃라인 행 클릭은 mousedown 에서 blur 가 일어나 A 의 값이 선택 변경 전에 저장된다
    await user.click(screen.getByTestId('outline-entity-2'));
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    expect(patch.requests[0]).toEqual({ type: '사고', expected: { type: 'Incident' } });
    await waitFor(() => expect(field('타입 이름')).toHaveValue('Building'));
  });

  it('타입 A 삭제 응답을 기다리는 사이 B 를 선택하면 응답 뒤에도 B 선택이 유지된다', async () => {
    const gate = createGate();
    const del = captureOntologyWrite('delete', '/api/v1/ontology/1/entity-types/2', {
      body: { schemaVersion: 2, deletedRelationIds: [1, 4] },
      gate: gate.promise,
    });
    const { user } = await openEditMode([del.handler]);
    await user.click(screen.getByTestId('outline-entity-2'));
    expect(field('타입 이름')).toHaveValue('Building');
    await user.click(screen.getByTestId('entity-delete-trigger'));
    await user.click(screen.getByTestId('entity-delete-confirm'));
    await waitFor(() => expect(del.requests).toHaveLength(1));
    // 삭제 응답이 아직 안 온 사이 Cause(id=3)를 고른다
    await user.click(screen.getByTestId('outline-entity-3'));
    await waitFor(() => expect(field('타입 이름')).toHaveValue('Cause'));
    act(() => gate.release());
    await waitFor(() => expect(screen.queryByTestId('outline-entity-2')).not.toBeInTheDocument());
    expect(screen.getByTestId('outline-entity-3')).toHaveAttribute('aria-current', 'true');
    expect(field('타입 이름')).toHaveValue('Cause');
  });

  it('새 타입 POST 진행 중 같은 종류 폼을 다시 열면 앞 응답이 새 폼을 닫지 않는다(WD-1420)', async () => {
    const gate = createGate();
    const post = captureOntologyWrite('post', ENTITY_POST, { body: createEntityTypeMutation(SENSOR), gate: gate.promise });
    const { user } = await openEditMode([post.handler]);
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    await fill(user, field('타입 이름'), 'Sensor');
    await user.keyboard('{Enter}');
    // 요청이 실제로 붙잡혔을 때만 「응답 대기 중」 시나리오가 성립한다
    await waitFor(() => expect(post.requests).toHaveLength(1));
    // 아웃라인의 Building 클릭으로 생성 폼을 닫는다 — 맥락이 「요소 선택」으로 바뀐다
    await user.click(screen.getByTestId('outline-entity-2'));
    await waitFor(() => expect(screen.queryByTestId('entity-inspector-create')).not.toBeInTheDocument());
    await waitFor(() => expect(field('타입 이름')).toHaveValue('Building'));
    // 같은 종류의 폼을 다시 열고 다른 이름을 입력한다 — 값까지 봐야 「폼만 남고 입력이 버려진」 결함도 잡는다
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    const form = screen.getByTestId('entity-inspector-create');
    const dup = within(form).getByRole('textbox', { name: '타입 이름' });
    await fill(user, dup, 'Dup');
    // 풀기 전에 칩이 saving 임을 확인한다 — 아니면 아래 saved 대기가 앞선 상태를 읽어 응답 처리 전에 통과한다
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saving'));
    act(() => gate.release());
    // 응답이 처리됐다는 신호 — 새 타입이 캐시에 들어가 아웃라인에 나타난 뒤 onCreated(선택 갱신) 마이크로태스크까지 흘린다.
    // 이 게이트 없이 단언하면 응답 처리 전을 읽어 가드가 없어도 통과한다(결함 주입으로 확인)
    await waitFor(() => expect(screen.getByTestId('outline-entity-7')).toBeInTheDocument());
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(form).toBeInTheDocument();
    expect(dup).toHaveValue('Dup');
    expect(screen.getByTestId('outline-entity-2')).not.toHaveAttribute('aria-current', 'true');
  });
});

describe('온톨로지 편집기 — 새 타입 만들기', () => {
  it('타입 추가 시 POST /entity-types 본문에 필드가 담겨 나가고 새 타입이 선택된다', async () => {
    const post = captureOntologyWrite('post', ENTITY_POST, {
      body: createEntityTypeMutation({ ...SENSOR, description: '화재 감지 센서' }),
    });
    const { user } = await openEditMode([post.handler]);
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    expect(screen.getByTestId('entity-inspector-create')).toBeInTheDocument();
    await fill(user, field('타입 이름'), 'Sensor');
    await fill(user, screen.getByRole('textbox', { name: '설명' }), '화재 감지 센서');
    await user.click(screen.getByRole('button', { name: '타입 만들기' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toEqual({ type: 'Sensor', description: '화재 감지 센서', naming: '', resolution: 'embedding' });
    // 생성 성공 → 새 타입이 선택 상태로 전환되고 아웃라인에도 나타난다
    expect(await screen.findByTestId('entity-inspector')).toBeInTheDocument();
    expect(field('타입 이름')).toHaveValue('Sensor');
    expect(screen.getByTestId('outline-entity-7')).toBeInTheDocument();
  });

  it('이름 없이 타입 추가를 시도하면 API 호출 없이 로컬에서 막히고 aria-invalid 가 붙는다', async () => {
    const post = captureOntologyWrite('post', ENTITY_POST, { body: createEntityTypeMutation(SENSOR) });
    const { user } = await openEditMode([post.handler]);
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    await user.click(screen.getByRole('button', { name: '타입 만들기' }));
    const input = field('타입 이름');
    expect(await screen.findByText('타입 이름을 입력하세요.')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const errorId = input.getAttribute('aria-describedby');
    expect(errorId).toBeTruthy();
    const error = document.getElementById(errorId!);
    expect(error).toHaveTextContent('타입 이름을 입력하세요.');
    // WD-1546: 제출 버튼에 초점이 남지 않고 오류 칸으로 옮겨지고, 오류 문구는 라이브 리전으로 즉시 낭독된다
    expect(input).toHaveFocus();
    expect(error).toHaveAttribute('role', 'alert');
    await expectNoRequest(post.requests);
  });

  it('이미 존재하는 타입 이름으로 추가를 시도하면 로컬에서 막히고 오류 칸으로 포커스·낭독이 간다', async () => {
    const post = captureOntologyWrite('post', ENTITY_POST, { body: createEntityTypeMutation(SENSOR) });
    const { user } = await openEditMode([post.handler]);
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    await fill(user, field('타입 이름'), 'Incident');
    await user.click(screen.getByRole('button', { name: '타입 만들기' }));
    const input = field('타입 이름');
    expect(await screen.findByText('이미 존재하는 타입입니다: Incident')).toBeInTheDocument();
    // WD-1546: 중복 이름 같은 다른 검증 오류도 초점 이동·라이브 리전 낭독으로 나온다
    expect(input).toHaveFocus();
    expect(document.getElementById(input.getAttribute('aria-describedby')!)).toHaveAttribute('role', 'alert');
    await expectNoRequest(post.requests);
  });

  it('엔티티 타입이 하나도 없어도 타입 추가 폼을 열고 만들 수 있다(빈 스키마 첫 타입)', async () => {
    const post = captureOntologyWrite('post', ENTITY_POST, {
      body: createEntityTypeMutation({ ...SENSOR, id: 1, type: 'Incident' }),
    });
    const { user } = await openEditMode([post.handler], {
      schemas: { 1: createOntologySchema({ entities: [], relations: [] }), 2: createOntologySchema() },
    });
    expect(screen.getByTestId('model-outline')).toHaveTextContent('타입 0개');
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    await fill(user, field('타입 이름'), 'Incident');
    // 엔티티 0개인 동안은 빈 상태 CTA(「첫 타입 만들기」)도 떠 있지만 이름 문자열은 전체 일치라 폼 제출 버튼만 잡힌다
    await user.click(screen.getByRole('button', { name: '타입 만들기' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(await screen.findByTestId('outline-entity-1')).toBeInTheDocument();
  });

  it('새 타입 만들기의 타입 이름은 필수 표시(*)와 aria-required 가 있고 선택 칸은 없다(WD-1208)', async () => {
    const { user } = await openEditMode();
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    const form = screen.getByTestId('entity-inspector-create');
    expect(form.querySelector('label[for="new-entity-type-name"]')).toHaveTextContent(/^타입 이름\s*\*$/);
    expect(form.querySelector('#new-entity-type-name')).toHaveAttribute('aria-required', 'true');
    // 별표는 aria-hidden 이라 접근 이름에 들어가지 않는다
    expect(field('타입 이름')).toBeVisible();
    for (const id of ['new-entity-description', 'new-entity-naming']) {
      expect(form.querySelector(`#${id}`)).not.toHaveAttribute('aria-required', 'true');
      expect(form.querySelector(`label[for="${id}"]`)).not.toHaveTextContent('*');
    }
    expect(form.querySelector('#new-entity-resolution-label')).not.toHaveTextContent('*');
  });
});

describe('온톨로지 편집기 — 새 관계 만들기', () => {
  /** 「관계 추가」 폼을 열고 주어·목적어 타입을 고른다 */
  async function openRelationForm(writes: Parameters<typeof openEditMode>[0], subject: string, object: string) {
    const view = await openEditMode(writes);
    await view.user.click(screen.getByRole('button', { name: '관계 추가' }));
    await chooseOption(view.user, screen.getByRole('combobox', { name: '주어 타입' }), subject);
    await chooseOption(view.user, screen.getByRole('combobox', { name: '목적어 타입' }), object);
    return view;
  }

  it('관계 추가 시 POST /relations 본문이 끝점을 id 로 담고 관계명은 trim 되어 나간다', async () => {
    const post = captureOntologyWrite('post', RELATION_POST, {
      body: createRelationMutation({ id: 7, subject: 'Damage', relation: 'REQUIRES', object: 'Regulation', description: '피해 유형별 요구 규정', subjectTypeId: 4, objectTypeId: 6 }),
    });
    const { user } = await openRelationForm([post.handler], 'Damage', 'Regulation');
    // 앞뒤 공백(M-7 회귀 가드) — 화면의 이름과 저장된 트리플 키가 어긋나지 않게 trim 한 값으로 나간다
    await fill(user, field('관계명'), '  REQUIRES  ');
    await fill(user, screen.getByRole('textbox', { name: '관계 설명' }), '피해 유형별 요구 규정');
    await user.click(screen.getByRole('button', { name: '관계 만들기' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    // 끝점은 이름이 아니라 id(4/6)로 나가야 한다 — 이름으로 보내면 리네임과 경합한다
    expect(post.requests[0]).toEqual({ subjectTypeId: 4, relation: 'REQUIRES', objectTypeId: 6, description: '피해 유형별 요구 규정' });
    // 생성 성공 → 새 관계가 선택 상태로 전환되어 끝점이 읽기 전용으로 보인다
    expect(await screen.findByTestId('relation-inspector')).toBeInTheDocument();
    expect(screen.getByTestId('relation-endpoint-subject')).toHaveTextContent('Damage');
    expect(screen.getByTestId('relation-endpoint-object')).toHaveTextContent('Regulation');
  });

  it('생성 폼에서 관계명 없이 「관계 만들기」를 누르면 API 호출 없이 막힌다', async () => {
    const post = captureOntologyWrite('post', RELATION_POST, { body: createVersionOnly() });
    const { user } = await openRelationForm([post.handler], 'Damage', 'Regulation');
    await user.click(screen.getByRole('button', { name: '관계 만들기' }));
    expect(await screen.findByText('관계명을 입력하세요(Damage → Regulation)')).toBeInTheDocument();
    await expectNoRequest(post.requests);
    // WD-1563: 제출 버튼이 아니라 오류 칸으로 초점이 옮겨지고, 오류 문구는 라이브 리전으로 즉시 낭독된다
    const input = field('관계명');
    expect(input).toHaveFocus();
    const error = document.getElementById(input.getAttribute('aria-describedby')!);
    expect(error).toHaveTextContent('관계명을 입력하세요(Damage → Regulation)');
    expect(error).toHaveAttribute('role', 'alert');
  });

  it('로컬 검증을 통과해도 서버가 거부하면(동시 편집 레이스) 400 문구가 그대로 토스트에 뜬다', async () => {
    // 다른 세션이 먼저 같은 트리플을 만들어 서버가 캐시보다 앞선 상황 — 서버가 최종 방어선이다(실서버 문구)
    const post = captureOntologyWrite('post', RELATION_POST, { status: 400, body: { message: '중복된 관계: Damage|REQUIRES|Regulation' } });
    const { user } = await openRelationForm([post.handler], 'Damage', 'Regulation');
    await fill(user, field('관계명'), 'REQUIRES');
    await user.click(screen.getByRole('button', { name: '관계 만들기' }));
    expect(await screen.findByText('중복된 관계: Damage|REQUIRES|Regulation')).toBeInTheDocument();
  });

  it('로컬에서 중복을 막아 API 호출조차 나가지 않는다(생성)', async () => {
    const post = captureOntologyWrite('post', RELATION_POST, { body: createVersionOnly() });
    // OCCURRED_AT(Incident→Building)은 이미 존재하는 트리플(id=1) — 캐시된 스키마로 로컬에서 막힌다
    const { user } = await openRelationForm([post.handler], 'Incident', 'Building');
    await fill(user, field('관계명'), 'OCCURRED_AT');
    await user.click(screen.getByRole('button', { name: '관계 만들기' }));
    expect(await screen.findByText('중복된 관계: Incident -OCCURRED_AT-> Building')).toBeInTheDocument();
    await expectNoRequest(post.requests);
    // WD-1563: 중복 트리플 오류도 같은 방식으로 초점 이동·낭독된다
    const dupInput = field('관계명');
    expect(dupInput).toHaveFocus();
    expect(document.getElementById(dupInput.getAttribute('aria-describedby')!)).toHaveAttribute('role', 'alert');
  });

  it('새 관계 만들기의 끝점·관계명은 필수 표시가 있고 비운 끝점은 오류 문구와 이어진다(WD-1208)', async () => {
    const { user } = await openEditMode();
    await user.click(screen.getByRole('button', { name: '관계 추가' }));
    const form = screen.getByTestId('relation-inspector-create');
    const q = (sel: string) => form.querySelector(sel);
    expect(q('#new-relation-subject-label')).toHaveTextContent(/^주어 타입\s*\*$/);
    expect(q('#new-relation-object-label')).toHaveTextContent(/^목적어 타입\s*\*$/);
    expect(q('label[for="new-relation-name"]')).toHaveTextContent(/^관계명\s*\*$/);
    for (const id of ['subject', 'object', 'name']) expect(q(`#new-relation-${id}`)).toHaveAttribute('aria-required', 'true');
    expect(q('#new-relation-description')).not.toHaveAttribute('aria-required', 'true');
    expect(q('label[for="new-relation-description"]')).not.toHaveTextContent('*');

    // 둘 다 비우고 제출 → 두 끝점 모두 invalid 로 같은 오류 문구와 이어진다
    await user.click(within(form).getByRole('button', { name: '관계 만들기' }));
    for (const id of ['new-relation-subject', 'new-relation-object']) {
      expect(q(`#${id}`)).toHaveAttribute('aria-invalid', 'true');
      expect(q(`#${id}`)).toHaveAttribute('aria-describedby', 'new-relation-form-error');
    }
    // WD-1563: 끝점 미선택은 첫 미선택 끝점(주어) 트리거로 초점이 옮겨진다
    expect(document.activeElement).toBe(q('#new-relation-subject'));
    // 주어를 고르면 끝점 변경이 폼 오류를 통째로 지우므로 주어 쪽 속성이 사라진다
    await chooseOption(user, q('#new-relation-subject') as HTMLElement, 'Damage');
    expect(q('#new-relation-subject')).not.toHaveAttribute('aria-invalid', 'true');
    expect(q('#new-relation-subject')).not.toHaveAttribute('aria-describedby', 'new-relation-form-error');
    // 주어만 고른 채 다시 제출 → 목적어만 invalid
    await user.click(within(form).getByRole('button', { name: '관계 만들기' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('주어/목적어 타입을 선택하세요.');
    expect(q('#new-relation-object')).toHaveAttribute('aria-invalid', 'true');
    expect(q('#new-relation-object')).toHaveAttribute('aria-describedby', 'new-relation-form-error');
    expect(q('#new-relation-subject')).not.toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(q('#new-relation-object'));
    // 목적어를 고르면 오류·속성이 함께 사라진다
    await chooseOption(user, q('#new-relation-object') as HTMLElement, 'Regulation');
    expect(within(form).queryByRole('alert')).not.toBeInTheDocument();
    expect(q('#new-relation-object')).not.toHaveAttribute('aria-invalid', 'true');
    expect(q('#new-relation-object')).not.toHaveAttribute('aria-describedby', 'new-relation-form-error');
  });
});

describe('온톨로지 편집기 — 자동저장 이탈 가드(#484)', () => {
  const PATCH_PATH = '/api/v1/ontology/1/entity-types/2';
  /** 설명을 「변경된 설명」으로 저장한 뒤의 서버 응답 — 붙잡았다 푸는 PATCH 와 clean 대비군이 함께 쓴다 */
  const SAVED_BUILDING = createEntityTypeMutation({ id: 2, type: 'Building', description: '변경된 설명', naming: '본문 표기 보존', resolution: 'embedding', properties: [] });
  /**
   * 디바운스가 PATCH 를 내보내도 응답을 붙잡아 둔다 — 요청 중도 dirty 로 보는 것이 가드의 핵심이다(미등록 PATCH 방지용).
   * 시험이 실패해도 붙잡은 응답이 남지 않게 release 를 돌려주고, 각 시험이 finally 에서 푼다(WD-1435 리뷰 후속).
   */
  function heldPatch() {
    const gate = createGate();
    // 풀린 응답이 실패 토스트·오류 칩을 남기지 않게 실제 응답 모양으로 준다(빈 본문이면 캐시 갱신이 던져 「저장에 실패했습니다.」가 뜬다)
    const patch = captureOntologyWrite('patch', PATCH_PATH, { body: SAVED_BUILDING, gate: gate.promise });
    /** 게이트를 풀고 저장이 끝날 때까지(칩이 saving 이 아니거나 편집기가 사라질 때까지) 기다린다 — 시험 끝 뒤로 응답이 새지 않게 */
    const release = async () => {
      await act(async () => {
        gate.release();
      });
      await waitFor(() => expect(screen.queryByTestId('save-status-chip')?.getAttribute('data-state')).not.toBe('saving'));
    };
    return { ...patch, release };
  }

  /** 사이드바 링크 자리 — 가드는 document click 캡처로 `<a href>` 클릭을 가로채므로 링크 하나를 둔다(사이드바 자체는 E2E) */
  function addSidebarLink() {
    const a = document.createElement('a');
    a.href = '/knowledge-graph/explore';
    a.textContent = '그래프 탐색 이동';
    document.body.appendChild(a);
    return a;
  }

  /** 붙잡은 PATCH 와 사이드바 링크를 run 에 넘기고, 단언이 실패해도 finally 에서 응답을 풀고 링크를 뗀다 — 시험마다 정리를 손으로 짜지 않게(WD-1435 리뷰 후속) */
  async function withHeldGuard(run: (patch: ReturnType<typeof heldPatch>, link: HTMLAnchorElement) => Promise<void>) {
    const patch = heldPatch();
    const link = addSidebarLink();
    try {
      await run(patch, link);
    } finally {
      await patch.release();
      link.remove();
    }
  }

  it('설명 칸을 blur/응답 전에 두고 이동하면 이탈 다이얼로그가 뜨고 URL 은 그대로다', async () => {
    // 디바운스가 PATCH 를 내보내기 전(입력만 바뀐 dirty draft) 경로다 — 요청이 나간 뒤(in-flight) 경로는 다음 시험이 잰다.
    // 디바운스가 먼저 돌아 PATCH 가 나가도 응답은 붙잡혀 있어 어느 쪽이든 dirty 여야 한다
    await withHeldGuard(async (patch, link) => {
      const { user, location } = await openEntity(2, [patch.handler]);
      await fill(user, screen.getByRole('textbox', { name: '설명' }), '변경된 설명');
      await user.click(link);
      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
      expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
      expect(location()).toBe('/knowledge-graph/model?ontology=1');
    });
  });

  it('PATCH 가 나가 응답을 기다리는 중(in-flight)에 이동해도 이탈 다이얼로그가 뜬다(#484)', async () => {
    // 디바운스 전 입력 상태가 아니라, 요청이 실제로 나간 뒤 응답 전 경로를 잰다 — commit() 이 committed 를 먼저 전진시켜도 dirty 여야 한다
    await withHeldGuard(async (patch, link) => {
      const { user, location } = await openEntity(2, [patch.handler]);
      await fill(user, screen.getByRole('textbox', { name: '설명' }), '변경된 설명');
      await user.tab();
      await waitFor(() => expect(patch.requests).toHaveLength(1));
      expect(saveChip()).toHaveAttribute('data-state', 'saving');
      await user.click(link);
      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
      expect(location()).toBe('/knowledge-graph/model?ontology=1');
    });
  });

  it('이탈 다이얼로그에서 취소하면 페이지에 머무르고 입력값이 보존된다', async () => {
    await withHeldGuard(async (patch, link) => {
      const { user, location } = await openEntity(2, [patch.handler]);
      await fill(user, screen.getByRole('textbox', { name: '설명' }), '변경된 설명');
      await user.click(link);
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(location()).toBe('/knowledge-graph/model?ontology=1');
      // location() 은 렌더 전에 바뀐다(WD-1659) — 화면은 기다려 읽는다 (WD-1663)
      await waitFor(() => expect(screen.getByRole('textbox', { name: '설명' })).toHaveValue('변경된 설명'));
    });
  });

  it('이탈을 확정하면 변경값을 버리고 다른 탭으로 이동한다', async () => {
    await withHeldGuard(async (patch, link) => {
      const { user, location } = await openEntity(2, [patch.handler]);
      await fill(user, screen.getByRole('textbox', { name: '설명' }), '변경된 설명');
      await user.click(link);
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
      await waitFor(() => expect(location()).toBe('/knowledge-graph/explore?ontology=1'));
    });
  });

  it('저장 완료(clean) 상태에서는 이동이 다이얼로그 없이 즉시 된다(대비군)', async () => {
    const patch = captureOntologyWrite('patch', PATCH_PATH, { body: SAVED_BUILDING });
    const link = addSidebarLink();
    // 가드는 이동을 가로챌 때 click 의 기본 동작을 막는다 — clean 이면 막지 않고(링크가 평소처럼 동작) 대화상자도 없다
    let prevented: boolean | null = null;
    const probe = (e: Event) => {
      prevented = e.defaultPrevented;
    };
    try {
      const { user } = await openEntity(2, [patch.handler]);
      await fill(user, screen.getByRole('textbox', { name: '설명' }), '변경된 설명');
      await user.tab();
      // 저장이 끝나(칩 saved) committed 와 draft 가 같아져야 가드가 걸리지 않는다
      await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
      window.addEventListener('click', probe);
      await user.click(link);
      expect(prevented).toBe(false);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    } finally {
      window.removeEventListener('click', probe);
      link.remove();
    }
  });
});
