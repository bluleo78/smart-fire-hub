/**
 * WD-1529 — 대시보드 「차트 추가」 대화상자: 공백만 입력한 검색은 검색어 없음으로 보낸다(0건 안내 판정 hasSearch 와 같은 기준).
 * 서버는 공백 검색을 필터 없음으로 보는데(JooqChartRepository isBlank) 예전엔 `search=   ` 를 그대로 보내 쿼리 키만 갈렸다.
 * 입력 → 요청 쿼리 → 목록·0건 화면 판정이라 vitest + MSW 로 충분하다(apps/firehub-web/CLAUDE.md 「테스트 종류 판정」).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';
import { testAuthValue } from '@/test/testAuthValue';

import { createChartListItem, createDashboard } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import DashboardEditorPage from './DashboardEditorPage';

/** 목록에 둘 차트 두 건 — 이름 포함 검색으로 거를 수 있게 서로 겹치지 않는 이름을 쓴다 */
const ALL_CHARTS = [
  createChartListItem({ id: 11, name: '매출 막대' }),
  createChartListItem({ id: 12, name: '지도 차트' }),
];

/**
 * 위젯 0개인 내 대시보드 + 차트 목록 핸들러를 만든다. 차트 목록은 실제 서버처럼 동작한다:
 * `search` 가 없거나 공백뿐이면 필터 없이 전부, 아니면 이름에 그 문자열이 든 것만 돌려준다.
 * 화면이 보낸 `search` 쿼리 값(없으면 null)은 `requestedSearches` 에 쌓아 시험이 확인한다.
 */
function makeHandlers(charts: typeof ALL_CHARTS, requestedSearches: Array<string | null>) {
  return [
    http.get('/api/v1/analytics/dashboards/1', () =>
      HttpResponse.json(
        createDashboard({ id: 1, name: '빈 내 현황판', widgets: [], createdBy: testAuthValue.user!.id }),
      ),
    ),
    http.get('/api/v1/analytics/charts', ({ request }) => {
      const search = new URL(request.url).searchParams.get('search');
      requestedSearches.push(search);
      const matched = search === null || search.trim() === '' ? charts : charts.filter((c) => c.name.includes(search));
      return HttpResponse.json(createPageResponse(matched));
    }),
  ];
}

/** 편집기를 렌더하고 「편집」 → 「차트 추가」로 대화상자를 연다 */
async function openAddDialog(charts: typeof ALL_CHARTS) {
  const requestedSearches: Array<string | null> = [];
  const rendered = renderScreen(<DashboardEditorPage />, {
    path: '/analytics/dashboards/1',
    route: '/analytics/dashboards/:id',
    handlers: makeHandlers(charts, requestedSearches),
  });
  const { user } = rendered;

  // 뷰 모드의 툴바 「편집」으로 편집 모드에 들어간 뒤 「차트 추가」를 누른다
  const toolbar = await screen.findByTestId('dashboard-toolbar');
  await user.click(within(toolbar).getByRole('button', { name: '편집' }));
  await user.click(await screen.findByRole('button', { name: '차트 추가' }));
  const dialog = await screen.findByRole('dialog');
  const input = within(dialog).getByPlaceholderText('차트 검색...');
  return { ...rendered, dialog, input, requestedSearches };
}

describe('차트 추가 대화상자 — 공백 검색 (WD-1529)', () => {
  it('공백만 입력하면 검색어 없음으로 보내 목록이 그대로이고 0건 안내·「검색 초기화」는 나오지 않는다', async () => {
    const { user, dialog, input, requestedSearches } = await openAddDialog(ALL_CHARTS);
    expect(await within(dialog).findByText('매출 막대')).toBeVisible();

    // 공백 3개만 입력 — 어떤 요청에도 search 값이 실리면 안 된다(공백 검색을 서버로 보내지 않는다)
    await user.type(input, '   ');

    expect(input).toHaveValue('   ');
    expect(within(dialog).getByText('매출 막대')).toBeVisible();
    expect(within(dialog).getByText('지도 차트')).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: '검색 초기화' })).toBeNull();
    expect(within(dialog).queryByText('차트가 없습니다.')).toBeNull();
    expect(requestedSearches.every((s) => s === null)).toBe(true);
  });

  it('차트가 없을 때 공백만 입력해도 걸린 검색이 없으므로 「차트가 없습니다.」만 나온다', async () => {
    const { user, dialog, input } = await openAddDialog([]);
    expect(await within(dialog).findByText('차트가 없습니다.')).toBeInTheDocument();

    await user.type(input, '   ');

    expect(within(dialog).getByText('차트가 없습니다.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '검색 초기화' })).toBeNull();
  });

  it('실제 검색어는 그대로 보내고 0건이면 검색어 인용 안내와 「검색 초기화」가 나온다(회귀 가드)', async () => {
    const { user, dialog, input, requestedSearches } = await openAddDialog(ALL_CHARTS);
    expect(await within(dialog).findByText('매출 막대')).toBeVisible();

    await user.type(input, '없는이름');

    const reset = await within(dialog).findByRole('button', { name: '검색 초기화' });
    expect(requestedSearches).toContain('없는이름');
    expect(within(dialog).queryByText('차트가 없습니다.')).toBeNull();

    await user.click(reset);
    await waitFor(() => expect(input).toHaveValue(''));
    expect(await within(dialog).findByText('지도 차트')).toBeVisible();
  });
});
