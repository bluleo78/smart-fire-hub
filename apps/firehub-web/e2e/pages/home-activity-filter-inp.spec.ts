import type { Locator, Page } from '@playwright/test';

import type { ActivityFeedResponse, ActivityItem } from '../../src/types/dashboard';
import { createActivityFeedResponse, createActivityItem } from '../factories/dashboard.factory';
import { expect, test } from '../fixtures/auth.fixture';
import { waitTwoFrames } from '../fixtures/frames';

/**
 * WD-1392: 홈 활동 피드 필터 칩을 누르면 홈 페이지 컴포넌트 전체가 다시 렌더돼
 * 4x CPU 제한에서 INP 가 나빴다. 필터 state 를 활동 피드 카드(ActivityFeedCard)로 가두어
 * 칩·상태 선택 클릭이 HomePage 를 다시 그리지 않는지 React commit 을 직접 들여다보며 검증한다.
 *
 * 시간(ms)으로 INP 를 재면 CI 부하에 흔들리므로, 「홈 컴포넌트가 렌더했는가」라는 결정적인 사실을 본다.
 */

/** 프로브가 쌓는 전역 기록 — init script 안에 두어 reload 로 사라지지 않게 한다 */
interface CommitLog {
  /** 지금까지 본 commit 수 */
  commits: number;
  /** 홈 루트(헤딩 「홈」의 .space-y-6)와 그 fiber 를 찾은 commit 수 — 0 이면 탐지가 헛돈 것 */
  rootFound: number;
  /** 그 중 HomePage 컴포넌트가 렌더(PerformedWork)한 commit 수 */
  homeRendered: number;
  /** 활동 피드 행을 그린 컴포넌트가 이번 commit 에서 렌더(PerformedWork)한 행 수의 누적 (WD-1392) */
  rowsRendered: number;
}

/**
 * React 가 화면을 반영(commit)할 때마다 홈 루트 컴포넌트가 이번 commit 에서 렌더했는지 기록하는 훅을 심는다.
 * detail-entry-fetch.spec.ts 의 commit 프로브와 같은 React DevTools 전역 훅 방식이다. 차이는 root 를 받아 fiber 를 직접 본다는 것.
 * - 컴포넌트 이름에 기대지 않는다(preview 빌드는 이름이 줄어든다): 헤딩 「홈」의 가장 가까운 `.space-y-6` DOM 을 기준 노드로 삼아,
 *   root.current 에서 stateNode 가 그 노드인 fiber 를 찾고, return 을 따라 첫 함수 컴포넌트 fiber 를 홈 페이지로 본다.
 * - DOM 의 __reactFiber$ 는 alternate(이전 트리)일 수 있어 쓰지 않고, commit 마다 root.current 에서 새로 찾는다.
 * - 이번 commit 에서 렌더했는지는 fiber.flags 의 PerformedWork(1) 비트로 안다.
 */
