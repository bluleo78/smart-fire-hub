import type { Page } from '@playwright/test';

import type { GraphData } from '@/types/ontology';

import { createLargeOntologyGraph } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * (WD-378) 지식그래프 「타입 묶기」 레이아웃 회귀 테스트.
 *
 * - 묶기 중 검색/타입 필터 변경은 새 노드가 없으면 레이아웃(fcose)을 다시 돌리지 않고 묶기 좌표를 유지해야 한다
 *   (예전에는 검색어 한 글자마다 전체 fcose가 다시 돌아 탭이 멈췄다).
 * - 큰 그래프 묶기는 시간 상한 안에 끝나고, 배치 중에는 「배치 중…」 표시가 보였다가 끝나면 사라져야 한다.
 *
 * 캔버스(Cytoscape)라 DOM으로 레이아웃을 볼 수 없으므로, E2E 빌드에서 노출되는 window.__ontologyCy에
 * layoutstop 리스너를 달아 "레이아웃이 몇 번 돌았는가"를 센다.
 */

// 테스트에서 쓰는 cy 최소 형태 — 공식 타입을 페이지 컨텍스트로 가져갈 수 없어 필요한 메서드만 선언한다.
type TestCy = {
  on(event: string, handler: () => void): void;
  nodes(sel?: string): {
    length: number;
    map<T>(f: (n: { position(): { x: number; y: number }; width(): number; data(key: string): string }) => T): T[];
  };
  edges(): { length: number };
  getElementById(id: string): { position(): { x: number; y: number } };
};
type TestWindow = { __ontologyCy: TestCy; __layoutStops?: number };
// 「배치 중…」 표시·프레임·레이아웃 시작 시각 기록(페이지 안에서 채운다).
type ProgressRecord = {
  shownAt?: number;
  hiddenAt?: number;
  text?: string;
  ariaLive?: string | null;
  frames: number[];
  layoutStartAt?: number;
};

const BUNDLE_TYPES = ['Incident', 'Damage', 'Cause', 'Building', 'Equipment', 'Regulation'] as const;

/**
 * 타입마다 PER_TYPE개 노드 + 타입을 가로지르는 관계만 있는 소형 그래프(150노드) — 기존 메타노드 분리 테스트와
 * 같은 모양이라, 묶기 좌표가 아니라 평탄 좌표로 복원되는 회귀가 생기면 메타노드가 곧바로 겹친다.
 */
function createBundleGraph(perType = 25): GraphData {
  const nodes = BUNDLE_TYPES.flatMap((type, ti) =>
    Array.from({ length: perType }, (_, i) => ({
      key: `bundle-${ti}-${i}`,
      type,
      name: `${type} 노드 ${i}`,
      sourceChunkCount: 1,
      schemaVersion: 1,
      ontologyId: 1,
    })),
  );
  const edges = nodes.map((n, i) => ({
    subjectKey: n.key,
    type: 'RELATES_TO',
    objectKey: nodes[(i + perType + 7) % nodes.length].key,
  }));
  return { nodes, edges };
}

/** 그래프 탐색 탭에 그래프를 띄우고 렌더된 노드 수가 전량이 될 때까지 기다린다. */
async function openExplore(page: Page, graph: GraphData) {
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, graph);
  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length), {
    timeout: 20_000,
  });
  // (WD-1687) 큰 그래프의 평탄 배치는 요소를 청크로 나눠 숨긴 채 넣고 배치 뒤 청크로 드러낸다 — data-node-count 는 바로 맞지만
  // 캔버스에는 아직 없거나 숨은 노드가 있을 수 있다. 노드를 바로 탭하는 테스트가 빈 요소를 누르지 않게 다 드러날 때까지 기다린다.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const cy = (window as unknown as TestWindow).__ontologyCy;
          return cy.nodes().length - cy.nodes('.layout-pending').length;
        }),
      { timeout: 20_000 },
    )
    .toBe(graph.nodes.length);
}

/** 이 시점부터 끝난 레이아웃 수를 window.__layoutStops에 센다. */
async function countLayoutStops(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.__layoutStops = 0;
    w.__ontologyCy.on('layoutstop', () => {
      w.__layoutStops = (w.__layoutStops ?? 0) + 1;
    });
  });
}

const layoutStops = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__layoutStops ?? 0);

// 묶기 부모/요약 노드(isGroup) 수 — 요약 화면은 expand-collapse를 쓰지 않으므로 접힘 클래스 대신 이걸 센다.
const groupCount = (page: Page) =>
  page.evaluate(() => (window as unknown as TestWindow).__ontologyCy.nodes('[?isGroup]').length);

const collapsedCount = (page: Page) =>
  page.evaluate(
    () => (window as unknown as TestWindow).__ontologyCy.nodes('.cy-expand-collapse-collapsed-node').length,
  );

