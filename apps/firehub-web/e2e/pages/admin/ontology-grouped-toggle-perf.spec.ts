import type { Page } from '@playwright/test';

import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitTwoFrames } from '../../fixtures/frames';
import {
  createPerfGraph,
  expectChunked,
  type GraphPerfWindow,
  installChunkProbe,
  installGraphPerfProbe,
  measureTaskCpu,
  readChunks,
  resetChunks,
  taskCpuMs,
} from '../../fixtures/graph-perf';

/**
 * (WD-1698) 그래프 탐색 「타입 묶기」 토글 성능 spec — 노드 300·관계 240 에서 켜기·해제가 메인 스레드를 오래 붙잡지 않는지 본다.
 *
 * 판정 방식(WD-1766) — 게이트에서는 CPU 스로틀 없이 3회차를 돌고 두 가지로 본다.
 * 1) 방향별 가장 긴 태스크 CPU 시간의 회차 최솟값 ÷ 고정 계산 CPU 시간의 전체 최솟값 < 10
 *    (WD-1766 실측, 부하 유·무 — 정상 7.7 이하, 워커 없음의 켜기 11.3 이상. dev 서버와 운영 빌드(E2E_SERVER=preview) 모두).
 *    최솟값은 처음 한 번만 생기는 멈춤을 가리므로, 첫 토글은 화면을 새로 열어 여러 번 재고 그 최솟값을 따로 본다(상한 11).
 * 2) 한 동기 구간에 캔버스에 넣은 요소 수·드러낸 노드 수가 앱의 청크 크기 이하(시간으로는 안 갈리는 회귀를 개수로 잡는다).
 * 왜: 벽시계 long task 를 4x 스로틀로 재면 호스트 부하까지 5~9배로 커져 회귀 없이도 상한을 넘었다. 그래서 분자·분모를 모두 같은
 * 시계(스레드 CPU 시간)로 잰다 — 선점당한 시간이 빠지고, 남는 잡음은 시간을 더하는 쪽이라 각각의 최솟값이 가장 깨끗한 표본이다.
 * 보정 계산으로 나누면 코어 속도 차이도 상당 부분 지워진다.
 *
 * 측정값뿐 아니라 동작도 단언한다 — 켜기 뒤 워커 계산 여부, 해제 뒤 평탄 화면 복원(노드 300·배치 대기 0), 묶기→해제→묶기 연타 뒤 마지막 상태.
 * 판정 근거(WD-1435): 실제 브라우저의 태스크 CPU 시간·프레임 간격 측정이라 happy-dom 에서 잴 수 없다 — E2E 유지(@layout).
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
 * (WD-1766) 게이트 가드 — 파일 머리 주석의 판정 방식. 청크 크기는 graph-perf.ts 의 ELEMENT_ADD_CHUNK·REVEAL_CHUNK 를 쓴다.
 */
const ROUNDS = 3;
const MAX_TASK_RATIO = 10;
// 첫 토글 — 화면을 열 때마다 한 번뿐이라, 새로 연 화면 여러 번의 최솟값을 쓴다. 한 번만 재면 부하 속에서 14.2 까지 튀었다.
// 부하 속 15회 실측 — 정상 최대 7.7, 워커 없음의 첫 묶기 최소 22.3.
const FRESH_OPENS = 3;
const MAX_FIRST_TASK_RATIO = 11;

const TIGHT_GUARD = PREVIEW
  ? { onLongTask: 130, onFrame: 200, onClick: 60, offLongTask: 85, offFrame: 100, offClick: 50 }
  : { onLongTask: 230, onFrame: 325, onClick: 330, offLongTask: 215, offFrame: 300, offClick: 300 };

type ToggleResult = { longTaskMax: number; frameMax: number; clickReact: number | null };
/** 한 방향(켜기/해제)의 long task·프레임 간격·클릭 반응을 단언한다. */
function expectTight(r: ToggleResult, g: { longTask: number; frame: number; click: number }) {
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

/** 토글 한 번을 누르고 캔버스가 기대 상태가 될 때까지 기다린다. */
async function clickToggle(page: Page, expected: string) {
  await page.getByRole('button', { name: /타입 묶기/ }).click();
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 60_000 });
  await waitForCanvas(page, expected);
  // 마지막 단계 뒤의 그리기 프레임까지 측정에 들도록 두 프레임을 더 기다린다.
  await waitTwoFrames(page);
}

