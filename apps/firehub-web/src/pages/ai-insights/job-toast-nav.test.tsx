/**
 * 스마트 작업 토스트 버튼의 화면 이동 시험(WD-1799) — 토스트는 띄운 화면을 떠난 뒤에도 눌리므로,
 * 지금 화면의 미저장 편집을 확인 없이 버리지 않는지 상세·목록 라우트를 함께 올려 본다.
 * 늦게 온 「복제」·「삭제」 응답의 이동(WD-1848)도 같은 라우트에서 본다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { cloneSuccessMessage, proactiveJobListKeys } from '@/hooks/queries/useProactiveMessages';
import { resetGuardRegistryForTest } from '@/lib/unsaved-changes-guard-registry';
import { createGate } from '@/pages/admin/adminShared.test-helpers';
import { captureRequests, expectQueriesSettled, findGuardDialog, findToast, sleep } from '@/test/screenAssertions';

import { createAdminJobRow, createJob } from '../../../e2e/factories/ai-insight.factory';
import AiInsightJobsPage from './AiInsightJobsPage';
import {
  goBack,
  holdRequest,
  jobDetailHandlers,
  jobsList,
  moveTo,
  nameBox,
  NEW_JOB_PATH,
  newJobHandlers,
  PROACTIVE,
  PROACTIVE_ADMIN,
  PROACTIVE_READ_ONLY,
  renderAiInsight,
  stubBrowserApis,
} from './aiInsightsTest.test-helpers';
import ProactiveJobDetailPage from './ProactiveJobDetailPage';

stubBrowserApis();

const LIST_PATH = '/ai-insights/jobs';

const SOURCE_NAME = '매일 현황 리포트';
const BLOCKED_MESSAGE = '실행 주기가 없어 복제할 수 없습니다. 편집에서 실행 주기를 정해 저장한 뒤 복제하세요.';
// 주기 없는 작업 — 「복제」가 막혀 「편집」 토스트가 뜬다
const SOURCE_JOB = createJob({ id: 1, cronExpression: null, triggerType: 'BOTH' });
const OTHER_JOB = createJob({ id: 2, name: '다른 작업' });
// 주기가 있어 복제되는 작업 1 과 그 복사본 — 앞의 핸들러가 우선해 openSource 의 작업 1 을 가린다
const CLONABLE_JOB = createJob({ id: 1 });
const COPY_JOB = createJob({ id: 3, name: SOURCE_NAME + ' (복사본)', enabled: false });
const CLONABLE_HANDLERS = [
  ...jobDetailHandlers(1, { job: CLONABLE_JOB }),
  ...jobDetailHandlers(3, { job: COPY_JOB }),
  jobsList([CLONABLE_JOB, OTHER_JOB]),
];
const STARTED_MESSAGE = '"' + SOURCE_NAME + '" 실행이 시작되었습니다.';
const RUNNING_MESSAGE = '이미 실행 중인 작업입니다.';

/** 「지금 실행」이 띄우는 토스트 — [버튼, 문구, 실행 요청의 응답]. 상세·목록 시험이 같이 쓴다 */
const EXECUTE_CASES = [
  ['결과 보기', STARTED_MESSAGE, () => new HttpResponse(null, { status: 202 })],
  [
    '실행 이력',
    RUNNING_MESSAGE,
    () =>
      HttpResponse.json(
        { status: 409, error: 'Conflict', code: 'PROACTIVE_JOB_ALREADY_RUNNING', message: RUNNING_MESSAGE },
        { status: 409 },
      ),
  ],
] as const;

/** 목록·새 작업·상세 라우트를 함께 올리고 시작 주소(기본은 작업 1 상세)에서 시작한다 */
async function openSource(handlers: RequestHandler[] = [], path = '/ai-insights/jobs/1', permissions?: string[]) {
  const view = renderAiInsight(
    <Routes>
      <Route path="/ai-insights/jobs" element={<AiInsightJobsPage />} />
      <Route path={NEW_JOB_PATH} element={<ProactiveJobDetailPage />} />
      <Route path="/ai-insights/jobs/:id" element={<ProactiveJobDetailPage />} />
    </Routes>,
    {
      path,
      permissions,
      // 토스트를 띄운 뒤 다른 화면을 열고 입력까지 하고 누르므로, 느린 실행에서 먼저 사라지지 않게 계속 띄워 둔다
      toastDuration: Infinity,
      handlers: [
        ...handlers,
        ...jobDetailHandlers(1, { job: SOURCE_JOB }),
        ...jobDetailHandlers(2, { job: OTHER_JOB }),
        http.get(PROACTIVE + '/jobs/:id/anomaly-events', () => HttpResponse.json([])),
        jobsList([SOURCE_JOB, OTHER_JOB]),
        // 앞의 핸들러가 우선하므로 여기의 빈 작업 목록은 위 jobsList 에 가려진다
        ...newJobHandlers(),
      ],
    },
  );
  // 목록은 작업 1 행의 링크, 상세는 제목이 보이면 준비된 것이다
  await screen.findByRole(path === LIST_PATH ? 'link' : 'heading', { name: SOURCE_NAME });
  return view;
}

type View = Awaited<ReturnType<typeof openSource>>;

/** 토스트 버튼을 누른다 — 머리의 같은 이름 버튼과 섞이지 않게 토스트 안에서 찾는다 */
async function pressToastButton(view: View, message: string, name: string) {
  await view.user.click(within(await findToast(message)).getByRole('button', { name }));
}

/** 작업 1 에서 「복제」를 눌러 막힘 토스트(「편집」 버튼)를 띄운다 */
async function raiseBlockedToast(view: View) {
  await view.user.click(screen.getByRole('button', { name: '복제' }));
  await findToast(BLOCKED_MESSAGE);
}

/** 머리글의 「편집」 버튼 */
function editButton() {
  return within(document.querySelector('header')!).getByRole('button', { name: '편집' });
}

/** 지금 화면을 편집 상태로 열고 작업 이름을 바꿔 미저장 상태로 만든다 */
async function editName(view: View, value: string) {
  await view.user.click(editButton());
  await view.user.clear(nameBox());
  await view.user.type(nameBox(), value);
}

/** 작업 2 로 옮긴다 */
async function openOtherJob() {
  await moveTo('/ai-insights/jobs/2');
  await screen.findByRole('heading', { name: '다른 작업' });
}

/** 작업 2 로 옮겨 이름을 고치던 상태를 만든다 */
async function editOtherJob(view: View) {
  await openOtherJob();
  await editName(view, '고친 이름');
}

/** 새 작업 화면으로 옮겨 이름을 입력하던 상태를 만든다 */
async function editNewJob(view: View) {
  await moveTo(NEW_JOB_PATH);
  await screen.findByRole('button', { name: '만들기' });
  await view.user.type(nameBox(), '새 이름');
}

