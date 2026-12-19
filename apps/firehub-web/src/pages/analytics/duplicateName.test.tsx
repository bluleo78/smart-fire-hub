/**
 * 분석 자산 이름 중복(409 DUPLICATE_NAME) 화면 vitest (WD-824 → WD-1437) — E2E duplicate-name.spec.ts 전체를 옮겼다.
 * 결함: 같은 소유자가 같은 이름의 쿼리·차트·대시보드를 여러 개 만들 수 있어 목록에서 구분되지 않았다.
 * 이제 서버가 중복 이름을 409 DUPLICATE_NAME 으로 막고, 화면은 서버 문구를 이름 칸 아래에 보이며
 * 창을 닫지 않고 토스트도 띄우지 않는다(같은 문구가 두 번 보이지 않게). 대시보드 목록은 작성자·공유 표시로 같은 이름도 구분한다.
 * 한 spec 이 네 화면(쿼리 편집·차트 빌더·대시보드 목록의 만들기·설정)을 도는 파일이라 spec 과 같은 단위로 한 파일에 둔다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { createChart, createDashboard, createDashboardListItem, createSavedQuery } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import {
  API,
  captureRequests,
  chartBuilderHandlers,
  dashboardListHandlers,
  fill,
  queryEditorHandlers,
  renderAnalytics,
} from './analyticsTest.test-helpers';
import ChartBuilderPage from './ChartBuilderPage';
import DashboardListPage from './DashboardListPage';
import QueryEditorPage from './QueryEditorPage';

/** 서버가 돌려주는 자원별 문구(api ResourceKind 의 message 와 같다) */
const QUERY_MSG = '이미 있는 쿼리 이름입니다. 다른 이름을 입력하세요.';
const CHART_MSG = '이미 있는 차트 이름입니다. 다른 이름을 입력하세요.';
const DASHBOARD_MSG = '이미 있는 대시보드 이름입니다. 다른 이름을 입력하세요.';

/** 409 DUPLICATE_NAME 응답 */
const duplicate = (message: string) =>
  HttpResponse.json({ status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message }, { status: 409 });

