import type { Page } from '@playwright/test';

import type { ErrorResponse } from '../../../src/types/auth';
import type { GraphData } from '../../../src/types/ontology';
import { createOntologyGraph } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdApi } from '../../fixtures/hold-api';

/**
 * (WD-1354 리뷰 후속) 그래프 응답을 붙잡아 두고 화면을 연다 — 응답 전 레이아웃을 재고 나서 release() 로 응답을 보낸다.
 * 공용 holdApi 를 쓴다. 나중에 건 라우트가 먼저 잡으므로 setupOntologyMocks 의 기본 그래프 응답보다 이 라우트가 이긴다.
 * 기본 선택 온톨로지(첫 활성)는 id 1 이다.
 * 응답 본문은 200 이면 GraphData, 오류 상태(5xx·403)면 ErrorResponse 다(WD-1372 리뷰 후속 — unknown 이면 200 모킹의 타입 검사가 사라진다).
 */
async function openExploreHeld(page: Page, graph: GraphData | ErrorResponse, status = 200) {
  await setupOntologyMocks(page);
  const { release } = await holdApi(page, 'GET', '/api/v1/ontology/1/graph', status, graph);
  await page.goto('/knowledge-graph/explore');
  return release;
}

/** 그래프 영역(캔버스 + 인스펙터 칸)의 위치·크기와 제목 위치 — 응답 전·후 레이아웃 비교에 쓴다(옆·위 밀림 모두). */
async function layoutBoxes(page: Page) {
  const panel = await page.getByTestId('instance-graph-panel').boundingBox();
  const heading = await page.getByRole('heading', { level: 1 }).first().boundingBox();
  // 상자를 못 얻으면 두 번 다 undefined 끼리 같아 공허하게 통과하므로 먼저 막는다.
  expect(panel).not.toBeNull();
  expect(heading).not.toBeNull();
  return { panel, headingX: heading!.x, headingY: heading!.y };
}

/**
 * (WD-1354) 그래프 탐색 — 적재 그래프가 0건이면 이름 검색·타입 묶기·타입 필터·접기 토글이 눌러도 반응 없는
 * 죽은 컨트롤이라 숨긴다. 노드가 있으면 그대로 보이고, 검색으로 걸러진 0건(WD-1127)은 컨트롤이 출구라 남는다.
 */
