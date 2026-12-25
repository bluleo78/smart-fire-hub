/**
 * 대시보드 편집 화면 vitest (WD-1437) — E2E dashboard-editor·dashboard-editor-widget·dashboard-edit-server-sync·dashboard-layout-save-error·
 * dashboard-chart-unsaved-guard·dashboard-fullscreen-edit 에서 happy-dom 으로 옮길 수 있는 시험을 옮겼다(「차트 추가」 창 안쪽은 dashboardAddWidget.test.tsx).
 *
 * 「배치가 바뀐 상태」는 끌기가 아니라 격자 정렬로 만든다: 위젯을 y=5 에 홀로 두면 react-grid-layout 이 편집 시작 때 y=0 으로 끌어올려
 * onLayoutChange 를 부르고, 화면은 서버 좌표(y=5)와 달라진 것을 「바꾼 배치」로 본다. 사용자가 끌어서 만든 같은 상태와 화면 쪽 경로(저장 payload·실패 안내·이탈 확인)가 같다.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 마우스로 끌어 크기를 줄이는 동작 자체와 그 payload 폭(@input — dashboard-editor-widget 리사이즈·layout-save-error·chart-unsaved-guard·
 * edit-layout-keep·edit-server-sync 의 끌기 시험), 전체화면 진입(@platform), 대화상자 초점 단언은 dashboardAddWidget.test.tsx 머리말 참고.
 * 대시보드 설정·공유·내보내기 툴바는 DashboardEditorPage.settings.test.tsx, 위젯 카드 안(차트 그림·표)은 ChartWidgetDisplay.test.tsx 가 맡는다.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { analyticsApi } from '@/api/analytics';
import { DASHBOARD_LIST_KEY, dashboardDetailKey } from '@/hooks/queries/useAnalytics';
import { testAuthValue } from '@/test/testAuthValue';
import type { Dashboard, DashboardWidget } from '@/types/analytics';

import { createChartListItem, createDashboard, createWidget } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import {
  API,
  apiErrorBody,
  captureRequests,
  createGate,
  dashboardEditorHandlers,
  dashboardEditorRoutes,
  enterDashboardEditMode,
  expectNoRequest,
  expectNoToast,
  findToast,
  mockChartSize,
  mockOffsetSize,
  navigateInApp,
  renderAnalytics,
} from './analyticsTest.test-helpers';
import DashboardEditorPage from './DashboardEditorPage';

const DETAIL = '/analytics/dashboards/1';
/** 편집 권한이 있는 작성자 — 남의 대시보드는 「편집」 버튼이 없다 */
const OWNER = testAuthValue.user!.id;

/** 위젯 셋 — 서로 겹치지 않는 자리(격자 정렬로 배치가 바뀌지 않는다) */
const W1 = createWidget({ id: 1, chartId: 1, chartName: '테스트 차트', positionX: 0, positionY: 0 });
const W2 = createWidget({ id: 2, chartId: 2, chartName: '둘째 차트', positionX: 6, positionY: 0 });
const W3 = createWidget({ id: 3, chartId: 3, chartName: '셋째 차트', positionX: 0, positionY: 4 });
/** 홀로 y=5 에 놓인 위젯 — 편집을 시작하면 y=0 으로 끌어올려져 「바꾼 배치」가 된다(위 머리말) */
const LOOSE = createWidget({ id: 1, chartId: 1, chartName: '테스트 차트', positionX: 0, positionY: 5 });

const dashboardOf = (widgets: DashboardWidget[], extra: Partial<Dashboard> = {}) =>
  createDashboard({ id: 1, createdBy: OWNER, widgets, ...extra });

function renderEditor(opts: Parameters<typeof dashboardEditorHandlers>[0] & { path?: string; handlers?: Parameters<typeof renderAnalytics>[1]['handlers'] } = {}) {
  const { path = DETAIL, handlers = [], ...server } = opts;
  return renderAnalytics(dashboardEditorRoutes(DashboardEditorPage, { shell: true }), {
    path,
    handlers: [...handlers, ...dashboardEditorHandlers({ dashboard: dashboardOf([W1]), ...server })],
  });
}

/** 위젯 카드(격자 칸) — 차트 이름으로 찾는다 */
const widgetItem = (name: string): HTMLElement => {
  const item = screen.getByText(name, { exact: true }).closest<HTMLElement>('.react-grid-item');
  expect(item, `「${name}」 위젯 칸이 없다`).not.toBeNull();
  return item as HTMLElement;
};
const widgetCount = () => document.querySelectorAll('.react-grid-item:not(.react-grid-placeholder)').length;

/** 편집 모드에서 이름이 name 인 위젯의 「위젯 제거」를 눌러 삭제 확인 창을 연다 */
async function openRemoveConfirm(user: ReturnType<typeof renderEditor>['user'], name: string) {
  await user.click(within(widgetItem(name)).getByTitle(`「${name}」 위젯 제거`));
  return screen.findByRole('alertdialog');
}


