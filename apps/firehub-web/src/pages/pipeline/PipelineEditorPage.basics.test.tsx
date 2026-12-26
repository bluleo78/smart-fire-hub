/**
 * 파이프라인 편집기 기본 화면 시험(WD-1439) — 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-editor.spec.ts (탭 전환·실행 이력 표·빈 상태·조회 실패·파이프라인 사이 이동·없는/잘못된 id·h1 — WD-884·WD-568·#544·#533 등)
 *  - pipeline-editor-interactive.spec.ts (첫 스텝 추가·이름 칸·저장 본문·DAG 컨트롤 라벨·취소 확인 창 — #132·#536·#550·#668·#32·WD-590)
 *  - pipeline-editor-back-link.spec.ts (뒤로 가기 링크 구조·이동·이탈 가드 — WD-527·#550)
 *  - pipeline-editor-legacy-url.spec.ts (옛 apiConfig.url 키 — WD-925)
 *  - pipeline-editor-invalid-execution.spec.ts (없는 실행 id — #47)
 *  - pipeline-editor-name-hint.spec.ts (이름 안내·필수 표시·저장 꺼짐 — WD-812·WD-1090)
 *  - pipeline-triggers.spec.ts 의 「트리거 탭 헤딩 h1 → h2 → h3」(WD-1226) — h1 이 편집기 페이지 소속이라 편집기를 올려 읽는다
 * 편집기 페이지를 실제 라우터(앱과 같은 세 주소)·MSW 위에 올린다.
 * pipeline-canvas-ko-a11y.spec.ts 의 보기 모드 「스텝 #n」·공백 이름·번호 배지 aria-hidden(WD-1049) 도 옮겼다(엣지·키보드 단언은 E2E 에 남음).
 * E2E 에 남긴 것: Tab 정지·포커스(@input), 카드 겹침·머리글 높이·이름 칸 정렬(@layout),
 *   사이드바 링크·브라우저 뒤로 가기가 막히는 미저장 가드(@flow, 앱 셸·실제 history 필요), 화면 대표 흐름(@wiring).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Link, Route } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { API_FULL_URL_PLACEHOLDER } from '@/lib/api-connection-form';
import { expectCappedAt } from '@/test/screenAssertions';

import { createExecution, createPipelineDetail, createStep, createTrigger } from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import PipelineEditorPage from './PipelineEditorPage';
import {
  API,
  captureRequests,
  clickAddStep,
  createGate,
  errorResponse,
  executionListHandler,
  expectNoRequest,
  expectQueriesSettled,
  fill,
  openExecutionsTab,
  pipelineEditorReadHandlers,
  renderEditorRoutes,
  selectStepNode,
  stepNodes,
} from './pipelineTest.test-helpers';

/** 편집기를 주소에 맞게 올린다 — 목록 자리 라우트와 앱 안 이동 링크(다른 파이프라인으로)를 함께 둔다 */
function renderEditor(path: string, handlers: RequestHandler[], opts: { permissions?: string[] } = {}) {
  return renderEditorRoutes(PipelineEditorPage, {
    path,
    handlers,
    permissions: opts.permissions,
    extraRoutes: <Route path="/pipelines" element={<p>목록 화면 자리</p>} />,
    outside: <Link to="/pipelines/2">두번째로 이동</Link>,
  });
}

/** 서버 오류 응답의 안내 문구 */
const SERVER_ERROR_MESSAGE = '서버 오류가 발생했습니다.';

afterEach(() => {
  vi.useRealTimers();
});

describe('편집기 — 탭 전환과 실행 이력 표 (pipeline-editor.spec)', () => {
  it('트리거 탭으로 전환하면 「새 트리거」 버튼이 보인다', async () => {
    const { user } = renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    expect(await screen.findByRole('tab', { name: '개요' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('tab', { name: '트리거' }));
    expect(await screen.findByRole('button', { name: /새 트리거/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '트리거' })).toHaveAttribute('aria-selected', 'true');
  });

  it('실행 이력 탭에는 머리글·완료/실패 배지·소요시간이 표시된다', async () => {
    const { user } = renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    await openExecutionsTab(user);
    expect(await screen.findByRole('columnheader', { name: '상태' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '실행자' })).toBeInTheDocument();
    // 머리글 1행 + 데이터 2행
    const rows = await screen.findAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1].querySelector('[data-slot="badge"]')).toHaveTextContent('완료');
    expect(rows[2].querySelector('[data-slot="badge"]')).toHaveTextContent('실패');
    // createExecution 기본값: 00:00:00 → 00:01:00 = 「1분」(초 나머지가 0 이면 분만)
    expect(within(rows[1]).getByText('1분')).toBeInTheDocument();
  });

  it('실행중(RUNNING)이고 시작 시각에 존 표기가 없어도 소요시간은 KST 오인 없이 짧게 표시된다 (#533)', async () => {
    // 브라우저 시각을 고정 — 시험 환경 TZ 는 Asia/Seoul(vitest.config)이라 존 없는 문자열을 지역 시각으로 읽으면 9시간 차이가 난다
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2024-01-01T00:00:05Z'));
    const { user } = renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1/executions`, () =>
        HttpResponse.json(
          createPageResponse([
            createExecution({ id: 1, pipelineId: 1, status: 'RUNNING', startedAt: '2024-01-01T00:00:00', completedAt: null }),
          ]),
        ),
      ),
      ...pipelineEditorReadHandlers(1),
    ]);
    await openExecutionsTab(user);
    const row = (await screen.findAllByRole('row'))[1];
    expect(within(row).getByText('5초')).toBeInTheDocument();
    expect(within(row).queryByText(/9시간|540분/)).toBeNull();
  });

  it('트리거 탭에는 등록된 트리거 이름과 스케줄 배지가 표시된다', async () => {
    const { user } = renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1/triggers`, () =>
        HttpResponse.json([createTrigger({ id: 1, pipelineId: 1, name: '매일 실행', triggerType: 'SCHEDULE' })]),
      ),
      ...pipelineEditorReadHandlers(1),
    ]);
    await user.click(await screen.findByRole('tab', { name: '트리거' }));
    expect(await screen.findByText('매일 실행')).toBeInTheDocument();
    const badges = Array.from(document.querySelectorAll('[data-slot="badge"]')).filter((b) => /스케줄/.test(b.textContent ?? ''));
    expect(badges).toHaveLength(1);
  });
});

