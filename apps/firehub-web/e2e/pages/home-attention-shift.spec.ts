/**
 * 홈 「주의 필요」 카드가 늦게 올 때 아래 영역이 밀리지 않는지 재는 E2E (WD-2054)
 *
 * 실제 레이아웃 시프트(CLS)는 happy-dom 이 재지 못해 @layout E2E 로 남긴다. 주의 항목 응답을 붙잡아
 * 「주의 필요보다 다른 조회가 먼저 끝난」 상황을 만든 뒤, 풀었을 때의 밀림을 브라우저의 layout-shift 로 잰다.
 */
import type { Page } from '@playwright/test';

import type { AttentionItemResponse } from '../../src/types/dashboard';
import { expect, test } from '../fixtures/auth.fixture';
import { waitTwoFrames } from '../fixtures/frames';
import { holdApi } from '../fixtures/hold-api';

/** 주의 항목 count 개를 만든다. */
function createAttentionItems(count: number): AttentionItemResponse[] {
  return Array.from({ length: count }, (_, i) => ({
    type: 'PIPELINE_FAILED',
    severity: 'CRITICAL',
    title: `파이프라인 '집계 ${i + 1}' 실패`,
    description: '설명',
    entityId: i + 1,
    entityType: 'PIPELINE',
    occurredAt: '2026-05-15T10:00:00',
  }));
}

/**
 * 페이지 스크립트보다 먼저 layout-shift 관측자를 건다 — buffered 로 진입 직후 시프트도 놓치지 않는다.
 * 입력 직후 시프트는 CLS 에서 빠지므로 뺀다.
 */
async function installShiftObserver(page: Page) {
  await page.addInitScript(() => {
    type LayoutShift = PerformanceEntry & { hadRecentInput: boolean; value: number };
    let total = 0;
    const collect = (entries: PerformanceEntry[]) => {
      for (const entry of entries) {
        const shift = entry as LayoutShift;
        if (!shift.hadRecentInput) total += shift.value;
      }
    };
    const observer = new PerformanceObserver((list) => collect(list.getEntries()));
    observer.observe({ type: 'layout-shift', buffered: true });
    // 콜백에 아직 오지 않은 항목까지 takeRecords() 로 거둬 합을 돌려준다
    (window as unknown as { __totalShift: () => number }).__totalShift = () => {
      collect(observer.takeRecords());
      return total;
    };
  });
}

/** 홈이 주의 항목을 기다리는 최대 시간 — HomePage 의 ATTENTION_WAIT_MAX_MS 와 같은 값 */
const ATTENTION_WAIT_MAX_MS = 3_000;

/**
 * 「3초를 넘기면 그냥 보인다」 타이머를 멈춘다 — 느린 환경에서 응답을 풀기 전에 3초가 지나 골격이 사라지는 것을 막는다.
 * page.clock 은 쓰지 않는다: 모든 타이머와 requestAnimationFrame 을 함께 멈춰 조회 결과 반영과 프레임 대기까지 선다.
 * @returns 지금까지 멈춘 타이머 수 — 0 이면 앱의 대기 시간이 바뀌어 아무것도 멈추지 못한 것이다
 */
async function holdRevealTimer(page: Page) {
  await page.addInitScript((heldMs) => {
    const original = window.setTimeout;
    const w = window as unknown as { __heldTimers: number };
    w.__heldTimers = 0;
    window.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms !== heldMs) return original(handler, ms, ...args);
      w.__heldTimers += 1;
      return 0; // 부르지 않는다 — clearTimeout(0) 은 아무 일도 하지 않는다
    }) as typeof window.setTimeout;
  }, ATTENTION_WAIT_MAX_MS);
  return () => page.evaluate(() => (window as unknown as { __heldTimers: number }).__heldTimers);
}

/** 마지막 레이아웃까지 끝낸 뒤 지금까지의 시프트 합을 읽는다. */
async function readShift(page: Page) {
  await waitTwoFrames(page);
  return page.evaluate(() => (window as unknown as { __totalShift: () => number }).__totalShift());
}

test.describe('홈 — 늦게 온 주의 항목이 아래를 밀지 않는다 (WD-2054)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // 0건은 끼어들 카드가 없어 예전에도 밀리지 않았다 — 카드 자리를 미리 잡는 방식으로 바뀌면 자리가 접히며 위로 당겨지는 것을 막으려고 함께 잰다
  for (const count of [0, 1, 3]) {
    test(`주의 항목 ${count}건이 늦게 와도 CLS 0.1 미만이다`, async ({ authenticatedPage: page }) => {
      await installShiftObserver(page);
      const heldTimers = await holdRevealTimer(page);
      const attention = await holdApi(page, 'GET', '/api/v1/dashboard/attention', 200, createAttentionItems(count));
      await page.goto('/');

      const quickAction = page.getByRole('button', { name: '쿼리 목록' });
      const heading = page.getByRole('heading', { name: '주의 필요' });

      // 공허 통과 방지 — 아래 영역이 골격인 채 건강 상태줄은 이미 그려진 시점이어야 한다
      await expect(page.getByTestId('home-lower-skeleton')).toBeVisible();
      await expect(quickAction).toBeHidden();
      await expect(
        page.getByRole('region', { name: '시스템 건강 상태' }).getByRole('button', { name: /^데이터셋/ }),
      ).toBeVisible();
      expect(await heldTimers()).toBeGreaterThan(0);
      const before = await readShift(page);

      attention.release();
      await expect(quickAction).toBeVisible();
      const after = await readShift(page);

      expect(after).toBeLessThan(0.1);
      // 풀어 준 뒤 구간만의 이동 — 진입 때의 작은 시프트에 가려지지 않게 따로 본다
      expect(after - before).toBeLessThan(0.01);

      if (count === 0) {
        await expect(heading).toHaveCount(0);
      } else {
        await expect(heading).toBeVisible();
        const headingBox = await heading.boundingBox();
        const actionBox = await quickAction.boundingBox();
        expect(headingBox!.y).toBeLessThan(actionBox!.y);
      }
    });
  }
});
