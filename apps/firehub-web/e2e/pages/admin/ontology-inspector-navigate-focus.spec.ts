import type { Locator, Page } from '@playwright/test';

import { createOntologyGraph, ONTOLOGY_GRAPH_NODE_KEYS } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1745 인스펙터를 연 채 다른 노드로 옮길 때의 초점.
 *
 * 캔버스의 실제 마우스 클릭이 초점을 어디에 두는지, 관계 버튼이 재사용될 때 초점이 어디에 남는지는
 * happy-dom 이 재지 못해 @input E2E 로 남긴다. WD-1749 의 좁은 화면 모달 닫기 복원도 여기서 함께 잰다.
 */

const DOCKED = { width: 1440, height: 900 };
// 768px 미만 — 인스펙터가 도킹 패널이 아니라 모달로 뜬다(WD-1749).
const NARROW = { width: 700, height: 900 };

/** 키보드 대체 목록에서 주어진 노드를 Enter 로 열고 인스펙터를 돌려준다. */
async function openFromList(page: Page, key: string, viewport = DOCKED, viaModelTab = false) {
  // 기본은 도킹 패널이 뜨는 폭. 좁은 화면(모달) 시나리오는 NARROW 를 넘긴다(WD-1749).
  await page.setViewportSize(viewport);
  await setupAdminAuth(page);
  await setupOntologyMocks(page);

  const graph = createOntologyGraph();
  const index = graph.nodes.findIndex((n) => n.key === key);

  if (viaModelTab) {
    // 뒤로 가기가 「지식 모델」 탭으로 돌아가도록 탭으로 들어온다(WD-1749).
    await page.goto('/knowledge-graph/model');
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
  } else {
    await page.goto('/knowledge-graph/explore');
  }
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

/** 건물이 아닌 노드를 캔버스에서 눌러 열고, 인스펙터가 건물에서 그 노드로 바뀐 것까지 확인한다. */
async function openOtherNodeOnCanvas(page: Page, drawer: Locator) {
  const { building, ...others } = ONTOLOGY_GRAPH_NODE_KEYS;
  const clicked = await clickCanvasNode(page, Object.values(others));
  await expect(drawer.getByText(clicked, { exact: true })).toBeVisible();
  await expect(drawer.getByText(building, { exact: true })).toHaveCount(0);
}

test.describe('인스펙터를 연 채 다른 노드로 옮길 때 초점 (WD-1745)', { tag: ['@input'] }, () => {
  test('캔버스에서 다른 노드를 누른 뒤 닫으면 옛 항목이 아니라 「그래프 탐색」 탭으로 간다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger } = await openFromList(page, ONTOLOGY_GRAPH_NODE_KEYS.building);

    await openOtherNodeOnCanvas(page, drawer);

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

/**
 * 좁은 화면에서 목록으로 건물을 열었다가 닫은 뒤(초점 이력에 그 항목이 남는다) 캔버스를 눌러 다른 노드를 연다.
 * 캔버스 클릭은 실제 마우스여야 한다 — 직전에 누른 요소를 트리거로 잡는 공용 복원 훅까지 함께 걸리기 때문이다.
 */
async function openFromCanvasAfterList(page: Page, viaModelTab = false) {
  const { drawer, trigger } = await openFromList(page, ONTOLOGY_GRAPH_NODE_KEYS.building, NARROW, viaModelTab);
  await drawer.getByRole('button', { name: '닫기' }).click();
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // 초점을 받은 노드 목록은 좁은 화면에서 캔버스를 덮으므로 초점을 거둬 접는다.
  await trigger.evaluate((el: HTMLElement) => el.blur());
  await expect(trigger).not.toBeFocused();

  await openOtherNodeOnCanvas(page, drawer);
  return { drawer, trigger };
}

/** 인스펙터를 연 채 화면을 넓혀 모달이 도킹 패널로 바뀔 때까지 기다린다. */
async function widenToDocked(page: Page) {
  // 넓히기 전에 정말 모달이었는지 먼저 본다 — 아니면 폭 전환 없이도 아래 단언이 통과한다.
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.setViewportSize(DOCKED);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('aside[data-testid="node-detail-drawer"]')).toBeVisible();
}

test.describe('좁은 화면 인스펙터를 닫을 때 초점 (WD-1749)', { tag: ['@input'] }, () => {
  for (const method of ['「닫기」', 'Esc'] as const) {
    test(`목록에서 노드를 열고 닫은 뒤 캔버스로 다른 노드를 열어 ${method} 로 닫으면 「그래프 탐색」 탭으로 간다`, async ({
      authenticatedPage: page,
    }) => {
      const { drawer, trigger } = await openFromCanvasAfterList(page);
      await expect(page.getByRole('dialog')).toBeVisible();

      if (method === 'Esc') await page.keyboard.press('Escape');
      else await drawer.getByRole('button', { name: '닫기' }).click();

      await expect(drawer).toHaveCount(0);
      await expect(page.getByRole('tab', { name: '그래프 탐색' })).toBeFocused();
      await expect(trigger).not.toBeFocused();
    });
  }

  // 탭을 마우스로 누를 때 이력이 두 번 쌓이거나, 사라진 모달이 「그래프 탐색」 탭에 초점을 주면(초점만 받아도 선택되는 탭)
  // 뒤로 가기를 눌러도 이 탭에 머문다.
  for (const [how, open] of [
    ['목록', (page: Page) => openFromList(page, ONTOLOGY_GRAPH_NODE_KEYS.building, NARROW, true)],
    ['캔버스', (page: Page) => openFromCanvasAfterList(page, true)],
  ] as const) {
    test(`${how}에서 연 채 뒤로 가면 「지식 모델」 탭에 머문다`, async ({ authenticatedPage: page }) => {
      const { drawer } = await open(page);
      await expect(page.getByRole('dialog')).toBeVisible();

      await page.goBack();

      await expect(drawer).toHaveCount(0);
      // 초점 복원은 모달이 사라진 다음 프레임에 돈다 — 그 뒤에도 주소가 그대로인지 본다.
      await page.waitForTimeout(500);
      await expect(page).toHaveURL(/\/knowledge-graph\/model/);
      await expect(page.getByRole('tab', { name: '지식 모델' })).toHaveAttribute('aria-selected', 'true');
    });
  }

  test('캔버스로 연 채 넓혀 「닫기」를 누르면 옛 항목이 아니라 「그래프 탐색」 탭으로 간다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger } = await openFromCanvasAfterList(page);
    await widenToDocked(page);
    // 닫지 않았으므로 초점은 이어서 보이는 도킹 패널에 있어야 한다.
    await expect(drawer).toBeFocused();

    await drawer.getByRole('button', { name: '닫기' }).click();

    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toBeFocused();
    await expect(trigger).not.toBeFocused();
  });

  test('목록에서 연 채 넓혀 「닫기」를 누르면 그 항목으로 돌아간다', async ({ authenticatedPage: page }) => {
    const { drawer, trigger } = await openFromList(page, ONTOLOGY_GRAPH_NODE_KEYS.building, NARROW);
    await widenToDocked(page);
    // 닫지 않았으므로 초점은 이어서 보이는 도킹 패널에 있어야 한다.
    await expect(drawer).toBeFocused();

    await drawer.getByRole('button', { name: '닫기' }).click();

    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});
