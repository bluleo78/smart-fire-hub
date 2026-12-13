import type { Locator } from '@playwright/test';

import { createCategories, createDataset, createDatasets } from '../../factories/dataset.factory';
import { createPageResponse, mockApi, type MockApiCapture, mockDeleteOnceThenNotFound } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, mockDatasetReferences, setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { expectBackdropClickStaysOnList } from '../../fixtures/dialog.fixture';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

// 생성·수정·삭제 진입점은 권한이 있을 때만 보인다(WD-144) — 기본 인증 fixture 는 권한이 비어 있으므로 쓰기 흐름을 검증하는 이 spec 은
// 데이터셋 쓰기 권한(dataset:write·dataset:delete 포함)을 준다. 조회 전용 노출은 dataset-list-permissions.spec.ts 가 검증한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터셋 목록 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 목록 페이지 UI를 검증한다.
 * - 단순 가시성 확인을 넘어 셀 단위 데이터 검증, API 파라미터 검증,
 *   비즈니스 로직(즐겨찾기 토글, 페이지네이션 등)까지 검증한다.
 */
/**
 * 캡처된 목록 요청 중에 `key=value` 가 실린 것이 나타날 때까지 기다린다.
 *
 * `capture.waitForRequest()` 는 이미 캡처된 요청이 있으면 그 마지막 것을 즉시 돌려준다. 이 스펙은
 * 제목이 보인 뒤에 캡처 모킹을 거는데, 제목은 목록 조회와 무관하게 먼저 뜨므로 부하가 걸리면 필터가
 * 없는 **초기 목록 조회**가 캡처에 먼저 잡힌다 — 그러면 필터 조작 뒤의 재요청이 아니라 그 초기 요청을
 * 받아 파라미터가 null로 단언 실패했다(병렬 부하에서 간헐 실패, #729). "다음 요청"이 아니라
 * "기대한 파라미터가 실린 요청"을 조건으로 기다려 초기 요청이 끼어도 영향받지 않게 한다.
 */
const expectListRequestWith = (capture: MockApiCapture, key: string, value: string) =>
  expect.poll(() => capture.requests.map((r) => r.searchParams.get(key))).toContain(value);

