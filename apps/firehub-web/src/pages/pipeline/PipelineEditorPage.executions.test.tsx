/**
 * 파이프라인 편집기 — 실행 이력 탭 화면 시험(WD-1439). 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-execution-history-paging.spec.ts (WD-532 — 한 페이지 20건·총 건수·page 파라미터·페이지 나눔 숨김·빈 페이지면 마지막 페이지로)
 *  - pipeline-execution-history-refresh.spec.ts (WD-1194·WD-1203 — 보는 동안의 30초 주기 재조회, 5초 주기, 404·500 에서의 멈춤과 「최신이 아닐 수 있음」 배너)
 *  - pipeline-execution-history-row-click.spec.ts 의 일반 클릭 이동·링크 가운데 클릭(WD-1290)
 *  - pipeline-execution-cancel.spec.ts 의 실행 이력 행 쪽(WD-153·WD-1441 — 진행 중 행에만 취소 버튼, 확인 창, 비활성 버튼 클릭이 행 이동으로 번지지 않음)
 * 편집기 페이지를 실제 라우터(앱과 같은 두 주소)·MSW 위에 올린다. 주기 재조회는 setInterval 만 가짜 타이머로 바꿔 시계를 앞당긴다(실제 5·30초를 기다리지 않는다).
 * E2E 에 남긴 것: 칸 글자 끌어 고르기·Shift 클릭(@input)·Ctrl/가운데 클릭이 여는 실제 새 탭(@platform),
 *   표 스크롤 영역 높이·배너가 표 위에 놓임(@layout), 취소 버튼 칸의 커서 모양(@layout), 비활성 버튼 좌표 클릭(@input).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PipelineExecutionResponse } from '@/types/pipeline';

import { createExecution, createExecutionDetail } from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import PipelineEditorPage from './PipelineEditorPage';
import {
  advance,
  API,
  createGate,
  errorResponse,
  executionListHandler,
  expectNoNewRequests,
  expectNoRequest,
  fakeIntervals,
  middleClick,
  openExecutionsTab,
  renderEditorRoutes,
  settled,
} from './pipelineTest.test-helpers';

/** 어느 실행 id 의 상세든 돌려주는 핸들러 — 행을 눌러 상세로 옮겨 가는 시험이 상세 조회에서 막히지 않게 한다 */
const anyDetailHandler = http.get(API + '/pipelines/1/executions/:execId', ({ params }) =>
  HttpResponse.json(createExecutionDetail({ id: Number(params.execId), pipelineId: 1 })),
);

/** 실행 번호 링크(이름이 번호 그대로) */
const idLink = (id: number) => screen.findByRole('link', { name: String(id) });

