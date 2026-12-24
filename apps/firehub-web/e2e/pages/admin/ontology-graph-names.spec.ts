import type { Page } from '@playwright/test';

import type { GraphData } from '@/types/ontology';

import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitTwoFrames } from '../../fixtures/frames';
import { createPerfGraph } from '../../fixtures/graph-perf';

/**
 * (WD-1826) 그래프 탐색을 축소해도 노드 이름이 화면 11px 로 보이는지 — 이름 층(별도 canvas)의 화면 동작.
 * 실제 글자 폭·배치 결과·마우스 이동·canvas 픽셀은 happy-dom 이 재지 못해 E2E 로 둔다.
 * 이름 층의 상태는 cy.scratch('_graphNames') 로 읽는다(E2E/DEV 빌드에서 window.__ontologyCy).
 */

interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
interface Name {
  id: string;
  kind: 'node' | 'edge';
  hovered: boolean;
  text: string;
  lines: string[];
  fontPx: number;
  box: Box;
}
interface NameState {
  active: boolean;
  computes: number;
  names: Name[];
}

/** 시험이 쓰는 cytoscape 최소 형태 */
interface CyNode {
  id(): string;
  renderedPosition(): { x: number; y: number };
  renderedOuterWidth(): number;
  renderedBoundingBox(o: { includeLabels: boolean }): Box;
  hasClass(name: string): boolean;
  isParent(): boolean;
  renderedOuterHeight(): number;
  data(key: string): unknown;
}
interface Cy {
  scratch(key: string): NameState;
  nodes(): CyNode[];
  getElementById(id: string): CyNode;
  zoom(): number;
  pan(): { x: number; y: number };
  width(): number;
  height(): number;
  container(): HTMLElement;
}
type CyWindow = Window & { __ontologyCy: Cy };

/** 보통 이름은 한 줄에 다 들어가지 않는 길이 — 말줄임·겹침 숨김·가리킨 이름의 원문 표시를 함께 본다 */
const nameOf = (i: number) => `화재 사건 ${i}번 현장 조사 기록`;

/** 6개 타입에 노드를 고르게 나눈 결정적 그래프 */
function createNamedGraph(nodeCount: number, edgeCount: number): GraphData {
  const graph = createPerfGraph(nodeCount, edgeCount, {
    types: ['Incident', 'Damage', 'Cause', 'Building', 'Equipment', 'Regulation'],
    keyPrefix: 'wd1826',
  });
  return { ...graph, nodes: graph.nodes.map((n, i) => ({ ...n, name: nameOf(i) })) };
}

/** 이름 층 상태·배율·이동을 한 번에 읽는다 */
const readView = (page: Page) =>
  page.evaluate(() => {
    const cy = (window as unknown as CyWindow).__ontologyCy;
    return { ...cy.scratch('_graphNames'), zoom: cy.zoom(), pan: { ...cy.pan() } };
  });

/**
 * 화면이 멈출 때까지 기다려 그 상태를 돌려준다 — 이동·배율·고르기 횟수·이름이 300ms 간격의 두 번 읽기에서 같아야 한다.
 * 간격이 이름 층의 다시 고르기 지연(100ms)보다 길어, 걸려 있던 고르기는 그 사이에 돈다.
 */
async function settled(page: Page) {
  let prev = '';
  let view!: Awaited<ReturnType<typeof readView>>;
  await expect
    .poll(
      async () => {
        view = await readView(page);
        const cur = JSON.stringify(view);
        const stable = cur === prev;
        prev = cur;
        return stable;
      },
      { intervals: [300], timeout: 30_000 },
    )
    .toBe(true);
  return view;
}

const ids = (names: Name[]) => names.map((n) => n.id);

/**
 * 그래프 탐색을 열고 배치·맞춤이 끝날 때까지 기다린다.
 * 기본 관계 수가 18 인 까닭: 36노드에 45관계면 배치가 뭉쳐 1440×900 의 맞춤 배율이 1 을 넘는 실행이 생긴다(이름 층이 꺼진다).
 * 18관계에서 10회씩 잰 최댓값은 1440×900 에서 0.85, 1280×800 에서 0.73 이다.
 */
async function openExplore(page: Page, nodeCount = 36, edgeCount = 18) {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, createNamedGraph(nodeCount, edgeCount));
  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(nodeCount));
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __ontologyEulerWorkerRuns?: number }).__ontologyEulerWorkerRuns ?? 0))
    .toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '전체 보기' })).toBeEnabled();
  await settled(page);
}

