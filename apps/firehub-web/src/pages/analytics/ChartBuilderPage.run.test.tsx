/**
 * 차트 빌더 — 실행 상태·늦은 응답·미리보기 유지 vitest (WD-1437)
 * E2E chart-builder-stale-run(WD-1239·1243·1244·1245)·chart-builder-run-status(WD-916)·chart-builder-deferred-preview(WD-1359)·
 * chart-builder-preview-memo(WD-821·826)를 happy-dom + MSW 로 옮긴 것.
 * - 늦게 온 실행 응답은 쿼리·차트가 바뀐 화면을 건드리지 않는다(결과·토스트·타입·설정), 대체된 실행은 실행 버튼을 잠그지 않는다.
 * - 대체된 실행은 요청이 끊기고(abort) 서버에도 같은 실행 키로 취소가 가며, 새 실행은 취소 응답 뒤(최대 6초)에 간다.
 * - 쿼리 실행 완료 문구는 role=status 그릇의 글자만 바꾼다. 미리보기는 저장 창을 열고 닫아도 그대로 남고, 설정이 바뀌면 새 설정으로 그려진다.
 * 옮기지 않은 것(E2E 에 남음): 빈 그릇이 버튼 아래 여백을 늘리지 않음(@layout, 간격 측정), 다운로드 파일의 차트 타입(@platform),
 * 이름을 쳐도 미리보기가 다시 그려지지 않음(WD-826)·칩을 연달아 눌러도 마지막 타입으로 수렴·칩 직후 저장(WD-1359) — memo·useDeferredValue 를 빼는 결함 주입으로도
 * 이 환경에서는 깨지지 않아(act 가 지연 렌더를 즉시 비운다) 거짓 통과 위험이라 실제 브라우저(@input)에 남겼다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { analyticsApi } from '@/api/analytics';
import type { ChartConfig } from '@/types/analytics';

import { createChart, createQueryResult } from '../../../e2e/factories/analytics.factory';
import {
  API,
  captureRequests,
  chartBuilderHandlers,
  chooseOption,
  createGate,
  mockChartSize,
  navigateInApp,
  pickQuery,
  queryCombobox,
  renderChartBuilder,
  runButton,
  sleep,
  toolbarSave,
  typeButton,
  type UserEvent,
} from './analyticsTest.test-helpers';
import ChartBuilderPage from './ChartBuilderPage';

/** 차트 빌더를 앱 라우트 모양으로 그린다 — 공용 renderChartBuilder 에 이 화면을 끼운 것 */
function renderBuilder(path: string, handlers: RequestHandler[] = [], base: Parameters<typeof chartBuilderHandlers>[0] = {}) {
  return renderChartBuilder(ChartBuilderPage, path, handlers, base);
}

/** 쿼리 1 의 실행 결과 — 늦게 도착해 버려져야 하는 「옛」 응답. 컬럼 이름(old_*)으로 화면에 새어 나왔는지 가린다 */
const OLD_RESULT = createQueryResult({
  columns: ['old_label', 'old_v'],
  rows: [{ old_label: 'A', old_v: 3 }, { old_label: 'B', old_v: 5 }],
  totalRows: 2,
});
/** 쿼리 2 의 실행 결과 — 지금 고른 쿼리의 정상 응답(new_*) */
const NEW_RESULT = createQueryResult({
  columns: ['new_label', 'new_v'],
  rows: [{ new_label: 'C', new_v: 4 }, { new_label: 'D', new_v: 6 }],
  totalRows: 2,
});

/** 붙잡은 실행 요청 한 건의 기록 */
interface ExecCall {
  /** X-Query-Run-Key 헤더(서버 취소용 실행 키) */
  key: string | null;
  /** 도착 시각 */
  at: number;
}

/**
 * queries/<id>/execute 요청을 붙잡았다가 release() 때 주어진 상태·본문으로 응답하는 핸들러.
 * immediateFirst 만큼의 첫 요청들은 붙잡지 않고 바로 응답한다. body 가 함수면 요청 순번(1부터)을 받아 응답을 정한다.
 */
function heldExecute(queryId: number, status: number, body: object | ((callNo: number) => unknown), immediateFirst = 0) {
  const gate = createGate();
  const calls: ExecCall[] = [];
  let answered = 0;
  const handler = http.post(API + '/analytics/queries/' + queryId + '/execute', async ({ request }) => {
    const call: ExecCall = { key: request.headers.get('x-query-run-key'), at: Date.now() };
    calls.push(call);
    if (calls.length > immediateFirst) await gate.promise;
    answered += 1;
    const out = typeof body === 'function' ? (body as (n: number) => unknown)(calls.indexOf(call) + 1) : body;
    return HttpResponse.json(out as object, { status });
  });
  return {
    handler,
    calls,
    answered: () => answered,
    /** 요청이 도착(n 번째)할 때까지 기다린다 */
    arrived: (n = 1) => waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(n)),
    release: () => gate.release(),
  };
}

/** 붙잡은 요청을 풀고, 응답이 나가 앱이 처리할 시간(토스트 저장소 → 렌더가 한 틱 늦다)을 준다 */
async function releaseAndSettle(held: ReturnType<typeof heldExecute>) {
  const before = held.answered();
  held.release();
  await waitFor(() => expect(held.answered()).toBeGreaterThan(before));
  await sleep(150);
}

