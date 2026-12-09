import type { Page } from '@playwright/test';

import { createCategories, createCategory } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { holdApi } from '../../fixtures/hold-api';
import { gotoWithPermissions, nextFrame } from '../../fixtures/permission-nav';
import {
  expectKMatchesDeclaredWidths,
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

// 생성·수정·삭제 진입점은 권한이 있을 때만 보인다(WD-144) — 기본 인증 fixture 는 권한이 비어 있으므로 쓰기 흐름을 검증하는 이 spec 은
// 데이터셋 쓰기 권한(dataset:write·dataset:delete 포함)을 준다. 조회 전용 노출은 dataset-list-permissions.spec.ts 가 검증한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

// WD-904: 빈 목록 CTA(「새 카테고리 만들기」)와 구분해 헤더 버튼(「새 카테고리」)만 정확한 이름으로 집는다.
function headerCreateButton(page: Page) {
  return page.getByRole('button', { name: '새 카테고리', exact: true });
}

/**
 * 카테고리 관리 페이지 E2E 테스트
 * - 목록 렌더링, 빈 상태, 생성 다이얼로그를 검증한다.
 */
test.describe('카테고리 관리 페이지', () => {
  test('카테고리 목록이 올바르게 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 카테고리 3개 목록 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    await page.goto('/data/categories');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '카테고리 관리' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '설명' })).toBeVisible();

    // createCategories()의 카테고리 이름이 렌더링되는지 확인
    // exact: true — aria-label 추가로 액션 셀 텍스트에 카테고리 이름이 포함되어 중복 매칭 방지
    await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '통계 데이터', exact: true })).toBeVisible();
    // exact: true 로 "기타 데이터 카테고리" 설명 셀과 구분
    await expect(page.getByRole('cell', { name: '기타', exact: true })).toBeVisible();

    // 설명 셀 렌더링 확인 — API 응답의 description 필드가 화면에 표시되는지 검증
    await expect(page.getByRole('cell', { name: '소방 관련 데이터 카테고리' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '통계 분석용 데이터 카테고리' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '기타 데이터 카테고리' })).toBeVisible();

    // 행 수 확인 — 헤더 행 1개 + 데이터 행 3개 = 총 4행
    const rows = page.getByRole('row');
    await expect(rows).toHaveCount(4);
  });

  test('카테고리가 없을 때 빈 상태 메시지를 표시한다', async ({ authenticatedPage: page }) => {
    // 빈 배열로 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);

    await page.goto('/data/categories');

    // 빈 상태 메시지 확인
    await expect(page.getByText('카테고리가 없습니다.')).toBeVisible();
  });

  test('새 카테고리 버튼 클릭 시 생성 다이얼로그가 열린다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);

    // POST /api/v1/dataset-categories 호출 캡처 — 생성 폼 제출 시 payload 검증에 사용
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/dataset-categories',
      { id: 10, name: '신규 카테고리', description: '테스트 설명' },
      { capture: true },
    );

    await page.goto('/data/categories');

    // "새 카테고리" 버튼 클릭
    await headerCreateButton(page).click();

    // 카테고리 생성 다이얼로그가 열리는지 확인
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: '새 카테고리' })).toBeVisible();

    // 폼 입력 — 이름 및 설명 필드 채우기
    await page.getByLabel('이름').fill('신규 카테고리');
    await page.getByLabel('설명').fill('테스트 설명');

    // 생성 버튼 클릭 (다이얼로그 내 submit 버튼)
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();

    // POST API 호출 및 payload 검증
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '신규 카테고리',
      description: '테스트 설명',
    });
  });

  test('카테고리 생성 다이얼로그에서 취소 시 다이얼로그가 닫힌다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);

    await page.goto('/data/categories');

    // 다이얼로그 열기
    await headerCreateButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 취소 버튼 클릭
    await page.getByRole('button', { name: '취소' }).click();

    // 다이얼로그가 닫히는지 확인
    await expect(page.getByRole('dialog')).not.toBeVisible();
  });

  test('카테고리 수정 — 수정 다이얼로그에서 PUT payload 검증', async ({
    authenticatedPage: page,
  }) => {
    // 카테고리 목록 모킹 (첫 번째 카테고리 id=1)
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    // PUT /api/v1/dataset-categories/1 캡처 설정 — goto 이전에 등록해야 한다
    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/dataset-categories/1',
      { id: 1, name: '수정된 소방 데이터', description: '수정된 설명' },
      { capture: true },
    );

    await page.goto('/data/categories');

    // 첫 번째 카테고리(소방 데이터) 편집 버튼 클릭 — aria-label 기반 셀렉터
    await page.getByRole('button', { name: '소방 데이터 편집' }).click();

    // 수정 다이얼로그가 열리는지 확인
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: '카테고리 수정' })).toBeVisible();

    // 이름 필드 수정
    const nameInput = page.locator('#edit-name');
    await nameInput.clear();
    await nameInput.fill('수정된 소방 데이터');

    // 수정 버튼 클릭
    await page.getByRole('dialog').getByRole('button', { name: '수정' }).click();

    // PUT API 호출 및 payload 검증
    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '수정된 소방 데이터' });
  });

  test('카테고리 생성 — 중복 이름(409)이면 이름 칸에 인라인 오류를 보이고 토스트는 띄우지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 카테고리 목록 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    // POST → 409 Conflict 응답 모킹 (백엔드 영어 메시지 포함)
    const conflictMessage = 'Category name already exists: 행정';
    await mockApi(
      page,
      'POST',
      '/api/v1/dataset-categories',
      { status: 409, error: 'Conflict', message: conflictMessage },
      { status: 409 },
    );

    await page.goto('/data/categories');

    // "새 카테고리" 버튼 클릭 → 다이얼로그 열기
    await headerCreateButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 중복 이름 입력 후 생성 버튼 클릭
    await page.getByLabel('이름').fill('행정');
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();

    // 이름 칸에 인라인 오류가 붙고 포커스가 가며, 토스트는 뜨지 않아야 한다
    const dialog = page.getByRole('dialog');
    const createNameInput = dialog.getByLabel('이름');
    await expect(createNameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('alert')).toHaveText('이미 사용 중인 카테고리 이름입니다.');
    await expect(createNameInput).toBeFocused();
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // 모킹한 409 본문의 message 가 화면 어디에도 나오지 않아야 한다(인라인 오류가 그려진 뒤 확인)
    await expect(page.getByText(conflictMessage)).toHaveCount(0);

    // 설명만 고치면 이름 칸 중복 오류가 남아 있으므로 「만들기」는 꺼진 채여야 한다(같은 이름 재전송 방지)
    await dialog.getByLabel('설명').fill('행정 데이터');
    await expect(createNameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('button', { name: '만들기' })).toBeDisabled();

    // 이름을 고치면 인라인 오류가 사라지고 「만들기」가 다시 켜진다(onChange 재검증)
    await createNameInput.fill('행정2');
    await expect(createNameInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '만들기' })).toBeEnabled();

    // 다시 중복 이름으로 오류를 만든 뒤 닫았다 열면 서버 오류가 남지 않아야 한다
    await createNameInput.fill('행정');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(createNameInput).toHaveAttribute('aria-invalid', 'true');
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();
    await headerCreateButton(page).click();
    await expect(page.getByRole('dialog').getByLabel('이름')).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('카테고리 생성 — 409 가 아닌 실패(500)는 토스트로 알리고 이름 칸 오류는 없다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    // POST → 500 서버 오류 모킹(본문 메시지 없음 — 호출부 폴백 문구가 토스트로 나온다)
    await mockApi(page, 'POST', '/api/v1/dataset-categories', {}, { status: 500 });

    await page.goto('/data/categories');
    await headerCreateButton(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByLabel('이름').fill('행정');
    await dialog.getByRole('button', { name: '만들기' }).click();

    // 범용 실패 토스트가 보이고 이름 칸에는 오류가 없어야 한다
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: '카테고리 생성에 실패했습니다.' }),
    ).toBeVisible();
    await expect(dialog.getByLabel('이름')).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('카테고리 생성 — 요청이 도는 사이 이름을 고쳤으면 늦게 온 409 는 칸에 붙이지 않고 토스트로 알린다 (WD-905)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    // POST 응답을 붙잡아 두었다가 이름을 고친 뒤 409 로 풀어 준다(늦게 온 응답 재현)
    const held = await holdApi(page, 'POST', '/api/v1/dataset-categories', 409, {
      status: 409,
      error: 'Conflict',
      message: '이미 사용 중인 카테고리 이름입니다.',
    });

    await page.goto('/data/categories');
    await headerCreateButton(page).click();
    const dialog = page.getByRole('dialog');
    const nameInput = dialog.getByLabel('이름');
    await nameInput.fill('행정');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect.poll(() => held.requests.length).toBe(1);

    // 도는 사이 중복이 아닌 이름으로 고친 뒤 409 를 돌려준다
    await nameInput.fill('행정2');
    held.release();

    // 실패는 토스트로 알리고, 지금 칸(행정2)에는 중복 오류를 붙이지 않아 「만들기」가 잠기지 않는다
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '이미 사용 중인 카테고리 이름입니다.' })).toBeVisible();
    await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('button', { name: '만들기' })).toBeEnabled();
  });

  test('카테고리 수정 — 중복 이름(409)이면 이름 칸에 인라인 오류를 보이고 토스트는 띄우지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 카테고리 목록 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    // PUT → 409 Conflict 응답 모킹 (백엔드 영어 메시지 포함)
    const conflictMessage = 'Category name already exists: 운영';
    await mockApi(
      page,
      'PUT',
      '/api/v1/dataset-categories/1',
      { status: 409, error: 'Conflict', message: conflictMessage },
      { status: 409 },
    );

    await page.goto('/data/categories');

    // 첫 번째 카테고리(소방 데이터) 편집 버튼 클릭 — aria-label 기반 셀렉터
    await page.getByRole('button', { name: '소방 데이터 편집' }).click();

    // 수정 다이얼로그가 열리는지 확인
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: '카테고리 수정' })).toBeVisible();

    // 다른 카테고리와 중복되는 이름으로 수정 후 제출
    const nameInput = page.getByRole('dialog').getByLabel('이름');
    await nameInput.clear();
    await nameInput.fill('운영');
    await page.getByRole('dialog').getByRole('button', { name: '수정' }).click();

    // 이름 칸에 인라인 오류가 붙고 포커스가 가며, 토스트는 뜨지 않아야 한다
    const dialog = page.getByRole('dialog');
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('alert')).toHaveText('이미 사용 중인 카테고리 이름입니다.');
    await expect(nameInput).toBeFocused();
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // 모킹한 409 본문의 message 가 화면 어디에도 나오지 않아야 한다(인라인 오류가 그려진 뒤 확인)
    await expect(page.getByText(conflictMessage)).toHaveCount(0);

    // 설명만 고치면 이름 칸 중복 오류가 남아 있으므로 「수정」은 꺼진 채여야 한다(같은 이름 재전송 방지)
    await dialog.getByLabel('설명').fill('바뀐 설명');
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('button', { name: '수정' })).toBeDisabled();

    // 이름을 고치면 인라인 오류가 사라지고 「수정」이 다시 켜진다(수정 폼도 onChange 재검증)
    await nameInput.fill('운영2');
    await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '수정' })).toBeEnabled();

    // 다시 중복 이름으로 오류를 만든 뒤 닫았다 열면 서버 오류가 남지 않아야 한다(openEditDialog 의 reset)
    await nameInput.fill('운영');
    await dialog.getByRole('button', { name: '수정' }).click();
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: '소방 데이터 편집' }).click();
    await expect(nameInput).toHaveValue('소방 데이터');
    await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('카테고리 삭제 — 삭제 확인 후 DELETE API 호출', async ({
    authenticatedPage: page,
  }) => {
    // 카테고리 목록 모킹 (첫 번째 카테고리 id=1)
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    // DELETE /api/v1/dataset-categories/1 캡처 설정
    const deleteCapture = await mockApi(
      page,
      'DELETE',
      '/api/v1/dataset-categories/1',
      {},
      { capture: true },
    );

    await page.goto('/data/categories');

    // 첫 번째 카테고리(소방 데이터) 삭제 버튼 클릭 — aria-label 기반 셀렉터
    await page.getByRole('button', { name: '소방 데이터 삭제' }).click();

    // AlertDialog 삭제 확인 다이얼로그가 열리는지 확인
    await expect(page.getByRole('alertdialog')).toBeVisible();

    // 확인 버튼 클릭 → DELETE API 호출
    const confirmButton = page.getByRole('alertdialog').getByRole('button', { name: /삭제|확인/ });
    await confirmButton.click();

    // DELETE API가 실제로 호출되었는지 확인
    const req = await deleteCapture.waitForRequest();
    expect(req).toBeTruthy();
  });

  test('생성 다이얼로그 — 이름 비어있을 때 생성 버튼이 비활성화된다 (이슈 #49 회귀)', async ({
    authenticatedPage: page,
  }) => {
    // 빈 목록 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);

    await page.goto('/data/categories');

    // 새 카테고리 다이얼로그 열기
    await headerCreateButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 이름 필드가 비어있으면 생성 버튼이 비활성화 상태여야 한다
    const createBtn = page.getByRole('dialog').getByRole('button', { name: '만들기' });
    await expect(createBtn).toBeDisabled();

    // 이름 입력 후 활성화되는지 확인
    await page.getByLabel('이름').fill('테스트 카테고리');
    await expect(createBtn).toBeEnabled();

    // 이름을 다시 지우면 비활성화로 돌아와야 한다
    await page.getByLabel('이름').clear();
    await expect(createBtn).toBeDisabled();
  });

  test('수정 다이얼로그 — 이름 지우면 수정 버튼이 비활성화된다 (이슈 #49 회귀)', async ({
    authenticatedPage: page,
  }) => {
    // 카테고리 목록 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    await page.goto('/data/categories');

    // 첫 번째 카테고리 편집 버튼 클릭
    await page.getByRole('button', { name: '소방 데이터 편집' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 수정 버튼은 초기에 기존 이름이 있으므로 활성화 상태
    const editBtn = page.getByRole('dialog').getByRole('button', { name: '수정' });
    await expect(editBtn).toBeEnabled();

    // 이름 필드를 비우면 수정 버튼이 비활성화되어야 한다
    const nameInput = page.locator('#edit-name');
    await nameInput.clear();
    await expect(editBtn).toBeDisabled();
  });

  test('생성 다이얼로그 — 공백만 있는 이름은 생성 버튼을 비활성화한다 (이슈 #659 회귀)', async ({
    authenticatedPage: page,
  }) => {
    // 빈 목록 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);

    await page.goto('/data/categories');

    // 새 카테고리 다이얼로그 열기
    await headerCreateButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    const createBtn = page.getByRole('dialog').getByRole('button', { name: '만들기' });

    // 공백 문자만 입력 — trim() 없이 min(1)만 검사하면 통과해버리던 버그(#659)
    await page.getByLabel('이름').fill('   ');
    await expect(createBtn).toBeDisabled();

    // 앞뒤 공백이 섞인 정상 이름은 trim 후 통과해야 하며, 버튼이 활성화된다
    await page.getByLabel('이름').fill('  정상 이름  ');
    await expect(createBtn).toBeEnabled();
  });

  test('생성 다이얼로그 — 앞뒤 공백이 trim된 이름으로 생성 요청이 전송된다 (이슈 #659 회귀)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);

    // POST 요청 payload 캡처 — trim된 값이 그대로 전달되는지 검증
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/dataset-categories',
      { id: 11, name: '앞뒤공백카테고리', description: '' },
      { capture: true },
    );

    await page.goto('/data/categories');

    await headerCreateButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 이름 앞뒤에 공백을 섞어 입력
    await page.getByLabel('이름').fill('  앞뒤공백카테고리  ');
    await page.getByRole('dialog').getByRole('button', { name: '만들기' }).click();

    // 서버로 전송되는 payload의 name은 trim된 값이어야 한다
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '앞뒤공백카테고리' });
  });

  test('생성 다이얼로그 — 이름 필수 표시와 비활성 이유 안내가 보인다 (WD-809)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await page.goto('/data/categories');

    // 로케이터는 지연 평가라 다이얼로그를 닫았다 다시 열어도 그대로 쓴다
    const dialog = page.getByRole('dialog');
    const openDialog = async () => {
      await headerCreateButton(page).click();
      await expect(dialog).toBeVisible();
    };
    await openDialog();

    const hint = dialog.getByText('이름을 입력하면 만들 수 있습니다.');
    const nameError = dialog.getByText('카테고리 이름을 입력해주세요.');
    const nameInput = dialog.locator('#create-name');
    const createBtn = dialog.getByRole('button', { name: '만들기' });

    // 열자마자 필수 표시(*)와 안내가 보이고, 입력과 안내가 aria-describedby 로 이어진다
    await expect(dialog.locator('label[for="create-name"]')).toHaveText('이름*');
    // 별표는 눈으로만 보이고(접근 이름에서는 빠짐), 필수 여부는 aria-required 로 알린다 (WD-908)
    await expect(dialog.getByRole('textbox', { name: '이름', exact: true })).toHaveAttribute('aria-required', 'true');
    await expect(hint).toBeVisible();
    await expect(nameInput).toHaveAttribute('aria-describedby', /create-name-hint/);
    // 안내가 보이는 그 화면에서 「만들기」가 꺼져 있다 — 안내가 꺼진 이유를 설명한다
    await expect(createBtn).toBeDisabled();

    // 이름을 입력하면 안내가 사라지고, 안내 연결도 풀리며, 버튼이 켜진다
    await nameInput.fill('테스트 카테고리');
    await expect(hint).toBeHidden();
    await expect(nameInput).not.toHaveAttribute('aria-describedby', /create-name-hint/);
    await expect(createBtn).toBeEnabled();

    // 지우면 오류 문구만 보이고 안내는 보이지 않는다
    await nameInput.clear();
    await expect(nameError).toBeVisible();
    await expect(hint).toBeHidden();

    // 공백만 넣어도 오류 문구만 보인다
    await nameInput.fill('   ');
    await expect(nameError).toBeVisible();
    await expect(hint).toBeHidden();

    // 닫았다가 다시 열면 안내가 다시 보인다
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();
    await openDialog();
    await expect(hint).toBeVisible();
  });

  test('수정 다이얼로그 — 이름 필수 표시가 보인다 (WD-809)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await page.goto('/data/categories');

    await page.getByRole('button', { name: '소방 데이터 편집' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog').locator('label[for="edit-name"]')).toHaveText('이름*');
    // 별표는 눈으로만 보이고(접근 이름에서는 빠짐), 필수 여부는 aria-required 로 알린다 (WD-908)
    await expect(page.getByRole('dialog').getByRole('textbox', { name: '이름', exact: true })).toHaveAttribute('aria-required', 'true');
  });

  test('생성 다이얼로그 — 설명이 255자를 넘으면 칸 아래에 이유가 보이고 줄이면 사라진다 (WD-1340)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    // 경계값(255자)은 실제로 보내진다 — POST payload 를 잡아 설명이 잘리지 않았는지 본다
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/dataset-categories',
      { id: 11, name: '테스트 카테고리', description: '가'.repeat(255) },
      { capture: true },
    );
    await page.goto('/data/categories');
    await headerCreateButton(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const desc = dialog.locator('#create-description');
    const msg = dialog.getByText('설명은 255자 이하여야 합니다.');
    const createBtn = dialog.getByRole('button', { name: '만들기' });

    await dialog.locator('#create-name').fill('테스트 카테고리');
    // 256자 — 버튼이 꺼진 이유가 설명 칸 아래에 보인다
    await desc.fill('가'.repeat(256));
    await expect(msg).toBeVisible();
    await expect(desc).toHaveAttribute('aria-invalid', 'true');
    await expect(createBtn).toBeDisabled();

    // 255자 — 문구가 사라지고 버튼이 켜진다
    await desc.fill('가'.repeat(255));
    await expect(msg).toBeHidden();
    await expect(createBtn).toBeEnabled();

    // 만들면 255자 설명이 그대로 요청에 실린다
    await createBtn.click();
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '테스트 카테고리', description: '가'.repeat(255) });
  });

  test('수정 다이얼로그 — 설명이 255자를 넘으면 칸 아래에 이유가 보이고 줄이면 사라진다 (WD-1340)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await page.goto('/data/categories');
    await page.getByRole('button', { name: '소방 데이터 편집' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const desc = dialog.locator('#edit-description');
    const msg = dialog.getByText('설명은 255자 이하여야 합니다.');
    const editBtn = dialog.getByRole('button', { name: '수정' });

    await desc.fill('가'.repeat(300));
    await expect(msg).toBeVisible();
    await expect(desc).toHaveAttribute('aria-invalid', 'true');
    await expect(editBtn).toBeDisabled();

    await desc.fill('가'.repeat(100));
    await expect(msg).toBeHidden();
    await expect(editBtn).toBeEnabled();
  });

  test('검색 입력으로 카테고리를 필터링한다 (이슈 #75)', async ({
    authenticatedPage: page,
  }) => {
    // 카테고리 3개 (소방 데이터 / 통계 데이터 / 기타) 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    await page.goto('/data/categories');

    // 초기 — 3개 행 모두 보임
    await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '통계 데이터', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '기타', exact: true })).toBeVisible();

    // "소방"으로 검색 → 1건만 남아야 함 (SearchInput debounce 300ms 한 번만)
    await page.getByLabel('카테고리 검색').fill('소방');
    await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '통계 데이터', exact: true })).not.toBeVisible();
    await expect(page.getByRole('cell', { name: '기타', exact: true })).not.toBeVisible();

    // 결과 카운트(1 / 3) 노출 확인 — 결과가 있을 때는 개수가 낭독된다
    await expect(page.getByText('1 / 3')).toBeVisible();
    await expect(page.getByText('1 / 3')).not.toHaveAttribute('aria-hidden', 'true');

    // 일치하지 않는 키워드 → 빈 상태 메시지 (전체 빈 상태와 다른 메시지)
    await page.getByLabel('카테고리 검색').fill('존재하지않는키워드xyz');
    await expect(page.getByText("'존재하지않는키워드xyz'에 대한 결과가 없습니다.")).toBeVisible();
    await expect(page.getByText('다른 키워드로 검색해 보세요.')).toBeVisible();
    // 0건이면 표 안 status 가 안내를 읽으므로 개수(0 / 3)는 낭독하지 않는다 — 두 번 읽힘 방지 (WD-815)
    await expect(page.getByText('0 / 3')).toHaveAttribute('aria-hidden', 'true');

    // 검색 지우기 → 다시 3건 모두
    await page.getByRole('button', { name: '검색어 지우기' }).click();
    await expect(page.getByText('3개')).toBeVisible();
  });

  test('검색 초기화를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-985)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await page.goto('/data/categories');

    const input = page.getByLabel('카테고리 검색');
    await input.fill('존재하지않는키워드xyz');
    const reset = page.getByRole('button', { name: '검색 초기화' });
    await expect(reset).toBeVisible();
    // 키보드로 누르면 버튼이 사라져도 초점이 body 로 떨어지지 않고 검색 입력으로 가야 한다
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
  });

  test('검색어 지우기(X)를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-1276)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await page.goto('/data/categories');

    const input = page.getByLabel('카테고리 검색');
    await input.fill('소방');
    const clear = page.getByRole('button', { name: '검색어 지우기' });
    await expect(clear).toBeVisible();
    // 키보드로 X 를 누르면 버튼이 사라지는데, 고치기 전에는 초점이 body 로 떨어져
    // toBeFocused 가 실패했다(WD-1276). 지금은 검색 입력으로 돌아와야 한다.
    await clear.focus();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    await expect(clear).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(page.getByText('3개')).toBeVisible();
  });

  test('검색 0건이면 공용 검색 빈 상태와 「검색 초기화」를 보이고, 누르면 전체 목록으로 돌아온다 (WD-904)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await page.goto('/data/categories');

    // 앞뒤 공백은 다듬어 검색어로 보여준다
    await page.getByLabel('카테고리 검색').fill('  xyz  ');
    await expect(page.getByText("'xyz'에 대한 결과가 없습니다.")).toBeVisible();
    const table = page.locator('table');
    await expect(table.getByRole('button', { name: '검색 초기화' })).toBeVisible();
    // 검색 0건에는 만들기 CTA 를 그리지 않는다(실제 0건일 때만)
    await expect(table.getByRole('button', { name: '새 카테고리 만들기' })).toHaveCount(0);

    await table.getByRole('button', { name: '검색 초기화' }).click();
    await expect(page.getByLabel('카테고리 검색')).toHaveValue('');
    await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '통계 데이터', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '기타', exact: true })).toBeVisible();
    await expect(page.getByText('3개')).toBeVisible();
  });

  test('공백만 입력하면 검색 빈 상태가 나오지 않는다 (WD-904)', async ({ authenticatedPage: page }) => {
    // 실제 0건 + 쓰기 권한(기본 fixture) — 공백 검색이 검색 빈 상태로 바뀌면 안 된다
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await page.goto('/data/categories');
    await expect(page.getByText('카테고리가 없습니다.')).toBeVisible();

    // 고정 대기 대신 결정적 전이를 쓴다: 먼저 'xyz' 를 넣어 디바운스가 적용된 것(검색 빈 상태)을 확인하고,
    // 그다음 공백만 넣는다. 「카테고리가 없습니다.」 는 공백 값이 디바운스로 반영된 뒤에만 다시 나타나므로
    // 「바뀌지 않음」 단언이 공허하지 않다.
    await page.getByLabel('카테고리 검색').fill('xyz');
    await expect(page.getByText("'xyz'에 대한 결과가 없습니다.")).toBeVisible();
    await page.getByLabel('카테고리 검색').fill('   ');

    await expect(page.getByText('카테고리가 없습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '검색 초기화' })).toHaveCount(0);
    await expect(page.locator('tbody').getByRole('button', { name: '새 카테고리 만들기' })).toBeVisible();
  });

  test('카테고리가 없고 쓰기 권한이 있으면 「새 카테고리」 CTA 가 만들기 창을 연다 (WD-904)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await page.goto('/data/categories');

    await expect(page.getByText('카테고리가 없습니다.')).toBeVisible();
    // 헤더 버튼으로 열어 이름을 입력하고 취소한 뒤, tbody CTA 로 다시 열면 폼이 초기화돼 있어야 한다
    await headerCreateButton(page).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('이름').fill('임시 이름');
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toHaveCount(0);

    await page.locator('tbody').getByRole('button', { name: '새 카테고리 만들기' }).click();
    await expect(page.getByRole('dialog').getByText('새 카테고리', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog').getByLabel('이름')).toHaveValue('');
  });

  test('쓰기 권한이 없으면 빈 목록에 「새 카테고리」 CTA 가 없다 (WD-904)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page, ['dataset:read']);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    // 권한 응답이 도착한 뒤에 판정해야 「CTA 없음」이 권한 로딩 전의 숨김이 아님을 보장한다
    await gotoWithPermissions(page, '/data/categories');

    await expect(page.getByText('카테고리가 없습니다.')).toBeVisible();
    // 응답 처리 후 한 프레임 쉬어 리렌더를 반영한다
    await nextFrame(page);
    await expect(page.locator('tbody').getByRole('button', { name: '새 카테고리 만들기' })).toHaveCount(0);
  });

  test('정렬 드롭다운으로 카테고리 순서를 변경한다 (이슈 #75)', async ({
    authenticatedPage: page,
  }) => {
    // 정렬 비교를 위해 id/이름이 의도적으로 다른 카테고리 셋업
    await mockApi(page, 'GET', '/api/v1/dataset-categories', [
      { id: 5, name: '나카테고리', description: 'B' },
      { id: 2, name: '가카테고리', description: 'A' },
      { id: 9, name: '다카테고리', description: 'C' },
    ]);

    await page.goto('/data/categories');

    // 정렬 드롭다운(role=combobox + aria-label="정렬 기준") 열기
    const sortTrigger = page.getByRole('combobox', { name: '정렬 기준' });
    await expect(sortTrigger).toBeVisible();

    // 각 행의 첫 번째 셀(이름 컬럼) 텍스트 시퀀스를 추출하는 헬퍼.
    // - 헤더 행은 columnheader role이라 cell role 필터에 포함되지 않음.
    // - 첫 번째 셀(이름)만 추출해 정렬 결과를 단순 비교.
    const readNameOrder = async (): Promise<string[]> => {
      const cells = await page.getByRole('cell').allTextContents();
      // 카테고리당 셀 3개(이름/설명/작업) — 0, 3, 6, ... 인덱스가 이름 셀
      return cells.filter((_, i) => i % 3 === 0);
    };

    // 기본값: 이름 오름차순 → 가, 나, 다 순
    expect(await readNameOrder()).toEqual(['가카테고리', '나카테고리', '다카테고리']);

    // 이름 내림차순으로 변경 → 다, 나, 가
    await sortTrigger.click();
    await page.getByRole('option', { name: '이름 (내림차순)' }).click();
    expect(await readNameOrder()).toEqual(['다카테고리', '나카테고리', '가카테고리']);

    // 생성순 (오래된 순) = id asc → id 2, 5, 9 순 → 가, 나, 다
    await sortTrigger.click();
    await page.getByRole('option', { name: '생성순 (오래된 순)' }).click();
    expect(await readNameOrder()).toEqual(['가카테고리', '나카테고리', '다카테고리']);

    // 생성순 (최신 순) = id desc → id 9, 5, 2 순 → 다, 나, 가
    await sortTrigger.click();
    await page.getByRole('option', { name: '생성순 (최신 순)' }).click();
    expect(await readNameOrder()).toEqual(['다카테고리', '나카테고리', '가카테고리']);
  });

  test('편집·삭제 버튼에 aria-label이 부여된다 (접근성 회귀)', async ({
    authenticatedPage: page,
  }) => {
    // 카테고리 3개 목록 모킹
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());

    await page.goto('/data/categories');

    // 첫 번째 카테고리(소방 데이터)의 편집·삭제 버튼에 aria-label이 있어야 한다
    await expect(page.getByRole('button', { name: '소방 데이터 편집' })).toBeVisible();
    await expect(page.getByRole('button', { name: '소방 데이터 삭제' })).toBeVisible();

    // 모든 카테고리에 편집/삭제 버튼 각 3개씩 있어야 한다 (소방 데이터, 통계 데이터, 기타)
    await expect(page.getByRole('button', { name: /편집$/ })).toHaveCount(3);
    await expect(page.getByRole('button', { name: /삭제$/ })).toHaveCount(3);
  });
});

