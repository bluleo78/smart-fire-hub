import type { Page } from '@playwright/test';

import { createAiCredential, createAiSettings } from '../../factories/admin.factory';
import { mockAiCredential, setupAdminAuth, setupSettingsMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * S3 §5-5 — AI 공급자 호스팅 위치 선언(채팅·분류 자격증명, 임베딩).
 *
 * 서버 계약(Task 1 4171b61d + 231008d7): 자격증명 `payload.hosting`/임베딩 `hosting` 은 'EXTERNAL'|'SELF_HOSTED',
 * Claude 계열의 SELF_HOSTED 는 400, 자체 호스팅으로 "올리는" 선언은 security:settings 가 없으면 403
 * HOSTING_DECLARATION_FORBIDDEN, 전송 대상(공급자·주소)이 바뀌면 선언은 유지되지 않는다. 화면은 같은 규칙으로 먼저
 * 잠그고(권한) 되돌리고(대상 변경) 알린다 — 그래서 저장 바디의 hosting 을 셀 단위로 단언한다.
 *
 * 선언·강등·권한·서버 거부·분류 탭·임베딩 탭의 규칙은 vitest 가 맡는다 — aiHostingDeclaration.test.tsx.
 * 여기에는 설정 화면의 대표 흐름(@wiring)과, 계산된 스타일·호버라 happy-dom 이 재지 못하는 비활성 라벨 흐림(@layout)만 남긴다.
 */

/** 자체 호스팅 선언 권한(security:settings)이 없는 사용자 — setupAdminAuth 의 권한 목록을 덮어쓴다(나중 route 가 이긴다). */
async function withoutSecuritySettings(page: Page) {
  await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['user:read', 'role:read', 'dataset:read', 'ai:settings']);
}

/** 권한 없음 안내(라디오 aria-describedby 본문). */
const NO_PERMISSION_HINT = '보안 설정 권한이 있어야 자체 호스팅으로 선언할 수 있습니다.';

const credentialGroup = (page: Page) => page.getByRole('group', { name: '자격증명' });
const hostingGroup = (page: Page) => credentialGroup(page).getByRole('radiogroup', { name: '호스팅 위치' });

/** 사설 주소 opencode 자격증명(저장된 상태). */
const corpOpencode = (hosting?: 'EXTERNAL' | 'SELF_HOSTED') =>
  createAiCredential({
    agentType: 'opencode',
    configured: true,
    payload: { providerId: 'openai', baseURL: 'http://10.0.0.5/v1', ...(hosting ? { hosting } : {}) },
    secretFieldNames: ['apiKey'],
  });

test.describe('AI 공급자 호스팅 위치 선언 (S3 §5-5)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSettingsMocks(page, { ai: createAiSettings() });
  });

  test(
    'opencode 를 자체 호스팅으로 바꾸면 확인 후 payload.hosting=SELF_HOSTED 로 저장한다',
    { tag: ['@wiring', '@smoke'] },
    async ({ authenticatedPage: page }) => {
      const calls = await mockAiCredential(page, corpOpencode());
      await page.goto('/admin/settings');

      // 저장 문서에 키가 없으면 기본 외부.
      await expect(hostingGroup(page).getByRole('radio', { name: '외부 서비스' })).toBeChecked();
      await hostingGroup(page).getByRole('radio', { name: '자체 호스팅' }).click();

      const dialog = page.getByRole('alertdialog');
      // 보안 탭 선택지와 같은 정책 이름으로 부르고, 등급 이름은 기본 설정의 예시로만 든다(테넌트가 정책을 바꿀 수 있다).
      await expect(dialog).toContainText(
        "자체 호스팅으로 선언하면 AI 분석 정책이 '자체 호스팅 모델만'인 등급(예: 기본 설정의 민감·기밀)의 데이터가 이 공급자로 전송됩니다.",
      );
      // 사설 주소라 공용 주소 경고는 없다.
      await expect(dialog).not.toContainText('공용 인터넷 주소');
      await dialog.getByRole('button', { name: '자체 호스팅으로 선언' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(hostingGroup(page).getByRole('radio', { name: '자체 호스팅' })).toBeChecked();

      await page.getByRole('button', { name: '저장', exact: true }).click();
      await expect.poll(() => calls.puts.length).toBe(1);
      expect(calls.puts[0]).toEqual({
        agentType: 'opencode',
        payload: { providerId: 'openai', baseURL: 'http://10.0.0.5/v1', reasoningEffort: '', hosting: 'SELF_HOSTED' },
        secret: {},
        expectedUpdatedAt: { 'ai.credential': '2026-12-01T09:00:00.123456' },
      });
    },
  );

  test(
    'security:settings 가 없으면 비활성 라디오의 라벨이 흐려지고, 호버해도 툴팁이 라벨을 가리지 않는다',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await withoutSecuritySettings(page);
      await mockAiCredential(page, corpOpencode());
      await page.goto('/admin/settings');

      await expect(hostingGroup(page).getByRole('radio', { name: '자체 호스팅' })).toBeDisabled();
      // 디자인 시스템 09 Disabled — 비활성 항목의 라벨도 50% 로 흐려진다(Label 의 peer-disabled 는 여기서 듣지 않는다).
      await expect(page.locator('label[for="ai-cred-hosting-self"]')).toHaveCSS('opacity', '0.5');
      await expect(page.locator('label[for="ai-cred-hosting-external"]')).toHaveCSS('opacity', '1');
      // 이유는 본문 한 곳에만 — 호버해도 툴팁이 라벨·선택값을 가리지 않는다.
      await page.locator('label[for="ai-cred-hosting-self"]').hover();
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await expect(credentialGroup(page).getByText(NO_PERMISSION_HINT, { exact: true })).toHaveCount(1);
    },
  );
});
