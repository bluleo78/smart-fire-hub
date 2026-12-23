/**
 * 파이프라인 에디터 — API_CALL 스텝 설정 E2E 테스트
 *
 * 검증 대상 — 포커스 이동(toBeFocused)·CodeMirror 실제 입력이 필요한 것만 남겼다(WD-1439, @input).
 * - 오류(1e) 숫자 칸이 있을 때 저장 차단이 오류 칸으로 초점을 옮기는 것(고급 설정 접기·스텝 이동·탭 이동 포함)
 * - 테스트 호출 중 다른 스텝(SQL, CodeMirror 로 스크립트 입력)에 갔다 돌아와도 옛 응답이 덮지 않는 것
 * 나머지(폼 필드·미리보기 문구·저장 본문·고급 설정 숫자 칸·테스트 호출 중 설정 병합)는 src/pages/pipeline/PipelineEditorPage.api-call-step.test.tsx 로 옮겼다.
 */

import { API_FULL_URL_PLACEHOLDER } from '../../../src/lib/api-connection-form';
import type { ApiConnectionSelectable } from '../../../src/types/api-connection';
import { createColumn, createDataset, createDatasetDetail } from '../../factories/dataset.factory';
import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse,mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdApi } from '../../fixtures/hold-api';
import { clickToolbarAddStep, grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

/** 모킹용 API 연결 목록 — ApiConnectionSelectable 타입으로 스펙 정합성 보장 */
const MOCK_CONNECTIONS: ApiConnectionSelectable[] = [
  {
    id: 1,
    name: '공공 데이터 API',
    authType: 'API_KEY',
    baseUrl: 'https://api.data.go.kr',
  },
  {
    id: 2,
    name: '내부 서비스 API',
    authType: 'BEARER',
    baseUrl: 'https://internal.example.com',
  },
];

/** 공통 기본 모킹 설정 — 파이프라인 에디터 진입에 필요한 API */
async function setupEditorMocks(page: import('@playwright/test').Page) {
  // 데이터셋 목록 (파이프라인 에디터 필수)
  await mockApi(page, 'GET', '/api/v1/datasets', {
    content: [],
    page: 0,
    size: 1000,
    totalElements: 0,
    totalPages: 0,
  });
  // API 연결 선택 목록 (ApiCallStepConfig의 ConnectionCombobox)
  await mockApi(page, 'GET', '/api/v1/api-connections/selectable', MOCK_CONNECTIONS);
}

/**
 * 파이프라인 에디터에서 API_CALL 타입 스텝을 추가하고 설정 패널까지 여는 공통 헬퍼.
 * 1. /pipelines/new 진입
 * 2. 스텝 추가 → 노드 클릭으로 StepConfigPanel 열기
 * 3. 스텝 타입 Select에서 API_CALL 선택
 * 4. Suspense lazy-load 완료 대기 — "기본 설정" 섹션 제목이 나타날 때까지
 */
async function addAndOpenApiCallStep(page: import('@playwright/test').Page) {
  await page.goto('/pipelines/new');

  // 스텝 추가 → ADD_STEP dispatch
  await clickToolbarAddStep(page);
  await expect(page.getByRole('button', { name: '자동 정렬' })).toBeVisible();

  // ReactFlow 노드 클릭 → StepConfigPanel 열기
  await page.locator('.react-flow__node').first().click();
  await expect(page.locator('#step-name')).toBeVisible({ timeout: 10000 });

  // 스텝 타입 Select 클릭 — StepConfigPanel의 "스크립트 타입" 셀렉트
  const typeSelect = page.getByRole('combobox').first();
  await expect(typeSelect).toBeVisible();
  await typeSelect.click();

  // API_CALL 옵션 선택 — SelectItem value="API_CALL", 표시 텍스트 "API 호출"
  const apiCallOption = page.getByRole('option', { name: 'API 호출' });
  await expect(apiCallOption).toBeVisible({ timeout: 5000 });
  await apiCallOption.click();

  // Suspense lazy-load 완료 대기 — ApiCallStepConfig의 "기본 설정" 텍스트
  await expect(page.getByText('기본 설정')).toBeVisible({ timeout: 10000 });
  // ConnectionCombobox 트리거도 렌더링 완료 확인
  await expect(page.locator('[role="combobox"]:has-text("직접 입력")')).toBeVisible({ timeout: 5000 });
}

/** API 호출 스텝을 추가하고 URL 을 채운 뒤 고급 설정까지 연다 (WD-906) */
async function openApiCallAdvanced(page: import('@playwright/test').Page) {
  await addAndOpenApiCallStep(page);
  await page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true }).fill('https://example.com/api');
  await page.locator('button').filter({ hasText: /^고급 설정$/ }).click();
}

