import type { Page } from '@playwright/test';

import { createActivityFeedResponse, createActivityItem } from '../factories/dashboard.factory';
import { expect, test } from '../fixtures/auth.fixture';

/**
 * WD-1312: 홈 활동 피드 — 첫 페이지와 다음 페이지 사이에 새 활동이 끼면
 * 서버 오프셋 페이징이 한 칸 밀려 경계 항목이 두 번 오던 문제를 검증한다.
 */

/** id 범위의 활동 항목(제목 `활동 N`)을 만든다 */
function items(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, i) =>
    createActivityItem({ id: from + i, entityId: from + i, title: `활동 ${from + i}` }),
  );
}

/** page=0 응답 — 첫 호출은 옛 목록, 이후(다시 불러오기)는 「새 활동」이 맨 앞에 끼어 총 건수가 1 늘어난다 */
function page0WithNewActivity(callIndex: number, oldTotal: number) {
  return callIndex === 0
    ? createActivityFeedResponse(items(1, 20), { totalCount: oldTotal, hasMore: true })
    : createActivityFeedResponse([createActivityItem({ id: 0, entityId: 0, title: '새 활동' }), ...items(1, 19)], {
        totalCount: oldTotal + 1,
        hasMore: true,
      });
}

/** 활동 피드 API 를 page 파라미터·호출 순번으로 분기해 모킹하고 page 별 요청 수를 돌려준다 */
async function mockActivity(
  page: Page,
  respond: (pageParam: number, callIndex: number) => ReturnType<typeof createActivityFeedResponse> | null,
  delayMs?: (pageParam: number, callIndex: number) => number,
) {
  const calls: number[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/dashboard/activity',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const pageParam = Number(new URL(route.request().url()).searchParams.get('page') ?? '0');
      const callIndex = calls.filter((p) => p === pageParam).length;
      calls.push(pageParam);
      const body = respond(pageParam, callIndex);
      // 응답 지연 — 다시 불러오기가 도는 사이에 다른 요청이 끼는 상황을 만든다
      const wait = delayMs?.(pageParam, callIndex) ?? 0;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      // null 이면 서버 오류(500)로 응답한다
      if (body === null) return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    },
  );
  return calls;
}

/** page 번호의 요청 수 */
function callsOf(calls: number[], pageParam: number) {
  return calls.filter((p) => p === pageParam).length;
}

/** 홈을 열어 첫 페이지가 보이면 활동 피드를 맨 아래로 내려 다음 페이지를 부른다 */
async function openHomeAndScrollFeed(page: Page) {
  await page.goto('/');
  await expect(page.getByText('활동 1', { exact: true })).toBeVisible();
  const feed = page.getByTestId('activity-feed-scroll');
  await feed.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  return feed;
}

