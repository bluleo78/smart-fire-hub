import { createCategories, createColumn, createColumnStats, createDatasetDetail } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { readFocusStyle } from '../../fixtures/keyboard-focus';
import { expectWrapped } from '../../fixtures/long-name-layout';
import { expectOverflowRoom } from '../../fixtures/table-layout';

// (WD-1805) 「데이터」 탭 머리글의 통계 차트를 실제 브라우저에서 키보드로 여는 것과 초점 표시를 지킨다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 숫자 열(ID)·글자 열(이름) 두 개와 그 통계를 모킹해 「데이터」 탭을 연다.
 * @param extra 시험마다 더할 열·통계(WD-1831)
 */
async function setup(
  page: import('@playwright/test').Page,
  extra: { columns?: ReturnType<typeof createColumn>[]; stats?: ReturnType<typeof createColumnStats> } = {},
) {
  const columns = [
    createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true, columnOrder: 0 }),
    createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 1 }),
    ...(extra.columns ?? []),
  ];
  await mockApi(page, 'GET', '/api/v1/datasets/1', createDatasetDetail({ id: 1, rowCount: 3, columns }));
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await mockApi(page, 'GET', '/api/v1/datasets/1/stats', [...createColumnStats(), ...(extra.stats ?? [])]);
  await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
    columns,
    rows: Array.from({ length: 3 }, (_, i) => ({ id: i + 1, name: `name${i}` })),
    page: 0,
    size: 50,
    totalElements: 3,
    totalPages: 1,
  });
  await page.goto('/data/datasets/1');
  await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 10000 });
  await page.getByRole('tab', { name: '데이터' }).click();
  await expect(page.getByRole('button', { name: '행 1 수정' })).toBeVisible();
}

test.describe('데이터셋 데이터 탭 — 열 머리글 통계 차트', () => {
  test('열 머리글의 통계 차트를 키보드로 열고 닫아도 초점이 남는다 (WD-1805)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setup(page);
    const trigger = page.getByRole('button', { name: '이름 통계 보기' });
    await page.getByRole('button', { name: '이름', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '이름 통계' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '이름 통계' })).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('통계 버튼은 차트 자리를 그대로 쓰고, 초점 테두리가 차트 밖에 잘리지 않고 그려진다 (WD-1805)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setup(page);
    // 막대가 버튼을 꽉 채우는 숫자 열(ID)로 본다 — 안쪽 테두리는 같은 색 막대에 묻힌다
    const trigger = page.getByRole('button', { name: 'ID 통계 보기' });
    await page.getByRole('button', { name: 'ID', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(trigger).toBeFocused();

    // 버튼이 돼도 자리는 차트 그대로 — 높이 20px, 칸 안쪽 폭 전체
    const size = await trigger.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      widthGap: Math.abs(el.getBoundingClientRect().width - el.parentElement!.clientWidth),
    }));
    expect(size.height).toBe(20);
    expect(size.widthGap).toBeLessThanOrEqual(1);

    const focus = await readFocusStyle(trigger);
    expect([focus.outlineStyle, focus.outlineWidth, focus.outlineOffset]).toEqual(['solid', '2px', '2px']);
    // 테두리는 버튼 밖 4px(offset 2 + width 2)까지 뻗는다
    await expectOverflowRoom(trigger, 4, '초점 테두리 여백');
  });

  test('좁은 날짜 열도 통계 창에서는 최소·최대가 잘리지 않는다 (WD-1831)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const min = '2026-01-01 00:00:00.123456';
    const max = '2026-12-31 23:59:59.123456';
    await setup(page, {
      columns: [createColumn({ id: 3, columnName: 'updated_at', displayName: '수정 시각', dataType: 'TIMESTAMP', isPrimaryKey: false, columnOrder: 2 })],
      stats: [{ columnName: 'updated_at', dataType: 'TIMESTAMP', totalCount: 3, nullCount: 0, nullPercent: 0, distinctCount: 3, minValue: min, maxValue: max, avgValue: null, topValues: [], sampled: false }],
    });

    // 머리글의 범위 글은 열 폭에 잘려 있다 — 창에서 전체 값을 봐야 하는 전제
    const trigger = page.getByRole('button', { name: /^수정 시각 통계 보기/ });
    expect(await trigger.getByText(`${min} ~ ${max}`).evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

    await trigger.click();
    const dialog = page.getByRole('dialog', { name: '수정 시각 통계' });
    for (const [label, value] of [['Min', min], ['Max', max]]) {
      const cell = dialog.getByText(label, { exact: true }).locator('xpath=following-sibling::*[1]');
      await expect(cell).toHaveText(value);
      await expect(cell).toBeVisible();
      await expectWrapped(cell);
    }
    // 긴 값이 창을 옆으로 밀어내지도 않는다
    await expectWrapped(dialog);
  });

  test('그릴 값이 없는 열의 통계 버튼도 표시가 보이고 높이가 같다 (WD-1831)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setup(page, {
      columns: [createColumn({ id: 3, columnName: 'memo', displayName: '메모', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 2 })],
      stats: [{ columnName: 'memo', dataType: 'TEXT', totalCount: 3, nullCount: 3, nullPercent: 100, distinctCount: 0, minValue: null, maxValue: null, avgValue: null, topValues: [], sampled: false }],
    });

    const trigger = page.getByRole('button', { name: '메모 통계 보기', exact: true });
    const emptyMark = trigger.getByText('-', { exact: true });
    await expect(emptyMark).toBeVisible();
    // 빈 표시가 붙어도 막대가 있는 열(ID)과 머리글 높이가 같다 — 버튼은 높이가 고정이라 안쪽 표시도 함께 잰다
    for (const el of [emptyMark, trigger, page.getByRole('button', { name: 'ID 통계 보기', exact: true })]) {
      expect(await el.evaluate((node) => node.getBoundingClientRect().height)).toBe(20);
    }

    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '메모 통계' })).toBeVisible();
  });
});
