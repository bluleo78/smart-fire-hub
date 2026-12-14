/**
 * 스마트 작업 — 실행 주기 「직접 입력」 칸이 입력 중 사라지지 않는다 E2E (WD-962)
 *
 * 결함: 칸을 보일지를 입력값이 프리셋과 같은지로 매 렌더 다시 정해, `0 9 * * 1,3` 을 치다 `0 9 * * 1`(프리셋)이 되는 순간
 * 칸이 사라지고 초점이 풀렸다. 이제 「직접 입력」을 고른 사실을 기억해 값이 프리셋과 같아져도 칸을 유지한다.
 *
 * 판정 태그 @input — 칸이 남는 것뿐 아니라 「초점이 그대로 남아 이어 칠 수 있다」(포커스·키 입력)가 핵심이라 happy-dom 이 재지 못한다.
 * 칸 유지·cron 해석 문구·저장 payload·aria 같은 나머지 검증은 vitest(ProactiveJobDetailPage.form.test.tsx)로 옮겼다.
 * 칸을 닫지 않는 것을 확인하는 시험은 글자마다 치는 pressSequentially·press 만 쓴다 — fill 은 중간 값을 건너뛰어 결함을 못 잡는다.
 */

import type { Page } from '@playwright/test';

import type { ProactiveJob } from '@/api/proactive';

import { createJob } from '../../factories/ai-insight.factory';
import {
  captureJobWrites,
  mockProactivePermissions,
  setupJobDetailMocks,
  setupNewJobMocks,
} from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { JOB_CRON_PREVIEW_PATH, mockCronPreview } from '../../fixtures/cron-preview.fixture';

const cronInput = (page: Page) => page.getByPlaceholder('0 9 * * *');
const presetSelect = (page: Page) => page.locator('#job-cron-preset');
const createButton = (page: Page) => page.getByRole('button', { name: '만들기', exact: true });
const saveButton = (page: Page) => page.getByRole('button', { name: '저장', exact: true });

/**
 * 실행 주기에서 「직접 입력」을 고른다.
 * 고른 뒤 목록이 닫히며 초점이 선택 칸(트리거)으로 돌아올 때까지 기다린다(WD-1431 Task 4 리뷰 I3). 그 복귀보다 먼저 다음 동작이
 * Cron 칸에 치기 시작하면 복귀가 초점을 빼앗아, 이어 치는 공백이 트리거의 목록을 다시 열고 남은 글자·클릭이 열린 목록으로 갔다.
 */
async function chooseCustom(page: Page) {
  await presetSelect(page).click();
  await page.getByRole('option', { name: '직접 입력' }).click();
  await expect(presetSelect(page)).toBeFocused();
}

/** 기존 작업 상세를 지정한 cron 으로 띄운다(나중 등록 라우트가 이긴다). */
async function openJob(page: Page, cronExpression: string, overrides: Partial<ProactiveJob> = {}) {
  await setupJobDetailMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1, cronExpression, ...overrides }));
  await page.goto('/ai-insights/jobs/1');
  await expect(page.getByRole('heading', { name: '매일 현황 리포트' })).toBeVisible();
}

test.describe('스마트 작업 — 「직접 입력」 칸 초점 유지 (WD-962)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
  });

  test(
    '새 작업: 치는 중 프리셋과 같아져도 칸·초점이 남아 0 9 * * 1,3 으로 만들어진다',
    { tag: ['@input'] },
    async ({ authenticatedPage: page }) => {
      await setupNewJobMocks(page);
      const preview = await mockCronPreview(page, JOB_CRON_PREVIEW_PATH);
      const writes = await captureJobWrites(page);
      await page.goto('/ai-insights/jobs/new');

      await page.locator('#job-name').fill('주기 시험');
      await page.locator('#job-prompt').fill('어제 결과를 요약하세요');
      await chooseCustom(page);

      await cronInput(page).pressSequentially('0 9 * * 1');
      // 여기서 값이 프리셋(매주 월요일 오전 9시)과 같아진다 — 그래도 칸이 남아 초점을 쥐고 있어야 한다
      await expect(cronInput(page)).toBeFocused();
      await expect(presetSelect(page)).toHaveText('직접 입력');
      await page.keyboard.type(',3');

      await expect(cronInput(page)).toHaveValue('0 9 * * 1,3');
      await expect.poll(() => preview.lastRequest()?.searchParams.get('cron')).toBe('0 9 * * 1,3');
      await createButton(page).click();
      await expect.poll(() => writes.posts.length).toBe(1);
      expect(writes.posts[0].cronExpression).toBe('0 9 * * 1,3');
    },
  );

  test(
    '편집: 사용자 정의 값을 고치다 프리셋과 같아져도 칸·초점이 남는다',
    { tag: ['@input'] },
    async ({ authenticatedPage: page }) => {
      await mockCronPreview(page, JOB_CRON_PREVIEW_PATH);
      const writes = await captureJobWrites(page, 1);
      await openJob(page, '0 9 * * 1,3');

      await page.getByRole('button', { name: '편집' }).click();
      await expect(cronInput(page)).toHaveValue('0 9 * * 1,3');
      await cronInput(page).focus();
      await page.keyboard.press('End');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');

      await expect(cronInput(page)).toBeFocused();
      await expect(cronInput(page)).toHaveValue('0 9 * * 1');
      await page.keyboard.type(',5');
      await expect(cronInput(page)).toHaveValue('0 9 * * 1,5');

      await saveButton(page).click();
      await expect.poll(() => writes.puts.length).toBe(1);
      expect(writes.puts[0].cronExpression).toBe('0 9 * * 1,5');
    },
  );
});
