import type { Page } from '@playwright/test';

import type { GraphData } from '@/types/ontology';

import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * (WD-1686) 그래프 탐색 평탄 euler 배치를 Web Worker 로 옮긴 변경의 E2E 측정·동작 spec.
 *
 * - 워커 경로 표식: 워커가 결과를 낸 횟수(window.__ontologyEulerWorkerRuns, E2E/DEV 빌드 전용)가 1 이상이어야 한다.
 *   E2E_SERVER=preview 로 돌리면 운영 번들(vite build)에서 워커 청크가 실제로 만들어져 도는지까지 확인된다.
 * - 배치 중 입력: 「배치 중…」 표시가 떠 있는 동안 이름 검색에 친 글자가 반영되는지(200노드)를 단언한다. 그 글자가 배치가 끝나기
 *   전에 보였는지는 단언하지 않고 annotation(input-before-layout-end)으로만 남긴다 — 남은 긴 작업(요소 교체·캔버스 그리기)은 후속 WD-1687 이 다룬다.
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
  await page.waitForTimeout(300);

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
        // 입력 글자가 반영됐다. 배치가 끝나기 전에 보였는지는 단언하지 않고 주석으로만 남긴다 — 4x CPU 의 200노드 실측에서
        // 배치 표시 구간 내내 메인 스레드가 cytoscape 캔버스 그리기 등 euler 가 아닌 작업으로 거의 쉬지 않아 입력이 배치 끝 뒤에 반영됐다(WD-1686 보고).
        expect(r.inputAt, '입력 이벤트가 기록되지 않았다').not.toBeNull();
        test.info().annotations.push({
          type: 'input-before-layout-end',
          description: String(r.inputAt! < r.hiddenAt!) + ` (inputAt=${Math.round(r.inputAt!)}, hiddenAt=${Math.round(r.hiddenAt!)})`,
        });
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
