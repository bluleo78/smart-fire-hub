/**
 * ReportTemplatesTab — 문구 통일(WD-1499)과, E2E template-list·template-list-over-50 중 happy-dom 으로 판정되는 검증(WD-1438).
 *
 * 같은 대상을 목록은 「템플릿」, 상세·내비게이션은 「리포트 양식」으로 부르던 혼용을 없앤다.
 * 실제 요청(MSW)으로 목록을 그려 제목·버튼·검색 칸에 「템플릿」이 남지 않았는지 보고, 목록 상태(빈·실패·권한·재조회)를 본다.
 * 포커스 이동·기하(h2 크기·카드 높이·375px)·키보드 Tab·오프라인 전환은 E2E template-list.spec.ts 에 판정 태그로 남아 있다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type JsonBodyType, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';
import { expectQueriesSettled } from '@/test/screenAssertions';

import { createTemplate, createTemplates } from '../../../../e2e/factories/ai-insight.factory';
import type { ReportTemplateSummary } from '../../../api/proactive';
import { createGate } from '../../admin/adminShared.test-helpers';
import { PROACTIVE, renderAiInsight } from '../aiInsightsTest.test-helpers';
import ReportTemplatesTab from './ReportTemplatesTab';

/** 기본 양식 1건 + 커스텀 양식 1건 */
const templates: ReportTemplateSummary[] = [
  { id: 1, name: '기본 일일 점검', description: null, sectionCount: 2, builtin: true, createdAt: '2026-11-01T00:00:00', updatedAt: '2026-11-01T00:00:00' },
  { id: 2, name: '우리 팀 점검', description: null, sectionCount: 1, builtin: false, createdAt: '2026-11-02T00:00:00', updatedAt: '2026-11-02T00:00:00' },
];

