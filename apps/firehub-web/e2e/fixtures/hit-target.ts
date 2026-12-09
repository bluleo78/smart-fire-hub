import type { Locator } from '@playwright/test';

import { expect } from './auth.fixture';

/** 디자인 시스템 최소 클릭 영역(px) — 높이·너비 둘 다. 기준이 바뀌면 이 상수만 고쳐 모든 클릭 타깃 시험이 함께 따라가게 한다 */
export const MIN_HIT = 32;

/**
 * 단일 버튼(또는 링크)의 렌더된 상자가 최소 클릭 영역(MIN_HIT) 이상인지 확인한다(WD-1342).
 * 휴지통 전용 헬퍼(expectTrashHitTarget)와 달리 이름·역할로 이미 좁힌 한 요소를 잰다.
 *
 * @param target - 크기를 잴 요소
 * @param label - 실패 메시지에 붙일 대상 이름
 */
export async function expectMinHitTarget(target: Locator, label = '대상') {
  const box = await target.boundingBox();
  expect(box, `${label} 상자를 잴 수 없다`).not.toBeNull();
  expect(box!.width, `${label} 너비 ${box!.width}px < ${MIN_HIT}px`).toBeGreaterThanOrEqual(MIN_HIT);
  expect(box!.height, `${label} 높이 ${box!.height}px < ${MIN_HIT}px`).toBeGreaterThanOrEqual(MIN_HIT);
}

/**
 * 영역 안의 휴지통 버튼(lucide trash 아이콘을 가진 버튼)이 모두 32×32 이상인지 확인한다(WD-1023).
 * 휴지통은 아이콘만 있는 버튼이라 이름 대신 아이콘으로 좁혀 찾는다.
 *
 * @param scope - 대상 휴지통이 들어 있는 줄·패널·대화상자
 * @param expectedCount - 알면 개수를 못박는다 — 한 줄의 휴지통이 사라져도 다른 줄만으로 통과하지 않게
 */
export async function expectTrashHitTarget(scope: Locator, expectedCount?: number) {
  const buttons = scope
    .getByRole('button')
    .filter({ has: scope.page().locator('svg.lucide-trash-2, svg.lucide-trash2') })
    .filter({ visible: true });
  await expect(buttons.first()).toBeVisible();
  if (expectedCount !== undefined) await expect(buttons).toHaveCount(expectedCount);
  const sizes = await buttons.evaluateAll((els) =>
    els.map((el) => {
      const rect = el.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  // `first()` 대기와 이 재해석 사이에 DOM 이 바뀌어 빈 배열이 되면 그대로 지나가지 않게 한다(0건 공허 통과 방지)
  expect(sizes.length, '휴지통 측정 결과 0건').toBeGreaterThan(0);
  for (const { width, height } of sizes) {
    expect(height, `휴지통 높이 ${height}px < ${MIN_HIT}px`).toBeGreaterThanOrEqual(MIN_HIT);
    expect(width, `휴지통 너비 ${width}px < ${MIN_HIT}px`).toBeGreaterThanOrEqual(MIN_HIT);
  }
}
