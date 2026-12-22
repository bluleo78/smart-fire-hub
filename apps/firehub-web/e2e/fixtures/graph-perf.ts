import type { Page } from '@playwright/test';

import type { GraphData } from '@/types/ontology';

/**
 * (WD-1698) 그래프 탐색 성능 E2E 공용 도우미 — 측정용 그래프 생성기와 페이지 탐침.
 * 평탄 배치 워커(ontology-flat-layout-worker)·타입 묶기 토글(ontology-grouped-toggle-perf) spec 이 같은 것을 따로 두고 있어 모았다.
 */

/**
 * 측정용 그래프 — types 에 노드를 고르게 나누고 관계 edgeCount 개를 건다(결정적).
 * 노드 이름은 「노드 i」, 키는 `${keyPrefix}-i` 다. 관계는 i → (i*7+13) 번째 노드로 걸어 타입을 가로지른다.
 */
export function createPerfGraph(nodeCount: number, edgeCount: number, opts: { types: string[]; keyPrefix: string }): GraphData {
  const { types, keyPrefix } = opts;
  const nodes = Array.from({ length: nodeCount }, (_, i) => ({
    key: `${keyPrefix}-${i}`,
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

/** 페이지 안에서 채우는 측정 기록. */
export type GraphPerfProbe = {
  /** long task(시작 시각·길이) */
  longTasks: Array<{ startTime: number; duration: number }>;
  /** rAF 마다의 프레임 간격(ms) */
  frames: number[];
  /** 마지막 클릭 시각과 그 뒤 두 번째 rAF(다음 페인트) 시각 */
  clickAt?: number;
  reactAt?: number;
  /** 입력(input 이벤트)이 처음 반영된 시각 */
  inputAt?: number;
  /** 「배치 중…」 표시가 붙은 시각과 마지막으로 내려간 시각 */
  shownAt?: number;
  hiddenAt?: number;
};
export type GraphPerfWindow = Window & { __graphPerf: GraphPerfProbe; __ontologyEulerWorkerRuns?: number };

/**
 * 측정 탐침을 페이지 시작 스크립트로 심는다 — long task 관찰(PerformanceObserver, buffered), rAF 마다의 프레임 간격,
 * 클릭 캡처 단계의 클릭 시각과 다음 페인트 시각, 첫 입력 시각, 「배치 중…」 표시가 붙고 내려간 시각.
 * addInitScript 라 앱 코드보다 먼저, 페이지가 뜨는 순간부터 관찰한다(메인 스레드가 막히면 Playwright 폴링이 끼어들 수 없어 페이지 안에서 잰다).
 * noWorker 면 window.Worker 를 지워 동기 배치로 대체되는 환경을 만든다.
 */
export async function installGraphPerfProbe(page: Page, opts: { noWorker?: boolean } = {}) {
  await page.addInitScript((disableWorker: boolean) => {
    if (disableWorker) Object.defineProperty(window, 'Worker', { value: undefined, configurable: true });
    const rec: GraphPerfProbe = { longTasks: [], frames: [] };
    (window as unknown as GraphPerfWindow).__graphPerf = rec;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) rec.longTasks.push({ startTime: e.startTime, duration: e.duration });
    }).observe({ type: 'longtask', buffered: true });
    let last = performance.now();
    const tick = (t: number) => {
      rec.frames.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    // 클릭 반응 — 클릭 핸들러가 돌기 시작한 시각 대비 다음 페인트(rAF 두 번)까지
    document.addEventListener(
      'click',
      () => {
        rec.clickAt = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => (rec.reactAt = performance.now())));
      },
      true,
    );
    // 이름 검색 등에 글자가 반영된(input 이벤트) 첫 시각.
    document.addEventListener('input', () => (rec.inputAt ??= performance.now()), true);
    // 배치 표시가 붙은/떨어진 시각. 문서가 만들어지는 시점엔 body 가 없을 수 있어 DOMContentLoaded 뒤에 관찰을 시작한다.
    document.addEventListener('DOMContentLoaded', () => {
      new MutationObserver(() => {
        const el = document.querySelector('[data-testid="instance-graph-laying-out"]');
        if (el && rec.shownAt === undefined) rec.shownAt = performance.now();
        // 배치 중 입력으로 필터가 바뀌면 배치가 처음부터 다시 돌아 표시가 잠깐 내려갔다 다시 뜬다 — 마지막으로 내려간 시각만 센다.
        if (el) rec.hiddenAt = undefined;
        if (!el && rec.shownAt !== undefined && rec.hiddenAt === undefined) rec.hiddenAt = performance.now();
      }).observe(document.body, { childList: true, subtree: true });
    });
  }, opts.noWorker ?? false);
}
