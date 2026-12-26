import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { ontologyHandlers, type OntologyRecord } from '@/test/msw/ontologyHandlers';

import { createOntologySummaries } from '../../../e2e/factories/mapping.factory';
import { createOntologyGraph, createOntologySchema } from '../../../e2e/factories/ontology.factory';
import { openEditMode } from './ontologyEditorTest.test-helpers';
import { expectNodeCount, renderOntology } from './ontologyTest.test-helpers';

const GRAPH = createOntologyGraph();

describe('온톨로지 탐색 — 삭제 감지 재조회(WD-1715)', () => {
  it('콤보를 열면 목록을 다시 받는다', async () => {
    const record: OntologyRecord = {};
    const { user } = renderOntology('explore', { handlers: ontologyHandlers({ record }) });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const before = record.listCalls ?? 0;
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await waitFor(() => expect(record.listCalls).toBeGreaterThan(before));
  });

  it('지금 온톨로지의 그래프 조회가 404 면 목록을 다시 받는다', async () => {
    const record: OntologyRecord = {};
    renderOntology('explore', {
      handlers: ontologyHandlers({
        record,
        graph: (id: number) => (id === 1 ? { status: 404, body: { message: '없음' } } : GRAPH),
      }),
    });
    await waitFor(() => expect(record.listCalls).toBeGreaterThanOrEqual(2), { timeout: 5000 });
  });

  it('스키마 편집 중 404 는 목록을 다시 받지 않고, 편집을 끝내면 바로 다시 받는다(WD-1715 리뷰 후속 1)', async () => {
    // 편집 중 404 를 「이미 재확인함」으로 적어 두면 편집을 끝낸 뒤 60초 폴링까지 재확인이 늦어졌다
    const record: OntologyRecord = {};
    const schemas: Record<number, ReturnType<typeof createOntologySchema>> = { 1: createOntologySchema(), 2: createOntologySchema({ domain: '건축물 대장' }) };
    const { user, toggle, queryClient } = await openEditMode([], { record, schemas });
    const before = record.listCalls ?? 0;
    // 다른 세션이 지운 것처럼 스키마 조회를 404 로 바꾸고 다시 받는다
    delete schemas[1];
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['ontology', 1] }); });
    // 404 가 실제로 오류 상태로 들어왔는지 먼저 본다 — 아니면 아래 「다시 받지 않음」 단언이 아무것도 시험하지 않는다
    await waitFor(() => expect(queryClient.getQueryState(['ontology', 1])?.status).toBe('error'));
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(record.listCalls ?? 0).toBe(before);

    await user.click(toggle);
    await waitFor(() => expect(record.listCalls ?? 0).toBeGreaterThan(before));
  });

  it('그래프 조회가 500 이면 목록을 다시 받지 않는다', async () => {
    const record: OntologyRecord = {};
    renderOntology('explore', {
      handlers: ontologyHandlers({ record, graph: { status: 500, body: { message: '서버 오류' } } }),
    });
    expect(await screen.findByText('그래프를 불러오지 못했습니다.', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(record.listCalls).toBe(1);
  });
});

