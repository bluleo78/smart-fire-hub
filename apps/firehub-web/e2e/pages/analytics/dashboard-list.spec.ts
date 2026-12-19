import { createDashboard, createDashboardListItem } from '../../factories/analytics.factory';
import {
  mockAnalyticsAdminPermissions,
  openFirstRowDeleteDialog,
  setupDashboardEditorMocks,
  setupDashboardListMocks,
} from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi, mockDeleteOnceThenNotFound } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { enterWithListError } from '../../fixtures/list-retry';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';
import { expectFocusRingRoom, expectLongValueTruncated, expectTableFits } from '../../fixtures/table-layout';

/**
 * 대시보드 목록 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 목록 페이지 UI를 검증한다.
 * - WD-1437: happy-dom 으로 지킬 수 있는 시험(목록 표시·탭·만들기·삭제·설정 payload·자동 새로고침 검증 오류·공유됨 빈 상태·조회 실패)은
 *   src/pages/analytics/DashboardListPage.test.tsx 로 옮겼다. 여기에는 판정 태그를 단 시험만 남는다 —
 *   @wiring(화면 대표 흐름)·@input(연타·초점·키보드)·@layout(폭·말줄임·히트 영역·포커스 링).
 */
test.describe('대시보드 목록 페이지', () => {
  test('대시보드 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 3개 대시보드 목록을 모킹한 후 목록 페이지 접근
    await setupDashboardListMocks(page, 3);
    await page.goto('/analytics/dashboards');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '대시보드' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '위젯' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '수정일' })).toBeVisible();

    // 대시보드 행이 3개 렌더링되는지 확인 (fixture에서 생성한 이름 패턴)
    // 셀 내부는 복합 구조이므로 getByText로 확인
    await expect(page.getByText('테스트 대시보드 1')).toBeVisible();
    await expect(page.getByText('테스트 대시보드 3')).toBeVisible();

    // 행 수 확인: 헤더 1개 + 데이터 3개 = 총 4개 행
    await expect(page.getByRole('row')).toHaveCount(4);

    // 첫 번째 데이터 행에 위젯 수 '1개'가 표시되는지 확인
    // DashboardListPage는 widgetCount를 "{widgetCount}개" 형식의 plain text로 렌더링함
    // createDashboardListItem 기본값: widgetCount: 1
    // exact:true 필수 — 부분일치면 수정일 상대시간("N개월 전")의 "…1개…"와도 매칭돼 strict 위반이 난다.
    const firstRow = page.getByRole('row').nth(1);
    await expect(firstRow.getByText('1개', { exact: true })).toBeVisible();
  });

  test('생성 버튼을 빠르게 두 번 클릭해도 POST가 한 번만 호출된다 (#546)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 1);
    await page.goto('/analytics/dashboards');

    // 응답을 약간 지연시켜 isPending 리렌더가 반영되기 전에
    // 두 번째 클릭이 도착할 수 있는 레이스 윈도우를 넓힌다.
    let postCount = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/dashboards' && url.search === '',
      async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        postCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 200));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createDashboard({ id: 10, name: '더블클릭 대시보드' })),
        });
      },
    );
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/10', createDashboard({ id: 10, name: '더블클릭 대시보드' }));
    await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });

    await page.getByRole('button', { name: '새 대시보드' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('textbox', { name: '이름', exact: true }).fill('더블클릭 대시보드');

    // "생성" 버튼을 빠르게 두 번 클릭 (더블클릭 시뮬레이션)
    const createButton = page.getByRole('dialog').getByRole('button', { name: '만들기' });
    await createButton.dblclick();

    // 다이얼로그가 닫힐 때까지(=요청 완료) 대기 후 POST 호출 횟수 검증
    await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 5000 });
    expect(postCount).toBe(1);
  });

  test('창이 닫혀 있으면 삭제 확인 창을 감싼 요소가 자리를 차지하지 않는다 (WD-943)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 2);
    await page.goto('/analytics/dashboards');

    // 트리거 바로 다음 형제가 클릭 차단용 래퍼(span)다 — 없거나(감싸지 않음) 상자를 만들면(레이아웃 변화) 실패한다.
    const trigger = page.getByRole('button', { name: '삭제' }).first();
    await expect(trigger).toBeVisible();
    const wrapper = await trigger.evaluate((el) => {
      const next = el.nextElementSibling;
      return next ? { tag: next.tagName, rects: next.getClientRects().length } : null;
    });
    expect(wrapper).toEqual({ tag: 'SPAN', rects: 0 });
  });

  test('확인 창의 「삭제」를 더블클릭해도 DELETE 는 한 번만 나가고 오류 토스트가 뜨지 않는다 (WD-507)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDashboardListMocks(page, 2);
    // 첫 DELETE 204, 두 번째부터 404 — 결함이 있으면 성공·「찾을 수 없습니다」 토스트가 함께 뜬다.
    const del = await mockDeleteOnceThenNotFound(page, '/api/v1/analytics/dashboards/1', '대시보드를 찾을 수 없습니다.');
    await page.goto('/analytics/dashboards');

    const dialog = await openFirstRowDeleteDialog(page);
    const confirm = dialog.getByRole('button', { name: '삭제' });
    // 영향 범위 조회 등으로 잠시 꺼져 있을 수 있어 켜진 뒤 누른다.
    await expect(confirm).toBeEnabled();
    await confirm.dblclick();

    await expect(page.getByText(/대시보드 "테스트 대시보드 1".*삭제되었습니다/)).toBeVisible();
    // 두 번째 클릭은 첫 클릭과 같은 틱에 요청을 보내므로 첫 응답(토스트)이 그려진 시점에 요청 수는 이미 정해져 있다 — 창이 닫힌 뒤 횟수를 본다
    await expect(dialog).toBeHidden();
    expect(del.requests).toEqual(['/api/v1/analytics/dashboards/1']);
    await expect(page.getByText('찾을 수 없습니다')).toHaveCount(0);
  });

  test('남이 공유한 대시보드도 Tab·Enter 로 상세에 간다 (WD-933)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 작성자가 내가 아닌 공유 대시보드 — 편집 버튼이 없어 키보드로 상세에 갈 길이 이름 링크뿐이다
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/dashboards',
      createPageResponse([createDashboardListItem({ id: 7, name: '남의 공유 대시보드', createdBy: 999, isShared: true })]),
    );
    await setupDashboardEditorMocks(page, 7);

    await page.goto('/analytics/dashboards');
    await page.getByRole('tab', { name: '공유됨' }).click();

    const link = page.getByRole('table').getByRole('link', { name: '남의 공유 대시보드', exact: true });
    await expect(link).toHaveAttribute('href', '/analytics/dashboards/7');

    // 행은 키보드 대상이 아니다 — 이름 링크가 유일한 경로
    const row = page.getByRole('row').filter({ hasText: '남의 공유 대시보드' });
    await expect(row).not.toHaveAttribute('role');
    await expect(row).not.toHaveAttribute('tabindex');
    // 이 시험의 전제 — 남의 공유 항목 행에는 편집 버튼이 없다(aria-label="편집", 작성자 행에서만 그려진다)
    await expect(row.getByRole('button', { name: '편집', exact: true })).toHaveCount(0);

    // 검색 칸에서 Tab 한 번으로 링크에 닿는다
    await page.getByPlaceholder('대시보드 검색...').focus();
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/analytics\/dashboards\/7$/);
  });

  test('이름 링크 포커스 링이 잘리지 않는다 (WD-933)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 1);
    await page.goto('/analytics/dashboards');

    const link = page.getByRole('table').getByRole('link', { name: '테스트 대시보드 1', exact: true });
    await expectFocusRingRoom(link);
  });

  test('이름이 매우 긴 대시보드도 테이블 레이아웃이 깨지지 않는다 (#563)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 회귀 방지: 이름 링크에 truncate가 없으면 긴 이름이 테이블 전체 폭을
    // 뷰포트 밖으로 밀어내 상태/생성자/작업 버튼 컬럼이 가려진다.
    const longName = '가'.repeat(500);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/dashboards',
      createPageResponse([createDashboardListItem({ id: 99, name: longName })]),
    );

    await page.goto('/analytics/dashboards');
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

  test('말줄임된 대시보드 설명은 마우스를 올리면 전체가 보인다 (WD-945)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 회귀 방지: 설명은 truncate 로 잘리므로 title 속성이 없으면 전체 내용을 볼 방법이 없다.
    // 설명이 없는 행에는 빈 <p title> 이 남지 않아야 한다.
    const longDesc = '설명'.repeat(250);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/dashboards',
      createPageResponse([
        createDashboardListItem({ id: 98, name: '긴 설명 대시보드', description: longDesc }),
        createDashboardListItem({ id: 97, name: '설명 없는 대시보드', description: null }),
      ]),
    );

    await page.goto('/analytics/dashboards');

    // 말줄임 공용 단언: 실제로 잘렸는지(scrollWidth > clientWidth) + 전체 값이 title 에 있는지
    const desc = page.getByText(longDesc, { exact: true });
    await expectLongValueTruncated(desc, longDesc);

    // 행이 실제로 그려졌는지 먼저 확인해야 아래 "설명 없음" 단언이 빈 결과로 통과하지 않는다
    const noDescRow = page.getByRole('row').filter({ hasText: '설명 없는 대시보드' });
    await expect(noDescRow).toBeVisible();
    await expect(noDescRow.locator('p.truncate')).toHaveCount(0);
  });

  test('행 작업 버튼(편집·설정·삭제)과 탭이 최소 32×32px 히트 영역을 가진다 (WD-877)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 2);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/analytics/dashboards');

    const firstRow = page.getByRole('row').nth(1);
    for (const name of ['편집', '설정', '삭제']) {
      // WD-1639: 삭제 버튼 이름은 「<항목 이름> 삭제」라 끝이 「 삭제」인 것으로 찾는다(정규식에는 exact 가 쓰이지 않는다)
      const box = await firstRow.getByRole('button', { name: name === '삭제' ? / 삭제$/ : name, exact: true }).boundingBox();
      expect(box, `${name} 버튼 영역`).not.toBeNull();
      expect(box!.width, `${name} 너비`).toBeGreaterThanOrEqual(32);
      expect(box!.height, `${name} 높이`).toBeGreaterThanOrEqual(32);
    }
    // 탭은 데스크톱(고정 h-10)과 모바일(390 — TabsList 가 h-auto 로 풀림) 두 폭에서 모두 잰다
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      for (const name of ['내 대시보드', '공유됨']) {
        const box = await page.getByRole('tab', { name, exact: true }).boundingBox();
        expect(box, `${viewport.width}px ${name} 탭 영역`).not.toBeNull();
        expect(box!.height, `${viewport.width}px ${name} 탭 높이`).toBeGreaterThanOrEqual(32);
      }
    }
  });

  test('관리자 전용 「워크스페이스 전체」 탭도 모바일(390)에서 32px 이상이고 화면 안에 들어온다 (WD-877 리뷰 후속)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 목록 수준 선택자([&>[role=tab]]:min-h-8)를 둔 까닭인 조건부 탭 — 관리자 권한으로 켜서 직접 잰다
    await mockAnalyticsAdminPermissions(page);
    await setupDashboardListMocks(page, 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/analytics/dashboards');

    const box = await page.getByRole('tab', { name: '워크스페이스 전체', exact: true }).boundingBox();
    expect(box, '워크스페이스 전체 탭 영역').not.toBeNull();
    expect(box!.height, '워크스페이스 전체 탭 높이').toBeGreaterThanOrEqual(32);
    // 모바일에서 목록이 줄바꿈되며 세 번째 탭이 오른쪽 밖으로 잘리지 않는다(눌 수 있어야 한다)
    expect(box!.x + box!.width, '워크스페이스 전체 탭 오른쪽 끝').toBeLessThanOrEqual(390);
  });

  test('작업 열이 버튼 3개를 담고, 768 폭에서 긴 이름·배지 행이 있어도 목록 표가 가로로 넘치지 않는다 (WD-877 리뷰 후속)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 가장 넓어지기 쉬운 행: 긴 이름·설명 + 공유 배지 + 자동 갱신 배지
    const longRow = createDashboardListItem({
      id: 1,
      name: '본부별 화재 출동 현황과 장비 가동률을 함께 보는 운영 대시보드 2026년 하반기',
      description: '관할 구역·출동 유형·장비 종류별로 나눠 주간 추이와 전년 대비를 한 화면에 모아 본다',
      isShared: true,
      autoRefreshSeconds: 3600,
    });
    const plainRow = createDashboardListItem({ id: 2, name: '테스트 대시보드 2' });
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards', createPageResponse([longRow, plainRow]));
    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto('/analytics/dashboards');

    const table = page.getByRole('table', { name: '대시보드 목록' });
    // 로딩 골격 행이 아니라 실제 행이 그려진 뒤에 잰다
    await expect(table.getByRole('row', { name: /테스트 대시보드 2/ })).toBeVisible();
    // 작업 열 머리 폭이 버튼 묶음(32×3 + 간격 4×2 = 104px)보다 좁지 않다
    const actionHead = table.getByRole('columnheader', { name: '작업' });
    const headBox = await actionHead.boundingBox();
    expect(headBox, '작업 열 머리 영역').not.toBeNull();
    expect(headBox!.width, '작업 열 머리 폭').toBeGreaterThanOrEqual(104);
    // 표 컨테이너가 가로로 넘치지 않고 작업 열이 화면 안에 다 보인다(공용 측정 도우미)
    await expectTableFits(actionHead);
  });

  test('첫 조회 500 → 다시 시도 → 성공하면 목록 행이 보인다 (WD-987)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 0);
    const { setOutcome } = await enterWithListError(page, { apiPath: '/api/v1/analytics/dashboards', pagePath: '/analytics/dashboards' });
    setOutcome({ status: 200, body: createPageResponse([createDashboardListItem({ id: 1, name: '재시도 대시보드' })]) });
    await page.getByRole('button', { name: '다시 시도' }).click();

    await expect(page.getByText('재시도 대시보드', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    // 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 표에 남는다(WCAG 2.4.3)
    await expect(page.getByRole('table', { name: '대시보드 목록' })).toBeFocused();
  });

  test('첫 조회 500 → 다시 시도 → 또 500 이면 초점이 새 「다시 시도」 버튼에 있다 (WD-987)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 0);
    await enterWithListError(page, { apiPath: '/api/v1/analytics/dashboards', pagePath: '/analytics/dashboards' });
    await page.getByRole('button', { name: '다시 시도' }).click();

    // 재조회가 다시 실패해 새로 그려진 버튼으로 초점이 돌아와야 body 로 떨어지지 않는다(WCAG 2.4.3)
    await expectTableErrorAlert(page, '서버 오류', { action: '다시 시도' });
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });
});

