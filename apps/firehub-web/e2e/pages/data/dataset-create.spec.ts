import { createDatasetDetail } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetMocks } from '../../fixtures/dataset.fixture';

// 생성·수정·삭제 진입점은 권한이 있을 때만 보인다(WD-144) — 기본 인증 fixture 는 권한이 비어 있으므로 쓰기 흐름을 검증하는 이 spec 은
// 데이터셋 쓰기 권한(dataset:write·dataset:delete 포함)을 준다. 조회 전용 노출은 dataset-list-permissions.spec.ts 가 검증한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터셋 생성 페이지 E2E 테스트 (WD-1436 에서 줄임)
 *
 * 폼 렌더링·머리글 위계·유효성·취소·서버 오류·payload·TEMP 출처·테이블명 형식·컬럼 삭제 버튼·임시 데이터셋 중복 검사는
 * src/pages/data/DatasetCreatePage.test.tsx(vitest)로 옮겼다. 여기에는 브라우저가 필요한 두 가지만 남긴다.
 *  - @wiring: 라우트 → 페이지 → API → 상세 이동의 대표 정상 흐름 (payload 도 함께 본다)
 *  - @input : 검증 실패 때 첫 오류 필드로 포커스가 옮겨 가는 것 (happy-dom 은 실제 포커스 이동을 믿고 보일 수 없다)
 *             컬럼을 Enter 로 지운 뒤의 초점과, 누른 Enter 의 자동 반복이 폼을 제출하지 않는 것 (WD-2103 — 반복 키의 암묵 제출은 브라우저만 한다)
 */
test.describe('데이터셋 생성 페이지', () => {
  test('폼 입력 후 정상 생성 시 상세 페이지로 이동한다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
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

    // SchemaBuilder의 첫 번째 컬럼명 입력 (필수, 영문 소문자로 시작)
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

  test('필수 필드 없이 제출하면 첫 오류 필드(데이터셋 이름)로 포커스가 이동한다 (#69)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');

    // 빈 폼 상태에서 생성 버튼 클릭 — onInvalid 콜백이 첫 오류 필드에 focus 한다
    await page.getByRole('button', { name: '만들기' }).click();

    // 첫 번째 에러 필드(name)에 자동 포커스가 이동하는지 검증 (오류 문구·토스트 부재는 vitest 가 본다)
    await expect(page.getByLabel('데이터셋 이름')).toBeFocused();
  });

  test('컬럼을 Enter 로 지우면 초점이 남은 컬럼명 칸으로 가고, 누르고 있어도 폼이 제출되지 않는다 (WD-2103)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets/new');
    await page.getByRole('button', { name: '컬럼 추가' }).click();
    // 생성 POST 는 비동기 검증 뒤에 나가 바로 세면 놓칠 수 있으므로, 키 입력과 함께 동기로 일어나는 submit 이벤트를 센다
    await page.evaluate(() => {
      document.addEventListener('submit', () => {
        document.body.dataset.submits = String(Number(document.body.dataset.submits ?? 0) + 1);
      }, true);
    });

    // Enter 를 누른 채로 둔다 — 두 번째 keydown 부터는 자동 반복(repeat)이고, 그때 초점은 이미 컬럼명 칸이다
    await page.getByRole('button', { name: '컬럼 2 삭제' }).focus();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');

    await expect(page.getByRole('heading', { name: /^컬럼 \d+$/ })).toHaveCount(1);
    await expect(page.getByPlaceholder('예: user_id')).toBeFocused();
    await expect(page.locator('body')).not.toHaveAttribute('data-submits');
  });

  test('좁은 화면에서 저장 방식·출처 분할 버튼이 한 줄로 화면 안에 들어온다 (WD-1580)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/data/datasets/new?storageType=TABLE&originType=SOURCE');

    const radios = page.getByRole('radio');
    await expect(radios).toHaveCount(5);
    const viewportWidth = page.viewportSize()!.width;
    for (const radio of await radios.all()) {
      const box = (await radio.boundingBox())!;
      expect(box.height).toBeLessThanOrEqual(36);
      expect(box.x + box.width).toBeLessThanOrEqual(viewportWidth);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    expect(overflow).toBe(true);
  });
});
