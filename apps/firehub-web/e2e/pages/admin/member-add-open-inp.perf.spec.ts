import type { Page } from '@playwright/test';

import type { MemberLookupResponse } from '@/types/user';

import { createRole, createUser } from '../../factories/auth.factory';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit';

/**
 * (WD-1595) 「멤버 추가」 다이얼로그 열기 클릭 응답성 측정 하네스.
 *
 * /admin/users 에서 「멤버 추가」 버튼을 누르는 순간의 Event Timing duration(pointerdown/pointerup/click 중 최대),
 * 클릭 뒤 Long Task 최대·합, 클릭 → 다이얼로그가 처음 그려지기까지의 ms(visibleMs)를 CPU 4x 스로틀 아래서 5회 잰다.
 * 다이얼로그 열기를 React 전환(startTransition)으로 그려 클릭과 겹치는 long task 를 없앤 효과(WD-1595)를
 * 전후로 같은 모양으로 비교하려는 도구이므로 시간 단언은 하지 않고 결과를 `WD1595_PERF {...}` JSON 한 줄로만 출력한다.
 * 환경에 따라 값이 흔들려 CI 기본 실행에는 부적합하므로 `PERF=1` 일 때만 돈다.
 *
 * 측정은 반드시 프로덕션 빌드로 한다 — 기본 dev 서버의 최적화 안 된 React 는 long task 를 약 2배 부풀려 대표성이 없다:
 *   PERF=1 E2E_SERVER=preview pnpm exec playwright test e2e/pages/admin/member-add-open-inp.perf.spec.ts
 * long task 는 한 페이지에서 처음 여는 콜드 오픈에만 생기고(이후 열기는 0), 그 첫 열기가 실제 사용자 경로이므로
 * 5회 각각을 새 브라우저 컨텍스트(테스트마다 fixture 가 새로 만든다 — 같은 페이지 리로드는 모듈·캐시가 데워져 콜드가
 * 재현되지 않았다)의 첫 열기로 잰다. 그래서 반복을 한 테스트의 루프가 아니라 직렬 테스트 5개로 두고 결과를 모아 한 줄로 출력한다.
 * `E2E_REUSE_APP=1`(앱 이어 쓰기)과 함께 돌리지 않는다 — 문서를 이어 쓰면 콜드 첫 열기 전제가 깨진다.
 *
 * 측정 구간 안에서 Playwright 의 locator 질의(getByRole 대기·액션 가능성 확인)가 돌면 그 비용이 섞이므로,
 * 버튼 좌표는 스로틀 전에 미리 구해 두고 `page.mouse.click(x, y)` 로 누른 뒤 고정 1500ms 만 기다린다.
 */
test.skip(!process.env.PERF, 'PERF=1 일 때만 실행하는 성능 측정 spec');

const REPEAT = 5;
// 운영 크기에 가까운 멤버 목록 — 다이얼로그 뒤 배경 표가 클 때의 열기 비용을 재려는 것이다.
const USER_COUNT = 41;
// 측정 대상 입력 이벤트 — 한 클릭이 이 세 이벤트를 만들고 그중 가장 느린 것이 그 클릭의 응답 시간이다.
const CLICK_EVENTS = ['pointerdown', 'pointerup', 'click'];
// 클릭 뒤 고정 대기(ms) — 열기 렌더와 늦게 도착하는 관측 항목이 모두 끝나도록 충분히 둔다. long task 는 이 창 안의 것을 모두 센다.
const SETTLE_MS = 1500;
// 목록이 그려진 뒤 클릭 전 대기(ms) — 초기 로드의 남은 작업이 측정 창에 섞이지 않게 가라앉힌다.
const WARMUP_MS = 1500;

const ROLES = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
];
const USERS = Array.from({ length: USER_COUNT }, (_, i) =>
  createUser({
    id: i + 1,
    name: `멤버 ${i + 1}`,
    username: `member${i + 1}@acme.io`,
    email: `member${i + 1}@acme.io`,
    membershipRole: i === 0 ? 'OWNER' : 'MEMBER',
  }),
);
const LOOKUP_NEW: MemberLookupResponse = { status: 'NEW', userId: null, name: null };

interface OpenMeasure {
  duration: number;
  longTask: number;
  longTaskMax: number;
  visibleMs: number;
}

interface PerfWindow {
  /** 측정 시작 — 이 시각 뒤의 항목만 세고, 다음 pointerdown 부터 「다이얼로그 표시」 시계를 건다. */
  __wd1595Arm: () => void;
  /** 측정 끝 — 시작 뒤에 쌓인 입력·Long Task 와 클릭 → 표시 ms(못 잡았으면 -1)를 돌려준다. */
  __wd1595Flush: () => {
    events: Array<{ name: string; duration: number }>;
    longTasks: Array<{ duration: number }>;
    visibleMs: number;
  };
}