/**
 * sonner 토스트가 한 번이라도 새로 떴는지 기록하는 감시자 — 토스트는 잠깐 떴다 사라질 수 있어 「지금 0개」 확인만으로는 놓친다.
 * 감시를 건 때 떠 있던 토스트와 그 문구를 기억해 새로 붙었거나 문구가 바뀐 토스트만 센다(같은 요소의 문구 갱신도 놓치지 않게).
 * 문구를 주면 그 문구를 담은 토스트만 본다. 돌려주는 함수는 감시를 끊고 결과를 알린다.
 */
function watchToast(text?: string): () => boolean {
  let seen = false;
  const initial = new Map(
    Array.from(document.querySelectorAll('[data-sonner-toast]')).map((t) => [t, t.textContent ?? ''] as const),
  );
  const observer = new MutationObserver(() => {
    const fresh = Array.from(document.querySelectorAll('[data-sonner-toast]')).filter(
      (t) => initial.get(t) !== (t.textContent ?? ''),
    );
    if (fresh.some((t) => !text || (t.textContent ?? '').includes(text))) seen = true;
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  watchers.push(observer);
  return () => {
    observer.disconnect();
    return seen;
  };
}
/** 실행 중 잠금은 disabled 가 아니라 aria-disabled(WD-1977) — toBeDisabled·toBeEnabled 는 이 속성을 보지 못한다 */
const expectLocked = () => expect(runButton()).toHaveAttribute('aria-disabled', 'true');
/** 차단(disabled)도 실행 중 잠금(aria-disabled)도 아니다 */
const expectUnlocked = () => {
  expect(runButton()).toBeEnabled();
  expect(runButton()).not.toHaveAttribute('aria-disabled');
};

/** 시험이 끝나면 남은 감시자를 끊는다 */
const watchers: MutationObserver[] = [];
/**
 * 쿼리 실행 호출을 감시한다 — MSW 는 클라이언트의 abort 를 요청 신호로 전하지 않으므로, 화면이 API 에 넘긴 AbortSignal 이
 * 실제로 중단됐는지를 호출 인자에서 읽는다(화면 → API 계약). 원래 구현은 그대로 부른다.
 */
let executeSpy: MockInstance<typeof analyticsApi.executeSavedQuery>;
beforeEach(() => {
  executeSpy = vi.spyOn(analyticsApi, 'executeSavedQuery');
});
afterEach(() => {
  executeSpy.mockRestore();
  watchers.splice(0).forEach((o) => o.disconnect());
});
/** n 번째(0부터) 쿼리 실행 호출에 넘긴 취소 신호 */
const executeSignal = (n: number): AbortSignal | undefined => executeSpy.mock.calls[n]?.[1];

/** 저장 쿼리 실행 취소 URL(runs/<키>/cancel)의 실행 키 */
const cancelKeyOf = (url: URL) => url.pathname.split('/').slice(-2, -1)[0];
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** 기본 취소 응답(204) — 대체되는 실행이 모르는 요청으로 시험을 실패시키지 않게 한다. 각 시험이 먼저 건 취소 핸들러가 이긴다 */
const defaultCancel = http.post(API + '/analytics/queries/runs/:key/cancel', () => new HttpResponse(null, { status: 204 }));

/** 선 차트로 저장된 기존 차트 7 — 새 차트에서 실행 중 옮겨 갈 곳 */
const chart7 = createChart({ id: 7, name: '기존 차트 7', chartType: 'LINE', config: { xAxis: 'name', yAxis: ['value'] } });
const chart7Detail = http.get(API + '/analytics/charts/7', () => HttpResponse.json(chart7));

/** 새 차트에서 쿼리를 골라 실행하고 요청이 도착할 때까지 기다린다 */
async function startRun(user: UserEvent, held: ReturnType<typeof heldExecute>, queryName = '저장 쿼리 1') {
  await pickQuery(user, queryName);
  await user.click(runButton());
  await held.arrived();
}

/** 새 차트 → 차트 7 로 앱 안 이동하고 이탈 확인에서 「이탈」을 눌러 차트 7 이 뜰 때까지 기다린다 */
async function leaveToChart7(user: UserEvent) {
  navigateInApp('/analytics/charts/7');
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
  await screen.findByRole('heading', { name: '기존 차트 7' });
}

describe('차트 빌더 — 늦게 온 쿼리 실행 응답 (WD-1239)', () => {
  it('실행 중 쿼리만 바꾸고 실행하지 않으면, 늦게 온 앞 응답이 결과를 채우지 않는다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [
      held1.handler,
      defaultCancel,
      http.post(API + '/analytics/queries/2/execute', () => HttpResponse.json(NEW_RESULT)),
    ]);
    await startRun(user, held1);

    // 응답이 오기 전에 쿼리 2 로 바꾼다(실행은 하지 않음)
    await pickQuery(user, '저장 쿼리 2');
    const sawLoaded = watchToast('로드됨');
    await releaseAndSettle(held1);

    // 늦게 온 쿼리 1 응답은 버려진다 — 옛 컬럼도, 성공 토스트도 없다
    expect(screen.queryByText('old_label')).not.toBeInTheDocument();
    expect(sawLoaded(), '늦게 온 응답으로 성공 토스트가 떴다').toBe(false);

    // 이어서 쿼리 2 를 정상 실행하면 반영된다
    await user.click(runButton());
    expect((await screen.findAllByText('new_label')).length).toBeGreaterThan(0);
    expect(screen.queryByText('old_label')).not.toBeInTheDocument();
  });

  it('새 차트에서 실행 중 기존 차트로 옮기면, 늦게 온 응답이 그 차트의 타입·설정을 바꾸지 않는다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel, chart7Detail]);
    await startRun(user, held1);
    await leaveToChart7(user);
    expect(typeButton('선 차트')).toHaveAttribute('aria-pressed', 'true');

    const sawLoaded = watchToast('로드됨');
    await releaseAndSettle(held1);

    expect(typeButton('선 차트')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
    expect(sawLoaded(), '늦게 온 응답으로 성공 토스트가 떴다').toBe(false);
  });

  it('늦게 온 앞 응답이 오류여도 오류 안내를 띄우지 않는다', async () => {
    const held1 = heldExecute(1, 500, {});
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel]);
    await startRun(user, held1);

    await pickQuery(user, '저장 쿼리 2');
    const sawToast = watchToast();
    await releaseAndSettle(held1);
    expect(sawToast(), '늦게 온 오류 응답으로 안내 토스트가 떴다').toBe(false);
  });

  it('실행 중 충돌 뒤 「다시 불러오기」로 차트의 쿼리가 바뀌면, 늦게 온 앞 응답이 결과를 채우지 않는다', async () => {
    // 차트 1 은 처음에 쿼리 1 을 쓰고, 다른 곳에서 쿼리 2 로 바꿔 저장한 상태를 버전으로 흉내 낸다
    let version = '2026-12-07T10:00:00.000001';
    let savedQueryId = 1;
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user } = renderBuilder('/analytics/charts/1', [
      held1.handler,
      defaultCancel,
      http.get(API + '/analytics/charts/1', () => HttpResponse.json(createChart({ id: 1, savedQueryId, updatedAt: version }))),
      // 기준 버전이 이미 바뀌었으므로 늘 충돌로 거부한다
      http.put(API + '/analytics/charts/1', () =>
        HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 먼저 변경되었습니다.' }, { status: 409 }),
      ),
    ]);
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(runButton());
    await held1.arrived();

    // 실행이 도는 동안 저장 → 충돌(다른 곳에서 쿼리 2 로 바꿈) → 「다시 불러오기」
    savedQueryId = 2;
    version = '2026-12-07T10:00:01.000002';
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 2'));
    // WD-1243 — 서버 차트의 쿼리가 바뀌면 옛 실행 잠금이 풀린다(실행은 아직 붙잡혀 있는데도 버튼이 켜진다)
    await waitFor(() => expectUnlocked());

    const sawLoaded = watchToast('로드됨');
    await releaseAndSettle(held1);
    expect(screen.queryByText('old_label')).not.toBeInTheDocument();
    expect(sawLoaded(), '늦게 온 응답으로 성공 토스트가 떴다').toBe(false);
  });

  it('새 차트에서 실행 중 저장하면, 방금 만든 차트로 주소만 바뀌므로 그 실행 결과가 미리보기에 반영된다', async () => {
    const SECOND_RESULT = createQueryResult({
      columns: ['old_label', 'old_v'],
      rows: [{ old_label: 'A', old_v: 3 }, { old_label: 'B', old_v: 5 }, { old_label: 'Z', old_v: 9 }],
      totalRows: 3,
    });
    // 첫 실행은 바로 2행으로 응답하고, 두 번째 실행(저장하는 동안 도는 것)만 붙잡아 3행으로 응답한다
    const held = heldExecute(1, 200, (n) => (n === 1 ? OLD_RESULT : SECOND_RESULT), 1);
    // 저장(POST)은 받은 타입·설정 그대로 차트 99 를 만들고, 상세 조회도 같은 내용을 돌려준다
    let created: ReturnType<typeof createChart> | null = null;
    const { user, location } = renderBuilder('/analytics/charts/new', [
      held.handler,
      defaultCancel,
      http.post(API + '/analytics/charts', async ({ request }) => {
        const body = (await request.json()) as { name: string; chartType: 'LINE'; config: ChartConfig };
        created = createChart({ id: 99, name: body.name, savedQueryId: 1, chartType: body.chartType, config: body.config });
        return HttpResponse.json(created, { status: 201 });
      }),
      http.get(API + '/analytics/charts/99', () => (created ? HttpResponse.json(created) : new HttpResponse(null, { status: 404 }))),
    ]);
    await pickQuery(user);
    await user.click(runButton());
    await screen.findByText('2개 컬럼, 2개 행 로드됨');
    // 추천(막대)과 다른 선 차트를 직접 골라 둔다 — 늦게 온 응답의 자동 추천이 저장한 타입을 덮는지 가리려고
    await user.click(typeButton('선 차트'));
    expect(typeButton('선 차트')).toHaveAttribute('aria-pressed', 'true');

    // 다시 실행해 두고, 응답이 오기 전에 저장한다
    await user.click(runButton());
    await held.arrived(2);
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 차트' });
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(location()).toBe('/analytics/charts/99'));

    const sawLoaded = watchToast('3행 로드됨');
    await releaseAndSettle(held);

    // 저장하는 동안 돈 실행의 결과가 버려지지 않고 미리보기에 들어온다
    expect(sawLoaded(), '실행 중 저장한 뒤 그 실행 결과가 반영되지 않았다').toBe(true);
    expect(await screen.findByText('2개 컬럼, 3개 행 로드됨')).toBeInTheDocument();
    // 이미 저장된 차트이므로 자동 추천이 저장한 타입을 바꾸지 않고, 미저장 표시도 없다
    expect(typeButton('선 차트')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
  });
});

