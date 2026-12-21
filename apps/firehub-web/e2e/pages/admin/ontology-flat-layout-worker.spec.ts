import type { Page } from '@playwright/test';

import type { GraphData } from '@/types/ontology';

import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * (WD-1686·WD-1687) 그래프 탐색 평탄 euler 배치를 Web Worker 로 옮기고, 요소 추가·드러내기를 청크로 쪼갠 변경의 E2E 측정·동작 spec.
 *
 * - 워커 경로 표식: 워커가 결과를 낸 횟수(window.__ontologyEulerWorkerRuns, E2E/DEV 빌드 전용)가 1 이상이어야 한다.
 *   E2E_SERVER=preview 로 돌리면 운영 번들(vite build)에서 워커 청크가 실제로 만들어져 도는지까지 확인된다.
 * - 배치 중 입력(WD-1687): 「배치 중…」 표시가 떠 있는 동안 이름 검색에 친 글자가 배치가 끝나기 전에 반영되는지(inputAt < hiddenAt, 200노드)를
 *   단언한다. 요소 추가·드러내기가 청크로 프레임을 양보하므로 입력이 끼어들 수 있다. 배치 뒤 노드 수·대기 클래스·뷰포트 fit 도 단언한다.
 * - 측정: CPU 4x 에서 지식 모델 → 그래프 탐색 이동 클릭부터 배치 표시가 내려갈 때까지의 최대 long task 를
 *   test.info().annotations 에 남긴다. 시간 단언은 기기 편차가 커서 하지 않고(워커 표식·입력 반영만 단언), 워커 사용 전/후는
 *   addInitScript 로 window.Worker 를 지워(= 동기 배치로 대체되는 환경) 같은 spec 에서 두 모드로 잰다.
 */

/** 그래프 모양: 6개 타입에 노드를 고르게 나누고, 타입을 가로지르는 관계를 edgeCount 개 건다(결정적). */
function createFlatGraph(nodeCount: number, edgeCount: number): GraphData {
  const types = ['Incident', 'Damage', 'Cause', 'Building', 'Equipment', 'Regulation'];
  const nodes = Array.from({ length: nodeCount }, (_, i) => ({
    key: `wd1686-${i}`,
    type: types[i % types.length],
    name: `노드 ${i}`,
    sourceChunkCount: 1,
    schemaVersion: 1,
    ontologyId: 1,
  }));
  const edges = Array.from({ length: edgeCount }, (_, i) => ({
    subjectKey: nodes[i % nodeCount].key,
    type: 'RELATES_TO',
    objectKey: nodes[(i * 7 + 13) % nodeCount].key,
  }));
  return { nodes, edges };
}

// 페이지 안에서 채우는 기록(「배치 중…」 표시 시각·입력 시각·long task).
type Record1686 = {
  shownAt?: number;
  hiddenAt?: number;
  inputAt?: number;
  longTasks: Array<{ startTime: number; duration: number }>;
};
type Win1686 = Window & { __wd1686: Record1686; __ontologyEulerWorkerRuns?: number };

/** 페이지 스크립트보다 먼저 long task 관측자를 걸고, noWorker 면 Worker 를 지워 동기 배치 환경으로 만든다. */
async function installProbes(page: Page, noWorker: boolean) {
  await page.addInitScript((disableWorker: boolean) => {
    if (disableWorker) Object.defineProperty(window, 'Worker', { value: undefined, configurable: true });
    const rec: Record1686 = { longTasks: [] };
    (window as unknown as Win1686).__wd1686 = rec;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) rec.longTasks.push({ startTime: e.startTime, duration: e.duration });
    }).observe({ type: 'longtask', buffered: true });
    // 이름 검색에 글자가 반영된(input 이벤트) 첫 시각.
    document.addEventListener('input', () => (rec.inputAt ??= performance.now()), true);
    // 배치 표시가 붙은/떨어진 시각 — 메인 스레드가 막히면 Playwright 폴링이 끼어들 수 없어 페이지 안에서 잰다.
    // 문서가 만들어지는 시점엔 body 가 없을 수 있어 DOMContentLoaded 뒤에 관찰을 시작한다.
    document.addEventListener('DOMContentLoaded', () => {
      new MutationObserver(() => {
        const el = document.querySelector('[data-testid="instance-graph-laying-out"]');
        if (el && rec.shownAt === undefined) rec.shownAt = performance.now();
        // 배치 중 입력으로 필터가 바뀌면 배치가 처음부터 다시 돌아 표시가 잠깐 내려갔다 다시 뜬다 — 마지막으로 내려간 시각만 센다.
        if (el) rec.hiddenAt = undefined;
        if (!el && rec.shownAt !== undefined && rec.hiddenAt === undefined) rec.hiddenAt = performance.now();
      }).observe(document.body, { childList: true, subtree: true });
    });
  }, noWorker);
}

