import type { Page } from '@playwright/test';

import { ONTOLOGY_GRAPH_NODE_KEYS } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { markReusedPageDirty } from '../../fixtures/reuse-app';
import { waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/**
 * WD-1282 — 그래프 탐색(인스턴스 그래프) 캔버스의 평탄 모드 필터(검색·타입 칩)는 요소를 지우고 다시 만들지 않고,
 * cytoscape 숨김 클래스(filtered-out)만 바꾼다. cy 인스턴스는 dev/E2E 빌드에서 window.__ontologyCy 로 노출된다.
 */

const KEYS = ONTOLOGY_GRAPH_NODE_KEYS;

/**
 * cy 와 window 에 대해 임의의 식을 평가한다. fn 은 문자열로 직렬화돼 브라우저에서 실행되므로
 * 바깥 변수를 참조할 수 없다 — 필요한 값은 win 으로 주고받는다.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function evalCy<T>(page: Page, fn: (cy: any, win: any) => T): Promise<T> {
  return page.evaluate(`(${fn.toString()})(window.__ontologyCy, window)`) as Promise<T>;
}

/** cy.add·cy.remove 호출 수와 layoutstop 수를 세기 시작한다(그래프가 다 뜬 뒤에 호출한다). */
async function countCalls(page: Page) {
  await evalCy(page, (cy, win) => {
    win.__adds = 0;
    win.__removes = 0;
    win.__layoutStops = 0;
    const add = cy.add.bind(cy);
    const remove = cy.remove.bind(cy);
    cy.add = (...args: unknown[]) => {
      win.__adds += 1;
      return add(...args);
    };
    cy.remove = (...args: unknown[]) => {
      win.__removes += 1;
      return remove(...args);
    };
    cy.on('layoutstop', () => {
      win.__layoutStops += 1;
    });
  });
}

/** 요소 재생성·레이아웃 카운터를 읽는다. */
const counters = (page: Page) =>
  evalCy(page, (_cy, win) => ({ adds: win.__adds, removes: win.__removes, layoutStops: win.__layoutStops }));

/** 타입 필터 칩(이름 뒤가 공백이거나 끝) */
function chip(page: Page, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.getByTestId('type-filter-panel').getByRole('button', { name: new RegExp(`^${escaped}(\\s|$)`) });
}

const nodeCount = (page: Page, n: number) =>
  expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(n));

/** 노드 좌표(키는 win 으로 넘긴다 — evalCy 의 fn 은 바깥 변수를 못 본다) */
async function pos(page: Page, key: string) {
  await page.evaluate((k) => ((window as unknown as { __key: string }).__key = k), key);
  return evalCy(page, (cy, win) => {
    const p = cy.getElementById(win.__key).position();
    return { x: p.x as number, y: p.y as number };
  });
}

/** 그래프 탐색 화면으로 진입해 7노드가 뜰 때까지 기다린다. */
async function openExplore(page: Page) {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await page.goto('/knowledge-graph/explore');
  await nodeCount(page, 7);
  await expect.poll(() => evalCy(page, (cy) => cy.nodes().length)).toBe(7);
  // (WD-1686) 평탄 배치는 워커 결과를 나중에 적용한다 — 좌표를 직접 만지는 시험이 결과에 덮이지 않도록 「배치 중…」 표시가 내려간 뒤에 시작한다.
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
}

