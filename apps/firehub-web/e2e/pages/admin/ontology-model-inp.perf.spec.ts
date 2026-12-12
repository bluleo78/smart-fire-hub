import type { Page } from '@playwright/test';

import { createLargeOntologySchema } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit';
import { waitTwoFrames } from '../../fixtures/frames';

/**
 * (WD-1355) 지식 모델 편집기 클릭 INP 측정 하네스.
 *
 * 「수정 모드」 진입 클릭과 타입 행(Incident) 클릭의 Event Timing duration(pointerdown/pointerup/click 중
 * 최대)과 그 사이 Long Task 합을 CPU 4x 스로틀 아래서 각 3회 잰다. 타입 선택은 가장 긴 Long Task 하나와
 * 클릭→인스펙터가 새 타입 이름을 보이기까지의 시간도 함께 잰다. 빈 상태 → Incident 뒤에 Incident → Building 바꾸기도 잰다(WD-1355).
 * 좁은 본문(편집 패널 부착·캔버스 resize 가 긴급 프레임에 드는 배치)은 재지 않는다. 최적화 전후를 같은 모양으로 비교하려는
 * 도구이므로 시간 단언은 하지 않고 결과를 `WD1355_PERF {...}` JSON 한 줄로만 출력한다.
 * 환경에 따라 값이 흔들려 CI 기본 실행에는 부적합하므로 `PERF=1` 일 때만 돈다.
 */
test.skip(!process.env.PERF, 'PERF=1 일 때만 실행하는 성능 측정 spec');

const REPEAT = 3;
// 측정 대상 입력 이벤트 — 한 클릭이 이 세 이벤트를 만들고 그중 가장 느린 것이 그 클릭의 응답 시간이다.
const CLICK_EVENTS = ['pointerdown', 'pointerup', 'click'];

interface ClickMeasure {
  duration: number;
  longTask: number;
  // 그 사이 가장 긴 Long Task 하나 — 합(longTask)은 작업을 여러 조각으로 나눠도 그대로라, 쪼개짐은 최대값으로 본다(WD-1355).
  longTaskMax: number;
}

/** 페이지 스크립트보다 먼저 Event Timing·Long Task 관측자를 걸어 둔다. */
async function installObservers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const events: Array<{ name: string; startTime: number; duration: number }> = [];
    const longTasks: Array<{ startTime: number; duration: number }> = [];
    const collectEvents = (entries: PerformanceEntry[]) => {
      for (const e of entries) events.push({ name: e.name, startTime: e.startTime, duration: e.duration });
    };
    const collectTasks = (entries: PerformanceEntry[]) => {
      for (const e of entries) longTasks.push({ startTime: e.startTime, duration: e.duration });
    };
    const eventObserver = new PerformanceObserver((list) => collectEvents(list.getEntries()));
    // durationThreshold 16 이 Event Timing 이 허용하는 최소값이다 — 그보다 짧은 입력은 기록되지 않는다.
    eventObserver.observe({ type: 'event', durationThreshold: 16, buffered: true } as PerformanceObserverInit);
    const taskObserver = new PerformanceObserver((list) => collectTasks(list.getEntries()));
    taskObserver.observe({ type: 'longtask', buffered: true });
    // 콜백은 낮은 우선순위라 늦게 올 수 있으므로, 읽을 때 takeRecords 로 아직 안 온 항목까지 거둔다.
    (window as unknown as Record<string, unknown>).__wd1355Flush = (since: number) => {
      collectEvents(eventObserver.takeRecords());
      collectTasks(taskObserver.takeRecords());
      return {
        events: events.filter((e) => e.startTime >= since),
        longTasks: longTasks.filter((t) => t.startTime >= since),
      };
    };
  });
}

/** 클릭 하나를 실행하고, 그 클릭 이후에 쌓인 입력 duration 최대값과 Long Task 합을 돌려준다. */
async function measureClick(page: Page, click: () => Promise<void>, settled: () => Promise<void>): Promise<ClickMeasure> {
  const since = await page.evaluate(() => performance.now());
  await click();
  await settled();
  // 클릭 결과 렌더가 끝난 뒤 몇 프레임을 더 흘려 늦게 도착하는 항목까지 거둔다.
  await waitTwoFrames(page);
  await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
  const { events, longTasks } = await page.evaluate(
    (s) =>
      (window as unknown as { __wd1355Flush: (t: number) => { events: Array<{ name: string; duration: number }>; longTasks: Array<{ duration: number }> } }).__wd1355Flush(s),
    since,
  );
  const duration = Math.max(0, ...events.filter((e) => CLICK_EVENTS.includes(e.name)).map((e) => e.duration));
  const longTask = longTasks.reduce((sum, t) => sum + t.duration, 0);
  const longTaskMax = Math.max(0, ...longTasks.map((t) => t.duration));
  return { duration: Math.round(duration), longTask: Math.round(longTask), longTaskMax: Math.round(longTaskMax) };
}

