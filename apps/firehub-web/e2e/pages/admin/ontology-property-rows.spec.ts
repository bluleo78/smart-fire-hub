import type { Page } from '@playwright/test';

import { createLargeOntologySchema } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit';

/**
 * (WD-1742) 속성이 많은 타입의 편집기는 앞 행부터 나눠 그리고, 남은 자리는 빈 상자로 잡는다.
 * 판정 근거: 빈 상자 높이가 실제 행 높이와 맞는지(추가 폼 자리)는 happy-dom 이 잴 수 없다 — E2E(@layout).
 */

const PROPERTY_COUNT = 45;

/** 행 수가 바뀐 순간의 기록 — 어느 타입의 행이 몇 개였고 추가 폼이 인스펙터 위에서 얼마나 떨어졌는지. */
type RowSample = { label: string; count: number; formTop: number };
type RecorderWindow = Window & { __rowSamples: RowSample[] };

/** 속성 45개짜리 타입(Type7·Type8)을 가진 모델 화면을 열고 수정 모드로 들어간다. */
async function openModelEditor(page: Page) {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  const schema = createLargeOntologySchema(8, PROPERTY_COUNT);
  await mockApi(page, 'GET', '/api/v1/ontology', schema);
  await mockApi(page, 'GET', '/api/v1/ontology/1', schema);
  const toggle = page.getByRole('button', { name: '수정 모드' });
  await gotoUntilReady(page, '/knowledge-graph/model', toggle);
  await toggle.click();
  await expect(page.getByTestId('model-inspector')).toBeVisible();
}

/**
 * 속성 행 개수가 바뀔 때마다 기록한다. switchTo 를 주면 첫 행이 나타난 순간(나머지를 채우기 전) 그 타입 항목을 누른다 —
 * 관찰자 콜백은 마이크로태스크라 전환(transition) 렌더보다 먼저 돈다.
 */
async function recordRows(page: Page, switchTo?: number) {
  await page.evaluate((nextTypeId) => {
    const samples: RowSample[] = [];
    (window as unknown as RecorderWindow).__rowSamples = samples;
    let switched = false;
    new MutationObserver(() => {
      const rows = document.querySelectorAll('[data-testid^="property-row-"]');
      const form = document.querySelector('[data-testid="add-property-form"]');
      const inspector = document.querySelector('[data-testid="entity-inspector"]');
      if (rows.length === 0 || !form || !inspector) return;
      const label = rows[0].querySelector('input')?.getAttribute('aria-label') ?? '';
      const last = samples.at(-1);
      if (last && last.label === label && last.count === rows.length) return;
      samples.push({
        label,
        count: rows.length,
        formTop: form.getBoundingClientRect().top - inspector.getBoundingClientRect().top,
      });
      if (nextTypeId !== undefined && !switched) {
        switched = true;
        document.querySelector<HTMLElement>(`[data-testid="outline-entity-${nextTypeId}"]`)?.click();
      }
    }).observe(document.body, { childList: true, subtree: true });
  }, switchTo);
}

const readSamples = (page: Page) => page.evaluate(() => (window as unknown as RecorderWindow).__rowSamples);

test.describe('지식 모델 속성 행 나눠 그리기 (WD-1742)', { tag: '@layout' }, () => {
  for (const rootFontSize of [16, 20]) {
    test(`속성 45개 타입을 고르면 앞 행부터 나눠 그리고 추가 폼 자리는 움직이지 않는다 — 글꼴 ${rootFontSize}px(WD-1742)`, async ({
      authenticatedPage: page,
    }) => {
      await openModelEditor(page);
      // 브라우저 글꼴 크기 설정을 흉내 낸다 — 행 높이는 rem 이라 함께 커진다
      await page.evaluate((px) => {
        document.documentElement.style.fontSize = `${px}px`;
      }, rootFontSize);
      await recordRows(page);

      await page.getByTestId('outline-entity-7').click();
      await expect(page.locator('[data-testid^="property-row-"]')).toHaveCount(PROPERTY_COUNT);

      const samples = await readSamples(page);
      const counts = samples.map((s) => s.count);
      expect(counts[0]).toBe(8);
      expect(counts.at(-1)).toBe(PROPERTY_COUNT);
      const formTops = samples.map((s) => s.formTop);
      expect(Math.max(...formTops) - Math.min(...formTops)).toBeLessThanOrEqual(2);
      await expect(page.getByTestId('property-rows-placeholder')).toHaveCount(0);
    });
  }

  test('행을 채우는 중에 다른 타입으로 바꾸면 마지막 타입의 행 45개만 남는다(WD-1742)', async ({
    authenticatedPage: page,
  }) => {
    await openModelEditor(page);
    await recordRows(page, 8);

    await page.getByTestId('outline-entity-7').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Type8');
    const rows = page.locator('[data-testid^="property-row-"]');
    await expect(rows).toHaveCount(PROPERTY_COUNT);
    await expect(page.getByLabel('Type8 속성 이름')).toHaveCount(PROPERTY_COUNT);
    await expect(page.getByTestId('property-rows-placeholder')).toHaveCount(0);

    const samples = await readSamples(page);
    // 앞 타입은 다 채우기 전에 바뀌었다 — 이 시험이 「채우는 중」을 실제로 지났다는 확인
    const previous = samples.filter((s) => s.label === 'Type7 속성 이름').map((s) => s.count);
    expect(previous.length).toBeGreaterThan(0);
    expect(Math.max(...previous)).toBeLessThan(PROPERTY_COUNT);
    // 새 타입도 처음(앞 8개)부터 다시 채운다
    const next = samples.filter((s) => s.label === 'Type8 속성 이름');
    expect(next[0].count).toBe(8);
    expect(next.at(-1)?.count).toBe(PROPERTY_COUNT);
  });
});
