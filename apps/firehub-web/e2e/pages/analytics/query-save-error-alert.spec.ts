/**
 * 쿼리 저장 다이얼로그 오류 role=alert E2E (WD-1370)
 *
 * 결함: 저장 실패 문구(<p>)에 role 이 없어 스크린리더가 다이얼로그 안에서 새로 붙은 오류를 읽지 못했다.
 * 이제 role="alert" 로 즉시 안내한다. 이름 칸 오류는 FormField 가 이미 alert 이므로 겹쳐 2개가 되면 안 된다.
 */

import { setupNewQueryEditorMocks, setupQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

test.describe('쿼리 저장 다이얼로그 — 저장 오류 alert (WD-1370)', () => {
  test('SQL 비운 채 만들기 — 저장 오류가 role=alert 로 안내된다', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await page.goto('/analytics/queries/new');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '새 쿼리' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '만들기' }).click();

    await expect(dialog.getByRole('alert')).toHaveCount(1);
    await expect(dialog.getByRole('alert')).toHaveText('SQL을 입력해야 저장할 수 있습니다.');
  });

  test('서버 저장 실패(500)도 alert 로 안내되고 이름 칸 alert 과 겹치지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);
    // POST 가 실제로 나갔는지 센다 — 편집기에 입력이 안 들어가 클라이언트 오류가 뜬 것과 가르기 위해
    let postCount = 0;
    let payload: unknown;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries',
      (route) => {
        if (route.request().method() === 'GET') return route.fallback();
        postCount += 1;
        payload = route.request().postDataJSON();
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ status: 500, error: 'Internal Server Error', message: '저장 중 서버 오류가 발생했습니다.' }),
        });
      },
    );
    await page.goto('/analytics/queries/new');
    await page.locator('.cm-content').click();
    await page.keyboard.type('SELECT 1');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '새 쿼리' });
    await dialog.getByRole('button', { name: '만들기' }).click();

    await expect(dialog.getByRole('alert')).toHaveCount(1);
    await expect(dialog.getByRole('alert')).toContainText('저장 중 서버 오류가 발생했습니다.');
    expect(postCount).toBe(1);
    // 입력한 SQL 이 payload 로 나갔는지(편집기 입력이 반영됐는지) 확인
    expect(payload).toMatchObject({ sqlText: 'SELECT 1' });
    // 인라인 alert 만 안내하고 같은 문구의 토스트는 띄우지 않는다(WD-1370).
    // alert 가 뜬 직후에는 늦게 뜨는 토스트를 못 잡으므로, 두 프레임이 지나 토스트가 마운트될 시간을 준 뒤
    // sonner 토스트 노드가 0개이고 같은 문구가 alert 한 곳에만 있는지 단언한다(리뷰 후속).
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    await expect(page.getByText('저장 중 서버 오류가 발생했습니다.')).toHaveCount(1);
  });

  test('이름 중복 409 는 이름 칸 alert 하나만 보이고 저장 오류 alert 이 겹치지 않는다', async ({
    authenticatedPage: page,
  }) => {
    let conflictPayload: unknown;
    await setupNewQueryEditorMocks(page);
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries',
      (route) => {
        if (route.request().method() === 'GET') return route.fallback();
        conflictPayload = route.request().postDataJSON();
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message: '이미 있는 쿼리 이름입니다.' }),
        });
      },
    );
    await page.goto('/analytics/queries/new');
    await page.locator('.cm-content').click();
    await page.keyboard.type('SELECT 1');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '새 쿼리' });
    await dialog.getByRole('button', { name: '만들기' }).click();

    // 이름 칸 오류(FormField alert) 하나만 — 저장 오류 <p> 는 409 에서 쓰이지 않는다
    await expect(dialog.getByRole('alert')).toHaveCount(1);
    await expect(dialog.getByRole('alert')).toHaveText('이미 있는 쿼리 이름입니다.');
    expect(conflictPayload).toMatchObject({ sqlText: 'SELECT 1' });
  });

  test('빈 SQL 로 「만들기」를 다시 눌러도 alert 노드가 새로 만들어져 두 번째 실패도 읽힌다', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await page.goto('/analytics/queries/new');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '새 쿼리' });
    await dialog.getByRole('button', { name: '만들기' }).click();
    const first = await dialog.getByRole('alert').elementHandle();
    await dialog.getByRole('button', { name: '만들기' }).click();
    // 같은 문구라도 노드가 바뀌어야 스크린리더가 다시 읽는다 — 첫 노드는 떨어지고 새 alert 가 하나 있다
    await expect.poll(() => first!.evaluate((el) => el.isConnected)).toBe(false);
    await expect(dialog.getByRole('alert')).toHaveCount(1);
    await expect(dialog.getByRole('alert')).toHaveText('SQL을 입력해야 저장할 수 있습니다.');
  });

  test('충돌 → 덮어쓰기가 500 으로 실패하면 충돌 창이 열린 채 토스트로 안내된다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    const puts: Array<Record<string, unknown>> = [];
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/1',
      (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        const body = route.request().postDataJSON() as Record<string, unknown>;
        puts.push(body);
        // 기준 버전을 실은 첫 저장은 충돌, 덮어쓰기(기준 버전 없음)는 서버 오류
        const conflict = 'expectedUpdatedAt' in body;
        return route.fulfill({
          status: conflict ? 409 : 500,
          contentType: 'application/json',
          body: JSON.stringify(
            conflict
              ? { status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }
              : { status: 500, error: 'Internal Server Error', message: '덮어쓰는 중 서버 오류가 발생했습니다.' },
          ),
        });
      },
    );
    await page.goto('/analytics/queries/1');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByRole('dialog', { name: '쿼리 수정' }).getByLabel('설명').fill('바뀐 설명');
    await page.getByRole('dialog', { name: '쿼리 수정' }).getByRole('button', { name: '저장', exact: true }).click();
    const conflict = page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: /덮어쓰기/ }).click();

    // 충돌 창은 열린 채, 저장 창(aria-hidden)이 아닌 토스트로 오류가 보인다
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '덮어쓰는 중 서버 오류가 발생했습니다.' })).toBeVisible();
    await expect(conflict).toBeVisible();
    expect(puts).toHaveLength(2);
    expect(puts[0]).toHaveProperty('expectedUpdatedAt');
    expect(puts[1]).not.toHaveProperty('expectedUpdatedAt');
    expect(puts[1]).toMatchObject({ description: '바뀐 설명' });
  });
});
