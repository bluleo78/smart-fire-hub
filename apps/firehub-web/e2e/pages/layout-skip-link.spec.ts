import type { Page } from '@playwright/test';

import { setupQueryListMocks } from '../fixtures/analytics.fixture';
import { mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { setupDatasetMocks, setupGeometryDatasetDetailMocks } from '../fixtures/dataset.fixture';

/**
 * 앱 셸 「본문으로 건너뛰기」 링크 (WD-530, WCAG 2.4.1 Bypass Blocks)
 *
 * 수정 전 결함: 모든 화면에서 키보드 사용자가 본문(main)에 닿으려면 사이드바 컨트롤 17~24개를 매번 Tab 으로 지나가야 했다.
 * 앱 셸의 첫 포커스 요소로 건너뛰기 링크를 두고, 누르면 본문(main#main-content)으로 포커스를 옮긴다(URL 해시는 남기지 않는다).
 */

const skipLink = (page: Page) => page.getByRole('link', { name: '본문으로 건너뛰기' });

/** 데이터셋 목록 제목(h1)이 그려질 때까지 기다린다 */
const waitForDatasetsHeading = (page: Page) =>
  expect(page.getByRole('heading', { name: '데이터셋', level: 1 })).toBeVisible();

/** 데이터셋 목록(모킹)을 열고 제목이 그려질 때까지 기다린다 */
async function openDatasets(page: Page) {
  await setupDatasetMocks(page);
  await page.goto('/data/datasets');
  await waitForDatasetsHeading(page);
}

/** AI 상태 칩을 눌러 사이드 패널을 열고 입력창이 보일 때까지 기다린다(닫힘 → 사이드 패널) */
async function openAISidePanel(page: Page) {
  await page.getByRole('button', { name: /AI 상태/ }).click();
  await expect(page.getByPlaceholder('메시지를 입력하세요...')).toBeVisible();
}

test.describe('본문으로 건너뛰기 링크 (WD-530)', { tag: '@input' }, () => {
  test('데이터셋 목록: 첫 Tab 이 보이는 건너뛰기 링크이고, Enter 로 본문에 포커스가 가며 다음 Tab 은 본문 안이다', async ({
    authenticatedPage: page,
  }) => {
    await openDatasets(page);

    // 포커스 전에는 시각적으로 숨겨져 있다(sr-only — 1px 상자). 접근성 트리에는 남아 있어야 화면 읽기 사용자도 쓴다.
    const link = skipLink(page);
    await expect(link).toHaveCount(1);
    const hiddenBox = await link.boundingBox();
    expect(hiddenBox === null || (hiddenBox.width <= 1 && hiddenBox.height <= 1)).toBe(true);

    // 본문(main)은 평소 tabindex 가 없다 — 빈 곳을 마우스로 눌러도 main 이 포커스를 가져가지 않는다(activeElement 그대로 body)
    const main = page.locator('main#main-content');
    await expect(main).not.toHaveAttribute('tabindex', /.*/);
    const mainBox = await main.boundingBox();
    // 본문 오른쪽 아래 여백(목록·버튼이 없는 자리)을 누른다
    await page.mouse.click(mainBox!.x + mainBox!.width - 5, mainBox!.y + mainBox!.height - 5);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    // 클릭으로 바뀐 순차 포커스 시작점을 처음 상태로 되돌린다(새로 불러와 첫 Tab 을 다시 본다)
    await page.reload();
    await waitForDatasetsHeading(page);

    // 첫 Tab — 사이드바보다 먼저 건너뛰기 링크에 닿고, 화면에 실제로 보인다
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    await expect(link).toBeVisible();
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(20);
    expect(box!.height).toBeGreaterThan(10);
    // 왼쪽 위에 뜬다
    expect(box!.x).toBeLessThan(100);
    expect(box!.y).toBeLessThan(100);

    // Enter — 본문(main#main-content)으로 포커스가 옮겨지고 URL 에 해시가 남지 않는다
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();
    // 건너뛰기로 tabindex=-1 이 붙는다(평소엔 없다). 포커스가 main 에 없을 때 main 을 마우스로 누르면 떼어진다
    await expect(main).toHaveAttribute('tabindex', '-1');
    await expect(page).toHaveURL(/\/data\/datasets$/);
    await expect(page).not.toHaveURL(/#/);

    // 다음 Tab 은 사이드바가 아니라 본문 안의 첫 포커스 요소로 간다
    await page.keyboard.press('Tab');
    const inMain = await page.evaluate(() => {
      const el = document.activeElement;
      return !!el && !!el.closest('main#main-content') && !el.matches('main');
    });
    expect(inMain).toBe(true);
    // 포커스가 떠나도 tabindex 는 남는다(대화상자 닫힘 때 돌아올 자리, WD-968) — 본문을 마우스로 누르면 떼어진다
    await expect(main).toHaveAttribute('tabindex', '-1');
    await page.mouse.click(mainBox!.x + mainBox!.width - 5, mainBox!.y + mainBox!.height - 5);
    await expect(main).not.toHaveAttribute('tabindex', /.*/);
    // 그 클릭이 main 에 포커스를 주지 않는다(빈 곳 클릭은 원래대로 body 에 남는다)
    await expect(main).not.toBeFocused();
  });

  test('건너뛰기 뒤 대화상자를 열었다 닫으면 포커스가 본문으로 돌아온다 (WD-968)', async ({
    authenticatedPage: page,
  }) => {
    await openDatasets(page);
    const main = page.locator('main#main-content');

    // 건너뛰기 링크로 본문에 포커스를 보낸다
    await page.keyboard.press('Tab');
    await expect(skipLink(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();

    // 단축키 도움말 대화상자를 열었다 Esc 로 닫는다
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 닫힌 뒤 포커스는 body 가 아니라 본문으로 돌아온다
    await expect(main).toBeFocused();

    // 다음 Tab 은 본문 안이고 건너뛰기 링크로 되돌아가지 않는다
    await page.keyboard.press('Tab');
    const state = await page.evaluate(() => {
      const el = document.activeElement;
      return {
        inMain: !!el && !!document.querySelector('main#main-content')?.contains(el),
        isSkip: !!el && el.textContent?.trim() === '본문으로 건너뛰기',
      };
    });
    expect(state.inMain).toBe(true);
    expect(state.isSkip).toBe(false);
  });

  test('건너뛰기 뒤 본문 컨트롤로 나간 다음 본문 빈 곳을 누르면 본문이 포커스를 가져가지 않는다 (WD-968)', async ({
    authenticatedPage: page,
  }) => {
    await openDatasets(page);
    const main = page.locator('main#main-content');

    // 건너뛰기 → 본문 포커스 → Tab 으로 본문 첫 컨트롤로 나간다(main 의 tabindex=-1 은 남아 있다)
    await page.keyboard.press('Tab');
    await expect(skipLink(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(main).not.toBeFocused();
    await expect(main).toHaveAttribute('tabindex', '-1');

    // 본문 오른쪽 아래 빈 곳을 누른다 — 남은 tabindex 때문에 main 이 포커스를 가져가면 안 되고, tabindex 는 떼어진다
    const box = await main.boundingBox();
    await page.mouse.click(box!.x + box!.width - 5, box!.y + box!.height - 5);
    await expect(main).not.toBeFocused();
    await expect(main).not.toHaveAttribute('tabindex', /.*/);
  });

  test('건너뛰기 뒤 대화상자를 두 번 열고 닫아도 포커스가 본문으로 돌아온다 (WD-968)', async ({
    authenticatedPage: page,
  }) => {
    await openDatasets(page);
    const main = page.locator('main#main-content');

    await page.keyboard.press('Tab');
    await expect(skipLink(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();

    // 같은 열기·닫기를 두 번 — 첫 닫힘 뒤에도 tabindex 가 남아 두 번째도 본문으로 돌아와야 한다
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('?');
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(main).toBeFocused();
    }
  });

  test('건너뛰기 뒤 본문 안 Radix 선택 상자(트리거)를 마우스로 누르면 본문의 임시 tabindex 가 떼어진다 (WD-968 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await openDatasets(page);
    const main = page.locator('main#main-content');

    // 건너뛰기 → 본문 포커스 → Tab 으로 본문 첫 컨트롤로 나간다(main 의 tabindex=-1 은 남아 있다)
    await page.keyboard.press('Tab');
    await expect(skipLink(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(main).toHaveAttribute('tabindex', '-1');

    // Radix 트리거는 pointerdown 에서 preventDefault 해 mousedown 이 오지 않는다 — 그래도 본문 안 마우스 누름이므로 tabindex 를 떼야 한다
    await page.getByRole('combobox', { name: '출처 필터' }).click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await expect(main).not.toHaveAttribute('tabindex', /.*/);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
  });

  test('건너뛰기 뒤 본문 안 페이지가 띄운 대화상자 안을 마우스로 눌러도 본문의 임시 tabindex 는 남는다 (WD-968)', async ({
    authenticatedPage: page,
  }) => {
    await openDatasets(page);
    // 내보내기 대화상자가 부르는 견적 API — 목록 첫 데이터셋 기준
    await mockApi(page, 'GET', '/api/v1/datasets/1/export/estimate', {
      rowCount: 100,
      async: false,
      hasGeometryColumn: false,
      columns: [{ columnName: 'id', displayName: 'ID', isGeometry: false }],
    });
    const main = page.locator('main#main-content');

    await page.keyboard.press('Tab');
    await expect(skipLink(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();

    // 키보드로 본문 안 「내보내기」 버튼에 포커스를 옮겨 Enter — 포털 대화상자가 열린다(마우스로 열면 본문 누름이라 tabindex 가 정당하게 떨어진다)
    const exportBtn = page.getByRole('button', { name: '내보내기' }).first();
    await exportBtn.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(main).toHaveAttribute('tabindex', '-1');

    // 대화상자(포털) 안을 마우스로 누른다 — React 합성 이벤트는 포털을 거쳐 main 까지 버블링되지만 실제 DOM 은 main 밖이다
    await dialog.getByText('데이터 내보내기').click();
    // 핵심: main 밖에서 난 누름이 main 의 임시 tabindex 를 떼지 않는다
    await expect(main).toHaveAttribute('tabindex', '-1');
  });

  test('다른 화면(내 쿼리)에서도 첫 Tab 은 건너뛰기 링크다', async ({ authenticatedPage: page }) => {
    await setupQueryListMocks(page);
    await page.goto('/analytics/queries');
    await expect(page.locator('main#main-content')).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(skipLink(page)).toBeFocused();
  });

  test('AI 전체 화면 모드에서는 본문(main)이 숨으므로 건너뛰기 링크도 그리지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 전체 화면 판별에 쓰는 「대화 이력」 목록은 세션이 있을 때만 그려진다(WD-61 spec 과 같은 방식)
    await mockApi(page, 'GET', '/api/v1/ai/sessions', [
      { id: 530, sessionId: 'session-wd530', title: 'WD-530 대화', createdAt: '2026-11-06T00:00:00Z', updatedAt: '2026-11-06T01:00:00Z' },
    ]);
    await page.goto('/');
    await expect(skipLink(page)).toHaveCount(1);

    await openAISidePanel(page);
    await page.getByRole('button', { name: /AI 상태/ }).click(); // 사이드 패널 → 전체 화면
    await expect(page.getByRole('list', { name: '대화 이력' })).toBeVisible();

    // 본문은 언마운트하지 않고 숨긴다(WD-1786)
    await expect(page.locator('main#main-content')).toBeHidden();
    await expect(page.locator('main#main-content')).toHaveCount(1);
    await expect(skipLink(page)).toHaveCount(0);
  });

  test('모바일: 첫 Tab 은 건너뛰기 링크이고 메뉴 버튼을 덮지 않으며, 서랍이 열린 동안에는 서랍 포커스 가둠을 깨지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openDatasets(page);

    await page.keyboard.press('Tab');
    const link = skipLink(page);
    await expect(link).toBeFocused();
    await expect(link).toBeVisible();

    // 포커스된 링크가 왼쪽 위 「메뉴 열기」 버튼(top-3 left-3)과 겹치지 않는다 — 상단 줄 아래에 뜬다
    const menuButton = page.getByRole('button', { name: '메뉴 열기' });
    const l = (await link.boundingBox())!;
    const m = (await menuButton.boundingBox())!;
    const overlap = l.x < m.x + m.width && m.x < l.x + l.width && l.y < m.y + m.height && m.y < l.y + l.height;
    expect(overlap).toBe(false);

    // 링크에 포커스가 있는 채로 메뉴 버튼을 마우스로 누를 수 있다(덮였다면 클릭이 링크로 간다)
    await menuButton.click();
    // 서랍을 열면 건너뛰기 링크는 빠진다(서랍 밖으로 포커스가 새지 않게)
    await expect(page.getByRole('dialog', { name: '메뉴' })).toBeVisible();
    await expect(skipLink(page)).toHaveCount(0);
  });

  test('모바일: AI 사이드 패널(전체 덮개)이 열린 동안에는 본문이 가려져 건너뛰기 링크를 그리지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page, 'GET', '/api/v1/ai/sessions', []);
    await openDatasets(page);
    await expect(skipLink(page)).toHaveCount(1);

    await openAISidePanel(page); // 모바일 사이드 패널은 fixed inset-0 덮개
    await expect(skipLink(page)).toHaveCount(0);
  });

  test('데이터셋 상세 ?tab=history: 활성 탭을 끌어오는 스크롤이 있어도 첫 Tab 은 건너뛰기 링크다', async ({
    authenticatedPage: page,
  }) => {
    // 탭 바가 가로로 넘치는 조건(지도 탭이 생기는 GEOMETRY 컬럼 데이터셋, 탭 바 폭이 좁은 화면) — dataset-detail-tabs-scroll 과 같은 구성.
    // 이 조건에서 활성 탭 끌어오기를 scrollIntoView 로 하면 Chromium 이 순차 포커스 시작점을 그 탭으로 옮겨 첫 Tab 이 다음 탭으로 갔다.
    await page.setViewportSize({ width: 640, height: 900 });
    await setupGeometryDatasetDetailMocks(page);
    await page.goto('/data/datasets/1?tab=history');

    const history = page.getByRole('tab', { name: '이력' });
    await expect(history).toHaveAttribute('data-state', 'active');
    // 재현 조건 — 탭 바가 실제로 가로로 넘치고, 활성 탭이 끌어와져 탭 바가 스크롤돼 있다(공허한 통과 방지)
    const tablist = page.getByRole('tablist').first();
    await expect.poll(() => tablist.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);

    await page.keyboard.press('Tab');
    await expect(skipLink(page)).toBeFocused();
  });
});
