/**
 * 파이프라인 에디터 — 스텝 설정 패널의 포커스·키보드 E2E (@input)
 *
 * 브라우저가 필요 없는 검증(이름·설명 편집, 닫기·삭제 확인 문구, 출력 컬럼 휴지통 이름, 저장 버튼 상태, 배치 크기 오류·저장 본문,
 * 이름 없는 스텝 표기, 입력 데이터셋 후보·칩)은 vitest 로 옮겼다(WD-1439) — src/pages/pipeline/PipelineEditorPage.step-config.test.tsx.
 * 여기에는 happy-dom 이 거짓 통과하는 포커스 이동·복원·키보드 탐색만 남긴다.
 */

import type { Locator, Page } from '@playwright/test';

import { createDataset } from '../../factories/dataset.factory';
import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickToolbarAddStep, expectStepPanelSettled, grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

/** 툴바로 스텝을 추가하고 이름·타입(AI 분류)을 정한다 */
async function addAiClassifyStep(page: Page, name: string) {
  await clickToolbarAddStep(page);
  await page.locator('#step-name').fill(name);
  await page.getByRole('combobox', { name: '스크립트 타입' }).click();
  await page.getByRole('option', { name: 'AI 분류', exact: true }).click();
}

/** 저장 가능한 AI 분류 스텝(프롬프트·출력 컬럼)을 만들고 고급 설정까지 연다 */
async function addConfiguredAiClassifyStep(page: Page) {
  await addAiClassifyStep(page, 'AI 스텝');
  await page.getByRole('textbox', { name: '프롬프트' }).fill('감성을 분류하세요');
  await page.getByRole('button', { name: '컬럼 추가', exact: true }).click();
  await page.getByLabel('출력 컬럼명 1').fill('sentiment');
  await page.locator('button').filter({ hasText: /^고급 설정$/ }).click();
}

