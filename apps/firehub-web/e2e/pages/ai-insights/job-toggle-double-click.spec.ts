import type { Page } from '@playwright/test';

import { createJob } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 스마트 작업 목록 — 활성 스위치 더블클릭 중복 요청 방지 E2E (WD-511)
 * - 전환 요청이 진행 중인 동안 스위치가 잠기고 요청한 값을 바로 보이는지,
 *   더블클릭해도 끄기(POST /disable)·켜기(PUT) 요청이 한 번만 나가는지를 실제 요청 수로 검증한다.
 * - 요청 수·잠금 표시 시험은 ProactiveJobListPage.more.test.tsx(vitest)로 옮겼고, 여기엔 포커스가 남는지 보는 키보드 시험만 남는다(WD-1438).
 */

const DELAY_MS = 500;

/**
 * 한 작업의 목록·끄기·켜기 API 를 모킹한다 — 서버 상태(enabled)를 들고 있어
 * 끄기/켜기 성공 뒤 재조회가 바뀐 값을 돌려준다. 각 요청 수를 세고, 응답을 지연시켜 진행 중 상태를 관찰한다.
 */
async function mockToggleJob(
  page: Page,
  { initialEnabled, status = 200 }: { initialEnabled: boolean; status?: number },
) {
  const state = { enabled: initialEnabled };
  const counts = { disable: 0, put: 0 };
  const putPayloads: unknown[] = [];

  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/jobs',
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([createJob({ id: 1, name: '잡 1', enabled: state.enabled })]),
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/jobs/1/disable',
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      counts.disable += 1;
      await new Promise((r) => setTimeout(r, DELAY_MS));
      if (status === 200) state.enabled = false;
      return route.fulfill({ status, contentType: 'application/json', body: '{}' });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/jobs/1',
    async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      counts.put += 1;
      putPayloads.push(route.request().postDataJSON());
      await new Promise((r) => setTimeout(r, DELAY_MS));
      if (status === 200) state.enabled = true;
      return route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(status === 200 ? createJob({ id: 1, name: '잡 1', enabled: true }) : {}),
      });
    },
  );
  return { counts, putPayloads };
}

test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('스마트 작업 목록 — 활성 스위치 더블클릭 (WD-511)', () => {
  test('키보드로 전환해도 요청 중 포커스가 스위치에 남는다(disabled 로 포커스를 잃지 않음)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const { counts } = await mockToggleJob(page, { initialEnabled: true });
    await page.goto('/ai-insights/jobs');

    const toggle = page.getByRole('switch', { name: '잡 1 활성화' });
    await toggle.focus();
    await page.keyboard.press('Space');
    // 요청 중: 잠겼지만(aria-disabled) 포커스는 그대로, 한 번 더 눌러도 요청은 1회
    await expect(toggle).toHaveAttribute('aria-disabled', 'true');
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByText('작업이 비활성화되었습니다.')).toBeVisible();
    await expect(toggle).toBeFocused();
    await expect(toggle).not.toBeChecked();
    expect(counts.disable).toBe(1);
  });
});
