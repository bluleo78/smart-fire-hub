import type { Page } from '@playwright/test';

import {
  createEntityTypeMutation,
  createLargeOntologySchema,
  createOntologySchema,
} from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { evalCy, waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/**
 * WD-1699 — 타입이 많은 지식 모델 캔버스에서 「수정 모드」 클릭이 긴 작업(Long Task)이 되지 않게 한다.
 * 수정 모드로 들어가면 캔버스 컨테이너가 줄어 ResizeObserver 가 불리는데, 그 안의 cy.resize()(캔버스 전체 다시 그리기)가
 * 클릭과 같은 작업에서 돌면 느린 기기에서 클릭 하나가 수백 ms 걸린다 — 다시 그리기를 다음 페인트 뒤로 미룬다.
 * cy 인스턴스는 dev/E2E 빌드에서 window.__ontologySchemaCy 로 노출된다.
 */

/** 타입 수·관계 수(대형 스키마) — createLargeOntologySchema 는 타입 N 개에 관계 N+1 개를 만든다. */
const LARGE_TYPE_COUNT = 200;

/** 대형 스키마(타입 200)를 기본 모킹 위에 덮어 깐다. */
async function mockLargeSchema(page: Page) {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  // 속성은 캔버스 크기와 무관하니 1개만 둔다(인스펙터 비용이 아니라 캔버스 다시 그리기를 재는 시험).
  const large = createLargeOntologySchema(LARGE_TYPE_COUNT, 1);
  await mockApi(page, 'GET', '/api/v1/ontology', large);
  await mockApi(page, 'GET', '/api/v1/ontology/1', large);
}

/** 대형 스키마로 지식 모델 화면을 연다. data-node-count 는 React 값이라 캔버스(cy) 반영은 이보다 뒤다(WD-1699). */
async function openLargeSchema(page: Page) {
  await mockLargeSchema(page);
  await page.goto('/knowledge-graph/model');
  await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(LARGE_TYPE_COUNT));
}

/** 캔버스(cy 인스턴스) 하나에서 관찰한 배치 기록. */
interface LayoutProbe {
  /** layoutstart 횟수 */
  starts: number;
  /** layoutstop 시점의 filtered-out 노드 수 목록 — 배치가 필터 반영 후에 돌았는지 본다. */
  stops: number[];
  /** cy.destroy() 가 불린 순간의 starts(아직 안 불렸으면 null) */
  startsAtDestroy: number | null;
  /** 첫 layoutstart 전에 일어난 render 시점의 노드 수 목록 — 0 이 아니면 배치 안 된(겹친) 노드를 그린 것이다. */
  nodesAtRender: number[];
}

/** 첫 배치가 돌기 전에 끼어드는 조작 — 'filter': Type50 칩 누르기, 'leave': 「그래프 탐색」 탭으로 떠나기. */
type EarlyAction = 'filter' | 'leave';

/**
 * cy 가 만들어지는 순간(window.__ontologySchemaCy 대입)에 리스너를 단다 — 페이지 스크립트보다 먼저 깔아 첫 배치까지 놓치지 않는다.
 * 접근자를 Window.prototype 에 두는 이유: dev 서버의 StrictMode 는 cy 를 만들고 → delete → 다시 만든다. window 자체에 두면
 * delete 가 접근자를 지워 두 번째(실제로 쓰이는) cy 를 관찰하지 못한다. 기록은 cy 마다 새로 만들어 window.__wd1699Probe 는 최신 것을 가리킨다.
 * action 을 주면 페이지 안 rAF 루프가 cy 가 생긴 첫 프레임에 바로 조작한다 — 테스트 쪽 evaluate 로는 첫 배치보다 늦을 수 있다.
 * 'leave' 는 cy 가 사라질 때까지 앱의 rAF 콜백을 붙잡아 둔다 — 탭 전환(라우터 전환)이 커밋되기 전에 예약된 배치가 먼저 돌기 때문이다.
 */
