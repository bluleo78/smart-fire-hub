import type { Page } from '@playwright/test';

import {
  createDataStore,
  createMember,
  createMysqlDataStore,
  createTenant,
  createTiberoDataStore,
} from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, loginAs, test } from './fixtures/auth.fixture';
import { createGate, mockStatusToggle } from './fixtures/status-toggle-mock';

const ACTIVE = createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit', status: 'ACTIVE', memberCount: 12, createdAt: '2026-03-04T00:21:14Z' });
const SUSPENDED = createTenant({ ...ACTIVE, status: 'SUSPENDED' });
const MEMBERS = [
  createMember({ userId: 10, username: 'kimsb', email: 'kim@example.com', role: 'OWNER', status: 'ACTIVE' }),
  createMember({ userId: 11, username: 'leejh', email: 'lee@example.com', role: 'MEMBER', status: 'ACTIVE' }),
];

test.describe('테넌트 상세', () => {
  // WD-11: 생성일시는 서버가 저장 TZ 오프셋을 붙여 준 순간을 브라우저 로컬로 그린다 — KST 로 고정해 결정적으로 단언한다.
  test.use({ timezoneId: 'Asia/Seoul' });

  test('KST 00~09시에 생성된 테넌트의 생성일시는 전날이 아니라 KST 로 보인다 (WD-11)', async ({ authenticatedPage: page }) => {
    // 운영 저장 TZ=UTC: KST 2026-03-04 00:30 생성 → 서버는 2026-03-03T15:30:00Z 로 준다.
    await mockApi(page, 'GET', '/api/platform/tenants/1', createTenant({ ...ACTIVE, createdAt: '2026-03-03T15:30:00Z' }));
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    await expect(page.getByText('2026-03-04 00:30')).toBeVisible();
    await expect(page.getByText('2026-03-03 15:30')).toHaveCount(0);
  });

  test('기본 정보와 멤버 표를 그린다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    await expect(page.getByRole('heading', { name: '한빛소방서' })).toBeVisible();
    await expect(page.getByText('기본 정보')).toBeVisible();
    await expect(page.getByText('hanbit')).toBeVisible();
    await expect(page.getByText('2026-03-04 09:21')).toBeVisible();
    await expect(page.getByText('멤버 (12)')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'kim@example.com' })).toBeVisible();
    await expect(page.getByText('식별자', { exact: true })).toBeVisible();
    await expect(page.getByText('소유자', { exact: true })).toBeVisible();
    await expect(
      page.getByText('역할은 워크스페이스 내 표시용이며, 실제 권한은 워크스페이스 관리자가 설정합니다.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '목록으로 돌아가기' })).toBeVisible();
  });

  test('탭 제목에 테넌트 이름이 들어간다 (WD-1553)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    await expect(page).toHaveTitle(`${ACTIVE.name} · 테넌트 · 운영자 콘솔 · Smart Fire Hub`);
  });

  test('정지 확인 다이얼로그가 이름·slug·인원·30분 지연을 말한다 (D-2)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    const capture = await mockApi(page, 'POST', '/api/platform/tenants/1/suspend', {}, { status: 204, capture: true });
    await page.goto('/tenants/1');

    await page.getByRole('button', { name: '테넌트 정지' }).click();

    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('테넌트 정지')).toBeVisible();
    await expect(
      dialog.getByText(
        '"한빛소방서"(hanbit)를 정지합니다. 이 워크스페이스의 멤버 12명은 새로 로그인하거나 세션을 갱신하는 시점부터 접근이 차단됩니다. 이미 발급된 세션은 최대 30분간 유효합니다. 정지는 언제든 되돌릴 수 있습니다.',
      ),
    ).toBeVisible();

    await page.getByRole('button', { name: '정지', exact: true }).click();
    await capture.waitForRequest();
    await expect(page.getByText('테넌트를 정지했습니다.')).toBeVisible();
  });

  test('정지 문구의 조사가 테넌트 이름 받침에 맞는다 (WD-6)', async ({ authenticatedPage: page }) => {
    // 받침 있는 이름(청) → "을". 괄호 뒤 조사는 괄호 앞 이름에 맞춘다.
    await mockApi(page, 'GET', '/api/platform/tenants/1', createTenant({ ...ACTIVE, name: '서울소방청', slug: 'seoul' }));
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    await page.getByRole('button', { name: '테넌트 정지' }).click();

    await expect(page.getByRole('alertdialog').getByText(/^"서울소방청"\(seoul\)을 정지합니다\./)).toBeVisible();
  });

  for (const [name, slug, expected] of [
    ['Acme', 'acme', '"Acme"(acme)을(를) 정지합니다.'],
    ['소방서2', 'fs2', '"소방서2"(fs2)를 정지합니다.'],
    ['소방서3', 'fs3', '"소방서3"(fs3)을 정지합니다.'],
  ]) {
    test(`정지 문구 조사: ${name} → 영문 끝은 "을(를)", 숫자 끝은 읽기 규칙 (WD-15)`, async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/1', createTenant({ ...ACTIVE, name, slug }));
      await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
      await page.goto('/tenants/1');
      await page.getByRole('button', { name: '테넌트 정지' }).click();
      await expect(page.getByRole('alertdialog').getByText(expected, { exact: false })).toBeVisible();
    });
  }

  test('식별자 표기 규칙: slug 는 mono 13px, 멤버 아이디는 일반 텍스트 (WD-7)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    const slug = page.getByText('hanbit', { exact: true });
    await expect(slug).toHaveCSS('font-family', /mono/i);
    await expect(slug).toHaveCSS('font-size', '13px');

    const table = page.getByRole('table', { name: '테넌트 멤버 목록' });
    await expect(table.getByRole('columnheader', { name: '아이디', exact: true })).toBeVisible();
    const username = table.getByRole('cell', { name: 'kimsb', exact: true });
    await expect(username).not.toHaveCSS('font-family', /mono/i);
    await expect(username).toHaveCSS('font-weight', '400');
  });

  test('멤버 역할은 한국어 배지, 알 수 없는 값은 원문 (WD-15)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', [
      createMember({ userId: 1, username: 'owner@example.com', role: 'OWNER' }),
      createMember({ userId: 2, username: 'admin@example.com', role: 'ADMIN' }),
      createMember({ userId: 3, username: 'm@example.com', role: 'MEMBER' }),
      createMember({ userId: 4, username: 'x@example.com', role: 'GUEST' }),
    ]);
    await page.goto('/tenants/1');
    const table = page.getByRole('table', { name: '테넌트 멤버 목록' });
    for (const [user, label, code] of [
      ['owner@', '소유자', 'OWNER'],
      ['admin@', '관리자', 'ADMIN'],
      ['m@', '멤버', 'MEMBER'],
      ['x@', 'GUEST', 'GUEST'],
    ]) {
      const badge = table.getByRole('row').filter({ hasText: user }).getByText(label, { exact: true });
      await expect(badge).toBeVisible();
      // 원문 코드는 title 로 남는다 — 라벨만 보고 서버 값을 추적할 수 있게.
      await expect(badge).toHaveAttribute('title', code);
    }
  });

  test('운영자가 비활성화한 계정은 멤버십 「활성」 옆에 「계정 비활성(운영자)」로 구분된다 (WD-313)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', [
      createMember({ userId: 1, username: 'on@example.com', status: 'ACTIVE', accountActive: true }),
      createMember({ userId: 2, username: 'off@example.com', status: 'ACTIVE', accountActive: false }),
    ]);
    await page.goto('/tenants/1');
    const table = page.getByRole('table', { name: '테넌트 멤버 목록' });
    const offRow = table.getByRole('row').filter({ hasText: 'off@' });
    await expect(offRow.getByText('활성', { exact: true })).toBeVisible();
    await expect(offRow.getByText('계정 비활성(운영자)')).toBeVisible();
    // 활성 계정에는 붙지 않는다.
    await expect(table.getByRole('row').filter({ hasText: 'on@' }).getByText('계정 비활성(운영자)')).toHaveCount(0);
  });

  test('멤버 상태 열이 원시값이 아니라 한국어 배지다 (WD-8)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', [
      ...MEMBERS,
      createMember({ userId: 12, username: 'parkjs', email: 'park@example.com', role: 'MEMBER', status: 'SUSPENDED' }),
      createMember({ userId: 13, username: 'choiyh', email: 'choi@example.com', role: 'MEMBER', status: 'PENDING' }),
    ]);
    await page.goto('/tenants/1');

    const table = page.getByRole('table', { name: '테넌트 멤버 목록' });
    await expect(table.getByText('ACTIVE', { exact: true })).toHaveCount(0);
    const active = table.getByRole('row').filter({ hasText: 'kimsb' }).getByText('활성', { exact: true });
    await expect(active).toHaveAttribute('data-status', 'active');
    const suspended = table.getByRole('row').filter({ hasText: 'parkjs' }).getByText('정지', { exact: true });
    await expect(suspended).toHaveAttribute('data-status', 'warning');
    // 모르는 값은 "활성"으로 둔갑시키지 않고 원문을 unknown 톤으로 보인다
    const unknown = table.getByRole('row').filter({ hasText: 'choiyh' }).getByText('PENDING', { exact: true });
    await expect(unknown).toHaveAttribute('data-status', 'unknown');
  });

  test('정지 다이얼로그 제목이 디자인 시스템 heading-card 20px/28px 다 (#788)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    await page.getByRole('button', { name: '테넌트 정지' }).click();

    // 개별 className 없이 AlertDialogTitle 기본값만으로 계산되는 크기를 단언한다
    const title = page.getByRole('alertdialog').locator('[data-slot="alert-dialog-title"]');
    await expect(title).toHaveCSS('font-size', '20px');
    await expect(title).toHaveCSS('line-height', '28px');
    await expect(title).toHaveCSS('font-weight', '600');
  });

  test('정지 다이얼로그에서 취소하면 API 를 부르지 않는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    const capture = await mockApi(page, 'POST', '/api/platform/tenants/1/suspend', {}, { status: 204, capture: true });
    await page.goto('/tenants/1');

    await page.getByRole('button', { name: '테넌트 정지' }).click();
    await page.getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('alertdialog')).not.toBeVisible();

    await page.waitForTimeout(300);
    expect(capture.lastRequest()).toBeUndefined();
  });

  test('활성화는 확인 없이 즉시 실행된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', SUSPENDED);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    const capture = await mockApi(page, 'POST', '/api/platform/tenants/1/activate', {}, { status: 204, capture: true });
    await page.goto('/tenants/1');

    await page.getByRole('button', { name: '테넌트 활성화' }).click();
    await expect(page.getByRole('alertdialog')).not.toBeVisible();
    await capture.waitForRequest();
    await expect(page.getByText('테넌트를 활성화했습니다.')).toBeVisible();
  });

  /** 테넌트 1건의 상태를 들고 있는 상세 모킹 (WD-1975) */
  const mockStatefulTenant = async (page: Page, initial: typeof ACTIVE) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    return mockStatusToggle(page, {
      getPath: '/api/platform/tenants/1',
      actionPath: /^\/api\/platform\/tenants\/1\/(activate|suspend)$/,
      initial,
      apply: (tenant, action) => createTenant({ ...tenant, status: action === 'activate' ? 'ACTIVE' : 'SUSPENDED' }),
      toBody: (tenant) => tenant,
    });
  };

  test('활성화를 키보드로 누르면 초점이 바뀐 「테넌트 정지」 버튼에 남는다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const mock = await mockStatefulTenant(page, SUSPENDED);
    await page.goto('/tenants/1');
    const activate = page.getByRole('button', { name: '테넌트 활성화' });
    await activate.focus();
    const releasePost = mock.holdPost();
    const releaseGet = mock.holdGet();
    try {
      await page.keyboard.press('Enter');
      await expect.poll(() => mock.posts.length).toBe(1);
      await expect(activate).toBeFocused();
      await expect(activate).toHaveAttribute('aria-disabled', 'true');

      releasePost();
      // 재조회가 실제로 나가 붙잡힌 구간에서 연타해도 요청이 더 나가지 않는다
      await expect.poll(() => mock.heldGets()).toBe(1);
      await expect(page.getByText('테넌트를 활성화했습니다.')).toBeVisible();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expect(activate).toBeFocused();
    } finally {
      releasePost();
      releaseGet();
    }

    const suspend = page.getByRole('button', { name: '테넌트 정지' });
    await expect(suspend).toBeFocused();
    await expect(suspend).not.toHaveAttribute('aria-disabled', /.*/);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(mock.posts).toEqual(['activate']);
  });

  test('Enter 를 길게 눌러 활성화해도 바뀐 「테넌트 정지」가 이어 눌리지 않는다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const mock = await mockStatefulTenant(page, SUSPENDED);
    await page.goto('/tenants/1');
    await page.getByRole('button', { name: '테넌트 활성화' }).focus();
    await page.keyboard.down('Enter');
    const suspend = page.getByRole('button', { name: '테넌트 정지' });
    await expect(suspend).toBeFocused();
    await expect(suspend).not.toHaveAttribute('aria-disabled', /.*/);
    // 떼지 않고 다시 down 하면 반복 입력(event.repeat)이 된다
    await page.keyboard.down('Enter');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.keyboard.up('Enter');

    // 떼었다가 새로 누르면 확인 창이 열린다
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    expect(mock.posts).toEqual(['activate']);
  });

  test('활성화가 실패해도 초점이 남고 다시 누를 수 있다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const mock = await mockStatefulTenant(page, SUSPENDED);
    mock.setPostStatus(500);
    await page.goto('/tenants/1');
    const activate = page.getByRole('button', { name: '테넌트 활성화' });
    await activate.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('테넌트 활성화에 실패했습니다.')).toBeVisible();
    await expect(activate).not.toHaveAttribute('aria-disabled', /.*/);
    await expect(activate).toBeFocused();

    mock.setPostStatus(204);
    await page.keyboard.press('Enter');
    await expect(page.getByText('테넌트를 활성화했습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '테넌트 정지' })).toBeFocused();
    expect(mock.posts).toEqual(['activate', 'activate']);
  });

  test('확인 창으로 정지한 뒤 초점이 바뀐 「테넌트 활성화」 버튼에 있다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockStatefulTenant(page, ACTIVE);
    await page.goto('/tenants/1');
    await page.getByRole('button', { name: '테넌트 정지' }).focus();
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '정지', exact: true });
    await confirm.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByText('테넌트를 정지했습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '테넌트 활성화' })).toBeFocused();
  });

  test('활성화 뒤 상세 재조회가 실패하면 받아 둔 화면과 초점을 두고 배너로 알린다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const mock = await mockStatefulTenant(page, SUSPENDED);
    await page.goto('/tenants/1');
    const activate = page.getByRole('button', { name: '테넌트 활성화' });
    await activate.focus();
    mock.setGetStatus(500);
    await page.keyboard.press('Enter');

    const banner = page.getByRole('status').filter({ hasText: '테넌트 정보를 새로 불러오지 못했습니다.' });
    await expect(banner).toBeVisible();
    await expect(page.getByRole('heading', { name: '한빛소방서' })).toBeVisible();
    await expect(page.getByText('kim@example.com')).toBeVisible();
    await expect(activate).toBeFocused();
    await expect(activate).not.toHaveAttribute('aria-disabled', /.*/);

    // 다시 시도가 또 실패해도 배너와 초점이 그대로다
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await expect(retry).not.toHaveAttribute('aria-disabled', /.*/);
    await expect(retry).toBeFocused();

    // 성공하면 배너가 사라지고, 그 버튼에 있던 초점은 테넌트 이름 제목으로 간다
    mock.setGetStatus(200);
    await page.keyboard.press('Enter');
    await expect(banner).toHaveCount(0);
    await expect(page.getByRole('button', { name: '테넌트 정지' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '한빛소방서' })).toBeFocused();
  });

  test('정지 실패는 토스트로 알린다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await mockApi(page, 'POST', '/api/platform/tenants/1/suspend', {}, { status: 500 });
    await page.goto('/tenants/1');

    await page.getByRole('button', { name: '테넌트 정지' }).click();
    await page.getByRole('button', { name: '정지', exact: true }).click();
    await expect(page.getByText('테넌트 정지에 실패했습니다.')).toBeVisible();
  });

  test('404 는 본문 전체를 교체한다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/99', {}, { status: 404 });
    await mockApi(page, 'GET', '/api/platform/tenants/99/members', [], { status: 404 });
    await page.goto('/tenants/99');

    await expect(page.getByText('테넌트를 찾을 수 없습니다.')).toBeVisible();
    await expect(page.getByRole('link', { name: '목록으로 돌아가기' })).toBeVisible();
    // 없는 테넌트면 탭 제목도 404 제목이다 (WD-1553)
    await expect(page).toHaveTitle('페이지를 찾을 수 없음 · 운영자 콘솔 · Smart Fire Hub');
  });

  test('멤버 조회 403 이면 멤버 카드만 배너로 바뀌고 기본 정보는 남는다', async ({ page }) => {
    await loginAs(page, ['platform:tenant:read', 'platform:tenant:suspend']);
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', {}, { status: 403 });
    await page.goto('/tenants/1');

    await expect(page.getByText('기본 정보')).toBeVisible();
    await expect(page.getByText('hanbit')).toBeVisible();
    await expect(page.getByText('멤버를 조회할 권한이 없습니다.')).toBeVisible();
  });

  test('멤버 0명이면 빈 상태를 그린다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', createTenant({ id: 1, memberCount: 0 }));
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', []);
    await page.goto('/tenants/1');
    await expect(page.getByText('멤버가 없습니다.')).toBeVisible();
  });

  test('정지 권한이 없으면 액션 버튼을 렌더하지 않는다', async ({ page }) => {
    await loginAs(page, ['platform:tenant:read', 'platform:member:read']);
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    await expect(page.getByRole('heading', { name: '한빛소방서' })).toBeVisible();
    await expect(page.getByRole('button', { name: '테넌트 정지' })).toHaveCount(0);
  });

  test('멤버 조회 500 은 "멤버가 없습니다"가 아니라 실패 문구를 보여준다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', {}, { status: 500 });
    // 저장소 카드(WD-73)도 실패하면 자기 "다시 시도" 버튼을 그려 아래 단언이 두 개를 잡는다 — 정상 응답으로 고정한다.
    await mockApi(page, 'GET', '/api/platform/tenants/1/data-store', createDataStore());
    await page.goto('/tenants/1');

    await expect(page.getByText('기본 정보')).toBeVisible();
    await expect(page.getByText('데이터를 불러오는 데 실패했습니다.')).toBeVisible();
    // "불러오지 못함"과 "진짜 0명"은 다른 화면이어야 한다 — 대조군은 위 '멤버 0명이면 빈
    // 상태를 그린다' 테스트(같은 파일)가 200+[] 로 고정한다.
    await expect(page.getByText('멤버가 없습니다.')).not.toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  test('테넌트 상세 조회 403 이면 다시 시도 버튼이 아니라 권한 배너를 보여준다(M-2)', async ({
    authenticatedPage: page,
  }) => {
    // 양성 대조군은 바로 아래 500 테스트다 — 같은 화면·같은 실패 위치에서 500 은
    // "다시 시도" 버튼을 주고, 403 은 재시도해도 소용없으므로 권한 배너로 갈려야 한다.
    const capture = await mockApi(page, 'GET', '/api/platform/tenants/1', {}, { status: 403, capture: true });
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    await expect(
      page.getByRole('status').filter({ hasText: '이 작업을 수행할 권한이 없습니다.' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).not.toBeVisible();
    // 서버 403 으로 본문이 권한 안내면 탭 제목도 같다 (WD-1553)
    await expect(page).toHaveTitle('접근 권한 없음 · 운영자 콘솔 · Smart Fire Hub');

    // retry:false 검증. 전역 기본값(retry:1, retryDelay 기본식 1000*2^0=1000ms)이 여전히
    // 적용되면 403 이 ~1초 뒤 한 번 더 나간다 — 그 지연보다 넉넉히 기다려야 이 단언이 비지
    // 않는다(500ms 는 재시도 지연보다 짧아 retry:false 유무와 무관하게 통과해 공허했다).
    await page.waitForTimeout(1500);
    expect(capture.requests.length).toBe(1);
  });

  test('테넌트 상세 조회 500 은 "찾을 수 없습니다"가 아니라 실패 문구를 보여준다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', {}, { status: 500 });
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');

    await expect(page.getByText('데이터를 불러오는 데 실패했습니다.')).toBeVisible();
    // 404("없음")와는 다른 문구여야 한다 — 대조군은 위 '404 는 본문 전체를 교체한다' 테스트
    // (같은 파일)가 고정한다.
    await expect(page.getByText('테넌트를 찾을 수 없습니다.')).not.toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  test.describe('데이터셋 저장소 카드 (WD-73)', () => {
    async function openDetail(page: Page, store: unknown) {
      await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
      await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
      await mockApi(page, 'GET', '/api/platform/tenants/1/data-store', store);
      await page.goto('/tenants/1');
      await expect(page.getByTestId('data-store-card')).toBeVisible();
    }

    test('PostgreSQL 테넌트는 저장소 카드에 PostgreSQL 만 보인다', async ({ authenticatedPage: page }) => {
      await openDetail(page, createDataStore());
      const card = page.getByTestId('data-store-card');
      await expect(card).toContainText('데이터셋 저장소');
      await expect(card).toContainText('PostgreSQL');
      await expect(card).not.toContainText('테이블스페이스');
      await expect(card.getByRole('button', { name: '연결 확인' })).toHaveCount(0);
    });

    test('MySQL 테넌트는 저장소 카드에 테이블스페이스 줄이 없다 (WD-1514)', async ({ authenticatedPage: page }) => {
      await openDetail(page, createMysqlDataStore());
      const card = page.getByTestId('data-store-card');
      await expect(card).toContainText('MySQL');
      await expect(card).toContainText('192.168.179.81:3306/GENIA_T7');
      await expect(card).not.toContainText('테이블스페이스');
    });

    test('Tibero PENDING — 연결 확인 성공 시 READY 로 바뀐다', async ({ authenticatedPage: page }) => {
      let ready = false;
      await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
      await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
      await page.route(
        (url) => url.pathname === '/api/platform/tenants/1/data-store',
        (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(
              createTiberoDataStore({ status: ready ? 'READY' : 'PENDING', mode: 'SCRIPT' }),
            ),
          }),
      );
      await page.route(
        (url) => url.pathname === '/api/platform/tenants/1/data-store/verify',
        (route) => {
          ready = true;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'READY',
              result: 'READY',
              checks: [{ username: 'GENIA_T7', ok: true, message: null }],
            }),
          });
        },
      );
      await page.goto('/tenants/1');

      const card = page.getByTestId('data-store-card');
      await expect(card).toContainText('Tibero');
      await expect(card).toContainText('192.168.179.80:8629/tibero');
      await expect(card).toContainText('GENIA_T7');
      await expect(card).toContainText('USR');
      await expect(card).toContainText('확인 필요');
      await card.getByRole('button', { name: '연결 확인' }).click();

      await expect(card).toContainText('사용 가능');
      await expect(card.getByRole('button', { name: '연결 확인' })).toHaveCount(0);
      await expect(card.getByRole('button', { name: '스크립트 재발급' })).toHaveCount(0);
    });

    test('Tibero PENDING — 연결 확인 실패 계정을 목록으로 보여 준다', async ({ authenticatedPage: page }) => {
      await openDetail(page, createTiberoDataStore({ status: 'PENDING', mode: 'SCRIPT' }));
      await mockApi(page, 'POST', '/api/platform/tenants/1/data-store/verify', {
        status: 'PENDING',
        result: 'FAILED',
        checks: [
          { username: 'GENIA_T7', ok: true, message: null },
          { username: 'GENIA_T7_RO', ok: false, message: '계정이 아직 없습니다.' },
          { username: 'GENIA_T7_S1', ok: false, message: '비밀번호가 맞지 않습니다.' },
        ],
      });
      const card = page.getByTestId('data-store-card');
      await card.getByRole('button', { name: '연결 확인' }).click();

      await expect(
        card.getByRole('listitem').filter({ hasText: 'GENIA_T7_RO — 계정이 아직 없습니다.' }),
      ).toBeVisible();
      await expect(
        card.getByRole('listitem').filter({ hasText: 'GENIA_T7_S1 — 비밀번호가 맞지 않습니다.' }),
      ).toBeVisible();
      await expect(card.getByRole('listitem')).toHaveCount(2);
      await expect(card).toContainText('확인 필요');
    });

    test('확인 중 비밀번호가 재발급되면(PASSWORDS_CHANGED) 안내하고 READY 로 바꾸지 않는다', async ({ authenticatedPage: page }) => {
      await openDetail(page, createTiberoDataStore({ status: 'PENDING', mode: 'SCRIPT' }));
      await mockApi(page, 'POST', '/api/platform/tenants/1/data-store/verify', {
        status: 'PENDING',
        result: 'PASSWORDS_CHANGED',
        checks: [{ username: 'GENIA_T7', ok: true, message: null }],
      });
      const card = page.getByTestId('data-store-card');
      await card.getByRole('button', { name: '연결 확인' }).click();

      await expect(
        page.getByText('확인 중 비밀번호가 재발급되었습니다. 새 스크립트를 실행한 뒤 다시 확인하세요.'),
      ).toBeVisible();
      await expect(card).toContainText('확인 필요');
      await expect(card.getByRole('button', { name: '연결 확인' })).toBeVisible();
    });

    test('Tibero PENDING 스크립트 모드 — 스크립트 재발급 대화상자', async ({ authenticatedPage: page }) => {
      await openDetail(page, createTiberoDataStore({ status: 'PENDING', mode: 'SCRIPT' }));
      await mockApi(page, 'POST', '/api/platform/tenants/1/data-store/script', {
        script: 'CREATE USER "GENIA_T7" IDENTIFIED BY "new";',
      });
      await page.getByRole('button', { name: '스크립트 재발급' }).click();

      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('CREATE USER "GENIA_T7" IDENTIFIED BY "new";');
      await expect(dialog).toContainText('이 스크립트는 다시 표시되지 않습니다.');
      await dialog.getByRole('button', { name: '확인' }).click();
      await expect(dialog).toHaveCount(0);
      // 상세에 그대로 남는다(생성 흐름과 달리 이동하지 않는다).
      await expect(page).toHaveURL('/tenants/1');
    });

    test('platform:tenant:create 가 없으면 PENDING 이어도 연결 확인·재발급 버튼이 없다', async ({ page }) => {
      await loginAs(page, ['platform:tenant:read']);
      await openDetail(page, createTiberoDataStore({ status: 'PENDING', mode: 'SCRIPT' }));
      const card = page.getByTestId('data-store-card');
      // 조회 권한만으로 저장소 정보는 보인다.
      await expect(card).toContainText('Tibero');
      await expect(card).toContainText('확인 필요');
      await expect(card).toContainText('DBA가 스크립트로 생성');
      await expect(card.getByRole('button', { name: '연결 확인' })).toHaveCount(0);
      await expect(card.getByRole('button', { name: '스크립트 재발급' })).toHaveCount(0);
    });

    test('재발급하면 이전 연결 확인 실패 목록을 지운다', async ({ authenticatedPage: page }) => {
      await openDetail(page, createTiberoDataStore({ status: 'PENDING', mode: 'SCRIPT' }));
      await mockApi(page, 'POST', '/api/platform/tenants/1/data-store/verify', {
        status: 'PENDING',
        result: 'FAILED',
        checks: [{ username: 'GENIA_T7_RO', ok: false, message: '계정이 아직 없습니다.' }],
      });
      await mockApi(page, 'POST', '/api/platform/tenants/1/data-store/script', {
        script: 'CREATE USER "GENIA_T7" IDENTIFIED BY "new";',
      });
      const card = page.getByTestId('data-store-card');
      await card.getByRole('button', { name: '연결 확인' }).click();
      await expect(card.getByRole('listitem')).toHaveCount(1);

      await card.getByRole('button', { name: '스크립트 재발급' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('region', { name: '스크립트 본문' })).toContainText('IDENTIFIED BY "new"');
      await dialog.getByRole('button', { name: '확인' }).click();

      await expect(dialog).toHaveCount(0);
      await expect(card.getByRole('listitem')).toHaveCount(0);
      await expect(card).not.toContainText('다음 계정을 확인하지 못했습니다.');
    });

    /** 「연결 확인」이 성공하면 READY 로 바뀌는 저장소 모킹 — 확인 POST 와 재조회 실패를 시험이 조절한다 (WD-1975) */
    async function mockVerifiableStore(page: Page) {
      const verifyGate = createGate();
      const state = { ready: false, getStatus: 200, verifyCount: 0, releaseVerify: verifyGate.release };
      await openDetail(page, createTiberoDataStore({ status: 'PENDING', mode: 'SCRIPT' }));
      // 첫 조회가 끝난 뒤에 재조회용 모킹으로 바꾼다 — 카드 틀은 불러오는 중에도 보인다
      await expect(page.getByRole('button', { name: '연결 확인' })).toBeVisible();
      await page.route(
        (url) => url.pathname === '/api/platform/tenants/1/data-store',
        (route) =>
          route.fulfill({
            status: state.getStatus,
            json:
              state.getStatus === 200
                ? createTiberoDataStore({ status: state.ready ? 'READY' : 'PENDING', mode: 'SCRIPT' })
                : { status: state.getStatus, error: 'Error' },
          }),
      );
      await page.route(
        (url) => url.pathname === '/api/platform/tenants/1/data-store/verify',
        async (route) => {
          state.verifyCount += 1;
          await verifyGate.opened;
          state.ready = true;
          await route.fulfill({
            json: { status: 'READY', result: 'READY', checks: [{ username: 'GENIA_T7', ok: true, message: null }] },
          });
        },
      );
      return state;
    }

    test('「연결 확인」을 키보드로 누르면 처리 중 초점이 남고, 확인되면 카드 제목으로 간다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      const state = await mockVerifiableStore(page);
      const card = page.getByTestId('data-store-card');
      const verify = card.getByRole('button', { name: '연결 확인' });
      await verify.focus();
      await page.keyboard.press('Enter');
      await expect(verify).toHaveAttribute('aria-disabled', 'true');
      await expect(verify).toBeFocused();
      // 처리 중 연타해도 요청이 더 나가지 않는다
      await page.keyboard.press('Enter');
      state.releaseVerify();

      await expect(card).toContainText('사용 가능');
      await expect(verify).toHaveCount(0);
      await expect(card.getByRole('heading', { name: '데이터셋 저장소' })).toBeFocused();
      expect(state.verifyCount).toBe(1);
    });

    test('Enter 를 길게 눌러도 실패한 「연결 확인」이 되풀이되지 않는다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await openDetail(page, createTiberoDataStore({ status: 'PENDING', mode: 'SCRIPT' }));
      const verifyCalls = await mockApi(
        page,
        'POST',
        '/api/platform/tenants/1/data-store/verify',
        { status: 'PENDING', result: 'FAILED', checks: [{ username: 'GENIA_T7', ok: false, message: '계정이 아직 없습니다.' }] },
        { capture: true },
      );
      const verify = page.getByRole('button', { name: '연결 확인' });
      await verify.focus();
      await page.keyboard.down('Enter');
      await expect(page.getByText('계정이 아직 없습니다.')).toBeVisible();
      await expect(verify).not.toHaveAttribute('aria-disabled', /.*/);
      // 떼지 않고 다시 down 하면 반복 입력(event.repeat)이 된다
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      expect(verifyCalls.requests.length).toBe(1);

      // 떼었다가 새로 누르면 다시 확인한다
      await page.keyboard.press('Enter');
      await expect.poll(() => verifyCalls.requests.length).toBe(2);
    });

    test('연결 확인 뒤 재조회가 실패하면 저장소 정보와 초점을 두고 배너로 알린다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      const state = await mockVerifiableStore(page);
      state.getStatus = 500;
      state.releaseVerify();
      const card = page.getByTestId('data-store-card');
      const verify = card.getByRole('button', { name: '연결 확인' });
      await verify.focus();
      await page.keyboard.press('Enter');

      const banner = card.getByRole('status').filter({ hasText: '저장소 정보를 새로 불러오지 못했습니다.' });
      await expect(banner).toBeVisible();
      await expect(card).toContainText('192.168.179.80:8629/tibero');
      await expect(verify).toBeFocused();

      state.getStatus = 200;
      await banner.getByRole('button', { name: '다시 시도' }).focus();
      await page.keyboard.press('Enter');
      await expect(card).toContainText('사용 가능');
      await expect(card.getByRole('heading', { name: '데이터셋 저장소' })).toBeFocused();
    });

    test('「스크립트 재발급」을 키보드로 누르면 처리 중과 대화상자를 닫은 뒤에 초점이 버튼에 있다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await openDetail(page, createTiberoDataStore({ status: 'PENDING', mode: 'SCRIPT' }));
      const gate = createGate();
      let count = 0;
      await page.route(
        (url) => url.pathname === '/api/platform/tenants/1/data-store/script',
        async (route) => {
          count += 1;
          await gate.opened;
          await route.fulfill({ json: { script: 'CREATE USER "GENIA_T7" IDENTIFIED BY "new";' } });
        },
      );
      const reissue = page.getByRole('button', { name: '스크립트 재발급' });
      await reissue.focus();
      await page.keyboard.press('Enter');
      await expect(reissue).toHaveAttribute('aria-disabled', 'true');
      await expect(reissue).toBeFocused();
      await page.keyboard.press('Enter');
      gate.release();

      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '확인' }).focus();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(reissue).toBeFocused();
      expect(count).toBe(1);
    });

    test('READY 에서는 재발급 버튼이 없다', async ({ authenticatedPage: page }) => {
      await openDetail(page, createTiberoDataStore({ status: 'READY', mode: 'SCRIPT' }));
      await expect(page.getByTestId('data-store-card')).toContainText('사용 가능');
      await expect(page.getByRole('button', { name: '스크립트 재발급' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '연결 확인' })).toHaveCount(0);
    });
  });

  test.describe('벡터 저장소 카드 (WD-742)', () => {
    async function openDetail(page: Page, dedicatedSupported: boolean, store: unknown) {
      await mockApi(page, 'GET', '/api/platform/tenants/1', ACTIVE);
      await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
      await mockApi(page, 'GET', '/api/platform/tenants/1/data-store', createDataStore());
      await mockApi(page, 'GET', '/api/platform/tenants/vector-store/options', { dedicatedSupported });
      await mockApi(page, 'GET', '/api/platform/tenants/1/vector-store', store);
      await page.goto('/tenants/1');
      await expect(page.getByTestId('data-store-card')).toBeVisible();
    }

    // WD-1367: 카드 제목이 div(CardTitle) 라 스크린리더 제목 목록에 섹션이 잡히지 않았다 — h2 로 바꾸되 모양은 그대로여야 한다.
    test('카드 섹션 제목은 h2 제목이고 모양은 그대로다 (WD-1367)', async ({ authenticatedPage: page }) => {
      await openDetail(page, true, { dedicated: false, host: null, grpcPort: null, tls: null });
      await expect(page.getByTestId('vector-store-card')).toBeVisible();

      for (const name of ['기본 정보', '멤버 (12)', '데이터셋 저장소', '벡터 저장소']) {
        const heading = page.getByRole('heading', { level: 2, name });
        await expect(heading).toBeVisible();
        // 모양 유지: 굵기 600, 크기·줄간격은 같은 카드 본문 크기와 같다 (브라우저 기본 h2 크기로 커지거나 leading-none 이 빠지지 않았다).
        await expect(heading).toHaveCSS('font-weight', '600');
        const card = page.locator('[data-slot="card"]').filter({ has: heading });
        const bodySize = await card.locator('[data-slot="card-content"]').first().evaluate((el) => getComputedStyle(el).fontSize);
        await expect(heading).toHaveCSS('font-size', bodySize);
        // leading-none(line-height: 1) 이면 줄 높이가 글자 크기와 같다 — 빠지면 줄이 커져 카드 머리 높이가 달라진다.
        await expect(heading).toHaveCSS('line-height', bodySize);
      }

      // 멤버 제목과 「멤버 추가」 버튼은 헤더 안에서 같은 줄에 남는다 (CardHeader flex-row 유지).
      const memberHeading = page.getByRole('heading', { level: 2, name: '멤버 (12)' });
      const addButton = page.getByRole('button', { name: '멤버 추가' });
      await expect(addButton).toBeVisible();
      const headingBox = await memberHeading.boundingBox();
      const buttonBox = await addButton.boundingBox();
      expect(headingBox).not.toBeNull();
      expect(buttonBox).not.toBeNull();
      // 위쪽 모서리(y)가 아니라 세로 중심을 비교한다 — 제목(leading-none, 약 16px)과 버튼(약 32px)은 items-center 로 중심이 맞고, 키가 달라 위쪽 모서리는 어긋난다.
      const centerGap = Math.abs(headingBox!.y + headingBox!.height / 2 - (buttonBox!.y + buttonBox!.height / 2));
      expect(centerGap).toBeLessThan(3);
    });

    test('전용 Qdrant 테넌트는 접속 정보와 TLS 여부를 보인다', async ({ authenticatedPage: page }) => {
      await openDetail(page, true, { dedicated: true, host: 'qdrant.tenant-a.internal', grpcPort: 6334, tls: true });
      const card = page.getByTestId('vector-store-card');
      await expect(card).toContainText('벡터 저장소');
      await expect(card).toContainText('전용 Qdrant');
      await expect(card).toContainText('qdrant.tenant-a.internal:6334');
      await expect(card).toContainText('TLS');
      await expect(card).toContainText('사용');
      await expect(card).not.toContainText('사용 안 함');
    });

    test('공유 Qdrant 테넌트는 공유만 보이고 접속 정보는 없다', async ({ authenticatedPage: page }) => {
      await openDetail(page, true, { dedicated: false, host: null, grpcPort: null, tls: null });
      const card = page.getByTestId('vector-store-card');
      await expect(card).toContainText('공유 Qdrant');
      await expect(card).not.toContainText('접속 정보');
    });

    test('Qdrant 를 쓰지 않는 설치에서는 카드를 그리지 않는다', async ({ authenticatedPage: page }) => {
      await openDetail(page, false, { dedicated: false, host: null, grpcPort: null, tls: null });
      await expect(page.getByTestId('vector-store-card')).toHaveCount(0);
    });
  });
});

