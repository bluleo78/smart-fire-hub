import type { Page, Request, Route } from '@playwright/test';

import { createChart, createQueryResult } from '../../factories/analytics.factory';
import { setupChartBuilderMocks, setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitTwoFrames } from '../../fixtures/frames';

/**
 * 차트 빌더 — 늦게 온 쿼리 실행 응답 회귀 테스트 (WD-1239)
 *
 * 실행 중 쿼리를 바꾸거나 다른 차트로 옮겨도, 먼저 보낸 실행의 응답이 나중에 도착해
 * 바뀐 쿼리의 결과 영역·차트 타입·설정을 덮거나 오류 안내를 띄우면 안 된다.
 * 최신 실행이 도는 동안 버튼이 잠기고, 쿼리를 바꾸거나 다른 차트로 옮기거나 화면을 떠나면 대체된 실행 요청은
 * 취소된다(WD-1244) — 그래서 브라우저에서 같은 쿼리 요청이 겹쳐 쌓이지 않는다(서버는 끊긴 요청의 SQL 을
 * 문장 제한 시간 30초 안에 마친다 — 서버 취소는 범위 밖).
 * 응답 순번(seq) 검사는 취소가 닿지 않는 경우(응답이 이미 도착한 뒤 취소)의 두 번째 방어선이다 — 맨 아래 describe 가
 * 취소를 끈 채로 따로 지킨다.
 */

/** 쿼리 실행 요청을 붙잡았다가 원하는 때 풀 수 있게 하는 핸들 */
interface HeldExecute {
  /** 요청이 도착할 때까지 기다린다 */
  arrived: Promise<void>;
  /** 붙잡은 요청에 응답한다 */
  release: () => Promise<void>;
  /**
   * 붙잡은 요청이 모두 끝날(응답 본문 수신 완료 또는 앱의 취소) 때까지 기다린다(WD-1244).
   * 끝남 감시는 요청이 도착한 순간 걸어 두므로, 취소 이벤트가 이 함수를 부르기 전에 왔어도 놓치지 않는다.
   */
  settled: () => Promise<void>;
}

/**
 * route.fulfill 이 던진 오류가 「요청이 이미 취소돼 응답할 곳이 없음」 류인지 가린다(WD-1245 정리).
 * 이미 처리된 route·닫힌 대상·중단된 요청만 해당하고, 나머지는 진짜 오류이므로 삼키지 않는다.
 */
function isAlreadyCancelledError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Route is already handled|Target page, context or browser has been closed|net::ERR_ABORTED/.test(
    message,
  );
}

/** queries/<id>/execute 요청을 붙잡았다가, release 때 주어진 상태·본문으로 응답한다 */
async function holdExecute(page: Page, queryId: number, status: number, body: unknown): Promise<HeldExecute> {
  const pending: Route[] = [];
  // 붙잡은 요청마다 「끝남」 약속 — 요청 객체로 찾아 requestfinished/requestfailed 때 푼다(WD-1244)
  const ends: Promise<void>[] = [];
  const resolvers = new Map<Request, () => void>();
  const onEnd = (request: Request) => resolvers.get(request)?.();
  page.on('requestfinished', onEnd);
  page.on('requestfailed', onEnd);
  let released = false;
  let resolveArrived: () => void = () => {};
  const arrived = new Promise<void>((resolve) => {
    resolveArrived = resolve;
  });
  // 앱이 이미 취소한 요청의 route 에 응답하면 fulfill 이 던진다(WD-1244) — 취소된 요청은 응답할 곳이 없으니
  // 그런 오류만 무시하고, 그 밖의 오류(잘못된 본문·페이지 오류 등)는 시험이 알 수 있게 다시 던진다(WD-1245 정리)
  const fulfillWith = (route: Route) =>
    route
      .fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
      .catch((error: unknown) => {
        if (!isAlreadyCancelledError(error)) throw error;
      });
  await page.route(
    (url) => url.pathname === `/api/v1/analytics/queries/${queryId}/execute`,
    (route) => {
      // 풀린 뒤에 오는 재요청(재시도 등)은 붙잡지 않고 바로 응답한다
      if (released) return fulfillWith(route);
      pending.push(route);
      ends.push(new Promise<void>((resolve) => resolvers.set(route.request(), resolve)));
      resolveArrived();
    },
  );
  return {
    arrived,
    settled: async () => {
      await Promise.all(ends);
    },
    release: async () => {
      released = true;
      await Promise.all(pending.map(fulfillWith));
    },
  };
}

