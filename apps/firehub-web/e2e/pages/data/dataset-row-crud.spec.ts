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
 * 데이터셋 상세 — 행 CRUD (Add/Edit Row) E2E 테스트
 *
 * 입력 → payload 변환·유효성·BOOLEAN·GEOMETRY·PK·숫자 한도는 vitest 로 옮겼다(WD-1436 — src/pages/data/components/RowDialogs.test.tsx).
 * 여기에는 브라우저가 필요한 것만 남긴다: 대화상자 스크롤 전파(@layout), 키보드로 수정 창 열고 닫기·초점 복귀·툴팁(@input),
 * 표 폭·체크박스 열 가림(@layout), 날짜 칸을 지나가기만 해도 값이 바뀌지 않는지(@input).
 */
test.describe('데이터셋 상세 — 행 추가/편집', () => {
  const datasetDetail = createDatasetDetail({
    id: 1,
    rowCount: 2,
    columns: [
      createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
      createColumn({
        id: 2,
        columnName: 'name',
        displayName: '이름',
        dataType: 'TEXT',
        isPrimaryKey: false,
        isNullable: false,
        columnOrder: 1,
      }),
      createColumn({
        id: 3,
        columnName: 'amount',
        displayName: '금액',
        dataType: 'INTEGER',
        isPrimaryKey: false,
        isNullable: true,
        columnOrder: 2,
      }),
      // (#674) nullable DECIMAL 컬럼 — 빈 값 저장 시 NULL 대신 0으로 저장되는 회귀 검증용
      createColumn({
        id: 4,
        columnName: 'price',
        displayName: '가격',
        dataType: 'DECIMAL',
        isPrimaryKey: false,
        isNullable: true,
        columnOrder: 3,
      }),
    ],
  });

  async function setupMocks(page: import('@playwright/test').Page) {
    await mockApi(page, 'GET', '/api/v1/datasets/1', datasetDetail);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);

    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1/data',
      (route) => {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            columns: datasetDetail.columns,
            rows: [
              { id: 1, name: 'Alice', amount: 10, price: 12.5 },
              { id: 2, name: 'Bob', amount: 20, price: 20.75 },
            ],
            page: 0,
            size: 50,
            totalElements: 2,
            totalPages: 1,
          }),
        });
      },
    );
  }

  // 행 추가 창의 스크롤 영역은 overscroll-contain 이어야 한다 — 없으면 창 끝까지 스크롤했을 때 뒤 페이지로 스크롤이 전파된다(scroll chaining).
  // 계산된 CSS 는 happy-dom 에서 잴 수 없어 E2E 에 남긴다(앱 전체에서 이 속성 사용처가 0건이었다).
  test('행 추가 창 스크롤 영역은 overscroll-contain 이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupMocks(page);
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: /행 추가/ }).first().click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: '행 추가' })).toBeVisible();

    const overscroll = await page.getByRole('dialog').evaluate((el) => getComputedStyle(el).overscrollBehaviorY);
    expect(overscroll).toBe('contain');
  });

  test('(WD-977) 키보드만으로 행 수정 창을 열고 저장하며, 닫으면 초점이 수정 버튼으로 돌아온다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/datasets/1/data/rows/1',
      { id: 1, name: 'Alice Kb' },
      { capture: true },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '데이터' }).click();

    // 첫 행 체크박스에서 시작해 Tab 으로 수정 버튼에 닿는다 — 셀은 초점을 받지 않으므로 보통 1번
    const editButton = page.getByRole('button', { name: '행 1 수정' });

    // 마우스를 올리면 상위 TooltipProvider 의 툴팁 「행 수정」이 뜬다
    await editButton.hover();
    await expect(page.getByRole('tooltip', { name: '행 수정' })).toBeVisible();
    await page.getByRole('checkbox', { name: '행 1 선택' }).focus();
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab');
      if (await editButton.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(editButton).toBeFocused();

    // Enter 로 열고 Escape 로 닫으면 초점이 버튼으로 돌아온다
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: /행 편집 \(ID: 1\)/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(editButton).toBeFocused();

    // 다시 Enter 로 열어 값을 바꾸고 저장 버튼에서 Enter — PUT payload 와 초점 복귀
    await page.keyboard.press('Enter');
    await expect(page.locator('#edit-name')).toHaveValue('Alice');
    await page.locator('#edit-name').fill('Alice Kb');
    await dialog.getByRole('button', { name: '저장' }).focus();
    await page.keyboard.press('Enter');

    const captured = await updateCapture.waitForRequest();
    const payload = captured.payload as { data: Record<string, unknown> };
    expect(payload.data).toMatchObject({ name: 'Alice Kb' });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(editButton).toBeFocused();

    // <tr> 에는 tabindex·role 을 주지 않는다(표 행 의미 유지, WD-816)
    const aliceRow = page.getByRole('cell', { name: 'Alice', exact: true }).locator('xpath=..');
    await expect(aliceRow).not.toHaveAttribute('tabindex', /.*/);
    await expect(aliceRow).not.toHaveAttribute('role', /.*/);
  });

  // 표의 행은 순번으로 다시 쓰여, 초점을 기본 복귀에 맡기면 지워진 행의 버튼 자리에 온 다음 행 버튼으로 간다
  for (const { name, remaining } of [
    { name: '다음 행이 있을 때', remaining: [{ id: 2, name: 'Bob', amount: 20, price: 20.75 }] },
    { name: '마지막 한 행이었을 때', remaining: [] },
  ]) {
    test(`(WD-1996) 이미 지워진 행의 수정 창을 닫으면 초점이 표 제목으로 간다 — ${name}`, { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await setupMocks(page);
      // PUT 이 404 를 받은 뒤부터 행 조회는 그 행이 빠진 표를 준다
      let deleted = false;
      const rows = () => (deleted ? remaining : [{ id: 1, name: 'Alice', amount: 10, price: 12.5 }, ...remaining]);
      await page.route(
        (url) => url.pathname === '/api/v1/datasets/1/data',
        (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ columns: datasetDetail.columns, rows: rows(), page: 0, size: 50, totalElements: rows().length, totalPages: 1 }),
          }),
      );
      await page.route(
        (url) => url.pathname === '/api/v1/datasets/1/data/rows/1',
        (route) => {
          deleted = true;
          return route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({ status: 404, message: '행을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.' }),
          });
        },
      );

      await page.goto('/data/datasets/1');
      await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
      await page.getByRole('tab', { name: '데이터' }).click();
      await page.getByRole('button', { name: '행 1 수정' }).focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      await page.locator('#edit-name').fill('Alice Kb');
      await dialog.getByRole('button', { name: '저장' }).click();

      // 창 뒤의 표에서 그 행이 빠진 뒤에 닫는다(창이 열린 동안 배경은 접근성 트리에서 빠져 글자로 찾는다)
      await expect(page.getByText(`데이터 (${remaining.length}행)`)).toBeAttached();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('heading', { name: `데이터 (${remaining.length}행)` })).toBeFocused();
    });
  }

  test('(WD-977) 쓰기 권한이어도 표가 가로로 넘치지 않고, 행 수정 버튼에 초점이 가도 체크박스 열이 가려지지 않는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await setupMocks(page);
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '데이터' }).click();
    const editButton = page.getByRole('button', { name: '행 1 수정' });
    await expect(editButton).toBeVisible();

    // 표의 부모 스크롤 컨테이너(overflow-auto)가 가로로 넘치지 않는다 — 작업 열 48px 가 데이터 열 폭 계산에 빠지면 넘친다
    const scroller = page.locator('table').first().locator('xpath=..');
    const overflow = () => scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
    await expect.poll(overflow).toBeLessThanOrEqual(1);

    // 행 끝 수정 버튼에 초점이 가도 표가 밀리지 않아 체크박스 열이 그대로 보인다
    await editButton.focus();
    expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(0);
    await expect(page.getByRole('checkbox', { name: '행 1 선택' })).toBeInViewport();
  });
});