/** 지식 모델 화면에서 Incident 타입을 눌러 「숨은 채 들어온」 드릴다운 상태(2노드 표시)로 간다. */
async function drillDownIncident(page: Page) {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await page.goto('/knowledge-graph/model');
  await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
  await waitForSchemaCanvas(page);
  await page.evaluate(() => {
    (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
      .nodes('[label = "Incident"]')
      .emit('tap');
  });
  // WD-1680: 읽기 모드 tap 은 상세 패널을 연다 — 패널의 「그래프 탐색에서 보기」로 드릴다운한다.
  await page.getByTestId('type-detail-panel').getByRole('button', { name: '그래프 탐색에서 보기' }).click();
  await nodeCount(page, 2);
  // (WD-1689) 평탄 배치는 워커 결과를 나중에 적용하므로 data-node-count 가 2 가 된 때는 아직 흩뿌림 좌표다.
  // 표시(「배치 중…」)는 노드 수가 바뀐 뒤 한 프레임 늦게 올라오므로 표시가 없다는 것만으로는 배치 전인지 후인지 가릴 수 없다 —
  // 워커가 결과를 낸 것(E2E/DEV 빌드 전용 카운터)을 먼저 기다리고, 그 뒤 표시가 내려가(마감·좌표 캐시 반영) 있어야 좌표가 최종 값이다.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __ontologyEulerWorkerRuns?: number }).__ontologyEulerWorkerRuns ?? 0))
    .toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
}

const tapNode = (page: Page, key: string) =>
  page.evaluate((k) => {
    (window as unknown as { __ontologyCy: { getElementById(id: string): { emit(e: string): void } } }).__ontologyCy
      .getElementById(k)
      .emit('tap');
  }, key);

const collapsedCount = (page: Page) => evalCy(page, (cy) => cy.nodes('.cy-expand-collapse-collapsed-node').length);
const groupCount = (page: Page) => evalCy(page, (cy) => cy.nodes('[?isGroup]').length);

// 판정 근거(WD-1435): 실제 Cytoscape 인스턴스의 요소 재생성·레이아웃 실행 횟수·좌표·호버 상태·태스크 경계를 재는 측정이라 happy-dom(캔버스 가짜)으로는 거짓 통과한다 — E2E 유지.
test.describe('그래프 탐색 필터 — 요소를 다시 만들지 않고 숨긴다 (WD-1282)', { tag: ['@layout', '@input'] }, () => {
  test('검색·타입 칩으로 걸러도 노드를 다시 만들지 않고 숨김 클래스만 바뀐다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await page.evaluate((k) => {
      const w = window as unknown as { __keep: unknown; __ontologyCy: { getElementById(id: string): unknown } };
      w.__keep = w.__ontologyCy.getElementById(k);
    }, KEYS.incident1);
    await countCalls(page);

    await page.getByPlaceholder('이름 검색').fill('강남');
    await nodeCount(page, 2);
    await expect
      .poll(() =>
        page.evaluate((k) => {
          const w = window as unknown as {
            __keep: unknown;
            __adds: number;
            __removes: number;
            __layoutStops: number;
            __ontologyCy: { nodes(s?: string): { length: number }; getElementById(id: string): unknown };
          };
          return {
            visible: w.__ontologyCy.nodes(':visible').length,
            total: w.__ontologyCy.nodes().length,
            same: w.__ontologyCy.getElementById(k) === w.__keep,
            adds: w.__adds,
            removes: w.__removes,
            layoutStops: w.__layoutStops,
          };
        }, KEYS.incident1),
      )
      .toEqual({ visible: 2, total: 7, same: true, adds: 0, removes: 0, layoutStops: 0 });
    const hiddenInfo = await page.evaluate((k) => {
      const cy = (window as unknown as { __ontologyCy: any }).__ontologyCy; // eslint-disable-line @typescript-eslint/no-explicit-any
      const cause = cy.getElementById(k);
      return {
        filteredOut: cause.hasClass('filtered-out'),
        edgesHidden: cause.connectedEdges().every((e: { hidden(): boolean }) => e.hidden()),
        edgeCount: cause.connectedEdges().length,
      };
    }, KEYS.cause);
    expect(hiddenInfo).toEqual({ filteredOut: true, edgesHidden: true, edgeCount: 1 });

    await page.getByPlaceholder('이름 검색').fill('');
    await nodeCount(page, 7);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(7);
    expect(await counters(page)).toEqual({ adds: 0, removes: 0, layoutStops: 0 });

    await chip(page, 'Building').click();
    await nodeCount(page, 6);
    await expect
      .poll(() =>
        evalCy(page, (cy) => ({
          hidden: cy.nodes('.filtered-out').map((n: { id(): string }) => n.id()),
          visible: cy.nodes(':visible').length,
        })),
      )
      .toEqual({ hidden: [KEYS.building], visible: 6 });
    expect(await counters(page)).toEqual({ adds: 0, removes: 0, layoutStops: 0 });
  });

  test('드래그한 노드와 숨겼다 다시 보인 노드는 원래 좌표로 돌아온다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await page.evaluate(
      ([b]) => {
        (window as unknown as { __ontologyCy: any }).__ontologyCy.getElementById(b).position({ x: 321.5, y: -87.25 }); // eslint-disable-line @typescript-eslint/no-explicit-any
      },
      [KEYS.building],
    );
    const causeBefore = await pos(page, KEYS.cause);
    await countCalls(page);

    await page.getByPlaceholder('이름 검색').fill('강남');
    await nodeCount(page, 2);
    await page.getByPlaceholder('이름 검색').fill('');
    await nodeCount(page, 7);
    await chip(page, 'Cause').click();
    await nodeCount(page, 6);
    await chip(page, 'Cause').click();
    await nodeCount(page, 7);

    await expect.poll(async () => (await pos(page, KEYS.building))?.x).toBeCloseTo(321.5, 5);
    const b = await pos(page, KEYS.building);
    expect(b!.y).toBeCloseTo(-87.25, 5);
    const c = await pos(page, KEYS.cause);
    expect(c!.x).toBeCloseTo(causeBefore!.x, 5);
    expect(c!.y).toBeCloseTo(causeBefore!.y, 5);
    expect((await counters(page)).layoutStops).toBe(0);
  });

  test('드릴다운으로 숨은 채 들어온 노드는 「전체」로 드러날 때 한 번만 부분 배치된다', async ({ authenticatedPage: page }) => {
    await drillDownIncident(page);
    const i1 = await pos(page, KEYS.incident1);
    const i2 = await pos(page, KEYS.incident2);
    await countCalls(page);

    await page.getByTestId('type-filter-panel').getByRole('button', { name: '전체' }).click();
    await nodeCount(page, 7);
    await expect.poll(async () => (await counters(page)).layoutStops).toBe(1);
    expect(await counters(page)).toEqual({ adds: 0, removes: 0, layoutStops: 1 });
    const i1b = await pos(page, KEYS.incident1);
    const i2b = await pos(page, KEYS.incident2);
    expect(i1b!.x).toBeCloseTo(i1!.x, 5);
    expect(i1b!.y).toBeCloseTo(i1!.y, 5);
    expect(i2b!.x).toBeCloseTo(i2!.x, 5);
    expect(i2b!.y).toBeCloseTo(i2!.y, 5);
    // 새로 드러난 5노드는 한 점에 겹치지 않는다.
    const others = [KEYS.building, KEYS.cause, KEYS.damage, KEYS.equipment, KEYS.regulation];
    const seen = new Set<string>();
    for (const k of others) {
      const p = (await pos(page, k))!;
      seen.add(`${p.x.toFixed(2)},${p.y.toFixed(2)}`);
    }
    expect(seen.size).toBe(5);
  });

  test('숨은 노드가 있는 채 묶기를 켰다 꺼도, 숨은 노드는 드러날 때 배치된다', async ({ authenticatedPage: page }) => {
    await drillDownIncident(page);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page)).toBe(1);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page)).toBe(0);
    await nodeCount(page, 2);
    await countCalls(page);

    await page.getByTestId('type-filter-panel').getByRole('button', { name: '전체' }).click();
    await nodeCount(page, 7);
    await expect.poll(async () => (await counters(page)).layoutStops).toBe(1);
  });

  test('드래그 → 칩 끄기 → 묶기 켜기·끄기 → 칩 켜기 뒤에도 드래그 좌표가 남는다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await page.evaluate(
      ([b]) => {
        (window as unknown as { __ontologyCy: any }).__ontologyCy.getElementById(b).position({ x: 321.5, y: -87.25 }); // eslint-disable-line @typescript-eslint/no-explicit-any
      },
      [KEYS.building],
    );
    await chip(page, 'Building').click();
    await nodeCount(page, 6);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page)).toBeGreaterThan(0);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page)).toBe(0);
    await chip(page, 'Building').click();
    await nodeCount(page, 7);

    await expect.poll(async () => (await pos(page, KEYS.building))?.x).toBeCloseTo(321.5, 5);
    expect((await pos(page, KEYS.building))!.y).toBeCloseTo(-87.25, 5);
  });

  // (WD-1698 리뷰 후속) 묶기 배치가 끝나기 전에 취소되면 묶기 쪽 「배치 안 됨」 표식이 남는다 — 그 표식을 평탄 좌표 캡처가 같이 쓰면
  // 평탄 화면에서 끌어 둔 노드가 캡처에서 빠져, 다음 다시 그리기(묶기 켜기·끄기)에서 끌기 전 자리로 돌아간다.
  test('묶기 배치가 끝나기 전에 끄고 평탄 화면에서 끈 노드는, 다시 묶기를 켰다 꺼도 끈 자리에 남는다', async ({
    authenticatedPage: page,
  }) => {
    // Worker.prototype 을 바꾸므로(문서 전역) 앱 이어 쓰기(E2E_REUSE_APP)에서 다음 시험으로 넘기지 않게 문서를 새로 연다.
    markReusedPageDirty(page);
    await openExplore(page);
    // 묶기 워커 요청을 삼켜 배치가 끝나지 않게 한다(취소 전 상태를 결정적으로 만든다). 평탄(euler) 요청은 그대로 보낸다.
    await page.evaluate(() => {
      const w = window as unknown as { __dropGrouped: boolean };
      w.__dropGrouped = true;
      const orig = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, msg: unknown, ...rest: unknown[]) {
        if (w.__dropGrouped && (msg as { kind?: string } | null)?.kind === 'grouped') return;
        return (orig as (...a: unknown[]) => void).call(this, msg, ...rest);
      } as typeof Worker.prototype.postMessage;
    });
    await page.getByRole('button', { name: '타입 묶기' }).click();
    // 묶기 요소가 캔버스에 들어갔고(그룹 노드 생김) 배치 결과를 기다리는 중이다.
    await expect.poll(() => groupCount(page)).toBeGreaterThan(0);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(1);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page)).toBe(0);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
    await nodeCount(page, 7);

    // 평탄 화면에서 끌어 둔다.
    await page.evaluate(
      ([b]) => {
        (window as unknown as { __ontologyCy: any }).__ontologyCy.getElementById(b).position({ x: 321.5, y: -87.25 }); // eslint-disable-line @typescript-eslint/no-explicit-any
      },
      [KEYS.building],
    );
    // 이제 묶기 배치가 끝나게 두고 켰다 끈다 — 끄면 평탄 좌표 캐시로 다시 그린다.
    await page.evaluate(() => ((window as unknown as { __dropGrouped: boolean }).__dropGrouped = false));
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page)).toBeGreaterThan(0);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => groupCount(page)).toBe(0);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);

    await expect.poll(async () => (await pos(page, KEYS.building))?.x).toBeCloseTo(321.5, 5);
    expect((await pos(page, KEYS.building))!.y).toBeCloseTo(-87.25, 5);
  });

  test('인스펙터 관계로 숨은 노드를 눌러도 캔버스에서 선택되지 않는다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await tapNode(page, KEYS.building);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toContainText('강남타워');
    await chip(page, 'Equipment').click();
    await nodeCount(page, 6);
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    // 고정 대기 대신 긍정 신호를 기다린다: navigateTo 가 selected·focusKey 를 한 커밋에서 바꾸고 effect 가 동기로 돌므로,
    // 서랍 제목(노드 타입)이 이동 대상의 타입으로 바뀌면 포커스 effect 는 이미 끝난 것이다.
    // 대상 이름은 클릭 전에도 관계 버튼으로 서랍에 있어 신호가 되지 못하므로 제목을 본다(WD-1282 최종 리뷰 재검토).
    await expect(drawer.getByRole('heading', { name: 'Equipment', exact: true })).toBeVisible();
    const selected = await evalCy(page, (cy) => cy.$('node:selected').map((n: { id(): string }) => n.id()));
    expect(selected).not.toContain(KEYS.equipment);
  });

  test('호버로 흐려진 상태는 필터가 바뀌면 남지 않는다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await page.evaluate((k) => {
      (window as unknown as { __ontologyCy: { getElementById(id: string): { emit(e: string): void } } }).__ontologyCy
        .getElementById(k)
        .emit('mouseover');
    }, KEYS.equipment);
    // 사전 조건: 호버로 spotlight·faded 가 실제로 붙었다.
    expect(await evalCy(page, (cy) => cy.elements('.spotlight').length)).toBe(1);
    expect(await evalCy(page, (cy) => cy.elements('.faded').length)).toBeGreaterThan(0);
    await chip(page, 'Equipment').click();
    await nodeCount(page, 6);
    // 숨은 노드는 mouseout 을 받지 못하므로 필터 반영이 직접 지워야 한다.
    await expect.poll(() => evalCy(page, (cy) => cy.elements('.spotlight, .faded').length)).toBe(0);
  });

  test('호버 중인 노드가 계속 보이면 필터가 바뀌어도 호버 강조가 유지된다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await page.evaluate((k) => {
      (window as unknown as { __ontologyCy: { getElementById(id: string): { emit(e: string): void } } }).__ontologyCy
        .getElementById(k)
        .emit('mouseover');
    }, KEYS.building);
    expect(await evalCy(page, (cy) => cy.elements('.spotlight').length)).toBe(1);
    await chip(page, 'Equipment').click();
    await nodeCount(page, 6);
    // 포인터는 그 노드 위에 그대로라 mouseout 이 오지 않는다 — 강조(spotlight·faded)가 남아야 한다.
    await expect.poll(() => evalCy(page, (cy) => cy.nodes('.spotlight').map((n: { id(): string }) => n.id()))).toEqual([KEYS.building]);
    expect(await evalCy(page, (cy) => cy.elements('.faded').length)).toBeGreaterThan(0);
  });

  test('칩으로 드러낸 노드로 지연 반영 전에 바로 이동해도 캔버스에서 선택된다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await tapNode(page, KEYS.building);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toContainText('강남타워');
    await chip(page, 'Equipment').click();
    await nodeCount(page, 6);
    // 같은 동기 작업 안에서 칩 클릭 → 서랍 관계 클릭: 지연된 필터 반영이 끼어들 틈이 없어 focusKey 가 바뀔 때 노드는 아직 숨어 있다.
    const chipHandle = await chip(page, 'Equipment').elementHandle();
    const relHandle = await drawer.getByRole('button', { name: '스프링클러설비' }).elementHandle();
    await page.evaluate(
      ([c, r]) => {
        (c as HTMLElement).click();
        (r as HTMLElement).click();
      },
      [chipHandle, relHandle],
    );
    await nodeCount(page, 7);
    await expect.poll(() => evalCy(page, (cy) => cy.$('node:selected').map((n: { id(): string }) => n.id()))).toContain(KEYS.equipment);
  });

  test('숨은 노드로 요청한 포커스는 지연 반영 뒤 버려져, 나중에 칩을 켜도 캔버스가 뒤늦게 이동하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await openExplore(page);
    await tapNode(page, KEYS.building);
    const drawer = page.getByTestId('node-detail-drawer');
    await expect(drawer).toContainText('강남타워');
    await chip(page, 'Equipment').click();
    await nodeCount(page, 6);
    await drawer.getByRole('button', { name: '스프링클러설비' }).click();
    await expect(drawer.getByRole('heading', { name: 'Equipment', exact: true })).toBeVisible();
    // 다른 노드(Incident)를 캔버스에서 눌러 서랍을 옮긴다.
    await tapNode(page, KEYS.incident1);
    await expect(drawer.getByRole('heading', { name: 'Incident', exact: true })).toBeVisible();
    // 이후 칩을 다시 켜면 숨었던 Equipment 가 드러나지만, 오래된 포커스 요청이 되살아나 선택·이동하면 안 된다.
    await chip(page, 'Equipment').click();
    await nodeCount(page, 7);
    await expect(drawer.getByRole('heading', { name: 'Incident', exact: true })).toBeVisible();
    // 지연 반영·300ms 애니메이션이 끝날 시간을 준 뒤에도 Equipment 가 선택되지 않아야 한다.
    await page.waitForTimeout(600);
    const selected = await evalCy(page, (cy) => cy.$('node:selected').map((n: { id(): string }) => n.id()));
    expect(selected).not.toContain(KEYS.equipment);
  });

  // (WD-1398 뒤) 캔버스 선택은 서랍이 가리키는 노드 하나로만 맞춰진다 — 서랍 없이 cy.select() 로 고른 선택은
  // 리스너가 곧바로 되돌리므로, 서랍을 연 탭으로 선택을 만든다. 숨기면 선택이 풀리고(WD-1282), 다시 보이면
  // 서랍이 가리키는 그 노드만 선택된다(WD-1398 2) — 숨기 전 선택이 따로 되살아나 여러 개가 되지 않는다.
  test('숨겨진 노드의 선택은 풀리고, 다시 보이면 서랍이 가리키는 노드만 선택된다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await tapNode(page, KEYS.equipment);
    const selectedIds = () => evalCy(page, (cy) => cy.$('node:selected').map((n: { id(): string }) => n.id()));
    await expect.poll(selectedIds).toEqual([KEYS.equipment]);
    await chip(page, 'Equipment').click();
    await nodeCount(page, 6);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes('.filtered-out:selected').length)).toBe(0);
    await chip(page, 'Equipment').click();
    await nodeCount(page, 7);
    await expect.poll(selectedIds).toEqual([KEYS.equipment]);
  });

  test('첫 진입 직후 캔버스가 프레임에 맞춰져 모든 노드가 컨테이너 안에 보인다(StrictMode 재마운트 가드)', async ({
    authenticatedPage: page,
  }) => {
    await openExplore(page);
    // 뷰포트를 바꾸지 않고(cy.fit 호출 금지 — 결함이 있어도 fit 이 고쳐 버려 통과한다) 보이는 노드의 렌더 좌표가
    // 컨테이너 안에 있는지만 읽는다. 기본 줌(1)·팬(0)으로 남아 있으면 레이아웃 좌표가 컨테이너 밖으로 나간다.
    await expect
      .poll(() =>
        evalCy(page, (cy) => {
          const w = cy.width();
          const h = cy.height();
          return cy.nodes(':visible').every((n: { renderedBoundingBox(): { x1: number; y1: number; x2: number; y2: number } }) => {
            const b = n.renderedBoundingBox();
            return b.x1 >= 0 && b.y1 >= 0 && b.x2 <= w && b.y2 <= h;
          });
        }),
      )
      .toBe(true);
  });
});

