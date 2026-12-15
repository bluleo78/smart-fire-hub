import { expect, test } from '../../fixtures/auth.fixture';
import { setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';
import { dragSelect, readOpened, selectCellText, spyWindowOpen, waitForClick } from '../../fixtures/row-click';

/**
 * 파이프라인 편집기 실행 이력 행 클릭 판정 (WD-1290)
 * - 글자 선택·Shift 는 이동하지 않고, Ctrl/Cmd·가운데 클릭은 새 탭, 일반 클릭은 같은 탭 이동.
 * - 일반 클릭 이동·링크 가운데 클릭은 vitest 로 옮겼다(WD-1439 — PipelineEditorPage.executions.test.tsx).
 *   여기에는 실제 마우스 끌기·선택(@input)과 실제로 열리는 새 탭(@platform)만 남는다.
 */
const LIST_URL = '/pipelines/1';

test.describe('파이프라인 편집기 실행 이력 행 클릭 (WD-1290)', () => {
  test('칸 글자를 끌어 고르면 이동하지 않고 선택이 남는다 (WD-1290)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('row')).toHaveCount(3);
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(4);
    // 상세 경로가 목록으로 되돌려지는 화면이라 URL 만으로는 이동을 놓칠 수 있어 history 길이로 이동 여부를 본다.
    const historyBefore = await page.evaluate(() => window.history.length);
    await dragSelect(page, cellEl);
    // 이동이 있다면 click 처리 안에서 일어나므로, 끌기 뒤 click 이 앱 핸들러까지 처리된 것을 조건으로 확인한 뒤 본다(탭 클릭 1 + 끌기 클릭 1).
    await waitForClick(page, 2);
    expect(await page.evaluate(() => window.history.length)).toBe(historyBefore);
    await expect(page).toHaveURL(LIST_URL);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
  });

  test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 (WD-1290)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('row')).toHaveCount(3);
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(4);
    await selectCellText(cellEl);
    const historyBefore = await page.evaluate(() => window.history.length);
    await cellEl.click({ modifiers: ['Shift'] });
    // Shift 클릭의 click 이 앱 핸들러까지 처리된 뒤에 본다(탭 클릭 1 + Shift 클릭 1).
    await waitForClick(page, 2);
    expect(await page.evaluate(() => window.history.length)).toBe(historyBefore);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(LIST_URL);
  });

  test('Ctrl 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('row')).toHaveCount(3);
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(4);
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await cellEl.click({ modifiers: ['ControlOrMeta'] });
    const popup = await popupPromise;
    // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
    await popup.close();
    expect(await readOpened(page)).toEqual([['/pipelines/1/executions/1', '_blank', 'noopener']]);
    await expect(page).toHaveURL(LIST_URL);
  });

  test('가운데 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('row')).toHaveCount(3);
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(4);
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await cellEl.click({ button: 'middle' });
    const popup = await popupPromise;
    // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
    await popup.close();
    expect(await readOpened(page)).toEqual([['/pipelines/1/executions/1', '_blank', 'noopener']]);
    await expect(page).toHaveURL(LIST_URL);
  });
});