describe('작업 상세에서 띄운 토스트 (WD-1799)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it('다른 작업을 편집하던 중 「편집」을 누르면 확인 창이 뜨고, 취소하면 값과 초점이 남는다', async () => {
    const view = await openSource();
    await raiseBlockedToast(view);
    await editOtherJob(view);

    await pressToastButton(view, BLOCKED_MESSAGE, '편집');

    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1);
    expect(view.location()).toBe('/ai-insights/jobs/2');

    await view.user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(view.location()).toBe('/ai-insights/jobs/2');
    expect(nameBox()).toHaveValue('고친 이름');
    await waitFor(() => expect(nameBox()).toHaveFocus());
  });

  it('「이탈」을 고르면 원본 작업의 개요가 편집 상태로 열린다', async () => {
    const view = await openSource();
    await raiseBlockedToast(view);
    await editOtherJob(view);
    await pressToastButton(view, BLOCKED_MESSAGE, '편집');

    await view.user.click(await screen.findByRole('button', { name: '이탈' }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=overview'));
    expect(await screen.findByRole('button', { name: '저장' })).toBeInTheDocument();
    await waitFor(() => expect(nameBox()).toHaveValue(SOURCE_NAME));
  });

  it.each(EXECUTE_CASES)('다른 작업을 편집하던 중 「$name」 버튼을 누르면 확인하고, 「이탈」하면 실행 이력으로 간다', async (button, message, respond) => {
    const view = await openSource([captureRequests('post', '/proactive/jobs/1/execute', respond).handler]);
    await view.user.click(screen.getByRole('button', { name: '지금 실행' }));
    await findToast(message);
    await editOtherJob(view);

    await pressToastButton(view, message, button);

    await findGuardDialog();
    expect(view.location()).toBe('/ai-insights/jobs/2');
    await view.user.click(screen.getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=executions'));
  });

  it('새 작업에 입력하던 중 눌러도 확인 창이 뜬다', async () => {
    const view = await openSource();
    await raiseBlockedToast(view);
    await editNewJob(view);

    await pressToastButton(view, BLOCKED_MESSAGE, '편집');

    await findGuardDialog();
    expect(view.location()).toBe(NEW_JOB_PATH);
    await view.user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(nameBox()).toHaveValue('새 이름');
  });

  it('새 작업에 입력하던 중 「이탈」하면 쓰던 값이 원본 작업에 섞이지 않는다', async () => {
    const view = await openSource();
    await raiseBlockedToast(view);
    await editNewJob(view);
    await pressToastButton(view, BLOCKED_MESSAGE, '편집');

    await view.user.click(await screen.findByRole('button', { name: '이탈' }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=overview'));
    expect(await screen.findByRole('button', { name: '저장' })).toBeInTheDocument();
    await waitFor(() => expect(nameBox()).toHaveValue(SOURCE_NAME));
  });

  it('편집이 없으면 묻지 않고 이동한다', async () => {
    const view = await openSource();
    await raiseBlockedToast(view);
    await moveTo('/ai-insights/jobs/2');
    await screen.findByRole('heading', { name: '다른 작업' });

    await pressToastButton(view, BLOCKED_MESSAGE, '편집');

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=overview'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('같은 작업을 편집하던 중 누르면 묻지 않고 값이 남는다', async () => {
    const view = await openSource();
    await raiseBlockedToast(view);
    await editName(view, '고친 이름');

    await pressToastButton(view, BLOCKED_MESSAGE, '편집');

    await waitFor(() => expect(nameBox()).toHaveFocus());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(nameBox()).toHaveValue('고친 이름');
    // 버튼이 아무것도 하지 않아도 위 단언은 통과하므로 주소로 이동을 확인한다
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=overview'));
  });

  it('저장을 기다리는 동안 누르면 칸이 풀린 뒤에 첫 칸으로 초점이 간다 (WD-1936)', async () => {
    const put = holdRequest('put', '/proactive/jobs/1', () =>
      HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }),
    );
    const view = await openSource([put.handler]);
    await raiseBlockedToast(view);
    await editName(view, '고친 이름');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));

    await pressToastButton(view, BLOCKED_MESSAGE, '편집');
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=overview'));
    // 초점은 다음 프레임에 옮기므로 몇 프레임을 보낸 뒤 본다 — 시험 환경은 inert 칸에도 초점을 주어, 미리 옮기면 여기서 걸린다
    await act(() => sleep(100));
    expect(nameBox()).not.toHaveFocus();

    put.release();
    await findToast('서버 오류');
    await waitFor(() => expect(nameBox()).toHaveFocus());
    expect(nameBox()).toHaveValue('고친 이름');
  });

  it('칸이 풀리기를 기다리는 사이 폼 밖의 칸에 글을 쓰고 있으면 초점을 빼앗지 않는다 (WD-1936)', async () => {
    const put = holdRequest('put', '/proactive/jobs/1', () =>
      HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }),
    );
    const view = await openSource([put.handler]);
    await raiseBlockedToast(view);
    await editName(view, '고친 이름');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await pressToastButton(view, BLOCKED_MESSAGE, '편집');
    // AI 챗처럼 폼 밖에 있는 입력 칸
    const outside = document.body.appendChild(document.createElement('textarea'));
    try {
      outside.focus();
      put.release();
      await findToast('서버 오류');
      await act(() => sleep(100));
      expect(outside).toHaveFocus();
    } finally {
      outside.remove();
    }
  });
});