test.describe('그래프 탐색 필터 — 캔버스 갱신은 입력 처리 뒤로 미룬다 (WD-1282)', { tag: ['@layout', '@input'] }, () => {
  test('검색 입력 이벤트 처리 중에는 캔버스가 아직 바뀌지 않고, 그 뒤에 반영된다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    // window bubble 단계 리스너는 React 루트 리스너 뒤에 돈다 — 입력이 일으킨 커밋과 동기 effect 가 이미 끝난 시점의 캔버스를 잰다.
    // 숨김 클래스 수로 잰다: :visible 은 cytoscape 스타일 갱신이 다음 프레임까지 밀려 effect 가 이미 돌았어도 옛 값이 나온다.
    await evalCy(page, (cy, win) => {
      win.__atInput = -1;
      win.addEventListener('input', () => {
        // '.filtered-out' 은 InstanceGraph.tsx 의 FILTERED_OUT 과 같아야 한다 — 클래스 이름이 바뀌면 이 검증이 조용히 통과하므로 함께 고칠 것.
        win.__atInput = cy.nodes('.filtered-out').length;
      });
    });

    await page.getByPlaceholder('이름 검색').fill('강남');

    await expect.poll(() => evalCy(page, (_cy, win) => win.__atInput)).not.toBe(-1);
    // 동기 effect 였다면 입력 이벤트 처리 중에 이미 5 개가 숨어 있다.
    expect(await evalCy(page, (_cy, win) => win.__atInput)).toBe(0);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(2);
    await nodeCount(page, 2);
  });

  test('타입 칩 클릭 처리 중에는 캔버스가 아직 바뀌지 않고, 그 뒤에 반영된다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await evalCy(page, (cy, win) => {
      win.__atClick = -1;
      win.addEventListener('click', () => {
        // '.filtered-out' 은 InstanceGraph.tsx 의 FILTERED_OUT 과 같아야 한다(이름 변경 시 함께 고칠 것).
        win.__atClick = cy.nodes('.filtered-out').length;
      });
    });

    await chip(page, 'Building').click();

    await expect.poll(() => evalCy(page, (_cy, win) => win.__atClick)).not.toBe(-1);
    // 동기 effect 였다면 클릭 처리 중에 이미 1 개가 숨어 있다.
    expect(await evalCy(page, (_cy, win) => win.__atClick)).toBe(0);
    // 칩 pressed 상태는 지연되지 않고 바로 바뀐다.
    await expect(chip(page, 'Building')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(6);
    await nodeCount(page, 6);
  });

  test('묶기 모드에서도 검색 결과가 라벨 노드 수에 반영되고 재배치는 없다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect.poll(() => collapsedCount(page)).toBe(6);
    await countCalls(page);
    const labels = () => evalCy(page, (cy) => cy.nodes('[?isGroup]').map((n: { data(k: string): string }) => n.data('label')));

    await page.getByPlaceholder('이름 검색').fill('강남');
    await expect.poll(labels).toEqual(expect.arrayContaining(['Incident (1)', 'Building (1)']));
    expect((await counters(page)).layoutStops).toBe(0);

    await page.getByPlaceholder('이름 검색').fill('');
    await expect.poll(labels).toEqual(expect.arrayContaining(['Incident (2)']));
  });
});
