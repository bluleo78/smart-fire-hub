import type { Page } from '@playwright/test';

import type { PipelineDetailResponse } from '../../../src/types/pipeline';
import { createPipelineDetail } from '../../factories/pipeline.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectWithin, expectWrapped } from '../../fixtures/long-name-layout';
import { LONG_UNBROKEN_NAME } from '../../fixtures/long-unbroken-name';
import { setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 정보 패널 긴 이름 줄바꿈 E2E (WD-1965)
 * - 스텝을 고르지 않은 상태의 「파이프라인 정보」 패널은 이름·설명을 그대로 그린다.
 * - 띄어쓰기 없는 긴 이름·설명이 패널 밖으로 잘리지 않고 패널 폭 안에서 줄바꿈되어야 한다.
 * - 생성자·수정자처럼 같은 컨테이너에서 줄바꿈 규칙을 물려받는 값도 칸 안에서 감겨야 한다.
 * - 띄어쓰기 있는 이름은 낱말 사이에서만 줄이 바뀌어야 한다(break-all 회귀 방지).
 */

/** 띄어쓰기 없는 긴 설명 — URL 처럼 줄바꿈할 곳이 없는 글 */
const LONG_UNBROKEN_DESCRIPTION = 'https://example.com/' + 'd'.repeat(120);

/** 띄어쓰기 없는 긴 계정 — 메타데이터 2열 칸(패널 절반 폭)에 그려진다 */
const LONG_CREATOR = `creator_${'c'.repeat(60)}@example.com`;
const LONG_UPDATER = `updater_${'u'.repeat(60)}@example.com`;

/** 패널 폭보다 조금 긴, 띄어쓰기 있는 이름 — 줄은 바뀌되 낱말은 끊기지 않아야 한다 */
const SPACED_NAME = 'monthly building inspection pipeline summary report aggregation';

/** 패널 제목 「파이프라인 정보」 를 감싸는 패널 자체 (머리글 span → 머리글 div → 패널) */
function infoPanel(page: Page) {
  return page.getByText('파이프라인 정보', { exact: true }).locator('xpath=../..');
}

/** 상세 GET 을 주어진 값으로 덮어쓰고 에디터를 연다 (나중에 등록한 route 가 우선) */
async function openPipelineWith(page: Page, overrides: Partial<PipelineDetailResponse>) {
  await setupPipelineEditorMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, ...overrides }));
  await page.goto('/pipelines/1');
  await expect(infoPanel(page)).toBeVisible();
}

test.describe('파이프라인 정보 패널 — 긴 이름 줄바꿈 (WD-1965)', { tag: '@layout' }, () => {
  // 데스크톱은 캔버스 오른쪽 400px 패널, 모바일은 캔버스 아래로 쌓인 패널이라 두 배치를 모두 잰다
  for (const [layout, viewport] of [
    ['데스크톱(1280px)', { width: 1280, height: 900 }],
    ['모바일(390px)', { width: 390, height: 844 }],
  ] as const) {
    test(`${layout} — 띄어쓰기 없는 긴 이름·설명·계정이 패널 안에서 줄바꿈된다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize(viewport);
      await openPipelineWith(page, {
        name: LONG_UNBROKEN_NAME,
        description: LONG_UNBROKEN_DESCRIPTION,
        createdBy: LONG_CREATOR,
        updatedBy: LONG_UPDATER,
      });

      const panel = infoPanel(page);
      for (const text of [LONG_UNBROKEN_NAME, LONG_UNBROKEN_DESCRIPTION, LONG_CREATOR, LONG_UPDATER]) {
        const value = panel.getByText(text, { exact: true });
        await expectWrapped(value);
        await expectWithin(value, panel);
      }
    });
  }

  test('데스크톱(1280px) — 띄어쓰기 있는 이름은 낱말 중간에서 끊기지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPipelineWith(page, { name: SPACED_NAME });

    const name = infoPanel(page).getByText(SPACED_NAME, { exact: true });
    await expect(name).toBeVisible();
    // 낱말마다 글자 범위가 놓인 줄(윗변) 수를 센다 — 끊긴 낱말은 두 줄에 걸친다
    const { lines, brokenWords } = await name.evaluate((el) => {
      const node = el.firstChild as Text;
      const topsOf = (start: number, end: number) => {
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, end);
        return new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top)));
      };
      const words = Array.from(node.data.matchAll(/\S+/g));
      return {
        lines: topsOf(0, node.length).size,
        brokenWords: words.filter((w) => topsOf(w.index, w.index + w[0].length).size > 1).map((w) => w[0]),
      };
    });
    // 한 줄에 들어가면 낱말 끊김을 검사하지 못하므로, 줄이 실제로 바뀌었는지부터 본다
    expect(lines).toBeGreaterThan(1);
    expect(brokenWords).toEqual([]);
  });
});
