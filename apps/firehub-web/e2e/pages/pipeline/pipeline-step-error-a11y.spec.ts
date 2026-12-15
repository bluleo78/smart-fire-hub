/**
 * 파이프라인 편집기 — 스텝 검증 오류 포커스 이동 E2E (WD-560·WD-633·WD-909, WCAG 3.3.1 · 2.4.3)
 *
 * 저장·테스트 호출이 실패하면 포커스가 저장 버튼에 남지 않고 첫 오류 칸으로 옮겨져야 한다.
 * 오류 문구·aria-invalid·aria-describedby·라이브 영역·요청 차단은 vitest(PipelineEditorPage.validation.test.tsx)로 옮겼다.
 * 여기에는 포커스 이동(happy-dom 이 브라우저와 같게 옮기지 않는다)과 CodeMirror 실제 입력·실행 취소 키만 남긴다.
 */

import type { Page } from '@playwright/test';

import { API_FULL_URL_PLACEHOLDER } from '../../../src/lib/api-connection-form';
import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickToolbarAddStep, grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

/** 신규 편집기 진입 모킹 — 데이터셋 목록과(API 호출 스텝용) 선택 가능한 연결 목록 */
async function setupNewEditorMocks(page: Page) {
  await mockApi(page, 'GET', '/api/v1/datasets', {
    content: [], page: 0, size: 1000, totalElements: 0, totalPages: 0,
  });
  await mockApi(page, 'GET', '/api/v1/api-connections/selectable', []);
}

/** 기존 파이프라인 1(스텝 하나) 진입 모킹 */
async function setupExistingEditorMocks(page: Page, steps: ReturnType<typeof createStep>[]) {
  await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps }));
  await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
  await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
  await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
  await setupNewEditorMocks(page);
}

/** 신규 편집기를 열고 파이프라인 이름을 채운 뒤 스텝 하나를 추가한다(스텝 이름·스크립트는 비어 있다) */
async function openNewEditorWithBlankStep(page: Page) {
  await setupNewEditorMocks(page);
  await page.goto('/pipelines/new');
  await page.getByPlaceholder('파이프라인 이름').fill('접근성 파이프라인');
  await clickToolbarAddStep(page);
  await expect(page.locator('#step-name')).toBeVisible({ timeout: 10000 });
}

/** 스크립트 편집기(CodeMirror)에 입력한다 */
async function typeScript(page: Page, text: string) {
  await page.locator('.cm-content').click();
  await page.keyboard.type(text);
}

/**
 * 편집기 실행 취소/다시 실행 키의 수정자 키(Mod)를 CodeMirror 와 같은 기준으로 고른다.
 * CodeMirror 는 navigator.platform 으로 Mod 를 정하는데, Desktop Chrome 디바이스 에뮬레이션은 Windows 플랫폼을 흉내 내
 * macOS 호스트에서도 Mod=Ctrl 이 된다. 'ControlOrMeta' 는 호스트 OS 기준(Meta)이라 실행 취소가 아예 일어나지 않아
 * 되돌리기 회귀 테스트가 헛돌았다 — 페이지의 플랫폼을 읽어 같은 키를 누른다.
 */
async function editorModKey(page: Page): Promise<'Meta' | 'Control'> {
  return page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta' : 'Control'));
}

/** CodeMirror historyKeymap 의 다시 실행 키 — mac 은 Mod-Shift-z, 그 외는 Mod-y */
async function editorRedoKey(page: Page): Promise<string> {
  return (await editorModKey(page)) === 'Meta' ? 'Meta+Shift+z' : 'Control+y';
}

const saveButton = (page: Page) => page.getByRole('button', { name: '저장', exact: true });
/** 저장 실패 토스트 문구 */
const SAVE_FAILED_TOAST = '입력 오류를 확인하세요.';

