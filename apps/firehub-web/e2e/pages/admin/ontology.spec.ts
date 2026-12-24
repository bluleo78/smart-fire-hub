import type { Locator, Page } from '@playwright/test';

import type { OntologySchema } from '../../../src/types/ontology';
import { createOntologySummaries } from '../../factories/mapping.factory';
import { createLargeOntologyGraph, createOntologyGraph, createOntologySchema } from '../../factories/ontology.factory';
import {
  mockOntologyGraph,
  setupAdminAuth,
  setupOntologyMocks,
} from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit'; // WD-903: 첫 진입 직후 클릭은 대상이 보일 때까지 먼저 기다린다
import { waitFrames } from '../../fixtures/frames';
import { expectWithin } from '../../fixtures/long-name-layout';
import { evalCy, waitForSchemaCanvas } from '../../fixtures/schema-canvas';
import { expectLongValueTruncated } from '../../fixtures/table-layout';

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
 * 그래프 탐색 캔버스(__ontologyCy)에 id 요소가 올라오고 배치가 끝날 때까지 기다린다(WD-1830).
 * data-node-count 는 React 렌더 값이고 캔버스 요소는 두 프레임 뒤부터 들어간다 — 그 사이에 cy 로 누르면
 * 빈 집합의 emit 이 오류 없이 사라져 서랍이 열리지 않는다.
 * 요소가 생긴 때에는 「배치 중」 표시가 이미 떠 있다. 사용자는 그 덮개를 뚫고 누를 수 없고, 배치가 끝나기 전에
 * 조작하면 남은 배치·화면 맞춤이 그 결과를 되돌리거나 대기 중인 중앙 이동을 버린다.
 * 먼저 프레임을 흘린다 — 필터·온톨로지를 막 바꾼 뒤에는 옛 요소가 남은 채 다시 그리기만 예약돼 있고,
 * 「배치 중」 표시는 다음 프레임에야 떠서 옛 요소로 대기가 끝날 수 있다.
 */
async function waitForInstanceElement(page: Page, id: string): Promise<void> {
  await waitFrames(page, 3);
  try {
    await page.waitForFunction(
      (k) => {
        const cy = (window as unknown as { __ontologyCy?: { getElementById(id: string): { empty(): boolean } } })
          .__ontologyCy;
        return (
          !!cy && !cy.getElementById(k).empty() && !document.querySelector('[data-testid="instance-graph-laying-out"]')
        );
      },
      id,
      { timeout: 10_000 },
    );
  } catch (cause) {
    throw new Error(`그래프 탐색 캔버스에 요소가 없거나 배치가 끝나지 않았다: ${id}`, { cause });
  }
}

/**
 * 캔버스 노드에 프로그래매틱 tap 을 한 번 보낸다 — 캔버스 좌표 클릭은 레이아웃이 비결정적이라 쓰지 않는다.
 * 요소가 올라온 뒤에 누르고, 누르는 순간 비어 있으면(다시 그리는 중) 조용히 넘기지 않고 실패시킨다.
 */
