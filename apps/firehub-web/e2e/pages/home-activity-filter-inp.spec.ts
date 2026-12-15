import type { Locator, Page } from '@playwright/test';

import type { ActivityFeedResponse, ActivityItem } from '../../src/types/dashboard';
import { createActivityFeedResponse, createActivityItem } from '../factories/dashboard.factory';
import { expect, test } from '../fixtures/auth.fixture';
import { waitTwoFrames } from '../fixtures/frames';

/**
 * WD-1392: 홈 활동 피드 필터 — 브라우저가 있어야 재는 것만 남긴 E2E.
 * 홈 전체 재렌더 없음·Skeleton 없이 이전 행 유지·행 재렌더 횟수·다음 쪽 실패 안내·상대 시간 갱신 등 화면 로직은
 * vitest(src/pages/HomePage.test.tsx 의 「활동 피드 필터는 홈 전체를 다시 렌더하지 않는다」, src/pages/home/ActivityFeedCard.test.tsx 의
 * 「필터 전환 중 이전 행 유지·렌더 횟수」)로 옮겼다(WD-1440). 여기에는 실제 스크롤 위치(@layout)·휠(@input)·오프라인 전환과
 * 렌더 직후 한 틱의 화면(@platform)처럼 happy-dom 이 못 재는 것이 남는다.
 */

/** 모킹이 기록하는 활동 피드 요청 한 건 */
interface ActivityQuery {
  type: string | null;
  severity: string | null;
  page: number;
  /** 0 부터 센 요청 순번 */
  call: number;
}

/**
 * 활동 피드 API 를 조건(type·severity·page)별로 응답하게 모킹한다.
 * respond 가 null 을 주면 500, delayMs 가 있으면 그만큼 늦춰 응답한다. 요청 기록 배열(살아있는 참조)을 돌려준다.
 */
async function mockActivityByFilter(
  page: Page,
  respond: (q: ActivityQuery) => ActivityFeedResponse | null,
  delayMs?: (q: ActivityQuery) => number,
  /** 돌려준 Promise 가 풀릴 때까지 응답을 붙잡는다 (고정 지연 대신 테스트가 직접 풀어 주는 게이트) */
  gateFor?: (q: ActivityQuery) => Promise<void> | undefined,
): Promise<ActivityQuery[]> {
  const requests: ActivityQuery[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/dashboard/activity',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      const q: ActivityQuery = {
        type: params.get('type'),
        severity: params.get('severity'),
        page: Number(params.get('page') ?? 0),
        call: requests.length,
      };
      requests.push(q);
      const wait = delayMs?.(q) ?? 0;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      await gateFor?.(q);
      const body = respond(q);
      if (!body) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"fail"}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );
  return requests;
}

/** 두 조건에 공통으로 들어가는 항목(같은 키 DATASET-7) */
const commonItem = () => createActivityItem({ id: 7, entityId: 7, entityType: 'DATASET', title: '공통 활동' });

/** 로케이터 중앙으로 마우스를 옮겨 휠을 굴린다 — 실제 사용자의 휠 스크롤(포인터 위치 기준) 재현 */
async function wheelOver(page: Page, locator: Locator, dy: number) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('휠을 굴릴 영역의 위치를 얻지 못했다');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, dy);
}

/** 제목이 `${prefix} ${n}` 이고 id 가 base+n 인 항목 n 개 */
function itemsOf(prefix: string, base: number, count: number): ActivityItem[] {
  return Array.from({ length: count }, (_, i) =>
    createActivityItem({ id: base + i + 1, entityId: base + i + 1, title: `${prefix} ${i + 1}` }),
  );
}

/** 기본 응답: 전체=공통+전체 활동 1, 데이터셋=공통+데이터셋 활동 1 */
function defaultRespond(q: ActivityQuery): ActivityFeedResponse {
  if (q.type === 'DATASET') return createActivityFeedResponse([commonItem(), ...itemsOf('데이터셋 활동', 200, 1)]);
  return createActivityFeedResponse([commonItem(), ...itemsOf('전체 활동', 100, 1)]);
}