async function installLayoutProbe(page: Page, action?: EarlyAction) {
  await page.addInitScript((early) => {
    type Cy = {
      on: (evt: string, fn: () => void) => void;
      nodes: (sel?: string) => { length: number };
      destroy: () => void;
    };
    const w = window as unknown as Record<string, unknown>;
    let current: Cy | undefined;
    const nativeRaf = window.requestAnimationFrame.bind(window);
    const nativeCancel = window.cancelAnimationFrame.bind(window);
    // 붙잡아 둔 rAF 콜백(null 이면 붙잡지 않는다). hold 는 가장 최근 cy 것만 풀기 위한 번호.
    let held: Map<number, FrameRequestCallback> | null = null;
    let heldId = -1;
    let hold = 0;
    if (early === 'leave') {
      window.requestAnimationFrame = (cb) => {
        if (!held) return nativeRaf(cb);
        held.set(heldId, cb);
        return heldId--;
      };
      window.cancelAnimationFrame = (id) => {
        if (!held?.delete(id)) nativeCancel(id);
      };
    }
    Object.defineProperty(Window.prototype, '__ontologySchemaCy', {
      configurable: true,
      get: () => current,
      set: (cy: Cy | undefined) => {
        current = cy;
        if (!cy) return;
        // cy 생성은 요소 effect 보다 먼저라, 여기서 붙잡으면 배치 예약이 확실히 대기한다.
        if (early === 'leave') held ??= new Map();
        const myHold = (hold += 1);
        const probe: LayoutProbe = { starts: 0, stops: [], startsAtDestroy: null, nodesAtRender: [] };
        w.__wd1699Probe = probe;
        cy.on('render', () => {
          if (probe.starts === 0) probe.nodesAtRender.push(cy.nodes().length);
        });
        cy.on('layoutstart', () => {
          probe.starts += 1;
        });
        cy.on('layoutstop', () => {
          probe.stops.push(cy.nodes('.filtered-out').length);
        });
        const destroy = cy.destroy;
        cy.destroy = function (this: Cy) {
          probe.startsAtDestroy = probe.starts;
          destroy.apply(this);
          // 언마운트의 나머지 cleanup(예약 취소)이 끝난 뒤에 푼다. 그 사이 새 cy 가 생겼으면(StrictMode) 계속 붙잡는다.
          setTimeout(() => {
            if (myHold !== hold || !held) return;
            const queued = held;
            held = null;
            queued.forEach((cb) => nativeRaf(cb));
          }, 0);
        };
      },
    });
    if (!early) return;
    const tick = () => {
      // 칩 텍스트는 「타입명」 뒤에 개수 배지가 공백 없이 붙어 textContent 로는 Type5 와 Type50 이 갈리지 않는다 — 이름 span 을 본다.
      const chip = Array.from(document.querySelectorAll('[data-testid="type-filter-list"] button')).find((b) =>
        Array.from(b.querySelectorAll('span')).some((sp) => sp.textContent === 'Type50'),
      ) as HTMLButtonElement | undefined;
      // 탭을 바꾸면 SchemaGraph 가 곧바로 언마운트된다(온톨로지 전환은 새 스키마를 받은 뒤라 첫 배치보다 늦다).
      const tab = Array.from(document.querySelectorAll('[role="tab"]')).find((t) => t.textContent === '그래프 탐색');
      if (!current || !chip || !tab) {
        nativeRaf(tick);
        return;
      }
      // 조작 시점의 배치 횟수와 그 cy 의 기록을 남긴다 — 0 이어야 「첫 배치 전에 끼어들었다」가 성립한다.
      w.__wd1699Early = { starts: (w.__wd1699Probe as LayoutProbe).starts, probe: w.__wd1699Probe };
      if (early === 'filter') {
        chip.click();
      } else {
        // Radix 탭은 click 이 아니라 mousedown 으로 바뀐다.
        tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      }
    };
    nativeRaf(tick);
  }, action);
}

