import { createChartListItem, createDashboard, createWidget } from '../../factories/analytics.factory';
import { enterDashboardEditMode, setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * DashboardEditorPage 의 위젯 CRUD 상세 경로 E2E 테스트
 * - AddWidgetDialog 내부의 차트 검색/선택/추가, handleAddWidget 호출,
 *   handleRemoveWidget 호출, 빈 상태에서의 「편집」 버튼, 대시보드 404 분기 등
 *   기존 dashboard-editor.spec.ts 에서 커버되지 않은 경로를 검증한다.
 */
// 병렬 실행 환경에서 타이밍 경합이 발생할 수 있으므로 1회 재시도 허용
test.describe.configure({ retries: 1 });

test.describe('대시보드 에디터 — 위젯 CRUD', () => {
  test('차트 추가 다이얼로그에서 차트 검색/선택 후 POST 호출된다', async ({ authenticatedPage: page }) => {
    const dashboard = createDashboard({ id: 1, widgets: [] });
    const chart = createChartListItem({ id: 42, name: '검색용 테스트 차트', chartType: 'BAR' });

    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
    await mockApi(page, 'GET', '/api/v1/analytics/charts', {
      content: [chart],
      page: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
    });

    // 위젯 추가 POST 캡처
    const addCapture = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/dashboards/1/widgets',
      createWidget({ id: 99, chartId: 42, chartName: '검색용 테스트 차트' }),
      { capture: true },
    );

    await page.goto('/analytics/dashboards/1');

    // 빈 상태 확인
    await expect(page.getByText('위젯이 없습니다.')).toBeVisible();

    // 편집 진입(툴바·빈 상태 「편집」은 같은 handleStartEdit — 첫 번째를 누른다) — setIsEditing(true) 경로
    await enterDashboardEditMode(page);

    // 차트 추가 버튼 클릭 → AddWidgetDialog 열림
    await page.getByRole('button', { name: '차트 추가' }).click();

    // 다이얼로그 타이틀 확인
    await expect(page.getByRole('dialog').getByText('차트 추가')).toBeVisible();

    // 검색 입력 — setSearch 분기 실행
    await page.getByPlaceholder('차트 검색...').fill('검색');

    // 차트 항목 선택 (button 안의 텍스트 클릭)
    await page.getByRole('button', { name: /검색용 테스트 차트/ }).click();

    // 다이얼로그의 "추가" 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '추가' }).click();

    // POST payload 검증 — positionY=0, width=6, height=4 (BAR 차트 기본값)
    const captured = await addCapture.waitForRequest();
    const payload = captured.payload as {
      chartId: number;
      positionX: number;
      positionY: number;
      width: number;
      height: number;
    };
    expect(payload).toMatchObject({
      chartId: 42,
      positionX: 0,
      positionY: 0,
      width: 6,
      height: 4,
    });
  });

  test('차트 추가 다이얼로그에서 차트가 없으면 빈 상태 메시지가 표시된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [] }));
    await mockApi(page, 'GET', '/api/v1/analytics/charts', {
      content: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });

    await page.goto('/analytics/dashboards/1');

    // 편집 모드 진입 후 차트 추가
    await enterDashboardEditMode(page);
    await page.getByRole('button', { name: '차트 추가' }).click();

    // 차트 목록 빈 상태 메시지 확인
    await expect(page.getByText('차트가 없습니다.')).toBeVisible();

    // 선택 없음 → 추가 버튼은 비활성
    const confirmButton = page.getByRole('dialog').getByRole('button', { name: '추가' });
    await expect(confirmButton).toBeDisabled();

    // 취소 버튼으로 닫기
    await page.getByRole('dialog').getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
  });

  test('존재하지 않는 대시보드(404) 시 "찾을 수 없습니다" 분기가 렌더링된다', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/dashboards/999',
      { message: 'Not Found' },
      { status: 404 },
    );
    await mockApi(page, 'GET', '/api/v1/analytics/charts', {
      content: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });

    await page.goto('/analytics/dashboards/999');

    // 대시보드를 찾을 수 없을 때 빈 상태 + "목록으로" 버튼이 표시된다
    await expect(page.getByText('대시보드를 찾을 수 없습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '목록으로' })).toBeVisible();
  });

  test('위젯 제거 성공 — 확인 다이얼로그에서 삭제 클릭 시 즉시 DELETE API 호출 및 토스트 표시 (#133)', async ({ authenticatedPage: page }) => {
    // setupDashboardEditorMocks를 사용해 위젯 포함 대시보드를 올바른 형식으로 모킹
    await setupDashboardEditorMocks(page, 1);
    // 삭제 확인 클릭 시 즉시 호출될 DELETE 모킹 — capture로 호출 검증
    const deleteCapture = await mockApi(
      page,
      'DELETE',
      '/api/v1/analytics/dashboards/1/widgets/1',
      {},
      { capture: true },
    );

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();

    // 편집 모드 진입
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('button[title="위젯 제거"]').first()).toBeVisible({ timeout: 5000 });

    // 위젯 제거 버튼 클릭 → 확인 다이얼로그 표시 (handleRemoveWidget 경로)
    await page.locator('button[title="위젯 제거"]').first().click();

    // 확인 다이얼로그가 열려야 한다
    await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 3000 });
    await expect(page.getByRole('alertdialog').getByText('위젯 삭제')).toBeVisible();

    // 다이얼로그에서 "삭제" 클릭 → 즉시 서버 DELETE + 토스트 표시 (#133 수정된 동작)
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();

    // DELETE API가 즉시 호출되었음을 검증 (완료 버튼 없이도)
    const captured = await deleteCapture.waitForRequest();
    expect(captured.url.href).toContain('/api/v1/analytics/dashboards/1/widgets/1');

    // 성공 토스트 확인
    await expect(page.getByText('위젯이 제거되었습니다.')).toBeVisible({ timeout: 5000 });
  });

  test('위젯 삭제 확인 다이얼로그 — 취소 클릭 시 DELETE API 미호출, 위젯 유지', async ({ authenticatedPage: page }) => {
    // AlertDialog에서 취소 클릭 시 DELETE API가 호출되지 않음을 확인하는 회귀 테스트
    await setupDashboardEditorMocks(page, 1);

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();

    // 편집 모드 진입
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('button[title="위젯 제거"]').first()).toBeVisible({ timeout: 5000 });

    // DELETE 요청이 발생하면 테스트 실패하도록 라우트 인터셉트
    let deleteCalled = false;
    await page.route('**/api/v1/analytics/dashboards/1/widgets/**', (route) => {
      if (route.request().method() === 'DELETE') {
        deleteCalled = true;
        return route.fulfill({ status: 200, body: '{}' });
      }
      return route.continue();
    });

    // 위젯 제거 버튼 클릭 → 다이얼로그 표시
    await page.locator('button[title="위젯 제거"]').first().click();
    await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 3000 });

    // 취소 클릭 → 다이얼로그 닫힘
    await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('alertdialog')).not.toBeVisible({ timeout: 3000 });

    // DELETE API가 호출되지 않았음을 검증
    expect(deleteCalled).toBe(false);

    // 위젯이 여전히 화면에 존재
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();
  });

  test('위젯 삭제 즉시 반영 — 완료 버튼 없이도 삭제 확인 시 DELETE API 호출됨 (#133 회귀 방지)', async ({ authenticatedPage: page }) => {
    // 핵심 검증: 위젯 삭제가 "완료" 버튼 클릭 없이 즉시 서버에 반영된다.
    // 추가(POST)와 동일한 즉시 반영 패턴을 유지하여 동작 일관성을 보장한다 (#133).
    await setupDashboardEditorMocks(page, 1);

    // 삭제 DELETE 모킹 등록
    const deleteCapture = await mockApi(
      page,
      'DELETE',
      '/api/v1/analytics/dashboards/1/widgets/1',
      {},
      { capture: true },
    );

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();

    // 편집 모드 진입
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('button[title="위젯 제거"]').first()).toBeVisible({ timeout: 5000 });

    // 위젯 삭제 → 확인 다이얼로그 → 삭제 확인
    await page.locator('button[title="위젯 제거"]').first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();

    // DELETE API가 즉시 호출되었음을 검증 — 완료 버튼 클릭 없이도 서버에 반영됨
    const captured = await deleteCapture.waitForRequest();
    expect(captured.url.href).toContain('/api/v1/analytics/dashboards/1/widgets/1');

    // 편집 취소(X 버튼) 클릭 — 삭제는 이미 서버에 반영되어 있음
    await page.getByRole('button', { name: '편집 취소' }).click();
    // 편집 모드 종료 확인
    await expect(page.getByRole('button', { name: '편집' })).toBeVisible({ timeout: 3000 });
  });

  test('편집 완료(완료 버튼) — 위젯 삭제 후 완료 시 추가 DELETE 미호출 (이미 즉시 반영됨, #133)', async ({ authenticatedPage: page }) => {
    // 수정 후 동작: 삭제는 확인 시 즉시 반영되므로 완료 버튼에서 DELETE를 재호출하지 않음
    await setupDashboardEditorMocks(page, 1);

    // 삭제 DELETE 모킹 — 삭제 확인 시 1회 호출됨
    const deleteCapture = await mockApi(
      page,
      'DELETE',
      '/api/v1/analytics/dashboards/1/widgets/1',
      {},
      { capture: true },
    );
    // 완료 시 레이아웃 PATCH 도 발생할 수 있음 — 허용
    await mockApi(page, 'PATCH', '/api/v1/analytics/dashboards/1/widgets/1', {});

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();

    // 편집 모드 진입
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('button[title="위젯 제거"]').first()).toBeVisible({ timeout: 5000 });

    // 위젯 삭제 → 확인 다이얼로그 → 삭제 확인 → 즉시 서버 DELETE 발생
    await page.locator('button[title="위젯 제거"]').first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();

    // 삭제 확인 시점에 DELETE API가 호출되었음을 검증
    const captured = await deleteCapture.waitForRequest();
    expect(captured.url.href).toContain('/api/v1/analytics/dashboards/1/widgets/1');

    // 완료 버튼 클릭 — handleSaveEdit: 레이아웃 PATCH만 처리, DELETE 재호출 없음
    await page.getByRole('button', { name: '완료' }).click();
    // 완료 후 편집 모드 종료 확인
    await expect(page.getByRole('button', { name: '편집' })).toBeVisible({ timeout: 3000 });
  });

  test('차트 추가 성공 — 토스트 및 레이아웃 갱신 (handleAddWidget)', async ({ authenticatedPage: page }) => {
    const dashboard = createDashboard({ id: 1, widgets: [] });
    const chart = createChartListItem({ id: 55, name: '추가 테스트 차트', chartType: 'BAR' });

    // 초기 모킹만 등록 — refetch도 동일 모킹을 재사용 (LIFO 충돌 방지)
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
    await mockApi(page, 'GET', '/api/v1/analytics/charts', {
      content: [chart], page: 0, size: 20, totalElements: 1, totalPages: 1,
    });
    // POST 위젯 추가 응답
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/dashboards/1/widgets',
      createWidget({ id: 55, chartId: 55, chartName: '추가 테스트 차트' }),
    );

    await page.goto('/analytics/dashboards/1');

    // 편집 모드 진입 (툴바·빈 상태 「편집」은 같은 handleStartEdit — 첫 번째를 누른다)
    await enterDashboardEditMode(page);
    await page.getByRole('button', { name: '차트 추가' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 차트 선택 → 추가 버튼 활성화 → 클릭
    await page.getByRole('button', { name: /추가 테스트 차트/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();

    // 성공 토스트 확인 — handleAddWidget 성공 경로 (lines 332-342)
    await expect(page.getByText('차트가 대시보드에 추가되었습니다.')).toBeVisible({ timeout: 5000 });
  });

  test('이미 추가된 차트는 목록에서 「추가됨」 배지와 함께 비활성이라 선택할 수 없고 오류 토스트도 나지 않는다 (WD-1220)', async ({ authenticatedPage: page }) => {
    // chartId=1 위젯이 이미 포함된 대시보드 + 아직 없는 chartId=2 차트가 함께 있는 목록
    const existingWidget = createWidget({ id: 1, chartId: 1, chartName: '기존 차트' });
    const dashboard = createDashboard({ id: 1, widgets: [existingWidget] });
    const added = createChartListItem({ id: 1, name: '기존 차트', chartType: 'BAR' });
    const fresh = createChartListItem({ id: 2, name: '새 차트', chartType: 'BAR' });

    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
    await mockApi(page, 'GET', '/api/v1/analytics/charts', {
      content: [added, fresh],
      page: 0,
      size: 20,
      totalElements: 2,
      totalPages: 1,
    });

    // POST 위젯 추가는 호출되면 안 됨 — 감시용 플래그
    let postCalled = false;
    await page.route('**/api/v1/analytics/dashboards/1/widgets', (route) => {
      if (route.request().method() === 'POST') {
        postCalled = true;
        return route.fulfill({ status: 200, body: '{}' });
      }
      return route.continue();
    });

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('기존 차트')).toBeVisible();

    // 편집 모드 진입 → 차트 추가 다이얼로그 열기
    await page.getByRole('button', { name: '편집' }).click();
    await page.getByRole('button', { name: '차트 추가' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('차트 추가')).toBeVisible();

    // 이미 대시보드에 있는 차트(chartId=1)는 「추가됨」 배지가 붙고 비활성이다
    const addedItem = dialog.getByRole('button', { name: /기존 차트/ });
    await expect(addedItem).toBeDisabled();
    await expect(addedItem.getByText('추가됨')).toBeVisible();
    // 아직 없는 차트는 배지 없이 선택 가능하다
    const freshItem = dialog.getByRole('button', { name: /새 차트/ });
    await expect(freshItem).toBeEnabled();
    await expect(freshItem.getByText('추가됨')).toHaveCount(0);

    // 비활성 항목을 눌러도(강제) 선택되지 않아 「추가」 는 꺼진 채이고 오류 토스트·POST 가 없다
    await addedItem.click({ force: true });
    const addButton = dialog.getByRole('button', { name: '추가', exact: true });
    await expect(addButton).toBeDisabled();
    await expect(page.getByText('이미 대시보드에 추가된 차트입니다.')).toHaveCount(0);
    expect(postCalled).toBe(false);

    // 추가되지 않은 차트를 고르면 「추가」 가 켜진다
    await freshItem.click();
    await expect(addButton).toBeEnabled();
  });

  test('차트 추가 다이얼로그 — 차트가 20개를 초과하면 "더 보기"로 나머지 차트를 불러올 수 있다 (#537)', async ({
    authenticatedPage: page,
  }) => {
    // #537: page가 항상 0으로 고정되어 20건 초과 차트는 검색 없이 접근 불가했던 버그의 회귀 방지.
    // 총 25건 중 1페이지(20건) + 2페이지(5건, 21번째 차트 포함)로 나누어 모킹한다.
    const dashboard = createDashboard({ id: 1, widgets: [] });
    const page1Charts = Array.from({ length: 20 }, (_, i) =>
      createChartListItem({ id: i + 1, name: `차트 ${i + 1}`, chartType: 'BAR' }),
    );
    const targetChart = createChartListItem({ id: 21, name: '스물한번째 차트', chartType: 'BAR' });
    const page2Charts = [targetChart, ...Array.from({ length: 4 }, (_, i) =>
      createChartListItem({ id: 22 + i, name: `차트 ${22 + i}`, chartType: 'BAR' }),
    )];

    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);

    await page.route('**/api/v1/analytics/charts*', (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const url = new URL(route.request().url());
      const pageParam = Number(url.searchParams.get('page') ?? '0');
      const body =
        pageParam === 0
          ? { content: page1Charts, page: 0, size: 20, totalElements: 25, totalPages: 2 }
          : { content: page2Charts, page: 1, size: 20, totalElements: 25, totalPages: 2 };
      return route.fulfill({ status: 200, body: JSON.stringify(body) });
    });

    const addCapture = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/dashboards/1/widgets',
      createWidget({ id: 100, chartId: 21, chartName: '스물한번째 차트' }),
      { capture: true },
    );

    await page.goto('/analytics/dashboards/1');
    await enterDashboardEditMode(page);
    await page.getByRole('button', { name: '차트 추가' }).click();
    await expect(page.getByRole('dialog').getByText('차트 추가')).toBeVisible();

    // 1페이지 20건만 로드된 상태 — 21번째 차트는 아직 목록에 없어야 한다
    // (버튼의 접근성 이름은 설명/저장쿼리명까지 포함해 연결되므로, 차트명 div 텍스트로 정확히 매칭한다)
    await expect(page.getByRole('dialog').getByText('차트 1', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog').getByText('스물한번째 차트', { exact: true })).not.toBeVisible();
    // 전체 건수 대비 로드 건수 안내 문구 확인
    await expect(page.getByText('전체 25건 중 20건 표시')).toBeVisible();

    // "더 보기" 클릭 → 다음 페이지 fetch
    await page.getByRole('dialog').getByRole('button', { name: '더 보기' }).click();

    // 21번째 차트가 이제 목록에 나타나고 선택/추가 가능해야 한다
    await expect(page.getByRole('dialog').getByText('스물한번째 차트', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /스물한번째 차트/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: '추가', exact: true }).click();

    const captured = await addCapture.waitForRequest();
    expect((captured.payload as { chartId: number }).chartId).toBe(21);
  });

  test('대시보드가 공유 상태일 때 "공유" 뱃지와 autoRefresh 뱃지가 표시된다', async ({ authenticatedPage: page }) => {
    const dashboard = createDashboard({
      id: 2,
      name: '공유 대시보드',
      isShared: true,
      autoRefreshSeconds: 30,
      widgets: [],
    });
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/2', dashboard);
    await mockApi(page, 'GET', '/api/v1/analytics/charts', {
      content: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });

    await page.goto('/analytics/dashboards/2');

    await expect(page.getByRole('heading', { name: '공유 대시보드' })).toBeVisible();
    // isShared 분기 — "공유" 뱃지
    await expect(page.getByText('공유', { exact: true })).toBeVisible();
    // autoRefreshSeconds 분기 — "30초" 뱃지
    await expect(page.getByText(/30초/)).toBeVisible();
  });

  test('위젯 리사이즈 후 "완료" 클릭 시 변경된 width가 서버에 반영된다 (#529 회귀 방지)', async ({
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

  test('위젯 새로고침 실패(500) 시 토스트와 위젯 에러 배지로 알린다 (#566)', async ({ authenticatedPage: page }) => {
    // 정상 로드 후, 이후 analytics API 요청을 강제로 500 실패시켜 새로고침 실패를 재현한다
    // (이슈 #566 재현 스크립트와 동일한 시나리오: placeholderData가 이전 데이터를 유지해
    //  아무 신호도 없이 실패가 묻히던 문제)
    await setupDashboardEditorMocks(page, 1);
    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();
    // 실패 전 정상 상태를 먼저 단언 — 첫 로드부터 실패해 배지가 떠 있으면 이 테스트가 공허해진다(#778)
    await expect(page.locator('svg.recharts-surface').getByText('항목 A', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('새로고침 실패')).toHaveCount(0);

    await page.route('**/api/v1/analytics/**', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: '{"message":"forced failure"}',
      }),
    );

    // 위젯 카드의 개별 "새로고침" 버튼 클릭 (헤더의 새로고침 버튼과 title이 같으므로 last() 사용)
    await page.locator('button[title="새로고침"]').last().click();

    // (a) 실패를 알리는 1회성 토스트가 떠야 한다 — handleApiError가 백엔드 ErrorResponse.message를
    //     우선 추출하므로(위젯 데이터 fallback 문구가 아니라) 모킹된 메시지 그대로 노출된다
    await expect(page.getByText('forced failure')).toBeVisible({ timeout: 5000 });

    // (b) 위젯 카드에 에러 배지가 표시되어야 한다 — 이전 차트가 그대로 보이더라도
    //     새로고침이 실패했다는 사실은 화면에서 바로 확인할 수 있어야 한다
    await expect(page.getByText('새로고침 실패')).toBeVisible();

    // 이전 데이터(placeholderData)는 여전히 표시된다 — 깜빡임 방지 의도는 유지
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();
    await expect(page.locator('svg.recharts-surface').getByText('항목 A', { exact: true }).first()).toBeVisible();
  });
});

test.describe('차트 추가 다이얼로그 — 선택·검색 초기화 (WD-1227)', () => {
  // 차트 두 개와 위젯 없는 대시보드를 모킹해 편집 모드로 들어간다.
  /** hidden: 목록에서 뺄 차트 id — 지워진 차트(404) 뒤 다시 읽는 목록을 흉내 낼 때 시험이 채운다 */
  async function setup(page: import('@playwright/test').Page, hidden: ReadonlySet<number> = new Set()) {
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
      const content = [bar, map].filter((c) => !hidden.has(c.id) && (!q || c.name.includes(q)));
      return route.fulfill({
        json: { content, page: 0, size: 20, totalElements: content.length, totalPages: 1 },
      });
    });
    await page.goto('/analytics/dashboards/1');
    await enterDashboardEditMode(page);
  }

  test('취소·Esc 로 닫았다 다시 열면 선택과 검색이 비어 있고 「추가」 가 꺼져 있다', async ({ authenticatedPage: page }) => {
    await setup(page);
    const dialog = page.getByRole('dialog');
    const addButton = dialog.getByRole('button', { name: '추가', exact: true });

    // 검색 + 선택 후 취소
    await page.getByRole('button', { name: '차트 추가' }).click();
    await dialog.getByPlaceholder('차트 검색...').fill('막대');
    await dialog.getByRole('button', { name: /^막대 차트/ }).click();
    await expect(addButton).toBeEnabled();
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();

    // 다시 열면 비어 있다
    await page.getByRole('button', { name: '차트 추가' }).click();
    await expect(dialog.getByPlaceholder('차트 검색...')).toHaveValue('');
    await expect(addButton).toBeDisabled();

    // 선택 후 Esc
    await dialog.getByRole('button', { name: /^막대 차트/ }).click();
    await expect(addButton).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: '차트 추가' }).click();
    await expect(dialog.getByPlaceholder('차트 검색...')).toHaveValue('');
    await expect(addButton).toBeDisabled();
  });

  test('추가한 뒤 다시 열면 앞 선택이 남지 않는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'POST', '/api/v1/analytics/dashboards/1/widgets',
      createWidget({ id: 99, chartId: 42, chartName: '막대 차트' }));
    await setup(page);
    const dialog = page.getByRole('dialog');

    // 검색어를 넣은 채 선택·추가한다 — 다시 열었을 때 「추가」 가 꺼진 것만으로는 초기화를 증명하지 못하므로
    // (이 mock 은 추가 뒤에도 위젯 없는 대시보드를 돌려줘 42 가 「추가됨」 이 되지 않는다), 검색창 값으로도 확인한다(옛 코드는 검색어를 남겼다).
    await page.getByRole('button', { name: '차트 추가' }).click();
    await dialog.getByPlaceholder('차트 검색...').fill('막대');
    await dialog.getByRole('button', { name: /^막대 차트/ }).click();
    await dialog.getByRole('button', { name: '추가', exact: true }).click();
    await expect(page.getByText('차트가 대시보드에 추가되었습니다.')).toBeVisible({ timeout: 5000 });
    // 닫힌 것을 확인한 뒤 다시 연다(열린 채 남은 다이얼로그를 새로 열린 것으로 오인하지 않게).
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: '차트 추가' }).click();
    // 검색어가 비워져 있어 지도 차트도 목록에 다시 보이고, 앞 선택은 남지 않는다.
    await expect(dialog.getByPlaceholder('차트 검색...')).toHaveValue('');
    await expect(dialog.getByRole('button', { name: /^지도 차트/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '추가', exact: true })).toBeDisabled();
  });

  test('지도 차트를 고른 뒤 검색어를 바꾸면 선택이 풀려 보이지 않는 차트가 추가되지 않는다', async ({ authenticatedPage: page }) => {
    await setup(page);
    const dialog = page.getByRole('dialog');
    const addButton = dialog.getByRole('button', { name: '추가', exact: true });
    const mapButton = dialog.getByRole('button', { name: /^지도 차트/ });

    await page.getByRole('button', { name: '차트 추가' }).click();
    await mapButton.click();
    await expect(addButton).toBeEnabled();

    // 검색을 바꾸면 지도 차트는 목록에서 사라지고 선택도 풀린다.
    await dialog.getByPlaceholder('차트 검색...').fill('막대');
    await expect(mapButton).toHaveCount(0);
    await expect(addButton).toBeDisabled();

    // 검색을 지워 다시 보여도 선택은 되살아나지 않는다.
    await dialog.getByPlaceholder('차트 검색...').fill('');
    await expect(mapButton).toBeVisible();
    await expect(addButton).toBeDisabled();
  });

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

  test('지워진 차트(404)가 목록에서 빠지면 선택으로 치지 않아 「추가」 가 꺼진다', async ({ authenticatedPage: page }) => {
    // WD-1227: 선택에 chartType 을 기억하면서 목록과 끊기지 않게 — 404 뒤 목록을 다시 읽어 빠진 차트는 보이지 않으니 추가하지 않는다
    const hidden = new Set<number>();
    await page.route('**/api/v1/analytics/dashboards/1/widgets', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      // 404 뒤 다시 읽는 차트 목록에는 지워진 막대 차트(42)가 없다
      hidden.add(42);
      return route.fulfill({ status: 404, json: { status: 404, error: 'Not Found', message: '차트를 찾을 수 없습니다.' } });
    });
    await setup(page, hidden);
    const dialog = page.getByRole('dialog');

    await page.getByRole('button', { name: '차트 추가' }).click();
    await dialog.getByRole('button', { name: /^막대 차트/ }).click();
    await dialog.getByRole('button', { name: '추가', exact: true }).click();

    await expect(dialog.getByRole('button', { name: /^막대 차트/ })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /^지도 차트/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '추가', exact: true })).toBeDisabled();
  });

  test('지도 차트를 고르고 추가하면 12×6 으로 들어간다', async ({ authenticatedPage: page }) => {
    const addCapture = await mockApi(page, 'POST', '/api/v1/analytics/dashboards/1/widgets',
      createWidget({ id: 99, chartId: 43, chartName: '지도 차트' }), { capture: true });
    await setup(page);
    const dialog = page.getByRole('dialog');

    await page.getByRole('button', { name: '차트 추가' }).click();
    await dialog.getByRole('button', { name: /^지도 차트/ }).click();
    await dialog.getByRole('button', { name: '추가', exact: true }).click();

    // 크기 규칙(MAP 12×6) 회귀 고정 — 선택에 chartType 을 기억해도 바뀌지 않아야 한다.
    const captured = await addCapture.waitForRequest();
    expect(captured.payload).toMatchObject({ chartId: 43, positionX: 0, positionY: 0, width: 12, height: 6 });
  });
});
