import type { Page } from '@playwright/test';

import { createOntologyGraph, ONTOLOGY_GRAPH_NODE_KEYS } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectWrapped } from '../../fixtures/long-name-layout';

/**
 * WD-1748 이름 검색·타입 필터로 숨은 노드의 안내와 「그래프에서 보기」.
 *
 * 문구·조건은 vitest(ontology-explore.test.tsx)가 본다. 여기는 happy-dom 이 재지 못하는 것만 —
 * 실제 캔버스의 선택·가운데 이동, 버튼이 사라진 뒤의 초점, 좁은 화면의 가로 넘침.
 */

const DOCKED = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const { building, equipment } = ONTOLOGY_GRAPH_NODE_KEYS;

// 공백 없는 60자 이름 — 검색어로 써서 안내의 까닭 줄이 좁은 화면을 가로로 넘치지 않는지 본다.
const LONG_NAME = '가나다라마바사아자차'.repeat(6);
const LONG_KEY = 'building:long';

/** 탐색 화면을 열고 그래프가 다 그려질 때까지 기다린다. */
async function openExplore(page: Page, graph = createOntologyGraph()) {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, graph);
  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));
}

/** 키보드 대체 목록에서 이름이 맞는 항목을 Enter 로 열고 인스펙터를 돌려준다. */
async function openFromList(page: Page, name: string, key: string) {
  const items = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]');
  await items.filter({ hasText: name }).focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByTestId('node-detail-drawer');
  await expect(drawer.getByText(key, { exact: true })).toBeVisible();
  return drawer;
}

/**
 * 캔버스의 노드 상태 — 선택·보임과 캔버스 가운데에서 떨어진 거리(px).
 * 거리는 라벨을 포함한 상자의 중심으로 잰다 — cytoscape 의 center 가 그 상자를 가운데에 놓아, 노드 점만 재면 라벨 높이만큼 어긋난다.
 */
function canvasNode(page: Page, key: string) {
  return page.evaluate((id) => {
    const cy = (
      window as unknown as {
        __ontologyCy: {
          width: () => number;
          height: () => number;
          getElementById: (id: string) => {
            selected: () => boolean;
            visible: () => boolean;
            renderedBoundingBox: () => { x1: number; y1: number; w: number; h: number };
          };
        };
      }
    ).__ontologyCy;
    const node = cy.getElementById(id);
    const box = node.renderedBoundingBox();
    const offCenter = Math.hypot(box.x1 + box.w / 2 - cy.width() / 2, box.y1 + box.h / 2 - cy.height() / 2);
    return { selected: node.selected(), visible: node.visible(), offCenter };
  }, key);
}

/** 노드 점의 화면 좌표에서 맨 위에 있는 것 — 노드 목록이 덮었으면 'list', 캔버스 영역이면 'canvas'. */
function topElementAtNode(page: Page, key: string) {
  return page.evaluate((id) => {
    const cy = (
      window as unknown as {
        __ontologyCy: {
          container: () => HTMLElement;
          getElementById: (id: string) => { renderedPosition: () => { x: number; y: number } };
        };
      }
    ).__ontologyCy;
    const container = cy.container();
    const rect = container.getBoundingClientRect();
    const { x, y } = cy.getElementById(id).renderedPosition();
    const top = document.elementFromPoint(rect.left + x, rect.top + y);
    if (top?.closest('[data-testid="instance-graph-node-list"]')) return 'list';
    return top && container.contains(top) ? 'canvas' : 'other';
  }, key);
}

/** 「강남」 검색 → 강남타워 → 관계로 검색에 걸리는 스프링클러설비까지. */
async function openHiddenEquipment(page: Page) {
  await page.setViewportSize(DOCKED);
  await openExplore(page);
  await page.getByPlaceholder('이름 검색').fill('강남');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '2');
  const drawer = await openFromList(page, '강남타워', building);
  await drawer.getByRole('button', { name: '스프링클러설비' }).focus();
  await page.keyboard.press('Enter');
  await expect(drawer.getByText(equipment, { exact: true })).toBeVisible();
  await expect(drawer.getByText('그래프에 숨겨진 노드')).toBeVisible();
  return drawer;
}