/** 페이지 스크립트보다 먼저 Event Timing·Long Task 관측자와 「클릭 → 다이얼로그 표시」 시계를 걸어 둔다. */
async function installObservers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // 두 관측자가 같은 모양으로 모은다 — long task 의 name(대개 'self')은 쓰지 않는다.
    type Entry = { name: string; startTime: number; duration: number };
    const events: Entry[] = [];
    const longTasks: Entry[] = [];
    const collect = (into: Entry[], entries: PerformanceEntry[]) => {
      for (const e of entries) into.push({ name: e.name, startTime: e.startTime, duration: e.duration });
    };
    const eventObserver = new PerformanceObserver((list) => collect(events, list.getEntries()));
    // durationThreshold 16 이 Event Timing 이 허용하는 최소값이다 — 그보다 짧은 입력은 기록되지 않는다.
    eventObserver.observe({ type: 'event', durationThreshold: 16, buffered: true } as PerformanceObserverInit);
    const taskObserver = new PerformanceObserver((list) => collect(longTasks, list.getEntries()));
    taskObserver.observe({ type: 'longtask', buffered: true });

    let since = 0;
    let start: number | null = null;
    let visibleMs = -1;
    const w = window as unknown as Record<string, unknown>;
    // 클릭 → 다이얼로그 표시 시계: 다음 pointerdown 의 timeStamp 를 시작점으로 잡고, 그 뒤 [role=dialog] 가 처음
    // DOM 에 붙으면 rAF + setTimeout(0) 으로 「그 변화가 실제 한 프레임에 그려진 뒤」 시각을 기록한다.
    // 측정 창 안에서 도는 콜백이라 문서 전체 질의 대신 새로 붙은 노드만 본다 — 측정값에 섞이는 비용을 줄인다.
    w.__wd1595Arm = () => {
      since = performance.now();
      document.addEventListener('pointerdown', (e) => (start = e.timeStamp), { capture: true, once: true });
      const mutationObserver = new MutationObserver((records) => {
        const appeared = records.some((r) =>
          Array.from(r.addedNodes).some(
            (n) => n instanceof Element && (n.matches('[role="dialog"]') || n.querySelector('[role="dialog"]') !== null),
          ),
        );
        if (start == null || !appeared) return;
        mutationObserver.disconnect();
        const clickedAt = start;
        requestAnimationFrame(() =>
          setTimeout(() => {
            visibleMs = Math.round(performance.now() - clickedAt);
          }, 0),
        );
      });
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    };
    // 콜백은 낮은 우선순위라 늦게 올 수 있으므로, 읽을 때 takeRecords 로 아직 안 온 항목까지 거둔다.
    w.__wd1595Flush = () => {
      collect(events, eventObserver.takeRecords());
      collect(longTasks, taskObserver.takeRecords());
      return {
        events: events.filter((e) => e.startTime >= since),
        longTasks: longTasks.filter((t) => t.startTime >= since),
        visibleMs,
      };
    };
  });
}

/**
 * 좌표 클릭 하나를 실행하고, 그 클릭 이후에 쌓인 입력 duration 최대값·Long Task 최대/합·표시 시각을 돌려준다.
 * 클릭 뒤에는 locator 질의 없이 고정 시간만 기다린다 — 측정 구간에 Playwright 폴링 비용이 섞이지 않게 한다.
 */
async function measureOpenClick(page: Page, x: number, y: number): Promise<OpenMeasure> {
  await page.evaluate(() => (window as unknown as PerfWindow).__wd1595Arm());
  await page.mouse.click(x, y);
  await page.waitForTimeout(SETTLE_MS);
  const { events, longTasks, visibleMs } = await page.evaluate(() => (window as unknown as PerfWindow).__wd1595Flush());
  const duration = Math.max(0, ...events.filter((e) => CLICK_EVENTS.includes(e.name)).map((e) => e.duration));
  const longTask = longTasks.reduce((sum, t) => sum + t.duration, 0);
  const longTaskMax = Math.max(0, ...longTasks.map((t) => t.duration));
  return {
    duration: Math.round(duration),
    longTask: Math.round(longTask),
    longTaskMax: Math.round(longTaskMax),
    visibleMs,
  };
}

// 5개 테스트의 결과를 모아 afterAll 에서 한 줄로 낸다 — serial 이라 한 워커가 순서대로 돈다.
// 실패한 회차가 있으면 n 이 REPEAT 보다 작다 — 부분 결과를 완전한 결과로 읽지 않게 함께 낸다.
const results: OpenMeasure[] = [];

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.afterAll(() => {
  console.log(`WD1595_PERF ${JSON.stringify({ n: results.length, runs: results })}`);
});

// 판정 근거(WD-1435): 실제 브라우저의 PerformanceObserver(INP·long task)로 재는 성능 측정이라 happy-dom 에서 잴 수 없다 — E2E 유지(@input).
for (let run = 1; run <= REPEAT; run++) {
  test(`멤버 추가 다이얼로그 열기 클릭 INP — CPU 4x 콜드 첫 열기 ${run}/${REPEAT}`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await installObservers(page);
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/roles', ROLES);
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse(USERS, { size: 50 }));
    await mockApi(page, 'POST', '/api/v1/users/member-lookup', LOOKUP_NEW);

    const addButton = page.getByRole('button', { name: '멤버 추가' });
    await gotoUntilReady(page, '/admin/users', addButton);
    // 목록이 그려지고 레이아웃이 가라앉은 뒤에 재야 초기 로드 비용이 섞이지 않는다.
    await expect(page.getByText(`member${USER_COUNT}@acme.io`).first()).toBeVisible();
    await page.waitForTimeout(WARMUP_MS);

    // 측정 구간 밖에서 버튼 좌표를 구한다 — 이후 클릭은 locator 없이 좌표로만 한다.
    const box = await addButton.boundingBox();
    if (!box) throw new Error('「멤버 추가」 버튼 좌표를 구하지 못했다');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    // 스로틀은 준비가 끝난 뒤에 건다 — 로딩까지 느려져 타임아웃이 나는 것을 피한다.
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    const m = await measureOpenClick(page, x, y);
    // 측정 구간 밖에서 열렸는지 확인한다 — 클릭이 빗나갔으면 값이 무의미하므로 실패시킨다.
    await expect(page.getByRole('dialog')).toHaveCount(1);
    results.push(m);
  });
}
