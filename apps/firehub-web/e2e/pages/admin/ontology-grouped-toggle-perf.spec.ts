import type { Page } from '@playwright/test';

import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { createPerfGraph, type GraphPerfWindow, installGraphPerfProbe } from '../../fixtures/graph-perf';

/**
 * (WD-1698) 그래프 탐색 「타입 묶기」 토글 성능 측정 spec — 노드 300·관계 240 에서 켜기·해제 때 long task·프레임 멈춤을 4x CPU 로 잰다.
 * 측정값뿐 아니라 동작도 단언한다 — 켜기 뒤 워커 계산 여부, 해제 뒤 평탄 화면 복원(노드 300·배치 대기 0), 묶기→해제→묶기 연타 뒤 마지막 상태.
 * 판정 근거(WD-1435): 실제 브라우저의 long task·프레임 간격 측정이라 happy-dom 에서 잴 수 없다 — E2E 유지(@layout).
 */

/** 캔버스 검사에 쓰는 cytoscape 최소 형태. */
type CyLike = { nodes: (sel?: string) => { length: number }; elements: (sel?: string) => { length: number } };
type ProbeWin = GraphPerfWindow & { __ontologyCy: CyLike };

/** 5개 타입에 노드 300개를 고르게 나누고 관계를 건다(결정적, createPerfGraph). */
const createGraph = (nodeCount: number, edgeCount: number) =>
  createPerfGraph(nodeCount, edgeCount, { types: ['Incident', 'Damage', 'Cause', 'Building', 'Equipment'], keyPrefix: 'wd1698' });

/** 캔버스 상태 — 전체 노드 수·접힌 묶음 수·배치 대기 요소 수·워커 실행 누계. */
const canvasState = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as ProbeWin;
    return {
      nodes: w.__ontologyCy.nodes().length,
      collapsed: w.__ontologyCy.nodes('.cy-expand-collapse-collapsed-node').length,
      pending: w.__ontologyCy.elements('.layout-pending').length,
      workerRuns: w.__ontologyEulerWorkerRuns ?? 0,
    };
  });

/**
 * (WD-1698 Task 4) 조밀한 측정 가드 — E2E_PERF=1 일 때만 단언한다(호스트 속도에 민감해 게이트에서는 돌리지 않는다).
 * 서버 모드별 4x 실측 최댓값의 약 1.5배다. 운영 빌드(E2E_SERVER=preview) 는 켜기 long task 76~87·frame 83~133·클릭 29~40,
 * 해제 long task 0~55·frame 50~67·클릭 28~33 에서, dev 서버는 React 개발 빌드(jsxDEV)가 클릭 직후 렌더에 더하는 몫
 * (켜기 long task 129~152·frame 183~217·클릭 204~218, 해제 long task 131~144·frame 183~200·클릭 205~227)에서 잡았다.
 * frameMax 는 운영 빌드에서도 100ms 를 넘는 회차가 있다(받아들인 잔여 위험) — cytoscape-expand-collapse 의 collapse 가
 * 공개 옵션 없이 매번 cy.style().update() 로 전체 요소를 다시 칠하게 해, 첫 그룹 접기 뒤 그리기가 85~87ms 걸린다.
 */
const TIGHT = process.env.E2E_PERF === '1';
const PREVIEW = process.env.E2E_SERVER === 'preview';

/**
 * (WD-1698) 회귀 가드 — 항상 단언한다. 이슈 이전 4x 실측 최저값(켜기 long task 673ms·해제 클릭 반응 330ms)을 상한으로 둬,
 * CPU 4x 스로틀이 호스트 속도에 곱해지는 느린 CI 에서도 흔들리지 않고 「예전처럼 멈추는」 회귀만 잡는다.
 * dev 서버는 해제 클릭 반응에 React 개발 빌드(jsxDEV) 몫이 더해져 이미 205~227ms 이고, 커밋 훅이 이 spec 을 워커 3개로 돌리므로
 * 330 은 빠듯하다 — dev 에서는 500 으로 둔다(켜기 long task 는 dev 130~152 로 673 에 여유가 있어 그대로).
 */
const REGRESSION_GUARD = { onLongTask: 673, offClick: PREVIEW ? 330 : 500 };
const TIGHT_GUARD = PREVIEW
  ? { onLongTask: 130, onFrame: 200, onClick: 60, offLongTask: 85, offFrame: 100, offClick: 50 }
  : { onLongTask: 230, onFrame: 325, onClick: 330, offLongTask: 215, offFrame: 300, offClick: 300 };

type ToggleResult = { longTaskMax: number; frameMax: number; clickReact: number | null };
/** 조밀한 가드를 켰을 때만 한 방향(켜기/해제)의 long task·프레임 간격·클릭 반응을 단언한다. */
function expectTight(r: ToggleResult, g: { longTask: number; frame: number; click: number }) {
  if (!TIGHT) return;
  expect(r.longTaskMax).toBeLessThan(g.longTask);
  expect(r.frameMax).toBeLessThan(g.frame);
  expect(r.clickReact).not.toBeNull();
  expect(r.clickReact as number).toBeLessThan(g.click);
}

