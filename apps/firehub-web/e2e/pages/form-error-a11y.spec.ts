import { mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetMocks } from '../fixtures/dataset.fixture';

/**
 * 폼 오류 문구의 접근성 연결 (WD-515)
 * - 로그인 2건과 데이터셋 만들기의 aria 연결 단언(aria-invalid·aria-describedby·role=alert)은 vitest 로 옮겼다(WD-1440 —
 *   LoginPage.test.tsx 「로그인 폼 오류 접근성 연결」, DatasetCreatePage.test.tsx 「데이터셋 만들기 폼 오류 접근성 연결」).
 * - 여기에는 실제 포커스가 필요한 것만 남긴다: 한 글자씩 쳐서 오류가 사라지는 순간에도 입력이 다시 그려지지 않아 포커스·값이 그대로인가.
 */
test.describe('폼 오류 문구 접근성 연결 (WD-515)', () => {
  test('데이터셋 만들기: 한 글자씩 쳐서 오류가 사라져도 이름 입력의 포커스·값이 유지된다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await mockApi(page, 'POST', '/api/v1/datasets', {}, { status: 201 });

    await page.goto('/data/datasets/new');
    await page.getByRole('button', { name: '만들기' }).click();

    const name = page.getByLabel('데이터셋 이름');
    await expect(name).toHaveAttribute('aria-invalid', 'true');

    // 한 글자씩 쳐서 오류가 사라지는 순간에도 입력이 다시 그려지지 않아 포커스·값이 그대로인지 본다
    await name.click();
    await name.pressSequentially('접근성 확인');
    await expect(name).toHaveValue('접근성 확인');
    await expect(name).toBeFocused();
    await expect(page.locator('#name-error')).toHaveCount(0);
  });
});
