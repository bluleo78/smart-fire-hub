import type { Page } from '@playwright/test';

import { createOntologyGraph } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { FIT_PADDING } from '../../fixtures/graph-perf';

/**
 * (WD-1696) 그래프 탐색 캔버스의 화면 조절 — 왼쪽 아래 확대·축소·전체 보기 버튼과 키보드(방향키·+/-/0).
 * 포커스 위치별 키 처리·실제 cytoscape 의 pan/zoom 값·버튼의 기하는 happy-dom 이 재지 못해 E2E 로 둔다.
 * cy 는 E2E/DEV 빌드에서 window.__ontologyCy 로 노출된다.
 */

interface View {
  px: number;
  py: number;
  zoom: number;
  w: number;
  h: number;
  maxZoom: number;
  minZoom: number;
}

/** cy 의 현재 이동·배율·컨테이너 크기·한계 */
async function view(page: Page): Promise<View> {
  return page.evaluate(() => {
    const cy = (window as unknown as { __ontologyCy: Record<string, () => unknown> }).__ontologyCy;
    const pan = cy.pan() as { x: number; y: number };
    return {
      px: pan.x,
      py: pan.y,
      zoom: cy.zoom() as number,
      w: cy.width() as number,
      h: cy.height() as number,
      maxZoom: cy.maxZoom() as number,
      minZoom: cy.minZoom() as number,
    };
  });
}

/** 그래프 탐색으로 진입해 7노드가 뜨고 배치(워커 결과 적용)가 끝날 때까지 기다린다. */
async function openExplore(page: Page) {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await mockOntologyGraph(page, createOntologyGraph());
  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '7');
  // 평탄 배치는 워커 결과를 나중에 적용한다 — 워커가 결과를 낸 뒤 「배치 중…」이 내려가야 pan/zoom 이 최종값이다.
  // 이 대기 없이 키를 누르면 배치 마감의 fit 이 키 효과를 덮거나, 키가 무시돼도 단언이 우연히 통과할 수 있다.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __ontologyEulerWorkerRuns?: number }).__ontologyEulerWorkerRuns ?? 0))
    .toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('instance-graph-laying-out')).toHaveCount(0);
  await expect(page.getByTestId('instance-graph-viewport-controls')).toBeVisible();
  // 「확대」가 아니라 「전체 보기」로 본다 — 배치가 무작위라 노드가 촘촘히 모이면 맞춤 배율이 최대(2.5)에 닿아 「확대」는 정상적으로 비활성이다(WD-1766).
  await expect(page.getByRole('button', { name: '전체 보기' })).toBeEnabled();
  // 배치 마감 직후의 후속 fit 이 끝나 값이 멈출 때까지 기다린다.
  let prev = '';
  await expect
    .poll(async () => {
      const v = await view(page);
      const cur = [v.px, v.py, v.zoom].map((n) => n.toFixed(3)).join(',');
      const stable = cur === prev;
      prev = cur;
      return stable;
    })
    .toBe(true);
}

