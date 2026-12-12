import type { Page } from '@playwright/test';

import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

// 패널 안 「타입 검색」 입력 — 실제 역할(searchbox/textbox)에 상관없이 라벨로 찾는다.
const searchInput = (page: Page) => page.getByTestId('type-filter-panel').getByLabel('타입 검색');

/**
 * 지식 모델 탭 타입 필터 패널 검색 0건 안내 E2E (WD-1128)
 * - 패널 안 「타입 검색」에서 일치하는 타입이 없으면 빈 패널 대신 공용 SearchNoResult 를 보인다.
 * - 지식 모델 탭에는 툴바 「이름 검색」이 없어(WD-915) 툴바 검색 값 불변 단언은 생략한다.
 */
test.describe('지식 모델 타입 필터 검색 0건 (WD-1128)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
    await expect(page.getByTestId('type-filter-list').getByRole('button')).toHaveCount(6);
  });

  test('긴 검색어도 패널 밖으로 넘치지 않는다 (WD-1128) @layout', async ({ authenticatedPage: page }) => {
    const panel = page.getByTestId('type-filter-panel');
    await searchInput(page).fill('x'.repeat(80));
    await expect(panel.getByText('다른 키워드로 검색해 보세요.')).toBeVisible();
    // 넘침은 목록 영역(overflow-y-auto 라 가로 넘침이 스크롤로 드러난다)에서 본다.
    const fits = await page.getByTestId('type-filter-list').evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(fits).toBe(true);
  });
});

