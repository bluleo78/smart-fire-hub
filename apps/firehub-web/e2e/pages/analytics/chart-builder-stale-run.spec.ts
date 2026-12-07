import type { Page, Route } from '@playwright/test';

import { createChart, createQueryResult } from '../../factories/analytics.factory';
import { setupChartBuilderMocks, setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitTwoFrames } from '../../fixtures/frames';

/**
 * 차트 빌더 — 늦게 온 쿼리 실행 응답 회귀 테스트 (WD-1239)
 *
 * 실행 중 쿼리를 바꾸거나 다른 차트로 옮겨도, 먼저 보낸 실행의 응답이 나중에 도착해
 * 바뀐 쿼리의 결과 영역·차트 타입·설정을 덮거나 오류 안내를 띄우면 안 된다.
 * 같은 쿼리를 겹쳐 실행할 수는 없다(최신 실행이 도는 동안 버튼이 잠긴다). 쿼리를 바꾸거나 다른 차트로 옮기면 잠금이 풀린다(WD-1243).
 */

/** 쿼리 실행 요청을 붙잡았다가 원하는 때 풀 수 있게 하는 핸들 */
interface HeldExecute {
  /** 요청이 도착할 때까지 기다린다 */
  arrived: Promise<void>;
  /** 붙잡은 요청에 응답한다 */
  release: () => Promise<void>;
}

/** queries/<id>/execute 요청을 붙잡았다가, release 때 주어진 상태·본문으로 응답한다 */
async function holdExecute(page: Page, queryId: number, status: number, body: unknown): Promise<HeldExecute> {
  const pending: Route[] = [];
  let released = false;
  let resolveArrived: () => void = () => {};
  const arrived = new Promise<void>((resolve) => {
    resolveArrived = resolve;
  });
  const fulfillWith = (route: Route) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(
    (url) => url.pathname === `/api/v1/analytics/queries/${queryId}/execute`,
    (route) => {
      // 풀린 뒤에 오는 재요청(재시도 등)은 붙잡지 않고 바로 응답한다
      if (released) return fulfillWith(route);
      pending.push(route);
      resolveArrived();
    },
  );
  return {
    arrived,
    release: async () => {
      released = true;
      await Promise.all(pending.map(fulfillWith));
    },
  };
}

/** 쿼리 1 의 실행 결과 — 늦게 도착해 버려져야 하는 「옛」 응답. 컬럼 이름(old_*)으로 화면에 새어 나왔는지 가린다 */
const OLD_RESULT = createQueryResult({
  columns: ['old_label', 'old_v'],
  rows: [
    { old_label: 'A', old_v: 3 },
    { old_label: 'B', old_v: 5 },
  ],
  totalRows: 2,
});
/** 쿼리 2 의 실행 결과 — 지금 고른 쿼리의 정상 응답(new_*) */
const NEW_RESULT = createQueryResult({
  columns: ['new_label', 'new_v'],
  rows: [
    { new_label: 'C', new_v: 4 },
    { new_label: 'D', new_v: 6 },
  ],
  totalRows: 2,
});

/**
 * sonner 토스트가 한 번이라도 나타났는지 기록하는 감시자를 건다(text 를 주면 그 문구를 담은 토스트만).
 * 토스트는 잠깐 떴다 사라질 수 있어 「지금 0개」 확인만으로는 놓치므로, 나타난 적이 있는지를 본다.
 * 문구 없이 쓰면 「어떤 안내든 떴는지」를 본다 — 오류 문구는 서버 message 로 바뀔 수 있어 문구에 기대지 않으려고.
 * 한 번 보면 결과가 바뀌지 않으므로 그때 감시를 끊는다.
 */
