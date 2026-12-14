import type { Page } from '@playwright/test';

import { createAdminUserDetail } from '../../factories/auth.factory';
import { createCategories } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';
import { gotoWithPermissions } from '../../fixtures/permission-nav';

/**
 * 데이터셋 상세 — 역할(ADMIN)과 권한 코드의 구분 (WD-139, WD-1436)
 *
 * 권한별 쓰기 진입점 노출(복제·태그·수정·행 작업·문서·오브젝트 등 16건)은 vitest(DatasetDetailPage.test.tsx)로 옮겼다.
 * 여기에는 앱 셸 사이드바(「사용자 관리」 링크)로 ADMIN 인식 여부를 확인해야 하는 2건만 @flow 로 남긴다 —
 * 사이드바는 상세 화면 밖(앱 셸)이라 화면 시험(renderScreen)이 올리지 않는다.
 */

const DATASET_ID = 1;
/** 기본 USER 역할의 데이터셋 관련 권한 — 조회 전용 */
const READ_ONLY = ['dataset:read', 'data:read'];

/** 권한 응답을 기다리며 상세 페이지를 연다 — 권한이 반영되기 전의 "숨김"을 결과로 착각하지 않기 위함. */
async function openDetail(page: Page, permissions: string[], tab?: string) {
  await grantDatasetPermissions(page, permissions);
  await setupDatasetDetailMocks(page, DATASET_ID);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', ['sample']);
  await gotoWithPermissions(page, `/data/datasets/${DATASET_ID}${tab ? `?tab=${tab}` : ''}`);
  await expect(page.getByRole('heading', { name: '테스트 데이터셋' })).toBeVisible();
}

test.describe('데이터셋 상세 — 역할과 권한 코드 (WD-139)', { tag: '@flow' }, () => {
  test('상태 변경은 역할이 아니라 dataset:write 로 판정한다 — ADMIN 역할이어도 권한이 없으면 보이지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await openDetail(page, READ_ONLY);
    // ADMIN 으로 인식됐는지 먼저 확인 — 사이드바는 ADMIN 이면 권한 코드 없이도 관리 메뉴(user:read)를 보인다
    await expect(page.getByRole('link', { name: '사용자 관리' })).toBeVisible();
    await expect(page.getByRole('button', { name: '상태 변경' })).toHaveCount(0);
  });

  test('ADMIN 이 아니어도 dataset:write 가 있으면 상태 변경이 보이고 선택한 상태로 저장된다', async ({ authenticatedPage: page }) => {
    const status = await mockApi(page, 'PUT', `/api/v1/datasets/${DATASET_ID}/status`, null, { capture: true });
    await openDetail(page, [...READ_ONLY, 'dataset:write']);
    // 기본 사용자(USER 역할)라 관리 메뉴는 없다 — 역할 덕분에 보이는 것이 아님을 확인
    await expect(page.getByRole('link', { name: '사용자 관리' })).toHaveCount(0);

    await page.getByRole('button', { name: '상태 변경' }).click();
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: /사용 중단/ }).click();
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const req = await status.waitForRequest();
    expect(req.payload).toMatchObject({ status: 'DEPRECATED' });
  });
});
