/**
 * 차트 → 「대시보드에 추가」 대화상자 vitest (WD-1437) — E2E chart-add-to-dashboard.spec.ts 를 happy-dom + MSW 로 옮긴 것.
 * 화면은 차트 빌더(저장된 차트 id 1)이고, 대화상자를 열어 대시보드를 고르거나 새로 만들어 위젯을 넣는다.
 * 기존 chart-builder-add-dialog.loading/.navigate-error.test.tsx(사용자 로딩 판정·이동 예외)는 대화상자 단독 시험이라 겹치지 않는다.
 * 요청 없음은 expectNoRequest 로 늦은 요청까지 본다. 시계(page.clock)로 하던 재조회 실패는 queryClient.invalidateQueries 로 같은 상태(캐시 있는 채 조회 실패)를 만든다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Link, Route, Routes } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';

import { DASHBOARD_LIST_KEY } from '@/hooks/queries/useAnalytics';
import { installPopstateGuardInterceptor } from '@/lib/unsaved-changes-guard-registry';

import {
  createChart,
  createDashboard,
  createDashboardListItem,
  createWidget,
} from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import {
  API,
  chartBuilderHandlers,
  createGate,
  expectNoRequest,
  renderAnalytics,
} from './analyticsTest.test-helpers';
import ChartBuilderPage from './ChartBuilderPage';

const LIST_PATH = '/analytics/dashboards';
const GUARD_TEXT = '저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?';

/** 같은 화면 안에서 차트 사이를 오가는 링크 — 빌더로 들어오는 앞 화면·다른 차트 전환을 만든다 */
function Nav() {
  return (
    <nav>
      <Link to="/analytics/charts/1">차트1로</Link>
      <Link to="/analytics/charts/2">차트2로</Link>
    </nav>
  );
}

/** 차트 빌더 화면을 그린다 — 시작 주소·핸들러를 받는다. 대시보드 목록·상세·위젯 POST 는 시험이 handlers 로 준다 */
function renderBuilder(opts: { start?: string; handlers: Parameters<typeof renderAnalytics>[1]['handlers'] }) {
  return renderAnalytics(
    <>
      <Nav />
      <Routes>
        <Route path="/analytics/charts" element={<div>차트 목록 화면</div>} />
        <Route path="/analytics/charts/:id" element={<ChartBuilderPage />} />
        <Route path="*" element={<div>다른 화면</div>} />
      </Routes>
    </>,
    {
      path: opts.start ?? '/analytics/charts/1',
      handlers: [
        ...(opts.handlers ?? []),
        ...chartBuilderHandlers({ chart: createChart({ id: 1, chartType: 'BAR' }) }),
        http.get(API + '/analytics/charts/2', () => HttpResponse.json(createChart({ id: 2, name: '차트 B', chartType: 'BAR' }))),
      ],
    },
  );
}

type View = ReturnType<typeof renderBuilder>;

/** 대시보드 목록 GET */
const listHandler = (items: ReturnType<typeof createDashboardListItem>[]) =>
  http.get(API + '/analytics/dashboards', () => HttpResponse.json(createPageResponse(items)));

/** 대시보드 상세 GET — 추가 때 기존 위젯 맨 아래를 읽는다 */
const detailHandler = (id: number, widgets: ReturnType<typeof createWidget>[] = [], name = '영업 대시보드') =>
  http.get(API + '/analytics/dashboards/' + id, () => HttpResponse.json(createDashboard({ id, name, widgets })));

/**
 * 위젯 추가 POST 를 기록하는 핸들러. 서버(AddWidgetRequest @Max 240)처럼 상한을 넘으면 거부한다.
 * gate 가 있으면 그 문이 열릴 때까지 응답을 붙잡는다 — captureRequests 의 respond 는 비동기를 기다리지 않아 직접 쓴다
 */
function widgetPost(id: number, opts: { status?: number; gate?: ReturnType<typeof createGate> } = {}) {
  const calls: { url: URL; body: unknown }[] = [];
  const handler = http.post(API + LIST_PATH + '/' + id + '/widgets', async ({ request }) => {
    const body = (await request.json()) as { positionY: number };
    calls.push({ url: new URL(request.url), body });
    if (opts.gate) await opts.gate.promise;
    if (body.positionY > 240) return HttpResponse.json({ message: '행 위치(positionY)는 240 이하여야 합니다.' }, { status: 400 });
    if (opts.status && opts.status !== 200) return HttpResponse.json({ message: '서버 오류' }, { status: opts.status });
    return HttpResponse.json(createWidget({ id: 999 }));
  });
  return { handler, calls };
}

/** 「대시보드에 추가」 대화상자를 연다 */
async function openDialog(user: View['user']) {
  await screen.findByRole('heading', { name: '테스트 차트' });
  await user.click(screen.getByRole('button', { name: '대시보드에 추가' }));
  return screen.findByRole('dialog');
}
const addButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '추가' });
const pick = async (user: View['user'], dialog: HTMLElement, name: RegExp | string) =>
  user.click(await within(dialog).findByRole('button', { name }));

const sales = createDashboardListItem({ id: 10, name: '영업 대시보드' });
const finance = createDashboardListItem({ id: 11, name: '재무 대시보드' });