/**
 * (WD-1355) 다음 pointerdown 부터 인스펙터 「타입 이름」 칸이 expected 가 되고 대기 표시(aria-busy)가 풀린 첫 프레임까지의 ms 를
 * 페이지 안에서 재는 약속을 걸어 둔다. Playwright 의 expect 재시도 간격에 묶이지 않도록 rAF 마다 확인한다 — rAF 는 메인 스레드가
 * 막힌 동안 돌지 않으므로 「그 값이 화면에 처음 그려질 프레임」에 가깝다.
 * 5초 안에 조건을 만족하지 못하면 -1 로 끝낸다 — 클릭이 빗나가도 테스트 제한 시간까지 매달리지 않게 한다.
 */
async function armInspectorReady(page: Page, expected: string): Promise<void> {
  await page.evaluate((name) => {
    const w = window as unknown as Record<string, unknown>;
    w.__wd1355Ready = new Promise<number>((resolve) => {
      let start: number | null = null;
      const deadline = performance.now() + 5000;
      document.addEventListener('pointerdown', (e) => (start = e.timeStamp), { capture: true, once: true });
      const check = () => {
        if (performance.now() > deadline) {
          resolve(-1);
          return;
        }
        const content = document.querySelector('[data-testid="model-inspector-content"]');
        // 「타입 이름」 칸은 id 가 entity-type-<id> 다(EntityInspector).
        const input = content?.querySelector<HTMLInputElement>('[data-testid="entity-inspector"] input[id^="entity-type-"]');
        if (start != null && input?.value === name && content?.getAttribute('aria-busy') !== 'true') {
          resolve(Math.round(performance.now() - start));
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
  }, expected);
}

/** armInspectorReady 가 잰 값을 읽는다. */
async function readInspectorReady(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __wd1355Ready: Promise<number> }).__wd1355Ready);
}

// 판정 근거(WD-1435): 실제 브라우저의 PerformanceObserver(INP·long task)로 재는 성능 측정이라 happy-dom 에서 잴 수 없다 — E2E 유지(@input).
test('지식 모델 클릭 INP — 수정 모드 진입과 타입 선택', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  test.setTimeout(180_000);
  await installObservers(page);
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  // 운영 크기에 가까운 스키마(24타입·타입당 속성 10)로 덮어쓴다 — 나중에 등록한 route 가 앞선다.
  const largeSchema = createLargeOntologySchema();
  await mockApi(page, 'GET', '/api/v1/ontology', largeSchema);
  await mockApi(page, 'GET', '/api/v1/ontology/1', largeSchema);

  const toggle = page.getByRole('button', { name: '수정 모드' });
  await gotoUntilReady(page, '/knowledge-graph/model', toggle);
  // 캔버스가 그려지고 레이아웃이 가라앉은 뒤에 재야 초기 로드 비용이 섞이지 않는다.
  await expect(page.getByTestId('schema-graph')).toBeVisible();
  await page.waitForTimeout(1500);

  // 스로틀은 준비가 끝난 뒤에 건다 — 로딩까지 느려져 타임아웃이 나는 것을 피한다.
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  const editMode: number[] = [];
  const selectType: number[] = [];
  const editModeLongTask: number[] = [];
  const selectTypeLongTask: number[] = [];
  const selectTypeLongTaskMax: number[] = [];
  const selectTypeReady: number[] = [];
  const switchType: number[] = [];
  const switchTypeLongTaskMax: number[] = [];
  const switchTypeReady: number[] = [];

  for (let i = 0; i < REPEAT; i++) {
    const enter = await measureClick(
      page,
      () => toggle.click(),
      () => expect(page.getByTestId('model-inspector')).toBeVisible(),
    );
    editMode.push(enter.duration);
    editModeLongTask.push(enter.longTask);

    await armInspectorReady(page, 'Incident');
    const select = await measureClick(
      page,
      () => page.getByTestId('outline-entity-1').click(),
      () => expect(page.getByLabel('타입 이름')).toHaveValue('Incident'),
    );
    selectType.push(select.duration);
    selectTypeLongTask.push(select.longTask);
    selectTypeLongTaskMax.push(select.longTaskMax);
    selectTypeReady.push(await readInspectorReady(page));
    await page.waitForTimeout(500);

    // 다른 타입으로 바꾸기(Incident → Building) — 이전 인스펙터가 언마운트되고 새 인스펙터가 붙는 흔한 경로도 잰다(WD-1355).
    await armInspectorReady(page, 'Building');
    const swap = await measureClick(
      page,
      () => page.getByTestId('outline-entity-2').click(),
      () => expect(page.getByLabel('타입 이름')).toHaveValue('Building'),
    );
    switchType.push(swap.duration);
    switchTypeLongTaskMax.push(swap.longTaskMax);
    switchTypeReady.push(await readInspectorReady(page));

    // 수정 모드를 나가면 선택도 초기화된다 — 측정에 넣지 않고 다음 반복의 출발 상태로 되돌린다.
    await toggle.click();
    await expect(page.getByTestId('model-inspector')).toHaveCount(0);
    await page.waitForTimeout(500);
  }

  console.log(
    `WD1355_PERF ${JSON.stringify({ editMode, selectType, editModeLongTask, selectTypeLongTask, selectTypeLongTaskMax, selectTypeReady, switchType, switchTypeLongTaskMax, switchTypeReady })}`,
  );
});
