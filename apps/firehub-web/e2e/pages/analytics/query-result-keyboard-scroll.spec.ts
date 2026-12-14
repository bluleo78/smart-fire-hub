import type { Page } from '@playwright/test';

import { createQueryResult } from '../../factories/analytics.factory';
import { setupQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1547: 쿼리 편집기 결과 표 스크롤 상자 키보드 접근 E2E
 * - 가로로 넘치는 결과 표의 스크롤 상자가 Tab 으로 포커스를 받고(이름 '결과 표'), 화살표로 스크롤되는지 검증한다.
 */

/** 30열 × 40행 — 열이 많고 값이 넓어 가로로, 행이 많아 세로(최대 높이 320px)로도 넘치는 결과 */
function wideResult() {
  const columns = Array.from({ length: 30 }, (_, i) => `col${i + 1}`);
  const rows = Array.from({ length: 40 }, (_, r) =>
    Object.fromEntries(columns.map((c, i) => [c, `값-${r * 30 + i + 1}-가나다라마바사`])),
  );
  return createQueryResult({ columns, rows, totalRows: 40 });
}

/** 쿼리 편집기를 열고 「실행」을 눌러 결과를 띄운다. */
async function openAndRun(page: Page) {
  await setupQueryEditorMocks(page, 1);
  await mockApi(page, 'POST', '/api/v1/analytics/queries/execute', wideResult());
  await page.goto('/analytics/queries/1');
  await expect(page.getByText('테스트 쿼리')).toBeVisible();
  await page.getByRole('button', { name: '실행' }).click();
}

test.describe('쿼리 결과 표 키보드 스크롤 (WD-1547)', { tag: '@input' }, () => {
  test('결과 표 스크롤 상자는 Tab 으로 포커스를 받고 화살표로 가로·세로 스크롤된다', async ({
    authenticatedPage: page,
  }) => {
    await openAndRun(page);
    const box = page.getByRole('region', { name: '결과 표' });
    await expect(box).toBeVisible();
    // 가로·세로 모두 넘친다 — 한 번의 evaluate 로 함께 잰다
    expect(
      await box.evaluate((el) => ({
        x: el.scrollWidth > el.clientWidth,
        y: el.scrollHeight > el.clientHeight,
      })),
    ).toEqual({ x: true, y: true });
    // 브라우저가 스크롤 상자를 스스로 포커스 가능하게 하지 않아도(Safari 등) Tab 에 들도록 명시 tabindex 를 단다
    await expect(box).toHaveAttribute('tabindex', '0');
    // 포커스 전에는 링이 없다 — 아래 "포커스 뒤 링" 단언이 다른 그림자로 거짓 통과하지 않게
    const shadowBefore = await box.evaluate((el) => getComputedStyle(el).boxShadow);

    // 「실행」 버튼에서 Tab 을 눌러 스크롤 상자에 닿을 때까지 이동한다(최대 20회)
    await page.getByRole('button', { name: '실행' }).focus();
    for (let i = 0; i < 20; i++) {
      if (await box.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(box).toBeFocused();
    // 포커스 링이 보인다 — 포커스 전과 그림자가 달라졌다
    const shadowAfter = await box.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadowAfter).not.toBe('none');
    expect(shadowAfter).not.toBe(shadowBefore);

    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => box.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    // 가상화된 행도 키보드로 내려 볼 수 있다
    await page.keyboard.press('PageDown');
    await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  });
});