/**
 * 묶기 레이아웃은 표시를 그릴 프레임을 양보한 뒤(rAF → rAF → setTimeout) 실행된다. "레이아웃이 안 돌았다"를
 * 단언하려면 그 예약이 실행됐을 시점까지 기다려야 하므로, 같은 경로보다 한 프레임 더 길게 기다린다.
 */
async function waitPastDeferredLayout(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => resolve(), 50))),
        ),
      ),
  );
}

/**
 * 셀렉터에 걸린 노드(접힌 메타노드·요약 노드)끼리 원이 겹치는 쌍 목록 — 묶기 좌표가 아닌 평탄 좌표로 복원되거나,
 * 접기 전에 부모 좌표가 갱신되지 않아 전부 원점에 쌓이면 여기서 걸린다.
 */
async function overlappingNodePairs(page: Page, selector = '.cy-expand-collapse-collapsed-node'): Promise<string[]> {
  const metas = await page.evaluate(
    (sel) =>
      (window as unknown as TestWindow).__ontologyCy
        .nodes(sel)
        .map((n) => ({ x: n.position().x, y: n.position().y, w: n.width() })),
    selector,
  );
  const pairs: string[] = [];
  for (let i = 0; i < metas.length; i++) {
    for (let j = i + 1; j < metas.length; j++) {
      const dist = Math.hypot(metas[i].x - metas[j].x, metas[i].y - metas[j].y);
      if (dist < (metas[i].w + metas[j].w) / 2) pairs.push(`${i}-${j}(${Math.round(dist)}px)`);
    }
  }
  return pairs;
}

/**
 * 실제 포인터 탭 대용(WD-1398) — cytoscape 는 포인터 입력 경로에서만 단일 선택을 정리하고 tap 핸들러는
 * 선택을 건드리지 않는다. emit 만으로는 서랍만 바뀌고, select 만으로는 기존 선택이 남아 누적되므로
 * 셋을 함께 해야 실제 탭과 같다. key 는 요약 노드(grp:*)를 포함하므로 셀렉터 파싱 없이 getElementById 로 찾는다.
 */
const clickNode = async (page: Page, key: string) => {
  await page.evaluate((k) => {
    const cy = (window as unknown as {
      __ontologyCy: {
        $: (s: string) => { select(): void; unselect(): void };
        getElementById: (id: string) => { select(): void; unselect(): void; emit(e: string): void };
      };
    }).__ontologyCy;
    cy.$(':selected').unselect();
    const node = cy.getElementById(k);
    node.select();
    node.emit('tap');
  }, key);
};

/** 캔버스에서 선택된 노드들의 id 배열 — 요약 노드(grp:*) 선택이 유지되는지 단언할 때 쓴다. */
const selectedNodeIds = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        __ontologyCy: { $: (s: string) => { map: (f: (e: { id(): string }) => string) => string[] } };
      }
    ).__ontologyCy.$('node:selected').map((e) => e.id()),
  );

/**
 * 캔버스에서 선택된 요소(노드·간선 모두)의 id — 요약 노드와 합친 간선(agg:*)이 함께 남았는지 단언할 때 쓴다.
 * id 만 보므로 순서 차이를 없애기 위해 정렬해 돌려준다.
 */
const selectedElementIds = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        __ontologyCy: { $: (s: string) => { map<T>(f: (e: { id(): string }) => T): T[] } };
      }
    )
      .__ontologyCy.$(':selected')
      .map((e) => e.id())
      .sort(),
  );

/** 요약·묶기 화면의 첫 요약 노드(grp:*) id — 서랍이 가리킬 수 없는 요소를 고를 때 쓴다. */
const summaryNodeId = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        __ontologyCy: { nodes(sel: string): { map<T>(f: (n: { data(k: string): string }) => T): T[] } };
      }
    )
      .__ontologyCy.nodes('[?isGroup]')
      .map((n) => n.data('id'))[0],
  );

/**
 * 캔버스 간선과 각 양쪽 끝 노드 id — 요약 화면이면 합친 간선(agg:*), 묶기 화면이면 실제 간선(e*)이 나온다.
 * 묶기에서는 한쪽 끝이 접힌 번들(grp:*)로 옮겨진 간선도 섞여 나와, 어느 쪽을 고를지는 부르는 쪽이 정한다.
 */
const edgeInfos = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        __ontologyCy: {
          edges(): {
            map<T>(f: (e: { id(): string; source(): { id(): string }; target(): { id(): string } }) => T): T[];
          };
        };
      }
    ).__ontologyCy
      .edges()
      .map((e) => ({ id: e.id(), source: e.source().id(), target: e.target().id() })),
  );

/** 간선 하나를 기존 선택을 지운 뒤 탭한다 — 단일 선택 포인터 탭과 같은 경로. */
const tapEdge = (page: Page, id: string) =>
  page.evaluate((edgeId) => {
    const cy = (window as unknown as {
      __ontologyCy: {
        $: (s: string) => { unselect(): void };
        getElementById(id: string): { select(): void; emit(e: string): void };
      };
    }).__ontologyCy;
    cy.$(':selected').unselect();
    const edge = cy.getElementById(edgeId);
    edge.select();
    edge.emit('tap');
  }, id);

