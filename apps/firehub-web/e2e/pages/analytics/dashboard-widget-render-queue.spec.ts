import type { Page, Route } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 대시보드 위젯 그리기 차례 큐 (WD-1072) — 실제 브라우저 프레임을 봐야 하는 것만 남은 E2E.
 * 모든 위젯이 차례대로 그려짐·새로고침 중 스피너 없음·표로 보기·0행·표 위젯 스피너 없음은 vitest(DashboardEditorPage.widgets.test.tsx)로 옮겼다.
 * 순서는 단위 시험(widget-render-queue.test.ts)이 본다(WD-1113).
 */

// 위젯 6개(3행 x 4칸 = 약 1500px)가 스크롤 없이 모두 보이게 연다 — 화면 밖 위젯은 조회를 미루고, 부하 아래 scrollIntoView 가 흔들렸다
test.use({ viewport: { width: 1280, height: 1800 } });

type ChartType = 'BAR' | 'LINE' | 'AREA' | 'SCATTER' | 'PIE' | 'TABLE';
const TYPES: ChartType[] = ['BAR', 'LINE', 'AREA', 'SCATTER', 'PIE', 'BAR'];
/** 종류마다 위젯 하나씩 — 6번째가 표(TABLE) 위젯이다 */
const ALL_TYPES: ChartType[] = ['BAR', 'LINE', 'AREA', 'SCATTER', 'PIE', 'TABLE'];

/** 120행 데이터(애니메이션 끄는 기준 100행 초과) — cat(문자)은 막대·선·영역·파이, n(숫자)은 산점도 X 축이다 */
const rows = Array.from({ length: 120 }, (_, i) => ({ cat: `c${i}`, n: i, v: (i * 7) % 100 }));

/** 위젯 종류별 차트 정의 — 6번째를 바꿔 표(TABLE) 위젯 변형을 만든다 */
const makeCharts = (types: ChartType[]) =>
  types.map((chartType, i) =>
    createChart({ id: i + 1, name: `위젯 ${i + 1}`, chartType, config: { xAxis: chartType === 'SCATTER' ? 'n' : 'cat', yAxis: ['v'] } }),
  );

interface SetupOptions {
  /** 차트별 단건 데이터 라우트 가로채기(응답을 붙잡을 때 쓴다) */
  onData?: (chartId: number, route: Route) => Promise<void> | void;
  /** 위젯 종류 덮어쓰기 */
  types?: ChartType[];
  /** 차트별 응답 행 덮어쓰기 — undefined 를 돌려주면 기본 120행 */
  rowsOf?: (chartId: number) => typeof rows | undefined;
}

/** 차트 단건 데이터 응답 본문 */
const dataBody = (chart: ReturnType<typeof createChart>, chartRows: typeof rows) =>
  JSON.stringify({
    chart,
    queryResult: createQueryResult({ columns: ['cat', 'n', 'v'], rows: chartRows, totalRows: chartRows.length }),
  });

/** 위젯 6개 대시보드 모킹(viewport 를 키워 모두 화면 안에 둔다). 차트별 단건 데이터 라우트는 onData 로 가로챌 수 있다. */
async function setup(page: Page, { onData, types = TYPES, rowsOf }: SetupOptions = {}) {
  const charts = makeCharts(types);
  const dashboard = createDashboard({
    id: 1,
    widgets: charts.map((c, i) =>
      createWidget({
        id: 100 + i,
        chartId: c.id,
        chartName: c.name,
        chartType: c.chartType,
        positionX: (i % 2) * 6,
        positionY: Math.floor(i / 2) * 4,
        width: 6,
        height: 4,
      }),
    ),
  });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([]));
  for (const c of charts) {
    await mockApi(page, 'GET', `/api/v1/analytics/charts/${c.id}`, c);
    await page.route(
      (url) => url.pathname === `/api/v1/analytics/charts/${c.id}/data`,
      async (route) => {
        if (onData) await onData(c.id, route);
        const chartRows = rowsOf?.(c.id) ?? rows;
        return route.fulfill({ status: 200, contentType: 'application/json', body: dataBody(c, chartRows) });
      },
    );
  }
}

