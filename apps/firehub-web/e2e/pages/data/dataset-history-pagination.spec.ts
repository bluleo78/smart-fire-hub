import type { Page } from '@playwright/test';

import { createPageResponse } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';

/**
 * 데이터셋 「변경 이력」 탭 페이지네이션.
 * WD-1436: 25건 분할·page/size 요청·다른 데이터셋 이동·한 페이지 이하(WD-535)는 vitest(tabs/DatasetHistoryTab.test.tsx, DatasetDetailPage.test.tsx)로 옮겼다.
 * 여기에는 방향 버튼 이동 뒤 포커스 유지(WD-932, @input)만 남는다.
 * 서버가 최신 순으로 자른 페이지({ content, page, size, totalElements, totalPages })만 그리고,
 * 한 페이지를 넘으면 SimplePagination(「총 N건」 포함)으로 page/size 를 바꿔 다시 요청하는지 본다.
 */

const DATASET_ID = 1;
const PAGE_SIZE = 20;

/** 가져오기 이력 한 건 — n 이 클수록 최신 */
function createImportRecord(n: number) {
  const pad = String(n).padStart(2, '0');
  return {
    id: n,
    datasetId: DATASET_ID,
    fileName: `history-${pad}.csv`,
    fileSize: 1024,
    fileType: 'text/csv',
    status: 'COMPLETED',
    totalRows: 1,
    successRows: 1,
    errorRows: 0,
    errorDetails: null,
    errorMessage: null,
    importedBy: 'testuser',
    startedAt: `2024-01-01T01:${pad}:00Z`,
    completedAt: `2024-01-01T01:${pad}:05Z`,
    createdAt: `2024-01-01T01:${pad}:00Z`,
  };
}

/**
 * 가져오기 이력 GET 을 실제 서버처럼 page/size 로 잘라 답한다(최신 순). 받은 요청의 쿼리를 기록해 돌려준다.
 * @param total 전체 이력 건수
 */
async function mockPagedImports(page: Page, total: number) {
  const requests: URLSearchParams[] = [];
  // 최신 순(id 큰 것부터) 전체 목록
  const all = Array.from({ length: total }, (_, i) => createImportRecord(total - i));
  await page.route(
    (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/imports`,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      requests.push(params);
      const p = Number(params.get('page') ?? 0);
      const s = Number(params.get('size') ?? PAGE_SIZE);
      const content = all.slice(p * s, p * s + s);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createPageResponse(content, { page: p, size: s, totalElements: total })),
      });
    },
  );
  return requests;
}

/** 이력 탭에 그려진 가져오기 이력 줄 */
function importRows(page: Page) {
  return page.getByText('testuser님이 데이터를 임포트했습니다');
}

test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 방향 버튼으로 끝 페이지에 닿아도 포커스가 유지되는지 검증 (WD-932).
 * disabled 로 잠그면 포커스가 실린 버튼이 blur 돼 body 로 떨어진다.
 * 이력 탭은 같은 데이터셋 안에서 페이지를 넘길 때 이전 데이터를 유지해 페이지네이션이 다시 마운트되지 않으므로
 * (감사 로그는 useAuditLogs placeholderData 로 해결했고, 다른 목록 화면은 후속 이슈다) 포커스 유지를 검증하기에 알맞다.
 * 주의: 이력 탭 onPageChange 는 같은 page 로 setState 해 요청이 안 나가므로 이 화면에선 끝 가드 회귀를 잡지 못한다.
 * 가드 자체는 단위 시험 src/components/ui/simple-pagination.test.tsx 가 검증하고, 여기선 포커스 유지만 확인한다.
 */
test.describe('데이터셋 이력 페이지네이션 — 방향 버튼 이동 뒤 포커스 유지 (WD-932)', { tag: '@input' }, () => {
  test('2페이지에서 「이전 페이지」를 Enter 로 누르면 1페이지로 가고 포커스가 그 버튼에 남는다 (WD-932)', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    const requests = await mockPagedImports(page, 25);
    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '이력' }).click();

    const nav = page.getByRole('navigation', { name: '페이지네이션' });
    await nav.getByRole('button', { name: '2 페이지' }).click();
    await expect.poll(() => requests.at(-1)?.get('page')).toBe('1');
    await expect(importRows(page)).toHaveCount(5);

    const prev = nav.getByRole('button', { name: '이전 페이지' });
    await prev.focus();
    await page.keyboard.press('Enter');
    // 1페이지는 캐시에서 바로 그려질 수 있어 요청 여부가 아니라 화면(20건)으로 이동을 확인한다
    await expect(importRows(page)).toHaveCount(20);

    await expect(prev).toBeFocused();
    await expect(prev).toHaveAttribute('aria-disabled', 'true');
    await expect(nav.getByRole('button', { name: '처음 페이지' })).toHaveAttribute('aria-disabled', 'true');
    await expect(nav.getByRole('button', { name: '다음 페이지' })).not.toHaveAttribute('aria-disabled');

    // 끝에서 한 번 더 눌러도 포커스는 그대로 — 「추가 요청 없음」은 프레임 몇 개만 기다려 비교하면 거짓 통과하므로
    // 여기서 단언하지 않는다(가드는 simple-pagination.test.tsx 단위 시험이 검증)
    await page.keyboard.press('Enter');
    await expect(prev).toBeFocused();
  });

  test('1페이지에서 「다음 페이지」로 끝에 닿아도 포커스가 남고, 흐린 버튼 클릭은 무시된다 (WD-932)', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetDetailMocks(page, DATASET_ID);
    const requests = await mockPagedImports(page, 25);
    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '이력' }).click();
    await expect(importRows(page)).toHaveCount(20);

    const nav = page.getByRole('navigation', { name: '페이지네이션' });
    const next = nav.getByRole('button', { name: '다음 페이지' });
    await next.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => requests.at(-1)?.get('page')).toBe('1');
    await expect(importRows(page)).toHaveCount(5);
    await expect(next).toBeFocused();
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    // 마지막 페이지 버튼도 같이 사용 불가로 알려야 한다
    await expect(nav.getByRole('button', { name: '마지막 페이지' })).toHaveAttribute('aria-disabled', 'true');

    // 흐려진 버튼에 클릭 이벤트가 닿아도(보조 기술·강제 클릭) 화면이 그대로인지 본다 — 뷰포트 위치와 무관하게 이벤트를 직접 보낸다(가드 검증은 위 describe 주석 참고).
    // 「추가 요청 없음」은 프레임 몇 개만 기다려 비교하면 거짓 통과하므로 단언하지 않는다 — 가드는 simple-pagination.test.tsx 단위 시험이 검증한다.
    await next.dispatchEvent('click');
    await expect(nav.getByRole('button', { name: '2 페이지' })).toHaveAttribute('aria-current', 'page');
  });
});