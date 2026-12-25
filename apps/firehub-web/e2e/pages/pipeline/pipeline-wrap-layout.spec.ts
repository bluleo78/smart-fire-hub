/**
 * 파이프라인 캔버스 줄 바꿔 놓기 E2E (WD-1969)
 *
 * 한 줄로 놓으면 스텝 이름이 10px 보다 작아지는 파이프라인은 여러 줄로 놓고, 줄이 바뀌는 연결선은 빈 길로 그린다.
 * 캔버스의 실제 크기·노드 상자·SVG 경로가 있어야 판정할 수 있어 E2E 로 지킨다.
 */
import type { Page } from "@playwright/test";

import type { PipelineStepResponse } from "../../../src/types/pipeline";
import {
  createPipelineDetail,
  createStep,
} from "../../factories/pipeline.factory";
import { createPageResponse, mockApi } from "../../fixtures/api-mock";
import { expect, test } from "../../fixtures/auth.fixture";
import { waitFrames } from "../../fixtures/frames";
import {
  grantPipelinePermissions,
  setupPipelineEditorMocks,
} from "../../fixtures/pipeline.fixture";

/** 스텝 이름 글자 크기(px)와 「전체 보기」에서 읽히는 최소 크기 */
const NAME_FONT_SIZE = 14;
const MIN_NAME_SIZE = 10;

const DESKTOP = { width: 1280, height: 900 };
const WIDE = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

/** 앞 스텝 번호 목록(1부터)으로 스텝들을 만든다 — deps[i] 는 「스텝 i+1」이 의존하는 번호 */
function graph(deps: number[][]): PipelineStepResponse[] {
  return deps.map((from, i) =>
    createStep({
      id: i + 1,
      name: `스텝 ${i + 1}`,
      stepOrder: i,
      dependsOnStepNames: from.map((n) => `스텝 ${n}`),
    }),
  );
}

/** 직렬로 이어지는 스텝 count 개 */
const chainDeps = (count: number) =>
  Array.from({ length: count }, (_, i) => (i === 0 ? [] : [i]));
const chain = (count: number) => graph(chainDeps(count));

/** 갈라졌다 모이는 스텝 12개 — 단이 8개라 여러 줄로 나뉜다 */
const BRANCHED = [
  [],
  [1],
  [1],
  [2, 3],
  [4],
  [4],
  [4],
  [5, 6, 7],
  [8],
  [9],
  [9],
  [10, 11],
];
/** 위에 두 줄 이상 건너뛰는 연결(1→12, 2→10)을 더한 것 */
const BRANCHED_SKIP = BRANCHED.map((from, i) =>
  i === 11 ? [...from, 1] : i === 9 ? [...from, 2] : from,
);

/** 주어진 창 크기로 파이프라인을 열고 모든 스텝이 그려질 때까지 기다린다 */
async function openPipeline(
  page: Page,
  steps: PipelineStepResponse[],
  viewport = DESKTOP,
) {
  await page.setViewportSize(viewport);
  await setupPipelineEditorMocks(page, 1);
  await mockApi(
    page,
    "GET",
    "/api/v1/pipelines/1",
    createPipelineDetail({ id: 1, steps }),
  );
  await page.goto("/pipelines/1");
  await expect(page.locator(".react-flow__node")).toHaveCount(steps.length);
}

/** 화면 이동·배율 — .react-flow__viewport 의 transform */
async function viewportOf(page: Page) {
  const transform = await page
    .locator(".react-flow__viewport")
    .evaluate((el) => (el as HTMLElement).style.transform);
  const m =
    /translate\((-?[\d.e-]+)px,\s*(-?[\d.e-]+)px\) scale\((-?[\d.e-]+)\)/.exec(
      transform,
    );
  if (!m) throw new Error(`viewport transform 을 읽지 못함: ${transform}`);
  return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
}

/** 스텝들의 흐름 좌표(스텝 순서) — 화면 배율과 무관한 배치 자리 */
async function nodePositions(page: Page) {
  return page.locator(".react-flow__node").evaluateAll((els) =>
    els.map((el) => {
      const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(
        (el as HTMLElement).style.transform,
      );
      if (!m)
        throw new Error(
          `노드 transform 을 읽지 못함: ${(el as HTMLElement).style.transform}`,
        );
      return { x: Math.round(Number(m[1])), y: Math.round(Number(m[2])) };
    }),
  );
}

