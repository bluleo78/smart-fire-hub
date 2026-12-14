/**
 * 대시보드 「차트 추가」 대화상자 vitest (WD-1437) — E2E dashboard-editor-widget(차트 CRUD·WD-1227 선택 초기화)·dashboard-add-widget-a11y(WD-1266·1267·1277)에서
 * happy-dom 으로 옮길 수 있는 시험을 옮겼다. 대화상자는 DashboardEditorPage 안에 있어 편집 화면을 그리고 「편집」→「차트 추가」로 연다.
 * 기존 dashboardAddWidgetReopen(WD-1532)·dashboardAddWidgetWhitespaceSearch(WD-1529)·dashboardEmptyState 와 겹치는 것은 옮기지 않았다.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 초점 단언이 든 시험 전부(「다시 시도」·「더 보기」 뒤 초점 유지·이동 — @input, happy-dom 은 포커스 이탈을 재현 못 해 거짓 통과한다),
 * 오프라인 전환이 든 시험(@platform), 긴 이름 말줄임(dashboard-add-widget-long-name — @layout), 「검색 초기화」 뒤 초점(@input).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { testAuthValue } from '@/test/testAuthValue';
import type { ChartListItem } from '@/types/analytics';

import { createChartListItem, createDashboard, createWidget } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import {
  API,
  captureRequests,
  createGate,
  enterDashboardEditMode,
  expectNoRequest,
  findToast,
  renderAnalytics,
  sleep,
  type UserEvent,
} from './analyticsTest.test-helpers';
import DashboardEditorPage from './DashboardEditorPage';

const OWNER = testAuthValue.user!.id;
const SEARCH = '차트 검색...';
const ALL = [
  createChartListItem({ id: 1, name: '알파' }),
  createChartListItem({ id: 2, name: '베타' }),
  createChartListItem({ id: 3, name: '감마' }),
];

/** 차트 목록 응답 규칙 — 요청(검색어·쪽)을 보고 Response 나 JSON 을 돌려준다. 없으면 undefined 로 다음 핸들러에 맡긴다 */
type ChartsRule = (q: { search: string; page: number }) => Response | object;

/**
 * 대시보드(기본 위젯 없음)와 차트 목록 규칙으로 편집 화면을 그려 「편집」 → 「차트 추가」로 대화상자를 연다.
 * 목록 요청은 기록해 시험이 읽는다. extra 는 앞 핸들러(추가 POST 캡처 등).
 */
async function openAddDialog(opts: { charts: ChartsRule; widgets?: ReturnType<typeof createWidget>[]; extra?: Parameters<typeof renderAnalytics>[1]['handlers'] }) {
  const requests: Array<{ search: string; page: number }> = [];
  const rendered = renderAnalytics(<DashboardEditorPage />, {
    path: '/analytics/dashboards/1',
    route: '/analytics/dashboards/:id',
    handlers: [
      ...(opts.extra ?? []),
      http.get(API + '/analytics/dashboards/1', () =>
        HttpResponse.json(createDashboard({ id: 1, createdBy: OWNER, widgets: opts.widgets ?? [] })),
      ),
      http.get(API + '/analytics/charts/:id/data', () => new HttpResponse(null, { status: 404 })),
      http.get(API + '/analytics/charts/:id', () => new HttpResponse(null, { status: 404 })),
      http.get(API + '/analytics/charts', async ({ request }) => {
        const url = new URL(request.url);
        const q = { search: url.searchParams.get('search') ?? '', page: Number(url.searchParams.get('page') ?? '0') };
        requests.push(q);
        // 응답에 짧은 지연을 둔다 — 즉시 실패하면 화면이 「조회 중」 상태를 한 번도 그리지 못해 다시 열 때의 재조회 표시가 풀리지 않는다(실서버는 항상 지연이 있다)
        await sleep(40);
        const out = await opts.charts(q);
        return out instanceof Response ? out : HttpResponse.json(out);
      }),
    ],
  });
  await enterDashboardEditMode(rendered.user);
  const open = async () => {
    await rendered.user.click(screen.getByRole('button', { name: '차트 추가' }));
    return screen.findByRole('dialog');
  };
  return { ...rendered, requests, open, dialog: await open() };
}

