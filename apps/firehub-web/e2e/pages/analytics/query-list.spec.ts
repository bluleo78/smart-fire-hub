import type { Page } from '@playwright/test';

import {
  createQueryResult,
  createSavedQuery,
  createSavedQueryListItem,
} from '../../factories/analytics.factory';
import {
  mockAnalyticsAdminPermissions,
  openFirstRowDeleteDialog,
  setupQueryEditorMocks,
  setupQueryListMocks,
} from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi, mockDeleteOnceThenNotFound } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { tabUntilFocused } from '../../fixtures/keyboard-focus';
import { enterWithListError } from '../../fixtures/list-retry';
import { expectWithin } from '../../fixtures/long-name-layout';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';
import {
  expectFocusRingRoom,
  expectForcedColorsOutlineRoom,
  expectTableFits,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

/**
 * 쿼리 목록 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 목록 페이지 UI를 검증한다.
 */
test.describe('쿼리 목록 페이지', () => {
  test('쿼리 목록이 올바르게 렌더링된다', { tag: ['@smoke', '@wiring'] }, async ({ authenticatedPage: page }) => {
    // 5개 쿼리 목록을 모킹한 후 목록 페이지 접근
    await setupQueryListMocks(page, 5);
    await page.goto('/analytics/queries');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '저장된 쿼리' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '데이터셋' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '수정일' })).toBeVisible();

    // 헤더 행(1) + 데이터 행(5) = 총 6행 확인
    const rows = page.getByRole('row');
    await expect(rows).toHaveCount(6);

    // 첫 번째 쿼리 이름과 마지막 쿼리 이름 확인
    await expect(page.getByText('저장 쿼리 1')).toBeVisible();
    await expect(page.getByText('저장 쿼리 5')).toBeVisible();

    // 팩토리 데이터의 datasetName '테스트 데이터셋'이 첫 번째 행에 표시되는지 확인
    // createSavedQueryList는 모두 datasetName: '테스트 데이터셋'을 가짐
    const firstDataRow = page.getByRole('row').nth(1);
    await expect(firstDataRow.getByText('테스트 데이터셋')).toBeVisible();
  });

  test('확인 창의 「삭제」를 더블클릭해도 DELETE 는 한 번만 나가고 오류 토스트가 뜨지 않는다 (WD-507)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupQueryListMocks(page, 2);
    // 첫 DELETE 204, 두 번째부터 404 — 결함이 있으면 성공·「찾을 수 없습니다」 토스트가 함께 뜬다.
    const del = await mockDeleteOnceThenNotFound(page, '/api/v1/analytics/queries/1', '쿼리를 찾을 수 없습니다.');
    await page.goto('/analytics/queries');

    const dialog = await openFirstRowDeleteDialog(page);
    const confirm = dialog.getByRole('button', { name: '삭제' });
    // 영향 범위 조회 등으로 잠시 꺼져 있을 수 있어 켜진 뒤 누른다.
    await expect(confirm).toBeEnabled();
    await confirm.dblclick();

    await expect(page.getByText(/쿼리 "저장 쿼리 1".*삭제되었습니다/)).toBeVisible();
    // 두 번째 요청이 늦게 나가는 경우까지 잡도록 네트워크가 가라앉은 뒤(조건 대기) 횟수를 본다.
    await page.waitForLoadState('networkidle');
    expect(del.requests).toEqual(['/api/v1/analytics/queries/1']);
    await expect(page.getByText('찾을 수 없습니다')).toHaveCount(0);
  });

  test('남이 공유한 쿼리도 Tab·Enter 로 상세에 간다 (WD-933)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 작성자가 내가 아닌 공유 쿼리 — 편집 버튼이 없어 키보드로 상세에 갈 길이 이름 링크뿐이다
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries',
      createPageResponse([
        createSavedQueryListItem({ id: 7, name: '남의 공유 쿼리', createdBy: 999, isShared: true }),
      ]),
    );
    await setupQueryEditorMocks(page, 7);

    await page.goto('/analytics/queries');
    await page.getByRole('tab', { name: '공유됨' }).click();

    const link = page.getByRole('table').getByRole('link', { name: '남의 공유 쿼리', exact: true });
    await expect(link).toHaveAttribute('href', '/analytics/queries/7');

    // 행은 키보드 대상이 아니다 — 이름 링크가 유일한 경로
    const row = page.getByRole('row').nth(1);
    await expect(row).not.toHaveAttribute('role');
    await expect(row).not.toHaveAttribute('tabindex');
    // 이 시험의 전제 — 남의 공유 항목 행에는 편집 버튼이 없다(aria-label="편집", 작성자 행에서만 그려진다)
    await expect(row.getByRole('button', { name: '편집', exact: true })).toHaveCount(0);

    // 폴더 필터에서 Tab 한 번으로 링크에 닿는다
    await page.getByRole('combobox', { name: '폴더 필터' }).focus();
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/analytics\/queries\/7$/);
  });

  test('이름 링크 포커스 링이 잘리지 않는다 (WD-933)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupQueryListMocks(page, 1);
    await page.goto('/analytics/queries');

    const link = page.getByRole('table').getByRole('link', { name: '저장 쿼리 1', exact: true });
    await expectFocusRingRoom(link);
  });

  test('고대비 모드에서 이름 링크 초점 outline 이 잘리지 않는다 (WD-976)', { tag: ['@layout', '@input'] }, async ({
    authenticatedPage: page,
  }) => {
    // 고대비 outline 은 링크 밖 4px(2px + offset 2px) — 공유 배지·설명이 붙은 행과,
    // 상한까지 늘어 말줄임된(감싸기 안쪽 끝에 붙는) 긴 이름 행 모두 감싸기 여유가 4px 이상이어야 한다
    const longName = 'a'.repeat(200);
    await setupQueryListMocks(page, 1);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries',
      createPageResponse([
        createSavedQueryListItem({ id: 1, name: '저장 쿼리 1', isShared: true, description: '설명' }),
        createSavedQueryListItem({ id: 2, name: longName }),
      ]),
    );

    for (const width of TABLE_LAYOUT_WIDTHS) {
      await page.setViewportSize({ width, height: 720 });
      await page.goto('/analytics/queries');
      for (const name of ['저장 쿼리 1', longName]) {
        const link = page.getByRole('table').getByRole('link', { name, exact: true });
        await expect(link).toBeVisible();
        // 검색 칸을 Tab 시작점으로 — 링크마다 같은 자리에서 출발한다
        await page.getByPlaceholder(/검색|search/i).click();
        await tabUntilFocused(page, link);
        await expectForcedColorsOutlineRoom(page, link);
      }
    }
  });

  test('200자 이상 긴 쿼리 이름이 셀 영역을 벗어나지 않고 truncate된다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 200자 이상 이름을 가진 쿼리를 포함한 목록 모킹
    const longName = 'a'.repeat(250);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries',
      createPageResponse([
        createSavedQueryListItem({ id: 1, name: '정상 쿼리' }),
        createSavedQueryListItem({ id: 2, name: longName }),
      ]),
    );
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);

    await page.goto('/analytics/queries');
    await expect(page.getByRole('heading', { name: '저장된 쿼리' })).toBeVisible();

    const table = page.getByRole('table');
    await expect(table).toBeVisible();

    // 긴 이름은 상세 링크(TruncatedLink, WD-933)이고 max-w-[300px] 제한으로 truncate 되는지 확인한다.
    // truncate 가 없으면 텍스트가 무한으로 확장되어 다른 컬럼이 밀려난다.
    const nameLink = table.getByRole('link', { name: longName, exact: true });
    await expect(nameLink).toHaveAttribute('title', longName);
    await expect(nameLink).toHaveClass(/truncate/);
    const linkWidth = await nameLink.evaluate((el) => el.getBoundingClientRect().width);

    // max-w-[300px]가 적용된 링크가 실제로 300px 이하임을 검증 (픽셀 허용 오차 5px)
    expect(linkWidth).toBeLessThanOrEqual(305);

    // "수정일" 헤더 컬럼이 여전히 뷰포트 내에 있는지 확인 (레이아웃 깨짐 회귀 방지)
    await expect(page.getByRole('columnheader', { name: '수정일' })).toBeVisible();
  });

  test('행의 "실행" 버튼 클릭 시 편집기로 이동해 결과가 재실행 없이 즉시 표시된다 (#569)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 회귀 시나리오: 목록에서 실행 버튼을 누르면 executeSavedQuery API 호출로 결과를 받아오지만
    // 그 결과를 버리고 편집기로 이동만 했었다 (편집기는 결과 패널 없이 SQL만 표시).
    // 수정 후에는 navigate(..., { state: { executionResult } })로 결과를 넘겨
    // 편집기가 재실행 없이 즉시 결과 패널을 렌더링해야 한다.
    await setupQueryListMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/analytics/queries/1', createSavedQuery({ id: 1 }));
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: [] });

    const executionResult = createQueryResult({
      columns: ['region', 'count'],
      rows: [{ region: '서울', count: 42 }],
      executionTimeMs: 7,
      totalRows: 1,
    });

    // POST executeSavedQuery 호출 횟수를 추적 — 편집기 진입 후 재실행되면 안 되므로 1회만 호출되어야 한다.
    let executeCallCount = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/1/execute',
      (route) => {
        executeCallCount += 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(executionResult),
        });
      },
    );

    await page.goto('/analytics/queries');
    await expect(page.getByText('저장 쿼리 1')).toBeVisible();

    // 행에 hover 해야 아이콘 버튼이 나타난다 (opacity-0 group-hover:opacity-100)
    const row = page.getByRole('row').filter({ hasText: '저장 쿼리 1' });
    await row.hover();
    await row.getByLabel('실행').click();

    // 실행 완료 토스트 + 편집기로 이동 확인
    await expect(page.getByText('쿼리 "저장 쿼리 1" 실행 완료')).toBeVisible();
    await expect(page).toHaveURL('/analytics/queries/1');

    // 결과 패널이 재실행 버튼 클릭 없이 바로 표시되는지 확인 (행수/소요시간/데이터 그리드)
    await expect(page.getByText('결과')).toBeVisible();
    // WD-1264: sr-only status 에도 같은 문구가 있어 화면 결과 영역(region)으로 좁힌다
    const resultRegion = page.getByRole('region', { name: '쿼리 결과' });
    await expect(resultRegion.getByText('1행')).toBeVisible();
    await expect(resultRegion.getByText('7ms')).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'region' })).toBeVisible();
    await expect(page.getByText('서울')).toBeVisible();

    // 목록에서 executeSavedQuery가 정확히 1회만 호출되었는지 (편집기가 자동 재실행하지 않음을 검증)
    expect(executeCallCount).toBe(1);
  });
  test('첫 조회 500 → 다시 시도 → 성공하면 목록 행이 보인다 (WD-987)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupQueryListMocks(page, 0);
    const { setOutcome } = await enterWithListError(page, { apiPath: '/api/v1/analytics/queries', pagePath: '/analytics/queries' });
    setOutcome({ status: 200, body: createPageResponse([createSavedQueryListItem({ id: 1, name: '재시도 쿼리' })]) });
    await page.getByRole('button', { name: '다시 시도' }).click();

    await expect(page.getByText('재시도 쿼리', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    // 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 표에 남는다(WCAG 2.4.3)
    await expect(page.getByRole('table', { name: '저장된 쿼리 목록' })).toBeFocused();
  });

  test('첫 조회 500 → 다시 시도 → 또 500 이면 초점이 새 「다시 시도」 버튼에 있다 (WD-987)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupQueryListMocks(page, 0);
    await enterWithListError(page, { apiPath: '/api/v1/analytics/queries', pagePath: '/analytics/queries' });
    await page.getByRole('button', { name: '다시 시도' }).click();

    // 재조회가 다시 실패해 새로 그려진 버튼으로 초점이 돌아와야 body 로 떨어지지 않는다(WCAG 2.4.3)
    await expectTableErrorAlert(page, '서버 오류', { action: '다시 시도' });
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  // 리뷰 후속(PR #1218 ①): 누르지 않아도 저절로 다시 불러오면(여기서는 다시 연결 — TanStack Query 의 refetchOnReconnect)
  // 초점 가진 「다시 시도」가 사라진다. 공용 훅이라 다섯 목록이 같으므로 쿼리 목록에서 대표로 본다.
  test('다시 시도에 초점이 있을 때 다시 연결돼 저절로 재조회·성공하면 초점이 표에 남는다 (WD-987 리뷰 후속)', { tag: ['@input', '@platform'] }, async ({ authenticatedPage: page }) => {
    await setupQueryListMocks(page, 0);
    const { setOutcome } = await enterWithListError(page, { apiPath: '/api/v1/analytics/queries', pagePath: '/analytics/queries' });
    await page.getByRole('button', { name: '다시 시도' }).focus();
    setOutcome({ status: 200, body: createPageResponse([createSavedQueryListItem({ id: 1, name: '다시 연결 쿼리' })]) });
    await page.context().setOffline(true);
    await page.context().setOffline(false);

    await expect(page.getByText('다시 연결 쿼리', { exact: true })).toBeVisible();
    await expect(page.getByRole('table', { name: '저장된 쿼리 목록' })).toBeFocused();
  });

  test('다시 시도에 초점이 있을 때 다시 연결돼 저절로 재조회가 또 실패하면 초점이 새 「다시 시도」로 온다 (WD-987 리뷰 후속)', { tag: ['@input', '@platform'] }, async ({ authenticatedPage: page }) => {
    await setupQueryListMocks(page, 0);
    const { calls } = await enterWithListError(page, { apiPath: '/api/v1/analytics/queries', pagePath: '/analytics/queries' });
    const callsBefore = calls();
    const retryButton = page.getByRole('button', { name: '다시 시도' });
    // 옛 버튼에 표식을 달아 둔다 — 새 버튼으로 바뀐 뒤에야 단언하게 해 옛 DOM 이 남은 상태로 통과하지 못하게 한다 (WD-1005)
    await retryButton.evaluate((el) => el.setAttribute('data-wd1005-old', ''));
    await retryButton.focus();
    await page.context().setOffline(true);
    await page.context().setOffline(false);

    // 다시 연결로 목록을 다시 불렀고(누르지 않음), 또 실패해 새 버튼으로 초점이 돌아온다
    await expect.poll(calls).toBeGreaterThan(callsBefore);
    // 옛 버튼이 DOM 에서 빠진 뒤(표식 0개)에야 새 버튼을 확인한다 (WD-1005)
    await expect(page.locator('[data-wd1005-old]')).toHaveCount(0);
    await expectTableErrorAlert(page, '서버 오류', { action: '다시 시도' });
    await expect(retryButton).toBeFocused();
  });
});

