import { createQueryResult } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 차트 빌더 쿼리 실행 완료 상태 메시지 — 레이아웃 회귀 테스트 (WD-916)
 *
 * 「N개 컬럼, N개 행 로드됨」은 role="status" 그릇에 늘 두고 안의 글자만 바꾼다(WCAG SC 4.1.3).
 * 그릇의 속성(aria-live·aria-atomic)·실행 뒤 문구·재실행 때 같은 노드 유지는 vitest(ChartBuilderPage.run.test.tsx)로 옮겼고,
 * 여기에는 빈 그릇이 버튼 아래 여백을 늘리지 않는지(간격 측정)만 남는다.
 */
test.describe('차트 빌더 쿼리 실행 완료 상태 메시지 (WD-916)', () => {
  // @layout — 요소 사이 간격(boundingBox)은 happy-dom 이 재지 못한다.
  test('결과가 없을 때 빈 그릇이 버튼 아래 여백을 늘리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
    await page.goto('/analytics/charts/new');
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    const runBtn = page.getByRole('button', { name: '쿼리 실행' });
    // 「쿼리 실행」 버튼이 든 카드 안으로 범위를 좁힌다(페이지의 다른 live region 과 구분)
    const card = page.locator('[data-slot="card-content"]').filter({ has: runBtn });

    const [btnBox, cardBox] = await Promise.all([runBtn.boundingBox(), card.boundingBox()]);
    // 고치기 전(origin/main)에는 버튼 아래 끝이 카드 아래 끝과 같았다(0px) — 빈 그릇이 12px 를 더하면 실패
    const gap = cardBox!.y + cardBox!.height - (btnBox!.y + btnBox!.height);
    expect(Math.abs(gap), `측정한 간격 gap=${gap}px (기준 0px)`).toBeLessThanOrEqual(1);
  });
});
