import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks, setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { dragSelect, readOpened, selectCellText, spyWindowOpen, waitForAuxClick } from '../../fixtures/row-click';

/**
 * 데이터셋 목록 행 클릭 판정 (WD-1290)
 * - 글자 선택·Shift 는 이동하지 않고, Ctrl/Cmd·가운데 클릭은 새 탭, 일반 클릭은 같은 탭 이동.
 */
const LIST_URL = '/data/datasets?q=데이터셋&status=CERTIFIED';

test.describe('데이터셋 목록 행 클릭 (WD-1290)', () => {
  test('칸 글자를 끌어 고르면 이동하지 않고 선택이 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    await dragSelect(page, cellEl);
    // 이동이 있다면 비동기로 일어나므로 잠깐 기다린 뒤 URL 을 본다(즉시 단언은 이동 전이라 항상 통과한다).
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(LIST_URL);
    await expect(page.getByRole('searchbox').or(page.getByRole('textbox')).first()).toHaveValue('데이터셋');
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
  });

  test('끌어 고른 글자를 다시 한 번 클릭하면 상세로 이동한다 (WD-1290 리뷰)', async ({ authenticatedPage: page }) => {
    // 판정은 클릭 순간의 문서 선택을 본다 — 고른 글자 위를 끌지 않고 누르면 브라우저가 그 선택을 풀어야 이동한다.
    // 선택이 클릭 때까지 남아 행이 멈춘 것처럼 보이는 회귀를 막는다(코드 리뷰 지적).
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    await dragSelect(page, cellEl);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
    await cellEl.click();
    await expect(page).toHaveURL('/data/datasets/1');
  });

  test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    await selectCellText(cellEl);
    await cellEl.click({ modifiers: ['Shift'] });
    await page.waitForTimeout(300);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(LIST_URL);
  });

  test('Ctrl 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await cellEl.click({ modifiers: ['ControlOrMeta'] });
    const popup = await popupPromise;
    // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
    await popup.close();
    expect(await readOpened(page)).toEqual([['/data/datasets/1', '_blank', 'noopener']]);
    await expect(page).toHaveURL(LIST_URL);
    await expect(page.getByRole('searchbox').or(page.getByRole('textbox')).first()).toHaveValue('데이터셋');
  });

  test('가운데 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await cellEl.click({ button: 'middle' });
    const popup = await popupPromise;
    // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
    await popup.close();
    expect(await readOpened(page)).toEqual([['/data/datasets/1', '_blank', 'noopener']]);
    await expect(page).toHaveURL(LIST_URL);
    await expect(page.getByRole('searchbox').or(page.getByRole('textbox')).first()).toHaveValue('데이터셋');
  });

  test('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    await cellEl.click();
    await expect(page).toHaveURL('/data/datasets/1');
  });

  test('이름 링크 가운데 클릭은 window.open 을 부르지 않는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    // 링크 가운데 클릭의 브라우저 기본 동작(새 탭)은 모킹 없는 탭이 401 로그아웃을 일으켜 URL 판정을 흐리므로 막는다.
    await page.addInitScript(() => window.addEventListener('auxclick', (e) => e.preventDefault(), true));
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('row').nth(1).getByRole('link').first().click({ button: 'middle' });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(LIST_URL);
  });

  test('즐겨찾기 버튼 가운데 클릭은 새 탭을 열지 않는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await page.getByRole('button', { name: /즐겨찾기/ }).first().click({ button: 'middle' });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(LIST_URL);
  });

  test('즐겨찾기 칸 여백 가운데 클릭은 새 탭을 열지 않는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    // 가운데 클릭 기본 동작(새 탭)이 모킹 없는 탭의 로그아웃을 일으키지 않도록 막는다.
    await page.addInitScript(() => window.addEventListener('auxclick', (e) => e.preventDefault(), true));
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    const favCell = page.getByRole('row').nth(1).getByRole('cell').first();
    const box = await favCell.boundingBox();
    if (!box) throw new Error('즐겨찾기 칸 위치를 알 수 없다');
    // 버튼이 아닌 칸 왼쪽 여백을 가운데 클릭한다.
    await page.mouse.click(box.x + 2, box.y + box.height / 2, { button: 'middle' });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(LIST_URL);
  });
});
