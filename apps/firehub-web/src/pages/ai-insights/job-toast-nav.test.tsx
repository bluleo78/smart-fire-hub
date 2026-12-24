/**
 * 스마트 작업 토스트 버튼의 화면 이동 시험(WD-1799) — 토스트는 띄운 화면을 떠난 뒤에도 눌리므로,
 * 지금 화면의 미저장 편집을 확인 없이 버리지 않는지 상세·목록 라우트를 함께 올려 본다.
 * 늦게 온 「복제」·「삭제」 응답의 이동(WD-1848)도 같은 라우트에서 본다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { cloneSuccessMessage } from '@/hooks/queries/useProactiveMessages';
import { resetGuardRegistryForTest } from '@/lib/unsaved-changes-guard-registry';
import { createGate } from '@/pages/admin/adminShared.test-helpers';
import { captureRequests, findGuardDialog, findToast } from '@/test/screenAssertions';

import { createJob } from '../../../e2e/factories/ai-insight.factory';
import {
  goBack,
  jobDetailHandlers,
  jobsList,
  moveTo,
  nameBox,
  NEW_JOB_PATH,
  newJobHandlers,
  PROACTIVE,
  renderAiInsight,
  stubBrowserApis,
} from './aiInsightsTest.test-helpers';
import ProactiveJobDetailPage from './ProactiveJobDetailPage';
import ProactiveJobListPage from './ProactiveJobListPage';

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
  ['결과 보기', STARTED_MESSAGE, () => HttpResponse.json({ id: 7 })],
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
async function openSource(handlers: RequestHandler[] = [], path = '/ai-insights/jobs/1') {
  const view = renderAiInsight(
    <Routes>
      <Route path="/ai-insights/jobs" element={<ProactiveJobListPage />} />
      <Route path={NEW_JOB_PATH} element={<ProactiveJobDetailPage />} />
      <Route path="/ai-insights/jobs/:id" element={<ProactiveJobDetailPage />} />
    </Routes>,
    {
      path,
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

  it.each(EXECUTE_CASES)('다른 작업을 편집하던 중 「%s」 버튼을 누르면 확인하고, 「이탈」하면 실행 이력으로 간다', async (button, message, respond) => {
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
    '이미 그 작업의 실행 이력 탭에서 「%s」 버튼을 누르면 이력이 늘지 않는다',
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
    '다른 작업을 편집하던 중 「%s」 버튼을 누르면 확인 창이 뜨고 취소하면 값이 남는다',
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
  ] as const)('목록에 머문 채 「%s」 버튼을 누르면 묻지 않고 그 탭으로 간다', async (button, url) => {
    const { view, message } = await openListWithToast(button);

    await pressToastButton(view, message, button);

    await waitFor(() => expect(view.location()).toBe(url));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

/** 응답을 release() 를 부를 때까지 붙잡아 두는 요청 핸들러 */
function holdRequest(method: string, path: string, respond: () => Response) {
  const gate = createGate();
  const request = captureRequests(method, path, async () => {
    await gate.promise;
    return respond();
  });
  return { ...request, release: gate.release };
}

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

    release();
    // 목록은 언마운트돼 토스트가 없으므로 복제 요청(mutation)이 끝나기를 기다린다
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));

    expect(view.location()).toBe('/ai-insights/jobs/2');
    expect(nameBox()).toHaveValue('고친 이름');
  });
});

/** 작업 1 의 삭제를 확정하고 응답(기본 204)은 release() 를 부를 때까지 붙잡아 둔다 */
async function confirmDeleteAndHold(status = 204, path?: string) {
  const { release, ...remove } = holdRequest('delete', '/proactive/jobs/1', () => new HttpResponse(null, { status }));
  const view = await openSource([remove.handler], path);
  await deleteAndWait(view, remove.calls);
  return { view, release };
}

/** 작업 1 의 「삭제」를 확정하고 요청이 나가 확인 창이 닫힐 때까지 기다린다 */
async function deleteAndWait(view: View, calls: unknown[]) {
  await view.user.click(screen.getByRole('button', { name: '삭제' }));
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
