import { createCategories, createColumn, createDatasetDetail } from '../../factories/dataset.factory';
import { createPageResponse, mockApi, mockDeleteOnceThenNotFound } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { holdApi } from '../../fixtures/hold-api';

/**
 * 데이터셋 상세 — 컬럼 탭(필드 목록) E2E 테스트
 *
 * WD-1436: 브라우저가 필요 없는 시험은 src/pages/data/tabs/DatasetColumnsTab.test.tsx(vitest + MSW)로 옮겼다.
 * (필드 추가·수정·삭제·순서·기본 키·병합 경고·통계 확장·100% NULL 강조 등. 상세 탭 전환 시험도 같은 곳.)
 * 여기에는 라우트 → 페이지 → API → 화면을 잇는 대표 정상 흐름(@wiring) 1건과,
 * 진짜 브라우저 입력이 필요한 시험(@input)만 남긴다 — 더블클릭(닫힘 애니메이션 중 남은 버튼에 닿는 두 번째 클릭),
 * 저장 실패 뒤 초점 복원(한 칸 저장·두 칸 저장이 겹칠 때).
 */

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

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

  test('필드 목록이 렌더링되고 PK / 데이터 타입 / null 허용 여부가 표시된다', { tag: ['@wiring', '@smoke'] }, async ({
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

  // WD-522: 필드 삭제 확인 창은 공용 DeleteConfirmDialog 를 쓰지 않아 WD-507 가드가 닿지 않았다 — 더블클릭하면 DELETE 가
  // 두 번 나가 「필드가 삭제되었습니다.」와 「필드를 찾을 수 없습니다」가 함께 떴다.
  // happy-dom 에는 닫힘 애니메이션이 없어 실제 더블클릭을 흉내 내지 못한다(같은 틱 이중 클릭은 vitest 가 지킨다).
  test('필드 삭제 확인 창의 「삭제」를 더블클릭해도 DELETE 는 한 번만 나가고 오류 토스트가 없다 (WD-522)', { tag: '@input' }, async ({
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
    // 두 번째 클릭이 닿을 수 있는 시간(닫힘 애니메이션)이 끝난 뒤에 횟수를 본다 — 늦게 나가는 요청까지 잡는다.
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(del.requests).toEqual(['/api/v1/datasets/5/columns/3']);
    await expect(page.getByText('필드를 찾을 수 없습니다')).toHaveCount(0);

    // 가드는 창이 열릴 때마다 새로 시작한다 — 다시 열면 확인 버튼이 켜져 있다.
    await amountRow.getByRole('button', { name: '컬럼 삭제' }).click();
    await expect(page.getByRole('alertdialog').getByRole('button', { name: '삭제' })).toBeEnabled();
  });

  // WD-1771: 저장 중 입력을 disabled 로 잠그면 브라우저가 초점을 떼어 간다 — 실패 뒤 초점이 있는지는 실제 브라우저에서만 잰다.
  test('설명 저장이 실패하면 초점이 입력칸에 남아 이어 칠 수 있다 (WD-1771)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    // 첫 저장만 500, 다음은 200
    const payloads: unknown[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/5/columns/2',
      (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        payloads.push(route.request().postDataJSON());
        return route.fulfill({
          status: payloads.length === 1 ? 500 : 200,
          contentType: 'application/json',
          body: JSON.stringify(payloads.length === 1 ? { message: '저장 실패' } : {}),
        });
      },
    );

    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });

    const nameRow = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'name', exact: true }) });
    await nameRow.getByText('기본 키', { exact: true }).click();
    const input = nameRow.getByRole('textbox');
    await input.fill('새 설명');
    await input.press('Enter');

    await expect(page.getByText('저장 실패')).toBeVisible();
    await expect(input).toBeFocused();
    // 입력칸을 다시 누르지 않고 키보드로만 이어 친다
    await page.keyboard.type(' 추가');
    await page.keyboard.press('Enter');

    await expect(input).toHaveCount(0);
    expect(payloads).toEqual([{ description: '새 설명' }, { description: '새 설명 추가' }]);
  });

  /** 필드 탭을 열고, 설명 칸을 눌러 글을 치는 도우미를 돌려준다 */
  async function openFieldsTab(page: import('@playwright/test').Page) {
    await setupMocks(page);
    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });
    return async (column: string, text: string) => {
      const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: column, exact: true }) });
      await row.getByText('기본 키', { exact: true }).click();
      const input = page.getByRole('textbox', { name: `${column} 설명` });
      await input.fill(text);
      return input;
    };
  }

  /** 입력칸에서 Enter 로 저장을 보내고 응답을 붙잡아 둔다 — 돌려준 함수를 부르면 status 로 끝난다 */
  async function saveAndHold(input: import('@playwright/test').Locator, columnId: number, status: number) {
    const hold = await holdApi(input.page(), 'PUT', `/api/v1/datasets/5/columns/${columnId}`, status, { message: '저장 실패' });
    await input.press('Enter');
    await expect.poll(() => hold.requests.length).toBe(1);
    return hold.release;
  }

  // WD-1771 리뷰 후속: 두 칸의 저장이 겹칠 때 먼저 실패한 칸이 초점을 가져가면, 뒤에 실패한 칸을 고치려고 친 글이 엉뚱한 칸에 들어간다.
  test('두 칸의 저장이 겹쳐 차례로 실패해도 초점은 마지막으로 치던 칸에 남는다 (WD-1771)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const openAndType = await openFieldsTab(page);
    const inputA = await openAndType('name', 'A 설명');
    const failA = await saveAndHold(inputA, 2, 500);
    const inputB = await openAndType('amount', 'B 설명');
    const failB = await saveAndHold(inputB, 3, 500);
    await expect(inputB).not.toBeEditable();

    // A 가 먼저 실패해도 초점은 저장 중인 B 에 남고, B 까지 실패하면 B 를 이어 고친다
    failA();
    await expect(inputA).toBeEditable();
    await expect(inputB).toBeFocused();
    failB();
    await expect(inputB).toBeEditable();
    await expect(inputB).toBeFocused();
    await page.keyboard.type(' 추가');
    await expect(inputB).toHaveValue('B 설명 추가');
    await expect(inputA).toHaveValue('A 설명');

    // 실패로 남은 A 를 눌러 다시 저장했다가 또 실패하면, B 가 열려 있어도 초점은 치던 A 에 남는다
    await inputA.click();
    const failAgain = await saveAndHold(inputA, 2, 500);
    failAgain();
    await expect(inputA).toBeEditable();
    await expect(inputA).toBeFocused();
  });
});