/**
 * queries/<id>/execute 요청 중 앱이 취소한 개수를 세는 감시자를 건다(WD-1244).
 * 앱의 취소는 브라우저가 요청을 중단해 errorText 가 net::ERR_ABORTED 인 requestfailed 로 나타난다 — 그것만 센다.
 * 다른 이유의 실패(연결 오류 등)를 취소로 잘못 세지 않으려는 것이다(WD-1245 정리).
 * count() 는 지금까지 센 수를, stop() 은 리스너 해제(page.off)이며 각 테스트 끝에서 부른다.
 */
function watchAborted(page: Page, queryId: number): { count: () => number; stop: () => void } {
  let count = 0;
  const onFailed = (request: Request) => {
    if (new URL(request.url()).pathname !== `/api/v1/analytics/queries/${queryId}/execute`) return;
    if (request.failure()?.errorText === 'net::ERR_ABORTED') count += 1;
  };
  page.on('requestfailed', onFailed);
  return { count: () => count, stop: () => page.off('requestfailed', onFailed) };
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
 * 붙잡은 실행을 풀고, 붙잡은 요청이 모두 끝나(응답 본문 수신 또는 앱의 취소) 앱이 처리할 때까지 기다린다(WD-1243·WD-1244).
 * 끝남 감시는 holdExecute 가 요청 도착 때 걸어 두므로 취소 이벤트를 놓쳐 무한 대기하지 않는다.
 * 그 뒤 응답 처리 중 띄운 토스트가 그려질 두 프레임을 더 기다린다(토스트 저장소 → 렌더가 한 틱 늦다).
 */
async function releaseAndSettle(page: Page, held: HeldExecute): Promise<void> {
  await held.release();
  await held.settled();
  await waitTwoFrames(page);
}

/** 쿼리 선택기에서 이름으로 저장 쿼리를 고른다 */
async function pickQuery(page: Page, name: string) {
  await page.getByRole('combobox').click();
  await page.getByRole('option', { name }).click();
}

// 실행 중 대체되는 기존 테스트가 실제 서버로 취소를 보내 소음을 내지 않도록 기본 취소 응답을 둔다(WD-1245).
// 각 테스트가 나중에 건 취소 라우트가 이 기본값보다 먼저 받는다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await page.route(
    (url) => isCancelUrl(url),
    (route) => route.fulfill({ status: 204 }),
  );
});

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
    await releaseAndSettle(page, held1);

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
    await releaseAndSettle(page, held1);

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
    await releaseAndSettle(page, held1);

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
    await releaseAndSettle(page, held1);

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
    await releaseAndSettle(page, held2);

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
    await releaseAndSettle(page, held1);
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
    await releaseAndSettle(page, held1);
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

    await releaseAndSettle(page, held1);

    const typeGroup = page.getByRole('group', { name: '차트 타입' });
    await expect(typeGroup.getByRole('button', { name: '선 차트' })).toHaveAttribute('aria-pressed', 'true');
    await expect(runButton).toBeEnabled();
  });
});