/** id 칸이 id 인 표 행 */
function rowOf(id: number): HTMLElement {
  const found = screen.getAllByRole('row').find((row) => within(row).queryByRole('cell', { name: String(id) }));
  expect(found, '실행 #' + id + ' 행').toBeDefined();
  return found as HTMLElement;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ───────── pipeline-execution-history-paging.spec ─────────

const TOTAL = 45;
const SIZE = 20;

/** 최신순 실행 id — 1페이지는 45..26, 2페이지는 25..6, 3페이지는 5..1 */
function pageOf(page: number, total = TOTAL) {
  const ids = Array.from({ length: total }, (_, i) => total - i).slice(page * SIZE, (page + 1) * SIZE);
  return createPageResponse(
    ids.map((id) => createExecution({ id, pipelineId: 1 })),
    { page, size: SIZE, totalElements: total },
  );
}

describe('편집기 실행 이력 — 페이지 나눔 (pipeline-execution-history-paging.spec, WD-532)', () => {
  it('한 페이지 20건만 그리고 총 건수를 보이며, 다음 페이지는 page 파라미터로 요청한다', async () => {
    const list = executionListHandler((p) => pageOf(p));
    const { user } = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await openExecutionsTab(user);

    // 머리글 1행 + 데이터 20행 — 45건 전부가 아니다
    expect(await idLink(45)).toBeVisible();
    expect(screen.getAllByRole('row')).toHaveLength(1 + SIZE);
    expect(screen.getByText('총 ' + TOTAL + '건 중 1-' + SIZE)).toBeVisible();
    expect(list.calls[0].searchParams.get('page')).toBe('0');
    expect(list.calls[0].searchParams.get('size')).toBe(String(SIZE));

    // 2페이지로 넘기면 page=1 로 요청하고 그 페이지의 실행을 그린다
    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    expect(await idLink(25)).toBeVisible();
    expect(screen.queryByRole('link', { name: '45' })).toBeNull();
    expect(list.calls.some((c) => c.searchParams.get('page') === '1' && c.searchParams.get('size') === String(SIZE))).toBe(true);

    // 마지막 페이지는 남은 5건
    await user.click(screen.getByRole('button', { name: '3 페이지' }));
    expect(await idLink(1)).toBeVisible();
    expect(screen.getAllByRole('row')).toHaveLength(1 + 5);
  });

  it('실행이 한 페이지 안이면 페이지 나눔을 그리지 않는다', async () => {
    // 기본 목: 실행 2건
    const { user } = renderEditorRoutes(PipelineEditorPage, { handlers: [], readPipelineId: 1 });
    await openExecutionsTab(user);
    expect(await idLink(2)).toBeVisible();

    expect(screen.getAllByRole('row')).toHaveLength(3);
    expect(screen.queryByRole('navigation', { name: '페이지네이션' })).toBeNull();
  });

  it('보던 페이지가 비면(이력이 줄어듦) 마지막 페이지로 옮긴다', async () => {
    // 처음에는 45건(3페이지), 3페이지를 연 뒤에는 이력이 22건(2페이지)으로 줄어 3페이지가 빈 응답이 된다.
    let shrunk = false;
    const list = executionListHandler((p) => pageOf(p, shrunk ? 22 : TOTAL));
    const { user } = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await openExecutionsTab(user);
    await user.click(await screen.findByRole('button', { name: '2 페이지' }));
    expect(await idLink(25)).toBeVisible();

    shrunk = true;
    await user.click(screen.getByRole('button', { name: '3 페이지' }));
    // 3페이지는 비어 있으므로 마지막(2페이지 — 22건 중 2건)으로 옮겨 그린다
    expect(await idLink(2)).toBeVisible();
    expect(screen.queryByText('실행 기록이 없습니다.')).toBeNull();
  });
});

// ───────── pipeline-execution-history-refresh.spec ─────────

describe('편집기 실행 이력 — 보는 동안의 주기 재조회 (pipeline-execution-history-refresh.spec, WD-1194)', () => {
  /** 모든 실행을 COMPLETED 로 둬 활성 실행용 5초 주기가 끼지 않게 한 목록 — showNew 가 켜지면 새 실행 7 이 늘어난다 */
  function completedList() {
    const state = { showNew: false, notFound: false };
    const list = executionListHandler(() => {
      if (state.notFound) return errorResponse(404, '파이프라인을 찾을 수 없습니다.');
      return createPageResponse(
        state.showNew
          ? [createExecution({ id: 7, pipelineId: 1 }), createExecution({ id: 3, pipelineId: 1 })]
          : [createExecution({ id: 3, pipelineId: 1 })],
      );
    });
    return { ...list, state };
  }

  /** 실행 이력 탭을 열어 첫 목록과 탭 진입 재조회까지 끝낸다 */
  async function enterTab(view: ReturnType<typeof renderEditorRoutes>, calls: readonly unknown[]) {
    await settled(view.queryClient);
    await openExecutionsTab(view.user);
    expect(await idLink(3)).toBeVisible();
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2), { timeout: 5000 });
    await settled(view.queryClient);
  }

  it('실행 이력 탭을 보는 동안 활성 실행이 없어도 30초마다 다시 읽어 새 실행을 보인다', async () => {
    fakeIntervals();
    const list = completedList();
    const view = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await enterTab(view, list.calls);
    expect(screen.queryByRole('link', { name: '7' })).toBeNull();

    // 탭 진입 재조회까지 끝난 뒤에 새 실행이 생긴 것으로 한다
    list.state.showNew = true;
    await advance(30_000);
    expect(await idLink(7)).toBeVisible();
  });

  it('다른 탭을 보는 동안에는 주기 재조회를 하지 않는다', async () => {
    fakeIntervals();
    const list = completedList();
    const view = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await enterTab(view, list.calls);

    await view.user.click(screen.getByRole('tab', { name: '개요' }));
    await settled(view.queryClient);
    const before = list.calls.length;
    await advance(65_000);
    await expectNoNewRequests(() => list.calls.length, before);
  });

  it('2페이지를 보는 중의 주기 재조회는 그 페이지를 다시 읽는다', async () => {
    fakeIntervals();
    const list = executionListHandler((p) => pageOf(p));
    const view = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await settled(view.queryClient);
    await openExecutionsTab(view.user);
    await view.user.click(await screen.findByRole('button', { name: '2 페이지' }));
    expect(await idLink(25)).toBeVisible();
    await settled(view.queryClient);
    const pageOneCalls = () => list.calls.filter((c) => c.searchParams.get('page') === '1').length;
    const before = pageOneCalls();

    await advance(30_000);
    await vi.waitFor(() => expect(pageOneCalls()).toBeGreaterThan(before), { timeout: 5000 });
  });

  it('다른 탭에 갔다 실행 이력 탭으로 돌아오면 바로 다시 읽는다', async () => {
    const list = completedList();
    const { user, queryClient } = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await openExecutionsTab(user);
    expect(await idLink(3)).toBeVisible();
    expect(screen.queryByRole('link', { name: '7' })).toBeNull();
    await waitFor(() => expect(list.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    list.state.showNew = true;
    await user.click(screen.getByRole('tab', { name: '개요' }));
    // 시계를 앞당기지 않아도 탭 진입만으로 새 실행이 보여야 한다
    await user.click(screen.getByRole('tab', { name: '실행 이력' }));
    expect(await idLink(7)).toBeVisible();
  });

  it('실행 상세 주소로 바로 들어오면 실행 목록을 한 번만 받는다', async () => {
    fakeIntervals();
    const list = completedList();
    const view = renderEditorRoutes(PipelineEditorPage, { path: '/pipelines/1/executions/3', handlers: [list.handler, anyDetailHandler], readPipelineId: 1 });
    expect(await screen.findByText('실행 정보')).toBeVisible();
    await settled(view.queryClient);
    await vi.waitFor(() => expect(list.calls.length).toBeGreaterThanOrEqual(1), { timeout: 5000 });

    // 실행 상세(DAG·스텝 패널)를 보는 동안에는 목록이 화면에 없으므로 30초가 지나도 다시 읽지 않는다
    await advance(65_000);
    await expectNoNewRequests(() => list.calls.length, 1);
  });

  it('목록 없이 조회가 404 로 실패하면 주기 재조회를 멈춘다', async () => {
    fakeIntervals();
    const list = executionListHandler(() => errorResponse(404, '파이프라인을 찾을 수 없습니다.'));
    const view = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await openExecutionsTab(view.user);
    expect(await screen.findByRole('alert')).toHaveTextContent('파이프라인을 찾을 수 없습니다');
    await settled(view.queryClient);
    const before = list.calls.length;

    await advance(65_000);
    await expectNoNewRequests(() => list.calls.length, before);
  });

  it('목록을 받은 뒤 파이프라인이 지워져 404 가 되면 옛 행 대신 안내를 보이고 주기 재조회를 멈춘다', async () => {
    fakeIntervals();
    const list = completedList();
    const view = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await enterTab(view, list.calls);

    list.state.notFound = true;
    await advance(30_000);
    // 받은 목록이 있어도 옛 행 대신 「찾을 수 없음」 안내를 보인다
    expect(await screen.findByRole('alert')).toHaveTextContent('파이프라인을 찾을 수 없습니다');
    expect(screen.queryByRole('link', { name: '3' })).toBeNull();
    await settled(view.queryClient);
    const before = list.calls.length;

    // 그 뒤로는 30초가 몇 번 지나도 다시 읽지 않아야 한다
    await advance(65_000);
    await expectNoNewRequests(() => list.calls.length, before);
  });

  it('404 가 된 뒤 다른 탭에 갔다 돌아와도 탭 진입 재조회를 하지 않는다', async () => {
    fakeIntervals();
    const list = completedList();
    const view = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await enterTab(view, list.calls);

    list.state.notFound = true;
    await advance(30_000);
    expect(await screen.findByRole('alert')).toHaveTextContent('파이프라인을 찾을 수 없습니다');
    await settled(view.queryClient);
    const before = list.calls.length;

    await view.user.click(screen.getByRole('tab', { name: '개요' }));
    await view.user.click(screen.getByRole('tab', { name: '실행 이력' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('파이프라인을 찾을 수 없습니다');
    await expectNoNewRequests(() => list.calls.length, before);
  });
});

describe('편집기 실행 이력 — 갱신 실패 배너 (pipeline-execution-history-refresh.spec, WD-1203)', () => {
  const STALE_TEXT = '목록을 새로 받지 못했습니다. 표시된 실행 상태가 최신이 아닐 수 있습니다.';

  /**
   * 첫 목록(RUNNING 행 또는 빈 목록)은 200, fail 이 켜지면 500 으로 바꾸는 목록 핸들러.
   * total=전체 요청 수, okCalls=200 응답 수, hold 가 있으면 응답을 그 약속이 풀릴 때까지 붙든다(재조회 진행 중 상태).
   */
  async function setupStaleList({ empty = false }: { empty?: boolean } = {}) {
    fakeIntervals();
    const state = { fail: false, total: 0, okCalls: 0, hold: null as Promise<void> | null };
    const handler = http.get(API + '/pipelines/1/executions', async () => {
      state.total += 1;
      const hold = state.hold;
      if (hold) await hold;
      if (state.fail) return errorResponse(500, '서버 오류');
      state.okCalls += 1;
      return HttpResponse.json(createPageResponse(empty ? [] : [createExecution({ id: 3, pipelineId: 1, status: 'RUNNING', completedAt: null })]));
    });
    const view = renderEditorRoutes(PipelineEditorPage, { handlers: [handler], readPipelineId: 1 });
    await settled(view.queryClient);
    await openExecutionsTab(view.user);
    if (empty) expect(await screen.findByText('실행 기록이 없습니다.')).toBeVisible();
    else expect(await idLink(3)).toBeVisible();
    await settled(view.queryClient);
    return { ...view, state };
  }

  /** 시계를 stepMs 만큼 앞당겨 갱신 요청이 500 을 받아 「최신이 아닐 수 있음」 배너가 뜰 때까지 기다린다. 배너 요소(role=status)를 돌려준다. */
  async function waitForStaleBanner(stepMs: number): Promise<HTMLElement> {
    await advance(stepMs);
    const text = await screen.findByText(STALE_TEXT);
    const banner = text.closest<HTMLElement>('[role="status"]');
    expect(banner, '배너는 role=status').not.toBeNull();
    return banner as HTMLElement;
  }

  it('목록 갱신이 500 이면 5초 주기는 멈추고 30초 늦춘 주기로 계속 시도한다', async () => {
    const { state, queryClient } = await setupStaleList();

    state.fail = true;
    // 5초 주기 재조회가 500 을 받아 오류 상태(배너)가 되면 진행 중인 요청이 없다 — 이때의 요청 수가 기준이다
    await waitForStaleBanner(5_000);
    await settled(queryClient);
    const before = state.total;

    // 5초 x 3(15초)을 건너뛰어도 5초 주기로 읽으면 안 된다
    for (let i = 0; i < 3; i += 1) {
      await advance(5_000);
    }
    await expectNoNewRequests(() => state.total, before);

    // 그래도 완전히 멈추지는 않는다 — 30초 주기로 다시 시도한다(404·데이터 없는 오류만 멈춤)
    await advance(16_000);
    await vi.waitFor(() => expect(state.total).toBeGreaterThan(before), { timeout: 5000 });
  });

  it('받은 목록이 빈 채 갱신이 500 이면 빈 상태와 함께 배너·다시 시도를 보인다', async () => {
    const { state } = await setupStaleList({ empty: true });
    // 빈 목록은 탭 진입 뒤 30초 주기로 읽는다 — 그 주기 요청이 500 을 받게 한다
    state.fail = true;
    const banner = await waitForStaleBanner(30_000);
    expect(screen.getByText('실행 기록이 없습니다.')).toBeVisible();
    expect(within(banner).getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  it('갱신이 500 이면 옛 RUNNING 행 위에 「최신이 아닐 수 있음」 배너를 함께 보인다', async () => {
    const { state } = await setupStaleList();
    state.fail = true;
    const banner = await waitForStaleBanner(5_000);
    expect(screen.getByRole('link', { name: '3' })).toBeVisible();
    expect(within(banner).getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  it('배너는 ScrollArea 밖에 있고 role=status 이며 표보다 먼저 온다', async () => {
    const { state } = await setupStaleList();
    state.fail = true;
    const banner = await waitForStaleBanner(5_000);
    // 기본 role=status(polite) — role=alert 로 덮어쓰지 않는다
    expect(screen.queryAllByRole('alert').filter((el) => el.textContent?.includes(STALE_TEXT))).toHaveLength(0);
    // 스크롤 영역(Radix viewport) 안에 들어 있지 않다 — 표는 그 안에 있다
    const table = screen.getByRole('table');
    expect(banner.closest('[data-radix-scroll-area-viewport]')).toBeNull();
    expect(table.closest('[data-radix-scroll-area-viewport]')).not.toBeNull();
    // 배너가 표보다 앞 — 실제 위치(y)는 E2E(@layout)가 잰다
    expect(banner.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('배너의 「다시 시도」는 백그라운드 재조회 중에는 눌리고, 사용자가 누른 재시도 중에만 꺼진다', async () => {
    const { state, user, queryClient } = await setupStaleList();
    state.fail = true;
    await waitForStaleBanner(5_000);
    await settled(queryClient);
    const retry = () => screen.getByRole('button', { name: '다시 시도' });

    // 30초 주기 백그라운드 재조회가 응답을 기다리는 중 — 버튼은 눌려야 한다
    const background = createGate();
    state.hold = background.promise;
    const before = state.total;
    await advance(31_000);
    await vi.waitFor(() => expect(state.total).toBeGreaterThan(before), { timeout: 5000 });
    expect(retry()).toBeEnabled();
    // 붙들어 둔 백그라운드 응답이 실제로 끝난 뒤에 다음 단계로 간다
    state.hold = null;
    background.release();
    await settled(queryClient);

    // 사용자가 누른 재시도가 응답을 기다리는 동안에만 꺼진다
    const manual = createGate();
    state.hold = manual.promise;
    await user.click(retry());
    expect(retry()).toBeDisabled();
    state.hold = null;
    manual.release();
    await waitFor(() => expect(retry()).toBeEnabled());
  });

  it('배너의 「다시 시도」가 200 을 받으면 배너가 사라지고 행이 갱신되며 5초 주기가 다시 돈다', async () => {
    const { state, user, queryClient } = await setupStaleList();
    state.fail = true;
    await waitForStaleBanner(5_000);
    await settled(queryClient);

    // 서버가 회복됐고 여전히 RUNNING 목록을 준다고 가정한다
    state.fail = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByText(STALE_TEXT)).toBeNull());
    expect(screen.getByRole('link', { name: '3' })).toBeVisible();

    // 폴링 재개: 복구 응답이 닿은 뒤 기준을 잡고, 시계를 앞당겨 요청이 늘어나는지 확인한다
    await settled(queryClient);
    const resumedBefore = state.okCalls;
    await advance(6_000);
    await vi.waitFor(() => expect(state.okCalls).toBeGreaterThan(resumedBefore), { timeout: 5000 });
  });

  it('페이지 이동 중 새 페이지 요청이 500 이면 옛 페이지 행 대신 전체 오류 화면을 보인다', async () => {
    const list = executionListHandler((p) =>
      p === 0
        ? createPageResponse([createExecution({ id: 3, pipelineId: 1, status: 'COMPLETED' })], { totalPages: 2, totalElements: 11 })
        : errorResponse(500, '서버 오류'),
    );
    const { user } = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler], readPipelineId: 1 });
    await openExecutionsTab(user);
    expect(await idLink(3)).toBeVisible();

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(await screen.findByText('서버 오류')).toBeVisible();
    // 옛 페이지 행·「최신이 아닐 수 있음」 배너는 없다
    expect(screen.queryByRole('link', { name: '3' })).toBeNull();
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    expect(screen.getByRole('button', { name: '첫 페이지로' })).toBeVisible();
  });
});

// ───────── pipeline-execution-history-row-click.spec ─────────

describe('편집기 실행 이력 — 행 클릭 이동 (pipeline-execution-history-row-click.spec, WD-1290)', () => {
  it('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다', async () => {
    const { user, location } = renderEditorRoutes(PipelineEditorPage, { handlers: [anyDetailHandler], readPipelineId: 1 });
    await openExecutionsTab(user);
    await idLink(2);
    const cell = within(rowOf(1)).getAllByRole('cell')[4];

    await user.click(cell);
    await waitFor(() => expect(location()).toBe('/pipelines/1/executions/1'));
  });

  it('이력 행의 링크 가운데 클릭은 window.open 을 부르지 않는다 — 칸 가운데 클릭·Cmd 클릭은 새 탭 주소로 연다(대조)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, location } = renderEditorRoutes(PipelineEditorPage, { handlers: [anyDetailHandler], readPipelineId: 1 });
    await openExecutionsTab(user);
    await idLink(2);

    // 링크는 제 동작이 우선이라 행 판정을 타지 않는다 — 새 탭도 이동도 없다
    middleClick(within(rowOf(1)).getByRole('link'));
    expect(open).not.toHaveBeenCalled();
    expect(location()).toBe('/pipelines/1');

    // 대조: 같은 행의 칸을 가운데·Cmd 클릭하면 새 탭 주소로 열고 지금 탭은 목록에 남는다 — 위 「열리지 않음」이 스파이가 죽어서가 아님을 보인다
    const cell = within(rowOf(1)).getAllByRole('cell')[4];
    middleClick(cell);
    expect(open).toHaveBeenLastCalledWith('/pipelines/1/executions/1', '_blank', 'noopener');
    fireEvent.click(cell, { metaKey: true });
    expect(open).toHaveBeenCalledTimes(2);
    expect(location()).toBe('/pipelines/1');
    await user.click(cell);
    await waitFor(() => expect(location()).toBe('/pipelines/1/executions/1'));
  });
});

// ───────── pipeline-execution-cancel.spec — 실행 이력 행 ─────────

describe('편집기 실행 이력 — 행의 「실행 취소」 (pipeline-execution-cancel.spec, WD-153·WD-1441)', () => {
  /** 취소 POST 가 닿은 경로 — 「METHOD 경로」 */
  function cancelHandler(onCancel: (id: number) => void, hold?: Promise<void>, calls: string[] = []) {
    const handler = http.post(API + '/pipelines/1/executions/:execId/cancel', async ({ params, request }) => {
      calls.push(request.method + ' ' + new URL(request.url).pathname);
      if (hold) await hold;
      const id = Number(params.execId);
      onCancel(id);
      return HttpResponse.json({ executionId: id, status: 'CANCELLED', cancelRequestedAt: '2024-01-01T00:00:30Z' }, { status: 202 });
    });
    return { handler, calls };
  }

  it('진행 중 행에만 취소 버튼, 요청 기록 행은 「취소 요청됨」 비활성, 확정 시 해당 실행 id 로 요청한다', async () => {
    let cancelledId: number | null = null;
    const rows = (): PipelineExecutionResponse[] => [
      createExecution({ id: 11, status: cancelledId === 11 ? 'CANCELLED' : 'RUNNING', completedAt: null }),
      createExecution({ id: 12, status: 'PENDING', startedAt: null, completedAt: null }),
      createExecution({ id: 13, status: 'RUNNING', completedAt: null, cancelRequestedAt: '2024-01-01T00:00:30Z' }),
      createExecution({ id: 14, status: 'COMPLETED' }),
      createExecution({ id: 15, status: 'FAILED' }),
      createExecution({ id: 16, status: 'CANCELLED', cancelRequestedAt: '2024-01-01T00:00:30Z' }),
    ];
    const list = executionListHandler(() => createPageResponse(rows()));
    const cancel = cancelHandler((id) => {
      cancelledId = id;
    });
    const { user, location } = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler, cancel.handler, anyDetailHandler], readPipelineId: 1 });
    await openExecutionsTab(user);
    await idLink(16);

    expect(within(rowOf(11)).getByRole('button', { name: '실행 #11 실행 취소' })).not.toHaveAttribute('aria-disabled');
    expect(within(rowOf(12)).getByRole('button', { name: '실행 #12 실행 취소' })).not.toHaveAttribute('aria-disabled');
    expect(within(rowOf(13)).getByRole('button', { name: '실행 #13 취소 요청됨' })).toHaveAttribute('aria-disabled', 'true');
    for (const id of [14, 15, 16]) {
      expect(within(rowOf(id)).queryAllByRole('button')).toHaveLength(0);
    }

    // 확인 창을 닫으면 요청 없음 + 행 클릭(상세 이동)으로 번지지 않는다
    await user.click(within(rowOf(11)).getByRole('button', { name: '실행 #11 실행 취소' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('실행 #11');
    await user.click(within(dialog).getByRole('button', { name: '계속 실행' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(location()).toBe('/pipelines/1');
    await expectNoRequest(cancel.calls);

    // 확정하면 그 행의 실행 id 로 POST, 목록 재조회 결과가 「취소됨」으로 반영되고 버튼이 사라진다
    await user.click(within(rowOf(11)).getByRole('button', { name: '실행 #11 실행 취소' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '실행 취소' }));
    await waitFor(() => expect(cancel.calls).toEqual(['POST /api/v1/pipelines/1/executions/11/cancel']));
    await waitFor(() => expect(within(rowOf(11)).getByText('취소됨')).toBeVisible());
    expect(within(rowOf(11)).queryAllByRole('button')).toHaveLength(0);
    // 확정 클릭이 행 이동으로 번지지 않았다
    expect(location()).toBe('/pipelines/1');
  });

  it('비활성 「취소 요청됨」 버튼 칸을 왼쪽·가운데 클릭해도 실행 상세로 이동하거나 새 탭이 열리지 않는다 (WD-1441)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const list = executionListHandler(() =>
      createPageResponse([
        createExecution({ id: 13, status: 'RUNNING', completedAt: null, cancelRequestedAt: '2024-01-01T00:00:30Z' }),
        createExecution({ id: 14, status: 'COMPLETED' }),
      ]),
    );
    const { user, location } = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler, anyDetailHandler], readPipelineId: 1 });
    await openExecutionsTab(user);
    await idLink(14);

    const button = within(rowOf(13)).getByRole('button', { name: '실행 #13 취소 요청됨' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    // 비활성 버튼 칸의 클릭(버튼 옆 여백 포함)은 감싼 span 에서 끊겨 행으로 번지지 않아야 한다
    const wrapper = button.parentElement as HTMLElement;
    fireEvent.click(wrapper);
    middleClick(wrapper);
    expect(location()).toBe('/pipelines/1');
    expect(open).not.toHaveBeenCalled();

    // 대조: 끝난 행(버튼 없음)을 누르면 상세 이동은 그대로 동작한다 — 같은 이벤트가 행에 닿으면 이동한다는 증거
    await user.click(within(rowOf(14)).getByText('완료'));
    await waitFor(() => expect(location()).toBe('/pipelines/1/executions/14'));
  });

  it('「취소 중…」 비활성 버튼 칸을 눌러도 실행 상세로 이동하지 않는다 (WD-1441)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const gate = createGate();
    const list = executionListHandler(() =>
      createPageResponse([
        createExecution({ id: 11, status: 'RUNNING', completedAt: null }),
        createExecution({ id: 14, status: 'COMPLETED' }),
      ]),
    );
    const cancel = cancelHandler(() => {}, gate.promise);
    const { user, location } = renderEditorRoutes(PipelineEditorPage, { handlers: [list.handler, cancel.handler, anyDetailHandler], readPipelineId: 1 });
    try {
      await openExecutionsTab(user);
      await idLink(14);
      await user.click(within(rowOf(11)).getByRole('button', { name: '실행 #11 실행 취소' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '실행 취소' }));
      await waitFor(() => expect(cancel.calls).toHaveLength(1));

      // 응답이 붙잡힌 동안 버튼은 「취소 중…」 비활성이다
      const button = await screen.findByRole('button', { name: '실행 #11 취소 중' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      const wrapper = button.parentElement as HTMLElement;
      fireEvent.click(wrapper);
      middleClick(wrapper);
      expect(location()).toBe('/pipelines/1');
      expect(open).not.toHaveBeenCalled();

      // 대조: 다른 행을 누르면 이동한다
      await user.click(within(rowOf(14)).getByText('완료'));
      await waitFor(() => expect(location()).toBe('/pipelines/1/executions/14'));
    } finally {
      gate.release();
    }
  });
});