async function tapNode(page: Page, key: string): Promise<void> {
  await waitForInstanceElement(page, key);
  await page.evaluate((k) => {
    const node = (window as unknown as {
      __ontologyCy?: { getElementById(id: string): { empty(): boolean; emit(e: string): void } };
    }).__ontologyCy?.getElementById(k);
    if (!node || node.empty()) throw new Error(`그래프 탐색 캔버스에 요소가 없다: ${k}`);
    node.emit('tap');
  }, key);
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
    await waitForInstanceElement(page, key);
    await page.evaluate((k) => {
      const cy = (window as unknown as {
        __ontologyCy: {
          $: (s: string) => { select(): void; unselect(): void };
          getElementById: (id: string) => { empty(): boolean; select(): void; unselect(): void; emit(e: string): void };
        };
      }).__ontologyCy;
      const node = cy.getElementById(k);
      // 누르는 순간 비어 있으면(다시 그리는 중) 선택을 풀기 전에 실패시킨다 — 조용히 사라진 탭이 통과로 보이지 않게.
      if (node.empty()) throw new Error(`그래프 탐색 캔버스에 요소가 없다: ${k}`);
      cy.$(':selected').unselect(); // ① 기존 선택 해제 — 실제 단일 선택 탭이 하는 일
      node.select(); // ② 캔버스 선택
      node.emit('tap'); // ③ tap → 캔버스 핸들러 → 서랍 열기
    }, key);
  };

  // 간선 탭 대용 — 노드 탭(clickNode)과 같은 세 단서(선택 해제 → select → tap).
  const clickEdge = async (page: Page, index: number) => {
    const id = `e${index}`; // 간선 id 는 `e<순번>`
    await waitForInstanceElement(page, id);
    await page.evaluate((k) => {
      const cy = (window as unknown as {
        __ontologyCy: {
          $: (s: string) => { select(): void; unselect(): void };
          getElementById: (id: string) => { empty(): boolean; select(): void; emit(e: string): void };
        };
      }).__ontologyCy;
      const edge = cy.getElementById(k);
      // 호출부가 「선택 없음」을 단언하므로 빈 간선의 탭은 조용히 통과한다 — 선택을 풀기 전에 실패시킨다.
      if (edge.empty()) throw new Error(`그래프 탐색 캔버스에 요소가 없다: ${k}`);
      cy.$(':selected').unselect();
      edge.select();
      edge.emit('tap');
    }, id);
  };

  // 캔버스에서 선택된 요소(노드·간선 모두)의 id — 간선 잔존을 확인하는 데 쓴다.
  const selectedElementIds = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { __ontologyCy: { $: (s: string) => { map<T>(f: (e: { id(): string }) => T): T[] } } })
        .__ontologyCy.$(':selected')
        .map((e) => e.id()),
    );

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
  // 눌러 본다(같은 탭을 다시 눌러도 이동은 한 번이다). 주소는 바로 바뀌어도 화면은 라우터 전환 뒤에 따라오므로
  // 탭이 선택될 때까지 기다린다 — 바로 돌아오면 앞 탭 화면이 그려지지 않아 다시 마운트되지도 않는다(WD-1757).
  const switchTab = async (page: Page, name: string, url: RegExp) => {
    await expect(async () => {
      await page.getByRole('tab', { name }).click();
      await expect(page).toHaveURL(url);
      await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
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

  // 접힌 번들(메타노드) 수 — 묶기 배치가 끝나 모두 접혔는지, 큐가 실제로 접고 폈는지 본다.
  const collapsedCount = (page: Page) =>
    page.evaluate(() => {
      const cy = (window as unknown as { __ontologyCy: { nodes(s: string): { length: number } } }).__ontologyCy;
      return cy.nodes('.cy-expand-collapse-collapsed-node').length;
    });

  // 큐 캔버스의 불투명 픽셀 수 — 큐가 그려져 있으면 0보다 크다.
  // 영역(rect, 화면 px)을 주면 그 안만 센다.
  const cuePixels = (page: Page, rect?: { x: number; y: number; size: number }) =>
    page.evaluate((area) => {
      const canvas = document.querySelector('canvas.expand-collapse-canvas') as HTMLCanvasElement | null;
      if (!canvas) return 0;
      const ctx = canvas.getContext('2d');
      if (!ctx) return 0;
      const scale = canvas.width / canvas.clientWidth; // 화면 px → 캔버스 픽셀
      const data = area
        ? ctx.getImageData(area.x * scale, area.y * scale, area.size * scale, area.size * scale).data
        : ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) opaque += 1;
      return opaque;
    }, rect);

  // 큐 아이콘을 실제 좌표로 누른다 — 플러그인이 노드 data 에 남긴 큐 시작 좌표(렌더 기준)와 크기를
  // 컨테이너 바운딩 박스에 더해 뷰포트 좌표로 바꾼다. 히트 영역은 큐 사각형 그 자체다.
  const clickCue = async (page: Page, id: string) => {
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

  test(
    '범례 6타입 + 스키마 탭 6노드가 렌더링된다',
    // 화면당 @wiring 1건 — 라우트 → 페이지 → API → 화면의 대표 정상 흐름(나머지 화면 시험은 ontology-*.test.tsx 가 맡는다)
    { tag: ['@wiring', '@smoke'] },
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

  // 회귀 가드(WD-373): 390 폭에서 「이름 검색」 칸이 온톨로지 선택 상자 옆에 붙어 90px(글자 영역 18px)로 줄어,
  // 입력한 검색어가 한두 글자만 보였다. 이제 최소 폭을 넘지 않으면 다음 줄로 내려가 넓게 보인다.
  test('모바일 폭(390)에서 「이름 검색」 칸이 줄지 않고 검색어가 보인다 (WD-373) @layout', async ({ authenticatedPage: page }) => {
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

  test('노드 클릭(tap) 시 상세 드로어에 이름과 인접 관계가 표시된다 @layout', async ({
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
    await tapNode(page, building.key);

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

  test('인스펙터 관계 클릭 시 인접 노드로 이동한다(내비게이션) @input', async ({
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
    await tapNode(page, building.key);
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

  test('인스펙터 관계에서 타입 필터로 숨은 노드로 이동하면 캔버스의 이전 선택이 풀린다 (WD-1397) @input', async ({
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
    // 프로그래매틱 tap 은 캔버스 선택을 만들지 않으므로 select() 도 함께 하는 clickNode 를 쓴다.
    await clickNode(page, building.key);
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

  test('같은 노드로 되돌아오면 캔버스 선택도 다시 그 노드가 된다 (WD-1398 1) @input', async ({ authenticatedPage: page }) => {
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

  test('숨겼던 타입이 다시 보이면 서랍이 가리키던 노드가 캔버스에 선택된다 (WD-1398 2) @input', async ({ authenticatedPage: page }) => {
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
    // 참조는 방금 그린 id=2 그래프와 다르다. 그래서 돌아오는 이동도 좌표 캐시를 비우고 다시 배치한다.
    // 서랍은 WD-1678 에 따라 온톨로지 전환 때 선택이 풀려 닫힌다 — 아래 왕복 확인 뒤 다시 연다.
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

    // 왕복 뒤 서랍은 닫혀 있다(WD-1678 — 전환 때 선택 해제). 같은 온톨로지로 돌아와도 선택은 풀린 채다.
    await expect(drawer).toHaveCount(0);
    await clickNode(page, building.key);
    await expect(drawer.getByRole('heading')).toContainText('Building');

    // 서랍 관계로 숨은 노드로 이동 — 아직은 안 그려져 있고(중앙 이동 대기가 남는 시점) 선택도 없다.
    await expect(drawer.getByRole('button', { name: '스프링클러설비' })).toBeVisible();
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading')).toContainText('Equipment');
    expect(await isNodeHidden(page, equipment.key)).toBe(true);
    await expect.poll(() => selectedNodeIds(page)).toEqual([]);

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
    await switchTab(page, '지식 모델', /\/knowledge-graph\/model(\?.*)?$/);
    await switchTab(page, '그래프 탐색', /\/knowledge-graph\/explore(\?.*)?$/);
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
    // (WD-1453 지적 2) 이 evaluate 안에서만 쓰는 최소 타입 — layoutstart 리스너 부착과 대상 고정에
    // 필요한 메서드(one·boundingBox·getElementById의 empty/position/lock)만 표시한다.
    type LayoutStartCy = {
      one: (evt: 'layoutstart', fn: () => void) => void;
      elements: () => {
        not: (s: string) => { boundingBox: (o?: Record<string, boolean>) => { x1: number; y1: number; w: number; h: number } };
      };
      getElementById: (k: string) => {
        empty: () => boolean;
        position: (p: { x: number; y: number }) => void;
        lock: () => void;
      };
    };
    // (WD-1453 지적 2) 대상 시작 좌표를 고정한다 — 좌표 캐시가 비어 흩뿌림(Math.random)에서 시작하면
    // 대상이 우연히 그래프 중심 50px 안에 놓여, 제품 동작이 맞아도 graphCenter 단언이 깨진다.
    // layoutstart 에서 대상을 중심에서 멀리 두고 잠그면(제품은 layoutstop 에 전부 풀고 캐시에 담는다)
    // fit 은 대상을 중앙에 올 수 없고, 중앙 이동이 살아 있을 때만 두 단언이 모두 통과한다.
    await page.evaluate((key) => {
      const w = window as unknown as { __ontologyCy?: LayoutStartCy; __wd1453LayoutStart?: boolean };
      const cy = w.__ontologyCy;
      // __ontologyCy 가 없으면 대상 고정이 조용히 빠진다 — 단언 없이 통과해 원인 모를 실패로 흘러,
      // 대신 여기서 곧바로 실패해 노출한다(E2E 빌드에서만 노출되는 전역이라 없으면 환경 문제다).
      if (!cy) throw new Error('__ontologyCy 가 없어 layoutstart 리스너를 걸 수 없다');
      // (WD-1453 리뷰 후속 2) 표식을 리스너를 걸기 전에 지운다 — E2E_REUSE_APP=1·같은 워커 재시도에서는
      // window 가 그대로라 옛 true 가 남아, 아래 폴링이 리스너가 불리기도 전에 통과해 고정이 조용히 빠진다.
      w.__wd1453LayoutStart = false;
      // 한 번만 — 고정·잠금은 레이아웃 한 번(전체 재배치)에만 필요하고, 리스너를 떼지 않으면 다음 배치에서
      // 잠긴 노드가 다시 흩뿌림 좌표로 밀려 단언이 흔들린다.
      cy.one('layoutstart', () => {
        w.__wd1453LayoutStart = true; // 리스너가 실제로 불렸는지 표식 — 안 떠도 조용히 남지 않게(아래 폴링)
        const bb = cy.elements().not('.filtered-out').boundingBox({ includeLabels: false });
        const node = cy.getElementById(key);
        if (node.empty()) return;
        node.position({ x: bb.x1 + bb.w / 2 + 2000, y: bb.y1 + bb.h / 2 + 1200 });
        node.lock();
      });
    }, equipment.key);
    await search.fill('');
    await expectNodeCount(page, graph.nodes.length);
    // layoutstart 가 뜨지 않으면 고정이 빠지고 두 단언이 무작위 흩뿌림에 다시 기댄다 — 여기서 먼저 잡는다.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __wd1453LayoutStart?: boolean }).__wd1453LayoutStart === true), {
        timeout: 5000,
      })
      .toBe(true);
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

  test('서랍을 닫으면 캔버스 선택도 풀린다 (WD-1398 3) @input', async ({ authenticatedPage: page }) => {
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

  // (WD-1453 지적 1) 서랍이 가리킬 수 없는 선택의 예외는 요약·묶기 그룹 노드(isGroup)뿐이다 —
  // 평탄 모드에서 서랍이 닫힌 채(또는 서랍 노드가 필터로 숨은 채) 간선을 탭하면 선택이 풀려야 한다.
  // 판정 태그: 탭은 page.evaluate 로 cytoscape 탭 경로를 부르는 대용이라 실제 포인터 입력이 없고( @input 아님 ),
  // 재지 못하는 것은 캔버스 선택 상태다 — 묶기 선택 동기화 형제 테스트(요약 노드·접힌 자식)와 같이 @layout.
  test('평탄 모드에서 서랍이 닫힌 채(또는 서랍 노드가 숨은 채) 간선을 탭하면 선택이 남지 않는다 (WD-1453 지적 1)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // ① 서랍 닫힘 — 서랍을 연 뒤 닫아 selectedKey 없는 상태를 만든다.
    await clickNode(page, building.key);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toContainText(building.name);
    await drawer.getByRole('button', { name: '닫기' }).click();
    await expect(drawer).toHaveCount(0);

    await clickEdge(page, 0);
    expect(await selectedElementIds(page), '서랍이 닫힌 채 간선 선택이 남았다').toEqual([]);

    // ② 서랍 노드가 필터로 숨은 채 — 서랍은 building 을 가리키고 캔버스에서는 숨어 있다.
    await clickNode(page, building.key);
    await expect(drawer).toContainText(building.name);
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Building/ }).click();
    // (WD-1453 리뷰 지적 2) 필터 반영은 useDeferredValue 로 한 프레임 밀린다 — 한 번만 읽으면 아직 안
    // 가려진 순간을 잡아 거짓 실패할 수 있어, 숨김이 반영될 때까지 기다린 뒤 간선을 탭한다.
    await expect.poll(async () => isNodeHidden(page, building.key), { timeout: 5000 }).toBe(true);
    // 간선 0(incident1→building)은 building 과 함께 숨으므로, 사용자가 볼 수 있는 간선 1(incident1→cause)을 탭한다.
    await clickEdge(page, 1);
    expect(await selectedElementIds(page), '서랍 노드가 숨은 채 간선 선택이 남았다').toEqual([]);
  });

  test('인스펙터 좌측 핸들 드래그로 폭을 조절한다 @input', async ({ authenticatedPage: page }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    await tapNode(page, building.key);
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

  test('노드 hover 시 이웃 아닌 요소가 흐려진다(스포트라이트) @input', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    const building = graph.nodes.find((n) => n.type === 'Building')!;
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);

    // canvas라 좌표 hover 대신 cy에서 mouseover를 프로그래매틱 발생.
    await waitForInstanceElement(page, building.key);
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

  test('타입 묶기 토글 시 타입별 compound 번들로 접힌다 @input', async ({ authenticatedPage: page }) => {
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
    // (WD-1698) 배치가 워커에서 끝난 뒤에야 접히므로 부모가 먼저 생긴다 — 접힌 메타노드가 다 생길 때까지 기다린다.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __ontologyCy: IsGroupCy }).__ontologyCy.nodes('.cy-expand-collapse-collapsed-node')
              .length,
        ),
      )
      .toBe(typeCount);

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
  test('묶기 모드에서 부모를 선택하면 확장 큐가 유지된다 (WD-1398 큐) @input', async ({ authenticatedPage: page }) => {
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
    // (WD-1698) 묶기 마감은 그룹(타입)을 프레임마다 하나씩 접고 메타노드를 마지막에 한꺼번에 드러낸다 — 첫 메타노드가 생긴 뒤에도
    // 「배치 중…」이 내려갈 때까지는 숨어 있으므로, 다 접고 드러난 뒤에 클릭할 부모를 찾는다.
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 30_000 });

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
        return cuePixels(page);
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
      await expect.poll(() => collapsedCount(page)).toBe(6);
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
      // (WD-1686) 평탄 배치 결과가 워커에서 오기 전의 좌표로 탭하지 않도록 배치가 끝난 뒤에 시작한다.
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __ontologyCy: { nodes(): { length: number } } }).__ontologyCy.nodes().length))
        .toBe(graph.nodes.length);
      await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
      const drawer = page.getByTestId('node-detail-drawer');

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
        await expect.poll(() => cuePixels(page), { timeout: 5000 }).toBeGreaterThan(0);
      };

      // 번들을 캔버스 가운데, 배율 1 로 두고 누른다 (WD-1849).
      // 배치가 무작위라 번들이 가장자리에 놓이면, 펼친 상자의 왼쪽 위 모서리에 붙는 접기 큐가 캔버스 밖에 그려져 픽셀이 0 이다.
      // 옮기기 전에 화면이 멈추기를 기다린다 — 서랍을 닫으면 캔버스 크기가 바뀌어 150ms 뒤 화면을 다시 맞추므로,
      // 그 전에 읽은 좌표를 누르면 빗나간다.
      const tapBundleAtCenter = async (id: string) => {
        await page.evaluate(async (k) => {
          const cy = (window as unknown as {
            __ontologyCy: {
              width(): number;
              height(): number;
              zoom(level?: number): number;
              pan(): { x: number; y: number };
              getElementById(id: string): unknown;
              center(el: unknown): void;
            };
          }).__ontologyCy;
          const view = () => JSON.stringify([cy.width(), cy.height(), cy.zoom(), cy.pan()]);
          // 50ms 간격으로 8번 잇달아 그대로면 멈춘 것으로 본다 — 다시 맞춤(150ms)과 큐 캔버스 크기 조정(250ms)보다 길다.
          // 지난 시간이 아니라 횟수로 센다. 부하로 화면이 한참 멎으면 한 번만 보고도 시간이 다 지나 버린다.
          let last = view();
          for (let same = 0; same < 8; ) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            const now = view();
            same = now === last ? same + 1 : 0;
            last = now;
          }
          cy.zoom(1);
          cy.center(cy.getElementById(k));
        }, id);
        await tapNodeAt(page, id);
      };

      // ① 서랍 열기 — 다른 번들(Equipment) 안의 실노드를 눌러 연다. 평탄 모드에서만 보인다.
      const b = graph.nodes.find((n) => n.name === '스프링클러설비')!;
      await tapNodeAt(page, b.key);
      await expect(drawer).toContainText(b.name);

      // ② 묶기 → 여섯 번들이 전부 접힌다. 서랍은 b 를 가리킨 채로 남는다(선택과 무관한 상태).
      await page.getByRole('button', { name: '타입 묶기' }).click();
      await expect.poll(() => collapsedCount(page)).toBe(6);
      await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

      // ③ Building 번들만 큐 조건(선택 1개 + 접힘)으로 고른다 — 서랍은 b 그대로 유지된다(큐 대상
      //    조기 반환 덕에 재동기화가 선택을 되돌리지 않는다).
      await tapBundleAtCenter('grp:Building');
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Building']);
      await expect(drawer).toContainText(b.name);
      await ensureCue();

      // ④ 큐로 펼친다 — 조건 ②(서랍이 다른 번들 안 노드)의 결과를 단언한다. 실제 펼침 경로는 큐라
      //    번들 자신이 선택돼 있고(가드 1) 그 선택이 지켜져야 한다 — 리스너 가드가 하나도 없이 sync 가
      //    돌면 캔버스에 없는 서랍 노드(b)로 맞추며 선택이 비어 큐 조건이 깨진다. (가드 3의 비후손
      //    건너뛰기는 가드 1 뒤라 이 경로에서는 갈리지 않는다 — 위 헤더 주석의 도달성 참고.)
      await clickCue(page, 'grp:Building');
      await expect.poll(() => collapsedCount(page)).toBe(5);
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Building']);
      await expect(drawer).toContainText(b.name); // 서랍은 b 그대로
      await expect.poll(() => cuePixels(page), { timeout: 5000 }).toBeGreaterThan(0); // 접기 큐가 그려졌다

      // ⑤ 조건 ①(2차 반려 comment 28342) — 서랍(b)이 곧 큐로 펼칠 Equipment 번들 안 노드다. sync 가
      //    돌면 선택이 번들에서 b 로 옮겨가 큐 조건(선택 1개 + 부모/접힘)이 깨지고 접기 큐가 사라진다.
      //    큐로 펼치면 펼친 번들 자신이 선택돼 있으므로(위 ③) 그 선택으로 동기화를 건너뛰어야 한다.
      await tapBundleAtCenter('grp:Equipment'); // 메타노드 탭 — 서랍은 b 그대로 유지된다
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Equipment']);
      await expect(drawer).toContainText(b.name);
      await ensureCue();
      await clickCue(page, 'grp:Equipment');
      await expect.poll(() => collapsedCount(page)).toBe(4);
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Equipment']); // sync 면 [b] 로 바뀐다
      await expect(drawer).toContainText(b.name); // 서랍은 b 그대로
      await expect.poll(() => cuePixels(page), { timeout: 5000 }).toBeGreaterThan(0);

      // ⑥ 서랍을 닫아 "서랍 닫힘" 조건(가드 2)을 만든 뒤, 아직 접힌 Incident 번들에서 같은 경로를
      //    다시 재현한다 — 큐로 펼치는 경로는 가드 1 에서 먼저 건너가므로(헤더 주석의 도달성) 이 조건도
      //    오늘날은 방어성이다. 가드가 전부 없으면 !key 분기가 선택을 통째로 비워 단언이 깨진다.
      await drawer.getByRole('button', { name: '닫기' }).click();
      await expect(drawer).toHaveCount(0); // 커밋·효과가 끝나고 나서 선택해야 한다
      await tapBundleAtCenter('grp:Incident');
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Incident']);
      await expect(drawer).toHaveCount(0); // 메타노드 탭이라 서랍은 닫힌 채
      await ensureCue();
      await clickCue(page, 'grp:Incident');
      await expect.poll(() => collapsedCount(page)).toBe(3);
      await expect.poll(() => selectedNodeIds(page)).toEqual(['grp:Incident']);
      await expect(drawer).toHaveCount(0); // 서랍 없이도 선택이 남아야 한다 — sync 하면 빈 선택이 된다
      await expect.poll(() => cuePixels(page), { timeout: 5000 }).toBeGreaterThan(0);
    },
  );

  // (WD-1896) 접기 큐는 펼친 상자의 왼쪽 위 모서리에 캔버스로 그려진다 — 가장자리 번들을 펼치면 모서리가 화면 밖으로 나가거나
  // 왼쪽 아래 확대·축소 버튼에 가려 접을 수 없었다. 화면을 직접 옮기지 않고도 큐가 보이고 눌리는지 실제 좌표로 확인한다.
  // 판정 태그: 큐의 캔버스 좌표·다른 요소의 가림·실제 포인터 히트테스트는 happy-dom 이 재지 못한다(@input).
  test(
    '가장자리 번들을 큐로 펼쳐도 접기 버튼이 보이고 눌러 접힌다 (WD-1896)',
    { tag: ['@input'] },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      // 번들이 작으면 가장자리에서도 큐가 벗어나지 않는다 — 타입마다 노드가 넉넉한 그래프를 쓴다.
      const graph = createLargeOntologyGraph(0.02);
      await setupOntologyMocks(page);
      await mockOntologyGraph(page, graph);
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
      await page.getByRole('tab', { name: '그래프 탐색' }).click();
      await expectNodeCount(page, graph.nodes.length);
      await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 30_000 });
      await page.getByRole('button', { name: '타입 묶기' }).click();
      await expect.poll(() => collapsedCount(page), { timeout: 30_000 }).toBe(6);
      await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 30_000 });

      const id = 'grp:Incident';
      type Point = { x: number; y: number };
      type EdgeCy = {
        $(s: string): { unselect(): void };
        getElementById(id: string): {
          position(): Point;
          data(k: string): number;
          select(): void;
          renderedBoundingBox(o: object): { x2: number };
          boundingBox(): { x1: number; y1: number; w: number; h: number };
          children(): { forEach(f: (n: { position(p?: Point): Point }) => void): void };
        };
        expandCollapse(get: 'get'): { expand(n: unknown): void };
        viewport(o: { zoom: number; pan: { x: number; y: number } }): void;
        container(): HTMLElement;
        width(): number;
        height(): number;
        pan(p?: Point): Point;
        stop(): void;
        animated(): boolean;
      };
      // 이동(300ms)이 멈추고 큐가 지금 자리에 다시 그려졌는가 — 큐 가운데가 캔버스 안이고, 다른 요소에 가리지 않으며,
      // 그 자리에 큐 픽셀이 있어야 참이다. 플러그인은 pan 때 큐를 지우고 100ms 뒤 다시 그리므로 낡은 좌표는 빈 픽셀이다.
      const cueUsable = async () => {
        const rect = await page.evaluate((k) => {
          const cy = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy;
          if (cy.animated()) return null;
          const node = cy.getElementById(k);
          const size = node.data('expandcollapseRenderedCueSize');
          const x = node.data('expandcollapseRenderedStartX');
          const y = node.data('expandcollapseRenderedStartY');
          if (!(x >= 0 && y >= 0 && x + size <= cy.width() && y + size <= cy.height())) return null;
          const box = cy.container().getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + x + size / 2, box.top + y + size / 2);
          return cy.container().contains(hit) ? { x, y, size } : null;
        }, id);
        if (!rect) return false;
        // 가운데는 흰 가로줄이라 원의 검은 부분까지 덮도록 사각형 전체에서 불투명 픽셀을 센다(캔버스 배율 1).
        return (await cuePixels(page, rect)) > (rect.size * rect.size) / 2;
      };
      // 접힌 번들의 가운데를 화면 (x, y) 에 배율 1 로 두고 실제 클릭으로 고른 뒤, 큐를 눌러 펼친다. 펼치기 직전의 pan 을 돌려준다.
      // 음수 좌표는 오른쪽·아래 끝에서 잰다. 큐를 누르기 전에는 큐가 보이도록 번들을 가장자리에 붙이지 않는다(접힌 상자는 작다).
      const expandAt = async (at: { x: number; y: number }) => {
        const point = await page.evaluate(
          ({ k, x, y }) => {
            const cy = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy;
            cy.$(':selected').unselect();
            const target = { x: x < 0 ? cy.width() + x : x, y: y < 0 ? cy.height() + y : y };
            const pos = cy.getElementById(k).position();
            cy.viewport({ zoom: 1, pan: { x: target.x - pos.x, y: target.y - pos.y } });
            const box = cy.container().getBoundingClientRect();
            return { x: box.left + target.x, y: box.top + target.y };
          },
          { k: id, ...at },
        );
        await page.mouse.click(point.x, point.y);
        await expect.poll(cueUsable, { message: '접힌 번들의 펼치기 큐' }).toBe(true);
        const pan = await panOf();
        await clickCue(page, id);
        await expect.poll(() => collapsedCount(page)).toBe(5);
        return pan;
      };
      const panOf = () =>
        page.evaluate(() => ({ ...(window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy.pan() }));
      const collapse = async (where: string) => {
        await expect.poll(cueUsable, { message: `${where} 번들을 펼친 뒤 접기 버튼` }).toBe(true);
        await clickCue(page, id);
        await expect.poll(() => collapsedCount(page), { message: `${where} 번들 접기` }).toBe(6);
        // 접은 번들 쪽으로 화면이 옮겨질 수 있다 — 그 이동이 끝나고 펼치기 버튼이 보일 때까지 기다린다(리뷰 후속).
        await expect.poll(cueUsable, { message: `${where} 번들을 접은 뒤 펼치기 버튼` }).toBe(true);
      };

      // 플러그인이 남긴 큐 왼쪽 위(화면 px)
      const cueStartOf = () =>
        page.evaluate((k) => {
          const node = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy.getElementById(k);
          return { x: node.data('expandcollapseRenderedStartX'), y: node.data('expandcollapseRenderedStartY') };
        }, id);
      const { width, height } = await page.evaluate(() => {
        const cy = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy;
        return { width: cy.width(), height: cy.height() };
      });
      for (const [where, at] of [
        ['위', { x: width / 2, y: 30 }],
        ['왼쪽', { x: 30, y: height / 2 }],
        ['오른쪽', { x: -30, y: height / 2 }],
        ['아래', { x: width / 2, y: -30 }],
        ['왼쪽 아래', { x: 90, y: -30 }],
      ] as const) {
        await expandAt(at);
        // 벗어났던 축은 여백 12px 자리로 온다 — 위·왼쪽은 실제로 화면이 옮겨졌다는 증거다.
        if (where === '위' || where === '왼쪽') {
          await expect.poll(cueUsable, { message: `${where} 번들을 펼친 뒤 접기 버튼` }).toBe(true);
          const start = await cueStartOf();
          expect(Math.abs((where === '위' ? start.y : start.x) - 12)).toBeLessThanOrEqual(1);
        }
        await collapse(where);
      }

      // 접기 버튼이 이미 보이는 가운데 번들은 펼쳐도 화면이 움직이지 않는다.
      // 접힌 번들 자리에서 펼친 뒤의 큐까지의 거리(offset)도 여기서 재 둔다 — 배율 1 이라 화면 px 이 곧 모델 거리다.
      const bundleScreen = () =>
        page.evaluate((k) => {
          const cy = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy;
          const pos = cy.getElementById(k).position();
          return { x: pos.x + cy.pan().x, y: pos.y + cy.pan().y };
        }, id);
      const before = await expandAt({ x: width / 2, y: height / 2 });
      await expect.poll(cueUsable).toBe(true);
      expect(await panOf()).toEqual(before);
      const cueStart = await cueStartOf();
      await collapse('가운데');
      expect(await panOf(), '접은 번들이 보이면 화면이 그대로다').toEqual(before);
      const collapsed = await bundleScreen();
      const offset = { x: cueStart.x - collapsed.x, y: cueStart.y - collapsed.y };

      // (리뷰 후속) 접힌 번들이 오른쪽 끝에 바짝 붙어도 다 보이면 움직이지 않는다 — 접는 도중의 크기(펼친 상자의 안쪽 여백 포함)로
      // 재면 화면 밖으로 잘못 본다. 접힌 번들의 오른쪽 변이 캔버스 끝에서 4px 안쪽에 오도록 펼친 채 화면을 옮겨 둔다.
      const right = await page.evaluate((k) => {
        const cy = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy;
        return cy.getElementById(k).renderedBoundingBox({ includeLabels: false, includeOverlays: false }).x2;
      }, id);
      await expandAt({ x: width / 2, y: height / 2 });
      const nearEdge = await page.evaluate((dx) => {
        const cy = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy;
        cy.stop();
        const { x, y } = cy.pan();
        cy.pan({ x: x + dx, y });
        return { ...cy.pan() };
      }, width - 4 - right);
      await collapse('오른쪽 끝에 붙은');
      expect(await panOf(), '끝에 붙어도 다 보이면 화면이 그대로다').toEqual(nearEdge);

      // 큐가 캔버스 안이지만 확대·축소 버튼 아래에 놓이는 경우 — 그 자리면 접힌 번들 자신은 화면 밖이라 클릭으로 펼칠 수 없어,
      // 큐로 펼칠 때와 같은 조건(번들이 선택된 채)으로 플러그인 API 를 부른다.
      const placed = await page.evaluate(
        ({ k, dx, dy }) => {
          const cy = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy;
          cy.$(':selected').unselect();
          const node = cy.getElementById(k);
          const pos = node.position();
          cy.viewport({ zoom: 1, pan: { x: 20 - dx - pos.x, y: cy.height() - 60 - dy - pos.y } });
          const pan = { ...cy.pan() };
          node.select();
          cy.expandCollapse('get').expand(node);
          return pan;
        },
        { k: id, dx: offset.x, dy: offset.y },
      );
      await expect.poll(cueUsable, { message: '확대·축소 버튼 아래 번들을 펼친 뒤 접기 버튼' }).toBe(true);
      expect(await panOf(), '버튼 묶음을 비켜 화면이 옮겨졌다').not.toEqual(placed);
      await collapse('확대·축소 버튼 아래');

      // (리뷰 후속) 펼친 상자가 캔버스의 두 배보다 크면 접기 버튼(왼쪽 위)이 보여도 접힌 번들(상자 가운데)은 화면 밖이다 —
      // 접은 뒤 번들의 펼치기 버튼이 보이고 다시 눌러 펼쳐지는지 본다. 노드 수를 늘리는 대신 펼친 자식을 벌려 상자를 키운다.
      await expandAt({ x: width / 2, y: height / 2 });
      await page.evaluate((k) => {
        const cy = (window as unknown as { __ontologyCy: EdgeCy }).__ontologyCy;
        const node = cy.getElementById(k);
        const { w, h } = node.boundingBox();
        const center = { ...node.position() };
        const scale = { x: (cy.width() * 2.5) / w, y: (cy.height() * 2.5) / h };
        node.children().forEach((n) => {
          const p = n.position();
          n.position({ x: center.x + (p.x - center.x) * scale.x, y: center.y + (p.y - center.y) * scale.y });
        });
        // 펼친 직후처럼 상자의 왼쪽 위(접기 버튼)가 화면 안에 오게 둔다
        const box = node.boundingBox();
        cy.pan({ x: 40 - box.x1, y: 40 - box.y1 });
      }, id);
      const spread = await panOf();
      await collapse('큰 상자');
      expect(await panOf(), '접힌 번들 쪽으로 화면이 옮겨졌다').not.toEqual(spread);
      await clickCue(page, id);
      await expect.poll(() => collapsedCount(page), { message: '큰 상자를 접은 뒤 다시 펼치기' }).toBe(5);
    },
  );

  // 묶기 모드의 레이아웃이 compound를 인지하지 못하면 타입 덩어리들이 한 점에 포개져, 접어도
  // "어느 덩어리가 어느 타입인지" 구분할 수 없게 된다(평탄 모드용 euler로 묶기까지 처리했을 때
  // 실제로 발생: 메타노드 최소 중심간 거리 47px, 타입 박스 21쌍이 전부 절반 이상 겹침).
  // 위 토글 테스트는 "개수"만 세므로 이 증상을 통과시켜 버린다 — 여기서는 "간격"을 단언한다.
  test('타입 묶기 시 접힌 메타노드들이 서로 겹치지 않고 분리된다 @layout', async ({ authenticatedPage: page }) => {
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
    // (WD-1698) 배치가 워커에서 끝난 뒤에야 접히므로, 접힌 메타노드가 모두 생길 때까지 기다린다(부모는 배치 전에도 있다).
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __ontologyCy: MetaCy }).__ontologyCy.nodes('.cy-expand-collapse-collapsed-node')
              .length,
        ),
      )
      .toBe(typeCount);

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
  test('노드를 드래그로 옮긴 뒤 검색/타입 필터를 조작해도 위치가 유지된다(#496) @input', async ({
    authenticatedPage: page,
  }) => {
    const graph = createOntologyGraph();
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('tab', { name: '그래프 탐색' }));
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expectNodeCount(page, graph.nodes.length);
    // (WD-1686) 평탄 배치는 워커 결과를 나중에 적용하므로, 좌표를 직접 설정하기 전에 배치가 끝나(「배치 중…」 표시가 내려가) 있어야
    // 워커 결과가 드래그 좌표를 덮어쓰지 않는다. 실제 사용자는 배치 중 표시 막이 캔버스를 덮어 드래그할 수 없다.
    // 요소가 cy 에 올라온 뒤에는(표시는 그 전에 이미 떠 있다) 표시가 내려간 것이 곧 배치 끝이다.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __ontologyCy: { nodes(): { length: number } } }).__ontologyCy.nodes().length))
      .toBe(graph.nodes.length);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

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
  test('체인형 위상 그래프(30노드)가 기본 진입 시 하나의 대각선으로 붕괴하지 않는다(#508) @layout', async ({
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

  test('스키마 탭에서 Incident 타입 클릭 시 인스턴스 탭으로 드릴다운되어 Incident 노드만 표시된다 @input', async ({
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
    await waitForSchemaCanvas(page);
    await page.evaluate(() => {
      (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
        .nodes('[label = "Incident"]')
        .emit('tap');
    });

    // WD-1680: 읽기 모드 tap 은 곧바로 드릴다운하지 않고 읽기 전용 상세 패널을 연다 — 패널의 「그래프 탐색에서 보기」가 드릴다운한다.
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await expect(page.getByRole('tab', { name: '지식 모델' })).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('type-detail-panel').getByRole('button', { name: '그래프 탐색에서 보기' }).click();

    // 인스턴스 탭이 활성화되어야 한다
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toHaveAttribute('aria-selected', 'true');
    // Incident 타입 노드만 필터되어 표시되어야 한다 (모킹 그래프 기준 2개)
    await expectNodeCount(page, incidentCount);
  });

  // WD-28: 출처 데이터셋 중 볼 수 없는 것이 있으면 서버가 403 GRAPH_READ_RESTRICTED 를 준다. 오류가 아니라 권한 상태이므로
  // 빈 그래프·빨간 오류·재시도·토스트 대신 muted 자물쇠 안내를 보여 준다(실행 기록 가림과 같은 시각 언어).
  // E2E 로 남기는 이유(@platform): 안내 문구 자체는 ontology-explore.test.tsx 가 보지만, 「403 은 재시도하지 않는다」는
  // main.tsx 의 실제 QueryClient 설정(retry 판정)이라 retry:false 로 고정된 vitest 시험용 클라이언트로는 잴 수 없다.
  test('그래프 읽기가 제한된 온톨로지는 오류 대신 자물쇠 안내를 보여 준다 @platform', async ({ authenticatedPage: page }) => {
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
});

/**
 * 지식그래프 IA — 접근 제어 완화 검증 (증분 4)
 * - 페이지가 관리(admin) 하위 → 최상위 '지식그래프' 그룹으로 이동하며 AdminRoute 밖으로 나왔다.
 * - 여기서는 setupAdminAuth를 호출하지 않는다 → 기본 authenticatedPage는 USER 역할(비관리자)이다.
 *   따라서 이 블록은 "비관리자도 접근 가능"이라는 완화 자체를 검증한다.
 *   (백엔드도 V2에서 USER 역할에 dataset:read를 부여하므로 실제 프로덕션에서도 접근 가능 — 무변경.)
 */
test.describe('지식그래프 IA — 비관리자 접근/리다이렉트', () => {

  test('구 URL /admin/ontology는 비관리자도 /knowledge-graph/explore로 리다이렉트된다 @flow', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await page.goto('/admin/ontology');

    // 리다이렉트가 AdminRoute 밖에 있으므로 비관리자도 '/'로 튕기지 않고 지식그래프로 이동한다.
    await expect(page).toHaveURL(/\/knowledge-graph\/explore(\?.*)?$/);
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

  test('키보드만으로 노드를 선택해 상세 드로어를 열 수 있다(마우스 미사용) @input', async ({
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

  // 회귀 가드(WD-384): 모바일(390px)은 타입 필터 패널이 숨는데, 지식 모델에서 타입을 눌러 드릴다운하면 그 타입만 걸러진 채
  // 필터 표시도 해제 수단도 없어 「노드 1개」만 있는 그래프처럼 보였다. 필터 칩과 「전체 보기」로 풀 수 있어야 한다.
  test('모바일에서 드릴다운으로 걸린 타입 필터를 칩으로 알리고 「전체 보기」로 푼다 (WD-384) @layout', async ({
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
    // WD-1680: Enter 는 상세 패널을 열고, 드릴다운은 패널의 「그래프 탐색에서 보기」가 한다
    await page.getByTestId('type-detail-panel').getByRole('button', { name: '그래프 탐색에서 보기' }).click();
    await expect(page).toHaveURL(/\/knowledge-graph\/explore(\?.*)?$/);
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');

    // 걸린 필터가 칩으로 보이고, 「전체 보기」를 누르면 필터가 풀려 노드가 늘고 칩이 사라진다
    const chip = page.getByTestId('active-type-filter-chip');
    await expect(chip).toBeVisible();
    await expect(chip).toContainText('Building만 보는 중');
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

  // WD-1737: 패널을 연 채 다른 타입을 열면 닫을 때 돌아갈 자리도 마지막으로 연 항목으로 바뀐다.
  // 숨은(sr-only) 목록이 초점을 다시 받아 펼쳐지는지는 실제 브라우저에서만 잴 수 있어 E2E(@input)로 지킨다.
  test('패널을 연 채 다른 타입을 연 뒤 닫으면 초점이 마지막으로 연 타입 항목으로 간다 (WD-1737) @input', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const schema = createOntologySchema();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    const list = page.getByTestId('schema-graph-type-list');
    const items = list.locator('[data-graph-item]');
    const panel = page.getByTestId('type-detail-panel');
    const title = panel.getByRole('heading', { level: 2 });
    // 목록 항목에 초점을 두고 Enter 로 그 타입의 패널을 연다.
    const openByKeyboard = async (index: number) => {
      await items.nth(index).focus();
      await page.keyboard.press('Enter');
      // 제목이 실제로 바뀐 것을 먼저 확인해야 뒤의 초점 단언이 옛 패널을 보고 통과하지 않는다.
      await expect(title).toHaveText(schema.entities[index].type);
      await expect(title).toBeFocused();
    };

    await openByKeyboard(0);
    await openByKeyboard(1);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(items.nth(1)).toBeFocused();
    await expect(items.nth(1)).toBeVisible();
    // sr-only(1px)도 toBeVisible 은 통과하므로, 목록이 실제로 펼쳐졌는지는 폭으로 잰다.
    await expect.poll(async () => (await list.boundingBox())?.width ?? 0).toBeGreaterThan(200);

    // X 버튼으로 닫아도 같다.
    await openByKeyboard(0);
    await openByKeyboard(1);
    await panel.getByRole('button', { name: '상세 패널 닫기' }).focus();
    await page.keyboard.press('Enter');
    await expect(panel).toHaveCount(0);
    await expect(items.nth(1)).toBeFocused();
  });

  // WD-1738: Esc 는 초점이 패널 밖에 있어도 패널을 닫는다. 이때 연 자리로 초점을 옮기면 사용자가 지금 있는 자리를
  // 빼앗는다. 실제 키 입력과 실제 초점 이동을 함께 보려고 E2E(@input)로 지킨다.
  test('패널 밖 버튼에 초점을 둔 채 Esc 를 누르면 패널만 닫히고 초점은 그 버튼에 남는다 (WD-1738) @input', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const schema = createOntologySchema();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    const items = page.getByTestId('schema-graph-type-list').locator('[data-graph-item]');
    const panel = page.getByTestId('type-detail-panel');
    await items.first().focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();

    // 패널 밖 도구 모음의 버튼으로 옮긴 뒤 Esc — 복귀 자리(첫 목록 항목)가 아니라 이 버튼에 남아야 한다.
    const outside = page.getByRole('button', { name: '수정 모드' });
    await outside.focus();
    await expect(outside).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(outside).toBeFocused();
  });

  // WD-1738: 캔버스로 열면 돌아갈 요소가 없다. 같은 타입을 목록에서 다시 열면 그 항목이 새 복귀 자리가 되고
  // 초점도 제목으로 다시 간다. 숨은(sr-only) 목록의 초점 복귀는 실제 브라우저에서만 잴 수 있다.
  test('캔버스로 연 타입을 목록에서 다시 연 뒤 닫으면 초점이 그 목록 항목으로 간다 (WD-1738) @input', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const schema = createOntologySchema();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    const item = page.getByTestId('schema-graph-type-list').locator('[data-graph-item]').first();
    const panel = page.getByTestId('type-detail-panel');
    const title = panel.getByRole('heading', { level: 2 });

    // 첫 목록 항목과 같은 타입의 캔버스 노드를 tap — canvas 라 좌표 클릭 대신 cy 에서 tap 을 발생시킨다.
    await waitForSchemaCanvas(page);
    await page.evaluate((label) => {
      (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
        .nodes(`[label = "${label}"]`)
        .emit('tap');
    }, schema.entities[0].type);
    await expect(title).toHaveText(schema.entities[0].type);
    await expect(title).toBeFocused();

    // 같은 타입을 목록에서 다시 연다 — 제목이 그대로라, 다시 열렸다는 것은 초점이 제목으로 돌아오는 것으로 확인한다.
    await item.focus();
    await expect(item).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(title).toBeFocused();

    await panel.getByRole('button', { name: '상세 패널 닫기' }).focus();
    await page.keyboard.press('Enter');
    await expect(panel).toHaveCount(0);
    await expect(item).toBeFocused();
  });

  // WD-1743: 캔버스 노드는 DOM 요소가 아니라 돌아갈 자리가 없다. 캔버스를 누르는 순간 앞서 있던 초점이 풀리는 것은
  // cytoscape 의 실제 포인터 처리라 E2E(@input)로 지킨다 — 풀리지 않으면 앞 항목이 연 자리로 잘못 기억된다.
  test('캔버스에서 타입을 눌러 연 뒤 닫으면 초점이 「지식 모델」 탭으로 간다 (WD-1743) @input', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await waitForSchemaCanvas(page);
    // 다른 곳에 초점을 둔 채 캔버스를 누른다.
    const item = page.getByTestId('schema-graph-type-list').locator('[data-graph-item]').last();
    await item.focus();
    await expect(item).toBeFocused();

    const node = await evalCy<{ x: number; y: number; label: string }>(page, (cy) => {
      const n = cy.nodes()[0];
      const box = cy.container().getBoundingClientRect();
      const r = n.renderedPosition();
      return { x: box.left + r.x, y: box.top + r.y, label: n.data('label') };
    });
    await page.mouse.click(node.x, node.y);

    const panel = page.getByTestId('type-detail-panel');
    await expect(panel.getByRole('heading', { level: 2, name: node.label })).toBeFocused();
    await panel.getByRole('button', { name: '상세 패널 닫기' }).focus();
    await page.keyboard.press('Enter');
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /지식 모델/ })).toBeFocused();
  });

  // WD-1762: 다른 세션이 보던 타입을 지우면 패널이 저절로 사라진다. 초점을 쥔 요소가 DOM 에서 빠질 때 초점이 body 로 떨어지는
  // 것은 브라우저 동작이라 E2E(@input)로 지킨다. 온톨로지 삭제·패널 밖 초점은 ontology-read-type-panel.test.tsx 가 맡는다.
  test('패널 안에 초점이 있을 때 보던 타입이 삭제되면 초점이 「지식 모델」 탭으로 간다 (WD-1762) @input', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    let schema = createOntologySchema();
    await page.route(
      (url) => url.pathname === '/api/v1/ontology/1',
      (route) => route.fulfill({ json: schema }),
    );
    // 60초 폴링을 기다리지 않고 넘기기 위해 goto 전에 시계를 가로챈다.
    await page.clock.install();
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', String(schema.entities.length));

    await page.getByTestId('schema-graph-type-list').locator('[data-graph-item]').first().focus();
    await page.keyboard.press('Enter');
    const panel = page.getByTestId('type-detail-panel');
    await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();

    const removed = schema.entities[0].type;
    schema = {
      ...schema,
      schemaVersion: schema.schemaVersion + 1,
      entities: schema.entities.filter((e) => e.type !== removed),
      relations: schema.relations.filter((r) => r.subject !== removed && r.object !== removed),
    };
    await page.clock.fastForward(60_000);
    await expect(graph).toHaveAttribute('data-node-count', String(schema.entities.length));
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /지식 모델/ })).toBeFocused();
  });

  // WD-1785: 다른 세션의 삭제로 초점 항목의 노드가 빠지면 초점이 body 로 떨어지는 것은 브라우저 동작이라 E2E(@input)로 지킨다.
  test('초점이 있던 타입 목록 항목·필터 칩의 타입이 삭제되면 이웃 항목으로 초점이 간다 (WD-1785) @input', async ({
    authenticatedPage: page,
  }) => {
    await setupOntologyMocks(page);
    let schema = createOntologySchema();
    await page.route(
      (url) => url.pathname === '/api/v1/ontology/1',
      (route) => route.fulfill({ json: schema }),
    );
    // 60초 폴링을 기다리지 않고 넘기기 위해 goto 전에 시계를 가로챈다.
    await page.clock.install();
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', String(schema.entities.length));

    // 다른 세션의 타입 삭제를 흉내 내고 다음 폴링까지 넘긴다.
    const removeType = async (removed: string) => {
      schema = {
        ...schema,
        schemaVersion: schema.schemaVersion + 1,
        entities: schema.entities.filter((e) => e.type !== removed),
        relations: schema.relations.filter((r) => r.subject !== removed && r.object !== removed),
      };
      await page.clock.fastForward(60_000);
      await expect(graph).toHaveAttribute('data-node-count', String(schema.entities.length));
    };

    // 타입 목록 — 둘째 항목(Building)이 사라지면 같은 순번의 Cause 로 간다.
    const listItem = (type: string) =>
      page.getByTestId('schema-graph-type-list').getByRole('button', { name: new RegExp(`^${type} `) });
    await listItem('Building').focus();
    await removeType('Building');
    await expect(listItem('Building')).toHaveCount(0);
    await expect(listItem('Cause')).toBeFocused();

    // 필터 칩 — Cause 칩이 사라지면 같은 순번의 Equipment 칩으로 간다.
    const chip = (type: string) =>
      page.getByTestId('type-filter-list').getByRole('button', { name: new RegExp(`^${type}`) });
    await chip('Cause').focus();
    await removeType('Cause');
    await expect(chip('Cause')).toHaveCount(0);
    await expect(chip('Equipment')).toBeFocused();
  });

  // WD-1680: 좁은 폭(390px)에서는 읽기 상세 패널이 옆이 아니라 아래 시트(높이 65%)로 뜨고 X 로 닫힌다.
  // 컨테이너 쿼리 기하라 happy-dom 으로는 재지 못해 @layout 으로 남긴다.
  test('모바일에서 타입을 누르면 읽기 상세 패널이 아래 시트로 뜨고 X 로 닫힌다 (WD-1680) @layout', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const schema = createOntologySchema();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    const list = page.getByTestId('schema-graph-type-list');
    await list.locator('[data-graph-item]').first().focus();
    await page.keyboard.press('Enter');

    const panel = page.getByTestId('type-detail-panel');
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box).not.toBeNull();
    // 아래에 붙는다 — 패널 아래변이 뷰포트 하단 근처, 폭은 좌우 여백을 뺀 거의 전체, 위로는 본문의 65% 안팎만 차지한다.
    expect(box!.y + box!.height).toBeGreaterThan(844 - 40);
    expect(box!.width).toBeGreaterThan(390 * 0.8);
    expect(box!.width).toBeLessThanOrEqual(390);
    expect(box!.height).toBeGreaterThan(844 * 0.3);
    expect(box!.height).toBeLessThan(844 * 0.75);

    await panel.getByRole('button', { name: '상세 패널 닫기' }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId('schema-graph')).toBeVisible();
  });

  // WD-1680 리뷰 I-2: 본문 640~855px(타입 필터 패널 펼침)에서도 패널이 잘리지 않아야 한다 — 시트 전환 기준이 캔버스 영역 폭이다.
  test('중간 폭(800px)에서도 읽기 상세 패널이 잘리지 않고 X 를 누를 수 있다 (WD-1680) @layout', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 800, height: 800 });
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const schema = createOntologySchema();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(schema.entities.length));

    await page.getByTestId('schema-graph-type-list').locator('[data-graph-item]').first().focus();
    await page.keyboard.press('Enter');

    const panel = page.getByTestId('type-detail-panel');
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    const host = await page.getByTestId('instance-graph-panel').boundingBox();
    expect(box).not.toBeNull();
    expect(host).not.toBeNull();
    // 패널이 캔버스 영역 안에 온전히 든다(오른쪽이 잘리지 않음) + 뷰포트 안이다
    expect(box!.x).toBeGreaterThanOrEqual(host!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(host!.x + host!.width + 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(800);
    await panel.getByRole('button', { name: '상세 패널 닫기' }).click({ timeout: 3000 });
    await expect(panel).toHaveCount(0);
  });

  // 회귀 가드(WD-1642): 모바일 필터 배너는 폭이 모자라면 한 덩어리로 말줄임돼, 타입 이름이 길면 꼬리의 「만 보는 중」이 먼저
  // 잘려 나가 무엇을 하는 배너인지 알 수 없었다. 이름만 말줄임되고 「만 보는 중」·「전체 보기」는 늘 칩 안에 보여야 한다.
  test('모바일에서 타입 이름이 길어도 필터 배너의 「만 보는 중」은 잘리지 않고 이름만 말줄임된다 (WD-1642) @layout', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupOntologyMocks(page);
    // 두 번째 타입(Building)의 이름을 칩 폭을 넘는 긴 이름으로 바꿔 다시 모킹한다 — 나중에 등록한 route 가 이긴다.
    const LONG = 'SprinklerSystemInspectionRecordForHighRiseResidentialBuilding';
    const rename = (t: string) => (t === 'Building' ? LONG : t);
    const base = createOntologySchema();
    const longSchema = createOntologySchema({
      entities: base.entities.map((e) => ({ ...e, type: rename(e.type) })),
      relations: base.relations.map((r) => ({ ...r, subject: rename(r.subject), object: rename(r.object) })),
    });
    await mockApi(page, 'GET', '/api/v1/ontology', longSchema);
    await mockApi(page, 'GET', '/api/v1/ontology/1', longSchema);
    const graph = createOntologyGraph();
    await mockOntologyGraph(page, { ...graph, nodes: graph.nodes.map((n) => ({ ...n, type: rename(n.type) })) });

    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(longSchema.entities.length));
    // WD-384 와 같은 경로 — 키보드 대체 목록으로 두 번째 타입을 드릴다운한다
    const list = page.getByTestId('schema-graph-type-list');
    await list.locator('[data-graph-item]').first().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.getByTestId('type-detail-panel').getByRole('button', { name: '그래프 탐색에서 보기' }).click();
    await expect(page).toHaveURL(/\/knowledge-graph\/explore(\?.*)?$/);

    const chip = page.getByTestId('active-type-filter-chip');
    await expect(chip).toBeVisible();

    // 「만 보는 중」·「전체 보기」의 박스가 칩 박스 안에 완전히 든다(오차 허용 없이 — 잘리면 칩 오른쪽 밖으로 나간다)
    const suffix = page.getByTestId('active-type-filter-suffix');
    await expect(suffix).toHaveText('만 보는 중');
    await expectWithin(suffix, chip);
    await expectWithin(chip.getByRole('button', { name: '전체 보기' }), chip);
    // 이름만 말줄임된다 — 내용이 칸보다 넓고(scrollWidth > clientWidth) 전체 이름은 title 로 남는다
    await expectLongValueTruncated(page.getByTestId('active-type-filter-label'), LONG);
  });

  // 데스크톱(sm 이상)은 왼쪽 패널에 눌린 칩이 보이므로 별도 칩을 두지 않는다.
  test('데스크톱에서는 드릴다운 뒤에도 필터 칩을 따로 띄우지 않는다 (WD-384) @layout', async ({ authenticatedPage: page }) => {
    await setupOntologyMocks(page);
    const list = page.getByTestId('schema-graph-type-list');
    // 준비 신호는 보이는 그래프 컨테이너(타입 수가 0 이 아닐 때)로 본다 — 대체 목록 항목은 포커스 전 sr-only(1px)라
    // toBeVisible 이 우연히 통과할 뿐이라 준비 신호로 쓰지 않는다(WD-903 리뷰).
    await gotoUntilReady(page, '/knowledge-graph/model', page.locator('[data-testid="schema-graph"]:not([data-node-count="0"])'));
    await list.locator('[data-graph-item]').first().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.getByTestId('type-detail-panel').getByRole('button', { name: '그래프 탐색에서 보기' }).click();
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '1');
    await expect(page.getByTestId('active-type-filter-chip')).toBeHidden();
  });

  test('접힌 타입 필터 패널은 inert로 포커스 순서에서 제거된다(보이지 않는 탭 스톱 없음) @input', async ({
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
  test('노드 상세 인스펙터 폭을 키보드(←/→/Home/End)로 조절할 수 있다 @layout', async ({
    authenticatedPage: page,
  }) => {
    // 도킹 폭은 캔버스 280px 을 남기는 만큼까지다(WD-1763) — 최대 폭 560 이 다 보이는 창에서 잰다.
    await page.setViewportSize({ width: 1600, height: 900 });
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
test.describe('지식그래프 노드 상세 — 좁은 화면 오버레이 (WD-372) @layout', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  // 그래프 탐색 화면을 주어진 폭으로 열고 노드 렌더까지 기다린다.
  async function openExplore(page: Page, viewport: { width: number; height: number }, graph = createOntologyGraph()) {
    await page.setViewportSize(viewport);
    await setupOntologyMocks(page);
    await mockOntologyGraph(page, graph);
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

  // WD-1763: 창 폭이 768px 이상이어도 캔버스 영역 폭은 600px 미만일 수 있다 — 도킹 320px 고정 패널이 잘려 나갔다.
  // 영역·패널의 기하를 한 번에 읽어, 배치가 바뀌는 중의 값과 뒤섞이지 않게 한다.
  const measure = async (page: Page) => {
    const area = (await page.getByTestId('instance-graph-panel').boundingBox())!;
    const panel = (await page.getByTestId('node-detail-drawer').boundingBox())!;
    return { area, panel };
  };
  // 패널이 영역 아래에 붙은 시트(폭 전체·높이 65%)인지 — 어긋난 항목 이름을 돌려줘 실패 원인이 보이게 한다.
  const sheetMismatches = async (page: Page) => {
    const { area, panel } = await measure(page);
    const bad: string[] = [];
    if (panel.x < area.x - 1) bad.push('left');
    if (panel.y < area.y - 1) bad.push('top');
    if (panel.x + panel.width > area.x + area.width + 1) bad.push('right');
    if (panel.y + panel.height > area.y + area.height + 1) bad.push('bottom');
    if (Math.abs(panel.width - area.width) > 2) bad.push(`width ${panel.width}/${area.width}`);
    if (Math.abs(panel.height - area.height * 0.65) > 3) bad.push(`height ${panel.height}/${area.height}`);
    if (Math.abs(panel.y + panel.height - (area.y + area.height)) > 2) bad.push('not-bottom-aligned');
    return bad;
  };
  const measureArea = async (page: Page) => (await page.getByTestId('instance-graph-panel').boundingBox())!;
  // 창 폭 1100 에서 캔버스 영역 높이가 height(px)가 되게 창 높이를 바꾼다.
  const setAreaHeight = async (page: Page, height: number) => {
    const chrome = page.viewportSize()!.height - (await measureArea(page)).height;
    await page.setViewportSize({ width: 1100, height: Math.round(chrome + height) });
    await expect.poll(async () => Math.round((await measureArea(page)).height)).toBe(height);
  };
  const areaWidth = async (page: Page) => (await measureArea(page)).width;

  test('1100px: 캔버스 영역이 좁으면 노드 상세가 아래 시트로 다 보이고 「닫기」로 닫힌다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    const graph = await openExplore(page, { width: 1100, height: 760 });
    expect(await areaWidth(page)).toBeLessThan(600);

    await tapNode(page, graph.nodes.find((n) => n.type === 'Building')!.key);

    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => sheetMismatches(page)).toEqual([]);
    await expect(page.getByTestId('node-detail-resize-handle')).toBeHidden();

    // 화면 조절 버튼 묶음은 시트 위로 올라와 가려지지 않는다 — 「확대」 click 의 가림 검사가 실제로 눌리는지 본다.
    const controls = page.getByTestId('instance-graph-viewport-controls');
    await expect
      .poll(async () => {
        const box = (await controls.boundingBox())!;
        return box.y + box.height - (await drawer.boundingBox())!.y;
      })
      .toBeLessThanOrEqual(1);
    await controls.getByRole('button', { name: '확대' }).click({ timeout: 3000 });

    await drawer.getByRole('button', { name: '닫기' }).click({ timeout: 3000 });
    await expect(drawer).toHaveCount(0);
  });

  type SheetCy = {
    animated: () => boolean;
    height: () => number;
    panBy: (by: { x: number; y: number }) => void;
    container: () => HTMLElement;
    getElementById: (id: string) => { renderedPosition: () => { y: number } };
    nodes: () => { renderedBoundingBox: () => { y1: number; y2: number } };
  };
  // 그래프 전체의 위·아래 끝이 캔버스 위쪽과 시트 윗변을 넘어선 px(다 보이면 둘 다 0 이하). 움직이는 중이면 null.
  const graphOverflow = (page: Page) =>
    page.evaluate(() => {
      const cy = (window as unknown as { __ontologyCy: SheetCy }).__ontologyCy;
      if (cy.animated()) return null;
      const box = cy.nodes().renderedBoundingBox();
      const top = cy.container().getBoundingClientRect().top;
      const sheet = document.querySelector('[data-testid="node-detail-drawer"]')!.getBoundingClientRect().top;
      return Math.round(Math.max(-box.y1, top + box.y2 - sheet));
    });

  // 노드 중심이 캔버스 위쪽 끝과 시트 윗변 사이에 멈춰 있는지.
  const nodeVisible = (page: Page, key: string) =>
    page.evaluate((id) => {
      const cy = (window as unknown as { __ontologyCy: SheetCy }).__ontologyCy;
      const y = cy.getElementById(id).renderedPosition().y;
      const sheet = document.querySelector('[data-testid="node-detail-drawer"]')!.getBoundingClientRect().top;
      return !cy.animated() && y > 0 && cy.container().getBoundingClientRect().top + y < sheet;
    }, key);
  // 주어진 요소의 아래변이 시트 윗변을 넘어선 px(겹치지 않으면 1 이하).
  const overlap = async (target: Locator, sheet: Locator) => {
    const box = (await target.boundingBox())!;
    return box.y + box.height - (await sheet.boundingBox())!.y;
  };

  test('1280px: 패널을 최대로 넓혀도 캔버스 280px 을 남기고 「닫기」가 눌린다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    const graph = await openExplore(page, { width: 1280, height: 800 });
    expect(await areaWidth(page)).toBeGreaterThanOrEqual(600);

    await tapNode(page, graph.nodes.find((n) => n.type === 'Building')!.key);
    const drawer = page.getByTestId('node-detail-drawer');
    await page.getByTestId('node-detail-resize-handle').focus();
    await page.keyboard.press('End');

    // 오른쪽이 영역 밖으로 나가지 않고, 왼쪽에 캔버스 280px 이 남는다.
    await expect
      .poll(async () => {
        const { area, panel } = await measure(page);
        return Math.max(panel.x + panel.width - (area.x + area.width), panel.width - (area.width - 280));
      })
      .toBeLessThanOrEqual(1);
    // End 가 실제로 상한까지 넓혔다 — 기본 폭 320 에 머물러도 위 단언은 통과하므로 하한도 본다.
    const widened = await measure(page);
    expect(Math.abs(widened.panel.width - (widened.area.width - 280))).toBeLessThanOrEqual(2);

    // 스크린리더에 알리는 값도 보이는 폭과 같고, 상한에서 더 넓혀도 그대로다.
    const handle = page.getByTestId('node-detail-resize-handle');
    const announcedGap = async () =>
      Math.abs(Number(await handle.getAttribute('aria-valuenow')) - (await measure(page)).panel.width);
    expect(await announcedGap()).toBeLessThanOrEqual(1);
    await expect(handle).toHaveAttribute('aria-valuemax', (await handle.getAttribute('aria-valuenow'))!);
    await page.keyboard.press('ArrowLeft');
    expect(await announcedGap()).toBeLessThanOrEqual(1);

    // 상한에 묶인 상태에서도 화살표 한 번이 곧바로 보이는 폭을 줄인다.
    const before = (await measure(page)).panel.width;
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => Math.abs(before - (await measure(page)).panel.width - 16)).toBeLessThanOrEqual(1);
    expect(await announcedGap()).toBeLessThanOrEqual(1);

    await drawer.getByRole('button', { name: '닫기' }).click({ timeout: 3000 });
    await expect(drawer).toHaveCount(0);
  });

  test('1100px: 시트의 관계 버튼으로 옮긴 노드가 시트에 가리지 않는 자리에 온다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    const graph = await openExplore(page, { width: 1100, height: 760 });
    expect(await areaWidth(page)).toBeLessThan(600);
    await tapNode(page, graph.nodes.find((n) => n.type === 'Building')!.key);
    const drawer = page.getByTestId('node-detail-drawer');
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading', { name: 'Equipment' })).toBeVisible();

    const key = graph.nodes.find((n) => n.name === '스프링클러설비')!.key;
    await expect.poll(() => nodeVisible(page, key)).toBe(true);
  });

  test('필터를 펼치고 접어 폭이 기준을 넘나들어도 노드 상세가 열린 채 자리만 바뀐다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    const graph = await openExplore(page, { width: 1100, height: 760 });
    expect(await areaWidth(page)).toBeLessThan(600);
    await tapNode(page, graph.nodes.find((n) => n.type === 'Building')!.key);

    const drawer = page.getByTestId('node-detail-drawer');
    const close = drawer.getByRole('button', { name: '닫기' });
    await close.focus();
    await expect(close).toBeFocused();
    await expect.poll(() => sheetMismatches(page)).toEqual([]);

    // 버튼을 DOM click 으로 눌러 초점을 옮기지 않고 접는다.
    const clickWithoutFocus = (name: string) =>
      page.getByRole('button', { name }).evaluate((el) => (el as HTMLElement).click());
    await clickWithoutFocus('타입 필터 접기');
    await expect.poll(() => areaWidth(page)).toBeGreaterThanOrEqual(600);
    await expect
      .poll(async () => {
        const { area, panel } = await measure(page);
        return [
          Math.round(panel.width),
          Math.round(panel.height - area.height),
          Math.round(panel.x + panel.width - (area.x + area.width)),
        ];
      })
      .toEqual([320, 0, 0]);
    await expect(close).toBeFocused();

    await clickWithoutFocus('타입 필터 펼치기');
    await expect.poll(() => sheetMismatches(page)).toEqual([]);
    await expect(close).toBeFocused();
  });

  test('1100px: 목록에서 연 노드 상세 시트가 목록의 초점 항목을 가리지 않는다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    const graph = await openExplore(page, { width: 1100, height: 760 });
    expect(await areaWidth(page)).toBeLessThan(600);

    const list = page.getByTestId('instance-graph-node-list');
    const items = list.locator('[data-graph-item]');
    await items.first().focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();
    await expect(items.first()).toBeFocused();

    await expect.poll(() => overlap(list, drawer)).toBeLessThanOrEqual(1);

    for (let i = 1; i < graph.nodes.length; i += 1) await page.keyboard.press('ArrowDown');
    await expect(items.last()).toBeFocused();
    await expect.poll(() => overlap(items.last(), drawer)).toBeLessThanOrEqual(1);
  });

  test('1100px: 목록 아래쪽 항목에서 열어 목록이 줄어도 초점 항목이 보이는 영역에 남는다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    // 시트가 뜨기 전에도 목록이 스크롤될 만큼 노드가 많은 그래프(31개 안팎).
    await openExplore(page, { width: 1100, height: 760 }, createLargeOntologyGraph(0.01));
    expect(await areaWidth(page)).toBeLessThan(600);

    const items = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]');
    await items.first().focus();
    await page.keyboard.press('End');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('Enter');
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();
    await expect(items.last()).toBeFocused();

    // 초점 항목이 목록 스크롤 상자 밖으로 벗어난 px 와 시트를 침범한 px 중 큰 값(보이면 1 이하).
    const hidden = () =>
      items.last().evaluate((el) => {
        const item = el.getBoundingClientRect();
        const view = el.closest('ul')!.getBoundingClientRect();
        const sheet = document.querySelector('[data-testid="node-detail-drawer"]')!.getBoundingClientRect();
        return Math.max(view.top - item.top, item.bottom - view.bottom, item.bottom - sheet.top);
      });
    await expect.poll(hidden).toBeLessThanOrEqual(1);
  });

  test('1100px: 노드 목록 Enter 로 연 노드가 시트 뒤에 있으면 보이는 위쪽으로 옮긴다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    const graph = await openExplore(page, { width: 1100, height: 760 });
    expect(await areaWidth(page)).toBeLessThan(600);
    const key = graph.nodes[0].key;
    // 노드를 시트가 덮을 자리(캔버스 높이의 80%)에 둔다.
    const pushBehindSheet = () =>
      page.evaluate((id) => {
        const cy = (window as unknown as { __ontologyCy: SheetCy }).__ontologyCy;
        cy.panBy({ x: 0, y: cy.height() * 0.8 - cy.getElementById(id).renderedPosition().y });
      }, key);
    await waitForInstanceElement(page, key);
    await pushBehindSheet();
    await page.getByTestId('instance-graph-node-list').locator('[data-graph-item]').first().focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('node-detail-drawer')).toBeVisible();
    await expect.poll(() => nodeVisible(page, key)).toBe(true);

    // 이미 열린 노드를 다시 골라도 옮긴다.
    await pushBehindSheet();
    expect(await nodeVisible(page, key)).toBe(false);
    await page.keyboard.press('Enter');
    await expect.poll(() => nodeVisible(page, key)).toBe(true);
  });

  test('1100px: 시트가 떠 있을 때 「전체 보기」와 창 크기 변경은 그래프를 시트 위쪽에 맞춘다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    const graph = await openExplore(page, { width: 1100, height: 760 });
    await tapNode(page, graph.nodes[0].key);
    await expect.poll(() => sheetMismatches(page)).toEqual([]);

    await page.getByRole('button', { name: '전체 보기' }).click();
    await expect.poll(() => graphOverflow(page)).toBeLessThanOrEqual(0);

    await page.setViewportSize({ width: 1090, height: 700 });
    await expect.poll(() => sheetMismatches(page)).toEqual([]);
    await expect.poll(() => graphOverflow(page)).toBeLessThanOrEqual(0);
  });

  test('낮은 창에서도 시트 위의 화면 조절 버튼이 잘리지 않는다 (WD-1763)', async ({ authenticatedPage: page }) => {
    const graph = await openExplore(page, { width: 1100, height: 760 });
    // 캔버스 영역 높이를 270px 로 — 65% 시트면 버튼 묶음(94px)이 들어갈 자리가 없다.
    await setAreaHeight(page, 270);

    await tapNode(page, graph.nodes[0].key);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toBeVisible();
    const controls = (await page.getByTestId('instance-graph-viewport-controls').boundingBox())!;
    expect(controls.y).toBeGreaterThanOrEqual((await measureArea(page)).y);
    expect(controls.y + controls.height).toBeLessThanOrEqual((await drawer.boundingBox())!.y);
  });

  test('폭 조절 핸들에 초점을 둔 채 시트로 바뀌면 초점이 패널로 옮겨 간다 (WD-1763) @input', async ({
    authenticatedPage: page,
  }) => {
    const graph = await openExplore(page, { width: 1280, height: 800 });
    expect(await areaWidth(page)).toBeGreaterThanOrEqual(600);
    await tapNode(page, graph.nodes[0].key);
    const handle = page.getByTestId('node-detail-resize-handle');
    await handle.focus();
    await expect(handle).toBeFocused();

    await page.setViewportSize({ width: 1100, height: 760 });
    await expect(handle).toBeHidden();
    await expect(page.getByTestId('node-detail-drawer')).toBeFocused();
  });

  test('1100px: 지식 모델 탭에 상태 배너가 있어도 타입 목록이 시트에 가리지 않는다 (WD-1763)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaSheet(page);
    const list = page.getByRole('group', { name: /^지식 모델 타입/ });
    await list.locator('[data-graph-item]').first().focus();
    await expect.poll(() => overlap(list, page.getByTestId('type-detail-panel'))).toBeLessThanOrEqual(1);
  });

  // WD-1781: 지식 모델 탭의 타입 상세 시트는 래퍼가 떠 있어, 캔버스 맞춤이 가린 높이를 0 으로 보고 그래프를 시트 뒤까지 펼쳤다.
  // 지식 모델 탭을 초안 배너가 있는 상태로 열고 첫 타입의 상세 시트까지 띄운다.
  async function openSchemaSheet(page: Page, options: { beforeOpen?: () => Promise<void> } = {}) {
    await openSchemaModel(page);
    await options.beforeOpen?.();
    await openFirstType(page);
  }
  // 지식 모델 탭을 초안 배너가 있는 상태로 연다(상세는 닫힌 채). schema 를 주면 그 모델로 연다.
  async function openSchemaModel(page: Page, schema?: OntologySchema) {
    await page.setViewportSize({ width: 1100, height: 760 });
    await setupOntologyMocks(page);
    if (schema) await mockApi(page, 'GET', '/api/v1/ontology/1', schema);
    await mockApi(
      page,
      'GET',
      '/api/v1/ontologies',
      createOntologySummaries().map((o) => ({ ...o, status: 'draft' as const })),
    );
    // WD-1851: 캔버스 이벤트와 같은 작업 안에서 타입 목록의 항목을 누르는 함수 — Playwright 의 클릭은 그 순간에 끼어들 수 없다.
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__clickType = (type: string) => {
        const items = document.querySelectorAll<HTMLElement>('[role="group"][aria-label^="지식 모델 타입"] [data-graph-item]');
        Array.from(items)
          .find((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().startsWith(`${type} — `))!
          .click();
      };
    });
    await page.goto('/knowledge-graph/model');
    await waitForSchemaCanvas(page);
  }
  async function openFirstType(page: Page) {
    await openType(page, typeList(page).locator('[data-graph-item]').first());
  }
  const typeList = (page: Page) => page.getByRole('group', { name: /^지식 모델 타입/ });
  async function openType(page: Page, item: Locator) {
    await item.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
  }
  async function closeTypeSheet(page: Page) {
    await page.getByRole('button', { name: '상세 패널 닫기' }).click();
    await expect(page.getByTestId('type-detail-panel')).toHaveCount(0);
  }
  // 첫 타입 하나에 나머지 타입이 모두 이어진 두 줄짜리 모델.
  function twoRowSchema(childCount: number): OntologySchema {
    const base = createOntologySchema();
    const root = base.entities[0];
    const children = Array.from({ length: childCount }, (_, i) => ({ ...root, id: 7000 + i, type: `하위타입${i}` }));
    return {
      ...base,
      entities: [root, ...children],
      relations: children.map((e, i) => ({
        ...base.relations[0],
        id: 8000 + i,
        subject: root.type,
        object: e.type,
        subjectTypeId: root.id,
        objectTypeId: e.id,
      })),
    };
  }
  // 보이는 그래프가 캔버스 위 끝이나 시트 위 끝을 넘은 길이(px) — 0 이하면 시트 위쪽 영역 안에 있다.
  const schemaOverflow = (page: Page) =>
    evalCy<number>(page, (cy) => {
      const canvasTop = cy.container().getBoundingClientRect().top;
      const sheetTop = document.querySelector('[data-testid="type-detail-panel"]')!.getBoundingClientRect().top;
      const box = cy.elements().not('.filtered-out').renderedBoundingBox();
      return Math.max(-box.y1, canvasTop + box.y2 - sheetTop);
    });
  const schemaView = (page: Page) =>
    evalCy<{ zoom: number; x: number; y: number }>(page, (cy) => ({ zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y }));
  const filteredCount = (page: Page) => evalCy<number>(page, (cy) => cy.elements('.filtered-out').length);
  // 타입 필터 칩 하나를 끄고 캔버스에 반영될 때까지 기다린다.
  const turnOffType = async (page: Page) => {
    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Equipment/ }).click();
    await expect.poll(() => filteredCount(page)).toBeGreaterThan(0);
  };

  test('시트가 떠 있을 때 창 크기 변경과 필터 「전체」는 그래프를 시트 위쪽에 맞춘다 (WD-1781)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaSheet(page);
    // 높은 창으로 바꾼다 — 낮으면 맞춘 배율이 하한(0.2) 바로 위라 글꼴 차이만으로도 하한에 눌릴 수 있다.
    await page.setViewportSize({ width: 1090, height: 1000 });
    await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);

    // 거듭해도 배율이 점점 줄지 않는다 — 필터 반영·배치·맞춤은 한 작업이라 숨은 요소가 0 이면 맞춤까지 끝났다.
    const zooms: number[] = [];
    for (let i = 0; i < 3; i++) {
      await turnOffType(page);
      await page.getByTestId('type-filter-panel').getByRole('button', { name: '전체', exact: true }).click();
      await expect.poll(() => filteredCount(page)).toBe(0);
      await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);
      zooms.push((await schemaView(page)).zoom);
    }
    expect(zooms[2]).toBeGreaterThan(0.201); // 배율 하한(0.2)에 눌린 채 「같다」가 통과하지 않게
    expect(Math.abs(zooms[2] - zooms[0])).toBeLessThanOrEqual(0.01);
  });

  test('390px 에서 칩의 「전체 보기」도 시트 위쪽에 맞춘다 (WD-1781)', async ({ authenticatedPage: page }) => {
    await openSchemaSheet(page, { beforeOpen: () => turnOffType(page) });
    await page.setViewportSize({ width: 390, height: 1100 });
    // 크기 변경의 늦춘 맞춤이 끝난 뒤에 누른다 — 안 그러면 그 맞춤이 「전체 보기」의 맞춤을 덮어 가린다.
    await expect.poll(() => evalCy<number>(page, (cy) => cy.width())).toBeLessThanOrEqual(390);
    await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);

    await page.getByTestId('active-type-filter-chip').getByRole('button', { name: '전체 보기' }).click();
    await expect.poll(() => filteredCount(page)).toBe(0);
    await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);
    expect((await schemaView(page)).zoom).toBeGreaterThan(0.201); // 하한에 눌려 우연히 든 것이 아니다
  });

  // WD-1851: 첫 화면 맞춤이 끝난 바로 그 자리에서 조작을 한 번 한다(goto 전에 부른다) — 뒤늦은 크기 알림의 맞춤보다 앞서야 덮는지 볼 수 있다.
  // 조작 직전 배율은 __entryZoom, 확대 직후 화면은 __acted, 늦은 맞춤이 지나갔으면 __settled 에 적는다.
  const actAfterFirstFit = (page: Page, action: 'zoom' | 'openLowest') =>
    page.addInitScript((act) => {
      const win = window as unknown as Record<string, unknown>;
      let hooked: unknown;
      let done = false;
      let settleTimer: number | undefined;
      // 개발 모드는 인스턴스를 두 번 만들므로(StrictMode) 프레임마다 보고 새 인스턴스에 건다.
      const hook = () => {
        if (!done) requestAnimationFrame(hook);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const cy = win.__ontologySchemaCy as any;
        if (!cy || cy === hooked) return;
        hooked = cy;
        let resized = false;
        // 조작과 마지막 resize 둘 다에서 400ms 가 지나면 끝이다 — 제품의 150ms 타이머는 resize 직후 걸려 같은 페이지의 이 타이머보다 먼저 돈다.
        const arm = () => {
          if (!done || !resized) return;
          clearTimeout(settleTimer);
          settleTimer = window.setTimeout(() => {
            win.__settled = true;
          }, 400);
        };
        cy.on('resize', () => {
          resized = true;
          arm();
        });
        const onLayout = () => {
          if (cy.nodes().empty()) return;
          cy.off('layoutstop', onLayout);
          // 배치와 같은 작업에서 이어지는 첫 맞춤 뒤에 돌게 한다.
          setTimeout(() => {
            done = true;
            win.__entryZoom = cy.zoom();
            if (act === 'zoom') {
              cy.zoom(cy.zoom() * 1.2);
              win.__acted = { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y };
            } else {
              const label = cy.nodes().max((n: { position(axis: string): number }) => n.position('y')).ele.data('label');
              (win.__clickType as (type: string) => void)(label);
            }
            arm();
          }, 0);
        };
        cy.on('layoutstop', onLayout);
      };
      requestAnimationFrame(hook);
    }, action);
  const actedView = (page: Page) =>
    page.evaluate(() => (window as unknown as { __acted: { zoom: number; x: number; y: number } }).__acted);
  const waitLateFit = (page: Page) =>
    expect.poll(() => page.evaluate(() => (window as unknown as { __settled?: boolean }).__settled)).toBe(true);

  test('화면에 들어오자마자 확대해도 늦게 온 화면 맞춤이 되돌리지 않는다 (WD-1851)', async ({ authenticatedPage: page }) => {
    await actAfterFirstFit(page, 'zoom');
    await openSchemaModel(page);
    await waitLateFit(page);
    expect(await schemaView(page)).toEqual(await actedView(page));
  });

  test('화면에 들어오자마자 타입을 열어도 배율은 그대로고 그 타입이 시트 위에 보인다 (WD-1851)', async ({
    authenticatedPage: page,
  }) => {
    await actAfterFirstFit(page, 'openLowest');
    await openSchemaModel(page);
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await waitLateFit(page);
    await settleMove(page);
    expect((await schemaView(page)).zoom).toBe(await page.evaluate(() => (window as unknown as { __entryZoom: number }).__entryZoom));
    expect(await nodeOverflow(page, await lowestType(page))).toBeLessThanOrEqual(0.5);
  });

  test('시트를 닫으면 그래프를 다시 전체에 맞추고, 화면을 움직였으면 그대로 둔다 (WD-1781)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaSheet(page);
    const panel = page.getByTestId('type-detail-panel');
    const close = page.getByRole('button', { name: '상세 패널 닫기' });

    await resizeAndFit(page, { width: 1090, height: 700 });
    await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);
    const above = await schemaView(page);
    await close.click();
    await expect(panel).toHaveCount(0);
    await expect.poll(async () => (await schemaView(page)).zoom).toBeGreaterThan(above.zoom);

    // 시트에 맞춘 뒤 사용자가 화면을 옮겼으면 닫아도 건드리지 않는다.
    await openFirstType(page);
    await resizeAndFit(page, { width: 1100, height: 760 });
    await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);
    await evalCy(page, (cy) => {
      cy.panBy({ x: 30, y: 0 });
    });
    const moved = await schemaView(page);
    await close.click();
    await expect(panel).toHaveCount(0);
    await waitFrames(page, 20);
    expect(await schemaView(page)).toEqual(moved);
  });

  // 창 크기를 바꾸고, 크기 변경의 늦춘 화면 맞춤(크기 관찰 → 150ms)이 새 크기로 돌고 그 크기의 알림까지 다 처리될 때까지 기다린다(WD-1851).
  // 화면이 「시트 위」인지로는 알 수 없다 — 앞 맞춤이 남긴 화면으로도 먼저 참이 된다. 맞춤이 불린 순간의 캔버스 크기를 본다.
  // 맞춤만 봐도 안 된다 — 앞 크기의 맞춤이 새 크기를 먼저 읽고 돌면, 새 크기의 알림이 뒤에 남아 다음 조작과 겹친다.
  const resizeAndFit = async (page: Page, size: { width: number; height: number }) => {
    await evalCy(page, (cy, win) => {
      // 크기 알림이 오면 __settled 를 끄고, 그 뒤의 cy.resize 에서 400ms 가 지나면 켠다 — 제품의 150ms 타이머는 resize 직후 걸려
      // 같은 페이지의 이 타이머보다 먼저 돈다. 뒤 알림이 이어지면 다시 끈다.
      const trackLateFit = () => {
        const sizeOf = () => `${cy.container().clientWidth}x${cy.container().clientHeight}`;
        const observedFrom = sizeOf();
        let timer: number | undefined;
        const ro = new ResizeObserver(() => {
          // 관찰을 시작할 때의 첫 알림은 크기가 바뀐 것이 아니다.
          if (win.__noticedSize === undefined && sizeOf() === observedFrom) return;
          win.__noticedSize = sizeOf();
          win.__settled = false;
          clearTimeout(timer);
        });
        win.__noticedSize = undefined;
        ro.observe(cy.container());
        cy.on('resize', () => {
          win.__settled = false;
          clearTimeout(timer);
          timer = window.setTimeout(() => {
            win.__settled = true;
          }, 400);
        });
      };
      // 맞춤은 시트가 가리지 않으면 fit, 가리면 viewport 로 한다. 인스턴스마다 한 번만 감싼다.
      if (win.__fitHooked !== cy) {
        win.__fitHooked = cy;
        trackLateFit();
        for (const name of ['fit', 'viewport']) {
          const original = cy[name].bind(cy);
          cy[name] = (...args: unknown[]) => {
            win.__fittedSize = `${cy.width()}x${cy.height()}`;
            return original(...args);
          };
        }
      }
      win.__settled = false;
      win.__fittedSize = undefined;
      win.__sizeBefore = `${cy.container().clientWidth}x${cy.container().clientHeight}`;
    });
    await page.setViewportSize(size);
    await expect
      .poll(() =>
        evalCy<boolean>(page, (cy, win) => {
          const now = `${cy.container().clientWidth}x${cy.container().clientHeight}`;
          return now !== win.__sizeBefore && win.__fittedSize === now && win.__noticedSize === now && win.__settled === true;
        }),
      )
      .toBe(true);
  };
  // 첫 진입의 늦춘 화면 맞춤까지 끝나기를 기다린다 — 안 그러면 뒤이은 시험 조작과 겹친다. 창 높이를 바꿔 맞춤을 새로 건다.
  const settleFit = async (page: Page) => {
    const { width, height } = page.viewportSize()!;
    await resizeAndFit(page, { width, height: height + 10 });
  };
  // 캔버스 맨 아래에 놓인 타입의 이름.
  const lowestType = (page: Page) =>
    evalCy<string>(page, (cy) => cy.nodes().max((n: { position(axis: string): number }) => n.position('y')).ele.data('label'));
  // 캔버스 맨 위에 놓인 타입의 이름.
  const highestType = (page: Page) =>
    evalCy<string>(page, (cy) => cy.nodes().min((n: { position(axis: string): number }) => n.position('y')).ele.data('label'));
  // 타입 목록에서 그 타입을 골라 상세를 연다(이미 열려 있으면 다시 고른다).
  const pickType = (page: Page, type: string) =>
    openType(page, typeList(page).getByRole('button', { name: `${type} — ` }));
  // WD-1825: 노드가 시트를 벗어난 순간은 아직 이동 도중일 수 있어, 이동이 끝난 뒤에 다음 조작·측정을 한다.
  const settleMove = (page: Page) => expect.poll(() => evalCy<boolean>(page, (cy) => cy.animated())).toBe(false);
  // 이동을 느리게 해, 다음 조작을 할 때 아직 이동 도중이게 한다.
  const slowMove = (page: Page) =>
    evalCy(page, (cy) => {
      const animate = cy.animate.bind(cy);
      cy.animate = (props: unknown) => animate(props, { duration: 15_000 });
    });
  // 그 타입의 노드가 캔버스 위 끝이나 시트 위 끝을 넘은 길이(px) — 0 이하면 다 보인다.
  const nodeOverflow = async (page: Page, type: string) => {
    const boxes = await evalCy<Record<string, { y1: number; y2: number }>>(page, (cy) => {
      const top = cy.container().getBoundingClientRect().top;
      const out: Record<string, { y1: number; y2: number }> = {};
      cy.nodes().forEach((n: { data(key: string): string; renderedBoundingBox(): { y1: number; y2: number } }) => {
        const { y1, y2 } = n.renderedBoundingBox();
        out[n.data('label')] = { y1, y2: y2 + top };
      });
      return out;
    });
    const sheet = (await page.getByTestId('type-detail-panel').boundingBox())!;
    return Math.max(-boxes[type].y1, boxes[type].y2 - sheet.y);
  };

  test('아래쪽 타입을 열면 배율은 그대로 두고 그 타입을 시트 위로 올리고, 닫으면 처음 화면으로 돌아온다 (WD-1781)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaModel(page);
    await settleFit(page);
    const type = await lowestType(page);
    const before = await schemaView(page);

    await pickType(page, type);
    await expect.poll(() => nodeOverflow(page, type)).toBeLessThanOrEqual(0.5);
    await settleMove(page);
    expect((await schemaView(page)).zoom).toBe(before.zoom);

    // 열린 채로 화면을 밀어 다시 가려졌을 때, 같은 타입을 다시 골라도 올라온다.
    await evalCy(page, (cy) => {
      cy.stop(true);
      cy.panBy({ x: 0, y: 300 });
    });
    await pickType(page, type);
    await expect.poll(() => nodeOverflow(page, type)).toBeLessThanOrEqual(0.5);
    await settleMove(page);

    // 아래쪽 타입을 올린 뒤 캔버스 위로 밀려난 위쪽 타입을 골라도 보이는 곳으로 온다.
    const top = await highestType(page);
    expect(await nodeOverflow(page, top)).toBeGreaterThan(0);
    await pickType(page, top);
    await expect.poll(() => nodeOverflow(page, top)).toBeLessThanOrEqual(0.5);

    // 손대지 않고 열었다 닫으면 처음 화면 그대로다 — 이 탭에는 맞춤 버튼이 없어, 밀린 채 남으면 되돌릴 길이 없다.
    await page.reload();
    await waitForSchemaCanvas(page);
    await settleFit(page);
    const fresh = await schemaView(page);
    await pickType(page, type);
    await expect.poll(async () => (await schemaView(page)).y).not.toBe(fresh.y);
    await closeTypeSheet(page);
    await expect.poll(async () => Math.abs((await schemaView(page)).y - fresh.y)).toBeLessThanOrEqual(0.5);
    expect((await schemaView(page)).zoom).toBeCloseTo(fresh.zoom, 5);
  });

  test('사용자가 확대한 뒤 타입을 열고 닫으면 확대해 둔 화면으로 돌아온다 (WD-1781)', async ({ authenticatedPage: page }) => {
    await openSchemaModel(page);
    await settleFit(page);
    const type = await lowestType(page);
    await evalCy(page, (cy) => {
      cy.zoom(cy.zoom() * 1.2);
    });
    const moved = await schemaView(page);
    await pickType(page, type);
    await expect.poll(() => nodeOverflow(page, type)).toBeLessThanOrEqual(0.5);
    // WD-1836: 사용자는 보통 이동이 끝난 뒤 닫는다 — 끝난 자리가 우리가 옮긴 자리인지 비교하는 길을 확실히 거치게 한다.
    await settleMove(page);
    expect((await schemaView(page)).y).not.toBe(moved.y);
    await closeTypeSheet(page);
    await expect.poll(async () => Math.abs((await schemaView(page)).y - moved.y)).toBeLessThanOrEqual(0.5);
    expect((await schemaView(page)).zoom).toBe(moved.zoom);

    // 이동 도중에 닫아도 이동을 멈추고 확대해 둔 화면으로 돌아온다.
    await slowMove(page);
    await pickType(page, type);
    await expect.poll(async () => Math.abs((await schemaView(page)).y - moved.y)).toBeGreaterThan(5);
    expect(await evalCy<boolean>(page, (cy) => cy.animated())).toBe(true);
    await closeTypeSheet(page);
    await settleMove(page);
    expect(Math.abs((await schemaView(page)).y - moved.y)).toBeLessThanOrEqual(0.5);
    expect((await schemaView(page)).zoom).toBe(moved.zoom);
  });

  // WD-1851: 다음 크기 알림 바로 뒤(제품이 150ms 타이머를 거는 때)에 조작을 한 번 한다. 조작 직후 화면은 __acted,
  // 늦은 맞춤이 지나갔는지는 resizeAndFit 이 건 __settled 로 본다(settleFit 뒤에 부른다). openType 을 주면 확대한 뒤 그 타입을 목록에서 고른다.
  // beforeSync 면 알림은 왔지만 캔버스가 아직 옛 크기인 때(제품의 cy.resize 전)에 조작한다.
  const actOnNextResize = (page: Page, action: ({ pan: number } | { openType: string; thenPan?: number }) & { beforeSync?: boolean }) =>
    page.evaluate((act) => {
      const win = window as unknown as Record<string, unknown>;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cy = win.__ontologySchemaCy as any;
      win.__settled = false;
      const run = () => {
        if ('pan' in act) cy.panBy({ x: act.pan, y: 0 });
        else cy.zoom(cy.zoom() * 1.2);
        const record = () => {
          win.__acted = { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y };
        };
        record();
        if (!('openType' in act)) return;
        (win.__clickType as (type: string) => void)(act.openType);
        const { thenPan } = act;
        if (thenPan === undefined) return;
        // 타입을 연 것이 화면에 반영된 다음 작업에서 옮긴다 — 제품의 150ms 타이머보다는 먼저다.
        setTimeout(() => {
          cy.panBy({ x: thenPan, y: 0 });
          record();
        }, 0);
      };
      if (act.beforeSync) {
        // 제품의 관찰자가 먼저 만들어져 먼저 알림을 받는다. 관찰 시작 때의 첫 알림은 크기가 그대로면 건너뛴다.
        const height = cy.container().clientHeight;
        const ro = new ResizeObserver(() => {
          if (cy.container().clientHeight === height) return;
          ro.disconnect();
          win.__heightAtAct = cy.height();
          run();
        });
        ro.observe(cy.container());
      }
      if (!act.beforeSync) cy.one('resize', run);
    }, action);

  test('창 크기가 바뀐 직후 옮긴 화면을 늦게 온 화면 맞춤이 덮지 않는다 (WD-1851)', async ({ authenticatedPage: page }) => {
    await openSchemaModel(page);
    await settleFit(page);
    await actOnNextResize(page, { pan: 30 });
    await page.setViewportSize({ width: 1090, height: 700 });
    await waitLateFit(page);
    expect(await schemaView(page)).toEqual(await actedView(page));
  });

  test('창 크기가 바뀐 직후 확대하고 타입을 열었다 닫으면 확대해 둔 화면으로 돌아온다 (WD-1851)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaModel(page);
    await settleFit(page);
    await actOnNextResize(page, { openType: await lowestType(page) });
    await page.setViewportSize({ width: 1090, height: 700 });
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await waitLateFit(page);
    await settleMove(page);
    const acted = await actedView(page);
    expect((await schemaView(page)).zoom).toBe(acted.zoom);
    await closeTypeSheet(page);
    await expect.poll(async () => Math.abs((await schemaView(page)).y - acted.y)).toBeLessThanOrEqual(0.5);
    expect((await schemaView(page)).zoom).toBe(acted.zoom);
  });

  test('창 크기가 바뀐 직후 타입을 열고 화면을 옮기면, 타입이 시트에 가려도 옮긴 화면 그대로다 (WD-1851)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaModel(page);
    await settleFit(page);
    const type = await lowestType(page);
    await actOnNextResize(page, { openType: type, thenPan: 30 });
    await page.setViewportSize({ width: 1090, height: 700 });
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await waitLateFit(page);
    await settleMove(page);
    expect(await schemaView(page)).toEqual(await actedView(page));
    // 가려져 있어야 「옮기지 않았다」를 본 것이다.
    expect(await nodeOverflow(page, type)).toBeGreaterThan(0.5);
  });

  // 캔버스 높이를 잠깐 줄였다가, 캔버스가 줄어든 크기를 읽는 순간 조작하고 바로 되돌린다 — 늦은 맞춤은 「맞춘 때와 같은 크기」로 돈다.
  const actWhileHeightBounces = (page: Page, action: 'close' | { openType: string; thenPan: number }) =>
    page.evaluate((act) => {
      const win = window as unknown as Record<string, unknown>;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cy = win.__ontologySchemaCy as any;
      const area = cy.container().closest('[class~="group/kg-canvas"]') as HTMLElement;
      const before = cy.height();
      win.__settled = false;
      win.__heightBack = undefined;
      cy.one('resize', () => {
        win.__shrunkBy = before - cy.height();
        if (act === 'close') document.querySelector<HTMLElement>('[aria-label="상세 패널 닫기"]')!.click();
        else (win.__clickType as (type: string) => void)(act.openType);
        area.style.maxHeight = '';
        if (act !== 'close') {
          setTimeout(() => {
            cy.panBy({ x: act.thenPan, y: 0 });
            win.__acted = { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y };
          }, 0);
        }
        cy.one('resize', () => {
          win.__heightBack = cy.height() === before;
        });
      });
      area.style.maxHeight = `${area.clientHeight - 80}px`;
    }, action);
  const expectBounced = async (page: Page) => {
    await expect.poll(() => evalCy<boolean>(page, (_cy, win) => win.__heightBack !== undefined && win.__settled === true)).toBe(true);
    const bounce = await evalCy<{ by: number; back: boolean }>(page, (_cy, win) => ({
      by: win.__shrunkBy as number,
      back: win.__heightBack as boolean,
    }));
    expect(bounce.by).toBeGreaterThan(0);
    expect(bounce.back).toBe(true);
  };

  test('높이가 바뀌는 사이 시트를 닫고 높이가 되돌아와도, 시트 때문에 옮긴 화면을 되돌린다 (WD-1851)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaModel(page);
    await settleFit(page);
    const before = await schemaView(page);
    const type = await lowestType(page);
    await page.evaluate((t) => (window as unknown as { __clickType: (type: string) => void }).__clickType(t), type);
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await settleMove(page);
    expect((await schemaView(page)).y).not.toBe(before.y); // 시트 때문에 옮겨진 화면이어야 되돌릴 것이 있다
    await actWhileHeightBounces(page, 'close');
    await expect(page.getByTestId('type-detail-panel')).toBeHidden();
    await expectBounced(page);
    await expect.poll(async () => Math.abs((await schemaView(page)).y - before.y)).toBeLessThanOrEqual(0.5);
  });

  test('높이가 바뀌는 사이 타입을 열고 옮긴 화면은 높이가 되돌아와도 그대로다 (WD-1851)', async ({ authenticatedPage: page }) => {
    await openSchemaModel(page);
    await settleFit(page);
    const type = await lowestType(page);
    await actWhileHeightBounces(page, { openType: type, thenPan: 30 });
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await expectBounced(page);
    await settleMove(page);
    expect(await schemaView(page)).toEqual(await actedView(page));
    expect(await nodeOverflow(page, type)).toBeGreaterThan(0.5);
  });

  // 가운데 줄 타입은 줄기 전 높이로는 시트에 가리지 않아 옮길 것이 없다 — 그 판단으로 끝내면 줄어든 뒤 시트 뒤에 남는다.
  for (const [row, pickType] of [
    ['맨 아래', lowestType],
    ['가운데 줄', async () => 'Cause'],
  ] as const) {
    test(`창이 줄어드는 순간 확대하고 연 ${row} 타입도 줄어든 창의 시트 위에 보인다 (WD-1851)`, async ({ authenticatedPage: page }) => {
      await openSchemaModel(page);
      await page.setViewportSize({ width: 1100, height: 1000 });
      await settleFit(page);
      const type = await pickType(page);
      await actOnNextResize(page, { openType: type, beforeSync: true });
      // 폭은 그대로 두고 높이만 줄인다 — 폭만 보고 「크기 반영을 기다리는 중」을 가리면 옛 높이로 자리를 잡는다.
      await page.setViewportSize({ width: 1100, height: 620 });
      await expect(page.getByTestId('type-detail-panel')).toBeVisible();
      await waitLateFit(page);
      await settleMove(page);
      // 옛 크기로 자리를 잡은 경우인지 확인한다 — 아니면 아래 단언이 우연히 통과한다.
      const heights = await evalCy<{ atAct: number; now: number }>(page, (cy, win) => ({
        atAct: win.__heightAtAct as number,
        now: cy.height(),
      }));
      expect(heights.atAct).toBeGreaterThan(heights.now);
      const acted = await actedView(page);
      expect(await nodeOverflow(page, type)).toBeLessThanOrEqual(0.5);
      expect((await schemaView(page)).zoom).toBe(acted.zoom);
      // 다시 올렸어도 닫으면 확대해 둔 화면으로 돌아온다.
      await closeTypeSheet(page);
      await expect.poll(async () => Math.abs((await schemaView(page)).y - acted.y)).toBeLessThanOrEqual(0.5);
    });
  }

  test('시트를 연 채 본문이 숨는 순간 다시 배치돼도, 돌아오면 그래프를 시트 위쪽에 맞춘다 (WD-1851)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaSheet(page);
    await resizeAndFit(page, { width: 1090, height: 1000 });
    const before = await schemaView(page);
    // AI 전체 화면처럼 본문을 숨기면서 같은 순간에 필터를 바꾼다. cytoscape 는 숨은 뒤 잠깐(100ms) 옛 크기를 기억하는데,
    // 느린 기기에서도 맞춤이 그 옛 크기로 돌게 숨은 동안 기억을 비우지 못하게 한다.
    await evalCy(page, (cy, win) => {
      win.__fittedSize = undefined;
      cy.invalidateSize = () => cy;
      const chips = document.querySelectorAll<HTMLElement>('[data-testid="type-filter-list"] button');
      const chip = Array.from(chips).find((el) => (el.textContent ?? '').trim().startsWith('Equipment'))!;
      cy.container().closest('[class~="group/kg-canvas"]').style.display = 'none';
      chip.click();
    });
    await expect.poll(() => filteredCount(page)).toBeGreaterThan(0);
    await waitFrames(page, 20);
    // 숨은 맞춤이 실제로 0 이 아닌 옛 크기로 돌았는지 본다 — 아니면 아래 단언이 지키려는 길을 거치지 않고 통과한다.
    const hiddenFit = await evalCy<{ size?: string; height: number }>(page, (cy, win) => ({
      size: win.__fittedSize,
      height: cy.container().clientHeight,
    }));
    expect(hiddenFit.height).toBe(0);
    expect(hiddenFit.size).toMatch(/^[1-9]\d*x[1-9]\d*$/);
    await evalCy(page, (cy) => {
      delete cy.invalidateSize;
      cy.container().closest('[class~="group/kg-canvas"]').style.display = '';
    });
    await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);
    expect((await schemaView(page)).zoom).not.toBe(before.zoom);
  });

  // 그래프가 캔버스 밖으로 나간 길이(px) — 0 이하면 전체가 캔버스 안에 든다.
  const canvasOverflow = (page: Page) =>
    evalCy<number>(page, (cy) => {
      const box = cy.elements().renderedBoundingBox();
      return Math.max(-box.x1, -box.y1, box.x2 - cy.width(), box.y2 - cy.height());
    });

  test('창 크기를 바꾸기 전에 옮겨 둔 화면은 크기가 바뀌면 다시 맞춘다 (WD-1851)', async ({ authenticatedPage: page }) => {
    await openSchemaModel(page);
    await settleFit(page);
    await evalCy(page, (cy) => {
      cy.panBy({ x: 30, y: 0 });
    });
    const moved = await schemaView(page);
    await resizeAndFit(page, { width: 1090, height: 700 });
    expect((await schemaView(page)).x).not.toBe(moved.x);
    expect(await canvasOverflow(page)).toBeLessThanOrEqual(0.5);
  });

  test('옮긴 화면을 지킨 뒤 창 크기를 되돌리면 다시 맞춘다 (WD-1851)', async ({ authenticatedPage: page }) => {
    await openSchemaModel(page);
    await settleFit(page);
    const size = page.viewportSize()!;
    await actOnNextResize(page, { pan: 30 });
    await page.setViewportSize({ width: 1090, height: 700 });
    await waitLateFit(page);
    const moved = await schemaView(page);
    // 이 옮긴 화면은 되돌리는 크기 변경보다 전의 것이라, 앞서 맞춘 크기로 돌아가도 다시 맞춘다.
    await resizeAndFit(page, size);
    expect((await schemaView(page)).x).not.toBe(moved.x);
    expect(await canvasOverflow(page)).toBeLessThanOrEqual(0.5);
  });

  test('타입을 올리는 도중에 이미 보이는 다른 타입을 골라도, 닫으면 처음 화면으로 돌아온다 (WD-1781)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaModel(page);
    await settleFit(page);
    const fresh = await schemaView(page);
    const [low, top] = [await lowestType(page), await highestType(page)];
    // 맨 위 타입까지 시트 위로 나온 뒤 두 번째로 고를 때 아직 도중이게 한다.
    await slowMove(page);
    await pickType(page, low);
    await expect.poll(() => nodeOverflow(page, top)).toBeLessThan(0);
    expect(await evalCy<boolean>(page, (cy) => cy.animated())).toBe(true);
    await pickType(page, top);
    await settleMove(page);
    await closeTypeSheet(page);
    await expect.poll(async () => Math.abs((await schemaView(page)).y - fresh.y)).toBeLessThanOrEqual(0.5);
  });

  test('큰 모델을 채우는 중 배치와 맞춤 사이에 시트가 열려도 시트에 맞춘 줄 간격으로 처음 화면을 맞춘다 (WD-1781)', async ({
    authenticatedPage: page,
  }) => {
    // 첫 배치가 끝난 바로 그 자리에서 타입을 눌러 시트를 열고, 뒤이은 첫 화면 맞춤 순간의 줄 간격을 적는다.
    // 나중의 크기 변경 맞춤이 결과를 가리므로, 끝난 화면이 아니라 그 순간 값을 본다.
    await page.addInitScript(() => {
      const win = window as unknown as Record<string, unknown>;
      let hooked: unknown;
      // 개발 모드는 인스턴스를 두 번 만들므로(StrictMode) 프레임마다 보고 새 인스턴스에 건다. 채우기는 여러 프레임에 걸쳐 배치보다 먼저 걸린다.
      const hook = () => {
        if (win.__gapBefore === undefined) requestAnimationFrame(hook);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const cy = win.__ontologySchemaCy as any;
        if (!cy || cy === hooked) return;
        hooked = cy;
        const gap = () => {
          const ys = cy.nodes().map((n: { position(axis: string): number }) => n.position('y'));
          return Math.max(...ys) - Math.min(...ys);
        };
        const onLayout = () => {
          if (cy.nodes().empty()) return;
          cy.off('layoutstop', onLayout);
          win.__gapBefore = gap();
          document.querySelector<HTMLElement>('[role="group"][aria-label^="지식 모델 타입"] [data-graph-item]')!.click();
          cy.one('viewport', () => {
            win.__sheetOpened = document.querySelector('[data-testid="type-detail-panel"]') !== null;
            win.__gapAtFit = gap();
          });
        };
        cy.on('layoutstop', onLayout);
      };
      requestAnimationFrame(hook);
    });
    // 점진 채우기를 타는 크기(40개 이상)의 두 줄 모델
    await openSchemaModel(page, twoRowSchema(45));
    const read = () =>
      page.evaluate(() => {
        const w = window as unknown as Record<string, number | boolean | undefined>;
        return { opened: w.__sheetOpened, before: w.__gapBefore as number, atFit: w.__gapAtFit as number };
      });
    await expect.poll(async () => (await read()).atFit).toBeDefined();
    const { opened, before, atFit } = await read();
    expect(opened).toBe(true);
    expect(atFit).toBeLessThan(before * 0.9);
  });

  test('시트가 떠 있을 때 줄 간격을 시트 위로 남는 높이에 맞춰 좁히고, 닫으면 되돌린다 (WD-1781)', async ({
    authenticatedPage: page,
  }) => {
    // 두 줄짜리 모델 — 줄이 적을수록 캔버스 높이에 맞춰 간격이 벌어져, 시트 위에 맞추면 배율이 필요 이상으로 작아졌다.
    await openSchemaModel(page, twoRowSchema(2));
    // 두 줄의 간격(모델 좌표)
    const rowGap = () => evalCy<number>(page, (cy) => {
      const ys = cy.nodes().map((n: { position(axis: string): number }) => n.position('y'));
      return Math.max(...ys) - Math.min(...ys);
    });
    const full = await rowGap();
    await openFirstType(page);
    for (const height of [547, 350]) {
      await setAreaHeight(page, height);
      await expect.poll(rowGap).toBeLessThan(full * 0.7);
      await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);
    }
    await setAreaHeight(page, 547);
    await expect.poll(() => schemaOverflow(page)).toBeLessThanOrEqual(0.5);
    const compact = await rowGap();
    await closeTypeSheet(page);
    await expect.poll(rowGap).toBeGreaterThan(compact * 1.2);
  });

  test('낮은 창에서 배너와 시트가 있어도 타입 목록의 초점 항목이 다 보인다 (WD-1781)', async ({
    authenticatedPage: page,
  }) => {
    await openSchemaSheet(page);
    const list = page.getByRole('group', { name: /^지식 모델 타입/ });
    const items = list.locator('[data-graph-item]');
    // 높이가 넉넉하면 목록은 지금 자리(그래프 영역 위 끝 + 8px) 그대로다 — 배너를 덮지 않는다.
    await items.first().focus();
    const listTop = (await list.boundingBox())!.y;
    expect(Math.abs(listTop - (await page.getByTestId('schema-graph').boundingBox())!.y - 8)).toBeLessThanOrEqual(1);

    // 초점 항목이 목록 스크롤 상자를 벗어난 px, 목록이 시트·캔버스 영역 위 끝을 넘은 px 중 가장 큰 값(1 이하면 다 보인다).
    const hidden = (item: Locator) =>
      item.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const view = el.closest('ul')!.getBoundingClientRect();
        const group = el.closest('[role="group"]')!.getBoundingClientRect();
        const sheet = document.querySelector('[data-testid="type-detail-panel"]')!.getBoundingClientRect();
        const area = document.querySelector('[data-testid="instance-graph-panel"]')!.getBoundingClientRect();
        // 자리는 맞아도 배너·시트에 덮이거나 잘렸으면 그 점에 다른 요소가 잡힌다.
        const covered = (y: number) => !el.closest('[role="group"]')!.contains(document.elementFromPoint(box.left + box.width / 2, y));
        if (covered(box.top + box.height / 2) || covered(group.top + 2)) return Infinity;
        return Math.max(view.top - box.top, box.bottom - view.bottom, group.bottom - sheet.top, area.top - group.top);
      });
    for (const height of [350, 270]) {
      await setAreaHeight(page, height);
      await items.first().focus();
      await expect.poll(() => hidden(items.first())).toBeLessThanOrEqual(1);
      await page.keyboard.press('End');
      await expect(items.last()).toBeFocused();
      await expect.poll(() => hidden(items.last())).toBeLessThanOrEqual(1);
    }
  });
});

test.describe('페이지 제목(WD-813) @layout', () => {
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

  /** 지식 모델 탭에서 「새 온톨로지」 대화상자를 열고 도메인 칸과 대화상자를 돌려준다. */
  async function openDialog(page: Page) {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 온톨로지' }));
    await page.getByRole('button', { name: '새 온톨로지' }).click();
    const dialog = page.getByTestId('ontology-create-dialog');
    return { dialog, input: dialog.locator('#ontology-domain') };
  }

  test('한글 조합 중 Enter 는 제출하지 않고, 조합이 끝난 Enter 는 한 번 제출한다 (WD-819) @input', async ({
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
});
