import type { Locator, Page } from '@playwright/test';

import { createDataset, createDatasets } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';

/**
 * WD-1415: 데이터셋 목록 행 가상화.
 * ?size=100 처럼 행이 많으면 모달·필터를 열 때 Radix 가 body 를 건드려 문서 전체 스타일 재계산이 행 수에 비례해 느려진다.
 * 그래서 행이 30개를 넘으면 스크롤 상자(<main>) 화면 근처 행만 DOM 에 두고, 위아래는 aria-hidden spacer 로 높이를 채운다.
 * 30개 이하는 지금과 똑같이 모든 행을 그린다(회귀).
 */

/**
 * 목록 API 를 쿼리(size·page)에 맞춰 모킹한다 — 쪽 크기를 바꾸거나 다음 쪽으로 가는 흐름을 한 화면 안에서 검증하려고.
 * rowsFor(size, page, search) 가 그 쪽 행 수, totalElements 는 전체 건수.
 */
async function mockList(
  page: Page,
  rowsFor: (size: number, pageNo: number, search: string | null) => number,
  totalElements?: number,
) {
  await page.route(
    (url) => url.pathname === '/api/v1/datasets',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const q = new URL(route.request().url()).searchParams;
      const size = Number(q.get('size') ?? 10);
      const pageNo = Number(q.get('page') ?? 0);
      const n = rowsFor(size, pageNo, q.get('search'));
      // 쪽마다 이름·id 를 이어 붙인다(2쪽 첫 행 = 데이터셋 size+1)
      const content = Array.from({ length: n }, (_, i) =>
        createDataset({ id: pageNo * size + i + 1, name: `데이터셋 ${pageNo * size + i + 1}`, tableName: `dataset_${pageNo * size + i + 1}` }),
      );
      await route.fulfill({ json: createPageResponse(content, { page: pageNo, size, totalElements: totalElements ?? n }) });
    },
  );
}

/** 권한·카테고리·태그 공통 모킹 */
async function mockCommon(page: Page) {
  await grantDatasetPermissions(page);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
}

