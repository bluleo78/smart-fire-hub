import type { Page } from '@playwright/test';

import { createDataset } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 데이터셋 목록 — 임시 데이터셋 보기 옵션 중 브라우저가 필요한 것 (WD-754·WD-776)
 *
 * WD-1436: 필터·배지·미리보기·임시 데이터셋 보기·필터 0건 같은 화면 로직은 happy-dom 으로 옮겼다
 * (src/pages/data/DatasetListPage.filters.test.tsx). 여기에는 happy-dom 이 못 하는 두 가지만 남겼다:
 * 비활성 버튼 호버 때 사유 툴팁(@input), 새로고침 뒤 URL 상태 복원(@platform).
 */
const all = [
  createDataset({ id: 11, name: '화재 출동 원본', originType: 'SOURCE', tags: [] }),
  createDataset({ id: 12, name: '월별 출동 집계', originType: 'DERIVED', tags: [] }),
  createDataset({ id: 13, name: 'tmp_step_정제', originType: 'TEMP', tags: [] }),
  createDataset({ id: 14, name: 'tmp_step_조인', originType: 'TEMP', tags: [] }),
];
const SHOW_TEMP = '임시 데이터셋 보기';
const ORIGIN_HINT = '출처 필터를 고르면 그 출처의 데이터셋만 보여 이 옵션은 쓰이지 않습니다';

/** 서버 계약대로 거르는 목록 모킹 — originType 우선, 없으면 includeTemp=true 일 때만 TEMP 포함. 요청 URL 을 모두 남긴다. */
async function mockServerLikeList(page: Page) {
  const urls: URL[] = [];
  await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await page.route(
    (url) => url.pathname === '/api/v1/datasets',
    (route) => {
      const url = new URL(route.request().url());
      urls.push(url);
      const origin = url.searchParams.get('originType');
      const includeTemp = url.searchParams.get('includeTemp') === 'true';
      const content = origin
        ? all.filter((d) => d.originType === origin)
        : all.filter((d) => includeTemp || d.originType !== 'TEMP');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createPageResponse(content)),
      });
    },
  );
  return urls;
}

/** 목록 표의 데이터 행 이름들이 기대와 같은지 확인 */
async function expectRowNames(page: Page, visible: string[], hidden: string[]) {
  const table = page.getByRole('table', { name: '데이터셋 목록' });
  for (const name of visible) await expect(table.getByRole('link', { name, exact: true })).toBeVisible();
  for (const name of hidden) await expect(table.getByRole('link', { name, exact: true })).toHaveCount(0);
}

test.describe('데이터셋 목록 — 임시 데이터셋 보기 (브라우저 전용)', () => {
  test('?showTemp=1 로 연 뒤 새로고침해도 보기 옵션이 켜진 채 다른 필터와 함께 요청된다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    const urls = await mockServerLikeList(page);

    await page.goto('/data/datasets?showTemp=1&storageType=TABLE');

    const toggle = page.getByRole('button', { name: SHOW_TEMP });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expectRowNames(page, all.map((d) => d.name), []);
    await expect.poll(() => urls.at(-1)?.searchParams.get('includeTemp')).toBe('true');
    expect(urls.at(-1)?.searchParams.get('storageType')).toBe('TABLE');

    // 새로고침 — URL 이 단일 진실 소스라 그대로 복원된다
    const before = urls.length;
    await page.reload();
    await expect.poll(() => urls.length).toBeGreaterThan(before);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(urls.at(-1)?.searchParams.get('includeTemp')).toBe('true');
    expect(urls.at(-1)?.searchParams.get('storageType')).toBe('TABLE');
    await expectRowNames(page, all.map((d) => d.name), []);
    await expect(page).toHaveURL(/showTemp=1/);
  });

  // 비활성 버튼은 포인터 이벤트가 없어 공용 래퍼(span role=group, 이름 '동작 — 사유')에 호버하면 사유 툴팁이 뜬다.
  // 호버·툴팁은 happy-dom 이 못 재므로 E2E 에 남긴다. 래퍼 이름·비활성·눌림 상태는 vitest 가 본다.
  for (const [origin, why] of [
    ['임시', '출처 「임시」'],
    ['원본', '출처 「원본」 (WD-776)'],
  ] as const) {
    test('비활성 「임시 데이터셋 보기」에 호버하면 사유 툴팁이 뜬다 — ' + why, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await mockServerLikeList(page);
      await page.goto('/data/datasets');
      await expect(page.getByRole('button', { name: SHOW_TEMP })).toBeEnabled();

      await page.getByRole('combobox', { name: '출처 필터' }).click();
      await page.getByRole('option', { name: origin, exact: true }).click();

      await expect(page.getByRole('button', { name: SHOW_TEMP })).toBeDisabled();
      await page.getByRole('group', { name: SHOW_TEMP + ' — ' + ORIGIN_HINT, exact: true }).hover();
      await expect(page.getByRole('tooltip')).toHaveText(ORIGIN_HINT);
    });
  }
});
