/**
 * 파이프라인 「실행」·「재실행」·「실행 취소」 버튼 초점 (WD-1980·WD-2020)
 *
 * 결함: 「실행」·「재실행」이 요청 중 네이티브 disabled 가 되어 키보드로 누른 초점이 body 로 떨어지고, 성공·실패 뒤에도 돌아오지 않았다.
 * 이제 aria-disabled 로 잠가 버튼이 초점을 지킨다. 초점 이동은 happy-dom 이 재지 못해 E2E 로 본다(@input).
 */

import type { Locator, Page } from '@playwright/test';

import {
  createExecution,
  createExecutionDetail,
  createPipelineDetail,
  createStep,
} from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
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

/**
 * 탭 패널에 초점을 둔 채 버튼을 누른다 — macOS Safari 는 마우스로 누른 버튼 대신 초점을 받을 수 있는 가장 가까운 조상(탭 패널)에 초점을 준다.
 */
async function clickWithPanelFocused(button: Locator) {
  await expect(button).toBeVisible();
  await button.evaluate((el: HTMLButtonElement) => {
    el.closest<HTMLElement>('[role="tabpanel"]')!.focus();
    el.click();
  });
}

/** 초점을 옮기지 않고 누른다 — macOS Safari 는 마우스 클릭이 버튼에 초점을 주지 않는다. 앞서 있던 초점도 비운다 */
async function clickWithoutFocus(button: Locator) {
  await expect(button).toBeVisible();
  await button.evaluate((el: HTMLButtonElement) => {
    (document.activeElement as HTMLElement | null)?.blur();
    el.click();
  });
}

/**
 * Enter 를 떼지 않은 채 요청이 끝난 뒤에도 키 반복이 들어오는 상황 — 초점이 버튼에 남으므로 막지 않으면 실행이 또 나간다.
 * 요청이 실패·성공해 잠금이 풀린 버튼에 반복 keydown(두 번째 down 부터 repeat=true)을 보내고 요청이 1회인지 본다.
 */
