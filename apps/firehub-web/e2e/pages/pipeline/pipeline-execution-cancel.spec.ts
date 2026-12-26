/**
 * 파이프라인 실행 취소 E2E 테스트(WD-153)
 *
 * 취소 확인 창·cancel API·상태 문구·취소된 스텝 안내·반영 안내 등 DOM 만으로 판정되는 검증은 vitest 로 옮겼다(WD-1439 —
 * PipelineEditorPage.execution-detail.test.tsx 의 상세 쪽, PipelineEditorPage.executions.test.tsx 의 실행 이력 행 쪽).
 * 여기에는 브라우저가 필요한 것만 남는다:
 * - 진행 중 실행 상세에서 확인 후 취소 → cancel API → 「취소됨」으로 바뀌는 대표 흐름(@flow @smoke)
 * - 취소 버튼 칸의 실제 커서 모양(@layout — computed style)
 * - 실행 상세 도식 「건너뜀」·「대기」 배지와 스텝 번호의 글자 대비(@layout — computed style, WD-2053)
 * - 비활성 「취소 요청됨」·「취소 중…」 버튼을 실제 좌표로 왼쪽·가운데 클릭해도 행 이동·새 탭이 없다(@input — pointer-events 로 이벤트가
 *   아래 칸에 닿는 것은 happy-dom 이 재현하지 못한다)
 */

import type { Page, Route } from '@playwright/test';

import type { ExecutionDetailResponse, PipelineExecutionResponse } from '../../../src/types/pipeline';
import { createExecution, createExecutionDetail, createStepExecution } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { measureTextContrast } from '../../fixtures/contrast';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

const PIPELINE_ID = 1;
const EXEC_ID = 7;
const DETAIL_PATH = `/api/v1/pipelines/${PIPELINE_ID}/executions/${EXEC_ID}`;
const CANCEL_PATH = `${DETAIL_PATH}/cancel`;
const LIST_PATH = `/api/v1/pipelines/${PIPELINE_ID}/executions`;

/** 진행 중 실행 상세 — 첫 스텝 실행 중, 둘째 스텝 대기 */
function runningDetail(overrides?: Partial<ExecutionDetailResponse>): ExecutionDetailResponse {
  return createExecutionDetail({
    id: EXEC_ID,
    pipelineId: PIPELINE_ID,
    status: 'RUNNING',
    completedAt: null,
    stepExecutions: [
      createStepExecution({ id: 1, stepId: 1, status: 'RUNNING', completedAt: null, outputRows: null, log: null }),
      createStepExecution({ id: 2, stepId: 2, stepName: '데이터 변환', status: 'PENDING', startedAt: null, completedAt: null, outputRows: null, log: null }),
    ],
    cancelRequestedAt: null,
    cancelRequestedBy: null,
    ...overrides,
  });
}

/** 취소 완료된 실행 상세 — 진행 중이던 스텝은 CANCELLED, 실행 전 스텝은 취소 사유가 담긴 SKIPPED */
function cancelledDetail(): ExecutionDetailResponse {
  return createExecutionDetail({
    id: EXEC_ID,
    pipelineId: PIPELINE_ID,
    status: 'CANCELLED',
    completedAt: '2024-01-01T00:00:40Z',
    errorMessage: '사용자가 실행을 취소했습니다.',
    cancelRequestedAt: '2024-01-01T00:00:30Z',
    cancelRequestedBy: '홍길동',
    stepExecutions: [
      createStepExecution({
        id: 1,
        stepId: 1,
        status: 'CANCELLED',
        outputRows: 120,
        log: null,
        errorMessage: '사용자가 실행을 취소했습니다. 취소 전까지 120행 적재됨',
        completedAt: '2024-01-01T00:00:40Z',
      }),
      createStepExecution({
        id: 2,
        stepId: 2,
        stepName: '데이터 변환',
        status: 'SKIPPED',
        outputRows: null,
        log: null,
        startedAt: null,
        completedAt: null,
        errorMessage: '실행이 취소되어 이 스텝은 실행하지 않았습니다.',
      }),
    ],
  });
}

/** 실행 상세 GET 을 상태에 따라 돌려주는 모킹 — 테스트 중 응답을 바꿔도 폴링과 경합하지 않도록 함수로 받는다. */
async function mockDetail(page: Page, get: () => ExecutionDetailResponse) {
  await page.route(
    (url) => url.pathname === DETAIL_PATH,
    (route: Route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(get()) });
    },
  );
}