/** 조밀한 가드용 — 토글 한 번의 long task 최대·프레임 최대 간격·클릭 반응(벽시계)을 돌려준다. */
async function toggleWallClock(page: Page, expected: string) {
  await page.evaluate(() => {
    const p = (window as unknown as ProbeWin).__graphPerf;
    p.longTasks.length = 0;
    p.frames.length = 0;
    p.clickAt = undefined;
    p.reactAt = undefined;
  });
  const since = await page.evaluate(() => performance.now());
  await clickToggle(page, expected);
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

/** 게이트 가드용 — 토글 한 번의 태스크 CPU 시간 비율과 청크 크기를 잰다. */
async function toggleMeasured(page: Page, expected: string) {
  await resetChunks(page);
  const cpu = await measureTaskCpu(page, () => clickToggle(page, expected));
  return { ...cpu, ...(await readChunks(page)) };
}

/** 노드 300·관계 240 그래프를 평탄 화면으로 띄우고 배치가 끝날 때까지 기다린다. */
async function openFlatGraph(page: Page) {
  await installGraphPerfProbe(page);
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, createGraph(300, 240));
  await page.goto('/knowledge-graph/explore?ontology=1');
  await waitForFlatGraph(page);
}

/** 평탄 화면에 노드 300개가 뜨고 배치가 끝날 때까지 기다린다 — 처음 연 뒤와 새로고침 뒤에 함께 쓴다. */
async function waitForFlatGraph(page: Page) {
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '300', { timeout: 60_000 });
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 60_000 });
  await waitForCanvas(page, '300/0/0');
}