describe('편집기 — 실행 이력 빈 상태·조회 실패 (WD-884)', () => {
  it('실행 이력이 없으면 빈 상태 문구와 「실행」 버튼·트리거 안내를 보인다', async () => {
    const { user } = renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1/executions`, () => HttpResponse.json(createPageResponse([]))),
      ...pipelineEditorReadHandlers(1),
    ]);
    await openExecutionsTab(user);
    expect(await screen.findByText('실행 기록이 없습니다.')).toBeInTheDocument();
    expect(
      await screen.findByText('상단의 「실행」 버튼으로 첫 실행을 시작할 수 있습니다. 트리거를 추가하면 자동으로 실행됩니다.'),
    ).toBeInTheDocument();
  });

  it('실행 권한이 없으면 빈 상태가 실행 버튼 대신 기록이 쌓이는 때를 안내한다', async () => {
    const { user } = renderEditor(
      '/pipelines/1',
      [http.get(`${API}/pipelines/1/executions`, () => HttpResponse.json(createPageResponse([]))), ...pipelineEditorReadHandlers(1)],
      { permissions: ['pipeline:read'] },
    );
    await openExecutionsTab(user);
    expect(await screen.findByText('실행 기록이 없습니다.')).toBeInTheDocument();
    expect(
      await screen.findByText('실행 권한이 있는 사용자가 실행하거나 트리거가 실행하면 이곳에 기록이 쌓입니다.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/상단의 「실행」 버튼/)).toBeNull();
  });

  it('실행 권한만 있고 트리거 쓰기 권한이 없으면 트리거 추가 안내를 빼고 실행 버튼만 안내한다', async () => {
    const { user } = renderEditor(
      '/pipelines/1',
      [http.get(`${API}/pipelines/1/executions`, () => HttpResponse.json(createPageResponse([]))), ...pipelineEditorReadHandlers(1)],
      { permissions: ['pipeline:read', 'pipeline:execute', 'trigger:read'] },
    );
    await openExecutionsTab(user);
    expect(await screen.findByText('상단의 「실행」 버튼으로 첫 실행을 시작할 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/트리거를 추가하면/)).toBeNull();
  });

  it('실행 이력 응답이 오기 전에는 첫 실행 안내 문구를 보이지 않는다', async () => {
    const gate = createGate();
    const { user, queryClient } = renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1/executions`, async () => {
        await gate.promise;
        return HttpResponse.json(createPageResponse([]));
      }),
      ...pipelineEditorReadHandlers(1),
    ]);
    await openExecutionsTab(user);
    expect(await screen.findByText('실행 기록이 없습니다.')).toBeInTheDocument();
    // 응답이 붙잡힌 채라 「빈 결과 확인 전」이다 — 안내가 있으면 실제 기록 유무를 모르는 채 말하는 것
    expect(screen.queryByText(/첫 실행을 시작할 수 있습니다/)).toBeNull();
    expect(screen.queryByText(/이곳에 기록이 쌓입니다/)).toBeNull();

    // 응답이 오면 확인된 빈 상태가 되어 안내가 나온다(붙잡은 동안 안 보인 것이 요청 지연 때문임을 확인)
    gate.release();
    expect(await screen.findByText(/첫 실행을 시작할 수 있습니다/)).toBeInTheDocument();
    await expectQueriesSettled(queryClient);
  });

  it('실행 이력 조회가 실패하면 「실행 기록이 없습니다」 대신 오류 안내와 다시 시도 버튼을 보이고, 다시 시도하면 목록이 나온다', async () => {
    let fail = true;
    const { user } = renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1/executions`, () =>
        fail
          ? errorResponse(500, SERVER_ERROR_MESSAGE)
          : HttpResponse.json(createPageResponse([createExecution({ id: 5, pipelineId: 1 })])),
      ),
      ...pipelineEditorReadHandlers(1),
    ]);
    await openExecutionsTab(user);
    const alert = await screen.findByRole('alert', {}, { timeout: 5000 });
    expect(alert).toHaveTextContent('서버 오류가 발생했습니다.');
    expect(screen.queryByText('실행 기록이 없습니다.')).toBeNull();
    expect(screen.queryByText(/첫 실행을 시작할 수 있습니다/)).toBeNull();

    fail = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('link', { name: '5' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('실행 이력 조회가 404 면 서버 문구를 보이고 다시 시도 버튼은 두지 않는다', async () => {
    const message = '파이프라인을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';
    const { user } = renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1/executions`, () =>
        errorResponse(404, message),
      ),
      ...pipelineEditorReadHandlers(1),
    ]);
    await openExecutionsTab(user);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(screen.queryByText('실행 기록이 없습니다.')).toBeNull();
    expect(within(alert).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('뒤쪽 페이지 조회가 실패하면 「첫 페이지로」 로 돌아갈 수 있다', async () => {
    const pages = executionListHandler((pageNo) =>
      pageNo > 0
        ? errorResponse(500, SERVER_ERROR_MESSAGE)
        : createPageResponse([createExecution({ id: 10, pipelineId: 1 })], { page: 0, size: 1, totalElements: 2, totalPages: 2 }),
    );
    const { user } = renderEditor('/pipelines/1', [pages.handler, ...pipelineEditorReadHandlers(1)]);
    await openExecutionsTab(user);
    await user.click(await screen.findByRole('button', { name: '다음 페이지' }));

    const alert = await screen.findByRole('alert', {}, { timeout: 5000 });
    expect(alert).toHaveTextContent('서버 오류가 발생했습니다.');
    await user.click(within(alert).getByRole('button', { name: '첫 페이지로' }));
    expect(await screen.findByRole('link', { name: '10' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('편집기 — 앱 안에서 다른 파이프라인으로 옮길 때 (WD-884 리뷰 후속)', () => {
  /** 파이프라인 2 의 상세·이력을 응답 붙잡기와 함께 준다 */
  function pipeline2Handlers(gate: ReturnType<typeof createGate>, requested: unknown[]) {
    return [
      http.get(`${API}/pipelines/2`, () => HttpResponse.json(createPipelineDetail({ id: 2, name: '두번째 파이프라인' }))),
      http.get(`${API}/pipelines/2/executions`, async ({ request }) => {
        requested.push(request.url);
        await gate.promise;
        return HttpResponse.json(createPageResponse([createExecution({ id: 91, pipelineId: 2 })]));
      }),
      ...pipelineEditorReadHandlers(2),
    ];
  }

  it('0건이던 파이프라인에서 옮기는 동안 첫 실행 안내를 보이지 않는다', async () => {
    const gate = createGate();
    const requested: unknown[] = [];
    const { user } = renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1/executions`, () => HttpResponse.json(createPageResponse([]))),
      ...pipeline2Handlers(gate, requested),
      ...pipelineEditorReadHandlers(1),
    ]);
    await openExecutionsTab(user);
    expect(await screen.findByText(/첫 실행을 시작할 수 있습니다/)).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: '두번째로 이동' }));
    // 파이프라인 2 로 실제 다시 그려졌고 이력 요청이 붙잡힌 상태인지 먼저 본다(이동이 조용히 무시된 경우를 막는다)
    expect((await screen.findAllByText('두번째 파이프라인')).length).toBeGreaterThan(0);
    await waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(1));
    // 이전 파이프라인의 빈 목록(placeholder)이 「이 파이프라인이 비었다」는 확인으로 읽히면 안 된다
    expect(screen.queryByText(/첫 실행을 시작할 수 있습니다/)).toBeNull();

    gate.release();
    expect(await screen.findByRole('link', { name: '91' })).toBeInTheDocument();
  });

  it('옮기는 동안 이전 파이프라인의 실행 행·페이지 나눔이 보이지 않는다', async () => {
    const gate = createGate();
    const requested: unknown[] = [];
    const { user } = renderEditor('/pipelines/1', [...pipeline2Handlers(gate, requested), ...pipelineEditorReadHandlers(1)]);
    await openExecutionsTab(user);
    expect(await screen.findByRole('link', { name: '1' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: '두번째로 이동' }));
    expect((await screen.findAllByText('두번째 파이프라인')).length).toBeGreaterThan(0);
    await waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(1));
    // 잘못된 파이프라인의 실행 id 로 이동·취소하지 않도록 1번의 행이 남아 있으면 안 된다
    expect(screen.queryByRole('link', { name: '1' })).toBeNull();
    expect(screen.queryByRole('link', { name: '2' })).toBeNull();

    gate.release();
    expect(await screen.findByRole('link', { name: '91' })).toBeInTheDocument();
  });

  it('뒤쪽 페이지를 보다 다른 파이프라인으로 옮기면 첫 페이지(page=0)부터 요청한다', async () => {
    const pipeline1 = executionListHandler((pageNo) =>
      createPageResponse([createExecution({ id: 10 + pageNo, pipelineId: 1 })], { page: pageNo, size: 1, totalElements: 2, totalPages: 2 }),
    );
    const pipeline2 = executionListHandler(() => createPageResponse([createExecution({ id: 91, pipelineId: 2 })]), 2);
    const { user } = renderEditor('/pipelines/1', [
      pipeline1.handler,
      pipeline2.handler,
      http.get(`${API}/pipelines/2`, () => HttpResponse.json(createPipelineDetail({ id: 2, name: '두번째 파이프라인' }))),
      ...pipelineEditorReadHandlers(2),
      ...pipelineEditorReadHandlers(1),
    ]);
    await openExecutionsTab(user);
    await user.click(await screen.findByRole('button', { name: '다음 페이지' }));
    expect(await screen.findByRole('link', { name: '11' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: '두번째로 이동' }));
    expect(await screen.findByRole('link', { name: '91' })).toBeInTheDocument();
    const requested = pipeline2.calls.map((url) => Number(url.searchParams.get('page') ?? 0));
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((p) => p === 0)).toBe(true);
  });
});

describe('편집기 — 없는 파이프라인·잘못된 id (#19·#544·WD-568)', () => {
  /** 파이프라인 999 는 없다 — 상세만 404, 나머지 조회는 빈 응답 */
  const notFoundHandlers = [
    http.get(`${API}/pipelines/999`, () => HttpResponse.json({ message: '파이프라인을 찾을 수 없습니다.' }, { status: 404 })),
    http.get(`${API}/pipelines/999/executions`, () => HttpResponse.json(createPageResponse([]))),
    http.get(`${API}/pipelines/999/triggers`, () => HttpResponse.json([])),
    http.get(`${API}/pipelines/999/trigger-events`, () => HttpResponse.json([])),
    http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([], { size: 1000 }))),
  ];

  it('존재하지 않는 파이프라인 id 는 에러 안내와 목록 이동 버튼을 보이고 빈 에디터는 그리지 않는다', async () => {
    renderEditor('/pipelines/999', notFoundHandlers);
    expect(await screen.findByText('파이프라인을 찾을 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '목록으로' })).toBeInTheDocument();
    // 빈 에디터 헤더(이름 칸)는 없어야 한다 — 회귀 방지
    expect(screen.queryByRole('textbox', { name: '파이프라인 이름' })).toBeNull();
    expect(screen.queryByText('파이프라인 이름')).toBeNull();
  });

  it('없는 파이프라인에서 「목록으로」 를 누르면 파이프라인 목록 주소로 이동한다', async () => {
    const { user, location } = renderEditor('/pipelines/999', notFoundHandlers);
    await user.click(await screen.findByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/pipelines'));
    expect(await screen.findByText('목록 화면 자리')).toBeInTheDocument();
  });

  it('비숫자 id(/pipelines/abc)는 신규 생성 폼 대신 찾을 수 없음 안내를 보이고 NaN 을 노출하지 않으며 상세를 조회하지 않는다 (#544)', async () => {
    const detail = captureRequests('get', '/pipelines/abc');
    renderEditor('/pipelines/abc', [detail.handler, http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([], { size: 1000 })))]);
    expect(await screen.findByText('파이프라인을 찾을 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '목록으로' })).toBeInTheDocument();
    // 신규 생성 폼으로 오분류되지 않는다
    expect(screen.queryByText('새 파이프라인')).toBeNull();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    // 리터럴 NaN 텍스트가 새지 않는다
    expect(screen.queryByText('NaN', { exact: true })).toBeNull();
    await expectNoRequest(detail.calls);
  });

  it.each(['/pipelines/%20', '/pipelines/0', '/pipelines/0/executions/5'])(
    '잘못된 id(%s)는 신규 생성 폼 대신 찾을 수 없음 안내를 보이고 어떤 조회도 하지 않는다 (WD-568)',
    async (path) => {
      // 잘못된 id(0·공백)로 상세·하위 API 를 부르면 이 핸들러가 붙잡는다
      const wrong: { url: URL; body: unknown }[] = [];
      renderEditor(path, [
        http.all(/\/api\/v1\/pipelines\/(0|%20)(\/|$)/, ({ request }) => {
          wrong.push({ url: new URL(request.url), body: undefined });
          return HttpResponse.json({}, { status: 404 });
        }),
        http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([], { size: 1000 }))),
      ]);
      expect(await screen.findByText('파이프라인을 찾을 수 없습니다.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '목록으로' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 1, name: '새 파이프라인' })).toBeNull();
      expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
      await expectNoRequest(wrong);
    },
  );

  it('쿼리가 붙은 /pipelines/new?from=list 도 새 파이프라인 생성 화면으로 열린다 (WD-568)', async () => {
    renderEditor('/pipelines/new?from=list', pipelineEditorReadHandlers());
    expect(await screen.findByRole('heading', { level: 1, name: '새 파이프라인' })).toBeInTheDocument();
    expect(screen.queryByText('파이프라인을 찾을 수 없습니다.')).toBeNull();
  });
});

describe('편집기 — 머리글 제목 (WCAG 2.4.6·1.3.1)', () => {
  it('신규 생성 페이지에는 「새 파이프라인」 h1 이 있다 (#63)', async () => {
    renderEditor('/pipelines/new', pipelineEditorReadHandlers());
    expect(await screen.findByRole('heading', { level: 1, name: '새 파이프라인' })).toBeInTheDocument();
  });

  it('기존 파이프라인 편집 페이지에는 파이프라인 이름이 h1 으로 노출된다', async () => {
    renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1`, () => HttpResponse.json(createPipelineDetail({ id: 1, name: '월간 매출 ETL' }))),
      ...pipelineEditorReadHandlers(1),
    ]);
    expect(await screen.findByRole('heading', { level: 1, name: '월간 매출 ETL' })).toBeInTheDocument();
  });

  it('이미 저장된 보이지 않는 이름은 제목·머리글·개요에 대체 이름으로 보인다 (WD-2072)', async () => {
    renderEditor('/pipelines/1', [
      http.get(`${API}/pipelines/1`, () => HttpResponse.json(createPipelineDetail({ id: 1, name: '\u200b' }))),
      ...pipelineEditorReadHandlers(1),
    ]);
    expect(await screen.findByRole('heading', { level: 1, name: '파이프라인 편집' })).toBeInTheDocument();
    // 조회 모드 머리글의 이름 자리
    expect(await screen.findByText('파이프라인 이름')).toBeInTheDocument();
    expect(screen.queryByText('\u200b')).toBeNull();
  });

  it('트리거 탭의 헤딩이 h1 → h2 → h3 순서로 단계를 건너뛰지 않는다 (WD-1226)', async () => {
    // h1 은 편집기 페이지 소속이라 트리거 탭만 올려서는 잴 수 없다 — 편집기를 올려 탭을 연 뒤 문서 순서로 읽는다
    const { user } = renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    await user.click(await screen.findByRole('tab', { name: '트리거' }));
    // 섹션 제목이 그려진 뒤에 헤딩 목록을 읽는다(렌더 전 빈 목록으로 비교하는 것을 방지)
    expect(await screen.findByRole('heading', { name: '최근 트리거 이벤트' })).toBeInTheDocument();
    const tags = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((h) => h.tagName);
    expect(tags).toEqual(['H1', 'H2', 'H3']);
  });
});

describe('편집기 — 뒤로 가기 링크 (WD-527·#550)', () => {
  const BACK_NAME = '파이프라인 목록으로';

  it.each([
    ['기존 파이프라인 상세', '/pipelines/1'],
    ['새 파이프라인', '/pipelines/new'],
  ])('%s: 이름 있는 링크 하나만 있고 버튼이 중첩되지 않는다', async (_label, path) => {
    renderEditor(path, pipelineEditorReadHandlers(1));
    const link = await screen.findByRole('link', { name: BACK_NAME });
    expect(screen.getAllByRole('link', { name: BACK_NAME })).toHaveLength(1);
    expect(link).toHaveAttribute('href', '/pipelines');
    // 같은 이름의 버튼 역할이 남아 있으면 Tab 정지·스크린리더 안내가 두 번 생긴다
    expect(screen.queryByRole('button', { name: BACK_NAME })).toBeNull();
    // 링크 안 버튼(대화형 요소 중첩)은 머리글 어디에도 없어야 한다
    const headers = Array.from(document.querySelectorAll('header')).filter((h) => h.contains(link));
    expect(headers).toHaveLength(1);
    expect(headers[0].querySelectorAll('a button')).toHaveLength(0);
  });

  it.each([
    ['기존 파이프라인 상세', '/pipelines/1'],
    ['새 파이프라인', '/pipelines/new'],
  ])('%s: 링크를 누르면 파이프라인 목록 주소로 이동한다', async (_label, path) => {
    const { user, location } = renderEditor(path, pipelineEditorReadHandlers(1));
    await user.click(await screen.findByRole('link', { name: BACK_NAME }));
    await waitFor(() => expect(location()).toBe('/pipelines'));
    expect(await screen.findByText('목록 화면 자리')).toBeInTheDocument();
  });

  it('편집 중(미저장 변경) 뒤로 가기 링크를 누르면 이탈 가드가 막고, 이탈을 확정하면 목록으로 간다 (#550)', async () => {
    const { user, location } = renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    // 편집 모드 진입 → 스텝 추가로 dirty 상태
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await user.click(screen.getAllByRole('button', { name: '스텝 추가' })[0]);
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled());

    await user.click(screen.getByRole('link', { name: BACK_NAME }));
    // 확인 창이 뜨고 목록으로 바로 이동하지 않는다
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
    expect(location()).toBe('/pipelines/1');

    await user.click(within(dialog).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/pipelines'));
  });
});

describe('편집기 — 없는 실행 id 로 직접 접근 (#47)', () => {
  it('실행 조회가 400 이면 오류 토스트를 보이고 파이프라인 주소로 되돌아온다', async () => {
    const { location } = renderEditor('/pipelines/1/executions/9999', [
      http.get(`${API}/pipelines/1/executions/9999`, () => new HttpResponse(null, { status: 400 })),
      ...pipelineEditorReadHandlers(1),
    ]);
    expect(await screen.findByText('실행 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/pipelines/1'));
  });
});

describe('편집기 — 이름 안내·필수 표시 (WD-812·WD-1090)', () => {
  const HINT = '파이프라인 이름을 입력하세요.';

  /** 새 파이프라인 편집기를 열고 이름 칸을 돌려준다 */
  async function openNew() {
    const view = renderEditor('/pipelines/new', pipelineEditorReadHandlers());
    const nameInput = await screen.findByRole('textbox', { name: '파이프라인 이름' });
    return { ...view, nameInput };
  }

  /** 기존 파이프라인을 수정 모드로 열고 이름 칸을 돌려준다 */
  async function openEditing(extra: RequestHandler[] = []) {
    const view = renderEditor('/pipelines/1', [...extra, ...pipelineEditorReadHandlers(1)]);
    await view.user.click(await screen.findByRole('button', { name: '수정' }));
    const nameInput = await screen.findByRole('textbox', { name: '파이프라인 이름' });
    return { ...view, nameInput };
  }

  const saveButton = () => screen.getByRole('button', { name: '저장' });

  it('새 파이프라인: 이름이 비어 있으면 안내가 보이고 이름 칸에 이어진다 — 미저장 표시는 없다', async () => {
    const { nameInput } = await openNew();
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(nameInput.getAttribute('aria-describedby')).toMatch(/pipeline-name-hint/);
    // 아직 손대지 않아 변경이 없으므로 안내만 보이고 미저장 표시는 없다
    expect(screen.queryByText('미저장 변경사항')).toBeNull();
  });

  it('이름을 입력하면 안내가 사라지고 미저장 변경사항 줄이 보이며 저장이 켜진다', async () => {
    const { user, nameInput } = await openNew();
    await fill(user, nameInput, '일일 집계');
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });

  it('공백만 넣으면 안내가 다시 보이고 미저장 변경사항도 함께 보인다', async () => {
    const { user, nameInput } = await openNew();
    await fill(user, nameInput, '   ');
    expect(screen.getByText(HINT)).toBeInTheDocument();
    // 이름이 비어도 편집 중이라는 표시는 잃지 않는다
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
  });

  it('폭 없는 문자만 넣으면 공백만일 때처럼 안내가 보이고 저장이 꺼진다 (WD-2072)', async () => {
    const { user, nameInput } = await openNew();
    await fill(user, nameInput, '\u200b\u200b');
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('글자에 섞인 폭 없는 문자는 이름으로 받는다 (WD-2072)', async () => {
    const { user, nameInput } = await openNew();
    await fill(user, nameInput, '집계\u200b');
    expect(screen.queryByText(HINT)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  it('새 파이프라인: 이름 칸 옆 필수 표시(*)는 늘 보이고 칸은 aria-required 다', async () => {
    const { user, nameInput } = await openNew();
    const marker = screen.getByTestId('pipeline-name-required');
    expect(marker).toHaveTextContent('*');
    // 장식 표시는 스크린리더에서 감추고, 필수임은 칸 속성으로 읽힌다
    expect(marker).toHaveAttribute('aria-hidden', 'true');
    expect(nameInput).toHaveAttribute('aria-required', 'true');
    // 이름을 채워도 필수 표시는 그대로 남는다(안내와 달리 늘 보인다)
    await fill(user, nameInput, '일일 집계');
    expect(screen.getByTestId('pipeline-name-required')).toBeInTheDocument();
  });

  it('기존 파이프라인 보기 모드에는 안내도 필수 표시도 없다', async () => {
    renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    expect(await screen.findByRole('tab', { name: '개요' })).toBeInTheDocument();
    expect(screen.queryByText(HINT)).toBeNull();
    // 보기 모드는 이름이 글자로만 보여 필수 표시도 없다
    expect(screen.queryByTestId('pipeline-name-required')).toBeNull();
  });

  it('수정 모드에서 이름을 지우면 안내가 보이고 칸에 이어지며 저장은 꺼진다 (WD-1090)', async () => {
    const { user, nameInput } = await openEditing();
    await fill(user, nameInput, '');
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(nameInput.getAttribute('aria-describedby')).toMatch(/pipeline-name-hint/);
    // 이름을 지운 것도 변경이므로 미저장 표시가 안내와 함께 보인다
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
    // 안내가 보이는 동안에는 저장 버튼도 꺼져 안내와 버튼 상태가 어긋나지 않는다
    expect(saveButton()).toBeDisabled();
  });

  it('이름이 공백만이면 저장 버튼이 꺼지고 안내에 이어진다 (WD-1090)', async () => {
    const { user, nameInput } = await openEditing();
    await fill(user, nameInput, '   ');
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(saveButton().getAttribute('aria-describedby')).toMatch(/pipeline-name-hint/);
  });

  it('공백 이름에 글자를 넣으면 저장 버튼이 다시 켜지고 다듬은 이름으로 저장한다 (WD-1090)', async () => {
    const put = captureRequests('put', '/pipelines/1', () => ({}));
    const { user, nameInput } = await openEditing([put.handler]);
    await fill(user, nameInput, '   ');
    expect(saveButton()).toBeDisabled();

    await fill(user, nameInput, ' 새 이름 ');
    expect(saveButton()).toBeEnabled();
    expect(saveButton().getAttribute('aria-describedby') ?? '').not.toMatch(/pipeline-name-hint/);
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { name: string }).name).toBe('새 이름');
  });

  it('새 파이프라인에서 이름에 공백만 넣으면 변경이 있어도 저장이 꺼진다 (WD-1090)', async () => {
    const { user, nameInput } = await openNew();
    await fill(user, nameInput, '  ');
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('이름이 공백이면 「저장 후 실행」이 꺼지고 창 설명에 안내가 들어간다 (WD-1090)', async () => {
    const { user, nameInput } = await openEditing();
    await fill(user, nameInput, '   ');
    await user.click(screen.getByRole('button', { name: '실행' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: '저장 후 실행' })).toBeDisabled();
    expect(within(dialog).getByText(HINT)).toBeInTheDocument();
    // 안내가 창 설명(aria-describedby 대상) 안에 있어 창이 열릴 때 함께 읽힌다
    expect(dialog).toHaveAccessibleDescription(/파이프라인 이름을 입력하세요/);
  });
});

describe('편집기 — 스텝 추가·이름·저장 본문 (pipeline-editor-interactive.spec)', () => {
  /** 새 파이프라인 편집기를 연다 */
  function openNew() {
    return renderEditor('/pipelines/new', pipelineEditorReadHandlers());
  }

  const nodeCount = () => stepNodes().length;

  it('빈 상태에서 「스텝 추가」 를 누르면 빈 안내가 사라지고 첫 스텝과 자동 정렬 버튼이 생긴다', async () => {
    const { user } = openNew();
    expect(await screen.findByText('첫 번째 스텝을 추가하세요')).toBeInTheDocument();
    expect(nodeCount()).toBe(0);
    await clickAddStep(user);
    await waitFor(() => expect(screen.queryByText('첫 번째 스텝을 추가하세요')).toBeNull());
    expect(screen.getByRole('button', { name: '자동 정렬' })).toBeInTheDocument();
    expect(nodeCount()).toBe(1);
  });

  // 엣지(.react-flow__edge)는 happy-dom 에서 아예 그려지지 않아(노드 크기를 못 재 엣지를 안 만든다) 「0개」 단언이 거짓 통과한다 — E2E 에 남겼다.
  it('툴바로 스텝을 3개 연속 추가하면 캔버스에 노드 3개가 있다 — 겹침·엣지는 E2E (#668)', async () => {
    const { user } = openNew();
    await clickAddStep(user);
    await screen.findByRole('button', { name: '자동 정렬' });
    await clickAddStep(user);
    await clickAddStep(user);
    await waitFor(() => expect(nodeCount()).toBe(3));
  });

  it('노드 우상단 X 버튼은 확인 창을 먼저 띄우고 취소하면 스텝이 남으며 「삭제」 에서만 지워진다 (#536)', async () => {
    const { user } = openNew();
    await clickAddStep(user);
    await screen.findByRole('button', { name: '자동 정렬' });

    // 패널을 열지 않고 노드의 X(스텝 삭제) 버튼을 곧바로 누른다
    await user.click(screen.getAllByRole('button', { name: '스텝 삭제' })[0]);
    let dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/정말 이 스텝을 삭제하시겠습니까\?/)).toBeInTheDocument();
    expect(screen.queryByText('첫 번째 스텝을 추가하세요')).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(nodeCount()).toBe(1);

    await user.click(screen.getAllByRole('button', { name: '스텝 삭제' })[0]);
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    expect(await screen.findByText('첫 번째 스텝을 추가하세요')).toBeInTheDocument();
  });

  it('수정 모드에는 파이프라인 이름 입력이 헤더에 하나뿐이다 — 이중 dispatch 방지 (#32)', async () => {
    const { user } = renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await screen.findByRole('textbox', { name: '파이프라인 이름' });
    expect(screen.getAllByPlaceholderText('파이프라인 이름')).toHaveLength(1);
  });

  it('이름 입력란은 「파이프라인 이름」 이름으로 찾히고 값을 바꿔도 이름이 유지된다 (WD-590)', async () => {
    const { user } = renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    await user.click(await screen.findByRole('button', { name: '수정' }));
    const nameInput = await screen.findByRole('textbox', { name: '파이프라인 이름' });
    expect(screen.getAllByRole('textbox', { name: '파이프라인 이름' })).toHaveLength(1);
    await fill(user, nameInput, '야간 적재');
    expect(nameInput).toHaveValue('야간 적재');
    expect(screen.getByRole('textbox', { name: '파이프라인 이름' })).toBe(nameInput);
  });

  it('이름을 바꿔 저장하면 요청 본문에 새 이름만 담긴다 — 중복 문자열 없음', async () => {
    const put = captureRequests('put', '/pipelines/1', () => ({ updatedAt: '2026-12-13T10:00:00' }));
    const { user } = renderEditor('/pipelines/1', [put.handler, ...pipelineEditorReadHandlers(1)]);
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await fill(user, await screen.findByRole('textbox', { name: '파이프라인 이름' }), '새 파이프라인 이름');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { name: string }).name).toBe('새 파이프라인 이름');
  });

  it('DAG 컨트롤 패널의 4개 버튼이 한국어 aria-label 로 노출되고 영문 라벨은 없다 (#72)', async () => {
    const { user } = renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    await user.click(await screen.findByRole('button', { name: '수정' }));
    expect(await screen.findByLabelText('다이어그램 컨트롤')).toBeInTheDocument();
    for (const name of ['확대', '축소', '전체 보기', '상호작용 잠금/해제']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    for (const name of ['Zoom In', 'Zoom Out', 'Fit View', 'Toggle Interactivity']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});

describe('편집기 — 수정 취소 확인 (#132)', () => {
  /** 기존 파이프라인을 수정 모드로 열고 이름을 바꾼다 */
  async function editNameThenCancel(change: boolean) {
    const view = renderEditor('/pipelines/1', pipelineEditorReadHandlers(1));
    await view.user.click(await screen.findByRole('button', { name: '수정' }));
    if (change) await fill(view.user, await screen.findByRole('textbox', { name: '파이프라인 이름' }), '변경된 이름');
    await view.user.click(screen.getByRole('button', { name: '취소' }));
    return view;
  }

  it('미저장 변경이 있으면 취소 버튼이 확인 창을 띄운다', async () => {
    await editNameThenCancel(true);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('변경사항을 취소하시겠습니까?')).toBeInTheDocument();
  });

  it('「계속 편집」 을 누르면 창이 닫히고 편집 모드(저장 버튼)가 유지된다', async () => {
    const { user } = await editNameThenCancel(true);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '계속 편집' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument();
  });

  it('「변경사항 취소」 를 누르면 편집 모드가 끝나 「수정」 버튼이 돌아온다', async () => {
    const { user } = await editNameThenCancel(true);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '변경사항 취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByRole('button', { name: '수정' })).toBeInTheDocument();
  });

  it('변경이 없으면 확인 창 없이 곧바로 편집이 끝난다', async () => {
    await editNameThenCancel(false);
    expect(await screen.findByRole('button', { name: '수정' })).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('편집기 — 옛 apiConfig.url 키로 저장된 API 호출 스텝 (WD-925)', () => {
  const LEGACY_URL = 'https://legacy.example.com/data';

  /** 옛 url 키만 가진 API_CALL 스텝 한 개 — 연결 없음 */
  const legacyStep = createStep({
    id: 11,
    name: 'api1',
    description: '',
    scriptType: 'API_CALL',
    scriptContent: '',
    apiConfig: { url: LEGACY_URL, method: 'GET', headers: {}, queryParams: {} },
    apiConnectionId: null,
  });

  /** 편집기를 열고 스텝 카드를 눌러 「기본 설정」 이 그려진 URL 칸을 돌려주는 함수 */
  function openLegacy(extra: RequestHandler[] = []) {
    const view = renderEditor('/pipelines/1', [
      ...extra,
      http.get(`${API}/api-connections/selectable`, () => HttpResponse.json([])),
      ...pipelineEditorReadHandlers(1, { steps: [legacyStep] }),
    ]);
    const openStep = async () => {
      await selectStepNode();
      await screen.findByText('기본 설정');
      return screen.getByPlaceholderText(API_FULL_URL_PLACEHOLDER);
    };
    return { ...view, openStep };
  }

  it('보기·편집 모두 옛 url 이 URL 칸에 보인다', async () => {
    const { user, openStep } = openLegacy();
    await screen.findByRole('tab', { name: '개요' });
    expect(await openStep()).toHaveValue(LEGACY_URL);
    expect(screen.queryByText('미저장 변경사항')).toBeNull();

    await user.click(screen.getByRole('button', { name: '수정' }));
    expect(screen.getByPlaceholderText(API_FULL_URL_PLACEHOLDER)).toHaveValue(LEGACY_URL);
  });

  it('다른 칸만 고쳐 저장하면 customUrl 로 보내고 url 은 없다', async () => {
    const put = captureRequests('put', '/pipelines/1', () => ({}));
    const { user, openStep } = openLegacy([put.handler]);
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await openStep();
    await fill(user, document.querySelector('#step-description') as HTMLElement, '설명 변경');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    const apiConfig = (put.calls[0].body as { steps: { apiConfig: Record<string, unknown> }[] }).steps[0].apiConfig;
    expect(apiConfig.customUrl).toBe(LEGACY_URL);
    expect(apiConfig).not.toHaveProperty('url');
  });

  it('URL 을 지우면 저장이 막히고 요청이 나가지 않는다', async () => {
    const put = captureRequests('put', '/pipelines/1', () => ({}));
    const { user, openStep } = openLegacy([put.handler]);
    await user.click(await screen.findByRole('button', { name: '수정' }));
    const urlInput = await openStep();
    await fill(user, urlInput, '');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect((await screen.findAllByText('URL을 입력하세요')).length).toBeGreaterThan(0);
    await expectNoRequest(put.calls);
  });

  it('편집을 취소하면 옛 url 값으로 돌아온다', async () => {
    const { user, openStep } = openLegacy();
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await fill(user, await openStep(), 'https://other.example.com');
    await user.click(screen.getByRole('button', { name: '취소' }));
    // 미저장 변경이 있어 확인 대화상자가 뜬다
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '변경사항 취소' }));
    expect(await screen.findByRole('button', { name: '수정' })).toBeInTheDocument();
    expect(await openStep()).toHaveValue(LEGACY_URL);
  });
});

describe('편집기 — 이름 없는 스텝은 「스텝 #n」으로 보이고 번호 배지는 숨겨진다 (WD-1049)', () => {
  // 빈 이름·공백뿐인 이름 모두 같은 대체 문구로 보인다 — 보기 모드 캔버스 노드 기준
  it.each([
    ['빈 이름', ''],
    ['공백뿐인 이름', '   '],
  ])('보기 모드에서 %s 스텝은 「스텝 #2」로 보이고 배지가 aria-hidden 이다', async (_label, name) => {
    renderEditor('/pipelines/1', pipelineEditorReadHandlers(1, { steps: [createStep(), createStep({ id: 2, name, stepOrder: 1 })] }));

    const second = await waitFor(() => {
      const found = stepNodes()[1];
      expect(found).toBeDefined();
      return found;
    });
    expect(within(second).getByText('스텝 #2', { exact: true })).toBeInTheDocument();
    expect(within(second).getByTestId('step-number-badge')).toHaveAttribute('aria-hidden', 'true');
    // 이름 있는 첫 스텝의 배지는 스크린리더에 그대로 읽힌다
    const first = stepNodes()[0];
    expect(within(first).getByTestId('step-number-badge')).not.toHaveAttribute('aria-hidden');
    expect(within(document.querySelector('.react-flow') as HTMLElement).queryByText('(이름 없음)')).toBeNull();
  });
});

/**
 * 설명 길이 상한 (WD-520) — e2e/pages/description-length-limit.spec.ts 의 「파이프라인 편집기」 1건을 옮긴 것이다.
 */
describe('편집기 — 설명 길이 상한 (WD-520)', () => {
  it('새 파이프라인의 설명 입력란이 2,000자에서 잘린다', async () => {
    const { user } = renderEditor('/pipelines/new', pipelineEditorReadHandlers());
    await screen.findByRole('heading', { level: 1, name: '새 파이프라인' });
    await expectCappedAt(user, document.getElementById('pipeline-description') as HTMLElement);
  });
});
