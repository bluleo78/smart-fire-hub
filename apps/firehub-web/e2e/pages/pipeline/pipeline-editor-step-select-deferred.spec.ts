/**
 * 파이프라인 에디터 — 스텝 선택 시 설정 패널 지연 렌더 E2E (WD-1292)
 *
 * 스텝 클릭 때 캔버스 강조는 즉시 커밋하고 큰 설정 패널은 지연 값(useDeferredValue)으로 뒤따라 그린다.
 * 지연이 사용자에게 새지 않아야 한다 — 빠르게 연속 클릭한 뒤 타이핑이 옳은 스텝에 들어가고, 패널이 따라잡으면
 * inert·aria-busy 가 풀리며, 스텝 추가 직후 포커스는 새 스텝 이름 칸으로 간다.
 */

import type { Page } from '@playwright/test';

import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickToolbarAddStep, expectStepPanelSettled, grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

const steps = [
  createStep({ id: 1, name: '스텝-A', stepOrder: 0, dependsOnStepNames: [] }),
  createStep({ id: 2, name: '스텝-B', stepOrder: 1, dependsOnStepNames: ['스텝-A'] }),
];

/** 지연 중 inert 순간을 MutationObserver 로 기록한 값 */
type InertLog = { seen: boolean; focusable: boolean; oldValue: string };

