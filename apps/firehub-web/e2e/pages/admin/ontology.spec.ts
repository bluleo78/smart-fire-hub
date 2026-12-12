import type { Locator, Page } from '@playwright/test';

import { createOntologySummaries, MAPPING_ONTOLOGY_ID } from '../../factories/mapping.factory';
import { createEntityTypeMutation, createOntologyGraph, createOntologySchema } from '../../factories/ontology.factory';
import {
  mockFailThenSucceed,
  mockOntologyGraph,
  setupAdminAuth,
  setupOntologyGraphErrorMock,
  setupOntologyGraphRetryMock,
  setupOntologyMocks,
} from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit'; // WD-903: 첫 진입 직후 클릭은 대상이 보일 때까지 먼저 기다린다
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';

/**
 * 지식그래프(구 온톨로지) 시각화 페이지 E2E 테스트
 * - 지식 모델(스키마)/그래프 탐색(인스턴스) 렌더, 탭 전환, 노드 클릭 드로어, 드릴다운 브리지, 범례 필터, 에러 상태를 검증한다.
 * - URL: /knowledge-graph/model(스키마=지식 모델) · /knowledge-graph/explore(인스턴스=그래프 탐색). 탭은 URL(:view)에서 파생.
 * - 페이지는 더 이상 AdminRoute로 게이팅되지 않지만(비관리자 접근은 별도 describe에서 검증), 이 블록은 ADMIN 픽스처로 유지한다.
 * - 백엔드 없이 page.route()로 /api/v1/ontology(/graph)를 모킹한다.
 * - 인스턴스 그래프는 Cytoscape.js(Canvas) 렌더 — DOM 노드가 없으므로 컨테이너의 data-node-count(필터 후 노드 수)와
 *   dev에서 노출되는 window.__ontologyCy로 검증한다. 힘-기반 레이아웃은 비결정적이라 캔버스 좌표 클릭은 쓰지 않는다.
 */

/**
 * 그래프 탐색 탭의 그래프 의존 컨트롤(이름 검색·타입 묶기·타입 필터 패널·패널 접기 토글)이 각각 count 개인지 본다.
 * 읽기 제한(WD-28)·조회 실패(WD-870)·목록 게이트의 확정 상태(WD-894: 목록 오류·403·지식 모델 없음)에선 넷 다 0,
 * 일반 상태에선 넷 다 1 — 넷을 한 묶음으로 단언해 하나만 빠지는 회귀를 잡는다.
 * 목록 로딩 구간은 이 묶음이 아니다(패널 자리는 스켈레톤, 토글만 비활성 — WD-1041): 그 구간엔 expectTypeFilterReserving 를 쓴다.
 */
async function expectGraphControls(page: Page, count: 0 | 1, opts: { slotKept?: boolean } = {}) {
  // count 0 은 「사용자에게 없다」다. 조회 실패·읽기 제한(slotKept)은 레이아웃이 밀리지 않게 자리를 지키려고
  // 이름 검색을 invisible 로 남기므로(WD-1372) 보이지 않음으로 단언한다. 목록 게이트 확정(오류·403·지식 모델 없음)은
  // 자리도 남기지 않으니 DOM 에서 아예 없고 패널 빈 칸도 없어야 한다(WD-894·WD-915 — 죽은 컨트롤·빈 열을 남기지 않는다).
  if (count === 0 && opts.slotKept) await expect(page.getByPlaceholder('이름 검색')).toBeHidden();
  else {
    await expect(page.getByPlaceholder('이름 검색')).toHaveCount(count);
    if (count === 0) await expect(page.getByTestId('type-filter-panel-empty-slot')).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: '타입 묶기' })).toHaveCount(count);
  await expectTypeFilterControls(page, count);
}

/**
 * 타입 필터 패널과 그 접기 토글이 각각 count 개인지 본다 — 두 탭 모두에 있는 컨트롤이라
 * 이름 검색·타입 묶기가 없는 지식 모델 탭(WD-915)은 expectGraphControls 대신 이것만 쓴다.
 * 스켈레톤은 확정 상태에서 항상 0개로 함께 단언한다 — WD-1041: 확정 상태에 스켈레톤이 남으면 WD-894 회귀.
 */
async function expectTypeFilterControls(page: Page, count: 0 | 1) {
  await expect(page.getByTestId('type-filter-panel')).toHaveCount(count);
  await expect(page.getByTestId('type-filter-panel-skeleton')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^타입 필터 (접기|펼치기)$/ })).toHaveCount(count);
}

/**
 * 목록 로딩 구간의 자리 잡기(WD-1041) — 살아 있는 컨트롤은 없고, 자리만 스켈레톤과
 * 비활성 토글이 차지한다. WD-894(로딩에서 컨트롤 숨김)와 모순되지 않게: 보이는 것은
 * 눌리는 컨트롤이 아니라 자리 표시다.
 */
async function expectTypeFilterReserving(page: Page) {
  // 살아 있는 패널은 없다 — 로딩 스켈레톤이 자리를 대신한다.
  await expect(page.getByTestId('type-filter-panel')).toHaveCount(0);
  await expect(page.getByTestId('type-filter-panel-skeleton')).toBeVisible();
  const toggle = page.getByRole('button', { name: /^타입 필터 (접기|펼치기)$/ });
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toBeDisabled();
}

/**
 * 지금부터 온톨로지 목록 GET 을 500 으로 실패시키고, recover() 를 부르면 원래 목록 응답으로 돌린다(WD-915).
 * 나중에 건 라우트가 앞 라우트를 가리므로 setupOntologyMocks 뒤에 부른다 — GET 이 아니거나 회복된 뒤면 앞 라우트로 넘긴다.
 */
async function failOntologyListGet(page: Page) {
  let failing = true;
  await page.route(
    (url) => url.pathname === '/api/v1/ontologies',
    (route) => {
      if (route.request().method() !== 'GET' || !failing) return route.fallback();
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: '목록 조회 실패' }),
      });
    },
  );
  return { recover: () => { failing = false; } };
}

/**
 * 「새 온톨로지」 대화상자에 도메인을 넣고 Enter 로 제출한다 — 생성 성공이 ['ontologies'] 를 무효화해
 * 목록을 다시 받게 하는 계기로 쓴다(WD-915 배경 재조회 시험).
 */