async function expectEnterRepeatIgnored(page: Page, button: Locator, hold: Awaited<ReturnType<typeof holdApi>>) {
  await button.focus();
  await page.keyboard.down('Enter');
  await expect.poll(() => hold.requests.length).toBe(1);
  hold.release();
  await expect(page.locator('[data-sonner-toast]')).toBeVisible();
  await expect(button).not.toHaveAttribute('aria-disabled');
  await expect(button).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await expectSingleHeldRequest(() => hold.requests.length, '누르고 있는 Enter 는 실행을 다시 보내지 않아야 한다');
  await page.keyboard.up('Enter');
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

  test('Enter 를 누른 채로 있어도(키 반복) 실행은 한 번만 나간다', async ({ authenticatedPage: page }) => {
    const hold = await holdApi(page, 'POST', EXECUTE_PATH, 200, STARTED);
    await page.goto('/pipelines/1');
    await expectEnterRepeatIgnored(page, runButton(page), hold);
  });

  test('초점을 주지 않는 클릭(macOS Safari)으로 연 확인 창도 취소하면 초점이 「실행」으로 간다', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    await page.getByLabel('파이프라인 이름').fill('renamed');

    await clickWithoutFocus(runButton(page));
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(runButton(page)).toBeFocused();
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

  test('Enter 를 누른 채로 있어도(키 반복) 재실행은 한 번만 나간다', async ({ authenticatedPage: page }) => {
    await mockFailedExecution(page, AFTER_V1);
    // 실패 응답이라야 화면을 떠나지 않고 잠금이 풀린 버튼이 초점을 지닌 채 남는다
    const hold = await holdApi(page, 'POST', EXECUTE_PATH, 403, { status: 403, message: DENIED_MESSAGE });
    await page.goto('/pipelines/1/executions/2');
    await expectEnterRepeatIgnored(page, rerunButton(page), hold);
  });

  test('초점을 주지 않는 클릭(macOS Safari)으로 연 확인 창도 취소하면 초점이 「재실행」으로 간다', async ({
    authenticatedPage: page,
  }) => {
    await mockFailedExecution(page, BEFORE_V1);
    await page.goto('/pipelines/1/executions/2');

    await clickWithoutFocus(rerunButton(page));
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rerunButton(page)).toBeFocused();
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

test.describe('실행 이력 행의 취소 초점 (WD-2020)', { tag: '@input' }, () => {
  const LIST_PATH = '/api/v1/pipelines/1/executions';
  const CANCEL_PATH = '/api/v1/pipelines/1/executions/2/cancel';
  const REQUESTED_AT = '2026-10-31T10:00:30';
  /** 목록 폴링(5초) 한 번을 기다려야 하는 확인의 시간 */
  const POLL = { timeout: 10_000 };

  /** 실행 이력 목록(2번 한 행)을 갈아 끼운다 — 나중에 등록한 모킹이 먼저 받는다 */
  async function mockList(page: Page, overrides: Parameters<typeof createExecution>[0] = {}) {
    const row = createExecution({ id: 2, pipelineId: 1, status: 'RUNNING', completedAt: null, ...overrides });
    await mockApi(page, 'GET', LIST_PATH, createPageResponse([row]));
  }

  const rowCancel = (page: Page) => page.getByRole('button', { name: '실행 #2 실행 취소' });
  const rowLink = (page: Page) => page.getByRole('link', { name: '2', exact: true });

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockEditor(page);
    await mockList(page);
    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(rowCancel(page)).toBeVisible();
  });

  test('확정 뒤 초점이 행 버튼에 남고, 실행이 끝나면 그 행의 번호 링크로 간다', async ({ authenticatedPage: page }) => {
    const hold = await holdApi(page, 'POST', CANCEL_PATH, 202, {
      executionId: 2,
      status: 'RUNNING',
      cancelRequestedAt: REQUESTED_AT,
    });
    await rowCancel(page).press('Enter');
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '실행 취소' }).press('Enter');
    await expect(dialog).toHaveCount(0);

    const cancelling = page.getByRole('button', { name: '실행 #2 취소 중' });
    await expect(cancelling).toBeFocused();
    await expect(cancelling).toHaveAttribute('aria-disabled', 'true');
    // 잠긴 버튼의 Enter 는 확인 창을 다시 열지 않는다
    await page.keyboard.press('Enter');
    await waitTwoFrames(page);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await mockList(page, { cancelRequestedAt: REQUESTED_AT });
    hold.release();
    const requested = page.getByRole('button', { name: '실행 #2 취소 요청됨' });
    await expect(requested).toBeFocused();
    await expect(requested).toHaveAttribute('aria-disabled', 'true');

    await mockList(page, { status: 'CANCELLED', completedAt: '2026-10-31T10:01:00', cancelRequestedAt: REQUESTED_AT });
    await expect(rowLink(page)).toBeFocused(POLL);
    await expect(page).toHaveURL(/\/pipelines\/1$/);
    expect(hold.requests.length).toBe(1);
  });

  test('취소가 실패하면 초점이 「실행 취소」에 남고 잠금이 풀린다', async ({ authenticatedPage: page }) => {
    const message = '이미 종료된 실행은 취소할 수 없습니다.';
    const hold = await holdApi(page, 'POST', CANCEL_PATH, 409, { status: 409, message });
    await rowCancel(page).press('Enter');
    await page.getByRole('alertdialog').getByRole('button', { name: '실행 취소' }).press('Enter');
    await expect.poll(() => hold.requests.length).toBe(1);

    hold.release();
    await expect(page.getByText(message)).toBeVisible();
    await expect(rowCancel(page)).not.toHaveAttribute('aria-disabled');
    await expect(rowCancel(page)).toBeFocused();
  });

  test('초점을 주지 않는 클릭(macOS Safari)으로 연 확인 창을 닫으면 초점이 누른 행 버튼으로 간다', async ({
    authenticatedPage: page,
  }) => {
    await clickWithoutFocus(rowCancel(page));
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '계속 실행' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rowCancel(page)).toBeFocused();
  });

  test('초점이 탭 패널에 있는 채(macOS Safari 클릭) 연 확인 창을 닫아도 초점이 누른 행 버튼으로 간다', async ({
    authenticatedPage: page,
  }) => {
    await clickWithPanelFocused(rowCancel(page));
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '계속 실행' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rowCancel(page)).toBeFocused();
  });

  test('이미 끝난 실행이라 취소가 거절되면(409) 목록을 다시 읽어 버튼이 사라지고 초점이 번호 링크로 간다', async ({
    authenticatedPage: page,
  }) => {
    const message = '이미 종료된 실행은 취소할 수 없습니다.';
    const hold = await holdApi(page, 'POST', CANCEL_PATH, 409, { status: 409, message });
    await rowCancel(page).press('Enter');
    await page.getByRole('alertdialog').getByRole('button', { name: '실행 취소' }).press('Enter');
    await expect.poll(() => hold.requests.length).toBe(1);

    await mockList(page, { status: 'COMPLETED', completedAt: '2026-10-31T10:01:00' });
    hold.release();
    await expect(page.getByText(message)).toBeVisible();
    await expect(rowCancel(page)).toHaveCount(0);
    await expect(rowLink(page)).toBeFocused();
  });

  test('확인 창이 열린 사이 실행이 끝나면, 창을 닫은 뒤 초점이 번호 링크로 간다', async ({
    authenticatedPage: page,
  }) => {
    await rowCancel(page).press('Enter');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await mockList(page, { status: 'COMPLETED', completedAt: '2026-10-31T10:01:00' });
    // 창 뒤의 표는 접근성 트리에서 빠져 있어 숨은 것까지 찾는다
    await expect(page.getByRole('button', { name: '실행 #2 실행 취소', includeHidden: true })).toHaveCount(0, POLL);

    await dialog.getByRole('button', { name: '계속 실행' }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(rowLink(page)).toBeFocused();
  });

  test('다른 곳에 초점이 있으면 실행이 끝나도 초점을 빼앗지 않는다', async ({ authenticatedPage: page }) => {
    const back = page.getByRole('link', { name: '파이프라인 목록으로', exact: true });
    await rowCancel(page).focus();
    await back.focus();
    await mockList(page, { status: 'COMPLETED', completedAt: '2026-10-31T10:01:00' });
    await expect(rowCancel(page)).toHaveCount(0, POLL);
    await expect(back).toBeFocused();
  });
});

