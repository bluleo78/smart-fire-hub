/**
 * 칼럼 정의 체크박스 라벨 클릭 E2E (WD-1589)
 *
 * 데이터셋 만들기 폼의 「기본 키」·「NULL 허용」·「인덱스 생성」 라벨 텍스트를 클릭하면 체크가 토글되어야 한다.
 *
 * 왜 E2E 인가(2026-12-16 실측):
 *  - happy-dom 과 Playwright Chromium 은 모두 <label for> → <button> 클릭 전달을 네이티브로 수행해서,
 *    소스 수정 없이도 이 단언이 두 환경 모두에서 통과한다(원본 결함은 어느 자동 환경에서도 재현 안 됨 —
 *    a11y-점검의 「라벨 클릭 불통」 실측과 재현 조건이 다르다).
 *  - 반면 라벨 forwarding 을 막지 않은 전달(`preventDefault` 없는 onClick)로 바꾸면 실제 Chromium 에서
 *    두 번 토글되어 이 spec 이 실패한다(2026-12-16 실측: 2 failed). 즉 이 spec 은 재현용이 아니라
 *    「엔진과 무관하게 정확히 한 번 토글된다」는 통과 기준이자 이중 전달 회귀 가드다.
 *  - happy-dom 은 라벨 forwarding 의 기본 동작 취소(preventDefault) 세부까지 실제 엔진과 동일하다고 보장할 수 없어
 *    최종 확인은 실제 브라우저에서 한다(「테스트 종류 판정」의 @input — 엔진 동작).
 */
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetMocks } from '../../fixtures/dataset.fixture';

// 생성 폼이 쓰기 흐름이라 기본 인증 fixture(권한 비어 있음) 대신 데이터셋 쓰기 권한을 준다(dataset-create.spec 와 동일)
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
  await setupDatasetMocks(page);
});

test.describe('칼럼 정의 체크박스 라벨 클릭 (WD-1589)', () => {
  test('「기본 키」 라벨을 클릭하면 체크가 토글된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/data/datasets/new');
    const pk = page.getByRole('checkbox', { name: '기본 키' });
    await expect(pk).not.toBeChecked();

    // 라벨 텍스트 클릭 → 체크 (16×16 박스 말고 라벨만 눌러도 동작해야 한다)
    await page.getByText('기본 키').click();
    await expect(pk).toBeChecked();

    // 한 번 더 → 해제 (이중 전달로 두 번 토글되지 않는지도 함께 본다)
    await page.getByText('기본 키').click();
    await expect(pk).not.toBeChecked();
  });

  test('「NULL 허용」·「인덱스 생성」 라벨도 클릭하면 토글된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/data/datasets/new');
    const nullable = page.getByRole('checkbox', { name: 'NULL 허용' });
    const indexed = page.getByRole('checkbox', { name: '인덱스 생성' });
    // 기본 칼럼 정의: NULL 허용은 켜짐, 인덱스 생성은 꺼짐
    await expect(nullable).toBeChecked();
    await expect(indexed).not.toBeChecked();

    await page.getByText('NULL 허용').click();
    await expect(nullable).not.toBeChecked();

    await page.getByText('인덱스 생성').click();
    await expect(indexed).toBeChecked();
  });
});
