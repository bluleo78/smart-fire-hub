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
  /** 첫 layoutstart 전에 일어난 render 시점의 «그려진»(:visible) 노드 수 목록 — 0 이 아니면 배치 안 된(겹친) 노드를 그린 것이다. 숨긴 채 넣은 노드(WD-1722)는 그려지지 않는다. */
  nodesAtRender: number[];
  /** 노드 추가를 같은 작업(마이크로태스크 전)끼리 묶은 크기 목록 — 첫 채우기가 여러 작업에 나뉘었는지 본다(WD-1722). */
  addChunks: number[];
  /** 'reveal' 조작이 칩을 누른 순간의 기록(아직 안 눌렸으면 null) — fillingAtClick 은 그때 아직 가려진 노드 수(0 보다 커야 드러내기 도중), chipMissing 은 칩이 아직 없었는지. */
  reveal: { fillingAtClick: number; chipMissing: boolean } | null;
  /** 시험이 같은 cy 기록이 이어지는지(다시 마운트되지 않았는지) 표시하려고 직접 넣는 값. */
  sameCy?: boolean;
}

/** 실제 서버처럼 다른 온톨로지와 타입·관계 id 가 겹치지 않는 대형 스키마 — 팩토리는 늘 1부터 매겨 그대로 두 개를 쓰면 겹친다. */
function schemaWithDistinctIds(typeCount: number, offset: number) {
  const schema = createLargeOntologySchema(typeCount, 1);
  return {
    ...schema,
    entities: schema.entities.map((e) => ({ ...e, id: e.id! + offset })),
    relations: schema.relations.map((r) => ({
      ...r,
      id: r.id! + offset,
      subjectTypeId: r.subjectTypeId! + offset,
      objectTypeId: r.objectTypeId! + offset,
    })),
  };
}

