import { createDataset, createDatasetDetail } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetMocks } from '../../fixtures/dataset.fixture';

// 생성·수정·삭제 진입점은 권한이 있을 때만 보인다(WD-144) — 기본 인증 fixture 는 권한이 비어 있으므로 쓰기 흐름을 검증하는 이 spec 은
// 데이터셋 쓰기 권한(dataset:write·dataset:delete 포함)을 준다. 조회 전용 노출은 dataset-list-permissions.spec.ts 가 검증한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터셋 생성 페이지 E2E 테스트
 * - 폼 렌더링, 유효성 검사, 취소 플로우, 서버 에러, API payload 검증을 수행한다.
 */
test.describe('데이터셋 생성 페이지', () => {
  test('생성 폼이 올바르게 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 카테고리 API 모킹 (폼에서 카테고리 셀렉트 박스에 사용)
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '새 데이터셋' })).toBeVisible();

    // 필수 입력 필드 확인
    await expect(page.getByLabel('데이터셋 이름')).toBeVisible();
    await expect(page.getByLabel('테이블명')).toBeVisible();

    // 제출 버튼 및 취소 버튼 확인
    await expect(page.getByRole('button', { name: '만들기' })).toBeVisible();
    await expect(page.getByRole('button', { name: '취소' })).toBeVisible();

    // 섹션 헤더 확인
    await expect(page.getByRole('heading', { name: '기본 정보' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '칼럼 정의' })).toBeVisible();
  });

  test('칼럼 정의 아래 칼럼 머리글은 h3 로 위계가 이어진다 (WD-1259)', async ({
    authenticatedPage: page,
  }) => {
    // 스크린리더 사용자는 머리글 목록으로 페이지를 탐색한다(WCAG SC 1.3.1).
    // h2「칼럼 정의」 바로 아래 칼럼 카드 제목이 h4 면 h3 단계를 건너뛰므로 h3 여야 한다.
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');

    // 머리글 단계별 목록을 locator 단언으로 비교한다(자동 재시도라 늦게 그려져도 안정적).
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(['기본 정보', '칼럼 정의']);
    await expect(page.getByRole('heading', { level: 3 })).toHaveText(['칼럼 1']);

    // 칼럼을 추가해도 새 카드 제목 역시 h3 로 이어진다
    await page.getByRole('button', { name: '칼럼 추가' }).click();
    await expect(page.getByRole('heading', { level: 3 })).toHaveText(['칼럼 1', '칼럼 2']);

    // 페이지 전체에 h4 는 남지 않는다(h2 → h4 로 단계가 건너뛰던 회귀 방지)
    await expect(page.getByRole('heading', { level: 4 })).toHaveCount(0);
  });

  test('필수 필드 없이 제출 시 인라인 유효성 에러만 표시되고 토스트는 노출되지 않는다 (#69)', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');

    // 빈 폼 상태에서 생성 버튼 클릭 — onInvalid 콜백이 실행된다
    await page.getByRole('button', { name: '만들기' }).click();

    // 각 필드 인라인 에러 메시지 확인 (Zod + react-hook-form)
    await expect(page.getByText('데이터셋 이름을 입력하세요')).toBeVisible();
    await expect(page.getByText('테이블명을 입력하세요')).toBeVisible();
    await expect(page.getByText('칼럼명을 입력하세요')).toBeVisible();

    // 폼 검증 실패 시 중복 토스트가 노출되지 않는지 확인 (#69 회귀 방지)
    // 인라인 에러로 충분히 명확한 컨텍스트가 제공되므로 일반 토스트는 제거됨
    await expect(
      page.getByText('입력값을 확인해주세요. 필수 항목이 누락되었거나 형식이 올바르지 않습니다.'),
    ).toHaveCount(0);

    // 첫 번째 에러 필드(name)에 자동 포커스가 이동하는지 검증
    await expect(page.getByLabel('데이터셋 이름')).toBeFocused();
  });

  test('취소 버튼 클릭 시 목록 페이지로 이동한다', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');

    // 취소 버튼 클릭
    await page.getByRole('button', { name: '취소' }).click();

    // 데이터셋 목록 페이지로 이동 확인
    await expect(page).toHaveURL('/data/datasets');
  });

  test('서버 에러(409 중복) 시 에러 메시지를 표시한다', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);

    // 데이터셋 생성 API를 409 충돌 에러로 모킹
    await mockApi(
      page,
      'POST',
      '/api/v1/datasets',
      { status: 409, message: '이미 존재하는 테이블명입니다.' },
      { status: 409 },
    );

    await page.goto('/data/datasets/new');

    // 데이터셋 이름과 테이블명 입력
    await page.getByLabel('데이터셋 이름').fill('테스트 데이터셋');
    await page.getByLabel('테이블명').fill('test_dataset');

    // SchemaBuilder의 첫 번째 칼럼명 입력 (필수)
    await page.getByPlaceholder('예: user_id').fill('col_name');

    // 생성 버튼 클릭
    await page.getByRole('button', { name: '만들기' }).click();

    // handleApiError가 표시하는 정확한 서버 에러 메시지 확인 (Sonner 토스트)
    await expect(page.locator('[data-sonner-toast]').getByText('이미 존재하는 테이블명입니다.')).toBeVisible();
    // WD-1491: 토스트와 별개로 같은 사유가 폼 안(role=alert)에도 남는다
    await expect(page.getByRole('alert').filter({ hasText: '이미 존재하는 테이블명입니다.' })).toBeVisible();
  });

  test('폼 입력 후 정상 생성 시 상세 페이지로 이동한다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);

    // 데이터셋 생성 POST API를 capture: true로 모킹하여 payload를 캡처한다
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/datasets',
      { id: 99, name: '신규 데이터셋' },
      { capture: true },
    );

    // 상세 페이지 이동 후 필요한 API 모킹
    const detail99 = createDatasetDetail({ id: 99 });
    await mockApi(page, 'GET', '/api/v1/datasets/99', detail99);
    await mockApi(page, 'GET', '/api/v1/datasets/99/data', {
      columns: detail99.columns,
      rows: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
    await mockApi(page, 'GET', '/api/v1/datasets/99/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/99/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', ['sample']);

    await page.goto('/data/datasets/new');

    // 필수 필드 입력
    await page.getByLabel('데이터셋 이름').fill('신규 데이터셋');
    await page.getByLabel('테이블명').fill('new_dataset');

    // SchemaBuilder의 첫 번째 칼럼명 입력 (필수, 영문 소문자로 시작)
    await page.getByPlaceholder('예: user_id').fill('col_name');

    // 생성 버튼 클릭
    await page.getByRole('button', { name: '만들기' }).click();

    // API에 전달된 payload 검증 — 입력값이 정확히 전달되는지 확인한다
    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '신규 데이터셋',
      tableName: 'new_dataset',
      storageType: 'TABLE',
      originType: 'SOURCE',
      columns: [expect.objectContaining({ columnName: 'col_name' })],
    });

    // 성공 후 상세 페이지(/data/datasets/99)로 이동 확인
    await expect(page).toHaveURL('/data/datasets/99');
  });

  test('URL 의 originType=TEMP 는 무시하고 SOURCE 로 생성 요청한다 (TEMP 는 파이프라인 전용)', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/datasets',
      { id: 99, name: '신규 데이터셋' },
      { capture: true },
    );

    await page.goto('/data/datasets/new?storageType=TABLE&originType=TEMP');
    await page.getByLabel('데이터셋 이름').fill('신규 데이터셋');
    await page.getByLabel('테이블명').fill('new_dataset');
    await page.getByPlaceholder('예: user_id').fill('col_name');
    await page.getByRole('button', { name: '만들기' }).click();

    // 서버가 예약 출처(TEMP)를 400 으로 거부하므로 클라이언트는 애초에 보내지 않는다.
    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({ originType: 'SOURCE' });
    expect(req.payload).not.toHaveProperty('sourcePipelineStepId');
  });

  test('테이블명에 대문자 입력 시 유효성 에러가 표시된다', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');

    // 이름과 대문자가 포함된 유효하지 않은 테이블명 입력
    await page.getByLabel('데이터셋 이름').fill('테스트');
    await page.getByLabel('테이블명').fill('InvalidName');

    // SchemaBuilder의 첫 번째 칼럼명 입력 (칼럼 유효성은 통과)
    await page.getByPlaceholder('예: user_id').fill('col1');

    // 생성 버튼 클릭 — Zod 스키마가 onSubmit 모드이므로 제출 시 검증된다
    await page.getByRole('button', { name: '만들기' }).click();

    // createDatasetSchema의 tableName regex 규칙에서 발생하는 인라인 에러 메시지 확인
    // 이 에러는 Zod resolver가 개별 필드 에러로 처리하여 <p> 태그로 폼 아래 표시된다
    await expect(
      page.getByText('영문 소문자, 숫자, 밑줄만 사용 가능합니다'),
    ).toBeVisible();
  });

  test('제출 전 입력 중에도 형식에 안 맞는 테이블명에는 "사용 가능" 메시지가 뜨지 않는다 (#644)', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');

    // 형식 규칙(영문 소문자로 시작, 소문자·숫자·밑줄만 허용) 위반 값 입력 —
    // 아직 "생성" 버튼을 누르지 않았으므로 formState.errors는 채워지지 않은 상태다.
    await page.getByLabel('테이블명').fill('1invalid-table name!');

    // 중복 검사 debounce(400ms)가 끝날 때까지 대기
    await page.waitForTimeout(600);

    // 회귀 확인: 형식이 잘못됐음에도 "사용 가능한 테이블명입니다"가 표시되면 안 된다
    await expect(page.getByText('사용 가능한 테이블명입니다.')).toHaveCount(0);

    // 정상 케이스 회귀 없음 확인: 형식이 유효한 이름을 입력하면 "사용 가능" 메시지가 정상적으로 뜬다
    await page.getByLabel('테이블명').fill('valid_table_name');
    await page.waitForTimeout(600);
    await expect(page.getByText('사용 가능한 테이블명입니다.')).toBeVisible();
  });

  // WD-512: 칼럼 삭제 「×」 버튼은 아이콘뿐이라 접근 이름이 없었다(axe button-name).
  // 카드 제목 「칼럼 N」과 같은 번호로 「칼럼 N 삭제」 이름을 갖고, 그 이름으로 찾아 누를 수 있어야 한다.
  test('칼럼 삭제 버튼은 「칼럼 N 삭제」 이름을 갖고, 칼럼이 하나면 비활성이다 (WD-512)', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');

    // 칼럼이 하나뿐이면 삭제할 수 없다
    await expect(page.getByRole('button', { name: '칼럼 1 삭제' })).toBeDisabled();

    // 칼럼을 하나 더 추가하면 두 삭제 버튼이 번호로 구분된다
    await page.getByRole('button', { name: '칼럼 추가' }).click();
    await expect(page.getByRole('heading', { name: '칼럼 2', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '칼럼 2 삭제' })).toBeEnabled();
    await expect(page.getByRole('button', { name: '칼럼 1 삭제' })).toBeEnabled();

    // 첫 칼럼을 지우면 카드가 하나만 남고, 남은 칼럼의 삭제 버튼은 다시 비활성이다
    await page.getByRole('button', { name: '칼럼 1 삭제' }).click();
    await expect(page.getByRole('heading', { name: /^칼럼 \d+$/ })).toHaveCount(1);
    await expect(page.getByRole('button', { name: '칼럼 2 삭제' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '칼럼 1 삭제' })).toBeDisabled();
  });
});

