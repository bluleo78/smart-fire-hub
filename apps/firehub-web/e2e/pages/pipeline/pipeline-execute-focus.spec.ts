/**
 * 파이프라인 「실행」·「재실행」 버튼 초점 (WD-1980)
 *
 * 결함: 「실행」·「재실행」이 요청 중 네이티브 disabled 가 되어 키보드로 누른 초점이 body 로 떨어지고, 성공·실패 뒤에도 돌아오지 않았다.
 * 이제 aria-disabled 로 잠가 버튼이 초점을 지킨다. 초점 이동은 happy-dom 이 재지 못해 E2E 로 본다(@input).
 */

import type { Page } from '@playwright/test';

import { createExecutionDetail, createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitTwoFrames } from '../../fixtures/frames';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

const V1 = '2026-10-30T10:00:00.123456';
const EXECUTE_PATH = '/api/v1/pipelines/1/execute';
const STARTED_MESSAGE = '파이프라인 실행이 시작되었습니다.';
const DENIED_MESSAGE = '이 파이프라인을 실행할 권한이 없습니다.';
/** 실행 요청이 성공했을 때의 응답 — 편집기는 이 id 의 실행 상세를 이어서 조회한다 */
const STARTED = { id: 99, pipelineId: 1, status: 'RUNNING' };

/** 편집기 공용 모킹 위에 이 시험이 쓰는 것만 덮는다 — 수정 시각(V1)·스텝이 있는 상세, 저장(PUT), 새 실행 상세 조회 */
async function mockEditor(page: Page) {
  const steps = [createStep({ id: 11, name: 's1', scriptType: 'SQL', scriptContent: 'SELECT 1', stepOrder: 0 })];
  await setupPipelineEditorMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, updatedAt: V1, steps }));
  await mockApi(page, 'PUT', '/api/v1/pipelines/1', { updatedAt: '2026-10-30T10:00:01.111111' });
  await mockApi(
    page,
    'GET',
    '/api/v1/pipelines/1/executions/99',
    createExecutionDetail({ id: 99, pipelineId: 1, status: 'RUNNING', completedAt: null }),
  );
}

/** 헤더 「실행」 버튼 */
function runButton(page: Page) {
  return page.getByRole('button', { name: '실행', exact: true });
}

/** 수정 모드에서 이름을 바꾼 뒤 「실행」을 키보드로 눌러 「저장하지 않은 변경사항」 창을 연다 */
async function openDirtyExecuteDialog(page: Page) {
  await page.getByRole('button', { name: '수정' }).click();
  await page.getByLabel('파이프라인 이름').fill('renamed');
  const run = runButton(page);
  await run.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('파이프라인 실행 버튼 초점 (WD-1980)', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockEditor(page);
  });

  test('키보드로 「실행」을 누르면 요청 중·성공 뒤에도 초점이 「실행」에 남고, 요청 중 Enter 는 다시 보내지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const hold = await holdApi(page, 'POST', EXECUTE_PATH, 200, STARTED);
    await page.goto('/pipelines/1');

    const run = runButton(page);
    await run.press('Enter');
    await expect.poll(() => hold.requests.length).toBe(1);
    await expect(run).toBeFocused();
    await expect(run).toHaveAttribute('aria-disabled', 'true');

    await page.keyboard.press('Enter');
    await expectSingleHeldRequest(() => hold.requests.length);

    hold.release();
    await expect(page.getByText(STARTED_MESSAGE)).toBeVisible();
    await expect(run).not.toHaveAttribute('aria-disabled');
    await expect(run).toBeFocused();
    expect(hold.requests.length).toBe(1);
  });

  test('실행이 실패해도 초점이 「실행」에 남는다', async ({ authenticatedPage: page }) => {
    const hold = await holdApi(page, 'POST', EXECUTE_PATH, 403, { status: 403, message: DENIED_MESSAGE });
    await page.goto('/pipelines/1');

    const run = runButton(page);
    await run.press('Enter');
    await expect.poll(() => hold.requests.length).toBe(1);

    hold.release();
    await expect(page.getByText(DENIED_MESSAGE)).toBeVisible();
    await expect(run).not.toHaveAttribute('aria-disabled');
    await expect(run).toBeFocused();
  });

  test('저장하지 않은 변경이 있을 때 「저장 후 실행」 뒤에도 초점이 「실행」에 남는다', async ({
    authenticatedPage: page,
  }) => {
    const hold = await holdApi(page, 'POST', EXECUTE_PATH, 200, STARTED);
    await page.goto('/pipelines/1');

    const dialog = await openDirtyExecuteDialog(page);
    await dialog.getByRole('button', { name: '저장 후 실행' }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => hold.requests.length).toBe(1);
    // 저장이 끝나 조회 모드로 바뀐 상태 — 버튼이 다시 마운트되면 여기서 초점을 잃는다
    await expect(page.getByRole('button', { name: '수정' })).toBeVisible();
    await expect(runButton(page)).toBeFocused();

    hold.release();
    await expect(page.getByText(STARTED_MESSAGE)).toBeVisible();
    await expect(runButton(page)).toBeFocused();
  });

  test('「저장 후 실행」의 저장 중에 Enter 를 다시 쳐도 확인 창이 열리지 않고 실행은 한 번이다', async ({
    authenticatedPage: page,
  }) => {
    const save = await holdApi(page, 'PUT', '/api/v1/pipelines/1', 200, { updatedAt: '2026-10-30T10:00:01.111111' });
    const exec = await holdApi(page, 'POST', EXECUTE_PATH, 200, STARTED);
    await page.goto('/pipelines/1');

    const dialog = await openDirtyExecuteDialog(page);
    await dialog.getByRole('button', { name: '저장 후 실행' }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => save.requests.length).toBe(1);
    const run = runButton(page);
    await expect(run).toBeFocused();

    // 저장이 도는 동안의 두 번째 Enter — 창이 열리면 저장이 끝난 뒤에도 낡은 문구로 남아 실행이 한 번 더 나갈 수 있다
    await page.keyboard.press('Enter');
    // 창이 열린다면 그려질 틈을 준 뒤에 없음을 본다(바로 보면 열리기 전이라 헛통과한다)
    await waitTwoFrames(page);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(run).toHaveAttribute('aria-disabled', 'true');

    save.release();
    await expectSingleHeldRequest(() => exec.requests.length);
    exec.release();
    await expect(page.getByText(STARTED_MESSAGE)).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(run).toBeFocused();
    expect(exec.requests.length).toBe(1);
  });

  test('확인 창을 취소하면 초점이 「실행」으로 돌아온다', async ({ authenticatedPage: page }) => {
    await page.goto('/pipelines/1');

    const dialog = await openDirtyExecuteDialog(page);
    await dialog.getByRole('button', { name: '취소' }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(runButton(page)).toBeFocused();
  });
});

