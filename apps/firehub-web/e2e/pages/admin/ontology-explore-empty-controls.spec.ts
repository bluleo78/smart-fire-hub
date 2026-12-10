import type { Page } from '@playwright/test';

import { createOntologyGraph } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/** 그래프 응답을 모킹하고 그래프 탐색 화면을 연다 — 노드 수 대기 단언은 각 테스트가 맞게 둔다. */
async function openExplore(page: Page, graph: Parameters<typeof mockOntologyGraph>[1]) {
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, graph);
  await page.goto('/knowledge-graph/explore');
}

/**
 * (WD-1354) 그래프 탐색 — 적재 그래프가 0건이면 이름 검색·타입 묶기·타입 필터·접기 토글이 눌러도 반응 없는
 * 죽은 컨트롤이라 숨긴다. 노드가 있으면 그대로 보이고, 검색으로 걸러진 0건(WD-1127)은 컨트롤이 출구라 남는다.
 */
test.describe('그래프 탐색 0건 컨트롤 숨김 (WD-1354)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('그래프 0건이면 이름 검색·타입 묶기·타입 필터·접기 토글을 숨긴다', async ({ authenticatedPage: page }) => {
    await openExplore(page, { nodes: [], edges: [] });

    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '0', { timeout: 20_000 });
    await expect(page.getByPlaceholder('이름 검색')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '타입 묶기' })).toHaveCount(0);
    await expect(page.getByTestId('type-filter-panel')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /타입 필터 (접기|펼치기)/ })).toHaveCount(0);
    // 컨트롤 대신 빈 상태 안내가 본문에 보인다(문구 대신 testid 로 단언).
    await expect(page.getByTestId('instance-graph-empty')).toBeVisible();
    // 온톨로지 선택기는 다른 온톨로지로 가는 출구라 유지한다.
    await expect(page.getByRole('combobox', { name: '온톨로지 선택' })).toBeVisible();
  });

  test('노드가 있으면 컨트롤이 그대로 보인다', async ({ authenticatedPage: page }) => {
    await openExplore(page, createOntologyGraph());

    await expect(page.getByTestId('instance-graph')).not.toHaveAttribute('data-node-count', '0', { timeout: 20_000 });
    await expect(page.getByPlaceholder('이름 검색')).toBeVisible();
    await expect(page.getByRole('button', { name: '타입 묶기' })).toBeVisible();
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
    await expect(page.getByRole('button', { name: /타입 필터 (접기|펼치기)/ })).toBeVisible();
  });

  test('노드가 있는 그래프의 검색 0건에서는 이름 검색이 남는다', async ({ authenticatedPage: page }) => {
    await openExplore(page, createOntologyGraph());
    await expect(page.getByTestId('instance-graph')).not.toHaveAttribute('data-node-count', '0', { timeout: 20_000 });

    await page.getByPlaceholder('이름 검색').fill('zzzznotfound');
    await expect(page.getByTestId('instance-graph-no-results')).toBeVisible();
    await expect(page.getByPlaceholder('이름 검색')).toBeVisible();
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
  });
});