describe('작업 목록에서 띄운 토스트 (WD-1799)', () => {
  afterEach(() => resetGuardRegistryForTest());

  /** 목록의 작업 1 행에서 그 버튼이 붙은 토스트를 띄운다 — 「편집」은 막힌 「복제」, 나머지는 「지금 실행」 */
  async function openListWithToast(button: '편집' | '결과 보기' | '실행 이력') {
    const executeCase = EXECUTE_CASES.find(([name]) => name === button);
    const message = executeCase ? executeCase[1] : BLOCKED_MESSAGE;
    const view = await openSource(
      executeCase ? [captureRequests('post', '/proactive/jobs/1/execute', executeCase[2]).handler] : [],
      LIST_PATH,
    );
    const rowButton = SOURCE_NAME + (executeCase ? ' 지금 실행' : ' 복제');
    await view.user.click(screen.getByRole('button', { name: rowButton }));
    await findToast(message);
    return { view, message };
  }

  it.each(['결과 보기', '실행 이력'] as const)(
    '이미 그 작업의 실행 이력 탭에서 「$name」 버튼을 누르면 이력이 늘지 않는다',
    async (button) => {
      const { view, message } = await openListWithToast(button);
      await moveTo('/ai-insights/jobs/1?tab=executions');
      await screen.findByRole('heading', { name: SOURCE_NAME });
      const length = window.history.length;

      await pressToastButton(view, message, button);

      expect(window.history.length).toBe(length);
      await goBack();
      await waitFor(() => expect(view.location()).toBe(LIST_PATH));
    },
  );

  it('「편집」을 이미 그 작업의 개요에서 누르면 이력이 늘지 않고 편집 상태가 된다', async () => {
    const { view, message } = await openListWithToast('편집');
    await moveTo('/ai-insights/jobs/1?tab=overview');
    await screen.findByRole('heading', { name: SOURCE_NAME });
    const length = window.history.length;

    await pressToastButton(view, message, '편집');

    expect(await screen.findByRole('button', { name: '저장' })).toBeInTheDocument();
    expect(window.history.length).toBe(length);
  });

  it.each(['편집', '결과 보기', '실행 이력'] as const)(
    '다른 작업을 편집하던 중 「$name」 버튼을 누르면 확인 창이 뜨고 취소하면 값이 남는다',
    async (button) => {
      const { view, message } = await openListWithToast(button);
      await editOtherJob(view);

      await pressToastButton(view, message, button);

      await findGuardDialog();
      expect(view.location()).toBe('/ai-insights/jobs/2');
      await view.user.click(screen.getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(view.location()).toBe('/ai-insights/jobs/2');
      expect(nameBox()).toHaveValue('고친 이름');
    },
  );

  it.each([
    ['편집', '/ai-insights/jobs/1?tab=overview'],
    ['결과 보기', '/ai-insights/jobs/1?tab=executions'],
    ['실행 이력', '/ai-insights/jobs/1?tab=executions'],
  ] as const)('목록에 머문 채 「$name」 버튼을 누르면 묻지 않고 그 탭으로 간다', async (button, url) => {
    const { view, message } = await openListWithToast(button);

    await pressToastButton(view, message, button);

    await waitFor(() => expect(view.location()).toBe(url));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

/** 「복제」를 누르고 응답은 release() 를 부를 때까지 붙잡아 둔다 */
async function pressCloneAndHold(path?: string, buttonName = '복제') {
  const { release, ...clone } = holdRequest('post', '/proactive/jobs', () => HttpResponse.json(COPY_JOB));
  const view = await openSource([clone.handler, ...CLONABLE_HANDLERS], path);
  await view.user.click(screen.getByRole('button', { name: buttonName }));
  await waitFor(() => expect(clone.calls).toHaveLength(1));
  return { view, release };
}

/** 응답을 풀고 성공 토스트까지 기다린다 — 토스트가 떴으면 이동 여부 판정도 끝났다 */
async function releaseAndFindToast(release: () => void) {
  release();
  await findToast(cloneSuccessMessage(COPY_JOB.name));
}

describe('복제 응답이 늦을 때 (WD-1848)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it('기다리는 동안 이름을 고치던 편집이 남고 토스트만 뜬다', async () => {
    const { view, release } = await pressCloneAndHold();
    await editName(view, '고친 이름');

    await releaseAndFindToast(release);

    expect(view.location()).toBe('/ai-insights/jobs/1');
    expect(nameBox()).toHaveValue('고친 이름');
  });

  it('「편집」만 눌렀어도 편집 화면에 머문다', async () => {
    const { view, release } = await pressCloneAndHold();
    await view.user.click(editButton());

    await releaseAndFindToast(release);

    expect(view.location()).toBe('/ai-insights/jobs/1');
    expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument();
  });

  it('다른 작업으로 옮겨 편집하던 중이면 그 편집이 남는다', async () => {
    const { view, release } = await pressCloneAndHold();
    await editOtherJob(view);

    await releaseAndFindToast(release);

    expect(view.location()).toBe('/ai-insights/jobs/2');
    expect(nameBox()).toHaveValue('고친 이름');
  });

  it('다른 작업을 보고만 있어도 끌고 가지 않는다', async () => {
    const { view, release } = await pressCloneAndHold();
    await openOtherJob();

    await releaseAndFindToast(release);

    expect(view.location()).toBe('/ai-insights/jobs/2');
  });

  it('아무것도 하지 않았으면 복사본 편집 화면으로 간다', async () => {
    const { view, release } = await pressCloneAndHold();

    await releaseAndFindToast(release);

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/3?tab=overview'));
    expect(await screen.findByRole('button', { name: '저장' })).toBeInTheDocument();
  });

  it('탭만 바꾸며 기다렸으면 복사본으로 간다', async () => {
    const { view, release } = await pressCloneAndHold();
    await view.user.click(screen.getByRole('tab', { name: '모니터링' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=monitoring'));

    await releaseAndFindToast(release);

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/3?tab=overview'));
  });

  it('편집을 취소한 뒤 응답이 오면 복사본으로 간다', async () => {
    const { view, release } = await pressCloneAndHold();
    await editName(view, '고친 이름');
    await view.user.click(screen.getByRole('button', { name: '취소' }));
    await view.user.click(await screen.findByRole('button', { name: '이탈' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    await releaseAndFindToast(release);

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/3?tab=overview'));
  });

  it('목록에서 복제하고 다른 작업을 편집하던 중이면 그 편집이 남는다', async () => {
    const { view, release } = await pressCloneAndHold(LIST_PATH, SOURCE_NAME + ' 복제');
    await editOtherJob(view);

    await releaseAndFindToast(release);

    expect(view.location()).toBe('/ai-insights/jobs/2');
    expect(nameBox()).toHaveValue('고친 이름');
  });
});

/** 작업 1 의 삭제를 확정하고 응답(기본 204, 본문 없음)은 release() 를 부를 때까지 붙잡아 둔다 */
async function confirmDeleteAndHold(status = 204, path?: string, body?: Record<string, unknown>, permissions?: string[]) {
  const { release, ...remove } = holdRequest('delete', '/proactive/jobs/1', () =>
    body ? HttpResponse.json(body, { status }) : new HttpResponse(null, { status }),
  );
  const view = await openSource([remove.handler], path, permissions);
  await deleteAndWait(view, remove.calls);
  return { view, release };
}

/** 작업 1 의 「삭제」(표에서는 opener 이름의 행 버튼)를 확정하고 요청이 나가 확인 창이 닫힐 때까지 기다린다 */
async function deleteAndWait(view: View, calls: unknown[], opener = '삭제') {
  await view.user.click(await screen.findByRole('button', { name: opener }));
  await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
}

describe('삭제 응답이 늦을 때 (WD-1848)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it('지우는 작업의 「편집」은 응답까지 잠기고, 성공하면 목록으로 간다', async () => {
    const { view, release } = await confirmDeleteAndHold();
    expect(editButton()).toBeDisabled();

    release();
    await findToast('작업이 삭제되었습니다.');

    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

  it('다른 작업으로 옮겨 편집하던 중이면 그 편집이 남고 지운 작업 이름을 알린다', async () => {
    const { view, release } = await confirmDeleteAndHold();
    await openOtherJob();
    expect(editButton()).toBeEnabled();
    await editName(view, '고친 이름');

    release();
    await findToast(`「${SOURCE_NAME}」 작업이 삭제되었습니다.`);

    expect(view.location()).toBe('/ai-insights/jobs/2');
    expect(nameBox()).toHaveValue('고친 이름');
  });

  it('삭제가 실패하면 「편집」이 다시 눌린다', async () => {
    const { release } = await confirmDeleteAndHold(500);
    expect(editButton()).toBeDisabled();

    release();

    await waitFor(() => expect(editButton()).toBeEnabled());
  });

  it('다른 작업에 갔다가 지우는 작업으로 돌아와 있으면 목록으로 간다', async () => {
    const { view, release } = await confirmDeleteAndHold();
    await openOtherJob();
    await moveTo('/ai-insights/jobs/1');
    await screen.findByRole('heading', { name: SOURCE_NAME });

    release();
    await findToast('작업이 삭제되었습니다.');

    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

  it('끝에 / 가 붙은 주소로 열어 지워도 목록으로 간다', async () => {
    const { view, release } = await confirmDeleteAndHold(204, '/ai-insights/jobs/1/');

    release();
    await findToast('작업이 삭제되었습니다.');

    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

  it('막힌 복제 토스트의 「편집」으로도 지우는 작업의 편집은 열리지 않는다', async () => {
    const { release, ...remove } = holdRequest('delete', '/proactive/jobs/1', () => new HttpResponse(null, { status: 204 }));
    const view = await openSource([remove.handler]);
    await raiseBlockedToast(view);
    await deleteAndWait(view, remove.calls);

    await pressToastButton(view, BLOCKED_MESSAGE, '편집');
    // 버튼이 아무것도 하지 않아도 아래 단언은 통과하므로 주소로 이동을 확인한다
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=overview'));
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();

    release();
    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });
});

/** 목록으로 옮긴다 */
async function openList() {
  await moveTo(LIST_PATH);
  await screen.findByRole('link', { name: SOURCE_NAME });
}

/** 작업 1 로 옮긴다 */
async function openSourceJob() {
  await moveTo('/ai-insights/jobs/1');
  await screen.findByRole('heading', { name: SOURCE_NAME });
}

/** 머리글의 「삭제」 버튼 */
function deleteButton() {
  return within(document.querySelector('header')!).getByRole('button', { name: '삭제' });
}

describe('삭제를 기다리며 화면을 떠났을 때 (WD-1895)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it('목록에 갔다가 다시 열어도 「편집」과 「삭제」가 잠겨 있다', async () => {
    const { release } = await confirmDeleteAndHold();
    await openList();
    await openSourceJob();

    expect(editButton()).toBeDisabled();
    expect(deleteButton()).toBeDisabled();
    release();
  });

  it('목록에 갔다가 다른 작업을 열면 「편집」과 「삭제」가 눌린다', async () => {
    const { release } = await confirmDeleteAndHold();
    await openList();
    await openOtherJob();

    expect(editButton()).toBeEnabled();
    expect(deleteButton()).toBeEnabled();
    release();
  });

  it('목록에서 막힌 복제 토스트의 「편집」으로 다시 열어도 편집이 열리지 않는다', async () => {
    const { release, ...remove } = holdRequest('delete', '/proactive/jobs/1', () => new HttpResponse(null, { status: 204 }));
    const view = await openSource([remove.handler]);
    await raiseBlockedToast(view);
    await deleteAndWait(view, remove.calls);
    await openList();

    await pressToastButton(view, BLOCKED_MESSAGE, '편집');

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=overview'));
    await screen.findByRole('heading', { name: SOURCE_NAME });
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
    release();
  });

  it('목록에 갔다가 다시 연 채 삭제가 끝나면 알리고 목록으로 간다', async () => {
    const { view, release } = await confirmDeleteAndHold();
    await openList();
    await openSourceJob();

    release();
    const toast = await findToast('작업이 삭제되었습니다.');

    // 지우는 작업의 화면에 돌아와 있으므로 떠난 뒤의 이름 문구가 아니다
    expect(toast).not.toHaveTextContent(SOURCE_NAME);
    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

  it('탭이 붙은 주소로 다시 열어도 목록으로 간다', async () => {
    const { view, release } = await confirmDeleteAndHold();
    await openList();
    await moveTo('/ai-insights/jobs/1?tab=monitoring');
    await screen.findByRole('heading', { name: SOURCE_NAME });

    release();
    await findToast('작업이 삭제되었습니다.');

    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

  it('다시 연 채 삭제가 실패하면 알리고 「편집」이 다시 눌린다', async () => {
    const { view, release } = await confirmDeleteAndHold(500);
    await openList();
    await openSourceJob();

    release();
    const toast = await findToast('작업 삭제에 실패했습니다.');

    expect(toast).not.toHaveTextContent(SOURCE_NAME);
    await waitFor(() => expect(editButton()).toBeEnabled());
    expect(view.location()).toBe('/ai-insights/jobs/1');
  });

  it('목록으로 떠난 뒤 삭제되면 작업 이름을 알린다', async () => {
    const { view, release } = await confirmDeleteAndHold();
    await openList();

    release();
    await findToast(`「${SOURCE_NAME}」 작업이 삭제되었습니다.`);

    expect(view.location()).toBe(LIST_PATH);
  });

  it('목록으로 떠난 뒤 실패하면 작업 이름과 사유를 알린다', async () => {
    const reason = '실행 중인 작업은 삭제할 수 없습니다.';
    const { view, release } = await confirmDeleteAndHold(409, undefined, { status: 409, error: 'Conflict', message: reason });
    await openList();

    release();
    const toast = await findToast(`「${SOURCE_NAME}」 작업 삭제에 실패했습니다.`);

    expect(within(toast).getByText(reason)).toBeInTheDocument();
    expect(view.location()).toBe(LIST_PATH);
  });

  it('다른 작업으로 옮긴 뒤 실패해도 작업 이름을 알린다', async () => {
    const { view, release } = await confirmDeleteAndHold(500);
    await openOtherJob();

    release();
    await findToast(`「${SOURCE_NAME}」 작업 삭제에 실패했습니다.`);

    expect(view.location()).toBe('/ai-insights/jobs/2');
  });

  it('끝에 / 가 붙은 주소에서 지우고 다른 작업에 들렀다 / 없는 주소로 돌아와도 목록으로 간다', async () => {
    const { view, release } = await confirmDeleteAndHold(204, '/ai-insights/jobs/1/');
    await openOtherJob();
    await openSourceJob();

    release();
    const toast = await findToast('작업이 삭제되었습니다.');

    expect(toast).not.toHaveTextContent(SOURCE_NAME);
    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

  it('두 작업을 잇달아 지우면 둘 다 결과를 알린다', async () => {
    const { release: releaseOther, ...removeOther } = holdRequest('delete', '/proactive/jobs/2', () => new HttpResponse(null, { status: 204 }));
    const { release, ...remove } = holdRequest('delete', '/proactive/jobs/1', () => new HttpResponse(null, { status: 204 }));
    const view = await openSource([remove.handler, removeOther.handler]);
    await deleteAndWait(view, remove.calls);
    // 화면을 새로 만들지 않고 옮긴다 — 같은 훅이 두 번째 삭제를 맡아도 앞 삭제의 결과가 묻히지 않아야 한다
    await openOtherJob();
    await deleteAndWait(view, removeOther.calls);

    release();
    await findToast(`「${SOURCE_NAME}」 작업이 삭제되었습니다.`);
    expect(editButton()).toBeDisabled();

    releaseOther();
    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

});

/** 머리글 버튼 하나의 요청 — 실패 문구(failure)와 화면을 떠난 뒤의 성공 문구(awaySuccess) */
interface HeaderAction {
  name: string;
  path: string;
  failure: string;
  awaySuccess: string;
  succeed: () => Response;
  permissions?: string[];
}

const EXECUTE_ACTION: HeaderAction = {
  name: '지금 실행',
  path: '/proactive/jobs/1/execute',
  failure: '실행에 실패했습니다.',
  awaySuccess: STARTED_MESSAGE,
  succeed: () => new HttpResponse(null, { status: 202 }),
};
const CLONE_ACTION: HeaderAction = {
  name: '복제',
  path: '/proactive/jobs',
  failure: '작업 복제에 실패했습니다.',
  awaySuccess: cloneSuccessMessage(COPY_JOB.name),
  succeed: () => HttpResponse.json(COPY_JOB),
};
const HEADER_ACTIONS: HeaderAction[] = [
  {
    name: '끄기',
    path: '/proactive/jobs/1/disable',
    failure: '작업을 끄지 못했습니다.',
    awaySuccess: `「${SOURCE_NAME}」 작업이 비활성화되었습니다.`,
    succeed: () => new HttpResponse(null, { status: 204 }),
    // 「끄기」는 쓰기 권한이 없는 작성자에게만 보인다
    permissions: PROACTIVE_READ_ONLY,
  },
  EXECUTE_ACTION,
  CLONE_ACTION,
];

/** 작업 1 머리글의 버튼을 누르고 응답은 release() 를 부를 때까지 붙잡아 둔다 */
async function pressHeaderAndHold({ name, path, permissions }: HeaderAction, respond: () => Response) {
  const { release, ...request } = holdRequest('post', path, respond);
  const view = await openSource([request.handler, ...CLONABLE_HANDLERS], undefined, permissions);
  await view.user.click(await screen.findByRole('button', { name }));
  await waitFor(() => expect(request.calls).toHaveLength(1));
  return { view, release };
}

const REASON = '서버가 준 사유';
/** 서버 사유가 든 500 응답 */
const failure = () => HttpResponse.json({ status: 500, error: 'Internal Server Error', message: REASON }, { status: 500 });
/** 본문 없는 204 응답 */
const succeed = () => new HttpResponse(null, { status: 204 });

describe('끄기·실행·복제를 기다리며 화면을 떠났을 때 (WD-1895)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it.each(HEADER_ACTIONS)('목록으로 떠난 뒤 「$name」가 실패하면 작업 이름과 사유를 알린다', async (action) => {
    const { view, release } = await pressHeaderAndHold(action, failure);
    await openList();

    release();
    const toast = await findToast(`「${SOURCE_NAME}」 ${action.failure}`);

    expect(within(toast).getByText(REASON)).toBeInTheDocument();
    expect(view.location()).toBe(LIST_PATH);
  });

  it.each(HEADER_ACTIONS)('목록으로 떠난 뒤 「$name」가 성공하면 이름이 든 알림만 뜨고 이동하지 않는다', async (action) => {
    const { view, release } = await pressHeaderAndHold(action, action.succeed);
    await openList();

    release();
    await findToast(action.awaySuccess);

    expect(view.location()).toBe(LIST_PATH);
  });

  it.each(HEADER_ACTIONS)('떠났다 돌아와 있으면 「$name」 실패를 지금 문구로 알린다', async (action) => {
    const { release } = await pressHeaderAndHold(action, failure);
    await openList();
    await openSourceJob();

    release();
    const toast = await findToast(REASON);

    expect(toast).not.toHaveTextContent(SOURCE_NAME);
  });

  it('떠난 뒤 이미 실행 중(409)이면 작업 이름을 알리고 「실행 이력」으로 그 작업을 연다', async () => {
    const { view, release } = await pressHeaderAndHold(EXECUTE_ACTION, EXECUTE_CASES[1][2]);
    await openList();

    release();
    const message = `「${SOURCE_NAME}」 ${RUNNING_MESSAGE}`;
    await pressToastButton(view, message, '실행 이력');

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=executions'));
  });
});

describe('지우는 중의 머리글 버튼 (WD-1895)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it('「복제」와 「지금 실행」도 잠기고, 삭제가 실패하면 다시 눌린다', async () => {
    const { release } = await confirmDeleteAndHold(500);
    for (const name of ['복제', '지금 실행']) expect(screen.getByRole('button', { name })).toBeDisabled();

    release();

    await waitFor(() => expect(screen.getByRole('button', { name: '복제' })).toBeEnabled());
    expect(screen.getByRole('button', { name: '지금 실행' })).toBeEnabled();
  });

  it('쓰기 권한이 없는 작성자의 「끄기」도 잠긴다', async () => {
    const { release } = await confirmDeleteAndHold(500, undefined, undefined, PROACTIVE_READ_ONLY);
    expect(screen.getByRole('button', { name: '끄기' })).toBeDisabled();

    release();

    await waitFor(() => expect(screen.getByRole('button', { name: '끄기' })).toBeEnabled());
  });
});

const WORKSPACE_TAB = '워크스페이스 전체';
const WORKSPACE_PATH = LIST_PATH + '?view=workspace';

/** 「워크스페이스 전체」 목록 — 내 작업 1 도 들어 있다 */
const workspaceList = () =>
  http.get(PROACTIVE + '/admin/jobs', () =>
    HttpResponse.json([
      createAdminJobRow({ id: 1, name: SOURCE_NAME, ownerName: '나' }),
      // 잠금이 그 행에만 걸리는지 보는 남의 작업 (WD-1918)
      createAdminJobRow({ id: 9, name: '남의 작업', ownerName: '홍길동' }),
    ]),
  );

/** 「워크스페이스 전체」 탭으로 옮긴다 */
async function openWorkspaceTab(view: View) {
  await view.user.click(await screen.findByRole('tab', { name: WORKSPACE_TAB }));
  await screen.findByTestId('workspace-job-1');
}

/** 목록 행의 버튼 가운데 결과를 기다리는 둘 — 문구와 응답은 머리글의 같은 버튼과 같다 */
const ROW_ACTIONS = HEADER_ACTIONS.filter(({ name }) => name !== '끄기');

/** 목록의 작업 1 행 버튼을 누르고 응답은 release() 를 부를 때까지 붙잡아 둔다 */
async function pressRowAndHold({ name, path }: HeaderAction, respond: () => Response, permissions?: string[]) {
  const { release, ...request } = holdRequest('post', path, respond);
  const view = await openSource([request.handler, workspaceList(), ...CLONABLE_HANDLERS], LIST_PATH, permissions);
  // 관리자는 권한이 온 뒤 목록이 탭 안으로 옮겨 다시 마운트된다 — 그 뒤에 눌러야 같은 목록에서 기다린다
  if (permissions) await screen.findByRole('tab', { name: WORKSPACE_TAB });
  await view.user.click(await screen.findByRole('button', { name: `${SOURCE_NAME} ${name}` }));
  await waitFor(() => expect(request.calls).toHaveLength(1));
  return { view, release };
}

describe('목록에서 누른 복제·실행을 기다리며 떠났을 때 (WD-1904)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it.each(ROW_ACTIONS)('다른 작업으로 떠난 뒤 「$name」이 실패하면 이름과 사유를 알리고 화면은 그대로다', async (action) => {
    const { view, release } = await pressRowAndHold(action, failure);
    await openOtherJob();

    release();
    const toast = await findToast(`「${SOURCE_NAME}」 ${action.failure}`);

    expect(within(toast).getByText(REASON)).toBeInTheDocument();
    expect(view.location()).toBe('/ai-insights/jobs/2');
  });

  it.each(ROW_ACTIONS)('다른 작업을 편집하던 중 「$name」이 성공하면 알림만 뜨고 쓰던 값이 남는다', async (action) => {
    const { view, release } = await pressRowAndHold(action, action.succeed);
    await editOtherJob(view);

    release();
    await findToast(action.awaySuccess);

    expect(view.location()).toBe('/ai-insights/jobs/2');
    expect(nameBox()).toHaveValue('고친 이름');
  });

  it.each(ROW_ACTIONS)('떠났다 목록으로 돌아온 뒤 「$name」이 실패해도 이름을 알린다', async (action) => {
    const { release } = await pressRowAndHold(action, failure);
    await openOtherJob();
    await openList();

    release();
    await findToast(`「${SOURCE_NAME}」 ${action.failure}`);
  });

  it('떠났다 목록으로 돌아온 뒤 복제가 성공해도 복사본으로 옮기지 않는다', async () => {
    const { view, release } = await pressRowAndHold(CLONE_ACTION, CLONE_ACTION.succeed);
    await openOtherJob();
    await openList();

    await releaseAndFindToast(release);

    expect(view.location()).toBe(LIST_PATH);
  });

  it('떠난 뒤 이미 실행 중(409)이면 이름과 함께 알리고 「실행 이력」으로 그 작업을 연다', async () => {
    const { view, release } = await pressRowAndHold(EXECUTE_ACTION, EXECUTE_CASES[1][2]);
    await openOtherJob();

    release();
    await pressToastButton(view, `「${SOURCE_NAME}」 ${RUNNING_MESSAGE}`, '실행 이력');

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=executions'));
  });

  it.each(ROW_ACTIONS)('목록에 머문 채 「$name」이 실패하면 지금 문구 그대로다', async (action) => {
    const { release } = await pressRowAndHold(action, failure);

    release();
    const toast = await findToast(REASON);

    expect(toast).not.toHaveTextContent(SOURCE_NAME);
  });
});

describe('목록에서 누르고 「워크스페이스 전체」 탭으로 옮겼을 때 (WD-1904)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it('늦게 온 복제 성공이 복사본으로 옮기지 않는다', async () => {
    const { view, release } = await pressRowAndHold(CLONE_ACTION, CLONE_ACTION.succeed, PROACTIVE_ADMIN);
    await openWorkspaceTab(view);

    await releaseAndFindToast(release);

    expect(view.location()).toBe(WORKSPACE_PATH);
  });

  it.each(ROW_ACTIONS)('「$name」이 실패하면 작업 이름을 알린다', async (action) => {
    const { view, release } = await pressRowAndHold(action, failure, PROACTIVE_ADMIN);
    await openWorkspaceTab(view);

    release();
    await findToast(`「${SOURCE_NAME}」 ${action.failure}`);
  });

  it('「내 작업」 탭에 머물렀으면 복사본으로 간다', async () => {
    const { view, release } = await pressRowAndHold(CLONE_ACTION, CLONE_ACTION.succeed, PROACTIVE_ADMIN);

    await releaseAndFindToast(release);

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/3?tab=overview'));
  });
});

/** 목록 행의 버튼 하나 */
const rowButton = (jobName: string, action: string) => screen.getByRole('button', { name: `${jobName} ${action}` });

describe('요청을 기다리다 목록을 떠났다 돌아왔을 때 (WD-1904)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it.each(ROW_ACTIONS)('그 행의 「$name」만 잠겨 있고, 응답이 오면 다시 눌린다', async (action) => {
    const { release } = await pressRowAndHold(action, failure);
    await openOtherJob();
    await openList();

    // 요청 중 잠금은 초점을 지키려 disabled 가 아니라 aria-disabled 로 한다 (WD-1979)
    const expectLocked = (jobName: string, locked: boolean) => {
      const button = rowButton(jobName, action.name) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBe(locked ? 'true' : null);
    };
    expectLocked(SOURCE_NAME, true);
    expectLocked(OTHER_JOB.name, false);

    release();

    await waitFor(() => expectLocked(SOURCE_NAME, false));
  });
});

describe('활성 스위치를 누르고 떠났을 때 (WD-1904)', () => {
  afterEach(() => resetGuardRegistryForTest());

  /** 작업 1 의 스위치를 끄고 응답은 붙잡아 둔다 */
  async function switchOffAndHold(respond: () => Response) {
    const { release, ...request } = holdRequest('post', '/proactive/jobs/1/disable', respond);
    const view = await openSource([request.handler, ...CLONABLE_HANDLERS], LIST_PATH);
    await view.user.click(screen.getByRole('switch', { name: `${SOURCE_NAME} 활성화` }));
    await waitFor(() => expect(request.calls).toHaveLength(1));
    return { view, release };
  }

  it('성공하면 작업 이름이 든 알림이 뜨고 화면은 그대로다', async () => {
    const { view, release } = await switchOffAndHold(succeed);
    await openOtherJob();

    release();
    await findToast(`「${SOURCE_NAME}」 작업이 비활성화되었습니다.`);

    expect(view.location()).toBe('/ai-insights/jobs/2');
  });

  it('실패하면 작업 이름과 사유를 알린다', async () => {
    const { release } = await switchOffAndHold(failure);
    await openOtherJob();

    release();
    const toast = await findToast(`「${SOURCE_NAME}」 상태 변경에 실패했습니다.`);

    expect(within(toast).getByText(REASON)).toBeInTheDocument();
  });

  it.each([
    ['성공', succeed, '작업이 비활성화되었습니다.'],
    ['실패', failure, REASON],
  ] as const)('목록에 머문 채 %s하면 지금 문구 그대로다', async (_result, respond, message) => {
    const { release } = await switchOffAndHold(respond);

    release();

    expect(await findToast(message)).not.toHaveTextContent(SOURCE_NAME);
  });
});

/** 첫 조회만 답하고 그 뒤의 재조회는 붙잡아 두는 목록 — 재조회가 끝나기 전의 화면을 본다 */
function listThenHang(path: string, rows: unknown[]) {
  let calls = 0;
  return {
    calls: () => calls,
    handler: http.get(PROACTIVE + path, () => {
      calls += 1;
      return calls === 1 ? HttpResponse.json(rows) : new Promise<never>(() => {});
    }),
  };
}

describe('지우는 중인 작업의 목록 행 (WD-1904)', () => {
  afterEach(() => resetGuardRegistryForTest());

  /** 목록 행의 「복제」·「지금 실행」 버튼 */
  const rowButtons = (jobName: string) => ['복제', '지금 실행'].map((action) => rowButton(jobName, action));

  it('삭제가 성공하면 목록을 다시 읽기 전에 그 행이 사라진다', async () => {
    const list = listThenHang('/jobs', [SOURCE_JOB, OTHER_JOB]);
    const { release, ...remove } = holdRequest('delete', '/proactive/jobs/1', () => new HttpResponse(null, { status: 204 }));
    const view = await openSource([remove.handler, list.handler]);
    await deleteAndWait(view, remove.calls);
    await openList();

    release();
    await waitFor(() => expect(list.calls()).toBe(2));

    await waitFor(() => expect(screen.queryByRole('link', { name: SOURCE_NAME })).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: OTHER_JOB.name })).toBeInTheDocument();
  });

  it('삭제 전에 떠난 목록 조회가 늦게 도착해도 지운 작업이 되살아나지 않는다', async () => {
    const gate = createGate();
    let calls = 0;
    // 두 번째 조회가 삭제 전에 떠나 옛 목록을 늦게 가져온다
    const list = http.get(PROACTIVE + '/jobs', async () => {
      calls += 1;
      if (calls > 2) return HttpResponse.json([OTHER_JOB]);
      if (calls === 2) await gate.promise;
      return HttpResponse.json([SOURCE_JOB, OTHER_JOB]);
    });
    const remove = captureRequests('delete', '/proactive/jobs/1', () => new HttpResponse(null, { status: 204 }));
    const view = await openSource([remove.handler, list], LIST_PATH);
    void view.queryClient.refetchQueries({ queryKey: proactiveJobListKeys.mine, exact: true });
    await waitFor(() => expect(calls).toBe(2));
    await openSourceJob();
    await deleteAndWait(view, remove.calls);
    await findToast('작업이 삭제되었습니다.');
    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
    // 옛 조회를 이어 쓰지 않고 새로 읽는다
    await waitFor(() => expect(calls).toBe(3));

    gate.release();
    await expectQueriesSettled(view.queryClient);

    expect(await screen.findByRole('link', { name: OTHER_JOB.name })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: SOURCE_NAME })).not.toBeInTheDocument();
  });

  it('「워크스페이스 전체」에서 지우는 중이면 「내 작업」의 그 행이 잠기고, 성공하면 두 목록에서 바로 사라진다', async () => {
    const mine = listThenHang('/jobs', [SOURCE_JOB, OTHER_JOB]);
    const workspace = listThenHang('/admin/jobs', [
      createAdminJobRow({ id: 1, name: SOURCE_NAME, ownerName: '나' }),
      createAdminJobRow({ id: 9, name: '남의 작업', ownerName: '홍길동' }),
    ]);
    const { release, ...remove } = holdRequest('delete', '/proactive/admin/jobs/1', () => new HttpResponse(null, { status: 204 }));
    const view = await openSource([remove.handler, mine.handler, workspace.handler], LIST_PATH, PROACTIVE_ADMIN);
    await openWorkspaceTab(view);
    await view.user.click(screen.getByRole('button', { name: `${SOURCE_NAME} 삭제` }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(remove.calls).toHaveLength(1));
    await view.user.click(screen.getByRole('tab', { name: '내 작업' }));

    await waitFor(() => {
      for (const button of rowButtons(SOURCE_NAME)) expect(button).toBeDisabled();
    });
    for (const button of rowButtons(OTHER_JOB.name)) expect(button).toBeEnabled();

    release();
    await findToast(`"${SOURCE_NAME}" 작업을 삭제했습니다.`);

    await waitFor(() => expect(screen.queryByRole('link', { name: SOURCE_NAME })).not.toBeInTheDocument());
    expect(screen.queryByTestId('workspace-job-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('workspace-job-9')).toBeInTheDocument();
  });

  it('상세에서 지우는 중이면 그 행의 두 버튼만 잠기고, 삭제가 실패하면 다시 눌린다', async () => {
    const { view, release } = await confirmDeleteAndHold(500);
    // 삭제 뒤에 목록을 새로 연다 — 나중에 마운트된 목록도 진행 중인 삭제를 읽어야 한다
    await openList();

    for (const button of rowButtons(SOURCE_NAME)) expect(button).toBeDisabled();
    for (const button of rowButtons(OTHER_JOB.name)) expect(button).toBeEnabled();

    // 잠긴 버튼은 pointer-events 가 꺼져 실제 클릭이 버튼을 감싼 칸에 닿는다 — 행 클릭으로 새어 지우는 작업을 열지 않는다
    const buttonArea = rowButtons(SOURCE_NAME)[0].parentElement!;
    fireEvent.click(buttonArea);
    expect(view.location()).toBe(LIST_PATH);

    release();

    await waitFor(() => {
      for (const button of rowButtons(SOURCE_NAME)) expect(button).toBeEnabled();
    });
  });
});

/** 「워크스페이스 전체」 표의 행 동작 — 삭제는 확인 창까지 눌러야 요청이 나간다 */
const ADMIN_ACTIONS = [
  {
    name: '끄기',
    method: 'post',
    path: '/proactive/admin/jobs/1/disable',
    confirm: false,
    success: `"${SOURCE_NAME}" 작업을 껐습니다.`,
    failure: '작업을 끄지 못했습니다.',
  },
  {
    name: '삭제',
    method: 'delete',
    path: '/proactive/admin/jobs/1',
    confirm: true,
    success: `"${SOURCE_NAME}" 작업을 삭제했습니다.`,
    failure: '작업 삭제에 실패했습니다.',
  },
];

/** 표의 작업 1 행 버튼을 누르고 응답은 release() 를 부를 때까지 붙잡아 둔다 */
async function pressAdminAndHold({ name, method, path, confirm }: (typeof ADMIN_ACTIONS)[number], respond: () => Response) {
  const { release, ...request } = holdRequest(method, path, respond);
  const view = await openSource([request.handler, workspaceList()], LIST_PATH, PROACTIVE_ADMIN);
  await openWorkspaceTab(view);
  const opener = `${SOURCE_NAME} ${name}`;
  if (confirm) {
    await deleteAndWait(view, request.calls, opener);
  } else {
    await view.user.click(screen.getByRole('button', { name: opener }));
    await waitFor(() => expect(request.calls).toHaveLength(1));
  }
  return { view, release };
}

describe('「워크스페이스 전체」에서 누른 끄기·삭제를 기다리며 떠났을 때 (WD-1918)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it.each(ADMIN_ACTIONS)('다른 작업으로 떠난 뒤 「$name」이 실패하면 이름과 사유를 알리고 화면은 그대로다', async (action) => {
    const { view, release } = await pressAdminAndHold(action, failure);
    await openOtherJob();

    release();
    const toast = await findToast(`「${SOURCE_NAME}」 ${action.failure}`);

    expect(within(toast).getByText(REASON)).toBeInTheDocument();
    expect(view.location()).toBe('/ai-insights/jobs/2');
  });

  it.each(ADMIN_ACTIONS)('다른 작업을 편집하던 중 「$name」이 성공하면 알림이 한 번 뜨고 쓰던 값이 남는다', async (action) => {
    const { view, release } = await pressAdminAndHold(action, succeed);
    await editOtherJob(view);

    release();
    await findToast(action.success);
    await expectQueriesSettled(view.queryClient);

    expect(screen.getAllByText(action.success)).toHaveLength(1);
    expect(view.location()).toBe('/ai-insights/jobs/2');
    expect(nameBox()).toHaveValue('고친 이름');
  });

  it.each(ADMIN_ACTIONS)('「내 작업」 탭으로 옮긴 뒤 「$name」이 실패하면 작업 이름을 알린다', async (action) => {
    const { view, release } = await pressAdminAndHold(action, failure);
    await view.user.click(screen.getByRole('tab', { name: '내 작업' }));

    release();
    await findToast(`「${SOURCE_NAME}」 ${action.failure}`);
  });

  it.each(ADMIN_ACTIONS)('떠났다 표로 돌아온 뒤 「$name」이 실패해도 이름을 알린다', async (action) => {
    const { release } = await pressAdminAndHold(action, failure);
    await openOtherJob();
    await moveTo(WORKSPACE_PATH);
    await screen.findByTestId('workspace-job-1');

    release();
    await findToast(`「${SOURCE_NAME}」 ${action.failure}`);
  });

  it.each(ADMIN_ACTIONS)('표에 머문 채 「$name」이 실패하면 지금 문구 그대로다', async (action) => {
    const { release } = await pressAdminAndHold(action, failure);

    release();
    const toast = await findToast(REASON);

    expect(toast).not.toHaveTextContent(SOURCE_NAME);
  });
});