test.describe('그래프 탐색 타입 묶기 토글 성능 (WD-1698)', { tag: '@layout' }, () => {
  // 페이지 없는 테스트 — 트레이스 태스크에서 CPU 시간을 뽑는 규칙만 본다.
  test('CPU 시간 뽑기 — tdur 없는 짧은 태스크는 action 에서만 벽시계로 센다 (WD-1811)', () => {
    const mixed = [{ dur: 1 }, { dur: 9000, tdur: 8000 }];
    expect(taskCpuMs(mixed, 'action', { wallFallback: true })).toEqual([0.001, 8]);
    expect(Math.max(...taskCpuMs([{ dur: 50_000 }, { dur: 9000, tdur: 8000 }], 'action', { wallFallback: true }))).toBe(50);
    expect(() => taskCpuMs(mixed, '보정 0', { wallFallback: false })).toThrow('tdur');
    expect(() => taskCpuMs([], 'action', { wallFallback: true })).toThrow('tdur');
    expect(() => taskCpuMs([{ dur: 1 }], 'action', { wallFallback: true })).toThrow('tdur');
    expect(() => taskCpuMs([{}, { dur: 9000, tdur: 8000 }], 'action', { wallFallback: true })).toThrow('tdur');
  });

  test('300노드에서 묶기 켜기·해제가 화면을 오래 멈추지 않는다', async ({ authenticatedPage: page }) => {
    test.setTimeout(180_000);
    await installChunkProbe(page);
    await openFlatGraph(page);

    const results: Array<{ round: number; on: Awaited<ReturnType<typeof toggleMeasured>>; off: Awaited<ReturnType<typeof toggleMeasured>> }> = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const runsBefore = (await canvasState(page)).workerRuns;
      const on = await toggleMeasured(page, '5/5/0');
      // 켜기: 5개 타입이 접힌 묶음 5개만 남고, 묶기 배치가 워커에서 한 번 이상 돌았다
      const grouped = await canvasState(page);
      expect(grouped.nodes).toBe(5);
      expect(grouped.collapsed).toBe(5);
      expect(grouped.workerRuns).toBeGreaterThanOrEqual(runsBefore + 1);
      // 켜기 — 요소를 청크로 나눠 넣는다(0 이면 탐침이 아무것도 못 잰 것이라 실패)
      expectChunked(on, { revealed: false });

      const off = await toggleMeasured(page, '300/0/0');
      // 해제: 평탄 300노드가 모두 드러나고 「배치 대기」 클래스가 남지 않는다
      const restored = await canvasState(page);
      expect(restored.nodes).toBe(300);
      expect(restored.collapsed).toBe(0);
      expect(restored.pending).toBe(0);
      // 해제 — 클릭 처리 안에서 요소를 한 번에 넣지 않고(WD-1698), 드러내기도 청크로 나눈다
      expectChunked(off, { revealed: true });
      results.push({ round, on, off });
    }
    // 첫 토글 표본 — 첫 화면의 첫 회차에, 새로고침한 화면의 첫 회차를 더한다.
    const firsts = [{ on: results[0].on, off: results[0].off }];
    while (firsts.length < FRESH_OPENS) {
      await page.reload();
      await waitForFlatGraph(page);
      const on = await toggleMeasured(page, '5/5/0');
      const off = await toggleMeasured(page, '300/0/0');
      firsts.push({ on, off });
    }
    const summary = JSON.stringify({ results, firsts });
    console.log(`WD1698_PERF ${summary}`);
    test.info().annotations.push({ type: 'perf', description: summary });
    // 시간 판정은 분자·분모 모두 잡음이 가장 적은 표본으로 — 방향별 최장 태스크의 회차 최솟값 ÷ 전체 회차 보정 최솟값.
    // 부하로 한 회차가 늘어나도 다른 회차가 남고, 누를 때마다 생기는 회귀는 모든 회차에 남는다.
    const calibration = Math.min(...[...results, ...firsts].flatMap((r) => [r.on.calibration, r.off.calibration]));
    const ratio = {
      on: Math.min(...results.map((r) => r.on.longestTaskCpu)) / calibration,
      off: Math.min(...results.map((r) => r.off.longestTaskCpu)) / calibration,
    };
    console.log(`WD1766_RATIO on=${ratio.on.toFixed(1)} off=${ratio.off.toFixed(1)} calibration=${calibration}`);
    expect(ratio.on).toBeLessThan(MAX_TASK_RATIO);
    expect(ratio.off).toBeLessThan(MAX_TASK_RATIO);
    // 처음 누를 때만 느리고 그 뒤는 캐시로 빨라지는 회귀는 회차 최솟값에 가려진다 — 사용자가 늘 겪는 첫 토글을 따로 본다.
    const firstRatio = {
      on: Math.min(...firsts.map((r) => r.on.longestTaskCpu)) / calibration,
      off: Math.min(...firsts.map((r) => r.off.longestTaskCpu)) / calibration,
    };
    console.log(`WD1766_FIRST_RATIO on=${firstRatio.on.toFixed(1)} off=${firstRatio.off.toFixed(1)}`);
    expect(firstRatio.on, '첫 묶기가 화면을 오래 붙잡는다').toBeLessThan(MAX_FIRST_TASK_RATIO);
    expect(firstRatio.off, '첫 해제가 화면을 오래 붙잡는다').toBeLessThan(MAX_FIRST_TASK_RATIO);

    // 연타 — 묶기→해제→묶기를 연달아 눌러도 마지막(묶기) 상태 표식이 맞아야 한다(낡은 워커 결과가 섞이지 않음)
    const toggle = page.getByRole('button', { name: /타입 묶기/ });
    await toggle.click();
    await toggle.click();
    await toggle.click();
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0, { timeout: 60_000 });
    await waitForCanvas(page, '5/5/0');
  });

  // 조밀한 가드 — 호스트 속도에 민감해 E2E_PERF=1 로 직접 잴 때만 돈다(4x CPU 스로틀·벽시계, WD-1698 Task 4 값 그대로).
  test('조밀한 가드 — 300노드 묶기 켜기·해제의 long task·프레임·클릭 반응 (4x CPU)', async ({ authenticatedPage: page }) => {
    test.skip(!TIGHT, 'E2E_PERF=1 일 때만 돈다');
    test.setTimeout(180_000);
    await openFlatGraph(page);
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    const results: Array<Record<string, unknown>> = [];
    for (let round = 0; round < 2; round += 1) {
      const on = await toggleWallClock(page, '5/5/0');
      expectTight(on, { longTask: TIGHT_GUARD.onLongTask, frame: TIGHT_GUARD.onFrame, click: TIGHT_GUARD.onClick });
      const off = await toggleWallClock(page, '300/0/0');
      expectTight(off, { longTask: TIGHT_GUARD.offLongTask, frame: TIGHT_GUARD.offFrame, click: TIGHT_GUARD.offClick });
      results.push({ round, on, off });
    }
    console.log(`WD1698_PERF_TIGHT ${JSON.stringify(results)}`);
    test.info().annotations.push({ type: 'perf', description: JSON.stringify(results) });
  });
});
