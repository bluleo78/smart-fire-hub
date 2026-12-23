import type { Page } from '@playwright/test';

import { createOntologyGraph, ONTOLOGY_GRAPH_NODE_KEYS } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1745 인스펙터를 연 채 다른 노드로 옮길 때의 초점.
 *
 * 캔버스의 실제 마우스 클릭이 초점을 어디에 두는지, 관계 버튼이 재사용될 때 초점이 어디에 남는지는
 * happy-dom 이 재지 못해 @input E2E 로 남긴다.
 */

/** 키보드 대체 목록에서 주어진 노드를 Enter 로 열고 인스펙터를 돌려준다. */
async function openFromList(page: Page, key: string) {
  // 초점 복원은 docked(≥768px) 분기에서만 동작한다.
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAdminAuth(page);
  await setupOntologyMocks(page);

  const graph = createOntologyGraph();
  const index = graph.nodes.findIndex((n) => n.key === key);

  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));

  const items = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]');
  await items.first().focus();
  for (let i = 0; i < index; i++) await page.keyboard.press('ArrowDown');
  const trigger = items.nth(index);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');

  const drawer = page.getByTestId('node-detail-drawer');
  await expect(drawer.getByText(key, { exact: true })).toBeVisible();
  return { drawer, trigger };
}

/**
 * 후보 노드 중 하나를 실제 마우스 좌표로 누르고 그 key 를 돌려준다.
 * 배치가 무작위이고 초점을 받은 노드 목록이 캔버스 위에 겹쳐 뜨므로, 좌표의 맨 위 요소가 캔버스인 노드를 고른다
 * (목록에 가린 좌표를 누르면 캔버스가 아니라 목록 버튼이 눌린다). 인스펙터가 열리면 캔버스 폭이 줄어 노드가 움직이므로,
 * 좌표가 두 번 연속 같아진 뒤에 누른다.
 */
async function clickCanvasNode(page: Page, candidates: string[]) {
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

  const readPoint = () =>
    page.evaluate((keys) => {
      const cy = (
        window as unknown as {
          __ontologyCy: {
            getElementById: (id: string) => { renderedPosition(): { x: number; y: number } };
            container: () => { getBoundingClientRect(): { left: number; top: number } };
          };
        }
      ).__ontologyCy;
      const box = cy.container().getBoundingClientRect();
      for (const key of keys) {
        const r = cy.getElementById(key).renderedPosition();
        const x = box.left + r.x;
        const y = box.top + r.y;
        const el = document.elementFromPoint(x, y);
        if (el?.tagName === 'CANVAS' && el.closest('[data-testid="instance-graph"]')) {
          return { key, x: Math.round(x), y: Math.round(y) };
        }
      }
      return null;
    }, candidates);

  // 첫 비교도 200ms 간격을 두도록 null 에서 시작한다.
  let point: Awaited<ReturnType<typeof readPoint>> = null;
  await expect
    .poll(async () => {
      const next = await readPoint();
      const stable = !!next && JSON.stringify(next) === JSON.stringify(point);
      point = next;
      return stable;
    }, { intervals: [200] })
    .toBe(true);
  await page.mouse.click(point!.x, point!.y);
  return point!.key;
}

test.describe('인스펙터를 연 채 다른 노드로 옮길 때 초점 (WD-1745)', { tag: ['@input'] }, () => {
  test('캔버스에서 다른 노드를 누른 뒤 닫으면 옛 항목이 아니라 「그래프 탐색」 탭으로 간다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger } = await openFromList(page, ONTOLOGY_GRAPH_NODE_KEYS.building);

    const { building, ...others } = ONTOLOGY_GRAPH_NODE_KEYS;
    const clicked = await clickCanvasNode(page, Object.values(others));
    await expect(drawer.getByText(clicked, { exact: true })).toBeVisible();
    await expect(drawer.getByText(building, { exact: true })).toHaveCount(0);

    // 클릭 직후 초점은 갈 곳 없이 떨어진 상태(body·본문 main)여야 한다 — 목록 항목이나 다른 요소에 남으면 전제가 깨진다.
    const active = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? `${el.tagName}#${el.id}` : 'null';
    });
    expect(active).toMatch(/^(BODY#|MAIN#main-content)/);

    await drawer.getByRole('button', { name: '닫기' }).click();

    await expect(drawer).toHaveCount(0);
    await expect(trigger).not.toBeFocused();
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toBeFocused();
  });

  test('새 노드에도 같은 자리에 버튼이 있는 관계를 눌러도 초점은 패널이 받는다', async ({
    authenticatedPage: page,
  }) => {
    // 첫 화재와 강남타워는 둘 다 첫 줄이 나가는 관계라, 버튼을 재사용하면 초점이 다른 대상의 버튼에 남는다.
    const { drawer } = await openFromList(page, ONTOLOGY_GRAPH_NODE_KEYS.incident1);

    await drawer.getByRole('button', { name: '강남타워' }).focus();
    await page.keyboard.press('Enter');

    await expect(drawer.getByText(ONTOLOGY_GRAPH_NODE_KEYS.building, { exact: true })).toBeVisible();
    await expect(drawer).toBeFocused();
    await expect(drawer).toHaveAccessibleName('강남타워 상세');
  });
});