describe('지우는 중인 작업의 「워크스페이스 전체」 행 (WD-1918)', () => {
  afterEach(() => resetGuardRegistryForTest());

  /** 표 행의 「끄기」·「삭제」 버튼 */
  const adminButtons = (jobName: string) => ['끄기', '삭제'].map((action) => rowButton(jobName, action));

  /** 지우는 작업 1 행만 잠겨 있고, 응답을 풀어 실패하면 다시 눌리는지 본다 */
  async function expectRowLockedUntilFailure(release: () => void) {
    await screen.findByTestId('workspace-job-1');
    // 두 버튼 모두 초점을 지키려 disabled 가 아니라 aria-disabled 로 잠근다 (WD-1925)
    for (const button of adminButtons(SOURCE_NAME)) expect(button).toHaveAttribute('aria-disabled', 'true');
    for (const button of adminButtons('남의 작업')) expect(button).not.toHaveAttribute('aria-disabled');

    release();

    await waitFor(() => {
      for (const button of adminButtons(SOURCE_NAME)) expect(button).not.toHaveAttribute('aria-disabled');
    });
  }

  it('상세에서 지우는 중이면 그 행의 「끄기」·「삭제」만 잠기고, 실패하면 다시 눌린다', async () => {
    const { release, ...remove } = holdRequest('delete', '/proactive/jobs/1', () => new HttpResponse(null, { status: 500 }));
    const view = await openSource([remove.handler, workspaceList()], undefined, PROACTIVE_ADMIN);
    await deleteAndWait(view, remove.calls);
    await moveTo(WORKSPACE_PATH);

    await expectRowLockedUntilFailure(release);
  });

  it('이 표에서 지우다가 떠났다 돌아와도 그 행만 잠겨 있고, 실패하면 다시 눌린다', async () => {
    const deleteAction = ADMIN_ACTIONS.find(({ name }) => name === '삭제')!;
    const { release } = await pressAdminAndHold(deleteAction, failure);
    await openOtherJob();
    await moveTo(WORKSPACE_PATH);

    await expectRowLockedUntilFailure(release);
  });
});

