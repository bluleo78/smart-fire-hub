import { createAdminUserDetail } from '../../factories/auth.factory';
import { createCategories, createColumn, createDatasetDetail } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';
import { expectMinHitTarget } from '../../fixtures/hit-target';
import { readFocusStyle, tabUntilFocused } from '../../fixtures/keyboard-focus';

/**
 * 데이터셋 상세 페이지에서 공통으로 필요한 API 모킹 설정
 * - 상세 페이지는 카테고리 목록, 태그 목록을 추가로 호출한다.
 */
async function setupDetailPageMocks(page: import('@playwright/test').Page, datasetId = 1) {
  await setupDatasetDetailMocks(page, datasetId);
  // useCategories() 훅 — 카테고리 셀렉트 박스에 사용 (동적 import → 정적 import로 교체)
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  // useTags() 훅 — 태그 자동완성에 사용
  await mockApi(page, 'GET', '/api/v1/datasets/tags', ['sample', 'test']);
}

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
// 개별 테스트가 다른 권한을 주면 그쪽이 나중에 등록돼 이긴다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터셋 상세 페이지 E2E 테스트
 * - 상세 정보 렌더링, 탭 전환, 에러 처리, 즐겨찾기, 태그 기능을 검증한다.
 */
test.describe('데이터셋 상세 페이지', () => {
  test('데이터셋 상세 정보가 올바르게 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1');

    // 데이터셋 이름 표시 확인 (createDatasetDetail의 기본값)
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 테이블명 표시 확인 (헤더 영역의 font-mono span)
    await expect(page.getByText('test_dataset').first()).toBeVisible();

    // 태그 표시 확인 (createDatasetDetail에서 tags: ['테스트', '샘플'])
    await expect(page.getByText('테스트').first()).toBeVisible();
    await expect(page.getByText('샘플').first()).toBeVisible();

    // rowCount '100' 표시 확인 (createDatasetDetail의 기본값 rowCount: 100)
    await expect(page.getByText('100').first()).toBeVisible();

    // 데이터셋 유형 배지 — originType: 'SOURCE' → '원본' 표시
    await expect(page.getByText('원본').first()).toBeVisible();
  });

  test('탭이 올바르게 렌더링되고 전환된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1');

    // 기본 탭(정보)이 활성화되어 있는지 확인
    await expect(page.getByRole('tab', { name: '정보' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '필드' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '데이터' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '이력' })).toBeVisible();

    // "필드" 탭 클릭 후 탭 전환 확인
    await page.getByRole('tab', { name: '필드' }).click();
    await expect(page.getByRole('tab', { name: '필드' })).toHaveAttribute('data-state', 'active');
  });

  /**
   * 회귀 테스트 (issue #14): ?tab=data URL 파라미터가 탭 초기화에 반영되지 않는 버그
   * - URL에 ?tab=data가 있으면 '데이터' 탭이 활성화되어야 한다
   * - 직접 URL 접근·새로고침 시에도 올바른 탭이 유지되어야 한다
   */
  test('?tab=data URL 파라미터로 직접 접근 시 데이터 탭이 활성화된다', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    // ?tab=data 파라미터를 포함한 URL로 직접 접근
    await page.goto('/data/datasets/1?tab=data');

    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // URL 파라미터에 따라 '데이터' 탭이 선택되어야 한다 (issue #14 회귀 방지)
    await expect(page.getByRole('tab', { name: '데이터' })).toHaveAttribute('data-state', 'active');
    // '정보' 탭은 비활성 상태여야 한다
    await expect(page.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'inactive');
  });

  /**
   * 회귀 테스트 (issue #14): ?tab=columns URL 파라미터로 접근 시 필드 탭이 활성화된다
   */
  test('?tab=columns URL 파라미터로 직접 접근 시 필드 탭이 활성화된다', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1?tab=columns');

    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // '필드' 탭이 활성화되어야 한다
    await expect(page.getByRole('tab', { name: '필드' })).toHaveAttribute('data-state', 'active');
  });

  /**
   * 탭 클릭 시 URL ?tab= 파라미터가 업데이트된다 (링크 공유·뒤로가기 지원)
   */
  test('탭 클릭 시 URL ?tab= 파라미터가 동기화된다', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1');

    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // '데이터' 탭 클릭 후 URL 파라미터가 ?tab=data로 업데이트되어야 한다
    await page.getByRole('tab', { name: '데이터' }).click();
    await expect(page).toHaveURL(/[?&]tab=data/);

    // '정보' 탭 클릭 후 기본 탭이므로 URL에서 tab 파라미터가 제거되어야 한다
    await page.getByRole('tab', { name: '정보' }).click();
    await expect(page).not.toHaveURL(/[?&]tab=/);
  });

  /**
   * WD-851: 저장소 기능 조회 실패(직접 목 500 — 공용 목이 생겨도 재현이 사라지지 않게)로 데이터 탭 마운트 때 rowSearch 가 흔들려,
   * 라우터 transition 대기 중 효과가 낡은 URL 로 탭을 되돌리던 경쟁을 CPU 8배 늦춤으로 재현한다.
   */
  test('부하 아래 탭 클릭 직후 URL 반영 전에 고른 탭이 되돌아가지 않는다 (WD-851)', async ({ authenticatedPage: page }) => {
    test.setTimeout(60_000);
    await setupDetailPageMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/data-store/capabilities', { message: 'capabilities 조회 실패' }, { status: 500 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 8 });
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible({ timeout: 30_000 });

    await page.getByRole('tab', { name: '데이터' }).click();
    await expect(page).toHaveURL(/[?&]tab=data/);

    await page.getByRole('tab', { name: '정보' }).click();
    await expect(page.getByRole('tab', { name: '정보' })).toHaveAttribute('aria-selected', 'true');
    await expect(page).not.toHaveURL(/[?&]tab=/);
  });

  test('뒤로 가기 버튼 클릭 시 목록 페이지로 이동한다', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    // 목록 페이지로 돌아갈 때 필요한 API 모킹 (동적 import → 정적 import로 교체)
    const { createDatasets } = await import('../../factories/dataset.factory');
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(createDatasets(5)));

    await page.goto('/data/datasets/1');

    // 페이지가 완전히 로드될 때까지 대기 (heading 표시 확인)
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // ArrowLeft 뒤로 가기 버튼 클릭 — main 영역 첫 번째 버튼
    await page.locator('main button').first().click();

    // 데이터셋 목록 페이지로 이동 확인
    await expect(page).toHaveURL('/data/datasets');
  });

  test('존재하지 않는 데이터셋(404) 접근 시 상세 대신 찾을 수 없다는 안내가 보인다', async ({
    authenticatedPage: page,
  }) => {
    // 404 응답으로 모킹 — 상세 제목 대신 화면 안 안내(WD-581)가 보인다
    await mockApi(page, 'GET', '/api/v1/datasets/9999', { message: 'Not found' }, { status: 404 });
    // 정적 import 사용 (파일 최상단의 createCategories 활용)
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets/9999');

    // 404 시 상세 제목은 없고 안내 제목이 보인다
    await expect(page.getByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).not.toBeVisible();
  });

  test('즐겨찾기 버튼이 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);

    // PUT /api/v1/datasets/1/favorite 호출 캡처 — 버튼 클릭 시 API가 실제로 호출되는지 검증(WD-388: 토글 POST 대신 원하는 상태)
    const favoriteCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/datasets/1/favorite',
      { favorited: true },
      { capture: true },
    );

    await page.goto('/data/datasets/1');

    // 페이지 로드 대기
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 즐겨찾기 버튼 확인 (title 속성으로 식별)
    const favoriteBtn = page.locator('button[title="즐겨찾기 추가"], button[title="즐겨찾기 해제"]');
    await expect(favoriteBtn).toBeVisible();

    // 즐겨찾기 버튼 클릭 후 API 호출 검증
    await favoriteBtn.click();
    const req = await favoriteCapture.waitForRequest();
    // PUT 요청이 올바른 엔드포인트로 전송되었는지 확인
    expect(req.url.pathname).toBe('/api/v1/datasets/1/favorite');
  });

  test('즐겨찾기 별 버튼은 최소 클릭 타깃 32×32 이상이고 접근 이름·키보드 포커스 링을 가진다(WD-1342)', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // title 만 있던 때와 달리 aria-label 로 접근 이름이 명시적으로 제공되어야 한다
    const favoriteBtn = page.getByRole('button', { name: '즐겨찾기 추가' });
    await expect(favoriteBtn).toHaveAttribute('aria-label', '즐겨찾기 추가');
    // WD-1342: 목록(WD-880)과 같은 최소 클릭 타깃 — 기준값은 공용 MIN_HIT(fixtures/hit-target)를 따른다
    await expectMinHitTarget(favoriteBtn, '즐겨찾기 별');

    // 키보드(Tab)만으로 닿았을 때 :focus-visible 이 적용되어 공통 Button 과 같은 포커스 링(box-shadow)이 보여야 한다
    await tabUntilFocused(page, favoriteBtn);
    const focus = await readFocusStyle(favoriteBtn);
    expect(focus.focusVisible).toBe(true);
    expect(focus.boxShadow).not.toBe('none');
  });

  test('즐겨찾기 해제 상태도 같은 크기·aria-label(해제)을 가진다(WD-1342)', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    // 나중에 등록한 모킹이 이기므로 상세 응답만 즐겨찾기 상태로 덮어쓴다
    await mockApi(page, 'GET', '/api/v1/datasets/1', createDatasetDetail({ id: 1, isFavorite: true }));
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    const favoriteBtn = page.getByRole('button', { name: '즐겨찾기 해제' });
    await expect(favoriteBtn).toHaveAttribute('aria-label', '즐겨찾기 해제');
    await expectMinHitTarget(favoriteBtn, '즐겨찾기 해제 별');
  });

  // 포커스 링은 키보드 포커스(:focus-visible)에서만 보여야 한다 — focus-visible:ring 이 focus:ring 으로 바뀌면
  // 마우스 클릭 뒤에도 링이 남으므로, 클릭으로 포커스를 준 뒤 링이 없는지 단언해 그 회귀를 막는다(WD-1342 리뷰 후속)
  test('즐겨찾기 별은 마우스로 클릭했을 때는 포커스 링을 보이지 않는다(WD-1342)', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    await mockApi(page, 'PUT', '/api/v1/datasets/1/favorite', { favorited: true });
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 클릭하면 상태가 바뀌어 접근 이름도 바뀌므로, 추가·해제 어느 쪽이든 잡는 이름으로 찾는다
    const favoriteBtn = page.getByRole('button', { name: /^즐겨찾기 (추가|해제)$/ });
    await favoriteBtn.click();
    await expect(favoriteBtn).toBeFocused();

    const focus = await readFocusStyle(favoriteBtn);
    expect(focus.focusVisible).toBe(false);
    expect(focus.boxShadow).toBe('none');
  });

  test('즐겨찾기 상태인 데이터셋은 채워진 별 아이콘을 표시한다', async ({
    authenticatedPage: page,
  }) => {
    // isFavorite: true로 설정한 데이터셋 모킹
    const detail = createDatasetDetail({ id: 1, isFavorite: true });
    await mockApi(page, 'GET', '/api/v1/datasets/1', detail);
    await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
      columns: detail.columns,
      rows: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    // 정적 import 사용 (파일 최상단의 createCategories 활용)
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets/1');

    // 페이지 로드 대기
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 즐겨찾기 해제 버튼이 표시되어야 한다 (이미 즐겨찾기된 상태)
    const favoriteBtn = page.locator('button[title="즐겨찾기 해제"]');
    await expect(favoriteBtn).toBeVisible();
  });

  test('태그 추가 버튼이 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1');

    // 페이지 로드 대기
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 태그 추가 버튼(+ 아이콘 버튼, title="태그 추가") 확인
    await expect(page.locator('button[title="태그 추가"]')).toBeVisible();
  });

  test('GEOMETRY 컬럼이 있는 데이터셋은 "지도" 탭을 표시한다', async ({
    authenticatedPage: page,
  }) => {
    // GEOMETRY 타입 컬럼을 포함하는 데이터셋 모킹
    const detail = createDatasetDetail({
      id: 1,
      columns: [
        createColumn(),
        createColumn({
          id: 99,
          columnName: 'geom',
          displayName: 'Geometry',
          dataType: 'GEOMETRY',
          isPrimaryKey: false,
          columnOrder: 1,
        }),
      ],
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1', detail);
    await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
      columns: detail.columns,
      rows: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // hasGeometry=true → "지도" 탭이 표시되어야 한다
    await expect(page.getByRole('tab', { name: '지도' })).toBeVisible();
  });

  test('GEOMETRY 컬럼 없는 데이터셋은 "지도" 탭을 표시하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // hasGeometry=false → "지도" 탭 없음
    await expect(page.getByRole('tab', { name: '지도' })).not.toBeVisible();
  });

  test('CERTIFIED 상태 데이터셋은 인증 배지를 표시한다', async ({
    authenticatedPage: page,
  }) => {
    const detail = createDatasetDetail({
      id: 1,
      status: 'CERTIFIED',
      statusNote: '공식 인증 데이터셋',
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1', detail);
    await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
      columns: detail.columns,
      rows: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // CERTIFIED 뱃지 확인 (소스: "✓ Certified")
    await expect(page.getByText(/Certified/)).toBeVisible();
    // statusNote 표시 확인
    await expect(page.getByText('공식 인증 데이터셋')).toBeVisible();
  });

  test('DEPRECATED 상태 데이터셋은 사용 중단 배지를 표시한다', async ({
    authenticatedPage: page,
  }) => {
    const detail = createDatasetDetail({
      id: 1,
      status: 'DEPRECATED',
      statusNote: '더 이상 사용되지 않는 데이터셋',
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1', detail);
    await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
      columns: detail.columns,
      rows: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // DEPRECATED 뱃지 확인 (소스: "Deprecated")
    await expect(page.getByText('Deprecated')).toBeVisible();
  });

  test('태그 추가 — POST payload 검증', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);

    const addTagCapture = await mockApi(
      page,
      'POST',
      '/api/v1/datasets/1/tags',
      { id: 1, tags: ['테스트', '샘플', '신규태그'] },
      { capture: true },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 태그 추가 버튼(+) 클릭 → Popover 열기
    await page.locator('button[title="태그 추가"]').click();

    // 태그 입력 (Popover 내 input)
    const tagInput = page.getByPlaceholder(/태그 입력|새 태그/);
    await tagInput.fill('신규태그');

    // Enter로 태그 추가 제출
    await tagInput.press('Enter');

    // POST payload 검증
    const req = await addTagCapture.waitForRequest();
    expect(req.payload).toMatchObject({ tagName: '신규태그' });
  });

  test('태그 입력창에 길이 제한(maxLength)이 걸려있다 (#530)', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    await page.locator('button[title="태그 추가"]').click();

    // 백엔드 dataset_tag.tag_name 컬럼 제약(VARCHAR(50))과 동일하게
    // 클라이언트 입력창도 50자로 제한되어야 한다
    const tagInput = page.getByPlaceholder(/태그 입력|새 태그/);
    await expect(tagInput).toHaveAttribute('maxlength', '50');

    // 50자를 초과하는 값을 fill해도 maxLength에 의해 잘려서 반영된다
    await tagInput.fill('가'.repeat(100));
    await expect(tagInput).toHaveValue('가'.repeat(50));
  });

  test('태그 추가 실패 시 백엔드 검증 메시지를 토스트로 노출한다 (#530)', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);

    // 백엔드 400 응답 — 길이 초과 등 검증 오류 메시지
    await mockApi(
      page,
      'POST',
      '/api/v1/datasets/1/tags',
      { message: '태그 이름은 50자를 초과할 수 없습니다.' },
      { status: 400 },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    await page.locator('button[title="태그 추가"]').click();

    const tagInput = page.getByPlaceholder(/태그 입력|새 태그/);
    await tagInput.fill('신규태그');
    await tagInput.press('Enter');

    // 고정 문구가 아니라 백엔드 ErrorResponse.message가 그대로 노출되어야 한다
    await expect(page.getByText('태그 이름은 50자를 초과할 수 없습니다.')).toBeVisible();
    await expect(page.getByText('태그 추가에 실패했습니다.')).not.toBeVisible();
  });

  /**
   * WD-145: 띄어쓰기·특수문자 태그는 서버가 거절하는데 예전에는 「태그 추가에 실패했습니다」만 보였다.
   * 입력 단계에서 허용 문자를 안내하고, 어기면 같은 자리에 사유를 보이며 요청을 보내지 않는다.
   */
  test('띄어쓰기 태그는 입력창 아래에 사유를 보이고 요청을 보내지 않는다 (WD-145)', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    let postCount = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1/tags',
      (route) => {
        if (route.request().method() === 'POST') postCount += 1;
        return route.fulfill({ status: 201, body: '' });
      },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();
    await page.locator('button[title="태그 추가"]').click();

    const tagInput = page.getByPlaceholder(/태그 입력|새 태그/);
    const hint = page.locator('#tag-input-hint');
    // 입력 전에는 허용 문자 안내가 보인다
    await expect(hint).toHaveText('한글·영문·숫자·밑줄(_)·하이픈(-), 50자 이하');

    await tagInput.fill('데이터 분석');
    await expect(hint).toHaveText(
      '태그에는 한글·영문·숫자·밑줄(_)·하이픈(-)만 쓸 수 있습니다. 띄어쓰기는 밑줄(_)이나 하이픈(-)으로 바꿔 입력하세요.',
    );
    await expect(tagInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('button', { name: '추가', exact: true })).toBeDisabled();

    // Enter 로도 보내지 않는다
    await tagInput.press('Enter');
    await page.waitForTimeout(300);
    expect(postCount).toBe(0);
    await expect(page.getByText('태그 추가에 실패했습니다.')).toHaveCount(0);

    // HTML 같은 특수문자도 같은 사유
    await tagInput.fill('<b>x</b>');
    await expect(hint).toContainText('만 쓸 수 있습니다');

    // 밑줄로 바꾸면 안내가 돌아오고 추가할 수 있다
    await tagInput.fill('데이터_분석');
    await expect(hint).toHaveText('한글·영문·숫자·밑줄(_)·하이픈(-), 50자 이하');
    await expect(tagInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('button', { name: '추가', exact: true })).toBeEnabled();
  });

  test('밑줄·하이픈이 든 태그는 그대로 보낸다 (WD-145)', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    const addTagCapture = await mockApi(page, 'POST', '/api/v1/datasets/1/tags', {}, { capture: true, status: 201 });

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();
    await page.locator('button[title="태그 추가"]').click();
    const tagInput = page.getByPlaceholder(/태그 입력|새 태그/);
    await tagInput.fill('fire-2026_통계');
    await page.getByRole('button', { name: '추가', exact: true }).click();

    const req = await addTagCapture.waitForRequest();
    expect(req.payload).toEqual({ tagName: 'fire-2026_통계' });
  });

  test('서버가 중복(409)으로 거절하면 그 사유를 보인다 (WD-145)', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    // 화면의 태그 목록이 낡아 클라이언트 중복 검사를 통과했지만 서버에는 이미 있는 경우
    await mockApi(
      page,
      'POST',
      '/api/v1/datasets/1/tags',
      { status: 409, error: 'Conflict', message: '이미 추가된 태그입니다: 신규태그' },
      { status: 409 },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();
    await page.locator('button[title="태그 추가"]').click();
    const tagInput = page.getByPlaceholder(/태그 입력|새 태그/);
    await tagInput.fill('신규태그');
    await tagInput.press('Enter');

    await expect(page.getByText('이미 추가된 태그입니다: 신규태그')).toBeVisible();
    await expect(page.getByText('태그 추가에 실패했습니다.')).toHaveCount(0);
  });

  test('기존 태그 X 버튼 클릭 — DELETE 호출 검증', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);

    let removeTagCalled = false;
    await page.route(
      (url) => url.pathname.startsWith('/api/v1/datasets/1/tags/'),
      (route) => {
        if (route.request().method() === 'DELETE') {
          removeTagCalled = true;
          return route.fulfill({ status: 204, body: '' });
        }
        return route.fallback();
      },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // "테스트" 태그의 X 버튼 클릭 (태그 badge 내 X 아이콘)
    const testTagBadge = page.locator('[data-slot="badge"]').filter({ hasText: '테스트' });
    await testTagBadge.getByRole('button').click();

    await expect.poll(() => removeTagCalled).toBe(true);
  });

  test('이미 지워진 태그를 제거하면 서버 사유를 보이고 상세를 다시 읽는다 (WD-242)', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    // 다른 탭에서 이미 지운 태그 — 서버는 404 와 한국어 사유를 준다
    await page.route(
      (url) => url.pathname.startsWith('/api/v1/datasets/1/tags/'),
      (route) => {
        if (route.request().method() === 'DELETE') {
          return route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 404,
              error: 'Not Found',
              message: '태그를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.',
            }),
          });
        }
        return route.fallback();
      },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 실패 뒤 상세를 다시 읽는지 — 낡은 태그가 화면에 계속 남지 않게
    const refetch = page.waitForRequest(
      (req) => req.method() === 'GET' && new URL(req.url()).pathname === '/api/v1/datasets/1',
    );
    const testTagBadge = page.locator('[data-slot="badge"]').filter({ hasText: '테스트' });
    await testTagBadge.getByRole('button').click();

    await expect(page.getByText('태그를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeVisible();
    await expect(page.getByText('태그 제거에 실패했습니다.')).toHaveCount(0);
    await refetch;
  });

  test('관리자는 상태 변경 버튼을 볼 수 있고 CERTIFIED로 변경할 수 있다', async ({
    authenticatedPage: page,
  }) => {
    // 관리자 계정으로 users/me 오버라이드
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await setupDetailPageMocks(page, 1);

    // PUT /api/v1/datasets/1/status 캡처
    const statusCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/datasets/1/status',
      { id: 1, status: 'CERTIFIED', statusNote: '공식 데이터셋' },
      { capture: true },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 관리자에게만 보이는 "상태 변경" 버튼 확인
    await expect(page.getByRole('button', { name: '상태 변경' })).toBeVisible();

    // Popover 열기
    await page.getByRole('button', { name: '상태 변경' }).click();

    // CERTIFIED 선택
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: /인증됨|CERTIFIED/ }).click();

    // 상태 노트 입력
    await page.getByPlaceholder('상태 노트 (선택)').fill('공식 데이터셋');

    // 저장 버튼 클릭
    await page.getByRole('button', { name: '저장', exact: true }).click();

    // PUT payload 검증
    const req = await statusCapture.waitForRequest();
    expect(req.payload).toMatchObject({ status: 'CERTIFIED' });
  });

  test('복제 버튼 클릭 시 복제 다이얼로그가 열리고 POST payload가 전송된다', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);

    // POST /api/v1/datasets/1/clone 모킹
    const cloneCapture = await mockApi(
      page,
      'POST',
      '/api/v1/datasets/1/clone',
      createDatasetDetail({ id: 2, name: '테스트 데이터셋_copy', tableName: 'test_dataset_copy' }),
      { capture: true },
    );
    // 복제 후 이동할 상세 페이지 모킹
    await mockApi(page, 'GET', '/api/v1/datasets/2', createDatasetDetail({ id: 2, name: '테스트 데이터셋_copy', tableName: 'test_dataset_copy' }));

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 복제 버튼 클릭
    await page.getByRole('button', { name: '복제' }).click();

    // 복제 다이얼로그가 열려야 한다
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: '데이터셋 복제' })).toBeVisible();

    // 기본값 확인 — 이름에 "_copy" 접미사
    const nameInput = page.getByRole('textbox', { name: '데이터셋 이름', exact: true });
    await expect(nameInput).toHaveValue('테스트 데이터셋_copy');

    // 복제 버튼 클릭 → POST 호출
    await page.getByRole('dialog').getByRole('button', { name: '복제' }).click();

    // payload 검증
    const req = await cloneCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '테스트 데이터셋_copy',
      tableName: 'test_dataset_copy',
    });
  });

  test('복제 다이얼로그 — 테이블명 유효성 검사: 대문자 입력 시 에러 표시', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 복제 버튼 클릭
    await page.getByRole('button', { name: '복제' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 테이블명에 대문자 입력 (유효성 검사 실패 케이스)
    const tableNameInput = page.getByRole('textbox', { name: '테이블 이름', exact: true });
    await tableNameInput.clear();
    await tableNameInput.fill('InvalidTable');

    // 복제 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '복제' }).click();

    // 유효성 에러 메시지 표시 확인
    await expect(page.getByText(/영소문자로 시작/)).toBeVisible();
  });

  // WD-95: 복제 대상 테이블명도 새 데이터셋과 같은 56자 상한 — 넘으면 메시지가 보이고 clone POST 가 나가지 않는다.
  test('복제 다이얼로그 — 57자 테이블명은 메시지가 보이고 요청하지 않으며 56자는 요청한다 (WD-95)', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    const cloneCapture = await mockApi(
      page,
      'POST',
      '/api/v1/datasets/1/clone',
      createDatasetDetail({ id: 2, name: '테스트 데이터셋_copy' }),
      { capture: true },
    );
    await mockApi(page, 'GET', '/api/v1/datasets/2', createDatasetDetail({ id: 2, name: '테스트 데이터셋_copy' }));

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();
    await page.getByRole('button', { name: '복제' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    const tableNameInput = page.getByRole('textbox', { name: '테이블 이름', exact: true });
    await tableNameInput.fill('t_' + 'x'.repeat(55));
    await page.getByRole('dialog').getByRole('button', { name: '복제' }).click();
    await expect(page.getByText('테이블명은 56자 이하여야 합니다')).toBeVisible();
    await page.waitForTimeout(300);
    expect(cloneCapture.requests).toHaveLength(0);

    // 경계값 56자는 통과해 그대로 전송된다.
    const ok = 't_' + 'x'.repeat(54);
    await tableNameInput.fill(ok);
    await page.getByRole('dialog').getByRole('button', { name: '복제' }).click();
    const req = await cloneCapture.waitForRequest();
    expect(req.payload).toMatchObject({ tableName: ok });
  });

  test('TEMP 타입 데이터셋은 임시 배지를 표시한다', async ({ authenticatedPage: page }) => {
    const detail = createDatasetDetail({ id: 1, storageType: 'TABLE', originType: 'TEMP' });
    await mockApi(page, 'GET', '/api/v1/datasets/1', detail);
    await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
      columns: detail.columns,
      rows: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // TEMP 뱃지 확인 — 헤더의 text-xs 뱃지 (strict 모드: .first() 사용)
    await expect(page.getByText('임시').first()).toBeVisible();
  });

  /**
   * 태그 자동완성 제안 목록에서 항목 클릭 시 addTag.mutateAsync(suggestion) 경로 커버.
   * DatasetDetailPage.tsx line 276-289: filteredTagSuggestions 클릭 핸들러
   */
  test('태그 자동완성 제안 클릭 시 POST API가 호출된다', async ({
    authenticatedPage: page,
  }) => {
    // 현재 데이터셋에 없는 태그를 제안 목록에 포함 (filteredTagSuggestions 필터 통과)
    const detail = createDatasetDetail({ id: 1, tags: ['테스트'] });
    await mockApi(page, 'GET', '/api/v1/datasets/1', detail);
    await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
      columns: detail.columns,
      rows: [],
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    // 제안 목록에 '샘플' 포함 — 현재 tags에 없으므로 filteredTagSuggestions에 표시된다
    await mockApi(page, 'GET', '/api/v1/datasets/tags', ['샘플', 'production']);

    const addTagCapture = await mockApi(
      page,
      'POST',
      '/api/v1/datasets/1/tags',
      { id: 1, tags: ['테스트', '샘플'] },
      { capture: true },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 태그 추가 버튼(+) 클릭 → Popover 열기
    await page.locator('button[title="태그 추가"]').click();

    // 입력 필드에 '샘' 입력 → '샘플' 제안 항목이 필터링되어 표시된다
    const tagInput = page.getByPlaceholder(/태그 입력/);
    await tagInput.fill('샘');

    // 자동완성 제안 목록에서 '샘플' 버튼 클릭 → suggestion 클릭 핸들러 실행
    const suggestionBtn = page.getByRole('button', { name: '샘플' });
    await expect(suggestionBtn).toBeVisible({ timeout: 3000 });
    await suggestionBtn.click();

    // POST payload 검증 — suggestion 클릭 시 addTag.mutateAsync(suggestion) 호출
    const req = await addTagCapture.waitForRequest();
    expect(req.payload).toMatchObject({ tagName: '샘플' });
  });

  /**
   * 이미 추가된 태그를 다시 입력하면 에러 토스트가 표시된다.
   * DatasetDetailPage.tsx line 95-98: handleAddTag → tags.includes(tag) 분기
   */
  test('이미 추가된 태그 입력 시 에러 메시지가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 태그 추가 버튼(+) 클릭 → Popover 열기
    await page.locator('button[title="태그 추가"]').click();

    // 이미 존재하는 태그 '테스트' 입력 (createDatasetDetail tags: ['테스트', '샘플'])
    const tagInput = page.getByPlaceholder(/태그 입력/);
    await tagInput.fill('테스트');

    // 추가 버튼 클릭 → dataset.tags.includes(tag) → toast.error() 호출
    // 페이지에 '추가' 버튼이 여러 개 있으므로 tagInput 근처 버튼을 선택한다
    await tagInput.press('Enter');

    // 에러 토스트 표시 확인
    await expect(page.getByText(/이미 추가된 태그/)).toBeVisible({ timeout: 5000 });
  });

  /**
   * 대소문자만 다른 태그(예: 기존 "Test" → 신규 입력 "test")도 중복으로 판정되어야 한다 (#671).
   * DatasetDetailPage.tsx handleAddTag: dataset.tags.some(t => t.toLowerCase() === tag.toLowerCase())
   */
  test('대소문자만 다른 태그 입력 시에도 중복 에러가 표시된다 (#671)', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    // 기존 태그를 영문 "Test"로 오버라이드 — 대소문자 비교를 검증하기 위해 한글이 아닌 태그 필요
    await mockApi(page, 'GET', '/api/v1/datasets/1', createDatasetDetail({ id: 1, tags: ['Test'] }));

    // POST 호출이 발생하면 안 되므로 실패 응답으로 모킹해 잘못 호출됐을 때 즉시 드러나게 한다
    const addTagCapture = await mockApi(
      page,
      'POST',
      '/api/v1/datasets/1/tags',
      { message: '중복 검사를 우회하여 addTag API가 호출되었습니다.' },
      { status: 500, capture: true },
    );

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();
    await expect(page.getByText('Test').first()).toBeVisible();

    // 태그 추가 버튼(+) 클릭 → Popover 열기
    await page.locator('button[title="태그 추가"]').click();

    // 소문자 "test" 입력 — 기존 "Test"와 대소문자만 다름
    const tagInput = page.getByPlaceholder(/태그 입력/);
    await tagInput.fill('test');
    await tagInput.press('Enter');

    // 에러 토스트 표시 확인 — 대소문자 무시 중복 판정
    await expect(page.getByText(/이미 추가된 태그/)).toBeVisible({ timeout: 5000 });
    // 프론트에서 중복으로 걸러졌으므로 addTag API는 호출되지 않아야 한다
    expect(addTagCapture.requests).toHaveLength(0);
  });

  /**
   * 관리자 상태 변경 Popover에서 취소 버튼 클릭 시 Popover가 닫힌다.
   * DatasetDetailPage.tsx line 217-220: 취소 버튼 → setStatusEditOpen(false) 분기
   */
  test('관리자 상태 변경 팝오버에서 취소 버튼 클릭 시 팝오버가 닫힌다', async ({
    authenticatedPage: page,
  }) => {
    const { createAdminUserDetail } = await import('../../factories/auth.factory');
    // 관리자 계정으로 users/me 오버라이드
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await setupDetailPageMocks(page, 1);

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 관리자에게만 보이는 "상태 변경" 버튼 확인
    await expect(page.getByRole('button', { name: '상태 변경' })).toBeVisible();

    // Popover 열기
    await page.getByRole('button', { name: '상태 변경' }).click();

    // Popover 콘텐츠가 열려야 한다
    await expect(page.getByText('데이터셋 상태 변경')).toBeVisible({ timeout: 3000 });

    // 취소 버튼 클릭 → setStatusEditOpen(false) 호출
    await page.getByRole('button', { name: '취소' }).click();

    // Popover가 닫혀야 한다 (콘텐츠 비표시)
    await expect(page.getByText('데이터셋 상태 변경')).not.toBeVisible({ timeout: 3000 });
  });

  /**
   * 회귀 테스트 (issue #170): URL ?tab= 파라미터가 외부에서 변경될 때 activeTab이 동기화되어야 한다.
   * - 페이지가 이미 로드된 상태에서 URL의 tab 파라미터가 바뀌면 탭 UI도 같이 전환되어야 한다.
   * - DatasetListPage 호버 버튼 등이 ?tab=data 링크로 이동할 때 탭이 실제로 전환되는지 검증.
   */
  test('페이지 로드 후 URL ?tab= 파라미터 변경 시 activeTab이 동기화된다', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    // info 탭(기본값)으로 먼저 진입
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    // 기본 탭(정보)이 활성 상태인지 확인
    await expect(page.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');

    // URL을 ?tab=data로 직접 변경 (외부 링크 클릭 시나리오 재현) — pushState로 SPA 내 이동
    await page.evaluate(() => {
      window.history.pushState({}, '', '/data/datasets/1?tab=data');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    // searchParams 변경 → activeTab 동기화 → '데이터' 탭이 활성화되어야 한다 (issue #170 회귀 방지)
    await expect(page.getByRole('tab', { name: '데이터' })).toHaveAttribute('data-state', 'active', { timeout: 3000 });
    await expect(page.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'inactive');
  });

  /**
   * 회귀 방지 (#635): "기본 정보" 카드 인라인 편집(DatasetInfoTab)은 #634 수정 당시
   * mappingDirty만 추적하던 useUnsavedChangesGuard 대상에서 애초에 빠져 있었다.
   * DatasetInfoTab의 dirty 상태를 onDirtyChange로 부모에 끌어올려 mappingDirty와
   * OR 합산해 가드에 전달하도록 고쳤다 — 매핑 탭과 동일한 시나리오로 검증한다.
   */
  /**
   * WD-415: 「수정」·「취소」를 키보드로 누르면 누른 버튼이 사라지며 포커스가 body 로 떨어졌다.
   * 이제 편집 폼이 열리면 첫 칸(데이터셋 이름)으로, 「취소」 뒤에는 다시 나타난 「수정」 버튼으로 간다.
   */
  test('「기본 정보」 수정·취소를 키보드로 누르면 포커스가 이름 칸과 「수정」 버튼으로 간다 (WD-415)', async ({
    authenticatedPage: page,
  }) => {
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

    const editButton = page.getByRole('button', { name: '수정' });
    await editButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: '데이터셋 이름', exact: true })).toBeFocused();

    await page.getByRole('button', { name: '취소' }).focus();
    await page.keyboard.press('Enter');
    await expect(editButton).toBeFocused();
  });

  test.describe('#635 기본 정보 인라인 편집 미저장 변경 — 이탈 가드', () => {
    test('설명을 수정하고 저장하지 않은 채 "목록으로 돌아가기" 클릭 시 이탈 확인 다이얼로그가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await setupDetailPageMocks(page, 1);
      await page.goto('/data/datasets/1');
      await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

      // "기본 정보" 카드의 "수정" 버튼 → 인라인 편집 모드 진입
      await page.getByRole('button', { name: '수정' }).click();

      // 설명 입력값 변경 (저장 버튼은 누르지 않음)
      const descriptionInput = page.getByLabel('설명');
      await descriptionInput.fill('저장 안 한 변경된 설명');

      // 헤더의 "목록으로 돌아가기" 버튼 클릭
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(
        page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?'),
      ).toBeVisible();
      // 경고 없이 즉시 이동하지 않고 상세 페이지에 머물러야 한다
      expect(new URL(page.url()).pathname).toBe('/data/datasets/1');

      // "이탈" 클릭 시 실제로 목록 페이지로 이동
      const { createDatasets } = await import('../../factories/dataset.factory');
      await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(createDatasets(5)));
      await page.getByRole('button', { name: '이탈' }).click();
      await expect(page).toHaveURL(/\/data\/datasets$/);
    });

    test('기본 정보 편집 중이 아니면 "목록으로 돌아가기" 클릭 시 확인 없이 즉시 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupDetailPageMocks(page, 1);
      const { createDatasets } = await import('../../factories/dataset.factory');
      await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(createDatasets(5)));

      await page.goto('/data/datasets/1');
      await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL(/\/data\/datasets$/);
    });

    test('기본 정보 편집 중 다른 탭으로 전환하면 확인을 요구하고, 취소하면 편집 모드가 유지된다', async ({
      authenticatedPage: page,
    }) => {
      await setupDetailPageMocks(page, 1);
      await page.goto('/data/datasets/1');
      await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

      await page.getByRole('button', { name: '수정' }).click();
      await page.getByLabel('설명').fill('탭 전환 테스트용 변경');

      page.once('dialog', (dialog) => {
        expect(dialog.message()).toContain('저장하지 않은 기본 정보 변경사항이 있습니다');
        void dialog.dismiss();
      });
      await page.getByRole('tab', { name: '필드' }).click();

      // 취소했으므로 여전히 "정보" 탭 + 편집 모드(입력값 보존)에 머물러야 한다
      await expect(page.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');
      await expect(page.getByLabel('설명')).toHaveValue('탭 전환 테스트용 변경');
    });

    test('저장 버튼으로 정상 저장하면 이탈 가드가 해제된다', async ({ authenticatedPage: page }) => {
      await setupDetailPageMocks(page, 1);
      await mockApi(page, 'PUT', '/api/v1/datasets/1', createDatasetDetail({
        id: 1,
        name: '테스트 데이터셋',
        description: '저장된 설명',
      }));
      const { createDatasets } = await import('../../factories/dataset.factory');
      await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(createDatasets(5)));

      await page.goto('/data/datasets/1');
      await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();

      await page.getByRole('button', { name: '수정' }).click();
      await page.getByLabel('설명').fill('저장된 설명');
      await page.getByRole('button', { name: '저장', exact: true }).click();

      await expect(page.getByText('데이터셋 정보가 업데이트되었습니다.')).toBeVisible();

      // 저장 완료 후에는 dirty가 해제되어 확인 없이 즉시 이동해야 한다
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL(/\/data\/datasets$/);
    });
  });
});