/** 지금 쓰이는 cy 의 배치 기록을 읽는다. */
async function readProbe(page: Page) {
  return page.evaluate(() => (window as unknown as { __wd1699Probe: LayoutProbe }).__wd1699Probe);
}

/** 조작(action)이 실행된 순간의 배치 횟수와, 그때 떠 있던 cy 의 최신 기록. 아직 실행 전이면 null. */
async function readEarly(page: Page) {
  return page.evaluate(
    () => (window as unknown as { __wd1699Early?: { starts: number; probe: LayoutProbe } }).__wd1699Early ?? null,
  );
}

/** 쌓이지 않았다 = 배치가 실제로 돌아 노드마다 다른 자리를 받았다(미배치 노드는 전부 (0,0) 하나). */
async function expectNodesPlaced(page: Page) {
  const distinct = await evalCy(page, (cy) => {
    const keys = new Set<string>();
    cy.nodes().forEach((n: { position(): { x: number; y: number } }) => {
      const p = n.position();
      keys.add(`${Math.round(p.x)},${Math.round(p.y)}`);
    });
    return keys.size;
  });
  expect(distinct).toBeGreaterThanOrEqual(100);
}

/**
 * 컨테이너가 줄면(수정 모드) 다시 맞춤(fit)이 도는지 본다 — 캔버스를 화면 밖으로 밀어 둔 뒤 제자리로 돌아오는지로 판단한다.
 * 「배치 대기 중」 표시가 풀리지 않고 남으면 재맞춤이 영영 건너뛰어져 여기서 걸린다.
 */
async function expectRefitOnEditMode(page: Page) {
  await evalCy(page, (cy) => cy.pan({ x: 99999, y: 99999 }));
  await page.getByRole('button', { name: '수정 모드' }).click();
  await expect.poll(() => evalCy(page, (cy) => cy.pan().x)).not.toBe(99999);
}

/** 마운트 때의 미룬 resize·재맞춤이 끝날 때까지 — 끝을 알리는 이벤트가 따로 없어 두 프레임 + 디바운스(150ms)를 넘겨 기다린다. */
async function waitForMountRefit(page: Page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 300)))));
}

/**
 * 캔버스 안에 보이고 이웃과 겹치지 않는 노드 중 가운데에 가장 가까운 것을 골라 화면 좌표를 돌려준다.
 * 타입 200개는 minZoom(0.2)에 걸려 일부가 캔버스 밖이거나 붙어 있을 수 있어 고정한 노드를 쓸 수 없다.
 */
async function pickClickableNode(page: Page) {
  const box = await page.getByTestId('schema-graph').boundingBox();
  if (!box) throw new Error('schema-graph 컨테이너를 찾을 수 없다');
  const node = await page.evaluate(({ width, height }) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cy = (window as any).__ontologySchemaCy;
    const all = cy.nodes().map((n: { data(k: string): string; renderedPosition(): { x: number; y: number }; renderedWidth(): number }) => ({
      label: n.data('label'),
      ...n.renderedPosition(),
      size: n.renderedWidth(),
    })) as { label: string; x: number; y: number; size: number }[];
    const inside = all.filter(
      (a) =>
        a.x > 10 && a.y > 10 && a.x < width - 10 && a.y < height - 10 &&
        all.every((b) => a === b || Math.hypot(a.x - b.x, a.y - b.y) > a.size),
    );
    const distance = (a: { x: number; y: number }) => Math.hypot(a.x - width / 2, a.y - height / 2);
    return inside.sort((a, b) => distance(a) - distance(b))[0] ?? null;
  }, box);
  if (!node) throw new Error('누를 수 있는 노드가 없다');
  return { label: node.label, x: box.x + node.x, y: box.y + node.y };
}