async function installCommitProbe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    if (w.__REACT_DEVTOOLS_GLOBAL_HOOK__) return;
    const log: CommitLog = { commits: 0, rootFound: 0, homeRendered: 0, rowsRendered: 0 };
    w.__commitLog = log;
    interface FiberLike {
      stateNode: unknown;
      type: unknown;
      flags: number;
      child: FiberLike | null;
      sibling: FiberLike | null;
      return: FiberLike | null;
    }
    /** root 에서 깊이 우선으로 stateNode 가 target 인 fiber 를 찾는다 */
    const findFiber = (start: FiberLike, target: unknown): FiberLike | null => {
      const stack: FiberLike[] = [start];
      while (stack.length) {
        const f = stack.pop() as FiberLike;
        if (f.stateNode === target) return f;
        if (f.sibling) stack.push(f.sibling);
        if (f.child) stack.push(f.child);
      }
      return null;
    };
    let nextId = 1;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers: new Map(),
      supportsFiber: true,
      inject: () => nextId++,
      onScheduleFiberRoot: () => {},
      onCommitFiberRoot: (_id: unknown, root: { current: FiberLike }) => {
        log.commits += 1;
        // 활동 피드 행: 각 행 DOM 의 fiber 에서 가장 가까운 함수 컴포넌트가 이번 commit 에서 렌더했는지 센다.
        // 행이 memo 컴포넌트면 props 가 같을 때 건너뛰어 0, 행이 카드 안 인라인이면 카드(또는 CardContent)가 렌더하므로 행 수만큼 센다.
        const scroll = document.querySelector('[data-testid="activity-feed-scroll"]');
        if (scroll) {
          // __rowLimit: 앞쪽 N행만 센다 — 방금 새로 마운트된 행은 fiber 의 return 포인터·플래그가 한동안 낡아 있을 수 있어
          // 「기존 행이 다시 렌더됐는가」를 볼 때는 이미 자리 잡은 앞쪽 행으로 제한한다 (WD-1392 리뷰 후속)
          const limit = (w.__rowLimit as number | undefined) ?? Infinity;
          const targets = new Set<unknown>(
            Array.from(scroll.children)
              .filter((c) => c.classList.contains('row-divider'))
              .slice(0, limit),
          );
          const stack: FiberLike[] = [root.current];
          let found = 0;
          while (stack.length && found < targets.size) {
            const f = stack.pop() as FiberLike;
            if (targets.has(f.stateNode)) {
              found += 1;
              let c = f.return;
              while (c && typeof c.type !== 'function') c = c.return;
              if (c && (c.flags & 1) !== 0) log.rowsRendered += 1;
            }
            if (f.sibling) stack.push(f.sibling);
            if (f.child) stack.push(f.child);
          }
        }
        const heading = Array.from(document.querySelectorAll('h1')).find((h) => h.textContent?.trim() === '홈');
        const base = heading?.closest('.space-y-6');
        if (!base) return;
        const baseFiber = findFiber(root.current, base);
        if (baseFiber) log.rootFound += 1;
        let cur = baseFiber?.return ?? null;
        while (cur && typeof cur.type !== 'function') cur = cur.return;
        if (cur && (cur.flags & 1) !== 0) log.homeRendered += 1;
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      checkDCE: () => {},
    };
  });
}

/** 지금까지의 commit 기록 사본 */
async function readLog(page: Page): Promise<CommitLog> {
  return page.evaluate(() => ({ ...(window as unknown as { __commitLog: CommitLog }).__commitLog }));
}

/** action 을 실행하는 동안(응답이 화면에 반영될 때까지 포함) 늘어난 commit 수와 홈 페이지 렌더 수를 돌려준다 */
async function homeRenderedDuring(page: Page, action: () => Promise<void>, settled: () => Promise<void>) {
  const before = await readLog(page);
  await action();
  await settled();
  const after = await readLog(page);
  return {
    commits: after.commits - before.commits,
    rootFound: after.rootFound - before.rootFound,
    homeRendered: after.homeRendered - before.homeRendered,
  };
}

/**
 * React commit 이 quietMs 동안 하나도 없을 때까지 기다린다 — 홈의 다른 조회(건강 상태·최근 카드 등)가 늦게 끝나
 * 그 렌더가 클릭 창 안에 들어와 homeRendered 가 1 이 되는 거짓 실패를 막는다. 시간 대신 commit 카운터가 멈췄는지로 판단한다.
 * (commit 이 계속 늘면 quiet 가 계속 미뤄지므로 expect.poll 의 timeout 안에 가라앉아야 통과한다.)
 */
async function waitForHomeQuiet(page: Page, quietMs = 400) {
  await expect
    .poll(
      () =>
        page.evaluate(
          (ms) =>
            new Promise<boolean>((resolve) => {
              const w = window as unknown as { __commitLog: CommitLog };
              const start = w.__commitLog.commits;
              setTimeout(() => resolve(w.__commitLog.commits === start), ms);
            }),
          quietMs,
        ),
      { message: '홈 렌더가 가라앉지 않았다', timeout: 15_000 },
    )
    .toBe(true);
}

/** 프로브·모킹을 깔고 홈에 들어가 첫 피드가 보이고 홈 렌더가 가라앉을 때까지 기다린다 */
async function openHome(page: Page) {
  await installCommitProbe(page);
  // type/severity 가 걸린 응답은 800ms 늦춰 「필터 직후 느린 응답」 상황을 만든다
  await mockActivityByFilter(page, defaultRespond, (q) => (q.type || q.severity ? 800 : 0));
  await page.goto('/');
  await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
  await waitForHomeQuiet(page);
}

