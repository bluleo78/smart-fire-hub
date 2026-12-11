import type { Page } from '@playwright/test';

import { createApiConnectionReferencePipelines, createApiConnectionReferences } from '../../factories/admin.factory';
import { setupAdminAuth, setupApiConnectionListMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1334: API 연결 삭제 확인 창(목록)이 이 연결을 쓰는 파이프라인을 보이고, 조회 중이거나 쓰는 파이프라인이 있으면 확정을 막는다.
 * 서버는 파이프라인 스텝이 연결을 쓰면 FK 로 409 를 내므로, 화면이 미리 알려 막는다.
 *
 * 안내 문구·링크·확정 활성 조건·조회 실패/지연은 ApiConnectionListPage.test.tsx(목록)·ApiConnectionDetailPage.test.tsx(상세)로 옮겼고,
 * 여기에는 브라우저 기능이 있어야 재현되는 둘만 남긴다 — 실제 오프라인 전환(context.setOffline)과 닫힘 CSS 애니메이션이 끝나기 전 재오픈.
 */

const REFERENCES_PATH = '/api/v1/api-connections/1/references';

/** 목록 첫 행(id=1)의 삭제 아이콘을 눌러 확인 창을 연다. */
async function openDeleteDialog(page: Page) {
  const rows = page.getByRole('row').filter({ has: page.getByRole('button') });
  await rows.first().getByRole('button').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 확인 창의 「삭제」 확정 버튼. */
function confirmButton(dialog: ReturnType<Page['locator']>) {
  return dialog.getByRole('button', { name: '삭제', exact: true });
}

test.describe('API 연결 삭제 확인 창 — 쓰는 파이프라인 안내 (WD-1334)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드 통과와 삭제 버튼 노출을 위해 ADMIN 역할·관리 권한으로 오버라이드
    await setupAdminAuth(page);
  });

  test('오프라인이어도 「확인하는 중」에 멈추지 않고 실패 안내와 함께 확정을 허용한다', { tag: '@platform' }, async ({ authenticatedPage: page, context }) => {
    await setupApiConnectionListMocks(page);
    await page.goto('/admin/api-connections');
    // 목록이 뜬 뒤 오프라인으로 전환 — 창을 열 때 조회가 일시정지되지 않고 바로 실패해야 한다
    const firstRow = page.getByRole('row').filter({ has: page.getByRole('button') }).first();
    await expect(firstRow).toBeVisible();
    // 모킹된 route 는 오프라인에서도 응답하므로, 실제 오프라인처럼 이 요청은 네트워크 오류로 끊는다
    await page.route((url) => url.pathname === REFERENCES_PATH, (route) => route.abort('internetdisconnected'));
    await context.setOffline(true);

    const dialog = await openDeleteDialog(page);
    await expect(dialog.getByText('참조 정보를 불러오지 못했습니다')).toBeVisible();
    await expect(confirmButton(dialog)).toBeEnabled();
    await context.setOffline(false);
  });

  test('닫힘 애니메이션 중 다시 열면 이전 결과가 아니라 새 응답을 따른다 (WD-1334 리뷰)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    // 첫 조회는 0건 즉시, 두 번째 조회는 2건을 1초 늦게 — 재조회가 실제로 나갔는지 요청 수로 센다
    let calls = 0;
    await page.route(
      (url) => url.pathname === REFERENCES_PATH,
      async (route) => {
        calls += 1;
        const second = calls > 1;
        if (second) await new Promise((r) => setTimeout(r, 1000));
        const pipelines = createApiConnectionReferencePipelines(second ? 2 : 0);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createApiConnectionReferences(pipelines)) });
      },
    );
    await page.goto('/admin/api-connections');
    const dialog = await openDeleteDialog(page);
    await expect(confirmButton(dialog)).toBeEnabled();

    // 취소 뒤 닫히는 중인 창(data-state=closed)이 아직 붙어 있는 동안 트리거를 다시 눌러 재오픈한다.
    // 애니메이션이 끝나 창이 사라지면 이 경로가 아니므로 아래 단언이 실패하게 둔다(주입 애니메이션으로 닫힘을 늘려 결정적으로 만든다).
    await page.addStyleTag({ content: '[role="alertdialog"][data-state="closed"], [data-slot="alert-dialog-overlay"][data-state="closed"] { animation-duration: 1s !important; }' });
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(page.locator('[role="alertdialog"][data-state="closed"]')).toBeAttached();
    // 같은 틱에 바로 확인한다 — 옛 결과로 켜졌다면 여기서 이미 enabled 이고 재조회도 없다(staleTime 30초 기본값일 때의 결함).
    const afterReopen = await page.evaluate(async () => {
      (document.querySelector('tbody tr button') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
      const dlg = document.querySelector('[role="alertdialog"]');
      const btn = Array.from(dlg?.querySelectorAll('button') ?? []).find((b) => b.textContent === '삭제');
      return { disabled: btn?.hasAttribute('disabled') };
    });
    expect(afterReopen.disabled).toBe(true);

    // 재오픈 직후부터 새 응답이 올 때까지 확정이 꺼져 있고(옛 0건 결과로 켜지지 않는다), 응답 뒤 막힘으로 바뀐다
    const reopened = page.locator('[role="alertdialog"][data-state="open"]');
    await expect(reopened).toBeVisible();
    await expect(confirmButton(reopened)).toBeDisabled();
    await expect(reopened.getByText('이 연결을 쓰는 파이프라인을 확인하는 중')).toBeVisible();
    await expect(reopened.getByText('이 연결을 쓰는 파이프라인 2개')).toBeVisible();
    await expect(confirmButton(reopened)).toBeDisabled();
    expect(calls).toBe(2);
  });
});
