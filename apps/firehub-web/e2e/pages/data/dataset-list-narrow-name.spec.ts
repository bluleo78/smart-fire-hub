import type { Page } from '@playwright/test';

import { createDatasets } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetMocks } from '../../fixtures/dataset.fixture';
import {
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  measureCellInnerWidth,
} from '../../fixtures/table-layout';

/**
 * 데이터셋 목록 — 좁은 폭에서 짧은 이름이 잘리지 않아야 한다 (WD-2045)
 * - 고정 폭 칸들이 자리를 다 차지해 좁은 화면에서 이름 칸만 줄었다. 표 상자가 좁으면 카테고리 열을 숨겨 그 폭을 이름에 준다.
 * - 폭·열 숨김을 재는 시험이라 @layout.
 */
test.describe('데이터셋 목록 좁은 폭 이름 칸 (WD-2045)', { tag: '@layout' }, () => {
  const NAMES = ['화재 출동', '점검 결과'];
  const CATEGORY = '소방 출동';

  /** 같은 카테고리를 가진 주어진 이름의 목록을 연다(나중에 등록한 route 가 우선) */
  async function open(page: Page, width: number, names: string[]) {
    await page.setViewportSize({ width, height: 800 });
    await setupDatasetMocks(page);
    const datasets = createDatasets(names.length).map((dataset, i) => ({
      ...dataset,
      name: names[i],
      category: { id: 1, name: CATEGORY, description: null },
    }));
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(datasets));
    await page.goto('/data/datasets');
  }

  /** 데이터셋 목록 표 */
  const table = (page: Page) => page.getByRole('table', { name: '데이터셋 목록' });

  /** 데이터셋 목록 표의 가로 스크롤 컨테이너 */
  const scroller = (page: Page) => page.locator('[data-slot="table-container"]').filter({ has: table(page) });

  for (const width of [1024, 768]) {
    test(`${width}px 에서 짧은 이름이 잘리지 않고 표가 넘치지 않는다`, async ({ authenticatedPage: page }) => {
      await open(page, width, NAMES);

      for (const name of NAMES) {
        await expectValueNotTruncated(page.getByRole('link', { name }));
      }
      const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: NAMES[0] }) });
      await expectTableFits(row.getByRole('cell').last());
      // 숨은 칸은 접근성 트리에 없다
      await expect(page.getByRole('columnheader', { name: '카테고리' })).toHaveCount(0);
      const values = table(page).getByText(CATEGORY, { exact: true });
      await expect(values).toHaveCount(NAMES.length);
      for (const value of await values.all()) {
        await expect(value).toBeHidden();
      }
    });
  }

  test('390px 에서 가로로 스크롤되고 짧은 이름은 잘리지 않으며 끝까지 밀면 삭제 버튼이 보인다', async ({
    authenticatedPage: page,
  }) => {
    // 삭제 버튼은 dataset:delete 권한이 있어야 그려진다(기본 인증 fixture 는 권한이 없다)
    await grantDatasetPermissions(page);
    await open(page, 390, NAMES);

    // 이름이 줄어드는 대신 표가 가로로 넘쳐 스크롤된다
    for (const name of NAMES) {
      await expectValueNotTruncated(page.getByRole('link', { name }));
    }
    const container = scroller(page);
    await expect.poll(() => container.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);

    await container.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    const button = page.getByRole('button', { name: `${NAMES[0]} 삭제` });
    await expect(button).toBeVisible();
    const box = (await button.boundingBox())!;
    const bounds = (await container.boundingBox())!;
    expect(box.x, '삭제 버튼 왼쪽 끝이 컨테이너 밖').toBeGreaterThanOrEqual(bounds.x - 1);
    expect(box.x + box.width, '삭제 버튼 오른쪽 끝이 컨테이너 밖').toBeLessThanOrEqual(bounds.x + bounds.width + 1);
  });

  test('390px 에서 100자 이름은 이름 칸을 최소 폭보다 넓히지 않는다', async ({ authenticatedPage: page }) => {
    const longName = '가'.repeat(100);
    await open(page, 390, [longName]);

    const link = page.getByRole('link', { name: longName });
    const inner = await measureCellInnerWidth(link);
    // 최소 폭 8rem(128px) 에서 칸 좌우 여백 1rem(16px) 을 뺀 값
    expect(Math.abs(inner - 112), `이름 칸 안쪽 폭 ${inner}px 과 112px 의 차이`).toBeLessThanOrEqual(1);
    await expectLongValueTruncated(link, longName);
  });

  test('1280px 에서는 카테고리 열이 그대로 보인다', async ({ authenticatedPage: page }) => {
    await open(page, 1280, NAMES);

    await expect(page.getByRole('columnheader', { name: '카테고리' })).toBeVisible();
    await expect(table(page).getByText(CATEGORY, { exact: true }).first()).toBeVisible();
  });

  test('1280px 창에서도 표 상자가 58rem 보다 좁아지면 카테고리 열을 숨기고 넓으면 보인다', async ({
    authenticatedPage: page,
  }) => {
    await open(page, 1280, NAMES);
    const header = page.getByRole('columnheader', { name: '카테고리' });
    const value = table(page).getByText(CATEGORY, { exact: true }).first();
    // AI 패널이 열려 창은 넓은데 표만 좁아진 상황 — 표 wrapper 폭만 줄인다
    const wrapper = page.locator('[class~="@container"]').filter({ has: table(page) });
    /** wrapper 안쪽 폭(테두리 제외, 컨테이너 쿼리가 보는 폭)을 px 로 맞춘다 */
    const setInnerWidth = (px: number) =>
      wrapper.evaluate((el: HTMLElement, width) => {
        el.style.boxSizing = 'content-box';
        el.style.width = `${width}px`;
      }, px);

    // 경계 58rem = 928px 바로 아래·위
    await setInnerWidth(927);
    await expect(header).toHaveCount(0);
    await expect(value).toBeHidden();

    await setInnerWidth(928);
    await expect(header).toBeVisible();
    await expect(value).toBeVisible();
  });

  test('좁은 종이로 인쇄할 때는 카테고리 열을 숨기지 않는다', async ({ authenticatedPage: page }) => {
    await open(page, 720, NAMES);
    const header = page.getByRole('columnheader', { name: '카테고리' });
    await expect(page.getByRole('link', { name: NAMES[0] })).toBeVisible();
    await expect(header).toHaveCount(0);

    await page.emulateMedia({ media: 'print' });
    await expect(header).toBeVisible();
    await expect(table(page).getByText(CATEGORY, { exact: true }).first()).toBeVisible();
  });

  test('1024px 에서 불러오는 중 스켈레톤 행의 보이는 칸 수가 머리글과 같다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await setupDatasetMocks(page);
    // 목록 응답을 붙잡아 스켈레톤 상태를 유지한다
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/v1/datasets',
      async (route) => {
        await held;
        await route.fallback();
      },
    );
    await page.goto('/data/datasets');

    // 스켈레톤 행은 aria-hidden 이라 역할이 아닌 선택자로 찾는다
    const firstSkeletonRow = table(page).locator('tbody tr[aria-hidden="true"]').first();
    await expect(firstSkeletonRow).toBeVisible();
    await expect(table(page).locator('thead th:visible')).toHaveCount(7);
    await expect(firstSkeletonRow.locator('td:visible')).toHaveCount(7);
    release();
  });

  test('1024px 에서 빈 목록도 표가 넘치지 않는다', async ({ authenticatedPage: page }) => {
    await open(page, 1024, []);

    await expect(page.getByText('데이터셋이 없습니다.')).toBeVisible();
    // 열이 하나 줄어도 colSpan 8 행이 표를 넘치게 하거나 머리글 오른쪽에 빈 띠를 만들지 않아야 한다
    const gap = () =>
      table(page).evaluate((el) => {
        const container = el.closest<HTMLElement>('[data-slot="table-container"]') as HTMLElement;
        const headers = [...el.querySelectorAll('thead th')].filter((th) => th.getClientRects().length > 0);
        const last = headers[headers.length - 1].getBoundingClientRect();
        return {
          overflow: container.scrollWidth - container.clientWidth,
          rightGap: Math.abs(container.getBoundingClientRect().right - last.right),
        };
      });
    await expect.poll(async () => (await gap()).overflow).toBeLessThanOrEqual(1);
    await expect.poll(async () => (await gap()).rightGap).toBeLessThanOrEqual(1);
  });
});