describe('차트 빌더 — 대체된 실행은 실행 버튼을 잠그지 않는다 (WD-1243)', () => {
  it('실행 중 쿼리를 바꾸면 바로 「쿼리 실행」이 켜지고 새 쿼리를 실행할 수 있다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const run2 = captureRequests('POST', '/analytics/queries/2/execute', () => NEW_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel, run2.handler]);
    await startRun(user, held1);

    // 쿼리 1 응답은 아직 붙잡힌 채 쿼리 2 로 바꾸면, 대체된 실행이므로 버튼이 바로 켜진다
    await pickQuery(user, '저장 쿼리 2');
    expectUnlocked();
    await user.click(runButton());
    expect((await screen.findAllByText('new_label')).length).toBeGreaterThan(0);
    expect(run2.calls).toHaveLength(1);

    // 늦게 온 쿼리 1 응답은 버려지고, 새 결과와 버튼 상태는 그대로다
    await releaseAndSettle(held1);
    expect(screen.queryByText('old_label')).not.toBeInTheDocument();
    expect(screen.getAllByText('new_label').length).toBeGreaterThan(0);
    expectUnlocked();
  });

  it('새 실행이 도는 동안 늦게 온 옛 응답은 잠금을 풀지 않는다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const held2 = heldExecute(2, 200, NEW_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, held2.handler, defaultCancel]);
    await startRun(user, held1);

    await pickQuery(user, '저장 쿼리 2');
    await user.click(runButton());
    await held2.arrived();
    expectLocked();

    // 옛 실행(쿼리 1)이 먼저 끝나도 새 실행(쿼리 2)이 도는 동안은 계속 잠겨 있다
    await releaseAndSettle(held1);
    expectLocked();

    held2.release();
    expect((await screen.findAllByText('new_label')).length).toBeGreaterThan(0);
    await waitFor(() => expectUnlocked());
  });

  it('같은 쿼리 실행 중에는 버튼이 잠기고 실행 중 표시가 보인다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel]);
    await startRun(user, held1);

    expectLocked();
    expect(runButton().querySelectorAll('.animate-spin')).toHaveLength(1);

    held1.release();
    await waitFor(() => expectUnlocked());
    expect(runButton().querySelectorAll('.animate-spin')).toHaveLength(0);
  });

  it('실행 중 다른 차트로 옮기면 그 차트에 실행 중 표시가 없다', async () => {
    // 대체된(옛) 실행이 옮겨 간 차트의 「쿼리 실행」을 잠그거나 실행 중 표시를 띄우지 않아야 한다
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel, chart7Detail]);
    await startRun(user, held1);
    await leaveToChart7(user);

    // 쿼리 1 응답은 아직 붙잡힌 채 — 그래도 차트 7 의 실행 버튼은 켜져 있고 실행 중 표시가 없다
    expectUnlocked();
    expect(runButton().querySelectorAll('.animate-spin')).toHaveLength(0);

    await releaseAndSettle(held1);
    expect(typeButton('선 차트')).toHaveAttribute('aria-pressed', 'true');
    expectUnlocked();
  });
});