// 판정 근거(WD-1699): 컨테이너 크기 변화가 ResizeObserver → cy.resize()(캔버스 재그리기)로 이어지는 시점은 실제 레이아웃·페인트 순서에 달렸다 — 캔버스 크기·재그리기는 happy-dom 으로 못 잰다. E2E 유지.
test.describe('지식 모델 대형 스키마 — 리사이즈 재그리기는 클릭 작업 밖에서 돈다 (WD-1699)', { tag: '@layout' }, () => {
  test('수정 모드 클릭이 끝난 프레임에서는 cy.resize() 가 돌지 않고, 그 뒤에 돈다', async ({ authenticatedPage: page }) => {
    await openLargeSchema(page);
    // 마운트 때의 미룬 resize·재맞춤이 끝난 뒤에 재야 클릭 몫만 센다.
    await waitForMountRefit(page);

    // 클릭 직전에 cy 'resize' 이벤트 카운터를 단다.
    await evalCy(page, (cy, win) => {
      win.__wd1699Resizes = 0;
      cy.on('resize', () => {
        win.__wd1699Resizes += 1;
      });
    });

    // 클릭을 evaluate 안에서 직접 해, 클릭 → 그 프레임의 렌더링(rAF·레이아웃·ResizeObserver) → 그 프레임이 끝난 뒤 첫 작업(setTimeout 0)
    // 까지의 카운터를 잰다. 고치기 전에는 ResizeObserver 콜백이 같은 프레임에서 cy.resize() 를 바로 불러 카운터가 이미 1 이다.
    const resizesRightAfterClickFrame = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '수정 모드');
          if (!button) throw new Error('수정 모드 버튼이 없다');
          button.click();
          requestAnimationFrame(() => setTimeout(() => resolve((window as unknown as { __wd1699Resizes: number }).__wd1699Resizes), 0));
        }),
    );
    expect(resizesRightAfterClickFrame).toBe(0);

    // 미룬 resize 는 다음 페인트 뒤에 반드시 돌아 캔버스 크기를 컨테이너에 맞춘다.
    await expect.poll(() => evalCy(page, (_cy, win) => win.__wd1699Resizes)).toBeGreaterThanOrEqual(1);
  });
});