// WD-1405: 멤버 표가 50명씩 페이지로 나뉘어 한 화면에는 첫 페이지 50행만 있다.
// WD-1302: 다이얼로그를 여닫아도 행 동작이 그대로인지(행동 보존)를 본다. 행을 다시 그리지 않는 memo 성질 자체는
// 이 E2E 로는 드러나지 않아 src/components/tenant/TenantMemberRows.test.tsx 의 렌더 횟수 단언이 지킨다.
test.describe('테넌트 상세 대규모 멤버 (WD-1302)', () => {
  test('멤버 122명 상세(첫 페이지 50행)에서 다이얼로그를 열고 닫아도 행과 버튼이 그대로다 (WD-1302)', async ({ authenticatedPage: page }) => {
    // 첫 명은 OWNER, 나머지 121명은 지정 가능한 활성 MEMBER.
    const members = Array.from({ length: 122 }, (_, i) =>
      createMember({
        userId: 100 + i,
        username: `user${i}`,
        email: `user${i}@example.com`,
        role: i === 0 ? 'OWNER' : 'MEMBER',
        status: 'ACTIVE',
        accountActive: true,
      }),
    );
    await mockApi(page, 'GET', '/api/platform/tenants/1', createTenant({ ...ACTIVE, memberCount: 122 }));
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', members);
    await page.goto('/tenants/1');
    await expect(page.locator('tbody tr')).toHaveCount(50);

    await page.getByRole('button', { name: '멤버 추가' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByRole('button', { name: '테넌트 정지' }).click();
    const suspend = page.getByRole('alertdialog');
    await expect(suspend).toBeVisible();
    await suspend.getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    // 첫 페이지 50행 중 OWNER 1명을 뺀 49행에 「소유자로 지정」 버튼이 있다.
    await expect(page.locator('tbody tr')).toHaveCount(50);
    await expect(page.getByRole('button', { name: '소유자로 지정' })).toHaveCount(49);
    await expect(page.getByRole('cell', { name: 'user49@example.com' })).toBeVisible();

    await page.locator('tbody tr').last().getByRole('button', { name: '소유자로 지정' }).click();
    await expect(page.getByRole('alertdialog').getByRole('heading')).toContainText('user49');
  });
});