/**
 * (#772) 행 편집 다이얼로그 — DATE/TIMESTAMP 기존 값 보존 회귀 테스트.
 *
 * 수정 전 결함:
 * 1. 당시 데이터 탭 API 는 TIMESTAMP 를 오프셋 붙은 ISO(`…+00:00`)로 줬는데 폼이 그 문자열을 그대로
 *    datetime-local 입력에 넣어 빈칸으로 보이고, 손대지 않으면 그 문자열이 그대로 PUT 되어 서버가 400.
 * 2. 빈칸으로 보이는 날짜 칸을 클릭/Tab 으로 지나가기만 해도 DOM 값 '' 이 폼에 들어가 NULL 로 저장.
 * 3. date 입력이 담을 수 없는 값(`infinity`, BC 등)도 같은 경로로 NULL 로 덮였다.
 * 수정 후: 바뀐 칸만 PUT 하고, 표현 불가 값은 원문 텍스트 입력으로 보여준다.
 * 브라우저 시간대에 따라 datetime-local 값이 달라지므로 시간대를 고정한다.
 * 값 보존·바뀐 칸만 전송(정상 시각·직접 변경·BC 지움)은 vitest 로 옮겼고(RowDialogs.test.tsx), 여기에는 칸을 클릭하고 Tab 으로 지나가는
 * 입력 동작이 들어 있는 시험만 남겼다 — 브라우저가 날짜 입력 위젯을 다루는 방식이라 happy-dom 이 흉내 내지 못한다.
 */
