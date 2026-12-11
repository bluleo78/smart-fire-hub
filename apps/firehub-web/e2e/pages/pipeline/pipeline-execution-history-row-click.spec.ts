import { expect, test } from '../../fixtures/auth.fixture';
import { setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';
import { dragSelect, readOpened, selectCellText, spyWindowOpen } from '../../fixtures/row-click';

/**
 * 파이프라인 편집기 실행 이력 행 클릭 판정 (WD-1290)
 * - 글자 선택·Shift 는 이동하지 않고, Ctrl/Cmd·가운데 클릭은 새 탭, 일반 클릭은 같은 탭 이동.
 */
const LIST_URL = '/pipelines/1';

test.describe('파이프라인 편집기 실행 이력 행 클릭 (WD-1290)', () => {
  test('칸 글자를 끌어 고르면 이동하지 않고 선택이 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('row')).toHaveCount(3);
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(4);
    // 상세 경로가 목록으로 되돌려지는 화면이라 URL 만으로는 이동을 놓칠 수 있어 history 길이로 이동 여부를 본다.
    const historyBefore = await page.evaluate(() => window.history.length);
    await dragSelect(page, cellEl);
    // 이동이 있다면 비동기로 일어나므로 잠깐 기다린 뒤 URL 을 본다(즉시 단언은 이동 전이라 항상 통과한다).
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.history.length)).toBe(historyBefore);
    await expect(page).toHaveURL(LIST_URL);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
  });

  test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('row')).toHaveCount(3);
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(4);
    await selectCellText(cellEl);
    const historyBefore = await page.evaluate(() => window.history.length);
    await cellEl.click({ modifiers: ['Shift'] });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.history.length)).toBe(historyBefore);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(LIST_URL);
  });

  test('Ctrl 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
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

  test('가운데 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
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

  test('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('row')).toHaveCount(3);
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(4);
    await cellEl.click();
    await expect(page).toHaveURL('/pipelines/1/executions/1');
  });

  test('이력 행의 링크 가운데 클릭은 window.open 을 부르지 않는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);
    // 링크 가운데 클릭의 브라우저 기본 동작(새 탭)은 모킹 없는 탭이 401 로그아웃을 일으켜 URL 판정을 흐리므로 막는다.
    await page.addInitScript(() => window.addEventListener('auxclick', (e) => e.preventDefault(), true));
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('row')).toHaveCount(3);
    await page.getByRole('row').nth(1).getByRole('link').first().click({ button: 'middle' });
    await page.waitForTimeout(300);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(LIST_URL);
  });

});