/**
 * 회귀 가드(WD-388): 즐겨찾기 API 가 토글이라, 다른 탭에서 이미 추가한 데이터셋을 옛 화면에서 「즐겨찾기 추가」하면
 * 실제로는 해제되는데 클릭 전 화면 값으로 고른 「즐겨찾기에 추가되었습니다」가 떴다.
 * 이제 원하는 상태를 PUT(추가)·DELETE(해제)로 보내고, 안내는 서버가 돌려준 실제 결과(favorited)로 고른다.
 */
test.describe('데이터셋 상세 — 즐겨찾기 원하는 상태 보내기 (WD-388)', () => {
  test('빈 별을 누르면 PUT 으로 추가를 보내고, 서버 결과대로 안내한다', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    const put = await mockApi(page, 'PUT', '/api/v1/datasets/1/favorite', { favorited: true }, { capture: true });
    let toggled = false;
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1/favorite',
      (route) => {
        if (route.request().method() === 'POST') toggled = true; // 예전 토글 경로 — 불리면 안 된다
        return route.fallback();
      },
    );

    await page.goto('/data/datasets/1');
    await page.getByRole('button', { name: '즐겨찾기 추가' }).click();
    const req = await put.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/datasets/1/favorite');
    await expect(page.getByText('즐겨찾기에 추가되었습니다.')).toBeVisible();
    expect(toggled).toBe(false);
  });

  test('채워진 별을 누르면 DELETE 로 해제를 보내고, 서버 결과대로 안내한다', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    // 화면은 즐겨찾기 상태로 보인다
    await mockApi(page, 'GET', '/api/v1/datasets/1', createDatasetDetail({ id: 1, isFavorite: true }));
    const del = await mockApi(page, 'DELETE', '/api/v1/datasets/1/favorite', { favorited: false }, { capture: true });

    await page.goto('/data/datasets/1');
    await page.getByRole('button', { name: '즐겨찾기 해제' }).click();
    await del.waitForRequest();
    await expect(page.getByText('즐겨찾기 해제되었습니다.')).toBeVisible();
  });

  test('안내 문구는 클릭 전 화면 값이 아니라 서버가 돌려준 결과를 따른다', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    // 서버가 「추가」 요청에 해제 상태를 돌려주는 경우(다른 곳에서 바로 해제됨 등) — 화면은 서버 결과를 믿는다
    await mockApi(page, 'PUT', '/api/v1/datasets/1/favorite', { favorited: false });

    await page.goto('/data/datasets/1');
    await page.getByRole('button', { name: '즐겨찾기 추가' }).click();
    await expect(page.getByText('즐겨찾기 해제되었습니다.')).toBeVisible();
    await expect(page.getByText('즐겨찾기에 추가되었습니다.')).toHaveCount(0);
  });
});

