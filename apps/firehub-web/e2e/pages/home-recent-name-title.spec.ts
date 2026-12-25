/**
 * 홈 「최근 사용」 카드 — 말줄임된 이름의 title E2E 테스트 (WD-1338)
 *
 * 최근 대시보드·데이터셋·임포트·실행 행의 이름이 한 줄로 잘려도 마우스를 올리면
 * 전체 이름을 읽을 수 있도록 title 이 전체 값으로 붙어 있는지 검증한다.
 * 실제로 잘리는 요소인지(scrollWidth > clientWidth)도 함께 단언한다.
 * title 값만의 단언은 vitest(src/pages/HomePage.test.tsx)로도 옮겼다(WD-1440) — 여기는 말줄임 측정(@layout)이라 남는다.
 */
import type { Page } from '@playwright/test';

import { createDashboardListItem } from '../factories/analytics.factory';
import { createDataset } from '../factories/dataset.factory';
import { createPageResponse, mockApi } from '../fixtures/api-mock';
import { test } from '../fixtures/auth.fixture';
import { grantPipelinePermissions } from '../fixtures/pipeline.fixture';
import { expectLongValueTruncated } from '../fixtures/table-layout';

/** 한 줄에 담기지 않는 긴 이름 */
const LONG =
  '긴이름데이터셋_abcdefghijklmnopqrstuvwxyz0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ_길이검증용_트런케이션_끝자락';

/** 긴 이름의 대시보드·데이터셋·임포트·실행을 모킹하고 홈으로 이동한다. */
async function gotoHomeWithLongNames(page: Page) {
  await grantPipelinePermissions(page, ['pipeline:read', 'pipeline:execute']);
  await mockApi(
    page,
    'GET',
    '/api/v1/analytics/dashboards',
    createPageResponse([createDashboardListItem({ id: 1, name: LONG + '_대시보드' })]),
  );
  await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([createDataset({ id: 1, name: LONG })]));
  await mockApi(page, 'GET', '/api/v1/dashboard/stats', {
    totalDatasets: 10,
    sourceDatasets: 6,
    derivedDatasets: 4,
    totalPipelines: 5,
    activePipelines: 3,
    recentImports: [
      { id: 1, datasetId: 1, datasetName: LONG + '_임포트', fileName: LONG + '.csv', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' },
    ],
    recentExecutions: [
      { id: 1, pipelineId: 1, pipelineName: LONG + '_실행', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' },
    ],
  });
  await page.goto('/');
}

test.describe('홈 최근 사용 카드 — 말줄임된 이름의 title (WD-1338)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('최근 대시보드 이름', async ({ authenticatedPage: page }) => {
    await gotoHomeWithLongNames(page);
    const v = LONG + '_대시보드';
    await expectLongValueTruncated(page.getByText(v, { exact: true }), v);
  });

  test('최근 데이터셋 이름', async ({ authenticatedPage: page }) => {
    await gotoHomeWithLongNames(page);
    await expectLongValueTruncated(page.getByText(LONG, { exact: true }), LONG);
  });

  test('최근 임포트 데이터셋명·파일명', async ({ authenticatedPage: page }) => {
    await gotoHomeWithLongNames(page);
    const name = LONG + '_임포트';
    const file = LONG + '.csv';
    await expectLongValueTruncated(page.getByText(name, { exact: true }), name);
    await expectLongValueTruncated(page.getByText(file, { exact: true }), file);
  });

  test('최근 실행 파이프라인명', async ({ authenticatedPage: page }) => {
    await gotoHomeWithLongNames(page);
    const v = LONG + '_실행';
    await expectLongValueTruncated(page.getByText(v, { exact: true }), v);
  });
});
