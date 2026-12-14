/**
 * WD-1532 — 「차트 추가」 대화상자를 닫았다 다시 열면 그 사이 새로 만든 차트·건수가 목록에 나와야 한다.
 *
 * AddWidgetDialog 는 닫혀도 언마운트되지 않아 목록 쿼리가 계속 관찰된다. 그러면 다시 열어도 목록을 새로 받지 않아
 * 그 사이 만든 차트가 빠지고 「전체 N건 중 M건 표시」 건수도 옛 값으로 남는다.
 * (건수·목록 같은 캐시 갱신이라 기하·포커스 이유가 없어 E2E 가 아니라 vitest + MSW 로 둔다 — 「테스트 종류 판정」.)
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';
import { testAuthValue } from '@/test/testAuthValue';

import { createChartListItem, createDashboard } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import DashboardEditorPage from './DashboardEditorPage';

/**
 * 위젯 없는 내 대시보드 + 클로저 배열에서 돌려주는 차트 목록을 만들어 편집기를 렌더한다.
 * 배열을 시험 중간에 바꿔 「닫혀 있는 사이 새 차트가 생긴」 서버를 흉내 낸다.
 * 목록 핸들러는 서버 검색처럼 `search` 쿼리가 있으면 이름에 그 글자가 든 차트만 돌려준다.
 */
function renderEditorWithCharts(charts: ReturnType<typeof createChartListItem>[]) {
  return renderScreen(<DashboardEditorPage />, {
    path: '/analytics/dashboards/1',
    route: '/analytics/dashboards/:id',
    handlers: [
      http.get('/api/v1/analytics/dashboards/1', () =>
        HttpResponse.json(
          createDashboard({ id: 1, name: '빈 내 현황판', widgets: [], createdBy: testAuthValue.user!.id }),
        ),
      ),
      http.get('/api/v1/analytics/charts', ({ request }) => {
        const q = new URL(request.url).searchParams.get('search');
        return HttpResponse.json(createPageResponse(charts.filter((c) => !q || c.name.includes(q))));
      }),
    ],
  });
}

/** 빈 상태의 「편집」으로 편집 모드에 들어간다 — 편집 모드여야 「차트 추가」가 보인다 */
async function enterEditMode(user: ReturnType<typeof renderEditorWithCharts>['user']) {
  const emptyState = await screen.findByTestId('dashboard-empty-state');
  await user.click(within(emptyState).getByRole('button', { name: '편집' }));
  expect(await screen.findByRole('button', { name: '완료' })).toBeVisible();
}

describe('차트 추가 대화상자 재오픈 시 목록 갱신 (WD-1532)', () => {
  it('닫았다 다시 열면 그 사이 새로 만든 차트와 건수가 목록에 나온다', async () => {
    const charts = [
      createChartListItem({ id: 42, name: '막대 차트', chartType: 'BAR' }),
      createChartListItem({ id: 43, name: '지도 차트', chartType: 'MAP' }),
    ];
    const { user } = renderEditorWithCharts(charts);
    await enterEditMode(user);

    // 첫 오픈 — 차트 2건과 건수 낭독이 나온다
    await user.click(screen.getByRole('button', { name: '차트 추가' }));
    let dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: /^막대 차트/ })).toBeVisible();
    expect(await within(dialog).findByText(/전체 2건/)).toBeVisible();

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // 닫혀 있는 사이 새 차트가 생겼다
    charts.push(createChartListItem({ id: 44, name: '세번째 차트', chartType: 'LINE' }));

    // 다시 열면 새 차트와 늘어난 건수가 나와야 한다
    await user.click(screen.getByRole('button', { name: '차트 추가' }));
    dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: /^세번째 차트/ })).toBeVisible();
    expect(await within(dialog).findByText(/전체 3건/)).toBeVisible();
  });

  it('검색어를 넣은 채 닫았다 다시 열면 검색은 비고 새 차트가 전체 목록에 나온다', async () => {
    const charts = [
      createChartListItem({ id: 42, name: '막대 차트', chartType: 'BAR' }),
      createChartListItem({ id: 43, name: '지도 차트', chartType: 'MAP' }),
    ];
    const { user } = renderEditorWithCharts(charts);
    await enterEditMode(user);

    // 첫 오픈 — 검색어 「막대」를 넣으면 막대 차트만 남는다
    await user.click(screen.getByRole('button', { name: '차트 추가' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByPlaceholderText('차트 검색...'), '막대');
    expect(await within(dialog).findByRole('button', { name: /^막대 차트/ })).toBeVisible();
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: /^지도 차트/ })).toBeNull());

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // 닫혀 있는 사이 새 차트가 생겼다
    charts.push(createChartListItem({ id: 44, name: '세번째 차트', chartType: 'LINE' }));

    // 다시 열면 검색은 비고, 새 차트가 전체 목록에 보인다
    await user.click(screen.getByRole('button', { name: '차트 추가' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByPlaceholderText('차트 검색...')).toHaveValue('');
    expect(await within(dialog).findByRole('button', { name: /^세번째 차트/ })).toBeVisible();
  });
});
