import { createGraphSyncStatus } from '../../factories/ontology.factory';
import { mockGraphSyncs, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * (WD-1834) 그래프 탐색의 「원본 데이터 변경 반영」 배너 — 자리·줄바꿈(기하)과 「다시 시도」 뒤의 초점.
 * 문구·상태 전환·그래프 다시 받기는 vitest(ontology-explore-sync.test.tsx)가 본다.
 */
test.describe('그래프 반영 상태 배너 (WD-1834)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
  });

  test('1280px 에서 배너 글은 한 줄이고 도구 모음 아래·캔버스 위에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mockGraphSyncs(
      page,
      [11, 12, 13].map((datasetId) => createGraphSyncStatus({ datasetId, state: 'SYNCING' })),
    );
    await page.goto('/knowledge-graph/explore');

    const text = page.getByText('원본 데이터 변경 반영 중 — 화재 출동 내역 외 2개');
    await expect(text).toBeVisible({ timeout: 20_000 });
    const canvas = page.getByTestId('instance-graph');
    await expect(canvas).toBeVisible();

    const { height, lineHeight } = await text.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
    }));
    expect(height).toBeLessThan(lineHeight * 1.5);

    const toolbarBottom = await page.locator('h1').evaluate((h1) => h1.closest('div')!.getBoundingClientRect().bottom);
    const banner = (await page.getByTestId('graph-sync-banner').boundingBox())!;
    const graph = (await canvas.boundingBox())!;
    expect(banner.y).toBeGreaterThanOrEqual(toolbarBottom - 1);
    expect(banner.y + banner.height).toBeLessThanOrEqual(graph.y + 1);
  });

  test('390px 에서 띄어쓰기 없는 긴 이름의 실패 배너가 넘치지 않고 「다시 시도」가 화면 안에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockGraphSyncs(page, [createGraphSyncStatus({ state: 'FAILED', datasetName: '가'.repeat(60) })]);
    await page.goto('/knowledge-graph/explore');

    const banner = page.getByTestId('graph-sync-banner');
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible({ timeout: 20_000 });

    for (const root of [page.locator('html'), banner, page.getByTestId('graph-sync-failed')]) {
      const { scrollWidth, clientWidth } = await root.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    }
    const box = (await retry.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
  });

  test('키보드로 「다시 시도」를 누르면 단추가 사라진 뒤 초점이 「그래프 탐색」 탭에 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    let status = createGraphSyncStatus({ state: 'FAILED' });
    await mockGraphSyncs(page, () => [status]);
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/11/graph-sync/retry',
      (route) => {
        status = createGraphSyncStatus({ state: 'SYNCING' });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(status) });
      },
    );
    await page.goto('/knowledge-graph/explore');

    const retry = page.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    await retry.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('graph-sync-syncing')).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toBeFocused();
  });
});
