import type { Page } from '@playwright/test';

import { createSavedQuery } from '../../factories/analytics.factory';
import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/** 새 쿼리 편집기에서 저장 대화상자를 열고 대화상자와 폴더 칸을 돌려준다 */
async function openSaveDialog(page: Page) {
  await page.goto('/analytics/queries/new?sql=' + encodeURIComponent('SELECT 1'));
  await page.getByRole('button', { name: '저장' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return { dialog, folder: dialog.getByRole('combobox', { name: '폴더' }) };
}

/**
 * 쿼리 저장 대화상자 — 폴더가 하나도 없을 때 키보드만으로 첫 폴더를 만든다 (WD-1517)
 * - 옛 Select 는 이미 있는 폴더만 보여 폴더 0개면 폴더를 만들 길이 없었다.
 * - 포커스 복원·키보드 탐색은 happy-dom 이 재지 못해 E2E 로 둔다(@input).
 */
test.describe('쿼리 저장 대화상자 새 폴더 만들기', () => {
  test('키보드로 새 폴더를 만들어 저장 payload 에 담고 닫히면 초점이 폴더 칸으로 돌아온다 @input', async ({
    authenticatedPage: page,
  }) => {
    // 폴더 0개 상태(setupNewQueryEditorMocks 가 폴더 목록을 빈 배열로 모킹한다)
    await setupNewQueryEditorMocks(page);
    const cap = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries',
      createSavedQuery({ id: 99, name: '새 쿼리', folder: '분기 보고' }),
      { capture: true },
    );

    const { dialog, folder } = await openSaveDialog(page);

    // 폴더 칸에 초점을 두고 Enter 로 연다
    await folder.focus();
    await page.keyboard.press('Enter');

    // 새 이름을 치면 「새 폴더」 항목이 나오고, ArrowDown → Enter 로 고른다
    await page.getByPlaceholder('폴더 검색 또는 새 폴더 이름 입력').fill('분기 보고');
    await expect(page.getByRole('option', { name: '새 폴더 「분기 보고」' })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    // 팝업이 닫히고 칸에 새 이름이 보이며 초점이 폴더 칸으로 돌아온다
    await expect(page.getByRole('option')).toHaveCount(0);
    await expect(folder).toHaveText('분기 보고');
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('query-folder');

    // 저장하면 POST payload 에 새 폴더 이름이 담긴다
    await dialog.getByRole('button', { name: '만들기' }).click();
    const req = await cap.waitForRequest();
    expect(req.payload).toMatchObject({ folder: '분기 보고' });
  });

  test('기존 폴더 이름 일부를 치고 Enter 하면 비슷한 새 폴더가 아니라 그 기존 폴더를 고른다 @input', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);
    // 나중에 건 모킹이 먼저 걸린다 — 기존 폴더 하나
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', ['분기 보고']);

    const { folder } = await openSaveDialog(page);
    await folder.click();
    await page.getByPlaceholder('폴더 검색 또는 새 폴더 이름 입력').fill('분기');

    // 새 폴더 「분기」 항목은 기존 「분기 보고」 아래에 있고, 강조는 기존 폴더가 받는다
    const existing = page.getByRole('option', { name: '분기 보고' });
    const created = page.getByRole('option', { name: '새 폴더 「분기」' });
    await expect(created).toBeVisible();
    await expect(existing).toHaveAttribute('aria-selected', 'true');
    const existingBox = await existing.boundingBox();
    const createdBox = await created.boundingBox();
    expect(existingBox!.y).toBeLessThan(createdBox!.y);

    await page.keyboard.press('Enter');
    await expect(folder).toHaveText('분기 보고');
  });

  test('폴더가 많으면 저장 대화상자 안에서도 폴더 목록을 마우스 휠로 스크롤할 수 있다 @layout', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);
    const many = Array.from({ length: 30 }, (_, i) => `폴더 ${String(i + 1).padStart(2, '0')}`);
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', many);

    const { folder } = await openSaveDialog(page);
    await folder.click();

    // 목록(listbox) 위에서 휠을 굴리면 스크롤 위치가 바뀐다 — 대화상자의 스크롤 잠금이 삼키지 않는다
    const list = page.getByRole('listbox');
    await expect(page.getByRole('option', { name: '폴더 01' })).toBeVisible();
    await list.hover();
    await page.mouse.wheel(0, 400);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  });
});