/** 끼어드는 조작 — 'filter': 첫 배치 전에 Type31 칩 누르기, 'leave': 첫 배치 전에 「그래프 탐색」 탭으로 떠나기, 'reveal': 첫 드러내기 청크에서 동기로 Type31 칩 누르기. */
type EarlyAction = 'filter' | 'leave' | 'reveal';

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
      on: ((evt: string, fn: () => void) => void) & ((evt: string, sel: string, fn: () => void) => void);
      nodes: (sel?: string) => { length: number };
      destroy: () => void;
    };
    const w = window as unknown as Record<string, unknown>;
    // 칩 텍스트는 「타입명」 뒤에 개수 배지가 공백 없이 붙어 textContent 로는 Type3 와 Type31 이 갈리지 않는다 — 이름 span 을 본다.
    // WD-1722: 타입 필터는 첫 렌더에 앞 40행만 그리고 나머지는 미뤄진 렌더에서 채운다 — 끼어드는 조작은 첫 40행 안의 칩(Type31 — 첫 그룹 exact 의 홀수 id)을 쓴다.
    const findChip = () =>
      Array.from(document.querySelectorAll('[data-testid="type-filter-list"] button')).find((b) =>
        Array.from(b.querySelectorAll('span')).some((sp) => sp.textContent === 'Type31'),
      ) as HTMLButtonElement | undefined;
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
        const probe: LayoutProbe = { starts: 0, stops: [], startsAtDestroy: null, nodesAtRender: [], addChunks: [], reveal: null };
        let pendingAdds = 0;
        cy.on('add', 'node', () => {
          if (pendingAdds === 0) {
            queueMicrotask(() => {
              probe.addChunks.push(pendingAdds);
              pendingAdds = 0;
            });
          }
          pendingAdds += 1;
        });
        w.__wd1699Probe = probe;
        cy.on('render', () => {
          if (probe.starts === 0) probe.nodesAtRender.push(cy.nodes(':visible').length);
        });
        cy.on('layoutstart', () => {
          probe.starts += 1;
        });
        cy.on('layoutstop', () => {
          probe.stops.push(cy.nodes('.filtered-out').length);
        });
        cy.on('class', 'node', () => {
          if (early !== 'reveal' || probe.reveal || probe.stops.length === 0) return; // 배치 전의 class 변화는 빼고, 한 번만 누른다
          // 'reveal': 첫 드러내기 청크(배치 뒤 첫 class 변화)에서 동기로 칩을 누른다 — 프레임을 기다리면 드러내기가 이미 끝날 수 있다.
          // 첫 40행 안의 칩(Type31)을 쓴다 — 나머지 행은 미뤄진 렌더에서 채워져 늦게 생긴다.
          // 칩은 이 시점에 이미 있어야 한다(앞쪽 행 먼저 그리기) — 없으면 다음 프레임을 기다리지 않고 기록해 테스트가 실패하게 한다.
          const chip = findChip();
          if (!chip) {
            probe.reveal = { fillingAtClick: -1, chipMissing: true };
            return;
          }
          // 누르는 순간 아직 가려진(채우는 중) 노드 수 — 0 보다 커야 «드러내기 도중»이다.
          probe.reveal = { fillingAtClick: cy.nodes('.schema-filling').length, chipMissing: false };
          chip.click();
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
    if (!early || early === 'reveal') return;
    const tick = () => {
      const chip = findChip();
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
 * 수정 모드로 바꾼 뒤 컨테이너가 줄면 다시 맞춤(fit)이 도는지 본다 — 캔버스를 화면 밖으로 밀어 둔 뒤 제자리로 돌아오는지로 판단한다.
 * 「배치 대기 중」 표시가 풀리지 않고 남으면 재맞춤이 영영 건너뛰어져 여기서 걸린다.
 * 창 높이를 함께 줄이는 이유(WD-1829): 편집 패널이 붙는 것만으로는 사용자가 움직인 화면을 지켜 다시 맞추지 않는다.
 */
async function expectRefitOnEditMode(page: Page) {
  await evalCy(page, (cy) => cy.pan({ x: 99999, y: 99999 }));
  await page.getByRole('button', { name: '수정 모드' }).click();
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width, height: height - 40 });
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
  test('편집 패널을 붙이는 클릭이 끝난 프레임에서는 cy.resize() 가 돌지 않고, 그 뒤에 돈다', async ({ authenticatedPage: page }) => {
    await openLargeSchema(page);
    // 수정 모드에 들어가기만 해서는 캔버스 폭이 그대로다(WD-1961) — 편집 패널을 붙이는 「타입 추가」 클릭으로 잰다.
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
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
    const afterClickFrame = await page.evaluate(
      () =>
        new Promise<{ resizes: number; shrunk: number }>((resolve) => {
          const button = document.querySelector<HTMLElement>('button[aria-label="타입 추가"]');
          if (!button) throw new Error('타입 추가 버튼이 없다');
          const graph = document.querySelector<HTMLElement>('[data-testid="schema-graph"]')!;
          const width = graph.clientWidth;
          button.click();
          requestAnimationFrame(() =>
            setTimeout(
              () =>
                resolve({
                  resizes: (window as unknown as { __wd1699Resizes: number }).__wd1699Resizes,
                  shrunk: width - graph.clientWidth,
                }),
              0,
            ),
          );
        }),
    );
    // 그 프레임에 컨테이너가 실제로 좁아졌어야 「아직 resize 하지 않았다」가 뜻을 갖는다.
    expect(afterClickFrame.shrunk).toBeGreaterThan(0);
    expect(afterClickFrame.resizes).toBe(0);

    // 미룬 resize 는 다음 페인트 뒤에 반드시 돌아 캔버스 크기를 컨테이너에 맞춘다.
    await expect.poll(() => evalCy(page, (_cy, win) => win.__wd1699Resizes)).toBeGreaterThanOrEqual(1);
  });
});