test.describe('차트 빌더 — 대체된 실행 요청은 취소된다 (WD-1244)', () => {
  test('실행 중 쿼리를 바꾸면 앞 실행 요청이 취소되고 오류 안내가 없다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    const aborted1 = watchAborted(page, 1);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    const sawToast = await watchToast(page);
    await pickQuery(page, '저장 쿼리 2');
    await expect.poll(aborted1.count).toBe(1);
    await waitTwoFrames(page);
    expect(await sawToast(), '취소된 요청 때문에 안내 토스트가 떴다').toBe(false);
    await expect(page.getByText('쿼리 실행에 실패했습니다')).toHaveCount(0);
    aborted1.stop();
  });

  test('쿼리를 바꿨다 되돌려 다시 실행하면 앞 요청은 취소되고 새 요청 하나만 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    let query1Requests = 0;
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/v1/analytics/queries/1/execute') query1Requests += 1;
    });
    const aborted1 = watchAborted(page, 1);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    const runButton = page.getByRole('button', { name: '쿼리 실행' });
    await runButton.click();
    await held1.arrived;

    await pickQuery(page, '저장 쿼리 2');
    await pickQuery(page, '저장 쿼리 1');
    await runButton.click();
    await expect.poll(() => query1Requests).toBe(2);
    await expect.poll(aborted1.count).toBe(1);

    // 남은 두 번째 요청에 응답하면 결과가 반영된다
    await held1.release();
    await expect(page.getByText('2행 로드됨')).toBeVisible();
    await expect(page.getByText('old_label').first()).toBeVisible();
    expect(aborted1.count()).toBe(1);
    aborted1.stop();
  });

  test('실행 중 다른 차트로 옮기면 실행 요청이 취소된다', async ({ authenticatedPage: page }) => {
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
    const aborted1 = watchAborted(page, 1);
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
    await expect.poll(aborted1.count).toBe(1);
    await expect(page.getByText('쿼리 실행에 실패했습니다')).toHaveCount(0);
    aborted1.stop();
  });

  test('실행 중 목록으로 나가면(언마운트) 실행 요청이 취소되고 오류 안내가 없다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    const aborted1 = watchAborted(page, 1);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    const sawToast = await watchToast(page);
    await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
    // 쿼리를 골라 미저장 변경이 있으면 이탈 확인 창이 뜬다 — 이탈을 눌러 목록으로 나간다
    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();
    await expect(page).toHaveURL(/\/analytics\/charts$/);
    await expect.poll(aborted1.count).toBe(1);
    await waitTwoFrames(page);
    expect(await sawToast(), '언마운트로 취소된 요청 때문에 안내 토스트가 떴다').toBe(false);
    await expect(page.getByText('쿼리 실행에 실패했습니다')).toHaveCount(0);
    aborted1.stop();
  });
});

/** 저장 쿼리 실행 취소 URL 인지(runs/<키>/cancel) */
function isCancelUrl(url: URL): boolean {
  return /^\/api\/v1\/analytics\/queries\/runs\/[^/]+\/cancel$/.test(url.pathname);
}

/** 취소 URL 에서 실행 키를 꺼낸다 */
function cancelKeyOf(request: Request): string {
  return new URL(request.url()).pathname.split('/').slice(-2, -1)[0];
}

