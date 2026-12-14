import { createCategories, createColumn, createDatasetDetail } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
// 개별 테스트가 다른 권한을 주면 그쪽이 나중에 등록돼 이긴다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * DatasetDataTab(데이터 탭) E2E 테스트
 * 화면 동작(검색·정렬·선택·삭제·값 표시)은 vitest 로 옮겼다(WD-1436 — src/pages/data/tabs/DatasetDataTab.test.tsx).
 * 여기에는 브라우저가 필요한 것만 남긴다: 라우트 → 페이지 → API → 화면 대표 흐름(@wiring)과 확인 창 더블클릭(@input).
 */
test.describe('데이터셋 상세 — 데이터 탭', () => {
  /** 데이터셋 상세 응답 — 숫자/텍스트/불리언 컬럼 혼합으로 구성 */
  const datasetDetail = createDatasetDetail({
    id: 1,
    rowCount: 3,
    columns: [
      createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
      createColumn({
        id: 2,
        columnName: 'name',
        displayName: '이름',
        dataType: 'TEXT',
        isPrimaryKey: false,
        columnOrder: 1,
      }),
      createColumn({
        id: 3,
        columnName: 'amount',
        displayName: '금액',
        dataType: 'INTEGER',
        isPrimaryKey: false,
        columnOrder: 2,
      }),
    ],
  });

  /**
   * 데이터 탭 공통 모킹 — infinite 쿼리 + 통계 + 카테고리 + 태그.
   */
  async function setupDataTabMocks(page: import('@playwright/test').Page) {
    await mockApi(page, 'GET', '/api/v1/datasets/1', datasetDetail);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    // 통계 응답 — 비어있어도 데이터 탭 렌더링 자체는 가능
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', [
      {
        columnName: 'name',
        dataType: 'TEXT',
        totalCount: 3,
        nullCount: 0,
        nullPercent: 0,
        distinctCount: 3,
        minValue: null,
        maxValue: null,
        avgValue: null,
        topValues: [
          { value: 'Alice', count: 1 },
          { value: 'Bob', count: 1 },
          { value: 'Carol', count: 1 },
        ],
        sampled: false,
      },
      {
        columnName: 'amount',
        dataType: 'INTEGER',
        totalCount: 3,
        nullCount: 0,
        nullPercent: 0,
        distinctCount: 3,
        minValue: '10',
        maxValue: '30',
        avgValue: 20,
        topValues: [
          { value: '10', count: 1 },
          { value: '20', count: 1 },
          { value: '30', count: 1 },
        ],
        sampled: false,
      },
    ]);
  }

  test('데이터 탭 전환 시 행이 렌더링되고 행 수가 헤더에 표시된다', { tag: ['@wiring', '@smoke'] }, async ({
    authenticatedPage: page,
  }) => {
    await setupDataTabMocks(page);

    // /data 엔드포인트는 infinite query로 호출됨 — page=0만 모킹해도 totalPages=1이면 추가 호출 없음
    let dataCallCount = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1/data',
      (route) => {
        dataCallCount += 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            columns: datasetDetail.columns,
            rows: [
              { _id: 101, id: 1, name: 'Alice', amount: 10 },
              { _id: 102, id: 2, name: 'Bob', amount: 20 },
              { _id: 103, id: 3, name: 'Carol', amount: 30 },
            ],
            page: 0,
            size: 50,
            totalElements: 3,
            totalPages: 1,
          }),
        });
      },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // "데이터" 탭 클릭
    await page.getByRole('tab', { name: '데이터' }).click();
    await expect(page.getByRole('tab', { name: '데이터' })).toHaveAttribute('data-state', 'active');

    // 데이터 탭 헤더: "데이터 (3행)"
    await expect(page.getByRole('heading', { name: /데이터 \(3행\)/ })).toBeVisible();

    // 데이터 검색 입력, SQL 버튼, 행 추가 버튼 등 툴바 엘리먼트 표시
    await expect(page.getByPlaceholder('데이터 검색...')).toBeVisible();
    await expect(page.getByRole('button', { name: /SQL/ })).toBeVisible();
    await expect(page.getByRole('button', { name: '행 추가' })).toBeVisible();
    await expect(page.getByRole('button', { name: '임포트' })).toBeVisible();
    await expect(page.getByRole('button', { name: '내보내기' })).toBeVisible();

    // 행 렌더링 확인 — Alice 셀이 화면에 표시되어야 함
    await expect(page.getByText('Alice')).toBeVisible();
    await expect(page.getByText('Bob')).toBeVisible();
    await expect(page.getByText('Carol')).toBeVisible();

    // 최소 1회는 /data API 호출
    expect(dataCallCount).toBeGreaterThanOrEqual(1);
  });

  // WD-522: 행 삭제 확인 창도 공용 창을 쓰지 않아 더블클릭하면 POST /data/delete 가 두 번(두 번째는 이미 없는 행) 나갔다.
  // 닫힘 애니메이션 동안 버튼이 남아 두 번째 클릭이 먹는 것은 브라우저 동작이라 happy-dom 에서는 가드를 빼도 통과한다 — E2E 에 남긴다.
  test('행 삭제 확인 창의 「삭제」를 더블클릭해도 삭제 요청은 한 번만 나간다 (WD-522)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDataTabMocks(page);
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1/data',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            columns: datasetDetail.columns,
            rows: [
              { _id: 101, id: 1, name: 'Alice', amount: 10 },
              { _id: 102, id: 2, name: 'Bob', amount: 20 },
            ],
            page: 0,
            size: 50,
            totalElements: 2,
            totalPages: 1,
          }),
        }),
    );
    const del = await mockApi(page, 'POST', '/api/v1/datasets/1/data/delete', { deletedCount: 2 }, { capture: true });

    await page.goto('/data/datasets/1');
    await page.getByRole('tab', { name: '데이터' }).click();
    await expect(page.getByText('Alice')).toBeVisible();
    await page.getByRole('checkbox', { name: '행 1 선택' }).click();
    await page.getByRole('checkbox', { name: '행 2 선택' }).click();
    await page.getByText(/개 행 선택됨/).locator('..').getByRole('button', { name: '삭제' }).click();

    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).dblclick();

    await expect(page.getByText('2개 행이 삭제되었습니다.')).toBeVisible();
    // 늦게 나가는 두 번째 요청까지 끝나도록 진행 중 요청이 없을 때까지 기다린다
    await page.waitForLoadState('networkidle');
    expect(del.requests).toHaveLength(1);
    expect(del.requests[0].payload).toEqual({ rowIds: [1, 2] });
  });
});
