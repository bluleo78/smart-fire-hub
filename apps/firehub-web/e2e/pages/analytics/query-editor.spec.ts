import { createQueryResult, createSavedQuery } from '../../factories/analytics.factory';
import {
  setupNewQueryEditorMocks,
  setupQueryEditorMocks,
  setupQueryExecuteMock,
} from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 에디터 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 에디터 페이지 UI를 검증한다.
 * - CodeMirror 에디터 내부 입력은 어렵기 때문에 페이지 레벨 UI 확인에 집중한다.
 */
test.describe('쿼리 에디터 페이지', () => {
  test('새 쿼리 에디터가 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 새 쿼리 에디터에서 필요한 스키마/폴더 API 모킹
    await setupNewQueryEditorMocks(page);

    await page.goto('/analytics/queries/new');

    // 툴바의 "새 쿼리" 텍스트 확인
    await expect(page.getByText('새 쿼리')).toBeVisible();

    // 저장 버튼과 실행 버튼이 존재하는지 확인
    await expect(page.getByRole('button', { name: '저장' })).toBeVisible();
    await expect(page.getByRole('button', { name: '실행' })).toBeVisible();
  });

  // 회귀 방지(#433): 툴바 제목이 <span> 이라 문서 개요에 heading 이 없던 결함.
  // 신규/기존 두 분기 모두 h1 을 정확히 1개만 내야 한다(중복 h1 도 회귀).
  // WD-420: CodeMirror 의 실제 입력 요소(role=textbox)에 이름이 없어 스크린리더가 「편집 가능한 텍스트」로만 읽던 결함.
  test('SQL 편집 칸이 이름 있는 textbox 로 노출된다 (WD-420)', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await page.goto('/analytics/queries/new');

    const editor = page.getByRole('textbox', { name: 'SQL 쿼리 편집' });
    await expect(editor).toBeVisible();
    await expect(editor).toHaveAttribute('aria-multiline', 'true');
  });

  test('툴바 제목이 h1 heading 으로 렌더된다 (#433)', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await page.goto('/analytics/queries/new');

    const newH1 = page.getByRole('heading', { level: 1 });
    await expect(newH1).toHaveCount(1);
    await expect(newH1).toHaveText('새 쿼리');

    await setupQueryEditorMocks(page, 1);
    await page.goto('/analytics/queries/1');

    const savedH1 = page.getByRole('heading', { level: 1 });
    await expect(savedH1).toHaveCount(1);
    await expect(savedH1).toHaveText('테스트 쿼리');
  });

  test('기존 쿼리 로드 시 쿼리 이름이 툴바에 표시된다', async ({ authenticatedPage: page }) => {
    // 기존 쿼리 ID=1 관련 API 모킹
    await setupQueryEditorMocks(page, 1);

    await page.goto('/analytics/queries/1');

    // 쿼리 이름이 툴바에 표시되는지 확인
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    // 저장 버튼과 실행 버튼이 모두 존재하는지 확인 (정상 로드 검증)
    await expect(page.getByRole('button', { name: '저장' })).toBeVisible();
    await expect(page.getByRole('button', { name: '실행' })).toBeVisible();
  });

  test('스키마 탐색기 "테이블 목록" 패널이 표시된다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);

    await page.goto('/analytics/queries/1');

    // 스키마 탐색기 패널 헤더 확인
    await expect(page.getByText('테이블 목록')).toBeVisible();

    // createSchemaInfo()에 정의된 테이블 이름이 스키마 탐색기에 렌더링되는지 확인
    // test_table이 두 곳에서 렌더링될 수 있으므로 (스키마 패널 + CodeMirror) .first() 사용
    await expect(page.getByText('test_table').first()).toBeVisible();
    await expect(page.getByText('another_table').first()).toBeVisible();
  });

  test('기존 쿼리 에디터에서 실행 버튼 클릭 시 결과 테이블이 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 기존 쿼리 에디터 모킹 (sqlText가 채워진 쿼리 로드됨)
    await setupQueryEditorMocks(page, 1);
    // ad-hoc 쿼리 실행 결과 모킹 — columns: ['id','name','value'], rows 2개, executionTimeMs: 42
    await setupQueryExecuteMock(page);

    await page.goto('/analytics/queries/1');

    // 쿼리가 정상 로드되었는지 먼저 확인
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    // 실행 버튼이 활성화 상태인지 확인 (SQL이 채워져 있으므로 disabled 해제됨)
    const runButton = page.getByRole('button', { name: '실행' });
    await expect(runButton).toBeVisible();
    await expect(runButton).not.toBeDisabled();

    // 실행 버튼 클릭 — POST /api/v1/analytics/queries/execute 호출
    await runButton.click();

    // 결과 테이블에 컬럼 헤더가 렌더링되는지 확인
    // createQueryResult()의 columns: ['id', 'name', 'value']
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'name' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'value' })).toBeVisible();

    // 결과 테이블에 셀 데이터가 렌더링되는지 확인
    // rows: [{id:1, name:'항목 1', value:100}, {id:2, name:'항목 2', value:200}]
    await expect(page.getByRole('cell', { name: '항목 1' })).toBeVisible();
    // '100'은 CodeMirror span과 테이블 cell 양쪽에서 나타날 수 있으므로 cell 역할로 한정
    await expect(page.getByRole('cell', { name: '100' })).toBeVisible();

    // 실행 시간 표시 확인 — executionTimeMs: 42 (배지 또는 요약 텍스트 둘 다 허용)
    await expect(page.getByText(/42\s*ms/).first()).toBeVisible();
  });

  test('목록으로 돌아가기 버튼이 존재한다', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);

    await page.goto('/analytics/queries/new');

    // 툴바의 뒤로가기 버튼 (ArrowLeft icon, ghost/icon 버튼)
    const backButton = page.getByRole('button').filter({ has: page.locator('svg') }).first();
    await expect(backButton).toBeVisible();
  });

  test('쿼리 실행 후 내보내기 드롭다운이 표시되고 CSV 내보내기 API가 호출된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    // rows가 있는 SELECT 결과 모킹
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({ queryType: 'SELECT', rows: [{ id: 1, name: '항목 1', value: 100 }] }),
    );

    // 내보내기 API 모킹 (blob 응답) — S4: 화면 rows 가 아니라 실행 기록 id(runId) 경로 + 형식만 보낸다
    let exportCalled = false;
    let exportPayload: unknown = null;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/runs/run-test-1/export',
      (route) => {
        if (route.request().method() === 'POST') {
          exportCalled = true;
          exportPayload = route.request().postDataJSON();
          return route.fulfill({
            status: 200,
            contentType: 'text/csv',
            body: 'id,name,value\n1,항목 1,100',
          });
        }
        return route.fallback();
      },
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    // 쿼리 실행
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();

    // 내보내기 드롭다운이 나타나야 함 (rows.length > 0 조건)
    await expect(page.getByRole('button', { name: '내보내기' })).toBeVisible();

    // 드롭다운 열기
    await page.getByRole('button', { name: '내보내기' }).click();

    // "CSV로 내보내기" 메뉴 아이템 클릭
    await page.getByRole('menuitem', { name: 'CSV로 내보내기' }).click();

    // 내보내기 API 호출 검증 — 본문은 형식뿐(rows·columnNames 를 싣지 않는다)
    await expect.poll(() => exportCalled).toBe(true);
    expect(exportPayload).toEqual({ format: 'CSV' });
  });

  test('쿼리 실행 오류 시 에러 메시지가 결과 영역에 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    // 오류를 포함한 실행 결과 모킹
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({
        error: 'column "unknown_col" does not exist',
        queryType: 'SELECT',
        rows: [],
        columns: [],
      }),
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '실행' }).click();

    // 에러 메시지가 표시되어야 함
    await expect(page.getByText('column "unknown_col" does not exist')).toBeVisible();

    // 오류 상태에서는 내보내기 버튼이 표시되지 않아야 함
    await expect(page.getByRole('button', { name: '내보내기' })).not.toBeVisible();
  });

  // 토스트는 4초면 없어져 실패 흔적이 사라지고, 이전 결과가 방금 SQL 의 결과처럼 보이던 결함(WD-1189) —
  // 이제 「쿼리 오류」 패널에 서버 문구가 남고 이전 행은 사라진다.
  test('SQL 열람 거부(403) 시 실패가 결과 영역의 오류 패널로 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/execute', createQueryResult());

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('cell', { name: '항목 1' })).toBeVisible();

    // 같은 SQL 을 다시 실행했는데 그 사이 열람 권한을 잃은 경우
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      {
        status: 403,
        code: 'DATASET_SQL_ACCESS_DENIED',
        message: '쿼리가 참조하는 테이블 중 열람할 수 없거나 확인할 수 없는 테이블이 있습니다.',
      },
      { status: 403 },
    );
    await page.getByRole('button', { name: '실행' }).click();

    // 0) 거부 토스트가 뜬다 — 오류 패널과 함께 남는 것이 계약의 절반이다(토스트만 남던 옛 동작과의 차이)
    await expect(
      page
        .locator('[data-sonner-toast]')
        .filter({ hasText: '쿼리가 참조하는 테이블 중 열람할 수 없거나 확인할 수 없는 테이블이 있습니다.' }),
    ).toBeVisible();
    // 1) 실패가 결과 영역의 「쿼리 오류」 패널로 남는다
    await expect(page.getByText('쿼리 오류')).toBeVisible();
    // 2) 이전 실행의 성공 결과 행은 남지 않는다
    await expect(page.getByRole('cell', { name: '항목 1' })).toHaveCount(0);
    // 2-2) 오류 결과에는 행·실행 시간 뱃지와 내보내기 버튼이 뜨지 않는다 — HTTP 200 + error 오류와 같은 형태인지 함께 본다
    await expect(page.getByText('0ms', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '내보내기' })).not.toBeVisible();
    // 3) 토스트가 모두 사라진 뒤에도 오류 문구는 화면에 남아 있어야 한다
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 8000 });
    await expect(
      page.getByText('쿼리가 참조하는 테이블 중 열람할 수 없거나 확인할 수 없는 테이블이 있습니다.'),
    ).toBeVisible();
  });

  test('공유 쿼리에는 "공유됨" 뱃지가 표시된다', async ({ authenticatedPage: page }) => {
    // isShared: true 쿼리 모킹
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries/1',
      createSavedQuery({ id: 1, isShared: true }),
    );
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);

    await page.goto('/analytics/queries/1');

    // "공유됨" 뱃지 확인
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '공유됨' })).toBeVisible();
  });

  test('새 쿼리 저장 다이얼로그 — 저장 버튼 클릭 시 POST API가 호출된다', { tag: '@smoke' }, async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);

    // POST /api/v1/analytics/queries 모킹 (저장 성공)
    const savedQuery = createSavedQuery({ id: 99, name: '내 새 쿼리' });
    const cap = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries',
      savedQuery,
      { capture: true },
    );

    // SQL이 채워진 상태로 이동해야 클라이언트 검증을 통과하여 저장 API가 호출된다 (이슈 #195)
    await page.goto('/analytics/queries/new?sql=' + encodeURIComponent('SELECT 1'));
    await expect(page.getByText('새 쿼리')).toBeVisible();

    // 저장 버튼 클릭 → 다이얼로그 열기
    await page.getByRole('button', { name: '저장' }).click();

    // 다이얼로그가 열려야 한다
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('heading', { name: '새 쿼리' })).toBeVisible();

    // 이름 입력란에 기본값 "새 쿼리"가 채워져 있어야 한다
    const nameInput = page.getByRole('textbox', { name: '이름', exact: true });
    await expect(nameInput).toBeVisible();

    // 이름을 변경
    await nameInput.clear();
    await nameInput.fill('내 새 쿼리');

    // 공유 토글 on
    await page.getByLabel('공유 쿼리').click();

    // 다이얼로그의 저장 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();

    // POST API가 호출되었는지 확인
    const req = await cap.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '내 새 쿼리',
      isShared: true,
    });
  });

  /**
   * WD-1357 — 새 쿼리 저장 창은 제출 버튼 「만들기」·WD-516 표와 같은 동사로 제목 「새 쿼리」·설명 「만듭니다」를 쓴다.
   */
  test('새 쿼리 저장 창 — 제목 「새 쿼리」·설명 「만듭니다」·제출 「만들기」 (WD-1357)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);
    await page.goto('/analytics/queries/new?sql=' + encodeURIComponent('SELECT 1'));

    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '새 쿼리' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('쿼리 이름과 설정을 입력하여 만듭니다.')).toBeAttached();
    await expect(dialog.getByRole('button', { name: '만들기' })).toBeVisible();
  });

  test('기존 쿼리 저장 창 — 제목 「쿼리 수정」·제출 「저장」 유지 (WD-1357)', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await page.goto('/analytics/queries/1');
    // 수정 모드 여부는 URL 의 id 로만 정해진다 — 여기서는 저장된 쿼리가 화면에 그려질 때까지 기다려 렌더 전에 눌러 생기는 경쟁만 피한다
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '쿼리 수정' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('쿼리 설정을 수정하여 저장합니다.')).toBeAttached();
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeVisible();
  });

  test('기존 쿼리 수정 다이얼로그 — 수정 버튼 클릭 시 PUT API가 호출된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);

    // PUT /api/v1/analytics/queries/1 모킹 (수정 성공)
    const updatedQuery = createSavedQuery({ id: 1, name: '수정된 쿼리' });
    const cap = await mockApi(
      page,
      'PUT',
      '/api/v1/analytics/queries/1',
      updatedQuery,
      { capture: true },
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    // 저장 버튼 클릭 → 수정 다이얼로그 열기
    await page.getByRole('button', { name: '저장' }).click();

    // 다이얼로그 제목이 "쿼리 수정"이어야 한다
    await expect(page.getByRole('heading', { name: '쿼리 수정' })).toBeVisible();

    // 이름 입력란에 기존 이름이 채워져 있어야 한다
    const nameInput = page.getByRole('textbox', { name: '이름', exact: true });
    await expect(nameInput).toHaveValue('테스트 쿼리');

    // 이름 변경
    await nameInput.clear();
    await nameInput.fill('수정된 쿼리');

    // 수정 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();

    // PUT API가 호출되었는지 확인
    const req = await cap.waitForRequest();
    expect(req.payload).toMatchObject({ name: '수정된 쿼리' });
  });

  test('기존 쿼리 설명을 지우고 "폴더 없음"으로 옮기면 빈 문자열로 전송된다 (WD-197)', async ({
    authenticatedPage: page,
  }) => {
    // 지운 설명·"폴더 없음"을 undefined/null 로 보내면 서버가 "변경 없음"으로 보고 옛 값을 남긴다.
    await setupQueryEditorMocks(page, 1);
    // 폴더에 들어 있는 쿼리로 덮어쓴다(나중에 등록한 route 가 먼저 처리된다).
    await mockApi(page, 'GET', '/api/v1/analytics/queries/1', createSavedQuery({ id: 1, folder: '보고서' }));
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', ['보고서']);
    const cap = await mockApi(
      page,
      'PUT',
      '/api/v1/analytics/queries/1',
      createSavedQuery({ id: 1, description: null, folder: null }),
      { capture: true },
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('heading', { name: '쿼리 수정' })).toBeVisible();

    const descInput = page.getByRole('dialog').getByLabel('설명');
    await expect(descInput).toHaveValue('테스트용 저장 쿼리');
    await descInput.fill('');
    await page.getByRole('dialog').getByLabel('폴더').click();
    await page.getByRole('option', { name: '폴더 없음' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();

    const req = await cap.waitForRequest();
    expect(req.payload).toMatchObject({ description: '', folder: '' });
  });

  test('스키마 탐색기 테이블 클릭 시 컬럼 목록이 펼쳐진다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);

    await page.goto('/analytics/queries/1');

    // test_table 행 확인
    await expect(page.getByText('test_table').first()).toBeVisible();

    // 테이블 버튼 클릭 — toggleTable 호출로 컬럼 목록 펼침
    await page.getByText('test_table').first().click();

    // 컬럼명이 표시되어야 한다 (createSchemaInfo 기준: id, name 컬럼)
    // 컬럼 행은 pl-7 영역 안에 렌더링된다
    await expect(page.getByText('ID').first()).toBeVisible();
    await expect(page.getByText('이름').first()).toBeVisible();
  });

  test('저장 다이얼로그에서 폴더 선택 — 폴더 목록이 표시되고 선택값이 payload에 포함된다', async ({
    authenticatedPage: page,
  }) => {
    // 폴더 목록이 있는 새 쿼리 에디터 모킹
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', ['업무용', '분석용', '공유']);

    const savedQuery = createSavedQuery({ id: 50, name: '폴더 테스트 쿼리', folder: '업무용' });
    const cap = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries',
      savedQuery,
      { capture: true },
    );

    // SQL이 채워진 상태로 이동해야 클라이언트 검증을 통과하여 저장 API가 호출된다 (이슈 #195)
    await page.goto('/analytics/queries/new?sql=' + encodeURIComponent('SELECT 1'));
    await expect(page.getByText('새 쿼리')).toBeVisible();

    // 저장 버튼 클릭 → 다이얼로그 열기
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 폴더 Select 트리거 클릭
    await page.getByRole('dialog').getByLabel('폴더').click();

    // 폴더 옵션이 표시되어야 한다
    await expect(page.getByRole('option', { name: '업무용' })).toBeVisible();
    await expect(page.getByRole('option', { name: '분석용' })).toBeVisible();

    // '업무용' 폴더 선택
    await page.getByRole('option', { name: '업무용' }).click();

    // 저장 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();

    // POST payload에 folder가 포함되는지 검증
    const req = await cap.waitForRequest();
    expect(req.payload).toMatchObject({ folder: '업무용' });
  });

  test('폴더 목록에 빈 폴더가 섞여 와도 저장 대화상자 폴더 칸을 열 수 있다 (WD-889)', async ({
    authenticatedPage: page,
  }) => {
    // 옛 서버·캐시가 "" / 공백 / Cf(U+200B) 폴더를 돌려줘도 Radix SelectItem 빈 value 예외가 나면 안 된다
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', ['', '  ', '\u200B', '운영']);

    await page.goto('/analytics/queries/new?sql=' + encodeURIComponent('SELECT 1'));
    await expect(page.getByText('새 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    await page.getByRole('dialog').getByLabel('폴더').click();

    await expect(page.getByRole('option', { name: '운영', exact: true })).toBeVisible();
    // 「폴더 없음」 + 「운영」 만 있어야 한다 (빈 이름 option 없음)
    await expect(page.getByRole('option')).toHaveCount(2);
    await expect(page.getByText('페이지를 불러오는 중 문제가 발생했습니다')).toHaveCount(0);
  });

  test('공백만 있는 옛 폴더 쿼리를 열면 폴더 뱃지가 없고 저장 대화상자 폴더 칸은 「폴더 없음」이다 (WD-889)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/queries/1', createSavedQuery({ id: 1, folder: '   ' }));
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', ['운영']);

    await page.goto('/analytics/queries/1');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('테스트 쿼리');
    // 툴바에는 「공유됨」 같은 다른 뱃지도 없는 쿼리라 뱃지가 하나도 없어야 한다
    await expect(page.locator('[data-slot="badge"]')).toHaveCount(0);

    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    // WD-1517: 콤보박스는 폴더가 없으면(값 '') 「폴더 없음」 대신 안내 문구를 칸에 보인다
    await expect(page.getByRole('dialog').getByLabel('폴더')).toHaveText('폴더 선택 (선택사항)');
  });

  test('Cf 만인 옛 폴더 쿼리를 열어 저장하면 folder 를 빈 값으로 보내 400 이 나지 않는다 (WD-1103)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/queries/1', createSavedQuery({ id: 1, folder: '\u200B' }));
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', ['운영']);
    const cap = await mockApi(page, 'PUT', '/api/v1/analytics/queries/1', createSavedQuery({ id: 1, folder: null }), { capture: true });

    await page.goto('/analytics/queries/1');
    // 쿼리가 로드되기 전에 뱃지 0 을 단언하면 로드 전부터 통과해 버리므로 제목이 보일 때까지 기다린다
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('테스트 쿼리');
    await expect(page.locator('[data-slot="badge"]')).toHaveCount(0); // 폴더 뱃지 없음

    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    // WD-1517: 콤보박스는 폴더가 없으면(값 '') 「폴더 없음」 대신 안내 문구를 칸에 보인다
    await expect(page.getByRole('dialog').getByLabel('폴더')).toHaveText('폴더 선택 (선택사항)');
    await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();

    const req = await cap.waitForRequest();
    expect(req.payload).toMatchObject({ folder: '' });
  });

  test('스키마 탐색기 — 테이블 숨기기/보기 토글', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);

    await page.goto('/analytics/queries/1');

    // 기본적으로 사이드바가 열려 있으므로 "테이블 숨기기" 버튼이 표시된다
    const hideButton = page.getByRole('button', { name: '테이블 숨기기' });
    await expect(hideButton).toBeVisible();

    // 클릭하면 "테이블 보기"로 전환된다
    await hideButton.click();
    await expect(page.getByRole('button', { name: '테이블 보기' })).toBeVisible();

    // 다시 클릭하면 "테이블 숨기기"로 복귀한다
    await page.getByRole('button', { name: '테이블 보기' }).click();
    await expect(page.getByRole('button', { name: '테이블 숨기기' })).toBeVisible();
  });

  test('비SELECT 쿼리 실행 결과 — 영향받은 행 수가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    // DML 쿼리 결과 모킹 (queryType != SELECT, columns 없음)
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({
        queryType: 'UPDATE',
        columns: [],
        rows: [],
        affectedRows: 5,
        executionTimeMs: 12,
      }),
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '실행' }).click();

    // DML 결과: "N개 행이 처리되었습니다." 메시지 확인
    // WD-1264: sr-only status 에도 같은 문구가 있어 화면 결과 영역(region)으로 좁힌다
    await expect(page.getByRole('region', { name: '쿼리 결과' }).getByText(/5개 행이 처리되었습니다/)).toBeVisible();
  });

  /**
   * 회귀 테스트 — WD-1190
   * 0행 SELECT 는 서버가 컬럼명을 내려도 헤더만 있는 빈 표 대신 빈 상태 안내를 보여야 한다.
   */
  test('0행 SELECT 결과는 빈 상태 안내를 보인다 (WD-1190)', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({ queryType: 'SELECT', columns: ['seq'], rows: [], totalRows: 0 }),
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();

    await expect(page.getByRole('region', { name: '쿼리 결과' }).getByText('결과가 없습니다.')).toBeVisible();
    await expect(page.locator('thead')).toHaveCount(0);
  });

  /**
   * 회귀 테스트 — WD-1075
   * ResultTable 을 memo 로 감쌌으므로, SQL 을 고쳐도 이전 결과가 그대로 남고(재렌더로 지워지지 않음)
   * 다시 실행하면 새 응답 행이 옛 행을 대체해야 한다(낡은 데이터가 남지 않음).
   */
  test('SQL 을 고쳐도 이전 결과가 유지되고, 다시 실행하면 새 결과가 옛 결과를 대체한다 (WD-1075)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);

    // 실행 순서대로 돌려줄 행 — 첫 실행은 [0], 두 번째 실행은 [1]
    const rows = [
      { id: 1, name: '첫 결과 행' },
      { id: 9, name: '두번째 결과 행' },
    ];
    const payloads: unknown[] = [];
    await page.route('**/api/v1/analytics/queries/execute', (route) => {
      const body = createQueryResult({
        columns: ['id', 'name'],
        rows: [rows[payloads.length]],
        totalRows: 1,
      });
      payloads.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });

    await page.goto('/analytics/queries/new');
    await page.locator('.cm-content').click();
    await page.keyboard.type('SELECT 1');
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByText('첫 결과 행')).toBeVisible();

    // SQL 편집 — 페이지가 다시 그려져도 이전 결과 표는 그대로여야 한다
    // 실행 버튼을 눌러 포커스가 옮겨졌으므로 편집기를 다시 눌러 끝에 이어 쓴다
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' + 1');
    await expect(page.getByText('미저장 변경사항')).toBeVisible();
    await expect(page.getByText('첫 결과 행')).toBeVisible();

    // 다시 실행 — 새 응답이 옛 행을 대체하고, 요청에는 고친 SQL 이 실린다
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByText('두번째 결과 행')).toBeVisible();
    await expect(page.getByText('첫 결과 행')).toHaveCount(0);
    expect(payloads).toHaveLength(2);
    expect(payloads[1]).toMatchObject({ sql: 'SELECT 1 + 1' });
  });

  /**
   * 회귀 테스트: 쿼리 결과 테이블에서 null 값이 'NULL' 텍스트가 아닌 dash('-')로 표시된다 (refs #13)
   */
  test('쿼리 결과 테이블에서 null 값은 NULL 텍스트가 아닌 dash(-)로 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);

    // null 값이 포함된 결과 모킹 — ad-hoc execute 엔드포인트 사용 (QueryEditorPage가 executeAdhoc 호출)
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({
        queryType: 'SELECT',
        columns: ['id', 'name', 'value'],
        rows: [
          { id: 1, name: null, value: 100 },
          { id: 2, name: '항목 2', value: null },
        ],
        totalRows: 2,
      }),
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();

    await page.getByRole('button', { name: '실행' }).click();

    // null 값이 있는 셀이 렌더링될 때까지 대기
    await expect(page.getByText('항목 2')).toBeVisible();

    // null 값 셀에 'NULL' 텍스트가 없어야 한다 (회귀 검증)
    await expect(page.getByText('NULL')).not.toBeVisible();

    // null 값은 dash('-')로 표시되어야 한다
    const dashCells = page.locator('span.italic.text-xs').filter({ hasText: '-' });
    await expect(dashCells.first()).toBeVisible();
  });

  /**
   * 회귀 테스트 — WD-105
   * 서버는 rows 의 NUMERIC·BIGINT 를 JSON 숫자로 보내므로(차트·대시보드가 숫자로 쓴다) 브라우저 파서가 double 로 깎는다.
   * 깎이는 칸만 exactValues 에 원문이 함께 오고, 결과 표는 그 칸에 원문을 그대로 보여야 한다.
   * 본문은 실제 서버 JSON 처럼 원문 자릿수 숫자 리터럴을 그대로 담은 문자열로 보낸다 — JS 객체로 만들면 테스트 코드에서 이미 깎인다.
   */
  test('결과 표는 정밀도를 잃는 칸에 exactValues 원문을 보이고 깎인 숫자는 보이지 않는다 (WD-105)', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    const body = `{
      "queryType": "SELECT",
      "columns": ["dec", "neg", "big", "arr", "plain"],
      "rows": [
        {"dec": 123456789012.123456, "neg": -987654321098.000001, "big": 9007199254740993,
         "arr": [123456789012.123456, null], "plain": 1.5},
        {"dec": 2.5, "neg": -1, "big": 42, "arr": [1, 2], "plain": null}
      ],
      "affectedRows": 2, "executionTimeMs": 5, "totalRows": 2, "truncated": false, "error": null,
      "exportAllowed": true, "runId": "run-wd105",
      "exactValues": {"0": {"dec": "123456789012.123456", "neg": "-987654321098.000001",
        "big": "9007199254740993", "arr": "[123456789012.123456,null]"}}
    }`;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/execute',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body }),
    );

    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();

    const table = page.getByRole('table');
    // 원문이 그대로(쉼표·반올림 없이) 보이고, title(마우스 올림)도 원문이다
    for (const exact of [
      '123456789012.123456',
      '-987654321098.000001',
      '9007199254740993',
      '[123456789012.123456,null]',
    ]) {
      const cell = table.getByRole('cell', { name: exact, exact: true });
      await expect(cell).toBeVisible();
      await expect(cell).toHaveAttribute('title', exact);
    }
    // 브라우저 double 로 깎인 값은 어디에도 보이지 않는다
    for (const truncated of ['123456789012.12346', '-987654321098', '9007199254740992', '[123456789012.12346,null]']) {
      await expect(table.getByRole('cell', { name: truncated, exact: true })).toHaveCount(0);
    }
    // 원문이 없는 칸·행은 기존처럼 rows 값을 그린다(숫자·배열·null)
    await expect(table.getByRole('cell', { name: '1.5', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: '2.5', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: '42', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: '[1,2]', exact: true })).toBeVisible();
    await expect(table.locator('span.italic.text-xs').filter({ hasText: '-' })).toHaveCount(1);
  });

  /**
   * 회귀 테스트 — 이슈 #21
   * 존재하지 않는 쿼리 ID 접근 시 빈 에디터 대신 에러 안내가 표시되어야 한다.
   */
  test('존재하지 않는 쿼리 ID 접근 시 에러 안내와 목록 이동 버튼이 표시된다', async ({
    authenticatedPage: page,
  }) => {
    // 쿼리 API가 404를 반환하도록 모킹 (스키마·폴더도 필요)
    await mockApi(page, 'GET', '/api/v1/analytics/queries/99999', { message: 'Not found' }, { status: 404 });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);

    await page.goto('/analytics/queries/99999');

    // 에러 안내 메시지가 표시되어야 한다
    await expect(page.getByText('쿼리를 찾을 수 없습니다.')).toBeVisible();

    // 목록으로 이동 버튼이 표시되어야 한다
    await expect(page.getByRole('button', { name: '목록으로' })).toBeVisible();

    // 빈 쿼리 에디터("새 쿼리")는 표시되지 않아야 한다 (회귀 방지)
    await expect(page.getByText('새 쿼리')).not.toBeVisible();
  });

  test('존재하지 않는 쿼리에서 목록으로 버튼 클릭 시 쿼리 목록 페이지로 이동한다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/queries/99999', { message: 'Not found' }, { status: 404 });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
    await mockApi(page, 'GET', '/api/v1/analytics/queries', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });

    await page.goto('/analytics/queries/99999');

    await page.getByRole('button', { name: '목록으로' }).click();

    // 쿼리 목록 페이지로 이동되어야 한다
    await expect(page).toHaveURL('/analytics/queries');
  });

  /**
   * 회귀 테스트 — 이슈 #57
   * SQL 입력 후 뒤로가기 클릭 시 저장 확인 다이얼로그 없이 변경사항이 소실되는 문제.
   * isDirty 상태 + 뒤로가기 버튼 onClick 인터셉트 + AlertDialog로 이탈 전 사용자 확인.
   *
   * 주의: CodeMirror 에디터 내부 입력은 .cm-content를 클릭한 뒤 keyboard.type으로 수행한다.
   * (Playwright의 fill은 contenteditable에 동작하지 않음)
   */
  test.describe('이슈 #57 — 미저장 변경 이탈 가드', () => {
    test('변경 사항이 없으면 뒤로가기 클릭 시 즉시 목록으로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupQueryEditorMocks(page, 1);
      // 목록 이동 후 렌더링용 빈 쿼리 목록 응답
      await mockApi(page, 'GET', '/api/v1/analytics/queries', {
        content: [],
        page: 0,
        size: 20,
        totalElements: 0,
        totalPages: 0,
      });

      await page.goto('/analytics/queries/1');
      await expect(page.getByText('테스트 쿼리')).toBeVisible();

      // 미저장 표시는 없어야 한다 (초기 로드는 dirty가 아님)
      await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

      // 뒤로가기 버튼 클릭 (aria-label로 안정적으로 식별)
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      // 다이얼로그 없이 즉시 이동
      await expect(page).toHaveURL('/analytics/queries');
    });

    test('SQL 입력 후 뒤로가기 클릭 시 이탈 확인 다이얼로그가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewQueryEditorMocks(page);

      await page.goto('/analytics/queries/new');
      await expect(page.getByText('새 쿼리')).toBeVisible();

      // SQL 입력 → CodeMirror onChange → markDirty
      await page.locator('.cm-content').click();
      await page.keyboard.type('SELECT 1');

      // 미저장 변경사항 인디케이터 표시
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      // 뒤로가기 클릭 → AlertDialog 표시
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      await expect(
        page.getByRole('heading', { name: '저장하지 않은 변경사항' }),
      ).toBeVisible();
      await expect(
        page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?'),
      ).toBeVisible();

      // URL이 변경되지 않아야 함 (아직 차단된 상태)
      await expect(page).toHaveURL('/analytics/queries/new');
    });

    test('이탈 확인 다이얼로그에서 취소를 누르면 페이지에 머무른다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewQueryEditorMocks(page);

      await page.goto('/analytics/queries/new');
      await expect(page.getByText('새 쿼리')).toBeVisible();

      await page.locator('.cm-content').click();
      await page.keyboard.type('SELECT 1');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      // AlertDialog 내 '취소' 버튼 클릭
      await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();

      // 다이얼로그 닫힘 + 페이지 유지 + 변경사항 보존
      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL('/analytics/queries/new');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();
    });

    test('이탈 확인 다이얼로그에서 이탈을 누르면 쿼리 목록으로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewQueryEditorMocks(page);
      await mockApi(page, 'GET', '/api/v1/analytics/queries', {
        content: [],
        page: 0,
        size: 20,
        totalElements: 0,
        totalPages: 0,
      });

      await page.goto('/analytics/queries/new');
      await expect(page.getByText('새 쿼리')).toBeVisible();

      await page.locator('.cm-content').click();
      await page.keyboard.type('SELECT 1');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      // '이탈' 버튼 클릭 → navigate('/analytics/queries')
      await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

      // 쿼리 목록으로 이동
      await expect(page).toHaveURL('/analytics/queries');
    });

    test('새 쿼리 저장 후 뒤로가기 클릭 시 다이얼로그 없이 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewQueryEditorMocks(page);
      // 저장 성공 후 navigate(`/analytics/queries/${created.id}`) → savedQuery 조회 모킹 필요
      await mockApi(page, 'POST', '/api/v1/analytics/queries', createSavedQuery({ id: 99, name: '새 쿼리' }));
      await mockApi(page, 'GET', '/api/v1/analytics/queries/99', createSavedQuery({ id: 99, name: '새 쿼리' }));
      await mockApi(page, 'GET', '/api/v1/analytics/queries', {
        content: [],
        page: 0,
        size: 20,
        totalElements: 0,
        totalPages: 0,
      });

      await page.goto('/analytics/queries/new');
      await expect(page.getByText('새 쿼리')).toBeVisible();

      // SQL 입력 → dirty
      await page.locator('.cm-content').click();
      await page.keyboard.type('SELECT 1');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      // 저장 다이얼로그 → 저장
      await page.getByRole('button', { name: '저장' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();

      // 저장 후 isDirty=false → 미저장 표시 사라짐
      await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

      // 뒤로가기 → 다이얼로그 없이 이동
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
      await expect(page).toHaveURL('/analytics/queries');
    });
  });

  /**
   * 회귀 테스트 — 이슈 #639
   * "목록으로 돌아가기" 버튼 경로만 가드되고, 사이드바 링크 등 다른 이탈 경로는
   * 경고 없이 즉시 이동되어 SQL이 유실되던 문제. useUnsavedChangesGuard로 교체 후
   * document click 캡처가 사이드바 <a> 링크도 가로채는지 검증한다.
   */
  test.describe('이슈 #639 — 사이드바 링크 이탈 가드', () => {
    test('SQL 입력 후 사이드바 링크 클릭 시 이탈 확인 다이얼로그가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewQueryEditorMocks(page);

      await page.goto('/analytics/queries/new');
      await expect(page.getByText('새 쿼리')).toBeVisible();

      // SQL 입력 → dirty
      await page.locator('.cm-content').click();
      await page.keyboard.type('SELECT 1');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      // 목록으로 돌아가기 버튼이 아닌 사이드바 "홈" 링크 클릭
      await page.getByRole('navigation').getByRole('link', { name: '홈' }).click();

      // 이탈 확인 다이얼로그가 떠야 하며, URL은 변경되지 않아야 한다
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(
        page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?'),
      ).toBeVisible();
      await expect(page).toHaveURL('/analytics/queries/new');
    });

    test('사이드바 이탈 다이얼로그에서 취소 클릭 시 페이지에 머무르고 SQL이 보존된다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewQueryEditorMocks(page);

      await page.goto('/analytics/queries/new');
      await expect(page.getByText('새 쿼리')).toBeVisible();

      await page.locator('.cm-content').click();
      await page.keyboard.type('SELECT 1');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      await page.getByRole('navigation').getByRole('link', { name: '홈' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();

      await expect(page.getByRole('alertdialog')).toBeHidden();
      await expect(page).toHaveURL('/analytics/queries/new');
      // 입력한 SQL이 유실되지 않고 그대로 남아있어야 한다
      await expect(page.locator('.cm-content')).toContainText('SELECT 1');
    });

    test('사이드바 이탈 다이얼로그에서 이탈 클릭 시 SQL을 버리고 다른 페이지로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewQueryEditorMocks(page);

      await page.goto('/analytics/queries/new');
      await expect(page.getByText('새 쿼리')).toBeVisible();

      await page.locator('.cm-content').click();
      await page.keyboard.type('SELECT 1');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      await page.getByRole('navigation').getByRole('link', { name: '홈' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole('alertdialog')).toBeHidden();
    });

    test('변경 사항이 없으면 사이드바 링크 클릭 시 다이얼로그 없이 즉시 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewQueryEditorMocks(page);

      await page.goto('/analytics/queries/new');
      await expect(page.getByText('새 쿼리')).toBeVisible();
      await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

      await page.getByRole('navigation').getByRole('link', { name: '홈' }).click();

      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole('alertdialog')).toBeHidden();
    });
  });
});