test.describe('차트 빌더 — 버린 실행은 서버에서도 취소된다 (WD-1245)', () => {
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  test('실행 중 쿼리를 바꾸면 같은 실행 키로 취소 요청이 가고, 새 실행은 취소 응답 뒤에 간다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    // 쿼리 1 실행 요청 헤더의 실행 키를 기록한다
    const run1Keys: (string | undefined)[] = [];
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/v1/analytics/queries/1/execute') {
        run1Keys.push(request.headers()['x-query-run-key']);
      }
    });
    // 취소는 300ms 뒤에야 204 로 응답한다 — 서버가 허가를 돌려줄 때까지 걸리는 시간을 흉내 낸다
    const cancelKeys: string[] = [];
    let cancelRespondedAt = 0;
    await page.route(
      (url) => isCancelUrl(url),
      async (route) => {
        cancelKeys.push(cancelKeyOf(route.request()));
        await new Promise((resolve) => setTimeout(resolve, 300));
        cancelRespondedAt = Date.now();
        await route.fulfill({ status: 204 });
      },
    );
    let run2Key: string | undefined;
    let run2At = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/2/execute',
      (route) => {
        run2Key = route.request().headers()['x-query-run-key'];
        run2At = Date.now();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(NEW_RESULT) });
      },
    );
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;
    expect(run1Keys[0]).toMatch(UUID_V4);

    await pickQuery(page, '저장 쿼리 2');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('new_label').first()).toBeVisible();

    // 취소는 첫 실행과 같은 키로 한 번 가고, 새 실행은 그 응답 뒤에 갔으며 새 키를 쓴다
    expect(cancelKeys).toEqual([run1Keys[0]]);
    expect(cancelRespondedAt).toBeGreaterThan(0);
    expect(run2At).toBeGreaterThanOrEqual(cancelRespondedAt);
    expect(run2Key).toMatch(UUID_V4);
    expect(run2Key).not.toBe(run1Keys[0]);
  });

  test('실행 중 다른 차트로 옮겨도 취소 요청이 간다', async ({ authenticatedPage: page }) => {
    await setupChartBuilderMocks(page, 7);
    const chart7 = createChart({ id: 7, name: '기존 차트 7', chartType: 'LINE', config: { xAxis: 'name', yAxis: ['value'] } });
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/charts/7',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(chart7) }),
    );
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    const cancels: string[] = [];
    await page.route(
      (url) => isCancelUrl(url),
      (route) => {
        cancels.push(cancelKeyOf(route.request()));
        return route.fulfill({ status: 204 });
      },
    );
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    const execRequest = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/v1/analytics/queries/1/execute');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    const key = (await execRequest).headers()['x-query-run-key'];
    await held1.arrived;
    expect(key).toMatch(UUID_V4);

    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/7');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();
    await expect(page.getByText('기존 차트 7').first()).toBeVisible();
    await expect.poll(() => cancels).toEqual([key]);
  });

  test('실행 중 목록으로 나가도 취소 요청이 간다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    const cancels: string[] = [];
    await page.route(
      (url) => isCancelUrl(url),
      (route) => {
        cancels.push(cancelKeyOf(route.request()));
        return route.fulfill({ status: 204 });
      },
    );
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    const execRequest = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/v1/analytics/queries/1/execute');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    const key = (await execRequest).headers()['x-query-run-key'];
    await held1.arrived;
    expect(key).toMatch(UUID_V4);

    await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();
    await expect(page).toHaveURL(/\/analytics\/charts$/);
    await expect.poll(() => cancels).toEqual([key]);
  });

  test('취소 요청이 500 이어도 다음 실행은 진행된다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    let cancelRequests = 0;
    await page.route(
      (url) => isCancelUrl(url),
      (route) => {
        cancelRequests += 1;
        return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/2/execute',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(NEW_RESULT) }),
    );
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    const sawToast = await watchToast(page, '쿼리 실행에 실패');
    await pickQuery(page, '저장 쿼리 2');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('new_label').first()).toBeVisible();
    expect(cancelRequests).toBe(1);
    expect(await sawToast(), '취소 실패가 오류 안내로 새어 나왔다').toBe(false);
  });

  test('취소 응답이 오지 않아도 6초 뒤에는 다음 실행 요청이 간다', async ({ authenticatedPage: page }) => {
    // 취소를 기다리는 시간은 6초가 상한이다 — 서버가 더뎌도 화면의 실행이 영영 멎지 않아야 한다
    test.setTimeout(40_000);
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    // 취소 요청은 받기만 하고 끝내 응답하지 않는다
    let cancelAt = 0;
    await page.route(
      (url) => isCancelUrl(url),
      () => {
        cancelAt = Date.now();
      },
    );
    let run2At = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/2/execute',
      (route) => {
        run2At = Date.now();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(NEW_RESULT) });
      },
    );
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    await pickQuery(page, '저장 쿼리 2');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('new_label').first()).toBeVisible({ timeout: 20_000 });

    // 취소 응답이 없었는데도 새 실행이 갔고, 그것은 취소 요청에서 약 6초가 지난 뒤다(너무 일찍도 너무 늦게도 아님)
    expect(cancelAt).toBeGreaterThan(0);
    expect(run2At - cancelAt).toBeGreaterThanOrEqual(5500);
    expect(run2At - cancelAt).toBeLessThan(15_000);
  });

  test('취소 대기 중 대체된 실행은 보내지 않았으므로 취소하지 않고, 마지막 실행 요청은 앞 취소 응답 뒤에 간다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    const run1Keys: (string | undefined)[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/v1/analytics/queries/1/execute') {
        run1Keys.push(request.headers()['x-query-run-key']);
      }
    });
    // 취소는 2초 뒤에 응답한다 — 그동안 사용자가 쿼리 B 로 바꿔 실행했다가(취소 대기 중) 곧바로 쿼리 C 로 바꿔 실행한다
    const cancelKeys: string[] = [];
    let cancelRespondedAt = 0;
    await page.route(
      (url) => isCancelUrl(url),
      async (route) => {
        cancelKeys.push(cancelKeyOf(route.request()));
        await new Promise((resolve) => setTimeout(resolve, 2000));
        cancelRespondedAt = Date.now();
        await route.fulfill({ status: 204 });
      },
    );
    let query2Requests = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/2/execute',
      (route) => {
        query2Requests += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(OLD_RESULT) });
      },
    );
    let run3At = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/queries/3/execute',
      (route) => {
        run3At = Date.now();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(NEW_RESULT) });
      },
    );
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    // 쿼리 B(2) 실행 — A 의 취소 응답을 기다리는 중이라 아직 요청을 보내지 않는다. 바로 쿼리 C(3) 로 바꿔 실행한다
    await pickQuery(page, '저장 쿼리 2');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await pickQuery(page, '저장 쿼리 3');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('new_label').first()).toBeVisible({ timeout: 15_000 });

    // 보낸 적 없는 B 의 키로는 취소 요청이 없고(A 의 키 하나뿐), B 의 실행 요청도 없다
    expect(cancelKeys).toEqual([run1Keys[0]]);
    expect(query2Requests).toBe(0);
    // C 의 실행 요청은 A 의 취소 응답 뒤에 갔다
    expect(cancelRespondedAt).toBeGreaterThan(0);
    expect(run3At).toBeGreaterThanOrEqual(cancelRespondedAt);
  });
});