describe('대시보드 편집 화면 — 보기·편집 전환', () => {
  it('열면 이름이 제목으로, 위젯 차트 이름이 카드에 보이고 툴바에 「편집」·「새로고침」·「전체화면」이 있다', async () => {
    renderEditor();

    expect(await screen.findByRole('heading', { name: '테스트 대시보드' })).toBeVisible();
    expect(await screen.findByText('테스트 차트', { exact: true })).toBeVisible();
    const toolbar = screen.getByTestId('dashboard-toolbar');
    expect(within(toolbar).getByRole('button', { name: '편집' })).toBeVisible();
    expect(toolbar.querySelector('button[title="새로고침"]')).not.toBeNull();
    expect(within(toolbar).getByTitle('전체화면')).toBeVisible();
    // 보기 모드에는 위젯 제거 버튼이 없다
    expect(document.querySelector('button[title$="위젯 제거"]')).toBeNull();
  });

  it('「편집」을 누르면 「완료」·「차트 추가」·위젯 제거 버튼이 나타나고, 「완료」를 누르면 보기 모드로 돌아온다', async () => {
    const { user } = renderEditor();
    expect(await screen.findByText('테스트 차트', { exact: true })).toBeVisible();

    await enterDashboardEditMode(user);
    expect(screen.getByRole('button', { name: '완료' })).toBeVisible();
    expect(screen.getByRole('button', { name: '차트 추가' })).toBeVisible();
    expect(document.querySelector('button[title$="위젯 제거"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: '완료' }));
    expect(await screen.findByRole('button', { name: '편집' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '완료' })).toBeNull();
  });

  it('편집 중에는 전체화면 버튼이 없고, 「편집 취소」로 마치면 다시 보인다 (WD-329)', async () => {
    const { user } = renderEditor();
    expect(await screen.findByTitle('전체화면')).toBeVisible();

    await enterDashboardEditMode(user);
    expect(screen.queryByTitle('전체화면')).toBeNull();

    await user.click(screen.getByRole('button', { name: '편집 취소' }));
    expect(await screen.findByTitle('전체화면')).toBeVisible();
  });

  it('왼쪽 위 「←」가 보기·편집 모드 모두 「목록으로 돌아가기」로 읽히고, 편집을 마친 뒤 누르면 목록으로 간다 (WD-401)', async () => {
    const { user, location } = renderEditor();
    const back = await screen.findByRole('button', { name: '목록으로 돌아가기' });
    await enterDashboardEditMode(user);
    expect(screen.getByRole('button', { name: '목록으로 돌아가기' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('button', { name: '편집' });
    await user.click(back);
    expect(await screen.findByText('대시보드 목록 화면')).toBeVisible();
    expect(location()).toBe('/analytics/dashboards');
  });

  it('위젯이 없으면 빈 상태 안내를 보인다', async () => {
    renderEditor({ dashboard: dashboardOf([]) });
    expect(await screen.findByText('위젯이 없습니다.')).toBeVisible();
  });

  it('대시보드를 찾을 수 없으면(404) 화면 안 안내만 보이고 토스트·주소 변화가 없으며 「목록으로」로 목록에 간다 (WD-581)', async () => {
    const { user, location } = renderAnalytics(dashboardEditorRoutes(DashboardEditorPage, { shell: true }), {
      path: '/analytics/dashboards/999',
      handlers: [
        http.get(API + '/analytics/dashboards/999', () => HttpResponse.json({ message: 'Not Found' }, { status: 404 })),
      ],
    });

    expect(await screen.findByRole('heading', { name: '대시보드를 찾을 수 없습니다.' })).toBeVisible();
    await expectNoToast();
    expect(location()).toBe('/analytics/dashboards/999');

    await user.click(screen.getByRole('button', { name: '목록으로' }));
    expect(await screen.findByText('대시보드 목록 화면')).toBeVisible();
    expect(location()).toBe('/analytics/dashboards');
  });

  it('지워진 대시보드(404)에 들어오면 목록 캐시를 무효화한다 — 「목록으로」 뒤 목록이 다시 조회되게 (WD-1604)', async () => {
    const { user, queryClient } = renderAnalytics(dashboardEditorRoutes(DashboardEditorPage, { shell: true }), {
      path: '/analytics/dashboards/999',
      handlers: [
        http.get(API + '/analytics/dashboards/999', () => HttpResponse.json({ message: 'Not Found' }, { status: 404 })),
      ],
    });
    // 셸 라우트의 목록 화면은 자리표시자라 실제 목록 요청을 볼 수 없다. 대신 다른 세션이 지운 행이 남은 옛 목록 캐시를
    // 심어 두고, 404 를 만난 뒤 그 캐시가 무효화(= 목록 화면이 다시 조회)되는지를 본다. 상세 요청이 끝나기 전에 동기로 심는다.
    const listKey = [...DASHBOARD_LIST_KEY, { page: 0, size: 20 }];
    queryClient.setQueryData(listKey, { content: [createDashboard({ id: 999, name: '지워진 대시보드' })], totalElements: 1 });
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(false);

    expect(await screen.findByRole('heading', { name: '대시보드를 찾을 수 없습니다.' })).toBeVisible();
    expect(screen.getByText('주소가 틀렸거나 이미 삭제되었을 수 있습니다. 목록에서 다시 찾아 주세요.')).toBeVisible();
    await waitFor(() => expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true));

    await user.click(screen.getByRole('button', { name: '목록으로' }));
    expect(await screen.findByText('대시보드 목록 화면')).toBeVisible();
  });

  for (const rawId of ['abc', '3x']) {
    it(`양의 정수가 아닌 ID(/analytics/dashboards/${rawId})는 상세 요청 없이 화면 안 안내를 보인다 (WD-581)`, async () => {
      const detail = captureRequests('GET', `/analytics/dashboards/${rawId}`);
      const anyDetail = captureRequests('GET', '/analytics/dashboards/3');
      const { user, location } = renderAnalytics(dashboardEditorRoutes(DashboardEditorPage, { shell: true }), {
        path: `/analytics/dashboards/${rawId}`,
        handlers: [detail.handler, anyDetail.handler],
      });

      expect(await screen.findByRole('heading', { name: '대시보드를 찾을 수 없습니다.' })).toBeVisible();
      expect(location()).toBe(`/analytics/dashboards/${rawId}`);
      await expectNoToast();
      await expectNoRequest(() => [...detail.calls, ...anyDetail.calls]);

      await user.click(screen.getByRole('button', { name: '목록으로' }));
      expect(await screen.findByText('대시보드 목록 화면')).toBeVisible();
    });
  }
});

describe('대시보드 편집 화면 — 위젯 삭제 (#133)', () => {
  it('삭제 확인에서 「삭제」를 누르면 「완료」 없이 곧바로 DELETE 가 나가고 성공 토스트가 뜬다', async () => {
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/1');
    const { user } = renderEditor({ handlers: [del.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);

    const alert = await openRemoveConfirm(user, '테스트 차트');
    expect(within(alert).getByText('위젯 삭제')).toBeVisible();
    await user.click(within(alert).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/dashboards/1/widgets/1');
    expect(await findToast('위젯이 제거되었습니다.')).toBeVisible();
  });

  it('확인 창이 지울 위젯의 이름을 말하고, 취소 뒤 다른 위젯을 열면 그 이름과 id 로 바뀐다', async () => {
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/:widgetId');
    const { user } = renderEditor({ dashboard: dashboardOf([W1, W2]), handlers: [del.handler] });
    await screen.findByText('둘째 차트', { exact: true });
    await enterDashboardEditMode(user);
    const message = (name: string) => `「${name}」 위젯을 삭제하시겠습니까? 삭제 즉시 서버에 반영되며 되돌릴 수 없습니다.`;

    const first = await openRemoveConfirm(user, '테스트 차트');
    expect(first).toHaveAccessibleDescription(message('테스트 차트'));
    await user.click(within(first).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    const second = await openRemoveConfirm(user, '둘째 차트');
    expect(second).toHaveAccessibleDescription(message('둘째 차트'));
    await user.click(within(second).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/dashboards/1/widgets/2');
    await expectNoRequest(del.calls);
    expect(del.calls).toHaveLength(1);
  });

  it('이름이 없는 위젯의 확인 창은 빈 「」 없이 「이 위젯」이라고 부른다 (WD-1994)', async () => {
    const { user } = renderEditor({ dashboard: dashboardOf([createWidget({ id: 1, chartId: 1, chartName: null })]) });
    await enterDashboardEditMode(user);

    await user.click(await screen.findByRole('button', { name: '위젯 제거' }));
    expect(await screen.findByRole('alertdialog')).toHaveAccessibleDescription(
      '이 위젯을 삭제하시겠습니까? 삭제 즉시 서버에 반영되며 되돌릴 수 없습니다.',
    );
  });

  it('삭제 확인에서 「취소」하면 DELETE 가 나가지 않고 위젯이 남는다', async () => {
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/1');
    const { user } = renderEditor({ handlers: [del.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);

    const alert = await openRemoveConfirm(user, '테스트 차트');
    await user.click(within(alert).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await expectNoRequest(del.calls);
    expect(screen.getByText('테스트 차트', { exact: true })).toBeVisible();
  });

  it('삭제한 뒤 「편집 취소」로 마쳐도 삭제는 이미 서버에 나갔고 보기 모드로 돌아온다', async () => {
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/1');
    const { user } = renderEditor({ handlers: [del.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);

    const alert = await openRemoveConfirm(user, '테스트 차트');
    await user.click(within(alert).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));

    await user.click(await screen.findByRole('button', { name: '편집 취소' }));
    expect(await screen.findByRole('button', { name: '편집' })).toBeVisible();
    expect(del.calls).toHaveLength(1);
  });

  it('삭제한 뒤 「완료」를 눌러도 DELETE 를 다시 보내지 않고 편집이 끝난다', async () => {
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/1');
    const { user } = renderEditor({ handlers: [del.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);

    const alert = await openRemoveConfirm(user, '테스트 차트');
    await user.click(within(alert).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));

    await user.click(await screen.findByRole('button', { name: '완료' }));
    expect(await screen.findByRole('button', { name: '편집' })).toBeVisible();
    await expectNoRequest(del.calls);
    expect(del.calls).toHaveLength(1);
  });
});

describe('대시보드 편집 화면 — 실패한 추가·삭제 뒤 서버 상태로 맞추기 (WD-367)', () => {
  /** 대시보드 GET 을 세는 핸들러 — 다시 읽었는지 판정하려고 시험 핸들러가 helper 보다 앞에 선다 */
  function countingDashboard(widgets: () => DashboardWidget[]) {
    const counter = { gets: 0 };
    const handler = http.get(API + '/analytics/dashboards/1', () => {
      counter.gets += 1;
      return HttpResponse.json(dashboardOf(widgets()));
    });
    return { counter, handler };
  }

  it('다른 곳에서 이미 지운 위젯을 삭제하면(404) 화면에서도 빠지고 「이미 삭제됨」으로 안내하며, 이어서 「완료」하면 저장 요청 없이 끝난다', async () => {
    let deletedElsewhere = false;
    const dash = countingDashboard(() => (deletedElsewhere ? [W1] : [W1, W2]));
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/2', () => {
      deletedElsewhere = true;
      return HttpResponse.json(apiErrorBody(404, '위젯을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'), { status: 404 });
    });
    const put1 = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const { user } = renderEditor({ handlers: [dash.handler, del.handler, put1.handler] });
    await screen.findByText('둘째 차트', { exact: true });
    await enterDashboardEditMode(user);
    const getsBefore = dash.counter.gets;

    const alert = await openRemoveConfirm(user, '둘째 차트');
    await user.click(within(alert).getByRole('button', { name: '삭제' }));

    expect(await findToast('다른 곳에서 이미 삭제된 위젯이라 화면에서도 뺐습니다.')).toBeVisible();
    await waitFor(() => expect(screen.queryByText('둘째 차트', { exact: true })).toBeNull());
    expect(screen.getByText('테스트 차트', { exact: true })).toBeVisible();
    expect(screen.queryByText('위젯 제거에 실패했습니다.')).toBeNull();
    // 서버 목록을 다시 읽었고, 삭제는 한 번만 보냈다(되풀이할 버튼이 남지 않는다)
    expect(dash.counter.gets).toBeGreaterThan(getsBefore);
    expect(del.calls).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '완료' }));
    expect(await screen.findByRole('button', { name: '편집' })).toBeVisible();
    await expectNoRequest(put1.calls);
  });

  it('서버에 위젯이 그대로 있는 삭제 실패(500)는 실패 사유를 보이고 위젯을 남긴다', async () => {
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/2', () =>
      HttpResponse.json(apiErrorBody(500, '서버 오류가 발생했습니다.'), { status: 500 }),
    );
    const { user } = renderEditor({ dashboard: dashboardOf([W1, W2]), handlers: [del.handler] });
    await screen.findByText('둘째 차트', { exact: true });
    await enterDashboardEditMode(user);

    const alert = await openRemoveConfirm(user, '둘째 차트');
    await user.click(within(alert).getByRole('button', { name: '삭제' }));

    expect(await findToast('서버 오류가 발생했습니다.')).toBeVisible();
    expect(screen.queryByText('다른 곳에서 이미 삭제된 위젯이라 화면에서도 뺐습니다.')).toBeNull();
    expect(screen.getByText('둘째 차트', { exact: true })).toBeVisible();
  });

  it('다른 탭에서 먼저 추가한 차트를 추가하면(409) 사유를 보이고 그 위젯이 이 탭에도 나타난다', async () => {
    let addedElsewhere = false;
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () => {
      addedElsewhere = true;
      return HttpResponse.json(apiErrorBody(409, '이미 대시보드에 추가된 차트입니다'), { status: 409 });
    });
    const { user } = renderEditor({
      dashboard: () => dashboardOf(addedElsewhere ? [W1, W2, W3] : [W1, W2]),
      charts: [createChartListItem({ id: 3, name: '셋째 차트', chartType: 'BAR' })],
      handlers: [post.handler],
    });
    await screen.findByText('둘째 차트', { exact: true });
    await enterDashboardEditMode(user);
    await user.click(screen.getByRole('button', { name: '차트 추가' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: /셋째 차트/ }));
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(await findToast('이미 대시보드에 추가된 차트입니다')).toBeVisible();
    expect(post.calls[0].body).toMatchObject({ chartId: 3 });
    // 서버 목록을 다시 읽어 다른 탭이 추가한 위젯이 나타난다
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('셋째 차트', { exact: true })).toBeVisible();
    expect(screen.getByText('테스트 차트', { exact: true })).toBeVisible();
  });

  it('다른 곳에서 지운 차트를 추가하면(404) 사유를 보이고 차트 고르기 목록을 다시 읽어 그 차트를 뺀다', async () => {
    let chartDeleted = false;
    let listGets = 0;
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () => {
      chartDeleted = true;
      return HttpResponse.json(apiErrorBody(404, '차트를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'), { status: 404 });
    });
    const { user } = renderEditor({
      dashboard: dashboardOf([W1, W2]),
      charts: () => {
        listGets += 1;
        const items = [createChartListItem({ id: 5, name: '다섯째 차트', chartType: 'BAR' })];
        if (!chartDeleted) items.unshift(createChartListItem({ id: 4, name: '넷째 차트', chartType: 'BAR' }));
        return items;
      },
      handlers: [post.handler],
    });
    await screen.findByText('둘째 차트', { exact: true });
    await enterDashboardEditMode(user);
    await user.click(screen.getByRole('button', { name: '차트 추가' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: /넷째 차트/ }));
    const listGetsBefore = listGets;
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(await findToast('차트를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeVisible();
    // 목록을 다시 읽어 지워진 차트가 빠지고 다른 차트는 남는다
    await waitFor(() => expect(listGets).toBeGreaterThan(listGetsBefore));
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: /넷째 차트/ })).toBeNull());
    expect(within(dialog).getByRole('button', { name: /다섯째 차트/ })).toBeVisible();
    // 대시보드 위젯은 그대로다
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(widgetCount()).toBe(2);
  });
});

describe('대시보드 편집 화면 — 「완료」 배치 저장 (WD-330·WD-367·WD-323, 격자 정렬로 만든 바뀐 배치)', () => {
  /** 서버 좌표(y=5)와 달라진 배치로 편집을 시작한다 — 머리말 참고 */
  async function startDirtyEdit(extra: Parameters<typeof renderEditor>[0] = {}) {
    const rendered = renderEditor({ dashboard: dashboardOf([LOOSE]), ...extra });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(rendered.user);
    return rendered;
  }

  it('배치를 바꾸지 않고 「완료」하면 저장 요청 없이 편집 모드를 닫는다', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const { user } = renderEditor({ handlers: [put.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);
    await waitFor(() => expect(document.querySelector('.react-resizable-handle-se')).not.toBeNull());

    await user.click(screen.getByRole('button', { name: '완료' }));
    expect(await screen.findByRole('button', { name: '편집' })).toBeVisible();
    await expectNoRequest(put.calls);
  });

  it('바뀐 배치로 「완료」하면 위젯 PUT 에 바뀐 좌표가 실리고 편집이 끝난다', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const { user } = await startDirtyEdit({ handlers: [put.handler] });

    await user.click(screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ positionX: 0, positionY: 0, width: 6, height: 4 });
    expect(await screen.findByRole('button', { name: '편집' })).toBeVisible();
  });

  it('저장이 403 으로 실패하면 사유를 알리고 편집 모드를 그대로 둔다 (WD-330)', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1', () =>
      HttpResponse.json({ status: 403, message: '이 작업을 수행할 권한이 없습니다.' }, { status: 403 }),
    );
    const { user } = await startDirtyEdit({ handlers: [put.handler] });

    await user.click(screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(await findToast('배치를 저장하지 못했습니다 — 이 작업을 수행할 권한이 없습니다.')).toBeVisible();
    // 편집 모드가 유지돼 다시 「완료」를 누르거나 「편집 취소」로 되돌릴 수 있다
    expect(screen.getByRole('button', { name: '완료' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: '편집 취소' })).toBeVisible();
  });

  it('본문 없는 500 이면 「잠시 후 다시 시도」로 안내하고, 다시 「완료」해 성공하면 편집 모드가 닫힌다 (WD-330)', async () => {
    let calls = 0;
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1', () => {
      calls += 1;
      return calls === 1 ? new HttpResponse(null, { status: 500 }) : {};
    });
    const { user } = await startDirtyEdit({ handlers: [put.handler] });

    await user.click(screen.getByRole('button', { name: '완료' }));
    expect(await findToast('배치를 저장하지 못했습니다 — 잠시 후 다시 시도해 주세요.')).toBeVisible();
    expect(screen.getByRole('button', { name: '완료' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: '완료' }));
    expect(await screen.findByRole('button', { name: '편집' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '완료' })).toBeNull();
    expect(put.calls).toHaveLength(2);
  });

  it('「완료」 저장 중 다른 곳에서 지운 위젯이 있으면(404) 사유를 보이고 그 위젯을 빼, 다시 「완료」하면 편집이 끝난다 (WD-367)', async () => {
    let deletedElsewhere = false;
    const put2 = captureRequests('PUT', '/analytics/dashboards/1/widgets/2', () => {
      deletedElsewhere = true;
      return HttpResponse.json(apiErrorBody(404, '위젯을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'), { status: 404 });
    });
    const second = createWidget({ id: 2, chartId: 2, chartName: '둘째 차트', positionX: 6, positionY: 5 });
    const { user } = renderEditor({
      dashboard: () => dashboardOf(deletedElsewhere ? [W1] : [W1, second]),
      handlers: [put2.handler],
    });
    await screen.findByText('둘째 차트', { exact: true });
    await enterDashboardEditMode(user);

    await user.click(screen.getByRole('button', { name: '완료' }));
    expect(await findToast(/배치를 저장하지 못했습니다 — 위젯을 찾을 수 없습니다/)).toBeVisible();
    // 서버 목록으로 맞춰 지워진 위젯이 빠지고, 편집은 이어진다
    await waitFor(() => expect(screen.queryByText('둘째 차트', { exact: true })).toBeNull());
    // 저장이 실패해도 초점은 누른 「완료」에 남는다 (WD-1978)
    expect(screen.getByRole('button', { name: '완료' })).toHaveFocus();

    // 다시 「완료」하면 지워진 위젯은 보내지 않고 편집이 끝난다
    await user.click(screen.getByRole('button', { name: '완료' }));
    expect(await screen.findByRole('button', { name: '편집' })).toBeVisible();
    expect(put2.calls).toHaveLength(1);
  });

  it('바뀐 배치로 앱 안 링크(사이드바)를 누르면 이탈 확인이 뜨고, 「취소」하면 편집 상태로 머물러 「완료」로 저장할 수 있다 (WD-323)', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const { user, location } = await startDirtyEdit({ handlers: [put.handler] });

    await user.click(screen.getByRole('link', { name: '사이드바 차트' }));
    const alert = await screen.findByRole('alertdialog');
    expect(within(alert).getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeVisible();

    await user.click(within(alert).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(location()).toBe(DETAIL);
    await user.click(screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ positionY: 0 });
  });

  it('이탈 확인에서 「이탈」을 누르면 저장 없이 이동한다 (WD-323)', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const { user, location } = await startDirtyEdit({ handlers: [put.handler] });

    await user.click(screen.getByRole('link', { name: '사이드바 차트' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));

    expect(await screen.findByText('차트 목록 화면')).toBeVisible();
    expect(location()).toBe('/analytics/charts');
    await expectNoRequest(put.calls);
  });

  it('화면 안 「←」도 바뀐 배치가 있으면 확인 창을 거치고 주소는 그대로다 (WD-323)', async () => {
    const { user, location } = await startDirtyEdit();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(location()).toBe(DETAIL);
  });

  it('편집 모드여도 배치를 바꾸지 않았으면 확인 없이 이동한다 (WD-323)', async () => {
    const { user, location } = renderEditor();
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);
    await waitFor(() => expect(document.querySelector('.react-resizable-handle-se')).not.toBeNull());

    await user.click(screen.getByRole('link', { name: '사이드바 차트' }));
    expect(await screen.findByText('차트 목록 화면')).toBeVisible();
    expect(location()).toBe('/analytics/charts');
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(차트 목록 자리표시)을 위에서 먼저 기다렸으니 부재는 바로 본다 (WD-1663)
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('바꾼 뒤 「완료」로 저장했으면 편집이 끝났으니 이동에 확인이 없다 (WD-323)', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const { user, location } = await startDirtyEdit({ handlers: [put.handler] });

    await user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('button', { name: '편집' });
    navigateInApp('/analytics/charts');
    expect(await screen.findByText('차트 목록 화면')).toBeVisible();
    expect(location()).toBe('/analytics/charts');
    // 새 화면(차트 목록 자리표시)을 위에서 먼저 기다렸으니 부재는 바로 본다 (WD-1663)
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('대시보드 편집 화면 — 위젯 새로고침 실패 (#566)', () => {
  let restoreSize: (() => void) | undefined;
  afterEach(() => {
    restoreSize?.();
    restoreSize = undefined;
  });

  it('위젯 새로고침이 500 이면 사유 토스트와 위젯의 「새로고침 실패」 배지로 알리고 이전 데이터는 그대로 둔다', async () => {
    restoreSize = mockChartSize(800, 400);
    let failing = false;
    const forced = http.get(API + '/analytics/charts/:id/data', () =>
      failing ? HttpResponse.json({ message: 'forced failure' }, { status: 500 }) : undefined,
    );
    const { user } = renderEditor({ handlers: [forced] });
    expect(await screen.findByText('테스트 차트', { exact: true })).toBeVisible();
    // 실패 전 정상 상태를 먼저 단언 — 첫 로드부터 실패해 배지가 떠 있으면 이 시험이 공허해진다(#778)
    await waitFor(() => expect(within(widgetItem('테스트 차트')).getAllByText('항목 A').length).toBeGreaterThan(0));
    expect(screen.queryByText('새로고침 실패')).toBeNull();

    failing = true;
    // 위젯 카드의 개별 「새로고침」(툴바 것과 title 이 같아 마지막 것)
    const refreshButtons = document.querySelectorAll<HTMLButtonElement>('button[title="새로고침"]');
    await user.click(refreshButtons[refreshButtons.length - 1]);

    expect(await findToast('forced failure')).toBeVisible();
    expect(await screen.findByText('새로고침 실패')).toBeVisible();
    // 이전 데이터(placeholderData)는 여전히 표시된다
    expect(screen.getByText('테스트 차트', { exact: true })).toBeVisible();
    expect(within(widgetItem('테스트 차트')).getAllByText('항목 A').length).toBeGreaterThan(0);
  });
});

/** 4행 위젯 칸의 높이 — 4×80 + 3×8. 배치에 없는 위젯은 react-grid-layout 기본 1×1(80px)이 된다 */
const SAVED_HEIGHT = '344px';
/** 다른 곳에서 자리·크기를 바꾼 W1 — 오른쪽 절반, 6행 */
const MOVED = { ...W1, positionX: 6, height: 6 };

/** happy-dom 은 폭이 0 이라 보기 모드가 쌓기 보기가 된다 — 격자(.react-grid-item)를 보려면 넓은 폭을 알려야 한다 */
function useWideGrid() {
  let restoreSize = () => {};
  beforeEach(() => {
    restoreSize = mockOffsetSize(968, 600);
  });
  afterEach(() => restoreSize());
}

/** 시험 중에 서버 상태(current)를 바꿀 수 있게 그린다 — respond 를 주면 상세 GET 응답(지연·실패)을 직접 만든다 */
function renderServer(
  widgets: DashboardWidget[],
  opts: {
    respond?: (current: Dashboard) => Response | Promise<Response>;
    handlers?: Parameters<typeof renderAnalytics>[1]['handlers'];
  } = {},
) {
  const server = { current: dashboardOf(widgets) };
  const respond = opts.respond ?? ((d: Dashboard) => HttpResponse.json(d));
  const detail = http.get(API + '/analytics/dashboards/1', () => respond(server.current));
  const rendered = renderEditor({ dashboard: () => server.current, handlers: [detail, ...(opts.handlers ?? [])] });
  return { ...rendered, server };
}

const toolbarRefresh = () =>
  screen.getByTestId('dashboard-toolbar').querySelector<HTMLButtonElement>('button[title="새로고침"]')!;
/** 위젯 칸의 자리(translate) */
const position = (name: string) => widgetItem(name).style.transform;
/** 이동 손잡이에서 오른쪽 화살표 — 한 칸 옮겨 「바꾼 배치」를 만든다 */
async function moveRight(user: ReturnType<typeof renderEditor>['user'], name: string) {
  screen.getByRole('button', { name: `「${name}」 위젯 이동·크기 조절` }).focus();
  const before = position(name);
  await user.keyboard('{ArrowRight}');
  await waitFor(() => expect(position(name)).not.toBe(before));
}
/** 편집 중 재조회 — 이름을 함께 바꿔 새 응답이 화면에 반영됐는지 확인한다(위젯 목록은 편집 중 그려지지 않는다) */
async function refetchWhileEditing(
  { server, queryClient }: ReturnType<typeof renderServer>,
  widgets: DashboardWidget[],
) {
  server.current = dashboardOf(widgets, { name: '바뀐 대시보드' });
  await queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards', 1] });
  await screen.findByRole('heading', { name: '바뀐 대시보드' });
}

/** 이동 손잡이에서 위 화살표 — 바로 위 위젯과 자리를 바꾼다 */
async function moveUp(user: ReturnType<typeof renderEditor>['user'], name: string) {
  screen.getByRole('button', { name: `「${name}」 위젯 이동·크기 조절` }).focus();
  const before = position(name);
  await user.keyboard('{ArrowUp}');
  await waitFor(() => expect(position(name)).not.toBe(before));
}

describe('대시보드 편집 화면 — 서버 위젯 목록이 바뀌면 배치를 맞춘다 (WD-1956)', () => {
  useWideGrid();

  it('빈 대시보드로 먼저 그려진 뒤 재조회로 위젯이 들어오면 저장된 크기로 보인다', async () => {
    const { user, server } = renderServer([]);
    expect(await screen.findByText('위젯이 없습니다.')).toBeVisible();

    server.current = dashboardOf([W1]);
    await user.click(toolbarRefresh());

    await screen.findByText('테스트 차트', { exact: true });
    expect(widgetItem('테스트 차트').style.height).toBe(SAVED_HEIGHT);
  });

  it('보기 모드에서 새로고침하면 다른 곳에서 바꾼 자리·크기를 따른다', async () => {
    const { user, server } = renderServer([W1]);
    await screen.findByText('테스트 차트', { exact: true });
    const before = position('테스트 차트');

    server.current = dashboardOf([MOVED]);
    await user.click(toolbarRefresh());

    // 6행 = 6×80 + 5×8
    await waitFor(() => expect(widgetItem('테스트 차트').style.height).toBe('520px'));
    expect(position('테스트 차트')).not.toBe(before);
  });

  it('「완료」 저장 뒤 재조회가 끝나기 전에도 바꾼 배치에 머문다', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    let gate: ReturnType<typeof createGate> | null = null;
    let held = 0;
    const rendered = renderServer([W1], {
      handlers: [put.handler],
      respond: async (d) => {
        if (!gate) return HttpResponse.json(d);
        held += 1;
        await gate.promise;
        return HttpResponse.json(server.current);
      },
    });
    const { user, server } = rendered;
    await screen.findByText('테스트 차트', { exact: true });
    const original = position('테스트 차트');
    await enterDashboardEditMode(user);
    await moveRight(user, '테스트 차트');
    const saved = position('테스트 차트');
    // 편집 중 목록이 한 번 바뀌어야(다른 사람의 추가) 「완료」 때 옛 좌표로 다시 맞추는 결함이 드러난다
    await refetchWhileEditing(rendered, [W1, W3]);

    gate = createGate();
    await user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('button', { name: '편집' });
    await waitFor(() => expect(held).toBeGreaterThan(0));
    expect(put.calls[0].body).toMatchObject({ positionX: 1 });
    expect(position('테스트 차트')).toBe(saved);
    // 곧바로 다시 편집해도 저장 전 자리에서 시작하지 않는다
    await enterDashboardEditMode(user);
    expect(position('테스트 차트')).toBe(saved);
    await user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('button', { name: '편집' });
    expect(put.calls).toHaveLength(1);

    // 응답이 오면 서버의 새 값을 따른다
    server.current = dashboardOf([{ ...W1, positionX: 2 }, W3]);
    gate.release();
    await waitFor(() => expect(position('테스트 차트')).not.toBe(saved));
    expect(position('테스트 차트')).not.toBe(original);
  });

  it('위젯 여럿을 저장하는 도중 끝난 재조회가 가져온 다른 위젯의 새 크기도 「완료」 뒤 보인다', async () => {
    // 둘째 위젯은 옮기는 두 위젯 아래에 둬 서로 밀지 않게 한다
    const below = { ...W2, positionX: 0, positionY: 8 };
    const put1 = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const gate = createGate();
    const put3 = captureRequests('PUT', '/analytics/dashboards/1/widgets/3', async () => {
      await gate.promise;
      return {};
    });
    let gets = 0;
    const { user, server } = renderServer([W1, W3, below], {
      handlers: [put1.handler, put3.handler],
      respond: (d) => {
        gets += 1;
        return HttpResponse.json(d);
      },
    });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);
    await moveRight(user, '테스트 차트');
    await moveRight(user, '셋째 차트');

    // 첫 저장 뒤 재조회가 두 저장과 다른 곳의 크기 변경을 모두 담아 온다 — 그 뒤 재조회는 내용이 같아 목록 참조가 바뀌지 않는다
    server.current = dashboardOf(
      [{ ...W1, positionX: 1 }, { ...W3, positionX: 1 }, { ...below, height: 6 }],
      { name: '바뀐 대시보드' },
    );
    await user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('heading', { name: '바뀐 대시보드' });
    const before = gets;
    gate.release();
    await screen.findByRole('button', { name: '편집' });
    await waitFor(() => expect(gets).toBeGreaterThan(before));

    // 6행 = 6×80 + 5×8
    expect(widgetItem('둘째 차트').style.height).toBe('520px');
  });

  it('편집 중 재조회가 와도 바꾸던 배치를 덮지 않는다', async () => {
    const rendered = renderServer([W1]);
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(rendered.user);
    await moveRight(rendered.user, '테스트 차트');
    const editing = position('테스트 차트');

    await refetchWhileEditing(rendered, [MOVED]);

    expect(position('테스트 차트')).toBe(editing);
    expect(widgetItem('테스트 차트').style.height).toBe(SAVED_HEIGHT);
  });

  it('편집 중 다른 곳에서 옮긴 위젯은 건드리지 않았으면 「완료」가 되돌려 저장하지 않는다', async () => {
    const put1 = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const put3 = captureRequests('PUT', '/analytics/dashboards/1/widgets/3');
    const rendered = renderServer([W1, W3], { handlers: [put1.handler, put3.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(rendered.user);
    await moveRight(rendered.user, '셋째 차트');
    await refetchWhileEditing(rendered, [{ ...W1, height: 6 }, W3]);

    await rendered.user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('button', { name: '편집' });
    // 내가 옮긴 셋째 위젯만 보내고, 다른 곳에서 키운 첫 위젯은 그 크기로 보인다
    expect(put3.calls.map((c) => c.body)).toMatchObject([{ positionX: 1 }]);
    expect(put1.calls).toHaveLength(0);
    await waitFor(() => expect(widgetItem('테스트 차트').style.height).toBe('520px'));
  });

  it('편집 중 서버와 다시 맞출 때 건드리지 않은 위젯은 새 자리를 따르고, 바꾼 위젯만 「완료」가 보낸다', async () => {
    const put1 = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    const put3 = captureRequests('PUT', '/analytics/dashboards/1/widgets/3');
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/2', () =>
      HttpResponse.json(apiErrorBody(404, '위젯을 찾을 수 없습니다.'), { status: 404 }),
    );
    const { user, server } = renderServer([W1, W2, W3], { handlers: [put1.handler, put3.handler, del.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);
    await moveRight(user, '셋째 차트');

    // 다른 곳에서 둘째를 지우고 첫째를 키웠다 — 둘째 삭제가 404 라 서버와 다시 맞춘다
    server.current = dashboardOf([{ ...W1, height: 6 }, W3]);
    const alert = await openRemoveConfirm(user, '둘째 차트');
    await user.click(within(alert).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(widgetItem('테스트 차트').style.height).toBe('520px'));

    await user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('button', { name: '편집' });
    expect(put1.calls).toHaveLength(0);
    expect(put3.calls.map((c) => c.body)).toMatchObject([{ positionX: 1 }]);
  });

  it('일부 저장이 실패하면 다시 「완료」할 때 실패한 위젯만 보낸다', async () => {
    const put1 = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    let failing = true;
    const put3 = captureRequests('PUT', '/analytics/dashboards/1/widgets/3', () =>
      failing ? HttpResponse.json(apiErrorBody(500, '저장 실패'), { status: 500 }) : {},
    );
    const { user } = renderServer([W1, W3], { handlers: [put1.handler, put3.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);
    await moveRight(user, '테스트 차트');
    await moveRight(user, '셋째 차트');
    await user.click(screen.getByRole('button', { name: '완료' }));
    await findToast(/위젯 2개 중 1개의 배치를 저장하지 못했습니다/);

    failing = false;
    await user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('button', { name: '편집' });
    expect(put1.calls).toHaveLength(1);
    expect(put3.calls).toHaveLength(2);
  });

  it('일부 저장이 실패한 사이 다른 곳에서 바꾼 자리를, 먼저 저장된 내 옛 자리로 덮어 보이지 않는다', async () => {
    let failThird = () => {};
    const thirdFailed = new Promise<void>((resolve) => { failThird = resolve; });
    const handlers = [
      http.put(API + '/analytics/dashboards/1/widgets/1', () => {
        // 내 저장이 끝난 직후 다른 곳에서 첫째를 키웠다 — 재조회가 그 값을 받는다
        server.current = dashboardOf([{ ...W1, height: 6 }, W3]);
        return HttpResponse.json({});
      }),
      http.put(API + '/analytics/dashboards/1/widgets/3', async () => {
        await thirdFailed;
        return HttpResponse.json(apiErrorBody(500, '저장 실패'), { status: 500 });
      }),
    ];
    const { user, server, queryClient } = renderServer([W1, W3], { handlers });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);
    await moveRight(user, '테스트 차트');
    await moveRight(user, '셋째 차트');
    await user.click(screen.getByRole('button', { name: '완료' }));
    const cachedHeight = () => queryClient.getQueryData<Dashboard>(dashboardDetailKey(1))?.widgets[0].height;
    await waitFor(() => expect(cachedHeight()).toBe(6));

    failThird();
    await findToast(/위젯 2개 중 1개의 배치를 저장하지 못했습니다/);
    expect(cachedHeight()).toBe(6);
  });

  it('바꾼 것 없이 「완료」하면 재조회에 실패해 있던 상세를 방금 받은 것처럼 바꾸지 않는다', async () => {
    let failing = false;
    const { user, queryClient } = renderServer([W1], {
      respond: (d) => (failing ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(d)),
    });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);
    failing = true;
    const key = dashboardDetailKey(1);
    await queryClient.invalidateQueries({ queryKey: key });
    await waitFor(() => expect(queryClient.getQueryState(key)?.status).toBe('error'));
    const before = queryClient.getQueryState(key)?.dataUpdatedAt;

    await user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByRole('button', { name: '편집' });
    expect(queryClient.getQueryState(key)).toMatchObject({ status: 'error', dataUpdatedAt: before });
  });

  it('편집 중 다른 대시보드로 바로 가면 편집을 끝내고 그 대시보드의 위젯을 보인다', async () => {
    const other = http.get(API + '/analytics/dashboards/2', () =>
      HttpResponse.json(dashboardOf([W2], { id: 2, name: '둘째 대시보드' })),
    );
    const { user } = renderServer([W1], { handlers: [other] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(user);

    navigateInApp('/analytics/dashboards/2');

    await screen.findByText('둘째 차트', { exact: true });
    expect(screen.getByRole('heading', { name: '둘째 대시보드' })).toBeVisible();
    expect(screen.queryByText('테스트 차트', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '완료' })).not.toBeInTheDocument();
    expect(widgetItem('둘째 차트').style.height).toBe(SAVED_HEIGHT);
  });

  it('편집 중 다른 사람이 추가한 위젯은 바꾼 것 없이 「완료」한 뒤 저장된 크기로 보인다', async () => {
    const rendered = renderServer([W1]);
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(rendered.user);
    await refetchWhileEditing(rendered, [W1, W2]);

    await rendered.user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByText('둘째 차트', { exact: true });
    expect(widgetItem('둘째 차트').style.height).toBe(SAVED_HEIGHT);
  });

  it('편집 중 다른 사람이 추가한 위젯은 배치를 저장한 뒤 재조회가 실패해도 저장된 크기로 보인다', async () => {
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1');
    let failing = false;
    const rendered = renderServer([W1], {
      handlers: [put.handler],
      respond: (d) => (failing ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(d)),
    });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(rendered.user);
    await moveRight(rendered.user, '테스트 차트');
    await refetchWhileEditing(rendered, [W1, W2]);

    failing = true;
    await rendered.user.click(screen.getByRole('button', { name: '완료' }));
    await screen.findByText('둘째 차트', { exact: true });
    expect(put.calls).toHaveLength(1);
    expect(widgetItem('둘째 차트').style.height).toBe(SAVED_HEIGHT);
  });
});

/** happy-dom 에는 offsetParent 가 없어 react-grid-layout 이 끌기를 시작하지 못한다 — 부모를 알려 주고, 되돌리는 함수를 준다 */
function mockOffsetParent() {
  const proto = HTMLElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, 'offsetParent');
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement;
    },
  });
  return () => {
    if (original) Object.defineProperty(proto, 'offsetParent', original);
    else Reflect.deleteProperty(proto, 'offsetParent');
  };
}

/** 위젯을 손잡이로 잡아 오른쪽으로 한 칸 끈다(놓지 않는다) */
function startDrag(name: string) {
  fireEvent.mouseDown(widgetItem(name).querySelector('.drag-handle')!, { button: 0, clientX: 0, clientY: 0 });
  fireEvent.mouseMove(document, { clientX: 40, clientY: 0 });
  fireEvent.mouseMove(document, { clientX: 80, clientY: 0 });
  expect(document.querySelector('.react-draggable-dragging')).not.toBeNull();
}

/** 위젯의 오른쪽 아래 손잡이를 잡아 한 칸 넓힌다(놓지 않는다) */
function startResize(name: string) {
  fireEvent.mouseDown(widgetItem(name).querySelector('.react-resizable-handle')!, { button: 0, clientX: 0, clientY: 0 });
  fireEvent.mouseMove(document, { clientX: 40, clientY: 0 });
  fireEvent.mouseMove(document, { clientX: 80, clientY: 0 });
  expect(widgetItem(name)).toHaveClass('resizing');
}

describe('대시보드 편집 화면 — 다른 곳에서 바꾼 배치 (WD-2001)', () => {
  useWideGrid();

  const TITLE = '다른 곳에서 먼저 변경되었습니다';
  const PUT1 = '/analytics/dashboards/1/widgets/1';
  const PUT3 = '/analytics/dashboards/1/widgets/3';
  const conflict = () =>
    HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }, { status: 409 });
  /** 첫 요청만 충돌, 그 뒤는 성공 */
  function conflictOnce(path: string) {
    let calls = 0;
    return captureRequests('PUT', path, () => ((calls += 1) === 1 ? conflict() : {}));
  }
  const done = () => screen.getByRole('button', { name: '완료' });
  const noDialog = () => expect(screen.queryByRole('alertdialog')).toBeNull();

  /** 화면을 열고 편집에 들어선다 */
  async function startEdit(widgets: DashboardWidget[], handlers: Parameters<typeof renderServer>[1] = {}) {
    const rendered = renderServer(widgets, handlers);
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(rendered.user);
    return rendered;
  }

  it('손대지 않은 위젯은 다른 곳에서 바뀌었어도 「완료」 때 보내지 않는다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    const put3 = captureRequests('PUT', PUT3);
    const rendered = await startEdit([W1, W3], { handlers: [put1.handler, put3.handler] });
    await refetchWhileEditing(rendered, [W1, { ...W3, positionX: 6, width: 4 }]);
    await moveRight(rendered.user, '테스트 차트');

    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    expect(put1.calls).toHaveLength(1);
    await expectNoRequest(put3.calls);
  });

  it('아무것도 옮기지 않았으면 다른 곳에서 바뀐 뒤에도 저장 요청 없이 끝난다', async () => {
    const put = captureRequests('PUT', PUT1);
    const rendered = await startEdit([W1], { handlers: [put.handler] });
    await refetchWhileEditing(rendered, [MOVED]);

    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    await expectNoRequest(put.calls);
  });

  it('아무것도 옮기지 않았으면 다른 곳에서 바뀐 뒤에도 이탈 확인 없이 이동한다', async () => {
    const rendered = await startEdit([W1]);
    await refetchWhileEditing(rendered, [MOVED]);

    await rendered.user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(rendered.location()).toBe('/analytics/dashboards'));
    noDialog();
  });

  it('바뀐 위젯은 편집을 시작한 때의 배치를 expected 로 함께 보낸다', async () => {
    const put = captureRequests('PUT', PUT1);
    const rendered = await startEdit([W1], { handlers: [put.handler] });
    await moveRight(rendered.user, '테스트 차트');

    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    expect(put.calls[0].body).toEqual({
      positionX: 1,
      positionY: 0,
      width: 6,
      height: 4,
      expected: { positionX: 0, positionY: 0, width: 6, height: 4 },
    });
  });

  it('같은 위젯을 다른 곳에서도 바꿨으면 충돌 창이 뜨고 편집과 내 배치가 남는다', async () => {
    const put = captureRequests('PUT', PUT1, conflict);
    const rendered = await startEdit([W1], { handlers: [put.handler] });
    await moveRight(rendered.user, '테스트 차트');
    const mine = position('테스트 차트');

    await rendered.user.click(done());
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: TITLE })).toBeVisible();
    expect(dialog).toHaveTextContent('위젯 배치는');
    await expectNoToast();

    await rendered.user.click(within(dialog).getByRole('button', { name: '계속 편집' }));
    await waitFor(noDialog);
    expect(position('테스트 차트')).toBe(mine);
    await waitFor(() => expect(done()).toHaveFocus());
  });

  it('「내 변경으로 덮어쓰기」는 expected 없이 다시 보내고 편집을 끝낸다', async () => {
    const put = conflictOnce(PUT1);
    const rendered = await startEdit([W1], { handlers: [put.handler] });
    await moveRight(rendered.user, '테스트 차트');
    await rendered.user.click(done());

    await rendered.user.click(await screen.findByRole('button', { name: '내 변경으로 덮어쓰기' }));
    const edit = await screen.findByRole('button', { name: '편집' });
    await waitFor(noDialog);
    expect(put.calls).toHaveLength(2);
    expect(put.calls[1].body).toEqual({ positionX: 1, positionY: 0, width: 6, height: 4 });
    await waitFor(() => expect(edit).toHaveFocus());
  });

  it('「다시 불러오기」는 최신 배치를 보이고 편집을 이어 가며, 이어서 「완료」하면 저장 요청이 없다', async () => {
    const put = captureRequests('PUT', PUT1, conflict);
    const rendered = await startEdit([W1], { handlers: [put.handler] });
    await moveRight(rendered.user, '테스트 차트');
    rendered.server.current = dashboardOf([MOVED]);
    await rendered.user.click(done());

    await rendered.user.click(await screen.findByRole('button', { name: '다시 불러오기' }));
    await waitFor(noDialog);
    // 6행 = 6×80 + 5×8
    await waitFor(() => expect(widgetItem('테스트 차트').style.height).toBe('520px'));
    await waitFor(() => expect(done()).toHaveFocus());

    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    expect(put.calls).toHaveLength(1);
  });

  it('일부만 충돌하면 성공한 위젯은 다시 보내지 않는다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    const put3 = conflictOnce(PUT3);
    const rendered = await startEdit([W1, W3], { handlers: [put1.handler, put3.handler] });
    await moveRight(rendered.user, '테스트 차트');
    await moveRight(rendered.user, '셋째 차트');
    await rendered.user.click(done());

    await rendered.user.click(await screen.findByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await screen.findByRole('button', { name: '편집' });
    expect(put1.calls).toHaveLength(1);
    expect(put3.calls).toHaveLength(2);
    expect(put3.calls[1].body).not.toHaveProperty('expected');
  });

  it('위아래를 바꾼 뒤 밀려난 쪽만 충돌해도 덮어쓰기는 그 위젯을 expected 없이 보낸다', async () => {
    // 저장에 성공한 위젯의 기준만 올리면 기준끼리 겹쳐, 정렬한 기준이 충돌 위젯의 화면 자리와 같아진다 — 「정렬만 됨」으로 다시 보면 안 된다
    const below = { ...W2, positionX: 0, positionY: 8 };
    const put2 = captureRequests('PUT', '/analytics/dashboards/1/widgets/2');
    const put3 = conflictOnce(PUT3);
    const rendered = await startEdit([W1, below, W3], { handlers: [put2.handler, put3.handler] });
    await moveUp(rendered.user, '둘째 차트');
    await rendered.user.click(done());

    await rendered.user.click(await screen.findByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await screen.findByRole('button', { name: '편집' });
    expect(put2.calls).toHaveLength(1);
    expect(put3.calls).toHaveLength(2);
    expect(put3.calls[1].body).not.toHaveProperty('expected');
  });

  it('충돌과 다른 실패가 섞이면 실패 사유 토스트와 충돌 창이 함께 보인다', async () => {
    const put1 = captureRequests('PUT', PUT1, () => new HttpResponse(null, { status: 500 }));
    const put3 = captureRequests('PUT', PUT3, conflict);
    const rendered = await startEdit([W1, W3], { handlers: [put1.handler, put3.handler] });
    await moveRight(rendered.user, '테스트 차트');
    await moveRight(rendered.user, '셋째 차트');

    await rendered.user.click(done());
    expect(
      await findToast('위젯 2개 중 1개의 배치를 저장하지 못했습니다 — 잠시 후 다시 시도해 주세요.'),
    ).toBeInTheDocument();
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(TITLE);
  });

  it('격자 정렬로만 자리가 바뀐 위젯이 충돌이면 묻지 않고 편집을 끝낸다', async () => {
    const put = captureRequests('PUT', PUT1, conflict);
    // 보기 모드가 쌓기 보기(좁은 폭)여야 편집에 들어설 때 격자가 새로 떠 정렬된 배치를 알린다(머리말)
    const restoreNarrow = mockOffsetSize(0, 600);
    let current = dashboardOf([LOOSE]);
    const rendered = renderEditor({ dashboard: () => current, handlers: [put.handler] });
    await screen.findByText('테스트 차트', { exact: true });
    await enterDashboardEditMode(rendered.user);
    current = dashboardOf([{ ...MOVED, chartName: '서버가 바꾼 차트' }]);

    try {
      await rendered.user.click(done());
      await screen.findByRole('button', { name: '편집' });
      noDialog();
      expect(put.calls).toHaveLength(1);
      // 서버 값이 남고, 상세를 다시 읽어 화면도 그것을 따른다(쌓기 보기라 높이로 크기를 본다, 6행 = 520px)
      const title = await screen.findByText('서버가 바꾼 차트', { exact: true });
      const cell = title.closest<HTMLElement>('[data-testid="dashboard-stacked"] > div')!;
      await waitFor(() => expect(cell.style.height).toBe('520px'));
    } finally {
      restoreNarrow();
    }
  });

  it('저장 직후 재조회가 끝나기 전에 다시 편집해 「완료」해도 저장 요청이 없다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    const put3 = captureRequests('PUT', PUT3);
    let gate: ReturnType<typeof createGate> | null = null;
    let held = 0;
    const rendered = await startEdit([W1, W3], {
      handlers: [put1.handler, put3.handler],
      respond: async (d) => {
        if (gate) {
          held += 1;
          await gate.promise;
        }
        return HttpResponse.json(d);
      },
    });
    await moveRight(rendered.user, '테스트 차트');
    gate = createGate();
    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    await waitFor(() => expect(held).toBeGreaterThan(0));

    await enterDashboardEditMode(rendered.user);
    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    expect(put1.calls).toHaveLength(1);
    await expectNoRequest(put3.calls);
    gate.release();
  });

  /** 4행 6칸 위젯의 폭과 전체 폭(12칸) — 격자 폭 968px 기준 */
  const HALF_WIDTH = '472px';
  const FULL_WIDTH = '952px';

  /** 편집 중 「새로고침」 — 새 응답이 왔는지는 함께 바꾼 이름으로 확인한다 */
  async function refreshWhileEditing(rendered: ReturnType<typeof renderServer>, widgets: DashboardWidget[]) {
    rendered.server.current = dashboardOf(widgets, { name: '바뀐 대시보드' });
    await rendered.user.click(toolbarRefresh());
    await screen.findByRole('heading', { name: '바뀐 대시보드' });
  }

  it('편집 중 「새로고침」을 누르면 손대지 않은 위젯은 다른 곳에서 바꾼 배치로 보이고, 「완료」해도 저장 요청이 없다', async () => {
    const put = captureRequests('PUT', PUT1);
    const rendered = await startEdit([W1], { handlers: [put.handler] });
    const before = position('테스트 차트');
    await refreshWhileEditing(rendered, [MOVED]);

    await waitFor(() => expect(widgetItem('테스트 차트').style.height).toBe('520px'));
    expect(position('테스트 차트')).not.toBe(before);
    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    await expectNoRequest(put.calls);
  });

  it('편집 중 「새로고침」을 눌러도 내가 옮긴 위젯은 그대로고, 그 위젯도 다른 곳에서 바뀌었으면 「완료」가 옛 기준을 expected 로 보내 충돌로 알린다', async () => {
    const put = captureRequests('PUT', PUT1, conflict);
    const rendered = await startEdit([W1], { handlers: [put.handler] });
    await moveRight(rendered.user, '테스트 차트');
    const mine = position('테스트 차트');
    await refreshWhileEditing(rendered, [MOVED]);

    expect(position('테스트 차트')).toBe(mine);
    expect(widgetItem('테스트 차트').style.height).toBe(SAVED_HEIGHT);
    await rendered.user.click(done());
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(TITLE);
    expect(put.calls[0].body).toMatchObject({ positionX: 1, expected: { positionX: 0, positionY: 0, width: 6, height: 4 } });
  });

  it('차트를 추가해도 손대지 않은 위젯은 다른 곳에서 바꾼 너비로 보이고 「완료」가 그 위젯을 보내지 않는다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    const put3 = captureRequests('PUT', PUT3);
    // 추가하는 사이 다른 곳에서 W1 을 전체 폭으로 넓혔다
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () => {
      rendered.server.current = dashboardOf([{ ...W1, width: 12 }, W3]);
      return W3;
    });
    const charts = http.get(API + '/analytics/charts', () =>
      HttpResponse.json(createPageResponse([createChartListItem({ id: 3, name: '셋째 차트', chartType: 'BAR' })])),
    );
    const rendered = await startEdit([W1], { handlers: [put1.handler, put3.handler, post.handler, charts] });
    expect(widgetItem('테스트 차트').style.width).toBe(HALF_WIDTH);

    await rendered.user.click(screen.getByRole('button', { name: '차트 추가' }));
    const dialog = await screen.findByRole('dialog');
    await rendered.user.click(await within(dialog).findByRole('button', { name: /셋째 차트/ }));
    await rendered.user.click(within(dialog).getByRole('button', { name: '추가' }));
    await screen.findByText('셋째 차트', { exact: true, selector: '.react-grid-item *' });

    await waitFor(() => expect(widgetItem('테스트 차트').style.width).toBe(FULL_WIDTH));
    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    await expectNoRequest(put1.calls);
    expect(put3.calls).toHaveLength(0);
  });

  it('저장 중 「새로고침」은 편집 배치를 바꾸지 않고, 저장이 실패로 끝나면 그때 맞춘다', async () => {
    const gate = createGate();
    const put = captureRequests('PUT', PUT1, async () => {
      await gate.promise;
      return new HttpResponse(null, { status: 500 });
    });
    const rendered = await startEdit([W1, W3], { handlers: [put.handler] });
    await moveRight(rendered.user, '테스트 차트');
    const third = position('셋째 차트');
    await rendered.user.click(done());
    await refreshWhileEditing(rendered, [W1, { ...W3, positionX: 6 }, W2]);

    expect(position('셋째 차트')).toBe(third);
    expect(screen.queryByText('둘째 차트', { exact: true })).toBeNull();
    const mine = position('테스트 차트');
    gate.release();
    await findToast(/배치를 저장하지 못했습니다/);
    await waitFor(() => expect(position('셋째 차트')).not.toBe(third));
    expect(await screen.findByText('둘째 차트', { exact: true })).toBeVisible();
    expect(position('테스트 차트')).toBe(mine);
  });

  it('새로고침 응답이 저장을 기다리는 사이에 도착해도 편집 배치를 바꾸지 않고, 저장이 실패로 끝나면 그때 맞춘다', async () => {
    const put = captureRequests('PUT', PUT1, async () => {
      await putGate.promise;
      return new HttpResponse(null, { status: 500 });
    });
    const putGate = createGate();
    let getGate: ReturnType<typeof createGate> | null = null;
    const rendered = await startEdit([W1, W3], {
      handlers: [put.handler],
      respond: async (d) => {
        if (getGate) await getGate.promise;
        return HttpResponse.json(d);
      },
    });
    await moveRight(rendered.user, '테스트 차트');
    const third = position('셋째 차트');
    getGate = createGate();
    rendered.server.current = dashboardOf([W1, { ...W3, positionX: 6 }], { name: '바뀐 대시보드' });
    await rendered.user.click(toolbarRefresh());
    await rendered.user.click(done());
    getGate.release();
    await screen.findByRole('heading', { name: '바뀐 대시보드' });

    expect(position('셋째 차트')).toBe(third);
    putGate.release();
    await findToast(/배치를 저장하지 못했습니다/);
    await waitFor(() => expect(position('셋째 차트')).not.toBe(third));
  });

  it('저장 중에 보낸 새로고침의 응답이 저장 실패 뒤에 도착하면, 그 응답 대신 새로 읽은 배치로 맞춘다', async () => {
    const putGate = createGate();
    const put = captureRequests('PUT', PUT1, async () => {
      await putGate.promise;
      return new HttpResponse(null, { status: 500 });
    });
    let getGate: ReturnType<typeof createGate> | null = null;
    let held = 0;
    const rendered = await startEdit([W1, W3], {
      handlers: [put.handler],
      respond: async (d) => {
        if (getGate) {
          held += 1;
          await getGate.promise;
        }
        return HttpResponse.json(d);
      },
    });
    await moveRight(rendered.user, '테스트 차트');
    const third = position('셋째 차트');
    await rendered.user.click(done());
    getGate = createGate();
    await rendered.user.click(toolbarRefresh());
    await waitFor(() => expect(held).toBe(1));
    putGate.release();
    await findToast(/배치를 저장하지 못했습니다/);

    // 묶여 있던 응답은 옛 배치다 — 그 뒤 서버가 바뀌었다
    rendered.server.current = dashboardOf([W1, { ...W3, positionX: 6 }]);
    getGate.release();
    await waitFor(() => expect(position('셋째 차트')).not.toBe(third));
  });

  it('밀려난 위젯만 충돌한 뒤 「새로고침」해도 그 위젯은 손댄 것으로 남아, 다시 「완료」가 옛 기준으로 보낸다', async () => {
    // 성공한 위젯의 기준이 올라가면 정렬한 기준만으로는 충돌 위젯이 손대지 않은 것처럼 보인다
    const below = { ...W2, positionX: 0, positionY: 8 };
    const put2 = captureRequests('PUT', '/analytics/dashboards/1/widgets/2');
    const put3 = captureRequests('PUT', PUT3, conflict);
    const rendered = await startEdit([W1, below, W3], { handlers: [put2.handler, put3.handler] });
    await moveUp(rendered.user, '둘째 차트');
    await rendered.user.click(done());
    await rendered.user.click(await screen.findByRole('button', { name: '계속 편집' }));
    await waitFor(noDialog);

    await refreshWhileEditing(rendered, [W1, { ...below, positionY: 4 }, { ...W3, positionY: 8, height: 5 }]);
    await rendered.user.click(done());

    expect(await screen.findByRole('alertdialog')).toHaveTextContent(TITLE);
    expect(put3.calls).toHaveLength(2);
    expect(put3.calls[1].body).toMatchObject({ expected: { positionY: 4, height: 4 } });
  });

  it('지워진 위젯(404)과 충돌이 섞인 뒤에도 충돌 위젯은 옛 기준을 남겨, 다시 「완료」하면 또 충돌로 알린다', async () => {
    let deleted = false;
    const put1 = captureRequests('PUT', PUT1, conflict);
    const put3 = captureRequests('PUT', PUT3, () => {
      deleted = true;
      return HttpResponse.json(apiErrorBody(404, '위젯을 찾을 수 없습니다.'), { status: 404 });
    });
    const rendered = await startEdit([W1, W3], {
      handlers: [put1.handler, put3.handler],
      respond: (d) => HttpResponse.json(deleted ? dashboardOf([{ ...W1, height: 6 }]) : d),
    });
    await moveRight(rendered.user, '테스트 차트');
    await moveRight(rendered.user, '셋째 차트');

    await rendered.user.click(done());
    await waitFor(() => expect(screen.queryByText('셋째 차트', { exact: true })).toBeNull());
    await rendered.user.click(await screen.findByRole('button', { name: '계속 편집' }));
    await waitFor(noDialog);
    await rendered.user.click(done());

    expect(await screen.findByRole('alertdialog')).toHaveTextContent(TITLE);
    expect(put1.calls).toHaveLength(2);
    expect(put1.calls[1].body).toMatchObject({ expected: { positionX: 0, positionY: 0, width: 6, height: 4 } });
  });

  it('일부만 저장된 뒤 다시 「완료」해 성공하면, 재조회가 늦어도 보기 모드에 먼저 저장한 위젯의 새 자리가 보인다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    let calls = 0;
    const put3 = captureRequests('PUT', PUT3, () => ((calls += 1) === 1 ? new HttpResponse(null, { status: 500 }) : {}));
    let gate: ReturnType<typeof createGate> | null = null;
    const rendered = await startEdit([W1, W3], {
      handlers: [put1.handler, put3.handler],
      respond: async (d) => {
        if (gate) await gate.promise;
        return HttpResponse.json(d);
      },
    });
    await moveRight(rendered.user, '테스트 차트');
    await moveRight(rendered.user, '셋째 차트');
    const first = position('테스트 차트');
    const second = position('셋째 차트');
    gate = createGate();

    await rendered.user.click(done());
    await findToast(/배치를 저장하지 못했습니다/);
    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });

    expect(position('테스트 차트')).toBe(first);
    expect(position('셋째 차트')).toBe(second);
    expect(put1.calls).toHaveLength(1);
    gate.release();
  });

  it('「다시 불러오기」가 실패하면 오류를 알리고 충돌 창과 편집이 남는다', async () => {
    let failing = false;
    const put = captureRequests('PUT', PUT1, () => {
      failing = true;
      return conflict();
    });
    const rendered = await startEdit([W1], {
      handlers: [put.handler],
      respond: (d) => (failing ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(d)),
    });
    await moveRight(rendered.user, '테스트 차트');
    const mine = position('테스트 차트');
    await rendered.user.click(done());

    await rendered.user.click(await screen.findByRole('button', { name: '다시 불러오기' }));
    expect(await findToast('최신 내용을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(TITLE);
    expect(position('테스트 차트')).toBe(mine);
    // 창이 열려 있는 동안 배경은 접근성 트리에서 빠진다
    expect(screen.getByRole('button', { name: '완료', hidden: true })).toBeInTheDocument();
  });

  it('덮어쓰기는 손댄 위젯만 expected 를 빼고, 정렬로만 바뀐 위젯에는 남긴다', async () => {
    const put1 = conflictOnce(PUT1);
    const put3 = conflictOnce(PUT3);
    // 셋째는 빈 줄 아래에 있어 편집에 들어서면 정렬로만 올라간다(위 LOOSE 와 같은 방식)
    const restoreNarrow = mockOffsetSize(0, 600);
    try {
      const rendered = await startEdit([W1, { ...W3, positionY: 9 }], { handlers: [put1.handler, put3.handler] });
      await moveRight(rendered.user, '테스트 차트');
      await rendered.user.click(done());

      await rendered.user.click(await screen.findByRole('button', { name: '내 변경으로 덮어쓰기' }));
      await screen.findByRole('button', { name: '편집' });
      expect(put1.calls[1].body).not.toHaveProperty('expected');
      expect(put3.calls[1].body).toMatchObject({ positionY: 4, expected: { positionY: 9 } });
    } finally {
      restoreNarrow();
    }
  });

  it('끌고 있는 도중 「새로고침」 응답이 오면 자리는 맞추지 않아, 「완료」가 끈 위젯만 보내고 상대 변경을 덮지 않는다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    const put2 = captureRequests('PUT', '/analytics/dashboards/1/widgets/2');
    const put3 = captureRequests('PUT', PUT3);
    const restoreOffsetParent = mockOffsetParent();
    try {
      const rendered = await startEdit([W1, W3], { handlers: [put1.handler, put2.handler, put3.handler] });
      startDrag('테스트 차트');

      // userEvent.click 은 mouseup 을 보내 끌기를 끝내므로 click 만 보낸다. 상대는 끌고 있는 첫째의 높이와 셋째의 자리를 바꾸고 둘째를 추가했다
      rendered.server.current = dashboardOf(
        [{ ...W1, height: 6 }, { ...W3, positionX: 6 }, { ...W2, positionY: 8, positionX: 0 }],
        { name: '바뀐 대시보드' },
      );
      fireEvent.click(toolbarRefresh());
      await screen.findByRole('heading', { name: '바뀐 대시보드' });
      expect(document.querySelector('.react-draggable-dragging')).not.toBeNull();
      fireEvent.mouseUp(document, { clientX: 80, clientY: 0 });

      // 끌기 중에 들어온 위젯은 끝난 뒤 보이며 저장된 크기 그대로다(1×1 이 아니다)
      await screen.findByText('둘째 차트', { exact: true });
      await waitFor(() => expect(widgetItem('둘째 차트').style.width).toBe(HALF_WIDTH));
      expect(widgetItem('둘째 차트').style.height).toBe(SAVED_HEIGHT);
      await rendered.user.click(done());
      await screen.findByRole('button', { name: '편집' });
      // 끈 위젯은 옛 기준을 expected 로 보내 서버가 충돌을 알 수 있고, 손대지 않은 위젯은 보내지 않는다
      expect(put1.calls).toHaveLength(1);
      expect(put1.calls[0].body).toMatchObject({
        positionX: 1,
        height: 4,
        expected: { positionX: 0, positionY: 0, width: 6, height: 4 },
      });
      await expectNoRequest(put3.calls);
      expect(put2.calls).toHaveLength(0);
    } finally {
      restoreOffsetParent();
    }
  });

  it('끌기가 끝난 뒤의 「새로고침」은 다시 손대지 않은 위젯의 자리를 맞춘다', async () => {
    const restoreOffsetParent = mockOffsetParent();
    try {
      const rendered = await startEdit([W1, W3]);
      startDrag('테스트 차트');
      fireEvent.mouseUp(document, { clientX: 80, clientY: 0 });
      const third = position('셋째 차트');

      await refreshWhileEditing(rendered, [W1, { ...W3, positionX: 6 }]);

      await waitFor(() => expect(position('셋째 차트')).not.toBe(third));
    } finally {
      restoreOffsetParent();
    }
  });

  it('끌던 터치가 끊기면 그 자리에 놓이고, 다음 「새로고침」이 손대지 않은 위젯의 자리를 맞춘다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    const put3 = captureRequests('PUT', PUT3);
    const restoreOffsetParent = mockOffsetParent();
    try {
      const rendered = await startEdit([W1, W3], { handlers: [put1.handler, put3.handler] });
      const third = position('셋째 차트');
      const handle = widgetItem('테스트 차트').querySelector('.drag-handle')!;
      const touch = (clientX: number) => {
        const point = { identifier: 0, target: handle, clientX, clientY: 0 };
        return { targetTouches: [point], changedTouches: [point] };
      };
      fireEvent.touchStart(handle, touch(0));
      fireEvent.touchMove(document, touch(40));
      fireEvent.touchMove(document, touch(80));
      expect(document.querySelector('.react-draggable-dragging')).not.toBeNull();
      fireEvent.touchCancel(handle, { ...touch(80), targetTouches: [] });
      await waitFor(() => expect(document.querySelector('.react-draggable-dragging')).toBeNull());

      await refreshWhileEditing(rendered, [W1, { ...W3, positionX: 6 }]);
      await waitFor(() => expect(position('셋째 차트')).not.toBe(third));
      // 다음 터치가 끊긴 끌기를 다시 끝내며 옛 배치로 되돌리지 않는다
      fireEvent.touchEnd(document, { ...touch(80), targetTouches: [] });
      await rendered.user.click(done());
      await screen.findByRole('button', { name: '편집' });
      expect(put1.calls).toHaveLength(1);
      expect(put1.calls[0].body).toMatchObject({ positionX: 1 });
      await expectNoRequest(put3.calls);
    } finally {
      restoreOffsetParent();
    }
  });

  it('옮긴 위젯이 다른 곳에서 지워진 것을 이미 알면 보내지 않고 편집을 끝낸다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    const rendered = await startEdit([W1, W3], { handlers: [put1.handler] });
    await moveRight(rendered.user, '테스트 차트');
    await refetchWhileEditing(rendered, [W3]);

    await rendered.user.click(done());
    await screen.findByRole('button', { name: '편집' });
    await expectNoRequest(put1.calls);
  });

  it('크기 조절 도중의 「새로고침」은 자리를 맞추지 않고, 끝난 뒤의 「새로고침」은 맞춘다', async () => {
    const put1 = captureRequests('PUT', PUT1);
    const put3 = captureRequests('PUT', PUT3);
    const restoreOffsetParent = mockOffsetParent();
    try {
      const rendered = await startEdit([W1, W3], { handlers: [put1.handler, put3.handler] });
      const third = position('셋째 차트');
      startResize('테스트 차트');

      rendered.server.current = dashboardOf([{ ...W1, height: 6 }, { ...W3, positionX: 6 }], { name: '조절 중 대시보드' });
      fireEvent.click(toolbarRefresh());
      await screen.findByRole('heading', { name: '조절 중 대시보드' });
      expect(widgetItem('테스트 차트')).toHaveClass('resizing');
      fireEvent.mouseUp(document, { clientX: 80, clientY: 0 });
      await waitFor(() => expect(widgetItem('테스트 차트')).not.toHaveClass('resizing'));
      expect(position('셋째 차트')).toBe(third);

      await refreshWhileEditing(rendered, [{ ...W1, height: 6 }, { ...W3, positionX: 6 }]);
      await waitFor(() => expect(position('셋째 차트')).not.toBe(third));

      await rendered.user.click(done());
      await screen.findByRole('button', { name: '편집' });
      // 조절한 위젯은 조절을 시작한 때의 기준을 보내 서버가 충돌을 알 수 있다
      expect(put1.calls[0].body).toMatchObject({ width: 7, height: 4, expected: { width: 6, height: 4 } });
      await expectNoRequest(put3.calls);
    } finally {
      restoreOffsetParent();
    }
  });

  it('편집 중 「새로고침」은 이미 도는 조회에 합류하지 않고 새로 조회한다', async () => {
    const gate = createGate();
    let hold = false;
    let held = 0;
    const rendered = await startEdit([W1], {
      respond: async (d) => {
        if (hold) {
          hold = false;
          held += 1;
          await gate.promise;
        }
        return HttpResponse.json(d);
      },
    });
    hold = true;
    void rendered.queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards', 1] });
    await waitFor(() => expect(held).toBe(1));

    // 앞 조회는 옛 배치를 들고 묶여 있다 — 합류하면 새 이름이 끝내 오지 않는다
    await refreshWhileEditing(rendered, [MOVED]);
    await waitFor(() => expect(widgetItem('테스트 차트').style.height).toBe('520px'));
    gate.release();
  });

  describe('누른 키를 격자가 처리하는 사이에 새로고침 응답이 도착할 때', () => {
    const actGlobal = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    /** 오갈 때마다 메아리를 한 번씩 기다려, 응답이 온 뒤에도 한동안 남은 키가 있다 */
    const MANY_KEYS = Array.from({ length: 60 }, (_, i) => (i % 2 ? 'ArrowLeft' : 'ArrowRight'));
    afterEach(() => {
      actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
      vi.restoreAllMocks();
    });

    /**
     * 「새로고침」 응답을 붙잡아 두고 화살표 키 keys 를 차례로 누른 바로 그 순간 응답을 놓는다.
     * act 는 격자의 메아리(onLayoutChange)까지 한 번에 끝내 버려 이 순서를 만들 수 없으므로 끄고, 이벤트도 직접 보낸다.
     */
    async function pressThenRespond(
      rendered: ReturnType<typeof renderServer>,
      widgets: DashboardWidget[],
      keys: string[],
      afterRespond: () => void | Promise<void> = () => {},
    ) {
      type DetailResponse = Awaited<ReturnType<typeof analyticsApi.getDashboard>>;
      let respond!: (response: DetailResponse) => void;
      const get = vi
        .spyOn(analyticsApi, 'getDashboard')
        .mockImplementationOnce(() => new Promise<DetailResponse>((resolve) => (respond = resolve)));
      await rendered.user.click(toolbarRefresh());
      await waitFor(() => expect(get).toHaveBeenCalledTimes(1));

      const latest = dashboardOf(widgets, { name: '바뀐 대시보드' });
      rendered.server.current = latest;
      const handle = screen.getByRole('button', { name: '「테스트 차트」 위젯 이동·크기 조절' });
      actGlobal.IS_REACT_ACT_ENVIRONMENT = false;
      for (const key of keys) {
        handle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      }
      respond({ data: latest } as DetailResponse);
      await afterRespond();
      await screen.findByRole('heading', { name: '바뀐 대시보드' });
    }

    for (const presses of [1, 2]) {
      it(`오른쪽 키 ${presses}번이 모두 남고, 손대지 않은 위젯은 다른 곳에서 바꾼 자리로 보이며 「완료」가 보내지 않는다`, async () => {
        const put1 = captureRequests('PUT', PUT1);
        const put3 = captureRequests('PUT', PUT3);
        const rendered = await startEdit([W1, W3], { handlers: [put1.handler, put3.handler] });
        const third = position('셋째 차트');
        await pressThenRespond(rendered, [W1, { ...W3, positionX: 6 }], Array(presses).fill('ArrowRight'));

        await waitFor(() => expect(position('셋째 차트')).not.toBe(third));
        // 늦은 메아리가 되돌리지 않는지 잠시 뒤 다시 본다(안전장치 300ms 보다 길게)
        await new Promise((resolve) => setTimeout(resolve, 350));
        expect(position('셋째 차트')).not.toBe(third);
        actGlobal.IS_REACT_ACT_ENVIRONMENT = true;

        await rendered.user.click(done());
        await screen.findByRole('button', { name: '편집' });
        expect(put1.calls).toHaveLength(1);
        expect(put1.calls[0].body).toMatchObject({ positionX: presses, expected: { positionX: 0 } });
        await expectNoRequest(put3.calls);
      });
    }

    it('같은 응답에 새 위젯이 있어도 제 크기로 더해지고 누른 키가 남는다', async () => {
      const put1 = captureRequests('PUT', PUT1);
      const rendered = await startEdit([W1, W3], { handlers: [put1.handler] });
      const added = { ...W3, id: 77, chartName: '새 위젯', positionX: 0, positionY: 4, width: 4, height: 4 };
      await pressThenRespond(rendered, [W1, { ...W3, positionX: 6 }, added], ['ArrowRight', 'ArrowRight']);

      await waitFor(() => expect(widgetItem('새 위젯')).toBeInTheDocument());
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(widgetItem('새 위젯').style.height).toBe(widgetItem('셋째 차트').style.height);
      actGlobal.IS_REACT_ACT_ENVIRONMENT = true;

      // 새 위젯의 PUT 이 나가면 핸들러가 없어 시험이 실패한다
      await rendered.user.click(done());
      await screen.findByRole('button', { name: '편집' });
      expect(put1.calls.map((c) => c.body)).toMatchObject([{ positionX: 2, expected: { positionX: 0 } }]);
    });

    it('맞추기가 남은 키를 기다리는 동안 위젯이 삭제되면, 삭제 뒤 다시 맞춘다', async () => {
      const gate = createGate();
      const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/2', async () => {
        await gate.promise;
        return new HttpResponse(null, { status: 204 });
      });
      const rendered = await startEdit([W1, W2, W3], { handlers: [del.handler] });
      const third = position('셋째 차트');
      const confirm = await openRemoveConfirm(rendered.user, '둘째 차트');
      await rendered.user.click(within(confirm).getByRole('button', { name: '삭제' }));
      await waitFor(() => expect(del.calls).toHaveLength(1));

      await pressThenRespond(rendered, [W1, { ...W3, positionX: 6 }], MANY_KEYS, async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        gate.release();
      });

      await waitFor(() => expect(screen.queryByText('둘째 차트', { exact: true })).toBeNull());
      await waitFor(() => expect(position('셋째 차트')).not.toBe(third));
      actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
    });

    it.each([
      ['응답이 오자마자', 0],
      ['맞추기가 남은 키를 기다리는 동안', 1],
    ])('%s 「편집 취소」하면 편집을 되살리지 않고 서버 배치를 보인다', async (_when, delay) => {
      const rendered = await startEdit([W1, W3]);
      const first = position('테스트 차트');
      const third = position('셋째 차트');
      const cancel = screen.getByRole('button', { name: '편집 취소' });
      await pressThenRespond(rendered, [W1, { ...W3, positionX: 6 }], MANY_KEYS, async () => {
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        cancel.click();
      });

      await screen.findByRole('button', { name: '편집' });
      await waitFor(() => expect(position('셋째 차트')).not.toBe(third));
      expect(position('테스트 차트')).toBe(first);
      actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
      // 편집 목록이 남아 있으면 보기 모드가 새 서버 목록을 따르지 않는다
      rendered.server.current = dashboardOf([W1], { name: '바뀐 대시보드' });
      await rendered.user.click(toolbarRefresh());
      await waitFor(() => expect(screen.queryByText('셋째 차트', { exact: true })).toBeNull());
    });
  });
});

