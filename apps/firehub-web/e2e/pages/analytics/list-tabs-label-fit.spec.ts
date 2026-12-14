import type { Page } from '@playwright/test';

import {
  mockAnalyticsAdminPermissions,
  setupChartListMocks,
  setupDashboardListMocks,
  setupQueryListMocks,
} from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupGeometryDatasetDetailMocks } from '../../fixtures/dataset.fixture';

/**
 * 목록 페이지 탭 라벨 폭 회귀 (WD-1356)
 * - 공용 TabsTrigger 가 flex-1(basis 0)이라 w-fit 목록 폭을 균등 분할해 긴 라벨이 칸 밖으로 넘쳤다.
 * - 각 탭의 글자 오른쪽 끝이 버튼 오른쪽 끝을 넘지 않는지 실제 레이아웃으로 측정한다.
 * - 리뷰 후속: 320px(max-sm 줄바꿈)에서는 grow 를 꺼 둘째 줄 탭이 줄 전체 폭으로 늘지 않는지,
 *   가로 스크롤 탭 목록(공간 데이터셋 상세 640px — overflow-x-auto 가 실제로 넘침)에서도 라벨이 칸 안에 드는지 함께 잰다.
 */
async function measureTabs(page: Page) {
  // 화면의 첫 탭 목록(페이지 주 탭)만 잰다 — 패널·하위 블록의 다른 탭 목록이 섞이지 않게(리뷰 후속)
  // 웹폰트가 늦게 붙으면 글자 폭이 바뀌므로 폰트 적용 뒤에 잰다(WD-650 과 같은 이유)
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() =>
    Array.from(document.querySelector('[role=tablist]')?.querySelectorAll('[role=tab]') ?? []).map((tab) => {
      const box = tab.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(tab);
      const text = range.getBoundingClientRect();
      return { label: (tab.textContent ?? '').trim(), w: box.width, textW: text.width, right: box.right, spill: text.right - box.right };
    }),
  );
}

type TabBox = Awaited<ReturnType<typeof measureTabs>>[number];

/**
 * 칸이 라벨을 감싸되(넘침 없음) 라벨 폭 + 안쪽 여백(px-3·테두리 ≈ 26px, 반올림 여유 2px)이나
 * 최소 72px(min-w-[72px]) 보다 넓어지지 않는지 본다 — 줄바꿈·가로 스크롤 목록에서 grow 로 늘어난 칸을 잡는다.
 */
function expectTabHugsLabel(t: TabBox) {
  expect(t.spill, `${t.label} 넘침`).toBeLessThanOrEqual(0.5);
  expect(t.w, `${t.label} 폭`).toBeLessThanOrEqual(Math.max(72, t.textW + 28));
}

const CASES = [
  { path: '/analytics/queries', setup: setupQueryListMocks },
  { path: '/analytics/charts', setup: setupChartListMocks },
  { path: '/analytics/dashboards', setup: setupDashboardListMocks },
];

// 탭 라벨 폭·넘침은 실제 레이아웃을 재야 알 수 있어 happy-dom 으로 옮기지 않는다 — 전부 @layout
test.describe('목록 탭 라벨이 탭 버튼 안에 들어온다 (WD-1356)', { tag: '@layout' }, () => {
  for (const { path, setup } of CASES) {
    test(`${path} 의 모든 탭 라벨이 버튼 안에 들어온다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await setup(page);
      // 「워크스페이스 전체」 탭은 analytics:admin 에게만 보인다(WD-199)
      await mockAnalyticsAdminPermissions(page);
      await page.goto(path);
      await expect(page.getByRole('tab', { name: '워크스페이스 전체' })).toBeVisible();

      for (const t of await measureTabs(page)) {
        expect(t.spill, `${t.label} 넘침`).toBeLessThanOrEqual(0.5);
        expect(t.w, `${t.label} 최소 폭`).toBeGreaterThanOrEqual(72);
      }
    });
  }

  // 탭 줄바꿈 폭(max-sm) — 칸은 라벨을 감싸되(넘침 없음) 라벨 폭 + 안쪽 여백(px-3·테두리 ≈ 26px)이나 최소 72px 보다 넓어지지 않고,
  // 화면 오른쪽 밖으로 나가지 않는다. grow 가 켜져 있으면 둘째 줄의 「워크스페이스 전체」가 줄 전체(266px)로 늘었다.
  for (const { path, setup } of CASES) {
    test(`320px 에서 ${path} 탭이 라벨 폭을 감싸고 줄 전체로 늘지 않는다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await setup(page);
      await mockAnalyticsAdminPermissions(page);
      await page.goto(path);
      await expect(page.getByRole('tab', { name: '워크스페이스 전체' })).toBeVisible();

      for (const t of await measureTabs(page)) {
        expectTabHugsLabel(t);
        expect(t.right, `${t.label} 오른쪽 끝`).toBeLessThanOrEqual(320);
      }
    });
  }

  // 가로 스크롤 탭 목록(overflow-x-auto) — 지도 탭까지 8개인 공간 데이터셋을 640px 에서 열면 목록이 실제로 넘쳐 스크롤된다
  // (dataset-detail-tabs-scroll 과 같은 경우). 스크롤되는 동안에도 칸은 라벨을 감싸고 라벨 폭 이상으로 늘지 않는다.
  test('데이터셋 상세 가로 스크롤 탭 목록(640px)에서도 라벨이 칸 안에 든다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 640, height: 900 });
    await grantDatasetPermissions(page);
    await setupGeometryDatasetDetailMocks(page);
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('tab', { name: '정보' })).toBeVisible();

    // 이 경우가 정말 일어나는지 먼저 본다 — 목록이 넘치지 않으면 스크롤 배치를 잰 것이 아니다
    const tablist = page.getByRole('tablist').first();
    expect(await tablist.evaluate((el) => el.scrollWidth - el.clientWidth), '탭 목록 가로 넘침').toBeGreaterThan(0);

    const tabs = await measureTabs(page);
    expect(tabs.length).toBeGreaterThanOrEqual(8);
    for (const t of tabs) expectTabHugsLabel(t);
    // 페이지 자체는 가로로 넘치지 않는다 — 넘침은 목록 안 스크롤로 흡수한다(SC 1.4.10)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(640);
  });
});