/**
 * WD-86: 저장 쿼리를 지우면 그 쿼리의 차트와 차트를 쓰는 대시보드 위젯이 DB CASCADE 로 함께 사라진다.
 * 확인 창이 열릴 때 영향 범위를 조회해 빨간 상자로 보여 주고, 연결이 없으면 지금과 같은 일반 확인 창이어야 한다.
 */
test.describe('쿼리 삭제 — 함께 삭제되는 항목 안내 (WD-86)', () => {
  test('영향 조회가 10초 안에 끝나지 않으면 조회 실패로 보고 경고와 함께 삭제를 허용한다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    // 시간 제한은 axios timeout(XHR 네이티브 타이머)이라 Playwright 가짜 시계로 앞당길 수 없다 — 실제 10초를 기다린다.
    test.setTimeout(40_000);
    await setupQueryListMocks(page, 2);
    // 응답하지 않는 영향 조회.
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/1/delete-impact',
      () => new Promise<void>(() => {}),
    );
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/analytics/queries/1', {}, { capture: true });
    await page.goto('/analytics/queries');

    const dialog = await openFirstRowDeleteDialog(page);
    await expect(dialog.getByText('함께 삭제되는 항목을 확인하는 중…')).toBeVisible();
    await expect(dialog.getByRole('button', { name: '삭제' })).toBeDisabled();

    // 시간 제한(10초)이 지나서야 실패 안내가 뜬다 — 고정 대기 대신, 안내가 뜬 시각이 열린 지 ~10초 뒤임을 본다(그 전에는 확인 중이라 삭제가 꺼져 있다).
    const openedAt = Date.now();
    await expect(dialog.getByTestId('delete-impact').getByText('함께 삭제되는 항목을 불러오지 못했습니다')).toBeVisible({
      timeout: 20_000,
    });
    expect(Date.now() - openedAt, '시간 제한 전에 실패로 보면 안 된다').toBeGreaterThanOrEqual(9_000);
    await expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled();

    await dialog.getByRole('button', { name: '삭제' }).click();
    const req = await deleteCapture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/analytics/queries/1');
  });
});

