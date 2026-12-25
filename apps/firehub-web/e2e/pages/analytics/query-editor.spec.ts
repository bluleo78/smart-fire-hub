import { createQueryResult, createSavedQuery } from '../../factories/analytics.factory';
import {
  setupNewQueryEditorMocks,
  setupQueryEditorMocks,
  setupQueryExecuteMock,
} from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';

/**
 * 쿼리 에디터 페이지 E2E 테스트
 * - 화면 뼈대·저장·실행 결과 같은 화면 단위 단언은 vitest(QueryEditorPage.test.tsx·.result.test.tsx)로 옮겼다(WD-1437).
 * - 여기에는 화면당 @wiring 1건(쿼리 열기 → 실행 → 결과 표)과, 실제 키 입력(CodeMirror)·앱 셸 이동이 필요한 @input·@flow 만 남긴다.
 */
test.describe('쿼리 에디터 페이지', () => {
  test('기존 쿼리 에디터에서 실행 버튼 클릭 시 결과 테이블이 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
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

  /**
   * 회귀 테스트 — WD-1075
   * ResultTable 을 memo 로 감쌌으므로, SQL 을 고쳐도 이전 결과가 그대로 남고(재렌더로 지워지지 않음)
   * 다시 실행하면 새 응답 행이 옛 행을 대체해야 한다(낡은 데이터가 남지 않음).
   */
  test('SQL 을 고쳐도 이전 결과가 유지되고, 다시 실행하면 새 결과가 옛 결과를 대체한다 (WD-1075)', { tag: '@input' }, async ({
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
   * 회귀 테스트 — 이슈 #57
   * SQL 입력 후 뒤로가기 클릭 시 저장 확인 다이얼로그 없이 변경사항이 소실되는 문제.
   * isDirty 상태 + 뒤로가기 버튼 onClick 인터셉트 + AlertDialog로 이탈 전 사용자 확인.
   *
   * 주의: CodeMirror 에디터 내부 입력은 .cm-content를 클릭한 뒤 keyboard.type으로 수행한다.
   * (Playwright의 fill은 contenteditable에 동작하지 않음)
   */
  // @input: 편집기(CodeMirror)에 실제 키 입력을 해야 미저장 상태가 되고, 이탈 창의 포커스·가로채기를 브라우저에서 본다
  test.describe('이슈 #57 — 미저장 변경 이탈 가드', { tag: '@input' }, () => {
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
  // @flow: 사이드바(앱 셸) 링크를 눌러 다른 화면으로 넘어가는 이탈 가드 — 키 입력으로 미저장 상태를 만든 뒤 셸 이동을 본다
  test.describe('이슈 #639 — 사이드바 링크 이탈 가드', { tag: '@flow' }, () => {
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
  });

  // @flow: 사이드바(앱 셸) 링크를 눌러 다른 화면으로 넘어가는 흐름 — 변경이 없으면 이탈 창 없이 이동한다
  test('변경 사항이 없으면 사이드바 링크 클릭 시 다이얼로그 없이 즉시 이동한다', { tag: '@flow' }, async ({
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

  // @input — happy-dom 은 네이티브 disabled 버튼에도 초점을 그대로 둬 초점 유지 단언이 거짓 통과한다. 키 반복도 실제 브라우저에서만 잰다.
  test('키보드로 「실행」을 누르면 실행 중·뒤에도 초점이 남고, 누르고 있는 Enter 는 다시 실행하지 않는다 (WD-1977)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    // 실행 응답을 붙들어 「실행 중」 상태를 만든다
    const held = await holdApi(page, 'POST', '/api/v1/analytics/queries/execute', 200, createQueryResult());
    await page.goto('/analytics/queries/1');
    const runButton = page.getByRole('button', { name: '실행' });
    await expect(runButton).toBeEnabled();

    await runButton.focus();
    await page.keyboard.down('Enter');
    await expect(runButton).toHaveAttribute('aria-disabled', 'true');
    await expect(runButton).toBeFocused();

    held.release();
    await expect(page.getByRole('cell', { name: '항목 1' })).toBeVisible();
    await expect(runButton).not.toHaveAttribute('aria-disabled');
    await expect(runButton).toBeFocused();
    // 떼지 않은 채 다시 down 하면 repeat 키 입력이 된다
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(runButton).not.toHaveAttribute('aria-disabled');
    await expectSingleHeldRequest(() => held.requests.length);
  });

  // @input — 키 반복(repeat)과 실제 초점·Tab 순서는 실제 브라우저에서만 잰다.
  test('공유 쿼리의 「복제」를 Enter 로 누르고 있어도 복제본 제목으로 초점이 간다 (WD-2018)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    // 1번은 다른 사람이 공유한 쿼리 — 「복제」 안내가 뜬다
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries/1',
      createSavedQuery({ id: 1, createdBy: 2, createdByName: '다른 사용자', isShared: true }),
    );
    const clone = createSavedQuery({ id: 2, name: '테스트 쿼리 (복사본)' });
    const cloneRequests = await mockApi(page, 'POST', '/api/v1/analytics/queries/1/clone', clone, { capture: true });
    // 복제본 조회를 붙들어, 제목이 그려지기 전에 키 반복이 오게 한다
    const held = await holdApi(page, 'GET', '/api/v1/analytics/queries/2', 200, clone);
    await page.goto('/analytics/queries/1');

    const cloneButton = page.getByRole('button', { name: '복제' });
    await cloneButton.focus();
    await page.keyboard.down('Enter');
    await expect(page).toHaveURL(/\/analytics\/queries\/2$/);
    // 주소는 화면이 다시 그려지기 전에 먼저 바뀐다 — 새 화면이 복제본 조회를 낸 뒤(초점 루프 시작 뒤)에 반복을 보내야 결함이 재현된다
    await expect.poll(() => held.requests.length).toBeGreaterThan(0);
    // 떼지 않은 채 다시 down 하면 repeat 키 입력이 된다
    await page.keyboard.down('Enter');
    held.release();

    const heading = page.getByRole('heading', { level: 1, name: clone.name });
    await expect(heading).toBeFocused();
    await page.keyboard.up('Enter');
    await expect(heading).toBeFocused();
    // 다음 Tab 은 화면 처음(사이드바)이 아니라 본문 안의 다음 자리로 간다
    await page.keyboard.press('Tab');
    await expect(heading).not.toBeFocused();
    await expect(page.locator('main#main-content :focus')).toHaveCount(1);
    expect(cloneRequests.requests).toHaveLength(1);
  });
});
