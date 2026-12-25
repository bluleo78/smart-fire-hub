/**
 * 스마트 작업 목록 화면(AiInsightJobsPage) 시험 — E2E job-list·job-list-keyboard-link·job-list-progressive·list-row-click·
 * job-toggle-double-click·job-toggle-rerender·workspace-jobs-progressive·job-name-truncate 에서 happy-dom 으로 판정되는 부분을 옮겼다(WD-1438).
 * 포커스 이동·히트 영역·말줄임 실측·글자 끌기 같은 입력·기하 검증은 E2E 에 @input·@layout 태그로 남아 있다.
 * 실제 API 모듈·MSW 를 쓰므로 요청 본문·횟수를 그대로 본다(ProactiveJobListPage.test.tsx 는 API 모듈을 목으로 둔 렌더 횟수 시험이다).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureRequests, expectNoRequest, expectQueriesSettled, findToast, sleep } from '@/test/screenAssertions';
import { pressTab, tapKey } from '@/test/tabPress';

import { createAdminJobRow, createJob, createJobExecution, createJobs } from '../../../e2e/factories/ai-insight.factory';
import { createGate } from '../admin/adminShared.test-helpers';
import AiInsightJobsPage from './AiInsightJobsPage';
import { expectTabSelected, goBack, jobsList, jobsListHandler, pressTabInOneRender, PROACTIVE, PROACTIVE_ADMIN, PROACTIVE_READ_ONLY, renderAiInsight } from './aiInsightsTest.test-helpers';

const LIST_URL = '/ai-insights/jobs';
const TABLE = '스마트 작업 목록';
/** 공백 없는 작업명 서버 상한(200자) */
const LONG_NAME = 'A'.repeat(200);

/** 작업 목록 화면을 연다 — 목록 응답은 handlers 가 준다 */
function renderJobs(handlers: RequestHandler[], opts: { path?: string; permissions?: string[] } = {}) {
  return renderAiInsight(<AiInsightJobsPage />, { path: opts.path ?? LIST_URL, handlers, permissions: opts.permissions });
}

/** 목록 표의 데이터 행(머리글 제외) */
const dataRows = () => within(screen.getByRole('table', { name: TABLE })).getAllByRole('row').slice(1);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('스마트 작업 목록 — 조회 실패·재조회 실패 (WD-1250)', () => {
  it('첫 조회가 500 이면 서버 사유와 「다시 시도」를 보이고 빈 상태로 떨어지지 않는다', async () => {
    renderJobs([jobsListHandler(() => HttpResponse.json({ message: '요청을 처리하지 못했습니다' }, { status: 500 }))]);

    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(within(alert).getByText('요청을 처리하지 못했습니다')).not.toHaveAttribute('aria-hidden'));
    expect(within(alert.closest('td') as HTMLElement).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByText('스마트 작업 없음')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '첫 작업 만들기' })).not.toBeInTheDocument();
  });

  it('첫 조회가 400 이면 서버 사유만 보이고 「다시 시도」는 없다', async () => {
    renderJobs([jobsListHandler(() => HttpResponse.json({ message: '잘못된 요청입니다' }, { status: 400 }))]);

    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(within(alert).getByText('잘못된 요청입니다')).not.toHaveAttribute('aria-hidden'));
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByText('스마트 작업 없음')).not.toBeInTheDocument();
  });

  it.each([
    ['500', 500, '서버 오류'],
    ['403', 403, '권한 없음'],
  ])('목록을 받은 뒤 재조회만 %s 로 실패해도 받아 둔 목록을 유지하고 오류·권한 안내로 바꾸지 않는다', async (_label, status, message) => {
    let failing = false;
    let getCalls = 0;
    const disable = captureRequests('post', '/proactive/jobs/1/disable');
    const { queryClient, user } = renderJobs([
      disable.handler,
      jobsListHandler(() => {
        getCalls += 1;
        return failing
          ? HttpResponse.json({ message }, { status })
          : HttpResponse.json([createJob({ id: 1, name: '유지 작업', enabled: true })]);
      }),
    ]);
    expect(await screen.findByText('유지 작업')).toBeInTheDocument();

    const before = getCalls;
    failing = true;
    // 끄기가 성공하면 목록 쿼리를 무효화해 재조회가 나간다 — 그 재조회만 실패시킨다
    await user.click(screen.getByRole('switch', { name: '유지 작업 활성화' }));
    await waitFor(() => expect(getCalls).toBeGreaterThan(before));
    // 실패 응답이 쿼리에 반영된 뒤에 확인한다
    await expectQueriesSettled(queryClient);

    expect(screen.getByRole('table', { name: TABLE })).toBeInTheDocument();
    expect(screen.getByText('유지 작업')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByTestId('jobs-forbidden')).not.toBeInTheDocument();
  });
});

describe('스마트 작업 목록 — 표시', () => {
  it('제목·머리글·행이 보이고 「상태」 열은 없으며 「작업」 열 머리글이 스크린리더 이름을 가진다 (#67·WD-1255)', async () => {
    renderJobs([jobsList(createJobs(3))]);

    expect(await screen.findByRole('heading', { name: '스마트 작업' })).toBeInTheDocument();
    for (const name of ['작업명', '실행 주기', '활성']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole('columnheader', { name: '상태' })).not.toBeInTheDocument();
    // 작업 버튼 열 머리글 — sr-only 이름 「작업」이 머리글에 정확히 하나
    const thead = screen.getByRole('table', { name: TABLE }).querySelector('thead') as HTMLElement;
    expect(within(thead).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);

    expect(await screen.findByText('잡 1')).toBeInTheDocument();
    expect(screen.getByText('잡 3')).toBeInTheDocument();
    // 머리글 1 + 데이터 3
    expect(screen.getAllByRole('row')).toHaveLength(4);
    // 팩토리 기본 cron '0 9 * * *' 는 「매일 오전 9시」 로 풀려 행마다 보인다
    expect(screen.getAllByText('매일 오전 9시')).toHaveLength(3);
  });

  it('빈 목록이면 빈 상태 메시지와 「첫 작업 만들기」 버튼을 보인다', async () => {
    renderJobs([jobsList([])]);

    expect(await screen.findByText('스마트 작업 없음')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '첫 작업 만들기' })).toBeInTheDocument();
  });

  it('「새 스마트 작업」을 누르면 새 작업 화면으로 이동한다', async () => {
    const { user, location } = renderJobs([jobsList(createJobs(2))]);

    await user.click(await screen.findByRole('button', { name: '새 스마트 작업' }));

    expect(location()).toBe('/ai-insights/jobs/new');
  });

  it('채널 요약에 웹훅이 한글 라벨로 보인다 (WD-994)', async () => {
    renderJobs([
      jobsList([
        createJob({
          id: 1,
          name: '웹훅 작업',
          config: {
            channels: [
              { type: 'CHAT', recipientUserIds: [], recipientEmails: [] },
              { type: 'WEBHOOK', url: 'https://example.com/hook' },
            ],
          },
        }),
      ]),
    ]);

    const row = (await screen.findByText('웹훅 작업')).closest('tr') as HTMLElement;
    expect(within(row).getByTestId('channel-summary')).toHaveTextContent('채팅 / 웹훅');
  });

  it('활성 작업의 스위치는 켜져 있고 비활성 작업은 꺼져 있으며 「비활성」 배지는 없다 (#67)', async () => {
    renderJobs([
      jobsList([createJob({ id: 1, name: '활성 작업', enabled: true }), createJob({ id: 2, name: '비활성 작업', enabled: false })]),
    ]);

    expect(await screen.findByRole('switch', { name: '활성 작업 활성화' })).toBeChecked();
    expect(screen.getByRole('switch', { name: '비활성 작업 활성화' })).not.toBeChecked();
    expect(document.querySelectorAll('[data-slot="badge"]')).toHaveLength(0);
  });

  it('FAILED lastExecution 작업도 행이 정상으로 그려지고 「실패」 배지는 없다 (#67 열 제거 후)', async () => {
    renderJobs([
      jobsList([
        createJob({
          id: 1,
          name: '실패 작업',
          lastExecution: createJobExecution({ id: 1, jobId: 1, status: 'FAILED', errorMessage: '오류 발생' }),
        }),
      ]),
    ]);

    expect(await screen.findByText('실패 작업')).toBeInTheDocument();
    expect([...document.querySelectorAll('[data-slot="badge"]')].filter((b) => b.textContent?.includes('실패'))).toHaveLength(0);
  });

  it('최근 실행이 실패한 작업만 「마지막 실행」 칸에 실패가 표시되고 마우스를 올리면 원인이 title 로 보인다 (WD-134)', async () => {
    const recent = new Date(Date.now() - 3 * 60 * 1000).toISOString();
    renderJobs([
      jobsList([
        createJob({
          id: 1,
          name: '계속 실패하는 작업',
          lastExecutedAt: recent,
          lastExecution: createJobExecution({ id: 11, jobId: 1, status: 'FAILED', errorMessage: 'AI 설정 없음' }),
        }),
        createJob({ id: 2, name: '성공한 작업', lastExecutedAt: recent, lastExecution: createJobExecution({ id: 12, jobId: 2, status: 'COMPLETED' }) }),
        createJob({ id: 3, name: '실행 전 작업' }),
      ]),
    ]);

    const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement;
    const failedRow = await rowOf('계속 실패하는 작업');
    expect(within(failedRow).getByTestId('last-run-failed')).toHaveTextContent('· 실패');
    expect(within(failedRow).getByTestId('last-run-failed')).toHaveAttribute('title', 'AI 설정 없음');
    expect(failedRow).toHaveTextContent('3분 전');
    expect(within(await rowOf('성공한 작업')).queryByTestId('last-run-failed')).not.toBeInTheDocument();
    expect(within(await rowOf('실행 전 작업')).queryByTestId('last-run-failed')).not.toBeInTheDocument();
  });

  it('의도된 건너뜀이면 「마지막 실행」 칸에 실패가 아닌 「건너뜀」이 표시된다 (WD-191)', async () => {
    const reason = '작업 주인이 정지됐거나 워크스페이스에서 제거돼 실행하지 않았습니다';
    renderJobs([
      jobsList([
        createJob({
          id: 1,
          name: '건너뛴 작업',
          lastExecutedAt: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
          lastExecution: createJobExecution({ id: 11, jobId: 1, status: 'FAILED', errorMessage: reason }),
        }),
      ]),
    ]);

    const row = (await screen.findByText('건너뛴 작업')).closest('tr') as HTMLElement;
    expect(within(row).getByTestId('last-run-skipped')).toHaveTextContent('· 건너뜀');
    expect(within(row).getByTestId('last-run-skipped')).toHaveAttribute('title', reason);
    expect(within(row).queryByTestId('last-run-failed')).not.toBeInTheDocument();
  });

  it.each(['복제', '지금 실행'])('「%s」 버튼에 올리면 같은 문구의 툴팁이 뜬다 (이슈 #54)', async (label) => {
    const { user } = renderJobs([jobsList([createJob({ id: 1, name: '잡 1', enabled: true })])]);

    // 버튼 접근 이름은 「<작업 이름> <동작>」(WD-1629), 툴팁 보이는 글은 동작 그대로
    await user.hover(await screen.findByRole('button', { name: `잡 1 ${label}` }));

    expect(await screen.findByRole('tooltip', { name: label })).toBeInTheDocument();
  });
});

