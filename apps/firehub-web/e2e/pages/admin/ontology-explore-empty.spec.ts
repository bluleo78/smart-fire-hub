import type { Page } from '@playwright/test';

import {
  mockOntologyGraph,
  setupAdminAuth,
  setupOntologyGraphRetryMock,
  setupOntologyMocks,
} from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * (WD-1353) 그래프 탐색 0건 빈 상태 — 제목·설명과 「지식 모델로 이동」 버튼을 보이고,
 * 조회 실패는 빈 상태가 아니라 오류+재시도여야 한다.
 */
/** 지식 모델은 있고 적재된 그래프가 0건인 그래프 탐색 화면을 연다 */
async function openEmptyGraph(page: Page) {
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, { nodes: [], edges: [] });
  await page.goto('/knowledge-graph/explore');
}

test.describe('그래프 탐색 0건 빈 상태 (WD-1353)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('그래프가 0건이면 제목·설명과 「지식 모델로 이동」을 보인다 (WD-1353)', async ({ authenticatedPage: page }) => {
    await openEmptyGraph(page);

    const empty = page.getByTestId('instance-graph-empty');
    await expect(empty).toContainText('적재된 그래프가 없습니다');
    await expect(empty).toContainText('지식 모델에 연결한 데이터가 적재되면 이곳에 그래프가 표시됩니다.');
    await expect(empty.getByRole('button', { name: '지식 모델로 이동' })).toBeVisible();
  });

  test('「지식 모델로 이동」을 누르면 지식 모델 탭으로 간다 (WD-1353)', async ({ authenticatedPage: page }) => {
    await openEmptyGraph(page);

    await page.getByTestId('instance-graph-empty').getByRole('button', { name: '지식 모델로 이동' }).click();
    await expect(page).toHaveURL(/\/knowledge-graph\/model$/);
    await expect(page.getByRole('tab', { name: '지식 모델' })).toHaveAttribute('aria-selected', 'true');
  });

  test('그래프 조회가 실패하면 빈 상태가 아니라 오류와 재시도를 보인다 (WD-1353)', async ({ authenticatedPage: page }) => {
    // 첫 조회(자동 재시도 포함)는 실패, 「다시 시도」부터 성공하는 공용 모킹
    const counter = await setupOntologyGraphRetryMock(page);
    await page.goto('/knowledge-graph/explore');

    // 실패는 「적재된 그래프 없음」으로 오해되지 않게 빈 상태가 아니라 오류 안내로 보인다
    await expect(page.getByText('그래프를 불러오지 못했습니다.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('instance-graph-empty')).toHaveCount(0);

    // 「다시 시도」를 누르면 그래프 조회가 다시 나가 오류 안내가 사라진다
    const before = counter.calls;
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect.poll(() => counter.calls).toBeGreaterThan(before);
    await expect(page.getByText('그래프를 불러오지 못했습니다.')).toHaveCount(0);
    await expect(page.getByTestId('instance-graph-empty')).toHaveCount(0);
  });
});
