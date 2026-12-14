import type { Page } from '@playwright/test';

import { createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 양식 JSON 편집기 줄번호 대비 E2E (WD-1552)
 * - oneDark 기본 줄번호 색(#7D8799)은 배경 #282c34 에서 3.6~3.9:1 이라 WCAG AA(4.5:1)에 못 미쳤다.
 * - 계산된 color 와 실제 배경색은 happy-dom 이 재지 못해 E2E(@layout)로 잰다.
 */

const MIN_RATIO = 4.5;
const GUTTER_ELEMENT = '.cm-lineNumbers .cm-gutterElement';

/** 줄번호 요소마다 계산 color 와 불투명 배경색을 읽어 WCAG 대비를 계산해 돌려준다. */
async function measureGutterContrast(page: Page): Promise<number[]> {
  return page.evaluate((selector) => {
    // 'rgb(r, g, b)' / 'rgba(r, g, b, a)' 를 [r, g, b, a] 로 파싱한다
    const parse = (css: string) => {
      const m = css.match(/rgba?\(([^)]+)\)/);
      if (!m) return [0, 0, 0, 0];
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    };
    // 요소부터 위로 올라가며 처음 만나는 불투명 배경색을 찾는다(투명이면 부모로)
    const opaqueBackground = (el: Element | null) => {
      let cur: Element | null = el;
      while (cur) {
        const bg = parse(getComputedStyle(cur).backgroundColor);
        if (bg[3] === 1) return bg;
        cur = cur.parentElement;
      }
      return [255, 255, 255, 1];
    };
    // WCAG 상대휘도
    const luminance = ([r, g, b]: number[]) => {
      const lin = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const nums = Array.from(document.querySelectorAll(selector)).filter((el) =>
      /^\d+$/.test((el.textContent ?? '').trim()),
    );
    return nums.map((el) => {
      const fg = parse(getComputedStyle(el).color);
      const bg = opaqueBackground(el);
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    });
  }, GUTTER_ELEMENT);
}

/** 첫 줄 번호가 그려지길 기다린 뒤 모든 줄번호의 대비가 기준 이상인지 단언한다. */
async function expectGutterContrast(page: Page) {
  // 첫 요소는 폭 확보용 숨은 자리표시자(99)라 첫 줄 번호(1)를 기다린다
  await expect(page.locator(GUTTER_ELEMENT).filter({ hasText: /^1$/ })).toBeVisible();
  const ratios = await measureGutterContrast(page);
  expect(ratios.length).toBeGreaterThanOrEqual(1);
  for (const ratio of ratios) {
    expect(ratio).toBeGreaterThanOrEqual(MIN_RATIO);
  }
}

test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('리포트 양식 JSON 편집기 줄번호 대비 (WD-1552)', { tag: '@layout' }, () => {
  test('읽기 전용 JSON 뷰어의 줄번호가 배경 대비 4.5:1 이상이다', async ({ authenticatedPage: page }) => {
    const template = createTemplate({ id: 1, name: '기본 리포트 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/1', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/1');
    await expect(page.getByRole('heading', { name: '기본 리포트 템플릿' })).toBeVisible({ timeout: 10000 });

    await expectGutterContrast(page);
  });

  test('편집 JSON 탭의 줄번호가 포커스 상태에서도 배경 대비 4.5:1 이상이다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/new');
    await page.getByRole('tab', { name: 'JSON' }).click();

    // 편집 중(포커스) 상태에서도 색이 유지되는지 보려고 편집 영역을 클릭한 뒤 잰다
    await page.locator('.cm-content').click();
    await expect(page.locator('.cm-editor.cm-focused')).toBeVisible();

    await expectGutterContrast(page);
  });
});