/** 겹치지 않는 값의 오름차순 목록 — 줄(y)·열(x) 세기 */
const distinct = (values: number[]) =>
  [...new Set(values)].sort((a, b) => a - b);

/** 캔버스 밖으로 조금이라도(오차 1px) 나간 스텝의 data-id 목록 */
async function clippedNodes(page: Page) {
  return page.getByLabel("파이프라인 다이어그램").evaluate((canvas) => {
    const box = canvas.getBoundingClientRect();
    return Array.from(canvas.querySelectorAll(".react-flow__node"))
      .filter((n) => {
        const r = n.getBoundingClientRect();
        return (
          r.width === 0 ||
          r.left < box.left - 1 ||
          r.top < box.top - 1 ||
          r.right > box.right + 1 ||
          r.bottom > box.bottom + 1
        );
      })
      .map((n) => n.getAttribute("data-id"));
  });
}

/** 누르지 않은 첫 화면에서 모든 스텝이 읽히고, 「전체 보기」를 눌러도 화면이 같다 */
async function expectReadableFirstView(page: Page) {
  await expect(async () => {
    expect(await clippedNodes(page)).toEqual([]);
    expect(
      NAME_FONT_SIZE * (await viewportOf(page)).scale,
    ).toBeGreaterThanOrEqual(MIN_NAME_SIZE);
  }).toPass();
  const before = await viewportOf(page);
  // 먼저 화면을 바꿔 둬야 「전체 보기」가 아무것도 안 해도 통과하는 일이 없다
  await page.getByRole("button", { name: "확대" }).click();
  await expect
    .poll(async () => (await viewportOf(page)).scale)
    .toBeGreaterThan(before.scale * 1.05);
  await page.getByRole("button", { name: "전체 보기" }).click();
  await expect(async () => {
    const after = await viewportOf(page);
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
    expect(after.scale).toBeCloseTo(before.scale, 3);
  }).toPass();
}

/**
 * 모든 연결선을 흐름 좌표 4px 마다 화면 좌표로 바꿔, 양 끝이 아닌 스텝 상자(안쪽 2px)·캔버스 밖·확대 버튼 묶음에
 * 들어간 점을 센다. 빈 길로 그린 연결선(모서리 Q 가 있는 경로) 수도 함께 돌려준다.
 */
async function inspectEdges(page: Page) {
  return page.getByLabel("파이프라인 다이어그램").evaluate((canvas) => {
    const box = canvas.getBoundingClientRect();
    const controls = canvas
      .querySelector(".react-flow__controls")!
      .getBoundingClientRect();
    const nodes = Array.from(canvas.querySelectorAll(".react-flow__node")).map(
      (n) => ({
        id: n.getAttribute("data-id")!,
        rect: n.getBoundingClientRect(),
      }),
    );
    const inside = (r: DOMRect, x: number, y: number, inset: number) =>
      x > r.left + inset &&
      x < r.right - inset &&
      y > r.top + inset &&
      y < r.bottom - inset;

    const violations: string[] = [];
    let edges = 0;
    let lanes = 0;
    for (const edge of Array.from(
      canvas.querySelectorAll(".react-flow__edge"),
    )) {
      const id = edge.getAttribute("data-id")!;
      const path = edge.querySelector<SVGPathElement>(
        "path.react-flow__edge-path",
      )!;
      edges++;
      if (path.getAttribute("d")!.includes("Q")) lanes++;
      // data-id 는 「출발id-도착id」인데 id 에도 하이픈이 있어, 실제 스텝 쌍으로 양 끝을 찾는다
      const ends = nodes
        .filter((n) => id.startsWith(`${n.id}-`) || id.endsWith(`-${n.id}`))
        .map((n) => n.id);
      if (ends.length !== 2) violations.push(`${id}: 양 끝 스텝을 찾지 못함`);
      const m = path.getScreenCTM()!;
      const length = path.getTotalLength();
      for (let at = 0; at <= length; at += 4) {
        const p = path.getPointAtLength(at);
        const x = p.x * m.a + p.y * m.c + m.e;
        const y = p.x * m.b + p.y * m.d + m.f;
        const node = nodes.find(
          (n) => !ends.includes(n.id) && inside(n.rect, x, y, 2),
        );
        if (node) violations.push(`${id}: 스텝 ${node.id} 를 지남`);
        if (!inside(box, x, y, 0)) violations.push(`${id}: 캔버스 밖`);
        if (inside(controls, x, y, 0)) violations.push(`${id}: 확대 버튼 아래`);
      }
    }
    return { edges, lanes, violations: [...new Set(violations)] };
  });
}