/**
 * 저장 쿼리 실행(queries/<id>/execute) 요청의 취소 신호만 앱의 abort() 에도 발동하지 않게 하는 init 스크립트를 건다(WD-1245 정리).
 * 응답이 이미 도착한 뒤에야 취소되는 경우를 흉내 내, 늦은 응답이 앱의 mutateAsync 까지 닿게 하고 순번(seq) 검사만으로
 * 버려지는지 보려는 것이다. 페이지 전체의 AbortController.abort 를 끄면 다른 요청의 취소까지 죽으므로, axios 의 xhr 어댑터가
 * open → (signal 에 abort 리스너 등록) → send 순으로 부르는 점을 이용해 실행 요청을 여는 사이 리스너가 달린 signal 을 기억해 두고,
 * 그 signal 의 컨트롤러가 abort() 를 불러도 무시한다(신호가 서지 않아야 axios 가 응답 뒤에 취소 오류로 바꾸지도 않는다).
 */
async function ignoreExecuteAbort(page: Page) {
  await page.addInitScript(() => {
    const execUrl = /\/analytics\/queries\/\d+\/execute$/;
    const ignored = new WeakSet<AbortSignal>();
    let opening = false;
    const xhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      opening = execUrl.test(new URL(String(url), location.href).pathname);
      return (xhrOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof XMLHttpRequest.prototype.open;
    const xhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
      // send 가 던지거나 건너뛰어져도 플래그가 남지 않게 finally 로 확실히 내린다
      try {
        return xhrSend.call(this, body);
      } finally {
        opening = false;
      }
    };
    const addListener = AbortSignal.prototype.addEventListener;
    AbortSignal.prototype.addEventListener = function (
      this: AbortSignal,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (opening && type === 'abort') ignored.add(this);
      return addListener.call(this, type, listener, options);
    } as typeof AbortSignal.prototype.addEventListener;
    const abort = AbortController.prototype.abort;
    AbortController.prototype.abort = function (this: AbortController, reason?: unknown) {
      if (ignored.has(this.signal)) return;
      return abort.call(this, reason);
    };
  });
}