/** 실행 이력 목록 GET 모킹(상태 함수형) */
async function mockList(page: Page, get: () => PipelineExecutionResponse[]) {
  await page.route(
    (url) => url.pathname === LIST_PATH,
    (route: Route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      // 실행 이력은 페이지 응답이다(WD-532).
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createPageResponse(get())) });
    },
  );
}

/**
 * 실행 상세 헤더의 취소 버튼 — 상세 화면에는 실행 이력 행 버튼(aria-label 「실행 #N 실행 취소」)이 없고, 확인 창이 열리면
 * 바깥은 aria-hidden 이므로 exact 이름으로 헤더 버튼 하나만 잡힌다.
 */
const headerCancelButton = (page: Page) => page.getByRole('button', { name: '실행 취소', exact: true });

/**
 * 클릭이 이동·새 탭을 만들었는지 기록한다(WD-1441) — 실행 상세 목업이 없으면 앱이 목록으로 되돌려 순간 URL 만으로는 이동을 놓치므로
 * 메인 프레임 이동 자체(navigatedUrls)와 컨텍스트에 새로 열린 페이지(openedPages)를 모은다. 새 탭 단언은 예방용이다 — 지금 main 의
 * 행은 click 만 듣고 있어 가운데 클릭은 원래 새 탭을 열지 않는다(가운데 클릭을 새 탭으로 여는 WD-1290 이 들어와도 막혀 있는지 고정).
 * 왼쪽 클릭 이동 단언이 실제 회귀 잠금이다.
 */
function trackNavigation(page: Page) {
  const openedPages: string[] = [];
  page.context().on('page', (p) => openedPages.push(p.url()));
  const navigatedUrls: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigatedUrls.push(frame.url());
  });
  return { openedPages, navigatedUrls };
}