async function watchToast(page: Page, text?: string) {
  await page.evaluate((needle) => {
    const w = window as unknown as { __toastSeen?: boolean };
    w.__toastSeen = false;
    // 감시를 건 때 떠 있던 토스트와 그 문구를 기억해, 새로 붙은 토스트나 문구가 바뀐 토스트만 센다 —
    // 앞 단계의 안내를 잘못 세지 않으면서, 같은 요소의 문구만 바꾸는 갱신(id 로 덮어쓰기)도 놓치지 않게(WD-1239 리뷰)
    const initial = new Map(
      Array.from(document.querySelectorAll('[data-sonner-toast]')).map((t) => [t, t.textContent ?? ''] as const),
    );
    const observer = new MutationObserver(() => {
      const toasts = Array.from(document.querySelectorAll('[data-sonner-toast]'));
      const fresh = toasts.filter((t) => initial.get(t) !== (t.textContent ?? ''));
      if (fresh.some((t) => !needle || (t.textContent ?? '').includes(needle))) {
        w.__toastSeen = true;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }, text ?? null);
  return () => page.evaluate(() => (window as unknown as { __toastSeen: boolean }).__toastSeen);
}

/**
 * 붙잡았던 실행 응답이 도착해 처리될 때까지 기다린다 — 버튼이 켜졌는지가 아니라 응답 도착을 본다
 * (WD-1243 — 대체된 실행은 버튼을 잠그지 않는다). release() 전에 이 함수를 호출해 두고(Promise 를 잡아 둠)
 * release 뒤 await 한다. 고정 시간 대기 없이 「처리된 뒤」에 단언하려고 쓴다.
 */
async function waitRunSettled(page: Page, queryId: number): Promise<void> {
  const response = await page.waitForResponse(
    (r) => new URL(r.url()).pathname === `/api/v1/analytics/queries/${queryId}/execute`,
  );
  // waitForResponse 는 헤더 수신 시점에 풀려 앱의 응답 처리(mutateAsync 이후)보다 먼저일 수 있다 —
  // 본문 수신 완료까지 기다려야 뒤의 부정 단언이 처리 전에 공허하게 통과하지 않는다(WD-1243)
  await response.finished();
  // 응답 처리 중 띄운 토스트가 그려질 두 프레임을 더 기다린다(토스트 저장소 → 렌더가 한 틱 늦다)
  await waitTwoFrames(page);
}

/**
 * 붙잡은 실행을 풀고 그 응답이 처리될 때까지 기다린다 — 응답 대기를 release 전에 걸어 두는 순서를
 * 한곳에 묶어, 순서를 잘못 써 응답을 놓치거나(무한 대기) 처리 전에 단언하는 실수를 막는다(WD-1243)
 */
async function releaseAndSettle(
  page: Page,
  held: { release: () => Promise<void> },
  queryId: number,
): Promise<void> {
  const settled = waitRunSettled(page, queryId);
  await held.release();
  await settled;
}

/** 쿼리 선택기에서 이름으로 저장 쿼리를 고른다 */
async function pickQuery(page: Page, name: string) {
  await page.getByRole('combobox').click();
  await page.getByRole('option', { name }).click();
}

test.describe('차트 빌더 — 늦게 온 쿼리 실행 응답 (WD-1239)', () => {
  test('실행 중 쿼리만 바꾸고 실행하지 않으면, 늦게 온 앞 응답이 결과를 채우지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/2/execute',
      (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(NEW_RESULT) }),
    );
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    // 응답이 오기 전에 쿼리 2 로 바꾼다(실행은 하지 않음)
    await pickQuery(page, '저장 쿼리 2');
    const sawLoaded = await watchToast(page, '로드됨');
    await releaseAndSettle(page, held1, 1);

    // 늦게 온 쿼리 1 응답은 버려진다 — 옛 컬럼도, 성공 토스트도 없다
    await expect(page.getByText('old_label')).toHaveCount(0);
    expect(await sawLoaded(), '늦게 온 응답으로 성공 토스트가 떴다').toBe(false);

    // 이어서 쿼리 2 를 정상 실행하면 반영된다
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('new_label').first()).toBeVisible();
    await expect(page.getByText('old_label')).toHaveCount(0);
  });

  test('새 차트에서 실행 중 기존 차트로 옮기면, 늦게 온 응답이 그 차트의 타입·설정을 바꾸지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 차트 7 은 선 차트 — 쿼리 1 응답(문자 1 + 숫자 1)의 추천 타입(막대 등)과 다르다
    await setupChartBuilderMocks(page, 7);
    const chart7 = createChart({
      id: 7,
      name: '기존 차트 7',
      chartType: 'LINE',
      config: { xAxis: 'name', yAxis: ['value'] },
    });
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/charts/7',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(chart7) }),
    );
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    // 같은 컴포넌트 인스턴스를 유지한 채 앱 안 이동으로 차트 7 로 간다
    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/7');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    // 쿼리를 골라 미저장 변경이 있으므로 이탈 확인 창이 뜬다 — 이탈을 눌러 차트 7 로 간다
    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();
    const typeGroup = page.getByRole('group', { name: '차트 타입' });
    await expect(typeGroup.getByRole('button', { name: '선 차트' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('기존 차트 7').first()).toBeVisible();

    const sawLoaded = await watchToast(page, '로드됨');
    await releaseAndSettle(page, held1, 1);

    await expect(typeGroup.getByRole('button', { name: '선 차트' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('미저장 변경사항')).toHaveCount(0);
    expect(await sawLoaded(), '늦게 온 응답으로 성공 토스트가 떴다').toBe(false);
  });

  test('늦게 온 앞 응답이 오류여도 오류 안내를 띄우지 않는다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 500, {});
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    await pickQuery(page, '저장 쿼리 2');
    const sawToast = await watchToast(page);
    await releaseAndSettle(page, held1, 1);

    expect(await sawToast(), '늦게 온 오류 응답으로 안내 토스트가 떴다').toBe(false);
  });

  test('실행 중 충돌 뒤 「다시 불러오기」로 차트의 쿼리가 바뀌면, 늦게 온 앞 응답이 결과를 채우지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 차트 1 은 처음에 쿼리 1 을 쓰고, 다른 곳에서 쿼리 2 로 바꿔 저장한 상태를 버전으로 흉내 낸다
    await setupChartBuilderMocks(page, 1);
    let version = '2026-12-07T10:00:00.000001';
    let savedQueryId = 1;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/charts/1',
      (route) => {
        const method = route.request().method();
        if (method === 'PUT') {
          // 기준 버전이 이미 바뀌었으므로 늘 충돌로 거부한다
          return route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 먼저 변경되었습니다.' }),
          });
        }
        if (method !== 'GET') return route.fallback();
        const detail = createChart({ id: 1, savedQueryId, updatedAt: version });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail) });
      },
    );
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    await page.goto('/analytics/charts/1');
    await expect(page.getByText('테스트 차트').first()).toBeVisible();

    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    // 실행이 도는 동안 저장 → 충돌(다른 곳에서 쿼리 2 로 바꿈) → 「다시 불러오기」
    savedQueryId = 2;
    version = '2026-12-07T10:00:01.000002';
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByRole('dialog', { name: '차트 수정' }).getByRole('button', { name: '저장' }).click();
    const conflict = page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await conflict.getByRole('button', { name: '다시 불러오기' }).click();
    await expect(conflict).toHaveCount(0);
    await expect(page.getByRole('combobox')).toContainText('저장 쿼리 2');
    // WD-1243 — 서버 차트의 쿼리가 바뀌면 옛 실행 잠금이 풀린다(실행은 아직 붙잡혀 있는데도 버튼이 켜진다)
    await expect(page.getByRole('button', { name: '쿼리 실행' })).toBeEnabled();

    const sawLoaded = await watchToast(page, '로드됨');
    await releaseAndSettle(page, held1, 1);

    await expect(page.getByText('old_label')).toHaveCount(0);
    expect(await sawLoaded(), '늦게 온 응답으로 성공 토스트가 떴다').toBe(false);
  });

  test('새 차트에서 실행 중 저장하면, 방금 만든 차트로 주소만 바뀌므로 그 실행 결과가 미리보기에 반영된다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    // 두 번째 실행(저장하는 동안 도는 것)의 응답 — 첫 실행(2행)과 컬럼은 같고 3행이다
    const SECOND_RESULT = createQueryResult({
      columns: ['old_label', 'old_v'],
      rows: [
        { old_label: 'A', old_v: 3 },
        { old_label: 'B', old_v: 5 },
        { old_label: 'Z', old_v: 9 },
      ],
      totalRows: 3,
    });
    // 저장(POST)은 받은 타입·설정 그대로 차트 99 를 만들고, 상세 조회도 같은 내용을 돌려준다
    let created: ReturnType<typeof createChart> | null = null;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/charts',
      (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        const body = route.request().postDataJSON();
        created = createChart({ id: 99, name: body.name, savedQueryId: 1, chartType: body.chartType, config: body.config });
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(created) });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/charts/99',
      (route) =>
        route.request().method() === 'GET' && created
          ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(created) })
          : route.fallback(),
    );
    await page.goto('/analytics/charts/new');

    // 첫 실행은 바로 응답한다
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/1/execute',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(OLD_RESULT) }),
    );
    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('2개 컬럼, 2개 행 로드됨')).toBeVisible();
    // 추천(막대)과 다른 선 차트를 직접 골라 둔다 — 늦게 온 응답의 자동 추천이 저장한 타입을 덮는지 가리려고
    const typeGroup = page.getByRole('group', { name: '차트 타입' });
    await typeGroup.getByRole('button', { name: '선 차트' }).click();
    await expect(typeGroup.getByRole('button', { name: '선 차트' })).toHaveAttribute('aria-pressed', 'true');

    // 다시 실행해 두고(나중에 건 라우트가 먼저 받는다), 응답이 오기 전에 저장한다
    const held2 = await holdExecute(page, 1, 200, SECOND_RESULT);
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held2.arrived;
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await page.getByRole('dialog', { name: '차트 저장' }).getByRole('button', { name: '만들기' }).click();
    await expect(page).toHaveURL(/\/analytics\/charts\/99$/);

    const sawLoaded = await watchToast(page, '3행 로드됨');
    await releaseAndSettle(page, held2, 1);

    // 저장하는 동안 돈 실행의 결과가 버려지지 않고 미리보기에 들어온다
    expect(await sawLoaded(), '실행 중 저장한 뒤 그 실행 결과가 반영되지 않았다').toBe(true);
    await expect(page.getByText('2개 컬럼, 3개 행 로드됨')).toBeVisible();
    // 이미 저장된 차트이므로 자동 추천이 저장한 타입을 바꾸지 않고, 미저장 표시도 없다
    await expect(typeGroup.getByRole('button', { name: '선 차트' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('미저장 변경사항')).toHaveCount(0);
  });
});