/** 지금 선택된 스텝의 이름을 채우고 스텝 유형을 고른다 */
async function nameAndTypeStep(page: Page, stepName: string, typeLabel: 'API 호출' | 'AI 분류') {
  await page.locator('#step-name').fill(stepName);
  await page.getByRole('combobox', { name: '스크립트 타입' }).click();
  await page.getByRole('option', { name: typeLabel, exact: true }).click();
}

/** 새 편집기에서 이름 있는 스텝 하나를 추가하고 스텝 유형을 고른다(WD-633) */
async function openNewEditorWithTypedStep(page: Page, stepName: string, typeLabel: 'API 호출' | 'AI 분류') {
  await openNewEditorWithBlankStep(page);
  await nameAndTypeStep(page, stepName, typeLabel);
}

/** API 호출 스텝의 페이지네이션 절을 펴고 유형을 Offset 으로, 페이지 크기를 value 로 둔다 */
async function setOffsetPageSize(page: Page, value: string) {
  await page.getByRole('button', { name: '페이지네이션' }).click();
  await page.getByRole('combobox', { name: '유형', exact: true }).click();
  await page.getByRole('option', { name: 'Offset' }).click();
  await page.getByLabel('페이지 크기').fill(value);
}

/** 저장을 눌러 실패 토스트가 뜬 것까지 기다린다 */
async function saveAndWaitForFailure(page: Page) {
  await saveButton(page).click();
  await expect(page.getByText(SAVE_FAILED_TOAST)).toHaveCount(1);
}

const urlInput = (page: Page) => page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true });
const promptInput = (page: Page) => page.getByRole('textbox', { name: '프롬프트' });
/** 스크립트 편집기의 실제 입력 요소(CodeMirror .cm-content, role=textbox) — 포커스가 여기로 와야 한다 */
const scriptEditor = (page: Page) => page.getByRole('group', { name: '스크립트' }).getByRole('textbox');