test.describe('홈 활동 피드 — 페이지 경계 중복 (WD-1312)', () => {
  test('페이지 사이 새 활동이 끼면 경계 항목이 한 번만 보이고 다시 불러와 총 건수가 맞는다 (WD-1312)', async ({
    authenticatedPage: page,
  }) => {
    const consoleMessages: string[] = [];
    page.on('console', (msg) => consoleMessages.push(msg.text()));

    const calls = await mockActivity(page, (pageParam, callIndex) => {
      if (pageParam === 0) return page0WithNewActivity(callIndex, 25);
      // 첫 호출은 새 활동 때문에 한 칸 밀려 경계(활동 20)가 다시 온다
      return createActivityFeedResponse(items(20, 24), {
        totalCount: 26,
        hasMore: false,
      });
    });

    await openHomeAndScrollFeed(page);

    await expect(page.getByText('새 활동', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('총 26건')).toBeVisible();
    await expect(page.getByText('활동 20', { exact: true })).toHaveCount(1);
    expect(callsOf(calls, 0)).toBeLessThanOrEqual(2);
    expect(consoleMessages.filter((m) => m.includes('same key'))).toHaveLength(0);
  });

  test('다음 페이지가 더 남은 채 드리프트가 나도 바닥의 무한 스크롤이 다시 불러오기를 취소하지 않는다 (WD-1312)', async ({
    authenticatedPage: page,
  }) => {
    // page=1 이 드리프트이면서 hasMore=true — 사용자가 바닥에 있어 다음 페이지 감지가 곧바로 다시 걸리는 상황.
    // 다시 불러오기(page 0·1 재요청)가 끝나기 전에 page=2 를 부르면 refetch 가 취소돼 새 활동이 끝내 보이지 않았다.
    const calls = await mockActivity(page, (pageParam, callIndex) => {
      if (pageParam === 0) return page0WithNewActivity(callIndex, 45);
      if (pageParam === 1) {
        return createActivityFeedResponse(items(20, 39), { totalCount: 46, hasMore: true });
      }
      return createActivityFeedResponse(items(40, 45), { totalCount: 46, hasMore: false });
    }, (pageParam, callIndex) => (pageParam === 0 && callIndex === 1 ? 1500 : 0));

    const feed = await openHomeAndScrollFeed(page);
    await expect(page.getByText('활동 39', { exact: true })).toBeVisible();
    // 바닥에 머문 채 — 다시 불러오기가 끝나야 새 활동이 맨 앞에 보이고 총 건수가 맞는다
    await feed.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByText('새 활동', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('총 46건')).toBeVisible();
    await expect(page.getByText('활동 20', { exact: true })).toHaveCount(1);
    expect(callsOf(calls, 0)).toBe(2);
  });

  // WD-1312 리뷰 후속: 앞쪽에 1건 추가·뒤쪽에 1건 삭제가 함께 일어나면 총 건수는 같은데 오프셋이 밀려 경계가 겹치고
  // 새 항목이 빠진다. 키 겹침도 드리프트로 보아 다시 불러와 빠진 항목(활동 0)을 채워야 한다.
  test('총 건수가 같아도 경계 항목이 겹치면 다시 불러와 빠진 항목까지 한 번씩 보인다 (WD-1312)', async ({
    authenticatedPage: page,
  }) => {
    // 옛 목록 1~25 → 새 목록 0~21·23~25(활동 0 추가, 활동 22 삭제 — 총 25건 그대로)
    const newPage1 = [...items(20, 21), ...items(23, 25)];
    const calls = await mockActivity(page, (pageParam, callIndex) => {
      if (pageParam === 0) {
        return callIndex === 0
          ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true })
          : createActivityFeedResponse(items(0, 19), { totalCount: 25, hasMore: true });
      }
      return createActivityFeedResponse(newPage1, { totalCount: 25, hasMore: false });
    });

    await openHomeAndScrollFeed(page);

    // 겹침(활동 20)을 드리프트로 보고 다시 불러와, 빠졌던 활동 0 이 나타난다
    await expect(page.getByText('활동 0', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('활동 25', { exact: true })).toBeVisible();
    await expect(page.getByText('활동 20', { exact: true })).toHaveCount(1);
    await expect(page.getByText('활동 22', { exact: true })).toHaveCount(0);
    await expect(page.getByText('총 25건')).toBeVisible();
    expect(callsOf(calls, 0)).toBeGreaterThanOrEqual(2);
  });

  // WD-1312 리뷰 후속: 파이프라인 항목은 실행 상태에 따라 eventType 이 바뀐다(RUNNING → COMPLETED). 페이지 사이에 실행이
  // 끝나면 같은 실행이 두 페이지에 다른 eventType 으로 오는데, 이것도 같은 항목의 겹침으로 보아 한 줄만 그리고 다시 불러와야 한다.
  test('페이지 사이에 파이프라인 실행 상태가 바뀌어도 같은 실행은 한 줄만 보이고 다시 불러온다 (WD-1312)', async ({
    authenticatedPage: page,
  }) => {
    const run = (eventType: string, title: string) =>
      createActivityItem({ id: 500, entityType: 'PIPELINE', entityId: 9, eventType, title });
    const calls = await mockActivity(page, (pageParam, callIndex) => {
      if (pageParam === 0) {
        // 첫 호출: 실행 500 이 맨 끝에 「실행 중」. 다시 불러오면 새 활동(활동 0)이 앞에 끼고 실행 500 은 「완료」로 다음 페이지에 있다.
        return callIndex === 0
          ? createActivityFeedResponse([...items(1, 19), run('PIPELINE_RUNNING', '파이프라인 실행 중')], {
              totalCount: 25,
              hasMore: true,
            })
          : createActivityFeedResponse(items(0, 19), { totalCount: 25, hasMore: true });
      }
      return createActivityFeedResponse([run('PIPELINE_COMPLETED', '파이프라인 실행 완료'), ...items(21, 24)], {
        totalCount: 25,
        hasMore: false,
      });
    });

    await openHomeAndScrollFeed(page);

    // 다시 불러와 빠졌던 활동 0 이 나타나고, 실행 500 은 최신 상태(완료) 한 줄만 남는다
    await expect(page.getByText('활동 0', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('파이프라인 실행 완료', { exact: true })).toHaveCount(1);
    await expect(page.getByText('파이프라인 실행 중', { exact: true })).toHaveCount(0);
    expect(callsOf(calls, 0)).toBeGreaterThanOrEqual(2);
  });

  // WD-1312 리뷰 후속: 드리프트 다시 불러오기가 실패한 뒤 사용자가 다음 페이지를 더 불러오면 한 번 더 시도한다.
  test('드리프트 다시 불러오기가 실패해도 다음 페이지를 더 불러오면 다시 시도해 총 건수가 맞는다 (WD-1312)', async ({
    authenticatedPage: page,
  }) => {
    // page=0: 첫 호출 총 40, 두 번째·세 번째(드리프트 다시 불러오기와 TanStack 재시도)는 500, 그 뒤로는 총 41
    // page=1·2: 늘 총 41 — page=1 을 받으면 드리프트가 생긴다
    let failPage0 = true;
    const calls = await mockActivity(page, (pageParam, callIndex) => {
      if (pageParam === 0) {
        if (callIndex === 0) return createActivityFeedResponse(items(1, 20), { totalCount: 40, hasMore: true });
        if (failPage0) return null;
        return createActivityFeedResponse(items(1, 20), { totalCount: 41, hasMore: true });
      }
      if (pageParam === 1) return createActivityFeedResponse(items(21, 40), { totalCount: 41, hasMore: true });
      return createActivityFeedResponse(items(41, 41), { totalCount: 41, hasMore: false });
    });

    const scroll = await openHomeAndScrollFeed(page);
    await expect(page.getByText('활동 40', { exact: true })).toBeVisible({ timeout: 5000 });
    // 드리프트 다시 불러오기가 실패한다(재시도 포함) — 그 뒤 같은 페이지 수에서는 더 시도하지 않는다
    await expect.poll(() => callsOf(calls, 0)).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(2500);
    const failedCount = callsOf(calls, 0);

    // 서버가 회복된 뒤 사용자가 다음 페이지를 더 불러오면 다시 시도해 총 건수가 맞춰진다
    failPage0 = false;
    await scroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByText('활동 41', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect.poll(() => callsOf(calls, 0)).toBeGreaterThan(failedCount);
    await expect(page.getByText('총 41건')).toBeVisible();
  });

  test('드리프트가 계속되거나 다시 불러오기가 실패해도 무한 반복하지 않는다 (WD-1312)', async ({
    authenticatedPage: page,
  }) => {
    // page=1 은 항상 totalCount 가 달라 드리프트가 풀리지 않고, 두 번째 이후 page=0 호출은 500 이다
    const calls = await mockActivity(page, (pageParam, callIndex) => {
      if (pageParam === 0 && callIndex > 0) return null;
      return pageParam === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true })
        : createActivityFeedResponse(items(20, 24), { totalCount: 26, hasMore: false });
    });

    await openHomeAndScrollFeed(page);
    await expect(page.getByText('활동 24', { exact: true })).toBeVisible({ timeout: 5000 });
    // 드리프트 다시 불러오기(실패)가 나갈 때까지 기다린다
    await expect.poll(() => callsOf(calls, 0)).toBeGreaterThanOrEqual(2);

    // 최초 1회 + 드리프트 refetch 1회 + 실패한 refetch 에 대한 TanStack 자체 재시도 1회 = 3회까지.
    // 재시도는 약 1초 뒤에 나가므로 그 지연이 지난 뒤에 센다 — 2회째 직후에 세면 재시도를 「늘어남」으로 잘못 본다.
    await page.waitForTimeout(2500);
    const count = callsOf(calls, 0);
    expect(count).toBeLessThanOrEqual(3);
    // 그 뒤로는 늘어나지 않아야 한다(무한 반복 아님)
    await page.waitForTimeout(1500);
    expect(callsOf(calls, 0)).toBe(count);
  });
});