/** 이름에 검색어가 든 차트만 돌려주는 서버 — 서버 검색을 흉내 낸다 */
const searchable = (items: ChartListItem[], hidden: () => ReadonlySet<number> = () => new Set()): ChartsRule => ({ search }) =>
  createPageResponse(items.filter((c) => !hidden().has(c.id) && (!search || c.name.includes(search))));

const addButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '추가' });
const search = (dialog: HTMLElement) => within(dialog).getByPlaceholderText(SEARCH);
const fail = (status: number, body: object) => HttpResponse.json(body, { status });
async function closeAndReopen(user: UserEvent, dialog: HTMLElement, open: () => Promise<HTMLElement>, how: 'cancel' | 'esc') {
  if (how === 'cancel') await user.click(within(dialog).getByRole('button', { name: '취소' }));
  else await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  return open();
}

describe('차트 추가 대화상자 — 목록·선택·추가 (WD-1220·#537)', () => {
  it('차트를 검색해 고르고 「추가」하면 POST 에 chartId 와 막대 차트 기본 자리·크기(0,0, 6×4)가 실린다', async () => {
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () =>
      createWidget({ id: 99, chartId: 42, chartName: '검색용 테스트 차트' }),
    );
    const { user, dialog, requests } = await openAddDialog({
      charts: searchable([createChartListItem({ id: 42, name: '검색용 테스트 차트', chartType: 'BAR' })]),
      extra: [post.handler],
    });
    expect(within(dialog).getByText('차트 추가', { selector: 'h2' })).toBeVisible();

    await user.type(search(dialog), '검색');
    await user.click(await within(dialog).findByRole('button', { name: /검색용 테스트 차트/ }));
    await user.click(addButton(dialog));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ chartId: 42, positionX: 0, positionY: 0, width: 6, height: 4 });
    expect(requests.some((r) => r.search === '검색')).toBe(true);
  });

  it('지도 차트를 고르고 추가하면 12×6 으로 들어간다', async () => {
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () => createWidget({ id: 99, chartId: 43 }));
    const { user, dialog } = await openAddDialog({
      charts: searchable([createChartListItem({ id: 42, name: '막대 차트', chartType: 'BAR' }), createChartListItem({ id: 43, name: '지도 차트', chartType: 'MAP' })]),
      extra: [post.handler],
    });

    await user.click(await within(dialog).findByRole('button', { name: /^지도 차트/ }));
    await user.click(addButton(dialog));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ chartId: 43, positionX: 0, positionY: 0, width: 12, height: 6 });
  });

  it('추가에 성공하면 성공 토스트가 뜬다 (handleAddWidget)', async () => {
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () => createWidget({ id: 55, chartId: 55 }));
    const { user, dialog } = await openAddDialog({
      charts: searchable([createChartListItem({ id: 55, name: '추가 테스트 차트', chartType: 'BAR' })]),
      extra: [post.handler],
    });

    await user.click(await within(dialog).findByRole('button', { name: /추가 테스트 차트/ }));
    await user.click(addButton(dialog));

    expect(await findToast('차트가 대시보드에 추가되었습니다.')).toBeVisible();
  });

  it('차트가 없으면 빈 상태 안내가 뜨고 「추가」는 꺼져 있으며 「취소」로 닫힌다', async () => {
    const { user, dialog } = await openAddDialog({ charts: searchable([]) });

    expect(await within(dialog).findByText('차트가 없습니다.')).toBeVisible();
    expect(addButton(dialog)).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('이미 추가된 차트는 「추가됨」 배지와 함께 비활성이라 선택할 수 없고 오류 토스트·POST 도 없다 (WD-1220)', async () => {
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets');
    const { user, dialog } = await openAddDialog({
      widgets: [createWidget({ id: 1, chartId: 1, chartName: '기존 차트' })],
      charts: searchable([createChartListItem({ id: 1, name: '기존 차트', chartType: 'BAR' }), createChartListItem({ id: 2, name: '새 차트', chartType: 'BAR' })]),
      extra: [post.handler],
    });

    const added = await within(dialog).findByRole('button', { name: /기존 차트/ });
    expect(added).toBeDisabled();
    expect(within(added).getByText('추가됨')).toBeVisible();
    const fresh = within(dialog).getByRole('button', { name: /새 차트/ });
    expect(fresh).toBeEnabled();
    expect(within(fresh).queryByText('추가됨')).toBeNull();

    // 비활성 항목을 눌러도 선택되지 않아 「추가」는 꺼진 채이고 오류 토스트·POST 가 없다
    await user.click(added);
    expect(addButton(dialog)).toBeDisabled();
    expect(screen.queryByText('이미 대시보드에 추가된 차트입니다.')).toBeNull();
    await expectNoRequest(post.calls);

    // 추가되지 않은 차트를 고르면 「추가」가 켜진다
    await user.click(fresh);
    expect(addButton(dialog)).toBeEnabled();
  });

  it('차트가 20개를 넘으면 「더 보기」로 다음 쪽을 불러와 21번째 차트를 추가할 수 있다 (#537)', async () => {
    const first = Array.from({ length: 20 }, (_, i) => createChartListItem({ id: i + 1, name: `차트 ${i + 1}`, chartType: 'BAR' }));
    const second = [createChartListItem({ id: 21, name: '스물한번째 차트', chartType: 'BAR' })];
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () => createWidget({ id: 100, chartId: 21 }));
    const { user, dialog } = await openAddDialog({
      charts: ({ page }) => (page === 0 ? createPageResponse(first, { page: 0, size: 20, totalElements: 21, totalPages: 2 }) : createPageResponse(second, { page: 1, size: 20, totalElements: 21, totalPages: 2 })),
      extra: [post.handler],
    });

    expect(await within(dialog).findByText('차트 1', { exact: true })).toBeVisible();
    expect(within(dialog).queryByText('스물한번째 차트', { exact: true })).toBeNull();
    await waitFor(() => expect(within(dialog).getAllByRole('status').some((s) => s.textContent?.startsWith('전체 21건 중 20건 표시'))).toBe(true));

    await user.click(within(dialog).getByRole('button', { name: '더 보기' }));
    expect(await within(dialog).findByText('스물한번째 차트', { exact: true })).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: /스물한번째 차트/ }));
    await user.click(addButton(dialog));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { chartId: number }).chartId).toBe(21);
  });
});