describe('차트 — 대시보드에 추가 단축 액션 (#97)', () => {
  it('차트 빌더 헤더의 「대시보드에 추가」 → 대화상자 → 위젯 추가(기존 위젯 바로 아래) → 대시보드 이동', async () => {
    const widget = widgetPost(10);
    const { user, location } = renderBuilder({
      handlers: [listHandler([sales, finance]), detailHandler(10, [createWidget({ id: 1, positionY: 4, height: 4 })]), widget.handler],
    });
    const dialog = await openDialog(user);
    expect(await within(dialog).findByText('영업 대시보드')).toBeInTheDocument();
    expect(within(dialog).getByText('재무 대시보드')).toBeInTheDocument();

    await pick(user, dialog, /영업 대시보드/);
    await user.click(addButton(dialog));

    await waitFor(() => expect(widget.calls).toHaveLength(1));
    expect(widget.calls[0].body).toMatchObject({ chartId: 1, positionY: 8, width: 6, height: 4 });
    await waitFor(() => expect(location()).toBe('/analytics/dashboards/10'));
  });
});

/** 만들기 전 빈 목록·만든 뒤 새 대시보드를 돌려주는 목록·만들기 핸들러(E2E mockCreatableList) */
const createdListItem = createDashboardListItem({ id: 77, name: '첫 대시보드', widgetCount: 0 });
const createdDetail = createDashboard({ id: 77, name: '첫 대시보드', widgets: [] });
function creatableList(opts: { failAfterCreate?: boolean; hold?: ReturnType<typeof createGate> } = {}) {
  const state = { created: false, listGetsAfterCreate: 0, fail: false, createBodies: [] as unknown[] };
  const handlers = [
    http.post(API + '/analytics/dashboards', async ({ request }) => {
      state.createBodies.push(await request.json());
      state.created = true;
      return HttpResponse.json(createdDetail, { status: 201 });
    }),
    http.get(API + '/analytics/dashboards', async () => {
      if (state.created) {
        state.listGetsAfterCreate++;
        if (opts.hold) await opts.hold.promise;
        if (opts.failAfterCreate) return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
      }
      if (state.fail) return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
      return HttpResponse.json(createPageResponse(state.created ? [createdListItem, finance] : []));
    }),
  ];
  return { state, handlers };
}
const nameInput = () => screen.getByLabelText(/새 대시보드 이름/);
const createAndAddButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '만들고 추가' });
const widget77Fail = (message: string, status: number) =>
  http.post(API + '/analytics/dashboards/77/widgets', () => HttpResponse.json({ message }, { status }));

describe('차트 — 오프라인에서 대시보드에 추가 (WD-1901)', () => {
  it('바로 실패를 알리고 대화상자·선택이 남으며, 연결 뒤에도 위젯을 넣지 않는다', async () => {
    const widget = widgetPost(10);
    const { user, location } = renderBuilder({ handlers: [listHandler([sales]), detailHandler(10), widget.handler] });
    const dialog = await openDialog(user);
    await pick(user, dialog, /영업 대시보드/);
    try {
      act(() => onlineManager.setOnline(false));
      await user.click(addButton(dialog));

      expect(await screen.findByText('대시보드에 차트 추가 실패')).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /영업 대시보드/ })).toHaveAttribute('aria-pressed', 'true');
      act(() => onlineManager.setOnline(true));
      // 멈춰 있던 조회가 되살아나 저장을 잇지 않아야 한다
      await expectNoRequest(widget.calls);
      expect(location()).toBe('/analytics/charts/1');

      await user.click(within(dialog).getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });
});

