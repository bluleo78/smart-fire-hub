import type { Page } from '@playwright/test';

import { createOntologyGraph, ONTOLOGY_GRAPH_NODE_KEYS } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleLine, expectWrapped } from '../../fixtures/long-name-layout';

/**
 * WD-1724 긴 노드 이름 인스펙터 넘침 — 공백 없는 긴 이름·다른 표기·속성이 그래프 탐색 인스펙터를
 * 가로로 넘치게 하던 결함의 회귀 시험. 넘침·폭은 happy-dom 이 재지 못하는 기하라 @layout E2E 로 남긴다.
 */
const LONG_NAME = 'L'.repeat(300);

/** building 노드에 긴 이름·다른 표기·속성을 실은 기본 그래프. */
function longNameGraph() {
  const graph = createOntologyGraph();
  const nodes = graph.nodes.map((n) =>
    n.key === ONTOLOGY_GRAPH_NODE_KEYS.building
      ? { ...n, name: LONG_NAME, aliases: ['A'.repeat(300)], properties: { ['K'.repeat(120)]: 'P'.repeat(500) } }
      : n,
  );
  return { ...graph, nodes };
}

/** graph(기본 longNameGraph)로 탐색 화면을 열고 key 노드의 인스펙터를 연다. */
async function openInspector(page: Page, key: string, graph = longNameGraph()) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAdminAuth(page);
  await setupOntologyMocks(page);

  const { nodes } = graph;
  await mockOntologyGraph(page, graph);

  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(nodes.length));

  // 키보드 대체 목록의 순서는 graph.nodes 와 같다 — 항목에 초점을 두고 Enter 로 연다.
  const items = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]');
  await items.first().focus();
  const index = nodes.findIndex((n) => n.key === key);
  for (let i = 0; i < index; i++) await page.keyboard.press('ArrowDown');
  await expect(items.nth(index)).toBeFocused();
  await page.keyboard.press('Enter');

  const drawer = page.getByTestId('node-detail-drawer');
  await expect(drawer).toBeVisible();
  return drawer;
}

test.describe('긴 이름 노드 인스펙터 넘침 (WD-1724)', { tag: ['@layout'] }, () => {
  test('도킹 패널(1440×900)은 긴 이름·표기·속성을 줄바꿈해 전체를 보인다', async ({ authenticatedPage: page }) => {
    const drawer = await openInspector(page, ONTOLOGY_GRAPH_NODE_KEYS.building);

    await expectWrapped(drawer);
    // 말줄임(truncate)도 toBeVisible 은 통과하므로, 이름이 여러 줄로 감겨 전체가 보이는지는 높이로 확인한다.
    const name = await drawer.getByText(LONG_NAME, { exact: true }).boundingBox();
    expect(name!.height).toBeGreaterThan(60);
    const dd = await drawer.getByTestId('node-properties').locator('dd').boundingBox();
    expect(dd!.width).toBeGreaterThan(100); // 긴 속성 이름이 값 칸을 누르지 않는다
  });

  test('관계 상대 이름이 길어도 관계 라벨은 한 줄', async ({ authenticatedPage: page }) => {
    const drawer = await openInspector(page, ONTOLOGY_GRAPH_NODE_KEYS.incident1);

    await expectWrapped(drawer);
    await expectSingleLine(drawer.getByText('→ OCCURRED_AT →', { exact: true }));
  });

  test('상대 이름이 짧으면 20자대 관계 이름도 한 줄', async ({ authenticatedPage: page }) => {
    const base = createOntologyGraph();
    const graph = {
      nodes: base.nodes.map((n) => (n.key === ONTOLOGY_GRAPH_NODE_KEYS.building ? { ...n, name: 'A동' } : n)),
      edges: base.edges.map((e) => ({ ...e, type: 'RESPONSIBLE_ORGANIZATION' })),
    };
    const drawer = await openInspector(page, ONTOLOGY_GRAPH_NODE_KEYS.incident1, graph);

    await expectWrapped(drawer);
    await expectSingleLine(drawer.getByText('→ RESPONSIBLE_ORGANIZATION →', { exact: true }).first());
  });

  test('좁은 화면 모달(390×844)도 넘치지 않는다', async ({ authenticatedPage: page }) => {
    // 넓은 폭에서 연 뒤 줄여 모달로 전환한다. 모달 제목 줄은 Dialog 가 이미 감으므로 관계 행이 긴 incident1 을 본다.
    const drawer = await openInspector(page, ONTOLOGY_GRAPH_NODE_KEYS.incident1);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('dialog')).toBeVisible();

    await expectWrapped(drawer);
  });
});