describe('차트 빌더 — 대체된 실행 요청은 취소된다 (WD-1244)', () => {
  it('실행 중 쿼리를 바꾸면 앞 실행 요청이 끊기고 오류 안내가 없다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel]);
    await startRun(user, held1);

    const sawToast = watchToast();
    await pickQuery(user, '저장 쿼리 2');
    await waitFor(() => expect(executeSignal(0)?.aborted).toBe(true));
    await sleep(150);
    expect(sawToast(), '취소된 요청 때문에 안내 토스트가 떴다').toBe(false);
    expect(screen.queryByText('쿼리 실행에 실패했습니다')).not.toBeInTheDocument();
  });

  it('쿼리를 바꿨다 되돌려 다시 실행하면 앞 요청은 끊기고 새 요청 하나만 남는다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel]);
    await startRun(user, held1);

    await pickQuery(user, '저장 쿼리 2');
    await pickQuery(user, '저장 쿼리 1');
    await user.click(runButton());
    await held1.arrived(2);
    await waitFor(() => expect(executeSignal(0)?.aborted).toBe(true));

    // 남은 두 번째 요청에 응답하면 결과가 반영된다
    held1.release();
    expect(await screen.findByText(/2행 로드됨/, { selector: '[data-sonner-toast] *' })).toBeInTheDocument();
    expect((await screen.findAllByText('old_label')).length).toBeGreaterThan(0);
    expect(executeSignal(0)?.aborted).toBe(true);
    expect(executeSignal(1)?.aborted).toBe(false);
  });

  it('실행 중 다른 차트로 옮기면 실행 요청이 끊긴다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel, chart7Detail]);
    await startRun(user, held1);
    await leaveToChart7(user);
    await waitFor(() => expect(executeSignal(0)?.aborted).toBe(true));
    expect(screen.queryByText('쿼리 실행에 실패했습니다')).not.toBeInTheDocument();
  });

  it('실행 중 목록으로 나가면(언마운트) 실행 요청이 끊기고 오류 안내가 없다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const { user, location } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel]);
    await startRun(user, held1);

    const sawToast = watchToast();
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    // 쿼리를 골라 미저장 변경이 있으면 이탈 확인 창이 뜬다 — 이탈을 눌러 목록으로 나간다
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/analytics/charts'));
    await waitFor(() => expect(executeSignal(0)?.aborted).toBe(true));
    await sleep(150);
    expect(sawToast(), '언마운트로 끊긴 요청 때문에 안내 토스트가 떴다').toBe(false);
    expect(screen.queryByText('쿼리 실행에 실패했습니다')).not.toBeInTheDocument();
  });
});