async function submitCreateOntology(page: Page, domain: string) {
  await page.getByRole('button', { name: '새 온톨로지' }).click();
  const dialog = page.getByTestId('ontology-create-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('#ontology-domain').fill(domain);
  await dialog.locator('#ontology-domain').press('Enter');
}
test.describe('지식그래프 시각화 페이지', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  // 인스턴스 그래프의 렌더된(필터 후) 노드 수를 data-node-count 속성으로 단언한다.
  const expectNodeCount = (page: import('@playwright/test').Page, count: number) =>
    expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(count));

  // 실제 포인터 탭 대용(WD-1398) — cytoscape 는 포인터 입력 경로에서만 단일 선택(selectionType 기본 'single')을
  // 정리하고 tap 핸들러(InstanceGraph)는 선택을 건드리지 않는다. emit 만으로는 서랍만 바뀌고, select 만으로는
  // 기존 선택이 남아 누적되므로 셋을 함께 해야 실제 탭과 같다.
  // (WD-1398 지적 6) 노드 찾기는 `cy.$(`#${k}`)` 대신 `getElementById` — 셀렉터 파싱이 없어 콜론(:) 등
  // 특수문자가 든 키도 이스케이프 없이 안전하다(InstanceGraph 의 동기화와 같은 방식).
  const clickNode = async (page: Page, key: string) => {
    await page.evaluate((k) => {
      const cy = (window as unknown as {
        __ontologyCy: {
          $: (s: string) => { select(): void; unselect(): void };
          getElementById: (id: string) => { select(): void; unselect(): void; emit(e: string): void };
        };
      }).__ontologyCy;
      cy.$(':selected').unselect(); // ① 기존 선택 해제 — 실제 단일 선택 탭이 하는 일
      const node = cy.getElementById(k);
      node.select(); // ② 캔버스 선택
      node.emit('tap'); // ③ tap → 캔버스 핸들러 → 서랍 열기
    }, key);
  };

  // (WD-1282 평탄 모드) 타입 필터로 숨긴 노드는 캔버스에서 없어지지 않고 filtered-out(display:none)만 받는다 —
  // "아직 안 그려졌다"는 이 클래스로 본다(node.empty() 는 더이상 이 시점에 참이 아니다).
  const isNodeHidden = (page: Page, key: string) =>
    page.evaluate((id) => {
      const cy = (window as unknown as {
        __ontologyCy?: { getElementById: (k: string) => { empty(): boolean; hasClass: (c: string) => boolean } };
      }).__ontologyCy;
      if (!cy) return true;
      const node = cy.getElementById(id);
      return node.empty() || node.hasClass('filtered-out');
    }, key);

  // 캔버스 뷰포트 중앙과 대상 노드의 렌더 좌표 사이 거리(px) — 대상이 아직 안 그려져 있으면 Infinity.
  // 중앙 이동 애니메이션(300ms)이 끝날 때까지 expect.poll 로 기다려 단언한다(WD-1398 지적 5).
  const centerDistance = (page: Page, key: string) =>
    page.evaluate((id) => {
      const cy = (window as unknown as {
        __ontologyCy?: {
          getElementById: (k: string) => { empty(): boolean; renderedPosition(): { x: number; y: number } };
          width(): number;
          height(): number;
        };
      }).__ontologyCy;
      if (!cy) return Number.POSITIVE_INFINITY;
      const node = cy.getElementById(id);
      if (node.empty()) return Number.POSITIVE_INFINITY;
      const p = node.renderedPosition();
      return Math.hypot(p.x - cy.width() / 2, p.y - cy.height() / 2);
    }, key);

  // (리뷰 후속 7) 대상 노드와 "그래프 전체 중심"이 각각 뷰포트 중앙에서 얼마나 떨어져 있는지(px) —
  // fit(화면 맞춤)만 마지막에 일어나면 그래프 중심이 중앙에 오므로, 대상만 중앙 단언을 하면 fit 이
  // 중앙 이동을 대신한 경우와 구분되지 않는다. 두 값을 함께 봐야 "중앙 이동이 따로 끝까지 살아 있었다"가
  // 성립한다. 대상이 아직 안 그려져 있으면 target 은 Infinity.
  const centerOffsets = (page: Page, key: string) =>
    page.evaluate((id) => {
      const cy = (window as unknown as {
        __ontologyCy?: {
          getElementById: (k: string) => { empty(): boolean; renderedPosition(): { x: number; y: number } };
          elements: () => {
            not: (s: string) => {
              renderedBoundingBox: (o?: Record<string, boolean>) => { x1: number; y1: number; w: number; h: number };
            };
          };
          width: () => number;
          height: () => number;
        };
      }).__ontologyCy;
      if (!cy) return { target: Number.POSITIVE_INFINITY, graphCenter: Number.POSITIVE_INFINITY };
      const node = cy.getElementById(id);
      if (node.empty()) return { target: Number.POSITIVE_INFINITY, graphCenter: Number.POSITIVE_INFINITY };
      const bb = cy.elements().not('.filtered-out').renderedBoundingBox({ includeLabels: false });
      const p = node.renderedPosition();
      return {
        target: Math.hypot(p.x - cy.width() / 2, p.y - cy.height() / 2),
        graphCenter: Math.hypot(bb.x1 + bb.w / 2 - cy.width() / 2, bb.y1 + bb.h / 2 - cy.height() / 2),
      };
    }, key);

  // 탭 전환: 탭 값은 URL 에서 나오므로 앞 탭의 이동이 끝나야 다음 탭이 먹는다. 전환 직후 툴바가 다시
  // 그려지는 순간에는 누른 요소가 자리를 바꿔 클릭이 새어 나갈 수 있어, 이동이 확인될 때까지 다시
  // 눌러 본다(같은 탭을 다시 눌러도 이동은 한 번이다).
  const switchTab = async (page: Page, name: string, url: RegExp) => {
    await expect(async () => {
      await page.getByRole('tab', { name }).click();
      await expect(page).toHaveURL(url);
    }).toPass({ timeout: 15000 });
  };

  // 캔버스에서 선택된 노드들의 id 배열 — 개수와 대상을 함께 단언해 남은 선택이 없음을 검증한다.
  const selectedNodeIds = (page: Page) =>
    page.evaluate(() => {
      const cy = (window as unknown as {
        __ontologyCy: { $: (s: string) => { length: number; map: (f: (e: { id(): string }) => string) => string[] } };
      }).__ontologyCy;
      return cy.$('node:selected').map((e) => e.id());
    });

  test(
    '범례 6타입 + 스키마 탭 6노드가 렌더링된다',
    { tag: '@smoke' },
    async ({ authenticatedPage: page }) => {
      await setupOntologyMocks(page);
      await page.goto('/knowledge-graph/model');

      // 타입 필터 패널: 6타입 토글 버튼 표시(리스트 영역 기준 — 검색/전체 버튼 제외)
      await expect(page.getByTestId('type-filter-panel')).toBeVisible();
      await expect(page.getByTestId('type-filter-list').getByRole('button')).toHaveCount(6);

      // 스키마 탭(기본 탭)도 Cytoscape 렌더 — 엔티티 타입 노드 6개(data-node-count로 검증)
      await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
    },
  );

  test(
    '인스턴스 그래프 탭으로 전환하면 모킹 노드 수만큼 렌더된다',
    { tag: '@smoke' },
    async ({ authenticatedPage: page }) => {
      const graph = createOntologyGraph();
      await setupOntologyMocks(page);
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));

      await page.getByRole('tab', { name: '그래프 탐색' }).click();

      // 모킹 그래프의 노드 수(7개)만큼 Cytoscape 노드가 렌더된다(data-node-count로 검증)
      await expectNodeCount(page, graph.nodes.length);
      // 캔버스 뒤 dev 노출 cy 인스턴스로도 실제 노드/엣지 수를 교차 검증
      const counts = await page.evaluate(() => {
        const cy = (window as unknown as { __ontologyCy?: { nodes(): { length: number }; edges(): { length: number } } })
          .__ontologyCy;
        return cy ? { nodes: cy.nodes().length, edges: cy.edges().length } : null;
      });
      expect(counts).toEqual({ nodes: graph.nodes.length, edges: graph.edges.length });
    },
  );

  // 회귀 가드(WD-373): 390 폭에서 「이름 검색」 칸이 온톨로지 선택 상자 옆에 붙어 90px(글자 영역 18px)로 줄어,
  // 입력한 검색어가 한두 글자만 보였다. 이제 최소 폭을 넘지 않으면 다음 줄로 내려가 넓게 보인다.
  test('모바일 폭(390)에서 「이름 검색」 칸이 줄지 않고 검색어가 보인다 (WD-373)', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');

    const search = page.getByPlaceholder('이름 검색');
    await expect(search).toBeVisible();
    await search.fill('테헤란로 105');
    const box = (await search.boundingBox())!;
    // 예전엔 90px — 최소 폭(192px) 이상
    expect(box.width).toBeGreaterThanOrEqual(190);
    // 입력값이 칸 안에 다 들어간다(가로 스크롤로 잘리지 않음)
    const overflow = await search.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('노드 클릭(tap) 시 상세 드로어에 이름과 인접 관계가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // 드로어 도킹 검증용: 선택 전 그래프 캔버스 폭을 기록한다.
    const graphBefore = await page.getByTestId('instance-graph').boundingBox();

    // Building 노드(강남타워)를 tap — canvas라 좌표 클릭 대신 cy에서 프로그래매틱 tap을 발생시킨다.
    // outgoing(HAS_EQUIPMENT)·incoming(OCCURRED_AT x2) 관계를 모두 가진다.
    await page.evaluate((key) => {
      (window as unknown as { __ontologyCy: { $(sel: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${key}`)
        .emit('tap');
    }, building.key);

    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();

    // 도킹 회귀 방지(입력→처리→출력): 노드 선택 시 그래프가 드로어 폭만큼 줄고(min-w-0),
    // 드로어가 패널(overflow-hidden) 밖으로 잘리지 않아야 한다. toBeVisible만으로는 클리핑을 못 잡는다.
    const graphAfter = await page.getByTestId('instance-graph').boundingBox();
    const drawerBox = await drawer.boundingBox();
    const panelBox = await page.getByTestId('instance-graph-panel').boundingBox();
    expect(graphAfter!.width).toBeLessThan(graphBefore!.width);
    // 드로어 우측 끝이 패널 우측 경계 안에 있어야 한다(잘리지 않음).
    expect(drawerBox!.x + drawerBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 1);
    // 클릭한 노드의 이름이 드로어에 표시된다
    await expect(drawer).toContainText(building.name);
    // 나가는 관계: HAS_EQUIPMENT → 스프링클러설비
    await expect(drawer).toContainText('HAS_EQUIPMENT');
    await expect(drawer).toContainText('스프링클러설비');
    // 들어오는 관계: OCCURRED_AT ← 강남구 오피스텔 화재
    await expect(drawer).toContainText('OCCURRED_AT');
  });

  // 5-4: schemaVersion이 현재 온톨로지 버전과 같으면 "적재 시점 스키마 v{N}"만 표시(구버전 강조 없음).
  test('노드의 schemaVersion이 현재 스키마와 같으면 구버전 표시 없이 버전만 노출된다', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const incident1 = graph.nodes.find((n) => n.key === 'incident-1')!; // factory: schemaVersion=1
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    await page.evaluate((key) => {
      (window as unknown as { __ontologyCy: { $(sel: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${key}`)
        .emit('tap');
    }, incident1.key);

    const versionBadge = page.getByTestId('node-schema-version');
    await expect(versionBadge).toHaveText('적재 시점 스키마 v1');
    await expect(versionBadge).not.toContainText('구버전');
  });

  // 5-4: schemaVersion이 없는 노드(스탬프 도입 이전 레거시 적재)는 버전 표시 자체를 생략한다.
  test('노드에 schemaVersion이 없으면(레거시) 버전 표시가 나타나지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const incident2 = graph.nodes.find((n) => n.key === 'incident-2')!; // factory: schemaVersion=null
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    await page.evaluate((key) => {
      (window as unknown as { __ontologyCy: { $(sel: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${key}`)
        .emit('tap');
    }, incident2.key);

    await expect(page.getByTestId('node-detail-drawer')).toBeVisible();
    await expect(page.getByTestId('node-schema-version')).toHaveCount(0);
  });

  // 5-4: 노드의 schemaVersion이 현재 온톨로지 버전보다 낮으면 구버전 적재임을 강조 표시한다.
  test('노드의 schemaVersion이 현재 스키마보다 낮으면 구버전 표시가 강조된다', async ({
    authenticatedPage: page,
  }) => {
    const schema = createOntologySchema({ schemaVersion: 2 });
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.key === 'building-1')!; // factory: schemaVersion=1 (<2)
    // 인스턴스 탭의 "구버전" 배지 기준은 이제 schemaVersionByOntologyId(/ontologies 목록에서 파생) 맵이다
    // (#678) — building 노드의 ontologyId(factory: 1)로 이 맵에서 id=1 온톨로지의 schemaVersion을
    // 찾아 비교하므로, /ontologies 응답의 id=1 항목이 override된 schema(=2)와 같은 버전을 담고 있어야
    // 한다. /ontology/1은 지식 모델(스키마) 탭이 별도로 읽는 값이라 함께 모킹해 둔다.
    await mockApi(page, 'GET', '/api/v1/ontology/1', schema);
    await mockApi(
      page,
      'GET',
      '/api/v1/ontologies',
      createOntologySummaries().map((o) => (o.id === 1 ? { ...o, schemaVersion: 2 } : o)),
    );
    await mockOntologyGraph(page, graph);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    await page.evaluate((key) => {
      (window as unknown as { __ontologyCy: { $(sel: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${key}`)
        .emit('tap');
    }, building.key);

    await expect(page.getByTestId('node-schema-version')).toHaveText('적재 시점 스키마 v1(구버전)');
  });

  test('인스펙터 관계 클릭 시 인접 노드로 이동한다(내비게이션)', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    const equipment = graph.nodes.find((n) => n.name === '스프링클러설비')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // 강남타워(Building) tap → 인스펙터 오픈(HAS_EQUIPMENT → 스프링클러설비 보유).
    await page.evaluate((key) => {
      (window as unknown as { __ontologyCy: { $(sel: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${key}`)
        .emit('tap');
    }, building.key);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toContainText(building.name);

    // 관계 대상(스프링클러설비) 버튼 클릭 → 인스펙터가 대상 노드로 갱신(타입 헤더 Equipment).
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading')).toContainText('Equipment');
    await expect(drawer).toContainText('스프링클러설비');

    // 캔버스 선택도 대상 노드로 이동한다(입력→처리→출력).
    const selectedId = await page.evaluate(() => {
      const cy = (window as unknown as { __ontologyCy: { $(s: string): { length: number; map(f: (e: { id(): string }) => string): string[] } } })
        .__ontologyCy;
      const sel = cy.$('node:selected');
      return sel.length ? sel.map((e) => e.id())[0] : null;
    });
    expect(selectedId).toBe(equipment.key);
  });

  test('인스펙터 관계에서 타입 필터로 숨은 노드로 이동하면 캔버스의 이전 선택이 풀린다 (WD-1397)', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    const equipmentCount = graph.nodes.filter((n) => n.type === 'Equipment').length;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // Equipment 타입을 필터로 숨긴다 → 캔버스에서 Equipment 노드가 사라진다.
    // (필터 변경은 캔버스 요소를 통째로 다시 그려 선택이 풀리므로, 선택은 필터 적용 뒤에 만든다.)
    const equipmentButton = page.getByTestId('type-filter-panel').getByRole('button', { name: /Equipment/ });
    await expect(equipmentButton).toHaveAttribute('aria-pressed', 'true');
    await equipmentButton.click();
    await expect(equipmentButton).toHaveAttribute('aria-pressed', 'false');
    await expectNodeCount(page, graph.nodes.length - equipmentCount);

    // 강남타워(Building) tap → 인스펙터 오픈(관계 목록에는 숨은 스프링클러설비도 남아 있다).
    // 프로그래매틱 tap 은 캔버스 선택을 만들지 않으므로 실제 클릭처럼 select() 도 함께 한다.
    await page.evaluate((key) => {
      const node = (window as unknown as {
        __ontologyCy: { $(sel: string): { emit(e: string): void; select(): void } };
      }).__ontologyCy.$(`#${key}`);
      node.emit('tap');
      node.select();
    }, building.key);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toContainText(building.name);
    // 캔버스에서 선택된 노드 수 — 서랍 이동 전후로 같은 방식으로 읽는다.
    const countSelectedNodes = () =>
      page.evaluate(() => {
        const cy = (window as unknown as { __ontologyCy: { $(s: string): { length: number } } }).__ontologyCy;
        return cy.$('node:selected').length;
      });
    expect(await countSelectedNodes()).toBe(1);

    // 서랍 관계에서 숨은 노드(스프링클러설비)로 이동 → 서랍은 대상 노드로 바뀐다.
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading')).toContainText('Equipment');

    // 캔버스에는 대상이 없으므로, 서랍과 어긋나지 않게 이전 선택(Building)이 풀려야 한다(입력→처리→출력).
    expect(await countSelectedNodes()).toBe(0);
  });

  test('같은 노드로 되돌아오면 캔버스 선택도 다시 그 노드가 된다 (WD-1398 1)', async ({ authenticatedPage: page }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    const equipment = graph.nodes.find((n) => n.name === '스프링클러설비')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // 캔버스의 선택 전체를 id 배열로 읽는다 — 개수(===1)와 대상을 함께 단언해 남은 선택이 없음을 검증한다.
    const selectedIds = async () =>
      page.evaluate(() => {
        const cy = (window as unknown as {
          __ontologyCy: { $: (s: string) => { length: number; map: (f: (e: { id(): string }) => string) => string[] } };
        }).__ontologyCy;
        return cy.$('node:selected').map((e) => e.id());
      });

    const drawer = page.getByTestId('node-detail-drawer');
    // (1) 캔버스에서 강남타워 클릭 — 서랍과 캔버스 선택이 함께 building 을 가리킨다.
    await clickNode(page, building.key);
    await expect(drawer).toContainText(building.name);
    expect(await selectedIds()).toEqual([building.key]);

    // (2) 서랍 관계로 Equipment 로 이동 — 서랍이 바뀌면 캔버스 선택도 Equipment 로 따라간다.
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading')).toContainText('Equipment');
    expect(await selectedIds()).toEqual([equipment.key]);

    // (3) 캔버스에서 강남타워를 다시 클릭 — 서랍과 캔버스 선택이 함께 building 으로 돌아온다.
    await clickNode(page, building.key);
    await expect(drawer).toContainText(building.name);
    expect(await selectedIds()).toEqual([building.key]);

    // (4) 서랍의 관계로 다시 Equipment 로 되돌아오기 — 같은 대상으로 되돌아와도 서랍과 캔버스 선택이 다시 맞는다.
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading')).toContainText('Equipment');
    expect(await selectedIds()).toEqual([equipment.key]);
  });

  test('숨겼던 타입이 다시 보이면 서랍이 가리키던 노드가 캔버스에 선택된다 (WD-1398 2)', async ({ authenticatedPage: page }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    const equipment = graph.nodes.find((n) => n.name === '스프링클러설비')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    const drawer = page.getByTestId('node-detail-drawer');
    await clickNode(page, building.key);
    await expect(drawer).toContainText(building.name);

    // Equipment 타입을 숨긴다 — 기존 타입 필터 테스트와 같은 셀렉터.
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Equipment/ }).click();
    await expectNodeCount(page, graph.nodes.length - 1);

    // 숨은 상태에서 서랍 관계로 Equipment 노드로 이동 — 캔버스에는 아직 없다.
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading')).toContainText('Equipment');

    // (리뷰 소소) 기준선 — 중앙 이동 전에 뷰포트를 옮겨 둬, 중앙 이동이 일어나지 않았을 때도
    // 노드가 우연히 중앙 근처라 통과해 버리는 일을 막는다(중앙 이동이 이 옮긴 값을 되돌린다).
    await page.evaluate(() => {
      const cy = (window as unknown as {
        __ontologyCy: { pan(): { x: number; y: number }; pan(p: { x: number; y: number }): void };
      }).__ontologyCy;
      const before = cy.pan();
      cy.pan({ x: before.x + 300, y: before.y + 200 });
    });

    // 다시 켜면 선택·중앙 이동이 된다.
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Equipment/ }).click();
    await expect(page.getByTestId('instance-graph')).toHaveAttribute(
      'data-node-count', String(graph.nodes.length),
    );
    expect(await selectedNodeIds(page)).toEqual([equipment.key]);

    // (WD-1398 지적 5) 완료 기준 2의 「중앙 이동」까지 단언한다 — 선택만 단언하면 배치(layout) 전에
    // 중앙으로 옮겼다가 레이아웃이 덮어써도 통과했을 것이다. 중앙 이동 애니메이션(300ms)이 끝날 때까지
    // 대상 노드의 렌더 좌표가 뷰포트 중앙 근처인지를 폴링한다.
    await expect.poll(() => centerDistance(page, equipment.key), { timeout: 5000 }).toBeLessThan(50);
  });

  // (리뷰 중요 3 → 리뷰 후속 7) 「숨었다가 다시 보이면」의 선택·중앙 이동 — 앞의 WD-1398 2 는 좌표 캐시가
  // 남아 레이아웃 없이 끝나므로, 이 사례는 온톨로지 콤보박스 왕복으로 그래프 참조를 바꿔 보려 했다.
  // 왕복 자체는 isNewGraph 로 좌표 캐시를 비우고 다시 배치하지만(아래 주석), "다시 보이는 순간"에는
  // 캔버스가 같은 그래프의 평탄 화면을 그대로 들고 있어 빠른 경로(fast path — 요소를 지우지 않고 숨김
  // 클래스만 토글, 왕복 때 캐시에서 빠진 노드만 부분 배치)를 지난다. 그래서 이 사례는 "빠른 경로에서
  // 다시 보이면 선택·중앙 이동이 유지되는지"를 확인하고, 요소를 아예 지웠다 다시 만드는 전체 배치 경로는
  // 바로 아래 「검색으로 전부 숨긴 뒤」 사례가 맡는다.
  // 판정 태그: 캔버스 좌표(중앙 이동 거리) 단언 — happy-dom 은 cytoscape 렌더 좌표를 잴 수 없다.
  test('숨었던 노드를 다시 보일 때 빠른 경로여도 선택·중앙 이동이 유지된다 (WD-1398 빠른 경로)', { tag: ['@layout'] }, async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    const equipment = graph.nodes.find((n) => n.name === '스프링클러설비')!;
    await setupOntologyMocks(page);
    // id=2 스키마를 id=1 과 같은 타입 목록으로 덮어쓴다 — 왕복 중 #412 타입 자동 동기화가 타입
    // 목록을 "전혀 새로 등장한 타입"으로 오판해 숨긴 Equipment 를 다시 켜는 것을 막는다.
    await mockApi(page, 'GET', '/api/v1/ontology/2', createOntologySchema());
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    const selector = page.getByRole('combobox', { name: '온톨로지 선택' });
    // (예열) 온톨로지를 한 번 왕복해 id=2 그래프·스키마 쿼리 캐시를 미리 채운다 — 지금 activeTypes 가
    // 빈 Set(전체 표시)이라 #412 자동 동기화의 add 가 막혀 있는 틈에 캐시를 채워, 뒤의 본 왕복에서는
    // 스키마 로딩 공백(undefined → [])이 없어 숨긴 Equipment 가 다시 켜지지 않게 한다.
    await selector.click();
    await page.getByRole('option', { name: '건축물 대장' }).click();
    await expect(selector).toContainText('건축물 대장');
    await expectNodeCount(page, graph.nodes.length);
    await selector.click();
    await page.getByRole('option', { name: '화재조사 보고서' }).click();
    await expect(selector).toContainText('화재조사 보고서');
    await expectNodeCount(page, graph.nodes.length);

    const drawer = page.getByTestId('node-detail-drawer');
    await clickNode(page, building.key);
    await expect(drawer).toContainText(building.name);

    // Equipment 를 숨긴다 — 이후 캔버스에 없는 동안 좌표 캐시에서 빠지게 한다.
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Equipment/ }).click();
    await expectNodeCount(page, graph.nodes.length - 1);

    // 온톨로지를 id=2 로 갔다가 되돌린다(예열된 캐시라 로딩 공백 없음 — 숨긴 Equipment 유지).
    // 두 이동 모두 isNewGraph 다 — prevGraphRef 는 직전에 그린 그래프를 들고 있어, id=1 로 돌아와도
    // 참조는 방금 그린 id=2 그래프와 다르다. 그래서 돌아오는 이동도 좌표 캐시를 비우고 다시 배치하고,
    // 서랍은 탭을 바꾸지 않아 그대로 남아 요소가 흔들리지 않는다.
    await selector.click();
    await page.getByRole('option', { name: '건축물 대장' }).click();
    await expect(selector).toContainText('건축물 대장');
    await expectNodeCount(page, graph.nodes.length - 1);
    await selector.click();
    await page.getByRole('option', { name: '화재조사 보고서' }).click();
    await expect(selector).toContainText('화재조사 보고서');
    await expectNodeCount(page, graph.nodes.length - 1);

    // 왕복 뒤에도 숨김이 유지됐는지 확인한다 — #412 가 다시 켜면 배치 경로 검증이 무의미하다.
    await expect(page.getByTestId('type-filter-list').getByRole('button', { name: /^Equipment/ })).toHaveAttribute(
      'aria-pressed', 'false',
    );

    // 왕복 뒤 서랍 관계로 숨은 노드로 이동 — 아직은 안 그려져 있고(중앙 이동 대기가 남는 시점) 선택도 없다.
    await expect(drawer.getByRole('heading')).toContainText('Building');
    await expect(drawer.getByRole('button', { name: '스프링클러설비' })).toBeVisible();
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading')).toContainText('Equipment');
    expect(await isNodeHidden(page, equipment.key)).toBe(true);
    expect(await selectedNodeIds(page)).toEqual([]);

    // 다시 켜면 빠른 경로로 다시 보인다 — 캔버스에 같은 그래프의 평탄 화면이 남아 있어(재마운트 없음)
    // 요소는 지우지 않고 숨김 클래스만 토글하고, 왕복 때 캐시에서 빠진 Equipment 만 부분 배치를 받는다.
    // 요소를 지웠다 다시 만드는 전체 배치의 끝 중앙 이동은 아래 사례가 맡는다.
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Equipment/ }).click();
    await expectNodeCount(page, graph.nodes.length);
    expect(await selectedNodeIds(page)).toEqual([equipment.key]);
    await expect.poll(() => centerDistance(page, equipment.key), { timeout: 5000 }).toBeLessThan(50);
  });

  // (리뷰 후속 7) 레이아웃을 실제로 도는 **비-빠른** 평탄 경로의 중앙 이동 — 위 사례는 재마운트 없이
  // 캔버스가 같은 그래프의 평탄 화면을 그대로 들고 있어 빠른 경로(fast path)만 지나므로, 「배치 전에
  // 옮겼다가 fit 이 덮으면 중앙이 사라지는가」(지적 1)를 잡지 못한다. 렌더 이펙트는 캔버스 상태
  // (canvasGraphRef·palette·묶기 표식)와 prop 이 어긋날 때만 요소를 다시 그리는 경로로 가고, 새 cy 를 만든
  // 뒤(탭 왕복 = InstanceGraph 재마운트) "보이는 노드가 하나도 없는 동안"엔 fresh 표식이 꺼지지 않는다
  // (보이는 노드가 있어야 첫 배치에서 꺼진다). 그래서 이름 검색으로 전부 숨긴 채 탭을 왕복하고, 그 뒤
  // 서랍이 가리키는 노드를 다시 보이게 해 요소 재생성 → 전체 레이아웃 → 배치 끝의 중앙 이동 순서가
  // 실제로 도는지 단언한다.
  // 판정 태그: 뷰포트 좌표(대상·그래프 중심) 단언 + 탭 실제 전환 — happy-dom 은 cytoscape 기하와 실제 탭 입력을 재지 못한다.
  test('검색으로 전부 숨긴 뒤 다시 보이면 전체 배치가 끝난 뒤 중앙으로 이동한다 (WD-1398 비-빠른 배치)', { tag: ['@layout', '@input'] }, async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    const equipment = graph.nodes.find((n) => n.name === '스프링클러설비')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    const drawer = page.getByTestId('node-detail-drawer');
    await clickNode(page, building.key);
    await expect(drawer).toContainText(building.name);

    // 이름 검색으로 노드를 하나도 보이지 않게 한다 — 보이는 노드가 0 이어야 재마운트된 cy 가
    // fresh 표식을 지우지 않고(표식은 보이는 노드가 있을 때의 배치에서만 꺼진다) 다음 렌더가
    // 빠른 경로를 건너뛴다.
    const search = page.getByPlaceholder('이름 검색');
    await search.fill('존재하지 않는 노드 이름');
    await expectNodeCount(page, 0);

    // 지식 모델 탭으로 갔다가 돌아온다 — 라우트(:view)는 그대로라 페이지 상태(서랍·검색)는 유지되고,
    // 탭 안의 InstanceGraph 만 언마운트/재마운트된다.
    await switchTab(page, '지식 모델', /\/knowledge-graph\/model$/);
    await switchTab(page, '그래프 탐색', /\/knowledge-graph\/explore$/);
    await expectNodeCount(page, 0);

    // 돌아온 뒤 서랍 관계가 다시 그려질 때까지 기다렸다 누른다 — 재마운트 직후 서랍이 다시 그려지는
    // 도중에는 관계 버튼이 잠깐 없다.
    const relation = drawer.getByRole('button', { name: '스프링클러설비' });
    await expect(drawer.getByRole('heading')).toContainText('Building');
    await expect(relation).toBeVisible({ timeout: 20000 });
    await relation.click();
    await expect(drawer.getByRole('heading')).toContainText('Equipment');
    expect(await isNodeHidden(page, equipment.key)).toBe(true);
    expect(await selectedNodeIds(page)).toEqual([]);

    // 검색을 지운다 — 보이는 노드가 생기는 이 렌더가 요소 재생성 + 전체 레이아웃을 도는 비-빠른 경로다.
    await search.fill('');
    await expectNodeCount(page, graph.nodes.length);
    await expect.poll(async () => selectedNodeIds(page), { timeout: 5000 }).toEqual([equipment.key]);
    // 배치·화면 맞춤(fit)이 중앙 이동을 덮지 않는지 — 배치가 끝난 뒤(layoutstop)에 옮기는지 단언한다.
    // fit 만 일어났다면 뷰포트 중앙에는 "그래프 전체의 중심"이 오고, 대상 노드는 우연히 중앙 근처에
    // 있을 수도 있다 — 그래서 두 값을 함께 본다. 대상이 중앙이면서 **그래프 중심은 중앙에서 떨어져**
    // 있어야 "중앙 이동이 따로 끝까지 살아 있었다"가 성립하고, fit 이 마지막이라면 그래프 중심 쪽이
    // 0 에 가까워 이 단언이 깨진다(대상 단언 하나만으로는 배치·맞춤만으로도 통과할 수 있다).
    await expect.poll(async () => (await centerOffsets(page, equipment.key)).target, { timeout: 5000 }).toBeLessThan(
      50,
    );
    const offsets = await centerOffsets(page, equipment.key);
    expect(offsets.graphCenter, '그래프 중심이 중앙에 있으면 fit 만으로 통과하는 단언이다').toBeGreaterThan(50);
  });

  test('서랍을 닫으면 캔버스 선택도 풀린다 (WD-1398 3)', async ({ authenticatedPage: page }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    await clickNode(page, building.key);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toContainText(building.name);

    await drawer.getByRole('button', { name: '닫기' }).click();
    await expect(drawer).toHaveCount(0);

    const selectedCount = await page.evaluate(() => {
      const cy = (window as unknown as { __ontologyCy: { $: (s: string) => { length: number } } }).__ontologyCy;
      return cy.$('node:selected').length;
    });
    expect(selectedCount).toBe(0);
  });

  test('인스펙터 좌측 핸들 드래그로 폭을 조절한다', async ({ authenticatedPage: page }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    await page.evaluate((key) => {
      (window as unknown as { __ontologyCy: { $(sel: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${key}`)
        .emit('tap');
    }, building.key);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();

    // 좌측 리사이즈 핸들을 왼쪽으로 끌면 폭이 늘어난다(오른쪽 도킹 패널).
    const before = (await drawer.boundingBox())!.width;
    const handle = drawer.getByRole('separator', { name: '인스펙터 폭 조절' });
    const hb = (await handle.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x - 120, hb.y + hb.height / 2, { steps: 8 });
    await page.mouse.up();
    const after = (await drawer.boundingBox())!.width;
    expect(after).toBeGreaterThan(before + 50);
  });

  test('노드 hover 시 이웃 아닌 요소가 흐려진다(스포트라이트)', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // canvas라 좌표 hover 대신 cy에서 mouseover를 프로그래매틱 발생.
    await page.evaluate((key) => {
      (window as unknown as { __ontologyCy: { $(s: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${key}`)
        .emit('mouseover');
    }, building.key);

    // 호버 노드의 닫힌 이웃은 안 흐려지고, 그 외 노드는 모두 .faded.
    const state = await page.evaluate((key) => {
      type Ele = { hasClass(c: string): boolean };
      type Coll = { length: number; every(f: (e: Ele) => boolean): boolean; some(f: (e: Ele) => boolean): boolean };
      const cy = (window as unknown as {
        __ontologyCy: {
          getElementById(id: string): { hasClass(c: string): boolean; closedNeighborhood(): unknown };
          nodes(): Coll & { difference(o: unknown): Coll };
        };
      }).__ontologyCy;
      const hovered = cy.getElementById(key);
      const others = cy.nodes().difference(hovered.closedNeighborhood());
      return {
        anyOthers: others.length > 0,
        allOthersFaded: others.length > 0 && others.every((n) => n.hasClass('faded')),
        hoveredFaded: hovered.hasClass('faded'),
        hoveredSpotlight: hovered.hasClass('spotlight'),
      };
    }, building.key);
    expect(state.anyOthers).toBe(true);
    expect(state.allOthersFaded).toBe(true);
    expect(state.hoveredFaded).toBe(false);
    expect(state.hoveredSpotlight).toBe(true);

    // mouseout → 모든 fade 해제.
    await page.evaluate((key) => {
      (window as unknown as { __ontologyCy: { $(s: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${key}`)
        .emit('mouseout');
    }, building.key);
    const anyFaded = await page.evaluate(() => {
      const cy = (window as unknown as { __ontologyCy: { elements(): { some(f: (e: { hasClass(c: string): boolean }) => boolean): boolean } } })
        .__ontologyCy;
      return cy.elements().some((e) => e.hasClass('faded') || e.hasClass('spotlight'));
    });
    expect(anyFaded).toBe(false);
  });

  test('타입 묶기 토글 시 타입별 compound 번들로 접힌다', async ({ authenticatedPage: page }) => {
    const graph = createOntologyGraph();
    const typeCount = new Set(graph.nodes.map((n) => n.type)).size;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    type IsGroupCy = { nodes(sel?: string): { length: number } };
    const groupCount = () =>
      page.evaluate(() => (window as unknown as { __ontologyCy: IsGroupCy }).__ontologyCy.nodes('[?isGroup]').length);

    // 묶기 전: 평면(부모 없음).
    expect(await groupCount()).toBe(0);

    // 타입 묶기 ON → layoutstop 후 collapseAll. 접힘 완료(부모 수=타입 수)까지 폴링.
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(groupCount).toBe(typeCount);

    // 각 타입이 번들(collapsed 메타노드)로 축약되어, 보이는 노드 수가 타입 수로 줄어든다(실노드 숨김 = 밀집 감소).
    const after = await page.evaluate(() => {
      const cy = (window as unknown as { __ontologyCy: IsGroupCy }).__ontologyCy;
      return {
        groups: cy.nodes('[?isGroup]').length,
        collapsed: cy.nodes('.cy-expand-collapse-collapsed-node').length,
        total: cy.nodes().length,
      };
    });
    expect(after.groups).toBe(typeCount);
    expect(after.collapsed).toBe(typeCount);
    expect(after.total).toBe(typeCount);

    // 타입 묶기 OFF → 다시 평면(부모 0, 실노드 전량 복원).
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(groupCount).toBe(0);
    const flatTotal = await page.evaluate(
      () => (window as unknown as { __ontologyCy: IsGroupCy }).__ontologyCy.nodes().length,
    );
    expect(flatTotal).toBe(graph.nodes.length);
  });

  // (리뷰 중요 1) 묶기 모드에서 부모(번들)를 선택해도 확장 큐(+)가 그려진다 — 캔버스 선택을 서랍에
  // 재동성화하는 리스너가 큐 대상 선택까지 서랍 노드로 되돌리면 큐가 사라져 번들을 펼칠 수 없다.
  // 큐 캔버스(pixels > 0) 존재 여부가 곧 "큐 대상 선택이 유지됐는가"다.
  test('묶기 모드에서 부모를 선택하면 확장 큐가 유지된다 (WD-1398 큐)', async ({ authenticatedPage: page }) => {
    const graph = createOntologyGraph();
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // 서랍을 하나 연다 — 재동성화 리스너는 서랍 노드(selectedKey)를 기준으로 캔버스를 다시 맞춘다.
    const drawer = page.getByTestId('node-detail-drawer');
    await clickNode(page, graph.nodes.find((n) => n.type === 'Building')!.key);
    await expect(drawer).toContainText('강남타워');

    // 타입 묶기 ON → 접힌 메타노드(부모)가 생길 때까지.
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __ontologyCy: { nodes(s: string): { length: number } } }).__ontologyCy
            .nodes('.cy-expand-collapse-collapsed-node').length,
        ),
      )
      .toBeGreaterThan(0);

    // 큐 캔버스의 불투명 픽셀 수 — 큐가 그려져 있으면 0보다 크다.
    const cuePixels = () =>
      page.evaluate(() => {
        const canvas = document.querySelector('canvas.expand-collapse-canvas') as HTMLCanvasElement | null;
        if (!canvas) return 0;
        const ctx = canvas.getContext('2d');
        if (!ctx) return 0;
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let opaque = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) opaque += 1;
        return opaque;
      });

    // 부모를 실제 마우스 클릭으로 선택한다 — 서랍은 강남타워(Building 실노드)를 가리키고 있어,
    // 재동성화 리스너는 부모 선택을 되돌리려 한다. 되돌리면 큐가 그려지지 않는다(리뷰 지적 1의 회귀).
    // 플러그인 tap 핸들러는 실제 이벤트 좌표를 읽으므로 이벤트 직접 emit 대신 렌더 좌표로 클릭한다.
    // 서랍에 가려진 부모는 클릭이 서랍으로 빠지므로, 캔버스에 실제로 닿는 부모를 찾아 클릭한다.
    const parentPoint = await page.evaluate(() => {
      const cy = (window as unknown as {
        __ontologyCy: {
          nodes: (s: string) => { each(fn: (n: { renderedPosition(): { x: number; y: number } }) => void): void };
          container: () => { getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
        };
      }).__ontologyCy;
      const box = cy.container().getBoundingClientRect();
      const hits: { x: number; y: number }[] = [];
      cy.nodes('.cy-expand-collapse-collapsed-node').each((n) => {
        const r = n.renderedPosition();
        const x = box.left + r.x;
        const y = box.top + r.y;
        const el = document.elementFromPoint(x, y);
        if (el && el.closest('[data-testid="instance-graph"]')) hits.push({ x, y });
      });
      if (hits.length === 0) throw new Error('캔버스에 닿는 부모 노드가 없다');
      return hits[0];
    });
    await page.mouse.click(parentPoint.x, parentPoint.y);
    // ① 클릭 뒤에도 선택이 접힘 부모 하나여야 한다 — 서랍(강남타워)으로 되돌리면 이 단언이 깨진다
    //    (부모는 서랍 노드가 아니므로 재동성화는 예외 큐 대상만 남긴다).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const cy = (window as unknown as { __ontologyCy: { $: (s: string) => Array<{ hasClass(c: string): boolean }> } }).__ontologyCy;
          const sel = cy.$(':selected');
          return { n: sel.length, collapsed: sel.length > 0 && sel[0].hasClass('cy-expand-collapse-collapsed-node') };
        }),
      )
      .toEqual({ n: 1, collapsed: true });
    // ② 선택이 유지된 상태로 큐가 그려진다 — 리스너가 선택을 되돌리면(큐 대상 예외 없음)
    //    강남타워도 모델에서 사라진(번들 안) 상태라 선택이 비어 큐가 그려지지 않는다.
    //    클릭 직후 돌아가는 컨테이너 재측정·맞춤(큐 캔버스를 지운다)은 언제 끝나는지 확신이 없어
    //    고정 시간으로 기다리지 않는다 — 매 시도마다 선택을 다시 걸어 플러그인이 다시 그리게 하고,
    //    큐 픽셀이 생길 때까지 expect.poll 로 조건으로만 돈다.
    await expect
      .poll(async () => {
        await page.evaluate(() => {
          const cy = (window as unknown as {
            __ontologyCy: { $: (s: string) => Array<{ unselect(): void; select(): void }>; nodes(s: string): Array<{ select(): void }> };
          }).__ontologyCy;
          const parent = cy.$(':selected')[0];
          if (parent) {
            parent.unselect();
            parent.select();
          } else {
            const collapsed = cy.nodes('.cy-expand-collapse-collapsed-node')[0];
            if (collapsed) collapsed.select();
          }
        });
        return cuePixels();
      }, { timeout: 5000 })
      .toBeGreaterThan(0);
  });

  // (WD-1452) 캔버스 노드를 실제 포인터 좌표로 탭한다 — 이벤트 직접 emit 대신, WD-1398 큐 그림 테스트의
  // parentPoint 와 같은 경로: getElementById(key) 의 렌더 좌표를 컨테이너 바운딩 박스에 더해 뷰포트 좌표를
  // 만들고, 그 좌표를 실제로 가리는 요소가 그래프인지 확인한 뒤 page.mouse.click 로 누른다.
  // 플러그인 tap 핸들러는 실제 이벤트 좌표를 읽고, cytoscape 의 단일 선택 정리(기존 선택 해제)도
  // 포인터 입력 경로에서만 일어나므로 emit·select 조합보다 실제 탭에 가깝다.
  const tapNodeAt = async (page: Page, key: string) => {
    const point = await page.evaluate((k) => {
      const cy = (window as unknown as {
        __ontologyCy?: {
          getElementById: (id: string) => { empty(): boolean; renderedPosition(): { x: number; y: number } };
          container: () => { getBoundingClientRect(): { left: number; top: number } };
        };
      }).__ontologyCy;
      if (!cy) throw new Error('cy 인스턴스가 노출되어 있지 않다');
      const node = cy.getElementById(k);
      if (node.empty()) throw new Error(`캔버스에 노드가 없다: ${k}`);
      const box = cy.container().getBoundingClientRect();
      const r = node.renderedPosition();
      const x = box.left + r.x;
      const y = box.top + r.y;
      // 뷰포트 밖이거나 서랍·패널에 가려진 좌표를 클릭하면 다른 요소로 빠진다 — 확인 후에 클릭한다.
      const el = document.elementFromPoint(x, y);
      if (!el || !el.closest('[data-testid="instance-graph"]')) {
        throw new Error(`노드 좌표(${Math.round(x)},${Math.round(y)})를 그래프 밖 요소가 가린다: ${el?.tagName ?? 'null'}`);
      }
      return { x, y };
    }, key);
    await page.mouse.click(point.x, point.y);
  };

  // (WD-1452) 묶기 큐 접기 회귀 — 번들 안 자식 A 를 고른 채 그 번들을 접으면, 서랍을 다른 노드(B)로
  // 옮긴 뒤 재펼침해도 A 의 선택이 collapsedChildren 에 남아 되살아난다. syncCanvasSelection 의
  // cy.$(':selected') 는 그래프 밖(접힌 자식)에 닿지 않기 때문 — 접기 직전(beforecollapse)에 자식
  // 선택을 비워 원천 차단하고, 서랍(B)과 캔버스 선택이 어긋나지 않는지 함께 단언한다. 같은 번들을
  // 서랍 이동 없이 재펼침해도 서랍(A)과 캔버스가 다시 일치하는지(플랜 Review Focus #3)도 같은 테스트로
  // 함께 단언한다.
  // 판정 태그: expand-collapse 플러그인 접기·펼침과 캔버스 선택 상태는 happy-dom 이 재지 못한다
  // (실제 포인터 좌표 탭으로 선택·큐 조건을 만드는 입력 경로 — @layout 이 아니라 @input, 리뷰 3).
  test(
    '번들 안 자식을 고른 채 큐로 접고 서랍을 옮긴 뒤 재펼침해도 옛 자식이 되살아나지 않는다 (WD-1452 큐 접기)',
    { tag: ['@input'] },
    async ({ authenticatedPage: page }) => {
      const graph = createOntologyGraph();
      await setupOntologyMocks(page);
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
      await page.getByRole('tab', { name: '그래프 탐색' }).click();
      await expectNodeCount(page, graph.nodes.length);

      const drawer = page.getByTestId('node-detail-drawer');
      const a = graph.nodes.find((n) => n.type === 'Building')!; // 자식 A — 강남타워
      const b = graph.nodes.find((n) => n.name === '스프링클러설비')!; // 서랍 이동 목표 B

      // 확장 큐 아이콘 클릭과 같은 플러그인 API — 지금 선택은 자식 A 라 큐 자체가 그려지지 않아
      // 좌표로 누를 수 없다(아래 2) 주석). 형제 테스트(ontology-grouped-layout WD-377)와 같은 경로.
      const toggleBundle = (groupId: string, action: 'expand' | 'collapse') =>
        page.evaluate(
          ({ id, act }) => {
            const cy = (window as unknown as {
              __ontologyCy: {
                expandCollapse(get: 'get'): Record<'expand' | 'collapse', (n: unknown) => void>;
                getElementById(id: string): unknown;
              };
            }).__ontologyCy;
            cy.expandCollapse('get')[act](cy.getElementById(id));
          },
          { id: groupId, act: action },
        );

      // 접힌 번들(메타노드) 수 — 묶기 배치가 끝나 모두 접힐 때까지 기다린다.
      const collapsedCount = () =>
        page.evaluate(() => {
          const cy = (window as unknown as { __ontologyCy: { nodes(s: string): { length: number } } }).__ontologyCy;
          return cy.nodes('.cy-expand-collapse-collapsed-node').length;
        });

      // 재펼침 뒤 특정 노드의 선택 여부 — 옛 자식 A 가 되살아나는지 단언할 때 쓴다.
      const isNodeSelected = (key: string) =>
        page.evaluate((k) => {
          const cy = (window as unknown as {
            __ontologyCy: { getElementById(id: string): { selected(): boolean } };
          }).__ontologyCy;
          return cy.getElementById(k).selected();
        }, key);

      // 접힘 완료 + 원천 차단 확인: ① A 가 그래프에서 없어졌는지(접힘 대기)와 ② 접히는 순간 플러그인이
      // 숨긴 번들 collapsedChildren 안의 A 가 선택에서 풀렸는지(beforecollapse unselect)를 함께 본다.
      // A 는 접힌 뒤 그래프 밖이라 cy.$('#A').empty() 는 beforecollapse 를 지워도 늘 참 — ② 만이 결함
      // (숨긴 채 선택이 남았다가 재펼침 때 되살아남)의 직접 증거다(리뷰 1). A 가 숨김 목록에 없으면
      // 이 단언은 아무것도 말하지 않으므로 실패로 본다.
      const collapseDoneAndAUnselected = () =>
        page.evaluate(
          ({ id, key }) => {
            type CollapsedChild = { id(): string; selected(): boolean };
            type CollapsedHidden = {
              length: number;
              filter(fn: (el: CollapsedChild) => boolean): CollapsedHidden;
            };
            const cy = (window as unknown as {
              __ontologyCy: {
                getElementById(id: string): {
                  empty(): boolean;
                  data(field: string): CollapsedHidden | null | undefined;
                };
              };
            }).__ontologyCy;
            if (!cy.getElementById(key).empty()) return false; // 아직 그래프에 남아 있다 — 접힘 대기
            const hidden = cy.getElementById(id).data('collapsedChildren');
            if (!hidden) return false; // 접힘 정보가 없다 — 구조 확인 실패(동기 접힘 정상이라면 이미 있어야 함)
            const hiddenA = hidden.filter((el) => el.id() === key);
            return hiddenA.length > 0 && hiddenA.filter((el) => el.selected()).length === 0;
          },
          { id: 'grp:Building', key: a.key },
        );

      // 1) 묶기 모드 → 자식 A 가 속한 Building 번들과 서랍 목표 B 가 속한 Equipment 번들을 펼쳐
      //    자식 A 탭(서랍 = A, 캔버스 선택 = A).
      await page.getByRole('button', { name: '타입 묶기' }).click();
      await expect.poll(collapsedCount).toBe(6);
      await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
      await toggleBundle('grp:Building', 'expand');
      await toggleBundle('grp:Equipment', 'expand');
      await tapNodeAt(page, a.key); // 실제 포인터 탭으로 A 선택(emit 대신 렌더 좌표 클릭)
      await expect(drawer).toContainText(a.name);
      await expect.poll(() => selectedNodeIds(page)).toEqual([a.key]);

      // 2) 큐와 같은 플러그인 단일 collapse 경로로 접기 — 서랍 = A, 캔버스 선택 = A 인 채로 접는다.
      //    실제 확장 큐 아이콘을 좌표로 누를 수 없는 이유: 큐는 "선택이 정확히 1개이고 그 노드가 부모/접힘"일
      //    때만 그려진다(근거: InstanceGraph select/unselect 리스너의 cueTargets 검사) — 지금 선택은 자식 A
      //    하나라 큐는 그려지지 않고, 부모(번들)를 고르려면 A 선택이 먼저 풀려 시나리오(서랍 = A 인 채
      //    접기)가 깨진다.
      await toggleBundle('grp:Building', 'collapse');
      await expect
        .poll(collapseDoneAndAUnselected, { message: '1차 접힘 확인 실패 — collapsedChildren 안 A 미선택을 못 봤다' })
        .toBe(true);

      // 2-1) 서랍 유지 재펼침(플랜 Review Focus #3) — 서랍 이동 없이 접었다가 다시 펼치면 캔버스 선택도
      //      A 로 되돌아와야 한다. 재펼침 직후 서랍·캔버스 재동기화가 없으면 A 는 비어 있고 서랍만 A 를
      //      가리키는 어긋난 상태로 남는다. 서랍은 B 로 옮기지 않는 것이 이 단계의 핵심 조건이다.
      await toggleBundle('grp:Building', 'expand');
      expect(await isNodeSelected(a.key), '서랍 유지 재펼침 후 캔버스 선택이 A 로 되돌아오지 않았다').toBe(true);
      await expect.poll(() => selectedNodeIds(page)).toEqual([a.key]);
      await expect(drawer).toContainText(a.name); // 서랍 이동 없음 — 여전히 A
      // 뒤의 서랍 이동·재펼침 단계를 위해 다시 접는다(위 2)와 같은 단일 collapse 경로.
      await toggleBundle('grp:Building', 'collapse');
      await expect
        .poll(collapseDoneAndAUnselected, { message: '재접힘 확인 실패 — collapsedChildren 안 A 미선택을 못 봤다' })
        .toBe(true);

      // 3) 서랍에서 관계로 B 이동(selectedKey = B) — B 는 펼쳐 있는 Equipment 번들 안이라 캔버스 선택도 B 로 맞는다.
      await drawer.getByRole('button', { name: b.name }).click();
      await expect(drawer.getByRole('heading')).toContainText('Equipment');
      await expect.poll(() => selectedNodeIds(page)).toEqual([b.key]);

      // 4) 같은 번들 재펼침 → 단언: 옛 자식 A 는 선택되지 않았고, 캔버스 선택은 서랍(B)과 일치한다.
      await toggleBundle('grp:Building', 'expand');
      expect(await isNodeSelected(a.key), '재펼침 후 옛 자식 A 가 선택된 채 되살아났다').toBe(false);
      await expect.poll(() => selectedNodeIds(page)).toEqual([b.key]);
    },
  );

  // (WD-1452 리뷰 1·2) 큐 아이콘으로 번들을 펼친 직후에도 접기 큐 조건(선택 1개 + 부모/접힘)이 남아야
  // 한다 — 재펼침 직후 syncCanvasSelection 이 큐로 고른 번들 선택을 지우면, 펼치자마자 접기 버튼이
  // 사라져 큐로 다시 접할 수 없다. 세 재현 조건을 함께 잡는다: ① 서랍이 곧 펼칠 번들 안 노드를 가리킬
  // 때(큐로 펼쳤다는 뜻은 그 번들 자신이 선택돼 있다는 것 — 그 선택으로 동기화를 건너뛴다),
  // ② 서랍이 다른 번들 안 노드를 가리킬 때(비후손이면 동기화를 건너뛴다), ③ 서랍이 닫혀 있을 때
  // (아무것도 하지 않는다). 도달성 — 큐로 펼치는 경로는 번들 자신이 선택돼 있어 ① 의 가드에서 먼저
  // 걸러지므로, ②·③ 은 가드가 하나도 없을 때만 깨지는 결과 단언이다(남겨 두는 것은 앞으로 생길 비큐
  // 펼침에서도 같은 결과를 지키기 위함 — InstanceGraph afterexpand 주석의 도달성 참고).
  // 기존 E2E 는 플러그인 API 로 펼쳐 이 경로를 잡지 못했으므로 큐 아이콘을 실제 좌표로 눌러 재현한다.
  // 판정 태그: 플러그인 큐의 좌표 히트테스트와 캔버스 선택 상태는 실제 포인터 입력 경로에서만 재현된다(@input).
  test(
    '큐로 번들을 펼친 직후에도 접기 큐 조건이 남는다 (WD-1452 큐 펼침)',
    { tag: ['@input'] },
    async ({ authenticatedPage: page }) => {
      const graph = createOntologyGraph();
      await setupOntologyMocks(page);
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
      await page.getByRole('tab', { name: '그래프 탐색' }).click();
      await expectNodeCount(page, graph.nodes.length);
      const drawer = page.getByTestId('node-detail-drawer');

      const collapsedCount = () =>
        page.evaluate(() => {
          const cy = (window as unknown as { __ontologyCy: { nodes(s: string): { length: number } } }).__ontologyCy;
          return cy.nodes('.cy-expand-collapse-collapsed-node').length;
        });

      // 큐 캔버스의 불투명 픽셀 수 — 큐가 그려져 있으면 0보다 크다(WD-1398 큐 테스트와 같은 방식).
      const cuePixels = () =>
        page.evaluate(() => {
          const canvas = document.querySelector('canvas.expand-collapse-canvas') as HTMLCanvasElement | null;
          if (!canvas) return 0;
          const ctx = canvas.getContext('2d');
          if (!ctx) return 0;
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let opaque = 0;
          for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) opaque += 1;
          return opaque;
        });

      // 큐 아이콘을 실제 좌표로 누른다 — 플러그인이 노드 data 에 남긴 큐 시작 좌표(렌더 기준)와 크기를
      // 컨테이너 바운딩 박스에 더해 뷰포트 좌표로 바꾼다. 히트 영역은 큐 사각형 그 자체다.
      const clickCue = async (id: string) => {
        const cuePoint = await page.evaluate((k) => {
          const cy = (window as unknown as {
            __ontologyCy: {
              getElementById(id: string): { data(k: string): number };
              container: () => { getBoundingClientRect(): { left: number; top: number } };
            };
          }).__ontologyCy;
          const node = cy.getElementById(k);
          const x = node.data('expandcollapseRenderedStartX');
          const y = node.data('expandcollapseRenderedStartY');
          const size = node.data('expandcollapseRenderedCueSize');
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(size)) {
            throw new Error('큐 좌표가 아직 그려지지 않았다');
          }
          const box = cy.container().getBoundingClientRect();
          const px = box.left + x + size / 2;
          const py = box.top + y + size / 2;
          // 무엇이 덮었는지 바로 보이게 — tapNodeAt 와 같은 elementFromPoint 가림 확인.
          const el = document.elementFromPoint(px, py);
          if (!el || !el.closest('[data-testid="instance-graph"]')) {
            throw new Error(`큐 좌표(${Math.round(px)},${Math.round(py)})를 그래프 밖 요소가 가린다: ${el?.tagName ?? 'null'}`);
          }
          return { x: px, y: py };
        }, id);
        await page.mouse.click(cuePoint.x, cuePoint.y);
      };

      // 큐가 그려질 때까지 — 클릭 직후 돌아가는 컨테이너 재측정·맞춤(큐 캔버스를 지운다)이 끝난 뒤
      // 선택을 한 번 다시 건드려 재드로우를 유도한다(WD-1398 큐 테스트와 같은 방식의 700ms 고정 지연).
      // 폴 타임아웃 5초는 재드로우(100ms 디바운스 + 레이아웃)보다 넉넉히 크게 잡은 의도적 값이다.
      const ensureCue = async () => {
        await page.waitForTimeout(700);
        await page.evaluate(() => {
          const cy = (window as unknown as {
            __ontologyCy: { $: (s: string) => Array<{ unselect(): void; select(): void }> };
          }).__ontologyCy;
          const first = cy.$(':selected')[0];
          if (first) {
            first.unselect();
            first.select();
          }
        });
        await expect.poll(cuePixels, { timeout: 5000 }).toBeGreaterThan(0);
      };

      // ① 서랍 열기 — 다른 번들(Equipment) 안의 실노드를 눌러 연다. 평탄 모드에서만 보인다.
      const b = graph.nodes.find((n) => n.name === '스프링클러설비')!;
      await tapNodeAt(page, b.key);
      await expect(drawer).toContainText(b.name);

      // ② 묶기 → 여섯 번들이 전부 접힌다. 서랍은 b 를 가리킨 채로 남는다(선택과 무관한 상태).
      await page.getByRole('button', { name: '타입 묶기' }).click();
      await expect.poll(collapsedCount).toBe(6);
      await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

      // ③ Building 번들만 큐 조건(선택 1개 + 접힘)으로 고른다 — 서랍은 b 그대로 유지된다(큐 대상
      //    조기 반환 덕에 재동기화가 선택을 되돌리지 않는다).
      await tapNodeAt(page, 'grp:Building');
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Building']);
      await expect(drawer).toContainText(b.name);
      await ensureCue();

      // ④ 큐로 펼친다 — 조건 ②(서랍이 다른 번들 안 노드)의 결과를 단언한다. 실제 펼침 경로는 큐라
      //    번들 자신이 선택돼 있고(가드 1) 그 선택이 지켜져야 한다 — 리스너 가드가 하나도 없이 sync 가
      //    돌면 캔버스에 없는 서랍 노드(b)로 맞추며 선택이 비어 큐 조건이 깨진다. (가드 3의 비후손
      //    건너뛰기는 가드 1 뒤라 이 경로에서는 갈리지 않는다 — 위 헤더 주석의 도달성 참고.)
      await clickCue('grp:Building');
      await expect.poll(collapsedCount).toBe(5);
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Building']);
      await expect(drawer).toContainText(b.name); // 서랍은 b 그대로
      await expect.poll(cuePixels, { timeout: 5000 }).toBeGreaterThan(0); // 접기 큐가 그려졌다

      // ⑤ 조건 ①(2차 반려 comment 28342) — 서랍(b)이 곧 큐로 펼칠 Equipment 번들 안 노드다. sync 가
      //    돌면 선택이 번들에서 b 로 옮겨가 큐 조건(선택 1개 + 부모/접힘)이 깨지고 접기 큐가 사라진다.
      //    큐로 펼치면 펼친 번들 자신이 선택돼 있으므로(위 ③) 그 선택으로 동기화를 건너뛰어야 한다.
      await tapNodeAt(page, 'grp:Equipment'); // 메타노드 탭 — 서랍은 b 그대로 유지된다
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Equipment']);
      await expect(drawer).toContainText(b.name);
      await ensureCue();
      await clickCue('grp:Equipment');
      await expect.poll(collapsedCount).toBe(4);
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Equipment']); // sync 면 [b] 로 바뀐다
      await expect(drawer).toContainText(b.name); // 서랍은 b 그대로
      await expect.poll(cuePixels, { timeout: 5000 }).toBeGreaterThan(0);

      // ⑥ 서랍을 닫아 "서랍 닫힘" 조건(가드 2)을 만든 뒤, 아직 접힌 Incident 번들에서 같은 경로를
      //    다시 재현한다 — 큐로 펼치는 경로는 가드 1 에서 먼저 건너가므로(헤더 주석의 도달성) 이 조건도
      //    오늘날은 방어성이다. 가드가 전부 없으면 !key 분기가 선택을 통째로 비워 단언이 깨진다.
      await drawer.getByRole('button', { name: '닫기' }).click();
      await expect(drawer).toHaveCount(0); // 커밋·효과가 끝나고 나서 선택해야 한다
      await tapNodeAt(page, 'grp:Incident');
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Incident']);
      await expect(drawer).toHaveCount(0); // 메타노드 탭이라 서랍은 닫힌 채
      await ensureCue();
      await clickCue('grp:Incident');
      await expect.poll(collapsedCount).toBe(3);
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Incident']);
      await expect(drawer).toHaveCount(0); // 서랍 없이도 선택이 남아야 한다 — sync 하면 빈 선택이 된다
      await expect.poll(cuePixels, { timeout: 5000 }).toBeGreaterThan(0);
    },
  );

  // 묶기 모드의 레이아웃이 compound를 인지하지 못하면 타입 덩어리들이 한 점에 포개져, 접어도
  // "어느 덩어리가 어느 타입인지" 구분할 수 없게 된다(평탄 모드용 euler로 묶기까지 처리했을 때
  // 실제로 발생: 메타노드 최소 중심간 거리 47px, 타입 박스 21쌍이 전부 절반 이상 겹침).
  // 위 토글 테스트는 "개수"만 세므로 이 증상을 통과시켜 버린다 — 여기서는 "간격"을 단언한다.
  test('타입 묶기 시 접힌 메타노드들이 서로 겹치지 않고 분리된다', async ({ authenticatedPage: page }) => {
    // 기본 목 그래프(노드 수 한 자릿수)로는 이 증상이 재현되지 않는다 — 노드가 적으면 어떻게
    // 배치해도 서로 떨어지기 때문. 타입마다 노드를 충분히 넣고 관계를 "타입을 가로질러" 걸어,
    // 타입 개념이 없는 배치가 돌면 타입끼리 뒤섞이도록 만든 전용 그래프를 쓴다.
    const bundleTypes = ['Incident', 'Damage', 'Cause', 'Building', 'Equipment', 'Regulation'] as const;
    const PER_TYPE = 25;
    const nodes = bundleTypes.flatMap((type, ti) =>
      Array.from({ length: PER_TYPE }, (_, i) => ({
        key: `bundle-${ti}-${i}`,
        type,
        name: `${type} 노드 ${i}`,
        sourceChunkCount: 1,
        schemaVersion: 1,
      })),
    );
    // 관계는 전부 다른 타입 사이에만 건다 — 같은 타입끼리 끌어당기는 힘이 하나도 없는 조건이라,
    // compound를 인지하지 못하거나 노드가 잠겨 못 움직이면 타입 덩어리가 곧바로 포개진다.
    const edges = nodes.map((n, i) => ({
      subjectKey: n.key,
      type: 'RELATES_TO',
      objectKey: nodes[(i + PER_TYPE + 7) % nodes.length].key,
    }));
    const graph = { nodes, edges };
    const typeCount = bundleTypes.length;
    await setupOntologyMocks(page);
    await mockOntologyGraph(page, graph);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    type MetaCy = {
      nodes(sel?: string): {
        length: number;
        map<T>(f: (n: { position(): { x: number; y: number }; width(): number }) => T): T[];
      };
    };
    const groupCount = () =>
      page.evaluate(() => (window as unknown as { __ontologyCy: MetaCy }).__ontologyCy.nodes('[?isGroup]').length);

    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(groupCount).toBe(typeCount);

    // 접힌 메타노드들의 중심 좌표와 지름을 읽어 쌍별 거리를 계산한다.
    const metas = await page.evaluate(() =>
      (window as unknown as { __ontologyCy: MetaCy }).__ontologyCy
        .nodes('.cy-expand-collapse-collapsed-node')
        .map((n) => ({ x: n.position().x, y: n.position().y, w: n.width() })),
    );
    expect(metas.length).toBe(typeCount);

    // 두 메타노드의 중심 거리가 반지름 합보다 짧으면 화면에서 원이 겹친다 — 한 쌍도 없어야 한다.
    const overlapping: string[] = [];
    for (let i = 0; i < metas.length; i++) {
      for (let j = i + 1; j < metas.length; j++) {
        const dist = Math.hypot(metas[i].x - metas[j].x, metas[i].y - metas[j].y);
        if (dist < (metas[i].w + metas[j].w) / 2) overlapping.push(`${i}-${j}(${Math.round(dist)}px)`);
      }
    }
    expect(overlapping, `겹친 메타노드 쌍: ${overlapping.join(', ')}`).toEqual([]);
  });

  // (#496) 검색/타입 필터 조작이 레이아웃을 전체 재실행해, 드래그로 옮긴 노드 위치가 필터를
  // 만질 때마다 초기화되던 회귀 가드. graph 참조가 그대로인(=같은 데이터셋) 필터 재렌더에서는
  // 기존 좌표가 그대로 보존돼야 한다(구현상 기존 노드를 lock()으로 고정해 신규 노드만 배치한다).
  // 힘-기반 최초 배치는 비결정적이므로 절대 좌표를 단언하지 않고, "드래그로 직접 설정한 좌표가
  // 필터 조작 후에도 그대로인가"만 검증한다.
  test('노드를 드래그로 옮긴 뒤 검색/타입 필터를 조작해도 위치가 유지된다(#496)', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    type PositionCy = {
      getElementById(id: string): {
        empty(): boolean;
        position(pos?: { x: number; y: number }): { x: number; y: number };
      };
    };
    const targetKey = graph.nodes[0].key;
    const draggedPosition = { x: 321.5, y: -87.25 };

    // 드래그를 시뮬레이션 — 사용자가 마우스로 옮긴 결과와 동일하게 cy 노드 좌표를 직접 설정한다.
    await page.evaluate(
      ({ id, pos }) => {
        (window as unknown as { __ontologyCy: PositionCy }).__ontologyCy.getElementById(id).position(pos);
      },
      { id: targetKey, pos: draggedPosition },
    );

    // 이름 검색 한 글자 입력 — 필터로 인한 재렌더를 유발한다(수정 전에는 여기서 레이아웃이 랜덤 재배치됐다).
    await page.getByPlaceholder('이름 검색').fill(graph.nodes[0].name[0]);
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', /^[1-9]/);

    const afterSearch = await page.evaluate(
      (id) => (window as unknown as { __ontologyCy: PositionCy }).__ontologyCy.getElementById(id).position(),
      targetKey,
    );
    expect(afterSearch.x).toBeCloseTo(draggedPosition.x, 5);
    expect(afterSearch.y).toBeCloseTo(draggedPosition.y, 5);

    // 검색 초기화 후 타입 필터도 조작 — 마찬가지로 위치가 유지돼야 한다.
    await page.getByPlaceholder('이름 검색').fill('');
    await expectNodeCount(page, graph.nodes.length);
    const otherType = graph.nodes.find((n) => n.type !== graph.nodes[0].type)?.type;
    if (otherType) {
      const panel = page.getByTestId('type-filter-panel');
      await panel.getByRole('button', { name: new RegExp(otherType) }).click();
    }

    const afterFilter = await page.evaluate(
      (id) => (window as unknown as { __ontologyCy: PositionCy }).__ontologyCy.getElementById(id).position(),
      targetKey,
    );
    expect(afterFilter.x).toBeCloseTo(draggedPosition.x, 5);
    expect(afterFilter.y).toBeCloseTo(draggedPosition.y, 5);
  });

  // (#508) 사건→피해→원인→시설→장비→법규처럼 순차적으로 이어지는 체인형(선형) 위상의 그래프에서
  // 노드 전체가 하나의 대각선(y≈x+c) 위에 늘어놓이던 회귀 가드. 원인은 당시 쓰던 fcose의 spectral
  // (라플라시안 고유벡터) 초기 배치였고, 현재 레이아웃(euler)에는 그 단계 자체가 없다. 엔진을 바꿔도
  // 증상이 돌아오지 않는지 지키기 위해 테스트는 엔진에 의존하지 않고 결과 좌표만 본다 — 30노드 체인
  // 그래프를 모킹해, 렌더된 좌표들이 한 직선 위에 몰리지 않고(=x-y 편차가 노드마다 달라야 함)
  // 2차원으로 퍼져 있는지 검증한다.
  test('체인형 위상 그래프(30노드)가 기본 진입 시 하나의 대각선으로 붕괴하지 않는다(#508)', async ({
    authenticatedPage: page,
  }) => {
    // Incident → Damage → Cause → Building → Equipment → Regulation → (다음 Incident) 순으로
    // 이어지는 순차 체인 30개 노드 — 이슈에서 보고된 실제 데이터셋(30노드/32관계, 체인형 위상)을 재현한다.
    const chainTypes = ['Incident', 'Damage', 'Cause', 'Building', 'Equipment', 'Regulation'] as const;
    const nodes = Array.from({ length: 30 }, (_, i) => ({
      key: `chain-${i}`,
      type: chainTypes[i % chainTypes.length],
      name: `노드 ${i}`,
      sourceChunkCount: 1,
      schemaVersion: 1,
    }));
    const edges = Array.from({ length: 29 }, (_, i) => ({
      subjectKey: `chain-${i}`,
      type: 'NEXT',
      objectKey: `chain-${i + 1}`,
    }));
    await setupOntologyMocks(page);
    await mockOntologyGraph(page, { nodes, edges });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, nodes.length);

    // layoutstop을 기다린 뒤 좌표를 읽는다 — 비동기 레이아웃이 끝나기 전에 읽으면 아직 초기값일 수 있다.
    await page.waitForFunction(() => {
      const cy = (window as unknown as { __ontologyCy?: { nodes(): { length: number } } }).__ontologyCy;
      return !!cy && cy.nodes().length === 30;
    });
    await page.waitForTimeout(500); // layoutstop 콜백(unlock 등) 완료 대기 — 이벤트 훅이 없어 짧게 대기.

    type PositionsCy = { nodes(): { map<T>(f: (n: { position(): { x: number; y: number } }) => T): T[] } };
    const positions = await page.evaluate(
      () => (window as unknown as { __ontologyCy: PositionsCy }).__ontologyCy.nodes().map((n) => n.position()),
    );

    expect(positions).toHaveLength(30);
    // 회귀 시 모든 노드의 (x - y) 편차가 사실상 상수(대각선 y=x+c)였다 — 정상이라면 노드마다 편차가
    // 크게 달라야 한다(전부 같은 직선 위에 있지 않음).
    const residuals = positions.map((p) => p.x - p.y);
    const maxResidual = Math.max(...residuals);
    const minResidual = Math.min(...residuals);
    expect(maxResidual - minResidual).toBeGreaterThan(50);
    // 각 축의 좌표 분산도 있어야 한다(한 점에 뭉치거나 한 축으로만 퍼지는 것도 방지).
    const xs = positions.map((p) => p.x);
    const ys = positions.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(50);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(50);
  });

  test('스키마 탭에서 Incident 타입 클릭 시 인스턴스 탭으로 드릴다운되어 Incident 노드만 표시된다', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const incidentCount = graph.nodes.filter((n) => n.type === 'Incident').length;
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');

    // 스키마 탭의 'Incident' 타입 노드 tap → 드릴다운 브리지.
    // 스키마도 Cytoscape(canvas)라 좌표 클릭 대신 cy에서 프로그래매틱 tap을 발생시킨다.
    // 캔버스 노드 id는 이제 타입 이름이 아니라 entityTypeId다(S3 Task 1) — id 값은 fixture 배정에
    // 우연히 결합된 디테일이라 label(타입 이름) 속성으로 노드를 찾는다.
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
    await page.evaluate(() => {
      (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
        .nodes('[label = "Incident"]')
        .emit('tap');
    });

    // 인스턴스 탭이 활성화되어야 한다
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toHaveAttribute('aria-selected', 'true');
    // Incident 타입 노드만 필터되어 표시되어야 한다 (모킹 그래프 기준 2개)
    await expectNodeCount(page, incidentCount);
  });

  test('범례에서 타입 버튼 클릭 시 그 타입만 숨겨지고 나머지는 그대로 표시된다(#404)', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const buildingCount = graph.nodes.filter((n) => n.type === 'Building').length;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();

    // 초기: 전체 노드(7개) 표시, 모든 타입 버튼이 pressed(빈 activeTypes = 전체 활성).
    await expectNodeCount(page, graph.nodes.length);
    const panel = page.getByTestId('type-filter-panel');
    const buildingButton = panel.getByRole('button', { name: /Building/ });
    await expect(buildingButton).toHaveAttribute('aria-pressed', 'true');

    // (#404 회귀 가드) 기본(전체 표시) 상태에서 pressed인 'Building' 버튼을 클릭하면 "그 타입만
    // 남기고 전부 숨김"이 아니라 "그 타입 하나만 숨김"이어야 한다 — 나머지 타입 노드는 그대로 남는다.
    await buildingButton.click();
    await expect(buildingButton).toHaveAttribute('aria-pressed', 'false');
    await expectNodeCount(page, graph.nodes.length - buildingCount);

    // 다시 클릭하면 전체 타입이 모두 켜진 상태로 복귀 → "빈 Set = 전체" 관례에 따라 전체 노드가 되돌아온다.
    await buildingButton.click();
    await expect(buildingButton).toHaveAttribute('aria-pressed', 'true');
    await expectNodeCount(page, graph.nodes.length);
  });

  test('타입 필터 패널 — resolution 그룹 헤더 표시 + "전체" 리셋 복원', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const buildingCount = graph.nodes.filter((n) => n.type === 'Building').length;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // resolution별 그룹 헤더가 노출된다(정확 매칭 / 임베딩 해소).
    const panel = page.getByTestId('type-filter-panel');
    await expect(panel.getByText('정확 매칭')).toBeVisible();
    await expect(panel.getByText('임베딩 해소')).toBeVisible();

    // 타입 토글 시 '전체' 리셋 버튼이 등장하고, 클릭하면 전체 필터로 복원된다(입력→처리→출력).
    // 기본(전체 표시) 상태의 토글은 "그 타입만 숨김"이므로(#404), Building을 끄면 Building을
    // 제외한 나머지가 남는다.
    await expect(panel.getByRole('button', { name: '전체' })).toHaveCount(0);
    await panel.getByRole('button', { name: /Building/ }).click();
    await expectNodeCount(page, graph.nodes.length - buildingCount);
    const reset = panel.getByRole('button', { name: '전체' });
    await expect(reset).toBeVisible();
    await reset.click();
    await expectNodeCount(page, graph.nodes.length);
  });

  // (#677) 그래프 탐색 탭도 지식 모델 탭과 동일하게 온톨로지 선택기를 공유한다 — 예전에는 타입
  // 필터가 하드코딩된 기본 온톨로지(id=1) 스키마에 고정돼 다른 온톨로지의 타입이 필터에 아예
  // 나타나지 않았다. 이제 선택기가 그래프 탐색 탭에도 노출되고, 선택을 바꾸면 타입 필터뿐 아니라
  // 캔버스도 그 온톨로지로 바뀐다.
  //
  // 스코프 주체가 클라이언트에서 서버로 옮겨간 것이 이 테스트의 핵심이다 — 예전에는 무스코프 전체
  // 그래프를 받아 node.ontologyId로 화면에서 걸렀다(그래서 남의 테넌트 그래프가 네트워크로 그대로
  // 내려왔다). 이제 온톨로지마다 별도 경로(/ontology/{id}/graph)로 조회하므로, 선택을 바꾸면 그
  // 온톨로지의 경로로 실제 재조회가 일어나야 한다 — 요청 경로까지 단언해 캐시 키 고정 회귀를 막는다.
  test('그래프 탐색 탭에서 온톨로지를 바꾸면 그 온톨로지 경로로 그래프를 재조회하고 캔버스·타입 필터가 함께 바뀐다(#677)', async ({
    authenticatedPage: page,
  }) => {
    const secondOntologySchema = createOntologySchema({
      domain: '건축물 대장',
      entities: [
        { type: 'Zoning', description: '용도지역', naming: '본문 표기 보존', resolution: 'exact', properties: [] },
        { type: 'Permit', description: '인허가', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
      ],
      relations: [],
    });
    // 서버가 온톨로지별로 다른 그래프를 내려주는 상황을 모킹한다 — 같은 응답을 주면 "재조회했는가"는
    // 검증되지만 "그 응답이 화면에 반영되는가"는 검증되지 않는다(캐시 키가 고정돼도 통과해 버린다).
    const firstGraph = createOntologyGraph();
    const secondGraph = {
      nodes: [
        { key: 'zoning:1', type: 'Zoning', name: '제1종일반주거', sourceChunkCount: 1, ontologyId: 2 },
        { key: 'permit:1', type: 'Permit', name: '건축허가', sourceChunkCount: 1, ontologyId: 2 },
        { key: 'permit:2', type: 'Permit', name: '사용승인', sourceChunkCount: 1, ontologyId: 2 },
      ],
      edges: [],
    };
    const { requestedPaths } = await mockOntologyGraph(page, (pathname) =>
      pathname === '/api/v1/ontology/2/graph' ? secondGraph : firstGraph,
    );
    await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
    await mockApi(page, 'GET', '/api/v1/ontology/2', secondOntologySchema);
    // createOntologySummaries() 기본값 — id=1(active, 기본) + id=2(active, 기본 아님).
    await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
    await page.goto('/knowledge-graph/explore');

    // 기본 선택(첫 active 온톨로지, id=1) 기준 6타입 + id=1 경로로 받은 그래프.
    const typeList = page.getByTestId('type-filter-list');
    await expect(typeList.getByRole('button')).toHaveCount(6);
    await expectNodeCount(page, firstGraph.nodes.length);
    expect(requestedPaths).toEqual(['/api/v1/ontology/1/graph']);

    // 온톨로지 선택기는 그래프 탐색 탭에도 노출된다 — 지식 모델 탭 전용이 아니다.
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: '건축물 대장' }).click();

    // id=2로 바꾸면 타입 필터가 그 온톨로지의 타입(2개)으로 완전히 바뀐다.
    await expect(typeList.getByRole('button')).toHaveCount(2);
    await expect(typeList.getByRole('button', { name: /^Zoning/ })).toBeVisible();
    await expect(typeList.getByRole('button', { name: /^Permit/ })).toBeVisible();
    await expect(typeList.getByRole('button', { name: /^Incident/ })).toHaveCount(0);
    // 캔버스는 id=2 경로로 새로 받아온 그래프(3노드)를 그린다 — 이전 그래프를 걸러낸 결과가 아니다.
    await expectNodeCount(page, secondGraph.nodes.length);
    expect(requestedPaths).toContain('/api/v1/ontology/2/graph');
  });

  // 테넌트에 지식 모델이 하나도 없을 때. 예전에는 (1) 마운트 즉시 무스코프 전체 그래프를 조회하고
  // (2) 선택된 온톨로지가 없으면(effectiveOntologyId == null) 클라이언트 필터를 통째로 건너뛰어,
  // 다른 테넌트가 적재한 그래프가 그대로 캔버스에 렌더됐다. 지금은 조회 자체가 일어나지 않아야 한다.
  //
  // "요청이 0건"까지 단언하는 것이 이 테스트의 핵심이다 — 화면만 비우는 수정(빈 상태 렌더)으로는
  // 크로스테넌트 페이로드가 여전히 브라우저까지 내려오고, DevTools/네트워크 탭에서 그대로 읽힌다.
  test('지식 모델이 하나도 없으면 그래프를 조회하지 않고 빈 상태를 보여준다', async ({
    authenticatedPage: page,
  }) => {
    // 실제로 호출되면 응답까지 주어(200) 화면이 그려지므로, 아래 빈 상태 단언과 요청 0건 단언이
    // 서로를 보강한다. 매처가 id 자리를 숫자로 좁히지 않는 이유는 ONTOLOGY_GRAPH_PATH 주석 참고.
    const { requestedPaths } = await mockOntologyGraph(page, createOntologyGraph());
    await mockApi(page, 'GET', '/api/v1/ontologies', []); // 지식 모델 0개인 테넌트
    await page.goto('/knowledge-graph/explore');

    await expect(page.getByText('아직 지식 모델이 없습니다')).toBeVisible();
    // 캔버스 자체가 렌더되지 않는다 — 빈 그래프를 그리는 것이 아니라 그릴 대상이 없는 상태다.
    // (남의 그래프가 새어 들어와 노드가 그려지면 이 단언이 깨진다.)
    await expect(page.getByTestId('instance-graph')).toHaveCount(0);
    // 목록 게이트가 본문을 대신하면 그래프 의존 컨트롤도 없다 (WD-894).
    await expectGraphControls(page, 0);
    // 그래프 엔드포인트를 아예 부르지 않았다 — 고를 온톨로지가 없으면 물어보지도 않는다.
    expect(requestedPaths).toEqual([]);
  });

  // 지식 모델(스키마) 탭도 같은 상태를 말해야 한다. 예전엔 목록이 비어 selectedOntology 가 영원히
  // undefined 라 로딩 스켈레톤에 갇혀 "없다"는 말도, 만들 길도 없는 빈 캔버스만 남았다.
  test('지식 모델이 하나도 없으면 지식 모델 탭에 빈 상태와 생성 CTA를 보여준다', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await mockApi(page, 'GET', '/api/v1/ontologies', []); // 지식 모델 0개인 테넌트
    await page.goto('/knowledge-graph/model');

    await expect(page.getByText('아직 지식 모델이 없습니다')).toBeVisible();
    // 끝나지 않는 로딩이 아니다 — 스켈레톤은 사라져 있어야 한다.
    await expect(page.getByTestId('graph-loading')).toHaveCount(0);
    // 지식 모델 탭도 그래프가 없는 게이트 상태라 타입 필터 패널·접기 토글을 숨긴다 (WD-915).
    await expectGraphControls(page, 0);
    // 빈 상태의 CTA 가 툴바의 "새 온톨로지"와 같은 생성 다이얼로그를 연다.
    await page.getByTestId('instance-graph-panel').getByRole('button', { name: '새 온톨로지' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  // "지식 모델 없음" 판정은 목록이 도착해서 실제로 비어 있을 때만 내려야 한다. 목록이 아직
  // 오지 않았을 때도 effectiveOntologyId 는 null 이므로, 그 둘을 구분하지 않으면 매 첫 진입마다
  // "없습니다"를 단정해 보였다가 뒤늦게 그래프로 바뀐다(잘못된 상태 깜빡임).
  test('온톨로지 목록이 아직 도착하지 않은 동안에는 "지식 모델 없음"을 단정하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    // 목록 응답을 붙잡아 둔 채로 진입한다 — 이 구간이 "로딩 중"이다. 기본 모킹 뒤에 등록해
    // 목록 라우트만 덮어쓴다(나중 라우트가 앞을 가린다).
    const listHeld = await holdApi(page, 'GET', '/api/v1/ontologies', 200, createOntologySummaries());
    await page.goto('/knowledge-graph/explore');

    // 목록이 오기 전에는 로딩 스켈레톤이어야 한다. 여기서 "빈 상태 문구가 없다"(toHaveCount(0))로만
    // 단언하면 렌더가 시작되기도 전에 통과해 버려 공허해진다 — 로딩 상태를 긍정으로 지목한다.
    await expect(page.getByTestId('graph-loading')).toBeVisible();
    await expect(page.getByText('아직 지식 모델이 없습니다')).toHaveCount(0);
    // 이름 검색·타입 묶기는 로딩 중에도 숨는다(이슈 범위 밖 — 기존 동작 유지).
    await expect(page.getByPlaceholder('이름 검색')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '타입 묶기' })).toHaveCount(0);
    await expectTypeFilterReserving(page);

    // 목록을 풀어 주면 정상적으로 그래프가 그려지고 컨트롤이 되살아난다.
    listHeld.release();
    await expect(page.getByTestId('instance-graph')).toBeVisible();
    await expect(page.getByText('아직 지식 모델이 없습니다')).toHaveCount(0);
    await expectGraphControls(page, 1);
  });

  // 목록 조회가 실패한 것도 "0개"와 구분해야 한다 — 구분하지 않으면 사용자가 "지식 모델이 없다"는
  // 오답에 영구히 갇힌다(그래프 쿼리의 재시도 버튼은 그 쿼리가 실행조차 되지 않아 나타나지 않는다).
  test('온톨로지 목록 조회가 실패하면 "없음"이 아니라 에러와 재시도를 보여준다', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    // 기본 모킹 뒤에 목록 라우트만 덮어쓴다 — 실패 후 성공 관용구는 픽스처 헬퍼가 갖고 있다.
    await mockFailThenSucceed(page, '/api/v1/ontologies', {
      errorBody: { message: '목록 조회 실패' },
      okBody: createOntologySummaries(),
    });
    await page.goto('/knowledge-graph/explore');

    await expect(page.getByText('지식 모델 목록을 불러오지 못했습니다.')).toBeVisible();
    await expect(page.getByText('아직 지식 모델이 없습니다')).toHaveCount(0);
    // 목록 오류 게이트에서는 그래프 의존 컨트롤을 숨긴다 (WD-894).
    await expectGraphControls(page, 0);

    // 재시도가 실제로 회복 경로다 — 누르면 목록이 로드되고 그래프가 그려진다.
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByTestId('instance-graph')).toBeVisible();
    // 목록이 회복되면 컨트롤이 다시 보인다 (WD-894).
    await expectGraphControls(page, 1);
  });

  // WD-915: 지식 모델 탭도 목록 게이트가 본문을 대신하면 그래프가 없다 — 회복되면 타입 필터 패널·접기 토글이 되살아난다.
  // 구간별 계약이 다르다: 로딩 구간만 «자리 잡기(WD-1041)»(스켈레톤 + 비활성 토글), 오류·없음 구간은 그대로 «숨김(WD-894·WD-915)».
  // 이름 검색·타입 묶기는 인스턴스 탭 전용이라 지식 모델 탭에는 원래 없다(expectGraphControls(page, 1)을 쓰지 않는 이유).
  test('지식 모델 탭도 목록 로딩 게이트에서는 타입 필터 자리를 스켈레톤으로 잡고, 풀리면 패널이 된다 (WD-915·WD-1041)', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    // 목록 응답을 붙잡아 둔 채로 진입한다 — 이 구간이 「로딩 중」이다.
    const listHeld = await holdApi(page, 'GET', '/api/v1/ontologies', 200, createOntologySummaries());
    await page.goto('/knowledge-graph/model');

    await expect(page.getByTestId('graph-loading')).toBeVisible();
    await expectTypeFilterReserving(page);

    listHeld.release();
    await expectTypeFilterControls(page, 1);
  });

  test('지식 모델 탭도 목록 오류 게이트에서는 타입 필터 패널·접기 토글을 숨기고, 다시 시도로 회복되면 보인다 (WD-915)', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await mockFailThenSucceed(page, '/api/v1/ontologies', {
      errorBody: { message: '목록 조회 실패' },
      okBody: createOntologySummaries(),
    });
    await page.goto('/knowledge-graph/model');

    await expect(page.getByText('지식 모델 목록을 불러오지 못했습니다.')).toBeVisible();
    await expectTypeFilterControls(page, 0);

    await page.getByRole('button', { name: '다시 시도' }).click();
    await expectTypeFilterControls(page, 1);
  });

  // WD-915: 편집 모드 중 목록 배경 재조회가 실패해도 편집기는 닫히지 않는다 — 목록·스키마는 캐시에 남아 있고,
  // 편집기를 닫으면 저장 대기 초안을 잃는다. 그래프가 없는 게이트라 타입 필터 패널·접기 토글만 숨는다.
  test('편집 모드 중 목록 재조회가 실패해도 편집기는 닫히지 않고 타입 필터 패널·접기 토글은 숨는다 (WD-915)', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    // 생성 POST 성공이 ['ontologies'] 를 무효화해 목록을 다시 받게 한다 — 돌려주는 id 는 지금 선택된 온톨로지와 같게 두어
    // 온톨로지 전환 리셋(편집 모드 해제)이 끼지 않게 한다.
    await mockApi(page, 'POST', '/api/v1/ontologies', MAPPING_ONTOLOGY_ID, { status: 201 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await expect(page.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'true');
    // 저장 대기 초안 — 인스펙터 타입 이름 칸에 글자를 쳐 두고, 재조회 실패 뒤에도 값이 남는지 본다.
    await page.getByTestId('outline-entity-2').click();
    // 초안은 칸에서 초점을 뺄 때 자동 저장(PATCH)된다 — 그 저장이 끝난 뒤에 「새 온톨로지」를 눌러 첫 클릭이 blur 리렌더에 삼켜지지 않게 한다.
    const draftSaved = await mockApi(
      page,
      'PATCH',
      '/api/v1/ontology/1/entity-types/2',
      createEntityTypeMutation({ id: 2, type: 'Building초안', description: '', naming: '', resolution: 'exact', properties: [] }),
      { capture: true },
    );
    await page.getByLabel('타입 이름').fill('Building초안');
    await page.getByLabel('타입 이름').press('Tab');
    await draftSaved.waitForRequest();

    // 이제부터 목록 조회는 실패한다(나중 라우트가 앞을 가린다).
    const listFailure = await failOntologyListGet(page);
    await submitCreateOntology(page, '건축물');

    // 전역 재시도(1회)가 끝나면 목록이 오류가 된다 — 편집기·초안·편집 모드가 그대로인지 실패 직후와 다시 시도 뒤에 같은 묶음을 본다.
    // 편집 모드에선 접기 토글이 원래 숨으므로 이 시험의 expectTypeFilterControls(page, 0)은 회귀를 지키지 못한다 — 읽기 모드 시험이 지킨다.
    const expectEditorKept = async () => {
      await expect(page.getByTestId('model-outline')).toBeVisible();
      await expect(page.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByLabel('타입 이름')).toHaveValue('Building초안');
      await expectTypeFilterControls(page, 0);
    };
    await expect(page.getByText('지식 모델 목록을 불러오지 못했습니다.')).toBeVisible();
    await expectEditorKept();

    listFailure.recover();
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByText('지식 모델 목록을 불러오지 못했습니다.')).toHaveCount(0);
    await expectEditorKept();
  });

  // WD-915: 읽기 모드에서 목록·스키마가 캐시에 있는 채 배경 재조회가 실패해도 지식 모델 탭은 목록 게이트다 —
  // 그래프가 없으니 타입 필터 패널·접기 토글을 숨기고, 다시 시도로 회복되면 되살린다.
  // 편집 모드는 접기 토글이 원래 숨어 수정 전에도 통과하므로, 고친 판정(graphUnavailable)을 지키는 것은 이 시험이다.
  test('읽기 모드에서 캐시가 있는 채 목록 재조회가 실패하면 지식 모델 탭의 타입 필터 패널·접기 토글을 숨기고, 회복되면 보인다 (WD-915)', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    // 생성 POST 성공이 ['ontologies'] 를 무효화해 목록을 다시 받게 한다 — 같은 id 를 돌려줘 온톨로지 전환이 끼지 않게 한다.
    await mockApi(page, 'POST', '/api/v1/ontologies', MAPPING_ONTOLOGY_ID, { status: 201 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await expect(page.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'false');
    // 읽기 모드 정상 상태 — 패널·토글이 보인다(아래 숨김이 원래 없던 것이 아님을 보인다).
    await expectTypeFilterControls(page, 1);

    // 이제부터 목록 조회는 실패한다(나중 라우트가 앞을 가린다).
    const listFailure = await failOntologyListGet(page);
    await submitCreateOntology(page, '건축물');

    await expect(page.getByText('지식 모델 목록을 불러오지 못했습니다.')).toBeVisible();
    await expectTypeFilterControls(page, 0);

    listFailure.recover();
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByText('지식 모델 목록을 불러오지 못했습니다.')).toHaveCount(0);
    await expectTypeFilterControls(page, 1);
  });

  // WD-126: 조회 권한이 없으면(403) 다시 시도해도 같으므로 재시도 버튼 대신 권한 안내를 보인다 — 두 탭 모두.
  for (const view of ['explore', 'model'] as const) {
    test(`온톨로지 목록이 403 이면 ${view} 탭에 재시도 대신 권한 안내를 보인다 (WD-126)`, async ({
      authenticatedPage: page,
    }) => {
      await setupOntologyMocks(page);
      const listCapture = await mockApi(
        page,
        'GET',
        '/api/v1/ontologies',
        { status: 403, error: 'Forbidden', message: 'Missing required permission: dataset:read' },
        { status: 403, capture: true },
      );
      await page.goto(`/knowledge-graph/${view}`);

      await expect(page.getByTestId('ontology-forbidden')).toHaveText(
        '지식그래프를 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.',
      );
      await expect(page.getByText('지식 모델 목록을 불러오지 못했습니다.')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
      // 403 게이트에서는 두 탭 모두 그래프 의존 컨트롤을 숨긴다 (WD-894 탐색 탭, WD-915 지식 모델 탭).
      await expectGraphControls(page, 0);
      // 403 은 재시도하지 않는다(전역 기본)
      expect(listCapture.requests).toHaveLength(1);
    });
  }

  // (#407) 빈 초안 온톨로지로 전환하면 좌측 타입 필터 패널도 진짜로 비어야 한다 — 예전에는
  // entities.length===0을 "로딩 중"과 동일하게 취급해 이전 온톨로지의 데모 타입 6종(색상표 키)을
  // 그대로 남겨 보여줬다(실재하지 않는 타입이 존재하는 것처럼 보이는 회귀).
  test('빈 초안 온톨로지로 전환하면 타입 필터 패널에 이전 온톨로지의 타입이 남지 않는다(#407)', async ({
    authenticatedPage: page,
  }) => {
    const emptySchema = createOntologySchema({ domain: '테스트', entities: [], relations: [] });
    await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
    await mockApi(page, 'GET', '/api/v1/ontology/2', emptySchema);
    await mockOntologyGraph(page, createOntologyGraph());
    await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
    await page.goto('/knowledge-graph/model');

    // 전환 전: 기본 온톨로지(id=1) 기준 6타입이 보인다.
    await expect(page.getByTestId('type-filter-list').getByRole('button')).toHaveCount(6);

    // 빈 초안 온톨로지(id=2)로 전환.
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: '건축물 대장' }).click();

    // 좌측 타입 필터 패널에는 이전 온톨로지의 데모 타입이 하나도 남지 않아야 한다(토글 버튼 0개).
    await expect(page.getByTestId('type-filter-list').getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('type-filter-list').getByText('Incident')).toHaveCount(0);
  });

  test('인스턴스 그래프 조회 실패 시 에러 문구가 표시되고 페이지가 크래시하지 않는다 — 눌러도 반응 없는 필터·검색은 숨긴다 (WD-870)', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyGraphErrorMock(page);
    await page.goto('/knowledge-graph/model');

    // 스키마는 정상 로드되어 타입 필터/스키마 탭은 그대로 동작한다
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();

    await page.getByRole('tab', { name: '그래프 탐색' }).click();

    // 인스턴스 그래프 API 500 응답 시 에러 문구가 표시된다
    await expect(page.getByText('그래프를 불러오지 못했습니다.')).toBeVisible();
    // 오류 문구는 알림(role=alert)이라 나타나는 즉시 스크린리더가 읽는다 — 재시도 버튼 이름은 알림에 섞이지 않는다(WD-529)
    await expect(page.getByRole('alert').filter({ hasText: '그래프를 불러오지 못했습니다.' })).toHaveText(
      '그래프를 불러오지 못했습니다.',
    );
    // 그래프 캔버스는 렌더되지 않는다(크래시 없이 안전하게 폴백)
    await expect(page.getByTestId('instance-graph')).toHaveCount(0);
    // 그래프가 없으니 눌러도 효과가 없는 컨트롤은 읽기 제한처럼 숨긴다(WD-870). 온톨로지 선택기·다시 시도는 남는다.
    await expectGraphControls(page, 0, { slotKept: true });
    await expect(page.getByRole('combobox', { name: '온톨로지 선택' })).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
    // 지식 모델 탭은 판정 대상이 아니다 — 타입 필터가 그대로 보인다
    await page.getByRole('tab', { name: '지식 모델' }).click();
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
  });

  // WD-28: 출처 데이터셋 중 볼 수 없는 것이 있으면 서버가 403 GRAPH_READ_RESTRICTED 를 준다. 오류가 아니라 권한 상태이므로
  // 빈 그래프·빨간 오류·재시도·토스트 대신 muted 자물쇠 안내를 보여 준다(실행 기록 가림과 같은 시각 언어).
  test('그래프 읽기가 제한된 온톨로지는 오류 대신 자물쇠 안내를 보여 준다', async ({ authenticatedPage: page }) => {
    await setupOntologyMocks(page);
    const { requestedPaths } = await mockOntologyGraph(
      page,
      {
        status: 403,
        error: 'Forbidden',
        message: '이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 표시할 수 없습니다.',
        code: 'GRAPH_READ_RESTRICTED',
      },
      { status: 403 },
    );
    await page.goto('/knowledge-graph/model');
    // 스키마(지식 모델)는 판정 대상이 아니다 — 그대로 보여야 한다.
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');

    await page.getByRole('tab', { name: '그래프 탐색' }).click();

    const notice = page.getByTestId('graph-read-restricted');
    await expect(notice).toHaveText('이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 표시할 수 없습니다.');
    await expect(notice.locator('svg.lucide-lock')).toHaveCount(1);
    await expect(notice).toHaveClass(/bg-muted/);
    await expect(notice).not.toHaveClass(/destructive/);
    await expect(page.getByTestId('instance-graph')).toHaveCount(0);
    await expect(page.getByText('그래프를 불러오지 못했습니다.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    // 그래프가 없으니 눌러도 효과가 없는 컨트롤(이름 검색·타입 묶기·타입 필터와 그 접기 토글)은 숨긴다(디자인 검토 M-2).
    await expectGraphControls(page, 0, { slotKept: true });
    // 온톨로지 선택기는 제한에서 벗어나는 유일한 출구라 남는다.
    await expect(page.getByRole('combobox', { name: '온톨로지 선택' })).toBeVisible();
    // 403 제한은 재시도하지 않는다(전역 retry:1 예외) — 첫 재시도 지연(1s)을 넘겨 기다린 뒤 요청이 1회인지 본다.
    await page.waitForTimeout(1500);
    expect(requestedPaths).toEqual(['/api/v1/ontology/1/graph']);
  });

  // 제한은 온톨로지 단위다 — 볼 수 있는 온톨로지로 바꾸면 숨겼던 컨트롤과 그래프가 다시 나타나야 한다
  // (graphRestricted 가 한번 켜진 뒤 안 꺼지는 회귀 방지).
  test('읽기 제한 온톨로지에서 제한 없는 온톨로지로 바꾸면 그래프 컨트롤이 다시 나타난다', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    // id=1 그래프만 403 제한, 나머지(id=2)는 기본 그래프 모킹(200)을 그대로 쓴다 — 나중에 등록한 route 가 앞을 가린다.
    await page.route(
      (url) => url.pathname === '/api/v1/ontology/1/graph',
      (route) =>
        route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ status: 403, error: 'Forbidden', message: 'x', code: 'GRAPH_READ_RESTRICTED' }),
        }),
    );
    await page.goto('/knowledge-graph/explore');

    await expect(page.getByTestId('graph-read-restricted')).toBeVisible();
    await expectGraphControls(page, 0, { slotKept: true });

    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: '건축물 대장' }).click();

    await expect(page.getByTestId('graph-read-restricted')).toHaveCount(0);
    await expect(page.getByTestId('instance-graph')).toBeVisible();
    await expectGraphControls(page, 1);
  });

  test('인스턴스 그래프 에러 후 "다시 시도" 클릭 시 재요청하여 그래프가 정상 렌더된다', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    // 초기 로드는 실패시키고 이후 refetch부터 성공하는 모킹 — 재요청 횟수를 카운터로 추적.
    const counter = await setupOntologyGraphRetryMock(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));

    await page.getByRole('tab', { name: '그래프 탐색' }).click();

    // 초기 로드 실패 → 에러 문구 + 재시도 버튼 노출
    await expect(page.getByText('그래프를 불러오지 못했습니다.')).toBeVisible();
    const retryButton = page.getByRole('button', { name: '다시 시도' });
    await expect(retryButton).toBeVisible();
    await expectGraphControls(page, 0, { slotKept: true });

    // 재시도 이전까지의 요청 수 기록(최초 요청 + 자동 재시도 1회 = 2회)
    const callsBeforeRetry = counter.calls;
    expect(callsBeforeRetry).toBeGreaterThanOrEqual(1);

    // "다시 시도" 클릭 → 그래프 API 재요청 → 성공 응답으로 노드 렌더
    await retryButton.click();

    // 에러 문구가 사라지고 모킹 그래프의 노드 수(7개)만큼 렌더된다
    await expect(page.getByText('그래프를 불러오지 못했습니다.')).toHaveCount(0);
    await expectNodeCount(page, graph.nodes.length);
    await expectGraphControls(page, 1);
    // 실제 재요청이 발생했음을 검증(입력→처리→출력: 클릭 → API 재호출 → UI 반영)
    expect(counter.calls).toBeGreaterThan(callsBeforeRetry);
  });
});

/**
 * 지식그래프 IA — 접근 제어 완화 검증 (증분 4)
 * - 페이지가 관리(admin) 하위 → 최상위 '지식그래프' 그룹으로 이동하며 AdminRoute 밖으로 나왔다.
 * - 여기서는 setupAdminAuth를 호출하지 않는다 → 기본 authenticatedPage는 USER 역할(비관리자)이다.
 *   따라서 이 블록은 "비관리자도 접근 가능"이라는 완화 자체를 검증한다.
 *   (백엔드도 V2에서 USER 역할에 dataset:read를 부여하므로 실제 프로덕션에서도 접근 가능 — 무변경.)
 */
test.describe('지식그래프 IA — 비관리자 접근/리다이렉트', () => {
  test('비관리자(USER)도 /knowledge-graph/explore에 접근해 그래프 탐색이 렌더된다', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');

    // AdminRoute였다면 '/'로 튕겼겠지만, 이제 인증만으로 렌더된다.
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
    // explore = 그래프 탐색(인스턴스) 탭이 기본 활성.
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toHaveAttribute('aria-selected', 'true');
  });

  test('구 URL /admin/ontology는 비관리자도 /knowledge-graph/explore로 리다이렉트된다', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await page.goto('/admin/ontology');

    // 리다이렉트가 AdminRoute 밖에 있으므로 비관리자도 '/'로 튕기지 않고 지식그래프로 이동한다.
    await expect(page).toHaveURL(/\/knowledge-graph\/explore$/);
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
  });
});

/**
 * 그래프 캔버스 키보드·스크린리더 접근성 회귀 (#326, #327)
 * - #326: Cytoscape 캔버스는 <canvas>만 그려 탭 스톱·대체 텍스트가 0이었다 → 필터/검색 결과와 동기화되는
 *   대체 노드 목록(GraphKeyboardList)을 렌더해 마우스 없이 노드 선택 → 상세 드로어까지 도달 가능해야 한다.
 * - #327: 접힌 타입 필터 패널이 aria-hidden만 갖고 있어 보이지 않는 탭 스톱 7개가 남았다 → inert로 차단해야 한다.
 */
test.describe('지식그래프 캔버스 키보드 접근성 (#326, #327)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('그래프 탐색 탭의 대체 노드 목록이 전체 노드·관계 수를 접근 가능한 이름으로 노출한다', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));

    // 캔버스 요약이 접근 가능한 이름으로 제공된다(SC 1.1.1 대체 텍스트).
    const list = page.getByTestId('instance-graph-node-list');
    await expect(list).toHaveAttribute(
      'aria-label',
      `지식그래프 노드 ${graph.nodes.length}개, 관계 ${graph.edges.length}개`,
    );
    // 노드 하나당 활성화 가능한 항목 1개 — 이름·타입·인접 관계 수가 텍스트로 읽힌다.
    await expect(list.locator('[data-graph-item]')).toHaveCount(graph.nodes.length);
    // incident-1은 OCCURRED_AT/CAUSED_BY/RESULTED_IN/VIOLATED 4개 관계를 갖는다.
    await expect(list.locator('[data-graph-item]').first()).toHaveText(
      `${graph.nodes[0].name} (Incident) — 관계 4개`,
    );
    // 캔버스 자체는 대체 텍스트가 없으므로 접근성 트리에서 제외되어야 한다.
    await expect(page.getByTestId('instance-graph').locator('> div[aria-hidden="true"]')).toHaveCount(1);
  });

  test('키보드만으로 노드를 선택해 상세 드로어를 열 수 있다(마우스 미사용)', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));

    const items = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]');
    // roving tabIndex: 목록의 탭 스톱은 1개(첫 항목)뿐이어야 한다 — 노드가 많아도 탭 순서를 막지 않는다.
    await expect(items.first()).toHaveAttribute('tabindex', '0');
    await expect(items.nth(1)).toHaveAttribute('tabindex', '-1');

    // Tab으로 목록 진입 — 툴바(탭/검색/타입 묶기) → 타입 필터 패널(검색 + 토글 6) → 탭패널 → 첫 노드 항목 순.
    // 실제 탭 스톱 수에 의존하지 않고, 목록에 닿을 때까지 Tab을 눌러 "키보드로 도달 가능"만 검증한다.
    await page.getByRole('button', { name: '타입 필터 접기' }).focus();
    for (let i = 0; i < 25 && !(await items.first().evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(items.first()).toBeFocused();
    // 포커스가 들어오면 시각적으로도 드러나야 한다(보이지 않는 포커스 금지, SC 2.4.7).
    await expect(items.first()).toBeVisible();

    // ↓ 로 Building 노드까지 이동 후 Enter → 상세 드로어 오픈.
    const buildingIndex = graph.nodes.findIndex((n) => n.key === building.key);
    for (let i = 0; i < buildingIndex; i++) await page.keyboard.press('ArrowDown');
    await expect(items.nth(buildingIndex)).toBeFocused();
    await page.keyboard.press('Enter');

    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText(building.name)).toBeVisible();
    // 인접 관계(HAS_EQUIPMENT → 스프링클러설비)까지 드로어에 표시된다.
    await expect(drawer.getByText('HAS_EQUIPMENT')).toBeVisible();
  });

  test('대체 노드 목록은 이름 검색·타입 필터 결과와 동기화된다(숨긴 노드가 SR에 남지 않는다)', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));

    const list = page.getByTestId('instance-graph-node-list');
    // 이름 검색 — '강남'은 Incident 1건 + Building 1건에 매칭된다.
    await page.getByPlaceholder('이름 검색').fill('강남');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '2');
    await expect(list.locator('[data-graph-item]')).toHaveCount(2);
    await expect(list).toHaveAttribute('aria-label', /노드 2개/);

    // 타입 필터 — 기본(전체 표시) 상태에서 'Incident'를 끄면(#404: 그 타입만 숨김) 검색 결과 중
    // Incident가 빠지고 Building만 남아 교집합이 1건이 된다.
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Incident/ }).click();
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');
    await expect(list.locator('[data-graph-item]')).toHaveCount(1);
    await expect(list.locator('[data-graph-item]')).toHaveText(/강남타워 \(Building\)/);
  });

  // (#413) 좌측 타입 필터 패널의 타입별 개수 배지는 항상 graph.nodes 전체 기준으로만 세어
  // 이름 검색과 무관하게 고정돼 있었다 — 검색 결과가 0건인데도 배지는 "1"을 그대로 보여줘
  // 사용자가 데이터가 존재한다고 오인할 수 있었다. 배지가 캔버스와 같은 검색 조건을 반영해야 한다.
  test('타입별 개수 배지는 이름 검색 결과를 반영한다(#413)', async ({ authenticatedPage: page }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();

    const typeList = page.getByTestId('type-filter-list');
    // 검색 전: Incident 2개, Building 1개(전체 그래프 기준).
    await expect(typeList.getByRole('button', { name: /^Incident/ })).toHaveText('Incident2');
    await expect(typeList.getByRole('button', { name: /^Building/ })).toHaveText('Building1');

    // 어떤 노드에도 매칭되지 않는 검색어 — 캔버스는 검색 0건 안내(검색어 인용, WD-1127)를 보여주고,
    // 배지도 전부 0으로 떨어져야 한다.
    await page.getByPlaceholder('이름 검색').fill('존재하지않는이름XYZ123');
    await expect(page.getByTestId('instance-graph-no-results')).toContainText('에 대한 결과가 없습니다.');
    await expect(typeList.getByRole('button', { name: /^Incident/ })).toHaveText('Incident0');
    await expect(typeList.getByRole('button', { name: /^Building/ })).toHaveText('Building0');

    // '강남'은 Incident 1건(강남구 오피스텔 화재) + Building 1건(강남타워)에만 매칭 — 부분 검색도
    // 정확히 반영돼야 한다.
    await page.getByPlaceholder('이름 검색').fill('강남');
    await expect(typeList.getByRole('button', { name: /^Incident/ })).toHaveText('Incident1');
    await expect(typeList.getByRole('button', { name: /^Building/ })).toHaveText('Building1');
  });

  // (#405) 이름 검색으로 상대 노드가 화면에서 사라져도, 남은 노드의 "관계 N개"는 실제 전체 관계 수를
  // 유지해야 한다 — filteredEdges(화면에 그릴 엣지)로 degree를 계산하면 상대 노드가 안 보인다는 이유만
  // 으로 "관계 0개"가 되어 사용자가 "이 노드는 고립돼 있다"고 오인한다.
  test('이름 검색으로 상대 노드가 가려져도 관계 수는 실제 값을 유지한다(#405)', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));

    const list = page.getByTestId('instance-graph-node-list');
    // '2026-03'은 incident-1(강남구 오피스텔 화재(2026-03-02))에만 매칭 — 인접한 building/cause/
    // damage/regulation 4개 노드는 모두 화면에서 사라진다.
    await page.getByPlaceholder('이름 검색').fill('2026-03');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');
    await expect(list.locator('[data-graph-item]')).toHaveCount(1);
    // 상대 노드가 전부 가려졌어도 incident-1은 여전히 4개 관계(OCCURRED_AT/CAUSED_BY/RESULTED_IN/
    // VIOLATED)를 가진다 — "관계 0개"로 표시되면 회귀.
    await expect(list.locator('[data-graph-item]')).toHaveText(/관계 4개/);
  });

  test('지식 모델 탭에서도 키보드로 타입 드릴다운이 가능하다', async ({ authenticatedPage: page }) => {
    const schema = createOntologySchema();
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    const list = page.getByTestId('schema-graph-type-list');
    await expect(list).toHaveAttribute(
      'aria-label',
      `지식 모델 타입 ${schema.entities.length}개, 관계 ${schema.relations.length}개`,
    );
    // Incident는 OCCURRED_AT/CAUSED_BY/RESULTED_IN/VIOLATED 4개 트리플의 주체다.
    await expect(list.locator('[data-graph-item]').first()).toHaveText('Incident — 관계 4개');

    // 첫 항목 포커스 → ↓ 로 Building(2번째) → Enter → 그래프 탐색 탭으로 드릴다운 + 해당 타입만 필터.
    await list.locator('[data-graph-item]').first().focus();
    await page.keyboard.press('ArrowDown');
    await expect(list.locator('[data-graph-item]').nth(1)).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/knowledge-graph\/explore$/);
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');
    await expect(page.getByTestId('type-filter-list').getByRole('button', { name: /^Building/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  // 회귀 가드(WD-384): 모바일(390px)은 타입 필터 패널이 숨는데, 지식 모델에서 타입을 눌러 드릴다운하면 그 타입만 걸러진 채
  // 필터 표시도 해제 수단도 없어 「노드 1개」만 있는 그래프처럼 보였다. 필터 칩과 「전체 보기」로 풀 수 있어야 한다.
  test('모바일에서 드릴다운으로 걸린 타입 필터를 칩으로 알리고 「전체 보기」로 푼다 (WD-384)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const schema = createOntologySchema();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));
    // 필터가 없으면 칩도 없다 — 이 폭에서는 타입 필터 패널도 숨겨져 있다
    await expect(page.getByTestId('active-type-filter-chip')).toHaveCount(0);
    await expect(page.getByTestId('type-filter-panel')).toBeHidden();

    // 키보드 대체 목록으로 두 번째 타입(Building)을 드릴다운한다 — 캔버스 탭과 같은 drillDown 경로
    const list = page.getByTestId('schema-graph-type-list');
    await list.locator('[data-graph-item]').first().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/knowledge-graph\/explore$/);
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');

    // 걸린 필터가 칩으로 보이고, 「전체 보기」를 누르면 필터가 풀려 노드가 늘고 칩이 사라진다
    const chip = page.getByTestId('active-type-filter-chip');
    await expect(chip).toBeVisible();
    await expect(chip).toContainText('Building 만 보는 중');
    // 회귀 가드(WD-922): expand-collapse 큐 캔버스는 250ms 뒤 z-index 999 로 자리잡는다 — 그 뒤에도 칩이 맨 위여야 한다
    const cueCanvas = page.locator('[data-testid="instance-graph"] canvas.expand-collapse-canvas');
    // 이 가드는 플러그인의 캔버스 클래스명(expand-collapse-canvas)과 인라인 z-index 지정에 기대므로, 플러그인이 바뀌면 함께 고친다.
    // 큐 캔버스는 정확히 1개여야 한다(재마운트 잔여물을 잡고, 플러그인이 캔버스를 안 만들면 분명한 메시지로 실패).
    await expect(cueCanvas).toHaveCount(1);
    await expect.poll(() => cueCanvas.evaluate((el) => (el as HTMLElement).style.zIndex)).not.toBe('');
    const showAll = chip.getByRole('button', { name: '전체 보기' });
    const box = await showAll.boundingBox();
    expect(box).not.toBeNull();
    const topIsButton = await showAll.evaluate(
      (btn, p) => {
        const hit = document.elementFromPoint(p.x, p.y);
        return hit !== null && btn.contains(hit);
      },
      { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 },
    );
    expect(topIsButton).toBe(true);
    await showAll.click();
    await expect(chip).toHaveCount(0);
    await expect(page.getByTestId('instance-graph')).not.toHaveAttribute('data-node-count', '1');
  });

  // WD-870: 좁은 화면 필터 칩도 그래프 의존 컨트롤이다 — 그래프 조회가 실패하면 「전체 보기」를 눌러도 보일 그래프가 없으니
  // 오류 문구 위에 칩을 띄우지 않는다. 드릴다운으로 필터(activeTypes)가 걸린 상태에서 그래프가 500 이어야 칩 조건이 드러난다.
  test('모바일에서 드릴다운 필터가 걸렸어도 그래프 조회가 실패하면 필터 칩을 띄우지 않는다 (WD-870)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupOntologyGraphErrorMock(page);
    const list = page.getByTestId('schema-graph-type-list');
    // 준비 신호는 보이는 그래프 컨테이너(타입 수가 0 이 아닐 때)로 본다 — 대체 목록 항목은 포커스 전 sr-only(1px)라
    // toBeVisible 이 우연히 통과할 뿐이라 준비 신호로 쓰지 않는다(WD-903 리뷰).
    await gotoUntilReady(page, '/knowledge-graph/model', page.locator('[data-testid="schema-graph"]:not([data-node-count="0"])'));
    await list.locator('[data-graph-item]').first().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/knowledge-graph\/explore$/);

    await expect(page.getByText('그래프를 불러오지 못했습니다.')).toBeVisible();
    await expect(page.getByTestId('active-type-filter-chip')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  // 데스크톱(sm 이상)은 왼쪽 패널에 눌린 칩이 보이므로 별도 칩을 두지 않는다.
  test('데스크톱에서는 드릴다운 뒤에도 필터 칩을 따로 띄우지 않는다 (WD-384)', async ({ authenticatedPage: page }) => {
    await setupOntologyMocks(page);
    const list = page.getByTestId('schema-graph-type-list');
    // 준비 신호는 보이는 그래프 컨테이너(타입 수가 0 이 아닐 때)로 본다 — 대체 목록 항목은 포커스 전 sr-only(1px)라
    // toBeVisible 이 우연히 통과할 뿐이라 준비 신호로 쓰지 않는다(WD-903 리뷰).
    await gotoUntilReady(page, '/knowledge-graph/model', page.locator('[data-testid="schema-graph"]:not([data-node-count="0"])'));
    await list.locator('[data-graph-item]').first().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');
    await expect(page.getByTestId('active-type-filter-chip')).toBeHidden();
  });

  // (#411) 타입 필터 패널은 인스턴스 탭(그래프 탐색)에서만 동작하고 스키마 탭(지식 모델)에서는 칩
  // 상태만 바뀔 뿐 캔버스가 무반응이었다 — SchemaGraph가 activeTypes를 전혀 소비하지 않았기 때문.
  // 스키마 탭에서 칩을 꺼서 캔버스 노드/관계 수가 실제로 줄어드는지, 접근성 대체 목록(aria-label)도
  // 같이 갱신되는지 검증한다.
  test('스키마 탭에서도 타입 필터 칩을 끄면 캔버스에서 해당 타입이 사라진다(#411)', async ({
    authenticatedPage: page,
  }) => {
    const schema = createOntologySchema();
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    const typeList = page.getByTestId('schema-graph-type-list');
    await expect(typeList).toHaveAttribute(
      'aria-label',
      `지식 모델 타입 ${schema.entities.length}개, 관계 ${schema.relations.length}개`,
    );

    // Building은 OCCURRED_AT(Incident→Building)·HAS_EQUIPMENT(Building→Equipment) 2개 트리플의
    // 끝점이다 — 꺼지면 노드 6→5, 관계 6→4가 되어야 한다(#411 이전에는 6/6 그대로였다).
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Building/ }).click();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    await expect(typeList).toHaveAttribute('aria-label', '지식 모델 타입 5개, 관계 4개');
    // 대체 목록(키보드 드릴다운용)에도 Building 항목이 더 이상 없어야 한다 — 캔버스와 목록이 어긋나면
    // 스크린리더 사용자에게는 필터가 반쪽만 적용된 것처럼 보인다.
    await expect(typeList.locator('[data-graph-item]', { hasText: 'Building' })).toHaveCount(0);

    // 다시 켜면 원상 복구된다.
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Building/ }).click();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));
    await expect(typeList).toHaveAttribute(
      'aria-label',
      `지식 모델 타입 ${schema.entities.length}개, 관계 ${schema.relations.length}개`,
    );
  });

  // (#412) activeTypes가 이미 "부분 선택"(일부 타입만 끈) 상태에서 새 엔티티 타입을 추가하면, 사용자가
  // 그 타입을 필터로 건드린 적이 없는데도 자동으로 unpressed(꺼짐)로 나타나던 결함. OntologyPage가
  // 스키마의 타입 목록 변화를 렌더 중 이전 값과 비교해 activeTypes가 비어있지 않을 때만 새 타입을
  // 합류시키도록 고쳤다 — 이 테스트는 그 동기화가 실제로 동작하는지 검증한다.
  test('타입 필터가 부분 선택된 상태에서 새 타입을 추가하면 그 타입은 자동으로 숨겨지지 않는다(#412)', async ({
    authenticatedPage: page,
  }) => {
    const schema = createOntologySchema();
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    const typeList = page.getByTestId('type-filter-list');
    // Damage를 꺼서 activeTypes를 "부분 선택" 상태로 만든다(빈 Set이 아니게).
    await typeList.getByRole('button', { name: /^Damage/ }).click();
    await expect(typeList.getByRole('button', { name: /^Damage/ })).toHaveAttribute('aria-pressed', 'false');

    // 수정 모드로 들어가 새 타입(Sensor)을 만든다 — 필터를 손댄 적은 없다.
    await page.getByRole('button', { name: '수정 모드' }).click();
    await page.getByRole('button', { name: '타입 추가' }).click();
    await mockApi(
      page,
      'POST',
      '/api/v1/ontology/1/entity-types',
      createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }),
    );
    await page.getByLabel('타입 이름').fill('Sensor');
    await page.getByRole('button', { name: '타입 만들기' }).click();
    await expect(page.getByTestId('outline-entity-7')).toBeVisible();

    // 수정 모드를 종료해 필터 패널로 돌아온다.
    await page.getByRole('button', { name: '수정 모드' }).click();

    // 방금 만든 Sensor는 활성(pressed) 상태여야 한다 — 사용자가 끈 Damage만 계속 꺼져 있어야 한다.
    await expect(typeList.getByRole('button', { name: /^Sensor/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(typeList.getByRole('button', { name: /^Damage/ })).toHaveAttribute('aria-pressed', 'false');
  });

  test('접힌 타입 필터 패널은 inert로 포커스 순서에서 제거된다(보이지 않는 탭 스톱 없음)', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    const panel = page.getByTestId('type-filter-panel');
    await expect(panel).toBeVisible();
    // 펼친 상태에서는 inert가 없어야 한다(정상 조작 가능).
    await expect(panel).not.toHaveAttribute('inert', /.*/);

    await page.getByRole('button', { name: '타입 필터 접기' }).click();
    // 접히면 inert가 붙고, aria-hidden은 제거된다(inert가 접근성 트리 제거를 함의 — 중복 지정 금지).
    await expect(panel).toHaveAttribute('inert', /.*/);
    await expect(panel).not.toHaveAttribute('aria-hidden', /.*/);

    // 내부 컨트롤 7개(타입 검색 1 + 타입 토글 6)는 여전히 DOM에 있으나 포커스가 들어가지 않는다.
    const focusEscaped = await panel.evaluate((el) => {
      const target = el.querySelector<HTMLElement>('input, button');
      target?.focus();
      return el.contains(document.activeElement);
    });
    expect(focusEscaped).toBe(false);

    // 접기 토글 버튼에서 Tab 을 눌렀을 때 폭 0인 패널 내부가 아니라 다음 실제 컨트롤로 넘어간다.
    await page.getByRole('button', { name: '타입 필터 펼치기' }).focus();
    await page.keyboard.press('Tab');
    const inHiddenPanel = await page.evaluate(
      () => !!document.activeElement?.closest('[data-testid="type-filter-panel"]'),
    );
    expect(inHiddenPanel).toBe(false);
  });

  /**
   * #332 회귀: NodeDetailDrawer 리사이즈 핸들이 마우스 전용이었다
   * (role="separator"인데 tabIndex·화살표 키·aria-valuenow가 없었다).
   *
   * 방향 규약: 인스펙터가 오른쪽 고정이라 드래그도 "왼쪽으로 끌면 넓어진다".
   * 화살표도 이에 맞춰 ← = 폭 증가 / → = 폭 감소이며, Home = 최소 폭 / End = 최대 폭이다.
   */
  test('노드 상세 인스펙터 폭을 키보드(←/→/Home/End)로 조절할 수 있다', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));

    // 마우스 없이 노드 선택 → 드로어 오픈(#326에서 추가된 대체 목록 경로).
    const items = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]');
    await items.first().focus();
    await page.keyboard.press('Enter');

    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();
    const handle = page.getByTestId('node-detail-resize-handle');

    // 선언한 role=separator(window splitter)에 걸맞은 값이 노출되어야 한다.
    await expect(handle).toHaveAttribute('aria-valuenow', '320');
    await expect(handle).toHaveAttribute('aria-valuemin', '260');
    await expect(handle).toHaveAttribute('aria-valuemax', '560');

    // 목록 항목에서 Tab 한 번으로 핸들에 도달한다(포커스 가능 = 마우스 없이 조작 가능).
    await items.first().focus();
    await page.keyboard.press('Tab');
    await expect(handle).toBeFocused();

    // 렌더된 실제 폭까지 함께 검증한다 — aria 값만 바뀌고 UI가 안 따라오는 것을 막는다.
    const renderedWidth = () => drawer.evaluate((el) => Math.round(el.getBoundingClientRect().width));
    expect(await renderedWidth()).toBe(320);

    // ← 2회 = +32px
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuenow', '352');
    expect(await renderedWidth()).toBe(352);

    // → 1회 = -16px
    await page.keyboard.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuenow', '336');
    expect(await renderedWidth()).toBe(336);

    // End = 최대 폭, Home = 최소 폭.
    await page.keyboard.press('End');
    await expect(handle).toHaveAttribute('aria-valuenow', '560');
    expect(await renderedWidth()).toBe(560);
    await page.keyboard.press('Home');
    await expect(handle).toHaveAttribute('aria-valuenow', '260');
    expect(await renderedWidth()).toBe(260);

    // 최소 폭에서 더 줄이려 해도 clamp되어 범위를 벗어나지 않는다.
    await page.keyboard.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuenow', '260');
    expect(await renderedWidth()).toBe(260);
  });
});

/**
 * WD-372 회귀: 폰 폭(390·375)에서 노드 상세가 320px 고정 도킹 패널이라 화면 밖으로 밀려나
 * 「닫기」·관계 버튼에 닿을 수 없었고, 빈 곳을 탭해도 닫히지 않았다.
 * 이제 md(768px) 미만에서는 화면 폭에 맞춘 모달로 뜨고(바깥 탭·Esc·닫기로 닫힘),
 * 그래프 캔버스는 폭을 빼앗기지 않는다. 데스크톱은 기존 도킹 패널을 유지한다.
 */
test.describe('지식그래프 노드 상세 — 좁은 화면 오버레이 (WD-372)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  // cy 인스턴스에 프로그래매틱 tap을 보내 노드를 선택한다(캔버스 좌표 클릭은 레이아웃이 비결정적이라 쓰지 않는다).
  const tapNode = (page: Page, key: string) =>
    page.evaluate((k) => {
      (window as unknown as { __ontologyCy: { $(sel: string): { emit(e: string): void } } }).__ontologyCy
        .$(`#${k}`)
        .emit('tap');
    }, key);

  // 그래프 탐색 화면을 주어진 폭으로 열고 노드 렌더까지 기다린다.
  async function openExplore(page: Page, viewport: { width: number; height: number }) {
    await page.setViewportSize(viewport);
    const graph = createOntologyGraph();
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/explore');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));
    return graph;
  }

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 375, height: 667 },
  ]) {
    test(`${viewport.width}px: 노드 상세가 화면 안에 모달로 뜨고 「닫기」로 닫힌다`, async ({
      authenticatedPage: page,
    }) => {
      const graph = await openExplore(page, viewport);
      const building = graph.nodes.find((n) => n.type === 'Building')!;
      const graphBefore = await page.getByTestId('instance-graph').boundingBox();

      await tapNode(page, building.key);

      // 모달(role=dialog)로 뜨고 이름이 대화상자 제목(노드 타입)으로 노출된다.
      const drawer = page.getByTestId('node-detail-drawer');
      await expect(drawer).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Building' })).toBeVisible();
      await expect(drawer).toContainText(building.name);
      // 좁은 화면에서는 폭 조절 핸들이 의미 없어 두지 않는다.
      await expect(page.getByTestId('node-detail-resize-handle')).toHaveCount(0);

      // 상세 전체가 뷰포트 안에 들어와야 한다(이전엔 x+width가 화면 밖으로 270px 넘게 나갔다).
      const box = (await drawer.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

      // 그래프 캔버스는 상세가 열려도 폭을 잃지 않는다(이전엔 도킹 패널에 밀려 줄었다).
      const graphAfter = (await page.getByTestId('instance-graph').boundingBox())!;
      expect(Math.round(graphAfter.width)).toBe(Math.round(graphBefore!.width));

      // 「닫기」 버튼이 화면 안에 있고 실제로 눌러서 닫힌다.
      const close = drawer.getByRole('button', { name: '닫기' });
      await expect(close).toBeInViewport();
      await close.click();
      await expect(drawer).toHaveCount(0);
    });
  }

  test('390px: 관계 항목을 누르면 모달 안에서 인접 노드로 이동한다', async ({ authenticatedPage: page }) => {
    const graph = await openExplore(page, { width: 390, height: 844 });
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await tapNode(page, building.key);

    const drawer = page.getByTestId('node-detail-drawer');
    // 나가는 관계 HAS_EQUIPMENT → 스프링클러설비 버튼이 화면 안에서 눌린다.
    const relation = drawer.getByRole('button', { name: '스프링클러설비' });
    await expect(relation).toBeInViewport();
    await relation.click();
    // 같은 모달이 Equipment 노드 상세로 바뀐다.
    await expect(page.getByRole('dialog', { name: 'Equipment' })).toBeVisible();
    await expect(drawer).toContainText('스프링클러설비');
  });

  test('390px: Esc와 바깥(빈 영역) 탭으로 닫힌다', async ({ authenticatedPage: page }) => {
    const graph = await openExplore(page, { width: 390, height: 844 });
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    const drawer = page.getByTestId('node-detail-drawer');

    // Esc 닫기
    await tapNode(page, building.key);
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);

    // 바깥 탭 닫기 — 모달 위쪽 여백(오버레이)을 누른다.
    await tapNode(page, building.key);
    await expect(drawer).toBeVisible();
    const box = (await drawer.boundingBox())!;
    expect(box.y).toBeGreaterThan(10);
    await page.mouse.click(195, Math.floor(box.y / 2));
    await expect(drawer).toHaveCount(0);
  });

  test('1440px: 데스크톱은 기존처럼 그래프 옆 도킹 패널로 뜬다', async ({ authenticatedPage: page }) => {
    const graph = await openExplore(page, { width: 1440, height: 900 });
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    const graphBefore = (await page.getByTestId('instance-graph').boundingBox())!;

    await tapNode(page, building.key);

    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();
    // 모달이 아니라 도킹 패널(aside) — 폭 조절 핸들과 기본 폭 320px을 유지한다.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await drawer.evaluate((el) => el.tagName)).toBe('ASIDE');
    await expect(page.getByTestId('node-detail-resize-handle')).toHaveAttribute('aria-valuenow', '320');
    // 도킹이므로 그래프 캔버스가 패널 폭만큼 줄고, 패널은 화면 안에 있다.
    const graphAfter = (await page.getByTestId('instance-graph').boundingBox())!;
    expect(graphAfter.width).toBeLessThan(graphBefore.width);
    const box = (await drawer.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(1440);

    // 관계 링크로 인접 노드 이동도 그대로 동작한다.
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading', { name: 'Equipment' })).toBeVisible();
  });
});

test.describe('페이지 제목(WD-813)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
  });

  // 툴바 제목이 앱 다른 화면의 h1 체계(28px/600)와 같고, 두 탭 모두 같은 화면 이름을 유지하며, 툴바 높이(48px)를 지킨다.
  test('지식그래프 제목이 28px h1이고 탭을 바꿔도 그대로다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/knowledge-graph/explore');

    const h1 = page.getByRole('heading', { level: 1, name: '지식그래프' });
    await expect(h1).toBeVisible();
    await expect(h1).toHaveCSS('font-size', '28px');
    await expect(h1).toHaveCSS('font-weight', '600');

    // 제목을 키워도 툴바(h1의 부모)가 한 줄 높이 min-h-12(48px) 그대로여야 한다.
    const toolbarHeight = await h1.evaluate(
      (el) => el.parentElement!.getBoundingClientRect().height,
    );
    // 서브픽셀 오차로 47.99 등이 나올 수 있어 반올림해 비교한다.
    expect(Math.round(toolbarHeight)).toBe(48);

    await page.getByRole('tab', { name: '지식 모델' }).click();
    await expect(page).toHaveURL(/\/knowledge-graph\/model/);
    await expect(h1).toBeVisible();
  });

  test('좁은 화면(375px)에서도 제목이 한 줄(50px 미만)로 유지된다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/knowledge-graph/explore');

    const h1 = page.getByRole('heading', { level: 1, name: '지식그래프' });
    await expect(h1).toBeVisible();
    const box = await h1.boundingBox();
    expect(box!.height).toBeLessThan(50);
  });
});

