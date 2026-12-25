import type { Page } from '@playwright/test';

import { createCategories, createCategory } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { mainScroller, scrollMainTo } from '../../fixtures/main-scroll';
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

/**
 * 카테고리가 많을 때의 행 가상화 (WD-1987)
 * - 30행을 넘으면 스크롤 상자(<main>) 화면 근처 행만 DOM 에 둔다. 스크롤·열 폭·초점은 happy-dom 이 재지 못한다.
 */
test.describe('카테고리가 많을 때 화면 근처 행만 그린다 (WD-1987)', () => {
  const COUNT = 200;
  const pad = (n: number) => String(n).padStart(3, '0');
  // 이름순 = id 순이 되게 번호를 0 으로 채운다. 긴 이름(50자)·긴 설명(200자)은 가운데 몇 행에만 둔다 —
  // 처음 화면에는 없다가 스크롤하면 나타나 열 폭을 흔들 수 있는 배치다
  const manyCategories = () =>
    Array.from({ length: COUNT }, (_, i) => {
      const id = i + 1;
      const long = id >= 100 && id <= 104;
      return createCategory({
        id,
        name: long ? `카테고리 ${pad(id)} `.padEnd(50, '긴') : `카테고리 ${pad(id)}`,
        description: long ? '설'.repeat(200) : `설명 ${pad(id)}`,
      });
    });

  const editButton = (page: Page, n: number) =>
    page.getByRole('button', { name: new RegExp(`^카테고리 ${pad(n)}.* 편집$`) });
  const dataRows = (page: Page) => page.locator('tbody tr:not([aria-hidden="true"])');

  /** 본문 스크롤 상자를 끝까지 스크롤한 거리의 가운데로 옮긴다 */
  async function scrollMainToMiddle(page: Page) {
    await scrollMainTo(page, await mainScroller(page).evaluate((el) => (el.scrollHeight - el.clientHeight) / 2));
  }

  async function openList(page: Page, list = manyCategories()) {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', list);
    await page.goto('/data/categories');
    await expect(editButton(page, 1)).toBeVisible();
  }

  test('200개여도 DOM 행은 화면 근처만이고 끝까지 스크롤하면 마지막 행이 보인다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await openList(page);
    expect(await page.locator('tbody tr').count()).toBeLessThan(60);
    // 머리 행 1 + 데이터 200
    await expect(page.getByRole('table')).toHaveAttribute('aria-rowcount', '201');
    await expect(page.getByText('200개', { exact: true })).toBeVisible();
    await expect(dataRows(page).first()).toHaveAttribute('aria-rowindex', '2');

    await scrollMainTo(page, 'bottom');
    await expect(editButton(page, COUNT)).toBeInViewport();
    expect(await page.locator('tbody tr').count()).toBeLessThan(60);
  });

  for (const width of [1280, 375]) {
    test(`${width}px: 긴 이름이 가운데에만 있어도 스크롤 위치에 따라 열 폭이 바뀌지 않는다`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await openList(page);
      const widths = () =>
        page.locator('thead th').evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width));
      const top = await widths();
      expect(top).toHaveLength(3);

      for (const to of ['middle', 'bottom', 'top'] as const) {
        if (to === 'middle') await scrollMainToMiddle(page);
        else await scrollMainTo(page, to === 'top' ? 0 : 'bottom');
        // 그 위치의 행이 그려진 뒤에 잰다 — 가운데는 긴 이름 행이어야 한다
        await expect(editButton(page, to === 'middle' ? 102 : to === 'bottom' ? COUNT : 1)).toBeInViewport();
        const now = await widths();
        now.forEach((w, i) => expect(Math.abs(w - top[i]), `${to} 의 ${i + 1}번째 열 폭`).toBeLessThanOrEqual(1));
        await expectTableFits(page.locator('tbody tr:not([aria-hidden="true"]) td').last());
      }
    });
  }

  // 고정 레이아웃의 열 몫이 글자 상한 몫과 어긋나면 30행을 넘는 순간 긴 값이 더 일찍 잘린다(리뷰 후속).
  // 좁은 표·글자 상한이 rem 값에 닿는 넓은 표를 모두 본다
  for (const width of [375, 1024, 1280, 1600]) {
    test(`${width}px: 30행을 넘어도 긴 이름·설명이 보이는 폭이 줄지 않는다`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const longRows = manyCategories().map((c) => ({ ...c, name: c.name.padEnd(50, '긴'), description: '설'.repeat(200) }));
      /** 첫 행 이름·설명 글자가 실제로 보이는 폭 — 칸 밖으로 나간 만큼은 빼고 잰다 */
      const shownWidths = async (count: number) => {
        await openList(page, longRows.slice(0, count));
        await expect(page.getByText(`${count}개`, { exact: true })).toBeVisible();
        return dataRows(page)
          .first()
          .locator('td')
          .evaluateAll((tds) =>
            tds.slice(0, 2).map((td) => {
              const text = td.firstElementChild!.getBoundingClientRect();
              const cell = td.getBoundingClientRect();
              const padding = parseFloat(getComputedStyle(td).paddingRight);
              return Math.min(text.right, cell.right - padding) - text.left;
            }),
          );
      };
      const auto = await shownWidths(30);
      const fixed = await shownWidths(31);
      fixed.forEach((w, i) => expect(w, `${i === 0 ? '이름' : '설명'} 폭`).toBeGreaterThanOrEqual(auto[i] - 1));
      await expectTableFits(dataRows(page).first().locator('td').last());
    });
  }

  test('가운데 행의 편집 창을 Esc 로 닫으면 초점이 그 편집 버튼으로 돌아온다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openList(page);
    await scrollMainToMiddle(page);
    const button = editButton(page, 102);
    await button.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // 창이 열린 채 표 밖을 누르면(토스트 등) 훅의 초점 행 기억은 지워진다 — 그래도 창을 연 행은 고정 행이라 남아야 한다
    await mainScroller(page).evaluate(async (el) => {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // 창이 열린 채 본문이 맨 위로 가도(재조회·스크롤) 창을 연 행은 DOM 에 남아야 돌아갈 자리가 있다
    await scrollMainTo(page, 0);
    await expect(page.locator('tbody tr[aria-rowindex="2"]')).toBeAttached();
    await expect(page.locator('tbody tr[aria-rowindex="60"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test('이름을 바꿔 뒤쪽으로 옮겨 간 행도 저장 뒤 초점이 그 행의 편집 버튼에 있다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const list = manyCategories();
    // 마지막 행은 늘 그려 두므로, 그 바로 앞(끝에서 두 번째)으로 보내야 옮겨 간 행을 붙드는지 드러난다
    const newName = '카테고리 199 뒤로 옮김';
    let saved = false;
    await mockCategoryRename(page, list, 100, newName, () => {
      saved = true;
    });
    await page.goto('/data/categories');
    await expect(editButton(page, 1)).toBeVisible();
    await scrollMainToMiddle(page);

    await editButton(page, 100).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('이름').fill(newName);
    await dialog.getByRole('button', { name: '수정' }).click();
    await expect(dialog).toHaveCount(0);
    expect(saved).toBe(true);

    const moved = page.getByRole('button', { name: `${newName} 편집` });
    // 새 목록이 그려져 옮겨 간 위치(199번째 = aria-rowindex 200)가 될 때까지
    await expect(page.locator('tbody tr').filter({ has: moved })).toHaveAttribute('aria-rowindex', '200');
    await expect(moved).toBeFocused();
  });

  test('보는 동안 30행에서 31행이 돼도 스크롤 위치와 행이 연 확인 창·초점이 그대로다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    const all = manyCategories();
    let current = all.slice(0, 30);
    await page.route(
      (url) => url.pathname === '/api/v1/dataset-categories',
      (route) => (route.request().method() === 'GET' ? route.fulfill({ json: current }) : route.fallback()),
    );
    await page.goto('/data/categories');
    await expect(editButton(page, 1)).toBeVisible();
    await expect(page.locator('tbody tr[data-index]')).toHaveCount(0);
    await scrollMainTo(page, 'bottom');
    const scrollTop = () => mainScroller(page).evaluate((el) => el.scrollTop);
    const before = await scrollTop();
    expect(before).toBeGreaterThan(0);

    const remove = page.getByRole('button', { name: '카테고리 030 삭제', exact: true });
    await remove.click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();

    // 다른 세션이 하나를 더해, 주기 재조회(60초)로 가상화 기준을 넘는다
    current = all.slice(0, 31);
    await page.clock.runFor(61_000);
    await expect(page.getByText('31개', { exact: true })).toBeAttached();
    await expect(page.locator('tbody tr[data-index]').first()).toBeAttached();
    await page.clock.runFor(1_000);
    await expect(dialog).toBeVisible();
    expect(Math.abs((await scrollTop()) - before)).toBeLessThanOrEqual(1);

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
  });

  test('보는 동안 30행에서 31행이 돼도 화면 밖에 있는 초점 행의 버튼이 초점을 지킨다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    const all = manyCategories();
    let current = all.slice(0, 30);
    await page.route(
      (url) => url.pathname === '/api/v1/dataset-categories',
      (route) => (route.request().method() === 'GET' ? route.fulfill({ json: current }) : route.fallback()),
    );
    await page.goto('/data/categories');
    await expect(editButton(page, 1)).toBeVisible();
    // 26번째 행에 초점을 둔 채 맨 위로 올린다 — 화면·덧그림 범위 밖이라 초점만이 그 행을 붙들 이유다
    const button = editButton(page, 26);
    await button.focus();
    await scrollMainTo(page, 0);

    current = all.slice(0, 31);
    await page.clock.runFor(61_000);
    await expect(page.getByText('31개', { exact: true })).toBeAttached();
    await expect(page.locator('tbody tr[data-index]').first()).toBeAttached();
    await page.clock.runFor(1_000);
    await expect(button).toBeFocused();

    // 넘어간 뒤 스크롤을 더 해도(보이는 범위를 다시 계산해도) 초점 행은 남는다
    await scrollMainTo(page, 'bottom');
    await page.clock.runFor(1_000);
    await scrollMainTo(page, 0);
    await page.clock.runFor(1_000);
    await expect(button).toBeFocused();
  });

  test('검색으로 줄였다 지워도 마지막 행까지 닿는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openList(page);
    await scrollMainTo(page, 'bottom');
    await expect(editButton(page, COUNT)).toBeVisible();

    const input = page.getByLabel('카테고리 검색');
    await input.fill('카테고리 00');
    await expect(page.getByText('9 / 200', { exact: true })).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(9);
    await expect(page.locator('tbody tr[data-index]')).toHaveCount(0);
    await expect(page.getByRole('table')).not.toHaveAttribute('aria-rowcount', /.*/);

    await input.fill('');
    await expect(page.getByText('200개', { exact: true })).toBeVisible();
    await scrollMainTo(page, 'bottom');
    await expect(editButton(page, COUNT)).toBeInViewport();
    // 뒤에서 두 번째는 늘 그려 두는 행이 아니다 — 스크롤을 따라 창이 다시 움직이는지 본다
    await expect(editButton(page, COUNT - 1)).toBeInViewport();
  });
});

/** 목록 GET 과 그 안 한 항목의 PUT 을 모킹한다 — 저장한 뒤의 GET 은 새 이름을 돌려준다 */
async function mockCategoryRename(
  page: Page,
  list: ReturnType<typeof createCategory>[],
  id: number,
  newName: string,
  onSave: () => void,
) {
  let current = list;
  await page.route(
    (url) => url.pathname === '/api/v1/dataset-categories',
    (route) => (route.request().method() === 'GET' ? route.fulfill({ json: current }) : route.fallback()),
  );
  await page.route(
    (url) => url.pathname === `/api/v1/dataset-categories/${id}`,
    (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      current = list.map((c) => (c.id === id ? { ...c, name: newName } : c));
      onSave();
      return route.fulfill({ json: current.find((c) => c.id === id) });
    },
  );
}
