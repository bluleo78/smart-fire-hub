import { createQueryResult, createSavedQuery } from '../../factories/analytics.factory';
import { setupQueryListMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 결과 내보내기 — 실제 파일 다운로드가 필요한 장면만 남긴 E2E (WD-1437)
 * 내보내기 정책(exportAllowed·runId·404 문구·payload)은 QueryEditorPage.result.test.tsx 와 analyticsExportPolicy.test.tsx 로 옮겼다.
 * 여기에는 목록 「실행」→ 편집기 → 내보내기가 브라우저 다운로드 이벤트와 서버가 정한 파일 이름으로 저장되는 것만 둔다.
 */
const RESULT = createQueryResult({ columns: ['v'], rows: [{ v: 'x' }], totalRows: 1 });

test.describe('쿼리 결과 내보내기 — 실제 다운로드', { tag: '@platform' }, () => {
  test('목록 「실행」(저장 쿼리 실행) 결과도 runId 로 내보낸다 — 파일 이름은 서버가 정한다', async ({
    authenticatedPage: page,
  }) => {
    // 쿼리 목록 → 행 「실행」(저장 쿼리 /{id}/execute) → 편집기로 이동해 결과 표 대기. 저장 쿼리 /{id}/execute 도 실행 기록을 남겨 runId 를 싣는다(code-review 4)
    await setupQueryListMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/analytics/queries/1', createSavedQuery({ id: 1 }));
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', { ...RESULT, exportAllowed: true, runId: 'run-5' });
    await page.goto('/analytics/queries');
    const row = page.getByRole('row').filter({ hasText: '저장 쿼리 1' });
    await row.hover();
    await row.getByLabel('실행').click();
    await expect(page).toHaveURL('/analytics/queries/1');
    await expect(page.getByRole('columnheader', { name: 'v' })).toBeVisible();

    const serverName = 'query_result_20261010_상위1000행.csv';
    const disposition =
      `attachment; filename="query_result_20261010_.csv"; filename*=UTF-8''${encodeURIComponent(serverName)}`;
    let exportPayload: unknown = null;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/runs/run-5/export',
      (route) => {
        exportPayload = route.request().postDataJSON();
        return route.fulfill({
          status: 200,
          contentType: 'text/csv',
          headers: { 'Content-Disposition': disposition },
          body: 'v\nx\n',
        });
      },
    );
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '내보내기' }).click();
    await page.getByRole('menuitem', { name: 'CSV로 내보내기' }).click();
    // 화면 결과(1행, 잘림 없음)로 만든 이름이 아니라 서버가 정한 한글 이름(filename*)으로 저장된다
    expect((await download).suggestedFilename()).toBe(serverName);
    expect(exportPayload).toEqual({ format: 'CSV' });
    await expect(page.getByText('파일이 다운로드되었습니다.')).toBeVisible();
  });
});
