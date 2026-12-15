/**
 * pipelineEditorReducer — ADD_STEP_AFTER 캔버스 반영 E2E 테스트
 *
 * 리듀서·패널 쪽 검증(의존 관계 복원, 스텝 추가 시 패널 열림, 스텝 참조 버튼의 조상 한정, 다음 스텝 추가의 의존·선택)은
 * vitest(PipelineEditorPage.step-delete.test.tsx, hooks/pipelineEditorReducer.test.ts)로 옮겼다.
 * 여기에는 노드·엣지 DOM 개수와 새 스텝의 배치(겹치지 않음)처럼 happy-dom 이 재지 못하는 캔버스 기하만 남긴다.
 */

import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickToolbarAddStep, grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

test.describe('pipelineEditorReducer — 다음 스텝 추가 (ADD_STEP_AFTER)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  /**
   * 노드 카드의 「다음 스텝 추가」(ADD_STEP_AFTER)를 누르면 의존 스텝이 생기고 엣지로 이어지는지 검증한다.
   * (WD-614 이전에는 모호한 /스텝 추가/ locator 가 우연히 이 버튼을 눌러 왔으므로, 의도를 드러내는 테스트로 분리했다)
   */
  test('노드의 다음 스텝 추가 클릭 시 엣지로 이어지고 새 스텝이 선행 스텝 오른쪽에 겹치지 않게 놓인다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });

    await page.goto('/pipelines/new');

    // 툴바 「스텝 추가」로 첫 스텝 생성(ADD_STEP 은 엣지를 만들지 않는다)
    await clickToolbarAddStep(page);
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);

    // 첫 노드 카드 안의 「다음 스텝 추가」로 범위를 좁혀 ADD_STEP_AFTER dispatch
    await page
      .locator('.react-flow__node')
      .first()
      .getByRole('button', { name: '다음 스텝 추가' })
      .click();

    // 새 스텝이 생기고 선행 스텝과 엣지 1개로 이어져야 한다
    const nodes = page.locator('.react-flow__node');
    await expect(nodes).toHaveCount(2);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);

    // 새 스텝은 선행 스텝 오른쪽에 놓인다 — 겹치지 않음(ADD_STEP_AFTER 의 x 오프셋)
    const first = await nodes.nth(0).boundingBox();
    const second = await nodes.nth(1).boundingBox();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (first && second) expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);

    // 이어진 두 스텝도 자동 정렬(AUTO_LAYOUT 의 의존 엣지 경로) 뒤 그대로 남는다
    await page.getByRole('button', { name: '자동 정렬' }).click();
    await expect(nodes).toHaveCount(2);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  });
});
