import type { Locator, Page } from '@playwright/test';

import { createDataset } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { expectWrapped } from '../../fixtures/long-name-layout';

/** 행의 칸 순서(0부터) — 생성일·작업 칸. 표 머리 순서가 바뀌면 여기만 고친다(WD-1581) */
const CREATED_CELL = 6;
const ACTION_CELL = 7;

/** 호버 툴바(미리보기·프로파일·내보내기 묶음) — 늘 있는 「프로파일」 버튼의 부모 */
function toolbarOf(row: Locator) {
  return row.getByRole('button', { name: '프로파일' }).locator('xpath=..');
}

/**
 * WD-1117: 데이터셋 목록 — 행 호버 툴바(미리보기·프로파일·내보내기)가 「삭제」 버튼을 덮지 않는다.
 * 툴바가 `absolute right-10` 이라 1440 폭에서 삭제 버튼과 12px 겹쳐, 삭제 버튼 왼쪽 끝을 누르면 내보내기가 열렸다.
 *
 * WD-1581: 기준 변경 — 툴바를 띄우지 않고 작업 칸(폭 9.75rem) 안의 흐름으로 둔다.
 * 호버해도 툴바가 생성일 칸(CREATED_CELL)을 덮지 않고, 모든 버튼이 작업 칸(ACTION_CELL) 안에 든다.
 */
test.describe('데이터셋 목록 — 호버 툴바와 삭제 버튼 겹침 (WD-1117)', { tag: ['@layout', '@input'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([createDataset({ id: 1, name: '고객 데이터셋' })]));
    await mockApi(page, 'GET', '/api/v1/datasets/1/references', {
      pipelines: [], dashboards: [], hiddenDashboardCount: 0, proactiveJobs: [], triggers: [],
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1/export/estimate', {
      rowCount: 1, async: false, hasGeometryColumn: false, columns: [],
    });
  });

  async function hoverRow(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/data/datasets');
    const row = page.getByRole('row', { name: /고객 데이터셋/ });
    await expect(row).toBeVisible();
    await row.hover();
    return row;
  }

  test('툴바 오른쪽 끝이 삭제 버튼 왼쪽 끝을 넘지 않는다', async ({ authenticatedPage: page }) => {
    const row = await hoverRow(page);
    const toolbar = row.getByRole('button', { name: '내보내기' }).locator('xpath=..');
    await expect(toolbar).toHaveCSS('opacity', '1');
    const t = await toolbar.boundingBox();
    const d = await row.getByRole('button', { name: '삭제' }).boundingBox();
    expect(t && d).toBeTruthy();
    expect(t!.x + t!.width).toBeLessThanOrEqual(d!.x);
  });

  test('호버해도 툴바가 생성일 칸을 덮지 않고 생성일이 보인다', async ({ authenticatedPage: page }) => {
    const row = await hoverRow(page);
    const toolbar = toolbarOf(row);
    await expect(toolbar).toHaveCSS('opacity', '1');
    const t = await toolbar.boundingBox();
    const createdCell = row.getByRole('cell').nth(CREATED_CELL);
    const created = await createdCell.boundingBox();
    expect(t && created).toBeTruthy();
    expect(t!.x).toBeGreaterThanOrEqual(created!.x + created!.width);
    await expect(createdCell).toHaveText(/\d{4}-\d{2}-\d{2}/);
    // 행·생성일 칸을 locator 의 핸들로 좁혀, 표 구조가 바뀌어도 이 행의 생성일 칸만 판정한다
    const createdHandle = await createdCell.elementHandle();
    const hitInside = await page.evaluate(
      ([x, y, td]) => !!document.elementFromPoint(x as number, y as number)?.closest('td')?.isSameNode(td as Element),
      [created!.x + created!.width / 2, created!.y + created!.height / 2, createdHandle] as const,
    );
    expect(hitInside).toBe(true);
  });

  test('삭제 버튼은 32×32 이고 작업 칸 안에 있다', async ({ authenticatedPage: page }) => {
    const row = await hoverRow(page);
    const toolbar = toolbarOf(row);
    await expect(toolbar).toHaveCSS('opacity', '1');
    const t = await toolbar.boundingBox();
    const d = await row.getByRole('button', { name: '삭제' }).boundingBox();
    const cell = await row.getByRole('cell').nth(ACTION_CELL).boundingBox();
    expect(t && d && cell).toBeTruthy();
    expect(Math.abs(d!.width - 32)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(d!.height - 32)).toBeLessThanOrEqual(0.5);
    for (const b of [t!, d!]) {
      expect(b.x).toBeGreaterThanOrEqual(cell!.x);
      expect(b.x + b.width).toBeLessThanOrEqual(cell!.x + cell!.width + 0.5);
    }
  });

  test('삭제 버튼 왼쪽 끝(x=2)을 눌러도 삭제 확인이 열린다', async ({ authenticatedPage: page }) => {
    const row = await hoverRow(page);
    await row.getByRole('button', { name: '삭제' }).click({ position: { x: 2, y: 16 } });
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expect(page.getByText('데이터 내보내기')).toHaveCount(0);
  });
});