// 판정 근거(WD-1699): 요소 반영이 페인트 뒤 작업으로 미뤄지는 순서와 그 사이 필터·언마운트가 끼어드는 경합은 실제 브라우저의 rAF·타이머 순서에 달렸다 — happy-dom 으로 재현·측정할 수 없다. E2E 유지.
test.describe('지식 모델 대형 스키마 — 요소 반영과 배치는 페인트 뒤의 한 작업에서 돈다 (WD-1699)', { tag: '@layout' }, () => {
  test('마운트 뒤 배치가 정확히 1회 돌아 노드가 쌓이지 않고, 수정 모드로 바꿔도 다시 돌지 않는다', async ({ authenticatedPage: page }) => {
    await installLayoutProbe(page);
    await openLargeSchema(page);

    // 요소 반영·배치는 페인트 뒤 작업이라 data-node-count 직후에는 아직일 수 있다 — layoutstop 까지 poll 한다.
    await expect.poll(async () => (await readProbe(page)).stops.length).toBe(1);
    await expectNodesPlaced(page);
    // 늦게 도는 중복 배치가 없는지 잠시 더 본다 — 이벤트 훅이 없는 부재 확인이라 짧게 대기한다.
    await page.waitForTimeout(500);
    expect((await readProbe(page)).starts).toBe(1);

    // 수정 모드로 바꿔 컨테이너가 줄면 재맞춤(fit)만 돌고 배치는 다시 돌지 않는다.
    await expectRefitOnEditMode(page);
    await page.waitForTimeout(500);
    expect((await readProbe(page)).starts).toBe(1);
  });

  test('배치 전에는 노드를 그리지 않고, 배치 뒤에는 노드가 모두 보이며 캔버스에서 눌린다', async ({ authenticatedPage: page }) => {
    await installLayoutProbe(page);
    await openLargeSchema(page);
    await expect.poll(async () => (await readProbe(page)).stops.length).toBe(1);

    // 배치 전에 렌더가 있었어도 그때 캔버스는 비어 있어야 한다. 빈 그래프를 한 번 그린 뒤 추가·배치하는 순서라,
    // 아래 「모두 보임·클릭」 단언이 그 순서에서 cytoscape 가 「안 보임」을 캐시하지 않는지도 함께 확인한다.
    const { nodesAtRender } = await readProbe(page);
    expect(nodesAtRender.length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...nodesAtRender)).toBe(0);

    expect(await evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);
    await waitForMountRefit(page);
    const target = await pickClickableNode(page);
    await page.mouse.click(target.x, target.y);
    await expect(page.getByTestId('type-detail-panel').getByRole('heading', { level: 2, name: target.label })).toBeVisible();
  });

  test('선택한 타입의 이름이 바뀌어 요소를 다시 만들어도 끝난 뒤 그 노드가 선택돼 있다', async ({ authenticatedPage: page }) => {
    await openLargeSchema(page);
    await page.getByRole('button', { name: '수정 모드' }).click();
    await page.getByTestId('outline-entity-3').click();
    await expect.poll(() => evalCy(page, (cy) => cy.$(':selected').map((n: { id(): string }) => n.id()))).toEqual(['3']);

    await mockApi(
      page,
      'PATCH',
      '/api/v1/ontology/1/entity-types/3',
      createEntityTypeMutation({ id: 3, type: '원인유형', description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [] }),
    );
    const name = page.getByRole('textbox', { name: '타입 이름', exact: true });
    await name.fill('원인유형');
    await name.blur();

    // 대기 중에는 옛 요소가 선택된 채 남아 있으므로, 새 이름이 캔버스에 올라온 뒤에 선택을 본다.
    await expect.poll(() => evalCy(page, (cy) => cy.getElementById('3').data('label'))).toBe('원인유형');
    expect(await evalCy(page, (cy) => cy.$(':selected').map((n: { id(): string }) => n.id()))).toEqual(['3']);
  });

  test('필터 재배치가 예약된 사이 요소가 다시 만들어져도 배치는 1회만 돈다', async ({ authenticatedPage: page }) => {
    await installLayoutProbe(page);
    await openLargeSchema(page);
    await expect.poll(async () => (await readProbe(page)).stops.length).toBe(1);
    await waitForMountRefit(page);

    // 칩 클릭(필터 재배치 예약) 뒤 테마를 바꿔(next-themes 의 storage 동기화) 요소를 다시 만들게 한다.
    // 두 예약이 모두 걸릴 때까지 rAF 를 붙잡았다가 순서대로 푼다 — 프레임이 테마 커밋보다 먼저 오면 필터 배치가 정상적으로 먼저 돌아 결과가 흔들린다.
    // click 뒤에 태스크를 넘기는 이유: 같은 동기 흐름에서 테마를 바꾸면 React 가 두 갱신을 한 커밋으로 묶어 필터 예약 자체가 생기지 않는다.
    await page.evaluate(async () => {
      const nativeRaf = window.requestAnimationFrame;
      const nativeCancel = window.cancelAnimationFrame;
      const held = new Map<number, FrameRequestCallback>();
      let id = -1;
      window.requestAnimationFrame = (cb) => {
        held.set(id, cb);
        return id--;
      };
      window.cancelAnimationFrame = (handle) => {
        if (!held.delete(handle)) nativeCancel(handle);
      };
      const nextTask = () => new Promise((resolve) => setTimeout(resolve, 100));
      const chip = Array.from(document.querySelectorAll('[data-testid="type-filter-list"] button')).find((b) =>
        Array.from(b.querySelectorAll('span')).some((sp) => sp.textContent === 'Type50'),
      ) as HTMLButtonElement | undefined;
      if (!chip) throw new Error('Type50 칩이 없다');
      chip.click();
      await nextTask();
      window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: 'dark' }));
      await nextTask();
      window.requestAnimationFrame = nativeRaf;
      window.cancelAnimationFrame = nativeCancel;
      held.forEach((cb) => nativeRaf.call(window, cb));
    });

    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.waitForTimeout(500); // 늦게 도는 중복 배치가 없는지 확인하는 부재 확인
    const probe = await readProbe(page);
    expect(probe.starts).toBe(2);
    expect(probe.stops).toEqual([0, 1]);
    expect(await evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT - 1);
  });

  test('배치가 끝나기 전에 타입 필터 칩을 눌러도 배치는 필터를 반영해 1회만 돈다', async ({ authenticatedPage: page }) => {
    await installLayoutProbe(page, 'filter');
    await mockLargeSchema(page);
    await page.goto('/knowledge-graph/model');

    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(LARGE_TYPE_COUNT - 1));
    // 선행 조건: 클릭이 첫 배치보다 앞이어야 「예약을 가로챈다」는 경로를 실제로 건드린다(동기 배치면 이미 1).
    expect((await readEarly(page))?.starts).toBe(0);
    await expect.poll(async () => (await readProbe(page)).stops.length).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(500); // 늦게 도는 중복 배치가 없는지 확인하는 부재 확인
    const probe = await readProbe(page);
    // 필터 effect 가 따로 배치하지 않고 예약된 요소 콜백에 맡기면 배치는 1회뿐이고, 그 배치는 이미 Type50 이 숨은 상태에서 돈다.
    expect(probe.starts).toBe(1);
    expect(probe.stops).toEqual([1]);
    await expectNodesPlaced(page);
    expect(await evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT - 1);

    // 필터가 대기 중에 바뀐 뒤에도 재맞춤은 살아 있다.
    await expectRefitOnEditMode(page);
    expect((await readProbe(page)).starts).toBe(1);
  });

  test('배치가 끝나기 전에 다른 탭으로 떠나 캔버스가 언마운트돼도 오류가 나지 않는다', async ({ authenticatedPage: page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await installLayoutProbe(page, 'leave');
    await mockLargeSchema(page);
    await page.goto('/knowledge-graph/model');

    // 첫 cy 는 배치가 시작되기 전에 파기된다(예약된 배치가 남은 채 cy.destroy()).
    await expect.poll(async () => (await readEarly(page))?.probe.startsAtDestroy ?? null).toBe(0);
    expect((await readEarly(page))?.starts).toBe(0);
    // 취소됐어야 할 예약이 돌 시간을 충분히 준다.
    await page.waitForTimeout(1000);
    expect((await readEarly(page))?.probe.starts).toBe(0);
    expect(pageErrors).toEqual([]);
  });
});

