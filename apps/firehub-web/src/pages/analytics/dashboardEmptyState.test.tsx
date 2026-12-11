/**
 * WD-1360 — 위젯이 0개인 내 대시보드의 빈 상태 문구·라벨 (E2E dashboard-empty-state-copy 를 옮김).
 *
 * 예전에는 편집 모드에서도 「편집 모드에서 차트를 추가하세요.」가 남아 이미 편집 중인 사용자에게 같은 일을 권했고,
 * 뷰 모드의 툴바 「편집」과 빈 상태 「편집 모드」가 같은 동작인데 라벨만 달랐다.
 * 이제 뷰 모드는 「편집」을, 편집 모드는 「차트 추가」를 가리키며 진입 라벨은 「편집」 하나다.
 */
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';
import { testAuthValue } from '@/test/testAuthValue';

import { createDashboard } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import DashboardEditorPage from './DashboardEditorPage';

/** 위젯 0개 대시보드(내가 만든 것)와 빈 차트 목록 — E2E setupDashboardEditorMocks 와 같은 응답 */
const handlers = [
  http.get('/api/v1/analytics/dashboards/1', () =>
    HttpResponse.json(
      createDashboard({ id: 1, name: '빈 내 현황판', widgets: [], createdBy: testAuthValue.user!.id }),
    ),
  ),
  http.get('/api/v1/analytics/charts', () => HttpResponse.json(createPageResponse([]))),
];

/** 시작 주소·라우트를 고정한 편집기 렌더 */
function renderEditor() {
  return renderScreen(<DashboardEditorPage />, {
    path: '/analytics/dashboards/1',
    route: '/analytics/dashboards/:id',
    handlers,
  });
}

describe('대시보드 빈 상태 문구 (WD-1360)', () => {
  it('뷰 모드 — 「편집」을 눌러 차트를 추가하라고 안내하고 편집 진입 라벨은 「편집」 하나다', async () => {
    renderEditor();

    expect(await screen.findByText('위젯이 없습니다.')).toBeVisible();
    expect(screen.getByText('「편집」을 눌러 차트를 추가하세요.')).toBeVisible();
    expect(screen.queryByText('편집 모드에서 차트를 추가하세요.')).toBeNull();
    expect(screen.queryByRole('button', { name: '편집 모드' })).toBeNull();
    // 툴바 「편집」과 빈 상태 「편집」 — 같은 동작이라 같은 라벨을 자리마다 하나씩 둔다
    expect(
      within(screen.getByTestId('dashboard-toolbar')).getAllByRole('button', { name: '편집' }),
    ).toHaveLength(1);
    expect(
      within(screen.getByTestId('dashboard-empty-state')).getAllByRole('button', { name: '편집' }),
    ).toHaveLength(1);
  });

  it('편집 모드 — 이미 하는 일을 권하지 않고 「차트 추가」를 가리킨다', async () => {
    const { user } = renderEditor();

    // 툴바가 아니라 빈 상태 영역 안의 「편집」 버튼으로 직접 진입한다
    const emptyState = await screen.findByTestId('dashboard-empty-state');
    await user.click(within(emptyState).getByRole('button', { name: '편집' }));
    // 진입 확인 — 「완료」가 보이고 빈 상태의 「편집」 버튼은 사라진다
    expect(await screen.findByRole('button', { name: '완료' })).toBeVisible();
    expect(within(emptyState).queryByRole('button', { name: '편집' })).toBeNull();

    expect(screen.getByText('「차트 추가」로 차트를 넣어 보세요.')).toBeVisible();
    expect(screen.queryByText('편집 모드에서 차트를 추가하세요.')).toBeNull();
    // 안내가 가리키는 「차트 추가」를 누르면 실제로 차트 추가 창이 열린다
    await user.click(screen.getByRole('button', { name: '차트 추가' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '차트 추가' })).toBeVisible();
  });
});
