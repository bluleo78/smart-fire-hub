import type { Page } from '@playwright/test';

import { createApiConnectionReferencePipelines, createApiConnectionReferences } from '../../factories/admin.factory';
import { setupAdminAuth, setupApiConnectionDetailMocks, setupApiConnectionListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdApi } from '../../fixtures/hold-api';

/**
 * WD-1334: API 연결 삭제 확인 창(목록)이 이 연결을 쓰는 파이프라인을 보이고, 조회 중이거나 쓰는 파이프라인이 있으면 확정을 막는다.
 * 서버는 파이프라인 스텝이 연결을 쓰면 FK 로 409 를 내므로, 화면이 미리 알려 막는다.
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

/**
 * 목록 모킹 + 참조 조회 응답 모킹 → 목록 진입 → 첫 행 삭제 창 열기까지 한 번에 한다.
 * references 가 숫자면 그 HTTP 상태로 실패하는 응답을, 객체면 성공 응답 본문을 쓴다.
 */
async function openListDialogWithReferences(page: Page, references: ReturnType<typeof createApiConnectionReferences> | number) {
  await setupApiConnectionListMocks(page);
  if (typeof references === 'number') {
    await mockApi(page, 'GET', REFERENCES_PATH, { message: '실패' }, { status: references });
  } else {
    await mockApi(page, 'GET', REFERENCES_PATH, references);
  }
  await page.goto('/admin/api-connections');
  return openDeleteDialog(page);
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

  test('파이프라인 2개가 쓰면 제목·이름 링크를 보이고 확정이 꺼져 있다', async ({ authenticatedPage: page }) => {
    const dialog = await openListDialogWithReferences(page, createApiConnectionReferences(createApiConnectionReferencePipelines(2)));
    await expect(dialog.getByText('이 연결을 쓰는 파이프라인 2개')).toBeVisible();
    await expect(dialog).toContainText('파이프라인 스텝이 이 연결을 쓰고 있어 삭제할 수 없습니다. 스텝에서 다른 연결로 바꾸거나 스텝을 지운 뒤 삭제하세요.');
    await expect(dialog.getByRole('link', { name: '적재 파이프라인 1' })).toHaveAttribute('href', '/pipelines/74');
    await expect(confirmButton(dialog)).toBeDisabled();
    // 기존 식별 정보(#647) 유지
    await expect(dialog).toContainText('ID: 1');
    await expect(dialog).toContainText('https://api.example.com');
  });

  test('파이프라인이 4개면 앞 3개만 링크로 보이고 「외 1개」로 줄인다', async ({ authenticatedPage: page }) => {
    const dialog = await openListDialogWithReferences(page, createApiConnectionReferences(createApiConnectionReferencePipelines(4)));
    await expect(dialog.getByText('이 연결을 쓰는 파이프라인 4개')).toBeVisible();
    await expect(dialog.getByRole('link')).toHaveCount(3);
    await expect(dialog).toContainText('외 1개');
    await expect(confirmButton(dialog)).toBeDisabled();
  });

  test('서버가 순서 없이 줘도 이름 순(가나다) 앞 3개만 링크로 보인다', async ({ authenticatedPage: page }) => {
    // 일부러 뒤섞은 순서 — 이름순 앞 3개는 가·나·다
    const pipelines = [
      { id: 5, name: '마 파이프라인' },
      { id: 2, name: '나 파이프라인' },
      { id: 4, name: '라 파이프라인' },
      { id: 1, name: '가 파이프라인' },
      { id: 3, name: '다 파이프라인' },
    ];
    const dialog = await openListDialogWithReferences(page, createApiConnectionReferences(pipelines));
    const links = dialog.getByRole('link');
    await expect(links).toHaveCount(3);
    await expect(links).toHaveText(['가 파이프라인', '나 파이프라인', '다 파이프라인']);
    await expect(dialog).toContainText('외 2개');
  });

  test('오프라인이어도 「확인하는 중」에 멈추지 않고 실패 안내와 함께 확정을 허용한다', async ({ authenticatedPage: page, context }) => {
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

  test('쓰는 파이프라인이 없으면 안내 한 줄을 보이고 확정이 DELETE 를 보낸다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'DELETE', '/api/v1/api-connections/1', {}, { capture: true });
    const dialog = await openListDialogWithReferences(page, createApiConnectionReferences(createApiConnectionReferencePipelines(0)));
    await expect(dialog.getByText('이 연결을 쓰는 파이프라인이 없습니다.')).toBeVisible();
    await confirmButton(dialog).click();
    expect(await capture.waitForRequest()).toBeTruthy();
  });

  for (const status of [500, 403]) {
    test(`참조 조회가 ${status} 로 실패하면 안내를 보이되 확정은 허용한다`, async ({ authenticatedPage: page }) => {
      const dialog = await openListDialogWithReferences(page, status);
      await expect(dialog.getByText('참조 정보를 불러오지 못했습니다')).toBeVisible();
      await expect(confirmButton(dialog)).toBeEnabled();
    });
  }

  test('조회 중에는 「확인하는 중」을 보이고 확정이 꺼져 있다가, 응답이 오면 켜진다', async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    const held = await holdApi(page, 'GET', REFERENCES_PATH, 200, createApiConnectionReferences(createApiConnectionReferencePipelines(0)));
    await page.goto('/admin/api-connections');

    const dialog = await openDeleteDialog(page);
    await expect(dialog.getByText('이 연결을 쓰는 파이프라인을 확인하는 중')).toBeVisible();
    await expect(confirmButton(dialog)).toBeDisabled();

    held.release();
    await expect(confirmButton(dialog)).toBeEnabled();
  });

  test('닫았다 다시 열면 지연 응답 동안 확정이 꺼져 있다(이전 결과로 켜진 채 보이지 않는다)', async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    // 첫 조회는 0건으로 즉시 응답 → 확정이 켜진다. 두 번째 조회는 붙잡는다(나중에 등록한 route 가 이긴다).
    await mockApi(page, 'GET', REFERENCES_PATH, createApiConnectionReferences(createApiConnectionReferencePipelines(0)));
    await page.goto('/admin/api-connections');

    const dialog = await openDeleteDialog(page);
    await expect(confirmButton(dialog)).toBeEnabled();
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();

    const held = await holdApi(page, 'GET', REFERENCES_PATH, 200, createApiConnectionReferences(createApiConnectionReferencePipelines(0)));
    const reopened = await openDeleteDialog(page);
    await expect(reopened.getByText('이 연결을 쓰는 파이프라인을 확인하는 중')).toBeVisible();
    await expect(confirmButton(reopened)).toBeDisabled();
    held.release();
    await expect(confirmButton(reopened)).toBeEnabled();
  });

  test('닫힘 애니메이션 중 다시 열면 이전 결과가 아니라 새 응답을 따른다 (WD-1334 리뷰)', async ({ authenticatedPage: page }) => {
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

  test('쓰는 파이프라인이 전체보다 적게 내려와도 제목·「외 n개」는 totalCount 를 쓴다 (WD-1334 리뷰)', async ({ authenticatedPage: page }) => {
    const dialog = await openListDialogWithReferences(
      page,
      createApiConnectionReferences(createApiConnectionReferencePipelines(4), { totalCount: 7 }),
    );
    await expect(dialog.getByText('이 연결을 쓰는 파이프라인 7개')).toBeVisible();
    await expect(dialog).toContainText('외 4개');
    await expect(confirmButton(dialog)).toBeDisabled();
  });

  test('삭제가 막힌 이유 배너가 role=alert 로 노출된다 (WD-1334 리뷰)', async ({ authenticatedPage: page }) => {
    const dialog = await openListDialogWithReferences(page, createApiConnectionReferences(createApiConnectionReferencePipelines(2)));
    await expect(dialog.getByRole('alert')).toContainText('삭제할 수 없습니다');
  });

  // 상세 페이지의 「이 연결 삭제」 창도 목록과 같은 안내를 쓴다.
  test('상세 페이지 — 파이프라인 1개가 쓰면 배너·링크를 보이고 확정이 꺼져 있다', async ({ authenticatedPage: page }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(page, 'GET', REFERENCES_PATH, createApiConnectionReferences(createApiConnectionReferencePipelines(1)));
    await page.goto('/admin/api-connections/1');

    await page.getByRole('button', { name: '이 연결 삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('이 연결을 쓰는 파이프라인 1개')).toBeVisible();
    await expect(dialog.getByRole('link', { name: '적재 파이프라인 1' })).toHaveAttribute('href', '/pipelines/74');
    await expect(confirmButton(dialog)).toBeDisabled();
    // 기존 식별 정보(#647) 유지
    await expect(dialog).toContainText('ID: 1');
  });

  test('상세 페이지 — 쓰는 파이프라인이 없으면 확정이 DELETE 를 보내고 목록으로 이동한다', async ({ authenticatedPage: page }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await setupApiConnectionListMocks(page);
    await mockApi(page, 'GET', REFERENCES_PATH, createApiConnectionReferences(createApiConnectionReferencePipelines(0)));
    const capture = await mockApi(page, 'DELETE', '/api/v1/api-connections/1', {}, { capture: true });
    await page.goto('/admin/api-connections/1');

    await page.getByRole('button', { name: '이 연결 삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('이 연결을 쓰는 파이프라인이 없습니다.')).toBeVisible();
    await confirmButton(dialog).click();
    expect(await capture.waitForRequest()).toBeTruthy();
    await expect(page).toHaveURL(/\/admin\/api-connections$/);
  });
});
