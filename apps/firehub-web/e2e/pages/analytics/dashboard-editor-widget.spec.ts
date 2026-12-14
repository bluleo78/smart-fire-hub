import { createChartListItem, createDashboard } from '../../factories/analytics.factory';
import { enterDashboardEditMode, setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * DashboardEditorPage 의 위젯 편집 중 브라우저에서만 재는 것만 남긴 E2E (WD-1437)
 * - 위젯 CRUD·차트 추가 대화상자·삭제 확인·공유 배지·새로고침 실패는 vitest(DashboardEditorPage.test.tsx · dashboardAddWidget.test.tsx)로 옮겼다.
 * - 남긴 것: 마우스로 끌어 크기를 줄이는 리사이즈(@input), 「검색 초기화」 뒤 초점(@input).
 */
// 병렬 실행 환경에서 타이밍 경합이 발생할 수 있으므로 1회 재시도 허용
test.describe.configure({ retries: 1 });

test.describe('대시보드 에디터 — 위젯 리사이즈', () => {
  test('위젯 리사이즈 후 "완료" 클릭 시 변경된 width가 서버에 반영된다 (#529 회귀 방지)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // #529: react-grid-layout의 ResponsiveGridLayout이 내부적으로 활성화한 브레이크포인트가
    // 편집 영역의 실제 컨테이너 폭 때문에 "lg"가 아닌 "md"가 되어, 리사이즈로 갱신된 값이
    // allLayouts.md 에만 반영되고 handleSaveEdit이 읽는 allLayouts.lg 는 그대로 남는 버그가 있었다.
    // GridArea가 항상 단일 "lg" 브레이크포인트만 사용하도록 고정한 수정이 회귀하지 않는지 검증한다.
    await setupDashboardEditorMocks(page, 1);

    const putCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/analytics/dashboards/1/widgets/1',
      {},
      { capture: true },
    );

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();

    // 편집 모드 진입
    await page.getByRole('button', { name: '편집' }).click();

    // 리사이즈 대상 위젯 셀(.react-grid-item) — 드래그 중 생기는 placeholder 셀과 구분하려고 차트명으로 좁힌다
    const gridItem = page.locator('.react-grid-item', { hasText: '테스트 차트' });
    // 리사이즈 핸들(우측 하단)을 드래그하여 위젯 폭을 줄인다
    const handle = gridItem.locator('.react-resizable-handle-se');
    await expect(handle).toBeVisible({ timeout: 5000 });
    // hover는 요소가 안정(연속 프레임에서 위치 불변)될 때까지 기다린다 — 편집 모드 진입 직후
    // 컨테이너 폭 측정(useContainerWidth)으로 그리드가 다시 그려지며 핸들이 이동하는 도중에
    // 좌표를 읽으면 mouse.down이 핸들을 빗나가 리사이즈 자체가 시작되지 않는다(WD-468).
    await handle.hover();
    const box = await handle.boundingBox();
    const itemBox = await gridItem.boundingBox();
    if (!box || !itemBox) throw new Error('리사이즈 핸들/위젯의 bounding box를 가져오지 못했습니다.');
    const initialWidth = itemBox.width;
    // 위젯 셀의 현재 렌더 폭 — 아래 두 관찰 지점에서 함께 쓴다
    const renderedWidth = async () => (await gridItem.boundingBox())?.width ?? initialWidth;
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    // 여러 지점을 거쳐 점진적으로 이동해야 react-resizable이 드래그로 인식한다.
    for (let offset = 30; offset <= 300; offset += 30) {
      await page.mouse.move(startX - offset, startY, { steps: 3 });
    }
    // 마우스를 놓기 전에 위젯 셀의 실제 렌더 폭이 줄어든 것을 확인한다.
    // react-grid-layout의 onResizeStop은 마지막으로 렌더된 레이아웃(layoutRef)으로 최종 레이아웃을 확정하는데,
    // 부하 시 mousemove로 예약된 리렌더가 끝나기 전에 mouseup이 처리되면 원래 폭(6)으로 확정되어
    // onLayoutChange가 호출되지 않는다. 고정 대기 대신 렌더 결과를 관찰해 결정적으로 만든다(WD-468).
    await expect.poll(renderedWidth).toBeLessThan(initialWidth - 100);
    await page.mouse.up();

    // 리사이즈 종료(resizing 클래스 해제) 후에도 줄어든 폭이 유지되는지 확인 — onLayoutChange로 확정된 상태
    await expect(gridItem).not.toHaveClass(/\bresizing\b/);
    await expect.poll(renderedWidth).toBeLessThan(initialWidth - 50);

    // "완료" 클릭 → handleSaveEdit이 서버에 PUT 요청
    await page.getByRole('button', { name: '완료' }).click();

    // 서버로 전송된 payload의 width가 원본(6)과 달라야 한다 — 리사이즈가 실제로 반영됨
    const captured = await putCapture.waitForRequest();
    const payload = captured.payload as { width: number; height: number };
    expect(payload.width).not.toBe(6);
    expect(payload.width).toBeLessThan(6);
  });
});