describe('대시보드가 없을 때 만들고 추가 (WD-1076)', () => {
  /** 만들기 입력이 있는 빈 목록 상태로 대화상자를 연다 */
  async function openEmpty(handlers: Parameters<typeof renderBuilder>[0]['handlers']) {
    const view = renderBuilder({ handlers });
    const dialog = await openDialog(view.user);
    await within(dialog).findByLabelText(/새 대시보드 이름/);
    return { ...view, dialog };
  }
  /** 이름을 넣고 「만들고 추가」를 누른다 */
  async function submitName(view: { user: View['user']; dialog: HTMLElement }, name: string) {
    await view.user.click(nameInput());
    await view.user.paste(name);
    await view.user.click(createAndAddButton(view.dialog));
  }
  const toastOf = (re: RegExp) => screen.findByText(re);

  it('이름을 넣고 만들고 추가하면 대시보드를 만들고 차트를 넣어 이동한다', async () => {
    const list = creatableList();
    const widget = widgetPost(77);
    const view = await openEmpty([...list.handlers, widget.handler, detailHandler(77, [], '첫 대시보드')]);
    expect(screen.getByText('아직 대시보드가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('새 대시보드를 만들어 이 차트를 넣으세요.')).toBeInTheDocument();
    await submitName(view, '  첫 대시보드  ');

    await waitFor(() => expect(view.location()).toBe('/analytics/dashboards/77'));
    expect(list.state.createBodies).toEqual([{ name: '첫 대시보드', isShared: false }]);
    expect(widget.calls[0].body).toMatchObject({ chartId: 1, positionX: 0, positionY: 0, width: 6, height: 4 });
    expect(await screen.findByText("'첫 대시보드' 대시보드를 만들고 차트를 추가했습니다.")).toBeInTheDocument();
  });

  it('공백만이면 만들고 추가가 꺼진다 — 만들기 요청이 없다', async () => {
    const list = creatableList();
    const view = await openEmpty(list.handlers);
    await view.user.click(nameInput());
    await view.user.paste('   ');
    expect(createAndAddButton(view.dialog)).toBeDisabled();
    await expectNoRequest(list.state.createBodies);
    expect(list.state.createBodies).toHaveLength(0);
  });

  it('이름이 중복이면 입력 아래 서버 문구를 보이고 위젯을 넣지 않는다', async () => {
    const widget = widgetPost(77);
    const view = await openEmpty([
      listHandler([]),
      http.post(API + '/analytics/dashboards', () =>
        HttpResponse.json({ code: 'DUPLICATE_NAME', message: '이미 같은 이름의 대시보드가 있습니다.' }, { status: 409 }),
      ),
      widget.handler,
    ]);
    await submitName(view, '중복');

    const alert = await within(view.dialog).findByRole('alert');
    expect(alert).toHaveTextContent(/^이미 같은 이름의 대시보드가 있습니다\.$/);
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(widget.calls);
    expect(widget.calls).toHaveLength(0);

    await view.user.click(nameInput());
    await view.user.paste('2');
    expect(within(view.dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('만들기는 됐는데 위젯 추가가 실패하면 대화상자에 새 대시보드가 미리 선택돼 보이고 다시 추가할 수 있다', async () => {
    const list = creatableList();
    const widget = widgetPost(77, { status: 500 });
    const view = await openEmpty([...list.handlers, widget.handler, detailHandler(77, [], '첫 대시보드')]);
    await submitName(view, '첫 대시보드');

    const item = await within(view.dialog).findByRole('button', { name: /첫 대시보드/ });
    // 새 대시보드가 미리 선택되어 바로 「추가」를 다시 누를 수 있다
    expect(item).toHaveAttribute('aria-pressed', 'true');
    await view.user.click(addButton(view.dialog));
    await waitFor(() => expect(widget.calls).toHaveLength(2));
  });

  it('위젯 추가가 403 이면 서버 사유를 보이고 다시 누르라는 안내는 붙이지 않는다', async () => {
    const list = creatableList();
    const view = await openEmpty([...list.handlers, widget77Fail('이 대시보드를 수정할 권한이 없습니다.', 403)]);
    await submitName(view, '첫 대시보드');
    const toast = await toastOf(/대시보드를 만들었지만/);
    expect(toast.textContent).toContain('이 대시보드를 수정할 권한이 없습니다.');
    // 4xx 는 다시 눌러도 같은 결과라 재시도 안내가 없어야 한다
    expect(toast.textContent).not.toContain('「추가」를 다시 누르세요');
  });

  it('위젯 추가가 500 이면 서버 사유 뒤에 「추가」를 다시 누르라는 안내를 붙인다', async () => {
    const list = creatableList();
    const view = await openEmpty([...list.handlers, widget77Fail('데이터 저장소 응답 지연', 500)]);
    await submitName(view, '첫 대시보드');
    const toast = await toastOf(/대시보드를 만들었지만/);
    expect(toast.textContent).toContain('데이터 저장소 응답 지연. 「추가」를 다시 누르세요');
  });

  it('만들고 추가가 진행 중이면 목록 화면으로 바뀌지 않아 중복 추가를 못 한다', async () => {
    const list = creatableList();
    const gate = createGate();
    const widget = widgetPost(77, { gate });
    const view = await openEmpty([...list.handlers, widget.handler, detailHandler(77, [], '첫 대시보드')]);
    await submitName(view, '첫 대시보드');

    // 만들기 뒤 목록 재조회(GET)가 끝난 뒤에도 만들고 추가 화면이 유지되어야 한다
    await waitFor(() => expect(list.state.listGetsAfterCreate).toBeGreaterThanOrEqual(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(createAndAddButton(view.dialog)).toBeDisabled();
    expect(within(view.dialog).queryByRole('button', { name: '추가' })).not.toBeInTheDocument();
    expect(within(view.dialog).queryByRole('button', { name: /첫 대시보드/ })).not.toBeInTheDocument();

    gate.release();
    await waitFor(() => expect(view.location()).toBe('/analytics/dashboards/77'));
  });

  it('남이 공유한 대시보드만 있으면 만들기 입력이 보인다', async () => {
    const view = renderBuilder({
      handlers: [listHandler([createDashboardListItem({ id: 5, name: '남의 대시보드', createdBy: 999, isShared: true })])],
    });
    await openDialog(view.user);
    expect(await screen.findByLabelText(/새 대시보드 이름/)).toBeInTheDocument();
  });

  it('목록 조회가 실패하면 만들기 입력이 보이지 않는다', async () => {
    const view = renderBuilder({
      handlers: [http.get(API + '/analytics/dashboards', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))],
    });
    await openDialog(view.user);
    expect(await screen.findByText('대시보드 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByLabelText(/새 대시보드 이름/)).not.toBeInTheDocument();
  });

  it('위젯 추가가 빨리 실패하고 목록 재조회도 실패하면 만든 대시보드가 목록에 남고 재시도할 수 있다', async () => {
    // 만든 뒤 목록 재조회는 전부 실패한다 — 만든 결과는 씨앗으로 목록에 남아야 한다(재조회 성공에 기대지 않는다)
    const list = creatableList({ failAfterCreate: true });
    let attempts = 0;
    const view = await openEmpty([
      ...list.handlers,
      http.post(API + '/analytics/dashboards/77/widgets', () => {
        attempts += 1;
        return attempts === 1 ? HttpResponse.json({ message: '서버 오류' }, { status: 500 }) : HttpResponse.json(createWidget({ id: 1 }));
      }),
      detailHandler(77, [], '첫 대시보드'),
    ]);
    await submitName(view, '첫 대시보드');

    const item = await within(view.dialog).findByRole('button', { name: /첫 대시보드/ });
    expect(item).toHaveAttribute('aria-pressed', 'true');
    // 만들기 입력칸은 없다 — 남은 게 없는 빈 칸에 같은 이름을 넣으면 409 가 난다
    expect(within(view.dialog).queryByLabelText(/새 대시보드 이름/)).not.toBeInTheDocument();
    expect(await screen.findByText(/대시보드를 만들었지만 차트를 추가하지 못했습니다/)).toBeInTheDocument();

    // 그 항목을 다시 골라 「추가」를 누르면 위젯 POST 가 재시도돼 정상 응답으로 성공한다
    await view.user.click(item);
    await view.user.click(addButton(view.dialog));
    await waitFor(() => expect(view.location()).toBe('/analytics/dashboards/77'));
    expect(attempts).toBe(2);
  });

  it('위젯 추가가 실패해도 목록 재조회가 끝나기 전엔 만들기 상태가 유지되고, 끝나면 새 대시보드가 선택된 목록이 된다', async () => {
    const gate = createGate();
    const list = creatableList({ hold: gate });
    const view = await openEmpty([...list.handlers, widget77Fail('서버 오류', 500)]);
    await submitName(view, '첫 대시보드');

    // 위젯 실패 토스트가 떴고 재조회 GET 이 붙잡힌 상태 — 만들기는 아직 끝나지 않았다
    await toastOf(/대시보드를 만들었지만/);
    await waitFor(() => expect(list.state.listGetsAfterCreate).toBeGreaterThanOrEqual(1));
    expect(createAndAddButton(view.dialog)).toBeDisabled();
    expect(nameInput()).toHaveValue('첫 대시보드');
    expect(within(view.dialog).queryByRole('button', { name: /첫 대시보드/ })).not.toBeInTheDocument();

    // 재조회를 풀면 목록 화면으로 바뀌어 새 대시보드가 선택돼 있고 만들기 입력칸은 사라진다
    gate.release();
    const item = await within(view.dialog).findByRole('button', { name: /첫 대시보드/ });
    expect(item).toHaveAttribute('aria-pressed', 'true');
    expect(within(view.dialog).queryByLabelText(/새 대시보드 이름/)).not.toBeInTheDocument();
  });

  it('만들고 추가 진행 중에는 취소가 꺼지고 Escape 로 닫히지 않으며 이동도 일어나지 않는다', async () => {
    const list = creatableList();
    const gate = createGate();
    const view = await openEmpty([
      ...list.handlers,
      http.post(API + '/analytics/dashboards/77/widgets', async () => {
        await gate.promise;
        return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
      }),
    ]);
    await submitName(view, '첫 대시보드');
    await waitFor(() => expect(within(view.dialog).getByRole('button', { name: '취소' })).toBeDisabled());
    await view.user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(view.location()).toBe('/analytics/charts/1');
    gate.release();
  });

  it('성공하면 대시보드 목록을 다시 읽고, 씨앗과 재조회가 겹쳐도 항목이 한 번만 보인다', async () => {
    const list = creatableList();
    const view = await openEmpty([...list.handlers, widgetPost(77).handler, detailHandler(77, [], '첫 대시보드')]);
    await submitName(view, '첫 대시보드');
    await waitFor(() => expect(view.location()).toBe('/analytics/dashboards/77'));
    // 만들기 직후 재조회 1회 + 위젯 추가 뒤 재조회 — 만든 뒤 목록 GET 이 최소 1회는 있어야 한다
    expect(list.state.listGetsAfterCreate).toBeGreaterThanOrEqual(1);

    // 같은 문서 안에서 뒤로 가 다시 열어 목록 캐시(씨앗+재조회 결과)를 그대로 확인한다
    window.history.back();
    await waitFor(() => expect(view.location()).toBe('/analytics/charts/1'));
    const dialog = await openDialog(view.user);
    await within(dialog).findByRole('button', { name: /첫 대시보드/ });
    expect(within(dialog).getAllByRole('button', { name: /첫 대시보드/ })).toHaveLength(1);
  });

  it('방금 만든 대시보드 뒤 목록 재조회가 실패해 다른 대시보드를 누르면 「다시 시도」로 복구한다 (WD-1148 반려)', async () => {
    const list = creatableList();
    const view = await openEmpty([...list.handlers, widget77Fail('서버 오류', 500)]);
    await submitName(view, '첫 대시보드');
    const createdItem = await within(view.dialog).findByRole('button', { name: /첫 대시보드/ });
    expect(createdItem).toHaveAttribute('aria-pressed', 'true');

    // 목록 재조회가 실패하게 한다 — 방금 만든 대시보드가 선택된 동안은 오류 안내가 뜨지 않는다
    list.state.fail = true;
    await act(async () => {
      await view.queryClient.invalidateQueries({ queryKey: DASHBOARD_LIST_KEY });
    });
    expect(within(view.dialog).queryByRole('alert')).not.toBeInTheDocument();

    // 다른 대시보드를 누르면 오류 안내와 「다시 시도」가 뜨고, 목록은 그대로 보이며 「추가」는 꺼진다
    await view.user.click(within(view.dialog).getByRole('button', { name: /재무 대시보드/ }));
    expect(await within(view.dialog).findByRole('alert')).toHaveTextContent('대시보드 목록을 불러오지 못했습니다.');
    expect(within(view.dialog).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(createdItem).toBeInTheDocument();
    expect(addButton(view.dialog)).toBeDisabled();

    // 서버가 살아난 뒤 「다시 시도」 — 오류가 걷히고 「추가」가 다시 켜진다
    list.state.fail = false;
    await view.user.click(within(view.dialog).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(within(view.dialog).queryByRole('alert')).not.toBeInTheDocument());
    expect(addButton(view.dialog)).toBeEnabled();
  });
});

describe('대시보드에 추가 — 행 위치 계산 (WD-1076)', () => {
  /** 대상 대시보드 상세(위젯 목록 지정)를 두고 「추가」까지 눌러 위젯 요청 기록을 돌려준다 */
  async function addTo(widgets: ReturnType<typeof createWidget>[]) {
    const widget = widgetPost(10);
    const view = renderBuilder({ handlers: [listHandler([sales]), detailHandler(10, widgets), widget.handler] });
    const dialog = await openDialog(view.user);
    await pick(view.user, dialog, /영업 대시보드/);
    await view.user.click(addButton(dialog));
    return { ...view, widget, dialog };
  }
  const posY = (r: { widget: { calls: { body: unknown }[] } }) => (r.widget.calls[0].body as { positionY: number }).positionY;

  it('위젯이 없는 대시보드면 0 에 넣는다', async () => {
    const r = await addTo([]);
    await waitFor(() => expect(r.widget.calls).toHaveLength(1));
    expect(posY(r)).toBe(0);
    await waitFor(() => expect(r.location()).toBe('/analytics/dashboards/10'));
  });

  it('여러 위젯 중 가장 아래 끝(y+h)의 최댓값에 넣는다', async () => {
    const r = await addTo([
      createWidget({ id: 1, positionY: 0, height: 4 }),
      createWidget({ id: 2, positionY: 4, height: 6 }),
      createWidget({ id: 3, positionY: 2, height: 3 }),
    ]);
    await waitFor(() => expect(r.widget.calls).toHaveLength(1));
    expect(posY(r)).toBe(10);
  });

  it('아래 끝이 240 을 넘으면 위젯을 넣지 않고 안내한다', async () => {
    const r = await addTo([createWidget({ id: 1, positionY: 238, height: 6 })]); // 아래 끝 = 244 > 상한 240
    expect(
      await screen.findByText(
        '이 대시보드는 위젯을 둘 자리가 없습니다(마지막 행 244, 상한 240). 대시보드에서 위젯을 옮긴 뒤 다시 시도하세요.',
      ),
    ).toBeInTheDocument();
    // 요청이 하나도 나가지 않았어야 한다 — 자리가 없으면 겹쳐 넣지 않는다(WD-1106 ④)
    await expectNoRequest(r.widget.calls);
    expect(r.widget.calls).toHaveLength(0);
    expect(r.location()).toBe('/analytics/charts/1');
  });

  // 넘침만 막는다 — 정확히 상한(236+4=240)인 경계는 그대로 요청을 보내 240 으로 넣는다
  it('아래 끝이 정확히 240 이면 요청을 보내 240 으로 넣는다', async () => {
    const r = await addTo([createWidget({ id: 1, positionY: 236, height: 4 })]);
    await waitFor(() => expect(r.widget.calls).toHaveLength(1));
    expect(posY(r)).toBe(240);
    await waitFor(() => expect(r.location()).toBe('/analytics/dashboards/10'));
  });

  it('대시보드 상세 조회가 실패하면 추가하지 않고 오류를 보인다', async () => {
    const widget = widgetPost(10);
    const view = renderBuilder({
      handlers: [
        listHandler([sales]),
        http.get(API + '/analytics/dashboards/10', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
        widget.handler,
      ],
    });
    const dialog = await openDialog(view.user);
    await pick(view.user, dialog, /영업 대시보드/);
    await view.user.click(addButton(dialog));
    expect(await screen.findByText('서버 오류')).toBeInTheDocument();
    await expectNoRequest(widget.calls);
    expect(widget.calls).toHaveLength(0);
    expect(view.location()).toBe('/analytics/charts/1');
  });
});

describe('대시보드에 추가 — 진행 중 선택 변경·연속 클릭 (WD-1076)', () => {
  /** 대시보드 둘(10·20)을 두고 10 의 상세 응답을 gate 가 열릴 때까지 붙잡은 채 10 을 골라 둔다 */
  async function setup() {
    const gate = createGate();
    const widget10 = widgetPost(10);
    const widget20 = widgetPost(20);
    const view = renderBuilder({
      handlers: [
        listHandler([sales, createDashboardListItem({ id: 20, name: '재무 대시보드' })]),
        http.get(API + '/analytics/dashboards/10', async () => {
          await gate.promise;
          return HttpResponse.json(createDashboard({ id: 10, name: '영업 대시보드', widgets: [] }));
        }),
        detailHandler(20, [], '재무 대시보드'),
        widget10.handler,
        widget20.handler,
      ],
    });
    const dialog = await openDialog(view.user);
    await pick(view.user, dialog, /영업 대시보드/);
    return { ...view, dialog, gate, widget10, widget20 };
  }

  it('추가 진행 중에는 다른 대시보드를 고를 수 없고 처음 고른 대시보드에 넣고 이동한다', async () => {
    const r = await setup();
    await r.user.click(addButton(r.dialog));

    // 상세 조회를 기다리는 동안: 목록 선택·추가·취소가 꺼지고 Escape 로 닫히지 않는다
    await waitFor(() => expect(within(r.dialog).getByRole('button', { name: /재무 대시보드/ })).toBeDisabled());
    expect(addButton(r.dialog)).toBeDisabled();
    expect(within(r.dialog).getByRole('button', { name: '취소' })).toBeDisabled();
    await r.user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(r.dialog).getByRole('button', { name: /영업 대시보드/ })).toHaveAttribute('aria-pressed', 'true');

    r.gate.release();
    await waitFor(() => expect(r.location()).toBe('/analytics/dashboards/10'));
    expect(await screen.findByText("'영업 대시보드'에 차트가 추가되었습니다.")).toBeInTheDocument();
    expect(r.widget10.calls).toHaveLength(1);
    expect(r.widget20.calls).toHaveLength(0);
  });

  it('추가를 같은 순간 두 번 눌러도 위젯은 한 번만 들어간다', async () => {
    const r = await setup();
    // 다시 그려지기 전(같은 틱)에 두 번 눌러 버튼 꺼짐이 아닌 동기 잠금을 시험한다
    const btn = addButton(r.dialog);
    act(() => {
      btn.click();
      btn.click();
    });
    r.gate.release();
    await waitFor(() => expect(r.location()).toBe('/analytics/dashboards/10'));
    await expectNoRequest(r.widget10.calls);
    expect(r.widget10.calls).toHaveLength(1);
  });
});

describe('대시보드에 추가 — 떠난 뒤 이동 금지·미저장 변경 가드 (WD-1106)', () => {
  beforeAll(() => {
    // 브라우저 뒤로 가기를 가로채는 전역 인터셉터 — 앱은 부팅 때 한 번 설치한다. 가드가 등록된 화면에서만 동작한다
    installPopstateGuardInterceptor();
  });

  /** 차트 빌더 + 대시보드 목록(영업·10)·상세·위젯 POST. gate 가 있으면 위젯 응답을 그때까지 붙잡는다 */
  function setupBuilder(opts: { start?: string; gate?: ReturnType<typeof createGate> } = {}) {
    const widget = widgetPost(10, { gate: opts.gate });
    const view = renderBuilder({ start: opts.start, handlers: [listHandler([sales]), detailHandler(10), widget.handler] });
    return { ...view, widget };
  }
  const lineTypeButton = () => document.querySelector<HTMLElement>('button[aria-label="선 차트"]')!;

  /** 대화상자를 열어 영업 대시보드를 골라 둔다 */
  async function openAndPick(view: { user: View['user'] }) {
    const dialog = await openDialog(view.user);
    await pick(view.user, dialog, /영업 대시보드/);
    return dialog;
  }
  /** 미저장 변경이 있는 채 대시보드에 추가하고, 이동 확인(가드) 창에서 「취소」까지 한다 — 화면은 차트에 남고 「대시보드로 가기」 토스트가 뜬다 */
  async function openDirtyAddThenCancelGuard() {
    const view = setupBuilder();
    const dialog = await openAndPick(view);
    // 대화상자가 열린 채로 차트 설정을 바꿔 isDirty 를 켠다 — 모달 뒤라 이벤트를 직접 보낸다
    fireEvent.click(lineTypeButton());
    await screen.findByText('미저장 변경사항');
    await view.user.click(addButton(dialog));
    const guard = await screen.findByRole('alertdialog');
    expect(within(guard).getByText(GUARD_TEXT)).toBeInTheDocument();
    await view.user.click(within(guard).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(view.location()).toBe('/analytics/charts/1');
    return view;
  }

  it('추가 요청 도중 다른 화면으로 떠났으면 완료 뒤 대시보드로 끌려가지 않는다', async () => {
    const gate = createGate();
    const view = setupBuilder({ start: '/analytics/charts', gate });
    // 뒤로 갈 화면(목록)에서 링크로 빌더에 들어온다 — 컴포넌트만 언마운트돼 지연 응답이 살아 있는 창 안에서 이어지는 결함 상황
    await view.user.click(screen.getByRole('link', { name: '차트1로' }));
    const dialog = await openAndPick(view);
    await view.user.click(addButton(dialog));
    await waitFor(() => expect(view.widget.calls).toHaveLength(1));

    window.history.back();
    await waitFor(() => expect(view.location()).toBe('/analytics/charts'));
    gate.release();

    // 늦게 온 성공 응답이 처리돼(토스트) 떠난 화면에 남아야 한다 — 응답이 처리되지 않았다면 이 시험도 통과해 버리므로 토스트로 증명한다
    expect(await screen.findByText("'영업 대시보드'에 차트가 추가되었습니다.")).toBeInTheDocument();
    expect(view.location()).toBe('/analytics/charts');
  });

  it('추가 요청 도중 같은 화면에서 다른 차트로 바뀌었으면 완료 뒤 대시보드로 끌려가지 않는다 (WD-1148)', async () => {
    const gate = createGate();
    const view = setupBuilder({ start: '/analytics/charts/2', gate });
    await screen.findByRole('heading', { name: '차트 B' });
    // 차트 B 를 캐시에 담아 둔 채 차트 A 로 갔다가, 응답 전에 뒤로 가 차트 B 로 돌아온다 — 두 번째 전환은 로딩 없이 바로 그려진다
    await view.user.click(screen.getByRole('link', { name: '차트1로' }));
    const dialog = await openAndPick(view);
    await view.user.click(addButton(dialog));
    await waitFor(() => expect(view.widget.calls).toHaveLength(1));

    window.history.back();
    await waitFor(() => expect(view.location()).toBe('/analytics/charts/2'));
    await screen.findByRole('heading', { name: '차트 B' });

    gate.release();
    expect(await screen.findByText("'영업 대시보드'에 차트가 추가되었습니다.")).toBeInTheDocument();
    // 시작한 차트(A)가 아니므로 대시보드로 이동하지 않고 차트 B 에 남는다
    expect(view.location()).toBe('/analytics/charts/2');
  });

  it('기존 대시보드를 고른 채 목록 재조회가 실패하면 오류 안내가 보인다 (WD-1148)', async () => {
    let fail = false;
    const view = renderBuilder({
      handlers: [
        http.get(API + '/analytics/dashboards', () =>
          fail ? HttpResponse.json({ message: '서버 오류' }, { status: 500 }) : HttpResponse.json(createPageResponse([sales])),
        ),
      ],
    });
    const dialog = await openDialog(view.user);
    await pick(view.user, dialog, /영업 대시보드/);
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();

    // 기존 대시보드를 고른 채 재조회가 실패하게 한다 — 방금 만든 대시보드가 아니므로 선택이 있어도 오류 안내를 감추면 안 된다(#737, WD-1148)
    fail = true;
    await act(async () => {
      await view.queryClient.invalidateQueries({ queryKey: DASHBOARD_LIST_KEY });
    });
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('대시보드 목록을 불러오지 못했습니다.');
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // 캐시된 목록은 그대로 보이고, 오류 안내로 가려진 동안에는 보이지 않는 선택에 추가하지 못하게 「추가」가 꺼진다
    expect(within(dialog).getByText('영업 대시보드')).toBeInTheDocument();
    expect(addButton(dialog)).toBeDisabled();
  });

  it('미저장 변경이 있으면 추가 성공 뒤 이동도 「저장하지 않은 변경사항」 확인을 지난다', async () => {
    const view = setupBuilder();
    const dialog = await openAndPick(view);
    fireEvent.click(lineTypeButton());
    await screen.findByText('미저장 변경사항');
    await view.user.click(addButton(dialog));

    // 요청은 정확히 1회, 이동은 가드가 막아 아직 차트 화면에 남는다
    await waitFor(() => expect(view.widget.calls).toHaveLength(1));
    const guard = await screen.findByRole('alertdialog');
    expect(within(guard).getByText(GUARD_TEXT)).toBeInTheDocument();
    expect(view.location()).toBe('/analytics/charts/1');

    // 「취소」를 눌러도 이동하지 않고 요청은 그대로 1회여야 한다
    await view.user.click(within(guard).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(view.location()).toBe('/analytics/charts/1');
    expect(view.widget.calls).toHaveLength(1);

    // 다시 떠나기를 시도(← 목록)하면 확인 창이 또 뜨고, 「이탈」은 실제로 이동한다 — 요청은 끝까지 1회
    await view.user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    const second = await screen.findByRole('alertdialog');
    expect(within(second).getByText(GUARD_TEXT)).toBeInTheDocument();
    await view.user.click(within(second).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/analytics/charts'));
    expect(view.widget.calls).toHaveLength(1);
  });

  it('미저장 변경이 있어 이동이 취소되면 「대시보드로 가기」 토스트가 뜨고, 누르면 확인 뒤 대시보드로 간다 (WD-1148)', async () => {
    const view = await openDirtyAddThenCancelGuard();
    // 추가는 이미 끝났으므로 대시보드로 가는 길을 토스트 버튼으로 다시 열어 준다
    await view.user.click(await screen.findByRole('button', { name: '대시보드로 가기' }));

    // 아직 미저장 변경이 있어 확인 창이 다시 뜬다 — 「이탈」 하면 대시보드로 간다
    const second = await screen.findByRole('alertdialog');
    expect(within(second).getByText(GUARD_TEXT)).toBeInTheDocument();
    await view.user.click(within(second).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/analytics/dashboards/10'));
  });

  it('클릭 때는 깨끗했다가 응답 전에 고쳐도 가드 취소 뒤 「대시보드로 가기」 토스트가 뜬다 (WD-1148 반려)', async () => {
    const gate = createGate();
    const view = setupBuilder({ gate });
    const dialog = await openAndPick(view);
    await view.user.click(addButton(dialog));
    await waitFor(() => expect(view.widget.calls).toHaveLength(1));

    // 요청이 나간 뒤에 차트 설정을 고쳐 dirty 로 만든다
    fireEvent.click(lineTypeButton());
    await screen.findByText('미저장 변경사항');
    gate.release();

    const guard = await screen.findByRole('alertdialog');
    expect(within(guard).getByText(GUARD_TEXT)).toBeInTheDocument();
    await view.user.click(within(guard).getByRole('button', { name: '취소' }));
    expect(view.location()).toBe('/analytics/charts/1');
    expect(await screen.findByRole('button', { name: '대시보드로 가기' })).toBeInTheDocument();
  });

  it('「대시보드로 가기」 토스트는 차트 화면을 떠나면 사라진다 (WD-1148 리뷰)', async () => {
    const view = await openDirtyAddThenCancelGuard();
    expect(await screen.findByText('대시보드에 추가했습니다.')).toBeInTheDocument();

    // 토스트를 누르지 않고 다른 화면으로 떠난다(이탈 확인)
    await view.user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/analytics/charts'));

    // 떠난 뒤에도 남은 토스트를 누르면 낡은 상태로 가드를 건너뛰고 이동하므로 토스트 자체가 없어야 한다.
    // 토스트 자체 만료(약 4초)까지 기다리면 결함이 있어도 통과하므로 1초만 기다린다. 닫히는 중(data-removed)인 것은 제외하고 센다
    const live = () =>
      Array.from(document.querySelectorAll('[data-sonner-toast]:not([data-removed="true"])')).filter((el) =>
        el.textContent?.includes('대시보드에 추가했습니다.'),
      );
    await waitFor(() => expect(live()).toHaveLength(0), { timeout: 1000 });
  });

  it('대시보드 이동이 아닌 가드 취소에는 「대시보드로 가기」 토스트가 없다 (WD-1148)', async () => {
    const view = setupBuilder();
    await screen.findByRole('heading', { name: '테스트 차트' });
    await view.user.click(lineTypeButton());
    await screen.findByText('미저장 변경사항');
    await view.user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    const guard = await screen.findByRole('alertdialog');
    await view.user.click(within(guard).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(view.location()).toBe('/analytics/charts/1');
    // 주소도 화면도 그대로다 — 기다릴 새 화면이 없고, 가드 창이 닫힌 것은 위에서 확인했다 (WD-1663)
    expect(screen.queryByRole('button', { name: '대시보드로 가기' })).not.toBeInTheDocument();
  });

  /**
   * (WD-1166) 차트 목록 → 차트 빌더로 들어와(뒤로 갈 기록을 만들고) 추가 요청을 붙잡아 둔 채 차트 설정을 고치고,
   * 브라우저 뒤로가기로 가드 확인 창을 연 뒤 추가 응답을 풀어 준다. 창은 뒤로가기가 연 것 하나여야 한다.
   */
  async function openBackGuardThenReleaseAdd() {
    const gate = createGate();
    const view = setupBuilder({ start: '/analytics/charts', gate });
    await view.user.click(screen.getByRole('link', { name: '차트1로' }));
    const dialog = await openAndPick(view);
    await view.user.click(addButton(dialog));
    await waitFor(() => expect(view.widget.calls).toHaveLength(1));
    fireEvent.click(lineTypeButton());
    await screen.findByText('미저장 변경사항');

    // 브라우저 뒤로가기 — 가드가 막아 URL 이 복원되고 확인 창이 열린다
    window.history.back();
    const guard = await screen.findByRole('alertdialog');
    expect(within(guard).getByText(GUARD_TEXT)).toBeInTheDocument();
    await waitFor(() => expect(view.location()).toBe('/analytics/charts/1'));
    gate.release();
    // 추가 응답이 처리될 때까지 기다린다 — 토스트가 보이면 이동 요청은 끝났다
    expect(await screen.findByText(/에 차트가 추가되었습니다/)).toBeInTheDocument();
    // 추가 완료의 이동 요청은 열린 창의 대상을 바꾸지 않고 창도 늘리지 않는다
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    return { ...view, guard };
  }

  it('뒤로가기 확인 창이 열린 중 추가가 끝나도 「이탈」은 대시보드가 아니라 뒤로 간다 (WD-1166)', async () => {
    const view = await openBackGuardThenReleaseAdd();
    await view.user.click(within(view.guard).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/analytics/charts'));
    expect(view.location()).not.toMatch(/dashboards\/10/);
  });

  it('뒤로가기 확인 창이 열린 중 추가가 끝나고 「취소」하면 「대시보드로 가기」 토스트가 뜬다 (WD-1166)', async () => {
    const view = await openBackGuardThenReleaseAdd();
    await view.user.click(within(view.guard).getByRole('button', { name: '취소' }));
    expect(view.location()).toBe('/analytics/charts/1');
    expect(await screen.findByRole('button', { name: '대시보드로 가기' })).toBeInTheDocument();
  });
});
