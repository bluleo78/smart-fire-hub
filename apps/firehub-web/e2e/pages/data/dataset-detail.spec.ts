import { createCategories, createDatasetDetail } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';
import { expectMinHitTarget } from '../../fixtures/hit-target';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';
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
 * 데이터셋 상세 페이지 E2E 테스트 (WD-1436)
 * 탭·URL·즐겨찾기·태그·상태·복제·떠나기 가드·권한 등 브라우저가 필요 없는 단언은 vitest(DatasetDetailPage.test.tsx)로 옮겼다.
 * 여기에는 라우트 → 페이지 → API → 화면 대표 흐름(@wiring)과, happy-dom 이 못 재는 것만 남겼다:
 * CPU 지연 아래 탭 경쟁(@platform), 클릭 타깃 크기(@layout), 키보드·마우스 포커스(@input).
 */
test.describe('데이터셋 상세 페이지', () => {
  test('데이터셋 상세 정보가 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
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

  /**
   * WD-851: 저장소 기능 조회 실패(직접 목 500 — 공용 목이 생겨도 재현이 사라지지 않게)로 데이터 탭 마운트 때 rowSearch 가 흔들려,
   * 라우터 transition 대기 중 효과가 낡은 URL 로 탭을 되돌리던 경쟁을 CPU 8배 늦춤으로 재현한다.
   * CDP CPU 늦춤은 실제 브라우저 엔진에서만 되므로 @platform 으로 남긴다.
   */
  test('부하 아래 탭 클릭 직후 URL 반영 전에 고른 탭이 되돌아가지 않는다 (WD-851)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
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

  test('즐겨찾기 별 버튼은 최소 클릭 타깃 32×32 이상이고 접근 이름·키보드 포커스 링을 가진다(WD-1342)', { tag: ['@layout', '@input'] }, async ({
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

  test('즐겨찾기 해제 상태도 같은 크기·aria-label(해제)을 가진다(WD-1342)', { tag: '@layout' }, async ({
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
  test('즐겨찾기 별은 마우스로 클릭했을 때는 포커스 링을 보이지 않는다(WD-1342)', { tag: '@input' }, async ({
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

  /**
   * WD-415: 「수정」·「취소」를 키보드로 누르면 누른 버튼이 사라지며 포커스가 body 로 떨어졌다.
   * 이제 편집 폼이 열리면 첫 칸(데이터셋 이름)으로, 「취소」 뒤에는 다시 나타난 「수정」 버튼으로 간다.
   */
  test('「기본 정보」 수정·취소를 키보드로 누르면 포커스가 이름 칸과 「수정」 버튼으로 간다 (WD-415)', { tag: '@input' }, async ({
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

  /** WD-395: 태그 「×」 — 이름에 태그가 들어가고 누르는 영역이 24×24px 이상이어야 한다(되돌리기는 vitest) */
  test('WD-395 × 버튼 이름에 태그가 들어가고 누르는 영역이 24×24px 이상이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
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

  /**
   * WD-1778: 「추가」를 disabled 로 잠그면 누른 버튼의 초점이 body 로 떨어진다(happy-dom 은 재지 못한다).
   * 요청 중·실패 뒤·성공 뒤의 초점을 실제 브라우저로 본다. 추천 버튼은 두 번 눌러도 초점이 남아야 한다.
   */
  test('WD-1778 태그를 추가하는 동안과 실패한 뒤에도 누른 버튼에 초점이 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupDetailPageMocks(page, 1);
    // 단계마다 POST 를 새로 붙잡는다(나중에 등록한 route 가 먼저 받는다) — release 로 그 단계의 응답을 보낸다
    const holdPost = (status: number, body: unknown) => holdApi(page, 'POST', '/api/v1/datasets/1/tags', status, body);
    const serverError = { status: 500, message: '서버 오류' };
    await page.goto('/data/datasets/1');
    const trigger = page.getByTitle('태그 추가');
    await trigger.click();
    const input = page.getByPlaceholder('태그 입력...');
    await input.fill('화재');
    const add = page.getByRole('button', { name: '추가', exact: true });

    const backgroundOf = () => add.evaluate((el) => getComputedStyle(el).backgroundColor);
    const restingBackground = await backgroundOf();
    const first = await holdPost(500, serverError);
    await add.focus();
    await page.keyboard.press('Enter');
    await expect(add).toHaveAttribute('aria-disabled', 'true');
    await expect(add).toBeFocused();
    // 잠긴(aria-disabled) 버튼은 풀릴 때까지 기다리므로 force 로 누른다 — 실제 마우스 누름이다
    await add.click({ force: true });
    await expect(add).toBeFocused();
    await expectSingleHeldRequest(() => first.requests.length);
    // 마우스가 위에 있어도 잠긴 동안은 누를 수 있는 것처럼 색이 바뀌지 않는다(리뷰 후속) — 위 누름이 마우스를 버튼에 두었다
    expect(await add.evaluate((el) => el.matches(':hover'))).toBe(true);
    await add.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); // 색 전환이 끝난 뒤에 잰다
    expect(await backgroundOf()).toBe(restingBackground);

    first.release();
    await expect(page.getByText('서버 오류')).toBeVisible();
    await expect(add).not.toHaveAttribute('aria-disabled');
    await expect(add).toBeFocused();
    const retry = await holdPost(500, serverError);
    await page.keyboard.press('Enter');
    await expect.poll(() => retry.requests.length).toBe(1);
    retry.release();
    await expect(add).not.toHaveAttribute('aria-disabled');

    // 추천은 친 글자로 거르므로 비운다
    await input.fill('');
    const suggestion = page.getByRole('button', { name: 'sample', exact: true });
    const suggested = await holdPost(500, serverError);
    await suggestion.click();
    await expect(suggestion).toHaveAttribute('aria-disabled', 'true');
    await suggestion.click({ force: true });
    await expect(suggestion).toBeFocused();
    await expectSingleHeldRequest(() => suggested.requests.length);
    suggested.release();
    await expect(suggestion).not.toHaveAttribute('aria-disabled');

    await input.fill('화재');
    const success = await holdPost(201, {});
    await add.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => success.requests.length).toBe(1);
    success.release();
    await expect(input).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});