test.describe('파이프라인 스텝 검증 오류 포커스 (WD-560)', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('이름·스크립트 모두 비면 포커스는 저장 버튼이 아니라 첫 오류 필드인 이름 입력으로 간다', async ({
    authenticatedPage: page,
  }) => {
    await openNewEditorWithBlankStep(page);
    await saveAndWaitForFailure(page);
    await expect(page.locator('#step-name')).toBeFocused();
  });

  test('스크립트만 비면 포커스는 스크립트 편집기로 간다', async ({ authenticatedPage: page }) => {
    await openNewEditorWithBlankStep(page);
    await page.locator('#step-name').fill('추출');
    await saveAndWaitForFailure(page);
    // 오류 속성이 달린 그 입력 요소에 포커스가 간다
    await expect(scriptEditor(page)).toBeFocused();
  });

  test('이름만 비면 포커스는 이름 입력으로 간다', async ({ authenticatedPage: page }) => {
    await openNewEditorWithBlankStep(page);
    await typeScript(page, 'SELECT 1');
    await saveAndWaitForFailure(page);
    await expect(page.locator('#step-name')).toBeFocused();
  });

  test('스크립트 칸이 없는 API 호출 스텝도 빈 이름 입력이 포커스를 받는다', async ({ authenticatedPage: page }) => {
    await openNewEditorWithBlankStep(page);
    // 스텝 유형을 API 호출로 바꾼다 — 스크립트 칸이 사라진다
    await page.getByRole('combobox', { name: '스크립트 타입' }).click();
    await page.getByRole('option', { name: /API/ }).first().click();
    await expect(page.getByRole('group', { name: '스크립트' })).toHaveCount(0);

    await saveAndWaitForFailure(page);
    await expect(page.locator('#step-name')).toBeFocused();
  });

  test('오류 스텝이 선택돼 있지 않으면 그 스텝을 선택하고 첫 오류 필드로 포커스한다', async ({
    authenticatedPage: page,
  }) => {
    await openNewEditorWithBlankStep(page);
    // 1번 스텝은 비워 두고, 2번 스텝을 추가해 올바르게 채운다 — 저장 시점 선택은 2번이다
    await clickToolbarAddStep(page);
    // 노드도 「스텝 #2」로 불리므로 패널 머리의 콜론 꼴로 좁혀 패널이 바뀐 것을 본다(WD-1049)
    await expect(page.getByTestId('step-config-panel-title').filter({ hasText: /^스텝 #2(:|$)/ })).toBeVisible();
    await page.locator('#step-name').fill('정상 스텝');
    await typeScript(page, 'SELECT 1');

    await saveAndWaitForFailure(page);

    // 오류가 있는 1번 스텝 패널로 바뀌고 이름 입력에 포커스가 간다
    await expect(page.getByTestId('step-config-panel-title').filter({ hasText: /^스텝 #1(:|$)/ })).toBeVisible();
    await expect(page.locator('#step-name')).toHaveValue('');
    await expect(page.locator('#step-name')).toBeFocused();
  });

  test('기존 파이프라인에서 스텝을 열지 않고 저장해도 오류 스텝의 스크립트 편집기로 포커스한다', async ({
    authenticatedPage: page,
  }) => {
    // 스크립트가 빈 스텝 하나 — 스텝을 선택하지 않은 채 저장하므로 스크립트 편집기 청크가 아직 로드되지 않았을 수 있다
    await setupExistingEditorMocks(page, [createStep({ id: 5, scriptContent: '' })]);

    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    // 파이프라인 이름만 바꿔 저장 버튼을 활성화한다
    await page.getByPlaceholder('파이프라인 이름').fill('이름 변경');
    await saveAndWaitForFailure(page);

    await expect(page.getByText('스텝 #1')).toBeVisible();
    await expect(scriptEditor(page)).toBeFocused();
  });

  test('스텝을 바꾼 직후 실행 취소해도 이전 스텝 스크립트가 새 스텝에 들어가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 편집기는 스텝을 바꿔도 다시 만들어지지 않고 값만 동기화한다 — 그 동기화가 실행 취소 기록에 들어가면
    // Ctrl/Cmd+Z 가 B 편집기에 A 스크립트를 되돌려 넣고 B 의 scriptContent 로 저장된다.
    const stepA = createStep({ id: 1, name: '스텝A', scriptContent: 'SELECT a', stepOrder: 0 });
    const stepB = createStep({ id: 2, name: '스텝B', scriptContent: 'SELECT b', stepOrder: 1 });
    await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps: [stepA, stepB] }));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
    await setupNewEditorMocks(page);
    const putCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1', {}, { capture: true });

    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();

    const editor = page.locator('.cm-content');
    await page.locator('.react-flow__node').filter({ hasText: '스텝A' }).click();
    await expect(editor).toHaveText('SELECT a');
    // A 에서 사용자 편집을 하나 남긴다 — 실행 취소 기록이 있어야 동기화가 함께 되돌려지는 문제가 드러난다
    await editor.click();
    await page.keyboard.press(`${await editorModKey(page)}+End`);
    await page.keyboard.type(' X');
    await expect(editor).toHaveText('SELECT a X');
    await page.locator('.react-flow__node').filter({ hasText: '스텝B' }).click();
    await expect(editor).toHaveText('SELECT b');

    // B 편집기에서 실행 취소 — B 에는 되돌릴 사용자 편집이 없으므로 A 의 스크립트가 들어오면 안 된다
    await editor.click();
    await page.keyboard.press(`${await editorModKey(page)}+z`);
    await expect(editor).toHaveText('SELECT b');

    // 저장 payload 에도 B 의 스크립트가 그대로 실린다
    await page.getByPlaceholder('파이프라인 이름').fill('이름 변경');
    await saveButton(page).click();
    const req = await putCapture.waitForRequest();
    const payload = req.payload as { steps: Array<{ name: string; scriptContent: string }> };
    expect(payload.steps.find((s) => s.name === '스텝B')?.scriptContent).toBe('SELECT b');
    expect(payload.steps.find((s) => s.name === '스텝A')?.scriptContent).toBe('SELECT a X');
  });

  test('A 에서 지운 뒤 B 를 선택하고 실행 취소해도 지운 글자가 B 에 들어가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 동기화를 실행 취소 기록에서 빼도 A 의 기록은 남는다 — 삭제의 역연산(삽입)은 동기화 교체를 거쳐 한 점으로 매핑돼
    // B 스크립트에 끼어들고, externalSync 표시가 없어 UPDATE_STEP 으로 B 에 저장됐다. 동기화 때 기록을 비워야 막힌다.
    const stepA = createStep({ id: 1, name: '스텝A', scriptContent: 'SELECT a', stepOrder: 0 });
    const stepB = createStep({ id: 2, name: '스텝B', scriptContent: 'SELECT b', stepOrder: 1 });
    await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps: [stepA, stepB] }));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
    await setupNewEditorMocks(page);
    const putCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1', {}, { capture: true });

    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();

    const editor = page.locator('.cm-content');
    await page.locator('.react-flow__node').filter({ hasText: '스텝A' }).click();
    await expect(editor).toHaveText('SELECT a');
    // A 에서 끝 글자 하나를 지운다 — 되돌릴 삭제 기록을 남긴다
    await editor.click();
    await page.keyboard.press(`${await editorModKey(page)}+End`);
    await page.keyboard.press('Backspace');
    await expect(editor).toHaveText('SELECT ');
    // 실행 취소 키가 실제로 동작하는지 먼저 확인한다 — 키가 안 먹으면 아래 B 검증이 헛돈다
    const mod = await editorModKey(page);
    await page.keyboard.press(`${mod}+z`);
    await expect(editor).toHaveText('SELECT a');
    await page.keyboard.press(await editorRedoKey(page));
    await expect(editor).toHaveText('SELECT ');

    await page.locator('.react-flow__node').filter({ hasText: '스텝B' }).click();
    await expect(editor).toHaveText('SELECT b');

    // B 에는 되돌릴 사용자 편집이 없다 — 실행 취소·다시 실행 모두 B 를 바꾸지 않아야 한다
    await editor.click();
    await page.keyboard.press(`${mod}+z`);
    await expect(editor).toHaveText('SELECT b');
    await page.keyboard.press(await editorRedoKey(page));
    await expect(editor).toHaveText('SELECT b');

    // A 로 돌아가도 A 의 편집 결과는 그대로다
    await page.locator('.react-flow__node').filter({ hasText: '스텝A' }).click();
    await expect(editor).toHaveText('SELECT ');

    // 저장 payload — B 는 원본 그대로, A 는 삭제가 반영된 값
    await page.getByPlaceholder('파이프라인 이름').fill('이름 변경');
    await saveButton(page).click();
    const req = await putCapture.waitForRequest();
    const payload = req.payload as { steps: Array<{ name: string; scriptContent: string }> };
    expect(payload.steps.find((s) => s.name === '스텝B')?.scriptContent).toBe('SELECT b');
    expect(payload.steps.find((s) => s.name === '스텝A')?.scriptContent).toBe('SELECT ');
  });

  // ===== WD-633: 하위 설정 칸 =====

  test('API 호출 URL 이 비면 포커스는 URL 칸으로 간다 (WD-633)', async ({ authenticatedPage: page }) => {
    await openNewEditorWithTypedStep(page, 'API 스텝', 'API 호출');
    await saveAndWaitForFailure(page);
    await expect(urlInput(page)).toBeFocused();
  });

  test('API 호출 페이지 크기가 범위 밖이면 접힌 페이지네이션 절을 펴고 그 칸으로 포커스한다 — URL 도 비면 화면 순서상 URL 이 먼저 (WD-633)', async ({
    authenticatedPage: page,
  }) => {
    await openNewEditorWithTypedStep(page, 'API 스텝', 'API 호출');
    // 페이지네이션 Offset(올바른 값으로 먼저 둔다) 뒤 범위 밖 값 0
    await setOffsetPageSize(page, '100');
    const paginationToggle = page.getByRole('button', { name: '페이지네이션' });
    const pageSize = page.getByLabel('페이지 크기');
    await pageSize.fill('0');

    // 1) URL 도 비어 있다 — 화면 위쪽인 URL 로 포커스
    await saveAndWaitForFailure(page);
    await expect(urlInput(page)).toBeFocused();

    // 2) URL 을 채우고 페이지네이션 절을 접은 채 다시 저장 — 절이 다시 펴지고 페이지 크기 칸으로 포커스
    await urlInput(page).fill('https://api.example.com/v1/data');
    await paginationToggle.click();
    await expect(page.getByLabel('페이지 크기')).toHaveCount(0);
    await saveButton(page).click();
    await expect(pageSize).toBeVisible();
    await expect(pageSize).toBeFocused();
  });

  test('저장된 연결을 찾을 수 없는 API 호출 스텝도 빈 추가 경로 칸으로 포커스한다 (WD-633)', async ({
    authenticatedPage: page,
  }) => {
    // 연결 99 는 선택 목록에 없다(삭제됐거나 선택할 수 없는 연결) — 경로 칸은 그대로 그려져야 한다
    const step = createStep({
      id: 9,
      name: 'API 스텝',
      scriptType: 'API_CALL',
      scriptContent: '',
      apiConnectionId: 99,
      apiConfig: { method: 'GET', dataPath: '$' },
    });
    await setupExistingEditorMocks(page, [step]);

    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    await page.getByPlaceholder('파이프라인 이름').fill('이름 변경');
    await saveAndWaitForFailure(page);

    await expect(page.getByTestId('step-config-panel-title').filter({ hasText: /^스텝 #1(:|$)/ })).toBeVisible();
    await expect(page.getByLabel('추가 경로')).toBeFocused();
  });

  test('AI 분류 프롬프트·출력 컬럼이 비면 화면 순서대로 포커스한다 (WD-633)', async ({ authenticatedPage: page }) => {
    await openNewEditorWithTypedStep(page, 'AI 스텝', 'AI 분류');
    const addColumn = page.getByRole('button', { name: '컬럼 추가', exact: true });

    // 1) 둘 다 비면 위쪽 프롬프트로 포커스
    await saveAndWaitForFailure(page);
    await expect(promptInput(page)).toBeFocused();

    // 2) 프롬프트만 채우고 다시 저장 — 고칠 방법인 「컬럼 추가」 버튼으로 포커스
    await promptInput(page).fill('감성을 분류하세요');
    await saveButton(page).click();
    await expect(page.getByText('출력 컬럼을 최소 1개 정의하세요')).toBeVisible();
    await expect(addColumn).toBeFocused();

    // 3) 컬럼을 추가하고 이름을 비운 채 저장 — 그 행의 이름 칸으로 포커스
    await addColumn.click();
    await saveButton(page).click();
    await expect(page.getByLabel('출력 컬럼명 1')).toBeFocused();
  });

  test('오류 스텝을 다시 골라도 포커스는 옮겨지지 않는다 — 저장 때만 첫 오류 칸으로 간다 (WD-633)', async ({
    authenticatedPage: page,
  }) => {
    // 1번: URL 빈 API 호출 + 페이지 크기 범위 밖 / 2번: 프롬프트·출력 컬럼 빈 AI 분류 / 3번: 이름·스크립트 빈 SQL
    await openNewEditorWithTypedStep(page, 'API 스텝', 'API 호출');
    await setOffsetPageSize(page, '-5');
    await clickToolbarAddStep(page);
    await expect(page.getByTestId('step-config-panel-title').filter({ hasText: /^스텝 #2(:|$)/ })).toBeVisible();
    await nameAndTypeStep(page, 'AI 스텝', 'AI 분류');
    await clickToolbarAddStep(page);
    await expect(page.getByTestId('step-config-panel-title').filter({ hasText: /^스텝 #3(:|$)/ })).toBeVisible();

    // 선택된 3번에 오류가 있으므로 3번에 머물고 이름 칸으로 포커스
    await saveAndWaitForFailure(page);
    await expect(page.locator('#step-name')).toBeFocused();

    // 1번 재선택 — 저장하지 않은 재선택은 포커스를 옮기지 않는다
    await page.locator('.react-flow__node').filter({ hasText: 'API 스텝' }).click();
    await expect(page.getByTestId('step-config-panel-title').filter({ hasText: /^스텝 #1(:|$)/ })).toBeVisible();
    await expect(urlInput(page)).toBeVisible();
    await expect(urlInput(page)).not.toBeFocused();
  });

  // ===== WD-909: 직접 URL 형식 — URL 오류가 나면 URL 칸으로 포커스 =====

  const previewButton = (page: Page) => page.getByRole('button', { name: '테스트 호출' });
  const PREVIEW_OK = {
    success: true,
    rawJson: '[]',
    rows: [],
    columns: [],
    totalExtractedRows: 0,
    errorMessage: null,
    resolvedUrl: 'https://api.example.com/v1/data',
  };

  for (const [label, value] of [
    ['http/https 로 시작하지 않는', 'ftp://x'],
    ['가운데 공백이 든', 'https://exa mple.com'],
  ] as const) {
    test(label + ' 직접 URL 로 저장하면 URL 칸으로 포커스한다 (WD-909)', async ({ authenticatedPage: page }) => {
      await openNewEditorWithTypedStep(page, 'API 스텝', 'API 호출');
      await urlInput(page).fill(value);
      await saveAndWaitForFailure(page);
      await expect(urlInput(page)).toBeFocused();
    });
  }

  test('이미 잘못된 직접 URL 로 저장된 파이프라인은 이름만 고쳐 저장해도 그 스텝이 선택되고 URL 칸으로 포커스한다 (WD-909)', async ({
    authenticatedPage: page,
  }) => {
    const step = createStep({
      id: 9,
      name: 'API 스텝',
      scriptType: 'API_CALL',
      scriptContent: '',
      apiConnectionId: null,
      apiConfig: { method: 'GET', dataPath: '$', customUrl: 'ftp://x' },
    });
    await setupExistingEditorMocks(page, [step]);

    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    await page.getByPlaceholder('파이프라인 이름').fill('이름 변경');
    await saveAndWaitForFailure(page);

    await expect(page.getByTestId('step-config-panel-title').filter({ hasText: /^스텝 #1(:|$)/ })).toBeVisible();
    await expect(urlInput(page)).toBeFocused();
  });

  for (const [label, value] of [
    ['빈', ''],
    ['형식이 틀린', 'ftp://x'],
  ] as const) {
    test('테스트 호출은 ' + label + ' URL 이면 URL 칸으로 포커스한다 (WD-909)', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'POST', '/api/v1/pipelines/api-call/preview', PREVIEW_OK);
      await openNewEditorWithTypedStep(page, 'API 스텝', 'API 호출');
      await urlInput(page).fill(value);

      await previewButton(page).click();
      await expect(urlInput(page)).toBeFocused();
    });
  }

  test('테스트 호출 성공 뒤 잘못된 URL 로 다시 호출하면 URL 칸으로 포커스한다 (WD-909)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'POST', '/api/v1/pipelines/api-call/preview', PREVIEW_OK);
    await openNewEditorWithTypedStep(page, 'API 스텝', 'API 호출');
    await urlInput(page).fill('https://api.example.com/v1/data');
    await previewButton(page).click();
    await expect(page.getByText(PREVIEW_OK.resolvedUrl)).toBeVisible();

    await urlInput(page).fill('ftp://x');
    await previewButton(page).click();
    await expect(urlInput(page)).toBeFocused();
  });
});