// 판정 근거(WD-1722 추가): 첫 채우기를 프레임마다 나누는 순서와 드러내기 도중 칩 조작도 같은 rAF·타이머 순서에 달린다.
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

    // 드러내기는 배치 뒤 프레임마다 이어지므로(WD-1722) 끝날 때까지 기다린다.
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);
    await waitForMountRefit(page);
    const target = await pickClickableNode(page);
    await page.mouse.click(target.x, target.y);
    await expect(page.getByTestId('type-detail-panel').getByRole('heading', { level: 2, name: target.label })).toBeVisible();
  });

  // WD-1722: 첫 채우기는 프레임마다 나눠 한 작업에 노드 30개 넘게 넣지 않는다.
  test('첫 채우기는 노드를 30개 이하씩 여러 작업에 나눠 넣는다 (WD-1722)', async ({ authenticatedPage: page }) => {
    await installLayoutProbe(page);
    await openLargeSchema(page);
    await expect.poll(async () => (await readProbe(page)).stops.length).toBe(1);
    const { addChunks } = await readProbe(page);
    expect(addChunks.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...addChunks)).toBeLessThanOrEqual(30);
    expect(addChunks.reduce((a, b) => a + b, 0)).toBe(LARGE_TYPE_COUNT);
  });

  // WD-1722: 드러내기가 끝난 뒤 재맞춤(수정 모드로 컨테이너가 줄어듦)이 모든 노드에 맞춘다. 드러내기 도중 재맞춤이 일부에만 맞추는 경합은 프레임 타이밍에 달려 결정적으로 재현할 수 없어 끝난 뒤 결과만 고정한다.
  test('드러내기가 끝난 뒤 재맞춤은 필터로 꺼지지 않은 모든 노드에 맞춘다 (WD-1722)', async ({ authenticatedPage: page }) => {
    await installLayoutProbe(page);
    await openLargeSchema(page);
    await expect.poll(async () => (await readProbe(page)).stops.length).toBe(1);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);
    await waitForMountRefit(page);
    await expectRefitOnEditMode(page);
    await waitForMountRefit(page);
    // 타입 200개는 최소 배율(0.2)에 걸려 일부가 캔버스 밖일 수 있어 «모두 안에 있다» 대신 «전체에 맞춘 카메라와 같다»로 본다.
    const { before, fitted } = await evalCy(page, (cy) => {
      const before = { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y };
      cy.fit(cy.elements().not('.filtered-out'), 40);
      return { before, fitted: { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y } };
    });
    expect(before.zoom).toBeCloseTo(fitted.zoom, 3);
    expect(Math.abs(before.x - fitted.x)).toBeLessThan(2);
    expect(Math.abs(before.y - fitted.y)).toBeLessThan(2);
  });

  // WD-1722: 드러내기 도중 끈 칩은 드러내기가 filtered-out 을 덮지 않는다(클래스가 다르다).
  test('드러내기 도중 칩을 눌러 끈 타입은 다 드러난 뒤에도 숨어 있다 (WD-1722)', async ({ authenticatedPage: page }) => {
    await installLayoutProbe(page, 'reveal');
    // 칩을 화면이 뜨자마자 끄므로 data-node-count(필터 반영 값)가 전체 수인 순간을 기다리는 openLargeSchema 대신 직접 연다.
    await mockLargeSchema(page);
    await page.goto('/knowledge-graph/model');
    // 클릭이 드러내기 도중에 일어났는지(아직 채우는 중인 노드가 남아 있었는지) 확인한다.
    await expect.poll(async () => (await readProbe(page))?.reveal ?? null).not.toBeNull();
    const click = (await readProbe(page)).reveal;
    expect(click?.chipMissing).toBe(false);
    expect(click?.fillingAtClick).toBeGreaterThan(0);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes('.schema-filling').length)).toBe(0);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT - 1);
    await page.waitForTimeout(500);
    expect(await evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT - 1);
    expect(await evalCy(page, (cy) => cy.getElementById('31').hasClass('filtered-out'))).toBe(true);
  });

  // WD-1722: 같은 화면에서 다른 큰 온톨로지로 바꿔도 그 온톨로지의 첫 채우기는 다시 나뉜다(한 번 채운 뒤 filledRef 가 남아 한 작업으로 돌던 결함).
  test('큰 온톨로지에서 다른 큰 온톨로지로 바꿔도 두 번째 채우기가 30개 이하씩 나뉜다 (WD-1722)', async ({ authenticatedPage: page }) => {
    const SECOND_COUNT = 150;
    await installLayoutProbe(page);
    await openLargeSchema(page);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);
    // 두 번째 온톨로지(id=2, 목록 모킹은 기본)를 다른 크기의 대형 스키마로 덮는다.
    await mockApi(page, 'GET', '/api/v1/ontology/2', createLargeOntologySchema(SECOND_COUNT, 1));
    const select = async (name: RegExp) => {
      await page.getByRole('combobox', { name: '지식 모델 선택' }).click();
      await page.getByRole('option', { name }).click();
    };

    // 2 로 갔다가 캐시된 1 로 돌아온다 — 로딩 없이 바로 바뀌어 캔버스(cy)가 그대로 남는 전환이라, 한 번 채운 뒤의 재진입 경로를 정확히 겨눈다.
    await select(/건축물 대장/);
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(SECOND_COUNT));
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(SECOND_COUNT);
    const chunksBefore = (await readProbe(page)).addChunks.length;
    await page.evaluate(() => {
      (window as unknown as { __wd1699Probe: LayoutProbe }).__wd1699Probe.sameCy = true;
    });
    await select(/화재조사 보고서/);
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(LARGE_TYPE_COUNT));
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);

    // 전환 뒤에 쌓인 청크만 본다. 같은 cy 기록이 이어졌는지(sameCy)도 확인해 시험이 «다시 마운트» 경로로 새지 않게 한다.
    const probe = await readProbe(page);
    expect(probe.sameCy).toBe(true);
    const chunks = probe.addChunks.slice(chunksBefore);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...chunks)).toBeLessThanOrEqual(30);
    expect(chunks.reduce((a, b) => a + b, 0)).toBe(LARGE_TYPE_COUNT);
  });

  // WD-1722: 채우는 동안 빈 캔버스 대신 이전 그래프를 배치 직전까지 남긴다 — 다만 새 온톨로지에 없는 타입이라 눌러도 반응하지 않는다.
  test('큰 온톨로지끼리 바꾸면 새 노드를 다 채울 때까지 이전 그래프가 보이고, 그동안은 눌리지 않는다 (WD-1722)', async ({ authenticatedPage: page }) => {
    const SECOND_COUNT = 150;
    const ID_OFFSET = 1000;
    await installLayoutProbe(page);
    await openLargeSchema(page);
    await waitForSchemaCanvas(page);
    await mockApi(page, 'GET', '/api/v1/ontology/2', schemaWithDistinctIds(SECOND_COUNT, ID_OFFSET));
    const select = async (name: RegExp) => {
      await page.getByRole('combobox', { name: '지식 모델 선택' }).click();
      await page.getByRole('option', { name }).click();
    };
    // 두 번째를 한 번 열어 캐시해 두고 첫 번째로 돌아온다 — 다음 전환은 로딩 없이 같은 캔버스에서 일어난다.
    await select(/건축물 대장/);
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', String(SECOND_COUNT));
    await waitForSchemaCanvas(page);
    await select(/화재조사 보고서/);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);

    // 새 노드·엣지가 들어올 때마다 그 순간 보이는 이전 그래프(id 1000 미만)의 노드 수를 적고, 이전 그래프의 노드 하나를 누른다.
    await evalCy(page, (cy, win) => {
      win.__wd1722Visible = [];
      cy.on('add', 'node, edge', () => {
        win.__wd1722Visible.push(cy.nodes('[entityId < 1000]:visible').length);
        cy.getElementById('7').emit('tap');
      });
    });
    await select(/건축물 대장/);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(SECOND_COUNT);

    const visible = await evalCy<number[]>(page, (_cy, win) => win.__wd1722Visible);
    expect(visible.length).toBeGreaterThan(SECOND_COUNT); // 노드에 더해 엣지를 넣는 동안까지
    expect(new Set(visible)).toEqual(new Set([LARGE_TYPE_COUNT]));
    await expect(page.getByTestId('type-detail-panel')).toHaveCount(0);
    // 다 바뀐 뒤에는 다시 눌린다.
    await evalCy(page, (cy) => cy.getElementById('1007').emit('tap'));
    await expect(page.getByTestId('type-detail-panel').getByRole('heading', { level: 2, name: 'Type7' })).toBeVisible();
  });

  // WD-1722: 채우다 말고 돌아오면 캔버스에는 원래 그래프가 아직 보인다 — 비우고 처음부터 채우지 않는다.
  test('다른 큰 온톨로지를 채우는 도중 원래 온톨로지로 돌아와도 캔버스가 비지 않는다 (WD-1722)', async ({ authenticatedPage: page }) => {
    const ID_OFFSET = 1000;
    await installLayoutProbe(page);
    await openLargeSchema(page);
    await waitForSchemaCanvas(page);
    await mockApi(page, 'GET', '/api/v1/ontology/2', schemaWithDistinctIds(150, ID_OFFSET));
    const select = async (name: RegExp) => {
      await page.getByRole('combobox', { name: '지식 모델 선택' }).click();
      await page.getByRole('option', { name }).click();
    };
    // 둘 다 캐시해 두고 첫 번째에서 시작한다.
    await select(/건축물 대장/);
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '150');
    await waitForSchemaCanvas(page);
    await select(/화재조사 보고서/);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);

    await evalCy(page, (cy, win) => {
      // 채우기 한 단계(한 프레임)를 늦춰, 사람이 고르는 속도로도 채우는 도중에 돌아올 수 있게 한다.
      const nativeRaf = win.requestAnimationFrame.bind(win);
      const nativeCancel = win.cancelAnimationFrame.bind(win);
      const real = new Map<number, number>(); // 돌려준 음수 id → 지금 걸려 있는 진짜 id(타이머 → rAF). 취소가 그대로 먹게 한다.
      let id = -1;
      win.requestAnimationFrame = (cb: FrameRequestCallback) => {
        const own = id--;
        real.set(own, win.setTimeout(() => real.has(own) && real.set(own, nativeRaf((t: number) => real.delete(own) && cb(t))), 200));
        return own;
      };
      win.cancelAnimationFrame = (handle: number) => {
        // 타이머 단계면 위의 has 검사로 걸러지고, rAF 단계면 진짜 rAF 를 취소한다.
        const inner = real.get(handle);
        if (real.delete(handle)) nativeCancel(inner);
        else nativeCancel(handle);
      };
      win.__wd1722Drawn = [];
      cy.on('render', () => win.__wd1722Drawn.push(cy.nodes(':visible').length));
    });
    await select(/건축물 대장/);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes('.schema-filling').length)).toBeGreaterThan(0);
    await select(/화재조사 보고서/);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes().length)).toBe(LARGE_TYPE_COUNT);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);

    const probe = await readProbe(page);
    expect(probe.addChunks.at(-1)).toBe(LARGE_TYPE_COUNT); // 조금씩이 아니라 한 작업으로 바꿨다
    const drawn = await evalCy<number[]>(page, (_cy, win) => win.__wd1722Drawn);
    expect(Math.min(...drawn)).toBeGreaterThan(0);
  });

  // WD-1722: 배치·맞춤을 마친 뒤에는 「다 채움」이다 — 드러내는 도중 요소가 다시 만들어져도 처음부터 조금씩 채우지 않는다.
  test('드러내는 도중 테마가 바뀌어도 그래프를 처음부터 다시 채우지 않고 한 번에 바꾼다 (WD-1722)', async ({ authenticatedPage: page }) => {
    await installLayoutProbe(page);
    await mockLargeSchema(page);
    // 첫 드러내기(배치 뒤 첫 class 변화)에서 테마를 바꾼다(next-themes 의 storage 동기화). 그 순간 아직 가려진 노드 수를 적는다.
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      const tick = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const cy = w.__ontologySchemaCy as any;
        const probe = w.__wd1699Probe as { stops: number[] } | undefined;
        if (!cy || !probe) return void requestAnimationFrame(tick);
        cy.on('class', 'node', () => {
          if (probe.stops.length === 0 || w.__wd1722Filling !== undefined) return;
          w.__wd1722Filling = cy.nodes('.schema-filling').length;
          window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: 'dark' }));
        });
      };
      requestAnimationFrame(tick);
    });
    await page.goto('/knowledge-graph/model');

    await expect(page.locator('html')).toHaveClass(/dark/);
    // 배치 이벤트는 처음 1회 + 다시 만든 1회.
    await expect.poll(async () => (await readProbe(page)).stops.length).toBe(2);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT);
    expect(await evalCy<number>(page, (_cy, win) => win.__wd1722Filling)).toBeGreaterThan(0); // 선행 조건: 드러내는 도중이었다
    expect((await readProbe(page)).addChunks.at(-1)).toBe(LARGE_TYPE_COUNT);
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
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT - 1);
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
    // 필터 effect 가 따로 배치하지 않고 예약된 요소 콜백에 맡기면 배치는 1회뿐이고, 그 배치는 이미 Type31 이 숨은 상태에서 돈다.
    expect(probe.starts).toBe(1);
    expect(probe.stops).toEqual([1]);
    await expectNodesPlaced(page);
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(LARGE_TYPE_COUNT - 1);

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