describe('차트 빌더 — 버린 실행은 서버에서도 취소된다 (WD-1245)', () => {
  it('실행 중 쿼리를 바꾸면 같은 실행 키로 취소 요청이 가고, 새 실행은 취소 응답 뒤에 간다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    // 취소는 300ms 뒤에야 204 로 응답한다 — 서버가 허가를 돌려줄 때까지 걸리는 시간을 흉내 낸다
    const cancelKeys: string[] = [];
    let cancelRespondedAt = 0;
    const cancel = http.post(API + '/analytics/queries/runs/:key/cancel', async ({ request }) => {
      cancelKeys.push(cancelKeyOf(new URL(request.url)));
      await sleep(300);
      cancelRespondedAt = Date.now();
      return new HttpResponse(null, { status: 204 });
    });
    let run2Key: string | null = null;
    let run2At = 0;
    const run2 = http.post(API + '/analytics/queries/2/execute', ({ request }) => {
      run2Key = request.headers.get('x-query-run-key');
      run2At = Date.now();
      return HttpResponse.json(NEW_RESULT);
    });
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, cancel, run2]);
    await startRun(user, held1);
    expect(held1.calls[0].key).toMatch(UUID_V4);

    await pickQuery(user, '저장 쿼리 2');
    await user.click(runButton());
    expect((await screen.findAllByText('new_label')).length).toBeGreaterThan(0);

    // 취소는 첫 실행과 같은 키로 한 번 가고, 새 실행은 그 응답 뒤에 갔으며 새 키를 쓴다
    expect(cancelKeys).toEqual([held1.calls[0].key]);
    expect(cancelRespondedAt).toBeGreaterThan(0);
    expect(run2At).toBeGreaterThanOrEqual(cancelRespondedAt);
    expect(run2Key).toMatch(UUID_V4);
    expect(run2Key).not.toBe(held1.calls[0].key);
  });

  it('실행 중 다른 차트로 옮겨도 취소 요청이 간다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const cancels: string[] = [];
    const cancel = http.post(API + '/analytics/queries/runs/:key/cancel', ({ request }) => {
      cancels.push(cancelKeyOf(new URL(request.url)));
      return new HttpResponse(null, { status: 204 });
    });
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, cancel, chart7Detail]);
    await startRun(user, held1);
    expect(held1.calls[0].key).toMatch(UUID_V4);
    await leaveToChart7(user);
    await waitFor(() => expect(cancels).toEqual([held1.calls[0].key]));
  });

  it('실행 중 목록으로 나가도 취소 요청이 간다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const cancels: string[] = [];
    const cancel = http.post(API + '/analytics/queries/runs/:key/cancel', ({ request }) => {
      cancels.push(cancelKeyOf(new URL(request.url)));
      return new HttpResponse(null, { status: 204 });
    });
    const { user, location } = renderBuilder('/analytics/charts/new', [held1.handler, cancel]);
    await startRun(user, held1);
    expect(held1.calls[0].key).toMatch(UUID_V4);

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/analytics/charts'));
    await waitFor(() => expect(cancels).toEqual([held1.calls[0].key]));
  });

  it('취소 요청이 500 이어도 다음 실행은 진행되고 오류 안내가 없다', async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const cancel = captureRequests('POST', '/analytics/queries/runs/:key/cancel', () =>
      HttpResponse.json({}, { status: 500 }),
    );
    const { user } = renderBuilder('/analytics/charts/new', [
      held1.handler,
      cancel.handler,
      http.post(API + '/analytics/queries/2/execute', () => HttpResponse.json(NEW_RESULT)),
    ]);
    await startRun(user, held1);

    const sawToast = watchToast('쿼리 실행에 실패');
    await pickQuery(user, '저장 쿼리 2');
    await user.click(runButton());
    expect((await screen.findAllByText('new_label')).length).toBeGreaterThan(0);
    expect(cancel.calls).toHaveLength(1);
    expect(sawToast(), '취소 실패가 오류 안내로 새어 나왔다').toBe(false);
  });

  it('취소 응답이 오지 않아도 6초 뒤에는 다음 실행 요청이 간다', { timeout: 30_000 }, async () => {
    // 취소를 기다리는 시간은 6초가 상한이다 — 서버가 더뎌도 화면의 실행이 영영 멎지 않아야 한다
    const held1 = heldExecute(1, 200, OLD_RESULT);
    const neverAnswered = createGate();
    let cancelAt = 0;
    const cancel = http.post(API + '/analytics/queries/runs/:key/cancel', async () => {
      cancelAt = Date.now();
      await neverAnswered.promise;
      return new HttpResponse(null, { status: 204 });
    });
    let run2At = 0;
    const run2 = http.post(API + '/analytics/queries/2/execute', () => {
      run2At = Date.now();
      return HttpResponse.json(NEW_RESULT);
    });
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, cancel, run2]);
    try {
      await startRun(user, held1);
      await pickQuery(user, '저장 쿼리 2');
      await user.click(runButton());
      await waitFor(() => expect(run2At).toBeGreaterThan(0), { timeout: 15_000 });
      // 취소 응답이 없었는데도 새 실행이 갔고, 그것은 취소 요청에서 약 6초가 지난 뒤다(너무 일찍도 너무 늦게도 아님)
      expect(cancelAt).toBeGreaterThan(0);
      expect(run2At - cancelAt).toBeGreaterThanOrEqual(5500);
      expect(run2At - cancelAt).toBeLessThan(15_000);
    } finally {
      neverAnswered.release();
    }
  });

  it('취소 대기 중 대체된 실행은 보내지 않았으므로 취소하지 않고, 마지막 실행 요청은 앞 취소 응답 뒤에 간다', { timeout: 30_000 }, async () => {
    const held1 = heldExecute(1, 200, OLD_RESULT);
    // 취소 응답은 관문으로 붙잡는다 — 그동안 사용자가 쿼리 B 로 바꿔 실행했다가(취소 대기 중) 곧바로 쿼리 C 로 바꿔 실행한 뒤 푼다
    const cancelGate = createGate();
    const cancelKeys: string[] = [];
    let cancelRespondedAt = 0;
    const cancel = http.post(API + '/analytics/queries/runs/:key/cancel', async ({ request }) => {
      cancelKeys.push(cancelKeyOf(new URL(request.url)));
      await cancelGate.promise;
      cancelRespondedAt = Date.now();
      return new HttpResponse(null, { status: 204 });
    });
    const run2 = captureRequests('POST', '/analytics/queries/2/execute', () => OLD_RESULT);
    let run3At = 0;
    const run3 = http.post(API + '/analytics/queries/3/execute', () => {
      run3At = Date.now();
      return HttpResponse.json(NEW_RESULT);
    });
    const { user } = renderBuilder('/analytics/charts/new', [held1.handler, cancel, run2.handler, run3]);
    await startRun(user, held1);

    // 쿼리 B(2) 실행 — A 의 취소 응답을 기다리는 중이라 아직 요청을 보내지 않는다. 바로 쿼리 C(3) 로 바꿔 실행한다
    await pickQuery(user, '저장 쿼리 2');
    await user.click(runButton());
    await pickQuery(user, '저장 쿼리 3');
    await user.click(runButton());
    // 취소 응답 전에는 C 의 실행 요청도 나가지 않았다 — 그다음 취소 응답을 풀어 준다
    expect(run3At).toBe(0);
    cancelGate.release();
    expect((await screen.findAllByText('new_label', undefined, { timeout: 10_000 })).length).toBeGreaterThan(0);

    // 보낸 적 없는 B 의 키로는 취소 요청이 없고(A 의 키 하나뿐), B 의 실행 요청도 없다
    expect(cancelKeys).toEqual([held1.calls[0].key]);
    expect(run2.calls).toHaveLength(0);
    // C 의 실행 요청은 A 의 취소 응답 뒤에 갔다
    expect(cancelRespondedAt).toBeGreaterThan(0);
    expect(run3At).toBeGreaterThanOrEqual(cancelRespondedAt);
  });
});

