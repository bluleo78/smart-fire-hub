/**
 * AI 전체 화면 — 다녀와도 그림이 그대로 E2E (WD-1786)
 *
 * 전체 화면인 동안 본문은 지워지지 않고 숨어 크기가 0 이 된다. 그때 그래프가 화면에 다시 맞추거나 가상 표가 행 높이를 0 으로 재면
 * 돌아왔을 때 배율·스크롤이 달라진다. 실제 배치 크기가 있어야 재현되므로 happy-dom 이 아니라 여기서 본다.
 * 데이터가 그대로일 때의 흐름은 같다 — 사이드 패널을 연 상태에서 값을 읽고 → 전체 화면 → 400ms 이상 머문 뒤 Esc → 다시 400ms 뒤 값이 같다.
 * 숨은 동안 데이터·테마가 바뀌는 경우는, 돌아온 모습이 보이는 채 같은 일을 겪은 모습과 같은지 견준다.
 */

import type { Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { createColumn, createDatasetDetail } from '../../factories/dataset.factory';
import { createLargeOntologySchema, createOntologyGraph, createOntologySchema } from '../../factories/ontology.factory';
import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { chatInput, chip, fullscreenMarker, mockSessions } from '../../fixtures/ai-fullscreen';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { mainScroller } from '../../fixtures/main-scroll';
import { setBrowserOnline } from '../../fixtures/permissions-offline.fixture';
import { grantPipelinePermissions } from '../../fixtures/pipeline.fixture';
import { markReusedPageDirty } from '../../fixtures/reuse-app';
import { evalCy, waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/** 크기 변화 뒤의 맞춤 디바운스(150ms)·측정이 끝날 때까지 머무는 시간 — 「아무것도 바뀌지 않음」을 보는 창이라 고정 시간을 쓴다 */
const SETTLE_MS = 400;

/** 사이드 패널을 열고 본문 폭이 바뀐 것이 자리 잡을 때까지 기다린다 */
async function openSidePanel(page: Page) {
  await chip(page).click();
  await chatInput(page).waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(SETTLE_MS);
}

/** 사이드 → 전체 화면 → Esc 로 돌아온다 */
async function roundTrip(page: Page) {
  await chip(page).click();
  await fullscreenMarker(page).waitFor({ state: 'visible', timeout: 5_000 });
  await expect(mainScroller(page)).toBeHidden();
  await page.waitForTimeout(SETTLE_MS);
  await page.keyboard.press('Escape');
  await expect(mainScroller(page)).toBeVisible();
  await page.waitForTimeout(SETTLE_MS);
}

/** 캔버스 모습 — 노드의 화면 안 여부와, 노드 중심 기준의 모델 좌표(배치 모양) */
interface CanvasShape {
  width: number;
  zoom: number;
  pan: { x: number; y: number };
  outside: number;
  positions: Record<string, { x: number; y: number }>;
}

/** cytoscape 인스턴스(window 의 key)에서 지금 캔버스 모습을 읽는다 */
function readShape(page: Page, key: '__ontologySchemaCy' | '__ontologyCy'): Promise<CanvasShape> {
  return page.evaluate((k) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cy = (window as any)[k];
    const nodes = cy.nodes(':childless').toArray();
    const bb = cy.nodes(':childless').boundingBox({ includeLabels: false });
    const [width, height] = [cy.width(), cy.height()];
    const positions: Record<string, { x: number; y: number }> = {};
    let outside = 0;
    for (const n of nodes) {
      const r = n.renderedPosition();
      if (r.x < 0 || r.y < 0 || r.x > width || r.y > height) outside += 1;
      positions[n.id()] = { x: n.position('x') - (bb.x1 + bb.x2) / 2, y: n.position('y') - (bb.y1 + bb.y2) / 2 };
    }
    return { width, zoom: cy.zoom(), pan: { ...cy.pan() }, outside, positions };
  }, key);
}

/** 전체 화면으로 바꾸고, cytoscape 가 자체 관찰(100ms 디바운스)로 0 크기를 읽을 때까지 기다린다 */
async function enterFullscreen(page: Page, key: '__ontologySchemaCy' | '__ontologyCy') {
  await chip(page).click();
  await fullscreenMarker(page).waitFor({ state: 'visible', timeout: 5_000 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.waitForFunction((k) => (window as any)[k].width() === 0, key);
  // 누른 칩에 머무는 포인터가 툴팁을 띄우면 Escape 를 툴팁이 쓴다 — 치워 둔다
  await page.mouse.move(5, 500);
}

async function leaveFullscreen(page: Page) {
  await page.keyboard.press('Escape');
  await expect(mainScroller(page)).toBeVisible();
  await page.waitForTimeout(SETTLE_MS * 2);
}

/** 지식 모델 응답을 release 할 때까지 붙잡는다. hold 를 부르면 다음 요청부터 다시 붙잡는다 */
async function holdOntology(page: Page, schema: ReturnType<typeof createOntologySchema>) {
  let release!: () => void;
  let held!: Promise<void>;
  const hold = () => {
    held = new Promise<void>((resolve) => (release = resolve));
  };
  hold();
  await page.route(
    (url) => url.pathname === '/api/v1/ontology/1',
    async (route) => {
      await held;
      await route.fulfill({ json: schema });
    },
  );
  return { hold, release: () => release() };
}

/** 지식 모델 캔버스가 숨은 채(크기 0) 다 채워질 때까지 기다린다 */
async function waitForHiddenSchemaCanvas(page: Page) {
  await waitForSchemaCanvas(page);
  await expect.poll(() => evalCy(page, (cy) => cy.width())).toBe(0);
}

/** 새로 고치면 패널이 닫혀 캔버스가 넓다 — 견줄 화면도 같은 폭(패널 연 상태)으로 맞춘다 */
async function ensureSidePanel(page: Page, key: '__ontologySchemaCy' | '__ontologyCy', width: number) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = () => page.evaluate((k) => (window as any)[k].width(), key);
  if ((await read()) !== width) await chip(page).click();
  await expect.poll(read).toBe(width);
  await page.waitForTimeout(SETTLE_MS * 2);
}

/** 시스템 테마를 어둡게 바꾼다 — 요소 색이 바뀌어 지식 모델 캔버스를 다시 만들고 배치한다. 새 색이 실릴 때까지 기다린다 */
async function switchToDark(page: Page) {
  const color = () => evalCy(page, (cy) => String(cy.nodes()[0].data('text')));
  const light = await color();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(color).not.toBe(light);
}

/** 같은 데이터를 보이는 채로 그린 모습(visible)과 견준다 — 배치 모양·배율·위치와 화면 밖 노드 수가 같다 */
function expectSameShape(after: CanvasShape, visible: CanvasShape) {
  expect(after.width).toBe(visible.width);
  // 큰 그래프는 최소 배율에 걸려 보이는 채로도 일부가 화면 밖이므로 0 이 아니라 견줄 모습과 같은지 본다
  expect(after.outside).toBe(visible.outside);
  expect(Math.abs(after.pan.x - visible.pan.x)).toBeLessThanOrEqual(3);
  expect(Math.abs(after.pan.y - visible.pan.y)).toBeLessThanOrEqual(3);
  expect(Object.keys(after.positions).sort()).toEqual(Object.keys(visible.positions).sort());
  const off = Object.entries(visible.positions).map(([id, p]) =>
    Math.hypot(p.x - after.positions[id].x, p.y - after.positions[id].y),
  );
  expect(Math.max(...off)).toBeLessThanOrEqual(5);
  expect(Math.abs(after.zoom - visible.zoom)).toBeLessThanOrEqual(0.02);
}

/** 기본 6타입에 타입·관계를 더한 스키마 — 다른 세션이 지식 모델을 늘린 상황 */
function grownSchema() {
  const base = createOntologySchema();
  const added = Array.from({ length: 8 }, (_, i) => ({ ...base.entities[1], id: 101 + i, type: `Added${i}`, properties: [] }));
  return createOntologySchema({
    schemaVersion: 2,
    entities: [...base.entities, ...added],
    relations: [
      ...base.relations,
      ...added.map((e, i) => ({
        id: 101 + i,
        subject: 'Incident',
        relation: `HAS_${i}`,
        object: e.type,
        description: '',
        subjectTypeId: 1,
        objectTypeId: e.id,
      })),
    ],
  });
}

test.describe('AI 전체 화면 — 숨은 동안 바뀐 그래프 (WD-1786)', { tag: '@layout' }, () => {
  test('지식 모델 — 전체 화면에서 주기 재조회로 타입이 늘면 돌아와 보이는 채 그린 것과 같다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockSessions(page);
    await page.clock.install();
    await page.goto('/knowledge-graph/model');
    await waitForSchemaCanvas(page);
    await openSidePanel(page);
    await enterFullscreen(page, '__ontologySchemaCy');

    const grown = grownSchema();
    await mockApi(page, 'GET', '/api/v1/ontology/1', grown);
    await page.clock.fastForward(61_000);
    await page.waitForFunction(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (n) => (window as any).__ontologySchemaCy.nodes().length === n,
      grown.entities.length,
    );
    await page.waitForTimeout(SETTLE_MS);
    await leaveFullscreen(page);

    const after = await readShape(page, '__ontologySchemaCy');

    // 견줄 모습 — 같은 재조회를 보이는 채로 받는다(새로 고쳐 처음 스키마부터 다시)
    await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
    await page.reload();
    await waitForSchemaCanvas(page);
    await ensureSidePanel(page, '__ontologySchemaCy', after.width);
    await page.waitForTimeout(SETTLE_MS * 2);
    await mockApi(page, 'GET', '/api/v1/ontology/1', grown);
    await page.clock.fastForward(61_000);
    await page.waitForFunction(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (n) => (window as any).__ontologySchemaCy.nodes().length === n,
      grown.entities.length,
    );
    await page.waitForTimeout(SETTLE_MS * 2);
    expectSameShape(after, await readShape(page, '__ontologySchemaCy'));
  });

  test('지식 모델 — 첫 채우기(여러 작업)가 전체 화면에서 끝나도 돌아와 보이는 채 그린 것과 같다', async ({
    authenticatedPage: page,
  }) => {
    const large = createLargeOntologySchema(60, 0);
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockSessions(page);
    const ontology = await holdOntology(page, large);
    await page.goto('/knowledge-graph/model');
    // 스키마 응답 전에는 캔버스가 없다 — 전체 화면으로 바꾼 뒤에 응답을 풀어, 캔버스가 숨은 채 만들어지고 채워지게 한다
    await openSidePanel(page);
    await chip(page).click();
    await fullscreenMarker(page).waitFor({ state: 'visible', timeout: 5_000 });
    await page.mouse.move(5, 500);
    ontology.release();
    await waitForHiddenSchemaCanvas(page);
    await page.waitForTimeout(SETTLE_MS);
    await leaveFullscreen(page);

    const after = await readShape(page, '__ontologySchemaCy');

    // 견줄 모습 — 같은 첫 채우기를 보이는 채로 한다(패널을 연 뒤에 응답을 풀어 같은 폭에서 배치한다)
    ontology.hold();
    await page.reload();
    await openSidePanel(page);
    ontology.release();
    await waitForSchemaCanvas(page);
    await page.waitForTimeout(SETTLE_MS * 4);
    expectSameShape(after, await readShape(page, '__ontologySchemaCy'));
  });

  test('지식 모델 — 요소를 다 넣고 배치하기 전에 숨어도 돌아와 노드가 겹치지 않는다', async ({ authenticatedPage: page }) => {
    // Window.prototype 을 바꾸므로 앱 이어 쓰기(E2E_REUSE_APP)에서 다음 시험으로 새지 않게 새 문서로 열고 끝나면 버린다
    markReusedPageDirty(page);
    const large = createLargeOntologySchema(60, 0);
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockSessions(page);
    const ontology = await holdOntology(page, large);
    await page.goto('/knowledge-graph/model');
    await openSidePanel(page);
    // 누른 칩에 포인터가 3초 머물면 드롭다운이 뜨고 그동안은 칩 누름을 무시한다 — 채우기를 느리게 하므로 미리 치운다
    await page.mouse.move(5, 500);
    // 마지막 요소가 추가된 바로 그 순간(배치는 다음 페인트 뒤)에 전체 화면으로 바꾼다 — 밖에서 기다려서는 맞출 수 없는 한 칸이다.
    // 캔버스는 응답 뒤에 만들어지므로 window 에 실리는 순간에 건다.
    await page.evaluate(
      ([nodes, edges]) => {
        /* eslint-disable @typescript-eslint/no-explicit-any */
        let instance: any;
        // 개발 모드는 캔버스를 만들고 지운 뒤 다시 만든다 — 지울 때 함께 사라지지 않게 prototype 에 건다
        Object.defineProperty(Window.prototype, '__ontologySchemaCy', {
          configurable: true,
          get: () => instance,
          set: (cy: any) => {
            instance = cy;
            let done = false;
            const add = cy.add.bind(cy);
            cy.add = (defs: unknown) => {
              const added = add(defs);
              // 느린 기기처럼 추가마다 메인 스레드를 잡아, 캔버스를 만들 때 예약한 화면 맞춤(150ms)이 채우는 도중에 끝나게 한다.
              // 남아 있으면 돌아왔을 때 다른 길(다시 맞춤)로 가서 이 시점을 보지 못한다.
              const until = performance.now() + 60;
              while (performance.now() < until);
              if (done || cy.nodes().length !== nodes || cy.edges().length !== edges) return added;
              done = true;
              document.querySelector<HTMLElement>('[aria-label^="AI 상태"]')!.click();
              // cytoscape 는 크기 변화를 100ms 뒤에 읽는다. 느린 기기처럼 배치가 그 뒤에 돌게 하는 대신 지금 읽게 한다
              // (React 가 숨김을 반영하는 마이크로태스크 다음).
              queueMicrotask(() => cy.resize());
              return added;
            };
          },
        });
      },
      [large.entities.length, large.relations.length],
    );
    ontology.release();
    // 채우기를 일부러 느리게 했으므로 넉넉히 기다린다
    await fullscreenMarker(page).waitFor({ state: 'visible', timeout: 15_000 });
    await waitForHiddenSchemaCanvas(page);
    await page.waitForTimeout(SETTLE_MS);
    await leaveFullscreen(page);

    const after = await readShape(page, '__ontologySchemaCy');

    // 견줄 모습 — 같은 첫 채우기를 보이는 채로 한다
    ontology.hold();
    await page.reload();
    await openSidePanel(page);
    ontology.release();
    await waitForSchemaCanvas(page);
    await page.waitForTimeout(SETTLE_MS * 4);
    expectSameShape(after, await readShape(page, '__ontologySchemaCy'));
  });

  test('그래프 탐색 — 전체 화면에서 재연결 재조회로 노드가 늘면 돌아와 모두 화면 안에 보인다', async ({
    authenticatedPage: page,
  }) => {
    const base = createOntologyGraph();
    const added = Array.from({ length: 30 }, (_, i) => ({ ...base.nodes[0], key: `added-${i}`, name: `추가 ${i}` }));
    const grown = {
      ...base,
      nodes: [...base.nodes, ...added],
      edges: [
        ...base.edges,
        ...added.map((n, i) => ({ ...base.edges[0], subjectKey: base.nodes[i % base.nodes.length].key, objectKey: n.key })),
      ],
    };
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockSessions(page);
    await page.goto('/knowledge-graph/explore');
    const count = (n: number) =>
       
      page.waitForFunction((v) => (window as any).__ontologyCy?.nodes(':childless').length === v, n);
    await count(base.nodes.length);
    await openSidePanel(page);
    await enterFullscreen(page, '__ontologyCy');

    await mockOntologyGraph(page, grown);
    await setBrowserOnline(page, false);
    await setBrowserOnline(page, true);
    await count(grown.nodes.length);
    // 배치(워커·프레임 나눔)가 숨은 채 끝나기를 기다린다
    await page.waitForTimeout(SETTLE_MS * 4);
    await leaveFullscreen(page);

    const after = await readShape(page, '__ontologyCy');
    expect(after.width).toBeGreaterThan(0);
    expect(after.outside).toBe(0);
  });
});

test.describe('AI 전체 화면 — 그림 유지 (WD-1786)', { tag: '@layout' }, () => {
  test('지식 모델 그래프의 배율과 위치가 그대로다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockSessions(page);
    await page.goto('/knowledge-graph/model');
    await waitForSchemaCanvas(page);
    await openSidePanel(page);
    // 화면 맞춤과 다른 배율·위치로 바꿔야, 돌아와 다시 맞춘 것이 드러난다
    await evalCy(page, (cy) => {
      cy.zoom(cy.zoom() * 0.7);
      cy.panBy({ x: 60, y: 40 });
    });
    const read = () => evalCy(page, (cy) => ({ zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y, width: cy.width() }));
    const before = await read();

    await roundTrip(page);

    const after = await read();
    expect(after.width).toBeGreaterThan(0);
    expect(Math.abs(after.zoom - before.zoom)).toBeLessThanOrEqual(0.001);
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
  });

  test('지식 모델 — 숨은 동안 테마만 바뀌면 보던 배율·위치와 배치가 그대로다', async ({ authenticatedPage: page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockSessions(page);
    await page.goto('/knowledge-graph/model');
    await waitForSchemaCanvas(page);
    await openSidePanel(page);
    await evalCy(page, (cy) => {
      cy.zoom(cy.zoom() * 0.7);
      cy.panBy({ x: 60, y: 40 });
    });
    const before = await readShape(page, '__ontologySchemaCy');

    await enterFullscreen(page, '__ontologySchemaCy');
    await switchToDark(page);
    await page.waitForTimeout(SETTLE_MS);
    await leaveFullscreen(page);

    expectSameShape(await readShape(page, '__ontologySchemaCy'), before);
  });

  for (const [name, themeChanges] of [
    ['그냥 다녀와도', false],
    ['숨은 동안 테마가 바뀌어도', true],
  ] as const) {
    test(`지식 모델 — 좁은 화면에서 타입 상세 시트를 연 채 ${name} 배치·배율이 그대로고, 시트를 닫으면 전체 높이로 다시 맞는다`, async ({
      authenticatedPage: page,
    }) => {
      // 상세가 옆이 아니라 아래 시트로 뜨는 폭이다. 높이는 시트 위쪽에 맞춘 배율이 전체 배율보다 뚜렷이 작아지되(더 높으면 폭이 배율을
      // 정해 둘이 같다) 하한(0.2)에는 눌리지 않게 고른 값이다.
      const viewport = { width: 1100, height: 680 };
      await page.setViewportSize(viewport);
      await setupAdminAuth(page);
      await setupOntologyMocks(page);
      await mockSessions(page);
      await page.goto('/knowledge-graph/model');
      await waitForSchemaCanvas(page);
      await openSidePanel(page);
      await page.mouse.move(5, 500);
      await page.waitForTimeout(SETTLE_MS * 2);

      const sheet = page.getByTestId('type-detail-panel');
      const openSheet = async () => {
        await page.getByTestId('schema-graph-type-list').locator('[data-graph-item]').first().focus();
        await page.keyboard.press('Enter');
        await expect(sheet).toBeVisible();
        // 시트가 뜬 채 창 크기가 바뀌어야 시트가 가린 높이를 빼고 다시 배치한다(WD-1781) — 견줄 수 있게 처음 크기로 되돌린다
        for (const height of [viewport.height - 20, viewport.height]) {
          await page.setViewportSize({ ...viewport, height });
          await page.waitForTimeout(SETTLE_MS * 2);
        }
      };
      const closeSheet = async () => {
        await page.getByRole('button', { name: '상세 패널 닫기' }).click();
        await expect(sheet).toHaveCount(0);
        await page.waitForTimeout(SETTLE_MS * 2);
      };

      // 견줄 모습 — 전체 화면을 거치지 않고 시트를 여닫는다. 처음 배치는 사이드 패널을 열기 전의 넓은 폭에서 한 것이라 쓰지 않는다.
      await openSheet();
      await closeSheet();
      const full = await readShape(page, '__ontologySchemaCy');

      await openSheet();
      const above = await readShape(page, '__ontologySchemaCy');
      expect(above.zoom).toBeGreaterThan(0.201);
      expect(above.zoom).toBeLessThan(full.zoom - 0.05);

      await enterFullscreen(page, '__ontologySchemaCy');
      if (themeChanges) await switchToDark(page);
      await page.waitForTimeout(SETTLE_MS);
      await leaveFullscreen(page);

      await expect(sheet).toBeVisible();
      expectSameShape(await readShape(page, '__ontologySchemaCy'), above);

      await closeSheet();
      expectSameShape(await readShape(page, '__ontologySchemaCy'), full);
    });
  }

  test('파이프라인 편집기의 캔버스 위치·배율이 그대로고 노드가 보인다', async ({ authenticatedPage: page }) => {
    const steps = [
      createStep({ id: 1, name: '추출', stepOrder: 0 }),
      createStep({ id: 2, name: '적재', stepOrder: 1, dependsOnStepNames: ['추출'] }),
    ];
    await grantPipelinePermissions(page);
    await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps }));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
    await mockSessions(page);
    await page.goto('/pipelines/1');
    const nodes = page.locator('.react-flow__node');
    await expect(nodes).toHaveCount(steps.length);
    await openSidePanel(page);
    const viewport = page.locator('.react-flow__viewport');
    const read = () => viewport.evaluate((el) => (el as HTMLElement).style.transform);
    const before = await read();

    await roundTrip(page);

    expect(await read()).toBe(before);
    await expect(nodes.first()).toBeInViewport();
  });

  test('차트 화면의 차트 크기가 그대로다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(
      page,
      'POST',
      '/api/v1/analytics/queries/1/execute',
      createQueryResult({
        columns: ['category', 'amount'],
        rows: [
          { category: 'A', amount: 10 },
          { category: 'B', amount: 20 },
        ],
        totalRows: 2,
      }),
    );
    await mockSessions(page);
    await page.goto('/analytics/charts/new');
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    const surface = page.locator('.recharts-surface').first();
    await expect(surface).toBeVisible();
    await openSidePanel(page);
    const before = (await surface.boundingBox())!;

    await roundTrip(page);

    const after = (await surface.boundingBox())!;
    expect(after.width).toBeGreaterThan(0);
    expect(after.height).toBeGreaterThan(0);
    expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(1);
  });

  test('데이터 탭 표의 안쪽 스크롤 위치가 그대로다', async ({ authenticatedPage: page }) => {
    const detail = createDatasetDetail({
      id: 1,
      rowCount: 200,
      columns: [createColumn({ id: 1, columnName: 'name', displayName: '이름', dataType: 'TEXT' })],
    });
    await setupDatasetMocks(page);
    await mockApi(page, 'GET', '/api/v1/datasets/1', detail);
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
      columns: detail.columns,
      rows: Array.from({ length: 200 }, (_, i) => ({ _id: 1000 + i, name: `행 ${i + 1}` })),
      page: 0,
      size: 200,
      totalElements: 200,
      totalPages: 1,
    });
    await mockSessions(page);
    await page.goto('/data/datasets/1?tab=data');
    await expect(page.getByText('행 1', { exact: true })).toBeVisible();
    await openSidePanel(page);
    // 표를 감싼 안쪽 스크롤 상자 — main 은 이 탭에서 스크롤되지 않는다
    const scroller = page.locator('main table').locator('..');
    await scroller.evaluate((el) => {
      el.scrollTop = 1500;
    });
    await page.waitForTimeout(SETTLE_MS);
    const before = await scroller.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThanOrEqual(1000);

    await roundTrip(page);

    expect(Math.abs((await scroller.evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2);
  });

  test('폭을 바꾼 AI 패널로 다녀와도 패널 폭과 그래프 배율이 그대로다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockSessions(page);
    await page.goto('/knowledge-graph/model');
    await waitForSchemaCanvas(page);
    await openSidePanel(page);
    // 패널 폭이 기본값으로 돌아오면 본문 폭이 달라져 그래프를 다시 맞춘다 — 폭을 최대로 바꿔 두고 본다
    const handle = page.getByTestId('ai-side-panel-resize-handle');
    // 칩에 머문 포인터가 드롭다운을 띄우면 다음 칩 누름이 무시된다 — 치워 둔다
    await page.mouse.move(5, 500);
    await handle.focus();
    await page.keyboard.press('End');
    await page.waitForTimeout(SETTLE_MS * 2);
    await evalCy(page, (cy) => cy.zoom(cy.zoom() * 0.7));
    const read = () => evalCy(page, (cy) => ({ zoom: cy.zoom(), width: cy.width() }));
    const before = await read();

    await roundTrip(page);

    await expect(handle).toHaveAttribute('aria-valuenow', '600');
    const after = await read();
    expect(after.width).toBe(before.width);
    expect(Math.abs(after.zoom - before.zoom)).toBeLessThanOrEqual(0.001);
  });

  test('대시보드 위젯을 다시 만들지 않아 표 위젯의 스크롤이 그대로다', async ({ authenticatedPage: page }) => {
    const chart = createChart({ id: 1, name: '큰 표', chartType: 'TABLE', config: { xAxis: '', yAxis: [] } });
    const rows = Array.from({ length: 300 }, (_, i) => ({ n: i + 1, label: `row-${i + 1}` }));
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/dashboards/1',
      createDashboard({
        id: 1,
        widgets: [createWidget({ id: 11, chartId: 1, chartName: '큰 표', chartType: 'TABLE', width: 6, height: 4 })],
      }),
    );
    await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
    await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
      chart,
      queryResult: createQueryResult({ columns: ['n', 'label'], rows, totalRows: rows.length }),
    });
    await mockSessions(page);
    // 사이드 패널을 열고도 격자 배치(본문 640px 이상)가 되게 넓힌다 — 좁으면 처음부터 쌓기라 바뀌는 것이 없다
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/analytics/dashboards/1');
    await expect(page.getByRole('cell', { name: 'row-1', exact: true })).toBeVisible();
    await openSidePanel(page);
    await expect(page.getByTestId('dashboard-stacked')).toHaveCount(0);
    const scroller = page.locator('main table').locator('..');
    // 다시 만들어진 표와 가르려고 지금 DOM 에 표시를 남긴다
    await scroller.evaluate((el) => {
      el.setAttribute('data-kept', '');
      el.scrollTop = 2000;
    });
    await page.waitForTimeout(SETTLE_MS);
    const before = await scroller.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThanOrEqual(1000);

    await roundTrip(page);

    await expect(scroller).toHaveAttribute('data-kept', '');
    expect(Math.abs((await scroller.evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2);
  });

  test('데이터 탭 표를 옆으로 스크롤해 두고 다녀와도 열 폭과 가로 위치가 그대로다', async ({ authenticatedPage: page }) => {
    const names = ['alpha', 'beta', 'gamma'];
    const detail = createDatasetDetail({
      id: 1,
      rowCount: 5,
      columns: names.map((columnName, i) => createColumn({ id: i + 1, columnName, displayName: columnName, dataType: 'TEXT' })),
    });
    await setupDatasetMocks(page);
    await mockApi(page, 'GET', '/api/v1/datasets/1', detail);
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
      columns: detail.columns,
      rows: Array.from({ length: 5 }, (_, i) => ({ _id: 1000 + i, alpha: `행 ${i + 1}`, beta: 'b', gamma: 'c' })),
      page: 0,
      size: 200,
      totalElements: 5,
      totalPages: 1,
    });
    await mockSessions(page);
    await page.goto('/data/datasets/1?tab=data');
    await expect(page.getByText('행 1', { exact: true })).toBeVisible();
    await openSidePanel(page);
    // 첫 열을 끌어 넓혀 표가 가로로 넘치게 한다 — 나머지 열은 자동 폭으로 남는다
    const grip = page.locator('main th div[style*="col-resize"]').first();
    const box = (await grip.boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 502, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    const scroller = page.locator('main table').locator('..');
    await scroller.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    const read = () => scroller.evaluate((el) => ({ left: el.scrollLeft, width: el.scrollWidth }));
    const before = await read();
    expect(before.left).toBeGreaterThan(100);

    await roundTrip(page);

    const after = await read();
    expect(after.width).toBe(before.width);
    expect(Math.abs(after.left - before.left)).toBeLessThanOrEqual(1);
  });
});
