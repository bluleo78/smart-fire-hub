/**
 * 「차트 추가」 다이얼로그 선택 항목 긴 이름·쿼리명 말줄임 E2E 테스트 (WD-1219)
 *
 * 긴 차트 이름이 말줄임 없이 여러 줄로 줄바꿈되어 항목이 6줄·132px 로 부풀던 결함의 회귀 방지.
 * 이름·쿼리명 줄이 각각 한 줄(truncate)로 그려지는지 expectSingleLine 으로 재고,
 * 실제로 잘리는 값(scrollWidth > clientWidth)인 동시에 title 이 전체 값으로 붙어 있는지는
 * 공용 expectLongValueTruncated 로 단언한다(같은 목록의 설명 줄에 쓰인 WD-1003 방식).
 */
import { createChartListItem } from '../../factories/analytics.factory';
import { enterDashboardEditMode, setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleLine } from '../../fixtures/long-name-layout';
import { expectLongValueTruncated } from '../../fixtures/table-layout';

// 다이얼로그 폭(512px) 안에서 긴 이름이 줄바꿈·말줄임되는 것을 결정적으로 재기 위한 뷰포트
test.use({ viewport: { width: 1280, height: 800 } });

/** 공백 없이 이어 붙인 긴 차트 이름 — 여러 줄로 줄바꿈되면 항목 높이가 부푼다 */
const LONG_NAME = '아주아주긴차트이름테스트_' + '1'.repeat(150);
/** 공백 없이 이어 붙인 긴 쿼리명 — 이름 줄과 함께 한 줄로 말줄임되어야 한다 */
const LONG_QUERY_NAME = '탐색_' + '주간매출'.repeat(40);

test('차트 추가 다이얼로그 선택 항목 — 긴 이름·쿼리명이 한 줄로 말줄임되고 title 로 전체가 보인다 (WD-1219)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  // 빈 대시보드(위젯 없음)로 모킹 — 이슈 재현 경로(빈 상태의 「편집」 버튼)로 편집에 들어가기 위함
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  // 위젯 추가 다이얼로그에 보여줄 차트 목록 — 공용 픽스처의 빈 목록을 긴 이름·쿼리명 1건으로 덮어쓴다
  await mockApi(
    page,
    'GET',
    '/api/v1/analytics/charts',
    createPageResponse([createChartListItem({ id: 1, name: LONG_NAME, savedQueryName: LONG_QUERY_NAME })]),
  );

  await page.goto('/analytics/dashboards/1');
  // 편집 모드 진입 → 머리글 「차트 추가」 → 선택 다이얼로그 열림 (이슈 재현 순서)
  await enterDashboardEditMode(page);
  await page.getByRole('button', { name: '차트 추가' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  // 항목의 이름·쿼리명 글자 요소 — 버튼의 접근성 이름은 세 줄이 합쳐져 나오므로 전체 일치로 글자 div 만 잡는다
  const nameEl = dialog.getByText(LONG_NAME, { exact: true });
  const queryNameEl = dialog.getByText(LONG_QUERY_NAME, { exact: true });
  await expect(nameEl).toBeVisible();
  await expect(queryNameEl).toBeVisible();

  // 이름·쿼리명이 각각 한 줄로 그려진다 — 여러 줄로 줄바꿈되면 실패(WD-1219 결함 재현)
  await expectSingleLine(nameEl);
  await expectSingleLine(queryNameEl);

  // 실제로 잘리는 값이며 title 로 전체를 볼 수 있다(설명 줄 WD-1003 과 같은 방식)
  await expectLongValueTruncated(nameEl, LONG_NAME);
  await expectLongValueTruncated(queryNameEl, LONG_QUERY_NAME);

  // 선택 동작 유지 — 항목 클릭 전에는 추가가 비활성, 클릭 후 활성화된다
  const confirmButton = dialog.getByRole('button', { name: '추가', exact: true });
  await expect(confirmButton).toBeDisabled();
  await page.getByRole('button', { name: LONG_NAME }).click();
  await expect(confirmButton).toBeEnabled();
});