/**
 * AI 전체 화면 — 본문을 숨긴 채 유지 E2E (WD-1786)
 *
 * 수정 전 결함: 전체 화면으로 바꾸면 본문 `<main>` 이 언마운트돼, 돌아오면 작성한 내용·스크롤 위치가 사라졌다.
 * happy-dom 이 잴 수 없는 것만 여기 둔다 — 실제 스크롤 위치, 실제 Tab 순서, 실제 Escape 전달.
 * 저장하지 않은 편집이 남는지는 vitest(AppLayout.ai-mode.test.tsx)가 본다.
 */

import type { Page } from '@playwright/test';

import { createDatasets } from '../../factories/dataset.factory';
import { createOntologySchema } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { chatInput, chip, fullscreenMarker, mockSessions } from '../../fixtures/ai-fullscreen';
import { mockProactivePermissions, setupNewJobMocks } from '../../fixtures/ai-insight.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { waitTwoFrames } from '../../fixtures/frames';
import { mainScroller, scrollMainTo } from '../../fixtures/main-scroll';

/** 지금 화면에서 AI 칩 두 번(사이드 → 전체 화면) */
async function openFullscreen(page: Page) {
  await chip(page).click();
  await chatInput(page).waitFor({ state: 'visible', timeout: 5_000 });
  await chip(page).click();
  await fullscreenMarker(page).waitFor({ state: 'visible', timeout: 5_000 });
}

test.describe('AI 전체 화면 — 본문 유지 (WD-1786)', () => {
  // 100행은 가상화 문턱(VIRTUALIZE_THRESHOLD)을 넘는다 — 가상 표가 숨은 동안에도 스크롤 위치를 지키는지까지 본다(WD-1786).
  test('데이터셋 100행 목록을 스크롤한 채 다녀와도 검색어와 스크롤 위치가 그대로다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await mockSessions(page);
    const list = await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(createDatasets(100), { size: 100 }), {
      capture: true,
    });
    await page.goto('/data/datasets?size=100');
    await page.getByPlaceholder('데이터셋 검색...').fill('데이터');
    await expect.poll(() => list.lastRequest()?.searchParams.get('search')).toBe('데이터');

    const main = mainScroller(page);
    await expect.poll(() => main.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(600);
    await scrollMainTo(page, 600);
    const before = await main.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThanOrEqual(300);
    const requestsBefore = list.requests.length;

    await openFullscreen(page);
    await expect(main).toBeHidden();
    await waitTwoFrames(page);
    await page.keyboard.press('Escape');
    await expect(main).toBeVisible();

    await expect(page.getByPlaceholder('데이터셋 검색...')).toHaveValue('데이터');
    await expect
      .poll(async () => Math.abs((await main.evaluate((el) => el.scrollTop)) - before))
      .toBeLessThanOrEqual(2);
    await waitTwoFrames(page);
    // 다녀오는 동안 목록을 다시 불렀더라도 검색어는 같다
    for (const request of list.requests.slice(requestsBefore)) {
      expect(request.searchParams.get('search')).toBe('데이터');
    }
  });

  test('전체 화면에서 Tab 을 40번 눌러도 초점이 숨은 본문에 들지 않는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await mockSessions(page);
    await page.goto('/data/datasets');
    await expect(page.getByPlaceholder('데이터셋 검색...')).toBeVisible();
    await openFullscreen(page);
    // 전제 고정 — 본문은 지워지지 않고 숨어 있다. 아니면 아래 「초점이 들지 않는다」가 거짓 통과한다
    await expect(mainScroller(page)).toHaveCount(1);
    await expect(mainScroller(page)).toBeHidden();

    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const inMain = await page.evaluate(() => !!document.activeElement?.closest('main#main-content'));
      expect(inMain, `Tab ${i + 1}번째`).toBe(false);
    }
  });

  // 「이탈」 확정 전에 사이드로 바꾸면 본문이 보이지 않는 채 스크롤 처리가 지나가, 새 화면이 이전 위치에서 시작한다(WD-1786)
  test('스크롤한 작성 화면에서 전체 화면 → 「홈」 → 「이탈」이면 사이드로 바뀌고 홈이 맨 위에서 시작한다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 새 작업 폼이 300 이상 스크롤되도록 낮은 화면을 쓴다
    await page.setViewportSize({ width: 1280, height: 500 });
    await mockProactivePermissions(page);
    await setupNewJobMocks(page);
    await mockSessions(page);
    await page.goto('/ai-insights/jobs/new');
    await page.locator('#job-name').fill('일일 리포트');

    const main = mainScroller(page);
    await scrollMainTo(page, 300);
    await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(300);

    await openFullscreen(page);
    await expect(main).toBeHidden();
    await page.getByRole('link', { name: '홈', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

    await expect(page.getByRole('heading', { level: 1, name: '홈' })).toBeVisible();
    await expect(fullscreenMarker(page)).toBeHidden();
    await expect(chatInput(page)).toBeVisible();
    await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test('타입 상세 패널을 연 채 전체 화면에서 Escape 를 누르면 전체 화면만 닫히고 패널은 남는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockSessions(page);
    await page.goto('/knowledge-graph/model');
    const schema = createOntologySchema();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    const panel = page.getByTestId('type-detail-panel');
    await page.getByTestId('schema-graph-type-list').locator('[data-graph-item]').first().focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();

    await openFullscreen(page);
    await expect(panel).toBeHidden();

    await page.keyboard.press('Escape');

    await expect(fullscreenMarker(page)).toBeHidden();
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText(schema.entities[0].type);
  });
});