/** CPU 를 늦춰 패널 지연 렌더(pending)를 실제로 길게 만든 채 run 을 돌리고, 끝나면 반드시 1 로 되돌린다 */
async function withCpuThrottle(page: Page, rate: number, run: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  try {
    await run();
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
}

test.describe('파이프라인 에디터 — 스텝 선택 지연 렌더 (WD-1292)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps }));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
  });

  test('빠르게 A→B 클릭 후 바로 타이핑하면 B 의 이름이 바뀐다', async ({ authenticatedPage: page }) => {
    const nodes = page.locator('.react-flow__node');
    await nodes.filter({ hasText: '스텝-A' }).click();
    await nodes.filter({ hasText: '스텝-B' }).click();

    // 패널이 B 를 그릴 때까지 기다린 뒤 입력한다 — 지연 중에는 inert 라 옛 스텝(A) 칸에 들어가지 않는다
    const name = page.locator('#step-name');
    await expect(name).toHaveValue('스텝-B');
    await name.fill('스텝-B2');

    await expect(nodes.filter({ hasText: '스텝-B2' })).toHaveCount(1);
    await expect(nodes.filter({ hasText: '스텝-A' })).toHaveCount(1);
  });

  test('스텝 클릭 뒤 패널이 따라잡으면 inert·aria-busy 가 없다', async ({ authenticatedPage: page }) => {
    const nodes = page.locator('.react-flow__node');
    await nodes.filter({ hasText: '스텝-B' }).click();

    await expect(page.locator('#step-name')).toHaveValue('스텝-B');
    await expectStepPanelSettled(page);
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
    await expect(nodes.filter({ hasText: '스텝-B' })).toHaveClass(/selected/);
  });

  test('스텝 추가 직후 새 스텝 이름 칸에 포커스', async ({ authenticatedPage: page }) => {
    await page.locator('.react-flow__node').filter({ hasText: '스텝-A' }).click();
    await expect(page.locator('#step-name')).toHaveValue('스텝-A');

    await clickToolbarAddStep(page);

    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    const name = page.locator('#step-name');
    await expect(name).toBeFocused();
    // 옛 스텝(A) 이름 칸이 아니라 새 스텝의 빈 이름 칸이다
    await expect(name).not.toHaveValue('스텝-A');
  });

  test('빈 캔버스 클릭으로 선택 해제하면 패널이 파이프라인 개요로 돌아가고 inert 가 없다', async ({
    authenticatedPage: page,
  }) => {
    await page.locator('.react-flow__node').filter({ hasText: '스텝-A' }).click();
    await expect(page.getByTestId('step-config-panel-title')).toBeVisible();

    await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });

    await expect(page.locator('#step-name')).toHaveCount(0);
    await expectStepPanelSettled(page);
  });

  // WD-1373: 선택 해제 직후 다른 스텝을 고르면, 지연 값이 아직 옛 스텝 id 를 들고 있어도 패널은 옛 스텝이 아니라 개요를 보여야 한다
  test('선택 해제 직후 다른 스텝을 고르면 지연 중에 옛 스텝이 아니라 개요를 보인다', async ({ authenticatedPage: page }) => {
    await page.locator('.react-flow__node').filter({ hasText: '스텝-A' }).click();
    await expect(page.locator('#step-name')).toHaveValue('스텝-A');

    // 같은 태스크 안에서 해제 → 재선택을 연달아 일으키고, 마이크로태스크 두 번 뒤(지연 렌더 전)의 패널 상태를 읽는다
    const snapshot = await page.evaluate(async () => {
      const pane = document.querySelector('.react-flow__pane') as HTMLElement;
      pane.click();
      await Promise.resolve();
      await Promise.resolve();
      const nodeB = Array.from(document.querySelectorAll('.react-flow__node')).find((n) =>
        n.textContent?.includes('스텝-B'),
      ) as HTMLElement;
      nodeB.click();
      await Promise.resolve();
      await Promise.resolve();
      const input = document.querySelector('#step-name') as HTMLInputElement | null;
      return input ? input.value : null;
    });
    // 옛 스텝-A 값이 비치면 안 된다 (개요라 #step-name 자체가 없다)
    expect(snapshot).toBeNull();

    await expect(page.locator('#step-name')).toHaveValue('스텝-B');
    await expectStepPanelSettled(page);
  });

  test('지연 중에는 패널 래퍼가 inert 이고 옛 스텝 이름 칸에 입력이 들어가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const nodes = page.locator('.react-flow__node');
    await nodes.filter({ hasText: '스텝-A' }).click();
    await expect(page.locator('#step-name')).toHaveValue('스텝-A');
    await expectStepPanelSettled(page);

    // pending 이 짧아 폴링으로는 놓칠 수 있어 MutationObserver 로 inert 가 붙은 순간을 기록한다.
    // 그 순간 옛 스텝(A) 이름 칸에 초점을 줘 보고(입력 불가여야 함), 값이 아직 A 인지도 함께 기록한다.
    await page.evaluate(() => {
      const region = document.querySelector('[data-testid="step-config-panel-region"]') as HTMLElement;
      const w = window as unknown as { __inertLog: InertLog };
      w.__inertLog = { seen: false, focusable: false, oldValue: '' };
      new MutationObserver(() => {
        if (!region.hasAttribute('inert') || w.__inertLog.seen) return;
        const input = region.querySelector<HTMLInputElement>('#step-name');
        input?.focus();
        w.__inertLog = {
          seen: true,
          focusable: !!input && document.activeElement === input,
          oldValue: input?.value ?? '',
        };
      }).observe(region, { attributes: true, attributeFilter: ['inert'] });
    });

    await withCpuThrottle(page, 6, async () => {
      await nodes.filter({ hasText: '스텝-B' }).click();
      await expect(page.locator('#step-name')).toHaveValue('스텝-B');
      await expectStepPanelSettled(page);
    });

    const log = await page.evaluate(() => (window as unknown as { __inertLog: InertLog }).__inertLog);
    expect(log.seen).toBe(true);
    expect(log.focusable).toBe(false);
    expect(log.oldValue).toBe('스텝-A');
    // 지연 중 입력 시도가 있었어도 A 의 이름은 그대로다
    await expect(nodes.filter({ hasText: '스텝-A' })).toHaveCount(1);
  });

  test('스텝 2 이름만 바꿔 저장하면 payload 에서 스텝 2 이름만 바뀐다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/pipelines/1',
      createPipelineDetail({ id: 1, steps }),
      { capture: true },
    );
    const nodes = page.locator('.react-flow__node');
    await nodes.filter({ hasText: '스텝-B' }).click();
    await expect(page.locator('#step-name')).toHaveValue('스텝-B');
    await expectStepPanelSettled(page);
    await page.locator('#step-name').fill('스텝-B2');

    await page.getByRole('button', { name: '저장', exact: true }).click();
    const req = await capture.waitForRequest();
    const payload = req.payload as { steps: Array<{ name: string; scriptContent?: string }> };
    expect(payload.steps.map((x) => x.name)).toEqual(['스텝-A', '스텝-B2']);
    // 스텝 1 의 나머지 값은 원래대로다
    expect(payload.steps[0].scriptContent).toBe(steps[0].scriptContent);
  });

  test('코드로 선택이 바뀌어 패널 안 초점이 inert 로 사라지면 따라잡은 뒤 새 스텝 이름 칸으로 복구된다', async ({
    authenticatedPage: page,
  }) => {
    await page.locator('.react-flow__node').filter({ hasText: '스텝-A' }).click();
    await expect(page.locator('#step-name')).toHaveValue('스텝-A');
    await expectStepPanelSettled(page);

    await withCpuThrottle(page, 6, async () => {
      // 패널 안 이름 칸에 초점을 둔 채 노드 DOM click 으로 선택을 바꾼다(초점을 옮기지 않는 코드 경로 모사)
      await page.evaluate(() => {
        document.querySelector<HTMLInputElement>('#step-name')?.focus();
        const node = [...document.querySelectorAll<HTMLElement>('.react-flow__node')].find((n) =>
          n.textContent?.includes('스텝-B'),
        );
        node?.click();
      });
      await expect(page.locator('#step-name')).toHaveValue('스텝-B');
      await expectStepPanelSettled(page);
    });
    await expect(page.locator('#step-name')).toBeFocused();
  });

  test('패널 밖(캔버스)을 눌러 초점이 간 경우에는 이름 칸으로 끌어오지 않는다', async ({ authenticatedPage: page }) => {
    await page.locator('.react-flow__node').filter({ hasText: '스텝-A' }).click();
    await expect(page.locator('#step-name')).toHaveValue('스텝-A');
    await page.locator('#step-name').focus();

    await page.locator('.react-flow__node').filter({ hasText: '스텝-B' }).click();
    await expect(page.locator('#step-name')).toHaveValue('스텝-B');
    await expectStepPanelSettled(page);
    await expect(page.locator('#step-name')).not.toBeFocused();
  });
});

