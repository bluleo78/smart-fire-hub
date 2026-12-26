import { createOntologyGraph } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit';

/**
 * (WD-1692) 고른 온톨로지의 보존 — 주소 쿼리(?ontology=<id>)와 사용자·테넌트별 localStorage 기억.
 * 새로고침·사이드바 복귀는 브라우저 저장소·실제 주소가 걸려 있어 E2E(@platform)로 둔다.
 * 기본 모킹의 목록은 [1: 화재조사 보고서(첫 항목), 2: 건축물 대장] 이다.
 */
test.describe('그래프 탐색 온톨로지 선택 보존 (WD-1692)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockOntologyGraph(page, createOntologyGraph());
  });

  /** 첫 항목이 아닌 「건축물 대장」(id 2)을 콤보박스에서 고른다. */
  async function pickSecondOntology(page: import('@playwright/test').Page) {
    const combo = page.getByRole('combobox', { name: '지식 모델 선택' });
    await gotoUntilReady(page, '/knowledge-graph/explore', combo);
    await combo.click();
    await page.getByRole('option', { name: /건축물 대장/ }).click();
    await expect(page).toHaveURL(/\/knowledge-graph\/explore\?ontology=2$/);
    await expect(combo).toContainText('건축물 대장');
  }

  test('온톨로지를 고르고 새로고침하면 같은 온톨로지가 열린다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await pickSecondOntology(page);

    await page.reload();

    const combo = page.getByRole('combobox', { name: '지식 모델 선택' });
    await expect(combo).toContainText('건축물 대장');
    await expect(page).toHaveURL(/\/knowledge-graph\/explore\?ontology=2$/);
  });

  test('사이드바로 다른 메뉴에 갔다 돌아오면 기억값으로 열리고 주소에 쿼리가 붙는다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await pickSecondOntology(page);

    // 다른 라우트(OntologyPage 가 언마운트되는 화면)로 갔다가 사이드바로 돌아온다 — /knowledge-graph/:view 안의
    // 탭 이동은 같은 컴포넌트가 이어져 기억값 없이도 통과하므로 쓰지 않는다. 사이드바 링크는 쿼리 없는 주소로 보낸다.
    await page.getByRole('link', { name: '데이터셋', exact: true }).first().click();
    await expect(page).toHaveURL(/\/data\/datasets/);
    await expect(page.getByRole('combobox', { name: '지식 모델 선택' })).toHaveCount(0);

    await page.getByRole('link', { name: '그래프 탐색' }).click();

    // 기억값이 같은 온톨로지를 복원하고 주소에 쿼리가 붙어야 한다.
    await expect(page).toHaveURL(/\/knowledge-graph\/explore\?ontology=2$/);
    await expect(page.getByRole('combobox', { name: '지식 모델 선택' })).toContainText('건축물 대장');
  });
});