/**
 * WD-395: 태그 「×」 — 이름이 모두 「태그 제거」라 어느 태그인지 읽을 수 없었고, 12px 로 작았으며, 잘못 눌러도 되살릴 길이 없었다.
 */
test.describe('WD-395 태그 제거 버튼', () => {
  test('× 버튼 이름에 태그가 들어가고 누르는 영역이 24×24px 이상이다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupDetailPageMocks(page, 1);
    await page.goto('/data/datasets/1');

    // createDatasetDetail 의 태그는 「테스트」·「샘플」
    const removeTest = page.getByRole('button', { name: '테스트 태그 제거', exact: true });
    const removeSample = page.getByRole('button', { name: '샘플 태그 제거', exact: true });
    await expect(removeTest).toBeVisible();
    await expect(removeSample).toBeVisible();
    for (const button of [removeTest, removeSample]) {
      const box = await button.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(24);
      expect(box?.height).toBeGreaterThanOrEqual(24);
    }
  });

  test('제거 토스트의 「되돌리기」를 누르면 같은 태그를 다시 추가한다', async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    // 태그 이름은 경로에서 인코딩되므로 접두로 맞춘다
    await page.route(
      (url) => url.pathname.startsWith('/api/v1/datasets/1/tags/'),
      (route) =>
        route.request().method() === 'DELETE'
          ? route.fulfill({ status: 204, body: '' })
          : route.fallback(),
    );
    const addCapture = await mockApi(page, 'POST', '/api/v1/datasets/1/tags', { id: 1, tags: ['테스트', '샘플'] }, { capture: true });
    await page.goto('/data/datasets/1');

    await page.getByRole('button', { name: '샘플 태그 제거', exact: true }).click();
    await expect(page.getByText('태그 "샘플" 제거')).toBeVisible();

    await page.getByRole('button', { name: '되돌리기' }).click();
    const req = await addCapture.waitForRequest();
    expect(req.payload).toMatchObject({ tagName: '샘플' });
    await expect(page.getByText('태그 "샘플" 되돌림')).toBeVisible();
  });
});
