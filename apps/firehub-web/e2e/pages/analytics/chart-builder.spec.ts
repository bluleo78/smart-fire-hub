import type { Page, Route } from '@playwright/test';

import { createChart, createQueryResult } from '../../factories/analytics.factory';
import {
  setupChartBuilderMocks,
  setupNewChartBuilderMocks,
} from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 차트 빌더 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 차트 빌더 UI를 검증한다.
 */
test.describe('차트 빌더 페이지', () => {
  test('새 차트 빌더가 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 새 차트 빌더에서 필요한 쿼리 목록 API 모킹
    await setupNewChartBuilderMocks(page);

    await page.goto('/analytics/charts/new');

    // 툴바의 "새 차트" 텍스트 확인
    await expect(page.getByText('새 차트')).toBeVisible();

    // 저장 버튼이 존재하는지 확인
    await expect(page.getByRole('button', { name: '저장' })).toBeVisible();
  });

  // 회귀 방지(#433): 툴바 제목이 <span> 이라 문서 개요에 heading 이 없던 결함.
  // 신규/기존 두 분기 모두 h1 을 정확히 1개만 내야 한다(중복 h1 도 회귀).
  test('툴바 제목이 h1 heading 으로 렌더된다 (#433)', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    await page.goto('/analytics/charts/new');

    const newH1 = page.getByRole('heading', { level: 1 });
    await expect(newH1).toHaveCount(1);
    await expect(newH1).toHaveText('새 차트');

    await setupChartBuilderMocks(page, 1);
    await page.goto('/analytics/charts/1');

    const savedH1 = page.getByRole('heading', { level: 1 });
    await expect(savedH1).toHaveCount(1);
    await expect(savedH1).toHaveText('테스트 차트');
  });

  test('기존 차트 로드 시 차트 이름이 툴바에 표시된다', async ({ authenticatedPage: page }) => {
    // 차트 ID=1 관련 API 모킹
    await setupChartBuilderMocks(page, 1);

    await page.goto('/analytics/charts/1');

    // 차트 이름이 툴바에 표시되는지 확인 (팩토리 기본값: '테스트 차트')
    await expect(page.getByText('테스트 차트')).toBeVisible();

    // 차트 타입 패널에 BAR('막대 차트') 버튼이 selected 상태(variant="default")인지 확인
    // ChartTypeSelector는 icon 버튼으로 구성되며, aria-label에 레이블명이 있다
    await expect(page.getByRole('button', { name: '막대 차트' })).toBeVisible();

    // 데이터 소스 패널의 Select 트리거에 '테스트 쿼리'가 표시되는지 확인
    // existingChart.savedQueryId(=1)가 queries 목록과 매칭되면 Select에 해당 이름이 표시됨
    // setupChartBuilderMocks가 createSavedQueryList(3)을 모킹하므로 id=1 → '저장 쿼리 1'
    // 단, savedQueryId=1이 선택되면 SelectTrigger에 '저장 쿼리 1'이 표시됨
    await expect(page.getByRole('combobox')).toContainText('저장 쿼리 1');
  });

  test('차트 타입 패널이 표시된다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);

    await page.goto('/analytics/charts/new');

    // "차트 타입" 카드 타이틀 확인
    await expect(page.getByText('차트 타입')).toBeVisible();
  });

  // 회귀 가드(WD-349): 선택된 차트 타입이 색으로만 보이면 화면 읽기 프로그램 사용자는 현재 타입을 알 수 없다.
  // 버튼 묶음은 「차트 타입」 그룹이고, 선택된 버튼만 aria-pressed=true 여야 하며 타입을 바꾸면 선택이 옮겨 간다.
  test('차트 타입 버튼은 선택 상태를 aria-pressed 로 알린다 (WD-349)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await page.goto('/analytics/charts/new');

    const group = page.getByRole('group', { name: '차트 타입' });
    await expect(group.getByRole('button')).toHaveCount(17);
    // 기본 타입은 막대 차트 — 나머지 16개는 눌리지 않은 상태
    await expect(group.getByRole('button', { name: '막대 차트' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);

    await group.getByRole('button', { name: '선 차트' }).click();
    await expect(group.getByRole('button', { name: '선 차트' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(group.getByRole('button', { name: '막대 차트' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  });

  test('데이터 소스(쿼리 선택) 패널이 표시된다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);

    await page.goto('/analytics/charts/new');

    // "데이터 소스" 카드 타이틀 확인
    await expect(page.getByText('데이터 소스')).toBeVisible();

    // 쿼리 실행 버튼 확인
    await expect(page.getByRole('button', { name: '쿼리 실행' })).toBeVisible();

    // createSavedQueryList(3)으로 생성된 쿼리 목록에서 첫 번째 항목 '저장 쿼리 1'이 선택 가능한지 확인
    // Select 드롭다운은 트리거 클릭 후에만 SelectContent가 렌더링되므로 먼저 열어야 한다
    await page.getByRole('combobox').click();
    await expect(page.getByRole('option', { name: '저장 쿼리 1' })).toBeVisible();
  });

  // 회귀 가드(WD-1536): 비활성 「쿼리 실행」 버튼에는 사유 안내가 없어 왜 못 누르는지 알 수 없었다 —
  // 다운로드와 같은 방식(ExportBlockedTooltip)으로 hover 사유와 트리거 접근 이름을 단다.
  // @input — hover 로 뜨는 툴팁은 happy-dom 이 재지 못한다.
  test('새 차트: 쿼리 실행이 비활성이면 hover 시 사유 툴팁이 뜨고 트리거 접근 이름에 사유가 든다 (WD-1536)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await page.goto('/analytics/charts/new');

    const runButton = page.getByRole('button', { name: '쿼리 실행' });
    await expect(runButton).toBeDisabled();

    // 비활성 버튼은 포인터 이벤트가 막혀 툴팁이 안 뜨므로 포커스 가능한 트리거 span 에 호버한다
    const tooltipTrigger = page.getByRole('group', {
      name: '쿼리 실행 — 쿼리를 선택하면 실행할 수 있습니다.',
    });
    await expect(tooltipTrigger).toBeVisible();
    await tooltipTrigger.hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toHaveText('쿼리를 선택하면 실행할 수 있습니다.');

    // 툴팁은 화면 반대편이 아니라 버튼 근처 같은 칸에 뜬다
    const buttonBox = await runButton.boundingBox();
    const tooltipBox = await tooltip.boundingBox();
    expect(buttonBox).not.toBeNull();
    expect(tooltipBox).not.toBeNull();
    expect(Math.abs(tooltipBox!.y - buttonBox!.y)).toBeLessThan(200);
  });

  // 회귀 가드(WD-1536): 실행 중「쿼리 실행」도 비활성이라 사유가 필요하다 — 툴팁 세 분기 중 isRunning 문구.
  // 응답을 게이트로 묶어 «응답 대기 중» 상태가 단언 동안 유지된다(타이머 지연은 경쟁을 만든다).
  // @input — hover 로 뜨는 툴팁은 happy-dom 이 재지 못한다.
  test('새 차트: 쿼리 실행 중에는 hover 시 「실행하는 중」 사유 툴팁이 뜬다 (WD-1536)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    let releaseRun: (() => void) | undefined;
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/1/execute',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await runGate;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createQueryResult()),
        });
      },
    );
    await page.goto('/analytics/charts/new');
    await page.getByRole('combobox', { name: '저장된 쿼리' }).click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();

    await page.getByRole('button', { name: '쿼리 실행' }).click();
    const runButton = page.getByRole('button', { name: '쿼리 실행' });
    await expect(runButton).toBeDisabled();

    // 비활성 버튼은 포인터 이벤트가 막혀 툴팁이 안 뜨므로 포커스 가능한 트리거 span 에 호버한다
    const tooltipTrigger = page.getByRole('group', {
      name: '쿼리 실행 — 쿼리를 실행하는 중입니다.',
    });
    await expect(tooltipTrigger).toBeVisible();
    await tooltipTrigger.hover();
    await expect(page.getByRole('tooltip')).toHaveText('쿼리를 실행하는 중입니다.');

    // 게이트를 열어 실행을 끝낸다 — 응답 대기 상태를 테스트 밖으로 남기지 않는다
    releaseRun!();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
  });

  test('미리보기 패널에 초기 안내 메시지가 표시된다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);

    await page.goto('/analytics/charts/new');

    // 쿼리 실행 전 미리보기 안내 문구 확인
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeVisible();
  });

  test('새 차트 저장 — 저장 다이얼로그에서 POST payload 검증', { tag: '@smoke' }, async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    // 쿼리 실행 API 모킹: columns=['id','name','value'] → xAxis='name', yAxis=['id'] 자동 설정
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/1/execute',
      createQueryResult(),
    );

    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/charts',
      { id: 99, name: '화재 현황 차트', chartType: 'BAR' },
      { capture: true },
    );

    await page.goto('/analytics/charts/new');
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeVisible();

    // 쿼리 선택
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();

    // 쿼리 실행 → axis 자동 설정
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();

    // 저장 버튼 클릭 → 저장 다이얼로그 열기
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('heading', { name: '새 차트' })).toBeVisible();

    // 차트 이름 입력
    await page.getByPlaceholder('차트 이름을 입력하세요').fill('화재 현황 차트');

    // 저장 버튼 클릭 (다이얼로그 내)
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();

    // POST payload 검증
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '화재 현황 차트' });
  });

  // WD-1358 테스트 공용 로케이터 — 툴바 저장 버튼·「저장된 쿼리」 칸·쿼리 필수 오류 줄
  const toolbarSave = (page: Page) => page.getByRole('button', { name: '저장', exact: true });
  const queryTrigger = (page: Page) => page.getByRole('combobox', { name: '저장된 쿼리' });
  const queryRequiredAlert = (page: Page) =>
    page.getByRole('alert').filter({ hasText: '쿼리를 선택하면 저장할 수 있습니다.' });

  // 회귀 가드(WD-1358): 쿼리 없이 저장을 누르면 저장 창이 열렸다가 만들기에서야 토스트로 쿼리를 고르라고 했다.
  // 쿼리 칸은 창 뒤에 가려져 어디를 고칠지 안 보이므로, 창을 열지 않고 칸에 포커스·인라인 오류를 낸다.
  test('새 차트: 쿼리 없이 저장을 누르면 창이 열리지 않고 「저장된 쿼리」 칸에 포커스·오류가 보인다 (WD-1358)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    // 차트 생성 POST 가 한 건도 나가지 않는지 확인하기 위해 요청을 센다
    let chartPostCount = 0;
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/v1/analytics/charts') {
        chartPostCount += 1;
      }
    });
    await page.goto('/analytics/charts/new');

    await toolbarSave(page).click();

    const trigger = queryTrigger(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-invalid', 'true');
    await expect(
      queryRequiredAlert(page),
    ).toBeVisible();
    // 오류는 저장 버튼 바로 아래에서 시작하고, 우측 끝이 저장 버튼 우측 끝에 고정된 절대배치다(WD-1536) —
    // 툴바 형제(제목·다운로드)를 밀지 않고 오른쪽을 기준으로 왼쪽으로 자란다. 좌측 데이터 소스 패널과는 떨어져 있다.
    const saveBox = await toolbarSave(page).boundingBox();
    const alertBox = await queryRequiredAlert(page).boundingBox();
    expect(saveBox).not.toBeNull();
    expect(alertBox).not.toBeNull();
    expect(alertBox!.y).toBeGreaterThan(saveBox!.y + saveBox!.height);
    expect(Math.abs(alertBox!.x + alertBox!.width - saveBox!.x - saveBox!.width)).toBeLessThan(60);
    // 토스트로 중복 안내하지 않는다
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '쿼리를 선택하세요.' })).toHaveCount(0);
    expect(chartPostCount).toBe(0);
  });

  test('새 차트: 오류가 뜬 뒤 쿼리를 고르면 오류가 사라지고 저장 창이 열린다 (WD-1358)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/charts',
      { id: 99, name: '새 차트', chartType: 'BAR' },
      { capture: true },
    );
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/99',
      createChart({ id: 99, name: '새 차트', savedQueryId: 1, savedQueryName: '저장 쿼리 1' }),
    );
    await page.goto('/analytics/charts/new');

    await toolbarSave(page).click();
    const trigger = queryTrigger(page);
    const errorAlert = queryRequiredAlert(page);
    await expect(errorAlert).toBeVisible();

    await trigger.click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await expect(errorAlert).toHaveCount(0);
    await expect(trigger).not.toHaveAttribute('aria-invalid', 'true');

    // 저장은 쿼리를 실행해 축 설정이 채워진 뒤에만 가능하다
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();

    await toolbarSave(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    // 쿼리를 고른 뒤 저장까지 마치면 요청 본문에 고른 쿼리가 실린다(WD-1358 후속)
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('이름').fill('쿼리 선택 뒤 저장 차트');
    await dialog.getByRole('button', { name: '만들기' }).click();
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '쿼리 선택 뒤 저장 차트', savedQueryId: 1 });
  });

  test('새 차트: 쿼리 목록 조회가 실패한 채 저장을 누르면 인라인 오류 대신 사유 토스트를 보이고 창은 열리지 않는다 (WD-1358)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    // 뒤에 등록한 라우트가 먼저 적용되므로 목록 조회만 500 으로 덮어쓴다
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ status: 500, error: 'Internal Server Error', message: '서버 오류' }),
        });
      },
    );
    await page.goto('/analytics/charts/new');
    await expect(page.getByText('저장 쿼리 목록을 불러오지 못했습니다.')).toBeVisible();

    await toolbarSave(page).click();

    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: '저장 쿼리 목록을 불러오지 못해 저장할 수 없습니다.' }),
    ).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 고를 수 없는 칸에 「쿼리를 선택하면…」 인라인 오류를 중복으로 띄우지 않는다
    await expect(
      queryRequiredAlert(page),
    ).toHaveCount(0);
  });

  // 회귀 가드(WD-1358 후속): 같은 글자의 role="alert" 줄이 그대로 있으면 두 번째 저장에서 스크린리더가 다시 읽지 않는다 —
  // 저장을 누를 때마다 오류 줄이 새로 마운트돼야 한다. 이전 줄이 DOM 에서 떨어졌는지(isConnected)로 확인한다.
  test('새 차트: 쿼리 없이 저장을 다시 누르면 오류 줄이 새로 마운트된다 (WD-1358)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await page.goto('/analytics/charts/new');
    // 쿼리 목록을 불러오는 중에 누르면 사유 토스트가 먼저 나오므로 목록이 뜬 뒤에 누른다
    await expect(queryTrigger(page)).toBeEnabled();

    await toolbarSave(page).click();
    const firstAlert = await queryRequiredAlert(page).elementHandle();
    expect(firstAlert).not.toBeNull();

    await toolbarSave(page).click();
    await expect(queryRequiredAlert(page)).toBeVisible();
    expect(await firstAlert!.evaluate((el) => el.isConnected)).toBe(false);
  });

  // 회귀 가드(WD-1358 후속): 저장된 쿼리가 하나도 없으면 「쿼리를 선택하면…」은 고를 것이 없는 막다른 안내다 —
  // 같은 자리에 쿼리가 없다는 안내와 쿼리를 만드는 화면으로 가는 링크를 보인다.
  test('새 차트: 저장된 쿼리가 0건이면 쿼리가 없다는 안내와 쿼리 만들기 링크를 보인다 (WD-1358)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    // 뒤에 등록한 라우트가 먼저 적용되므로 목록만 빈 페이지로 덮어쓴다
    await mockApi(page, 'GET', '/api/v1/analytics/queries', createPageResponse([]));
    await page.goto('/analytics/charts/new');
    // 쿼리 목록을 불러오는 중에 누르면 사유 토스트가 먼저 나오므로 목록이 뜬 뒤에 누른다
    await expect(queryTrigger(page)).toBeEnabled();

    await toolbarSave(page).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    const alert = page.getByRole('alert').filter({ hasText: '저장된 쿼리가 없습니다.' });
    await expect(alert).toBeVisible();
    await expect(alert.getByRole('link', { name: '쿼리 만들기' })).toHaveAttribute('href', '/analytics/queries/new');
    // 고를 것이 없는데 「쿼리를 선택하면…」 문구를 띄우지 않는다
    await expect(queryRequiredAlert(page)).toHaveCount(0);
  });

  // 회귀 가드(WD-1358 후속): 설정이 잠긴 차트는 쿼리 칸이 비활성이라 고칠 수 없다 — 인라인 오류 대신 사유 토스트로 알린다.
  test('설정이 잠긴 차트에 쿼리가 없으면 인라인 오류 대신 사유 토스트를 보이고 창은 열리지 않는다 (WD-1358)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/5',
      createChart({ id: 5, name: '가려진 차트', config: null, configWithheld: true, savedQueryId: 0 }),
    );
    const listLoaded = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/analytics/queries' && r.request().method() === 'GET',
    );
    await page.goto('/analytics/charts/5');
    await expect(page.getByText('설정이 잠긴 차트는 쿼리를 바꾸거나 실행할 수 없습니다.')).toBeVisible();
    // 쿼리 목록을 불러오는 중에 누르면 「불러오는 중」 토스트가 먼저 나오므로 목록 응답 뒤에 누른다
    await listLoaded;

    await toolbarSave(page).click();

    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: '설정이 잠긴 차트는 쿼리를 고를 수 없어 저장할 수 없습니다.' }),
    ).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(queryRequiredAlert(page)).toHaveCount(0);
  });

  test('새 차트: 390px 폭에서도 오류를 낸 쿼리 칸이 화면 안에 보인다 (WD-1358)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupNewChartBuilderMocks(page);
    await page.goto('/analytics/charts/new');

    await toolbarSave(page).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(queryTrigger(page)).toBeInViewport();
    await expect(
      queryRequiredAlert(page),
    ).toBeInViewport();
  });

  /**
   * WD-1357 — 새 차트 저장 창은 제출 버튼 「만들기」·WD-516 표와 같은 동사로 제목 「새 차트」·설명 「만듭니다」를 쓴다.
   */
  test('새 차트 저장 창 — 제목 「새 차트」·설명 「만듭니다」·제출 「만들기」 (WD-1357)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await page.goto('/analytics/charts/new');
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeVisible();

    // 쿼리 없이는 저장 창이 열리지 않으므로(WD-1358) 쿼리를 먼저 고른 뒤 저장 창을 연다
    await page.getByRole('combobox', { name: '저장된 쿼리' }).click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await page.getByRole('button', { name: '저장' }).click();
    const dialog = page.getByRole('dialog', { name: '새 차트' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('차트 이름과 설정을 입력하여 만듭니다.')).toBeAttached();
    await expect(dialog.getByRole('button', { name: '만들기' })).toBeVisible();
  });

  test('기존 차트 저장 창 — 제목 「차트 수정」·제출 「저장」 유지 (WD-1357)', async ({
    authenticatedPage: page,
  }) => {
    await setupChartBuilderMocks(page, 1);
    await page.goto('/analytics/charts/1');
    await expect(page.getByText('테스트 차트')).toBeVisible();

    await page.getByRole('button', { name: '저장' }).click();
    const dialog = page.getByRole('dialog', { name: '차트 수정' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('차트 설정을 수정하여 저장합니다.')).toBeAttached();
    await expect(dialog.getByRole('button', { name: '저장' })).toBeVisible();
  });

  /**
   * 회귀 테스트 — WD-1114
   * 저장 다이얼로그 이름이 폭 없는 문자(U+200B)뿐이면 hasVisibleText 가 빈 값으로 판정해 만들기 버튼이 막혀야 한다.
   * 보이는 글자가 섞이면(「\u200B차트」) 정상 저장 가능해야 한다 — 판정이 지나치게 엄격해진 회귀도 함께 막는다.
   */
  test('저장 다이얼로그 이름이 폭 없는 문자뿐이면 만들기가 막히고 POST 가 가지 않는다 (WD-1114)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/charts',
      { id: 99, name: '\u200B차트', chartType: 'BAR' },
      { capture: true },
    );

    // 차트 생성 POST 호출 수를 센다 (막힌 동안 0 이어야 함)
    let postCount = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/analytics/charts') {
        postCount += 1;
      }
    });

    await page.goto('/analytics/charts/new');
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();

    await page.getByRole('button', { name: '저장' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const nameInput = page.getByPlaceholder('차트 이름을 입력하세요');
    const submit = dialog.getByRole('button', { name: '만들기' });

    // 폭 없는 문자만 → 비활성, 강제 클릭해도 요청 없음
    await nameInput.fill('\u200B');
    await expect(submit).toBeDisabled();
    await submit.click({ force: true });
    expect(postCount).toBe(0);

    // 보이는 글자가 섞이면 활성 → POST 전송
    await nameInput.fill('\u200B차트');
    await expect(submit).toBeEnabled();
    await submit.click();
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '\u200B차트' });
    expect(postCount).toBe(1);
  });

  /**
   * 회귀 테스트 — WD-105
   * exactValues 는 쿼리 편집기 결과 표 전용이다. 차트 빌더(미리보기·자동 설정)는 rows 숫자를 그대로 써야 한다 —
   * 원문이 rows 를 덮으면 차트·대시보드의 typeof number 소비자가 깨진다. 구분이 되도록 exactValues 에 rows 와 다른 값을 넣는다.
   */
  test('차트 빌더는 exactValues 를 쓰지 않고 rows 숫자를 그대로 쓴다 (WD-105)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    // 컬럼 1개 → TABLE 자동 추천 → 미리보기 표에 rows 값이 글자로 보인다
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/1/execute',
      createQueryResult({
        columns: ['amount'],
        rows: [{ amount: 100 }, { amount: 200 }],
        totalRows: 2,
        exactValues: { '0': { amount: '777' } },
      }),
    );

    await page.goto('/analytics/charts/new');
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('1개 컬럼, 2개 행 로드됨')).toBeVisible();
    await expect(page.getByRole('button', { name: '테이블' })).toHaveAttribute('data-variant', 'default');

    const table = page.getByRole('table');
    await expect(table.getByRole('cell', { name: '100', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: '200', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: '777', exact: true })).toHaveCount(0);
  });

  // WD-1212: 새 차트에서 사용자가 고른 차트 타입을 쿼리 재실행이 추천 타입으로 덮어쓰던 결함.
  // 추천 타입이 무엇인지는 하드코딩하지 않고, 실행 직후 눌려 있는 타입 버튼을 읽어 정한다.
  async function runNewChartQuery(page: import('@playwright/test').Page, queryName: string) {
    await page.getByRole('combobox', { name: '저장된 쿼리' }).click();
    await page.getByRole('option', { name: queryName }).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
  }

  // 「쿼리 실행」을 다시 눌러 두 번째 응답이 도착·반영될 때까지 기다린다. 클릭 전에 응답 대기를 걸어 두므로
  // 첫 실행 토스트가 남아 있거나 자동으로 닫혀도(토스트 개수에 기대지 않는다) 두 번째 응답만 기다린다.
  async function rerunQuery(page: import('@playwright/test').Page, queryId: number) {
    const secondResponse = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/v1/analytics/queries/${queryId}/execute`) &&
        res.request().method() === 'POST',
    );
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await secondResponse;
    // 응답을 받은 뒤 화면이 반영될 때까지 — 로드 토스트는 상태 반영 직후 같은 처리에서 뜬다
    await expect(page.getByText('2행 로드됨 (42ms)').first()).toBeVisible();
  }

  async function pressedTypeName(page: import('@playwright/test').Page) {
    const group = page.getByRole('group', { name: '차트 타입' });
    const pressed = group.locator('button[aria-pressed="true"]');
    await expect(pressed).toHaveCount(1);
    // 타입 버튼은 아이콘만 있어 이름은 aria-label 에 있다
    return (await pressed.getAttribute('aria-label')) ?? '';
  }

  test('새 차트: 쿼리를 다시 실행해도 사용자가 고른 차트 타입이 유지된다 (WD-1212)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());

    await page.goto('/analytics/charts/new');
    await runNewChartQuery(page, '저장 쿼리 1');
    await expect(page.getByText('3개 컬럼, 2개 행 로드됨')).toBeVisible();

    const group = page.getByRole('group', { name: '차트 타입' });
    const recommended = await pressedTypeName(page);
    // 추천과 다른 타입 — 추천이 선 차트면 막대 차트를 고른다
    const picked = recommended === '선 차트' ? '막대 차트' : '선 차트';

    await group.getByRole('button', { name: picked, exact: true }).click();
    await expect(group.getByRole('button', { name: picked, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // 재실행 — 두 번째 응답이 반영된 뒤에도 고른 타입이 유지돼야 한다
    await rerunQuery(page, 1);
    await expect(group.getByRole('button', { name: picked, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(group.getByRole('button', { name: recommended, exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  test('새 차트: 타입을 고르기 전에는 재실행마다 추천이 적용된다 (WD-1212)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());

    await page.goto('/analytics/charts/new');
    await runNewChartQuery(page, '저장 쿼리 1');
    await expect(page.getByText('3개 컬럼, 2개 행 로드됨')).toBeVisible();
    const recommended = await pressedTypeName(page);

    await rerunQuery(page, 1); // 두 번째 응답 반영 뒤
    expect(await pressedTypeName(page)).toBe(recommended);
  });

  test('새 차트: 컬럼이 다른 쿼리로 바꿔 실행해도 고른 타입은 유지되고 차트가 그려진다 (WD-1212)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/2/execute',
      createQueryResult({
        columns: ['region', 'count'],
        rows: [
          { region: '서울', count: 10 },
          { region: '부산', count: 20 },
        ],
      }),
    );

    await page.goto('/analytics/charts/new');
    await runNewChartQuery(page, '저장 쿼리 1');
    await expect(page.getByText('3개 컬럼, 2개 행 로드됨')).toBeVisible();

    const group = page.getByRole('group', { name: '차트 타입' });
    const recommended = await pressedTypeName(page);
    const picked = recommended === '막대 차트' ? '선 차트' : '막대 차트';
    await group.getByRole('button', { name: picked, exact: true }).click();

    await runNewChartQuery(page, '저장 쿼리 2');
    await expect(page.getByText('2개 컬럼, 2개 행 로드됨')).toBeVisible();

    await expect(group.getByRole('button', { name: picked, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // 새 컬럼으로 기본 설정이 다시 만들어진다 — X축이 이전 쿼리의 컬럼(name)이 아니라 새 쿼리의 문자 컬럼(region)이다
    await expect(page.getByLabel('X축', { exact: true })).toContainText('region');
    // 아무 캔버스가 아니라 새 쿼리의 값('서울'·'부산')이 미리보기 눈금에 실제로 그려진다
    const preview = page.locator('.recharts-wrapper');
    await expect(preview.getByText('서울', { exact: true })).toBeVisible();
    await expect(preview.getByText('부산', { exact: true })).toBeVisible();
  });

  test('새 차트: 쿼리가 도는 중 타입을 바꾸면 응답 뒤 설정이 바뀐 타입 기준으로 만들어진다 (WD-1212)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
    // 두 번째 쿼리는 응답을 늦춰, 도는 중에 타입을 바꿀 틈을 만든다
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/2/execute',
      createQueryResult({
        columns: ['region', 'count'],
        rows: [
          { region: '서울', count: 10 },
          { region: '부산', count: 20 },
        ],
      }),
      { delayMs: 1500 },
    );

    await page.goto('/analytics/charts/new');
    await runNewChartQuery(page, '저장 쿼리 1');
    await expect(page.getByText('3개 컬럼, 2개 행 로드됨')).toBeVisible();

    const group = page.getByRole('group', { name: '차트 타입' });
    // 먼저 막대 차트를 직접 골라 「사용자가 고른 타입」 상태로 만든다
    await group.getByRole('button', { name: '막대 차트', exact: true }).click();

    // 느린 쿼리를 실행하고, 응답이 오기 전에 산점도로 바꾼다
    await runNewChartQuery(page, '저장 쿼리 2');
    await group.getByRole('button', { name: '산점도', exact: true }).click();
    await expect(page.getByText('2개 컬럼, 2개 행 로드됨')).toBeVisible();

    await expect(group.getByRole('button', { name: '산점도', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // 산점도 기본 설정은 X 가 숫자 컬럼(count)이다 — 클릭 시점의 옛 타입(막대)으로 만들었다면 문자 컬럼(region)이 된다
    await expect(page.getByLabel('X축', { exact: true })).toContainText('count');
  });

  test('기존 차트 수정 저장 — 수정 다이얼로그에서 PUT payload 검증', async ({
    authenticatedPage: page,
  }) => {
    await setupChartBuilderMocks(page, 1);

    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/analytics/charts/1',
      { id: 1, name: '수정된 차트', chartType: 'BAR' },
      { capture: true },
    );

    await page.goto('/analytics/charts/1');
    await expect(page.getByText('테스트 차트')).toBeVisible();

    // 저장 버튼 클릭 → 차트 수정 다이얼로그 열기
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('차트 수정')).toBeVisible();

    // 이름 변경
    const nameInput = page.getByLabel('이름');
    await nameInput.clear();
    await nameInput.fill('수정된 차트');

    // 수정 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();

    // PUT payload 검증
    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '수정된 차트' });
  });

  test('기존 차트 설명을 지우고 수정하면 빈 문자열로 전송된다 (WD-197)', async ({
    authenticatedPage: page,
  }) => {
    // 지운 설명을 undefined 로 보내면 필드가 빠져 서버가 옛 설명을 남긴다 — 빈 문자열로 보내야 지워진다.
    await setupChartBuilderMocks(page, 1);
    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/analytics/charts/1',
      { id: 1, name: '테스트 차트', chartType: 'BAR' },
      { capture: true },
    );

    await page.goto('/analytics/charts/1');
    await expect(page.getByText('테스트 차트')).toBeVisible();
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('차트 수정')).toBeVisible();

    const descInput = page.getByRole('dialog').getByLabel('설명');
    await expect(descInput).toHaveValue('테스트용 막대 차트');
    await descInput.fill('');
    await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ description: '' });
  });

  /**
   * 회귀 테스트 — 이슈 #20
   * 존재하지 않는 차트 ID 접근 시 빈 빌더 대신 에러 안내가 표시되어야 한다.
   */
  test('존재하지 않는 차트 ID 접근 시 에러 안내와 목록 이동 버튼이 표시된다', async ({
    authenticatedPage: page,
  }) => {
    // 차트 API가 404를 반환하도록 모킹 (쿼리 목록도 필요)
    await mockApi(page, 'GET', '/api/v1/analytics/charts/99999', { message: 'Not found' }, { status: 404 });
    await mockApi(page, 'GET', '/api/v1/analytics/queries', { content: [], page: 0, size: 100, totalElements: 0, totalPages: 0 });

    await page.goto('/analytics/charts/99999');

    // 에러 안내 메시지가 표시되어야 한다
    await expect(page.getByText('차트를 찾을 수 없습니다.')).toBeVisible();

    // 목록으로 이동 버튼이 표시되어야 한다
    await expect(page.getByRole('button', { name: '목록으로' })).toBeVisible();

    // 빈 차트 빌더("새 차트")는 표시되지 않아야 한다 (회귀 방지)
    await expect(page.getByText('새 차트')).not.toBeVisible();
  });

  test('존재하지 않는 차트에서 목록으로 버튼 클릭 시 차트 목록 페이지로 이동한다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/charts/99999', { message: 'Not found' }, { status: 404 });
    await mockApi(page, 'GET', '/api/v1/analytics/queries', { content: [], page: 0, size: 100, totalElements: 0, totalPages: 0 });
    await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });

    await page.goto('/analytics/charts/99999');

    await page.getByRole('button', { name: '목록으로' }).click();

    // 차트 목록 페이지로 이동되어야 한다
    await expect(page).toHaveURL('/analytics/charts');
  });

  /**
   * 회귀 테스트 — WD-1371
   * 새 차트(/new)와 기존 차트(/:id)는 같은 컴포넌트 인스턴스를 재사용해, 기존 차트에서 같은 화면의 「새 차트」로
   * 옮기면 앞 차트의 쿼리·저장 창 이름·설명·공유가 남았다. 새 차트로 들어올 때는 빌더를 다시 마운트해 비워야 한다.
   */
  test('기존 차트에서 같은 화면의 「새 차트」로 옮기면 쿼리·저장 창 값이 초기화된다 (WD-1371)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/1',
      createChart({
        id: 1,
        name: '매출 현황',
        description: '앞 차트 설명',
        isShared: true,
        savedQueryId: 2,
        savedQueryName: '저장 쿼리 2',
      }),
    );

    await page.goto('/analytics/charts/1');
    const queryCombobox = page.getByRole('combobox', { name: '저장된 쿼리' });
    await expect(queryCombobox).toHaveText('저장 쿼리 2');

    // 페이지 새로고침 없는 앱 안 이동(SPA)으로 새 차트로 간다 — 새로고침하면 새로 마운트돼 전환을 잡지 못한다.
    // (미저장 변경이 없어 이탈 확인 창은 뜨지 않는다)
    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/new');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL('/analytics/charts/new');

    // 쿼리 칸은 비어(placeholder) 있어야 한다
    await expect(queryCombobox).toHaveText('쿼리 선택');

    // 쿼리 없이는 저장 창이 열리지 않으므로(WD-1358) 쿼리를 먼저 고른 뒤 저장 창을 연다
    await queryCombobox.click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();

    // 저장 창은 새 차트 기본값이어야 한다 — 이름 「새 차트」, 설명 빔, 공유 꺼짐 (새 차트 창 제목은 「새 차트」, WD-1357)
    await page.getByRole('button', { name: '저장' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '새 차트' })).toBeVisible();
    await expect(dialog.getByLabel('이름')).toHaveValue('새 차트');
    await expect(dialog.getByLabel('설명')).toHaveValue('');
    await expect(dialog.getByRole('switch', { name: '공유 차트' })).toHaveAttribute('aria-checked', 'false');
  });

  /**
   * 회귀 방지 — WD-1371
   * 새 차트를 저장하면 주소가 /new → /:id 로 바뀐다. 이것은 같은 화면이므로 다시 마운트하면 안 된다
   * (다시 마운트되면 방금 실행한 미리보기·고른 쿼리가 사라진다). 새 차트 저장 직후 차트 상세를 읽는 동안에는
   * 로딩 스켈레톤이 잠깐 뜨므로 DOM 노드 표식은 쓸 수 없다 — 대신 컴포넌트 state 에만 있는 실행 결과(미리보기·
   * 「행 로드됨」)와 고른 쿼리가 저장 뒤에도 남아 있는지로 같은 인스턴스임을 확인한다.
   */
  test('새 차트 저장 직후 /:id 로 바뀌어도 화면을 다시 마운트하지 않는다 (WD-1371)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/charts',
      { id: 99, name: '새 차트', chartType: 'BAR' },
      { capture: true },
    );
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/99',
      createChart({ id: 99, name: '새 차트', savedQueryId: 1, savedQueryName: '저장 쿼리 1' }),
    );

    await page.goto('/analytics/charts/new');
    const queryCombobox = page.getByRole('combobox', { name: '저장된 쿼리' });
    await queryCombobox.click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    const runButton = page.getByRole('button', { name: '쿼리 실행' });
    await runButton.click();
    await expect(page.locator('.recharts-surface').first()).toBeVisible();

    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();

    await page.getByRole('button', { name: '저장' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();
    // 저장 요청이 고른 쿼리·기본 이름으로 나갔는지 — 재마운트 방지가 저장 입력을 흩뜨리지 않았음을 함께 확인한다
    const createReq = await createCapture.waitForRequest();
    expect(createReq.payload).toMatchObject({ name: '새 차트', savedQueryId: 1 });
    await expect(page).toHaveURL('/analytics/charts/99');

    await expect(queryCombobox).toHaveText('저장 쿼리 1');
    await expect(page.locator('.recharts-surface').first()).toBeVisible();
    // 실행 결과는 컴포넌트 state 에만 있다 — 다시 마운트됐다면 미리보기는 초기 안내로 돌아가 있다
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toHaveCount(0);
  });

  /**
   * 회귀 테스트 — WD-1377 (현상 2)
   * 기존 차트 → 다른 기존 차트(:id → :다른 id) 전환에서 같은 컴포넌트 인스턴스를 재사용하면,
   * 앞 차트에서 실행한 미리보기(행·컬럼·표 보기·내보내기 권한)가 다음 차트 화면에 남는다.
   * 차트가 바뀌면 빌더를 다시 마운트해 앞 화면 값을 지워야 한다.
   */
  test('기존 차트 → 다른 기존 차트로 옮기면 앞 차트의 미리보기가 남지 않는다 (WD-1377)', async ({
    authenticatedPage: page,
  }) => {
    await setupChartBuilderMocks(page, 1);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/2',
      createChart({ id: 2, name: '다른 차트', savedQueryId: 2, savedQueryName: '저장 쿼리 2' }),
    );
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());

    await page.goto('/analytics/charts/1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText(/개 컬럼, .*개 행 로드됨/)).toBeVisible();

    // 페이지 새로고침 없는 앱 안 이동(SPA)으로 다른 차트로 간다 — 새로고침하면 새로 마운트돼 결함을 잡지 못한다.
    // (미저장 변경이 없어 이탈 확인 창은 뜨지 않는다)
    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/2');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL('/analytics/charts/2');

    // 앞 차트의 실행 결과가 남아 있으면 안 된다 — 차트 2 는 아직 실행하지 않았으므로 빈 안내여야 한다
    await expect(page.getByText(/개 컬럼, .*개 행 로드됨/)).toHaveCount(0);
    await expect(page.locator('.recharts-surface')).toHaveCount(0);
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeVisible();
  });

  /**
   * 회귀 테스트 — WD-1377 (현상 1)
   * 새 차트(/new)에서 실행한 쿼리 결과를 들고 브라우저 뒤로 눌러 기존 차트로 돌아가면(저장 없이),
   * 차트 1 의 쿼리는 다시 골라지는데도 미리보기에는 새 차트에서 실행한 결과가 남는다.
   * 쿼리를 URL (?queryId=1) 로 미리 골라 두어 쿼리 선택이 미저장 표시를 켜지 않게 한다 —
   * 미저장이면 브라우저 뒤로가기를 이탈 확인 창이 가로채 이 전환 자체가 일어나지 않는다.
   */
  test('새 차트에서 기존 차트로 돌아가면 앞 쿼리 실행 결과가 남지 않는다 (WD-1377)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/1',
      createChart({ id: 1, name: '매출 현황', savedQueryId: 1, savedQueryName: '저장 쿼리 1' }),
    );
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());

    await page.goto('/analytics/charts/new?queryId=1');
    const queryCombobox = page.getByRole('combobox', { name: '저장된 쿼리' });
    await expect(queryCombobox).toHaveText('저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText(/개 컬럼, .*개 행 로드됨/)).toBeVisible();

    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/1');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL('/analytics/charts/1');

    // 차트 1 을 다시 불러왔지만 아직 실행하지 않았으므로 앞에서 실행한 결과는 없어야 한다
    await expect(queryCombobox).toHaveText('저장 쿼리 1');
    await expect(page.getByText(/개 컬럼, .*개 행 로드됨/)).toHaveCount(0);
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeVisible();
  });

  /**
   * 회귀 테스트 — WD-1377 (현상 3)
   * /new?queryId=3 → /new?queryId=5 처럼 검색 문자열만 바뀌는 전환에서 initialQueryId 를
   * 첫 마운트에만 읽어 앞 쿼리가 그대로 골라져 있다. 다시 마운트해 뒤 쿼리를 다시 읽어야 한다.
   */
  test('/new?queryId 가 바뀌면 고른 쿼리가 다시 읽힌다 (WD-1377)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);

    await page.goto('/analytics/charts/new?queryId=1');
    const queryCombobox = page.getByRole('combobox', { name: '저장된 쿼리' });
    await expect(queryCombobox).toHaveText('저장 쿼리 1');

    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/new?queryId=2');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL('/analytics/charts/new?queryId=2');

    await expect(queryCombobox).toHaveText('저장 쿼리 2');
  });

  /**
   * 회귀 테스트 — WD-1377 리뷰 5-①
   * /new?queryId=1 로 쿼리를 미리 골라 실행한 뒤 저장하면 주소가 /new?queryId=1 → /:id 로 바뀌면서
   * 검색 문자열까지 함께 지워진다(래퍼는 이 전환만 다시 마운트를 건너뛴다). 전환이 맞으면 방금 실행한
   * 미리보기(차트 캔버스·「행 로드됨」)와 고른 쿼리가 저장 뒤에도 남아 있어야 한다.
   */
  test('/new?queryId=1 에서 실행해 저장하면 검색이 함께 바뀌어도 미리보기가 남는다 (WD-1377 리뷰 5)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/analytics/charts',
      { id: 99, name: '새 차트', chartType: 'BAR' },
      { capture: true },
    );
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/99',
      createChart({ id: 99, savedQueryId: 1, savedQueryName: '저장 쿼리 1' }),
    );

    await page.goto('/analytics/charts/new?queryId=1');
    const queryCombobox = page.getByRole('combobox', { name: '저장된 쿼리' });
    await expect(queryCombobox).toHaveText('저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.locator('.recharts-surface').first()).toBeVisible();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();

    await page.getByRole('button', { name: '저장' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();
    // 저장 요청이 프리셋 쿼리(=1)로 나갔는지 — 재마운트 방지가 전환을 건너뛰는 동안 저장 입력을 흩뜨리지 않았음을 함께 확인한다
    const createReq = await createCapture.waitForRequest();
    expect(createReq.payload).toMatchObject({ savedQueryId: 1 });
    await expect(page).toHaveURL('/analytics/charts/99');

    await expect(queryCombobox).toHaveText('저장 쿼리 1');
    await expect(page.locator('.recharts-surface').first()).toBeVisible();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toHaveCount(0);
  });

  /**
   * POST /analytics/charts 응답을 붙잡았다가 release 때 풀 수 있게 하는 짧은 지역 헬퍼 —
   * stale-run 스펙의 holdExecute 를 흉내 냈다(공용 util 로 뽑지 않는다, YAGNI).
   */
  async function holdCreate(page: Page, status: number, body: unknown) {
    const pending: Route[] = [];
    let released = false;
    let resolveArrived: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
      resolveArrived = resolve;
    });
    const fulfill = (route: Route) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/charts',
      (route) => {
        // 붙잡은 것은 POST 만 — 목록·상세 조회 등 다른 요청은 다음 핸들러로 넘긴다
        if (route.request().method() !== 'POST') return route.fallback();
        if (released) return fulfill(route);
        pending.push(route);
        resolveArrived();
      },
    );
    return {
      arrived,
      release: async () => {
        released = true;
        await Promise.all(pending.map((r) => fulfill(r)));
        // 원본 holdExecute 와 달리 비운다 — 이미 fulfill 한 요청을 release 가 다시 풀지 않도록(멱등성)
        pending.length = 0;
      },
    };
  }

  /**
   * 회귀 테스트 — WD-1377 리뷰 2
   * 저장(POST /charts) 응답을 기다리는 사이 다른 차트 화면으로 옮기면, 늦게 온 저장 응답이 떠난
   * 인스턴스의 onJustCreated·navigate 를 불러 주소를 새 차트(99)로 끌고 간다. 래퍼가 다시 마운트하지
   * 않고 이어 간 전환은 /new → 그 id 저장 직후뿐이므로, 이 이동에서는 반드시 다시 마운트돼 늦은
   * 응답이 살아 있는 인스턴스에 섞이지 않아야 한다.
   */
  test('저장 응답 전에 다른 차트로 옮기면 늦은 응답이 주소를 새 차트로 끌고 가지 않는다 (WD-1377 리뷰 2)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts/2',
      createChart({ id: 2, name: '다른 차트', savedQueryId: 2, savedQueryName: '저장 쿼리 2' }),
    );
    const hold = await holdCreate(page, 200, { id: 99, name: '늦은 저장 차트', chartType: 'BAR' });

    await page.goto('/analytics/charts/new?queryId=1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.locator('.recharts-surface').first()).toBeVisible();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();

    await page.getByRole('button', { name: '저장' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();
    // 저장 요청이 서버에 도착하는지 — 이 시점의 응답은 아직 붙잡혀 있다
    await hold.arrived;

    // 페이지 새로고침 없는 앱 안 이동(SPA)으로 다른 차트로 간다 — 이동 자체가 이탈 확인에 막기면
    // 이 테스트의 전제(?queryId 프리셋 + 실행은 기준을 다시 잡아 미저장이 아니다) 가 깨진 것이다
    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/2');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL('/analytics/charts/2');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    // 차트 2 화면이 실제로 마운트됐다(앞 화면의 미리보기는 지워졌다) — 확인한 뒤에 응답을 푼다
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeVisible();

    await hold.release();
    // 늦은 응답이 처리됐는지(안내 토스트까지는 뜬다) 먼저 보고, 그 뒤에도 주소가 새 차트로 끌려가지 않는지 확인한다
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '저장 완료' })).toBeVisible();
    await expect(page).toHaveURL('/analytics/charts/2');
    await expect(page.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeVisible();
  });

  /**
   * 회귀 테스트 — 이슈 #56
   * 차트 변경 후 뒤로가기 클릭 시 저장 확인 다이얼로그 없이 변경사항이 소실되는 문제.
   * isDirty 상태 + 뒤로가기 버튼 onClick 인터셉트 + AlertDialog로 이탈 전 사용자 확인.
   */
  test.describe('이슈 #56 — 미저장 변경 이탈 가드', () => {
    test('변경 사항이 없으면 뒤로가기 클릭 시 즉시 목록으로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupChartBuilderMocks(page, 1);
      // 목록 이동 후 렌더링용 빈 차트 목록 응답
      await mockApi(page, 'GET', '/api/v1/analytics/charts', {
        content: [],
        page: 0,
        size: 20,
        totalElements: 0,
        totalPages: 0,
      });

      await page.goto('/analytics/charts/1');
      await expect(page.getByText('테스트 차트')).toBeVisible();

      // 미저장 표시는 없어야 한다
      await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

      // 뒤로가기 버튼 클릭 (aria-label로 안정적으로 식별)
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      // 다이얼로그 없이 즉시 이동
      await expect(page).toHaveURL('/analytics/charts');
    });

    test('차트 타입 변경 후 뒤로가기 클릭 시 이탈 확인 다이얼로그가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await setupChartBuilderMocks(page, 1);

      await page.goto('/analytics/charts/1');
      await expect(page.getByText('테스트 차트')).toBeVisible();

      // 차트 타입 변경 (막대 → 선) → isDirty=true 트리거
      await page.getByRole('button', { name: '선 차트' }).click();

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
      await expect(page).toHaveURL('/analytics/charts/1');
    });

    test('이탈 확인 다이얼로그에서 취소를 누르면 페이지에 머무른다', async ({
      authenticatedPage: page,
    }) => {
      await setupChartBuilderMocks(page, 1);

      await page.goto('/analytics/charts/1');
      await expect(page.getByText('테스트 차트')).toBeVisible();

      await page.getByRole('button', { name: '선 차트' }).click();
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      // AlertDialog 내 '취소' 버튼 클릭
      await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();

      // 다이얼로그 닫힘 + 페이지 유지 + 변경사항 보존
      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL('/analytics/charts/1');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();
    });

    test('이탈 확인 다이얼로그에서 이탈을 누르면 차트 목록으로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupChartBuilderMocks(page, 1);
      await mockApi(page, 'GET', '/api/v1/analytics/charts', {
        content: [],
        page: 0,
        size: 20,
        totalElements: 0,
        totalPages: 0,
      });

      await page.goto('/analytics/charts/1');
      await expect(page.getByText('테스트 차트')).toBeVisible();

      await page.getByRole('button', { name: '선 차트' }).click();
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      // '이탈' 버튼 클릭 → blocker.proceed() 호출
      await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

      // 차트 목록으로 이동
      await expect(page).toHaveURL('/analytics/charts');
    });

    test('차트 수정 저장 후 뒤로가기 클릭 시 다이얼로그 없이 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupChartBuilderMocks(page, 1);
      await mockApi(page, 'PUT', '/api/v1/analytics/charts/1', {
        id: 1,
        name: '테스트 차트',
        chartType: 'LINE',
      });
      await mockApi(page, 'GET', '/api/v1/analytics/charts', {
        content: [],
        page: 0,
        size: 20,
        totalElements: 0,
        totalPages: 0,
      });

      await page.goto('/analytics/charts/1');
      await expect(page.getByText('테스트 차트')).toBeVisible();

      // 변경 → 저장 다이얼로그 → 저장
      await page.getByRole('button', { name: '선 차트' }).click();
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      await page.getByRole('button', { name: '저장' }).click();
      await expect(page.getByRole('dialog').getByText('차트 수정')).toBeVisible();
      await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();

      // 저장 후 isDirty=false → 미저장 표시 사라짐
      await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

      // 뒤로가기 → 다이얼로그 없이 이동
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
      await expect(page).toHaveURL('/analytics/charts');
    });
  });
});