/** 홈을 열고 활동 피드를 바닥까지 스크롤해 다음 쪽을 부른다 */
async function openHomeAndScrollFeed(page: Page) {
  await page.goto('/');
  await expect(page.getByText('활동 1', { exact: true })).toBeVisible();
  await page.getByTestId('activity-feed-scroll').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
}

test.describe('홈 활동 피드 — 목록 버전 드리프트 (WD-1391)', () => {
  test('총 건수가 같아도 목록 버전이 다르면 다시 불러와 새 활동이 보이고 지운 활동이 사라진다 (WD-1391)', async ({
    authenticatedPage: page,
  }) => {
    // 활동 하나가 생기고 다른 하나가 지워져 총 건수는 25 로 그대로지만 목록은 바뀐 상황
    const calls = await mockActivity(page, (pageParam, callIndex) => {
      if (pageParam === 0) {
        return callIndex === 0
          ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true, listVersion: 'a' })
          : createActivityFeedResponse(
              [createActivityItem({ id: 0, entityId: 0, title: '새 활동' }), ...items(1, 4), ...items(6, 20)],
              { totalCount: 25, hasMore: true, listVersion: 'c' },
            );
      }
      return callIndex === 0
        ? createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: 'b' })
        : createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: 'c' });
    });

    await openHomeAndScrollFeed(page);

    await expect(page.getByText('새 활동', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('활동 5', { exact: true })).toHaveCount(0);
    await expect(page.getByText('활동 25', { exact: true })).toBeVisible();
    expect(calls.filter((p) => p === 0)).toHaveLength(2);
  });

  test('모든 쪽 목록 버전이 같으면 다시 불러오지 않는다 (WD-1391)', async ({
    authenticatedPage: page,
  }) => {
    const calls = await mockActivity(page, (pageParam) =>
      pageParam === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true, listVersion: 'a' })
        : createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: 'a' }),
    );

    await openHomeAndScrollFeed(page);

    await expect(page.getByText('활동 25', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect.poll(() => calls.filter((p) => p === 1).length).toBeGreaterThanOrEqual(1);
    expect(calls.filter((p) => p === 0)).toHaveLength(1);
  });

  test('listVersion 없는 응답(옛 서버)은 총 건수로만 판정한다 (WD-1391)', async ({
    authenticatedPage: page,
  }) => {
    // 팩토리 기본 listVersion 을 undefined 로 덮어써 JSON 에서 빠지게 한다
    const calls = await mockActivity(page, (pageParam) =>
      pageParam === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true, listVersion: undefined })
        : createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: undefined }),
    );

    await openHomeAndScrollFeed(page);

    await expect(page.getByText('활동 25', { exact: true })).toBeVisible({ timeout: 5000 });
    expect(calls.filter((p) => p === 0)).toHaveLength(1);
  });

  test('목록 버전이 계속 어긋나도 다시 불러오기는 한 번만 한다 (WD-1391)', async ({
    authenticatedPage: page,
  }) => {
    // 실행 중→완료처럼 지속되는 변화 — page 0 은 항상 'a', page 1 은 항상 'b'. 오류 응답이 없어 TanStack 재시도도 없다.
    const calls = await mockActivity(page, (pageParam) =>
      pageParam === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true, listVersion: 'a' })
        : createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: 'b' }),
    );

    await openHomeAndScrollFeed(page);

    // 다시 불러오기가 page 1 까지 받을 때까지 요청 수로 기다린다
    await expect.poll(() => calls.filter((p) => p === 1).length).toBe(2);
    await expect(page.getByText('활동 25', { exact: true })).toBeVisible();
    expect(calls.filter((p) => p === 0)).toHaveLength(2);
  });
});