describe('ReportTemplatesTab 문구 (WD-1499)', () => {
  it('제목·버튼·검색 칸이 「리포트 양식」으로 보이고 「템플릿」은 없다', async () => {
    const { container } = renderScreen(<ReportTemplatesTab />, {
      handlers: [
        // 쓰기 권한이 있어야 「새 리포트 양식」 버튼이 보인다
        ...authHandlers({ permissions: ['proactive:write'] }),
        http.get('/api/v1/proactive/templates', () => HttpResponse.json(templates)),
      ],
    });

    expect(await screen.findByRole('heading', { level: 2, name: '기본 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '커스텀 리포트 양식' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '새 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('리포트 양식 이름으로 검색...')).toBeInTheDocument();
    // 화면 어디에도 「템플릿」 문구가 남지 않는다
    expect(container.textContent).not.toContain('템플릿');
  });
});

const LIST_URL = '/ai-insights/reports?tab=templates';

/** 양식 목록 탭을 연다 — 시험 핸들러가 앞서고, 기본은 쓰기 권한 사용자 */
function renderTab(handlers: RequestHandler[], permissions?: string[]) {
  return renderAiInsight(<ReportTemplatesTab />, { path: LIST_URL, handlers, permissions });
}

/** 고정 배열을 돌려주는 목록 핸들러 */
const listOf = (templates: JsonBodyType[]) => http.get(PROACTIVE + '/templates', () => HttpResponse.json(templates));

/**
 * 응답·지연을 시험 중에 바꿀 수 있는 목록 핸들러 — 상태 코드와 본문을 바꾸고, gate 가 있으면 풀릴 때까지 응답을 붙잡는다.
 * calls 는 목록 요청 횟수다.
 */
function mutableList(first: JsonBodyType) {
  const state = { status: 200, body: first as JsonBodyType, calls: 0, gate: null as Promise<void> | null };
  const handler = http.get(PROACTIVE + '/templates', async () => {
    state.calls += 1;
    if (state.gate) await state.gate;
    return HttpResponse.json(state.body, { status: state.status });
  });
  return { state, handler };
}

/**
 * 목록 쿼리를 다시 조회시킨다 — 창 포커스·재연결·다른 변이의 무효화가 일으키는 「누르지 않은 재조회」.
 * 응답을 붙잡아 둔 시험에서 끝나기를 기다리면 멈추므로 시작만 시킨다(끝은 시험이 요청 횟수·조회 끝 대기로 본다).
 */
const refetchList = (view: ReturnType<typeof renderTab>) => {
  act(() => {
    void view.queryClient.invalidateQueries({ queryKey: ['proactive', 'templates'], exact: true });
  });
};

describe('양식 목록 — 기본·커스텀 구분과 이동', () => {
  it('기본·커스텀 양식이 나뉘어 보이고 이름이 상세 주소를 가리키는 링크다', async () => {
    renderTab([listOf(createTemplates())]);

    expect(await screen.findByRole('heading', { level: 2, name: '기본 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '커스텀 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByText('기본', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
    // 키보드로 열 수 있게 이름이 링크다(WD-335) — Tab 으로 닿는지는 E2E(@input)가 지킨다
    expect(screen.getByRole('link', { name: '일일 현황 리포트' })).toHaveAttribute('href', '/ai-insights/templates/1');
    expect(screen.getByRole('link', { name: '주간 통계 리포트' })).toHaveAttribute('href', '/ai-insights/templates/2');
    expect(screen.queryByRole('heading', { level: 3, name: '기본 리포트 양식' })).not.toBeInTheDocument();
  });

  it('커스텀 양식이 없으면 빈 상태 안내와 생성 버튼 하나만 보이고, 누르면 새 양식 화면으로 간다 (WD-1251)', async () => {
    const view = renderTab([listOf([createTemplate({ id: 1, name: '일일 현황 리포트', builtin: true })])]);

    expect(await screen.findByText('커스텀 리포트 양식 없음')).toBeInTheDocument();
    // 생성 CTA 는 빈 상태 카드 안의 하나뿐 — 머리글 버튼은 중복이라 두지 않는다
    expect(screen.getAllByRole('button', { name: '새 리포트 양식' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '첫 템플릿 만들기' })).not.toBeInTheDocument();
    // 빈 상태에서도 커스텀 섹션 제목은 h2 로 남는다(WD-892)
    expect(screen.getByRole('heading', { level: 2, name: '커스텀 리포트 양식' })).toBeInTheDocument();
    const card = screen.getByTestId('templates-empty');
    expect(within(card).getAllByRole('button', { name: '새 리포트 양식' })).toHaveLength(1);

    await view.user.click(within(card).getByRole('button', { name: '새 리포트 양식' }));
    expect(view.location()).toBe('/ai-insights/templates/new');
  });

  it('커스텀 양식이 있으면 머리글에 「새 리포트 양식」이 하나 보이고, 누르면 새 양식 화면으로 간다 (WD-1251)', async () => {
    const view = renderTab([listOf(createTemplates())]);

    const buttons = await screen.findAllByRole('button', { name: '새 리포트 양식' });
    expect(buttons).toHaveLength(1);
    await view.user.click(buttons[0]);
    expect(view.location()).toBe('/ai-insights/templates/new');
  });

  it('검색어로 커스텀 양식을 거르고 기본 양식은 늘 보이며, 일치가 없으면 빈 결과 안내를 보인다 (#547)', async () => {
    const view = renderTab([
      listOf([
        createTemplate({ id: 1, name: '기본 리포트 템플릿', builtin: true }),
        createTemplate({ id: 2, name: '일간 요약 리포트', builtin: false }),
        createTemplate({ id: 3, name: '일간 요약 리포트 (사본)', builtin: false }),
        createTemplate({ id: 4, name: '주간 통계 리포트', builtin: false }),
      ]),
    ]);
    expect(await screen.findByRole('link', { name: '일간 요약 리포트' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '일간 요약 리포트 (사본)' })).toBeInTheDocument();

    const search = screen.getByPlaceholderText('리포트 양식 이름으로 검색...');
    await view.user.type(search, '주간');

    await waitFor(() => expect(screen.queryByRole('link', { name: '일간 요약 리포트' })).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: '주간 통계 리포트' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '일간 요약 리포트 (사본)' })).not.toBeInTheDocument();
    // 기본 리포트 양식은 검색과 무관하게 보인다
    expect(screen.getByRole('link', { name: '기본 리포트 템플릿' })).toBeInTheDocument();

    await view.user.clear(search);
    await view.user.type(search, '존재하지않는템플릿');
    expect(await screen.findByText('검색 결과 없음')).toBeInTheDocument();
  });

  it('검색어 입력은 멈춘 뒤(300ms)에 한 번 반영되고, 「검색어 지우기」는 기다리지 않고 바로 돌려놓는다 (WD-1402)', async () => {
    const view = renderTab([
      listOf([
        createTemplate({ id: 2, name: '일간 요약 리포트', builtin: false }),
        createTemplate({ id: 3, name: '월간 요약 리포트', builtin: false }),
        createTemplate({ id: 4, name: '주간 통계 리포트', builtin: false }),
      ]),
    ]);
    await screen.findByRole('link', { name: '일간 요약 리포트' });

    // 입력 한 번(동기) 직후에는 아직 거르지 않는다 — 글자마다 거르면 3건이 즉시 1건으로 줄어든다
    const search = screen.getByPlaceholderText('리포트 양식 이름으로 검색...');
    fireEvent.change(search, { target: { value: '주간' } });
    expect(search).toHaveValue('주간');
    expect(screen.getByRole('link', { name: '일간 요약 리포트' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '월간 요약 리포트' })).toBeInTheDocument();

    // 300ms 가 지나면 한 번에 반영돼 「주간 통계 리포트」 만 남는다
    await waitFor(() => expect(screen.queryByRole('link', { name: '일간 요약 리포트' })).not.toBeInTheDocument());
    expect(screen.queryByRole('link', { name: '월간 요약 리포트' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '주간 통계 리포트' })).toBeInTheDocument();

    // 「검색어 지우기」 는 디바운스(300ms)보다 훨씬 짧은 제한 안에 3건을 돌려놓는다
    await view.user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(search).toHaveValue('');
    await waitFor(
      () => {
        expect(screen.getByRole('link', { name: '일간 요약 리포트' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: '월간 요약 리포트' })).toBeInTheDocument();
      },
      { timeout: 150 },
    );
  });
});

describe('양식 카드 행 클릭 판정 (WD-1291)', () => {
  afterEach(() => vi.restoreAllMocks());
  /** window.open 을 감시한다 — 새 탭 열기는 이 호출로 판정한다 */
  const spyOpen = () => vi.spyOn(window, 'open').mockReturnValue(null);
  /** 두 카드의 설명을 서로 다르게 줘 글자 칸을 이름 없이도 집을 수 있게 한다 */
  const templates = () => [
    createTemplate({ id: 1, name: '일일 현황 리포트', description: '내장 카드 설명', builtin: true }),
    createTemplate({ id: 2, name: '주간 통계 리포트', description: '사용자 카드 설명', builtin: false }),
  ];
  const targets = [
    { label: '내장 양식 카드', text: '내장 카드 설명', detail: '/ai-insights/templates/1' },
    { label: '사용자 양식 카드', text: '사용자 카드 설명', detail: '/ai-insights/templates/2' },
  ];

  describe.each(targets)('$label', ({ text, detail }) => {
    it('Ctrl 클릭은 새 탭 인자로 window.open 을 부르고 지금 화면은 목록에 남는다', async () => {
      const open = spyOpen();
      const view = renderTab([listOf(templates())]);
      const cell = await screen.findByText(text);

      await view.user.keyboard('{Control>}');
      await view.user.click(cell);
      await view.user.keyboard('{/Control}');

      expect(open.mock.calls).toEqual([[detail, '_blank', 'noopener']]);
      expect(view.location()).toBe(LIST_URL);
    });

    it('가운데 클릭은 새 탭 인자로 window.open 을 부르고 지금 화면은 목록에 남는다', async () => {
      const open = spyOpen();
      const view = renderTab([listOf(templates())]);

      await view.user.pointer({ keys: '[MouseMiddle]', target: await screen.findByText(text) });

      expect(open.mock.calls).toEqual([[detail, '_blank', 'noopener']]);
      expect(view.location()).toBe(LIST_URL);
    });

    it('글자를 고르지 않은 일반 클릭은 새 탭 없이 같은 화면에서 상세로 이동한다', async () => {
      const open = spyOpen();
      const view = renderTab([listOf(templates())]);

      await view.user.click(await screen.findByText(text));

      expect(view.location()).toBe(detail);
      expect(open).not.toHaveBeenCalled();
    });
  });
});

describe('양식 목록 조회 실패·재시도 (WD-1250·WD-1443)', () => {
  const ERROR_MSG = '요청을 처리하지 못했습니다';

  it('500 이면 서버 사유와 「다시 시도」를 보이고 빈 상태로 오인하지 않는다 (WD-1250)', async () => {
    const list = mutableList([]);
    list.state.status = 500;
    list.state.body = { message: ERROR_MSG };
    renderTab([list.handler]);

    const box = await screen.findByTestId('templates-error');
    expect(box).toHaveTextContent('리포트 양식을 불러오지 못했습니다');
    expect(within(box).getByRole('alert')).toHaveTextContent(ERROR_MSG);
    expect(within(box).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByText('커스텀 리포트 양식 없음')).not.toBeInTheDocument();
  });

  it('500 → 다시 시도 → 성공하면 목록이 보이고 실패 상자가 사라진다 (WD-1250)', async () => {
    const list = mutableList({ message: ERROR_MSG });
    list.state.status = 500;
    const view = renderTab([list.handler]);
    await view.user.click(await within(await screen.findByTestId('templates-error')).findByRole('button', { name: '다시 시도' }));
    // 아직 실패 중이라 상자가 남는다 — 응답을 바꾼 뒤 다시 누른다
    await waitFor(() => expect(list.state.calls).toBeGreaterThan(1));
    list.state.status = 200;
    list.state.body = [createTemplate({ id: 1, name: '복구된 기본 양식', builtin: true })];

    await view.user.click(await screen.findByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('복구된 기본 양식')).toBeInTheDocument();
    expect(screen.queryByTestId('templates-error')).not.toBeInTheDocument();
  });

  it('500 → 다시 시도 → 403 이면 실패 상자 대신 권한 안내로 바뀐다 (WD-1250)', async () => {
    const list = mutableList({ message: ERROR_MSG });
    list.state.status = 500;
    const view = renderTab([list.handler]);
    await screen.findByTestId('templates-error');
    list.state.status = 403;
    list.state.body = { message: '권한 없음' };

    await view.user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByTestId('templates-forbidden')).toBeInTheDocument();
    expect(screen.queryByTestId('templates-error')).not.toBeInTheDocument();
  });

  it('400 실패에는 다시 시도가 없고 서버 사유만 보인다 (WD-1250)', async () => {
    renderTab([http.get(PROACTIVE + '/templates', () => HttpResponse.json({ message: '잘못된 요청입니다' }, { status: 400 }))]);

    expect(await screen.findByTestId('templates-error')).toHaveTextContent('잘못된 요청입니다');
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('양식을 받은 뒤 재조회만 실패하면 받아 둔 목록을 유지한다 (WD-1250)', async () => {
    const list = mutableList([createTemplate({ id: 2, name: '유지 양식', builtin: false })]);
    const view = renderTab([list.handler]);
    await screen.findByRole('link', { name: '유지 양식' });

    list.state.status = 500;
    list.state.body = { message: '서버 오류' };
    refetchList(view);
    await waitFor(() => expect(list.state.calls).toBe(2));
    await expectQueriesSettled(view.queryClient);

    expect(screen.getByRole('link', { name: '유지 양식' })).toBeInTheDocument();
    expect(screen.queryByTestId('templates-error')).not.toBeInTheDocument();
  });

  // 재연결(online 이벤트)이 재조회를 일으키는 경로는 E2E template-list.spec.ts(@platform)가 지키고, 여기는 무효화로 같은 재조회 중 상태를 본다.
  it('누르지 않은 재조회가 진행되는 동안에도 실패 상자와 「다시 시도」가 유지되고 로딩 문구로 바뀌지 않는다 (WD-1250)', async () => {
    const list = mutableList({ message: ERROR_MSG });
    list.state.status = 500;
    const view = renderTab([list.handler]);
    await screen.findByTestId('templates-error');

    const gate = createGate();
    list.state.gate = gate.promise;
    const before = list.state.calls;
    try {
      refetchList(view);
      await waitFor(() => expect(list.state.calls).toBeGreaterThan(before));

      // 응답이 붙잡힌 재조회 중 — 상자가 로딩 문구로 바뀌지 않고 버튼이 그대로 있다
      expect(screen.getByTestId('templates-error')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      expect(screen.queryByText('불러오는 중...')).not.toBeInTheDocument();
    } finally {
      gate.release();
    }
    await waitFor(() => expect(screen.getByTestId('templates-error')).toHaveTextContent(ERROR_MSG));
  });

  it('403 뒤 재조회 중에도 권한 안내가 유지되고 실패 상자·로딩 문구로 바뀌지 않는다 (WD-1250)', async () => {
    const list = mutableList({ message: '권한 없음' });
    list.state.status = 403;
    const view = renderTab([list.handler]);
    await screen.findByTestId('templates-forbidden');

    const gate = createGate();
    list.state.gate = gate.promise;
    const before = list.state.calls;
    try {
      refetchList(view);
      await waitFor(() => expect(list.state.calls).toBeGreaterThan(before));

      expect(screen.queryByTestId('templates-error')).not.toBeInTheDocument();
      expect(screen.getByTestId('templates-forbidden')).toBeInTheDocument();
      expect(screen.queryByText('불러오는 중...')).not.toBeInTheDocument();
    } finally {
      gate.release();
    }
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByTestId('templates-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('templates-forbidden')).toBeInTheDocument();
  });

  describe('받아 둔 목록이 비어 있거나 기본 양식뿐인데 재조회가 실패한 경우 (WD-1443)', () => {
    /** 첫 응답(받아 둔 목록)을 보인 뒤 실패로 바꿔 재조회시킨다 */
    async function enterWithCached(first: unknown[], status = 500) {
      const list = mutableList(first);
      const view = renderTab([list.handler]);
      await screen.findByRole('heading', { level: 2, name: '커스텀 리포트 양식' });
      await expectQueriesSettled(view.queryClient);
      list.state.status = status;
      list.state.body = { message: '양식 저장소 점검 중' };
      refetchList(view);
      await waitFor(() => expect(list.state.calls).toBe(2));
      await expectQueriesSettled(view.queryClient);
      return { list, view };
    }

    it('캐시된 빈 목록 위 재조회가 500 이면 오류 상자와 「다시 시도」를 보이고 「없음」은 보이지 않는다', async () => {
      await enterWithCached([]);

      const box = await screen.findByTestId('templates-error');
      expect(box).toHaveTextContent('양식 저장소 점검 중');
      expect(within(box).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      expect(screen.queryByText('커스텀 리포트 양식 없음')).not.toBeInTheDocument();
    });

    it('재조회 실패 → 다시 시도 → 성공(여전히 빈)이면 빈 상태로 돌아오고 오류 상자가 사라진다', async () => {
      const { list, view } = await enterWithCached([]);
      await screen.findByTestId('templates-error');
      list.state.status = 200;
      list.state.body = [];

      await view.user.click(screen.getByRole('button', { name: '다시 시도' }));

      expect(await screen.findByText('커스텀 리포트 양식 없음')).toBeInTheDocument();
      expect(screen.queryByTestId('templates-error')).not.toBeInTheDocument();
    });

    it('기본 양식만 받아 둔 채 재조회가 500 이면 기본 양식은 유지하고 커스텀 자리에 오류와 「다시 시도」를 보이며, 성공하면 빈 상태로 돌아온다', async () => {
      const { list, view } = await enterWithCached([createTemplate({ id: 1, name: '유지 기본 양식', builtin: true })]);

      const box = await screen.findByTestId('templates-custom-error');
      expect(box).toHaveTextContent('양식 저장소 점검 중');
      expect(screen.getByRole('link', { name: '유지 기본 양식' })).toBeInTheDocument();
      expect(screen.queryByText('커스텀 리포트 양식 없음')).not.toBeInTheDocument();
      expect(screen.queryByTestId('templates-error')).not.toBeInTheDocument();
      // 쓰기 권한자는 커스텀 자리가 오류 상자여도 머리글의 「새 리포트 양식」으로 만들 수 있다
      expect(screen.getByRole('button', { name: '새 리포트 양식' })).toBeInTheDocument();

      list.state.status = 200;
      list.state.body = [createTemplate({ id: 1, name: '유지 기본 양식', builtin: true })];
      await view.user.click(within(box).getByRole('button', { name: '다시 시도' }));

      expect(await screen.findByText('커스텀 리포트 양식 없음')).toBeInTheDocument();
      expect(screen.queryByTestId('templates-custom-error')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: '유지 기본 양식' })).toBeInTheDocument();
    });

    it('기본 양식만 받아 둔 채 재조회 실패 → 다시 시도 → 400 이면 「다시 시도」가 사라진다', async () => {
      const { list, view } = await enterWithCached([createTemplate({ id: 1, name: '유지 기본 양식', builtin: true })]);
      const box = await screen.findByTestId('templates-custom-error');
      list.state.status = 400;

      await view.user.click(within(box).getByRole('button', { name: '다시 시도' }));

      await waitFor(() => expect(within(screen.getByTestId('templates-custom-error')).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument());
      // 초점이 오류 상자로 옮겨지는지는 E2E(@input)가 지킨다
      expect(screen.getByTestId('templates-custom-error')).toBeInTheDocument();
    });

    it('기본 양식만 받아 둔 채 재조회가 403 이면 커스텀 자리에 권한 안내를 보이고 오류 상자·다시 시도는 없다', async () => {
      await enterWithCached([createTemplate({ id: 1, name: '유지 기본 양식', builtin: true })], 403);

      expect(await screen.findByTestId('templates-custom-forbidden')).toBeInTheDocument();
      expect(screen.queryByTestId('templates-custom-error')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: '유지 기본 양식' })).toBeInTheDocument();
    });
  });
});

describe('양식 목록 50건 초과 (WD-1321)', () => {
  /** id ASC 로 정렬된 263건(빌트인 3 + 커스텀 260) */
  const all = () => [
    ...[1, 2, 3].map((id) => createTemplate({ id, name: '기본 양식 ' + id, builtin: true })),
    ...Array.from({ length: 260 }, (_, i) => createTemplate({ id: 100 + i, name: 'zzcap' + String(i).padStart(2, '0'), builtin: false })),
  ];

  /** 목록 GET 을 page·size 대로 잘라 응답한다 — 요청의 page·size 를 requests 에 남기고 failPage 면 그 page 만 500 */
  function pagedList(opts: { failPage?: number } = {}) {
    const data = all();
    const requests: { page: number; size: number }[] = [];
    const handler = http.get(PROACTIVE + '/templates', ({ request }) => {
      const params = new URL(request.url).searchParams;
      const page = Number(params.get('page') ?? 0);
      const size = Math.min(Number(params.get('size') ?? 50), 200);
      requests.push({ page, size });
      if (opts.failPage === page) return HttpResponse.json({ status: 500, message: '양식 조회 실패' }, { status: 500 });
      return HttpResponse.json(data.slice(page * size, (page + 1) * size));
    });
    return { handler, requests };
  }

  it('마지막 양식까지 모두 읽어 보이고 검색으로 찾는다', async () => {
    const paged = pagedList();
    const view = renderTab([paged.handler]);

    // 51번째 이후(서버 기본 50건 밖) 양식이 카드로 보인다
    expect(await screen.findByRole('link', { name: 'zzcap259' })).toBeInTheDocument();

    await view.user.type(screen.getByPlaceholderText('리포트 양식 이름으로 검색...'), 'zzcap259');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'zzcap258' })).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'zzcap259' })).toBeInTheDocument();

    // size=200 으로 page 0·1 두 번 나갔다(263건 → 200 + 63)
    expect(paged.requests).toEqual([
      { page: 0, size: 200 },
      { page: 1, size: 200 },
    ]);
  });

  it('page 1 요청만 500 이면 부분 목록 대신 오류 표시와 「다시 시도」를 보인다', async () => {
    const paged = pagedList({ failPage: 1 });
    renderTab([paged.handler]);

    const box = await screen.findByTestId('templates-error');
    expect(within(box).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // 읽은 page 0 의 일부 양식으로 목록을 그리지 않는다
    expect(screen.queryByRole('link', { name: 'zzcap00' })).not.toBeInTheDocument();
  });
});

