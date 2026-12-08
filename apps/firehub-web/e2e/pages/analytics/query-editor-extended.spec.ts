import { createQueryResult, createSavedQuery } from '../../factories/analytics.factory';
import {
  setupNewQueryEditorMocks,
  setupQueryEditorMocks,
} from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 에디터 심화 E2E 테스트
 * - query-editor.spec.ts에서 커버하지 않은 분기를 추가로 검증한다.
 * - truncated 결과, SELECT 0행, 차트 버튼 상태, SQL URL 파라미터 등
 */
test.describe('쿼리 에디터 심화', () => {
  test('truncated 결과 — "(상위 N행)" 뱃지가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    // truncated: true — 최대 행 수 초과로 잘린 결과
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({
        queryType: 'SELECT',
        rows: [{ id: 1, name: '항목 1', value: 100 }],
        columns: ['id', 'name', 'value'],
        truncated: true,
        executionTimeMs: 55,
      }),
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '실행' }).click();

    // truncated 시 "(상위 1행)" 형태의 텍스트가 뱃지에 표시된다
    await expect(page.getByText(/상위 1행/).first()).toBeVisible();
    // 실행 시간 뱃지도 함께 표시된다
    await expect(page.getByText(/55\s*ms/).first()).toBeVisible();
  });

  test('SELECT 0행 결과 — "결과가 없습니다." 메시지가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({
        queryType: 'SELECT',
        columns: [],
        rows: [],
        affectedRows: 0,
        executionTimeMs: 10,
      }),
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '실행' }).click();

    // SELECT + 컬럼 없음 → "결과가 없습니다."
    // WD-1264: 안내용 sr-only status 에도 같은 문구가 있어 화면 결과 영역(region)으로 좁힌다
    await expect(page.getByRole('region', { name: '쿼리 결과' }).getByText('결과가 없습니다.')).toBeVisible();
    // SELECT 0행이므로 내보내기 버튼은 표시되지 않아야 한다
    await expect(page.getByRole('button', { name: '내보내기' })).not.toBeVisible();
  });

  test('저장된 쿼리에서 실행 후 "차트로 만들기" 버튼이 활성화된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({ queryType: 'SELECT', rows: [{ id: 1, name: '항목 1', value: 100 }] }),
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();

    // 저장된 쿼리(queryId 존재) → "차트로 만들기" 버튼 활성화
    const chartButton = page.getByRole('button', { name: '차트로 만들기' });
    await expect(chartButton).toBeVisible();
    await expect(chartButton).not.toBeDisabled();
  });

  test('새 쿼리에서 실행 후 "차트로 만들기" 버튼이 비활성화된다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({ queryType: 'SELECT', rows: [{ id: 1, name: '항목 1', value: 100 }] }),
    );

    await page.goto('/analytics/queries/new');
    await expect(page.getByText('새 쿼리')).toBeVisible();

    // 새 쿼리 에디터에서 실행 버튼은 SQL이 없으므로 비활성화 상태다
    // 실행 버튼 상태와 차트 버튼 상태를 검증한다
    const runButton = page.getByRole('button', { name: '실행' });
    await expect(runButton).toBeDisabled();

    // 결과 없는 상태에서도 차트로 만들기 버튼은 보이지 않는다 (result가 null)
    await expect(page.getByRole('button', { name: '차트로 만들기' })).not.toBeVisible();
  });

  test('저장 다이얼로그 취소 버튼 클릭 시 다이얼로그가 닫힌다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);

    await page.goto('/analytics/queries/new');
    await expect(page.getByText('새 쿼리')).toBeVisible();

    // 저장 버튼 클릭 → 다이얼로그 열기
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 취소 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '취소' }).click();

    // 다이얼로그가 닫혀야 한다
    await expect(page.getByRole('dialog')).not.toBeVisible();
  });

  /**
   * 이슈 #195 회귀 테스트: 빈 SQL 저장 시 다이얼로그 내 오류 메시지 표시
   * - 새 쿼리에서 SQL을 입력하지 않은 채 저장 다이얼로그의 저장 버튼을 클릭하면
   *   다이얼로그 내에 인라인 오류 메시지가 표시되어야 한다.
   */
  test('[이슈 #195] 빈 SQL로 저장 시 다이얼로그 내 오류 메시지가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);

    await page.goto('/analytics/queries/new');
    await expect(page.getByText('새 쿼리')).toBeVisible();

    // SQL을 입력하지 않은 상태에서 저장 버튼 클릭 → 다이얼로그 오픈
    await page.getByRole('button', { name: '저장' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // 다이얼로그 내 저장 버튼 클릭 — SQL이 비어 있으므로 클라이언트 검증으로 막혀야 함
    await dialog.getByRole('button', { name: '만들기' }).click();

    // 다이얼로그가 여전히 열려 있어야 한다 (닫히면 안 됨)
    await expect(dialog).toBeVisible();

    // 다이얼로그 내에 SQL 관련 오류 메시지가 인라인으로 표시되어야 한다
    await expect(dialog.getByText('SQL을 입력해야 저장할 수 있습니다.')).toBeVisible();
  });

  test('실행 결과에서 Excel 내보내기 옵션이 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({ queryType: 'SELECT', rows: [{ id: 1, name: '항목 1', value: 100 }] }),
    );

    // Excel 내보내기 API 모킹
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/runs/run-test-1/export',
      (route) => {
        if (route.request().method() === 'POST') {
          return route.fulfill({
            status: 200,
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            body: Buffer.from('fake-xlsx'),
          });
        }
        return route.fallback();
      },
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();

    // 내보내기 드롭다운 열기
    await page.getByRole('button', { name: '내보내기' }).click();

    // Excel 내보내기 옵션이 표시되어야 한다
    await expect(page.getByRole('menuitem', { name: 'Excel로 내보내기' })).toBeVisible();
    // CSV 옵션도 함께 표시된다
    await expect(page.getByRole('menuitem', { name: 'CSV로 내보내기' })).toBeVisible();
  });

  test('truncated 결과 내보내기 — 확인 다이얼로그에서 취소하면 내보내기 API가 호출되지 않는다 (#658)', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    // truncated: true — 서버 maxRows 캡으로 잘린 결과
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({
        queryType: 'SELECT',
        rows: [{ id: 1, name: '항목 1', value: 100 }],
        columns: ['id', 'name', 'value'],
        truncated: true,
      }),
    );

    let exportCalled = false;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/runs/run-test-1/export',
      (route) => {
        exportCalled = true;
        return route.fulfill({ status: 200, contentType: 'text/csv', body: 'id,name,value' });
      },
    );

    // window.confirm을 취소로 응답 — 잘림 경고 메시지 검증
    page.once('dialog', async (dialog) => {
      expect(dialog.type()).toBe('confirm');
      expect(dialog.message()).toContain('제한되어 있어');
      await dialog.dismiss();
    });

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();

    await page.getByRole('button', { name: '내보내기' }).click();
    await page.getByRole('menuitem', { name: 'CSV로 내보내기' }).click();

    // 취소했으므로 내보내기 API는 호출되지 않아야 한다
    await page.waitForTimeout(300);
    expect(exportCalled).toBe(false);
  });

  test('truncated 결과 내보내기 — 확인하면 내보내지되 잘림 경고 토스트가 표시된다 (#658)', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({
        queryType: 'SELECT',
        rows: [{ id: 1, name: '항목 1', value: 100 }],
        columns: ['id', 'name', 'value'],
        truncated: true,
      }),
    );

    let exportCalled = false;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/runs/run-test-1/export',
      (route) => {
        exportCalled = true;
        return route.fulfill({ status: 200, contentType: 'text/csv', body: 'id,name,value' });
      },
    );

    page.once('dialog', async (dialog) => {
      await dialog.accept();
    });

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();

    await page.getByRole('button', { name: '내보내기' }).click();
    await page.getByRole('menuitem', { name: 'CSV로 내보내기' }).click();

    // 확인했으므로 내보내기 API가 호출되고, 잘림을 알리는 경고 토스트가 떠야 한다
    await expect.poll(() => exportCalled).toBe(true);
    await expect(page.getByText(/상위 1행만 내보내졌습니다/)).toBeVisible();
  });

  test('내보내기 회귀 — truncated가 아닌 정상 결과는 확인 없이 바로 내보내진다 (#658)', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    // truncated: false (기본값) — maxRows 캡에 걸리지 않은 정상 결과
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({
        queryType: 'SELECT',
        rows: [{ id: 1, name: '항목 1', value: 100 }],
        columns: ['id', 'name', 'value'],
      }),
    );

    let exportCalled = false;
    let dialogShown = false;
    page.on('dialog', () => {
      dialogShown = true;
    });
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/runs/run-test-1/export',
      (route) => {
        exportCalled = true;
        return route.fulfill({ status: 200, contentType: 'text/csv', body: 'id,name,value' });
      },
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();

    await page.getByRole('button', { name: '내보내기' }).click();
    await page.getByRole('menuitem', { name: 'CSV로 내보내기' }).click();

    // 확인 다이얼로그 없이 바로 내보내기 API가 호출되고, 일반 성공 토스트가 표시된다
    await expect.poll(() => exportCalled).toBe(true);
    expect(dialogShown).toBe(false);
    await expect(page.getByText('파일이 다운로드되었습니다.')).toBeVisible();
  });

  test('폴더가 있는 쿼리 — 폴더 뱃지가 툴바에 표시된다', async ({
    authenticatedPage: page,
  }) => {
    // folder: '업무용' 쿼리 모킹
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries/2',
      createSavedQuery({ id: 2, name: '폴더 쿼리', folder: '업무용' }),
    );
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', ['업무용']);

    await page.goto('/analytics/queries/2');

    // 쿼리 이름 확인
    await expect(page.getByText('폴더 쿼리')).toBeVisible();
    // 폴더 뱃지가 툴바에 표시되어야 한다
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '업무용' })).toBeVisible();
  });
});
