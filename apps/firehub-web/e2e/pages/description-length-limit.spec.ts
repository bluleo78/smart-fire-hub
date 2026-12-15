import { MAX_DESCRIPTION_LENGTH as LIMIT } from '../../src/lib/validations/description';
import { createCategories, createDatasetDetail } from '../factories/dataset.factory';
import { mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../fixtures/dataset.fixture';

/**
 * 자산 설명 길이 상한 E2E (WD-520)
 *
 * 저장 쿼리·파이프라인·데이터셋의 목록 응답이 설명 전문을 싣는데 설명에 상한이 없어, 20MB 설명 하나가 모든 사용자의 목록을
 * 부풀렸다. 서버가 2,000자를 넘는 설명을 400 으로 거부하므로, 화면도 같은 길이에서 입력을 막는다(대시보드 WD-425 와 같은 방식 —
 * 입력란 maxlength). 이미 저장된 더 긴 설명은 maxlength 가 자르지 않으므로, zod 폼은 한국어 안내를 띄우고 요청을 보내지 않는다.
 *
 * WD-1440: maxlength 로 잘리는 입력란 5곳(쿼리 저장·파이프라인·데이터셋 생성·차트 저장·API 연결 생성/상세)은 vitest 로 옮겼다
 * (DatasetCreatePage·QueryEditorPage·ChartBuilderPage·PipelineEditorPage.basics·ApiConnectionList/DetailPage 의 「설명 길이 상한」).
 * 아래 두 건은 maxlength 보다 긴 값을 `제출` 하는 시험이라 브라우저 고유의 폼 검증에 기대는데,
 * happy-dom 은 값이 maxlength 를 넘으면 제출 자체를 막아(실제 브라우저는 사용자 편집 전에는 막지 않는다) 안내·요청 없음을 거짓으로 보인다 → @platform.
 */
test.describe('설명 길이 상한 (WD-520)', () => {
  test('데이터셋 정보 수정 — 예전에 저장된 2,000자 넘는 설명은 안내가 뜨고 수정 요청을 보내지 않는다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await grantDatasetPermissions(page);
    await setupDatasetDetailMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    // 상한이 생기기 전에 저장된 긴 설명 — maxlength 는 이미 있는 값을 자르지 않는다
    await mockApi(
      page,
      'GET',
      '/api/v1/datasets/1',
      createDatasetDetail({ id: 1, description: '가'.repeat(LIMIT + 1) }),
    );
    const put = await mockApi(page, 'PUT', '/api/v1/datasets/1', {}, { capture: true });

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();
    await page.getByRole('button', { name: '수정' }).click();
    await expect(page.getByLabel('설명')).toHaveAttribute('maxlength', String(LIMIT));
    await page.getByRole('button', { name: '저장', exact: true }).click();

    await expect(page.getByText('데이터셋 설명은 최대 2,000자까지 입력할 수 있습니다.')).toBeVisible();
    expect(put.requests).toHaveLength(0);
  });


  test('데이터셋 복제 — 원본의 2,000자 넘는 설명은 안내가 뜨고 복제 요청을 보내지 않는다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await grantDatasetPermissions(page);
    await setupDatasetDetailMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    // 복제 다이얼로그는 원본 설명을 기본값으로 채운다 — 상한 이전에 저장된 긴 설명이면 그대로 들어온다
    await mockApi(
      page,
      'GET',
      '/api/v1/datasets/1',
      createDatasetDetail({ id: 1, description: '가'.repeat(LIMIT + 1) }),
    );
    const clone = await mockApi(page, 'POST', '/api/v1/datasets/1/clone', {}, { capture: true });

    await page.goto('/data/datasets/1');
    await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();
    await page.getByRole('button', { name: '복제' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '데이터셋 복제' })).toBeVisible();
    await expect(dialog.getByLabel('설명')).toHaveAttribute('maxlength', String(LIMIT));

    await dialog.getByRole('button', { name: '복제' }).click();
    await expect(dialog.getByText('데이터셋 설명은 최대 2,000자까지 입력할 수 있습니다.')).toBeVisible();
    expect(clone.requests).toHaveLength(0);

    // 설명을 상한 안으로 줄이면 복제 요청이 나간다
    await dialog.getByLabel('설명').fill('짧은 설명');
    await dialog.getByRole('button', { name: '복제' }).click();
    const req = await clone.waitForRequest();
    expect(req.payload).toMatchObject({ description: '짧은 설명' });
  });
});