const card = (page: Page, name: string) =>
  page.locator('[data-slot="card"]').filter({ has: page.getByText(name, { exact: true }) });

test.describe('대시보드 위젯 — 애니메이션 끄기 (WD-1072)', { tag: '@layout' }, () => {
  /** 애니메이션 관찰 결과(브라우저 안 __animReport 가 돌려준다) */
  interface AnimReport {
    barInserted: number;
    lineCount: number;
    lineDashes: number;
    areaCount: number;
    clipRects: number;
    clipWidths: number;
  }

  // recharts 3.7 은 시리즈 종류마다 애니메이션 방식이 달라 「d 가 바뀐 횟수」 하나로는 잡히지 않는다(WD-1113).
  // - 막대(Bar): 프레임마다 d 를 바꾸지 않고 <path> 를 새로 꽂는다 → 꽂힌 막대 path 수와 서로 다른 d 개수가 행 수의 몇 배가 된다
  // - 선(Line): 처음 그릴 때 .recharts-line-curve 의 stroke-dasharray 를 프레임마다 바꾼다 → 끄면 이 속성이 아예 없다
  // - 영역(Area): 애니메이션이 켜졌을 때만 clipPath(animationClipPath-*) 안 사각형으로 드러낸다 → 끄면 이 clipPath 가 없다
  // 막대·선·영역을 위젯 하나씩만 두어(6번째는 TABLE) 종류만으로 위젯이 정해지게 한다 —
  // 떼어진 노드에서 카드 제목을 읽지 않아도 된다. 고정 대기 없이 관찰값이 멈출 때까지 기다린다.
  test('행 100개 넘는 막대·선·영역 차트는 애니메이션 없이 그려진다 (WD-1072)', async ({ authenticatedPage: page }) => {
    test.setTimeout(60_000);
    await page.addInitScript(() => {
      // 관찰 대상 표 — 요소를 종류별로 한 번만 세고(WeakSet), attr 이 있으면 그 속성이 거쳐 간 값도 모은다
      const SPECS = [
        { key: 'bar', selector: '.recharts-bar-rectangle path' },
        { key: 'line', selector: '.recharts-line-curve', attr: 'stroke-dasharray' },
        { key: 'area', selector: '.recharts-area-area' },
        { key: 'clip', selector: 'clipPath[id^="animationClipPath-"] rect', attr: 'width' },
      ];
      const state = SPECS.map((spec) => ({
        ...spec,
        nodes: new WeakSet<Element>(),
        count: 0,
        values: new Set<string>(),
      }));

      /** 요소 하나를 표의 항목별로 기록한다 — 꽂힐 때와 속성이 바뀔 때 모두 부른다 */
      const record = (el: Element) => {
        for (const s of state) {
          if (!el.matches(s.selector)) continue;
          if (!s.nodes.has(el)) {
            s.nodes.add(el);
            s.count += 1;
          }
          const v = s.attr ? el.getAttribute(s.attr) : null;
          if (v) s.values.add(v);
        }
      };
      const all = SPECS.map((s) => s.selector).join(', ');
      const scan = (root: Element) => {
        record(root);
        root.querySelectorAll(all).forEach(record);
      };
      new MutationObserver((list) => {
        for (const m of list) {
          if (m.type === 'attributes' && m.target instanceof Element) record(m.target);
          m.addedNodes.forEach((n) => n instanceof Element && scan(n));
        }
      }).observe(document, {
        attributes: true,
        attributeFilter: ['stroke-dasharray', 'width'],
        subtree: true,
        childList: true,
      });
      const find = (key: string) => state.find((s) => s.key === key)!;
      // 막대 관찰을 새로 시작한다 — 새로고침으로 값이 바뀐 뒤의 갱신만 세기 위해서다
      (window as unknown as { __resetBar: () => void }).__resetBar = () => {
        const bar = find('bar');
        bar.count = 0;
        bar.nodes = new WeakSet<Element>();
      };
      (window as unknown as { __animReport: () => unknown }).__animReport = () => ({
        barInserted: find('bar').count,
        lineCount: find('line').count,
        lineDashes: find('line').values.size,
        areaCount: find('area').count,
        clipRects: find('clip').count,
        clipWidths: find('clip').values.size,
      });
    });
    // 막대는 새로고침 때 값을 바꿔 돌려준다(갱신 애니메이션을 일으킬 입력)
    let shifted = false;
    const shiftedRows = rows.map((row, i) => ({ ...row, v: ((i * 13) % 100) + 1 }));
    await setup(page, {
      types: ALL_TYPES,
      rowsOf: (chartId) => (shifted && chartId === 1 ? shiftedRows : undefined),
    });
    await page.goto('/analytics/dashboards/1');
    await expect(page.locator('[data-testid="chart-figure"][data-has-drawing="true"]')).toHaveCount(5, { timeout: 30_000 });

    const report = () =>
      page.evaluate(() => JSON.stringify((window as unknown as { __animReport: () => unknown }).__animReport()));
    // 관찰값이 멈출 때까지(연속 두 번 읽은 값이 같고 extraCond 를 만족할 때까지) 기다린 뒤 그 값을 돌려준다 — 애니메이션이 있었다면 끝난 뒤다
    const waitStable = async (extraCond?: (r: AnimReport) => boolean) => {
      let prev = '';
      await expect
        .poll(
          async () => {
            const cur = await report();
            const stable = cur === prev && (!extraCond || extraCond(JSON.parse(cur) as AnimReport));
            prev = cur;
            return stable;
          },
          { timeout: 15_000, intervals: [300] },
        )
        .toBe(true);
      return JSON.parse(prev) as AnimReport;
    };
    const first = await waitStable();
    // 첫 그리기 관찰 — 선·영역은 여기서 판정한다(아래 막대 새로고침은 선·영역 값을 바꾸지 않는다)
    // 막대·선·영역이 실제로 그려져 관찰됐다(관찰이 비어 통과하는 일을 막는다)
    expect(first.barInserted, '막대 path 관찰').toBeGreaterThan(0);
    expect(first.lineCount, '선 관찰').toBeGreaterThan(0);
    expect(first.areaCount, '영역 관찰').toBeGreaterThan(0);

    // 막대: 첫 그리기는 다른 위젯 그리기와 겹쳐 프레임 수가 들쭉날쭉하다(켜도 끈 경우와 같은 수가 나온 적 있다).
    // 모두 그려 한가해진 뒤 값을 바꿔 새로고침하면 켜진 경우 갱신 애니메이션이 프레임마다 path 를 새로 꽂는다
    // (관측: 켬 약 3000개 / 끔 238개 — 행 120개). 관찰을 비우고 그 뒤만 센다.
    await page.evaluate(() => (window as unknown as { __resetBar: () => void }).__resetBar());
    shifted = true;
    const refreshed = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/analytics/charts/1/data');
    await card(page, '위젯 1').locator('button[title="새로고침"]').click();
    await refreshed;
    // 갱신된 막대가 실제로 꽂힌 뒤(barInserted > 0)에 멈춘 값을 읽는다
    const after = await waitStable((r) => r.barInserted > 0);

    // 방식마다 따로 판정한다 — soft 라 하나가 실패해도 나머지 판정도 함께 보고된다
    // 막대: 끄면 새 값 한 벌(+재측정 한 벌)만 꽂힌다. 행 수의 3배를 넘으면 프레임마다 다시 꽂은 것이다
    expect.soft(after.barInserted, '막대(위젯 1) 갱신 때 꽂힌 path 수').toBeLessThanOrEqual(rows.length * 3);
    // 선: 끄면 stroke-dasharray 를 쓰지 않는다(켜면 수십 가지 값)
    expect.soft(first.lineDashes, '선(위젯 2) stroke-dasharray 값 개수').toBeLessThanOrEqual(1);
    // 영역: 끄면 애니메이션 clipPath 사각형이 아예 없다(켜면 폭이 수십 번 바뀐다)
    expect.soft(first.clipRects, '영역(위젯 3) animationClipPath 사각형 수').toBe(0);
    expect.soft(first.clipWidths, '영역(위젯 3) animationClipPath 폭 값 개수').toBe(0);
  });
});