/** 실행 상세 머리글의 「재실행」 버튼 — 접근 이름은 실제 동작을 말한다(WD-418) */
function rerunButton(page: Page) {
  return page.getByRole('button', { name: '현재 설정으로 다시 실행' });
}

/**
 * 끝난(FAILED) 실행 2번의 상세를 모킹한다. createdAt 이 파이프라인 수정 시각(V1)보다 앞이면
 * 「파이프라인이 수정되었습니다」 확인 창을 거치고, 뒤면 바로 재실행한다(WD-418).
 */
async function mockFailedExecution(page: Page, createdAt: string) {
  await mockApi(
    page,
    'GET',
    '/api/v1/pipelines/1/executions/2',
    createExecutionDetail({ id: 2, pipelineId: 1, status: 'FAILED', createdAt }),
  );
}

test.describe('파이프라인 재실행 버튼 초점 (WD-1980)', { tag: '@input' }, () => {
  const AFTER_V1 = '2026-10-31T10:00:00';
  const BEFORE_V1 = '2026-10-29T10:00:00';

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockEditor(page);
  });

  /** 키보드로 「재실행」을 누른 뒤 확인 창이 열릴 때까지 기다린다 */
  async function openRerunDialog(page: Page) {
    await rerunButton(page).press('Enter');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    return dialog;
  }

  /** 새 실행(99) 화면으로 옮겨 갔고 초점이 그 화면 제목에 있는지 본다 */
  async function expectMovedToNewExecution(page: Page) {
    await expect(page).toHaveURL(/\/pipelines\/1\/executions\/99$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  }

  test('키보드로 「재실행」을 누르면 요청 중에는 초점이 남고, 새 실행 화면에서는 제목으로 옮겨 간다', async ({
    authenticatedPage: page,
  }) => {
    await mockFailedExecution(page, AFTER_V1);
    const hold = await holdApi(page, 'POST', EXECUTE_PATH, 200, STARTED);
    await page.goto('/pipelines/1/executions/2');

    const rerun = rerunButton(page);
    await rerun.press('Enter');
    await expect.poll(() => hold.requests.length).toBe(1);
    await expect(rerun).toBeFocused();
    await expect(rerun).toHaveAttribute('aria-disabled', 'true');

    await page.keyboard.press('Enter');
    await expectSingleHeldRequest(() => hold.requests.length);

    hold.release();
    await expectMovedToNewExecution(page);
  });

  test('재실행이 실패하면 초점이 「재실행」에 남는다', async ({ authenticatedPage: page }) => {
    await mockFailedExecution(page, AFTER_V1);
    const hold = await holdApi(page, 'POST', EXECUTE_PATH, 403, { status: 403, message: DENIED_MESSAGE });
    await page.goto('/pipelines/1/executions/2');

    const rerun = rerunButton(page);
    await rerun.press('Enter');
    await expect.poll(() => hold.requests.length).toBe(1);

    hold.release();
    await expect(page.getByText(DENIED_MESSAGE)).toBeVisible();
    await expect(rerun).not.toHaveAttribute('aria-disabled');
    await expect(rerun).toBeFocused();
  });

  test('실행 뒤 파이프라인이 바뀌었으면 확인 창에서 확정한 뒤에도, 취소한 뒤에도 초점이 「재실행」으로 돌아온다', async ({
    authenticatedPage: page,
  }) => {
    await mockFailedExecution(page, BEFORE_V1);
    const hold = await holdApi(page, 'POST', EXECUTE_PATH, 200, STARTED);
    await page.goto('/pipelines/1/executions/2');
    const rerun = rerunButton(page);

    const first = await openRerunDialog(page);
    await first.getByRole('button', { name: '취소' }).press('Enter');
    await expect(first).toHaveCount(0);
    await expect(rerun).toBeFocused();

    const second = await openRerunDialog(page);
    await second.getByRole('button', { name: '현재 설정으로 실행' }).press('Enter');
    await expect(second).toHaveCount(0);
    await expect.poll(() => hold.requests.length).toBe(1);
    await expect(rerun).toBeFocused();

    hold.release();
    await expectMovedToNewExecution(page);
  });

  test('확인 창에서 확정했을 때 응답이 바로 와도 새 실행 화면의 제목으로 초점이 옮겨 간다', async ({
    authenticatedPage: page,
  }) => {
    await mockFailedExecution(page, BEFORE_V1);
    await mockApi(page, 'POST', EXECUTE_PATH, STARTED);
    await page.goto('/pipelines/1/executions/2');

    const dialog = await openRerunDialog(page);
    await dialog.getByRole('button', { name: '현재 설정으로 실행' }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expectMovedToNewExecution(page);
  });
});
