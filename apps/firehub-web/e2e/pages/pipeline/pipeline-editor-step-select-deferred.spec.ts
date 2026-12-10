/**
 * 파이프라인 에디터 — 스텝 선택 시 설정 패널 지연 렌더 E2E (WD-1292)
 *
 * 스텝 클릭 때 캔버스 강조는 즉시 커밋하고 큰 설정 패널은 지연 값(useDeferredValue)으로 뒤따라 그린다.
 * 지연이 사용자에게 새지 않아야 한다 — 빠르게 연속 클릭한 뒤 타이핑이 옳은 스텝에 들어가고, 패널이 따라잡으면
 * inert·aria-busy 가 풀리며, 스텝 추가 직후 포커스는 새 스텝 이름 칸으로 간다.
 */

import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickToolbarAddStep, expectStepPanelSettled, grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

const steps = [
  createStep({ id: 1, name: '스텝-A', stepOrder: 0, dependsOnStepNames: [] }),
  createStep({ id: 2, name: '스텝-B', stepOrder: 1, dependsOnStepNames: ['스텝-A'] }),
];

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
});
