import type { Page } from '@playwright/test';

import { createJob, createTemplates } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * ChannelRecipientEditor 웹훅 채널 키보드 해제 E2E (WD-994)
 *
 * 판정 태그 @input — 카드가 사라져도 키보드 초점이 body 로 떨어지지 않고 이메일 체크박스로 가는지(WCAG 2.4.3 초점 이동)는 happy-dom 이 못 본다.
 * 4채널 체크박스·미지원 채널·수신자 칩·이메일 중복·웹훅 저장 payload 등 나머지 검증은 vitest(ProactiveJobDetailPage.form.test.tsx)로 옮겼다.
 */

const HOOK = 'https://example.com/hook';
const CHAT = { type: 'CHAT', recipientUserIds: [], recipientEmails: [] };

/** 작업 상세에서 편집 모드로 진입해 전달 채널 편집기를 띄운다 */
async function openChannelEditor(page: Page, channels: unknown[]) {
  const job = createJob({ id: 1, config: { channels } });
  await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', job);
  await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions', []);
  await mockApi(page, 'GET', '/api/v1/proactive/templates', createTemplates());
  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
  await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/anomaly-events', []);
  await mockApi(page, 'GET', '/api/v1/users', { content: [], totalElements: 0, totalPages: 0, page: 0, size: 20 });

  await page.goto('/ai-insights/jobs/1');
  await page.getByRole('button', { name: '편집' }).click();
}

test.beforeEach(async ({ authenticatedPage: page }) => {
  // 편집 버튼은 proactive:write 가 있어야 보인다(WD-133)
  await mockProactivePermissions(page);
});

// WCAG 2.4.3: 카드가 사라져도 키보드 초점이 body 로 떨어지지 않고 이메일 체크박스로 간다
test('웹훅을 키보드로 해제하면 초점이 이메일 체크박스로 옮겨진다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await openChannelEditor(page, [CHAT, { type: 'WEBHOOK', url: HOOK }]);

  const webhook = page.getByRole('checkbox', { name: /웹훅/ });
  await expect(webhook).toBeChecked({ timeout: 5000 });
  await webhook.focus();
  await page.keyboard.press('Space');

  await expect(page.getByRole('checkbox', { name: /웹훅/ })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /이메일/ })).toBeFocused();
});