test.describe('홈 활동 피드 필터 — 홈 전체 재렌더 없음 (WD-1392)', () => {
  // 가드: 탐지기가 실제로 홈 렌더를 잡는지 확인 — 이게 깨지면 아래 「구분」 테스트의 0 단언이 공허해진다 (WD-1392)
  test('프로브 대조: 첫 진입 동안에는 홈 페이지 컴포넌트가 렌더한 commit 이 잡힌다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    await openHome(page);
    const log = await readLog(page);
    // 탐지기가 실제로 동작함을 보인다 — 이게 0 이면 아래 「렌더 0」 단언이 공허하다
    expect(log.commits).toBeGreaterThan(0);
    expect(log.rootFound).toBeGreaterThan(0);
    expect(log.homeRendered).toBeGreaterThan(0);
  });

  // 구분: 옛 코드(필터 state 가 HomePage 에 있음)에서는 homeRendered>0 이라 실패해야 한다 (WD-1392)
  test('유형 칩 클릭은 홈 페이지 컴포넌트를 다시 렌더하지 않는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    await openHome(page);
    const chip = page.getByRole('button', { name: '데이터셋', exact: true });

    const renders = await homeRenderedDuring(
      page,
      () => chip.click(),
      async () => {
        await expect(chip).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
      },
    );

    expect(renders.commits).toBeGreaterThan(0); // 프로브가 실제로 commit 을 봤다(공허한 통과 방지)
    expect(renders.rootFound).toBeGreaterThan(0); // 홈 루트 fiber 를 실제로 찾았다 — 못 찾으면 0 단언이 공허하다
    expect(renders.homeRendered).toBe(0);
  });

  // 구분: 옛 코드에서는 homeRendered>0 이라 실패해야 한다 (WD-1392)
  test('상태 선택을 바꿔도 홈 페이지 컴포넌트를 다시 렌더하지 않는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    await openHome(page);
    await page.getByRole('combobox', { name: '상태' }).click();
    const option = page.getByRole('option', { name: '실패', exact: true });

    const renders = await homeRenderedDuring(
      page,
      () => option.click(),
      async () => {
        await expect(page.getByRole('combobox', { name: '상태' })).toContainText('실패');
        await expect(page.getByText('실패 활동 1', { exact: true })).toBeVisible();
      },
    );

    expect(renders.commits).toBeGreaterThan(0);
    expect(renders.rootFound).toBeGreaterThan(0);
    expect(renders.homeRendered).toBe(0);
  });
});

/* ───────────────────────────────────────────────────────────────────────────
 * 필터를 바꾸는 동안 이전 행 유지(keepPreviousData) — Skeleton·재마운트 없음 (WD-1392)
 * 「구분」 = 옛 코드에서 실패해야 하는 테스트, 「가드」 = 옛 코드에서도 통과하되 placeholder 함정을 막는 테스트
 * ─────────────────────────────────────────────────────────────────────────── */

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

/** 두 조건에 공통으로 들어가는 항목(같은 키 DATASET-7) — 필터를 바꿔도 행 DOM 이 살아남는지 본다 */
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

/** 기본 응답: 전체=공통+전체 활동 1, 데이터셋=공통+데이터셋 활동 1, 실패(CRITICAL)=실패 활동 1 */
function defaultRespond(q: ActivityQuery): ActivityFeedResponse {
  if (q.type === 'DATASET') return createActivityFeedResponse([commonItem(), ...itemsOf('데이터셋 활동', 200, 1)]);
  if (q.severity === 'CRITICAL') return createActivityFeedResponse(itemsOf('실패 활동', 300, 1));
  return createActivityFeedResponse([commonItem(), ...itemsOf('전체 활동', 100, 1)]);
}

/** 피드 카드 안에 새로 붙는 Skeleton(.animate-pulse) 개수를 세는 관찰자를 건다 — 클릭 전에 호출 */
async function watchSkeletons(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __skeletonAdds: number };
    w.__skeletonAdds = 0;
    const card = Array.from(document.querySelectorAll('h2'))
      .find((h) => h.textContent?.trim() === '활동 피드')
      ?.closest('[data-slot="card"]');
    if (!card) throw new Error('활동 피드 카드를 찾지 못했다');
    new MutationObserver((records) => {
      for (const r of records) {
        r.addedNodes.forEach((n) => {
          if (n instanceof Element && (n.matches('.animate-pulse') || n.querySelector('.animate-pulse'))) {
            w.__skeletonAdds += 1;
          }
        });
      }
    }).observe(card, { childList: true, subtree: true });
  });
}

/** watchSkeletons 이후 추가된 Skeleton 수 */
const skeletonAdds = (page: Page) =>
  page.evaluate(() => (window as unknown as { __skeletonAdds: number }).__skeletonAdds);

