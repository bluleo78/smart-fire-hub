/**
 * 파이프라인 에디터 — API_CALL 스텝 설정 E2E 테스트
 *
 * 검증 대상:
 * - ApiCallStepConfig: Base URL / Path 분리 필드 표시
 * - ConnectionCombobox: 검색 가능 Combobox로 연결 선택
 * - ApiCallPreview: 테스트 호출 시 resolvedUrl 표시
 * - 저장 시 올바른 payload 전송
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
 * ConnectionCombobox 트리거를 클릭하는 헬퍼.
 * 스냅샷 확인 결과 트리거는 role="combobox"를 가진 버튼이며 내부에 "직접 입력" 텍스트를 포함한다.
 * accessible name이 "직접 입력"이 아닌 경우 :has-text() CSS 셀렉터로 접근한다.
 */
async function clickConnectionCombobox(page: import('@playwright/test').Page) {
  // ConnectionCombobox PopoverTrigger — 내부에 "직접 입력" 텍스트를 포함하는 combobox
  await page.locator('[role="combobox"]:has-text("직접 입력")').click();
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

  /**
   * TC-1: API_CALL 스텝 추가 후 설정 패널 기본 요소 표시
   * - 기본 설정 섹션에 API 연결 Combobox, URL 필드가 나타나야 한다
   */
  test('API_CALL 스텝 추가 후 설정 패널에 기본 설정 요소가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await addAndOpenApiCallStep(page);

    // ConnectionCombobox 트리거 — "직접 입력" 텍스트를 포함하는 combobox
    await expect(page.locator('[role="combobox"]:has-text("직접 입력")')).toBeVisible();

    // inline 모드(직접 입력) 기본 상태: URL * 입력 필드 (placeholder로 확인)
    await expect(page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true })).toBeVisible();

    // "테스트 호출" 버튼
    await expect(page.getByRole('button', { name: '테스트 호출' })).toBeVisible();
  });

  /**
   * TC-2: API 연결 Combobox에 저장된 연결 목록이 표시되고 검색어로 필터링된다
   * - Combobox 열기 → 모킹 연결 2개 표시
   * - "공공" 입력 시 '공공 데이터 API'만 남아야 한다
   */
  test('API 연결 Combobox에서 연결 목록이 표시되고 검색어로 필터링된다', async ({
    authenticatedPage: page,
  }) => {
    await addAndOpenApiCallStep(page);

    // ConnectionCombobox 트리거 클릭
    await clickConnectionCombobox(page);

    // WD-1256: 트리거는 「API 연결」 + 지금 값(「직접 입력」), 팝업(dialog)과 검색 칸은 「API 연결 검색」 이름을 가진다
    await expect(page.getByRole('combobox', { name: 'API 연결 직접 입력', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'API 연결 검색' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'API 연결 검색' })).toBeVisible();

    // Popover 내 Command 패널 열림 — 두 연결 항목이 표시
    await expect(page.getByText('공공 데이터 API')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('내부 서비스 API')).toBeVisible();

    // 검색어 입력 → 필터링
    await page.getByPlaceholder('연결 검색...').fill('공공');

    // '공공 데이터 API'는 보이고, '내부 서비스 API'는 사라져야 한다
    await expect(page.getByText('공공 데이터 API')).toBeVisible();
    await expect(page.getByText('내부 서비스 API')).not.toBeVisible();
  });

  /**
   * TC-3: API 연결 선택 시 baseUrl이 읽기전용 필드에 자동 표시된다
   * - '공공 데이터 API' 선택 → URL 필드에 'https://api.data.go.kr' 표시 (disabled)
   */
  test('API 연결 선택 시 해당 baseUrl이 읽기전용으로 자동 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await addAndOpenApiCallStep(page);

    // Combobox 열기 → 연결 선택
    await clickConnectionCombobox(page);
    await expect(page.getByText('공공 데이터 API')).toBeVisible({ timeout: 5000 });
    await page.getByRole('option', { name: /공공 데이터 API/ }).click();

    // 선택 후 Combobox 트리거에 선택된 연결명이 표시된다 (여러 매칭 중 first)
    await expect(page.getByText(/공공 데이터 API/).first()).toBeVisible();
    // WD-1256: 트리거 이름에 「API 연결」과 고른 연결이 함께 읽힌다(aria-label 로 값이 가려지지 않는다)
    await expect(
      page.getByRole('combobox', { name: 'API 연결 공공 데이터 API — https://api.data.go.kr', exact: true }),
    ).toBeVisible();

    // saved 모드: baseUrl이 disabled Input으로 표시된다
    // value가 'https://api.data.go.kr'인 disabled input 확인
    const baseUrlInput = page.locator('input[value="https://api.data.go.kr"]');
    await expect(baseUrlInput).toBeVisible();
    await expect(baseUrlInput).toBeDisabled();
  });

  /**
   * TC-4: saved 모드에서 추가 경로(Path) 필드에 값 입력 가능
   * - 연결 선택 후 추가 경로 입력 필드가 나타나고 입력 가능
   */
  test('API 연결 선택 후 추가 경로 필드에 값을 입력할 수 있다', async ({
    authenticatedPage: page,
  }) => {
    await addAndOpenApiCallStep(page);

    // Combobox 열기 → 연결 선택
    await clickConnectionCombobox(page);
    await expect(page.getByText('공공 데이터 API')).toBeVisible({ timeout: 5000 });
    await page.getByRole('option', { name: /공공 데이터 API/ }).click();

    // '추가 경로' placeholder "/v1/data"인 입력 필드 확인(필수 칸이라 「(선택)」이 없다, WD-1465)
    const pathInput = page.getByPlaceholder('/v1/data', { exact: true });
    await expect(pathInput).toBeVisible();
    await expect(pathInput).toBeEnabled();

    // 경로 입력
    await pathInput.fill('/v1/data/items');
    await expect(pathInput).toHaveValue('/v1/data/items');
  });

  /**
   * TC-5: 테스트 호출 시 resolvedUrl(baseUrl + path)이 UI에 표시된다
   * - POST /api/v1/pipelines/api-call/preview 모킹
   * - resolvedUrl을 포함한 응답 → "호출 URL" 섹션에 URL 표시
   */
  test('테스트 호출 후 미리보기 결과에 실제 호출 URL이 표시된다', async ({
    authenticatedPage: page,
  }) => {
    // 미리보기 API 모킹 — resolvedUrl 포함
    await mockApi(page, 'POST', '/api/v1/pipelines/api-call/preview', {
      success: true,
      rawJson: '{"items":[{"id":1,"name":"테스트"}]}',
      rows: [{ id: '1', name: '테스트' }],
      columns: ['id', 'name'],
      totalExtractedRows: 1,
      errorMessage: null,
      resolvedUrl: 'https://api.data.go.kr/v1/data/items',
    });

    await addAndOpenApiCallStep(page);

    // 연결 선택
    await clickConnectionCombobox(page);
    await expect(page.getByText('공공 데이터 API')).toBeVisible({ timeout: 5000 });
    await page.getByRole('option', { name: /공공 데이터 API/ }).click();

    // 경로 입력
    const pathInput = page.getByPlaceholder('/v1/data', { exact: true });
    await pathInput.fill('/v1/data/items');

    // 테스트 호출 버튼 클릭
    await page.getByRole('button', { name: '테스트 호출' }).click();

    // ApiCallPreview 컴포넌트의 "호출 URL" 섹션 표시 확인
    await expect(page.getByText('호출 URL')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('https://api.data.go.kr/v1/data/items')).toBeVisible();

    // 추출 행 수 표시 확인
    await expect(page.getByText(/1.*개 행/)).toBeVisible();
  });

  /**
   * WD-947 리뷰: 원본 모드가 열을 100개에서 잘랐으면(totalColumns > columns 수) 전체 열 수를 알리고,
   * 같으면 그 문구를 보이지 않는다.
   */
  for (const [total, shown] of [
    [150, true],
    [100, false],
  ] as const) {
    test(`미리보기 열이 잘렸을 때만 전체 열 수 안내가 보인다 (totalColumns=${total}, WD-947)`, async ({
      authenticatedPage: page,
    }) => {
      const columns = Array.from({ length: 100 }, (_, i) => `col_${i}`);
      await mockApi(page, 'POST', '/api/v1/pipelines/api-call/preview', {
        success: true,
        rawJson: '[{"col_0":1}]',
        rows: [{ col_0: 1 }],
        columns,
        totalColumns: total,
        totalExtractedRows: 1,
        errorMessage: null,
        resolvedUrl: 'https://example.com/wide',
      });

      await addAndOpenApiCallStep(page);
      await page
        .getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true })
        .fill('https://example.com/wide');
      await page.getByRole('button', { name: '테스트 호출' }).click();

      await expect(page.getByText('호출 URL')).toBeVisible({ timeout: 10000 });
      const note = page.getByText('열 150개 중 앞 100개만 표시합니다');
      if (shown) {
        await expect(note).toBeVisible();
      } else {
        await expect(note).toHaveCount(0);
      }
    });
  }

  /** WD-947 리뷰: 비밀 값이 든 열을 숨겼으면(hiddenColumns > 0) 그 수를 알린다. */
  test('숨긴 열이 있으면 개수 안내가 보인다 (hiddenColumns=2, WD-947)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'POST', '/api/v1/pipelines/api-call/preview', {
      success: true,
      rawJson: '[{"id":1}]',
      rows: [{ id: 1 }],
      columns: ['id'],
      totalColumns: 1,
      hiddenColumns: 2,
      totalExtractedRows: 1,
      errorMessage: null,
      resolvedUrl: 'https://example.com/hidden',
    });

    await addAndOpenApiCallStep(page);
    await page
      .getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true })
      .fill('https://example.com/hidden');
    await page.getByRole('button', { name: '테스트 호출' }).click();

    await expect(page.getByText('호출 URL')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('비밀 값이 들었거나 이름이 너무 긴 열 2개는 숨겼습니다')).toBeVisible();
  });

  /** WD-947 리뷰: 추출 항목이 있는데 행이 없으면(객체가 아닌 항목뿐) 이유를 알린다. */
  test('객체가 아닌 항목뿐이면 열로 보일 수 없다는 안내가 보인다 (WD-947)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'POST', '/api/v1/pipelines/api-call/preview', {
      success: true,
      rawJson: '[1,2]',
      rows: [],
      columns: [],
      totalColumns: 0,
      hiddenColumns: 0,
      totalExtractedRows: 2,
      errorMessage: null,
      resolvedUrl: 'https://example.com/scalars',
    });

    await addAndOpenApiCallStep(page);
    await page
      .getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true })
      .fill('https://example.com/scalars');
    await page.getByRole('button', { name: '테스트 호출' }).click();

    await expect(page.getByText('호출 URL')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('객체가 아닌 항목은 열로 보일 수 없습니다')).toBeVisible();
  });

  /**
   * TC-6: 테스트 호출 실패 시 에러 메시지가 표시된다
   * - 서버 500 응답 → "호출 실패" 메시지 렌더링
   */
  test('테스트 호출 실패 시 에러 메시지가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    // 미리보기 실패 모킹
    await mockApi(
      page,
      'POST',
      '/api/v1/pipelines/api-call/preview',
      { message: '연결 시간이 초과되었습니다' },
      { status: 500 },
    );

    await addAndOpenApiCallStep(page);

    // inline 모드에서 직접 URL 입력 (placeholder로 접근)
    const urlInput = page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true });
    await urlInput.fill('https://api.example.com/v1/data');

    // 테스트 호출
    await page.getByRole('button', { name: '테스트 호출' }).click();

    // ApiCallPreview: 실패 시 "호출 실패" 텍스트 표시
    await expect(page.getByText('호출 실패')).toBeVisible({ timeout: 10000 });
  });

  /**
   * WD-681: 직접 입력(inline) 인증에서 Basic 을 고르면 아이디·비밀번호 칸이 나오고,
   * 테스트 호출 payload 의 inlineAuth 에 { authType: 'BASIC', username, password } 가 실린다.
   * (서버의 공용 인증 해석 경로가 인라인 맵의 BASIC 도 처리한다)
   */
  test('직접 입력 인증에서 Basic 을 고르면 아이디·비밀번호가 inlineAuth 로 전송된다 (WD-681)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines/api-call/preview',
      {
        success: true,
        rawJson: '[]',
        rows: [],
        columns: [],
        totalExtractedRows: 0,
        errorMessage: null,
        resolvedUrl: 'https://api.example.com/v1/data',
      },
      { capture: true },
    );

    await addAndOpenApiCallStep(page);
    await page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true }).fill('https://api.example.com/v1/data');

    // 인증 섹션의 방식 선택 — 기본값 「없음」
    await page.locator('[role="combobox"]:has-text("없음")').click();
    await page.getByRole('option', { name: 'Basic Auth' }).click();
    await page.getByLabel('아이디').fill('svc-user');
    const password = page.getByLabel('비밀번호');
    await expect(password).toHaveAttribute('type', 'password');
    await password.fill('secret-pw');

    await page.getByRole('button', { name: '테스트 호출' }).click();
    const req = await capture.waitForRequest();
    expect((req.payload as { inlineAuth?: Record<string, string> }).inlineAuth).toMatchObject({
      authType: 'BASIC',
      username: 'svc-user',
      password: 'secret-pw',
    });
  });

  /**
   * WD-934: 직접 입력 인증(API Key)을 넣은 뒤 저장된 연결로 바꾸면, 화면에 안 보이는 인증 비밀이
   * 저장 본문에 남지 않아야 한다. 연결을 다시 비워 직접 입력으로 돌아오면 인증은 「없음」으로 시작한다.
   */
  test('직접 입력 인증을 넣은 뒤 저장된 연결로 바꾸면 저장 본문에 inlineAuth 가 없다 (WD-934)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 99, name: 'API 파이프라인', steps: [] },
      { capture: true },
    );

    await addAndOpenApiCallStep(page);

    // 직접 입력 인증: API Key
    await page.locator('[role="combobox"]:has-text("없음")').click();
    await page.getByRole('option', { name: 'API Key' }).click();
    await page.getByPlaceholder('API 키를 입력하세요').fill('secret-key');

    // 저장된 연결 선택 → 추가 경로 입력
    await clickConnectionCombobox(page);
    await page.getByRole('option', { name: /공공 데이터 API/ }).click();
    await page.getByPlaceholder('/v1/data', { exact: true }).fill('/data');

    await saveApiCallPipeline(page, 'API 파이프라인');
    const req = await capture.waitForRequest();
    const step = (req.payload as {
      steps: Array<{ apiConnectionId?: number; apiConfig?: { inlineAuth?: unknown; path?: string } }>;
    }).steps[0];
    expect(step.apiConnectionId).toBe(1);
    expect(step.apiConfig?.inlineAuth).toBeUndefined();
    expect(step.apiConfig?.path).toBe('/data');
    expect(JSON.stringify(req.payload)).not.toContain('secret-key');
  });

  test('연결을 골랐다가 직접 입력으로 돌아오면 인증은 없음으로 시작한다 (WD-934)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 99, name: 'API 파이프라인', steps: [] },
      { capture: true },
    );

    await addAndOpenApiCallStep(page);
    await page.locator('[role="combobox"]:has-text("없음")').click();
    await page.getByRole('option', { name: 'API Key' }).click();
    await page.getByPlaceholder('API 키를 입력하세요').fill('secret-key');

    // 연결 선택 후 다시 직접 입력으로 복귀
    await clickConnectionCombobox(page);
    await page.getByRole('option', { name: /공공 데이터 API/ }).click();
    await page.locator('[role="combobox"]:has-text("공공 데이터 API")').click();
    await page.getByRole('option', { name: /직접 입력/ }).click();

    // 인증 선택 상자는 「없음」, 이전 키는 남지 않는다
    await expect(page.locator('[role="combobox"]:has-text("없음")')).toBeVisible();
    await page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true }).fill('https://example.com/api');

    await saveApiCallPipeline(page, 'API 파이프라인');
    const req = await capture.waitForRequest();
    const step = (req.payload as { steps: Array<{ apiConfig?: { inlineAuth?: unknown } }> }).steps[0];
    expect(step.apiConfig?.inlineAuth).toBeUndefined();
    expect(JSON.stringify(req.payload)).not.toContain('secret-key');
  });

  /**
   * TC-7: API_CALL 스텝이 올바른 payload로 저장된다
   * - saved 연결 선택 + path 입력 후 파이프라인 저장
   * - POST /api/v1/pipelines payload에 apiConnectionId, path가 포함되어야 한다
   */
  test('API_CALL 스텝 저장 시 올바른 payload가 전송된다', async ({
    authenticatedPage: page,
  }) => {
    // 파이프라인 저장 API 캡처 설정
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 99, name: 'API 파이프라인', steps: [] },
      { capture: true },
    );

    await addAndOpenApiCallStep(page);

    // 연결 선택
    await clickConnectionCombobox(page);
    await expect(page.getByText('공공 데이터 API')).toBeVisible({ timeout: 5000 });
    await page.getByRole('option', { name: /공공 데이터 API/ }).click();

    // path 입력
    const pathInput = page.getByPlaceholder('/v1/data', { exact: true });
    await pathInput.fill('/v1/data');

    // 스텝 이름 입력 (저장 validation 필수)
    const stepNameInput = page.locator('#step-name');
    await stepNameInput.fill('API 호출 스텝');

    // 파이프라인 이름 입력 (저장 필수 조건)
    const nameInput = page.getByPlaceholder(/파이프라인 이름|이름 입력/).first();
    await nameInput.fill('API 파이프라인');

    // 저장 버튼 클릭
    await page.getByRole('button', { name: '저장', exact: true }).click();

    // 저장 API payload 검증
    const req = await capture.waitForRequest();
    const payload = req.payload as {
      name: string;
      steps: Array<{ scriptType: string; apiConnectionId?: number; apiConfig?: { path?: string } }>;
    };

    expect(payload.name).toBe('API 파이프라인');
    expect(payload.steps).toHaveLength(1);

    const step = payload.steps[0];
    // PipelineStepRequest.scriptType — 백엔드 DTO 필드명
    expect(step.scriptType).toBe('API_CALL');
    // saved 모드: apiConnectionId가 설정되어야 한다
    expect(step.apiConnectionId).toBe(1);
    // path 필드가 apiConfig에 포함되어야 한다
    expect(step.apiConfig?.path).toBe('/v1/data');
  });

  /**
   * TC-8 (회귀): #163 — 스텝 전환 시 headerPairs/queryParamPairs stale 상태 수정 검증
   *
   * 재현 시나리오:
   * 1. 스텝 A(API_CALL)에 헤더 'X-Custom-Key: my-value' 추가 → 상위 상태에 저장
   * 2. 스텝 B(SQL/비어있는 새 스텝) 선택 → ApiCallStepConfig 패널이 사라짐
   * 3. 다시 스텝 A 선택 → ApiCallStepConfig 재마운트
   * 4. 헤더 KvEditor에 'X-Custom-Key'가 표시되어야 한다 (이전엔 빈 상태 고정)
   *
   * 수정: StepConfigPanel에서 ApiCallStepConfig에 key={step.tempId} 부여 →
   * 스텝 전환 시 재마운트되어 useState 초기화 시 최신 apiConfig.headers로 KV 상태 설정.
   */
  test('스텝 전환 후 돌아왔을 때 헤더 KV 상태가 이전 값으로 복원된다 (stale state 회귀)', async ({
    authenticatedPage: page,
  }) => {
    /**
     * #163 회귀 테스트 — 기존 파이프라인 편집 모드 진입 시나리오 사용
     * - API_CALL 스텝(헤더: X-Custom-Key)과 SQL 스텝을 포함한 파이프라인을 로드
     * - API_CALL 스텝 선택 → SQL 스텝 선택 → API_CALL 스텝 재선택
     * - 재선택 시 헤더 KV 상태가 apiConfig.headers 기준으로 초기화되는지 검증
     */
    const apiCallStepApiConfig = {
      headers: { 'X-Custom-Key': 'my-value' },
      queryParams: {},
      method: 'GET',
      customUrl: 'https://api.example.com',
    };

    // 헤더 있는 API_CALL 스텝 + SQL 스텝을 포함한 파이프라인 모킹
    await mockApi(page, 'GET', '/api/v1/pipelines/999', {
      id: 999,
      name: '헤더 테스트 파이프라인',
      description: '',
      isActive: true,
      createdBy: 'testuser',
      steps: [
        {
          id: 10,
          name: 'API 스텝',
          description: '',
          scriptType: 'API_CALL',
          scriptContent: '',
          outputDatasetId: null,
          outputDatasetName: null,
          inputDatasetIds: [],
          dependsOnStepNames: [],
          stepOrder: 0,
          loadStrategy: 'REPLACE',
          apiConfig: apiCallStepApiConfig,
          aiConfig: undefined,
          pythonConfig: undefined,
          apiConnectionId: null,
        },
        {
          id: 11,
          name: 'SQL 스텝',
          description: '',
          scriptType: 'SQL',
          scriptContent: 'SELECT 1',
          outputDatasetId: null,
          outputDatasetName: null,
          inputDatasetIds: [],
          dependsOnStepNames: [],
          stepOrder: 1,
          loadStrategy: 'REPLACE',
          apiConfig: null,
          aiConfig: undefined,
          pythonConfig: undefined,
          apiConnectionId: null,
        },
      ],
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: null,
      updatedBy: null,
    });
    await mockApi(page, 'GET', '/api/v1/pipelines/999/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/999/triggers', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/999/trigger-events', []);
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [], page: 0, size: 1000, totalElements: 0, totalPages: 0,
    });

    // 파이프라인 에디터 편집 모드로 직접 진입
    await page.goto('/pipelines/999');

    // 편집 모드 진입 ("수정" 버튼 클릭)
    await page.getByRole('button', { name: '수정' }).click();

    // API_CALL 스텝 노드(#1) 클릭 → 스텝 패널 열기
    await page.locator('.react-flow__node').first().click();
    await expect(page.locator('#step-name')).toBeVisible({ timeout: 10000 });
    // ApiCallStepConfig Suspense 로딩 완료 대기
    await expect(page.getByText('기본 설정')).toBeVisible({ timeout: 10000 });

    // SQL 스텝 노드(#2) 클릭 → API_CALL 패널 언마운트
    await page.locator('.react-flow__node').nth(1).click();
    await expect(page.locator('#step-name')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('기본 설정')).not.toBeVisible();

    // 다시 API_CALL 스텝 노드(#1) 클릭 → ApiCallStepConfig 재마운트
    await page.locator('.react-flow__node').first().click();
    await expect(page.getByText('기본 설정')).toBeVisible({ timeout: 10000 });

    // 헤더 Collapsible 트리거 클릭 — '헤더' 텍스트 버튼 (Section 컴포넌트의 CollapsibleTrigger)
    // Playwright는 button의 accessible name(텍스트+아이콘)으로 검색하므로 hasText로 매칭
    await page.locator('button').filter({ hasText: /^헤더$/ }).click();

    // key={step.tempId} 수정 덕분에 재마운트 시 apiConfig.headers로 올바르게 초기화됨
    // 수정 전: 빈 상태 고정 / 수정 후: 'X-Custom-Key'/'my-value' 복원
    // input[value] 속성으로 값 확인 (Playwright에서는 getByDisplayValue 미지원)
    await expect(page.locator('input[placeholder="Content-Type"]')).toHaveValue('X-Custom-Key', { timeout: 5000 });
    await expect(page.locator('input[placeholder="application/json"]')).toHaveValue('my-value');
  });

  /**
   * TC-9 (회귀): #560 — 고급 설정 재시도 횟수/타임아웃/최대 실행 시간에
   * 음수·0 등 무의미한 값을 입력해도 즉시 허용 범위로 클램핑되어
   * 잘못된 값이 저장되지 않아야 한다.
   */
  test('고급 설정의 재시도 횟수/타임아웃/최대 실행 시간에 범위를 벗어난 값을 입력하면 클램핑된다 (#560)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 100, name: '클램핑 테스트', steps: [] },
      { capture: true },
    );

    await addAndOpenApiCallStep(page);

    // inline 모드에서 URL 입력 (저장 조건 충족용)
    await page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true }).fill('https://example.com/api');

    // "고급 설정" 섹션 펼치기
    await page.locator('button').filter({ hasText: /^고급 설정$/ }).click();

    const maxRetriesInput = page.getByLabel('재시도 횟수');
    const timeoutInput = page.getByLabel('요청 타임아웃 (ms)');
    const maxDurationInput = page.getByLabel('최대 실행 시간 (ms)');

    await expect(maxRetriesInput).toBeVisible({ timeout: 5000 });

    // 재시도 횟수 상한 초과 → 최대값(10)으로 클램핑 (음수는 정수 표기가 아니라 WD-906 에서 칸 오류로 처리된다)
    await maxRetriesInput.fill('99');
    await maxRetriesInput.blur();
    await expect(maxRetriesInput).toHaveValue('10');

    // 이미 10 인 칸에 100 을 쳐도(커밋값이 10 으로 클램핑돼 prop 불변) blur 하면 칸이 10 으로 돌아온다
    await maxRetriesInput.fill('100');
    await maxRetriesInput.blur();
    await expect(maxRetriesInput).toHaveValue('10');

    // 0 타임아웃 → 최소값(1000ms)으로 클램핑
    await timeoutInput.fill('0');
    await timeoutInput.blur();
    await expect(timeoutInput).toHaveValue('1000');

    // 과도하게 큰 최대 실행 시간 → 최대값(86400000ms)으로 클램핑
    await maxDurationInput.fill('999999999');
    await maxDurationInput.blur();
    await expect(maxDurationInput).toHaveValue('86400000');

    // 스텝/파이프라인 이름 입력 후 저장
    await page.locator('#step-name').fill('API 호출 스텝');
    await page.getByPlaceholder(/파이프라인 이름|이름 입력/).first().fill('클램핑 테스트');
    await page.getByRole('button', { name: '저장', exact: true }).click();

    // 저장 payload에 클램핑된 값이 그대로 전송되는지 검증 — 음수/0/과대값이 저장되지 않아야 한다
    const req = await capture.waitForRequest();
    const payload = req.payload as {
      steps: Array<{ apiConfig?: { retry?: { maxRetries?: number }; timeoutMs?: number; maxDurationMs?: number } }>;
    };
    const apiConfig = payload.steps[0].apiConfig;
    expect(apiConfig?.retry?.maxRetries).toBe(10);
    expect(apiConfig?.timeoutMs).toBe(1000);
    expect(apiConfig?.maxDurationMs).toBe(86_400_000);
  });

  /**
   * WD-906: 숫자 칸이 덜 된 숫자("1e", "-")를 말없이 최솟값으로 바꾸던 문제.
   * 오류 문구를 보이고 원문을 남기며, 비운 뒤 새로 친 값은 중간에 튀지 않고 저장돼야 한다.
   */
  test('API 호출 스텝 고급 설정 — 덜 된 숫자는 최솟값으로 바뀌지 않고 칸 오류가 보이며, 칸을 비우고 5000 을 쳐도 중간에 튀지 않는다 (WD-906)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 101, name: '숫자 칸 테스트', steps: [] },
      { capture: true },
    );

    await openApiCallAdvanced(page);

    const maxRetriesInput = page.getByLabel('재시도 횟수');
    const timeoutInput = page.getByLabel('요청 타임아웃 (ms)');
    await expect(timeoutInput).toBeVisible({ timeout: 5000 });

    // 덜 된 숫자 "1e" — 1000 으로 바뀌지 않고 원문 유지 + 오류 문구
    await timeoutInput.fill('1e');
    await expect(timeoutInput).toHaveValue('1e');
    await expect(timeoutInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('정수를 입력하세요')).toBeVisible();

    // 비우고 5000 — 중간에 튀지 않고 5000 그대로
    await timeoutInput.fill('');
    await timeoutInput.pressSequentially('5000');
    await expect(timeoutInput).toHaveValue('5000');
    await expect(page.getByText('정수를 입력하세요')).toHaveCount(0);

    // 재시도 칸 "-" — 오류·원문 유지
    await maxRetriesInput.fill('-');
    await expect(maxRetriesInput).toHaveValue('-');
    await expect(page.getByText('정수를 입력하세요')).toBeVisible();
    await maxRetriesInput.fill('2');

    await saveApiCallPipeline(page, '숫자 칸 테스트');

    const req = await capture.waitForRequest();
    const payload = req.payload as {
      steps: Array<{ apiConfig?: { retry?: { maxRetries?: number }; timeoutMs?: number } }>;
    };
    expect(payload.steps[0].apiConfig?.timeoutMs).toBe(5000);
    expect(payload.steps[0].apiConfig?.retry?.maxRetries).toBe(2);
  });

  /**
   * WD-906 후속: 하한(1000ms) 미만 값은 입력 중에도 커밋하지 않고 칸 오류로 보이며(타임아웃 5ms 가 상태에 들어가지 않는다),
   * 칸을 떠나면 하한으로 올려 맞춘다. 칸이 무효인 동안은 파이프라인 저장 자체가 막힌다(아래 별도 테스트).
   */
  test('API 호출 스텝 고급 설정 — 하한 미만 값은 커밋되지 않고 칸 오류가 보이며 blur 하면 하한으로 맞춰진다 (WD-906)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 104, name: '하한 테스트', steps: [] },
      { capture: true },
    );

    await openApiCallAdvanced(page);
    const timeoutInput = page.getByLabel('요청 타임아웃 (ms)');
    await expect(timeoutInput).toBeVisible({ timeout: 5000 });

    await timeoutInput.fill('5');
    await expect(timeoutInput).toHaveValue('5');
    await expect(timeoutInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('1000 이상 입력하세요')).toBeVisible();

    // 칸을 떠나면 하한(1000)으로 올려 맞춰지고 오류가 사라진다
    await timeoutInput.blur();
    await expect(timeoutInput).toHaveValue('1000');
    await expect(page.getByText('1000 이상 입력하세요')).toHaveCount(0);

    // 하한으로 커밋됐으므로 저장 요청에 정확히 1000 이 실린다
    await saveApiCallPipeline(page, '하한 테스트');
    const req = await capture.waitForRequest();
    const payload = req.payload as { steps: Array<{ apiConfig?: { timeoutMs?: number } }> };
    expect(payload.steps[0].apiConfig?.timeoutMs).toBe(1000);
  });

  /** WD-906 후속: 타임아웃 칸이 표기 오류·하한 미만인 동안은 파이프라인 저장이 막히고(요청 0건) 이유가 토스트로 보인다 */
  test('API 호출 스텝 고급 설정 — 표기 오류(1e)가 보이는 동안 저장이 막히고, 고치면 저장된다 (WD-906)', async ({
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
  test('API 호출 스텝 — 오류(1e) 칸이 든 고급 설정을 접어도 저장이 막히고 다시 펴면 1e 와 오류가 보인다 (WD-906)', async ({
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
  test('API 호출 스텝 — 오류(1e) 스텝에서 다른 스텝을 클릭해도 저장이 막히고 오류 스텝으로 돌아간다 (WD-906)', async ({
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
  test('API 호출 스텝 — 오류(1e)를 둔 채 다른 탭으로 가 저장해도 막히고 돌아오면 1e 와 오류가 보인다 (WD-906)', async ({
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

  /** WD-906 반려 수정: 오류 칸이 있는 스텝을 지우면 그 스텝의 무효는 풀려 남은 스텝으로 저장된다 */
  test('API 호출 스텝 — 오류(1e) 스텝을 삭제하면 저장 차단이 풀린다 (WD-906)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 109, name: '삭제 해제 테스트', steps: [] },
      { capture: true },
    );

    await openApiCallAdvanced(page);
    await page.locator('#step-name').fill('API 스텝 A');
    await page.getByLabel('요청 타임아웃 (ms)').fill('1e');
    await addApiCallStepHere(page, 'API 스텝 B');

    // 오류 스텝 A 를 골라 삭제한다
    await page.locator('.react-flow__node').filter({ hasText: 'API 스텝 A' }).click();
    await expect(page.locator('#step-name')).toHaveValue('API 스텝 A');
    await page.getByRole('button', { name: '스텝 삭제' }).last().click();
    await page.getByRole('button', { name: '삭제' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(1);

    await page.getByPlaceholder(/파이프라인 이름|이름 입력/).first().fill('삭제 해제 테스트');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const req = await capture.waitForRequest();
    const payload = req.payload as { steps: Array<{ name: string }> };
    expect(payload.steps.map((s) => s.name)).toEqual(['API 스텝 B']);
    await expect(page.getByText('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toHaveCount(0);
  });

  /**
   * WD-906: 칸에 들어갔다가 아무것도 치지 않고 나가기만 해도 blur 보정이 갱신을 보내
   * 기본 설정값(retry·timeoutMs·maxDurationMs)이 저장 본문에 새로 실리던 문제.
   */
  test('API 호출 스텝 고급 설정 — 칸에 들어갔다 나가기만 하면 저장 본문에 기본값이 새로 실리지 않는다 (WD-906)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines',
      { id: 103, name: '탭 통과 테스트', steps: [] },
      { capture: true },
    );

    await openApiCallAdvanced(page);

    // 세 칸에 차례로 포커스를 주고 아무것도 치지 않은 채 떠난다
    for (const label of ['재시도 횟수', '요청 타임아웃 (ms)', '최대 실행 시간 (ms)']) {
      const input = page.getByLabel(label);
      await input.focus();
      await input.blur();
    }

    await saveApiCallPipeline(page, '탭 통과 테스트');

    const req = await capture.waitForRequest();
    const payload = req.payload as {
      steps: Array<{ apiConfig?: { retry?: unknown; timeoutMs?: number; maxDurationMs?: number } }>;
    };
    // 치지 않았으므로 기본값이 본문에 새로 쓰이지 않는다
    expect(payload.steps[0].apiConfig?.retry).toBeUndefined();
    expect(payload.steps[0].apiConfig?.timeoutMs).toBeUndefined();
    expect(payload.steps[0].apiConfig?.maxDurationMs).toBeUndefined();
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

  async function savedConfig(capture: { waitForRequest: () => Promise<{ payload: unknown }> }) {
    const req = await capture.waitForRequest();
    return (req.payload as { steps: Array<{ apiConfig: SavedApiConfig }> }).steps[0].apiConfig;
  }

  /** 붙잡은 응답을 풀고 「호출 URL」 표시를 기다린 뒤 저장해 저장된 apiConfig 를 돌려준다 */
  async function releaseAndSave(
    page: import('@playwright/test').Page,
    gate: { release: () => void },
    capture: { waitForRequest: () => Promise<{ payload: unknown }> },
  ) {
    gate.release();
    await expect(page.getByText('호출 URL')).toBeVisible({ timeout: 10000 });
    await saveApiCallPipeline(page, '미리보기 병합');
    return savedConfig(capture);
  }

  test('테스트 호출 중 요청에 들어가지 않는 설정(최대 실행 시간)을 고치면 응답 뒤 고친 값이 남고 매핑이 채워진다 (WD-935)', async ({
    authenticatedPage: page,
  }) => {
    const { gate, capture } = await startGatedPreview(page);
    // 최대 실행 시간은 미리보기 payload 에 없는 필드 — 요청이 그대로이므로 자동 채움이 일어나야 한다
    await page.locator('button').filter({ hasText: /^고급 설정$/ }).click();
    await page.getByLabel('최대 실행 시간 (ms)').fill('7200000');
    const cfg = await releaseAndSave(page, gate, capture);
    expect(cfg.customUrl).toBe('https://example.com/old');
    expect(cfg.maxDurationMs).toBe(7_200_000);
    expect(cfg.fieldMappings).toEqual([
      { sourceField: 'item_id', targetColumn: 'item_id' },
      { sourceField: 'name', targetColumn: 'name' },
    ]);
  });

  test('테스트 호출 중 데이터 경로를 고치면 응답 뒤 고친 값이 남고 옛 요청 컬럼으로 매핑을 채우지 않는다 (WD-935)', async ({
    authenticatedPage: page,
  }) => {
    const { gate, capture } = await startGatedPreview(page);
    await page.getByPlaceholder('$.data.items').fill('$.edited');
    const cfg = await releaseAndSave(page, gate, capture);
    expect(cfg.customUrl).toBe('https://example.com/old');
    expect(cfg.dataPath).toBe('$.edited');
    expect(cfg.fieldMappings ?? []).toEqual([]);
  });

  test('테스트 호출 중 URL 을 고치면 응답 뒤 고친 URL 이 남고 옛 대상 컬럼으로 매핑을 채우지 않는다 (WD-935)', async ({
    authenticatedPage: page,
  }) => {
    const { gate, capture } = await startGatedPreview(page);
    await page.getByPlaceholder(API_FULL_URL_PLACEHOLDER, { exact: true }).fill('https://example.com/edited-during-call');
    const cfg = await releaseAndSave(page, gate, capture);
    expect(cfg.customUrl).toBe('https://example.com/edited-during-call');
    expect(cfg.fieldMappings ?? []).toEqual([]);
  });

  test('테스트 호출 중 매핑을 직접 채우면 응답 뒤 덮지 않는다 (WD-935)', async ({
    authenticatedPage: page,
  }) => {
    const { gate, capture } = await startGatedPreview(page);
    // 필드 매핑 섹션은 기본으로 열려 있고 새 스텝에는 매핑 행이 없다 — 전제를 확인한 뒤 행을 추가한다
    await expect(page.getByLabel('응답 필드 1')).toHaveCount(0);
    await page.getByRole('button', { name: '매핑 추가' }).click();
    await page.getByLabel('응답 필드 1').fill('mine');
    await page.getByLabel('대상 컬럼 1').fill('my_col');
    const cfg = await releaseAndSave(page, gate, capture);
    expect(cfg.fieldMappings?.[0]).toEqual({ sourceField: 'mine', targetColumn: 'my_col' });
    expect(cfg.fieldMappings?.some((m) => m.sourceField === 'item_id' || m.sourceField === 'name')).toBe(false);
  });

  test('테스트 호출 중 다른 스텝에 갔다 돌아와 데이터 경로를 고쳐도 옛 응답이 덮지 않는다 (WD-935)', async ({
    authenticatedPage: page,
  }) => {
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

  /**
   * WD-1464: 테스트 호출이 채우는 대상 컬럼이 저장 검증(이름 형식·예약어·중복)과 같은 규칙을 쓴다 —
   * 시스템이 채운 값이라 사용자가 아무것도 고치지 않고도 그대로 저장이 통과해야 한다.
   * 라우트 → 페이지 → 미리보기 API → 자동 채움 → 저장 API 흐름이라 @wiring (판정 태그 — 기준선은 새 테스트에 태그를 단다).
   */
  test('테스트 호출 자동 채움이 대상 컬럼을 저장 규칙에 맞게 정규화한다 (WD-1464)', { tag: ['@wiring'] }, async ({
    authenticatedPage: page,
  }) => {
    const preview = {
      success: true,
      rawJson: '{"items":[{"userId":1,"id":7,"title":"a"}]}',
      rows: [{ userId: '1', id: '7', title: 'a' }],
      columns: ['userId', 'id', 'title'],
      totalExtractedRows: 1,
      errorMessage: null,
      resolvedUrl: 'https://example.com/todos',
    };
    const { gate, capture } = await startGatedPreview(page, preview);
    // 요청을 받아야 저장이 검증을 통과한 것이다 — 검증에 막히면 waitForRequest 가 넘지 않는다
    const cfg = await releaseAndSave(page, gate, capture);
    expect(cfg.fieldMappings).toEqual([
      { sourceField: 'userId', targetColumn: 'user_id' },
      { sourceField: 'id', targetColumn: 'id_1' },
      { sourceField: 'title', targetColumn: 'title' },
    ]);
  });
});