describe('차트 빌더 — 취소가 닿지 않아도 늦은 응답은 버린다 (WD-1239 순번 방어선, WD-1244)', () => {
  /**
   * 요청의 취소 신호가 서지 않게 한다 — 응답이 이미 도착한 뒤에야 취소되는 경우를 흉내 내, 늦은 응답이 앱의 mutateAsync 까지 닿게 하고
   * 순번(seq) 검사만으로 버려지는지 본다. 이 시험들 동안만 AbortController.abort 를 끄고 돌려주는 함수로 되돌린다.
   */
  function ignoreAborts(): () => void {
    const original = AbortController.prototype.abort;
    AbortController.prototype.abort = function () {};
    return () => {
      AbortController.prototype.abort = original;
    };
  }

  it('취소가 먹지 않는 상황에서 실행 중 쿼리를 바꾸면, 늦게 도착한 앞 응답이 결과·토스트를 채우지 않는다', async () => {
    const restore = ignoreAborts();
    try {
      const held1 = heldExecute(1, 200, OLD_RESULT);
      const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel]);
      await startRun(user, held1);

      await pickQuery(user, '저장 쿼리 2');
      const sawToast = watchToast();
      await releaseAndSettle(held1);

      // 요청은 끊기지 않고 응답까지 도착했지만(끊김 0), 화면에는 반영되지 않는다
      expect(executeSignal(0)?.aborted).toBe(false);
      expect(screen.queryByText('old_label')).not.toBeInTheDocument();
      expect(sawToast(), '늦게 도착한 앞 응답으로 안내 토스트가 떴다').toBe(false);
    } finally {
      restore();
    }
  });

  it('취소가 먹지 않는 상황에서 늦게 도착한 앞 응답이 오류(500)여도 오류 안내를 띄우지 않는다', async () => {
    const restore = ignoreAborts();
    try {
      const held1 = heldExecute(1, 500, {});
      const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel]);
      await startRun(user, held1);

      await pickQuery(user, '저장 쿼리 2');
      const sawToast = watchToast();
      await releaseAndSettle(held1);

      expect(executeSignal(0)?.aborted).toBe(false);
      expect(sawToast(), '늦게 도착한 오류 응답으로 안내 토스트가 떴다').toBe(false);
      expect(screen.queryByText('쿼리 실행에 실패했습니다')).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it('취소가 먹지 않는 상황에서 실행 중 다른 차트로 옮겨도, 늦게 도착한 앞 응답이 그 차트를 바꾸지 않는다', async () => {
    const restore = ignoreAborts();
    try {
      const held1 = heldExecute(1, 200, OLD_RESULT);
      const { user } = renderBuilder('/analytics/charts/new', [held1.handler, defaultCancel, chart7Detail]);
      await startRun(user, held1);
      await leaveToChart7(user);
      expect(typeButton('선 차트')).toHaveAttribute('aria-pressed', 'true');

      const sawLoaded = watchToast('로드됨');
      await releaseAndSettle(held1);

      // 요청은 끊기지 않고 응답까지 도착했지만(끊김 0), 성공 토스트도 옛 결과도 없고 차트 7 의 타입이 그대로다
      expect(executeSignal(0)?.aborted).toBe(false);
      expect(sawLoaded(), '늦게 도착한 응답으로 성공 토스트가 떴다').toBe(false);
      expect(screen.queryByText('old_label')).not.toBeInTheDocument();
      expect(typeButton('선 차트')).toHaveAttribute('aria-pressed', 'true');
    } finally {
      restore();
    }
  });
});