describe('스마트 작업 목록 — 켜기·끄기·실행·복제 요청', () => {
  it('끄기는 끄기 전용 POST, 켜기는 PUT({ enabled: true }) 로 나가고 각각 토스트로 알린다 (WD-192)', async () => {
    const disable = captureRequests('post', '/proactive/jobs/1/disable');
    const enable = captureRequests('put', '/proactive/jobs/2', () => HttpResponse.json(createJob({ id: 2, name: '잡 2', enabled: true })));
    const { user } = renderJobs([
      disable.handler,
      enable.handler,
      jobsList([createJob({ id: 1, name: '잡 1', enabled: true }), createJob({ id: 2, name: '잡 2', enabled: false })]),
    ]);

    await user.click(await screen.findByRole('switch', { name: '잡 1 활성화' }));
    await waitFor(() => expect(disable.calls).toHaveLength(1));
    expect(await screen.findByText('작업이 비활성화되었습니다.')).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: '잡 2 활성화' }));
    await waitFor(() => expect(enable.calls).toHaveLength(1));
    expect(enable.calls[0].body).toMatchObject({ enabled: true });
  });

  it('실행 요청 중에는 aria-disabled 로만 잠기고 다시 눌러도 요청은 한 번이다 (WD-1979)', async () => {
    // 응답을 붙잡아 진행 중 상태를 본다 — disabled 로 잠그면 누른 버튼의 초점이 body 로 떨어진다
    const gate = createGate();
    const execute = captureRequests('post', '/proactive/jobs/1/execute', async () => {
      await gate.promise;
      return new HttpResponse(null, { status: 202 });
    });
    const { user, location } = renderJobs([execute.handler, jobsList(createJobs(1))]);

    const button = await screen.findByRole('button', { name: '잡 1 지금 실행' });
    await user.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    expect(button).not.toHaveAttribute('disabled');

    // 잠긴 버튼 클릭은 요청을 더 보내지 않고 행 이동으로도 새지 않는다
    fireEvent.click(button);
    await sleep(100);
    expect(execute.calls).toHaveLength(1);
    expect(location()).toBe(LIST_URL);

    gate.release();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
  });

  it('「지금 실행」은 실행 POST 를 한 번 보낸다', async () => {
    const execute = captureRequests('post', '/proactive/jobs/1/execute', () => new HttpResponse(null, { status: 202 }));
    const { user } = renderJobs([execute.handler, jobsList([createJob({ id: 1, name: '잡 1', enabled: true })])]);

    await user.click(await screen.findByRole('button', { name: '잡 1 지금 실행' }));

    await waitFor(() => expect(execute.calls).toHaveLength(1));
    expect(await screen.findByText('"잡 1" 실행이 시작되었습니다.')).toBeInTheDocument();
  });

  it('행 글자를 누르면 작업 상세 주소로 이동한다', async () => {
    const { user, location } = renderJobs([jobsList(createJobs(2))]);

    await user.click(await screen.findByText('잡 1'));

    expect(location()).toBe('/ai-insights/jobs/1');
  });

  it('「복제」는 이름에 「복사본」이 붙은 꺼진 작업을 POST 로 만들고 복사본 화면으로 이동한다 (WD-300)', async () => {
    const clone = captureRequests('post', '/proactive/jobs', () =>
      HttpResponse.json(createJob({ id: 2, name: '잡 1 (복사본)', enabled: false })),
    );
    const { user, location } = renderJobs([clone.handler, jobsList([createJob({ id: 1, name: '잡 1', enabled: true })])]);

    await user.click(await screen.findByRole('button', { name: '잡 1 복제' }));

    await waitFor(() => expect(clone.calls).toHaveLength(1));
    expect((clone.calls[0].body as { name?: string }).name).toContain('복사본');
    // 원본이 활성이어도 복사본은 꺼진 채로 만든다 — 같은 시각·수신자로 바로 예약되지 않게
    expect(clone.calls[0].body).toMatchObject({ enabled: false });
    expect(await screen.findByText('"잡 1 (복사본)" 작업을 꺼진 상태로 복제했습니다. 확인한 뒤 작업 목록에서 켜세요.')).toBeInTheDocument();
    expect(location()).toMatch(/\/ai-insights\/jobs\/2/);
  });
});

/**
 * 한 작업의 목록·끄기·켜기를 서버 상태(enabled)와 함께 돌려주는 핸들러 묶음 — 끄기/켜기 성공 뒤 재조회가 바뀐 값을 돌려준다.
 * 응답은 gate 를 풀기 전까지 붙잡아 「요청 진행 중」 구간을 시간에 기대지 않고 만든다.
 */
function toggleJobHandlers({ initialEnabled, status = 200 }: { initialEnabled: boolean; status?: number }) {
  const state = { enabled: initialEnabled };
  const counts = { disable: 0, put: 0 };
  const putPayloads: unknown[] = [];
  const gate = createGate();
  const handlers = [
    http.post(`${PROACTIVE}/jobs/1/disable`, async () => {
      counts.disable += 1;
      await gate.promise;
      if (status === 200) state.enabled = false;
      return HttpResponse.json({}, { status });
    }),
    http.put(`${PROACTIVE}/jobs/1`, async ({ request }) => {
      counts.put += 1;
      putPayloads.push(await request.json());
      await gate.promise;
      if (status === 200) state.enabled = true;
      return HttpResponse.json(status === 200 ? createJob({ id: 1, name: '잡 1', enabled: true }) : {}, { status });
    }),
    jobsListHandler(() => HttpResponse.json([createJob({ id: 1, name: '잡 1', enabled: state.enabled })])),
  ];
  return { handlers, counts, putPayloads, gate };
}

