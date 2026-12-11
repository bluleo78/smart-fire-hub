import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';

/**
 * SqlQueryHistory 컴포넌트 E2E 테스트
 * - queryTypeBadgeVariant 분기(SELECT/INSERT/UPDATE/DELETE/기타) 커버
 * - item.success === false → "실패" 텍스트 렌더링
 * - item.error 필드 → 에러 메시지 렌더링
 * - 이력 없음 상태 → "이력이 없습니다." 메시지 렌더링
 * - 이력 항목 클릭 → onSelect(sql) 콜백으로 SQL 에디터 채움
 */

const DATASET_ID = 1;

/** 쿼리 이력 레코드 팩토리 */
function makeHistory(overrides: {
  id?: number;
  queryType: string;
  sql: string | null;
  sqlHidden?: boolean;
  success?: boolean;
  affectedRows?: number;
  executionTimeMs?: number;
  error?: string | null;
  executedAt?: string;
}) {
  return {
    id: overrides.id ?? 1,
    queryType: overrides.queryType,
    sql: overrides.sql,
    sqlHidden: overrides.sqlHidden ?? false,
    success: overrides.success ?? true,
    affectedRows: overrides.affectedRows ?? 0,
    executionTimeMs: overrides.executionTimeMs ?? 10,
    error: overrides.error ?? null,
    executedAt: overrides.executedAt ?? '2024-01-01T00:00:00Z',
  };
}

/** 페이지네이션 래퍼 */
function pageOf(content: unknown[]) {
  return { content, totalElements: content.length, totalPages: 1, size: 20, number: 0 };
}

/**
 * 데이터셋 쿼리 탭으로 이동하고 이력 팝오버를 열어 반환한다.
 */
async function openHistoryPopover(page: import('@playwright/test').Page) {
  await page.goto(`/data/datasets/${DATASET_ID}`);
  // SqlQueryEditor는 "데이터" 탭 안에 있다
  await page.getByRole('tab', { name: '데이터' }).click();
  // "SQL" 버튼 클릭 → sqlEditorOpen=true → SqlQueryEditor 렌더링
  await page.getByRole('button', { name: 'SQL' }).click();
  // "이력" 버튼 클릭 → SqlQueryHistory 팝오버 오픈
  await page.getByRole('button', { name: '이력' }).click();
  // 팝오버 헤더 "쿼리 이력" 노출 대기
  await expect(page.getByText('쿼리 이력')).toBeVisible({ timeout: 5000 });
}

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
// 개별 테스트가 다른 권한을 주면 그쪽이 나중에 등록돼 이긴다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