describe('「워크스페이스 전체」에서 끄는 중이거나 막 끈 작업 (WD-1918 리뷰 후속)', () => {
  afterEach(() => resetGuardRegistryForTest());

  const disableAction = ADMIN_ACTIONS.find(({ name }) => name === '끄기')!;

  /** 끄기를 보내고 표를 떠났다가 응답 전에 돌아온다 */
  async function returnWhileDisabling(respond: () => Response) {
    const held = await pressAdminAndHold(disableAction, respond);
    await openOtherJob();
    await moveTo(WORKSPACE_PATH);
    await screen.findByTestId('workspace-job-1');
    return held;
  }

  it('끄는 중에 떠났다 돌아오면 그 행의 「끄기」만 잠겨 있고, 실패하면 다시 눌린다', async () => {
    const { release } = await returnWhileDisabling(failure);
    expect(rowButton(SOURCE_NAME, '끄기')).toHaveAttribute('aria-disabled', 'true');
    expect(rowButton('남의 작업', '끄기')).not.toHaveAttribute('aria-disabled');

    release();

    await waitFor(() => expect(rowButton(SOURCE_NAME, '끄기')).not.toHaveAttribute('aria-disabled'));
  });

  it('응답 전에 「끄기」를 잇달아 눌러도 요청은 한 번만 나간다', async () => {
    const { release, ...disable } = holdRequest('post', disableAction.path, failure);
    const view = await openSource([disable.handler, workspaceList()], LIST_PATH, PROACTIVE_ADMIN);
    await openWorkspaceTab(view);
    const button = rowButton(SOURCE_NAME, '끄기');

    // 한 act 안에서 두 번 — 화면이 잠금을 그리기 전에 들어온 두 번째 누름이다 (WD-1925)
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(button);
    await waitFor(() => expect(disable.calls).toHaveLength(1));

    release();
    await findToast(REASON);
    expect(disable.calls).toHaveLength(1);

    // 끝난 뒤에는 다시 보낼 수 있다
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    await view.user.click(button);
    await waitFor(() => expect(disable.calls).toHaveLength(2));
  });

  it('한 작업을 끄는 동안에도 다른 행을 끌 수 있다', async () => {
    const other = holdRequest('post', '/proactive/admin/jobs/9/disable', failure);
    const { release, ...disable } = holdRequest('post', disableAction.path, failure);
    const view = await openSource([disable.handler, other.handler, workspaceList()], LIST_PATH, PROACTIVE_ADMIN);
    await openWorkspaceTab(view);
    await view.user.click(rowButton(SOURCE_NAME, '끄기'));
    await waitFor(() => expect(rowButton(SOURCE_NAME, '끄기')).toHaveAttribute('aria-disabled', 'true'));

    // 다른 행은 잠기지 않고, 누르면 그 작업의 요청이 나간다 (WD-1925)
    expect(rowButton('남의 작업', '끄기')).not.toHaveAttribute('aria-disabled');
    await view.user.click(rowButton('남의 작업', '끄기'));
    await waitFor(() => expect(other.calls).toHaveLength(1));
    expect(disable.calls).toHaveLength(1);

    release();
    other.release();
    await waitFor(() => {
      for (const name of [SOURCE_NAME, '남의 작업']) expect(rowButton(name, '끄기')).not.toHaveAttribute('aria-disabled');
    });
  });

  it('끄기가 성공하면 목록을 다시 읽기 전에 「비활성」이 되고 「끄기」가 사라진다', async () => {
    const workspace = listThenHang('/admin/jobs', [
      createAdminJobRow({ id: 1, name: SOURCE_NAME, ownerName: '나' }),
      createAdminJobRow({ id: 9, name: '남의 작업', ownerName: '홍길동' }),
    ]);
    const disable = captureRequests('post', disableAction.path, succeed);
    const view = await openSource([disable.handler, workspace.handler], LIST_PATH, PROACTIVE_ADMIN);
    await openWorkspaceTab(view);

    await view.user.click(rowButton(SOURCE_NAME, '끄기'));
    await findToast(disableAction.success);
    await waitFor(() => expect(workspace.calls()).toBe(2));

    const row = screen.getByTestId('workspace-job-1');
    expect(within(row).getByText('비활성')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: `${SOURCE_NAME} 끄기` })).not.toBeInTheDocument();
    expect(rowButton('남의 작업', '끄기')).not.toHaveAttribute('aria-disabled');
  });

  it('끄기 전에 떠난 목록 조회가 늦게 도착해도 「활성」으로 되돌아가지 않는다', async () => {
    const gate = createGate();
    let calls = 0;
    // 두 번째 조회가 끄기 전에 떠나 옛 목록을 늦게 가져오고, 끈 뒤의 재조회는 끝나지 않는다
    const list = http.get(PROACTIVE + '/admin/jobs', async () => {
      calls += 1;
      if (calls > 2) return new Promise<never>(() => {});
      if (calls === 2) await gate.promise;
      return HttpResponse.json([createAdminJobRow({ id: 1, name: SOURCE_NAME, ownerName: '나' })]);
    });
    const disable = captureRequests('post', disableAction.path, succeed);
    const view = await openSource([disable.handler, list], LIST_PATH, PROACTIVE_ADMIN);
    await openWorkspaceTab(view);
    void view.queryClient.refetchQueries({ queryKey: proactiveJobListKeys.workspace, exact: true });
    await waitFor(() => expect(calls).toBe(2));

    await view.user.click(rowButton(SOURCE_NAME, '끄기'));
    await findToast(disableAction.success);
    gate.release();
    await waitFor(() => expect(calls).toBe(3));

    expect(within(screen.getByTestId('workspace-job-1')).getByText('비활성')).toBeInTheDocument();
  });
});