/** 지식 모델 화면을 연 뒤 4x CPU 스로틀을 걸고, 사이드바 「그래프 탐색」 이동 클릭 → 배치 표시가 내려갈 때까지를 잰다. */
async function runScenario(page: Page, graph: GraphData, noWorker: boolean, typeWhileLayout: boolean) {
  await installProbes(page, noWorker);
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, graph);
  await page.goto('/knowledge-graph/model');
  await expect(page.getByTestId('schema-graph')).toBeVisible();
  await page.waitForTimeout(1000);

  // 스로틀은 준비가 끝난 뒤에 건다 — 로딩까지 느려져 타임아웃이 나는 것을 피한다.
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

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
  await expect.poll(() => page.evaluate(() => (window as unknown as Win1686).__wd1686.hiddenAt !== undefined), { timeout: 60_000 }).toBe(true);
  // 표시가 다시 뜨지 않고(마지막 배치 끝) 대기 클래스 요소가 모두 드러날 때까지 기다린다 — 고정 시간에 기대지 않는다.
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __ontologyCy: { elements: (s: string) => { length: number } } }).__ontologyCy.elements('.layout-pending').length), { timeout: 30_000 })
    .toBe(0);

  const result = await page.evaluate((since: number) => {
    const w = window as unknown as Win1686;
    const rec = w.__wd1686;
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
      const r = await runScenario(page, createFlatGraph(c.nodes, c.edges), false, c.nodes >= 200);
      test.info().annotations.push({ type: 'worker-mode', description: JSON.stringify(r) });
      console.log(`WD1686_PERF worker ${c.name} ${JSON.stringify(r)}`);
      // 워커 경로 표식 — 운영 번들(preview)에서 워커 청크가 실제로 만들어져 결과를 냈다.
      expect(r.workerRuns, '워커가 결과를 내지 않았다(동기 배치로 대체됐거나 워커 번들 실패)').toBeGreaterThanOrEqual(1);
      if (c.nodes >= 200) {
        // 입력 글자가 배치가 끝나기 전에 반영됐다(WD-1687 청크화로 메인 스레드가 프레임마다 양보한다).
        expect(r.inputAt, '입력 이벤트가 기록되지 않았다').not.toBeNull();
        expect(r.inputAt!, `입력(${Math.round(r.inputAt!)})이 배치 끝(${Math.round(r.hiddenAt!)}) 뒤에 반영됐다`).toBeLessThan(r.hiddenAt!);
        // 배치 뒤 최종 상태: 노드 수, 대기 클래스 요소 0개, 뷰포트가 보일 요소에 fit(32) 한 값과 같다.
        // (이름 검색 '1' 이 걸려 있으므로 이름에 1 이 들어간 노드 수가 보이는 노드 수다.)
        const visibleCount = Array.from({ length: c.nodes }, (_, i) => `노드 ${i}`).filter((n) => n.includes('1')).length;
        await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(visibleCount));
        const final = await page.evaluate(() => {
          const cy = (window as unknown as { __ontologyCy?: any }).__ontologyCy; // eslint-disable-line @typescript-eslint/no-explicit-any
          const pending = cy.elements('.layout-pending').length;
          const before = { zoom: cy.zoom(), pan: cy.pan() };
          cy.fit(cy.elements().not('.filtered-out'), 32);
          return { pending, before, after: { zoom: cy.zoom(), pan: cy.pan() } };
        });
        expect(final.pending, '배치 대기 클래스 요소가 남았다').toBe(0);
        expect(final.before.zoom).toBeCloseTo(final.after.zoom, 5);
        expect(final.before.pan.x).toBeCloseTo(final.after.pan.x, 3);
        expect(final.before.pan.y).toBeCloseTo(final.after.pan.y, 3);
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
});
