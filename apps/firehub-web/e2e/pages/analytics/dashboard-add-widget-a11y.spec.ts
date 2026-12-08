/**
 * 「차트 추가」 다이얼로그 접근성 E2E 테스트 (WD-1266)
 *
 * 검색 결과 변화(건수·0건)가 스크린리더에 낭독되도록 role="status" 영역이 있는지,
 * 고른 차트가 배경색만이 아니라 aria-pressed 로 노출되는지 검증한다.
 */
import { createChartListItem } from '../../factories/analytics.factory';
import { setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { createPageResponse } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

const ALL = [
  createChartListItem({ id: 1, name: '알파' }),
  createChartListItem({ id: 2, name: '베타' }),
  createChartListItem({ id: 3, name: '감마' }),
];

test('차트 추가 다이얼로그 — 검색 결과 안내가 status 로 낭독되고 선택 상태가 aria-pressed 로 노출된다 (WD-1266)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  // 검색은 서버 쿼리(search)라 요청의 search 값에 따라 응답을 달리한다 (나중에 등록한 라우트가 우선)
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    (route) => {
      const search = new URL(route.request().url()).searchParams.get('search') ?? '';
      const items = ALL.filter((c) => c.name.includes(search));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createPageResponse(items)) });
    },
  );

  await page.goto('/analytics/dashboards/1');
  await page.getByRole('button', { name: '편집 모드' }).click();
  await page.getByRole('button', { name: '차트 추가' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const search = dialog.getByPlaceholder('차트 검색...');

  // (a) 열면 건수 안내가 status 로 있다
  await expect(dialog.getByRole('status').filter({ hasText: '전체 3건 중 3건 표시' })).toBeVisible();

  // (d) 선택 상태 — 고른 버튼만 true, 옮기면 따라 이동
  const alpha = dialog.getByRole('button', { name: /알파/ });
  const beta = dialog.getByRole('button', { name: /베타/ });
  await expect(alpha).toHaveAttribute('aria-pressed', 'false');
  await alpha.click();
  await expect(alpha).toHaveAttribute('aria-pressed', 'true');
  await expect(beta).toHaveAttribute('aria-pressed', 'false');
  await beta.click();
  await expect(beta).toHaveAttribute('aria-pressed', 'true');
  await expect(alpha).toHaveAttribute('aria-pressed', 'false');

  // 검색어를 바꾸면 선택이 풀린다
  await search.fill('');
  await search.fill('a');
  await search.fill('');
  for (const b of [alpha, beta, dialog.getByRole('button', { name: /감마/ })]) {
    await expect(b).toHaveAttribute('aria-pressed', 'false');
  }

  // (b) 검색 결과가 1건이면 안내 문구가 바뀐다
  await search.fill('알파');
  await expect(dialog.getByRole('status').filter({ hasText: '전체 1건 중 1건 표시' })).toBeVisible();

  // (c) 0건이면 「차트가 없습니다.」 가 status 로 보이고, 건수 status 는 남되 비어 있다
  await search.fill('없는이름');
  await expect(dialog.getByRole('status').filter({ hasText: '차트가 없습니다.' })).toBeVisible();
  await expect(dialog.getByRole('status').filter({ hasText: '건 중' })).toHaveCount(0);
  await expect(dialog.getByRole('status').filter({ hasText: /^$/ })).toHaveCount(1);
});
