/**
 * 스마트 작업 새 폼 — 만들기 저장 대표 흐름 E2E (WD-1153·WD-1438)
 *
 * 라우트(/ai-insights/jobs/new) → 새 작업 폼 → POST /proactive/jobs → 상세(/ai-insights/jobs/:id) 이동·토스트까지 실제 앱 셸 위에서 한 번 지킨다.
 * 이탈 뒤 늦게 온 만들기 실패·성공 알림, 이름 중복 알림(예전 이 파일의 시험들)은 vitest(ProactiveJobDetailPage.form.test.tsx)로 옮겼다 —
 * 그 시험들의 이탈은 사이드바 대신 화면 옆 일반 링크로 하며, 실제 사이드바 링크가 미저장 가드에 걸리는 배선은
 * job-detail.spec.ts 「이슈 #640」(@flow) 이 지킨다.
 */

import { createJob } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupJobDetailMocks, setupNewJobMocks } from '../../fixtures/ai-insight.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test(
  '새 작업: 이름·프롬프트를 채워 만들면 POST payload 가 나가고 작업 상세로 이동해 토스트가 한 번 뜬다 (WD-1153)',
  { tag: ['@flow', '@smoke'] },
  async ({ authenticatedPage: page }) => {
    await setupNewJobMocks(page);
    await setupJobDetailMocks(page, 77);
    const payloads: { name: string; prompt: string }[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/jobs',
      (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        payloads.push(route.request().postDataJSON() as { name: string; prompt: string });
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify(createJob({ id: 77, name: '주간 보고' })),
        });
      },
    );

    await page.goto('/ai-insights/jobs/new');
    await page.locator('#job-name').fill('주간 보고');
    await page.locator('#job-prompt').fill('어제 결과를 요약하세요');
    await page.getByRole('button', { name: '만들기', exact: true }).click();

    await expect(page).toHaveURL(/\/ai-insights\/jobs\/77$/);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ name: '주간 보고', prompt: '어제 결과를 요약하세요' });
    await expect(page.getByText('작업이 생성되었습니다.', { exact: true })).toHaveCount(1);
  },
);