describe('스마트 작업 목록 — 활성 스위치 더블클릭 (WD-511)', () => {
  it('켜진 작업을 더블클릭해도 끄기 요청은 1회, 진행 중 잠기고 꺼진 상태로 끝나며 다시 누르면 켜기 PUT 이 1회 나간다', async () => {
    const { handlers, counts, putPayloads, gate } = toggleJobHandlers({ initialEnabled: true });
    const { user } = renderJobs(handlers);
    const toggle = await screen.findByRole('switch', { name: '잡 1 활성화' });
    expect(toggle).toBeChecked();

    await user.dblClick(toggle);

    // 진행 중: 요청한 값(꺼짐)을 바로 보이고 잠긴다(disabled 가 아니라 aria-disabled — 초점을 잃지 않게)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'true'));
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(toggle).not.toBeChecked();
    gate.release();

    // 완료: 잠금이 풀리고 재조회 값(꺼짐)으로 남는다
    expect(await screen.findByText('작업이 비활성화되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'false'));
    expect(toggle).not.toBeChecked();
    expect(counts.disable).toBe(1);
    expect(counts.put).toBe(0);

    // 다시 한 번 누르면 켜기(PUT enabled:true) 가 1회 나간다
    await user.click(toggle);
    expect(await screen.findByText('작업이 활성화되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(toggle).toBeChecked());
    expect(toggle).toHaveAttribute('aria-busy', 'false');
    expect(counts.put).toBe(1);
    expect(putPayloads[0]).toMatchObject({ enabled: true });
    expect(counts.disable).toBe(1);
  });

  it('꺼진 작업을 더블클릭해도 켜기 요청(PUT)은 1회다', async () => {
    const { handlers, counts, putPayloads, gate } = toggleJobHandlers({ initialEnabled: false });
    const { user } = renderJobs(handlers);
    const toggle = await screen.findByRole('switch', { name: '잡 1 활성화' });
    expect(toggle).not.toBeChecked();

    await user.dblClick(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-disabled', 'true'));
    expect(toggle).toBeChecked();
    gate.release();

    expect(await screen.findByText('작업이 활성화되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'false'));
    expect(toggle).toBeChecked();
    expect(counts.put).toBe(1);
    expect(putPayloads[0]).toMatchObject({ enabled: true });
    expect(counts.disable).toBe(0);
  });

  it('끄기가 실패하면 잠금이 풀리고 원래 값(켜짐)으로 돌아오며 오류를 알린다', async () => {
    const { handlers, counts, gate } = toggleJobHandlers({ initialEnabled: true, status: 500 });
    const { user } = renderJobs(handlers);
    const toggle = await screen.findByRole('switch', { name: '잡 1 활성화' });

    await user.dblClick(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-disabled', 'true'));
    gate.release();

    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'false'));
    expect(toggle).toBeChecked();
    expect(counts.disable).toBe(1);
  });

  it('끄기는 성공했지만 목록 재조회가 실패해도 스위치는 꺼진 채로 남는다(서버와 어긋나지 않음)', async () => {
    // 첫 목록 조회만 켜짐을 주고, 끄기 뒤의 재조회는 500 — 잠금이 풀린 뒤 낡은 캐시(켜짐)로 되돌아가면 안 된다(리뷰 지적)
    let listCalls = 0;
    const disable = captureRequests('post', '/proactive/jobs/1/disable');
    const { user, queryClient } = renderJobs([
      disable.handler,
      jobsListHandler(() => {
        listCalls += 1;
        return listCalls === 1 ? HttpResponse.json([createJob({ id: 1, name: '잡 1', enabled: true })]) : HttpResponse.json({}, { status: 500 });
      }),
    ]);
    const toggle = await screen.findByRole('switch', { name: '잡 1 활성화' });
    expect(toggle).toBeChecked();

    await user.click(toggle);

    expect(await screen.findByText('작업이 비활성화되었습니다.')).toBeInTheDocument();
    // 재조회가 실제로 시도됐고(실패) 그래도 꺼짐이 유지된다
    await waitFor(() => expect(listCalls).toBeGreaterThan(1));
    await expectQueriesSettled(queryClient);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'false'));
    expect(toggle).not.toBeChecked();
    expect(disable.calls).toHaveLength(1);
  });
});

describe('스마트 작업 100행 목록 토글 (WD-1400)', () => {
  it('100행 목록에서 두 행을 잇달아 켜면 각 행에 한 번씩 요청이 가고 두 행만 켜진다', async () => {
    const ROW_COUNT = 100;
    const enabled = new Set<number>();
    const gates = new Map([[1, createGate()], [2, createGate()]]);
    const puts: Record<number, unknown[]> = {};
    const build = (id: number) => createJob({ id, name: `잡 ${id}`, enabled: enabled.has(id) });
    const { user } = renderJobs([
      http.put(/\/api\/v1\/proactive\/jobs\/\d+$/, async ({ request }) => {
        const id = Number(new URL(request.url).pathname.split('/').pop());
        (puts[id] ??= []).push(await request.json());
        await gates.get(id)?.promise;
        enabled.add(id);
        return HttpResponse.json(build(id));
      }),
      jobsListHandler(() => HttpResponse.json(Array.from({ length: ROW_COUNT }, (_, i) => build(i + 1)))),
    ]);
    try {
      // 점진 공개로 100행이 다 그려질 때까지 기다린다
      await waitFor(() => expect(screen.getAllByRole('switch')).toHaveLength(ROW_COUNT), { timeout: 20_000 });
      const sw = (id: number) => screen.getByLabelText(`잡 ${id} 활성화`);
      expect(sw(1)).not.toBeChecked();

      // 첫 요청이 끝나기 전에 다음 행을 눌러도 서로 영향이 없어야 한다
      await user.click(sw(1));
      await waitFor(() => expect(sw(1)).toHaveAttribute('aria-busy', 'true'));
      await user.click(sw(2));
      // 두 PUT 이 모두 실제로 나가 겹쳐 있고, 두 행 모두 요청 중 잠금(aria-busy)이어야 한다
      await waitFor(() => expect(puts[1]?.length).toBe(1));
      await waitFor(() => expect(puts[2]?.length).toBe(1));
      expect(sw(2)).toHaveAttribute('aria-busy', 'true');
      expect(sw(1)).toHaveAttribute('aria-busy', 'true');
      expect(sw(3)).toHaveAttribute('aria-busy', 'false');
      // 2번만 응답하면 2번 잠금만 풀리고, 1번은 아직 응답 전이라 잠긴 채 요청한 값을 보인다
      gates.get(2)!.release();
      await waitFor(() => expect(sw(2)).toHaveAttribute('aria-busy', 'false'));
      expect(sw(2)).toBeChecked();
      expect(sw(1)).toHaveAttribute('aria-busy', 'true');
      expect(sw(1)).toBeChecked();
      gates.get(1)!.release();

      await waitFor(() => expect(sw(1)).toHaveAttribute('aria-busy', 'false'));
      expect(sw(1)).toBeChecked();
      expect(sw(2)).toBeChecked();
      expect(sw(3)).not.toBeChecked();
      expect(puts[1]).toHaveLength(1);
      expect(puts[1][0]).toMatchObject({ enabled: true });
      expect(puts[2]).toHaveLength(1);
      expect(puts[2][0]).toMatchObject({ enabled: true });
      expect(puts[3]).toBeUndefined();
    } finally {
      // 중간 단언이 실패해도 붙잡힌 핸들러를 풀어 원래 실패가 시간 초과에 가려지지 않게 한다
      gates.forEach((g) => g.release());
    }
  }, 40_000);
});

/**
 * 표의 「링크가 있는 데이터 행」 수가 바뀔 때마다 기록하는 관찰자 — 행이 처음 생긴 순간의 개수와 줄었다 늘었는지를 본다.
 * @param tableLabel 표의 aria-label
 * @param rowMarker 데이터 행에만 있는 요소 선택자(스켈레톤 행과 섞이지 않게)
 */
function observeRowCounts(tableLabel: string, rowMarker: string): { counts: number[]; stop: () => void } {
  const counts: number[] = [];
  const record = () => {
    const table = document.querySelector(`table[aria-label="${tableLabel}"]`);
    const n = table ? Array.from(table.querySelectorAll('tbody tr')).filter((tr) => tr.querySelector(rowMarker)).length : 0;
    if (n !== counts[counts.length - 1]) counts.push(n);
  };
  const observer = new MutationObserver(record);
  observer.observe(document, { childList: true, subtree: true });
  return { counts, stop: () => observer.disconnect() };
}

/** 점진 공개 묶음 크기 — src/hooks/useProgressiveReveal 의 REVEAL_BATCH 와 같은 값 */
const REVEAL_BATCH = 25;

describe('스마트 작업 목록 점진 공개 (WD-1298)', () => {
  it('작업 120건이어도 전 행이 결국 그려지고 첫 그리기는 묶음 크기만큼만 그린다', async () => {
    const observer = observeRowCounts(TABLE, 'a');
    try {
      renderJobs([jobsList(createJobs(120))]);

      await waitFor(() => expect(dataRows()).toHaveLength(120), { timeout: 20_000 });
      expect(screen.getByRole('link', { name: '잡 1' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: '잡 120' })).toBeInTheDocument();

      // 데이터 행이 처음 생긴 순간의 개수 — 한 번에 120 이면 점진 공개가 아니다
      expect(observer.counts.find((n) => n > 0)).toBeLessThanOrEqual(REVEAL_BATCH);
      expect(observer.counts.filter((n) => n > 0).length).toBeGreaterThan(2);
      expect(observer.counts[observer.counts.length - 1]).toBe(120);
    } finally {
      observer.stop();
    }
  }, 40_000);

  it('재조회로 목록이 늘어도 이미 보인 행은 숨지 않고 늘어난 행까지 그려진다', async () => {
    let total = 120;
    const disable = captureRequests('post', '/proactive/jobs/120/disable');
    const { user } = renderJobs([disable.handler, jobsListHandler(() => HttpResponse.json(createJobs(total)))]);
    await waitFor(() => expect(dataRows()).toHaveLength(120), { timeout: 20_000 });

    // 재조회는 150건을 돌려준다 — 목록 길이가 바뀌는 경로를 본다
    total = 150;
    const observer = observeRowCounts(TABLE, 'a');
    try {
      await user.click(screen.getByLabelText('잡 120 활성화'));
      await waitFor(() => expect(disable.calls).toHaveLength(1));

      await waitFor(() => expect(dataRows()).toHaveLength(150), { timeout: 20_000 });
      expect(screen.getByRole('link', { name: '잡 150' })).toBeInTheDocument();
      // 재조회 동안 이미 보인 120행이 한 번도 숨지 않았다(25행부터 다시 공개하지 않는다)
      if (observer.counts.length > 0) expect(Math.min(...observer.counts)).toBeGreaterThanOrEqual(120);
      expect(observer.counts[observer.counts.length - 1]).toBe(150);
    } finally {
      observer.stop();
    }
  }, 40_000);
});

describe('워크스페이스 작업 표 점진 공개 (WD-1401)', () => {
  const TOTAL = 120;
  const WORKSPACE = '워크스페이스 전체 스마트 작업';
  /** 관리자 권한으로 워크스페이스 보기를 연다 — 내 작업 목록은 비어 있고 전체 표가 TOTAL 건이다 */
  const renderWorkspace = () =>
    renderJobs(
      [
        jobsList([]),
        http.get(`${PROACTIVE}/admin/jobs`, () =>
          HttpResponse.json(Array.from({ length: TOTAL }, (_, i) => createAdminJobRow({ id: i + 1, name: `남의 작업 ${i + 1}` }))),
        ),
      ],
      { path: `${LIST_URL}?view=workspace`, permissions: PROACTIVE_ADMIN },
    );

  it('첫 그리기는 25행, 결국 120행 모두 그린다', async () => {
    const observer = observeRowCounts(WORKSPACE, 'button[aria-label$="삭제"]');
    try {
      renderWorkspace();

      await waitFor(() => expect(document.querySelectorAll(`table[aria-label="${WORKSPACE}"] tbody tr`)).toHaveLength(TOTAL), { timeout: 20_000 });
      expect(observer.counts.find((n) => n > 0)).toBeLessThanOrEqual(REVEAL_BATCH);
      expect(observer.counts[observer.counts.length - 1]).toBe(TOTAL);
    } finally {
      observer.stop();
    }
  }, 40_000);

  it('공개 중 연 삭제 확인 대화는 나머지 공개 뒤에도 열려 있다', async () => {
    const { user } = renderWorkspace();

    await user.click(await screen.findByRole('button', { name: '남의 작업 1 삭제' }));
    const dialog = await screen.findByRole('alertdialog');

    // 모달이 열리면 바깥이 aria-hidden 이 되어 role 질의로는 표가 안 잡힌다 — CSS 로 센다
    await waitFor(() => expect(document.querySelectorAll(`table[aria-label="${WORKSPACE}"] tbody tr`)).toHaveLength(TOTAL), { timeout: 20_000 });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  }, 40_000);
});

describe('스마트 작업 목록 작업명 링크 (WD-927)', () => {
  it.each([
    ['쓰기 권한 있음', undefined],
    ['쓰기 권한 없음', PROACTIVE_READ_ONLY],
  ])('작업명이 상세 주소를 href 로 가진 링크다 (%s)', async (_label, permissions) => {
    renderJobs([jobsList(createJobs(3))], { permissions });

    expect(await screen.findByRole('link', { name: '잡 1' })).toHaveAttribute('href', '/ai-insights/jobs/1');
  });

  it('행 빈 곳(실행 주기 칸) 클릭은 여전히 상세로 이동한다', async () => {
    const { user, location } = renderJobs([jobsList(createJobs(3))]);

    await user.click((await screen.findAllByText('매일 오전 9시'))[0]);

    expect(location()).toBe('/ai-insights/jobs/1');
  });
});

describe('스마트 작업 목록 행 클릭 판정 (WD-1291)', () => {
  /** window.open 을 감시한다 — 새 탭 열기는 이 호출로 판정한다 */
  const spyOpen = () => vi.spyOn(window, 'open').mockReturnValue(null);
  /** 「실행 주기」 칸(0: 작업명, 1: 실행 주기) — 링크·버튼이 없는 글자 칸 */
  const cycleCell = async () => (await screen.findAllByText('매일 오전 9시'))[0];

  it('Ctrl 클릭은 새 탭 인자로 window.open 을 부르고 지금 화면은 목록에 남는다', async () => {
    const open = spyOpen();
    const { user, location } = renderJobs([jobsList(createJobs(2))]);
    const cell = await cycleCell();

    await user.keyboard('{Control>}');
    await user.click(cell);
    await user.keyboard('{/Control}');

    expect(open.mock.calls).toEqual([['/ai-insights/jobs/1', '_blank', 'noopener']]);
    expect(location()).toBe(LIST_URL);
  });

  it('가운데 클릭은 새 탭 인자로 window.open 을 부르고 지금 화면은 목록에 남는다', async () => {
    const open = spyOpen();
    const { user, location } = renderJobs([jobsList(createJobs(2))]);

    await user.pointer({ keys: '[MouseMiddle]', target: await cycleCell() });

    expect(open.mock.calls).toEqual([['/ai-insights/jobs/1', '_blank', 'noopener']]);
    expect(location()).toBe(LIST_URL);
  });

  it('글자를 고르지 않은 일반 클릭은 새 탭 없이 같은 화면에서 상세로 이동한다', async () => {
    const open = spyOpen();
    const { user, location } = renderJobs([jobsList(createJobs(2))]);

    await user.click(await cycleCell());

    expect(location()).toBe('/ai-insights/jobs/1');
    expect(open).not.toHaveBeenCalled();
  });

  it('실행 버튼 가운데 클릭은 새 탭을 열지 않는다', async () => {
    const open = spyOpen();
    const { user, location } = renderJobs([jobsList(createJobs(2))]);
    const row = (await screen.findByText('잡 1')).closest('tr') as HTMLElement;

    await user.pointer({ keys: '[MouseMiddle]', target: within(row).getByRole('button', { name: '잡 1 지금 실행' }) });

    expect(open).not.toHaveBeenCalled();
    expect(location()).toBe(LIST_URL);
  });

  it('활성 스위치 칸 가운데 클릭은 새 탭을 열지 않는다', async () => {
    const open = spyOpen();
    const { user, location } = renderJobs([jobsList(createJobs(2))]);
    const row = (await screen.findByText('잡 1')).closest('tr') as HTMLElement;
    // 스위치를 감싼 span — 이 칸은 click 만 막고 auxclick 은 행으로 새던 자리
    const wrapper = within(row).getByRole('switch').parentElement as HTMLElement;

    await user.pointer({ keys: '[MouseMiddle]', target: wrapper });

    expect(open).not.toHaveBeenCalled();
    expect(location()).toBe(LIST_URL);
  });

  it('이름 링크 가운데 클릭은 window.open 을 부르지 않는다', async () => {
    const open = spyOpen();
    const { user } = renderJobs([jobsList(createJobs(2))]);
    const row = (await screen.findByText('잡 1')).closest('tr') as HTMLElement;

    await user.pointer({ keys: '[MouseMiddle]', target: within(row).getAllByRole('link')[0] });

    expect(open).not.toHaveBeenCalled();
  });
});

describe('긴 작업명 전체 이름 title (WD-558)', () => {
  it('내 작업 — 200자 이름이 title 로 남고 짧은 이름도 title 을 가진다', async () => {
    renderJobs([jobsList([createJob({ id: 1, name: LONG_NAME, enabled: true }), createJob({ id: 2, name: '짧은 작업' })])], { permissions: PROACTIVE_ADMIN });

    expect(await screen.findByTitle(LONG_NAME)).toHaveTextContent(LONG_NAME);
    expect(screen.getByTitle('짧은 작업')).toHaveTextContent('짧은 작업');
    expect(screen.getByRole('switch', { name: `${LONG_NAME} 활성화` })).toBeInTheDocument();
  });

  it('워크스페이스 전체 — 200자 이름이 title 로 남고 활성 배지·끄기 버튼이 그 행에 있다', async () => {
    renderJobs(
      [
        jobsList([]),
        http.get(`${PROACTIVE}/admin/jobs`, () =>
          HttpResponse.json([createAdminJobRow({ id: 10, name: LONG_NAME, lastExecutionStatus: 'FAILED' }), createAdminJobRow({ id: 11, name: '짧은 작업' })]),
        ),
      ],
      { path: `${LIST_URL}?view=workspace`, permissions: PROACTIVE_ADMIN },
    );

    const longRow = await screen.findByTestId('workspace-job-10');
    expect(within(longRow).getByTitle(LONG_NAME)).toHaveTextContent(LONG_NAME);
    expect(within(longRow).getByText('활성', { exact: true })).toBeInTheDocument();
    expect(within(longRow).getByRole('button', { name: `${LONG_NAME} 끄기` })).toBeInTheDocument();
    expect(within(screen.getByTestId('workspace-job-11')).getByTitle('짧은 작업')).toHaveTextContent('짧은 작업');
  });
});

describe('스마트 작업 목록 — 행 아이콘 버튼 접근 이름 (WD-1629)', () => {
  it('행 복제·지금 실행 버튼 접근 이름에 작업 이름이 들어가 행을 구분한다(WD-1629)', async () => {
    renderJobs([jobsList([createJob({ id: 1, name: '잡 1', enabled: true }), createJob({ id: 2, name: '잡 2', enabled: false })])]);

    for (const name of ['잡 1', '잡 2']) {
      expect(await screen.findByRole('button', { name: `${name} 복제` })).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: `${name} 지금 실행` })).toHaveLength(1);
    }
    // 이름 없는 「복제」「지금 실행」 버튼은 더 이상 없다(행을 구분할 수 없는 이름)
    expect(screen.queryAllByRole('button', { name: '복제' })).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: '지금 실행' })).toHaveLength(0);
  });
});