/** 지금 캔버스에 API 호출 스텝을 하나 더 추가하고 이름·URL 을 채운다 — 이미 열린 편집기에서 쓴다 (WD-906 후속) */
async function addApiCallStepHere(page: import('@playwright/test').Page, name: string) {
  await clickToolbarAddStep(page);
  await page.locator('#step-name').fill(name);
  await page.getByRole('combobox', { name: '스크립트 타입' }).click();
  await page.getByRole('option', { name: 'API 호출', exact: true }).click();
  await page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true }).fill('https://example.com/b');
}

/** 스텝 이름·파이프라인 이름을 채우고 저장한다 (WD-906) */
async function saveApiCallPipeline(page: import('@playwright/test').Page, pipelineName: string) {
  await page.locator('#step-name').fill('API 호출 스텝');
  await page.getByPlaceholder(/파이프라인 이름|이름 입력/).first().fill(pipelineName);
  await page.getByRole('button', { name: '저장', exact: true }).click();
}

test.describe('파이프라인 에디터 — API_CALL 스텝 설정', () => {
  // 실행·수정·트리거 편집 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 쓰기 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupEditorMocks(page);
  });
  /** WD-906 후속: 타임아웃 칸이 표기 오류·하한 미만인 동안은 파이프라인 저장이 막히고(요청 0건) 이유가 토스트로 보인다 */
  test('API 호출 스텝 고급 설정 — 표기 오류(1e)가 보이는 동안 저장이 막히고, 고치면 저장된다 (WD-906)', { tag: ['@input'] }, async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 106, name: '저장 차단 테스트', steps: [] },
      { capture: true },
    );

    await openApiCallAdvanced(page);
    const timeoutInput = page.getByLabel('요청 타임아웃 (ms)');
    await expect(timeoutInput).toBeVisible({ timeout: 5000 });

    // 표기 오류(1e)는 칸을 떠나도(저장 클릭의 blur) 그대로 무효라 저장이 막힌다.
    // 하한 미만(5)은 칸을 떠나는 순간 하한으로 올려 맞춰져 유효가 되므로(위 테스트) 여기서는 다루지 않는다.
    await timeoutInput.fill('1e');
    await expect(timeoutInput).toHaveAttribute('aria-invalid', 'true');
    await saveApiCallPipeline(page, '저장 차단 테스트');
    await expect(page.getByText('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toBeVisible();
    await expect(timeoutInput).toBeFocused();
    expect(capture.requests).toHaveLength(0);

    await timeoutInput.fill('5000');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const req = await capture.waitForRequest();
    const payload = req.payload as { steps: Array<{ apiConfig?: { timeoutMs?: number } }> };
    expect(payload.steps[0].apiConfig?.timeoutMs).toBe(5000);
  });

  /**
   * WD-906 반려 수정 (a): 오류 칸이 든 고급 설정을 접으면 칸이 언마운트되는데, 예전엔 그때 무효가 풀려 옛 값이 말없이 저장됐다.
   * 이제 무효 원문을 편집기가 맡아 두므로 접어도 저장이 막히고, 다시 펴면 원문 1e 와 칸 오류가 그대로 보이며, 고치면 저장된다.
   */
  test('API 호출 스텝 — 오류(1e) 칸이 든 고급 설정을 접어도 저장이 막히고 다시 펴면 1e 와 오류가 보인다 (WD-906)', { tag: ['@input'] }, async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 107, name: '접기 차단 테스트', steps: [] },
      { capture: true },
    );

    await openApiCallAdvanced(page);
    const timeoutInput = page.getByLabel('요청 타임아웃 (ms)');
    const advancedToggle = page.locator('button').filter({ hasText: /^고급 설정$/ });
    await timeoutInput.fill('1e');
    await expect(timeoutInput).toHaveAttribute('aria-invalid', 'true');

    // 접으면 칸이 사라지고(언마운트), 다시 펴면 원문 1e 와 칸 오류가 되살아난다
    await advancedToggle.click();
    await expect(timeoutInput).toHaveCount(0);
    await advancedToggle.click();
    await expect(timeoutInput).toHaveValue('1e');
    await expect(timeoutInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('정수를 입력하세요')).toBeVisible();

    // 접힌 채 저장해도 막힌다(요청 0건·토스트). 저장 차단이 절을 다시 펴 오류 칸으로 초점을 옮긴다
    await advancedToggle.click();
    await expect(timeoutInput).toHaveCount(0);
    await saveApiCallPipeline(page, '접기 차단 테스트');
    await expect(page.getByText('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toBeVisible();
    await expect(timeoutInput).toHaveValue('1e');
    await expect(timeoutInput).toBeFocused();
    expect(capture.requests).toHaveLength(0);

    // 고치면 저장되고 고친 값이 실린다
    await timeoutInput.fill('5000');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const req = await capture.waitForRequest();
    const payload = req.payload as { steps: Array<{ apiConfig?: { timeoutMs?: number } }> };
    expect(payload.steps[0].apiConfig?.timeoutMs).toBe(5000);
  });

  /**
   * WD-906 반려 수정 (b): 오류 칸이 있는 스텝에서 다른 스텝을 클릭하면 패널이 바뀌어 칸이 언마운트된다.
   * 그래도 저장이 막히고, 저장 차단이 오류 스텝을 다시 골라 원문 1e 칸으로 초점을 옮긴다. 고치면 두 스텝이 저장된다.
   */
  test('API 호출 스텝 — 오류(1e) 스텝에서 다른 스텝을 클릭해도 저장이 막히고 오류 스텝으로 돌아간다 (WD-906)', { tag: ['@input'] }, async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 108, name: '스텝 이동 차단 테스트', steps: [] },
      { capture: true },
    );

    await openApiCallAdvanced(page);
    await page.locator('#step-name').fill('API 스텝 A');
    const timeoutInput = page.getByLabel('요청 타임아웃 (ms)');
    await timeoutInput.fill('1e');
    await expect(timeoutInput).toHaveAttribute('aria-invalid', 'true');

    // 두 번째 스텝을 만들고(새 스텝이 선택돼 A 의 칸이 언마운트), 캔버스에서 B 를 다시 클릭해 둔다
    await addApiCallStepHere(page, 'API 스텝 B');
    await page.locator('.react-flow__node').filter({ hasText: 'API 스텝 B' }).click();
    await expect(page.locator('#step-name')).toHaveValue('API 스텝 B');
    await expect(timeoutInput).toHaveCount(0);

    await page.getByPlaceholder(/파이프라인 이름|이름 입력/).first().fill('스텝 이동 차단 테스트');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.getByText('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toBeVisible();
    expect(capture.requests).toHaveLength(0);
    // 저장 차단이 오류 스텝 A 를 다시 고르고, 접혀 있던 고급 설정을 펴 원문 1e 칸으로 초점을 옮긴다
    await expect(page.locator('#step-name')).toHaveValue('API 스텝 A');
    await expect(timeoutInput).toHaveValue('1e');
    await expect(page.getByText('정수를 입력하세요')).toBeVisible();
    await expect(timeoutInput).toBeFocused();

    await timeoutInput.fill('5000');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const req = await capture.waitForRequest();
    const payload = req.payload as { steps: Array<{ name: string; apiConfig?: { timeoutMs?: number } }> };
    expect(payload.steps.find((s) => s.name === 'API 스텝 A')?.apiConfig?.timeoutMs).toBe(5000);
    expect(payload.steps).toHaveLength(2);
  });

  /**
   * WD-906 반려 수정 (c): 기존 파이프라인 편집 중 오류 칸(1e)을 둔 채 다른 탭(트리거·실행 이력)으로 가면 개요 탭이 언마운트된다.
   * 그 탭에서 저장해도 막히고(요청 0건·토스트), 저장 차단이 개요 탭으로 돌아와 원문 1e 칸을 보이며, 고치면 저장된다.
   */
  test('API 호출 스텝 — 오류(1e)를 둔 채 다른 탭으로 가 저장해도 막히고 돌아오면 1e 와 오류가 보인다 (WD-906)', { tag: ['@input'] }, async ({
    authenticatedPage: page,
  }) => {
    const step = createStep({
      id: 7,
      name: 'API 호출',
      scriptType: 'API_CALL',
      scriptContent: '',
      outputDatasetId: 10,
      outputDatasetName: 'API 출력',
      apiConfig: {
        customUrl: 'https://api.example.com/items',
        method: 'GET',
        dataPath: '$',
        timeoutMs: 30000,
        fieldMappings: [{ sourceField: 'a', targetColumn: 'col1' }],
      },
    });
    // 저장 검증을 통과하도록 출력 데이터셋(col1)을 모킹한다 — beforeEach 의 빈 목록보다 나중 등록이 먼저 적용된다
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [createDataset({ id: 10, name: 'API 출력', tableName: 'api_out' })],
      page: 0,
      size: 100,
      totalElements: 1,
      totalPages: 1,
    });
    await mockApi(
      page,
      'GET',
      '/api/v1/datasets/10',
      createDatasetDetail({
        id: 10,
        name: 'API 출력',
        tableName: 'api_out',
        columns: [createColumn({ id: 1, columnName: 'col1', dataType: 'TEXT', columnOrder: 0 })],
      }),
    );
    await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps: [step] }));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
    const putCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1', {}, { capture: true });

    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정' }).click();
    await page.locator('.react-flow__node').first().click();
    await expect(page.getByText('기본 설정')).toBeVisible({ timeout: 10000 });
    // 저장 버튼은 변경이 있을 때만 켜진다 — 다른 칸을 하나 고쳐 둔다(덜 된 1e 는 커밋되지 않아 변경으로 치지 않는다)
    await page.locator('#step-description').fill('설명 변경');
    await page.locator('button').filter({ hasText: /^고급 설정$/ }).click();
    const timeoutInput = page.getByLabel('요청 타임아웃 (ms)');
    await timeoutInput.fill('1e');
    await expect(timeoutInput).toHaveAttribute('aria-invalid', 'true');

    // 트리거 탭으로 가면 개요 탭(스텝 설정 칸)이 언마운트된다 — 그 탭에서 저장해도 막힌다
    await page.getByRole('tab', { name: '트리거' }).click();
    await expect(timeoutInput).toHaveCount(0);
    const saveButton = page.getByRole('button', { name: '저장', exact: true });
    await saveButton.click();
    await expect(page.getByText('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toBeVisible();
    expect(putCapture.requests).toHaveLength(0);
    // 저장 차단이 개요 탭으로 돌아와 원문 1e 칸과 오류를 보이고 초점을 옮긴다
    await expect(page.getByRole('tab', { name: '개요' })).toHaveAttribute('aria-selected', 'true');
    await expect(timeoutInput).toHaveValue('1e');
    await expect(page.getByText('정수를 입력하세요')).toBeVisible();
    await expect(timeoutInput).toBeFocused();

    // 실행 이력 탭에 갔다 직접 돌아와도 원문·오류가 그대로다
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(timeoutInput).toHaveCount(0);
    await page.getByRole('tab', { name: '개요' }).click();
    await expect(timeoutInput).toHaveValue('1e');
    await expect(timeoutInput).toHaveAttribute('aria-invalid', 'true');
    expect(putCapture.requests).toHaveLength(0);

    // 고치면 저장되고 고친 값이 실린다
    await timeoutInput.fill('5000');
    await saveButton.click();
    const req = await putCapture.waitForRequest();
    const payload = req.payload as { steps: Array<{ description?: string; apiConfig?: { timeoutMs?: number } }> };
    expect(payload.steps[0].apiConfig?.timeoutMs).toBe(5000);
    expect(payload.steps[0].description).toBe('설명 변경');
  });
});

