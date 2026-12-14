import { createQueryResult, createSavedQuery } from '../../factories/analytics.factory';
import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1535 — 쿼리 편집기 결과 영역이 SQL 을 바꿔도 직전 실행 결과(오류 포함)를 현재 결과처럼
 * 보여 주던 결함. 편집기 sql ≠ lastExecutedSql 일 때만 결과 영역 상단에 「이전 실행 결과」
 * 안내 배너가 뜨고, 재실행하면 사라지며, 저장으로 이동해도 남는지 E2E 로 고정한다.
 * 태그 @input: CodeMirror(.cm-content) 에 실제 키 입력으로 SQL 을 바꾸는 장면이 있어
 * happy-dom 에서 재현 불가. 편집기 변경 → 안내 판정(재실행으로 사라짐·실행 전 없음·목록 「실행」 진입)은
 * QueryEditorPage.result.test.tsx 로 옮겼고, 여기에는 실제 키 입력 + 저장 이동 한 흐름만 남긴다(WD-1437).
 */
test.describe('쿼리 편집기 — 이전 실행 결과 안내 (WD-1535)', { tag: '@input' }, () => {
  /** 오류를 담은 실행 결과 모킹에 쓰는 서버 오류 문구 — 오류 패널이 "직전 실행 결과"로 남는 장면 재현용 */
  const ERROR_MESSAGE = '쿼리가 참조하는 테이블 중 열람할 수 없거나 확인할 수 없는 테이블이 있습니다.';

  test('새 쿼리를 실행한 뒤 SQL 을 바꾸면 이전 실행 결과 안내가 뜨고, 저장해 이동해도 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);
    // 오류를 포함한 실행 결과도 "직전 실행 결과"다 — 오류 패널을 current 처럼 보여 주던 것이 결함의 핵심
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/execute',
      createQueryResult({ error: ERROR_MESSAGE }),
    );
    await page.goto('/analytics/queries/new?sql=SELECT%20*%20FROM%20does_not_exist_xyz');
    await expect(page.locator('.cm-content')).toContainText('does_not_exist_xyz');

    await page.getByRole('button', { name: '실행' }).click();
    // 실행 직후: 결과가 오류 패널로 남았지만 SQL 은 그대로라 안내가 뜨지 않는다
    await expect(page.getByText('쿼리 오류')).toBeVisible();
    await expect(page.getByText('이전 실행 결과')).toHaveCount(0);

    // CodeMirror 에 실제 키 입력으로 SQL 을 바꾼다(End 로 줄 끝 이동 → Backspace 삭제 → 새 SQL 입력)
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('SELECT 1 AS n');

    // 편집기 SQL ≠ 실행 시점 SQL → 이전 실행 결과 안내 등장(실행 시각 포함)
    const banner = page.getByText('이전 실행 결과 — SQL 이 바뀌어 다시 실행하세요');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(/\d{1,2}:\d{2}:\d{2} 실행/);

    // 이슈 재현 4단계의 끝 — 저장으로 상세 주소(/analytics/queries/99)로 옮겨도 배너가 남아야 한다.
    // 관계(실행 시점 SQL ≠ 편집 SQL)가 바뀌지 않기 때문 — 저장본 로드도 편집기 내용은 바꾸지 않는다.
    let savedSql: string | undefined;
    // 저장 후 상세 조회(GET /queries/99)는 저장한 SQL 을 그대로 준다(서버 동작 모사) — 편집기가 내용을 갈아끼우지 않게
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/99',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          json: createSavedQuery({ id: 99, ...(savedSql !== undefined ? { sqlText: savedSql } : {}) }),
        });
      },
    );
    // POST /queries 는 요청 본문의 sqlText 를 받아 두었다가 GET 에 넘겨준다 — 저장 페이로드와 편집기 내용이 같다
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries',
      (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        savedSql = route.request().postDataJSON().sqlText;
        return route.fulfill({ json: createSavedQuery({ id: 99 }) });
      },
    );
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const nameInput = dialog.getByRole('textbox', { name: '이름', exact: true });
    await expect(nameInput).toBeVisible();
    await nameInput.fill('WD-1535 재현 쿼리');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(page).toHaveURL(/\/analytics\/queries\/99/);
    await expect(page.getByText('이전 실행 결과 — SQL 이 바뀌어 다시 실행하세요')).toBeVisible();
  });

});
