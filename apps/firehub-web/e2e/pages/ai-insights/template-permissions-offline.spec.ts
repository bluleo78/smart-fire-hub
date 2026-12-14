import type { Page } from '@playwright/test';

import { PERMISSIONS_OFFLINE_MESSAGE } from '../../../src/hooks/useOnlineStatus';
import { createTemplate } from '../../factories/ai-insight.factory';
import { setupNewJobMocks, setupTemplateDetailMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { pausePermissionsQuery } from '../../fixtures/permissions-offline.fixture';

/**
 * WD-1234: 권한 조회가 오프라인으로 멈추면(pending + paused) TanStack Query v5 의 query.isLoading
 * (= isPending && isFetching)이 false 라 권한을 모르는데도 「권한 없음」으로 단정해,
 * 쓰기 권한자에게 조회 전용 안내가 뜨던 결함. 멈춘 동안은 안내를 띄우지 않고, 연결되면 실제 권한대로 그린다.
 * 브라우저 오프라인 전환이 판정의 핵심이라 모두 @platform 으로 남긴다(WD-1438).
 */

/** 양식 상세(id 2)가 그려진 뒤 권한 조회를 멈춘다 — 멈춘 채로 단건 화면이 이미 보이는 상황 */
async function pausePermissions(page: Page, permissions: string[]) {
  return pausePermissionsQuery(page, '/ai-insights/templates/2', permissions, () =>
    expect(page.getByText('주간 분석 리포트').first()).toBeVisible(),
  );
}

test.describe('리포트 양식 상세 — 권한 조회 오프라인 멈춤 (WD-1234)', { tag: '@platform' }, () => {
  test('쓰기 권한자 — 권한 조회가 멈춘 동안 조회 전용 안내를 띄우지 않고, 연결되면 편집·복제를 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupTemplateDetailMocks(page, 2, createTemplate({ id: 2, name: '주간 분석 리포트', builtin: false }));
    const permissions = await pausePermissions(page, ['proactive:read', 'proactive:write']);

    await expect(page.getByTestId('template-readonly-notice')).toHaveCount(0);

    await permissions.open();
    await expect(page.getByRole('button', { name: '편집' })).toBeVisible();
    await expect(page.getByRole('button', { name: '복제' })).toBeVisible();
    await expect(page.getByTestId('template-readonly-notice')).toHaveCount(0);
  });

  test('조회 전용 사용자 — 연결되어 권한을 받으면 조회 전용 안내를 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupTemplateDetailMocks(page, 2, createTemplate({ id: 2, name: '주간 분석 리포트', builtin: false }));
    const permissions = await pausePermissions(page, ['proactive:read']);

    await expect(page.getByTestId('template-readonly-notice')).toHaveCount(0);

    await permissions.open();
    await expect(page.getByTestId('template-readonly-notice')).toBeVisible();
    await expect(page.getByRole('button', { name: '편집' })).toHaveCount(0);
  });

  test('새 양식 — 권한 조회가 멈춘 동안 끝없는 골격 대신 연결 대기 안내를 보이고, 연결되면 빌더를 그린다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const permissions = await pausePermissionsQuery(page, '/ai-insights/templates/new', [
      'proactive:read',
      'proactive:write',
    ]);

    await expect(page.getByTestId('template-permission-offline')).toBeVisible();
    await expect(page.getByTestId('template-permission-offline')).toContainText(PERMISSIONS_OFFLINE_MESSAGE);
    await expect(page.getByRole('status').filter({ hasText: PERMISSIONS_OFFLINE_MESSAGE })).toBeVisible();
    await expect(page.getByTestId('template-detail-skeleton')).toHaveCount(0);
    await expect(page.getByTestId('template-readonly-notice')).toHaveCount(0);

    await permissions.open();
    await expect(page.locator('#tpl-name')).toBeVisible();
    await expect(page.getByTestId('template-permission-offline')).toHaveCount(0);
    await expect(page.getByTestId('template-readonly-notice')).toHaveCount(0);
  });

  test('새 작업 — 권한 조회가 멈춘 동안 연결 대기 안내를 보이고, 연결되면 폼을 그린다', async ({ authenticatedPage: page }) => {
    await setupNewJobMocks(page);
    const permissions = await pausePermissionsQuery(page, '/ai-insights/jobs/new', ['proactive:read', 'proactive:write']);

    await expect(page.getByTestId('job-permission-offline')).toContainText(PERMISSIONS_OFFLINE_MESSAGE);

    await permissions.open();
    await expect(page.locator('#job-name')).toBeVisible();
    await expect(page.getByTestId('job-permission-offline')).toHaveCount(0);
  });
});