/**
 * 머무는 동안의 동기화(WD-1609) — 다른 세션이 만들거나 지운 양식이 화면을 떠나지 않고도 60초 안팎에 반영돼야 한다.
 * fake timers 는 이 describe 안에서만 켠다(shouldAdvanceTime — MSW·Testing Library 의 실제 대기가 멈추지 않게). 끝나면 실제 시계로 되돌린다.
 */
describe('양식 목록 — 다른 세션 변경 반영 (WD-1609)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('머무는 동안 60초마다 양식 목록을 다시 받아 다른 세션의 생성·삭제를 반영한다 (WD-1609)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const base = createTemplate({ id: 1, name: '기본1', builtin: true });
    const list = mutableList([base, createTemplate({ id: 2, name: 'T1', builtin: false })]);
    renderTab([list.handler]);

    expect(await screen.findByRole('link', { name: 'T1' })).toBeInTheDocument();
    expect(list.state.calls).toBe(1);

    // 다른 세션이 T1 을 지우고 T2 를 만들었다
    list.state.body = [base, createTemplate({ id: 3, name: 'T2', builtin: false })];
    await vi.advanceTimersByTimeAsync(60_000);

    expect(await screen.findByRole('link', { name: 'T2' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'T1' })).not.toBeInTheDocument();
  });
});