test.describe('그래프 탐색 0건 컨트롤 숨김 (WD-1354)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('그래프 응답 전·후 레이아웃이 같다 — 0건 응답이 와도 그래프 영역이 밀리지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const release = await openExploreHeld(page, { nodes: [], edges: [] });

    // 응답 전: 그래프 로딩 스켈레톤 옆에 타입 필터 패널·토글·이름 검색이 그려져 있다.
    await expect(page.getByTestId('graph-loading')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
    await expect(page.getByPlaceholder('이름 검색')).toBeVisible();
    const before = await layoutBoxes(page);

    release();
    await expect(page.getByTestId('instance-graph-empty')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('type-filter-panel')).toHaveCount(0);
    const after = await layoutBoxes(page);

    expect(after).toEqual(before);
  });

  test('그래프 응답 전·후 레이아웃이 같다 — 노드가 있는 응답에서도 그래프 영역이 밀리지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const release = await openExploreHeld(page, createOntologyGraph());

    await expect(page.getByTestId('graph-loading')).toBeVisible({ timeout: 20_000 });
    const before = await layoutBoxes(page);

    release();
    await expect(page.getByTestId('instance-graph')).not.toHaveAttribute('data-node-count', '0', { timeout: 20_000 });
    const after = await layoutBoxes(page);

    expect(after).toEqual(before);
  });

  // (WD-1372) 조회 실패(5xx)·읽기 제한(403)도 0건처럼 응답 전에 그려진 컨트롤이 지워지며 레이아웃이 밀리면 안 된다.
  for (const c of [
    {
      name: '조회 실패(500)',
      status: 500,
      body: { status: 500, error: 'Internal Server Error', message: '그래프를 불러오지 못했습니다.' },
      expectBody: async (page: Page) =>
        expect(page.getByRole('alert').filter({ hasText: '그래프를 불러오지 못했습니다.' }).first()).toBeVisible({
          timeout: 30_000,
        }),
    },
    {
      name: '읽기 제한(403)',
      status: 403,
      body: {
        status: 403,
        error: 'Forbidden',
        code: 'GRAPH_READ_RESTRICTED',
        message: '이 그래프를 볼 권한이 없습니다.',
      },
      expectBody: async (page: Page) =>
        expect(page.getByTestId('graph-read-restricted')).toBeVisible({ timeout: 30_000 }),
    },
  ]) {
    test(`그래프 응답 전·후 레이아웃이 같다 — ${c.name} 응답에도 컨트롤 자리를 지킨다 (WD-1372)`, async ({
      authenticatedPage: page,
    }) => {
      const release = await openExploreHeld(page, c.body, c.status);

      await expect(page.getByTestId('graph-loading')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('type-filter-panel')).toBeVisible();
      await expect(page.getByPlaceholder('이름 검색')).toBeVisible();
      const before = await layoutBoxes(page);

      release();
      await c.expectBody(page);
      await expect(page.getByTestId('type-filter-panel')).toHaveCount(0);
      await expect(page.getByTestId('type-filter-panel-empty-slot')).toHaveAttribute('aria-hidden', 'true');
      await expect(page.getByPlaceholder('이름 검색')).toBeHidden();
      await expect(page.getByRole('button', { name: '타입 묶기' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^타입 필터 (접기|펼치기)$/ })).toHaveCount(0);
      const after = await layoutBoxes(page);

      expect(after).toEqual(before);
    });
  }


  // (WD-1627) 빈 상태·검색 0건 오버레이가 캔버스 중앙을 덮고, 좁은 폭에서는 모바일 타입 필터 칩이 오버레이 위에 보이는지 —
  // 오버레이는 키보드 목록·칩보다 z 이 낮아야 포커스·겹침 시 칩이 위에 보인다.
  test('0건 빈 상태·검색 0건 오버레이가 캔버스를 덮고 모바일 칩이 위에 보인다 (WD-1627)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const release = await openExploreHeld(page, { nodes: [], edges: [] });
    await expect(page.getByTestId('graph-loading')).toBeVisible({ timeout: 20_000 });
    release();
    const empty = page.getByTestId('instance-graph-empty');
    await expect(empty).toBeVisible({ timeout: 20_000 });
    const box = await empty.boundingBox();
    if (!box) throw new Error('빈 상태 오버레이 boundingBox 미확보');
    const hit = await page.evaluate(
      ({ x, y }: { x: number; y: number }) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('[data-testid="instance-graph-empty"]') !== null,
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    );
    expect(hit).toBe(true);

    // 드릴다운으로 타입 필터를 걸고, 검색어가 0건이 되게 한 뒤 칩이 검색 0건 오버레이 위에 보이는지 본다
    await page.route((url) => url.pathname === '/api/v1/ontology/1/graph', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createOntologyGraph()) });
    });
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', /^[1-9]/);
    const list = page.getByTestId('schema-graph-type-list');
    const target = 'Building';
    const item = list.locator('[data-graph-item]', { hasText: target });
    await item.focus();
    await item.click();
    await expect(page).toHaveURL(/\/knowledge-graph\/explore$/);
    await expect(page.getByTestId('instance-graph')).not.toHaveAttribute('data-node-count', '0', { timeout: 20_000 });
    const chip = page.getByTestId('active-type-filter-chip');
    await expect(chip).toBeVisible();
    await expect(chip).toContainText(target);
    await page.getByPlaceholder('이름 검색').fill('zzzznotfound');
    await expect(page.getByTestId('instance-graph-no-results')).toBeVisible();
    await expect(page.getByTestId('active-type-filter-chip')).toBeVisible();
    const chipBox = await page.getByTestId('active-type-filter-chip').boundingBox();
    if (!chipBox) throw new Error('모바일 칩 boundingBox 미확보');
    const chipHit = await page.evaluate(
      ({ x, y }: { x: number; y: number }) => {
        const el = document.elementFromPoint(x, y) as HTMLElement | null;
        return el?.closest('[data-testid="active-type-filter-chip"]') !== null;
      },
      { x: chipBox.x + chipBox.width / 2, y: chipBox.y + chipBox.height / 2 },
    );
    expect(chipHit).toBe(true);
  });

  test('검색 0건 오버레이가 캔버스를 덮는다 (WD-1627)', async ({ authenticatedPage: page }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    await expect(page.getByTestId('instance-graph')).not.toHaveAttribute('data-node-count', '0', { timeout: 20_000 });
    await page.getByPlaceholder('이름 검색').fill('zzzznotfound');
    const overlay = page.getByTestId('instance-graph-no-results');
    await expect(overlay).toBeVisible();
    const box = await overlay.boundingBox();
    if (!box) throw new Error('검색 0건 오버레이 boundingBox 미확보');
    const hit = await page.evaluate(
      ({ x, y }: { x: number; y: number }) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('[data-testid="instance-graph-no-results"]') !== null,
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    );
    expect(hit).toBe(true);
  });
});
