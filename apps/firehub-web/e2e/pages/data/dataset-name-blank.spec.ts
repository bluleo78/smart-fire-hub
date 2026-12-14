import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetMocks } from '../../fixtures/dataset.fixture';

// 만들기 흐름을 검증하므로 데이터셋 쓰기 권한을 준다(기본 인증 fixture 는 권한이 비어 있다).
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터셋 이름 공백 검증 (WD-502) — WD-1436 에서 줄임
 *
 * 만들기·정보 수정·복제 다이얼로그의 공백 이름 안내·요청 부재·앞뒤 공백 자르기·길이 상한은 vitest 로 옮겼다
 * (만들기 → src/pages/data/DatasetCreatePage.test.tsx, 정보 수정·복제 → src/pages/data/DatasetDetailPage.test.tsx).
 * 여기에는 happy-dom 이 믿고 보일 수 없는 포커스 이동만 남긴다.
 */
test.describe('데이터셋 이름 공백 검증 (WD-502)', () => {
  test('만들기: 공백만 넣은 이름으로 제출하면 이름 칸으로 포커스가 이동한다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);

    await page.goto('/data/datasets/new');
    await page.getByLabel('데이터셋 이름').fill('   ');
    await page.getByLabel('테이블명').fill('tbl_qa3_space');
    await page.getByPlaceholder('예: user_id').fill('c1');
    await page.getByRole('button', { name: '만들기' }).click();

    // 이름 칸 한국어 안내(vitest 가 문구·요청 부재를 본다)와 함께 포커스가 이름 칸으로 간다
    await expect(page.getByText('데이터셋 이름을 입력하세요')).toBeVisible();
    await expect(page.getByLabel('데이터셋 이름')).toBeFocused();
  });
});