describe('이름 중복 409 — 이름 칸 오류 (WD-824)', () => {
  it('쿼리 저장: 이름 칸 아래에 서버 문구가 한 번 보이고 저장 창이 닫히지 않는다', async () => {
    const put = captureRequests('PUT', '/analytics/queries/1', () => duplicate(QUERY_MSG));
    const { user } = renderAnalytics(<QueryEditorPage />, {
      path: '/analytics/queries/1',
      route: '/analytics/queries/:id',
      handlers: [put.handler, ...queryEditorHandlers({ query: createSavedQuery({ id: 1 }) })],
    });
    await waitFor(() => expect(document.querySelector('.cm-content')).toHaveTextContent('SELECT'));

    await user.click(await screen.findByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('dialog', { name: '쿼리 수정' });
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    const nameField = dialog.querySelector('#query-name')!.parentElement as HTMLElement;
    expect(await within(nameField).findByText(QUERY_MSG)).toBeInTheDocument();
    expect(put.calls).toHaveLength(1);
    // 창 안·토스트 어디에도 같은 문구가 또 없다
    expect(screen.getAllByText(QUERY_MSG)).toHaveLength(1);
    expect(dialog).toBeInTheDocument();

    // 이름을 고치면 오류가 사라진다
    await fill(user, dialog.querySelector('#query-name') as HTMLElement, '다른 이름');
    await waitFor(() => expect(screen.queryByText(QUERY_MSG)).not.toBeInTheDocument());
  });

  it('차트 저장: 이름 칸 아래에 서버 문구가 한 번 보이고 저장 창이 닫히지 않는다', async () => {
    const put = captureRequests('PUT', '/analytics/charts/1', () => duplicate(CHART_MSG));
    const { user } = renderAnalytics(<ChartBuilderPage />, {
      path: '/analytics/charts/1',
      route: '/analytics/charts/:id',
      handlers: [put.handler, ...chartBuilderHandlers({ chart: createChart({ id: 1 }) })],
    });
    expect((await screen.findAllByText('테스트 차트')).length).toBeGreaterThan(0);

    await user.click(await screen.findByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    const nameField = dialog.querySelector('#chart-name')!.parentElement as HTMLElement;
    expect(await within(nameField).findByText(CHART_MSG)).toBeInTheDocument();
    expect(put.calls).toHaveLength(1);
    expect(screen.getAllByText(CHART_MSG)).toHaveLength(1);
    expect(dialog).toBeInTheDocument();

    await fill(user, dialog.querySelector('#chart-name') as HTMLElement, '다른 이름');
    await waitFor(() => expect(screen.queryByText(CHART_MSG)).not.toBeInTheDocument());
  });

  it('대시보드 만들기: 이름 칸 아래에 서버 문구가 한 번 보이고 창이 닫히지 않는다', async () => {
    const post = captureRequests('POST', '/analytics/dashboards', () => duplicate(DASHBOARD_MSG));
    const { user } = renderAnalytics(<DashboardListPage />, {
      path: '/analytics/dashboards',
      handlers: [post.handler, ...dashboardListHandlers([createDashboardListItem({ id: 1, name: '테스트 대시보드 1' })])],
    });
    await user.click(await screen.findByRole('button', { name: '새 대시보드' }));
    const dialog = await screen.findByRole('dialog');
    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '겹치는 이름');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    const nameField = dialog.querySelector('#dash-name')!.parentElement as HTMLElement;
    expect(await within(nameField).findByText(DASHBOARD_MSG)).toBeInTheDocument();
    expect(post.calls).toHaveLength(1);
    expect(post.calls[0].body).toMatchObject({ name: '겹치는 이름' });
    expect(screen.getAllByText(DASHBOARD_MSG)).toHaveLength(1);
    expect(dialog).toBeInTheDocument();

    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '겹치지 않는 이름');
    await waitFor(() => expect(screen.queryByText(DASHBOARD_MSG)).not.toBeInTheDocument());
  });

  it('대시보드 설정: 이름을 겹치게 고쳐 저장하면 이름 칸 아래에 서버 문구가 보이고 창이 닫히지 않는다', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => duplicate(DASHBOARD_MSG));
    const { user } = renderAnalytics(<DashboardListPage />, {
      path: '/analytics/dashboards',
      handlers: [
        put.handler,
        http.get(`${API}/analytics/dashboards/1`, () => HttpResponse.json(createDashboard({ id: 1 }))),
        // 설정 창이 열 때 부르는 공유 영향 조회 — 이 시험의 관심사가 아니므로 영향 없음으로 답한다
        http.get(`${API}/analytics/dashboards/1/share-impact`, () =>
          HttpResponse.json({ privateChartCount: 0, privateQueryCount: 0, sharedChartCount: 0, sharedQueryCount: 0 }),
        ),
        ...dashboardListHandlers([createDashboardListItem({ id: 1, name: '설정 대시보드' })]),
      ],
    });
    const row = await screen.findByRole('row', { name: /설정 대시보드/ });
    await user.click(within(row).getByLabelText(/ 설정$/));
    const dialog = await screen.findByRole('dialog', { name: '대시보드 설정' });
    await fill(user, dialog.querySelector('#edit-dash-name') as HTMLElement, '이미 있는 이름');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    const nameField = dialog.querySelector('#edit-dash-name')!.parentElement as HTMLElement;
    expect(await within(nameField).findByText(DASHBOARD_MSG)).toBeInTheDocument();
    expect(put.calls).toHaveLength(1);
    expect(screen.getAllByText(DASHBOARD_MSG)).toHaveLength(1);
    expect(dialog).toBeInTheDocument();
  });

  it('대시보드 목록: 같은 이름이어도 작성자 이름과 공유 배지로 구분된다', async () => {
    renderAnalytics(<DashboardListPage />, {
      path: '/analytics/dashboards',
      handlers: [
        http.get(`${API}/analytics/dashboards`, () =>
          HttpResponse.json(
            createPageResponse([
              createDashboardListItem({ id: 1, name: '월간 현황', createdByName: '김작성', isShared: false }),
              createDashboardListItem({ id: 2, name: '월간 현황', createdByName: '박공유', isShared: true, createdBy: 2 }),
            ]),
          ),
        ),
      ],
    });
    const mine = await screen.findByRole('row', { name: /김작성/ });
    const shared = screen.getByRole('row', { name: /박공유/ });
    expect(mine).toHaveTextContent('월간 현황');
    expect(shared).toHaveTextContent('월간 현황');
    expect(within(shared).getByText('공유', { exact: true })).toBeInTheDocument();
    expect(within(mine).queryByText('공유', { exact: true })).not.toBeInTheDocument();
  });
});