describe('차트 추가 대화상자 — 선택·검색 초기화 (WD-1227)', () => {
  const BAR = createChartListItem({ id: 42, name: '막대 차트', chartType: 'BAR' });
  const MAP = createChartListItem({ id: 43, name: '지도 차트', chartType: 'MAP' });

  for (const how of ['cancel', 'esc'] as const) {
    it(`${how === 'cancel' ? '「취소」' : 'Esc'} 로 닫았다 다시 열면 검색과 선택이 비어 있고 「추가」가 꺼져 있다`, async () => {
      const { user, dialog, open } = await openAddDialog({ charts: searchable([BAR, MAP]) });

      await user.type(search(dialog), '막대');
      await user.click(await within(dialog).findByRole('button', { name: /^막대 차트/ }));
      expect(addButton(dialog)).toBeEnabled();

      const reopened = await closeAndReopen(user, dialog, open, how);
      expect(search(reopened)).toHaveValue('');
      expect(addButton(reopened)).toBeDisabled();
    });
  }

  it('추가한 뒤 다시 열면 앞 선택과 검색어가 남지 않는다', async () => {
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () => createWidget({ id: 99, chartId: 42 }));
    const { user, dialog, open } = await openAddDialog({ charts: searchable([BAR, MAP]), extra: [post.handler] });

    await user.type(search(dialog), '막대');
    await user.click(await within(dialog).findByRole('button', { name: /^막대 차트/ }));
    await user.click(addButton(dialog));
    await findToast('차트가 대시보드에 추가되었습니다.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const reopened = await open();
    // 검색어가 비워져 지도 차트도 목록에 다시 보이고, 앞 선택은 남지 않는다
    expect(search(reopened)).toHaveValue('');
    expect(await within(reopened).findByRole('button', { name: /^지도 차트/ })).toBeVisible();
    expect(addButton(reopened)).toBeDisabled();
  });

  it('지도 차트를 고른 뒤 검색어를 바꾸면 선택이 풀려 보이지 않는 차트가 추가되지 않고, 검색을 지워도 되살아나지 않는다', async () => {
    const { user, dialog } = await openAddDialog({ charts: searchable([BAR, MAP]) });

    await user.click(await within(dialog).findByRole('button', { name: /^지도 차트/ }));
    expect(addButton(dialog)).toBeEnabled();

    await user.type(search(dialog), '막대');
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: /^지도 차트/ })).toBeNull());
    expect(addButton(dialog)).toBeDisabled();

    await user.clear(search(dialog));
    expect(await within(dialog).findByRole('button', { name: /^지도 차트/ })).toBeVisible();
    expect(addButton(dialog)).toBeDisabled();
  });

  it('지워진 차트(404)가 목록에서 빠지면 선택으로 치지 않아 「추가」가 꺼진다', async () => {
    const hidden = new Set<number>();
    const post = captureRequests('POST', '/analytics/dashboards/1/widgets', () => {
      // 404 뒤 다시 읽는 목록에는 지워진 막대 차트(42)가 없다
      hidden.add(42);
      return HttpResponse.json({ status: 404, error: 'Not Found', message: '차트를 찾을 수 없습니다.' }, { status: 404 });
    });
    const { user, dialog } = await openAddDialog({ charts: searchable([BAR, MAP], () => hidden), extra: [post.handler] });

    await user.click(await within(dialog).findByRole('button', { name: /^막대 차트/ }));
    await user.click(addButton(dialog));

    await waitFor(() => expect(within(dialog).queryByRole('button', { name: /^막대 차트/ })).toBeNull());
    expect(within(dialog).getByRole('button', { name: /^지도 차트/ })).toBeVisible();
    expect(addButton(dialog)).toBeDisabled();
  });
});