test.describe('파이프라인 에디터 — 스텝 설정 포커스·키보드', { tag: '@input' }, () => {
  // 추가·삭제·생성 경로·실행·수정 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 파이프라인 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  async function setupNewEditorMocks(page: import('@playwright/test').Page) {
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });
  }

  /** 스텝 count 개를 만들고 index 번째 노드를 눌러 패널을 연다 — 그 노드 locator 를 돌려준다 (WD-1044) */
  async function openStepNode(page: Page, count: number, index: number) {
    await setupNewEditorMocks(page);
    await page.goto('/pipelines/new');
    for (let i = 0; i < count; i++) await clickToolbarAddStep(page);
    await expect(page.locator('.react-flow__node')).toHaveCount(count);
    const node = page.locator('.react-flow__node').nth(index);
    await node.click();
    await expectStepPanelSettled(page);
    return node;
  }

  test('닫기 버튼을 Enter 로 눌러 패널을 닫으면 초점이 그 스텝 노드로 돌아간다 (WD-1044)', async ({
    authenticatedPage: page,
  }) => {
    // 스텝 2개 — 여럿 중 「연 노드」로 돌아가는지 보기 위해 두 번째 노드로 연다
    const node = await openStepNode(page, 2, 1);
    await page.getByRole('button', { name: '스텝 설정 패널 닫기' }).focus();
    await page.keyboard.press('Enter');
    await expect(node).toBeFocused();
  });

  test('닫기 버튼을 클릭해 패널을 닫아도 초점이 그 스텝 노드로 돌아간다 (WD-1044)', async ({
    authenticatedPage: page,
  }) => {
    const node = await openStepNode(page, 2, 0);
    await page.getByRole('button', { name: '스텝 설정 패널 닫기' }).click();
    await expect(node).toBeFocused();
  });

  test('닫은 직후 초점이 이미 다른 컨트롤로 옮겨졌으면 노드가 그것을 빼앗지 않는다 (WD-1044)', async ({
    authenticatedPage: page,
  }) => {
    const node = await openStepNode(page, 1, 0);
    const nameInput = page.getByPlaceholder(/파이프라인 이름|이름 입력/).first();
    const closeButton = page.getByRole('button', { name: '스텝 설정 패널 닫기' });

    // 닫기 클릭 직후 같은 틱(다음 프레임 전)에 이름 칸으로 초점을 옮긴다
    const nameHandle = await nameInput.elementHandle();
    await closeButton.evaluate((close, name) => {
      (close as HTMLElement).click();
      (name as HTMLElement | null)?.focus();
    }, nameHandle);
    // 복귀 시도 상한(500ms)이 다 지나도록 기다려야 「빼앗지 않음」을 증명할 수 있어 고정 대기를 쓴다
    await page.waitForTimeout(600);

    await expect(nameInput).toBeFocused();
    await expect(node).not.toBeFocused();
  });

  test('닫은 첫 프레임에 노드가 아직 없다가 생겨도 초점이 그 노드로 간다 (WD-1051)', async ({
    authenticatedPage: page,
  }) => {
    const node = await openStepNode(page, 2, 1);
    const closeButton = page.getByRole('button', { name: '스텝 설정 패널 닫기' });
    const nodeHandle = await node.elementHandle();

    // 닫기 클릭 직후 노드를 떼었다가 150ms 뒤 같은 자리에 다시 붙인다 — 캔버스가 노드를 다시 만드는 늦은 생성을 흉내 낸다
    await closeButton.evaluate((close, nodeEl) => {
      const el = nodeEl as HTMLElement;
      const parent = el.parentNode as Node;
      const next = el.nextSibling;
      (close as HTMLElement).click();
      el.remove();
      setTimeout(() => parent.insertBefore(el, next), 150);
    }, nodeHandle);

    await expect(node).toBeFocused();
  });

  /** 버튼을 누른다 — keyboard 면 focus+Enter, 아니면 마우스 클릭 (WD-1051) */
  async function press(page: Page, button: Locator, keyboard: boolean) {
    if (keyboard) {
      await button.focus();
      await page.keyboard.press('Enter');
    } else {
      await button.click();
    }
  }

  /** 패널의 「스텝 삭제」 버튼 (WD-1051) */
  function panelDeleteButton(page: Page) {
    return page.getByTestId('step-config-panel').getByRole('button', { name: '스텝 삭제', exact: true });
  }

  /** 패널의 「스텝 삭제」를 눌러 확인 창을 연다 (WD-1051) */
  async function openDeleteConfirm(page: Page, keyboard: boolean) {
    await press(page, panelDeleteButton(page), keyboard);
    await expect(page.getByRole('alertdialog')).toBeVisible();
  }

  /** 확인 창에서 「삭제」·「취소」를 누른다 (WD-1051) */
  async function answerDeleteConfirm(page: Page, name: '삭제' | '취소', keyboard: boolean) {
    await press(page, page.getByRole('alertdialog').getByRole('button', { name, exact: true }), keyboard);
  }

  /** 지금 캔버스 노드들의 data-id(tempId)를 순서대로 읽는다 (WD-1051) */
  async function nodeIds(page: Page) {
    return page.locator('.react-flow__node').evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));
  }

  test('가운데 스텝을 삭제하면 초점이 다음 노드로 간다 (WD-1051)', async ({ authenticatedPage: page }) => {
    await openStepNode(page, 3, 1);
    const ids = await nodeIds(page);
    await openDeleteConfirm(page, true);
    await answerDeleteConfirm(page, '삭제', true);

    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await expect(page.locator(`.react-flow__node[data-id="${ids[2]}"]`)).toBeFocused();
  });

  test('마지막 스텝을 삭제하면 초점이 앞 노드로 간다 (WD-1051)', async ({ authenticatedPage: page }) => {
    await openStepNode(page, 2, 1);
    const ids = await nodeIds(page);
    await openDeleteConfirm(page, false);
    await answerDeleteConfirm(page, '삭제', false);

    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await expect(page.locator(`.react-flow__node[data-id="${ids[0]}"]`)).toBeFocused();
  });

  test('하나뿐인 스텝을 삭제하면 초점이 「스텝 추가」로 간다 (WD-1051)', async ({ authenticatedPage: page }) => {
    await openStepNode(page, 1, 0);
    await openDeleteConfirm(page, true);
    await answerDeleteConfirm(page, '삭제', true);

    await expect(page.locator('.react-flow__node')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '스텝 추가', exact: true })).toBeFocused();
  });

  test('삭제 확인을 취소하면 초점이 「스텝 삭제」 버튼으로 돌아간다 (WD-1051)', async ({ authenticatedPage: page }) => {
    await openStepNode(page, 2, 1);
    await openDeleteConfirm(page, true);
    await answerDeleteConfirm(page, '취소', false);

    // 확인 창이 닫히고 스텝이 그대로인 것은 vitest(PipelineEditorPage.step-config.test.tsx)가 본다 — 여기서는 초점만 본다
    // 취소는 공용 복귀 그대로 — 초점이 창을 연 「스텝 삭제」 버튼으로 돌아간다(삭제 때만 복귀를 막는다)
    await expect(panelDeleteButton(page)).toBeFocused();
  });


  /** 이름 입력 칸 — 헤더 */
  const pipelineNameInput = (page: Page) => page.getByPlaceholder(/파이프라인 이름|이름 입력/).first();

  test('배치 크기 오류로 저장이 막히면 초점이 배치 크기 칸으로 가고, 접어 둔 칸이면 다시 펴며 간다 (WD-906)', async ({
    authenticatedPage: page,
  }) => {
    await setupNewEditorMocks(page);
    await page.goto('/pipelines/new');
    await addConfiguredAiClassifyStep(page);
    await pipelineNameInput(page).fill('배치 저장 차단');

    const batch = page.getByLabel('배치 크기 (1~100)');
    await batch.fill('1e');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.getByText('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toBeVisible();
    await expect(batch).toBeFocused();

    // 고급 설정을 접으면 칸이 사라진다 — 다시 저장하면 차단이 절을 펴고 그 칸으로 초점을 옮긴다
    await page.locator('button').filter({ hasText: /^고급 설정$/ }).click();
    await expect(batch).toHaveCount(0);
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(batch).toHaveValue('1e');
    await expect(batch).toBeFocused();
  });

  // WD-1231 — 선택 해제 버튼이 트리거(콤보박스) 안에 있어 키보드·보조기기로 따로 닿지 않았다.
  // 칩은 트리거 밖 목록의 실제 버튼이어야 한다. 요약 글·누르면 payload 에서 빠지는 것은 vitest 가 보고, 여기서는 Tab 도달만 본다.
  test('입력 데이터셋 칩의 선택 해제가 콤보박스에서 Tab 한 번으로 닿고 Space 로 지워진다 (WD-1231)', async ({
    authenticatedPage: page,
  }) => {
    const detail = createPipelineDetail({
      id: 1,
      steps: [
        createStep({ id: 1, name: '추출', outputDatasetId: 20, outputDatasetName: '중간' }),
        createStep({
          id: 2,
          name: '변환',
          stepOrder: 1,
          outputDatasetId: 30,
          outputDatasetName: '최종',
          dependsOnStepNames: ['추출'],
          inputDatasetIds: [10, 20],
        }),
      ],
    });
    await mockApi(page, 'GET', '/api/v1/pipelines/1', detail);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
    await mockApi(
      page,
      'GET',
      '/api/v1/datasets',
      createPageResponse(
        [
          createDataset({ id: 10, name: '원본', tableName: 't_src' }),
          createDataset({ id: 20, name: '중간', tableName: 't_mid' }),
          createDataset({ id: 30, name: '최종', tableName: 't_out' }),
        ],
        { size: 1000 },
      ),
    );
    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    await page.locator('.react-flow__node').filter({ hasText: '변환' }).click();
    const panel = page.getByTestId('step-config-panel');

    const combobox = panel.getByRole('combobox', { name: '입력 데이터셋', exact: true });
    await expect(combobox).toHaveText('데이터셋 2개 선택됨');

    // 콤보박스에서 Tab 한 번이면 첫 해제 버튼에 닿는다 — 칩이 트리거 밖 실제 버튼이기 때문이다.
    await combobox.focus();
    await page.keyboard.press('Tab');
    const firstRemove = panel.getByRole('button', { name: '[스텝1] 중간 선택 해제' });
    await expect(firstRemove).toBeFocused();
    await page.keyboard.press('Space');

    await expect(combobox).toHaveText('데이터셋 1개 선택됨');
    await expect(panel.getByRole('button', { name: '[스텝1] 중간 선택 해제' })).toHaveCount(0);
  });
});