/**
 * WD-890 — 쿼리 목록의 탭·행 작업 버튼을 최소 32px 클릭 영역으로 키운다.
 * 28px 버튼·29px 탭은 터치·마우스로 누르기 빠듯해 WD-877(대시보드 목록)과 같은 기준으로 맞춘다.
 */
test.describe('WD-890 클릭 영역 32px', { tag: '@layout' }, () => {
  test('탭 세 개가 모두 32px 이상이다', async ({ authenticatedPage: page }) => {
    // 관리자 권한이어야 조건부 「워크스페이스 전체」 탭까지 세 개가 보인다
    await mockAnalyticsAdminPermissions(page);
    await setupQueryListMocks(page, 2);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/analytics/queries');

    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(3);
    for (const tab of await tabs.all()) {
      const box = await tab.boundingBox();
      const label = await tab.textContent();
      expect(box, `${label} 탭 영역`).not.toBeNull();
      expect(box!.height, `${label} 탭 높이`).toBeGreaterThanOrEqual(32);
    }
  });

  test('행 작업 버튼(실행·편집·삭제)이 32×32 이상이고 아이콘은 14px 이다', async ({ authenticatedPage: page }) => {
    await setupQueryListMocks(page, 2);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/analytics/queries');

    const firstRow = page.getByRole('row').nth(1);
    await firstRow.hover();
    for (const name of ['실행', '편집', '삭제']) {
      // WD-1639: 삭제 버튼 이름은 「<항목 이름> 삭제」라 끝이 「 삭제」인 것으로 찾는다(정규식에는 exact 가 쓰이지 않는다)
      const box = await firstRow.getByRole('button', { name: name === '삭제' ? / 삭제$/ : name, exact: true }).boundingBox();
      expect(box, `${name} 버튼 영역`).not.toBeNull();
      expect(box!.width, `${name} 너비`).toBeGreaterThanOrEqual(32);
      expect(box!.height, `${name} 높이`).toBeGreaterThanOrEqual(32);
    }
    const icon = await firstRow.getByRole('button', { name: '실행', exact: true }).locator('svg').boundingBox();
    expect(icon, '실행 아이콘 영역').not.toBeNull();
    expect(icon!.width).toBeCloseTo(14, 0);
  });

  for (const width of [768, ...TABLE_LAYOUT_WIDTHS]) {
    test(`${width}px 폭에서 가장 넓은 행(60자 이름·공유 배지·긴 설명)이 있어도 표가 넘치지 않고 작업 열이 버튼을 담는다`, async ({
      authenticatedPage: page,
    }) => {
      // 표준 목록 모킹 뒤 목록 응답만 가장 넓어지기 쉬운 행으로 덮어쓴다
      await setupQueryListMocks(page, 2);
      await mockApi(
        page,
        'GET',
        '/api/v1/analytics/queries',
        createPageResponse([
          createSavedQueryListItem({
            id: 1,
            name: 'ㄱ'.repeat(60),
            isShared: true,
            description: '관할 구역·출동 유형·장비 종류별로 나눠 주간 추이와 전년 대비를 한 화면에 모아 보는 긴 설명',
          }),
          createSavedQueryListItem({ id: 2, name: '일반 쿼리 2' }),
        ]),
      );
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/analytics/queries');

      const table = page.getByRole('table', { name: '저장된 쿼리 목록' });
      // 로딩 골격 행이 아니라 실제 행이 그려진 뒤에 잰다
      await expect(table.getByRole('row', { name: /일반 쿼리 2/ })).toBeVisible();
      // 작업 열 머리 폭이 버튼 3개(32×3 + 간격 4×2 = 104px)보다 좁지 않다
      const actionHead = table.getByRole('columnheader', { name: '작업' });
      // WD-890: 작업 열 머리 폭만으로는 버튼이 칸을 넘는지 모른다 — 가장 넓은 행의 마지막 버튼(삭제)이 자기 칸 안에 들어가는지 직접 잰다.
      // 버튼은 opacity-0 이어도 자리는 차지하므로 호버 없이 잰다.
      const lastButton = table.getByRole('row', { name: /ㄱㄱㄱ/ }).getByRole('button', { name: / 삭제$/ });
      // 표 컨테이너가 넘치지 않고 마지막 버튼이 화면 안에 다 보인다(공용 측정 도우미)
      await expectTableFits(lastButton);
      await expectWithin(lastButton, lastButton.locator('xpath=ancestor::td[1]'));
      // 레이아웃이 자리 잡은 뒤 작업 열 머리 폭을 잰다
      const headBox = await actionHead.boundingBox();
      expect(headBox, '작업 열 머리 영역').not.toBeNull();
      expect(headBox!.width, '작업 열 머리 폭').toBeGreaterThanOrEqual(104);
    });
  }
});