test.describe('차트 빌더 — 취소가 닿지 않아도 늦은 응답은 버린다 (WD-1239 순번 방어선, WD-1244)', () => {
  test('취소가 먹지 않는 상황에서 실행 중 쿼리를 바꾸면, 늦게 도착한 앞 응답이 결과·토스트를 채우지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await ignoreExecuteAbort(page);
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 200, OLD_RESULT);
    const aborted1 = watchAborted(page, 1);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    await pickQuery(page, '저장 쿼리 2');
    const sawToast = await watchToast(page);
    await releaseAndSettle(page, held1);

    // 요청은 취소되지 않고 응답까지 도착했지만(취소 0), 화면에는 반영되지 않는다
    expect(aborted1.count()).toBe(0);
    await expect(page.getByText('old_label')).toHaveCount(0);
    expect(await sawToast(), '늦게 도착한 앞 응답으로 안내 토스트가 떴다').toBe(false);
    aborted1.stop();
  });

  test('취소가 먹지 않는 상황에서 늦게 도착한 앞 응답이 오류(500)여도 오류 안내를 띄우지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await ignoreExecuteAbort(page);
    await setupNewChartBuilderMocks(page);
    const held1 = await holdExecute(page, 1, 500, {});
    const aborted1 = watchAborted(page, 1);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    await pickQuery(page, '저장 쿼리 2');
    const sawToast = await watchToast(page);
    await releaseAndSettle(page, held1);

    // 요청은 끊기지 않고 오류 응답까지 도착했지만(취소 0), 오류 안내는 순번 검사로 버려진다
    expect(aborted1.count()).toBe(0);
    expect(await sawToast(), '늦게 도착한 오류 응답으로 안내 토스트가 떴다').toBe(false);
    await expect(page.getByText('쿼리 실행에 실패했습니다')).toHaveCount(0);
    aborted1.stop();
  });

  test('취소가 먹지 않는 상황에서 실행 중 다른 차트로 옮겨도, 늦게 도착한 앞 응답이 그 차트를 바꾸지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await ignoreExecuteAbort(page);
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
    const aborted1 = watchAborted(page, 1);
    await page.goto('/analytics/charts/new');

    await pickQuery(page, '저장 쿼리 1');
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await held1.arrived;

    await page.evaluate(() => {
      history.pushState({}, '', '/analytics/charts/7');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();
    const typeGroup = page.getByRole('group', { name: '차트 타입' });
    await expect(typeGroup.getByRole('button', { name: '선 차트' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('기존 차트 7').first()).toBeVisible();

    const sawLoaded = await watchToast(page, '로드됨');
    await releaseAndSettle(page, held1);

    // 요청은 끊기지 않고 응답까지 도착했지만(취소 0), 성공 토스트도 옛 결과도 없고 차트 7 의 타입이 그대로다
    expect(aborted1.count()).toBe(0);
    expect(await sawLoaded(), '늦게 도착한 응답으로 성공 토스트가 떴다').toBe(false);
    await expect(page.getByText('old_label')).toHaveCount(0);
    await expect(typeGroup.getByRole('button', { name: '선 차트' })).toHaveAttribute('aria-pressed', 'true');
    aborted1.stop();
  });
});
