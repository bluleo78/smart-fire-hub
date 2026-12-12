import type { Page } from '@playwright/test';

import { createAiCredential, createAiSettings } from '../../factories/admin.factory';
import {
  mockAiAuthStatus,
  mockAiCredential,
  setupAdminAuth,
  setupSettingsMocks,
} from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * Task 12 — AI 자격증명(`ai.credential`) 전용 화면 E2E.
 *
 * <b>이 파일이 대체하는 것</b>: 옛 스펙(853줄, 14 테스트)은 삭제된 3키 번들 UI(그룹 배지 ·
 * [재정의 해제] · [저장된 OAuth 토큰 삭제] · 부분 해제 실패)를 검증했다. Task 11 이 그 UI 자체를
 * 지우고 유형별 폼으로 재작성했으므로(`AiCredentialFieldset.tsx`), 그 UI를 겨눈
 * 단언은 전부 "존재하지 않는 요소를 찾다가 타임아웃"으로만 실패해 신호가 없다 — 옛 시나리오의
 * 운명은 각 테스트 앞 주석에 남긴다(무엇을 대체했는지, 왜 그냥 지웠는지).
 *
 * <b>범위</b>: 브리프(`task-12-brief.md`)의 9개 시나리오 + 보강(저장 페이로드가 손대지 않은
 * 비밀을 안 싣는다 / 미저장 입력 경고 문구) + AI 동작 설정 6키가 테넌트 전용 평면 설정으로
 * 그려지는지(플랫폼·재정의 개념 부재, 기본값 힌트, 저장 페이로드). 권위는 설계서
 * (`docs/superpowers/specs/2026-09-19-typed-ai-settings-design.md`) "화면" 절이다 — 카피가
 * 그대로 고정하는 문구는 부분 매치가 아니라 전체 문자열로 단언한다(리뷰가 지적한 "문구가
 * 바뀌어도 초록"을 막기 위해).
 *
 * <b>#706 — 자격증명과 AI 동작 설정은 테넌트 전용이다.</b> 유형 선택 라디오도 삭제(DELETE) 경로도
 * 없다 — "미설정이면 안내 + 폼, 저장은 PUT 하나, DELETE 없음"을 고정한다.
 */

/**
 * 자격증명 `fieldset` 전체. `<fieldset>` 의 기본 접근성 role 은 `group` 이고, 안의 `<legend>`
 * ("자격증명")이 그 group 의 접근 가능한 이름이 된다 — `AiCredentialFieldset.tsx` 가 정상 렌더
 * 경로·조회 실패(`loadFailed`) 경로 둘 다에서 이 legend 를 쓰므로 두 경우 모두 잡힌다.
 *
 * 옛 스펙의 `credentialGroup`(`fieldset:has(#ai-agent-type)`)과 같은 스코프 <b>역할</b>이다 —
 * "재정의 배지·버튼이 이 안에는 없다"를 단언하려면 AI 탭 전체가 아니라 이 안으로 좁혀야 한다.
 * 동작 설정 6키(모델·최대 턴 수 등)는 여전히 개별 배지·버튼을 갖고(설계서 "적용 범위는 AI
 * 자격증명 그룹뿐이다"), 그 요소들과 섞이면 "전부 지웠는데도 통과"하는 공허한 부재 단언이 된다.
 */
const credentialGroup = (page: Page) => page.getByRole('group', { name: '자격증명' });

// WD-1435: 자격증명·인증 배지·동작 설정·저장 요청 모양 시험은 src/pages/admin/settings-tenant-ai.test.tsx(vitest)로 옮겼다.
// @wiring(저장 PUT 한 번) 대표 흐름은 같은 AI 탭을 보는 ai-hosting-declaration.spec.ts 가 맡으므로 여기엔 375px 폭을 재는 @layout 1건만 남긴다.
test.describe('테넌트별 AI 자격증명 — 유형별 화면과 미설정 안내(Task 12, #706)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    // 동작 설정 6키(모델·최대 턴 수 등)는 자격증명과 별도 자원이지만 같은 페이지·같은 로딩
    // 게이트를 공유한다(`SettingsPage` 는 `behaviorLoading || cred.isLoading` 을 함께 본다) —
    // 모킹하지 않으면 이 화면 자체가 뜨지 않는다.
    await setupSettingsMocks(page, { ai: createAiSettings() });
  });

  /**
   * 회귀 가드(WD-358): 375 폭에서 「인증 확인」 버튼이 키 입력과 한 줄에 붙어 OAuth 토큰·API 키 칸이 91px 로 줄었다.
   * 이제 좁은 화면에서는 버튼이 입력 아래 줄로 내려가 키 칸이 자격증명 묶음 폭 대부분을 쓴다.
   */
  test('모바일 폭(375)에서 OAuth 토큰 칸이 넓게 보이고 「인증 확인」은 아래 줄에 있다 (WD-358)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await mockAiCredential(
      page,
      createAiCredential({ agentType: 'sdk', configured: true, secretFieldNames: ['oauthToken'] }),
    );
    await mockAiAuthStatus(page, () => ({ valid: true, email: 'tenant@example.com' }));
    await page.goto('/admin/settings');

    const input = page.locator('#ai-cred-oauth-token');
    await expect(input).toBeVisible();
    const inputBox = (await input.boundingBox())!;
    const groupBox = (await credentialGroup(page).boundingBox())!;
    // 예전엔 91px — 묶음 안쪽 폭의 대부분(80% 이상)을 쓴다
    expect(inputBox.width).toBeGreaterThan(groupBox.width * 0.8);

    const verify = credentialGroup(page).getByRole('button', { name: '인증 확인' }).first();
    const verifyBox = (await verify.boundingBox())!;
    expect(verifyBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
  });
});