// 읽기 전용 사용자에게 복제·실행 버튼이 없고 잠긴 스위치를 눌러도 쓰기 요청이 나가지 않음을 본다
describe('읽기 전용 사용자', () => {
  it('복제·지금 실행 버튼이 없고 꺼진 작업의 스위치는 잠겨 있어 켜기 요청이 나가지 않는다', async () => {
    const put = captureRequests('put', '/proactive/jobs/1');
    const { user } = renderJobs([put.handler, jobsList([createJob({ id: 1, name: '꺼진 작업', enabled: false })])], { permissions: PROACTIVE_READ_ONLY });
    // 권한 응답이 반영돼 읽기 전용 안내가 뜬 뒤에 단언한다(응답 전의 거짓 통과 방지)
    await screen.findByTestId('jobs-readonly-notice');
    const toggle = await screen.findByRole('switch', { name: '꺼진 작업 활성화' });

    expect(screen.queryByRole('button', { name: / 복제$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: / 지금 실행$/ })).not.toBeInTheDocument();
    await user.click(toggle);
    await expectNoRequest(put.calls);
  });
});

/** 이름 글자가 든 행 */
const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement;

describe('스마트 작업 목록 — cron 표기 일관성 (#347)', () => {
  it('같은 스케줄은 5필드·6필드 어느 쪽으로 저장돼도 같은 라벨이고 6필드 원문이 새지 않는다', async () => {
    renderJobs([
      jobsList([
        createJob({ id: 1, name: '일일 매출 분석 리포트', cronExpression: '0 9 * * *' }),
        createJob({ id: 23, name: 'minimal_test', cronExpression: '0 0 9 * * *' }),
      ]),
    ]);

    expect(await rowOf('일일 매출 분석 리포트')).toHaveTextContent('매일 오전 9시');
    const six = await rowOf('minimal_test');
    expect(six).toHaveTextContent('매일 오전 9시');
    expect(six).not.toHaveTextContent('0 0 9 * * *');
  });

  it('매시간 6필드 표기도 라벨로 변환된다', async () => {
    renderJobs([jobsList([createJob({ id: 25, name: 'daily_kpi_report', cronExpression: '0 0 * * * *' })])]);

    const row = await rowOf('daily_kpi_report');
    expect(row).toHaveTextContent('매시간');
    expect(row).not.toHaveTextContent('0 0 * * * *');
  });

  it('초가 0이 아닌 6필드는 라벨을 만들지 않고 「주기:」 접두어로 원문임을 드러낸다', async () => {
    renderJobs([jobsList([createJob({ id: 30, name: '초 단위 작업', cronExpression: '30 0 9 * * *' })])]);

    const row = await rowOf('초 단위 작업');
    expect(row).toHaveTextContent('주기: 30 0 9 * * *');
    // 초를 버리고 「매일 오전 9시」라 단정하면 틀린 값이다
    expect(row).not.toHaveTextContent('매일 오전 9시');
  });
});

