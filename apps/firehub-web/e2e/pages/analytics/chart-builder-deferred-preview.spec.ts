import { readFileSync } from 'node:fs';

import type { Page } from '@playwright/test';

import { createQueryResult } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 차트 빌더 미리보기 지연 렌더 E2E (WD-1359) — 회귀 방지용
 *
 * 칩 클릭이 차트 재그리기를 기다리지 않게 미리보기만 useDeferredValue 로 한 박자 늦춘다.
 * 늦춘 값이 (1) 연달아 누른 칩의 마지막 타입으로 수렴하고 (2) 저장에는 즉시 값(칩의 타입)이 쓰이는지 지킨다.
 *
 * WD-1437: useDeferredValue 를 걷어내거나 저장 payload 가 지연 값을 쓰게 바꾸는 결함을 주입해도 vitest(happy-dom + act)는 지연 렌더를
 * 즉시 비워 깨지지 않았다(거짓 통과) — 그래서 (1)(2)는 실제 브라우저의 연속 클릭(@input)으로 남기고, (3)은 파일을 내려받으므로 @platform 이다.
 */

/** 새 차트 빌더를 열고 저장 쿼리 1 을 실행해 결과가 로드될 때까지 기다린다 — 두 테스트의 공통 준비 */
async function openNewChartWithResult(page: Page) {
  await setupNewChartBuilderMocks(page);
  await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
  await page.goto('/analytics/charts/new');
  await page.getByRole('combobox').click();
  await page.getByRole('option', { name: '저장 쿼리 1' }).click();
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
}

test.describe('차트 빌더 미리보기 지연 렌더 (WD-1359)', () => {
  test('칩을 연달아 바꾸면 미리보기가 마지막 타입으로 그려진다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openNewChartWithResult(page);

    const group = page.getByRole('group', { name: '차트 타입' });
    await group.getByRole('button', { name: '막대 차트' }).click();
    await expect(page.locator('.recharts-bar-rectangle').first()).toBeVisible();

    // 렌더를 기다리지 않고 지체 없이 연달아 누른다
    await group.getByRole('button', { name: '선 차트' }).click();
    await group.getByRole('button', { name: '파이 차트' }).click();

    await expect(group.getByRole('button', { name: '파이 차트' })).toHaveAttribute('aria-pressed', 'true');
    const preview = page.getByTestId('chart-builder-preview');
    await expect(preview.locator('.recharts-pie')).toBeVisible();
    await expect(preview.locator('.recharts-line')).toHaveCount(0);
    await expect(preview.locator('.recharts-bar-rectangle')).toHaveCount(0);
  });

  test('칩 바꾼 직후 저장하면 칩의 타입으로 저장된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openNewChartWithResult(page);
    // 저장 요청 캡처는 공통 준비 뒤에 건다 — 나중에 건 route 가 먼저 매칭되므로 준비의 기본 모킹에 가리지 않는다
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/charts',
      { id: 99, name: '도넛', chartType: 'DONUT' },
      { capture: true },
    );

    await page.getByRole('group', { name: '차트 타입' }).getByRole('button', { name: '도넛 차트' }).click();
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('차트 이름을 입력하세요').fill('도넛');
    await dialog.getByRole('button', { name: '만들기' }).click();

    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({ chartType: 'DONUT' });
  });

  test('미리보기가 따라온 뒤에는 PNG·SVG 내보내기가 켜지고 고른 차트 타입으로 내려받는다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await openNewChartWithResult(page);

    const group = page.getByRole('group', { name: '차트 타입' });
    await group.getByRole('button', { name: '막대 차트' }).click();
    await expect(page.locator('.recharts-bar-rectangle').first()).toBeVisible();
    // 파이로 바꾸고 미리보기가 따라올 때까지 기다린다 — previewPending 이 풀리지 않으면 아래 메뉴가 계속 꺼져 있어 실패한다
    await group.getByRole('button', { name: '파이 차트' }).click();
    const preview = page.getByTestId('chart-builder-preview');
    await expect(preview.locator('.recharts-pie')).toBeVisible();
    await expect(preview.locator('.recharts-bar-rectangle')).toHaveCount(0);

    await page.getByRole('button', { name: '차트 다운로드' }).click();
    await expect(page.getByRole('menuitem', { name: 'PNG 이미지로 저장' })).toBeEnabled();
    const svgItem = page.getByRole('menuitem', { name: 'SVG 벡터로 저장' });
    await expect(svgItem).toBeEnabled();

    const downloadPromise = page.waitForEvent('download');
    await svgItem.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.svg$/);

    // 내려받은 SVG 가 옛 타입(막대)이 아니라 고른 타입(파이)의 차트인지 본다
    const path = await download.path();
    const svg = readFileSync(path, 'utf-8');
    expect(svg).toContain('recharts-pie');
    expect(svg).not.toContain('recharts-bar-rectangle');
  });
});
