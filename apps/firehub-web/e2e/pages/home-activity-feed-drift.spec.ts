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

    await page.goto('/');
    await expect(page.getByText('활동 1', { exact: true })).toBeVisible();

    await page.getByTestId('activity-feed-scroll').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    await expect(page.getByText('새 활동', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('총 26건')).toBeVisible();
    await expect(page.getByText('활동 20', { exact: true })).toHaveCount(1);
    expect(calls.filter((p) => p === 0).length).toBeLessThanOrEqual(2);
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

    await page.goto('/');
    await expect(page.getByText('활동 1', { exact: true })).toBeVisible();
    const feed = page.getByTestId('activity-feed-scroll');
    await feed.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByText('활동 39', { exact: true })).toBeVisible();
    // 바닥에 머문 채 — 다시 불러오기가 끝나야 새 활동이 맨 앞에 보이고 총 건수가 맞는다
    await feed.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByText('새 활동', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('총 46건')).toBeVisible();
    await expect(page.getByText('활동 20', { exact: true })).toHaveCount(1);
    expect(calls.filter((p) => p === 0).length).toBe(2);
  });

  test('총 건수가 같아도 경계 항목이 겹치면 한 번만 보인다 (WD-1312)', async ({
    authenticatedPage: page,
  }) => {
    const calls = await mockActivity(page, (pageParam) =>
      pageParam === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true })
        : createActivityFeedResponse(items(20, 24), { totalCount: 25, hasMore: false }),
    );

    await page.goto('/');
    await expect(page.getByText('활동 1', { exact: true })).toBeVisible();
    await page.getByTestId('activity-feed-scroll').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    await expect(page.getByText('활동 24', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('활동 20', { exact: true })).toHaveCount(1);
    await expect(page.getByText('총 25건')).toBeVisible();
    expect(calls.filter((p) => p === 0)).toHaveLength(1);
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

    await page.goto('/');
    await expect(page.getByText('활동 1', { exact: true })).toBeVisible();
    await page.getByTestId('activity-feed-scroll').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByText('활동 24', { exact: true })).toBeVisible({ timeout: 5000 });
    // 드리프트 다시 불러오기(실패)가 나갈 때까지 기다린다
    await expect.poll(() => calls.filter((p) => p === 0).length).toBeGreaterThanOrEqual(2);

    // 최초 1회 + 드리프트 refetch 1회 + 실패한 refetch 에 대한 TanStack 자체 재시도 1회 = 3회까지.
    // 재시도는 약 1초 뒤에 나가므로 그 지연이 지난 뒤에 센다 — 2회째 직후에 세면 재시도를 「늘어남」으로 잘못 본다.
    await page.waitForTimeout(2500);
    const count = calls.filter((p) => p === 0).length;
    expect(count).toBeLessThanOrEqual(3);
    // 그 뒤로는 늘어나지 않아야 한다(무한 반복 아님)
    await page.waitForTimeout(1500);
    expect(calls.filter((p) => p === 0).length).toBe(count);
  });
});
