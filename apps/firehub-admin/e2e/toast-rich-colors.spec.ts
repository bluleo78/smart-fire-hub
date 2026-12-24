import type { Page } from '@playwright/test';

import { createMember, createPlatformUser, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';
import { measureContrast } from './fixtures/contrast';

/**
 * 알림(토스트)의 종류별 색과 글자 대비(WD-1907). 색은 prop 유무가 아니라 렌더된 계산 색으로 본다 —
 * 인라인 CSS 변수가 덮어쓰면 `richColors` 가 있어도 배경이 같아지기 때문이다.
 */
const ACTIVE = createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit', status: 'ACTIVE', memberCount: 1 });
const MEMBERS = [createMember({ userId: 10, username: 'kimsb', email: 'kim@example.com', role: 'OWNER' })];

async function mockTenantDetail(page: Page) {
  await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
  await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
}

/** 테넌트 상세에서 「테넌트 정지」를 실행한다 — 응답 상태로 성공(204)·오류(500) 알림을 가른다. */
async function suspendTenant(page: Page, status: 204 | 500) {
  await mockTenantDetail(page);
  await mockApi(page, 'POST', '/api/platform/tenants/1/suspend', {}, { status });
  await page.goto('/tenants/1');
  await page.getByRole('button', { name: '테넌트 정지' }).click();
  await page.getByRole('button', { name: '정지', exact: true }).click();
}

/** 「새 계정」 탭에서 멤버를 추가한다 — created=false 면 경고 알림, true 면 임시 비밀번호 결과 화면이 된다. */
async function addNewAccountMember(page: Page, created: boolean) {
  await mockTenantDetail(page);
  await mockApi(page, 'POST', '/api/platform/tenants/1/members', { userId: 77, created }, { status: 201 });
  await page.goto('/tenants/1');
  await page.getByRole('button', { name: '멤버 추가' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: '새 계정' }).click();
  await dialog.getByLabel('이메일(로그인 아이디)').fill('new@example.com');
  await dialog.getByLabel('이름').fill('신규자');
  await dialog.getByRole('button', { name: '추가', exact: true }).click();
}

/** 제출 중 저장소 호스트를 바꿔, 늦게 온 422 가 설명(description)이 붙은 오류 알림이 되게 한다(tenant-create 와 같은 흐름). */
async function failTenantCreateLate(page: Page) {
  await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', [
    { backend: 'POSTGRESQL', available: true },
    { backend: 'TIBERO', available: true },
  ]);
  await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/platform/tenants', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await held;
    await route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 422,
        error: 'Unprocessable Entity',
        code: 'DATA_STORE_PROVISIONING_FAILED',
        message: '저장소에 접속하지 못했습니다: 연결 시간 초과',
      }),
    });
  });
  await page.goto('/tenants/new');
  await page.getByLabel('이름').fill('한빛소방서');
  await page.getByLabel('식별자').fill('hanbit');
  await page.getByLabel('초기 Owner').fill('박소');
  await page.getByRole('option', { name: /박소유/ }).click();
  await page.getByRole('combobox', { name: '저장소 종류' }).click();
  await page.getByRole('option', { name: 'Tibero' }).click();
  await page.getByLabel('호스트').fill('10.0.0.1');
  await page.getByLabel('SID').fill('tibero');
  await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
  await page.getByLabel('DBA 비밀번호').fill('pw');
  await page.getByRole('button', { name: '테넌트 생성' }).click();
  await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeDisabled();
  await page.getByLabel('호스트').fill('10.0.0.2');
  release();
}

/** 해당 종류의 알림이 다 나타난(불투명·전환 종료) 뒤의 요소를 돌려준다 — 나타나는 중에 재면 색이 흔들린다. */
async function settledToast(page: Page, type: 'success' | 'error' | 'warning' | 'info') {
  const toast = page.locator(`[data-sonner-toast][data-type="${type}"]`);
  await expect(toast).toHaveCSS('opacity', '1');
  await expect.poll(() => toast.evaluate((el) => el.getAnimations().length)).toBe(0);
  return toast;
}

/** 종류마다 알림을 띄우는 흐름 — 배경 비교와 대비 측정이 함께 쓴다. */
const CASES = [
  { name: '성공', type: 'success', show: (page: Page) => suspendTenant(page, 204) },
  { name: '오류', type: 'error', show: (page: Page) => suspendTenant(page, 500) },
  { name: '경고', type: 'warning', show: (page: Page) => addNewAccountMember(page, false) },
  {
    name: '정보',
    type: 'info',
    show: async (page: Page) => {
      await page.context().grantPermissions(['clipboard-write']);
      await addNewAccountMember(page, true);
      await page.getByRole('button', { name: '이메일·비밀번호 함께 복사' }).click();
    },
  },
  { name: '설명 붙은 오류', type: 'error', show: failTenantCreateLate, hasDescription: true },
] as const;

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`알림 색 (${colorScheme}) (WD-1907)`, { tag: '@layout' }, () => {
    test.use({ colorScheme });

    test('성공·오류·경고·정보 알림의 배경색이 모두 다르다', async ({ authenticatedPage: page }) => {
      const backgrounds: string[] = [];
      for (const c of CASES.filter((item) => !('hasDescription' in item))) {
        await c.show(page);
        const toast = await settledToast(page, c.type);
        backgrounds.push(await toast.evaluate((el) => getComputedStyle(el).backgroundColor));
        // 콘솔에는 테마 토글이 없다 — OS 설정이 알림 테마까지 닿는지 확인해야 다크 시험이 의미가 있다.
        await expect(page.locator('[data-sonner-toaster]')).toHaveAttribute('data-sonner-theme', colorScheme);
      }

      expect(backgrounds).not.toContain('rgba(0, 0, 0, 0)');
      expect(new Set(backgrounds).size, backgrounds.join(' / ')).toBe(4);
    });

    for (const c of CASES) {
      test(`알림 글자의 대비가 4.5:1 이상이다 — ${c.name}`, async ({ authenticatedPage: page }) => {
        await c.show(page);
        const toast = await settledToast(page, c.type);

        expect(await measureContrast(toast.locator('[data-title]')), '제목').toBeGreaterThanOrEqual(4.5);
        if ('hasDescription' in c) {
          expect(await measureContrast(toast.locator('[data-description]')), '설명').toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  });
}
