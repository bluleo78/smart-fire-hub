import type { Page } from '@playwright/test';

import type { GraphData } from '@/types/ontology';

import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import {
  createPerfGraph,
  expectChunked,
  FIT_PADDING,
  type GraphPerfWindow,
  installChunkProbe,
  installGraphPerfProbe,
  readChunks,
} from '../../fixtures/graph-perf';

/**
 * (WD-1686·WD-1687) 그래프 탐색 평탄 euler 배치를 Web Worker 로 옮기고, 요소 추가·드러내기를 청크로 쪼갠 변경의 E2E 측정·동작 spec.
 *
 * - 워커 경로 표식: 워커가 결과를 낸 횟수(window.__ontologyEulerWorkerRuns, E2E/DEV 빌드 전용)가 1 이상이어야 한다.
 *   E2E_SERVER=preview 로 돌리면 운영 번들(vite build)에서 워커 청크가 실제로 만들어져 도는지까지 확인된다.
 * - 배치 중 입력(WD-1687): 「배치 중…」 표시가 떠 있는 동안 이름 검색에 친 글자가 배치가 끝나기 전에 반영되는지(inputAt < hiddenAt, 200노드)를
 *   단언한다. 요소 추가·드러내기가 청크로 프레임을 양보하므로 입력이 끼어들 수 있다. 필터가 적용된 뒤에는 대기 요소 0개와
 *   보이는 노드가 모두 캔버스 안에 있음을 단언한다.
 * - 화면 맞춤(WD-1766): 입력 없이 배치가 끝나면 뷰포트가 전체 그래프에 fit(48) 한 값과 같다. 검색어는 useDeferredValue 로 미뤄져
 *   배치 마감 뒤에 적용될 수 있고 그때는 보던 화면을 그대로 두므로(설계), 「뷰포트 = 필터된 요소의 fit」은 단언하지 않는다.
 * - 청크 크기(WD-1766): 200노드 워커 시험은 한 동기 구간에 추가한 요소 수·드러낸 노드 수가 앱의 청크 크기 이하인지 개수로 단언한다.
 * - 측정: CPU 4x 에서 지식 모델 → 그래프 탐색 이동 클릭부터 배치 표시가 내려갈 때까지의 최대 long task 를
 *   test.info().annotations 에 남긴다. 시간 단언은 기기 편차가 커서 하지 않고(입력 반영 순서만 단언), 워커 사용 전/후는
 *   addInitScript 로 window.Worker 를 지워(= 동기 배치로 대체되는 환경) 같은 spec 에서 두 모드로 잰다.
 */

/** 그래프 모양: 6개 타입에 노드를 고르게 나누고, 타입을 가로지르는 관계를 edgeCount 개 건다(결정적, createPerfGraph). */
const createFlatGraph = (nodeCount: number, edgeCount: number) =>
  createPerfGraph(nodeCount, edgeCount, {
    types: ['Incident', 'Damage', 'Cause', 'Building', 'Equipment', 'Regulation'],
    keyPrefix: 'wd1686',
  });

/** 캔버스 검사에 쓰는 cytoscape 최소 형태. */
type CyNode = { renderedBoundingBox: () => { x1: number; y1: number; x2: number; y2: number } };
type CyNodes = {
  length: number;
  filter: (fn: (n: CyNode) => boolean) => CyNodes;
  boundingBox: (o: { includeLabels: boolean }) => object;
};
type CyEles = { length: number; not: (selector: string) => CyNodes };
type CyLike = {
  nodes: () => CyEles;
  elements: (selector?: string) => CyEles;
  width: () => number;
  height: () => number;
  zoom: () => number;
  pan: () => { x: number; y: number };
  fit: (target: object, padding: number) => void;
};
type CyWindow = Window & { __ontologyCy: CyLike };

/**
 * 캔버스의 지금 상태 — 보이는(필터에 안 걸린) 노드 수, 배치 대기 요소 수, 배치 표시 여부, 캔버스 밖으로 1px 넘게 나간 보이는 노드 수.
 */