test.describe('데이터셋 상세 — 행 편집 날짜/시각 값 보존 (#772)', () => {
  test.use({ timezoneId: 'Asia/Seoul' });

  const temporalDataset = createDatasetDetail({
    id: 9,
    rowCount: 3,
    columns: [
      createColumn({ id: 1, columnName: 'label', displayName: 'label', dataType: 'TEXT', isPrimaryKey: false, isNullable: true, columnOrder: 0 }),
      createColumn({ id: 2, columnName: 'd', displayName: 'd', dataType: 'DATE', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
      createColumn({ id: 3, columnName: 'ts', displayName: 'ts', dataType: 'TIMESTAMP', isPrimaryKey: false, isNullable: true, columnOrder: 2 }),
    ],
  });

  // 실제 데이터 탭 API 응답 모양 — 정상 TIMESTAMP 는 오프셋 없는 벽시계(WD-2056), 범위 밖 값은 PG 원문(#769)
  const rows = [
    { id: 1, label: 'n002', d: '2020-01-03', ts: '2020-01-03T10:15:30.5' },
    { id: 2, label: 'x', d: 'infinity', ts: null },
    { id: 3, label: 'bc', d: '0044-03-15 BC', ts: '0044-03-15 10:00:00 BC' },
  ];

  async function openEditDialog(page: import('@playwright/test').Page, rowId: number, cellText: string) {
    await mockApi(page, 'GET', '/api/v1/datasets/9', temporalDataset);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/9/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets/9/stats', []);
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/9/data',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ columns: temporalDataset.columns, rows, page: 0, size: 50, totalElements: 3, totalPages: 1 }),
        }),
    );
    const capture = await mockApi(page, 'PUT', `/api/v1/datasets/9/data/rows/${rowId}`, {}, { capture: true });

    await page.goto('/data/datasets/9');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('cell', { name: cellText, exact: true }).dblclick();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: new RegExp(`행 편집 \\(ID: ${rowId}\\)`) })).toBeVisible();
    return { dialog, capture };
  }

  test('날짜·시각 칸을 클릭 후 Tab 으로 지나가기만 하면 값이 바뀌지 않고 전송되지 않는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const { dialog, capture } = await openEditDialog(page, 1, 'n002');

    await page.locator('#edit-d').click();
    await page.keyboard.press('Tab');
    await page.locator('#edit-ts').click();
    await page.keyboard.press('Tab');
    await page.locator('#edit-label').fill('n002_t');
    await dialog.getByRole('button', { name: '저장' }).click();

    const payload = (await capture.waitForRequest()).payload as { data: Record<string, unknown> };
    expect(payload.data).toEqual({ label: 'n002_t' });
  });

  test('date 입력이 담을 수 없는 값(infinity)은 원문 텍스트로 보이고, 지나가기만 하면 전송되지 않는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const { dialog, capture } = await openEditDialog(page, 2, 'x');

    const d = page.locator('#edit-d');
    await expect(d).toHaveAttribute('type', 'text');
    await expect(d).toHaveValue('infinity');

    await d.click();
    await page.keyboard.press('Tab');
    await page.locator('#edit-label').fill('x_e');
    await dialog.getByRole('button', { name: '저장' }).click();

    const payload = (await capture.waitForRequest()).payload as { data: Record<string, unknown> };
    expect(payload.data).toEqual({ label: 'x_e' });
  });
});

