import {
  createCategories,
  createColumn,
  createDatasetDetail,
  createDatasetReferences,
} from '../../factories/dataset.factory';
import { createPageResponse, mockApi, mockDeleteOnceThenNotFound } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
// 개별 테스트가 다른 권한을 주면 그쪽이 나중에 등록돼 이긴다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터셋 상세 — 컬럼 탭(필드 목록) E2E 테스트
 *
 * DatasetColumnsTab / ColumnStats(NullProgressBar/ColumnExpandedStats) /
 * useColumnManager / DescriptionCell / DataTypeBadge 의 렌더링 및 상호작용을
 * 커버한다. 확장 행, 필드 삭제 다이얼로그, 필드 추가 다이얼로그 오픈까지.
 */
test.describe('데이터셋 상세 — 컬럼 탭', () => {
  const datasetDetail = createDatasetDetail({
    id: 5,
    rowCount: 100,
    columns: [
      createColumn({
        id: 1,
        columnName: 'id',
        displayName: 'ID',
        dataType: 'INTEGER',
        isPrimaryKey: true,
        isNullable: false,
        columnOrder: 0,
      }),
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
    ],
  });

  async function setupMocks(page: import('@playwright/test').Page) {
    await mockApi(page, 'GET', '/api/v1/datasets/5', datasetDetail);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/5/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    // 컬럼 탭이 필요로 하는 stats — hasData=true 일 때 호출
    await mockApi(page, 'GET', '/api/v1/datasets/5/stats', [
      {
        columnName: 'name',
        dataType: 'TEXT',
        totalCount: 100,
        nullCount: 5,
        nullPercent: 5,
        distinctCount: 95,
        minValue: null,
        maxValue: null,
        avgValue: null,
        topValues: [
          { value: 'Alice', count: 20 },
          { value: 'Bob', count: 15 },
        ],
        sampled: false,
      },
      {
        columnName: 'amount',
        dataType: 'INTEGER',
        totalCount: 100,
        nullCount: 0,
        nullPercent: 0,
        distinctCount: 50,
        minValue: '10',
        maxValue: '1000',
        avgValue: 305.5,
        topValues: [],
        sampled: false,
      },
    ]);
  }

  test('필드 목록이 렌더링되고 PK / 데이터 타입 / null 허용 여부가 표시된다', { tag: '@smoke' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });

    // "필드" 탭 전환
    await page.getByRole('tab', { name: '필드' }).click();

    // 컬럼 탭에서 필드 목록 헤더 확인
    await expect(page.getByRole('heading', { name: /필드 목록 \(3개\)/ })).toBeVisible();

    // PK 배지 — "PK" 텍스트
    await expect(page.getByText('PK', { exact: true })).toBeVisible();

    // null 허용/불허 텍스트
    await expect(page.getByText('불허').first()).toBeVisible();
    await expect(page.getByText('허용').first()).toBeVisible();

    // NullProgressBar 는 stats 가 있을 때 렌더 — "5%" 또는 "0%" 텍스트
    // Distinct 카운트 Badge — 95, 50
    await expect(page.getByText('95')).toBeVisible();
    await expect(page.getByText('50')).toBeVisible();
  });

  test('필드 추가 버튼 클릭 시 ColumnDialog(add) 가 열린다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: '필드 추가' }).click();

    // ColumnDialog 가 열리면 어떤 dialog role 이 등장한다
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  // WD-1255: 빈 머리글 칸이라 스크린리더가 열 이름을 읽지 못했다 — sr-only 이름이 머리글(thead)에 정확히 하나 있어야 한다.
  test('필드 표 펼치기 열 머리글이 스크린리더 이름을 가진다 (WD-1255)', async ({ authenticatedPage: page }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await expect(page.locator('thead').getByRole('columnheader', { name: '펼치기', exact: true })).toHaveCount(1);
  });

  test('행 확장 버튼 클릭 시 ColumnExpandedStats 가 렌더된다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // 첫 번째 expand-chevron 버튼 — 각 행의 expand 토글
    // name 컬럼 row 의 expand 버튼: 테이블 내 icon 버튼
    // PK 컬럼(id) 은 stats 가 없어 확장해도 렌더 안 됨 → name(2번째) 행의 버튼을 클릭
    // 간단히: stats 가 있는 "name" 을 포함한 row 의 chevron 을 클릭
    const rows = page.getByRole('row');
    // 2번째 행(헤더 제외 1번째 데이터)을 찾지 말고, 테이블 내 첫 번째 rowbox 의 ghost 버튼들 중 특정 row 의 것을 클릭
    // 더 간단: stats 있는 컬럼들의 확장 버튼이 enabled 이므로, "PK" 텍스트가 포함된 id 컬럼 row 의 버튼은 disabled 여도 가능
    // 여기서는 2번째 (name) 컬럼 확장
    const nameRow = rows.filter({ hasText: 'name' }).first();
    await nameRow.getByRole('button').first().click();

    // 확장 후 ColumnExpandedStats 내부의 topValues 나 nullPercent 등 렌더 확인
    // TextStats 의 경우 top values 표시 (Alice 등장 횟수 20)
    await expect(page.getByText('Alice').first()).toBeVisible();
  });

  test('숫자 컬럼 확장 시 최솟값/최댓값/평균값이 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // amount 컬럼(INTEGER, stats 있음) 행의 확장 버튼 클릭
    const rows = page.getByRole('row');
    const amountRow = rows.filter({ hasText: 'amount' }).first();
    await amountRow.getByRole('button').first().click();

    // ColumnExpandedStats — 숫자 컬럼의 최솟값/최댓값/평균값 카드 확인
    await expect(page.getByText('최솟값').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('최댓값').first()).toBeVisible();
    await expect(page.getByText('평균값').first()).toBeVisible();

    // stats mock: minValue='10', maxValue='1000', avgValue=305.5
    await expect(page.getByText('10').first()).toBeVisible();
    await expect(page.getByText('1000').first()).toBeVisible();
    await expect(page.getByText('305.50').first()).toBeVisible();
  });

  test('NullProgressBar — nullPercent 가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // name 컬럼 stats: nullPercent=5 → "5.0%" 텍스트가 NullProgressBar 에 표시된다
    await expect(page.getByText('5.0%')).toBeVisible({ timeout: 5000 });
    // amount 컬럼 stats: nullPercent=0 → "0.0%"
    await expect(page.getByText('0.0%').first()).toBeVisible();
  });

  test('필드 순서 위로 이동 버튼 클릭 시 reorder API 가 호출된다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    // 컬럼 순서 변경 API 캡처 모킹
    const reorderCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/datasets/5/columns/reorder',
      {},
      { capture: true },
    );

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // "name" 행(index=1) 의 위로 이동 버튼(ChevronUp) — 행 내 두 번째 버튼
    // 버튼 순서: expand(0), ChevronUp(1), ChevronDown(2), Pencil(3), Trash2(4)
    const nameRow = page.getByRole('row').filter({ hasText: 'name' }).first();
    const upBtn = nameRow.getByRole('button').nth(1); // ChevronUp
    await upBtn.click();

    // reorder PUT 이 호출되는지 검증
    const req = await reorderCapture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/datasets/5/columns/reorder');
  });

  test('필드 삭제 버튼 클릭 시 삭제 확인 다이얼로그가 열린다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // "amount" 행(index=2, ChevronDown 비활성화)의 Trash2 버튼
    // 버튼 순서: expand(0), ChevronUp(1), ChevronDown(2), Pencil(3), Trash2(4)
    const amountRow = page.getByRole('row').filter({ hasText: 'amount' }).first();
    const deleteBtn = amountRow.getByRole('button').nth(4); // Trash2
    await deleteBtn.click();

    // 삭제 확인 AlertDialog 가 열린다 (role="alertdialog")
    await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('필드 삭제')).toBeVisible();
  });

  // WD-186: 지식그래프 매핑이 쓰는 필드 삭제는 서버가 409(코드 + 문구)로 막는다 — 그 문구가 일반 실패 문구로 묻히지 않고
  // 그대로 보여야 사용자가 "매핑 탭에서 연결을 먼저 해제"할 수 있다.
  test('매핑이 쓰는 필드 삭제 — 서버 409 문구가 일반 실패 문구 대신 그대로 보인다 (WD-186)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const message =
      "'amount' 필드는 이 데이터셋의 지식그래프 매핑(Building.amount)에 연결되어 있어 삭제할 수 없습니다. 매핑 탭에서 연결을 먼저 해제하세요.";
    const deleteCapture = await mockApi(
      page,
      'DELETE',
      '/api/v1/datasets/5/columns/3',
      { status: 409, code: 'DATASET_COLUMN_IN_USE_BY_MAPPING', message },
      { status: 409, capture: true },
    );

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    const amountRow = page.getByRole('row').filter({ hasText: 'amount' }).first();
    await amountRow.getByRole('button').nth(4).click(); // Trash2
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await dialog.getByRole('button', { name: '삭제' }).click();

    await deleteCapture.waitForRequest();
    await expect(page.getByText(message)).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('필드 삭제에 실패했습니다.')).toHaveCount(0);
  });

  // WD-522: 필드 삭제 확인 창은 공용 DeleteConfirmDialog 를 쓰지 않아 WD-507 가드가 닿지 않았다 — 더블클릭하면 DELETE 가
  // 두 번 나가 「필드가 삭제되었습니다.」와 「필드를 찾을 수 없습니다」가 함께 떴다.
  test('필드 삭제 확인 창의 「삭제」를 더블클릭해도 DELETE 는 한 번만 나가고 오류 토스트가 없다 (WD-522)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const del = await mockDeleteOnceThenNotFound(page, '/api/v1/datasets/5/columns/3', '필드를 찾을 수 없습니다: 3');

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    const amountRow = page.getByRole('row').filter({ hasText: 'amount' }).first();
    await amountRow.getByRole('button', { name: '컬럼 삭제' }).click();
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제' });
    await confirm.dblclick();

    await expect(page.getByText('필드가 삭제되었습니다.')).toBeVisible();
    // 두 번째 요청이 늦게 나가는 경우까지 잡도록 잠시 기다린 뒤 횟수를 본다.
    await page.waitForTimeout(300);
    expect(del.requests).toEqual(['/api/v1/datasets/5/columns/3']);
    await expect(page.getByText('필드를 찾을 수 없습니다')).toHaveCount(0);

    // 가드는 창이 열릴 때마다 새로 시작한다 — 다시 열면 확인 버튼이 켜져 있다.
    await amountRow.getByRole('button', { name: '컬럼 삭제' }).click();
    await expect(page.getByRole('alertdialog').getByRole('button', { name: '삭제' })).toBeEnabled();
  });

  // WD-186: 매핑 속성 자료형과 맞지 않는 타입 변경도 서버가 409 로 막는다 — 편집 창에서 그 문구가 그대로 보여야 한다.
  test('매핑 속성과 맞지 않는 필드 수정 — 서버 409 문구가 그대로 보이고 편집 창은 닫히지 않는다 (WD-186)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const message =
      "'amount' 필드는 이 데이터셋의 지식그래프 매핑에서 숫자 속성 Building.amount에 연결되어 있어 텍스트 타입(TEXT)으로 바꿀 수 없습니다. 매핑 탭에서 연결을 먼저 해제하세요.";
    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/datasets/5/columns/3',
      { status: 409, code: 'DATASET_COLUMN_TYPE_CONFLICTS_WITH_MAPPING', message },
      { status: 409, capture: true },
    );

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    const amountRow = page.getByRole('row').filter({ hasText: 'amount' }).first();
    await amountRow.getByRole('button', { name: '컬럼 편집' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await dialog.getByRole('button', { name: '수정' }).click();

    await updateCapture.waitForRequest();
    await expect(page.getByText(message)).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('필드 수정에 실패했습니다.')).toHaveCount(0);
    await expect(dialog.getByRole('heading', { name: '필드 수정' })).toBeVisible();
  });

  test('필드 추가 다이얼로그 — VARCHAR 타입 선택 시 최대 길이 입력 필드가 나타난다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: '필드 추가' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 기본 타입(TEXT)에서는 최대 길이 필드가 없다
    await expect(page.getByRole('spinbutton', { name: '최대 길이', exact: true })).not.toBeVisible();

    // ColumnTypeSelect — combobox 클릭 후 VARCHAR 선택
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '문자열(크기지정)' }).click();

    // VARCHAR 선택 후 최대 길이 필드가 나타난다
    await expect(page.getByRole('spinbutton', { name: '최대 길이', exact: true })).toBeVisible();
  });

  test('필드 추가 — POST payload 검증 (필드명·타입·nullable)', { tag: '@smoke' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    // POST /api/v1/datasets/5/columns 캡처 모킹
    const addCapture = await mockApi(
      page,
      'POST',
      '/api/v1/datasets/5/columns',
      { id: 10, columnName: 'score', displayName: '점수', dataType: 'INTEGER',
        maxLength: null, isNullable: true, isIndexed: false, isPrimaryKey: false,
        description: null, columnOrder: 3 },
      { capture: true },
    );

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: '필드 추가' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 필드명 입력
    await page.getByRole('textbox', { name: '필드명', exact: true }).fill('score');
    // 표시명 입력
    await page.getByLabel('표시명').fill('점수');
    // 타입 변경 — INTEGER 선택
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '정수' }).click();

    // 추가 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '추가' }).click();

    // POST payload 검증
    const req = await addCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      columnName: 'score',
      displayName: '점수',
      dataType: 'INTEGER',
    });
  });

  // WD-95: 63자를 넘는 필드명은 PostgreSQL 이 잘라 저장해 값이 "-" 로 보였다 — 제출 단계에서 막고 POST 를 보내지 않는다.
  test('필드 추가 — 64자 필드명은 메시지가 보이고 POST 요청이 발생하지 않는다 (WD-95)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const addCapture = await mockApi(page, 'POST', '/api/v1/datasets/5/columns', {}, { capture: true });

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: '필드 추가' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('textbox', { name: '필드명', exact: true }).fill('c_' + 'x'.repeat(62));
    await page.getByRole('dialog').getByRole('button', { name: '추가' }).click();

    await expect(page.getByText('칼럼명은 63자 이하여야 합니다')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.waitForTimeout(300);
    expect(addCapture.requests).toHaveLength(0);
  });

  // WD-99: 예약어는 서버 왕복 전에 이름 칸에서 막고, 중복 안내보다 먼저 보인다 — 이 목업은 "id" 를 일반 필드로 갖고 있어
  // 중복 검사가 먼저면 「이미 있는 필드명입니다」로 진짜 이유(예약어)를 가린다.
  test('필드 추가 — 예약 컬럼명(id) 제출 시 중복이 아니라 예약어 안내가 보이고 POST 요청이 발생하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const addCapture = await mockApi(page, 'POST', '/api/v1/datasets/5/columns', {}, { capture: true });

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: '필드 추가' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByRole('textbox', { name: '필드명', exact: true }).fill('id');
    await dialog.getByRole('button', { name: '추가' }).click();

    await expect(dialog.getByText(/시스템 예약어라 쓸 수 없는 이름입니다/)).toBeVisible({ timeout: 5000 });
    await expect(dialog.getByText('이미 있는 필드명입니다')).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(300);
    expect(addCapture.requests).toHaveLength(0);
  });

  test('필드 편집 버튼 클릭 시 ColumnDialog(edit) 가 열리고 기존 값이 채워진다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // "name" 행의 Pencil(편집) 버튼 — 버튼 순서: expand(0), Up(1), Down(2), Pencil(3), Trash(4)
    const nameRow = page.getByRole('row').filter({ hasText: 'name' }).first();
    const editBtn = nameRow.getByRole('button').nth(3); // Pencil
    await editBtn.click();

    // 편집 다이얼로그가 열린다
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('dialog').getByRole('heading', { name: '필드 수정' })).toBeVisible();

    // 기존 필드명이 입력 필드에 채워져 있다
    await expect(page.getByRole('textbox', { name: '필드명', exact: true })).toHaveValue('name');
  });

  // 설명 255자 초과 시 zod 검증에서 막히고, 에러 메시지가 화면에 표시되어야 한다 (#557)
  // — 수정 전에는 handleSubmit 이 조용히 막히기만 하고 아무 피드백도 없었다.
  test('컬럼 편집 — 설명 255자 초과 시 에러 메시지가 표시되고 PUT 요청이 발생하지 않는다 (#557)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/datasets/5/columns/2',
      { id: 2, columnName: 'name', displayName: '이름', dataType: 'VARCHAR',
        maxLength: 100, isNullable: true, isIndexed: false, isPrimaryKey: false,
        description: null, columnOrder: 1 },
      { capture: true },
    );

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    const nameRow = page.getByRole('row').filter({ hasText: 'name' }).first();
    await nameRow.getByRole('button', { name: '컬럼 편집' }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });

    // maxLength HTML 속성으로 300자 입력 시도해도 255자에서 잘리므로,
    // fill 로 HTML 제약을 우회해 zod 레벨 검증이 실제로 동작하는지 확인한다.
    const descriptionInput = page.getByRole('dialog').getByLabel('설명');
    await descriptionInput.evaluate((el: HTMLInputElement) => el.removeAttribute('maxlength'));
    await descriptionInput.fill('x'.repeat(300));

    await page.getByRole('dialog').getByRole('button', { name: '수정' }).click();

    // 에러 메시지가 표시된다
    await expect(page.getByText('설명은 255자 이하여야 합니다')).toBeVisible({ timeout: 5000 });

    // 다이얼로그는 닫히지 않고, PUT 요청도 발생하지 않는다
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(updateCapture.requests).toHaveLength(0);
  });

  // ColumnDialog 에서 PK 토글은 제거되었다 — PK 변경은 PrimaryKeysDialog 로 일원화 (#117)
  test('컬럼 편집 다이얼로그에는 기본 키(PK) 체크박스가 노출되지 않는다 (#117)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    const nameRow = page.getByRole('row').filter({ hasText: 'name' }).first();
    await nameRow.getByRole('button', { name: '컬럼 편집' }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });

    // PK 체크박스 미노출
    await expect(page.getByRole('dialog').getByRole('checkbox', { name: /기본 키/ })).toHaveCount(0);
  });

  // 데이터 보유 데이터셋에서도 NULL 허용 토글은 활성화되어 있어야 한다 (#117)
  test('데이터 보유 데이터셋에서 NULL 허용 토글이 활성화되어 있다 (#117)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // 비-PK 컬럼(name)
    const nameRow = page.getByRole('row').filter({ hasText: 'name' }).first();
    await nameRow.getByRole('button', { name: '컬럼 편집' }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });

    const nullableCheckbox = page.getByRole('dialog').getByRole('checkbox', { name: 'NULL 허용' });
    await expect(nullableCheckbox).toBeEnabled();
  });

  // NULL 허용 토글 후 저장 시 isNullable 이 payload 에 담긴다 (#117)
  test('NULL 허용 변경 후 수정 저장 시 isNullable 이 PUT payload 에 담긴다 (#117)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/datasets/5/columns/3',
      { id: 3, columnName: 'amount', displayName: '금액', dataType: 'INTEGER',
        maxLength: null, isNullable: false, isIndexed: false, isPrimaryKey: false,
        description: null, columnOrder: 2 },
      { capture: true },
    );

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // amount 컬럼은 NULL 허용 → NULL 불허로 토글 후 저장
    const amountRow = page.getByRole('row').filter({ hasText: 'amount' }).first();
    await amountRow.getByRole('button', { name: '컬럼 편집' }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });

    await page.getByRole('dialog').getByRole('checkbox', { name: 'NULL 허용' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '수정' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ isNullable: false });
  });

  // 기본 키 일괄 설정 다이얼로그 — 복합 PK 변경 (#117)
  test('"기본 키 설정" 버튼 클릭 시 PrimaryKeysDialog 가 열리고 현재 PK 가 체크되어 있다 (#117)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /기본 키 설정/ }).click();
    await expect(page.getByRole('dialog', { name: /기본 키 일괄 설정/ })).toBeVisible({ timeout: 5000 });

    // id 컬럼은 현재 PK 라 체크되어 있어야 한다
    await expect(page.getByRole('checkbox', { name: /id 기본 키 토글/ })).toBeChecked();
    // name 컬럼은 NOT NULL 이므로 토글 가능
    await expect(page.getByRole('checkbox', { name: /name 기본 키 토글/ })).toBeEnabled();
    await expect(page.getByRole('checkbox', { name: /name 기본 키 토글/ })).not.toBeChecked();
    // amount 컬럼은 NULL 허용이라 비활성화
    await expect(page.getByRole('checkbox', { name: /amount 기본 키 토글/ })).toBeDisabled();
  });

  test('PK 일괄 설정 — 복합 키(id+name) 적용 시 PUT payload 에 두 컬럼 ID 가 담긴다 (#117)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/datasets/5/primary-keys',
      {},
      { capture: true },
    );

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /기본 키 설정/ }).click();
    await expect(page.getByRole('dialog', { name: /기본 키 일괄 설정/ })).toBeVisible({ timeout: 5000 });

    // name 추가 체크 (id 는 이미 체크) → 복합키
    await page.getByRole('checkbox', { name: /name 기본 키 토글/ }).click();
    await page.getByRole('button', { name: '적용' }).click();

    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({ columnIds: [1, 2] });
  });

  // 컬럼 타입 선택에 GEOMETRY 옵션 노출 (#118) — 지도 탭 활성화 경로
  test('필드 추가 다이얼로그 — "지오메트리(좌표)" 옵션을 선택할 수 있다 (#118)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: '필드 추가' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    await page.getByRole('combobox').click();
    await expect(page.getByRole('option', { name: '지오메트리(좌표)' })).toBeVisible();
    await page.getByRole('option', { name: '지오메트리(좌표)' }).click();

    // 선택 후 combobox 표시값 갱신
    await expect(page.getByRole('combobox')).toContainText('지오메트리(좌표)');
  });

  // GEOMETRY 로/에서의 타입 변환은 PostgreSQL이 CAST를 지원하지 않아 항상 실패한다.
  // 편집 다이얼로그에서 애초에 선택 불가능하도록 막아야 한다 (#539).
  test.describe('필드 수정 다이얼로그 — GEOMETRY 변환 차단 (#539)', () => {
    // 이슈 재현 조건과 동일: 데이터가 없는(rowCount=0) 데이터셋의 TEXT/GEOMETRY 필드
    const geometryDatasetDetail = createDatasetDetail({
      id: 55,
      name: '테스트 데이터셋',
      rowCount: 0,
      columns: [
        createColumn({
          id: 237,
          columnName: 'item_name',
          displayName: null,
          dataType: 'TEXT',
          isPrimaryKey: false,
          isNullable: true,
          columnOrder: 0,
        }),
        createColumn({
          id: 258,
          columnName: 'geo_col',
          displayName: '지리',
          dataType: 'GEOMETRY',
          isPrimaryKey: false,
          isNullable: true,
          columnOrder: 1,
        }),
      ],
    });

    async function setupGeometryMocks(page: import('@playwright/test').Page) {
      await mockApi(page, 'GET', '/api/v1/datasets/55', geometryDatasetDetail);
      await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
      await mockApi(page, 'GET', '/api/v1/datasets/55/queries', createPageResponse([]));
      await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    }

    test('데이터 없는 TEXT 필드 편집 — "지오메트리(좌표)" 옵션이 비활성화되어 선택할 수 없다', async ({
      authenticatedPage: page,
    }) => {
      await setupGeometryMocks(page);

      await page.goto('/data/datasets/55');
      await page.getByRole('tab', { name: '필드' }).click();
      await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

      // 데이터가 없으므로(rowCount=0) 다른 타입으로는 정상적으로 변경 가능해야 한다
      const itemNameRow = page.getByRole('row').filter({ hasText: 'item_name' }).first();
      await itemNameRow.getByRole('button', { name: '컬럼 편집' }).click();
      await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });

      // 데이터 타입 select 자체는 활성 상태 (hasData=false)
      await expect(page.getByRole('dialog').getByRole('combobox').first()).toBeEnabled();

      await page.getByRole('dialog').getByRole('combobox').first().click();
      const geometryOption = page.getByRole('option', { name: '지오메트리(좌표)' });
      await expect(geometryOption).toBeVisible();
      await expect(geometryOption).toBeDisabled();

      // 활성 옵션(정수 등)은 여전히 선택 가능해야 한다 — 비활성화가 전체가 아닌 GEOMETRY 한정임을 확인
      await page.getByRole('option', { name: '정수' }).click();
      await expect(page.getByRole('dialog').getByRole('combobox').first()).toContainText('정수');
    });

    test('GEOMETRY 필드 편집 — 데이터 타입 select 전체가 비활성화되고 안내 문구가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await setupGeometryMocks(page);

      await page.goto('/data/datasets/55');
      await page.getByRole('tab', { name: '필드' }).click();
      await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

      const geoRow = page.getByRole('row').filter({ hasText: 'geo_col' }).first();
      await geoRow.getByRole('button', { name: '컬럼 편집' }).click();
      await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });

      // GEOMETRY → 다른 타입 변환도 항상 실패하므로 select 자체를 잠근다
      await expect(page.getByRole('dialog').getByRole('combobox').first()).toBeDisabled();
      // 안내 문구 노출
      await expect(
        page.getByRole('dialog').getByText(/지오메트리\(좌표\) 타입은 다른 타입으로 변환할 수 없습니다/),
      ).toBeVisible();
    });
  });

  // 데이터 있는 데이터셋 경고 메시지에 "NULL 허용 여부"가 포함되면 안 된다 (#198)
  // PR #117에서 NULL 허용 토글이 자유화됐으나 경고 메시지가 업데이트되지 않은 불일치 수정
  test('데이터 있는 경우 경고 메시지에 "NULL 허용 여부"가 없고 실제 비활성 필드만 언급한다 (#198)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // 비-PK 컬럼(name) 편집 — hasData=true 이므로 경고 메시지가 표시된다
    const nameRow = page.getByRole('row').filter({ hasText: 'name' }).first();
    await nameRow.getByRole('button', { name: '컬럼 편집' }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });

    // 경고 메시지에 "NULL 허용 여부"가 포함되지 않아야 한다
    await expect(page.getByRole('dialog').getByText('NULL 허용 여부')).toHaveCount(0);
    // 경고 메시지에 "필드명, 데이터 타입, 길이는 변경할 수 없습니다" 가 표시되어야 한다
    await expect(page.getByRole('dialog').getByText(/필드명, 데이터 타입, 길이는 변경할 수 없습니다/)).toBeVisible();
    // NULL 허용 체크박스는 enabled 상태여야 한다
    await expect(page.getByRole('dialog').getByRole('checkbox', { name: 'NULL 허용' })).toBeEnabled();
  });

  test('행 액션 아이콘 4개에 aria-label이 부여된다 (위로/아래로/편집/삭제)', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);

    await page.goto('/data/datasets/5');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    // "name" 행의 4개 액션 버튼이 모두 접근 가능 이름(aria-label)을 가지는지 검증
    const nameRow = page.getByRole('row').filter({ hasText: 'name' }).first();
    await expect(nameRow.getByRole('button', { name: '컬럼 위로 이동' })).toBeVisible();
    await expect(nameRow.getByRole('button', { name: '컬럼 아래로 이동' })).toBeVisible();
    await expect(nameRow.getByRole('button', { name: '컬럼 편집' })).toBeVisible();
    await expect(nameRow.getByRole('button', { name: '컬럼 삭제' })).toBeVisible();
  });

  /**
   * WD-441: 있던 기본 키를 모두 해제하거나 마지막 기본 키 필드를 지우면, 이 데이터셋에 병합(MERGE) 적재하는 파이프라인이 매 실행 실패한다.
   * 그 파이프라인 이름을 미리 보여 준다(막지는 않는다). 병합 파이프라인이 없으면 경고를 그리지 않는다.
   */
  test.describe('기본 키 해제 — 병합 적재 파이프라인 안내 (WD-441)', () => {
    const mergeRefs = createDatasetReferences({
      datasetId: 5,
      pipelines: [
        { id: 37, name: '병합키삭제 파이프라인' },
        { id: 21, name: '일일 병합' },
        { id: 50, name: '읽기만 하는 파이프라인' },
      ],
      mergeOutputPipelines: [
        { id: 37, name: '병합키삭제 파이프라인' },
        { id: 21, name: '일일 병합' },
      ],
    });

    async function openFieldsTab(page: import('@playwright/test').Page) {
      await page.goto('/data/datasets/5');
      await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
      await page.getByRole('tab', { name: '필드' }).click();
      await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });
    }

    test('기본 키 일괄 설정 — 기본 키를 모두 해제하면 병합 파이프라인 이름이 경고로 뜬다', async ({
      authenticatedPage: page,
    }) => {
      await setupMocks(page);
      await mockApi(page, 'GET', '/api/v1/datasets/5/references', mergeRefs);
      await openFieldsTab(page);

      await page.getByRole('button', { name: /기본 키 설정/ }).click();
      const dialog = page.getByRole('dialog', { name: /기본 키 일괄 설정/ });
      await expect(dialog).toBeVisible({ timeout: 5000 });
      // 열었을 때(기본 키 id 가 체크된 상태)는 아직 경고가 없다.
      await expect(dialog.getByTestId('merge-load-pk-warning')).toHaveCount(0);

      await dialog.getByRole('checkbox', { name: /id 기본 키 토글/ }).click();
      const warning = dialog.getByTestId('merge-load-pk-warning');
      await expect(warning).toBeVisible();
      await expect(warning).toContainText('병합 적재 파이프라인 2개');
      await expect(warning.getByRole('link', { name: '병합키삭제 파이프라인' })).toHaveAttribute('href', '/pipelines/37');
      await expect(warning.getByRole('link', { name: '일일 병합' })).toBeVisible();
      // 병합 출력이 아니라 읽기만 하는 파이프라인은 이 경고에 넣지 않는다.
      await expect(warning).not.toContainText('읽기만 하는 파이프라인');

      // 다시 기본 키를 지정하면 경고가 사라진다.
      await dialog.getByRole('checkbox', { name: /id 기본 키 토글/ }).click();
      await expect(dialog.getByTestId('merge-load-pk-warning')).toHaveCount(0);
    });

    test('병합 적재 파이프라인이 없으면 기본 키를 모두 해제해도 경고가 없다', async ({ authenticatedPage: page }) => {
      await setupMocks(page);
      await mockApi(page, 'GET', '/api/v1/datasets/5/references', createDatasetReferences({ datasetId: 5 }));
      await openFieldsTab(page);

      await page.getByRole('button', { name: /기본 키 설정/ }).click();
      const dialog = page.getByRole('dialog', { name: /기본 키 일괄 설정/ });
      await dialog.getByRole('checkbox', { name: /id 기본 키 토글/ }).click();
      await expect(dialog.getByRole('checkbox', { name: /id 기본 키 토글/ })).not.toBeChecked();
      await expect(dialog.getByTestId('merge-load-pk-warning')).toHaveCount(0);
    });

    test('마지막 기본 키 필드를 지우는 확인 창에 병합 파이프라인 이름이 경고로 뜬다', async ({
      authenticatedPage: page,
    }) => {
      await setupMocks(page);
      await mockApi(page, 'GET', '/api/v1/datasets/5/references', mergeRefs);
      await openFieldsTab(page);

      const idRow = page.getByRole('row').filter({ has: page.getByText('ID', { exact: true }) });
      await idRow.getByRole('button', { name: '컬럼 삭제' }).click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toBeVisible({ timeout: 5000 });
      await expect(dialog.getByTestId('merge-load-pk-warning')).toContainText('병합 적재 파이프라인 2개');
      await expect(dialog.getByRole('link', { name: '일일 병합' })).toBeVisible();
    });

    test('기본 키가 아닌 필드를 지우는 확인 창에는 경고가 없다', async ({ authenticatedPage: page }) => {
      await setupMocks(page);
      await mockApi(page, 'GET', '/api/v1/datasets/5/references', mergeRefs);
      await openFieldsTab(page);

      const nameRow = page.getByRole('row').filter({ has: page.getByText('이름', { exact: true }) });
      await nameRow.getByRole('button', { name: '컬럼 삭제' }).click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toBeVisible({ timeout: 5000 });
      await expect(dialog.getByTestId('merge-load-pk-warning')).toHaveCount(0);
    });
  });
});