/** 키보드 노드 목록으로 노드를 골라 상세 패널을 연다. 목록 오버레이는 초점을 옮겨 닫는다 */
async function selectNode(page: Page, index: number) {
  const item = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]').filter({ hasText: nameOf(index) });
  await item.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[class~="group/kg-canvas"] aside')).toBeVisible();
  await page.getByRole('tabpanel').focus();
}

/** 「전체 보기」를 누르고 멈춘 화면을 돌려준다 */
async function fit(page: Page) {
  await page.getByRole('button', { name: '전체 보기' }).click();
  // 버튼 위의 마우스는 캔버스 밖이지만, 다음 조작에 호버가 남지 않게 화면 구석으로 뺀다.
  await page.mouse.move(0, 0);
  return settled(page);
}

/** 노드의 화면 자리(페이지 좌표) 가운데, 그 점에서 실제로 그 노드를 가리킬 수 있는 것(겹친 노드·화면 요소가 없음) */
const hoverableNodes = (page: Page) =>
  page.evaluate(() => {
    const cy = (window as unknown as CyWindow).__ontologyCy;
    const origin = cy.container().getBoundingClientRect();
    const nodes = cy.nodes().map((n) => ({ id: n.id(), ...n.renderedPosition(), r: n.renderedOuterWidth() / 2 }));
    return nodes
      .filter((a) => {
        const hit = document.elementFromPoint(origin.left + a.x, origin.top + a.y);
        return cy.container().contains(hit) && nodes.every((b) => a === b || Math.hypot(a.x - b.x, a.y - b.y) > b.r + 2);
      })
      .map((a) => ({ id: a.id, x: origin.left + a.x, y: origin.top + a.y }));
  });

/** 노드가 없는 캔버스 위의 한 점(페이지 좌표) — 가장 가까운 노드에서 가장 먼 격자점 */
const emptyPoint = (page: Page) =>
  page.evaluate(() => {
    const cy = (window as unknown as CyWindow).__ontologyCy;
    const origin = cy.container().getBoundingClientRect();
    const nodes = cy.nodes().map((n) => n.renderedPosition());
    let best = { x: 0, y: 0, d: -1 };
    for (let x = 10; x < cy.width(); x += 10) {
      for (let y = 10; y < cy.height(); y += 10) {
        if (!cy.container().contains(document.elementFromPoint(origin.left + x, origin.top + y))) continue;
        const d = Math.min(...nodes.map((n) => Math.hypot(n.x - x, n.y - y)));
        if (d > best.d) best = { x: origin.left + x, y: origin.top + y, d };
      }
    }
    return best;
  });

/** 이름이 숨어 있으면서 마우스로 가리킬 수 있는 노드 — 없으면 겹칠 때까지 축소한다 */
async function findHiddenNode(page: Page) {
  for (let i = 0; i < 6; i += 1) {
    const view = await settled(page);
    const shown = new Set(ids(view.names));
    const target = (await hoverableNodes(page)).find((n) => !shown.has(n.id));
    if (target) return { target, view };
    await page.getByRole('button', { name: '축소' }).click();
    await page.mouse.move(0, 0);
  }
  throw new Error('이름이 숨은 노드를 찾지 못했다');
}

/** 가리킨 이름(없으면 null) */
const hoveredName = async (page: Page) => (await readView(page)).names.find((n) => n.hovered) ?? null;