describe('차트 빌더 — 쿼리 실행 완료 상태 메시지 (WD-916, WCAG SC 4.1.3)', () => {
  const ROWS = [{ label: '항목 1', v: 7 }, { label: '항목 2', v: 1 }, { label: '항목 3', v: 8 }];
  /** n 번째 실행 응답 — 잘림 여부를 정한다 */
  const result = (truncated: boolean) => createQueryResult({ columns: ['label', 'v'], rows: ROWS, totalRows: 3, truncated });
  /** 「쿼리 실행」 버튼이 든 카드 안의 상태 그릇 — 페이지의 다른 live region 과 구분한다 */
  const statusBox = () => {
    const card = runButton().closest('[data-slot="card-content"]') as HTMLElement;
    return within(card).getByRole('status');
  };

  it('실행 전에도 빈 상태 그릇이 있고, 실행하면 그 안에 컬럼·행 수가 나온다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { result: result(false) });
    await pickQuery(user);
    const box = statusBox();
    expect(box.textContent).toBe('');
    // 문구가 바뀔 때 일부가 아니라 전체를 정중히(polite) 읽도록 명시한다
    expect(box).toHaveAttribute('aria-live', 'polite');
    expect(box).toHaveAttribute('aria-atomic', 'true');

    await user.click(runButton());
    await waitFor(() => expect(statusBox().textContent).toBe('2개 컬럼, 3개 행 로드됨'));
  });

  it('다시 실행해 잘림이 풀리면 같은 그릇(DOM 노드)의 문구가 바뀐다', async () => {
    const held = heldExecute(1, 200, (n) => result(n === 1), 2);
    const { user } = renderBuilder('/analytics/charts/new', [held.handler]);
    await pickQuery(user);
    await user.click(runButton());
    await waitFor(() =>
      expect(statusBox().textContent).toBe('2개 컬럼, 상위 3개 행 로드됨 (행 상한 — 결과가 더 있을 수 있음)'),
    );
    // 그릇 DOM 노드에 표시를 달아 두었다가, 재실행 뒤에도 표시가 남아 있는지 본다(교체되면 live region 이 알리지 못함)
    statusBox().dataset.probe = 'kept';

    await user.click(runButton());
    await waitFor(() => expect(statusBox().textContent).toBe('2개 컬럼, 3개 행 로드됨'));
    expect(statusBox()).toHaveAttribute('data-probe', 'kept');
  });
});

