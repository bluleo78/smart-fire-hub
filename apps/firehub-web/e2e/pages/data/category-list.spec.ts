import type { Page } from '@playwright/test';

import { createCategories } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import {
  expectKMatchesDeclaredWidths,
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

/**
 * 카테고리 관리 페이지 E2E (WD-1436 이후)
 *
 * 폼 payload·유효성·409/500 오류·검색·정렬·삭제·권한별 진입점·조회 실패·낡은 목록 배너는 vitest 로 옮겼다
 * (src/pages/data/CategoryListPage.test.tsx). 여기에는 happy-dom 이 재지 못하는 것만 남는다.
 * - @wiring: 라우트 → 페이지 → API → 화면의 대표 정상 흐름(목록 렌더).
 * - @input: 중복 이름(409) 뒤 이름 칸으로 가는 초점, 검색 초기화·지우기 버튼을 키보드로 눌렀을 때의 초점 복원.
 * - @layout: 긴 이름·설명 말줄임과 표 폭(1280·1024).
 */

// 생성·수정·삭제 진입점은 권한이 있을 때만 보인다(WD-144) — 기본 인증 fixture 는 권한이 비어 있으므로 쓰기 흐름을 검증하는 이 spec 은
// 데이터셋 쓰기 권한(dataset:write·dataset:delete 포함)을 준다. 조회 전용 노출은 CategoryListPage.test.tsx 가 검증한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

// WD-904: 빈 목록 CTA(「새 카테고리 만들기」)와 구분해 헤더 버튼(「새 카테고리」)만 정확한 이름으로 집는다.
function headerCreateButton(page: Page) {
  return page.getByRole('button', { name: '새 카테고리', exact: true });
}

test.describe('카테고리 관리 페이지', () => {
  test('카테고리 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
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

  // 이름 칸 인라인 오류 문구·토스트 없음·재검증은 vitest(CategoryListPage.test.tsx). 초점 이동은 happy-dom 으로 보장할 수 없어 여기 남긴다.
  test('카테고리 생성 — 중복 이름(409)이면 초점이 이름 칸으로 간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(
      page,
      'POST',
      '/api/v1/dataset-categories',
      { status: 409, error: 'Conflict', message: 'Category name already exists: 행정' },
      { status: 409 },
    );
    await page.goto('/data/categories');

    await headerCreateButton(page).click();
    const dialog = page.getByRole('dialog');
    const nameInput = dialog.getByLabel('이름');
    await nameInput.fill('행정');
    // 버튼을 눌러 초점이 버튼에 가 있다가 오류 뒤 이름 칸으로 옮겨 가는지 본다
    await dialog.getByRole('button', { name: '만들기' }).click();

    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).toBeFocused();
  });

  test('카테고리 수정 — 중복 이름(409)이면 초점이 이름 칸으로 간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(
      page,
      'PUT',
      '/api/v1/dataset-categories/1',
      { status: 409, error: 'Conflict', message: 'Category name already exists: 운영' },
      { status: 409 },
    );
    await page.goto('/data/categories');

    await page.getByRole('button', { name: '소방 데이터 편집' }).click();
    const dialog = page.getByRole('dialog');
    const nameInput = dialog.getByLabel('이름');
    await nameInput.fill('운영');
    await dialog.getByRole('button', { name: '수정' }).click();

    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).toBeFocused();
  });

  test('검색 초기화를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-985)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('검색어 지우기(X)를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-1276)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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
});

/**
 * 카테고리 목록 — 띄어쓰기 없는 긴 이름·설명 (WD-559, WD-634)
 * - 100자 이름·설명이 칸을 늘려 편집·삭제 칸이 화면 밖으로 밀렸다. 1280·1024 두 폭에서 표가 들어맞고 말줄임된다.
 */
test.describe('카테고리 목록 긴 이름·설명 말줄임 (WD-559)', { tag: '@layout' }, () => {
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