/** 전체=3페이지(20건씩, 마지막 페이지에서 끝), 데이터셋=1페이지 응답. 제목은 `${접두} ${순번}` */
function multiPageRespond(q: ActivityQuery): ActivityFeedResponse {
  const isDataset = q.type === 'DATASET';
  const prefix = isDataset ? '데이터셋 활동' : '전체 활동';
  const base = (isDataset ? 5000 : 1000) + q.page * 20;
  const items = Array.from({ length: 20 }, (_, i) =>
    createActivityItem({ id: base + i + 1, entityId: base + i + 1, title: `${prefix} ${q.page * 20 + i + 1}` }),
  );
  return createActivityFeedResponse(items, {
    hasMore: isDataset ? false : q.page < 2,
    totalCount: isDataset ? 20 : 60,
  });
}

/** 홈에 들어가 「전체」 첫 행이 보일 때까지 기다린다 */
async function openHomeWith(page: Page, firstRow = '전체 활동 1') {
  await page.goto('/');
  await expect(page.getByText(firstRow, { exact: true })).toBeVisible();
}

/** 「전체」에서 3페이지(60행)를 끝까지 스크롤해 불러온다 */
async function loadThreePages(page: Page, requests: ActivityQuery[]) {
  await openHomeWith(page);
  const feedScroll = page.getByTestId('activity-feed-scroll');
  const scrollToBottom = () => feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await scrollToBottom();
  await expect.poll(() => requests.filter((r) => r.type === null && r.page === 1).length).toBe(1);
  await expect(page.getByText('전체 활동 40', { exact: true })).toBeAttached();
  await scrollToBottom();
  await expect.poll(() => requests.filter((r) => r.type === null && r.page === 2).length).toBe(1);
  await expect(page.getByText('전체 활동 60', { exact: true })).toBeAttached();
  await expect(page.getByText('더 이상 항목이 없습니다.')).toBeVisible();
}

test.describe('홈 활동 피드 — 스크롤 위치 (WD-1392)', () => {
  // vitest 는 「맨 위로 되돌림」을 sentinel 이 시야 밖이라고 흉내 낸다 — 실제 scrollTop 은 여기서 잰다
  test('끝까지 내려 둔 목록은 필터를 바꾸면 맨 위로 되돌아가 새 조건 행이 맨 위에서 열린다 (WD-1392)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await mockActivityByFilter(page, multiPageRespond, (q) => (q.type === 'DATASET' ? 800 : 0));
    await openHomeWith(page);
    const feedScroll = page.getByTestId('activity-feed-scroll');
    await feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect.poll(() => feedScroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    await page.getByRole('button', { name: '데이터셋', exact: true }).click();
    expect(await feedScroll.evaluate((el) => el.scrollTop)).toBe(0); // 클릭 즉시 맨 위로
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
    await expect(feedScroll).not.toHaveAttribute('aria-busy', 'true');
    expect(await feedScroll.evaluate((el) => el.scrollTop)).toBe(0);
  });
});