/** 데이터셋(type=DATASET) 활동 응답이 브라우저에 도착할 때까지 기다리는 약속 — 클릭 전에 만들어 둔다 */
function waitForDatasetResponse(page: Page) {
  return page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/v1/dashboard/activity' && new URL(r.url()).searchParams.get('type') === 'DATASET',
  );
}

/** 모킹을 깔고 홈에 들어가 「전체」 첫 행이 보일 때까지 기다린다 */
async function openHomeWith(page: Page, firstRow = '전체 활동 1') {
  await page.goto('/');
  await expect(page.getByText(firstRow, { exact: true })).toBeVisible();
}

test.describe('홈 활동 피드 — 필터 전환 중 이전 행 유지 (WD-1392)', () => {
  // 구분: 옛 코드는 새 조건 첫 조회 동안 isLoading → Skeleton 으로 갈아 끼운다
  test('칩 클릭 뒤 새 조건을 불러오는 동안 Skeleton 없이 이전 행이 흐리게 남는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    await mockActivityByFilter(page, defaultRespond, (q) => (q.type === 'DATASET' ? 1500 : 0));
    await openHomeWith(page);
    const feedScroll = page.getByTestId('activity-feed-scroll');
    await watchSkeletons(page);

    await page.getByRole('button', { name: '데이터셋', exact: true }).click();
    await expect(feedScroll).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible(); // 이전 행 유지
    await expect(page.getByText(/^총 \d+건$/)).toHaveCount(0); // 이전 조건의 총 건수는 숨긴다
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
    await expect(feedScroll).not.toHaveAttribute('aria-busy', 'true');
    expect(await skeletonAdds(page)).toBe(0);
  });

  // 구분: 옛 코드는 Skeleton 으로 갈아 끼우며 행을 다시 만든다 → expando 소실
  test('두 조건에 공통인 행은 필터를 바꿔도 DOM 노드가 다시 만들어지지 않는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    await mockActivityByFilter(page, defaultRespond, (q) => (q.type === 'DATASET' ? 800 : 0));
    await openHomeWith(page);
    const common = page.getByText('공통 활동', { exact: true });
    await common.evaluate((el) => {
      (el as unknown as { __wd1392: boolean }).__wd1392 = true;
    });

    await page.getByRole('button', { name: '데이터셋', exact: true }).click();
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
    expect(await common.evaluate((el) => (el as unknown as { __wd1392?: boolean }).__wd1392)).toBe(true);
  });

  // 구분: 옛 코드는 데이터셋 클릭에서 Skeleton 이 한 번 붙는다(skeletonAdds>0)
  test('느린 데이터셋 응답 도중 전체로 돌아가면 전체 행이 바로 보이고 늦게 온 데이터셋 응답이 덮지 않는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    await mockActivityByFilter(page, defaultRespond, (q) => (q.type === 'DATASET' ? 2000 : 0));
    await openHomeWith(page);
    await watchSkeletons(page);
    const all = page.getByRole('group', { name: '유형' }).getByRole('button', { name: '전체', exact: true });
    const dataset = page.getByRole('button', { name: '데이터셋', exact: true });

    const lateDataset = waitForDatasetResponse(page);
    await dataset.click();
    await all.click();
    await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(await skeletonAdds(page)).toBe(0);

    await lateDataset; // 늦게 온 데이터셋 응답이 도착해 화면에 반영될 기회가 지난 뒤에도
    await waitTwoFrames(page);
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toHaveCount(0);
    await expect(all).toHaveAttribute('aria-pressed', 'true');
  });

  // 가드: 옛 코드에서도 통과해야 한다 — 연타 뒤 마지막 조건만 남는다
  test('전체→데이터셋→전체 빠른 연타 뒤 마지막 조건의 행과 눌림만 남는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    await mockActivityByFilter(page, defaultRespond, (q) => (q.type === 'DATASET' ? 1500 : 0));
    await openHomeWith(page);
    const all = page.getByRole('group', { name: '유형' }).getByRole('button', { name: '전체', exact: true });
    const dataset = page.getByRole('button', { name: '데이터셋', exact: true });

    const lateDataset = waitForDatasetResponse(page);
    await all.click();
    await dataset.click();
    await all.click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(dataset).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
    await expect(page.getByTestId('activity-feed-scroll')).not.toHaveAttribute('aria-busy', 'true');

    await lateDataset; // 늦은 데이터셋 응답 도착 뒤에도 덮이지 않는다
    await waitTwoFrames(page);
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toHaveCount(0);
  });

  // 가드: 이전 조건이 0건이어도 placeholder(빈 목록)가 「조건에 맞는 활동이 없습니다」를 새 조건 응답 전에 그리면 안 된다
  test('이전 조건이 0건이면 새 조건 응답 전에 빈 상태 대신 로딩을 보인다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    await mockActivityByFilter(
      page,
      (q) => {
        if (q.type === 'DATASET' && q.severity === 'CRITICAL') {
          return createActivityFeedResponse(itemsOf('데이터셋 실패 활동', 400, 1));
        }
        if (q.type === 'DATASET') return createActivityFeedResponse([]);
        return defaultRespond(q);
      },
      (q) => (q.type === 'DATASET' && q.severity === 'CRITICAL' ? 1500 : 0),
    );
    await openHomeWith(page);
    const feed = page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name: '활동 피드' }) });

    await page.getByRole('button', { name: '데이터셋', exact: true }).click();
    await expect(page.getByText('조건에 맞는 활동이 없습니다.')).toBeVisible();

    await page.getByRole('combobox', { name: '상태' }).click();
    await page.getByRole('option', { name: '실패', exact: true }).click();
    await expect(page.getByRole('combobox', { name: '상태' })).toContainText('실패');
    await expect(page.getByText('조건에 맞는 활동이 없습니다.')).toHaveCount(0);
    await expect(feed.locator('.animate-pulse').first()).toBeVisible();
    await expect(page.getByText('데이터셋 실패 활동 1', { exact: true })).toBeVisible();
  });

  // 가드: 새 조건 첫 조회가 실패하면 placeholder 의 이전 행이 아니라 오류 안내가 보여야 한다
  test('새 조건 첫 조회가 실패하면 이전 조건 행 대신 실패 안내와 다시 시도가 보인다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    let datasetFails = true;
    await mockActivityByFilter(page, (q) => (q.type === 'DATASET' && datasetFails ? null : defaultRespond(q)));
    await openHomeWith(page);
    const dataset = page.getByRole('button', { name: '데이터셋', exact: true });

    await dataset.click();
    // 기본 재시도 1회(1초 뒤)를 지나 실패가 확정될 때까지 기다린다
    await expect(page.getByText('활동 내역을 불러오지 못했습니다.')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('전체 활동 1', { exact: true })).toHaveCount(0);
    await expect(dataset).toHaveAttribute('aria-pressed', 'true');

    datasetFails = false;
    await page.getByRole('button', { name: '다시 시도' }).first().click();
    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
  });

  // 가드: 끝까지 스크롤한 뒤 필터를 바꾸면 이전 조건의 hasNextPage 로 새 조건 page=1 을 부르면 안 되고 맨 위에서 시작해야 한다
  test('끝까지 스크롤한 뒤 필터를 바꾸면 새 조건 page=0 전에 page=1 을 부르지 않고 맨 위에서 시작한다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    const requests = await mockActivityByFilter(
      page,
      (q) => {
        const isDataset = q.type === 'DATASET';
        const prefix = isDataset ? '데이터셋 활동' : '전체 활동';
        const base = (isDataset ? 2000 : 1000) + q.page * 20;
        const items = Array.from({ length: 20 }, (_, i) =>
          createActivityItem({ id: base + i + 1, entityId: base + i + 1, title: `${prefix} ${q.page * 20 + i + 1}` }),
        );
        return createActivityFeedResponse(items, { hasMore: q.page === 0, totalCount: 40 });
      },
      (q) => (q.type === 'DATASET' && q.page === 0 ? 1500 : 0),
    );
    await openHomeWith(page);
    const feedScroll = page.getByTestId('activity-feed-scroll');
    const scrollToBottom = () => feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));

    await scrollToBottom();
    await expect.poll(() => requests.filter((r) => r.type === null && r.page === 1).length).toBe(1);
    await expect(page.getByText('전체 활동 40', { exact: true })).toBeAttached();
    await scrollToBottom();

    await page.getByRole('button', { name: '데이터셋', exact: true }).click();
    // 새 조건 page=0 요청이 나간 뒤(응답은 1500ms 지연 중)에 확인한다 — 옛 코드에서도 통과하는 가드라 aria-busy 는 보지 않는다
    await expect.poll(() => requests.filter((r) => r.type === 'DATASET' && r.page === 0).length).toBe(1);
    expect(requests.some((r) => r.type === 'DATASET' && r.page === 1)).toBe(false);
    await expect(page.getByTestId('activity-feed-sentinel')).toHaveCount(0);
    await expect(page.getByText('더 이상 항목이 없습니다.')).toHaveCount(0);

    await expect(page.getByText('데이터셋 활동 1', { exact: true })).toBeVisible();
    await expect(feedScroll).not.toHaveAttribute('aria-busy', 'true');
    expect(await feedScroll.evaluate((el) => el.scrollTop)).toBe(0);
    expect(requests.some((r) => r.type === 'DATASET' && r.page === 1)).toBe(false);

    await scrollToBottom();
    await expect.poll(() => requests.filter((r) => r.type === 'DATASET' && r.page === 1).length).toBe(1);
  });

  // 구분: 상태 필터도 같은 경로 — 옛 코드는 Skeleton 으로 이전 행이 사라진다
  test('상태 필터 변경도 이전 행을 유지하고 page=0 부터 새 severity 로 요청한다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    const requests = await mockActivityByFilter(page, defaultRespond, (q) => (q.severity === 'CRITICAL' ? 1500 : 0));
    await openHomeWith(page);
    const feedScroll = page.getByTestId('activity-feed-scroll');

    await page.getByRole('combobox', { name: '상태' }).click();
    await page.getByRole('option', { name: '실패', exact: true }).click();
    await expect(feedScroll).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
    await expect.poll(() => requests.some((r) => r.severity === 'CRITICAL' && r.page === 0)).toBe(true);
    await expect(page.getByText('실패 활동 1', { exact: true })).toBeVisible();
    await expect(feedScroll).not.toHaveAttribute('aria-busy', 'true');
  });
});