/**
 * WD-1241: 폴더 필터만 걸린 0건은 「저장된 쿼리가 없습니다.」 가 아니라 폴더 맥락 문구를 보인다.
 * 검색어가 함께 걸리면 기존 검색 0건 안내를 유지한다.
 */
test.describe('폴더 필터 0건 빈 상태 (WD-1241)', () => {
  /** 목록 1건·폴더 3개로 진입한 뒤 목록 응답을 0건으로 바꿔 두고, 그 뒤 목록 요청을 잡는 capture 를 돌려준다 */
  async function enterThenEmpty(page: Page) {
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries',
      createPageResponse([createSavedQueryListItem({ id: 1, folder: '매출' })]),
    );
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', ['매출', '분석', '보고서']);
    await page.goto('/analytics/queries');
    await expect(page.getByRole('heading', { name: '저장된 쿼리' })).toBeVisible();
    return mockApi(page, 'GET', '/api/v1/analytics/queries', createPageResponse([]), { capture: true });
  }

  async function pickFolder(page: Page, name: string) {
    await page.getByRole('combobox', { name: '폴더 필터' }).click();
    await page.getByRole('option', { name }).click();
  }

  test('폴더만 걸린 0건의 「필터 초기화」는 폴더를 풀어 목록으로 돌아가고 초점을 폴더 필터로 옮긴다 (WD-1241)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 폴더 없는 첫 조회 캐시(staleTime 30초)를 만료시켜 초기화 뒤 새 요청이 나가게 가짜 시계를 쓴다 — 앱 캐시 설정은 건드리지 않는다
    await page.clock.install();
    await enterThenEmpty(page);
    // 폴더가 걸린 조회만 0건, 폴더 없는 조회는 1건을 돌려주며 요청의 folder 값을 모은다(마지막에 건 route 가 먼저 받는다)
    const folders: Array<string | null> = [];
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const folder = new URL(route.request().url()).searchParams.get('folder');
        folders.push(folder);
        const items = folder ? [] : [createSavedQueryListItem({ id: 1, folder: '매출' })];
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createPageResponse(items)) });
      },
    );
    await pickFolder(page, '분석');
    await expect(page.getByText("'분석' 폴더에 쿼리가 없습니다.")).toBeVisible();

    // 리뷰 후속(PR #1563): 캐시를 stale 로 만든 뒤 초기화 — 새 요청이 나가야 하고 그 요청엔 folder 가 없어야 한다
    await page.clock.fastForward(31_000);
    const before = folders.length;
    await page.getByRole('button', { name: '필터 초기화' }).click();
    await expect.poll(() => folders.length).toBeGreaterThan(before);
    expect(folders.slice(before).every((f) => f === null)).toBe(true);

    await expect(page.getByText("'분석' 폴더에 쿼리가 없습니다.")).toHaveCount(0);
    await expect(page.getByRole('table').getByText('테스트 쿼리')).toBeVisible();
    const folderBox = page.getByRole('combobox', { name: '폴더 필터' });
    await expect(folderBox).toBeFocused();
    await expect(folderBox).toHaveText('전체 폴더');
  });
});