test.describe('홈 활동 피드 — 오프라인에서 필터 전환 (WD-1392)', () => {
  // 구분: 오프라인에서 필터를 바꾸면 쿼리가 paused + placeholder 라 안내 없이 흐린 이전 행이 영원히 남았다(회귀 방지)
  test('오프라인에서 필터를 바꾸면 흐린 이전 행 대신 연결 대기 안내가 보이고, 연결되면 새 조건 행이 나온다 (WD-1392)', { tag: '@platform' }, async ({
    authenticatedPage: page,
    context,
  }) => {
    await mockActivityByFilter(page, defaultRespond);
    await openHomeWith(page);
    const feedScroll = page.getByTestId('activity-feed-scroll');
    const offlineText = '인터넷 연결이 없어 활동 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.';

    await context.setOffline(true);
    await page.getByRole('button', { name: '데이터셋', exact: true }).click();

    await expect(page.getByRole('status').filter({ hasText: offlineText })).toBeVisible();
    // 낡은 행을 흐리게 남기지 않는다 — 안내가 그 자리를 대신한다
    await expect(feedScroll).toHaveCount(0);
    await expect(page.getByText('전체 활동 1', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '데이터셋', exact: true })).toHaveAttribute('aria-pressed', 'true');

    await context.setOffline(false);
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
    await expect(page.getByText(offlineText)).toHaveCount(0);
    await expect(feedScroll).not.toHaveAttribute('aria-busy', 'true');
  });
});

test.describe('홈 활동 피드 — 여러 페이지를 불러온 뒤 필터 클릭 (WD-1392)', () => {
  // 구분: 칩과 목록이 한 commit 에 같이 바뀌면 캐시된 3페이지로 돌아갈 때 클릭 commit 이 60행을 새로 그린다.
  // 클릭 직후 마이크로태스크 두 번 뒤(동기 commit 은 끝났고 deferred 렌더는 아직 안 도는 시점)의 화면은 act 로 감싸는 vitest 가 볼 수 없다.
  test('캐시된 3페이지 「전체」로 돌아가면 칩(aria-pressed)이 먼저 반영되고 목록은 이전 조건 행을 흐리게 둔 채 뒤따른다 (WD-1392)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    const requests = await mockActivityByFilter(page, multiPageRespond);
    await loadThreePages(page, requests);
    const feedScroll = page.getByTestId('activity-feed-scroll');
    const dataset = page.getByRole('button', { name: '데이터셋', exact: true });
    const all = page.getByRole('group', { name: '유형' }).getByRole('button', { name: '전체', exact: true });

    await dataset.click();
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
    await expect(feedScroll).not.toHaveAttribute('aria-busy', 'true');

    // 클릭 직후 마이크로태스크 한 번 뒤(동기 commit 은 끝났고 deferred 렌더는 아직 안 도는 시점)의 화면을 읽는다
    const snap = await all.evaluate(async (el) => {
      (el as HTMLElement).click();
      await Promise.resolve();
      await Promise.resolve();
      const scroll = document.querySelector('[data-testid="activity-feed-scroll"]');
      const text = document.body.textContent ?? '';
      return {
        pressed: el.getAttribute('aria-pressed'),
        oldRows: text.includes('데이터셋 활동 1'),
        newRows: text.includes('전체 활동 1'),
        busy: scroll?.getAttribute('aria-busy') ?? null,
        total: /총 \d+건/.test(text),
      };
    });
    expect(snap.pressed).toBe('true'); // 칩은 즉시
    expect(snap.oldRows).toBe(true); // 목록은 아직 이전 조건
    expect(snap.newRows).toBe(false);
    expect(snap.busy).toBe('true'); // 이전 조건 행임을 알린다
    expect(snap.total).toBe(false); // 이전 조건의 총 건수를 새 조건 것처럼 보이지 않는다

    // 뒤따라 새 조건(캐시된 3페이지)이 반영되고 깨끗한 상태로 돌아온다
    await expect(page.getByText('전체 활동 60', { exact: true })).toBeAttached();
    await expect(feedScroll).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByText('총 60건', { exact: true })).toBeVisible();
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toHaveCount(0);
  });
});

