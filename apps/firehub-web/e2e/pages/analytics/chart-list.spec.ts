import { createChartListItem } from '../../factories/analytics.factory';
import {
  mockAnalyticsAdminPermissions,
  openFirstRowDeleteDialog,
  setupChartBuilderMocks,
  setupChartListMocks,
} from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi, mockDeleteOnceThenNotFound } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickDialogBackdrop } from '../../fixtures/dialog.fixture';
import { enterWithListError } from '../../fixtures/list-retry';
import { expectWithin } from '../../fixtures/long-name-layout';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';
import { expectFocusRingRoom, expectTableFits, TABLE_LAYOUT_WIDTHS } from '../../fixtures/table-layout';

/**
 * 차트 목록 페이지 E2E 테스트 (WD-1437)
 * - 브라우저가 필요한 것만 남겼다: 대표 흐름(@wiring), 초점 이동·키보드·연타(@input), 폭·최소 크기·포커스 링 여백(@layout).
 * - 나머지(표시·탭·삭제 창·영향 범위·빈 상태·조회 실패·쪽 보정)는 src/pages/analytics/ChartListPage.test.tsx 로 옮겼다.
 */
test.describe('차트 목록 페이지', () => {
  test('차트 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 3개 차트 목록을 모킹한 후 목록 페이지 접근
    await setupChartListMocks(page, 3);
    await page.goto('/analytics/charts');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '차트' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '타입' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '쿼리' })).toBeVisible();

    // 차트 행이 3개 렌더링되는지 확인 (fixture에서 생성한 이름 패턴)
    // 셀 내부는 복합 구조이므로 getByText로 확인
    await expect(page.getByText('테스트 차트 1')).toBeVisible();
    await expect(page.getByText('테스트 차트 3')).toBeVisible();

    // 행 수 확인: 헤더 1개 + 데이터 3개 = 총 4개 행
    await expect(page.getByRole('row')).toHaveCount(4);

    // 첫 번째 데이터 행에 BAR 타입 뱃지 '막대'가 표시되는지 확인
    // setupChartListMocks는 기본적으로 chartType: 'BAR'로 생성하므로 '막대' 뱃지 검증
    const firstRow = page.getByRole('row').nth(1);
    await expect(firstRow.locator('[data-slot="badge"]').filter({ hasText: '막대' })).toBeVisible();

    // 첫 번째 데이터 행에 쿼리 이름 '테스트 쿼리'가 표시되는지 확인
    await expect(firstRow.getByText('테스트 쿼리')).toBeVisible();
  });

  test('삭제 확인 창의 배경을 누른 뒤 Escape 로 닫으면 삭제 버튼으로 초점이 돌아온다 (WD-943)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupChartListMocks(page, 2);
    await page.goto('/analytics/charts');

    const trigger = page.getByRole('button', { name: '삭제' }).first();
    const dialog = await openFirstRowDeleteDialog(page);
    const listUrl = page.url();
    await clickDialogBackdrop(page);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(listUrl);
  });

  test('확인 창의 「삭제」를 더블클릭해도 DELETE 는 한 번만 나가고 오류 토스트가 뜨지 않는다 (WD-507)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupChartListMocks(page, 2);
    // 첫 DELETE 204, 두 번째부터 404 — 결함이 있으면 성공·「찾을 수 없습니다」 토스트가 함께 뜬다.
    const del = await mockDeleteOnceThenNotFound(page, '/api/v1/analytics/charts/1', '차트를 찾을 수 없습니다.');
    await page.goto('/analytics/charts');

    const dialog = await openFirstRowDeleteDialog(page);
    const confirm = dialog.getByRole('button', { name: '삭제' });
    // 영향 범위 조회 등으로 잠시 꺼져 있을 수 있어 켜진 뒤 누른다.
    await expect(confirm).toBeEnabled();
    await confirm.dblclick();

    await expect(page.getByText(/차트 "테스트 차트 1".*삭제되었습니다/)).toBeVisible();
    // 두 번째 요청이 늦게 나가는 경우까지 잡도록 네트워크가 가라앉은 뒤(조건 대기) 횟수를 본다.
    await page.waitForLoadState('networkidle');
    expect(del.requests).toEqual(['/api/v1/analytics/charts/1']);
    await expect(page.getByText('찾을 수 없습니다')).toHaveCount(0);
  });

  test('남이 공유한 차트도 Tab·Enter 로 상세에 간다 (WD-933)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 작성자가 내가 아닌 공유 차트 — 편집 버튼이 없어 키보드로 상세에 갈 길이 이름 링크뿐이다
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts',
      createPageResponse([createChartListItem({ id: 7, name: '남의 공유 차트', createdBy: 999, isShared: true })]),
    );
    await setupChartBuilderMocks(page, 7);

    await page.goto('/analytics/charts');
    await page.getByRole('tab', { name: '공유됨' }).click();

    const link = page.getByRole('table').getByRole('link', { name: '남의 공유 차트', exact: true });
    await expect(link).toHaveAttribute('href', '/analytics/charts/7');

    // 행은 키보드 대상이 아니다 — 이름 링크가 유일한 경로
    const row = page.getByRole('row').filter({ hasText: '남의 공유 차트' });
    await expect(row).not.toHaveAttribute('role');
    await expect(row).not.toHaveAttribute('tabindex');
    // 이 시험의 전제 — 남의 공유 항목 행에는 편집 버튼이 없다(aria-label="편집", 작성자 행에서만 그려진다)
    await expect(row.getByRole('button', { name: '편집', exact: true })).toHaveCount(0);

    // 검색 칸에서 Tab 한 번으로 링크에 닿는다
    await page.getByPlaceholder('차트 검색...').focus();
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/analytics\/charts\/7$/);
  });

  test('이름 링크 포커스 링이 잘리지 않는다 (WD-933)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupChartListMocks(page, 1);
    await page.goto('/analytics/charts');

    const link = page.getByRole('table').getByRole('link', { name: '테스트 차트 1', exact: true });
    await expectFocusRingRoom(link);
  });

  test('이름이 매우 긴 차트도 테이블 레이아웃이 깨지지 않는다 (#563)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 회귀 방지: 이름 링크에 truncate가 없으면 긴 이름이 테이블 전체 폭을
    // 뷰포트 밖으로 밀어내 타입/쿼리/작업 버튼 컬럼이 가려진다.
    const longName = '가'.repeat(500);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts',
      createPageResponse([createChartListItem({ id: 99, name: longName })]),
    );

    await page.goto('/analytics/charts');
    const dataRow = page.getByRole('row').nth(1);
    await expect(dataRow).toBeVisible();

    // 이름은 상세 링크(TruncatedLink, WD-933)이고 잘려 보이되 title 속성으로 전체 이름을 노출해야 한다
    const nameLink = dataRow.getByRole('link', { name: longName, exact: true });
    await expect(nameLink).toHaveAttribute('title', longName);
    await expect(nameLink).toHaveClass(/truncate/);

    // 테이블 전체 폭이 뷰포트를 벗어나지 않아야 하며,
    // 같은 행의 "삭제" 작업 버튼(가장 우측 컬럼)이 화면 밖으로 밀려나지 않고 보여야 한다
    const table = page.getByRole('table');
    const viewportWidth = page.viewportSize()?.width ?? 1280;
    const tableBox = await table.boundingBox();
    expect(tableBox?.width ?? 0).toBeLessThanOrEqual(viewportWidth);
    await expect(dataRow.getByLabel('삭제')).toBeVisible();
  });

  test('첫 조회 500 → 다시 시도 → 성공하면 목록 행이 보인다 (WD-987)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupChartListMocks(page, 0);
    const { setOutcome } = await enterWithListError(page, { apiPath: '/api/v1/analytics/charts', pagePath: '/analytics/charts' });
    setOutcome({ status: 200, body: createPageResponse([createChartListItem({ id: 1, name: '재시도 차트' })]) });
    await page.getByRole('button', { name: '다시 시도' }).click();

    await expect(page.getByText('재시도 차트', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    // 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 표에 남는다(WCAG 2.4.3)
    await expect(page.getByRole('table', { name: '차트 목록' })).toBeFocused();
  });

  test('첫 조회 500 → 다시 시도 → 또 500 이면 초점이 새 「다시 시도」 버튼에 있다 (WD-987)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupChartListMocks(page, 0);
    await enterWithListError(page, { apiPath: '/api/v1/analytics/charts', pagePath: '/analytics/charts' });
    await page.getByRole('button', { name: '다시 시도' }).click();

    // 재조회가 다시 실패해 새로 그려진 버튼으로 초점이 돌아와야 body 로 떨어지지 않는다(WCAG 2.4.3)
    await expectTableErrorAlert(page, '서버 오류', { action: '다시 시도' });
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });
});

