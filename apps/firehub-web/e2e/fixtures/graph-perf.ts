import { expect, type Page } from '@playwright/test';

import type { GraphData } from '@/types/ontology';

/**
 * (WD-1698) 그래프 탐색 성능 E2E 공용 도우미 — 측정용 그래프 생성기와 페이지 탐침.
 * 평탄 배치 워커(ontology-flat-layout-worker)·타입 묶기 토글(ontology-grouped-toggle-perf) spec 이 같은 것을 따로 두고 있어 모았다.
 */

/**
 * 앱(InstanceGraph.tsx)의 같은 이름 상수와 같은 값 — 단언이 앱 상수를 가져다 쓰면 앱에서 값을 키운 회귀를 따라가 버리므로 따로 적는다.
 * ELEMENT_ADD_CHUNK·REVEAL_CHUNK: 한 번에 추가하는 요소 수·드러내는 노드 수. FIT_PADDING: 화면 맞춤 여백(px, WD-1766).
 */
export const ELEMENT_ADD_CHUNK = 50;
export const REVEAL_CHUNK = 25;
export const FIT_PADDING = 48;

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

/** 고정 계산(보정) 한 번 — 태스크 하나에서 돌고, 그 태스크를 트레이스에서 찾을 수 있게 표식을 찍는다. */
const calibrate = (page: Page, markName: string) =>
  page.evaluate((name) => {
    performance.mark(name);
    let sum = 0;
    const map = new Map<string, number>();
    for (let i = 0; i < 60_000; i += 1) {
      map.set(`k${i % 5000}`, i);
      sum += Math.sqrt(i) * (map.get(`k${(i * 7) % 5000}`) ?? 1);
    }
    // 결과를 돌려줘 계산이 최적화로 사라지지 않게 한다.
    return sum;
  }, markName);

/** 트레이스 이벤트에서 읽는 필드 — ts·dur 은 벽시계, tdur 은 스레드 CPU 시간(모두 µs). */
type TraceEvent = { name: string; ph: string; pid: number; tid: number; ts: number; dur?: number; tdur?: number };
/** action 앞뒤에서 각각 재는 보정 표본 수. */
const CALIBRATION_SAMPLES = 5;
const ACTION_START = 'graph-perf-action-start';
const ACTION_END = 'graph-perf-action-end';
const calibrationMark = (i: number) => `graph-perf-calibration-${i}`;

/**
 * (WD-1811) 태스크별 CPU 시간(µs → ms). wallFallback 이면 tdur 없는 태스크는 벽시계 dur 로 센다.
 * 태스크가 없거나, tdur 있는 태스크가 하나도 없거나(스레드 시간을 못 잰 트레이스), 값을 정할 수 없는 태스크가 있으면 던진다.
 */
export function taskCpuMs(tasks: Array<{ dur?: number; tdur?: number }>, what: string, opts: { wallFallback: boolean }): number[] {
  const missing = tasks.filter((e) => e.tdur === undefined).length;
  // 태스크 0개도 missing === tasks.length(0)에 걸린다.
  const values = tasks.map((e) => e.tdur ?? (opts.wallFallback ? e.dur : undefined));
  if (missing === tasks.length || values.some((v) => v === undefined)) {
    throw new Error(`measureTaskCpu: ${what} RunTask 의 CPU 시간(tdur)이 없다 — 태스크 ${tasks.length}개, tdur 없음 ${missing}개`);
  }
  return (values as number[]).map((v) => v / 1000);
}

/**
 * (WD-1766) action 동안 렌더러 메인 스레드에서 가장 긴 태스크의 CPU 시간과, 같은 트레이스에서 잰 고정 계산의 CPU 시간(ms)을 돌려준다.
 * 왜: 벽시계 long task 는 호스트가 바쁘면 코드와 무관하게 늘어난다. 둘 다 스레드 CPU 시간(tdur)으로 재야 나눴을 때 코어 속도 차이가
 * 지워진다 — 분모만 벽시계면 부하가 분모만 키워 회귀를 놓친다. 보정은 action 앞뒤로 한 태스크에 한 번씩 돌리고 표본의 최솟값을 쓴다
 * (잡음은 더해지기만 한다). 트레이스는 브라우저 하나에 한 번에 하나만 돌 수 있다.
 * 잴 것이 없으면(표식·태스크·tdur 없음) 0 으로 넘기지 않고 던진다 — 거짓 통과를 막는다.
 * (WD-1811) 예외: 아주 짧은 태스크에는 tdur 이 없다 — 스레드 시간이 1µs 아래면 적지 않는 것으로 보인다(실측 action 태스크 285개 중 30개, 모두 dur=1µs).
 * action 태스크만 tdur 이 없으면(길이와 상관없이) 벽시계 dur 을 쓴다 — CPU 시간의 상한이라 분자를 작게 만들지 않는다. 보정(분모)은 벽시계로 대체하면 커져
 * 판정이 느슨해지므로 tdur 이 꼭 있어야 한다.
 */
