import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';

import { createAiClassifyCredential, createAiCredential, createAiSettings } from '../../factories/admin.factory';
import {
  mockAiClassifyCredential,
  mockAiCredential,
  setupAdminAuth,
  setupSettingsMocks,
} from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * #707 — AI 분류(AI_CLASSIFY) 전용 공급자 탭. 미설정이면 AI 에이전트(채팅) 설정을 통째로 쓰고,
 * 설정하면 분류 묶음(인증·키·모델)만 쓴다. 고정 문구는 전체 문자열로 단언한다.
 */

const USING_CHAT = 'AI 에이전트 설정을 사용 중입니다.';
const CLEAR_LABEL = '분류 전용 설정 해제';

const screenshotPath = (name: string) =>
  path.resolve(__dirname, '..', '..', '..', 'test-results', 'tc', 'ai-classify-settings', name);

const classifyPanel = (page: Page) => page.getByRole('tabpanel', { name: 'AI 분류' });

async function openClassifyTab(page: Page) {
  await page.goto('/admin/settings');
  await page.getByRole('tab', { name: 'AI 분류' }).click();
}

// WD-1435: 문구·요청 본문·dirty/되돌리기·늦은 응답 폐기 시험은 src/pages/admin/settings-ai-classify.test.tsx(vitest)로 옮겼다. 화면당 @wiring 1건만 남긴다.
test.describe('AI 분류 전용 공급자 탭(#707)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSettingsMocks(page, { ai: createAiSettings() });
    await mockAiCredential(page, createAiCredential({ agentType: 'cli-api', configured: true, secretFieldNames: ['apiKey'] }));
  });

  test('설정하기 → sdk + 토큰 + Haiku 저장 시 PUT 에 모델이 실리고 설정 상태로 바뀐다', { tag: ['@wiring', '@smoke'] }, async ({
    authenticatedPage: page,
  }) => {
    const calls = await mockAiClassifyCredential(page, () =>
      calls.puts.length > 0
        ? createAiClassifyCredential({ configured: true, secretFieldNames: ['oauthToken'], model: 'claude-haiku-4-5' })
        : createAiClassifyCredential(),
    );
    await openClassifyTab(page);
    const panel = classifyPanel(page);

    await panel.getByRole('button', { name: '분류 전용 설정하기' }).click();
    await expect(panel.getByText('AI 분류에 사용할 에이전트 유형')).toBeVisible();
    // 분류 탭에는 채팅 탭의 "AI 설정이 없습니다" 경고도, 인증 확인 버튼도 없다.
    await expect(panel.getByText('AI 설정이 없습니다. 설정해야 AI 기능을 쓸 수 있습니다.')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '인증 확인' })).toHaveCount(0);

    await panel.locator('#ai-classify-oauth-token').fill('sk-ant-oat01-classify');
    await panel.locator('#ai-classify-model').click();
    await page.getByRole('option', { name: 'Claude Haiku 4.5' }).click();
    await panel.getByRole('button', { name: '저장' }).click();

    await expect.poll(() => calls.puts.length).toBe(1);
    expect(calls.puts[0]).toEqual({
      agentType: 'sdk',
      payload: {},
      secret: { oauthToken: 'sk-ant-oat01-classify' },
      model: 'claude-haiku-4-5',
      expectedUpdatedAt: {},
    });
    await expect(panel.getByText(USING_CHAT, { exact: true })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: CLEAR_LABEL })).toBeVisible();
    await page.screenshot({ path: screenshotPath('classify-configured.png'), fullPage: true });
  });
});