/**
 * 카테고리 목록 — 띄어쓰기 없는 긴 이름·설명 (WD-559, WD-634)
 * - 100자 이름·설명이 칸을 늘려 편집·삭제 칸이 화면 밖으로 밀렸다. 1280·1024 두 폭에서 표가 들어맞고 말줄임된다.
 */
test.describe('카테고리 목록 긴 이름·설명 말줄임 (WD-559)', () => {
  const LONG_NAME = '카'.repeat(100);
  const LONG_DESC = '설'.repeat(100);

  for (const width of TABLE_LAYOUT_WIDTHS) {
    test(`${width}px 에서 100자 이름·설명이 있어도 표가 넘치지 않고 삭제 버튼까지 보인다`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const [first, ...rest] = createCategories();
      await mockApi(page, 'GET', '/api/v1/dataset-categories', [
        { ...first, name: LONG_NAME, description: LONG_DESC },
        ...rest,
      ]);
      await page.goto('/data/categories');

      const row = page.getByRole('row').filter({ has: page.getByText(LONG_NAME, { exact: true }) });
      await expectTableFits(row.getByRole('button', { name: `${LONG_NAME} 삭제` }));
      // WD-650: --k(작업 열 선언 폭 + 긴 값 칸 여백)가 헤더와 맞는다
      await expectKMatchesDeclaredWidths(row.getByRole('button', { name: `${LONG_NAME} 삭제` }));
      await expectLongValueTruncated(row.getByText(LONG_NAME, { exact: true }), LONG_NAME);
      await expectLongValueTruncated(row.getByText(LONG_DESC, { exact: true }), LONG_DESC);
    });

    // WD-650: 작업 열이 없을 때(조회 전용)는 --k 에서 작업 열 폭(7.5rem)을 빼지 않아야 긴 값이 남는 폭을 다 쓴다.
    // 이전에는 그리지도 않는 작업 열 폭만큼 상한이 줄어 표 오른쪽이 비고 긴 값이 필요 이상으로 잘렸다.
    test(`${width}px 조회 전용(작업 열 없음)에서는 긴 값 상한이 작업 열 폭을 빼지 않는다 (WD-650)`, async ({
      authenticatedPage: page,
    }) => {
      await grantDatasetPermissions(page, ['dataset:read']);
      await page.setViewportSize({ width, height: 800 });
      const [first, ...rest] = createCategories();
      await mockApi(page, 'GET', '/api/v1/dataset-categories', [
        { ...first, name: LONG_NAME, description: LONG_DESC },
        ...rest,
      ]);
      await page.goto('/data/categories');

      const nameEl = page.getByText(LONG_NAME, { exact: true });
      const row = page.getByRole('row').filter({ has: nameEl });
      await expect(page.getByRole('columnheader', { name: '작업' })).toHaveCount(0);
      await expectTableFits(row.getByRole('cell').last());
      // 작업 열이 없으면 --k 는 긴 값 칸 여백(2rem)뿐이어야 한다
      await expectKMatchesDeclaredWidths(row.getByRole('cell').last());
      await expectLongValueTruncated(nameEl, LONG_NAME);
      // 이름 상한 = min(20rem, (표 폭 − 2rem) × 0.32) — 작업 열 7.5rem 을 빼면 이보다 좁아진다
      const m = await nameEl.evaluate((el) => {
        const container = el.closest('[data-slot="table-container"]');
        if (!container) throw new Error('table-container 를 찾지 못했다');
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {
          width: el.getBoundingClientRect().width,
          expected: Math.min(20 * rem, (container.clientWidth - 2 * rem) * 0.32),
        };
      });
      expect(m.width, '이름 상한이 작업 열 폭을 빼지 않은 값').toBeGreaterThanOrEqual(m.expected - 2);
    });

    test(`${width}px 에서 평범한 길이의 이름·설명은 잘리지 않는다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 800 });
      const NAME = '소방 출동 기록 원천 데이터';
      const DESC = '119 상황실에서 매일 적재하는 출동·도착 시각 원천 기록 모음';
      const [first, ...rest] = createCategories();
      await mockApi(page, 'GET', '/api/v1/dataset-categories', [{ ...first, name: NAME, description: DESC }, ...rest]);
      await page.goto('/data/categories');

      const row = page.getByRole('row').filter({ has: page.getByText(NAME, { exact: true }) });
      await expectTableFits(row.getByRole('cell').last());
      await expectValueNotTruncated(row.getByText(NAME, { exact: true }));
      await expectValueNotTruncated(row.getByText(DESC, { exact: true }));
    });
  }
});

// WD-1035: 목록 조회가 실패하면 「카테고리가 없습니다」·「0개」 로 오해되지 않게 오류 행을 보이고 개수는 그리지 않는다
test.describe('카테고리 목록 조회 실패 (WD-1035)', () => {
  test('카테고리 목록 조회가 실패하면 오류 행과 다시 시도가 보이고 개수는 그리지 않는다 (WD-1035)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', { message: '서버 오류' }, { status: 500 });
    await page.goto('/data/categories');

    // 앱이 첫 실패를 한 번 재시도하므로 최종 오류 UI(다시 시도)를 기다린다
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
    await expect(page.getByText('서버 오류')).toBeVisible();
    await expect(page.getByText('카테고리가 없습니다.')).toHaveCount(0);
    await expect(page.getByText(/^\d+개$/)).toHaveCount(0);
  });

  test('카테고리 목록 실패 뒤 다시 시도가 성공하면 행과 개수가 보인다 (WD-1035)', async ({ authenticatedPage: page }) => {
    let ok = false;
    let requests = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/dataset-categories',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        requests += 1;
        if (ok) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([createCategory({ id: 1, name: '다시 받은 카테고리' })]),
          });
        }
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: '서버 오류' }),
        });
      },
    );
    await page.goto('/data/categories');
    const retry = page.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible();

    ok = true;
    const before = requests;
    await retry.click();

    await expect.poll(() => requests).toBeGreaterThan(before);
    await expect(page.getByText('다시 받은 카테고리')).toBeVisible();
    await expect(page.getByText('1개')).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test('카테고리 목록 첫 로딩 중에는 「0개」 를 그리지 않고 받은 뒤 개수를 보인다 (WD-1035 리뷰)', async ({ authenticatedPage: page }) => {
    const held = await holdApi(page, 'GET', '/api/v1/dataset-categories', 200, [createCategory({ id: 1, name: '받은 카테고리' })]);
    await page.goto('/data/categories');
    // 응답을 붙잡은 동안(스켈레톤) 개수가 없어야 한다 — 「0개」 가 거짓 개수로 읽히지 않게
    await expect.poll(() => held.requests.length).toBeGreaterThan(0);
    await expect(page.getByText(/^\d+개$/)).toHaveCount(0);
    held.release();
    await expect(page.getByText('받은 카테고리')).toBeVisible();
    await expect(page.getByText('1개')).toBeVisible();
  });

  test('카테고리 목록 403 은 다시 시도 없이 권한 안내만 보이고 개수는 그리지 않는다 (WD-1035)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', { message: '권한이 없습니다' }, { status: 403 });
    await page.goto('/data/categories');

    await expect(page.getByText('카테고리 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(page.getByText(/^\d+개$/)).toHaveCount(0);
  });
});