describe('스마트 작업 목록 — 스케줄 미등록 노출 (#354)', () => {
  const unregistered = (row: HTMLElement) => within(row).queryByTestId('schedule-unregistered');

  it('활성인데 다음 실행이 없으면 「미등록」으로 경고한다', async () => {
    renderJobs([jobsList([createJob({ id: 1, name: '등록 실패 작업', enabled: true, nextExecuteAt: null })])]);

    expect(unregistered(await rowOf('등록 실패 작업'))).toHaveTextContent('미등록');
  });

  it('정상 등록된 활성 작업과 비활성 작업에는 미등록 표시가 없다', async () => {
    renderJobs([
      jobsList([
        createJob({ id: 2, name: '정상 작업', enabled: true, nextExecuteAt: '2099-01-02T00:00:00' }),
        createJob({ id: 3, name: '꺼진 작업', enabled: false, nextExecuteAt: null }),
      ]),
    ]);

    expect(unregistered(await rowOf('정상 작업'))).toBeNull();
    expect(unregistered(await rowOf('꺼진 작업'))).toBeNull();
  });

  it('cron 이 비었거나 보존된 이상 탐지 작업은 미등록 경고 없이 그려지고 보존 cron 을 스케줄 라벨로 보이지 않는다 (WD-993)', async () => {
    renderJobs([
      jobsList([
        createJob({ id: 4, name: '이상 탐지 작업', enabled: true, triggerType: 'ANOMALY', cronExpression: '', nextExecuteAt: null }),
        createJob({ id: 5, name: 'cron 보존 이상 탐지 작업', enabled: true, triggerType: 'ANOMALY', cronExpression: '0 9 * * *', nextExecuteAt: null }),
      ]),
    ]);

    expect(unregistered(await rowOf('이상 탐지 작업'))).toBeNull();
    const kept = await rowOf('cron 보존 이상 탐지 작업');
    expect(unregistered(kept)).toBeNull();
    expect(kept).toHaveTextContent('주기 없음');
    expect(kept).not.toHaveTextContent('매일 오전 9시');
    expect(kept).not.toHaveTextContent('0 9 * * *');
  });
});

describe('스마트 작업 목록 — 메트릭 0개 이상 탐지 (#362)', () => {
  const config = (metrics: unknown[]) => ({
    anomaly: { enabled: true, metrics, sensitivity: 'medium', cooldownMinutes: 30 },
    channels: [{ type: 'CHAT', recipientEmails: [], recipientUserIds: [] }],
  });
  const METRIC = { id: 'm1', name: '데이터셋 수', source: 'system', metricKey: 'dataset_count', pollingInterval: 300 };

  it('메트릭 0개 이상 탐지 작업만 「메트릭 없음」이 붙고 세 행이 모두 그려진다', async () => {
    renderJobs([
      jobsList([
        createJob({ id: 1, name: 'ZZ-메트릭없음', triggerType: 'ANOMALY', config: config([]) }),
        createJob({ id: 2, name: 'ZZ-메트릭있음', triggerType: 'ANOMALY', config: config([METRIC]) }),
        createJob({ id: 3, name: 'ZZ-일반스케줄', config: {} }),
      ]),
    ]);

    expect(within(await rowOf('ZZ-메트릭없음')).getByTestId('anomaly-idle')).toHaveTextContent('메트릭 없음');
    expect(within(await rowOf('ZZ-메트릭있음')).queryByTestId('anomaly-idle')).toBeNull();
    expect(within(await rowOf('ZZ-일반스케줄')).queryByTestId('anomaly-idle')).toBeNull();
    expect(screen.getAllByText(/^ZZ-/)).toHaveLength(3);
  });

  it('config 에 anomaly 키가 없거나 metrics 가 없어도 목록이 깨지지 않고 metrics 없는 이상 탐지는 미동작으로 본다', async () => {
    renderJobs([
      jobsList([
        createJob({ id: 1, name: 'ZZ-anomaly없음', config: { channels: [] } }),
        createJob({ id: 2, name: 'ZZ-metrics널', triggerType: 'ANOMALY', config: { anomaly: { enabled: true } } }),
      ]),
    ]);

    expect(within(await rowOf('ZZ-metrics널')).getByTestId('anomaly-idle')).toBeInTheDocument();
    expect(within(await rowOf('ZZ-anomaly없음')).queryByTestId('anomaly-idle')).toBeNull();
  });
});