test.describe('데이터셋 목록 페이지', () => {
  test('데이터셋 목록이 올바르게 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 5개 데이터셋 목록을 모킹한 후 목록 페이지 접근
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '유형' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '카테고리' })).toBeVisible();

    // 데이터 행이 정확히 5개 렌더링되는지 확인 (헤더 행 제외)
    // getByRole('row')는 헤더 포함이므로 nth(0)이 헤더 — 데이터 행은 1번~5번
    const rows = page.getByRole('row');
    await expect(rows).toHaveCount(6); // 헤더 1개 + 데이터 5개

    // '데이터셋 1' 행에 '원본' 유형 배지와 '기본 카테고리' 카테고리 텍스트가 렌더링되는지 셀 단위 검증
    const firstDataRow = page.getByRole('row', { name: /데이터셋 1/ });
    await expect(firstDataRow).toBeVisible();
    // originType='SOURCE' → '원본' 배지
    await expect(firstDataRow.getByText('원본')).toBeVisible();
    // category.name='기본 카테고리' (createDatasets는 createCategory() 기본값을 사용)
    await expect(firstDataRow.getByText('기본 카테고리')).toBeVisible();

    // 마지막 행도 렌더링 확인
    await expect(page.getByRole('row', { name: /데이터셋 5/ })).toBeVisible();
  });

  // WD-1255: 빈 머리글 칸이라 스크린리더가 열 이름을 읽지 못했다 — sr-only 이름이 머리글(thead)에 정확히 하나 있어야 한다.
  test('즐겨찾기·작업 열 머리글이 스크린리더 이름을 가진다 (WD-1255)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    await expect(page.locator('thead').getByRole('columnheader', { name: '즐겨찾기', exact: true })).toHaveCount(1);
    await expect(page.locator('thead').getByRole('columnheader', { name: '작업', exact: true })).toHaveCount(1);
  });

  test('데이터셋 추가 버튼 클릭 시 유형 선택 모달이 열리고 선택 시 생성 폼으로 이동한다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);

    await page.goto('/data/datasets');

    // "데이터셋 추가" 버튼 클릭 → 2단계 유형 선택 모달이 열린다 (더 이상 직접 navigate 하지 않음)
    await page.getByRole('button', { name: '새 데이터셋' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('어떤 데이터셋을 만드시나요?')).toBeVisible();

    // 테이블 → 원본 선택 시 URL 쿼리와 함께 생성 폼으로 이동
    await dialog.getByRole('button', { name: '테이블' }).click();
    await dialog.getByRole('button', { name: '원본' }).click();
    await expect(page).toHaveURL('/data/datasets/new?storageType=TABLE&originType=SOURCE');
  });

  test('빈 목록일 때 빈 상태 메시지를 표시한다', async ({ authenticatedPage: page }) => {
    // 빈 페이지 응답으로 오버라이드
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets');

    // 빈 상태 메시지 확인
    await expect(page.getByText('데이터셋이 없습니다.')).toBeVisible();

    // 데이터 행이 없는지 확인 (헤더 행 + 빈 상태 행 = 2개)
    // 테이블은 빈 상태일 때 "데이터셋이 없습니다." 메시지를 담은 행을 1개 렌더링한다
    const rows = page.getByRole('row');
    await expect(rows).toHaveCount(2); // 헤더 1개 + 빈 상태 행 1개
  });

  test('검색 초기화를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-985)', async ({ authenticatedPage: page }) => {
    // 목록이 비어 있으면 어떤 검색어든 0건 → 검색 빈 상태의 「검색 초기화」가 보인다
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await page.goto('/data/datasets');

    const input = page.getByPlaceholder('데이터셋 검색...');
    await input.fill('없는말');
    const reset = page.getByRole('button', { name: '검색 초기화' });
    await expect(reset).toBeVisible();
    // 키보드로 누르면 버튼이 사라져도 초점이 body 로 떨어지지 않고 검색 입력으로 가야 한다
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
  });

  test('검색 입력 시 search 파라미터가 반영된다', async ({ authenticatedPage: page }) => {
    // 초기 모킹 설정 후 페이지 이동
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    // 페이지가 완전히 렌더링될 때까지 대기
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    // 검색 재요청을 캡처하기 위해 capture: true로 재모킹 (나중에 등록된 route가 우선 적용)
    // 이 시점 이후의 GET /api/v1/datasets 요청만 캡처된다
    const capture = await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]), {
      capture: true,
    });

    // 검색 입력 필드에 텍스트 입력
    await page.getByPlaceholder('데이터셋 검색...').fill('소방');

    // debounce 처리 후 search 쿼리 파라미터가 실린 재요청이 나가는지 검증
    await expectListRequestWith(capture, 'search', '소방');

    // 검색 필드에 입력값이 유지되는지 확인
    await expect(page.getByPlaceholder('데이터셋 검색...')).toHaveValue('소방');
  });

  test('카테고리 칩 클릭 시 필터가 적용된다', async ({ authenticatedPage: page }) => {
    // 초기 모킹 (카테고리 3개: 소방 데이터 id=1, 통계 데이터 id=2, 기타 id=3)
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    // "전체" 칩과 "소방 데이터" 카테고리 칩이 렌더링되는지 확인
    await expect(page.getByText('전체').first()).toBeVisible();
    await expect(page.getByText('소방 데이터').first()).toBeVisible();

    // 카테고리 칩 클릭 시 categoryId 파라미터 검증을 위해 capture: true로 재모킹
    const capture = await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]), {
      capture: true,
    });

    // '소방 데이터' 카테고리 칩 클릭 (Badge 컴포넌트)
    await page.getByText('소방 데이터').first().click();

    // API 요청에 categoryId=1이 전달되는지 검증
    await expectListRequestWith(capture, 'categoryId', '1');
  });

  test('즐겨찾기 토글 버튼이 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    // 즐겨찾기 필터 버튼 확인 (필터 영역의 버튼, exact: true로 행의 '즐겨찾기 추가' 버튼과 구분)
    await expect(page.getByRole('button', { name: '즐겨찾기', exact: true })).toBeVisible();

    // 첫 번째 행의 즐겨찾기 토글 버튼 확인 (isFavorite=false → aria-label='즐겨찾기 추가')
    const starBtn = page.getByRole('button', { name: '즐겨찾기 추가' }).first();
    await expect(starBtn).toBeVisible();

    // 즐겨찾기 추가 API 캡처 모킹: 원하는 상태를 보내는 PUT /api/v1/datasets/1/favorite (WD-388 — 예전 토글 POST 대신)
    const capture = await mockApi(page, 'PUT', '/api/v1/datasets/1/favorite', { favorited: true }, {
      capture: true,
    });

    // 즐겨찾기 토글 버튼 클릭 → API가 호출되는지 검증
    await starBtn.click();
    const req = await capture.waitForRequest();

    // PUT 요청이 올바른 엔드포인트로 전달됐는지 확인
    expect(req.url.pathname).toBe('/api/v1/datasets/1/favorite');
  });

  test('서버 에러(500) 시 빈 목록 대신 오류 안내를 보인다 (WD-146)', async ({ authenticatedPage: page }) => {
    // 500 에러 응답으로 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', [], { status: 500 });
    await mockApi(page, 'GET', '/api/v1/datasets', {}, { status: 500 });
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets');

    // 예전에는 「데이터셋이 없습니다.」로 그려 데이터가 없다고 오해하게 했다 — 사유 없는 500 은 기본 문구로 알린다
    await expectTableErrorAlert(page, '데이터셋 목록을 불러오지 못했습니다.', { action: '다시 시도' });
    await expect(page.getByText('데이터셋이 없습니다.')).toHaveCount(0);
  });

  test('데이터셋 행 클릭 시 상세 페이지로 이동한다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);

    // 상세 페이지 API도 미리 모킹
    const { createDatasetDetail } = await import('../../factories/dataset.factory');
    await mockApi(page, 'GET', '/api/v1/datasets/1', createDatasetDetail({ id: 1 }));
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', ['sample', 'test']);

    await page.goto('/data/datasets');

    // 첫 번째 데이터셋 이름 셀 클릭 (행 클릭 시 상세 페이지로 이동)
    await page.getByRole('cell', { name: '데이터셋 1', exact: true }).click();

    // 상세 페이지(/data/datasets/1)로 이동 확인
    await expect(page).toHaveURL(/\/data\/datasets\/1/);
  });

  test('출처 필터 선택 시 originType 파라미터가 반영된다', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    // 출처 필터 재요청 캡처
    const capture = await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]), { capture: true });

    // "원본" 출처 선택 — "전체 출처" 트리거로 출처 SELECT 식별
    await page.getByRole('combobox').filter({ hasText: /전체 출처/ }).first().click();
    await page.getByRole('option', { name: '원본' }).click();

    // API 요청에 originType=SOURCE 가 전달되는지 검증
    await expectListRequestWith(capture, 'originType', 'SOURCE');
  });

  test('삭제 버튼 클릭 시 삭제 확인 AlertDialog가 열린다', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);

    await page.goto('/data/datasets');
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    // 첫 번째 데이터 행의 삭제 트리거 버튼 클릭 (aria-label="삭제", Trash2 아이콘)
    // DeleteConfirmDialog는 AlertDialogTrigger로 구현되어 있어 항상 visible
    const firstRow = page.getByRole('row', { name: /데이터셋 1/ });
    const deleteBtn = firstRow.getByRole('button', { name: '삭제' });
    await expect(deleteBtn).toBeVisible({ timeout: 3000 });
    await deleteBtn.click();

    // AlertDialog 열림 확인 — role="alertdialog"
    await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 3000 });
    await expect(page.getByText('데이터셋 삭제')).toBeVisible();
  });

  test('삭제 확인 창의 배경을 눌러도 상세로 이동하지 않는다 (WD-943)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    // 요청 캡처는 누르기 전에 건다 — 늦게 걸면 번진 요청을 놓쳐 통과할 수 있다(WD-943).
    const { requests: deleteRequests } = await mockApi(page, 'DELETE', '/api/v1/datasets/1', {}, { capture: true });

    await page.getByRole('row', { name: /데이터셋 1 / }).getByRole('button', { name: '삭제' }).click();
    await expectBackdropClickStaysOnList(page, deleteRequests);
  });

  test('확인 창의 「삭제」를 더블클릭해도 DELETE 는 한 번만 나가고 오류 토스트가 뜨지 않는다 (WD-507)', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    // 첫 DELETE 204, 두 번째부터 404 — 결함이 있으면 성공·「찾을 수 없습니다」 토스트가 함께 뜬다.
    const del = await mockDeleteOnceThenNotFound(page, '/api/v1/datasets/1', '데이터셋을 찾을 수 없습니다.');
    await page.goto('/data/datasets');

    await page.getByRole('row', { name: /데이터셋 1 / }).getByRole('button', { name: '삭제' }).click();
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제' });
    // 참조 집계(WD-143)를 불러오는 동안 꺼져 있을 수 있어 켜진 뒤 누른다.
    await expect(confirm).toBeEnabled();
    await confirm.dblclick();

    await expect(page.getByText(/데이터셋 "데이터셋 1".*삭제되었습니다/)).toBeVisible();
    // 두 번째 요청이 늦게 나가는 경우까지 잡도록 잠시 기다린 뒤 횟수를 본다.
    await page.waitForTimeout(300);
    expect(del.requests).toEqual(['/api/v1/datasets/1']);
    await expect(page.getByText('찾을 수 없습니다')).toHaveCount(0);
  });

  test('마지막 페이지의 유일한 항목을 삭제하면 이전 페이지로 이동해 남은 항목을 보여준다 (#549)', async ({ authenticatedPage: page }) => {
    // 총 11건 → size=10 기준 2페이지. 삭제 후 프론트가 page(URL 쿼리 파라미터)를
    // 보정하지 않으면 서버에 더 이상 존재하지 않는 page=1을 그대로 요청해
    // "결과 없음"으로 오표시된다. DatasetListPage는 page state를 useSearchParams로 관리하므로
    // 다른 4개 목록 페이지(useState 기반)와 달리 patchParams 경로를 검증한다.
    const firstPageItems = createDatasets(10);
    const lastItem = createDataset({ id: 11, name: '데이터셋 11', tableName: 'dataset_11' });
    let deleted = false;

    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await page.route(
      (url) => url.pathname === '/api/v1/datasets',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const requestedPage = new URL(route.request().url()).searchParams.get('page') ?? '0';

        if (!deleted) {
          const body =
            requestedPage === '1'
              ? createPageResponse([lastItem], { page: 1, totalElements: 11, totalPages: 2 })
              : createPageResponse(firstPageItems, { page: 0, totalElements: 11, totalPages: 2 });
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        }

        const body =
          requestedPage === '1'
            ? createPageResponse([], { page: 1, totalElements: 10, totalPages: 1 })
            : createPageResponse(firstPageItems, { page: 0, totalElements: 10, totalPages: 1 });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      },
    );
    await mockApi(page, 'DELETE', '/api/v1/datasets/11', {});
    // 삭제 확인 창이 열릴 때 참조 집계를 부른다(WD-143) — 모킹이 없으면 실패 안내로 빠진다.
    await mockDatasetReferences(page);

    await page.goto('/data/datasets');
    await expect(page.getByText('데이터셋 1', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect(page.getByText('데이터셋 11')).toBeVisible();
    await expect(page).toHaveURL(/page=1/);

    const lastRow = page.getByRole('row', { name: /데이터셋 11/ });
    await lastRow.getByRole('button', { name: '삭제' }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    deleted = true;
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();

    await expect(page.getByText('데이터셋이 없습니다.')).not.toBeVisible();
    await expect(page.getByText('데이터셋 1', { exact: true })).toBeVisible();
    await expect(page.getByText('데이터셋 10', { exact: true })).toBeVisible();
    // page=0으로 보정되어 URL에서 page 파라미터가 제거된다 (patchParams 규칙)
    await expect(page).not.toHaveURL(/page=1/);
  });

  test('상태 필터 선택 시 status 파라미터가 반영된다', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    // 상태 필터 재요청 캡처
    const capture = await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]), { capture: true });

    // 상태 필터 — "전체 상태" 트리거로 식별 (저장방식/출처 SELECT와 구분)
    const statusCombobox = page.getByRole('combobox').filter({ hasText: /전체 상태/ }).first();
    await statusCombobox.click();
    await page.getByRole('option', { name: '인증됨' }).click();

    await expectListRequestWith(capture, 'status', 'CERTIFIED');
  });

  test('데이터셋 목록에 페이지네이션이 렌더링된다', async ({ authenticatedPage: page }) => {
    // 총 25개 항목 → 3페이지 (size=10)로 모킹, 현재 페이지는 10개 행 렌더링
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(
      page,
      'GET',
      '/api/v1/datasets',
      createPageResponse(createDatasets(10), { totalElements: 25, totalPages: 3 }),
    );
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets');

    // 데이터 행이 10개 렌더링되는지 확인 (헤더 1개 포함 총 11행)
    const rows = page.getByRole('row');
    await expect(rows).toHaveCount(11); // 헤더 1개 + 데이터 10개

    // 페이지네이션 버튼(다음/이전)이 렌더링되는지 확인
    await expect(page.getByRole('button', { name: /다음/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /이전/ })).toBeVisible();
  });

  test('검색 결과 0건일 때 검색어와 검색 초기화 버튼이 노출된다 (#66)', async ({ authenticatedPage: page }) => {
    // 초기 데이터셋 5건 모킹 + 페이지 로드
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    // 검색어 입력 시 빈 응답으로 재모킹 (검색 결과 0건 시뮬레이션)
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
    await page.getByPlaceholder('데이터셋 검색...').fill('zzzzznoresult');

    // 검색어가 그대로 EmptyState에 노출되는지 검증
    await expect(page.getByText("'zzzzznoresult'에 대한 결과가 없습니다.")).toBeVisible();
    // 도움말 카피 노출
    await expect(page.getByText('다른 키워드로 검색해 보세요.')).toBeVisible();
    // "검색 초기화" 버튼 노출
    const resetBtn = page.getByRole('button', { name: '검색 초기화' });
    await expect(resetBtn).toBeVisible();

    // 검색 초기화 클릭 → 검색어 비워지고 원본 5건 다시 노출 (재모킹 필요)
    await setupDatasetMocks(page);
    await resetBtn.click();
    await expect(page.getByPlaceholder('데이터셋 검색...')).toHaveValue('');
    await expect(page.getByRole('row', { name: /데이터셋 1/ })).toBeVisible();
  });

  test('SearchInput에 값이 있을 때 X(지우기) 버튼이 노출되고 클릭 시 검색어가 비워진다 (#66)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    const searchBox = page.getByPlaceholder('데이터셋 검색...');
    // 초기에는 X 버튼 미노출
    await expect(page.getByRole('button', { name: '검색어 지우기' })).toHaveCount(0);

    // 검색어 입력 → X 버튼 노출
    await searchBox.fill('소방');
    const clearBtn = page.getByRole('button', { name: '검색어 지우기' });
    await expect(clearBtn).toBeVisible();

    // WD-1520: 지우기 버튼 최소 클릭 타겟 32×32 (디자인 가이드)
    const rect = await clearBtn.boundingBox();
    expect(rect!.width).toBeGreaterThanOrEqual(32);
    expect(rect!.height).toBeGreaterThanOrEqual(32);

    // X 버튼 클릭 → input 값이 비워지고 X 버튼도 사라짐
    await clearBtn.click();
    await expect(searchBox).toHaveValue('');
    await expect(page.getByRole('button', { name: '검색어 지우기' })).toHaveCount(0);
  });

  test('최근 접근 데이터셋에 상대적 시간이 표시된다 (getRelativeTime)', async ({ authenticatedPage: page }) => {
    // 60일 전 날짜를 localStorage에 주입 → getRelativeTime 실행 (lines 33-43 커버)
    // 60일 = 2개월 → '2개월 전' 텍스트가 표시되어야 한다
    // eslint-disable-next-line no-restricted-syntax -- 인자가 서버 날짜 문자열이 아니라 epoch 숫자다(#691 규칙의 예외 대상)
    const oldDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    await page.addInitScript((date: string) => {
      localStorage.setItem(
        'sfh-recent-datasets:1:1',
        JSON.stringify([{ id: 99, name: '최근 접근 데이터셋', tableName: 'recent_ds', accessedAt: date }]),
      );
    }, oldDate);

    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    // 최근 접근 데이터셋 카드의 상대 시간 확인 — getRelativeTime이 60일 전 날짜를 '2개월 전'으로 표시
    await expect(page.getByText(/개월 전/).first()).toBeVisible({ timeout: 5000 });
  });

  test('최근 접근 이력은 현재 사용자·테넌트 것만 보이고 다른 테넌트·전역 키 이력은 보이지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const now = new Date().toISOString();
    await page.addInitScript((date: string) => {
      const item = (id: number, name: string) => [{ id, name, tableName: `t_${id}`, accessedAt: date }];
      // 현재 사용자(1)·테넌트(1)
      localStorage.setItem('sfh-recent-datasets:1:1', JSON.stringify(item(11, '내 테넌트 데이터셋')));
      // 같은 사용자의 다른 테넌트(2)
      localStorage.setItem('sfh-recent-datasets:1:2', JSON.stringify(item(22, '다른 테넌트 데이터셋')));
      // 다른 사용자(9)의 같은 테넌트
      localStorage.setItem('sfh-recent-datasets:9:1', JSON.stringify(item(33, '다른 사용자 데이터셋')));
      // 수정 전 전역 키 잔재
      localStorage.setItem('sfh-recent-datasets', JSON.stringify(item(44, '전역 키 데이터셋')));
    }, now);

    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    await expect(page.getByText('내 테넌트 데이터셋')).toBeVisible();
    await expect(page.getByText('다른 테넌트 데이터셋')).toHaveCount(0);
    await expect(page.getByText('다른 사용자 데이터셋')).toHaveCount(0);
    await expect(page.getByText('전역 키 데이터셋')).toHaveCount(0);
    // 어느 테넌트 것인지 가릴 수 없는 전역 키 잔재는 지워진다
    await expect.poll(() => page.evaluate(() => localStorage.getItem('sfh-recent-datasets'))).toBeNull();
  });
  /**
   * #328 회귀: DeleteConfirmDialog 는 실제 AlertDialogTrigger 를 쓰므로 Radix 가 복귀를 시도하지만,
   * 삭제 확인 후에는 트리거가 있던 행이 사라져 그 focus() 가 조용히 실패하고 포커스가 <body> 로 떨어졌다.
   * 트리거가 사라진 경우 살아남은 가장 가까운 조상(표 본문)으로 복귀해 원래 위치 근처를 유지해야 한다.
   */
  test('삭제 확인 후 행이 사라져도 포커스가 <body>로 떨어지지 않고 표 안에 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    let deleted = false;
    const all = createDatasets(5);
    // 삭제 후 목록이 실제로 줄어들게 해 트리거 언마운트를 재현한다.
    await page.route(
      (url) => url.pathname === '/api/v1/datasets',
      async (route) => {
        const list = deleted ? all.slice(1) : all;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPageResponse(list)),
        });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1',
      async (route) => {
        if (route.request().method() === 'DELETE') {
          deleted = true;
          return route.fulfill({ status: 204, body: '' });
        }
        return route.fallback();
      },
    );
    await page.goto('/data/datasets');
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    const deleteBtn = page.getByRole('row', { name: /데이터셋 1/ }).getByRole('button', { name: '삭제' });
    await deleteBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect(page.getByRole('row', { name: /데이터셋 1/ })).toHaveCount(0);

    // 표 본문(tbody)이 포커스를 받아 키보드 사용자가 원래 위치 근처에 남는다.
    await expect(page.locator('table tbody')).toBeFocused();
  });
});

