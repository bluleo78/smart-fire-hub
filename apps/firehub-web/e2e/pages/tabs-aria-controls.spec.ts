import { setupQueryListMocks } from '../fixtures/analytics.fixture';
import { expect, test } from '../fixtures/auth.fixture';
import { expectSelectedTabControlsPanel } from '../fixtures/tabs-a11y';

/**
 * 탭 버튼의 aria-controls 가 실제 탭 패널을 가리키는지(WD-514, axe aria-valid-attr-value · WCAG 4.1.2/1.3.1).
 *
 * Radix Tabs 의 TabsTrigger 만 쓰고 내용을 상태로 조건부 렌더하면, 트리거의 aria-controls(`…-content-<value>`)가
 * 없는 id 를 가리키고 role=tabpanel 도 없다. 선택된 탭은 존재하는 role=tabpanel 을 가리켜야 하고, 그 패널의
 * aria-labelledby 는 탭의 id 여야 한다.
 *
 * WD-1440: 클릭으로 전환하는 aria 연결 시험(데이터셋 상세·쿼리/차트/대시보드 목록·AI 검수 함)은 vitest 로 옮겼다
 * (DatasetDetailPage·QueryListPage.more·ChartListPage·DashboardListPage·ReviewInboxPage 의 「탭 aria-controls」).
 * 여기에는 방향키 이동·Tab 정지처럼 실제 포커스와 키보드가 필요한 것만 남긴다 → @input.
 */
test.describe('탭 aria-controls → tabpanel 연결 (WD-514)', { tag: '@input' }, () => {
  test('쿼리 목록 — 화살표 키로 탭을 바꿔도 선택 탭이 목록 패널을 가리키고, 패널은 Tab 정지가 아니다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryListMocks(page, 3);
    await page.goto('/analytics/queries');

    const mine = page.getByRole('tab', { name: '내 쿼리' });
    await expectSelectedTabControlsPanel(page, mine);
    await page.getByRole('tab', { name: '공유됨' }).click();
    await expectSelectedTabControlsPanel(page, page.getByRole('tab', { name: '공유됨' }));

    // 키보드(Radix 자동 활성화) — 왼쪽 화살표로 「내 쿼리」로 돌아가도 연결이 유지된다
    await page.getByRole('tab', { name: '공유됨' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(mine).toBeFocused();
    await expectSelectedTabControlsPanel(page, mine);

    // 필터 패널은 Tab 정지가 아니다 — 탭에서 Tab 을 누르면 이전처럼 바로 검색 입력으로 간다(보이지 않는 포커스 없음)
    await expect(page.getByRole('tabpanel')).toHaveAttribute('tabindex', '-1');
    await page.keyboard.press('Tab');
    await expect(page.getByPlaceholder('쿼리 검색...')).toBeFocused();
  });
});