/** 목록을 count 개 행으로 모킹하고 /data/datasets?size=size 로 들어간다 */
async function openList(page: Page, count: number, size: number) {
  await mockCommon(page);
  await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(createDatasets(count), { size }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/data/datasets?size=${size}`);
  await expect(rowNamed(page, 1)).toBeVisible();
}

/** 「데이터셋 n」 행 — 데이터셋 1 이 데이터셋 10·100 에 걸리지 않게 뒤에 숫자가 없어야 한다 */
function rowNamed(page: Page, n: number) {
  return page.getByRole('row', { name: new RegExp(`데이터셋 ${n}(?!\\d)`) });
}

/** spacer(aria-hidden) 를 뺀 tbody 데이터 행 */
function dataRows(page: Page) {
  return page.locator('table[aria-label="데이터셋 목록"] tbody tr:not([aria-hidden="true"])');
}

/** 본문 스크롤 상자(<main>)의 scrollTop 을 바꾼다 */
async function scrollMain(page: Page, to: 'bottom' | 'top') {
  await page.locator('main').evaluate((el, where) => {
    el.scrollTop = where === 'bottom' ? el.scrollHeight : 0;
  }, to);
}

/**
 * 일정 시간 동안 대상이 계속 보이는지 — 한 번이라도 사라졌으면 실패한다.
 * 고정 대기 뒤 한 번만 보면 사라졌다 다시 그려진 경우를 놓치고, expect.poll 안에서 던지면 삼켜지므로 창 동안 기록한 뒤 단언한다.
 */
async function expectStaysVisible(locator: Locator, ms = 300) {
  const seen: boolean[] = [];
  const start = Date.now();
  await expect
    .poll(
      async () => {
        seen.push(await locator.isVisible());
        return Date.now() - start;
      },
      { intervals: [50], timeout: ms + 5_000 },
    )
    .toBeGreaterThanOrEqual(ms);
  expect(seen.every(Boolean)).toBe(true);
}

/** 그 행이 그려질 때까지 <main> 을 조금씩 내린다 — 처음에는 DOM 에 없는 행을 스크롤로 불러오는 흐름 */
async function scrollToRow(page: Page, n: number) {
  const row = rowNamed(page, n);
  await expect(async () => {
    if ((await row.count()) === 0) {
      await page.locator('main').evaluate((el) => {
        el.scrollTop += 400;
      });
    }
    await expect(row).toBeVisible({ timeout: 300 });
  }).toPass({ timeout: 10_000 });
  await row.scrollIntoViewIfNeeded();
  return row;
}

// 가상화는 스크롤 상자 기하(@layout)와 초점 이동·복원(@input)을 보는 테스트라 happy-dom 으로 옮길 수 없다
test.describe('데이터셋 목록 — 행 가상화 (WD-1415)', { tag: ['@layout', '@input'] }, () => {
  test('100행이면 화면 근처 행만 DOM 에 두고 aria-rowcount 로 전체 행 수를 알린다', async ({ authenticatedPage: page }) => {
    await openList(page, 100, 100);
    const n = await dataRows(page).count();
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(60);
    // 머리 행 1 + 데이터 100
    await expect(page.getByRole('table', { name: '데이터셋 목록' })).toHaveAttribute('aria-rowcount', '101');
    // 각 데이터 행은 전체 중 자기 위치(aria-rowindex, 머리 행이 1)를 갖는다
    await expect(dataRows(page).first()).toHaveAttribute('aria-rowindex', '2');
  });

  test('본문을 맨 아래로 내리면 마지막 행이, 다시 올리면 첫 행이 보인다', async ({ authenticatedPage: page }) => {
    await openList(page, 100, 100);
    await scrollMain(page, 'bottom');
    await expect(rowNamed(page, 100)).toBeVisible();
    await expect(rowNamed(page, 100)).toHaveAttribute('aria-rowindex', '101');
    expect(await dataRows(page).count()).toBeLessThan(60);
    await scrollMain(page, 'top');
    await expect(rowNamed(page, 1)).toBeVisible();
  });

  test('스크롤로 불러온 행(데이터셋 60)의 호버 툴바 「미리보기」가 열리고 닫힌다', async ({ authenticatedPage: page }) => {
    await openList(page, 100, 100);
    // 처음 화면에는 없는 행이다
    await expect(rowNamed(page, 60)).toHaveCount(0);
    const row = await scrollToRow(page, 60);
    await row.hover();
    await row.getByRole('button', { name: '미리보기' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '미리보기: 데이터셋 60' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('초점이 있는 행은 화면 밖으로 스크롤해도 DOM 에 남아 초점을 잃지 않는다', async ({ authenticatedPage: page }) => {
    await openList(page, 100, 100);
    const link = page.getByRole('link', { name: '데이터셋 1', exact: true });
    await link.focus();
    await expect(link).toBeFocused();
    await scrollMain(page, 'bottom');
    await expect(rowNamed(page, 100)).toBeVisible();
    // 가운데 행은 빠졌지만 초점 행은 남는다
    await expect(rowNamed(page, 30)).toHaveCount(0);
    await expect(link).toBeAttached();
    await expect(link).toBeFocused();
  });

  test('본문 스크롤바를 누르듯 표 밖 pointerdown 이 와도 초점이 행 안에 남아 있으면 그 행은 DOM 에 남는다 (WD-1415 리뷰 후속)', async ({ authenticatedPage: page }) => {
    await openList(page, 100, 100);
    const link = page.getByRole('link', { name: '데이터셋 1', exact: true });
    await link.focus();
    await expect(link).toBeFocused();
    // Chrome 은 <main> 스크롤바를 눌러도 blur 를 내지 않는다 — 초점은 그대로 두고 표 밖 pointerdown 만 보낸다
    await page.locator('main').evaluate((el) => {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
    });
    await scrollMain(page, 'bottom');
    await expect(rowNamed(page, 100)).toBeVisible();
    await expect(rowNamed(page, 30)).toHaveCount(0);
    await expect(link).toBeAttached();
    await expect(link).toBeFocused();
  });

  test('스크롤로 불러온 행에서 삭제하면 그 데이터셋 DELETE 가 나가고 완료 안내가 뜬다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/datasets/60/references', {
      pipelines: [], dashboards: [], hiddenDashboardCount: 0, proactiveJobs: [], triggers: [],
    });
    const { requests } = await mockApi(page, 'DELETE', '/api/v1/datasets/60', {}, { capture: true });
    await openList(page, 100, 100);
    const row = await scrollToRow(page, 60);
    await row.getByRole('button', { name: '삭제' }).click();
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제' });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByText(/데이터셋 "데이터셋 60".*삭제되었습니다/)).toBeVisible();
    expect(requests.map((r) => r.url.pathname)).toEqual(['/api/v1/datasets/60']);
  });

  test('스크롤한 뒤 정렬을 바꾸면 맨 위로 돌아가 첫 행이 빈 칸 없이 보인다', async ({ authenticatedPage: page }) => {
    await openList(page, 100, 100);
    await scrollMain(page, 'bottom');
    await expect(rowNamed(page, 100)).toBeVisible();
    await page.getByRole('columnheader', { name: /이름/ }).getByRole('button').click();
    await expect.poll(() => page.locator('main').evaluate((el) => el.scrollTop)).toBe(0);
    await expect(rowNamed(page, 1)).toBeVisible();
    // tbody 첫 줄이 위쪽 spacer 가 아니라 실제 첫 행이다
    await expect(page.locator('table[aria-label="데이터셋 목록"] tbody tr').first()).toHaveAttribute('aria-rowindex', '2');
  });

  test('스크롤한 뒤 다음 쪽으로 가면 맨 위로 돌아가 그 쪽 첫 행이 빈 칸 없이 보인다', async ({ authenticatedPage: page }) => {
    await mockCommon(page);
    await mockList(page, (size) => size, 200);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/data/datasets?size=100');
    await expect(rowNamed(page, 1)).toBeVisible();
    await scrollMain(page, 'bottom');
    await expect(rowNamed(page, 100)).toBeVisible();
    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect(rowNamed(page, 101)).toBeVisible();
    await expect.poll(() => page.locator('main').evaluate((el) => el.scrollTop)).toBe(0);
    await expect(page.locator('table[aria-label="데이터셋 목록"] tbody tr').first()).toHaveAttribute('aria-rowindex', '2');
  });

  test('처음에 본문이 넘치지 않던 화면에서 행이 100개로 늘어도 <main> 스크롤로 뒤 행이 그려진다', async ({
    authenticatedPage: page,
  }) => {
    // 키 큰 화면 + 35행(가상화 대상이지만 <main> 이 아직 넘치지 않음) — 스크롤 상자를 문서로 잘못 잡아 두면 이후 <main> 스크롤을 못 듣는다(리뷰).
    // 다음 쪽으로 행 수를 바꾼다 — 쪽 이동은 이전 행을 둔 채(placeholder) 새 결과로 바뀌어 행 목록이 다시 마운트되지 않는 흐름이다.
    await mockCommon(page);
    await mockList(page, (_size, pageNo) => (pageNo === 0 ? 35 : 100), 200);
    await page.setViewportSize({ width: 1440, height: 4000 });
    await page.goto('/data/datasets?size=100');
    await expect(rowNamed(page, 35)).toBeVisible();
    expect(await page.locator('main').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);

    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect(rowNamed(page, 101)).toBeVisible();
    await expect(page.getByRole('table', { name: '데이터셋 목록' })).toHaveAttribute('aria-rowcount', '101');
    // 마지막 행(200)은 늘 그려 두므로 그 앞 행(195)으로 창이 따라오는지 본다
    await expect(rowNamed(page, 195)).toHaveCount(0);
    await scrollMain(page, 'bottom');
    await expect(rowNamed(page, 195)).toBeVisible();
  });

  test('상세로 갔다가 뒤로 오면(캐시된 목록, 스켈레톤 없이 한 번에 마운트) 맨 아래 행까지 스크롤로 그려진다', async ({
    authenticatedPage: page,
  }) => {
    // 리뷰(Critical): tbody 와 행 목록이 같은 커밋에 마운트되면 자식 layout effect 가 부모 tbody ref 보다 먼저 돌아
    // 스크롤 상자를 못 찾고, 첫 창 밖 행이 비어 있던 문제. 상세 모킹을 먼저 걸고 목록 모킹이 그 위를 덮는다.
    await setupDatasetDetailMocks(page, 1);
    await openList(page, 100, 100);
    await page.getByRole('link', { name: '데이터셋 1', exact: true }).click();
    await expect(page).toHaveURL(/\/data\/datasets\/1(\?|$)/);
    // 상세가 실제로 그려져 목록이 언마운트될 때까지 기다린다(지연 로딩 중에는 목록이 그대로 남는다)
    await expect(page.getByRole('table', { name: '데이터셋 목록' })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('데이터셋 관리');
    await page.goBack();
    await expect(page).toHaveURL(/\/data\/datasets\?size=100/);
    // 캐시된 목록이라 스켈레톤(aria-busy) 없이 바로 행이 보인다
    await expect(rowNamed(page, 1)).toBeVisible();
    await expect(page.getByRole('table', { name: '데이터셋 목록' })).not.toHaveAttribute('aria-busy', 'true');
    // 첫·마지막 행은 늘 그려 두므로(키보드 역방향 이동) 마지막 바로 앞 행으로 창이 따라오는지 본다
    await expect(rowNamed(page, 95)).toHaveCount(0);
    await scrollMain(page, 'bottom');
    await expect(rowNamed(page, 95)).toBeVisible();
  });

  test('표 아래(페이지네이션)에서 Shift+Tab 하면 마지막 행으로 가고, 계속 누르면 거꾸로 행을 따라 올라간다', async ({
    authenticatedPage: page,
  }) => {
    // 리뷰: 가상화로 26~100번째 행이 DOM 에 없어 역방향 키보드로 닿지 않던 접근성 회귀
    await openList(page, 100, 100);
    await page.getByRole('combobox', { name: '페이지당' }).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(rowNamed(page, 100).locator(':focus')).toHaveCount(1);
    // 데이터셋 90 행에 초점이 닿을 때까지 거꾸로 이동(행마다 초점 자리 5~6개)
    const focusedRowIndex = () =>
      page.evaluate(() => Number(document.activeElement?.closest('tr')?.getAttribute('aria-rowindex') ?? -1));
    let idx = await focusedRowIndex();
    for (let i = 0; i < 120 && idx > 91; i++) {
      await page.keyboard.press('Shift+Tab');
      const next = await focusedRowIndex();
      // 행을 건너뛰지 않고 한 줄씩 올라간다
      expect(idx - next).toBeLessThanOrEqual(1);
      idx = next;
    }
    expect(idx).toBe(91);
    await expect(rowNamed(page, 90)).toBeVisible();
  });

  test('스크롤로 불러온 행의 삭제 확인 창은 본문을 맨 위로 올려도 남고, 닫으면 초점이 그 행의 「삭제」로 돌아간다', async ({
    authenticatedPage: page,
  }) => {
    // 리뷰: 초점이 포털(대화상자)로 나가면 그 행이 범위에서 빠져 대화상자가 사라지던 문제
    await mockApi(page, 'GET', '/api/v1/datasets/60/references', {
      pipelines: [], dashboards: [], hiddenDashboardCount: 0, proactiveJobs: [], triggers: [],
    });
    await openList(page, 100, 100);
    const row = await scrollToRow(page, 60);
    await row.getByRole('button', { name: '삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await scrollMain(page, 'top');
    // 대화상자가 열려 있으면 바깥은 aria-hidden 이라 역할 대신 DOM 으로 첫 행이 다시 그려졌는지 본다
    await expect(page.locator('tbody tr[aria-rowindex="2"]')).toBeAttached();
    await expect(page.locator('tbody tr[aria-rowindex="40"]')).toHaveCount(0);
    await expectStaysVisible(dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(rowNamed(page, 60).getByRole('button', { name: '삭제' })).toBeFocused();
  });

  test('마우스 클릭이 초점을 주지 않는 브라우저처럼 초점이 없어도, 삭제 확인 창을 연 행은 본문을 올려도 남는다', async ({
    authenticatedPage: page,
  }) => {
    // 리뷰 후속: Safari·macOS Firefox 는 클릭으로 초점을 주지 않아 focusin 으로는 행이 붙들리지 않는다 — 열린 대화상자 트리거(aria-expanded)로 지킨다
    await mockApi(page, 'GET', '/api/v1/datasets/60/references', {
      pipelines: [], dashboards: [], hiddenDashboardCount: 0, proactiveJobs: [], triggers: [],
    });
    await openList(page, 100, 100);
    const row = await scrollToRow(page, 60);
    await row.getByRole('button', { name: '삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    // 초점을 어디에도 두지 않은 상태를 만든다(body)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await scrollMain(page, 'top');
    await expect(page.locator('tbody tr[aria-rowindex="2"]')).toBeAttached();
    // 데이터셋 60 = index 59 → aria-rowindex 61(머리글 줄이 1)
    await expect(page.locator('tbody tr[aria-rowindex="61"]')).toBeAttached();
    await expect(dialog).toBeVisible();
  });

  test('행 높이 추정값(49px)이 실제 행 높이와 맞는다 — 잰 값이 쌓이기 전 스크롤 복원 위치가 어긋나지 않게', async ({
    authenticatedPage: page,
  }) => {
    await openList(page, 100, 100);
    const box = await page.locator('tbody tr[aria-rowindex="2"]').boundingBox();
    expect(box).not.toBeNull();
    expect(Math.abs((box?.height ?? 0) - 49)).toBeLessThanOrEqual(2);
  });

  test('스크롤로 불러온 행의 미리보기 시트를 연 채 맨 위로 올렸다 닫아도 초점이 그 행의 「미리보기」로 돌아간다', async ({
    authenticatedPage: page,
  }) => {
    await openList(page, 100, 100);
    const row = await scrollToRow(page, 60);
    await row.hover();
    await row.getByRole('button', { name: '미리보기' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await scrollMain(page, 'top');
    await expectStaysVisible(dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(rowNamed(page, 60).getByRole('button', { name: '미리보기' })).toBeFocused();
  });

  test('초점 행은 위치가 아니라 데이터셋으로 기억한다 — 재조회로 순서가 바뀌어도 그 데이터셋 행이 남는다', async ({
    authenticatedPage: page,
  }) => {
    // 즐겨찾기를 누르면 목록을 다시 받는데, 이때 순서가 뒤집혀 데이터셋 40 이 61번째(index 60)로 간다
    await mockCommon(page);
    let reversed = false;
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/40/favorite',
      async (route) => {
        reversed = true;
        await route.fulfill({ json: { favorited: true } });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/datasets',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const list = createDatasets(100);
        await route.fulfill({ json: createPageResponse(reversed ? list.reverse() : list, { size: 100 }) });
      },
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/data/datasets?size=100');
    await expect(rowNamed(page, 1)).toBeVisible();
    const row = await scrollToRow(page, 40);
    const star = row.getByRole('button', { name: '데이터셋 40 즐겨찾기 추가' });
    await star.click();
    await expect(star).toBeFocused();
    // 순서가 뒤집힌 새 목록이 그려질 때까지
    await expect(rowNamed(page, 40)).toHaveAttribute('aria-rowindex', '62');
    await scrollMain(page, 'top');
    await expect(rowNamed(page, 100)).toBeVisible();
    await expect(rowNamed(page, 40)).toBeAttached();
    await expect(rowNamed(page, 40).getByRole('button', { name: /즐겨찾기/ })).toBeFocused();
  });

  test('오프라인 안내처럼 실제 행 대신 다른 줄을 그릴 때는 aria-rowcount·aria-rowindex 를 두지 않는다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    // 리뷰: 이전 쪽 100행이 placeholder 로 남아 있는데 표는 오프라인 안내 한 줄인데도 101행이라 알리던 문제
    await mockCommon(page);
    await mockList(page, (size) => size, 200);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/data/datasets?size=100');
    await expect(rowNamed(page, 1)).toBeVisible();
    const table = page.getByRole('table', { name: '데이터셋 목록' });
    await expect(table).toHaveAttribute('aria-rowcount', '101');
    await page.context().setOffline(true);
    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect(page.getByText('인터넷 연결이 없어 데이터셋 목록을 불러오지 못하고 있습니다.', { exact: false })).toBeVisible();
    await expect(table).not.toHaveAttribute('aria-rowcount', /.*/);
    await expect(table.locator('thead tr')).not.toHaveAttribute('aria-rowindex', /.*/);
    await page.context().setOffline(false);
    await expect(rowNamed(page, 101)).toBeVisible();
    await expect(table).toHaveAttribute('aria-rowcount', '101');
  });
});
