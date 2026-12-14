import type { Page } from '@playwright/test';

import {
  createCategories,
  createDatasetDetail,
} from '../../factories/dataset.factory';
import { createLevelSummary } from '../../factories/security-level.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';

/**
 * 데이터셋 내보내기 정책 UI(S4, 스펙 §5-4) — exportAllowed 로 다운로드 UI 를 막는다(UI 수준 차단, 서버가 다시 판정).
 * 호버로만 보이는 사유 툴팁(@input)과 버튼 높이(@layout)만 남긴다. 주 버튼 활성/비활성·fail-closed·선택 행 CSV·목록 행 아이콘·
 * 오브젝트 다운로드 아이콘은 pages/data/DatasetExport.test.tsx·tabs/DatasetObjectsTab.test.tsx(vitest)로 옮겼다(WD-1436).
 */
const BLOCKED = '보안 등급 정책상 이 데이터는 내보낼 수 없습니다.';

/** 데이터 탭이 있는 TABLE 데이터셋 상세 — exportAllowed 만 바꿔 끼운다(나중 등록 mock 이 우선). */
async function detail(page: Page, exportAllowed: boolean | null | undefined) {
  await setupDatasetDetailMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await mockApi(
    page,
    'GET',
    '/api/v1/datasets/1',
    createDatasetDetail({ id: 1, name: '인사_평가_2026', securityLevel: createLevelSummary('기밀'), exportAllowed }),
  );
  await setupSecurityLevelMocks(page, {});
}

/** 상세 → 데이터 탭 진입 */
async function openDataTab(page: Page) {
  await page.goto('/data/datasets/1?tab=data');
  await expect(page.getByRole('heading', { name: '인사_평가_2026' })).toBeVisible();
  await page.getByRole('tab', { name: '데이터' }).click();
}

test.describe('데이터셋 내보내기 정책 UI', () => {
  /**
   * WD-1018: 내보내기 창 「컬럼 선택」 옆 전체 선택 버튼은 size="sm" 기본 높이(h-8=32px)를 따른다.
   * 예전엔 className 에 h-7 을 덮어써 28px 로 그려졌다 — 다시 덮어쓰면 이 시험이 28 로 실패한다.
   */
  test('내보내기 창 컬럼 전체 선택 버튼 높이가 32px 이다 (WD-1018)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await detail(page, true);
    await mockApi(page, 'GET', '/api/v1/datasets/1/export/estimate', {
      rowCount: 2,
      async: false,
      hasGeometryColumn: false,
      columns: [{ columnName: 'name', displayName: '이름', dataType: 'TEXT' }],
    });
    await openDataTab(page);
    await page.getByRole('button', { name: '내보내기' }).click();
    const toggle = page.getByRole('dialog').getByRole('button', { name: /^(전체 선택|선택 해제)$/ });
    await expect(toggle).toBeVisible();
    // 다이얼로그 열림 애니메이션(scale 0.95→1) 중에는 boundingBox 가 31 로 줄어 보이므로, 변환 영향이 없는 computed height 로 잰다.
    await expect(toggle).toHaveCSS('height', '32px');
  });

  test('exportAllowed=false 면 데이터 탭 내보내기는 비활성이고 사유 툴팁이 뜬다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await detail(page, false);
    await openDataTab(page);
    const btn = page.getByRole('button', { name: '내보내기' });
    await expect(btn).toBeDisabled();
    // 비활성 버튼은 포인터 이벤트가 없어 래퍼(span role=group)에 호버한다 — 래퍼 이름은 '동작 — 사유'(스크린리더)
    const wrapper = page.getByRole('group', { name: `내보내기 — ${BLOCKED}`, exact: true });
    await wrapper.hover();
    await expect(page.getByRole('tooltip')).toHaveText(BLOCKED);
  });
});