const canvasState = (page: Page) =>
  page.evaluate(() => {
    const cy = (window as unknown as CyWindow).__ontologyCy;
    const visible = cy.nodes().not('.filtered-out');
    const outside = visible.filter((n) => {
      const b = n.renderedBoundingBox();
      return b.x1 < -1 || b.y1 < -1 || b.x2 > cy.width() + 1 || b.y2 > cy.height() + 1;
    });
    return {
      visible: visible.length,
      pending: cy.elements('.layout-pending').length,
      layingOut: document.querySelector('[data-testid="instance-graph-laying-out"]') !== null,
      outside: outside.length,
    };
  });

/** 지식 모델 화면을 연 뒤 CPU 스로틀(기본 4x)을 걸고, 사이드바 「그래프 탐색」 이동 클릭 → 배치 표시가 내려갈 때까지를 잰다. */
async function runScenario(page: Page, graph: GraphData, noWorker: boolean, typeWhileLayout: boolean, throttle = 4) {
  // 페이지 스크립트보다 먼저 long task·표시·입력 관측자를 걸고, noWorker 면 Worker 를 지워 동기 배치 환경으로 만든다.
  await installGraphPerfProbe(page, { noWorker });
  // 처음부터 센 최댓값을 읽는다 — 지식 모델 화면에는 아직 인스턴스 그래프의 cy 가 없어 resetChunks 는 부르지 않는다.
  await installChunkProbe(page);
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, graph);
  await page.goto('/knowledge-graph/model');
  await expect(page.getByTestId('schema-graph')).toBeVisible();
  await page.waitForTimeout(1000);

  // 스로틀은 준비가 끝난 뒤에 건다 — 로딩까지 느려져 타임아웃이 나는 것을 피한다.
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: throttle });

  const clickAt = await page.evaluate(() => performance.now());
  await page.getByRole('link', { name: '그래프 탐색' }).click();

  if (typeWhileLayout) {
    // 검색 입력이 생기는 즉시(배치 표시가 뜨기 전후) 글자를 친다 — 표시가 뜬 뒤에야 치면 Playwright 왕복이 막힌 메인 스레드에 걸려
    // 늦어진다. 입력 반영 시각은 init script 의 input 리스너(capture)가 페이지 안에서 기록한다.
    const search = page.getByPlaceholder('이름 검색');
    await search.waitFor({ state: 'visible', timeout: 30_000 });
    await search.pressSequentially('1');
    await expect(search).toHaveValue('1');
  }

  // 배치가 끝나(표시가 내려가) 노드가 전량(검색 입력 시엔 필터된 수) 그려질 때까지 기다린다.
  await expect(page.getByTestId('instance-graph')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as GraphPerfWindow).__graphPerf.hiddenAt !== undefined), { timeout: 60_000 }).toBe(true);
  // 표시가 다시 뜨지 않고(마지막 배치 끝) 대기 클래스 요소가 모두 드러날 때까지 기다린다 — 고정 시간에 기대지 않는다.
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __ontologyCy: { elements: (s: string) => { length: number } } }).__ontologyCy.elements('.layout-pending').length), { timeout: 30_000 })
    .toBe(0);

  const result = await page.evaluate((since: number) => {
    const w = window as unknown as GraphPerfWindow;
    const rec = w.__graphPerf;
    const end = rec.hiddenAt ?? performance.now();
    const inRange = rec.longTasks.filter((t) => t.startTime >= since && t.startTime <= end);
    return {
      workerRuns: w.__ontologyEulerWorkerRuns ?? 0,
      shownAt: rec.shownAt ?? null,
      hiddenAt: rec.hiddenAt ?? null,
      inputAt: rec.inputAt ?? null,
      longTaskMax: Math.round(Math.max(0, ...inRange.map((t) => t.duration))),
      // 배치 표시 구간(shownAt~hiddenAt) 안에서 시작한 long task 만의 최대·합 — 이동·마운트 비용을 뺀 배치 비용
      layoutLongTaskMax: Math.round(Math.max(0, ...inRange.filter((t) => rec.shownAt != null && t.startTime >= rec.shownAt).map((t) => t.duration))),
      layoutLongTaskSum: Math.round(inRange.filter((t) => rec.shownAt != null && t.startTime >= rec.shownAt).reduce((s, t) => s + t.duration, 0)),
      tasks: inRange.map((t) => [Math.round(t.startTime), Math.round(t.duration)]),
      longTaskSum: Math.round(inRange.reduce((s, t) => s + t.duration, 0)),
      layoutMs: rec.shownAt != null && rec.hiddenAt != null ? Math.round(rec.hiddenAt - rec.shownAt) : null,
    };
  }, clickAt);
  // 재는 것이 끝났으니 스로틀을 푼다 — 뒤의 상태 확인까지 느리게 돌 까닭이 없다.
  await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  return result;
}

