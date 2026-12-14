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
 * 데이터셋 상세 — 지도 탭 E2E 테스트
 *
 * MapLibre 는 실제 WebGL 캔버스라 happy-dom 으로 잴 수 없다 — 여기는 실제 지도 위에서만 확인되는 것(@wiring 대표 흐름,
 * 실제 지도 렌더링에서의 무깨짐 @platform, 팝업 위치 @layout)만 남긴다. 표시 건수·크레딧·스타일 URL 은
 * pages/data/tabs/DatasetMapTab.test.tsx·components/map/MapView.test.tsx(vitest)로, 탭 표시 조건·필드 탭은
 * DatasetDetailPage.test·DatasetColumnsTab.test 로 옮겼다(WD-1436).
 */
/** 기본 중심(서울 127.00,37.50)이 아닌 값 — 데이터 범위 맞춤(fitBounds)이 끝나 moveend 가 지나갔다는 신호 */
const FITTED = /^(?!127\.00,37\.50$).+/;

test.describe('데이터셋 상세 — 지도 탭', () => {
  /** GEOMETRY 컬럼을 포함한 데이터셋 — 지도 탭이 렌더링된다 */
  const detailWithGeometry = createDatasetDetail({
    id: 2,
    rowCount: 1,
    columns: [
      createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true, columnOrder: 0 }),
      createColumn({ id: 2, columnName: 'geom', displayName: '공간', dataType: 'GEOMETRY', isPrimaryKey: false, columnOrder: 1 }),
    ],
  });

  /** 데이터셋 공통 모킹 헬퍼 */
  async function setupMocks(
    page: import('@playwright/test').Page,
    datasetId: number,
    detail: ReturnType<typeof createDatasetDetail>,
  ) {
    await mockApi(page, 'GET', `/api/v1/datasets/${datasetId}`, detail);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', `/api/v1/datasets/${datasetId}/queries`, createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', `/api/v1/datasets/${datasetId}/stats`, []);

    // /data 엔드포인트 — infinite query 방식으로 호출됨
    await page.route(
      (url) => url.pathname === `/api/v1/datasets/${datasetId}/data`,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            columns: detail.columns,
            rows: [{ _id: 1, id: 1 }],
            page: 0,
            size: 2000,
            totalElements: 1,
            totalPages: 1,
          }),
        }),
    );
  }

  test('지도 탭 클릭 시 맵 컨테이너가 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page, 2, detailWithGeometry);

    await page.goto('/data/datasets/2');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 지도 탭 클릭
    await page.getByRole('tab', { name: '지도' }).click();
    await expect(page.getByRole('tab', { name: '지도' })).toHaveAttribute('data-state', 'active');

    // DatasetMapTab 내 맵 컨테이너 — height:500px 인 div가 렌더링된다
    const mapContainer = page.locator('div[style*="height: 500px"], div[style*="height:500px"]');
    await expect(mapContainer).toBeVisible();
  });
  // 회귀 가드(WD-340): 범위 밖 좌표(POINT(999 999))가 섞여 있어도 그 도형만 건너뛰고 지도 탭이 깨지지 않는다.
  // 수정 전에는 maplibre fitBounds 가 「Invalid LngLat latitude value」를 던져 상세 화면 전체가 오류 경계 화면이 됐다.
  test('지도 탭: 범위 밖 좌표 행이 섞여 있어도 화면이 깨지지 않고 나머지 도형으로 경계를 잡는다 (WD-340)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    let styleRequested = false;
    await page.route('https://tiles.openfreemap.org/styles/**', (route) => {
      styleRequested = true;
      void route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
      });
    });
    await setupMocks(page, 2, detailWithGeometry);
    // 나중에 등록한 라우트가 이긴다 — 정상 점 2개 + 범위 밖 점 1개
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/2/data',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            columns: detailWithGeometry.columns,
            rows: [
              { _id: 1, id: 1, geom: '{"type":"Point","coordinates":[126.97,37.56]}' },
              { _id: 2, id: 2, geom: '{"type":"Point","coordinates":[999,999]}' },
              { _id: 3, id: 3, geom: '{"type":"Point","coordinates":[129.07,35.18]}' },
            ],
            page: 0,
            size: 2000,
            totalElements: 3,
            totalPages: 1,
          }),
        }),
    );

    await page.goto('/data/datasets/2');
    await page.getByRole('tab', { name: '지도' }).click();
    await expect(page.locator('[data-map-style]').first()).toBeVisible();
    await expect.poll(() => styleRequested).toBe(true);
    // 스타일 로드 뒤 fitBounds 가 끝나 지도 중심이 data-map-center 로 노출될 때까지 기다린다(고정 대기 대신 신호)
    await expect(page.locator('[data-map-style]').first()).toHaveAttribute('data-map-center', FITTED);

    // 범위 밖 행 1건은 빠지고 2건만 그린다는 것을 표시 건수로 안내한다
    await expect(page.getByText(/데이터: 2건 표시/)).toContainText('위치를 그릴 수 없는 1건 제외');
    await expect(page.getByText('페이지를 불러오는 중 문제가 발생했습니다')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '지도' })).toHaveAttribute('data-state', 'active');
    expect(errors.filter((e) => e.includes('Invalid LngLat'))).toEqual([]);
  });

  // 회귀 가드(WD-341): GeometryCollection 행도 지도 탭의 그릴 수 있는 행으로 세고 오류 없이 그린다.
  // (초기 경계 계산에 포함되는지는 fit-to-data.test.ts 단위 테스트가 좌표까지 검증한다.)
  test('지도 탭: GeometryCollection 행도 표시 건수에 포함되고 화면이 깨지지 않는다 (WD-341)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let styleRequested = false;
    await page.route('https://tiles.openfreemap.org/styles/**', (route) => {
      styleRequested = true;
      void route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
      });
    });
    await setupMocks(page, 2, detailWithGeometry);
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/2/data',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            columns: detailWithGeometry.columns,
            rows: [
              { _id: 1, id: 1, geom: '{"type":"Point","coordinates":[126.97,37.56]}' },
              { _id: 2, id: 2, geom: '{"type":"Point","coordinates":[129.07,35.18]}' },
              {
                _id: 3,
                id: 3,
                geom: '{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[-43.2,-22.9]},{"type":"LineString","coordinates":[[-46.6,-23.5],[-43.2,-22.9]]}]}',
              },
            ],
            page: 0,
            size: 2000,
            totalElements: 3,
            totalPages: 1,
          }),
        }),
    );

    await page.goto('/data/datasets/2');
    await page.getByRole('tab', { name: '지도' }).click();
    await expect(page.locator('[data-map-style]').first()).toBeVisible();
    await expect.poll(() => styleRequested).toBe(true);
    await expect(page.locator('[data-map-style]').first()).toHaveAttribute('data-map-center', FITTED);

    await expect(page.getByText(/데이터: 3건 표시/)).toBeVisible();
    await expect(page.getByText('페이지를 불러오는 중 문제가 발생했습니다')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('모바일 폭: 긴 값의 도형 정보 팝업이 지도 밖으로 잘리지 않는다 (WD-338)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('https://tiles.openfreemap.org/styles/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
      }),
    );
    const detail = createDatasetDetail({
      id: 2,
      rowCount: 1,
      columns: [
        ...detailWithGeometry.columns,
        createColumn({ id: 3, columnName: 'place', displayName: '장소', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 2 }),
      ],
    });
    await setupMocks(page, 2, detail);
    const longPlace = '아주 긴 지점 이름 — 서울특별시 중구 세종대로 110 서울시청 본관 앞 광장 동쪽 출입구 옆 화단';
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/2/data',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            columns: detail.columns,
            rows: [
              {
                _id: 119,
                id: 119,
                place: longPlace,
                geom: '{"type":"Polygon","coordinates":[[[126.975,37.565],[126.98,37.565],[126.98,37.568],[126.975,37.568],[126.975,37.565]]]}',
              },
            ],
            page: 0,
            size: 2000,
            totalElements: 1,
            totalPages: 1,
          }),
        }),
    );

    await page.goto('/data/datasets/2');
    await page.getByRole('tab', { name: '지도' }).click();
    const mapBox = page.locator('[data-map-style]').first();
    await expect(mapBox).toBeVisible();
    await expect(page.getByText(/데이터: 1건 표시/)).toBeVisible();
    // 스타일 로드 뒤 fitBounds 로 도형이 지도 가운데를 채운다(data-map-center 가 노출되면 끝) — 가운데를 누르면 도형이 눌린다
    await expect(mapBox).toHaveAttribute('data-map-center', FITTED);
    const popup = page.locator('.maplibregl-popup');
    // 도형 레이어가 올라오기 전의 클릭은 도형을 못 누르므로, 팝업이 뜰 때까지 클릭을 되풀이한다(고정 대기 대신 조건 재시도)
    await expect(async () => {
      const box = (await mapBox.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(popup).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(popup).toContainText(longPlace);
    // 가운데로 옮기는 애니메이션(300ms)이 끝나 팝업이 지도 영역 안에 들어올 때까지 기다린다 — 조건 안에서는 던지지 않고 안/밖만 돌려준다
    await expect
      .poll(async () => {
        const box = (await mapBox.boundingBox())!;
        const p = await popup.boundingBox();
        return !!p && p.x >= box.x && p.x + p.width <= box.x + box.width + 0.5;
      })
      .toBe(true);
  });
});