test.describe('그래프 탐색 화면 조절 (WD-1696)', () => {
  test('@input 탭 패널 포커스에서 방향키·+/-/0 이 화면을 옮기고 확대하며 페이지는 스크롤되지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await openExplore(page);

    // 키가 어디까지 올라왔는지(기본 동작이 막혔는지)를 window 에서 기록한다 — 방향키·스페이스류의 페이지 스크롤 방지 확인용.
    await page.evaluate(() => {
      const w = window as unknown as { __prevented: { key: string; prevented: boolean }[] };
      w.__prevented = [];
      // Shift 단독 키다운은 처리 대상이 아니므로 기록하지 않는다.
      window.addEventListener('keydown', (e) => {
        if (e.key !== 'Shift') w.__prevented.push({ key: e.key, prevented: e.defaultPrevented });
      });
    });
    const prevented = () => page.evaluate(() => (window as unknown as { __prevented: { key: string; prevented: boolean }[] }).__prevented);
    const scrollY0 = await page.evaluate(() => window.scrollY);

    const panel = page.getByRole('tabpanel');
    await panel.focus();
    await expect(panel).toBeFocused();

    // ArrowRight: 화면 폭의 10% 만큼 콘텐츠가 왼쪽으로(pan.x 감소), y 는 그대로.
    const a = await view(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await view(page)).px).toBeCloseTo(a.px - 0.1 * a.w, 1);
    const b = await view(page);
    expect(b.py).toBeCloseTo(a.py, 1);
    expect(b.zoom).toBeCloseTo(a.zoom, 6);

    // Shift+ArrowRight: 30%.
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(async () => (await view(page)).px).toBeCloseTo(b.px - 0.3 * b.w, 1);
    const c = await view(page);

    // ArrowDown / ArrowUp: 세로 방향(ArrowDown = 콘텐츠가 위로 = pan.y 감소).
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await view(page)).py).toBeCloseTo(c.py - 0.1 * c.h, 1);
    await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await view(page)).py).toBeCloseTo(c.py, 1);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await view(page)).px).toBeCloseTo(c.px + 0.1 * c.w, 1);

    // -: 1/1.25 배 축소. (초기 배율이 최대 근처라 확대부터 하면 한계에 걸려, 축소를 먼저 눌러 여유를 만든다.)
    const d0 = await view(page);
    const center = (v: View) => ({ x: (v.w / 2 - v.px) / v.zoom, y: (v.h / 2 - v.py) / v.zoom });
    await page.keyboard.press('-');
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(d0.zoom / 1.25, 4);
    const d1 = await view(page);
    expect(center(d1).x).toBeCloseTo(center(d0).x, 1);
    expect(center(d1).y).toBeCloseTo(center(d0).y, 1);

    // +: 다시 1.25배 확대(컨테이너 가운데 기준).
    await page.keyboard.press('+');
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(d0.zoom, 4);

    // 0: 전체 보기 — 확대 상태를 만든 뒤 눌러 배율이 달라지고, 모든 노드가 화면 안에 들어온다.
    // (초기 배율이 최대에 가까울 수 있어 확대 대신 두 번 축소해 한계에 걸리지 않게 한다.)
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(d0.zoom / 1.25 / 1.25, 4);
    const zoomed = await view(page);
    expect(zoomed.zoom).toBeLessThan(d0.zoom - 0.01);
    await page.keyboard.press('0');
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(d0.zoom, 3);
    const fitted = await page.evaluate(() => {
      const cy = (window as unknown as { __ontologyCy: { nodes(): { renderedBoundingBox(): { x1: number; y1: number; x2: number; y2: number } }[]; width(): number; height(): number } }).__ontologyCy;
      return cy.nodes().every((n) => {
        const r = n.renderedBoundingBox();
        return r.x1 >= 0 && r.y1 >= 0 && r.x2 <= cy.width() && r.y2 <= cy.height();
      });
    });
    expect(fitted).toBe(true);

    // 처리한 키는 모두 기본 동작(페이지 스크롤)이 막혔고 페이지는 움직이지 않았다.
    const flags = await prevented();
    expect(flags.map((x) => x.key)).toEqual([
      'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'ArrowLeft', '-', '+', '-', '-', '0',
    ]);
    expect(flags.every((x) => x.prevented)).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY0);
  });

  test('@input 노드 목록·검색 입력 안에서는 키가 화면을 옮기지 않고, Ctrl 조합은 무시된다', async ({
    authenticatedPage: page,
  }) => {
    await openExplore(page);
    const before = await view(page);

    // 노드 목록에 포커스 → ↓ 는 목록 이동에 쓰이고 pan 은 그대로.
    const list = page.getByTestId('instance-graph-node-list');
    await list.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');

    // 검색 입력 안: 글자 입력 중에는 가로채지 않는다('-'·'0' 은 글자로 들어간다).
    // 이름 검색 입력은 탭 패널 밖(툴바)이라 이 핸들러를 거치지 않는다 — 탭 패널 안에 입력 요소를 하나 두어 「패널 안 입력 요소」 규칙을 시험한다.
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.setAttribute('aria-label', 'e2e 입력');
      document.querySelector('[data-testid=instance-graph]')!.closest('[role=tabpanel]')!.appendChild(input);
    });
    const search = page.getByLabel('e2e 입력');
    await search.focus();
    await page.keyboard.type('-0');
    await expect(search).toHaveValue('-0');
    await search.fill('');

    // 탭 패널 포커스에서도 Ctrl+- 같은 브라우저 단축키 조합은 건드리지 않는다.
    await page.getByRole('tabpanel').focus();
    await page.keyboard.press('Control+-');
    await page.keyboard.press('Control+ArrowRight');

    // 아무 변화가 없어야 하므로 잠깐 기다린 뒤 비교한다(거짓 통과 방지: 위의 양성 시험이 같은 키가 포커스에 따라 동작함을 보인다).
    await page.waitForTimeout(300);
    const after = await view(page);
    expect(after.px).toBeCloseTo(before.px, 3);
    expect(after.py).toBeCloseTo(before.py, 3);
    expect(after.zoom).toBeCloseTo(before.zoom, 6);

    // 대조: 같은 키가 탭 패널에서는 동작한다.
    await page.getByRole('tabpanel').focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await view(page)).px).toBeCloseTo(before.px - 0.1 * before.w, 1);
  });

  test('@input 버튼으로 확대·축소·전체 보기를 하고 한계 배율에서 해당 버튼이 비활성이 된다', async ({
    authenticatedPage: page,
  }) => {
    // 화면을 낮춰 맞춤 배율을 최대(2.5)에서 멀리 둔다 — 최대에 닿으면 「전체 보기」 뒤 「확대」가 다시 활성이 되는지 볼 수 없다(WD-1766).
    await page.setViewportSize({ width: 1280, height: 520 });
    await openExplore(page);
    const group = page.getByRole('group', { name: '그래프 화면 조절' });
    const zoomIn = group.getByRole('button', { name: '확대' });
    const zoomOut = group.getByRole('button', { name: '축소' });
    const fit = group.getByRole('button', { name: '전체 보기' });
    await expect(zoomIn).toHaveAttribute('title', '확대 (+)');
    await expect(zoomOut).toHaveAttribute('title', '축소 (-)');
    await expect(fit).toHaveAttribute('title', '전체 보기 (0)');

    const v0 = await view(page);
    expect(v0.zoom).toBeLessThan(v0.maxZoom / 1.25);
    await zoomOut.click();
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(v0.zoom / 1.25, 4);
    await zoomIn.click();
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(v0.zoom, 4);

    // 최대 배율까지 확대하면 확대 버튼만 비활성.
    for (let i = 0; i < 20 && (await zoomIn.isEnabled()); i++) await zoomIn.click();
    await expect(zoomIn).toBeDisabled();
    await expect(zoomOut).toBeEnabled();
    expect((await view(page)).zoom).toBeCloseTo(v0.maxZoom, 4);

    // 한계에서 키를 더 눌러도 넘지 않는다.
    await page.getByRole('tabpanel').focus();
    await page.keyboard.press('+');
    await page.waitForTimeout(200);
    expect((await view(page)).zoom).toBeCloseTo(v0.maxZoom, 4);

    // 전체 보기(버튼)는 배율을 되돌리고 확대 버튼이 다시 활성이 된다(zoom 이벤트 구독).
    await fit.click();
    await expect(zoomIn).toBeEnabled();
    expect((await view(page)).zoom).toBeLessThan(v0.maxZoom);

    // 최소 배율까지 축소하면 축소 버튼만 비활성.
    for (let i = 0; i < 30 && (await zoomOut.isEnabled()); i++) await zoomOut.click();
    await expect(zoomOut).toBeDisabled();
    await expect(zoomIn).toBeEnabled();
    expect((await view(page)).zoom).toBeCloseTo(v0.minZoom, 4);
  });

  /**
   * (WD-1766) 처음 화면을 맞추는 곳은 둘이다 — 크기 감지(ResizeObserver) 맞춤과 배치 마감 맞춤.
   * 순서는 부하에 따라 바뀌므로, 워커 응답을 늦춰 「배치 마감이 마지막」 순서를 고정하고 「전체 보기」와 같은 화면인지 본다.
   */
  test('@layout 배치가 크기 감지 맞춤보다 늦게 끝나도 처음 화면이 전체 보기와 같다 (WD-1766)', async ({
    authenticatedPage: page,
  }) => {
    // 배치 클라이언트(eulerLayoutClient)는 onmessage 로 결과를 받는다 — 그 처리기만 1초 뒤에 부르는 Worker 로 바꾼다.
    // 늦춰 전달한 횟수를 세어, 클라이언트가 onmessage 를 안 쓰게 되면(지연이 안 걸리면) 이 시험이 헛통과하지 않고 실패하게 한다.
    // 화면은 낮춘다 — 맞춤 배율이 최대(2.5)에 걸리면 두 맞춤의 여백이 달라도 같은 화면이 되어 헛통과한다.
    await page.setViewportSize({ width: 1280, height: 520 });
    await page.addInitScript(() => {
      const w = window as unknown as { __delayedWorkerDeliveries: number };
      w.__delayedWorkerDeliveries = 0;
      const Native = window.Worker;
      window.Worker = class extends Native {
        set onmessage(handler: ((ev: MessageEvent) => void) | null) {
          super.onmessage =
            handler &&
            ((ev: MessageEvent) =>
              void setTimeout(() => {
                w.__delayedWorkerDeliveries += 1;
                handler(ev);
              }, 1000));
        }
      };
    });
    await openExplore(page);
    const delayed = await page.evaluate(() => (window as unknown as { __delayedWorkerDeliveries: number }).__delayedWorkerDeliveries);
    expect(delayed, '워커 결과 지연이 걸리지 않았다').toBeGreaterThanOrEqual(1);
    const initial = await view(page);
    expect(initial.zoom, '처음 배율이 최대에 걸려 여백 차이를 가릴 수 없다').toBeLessThan(initial.maxZoom - 0.01);

    // 0 이 실제로 화면을 다시 맞췄음을 보이도록 먼저 축소해 배율을 바꾼다.
    await page.getByRole('tabpanel').focus();
    await page.keyboard.press('-');
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(initial.zoom / 1.25, 4);
    await page.keyboard.press('0');
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(initial.zoom, 3);
    const fitted = await view(page);
    expect(fitted.px).toBeCloseTo(initial.px, 1);
    expect(fitted.py).toBeCloseTo(initial.py, 1);
  });

  for (const vp of [
    { name: '1280×800', width: 1280, height: 800 },
    { name: '390×844', width: 390, height: 844 },
  ]) {
    test(`@layout ${vp.name} 에서 버튼 묶음이 캔버스 왼쪽 아래에 있고 필터 칩·노드와 겹치지 않는다`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openExplore(page);

      const canvas = await page.getByTestId('instance-graph').boundingBox();
      const box = await page.getByTestId('instance-graph-viewport-controls').boundingBox();
      if (!canvas || !box) throw new Error('bounding box 를 잴 수 없습니다');

      // 캔버스 안, 왼쪽 아래 사분면, 가장자리 가까이.
      expect(box.x).toBeGreaterThanOrEqual(canvas.x);
      expect(box.y).toBeGreaterThanOrEqual(canvas.y);
      expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width);
      expect(box.y + box.height).toBeLessThanOrEqual(canvas.y + canvas.height);
      expect(box.x + box.width / 2).toBeLessThan(canvas.x + canvas.width / 2);
      expect(box.y + box.height / 2).toBeGreaterThan(canvas.y + canvas.height / 2);
      expect(box.x - canvas.x).toBeLessThanOrEqual(24);
      expect(canvas.y + canvas.height - (box.y + box.height)).toBeLessThanOrEqual(24);
      // (WD-1766) 버튼 오른쪽 끝은 맞춤 여백 안쪽이어야 한다 — 그래야 어떤 배치에서도 맞춘 노드가 버튼 밑에 들어가지 않는다.
      // 아래의 노드 겹침 검사는 무작위 배치에 달려 있어, 관계 자체를 여기서 고정한다.
      expect(box.x + box.width - canvas.x).toBeLessThan(FIT_PADDING);
      // 32×32 버튼 셋.
      expect(box.width).toBeCloseTo(32, 0);
      expect(box.height).toBeGreaterThanOrEqual(32 * 3 - 3);

      const intersects = (r: { x: number; y: number; width: number; height: number }) =>
        box.x < r.x + r.width && r.x < box.x + box.width && box.y < r.y + r.height && r.y < box.y + box.height;

      // 타입 필터 칩(모바일에서는 왼쪽 위)과 겹치지 않는다.
      const chips = await page.getByTestId('type-filter-panel').boundingBox();
      if (chips) expect(intersects(chips)).toBe(false);

      // 노드(렌더된 사각형 → 페이지 좌표)와 겹치지 않는다.
      const nodeRects = await page.evaluate(() => {
        const cy = (window as unknown as { __ontologyCy: { nodes(): { renderedBoundingBox(): { x1: number; y1: number; x2: number; y2: number } }[]; container(): HTMLElement } }).__ontologyCy;
        const o = cy.container().getBoundingClientRect();
        return cy.nodes().map((n) => {
          const r = n.renderedBoundingBox();
          return { x: o.left + r.x1, y: o.top + r.y1, width: r.x2 - r.x1, height: r.y2 - r.y1 };
        });
      });
      expect(nodeRects.length).toBe(7);
      for (const r of nodeRects) expect(intersects(r)).toBe(false);
    });
  }
});