test.describe('그래프 탐색 이름 층 (WD-1826)', () => {
  for (const vp of [
    { name: '1280×800(상세 패널 연 상태)', width: 1280, height: 800, select: 3 },
    { name: '1440×900', width: 1440, height: 900 },
    { name: '390×844', width: 390, height: 844 },
  ]) {
    test(`@layout ${vp.name} 전체 보기에서 노드 이름이 11px 이상이고 겹치지 않으며 캔버스 안에 있다`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openExplore(page);
      if (vp.select !== undefined) await selectNode(page, vp.select);
      const view = await fit(page);

      // 배율 1 이상이면 cytoscape 가 이름을 그려 아래 단언이 뜻이 없다.
      expect(view.zoom).toBeLessThan(1);
      expect(view.active).toBe(true);
      expect(view.names.filter((n) => n.kind === 'node').length).toBeGreaterThan(0);
      for (const n of view.names.filter((n) => n.kind === 'node')) expect(n.fontPx, n.id).toBeGreaterThanOrEqual(11);

      const canvas = await page.evaluate(() => {
        const cy = (window as unknown as CyWindow).__ontologyCy;
        const [width, height] = [cy.width(), cy.height()];
        const outside = cy.nodes().filter((n) => {
          const b = n.renderedBoundingBox({ includeLabels: false });
          return b.x1 < 0 || b.y1 < 0 || b.x2 > width || b.y2 > height;
        });
        return { width, height, outsideNodes: outside.map((n) => n.id()) };
      });
      expect(canvas.outsideNodes).toEqual([]);
      const outsideNames = view.names.filter(
        ({ box }) => box.x1 < 0 || box.y1 < 0 || box.x2 > canvas.width || box.y2 > canvas.height,
      );
      expect(outsideNames).toEqual([]);
      const overlapped = view.names.flatMap((a, i) =>
        view.names
          .slice(i + 1)
          // 화면 좌표의 소수 오차로 변이 닿는 것은 겹침이 아니다.
          .filter(
            (b) =>
              Math.min(a.box.x2, b.box.x2) - Math.max(a.box.x1, b.box.x1) > 0.01 &&
              Math.min(a.box.y2, b.box.y2) - Math.max(a.box.y1, b.box.y1) > 0.01,
          )
          .map((b) => `${a.id} × ${b.id}`),
      );
      expect(overlapped).toEqual([]);
    });
  }

  test('@layout 「전체 보기」에서 이름이 숨은 노드를 고르면 그 이름이 나타난다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // 노드를 72개로 늘려 「전체 보기」에서 겹쳐 숨는 이름이 반드시 생기게 한다.
    await openExplore(page, 72, 36);
    // 상세 패널을 먼저 열어 둔다 — 고르기 앞뒤의 캔버스 크기가 같아야 「고른 것」만 달라진다.
    await selectNode(page, 0);
    const before = await fit(page);
    const shown = new Set(ids(before.names));
    const hidden = Array.from({ length: 72 }, (_, i) => i).find((i) => !shown.has(`wd1826-${i}`));
    expect(hidden, '이름이 숨은 노드가 없다').toBeDefined();

    await selectNode(page, hidden!);
    const after = await fit(page);
    expect(ids(after.names)).toContain(`wd1826-${hidden}`);
  });

  test('@layout 「전체 보기」를 거듭 눌러도 배율이 같다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    const zooms = [(await fit(page)).zoom, (await fit(page)).zoom, (await fit(page)).zoom];
    expect(zooms[1]).toBeCloseTo(zooms[0], 6);
    expect(zooms[2]).toBeCloseTo(zooms[0], 6);
  });

  test('@input 이름이 숨은 노드를 가리키면 원문 이름이 뜨고, 마우스를 빼면 앞의 이름 목록으로 돌아온다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openExplore(page);
    const { target, view } = await findHiddenNode(page);

    await page.mouse.move(target.x, target.y);
    const index = Number(target.id.split('-')[1]);
    await expect.poll(async () => (await hoveredName(page))?.id).toBe(target.id);
    expect((await hoveredName(page))?.text).toBe(nameOf(index));

    const empty = await emptyPoint(page);
    await page.mouse.move(empty.x, empty.y);
    await expect.poll(async () => await hoveredName(page)).toBeNull();
    expect(ids((await settled(page)).names)).toEqual(ids(view.names));
  });

  test('@input 노드를 가리킨 채 마우스가 캔버스 밖으로 바로 나가면 이름이 돌아오고, 같은 노드로 돌아오면 다시 가리킨다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openExplore(page);
    await selectNode(page, 3);
    const before = await fit(page);
    const [target] = await hoverableNodes(page);

    // 사이드바, 캔버스에 겹친 확대 버튼, 상세 패널 — 어느 쪽으로 나가도 cytoscape 는 노드의 mouseout 을 내지 않는다.
    for (const outside of [
      page.getByRole('link', { name: '그래프 탐색' }),
      page.getByRole('button', { name: '확대' }),
      page.locator('[class~="group/kg-canvas"] aside'),
    ]) {
      await page.mouse.move(target.x, target.y);
      await expect.poll(async () => (await hoveredName(page))?.id).toBe(target.id);
      const box = await outside.boundingBox();
      if (!box) throw new Error('캔버스 밖 대상의 자리를 잴 수 없다');
      // steps 없이 한 번에 — 캔버스의 빈 곳을 거치지 않는다.
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await expect.poll(async () => await hoveredName(page)).toBeNull();
      expect(ids((await settled(page)).names)).toEqual(ids(before.names));
    }

    await page.mouse.move(target.x, target.y);
    await expect.poll(async () => (await hoveredName(page))?.id).toBe(target.id);
  });

  test('@input 이름 검색으로 줄이면 남은 노드의 이름만 그린다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    await page.getByPlaceholder('이름 검색').fill('사건 1');
    // 「사건 1번」과 「사건 10~19번」
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '11');
    const view = await settled(page);
    expect(view.active).toBe(true);
    const nodeIds = ids(view.names.filter((n) => n.kind === 'node'));
    expect(nodeIds.length).toBeGreaterThan(0);
    const matched = [1, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map((i) => `wd1826-${i}`);
    expect(nodeIds.filter((id) => !matched.includes(id))).toEqual([]);
  });

  test('@input 배율 1 이상으로 확대하면 이름 층이 꺼진다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    expect((await readView(page)).active).toBe(true);
    const zoomIn = page.getByRole('button', { name: '확대' });
    for (let i = 0; i < 20 && (await readView(page)).zoom < 1; i += 1) await zoomIn.click();
    await expect.poll(async () => (await readView(page)).active).toBe(false);
    expect((await readView(page)).names).toEqual([]);
  });

  test('@layout 「타입 묶기」로 접힌 묶음의 이름도 11px 이상이다', async ({ authenticatedPage: page }) => {
    // 좁은 화면 — 접힌 묶음 6개의 맞춤 배율이 1 아래라 이름 층이 그린다.
    await page.setViewportSize({ width: 390, height: 844 });
    await openExplore(page);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const cy = (window as unknown as CyWindow).__ontologyCy;
          return cy.nodes().filter((n) => n.hasClass('cy-expand-collapse-collapsed-node')).length;
        }),
      )
      .toBe(6);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
    const view = await settled(page);
    expect(view.zoom).toBeLessThan(1);
    expect(view.active).toBe(true);
    const groups = view.names.filter((n) => n.kind === 'node' && n.id.startsWith('grp:'));
    expect(groups.length).toBeGreaterThan(0);
    for (const n of view.names.filter((n) => n.kind === 'node')) expect(n.fontPx, n.id).toBeGreaterThanOrEqual(11);
  });

  test('@layout 접힌 묶음을 펼치면 상자 제목은 12px 로 상자 위에, 접힌 묶음 이름은 11px 로 보인다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openExplore(page);
    await page.getByRole('button', { name: '타입 묶기' }).click();
    const collapsedCount = () =>
      page.evaluate(() => {
        const cy = (window as unknown as CyWindow).__ontologyCy;
        return cy.nodes().filter((n) => n.hasClass('cy-expand-collapse-collapsed-node')).length;
      });
    await expect.poll(collapsedCount).toBe(6);
    await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
    await settled(page);

    // 화면의 펼치기 단추를 누른다 — 접힌 묶음을 누르면 캔버스 왼쪽 위에 + 단추가 그려진다.
    // 맨 아래 묶음을 고르는 것은 왼쪽 위의 타입 필터 칩에 단추가 가리지 않게 하려는 것이다.
    const group = (await hoverableNodes(page)).sort((a, b) => b.y - a.y)[0];
    await page.mouse.click(group.x, group.y);
    const cue = await page.evaluate((id) => {
      const cy = (window as unknown as CyWindow).__ontologyCy;
      const origin = cy.container().getBoundingClientRect();
      const data = (key: string) => cy.getElementById(id).data(`expandcollapseRendered${key}`) as number;
      const half = data('CueSize') / 2;
      return { x: origin.left + data('StartX') + half, y: origin.top + data('StartY') + half };
    }, group.id);
    await page.mouse.click(cue.x, cue.y);
    await expect.poll(collapsedCount).toBe(5);
    await page.mouse.move(0, 0);

    const view = await settled(page);
    expect(view.zoom).toBeLessThan(1);
    expect(view.active).toBe(true);
    const box = await page.evaluate((id) => {
      const node = (window as unknown as CyWindow).__ontologyCy.getElementById(id);
      const { x, y } = node.renderedPosition();
      return { isParent: node.isParent(), x, top: y - node.renderedOuterHeight() / 2 };
    }, group.id);
    expect(box.isParent).toBe(true);
    const title = view.names.find((n) => n.id === group.id);
    expect(title?.fontPx).toBe(12);
    expect(title!.box.y2).toBeLessThanOrEqual(box.top);
    expect((title!.box.x1 + title!.box.x2) / 2).toBeCloseTo(box.x, 0);
    const collapsed = view.names.filter((n) => n.id.startsWith('grp:') && n.id !== group.id);
    expect(collapsed.length).toBeGreaterThan(0);
    for (const n of collapsed) expect(n.fontPx, n.id).toBe(11);
  });

  test('@layout 다크로 바꿔도 이름 크기는 그대로이고 이름 배경이 어두워진다', async ({ authenticatedPage: page }) => {
    await openExplore(page);
    const light = await settled(page);
    const target = light.names.find((n) => n.kind === 'node')!;
    /** 이름 상자의 왼쪽 위 안쪽 여백(글자가 없는 곳) 픽셀 — 밝기(0~255)와 불투명도 */
    const background = () =>
      page.getByTestId('instance-graph-names').evaluate((canvas: HTMLCanvasElement, box: Box) => {
        const ratio = window.devicePixelRatio || 1;
        const [r, g, b, a] = canvas
          .getContext('2d')!
          .getImageData(Math.ceil((box.x1 + 1) * ratio), Math.ceil((box.y1 + 1) * ratio), 1, 1).data;
        return { luminance: 0.2126 * r + 0.7152 * g + 0.0722 * b, alpha: a };
      }, target.box);
    expect((await background()).luminance).toBeGreaterThan(180);

    // next-themes 는 storage 이벤트로 테마를 바꾼다.
    await page.evaluate(() => {
      localStorage.setItem('theme', 'dark');
      window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: 'dark' }));
    });
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect.poll(async () => (await background()).luminance).toBeLessThan(80);
    expect((await background()).alpha).toBeGreaterThan(150);
    const dark = await settled(page);
    expect(dark.active).toBe(true);
    expect(dark.names.map((n) => [n.id, n.fontPx])).toEqual(light.names.map((n) => [n.id, n.fontPx]));
  });

  test('@layout 노드 288개에서 화면을 옮기면 이름을 다시 고르지 않고, 휠 확대를 거듭해도 멈춘 뒤에만 고른다', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(90_000);
    await openExplore(page, 288, 360);
    const start = await settled(page);
    expect(start.active).toBe(true);

    await page.getByRole('tabpanel').focus();
    for (let i = 0; i < 20; i += 1) {
      await page.keyboard.press(i % 2 === 0 ? 'ArrowRight' : 'ArrowDown');
      await waitTwoFrames(page);
    }
    const panned = await settled(page);
    expect(panned.pan).not.toEqual(start.pan);
    expect(panned.computes).toBe(start.computes);

    await page.keyboard.press('0');
    const fitted = await settled(page);
    const empty = await emptyPoint(page);
    await page.mouse.move(empty.x, empty.y);
    const before = await settled(page);
    // 휠 10번을 페이지 안에서 한 태스크에 모두 보낸다 — 휠 사이에 시간이 흐르지 않아, 서버가 바빠도 고르기 지연(100ms)이
    // 중간에 끝나지 않는다. mouse.wheel 을 이어 보내면 왕복 지연이 100ms 를 넘거나 브라우저가 여러 휠을 하나로 합친다.
    // 크기를 조금씩 달리하는 것은, 같은 크기만 오면 cytoscape 가 트랙패드류로 보고 한 번에 0.5% 남짓만 확대하기 때문이다.
    await page.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y)!;
      for (let i = 0; i < 10; i += 1) {
        const init = { clientX: x, clientY: y, deltaY: -(51 + (i % 4)), bubbles: true, cancelable: true };
        target.dispatchEvent(new WheelEvent('wheel', init));
      }
    }, empty);
    await expect.poll(async () => (await readView(page)).computes).toBeGreaterThan(before.computes);
    const zoomed = await settled(page);
    expect(zoomed.zoom).toBeGreaterThan(fitted.zoom * 1.5);
    expect(zoomed.zoom).toBeLessThan(1);
    expect(zoomed.computes - before.computes).toBeLessThanOrEqual(2);
  });
});
