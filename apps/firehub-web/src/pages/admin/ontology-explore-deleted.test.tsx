import { screen, waitFor, within } from '@testing-library/react';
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
import { createOntologyGraph } from '../../../e2e/factories/ontology.factory';
import { expectNodeCount, renderOntology } from './ontologyTest.test-helpers';

const GRAPH = createOntologyGraph();

describe('온톨로지 탐색 — 삭제 감지 재조회(WD-1715)', () => {
  it('콤보를 열면 목록을 다시 받는다', async () => {
    const record: OntologyRecord = {};
    const { user } = renderOntology('explore', { handlers: ontologyHandlers({ record }) });
    await expectNodeCount('instance-graph', GRAPH.nodes.length);
    const before = record.listCalls ?? 0;
    await user.click(screen.getByRole('combobox', { name: '온톨로지 선택' }));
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
    await user.click(screen.getByRole('combobox', { name: '온톨로지 선택' }));
    const banner = await screen.findByTestId('ontology-deleted-banner');
    expect(banner).toHaveTextContent(`보고 있던 온톨로지(${domain1})가 삭제되어 다른 온톨로지를 표시합니다.`);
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
    await user.click(screen.getByRole('combobox', { name: '온톨로지 선택' }));
    expect(await screen.findByTestId('ontology-deleted-banner')).toHaveTextContent(
      `보고 있던 온톨로지(${domain1})가 삭제되었습니다.`,
    );
    expect(await screen.findByText('아직 지식 모델이 없습니다')).toBeInTheDocument();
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
    await user.click(screen.getByRole('combobox', { name: '온톨로지 선택' }));
    await screen.findByTestId('ontology-deleted-banner');
    // 콤보가 열린 채이므로 항목을 바로 고른다
    await user.click(await screen.findByRole('option', { name: /세 번째 모델/ }));
    await waitFor(() => expect(screen.queryByTestId('ontology-deleted-banner')).not.toBeInTheDocument());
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
    await user.click(screen.getByRole('combobox', { name: '온톨로지 선택' }));
    await user.click(await screen.findByRole('option', { name: /온톨로지 관리/ }));
    const dialog = await screen.findByTestId('ontology-manage-dialog');
    const row = within(dialog).getByRole('row', { name: new RegExp(domain1) });
    await user.click(within(row).getByRole('button', { name: '삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /^삭제$/ }));
    // 목록이 다시 와 다른 온톨로지로 넘어갔는데도 배너가 없다
    await waitFor(() => expect(location()).toContain('ontology=2'));
    expect(screen.queryByTestId('ontology-deleted-banner')).not.toBeInTheDocument();
  });
});
