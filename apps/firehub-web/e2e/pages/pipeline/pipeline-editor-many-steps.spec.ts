/**
 * 파이프라인 에디터 — 스텝이 많을 때(120개) 캔버스 점진 공개 E2E (WD-1293)
 *
 * 스텝 수에 비례하는 한 덩어리 렌더가 진입 긴 작업이 되지 않도록 캔버스는 노드를 묶음씩 나눠 공개한다.
 * 나눠 공개해도 최종 화면은 같아야 한다 — 120개가 모두 그려지고, 처음 화면이 전체 보기이며, 편집 추가는 바로 보인다.
 */

import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitFrames } from '../../fixtures/frames';
import { grantPipelinePermissions } from '../../fixtures/pipeline.fixture';


const STEP_COUNT = 120;
/** 8개씩 한 줄로 이어지는 직렬 의존 — 줄 첫 스텝은 의존 없음 */
const steps = Array.from({ length: STEP_COUNT }, (_, i) =>
  createStep({
    id: i + 1,
    name: `스텝 ${i + 1}`,
    stepOrder: i,
    dependsOnStepNames: i % 8 === 0 ? [] : [`스텝 ${i}`],
  }),
);

test.describe('파이프라인 에디터 — 스텝 120개 (WD-1293)', { tag: ['@layout', '@input'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps }));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
  });

  test('120개가 모두 그려지고 처음 화면이 전체 보기이며, 추가한 스텝은 바로 보인다', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();

    const nodes = page.locator('.react-flow__node');
    await expect(nodes).toHaveCount(STEP_COUNT);

    // 전체 보기 — 첫·마지막 스텝 카드가 모두 캔버스 영역 안에 있다(공개가 끝난 뒤 한 번 fitView)
    const canvas = page.getByLabel('파이프라인 다이어그램');
    await expect(async () => {
      const box = await canvas.boundingBox();
      const first = await nodes.first().boundingBox();
      const last = await nodes.last().boundingBox();
      expect(box && first && last).toBeTruthy();
      for (const b of [first!, last!]) {
        expect(b.x).toBeGreaterThanOrEqual(box!.x - 1);
        expect(b.y).toBeGreaterThanOrEqual(box!.y - 1);
        expect(b.x + b.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
        expect(b.y + b.height).toBeLessThanOrEqual(box!.y + box!.height + 1);
      }
    }).toPass();

    // 공개가 끝난 뒤 추가는 즉시 반영된다
    await page.getByRole('button', { name: '스텝 추가', exact: true }).click();
    await expect(nodes).toHaveCount(STEP_COUNT + 1);
  });

  test('점진 공개 중 일부만 맞춘 뒤 다시 줌아웃하지 않고 처음부터 전체 보기 배율이다 (WD-1293)', async ({
    authenticatedPage: page,
  }) => {
    // 5개씩 짧게 이어진 24줄 — 첫 25개만 맞추면 확대되고 전체를 맞추면 훨씬 줌아웃되는 모양(첫 묶음 배율 ≠ 전체 배율)
    const wideSteps = Array.from({ length: STEP_COUNT }, (_, i) =>
      createStep({
        id: i + 1,
        name: `스텝 ${i + 1}`,
        stepOrder: i,
        dependsOnStepNames: i % 5 === 0 ? [] : [`스텝 ${i}`],
      }),
    );
    await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps: wideSteps }));
    // 느린 기기를 흉내 — 묶음 공개 타이머(setTimeout 0)를 40ms 로 늘려 묶음 사이에 측정·그리기가 끼어들게 한다.
    // 옛 동작(첫 묶음만 보고 fitView prop 이 맞춤)이 실제로 드러나는 조건이다.
    await page.addInitScript(() => {
      const orig = window.setTimeout.bind(window);
      window.setTimeout = ((cb: TimerHandler, ms?: number, ...args: unknown[]) =>
        orig(cb, ms === 0 ? 40 : ms, ...args)) as typeof window.setTimeout;
    });
    // 처음 연 화면(보기 모드 캔버스의 첫 마운트)부터 — 노드가 하나라도 보이는 동안 viewport 배율을 매 프레임 모은다
    await page.addInitScript(() => {
      const w = window as unknown as { __scales: number[] };
      w.__scales = [];
      const tick = () => {
        const vp = document.querySelector<HTMLElement>('.react-flow__viewport');
        const shown = Array.from(document.querySelectorAll<HTMLElement>('.react-flow__node')).some(
          (n) => n.style.visibility !== 'hidden',
        );
        if (vp && shown) {
          const m = /scale\(([-\d.e]+)\)/.exec(vp.style.transform);
          if (m) w.__scales.push(Number(m[1]));
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.goto('/pipelines/1');
    await expect(page.locator('.react-flow__node')).toHaveCount(STEP_COUNT);
    // 마지막 보정 fitView 까지 끝나길 잠시 기다린다
    await waitFrames(page, 30);

    const scales = await page.evaluate(() => (window as unknown as { __scales: number[] }).__scales);
    expect(scales.length).toBeGreaterThan(0);
    const finalScale = scales[scales.length - 1];
    // 첫 25개만 맞춘 확대 화면이 한 번도 보이지 않았다 — 처음 보인 배율부터 끝 배율의 5% 안
    for (const sc of scales) expect(sc).toBeLessThanOrEqual(finalScale * 1.05);
    expect(scales[0]).toBeGreaterThanOrEqual(finalScale * 0.9);
  });

  test('공개 중 사용자가 확대하면 공개가 끝난 뒤에도 그 화면을 다시 전체 보기로 되돌리지 않는다 (WD-1293)', async ({
    authenticatedPage: page,
  }) => {
    // 묶음 공개 타이머를 150ms 로 늘려 공개 도중(5묶음 ≈ 600ms)에 사용자가 조작할 틈을 만든다
    await page.addInitScript(() => {
      const orig = window.setTimeout.bind(window);
      window.setTimeout = ((cb: TimerHandler, ms?: number, ...args: unknown[]) =>
        orig(cb, ms === 0 ? 150 : ms, ...args)) as typeof window.setTimeout;
    });
    const scaleOf = () =>
      page.evaluate(() => {
        const vp = document.querySelector<HTMLElement>('.react-flow__viewport');
        const m = vp && /scale\(([-\d.e]+)\)/.exec(vp.style.transform);
        return m ? Number(m[1]) : 0;
      });
    await page.goto('/pipelines/1');
    const nodes = page.locator('.react-flow__node');
    await expect(nodes.first()).toBeVisible();
    const before = await scaleOf();
    // 아직 공개 중일 때 확대 버튼을 누른다
    expect(await nodes.count()).toBeLessThan(STEP_COUNT);
    await page.getByRole('button', { name: '확대' }).click();
    await expect(async () => expect(await scaleOf()).toBeGreaterThan(before * 1.1)).toPass();
    const zoomed = await scaleOf();

    await expect(nodes).toHaveCount(STEP_COUNT);
    // 마지막 보정 fitView 가 있었다면 일어났을 시간을 준다
    await waitFrames(page, 36);
    expect(await scaleOf()).toBeCloseTo(zoomed, 2);
  });

  test('공개 중 「전체 보기」를 누르면 공개가 끝난 뒤 전체로 다시 맞춘다 (WD-1293 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    // 묶음 공개 타이머를 150ms 로 늘려 공개 도중에 「전체 보기」를 누를 틈을 만든다
    await page.addInitScript(() => {
      const orig = window.setTimeout.bind(window);
      window.setTimeout = ((cb: TimerHandler, ms?: number, ...args: unknown[]) =>
        orig(cb, ms === 0 ? 150 : ms, ...args)) as typeof window.setTimeout;
    });
    await page.goto('/pipelines/1');
    const nodes = page.locator('.react-flow__node');
    await expect(nodes.first()).toBeVisible();
    // 아직 공개 중일 때 「전체 보기」 — 그때까지 보인 노드만 맞춰진다
    expect(await nodes.count()).toBeLessThan(STEP_COUNT);
    await page.getByRole('button', { name: '전체 보기' }).click();

    await expect(nodes).toHaveCount(STEP_COUNT);
    // 공개가 끝나면 전체로 다시 맞춰 첫·마지막 스텝 카드가 모두 캔버스 안에 있다
    const canvas = page.getByLabel('파이프라인 다이어그램');
    await expect(async () => {
      const box = await canvas.boundingBox();
      const first = await nodes.first().boundingBox();
      const last = await nodes.last().boundingBox();
      expect(box && first && last).toBeTruthy();
      for (const b of [first!, last!]) {
        expect(b.x).toBeGreaterThanOrEqual(box!.x - 1);
        expect(b.y).toBeGreaterThanOrEqual(box!.y - 1);
        expect(b.x + b.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
        expect(b.y + b.height).toBeLessThanOrEqual(box!.y + box!.height + 1);
      }
    }).toPass();
  });

  test('공개 중 「전체 보기」 뒤 확대하면 공개가 끝나도 고른 배율을 지킨다 (WD-1293 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await page.addInitScript(() => {
      const orig = window.setTimeout.bind(window);
      window.setTimeout = ((cb: TimerHandler, ms?: number, ...args: unknown[]) =>
        orig(cb, ms === 0 ? 300 : ms, ...args)) as typeof window.setTimeout;
    });
    const scaleOf = () =>
      page.evaluate(() => {
        const vp = document.querySelector<HTMLElement>('.react-flow__viewport');
        const m = vp && /scale\(([-\d.e]+)\)/.exec(vp.style.transform);
        return m ? Number(m[1]) : 0;
      });
    await page.goto('/pipelines/1');
    const nodes = page.locator('.react-flow__node');
    await expect(nodes.first()).toBeVisible();
    expect(await nodes.count()).toBeLessThan(STEP_COUNT);
    await page.getByRole('button', { name: '전체 보기' }).click();
    const fitted = await scaleOf();
    // 확대 버튼은 프로그램 이동이라 onMoveStart 의 event 가 없다 — 그래도 사용자가 고른 화면으로 본다
    await page.getByRole('button', { name: '확대' }).click();
    await expect(async () => expect(await scaleOf()).toBeGreaterThan(fitted * 1.1)).toPass();
    const zoomed = await scaleOf();

    await expect(nodes).toHaveCount(STEP_COUNT);
    await waitFrames(page, 36);
    expect(await scaleOf()).toBeCloseTo(zoomed, 2);
  });

  test('공개 중 키보드로 스텝을 삽입하면 새 스텝이 공개된 뒤 초점이 그 노드로 간다 (WD-1293 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    // 묶음 공개 타이머를 400ms 로 늘려 — 공개가 끝나기까지(≈2초) 초점 재시도 상한(30프레임 ≈ 0.5초)보다 훨씬 길게
    await page.addInitScript(() => {
      const orig = window.setTimeout.bind(window);
      window.setTimeout = ((cb: TimerHandler, ms?: number, ...args: unknown[]) =>
        orig(cb, ms === 0 ? 400 : ms, ...args)) as typeof window.setTimeout;
    });
    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    const nodes = page.locator('.react-flow__node');
    const plus = page.locator('.react-flow__edge').first().getByRole('button', { name: '스텝 삽입' });
    await expect(plus).toBeAttached();
    // 아직 공개 중 — 새 스텝은 목록 끝에 붙어 공개가 끝나야 그려진다
    expect(await nodes.count()).toBeLessThan(STEP_COUNT);
    await plus.focus();
    await page.keyboard.press('Enter');

    await expect(nodes).toHaveCount(STEP_COUNT + 1);
    // 새 스텝은 목록 끝(마지막 노드) — 공개가 끝난 뒤 초점이 그리로 옮겨간다
    const newId = await nodes.last().getAttribute('data-id');
    expect(newId).toBeTruthy();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? null))
      .toBe(newId);
  });

  test('첫 상세 반영이 던져도 스켈레톤에 멈추지 않고 오류 화면이 보인다 (WD-1293)', async ({
    authenticatedPage: page,
  }) => {
    // steps 가 배열이 아닌 깨진 상세 — buildStateFromDetail 이 던진다. 미룬 첫 반영의 오류도 오류 경계에 닿아야 한다
    await mockApi(page, 'GET', '/api/v1/pipelines/1', { ...createPipelineDetail({ id: 1, steps }), steps: null });
    await page.goto('/pipelines/1');
    await expect(page.getByText(/오류|문제가 발생/).first()).toBeVisible();
  });

  test('열자마자 스텝 이름을 고쳐 저장하면 PUT 본문에 120개 스텝이 모두 담긴다', async ({
    authenticatedPage: page,
  }) => {
    // 첫 상세 반영을 다음 작업으로 미뤄도 편집·저장 대상은 서버 상세 전체여야 한다
    const putCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1', {}, { capture: true });
    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(STEP_COUNT);

    // 전체 보기에서 첫 카드는 좌상단 안내 배지에 가려질 수 있어, 배지와 겹치지 않는 가운데 카드를 실제 클릭으로 고른다
    await page.locator('.react-flow__node').nth(60).click();
    await page.locator('#step-description').fill('설명만 바꾼 저장');
    await page.getByRole('button', { name: '저장', exact: true }).click();

    const req = await putCapture.waitForRequest();
    const payload = req.payload as { steps: { description?: string }[] };
    expect(payload.steps).toHaveLength(STEP_COUNT);
    // 고른 스텝 하나만 설명이 바뀌고, 나머지는 그대로 실려 간다
    expect(payload.steps.filter((st) => st.description === '설명만 바꾼 저장')).toHaveLength(1);
  });
});
