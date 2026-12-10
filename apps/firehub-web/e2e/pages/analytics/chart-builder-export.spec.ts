import { createChart, createQueryResult } from '../../factories/analytics.factory';
import { setupChartBuilderMocks, setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 차트 빌더 — 차트 이미지 다운로드(PNG/SVG) E2E 테스트 (이슈 #74)
 *
 * 검증 포인트
 * 1) 쿼리 실행 전: 다운로드 버튼이 비활성 (disabled)
 * 2) 쿼리 실행 후: 드롭다운이 열리고 PNG / SVG 메뉴가 노출
 * 3) SVG 항목 클릭 → 브라우저 다운로드 이벤트 발생 + 파일명이 .svg 로 끝남
 * 4) PNG 항목 클릭 → 브라우저 다운로드 이벤트 발생 + 파일명이 .png 로 끝남
 *
 * 다운로드는 Playwright의 page.waitForEvent('download') 로 캡처해 검증한다.
 */
test.describe('차트 빌더 — 차트 이미지 다운로드', () => {
  const queryResult = createQueryResult({
    columns: ['category', 'amount'],
    rows: [
      { category: 'A', amount: 10 },
      { category: 'B', amount: 20 },
      { category: 'C', amount: 30 },
    ],
    totalRows: 3,
  });

  test('쿼리 실행 전에는 다운로드 버튼이 비활성이다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);

    await page.goto('/analytics/charts/new');

    const downloadBtn = page.getByRole('button', { name: '차트 다운로드' });
    await expect(downloadBtn).toBeVisible();
    await expect(downloadBtn).toBeDisabled();

    // WD-1216: 비활성 사유를 툴팁으로 알린다 — 비활성 버튼은 포인터를 못 받으니 래퍼(role=group)에 포커스한다.
    const wrapper = page.getByRole('group', { name: /차트 다운로드/ });
    await wrapper.focus();
    await expect(page.getByRole('tooltip')).toContainText('먼저 쿼리를 실행해 주세요.');
  });

  test('쿼리 실행 후 SVG 메뉴 항목 클릭 시 .svg 파일이 다운로드된다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', queryResult);

    await page.goto('/analytics/charts/new');

    // 쿼리 선택 + 실행
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('2개 컬럼, 3개 행 로드됨')).toBeVisible();

    // 미리보기 SVG가 실제로 DOM에 들어왔는지 확인 (recharts 렌더 대기)
    await expect(page.locator('.recharts-surface').first()).toBeVisible();

    // 다운로드 캡처 — click 직전에 waitForEvent 시작 (Playwright 표준 패턴)
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '차트 다운로드' }).click();
    await page.getByRole('menuitem', { name: 'SVG 벡터로 저장' }).click();

    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.svg$/);
  });

  test('쿼리 실행 후 PNG 메뉴 항목 클릭 시 .png 파일이 다운로드된다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', queryResult);

    await page.goto('/analytics/charts/new');

    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('2개 컬럼, 3개 행 로드됨')).toBeVisible();
    await expect(page.locator('.recharts-surface').first()).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '차트 다운로드' }).click();
    await page.getByRole('menuitem', { name: 'PNG 이미지로 저장' }).click();

    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.png$/);
  });

  /** 쿼리를 골라 실행하고 결과가 로드될 때까지 기다린다 */
  async function runQuery(page: import('@playwright/test').Page) {
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
  }

  const NO_CHART_TOAST =
    '다운로드할 차트가 없습니다. 차트 화면(표·지도 제외)에서 쿼리를 실행한 뒤 시도해 주세요.';

  // WD-1378: 표·지도에는 내보낼 차트 그림이 없다 — 아이콘 svg 가 내려가면 안 된다
  for (const label of ['테이블', '지도']) {
    test(`${label} 차트 타입에서는 다운로드 메뉴 항목이 비활성이고 파일이 내려가지 않는다 (WD-1378)`, async ({
      authenticatedPage: page,
    }) => {
      await setupNewChartBuilderMocks(page);
      await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', queryResult);
      let downloaded = false;
      page.on('download', () => {
        downloaded = true;
      });
      await page.goto('/analytics/charts/new');
      await runQuery(page);
      await page.getByRole('group', { name: '차트 타입' }).getByRole('button', { name: label }).click();

      await page.getByRole('button', { name: '차트 다운로드' }).click();
      const svgItem = page.getByRole('menuitem', { name: 'SVG 벡터로 저장' });
      const pngItem = page.getByRole('menuitem', { name: 'PNG 이미지로 저장' });
      await expect(svgItem).toHaveAttribute('data-disabled', '');
      await expect(pngItem).toHaveAttribute('data-disabled', '');
      await svgItem.click({ force: true });
      await expect(page.getByText('파일을 다운로드했습니다.')).toHaveCount(0);
      expect(downloaded).toBe(false);
    });
  }

  test('표 보기에서는 다운로드 메뉴 항목이 비활성이다 (WD-1378)', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', queryResult);
    await page.goto('/analytics/charts/new');
    await runQuery(page);
    await page.getByRole('button', { name: '표로 보기' }).click();

    await page.getByRole('button', { name: '차트 다운로드' }).click();
    await expect(page.getByRole('menuitem', { name: 'SVG 벡터로 저장' })).toHaveAttribute('data-disabled', '');
  });

  test('누락 컬럼 안내 화면에서는 파일 없이 안내 토스트만 뜬다 (WD-1378)', async ({
    authenticatedPage: page,
  }) => {
    await setupChartBuilderMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/1',
      createChart({ id: 1, config: { xAxis: 'region', yAxis: ['total'] } }),
    );
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', queryResult);
    let downloaded = false;
    page.on('download', () => {
      downloaded = true;
    });
    await page.goto('/analytics/charts/1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByTestId('chart-missing-columns')).toBeVisible();

    await page.getByRole('button', { name: '차트 다운로드' }).click();
    await page.getByRole('menuitem', { name: 'SVG 벡터로 저장' }).click();
    await expect(page.getByText(NO_CHART_TOAST)).toBeVisible();
    await expect(page.getByText('파일을 다운로드했습니다.')).toHaveCount(0);
    expect(downloaded).toBe(false);
  });

  test('파이 차트는 본 차트가 내려가고 성공 토스트에 범례 한계가 붙는다 (WD-1378)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', queryResult);
    await page.goto('/analytics/charts/new');
    await runQuery(page);
    await page.getByRole('group', { name: '차트 타입' }).getByRole('button', { name: '파이 차트' }).click();
    await expect(page.getByTestId('chart-builder-preview').locator('.recharts-pie')).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '차트 다운로드' }).click();
    await page.getByRole('menuitem', { name: 'SVG 벡터로 저장' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.svg$/);
    await expect(page.getByText('SVG 파일을 다운로드했습니다. (범례는 파일에 포함되지 않습니다)')).toBeVisible();
  });

  test('범례를 끈 막대 차트는 범례 문구 없이 성공 토스트가 뜬다 (WD-1378)', async ({ authenticatedPage: page }) => {
    // 범례(.recharts-legend-wrapper)가 화면에 없으면 한계 문구를 붙이지 않는다 — 막대는 범례가 기본 켜짐이라 저장된 설정으로 끈다
    await setupChartBuilderMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/1',
      createChart({ id: 1, chartType: 'BAR', config: { xAxis: 'category', yAxis: ['amount'], showLegend: false } }),
    );
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', queryResult);
    await page.goto('/analytics/charts/1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.locator('.recharts-bar-rectangle').first()).toBeVisible();
    await expect(page.locator('.recharts-legend-wrapper')).toHaveCount(0);

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '차트 다운로드' }).click();
    await page.getByRole('menuitem', { name: 'SVG 벡터로 저장' }).click();
    await downloadPromise;
    await expect(page.getByText('SVG 파일을 다운로드했습니다.', { exact: true })).toBeVisible();
  });
});