describe('대시보드 편집 화면 — 공유 대시보드 배지', () => {
  it('공유 상태면 「공유」 배지와 자동 새로고침 「30초」 배지가 보인다', async () => {
    renderEditor({ dashboard: dashboardOf([], { isShared: true, autoRefreshSeconds: 30, name: '공유 대시보드' }) });

    expect(await screen.findByRole('heading', { name: '공유 대시보드' })).toBeVisible();
    expect(screen.getByText('공유', { exact: true })).toBeVisible();
    expect(screen.getByText(/30초/)).toBeVisible();
  });
});

describe('대시보드 편집 화면 — 편집 전환의 초점 (WD-1978)', () => {
  const toolbarEdit = () => within(screen.getByTestId('dashboard-toolbar')).getByRole('button', { name: '편집' });

  /** 키보드로만 누른다 — 버튼에 초점을 두고 Enter */
  async function pressEnterOn(user: ReturnType<typeof renderEditor>['user'], button: HTMLElement) {
    button.focus();
    await user.keyboard('{Enter}');
  }

  async function openView(extra: Parameters<typeof renderEditor>[0] = {}) {
    const rendered = renderEditor(extra);
    await screen.findByText('테스트 차트', { exact: true });
    return rendered;
  }

  it('「편집」 뒤에는 「차트 추가」에, 「완료」 뒤에는 「편집」에 초점이 놓인다', async () => {
    const { user } = await openView();

    await pressEnterOn(user, toolbarEdit());
    await waitFor(() => expect(screen.getByRole('button', { name: '차트 추가' })).toHaveFocus());

    await pressEnterOn(user, screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(toolbarEdit()).toHaveFocus());
  });

  it('「편집 취소」 뒤에는 「편집」에 초점이 놓인다', async () => {
    const { user } = await openView();
    await pressEnterOn(user, toolbarEdit());

    await pressEnterOn(user, screen.getByRole('button', { name: '편집 취소' }));
    await waitFor(() => expect(toolbarEdit()).toHaveFocus());
  });

  it('저장 중과 저장 실패(500) 뒤에는 「완료」에 초점이 남는다', async () => {
    const gate = createGate();
    const put = captureRequests('PUT', '/analytics/dashboards/1/widgets/1', async () => {
      await gate.promise;
      return new HttpResponse(null, { status: 500 });
    });
    const { user } = await openView({ dashboard: dashboardOf([LOOSE]), handlers: [put.handler] });
    await pressEnterOn(user, toolbarEdit());
    const done = screen.getByRole('button', { name: '완료' });

    await pressEnterOn(user, done);
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(done).toHaveFocus();
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(done).not.toHaveAttribute('disabled');

    gate.release();
    expect(await findToast('배치를 저장하지 못했습니다 — 잠시 후 다시 시도해 주세요.')).toBeVisible();
    await waitFor(() => expect(done).not.toHaveAttribute('aria-disabled'));
    expect(done).toHaveFocus();
  });

  it('빈 대시보드의 본문 「편집」으로 들어가도 「차트 추가」에 초점이 놓인다', async () => {
    const { user } = renderEditor({ dashboard: dashboardOf([]) });
    const empty = await screen.findByTestId('dashboard-empty-state');

    await pressEnterOn(user, within(empty).getByRole('button', { name: '편집' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '차트 추가' })).toHaveFocus());
  });
});
