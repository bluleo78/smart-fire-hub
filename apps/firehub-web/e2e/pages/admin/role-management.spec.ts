import type { Page } from '@playwright/test';

import type { UpdateRoleRequest } from '@/types/role';

import { createRole } from '../../factories/auth.factory';
import {
  setupAdminAuth,
  setupRoleDetailMocks,
  setupRoleListMocks,
} from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectBackdropClickStaysOnList } from '../../fixtures/dialog.fixture';
import {
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

/**
 * 역할 관리 페이지 E2E 테스트
 * - 화면 로직(목록·생성·삭제·저장 payload·오류 표시·이탈 가드)은 vitest 로 옮겼다(RoleListPage.test.tsx·RoleDetailPage.test.tsx, WD-1434).
 * - 여기에는 happy-dom 이 재지 못하는 것만 남긴다: 목록 배선(@wiring), 키보드 Tab 이동·서버 오류 뒤 입력 칸 포커스 이동·Escape 뒤 포커스 복원(@input), 긴 값 말줄임(@layout).
 * - 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 users/me를 오버라이드한다.
 */
/** 역할 정보 카드의 「저장」 — 권한 저장·열람 등급 저장 버튼과 섞이지 않게 카드 안으로 좁힌다 (WD-119). */
async function saveRoleInfo(page: Page) {
  await page
    .locator('[data-slot="card"]')
    .filter({ hasText: '역할 정보' })
    .getByRole('button', { name: '저장', exact: true })
    .click();
}

/**
 * 역할 3 상세에서 이름을 바꿔 저장 → 409 충돌 창 → 「내 변경으로 덮어쓰기」까지 진행하고, 덮어쓰기 PUT 을 붙잡아 둔 채 돌려준다 (WD-1102 리뷰 후속).
 * 기준(expectedUpdatedAt)을 실은 저장은 늘 409, 기준이 없는 덮어쓰기 저장은 release() 할 때까지 붙잡았다가 주어진 응답을 준다 —
 * 덮어쓰기 요청이 진행 중일 때 창을 닫거나 입력을 고치는 경우를 시간에 기대지 않고 만든다.
 */
async function openHeldOverwrite(page: Page, name: string, status: number, body: unknown) {
  await setupRoleDetailMocks(page, 3, false);
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let overwrites = 0;
  await page.route(
    (url) => url.pathname === '/api/v1/roles/3',
    async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      if ((route.request().postDataJSON() as UpdateRoleRequest).expectedUpdatedAt) {
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ status: 409, code: 'EDIT_CONFLICT', message: '다른 관리자가 먼저 바꿨습니다' }),
        });
      }
      overwrites += 1;
      await released;
      return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );

  await page.goto('/admin/roles/3');
  const nameInput = page.getByLabel('역할 이름');
  await nameInput.fill(name);
  await saveRoleInfo(page);
  const dialog = page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '내 변경으로 덮어쓰기' }).click();
  await expect.poll(() => overwrites).toBe(1);
  return { release, dialog, nameInput };
}