export async function measureTaskCpu(page: Page, action: () => Promise<void>) {
  const browser = page.context().browser();
  if (!browser) throw new Error('measureTaskCpu: 브라우저를 얻을 수 없어 트레이스를 켤 수 없다');
  const mark = (name: string) => page.evaluate((n) => void performance.mark(n), name);
  await browser.startTracing(page, {
    // 'RunTask' 이벤트는 disabled-by-default-devtools.timeline 범주에서 나온다 — 이것이 없으면 태스크가 0개다.
    categories: ['disabled-by-default-devtools.timeline', 'blink.user_timing'],
  });
  try {
    for (let i = 0; i < CALIBRATION_SAMPLES; i += 1) await calibrate(page, calibrationMark(i));
    await mark(ACTION_START);
    await action();
    await mark(ACTION_END);
    for (let i = CALIBRATION_SAMPLES; i < CALIBRATION_SAMPLES * 2; i += 1) await calibrate(page, calibrationMark(i));
    // evaluate 의 응답은 그 태스크가 끝나기 전에 나가고, RunTask 는 태스크가 끝날 때 트레이스에 적힌다. 부하에서는 그 사이에 트레이스가
    // 멈춰 마지막 보정의 RunTask 가 빠졌다(WD-1766). 뒤에 잡힌 매크로태스크가 두 번 돌 때까지 기다려 보정 태스크가 끝났음을 보장한다.
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(() => setTimeout(resolve, 0), 0)));
  } catch (e) {
    // 측정이 던져도 트레이스는 멈춘다(켜 둔 채면 다음 startTracing 이 실패한다). 멈추기가 실패해도 원래 오류를 남긴다.
    await browser.stopTracing().catch(() => {});
    throw e;
  }
  const trace = (await browser.stopTracing()).toString();
  const events = (JSON.parse(trace) as { traceEvents: TraceEvent[] }).traceEvents;
  const findMark = (name: string) => {
    const found = events.find((e) => e.name === name);
    if (!found) throw new Error(`measureTaskCpu: 트레이스에 표식 ${name} 이 없다`);
    return found;
  };
  // 표식의 pid·tid 가 렌더러 메인 스레드다 — 다른 프로세스·스레드 태스크를 거른다.
  const start = findMark(ACTION_START);
  const end = findMark(ACTION_END);
  // 'ThreadControllerImpl::RunTask' 는 RunTask 와 겹치는 같은 작업이라 RunTask 만 본다.
  const tasks = events.filter((e) => e.name === 'RunTask' && e.ph === 'X' && e.pid === start.pid && e.tid === start.tid);
  // action 구간(시작·끝 표식 사이)에 걸친 태스크만 본다 — 앞뒤의 보정 태스크는 구간 밖이다.
  const actionTasks = tasks.filter((e) => e.ts + (e.dur ?? 0) >= start.ts && e.ts <= end.ts);
  const longestTaskCpu = Math.max(...taskCpuMs(actionTasks, 'action', { wallFallback: true }));
  const samples = Array.from({ length: CALIBRATION_SAMPLES * 2 }, (_, i) => {
    const m = findMark(calibrationMark(i));
    const own = tasks.filter((e) => e.ts <= m.ts && m.ts <= e.ts + (e.dur ?? 0));
    // 겹쳐 잡히면 표식을 감싼 가장 안쪽(짧은) 태스크가 그 계산의 것이다.
    return Math.min(...taskCpuMs(own, `보정 ${i}`, { wallFallback: false }));
  });
  const calibration = Math.min(...samples);
  if (!(longestTaskCpu > 0 && calibration > 0)) throw new Error(`measureTaskCpu: 측정값이 0 — ${longestTaskCpu}/${calibration}`);
  const round = (v: number) => Math.round(v * 10) / 10;
  return { longestTaskCpu: round(longestTaskCpu), calibration: round(calibration) };
}

/** 청크 탐침이 쓰는 cytoscape 최소 형태. */
type ProbeElement = { id: () => string; hasClass: (name: string) => boolean; isNode: () => boolean };
type ProbeCy = {
  on: (events: string, handler: (evt: { target: ProbeElement }) => void) => void;
  nodes: (selector: string) => { forEach: (fn: (n: ProbeElement) => void) => void };
};
type ChunkProbe = { maxAdded: number; maxRevealed: number; hook: () => ProbeCy | undefined; reset: () => void };
type ChunkProbeWindow = Window & { __chunkProbe: ChunkProbe; __ontologyCy?: ProbeCy };