/**
 * WD-1117 리뷰 후속: 삭제 권한이 없으면 「삭제」 버튼이 없어 묶음 폭이 0 이 된다.
 * 이때 툴바가 right-full 기준이면 생성일 칸을 통째로 덮고, 표 스크롤 상자 밖으로 잘릴 수도 있었다.
 * WD-1581 부터 툴바는 작업 칸 안 흐름(flex justify-end)이라, 삭제 버튼이 없어도 칸 오른쪽 끝에 붙고 생성일을 덮지 않는지 지킨다.
 */
test.describe('데이터셋 목록 — 삭제 권한 없는 사용자의 호버 툴바 (WD-1117 후속)', { tag: ['@layout', '@input'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page, ['dataset:read']);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([createDataset({ id: 1, name: '고객 데이터셋' })]));
  });

  async function hoverRow(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/data/datasets');
    const row = page.getByRole('row', { name: /고객 데이터셋/ });
    await expect(row).toBeVisible();
    await row.hover();
    return row;
  }

  test('삭제 버튼은 없고 툴바는 호버하면 보인다', async ({ authenticatedPage: page }) => {
    const row = await hoverRow(page);
    await expect(row.getByRole('button', { name: '삭제' })).toHaveCount(0);
    const toolbar = toolbarOf(row);
    await expect(toolbar).toHaveCSS('opacity', '1');
  });

  test('툴바가 표 스크롤 상자 안에 완전히 들어 있고 생성일 칸을 통째로 덮지 않는다', async ({ authenticatedPage: page }) => {
    const row = await hoverRow(page);
    const toolbar = toolbarOf(row);
    await expect(toolbar).toHaveCSS('opacity', '1');
    const t = await toolbar.boundingBox();
    const box = await page.locator('[data-slot=table-container]').boundingBox();
    const created = await row.getByRole('cell').nth(CREATED_CELL).boundingBox();
    const actionCell = await row.getByRole('cell').nth(ACTION_CELL).boundingBox();
    expect(t && box && created && actionCell).toBeTruthy();
    expect(t!.x).toBeGreaterThanOrEqual(box!.x);
    expect(t!.x + t!.width).toBeLessThanOrEqual(box!.x + box!.width);
    // WD-1581: 작업 칸 안 흐름 배치 — 생성일 칸을 조금도 덮지 않고, 버튼은 칸 오른쪽 끝에 붙는다(justify-end)
    expect(t!.x).toBeGreaterThanOrEqual(created!.x + created!.width);
    expect(actionCell!.x + actionCell!.width - (t!.x + t!.width)).toBeLessThanOrEqual(16);
  });

  test('툴바 버튼 가운데를 누르면 그 버튼이 눌린다', async ({ authenticatedPage: page }) => {
    const row = await hoverRow(page);
    const btn = row.getByRole('button', { name: '프로파일' });
    await expect(btn).toBeVisible();
    const b = await btn.boundingBox();
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'),
      [b!.x + b!.width / 2, b!.y + b!.height / 2],
    );
    // WD-1647: 행 버튼 접근 이름은 「<데이터셋 이름> 프로파일」
    expect(hit).toMatch(/ 프로파일$/);
  });
});

/**
 * WD-1581: 작업 칸 경계 — 키보드 초점, 내보내기·삭제 권한 없음, 긴 이름, 좁은 폭.
 * 툴바가 칸 안 흐름이라 어떤 조합에서도 생성일을 덮거나 표 밖으로 넘치지 않아야 한다.
 */
