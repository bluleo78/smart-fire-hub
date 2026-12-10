import { createAdminJobRow } from '../../factories/ai-insight.factory';
import { mockProactiveAdminPermissions, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/** 점진 공개 묶음 크기 — src/hooks/useProgressiveReveal 의 REVEAL_BATCH 와 같은 값(앱 소스는 런타임 import 하지 않는다) */
const REVEAL_BATCH = 25;
const TOTAL = 120;

/** 워크스페이스 전체 표 mock 준비 — 관리자 권한 + 작업 TOTAL 건 */
async function setupWorkspaceMocks(page: Parameters<typeof mockProactiveAdminPermissions>[0]) {
  await mockProactiveAdminPermissions(page);
  await setupJobListMocks(page, 0, []);
  const rows = Array.from({ length: TOTAL }, (_, i) =>
    createAdminJobRow({ id: i + 1, name: `남의 작업 ${i + 1}` }),
  );
  await mockApi(page, 'GET', '/api/v1/proactive/admin/jobs', rows);
}

/**
 * 워크스페이스 작업 표 점진 공개 (WD-1401)
 * 120행을 한 번에 그리면 4x CPU 에서 긴 작업이 200ms 를 넘어, 25행 묶음으로 나눠 그린다.
 */
test.describe('워크스페이스 작업 표 점진 공개 (WD-1401)', () => {
  test('첫 그리기는 25행, 결국 120행 모두 그린다', async ({ authenticatedPage: page }) => {
    await setupWorkspaceMocks(page);
    // 표 데이터 행(작성자 셀이 있는 행) 수가 바뀔 때마다 기록해 「행이 처음 생긴 순간」의 개수를 본다
    await page.addInitScript(() => {
      const w = window as unknown as { __rowCounts: number[] };
      w.__rowCounts = [];
      new MutationObserver(() => {
        const table = document.querySelector('table[aria-label="워크스페이스 전체 스마트 작업"]');
        const n = table
          ? Array.from(table.querySelectorAll('tbody tr')).filter((tr) =>
              tr.querySelector('button[aria-label$="삭제"]'),
            ).length
          : 0;
        if (n !== w.__rowCounts[w.__rowCounts.length - 1]) w.__rowCounts.push(n);
      }).observe(document, { childList: true, subtree: true });
    });

    await page.goto('/ai-insights/jobs?view=workspace');
    await expect(
      page.getByRole('table', { name: '워크스페이스 전체 스마트 작업' }).locator('tbody tr'),
    ).toHaveCount(TOTAL);

    const counts = await page.evaluate(() => (window as unknown as { __rowCounts: number[] }).__rowCounts);
    expect(counts.find((n) => n > 0)).toBeLessThanOrEqual(REVEAL_BATCH);
    expect(counts[counts.length - 1]).toBe(TOTAL);
  });

  test('공개 중 연 삭제 확인 대화는 나머지 공개 뒤에도 열려 있다', async ({ authenticatedPage: page }) => {
    await setupWorkspaceMocks(page);
    await page.goto('/ai-insights/jobs?view=workspace');

    // 모달이 열리면 바깥이 aria-hidden 이 되어 role 질의로는 표가 안 잡힌다 — CSS 로 센다
    const rows = page.locator('table[aria-label="워크스페이스 전체 스마트 작업"] tbody tr');
    await page.getByRole('button', { name: '남의 작업 1 삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();

    await expect(rows).toHaveCount(TOTAL);
    await expect(dialog).toBeVisible();
  });
});