/** 기존 선택을 그대로 두고 간선 하나를 덧선택한다 — 여러 요소가 함께 남는지 볼 때 쓴다. */
const tapEdgeKeepingSelection = (page: Page, id: string) =>
  page.evaluate((edgeId) => {
    const edge = (window as unknown as {
      __ontologyCy: { getElementById(id: string): { select(): void; emit(e: string): void } };
    }).__ontologyCy.getElementById(edgeId);
    edge.select();
    edge.emit('tap');
  }, id);

/** expand-collapse 플러그인 API로 묶기 번들(메타노드)을 펼치거나 접는다 — 캔버스라 큐 아이콘을 누를 수 없다. */
const toggleGroup = (page: Page, id: string, action: 'expand' | 'collapse') =>
  page.evaluate(
    ({ groupId, act }) => {
      const cy = (window as unknown as {
        __ontologyCy: {
          expandCollapse(get: 'get'): Record<'expand' | 'collapse', (n: unknown) => void>;
          getElementById(id: string): unknown;
        };
      }).__ontologyCy;
      cy.expandCollapse('get')[act](cy.getElementById(groupId));
    },
    { groupId: id, act: action },
  );

test.describe('지식그래프 타입 묶기 레이아웃 (WD-378)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('묶기 중 검색어를 바꿔도 레이아웃을 다시 돌리지 않고 접힌 메타노드 배치를 유지한다', async ({
    authenticatedPage: page,
  }) => {
    const graph = createBundleGraph();
    await openExplore(page, graph);

    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page)).toBe(BUNDLE_TYPES.length);
    await countLayoutStops(page);

    // 검색 — 모든 타입에 "노드 1"·"노드 1x"가 있어 6타입이 모두 남는 부분집합(타입당 11개)이 된다.
    const query = '노드 1';
    const expected = graph.nodes.filter((n) => n.name.includes(query)).length;
    await page.getByPlaceholder('이름 검색').fill(query);
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(expected));
    await waitPastDeferredLayout(page);

    // 재배치는 없었고(layoutstop 0회), 그래도 다시 접혀 타입 수만큼의 메타노드만 보이며, 서로 겹치지 않는다.
    expect(await layoutStops(page)).toBe(0);
    expect(await collapsedCount(page)).toBe(BUNDLE_TYPES.length);
    expect(await page.evaluate(() => (window as unknown as TestWindow).__ontologyCy.nodes().length)).toBe(
      BUNDLE_TYPES.length,
    );
    expect(await overlappingNodePairs(page), '검색 후 겹친 메타노드 쌍').toEqual([]);
    // 재배치하지 않으므로 「배치 중…」 표시도 뜨지 않는다.
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    // 검색을 지워 원래 노드로 돌아와도 전부 묶기 좌표가 있는 노드라 재배치하지 않는다.
    await page.getByPlaceholder('이름 검색').fill('');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));
    // 타입 필터로 한 타입을 숨겨도 마찬가지 — 남은 5타입만 접혀 보인다.
    await page.getByTestId('type-filter-panel').getByRole('button', { name: /Regulation/ }).click();
    await expect(page.getByTestId('instance-graph')).toHaveAttribute(
      'data-node-count',
      String(graph.nodes.filter((n) => n.type !== 'Regulation').length),
    );
    await waitPastDeferredLayout(page);
    expect(await layoutStops(page)).toBe(0);
    expect(await collapsedCount(page)).toBe(BUNDLE_TYPES.length - 1);
    expect(await overlappingNodePairs(page), '타입 필터 후 겹친 메타노드 쌍').toEqual([]);

    // 대조군 — 묶기를 껐다 켜면(토글) 다시 배치한다. 카운터가 실제로 레이아웃을 세고 있음을 보장한다.
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page)).toBe(0);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => layoutStops(page)).toBe(1);
    await expect.poll(() => collapsedCount(page)).toBe(BUNDLE_TYPES.length - 1);
  });

  test('묶기 중 검색을 지워 처음 보는 노드가 나타나면 그때는 다시 배치한다', async ({ authenticatedPage: page }) => {
    const graph = createBundleGraph();
    await openExplore(page, graph);

    // 검색으로 일부만 남긴 채 묶는다 — 묶기 좌표는 이 부분집합에만 생긴다.
    const query = '노드 1';
    await page.getByPlaceholder('이름 검색').fill(query);
    await expect(page.getByTestId('instance-graph')).toHaveAttribute(
      'data-node-count',
      String(graph.nodes.filter((n) => n.name.includes(query)).length),
    );
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page)).toBe(BUNDLE_TYPES.length);
    await countLayoutStops(page);

    // 검색을 지우면 묶기 좌표가 없는 노드가 대거 나타난다 — 평탄 좌표 그대로 접으면 타입이 섞이므로 재배치해야 한다.
    await page.getByPlaceholder('이름 검색').fill('');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));
    await expect.poll(() => layoutStops(page)).toBe(1);
    await expect.poll(() => collapsedCount(page)).toBe(BUNDLE_TYPES.length);
    expect(await overlappingNodePairs(page), '재배치 후 겹친 메타노드 쌍').toEqual([]);
  });

  test('큰 그래프 묶기는 상한 시간 안에 타입별 요약 노드로 끝나고 「배치 중…」 표시가 나타났다가 사라진다', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(90_000);
    // 운영 신고 규모(3,071노드)의 약 1/3(1,075노드) — 요약 노드 경로(500노드 초과)를 타면서도 테스트가 수 초 안에 돈다.
    const graph = createLargeOntologyGraph(0.35);
    const countOf = (nodes: GraphData['nodes'], type: string) => nodes.filter((n) => n.type === type).length;
    await openExplore(page, graph);
    // (WD-1686) 평탄 배치를 워커가 비동기로 계산한다 — 처음 열 때의 배치가 끝나 「배치 중…」이 내려간 뒤에 기록을 시작해야
    // 아래 기록이 묶기 배치의 표시만 담고, 묶기 전 좌표도 흩뿌림이 아닌 배치된 자리가 된다.
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    // 배치 중에는 메인 스레드가 막혀 Playwright의 가시성 폴링이 끼어들 수 없다 — 페이지 안에서
    // MutationObserver로 표시가 붙은/떨어진 시각을, rAF로 프레임 시각을, cy 이벤트로 레이아웃 시작 시각을 기록한다.
    await page.evaluate(() => {
      const w = window as unknown as TestWindow & { __wd378: ProgressRecord };
      const rec: ProgressRecord = { frames: [] };
      w.__wd378 = rec;
      const sel = '[data-testid="instance-graph-laying-out"]';
      new MutationObserver(() => {
        const el = document.querySelector(sel);
        if (el && rec.shownAt === undefined) {
          rec.shownAt = performance.now();
          rec.text = el.textContent ?? '';
          rec.ariaLive = el.querySelector('[role="status"]')?.getAttribute('aria-live') ?? null;
        }
        if (!el && rec.shownAt !== undefined && rec.hiddenAt === undefined) rec.hiddenAt = performance.now();
      }).observe(document.body, { childList: true, subtree: true });
      const tick = () => {
        rec.frames.push(performance.now());
        if (rec.hiddenAt === undefined) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      w.__ontologyCy.on('layoutstart', () => {
        rec.layoutStartAt ??= performance.now();
      });
    });

    // 묶기 해제 후 평탄 배치가 묶기 전 그대로 돌아오는지 보려고, 묶기 전 한 노드의 좌표를 기억해 둔다.
    const probeKey = graph.nodes[0].key;
    const flatBefore = await page.evaluate(
      (id) => (window as unknown as TestWindow).__ontologyCy.getElementById(id).position(),
      probeKey,
    );

    const startedAt = Date.now();
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page), { timeout: 30_000 }).toBe(6);
    const elapsed = Date.now() - startedAt;
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    const rec = await page.evaluate(() => (window as unknown as { __wd378: ProgressRecord }).__wd378);
    // 표시가 실제로 나타났다가 사라졌고, 문구·상태 알림 속성을 갖췄다.
    expect(rec.shownAt, '「배치 중…」 표시가 나타나지 않았다').toBeDefined();
    expect(rec.hiddenAt, '「배치 중…」 표시가 사라지지 않았다').toBeDefined();
    expect(rec.text).toContain('배치 중…');
    expect(rec.ariaLive).toBe('polite');
    // 표시가 붙은 뒤 배치가 시작되기 전에 프레임이 한 번 이상 지나갔다 = 멈추기 전에 표시가 칠해졌다.
    expect(rec.layoutStartAt).toBeDefined();
    expect(
      rec.frames.some((f) => f > rec.shownAt! && f < rec.layoutStartAt!),
      '표시가 칠해지기 전에 배치가 시작됐다',
    ).toBe(true);
    // 상한 — 운영 규모(3천 노드)의 수정 전 39.6초와 달리 수 초 안에 끝나야 한다. 부하 머신을 감안해 넉넉히 잡는다.
    expect(elapsed, `묶기 소요 ${elapsed}ms`).toBeLessThan(15_000);

    // 요약 화면: 캔버스에는 타입 수만큼의 요약 노드만 있고(자식 1,075개는 올리지 않음), 라벨에 타입별 노드 수가,
    // 관계는 타입 쌍마다 하나씩(이 그래프는 5쌍)만 그려진다. 요약 노드끼리 겹치지 않는다.
    const summary = await page.evaluate(() => {
      const cy = (window as unknown as TestWindow).__ontologyCy;
      return { nodes: cy.nodes().length, edges: cy.edges().length, labels: cy.nodes('[?isGroup]').map((n) => n.data('label')) };
    });
    expect(summary.nodes).toBe(6);
    expect(summary.edges).toBe(5);
    expect(summary.labels).toContain(`Incident (${countOf(graph.nodes, 'Incident').toLocaleString()})`);
    expect(await overlappingNodePairs(page, '[?isGroup]'), '요약 노드 겹침').toEqual([]);

    // 묶기 중 검색 — 새 타입이 없으므로 재배치(layoutstop) 없이 라벨의 노드 수만 바뀌고, 자리와 분리는 유지된다.
    await countLayoutStops(page);
    const query = '1';
    const matched = graph.nodes.filter((n) => n.name.includes(query));
    await page.getByPlaceholder('이름 검색').fill(query);
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(matched.length));
    await waitPastDeferredLayout(page);
    expect(await layoutStops(page)).toBe(0);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
    const afterSearch = await page.evaluate(() =>
      (window as unknown as TestWindow).__ontologyCy.nodes('[?isGroup]').map((n) => n.data('label')),
    );
    expect(afterSearch).toContain(`Incident (${countOf(matched, 'Incident').toLocaleString()})`);
    expect(await overlappingNodePairs(page, '[?isGroup]'), '검색 후 요약 노드 겹침').toEqual([]);

    // 검색을 지우고 묶기를 끄면 — 요약 화면에는 자식이 없으므로 평탄 좌표 캐시가 그대로 남아 있어야 하고,
    // 전체 노드가 묶기 전 자리로 돌아온다(재배치 없이 복원).
    await page.getByPlaceholder('이름 검색').fill('');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page)).toBe(0);
    // (WD-1698) 묶기 해제는 평탄 청크 경로로 그려지므로 노드가 여러 청크에 걸쳐 들어온다 — 전부 드러날 때까지 기다린다.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as TestWindow).__ontologyCy.nodes().length))
      .toBe(graph.nodes.length);
    const flatAfter = await page.evaluate(
      (id) => (window as unknown as TestWindow).__ontologyCy.getElementById(id).position(),
      probeKey,
    );
    expect(flatAfter.x).toBeCloseTo(flatBefore.x, 5);
    expect(flatAfter.y).toBeCloseTo(flatBefore.y, 5);
    expect(await layoutStops(page)).toBe(0);
  });
});

