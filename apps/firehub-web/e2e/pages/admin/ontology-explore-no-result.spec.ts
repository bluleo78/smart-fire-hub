import { createOntologyGraph } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * (WD-1127) 그래프 탐색 검색 0건 오버레이 — 안내 문구·복구 동작은 vitest(ontology-explore-states.test.tsx)로 옮겼고,
 * 여기에는 브라우저가 필요한 초점 복귀(@input)와 긴 검색어의 줄바꿈 기하(@layout)만 남긴다.
 */
async function openExplore(page: import('@playwright/test').Page) {
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, createOntologyGraph());
  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).not.toHaveAttribute('data-node-count', '0', { timeout: 20_000 });
}

test.describe('그래프 탐색 검색 0건 (WD-1127)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('검색 0건에서 「검색 초기화」를 누르면 초점이 「이름 검색」 입력으로 돌아간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openExplore(page);
    const search = page.getByPlaceholder('이름 검색');
    await search.fill('zzzznotfound');

    await page.getByTestId('instance-graph-no-results').getByRole('button', { name: '검색 초기화' }).click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
  });

  test('매우 긴 검색어도 「검색 초기화」 버튼이 잘리지 않고 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openExplore(page);
    // (WD-1810) 300자인 이유: 60자는 오버레이 폭 안에 한 줄로 들어가 감김 클래스가 없어도 통과한다.
    await page.getByPlaceholder('이름 검색').fill('z'.repeat(300));
    const overlay = page.getByTestId('instance-graph-no-results');
    // toBeVisible 은 조상 overflow 에 잘려도 통과하므로, 버튼 전체가 화면 안에 드러나는지 본다 (WD-1810).
    await expect(overlay.getByRole('button', { name: '검색 초기화' })).toBeInViewport({ ratio: 1 });
    // (WD-1127) 공백 없는 긴 검색어가 오버레이 오른쪽 끝을 넘지 않고 감기는지 — 문구 상자 우측 ≤ 오버레이 우측.
    // (WD-1810) 문구는 DelayedStatus(WD-815)가 처음 100ms 동안 aria-hidden 노드로 그렸다가 낭독용 새 노드로 갈아 끼운다.
    // 역할 셀렉터는 aria-hidden 노드를 잡지 않아 교체가 끝난 뒤의 노드만 잡힌다 — 곧 떨어질 노드를 재서 상자가 null 이 되지 않는다.
    const text = overlay.getByRole('paragraph').filter({ hasText: '에 대한 결과가 없습니다.' });
    await expect(text).toBeVisible();
    const textBox = await text.boundingBox();
    const overlayBox = await overlay.boundingBox();
    expect(textBox!.x + textBox!.width).toBeLessThanOrEqual(overlayBox!.x + overlayBox!.width + 0.5);
  });

  test('타입 필터 0건 안내의 「타입 필터 초기화」를 누르면 초점이 「이름 검색」 입력으로 돌아간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openExplore(page);
    const buildingType = page.getByRole('button', { name: /^Building/ });
    await buildingType.click();
    // 전체 활성에서 첫 클릭은 Building 만 끈다(#404) — 끈 타입의 노드('강남타워')만 맞는 검색어를 쓴다
    await expect(buildingType).toHaveAttribute('aria-pressed', 'false');
    const search = page.getByPlaceholder('이름 검색');
    await search.fill('강남타워');

    const overlay = page.getByTestId('instance-graph-no-results');
    await overlay.getByRole('button', { name: '타입 필터 초기화' }).click();
    await expect(overlay).toHaveCount(0);
    await expect(search).toBeFocused();
  });
});