test.describe('실행 상세를 옮길 때의 취소 확인 창 (WD-2020)', { tag: '@input' }, () => {
  test('확인 창을 연 채 뒤로 가면 창이 닫히고 초점이 화면 제목에 있다', async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockEditor(page);
    for (const id of [2, 3]) {
      await mockApi(
        page,
        'GET',
        `/api/v1/pipelines/1/executions/${id}`,
        // 두 상세는 생김새가 같아, 실행자 이름으로 어느 화면이 그려졌는지 가른다
        createExecutionDetail({ id, pipelineId: 1, status: 'RUNNING', completedAt: null, executedBy: `runner-${id}` }),
      );
    }
    const cancel = await holdApi(page, 'POST', '/api/v1/pipelines/1/executions/2/cancel', 202, {});
    await page.goto('/pipelines/1/executions/3');
    await expect(page.getByRole('button', { name: '실행 취소', exact: true })).toBeVisible();
    // 같은 문서 안에서 2번 상세로 옮긴다 — 뒤로 가기가 앱 안 이동이 된다
    await page.evaluate(() => {
      window.history.pushState(null, '', '/pipelines/1/executions/2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    // 주소는 바로 바뀌어도 화면은 늦게 그려진다 — 2번 화면을 보고 누른다
    await expect(page.getByText('runner-2')).toBeVisible();
    await page.getByRole('button', { name: '실행 취소', exact: true }).press('Enter');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('실행 #2');

    await page.goBack();
    await expect(page).toHaveURL(/\/executions\/3$/);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    expect(cancel.requests.length).toBe(0);
  });
});

test.describe('파이프라인 실행 취소 버튼 초점 (WD-1980)', { tag: '@input' }, () => {
  const CANCEL_PATH = '/api/v1/pipelines/1/executions/2/cancel';
  const REQUESTED_AT = '2026-10-31T10:00:30';

  /** 실행 2번의 상세 응답을 갈아 끼운다 — 나중에 등록한 모킹이 먼저 받아, 다음 폴링(3초)부터 새 상태가 보인다 */
  async function mockExecution(page: Page, overrides: Parameters<typeof createExecutionDetail>[0]) {
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines/1/executions/2',
      createExecutionDetail({ id: 2, pipelineId: 1, status: 'RUNNING', completedAt: null, ...overrides }),
    );
  }

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockEditor(page);
    await mockExecution(page, {});
    await page.goto('/pipelines/1/executions/2');
  });

  /** 키보드로 「실행 취소」를 눌러 확인 창을 연다 */
  async function openCancelDialog(page: Page) {
    await page.getByRole('button', { name: '실행 취소', exact: true }).press('Enter');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test('취소를 요청하는 동안 초점이 버튼에 남고, 실행이 끝나 버튼이 사라지면 화면 제목으로 옮겨 간다', async ({
    authenticatedPage: page,
  }) => {
    const hold = await holdApi(page, 'POST', CANCEL_PATH, 202, {
      executionId: 2,
      status: 'RUNNING',
      cancelRequestedAt: REQUESTED_AT,
    });
    const dialog = await openCancelDialog(page);
    await dialog.getByRole('button', { name: '실행 취소' }).press('Enter');
    await expect(dialog).toHaveCount(0);

    const cancelling = page.getByRole('button', { name: '취소 중…' });
    await expect(cancelling).toBeFocused();
    await expect(cancelling).toHaveAttribute('aria-disabled', 'true');
    // 잠긴 버튼의 Enter 는 확인 창을 다시 열지 않는다
    await page.keyboard.press('Enter');
    await waitTwoFrames(page);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await mockExecution(page, { cancelRequestedAt: REQUESTED_AT });
    hold.release();
    const requested = page.getByRole('button', { name: '취소 요청됨' });
    await expect(requested).toBeFocused();
    await expect(requested).toHaveAttribute('aria-disabled', 'true');

    await mockExecution(page, { status: 'CANCELLED', completedAt: '2026-10-31T10:01:00', cancelRequestedAt: REQUESTED_AT });
    await expect(rerunButton(page)).toBeVisible();
    // 「재실행」으로 옮기면 그 순간 누른 Enter 가 새 실행을 보낸다 — 눌러도 아무 일이 없는 제목이어야 한다
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    expect(hold.requests.length).toBe(1);
  });

  test('취소 확인 창이 열린 사이 실행이 끝나면, 창을 닫은 뒤 초점이 화면 제목으로 간다', async ({
    authenticatedPage: page,
  }) => {
    const dialog = await openCancelDialog(page);
    await mockExecution(page, { status: 'COMPLETED', completedAt: '2026-10-31T10:01:00' });
    // 창 뒤의 버튼은 접근성 트리에서 빠져 있어 숨은 것까지 찾는다
    await expect(page.getByRole('button', { name: '현재 설정으로 다시 실행', includeHidden: true })).toBeAttached();

    await dialog.getByRole('button', { name: '계속 실행' }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  });

  test('초점을 주지 않는 클릭(macOS Safari)으로 연 취소 확인 창도 닫으면 초점이 「실행 취소」로 간다', async ({
    authenticatedPage: page,
  }) => {
    const cancel = page.getByRole('button', { name: '실행 취소', exact: true });
    await clickWithoutFocus(cancel);
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '계속 실행' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(cancel).toBeFocused();
  });

  test('다른 곳에 초점이 있으면 실행이 끝나도 초점을 빼앗지 않는다', async ({ authenticatedPage: page }) => {
    const back = page.getByRole('link', { name: '파이프라인 목록으로', exact: true });
    await expect(page.getByRole('button', { name: '실행 취소', exact: true })).toBeVisible();
    await back.focus();
    await mockExecution(page, { status: 'COMPLETED', completedAt: '2026-10-31T10:01:00' });
    await expect(rerunButton(page)).toBeVisible();
    await expect(back).toBeFocused();
  });
});

test.describe('실행이 끝날 때의 스텝 카드 초점 (WD-2005)', { tag: '@input' }, () => {
  const EXECUTIONS_PATH = '/api/v1/pipelines/1/executions';
  /** 완료 뒤 상세에만 있는 설명 — 내용이 달라야 재조회가 화면에 반영됐는지 알 수 있다 */
  const AFTER_RUN = '실행 뒤 설명';

  test('실행이 끝나 상세를 다시 읽어도 초점이 같은 스텝 카드에 남는다', async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await setupPipelineEditorMocks(page, 1);

    const mockDetail = (description: string) =>
      mockApi(
        page,
        'GET',
        '/api/v1/pipelines/1',
        createPipelineDetail({
          id: 1,
          updatedAt: V1,
          steps: [
            createStep({ id: 11, name: 's1', description, scriptContent: 'SELECT 1', stepOrder: 0 }),
            createStep({ id: 12, name: 's2', scriptContent: 'SELECT 2', stepOrder: 1 }),
          ],
        }),
      );
    const mockExecutions = (status: 'RUNNING' | 'COMPLETED') =>
      mockApi(page, 'GET', EXECUTIONS_PATH, createPageResponse([createExecution({ id: 99, pipelineId: 1, status })]));
    await mockDetail('');
    await mockExecutions('RUNNING');
    // RUNNING 목록을 먼저 받아야 「끝남」으로 바뀐 것을 편집기가 알아챈다 — 카드가 그려진 것만으로는 두 요청의 순서를 모른다
    const runningList = page.waitForResponse((res) => new URL(res.url()).pathname === EXECUTIONS_PATH);
    await page.goto('/pipelines/1');

    const cards = page.locator('.react-flow__node');
    await expect(cards).toHaveCount(2);
    await runningList;
    const second = cards.filter({ hasText: 's2' });
    const dataId = await second.getAttribute('data-id');
    await second.focus();
    await expect(second).toBeFocused();

    // 실행 목록이 COMPLETED 로 바뀌면 편집기가 상세를 다시 읽으므로 상세를 먼저 바꿔 둔다. 폴링 주기만큼 기다린다
    await mockDetail(AFTER_RUN);
    await mockExecutions('COMPLETED');
    await expect(cards.filter({ hasText: AFTER_RUN })).toHaveCount(1, { timeout: 15_000 });
    // 카드가 새로 만들어진다면 그 뒤에 초점이 빠지므로, 그려질 틈을 주고 본다
    await waitTwoFrames(page);
    await expect(second).toBeFocused();
    await expect(second).toHaveAttribute('data-id', dataId!);
  });
});
