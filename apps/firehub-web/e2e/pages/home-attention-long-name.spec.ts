/**
 * 홈 「주의 필요」 긴 이름 줄바꿈 E2E 테스트 (WD-1940)
 *
 * 공백 없는 긴 파이프라인·데이터셋 이름이 제목 칸 안에서 여러 줄로 감겨 「긴급」·「경고」 배지와
 * 겹치지 않는지 잰다. 겹침·넘침은 happy-dom 이 재지 못해 @layout E2E 로 남긴다.
 */
import type { Locator, Page } from '@playwright/test';

import type { AttentionItemResponse } from '../../src/types/dashboard';
import { mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { expectSingleLine, expectWrapped } from '../fixtures/long-name-layout';
import { LONG_UNBROKEN_NAME as LONG } from '../fixtures/long-unbroken-name';

const PIPELINE_TITLE = `파이프라인 '${LONG}' 실패`;
const DATASET_TITLE = `데이터셋 '${LONG}' 임포트 실패`;
const SHORT_TITLE = "파이프라인 '일일 집계' 실패";

/** 긴 이름 두 항목의 제목과 배지 문구 */
const LONG_ITEMS = [
  { title: PIPELINE_TITLE, badge: '긴급' },
  { title: DATASET_TITLE, badge: '경고' },
];

/** 주의 항목 세 개(긴급 파이프라인·경고 데이터셋·짧은 이름)를 모킹하고 홈으로 이동한다. */
async function gotoHomeWithAttention(page: Page) {
  const base = { description: '설명', occurredAt: '2026-05-15T10:00:00' };
  const items: AttentionItemResponse[] = [
    { ...base, type: 'PIPELINE_FAILED', severity: 'CRITICAL', title: PIPELINE_TITLE, entityId: 1, entityType: 'PIPELINE' },
    { ...base, type: 'IMPORT_FAILED', severity: 'WARNING', title: DATASET_TITLE, entityId: 2, entityType: 'DATASET' },
    { ...base, type: 'PIPELINE_FAILED', severity: 'WARNING', title: SHORT_TITLE, entityId: 3, entityType: 'PIPELINE' },
  ];
  await mockApi(page, 'GET', '/api/v1/dashboard/attention', items);
  await page.goto('/');
}

/** 항목 버튼 안의 제목과 배지를 잡는다. */
function attentionParts(page: Page, title: string, badge: string) {
  const item = page.getByRole('button', { name: title });
  return {
    title: item.getByText(title, { exact: true }),
    badge: item.getByText(badge, { exact: true }),
  };
}

/** 요소의 화면 좌표 상자 — 그려지지 않았으면 실패시킨다. */
async function boxOf(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** 제목 글자가 제목 칸 안에 있고 배지와 겹치지 않는지 잰다. */
async function expectNoOverlap(title: Locator, badge: Locator) {
  const titleBox = await boxOf(title);
  const badgeBox = await boxOf(badge);
  await expectWrapped(title);
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(badgeBox.x);
  return { titleBox, badgeBox };
}

test.describe('홈 주의 필요 — 긴 이름 줄바꿈 (WD-1940)', { tag: '@layout' }, () => {
  test.describe('390px', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('390px — 긴 이름은 감기고 배지와 겹치지 않는다', async ({ authenticatedPage: page }) => {
      await gotoHomeWithAttention(page);
      const short = attentionParts(page, SHORT_TITLE, '경고');
      const shortBox = await boxOf(short.title);

      for (const { title, badge } of LONG_ITEMS) {
        const parts = attentionParts(page, title, badge);
        const { titleBox, badgeBox } = await expectNoOverlap(parts.title, parts.badge);
        expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(390);
        // 공백에서만 끊겨도 3줄이 되므로, 이름 자체가 감겼는지는 3줄 초과로 본다
        expect(titleBox.height).toBeGreaterThan(shortBox.height * 3);
      }
    });

    test('390px — 짧은 이름은 한 줄 그대로다', async ({ authenticatedPage: page }) => {
      await gotoHomeWithAttention(page);
      const { title } = attentionParts(page, SHORT_TITLE, '경고');
      await expect(title).toBeVisible();
      await expectSingleLine(title);
    });
  });

  test.describe('1440px', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('1440px — 긴 이름이 배지와 겹치지 않는다', async ({ authenticatedPage: page }) => {
      await gotoHomeWithAttention(page);
      for (const { title, badge } of LONG_ITEMS) {
        const parts = attentionParts(page, title, badge);
        await expectNoOverlap(parts.title, parts.badge);
      }
    });
  });
});
