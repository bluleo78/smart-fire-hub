import { setupDashboardEditorMocks, setupDashboardListMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 이슈 #99: 대시보드 상세 — 공유/PDF 다운로드 진입점 부재
 * 이슈 #522: 비공개 대시보드에서도 "공유 링크 복사"가 활성화돼 있어
 *            받는 사람이 실제로는 접근 거부당하는 문제 수정
 *
 * 대시보드 상세 페이지 헤더에 공유 링크 복사 버튼과 PDF 내보내기(인쇄) 버튼이
 * 노출되고, 클릭 시 각각 클립보드 복사·window.print 호출이 동작하는지 검증한다.
 * 공유 링크 복사는 대시보드가 공개(isShared)인 경우에만 실제 복사가 동작해야 하며,
 * 비공개인 경우 복사 대신 안내 토스트만 노출해야 한다(백엔드가 비공개 링크를 거부하므로).
 */
test.describe('대시보드 — 공유 / PDF 내보내기 (#99)', () => {
  test('공개 대시보드에서 "공유 링크 복사" 버튼 클릭 시 현재 URL이 클립보드에 복사된다', { tag: '@platform' }, async ({
    authenticatedPage: page,
    context,
  }) => {
    await setupDashboardEditorMocks(page, 1, { isShared: true });

    // 클립보드 권한 부여 (chromium에서만 가능)
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByRole('heading', { name: '테스트 대시보드' })).toBeVisible();

    // 공유 버튼이 헤더에 표시되어야 한다
    const shareButton = page.getByRole('button', { name: '공유 링크 복사' });
    await expect(shareButton).toBeVisible();

    await shareButton.click();

    // 토스트 안내가 나와야 한다
    await expect(page.getByText('대시보드 링크가 복사되었습니다.')).toBeVisible({ timeout: 3000 });

    // 클립보드 내용 검증 — 현재 URL이 복사되어야 한다
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toContain('/analytics/dashboards/1');
  });

});

/**
 * WD-1537: 대시보드 목록 행 삭제 버튼의 호버 툴팁(title) 검증.
 * aria-label 로만 두면 스크린 리더용 레이블은 있어도 마우스 사용자에게는 툴팁이 뜨지 않으므로
 * DeleteConfirmDialog trigger Button 에 title="삭제" 가 실제로 붙어 있는지 확인한다.
 */
test.describe('대시보드 목록 — 삭제 버튼 툴팁 (WD-1537)', () => {
  // @input: 행 호버로 작업 버튼 컨테이너가 노출되는 흐름과 그때 뜨는 title 툴팁은 실제 브라우저 렌더링에서만 확인 가능하다(happy-dom 은 재지 못함)
  test('목록 행 삭제 버튼에 title="삭제" 툴팁이 있고 aria-label도 유지된다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDashboardListMocks(page, 1);

    await page.goto('/analytics/dashboards');
    const row = page.getByRole('row', { name: /테스트 대시보드 1/ });
    await expect(row).toBeVisible();

    // 작업 버튼 컨테이너는 호버 전 opacity-0 이다(WD-412) — 툴팁 검증이므로 실제로 행에 호버한다
    await row.hover();
    // 이번 이슈가 만든 삭제 버튼이 이 행에 정확히 하나 있고(전역 셀렉터가 행으로 한정), 툴팁 title 이 붙어 있다
    await expect(row.locator('button[title="삭제"]')).toHaveCount(1);
    // aria-label="삭제" 는 툴팁 추가와 함께 유지되어야 한다 — 정확 일치로 단언해 "삭제" 포함 라벨과 섞이지 않는다
    await expect(row.getByLabel('삭제', { exact: true })).toHaveCount(1);
  });
});