/** 캔버스가 기대 상태(노드/접힌 묶음/배치 대기)에 이를 때까지 기다린다 — 고정 대기 대신 안정 상태를 폴링한다. */
async function waitForCanvas(page: Page, expected: string) {
  await expect
    .poll(async () => {
      const s = await canvasState(page);
      return `${s.nodes}/${s.collapsed}/${s.pending}`;
    }, { timeout: 60_000 })
    .toBe(expected);
}

/** 토글 한 번을 누르고 캔버스가 기대 상태가 될 때까지의 long task 최대·프레임 최대 간격·클릭 반응을 돌려준다. */
async function toggleOnce(page: Page, expected: string) {
  await page.evaluate(() => {
    const p = (window as unknown as ProbeWin).__graphPerf;
    p.longTasks.length = 0;
    p.frames.length = 0;
    p.clickAt = undefined;
    p.reactAt = undefined;
  });
  const since = await page.evaluate(() => performance.now());
  await page.getByRole('button', { name: /타입 묶기/ }).click();
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 60_000 });
  await waitForCanvas(page, expected);
  // 마지막 단계 뒤의 그리기 프레임까지 측정에 들도록 두 프레임을 더 기다린다.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  return page.evaluate((from: number) => {
    const p = (window as unknown as ProbeWin).__graphPerf;
    const t = p.longTasks.filter((x) => x.startTime >= from);
    return {
      longTaskMax: Math.round(Math.max(0, ...t.map((x) => x.duration))),
      longTaskSum: Math.round(t.reduce((s, x) => s + x.duration, 0)),
      frameMax: Math.round(Math.max(0, ...p.frames.slice(1))),
      clickReact: p.clickAt !== undefined && p.reactAt !== undefined ? Math.round(p.reactAt - p.clickAt) : null,
    };
  }, since);
}

test.describe('그래프 탐색 타입 묶기 토글 성능 (WD-1698)', { tag: '@layout' }, () => {
  test('300노드에서 묶기 켜기·해제가 화면을 오래 멈추지 않는다 (4x CPU)', async ({ authenticatedPage: page }) => {
    test.setTimeout(180_000);
    await installGraphPerfProbe(page);
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockOntologyGraph(page, createGraph(300, 240));
    await page.goto('/knowledge-graph/explore?ontology=1');
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '300', { timeout: 60_000 });
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 60_000 });
    await waitForCanvas(page, '300/0/0');

    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    // 기준 상태(평탄 300노드) — 워커 누계를 묶기 켜기 전후로 비교한다
    const flat = await canvasState(page);
    expect(flat.nodes).toBe(300);

    const results: Array<Record<string, unknown>> = [];
    for (let round = 0; round < 2; round += 1) {
      const runsBefore = (await canvasState(page)).workerRuns;
      const on = await toggleOnce(page, '5/5/0');
      // 켜기: 5개 타입이 접힌 묶음 5개만 남고, 묶기 배치가 워커에서 한 번 이상 돌았다
      const grouped = await canvasState(page);
      expect(grouped.nodes).toBe(5);
      expect(grouped.collapsed).toBe(5);
      expect(grouped.workerRuns).toBeGreaterThanOrEqual(runsBefore + 1);
      // 켜기 — 요소 청크 추가·그룹별 접기로 나눠 한 태스크가 길지 않다. 회귀 가드는 항상, 조밀한 가드는 E2E_PERF=1 에서만.
      expect(on.longTaskMax).toBeLessThan(REGRESSION_GUARD.onLongTask);
      expectTight(on, { longTask: TIGHT_GUARD.onLongTask, frame: TIGHT_GUARD.onFrame, click: TIGHT_GUARD.onClick });

      const off = await toggleOnce(page, '300/0/0');
      // 해제: 평탄 300노드가 모두 드러나고 「배치 대기」 클래스가 남지 않는다
      const restored = await canvasState(page);
      expect(restored.nodes).toBe(300);
      expect(restored.collapsed).toBe(0);
      expect(restored.pending).toBe(0);
      // 해제 — 클릭 처리 안에서 요소를 한 번에 넣지 않는다. 회귀 가드는 항상, 조밀한 가드는 E2E_PERF=1 에서만.
      expect(off.clickReact).not.toBeNull();
      expect(off.clickReact as number).toBeLessThan(REGRESSION_GUARD.offClick);
      expectTight(off, { longTask: TIGHT_GUARD.offLongTask, frame: TIGHT_GUARD.offFrame, click: TIGHT_GUARD.offClick });
      results.push({ round, on, off });
    }

    // 연타 — 묶기→해제→묶기를 연달아 눌러도 마지막(묶기) 상태 표식이 맞아야 한다(낡은 워커 결과가 섞이지 않음)
    const toggle = page.getByRole('button', { name: /타입 묶기/ });
    await toggle.click();
    await toggle.click();
    await toggle.click();
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 60_000 });
    await waitForCanvas(page, '5/5/0');
    console.log(`WD1698_PERF ${JSON.stringify(results)}`);
    test.info().annotations.push({ type: 'perf', description: JSON.stringify(results) });
  });
});