describe('「워크스페이스 전체」 목록 조회가 실패했을 때 (WD-1918 리뷰 후속)', () => {
  afterEach(() => resetGuardRegistryForTest());

  const LOAD_FAILED = '워크스페이스 스마트 작업 목록을 불러오지 못했습니다.';
  const FORBIDDEN = '워크스페이스 스마트 작업 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
  const retryButton = () => screen.getByRole('button', { name: '다시 시도' });

  /** 첫 조회는 rows 를 주고 그 뒤는 500 인 표를 연 뒤 재조회를 실패시킨다 */
  async function openThenFailRefetch(rows: unknown[], beforeRefetch?: (view: View) => Promise<void>) {
    let calls = 0;
    const list = http.get(PROACTIVE + '/admin/jobs', () => {
      calls += 1;
      return calls === 1 ? HttpResponse.json(rows) : new HttpResponse(null, { status: 500 });
    });
    const view = await openSource([list], LIST_PATH, PROACTIVE_ADMIN);
    await view.user.click(await screen.findByRole('tab', { name: WORKSPACE_TAB }));
    await waitFor(() => expect(view.queryClient.getQueryData(proactiveJobListKeys.workspace)).toEqual(rows));
    await beforeRefetch?.(view);
    await act(async () => {
      await view.queryClient.refetchQueries({ queryKey: proactiveJobListKeys.workspace, exact: true });
      // 조회 알림은 타이머로 묶여 늦게 온다 — 실패가 화면에 반영된 뒤에 단언해야 「그대로 남는다」가 거짓 통과하지 않는다
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.queryClient.getQueryState(proactiveJobListKeys.workspace)?.status).toBe('error');
    return view;
  }

  it('보던 행이 있으면 재조회가 실패해도 표와 열린 삭제 확인 창이 남고, 최신이 아닐 수 있다고 알린다', async () => {
    await openThenFailRefetch([createAdminJobRow({ id: 1, name: SOURCE_NAME, ownerName: '나' })], async (view) => {
      await view.user.click(await screen.findByRole('button', { name: `${SOURCE_NAME} 삭제` }));
      await screen.findByRole('alertdialog');
    });

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-job-1')).toBeInTheDocument();
    expect(screen.getByText('목록을 새로 불러오지 못했습니다. 보이는 내용이 최신이 아닐 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
  });

  it('보일 행이 없으면 빈 행이 아니라 실패 문구와 「다시 시도」를 보인다', async () => {
    await openThenFailRefetch([]);

    expect(screen.getByText(LOAD_FAILED)).toBeInTheDocument();
    expect(retryButton()).toBeInTheDocument();
    expect(screen.queryByText('워크스페이스에 스마트 작업이 없습니다.')).not.toBeInTheDocument();
  });

  /** 목록 응답을 호출 순서대로 준다(마지막 것은 되풀이) — 「워크스페이스 전체」 탭까지 옮긴다 */
  async function openWithResponses(...responses: (() => Response)[]) {
    let calls = 0;
    const list = http.get(PROACTIVE + '/admin/jobs', () => {
      const respond = responses[Math.min(calls, responses.length - 1)];
      calls += 1;
      return respond();
    });
    const view = await openSource([list], LIST_PATH, PROACTIVE_ADMIN);
    await view.user.click(await screen.findByRole('tab', { name: WORKSPACE_TAB }));
    return { view, calls: () => calls };
  }

  const status = (code: number) => () => new HttpResponse(null, { status: code });
  const jobTable = () => screen.getByRole('table', { name: '워크스페이스 전체 스마트 작업' });

  it('첫 조회가 실패하면 「다시 시도」가 보이고, 누르면 다시 조회해 목록을 보인다', async () => {
    const { view, calls } = await openWithResponses(status(500), () =>
      HttpResponse.json([createAdminJobRow({ id: 1, name: SOURCE_NAME, ownerName: '나' })]),
    );
    expect(await screen.findByText(LOAD_FAILED)).toBeInTheDocument();

    await view.user.click(retryButton());

    await screen.findByTestId('workspace-job-1');
    expect(calls()).toBe(2);
    expect(jobTable()).toHaveFocus();
  });

  it('권한이 없으면(403) 권한 안내만 보이고 「다시 시도」가 없다', async () => {
    await openWithResponses(status(403));

    expect(await screen.findByText(FORBIDDEN)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('다시 해도 같은 실패(400)에는 「다시 시도」가 없다', async () => {
    await openWithResponses(status(400));

    expect(await screen.findByText(LOAD_FAILED)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('「다시 시도」가 403 으로 끝나면 권한 안내로 바뀌고 초점은 표에 남는다', async () => {
    const { view } = await openWithResponses(status(500), status(403));
    await screen.findByText(LOAD_FAILED);

    await view.user.click(retryButton());

    expect(await screen.findByText(FORBIDDEN)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(jobTable()).toHaveFocus();
  });
});