test.describe('지식그래프 타입 묶기 — 같은 관계 합치기 (WD-377)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('묶으면 타입 쌍 사이의 같은 관계는 한 줄로 합쳐 건수를 보이고, 메타노드 라벨에 노드 수가 붙는다', async ({
    authenticatedPage: page,
  }) => {
    // Incident 12개가 Building 3개에 OCCURRED_AT(12건), 그중 5개가 Cause 2개에 CAUSED_BY(5건),
    // Building 이 Incident 하나를 가리키는 반대 방향 관계 1건(다른 방향은 따로 남아야 한다).
    const node = (key: string, type: string, name: string) => ({
      key,
      type,
      name,
      sourceChunkCount: 1,
      schemaVersion: 1,
      ontologyId: 1,
    });
    const incidents = Array.from({ length: 12 }, (_, i) => node(`inc-${i}`, 'Incident', `화재 ${i}`));
    const buildings = Array.from({ length: 3 }, (_, i) => node(`bld-${i}`, 'Building', `건물 ${i}`));
    const causes = Array.from({ length: 2 }, (_, i) => node(`cause-${i}`, 'Cause', `원인 ${i}`));
    const graph: GraphData = {
      nodes: [...incidents, ...buildings, ...causes],
      edges: [
        ...incidents.map((n, i) => ({ subjectKey: n.key, type: 'OCCURRED_AT', objectKey: buildings[i % 3].key })),
        ...incidents.slice(0, 5).map((n, i) => ({ subjectKey: n.key, type: 'CAUSED_BY', objectKey: causes[i % 2].key })),
        { subjectKey: buildings[0].key, type: 'HOSTED', objectKey: incidents[0].key },
      ],
    };
    await openExplore(page, graph);
    expect(await page.evaluate(() => (window as unknown as TestWindow).__ontologyCy.edges().length)).toBe(18);

    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page)).toBe(3);
    // (WD-1698) 관계 합치기는 마지막 그룹을 접은 다음 프레임에 한다 — 접힌 수만 보고 읽으면 아직 합치기 전일 수 있어
    // 마감이 끝나 「배치 중…」 표시가 내려갈 때까지 기다린다.
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    const view = await page.evaluate(() => {
      const cy = (window as unknown as TestWindow).__ontologyCy as unknown as {
        edges(): { map<T>(f: (e: { data(k: string): unknown; source(): { id(): string }; target(): { id(): string } }) => T): T[] };
        nodes(sel: string): { map<T>(f: (n: { data(k: string): string }) => T): T[] };
      };
      return {
        edges: cy
          .edges()
          .map((e) => `${e.source().id()}>${e.target().id()}|${String(e.data('label'))}|${String(e.data('count') ?? 1)}`)
          .sort(),
        groupLabels: cy.nodes('[?isGroup]').map((n) => n.data('label')).sort(),
      };
    });
    // 관계 이름·방향별로 한 줄씩, 라벨에 건수 — 18가닥이 3줄이 된다
    expect(view.edges).toEqual([
      'grp:Building>grp:Incident|HOSTED|1',
      'grp:Incident>grp:Building|OCCURRED_AT (12)|12',
      'grp:Incident>grp:Cause|CAUSED_BY (5)|5',
    ]);
    expect(view.groupLabels).toEqual(['Building (3)', 'Cause (2)', 'Incident (12)']);

    // 메타노드 하나(Incident)를 펼치면 합친 관계가 되살아나 펼친 자식마다 이어지고, 다시 접으면 도로 합쳐진다
    // (확장 큐 클릭과 같은 플러그인 API 를 부른다 — 캔버스라 큐 아이콘을 직접 누를 수 없다)
    type EdgeView = { data(k: string): unknown };
    const toggleIncident = (action: 'expand' | 'collapse') =>
      page.evaluate((act) => {
        const cy = (window as unknown as TestWindow).__ontologyCy as unknown as {
          expandCollapse(get: 'get'): Record<'expand' | 'collapse', (n: unknown) => void>;
          getElementById(id: string): unknown;
          edges(): { map<T>(f: (e: EdgeView) => T): T[] };
        };
        cy.expandCollapse('get')[act](cy.getElementById('grp:Incident'));
        return cy.edges().map((e) => String(e.data('label')));
      }, action);
    const expanded = await toggleIncident('expand');
    expect(expanded).toHaveLength(18);
    expect(expanded.filter((l) => l === 'OCCURRED_AT')).toHaveLength(12);
    expect(expanded.filter((l) => l === 'CAUSED_BY')).toHaveLength(5);
    expect(expanded.some((l) => l.includes('('))).toBe(false);
    const recollapsed = await toggleIncident('collapse');
    expect(recollapsed.sort()).toEqual(['CAUSED_BY (5)', 'HOSTED', 'OCCURRED_AT (12)']);

    // 묶기를 끄면 개별 관계 18가닥과 원래 노드 이름이 돌아온다
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page)).toBe(0);
    // (WD-1698) 해제는 평탄 요소를 청크로 넣는다(노드 청크 뒤 엣지 청크) — 부모가 사라진 직후에는 엣지가 아직 덜 들어왔을 수 있어
    // 다 들어올 때까지 폴링한다.
    await expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).__ontologyCy.edges().length)).toBe(18);
  });
});