test.describe('홈 활동 피드 — 흐린 이전 목록의 휠 스크롤·오프라인 이어받기 (WD-1392)', () => {
  // 구분: 흐린 목록에 pointer-events-none 이 걸려 있으면 휠이 목록 아래 요소로 가 스크롤이 멈춘다
  test('새 조건을 불러오는 동안 흐린 이전 목록도 휠로 스크롤된다 (WD-1392)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 새 조건(데이터셋) 응답을 테스트가 풀어 줄 때까지 붙잡아 「불러오는 중」 상태를 유지한다
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const requests = await mockActivityByFilter(page, multiPageRespond, undefined, (q) => (q.type === 'DATASET' ? gate : undefined));
    await loadThreePages(page, requests);
    const feedScroll = page.getByTestId('activity-feed-scroll');

    await page.getByRole('button', { name: '데이터셋', exact: true }).click();
    await expect(feedScroll).toHaveAttribute('aria-busy', 'true');
    expect(await feedScroll.evaluate((el) => el.scrollTop)).toBe(0); // 필터 변경은 맨 위로 되돌린다

    await wheelOver(page, feedScroll, 300);
    await expect.poll(() => feedScroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(feedScroll).toHaveAttribute('aria-busy', 'true'); // 아직 새 조건 응답 전이다
    release(); // 대기 중인 응답을 풀어 테스트 종료 전에 요청이 남지 않게 한다
  });

  // 구분: 흐린 이전 목록을 휠로 내린 채 새 조건 응답이 오면, applyFilter 의 맨 위 되돌림이 무효가 돼 새 행이 중간부터 열린다
  test('새 조건 응답 전에 흐린 목록을 내려도 새 행은 맨 위에서 열리고 page=1 을 부르지 않는다 (WD-1392)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 데이터셋 page=0 응답을 테스트가 풀어 줄 때까지 붙잡는다 (hasMore=true 라 응답 뒤 page=1 오호출 가드가 의미를 가진다)
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const requests = await mockActivityByFilter(
      page,
      (q) =>
        q.type === 'DATASET'
          ? createActivityFeedResponse(itemsOf('데이터셋 활동', 2000, 20), { hasMore: true, totalCount: 40 })
          : multiPageRespond(q),
      undefined,
      (q) => (q.type === 'DATASET' && q.page === 0 ? gate : undefined),
    );
    await openHomeWith(page);
    const feedScroll = page.getByTestId('activity-feed-scroll');

    await page.getByRole('button', { name: '데이터셋', exact: true }).click();
    await expect(feedScroll).toHaveAttribute('aria-busy', 'true');
    await wheelOver(page, feedScroll, 400);
    await expect.poll(() => feedScroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    release(); // 흐린 목록을 내린 뒤에 새 조건 응답을 도착시킨다

    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
    await expect(feedScroll).not.toHaveAttribute('aria-busy', 'true');
    expect(await feedScroll.evaluate((el) => el.scrollTop)).toBe(0);
    await waitTwoFrames(page);
    expect(requests.some((r) => r.type === 'DATASET' && r.page === 1)).toBe(false);
  });

  // 구분: 오프라인에서 「다시 시도」를 누르면 버튼이 설명 없이 잠긴 채 남는다
  test('오프라인에서 「다시 시도」를 누르면 연결 대기 안내가 보이고, 연결되면 이어 받는다 (WD-1392)', { tag: '@platform' }, async ({
    authenticatedPage: page,
    context,
  }) => {
    let failPage1 = true;
    await mockActivityByFilter(page, (q) => (q.page === 1 && failPage1 ? null : multiPageRespond(q)));
    await page.goto('/');
    await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
    const feedScroll = page.getByTestId('activity-feed-scroll');
    await feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const retry = page.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible({ timeout: 30_000 });

    failPage1 = false;
    await context.setOffline(true);
    await retry.click();
    const offlineText = '인터넷 연결이 없어 활동 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.';
    await expect(page.getByRole('status').filter({ hasText: offlineText })).toBeVisible();
    await expect(retry).toHaveAttribute('aria-disabled', 'true');

    await context.setOffline(false);
    await expect(page.getByText('전체 활동 40', { exact: true })).toBeAttached();
    await expect(page.getByText(offlineText)).toHaveCount(0);
  });
});