// 판정 근거(WD-1699): 아웃라인의 나머지 행은 React 스케줄러가 첫 커밋 뒤에 따로 돌리는 렌더에서 붙는다 — act 없는 실제 브라우저에서 끝까지 뜨는지가 확인 대상이라 E2E 로 둔다(첫 커밋의 행 수는 ModelOutline.test.tsx).
test.describe('지식 모델 대형 스키마 — 수정 모드 아웃라인은 결국 전부 뜬다 (WD-1699)', { tag: '@layout' }, () => {
  test('수정 모드로 바꾸면 타입·관계 행이 모두 뜨고 마지막 타입을 고를 수 있다', async ({ authenticatedPage: page }) => {
    await openLargeSchema(page);
    await page.getByRole('button', { name: '수정 모드' }).click();

    await expect(page.locator('[data-testid^="outline-entity-"]')).toHaveCount(LARGE_TYPE_COUNT);
    // createLargeOntologySchema 는 타입 N 개에 관계 N+1 개를 만든다.
    await expect(page.locator('[data-testid^="outline-relation-"]')).toHaveCount(LARGE_TYPE_COUNT + 1);

    const last = page.getByTestId(`outline-entity-${LARGE_TYPE_COUNT}`);
    await last.click();
    await expect(last).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('textbox', { name: '타입 이름', exact: true })).toHaveValue(`Type${LARGE_TYPE_COUNT}`);
  });
});