/**
 * WD-890 — 차트 목록의 탭·행 작업 버튼을 최소 32px 클릭 영역으로 키운다.
 * 28px 버튼·29px 탭은 터치·마우스로 누르기 빠듯해 WD-877(대시보드 목록)과 같은 기준으로 맞춘다.
 */
test.describe('WD-890 클릭 영역 32px', { tag: '@layout' }, () => {
  test('탭 세 개가 모두 32px 이상이다', async ({ authenticatedPage: page }) => {
    // 관리자 권한이어야 조건부 「워크스페이스 전체」 탭까지 세 개가 보인다
    await mockAnalyticsAdminPermissions(page);
    await setupChartListMocks(page, 2);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/analytics/charts');

    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(3);
    for (const tab of await tabs.all()) {
      const box = await tab.boundingBox();
      const label = await tab.textContent();
      expect(box, `${label} 탭 영역`).not.toBeNull();
      expect(box!.height, `${label} 탭 높이`).toBeGreaterThanOrEqual(32);
    }
  });

  test('행 작업 버튼(편집·삭제)이 32×32 이상이고 아이콘은 14px 이다', async ({ authenticatedPage: page }) => {
    await setupChartListMocks(page, 2);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/analytics/charts');

    const firstRow = page.getByRole('row').nth(1);
    await firstRow.hover();
    for (const name of ['편집', '삭제']) {
      // WD-1639: 삭제 버튼 이름은 「<항목 이름> 삭제」라 끝이 「 삭제」인 것으로 찾는다(정규식에는 exact 가 쓰이지 않는다)
      const box = await firstRow.getByRole('button', { name: name === '삭제' ? / 삭제$/ : name, exact: true }).boundingBox();
      expect(box, `${name} 버튼 영역`).not.toBeNull();
      expect(box!.width, `${name} 너비`).toBeGreaterThanOrEqual(32);
      expect(box!.height, `${name} 높이`).toBeGreaterThanOrEqual(32);
    }
    const icon = await firstRow.getByRole('button', { name: '편집', exact: true }).locator('svg').boundingBox();
    expect(icon, '편집 아이콘 영역').not.toBeNull();
    expect(icon!.width).toBeCloseTo(14, 0);
  });

  for (const width of [768, ...TABLE_LAYOUT_WIDTHS]) {
    test(`${width}px 폭에서 가장 넓은 행(60자 이름·공유 배지·긴 설명·긴 쿼리 이름)이 있어도 표가 넘치지 않고 작업 열이 버튼을 담는다`, async ({
      authenticatedPage: page,
    }) => {
      // 표준 목록 모킹 뒤 목록 응답만 가장 넓어지기 쉬운 행으로 덮어쓴다
      await setupChartListMocks(page, 2);
      await mockApi(
        page,
        'GET',
        '/api/v1/analytics/charts',
        createPageResponse([
          createChartListItem({
            id: 1,
            name: 'ㄱ'.repeat(60),
            isShared: true,
            description: '관할 구역·출동 유형·장비 종류별로 나눠 주간 추이와 전년 대비를 한 화면에 모아 보는 긴 설명',
            savedQueryName: '본부별 화재 출동 현황과 장비 가동률을 함께 보는 운영 쿼리 2026년 하반기',
          }),
          createChartListItem({ id: 2, name: '일반 차트 2' }),
        ]),
      );
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/analytics/charts');

      const table = page.getByRole('table', { name: '차트 목록' });
      // 로딩 골격 행이 아니라 실제 행이 그려진 뒤에 잰다
      await expect(table.getByRole('row', { name: /일반 차트 2/ })).toBeVisible();
      // 작업 열 머리 폭이 버튼 2개(32×2 + 간격 4 = 68px)보다 좁지 않다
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
      expect(headBox!.width, '작업 열 머리 폭').toBeGreaterThanOrEqual(68);
    });
  }
});