test.describe('차트 빌더 — 대체된 실행은 실행 버튼을 잠그지 않는다 (WD-1243)', () => {
  test('실행 중 쿼리를 바꾸면 바로 「쿼리 실행」이 켜지고 새 쿼리를 실행할 수 있다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    let query2Requests = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/2/execute',
      (route) => {
        query2Requests += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(NEW_RESULT) });
      },
    );
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    const runButton = page.getByRole('button', { name: '쿼리 실행' });
    await runButton.click();
    await held1.arrived;

    // 쿼리 1 응답은 아직 붙잡힌 채 쿼리 2 로 바꾸면, 대체된 실행이므로 버튼이 바로 켜진다
    await pickQuery(page, '저장 쿼리 2');
    await expect(runButton).toBeEnabled();
    await runButton.click();
    await expect(page.getByText('new_label').first()).toBeVisible();
    expect(query2Requests).toBe(1);

    // 늦게 온 쿼리 1 응답은 버려지고, 새 결과와 버튼 상태는 그대로다
    await releaseAndSettle(page, held1, 1);
    await expect(page.getByText('old_label')).toHaveCount(0);
    await expect(page.getByText('new_label').first()).toBeVisible();
    await expect(runButton).toBeEnabled();
  });

  test('새 실행이 도는 동안 늦게 온 옛 응답은 잠금을 풀지 않는다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    const held2 = await holdExecute(page, 2, 200, NEW_RESULT);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    const runButton = page.getByRole('button', { name: '쿼리 실행' });
    await runButton.click();
    await held1.arrived;

    await pickQuery(page, '저장 쿼리 2');
    await runButton.click();
    await held2.arrived;
    await expect(runButton).toBeDisabled();

    // 옛 실행(쿼리 1)이 먼저 끝나도 새 실행(쿼리 2)이 도는 동안은 계속 잠겨 있다
    await releaseAndSettle(page, held1, 1);
    await expect(runButton).toBeDisabled();

    await held2.release();
    await expect(page.getByText('new_label').first()).toBeVisible();
    await expect(runButton).toBeEnabled();
  });

  test('같은 쿼리 실행 중에는 버튼이 잠기고 실행 중 표시가 보인다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    const runButton = page.getByRole('button', { name: '쿼리 실행' });
    await runButton.click();
    await held1.arrived;

    await expect(runButton).toBeDisabled();
    await expect(runButton.locator('.animate-spin')).toHaveCount(1);

    await held1.release();
    await expect(runButton).toBeEnabled();
    await expect(runButton.locator('.animate-spin')).toHaveCount(0);
  });

  test('실행 중 다른 차트로 옮기면 그 차트에 실행 중 표시가 없다', async ({ authenticatedPage: page }) => {
    // WD-1243: 대체된(옛) 실행이 옮겨 간 차트의 「쿼리 실행」을 잠그거나 실행 중 표시를 띄우지 않아야 한다
    await setupChartBuilderMocks(page, 7);
    const chart7 = createChart({
      id: 7,
      name: '기존 차트 7',
      chartType: 'LINE',
      config: { xAxis: 'name', yAxis: ['value'] },
    });
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/charts/7',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(chart7) }),
    );
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/7');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();
    await expect(page.getByText('기존 차트 7').first()).toBeVisible();

    // 쿼리 1 응답은 아직 붙잡힌 채 — 그래도 차트 7 의 실행 버튼은 켜져 있고 실행 중 표시가 없다
    const runButton = page.getByRole('button', { name: '쿼리 실행' });
    await expect(runButton).toBeEnabled();
    await expect(runButton.locator('.animate-spin')).toHaveCount(0);

    await releaseAndSettle(page, held1, 1);

    const typeGroup = page.getByRole('group', { name: '차트 타입' });
    await expect(typeGroup.getByRole('button', { name: '선 차트' })).toHaveAttribute('aria-pressed', 'true');
    await expect(runButton).toBeEnabled();
  });
});