describe('스마트 작업 목록 — 시각 표기 (#349·#348·WD-1099·WD-1147)', () => {
  /** Date → 백엔드 직렬화 형식(타임존 표기 없는 UTC 벽시계) 문자열 */
  const toServer = (d: Date) => d.toISOString().replace('Z', '').replace(/\.\d+$/, '');
  /** 지금으로부터 N일 뒤, 서울 09:00 정각(UTC 00:00) */
  const seoulNineAmInDays = (days: number) => {
    const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    d.setUTCHours(0, 0, 0, 0);
    return d;
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('타임존 없는 UTC 문자열의 마지막 실행은 「5분 전」으로 보인다 (#349)', async () => {
    const executedAt = new Date(Date.now() - 5 * 60 * 1000);
    renderJobs([jobsList([createJob({ id: 1, name: '타임존 검증 작업', lastExecutedAt: toServer(executedAt), nextExecuteAt: null, timezone: 'Asia/Seoul' })])]);

    const row = await rowOf('타임존 검증 작업');
    expect(row).toHaveTextContent('5분 전');
    // 로컬로 파싱하면 브라우저 시간대 차이만큼 어긋난 「N시간 전」이 된다
    expect(row).not.toHaveTextContent('시간 전');
  });

  it('next_execute_at 은 작업 시간대(서울) 09:00 으로 보이고 로컬 파싱 값이 아니다 (#348)', async () => {
    renderJobs([jobsList([createJob({ id: 1, name: '다음 실행 표시 작업', enabled: true, timezone: 'Asia/Seoul', nextExecuteAt: toServer(seoulNineAmInDays(3)) })])]);

    const row = await rowOf('다음 실행 표시 작업');
    expect(row).toHaveTextContent('09:00');
    expect(row).not.toHaveTextContent('18:00');
  });

  it('이미 지난 다음 실행 시각은 「내일」이 아니라 날짜로 보인다 (WD-1099)', async () => {
    const past = seoulNineAmInDays(-2);
    renderJobs([
      jobsList([createJob({ id: 3, name: '지난 다음 실행 작업', enabled: true, triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', timezone: 'Asia/Seoul', nextExecuteAt: toServer(past) })]),
    ]);

    const row = await rowOf('지난 다음 실행 작업');
    expect(row).toHaveTextContent('09:00');
    expect(row).toHaveTextContent('KST');
    expect(row).toHaveTextContent(past.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric' }));
    expect(row).not.toHaveTextContent('내일');
  });

  it('비활성 작업은 다음 실행이 없어 「-」이고 시각이 없다', async () => {
    renderJobs([jobsList([createJob({ id: 2, name: '비활성 작업', enabled: false, timezone: 'Asia/Seoul', nextExecuteAt: null })])]);

    const row = await rowOf('비활성 작업');
    expect(row).toHaveTextContent('-');
    expect(row).not.toHaveTextContent('09:00');
  });

  it('뉴욕 작업(겨울)의 다음 실행은 「09:00 EST」이고 브라우저(KST) 시각이 아니다 (WD-1077)', async () => {
    renderJobs([
      jobsList([createJob({ id: 32, name: '뉴욕 다음 실행 작업', enabled: true, triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', timezone: 'America/New_York', nextExecuteAt: '2099-01-15T14:00:00' })]),
    ]);

    const row = await rowOf('뉴욕 다음 실행 작업');
    expect(row).toHaveTextContent(/09:00 EST/);
    expect(row).not.toHaveTextContent('14:00');
    expect(row).not.toHaveTextContent('23:00');
  });

  // 시계를 KST 2026-04-11 15:00 으로 고정 — 과거(오늘 09:00)·미래(내일 09:00) 두 행을 내 작업·워크스페이스 전체에서 본다
  describe('지남 표기 (WD-1147)', () => {
    const PAST = '2026-04-11T00:00:00';
    const FUTURE = '2026-04-12T00:00:00';
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-04-11T06:00:00Z'));
    });

    it('내 작업 — 지난 행은 「오늘 09:00 KST · 지남」, 미래 행은 「내일 09:00 KST」', async () => {
      renderJobs([
        jobsList([
          createJob({ id: 1, name: '지남 작업', enabled: true, timezone: 'Asia/Seoul', nextExecuteAt: PAST }),
          createJob({ id: 2, name: '내일 작업', enabled: true, timezone: 'Asia/Seoul', nextExecuteAt: FUTURE }),
        ]),
      ]);

      expect(await rowOf('지남 작업')).toHaveTextContent('오늘 09:00 KST · 지남');
      const future = await rowOf('내일 작업');
      expect(future).toHaveTextContent('내일 09:00 KST');
      expect(future).not.toHaveTextContent('지남');
    });

    it('워크스페이스 전체 — 지난 행에만 「· 지남」이 붙는다', async () => {
      renderJobs(
        [
          jobsList([]),
          http.get(PROACTIVE + '/admin/jobs', () =>
            HttpResponse.json([createAdminJobRow({ id: 10, name: '지남 작업', nextExecuteAt: PAST }), createAdminJobRow({ id: 11, name: '내일 작업', nextExecuteAt: FUTURE })]),
          ),
        ],
        { path: LIST_URL + '?view=workspace', permissions: PROACTIVE_ADMIN },
      );

      expect(await screen.findByTestId('workspace-job-10')).toHaveTextContent('오늘 09:00 KST · 지남');
      expect(screen.getByTestId('workspace-job-11')).toHaveTextContent('내일 09:00 KST');
      expect(screen.getByTestId('workspace-job-11')).not.toHaveTextContent('지남');
    });
  });
});

describe('열어 둔 목록 — 시각이 지나면 「· 지남」 (WD-1167)', () => {
  // KST 17:59 에 열고 18:00 실행 — 시계(Date 와 setInterval 만)를 2분 앞당겨 1분 주기 갱신이 「지남」을 붙이는지 본다
  const NEXT = '2026-04-11T09:00:00';
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-04-11T08:59:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const fastForward = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

  it('내 작업 — 시각 전에는 「지남」 없음, 2분 뒤 「· 지남」', async () => {
    renderJobs([jobsList([createJob({ id: 1, name: '곧 실행', enabled: true, timezone: 'Asia/Seoul', nextExecuteAt: NEXT })])]);
    const row = await rowOf('곧 실행');
    expect(row).toHaveTextContent('오늘 18:00 KST');
    expect(row).not.toHaveTextContent('지남');

    await fastForward(120_000);

    await waitFor(() => expect(row).toHaveTextContent('오늘 18:00 KST · 지남'));
  });

  it('워크스페이스 전체 — 시각 전에는 「지남」 없음, 2분 뒤 「· 지남」', async () => {
    renderJobs(
      [jobsList([]), http.get(PROACTIVE + '/admin/jobs', () => HttpResponse.json([createAdminJobRow({ id: 10, name: '곧 실행', nextExecuteAt: NEXT })]))],
      { path: LIST_URL + '?view=workspace', permissions: PROACTIVE_ADMIN },
    );
    const row = await screen.findByTestId('workspace-job-10');
    expect(row).toHaveTextContent('오늘 18:00 KST');
    expect(row).not.toHaveTextContent('지남');

    await fastForward(120_000);

    await waitFor(() => expect(row).toHaveTextContent('오늘 18:00 KST · 지남'));
  });
});

// 「내 작업」 ↔ 「워크스페이스 전체」 탭을 오갈 때마다 목록 표를 처음부터 다시 그리면 전환이 느리다 — 한 번 연 탭은 마운트를 유지하고 숨기기만 한다 (WD-1401)
describe('스마트 작업 탭 마운트 유지 (WD-1401)', () => {
  const workspaceRows = () =>
    http.get(PROACTIVE + '/admin/jobs', () =>
      HttpResponse.json([createAdminJobRow({ id: 10, name: '남의 작업 A', ownerName: '홍길동' }), createAdminJobRow({ id: 11, name: '남의 작업 B', ownerName: '김철수' })]),
    );
  /** 내 작업 목록 호출 횟수를 세는 핸들러 — 응답은 respond 가 만든다 */
  const countingMyList = (respond: () => unknown[]) => {
    const state = { calls: 0 };
    const handler = http.get(PROACTIVE + '/jobs', () => {
      state.calls += 1;
      return HttpResponse.json(respond());
    });
    return { state, handler };
  };
  const tab = (name: string) => screen.getByRole('tab', { name });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('한 번 연 탭으로 돌아오면 목록을 새로 그리지 않는다 — 같은 DOM 요소가 남는다', async () => {
    const mine = countingMyList(() => createJobs(30));
    const { user } = renderJobs([mine.handler, workspaceRows()], { permissions: PROACTIVE_ADMIN });
    // 권한 조회 전에는 탭 없이 목록만 그리다 권한이 오면 탭 안으로 옮겨 다시 마운트된다 — 탭이 뜬 뒤에 표식을 단다
    await screen.findByRole('tab', { name: '워크스페이스 전체' });
    const myLink = await screen.findByRole('link', { name: '잡 1' });
    myLink.dataset.wd1401 = 'kept';

    await user.click(tab('워크스페이스 전체'));
    expect(await screen.findByTestId('workspace-job-10')).toBeInTheDocument();
    // 숨은 패널이 접근성 트리에서 빠지는지는 CSS(hidden 클래스)라 happy-dom 이 못 본다 — 같은 DOM 요소가 남는지로 마운트 유지를 본다

    await user.click(tab('내 작업'));
    const back = await screen.findByRole('link', { name: '잡 1' });
    expect(back).toHaveAttribute('data-wd1401', 'kept');
    expect(back).toBe(myLink);
  });

  it('주소로 워크스페이스 탭에 바로 들어오면 안 연 내 작업 패널은 비어 있고 더 요청하지 않는다', async () => {
    const mine = countingMyList(() => createJobs(3));
    const { user } = renderJobs([mine.handler, workspaceRows()], { path: LIST_URL + '?view=workspace', permissions: PROACTIVE_ADMIN });
    await screen.findByTestId('workspace-job-10');
    // 권한이 로딩 중인 첫 렌더에는 탭 없는 분기가 내 작업을 마운트해 요청할 수 있어 첫 진입 횟수는 단언하지 않는다 —
    // 안 연 패널이 forceMount 로 DOM 에 남지 않는 것(Radix 는 안 연 패널을 빈 껍데기로만 둔다)을 본다
    await waitFor(() => expect(tab('워크스페이스 전체')).toHaveAttribute('data-state', 'active'));
    const inactive = document.querySelectorAll('[role="tabpanel"][data-state="inactive"]');
    expect(inactive).toHaveLength(1);
    expect(inactive[0].childElementCount).toBe(0);
    // 첫 진입 때 나간 1건이 기준 — 그 뒤로는 안 연 패널이 더 요청하지 않는다
    expect(mine.state.calls).toBe(1);
    await expectNoRequest(() => Array(mine.state.calls), 500, { from: 1 });

    await user.click(tab('내 작업'));
    expect(await screen.findByRole('link', { name: '잡 1' })).toBeInTheDocument();
  });

  it('숨은 탭에서 바뀐 목록(관리자 끄기가 무효화)이 돌아오면 보인다', async () => {
    let names = ['잡 1', '잡 2', '잡 3'];
    const mine = countingMyList(() => names.map((name, i) => createJob({ id: i + 1, name })));
    const disable = captureRequests('post', '/proactive/admin/jobs/10/disable');
    const { user } = renderJobs([mine.handler, workspaceRows(), disable.handler], { permissions: PROACTIVE_ADMIN });
    await screen.findByRole('link', { name: '잡 1' });
    await user.click(tab('워크스페이스 전체'));
    await screen.findByTestId('workspace-job-10');

    // 관리자 끄기는 내 작업 목록(jobs 접두사)을 무효화한다 — 숨은 패널이 재조회해 새 목록을 받아야 한다
    names = ['잡 1 바뀜', '잡 2', '잡 3'];
    await user.click(screen.getByRole('button', { name: '남의 작업 A 끄기' }));

    await waitFor(() => expect(disable.calls).toHaveLength(1));
    expect(disable.calls[0].url.pathname).toBe('/api/v1/proactive/admin/jobs/10/disable');
    expect(disable.calls[0].body).toBeUndefined();
    await user.click(tab('내 작업'));
    expect(await screen.findByRole('link', { name: '잡 1 바뀜' })).toBeInTheDocument();
  });

  it('staleTime(30초)이 지난 뒤 탭으로 돌아오면 그 목록을 다시 요청하고, 신선하면 요청하지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-04-11T00:00:00Z'));
    const mine = countingMyList(() => createJobs(3));
    const { user } = renderJobs([mine.handler, workspaceRows()], { permissions: PROACTIVE_ADMIN });
    await screen.findByRole('link', { name: '잡 1' });
    await user.click(tab('워크스페이스 전체'));
    await screen.findByTestId('workspace-job-10');

    // 신선할 때 복귀 — 다시 요청하지 않는다
    const before = mine.state.calls;
    expect(before).toBe(1); // 첫 진입 1건 — 복귀해도 이 수가 유지돼야 한다
    await user.click(tab('내 작업'));
    await screen.findByRole('link', { name: '잡 1' });
    await expectNoRequest(() => Array(mine.state.calls), 500, { from: 1 });

    // staleTime 경과 뒤 복귀 — 다시 요청한다
    await user.click(tab('워크스페이스 전체'));
    await screen.findByTestId('workspace-job-10');
    vi.setSystemTime(new Date('2026-04-11T00:00:35Z'));
    await user.click(tab('내 작업'));
    await waitFor(() => expect(mine.state.calls).toBe(before + 1));
  });

  it('숨긴 동안 내 작업 5초 폴링을 멈추고, 실행 중 작업이 있으면 복귀 때 다시 요청한 뒤 폴링을 이어 간다', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-04-11T00:00:00Z'));
    const mine = countingMyList(() => [
      createJob({ id: 1, name: '잡 1', lastExecution: createJobExecution({ id: 501, jobId: 1, status: 'RUNNING' }) }),
      createJob({ id: 2, name: '잡 2' }),
    ]);
    const { user } = renderJobs([mine.handler, workspaceRows()], { permissions: PROACTIVE_ADMIN });
    await screen.findByRole('tab', { name: '워크스페이스 전체' });
    await screen.findByRole('link', { name: '잡 1' });
    const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

    // 보이는 동안에는 실행 중 작업 때문에 5초마다 다시 부른다(폴링이 켜져 있다는 기준선)
    const visibleBase = mine.state.calls;
    await advance(5_500);
    await waitFor(() => expect(mine.state.calls).toBeGreaterThan(visibleBase));

    // 워크스페이스 탭으로 옮기면 숨은 내 작업 패널은 5초가 지나도 다시 부르지 않는다
    await user.click(tab('워크스페이스 전체'));
    await screen.findByTestId('workspace-job-10');
    const hiddenBase = mine.state.calls;
    await advance(6_000);
    // 숨은 뒤 6초가 지나도 호출 수는 숨기 직전(hiddenBase) 그대로다
    expect(mine.state.calls).toBe(hiddenBase);
    // 첫 진입 1건 + 보이는 동안 폴링 1건 = 2건이 기준
    expect(hiddenBase).toBe(2);
    await expectNoRequest(() => Array(mine.state.calls), 500, { from: 2 });

    // 복귀하면 신선해도 실행 중 작업이 있어 바로 한 번 다시 부르고, 그 뒤 폴링도 다시 돈다
    await user.click(tab('내 작업'));
    await waitFor(() => expect(mine.state.calls).toBe(hiddenBase + 1));
    await advance(5_500);
    await waitFor(() => expect(mine.state.calls).toBeGreaterThan(hiddenBase + 1));
  });
});

describe('스마트 작업 목록 — 지금 실행이 이미 실행 중일 때 (WD-368)', () => {
  const MESSAGE = '이미 실행 중인 작업입니다. 끝나면 실행 이력에서 결과를 확인하세요';

  it('사유 없는 실패 대신 서버 안내를 토스트로 보이고 「실행 이력」 바로가기가 실행 이력 탭으로 보낸다', async () => {
    const execute = captureRequests('post', '/proactive/jobs/1/execute', () =>
      HttpResponse.json({ status: 409, error: 'Conflict', code: 'PROACTIVE_JOB_ALREADY_RUNNING', message: MESSAGE }, { status: 409 }),
    );
    const { user, location } = renderJobs([execute.handler, jobsList([createJob({ id: 1, name: '잡 1', enabled: true })])]);

    await user.click(await screen.findByRole('button', { name: '잡 1 지금 실행' }));
    await waitFor(() => expect(execute.calls).toHaveLength(1));
    const toast = await findToast(MESSAGE);
    expect(screen.queryByText('실행에 실패했습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Job이/)).not.toBeInTheDocument();

    await user.click(within(toast).getByRole('button', { name: '실행 이력' }));
    expect(location()).toBe('/ai-insights/jobs/1?tab=executions');
  });

  it('그 밖의 오류는 서버 안내를 그대로 보이고 「실행 이력」 바로가기는 없다', async () => {
    const execute = captureRequests('post', '/proactive/jobs/1/execute', () =>
      HttpResponse.json({ status: 403, error: 'Forbidden', message: '스마트 작업 실행 권한이 없습니다' }, { status: 403 }),
    );
    const { user } = renderJobs([execute.handler, jobsList([createJob({ id: 1, name: '잡 1', enabled: true })])]);

    await user.click(await screen.findByRole('button', { name: '잡 1 지금 실행' }));

    const toast = await findToast('스마트 작업 실행 권한이 없습니다');
    expect(within(toast).queryByRole('button', { name: '실행 이력' })).toBeNull();
  });
});

// ───────────────────────────── 작성자 실행 자격 표시 + 워크스페이스 관리자 보기 (WD-192) ─────────────────────────────
// E2E job-owner-eligibility 에서 옮겼다(WD-1438). 상세 화면의 자격 배지·끄기·삭제는 ProactiveJobDetailPage.form.test.tsx 가 본다.
describe('작성자 실행 자격 표시 — 목록 (WD-192)', () => {
  const NO_PERMISSION_LABEL = '작성자 권한 없음 — 실행되지 않음';
  const INACTIVE_LABEL = '작성자 정지·제거 — 실행되지 않음';

  it('목록 — 자격 없는 작업에만 「실행되지 않음」이 보이고 사유별 문구가 다르다', async () => {
    renderJobs(
      [
        jobsList([
          createJob({ id: 1, name: '정상 작업' }),
          createJob({ id: 2, name: '권한 잃은 작업', ownerEligible: false, ownerIneligibleReason: 'OWNER_NO_PERMISSION' }),
          createJob({ id: 3, name: '정지된 작업', ownerEligible: false, ownerIneligibleReason: 'OWNER_INACTIVE' }),
          // 판정 값이 없는 응답(구버전 서버)은 조용히 둔다
          createJob({ id: 4, name: '판정 없는 작업', ownerEligible: undefined, ownerIneligibleReason: undefined }),
        ]),
      ],
      { permissions: PROACTIVE_READ_ONLY },
    );

    const table = await screen.findByRole('table', { name: TABLE });
    await within(table).findByText('권한 잃은 작업');
    const row = (name: string) => within(within(table).getAllByRole('row').find((r) => r.textContent?.includes(name)) as HTMLElement);
    expect(row('권한 잃은 작업').getByTestId('owner-ineligible')).toHaveTextContent(NO_PERMISSION_LABEL);
    expect(row('정지된 작업').getByTestId('owner-ineligible')).toHaveTextContent(INACTIVE_LABEL);
    expect(row('정상 작업').queryByTestId('owner-ineligible')).not.toBeInTheDocument();
    expect(row('판정 없는 작업').queryByTestId('owner-ineligible')).not.toBeInTheDocument();
    expect(within(table).getAllByTestId('owner-ineligible')).toHaveLength(2);
  });
});

describe('워크스페이스 전체 보기 — 관리자 (WD-192)', () => {
  const NO_PERMISSION_LABEL = '작성자 권한 없음 — 실행되지 않음';
  const WORKSPACE_TABLE = '워크스페이스 전체 스마트 작업';

  it('관리 권한이 없으면 「워크스페이스 전체」 탭이 없고 관리자 목록을 부르지 않는다', async () => {
    const admin = captureRequests('get', '/proactive/admin/jobs', () => HttpResponse.json({}, { status: 403 }));
    // 주소로 보기를 지정해도 관리자 보기로 열리지 않는다
    const { queryClient } = renderJobs([admin.handler, jobsList([createJob({ id: 1, name: '내 작업' })])], { path: LIST_URL + '?view=workspace' });

    await waitFor(() => expect(within(screen.getByRole('table', { name: TABLE })).getByText('내 작업')).toBeInTheDocument());
    await expectQueriesSettled(queryClient);
    expect(screen.queryByRole('tab', { name: '워크스페이스 전체' })).not.toBeInTheDocument();
    await expectNoRequest(admin.calls);
  });

  it('관리자 — 남의 작업이 작성자·실행 자격과 함께 보이고 끄기·삭제가 관리자 API 로 간다', async () => {
    const list = captureRequests('get', '/proactive/admin/jobs', () =>
      HttpResponse.json([
        createAdminJobRow({
          id: 10,
          name: '권한 잃은 사람 작업',
          ownerName: '홍길동',
          ownerEligible: false,
          ownerIneligibleReason: 'OWNER_NO_PERMISSION',
          lastExecutionStatus: 'FAILED',
        }),
        createAdminJobRow({ id: 11, name: '꺼진 작업', ownerName: '김철수', enabled: false, lastExecutionStatus: 'COMPLETED' }),
      ]),
    );
    const disable = captureRequests('post', '/proactive/admin/jobs/10/disable');
    const del = captureRequests('delete', '/proactive/admin/jobs/11');
    const { user, location } = renderJobs([list.handler, disable.handler, del.handler, jobsList([createJob({ id: 1, name: '관리자 본인 작업' })])], {
      permissions: PROACTIVE_ADMIN,
    });

    // 기본은 내 작업
    await waitFor(() => expect(within(screen.getByRole('table', { name: TABLE })).getByText('관리자 본인 작업')).toBeInTheDocument());

    await user.click(await screen.findByRole('tab', { name: '워크스페이스 전체' }));
    await waitFor(() => expect(location()).toContain('view=workspace'));
    await waitFor(() => expect(list.calls).toHaveLength(1));

    const table = within(await screen.findByRole('table', { name: WORKSPACE_TABLE }));
    expect(table.getByRole('columnheader', { name: '작성자' })).toBeInTheDocument();
    expect(table.getByRole('columnheader', { name: '실행 자격' })).toBeInTheDocument();
    const row10 = await screen.findByTestId('workspace-job-10');
    expect(row10).toHaveTextContent('권한 잃은 사람 작업');
    expect(row10).toHaveTextContent('홍길동');
    expect(screen.getByTestId('workspace-job-10-ineligible')).toHaveTextContent(NO_PERMISSION_LABEL);
    const cells10 = within(row10).getAllByRole('cell');
    expect(cells10[3]).toHaveTextContent('실패');
    expect(cells10[4]).toHaveTextContent('-');
    const row11 = screen.getByTestId('workspace-job-11');
    expect(row11).toHaveTextContent('김철수');
    expect(row11).toHaveTextContent('정상');
    expect(row11).toHaveTextContent('성공');
    expect(row11).toHaveTextContent('비활성');

    // 행 동작은 끄기·삭제뿐 — 켜기·편집·지금 실행은 없다. 꺼진 작업에는 끄기도 없다
    expect(within(row10).getAllByRole('button').map((b) => b.textContent)).toEqual(['끄기', '삭제']);
    expect(within(row11).getAllByRole('button').map((b) => b.textContent)).toEqual(['삭제']);
    expect(table.queryByRole('switch')).not.toBeInTheDocument();

    // 행을 눌러도 상세(남의 작업 → 404)로 가지 않는다
    await user.click(within(row10).getByText('권한 잃은 사람 작업'));
    expect(location()).toBe(LIST_URL + '?view=workspace');

    await user.click(within(row10).getByRole('button', { name: '권한 잃은 사람 작업 끄기' }));
    await waitFor(() => expect(disable.calls).toHaveLength(1));
    await findToast('"권한 잃은 사람 작업" 작업을 껐습니다.');

    // 삭제는 기존 확인 다이얼로그 — 작성자를 함께 보여 오삭제를 막는다
    await user.click(within(row11).getByRole('button', { name: '꺼진 작업 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('꺼진 작업');
    expect(dialog).toHaveTextContent('작성자: 김철수');
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    await findToast('"꺼진 작업" 작업을 삭제했습니다.');
  });

  // WD-1362: 시간 열 순서(마지막 실행 → 다음 실행, 과거 → 미래)는 내 작업·워크스페이스 전체 표가 같아야 한다.
  it('시간 열 순서가 내 작업과 워크스페이스 전체에서 같다 — 마지막 실행 → 다음 실행 (WD-1362)', async () => {
    const { user } = renderJobs(
      [
        jobsList([createJob({ id: 1, name: '관리자 본인 작업' })]),
        http.get(PROACTIVE + '/admin/jobs', () => HttpResponse.json([createAdminJobRow({ id: 10, name: '남의 작업', ownerName: '홍길동' })])),
      ],
      { permissions: PROACTIVE_ADMIN },
    );
    const timeHeaders = (tableName: string) =>
      within(screen.getByRole('table', { name: tableName }))
        .getAllByRole('columnheader')
        .map((h) => h.textContent)
        .filter((t) => t === '마지막 실행' || t === '다음 실행');
    await screen.findByRole('table', { name: TABLE });
    expect(timeHeaders(TABLE)).toEqual(['마지막 실행', '다음 실행']);

    await user.click(await screen.findByRole('tab', { name: '워크스페이스 전체' }));
    await screen.findByRole('table', { name: WORKSPACE_TABLE });
    expect(timeHeaders(WORKSPACE_TABLE)).toEqual(['마지막 실행', '다음 실행']);
  });

  it('관리자 — 다음 실행에 작업 시간대 약어가 붙고 브라우저가 모르는 시간대(UTC+9)도 표가 깨지지 않는다 (WD-1092)', async () => {
    // nextExecuteAt 은 시간대 표기 없는 UTC 벽시계 문자열 — 3일 뒤 UTC 00:00(서울 09:00)·14:00
    const pad = (n: number) => String(n).padStart(2, '0');
    const utcWall = (hour: number) => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 3);
      return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + 'T' + pad(hour) + ':00:00';
    };
    renderJobs(
      [
        jobsList([]),
        http.get(PROACTIVE + '/admin/jobs', () =>
          HttpResponse.json([
            createAdminJobRow({ id: 20, name: '서울 작업', timezone: 'Asia/Seoul', nextExecuteAt: utcWall(0) }),
            createAdminJobRow({ id: 21, name: '뉴욕 작업', timezone: 'America/New_York', nextExecuteAt: utcWall(14) }),
            // Intl 이 거부하는 시간대 — 표 전체가 깨지지 않고 브라우저 시간대로 대체돼야 한다
            createAdminJobRow({ id: 22, name: '이상 시간대 작업', timezone: 'UTC+9', nextExecuteAt: utcWall(14) }),
          ]),
        ),
      ],
      { path: LIST_URL + '?view=workspace', permissions: PROACTIVE_ADMIN },
    );

    expect(await screen.findByRole('table', { name: WORKSPACE_TABLE })).toBeInTheDocument();
    // 다음 실행은 다섯 번째 셀
    const next = async (id: number) => within(await screen.findByTestId('workspace-job-' + id)).getAllByRole('cell')[4];
    expect(await next(20)).toHaveTextContent(/09:00 KST$/);
    expect(await next(21)).toHaveTextContent(/ E[SD]T$/);
    expect(await next(22)).toHaveTextContent(/\d{2}:\d{2} \S+$/);
  });

  // WD-1255: 작업 버튼 열 머리글이 비어 있어 스크린리더가 열 이름을 읽지 못했다 — sr-only 이름 「작업」이 머리글에 정확히 하나 있어야 한다.
  it('작업 열 머리글이 스크린리더 이름 「작업」을 가진다 — 워크스페이스 전체 표 (WD-1255)', async () => {
    renderJobs([jobsList([]), http.get(PROACTIVE + '/admin/jobs', () => HttpResponse.json([createAdminJobRow({ id: 30, name: '관리자 표 작업' })]))], {
      path: LIST_URL + '?view=workspace',
      permissions: PROACTIVE_ADMIN,
    });
    const table = await screen.findByRole('table', { name: WORKSPACE_TABLE });
    expect(within(table.querySelector('thead') as HTMLElement).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  it('관리자 목록 오류는 빈 상태가 아니라 불러오기 실패로 보인다', async () => {
    renderJobs(
      [jobsList([]), http.get(PROACTIVE + '/admin/jobs', () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }))],
      { path: LIST_URL + '?view=workspace', permissions: PROACTIVE_ADMIN },
    );

    // 서버가 사유를 주면 표 안 실패 행에 그 사유를 보이고 「다시 시도」를 둔다 (WD-1925)
    expect(await screen.findByText('서버 오류')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByText('워크스페이스에 스마트 작업이 없습니다.')).not.toBeInTheDocument();
  });
});

// 탭을 한 번 누르면 이력이 한 칸만 쌓여야 뒤로 가기 한 번에 앞 보기로 돌아간다 (WD-1768)
describe('탭 이력 (WD-1768)', () => {
  const WORKSPACE_URL = LIST_URL + '?view=workspace';
  const tab = (name: string) => screen.getByRole('tab', { name });

  /** 관리자로 목록을 열고 탭이 뜰 때까지 기다린다 */
  async function openAsAdmin(path: string = LIST_URL) {
    const view = renderJobs([jobsList([]), http.get(PROACTIVE + '/admin/jobs', () => HttpResponse.json([]))], {
      path,
      permissions: PROACTIVE_ADMIN,
    });
    await screen.findByRole('tab', { name: '워크스페이스 전체' });
    return view;
  }

  it('탭을 한 번 누르면 뒤로 한 번에 앞 보기로 돌아간다', async () => {
    const { location } = await openAsAdmin();

    pressTabInOneRender(tab('워크스페이스 전체'));
    await expectTabSelected('워크스페이스 전체');
    expect(location()).toBe(WORKSPACE_URL);

    await goBack();
    await waitFor(() => expect(location()).toBe(LIST_URL));
    await expectTabSelected('내 작업');

    // 뒤로 간 뒤 같은 탭을 다시 눌러도 이동한다
    pressTabInOneRender(tab('워크스페이스 전체'));
    await expectTabSelected('워크스페이스 전체');
    expect(location()).toBe(WORKSPACE_URL);
  });

  it('기본 보기로 돌아가는 누름도 한 칸만 쌓인다', async () => {
    const { location } = await openAsAdmin(WORKSPACE_URL);

    pressTabInOneRender(tab('내 작업'));
    await expectTabSelected('내 작업');
    expect(location()).toBe(LIST_URL);

    await goBack();
    await waitFor(() => expect(location()).toBe(WORKSPACE_URL));
    await expectTabSelected('워크스페이스 전체');
  });

  it('화살표 키로 옮긴 탭도 뒤로 한 번에 돌아간다', async () => {
    const { user, location } = await openAsAdmin();

    act(() => tab('내 작업').focus());
    await user.keyboard('{ArrowRight}');
    await expectTabSelected('워크스페이스 전체');
    expect(location()).toBe(WORKSPACE_URL);

    await goBack();
    await waitFor(() => expect(location()).toBe(LIST_URL));
    await expectTabSelected('내 작업');
  });
});

// 주소는 바로 바뀌어도 화면의 탭 값은 늦게 바뀐다 — 그 사이에 원래 탭을 눌러도 마지막 누름이 이겨야 한다 (WD-1823)
describe('탭 잇달아 누르기 (WD-1823)', () => {
  const open = async () => {
    const view = renderJobs([jobsList([createJob({ id: 1 })]), http.get(PROACTIVE + '/admin/jobs', () => HttpResponse.json([]))], { permissions: PROACTIVE_ADMIN });
    await screen.findByRole('tab', { name: '내 작업' });
    return view;
  };

  const tabOf = (name: string) => screen.getByRole('tab', { name });
  /** 주소와 선택된 탭이 함께 원래 탭인지 본다 */
  const expectOriginal = (location: () => string) => {
    expect(location()).toBe(LIST_URL);
    expect(tabOf('내 작업')).toHaveAttribute('aria-selected', 'true');
  };

  it('전환이 끝나기 전에 원래 탭을 다시 누르면 원래 탭에 남는다', async () => {
    const { location } = await open();
    act(() => {
      pressTab(tabOf('워크스페이스 전체'));
      pressTab(tabOf('내 작업'));
    });
    expectOriginal(location);
  });

  it('전환이 끝나기 전에 화살표 키로 돌아와도 원래 탭에 남는다', async () => {
    const { location } = await open();
    const other = tabOf('워크스페이스 전체');
    await act(async () => {
      pressTab(other);
      tapKey(other, 'ArrowLeft');
      await sleep(0);
    });
    expect(tabOf('내 작업')).toHaveFocus();
    expectOriginal(location);
  });

  it('한 번 누름에 이력은 한 칸만 쌓이고, 선택된 탭을 다시 눌러도 그대로다', async () => {
    const { location } = await open();
    const before = window.history.length;
    act(() => pressTab(tabOf('워크스페이스 전체')));
    expect(location()).toBe(LIST_URL + '?view=workspace');
    expect(window.history.length).toBe(before + 1);
    act(() => pressTab(tabOf('워크스페이스 전체')));
    expect(location()).toBe(LIST_URL + '?view=workspace');
    expect(window.history.length).toBe(before + 1);
  });

  it('다른 화면으로 떠나는 중에 기본 탭을 누르면 이 화면에 남는다', async () => {
    const { location } = await open();
    act(() => pressTab(tabOf('워크스페이스 전체')));
    act(() => {
      // 지연 로딩 화면으로 가는 동안 — 주소는 이미 다음 화면이고 이 화면이 아직 보인다
      window.history.pushState(null, '', '/next-page');
      pressTab(tabOf('내 작업'));
    });
    expectOriginal(location);
  });
});