/**
 * WD-390: 「최근 접근」 카드는 방문 당시의 이름을 브라우저에 저장해 그렸다 — 지운 데이터셋이 남아 눌러도 오류만 나고,
 * 바꾼 이름이 반영되지 않았다. 삭제 성공·상세 404 때 이력에서 빼고, 지금 목록에 있으면 서버의 현재 이름으로 보인다.
 */
test.describe('WD-390 최근 접근 — 지운·바뀐 데이터셋', () => {
  const recentItem = (id: number, name: string, tableName: string) => ({
    id,
    name,
    tableName,
    accessedAt: new Date().toISOString(),
  });
  const readRecentIds = (page: import('@playwright/test').Page) =>
    page.evaluate(() =>
      (JSON.parse(localStorage.getItem('sfh-recent-datasets:1:1') ?? '[]') as { id: number }[]).map((d) => d.id),
    );

  test('목록에서 삭제에 성공하면 그 데이터셋 카드가 최근 접근에서 사라진다', async ({ authenticatedPage: page }) => {
    await page.addInitScript((items) => {
      localStorage.setItem('sfh-recent-datasets:1:1', JSON.stringify(items));
    }, [recentItem(1, '데이터셋 1', 'dataset_1'), recentItem(2, '데이터셋 2', 'dataset_2')]);
    await setupDatasetMocks(page);
    await mockApi(page, 'DELETE', '/api/v1/datasets/1', {});
    await page.goto('/data/datasets');

    const recent = page.getByRole('region', { name: '최근 접근' });
    await expect(recent.getByText('dataset_1', { exact: true })).toBeVisible();

    await page.getByRole('row', { name: /데이터셋 1 / }).getByRole('button', { name: '삭제' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();

    await expect(recent.getByText('dataset_1', { exact: true })).toHaveCount(0);
    await expect(recent.getByText('dataset_2', { exact: true })).toBeVisible();
    await expect.poll(() => readRecentIds(page)).toEqual([2]);
  });

  // WD-581: 상세는 404 때 목록으로 튕기지 않고 화면 안 안내를 보인다 — 「목록으로」로 돌아오면 카드가 빠져 있다.
  test('카드를 눌러 상세가 404 를 받으면 화면 안 안내가 보이고, 목록으로 돌아오면 그 카드가 사라진다', async ({ authenticatedPage: page }) => {
    await page.addInitScript((items) => {
      localStorage.setItem('sfh-recent-datasets:1:1', JSON.stringify(items));
    }, [recentItem(77, '지워진 데이터셋', 'gone_ds'), recentItem(2, '데이터셋 2', 'dataset_2')]);
    await setupDatasetMocks(page);
    await mockApi(page, 'GET', '/api/v1/datasets/77', { message: '데이터셋을 찾을 수 없습니다.' }, { status: 404 });
    await page.goto('/data/datasets');

    const recent = page.getByRole('region', { name: '최근 접근' });
    await recent.getByText('지워진 데이터셋').click();

    await expect(page.getByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' })).toBeVisible();
    await expect(page).toHaveURL(/\/data\/datasets\/77$/);
    await page.getByRole('button', { name: '목록으로' }).click();
    await expect(page).toHaveURL(/\/data\/datasets$/);
    await expect(recent.getByText('지워진 데이터셋')).toHaveCount(0);
    await expect.poll(() => readRecentIds(page)).toEqual([2]);
  });

  test('이름을 바꾼 데이터셋은 최근 접근 카드에도 지금 목록의 이름으로 보인다', async ({ authenticatedPage: page }) => {
    // 저장된 이력은 옛 이름 — 목록 응답(createDatasets)의 id 3 은 「데이터셋 3」 이다
    await page.addInitScript((items) => {
      localStorage.setItem('sfh-recent-datasets:1:1', JSON.stringify(items));
    }, [recentItem(3, '옛 이름', 'old_table')]);
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    const recent = page.getByRole('region', { name: '최근 접근' });
    await expect(recent.getByText('데이터셋 3', { exact: true })).toBeVisible();
    await expect(recent.getByText('dataset_3', { exact: true })).toBeVisible();
    await expect(recent.getByText('옛 이름')).toHaveCount(0);
    // 저장된 이력도 고쳐져, 목록을 받기 전(다음 방문 첫 화면)에도 옛 이름이 비치지 않는다
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('sfh-recent-datasets:1:1') ?? '[]')[0]?.name))
      .toBe('데이터셋 3');
  });
});