test.describe('역할 관리 페이지', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 오버라이드
    await setupAdminAuth(page);
  });

  // 역할 목록 화면의 대표 정상 흐름 — 라우트 → 페이지 → GET /roles → 표 (화면 로직은 RoleListPage.test.tsx)
  test('역할 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupRoleListMocks(page);
    await page.goto('/admin/roles');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '역할 관리' })).toBeVisible();

    // 테이블 헤더 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '유형' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '설명' })).toBeVisible();

    // 행 개수 확인: 헤더 1행 + 데이터 3행 = 4행
    await expect(page.getByRole('row')).toHaveCount(4);

    // 역할 행 렌더링 확인
    await expect(page.getByRole('cell', { name: 'USER', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'ADMIN', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'EDITOR', exact: true })).toBeVisible();

    // 유형 컬럼 값 확인 — 시스템 역할(USER, ADMIN)은 '시스템', 커스텀 역할(EDITOR)은 '사용자 정의'
    const rows = page.getByRole('row');
    await expect(rows.filter({ hasText: 'USER' }).getByText('시스템')).toBeVisible();
    await expect(rows.filter({ hasText: 'EDITOR' }).getByText('사용자 정의')).toBeVisible();
  });

  /** WD-286: 역할 행은 마우스 클릭으로만 열렸다 — 역할 이름 링크로 키보드(Tab·Enter)만으로 상세에 들어간다. */
  test(
    '키보드만으로 「역할 추가」 다음 Tab 으로 역할 이름 링크에 닿고 Enter 로 상세를 연다 (WD-286)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      await setupRoleListMocks(page);
      await setupRoleDetailMocks(page, 3, false);
      await page.goto('/admin/roles');

      // 표의 행·칸 의미는 그대로다 — 헤더 1행 + 데이터 3행, 이름 칸 안에 링크가 있다.
      await expect(page.getByRole('row')).toHaveCount(4);
      const userLink = page.getByRole('link', { name: 'USER', exact: true });
      const adminLink = page.getByRole('link', { name: 'ADMIN', exact: true });
      const editorLink = page.getByRole('link', { name: 'EDITOR', exact: true });
      await expect(editorLink).toHaveAttribute('href', '/admin/roles/3');

      // 「역할 추가」에서 Tab 을 누르면 표의 첫 역할 링크로 간다(예전에는 본문을 지나 사이드바로 갔다).
      await page.getByRole('button', { name: '새 역할' }).focus();
      await page.keyboard.press('Tab');
      await expect(userLink).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(adminLink).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(editorLink).toBeFocused();

      // Enter 로 그 역할의 상세가 열린다.
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/admin\/roles\/3$/);
      await expect(page.getByRole('heading', { name: '역할 상세' })).toBeVisible();
    },
  );

  // 서버 400 뒤 오류 칸으로 포커스를 옮기는 규칙(WD-865·WD-819) — 오류 문구·aria 속성은 RoleListPage.test.tsx 가 본다.
  /**
   * WD-943: 삭제 확인 창의 배경을 마우스로 누르면 포털이어도 click 이 React 트리를 따라 창을 연 행의 onClick(상세 이동)으로 번졌다.
   * (5, 5) 가 실제로 배경 위인지 elementFromPoint 로 확인하고 좌표 클릭하는 일은 브라우저만 할 수 있어 E2E 에 남긴다
   * (vitest RoleListPage.test.tsx 는 배경 요소에 직접 click 을 줘 번짐 방지만 본다).
   */
  test(
    '삭제 확인 창의 배경을 눌러도 상세로 이동하지 않는다 (WD-943)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      await setupRoleListMocks(page);
      await setupRoleDetailMocks(page, 3, false);
      await page.goto('/admin/roles');
      // 요청 캡처는 누르기 전에 건다 — 늦게 걸면 번진 요청을 놓쳐 통과할 수 있다(WD-943).
      const { requests: deleteRequests } = await mockApi(page, 'DELETE', '/api/v1/roles/3', {}, { capture: true });

      await page.getByRole('button', { name: 'EDITOR 역할 삭제' }).click();
      await expectBackdropClickStaysOnList(page, deleteRequests);
    },
  );

  test(
    '새 역할: 서버 400 의 설명 필드 오류는 설명 칸으로, 이름 중복은 이름 칸으로 포커스하고 모르는 필드 오류는 이름 칸에 포커스하지 않는다 (WD-865·WD-819)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      await setupRoleListMocks(page);
      await page.goto('/admin/roles');
      await page.getByRole('button', { name: '새 역할' }).click();
      const dialog = page.getByRole('dialog');
      const nameInput = dialog.getByLabel('역할 이름');
      const descInput = dialog.getByLabel('설명');
      await nameInput.fill('DESCLENPROBE');
      await descInput.fill('짧은 설명');

      // 설명 필드 오류 → 설명 칸으로 포커스
      await mockApi(
        page,
        'POST',
        '/api/v1/roles',
        { status: 400, message: '입력값이 올바르지 않습니다', errors: { description: '설명은 255자 이내여야 합니다' } },
        { status: 400 },
      );
      await dialog.getByRole('button', { name: '만들기' }).click();
      await expect(descInput).toBeFocused();

      // 모르는 필드 오류만 → 이름 칸으로 포커스하지 않는다(다시 누르면 포커스는 눌린 버튼에 있다)
      await mockApi(page, 'POST', '/api/v1/roles', { status: 400, message: '잘못된 요청', errors: { foo: 'x' } }, { status: 400 });
      await dialog.getByRole('button', { name: '만들기' }).click();
      await expect(dialog.getByRole('alert').filter({ hasText: /^x$/ })).toBeVisible();
      await expect(nameInput).not.toBeFocused();

      // 이름 중복(필드 없는 400) → 이름 칸으로 포커스
      await mockApi(page, 'POST', '/api/v1/roles', { status: 400, message: '이미 존재하는 역할 이름입니다: ADMIN' }, { status: 400 });
      await dialog.getByRole('button', { name: '만들기' }).click();
      await expect(dialog.getByRole('alert').filter({ hasText: '이미 존재하는 역할 이름입니다: ADMIN' })).toBeVisible();
      await expect(nameInput).toBeFocused();
    },
  );

  test(
    '역할 상세 — 중복 이름 400 이면 이름 칸으로 포커스한다 (WD-1102)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      await setupRoleDetailMocks(page, 3, false);
      // 첫 PUT: 필드 errors 없는 400(서버의 이름 중복 응답), 두 번째 PUT: errors.name 이 실린 400 — 둘 다 이름 칸으로 포커스가 와야 한다
      let puts = 0;
      await page.route(
        (url) => url.pathname === '/api/v1/roles/3',
        (route) => {
          if (route.request().method() !== 'PUT') return route.fallback();
          puts += 1;
          const body =
            puts === 1
              ? { status: 400, message: '이미 존재하는 역할 이름입니다: ADMIN' }
              : { status: 400, message: '입력값 검증 실패', errors: { name: '역할 이름 형식이 올바르지 않습니다' } };
          return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify(body) });
        },
      );

      await page.goto('/admin/roles/3');
      const nameInput = page.getByLabel('역할 이름');
      await nameInput.fill('ADMIN');
      await saveRoleInfo(page);

      await expect(page.locator('#role-name-error')).toBeVisible();
      await expect(nameInput).toBeFocused();

      // errors.name 이 실린 400 도 이름 칸에 붙고 포커스한다 — 먼저 포커스를 칸 밖으로 옮겨 두어 포커스 이동이 새로 일어났음을 본다
      await page.getByRole('heading', { name: '역할 상세' }).click();
      await expect(nameInput).not.toBeFocused();
      await nameInput.fill('BAD_NAME');
      await saveRoleInfo(page);
      await expect(page.locator('#role-name-error')).toHaveText('역할 이름 형식이 올바르지 않습니다');
      await expect(nameInput).toBeFocused();
    },
  );

  test(
    '역할 상세 — 덮어쓰기 저장이 중복 이름 400 이면 충돌 창을 닫고 이름 칸으로 포커스한다 (WD-1102)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      await setupRoleDetailMocks(page, 3, false);
      // 첫 PUT 은 409 편집 충돌, 덮어쓰기(두 번째) PUT 은 중복 이름 400
      let puts = 0;
      await page.route(
        (url) => url.pathname === '/api/v1/roles/3',
        (route) => {
          if (route.request().method() !== 'PUT') return route.fallback();
          puts += 1;
          if (puts === 1) {
            return route.fulfill({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({ status: 409, code: 'EDIT_CONFLICT', message: '다른 관리자가 먼저 바꿨습니다' }),
            });
          }
          return route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({ status: 400, message: '이미 존재하는 역할 이름입니다: ADMIN' }),
          });
        },
      );

      await page.goto('/admin/roles/3');
      const nameInput = page.getByLabel('역할 이름');
      await nameInput.fill('ADMIN');
      await saveRoleInfo(page);

      const dialog = page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '내 변경으로 덮어쓰기' }).click();

      await expect(dialog).toBeHidden();
      await expect(page.locator('#role-name-error')).toBeVisible();
      await expect(nameInput).toBeFocused();
    },
  );

  test(
    '역할 상세 — 덮어쓰기 중 Escape 로 창을 닫은 뒤 중복 이름 400 이면 이름 칸에 바로 포커스하고 다음 창 닫힘이 포커스를 빼앗지 않는다 (WD-1102)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      const DUP = '이미 존재하는 역할 이름입니다: ADMIN';
      const { release, dialog, nameInput } = await openHeldOverwrite(page, 'ADMIN', 400, { status: 400, message: DUP });

      // 덮어쓰기 요청이 끝나기 전에 Escape 로 창을 닫는다 — 그 뒤 400 이 온다
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      release();

      // 창이 이미 닫혔으니 포커스 기록만 남기지 않고 이름 칸으로 바로 옮긴다
      await expect(page.locator('#role-name-error')).toHaveText(DUP);
      await expect(nameInput).toBeFocused();

      // 다음 저장의 충돌 창을 닫을 때 지난 기록이 포커스를 이름 칸으로 빼앗지 않는다(Radix 기본 복귀 — 저장 버튼)
      await page.getByLabel('설명').fill('다른 설명');
      await saveRoleInfo(page);
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(
        page.locator('[data-slot="card"]').filter({ hasText: '역할 정보' }).getByRole('button', { name: '저장', exact: true }),
      ).toBeFocused();
    },
  );

  test(
    '역할 상세 — 덮어쓰기 중 Escape 직후(닫힘 애니메이션 중) 중복 이름 400 이 와도 닫힘이 끝난 뒤 이름 칸에 포커스가 남는다 (WD-1102)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      const DUP = '이미 존재하는 역할 이름입니다: ADMIN';
      const { release, dialog, nameInput } = await openHeldOverwrite(page, 'ADMIN', 400, { status: 400, message: DUP });

      // 창이 닫히기를 기다리지 않고 바로 400 을 돌려준다 — 닫힘 애니메이션 중 옮긴 포커스가 닫힘이 끝난 뒤에도 남아야 한다(Radix 가 옛 트리거로 되돌리지 않는지)
      await page.keyboard.press('Escape');
      release();

      await expect(dialog).toBeHidden();
      await expect(page.locator('#role-name-error')).toHaveText(DUP);
      await expect(nameInput).toBeFocused();
    },
  );
});