/**
 * (WD-1766) 청크 탐침을 페이지 시작 스크립트로 심는다(goto 전에 부른다) — window.__ontologyCy 에 리스너를 걸어,
 * 한 동기 구간(다음 매크로태스크 전)에 캔버스에 추가된 요소 수와 「배치 대기」(layout-pending)가 벗겨진 노드 수의 최댓값을 센다.
 * 마이크로태스크가 아니라 메시지 태스크로 구간을 끊는다 — 한 태스크 안의 여러 cy.add 를 나눠 세지 않기 위해서다.
 * 앱이 cy 를 다시 만들 수 있어(StrictMode, 언마운트 때 delete) 접근자를 바꾸지 않고 주기적으로 확인해 새 cy 에 건다.
 */
export async function installChunkProbe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as ChunkProbeWindow;
    const hooked = new WeakSet<ProbeCy>();
    // 「배치 대기」 상태인 노드 — class 이벤트는 붙을 때·벗을 때 모두 오므로 직전 상태를 기억해 벗겨진 것만 센다.
    const pending = new Set<string>();
    let added = 0;
    let revealed = 0;
    let open = false;
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      added = 0;
      revealed = 0;
      open = false;
    };
    const openWindow = () => {
      if (open) return;
      open = true;
      channel.port2.postMessage(null);
    };
    const probe: ChunkProbe = {
      maxAdded: 0,
      maxRevealed: 0,
      hook() {
        const cy = w.__ontologyCy;
        if (!cy || hooked.has(cy)) return cy;
        hooked.add(cy);
        pending.clear();
        cy.nodes('.layout-pending').forEach((n) => pending.add(n.id()));
        cy.on('add', ({ target }) => {
          openWindow();
          probe.maxAdded = Math.max(probe.maxAdded, ++added);
          // 정의에 classes 를 넣은 추가는 class 이벤트를 내지 않아 여기서 대기 상태를 기억한다.
          if (target.isNode() && target.hasClass('layout-pending')) pending.add(target.id());
        });
        // 지워진 노드는 잊는다 — 남겨 두면 같은 id 로 다시 만든 노드가 벗겨진 것으로 잘못 세어진다.
        cy.on('remove', ({ target }) => {
          if (target.isNode()) pending.delete(target.id());
        });
        cy.on('class', ({ target }) => {
          if (!target.isNode()) return;
          if (target.hasClass('layout-pending')) pending.add(target.id());
          else if (pending.delete(target.id())) {
            openWindow();
            probe.maxRevealed = Math.max(probe.maxRevealed, ++revealed);
          }
        });
        return cy;
      },
      reset() {
        probe.maxAdded = 0;
        probe.maxRevealed = 0;
      },
    };
    w.__chunkProbe = probe;
    setInterval(() => probe.hook(), 10);
  });
}

/** 센 최댓값을 지운다(측정 직전에 부른다). 지금 cy 에 리스너가 걸려 있음을 함께 보장하며, cy 가 없으면 던진다. */
export async function resetChunks(page: Page) {
  await page.evaluate(() => {
    const probe = (window as unknown as ChunkProbeWindow).__chunkProbe;
    if (!probe.hook()) throw new Error('청크 탐침: window.__ontologyCy 가 없다');
    probe.reset();
  });
}

/** resetChunks 뒤의 한 동기 구간 최댓값 — 추가한 요소 수와 드러낸 노드 수. */
export function readChunks(page: Page) {
  return page.evaluate(() => {
    const { maxAdded, maxRevealed } = (window as unknown as ChunkProbeWindow).__chunkProbe;
    return { maxAdded, maxRevealed };
  });
}

/**
 * 청크 크기 단언 — 한 동기 구간에 추가한 요소 수와 (revealed 면) 드러낸 노드 수가 앱의 청크 크기 이하다(WD-1766).
 * 0 이면 탐침이 아무것도 못 잰 것이라 실패로 본다.
 */
export function expectChunked(chunks: { maxAdded: number; maxRevealed: number }, opts: { revealed: boolean }) {
  expect(chunks.maxAdded, '한 구간에 추가한 요소 수를 재지 못했다').toBeGreaterThan(0);
  expect(chunks.maxAdded, '요소를 청크보다 크게 한 번에 넣었다').toBeLessThanOrEqual(ELEMENT_ADD_CHUNK);
  if (!opts.revealed) return;
  expect(chunks.maxRevealed, '한 구간에 드러낸 노드 수를 재지 못했다').toBeGreaterThan(0);
  expect(chunks.maxRevealed, '노드를 청크보다 크게 한 번에 드러냈다').toBeLessThanOrEqual(REVEAL_CHUNK);
}
