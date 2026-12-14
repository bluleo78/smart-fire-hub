import { createCategories, createDatasetDetail } from '../../factories/dataset.factory';
import { createLevelSummary } from '../../factories/security-level.factory';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';
import { expectNoTitle } from '../../fixtures/table-layout';

/**
 * 화면 2(목업 s2) — 헤더 배지. 등급 변경·「보안」 탭(정책 칩·자동 상향 배너·허용 목록)의 나머지 시험은
 * pages/data/tabs/DatasetSecurityTab.test.tsx(vitest)로 옮겼다(WD-1436). 여기는 화면당 대표 정상 흐름 1건만 남긴다.
 */
async function setup(page: import('@playwright/test').Page, level: '공개' | '내부' | '민감' | '기밀', opts: { autoRaised?: boolean; myRank?: number } = {}) {
  await setupDatasetDetailMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await mockApi(
    page, 'GET', '/api/v1/datasets/1',
    createDatasetDetail({
      id: 1, name: '인사_평가_2026', securityLevel: createLevelSummary(level),
      securityLevelAutoRaisedAt: opts.autoRaised ? '2026-10-07T09:00:00' : null,
    }),
  );
  await setupSecurityLevelMocks(page, { myRank: opts.myRank });
}

test.describe('데이터셋 상세 — 보안', () => {
  test('헤더에 등급 배지가 보이고 classify 권한이면 변경 버튼이 있다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setup(page, '기밀');
    await page.goto('/data/datasets/1');
    const badge = page.getByTestId('security-level-badge').first();
    await expect(badge).toHaveText('기밀');
    await expect(badge).toHaveAttribute('data-tone', 'caution');
    // WD-658: 목록 표 밖(상세 헤더)의 배지에는 말줄임 title 이 없다
    await expectNoTitle(badge);
    await expect(page.getByRole('button', { name: '보안 등급 변경' })).toBeVisible();
  });
});