describe('온톨로지 탐색 — 보던 온톨로지 삭제 안내(WD-1715)', () => {
  const all = createOntologySummaries();
  const domain1 = all.find((o) => o.id === 1)!.domain;

  it('보던 온톨로지가 목록에서 사라지면 배너로 알리고 다른 온톨로지로 넘어간다', async () => {
    let deleted = false;
    const { user, location } = renderOntology('explore', {
      handlers: ontologyHandlers({ summaries: () => (deleted ? all.filter((o) => o.id !== 1) : all) }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    expect(screen.queryByTestId('ontology-deleted-banner')).not.toBeInTheDocument();
    deleted = true;
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    const banner = await screen.findByTestId('ontology-deleted-banner');
    expect(banner).toHaveTextContent(`보고 있던 지식 모델(${domain1})이 삭제되어 다른 지식 모델을 표시합니다.`);
    await waitFor(() => expect(location()).toContain('ontology=2'));
  });

  it('남은 온톨로지가 없으면 「삭제되었습니다」 배너와 지식 모델 없음 상태를 보인다', async () => {
    let deleted = false;
    const one = all.filter((o) => o.id === 1);
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({ summaries: () => (deleted ? [] : one) }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    deleted = true;
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    expect(await screen.findByTestId('ontology-deleted-banner')).toHaveTextContent(
      `보고 있던 지식 모델(${domain1})이 삭제되었습니다.`,
    );
    expect(await screen.findByText('아직 지식 모델이 없습니다')).toBeInTheDocument();
  });

  it('남은 온톨로지가 없어 뜬 배너는 다른 세션이 새 온톨로지를 만들어 보여도 사라지지 않는다(WD-1715 리뷰 후속)', async () => {
    // 사용자가 옮긴 것이 아니라 왜 다른 온톨로지가 보이는지 알려야 한다
    let stage: 'one' | 'none' | 'other' = 'one';
    const one = all.filter((o) => o.id === 1);
    const other = all.filter((o) => o.id === 2);
    const { user, queryClient } = renderOntology('explore', {
      handlers: ontologyHandlers({ summaries: () => (stage === 'one' ? one : stage === 'none' ? [] : other) }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    stage = 'none';
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    expect(await screen.findByTestId('ontology-deleted-banner')).toHaveTextContent('삭제되었습니다.');
    await user.keyboard('{Escape}');
    // 0건이면 콤보가 없다 — 폴링 응답처럼 목록을 다시 받는다
    stage = 'other';
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['ontologies'] }); });
    await waitFor(() =>
      expect(screen.getByTestId('ontology-deleted-banner')).toHaveTextContent(
        `보고 있던 지식 모델(${domain1})이 삭제되어 다른 지식 모델을 표시합니다.`,
      ),
    );
  });

  it('배너가 뜬 뒤 콤보로 직접 고르면 배너가 사라진다', async () => {
    // 폴백으로 보이는 온톨로지(2)를 다시 고르면 변경이 아니라 무동작이라, 다른 온톨로지(3)를 하나 더 둔다
    const third = { ...all.find((o) => o.id === 2)!, id: 3, domain: '세 번째 모델' };
    const list = [...all, third];
    let deleted = false;
    const { user } = renderOntology('explore', {
      handlers: ontologyHandlers({
        summaries: () => (deleted ? list.filter((o) => o.id !== 1) : list),
      }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    deleted = true;
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await screen.findByTestId('ontology-deleted-banner');
    // 콤보가 열린 채이므로 항목을 바로 고른다
    await user.click(await screen.findByRole('option', { name: /세 번째 모델/ }));
    await waitFor(() => expect(screen.queryByTestId('ontology-deleted-banner')).not.toBeInTheDocument());
  });

  it('배너가 뜬 뒤 주소 이동(뒤로가기·앱 안 링크)으로 다른 온톨로지로 옮기면 배너가 사라진다(WD-1715 리뷰 후속 2)', async () => {
    const third = { ...all.find((o) => o.id === 2)!, id: 3, domain: '세 번째 모델' };
    const list = [...all, third];
    let deleted = false;
    const { user, location } = renderOntology('explore', {
      handlers: ontologyHandlers({ summaries: () => (deleted ? list.filter((o) => o.id !== 1) : list) }),
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    deleted = true;
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await screen.findByTestId('ontology-deleted-banner');
    await user.keyboard('{Escape}');
    // 주소 정규화가 지워진 id 를 폴백(2)으로 고쳐도 배너는 남는다 — 안내를 띄울 때 이미 보여 주던 온톨로지다
    await waitFor(() => expect(location()).toContain('ontology=2'));
    expect(screen.getByTestId('ontology-deleted-banner')).toBeInTheDocument();

    // 콤보가 아니라 주소 이동으로 다른 온톨로지(3)로 옮긴다
    act(() => {
      window.history.pushState(null, '', '/knowledge-graph/explore?ontology=3');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.queryByTestId('ontology-deleted-banner')).not.toBeInTheDocument());
    expect(location()).toContain('ontology=3');
  });

  it('없는 id 로 진입하면 무효 요청 배너만 뜨고 삭제 배너는 없다', async () => {
    renderOntology('explore', { handlers: ontologyHandlers(), search: '?ontology=999' });
    expect(await screen.findByTestId('ontology-request-missing-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('ontology-deleted-banner')).not.toBeInTheDocument();
  });

  it('이 세션의 관리 창에서 보던 온톨로지를 지우면 삭제 배너를 띄우지 않는다', async () => {
    // 스스로 지운 것은 이미 알고 있어 「다른 세션의 삭제」 안내가 거짓이 된다(WD-1715 리뷰 후속)
    const list = all.map((o) => (o.id === 1 ? { ...o, datasetCount: 0 } : o));
    let deleted = false;
    const { user, location } = renderOntology('explore', {
      handlers: [
        http.delete('/api/v1/ontology/:id', () => {
          deleted = true;
          return new HttpResponse(null, { status: 204 });
        }),
        ...ontologyHandlers({ summaries: () => (deleted ? list.filter((o) => o.id !== 1) : list) }),
      ],
    });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    await user.click(screen.getByRole('combobox', { name: '지식 모델 선택' }));
    await user.click(await screen.findByRole('option', { name: /지식 모델 관리/ }));
    const dialog = await screen.findByTestId('ontology-manage-dialog');
    const row = within(dialog).getByRole('row', { name: new RegExp(domain1) });
    await user.click(within(row).getByRole('button', { name: '삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /^삭제$/ }));
    // 목록이 다시 와 다른 온톨로지로 넘어갔는데도 배너가 없다
    await waitFor(() => expect(location()).toContain('ontology=2'));
    expect(screen.queryByTestId('ontology-deleted-banner')).not.toBeInTheDocument();
  });
});