/**
 * (#774) 브라우저 시간대에 존재하지 않는 벽시계 시각(서울 서머타임 시작 공백 `1988-05-08 02:30`,
 * 표준시 전환 `1908-04-01 00:00`) 회귀 테스트.
 *
 * 수정 전 결함: API(#769)는 이런 값을 PG 원문 `1988-05-08 02:30:00` 으로 주는데, 데이터 탭 셀과 행 편집
 * 다이얼로그가 `new Date(str)`(브라우저 로컬)로 해석하면서 시각이 밀려 `오전 3:30`·`03:30` 으로 보였다.
 * 수정 후: 해석 결과가 원문 날짜·시각 성분과 다르면 셀은 원문을, 편집 폼은 원문 텍스트 입력을 쓴다.
 * 공백 여부는 브라우저 시간대에 달려 있어 시간대를 서울로 고정한다.
 * 셀 표시(원문 그대로·정상 값 로컬 포맷)는 vitest 로 옮겼고(DatasetDataTab.test.tsx), 여기에는 칸을 클릭하고 Tab 으로 지나가는 편집 시험만 남겼다.
 */
test.describe('데이터셋 상세 — 시간대에 없는 벽시계 시각 표시 (#774)', () => {
  test.use({ timezoneId: 'Asia/Seoul' });

  const dstDataset = createDatasetDetail({
    id: 10,
    rowCount: 3,
    columns: [
      createColumn({ id: 1, columnName: 'label', displayName: 'label', dataType: 'TEXT', isPrimaryKey: false, isNullable: true, columnOrder: 0 }),
      createColumn({ id: 2, columnName: 'ts', displayName: 'ts', dataType: 'TIMESTAMP', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
    ],
  });

  // 실제 데이터 탭 API 응답 모양 — 정상 값은 오프셋 없는 벽시계(WD-2056), 다른 시각으로 바뀌는 값은 PG 원문(#769)
  const rows = [
    { id: 1, label: 'dst', ts: '1988-05-08 02:30:00' },
    { id: 2, label: 'std', ts: '1908-04-01 00:00:00' },
    { id: 3, label: 'normal', ts: '2024-01-02T10:15:00' },
  ];

  async function openDataTab(page: import('@playwright/test').Page) {
    await mockApi(page, 'GET', '/api/v1/datasets/10', dstDataset);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/10/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets/10/stats', []);
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/10/data',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ columns: dstDataset.columns, rows, page: 0, size: 50, totalElements: 3, totalPages: 1 }),
        }),
    );
    await page.goto('/data/datasets/10');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '데이터' }).click();
  }

  test('행 편집 다이얼로그는 DST 공백 시각을 원문 텍스트로 보이고, 손대지 않으면 전송하지 않는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openDataTab(page);
    const capture = await mockApi(page, 'PUT', '/api/v1/datasets/10/data/rows/1', {}, { capture: true });

    await page.getByRole('cell', { name: 'dst', exact: true }).dblclick();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: /행 편집 \(ID: 1\)/ })).toBeVisible();

    // 수정 전에는 datetime-local 입력에 '1988-05-08T03:30' 이 담겼다(다른 시각)
    const ts = page.locator('#edit-ts');
    await expect(ts).toHaveAttribute('type', 'text');
    await expect(ts).toHaveValue('1988-05-08 02:30:00');

    await ts.click();
    await page.keyboard.press('Tab');
    await page.locator('#edit-label').fill('dst_e');
    await dialog.getByRole('button', { name: '저장' }).click();

    const payload = (await capture.waitForRequest()).payload as { data: Record<string, unknown> };
    expect(payload.data).toEqual({ label: 'dst_e' });
  });
});