// 판정 근거(WD-1699): 요소 반영이 페인트 뒤 타이머에서 돌아, 거기서 난 예외가 오류 화면까지 이어지는지는 실제 cytoscape 의 add() 가 던져야 확인된다 — happy-dom 에는 캔버스가 없어 실제 cytoscape 를 올릴 수 없다. E2E 유지.
test.describe('지식 모델 캔버스 — 요소 반영 오류와 빈 스키마 (WD-1699)', { tag: '@platform' }, () => {
  test('미뤄 둔 요소 반영에서 예외가 나면 오류 화면이 뜬다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    // 실제 데이터로는 add() 를 던지게 하기 어렵다(끝점 없는 엣지는 컴포넌트가 거른다) — dev/E2E 빌드가 노출하는 cy 가
    // 대입되는 순간 add 를 던지는 함수로 바꾼다. 접근자를 Window.prototype 에 두는 이유는 installLayoutProbe 주석 참고.
    await page.addInitScript(() => {
      let current: unknown;
      Object.defineProperty(Window.prototype, '__ontologySchemaCy', {
        configurable: true,
        get: () => current,
        set: (cy: { add: () => never } | undefined) => {
          current = cy;
          if (!cy) return;
          cy.add = () => {
            throw new Error('WD-1699 요소 반영 실패 주입');
          };
        },
      });
    });

    await page.goto('/knowledge-graph/model');

    await expect(page.getByRole('heading', { name: '페이지를 불러오는 중 문제가 발생했습니다' })).toBeVisible();
  });

  test('미뤄 둔 필터 재배치에서 예외가 나도 오류 화면이 뜬다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await waitForSchemaCanvas(page);
    // 필터 적용은 cy.batch 로 돈다 — 요소 반영이 끝난 뒤에 던지게 바꿔 필터 경로의 예외만 본다.
    await evalCy(page, (cy) => {
      cy.batch = () => {
        throw new Error('WD-1699 필터 반영 실패 주입');
      };
    });

    await page.getByTestId('type-filter-list').getByRole('button', { name: /^Building/ }).click();

    await expect(page.getByRole('heading', { name: '페이지를 불러오는 중 문제가 발생했습니다' })).toBeVisible();
  });

  test('크기가 프레임마다 바뀌는 동안에도 캔버스 크기가 따라간다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await waitForSchemaCanvas(page);
    await waitForMountRefit(page);

    // 창을 끄는 상황 — 40프레임 동안 매 프레임 폭을 바꾸고, 멈추기 전까지 돈 resize 횟수를 센다.
    const resizesWhileChanging = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const cy = (window as unknown as { __ontologySchemaCy: { on(e: string, f: () => void): void } }).__ontologySchemaCy;
          const box = document.querySelector<HTMLElement>('[data-testid="schema-graph"]')!;
          let count = 0;
          let frame = 0;
          cy.on('resize', () => {
            count += 1;
          });
          const step = () => {
            if (frame === 40) return resolve(count);
            frame += 1;
            box.style.width = `${600 - frame * 2}px`;
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
    );
    // 예약을 매번 취소하고 다시 잡으면 멈출 때까지 한 번도 돌지 않는다(0).
    expect(resizesWhileChanging).toBeGreaterThan(1);
  });

  // 타입이 0개면 캔버스 대신 빈 상태 안내가 뜬다(OntologyPage) — 그 화면이 오류 없이 열리는지 본다.
  test('타입이 없는 스키마를 열어도 오류가 나지 않는다', async ({ authenticatedPage: page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    const empty = createOntologySchema({ entities: [], relations: [] });
    await mockApi(page, 'GET', '/api/v1/ontology', empty);
    await mockApi(page, 'GET', '/api/v1/ontology/1', empty);

    await page.goto('/knowledge-graph/model');

    await expect(page.getByText('아직 엔티티 타입이 없습니다')).toBeVisible();
    // 페인트 뒤로 미룬 작업이 있다면 돌 시간을 준 뒤에 부재를 확인한다.
    await waitForMountRefit(page);
    await expect(page.getByRole('heading', { name: '페이지를 불러오는 중 문제가 발생했습니다' })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
});