test.describe('데이터셋 목록 — 행 작업 칸 경계 (WD-1581)', { tag: ['@layout', '@input'] }, () => {
  async function setup(
    page: Page,
    opts: { name?: string; exportAllowed?: boolean; perms?: string[]; width?: number } = {},
  ) {
    const name = opts.name ?? '고객 데이터셋';
    await grantDatasetPermissions(page, opts.perms);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(
      page,
      'GET',
      '/api/v1/datasets',
      createPageResponse([createDataset({ id: 1, name, exportAllowed: opts.exportAllowed ?? true })]),
    );
    await page.setViewportSize({ width: opts.width ?? 1440, height: 900 });
    await page.goto('/data/datasets');
    const row = page.getByRole('row').filter({ hasText: name.slice(0, 10) });
    await expect(row).toBeVisible();
    return row;
  }

  test('마우스를 떼면 세 버튼이 사라지고 Tab 으로 미리보기에 오면 다시 보인다', async ({ authenticatedPage: page }) => {
    const row = await setup(page);
    const toolbar = toolbarOf(row);
    await row.hover();
    await expect(toolbar).toHaveCSS('opacity', '1');
    await page.mouse.move(0, 0);
    await expect(toolbar).toHaveCSS('opacity', '0');
    await expect(row.getByRole('button', { name: '삭제' })).toBeVisible();

    // 키보드 Tab 으로만 미리보기 버튼에 도달(호버 없이 focus-within 으로 보여야 한다)
    let reached = false;
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
      // WD-1647: 행 버튼 접근 이름은 「<데이터셋 이름> 미리보기」라 끝이 「 미리보기」인 것으로 찾는다
      if (label?.endsWith(' 미리보기')) {
        reached = true;
        break;
      }
    }
    expect(reached).toBe(true);
    await expect(toolbar).toHaveCSS('opacity', '1');
  });

  test('내보내기 불가면 내보내기 버튼이 없고 나머지는 오른쪽 정렬', async ({ authenticatedPage: page }) => {
    const row = await setup(page, { exportAllowed: false });
    await row.hover();
    await expect(row.getByRole('button', { name: '내보내기' })).toHaveCount(0);
    const toolbar = toolbarOf(row);
    await expect(toolbar).toHaveCSS('opacity', '1');
    const t = await toolbar.boundingBox();
    const d = await row.getByRole('button', { name: '삭제' }).boundingBox();
    const cell = await row.getByRole('cell').nth(ACTION_CELL).boundingBox();
    expect(t && d && cell).toBeTruthy();
    expect(cell!.x + cell!.width - (d!.x + d!.width)).toBeLessThanOrEqual(16);
    expect(t!.x + t!.width).toBeLessThanOrEqual(d!.x);
  });

  test('조회 권한·내보내기 불가에서도 생성일을 덮지 않는다', async ({ authenticatedPage: page }) => {
    const row = await setup(page, { exportAllowed: false, perms: ['dataset:read'] });
    await row.hover();
    const toolbar = toolbarOf(row);
    await expect(toolbar).toHaveCSS('opacity', '1');
    const t = await toolbar.boundingBox();
    const created = await row.getByRole('cell').nth(CREATED_CELL).boundingBox();
    expect(t && created).toBeTruthy();
    expect(t!.x).toBeGreaterThanOrEqual(created!.x + created!.width);
  });

  test('긴 이름도 1440 폭에서 표 밖으로 넘치지 않는다', async ({ authenticatedPage: page }) => {
    const row = await setup(page, { name: '가'.repeat(200) });
    await row.hover();
    const container = page.locator('[data-slot=table-container]');
    await expectWrapped(container);
    const box = await container.boundingBox();
    const cell = await row.getByRole('cell').nth(ACTION_CELL).boundingBox();
    expect(box && cell).toBeTruthy();
    expect(cell!.x + cell!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
  });

  test('390px 에서는 표가 가로 스크롤되고 끝까지 밀면 작업 버튼이 보인다', async ({ authenticatedPage: page }) => {
    const row = await setup(page, { width: 390 });
    const container = page.locator('[data-slot=table-container]');
    const dims = await container.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    expect(dims.sw).toBeGreaterThan(dims.cw);
    await container.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await row.hover();
    const d = await row.getByRole('button', { name: '삭제' }).boundingBox();
    const box = await container.boundingBox();
    expect(d && box).toBeTruthy();
    expect(d!.x).toBeGreaterThanOrEqual(box!.x);
    expect(d!.x + d!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
  });
});

/** WD-1117 리뷰 후속: 호버 묶음 래퍼(inline-flex)가 행 높이를 키우지 않는다. */
test('삭제 권한이 있어도 행 높이는 PR #1446 이전 값과 같다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([createDataset({ id: 1, name: '고객 데이터셋' })]));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/data/datasets');
  const row = page.getByRole('row', { name: /고객 데이터셋/ });
  await expect(row).toBeVisible();
  const b = await row.boundingBox();
  expect(Math.abs(b!.height - ROW_HEIGHT_BEFORE)).toBeLessThanOrEqual(1);
});

// 측정값(PR #1446 이전, 1440×900, 삭제 권한 있음)
const ROW_HEIGHT_BEFORE = 48.5;
