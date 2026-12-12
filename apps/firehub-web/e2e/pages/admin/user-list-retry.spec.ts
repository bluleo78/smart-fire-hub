import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * 사용자 관리 목록 조회 실패 「다시 시도」 뒤 초점 복귀 (WD-1348)
 * - 5xx 실패에서 「다시 시도」를 누르면 재조회 동안 오류 행(과 버튼)이 사라져 초점이 body 로 떨어지고, 다시 실패하면 버튼으로 돌아와야 한다.
 * - 오류 행이 접근성 트리에 alert 로 실제 드러나는지(aria 스냅샷)도 여기서 같이 본다 — happy-dom 은 접근성 트리를 만들지 않는다.
 * - 그 밖의 안내 문구·재시도 동작(5xx·403·400·네트워크 끊김·배경 재조회 실패)은 vitest(UserListPage.test.tsx)가 맡는다 — 초점 복귀는 브라우저에서만 잴 수 있다.
 */
const API = '/api/v1/users';

test('다시 시도 뒤 또 실패하면 초점이 「다시 시도」로 돌아오고 오류 alert 이 접근성 트리에 남는다 (WD-1348)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const urls: string[] = [];
  // 목록 GET 은 늘 500 — 재조회 요청이 실제로 나갔는지 센다(앱이 5xx 를 한 번 자동 재시도하므로 절대 개수는 맞추지 않는다)
  await page.route(
    (url) => url.pathname === API,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      urls.push(route.request().url());
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '사용자 목록 서버 오류' }) });
    },
  );
  await page.goto('/admin/users');

  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  const before = urls.length;
  await retry.click();

  // 재조회 요청이 실제로 나간 뒤에야 오류 행·초점을 본다 — 낡은 오류 행으로 통과하지 않게
  await expect.poll(() => urls.length).toBeGreaterThan(before);
  // 접근성 트리: alert(assertive)에 문구가 드러나고 재시도 버튼은 alert 밖 같은 셀에 있다(WD-930)
  await expectTableErrorAlert(page, '사용자 목록 서버 오류', { action: '다시 시도' });
  await expect(retry).toBeFocused();
});
