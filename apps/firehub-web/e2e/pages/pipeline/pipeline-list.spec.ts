import type { Page } from '@playwright/test';

import { createPipeline, createPipelines } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectBackdropClickStaysOnList } from '../../fixtures/dialog.fixture';
import { grantPipelinePermissions, mockPipelineDeleteImpact, setupPipelineMocks } from '../../fixtures/pipeline.fixture';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';
import {
  expectBadgesFitDeclaredWidth,
  expectKMatchesDeclaredWidths,
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

/**
 * 파이프라인 목록 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 목록 페이지 UI를 검증한다.
 */
test.describe('파이프라인 목록 페이지', () => {
  // 추가·삭제·생성 경로·실행·수정 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 파이프라인 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('파이프라인 목록이 올바르게 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 5개 파이프라인 목록을 모킹한 후 목록 페이지 접근
    await setupPipelineMocks(page, 5);
    await page.goto('/pipelines');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '파이프라인 관리' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '상태' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '스텝 수' })).toBeVisible();

    // 파이프라인 행이 5개 렌더링되는지 확인 (팩토리에서 생성한 이름 패턴)
    await expect(page.getByRole('cell', { name: '파이프라인 1', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '파이프라인 5', exact: true })).toBeVisible();

    // 헤더 1행 + 데이터 5행 = 총 6행 확인
    await expect(page.getByRole('row')).toHaveCount(6);

    // 첫 번째 데이터 행에 '활성' 뱃지와 스텝 수 '2'가 표시되는지 확인
    // createPipelines() 팩토리의 기본값: isActive:true, stepCount:2
    const firstDataRow = page.getByRole('row').nth(1);
    await expect(firstDataRow.locator('[data-slot="badge"]').filter({ hasText: /^활성$/ })).toBeVisible();
    await expect(firstDataRow.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  });

  // WD-1255: 작업 버튼 열 머리글이 비어 있어 스크린리더가 열 이름을 읽지 못했다 — sr-only 이름 「작업」이 머리글(thead)에 정확히 하나 있어야 한다.
  test('작업 열 머리글이 스크린리더 이름 「작업」을 가진다 (WD-1255)', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 5);
    await page.goto('/pipelines');

    await expect(page.locator('thead').getByRole('columnheader', { name: '작업', exact: true })).toHaveCount(1);
  });

  test('빈 목록일 때 빈 상태 메시지를 표시한다', async ({ authenticatedPage: page }) => {
    // 빈 페이지 응답으로 모킹
    await mockApi(page, 'GET', '/api/v1/pipelines', createPageResponse([]));

    await page.goto('/pipelines');

    // 빈 상태 메시지 확인
    await expect(page.getByText('파이프라인이 없습니다.')).toBeVisible();
  });

  test('빈 목록에서 만들기 버튼을 누르면 새 파이프라인 화면으로 간다 (WD-621)', async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockApi(page, 'GET', '/api/v1/pipelines', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
    await page.goto('/pipelines');

    // 빈 상태 행 안의 버튼 — 머리말 「새 파이프라인」과 구분해 빈 행 안에서 찾는다
    const emptyRow = page.getByRole('row').filter({ hasText: '파이프라인이 없습니다.' });
    await emptyRow.getByRole('link', { name: '새 파이프라인 만들기' }).click();
    await expect(page).toHaveURL('/pipelines/new');
  });

  test('생성 권한(pipeline:write)이 없으면 빈 목록에 만들기 버튼을 두지 않는다 (WD-621)', async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page, ['pipeline:read']);
    await mockApi(page, 'GET', '/api/v1/pipelines', createPageResponse([]));
    await page.goto('/pipelines');

    await expect(page.getByText('파이프라인이 없습니다.')).toBeVisible();
    await expect(page.getByRole('link', { name: '새 파이프라인 만들기' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '새 파이프라인' })).toHaveCount(0);
  });

  test('파이프라인 추가 버튼 클릭 시 /new 페이지로 이동한다', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 3);

    // 신규 에디터 페이지에서 필요한 데이터셋 목록 모킹
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });

    await page.goto('/pipelines');

    // "파이프라인 추가" 링크 버튼 클릭
    await page.getByRole('link', { name: /새 파이프라인/ }).click();

    // /pipelines/new 페이지로 이동 확인
    await expect(page).toHaveURL('/pipelines/new');
  });

  test('활성 파이프라인에 활성 뱃지가 표시된다 (status=active, success 색)', async ({ authenticatedPage: page }) => {
    // isActive: true 파이프라인 1개 모킹
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines',
      createPageResponse([createPipeline({ id: 1, name: '활성 파이프라인', isActive: true })]),
    );

    await page.goto('/pipelines');

    // "활성" 뱃지 확인 — 파이프라인 이름 셀과 구분하기 위해 뱃지 역할(data-slot="badge") 요소를 지정
    const badge = page.locator('[data-slot="badge"]').filter({ hasText: /^활성$/ });
    await expect(badge).toBeVisible();
    // 이슈 #68: 의미↔색 매핑 통일 — '활성'은 success(녹색) variant여야 함
    await expect(badge).toHaveAttribute('data-status', 'active');
    await expect(badge).toHaveAttribute('data-variant', 'success');
  });

  test('비활성 파이프라인에 비활성 뱃지가 표시된다 (status=inactive, secondary 색)', async ({ authenticatedPage: page }) => {
    // isActive: false 파이프라인 1개 모킹
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines',
      createPageResponse([createPipeline({ id: 1, name: '비활성 파이프라인', isActive: false })]),
    );

    await page.goto('/pipelines');

    // "비활성" 뱃지 확인 — 파이프라인 이름 셀과 구분하기 위해 뱃지 역할(data-slot="badge") 요소를 지정
    const badge = page.locator('[data-slot="badge"]').filter({ hasText: /^비활성$/ });
    await expect(badge).toBeVisible();
    // 이슈 #68: 의미↔색 매핑 통일 — '비활성'은 secondary(회색) variant여야 함
    await expect(badge).toHaveAttribute('data-status', 'inactive');
    await expect(badge).toHaveAttribute('data-variant', 'secondary');
  });

  test('삭제 버튼 클릭 시 확인 다이얼로그가 열린다', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);

    // DELETE API 캡처 모킹: 첫 번째 파이프라인(id:1)에 대한 삭제 요청을 캡처한다
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/pipelines/1', null, { capture: true });

    await page.goto('/pipelines');

    // 첫 번째 행의 삭제 버튼 클릭 (aria-label="삭제")
    const deleteButtons = page.getByRole('button', { name: '삭제' });
    await deleteButtons.first().click();

    // 삭제 확인 다이얼로그가 열리는지 확인
    await expect(page.getByRole('alertdialog')).toBeVisible();

    // 다이얼로그의 확인 버튼 클릭 → DELETE API 호출 검증
    await page.getByRole('alertdialog').getByRole('button', { name: /확인|삭제/ }).click();

    // DELETE API가 실제로 호출되었는지 확인
    const req = await deleteCapture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/pipelines/1');
  });

  test('삭제 확인 창의 배경을 눌러도 상세로 이동하지 않는다 (WD-943)', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);
    await page.goto('/pipelines');
    // 요청 캡처는 누르기 전에 건다 — 늦게 걸면 번진 요청을 놓쳐 통과할 수 있다(WD-943).
    const { requests: deleteRequests } = await mockApi(page, 'DELETE', '/api/v1/pipelines/1', null, { capture: true });

    await page.getByRole('button', { name: '삭제' }).first().click();
    await expectBackdropClickStaysOnList(page, deleteRequests);
  });

  test('삭제 확인 창에 함께 삭제될 자동 생성 임시 데이터셋 개수를 안내한다 (WD-170)', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);
    // 첫 번째 파이프라인(id:1)이 만든 임시 데이터셋 3개가 함께 지워진다고 서버가 답한다.
    await mockPipelineDeleteImpact(page, 3);
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/pipelines/1', null, { capture: true });

    await page.goto('/pipelines');
    const impactRequest = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v1/pipelines/1/delete-impact');
    await page.getByRole('button', { name: '삭제' }).first().click();
    await impactRequest;

    const dialog = page.getByRole('alertdialog');
    const impact = dialog.getByTestId('pipeline-delete-impact');
    await expect(impact).toHaveText('자동 생성된 임시 데이터셋 3개도 함께 삭제됩니다');
    // 증거 스크린샷(WD170_SHOT_DIR 지정 시에만 저장) — 열림 애니메이션을 끝낸 상태로 찍는다.
    if (process.env.WD170_SHOT_DIR) {
      await page.screenshot({ path: `${process.env.WD170_SHOT_DIR}/delete-dialog-with-temp.png`, animations: 'disabled' });
    }

    // 안내를 받은 뒤 삭제 버튼이 켜지고, 누르면 그 파이프라인 삭제 요청이 간다.
    const confirm = dialog.getByRole('button', { name: '삭제' });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    const req = await deleteCapture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/pipelines/1');
  });

  test('함께 삭제될 임시 데이터셋이 없으면 안내 문구 없이 일반 확인 창을 보인다 (WD-170)', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);
    await mockPipelineDeleteImpact(page, 0);

    await page.goto('/pipelines');
    const impactRequest = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v1/pipelines/1/delete-impact');
    await page.getByRole('button', { name: '삭제' }).first().click();
    await impactRequest;

    const dialog = page.getByRole('alertdialog');
    // 조회가 끝나 삭제 버튼이 켜진 뒤에 "없음"을 확인한다 — 조회 중에는 안내가 아직 없어서 공허하게 통과할 수 있다.
    await expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled();
    await expect(dialog.getByTestId('pipeline-delete-impact')).toHaveCount(0);
    await expect(dialog).not.toContainText('임시 데이터셋');
    await expect(dialog).toContainText('"파이프라인 1" 파이프라인을 정말 삭제하시겠습니까?');
    // 증거 스크린샷(WD170_SHOT_DIR 지정 시에만 저장) — 열림 애니메이션을 끝낸 상태로 찍는다.
    if (process.env.WD170_SHOT_DIR) {
      await page.screenshot({ path: `${process.env.WD170_SHOT_DIR}/delete-dialog-no-temp.png`, animations: 'disabled' });
    }
  });

  /**
   * WD-419: 이 파이프라인을 선행으로 둔 다른 파이프라인의 연쇄 트리거는 삭제 때 서버가 꺼 버린다(WD-218).
   * 확인 창이 꺼질 트리거 개수와 「파이프라인 — 트리거」 목록을 미리 보이고, 5개를 넘으면 「외 n개」로 줄인다.
   */
  test('삭제 확인 창에 이 파이프라인을 선행으로 둔 연쇄 트리거가 꺼진다고 목록과 함께 안내한다 (WD-419)', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);
    const triggers = Array.from({ length: 6 }, (_, i) => ({
      triggerId: 10 + i,
      triggerName: `연쇄 트리거 ${i + 1}`,
      pipelineId: 100 + i,
      pipelineName: `하류 파이프라인 ${i + 1}`,
    }));
    // 임시 데이터셋 1개와 하류 연쇄 트리거 6개 — 두 안내가 함께 보여야 한다.
    await mockPipelineDeleteImpact(page, 1, 200, false, 'NONE', triggers);
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/pipelines/1', null, { capture: true });

    await page.goto('/pipelines');
    const impactRequest = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v1/pipelines/1/delete-impact');
    await page.getByRole('button', { name: '삭제' }).first().click();
    await impactRequest;

    const dialog = page.getByRole('alertdialog');
    // 기존 임시 데이터셋 안내는 그대로 남는다.
    await expect(dialog.getByTestId('pipeline-delete-impact')).toHaveText('자동 생성된 임시 데이터셋 1개도 함께 삭제됩니다');
    const chain = dialog.getByTestId('pipeline-delete-chain-impact');
    await expect(chain).toContainText('이 파이프라인을 선행으로 둔 연쇄 트리거 6개가 꺼집니다');
    const items = chain.getByRole('listitem');
    // 5개까지 이름으로 보이고 나머지는 「외 1개」로 줄인다.
    await expect(items).toHaveCount(6);
    await expect(items.nth(0)).toHaveText('파이프라인 「하류 파이프라인 1」 — 트리거 「연쇄 트리거 1」');
    await expect(items.nth(4)).toHaveText('파이프라인 「하류 파이프라인 5」 — 트리거 「연쇄 트리거 5」');
    await expect(items.nth(5)).toHaveText('외 1개');
    await expect(chain).not.toContainText('하류 파이프라인 6');
    if (process.env.WD419_SHOT_DIR) {
      await page.screenshot({ path: `${process.env.WD419_SHOT_DIR}/delete-dialog-chain-triggers.png`, animations: 'disabled' });
    }

    // 꺼지는 것은 안내일 뿐 삭제를 막지 않는다.
    const confirm = dialog.getByRole('button', { name: '삭제' });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    const req = await deleteCapture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/pipelines/1');
  });

  test('하류 연쇄 트리거가 없거나 서버가 목록을 보내지 않으면 연쇄 트리거 안내를 보이지 않는다 (WD-419)', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);
    // 빈 목록(기본값)과 필드 자체가 없는 이전 서버 응답을 차례로 본다.
    for (const body of [
      { tempDatasetCount: 0, hasHiddenTempDatasets: false, activeExecution: 'NONE', downstreamChainTriggers: [] },
      { tempDatasetCount: 0, hasHiddenTempDatasets: false, activeExecution: 'NONE' },
    ]) {
      await mockApi(page, 'GET', '/api/v1/pipelines/1/delete-impact', body);
      await page.goto('/pipelines');
      const impactRequest = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v1/pipelines/1/delete-impact');
      await page.getByRole('button', { name: '삭제' }).first().click();
      await impactRequest;

      const dialog = page.getByRole('alertdialog');
      // 조회가 끝나 삭제 버튼이 켜진 뒤에 "없음"을 확인한다 — 조회 중에는 안내가 아직 없어서 공허하게 통과할 수 있다.
      await expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled();
      await expect(dialog.getByTestId('pipeline-delete-chain-impact')).toHaveCount(0);
      await expect(dialog).not.toContainText('연쇄 트리거');
    }
  });

  test('볼 수 없는 임시 데이터셋이 함께 지워질 대상에 있으면 안내하고 삭제 버튼을 막는다 (WD-310)', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);
    // 서버는 볼 수 있는 것만 세고(1개) 숨긴 것이 있다는 사실만 알린다 — 삭제하면 403 이다.
    await mockPipelineDeleteImpact(page, 1, 200, true);
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/pipelines/1', null, { capture: true });

    await page.goto('/pipelines');
    const impactRequest = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v1/pipelines/1/delete-impact');
    await page.getByRole('button', { name: '삭제' }).first().click();
    await impactRequest;

    const dialog = page.getByRole('alertdialog');
    const impact = dialog.getByTestId('pipeline-delete-impact');
    await expect(impact).toContainText('볼 수 없는 임시 데이터셋이 있어 삭제할 수 없습니다');
    await expect(impact).toContainText('관리자에게 삭제를 요청하세요');
    // 숨긴 개수·「함께 삭제됩니다」 안내는 보이지 않는다
    await expect(dialog).not.toContainText('함께 삭제됩니다');
    if (process.env.WD310_SHOT_DIR) {
      await page.screenshot({ path: `${process.env.WD310_SHOT_DIR}/delete-dialog-hidden-temp.png`, animations: 'disabled' });
    }
    // 삭제 버튼은 꺼져 있고, 삭제 요청은 가지 않는다
    await expect(dialog.getByRole('button', { name: '삭제' })).toBeDisabled();
    expect(deleteCapture.requests).toHaveLength(0);
  });

  test('삭제 영향 조회가 실패하면 경고를 보이고 삭제는 허용한다 (WD-170)', async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);
    await mockPipelineDeleteImpact(page, 0, 500);
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/pipelines/1', null, { capture: true });

    await page.goto('/pipelines');
    await page.getByRole('button', { name: '삭제' }).first().click();

    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByTestId('pipeline-delete-impact')).toContainText('함께 삭제되는 항목을 불러오지 못했습니다');
    await dialog.getByRole('button', { name: '삭제' }).click();
    const req = await deleteCapture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/pipelines/1');
  });

  /**
   * WD-437: 실행 중(대기·실행 중 실행이 있는) 파이프라인은 서버가 409 로 삭제를 거부한다.
   * 화면은 서버 안내 문구를 오류 토스트로 보이고, 삭제 성공을 알리지 않으며, 파이프라인은 목록에 남는다.
   */
  test('실행 중이라 삭제가 거부되면(409) 서버 안내 문구를 보이고 목록에 남긴다 (WD-437)', async ({ authenticatedPage: page }) => {
    const message = '실행 중에는 삭제할 수 없습니다. 실행을 취소한 뒤 삭제하세요';
    await setupPipelineMocks(page, 2);
    const deleteCapture = await mockApi(
      page,
      'DELETE',
      '/api/v1/pipelines/1',
      { status: 409, error: 'Conflict', message },
      { status: 409, capture: true },
    );

    await page.goto('/pipelines');
    await page.getByRole('button', { name: '삭제' }).first().click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '삭제' }).click();

    await deleteCapture.waitForRequest();
    // 서버 문구가 토스트로 보이고, 성공 토스트는 없다.
    await expect(page.getByText(message)).toBeVisible();
    await expect(page.getByText(/삭제되었습니다/)).toHaveCount(0);
    // 파이프라인은 목록에 그대로 남는다.
    await expect(page.getByRole('cell', { name: '파이프라인 1', exact: true })).toBeVisible();
  });

  /**
   * WD-437: 삭제 영향 조회가 진행 중 실행을 알리면 확인 창이 미리 안내하고 삭제 버튼을 막는다(서버 409 를 겪기 전에).
   * 취소가 이미 진행 중이면 다시 취소하라고 하지 않고 기다리라는 문구를 보인다.
   */
  for (const [state, title] of [
    ['ACTIVE', '실행 중에는 삭제할 수 없습니다. 실행을 취소한 뒤 삭제하세요'],
    ['CANCELLING', '실행 취소가 진행 중입니다. 취소가 끝난 뒤 다시 삭제하세요'],
  ] as const) {
    test(`진행 중 실행이 있으면(${state}) 확인 창이 안내하고 삭제 버튼을 막는다 (WD-437)`, async ({ authenticatedPage: page }) => {
      await setupPipelineMocks(page, 2);
      await mockPipelineDeleteImpact(page, 0, 200, false, state);
      const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/pipelines/1', null, { capture: true });

      await page.goto('/pipelines');
      await page.getByRole('button', { name: '삭제' }).first().click();

      const dialog = page.getByRole('alertdialog');
      await expect(dialog.getByTestId('pipeline-delete-impact')).toContainText(title);
      await expect(dialog.getByRole('button', { name: '삭제' })).toBeDisabled();
      expect(deleteCapture.requests).toHaveLength(0);
    });
  }

  test('마지막 페이지의 유일한 항목을 삭제하면 이전 페이지로 이동해 남은 항목을 보여준다 (#549)', async ({ authenticatedPage: page }) => {
    // 총 11건 → size=10 기준 2페이지. 삭제 후 프론트가 page를 보정하지 않으면
    // 서버에 더 이상 존재하지 않는 page=1을 그대로 요청해 "결과 없음"으로 오표시된다.
    const firstPageItems = createPipelines(10);
    const lastItem = createPipeline({ id: 11, name: '파이프라인 11' });
    let deleted = false;

    await page.route(
      (url) => url.pathname === '/api/v1/pipelines',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const requestedPage = new URL(route.request().url()).searchParams.get('page') ?? '0';

        if (!deleted) {
          const body =
            requestedPage === '1'
              ? createPageResponse([lastItem], { page: 1, totalElements: 11, totalPages: 2 })
              : createPageResponse(firstPageItems, { page: 0, totalElements: 11, totalPages: 2 });
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        }

        const body =
          requestedPage === '1'
            ? createPageResponse([], { page: 1, totalElements: 10, totalPages: 1 })
            : createPageResponse(firstPageItems, { page: 0, totalElements: 10, totalPages: 1 });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      },
    );
    await mockApi(page, 'DELETE', '/api/v1/pipelines/11', null);
    await mockPipelineDeleteImpact(page);

    await page.goto('/pipelines');
    await expect(page.getByText('파이프라인 1', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect(page.getByText('파이프라인 11')).toBeVisible();

    await page.getByRole('button', { name: '삭제' }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    deleted = true;
    await page.getByRole('alertdialog').getByRole('button', { name: /확인|삭제/ }).click();

    await expect(page.getByText('파이프라인이 없습니다.')).not.toBeVisible();
    await expect(page.getByText('파이프라인 1', { exact: true })).toBeVisible();
    await expect(page.getByText('파이프라인 10', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '2 페이지' })).not.toBeVisible();
  });

  test('트리거가 있는 파이프라인은 트리거 수 뱃지를 표시한다', async ({ authenticatedPage: page }) => {
    // triggerCount: 3 파이프라인과 triggerCount: 0 파이프라인을 함께 모킹
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines',
      createPageResponse([
        createPipeline({ id: 1, name: '트리거 파이프라인', triggerCount: 3 }),
        createPipeline({ id: 2, name: '트리거 없는 파이프라인', triggerCount: 0 }),
      ]),
    );

    await page.goto('/pipelines');

    // triggerCount가 있는 행에서 트리거 수 확인 (뱃지 내 숫자)
    await expect(page.getByRole('row', { name: /트리거 파이프라인/ }).getByText('3')).toBeVisible();

    // triggerCount가 0인 행에는 트리거 수 뱃지(clock 아이콘 옆 숫자 뱃지)가 표시되지 않아야 한다
    // '0' 텍스트는 날짜 셀 등에도 포함될 수 있으므로 뱃지 요소로 범위를 좁힌다
    const noTriggerRow = page.getByRole('row', { name: /트리거 없는 파이프라인/ });
    await expect(noTriggerRow.locator('[data-slot="badge"]').filter({ hasText: /^0$/ })).not.toBeVisible();
  });

  test('정렬 클릭 시 현재 페이지 내 정렬 범위 안내 메시지가 표시된다 (이슈 #165)', async ({ authenticatedPage: page }) => {
    // 10개 파이프라인 목록 모킹
    await setupPipelineMocks(page, 5);
    await page.goto('/pipelines');

    // 정렬 미적용 상태: 범위 안내 메시지가 보이지 않아야 한다
    await expect(page.getByText('현재 페이지 내 정렬이 적용됩니다.')).not.toBeVisible();

    // "이름" 헤더 클릭 → 정렬 활성화
    await page.getByRole('columnheader', { name: '이름' }).getByRole('button').click();

    // 정렬 활성 후: 범위 안내 메시지가 보여야 한다
    await expect(page.getByText(/현재 페이지 내 정렬이 적용됩니다/)).toBeVisible();
  });

  test('서버 에러(500) 시 빈 목록이 아니라 불러오기 실패 안내를 보인다 (WD-122)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/pipelines', {}, { status: 500 });

    await page.goto('/pipelines');

    const table = page.getByRole('table', { name: '파이프라인 목록' });
    await expect(table.getByText('파이프라인 목록을 불러오지 못했습니다.')).toBeVisible();
    // 조회 실패를 스크린리더에 알린다(role=alert, WD-938) — 500 은 빨간 글자 그대로
    await expectTableErrorAlert(page, '파이프라인 목록을 불러오지 못했습니다.', { action: '다시 시도' });
    await expect(page.getByRole('alert').getByText('파이프라인 목록을 불러오지 못했습니다.')).toHaveClass(/text-destructive/);
    await expect(table.getByText('파이프라인이 없습니다.')).toHaveCount(0);
    // 권한 문제는 아니므로 추가 버튼은 그대로 둔다
    await expect(page.getByRole('link', { name: '새 파이프라인' })).toBeVisible();
  });

  test('조회 권한이 없으면(403) 권한 안내를 보이고 추가 버튼을 숨긴다 (WD-122)', async ({ authenticatedPage: page }) => {
    const listCapture = await mockApi(
      page,
      'GET',
      '/api/v1/pipelines',
      { status: 403, error: 'Forbidden', message: 'Missing required permission: pipeline:read' },
      { status: 403, capture: true },
    );

    await page.goto('/pipelines');

    const table = page.getByRole('table', { name: '파이프라인 목록' });
    await expect(table.getByText('파이프라인 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeVisible();
    // 권한 안내는 status·polite 로 알리되(WD-990) 흐린 안내 톤을 유지한다
    await expectTableErrorAlert(page, '파이프라인 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.', { tone: 'muted' });
    await expect(page.getByRole('status').getByText('파이프라인 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toHaveClass(/text-muted-foreground/);
    await expect(table.getByText('파이프라인이 없습니다.')).toHaveCount(0);
    await expect(page.getByRole('link', { name: '새 파이프라인' })).toHaveCount(0);
    // 403 은 재시도해도 같으니 한 번만 요청한다
    expect(listCapture.requests).toHaveLength(1);
  });

  test('파이프라인 목록 페이지네이션이 렌더링된다', async ({ authenticatedPage: page }) => {
    // 총 25개 항목 → 3페이지 (size=10)
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines',
      createPageResponse(createPipelines(10), { totalElements: 25, totalPages: 3 }),
    );

    await page.goto('/pipelines');

    // 헤더 1행 + 데이터 10행 = 총 11행 확인
    await expect(page.getByRole('row')).toHaveCount(11);

    // 페이지네이션 버튼이 표시되는지 확인 (사이드바 nav 와 구분하기 위해 aria-label 지정)
    await expect(page.getByRole('navigation', { name: '페이지네이션' })).toBeVisible();
  });
});

/**
 * 파이프라인 목록 — 띄어쓰기 없는 긴 이름 (WD-559, WD-634)
 * - 100자 이름·60자 생성자 아이디가 칸을 늘려 상태·삭제 칸이 화면 밖으로 밀렸다. 1280·1024 두 폭에서 표가 들어맞고 말줄임된다.
 */
test.describe('파이프라인 목록 긴 이름 말줄임 (WD-559)', () => {
  const LONG_NAME = '가'.repeat(100);
  const LONG_CREATOR = 'c'.repeat(60);
  const NAME = '일일 매출 집계 파이프라인 운영용 v2';
  const CREATOR = 'firstname.lastname';

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  /** 평범한 길이의 이름·생성자 한 행으로 목록을 연다 */
  async function openNormal(page: Page, width: number) {
    await page.setViewportSize({ width, height: 800 });
    await setupPipelineMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/pipelines', createPageResponse([createPipeline({ id: 1, name: NAME, createdBy: CREATOR })]));
    await page.goto('/pipelines');
    const link = page.getByRole('link', { name: NAME });
    const row = page.getByRole('row').filter({ has: link });
    return { link, row, creator: row.getByText(CREATOR, { exact: true }) };
  }

  for (const width of TABLE_LAYOUT_WIDTHS) {
    test(`${width}px 에서 100자 이름이 있어도 표가 넘치지 않고 삭제 버튼까지 보인다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 800 });
      await setupPipelineMocks(page, 3);
      const [first, ...rest] = createPipelines(3);
      await mockApi(
        page,
        'GET',
        '/api/v1/pipelines',
        // WD-650: 비활성 배지(「비활성」)는 상태 칸의 가장 넓은 값이다 — 긴 값 칸이 모두 상한까지 찬 행에서도 표가 넘치지 않아야 한다
        createPageResponse([{ ...first, name: LONG_NAME, createdBy: LONG_CREATOR, isActive: false }, ...rest]),
      );
      await page.goto('/pipelines');

      const link = page.getByRole('link', { name: LONG_NAME });
      const row = page.getByRole('row').filter({ has: link });
      // 상태 칸 배지가 선언 폭(--k 에 들어간 값) 안이어야 다른 칸의 여유와 상관없이 표가 들어맞는다
      await expectBadgesFitDeclaredWidth(row.getByRole('cell').filter({ has: page.getByText('비활성', { exact: true }) }));
      await expectTableFits(row.getByRole('button', { name: '삭제' }));
      await expectLongValueTruncated(link, LONG_NAME);
      // WD-650: --k(짧은 칸 선언 폭의 합)가 헤더 w-[..] 와 어긋나면 긴 값 상한이 틀어진다
      await expectKMatchesDeclaredWidths(row.getByRole('button', { name: '삭제' }));
      await expectLongValueTruncated(row.getByText(LONG_CREATOR, { exact: true }), LONG_CREATOR);
    });
  }

  test('1280px 에서 평범한 길이의 이름·생성자는 잘리지 않는다', async ({ authenticatedPage: page }) => {
    const { link, row, creator } = await openNormal(page, 1280);
    await expectTableFits(row.getByRole('button', { name: '삭제' }));
    await expectValueNotTruncated(link);
    await expectValueNotTruncated(creator);
  });

  // 1024px 은 짧은 칸(상태·스텝 수·트리거·생성일·삭제)을 빼고 남는 폭이 평범한 이름과 생성자의 합보다 좁다 —
  // 이름을 우선해 이름은 다 보이고 생성자만 말줄임(전체 값은 title)된다.
  test('1024px 에서 평범한 길이의 이름은 잘리지 않고 생성자는 title 로 남는다', async ({ authenticatedPage: page }) => {
    const { link, row, creator } = await openNormal(page, 1024);
    await expectTableFits(row.getByRole('button', { name: '삭제' }));
    await expectValueNotTruncated(link);
    await expect(creator).toHaveAttribute('title', CREATOR);
  });
});
