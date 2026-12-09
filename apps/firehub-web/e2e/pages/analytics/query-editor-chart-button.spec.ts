import type { Page } from '@playwright/test';

import { createQueryResult, createSavedQuery } from '../../factories/analytics.factory';
import {
  setupNewChartBuilderMocks,
  setupNewQueryEditorMocks,
  setupQueryEditorMocks,
} from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, MOCK_USER, test } from '../../fixtures/auth.fixture';

/**
 * WD-1330 — 새 쿼리 결과의 「차트로 만들기」는 비활성인 이유(저장 전)를 hover·키보드 포커스로 알려야 한다.
 * disabled 버튼은 pointer-events:none 이라 title 툴팁이 뜨지 않아, 내보내기와 같은 ExportBlockedTooltip 으로 감싼다.
 */
const REASON = '쿼리를 저장한 후 차트를 만들 수 있습니다.';
const GROUP_NAME = `차트로 만들기 — ${REASON}`;

/** SELECT 1행 실행 결과 모킹 */
async function mockExecute(page: Page) {
  await mockApi(
    page,
    'POST',
    '/api/v1/analytics/queries/execute',
    createQueryResult({ queryType: 'SELECT', columns: ['id'], rows: [{ id: 1 }], totalRows: 1 }),
  );
}

/** 새 쿼리 편집기에서 SQL 을 채워 실행하고 결과 표를 기다린다. */
async function runNewQuery(page: Page) {
  await setupNewQueryEditorMocks(page);
  await mockExecute(page);
  await page.goto('/analytics/queries/new?sql=SELECT%201');
  await expect(page.locator('.cm-content')).toContainText('SELECT 1');
  await page.getByRole('button', { name: '실행' }).click();
  await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
}