/**
 * WD-876 — 자동 새로고침 검증 오류를 토스트 대신 입력 칸 아래에 보이고, 허용 범위를 칸에서 안내한다.
 * 토스트는 몇 초 뒤 사라져 무엇이 틀렸는지 다시 볼 수 없고 칸과 이어지지 않았다.
 */
test.describe('자동 새로고침 인라인 오류 (WD-876)', () => {
  /** 생성 다이얼로그를 열고 POST 캡처를 건 상태를 준비한다 */
  async function openCreateDialog(page: import('@playwright/test').Page) {
    await setupDashboardListMocks(page, 1);
    await page.goto('/analytics/dashboards');
    const newDashboard = createDashboard({ id: 10, name: '운영 현황' });
    const post = await mockApi(page, 'POST', '/api/v1/analytics/dashboards', newDashboard, { capture: true });
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/10', newDashboard);
    await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });
    await page.getByRole('button', { name: '새 대시보드' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    return { dialog, post };
  }

  /**
   * 칸에 포커스가 **닿는 그 순간**의 aria-describedby·aria-invalid 를 기록한다(WD-876 리뷰 후속 반려).
   * 오류에 role=alert 가 없으므로(announceError={false}) 처음 실패한 오류는 포커스 순간 칸에 연결돼 있어야만 읽힌다 —
   * 포커스를 오류가 그려지기 전에 옮기면 그 순간 연결이 비어 있어 최종 DOM 만 보는 단언으로는 잡히지 않는다.
   */
  async function recordFocusMoments(input: import('@playwright/test').Locator) {
    await input.evaluate((el) => {
      const log: { describedBy: string; invalid: string | null }[] = [];
      (window as unknown as { __focusLog: typeof log }).__focusLog = log;
      el.addEventListener('focus', () =>
        log.push({ describedBy: el.getAttribute('aria-describedby') ?? '', invalid: el.getAttribute('aria-invalid') }),
      );
    });
  }
  /** 기록된 마지막 포커스 순간 */
  async function lastFocusMoment(page: import('@playwright/test').Page) {
    return page.evaluate(() => {
      const log = (window as unknown as { __focusLog: { describedBy: string; invalid: string | null }[] }).__focusLog;
      return log[log.length - 1];
    });
  }

  test('처음 실패한 오류도 읽힌다 — 포커스가 닿는 순간 칸에 오류가 이미 연결돼 있다(만들기·설정)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const { dialog } = await openCreateDialog(page);
    await dialog.getByRole('textbox', { name: '이름', exact: true }).fill('운영 현황');
    const input = dialog.getByLabel('자동 새로고침 (초)');
    await input.fill('3');
    await recordFocusMoments(input);
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(input).toBeFocused();
    const created = await lastFocusMoment(page);
    expect(created.describedBy.split(' ')).toContain('dash-refresh-error');
    expect(created.invalid).toBe('true');

    // 설정 창 — 같은 규칙
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).not.toBeVisible();
    await page.getByRole('row', { name: /대시보드/ }).first().getByLabel('설정').click();
    const settings = page.getByRole('dialog', { name: '대시보드 설정' });
    await expect(settings).toBeVisible();
    const editInput = settings.getByLabel('자동 새로고침 (초)');
    await editInput.fill('5.5');
    await recordFocusMoments(editInput);
    await settings.getByRole('button', { name: '저장' }).click();
    await expect(editInput).toBeFocused();
    const edited = await lastFocusMoment(page);
    expect(edited.describedBy.split(' ')).toContain('edit-dash-refresh-error');
    expect(edited.invalid).toBe('true');
  });

  // 24시간 초과 문구·POST 없음은 DashboardListPage.test.tsx 가 지킨다. 여기에는 happy-dom 이 못 지키는 초점 되돌림만 남긴다:
  // 다른 칸으로 옮겼다가 같은 잘못된 값으로 다시 만들어도 포커스가 다시 그 칸으로 온다(WD-876).
  test('새 대시보드 — 같은 잘못된 값으로 다시 만들면 포커스가 다시 그 칸으로 온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { dialog, post } = await openCreateDialog(page);
    await dialog.getByRole('textbox', { name: '이름', exact: true }).fill('운영 현황');
    const input = dialog.getByLabel('자동 새로고침 (초)');
    await input.fill('86401');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.locator('#dash-refresh-error')).toBeVisible();
    await expect(input).toBeFocused();

    // 다른 칸으로 옮겼다가 같은 잘못된 값으로 다시 만들어도 포커스가 다시 그 칸으로 온다
    await dialog.getByRole('textbox', { name: '이름', exact: true }).focus();
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.getByLabel('자동 새로고침 (초)')).toBeFocused();
    expect(post.requests.length).toBe(0);
  });

});