test.describe('차트 추가 다이얼로그 — 검색 초기화 초점 (WD-1227·WD-1521)', () => {
  // 차트 두 개와 위젯 없는 대시보드를 모킹해 편집 모드로 들어간다.
  async function setup(page: import('@playwright/test').Page) {
    const dashboard = createDashboard({ id: 1, widgets: [] });
    const bar = createChartListItem({ id: 42, name: '막대 차트', chartType: 'BAR' });
    const map = createChartListItem({ id: 43, name: '지도 차트', chartType: 'MAP' });
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
    // 검색어(search 쿼리)가 있으면 이름에 그 글자가 든 차트만, 없으면 둘 다 돌려준다 — 서버 검색을 흉내 낸다.
    await page.route('**/api/v1/analytics/charts**', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/api/v1/analytics/charts' || route.request().method() !== 'GET') {
        return route.fallback();
      }
      const q = url.searchParams.get('search');
      const content = [bar, map].filter((c) => !q || c.name.includes(q));
      return route.fulfill({
        json: { content, page: 0, size: 20, totalElements: content.length, totalPages: 1 },
      });
    });
    await page.goto('/analytics/dashboards/1');
    await enterDashboardEditMode(page);
  }

  // @input: 「검색 초기화」 뒤 초점이 검색 입력으로 되돌아오는지(WD-985) — 버튼이 사라지는 순간의 초점은 실제 브라우저에서만 재는다
  test('검색 0건이면 검색어 인용 안내와 「검색 초기화」 가 뜨고 초기화하면 목록이 돌아온다 (WD-1521)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setup(page);
    const dialog = page.getByRole('dialog');

    await page.getByRole('button', { name: '차트 추가' }).click();
    await expect(dialog.getByRole('button', { name: /^막대 차트/ })).toBeVisible();

    // 검색어가 걸려 0건 — 차트가 아예 없는 것으로 오인하지 않도록 검색어 인용 안내와 초기화 버튼이 나온다
    await dialog.getByPlaceholder('차트 검색...').fill('없는차트');
    await expect(dialog.getByText(`'없는차트'에 대한 결과가 없습니다.`)).toBeVisible();
    await expect(dialog.getByRole('button', { name: '검색 초기화' })).toBeVisible();
    await expect(dialog.getByText('차트가 없습니다.')).toHaveCount(0);

    // 초기화 → 목록이 돌아오고 검색창이 비워지며 초점도 검색 입력으로 돌아간다(WD-985)
    await dialog.getByRole('button', { name: '검색 초기화' }).click();
    await expect(dialog.getByRole('button', { name: /^막대 차트/ })).toBeVisible();
    await expect(dialog.getByPlaceholder('차트 검색...')).toHaveValue('');
    await expect(dialog.getByPlaceholder('차트 검색...')).toBeFocused();
  });

  // @input: 검색 0건 → 「검색 초기화」 → 검색어 없는 0건으로 되돌아오는지 초점과 함께 본다 — hasSearch 분기의 양쪽 끝이 한 흐름에서 오간다
  test('검색어 없는 0건은 여전히 「차트가 없습니다.」 로 안내한다 (WD-1521)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [] }));
    // 검색어와 무관하게 항상 0건인 서버 — 검색어 없는 0건 분기를 검색 유무로 마음껏 오갈 수 있게 한다
    await mockApi(page, 'GET', '/api/v1/analytics/charts', {
      content: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
    await page.goto('/analytics/dashboards/1');
    await enterDashboardEditMode(page);
    await page.getByRole('button', { name: '차트 추가' }).click();

    const dialog = page.getByRole('dialog');
    const search = dialog.getByPlaceholder('차트 검색...');
    // 검색어 없는 0건 — 「차트가 없습니다.」 와 늘 마운트된 status 문구가 그대로 나온다(WD-1266)
    await expect(dialog.getByText('차트가 없습니다.')).toBeVisible();
    await expect(dialog.getByRole('status').filter({ hasText: '표시할 차트가 0건입니다.' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '검색 초기화' })).toHaveCount(0);

    // 검색으로 0건이 되었다가 초기화하면 → 검색어 없는 0건 문구가 되살아나고 초점은 검색 입력에 남는다(WD-985)
    await search.fill('없는차트');
    await dialog.getByRole('button', { name: '검색 초기화' }).click();
    await expect(search).toBeFocused();
    await expect(dialog.getByText('차트가 없습니다.')).toBeVisible();
    await expect(dialog.getByRole('status').filter({ hasText: '표시할 차트가 0건입니다.' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '검색 초기화' })).toHaveCount(0);
  });
});
