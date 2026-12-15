/**
 * 파이프라인 편집기 머리글 — 「파이프라인 목록으로」 뒤로 가기 링크 키보드 E2E (WD-527, WD-1439 정리)
 *
 * 링크 구조(이름 있는 링크 하나·버튼 중첩 없음)·클릭 이동·미저장 이탈 가드는 vitest 로 옮겼다
 * (src/pages/pipeline/PipelineEditorPage.basics.test.tsx). 남긴 것은 Tab 키 이동이 같은 컨트롤에 두 번 멈추지 않음 —
 * 실제 포커스 이동이라 happy-dom 에서 잴 수 없다(@input).
 *
 * 과거에는 `<a><button aria-label="파이프라인 목록으로">` 처럼 링크 안에 버튼이 중첩되어 있어(대화형 요소 중첩)
 * Tab 이 같은 컨트롤에 두 번(링크 → 안쪽 버튼) 멈추고, 스크린리더도 같은 컨트롤을 두 번 안내했다.
 * 상세(/pipelines/:id)·새로 만들기(/pipelines/new) 두 화면에서 Shift+Tab → Tab 으로 같은 링크, 다음 Tab 은 다른 컨트롤임을 본다.
 */

import type { Page } from '@playwright/test';

import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

const BACK_NAME = '파이프라인 목록으로';

/** 검증할 두 진입 화면 — 각 화면에 필요한 API 모킹을 함께 둔다 */
const SCENARIOS: { label: string; path: string; setup: (page: Page) => Promise<void> }[] = [
  {
    label: '기존 파이프라인 상세',
    path: '/pipelines/1',
    setup: (page) => setupPipelineEditorMocks(page, 1),
  },
  {
    label: '새 파이프라인',
    path: '/pipelines/new',
    // 신규 생성은 ID 없이 진입하므로 데이터셋 목록만 필요하다
    setup: (page) =>
      mockApi(page, 'GET', '/api/v1/datasets', {
        content: [], page: 0, size: 1000, totalElements: 0, totalPages: 0,
      }),
  },
];

/** 현재 포커스된 요소가 뒤로 가기 링크 자신이거나 그 안에 있는지 판정한다 — 링크는 접근 이름으로 찾는다 */
async function focusIsOnOrInsideBackLink(page: Page): Promise<{ onLink: boolean; insideLink: boolean }> {
  return page.getByRole('link', { name: BACK_NAME }).evaluate((link) => {
    const active = document.activeElement;
    return {
      onLink: active === link,
      insideLink: !!active && active !== link && link.contains(active),
    };
  });
}

test.describe('파이프라인 편집기 — 뒤로 가기 링크 키보드 (WD-527)', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  for (const scenario of SCENARIOS) {
    test(`${scenario.label}: 키보드 Tab 정지가 하나뿐이다`, async ({ authenticatedPage: page }) => {
      await scenario.setup(page);
      await page.goto(scenario.path);

      const backLink = page.getByRole('link', { name: BACK_NAME });
      await expect(backLink).toBeVisible();
      await backLink.focus();
      await expect(backLink).toBeFocused();

      // 앞으로 한 칸 갔다가 다시 Tab — 같은 링크로 돌아와야 한다
      await page.keyboard.press('Shift+Tab');
      await expect(backLink).not.toBeFocused();
      await page.keyboard.press('Tab');
      await expect(backLink).toBeFocused();

      // 다음 Tab 은 링크도, 링크 안 요소도 아닌 다른 컨트롤로 가야 한다(중첩 버튼에 한 번 더 멈추지 않음)
      await page.keyboard.press('Tab');
      const focus = await focusIsOnOrInsideBackLink(page);
      expect(focus.onLink).toBe(false);
      expect(focus.insideLink).toBe(false);
      // 포커스가 어딘가의 실제 요소로 이동했는지 확인(body 로 빠지지 않음)
      const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
      expect(activeTag).not.toBe('BODY');
    });
  }
});