/**
 * WD-880 — 데이터셋 목록의 클릭 대상은 상자 32×32 이상이어야 한다(WCAG 2.5.8 권장 수준).
 * 시각 크기(아이콘·글자)는 그대로 두고 클릭 상자만 넓히므로, 행 높이가 늘거나 hover 오버레이가 행 밖으로 넘치지 않는지도 함께 본다.
 */
test.describe('WD-880 클릭 대상 32×32', () => {
  // 상자가 32×32 이상인지 단언한다.
  async function expectMinTarget(loc: Locator) {
    const b = await loc.boundingBox();
    expect(b).not.toBeNull();
    expect(b!.width).toBeGreaterThanOrEqual(32);
    expect(b!.height).toBeGreaterThanOrEqual(32);
  }

  test('카테고리 칩·정렬 헤더가 32×32 이상 (WD-880)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    await expect(page.getByText('소방 데이터').first()).toBeVisible();

    const chips = page.getByRole('group', { name: '카테고리' }).getByRole('button');
    const chipCount = await chips.count();
    expect(chipCount).toBeGreaterThan(0);
    for (let i = 0; i < chipCount; i++) await expectMinTarget(chips.nth(i));

    const heads = page.locator('th[aria-sort] button');
    const headCount = await heads.count();
    expect(headCount).toBeGreaterThan(0);
    for (let i = 0; i < headCount; i++) await expectMinTarget(heads.nth(i));
  });

  // 한 글자 이름 칩도 너비가 32 이상이어야 한다 — 칩 너비가 글자 폭을 따라가 좁아지지 않게(min-w-8)
  test('한 글자 이름 카테고리 칩도 32×32 이상 (WD-880)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', [{ id: 9, name: 'A', description: null }]);
    await page.goto('/data/datasets');
    const chip = page.getByRole('group', { name: '카테고리' }).getByRole('button', { name: 'A', exact: true });
    await expect(chip).toBeVisible();
    await expectMinTarget(chip);
  });

  test('행 즐겨찾기·미리보기·프로파일·내보내기가 32×32 이상이고 행 안에 든다 (WD-880)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    const row = page.locator('tbody tr').first();
    await expect(row).toBeVisible();
    await row.hover();

    const targets = [
      row.getByRole('button', { name: /즐겨찾기 (추가|해제)/ }),
      row.getByRole('button', { name: '미리보기' }),
      row.getByRole('button', { name: '프로파일' }),
      row.getByRole('button', { name: '내보내기' }),
    ];
    const tr = (await row.boundingBox())!;
    for (const t of targets) {
      await expect(t).toBeVisible();
      await expectMinTarget(t);
      // 버튼 세로 범위가 행 안에 있어야 행 높이를 키우거나 이웃 행을 덮지 않는다
      const b = (await t.boundingBox())!;
      expect(b.y).toBeGreaterThanOrEqual(tr.y - 0.5);
      expect(b.y + b.height).toBeLessThanOrEqual(tr.y + tr.height + 0.5);
    }
  });
});