/**
 * 역할 목록 — 띄어쓰기 없는 긴 이름·설명 (WD-559, WD-634)
 * - 100자 이름·설명이 칸을 늘려 삭제 칸이 화면 밖으로 밀렸다. 1280·1024 두 폭에서 표가 들어맞고 말줄임된다.
 */
test.describe('역할 목록 긴 이름·설명 말줄임 (WD-559)', { tag: '@layout' }, () => {
  const LONG_NAME = 'R'.repeat(100);
  const LONG_DESC = '설'.repeat(100);

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  for (const width of TABLE_LAYOUT_WIDTHS) {
    test(`${width}px 에서 100자 이름·설명이 있어도 표가 넘치지 않고 삭제 버튼까지 보인다`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await setupRoleListMocks(page);
      await mockApi(page, 'GET', '/api/v1/roles', [
        createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
        createRole({ id: 3, name: LONG_NAME, description: LONG_DESC, isSystem: false }),
      ]);
      await page.goto('/admin/roles');

      const link = page.getByRole('link', { name: LONG_NAME });
      const row = page.getByRole('row').filter({ has: link });
      await expectTableFits(row.getByRole('button', { name: `${LONG_NAME} 역할 삭제` }));
      await expectLongValueTruncated(link, LONG_NAME);
      await expectLongValueTruncated(row.getByText(LONG_DESC), LONG_DESC);
    });

    test(`${width}px 에서 평범한 길이의 이름·설명은 잘리지 않는다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 800 });
      await setupRoleListMocks(page);
      const NAME = 'DATA_PIPELINE_OPERATOR';
      const DESC = '파이프라인 실행과 트리거를 관리하는 운영 담당자 역할';
      await mockApi(page, 'GET', '/api/v1/roles', [createRole({ id: 3, name: NAME, description: DESC, isSystem: false })]);
      await page.goto('/admin/roles');

      const link = page.getByRole('link', { name: NAME });
      const row = page.getByRole('row').filter({ has: link });
      await expectTableFits(row.getByRole('cell').last());
      await expectValueNotTruncated(link);
      await expectValueNotTruncated(row.getByText(DESC, { exact: true }));
    });
  }
});