/** 수정 모드로 바꾸고, 빈 길로 그려진 첫 연결선(줄이 바뀌는 연결)의 data-id 를 돌려준다 */
async function editAndPickLaneEdge(page: Page) {
  await page.getByRole("button", { name: "수정" }).click();
  const laneEdge = page
    .locator(".react-flow__edge")
    .filter({ has: page.locator('path.react-flow__edge-path[d*="Q"]') })
    .first();
  await expect(
    laneEdge.getByRole("button", { name: "스텝 삽입" }),
  ).toBeVisible();
  return (await laneEdge.getAttribute("data-id"))!;
}

/** 지금 그려진 연결선의 data-id 목록 */
const edgeIds = (page: Page) =>
  page
    .locator(".react-flow__edge")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-id")!));

test.describe("파이프라인 캔버스 줄 바꿔 놓기 (WD-1969)", () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    // 열기만 하고 목록으로 나가는 시험이 도착할 화면
    await mockApi(page, "GET", "/api/v1/pipelines", createPageResponse([]));
  });

  for (const viewport of [DESKTOP, WIDE]) {
    test(
      `${viewport.width}px 에서 10개 스텝이 누르지 않아도 모두 읽히고 「전체 보기」에도 화면이 같다`,
      { tag: "@layout" },
      async ({ authenticatedPage: page }) => {
        await openPipeline(page, chain(10), viewport);
        await expectReadableFirstView(page);
      },
    );
  }

  for (const { count, viewport } of [
    { count: 20, viewport: DESKTOP },
    { count: 40, viewport: DESKTOP },
    { count: 10, viewport: MOBILE },
  ]) {
    test(
      `${viewport.width}px 에서 ${count}개 스텝이 모두 캔버스 안에 보인다`,
      { tag: "@layout" },
      async ({ authenticatedPage: page }) => {
        await openPipeline(page, chain(count), viewport);
        await expect(async () =>
          expect(await clippedNodes(page)).toEqual([]),
        ).toPass();
      },
    );
  }

  for (const { count, rows, columns } of [
    { count: 2, rows: 1, columns: 2 },
    { count: 3, rows: 2, columns: 2 },
  ]) {
    test(
      `1280px 에서 ${count}개 스텝은 ${rows}줄 ${columns}열로 놓인다`,
      { tag: "@layout" },
      async ({ authenticatedPage: page }) => {
        await openPipeline(page, chain(count));
        const positions = await nodePositions(page);
        expect(distinct(positions.map((p) => p.y))).toHaveLength(rows);
        expect(distinct(positions.map((p) => p.x))).toHaveLength(columns);
      },
    );
  }

  for (const { title, deps, minRowSpan } of [
    { title: "갈래가 있는 12개 스텝", deps: BRANCHED, minRowSpan: 1 },
    {
      title: "두 줄 이상 건너뛰는 연결을 더한 12개 스텝",
      deps: BRANCHED_SKIP,
      minRowSpan: 2,
    },
  ]) {
    test(
      `${title}의 연결선은 다른 스텝·캔버스 밖·확대 버튼을 지나지 않는다`,
      { tag: "@layout" },
      async ({ authenticatedPage: page }) => {
        await openPipeline(page, graph(deps));
        const edgeCount = deps.flat().length;
        await expect(page.locator(".react-flow__edge")).toHaveCount(edgeCount);

        // 전제 — 1번 스텝과 12번 스텝이 minRowSpan 줄 이상 떨어져 있어야 검사가 뜻이 있다.
        // 스텝 순서가 단 순서라, x 가 앞 스텝보다 작아지는 횟수가 1번에서 12번까지 내려간 줄 수다
        const positions = await nodePositions(page);
        const rowSpan = positions.filter(
          (p, i) => i > 0 && p.x < positions[i - 1].x,
        ).length;
        expect(rowSpan).toBeGreaterThanOrEqual(minRowSpan);

        await expect(async () => {
          const result = await inspectEdges(page);
          expect(result.edges).toBe(edgeCount);
          expect(result.lanes).toBeGreaterThan(0);
          expect(result.violations).toEqual([]);
        }).toPass();
      },
    );
  }

  test(
    "줄이 바뀌는 연결선의 「스텝 삽입」을 마우스로 누르면 그 사이에 스텝이 들어간다",
    { tag: "@input" },
    async ({ authenticatedPage: page }) => {
      await openPipeline(page, chain(10));
      const id = await editAndPickLaneEdge(page);
      const before = await edgeIds(page);

      await page
        .locator(`.react-flow__edge[data-id="${id}"]`)
        .getByRole("button", { name: "스텝 삽입" })
        .click();

      await expect(page.locator(".react-flow__node")).toHaveCount(11);
      await expect(page.locator(".react-flow__edge")).toHaveCount(10);
      // 누른 연결만 사라지고, 그 출발 → 새 스텝 → 그 도착 두 연결이 생긴다
      const newId = (await page
        .locator(".react-flow__node")
        .last()
        .getAttribute("data-id"))!;
      const added = (await edgeIds(page)).filter((e) => !before.includes(e));
      expect(await edgeIds(page)).not.toContain(id);
      expect(added).toHaveLength(2);
      const source = added
        .find((e) => e.endsWith(`-${newId}`))!
        .slice(0, -newId.length - 1);
      const target = added
        .find((e) => e.startsWith(`${newId}-`))!
        .slice(newId.length + 1);
      expect(`${source}-${target}`).toBe(id);
    },
  );

  // 삽입하면 모든 스텝이 다시 놓이고 줄이 늘 수 있다 — 맞추지 않으면 새 줄이 캔버스 밖에 남는다
  for (const count of [10, 12]) {
    test(
      `${count}개 스텝에서 「스텝 삽입」으로 다시 배치되면 새 배치가 모두 보이게 화면을 맞춘다`,
      { tag: "@layout" },
      async ({ authenticatedPage: page }) => {
        await openPipeline(page, chain(count));
        const id = await editAndPickLaneEdge(page);
        await page
          .locator(`.react-flow__edge[data-id="${id}"]`)
          .getByRole("button", { name: "스텝 삽입" })
          .click();
        await expect(page.locator(".react-flow__node")).toHaveCount(count + 1);
        // 삽입 직후의 설정 패널 바뀜까지 끝난 뒤에도 잘린 스텝이 없어야 한다
        await expect(
          page.getByTestId("step-config-panel-region").locator("input:focus"),
        ).toBeVisible();
        await waitFrames(page, 30);
        await expect(async () =>
          expect(await clippedNodes(page)).toEqual([]),
        ).toPass({ timeout: 3000 });
      },
    );
  }

  // 버튼은 나가는 연결이 없는 스텝에만 있다
  for (const { title, deps, source } of [
    { title: "마지막", deps: chainDeps(12), source: 12 },
    // 3번이 끝 스텝이고 2 → 4 로 줄기가 이어져, 3번의 다음 열에 이미 스텝이 있다
    {
      title: "다음 열이 차 있는",
      deps: chainDeps(12).map((from, i) => (i === 3 ? [2] : from)),
      source: 3,
    },
  ]) {
    test(
      `${title} 스텝에 「다음 스텝 추가」로 더한 스텝은 다른 스텝을 덮지 않고 캔버스 안에 보인다`,
      { tag: "@layout" },
      async ({ authenticatedPage: page }) => {
        await openPipeline(page, graph(deps));
        await page.getByRole("button", { name: "수정" }).click();
        const nodes = page.locator(".react-flow__node");
        await nodes
          .nth(source - 1)
          .getByRole("button", { name: "다음 스텝 추가" })
          .click();
        await expect(nodes).toHaveCount(13);
        await waitFrames(page, 30);
        await expect(async () =>
          expect(await clippedNodes(page)).toEqual([]),
        ).toPass({ timeout: 3000 });
        const covered = await nodes.evaluateAll((els) => {
          const boxes = els.map((el) => el.getBoundingClientRect());
          const added = boxes[boxes.length - 1];
          return boxes
            .slice(0, -1)
            .filter(
              (box) =>
                added.left < box.right &&
                added.right > box.left &&
                added.top < box.bottom &&
                added.bottom > box.top,
            ).length;
        });
        expect(covered).toBe(0);
      },
    );
  }

  test(
    "줄이 바뀌는 연결선을 키보드로 골라 「연결 끊기」로 끊는다",
    { tag: "@input" },
    async ({ authenticatedPage: page }) => {
      await openPipeline(page, chain(10));
      const id = await editAndPickLaneEdge(page);
      const laneEdge = page.locator(`.react-flow__edge[data-id="${id}"]`);

      await laneEdge.focus();
      await page.keyboard.press("Enter");
      await expect(laneEdge).toHaveClass(/selected/);
      await laneEdge.getByRole("button", { name: "연결 끊기" }).focus();
      await page.keyboard.press("Enter");

      await expect(page.locator(".react-flow__edge")).toHaveCount(8);
      expect(await edgeIds(page)).not.toContain(id);
    },
  );

  test(
    "끌어 옮긴 자리는 창 크기를 바꿔도 그대로이고, 「자동 정렬」이면 다시 줄이 맞는다",
    { tag: "@input" },
    async ({ authenticatedPage: page }) => {
      await openPipeline(page, chain(10));
      await page.getByRole("button", { name: "수정" }).click();
      const initial = await nodePositions(page);

      const box = (await page
        .locator(".react-flow__node")
        .nth(4)
        .boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 30, y + 25, { steps: 5 });
      await page.mouse.up();
      await expect
        .poll(async () => (await nodePositions(page))[4])
        .not.toEqual(initial[4]);
      const dragged = await nodePositions(page);

      // 창 크기를 바꿔도 스텝끼리의 자리는 그대로다
      const canvas = page.getByLabel("파이프라인 다이어그램");
      const widthBefore = (await canvas.boundingBox())!.width;
      await page.setViewportSize({ width: 1600, height: 900 });
      await expect
        .poll(async () => (await canvas.boundingBox())!.width)
        .toBeGreaterThan(widthBefore);
      await waitFrames(page, 10);
      expect(await nodePositions(page)).toEqual(dragged);

      // 「자동 정렬」은 직렬 순서대로 격자에 다시 놓는다
      await page.getByRole("button", { name: "자동 정렬" }).click();
      await expect(async () => {
        const positions = await nodePositions(page);
        const xs = distinct(positions.map((p) => p.x));
        const ys = distinct(positions.map((p) => p.y));
        expect(ys.length).toBeGreaterThan(1);
        expect(ys).toHaveLength(Math.ceil(10 / xs.length));
        expect(positions).toEqual(
          positions.map((_, i) => ({
            x: xs[i % xs.length],
            y: ys[Math.floor(i / xs.length)],
          })),
        );
      }).toPass();

      // 창을 줄이는 것만으로는 화면을 다시 맞추지 않는다
      const viewportBefore = await viewportOf(page);
      const widthWide = (await canvas.boundingBox())!.width;
      await page.setViewportSize({ width: 1100, height: 650 });
      await expect
        .poll(async () => (await canvas.boundingBox())!.width)
        .toBeLessThan(widthWide);
      await waitFrames(page, 10);
      expect(await viewportOf(page)).toEqual(viewportBefore);

      // 「자동 정렬」은 새 배치에 화면도 맞춘다
      await page.getByRole("button", { name: "자동 정렬" }).click();
      await expect(async () =>
        expect(await clippedNodes(page)).toEqual([]),
      ).toPass();
    },
  );

  test(
    "열기만 하면 「미저장」 표시가 없고 목록으로 나갈 때 확인 창이 뜨지 않는다",
    { tag: "@layout" },
    async ({ authenticatedPage: page }) => {
      await openPipeline(page, chain(10));
      // 캔버스 크기를 알려 줄을 나눈 배치가 끝난 뒤를 본다
      await expect
        .poll(
          async () =>
            distinct((await nodePositions(page)).map((p) => p.y)).length,
        )
        .toBeGreaterThan(1);
      await expect(page.getByText("미저장 변경사항")).toHaveCount(0);

      await page.getByRole("link", { name: "파이프라인 목록으로" }).click();

      await expect(page).toHaveURL(/\/pipelines$/);
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
    },
  );
});