describe('차트 빌더 미리보기 — 저장 대화상자·설정 변경 (WD-821·WD-826)', () => {
  const RESULT = createQueryResult({
    columns: ['지역', '매출', '비용'],
    rows: [{ 지역: '서울지역', 매출: 100, 비용: 30 }, { 지역: '부산지역', 매출: 200, 비용: 60 }],
    totalRows: 2,
  });
  const preview = () => screen.getByTestId('chart-builder-preview');
  const bars = () => preview().querySelectorAll('.recharts-bar-rectangle');
  const surfaces = () => preview().querySelectorAll('.recharts-surface');

  /** 숫자 컬럼이 둘(매출·비용)인 결과로 막대 미리보기가 그려질 때까지 진행한다. restore 로 크기 고정을 되돌린다 */
  async function renderBarPreview() {
    const restore = mockChartSize(800, 400);
    const view = renderBuilder('/analytics/charts/new', [], { result: RESULT });
    await pickQuery(view.user);
    await view.user.click(runButton());
    await screen.findAllByText(/행 로드됨/);
    // 실행하면 컬럼 구성에 맞춰 차트 종류가 자동 추천된다 — 막대로 못박아 시작점을 고정하고 X축도 지역으로 둔다
    await view.user.click(typeButton('막대 차트'));
    await chooseOption(view.user, screen.getByRole('combobox', { name: 'X축' }), '지역');
    await waitFor(() => expect(bars().length).toBeGreaterThan(0));
    return { ...view, restore };
  }

  it('저장 대화상자를 열고 닫아도 미리보기 차트가 그대로 남는다', async () => {
    const { user, restore } = await renderBarPreview();
    try {
      // 차트 본체 svg 의 X축 눈금(첫 행 값)만 짚는다
      const tickTexts = () =>
        Array.from(preview().querySelectorAll('.recharts-cartesian-axis-tick-value')).map((e) => e.textContent);
      // happy-dom 은 글자 폭을 재지 못해 겹치는 눈금 일부를 건너뛴다 — 처음 그려진 눈금 목록을 기억해 두고 같은지 본다
      const ticksBefore = tickTexts();
      expect(ticksBefore).toContain('부산지역');
      const svgCount = surfaces().length;
      const barCount = bars().length;
      expect(svgCount).toBeGreaterThan(0);
      expect(barCount).toBeGreaterThan(0);

      await user.click(toolbarSave());
      const dialog = await screen.findByRole('dialog', { name: '새 차트' });
      expect(surfaces().length).toBeGreaterThan(0);

      await user.click(within(dialog).getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(surfaces()).toHaveLength(svgCount);
      expect(bars()).toHaveLength(barCount);
      expect(tickTexts()).toEqual(ticksBefore);
    } finally {
      restore();
    }
  });

  it('차트 종류·Y축을 바꾸면 미리보기가 새 설정으로 바뀐다', async () => {
    const { user, restore } = await renderBarPreview();
    try {
      // 1) 차트 종류: 막대 → 선 — 막대 그림이 남지 않고 선이 나타난다
      await user.click(typeButton('선 차트'));
      await waitFor(() => expect(document.querySelectorAll('.recharts-line').length).toBeGreaterThan(0));
      expect(document.querySelectorAll('.recharts-bar-rectangle')).toHaveLength(0);

      // 2) Y축: 숫자 컬럼 둘을 모두 고르면 선이 둘, 「매출」을 풀면 「비용」 선 하나만 남는다
      //    (자동 선택된 컬럼에 기대지 않도록 두 컬럼을 명시적으로 켠 뒤 하나를 끈다)
      const yGroup = screen.getByRole('group', { name: 'Y축 (다중 선택)' });
      const box = (name: string) => within(yGroup).getByRole('checkbox', { name });
      for (const name of ['매출', '비용']) {
        if (box(name).getAttribute('aria-checked') !== 'true') await user.click(box(name));
      }
      await waitFor(() => expect(document.querySelectorAll('.recharts-line')).toHaveLength(2));
      await user.click(box('매출'));
      await waitFor(() =>
        expect(Array.from(document.querySelectorAll('.recharts-legend-item-text')).map((e) => e.textContent)).toEqual(['비용']),
      );
      expect(document.querySelectorAll('.recharts-line')).toHaveLength(1);
    } finally {
      restore();
    }
  });
});

describe('차트 빌더 — 실행 버튼 툴팁은 실행 중에만 열린다 (WD-1977)', () => {
  it('실행 중이 아니면 hover·키보드 초점에도 aria-describedby 가 없다', async () => {
    const { user } = renderBuilder('/analytics/charts/new');
    await pickQuery(user, '저장 쿼리 1');

    await user.hover(runButton());
    await sleep(50);
    expect(runButton()).not.toHaveAttribute('aria-describedby');
    await user.unhover(runButton());

    act(() => runButton().focus());
    await sleep(50);
    expect(runButton()).not.toHaveAttribute('aria-describedby');
  });

  it('실행 중 hover 하면 있는 안내를 가리키고, 끝나면 연결이 사라지며 다음 실행에 저절로 열리지 않는다', async () => {
    // 첫 실행과 다음 실행을 따로 붙잡는다
    const gates = [createGate(), createGate()];
    let calls = 0;
    const { user } = renderBuilder('/analytics/charts/new', [
      http.post(API + '/analytics/queries/1/execute', async () => {
        await gates[calls++].promise;
        return HttpResponse.json(NEW_RESULT);
      }),
    ]);
    await pickQuery(user, '저장 쿼리 1');
    await user.click(runButton());
    await waitFor(() => expect(calls).toBe(1));
    const button = runButton();

    await user.unhover(button);
    await user.hover(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-describedby'));
    const described = document.getElementById(button.getAttribute('aria-describedby')!);
    expect(described).toHaveTextContent('쿼리를 실행하는 중입니다.');

    gates[0].release();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    expect(button).not.toHaveAttribute('aria-describedby');

    // 앞 실행에서 연 상태가 다음 실행으로 넘어가지 않는다
    act(() => button.focus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    expect(button).not.toHaveAttribute('aria-describedby');
    gates[1].release();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
  });
});