describe('차트 추가 대화상자 — 접근성 안내 (WD-1266)', () => {
  it('검색 결과 건수·0건 안내가 status 로 낭독되고 선택 상태가 aria-pressed 로 노출된다', async () => {
    const { user, dialog, requests } = await openAddDialog({ charts: searchable(ALL) });

    // (a) 열면 건수 안내가 status 로 있다
    await waitFor(() => expect(within(dialog).getAllByRole('status').some((s) => s.textContent === '전체 3건 중 3건 표시')).toBe(true));

    // (d) 선택 상태 — 고른 버튼만 true, 옮기면 따라 이동
    const alpha = within(dialog).getByRole('button', { name: /알파/ });
    const beta = within(dialog).getByRole('button', { name: /베타/ });
    expect(alpha).toHaveAttribute('aria-pressed', 'false');
    await user.click(alpha);
    expect(alpha).toHaveAttribute('aria-pressed', 'true');
    expect(beta).toHaveAttribute('aria-pressed', 'false');
    await user.click(beta);
    expect(beta).toHaveAttribute('aria-pressed', 'true');
    expect(alpha).toHaveAttribute('aria-pressed', 'false');

    // 검색어를 바꾸면 선택이 풀린다
    await user.type(search(dialog), '알');
    await user.clear(search(dialog));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /감마/ })).toBeVisible());
    for (const name of [/알파/, /베타/, /감마/]) {
      expect(within(dialog).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false');
    }

    // (b) 검색 결과가 1건이면 안내 문구가 바뀌고, 입력한 검색어가 서버 쿼리로 그대로 나간다
    await user.type(search(dialog), '알파');
    await waitFor(() => expect(within(dialog).getAllByRole('status').some((s) => s.textContent === '전체 1건 중 1건 표시')).toBe(true));
    expect(requests.map((r) => r.search)).toContain('알파');

    // (c) 검색어가 걸린 0건은 SearchNoResult 가 안내·낭독하고, 건수 status 는 같은 안내를 두 번 읽지 않게 문구를 비운다(WD-1521)
    await user.clear(search(dialog));
    await user.type(search(dialog), '없는이름');
    expect(await within(dialog).findByRole('button', { name: '검색 초기화' })).toBeVisible();
    await waitFor(() =>
      expect(within(dialog).getAllByRole('status').some((s) => s.textContent?.startsWith("'없는이름'에 대한 결과가 없습니다."))).toBe(true),
    );
    expect(within(dialog).getAllByRole('status').some((s) => s.textContent?.includes('표시할 차트가 0건입니다.'))).toBe(false);
  });
});