const CASES: Array<{ name: string; nodes: number; edges: number }> = [
  { name: '200노드·300관계', nodes: 200, edges: 300 },
  { name: '50노드·60관계', nodes: 50, edges: 60 },
];

// 판정 근거(WD-1435): 실제 브라우저의 Web Worker 번들·PerformanceObserver(long task)·메인 스레드 응답성을 재는 측정이라 happy-dom 에서 잴 수 없다 — E2E 유지(@layout).
test.describe('그래프 탐색 평탄 배치 워커 (WD-1686)', { tag: '@layout' }, () => {
  for (const c of CASES) {
    test(`${c.name} — 워커 경로를 타고, 배치 중 친 입력이 반영된다 (4x CPU 측정)`, async ({ authenticatedPage: page }) => {
      test.setTimeout(120_000);
      // (WD-1766) 200노드는 기본 화면(1280×720)에서 맞춤 배율이 0.22 안팎이라 cy 의 최소 배율 0.2 에 걸릴 수 있다. 걸리면 맞춤이 덜 되어
      // 아래 「보이는 노드가 캔버스 밖에 없다」가 엉뚱한 까닭으로 실패하므로 화면을 넓혀 여유를 둔다.
      if (c.nodes >= 200) await page.setViewportSize({ width: 1600, height: 1000 });
      const r = await runScenario(page, createFlatGraph(c.nodes, c.edges), false, c.nodes >= 200);
      test.info().annotations.push({ type: 'worker-mode', description: JSON.stringify(r) });
      console.log(`WD1686_PERF worker ${c.name} ${JSON.stringify(r)}`);
      // 워커 경로 표식 — 운영 번들(preview)에서 워커 청크가 실제로 만들어져 결과를 냈다.
      expect(r.workerRuns, '워커가 결과를 내지 않았다(동기 배치로 대체됐거나 워커 번들 실패)').toBeGreaterThanOrEqual(1);
      if (c.nodes >= 200) {
        // 입력 글자가 배치가 끝나기 전에 반영됐다(WD-1687 청크화로 메인 스레드가 프레임마다 양보한다).
        expect(r.inputAt, '입력 이벤트가 기록되지 않았다').not.toBeNull();
        expect(r.inputAt!, `입력(${Math.round(r.inputAt!)})이 배치 끝(${Math.round(r.hiddenAt!)}) 뒤에 반영됐다`).toBeLessThan(r.hiddenAt!);
        // 배치 뒤 최종 상태. 이름 검색 '1' 이 걸려 있으므로 이름에 1 이 들어간 노드 수가 보이는 노드 수다.
        // (WD-1766) 검색어는 useDeferredValue 로 미뤄져 배치 중에 적용될 수도(다시 배치해 필터된 요소에 맞춘다),
        // 배치 마감 뒤에 적용될 수도(보던 전체 화면을 그대로 둔다) 있다. 둘 다 정상이라 뷰포트 값이 아니라
        // 어느 쪽이든 참이어야 하는 사용자 기준 — 대기 요소가 없고 보이는 노드가 모두 캔버스 안 — 을 단언한다.
        const visibleCount = Array.from({ length: c.nodes }, (_, i) => `노드 ${i}`).filter((n) => n.includes('1')).length;
        await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(visibleCount));
        // 필터가 캔버스에 닿고, 그로 인해 다시 도는 배치가 있다면 끝날 때까지 기다린다.
        // 60초인 까닭: 부하가 있으면 두 번째 배치(워커 계산·청크 추가·드러내기)가 통째로 한 번 더 돌 수 있다.
        await expect
          .poll(async () => {
            const state = await canvasState(page);
            return `${state.visible}/${state.pending}/${state.layingOut}`;
          }, { timeout: 60_000 })
          .toBe(`${visibleCount}/0/false`);
        expect((await canvasState(page)).outside, '보이는 노드가 캔버스 밖에 있다').toBe(0);
        expectChunked(await readChunks(page), { revealed: true });
      }
    });

    test(`${c.name} — (비교용) Worker 가 없으면 동기 배치로 대체되어 그래프가 그려진다`, async ({ authenticatedPage: page }) => {
      test.setTimeout(120_000);
      const r = await runScenario(page, createFlatGraph(c.nodes, c.edges), true, false);
      test.info().annotations.push({ type: 'sync-mode', description: JSON.stringify(r) });
      console.log(`WD1686_PERF sync ${c.name} ${JSON.stringify(r)}`);
      expect(r.workerRuns).toBe(0);
      await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(c.nodes));
    });
  }

  test('200노드 — 배치가 끝나면 화면이 전체 그래프에 맞춰진다', async ({ authenticatedPage: page }) => {
    test.setTimeout(120_000);
    // 위 입력 시험과 같은 까닭으로 넓힌다 — 최소 배율에 걸리면 앱과 시험의 맞춤이 똑같이 잘려 아래 비교가 헛되이 통과한다.
    await page.setViewportSize({ width: 1600, height: 1000 });
    // 시간을 재지 않으므로 스로틀을 걸지 않는다.
    const r = await runScenario(page, createFlatGraph(200, 300), false, false, 1);
    expect(r.workerRuns, '워커가 결과를 내지 않았다(동기 배치로 대체됐거나 워커 번들 실패)').toBeGreaterThanOrEqual(1);
    const state = await canvasState(page);
    expect(state.visible).toBe(200);
    expect(state.outside, '노드가 캔버스 밖에 있다').toBe(0);
    // (WD-1766) 입력이 없으면 처음 화면은 전체 보기와 같아야 한다 — 다시 fit 해도 zoom·pan 이 바뀌지 않는다.
    const { before, after } = await page.evaluate((padding: number) => {
      const cy = (window as unknown as CyWindow).__ontologyCy;
      const view = () => ({ zoom: cy.zoom(), pan: { ...cy.pan() } });
      const before = view();
      // (WD-1826) 탐색의 「전체 보기」는 이름을 뺀 경계 상자에 맞춘다 — 같은 기준으로 다시 맞춘다.
      cy.fit(cy.elements().not('.filtered-out').boundingBox({ includeLabels: false }), padding);
      return { before, after: view() };
    }, FIT_PADDING);
    // 이름을 뺀 맞춤은 배율 1 이하에서만 성립한다(1 을 넘으면 앱이 이름까지 넣어 맞춘다).
    expect(before.zoom).toBeLessThanOrEqual(1);
    expect(before.zoom).toBeCloseTo(after.zoom, 5);
    expect(before.pan.x).toBeCloseTo(after.pan.x, 3);
    expect(before.pan.y).toBeCloseTo(after.pan.y, 3);
    expectChunked(await readChunks(page), { revealed: true });
  });
});
