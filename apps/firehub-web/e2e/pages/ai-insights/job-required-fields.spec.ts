/**
 * 스마트 작업 폼 — 필수 칸 라벨의 모양과 라벨 클릭 초점 E2E (WD-928)
 *
 * 결함: 이름·프롬프트 칸에 별표(*)만 있고 스크린리더는 "필수"를 읽지 않았다. 이제 칸에 aria-required="true", 라벨의 별표는 aria-hidden 이라
 * 접근 가능한 이름은 별표 없이 읽힌다 — 이 aria 속성·이름 검증은 vitest(ProactiveJobDetailPage.form.test.tsx)로 옮겼다.
 *
 * 판정 태그 @layout·@input — 보이는 라벨은 별표가 같은 줄·보통 공백으로 붙는지(innerText 의 줄바꿈 여부 = 렌더 기하)를 보고,
 * 라벨을 누르면 칸에 초점이 가는지(포커스)를 본다. 둘 다 happy-dom 이 재지 못한다.
 */

import type { Page } from '@playwright/test';

import { mockProactivePermissions, setupJobDetailMocks, setupNewJobMocks } from '../../fixtures/ai-insight.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/** 필수 칸 공통 검증 — 보이는 라벨 모양(별표가 같은 줄), 라벨 클릭 포커스 */
async function expectRequiredLabel(page: Page, id: string, name: string) {
  const field = page.locator('#' + id);
  const label = page.locator('label[for="' + id + '"]');
  // 별표는 같은 줄·보통 공백 그대로 보이고 보조기술에서만 숨는다
  // 문자열 비교는 공백을 정규화해 flex 간격 회귀(innerText 의 \n)를 놓치므로 정규식을 쓴다
  await expect(label).toHaveText(new RegExp('^' + name + ' \\*$'), { useInnerText: true });
  await label.click();
  await expect(field).toBeFocused();
}

test.describe('스마트 작업 폼 — 필수 칸 라벨 (WD-928)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
  });

  test('새 작업: 라벨의 별표가 같은 줄에 있고 라벨을 누르면 칸에 초점이 간다', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
    await setupNewJobMocks(page);
    await page.goto('/ai-insights/jobs/new');
    await expectRequiredLabel(page, 'job-name', '작업 이름');
    await expectRequiredLabel(page, 'job-prompt', '분석 프롬프트');
  });

  test('편집: 라벨의 별표가 같은 줄에 있고 라벨을 누르면 칸에 초점이 간다', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
    await setupJobDetailMocks(page, 1);
    await page.goto('/ai-insights/jobs/1');
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('#job-name')).toHaveValue('매일 현황 리포트');
    await expectRequiredLabel(page, 'job-name', '작업 이름');
    await expectRequiredLabel(page, 'job-prompt', '분석 프롬프트');
  });
});
