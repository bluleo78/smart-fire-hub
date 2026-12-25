import { createCategories, createColumn, createColumnStats, createDatasetDetail } from '../../factories/dataset.factory';
import { chip } from '../../fixtures/ai-fullscreen';
import { createPageResponse, mockApi, mockDeleteOnceThenNotFound } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { DUPLICATE_WINDOW_MS, expectSingleHeldRequest, holdApi, holdRequests } from '../../fixtures/hold-api';
import { expectSingleLine, expectWrapped } from '../../fixtures/long-name-layout';
import { expectLongValueTruncated } from '../../fixtures/table-layout';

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
    await amountRow.getByRole('button', { name: 'amount 삭제', exact: true }).click();
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제' });
    await confirm.dblclick();

    await expect(page.getByText('필드가 삭제되었습니다.')).toBeVisible();
    // 두 번째 클릭이 닿을 수 있는 시간(닫힘 애니메이션)이 끝난 뒤에 횟수를 본다 — 늦게 나가는 요청까지 잡는다.
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(del.requests).toEqual(['/api/v1/datasets/5/columns/3']);
    await expect(page.getByText('필드를 찾을 수 없습니다')).toHaveCount(0);

    // 가드는 창이 열릴 때마다 새로 시작한다 — 다시 열면 확인 버튼이 켜져 있다.
    await amountRow.getByRole('button', { name: 'amount 삭제', exact: true }).click();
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
    // 실패한 저장은 본 설명(expected)을 올리지 않는다 (WD-1953)
    const expected = { description: '기본 키' };
    expect(payloads).toEqual([
      { description: '새 설명', expected },
      { description: '새 설명 추가', expected },
    ]);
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

  async function openColumnsTab(page: import('@playwright/test').Page) {
    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });
  }

  /** name(컬럼 2) 행과 그 설명 칸의 버튼·입력 */
  function nameCell(page: import('@playwright/test').Page) {
    const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'name', exact: true }) });
    return {
      row,
      button: row.getByRole('button', { name: /^name 설명 편집/ }),
      input: row.getByRole('textbox', { name: 'name 설명' }),
    };
  }

  // WD-1790: 설명 칸이 onClick 만 있는 div 라 키보드로 닿지 않았다 — Tab 순서·초점 링·Space 기본 동작은 실제 브라우저에서만 잰다.
  test('키보드로 설명 칸에 가서 Enter·Space 로 편집을 연다 (WD-1790)', { tag: ['@input', '@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    // 말줄임·넘침을 함께 재도록 amount 에는 긴 설명(100자)을 준다
    const longDescription = '가'.repeat(100);
    await mockApi(page, 'GET', '/api/v1/datasets/5', {
      ...datasetDetail,
      columns: datasetDetail.columns.map((c) => (c.columnName === 'amount' ? { ...c, description: longDescription } : c)),
    });

    await openColumnsTab(page);
    const { row: nameRow, button: cellButton, input } = nameCell(page);

    // 설명 칸 바로 앞의 초점 받는 요소는 행 펼치기 버튼(행의 첫 버튼)이다
    await nameRow.getByRole('button').first().focus();
    await page.keyboard.press('Tab');
    await expect(cellButton).toBeFocused();
    await expect(cellButton).not.toHaveCSS('box-shadow', 'none');
    // 초점은 svg 가 아니라 버튼이 받는다 — 키보드로 닿아도 연필이 보여야 한다
    await expect(cellButton.locator('svg')).toHaveCSS('opacity', '1');

    await page.keyboard.press('Enter');
    await expect(input).toBeFocused();
    const before = await input.inputValue();

    await page.keyboard.press('Escape');
    await cellButton.focus();
    await page.keyboard.press('Space');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(before);
    await page.keyboard.press('Escape');

    // 긴 설명은 버튼이 돼도 한 줄로 말줄임되고 칸 밖으로 넘치지 않는다
    const longButton = page.getByRole('button', { name: `amount 설명 편집: ${longDescription}` });
    await expectLongValueTruncated(longButton.locator('span'), longDescription);
    const size = await longButton.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      width: el.getBoundingClientRect().width,
      height: el.getBoundingClientRect().height,
    }));
    expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth);
    expect(size.width).toBeLessThanOrEqual(320);
    // 한 줄이면서 디자인 시스템의 최소 클릭 영역(32px)이다
    expect(size.height).toBe(32);
  });

  // WD-1790: 닫힌 뒤의 초점 위치와 누르고 있는 Enter 의 반복 입력은 실제 브라우저의 초점·키 동작이라 여기서 잰다.
  test('Esc 로 닫거나 저장에 성공하면 초점이 그 설명 칸에 남는다 (WD-1790)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    await mockApi(page, 'PUT', '/api/v1/datasets/5/columns/2', {});
    await openColumnsTab(page);
    const { button, input } = nameCell(page);

    await button.focus();
    await page.keyboard.press('Enter');
    await expect(input).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();

    await page.keyboard.press('Enter');
    await input.fill('새 설명');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test('저장하는 동안 옮긴 초점은 빼앗지 않는다 (WD-1790)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const save = await holdApi(page, 'PUT', '/api/v1/datasets/5/columns/2', 200, {});
    await openColumnsTab(page);
    const { button, input } = nameCell(page);
    const addColumn = page.getByRole('button', { name: '필드 추가' });

    await button.click();
    await input.fill('새 설명');
    await input.press('Enter');
    // 저장 중 잠금이 disabled 든 readOnly 든 「고칠 수 없음」으로 본다
    await expect(input).not.toBeEditable();
    await addColumn.focus();
    save.release();

    await expect(input).toHaveCount(0);
    await expect(addColumn).toBeFocused();
  });

  test('편집 중 다른 칸을 열면 초점은 새 칸의 입력에 있다 (WD-1790)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    await openColumnsTab(page);
    const { button, input } = nameCell(page);

    await button.click();
    await expect(input).toBeFocused();
    await page.getByRole('button', { name: /^amount 설명 편집/ }).click();

    await expect(input).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'amount 설명' })).toBeFocused();
  });

  test('저장 중에 연 다른 칸을 닫은 뒤 앞 칸의 저장이 실패해도 초점이 닫은 칸에 남는다 (WD-1790)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const save = await holdApi(page, 'PUT', '/api/v1/datasets/5/columns/2', 500, { message: '저장할 수 없습니다' });
    await openColumnsTab(page);
    const { button, input } = nameCell(page);
    const otherButton = page.getByRole('button', { name: /^amount 설명 편집/ });

    await button.click();
    await input.fill('새 설명');
    await input.press('Enter');
    await expect(input).not.toBeEditable();
    await otherButton.click();
    await expect(page.getByRole('textbox', { name: 'amount 설명' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(otherButton).toBeFocused();

    save.release();
    // 실패한 칸은 친 글을 남긴 채 다시 고칠 수 있고, 초점은 사용자가 있던 칸에 그대로다
    await expect(input).toBeEditable();
    await expect(input).toHaveValue('새 설명');
    await expect(otherButton).toBeFocused();
  });

  test('Enter 를 누르고 있어도 열기·저장이 되풀이되지 않는다 (WD-1790)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const save = await holdApi(page, 'PUT', '/api/v1/datasets/5/columns/2', 200, {});
    await openColumnsTab(page);
    const { button, input } = nameCell(page);

    // up 없이 다시 down 하면 Playwright 는 repeat=true 인 keydown 을 보낸다
    await button.focus();
    await page.keyboard.down('Enter');
    await expect(input).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(input).toBeFocused();
    // 저장이 나갔다면 입력이 잠긴다 — 요청이 늦게 닿아 0건으로 보이는 거짓 통과를 막는다
    await expect(input).toBeEditable();
    expect(save.requests).toHaveLength(0);

    await input.fill('새 설명');
    await page.keyboard.down('Enter');
    save.release();
    await expect(button).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(input).toHaveCount(0);
    expect(save.requests).toHaveLength(1);
  });

  /**
   * 순서 저장을 기억해 상세 재조회가 마지막 순서로 답하는 상태 서버 (WD-1853). setupMocks 뒤에 부른다.
   * @returns 지금까지 받은 순서 저장 본문
   */
  async function mockReorderServer(page: import('@playwright/test').Page, detail = datasetDetail) {
    let columns = detail.columns;
    const payloads: { columnIds: number[] }[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/5',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...detail, columns }) });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/5/columns/reorder',
      (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        const payload = route.request().postDataJSON() as { columnIds: number[] };
        payloads.push(payload);
        columns = payload.columnIds.map((id) => columns.find((c) => c.id === id)!);
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      },
    );
    return payloads;
  }

  /** 필드명 칸으로 행을 찾아 「순서」 칸을 돌려준다 */
  function orderCell(page: import('@playwright/test').Page, column: string) {
    return page.getByRole('row').filter({ has: page.getByRole('cell', { name: column, exact: true }) }).getByRole('cell').nth(1);
  }

  // WD-1853: disabled 는 누른 버튼의 초점을 body 로 떨어뜨렸다 — 초점은 실제 브라우저에서만 잰다.
  test('키보드로 같은 필드를 잇달아 옮기고, 저장 중·맨 위에서도 초점이 그 버튼에 남는다 (WD-1853)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    const payloads = await mockReorderServer(page);
    const hold = await holdRequests(page, '/api/v1/datasets/5/columns/reorder', 'PUT');
    await openColumnsTab(page);
    const up = page.getByRole('button', { name: 'amount 위로 이동' });

    await up.focus();
    await page.keyboard.press('Enter');
    await expect.poll(hold.count).toBe(1);
    await expect(up).toHaveAttribute('aria-disabled', 'true');
    // Playwright 의 toBeDisabled 는 aria-disabled 도 disabled 로 보므로 실제 disabled 속성이 없는지 본다
    await expect(up).not.toHaveAttribute('disabled');
    await expect(up).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expectSingleHeldRequest(hold.count);

    hold.release();
    await expect(orderCell(page, 'amount')).toHaveText('2');
    await expect(up).not.toHaveAttribute('aria-disabled');
    await expect(up).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(orderCell(page, 'amount')).toHaveText('1');
    await expect.poll(() => payloads.length).toBe(2);
    await expect(up).toHaveAttribute('aria-disabled', 'true');
    await expect(up).toBeFocused();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(DUPLICATE_WINDOW_MS);
    expect(payloads).toEqual([{ columnIds: [1, 3, 2] }, { columnIds: [3, 1, 2] }]);
    await expect(up).toBeFocused();
  });

  /** 필드 40개짜리 긴 표를 1440×900 으로 연다 — 여러 번 옮기면 행이 화면 밖으로 나가는 크기 */
  async function openLongColumnsTab(page: import('@playwright/test').Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupMocks(page);
    await mockReorderServer(
      page,
      createDatasetDetail({
        id: 5,
        rowCount: 100,
        columns: Array.from({ length: 40 }, (_, i) =>
          createColumn({ id: i + 1, columnName: `field_${i + 1}`, displayName: `필드 ${i + 1}`, isPrimaryKey: false, columnOrder: i }),
        ),
      }),
    );
    // 탭을 누르지 않고 주소로 바로 연다 — 누르면 표가 보인 뒤에 늦게 끝난 주소 변경이 본문 스크롤을 0 으로 되돌려, 맞춰 둔 자리가 풀린다
    await page.goto('/data/datasets/5?tab=columns');
    await expect(page.getByRole('heading', { name: /필드 목록/ })).toBeVisible({ timeout: 10000 });
  }

  // WD-1853: React 는 옮긴 행의 초점을 되돌리지만 스크롤은 그대로 둔다 — 화면 안에 있는지는 실제 브라우저에서만 잰다.
  test('긴 표에서 여러 번 내려도 초점 있는 이동 버튼이 화면 안에 있다 (WD-1853)', { tag: ['@input', '@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    await openLongColumnsTab(page);
    const down = page.getByRole('button', { name: 'field_20 아래로 이동' });
    // 화면 맨 아래에 두고 시작한다 — 몇 번만 옮겨도 스크롤 없이는 화면 밖으로 나간다
    await down.evaluate((el) => el.scrollIntoView({ block: 'end' }));

    await down.focus();
    for (let i = 1; i <= 3; i += 1) {
      await page.keyboard.press('Enter');
      await expect(orderCell(page, 'field_20')).toHaveText(String(20 + i));
      await expect(down).not.toHaveAttribute('aria-disabled');
    }

    await expect(down).toBeFocused();
    await expect(down).toBeInViewport({ ratio: 1 });
  });

  // WD-1853: 본문 맨 위에는 AI 상태 칩이 고정돼 떠 있다 — 위로 옮긴 버튼이 그 높이에 멈추면 칩에 가린다.
  test('긴 표에서 여러 번 올려도 초점 있는 이동 버튼이 AI 상태 칩보다 아래에 있다 (WD-1853)', { tag: ['@input', '@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    await openLongColumnsTab(page);
    const up = page.getByRole('button', { name: 'field_20 위로 이동' });
    // 화면 맨 위에 두고 시작한다 — 몇 번만 옮겨도 스크롤 없이는 화면 밖으로 나간다
    await up.evaluate((el) => el.scrollIntoView({ block: 'start' }));

    await up.focus();
    for (let i = 1; i <= 3; i += 1) {
      await page.keyboard.press('Enter');
      await expect(orderCell(page, 'field_20')).toHaveText(String(20 - i));
      await expect(up).not.toHaveAttribute('aria-disabled');
    }

    await expect(up).toBeFocused();
    const chipBox = (await chip(page).boundingBox())!;
    const upBox = (await up.boundingBox())!;
    expect(upBox.y).toBeGreaterThanOrEqual(chipBox.y + chipBox.height);
  });

  // WD-1853 리뷰 후속: 스크롤은 옮긴 직후 한 번뿐이다 — 저장이 실패해 순서가 되돌아가도 그사이 사용자가 옮긴 화면을 끌고 오지 않는다.
  test('키보드로 옮긴 뒤 다른 곳을 보는 동안 저장이 실패해도 화면이 옛 버튼으로 끌려가지 않는다 (WD-1853)', { tag: ['@input', '@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    await openLongColumnsTab(page);
    const save = await holdApi(page, 'PUT', '/api/v1/datasets/5/columns/reorder', 500, { message: '저장 실패' });
    const down = page.getByRole('button', { name: 'field_30 아래로 이동' });
    await down.focus();
    await page.keyboard.press('Enter');
    await expect(orderCell(page, 'field_30')).toHaveText('31');
    const heading = page.getByRole('heading', { name: /^필드 목록/ });
    await heading.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    const before = (await heading.boundingBox())!.y;

    save.release();

    await expect(orderCell(page, 'field_30')).toHaveText('30');
    await expect(down).not.toHaveAttribute('aria-disabled');
    await expect(down).toBeFocused();
    expect((await heading.boundingBox())!.y).toBe(before);
  });

  // WD-1853 리뷰 후속: 위쪽 여백(scroll-mt-16) 안의 버튼은 보이는데도 화면 밖으로 여겨진다 — 마우스로 누를 때는 스크롤하지 않는다.
  test('화면 위쪽의 이동 버튼을 마우스로 눌러도 표가 스크롤되지 않는다 (WD-1853)', { tag: ['@input', '@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    await openLongColumnsTab(page);
    const up = page.getByRole('button', { name: 'field_20 위로 이동' });
    // 위에서 80px 자리에 둔다 — 한 칸(53px) 올라가면 화면 안이지만 여백(64px)보다 위다
    await up.evaluate((el) => {
      el.style.scrollMarginTop = '80px';
      el.scrollIntoView({ block: 'start' });
      el.style.scrollMarginTop = '';
    });

    // 이미 보이는 버튼이라 click 은 스크롤하지 않는다. 자리가 멎기를 기다렸다 눌러, 늦게 온 내용이 표를 밀어도 빗나가지 않는다
    await up.click();

    await expect(orderCell(page, 'field_20')).toHaveText('19');
    await expect(up).toBeFocused();
    await expect(up).toBeInViewport({ ratio: 1 });
    // 한 칸 올라간 자리(약 27px) 그대로다 — 스크롤했다면 여백 자리(약 64px)로 내려온다
    expect((await up.boundingBox())!.y).toBeLessThan(45);
  });

  // WD-1837: 초점을 쥔 버튼이 사라질 때의 초점과, 초점을 옮기며 표가 가로로 튀는지는 실제 브라우저에서만 잰다.
  test('통계 「다시 시도」를 눌러 버튼이 사라져도 초점은 펼치기 버튼에 있고 표는 옆으로 튀지 않는다 (WD-1837)', { tag: ['@input', '@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupMocks(page);
    // 다시 시도하기 전까지는 실패, 그 뒤는 위 목업의 통계
    let failing = true;
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/5/stats',
      (route) => (failing ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.fallback()),
    );
    await openColumnsTab(page);

    const toggle = page.getByRole('button', { name: 'name 통계 펼치기' });
    await toggle.click();
    const retry = page.getByRole('row').getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible();

    // 표를 오른쪽 끝까지 민 채 키보드로 다시 시도한다
    const scrollLeft = () =>
      toggle.evaluate((el) => {
        let box = el.parentElement;
        while (box && box.scrollWidth <= box.clientWidth) box = box.parentElement;
        return box?.scrollLeft ?? 0;
      });
    await toggle.evaluate((el) => {
      let box = el.parentElement;
      while (box && box.scrollWidth <= box.clientWidth) box = box.parentElement;
      box?.scrollTo({ left: box.scrollWidth, behavior: 'instant' });
    });
    await retry.focus();
    const before = await scrollLeft();
    expect(before).toBeGreaterThan(100);
    failing = false;
    await page.keyboard.press('Enter');

    await expect(page.getByText('상위 빈도 값')).toBeAttached();
    await expect(toggle).toBeFocused();
    expect(await scrollLeft()).toBe(before);
  });

  // WD-1871: 상위 빈도 값이 말줄임되면 뒷부분만 다른 값(파일 경로 등)이 같아 보인다 — 줄바꿈·3줄 자르기·칸 자리는 실제 브라우저에서만 잰다.
  test('펼친 통계의 상위 빈도 값은 긴 값을 줄바꿈해 구분되게 보이고, 막대·건수 자리는 그대로다 (WD-1871)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page);
    // 뒷부분만 다른 경로 둘, 3줄을 넘는 공백 없는 값, 짧은 값
    const paths = [
      { value: '/data/warehouse/seoul/2026/a.csv', count: 1234 },
      { value: '/data/warehouse/seoul/2026/b.csv', count: 900 },
    ];
    const veryLong = { value: '가'.repeat(300), count: 500 };
    const short = { value: 'Bob', count: 15 };
    const topValues = [...paths, veryLong, short];
    await mockApi(
      page,
      'GET',
      '/api/v1/datasets/5/stats',
      createColumnStats({ name: { totalCount: 3000, nullCount: 0, nullPercent: 0, distinctCount: 4, topValues } }),
    );
    await openColumnsTab(page);
    await page.getByRole('button', { name: 'name 통계 펼치기' }).click();
    await expect(page.getByText('상위 빈도 값')).toBeVisible();

    const cell = (value: string) => page.getByText(value, { exact: true });
    const measure = (value: string) =>
      cell(value).evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        width: el.getBoundingClientRect().width,
        height: el.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(el).lineHeight),
      }));

    // 경로는 가로로 넘치거나 잘리지 않고 끝까지 보인다
    for (const { value } of paths) {
      await expectWrapped(cell(value));
      const size = await measure(value);
      expect(size.scrollHeight).toBeLessThanOrEqual(size.clientHeight);
    }

    // 3줄을 넘는 값은 3줄에서 잘리고 title 로 전체를 본다
    await expectWrapped(cell(veryLong.value));
    const long = await measure(veryLong.value);
    expect(long.height).toBeLessThanOrEqual(long.lineHeight * 3 + 1);
    expect(long.scrollHeight).toBeGreaterThan(long.clientHeight);
    await expect(cell(veryLong.value)).toHaveAttribute('title', veryLong.value);

    // 짧은 값은 한 줄이고 값 칸 폭은 그대로다(w-32)
    await expectSingleLine(cell(short.value));
    expect((await measure(short.value)).width).toBe(128);

    // 값 길이와 무관하게 막대 왼쪽·건수 자리가 줄마다 같다
    const barLefts: number[] = [];
    const countLefts: number[] = [];
    for (const { value, count } of topValues) {
      const bar = cell(value).locator('xpath=following-sibling::*[1]');
      const countCell = cell(value).locator('xpath=following-sibling::*[2]');
      await expect(countCell).toHaveText(count.toLocaleString('en-US'));
      const barBox = (await bar.boundingBox())!;
      expect(barBox.height).toBe(16);
      barLefts.push(barBox.x);
      countLefts.push((await countCell.boundingBox())!.x);
    }
    expect(Math.max(...barLefts) - Math.min(...barLefts)).toBeLessThanOrEqual(1);
    expect(Math.max(...countLefts) - Math.min(...countLefts)).toBeLessThanOrEqual(1);
  });

  // WD-1881: 긴 숫자는 공백이 없어 좁은 칸에서 옆으로 넘친다 — 칸 폭과 줄바꿈은 실제 브라우저에서만 잰다.
  test('펼친 통계의 긴 숫자는 좁은 화면에서 칸 안에 다 보이고 짧은 숫자는 한 줄이다 (WD-1881)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await setupMocks(page);
    // 조회 전용에는 「작업」 열이 없어 표가, 따라서 펼친 통계 칸이 가장 좁다
    await grantDatasetPermissions(page, ['dataset:read', 'data:read']);
    const decimal = { dataType: 'DECIMAL', isPrimaryKey: false, description: null } as const;
    await mockApi(page, 'GET', '/api/v1/datasets/5', {
      ...datasetDetail,
      columns: [
        createColumn({ ...decimal, id: 3, columnName: 'amount', displayName: null, columnOrder: 0 }),
        createColumn({ ...decimal, id: 4, columnName: 'rate', displayName: null, columnOrder: 1 }),
      ],
    });
    const base = { dataType: 'DECIMAL', totalCount: 100, nullCount: 0, nullPercent: 0, distinctCount: 3, topValues: [], sampled: false };
    await mockApi(page, 'GET', '/api/v1/datasets/5/stats', [
      // DECIMAL(18,6) 이 만들 수 있는 가장 긴 값(20자)
      { ...base, columnName: 'amount', minValue: '-123456789012.123456', maxValue: '-123456789010.123456', avgValue: -123456789011.12346 },
      { ...base, columnName: 'rate', minValue: '10.000000', maxValue: '20.000000', avgValue: 15 },
    ]);
    await openColumnsTab(page);
    await expect(page.getByRole('columnheader', { name: '작업' })).toHaveCount(0);

    const value = (label: string) => page.getByText(label, { exact: true }).locator('xpath=following-sibling::*[1]');
    const labels = ['최솟값', '최댓값', '평균값'];

    await page.getByRole('button', { name: 'amount 통계 펼치기' }).click();
    await expect(value('평균값')).toHaveText('-123456789011.12');
    for (const label of labels) {
      await expectWrapped(value(label));
    }

    await page.getByRole('button', { name: 'rate 통계 펼치기' }).click();
    await expect(value('최솟값')).toHaveText('10.000000');
    await expectSingleLine(value('최솟값'));
  });
});
