import type { Page } from '@playwright/test';

import { createOntologyGraph, ONTOLOGY_GRAPH_NODE_KEYS } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { createPerfGraph } from '../../fixtures/graph-perf';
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

/** 「강남」 검색 → 강남타워 → 관계로 검색에 걸리는 스프링클러설비까지. grouped 면 검색 전에 「타입 묶기」를 켠다. */
async function openHiddenEquipment(page: Page, { grouped = false } = {}) {
  await page.setViewportSize(DOCKED);
  await openExplore(page);
  if (grouped) await turnGroupedOn(page, equipment);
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

/** 「타입 묶기」를 켜고 배치가 끝나 그 노드가 묶음 안으로 접힐 때까지 기다린다. */
async function turnGroupedOn(page: Page, key: string) {
  await page.getByRole('button', { name: '타입 묶기' }).click();
  await expect
    .poll(
      async () => {
        const layingOut = await page.getByTestId('instance-graph-laying-out').count();
        const folded = await page.evaluate(
          (id) =>
            (window as unknown as { __ontologyCy: { getElementById: (id: string) => { empty: () => boolean } } }).__ontologyCy
              .getElementById(id)
              .empty(),
          key,
        );
        return layingOut === 0 && folded;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
}

/** 버튼을 누른 뒤의 공통 상태 — 검색·묶기가 풀리고 안내가 사라지며 그 노드가 캔버스 가운데에 보인다. */
async function expectShownInCenter(page: Page, key: string, { selected }: { selected: boolean }) {
  await expect(page.getByPlaceholder('이름 검색')).toHaveValue('');
  await expect(page.getByRole('button', { name: '타입 묶기' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('node-hidden-notice')).toHaveCount(0);
  await expect
    .poll(
      async () => {
        const node = await canvasNode(page, key);
        return node.visible && node.offCenter <= 5 && (!selected || node.selected);
      },
      { timeout: 60_000 },
    )
    .toBe(true);
}

/** 요약 묶음 화면이 되는 큰 그래프(911개)의 「노드 0」과 그 관계 상대 「노드 13」. */
const LARGE_PREFIX = 'wd1808';
const LARGE_FROM = `${LARGE_PREFIX}-0`;
const LARGE_TO = `${LARGE_PREFIX}-13`;

/** 큰 그래프에서 묶기를 켜고 「노드 0」을 검색해 연 뒤 관계 「노드 13」(검색에 숨는 노드)까지 간다. */
async function openHiddenInSummary(page: Page) {
  await openExplore(
    page,
    createPerfGraph(911, 700, { types: ['Incident', 'Damage', 'Cause', 'Building', 'Equipment'], keyPrefix: LARGE_PREFIX }),
  );
  await turnGroupedOn(page, LARGE_TO);
  await page.getByPlaceholder('이름 검색').fill('노드 0');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');
  const drawer = await openFromList(page, '노드 0', LARGE_FROM);
  await drawer.getByRole('button', { name: '노드 13', exact: true }).click();
  await expect(drawer.getByText(LARGE_TO, { exact: true })).toBeVisible();
  await expect(drawer.getByText('그래프에 숨겨진 노드')).toBeVisible();
  return drawer;
}

test.describe('타입 묶기를 켠 채 「그래프에서 보기」 (WD-1808)', () => {
  test('묶기를 켜고 검색으로 숨은 노드를 보면 묶기까지 풀려 가운데에서 선택된다', { tag: ['@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    const drawer = await openHiddenEquipment(page, { grouped: true });

    await drawer.getByRole('button', { name: '그래프에서 보기' }).click();

    await expectShownInCenter(page, equipment, { selected: true });
  });

  // 검색어는 캔버스에 한 렌더 늦게 닿는다 — 「묶기 해제 + 옛 검색(0건)」 렌더에서 이동 대기가 버려지지 않아야 한다.
  test('검색 결과가 0건인 채 눌러도 그 노드가 가운데로 온다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize(DOCKED);
    await openExplore(page);
    await turnGroupedOn(page, building);
    const drawer = await openFromList(page, '강남타워', building);
    await page.getByPlaceholder('이름 검색').fill('없는이름');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '0');

    await drawer.getByRole('button', { name: '그래프에서 보기' }).click();

    await expectShownInCenter(page, building, { selected: true });
  });

  test('노드 500개가 넘는 요약 화면에서도 다시 그린 뒤 그 노드가 가운데에서 선택된다', { tag: ['@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    test.slow();
    await page.setViewportSize(DOCKED);
    const drawer = await openHiddenInSummary(page);

    await drawer.getByRole('button', { name: '그래프에서 보기' }).click();

    await expectShownInCenter(page, LARGE_TO, { selected: true });
  });

  // 좁은 화면은 버튼이 모달을 닫아 선택이 비므로, 선택과 별개로 이동이 남아 있어야 한다.
  test('좁은 화면의 요약 화면에서는 창을 닫고 그 노드를 가운데 보인다', { tag: ['@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    test.slow();
    await page.setViewportSize(NARROW);
    const drawer = await openHiddenInSummary(page);

    await drawer.getByRole('button', { name: '그래프에서 보기' }).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectShownInCenter(page, LARGE_TO, { selected: false });
  });
});