test.describe('쿼리 에디터 — 차트로 만들기 비활성 이유 (WD-1330)', () => {
  test('새 쿼리 결과에서 비활성 이유를 hover 로 보인다', async ({ authenticatedPage: page }) => {
    await runNewQuery(page);
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeDisabled();
    // title 은 disabled 버튼에서 뜨지 않으므로 달지 않는다
    await expect(button).not.toHaveAttribute('title');
    await page.getByRole('group', { name: GROUP_NAME, exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(REASON);
  });

  test('키보드 포커스로도 이유가 보인다', async ({ authenticatedPage: page }) => {
    await runNewQuery(page);
    const group = page.getByRole('group', { name: GROUP_NAME, exact: true });
    await group.focus();
    await expect(group).toBeFocused();
    await expect(page.getByRole('tooltip')).toHaveText(REASON);
  });

  test('저장된 쿼리는 활성이고 차트 빌더로 이동한다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await setupNewChartBuilderMocks(page);
    await mockExecute(page);
    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeEnabled();
    await expect(page.getByRole('group', { name: GROUP_NAME, exact: true })).toHaveCount(0);
    await button.click();
    await expect(page).toHaveURL(/\/analytics\/charts\/new\?queryId=1/);
  });
});

/**
 * WD-1331 — 저장된 쿼리를 편집해 isDirty 인 채로 실행하면, 결과는 저장 전 SQL 의 것인데
 * 차트 빌더는 저장된 SQL 로 열려 어긋난다. 저장 전에는 「차트로 만들기」를 막고 이유를 보인다.
 */
const DIRTY_REASON = '저장하지 않은 변경이 있습니다. 저장한 후 차트를 만들 수 있습니다.';
const SHARED_REASON =
  '저장된 쿼리와 SQL 이 달라 차트를 만들 수 없습니다. 복제해서 내 쿼리로 저장한 후 만들 수 있습니다.';
const SHARED_GROUP_NAME = `차트로 만들기 — ${SHARED_REASON}`;
const DIRTY_GROUP_NAME = `차트로 만들기 — ${DIRTY_REASON}`;

test.describe('쿼리 에디터 — 저장하지 않은 변경 시 차트로 만들기 막기 (WD-1331)', () => {
  test('저장된 쿼리를 수정해 실행하면 비활성이고 이유가 hover 로 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page);
    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    // SQL 편집 → isDirty
    await page.locator('.cm-content').click();
    await page.keyboard.type(' ');
    await expect(page.getByText('미저장 변경사항')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeDisabled();
    await expect(button).not.toHaveAttribute('title');
    await page.getByRole('group', { name: DIRTY_GROUP_NAME, exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(DIRTY_REASON);
  });

  test('저장하면 다시 활성이 된다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page);
    await setupNewChartBuilderMocks(page);
    // 서버는 저장한 SQL(편집본 = 기본 SQL + 공백 1개)을 돌려주고 이후 조회도 그 SQL 을 준다
    const savedSql = `${createSavedQuery({ id: 1 }).sqlText} `;
    // saved 는 PUT 핸들러 안에서 바로 올린다 — PUT 직후 재조회가 옛 SQL 목을 맞히지 않게 한다
    let saved = false;
    let putPayload: { sqlText: string } | undefined;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/1',
      (route) => {
        const method = route.request().method();
        if (method === 'PUT') {
          putPayload = route.request().postDataJSON();
          saved = true;
          return route.fulfill({ json: createSavedQuery({ id: 1, sqlText: savedSql }) });
        }
        if (method !== 'GET') return route.fallback();
        return route.fulfill({
          json: createSavedQuery({ id: 1, ...(saved ? { sqlText: savedSql } : {}) }),
        });
      },
    );
    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.locator('.cm-content').click();
    await page.keyboard.type(' ');
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    await expect(page.getByRole('button', { name: '차트로 만들기' })).toBeDisabled();
    await page.getByRole('button', { name: '저장' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();
    // 저장 payload 에 편집한 SQL 이 담겨야 한다 (편집 = 끝에 공백 1개)
    await expect.poll(() => putPayload?.sqlText).toMatch(/ $/);
    await expect(page.getByText('미저장 변경사항')).not.toBeVisible();
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeEnabled();
    await expect(page.getByRole('group', { name: DIRTY_GROUP_NAME, exact: true })).toHaveCount(0);
    await button.click();
    await expect(page).toHaveURL(/\/analytics\/charts\/new\?queryId=1/);
  });

  test('저장된 SQL 에 CRLF 줄바꿈이 있어도 고치지 않고 실행하면 활성이다', async ({
    authenticatedPage: page,
  }) => {
    // CodeMirror 는 줄바꿈을 LF 로 정규화하므로 비교는 정규화 후 해야 한다
    await setupQueryEditorMocks(page, 1);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries/1',
      createSavedQuery({ id: 1, sqlText: 'SELECT 1\r\nFROM dual' }),
    );
    await mockExecute(page);
    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    await expect(page.getByRole('button', { name: '차트로 만들기' })).toBeEnabled();
  });

  test('남이 공유한 쿼리는 SQL 을 고쳐 실행하면 막히고, 그대로 실행하면 활성이다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 3);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries/3',
      createSavedQuery({
        id: 3,
        name: '공유 쿼리',
        sqlText: 'SELECT 1 AS shared',
        isShared: true,
        createdBy: MOCK_USER.id + 1,
        createdByName: '작성자B',
      }),
    );
    await mockExecute(page);
    await page.goto('/analytics/queries/3');
    await expect(page.getByRole('heading', { name: '공유 쿼리' })).toBeVisible();
    // 고치지 않고 실행 → 활성
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    await expect(page.getByRole('button', { name: '차트로 만들기' })).toBeEnabled();
    // SQL 수정 후 실행 → 저장 불가(미저장 표시 없음)인데도 막힌다
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.getByRole('button', { name: '실행' }).click();
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeDisabled();
    await expect(button).not.toHaveAttribute('title');
    await page.getByRole('group', { name: SHARED_GROUP_NAME, exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(SHARED_REASON);
  });
});

/** WD-1331 후속 — 화면 결과를 만든 SQL(실행 시점)과 저장본을 비교한다. 편집기의 현재 SQL 이 아니다. */
const RERUN_REASON =
  '화면의 결과는 저장된 SQL 과 다른 SQL 로 실행한 것입니다. 다시 실행하면 차트를 만들 수 있습니다.';
const CLONE_REASON =
  '저장된 쿼리와 SQL 이 달라 차트를 만들 수 없습니다. 복제해서 내 쿼리로 저장한 후 만들 수 있습니다.';

test.describe('쿼리 에디터 — 실행한 SQL 기준 차트로 만들기 막기 (WD-1331 후속)', () => {
  test('실행(A)→수정(B)→저장(B)은 화면 결과가 A 라 막히고 재실행하면 활성이다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page);
    // PUT 은 요청 본문의 sqlText 를 그대로 돌려주고 이후 GET 도 그 값을 준다(서버 동작 모사)
    let savedSql: string | undefined;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/1',
      (route) => {
        const method = route.request().method();
        if (method === 'PUT') {
          savedSql = route.request().postDataJSON().sqlText;
          return route.fulfill({ json: createSavedQuery({ id: 1, sqlText: savedSql }) });
        }
        if (method !== 'GET') return route.fallback();
        return route.fulfill({
          json: createSavedQuery({ id: 1, ...(savedSql !== undefined ? { sqlText: savedSql } : {}) }),
        });
      },
    );
    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    // 저장본 그대로 실행(A) → 활성
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    await expect(page.getByRole('button', { name: '차트로 만들기' })).toBeEnabled();
    // 수정(B) 후 실행 없이 저장
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.getByRole('button', { name: '저장' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('미저장 변경사항')).not.toBeVisible();
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeDisabled();
    await page.getByRole('group', { name: `차트로 만들기 — ${RERUN_REASON}`, exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(RERUN_REASON);
    // 복제 안내는 작성자에게 보이지 않는다
    await expect(page.getByText(CLONE_REASON)).toHaveCount(0);
    // 다시 실행(B) → 활성
    await page.getByRole('button', { name: '실행' }).click();
    await expect(button).toBeEnabled();
  });

  test('남의 쿼리: 수정→실행→실행 없이 되돌려도 막히고 복제 안내가 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 3);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries/3',
      createSavedQuery({
        id: 3,
        name: '공유 쿼리',
        sqlText: 'SELECT 1 AS shared',
        isShared: true,
        createdBy: MOCK_USER.id + 1,
        createdByName: '작성자B',
      }),
    );
    await mockExecute(page);
    await page.goto('/analytics/queries/3');
    await expect(page.getByRole('heading', { name: '공유 쿼리' })).toBeVisible();
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    // 실행 없이 편집을 되돌린다 — 편집기 SQL 은 저장본과 같지만 화면 결과는 수정본의 것.
    // 실행 버튼에 초점이 있어 Backspace 가 편집기에 닿지 않으므로 편집기를 먼저 눌러 초점을 옮긴다.
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    await expect(page.locator('.cm-content')).toHaveText('SELECT 1 AS shared');
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeDisabled();
    await page.getByRole('group', { name: `차트로 만들기 — ${CLONE_REASON}`, exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(CLONE_REASON);
  });

  test('목록 「실행」으로 온 결과도 수정→저장하면 막히고 재실행하면 활성이다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page);
    let savedSql: string | undefined;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/1',
      (route) => {
        const method = route.request().method();
        if (method === 'PUT') {
          savedSql = route.request().postDataJSON().sqlText;
          return route.fulfill({ json: createSavedQuery({ id: 1, sqlText: savedSql }) });
        }
        if (method !== 'GET') return route.fallback();
        return route.fulfill({
          json: createSavedQuery({ id: 1, ...(savedSql !== undefined ? { sqlText: savedSql } : {}) }),
        });
      },
    );
    // 목록 「실행」은 navigate(..., { state: { executionResult } }) 로 결과를 넘긴다 — 같은 history state 로 진입을 재현
    await page.goto('/analytics/queries');
    await page.evaluate((result) => {
      window.history.pushState({ usr: { executionResult: result }, key: 'wd1331', idx: 1 }, '', '/analytics/queries/1');
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, createQueryResult({ queryType: 'SELECT', columns: ['id'], rows: [{ id: 1 }], totalRows: 1 }));
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeEnabled();
    // 수정 후 실행 없이 저장 → 화면 결과는 저장 전 SQL 의 것이므로 막힌다
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.getByRole('button', { name: '저장' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('미저장 변경사항')).not.toBeVisible();
    await expect(button).toBeDisabled();
    await page.getByRole('group', { name: `차트로 만들기 — ${RERUN_REASON}`, exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(RERUN_REASON);
    await page.getByRole('button', { name: '실행' }).click();
    await expect(button).toBeEnabled();
  });
});