// WD-819: 새 온톨로지 대화상자의 도메인 칸 — Enter 제출 가드(한글 조합·요청 중)와 오류 초기화.
test.describe('새 온톨로지 대화상자 (WD-819)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/ontology', createOntologySchema());
    await mockOntologyGraph(page, createOntologyGraph());
    await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
    await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
  });

  /** 서버가 중복 도메인에 돌려주는 409 본문 */
  const DUPLICATE_BODY = { message: '이미 존재하는 도메인입니다.' };
  const DUPLICATE_TEXT = DUPLICATE_BODY.message;

  /** 도메인 오류가 없는 상태 — 알림도 오류 문구도 없고 칸이 aria-invalid 가 아니다(auto-retry). */
  async function expectNoDomainError(scope: Locator, errorText?: string) {
    await expect(scope.getByRole('alert')).toHaveCount(0);
    if (errorText) await expect(scope.getByText(errorText)).toHaveCount(0);
    await expect(scope.locator('#ontology-domain')).not.toHaveAttribute('aria-invalid', 'true');
  }

  /** 지식 모델 탭에서 「새 온톨로지」 대화상자를 열고 도메인 칸과 대화상자를 돌려준다. */
  async function openDialog(page: Page) {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 온톨로지' }));
    await page.getByRole('button', { name: '새 온톨로지' }).click();
    const dialog = page.getByTestId('ontology-create-dialog');
    return { dialog, input: dialog.locator('#ontology-domain') };
  }

  test('한글 조합 중 Enter 는 제출하지 않고, 조합이 끝난 Enter 는 한 번 제출한다 (WD-819)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(page, 'POST', '/api/v1/ontologies', 5, { status: 201, capture: true });
    await mockApi(page, 'GET', '/api/v1/ontology/5', createOntologySchema({ domain: '건축물', entities: [], relations: [] }));
    const { input } = await openDialog(page);

    await input.fill('건축물');
    // IME 조합 중 Enter(확정 키) — 제출되면 안 된다
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    // Safari 는 조합 확정 Enter 를 isComposing=false·keyCode 229 로 보낸다 — 이것도 제출되면 안 된다
    await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
    // 여기서 요청이 없음을 따로 본다 — 끝의 「1회」만 보면, 조합 중 Enter 가 잘못 보낸 요청이 아직 도는 사이
    // 아래 진짜 Enter 를 제출 잠금이 막아 1회로 세어져 결함을 놓친다. 일어나지 않음을 보이려고 짧게 기다린다.
    await page.waitForTimeout(300);
    expect(capture.requests).toHaveLength(0);

    await input.press('Enter');
    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({ domain: '건축물', status: 'draft' });
    expect(capture.requests).toHaveLength(1);
  });

  test('요청 중 Enter 를 거듭 눌러도 POST 는 한 번이다 (WD-819)', async ({ authenticatedPage: page }) => {
    // 응답을 붙잡아 두어 「요청 중」 상태를 시간에 기대지 않고 만든다
    const held = await holdApi(page, 'POST', '/api/v1/ontologies', 201, 5);
    await mockApi(page, 'GET', '/api/v1/ontology/5', createOntologySchema({ domain: '화재', entities: [], relations: [] }));
    const { input } = await openDialog(page);

    await input.fill('화재');
    // 렌더링 사이에 끼지 않도록 한 번의 evaluate 안에서 동기로 세 번 보낸다 — useSubmitGuard 없이는 POST 가 세 번 나간다
    await input.evaluate((el) => {
      for (let i = 0; i < 3; i++) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      }
    });
    await expectSingleHeldRequest(() => held.requests.length);
    held.release();
  });

  test('도메인 오류는 입력을 고치면 사라진다 (WD-819)', async ({ authenticatedPage: page }) => {
    const { dialog, input } = await openDialog(page);

    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('도메인명을 입력하세요.');
    await expect(input).toHaveAttribute('aria-invalid', 'true');

    await input.fill('화재');
    await expectNoDomainError(dialog);
  });

  test('서버 409 오류 뒤 닫았다 다시 열면 오류가 없다 (WD-819)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'POST', '/api/v1/ontologies', DUPLICATE_BODY, { status: 409 });
    const { dialog, input } = await openDialog(page);

    await input.fill('화재');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.getByText(DUPLICATE_TEXT)).toBeVisible();

    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: '새 온톨로지' }).click();

    const reopened = page.getByTestId('ontology-create-dialog');
    await expect(reopened).toBeVisible();
    await expectNoDomainError(reopened, DUPLICATE_TEXT);
    // 입력한 도메인 값은 다시 열어도 남는다(오류만 지운다)
    await expect(reopened.locator('#ontology-domain')).toHaveValue('화재');
  });

  test('서버 409 오류는 도메인을 고치면 사라진다 (WD-819)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'POST', '/api/v1/ontologies', DUPLICATE_BODY, { status: 409 });
    const { dialog, input } = await openDialog(page);

    await input.fill('화재');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.getByText(DUPLICATE_TEXT)).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');

    await input.fill('화재2');
    await expectNoDomainError(dialog, DUPLICATE_TEXT);
  });

  test('요청 중 ESC 로 닫은 뒤 늦게 온 409 오류는 다시 열어도 보이지 않는다 (WD-819)', async ({
    authenticatedPage: page,
  }) => {
    // 응답을 붙잡아 두어 「요청 중에 닫힘」을 시간에 기대지 않고 만든다
    const held = await holdApi(page, 'POST', '/api/v1/ontologies', 409, DUPLICATE_BODY);
    const { dialog, input } = await openDialog(page);

    await input.fill('화재');
    await dialog.getByRole('button', { name: '만들기' }).click();
    // 요청이 서버에 닿아 붙잡힐 때까지 기다린 뒤 닫는다 — 닫힘이 요청 중에 일어났음을 보장한다
    await expect.poll(() => held.requests.length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // 닫은 뒤에 응답을 풀어 늦게 온 409 가 onError 까지 처리되게 한다
    const responded = page.waitForResponse((r) => r.url().includes('/api/v1/ontologies') && r.request().method() === 'POST');
    held.release();
    await responded;
    // 응답 처리 마이크로태스크·렌더가 끝나도록 프레임 한 번을 보낸다(고정 대기 대신)
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    await page.getByRole('button', { name: '새 온톨로지' }).click();
    const reopened = page.getByTestId('ontology-create-dialog');
    await expect(reopened).toBeVisible();
    await expectNoDomainError(reopened, DUPLICATE_TEXT);
  });

  test('요청 중 닫고 다시 열어 입력 중일 때 늦게 온 성공은 대화상자·입력을 건드리지 않고 토스트로 알린다 (WD-819)', async ({
    authenticatedPage: page,
  }) => {
    const held = await holdApi(page, 'POST', '/api/v1/ontologies', 201, 7);
    const { dialog, input } = await openDialog(page);
    await input.fill('화재');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect.poll(() => held.requests.length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // 다시 열어 다른 값을 입력 중인 상태에서 늦은 성공이 도착한다
    await page.getByRole('button', { name: '새 온톨로지' }).click();
    const reopened = page.getByTestId('ontology-create-dialog');
    await expect(reopened).toBeVisible();
    await reopened.locator('#ontology-domain').fill('다른 도메인');
    held.release();

    await expect(page.getByText('온톨로지 「화재」를 만들었습니다.')).toBeVisible();
    await expect(reopened).toBeVisible();
    await expect(reopened.locator('#ontology-domain')).toHaveValue('다른 도메인');
  });

  test('요청 중 닫고 다시 열지 않았다면 늦게 온 성공도 평소처럼 새 온톨로지를 고르고 다음에 열면 칸이 비어 있다 (WD-819)', async ({
    authenticatedPage: page,
  }) => {
    // 새 온톨로지 id=2(건축물 대장) — 선택되면 기본 선택(첫 활성 = 화재조사 보고서)이 바뀐다
    const held = await holdApi(page, 'POST', '/api/v1/ontologies', 201, 2);
    const { dialog, input } = await openDialog(page);
    // 지식 모델 탭의 온톨로지 선택기(접근성 이름이 이 탭에서는 노출되지 않아 첫 combobox 로 잡는다)
    const selector = page.getByRole('combobox').first();
    await input.fill('건축물 대장');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect.poll(() => held.requests.length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // 닫힌 뒤 기본 선택(첫 활성)은 화재조사 보고서 — 늦은 성공이 새 온톨로지로 바꾼다
    await expect(selector).toContainText('화재조사 보고서');
    held.release();
    await expect(selector).toContainText('건축물 대장');

    await page.getByRole('button', { name: '새 온톨로지' }).click();
    await expect(page.getByTestId('ontology-create-dialog').locator('#ontology-domain')).toHaveValue('');
  });

  test('요청 중 닫은 뒤 늦게 온 409 실패는 오류 토스트로 알리고, 다시 열면 칸 오류가 없다 (WD-819)', async ({
    authenticatedPage: page,
  }) => {
    const held = await holdApi(page, 'POST', '/api/v1/ontologies', 409, DUPLICATE_BODY);
    const { dialog, input } = await openDialog(page);
    await input.fill('화재');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect.poll(() => held.requests.length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    held.release();

    await expect(page.getByText(DUPLICATE_TEXT)).toBeVisible();
    await page.getByRole('button', { name: '새 온톨로지' }).click();
    const reopened = page.getByTestId('ontology-create-dialog');
    await expect(reopened).toBeVisible();
    await expectNoDomainError(reopened, DUPLICATE_TEXT);
  });

  test('409 오류 뒤 도메인을 고쳐 다시 제출하면 POST 가 다시 나간다 (WD-819)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'POST', '/api/v1/ontologies', DUPLICATE_BODY, {
      status: 409,
      capture: true,
    });
    const { dialog, input } = await openDialog(page);

    await input.fill('화재');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.getByText(DUPLICATE_TEXT)).toBeVisible();
    expect(capture.requests).toHaveLength(1);

    // 가드가 풀렸는지 — 고친 도메인으로 다시 제출하면 두 번째 POST 가 나간다
    await input.fill('화재2');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect.poll(() => capture.requests.length).toBe(2);
  });
});