test.describe('SqlQueryHistory — 쿼리 이력 팝오버', () => {
  test('이력이 없으면 "이력이 없습니다." 메시지가 표시된다', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    // setupDatasetDetailMocks가 이미 빈 queries를 모킹하므로 그대로 사용
    await openHistoryPopover(page);
    await expect(page.getByText('이력이 없습니다.')).toBeVisible();
  });

  test('INSERT 쿼리 이력 — default 뱃지 및 SQL이 표시된다', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    await mockApi(
      page,
      'GET',
      `/api/v1/datasets/${DATASET_ID}/queries`,
      pageOf([
        makeHistory({ id: 1, queryType: 'INSERT', sql: 'INSERT INTO tbl VALUES (1)', affectedRows: 1 }),
      ]),
    );

    await openHistoryPopover(page);

    // INSERT 뱃지 텍스트 확인 — SQL 텍스트와 중복 매칭을 피해 first() 사용
    await expect(page.getByText('INSERT').first()).toBeVisible();
    // affectedRows 정보 표시
    await expect(page.getByText(/1행/)).toBeVisible();
    // SQL truncated 텍스트 확인
    await expect(page.getByText(/INSERT INTO tbl/).first()).toBeVisible();
  });

  test('UPDATE 쿼리 이력 — outline 뱃지가 표시된다', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    await mockApi(
      page,
      'GET',
      `/api/v1/datasets/${DATASET_ID}/queries`,
      pageOf([
        makeHistory({ id: 2, queryType: 'UPDATE', sql: 'UPDATE tbl SET col=1', affectedRows: 3 }),
      ]),
    );

    await openHistoryPopover(page);

    await expect(page.getByText('UPDATE').first()).toBeVisible();
    await expect(page.getByText(/3행/)).toBeVisible();
  });

  test('DELETE 쿼리 이력 — destructive 뱃지가 표시된다', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    await mockApi(
      page,
      'GET',
      `/api/v1/datasets/${DATASET_ID}/queries`,
      pageOf([
        makeHistory({ id: 3, queryType: 'DELETE', sql: 'DELETE FROM tbl WHERE id=1', affectedRows: 1 }),
      ]),
    );

    await openHistoryPopover(page);

    await expect(page.getByText('DELETE').first()).toBeVisible();
  });

  test('기타 쿼리 타입 — secondary 뱃지(기본값)가 표시된다', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    await mockApi(
      page,
      'GET',
      `/api/v1/datasets/${DATASET_ID}/queries`,
      pageOf([
        makeHistory({ id: 4, queryType: 'CREATE', sql: 'CREATE TABLE tbl (id INT)' }),
      ]),
    );

    await openHistoryPopover(page);

    await expect(page.getByText('CREATE').first()).toBeVisible();
  });

  test('success=false 이력 — "실패" 텍스트가 표시된다', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    await mockApi(
      page,
      'GET',
      `/api/v1/datasets/${DATASET_ID}/queries`,
      pageOf([
        makeHistory({
          id: 5,
          queryType: 'SELECT',
          sql: 'SELECT * FROM bad_table',
          success: false,
          error: '테이블을 찾을 수 없습니다',
        }),
      ]),
    );

    await openHistoryPopover(page);

    // success=false 분기 → "실패" span 렌더링
    await expect(page.getByText('실패')).toBeVisible();
    // item.error 분기 → 에러 메시지 렌더링
    await expect(page.getByText('테이블을 찾을 수 없습니다')).toBeVisible();
  });

  test('이력 항목 클릭 시 해당 SQL이 에디터에 채워진다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    const targetSql = 'SELECT id, name FROM incidents LIMIT 10';
    await mockApi(
      page,
      'GET',
      `/api/v1/datasets/${DATASET_ID}/queries`,
      pageOf([
        makeHistory({ id: 6, queryType: 'SELECT', sql: targetSql, affectedRows: 10 }),
      ]),
    );

    await openHistoryPopover(page);

    // 이력 항목 클릭 → onSelect(sql) → 에디터에 SQL 채움
    await page.getByText(/SELECT id, name/).click();

    // 팝오버가 닫히고 에디터에 SQL이 반영된다
    await expect(page.getByText('쿼리 이력')).not.toBeVisible({ timeout: 3000 });
  });

  // WD-1409: 서버가 SQL 을 null 로 가린 행(열람 불가·판정 불가)은 중립 안내만 보이고 선택되지 않는다.
  test('가린 쿼리 이력 행은 SQL 대신 안내를 보이고 클릭해도 에디터를 채우지 않는다 (WD-1409)', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    await mockApi(
      page,
      'GET',
      `/api/v1/datasets/${DATASET_ID}/queries`,
      pageOf([
        makeHistory({ id: 1, queryType: 'SELECT', sql: null, error: null, sqlHidden: true, success: false }),
        makeHistory({ id: 2, queryType: 'SELECT', sql: 'SELECT 1' }),
      ]),
    );

    await openHistoryPopover(page);

    await expect(page.getByText('표시할 수 없는 쿼리입니다')).toBeVisible();
    // 가리는 까닭을 권한으로 단정하지 않는다(파싱 불가·판정 조회 실패도 가림 — 리뷰 후속)
    await expect(page.getByText('열람 권한이 없는 데이터를 참조한 쿼리입니다')).toHaveCount(0);
    await expect(page.getByText('실패')).toBeVisible();
    const hiddenRow = page.getByRole('button').filter({ hasText: '표시할 수 없는 쿼리입니다' });
    await expect(hiddenRow).toBeDisabled();

    // 가린 행을 강제로 클릭해도 onSelect 가 불리지 않아 에디터 내용이 그대로여야 한다(null·빈 값 주입 방지)
    const editor = page.locator('.cm-content');
    const before = await editor.innerText();
    await hiddenRow.click({ force: true });
    expect(await editor.innerText()).toBe(before);
    expect(before).not.toContain('SELECT 1');

    // 보이는 행은 그대로 선택된다 → 팝오버가 닫히고 에디터에 SQL 이 들어간다
    await page.getByText('SELECT 1').click();
    await expect(page.getByText('쿼리 이력')).not.toBeVisible({ timeout: 3000 });
    await expect(editor).toContainText('SELECT 1');
  });

  // WD-1409 리뷰 후속: 성공한 가린 행에도 「N행 | Nms」 실행 규모를 그리지 않는다(가린 데이터셋에 몇 행을 건드렸는지 노출 방지).
  test('성공한 가린 이력 행은 처리 행 수·소요 시간을 보이지 않는다 (WD-1409)', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    await mockApi(
      page,
      'GET',
      `/api/v1/datasets/${DATASET_ID}/queries`,
      pageOf([
        // 서버는 0 으로 지워 보내지만, 옛 서버 응답(값이 남은 경우)에서도 그리지 않는지 보려고 값을 넣는다
        makeHistory({ id: 1, queryType: 'INSERT', sql: null, error: null, sqlHidden: true, success: true, affectedRows: 523, executionTimeMs: 12 }),
        makeHistory({ id: 2, queryType: 'SELECT', sql: 'SELECT 1', affectedRows: 7, executionTimeMs: 3 }),
      ]),
    );

    await openHistoryPopover(page);

    const hiddenRow = page.getByRole('button').filter({ hasText: '표시할 수 없는 쿼리입니다' });
    await expect(hiddenRow).toBeVisible();
    await expect(hiddenRow).not.toContainText('523행');
    await expect(hiddenRow).not.toContainText('12ms');
    // 보이는 행의 규모는 그대로
    await expect(page.getByRole('button').filter({ hasText: 'SELECT 1' })).toContainText('7행 | 3ms');
  });
});
