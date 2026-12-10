import type { Page } from '@playwright/test';

import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * 리포트 목록 탭 조회 실패 E2E (WD-1347)
 * - 고정 문장 대신 서버 사유와 「다시 시도」가 보이는지, 4xx 는 버튼 없이 사유만, 403 은 권한 안내인지 검증한다.
 */
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
  await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);
  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
});

const REPORT = {
  executionId: 11,
  jobId: 3,
  jobName: '월간 화재 통계',
  title: '복구된 리포트',
  summary: null,
  securityLevel: null,
  completedAt: '2026-08-01T00:00:00Z',
  jobTimezone: 'Asia/Seoul',
};

/** 리포트 목록 GET 만 가로챈다 — failing 이 true 인 동안 주어진 상태로 실패 응답하고, false 가 되면 정상 응답으로 돌린다(5xx 는 쿼리가 자동 재시도하므로 호출 횟수 대신 플래그로 가른다) */
async function routeReports(page: Page, status: number, message: string, state: { failing: boolean; calls?: number }) {
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/reports',
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      // 호출 수는 「다시 시도」 뒤 새 요청이 실제로 나갔는지 가르는 데 쓴다(남아 있는 이전 안내와 구분)
      state.calls = (state.calls ?? 0) + 1;
      if (state.failing) {
        return route.fulfill({
          status,
          contentType: 'application/json',
          body: JSON.stringify({ status, message }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([REPORT]),
      });
    },
  );
}

test.describe('리포트 목록 조회 실패', () => {
  test('500 이면 서버 사유와 「다시 시도」가 보이고, 누르면 다시 조회해 행이 나온다', async ({
    authenticatedPage: page,
  }) => {
    const state = { failing: true };
    await routeReports(page, 500, '요청을 처리하지 못했습니다', state);

    await page.goto('/ai-insights/reports');
    await expectTableErrorAlert(page, '요청을 처리하지 못했습니다', { action: '다시 시도' });

    state.failing = false;
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByText('복구된 리포트')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('계속 500 이면 「다시 시도」 뒤에도 서버 사유와 버튼이 다시 보인다', async ({
    authenticatedPage: page,
  }) => {
    const state: { failing: boolean; calls?: number } = { failing: true };
    await routeReports(page, 500, '요청을 처리하지 못했습니다', state);

    await page.goto('/ai-insights/reports');
    await expectTableErrorAlert(page, '요청을 처리하지 못했습니다', { action: '다시 시도' });
    const callsBeforeRetry = state.calls ?? 0;
    await page.getByRole('button', { name: '다시 시도' }).click();
    // 눌렀을 때 새 조회가 실제로 나가야 한다 — 이전 안내가 그대로 남아 통과하는 것을 막는다
    await expect.poll(() => state.calls ?? 0).toBeGreaterThan(callsBeforeRetry);
    await expectTableErrorAlert(page, '요청을 처리하지 못했습니다', { action: '다시 시도' });
    // 다시 실패하면 초점이 다시 「다시 시도」 버튼으로 돌아온다 — Table 에 tableProps 를 연결했는지(초점 복구) 가르는 근거
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  test('400 이면 서버 사유만 보이고 「다시 시도」는 없다', async ({ authenticatedPage: page }) => {
    await routeReports(page, 400, '요청 형식이 올바르지 않습니다', { failing: true });

    await page.goto('/ai-insights/reports');
    await expectTableErrorAlert(page, '요청 형식이 올바르지 않습니다');
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test('403 이면 기존 권한 안내가 보이고 「다시 시도」는 없다', async ({ authenticatedPage: page }) => {
    await routeReports(page, 403, '접근 권한이 없습니다', { failing: true });

    await page.goto('/ai-insights/reports');
    await expect(page.getByTestId('reports-forbidden')).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });
});
