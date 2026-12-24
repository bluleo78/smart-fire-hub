import type { Page } from '@playwright/test';

import { createCategories } from '../factories/dataset.factory';
import { mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { measureTextContrast } from '../fixtures/contrast';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../fixtures/dataset.fixture';

/**
 * 토스트 종류별 배경색 회귀 테스트 (refs #435)
 *
 * 무엇: 성공 토스트와 오류 토스트의 실제 배경색이 서로 다른지 단언한다.
 * 왜:  App.tsx 가 Toaster 를 richColors 없이 렌더하고 있었고, 그 상태에서는
 *      components/ui/sonner.tsx 가 인라인으로 고정한 --normal-bg(= var(--popover))가
 *      모든 종류에 적용돼 성공·오류·경고 배경이 전부 같았다. 아이콘만 다르니 오류 토스트가
 *      시각적으로 오류로 읽히지 않는다 (06-feedback-states.md 토스트 설정 절).
 *      "richColors prop 이 붙어 있는가"를 단언하면 인라인 --normal-bg 가 그걸 덮어써도
 *      통과하는 공허한 테스트가 되므로 렌더된 배경색을 직접 읽어 비교한다.
 */

/** 데이터셋 상세(기본 정보 탭)에 필요한 공통 모킹. */
async function setupDetailPageMocks(page: Page) {
  await setupDatasetDetailMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', ['sample', 'test']);
}

/** 기본 정보 탭의 편집 폼에서 저장을 눌러 토스트를 띄우고, 그 배경색을 돌려준다. */
async function submitAndReadToastColor(page: Page): Promise<string> {
  await expect(page.getByRole('heading', { name: '기본 정보' })).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: '수정' }).click();
  await page.getByRole('textbox', { name: '데이터셋 이름', exact: true }).fill('색 검증용 이름');
  await page.getByRole('button', { name: '저장' }).click();

  const toast = page.locator('[data-sonner-toast]').first();
  await expect(toast).toBeVisible({ timeout: 10000 });
  return toast.evaluate((el) => getComputedStyle(el).backgroundColor);
}

// 기본 정보 「수정」은 dataset:write 가 있을 때만 보인다(WD-139) — 저장 토스트를 띄우려면 쓰기 권한을 준다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

test('성공 토스트와 오류 토스트의 배경색이 서로 다르다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 1) 성공 경로 — PUT 200
  await setupDetailPageMocks(page);
  await mockApi(page, 'PUT', '/api/v1/datasets/1', {});
  await page.goto('/data/datasets/1');
  const successBg = await submitAndReadToastColor(page);

  // 2) 오류 경로 — 같은 페이지에 PUT 400 을 덧등록하고(나중에 등록한 라우트가 우선) 다시 저장한다.
  //    새 탭(newPage)을 쓰면 인증 fixture 가 그 페이지에는 적용되지 않아 로그인으로 튕긴다.
  await mockApi(
    page,
    'PUT',
    '/api/v1/datasets/1',
    { message: '업데이트에 실패했습니다.' },
    { status: 400 },
  );
  await page.reload();
  const errorBg = await submitAndReadToastColor(page);

  // 두 색이 모두 실제로 읽혔는지 먼저 확인 — 투명이면 비교 자체가 공허하다.
  expect(successBg).toMatch(/^rgba?\(/);
  expect(errorBg).toMatch(/^rgba?\(/);
  expect(successBg).not.toBe('rgba(0, 0, 0, 0)');

  expect(
    errorBg,
    `성공(${successBg})과 오류(${errorBg}) 토스트 배경이 같다 — richColors 가 적용되지 않았다`,
  ).not.toBe(successBg);
});

/**
 * 알림 종류별 글자 대비(WD-1910). sonner 의 richColors 기본 글자색은 밝은 배경에서 4.5:1 에 못 미치므로
 * 렌더된 계산 색으로 제목·설명 대비를 잰다.
 */
const TOAST_TYPES = ['success', 'error', 'warning', 'info'] as const;
type ToastType = (typeof TOAST_TYPES)[number];

const titleOf = (type: ToastType) => `${type} 알림 제목`;
const descriptionOf = (type: ToastType) => `${type} 알림 설명`;

/** 앱이 E2E 빌드에서 내놓은 toast(main.tsx)로 설명 붙은 알림을 띄우고, 다 나타난(불투명·전환 종료) 뒤의 요소를 돌려준다. */
async function showToast(page: Page, type: ToastType) {
  await page.evaluate(
    ({ type, title, description }) => {
      if (!window.__e2eToast) throw new Error('window.__e2eToast 가 없습니다 — E2E 빌드(__E2E__)로 띄운 앱인지 확인하세요');
      window.__e2eToast[type](title, { description, duration: 60_000 });
    },
    { type, title: titleOf(type), description: descriptionOf(type) },
  );
  const toast = page.locator(`[data-sonner-toast][data-type="${type}"]`);
  await expect(toast).toHaveCSS('opacity', '1');
  await expect.poll(() => toast.evaluate((el) => el.getAnimations().length)).toBe(0);
  return toast;
}

/** 다음 종류를 띄우기 전에 지금 알림을 닫고 사라지기를 기다린다. */
async function dismissToasts(page: Page) {
  await page.evaluate(() => window.__e2eToast?.dismiss());
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
}

/** 데이터셋 상세를 열고 제목이 보일 때까지 기다린다 — 앱의 Toaster 가 붙은 뒤에 알림을 띄우기 위해서다. */
async function openDetailPage(page: Page) {
  await setupDetailPageMocks(page);
  await page.goto('/data/datasets/1');
  await expect(page.getByRole('heading', { name: '기본 정보' })).toBeVisible({ timeout: 15000 });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`알림 글자 대비 (${colorScheme}) (WD-1910)`, { tag: '@layout' }, () => {
    test.use({ colorScheme });

    test('성공·오류·경고·정보 알림의 제목과 설명 글자 대비가 4.5:1 이상이다', async ({ authenticatedPage: page }) => {
      await openDetailPage(page);
      for (const type of TOAST_TYPES) {
        await showToast(page, type);
        // OS 설정이 알림 테마까지 닿는지 확인해야 다크 시험이 의미가 있다.
        await expect(page.locator('[data-sonner-toaster]')).toHaveAttribute('data-sonner-theme', colorScheme);
        const selector = `[data-sonner-toast][data-type="${type}"]`;
        const [title] = await measureTextContrast(page, `${selector} [data-title]`, `^${titleOf(type)}$`);
        const [description] = await measureTextContrast(
          page,
          `${selector} [data-description]`,
          `^${descriptionOf(type)}$`,
        );
        // 대상을 못 찾으면 undefined 라 실패한다.
        expect.soft(title, `${type} 제목`).toBeGreaterThanOrEqual(4.5);
        expect.soft(description, `${type} 설명`).toBeGreaterThanOrEqual(4.5);
        await dismissToasts(page);
      }
    });

    test('성공·오류·경고·정보 알림의 배경색이 모두 다르다', async ({ authenticatedPage: page }) => {
      await openDetailPage(page);
      const backgrounds: string[] = [];
      for (const type of TOAST_TYPES) {
        const toast = await showToast(page, type);
        backgrounds.push(await toast.evaluate((el) => getComputedStyle(el).backgroundColor));
        await dismissToasts(page);
      }

      expect(backgrounds).not.toContain('rgba(0, 0, 0, 0)');
      expect(new Set(backgrounds).size, backgrounds.join(' / ')).toBe(4);
    });
  });
}
