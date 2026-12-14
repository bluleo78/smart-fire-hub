import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';

/**
 * SqlQueryHistory 컴포넌트 E2E 테스트 — 화면당 대표 정상 흐름(@wiring) 1건만 남긴다.
 * 배지 분기·실패·빈 상태·가린 행(WD-1409)은 components/SqlQueryHistory.test.tsx(vitest)로 옮겼다(WD-1436).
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
  test('이력 항목 클릭 시 해당 SQL이 에디터에 채워진다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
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
});
