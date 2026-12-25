import type { Page } from '@playwright/test';

import { createQueryResult, createSavedQueryListItem } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';
import { expectWrapped } from '../../fixtures/long-name-layout';

/**
 * 차트 빌더 페이지 E2E 테스트 (WD-1437 이후)
 * - 화면 기본·저장 payload·쿼리 필수 안내·타입 유지·화면 전환·이탈 가드·실행 상태 등 브라우저가 필요 없는 시험은
 *   vitest(ChartBuilderPage.test.tsx·ChartBuilderPage.run.test.tsx)로 옮겼다.
 * - 여기에는 대표 정상 흐름(@wiring)과 happy-dom 이 재지 못하는 것(위치·초점·툴팁 위치 @layout/@input)만 남는다.
 */
test.describe('차트 빌더 페이지', () => {
  test('새 차트 저장 — 저장 다이얼로그에서 POST payload 검증', { tag: ['@wiring', '@smoke'] }, async ({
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

  // @input·@layout — 초점 이동(toBeFocused)과 오류 줄의 위치(boundingBox)는 happy-dom 이 재지 못한다. 창이 안 열림·오류·POST 없음은 vitest 가 맡는다.
  // 회귀 가드(WD-1358): 쿼리 없이 저장을 누르면 저장 창이 열렸다가 만들기에서야 토스트로 쿼리를 고르라고 했다.
  // 쿼리 칸은 창 뒤에 가려져 어디를 고칠지 안 보이므로, 창을 열지 않고 칸에 포커스·인라인 오류를 낸다.
  test('새 차트: 쿼리 없이 저장을 누르면 창이 열리지 않고 「저장된 쿼리」 칸에 포커스·오류가 보인다 (WD-1358)', { tag: ['@input', '@layout'] }, async ({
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

  test('새 차트: 390px 폭에서도 오류를 낸 쿼리 칸이 화면 안에 보인다 (WD-1358)', { tag: '@layout' }, async ({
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

  // WD-1968: 쿼리가 많으면 목록을 훑어서는 못 찾는다 — 이름으로 검색해 고른다. 거르기·안내 문구는 vitest 가 맡는다.
  // @layout — 긴 이름이 팝업·트리거 밖으로 넘치지 않는지는 happy-dom 이 재지 못한다. @input — 검색 칸에 타이핑해 고른다.
  test('새 차트: 「저장된 쿼리」를 검색해 고른 id 로 실행하고, 긴 이름도 넘치지 않는다 (WD-1968)', { tag: ['@input', '@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    const longName = `ZZ_${'x'.repeat(120)}`;
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries',
      createPageResponse([
        createSavedQueryListItem({ id: 1, name: '월별 화재 건수' }),
        createSavedQueryListItem({ id: 2, name: '지역별 출동 시간' }),
        createSavedQueryListItem({ id: 3, name: '지역별 출동 시간' }),
        createSavedQueryListItem({ id: 4, name: longName }),
      ]),
    );
    const executeCapture = await mockApi(page, 'POST', '/api/v1/analytics/queries/3/execute', createQueryResult(), {
      capture: true,
    });
    await page.goto('/analytics/charts/new');

    const trigger = page.getByRole('combobox', { name: '저장된 쿼리', exact: true });
    await trigger.click();
    const search = page.getByPlaceholder('쿼리 이름 검색...');

    // 긴 이름은 팝업 안에서 줄을 바꿔 다 보인다(가로로 잘리지 않는다)
    await search.fill('ZZ_');
    const longOption = page.getByRole('option', { name: longName });
    await expectWrapped(longOption);

    // 고르면 트리거에 이름이 보이고, 트리거는 잘려 넘치지 않는다
    await longOption.click();
    await expect(trigger).toHaveText(longName);
    await expectWrapped(trigger);

    // 「쿼리 선택」(해제) 항목을 고르면 선택이 지워져 실행할 수 없다
    await trigger.click();
    await page.getByRole('option', { name: '쿼리 선택' }).click();
    await expect(trigger).toHaveText('쿼리 선택');
    await expect(page.getByRole('button', { name: '쿼리 실행' })).toBeDisabled();

    // 이름이 같은 두 쿼리 중 두 번째를 고르면 그 id 로 실행 요청이 나간다
    await trigger.click();
    await search.fill('출동');
    await page.getByRole('option', { name: '지역별 출동 시간' }).nth(1).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await executeCapture.waitForRequest();
  });

  // @input — 초점 유지(happy-dom 거짓 통과)와, aria-disabled 버튼에 hover 가 닿아 실행 중 툴팁이 뜨는지(pointer-events)를 잰다.
  test('새 차트: 키보드로 「쿼리 실행」을 누르면 실행 중·뒤에도 초점이 남고 실행 중 hover 툴팁이 뜬다 (WD-1977)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    const held = await holdApi(page, 'POST', '/api/v1/analytics/queries/1/execute', 200, createQueryResult());
    await page.goto('/analytics/charts/new');
    await page.getByRole('combobox', { name: '저장된 쿼리' }).click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    const runButton = page.getByRole('button', { name: '쿼리 실행' });

    await runButton.focus();
    await page.keyboard.down('Enter');
    await expect(runButton).toHaveAttribute('aria-disabled', 'true');
    await expect(runButton).toBeFocused();
    await runButton.hover();
    await expect(page.getByRole('tooltip')).toHaveText('쿼리를 실행하는 중입니다.');

    held.release();
    await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
    await expect(runButton).not.toHaveAttribute('aria-disabled');
    await expect(runButton).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(runButton).not.toHaveAttribute('aria-disabled');
    await expectSingleHeldRequest(() => held.requests.length);
  });
});