describe('차트 추가 대화상자 — 목록 조회 실패 (WD-1267)', () => {
  it('목록 조회 500 이면 사유와 「다시 시도」를 보이고 0건이라 말하지 않으며, 사유 없는 500 은 기본 문구를 쓴다', async () => {
    let reason: object = { message: '차트 저장소 점검 중' };
    const { user, dialog } = await openAddDialog({ charts: () => fail(500, reason) });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('차트 저장소 점검 중');
    expect(within(dialog).getByRole('button', { name: '다시 시도' })).toBeVisible();
    expect(within(dialog).queryByText('차트가 없습니다.')).toBeNull();
    expect(within(dialog).queryByText('표시할 차트가 0건입니다.')).toBeNull();

    // 사유 없는 500 — 기본 문구. 검색어로 새 쿼리 키를 만들어 확인한다
    reason = {};
    await user.type(search(dialog), 'y');
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('차트 목록을 불러오지 못했습니다.'));
  });

  it('첫 조회 실패 뒤 닫았다 다시 열면 옛 실패 대신 새로 불러온 목록이 뜬다 — 다시 열린 순간 옛 실패 블록이 없다', async () => {
    let failing = true;
    let calls = 0;
    const gate = createGate();
    const { user, dialog, open } = await openAddDialog({
      charts: async () => {
        calls += 1;
        if (failing) return fail(500, { message: '일시 오류' });
        await gate.promise;
        return createPageResponse([createChartListItem({ id: 1, name: '알파' })]);
      },
    });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('일시 오류');
    const failedCalls = calls;

    failing = false;
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const reopened = await open();

    // 다시 여는 순간(새 조회는 gate 로 붙잡힌 채 진행 중) 옛 실패 블록·「다시 시도」를 보이지 않는다
    await waitFor(() => expect(calls).toBeGreaterThan(failedCalls));
    expect(within(reopened).queryByRole('alert')).toBeNull();
    expect(within(reopened).queryByRole('button', { name: '다시 시도' })).toBeNull();
    gate.release();
    expect(await within(reopened).findByRole('button', { name: /알파/ })).toBeVisible();
    expect(within(reopened).queryByRole('alert')).toBeNull();
  });

  it('403 은 권한 안내(status)만, 400 은 「다시 시도」 없이 사유만 보인다', async () => {
    let mode: 403 | 400 = 403;
    const { user, dialog, open } = await openAddDialog({
      charts: () => (mode === 403 ? fail(403, { message: '금지' }) : fail(400, { message: '잘못된 검색 조건' })),
    });

    const status = await within(dialog).findByText('차트 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.');
    expect(status.closest('[role="status"]')).not.toBeNull();
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();

    mode = 400;
    const reopened = await closeAndReopen(user, dialog, open, 'cancel');
    // 같은 쿼리 키(403)가 캐시돼 있을 수 있어 검색어로 새 키를 만든다
    await user.type(search(reopened), 'x');
    await waitFor(() => expect(within(reopened).getByRole('alert')).toHaveTextContent('잘못된 검색 조건'));
    expect(within(reopened).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('목록을 받은 뒤 검색이 실패하면 앞 목록 대신 실패 안내를 보인다', async () => {
    const { user, dialog } = await openAddDialog({
      charts: ({ search: q }) => (q ? fail(500, { message: '검색 실패' }) : createPageResponse(ALL)),
    });
    await waitFor(() => expect(within(dialog).getAllByRole('status').some((s) => s.textContent === '전체 3건 중 3건 표시')).toBe(true));

    await user.type(search(dialog), '알');
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('검색 실패'));
    expect(within(dialog).queryByRole('button', { name: /알파/ })).toBeNull();
    expect(within(dialog).queryByText('표시할 차트가 0건입니다.')).toBeNull();
  });
});

describe('차트 추가 대화상자 — 「더 보기」 실패 (WD-1277)', () => {
  /** 첫 쪽(21건 중 1건)은 늘 성공, 다음 쪽은 next 가 정한 응답, 검색어가 있으면 별도 응답(감마) */
  function pagedCharts(next: { current: () => Response | object }): ChartsRule {
    return ({ search: q, page }) => {
      if (q) return createPageResponse([createChartListItem({ id: 3, name: '감마' })], { page: 0, size: 20 });
      if (page === 1) return next.current();
      return createPageResponse([createChartListItem({ id: 1, name: '알파' })], { page: 0, size: 20, totalElements: 21, totalPages: 2 });
    };
  }
  const failNext = (status: number, message: string) => ({ current: () => fail(status, { message }) });

  it('다음 쪽이 400 이면 사유만 보이고 「다시 시도」는 없으며 「더 보기」는 남는다', async () => {
    const { user, dialog } = await openAddDialog({ charts: pagedCharts(failNext(400, '잘못된 요청')) });
    await user.click(await within(dialog).findByRole('button', { name: '더 보기' }));

    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('잘못된 요청'));
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: '더 보기' })).toBeVisible();
  });

  it('실패 알림이 뜬 뒤 검색어를 바꾸면 알림이 사라지고 새 목록이 뜬다', async () => {
    const { user, dialog } = await openAddDialog({ charts: pagedCharts(failNext(500, '다음 페이지 점검 중')) });
    await user.click(await within(dialog).findByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('다음 페이지 점검 중'));

    await user.type(search(dialog), 'x');
    expect(await within(dialog).findByRole('button', { name: /감마/ })).toBeVisible();
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull());
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('실패 뒤 대화상자를 닫았다 다시 열면 옛 실패 알림을 다시 읽지 않는다', async () => {
    const { user, dialog, open } = await openAddDialog({ charts: pagedCharts(failNext(500, '다음 페이지 점검 중')) });
    await user.click(await within(dialog).findByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('다음 페이지 점검 중'));

    const reopened = await closeAndReopen(user, dialog, open, 'esc');
    expect(await within(reopened).findByRole('button', { name: /알파/ })).toBeVisible();
    expect(within(reopened).queryByRole('alert')).toBeNull();
    expect(within(reopened).queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(within(reopened).getByRole('button', { name: '더 보기' })).toBeVisible();
  });

  it('검색어를 바꾼 채 닫았다 다시 열어도 빈 검색어 목록의 옛 실패 알림을 다시 읽지 않는다', async () => {
    const { user, dialog, open } = await openAddDialog({ charts: pagedCharts(failNext(500, '다음 페이지 점검 중')) });
    await user.click(await within(dialog).findByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('다음 페이지 점검 중'));

    // 검색어를 바꿔 다른 쿼리로 간 채 닫는다 — 다시 열면 검색어가 비워져 실패했던 쿼리로 돌아온다
    await user.type(search(dialog), 'x');
    expect(await within(dialog).findByRole('button', { name: /감마/ })).toBeVisible();
    const reopened = await closeAndReopen(user, dialog, open, 'esc');

    expect(await within(reopened).findByRole('button', { name: /알파/ })).toBeVisible();
    expect(within(reopened).queryByRole('alert')).toBeNull();
    expect(within(reopened).getByRole('button', { name: '더 보기' })).toBeVisible();
  });
});

