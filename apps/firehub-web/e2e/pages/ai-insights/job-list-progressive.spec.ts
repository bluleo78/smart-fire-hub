import { REVEAL_BATCH } from '../../../src/hooks/useProgressiveReveal';
import { mockProactivePermissions, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 스마트 작업 목록 점진 공개 (WD-1298)
 * 작업 120건일 때 모든 행을 한 번에 그리면 진입에서 긴 작업이 생겨(4x CPU 601ms),
 * 25행 묶음으로 나눠 그린다. 결국 전 행이 그려지고 동작해야 한다.
 */
test.describe('스마트 작업 목록 점진 공개 (WD-1298)', () => {
  test('작업 120건이어도 전 행이 결국 그려진다 (WD-1298)', async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
    await setupJobListMocks(page, 120);

    await page.goto('/ai-insights/jobs');

    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '잡 120', exact: true })).toBeVisible();
    await expect(page.getByRole('table', { name: '스마트 작업 목록' }).locator('tbody tr')).toHaveCount(120);
  });

  test('마지막 행 스위치가 동작하고 재조회 뒤에도 전 행이 남는다 (WD-1298)', async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
    await setupJobListMocks(page, 120);
    // createJob 기본값이 enabled=true 이므로 끄기 전용 POST 가 나간다
    const disableCapture = await mockApi(page, 'POST', '/api/v1/proactive/jobs/120/disable', {}, { capture: true });

    await page.goto('/ai-insights/jobs');

    const toggle = page.getByRole('switch', { name: '잡 120 활성화' });
    await expect(toggle).toBeVisible();
    // 끄기 성공 뒤 목록 무효화로 나가는 재조회 GET 을 기다려, 재조회 결과가 그려진 뒤 행 수를 본다
    const refetch = page.waitForRequest(
      (req) => req.method() === 'GET' && new URL(req.url()).pathname === '/api/v1/proactive/jobs',
    );
    await toggle.click();
    expect(await disableCapture.waitForRequest()).toBeTruthy();
    await refetch;

    await expect(page.getByRole('table', { name: '스마트 작업 목록' }).locator('tbody tr')).toHaveCount(120);
  });

  test('첫 그리기는 묶음 크기만큼만 그린다 (WD-1298)', async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
    await setupJobListMocks(page, 120);
    // 표 본문 행 수가 바뀔 때마다 기록해 「행이 처음 생긴 순간」의 개수를 본다
    await page.addInitScript(() => {
      const w = window as unknown as { __rowCounts: number[] };
      w.__rowCounts = [];
      const record = () => {
        const table = document.querySelector('table[aria-label="스마트 작업 목록"]');
        // 링크가 있는 행만 센다 — 스켈레톤 행은 링크가 없어 데이터 행과 섞이지 않는다
        const n = table
          ? Array.from(table.querySelectorAll('tbody tr')).filter((tr) => tr.querySelector('a')).length
          : 0;
        const last = w.__rowCounts[w.__rowCounts.length - 1];
        if (n !== last) w.__rowCounts.push(n);
      };
      new MutationObserver(record).observe(document, { childList: true, subtree: true });
    });

    await page.goto('/ai-insights/jobs');
    await expect(page.getByRole('table', { name: '스마트 작업 목록' }).locator('tbody tr')).toHaveCount(120);

    const counts = await page.evaluate(() => (window as unknown as { __rowCounts: number[] }).__rowCounts);
    // 데이터 행이 처음 생긴 순간의 개수를 본다
    const firstLoaded = counts.find((n) => n > 0);
    expect(firstLoaded).toBeLessThanOrEqual(REVEAL_BATCH);
    // 0 → 첫 묶음 → … → 120 처럼 여러 번에 걸쳐 늘었는지 본다(한 번에 120 이면 점진 공개가 아니다)
    expect(counts.filter((n) => n > 0).length).toBeGreaterThan(2);
    expect(counts[counts.length - 1]).toBe(120);
  });
});