test.describe('홈 활동 피드 — 오프라인에서 필터 전환 (WD-1392)', () => {
  // 구분: 오프라인에서 필터를 바꾸면 쿼리가 paused + placeholder 라 안내 없이 흐린 이전 행이 영원히 남았다(회귀 방지)
  test('오프라인에서 필터를 바꾸면 흐린 이전 행 대신 연결 대기 안내가 보이고, 연결되면 새 조건 행이 나온다 (WD-1392)', async ({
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

/* ───────────────────────────────────────────────────────────────────────────
 * 여러 페이지를 불러온 뒤의 필터 클릭 — 이전 행 재렌더 없음·칩 먼저 커밋 (WD-1392)
 * ─────────────────────────────────────────────────────────────────────────── */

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

/** 「전체」에서 3페이지(60행)를 끝까지 스크롤해 불러오고 홈 렌더가 가라앉을 때까지 기다린다 */
async function loadThreePages(page: Page, requests: ActivityQuery[]) {
  await installCommitProbe(page);
  await page.goto('/');
  await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
  const feedScroll = page.getByTestId('activity-feed-scroll');
  const scrollToBottom = () => feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await scrollToBottom();
  await expect.poll(() => requests.filter((r) => r.type === null && r.page === 1).length).toBe(1);
  await expect(page.getByText('전체 활동 40', { exact: true })).toBeAttached();
  await scrollToBottom();
  await expect.poll(() => requests.filter((r) => r.type === null && r.page === 2).length).toBe(1);
  await expect(page.getByText('전체 활동 60', { exact: true })).toBeAttached();
  await expect(page.getByText('더 이상 항목이 없습니다.')).toBeVisible();
  await waitForHomeQuiet(page);
}

test.describe('홈 활동 피드 — 여러 페이지를 불러온 뒤 필터 클릭 (WD-1392)', () => {
  // 구분: 행이 카드 안 인라인이던 때는 클릭 commit 에서 60행이 모두 다시 렌더돼 4x CPU 에서 INP 가 200ms 를 넘었다
  test('3페이지(60행)를 불러온 뒤 필터 칩을 눌러도 기존 행은 다시 렌더되지 않는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    const requests = await mockActivityByFilter(page, multiPageRespond, (q) => (q.type === 'DATASET' ? 2500 : 0));
    await loadThreePages(page, requests);
    const feedScroll = page.getByTestId('activity-feed-scroll');
    const chip = page.getByRole('button', { name: '데이터셋', exact: true });

    const before = await readLog(page);
    await chip.click();
    // 새 조건 응답(2.5초 지연) 전, 클릭 commit 과 placeholder 전환 commit 까지만 본다
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(feedScroll).toHaveAttribute('aria-busy', 'true');
    await waitTwoFrames(page);
    const after = await readLog(page);

    expect(after.commits - before.commits).toBeGreaterThan(0); // 프로브가 실제로 commit 을 봤다
    await expect(page.getByText('전체 활동 60', { exact: true })).toBeAttached(); // 이전 행은 아직 그대로
    expect(after.rowsRendered - before.rowsRendered).toBe(0);
  });

  // 구분: 칩과 목록이 한 commit 에 같이 바뀌면 캐시된 3페이지로 돌아갈 때 클릭 commit 이 60행을 새로 그린다
  test('캐시된 3페이지 「전체」로 돌아가면 칩(aria-pressed)이 먼저 반영되고 목록은 이전 조건 행을 흐리게 둔 채 뒤따른다 (WD-1392)', async ({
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

/* ───────────────────────────────────────────────────────────────────────────
 * 재조회 뒤 행의 상대 시간 갱신 (WD-1392 리뷰)
 * ─────────────────────────────────────────────────────────────────────────── */

test.describe('홈 활동 피드 — 재조회 때 상대 시간 갱신 (WD-1392)', () => {
  // 구분: 행을 item 하나만 props 로 받는 memo 로 떼면, 같은 응답 재조회(structural sharing 으로 item 참조 유지)에서
  // 행이 건너뛰어져 「방금 전」이 영원히 남는다
  test('같은 응답을 다시 조회하면 행의 「방금 전」이 지난 시간만큼 갱신된다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    const t0 = Date.UTC(2026, 5, 1, 3, 0, 0); // epoch ms
    // 서버 LocalDateTime 문자열(UTC, 접미사 없음) — 활동 발생 시각이 t0
    const occurredAt = '2026-06-01T03:00:00';
    await page.clock.setFixedTime(t0);
    const requests = await mockActivityByFilter(page, () =>
      createActivityFeedResponse([createActivityItem({ id: 1, entityId: 1, title: '시간 행', occurredAt })]),
    );
    await page.goto('/');
    const row = page.getByText('시간 행', { exact: true }).locator('xpath=ancestor::div[contains(@class,"row-divider")][1]');
    await expect(row.getByText('방금 전')).toBeVisible();

    // 10분이 지난 뒤 연결이 끊겼다 돌아오면(stale 이라) 같은 응답이 다시 조회된다
    await page.clock.setFixedTime(t0 + 10 * 60_000);
    const before = requests.length;
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect.poll(() => requests.length).toBeGreaterThan(before);
    await expect(row.getByText('10분 전')).toBeVisible();
  });
});

/* ───────────────────────────────────────────────────────────────────────────
 * 리뷰 후속 (WD-1392): 흐린 목록 스크롤·다음 쪽 추가 시 기존 행 렌더·다음 쪽 실패 안내
 * ─────────────────────────────────────────────────────────────────────────── */

test.describe('홈 활동 피드 — 리뷰 후속 (WD-1392)', () => {
  // 구분: 흐린 목록에 pointer-events-none 이 걸려 있으면 휠이 목록 아래 요소로 가 스크롤이 멈춘다
  test('새 조건을 불러오는 동안 흐린 이전 목록도 휠로 스크롤된다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    // 새 조건(데이터셋) 응답을 테스트가 풀어 줄 때까지 붙잡아 「불러오는 중」 상태를 유지한다
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const requests = await mockActivityByFilter(
      page,
      multiPageRespond,
      undefined,
      (q) => (q.type === 'DATASET' ? gate : undefined),
    );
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

  // 구분: 다음 쪽을 붙일 때마다 tick 이 바뀌면 기존 20행이 다시 렌더돼 새 행 20 + 기존 20 = 40 이 된다
  test('다음 쪽을 붙일 때 이미 그려진 행은 다시 렌더되지 않는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    const requests = await mockActivityByFilter(page, multiPageRespond);
    await installCommitProbe(page);
    await page.goto('/');
    await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
    await waitForHomeQuiet(page);
    const feedScroll = page.getByTestId('activity-feed-scroll');

    // 처음 20행(기존 행)만 센다
    await page.evaluate(() => {
      (window as unknown as { __rowLimit: number }).__rowLimit = 20;
    });
    const before = await readLog(page);
    await feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect.poll(() => requests.filter((r) => r.type === null && r.page === 1).length).toBe(1);
    await expect(page.getByText('전체 활동 40', { exact: true })).toBeAttached();
    await waitForHomeQuiet(page);
    const after = await readLog(page);

    expect(after.commits - before.commits).toBeGreaterThan(0);
    // 다음 쪽이 붙어도 기존 20행은 건너뛴다
    expect(after.rowsRendered - before.rowsRendered).toBe(0);
  });

  // 구분: 옛 코드는 다음 쪽 실패 때 안내 없이 sentinel 이 재시도를 되풀이한다
  test('다음 쪽 조회가 실패하면 기존 행을 남긴 채 안내와 「다시 시도」가 보이고, 누르면 이어 받는다 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    let failPage1 = true;
    const requests = await mockActivityByFilter(page, (q) =>
      q.page === 1 && failPage1 ? null : multiPageRespond(q),
    );
    await page.goto('/');
    await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
    const feedScroll = page.getByTestId('activity-feed-scroll');
    await feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));

    const alert = page.getByRole('alert').filter({ hasText: '다음 목록을 불러오지 못했습니다' });
    await expect(alert).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('전체 활동 20', { exact: true })).toBeAttached(); // 받은 행은 남는다
    await expect(page.getByText('활동 내역을 불러오지 못했습니다.')).toHaveCount(0); // 목록 오류 화면으로 바뀌지 않는다

    // 자동 재시도가 없다 — 안내가 뜬 뒤 page=1 요청 수가 늘지 않는다
    const settled = requests.filter((r) => r.page === 1).length;
    await waitTwoFrames(page);
    await feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await waitTwoFrames(page);
    expect(requests.filter((r) => r.page === 1).length).toBe(settled);

    failPage1 = false;
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByText('전체 활동 40', { exact: true })).toBeAttached();
    await expect(alert).toHaveCount(0);
  });
  // 구분: 흐린 이전 목록을 휠로 내린 채 새 조건 응답이 오면, applyFilter 의 맨 위 되돌림이 무효가 돼 새 행이 중간부터 열린다
  test('새 조건 응답 전에 흐린 목록을 내려도 새 행은 맨 위에서 열리고 page=1 을 부르지 않는다 (WD-1392)', async ({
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

  // 회귀 가드(잠금 자체의 증명은 아니다): react-query 는 재조회가 시작되면 fetchMeta 를 갈아 끼워 isFetchNextPageError 가 꺼지므로
  // 재조회 중에는 「다시 시도」 버튼이 사라진다 — 그래서 이 테스트는 잠금을 직접 증명하지 못하고(수정 전에도 통과),
  // 「다음 쪽 실패 뒤 재조회가 도는 동안 page=1 을 부르지 않는다」는 동작만 고정한다. 실제 잠금(retryLocked)은 방어용이다.
  test('다음 쪽 실패 뒤 다른 조회가 도는 동안에는 page=1 을 부르지 않는다 — 회귀 가드 (WD-1392)', async ({
    authenticatedPage: page,
  }) => {
    let page0Calls = 0;
    // 재조회(두 번째 이후 page=0)는 테스트가 풀어 줄 때까지 붙잡는다
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const requests = await mockActivityByFilter(
      page,
      (q) => {
        if (q.page === 0) page0Calls += 1;
        return q.page === 1 ? null : multiPageRespond(q);
      },
      undefined,
      (q) => (q.page === 0 && page0Calls >= 1 ? gate : undefined),
    );
    await page.goto('/');
    await expect(page.getByText('전체 활동 1', { exact: true })).toBeVisible();
    const feedScroll = page.getByTestId('activity-feed-scroll');
    await feedScroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const retry = page.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible({ timeout: 30_000 });

    // 연결이 끊겼다 돌아올 때의 자동 재조회를 일으킨다(응답은 게이트가 풀릴 때까지 늦춰진다)
    const page0Before = requests.filter((r) => r.page === 0).length;
    const page1Before = requests.filter((r) => r.page === 1).length;
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect.poll(() => requests.filter((r) => r.page === 0).length).toBeGreaterThan(page0Before);

    // 재조회가 도는 동안 page=1 요청이 나가지 않는다
    await waitTwoFrames(page);
    expect(requests.filter((r) => r.page === 1).length).toBe(page1Before);
    release();
  });

  // 구분: 오프라인에서 「다시 시도」를 누르면 버튼이 설명 없이 잠긴 채 남는다
  test('오프라인에서 「다시 시도」를 누르면 연결 대기 안내가 보이고, 연결되면 이어 받는다 (WD-1392)', async ({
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