/** WD-1292 리뷰 후속: 정수 오류 reveal 재시도 중 다른 스텝을 고르면 새 스텝 칸으로 초점이 가지 않는다 */
test.describe('파이프라인 에디터 — 정수 오류 reveal 중 스텝 변경 (WD-1292)', () => {
  test('reveal 대상이 아닌 스텝으로 바꾸면 그 스텝의 오류 칸에 초점이 가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await grantPipelinePermissions(page);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
    await page.goto('/pipelines/new');

    // AI 분류 스텝 둘에 배치 크기 오류(1e)를 만든 뒤, 오류 없는 세 번째 스텝을 고른 상태로 둔다
    for (const name of ['AI-1', 'AI-2']) {
      await clickToolbarAddStep(page);
      await page.locator('#step-name').fill(name);
      await page.getByRole('combobox', { name: '스크립트 타입' }).click();
      await page.getByRole('option', { name: 'AI 분류', exact: true }).click();
      await page.getByRole('textbox', { name: '프롬프트' }).fill('분류하세요');
      await page.getByRole('button', { name: '컬럼 추가', exact: true }).click();
      await page.getByLabel('출력 컬럼명 1').fill('c');
      await page.locator('button').filter({ hasText: /^고급 설정$/ }).click();
      await page.getByLabel('배치 크기 (1~100)').fill('1e');
    }
    await clickToolbarAddStep(page);
    await page.locator('#step-name').fill('SQL-3');
    await expectStepPanelSettled(page);

    // 저장 클릭(reveal 대상 = 첫 오류 스텝 AI-1)과 AI-2 노드 클릭을 한 틱에 보낸다 — reveal 재시도 중 선택이 바뀐 경우
    await page.evaluate(() => {
      const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '저장');
      const ai2 = [...document.querySelectorAll<HTMLElement>('.react-flow__node')].find((n) => n.textContent?.includes('AI-2'));
      save?.click();
      ai2?.click();
    });
    await expect(page.locator('#step-name')).toHaveValue('AI-2');
    await expectStepPanelSettled(page);
    // 재시도(최대 30프레임)가 끝날 때까지 기다린 뒤에도 초점은 새 스텝의 오류 칸에 가 있지 않다
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          let n = 0;
          const tick = () => (++n > 40 ? resolve() : requestAnimationFrame(tick));
          tick();
        }),
    );
    await expect(page.getByLabel('배치 크기 (1~100)')).not.toBeFocused();
  });
});