test.describe('파이프라인 실행 취소 (WD-153)', () => {
  // 실행·수정·트리거 편집 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 쓰기 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('진행 중 실행 상세에서 확인 후 취소하면 cancel API 를 부르고 「취소됨」으로 바뀐다', { tag: ['@flow', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, PIPELINE_ID);
    let cancelled = false;
    await mockDetail(page, () => (cancelled ? cancelledDetail() : runningDetail()));
    const cancelCapture = await mockApi(
      page,
      'POST',
      CANCEL_PATH,
      { executionId: EXEC_ID, status: 'CANCELLED', cancelRequestedAt: '2024-01-01T00:00:30Z' },
      { status: 202, capture: true },
    );
    // 취소 요청이 닿으면 다음 재조회부터 CANCELLED 를 돌려준다(서버 상태 전이 흉내)
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === CANCEL_PATH) cancelled = true;
    });

    await page.goto(`/pipelines/${PIPELINE_ID}/executions/${EXEC_ID}`);
    await expect(page.getByText('실행 정보')).toBeVisible();
    // 진행 중이므로 취소 버튼이 보이고 재실행은 없다
    await expect(headerCancelButton(page)).toBeEnabled();
    await expect(page.getByRole('button', { name: '현재 설정으로 다시 실행' })).toHaveCount(0);

    await headerCancelButton(page).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('heading', { name: '실행을 취소할까요?' })).toBeVisible();
    // 협력적 취소의 의미를 알린다 — 문구 자체는 아래 WD-209 테스트에서 자세히 본다
    await expect(dialog).toContainText('이미 완료된 스텝의 결과는 그대로 남습니다.');

    await dialog.getByRole('button', { name: '실행 취소', exact: true }).click();

    // 요청: 본문 없는 POST /pipelines/1/executions/7/cancel
    const req = await cancelCapture.waitForRequest();
    expect(req.url.pathname).toBe(CANCEL_PATH);
    expect(cancelCapture.requests).toHaveLength(1);

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '실행을 취소했습니다.' })).toBeVisible();
    // 재조회 결과 반영: 「취소됨」 배지, 취소 정보(누가·언제), 취소 버튼 사라지고 재실행 등장
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '취소됨' }).first()).toBeVisible();
    await expect(page.getByTestId('execution-cancel-info')).toContainText('홍길동님이');
    await expect(page.getByTestId('execution-cancel-info')).toContainText('취소했습니다.');
    await expect(headerCancelButton(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible();
    // 취소는 실패가 아니다 — 실행 단위 실패 안내·오류 상세가 나오지 않는다
    await expect(page.getByText(/파이프라인 실행 자체가 실패했습니다/)).toHaveCount(0);
    await expect(page.getByText('오류 상세')).toHaveCount(0);
    // 스텝 현황에 취소된 스텝 수가 보인다
    await expect(page.getByText('취소됨 1')).toBeVisible();
  });

  test('실행 상세 도식의 「건너뜀」 배지 글자 대비가 4.5:1 이상이다 (WD-2053)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, PIPELINE_ID);
    await mockDetail(page, cancelledDetail);

    await page.goto(`/pipelines/${PIPELINE_ID}/executions/${EXEC_ID}`);
    await expect(page.locator('.react-flow__node').getByText('건너뜀', { exact: true })).toBeVisible();
    // 문제의 색은 라이트 전용이라 라이트로 그려졌는지 먼저 확인한다
    await expect(page.locator('html')).not.toHaveClass(/dark/);

    const ratios = await measureTextContrast(page, '.react-flow__node span', '^건너뜀$');
    expect(ratios).toHaveLength(1);
    expect(ratios[0]).toBeGreaterThanOrEqual(4.5);
  });

  test('실행 상세 도식의 「대기」 배지와 스텝 번호 글자 대비가 4.5:1 이상이다 (WD-2053)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, PIPELINE_ID);
    await mockDetail(page, () => runningDetail());

    await page.goto(`/pipelines/${PIPELINE_ID}/executions/${EXEC_ID}`);
    await expect(page.locator('.react-flow__node').getByText('대기', { exact: true })).toBeVisible();
    await expect(page.locator('html')).not.toHaveClass(/dark/);

    const ratios = await measureTextContrast(page, '.react-flow__node span', '^대기$');
    expect(ratios).toHaveLength(1);
    expect(ratios[0]).toBeGreaterThanOrEqual(4.5);

    const numbers = await measureTextContrast(page, '[data-testid="step-number-badge"]', '^#\\d+$');
    expect(numbers).toHaveLength(2);
    for (const ratio of numbers) expect(ratio).toBeGreaterThanOrEqual(4.5);
    // measureTextContrast 는 opacity 를 계산하지 않는다 — 번호와 그 조상이 반투명이 아닌지 따로 확인한다
    const opacities = await page.getByTestId('step-number-badge').evaluateAll((els) =>
      els.map((el) => {
        let value = 1;
        for (let cur: Element | null = el; cur; cur = cur.parentElement) value *= Number(getComputedStyle(cur).opacity);
        return value;
      }),
    );
    expect(opacities).toEqual([1, 1]);
  });

  test('실행 이력 목록: 비활성 「취소 요청됨」 칸만 화살표 커서이고, 활성 「실행 취소」 칸은 cursor-default 를 달지 않는다 (WD-1441)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, PIPELINE_ID);
    await mockList(page, () => [
      createExecution({ id: 12, status: 'PENDING', startedAt: null, completedAt: null }),
      createExecution({ id: 13, status: 'RUNNING', completedAt: null, cancelRequestedAt: '2024-01-01T00:00:30Z' }),
    ]);

    await page.goto(`/pipelines/${PIPELINE_ID}`);
    await page.getByRole('tab', { name: '실행 이력' }).click();

    const row = (id: number) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: String(id), exact: true }) });
    // 커서(WD-1441 리뷰 후속): 비활성 버튼 칸만 화살표 커서이고, 활성 「실행 취소」 칸은 cursor-default 를 달지 않는다
    await expect(row(13).getByRole('button', { name: '실행 #13 취소 요청됨' }).locator('..')).toHaveCSS('cursor', 'default');
    await expect(row(12).getByRole('button', { name: '실행 #12 실행 취소' }).locator('..')).not.toHaveCSS('cursor', 'default');
  });

  test('실행 이력 목록: 비활성 「취소 요청됨」 버튼을 왼쪽·가운데 클릭해도 실행 상세로 이동하거나 새 탭이 열리지 않는다 (WD-1441)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, PIPELINE_ID);
    await mockList(page, () => [
      createExecution({ id: 13, status: 'RUNNING', completedAt: null, cancelRequestedAt: '2024-01-01T00:00:30Z' }),
      createExecution({ id: 14, status: 'COMPLETED' }),
    ]);
    const { openedPages, navigatedUrls } = trackNavigation(page);

    await page.goto(`/pipelines/${PIPELINE_ID}`);
    await page.getByRole('tab', { name: '실행 이력' }).click();

    const row = (id: number) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: String(id), exact: true }) });
    const btn = row(13).getByRole('button', { name: '실행 #13 취소 요청됨' });
    await expect(btn).toBeDisabled();

    // 비활성 버튼은 actionability 검사에 걸리므로 force 로 실제 좌표 클릭을 보낸다.
    // disabled:pointer-events-none 이라 이벤트가 버튼 아래 칸·행으로 새면 상세로 이동한다.
    await btn.click({ force: true });
    await btn.click({ button: 'middle', force: true });
    // 끝난 실행 행(버튼 없음)을 누르면 상세 이동은 그대로 동작한다 — 상세 목업이 없어 앱이 목록으로 되돌릴 수 있으므로
    // 순간 URL 대신 기록한 이동으로 본다. 이 이동이 기록되면 앞선 클릭들의 처리도 끝난 것이라(순서대로 처리) 고정 대기 없이 「이동 없음」을 본다.
    await row(14).locator('[data-slot="badge"]').click();
    await expect.poll(() => navigatedUrls.some((url) => url.endsWith(`/pipelines/${PIPELINE_ID}/executions/14`))).toBe(true);
    expect(openedPages).toHaveLength(0);
    // 13 번 행으로는 이동한 적이 없다 — 상세 이동은 14 번 하나뿐이다
    expect(navigatedUrls.filter((url) => url.includes('/executions/')).map((url) => new URL(url).pathname)).toEqual([
      `/pipelines/${PIPELINE_ID}/executions/14`,
    ]);
  });

  test('실행 이력 목록: 「취소 중…」 비활성 버튼을 눌러도 실행 상세로 이동하지 않는다 (WD-1441)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, PIPELINE_ID);
    // 요청 기록이 없는 RUNNING 행 — 취소 확정 직후 mutation 이 pending 인 동안 「취소 중…」 버튼이 된다
    await mockList(page, () => [
      createExecution({ id: 11, status: 'RUNNING', completedAt: null }),
      createExecution({ id: 14, status: 'COMPLETED' }),
    ]);
    // cancel POST 응답을 붙잡아 mutation 을 pending 으로 유지한다 — 테스트 끝에서 풀어 준다
    let releaseCancel: () => void = () => {};
    const cancelHeld = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    let cancelRequested = false;
    await page.route(
      (url) => new RegExp(`/api/v1/pipelines/${PIPELINE_ID}/executions/\\d+/cancel$`).test(url.pathname),
      async (route) => {
        cancelRequested = true;
        await cancelHeld;
        await route.fulfill({
          status: 202,
          contentType: 'application/json',
          body: JSON.stringify({ executionId: 11, status: 'RUNNING', cancelRequestedAt: '2024-01-01T00:00:30Z' }),
        });
      },
    );
    const { openedPages, navigatedUrls } = trackNavigation(page);

    // 앞 단언이 실패해도 붙잡힌 cancel 응답이 풀리고 라우트가 정리되도록 try/finally 로 감싼다(WD-1441 리뷰 후속)
    try {
      await page.goto(`/pipelines/${PIPELINE_ID}`);
      await page.getByRole('tab', { name: '실행 이력' }).click();

      const row = (id: number) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: String(id), exact: true }) });
      await row(11).getByRole('button', { name: '실행 #11 실행 취소' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '실행 취소', exact: true }).click();
      await expect.poll(() => cancelRequested).toBe(true);
      // 확인 창이 닫힌 뒤에 눌러야 한다 — 닫히는 동안 Radix 가 body 를 pointer-events:none 으로 막아 클릭이 칸에 닿지 않는다
      await expect(page.getByRole('alertdialog')).toBeHidden();

      // 응답이 붙잡힌 동안 버튼은 「취소 중…」 비활성이다
      const btn = page.getByRole('button', { name: '실행 #11 취소 중' });
      await expect(btn).toBeDisabled();

      // 비활성 버튼은 actionability 검사에 걸리므로 force 로 실제 좌표 클릭을 보낸다.
      // 이벤트가 버튼 아래 칸·행으로 새면 상세로 이동한다.
      await btn.click({ force: true });
      await btn.click({ button: 'middle', force: true });
      // 다른 행(끝난 실행)을 누르면 상세 이동은 그대로 동작한다 — 이 이동이 기록되면 앞선 클릭들의 처리도 끝난 것이라 고정 대기 없이 「이동 없음」을 본다(가운데 클릭 단언은 위 테스트처럼 예방용)
      await row(14).locator('[data-slot="badge"]').click();
      await expect.poll(() => navigatedUrls.some((url) => url.endsWith(`/pipelines/${PIPELINE_ID}/executions/14`))).toBe(true);
      expect(openedPages).toHaveLength(0);
      expect(navigatedUrls.filter((url) => url.includes('/executions/')).map((url) => new URL(url).pathname)).toEqual([
        `/pipelines/${PIPELINE_ID}/executions/14`,
      ]);
    } finally {
      // 붙잡은 cancel 응답을 풀어 주고, 남은 핸들러가 테스트 종료 뒤 오류를 내지 않게 라우트를 걷는다
      releaseCancel();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });
});
