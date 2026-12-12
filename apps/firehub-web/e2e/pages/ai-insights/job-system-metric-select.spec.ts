import type { Locator, Page } from '@playwright/test';

type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

import { createJob } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupJobDetailMocks } from '../../fixtures/ai-insight.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1335 — 「시스템 메트릭 추가」 Select 는 SelectValue 가 없는 액션용 콤보라
 * item-aligned 배치가 좌표를 계산하지 못해 목록이 뷰포트 밖(top=뷰포트 높이)에 뜬다.
 * position="popper" 로 트리거 옆에 띄우는지 검증한다.
 */

/** 이상 탐지 enabled + metrics [] 로 편집 모드의 모니터링 탭까지 진입한다. */
async function enterMonitoringTab(page: Page) {
  // 편집 버튼은 proactive:write 권한이 있어야 보인다
  await mockProactivePermissions(page);
  const job = createJob({
    id: 1,
    config: {
      channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
      anomaly: { enabled: true, metrics: [], sensitivity: 'medium', cooldownMinutes: 30 },
    },
  });
  await setupJobDetailMocks(page, 1);
  // 공용 모킹 뒤에 등록해 덮어쓴다(나중 등록이 이긴다) — 작업은 이상 탐지 설정이 든 것으로,
  // 이상 탐지 이력은 비워 메트릭 이름(파이프라인 실패율)이 이력 표와 겹치지 않게 한다
  await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', job);
  await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/anomaly-events', []);
  await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));

  await page.goto('/ai-insights/jobs/1');
  await page.getByRole('button', { name: '편집' }).click();
  await page.getByRole('tab', { name: /모니터링/ }).click();
}

/** 「시스템 메트릭 추가」 트리거 — 값(SelectValue)이 없는 액션용 콤보라 이름 대신 트리거 문구로 찾는다. */
function addMetricTrigger(page: Page) {
  return page.getByRole('combobox').filter({ hasText: '시스템 메트릭 추가' });
}

/** 「시스템 메트릭 추가」 콤보를 연다. */
async function openAddMetric(page: Page) {
  await addMetricTrigger(page).click();
}

/** 열린 목록이 트리거 바로 아래 또는 위(세로 거리 16px 이내)에 붙어 있는지 단언한다. */
function expectNearTrigger(box: Box, tBox: Box) {
  const gapBelow = Math.abs(box.y - (tBox.y + tBox.height));
  const gapAbove = Math.abs(tBox.y - (box.y + box.height));
  expect(Math.min(gapBelow, gapAbove)).toBeLessThanOrEqual(16);
}

/** listbox 가 뷰포트 안에 완전히 들어오는지 단언하고 box 를 돌려준다. */
async function expectListboxInViewport(page: Page) {
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeInViewport({ ratio: 1 });
  return (await listbox.boundingBox())!;
}

test.describe('시스템 메트릭 추가 콤보 — 목록 배치 (WD-1335)', () => {
  test('목록이 트리거 옆 뷰포트 안에 뜨고 옵션 클릭으로 메트릭이 추가된다', async ({ authenticatedPage: page }) => {
    await enterMonitoringTab(page);
    const putCapture = await mockApi(page, 'PUT', '/api/v1/proactive/jobs/1', {}, { capture: true });
    // 열린 동안 Radix 가 트리거를 aria-hidden 처리해 role 조회가 안 되므로 열기 전에 좌표를 잡는다
    const tBox = (await addMetricTrigger(page).boundingBox())!;
    await openAddMetric(page);

    const box = await expectListboxInViewport(page);
    expectNearTrigger(box, tBox);

    await page.getByRole('option', { name: '파이프라인 실패율' }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(page.getByText('파이프라인 실패율')).toBeVisible();
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '시스템' })).toHaveCount(1);

    await openAddMetric(page);
    await expectListboxInViewport(page);
    await page.getByRole('option', { name: '파이프라인 실행 건수' }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '시스템' })).toHaveCount(2);

    // 고른 시스템 메트릭이 저장 요청에 그대로 실린다
    await page.getByRole('button', { name: '저장' }).click();
    const req = await putCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      config: {
        anomaly: {
          metrics: [
            { source: 'system', metricKey: 'pipeline_failure_rate', name: '파이프라인 실패율' },
            { source: 'system', metricKey: 'pipeline_execution_count', name: '파이프라인 실행 건수' },
          ],
        },
      },
    });
  });

  test('바깥 클릭으로 닫히고 페이지 잠금이 풀린다', async ({ authenticatedPage: page }) => {
    await enterMonitoringTab(page);
    await openAddMetric(page);
    await expect(page.getByRole('listbox')).toBeVisible();
    // 바깥 누름을 듣기 시작할 때까지 기다린다(WD-1431 반려 2) — Radix DismissableLayer 는 열린 뒤 effect 에서 페이지 잠금
    // (body pointer-events: none)을 걸고, 바깥 pointerdown 리스너는 그보다 먼저 건 setTimeout(0) 안에서야 단다. 목록이 보이자마자
    // (열고 ~4ms) 누르면 리스너가 아직 없어 닫히지 않는다 — 사람은 이렇게 빨리 누를 수 없고, 이어 쓰기 켬·끔 모두에서 재현됐다
    // (반복 24회 중 켬 3·끔 1). 잠금이 걸린 것을 본 뒤 타이머 한 바퀴를 돌리면 그 앞에 예약된 리스너 달기가 먼저 끝난다.
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).toBe('none');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));

    await page.mouse.click(5, 5);
    await expect(page.getByRole('listbox')).toBeHidden();
    const pe = await page.evaluate(() => document.body.style.pointerEvents);
    expect(pe).not.toBe('none');

    await page.getByRole('button', { name: /커스텀 메트릭/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('낮은 뷰포트에서도 목록이 뷰포트 안이다', async ({ authenticatedPage: page }) => {
    await enterMonitoringTab(page);
    await page.setViewportSize({ width: 1440, height: 500 });
    const trigger = addMetricTrigger(page);
    await trigger.scrollIntoViewIfNeeded();
    const tBox = (await trigger.boundingBox())!;
    await openAddMetric(page);

    const box = await expectListboxInViewport(page);
    expectNearTrigger(box, tBox);
    await page.getByRole('option', { name: '파이프라인 실패율' }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
  });

  test('민감도 콤보 목록도 뷰포트 안이다', async ({ authenticatedPage: page }) => {
    await enterMonitoringTab(page);
    await page.locator('#sensitivity').click();

    await expectListboxInViewport(page);
    await page.getByRole('option', { name: /^높음 - 작은 변동도 감지$/ }).click();
    await expect(page.locator('#sensitivity')).toContainText('높음');
  });
});
