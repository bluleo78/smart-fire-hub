import type { Page } from '@playwright/test';

import { createCategories, createDatasets } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, mockDatasetReferences } from '../../fixtures/dataset.fixture';
import { waitTwoFrames } from '../../fixtures/frames';

/**
 * WD-1394: 데이터셋 목록은 「새 데이터셋」 모달·「저장 방식」 필터 같은 페이지 상태가 바뀔 때마다 100행이 전부 다시 그려져 느렸다.
 * 행을 memo 컴포넌트로 나누고 콜백을 안정화했는지, React commit 을 직접 들여다보며 「행이 렌더했는가」라는 결정적인 사실로 검증한다.
 * 시간(ms)은 CI 부하에 흔들리므로 재지 않는다. 프로브 방식은 home-activity-filter-inp.spec.ts(WD-1392)와 같다.
 */

const ROW_COUNT = 30;

/** 프로브가 쌓는 전역 기록 — init script 안에 두어 reload 로 사라지지 않게 한다 */
interface CommitLog {
  /** 지금까지 본 commit 수 */
  commits: number;
  /** 가장 많은 행을 한 commit 에서 찾은 수 — 모킹 행 수와 같아야 탐지가 전 행을 본 것 */
  maxRowsFound: number;
  /** 행을 그린 함수 컴포넌트가 commit 에서 렌더(PerformedWork)한 행 수의 누적 */
  rowsRendered: number;
}

/**
 * commit 마다 `tbody tr` 각 행의 fiber 에서 가장 가까운 함수 컴포넌트가 이번 commit 에서 렌더했는지 세는 훅을 심는다.
 * - 컴포넌트 이름에 기대지 않는다(프리뷰 빌드는 이름이 줄어든다): DOM 노드를 기준으로 root.current 에서 fiber 를 찾는다.
 * - DOM 의 __reactFiber$ 는 alternate(이전 트리)일 수 있어 쓰지 않고 commit 마다 root.current 에서 새로 찾는다.
 * - 렌더 여부는 fiber.flags 의 PerformedWork(1) 비트로 안다. memo 가 건너뛴 행은 이 비트가 없다.
 */
async function installCommitProbe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    if (w.__REACT_DEVTOOLS_GLOBAL_HOOK__) return;
    const log: CommitLog = { commits: 0, maxRowsFound: 0, rowsRendered: 0 };
    w.__commitLog = log;
    interface FiberLike {
      stateNode: unknown;
      type: unknown;
      flags: number;
      child: FiberLike | null;
      sibling: FiberLike | null;
      return: FiberLike | null;
    }
    let nextId = 1;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers: new Map(),
      supportsFiber: true,
      inject: () => nextId++,
      onScheduleFiberRoot: () => {},
      onCommitFiberRoot: (_id: unknown, root: { current: FiberLike }) => {
        log.commits += 1;
        const targets = new Set<unknown>(document.querySelectorAll('tbody tr'));
        if (targets.size === 0) return;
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
        if (found > log.maxRowsFound) log.maxRowsFound = found;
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

/** React commit 이 quietMs 동안 하나도 없을 때까지 기다린다 — 늦게 끝난 다른 조회의 렌더가 측정 창에 끼는 거짓 실패를 막는다 */
async function waitForQuiet(page: Page, quietMs = 400) {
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
      { message: '렌더가 가라앉지 않았다', timeout: 15_000 },
    )
    .toBe(true);
}

/** 즐겨찾기 상태가 서버처럼 바뀌는 목록 모킹 — PUT 이 오면 그 id 만 isFavorite=true 로 응답한다 */
async function setupList(page: Page) {
  const favorited = new Set<number>();
  const puts: { method: string; path: string }[] = [];
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await mockDatasetReferences(page);
  await page.route(
    (url) => /^\/api\/v1\/datasets\/\d+\/favorite$/.test(url.pathname),
    (route) => {
      const req = route.request();
      const id = Number(new URL(req.url()).pathname.split('/')[4]);
      puts.push({ method: req.method(), path: new URL(req.url()).pathname });
      favorited.add(id);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ favorited: true }) });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/v1/datasets',
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const content = createDatasets(ROW_COUNT).map((d) => ({ ...d, isFavorite: favorited.has(d.id) }));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createPageResponse(content, { size: 50 })),
      });
    },
  );
  return { puts };
}

/** 프로브·모킹을 깔고 목록에 들어가 행이 다 보이고 렌더가 가라앉을 때까지 기다린다 */
async function openList(page: Page) {
  await grantDatasetPermissions(page);
  await installCommitProbe(page);
  const mocks = await setupList(page);
  await page.goto('/data/datasets?size=50');
  await expect(page.locator('tbody tr')).toHaveCount(ROW_COUNT);
  await waitForQuiet(page);
  return mocks;
}

test.describe('데이터셋 목록 행 재렌더 없음 (WD-1394)', () => {
  test('「새 데이터셋」 모달 열기·닫기는 목록 행을 다시 그리지 않는다', async ({ authenticatedPage: page }) => {
    await openList(page);
    const before = await readLog(page);
    // 탐지가 전 행을 실제로 봤다 — 못 봤다면 아래 0 단언이 공허하다
    expect(before.maxRowsFound).toBe(ROW_COUNT);

    await page.getByRole('button', { name: '새 데이터셋' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await waitTwoFrames(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await waitTwoFrames(page);

    const after = await readLog(page);
    expect(after.commits).toBeGreaterThan(before.commits); // 모달 상태 변경이 실제로 commit 을 만들었다
    expect(after.rowsRendered - before.rowsRendered).toBe(0);
  });

  // 회귀 가드: Radix Select 는 열림 상태를 자기 안에 두어 수정 전에도 행이 다시 그려지지 않았다(WD-1394 최종 리뷰).
  // 이번 수정을 가려 내는 테스트가 아니라, 필터 열기가 앞으로 목록 전체 재렌더로 번지지 않게 막는다.
  test('「저장 방식」 필터를 열어도 목록 행을 다시 그리지 않는다', async ({ authenticatedPage: page }) => {
    await openList(page);
    const before = await readLog(page);
    expect(before.maxRowsFound).toBe(ROW_COUNT);

    await page.getByRole('combobox', { name: '저장 방식 필터' }).click();
    await expect(page.getByRole('option', { name: '전체 저장방식' })).toBeVisible();
    await waitTwoFrames(page);

    const after = await readLog(page);
    expect(after.commits).toBeGreaterThan(before.commits);
    expect(after.rowsRendered - before.rowsRendered).toBe(0);
  });

  test('즐겨찾기 토글 응답이 오면 그 행만 다시 그린다', async ({ authenticatedPage: page }) => {
    const { puts } = await openList(page);
    const before = await readLog(page);

    await page.getByRole('button', { name: '즐겨찾기 추가' }).first().click();
    // 목록 재조회 응답이 화면에 반영될 때까지 — 첫 행 별이 「해제」로 바뀐다
    await expect(page.getByRole('button', { name: '즐겨찾기 해제' })).toHaveCount(1);
    await waitForQuiet(page);

    // 원하는 상태(추가)를 보내는 PUT /datasets/1/favorite (WD-388)
    expect(puts).toEqual([{ method: 'PUT', path: '/api/v1/datasets/1/favorite' }]);
    const after = await readLog(page);
    const rendered = after.rowsRendered - before.rowsRendered;
    expect(rendered).toBeGreaterThanOrEqual(1);
    expect(rendered).toBeLessThan(ROW_COUNT);
  });
});
