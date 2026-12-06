import type { Page } from '@playwright/test';

import { createDataset } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';

/**
 * 툴바 한 줄의 컨트롤 7개(검색 + 필터 Select 4개 + 토글 2개)의 높이와 상단 좌표를 잰다.
 * 이름을 붙여 돌려 높이가 어긋나면 어느 컨트롤인지 바로 보이게 한다(WD-1207 자체 리뷰 지적).
 */
async function measureToolbar(page: Page) {
  const locators = {
    search: page.getByPlaceholder('데이터셋 검색...'),
    storageType: page.getByLabel('저장 방식 필터'),
    originType: page.getByLabel('출처 필터'),
    status: page.getByLabel('상태 필터'),
    securityLevel: page.getByLabel('보안 등급 필터'),
    favorite: page.getByRole('button', { name: '즐겨찾기', exact: true }),
    tempShown: page.getByRole('button', { name: '임시 데이터셋 보기', exact: true }),
  };

  const heights: Record<string, number> = {};
  const tops: Record<string, number> = {};
  for (const [name, loc] of Object.entries(locators)) {
    await expect(loc, `${name}: 툴바 컨트롤이 정확히 한 개여야 한다`).toHaveCount(1);
    const box = await loc.boundingBox();
    if (!box) throw new Error(`${name}: 툴바 컨트롤의 상자를 잴 수 없다`);
    heights[name] = Math.round(box.height);
    tops[name] = box.y;
  }
  return { heights, tops };
}

/**
 * WD-1207: 데이터셋 목록 필터 툴바 한 줄의 컨트롤 높이가 한 가지여야 한다.
 * 검색 input·4개 필터 Select 는 36px 인데 두 토글만 size="sm"(32px)이라 items-center 정렬로 위아래 어긋났다.
 */
test.describe('데이터셋 목록 — 필터 툴바 높이 통일 (WD-1207)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([createDataset({ id: 1, name: '고객 데이터셋' })]));
  });

  for (const width of [1440, 1280]) {
    test(`${width}px 툴바 컨트롤 높이는 전부 36px 이고 상단도 같다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/data/datasets');
      const { heights, tops } = await measureToolbar(page);
      expect(heights).toEqual({
        search: 36,
        storageType: 36,
        originType: 36,
        status: 36,
        securityLevel: 36,
        favorite: 36,
        tempShown: 36,
      });
      const topSpread = Math.max(...Object.values(tops)) - Math.min(...Object.values(tops));
      expect(topSpread, `툴바 컨트롤 상단 좌표 편차가 1px 를 넘는다: ${JSON.stringify(tops)}`).toBeLessThanOrEqual(1);
    });
  }
});