test.describe('테스트 호출 중 고친 설정 (WD-935)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await setupEditorMocks(page);
  });

  /** 미리보기 성공 응답 본문 — 필드명 오탈자를 typecheck 가 잡게 `typeof PREVIEW_OK` 로 쓴다(WD-1464) */
  type PreviewOkBody = {
    success: boolean;
    rawJson: string;
    /** 응답 컬럼마다 키가 달라(지정 컬럼 확인용) 넓은 형태로 둔다 */
    rows: Array<Record<string, string>>;
    columns: string[];
    totalExtractedRows: number;
    errorMessage: string | null;
    resolvedUrl: string;
  };

  /** holdApi 로 붙잡을 미리보기 성공 응답 */
  const PREVIEW_OK: PreviewOkBody = {
    success: true,
    rawJson: '{"items":[{"item_id":1,"name":"a"}]}',
    rows: [{ item_id: '1', name: 'a' }],
    // 'id' 는 시스템 예약어라 저장 검증에 막혀 item_id 를 쓴다
    columns: ['item_id', 'name'],
    totalExtractedRows: 1,
    errorMessage: null,
    resolvedUrl: 'https://example.com/old',
  };

  type SavedApiConfig = {
    customUrl?: string;
    dataPath?: string;
    maxDurationMs?: number;
    fieldMappings?: Array<{ sourceField: string; targetColumn: string }>;
  };

  /** URL 을 채우고 테스트 호출을 눌러 응답이 게이트에 걸린 상태까지 간다 — 다른 컬럼으로 시험할 때는 preview 로 응답을 바꾼다(WD-1464) */
  async function startGatedPreview(
    page: import('@playwright/test').Page,
    preview: typeof PREVIEW_OK = PREVIEW_OK,
  ) {
    // 응답을 붙잡는다 — 시간 지연 대신 테스트가 입력을 고친 뒤 풀어 결정적으로 재현한다
    const gate = await holdApi(page, 'POST', '/api/v1/pipelines/api-call/preview', 200, preview);
    const capture = await mockApi(page, 'POST', '/api/v1/pipelines', { id: 99, name: 'x', steps: [] }, { capture: true });
    await addAndOpenApiCallStep(page);
    await page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true }).fill('https://example.com/old');
    await page.getByRole('button', { name: '테스트 호출' }).click();
    // 호출이 서버에 도착할 때까지 기다린다
    await expect.poll(() => gate.requests.length).toBeGreaterThan(0);
    return { gate, capture };
  }

  test('테스트 호출 중 다른 스텝에 갔다 돌아와 데이터 경로를 고쳐도 옛 응답이 덮지 않는다 (WD-935)', { tag: ['@input'] }, async ({
    authenticatedPage: page,
  }) => {
    // 조작이 많아 부하에서 20초대가 걸리고 Vite 가 막 뜬 첫 실행은 30초를 넘는다(WD-1783)
    test.setTimeout(60_000);
    const { gate, capture } = await startGatedPreview(page);
    // 다른 스텝을 추가해 선택했다가 첫 스텝으로 돌아온다 — 패널이 key 로 재마운트된다
    await clickToolbarAddStep(page);
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await page.locator('.react-flow__node').nth(1).click();
    // 저장 검증을 통과하도록 두 번째 스텝(SQL)에 이름과 스크립트를 채운다
    await page.locator('#step-name').fill('SQL 스텝');
    await page.locator('.cm-content').first().click();
    await page.keyboard.type('SELECT 1');
    await page.locator('.react-flow__node').first().click();
    await expect(page.getByText('기본 설정')).toBeVisible({ timeout: 10000 });
    await page.getByPlaceholder('$.data.items').fill('$.edited');
    // 옛 인스턴스의 응답이 도착해 처리될 때까지 기다린 뒤 저장한다
    const responded = page.waitForResponse('**/api/v1/pipelines/api-call/preview');
    gate.release();
    await responded;
    // 옛 인스턴스의 응답 처리기(마이크로태스크·상태 반영)가 끝나도록 한 프레임 넘긴다 — 고정 대기 대신 렌더 주기 신호
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    await page.locator('#step-name').fill('API 호출 스텝');
    await page.getByPlaceholder(/파이프라인 이름|이름 입력/).first().fill('미리보기 병합');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const req = await capture.waitForRequest();
    const steps = (req.payload as { steps: Array<{ scriptType: string; apiConfig?: SavedApiConfig }> }).steps;
    const cfg = steps.find((s) => s.scriptType === 'API_CALL')?.apiConfig;
    expect(cfg?.dataPath).toBe('$.edited');
    expect(cfg?.fieldMappings ?? []).toEqual([]);
  });
});