/**
 * (WD-1398 리뷰 후속) 묶기 화면의 선택 동기화 회귀.
 *
 * - 지적 2: 요약 화면의 요약 노드(grp:*)·간선에는 서랍 항목이 없어, 재동기화가 무조건 되돌리면 사용자가
 *   고른 것을 고를 수 없다(고르자마자 선택이 비어 버린다).
 * - 지적 4: 묶기에서 자식을 고른 채 재그리기가 접기를 다시 하면 접힌 자식이 selected 로 남아, 번들을
 *   펼쳤을 때 서랍과 어긋난 선택이 드러난다 — 선택 맞춤은 접기가 끝난 뒤에 해야 한다.
 */
// 판정 태그: 주제가 기하가 아니라 캔버스 선택 상태다 — 실제 cytoscape 인스턴스(fcose 배치·expand-collapse)가 있어야 재현되므로 @platform.
test.describe('지식그래프 묶기 선택 동기화 (WD-1398 리뷰 후속)', { tag: '@platform' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  // 판정 태그: 묶기 배치(fcose)·지연 재그리기와 캔버스 선택 상태 — happy-dom 에서 cytoscape 레이아웃을 돌릴 수 없다.
  test('요약 화면에서 요약 노드를 고르면 서랍 재동기화가 되돌리지 않는다 (지적 2)', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(90_000);
    // 요약 화면(500노드 초과) — 요약 노드에는 서랍 항목이 없어 "서랍 없는 요소만 선택" 예외가 걸리는 자리다.
    const graph = createLargeOntologyGraph(0.35);
    await openExplore(page, graph);

    // 서랍을 미리 열어 둔다 — 요약 화면에는 개별 노드가 없어 서랍을 새로 열 수 없다.
    const drawer = page.getByTestId('node-detail-drawer');
    const first = graph.nodes[0];
    await clickNode(page, first.key);
    await expect(drawer).toContainText(first.name);

    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page), { timeout: 30_000 }).toBe(6);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    // 요약 노드 하나를 고른다 — 서랍은 그대로 개별 노드를 가리키고 캔버스 선택만 바뀐 상태.
    const summaryId = await summaryNodeId(page);
    await clickNode(page, summaryId);
    expect(await selectedNodeIds(page)).toEqual([summaryId]);
    // 재동기화(선택 리스너·지연 재그리기)가 한 번 더 돈 뒤에도 남아 있어야 한다 — 되돌리면 비어 있다.
    await waitPastDeferredLayout(page);
    expect(await selectedNodeIds(page), '요약 노드 선택이 재동기화에서 되돌려졌다').toEqual([summaryId]);
    // 서랍은 요약 노드를 열지 않는다(서랍 항목이 없는 요소) — 서랍은 개별 노드를 그대로 가리킨다.
    await expect(drawer).toContainText(first.name);
  });

  // 판정 태그: 요약 배치와 캔버스 선택 상태 — happy-dom 에서 cytoscape 레이아웃·선택을 돌릴 수 없다.
  test('요약 화면에서 요약 노드와 합친 간선을 함께 고르면 선택이 남는다 (WD-1453 리뷰 지적 1)', { tag: ['@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(90_000);
    // 요약 화면(500노드 초과) — 요약 노드(grp:*)와 합친 간선(agg:*) 은 둘 다 서랍 항목 없는 요소다.
    const graph = createLargeOntologyGraph(0.35);
    await openExplore(page, graph);

    // 서랍을 미리 열어 둔다 — 요약 화면에는 개별 노드가 없어 서랍을 새로 열 수 없다.
    const drawer = page.getByTestId('node-detail-drawer');
    const first = graph.nodes[0];
    await clickNode(page, first.key);
    await expect(drawer).toContainText(first.name);

    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page), { timeout: 30_000 }).toBe(6);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    const summaryId = await summaryNodeId(page);
    await clickNode(page, summaryId);

    // 요약 노드를 고른 채 합친 간선 하나를 덧선택한다 — 기존 선택을 지우지 않고 탭 경로만 부른다.
    // 요약·묶기에서 간선을 서랍 대상이 아닌 것으로 세면(= WD-1453 지적 1 식으로 고치면) 재동기화가
    // 둘 다 되돌려 선택이 비어 버린다.
    const aggId = (await edgeInfos(page))[0].id;
    expect(aggId.startsWith('agg:'), '요약 화면의 합친 간선이어야 한다').toBe(true);
    await tapEdgeKeepingSelection(page, aggId);
    const both = [aggId, summaryId].sort();
    expect(await selectedElementIds(page), '요약 노드+합친 간선 선택이 재동기화에서 되돌려졌다').toEqual(both);

    // 재동기화(선택 리스너·지연 재그리기)가 한 번 더 돈 뒤에도 남아 있어야 한다.
    await waitPastDeferredLayout(page);
    expect(await selectedElementIds(page), '재동기화 뒤에도 요약 노드+합친 간선 선택이 남아야 한다').toEqual(both);
    // 서랍은 요약 노드도 합친 간선도 열지 않는다 — 서랍은 개별 노드를 그대로 가리켜야 한다.
    await expect(drawer).toContainText(first.name);

    // 두 번째 시나리오(리뷰 지적 1 문면) — 합친 간선 하나만 탭해도 재동기화가 되돌리지 않는다.
    // 선택을 비운 뒤 간선만 골라, 간선 단독이 서랍 대상으로 취급돼 선택이 사라지는지 본다.
    await tapEdge(page, aggId);
    await waitPastDeferredLayout(page);
    expect(await selectedElementIds(page), '합친 간선 단독 선택이 재동기화에서 되돌려졌다').toEqual([aggId]);
    await expect(drawer).toContainText(first.name);
  });

  // 판정 태그: expand-collapse 접기·펼치기와 캔버스 선택 상태 — happy-dom 에서 cytoscape 플러그인을 돌릴 수 없다.
  test('묶기 화면에서 펼친 번들의 실제 간선을 서랍이 닫힌 채 탭하면 선택이 남지 않는다 (WD-1453 리뷰 후속 1)', { tag: ['@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(90_000);
    // 묶기 화면(요약 아님, 150노드) — 요약 화면이 아니라야 예외 분기가 요소 종류로 갈리는지 본다.
    const graph = createBundleGraph();
    await openExplore(page, graph);

    // 서랍을 미리 열었다 닫아 "서랍이 닫힌 채"로 만든다 — 리뷰 후속 지적 1 의 첫 번째 갈래다.
    const drawer = page.getByTestId('node-detail-drawer');
    const cause = graph.nodes.find((n) => n.type === 'Cause')!;
    await clickNode(page, cause.key);
    await expect(drawer).toContainText(cause.name);

    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page), { timeout: 30_000 }).toBe(6);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    // 두 번들만 펼쳐 양쪽 끝이 모두 실제 노드인 간선을 캔버스에 다시 만든다 — 한쪽 끝만 펼치면 그쪽은
    // 접힌 번들(grp:*) 안에 있어, 우리가 고르고 싶은 "펼친 번들의 자식 간선"이 되지 않는다.
    await toggleGroup(page, 'grp:Incident', 'expand');
    await toggleGroup(page, 'grp:Damage', 'expand');
    await waitPastDeferredLayout(page);

    const edges = await edgeInfos(page);
    // 묶기는 접힌 번들 쪽 끝으로 옮겨진 간선도 남기므로, 양쪽 다 실제 노드인 간선을 골라야
    // "펼친 번들의 자식 간선"이 된다.
    const realEdges = edges.filter((e) => !e.source.startsWith('grp:') && !e.target.startsWith('grp:'));
    expect(
      realEdges.length,
      `양쪽 끝이 모두 실제 노드인 간선이 없다 — 간선 ${edges.map((e) => `${e.id}(${e.source}→${e.target})`).join(', ')}`,
    ).toBeGreaterThan(0);
    const edge = realEdges[0];
    expect(edge.id.startsWith('agg:'), '요약 화면이 아니라 묶기 화면의 간선이어야 한다').toBe(false);

    await drawer.getByRole('button', { name: '닫기' }).click();
    await expect(drawer).toHaveCount(0);

    await tapEdge(page, edge.id);
    expect(await selectedElementIds(page), '서랍이 닫힌 채 묶기 화면의 실제 간선 선택이 남았다').toEqual([]);
    await waitPastDeferredLayout(page);
    expect(await selectedElementIds(page), '재동기화 뒤에도 실제 간선 선택이 남아야 풀렸다').toEqual([]);
    await expect(drawer).toHaveCount(0);
  });

  // 판정 태그: expand-collapse 접기·펼치기와 캔버스 선택 상태 — happy-dom 에서 cytoscape 플러그인을 돌릴 수 없다.
  test('묶기에서 자식을 고른 뒤 다시 접으면 선택이 남지 않고 펼쳐도 되살아나지 않는다 (지적 4)', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(60_000);
    const graph = createBundleGraph();
    await openExplore(page, graph);
    const drawer = page.getByTestId('node-detail-drawer');
    const child = graph.nodes.find((n) => n.key === 'bundle-0-0')!;

    await clickNode(page, child.key);
    await expect(drawer).toContainText(child.name);

    // 묶기 — fcose 배치가 끝나면 6개 타입이 전부 접힌다.
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page), { timeout: 30_000 }).toBe(6);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    // Incident 번들을 펼쳐 자식을 고른다 — 이 시점의 캔버스 선택은 서랍과 같은 자식이다.
    await toggleGroup(page, 'grp:Incident', 'expand');
    await clickNode(page, child.key);
    await expect.poll(() => selectedNodeIds(page)).toEqual([child.key]);

    // 재그리기(요소 다시 그리기 + 접기)를 배치 없이 한 번 돈다 — 타입 필터로 Cause 를 끈다.
    // 남은 노드는 모두 묶기 좌표에 있어 needsLayout 이 거짓이고, "요소를 그린 뒤 접기 → 그 뒤 선택 맞추기" 경로다.
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Cause/ }).click();
    await expect(page.getByTestId('instance-graph')).toHaveAttribute(
      'data-node-count',
      String(graph.nodes.filter((n) => n.type !== 'Cause').length),
    );
    await expect.poll(() => collapsedCount(page)).toBe(5);

    // 접는 순간 자식 선택은 비워져야 한다 — 지적 4 의 "접힌 뒤에도 selected 로 남는" 회귀.
    // (WD-1452) beforecollapse 가 자식 선택을 비우므로, 접힌 동안 캔버스 선택에 자식이 없다.
    expect(await selectedNodeIds(page), '접힌 번들의 자식이 선택된 채 남았다').not.toContain(child.key);
    await toggleGroup(page, 'grp:Incident', 'expand');
    await waitPastDeferredLayout(page);
    // (WD-1452) 플러그인 API 로 다시 펼치면(번들 미선택) afterexpand 재동기화가 서랍 노드를 캔버스에 다시 고른다 —
    // 서랍이 이 자식을 가리키므로 캔버스 선택도 그 자식 하나여야 서랍과 어긋나지 않는다.
    // 옛 선택이 그대로 되살아난 것이 아니라 서랍(단일 원본)에서 다시 맞춘 결과다 — 서랍을 옮긴 경우는 ontology.spec.ts(WD-1452)가 지킨다.
    expect(await selectedNodeIds(page), '다시 펼친 뒤 캔버스 선택이 서랍 노드와 어긋났다').toEqual([child.key]);
    // 서랍은 자식을 그대로 가리키고 있다 — 서랍 상태와 캔버스 선택이 어긋나 있지 않은지 함께 확인한다.
    await expect(drawer).toContainText(child.name);
  });
});
