import type { Page } from '@playwright/test';

import { createAiCredential, createAiSettings } from '../../factories/admin.factory';
import { mockAiCredential, setupAdminAuth, setupSettingsMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 설정 페이지 E2E — happy-dom 이 재지 못하는 「실제 입력」 계약만 남아 있다(WD-1435 Task 1).
 *
 * 원래 렌더·저장 페이로드·클라이언트 검증·SMTP 6키·이탈 가드·탭 주소까지 56곳을 갖고 있었고,
 * 그중 happy-dom + MSW 로 재지되는 48곳은 `src/pages/admin/SettingsPage.screen.test.tsx` 로 옮겼다.
 * 남긴 시험은 전부 `@input` — 다음을 재기 때문이다:
 *  - 오류 칸으로의 포커스 이동·복원, 오류 문구·설명과 필드의 접근성 연결(WD-590·WD-643·#727)은
 *    포커스와 실제 낭독 순서라 happy-dom 에서 단언이 흉내 낼 수 없다.
 *  - `pressSequentially('1e')` 같은 실제 number 입력 파이프라인(happy-dom 의 `fill` 은 한 방이라 통과한다).
 *  - 계약 6(필드 비우고 저장 → 오류 칸 포커스 + PUT 미발생)은 위 포커스 단언과 한 세트다.
 *
 * 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 users/me 를 오버라이드한다.
 */

/**
 * 필드 한 개를 감싸는 컨테이너(라벨+배지+입력+안내문).
 *
 * 오류 문구·안내문은 여러 필드에 비슷하게 반복되므로, 컨테이너로 스코프를 좁히지 않으면
 * "어느 필드에 붙었는지"를 검증하지 못한다.
 */
const fieldBox = (page: Page, inputId: string) =>
  page.locator('div.space-y-2', { has: page.locator(`#${inputId}`) });

/**
 * AI 탭 검증 실패 시 「입력값을 확인하세요.」 토스트가 뜨지 않았는지 본다(WD-643).
 *
 * 토스트는 클릭 뒤 비동기로 그려지고 몇 초 뒤 저절로 사라진다. 그래서 `toHaveCount(0)` 처럼 재시도하는 단언은 뜬 토스트가
 * 사라질 때까지 기다려 통과해 버린다(수정 전에도 초록). 토스트가 뜨기에 충분한 시간을 기다린 뒤, 재시도하지 않는 한 번의
 * 개수 확인으로 없음을 단언한다 — 부재 단언이라 기다림이 불가피하다.
 */
async function expectNoValidationToast(page: Page) {
  await page.waitForTimeout(1000);
  expect(await page.getByText('입력값을 확인하세요.').count()).toBe(0);
}

test.describe('설정 페이지', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 오버라이드
    await setupAdminAuth(page);
  });

  /**
   * 저장 페이로드는 AI 동작 설정 6키 중 <b>실제로 바꾼 키만</b> 담는다. 편집하지 않은 키까지 보내면
   * 서버가 기본값으로 내려준 값이 그대로 저장값으로 굳어, 이후 코드 기본값이 바뀌어도 따라가지 않는다.
   */
  test.describe('저장 페이로드 경계', () => {
    /**
     * 계약 6: 편집한 필드를 비우고 저장하면 성공이 아니라 오류다.
     *
     * 실측 결론: 편집 가능 6키 중 5키(max_turns/temperature/max_tokens/session_max_tokens/
     * system_prompt)는 `validate()` 가 빈 값을 먼저 잡아 필드 아래 인라인 오류 + 공통 토스트로
     * 막고, 남은 `ai.model` 은 Select 라 UI 에서 비울 수단이 없다. 즉 "페이로드에서 빠진 키를
     * 이름으로 지목하는" 경로(handleSave 의 droppedChangedKeys)는 UI 로 도달할 수 없다.
     * 그래서 도달 가능한 경로 — 인라인 오류가 필드를 지목 + PUT 미발생 — 를 고정한다.
     */
    test('편집 가능 필드를 비우고 저장하면 필드에 오류가 붙고 PUT 이 발생하지 않는다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await setupSettingsMocks(page);
      const saveCapture = await mockApi(page, 'PUT', '/api/v1/settings', {}, { capture: true });

      await page.goto('/admin/settings');
      await page.locator('#ai-max-turns').fill('');

      const saveButton = page.getByRole('button', { name: '저장' });
      await expect(saveButton).toBeEnabled();
      await saveButton.click();

      // 어떤 필드가 문제인지 그 필드 옆에서 알려준다
      await expect(
        fieldBox(page, 'ai-max-turns').getByText('1~50 사이의 정수를 입력하세요'),
      ).toBeVisible();
      // WD-643: 오류 칸으로 포커스가 가면 「입력값을 확인하세요.」 토스트는 띄우지 않는다(라이브 영역이 칸 낭독과 겹친다)
      await expect(page.locator('#ai-max-turns')).toBeFocused();
      await expectNoValidationToast(page);
      // 성공 토스트가 뜨지 않고, 저장 요청 자체가 나가지 않아야 한다(가짜 성공 금지)
      await expect(page.getByText('설정이 저장되었습니다.')).toHaveCount(0);
      expect(saveCapture.lastRequest()).toBeUndefined();
    });
  });

  /**
   * #727 — 숫자 칸의 표기 검증이 서버와 같은 문법을 쓰고, 서버가 거부하면 그 사유가 화면에 보인다.
   *
   * 예전에는 `Number(raw)` 로 판정해 `1e1`·`5.0` 같은 "JS 로는 정수인" 표기가 통과했고, 원문이 그대로
   * 서버로 가서 400 이 됐다. 화면에는 어느 칸이 왜 틀렸는지 없이 "설정 저장에 실패했습니다."만 떴다.
   */
  test.describe('#727 — 숫자 표기 검증과 서버 거부 사유', () => {
    for (const c of [
      { id: 'ai-max-turns', value: '1e1', message: '1~50 사이의 정수를 입력하세요' },
      { id: 'ai-max-turns', value: '5.0', message: '1~50 사이의 정수를 입력하세요' },
      { id: 'ai-max-tokens', value: '1e3', message: '1~65536 사이의 정수를 입력하세요' },
      { id: 'ai-session-max-tokens', value: '5e4', message: '10,000~200,000 사이의 정수를 입력하세요' },
      { id: 'ai-temperature', value: '1e-1', message: '0.0~1.0 사이의 값을 입력하세요' },
    ]) {
      test(`AI 탭 ${c.id} 에 ${c.value} 를 넣으면 그 칸에 오류가 붙고 PUT 이 나가지 않는다`, { tag: '@input' }, async ({
        authenticatedPage: page,
      }) => {
        await setupSettingsMocks(page);
        const saveCapture = await mockApi(page, 'PUT', '/api/v1/settings', {}, { capture: true });

        await page.goto('/admin/settings');
        await page.locator(`#${c.id}`).fill(c.value);
        await page.getByRole('button', { name: '저장' }).click();

        await expect(fieldBox(page, c.id).getByText(c.message)).toBeVisible();
        // WD-643: 오류 칸으로 포커스가 가면 「입력값을 확인하세요.」 토스트는 띄우지 않는다(라이브 영역이 칸 낭독과 겹친다)
        await expect(page.locator(`#${c.id}`)).toBeFocused();
        await expectNoValidationToast(page);
        await expect(page.getByText('설정이 저장되었습니다.')).toHaveCount(0);
        expect(saveCapture.lastRequest()).toBeUndefined();
      });
    }

    // (WD-906) type="number" 칸은 `1e` 를 ""로 보고해 「포트를 입력하세요」로 잘못 안내하거나 통과시켰다.
    test('SMTP 포트에 1e 를 치고 저장하면 포트 오류가 보이고 저장 요청이 가지 않는다 (WD-906)', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await setupSettingsMocks(page);
      const saveCapture = await mockApi(page, 'PUT', '/api/v1/settings', {}, { capture: true });

      await page.goto('/admin/settings');
      await page.getByRole('tab', { name: '이메일' }).click();
      await expect(page.locator('#smtp-host')).toHaveValue('smtp.gmail.com');
      const port = page.locator('#smtp-port');
      await port.fill('');
      await port.pressSequentially('1e');
      await expect(port).toHaveValue('1e');
      await page.getByRole('button', { name: '저장' }).click();

      await expect(
        page.getByRole('tabpanel', { name: '이메일' }).getByText('1~65535 사이의 정수를 입력하세요'),
      ).toBeVisible();
      expect(saveCapture.lastRequest()).toBeUndefined();
    });

    // (WD-1985) 저장 중 잠긴 버튼은 포커스를 잃으므로, 창을 닫을 때 저장 버튼으로 돌려주는지는 실제 브라우저로만 잴 수 있다.
    test('SMTP 저장이 편집 충돌로 거부돼 「계속 편집」을 고르면 친 값이 남고 포커스가 저장 버튼으로 돌아온다 (WD-1985)', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await setupSettingsMocks(page);
      await mockApi(
        page,
        'PUT',
        '/api/v1/settings',
        { status: 409, code: 'EDIT_CONFLICT', message: '다른 사용자가 먼저 변경했습니다.' },
        { status: 409 },
      );

      await page.goto('/admin/settings');
      await page.getByRole('tab', { name: '이메일' }).click();
      await expect(page.locator('#smtp-host')).toHaveValue('smtp.gmail.com');
      await page.locator('#smtp-port').fill('2525');
      const save = page.getByRole('button', { name: '저장', exact: true });
      await save.focus();
      await page.keyboard.press('Enter');

      const keepEditing = page.getByRole('button', { name: '계속 편집' });
      await expect(keepEditing).toBeVisible();
      await keepEditing.click();

      await expect(keepEditing).toHaveCount(0);
      await expect(page.locator('#smtp-port')).toHaveValue('2525');
      await expect(save).toBeFocused();
    });
  });

  // (WD-590) 시스템 프롬프트 입력란은 placeholder 만 이름 역할을 했고, 오류 문구가 필드와 연결되지 않았다.
  test.describe('WD-590 — 시스템 프롬프트 입력란 이름·오류 연결', () => {
    test('입력란이 「시스템 프롬프트」 이름으로 찾히고, 비우고 저장하면 aria-invalid 와 오류 문구 연결이 붙으며 PUT 이 나가지 않는다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await setupSettingsMocks(page);
      const saveCapture = await mockApi(page, 'PUT', '/api/v1/settings', {}, { capture: true });

      await page.goto('/admin/settings');
      // 접근 가능한 이름은 카드 제목(aria-labelledby)에서 온다 — 값을 지워 placeholder 가 보여도 이름은 그대로다
      const prompt = page.getByRole('textbox', { name: '시스템 프롬프트', exact: true });
      await expect(prompt).toHaveAttribute('id', 'ai-system-prompt');
      // 평소에는 오류가 아니고 설명 문구만 함께 읽힌다
      await expect(prompt).not.toHaveAttribute('aria-invalid', /.*/);
      await expect(prompt).toHaveAccessibleDescription('AI 에이전트의 역할과 동작을 정의하는 시스템 프롬프트');

      await prompt.fill('');
      await page.getByRole('button', { name: '저장' }).click();

      // 오류 문구가 필드 설명으로 먼저 읽히고, 필드가 오류 상태로 표시된다
      await expect(prompt).toHaveAttribute('aria-invalid', 'true');
      await expect(prompt).toHaveAccessibleDescription(/^시스템 프롬프트를 입력하세요/);
      await expect(page.locator('#ai-system-prompt-error')).toBeVisible();
      // WD-643: 오류 문구는 role=alert 로 동시에 읽히지 않고, 대신 첫 오류 칸으로 포커스가 가서
      // 스크린 리더가 라벨 + 연결된 오류 문구(describedby)를 읽는다.
      await expect(page.locator('#ai-system-prompt-error')).not.toHaveAttribute('role', /.*/);
      await expect(prompt).toBeFocused();
      expect(saveCapture.lastRequest()).toBeUndefined();

      // 값을 다시 넣고 저장하면 오류 연결이 풀리고 값이 그대로 PUT 에 실린다
      await prompt.fill('너는 데이터 도우미다.');
      await page.getByRole('button', { name: '저장' }).click();
      const req = await saveCapture.waitForRequest();
      expect((req.payload as { settings: Record<string, string> }).settings['ai.system_prompt']).toBe(
        '너는 데이터 도우미다.',
      );
      await expect(prompt).not.toHaveAttribute('aria-invalid', /.*/);
      await expect(page.locator('#ai-system-prompt-error')).toHaveCount(0);
    });
  });

  /**
   * WD-643 — WD-590 리뷰 후속. AI 동작 설정 폼의 접근성 연결 계약:
   *  - 저장 시 검증이 실패하면 오류 문구들이 role=alert 로 한꺼번에 읽히지 않고, 폼 순서상 첫 오류 칸으로 포커스가 간다.
   *  - aria-describedby 의 모든 id 가 실제로 그려진 요소를 가리킨다(하드코딩 id 와 파생 id 가 어긋나지 않는다).
   *  - 「현재 공급자에서는 적용되지 않습니다」 안내·상한 초과 글자 수도 칸 설명으로 연결된다.
   */
  test.describe('WD-643 — AI 동작 설정 오류 포커스·설명 연결', () => {
    /** 칸의 aria-describedby id 목록 — 각 id 의 요소가 DOM 에 정확히 하나 있는지도 함께 단언한다. */
    async function describedByIds(page: Page, inputId: string): Promise<string[]> {
      const raw = (await page.locator(`#${inputId}`).getAttribute('aria-describedby')) ?? '';
      const ids = raw.split(/\s+/).filter(Boolean);
      for (const id of ids) {
        await expect(page.locator(`#${id}`), `describedby id "${id}" 가 가리키는 요소`).toHaveCount(1);
      }
      return ids;
    }

    const NUMBER_FIELD_IDS = ['ai-max-turns', 'ai-temperature', 'ai-max-tokens', 'ai-session-max-tokens'];

    test('숫자 칸 여러 개가 틀린 채 저장하면 첫 오류 칸(최대 턴 수)에 포커스가 가고, 오류 문구에 role=alert 가 없으며 describedby 가 실제 요소를 가리킨다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await setupSettingsMocks(page);
      const saveCapture = await mockApi(page, 'PUT', '/api/v1/settings', {}, { capture: true });
      await page.goto('/admin/settings');

      // 평소: 오류 없이 설명 문구만 연결된다
      for (const id of NUMBER_FIELD_IDS) {
        expect(await describedByIds(page, id)).toEqual([`${id}-desc`]);
      }

      // 폼 뒤쪽 칸을 먼저 틀리게 해도 포커스는 폼 순서상 첫 오류 칸으로 간다
      await page.locator('#ai-session-max-tokens').fill('5');
      await page.locator('#ai-max-tokens').fill('0');
      await page.locator('#ai-max-turns').fill('999');
      await page.getByRole('button', { name: '저장' }).click();

      await expect(page.locator('#ai-max-turns')).toBeFocused();
      // WD-643: 오류 칸으로 포커스가 가면 「입력값을 확인하세요.」 토스트는 띄우지 않는다(라이브 영역이 칸 낭독과 겹친다)
      await expectNoValidationToast(page);
      for (const id of ['ai-max-turns', 'ai-max-tokens', 'ai-session-max-tokens']) {
        await expect(page.locator(`#${id}`)).toHaveAttribute('aria-invalid', 'true');
        await expect(page.locator(`#${id}-error`)).toBeVisible();
        await expect(page.locator(`#${id}-error`)).not.toHaveAttribute('role', /.*/);
        expect(await describedByIds(page, id)).toEqual([`${id}-error`, `${id}-desc`]);
      }
      // 틀리지 않은 칸은 그대로다
      await expect(page.locator('#ai-temperature')).not.toHaveAttribute('aria-invalid', /.*/);
      expect(await describedByIds(page, 'ai-temperature')).toEqual(['ai-temperature-desc']);
      // 폼 안의 어떤 필드 오류 문구도 role=alert 가 아니다(동시 다발 낭독 방지)
      await expect(page.locator('[id$="-error"][role="alert"]')).toHaveCount(0);
      expect(saveCapture.lastRequest()).toBeUndefined();
    });

    test('숫자 칸이 모두 맞고 시스템 프롬프트만 틀리면 포커스가 시스템 프롬프트로 간다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await setupSettingsMocks(page);
      await page.goto('/admin/settings');

      await page.locator('#ai-system-prompt').fill('   ');
      await page.getByRole('button', { name: '저장' }).click();

      await expect(page.locator('#ai-system-prompt')).toBeFocused();
      expect(await describedByIds(page, 'ai-system-prompt')).toEqual(['ai-system-prompt-error', 'ai-system-prompt-desc']);
    });

    test('잠긴(지원 안 함) 칸에 저장된 값이 틀리면, 오류로 잠금이 풀린 뒤 그 칸에 포커스가 간다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      // sdk 는 Temperature 를 반영하지 않아 칸이 잠긴다(WD-59). 그런데 저장된 값이 범위를 벗어났다.
      await mockAiCredential(page, createAiCredential({ agentType: 'sdk' }));
      await setupSettingsMocks(page, {
        ai: createAiSettings({ 'ai.temperature': { overridden: true, value: '5' } }),
      });
      await page.goto('/admin/settings');
      await expect(page.locator('#ai-temperature')).toBeDisabled();

      // 다른 칸만 고쳐 저장 버튼을 켠다
      await page.locator('#ai-max-turns').fill('15');
      await page.getByRole('button', { name: '저장' }).click();

      // 오류가 붙으면 잠금이 풀리고(기존 규칙), 그 다음 렌더 뒤에 포커스가 간다
      await expect(page.locator('#ai-temperature')).toBeEnabled();
      await expect(page.locator('#ai-temperature')).toBeFocused();
    });
  });

  /**
   * WD-536 — 시스템 프롬프트 길이 상한(20,000자). 서버 SettingsService 와 같은 상한을 화면이 저장 전에 지킨다.
   *
   * 경계: 정확히 20,000자는 PUT 이 나가고, 20,001자는 글자 수가 경고색으로 바뀌며 오류 문구와 함께 저장이 막힌다.
   * 이미 상한을 넘겨 저장된 값은 잘리지 않고 그대로 보여야 한다(maxLength 로 말없이 자르지 않는다).
   */
  test.describe('WD-536 — 시스템 프롬프트 길이 상한', () => {
    const LIMIT = 20_000;
    const OVER_LIMIT_MESSAGE = '시스템 프롬프트는 20,000자 이하로 입력하세요';

    test('20,001자를 넣으면 글자 수가 경고색이 되고 오류 문구와 함께 PUT 이 나가지 않는다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await setupSettingsMocks(page);
      const saveCapture = await mockApi(page, 'PUT', '/api/v1/settings', {}, { capture: true });

      await page.goto('/admin/settings');
      const count = page.getByTestId('ai-system-prompt-count');
      // 상한 미만인 평소 상태: 글자 수가 보이되 경고색은 아니다
      await expect(count).toContainText('/ 20,000자');
      await expect(count).not.toHaveClass(/text-destructive/);

      await page.locator('#ai-system-prompt').fill('a'.repeat(LIMIT + 1));
      await expect(count).toHaveText('20,001 / 20,000자');
      await expect(count).toHaveClass(/text-destructive/);

      await page.getByRole('button', { name: '저장' }).click();

      await expect(fieldBox(page, 'ai-system-prompt').getByText(OVER_LIMIT_MESSAGE)).toBeVisible();
      // WD-643: 오류 칸으로 포커스가 가면 「입력값을 확인하세요.」 토스트는 띄우지 않는다(라이브 영역이 칸 낭독과 겹친다)
      await expect(page.locator('#ai-system-prompt')).toBeFocused();
      await expectNoValidationToast(page);
      await expect(page.getByText('설정이 저장되었습니다.')).toHaveCount(0);
      expect(saveCapture.lastRequest()).toBeUndefined();
    });
  });

});