/**
 * WD-754 — 서버 목록이 임시(TEMP) 데이터셋을 기본으로 숨기게 됐지만, 이름·테이블명 중복 검사는
 * 임시와 겹치는 이름도 알려야 한다(만들면 서버 409). 그래서 중복 검색은 includeTemp=true 로 조회한다.
 */
test.describe('데이터셋 생성 — 임시 데이터셋과의 이름 중복 (WD-754)', () => {
  test('임시 데이터셋과 같은 이름·테이블명이면 includeTemp=true 로 찾아 「이미 사용 중」을 알린다', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    const temp = createDataset({ id: 77, name: '임시 정제 결과', tableName: 'tmp_clean_result', originType: 'TEMP' });
    // 서버 계약대로 includeTemp=true 일 때만 TEMP 를 돌려주는 목록 모킹 (setupDatasetMocks 의 목록 모킹보다 나중에 등록해 우선한다)
    const urls: URL[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/datasets',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const url = new URL(route.request().url());
        urls.push(url);
        const content = url.searchParams.get('includeTemp') === 'true' ? [temp] : [];
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPageResponse(content)),
        });
      },
    );

    await page.goto('/data/datasets/new');
    await page.getByLabel('데이터셋 이름').fill('임시 정제 결과');
    await page.getByLabel('테이블명').fill('tmp_clean_result');

    await expect(page.getByText('이미 사용 중인 이름입니다.')).toBeVisible();
    await expect(page.getByText('이미 사용 중인 테이블명입니다.')).toBeVisible();
    // 두 중복 검색 모두 includeTemp=true 를 실었다
    const nameReq = urls.find((u) => u.searchParams.get('search') === '임시 정제 결과');
    const tableReq = urls.find((u) => u.searchParams.get('search') === 'tmp_clean_result');
    expect(nameReq?.searchParams.get('includeTemp')).toBe('true');
    expect(tableReq?.searchParams.get('includeTemp')).toBe('true');
  });
});