test.describe('그래프에 숨은 노드의 상세 (WD-1748)', () => {
  test('「그래프에서 보기」를 키보드로 누르면 검색이 풀리고 그 노드가 가운데에서 선택되며 초점은 패널에 남는다', { tag: ['@input'] }, async ({
    authenticatedPage: page,
  }) => {
    const drawer = await openHiddenEquipment(page);

    await drawer.getByRole('button', { name: '그래프에서 보기' }).focus();
    await page.keyboard.press('Enter');

    await expect(page.getByPlaceholder('이름 검색')).toHaveValue('');
    await expect(drawer.getByText('그래프에 숨겨진 노드')).toHaveCount(0);
    await expect(drawer).toBeFocused();
    await expect
      .poll(async () => {
        const node = await canvasNode(page, equipment);
        return node.selected && node.offCenter <= 5;
      })
      .toBe(true);
  });

  test('버튼 대신 검색을 직접 지워도 열린 노드가 캔버스에서 선택된다', { tag: ['@input'] }, async ({
    authenticatedPage: page,
  }) => {
    await openHiddenEquipment(page);

    await page.getByPlaceholder('이름 검색').fill('');

    await expect.poll(async () => (await canvasNode(page, equipment)).selected).toBe(true);
  });

  test('좁은 화면에서는 긴 검색어에도 넘치지 않고, 버튼을 누르면 모달을 닫고 그 노드를 가운데 보인다', { tag: ['@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize(NARROW);
    const base = createOntologyGraph();
    await openExplore(page, {
      nodes: [...base.nodes, { key: LONG_KEY, type: 'Building', name: LONG_NAME, sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 }],
      edges: [...base.edges, { subjectKey: LONG_KEY, type: 'NEAR', objectKey: building }],
    });
    await page.getByPlaceholder('이름 검색').fill(LONG_NAME);
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');
    const drawer = await openFromList(page, LONG_NAME, LONG_KEY);
    await drawer.getByRole('button', { name: '강남타워' }).click();

    const notice = drawer.getByTestId('node-hidden-notice');
    await expect(notice).toContainText(LONG_NAME);
    await expectWrapped(notice);
    await expectWrapped(page.getByRole('dialog'));

    await drawer.getByRole('button', { name: '그래프에서 보기' }).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect
      .poll(async () => {
        const node = await canvasNode(page, building);
        return node.visible && node.offCenter <= 5;
      })
      .toBe(true);
    // 연 자리(노드 목록 항목)로 초점이 돌아가면 목록이 펼쳐져 옮겨 온 노드를 덮는다 — 탭이 받고, 노드 좌표의 맨 위는 캔버스여야 한다.
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toBeFocused();
    await expect.poll(() => topElementAtNode(page, building)).toBe('canvas');
  });

  test('목록으로 연 노드가 검색 입력으로 숨었을 때 「그래프에서 보기」만으로 그 노드를 선택해 가운데 보인다', { tag: ['@input'] }, async ({
    authenticatedPage: page,
  }) => {
    // 관계 이동을 거치지 않아 남은 이동 대기가 없다 — 버튼이 스스로 이동을 걸어야 가운데로 온다.
    await page.setViewportSize(DOCKED);
    await openExplore(page);
    const drawer = await openFromList(page, '강남타워', building);
    await page.getByPlaceholder('이름 검색').fill('누전');
    await expect(drawer.getByText('그래프에 숨겨진 노드')).toBeVisible();

    await drawer.getByRole('button', { name: '그래프에서 보기' }).focus();
    await page.keyboard.press('Enter');

    await expect
      .poll(async () => {
        const node = await canvasNode(page, building);
        return node.selected && node.offCenter <= 5;
      })
      .toBe(true);
  });
});
