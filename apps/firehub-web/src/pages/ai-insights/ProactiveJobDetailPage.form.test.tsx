/**
 * 스마트 작업 만들기·편집 폼(ProactiveJobDetailPage) 시험 — E2E job-create-disabled-hint·job-create-leave-failure·job-edit-conflict·
 * job-edit-hold-schema·job-edit-leave-failure·job-blank-name-prompt·job-cron-custom-input·job-form-aria·job-leave-nav-guard·
 * job-required-fields·job-system-metric-select·job-owner-eligibility·channel-recipient-editor 중 happy-dom 으로 판정되는 검증을 옮겼다(WD-1438).
 * 포커스 이동·뷰포트 기하·바깥 클릭 같은 검증은 E2E 에 판정 태그로 남아 있다.
 * 실제 API 모듈·MSW 를 쓰므로 요청 본문·횟수를 그대로 본다. 시험 환경의 시간대는 Asia/Seoul(vitest.config.ts) 이다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Link, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { releaseHeldReload, reloadThenDismiss } from '@/test/heldReload';
import { captureRequests, expectNoRequest, findGuardDialog, findToast, sleep } from '@/test/screenAssertions';

import {
  createJob,
  createJobExecution,
  createTemplate,
} from '../../../e2e/factories/ai-insight.factory';
import { createCronPreview } from '../../../e2e/factories/cron-preview.factory';
import { chooseOption, createGate, fill } from '../admin/adminShared.test-helpers';
import {
  createButton,
  generateFailsHandler,
  holdRequest,
  jobDetailHandlers,
  modeRadio,
  nameBox,
  newJobHandlers,
  PROACTIVE,
  promptBox,
  renderAiInsight,
  renderNewJob,
  stubBrowserApis,
} from './aiInsightsTest.test-helpers';
import ProactiveJobDetailPage from './ProactiveJobDetailPage';

const DETAIL_ROUTE = '/ai-insights/jobs/:id';
const NEW_PATH = '/ai-insights/jobs/new';

stubBrowserApis();

/** 새 작업 화면 — 만들기가 성공하면 상세(99·77)로 가므로 그 조회도 깔아 둔다 */
function renderNew(opts: { handlers?: RequestHandler[]; path?: string } = {}) {
  return renderNewJob(<ProactiveJobDetailPage />, {
    path: opts.path,
    handlers: [...(opts.handlers ?? []), ...jobDetailHandlers(99), ...jobDetailHandlers(77)],
  });
}

/** 작업 1(또는 지정한 작업) 상세 화면 */
function renderDetail(opts: { job?: ReturnType<typeof createJob>; path?: string; handlers?: RequestHandler[]; permissions?: string[] } = {}) {
  const { job = createJob({ id: 1 }), path = '/ai-insights/jobs/' + (opts.job?.id ?? 1), handlers = [], permissions } = opts;
  return renderAiInsight(<ProactiveJobDetailPage />, {
    path,
    route: DETAIL_ROUTE,
    permissions,
    handlers: [...handlers, ...newJobHandlers(), ...jobDetailHandlers(job.id, { job })],
  });
}

/** 만들기(POST)·수정(PUT) 요청 붙잡기 — E2E captureJobWrites 와 같은 응답이다 */
function jobWrites(jobId = 1) {
  const posts = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(createJob({ id: 99, name: '생성된 작업' })));
  const puts = captureRequests('put', '/proactive/jobs/' + jobId, () => HttpResponse.json({ updatedAt: '2026-11-06T10:00:00.000000' }));
  return { posts: posts.calls, puts: puts.calls, handlers: [posts.handler, puts.handler] };
}

const saveButton = () => screen.getByRole('button', { name: '저장' });

/** 편집 모드로 들어간다 — 작업 이름 칸을 돌려준다 */
async function enterEdit(user: ReturnType<typeof renderDetail>['user']) {
  await user.click(await screen.findByRole('button', { name: '편집' }));
  return screen.findByRole('textbox', { name: '작업 이름' });
}

/** 새 작업 폼이 그려질 때까지 기다린다 */
const newReady = () => screen.findByRole('heading', { name: '새 스마트 작업' });

/** 이름·프롬프트를 채운다(붙여넣기 — 한 번에 넣어 시간을 줄인다) */
async function fillNewRequired(user: ReturnType<typeof renderNew>['user'], name = '일일 리포트', prompt = '어제 결과를 요약하세요') {
  await fill(user, nameBox(), name);
  await fill(user, promptBox(), prompt);
}

// ───────────────────────────── 만들기가 꺼진 이유 안내 (WD-812) ─────────────────────────────
describe('스마트 작업 새 폼 — 「만들기」 비활성 안내 (WD-812)', () => {
  const NAME_HINT = '작업 이름을 입력하면 만들 수 있습니다.';
  const PROMPT_HINT = '분석 프롬프트를 입력하면 만들 수 있습니다.';
  const GOAL_HINT = '비즈니스 질문을 쓰고 「리포트 양식 자동 생성」을 누르면 만들 수 있습니다.';
  const NAME_REQUIRED = '작업 이름을 입력하세요';
  const ONE_SECTION = {
    sections: [{ key: 'summary', type: 'text', label: '핵심 요약', instruction: '요약하세요.', required: true }],
  };

  // 새 작업에는 실행 이력 탭이 없어 이 주소는 개요다 — 개요를 누른 초점까지 막으면 Radix 의 클릭 표시가 남아
  // 다음 Tab 진입이 탭 목록 상자에서 멈춘다 (WD-1779 리뷰 후속)
  it('실행 이력 탭 주소로 연 새 작업에서 개요 탭을 누른 뒤 Tab 으로 돌아와도 개요 탭에 초점이 온다', async () => {
    const { user } = renderNew({ path: NEW_PATH + '?tab=executions' });
    const overview = await screen.findByRole('tab', { name: '개요' });
    await user.click(overview);
    await user.tab({ shift: true });
    expect(screen.getByRole('tablist')).not.toContainElement(document.activeElement as HTMLElement);

    await user.tab();

    expect(overview).toHaveFocus();
  });

  it('새 작업: 열자마자 이름·프롬프트 아래 안내가 보이고 칸에 이어진다', async () => {
    renderNew();
    await newReady();

    expect(screen.getByText(NAME_HINT)).toBeInTheDocument();
    expect(nameBox()).toHaveAttribute('aria-describedby', expect.stringMatching(/job-name-hint/));
    expect(screen.getByText(PROMPT_HINT)).toBeInTheDocument();
    expect(promptBox()).toHaveAttribute('aria-describedby', expect.stringMatching(/job-prompt-hint/));
    expect(createButton()).toBeDisabled();
  });

  it('새 작업: 칸을 채우면 그 칸의 안내만 사라지고, 둘 다 채우면 만들기가 켜진다', async () => {
    const { user } = renderNew();
    await newReady();

    await fill(user, nameBox(), '일일 리포트');
    expect(screen.queryByText(NAME_HINT)).not.toBeInTheDocument();
    expect(screen.getByText(PROMPT_HINT)).toBeInTheDocument();

    await fill(user, promptBox(), '어제 결과를 요약하세요');
    expect(screen.queryByText(NAME_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(PROMPT_HINT)).not.toBeInTheDocument();
    expect(createButton()).toBeEnabled();
  });

  it('새 작업: 공백만 넣으면 안내 대신 오류 문구만 보인다', async () => {
    const { user } = renderNew();
    await newReady();

    await fill(user, nameBox(), '   ');
    expect(await screen.findByText(NAME_REQUIRED)).toBeInTheDocument();
    expect(screen.queryByText(NAME_HINT)).not.toBeInTheDocument();
  });

  it('새 작업 목표 모드: 프롬프트가 비면 질문 칸 아래 안내가 보이고 질문 칸에 이어진다', async () => {
    const { user } = renderNew();
    await newReady();

    await user.click(modeRadio('goal'));
    expect(await screen.findByText(GOAL_HINT)).toBeInTheDocument();
    expect(document.getElementById('business-question')).toHaveAttribute('aria-describedby', expect.stringMatching(/business-question-hint/));
    // 목표 모드에서는 이름만 써도 만들기가 켜지지 않으므로 이름 안내는 감춘다
    expect(screen.queryByText(NAME_HINT)).not.toBeInTheDocument();
  });

  it('새 작업 목표 모드: 「리포트 양식 자동 생성」 뒤에는 안내가 모두 사라지고 만들기가 켜진다', async () => {
    const { user } = renderNew({ handlers: [http.post(PROACTIVE + '/templates/generate', () => HttpResponse.json(ONE_SECTION))] });
    await newReady();

    await user.click(modeRadio('goal'));
    await user.type(await screen.findByLabelText('비즈니스 질문'), '지난주 대비 화재 건수 변화는?');
    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));

    expect(await screen.findByText('자동 생성된 리포트 양식 (1개 섹션)')).toBeInTheDocument();
    expect(screen.queryByText(GOAL_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(NAME_HINT)).not.toBeInTheDocument();
    expect(createButton()).toBeEnabled();
  });

  it('새 작업 목표 모드: 템플릿을 생성하는 동안에는 목표 안내도 이름 안내도 보이지 않는다', async () => {
    const gate = createGate();
    const { user } = renderNew({
      handlers: [
        http.post(PROACTIVE + '/templates/generate', async () => {
          await gate.promise;
          return HttpResponse.json(ONE_SECTION);
        }),
      ],
    });
    await newReady();

    await user.click(modeRadio('goal'));
    await user.type(await screen.findByLabelText('비즈니스 질문'), '지난주 대비 화재 건수 변화는?');
    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));

    // 생성 중 — 버튼이 「생성 중...」으로 꺼지고 목표 안내·이름 안내는 모두 감춰진다
    expect(await screen.findByRole('button', { name: '생성 중...' })).toBeDisabled();
    expect(screen.queryByText(GOAL_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(NAME_HINT)).not.toBeInTheDocument();

    gate.release();
    expect(await screen.findByText('자동 생성된 리포트 양식 (1개 섹션)')).toBeInTheDocument();
  });

  it('기존 작업 수정 화면에는 안내가 없다', async () => {
    const { user } = renderDetail();
    await enterEdit(user);
    expect(nameBox()).toHaveValue('매일 현황 리포트');

    expect(screen.queryByText(NAME_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(PROMPT_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(GOAL_HINT)).not.toBeInTheDocument();
  });
});

// ───────────────────────────── 공백만 입력한 이름·프롬프트 (WD-500) ─────────────────────────────
describe('스마트 작업 — 공백만 입력한 이름·프롬프트 (WD-500)', () => {
  const NAME_REQUIRED = '작업 이름을 입력하세요';
  const PROMPT_REQUIRED = '분석 프롬프트를 입력하세요';

  it('새 작업: 두 칸을 공백만으로 채우면 칸 아래 문구가 보이고 「생성」이 꺼지며 요청이 나가지 않는다', async () => {
    const writes = jobWrites();
    const { user } = renderNew({ handlers: writes.handlers });
    await newReady();

    // 새 작업은 수동 모드로 시작한다 — 이름·프롬프트 칸이 바로 보인다
    await fill(user, nameBox(), '   ');
    await fill(user, promptBox(), '   ');
    await user.tab();

    // 문구가 각 칸 바로 아래(같은 묶음 안)에 보인다
    expect(await within(nameBox().parentElement as HTMLElement).findByText(NAME_REQUIRED)).toBeInTheDocument();
    expect(await within(promptBox().parentElement as HTMLElement).findByText(PROMPT_REQUIRED)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    await expectNoRequest(writes.posts);

    // 정상 값을 넣으면 문구가 사라지고 「생성」이 다시 켜진다
    await fillNewRequired(user);
    await waitFor(() => expect(screen.queryByText(NAME_REQUIRED)).not.toBeInTheDocument());
    expect(screen.queryByText(PROMPT_REQUIRED)).not.toBeInTheDocument();
    expect(createButton()).toBeEnabled();
    // 정상 값으로 「생성」하면 그때 처음으로 요청이 한 번 나간다 — 공백만이던 동안은 나가지 않았다
    await user.click(createButton());
    await waitFor(() => expect(writes.posts).toHaveLength(1));
  });

  // WD-1114: 보이지 않는 문자(U+200B)만인 값도 공백만과 같이 막는다 — 서버가 거절하는 값을 폼이 통과시키던 문제
  it('새 작업: 폭 없는 문자(U+200B)만인 프롬프트는 칸 오류로 막고 요청이 나가지 않는다 (WD-1114)', async () => {
    const writes = jobWrites();
    const { user } = renderNew({ handlers: writes.handlers });
    await newReady();

    await fill(user, nameBox(), '일일 리포트');
    await fill(user, promptBox(), '​');
    await user.tab();
    expect(await within(promptBox().parentElement as HTMLElement).findByText(PROMPT_REQUIRED)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    await expectNoRequest(writes.posts);
  });

  it('새 작업: 탭·줄바꿈만 있는 프롬프트도 빈 값으로 막는다', async () => {
    const writes = jobWrites();
    const { user } = renderNew({ handlers: writes.handlers });
    await newReady();

    await fill(user, nameBox(), '일일 리포트');
    await fill(user, promptBox(), '\t\n \n');
    expect(await screen.findByText(PROMPT_REQUIRED)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    await expectNoRequest(writes.posts);
  });

  it('새 작업: 앞뒤 공백이 있는 값으로 생성하면 잘라 낸 이름·프롬프트가 전송된다', async () => {
    const writes = jobWrites();
    const { user } = renderNew({ handlers: writes.handlers });
    await newReady();

    await fillNewRequired(user, '  일일 리포트  ', '\n  어제 결과를 요약하세요  \n');
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());

    await waitFor(() => expect(writes.posts).toHaveLength(1));
    expect(writes.posts[0].body).toMatchObject({ name: '일일 리포트', prompt: '어제 결과를 요약하세요' });
  });

  it('목표 기반: 이름이 공백만이면 비었다고 보고 질문으로 자동 이름을 채워 바로 생성된다', async () => {
    const writes = jobWrites();
    // 목표 기반 생성은 섹션 구성을 리포트 양식으로 먼저 저장한다(WD-297)
    const tpl = captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 77 })));
    const { user } = renderNew({ handlers: [...writes.handlers, tpl.handler] });
    await newReady();

    await fill(user, nameBox(), '   ');
    await user.click(modeRadio('goal'));
    await user.type(await screen.findByLabelText('비즈니스 질문'), '지난주 대비 화재 건수 변화는?');
    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));

    // 공백만 이름은 자동 이름으로 바뀌고 문구 없이 「생성」이 켜진다(전에는 공백이 남아 자동 이름을 건너뛰었다)
    await waitFor(() => expect(nameBox()).toHaveValue('지난주 대비 화재 건수 변화는?'));
    expect(screen.queryByText(NAME_REQUIRED)).not.toBeInTheDocument();
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());

    await waitFor(() => expect(writes.posts).toHaveLength(1));
    expect(writes.posts[0].body).toMatchObject({ name: '지난주 대비 화재 건수 변화는?', templateId: 77 });
  });

  it('기존 작업 편집: 이름을 공백만으로 바꾸면 문구가 보이고 「저장」이 꺼지며 PUT 이 나가지 않는다', async () => {
    const writes = jobWrites(1);
    const { user } = renderDetail({ handlers: writes.handlers });

    await enterEdit(user);
    expect(nameBox()).toHaveValue('매일 현황 리포트');
    await fill(user, nameBox(), '   ');

    expect(await within(nameBox().parentElement as HTMLElement).findByText(NAME_REQUIRED)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    await expectNoRequest(writes.puts);

    // 이름을 되살리면 저장할 수 있고, 앞뒤 공백은 잘라 보낸다
    await fill(user, nameBox(), ' 고친 이름 ');
    await waitFor(() => expect(screen.queryByText(NAME_REQUIRED)).not.toBeInTheDocument());
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect(writes.puts[0].body).toMatchObject({ name: '고친 이름' });
  });
});

// ───────────────────────────── 필수 칸을 보조기술에 알린다 (WD-928) ─────────────────────────────
describe('스마트 작업 폼 — 필수 칸 알림 (WD-928)', () => {
  /** 필수 칸 공통 검증 — aria-required(native required 아님), 별표 없는 이름, 별표는 aria-hidden 로 숨은 보이는 라벨 */
  function expectRequiredField(id: string, name: string) {
    const field = document.getElementById(id) as HTMLElement;
    expect(field).toHaveAttribute('aria-required', 'true');
    expect(field).not.toHaveAttribute('required');
    expect(field).toHaveAccessibleName(name);
    const label = document.querySelector('label[for="' + id + '"]') as HTMLElement;
    expect(label.textContent).toMatch(new RegExp('^' + name + '\\s*\\*$'));
    expect(label.querySelector('[aria-hidden="true"]')).toHaveTextContent('*');
  }

  it('새 작업: 작업 이름·분석 프롬프트', async () => {
    renderNew();
    await newReady();
    expect(nameBox()).toHaveAttribute('aria-describedby', expect.stringMatching(/job-name-hint/));
    expect(promptBox()).toHaveAttribute('aria-describedby', expect.stringMatching(/job-prompt-hint/));
    expectRequiredField('job-name', '작업 이름');
    expectRequiredField('job-prompt', '분석 프롬프트');
  });

  it('새 작업 목표 기반: 작업 이름', async () => {
    const { user } = renderNew();
    await newReady();
    await user.click(screen.getByRole('radio', { name: '목표 기반' }));
    // 모드가 실제로 바뀐 뒤에 본다 — 안 바뀌어도 기본 화면의 칸으로 통과하지 않게
    expect(await screen.findByLabelText('비즈니스 질문')).toBeInTheDocument();
    expectRequiredField('job-name', '작업 이름');
  });

  it('새 작업 오류: 작업 이름', async () => {
    const { user } = renderNew();
    await newReady();
    await fill(user, nameBox(), '   ');
    expect(await screen.findByText('작업 이름을 입력하세요')).toBeInTheDocument();
    expectRequiredField('job-name', '작업 이름');
  });

  it('모드 전환: 분석 프롬프트', async () => {
    const { user } = renderNew();
    await newReady();
    await user.click(screen.getByRole('radio', { name: '목표 기반' }));
    // 칸이 사라졌다가 다시 그려지는 경우를 본다
    await waitFor(() => expect(document.getElementById('job-prompt')).toBeNull());
    await user.click(screen.getByRole('radio', { name: '직접 설정' }));
    await screen.findByLabelText('분석 프롬프트', { exact: false });
    expectRequiredField('job-prompt', '분석 프롬프트');
  });

  it('편집: 작업 이름·분석 프롬프트', async () => {
    const { user } = renderDetail();
    await enterEdit(user);
    expect(nameBox()).toHaveValue('매일 현황 리포트');
    expectRequiredField('job-name', '작업 이름');
    expectRequiredField('job-prompt', '분석 프롬프트');
  });
});


// ───────────────────────────── 이탈 뒤 늦게 온 만들기·저장 결과 (WD-1109 반려 3·WD-1153·WD-1156) ─────────────────────────────

/** 응답을 시험이 풀어 줄 때까지 붙잡는 쓰기 핸들러 — 요청이 닿은 것은 calls 로 알고, release 로 상태·본문을 정해 푼다 */
function holdWrite(method: 'post' | 'put', path: string) {
  const gate = createGate();
  let reply: { status: number; json: unknown } = { status: 200, json: {} };
  const cap = captureRequests(method, path, async () => {
    await gate.promise;
    return HttpResponse.json(reply.json as Record<string, unknown>, { status: reply.status });
  });
  return {
    handler: cap.handler,
    calls: cap.calls,
    release: (status: number, json: unknown) => {
      reply = { status, json };
      gate.release();
    },
  };
}

/**
 * 사이드바를 대신하는 일반 링크 + 앱의 두 작업 라우트(새 작업·상세)를 한 라우터에 올린다.
 * 이탈 가드는 document 클릭 캡처라 링크가 어디 있든 같다 — 실제 앱 셸 사이드바 배선은 E2E job-detail.spec.ts 「이슈 #640」(@flow)이 지킨다.
 */
function renderLeave(opts: { path: string; handlers: RequestHandler[] }) {
  return renderAiInsight(
    <>
      <nav>
        <Link to="/">홈</Link>
        <Link to="/ai-insights/jobs">작업 목록</Link>
        <Link to="/ai-insights/jobs/1">상세 1</Link>
        <Link to={NEW_PATH}>새 작업</Link>
      </nav>
      <Routes>
        <Route path="/" element={<p>홈 화면</p>} />
        <Route path="/ai-insights/jobs" element={<p>작업 목록 화면</p>} />
        <Route path={NEW_PATH} element={<ProactiveJobDetailPage />} />
        <Route path={DETAIL_ROUTE} element={<ProactiveJobDetailPage />} />
      </Routes>
    </>,
    {
      path: opts.path,
      handlers: [
        ...opts.handlers,
        generateFailsHandler('AI 실패'),
        ...newJobHandlers(),
        ...jobDetailHandlers(1),
        ...jobDetailHandlers(77),
      ],
    },
  );
}

/** 링크를 눌러 이탈 확인창에서 「이탈」을 고르고, 작업 폼이 실제로 사라질 때까지 기다린다 */
async function leaveVia(view: ReturnType<typeof renderLeave>, linkName: string, expectedPath: string) {
  await view.user.click(screen.getByRole('link', { name: linkName }));
  await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
  await waitFor(() => expect(view.location()).toBe(expectedPath));
  // 주소만 바뀐 것이 아니라 화면이 실제로 언마운트된 뒤여야 「이탈 뒤에 도착한 응답」이 된다
  await waitFor(() => expect(screen.queryByRole('textbox', { name: '작업 이름' })).not.toBeInTheDocument());
}

describe('스마트 작업 새 폼 — 이탈 뒤 만들기 실패의 서버 사유 (WD-1109 반려 3)', () => {
  const SERVER_MSG = '이미 사용 중인 작업 이름입니다.';
  const FALLBACK_MSG = '작업 생성에 실패했습니다.';

  it('화면이 언마운트된 뒤 도착한 실패도 토스트에 서버 문구를 남긴다', async () => {
    const hold = holdWrite('post', '/proactive/jobs');
    const view = renderLeave({ path: NEW_PATH, handlers: [hold.handler] });
    await newReady();
    await fillNewRequired(view.user, '겹치는 작업');
    await view.user.click(createButton());
    // 요청이 서버에 도착한 것을 확인한 뒤에 이동한다 — 응답이 이동 전에 새지 않게 하려는 것이다
    await waitFor(() => expect(hold.calls).toHaveLength(1));
    expect(hold.calls[0].body).toMatchObject({ name: '겹치는 작업' });

    await leaveVia(view, '홈', '/');
    hold.release(400, { message: SERVER_MSG });

    // 서버가 말한 사유가 토스트로 남는다 (반려 3 이전: 화면이 언마운트돼 onError 가 통째로 사라졌다)
    await findToast(SERVER_MSG);
    expect(document.body.textContent).not.toContain(FALLBACK_MSG);
    // 다른 화면(홈)에 머문다 — 실패 응답이 사용자를 새 작업으로 끌고 가지 않는다
    expect(view.location()).toBe('/');
  });
});

describe('스마트 작업 새 폼 — 떠난 뒤 도착한 이름 중복 실패 (WD-1153)', () => {
  const SERVER_DUP_MSG = '이미 있는 스마트 작업 이름입니다. 다른 이름을 입력하세요.';
  const DUP_TOAST = '「주간 보고」 작업을 만들지 못했습니다 — 같은 이름의 작업이 이미 있습니다.';
  // 떠난 뒤 돌아간 곳이 같은 경로의 새 작업 화면이든 다른 작업 화면이든 같은 문구로 알린다
  const returnTargets = [
    { label: '새 작업으로 돌아온', link: '새 작업', path: NEW_PATH, ready: () => newReady() },
    { label: '다른 작업 화면에서', link: '상세 1', path: '/ai-insights/jobs/1', ready: () => screen.findByRole('button', { name: '편집' }) },
  ];
  for (const target of returnTargets) {
    it('떠난 뒤 ' + target.label + ' 도착한 이름 중복 실패를 서버 문구가 아니라 작업 이름 넣은 토스트로 알린다 (WD-1153)', async () => {
      const hold = holdWrite('post', '/proactive/jobs');
      const view = renderLeave({ path: NEW_PATH, handlers: [hold.handler] });
      await newReady();
      await fillNewRequired(view.user, '주간 보고');
      await view.user.click(createButton());
      await waitFor(() => expect(hold.calls).toHaveLength(1));
      await leaveVia(view, '홈', '/');

      await view.user.click(screen.getByRole('link', { name: target.link }));
      await target.ready();
      expect(view.location()).toBe(target.path);

      hold.release(409, { status: 409, code: 'DUPLICATE_NAME', message: SERVER_DUP_MSG });

      await findToast(DUP_TOAST);
      expect(document.getElementById('job-name-error')).toBeNull();
      expect(screen.queryByText(SERVER_DUP_MSG)).not.toBeInTheDocument();
    });
  }
});

describe('스마트 작업 새 폼 — 만들기 성공 알림 (WD-1153)', () => {
  it('떠난 뒤 늦게 온 만들기 성공을 작업 이름 넣은 토스트로 알리고 경로는 그대로 둔다 (WD-1153)', async () => {
    const hold = holdWrite('post', '/proactive/jobs');
    const view = renderLeave({ path: NEW_PATH, handlers: [hold.handler] });
    await newReady();
    await fillNewRequired(view.user, '주간 보고');
    await view.user.click(createButton());
    await waitFor(() => expect(hold.calls).toHaveLength(1));
    await leaveVia(view, '홈', '/');

    hold.release(201, createJob({ id: 77, name: '주간 보고' }));

    // 떠난 뒤에도 성공이 이름과 함께 남는다 (수정 전: 화면이 없어 mutate 의 onSuccess 가 실행되지 않아 토스트가 없었다)
    await findToast('「주간 보고」 작업이 생성되었습니다.');
    // 이름 없는 보편 문구는 함께 뜨지 않는다 — 토스트는 한 번만 난다
    expect(screen.queryByText('작업이 생성되었습니다.')).not.toBeInTheDocument();
    // 떠난 곳(홈)에 그대로 머문다 — 새 작업 상세로 끌고 가지 않는다
    expect(view.location()).toBe('/');
  });

  it('머문 채 성공하면 「작업이 생성되었습니다.」 한 번만 뜨고 상세로 간다 (WD-1153)', async () => {
    const hold = holdWrite('post', '/proactive/jobs');
    const view = renderLeave({ path: NEW_PATH, handlers: [hold.handler] });
    await newReady();
    await fillNewRequired(view.user, '주간 보고');
    await view.user.click(createButton());
    await waitFor(() => expect(hold.calls).toHaveLength(1));

    hold.release(201, createJob({ id: 77, name: '주간 보고' }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/77'));
    // findByText 는 둘 이상이면 던진다 — 토스트가 정확히 하나다
    expect(await screen.findByText('작업이 생성되었습니다.')).toBeInTheDocument();
  });
});

describe('스마트 작업 편집 — 저장 중 이탈한 뒤 늦게 온 알림 (WD-1156)', () => {
  const SERVER_MSG = '서버 오류';
  const FALLBACK_MSG = '작업 저장에 실패했습니다.';
  const CONFLICT_MSG = '이 작업은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.';
  const EDITED_NAME = '고친 이름';
  const EDITED_PROMPT = '고친 프롬프트입니다';

  /** 작업 상세에서 이름·프롬프트를 고쳐 저장을 누르고 PUT 요청이 서버에 닿을 때까지 기다린다 */
  async function editAndSave() {
    const hold = holdWrite('put', '/proactive/jobs/1');
    const view = renderLeave({ path: '/ai-insights/jobs/1', handlers: [hold.handler] });
    await enterEdit(view.user);
    await fill(view.user, nameBox(), EDITED_NAME);
    await fill(view.user, promptBox(), EDITED_PROMPT);
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
    await view.user.click(saveButton());
    await waitFor(() => expect(hold.calls).toHaveLength(1));
    return { hold, view };
  }

  /** 홈으로 이탈을 확정한 뒤 작업 목록으로 한 번 더 옮긴다 — 목록 화면이 그려져야 이탈이 확정된 것이다 */
  async function leaveToJobList(view: ReturnType<typeof renderLeave>) {
    await leaveVia(view, '홈', '/');
    await view.user.click(screen.getByRole('link', { name: '작업 목록' }));
    expect(await screen.findByText('작업 목록 화면')).toBeInTheDocument();
  }

  it('편집 저장 중 이탈한 뒤 늦게 온 500 실패가 토스트로 남는다', async () => {
    const { hold, view } = await editAndSave();
    await leaveToJobList(view);

    hold.release(500, { message: SERVER_MSG });

    // 이탈 뒤에도 서버가 말한 사유가 토스트로 남는다 (수정 전: 언마운트라 콜백 onError 가 불리지 않아 어떤 토스트도 없었다)
    await findToast(SERVER_MSG);
    // 서버 사유가 있으면 보편 문구는 함께 뜨지 않는다 — 실패 알림은 하나다
    expect(document.body.textContent).not.toContain(FALLBACK_MSG);
    expect(view.location()).toBe('/ai-insights/jobs');
  });

  it('편집 저장 중 이탈한 뒤 늦게 온 409 충돌이 충돌 창 대신 토스트로 남는다', async () => {
    const { hold, view } = await editAndSave();
    await leaveToJobList(view);

    hold.release(409, { status: 409, code: 'EDIT_CONFLICT', message: CONFLICT_MSG });

    // 이탈했으므로 실패 토스트부터 남는다 — 긍정 단언이 먼저라 응답 처리 전에 공허하게 통과하지 않는다
    await findToast(CONFLICT_MSG);
    expect(screen.queryByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' })).not.toBeInTheDocument();
    expect(view.location()).toBe('/ai-insights/jobs');
  });

  it('편집 저장 요청 payload 가 화면 값을 그대로 보내고, 이탈 뒤 늦게 온 성공도 토스트로 남으며 돌아오면 읽기 모드다', async () => {
    const { hold, view } = await editAndSave();

    // 붙잡힌 요청의 본문 — 화면에 친 값을 그대로 보낸다
    expect(hold.calls[0].body).toMatchObject({ name: EDITED_NAME, prompt: EDITED_PROMPT });
    await leaveVia(view, '홈', '/');

    // 이탈한 사이에 도착한 200 성공 — 이슈가 명명한 「늦게 온 성공 알림」이 되는 경로
    hold.release(200, { updatedAt: '2026-11-26T00:00:00.000000' });
    await findToast('작업이 저장되었습니다.');

    // 같은 작업 상세로 돌아왔을 때도 읽기 모드다 — 늦게 온 성공이 편집 폼을 되살리지 않는다
    await view.user.click(screen.getByRole('link', { name: '상세 1' }));
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(view.location()).toBe('/ai-insights/jobs/1');
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(읽기 모드)에만 있는 「편집」 버튼을 위에서 먼저 기다렸으므로 부재를 바로 본다 (WD-1663)
    expect(screen.queryByRole('textbox', { name: '작업 이름' })).not.toBeInTheDocument();
  });
});

// ───────────────────────────── 저장 중 탭 전환은 떠남이 아니다 (WD-1109 반려 1) ─────────────────────────────
describe('스마트 작업 상세 — 저장 중 탭 전환은 떠남이 아니다 (WD-1109 반려 1)', () => {
  it('지연된 저장 응답이 실행 이력 탭 이동 중에도 편집을 풀어 읽기 모드로 돌아간다', async () => {
    const hold = holdWrite('put', '/proactive/jobs/1');
    const { user, location } = renderDetail({ job: createJob({ id: 1, name: '이동 가드 작업' }), handlers: [hold.handler] });
    expect(await screen.findByRole('heading', { name: '이동 가드 작업' })).toBeInTheDocument();

    // 편집 진입 → 프롬프트를 바꿔 미저장 상태를 만든다
    await user.click(screen.getByRole('button', { name: '편집' }));
    await fill(user, await waitFor(() => promptBox().ownerDocument.getElementById('job-prompt') as HTMLElement), '지연 응답 사이에 탭을 옮긴 프롬프트');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
    await user.click(saveButton());
    await waitFor(() => expect(hold.calls).toHaveLength(1));

    // 지연 중 실행 이력 탭 클릭 — pathname 은 그대로고 ?tab 만 바뀌는 이동
    await user.click(screen.getByRole('tab', { name: '실행 이력' }));
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/1?tab=executions'));

    // 탭 이동이 확인된 뒤에 응답을 풀어, 「응답이 이동보다 먼저」인 경우를 만들지 않는다
    hold.release(200, { updatedAt: '2026-11-25T00:00:01.000000' });
    await findToast('작업이 저장되었습니다.');

    // 개요 탭으로 돌아와 읽기 모드로 돌아왔는지 단언한다 — 탭 전환을 떠남으로 세면(반려 1 이전) 편집 칸·미저장 표시가 남는다
    await user.click(screen.getByRole('tab', { name: '개요' }));
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '취소' })).not.toBeInTheDocument();
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '이동 가드 작업' })).toBeInTheDocument();
  });
});

// ───────────────────────────── 동시 편집 충돌 (WD-364) ─────────────────────────────
/** 서버 버전 — 마이크로초까지 있는 문자열을 그대로 되돌려 보내는지 확인하려고 소수점 6자리를 쓴다 */
const V1 = '2026-10-30T10:00:00.123456';

/**
 * 버전을 가진 가짜 작업 서버. PUT 의 기준 버전이 다르면 409 EDIT_CONFLICT, 같거나 없으면 반영하고 새 버전만 돌려준다.
 * running: 최근 실행을 실행 중으로 둔다(편집 중 재조회가 오는 경로).
 */
function versionedJob(opts?: { running?: boolean }) {
  let version = V1;
  let seq = 1;
  let name = '버전 작업';
  let prompt = '원래 프롬프트';
  let removed = false;
  const puts: Record<string, unknown>[] = [];
  const detail = () =>
    createJob({
      id: 1,
      name,
      prompt,
      updatedAt: version,
      ...(opts?.running ? { lastExecution: createJobExecution({ status: 'RUNNING' }) } : {}),
    });
  const handlers: RequestHandler[] = [
    http.get(PROACTIVE + '/jobs/1', () =>
      removed ? HttpResponse.json({ status: 404, message: '작업을 찾을 수 없습니다.' }, { status: 404 }) : HttpResponse.json(detail()),
    ),
    http.put(PROACTIVE + '/jobs/1', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      puts.push(body);
      if ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== version) {
        return HttpResponse.json(
          { status: 409, code: 'EDIT_CONFLICT', message: '이 작업은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.' },
          { status: 409 },
        );
      }
      name = (body.name as string | undefined) ?? name;
      seq += 1;
      version = '2026-10-30T10:00:0' + seq + '.111111';
      return HttpResponse.json({ updatedAt: version });
    }),
  ];
  return {
    handlers,
    puts,
    /** 다른 탭(다른 사람)이 먼저 저장했다 — 서버 내용(이름)과 버전이 바뀐다 */
    otherTabSaves: (nextName: string, nextPrompt = prompt) => {
      name = nextName;
      prompt = nextPrompt;
      seq += 1;
      version = '2026-10-30T10:00:0' + seq + '.654321';
    },
    version: () => version,
    name: () => name,
    /** 다른 곳에서 작업이 지워졌다 — 이후 상세 조회는 404 */
    remove: () => {
      removed = true;
    },
  };
}

const conflictDialog = () => screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
const queryConflictDialog = () => screen.queryByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

describe('스마트 작업 편집 — 동시 편집 충돌 (WD-364)', () => {
  it('저장 요청이 상세의 updatedAt 을 그대로 싣고, 응답의 새 버전으로 이어 저장해도 충돌하지 않는다', async () => {
    const server = versionedJob();
    const { user } = renderDetail({ job: createJob({ id: 1, name: '버전 작업' }), handlers: server.handlers });
    expect(await screen.findByRole('heading', { name: '버전 작업' })).toBeInTheDocument();

    await fill(user, await enterEdit(user), '이름 A');
    await user.click(saveButton());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    // 서버가 준 문자열 그대로(마이크로초 포함) — Date 로 바꾸면 잘려서 매번 충돌한다
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    await findToast('작업이 저장되었습니다.');
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();

    // 바로 다시 고쳐 저장 — 기준은 저장 응답의 새 버전이어야 한다(자기 저장과 충돌하지 않는다)
    const afterFirst = server.version();
    await fill(user, await enterEdit(user), '이름 B');
    await user.click(saveButton());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(queryConflictDialog()).not.toBeInTheDocument();
    expect(server.name()).toBe('이름 B');
  });

  it('다른 탭이 먼저 저장했으면 충돌 창이 뜨고, 「내 변경으로 덮어쓰기」는 같은 내용을 기준 버전 없이 다시 보낸다', async () => {
    const server = versionedJob();
    const { user } = renderDetail({ job: createJob({ id: 1, name: '버전 작업' }), handlers: server.handlers });
    expect(await screen.findByRole('heading', { name: '버전 작업' })).toBeInTheDocument();

    await fill(user, await enterEdit(user), '내 이름');
    server.otherTabSaves('다른 탭 이름');
    await user.click(saveButton());

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('이 작업은 편집을 시작한 뒤 다른 사용자 또는 다른 탭에서 변경되었습니다');
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    expect(server.name()).toBe('다른 탭 이름');
    expect(document.getElementById('job-name')).toHaveValue('내 이름');

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect('expectedUpdatedAt' in server.puts[1]).toBe(false);
    // 첫 저장은 주기를 안 바꿨으니 주기를 보내지 않는다(WD-995)
    expect(server.puts[0]).not.toHaveProperty('cronExpression');
    // 덮어쓰기는 화면에 보이는 주기를 늘 보낸다 — 낡은 캐시와 비교해 빼면 다른 탭이 바꾼 주기가 남거나 400 이 난다(WD-995 리뷰)
    expect(server.puts[1]).toEqual({ ...server.puts[0], expectedUpdatedAt: undefined, cronExpression: '0 9 * * *' });
    await waitFor(() => expect(queryConflictDialog()).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(server.name()).toBe('내 이름');
  });

  it('저장을 기다리는 사이 친 틀린 외부 이메일이 있으면 「내 변경으로 덮어쓰기」도 보내지 않고 이유를 알린다 (WD-1934)', async () => {
    const gate = createGate();
    const put = captureRequests('put', '/proactive/jobs/1', async () => {
      await gate.promise;
      return HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }, { status: 409 });
    });
    const config = { channels: [{ type: 'EMAIL', recipientUserIds: [], recipientEmails: [] }] };
    const { user } = renderDetail({ job: createJob({ id: 1, config }), handlers: [put.handler] });

    await enterEdit(user);
    await user.click(saveButton());
    await waitFor(() => expect(put.calls).toHaveLength(1));
    // 대기 중 칸은 잠겨 손으로는 칠 수 없다(WD-1936) — 덮어쓰기 길의 방어만 보려고 값을 직접 넣는다
    const emailInput = screen.getByPlaceholderText('이메일 입력 후 Enter');
    fireEvent.change(emailInput, { target: { value: 'boss@example' } });
    fireEvent.blur(emailInput);
    gate.release();
    await user.click(within(await conflictDialog()).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await findToast('개요 탭의 외부 이메일 칸에 남은 주소를 고치거나 지운 뒤 저장하세요.');
    expect(put.calls).toHaveLength(1); // 덮어쓰기 요청은 나가지 않았다
  });

  it('편집 중 재조회로 다른 곳의 저장을 받아도 기준 버전이 멈춰 있다가 저장은 409 충돌 창으로 간다 (WD-1042 반려)', async () => {
    // 값 시드(폼 내용)는 멈추는데 기준 버전만 서버를 따라가면, 재조회로 받은 뒤 내 저장이 409 없이 남의 변경을 덮어쓴다(WD-364 무력화).
    // 실행 중 작업의 5초 폴링 대신 같은 재조회를 쿼리 무효화로 일으킨다(응답이 바뀐 상세를 새로 받는 경로는 같다).
    const server = versionedJob({ running: true });
    const { user, queryClient } = renderDetail({ job: createJob({ id: 1, name: '버전 작업' }), handlers: server.handlers });
    expect(await screen.findByRole('heading', { name: '버전 작업' })).toBeInTheDocument();

    await fill(user, await enterEdit(user), '내 이름');
    // 다른 탭(다른 사람)이 먼저 저장한다 — 서버 내용과 버전이 함께 바뀐다
    server.otherTabSaves('다른 탭 이름');
    await act(() => queryClient.invalidateQueries());

    // 재조회가 실제로 왔는지 화면 제목(h1 = 조회 job)으로 먼저 확정한다 — 없으면 기준이 따라가지 않아도 통과하는 시험이 된다
    expect(await screen.findByRole('heading', { level: 1, name: '다른 탭 이름' })).toBeInTheDocument();

    await user.click(saveButton());

    // 기준이 멈춰 있어(재조회 전 버전) 서버는 409 — 기준이 재조회를 따라가면 200 이라 남의 변경이 덮어써진다
    await conflictDialog();
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    expect(server.name()).toBe('다른 탭 이름');
    // 내 편집 내용은 그대로 남아 충돌 창에서 고를 수 있다(창이 열려 있어 뒤 화면은 접근성 트리에서 빠지므로 id 로 찾는다)
    expect(document.getElementById('job-name')).toHaveValue('내 이름');
  });

  it('「다시 불러오기」는 내 변경을 버리고 최신 내용으로 바꾸며(편집 모드 유지), 이어 저장하면 최신 버전을 기준으로 보낸다', async () => {
    const server = versionedJob();
    const { user } = renderDetail({ job: createJob({ id: 1, name: '버전 작업' }), handlers: server.handlers });
    expect(await screen.findByRole('heading', { name: '버전 작업' })).toBeInTheDocument();

    await fill(user, await enterEdit(user), '내 이름');
    server.otherTabSaves('다른 탭 이름');
    await user.click(saveButton());
    const dialog = await conflictDialog();

    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(queryConflictDialog()).not.toBeInTheDocument());
    expect(saveButton()).toBeInTheDocument();
    await waitFor(() => expect(nameBox()).toHaveValue('다른 탭 이름'));

    const latest = server.version();
    await fill(user, nameBox(), '불러온 뒤 이름');
    await user.click(saveButton());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(latest);
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(server.name()).toBe('불러온 뒤 이름');
  });

  it('「다시 불러오기」 조회 중 창을 닫으면 늦은 응답이 입력·새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    const server = versionedJob();
    const { user } = renderDetail({ job: createJob({ id: 1, name: '버전 작업' }), handlers: server.handlers });
    expect(await screen.findByRole('heading', { name: '버전 작업' })).toBeInTheDocument();

    await fill(user, await enterEdit(user), '내 이름');
    server.otherTabSaves('다른 탭 이름', '다른 탭 프롬프트');
    await user.click(saveButton());
    const dialog = await conflictDialog();

    const held = await reloadThenDismiss(user, dialog, PROACTIVE + '/jobs/1');

    await fill(user, nameBox(), '닫은 뒤 이름');
    await user.click(saveButton());
    await conflictDialog();
    await releaseHeldReload(held.release);

    expect(queryConflictDialog()).toBeInTheDocument();
    expect(document.getElementById('job-name')).toHaveValue('닫은 뒤 이름');
    // 고치지 않은 칸도 옛 값 그대로다
    expect(screen.getByDisplayValue('원래 프롬프트')).toBeInTheDocument();
  });

  it('「다시 불러오기」가 404 면 지금처럼 작업을 찾을 수 없다는 화면이 된다 (WD-1740)', async () => {
    const server = versionedJob();
    const { user } = renderDetail({ job: createJob({ id: 1, name: '버전 작업' }), handlers: server.handlers });
    expect(await screen.findByRole('heading', { name: '버전 작업' })).toBeInTheDocument();

    await fill(user, await enterEdit(user), '내 이름');
    server.otherTabSaves('다른 탭 이름');
    await user.click(saveButton());
    const dialog = await conflictDialog();

    server.remove();
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    expect(await screen.findByRole('heading', { name: '작업을 찾을 수 없습니다' })).toBeInTheDocument();
    expect(queryConflictDialog()).not.toBeInTheDocument();
  });

  it('코드 없는 409 는 충돌 창이 아니라 서버 문구 토스트로 안내한다', async () => {
    const server = versionedJob();
    const { user } = renderDetail({
      job: createJob({ id: 1, name: '버전 작업' }),
      handlers: [
        http.put(PROACTIVE + '/jobs/1', () => HttpResponse.json({ status: 409, message: '같은 이름의 작업이 이미 있습니다.' }, { status: 409 })),
        ...server.handlers,
      ],
    });
    expect(await screen.findByRole('heading', { name: '버전 작업' })).toBeInTheDocument();

    await fill(user, await enterEdit(user), '내 이름');
    await user.click(saveButton());
    await findToast('같은 이름의 작업이 이미 있습니다.');
    expect(queryConflictDialog()).not.toBeInTheDocument();
  });
});

// ───────────────────────────── 재조회한 주기로 저장이 막히지 않는다 (WD-1109) ─────────────────────────────
describe('스마트 작업 편집 — 재조회한 주기로 저장을 막지 않는다 (WD-1109)', () => {
  /**
   * 첫 GET 은 그대로, 둘째 GET 부터는 gate 가 풀린 뒤에 주는 가짜 상세 — 프롬프트를 고친 뒤(dirty)에야 재조회 응답이 도착해
   * 시드·기준이 재조회 전 값으로 확정되게 한다(WD-1153). 재조회는 쿼리 무효화로 일으킨다(5초 폴링과 같은 경로).
   */
  function polledJob(make: (nth: number) => ReturnType<typeof createJob>) {
    const gate = createGate();
    const state = { arrived: 0, responded: 0 };
    const handler = http.get(PROACTIVE + '/jobs/7', async () => {
      const nth = ++state.arrived;
      if (nth > 1) await gate.promise;
      const res = HttpResponse.json(make(nth));
      state.responded += 1;
      return res;
    });
    return { handler, gate, state };
  }

  it('실행 중 작업을 편집하다 재조회로 주기가 바뀌어도 저장 버튼이 켜져 있다', async () => {
    const polled = polledJob((nth) =>
      createJob({ id: 7, triggerType: 'BOTH', cronExpression: nth === 1 ? null : '0 9 * * *', lastExecution: createJobExecution({ status: 'RUNNING' }) }),
    );
    const { user, queryClient } = renderDetail({
      job: createJob({ id: 7 }),
      handlers: [polled.handler],
    });
    expect(await screen.findByRole('heading', { level: 1, name: '매일 현황 리포트' })).toBeInTheDocument();

    // 상세 → 편집 → 프롬프트 수정(dirty) — 이 시점의 조회 결과(주기 없음)가 폼 시드와 기준(baseJob)으로 멈춘다
    await user.click(screen.getByRole('button', { name: '편집' }));
    await fill(user, await screen.findByLabelText('분석 프롬프트', { exact: false }), '재조회 뒤에도 저장되는 프롬프트');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
    polled.gate.release();
    await act(() => queryClient.invalidateQueries());

    // 재조회 응답이 실제로 돌아왔는지를 응답 횟수로 확정한다
    await waitFor(() => expect(polled.state.responded).toBeGreaterThanOrEqual(2));

    // 재조회 뒤에도 계속 고치면(입력할 때마다 그 칸이 다시 검증된다) 최신 기준으로 판정이 돌아간다 — 이 검증이 있어야 재조회가 스키마 기준에 반영되는지 본다
    await fill(user, promptBox(), '재조회 뒤에도 저장되는 프롬프트 (두 번째 수정)');

    // 재조회로 주기가 바뀐 뒤에도 저장이 막히지 않는다(수정 전: 검증 기준이 최신 job 이라 「실행 주기를 설정하세요」로 저장 버튼이 꺼졌다)
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(screen.queryByText('실행 주기를 설정하세요')).not.toBeInTheDocument();
  });

  it('재조회로 트리거가 바뀌어도 주기 없는 안내가 제멋대로 뜨지 않는다 (WD-1109 반려 2)', async () => {
    // 안내(cronRequiredHint)·판정(triggerUnchanged)의 기준도 resolverSchema 와 같은 baseJob 이어야 한다 —
    // 최신 조회 값을 쓰면 다른 곳이 트리거를 바꾼 순간 안내만 먼저 뒤집혀 「저장은 켜져 있는데 실행 주기를 설정하세요」가 동시에 보였다.
    const polled = polledJob((nth) =>
      createJob({ id: 7, triggerType: nth === 1 ? 'SCHEDULE' : 'BOTH', cronExpression: null, lastExecution: createJobExecution({ status: 'RUNNING' }) }),
    );
    const { user, queryClient } = renderDetail({ job: createJob({ id: 7 }), handlers: [polled.handler] });
    expect(await screen.findByRole('heading', { level: 1, name: '매일 현황 리포트' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '편집' }));

    // 트리거는 저장된 그대로(스케줄) 두고 프롬프트만 고친다 — 주기 없는 스케줄 수정은 WD-995 규칙으로 저장 가능하다
    await fill(user, await screen.findByLabelText('분석 프롬프트', { exact: false }), '재조회 뒤에도 안내가 뒤집히지 않는 프롬프트');
    // 미저장 표시가 뜬 뒤에야 재조회를 풀어, 시드·기준이 이 시점의 값(스케줄·주기 없음)에 멈추게 한다
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
    polled.gate.release();
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(polled.state.responded).toBeGreaterThanOrEqual(2));

    // 안내 자리(주기 선택 칸)가 실제로 그려질 수 있는 상태인지 먼저 확인한다 — 이상 탐지면 주기 칸 자체가 사라져 아무것도 안 보고 통과할 수 있다
    expect(document.getElementById('job-cron-preset')).toBeInTheDocument();
    // 최신 job 은 'BOTH' 로 바뀌었지만 기준(baseJob)은 여전히 'SCHEDULE' — 안내는 뜨지 않고 저장은 켜져 있다
    expect(screen.queryByText('실행 주기를 설정하세요')).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });
});


// ───────────────────────────── 실행 주기 「직접 입력」 칸 (WD-962·WD-995·WD-963) ─────────────────────────────
type JobOverrides = Partial<ReturnType<typeof createJob>>;

const cronInput = () => screen.getByPlaceholderText('0 9 * * *');
const presetSelect = () => document.getElementById('job-cron-preset') as HTMLElement;
/** 실행 주기 칸 묶음 — 프리셋 선택 칸과 직접 입력 칸·오류 문구가 함께 든 div. 직접 입력 칸이 닫혀도 남는다. */
const cronGroup = () => presetSelect().parentElement as HTMLElement;
const TOO_FREQUENT = /실행 주기는 1분보다 짧게 할 수 없습니다/;
const UNSET = '실행 주기를 설정하세요';
/** 「직접 입력」 칸이 빈 동안 보이는 회색 안내(WD-962 리뷰 후속) — 새 작업·편집 */
const EMPTY_CREATE = 'Cron 표현식이 비어 있어 만들 수 없습니다.';
const EMPTY_SAVE = 'Cron 표현식이 비어 있어 저장할 수 없습니다.';

type View = ReturnType<typeof renderNew>;

/** 실행 주기에서 「직접 입력」을 고른다 */
const chooseCustom = (user: View['user']) => chooseOption(user, presetSelect(), '직접 입력');
/** 실행 주기에서 프리셋을 고른다 */
const choosePreset = (user: View['user'], label: string) => chooseOption(user, presetSelect(), label);
/** 트리거 유형을 고른다 */
const chooseTrigger = (user: View['user'], label: string) => chooseOption(user, document.getElementById('job-trigger-type') as HTMLElement, label);

/** 기존 작업 상세를 지정한 cron 으로 띄운다 */
async function openJob(cronExpression: string | null, overrides: JobOverrides = {}, handlers: RequestHandler[] = []) {
  const view = renderDetail({ job: createJob({ id: 1, cronExpression: cronExpression as string, ...overrides }), handlers });
  await screen.findByRole('heading', { name: '매일 현황 리포트' });
  return view;
}

/** 이름·프롬프트를 채운 새 작업 폼 — 만들기를 막을 수 있는 건 cron 뿐이게 한다. */
async function openFilledNewJob(name = '주기 시험') {
  const writes = jobWrites();
  const preview = captureRequests('get', '/proactive/jobs/cron-preview', () => HttpResponse.json(createCronPreview()));
  const view = renderNew({ handlers: [...writes.handlers, preview.handler] });
  await newReady();
  await fillNewRequired(view.user, name);
  return { ...view, writes, preview };
}

describe('스마트 작업 — 「직접 입력」 칸 유지 (WD-962)', () => {
  it('새 작업: 치는 중 프리셋과 같아져도 칸이 남아 0 9 * * 1,3 으로 만들어진다', async () => {
    const { user, writes, preview } = await openFilledNewJob();
    await chooseCustom(user);
    const input = cronInput();

    await user.type(input, '0 9 * * 1');
    // 여기서 값이 프리셋(매주 월요일 오전 9시)과 같아진다 — 그래도 같은 칸이 남아 있어야 한다(초점이 남는지는 E2E @input 이 본다)
    expect(cronInput()).toBe(input);
    expect(presetSelect()).toHaveTextContent('직접 입력');
    await user.type(input, ',3');

    expect(cronInput()).toHaveValue('0 9 * * 1,3');
    await waitFor(() => expect(preview.calls.at(-1)?.url.searchParams.get('cron')).toBe('0 9 * * 1,3'));
    await user.click(createButton());
    await waitFor(() => expect(writes.posts).toHaveLength(1));
    expect((writes.posts[0].body as { cronExpression: string }).cronExpression).toBe('0 9 * * 1,3');
  });

  it('편집: 사용자 정의 값을 고치다 프리셋과 같아져도 칸이 남는다', async () => {
    const writes = jobWrites(1);
    const { user } = await openJob('0 9 * * 1,3', {}, writes.handlers);

    await enterEdit(user);
    const input = cronInput();
    expect(input).toHaveValue('0 9 * * 1,3');
    await user.click(input);
    await user.keyboard('{End}{Backspace}{Backspace}');

    expect(cronInput()).toBe(input);
    expect(input).toHaveValue('0 9 * * 1');
    await user.keyboard(',5');
    expect(cronInput()).toHaveValue('0 9 * * 1,5');

    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect((writes.puts[0].body as { cronExpression: string }).cronExpression).toBe('0 9 * * 1,5');
  });

  it('편집을 취소하고 다시 열면 저장된 주기로 보인다', async () => {
    const { user } = await openJob('0 9 * * *');

    await enterEdit(user);
    await chooseCustom(user);
    await user.type(cronInput(), '0 8 * * *');

    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));

    // 다시 편집하면 「직접 입력」 기억이 남지 않아 저장된 프리셋으로 보인다
    await enterEdit(user);
    expect(presetSelect()).toHaveTextContent('매일 오전 9시');
    expect(screen.queryByPlaceholderText('0 9 * * *')).not.toBeInTheDocument();
  });

  it('치는 중 다른 탭을 다녀와도 직접 입력 칸과 값이 남아 이어 칠 수 있다', async () => {
    // 새 작업의 개요 탭은 숨기만 해(WD-1942) 언마운트되는 기존 작업 편집으로 본다
    const { user } = await openJob('0 9 * * 1,3');
    await enterEdit(user);
    await user.click(cronInput());
    // 값을 프리셋과 같게 만든다 — 값만으로는 「직접 입력」인지 알 수 없는 상태
    await user.keyboard('{End}{Backspace}{Backspace}');
    // 개요 탭은 다른 탭으로 가면 언마운트된다 — 선택한 사실이 그때 사라지면 안 된다
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));
    await waitFor(() => expect(screen.queryByPlaceholderText('0 9 * * *')).not.toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: '개요' }));

    expect(presetSelect()).toHaveTextContent('직접 입력');
    await user.type(cronInput(), ',3');
    expect(cronInput()).toHaveValue('0 9 * * 1,3');
  });

  it('직접 입력 중 프리셋을 고르면 칸이 닫힌다', async () => {
    const { user } = await openFilledNewJob();
    await chooseCustom(user);
    await user.type(cronInput(), '0 9 * * 1');

    await choosePreset(user, '매시간');
    expect(screen.queryByPlaceholderText('0 9 * * *')).not.toBeInTheDocument();
    expect(presetSelect()).toHaveTextContent('매시간');
  });
});

describe('스마트 작업 — cron 때문에 꺼진 이유 안내', () => {
  it('새 작업: 너무 잦은 cron 이면 이유가 보이고, 고치면 사라진다', async () => {
    const { user, writes } = await openFilledNewJob();
    await chooseCustom(user);
    await user.type(cronInput(), '* * * * * *');
    await user.tab();

    expect(await within(cronGroup()).findByText(TOO_FREQUENT)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    await expectNoRequest(writes.posts);

    await fill(user, cronInput(), '0 * * * * *');
    await waitFor(() => expect(within(cronGroup()).queryByText(TOO_FREQUENT)).not.toBeInTheDocument());
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());
    await waitFor(() => expect(writes.posts).toHaveLength(1));
    expect((writes.posts[0].body as { cronExpression: string }).cronExpression).toBe('0 * * * * *');
  });

  it('너무 잦은 채 프리셋을 고르면 문구가 없어지고 만들기가 켜진다', async () => {
    const { user, writes } = await openFilledNewJob();
    await chooseCustom(user);
    await user.type(cronInput(), '* * * * * *');
    expect(await within(cronGroup()).findByText(TOO_FREQUENT)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();

    await choosePreset(user, '매시간');
    await waitFor(() => expect(within(cronGroup()).queryByText(TOO_FREQUENT)).not.toBeInTheDocument());
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());
    await waitFor(() => expect(writes.posts).toHaveLength(1));
    expect((writes.posts[0].body as { cronExpression: string }).cronExpression).toBe('0 * * * *');
  });

  it('이상 탐지로 바꾸면 cron 이 막지 않고, 되돌리면 이유가 다시 보인다', async () => {
    const { user } = await openFilledNewJob();
    await chooseCustom(user);
    await user.type(cronInput(), '* * * * * *');
    await waitFor(() => expect(createButton()).toBeDisabled());

    await chooseTrigger(user, '이상 탐지 (이벤트 기반)');
    expect(screen.queryByText(TOO_FREQUENT)).not.toBeInTheDocument();
    await waitFor(() => expect(createButton()).toBeEnabled());

    await chooseTrigger(user, '스케줄 (정기 실행)');
    expect(await within(cronGroup()).findByText(TOO_FREQUENT)).toBeInTheDocument();
    await waitFor(() => expect(createButton()).toBeDisabled());
  });

  it('편집: 이미 너무 잦은 cron 이면 손대기 전부터 이유가 보인다', async () => {
    const { user } = await openJob('* * * * * *');
    await enterEdit(user);

    expect(await within(cronGroup()).findByText(TOO_FREQUENT)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('직접 입력을 막 고르면 빨간 문구가 없고, 썼다 지우면 설정하라는 문구가 보인다', async () => {
    const { user } = renderNew();
    await newReady();
    await chooseCustom(user);

    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
    await user.type(cronInput(), '0');
    await user.keyboard('{Backspace}');
    expect(await within(cronGroup()).findByText(UNSET)).toBeInTheDocument();
  });

  // WD-962 리뷰 후속 ① — 막 연 빈 칸은 빨간 오류 대신 회색 안내로 「만들기」가 꺼진 이유를 보인다
  it('새 작업: 직접 입력 칸이 빈 동안 만들기가 꺼진 이유를 회색 안내로 보이고, 치면 사라진다', async () => {
    const { user, writes } = await openFilledNewJob();
    await chooseCustom(user);

    const hint = within(cronGroup()).getByText(EMPTY_CREATE);
    expect(hint).toHaveClass('text-muted-foreground');
    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
    expect(createButton()).toBeDisabled();

    await user.type(cronInput(), '0 8 * * *');
    await waitFor(() => expect(within(cronGroup()).queryByText(EMPTY_CREATE)).not.toBeInTheDocument());
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());
    await waitFor(() => expect(writes.posts).toHaveLength(1));
    expect((writes.posts[0].body as { cronExpression: string }).cronExpression).toBe('0 8 * * *');
  });

  it('편집: 직접 입력 칸을 막 열면 저장이 꺼진 이유를 회색 안내로 보인다', async () => {
    const { user } = await openJob('0 9 * * *');
    await enterEdit(user);
    await chooseCustom(user);

    expect(within(cronGroup()).getByText(EMPTY_SAVE)).toBeInTheDocument();
    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  // WD-962 리뷰 후속 ② — 트리거를 바꾸면 cron 오류를 맞춘다. 빈 직접 입력 칸은 검사하지 않고 오류만 지워 회색 안내로 이유를 보인다.
  it('새 작업: 칸을 비운 채 이상 탐지를 다녀오면 낡은 빨간 문구 대신 회색 안내가 보이고 만들기가 꺼진다', async () => {
    const { user } = await openFilledNewJob();
    await chooseCustom(user);
    await user.type(cronInput(), '0');
    await user.keyboard('{Backspace}');
    expect(await within(cronGroup()).findByText(UNSET)).toBeInTheDocument();

    await chooseTrigger(user, '이상 탐지 (이벤트 기반)');
    await waitFor(() => expect(createButton()).toBeEnabled());

    await chooseTrigger(user, '스케줄 + 이상 탐지');
    expect(await within(cronGroup()).findByText(EMPTY_CREATE)).toBeInTheDocument();
    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
    expect(createButton()).toBeDisabled();
  });

  it('새 작업: 직접 입력을 막 고른 채 트리거를 바꿔도 빈 칸에 빨간 문구가 뜨지 않는다', async () => {
    const { user } = await openFilledNewJob();
    await chooseCustom(user);
    await chooseTrigger(user, '스케줄 + 이상 탐지');

    expect(await within(cronGroup()).findByText(EMPTY_CREATE)).toBeInTheDocument();
    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
    expect(createButton()).toBeDisabled();
  });

  // 트리거 변경 때의 form.trigger 분기는 화면에서 관찰되지 않아(문구는 값으로, isValid 는 setValue 때 다시 계산) 눈에 보이는 동작을 지킨다.
  it('편집: 스케줄 → 이상 탐지 → 스케줄로 다녀와도 보이는 이유와 저장 버튼이 지금 값에 맞는다', async () => {
    const writes = jobWrites(1);
    const { user } = await openJob('0 9 * * *', {}, writes.handlers);
    await enterEdit(user);
    await chooseCustom(user);
    await user.type(cronInput(), '* * * * * *');
    await user.tab();

    expect(await within(cronGroup()).findByText(TOO_FREQUENT)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    // 이상 탐지는 cron 이 필수도 아니고 너무 잦음 검사도 없다 — cron 칸이 숨겨지고 저장이 켜져야 한다
    await chooseTrigger(user, '이상 탐지 (이벤트 기반)');
    await waitFor(() => expect(document.getElementById('job-cron-preset')).toBeNull());
    await waitFor(() => expect(saveButton()).toBeEnabled());

    await chooseTrigger(user, '스케줄 (정기 실행)');
    expect(await within(cronGroup()).findByText(TOO_FREQUENT)).toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toBeDisabled());

    await fill(user, cronInput(), '0 8 * * *');
    await waitFor(() => expect(within(cronGroup()).queryByText(TOO_FREQUENT)).not.toBeInTheDocument());
    await waitFor(() => expect(saveButton()).toBeEnabled());

    // 올바른 값으로 「스케줄 + 이상 탐지」로 바꿔도 칸이 남고 낡은 「실행 주기를 설정하세요」 없이 저장이 켜진다(편집 + BOTH)
    await chooseTrigger(user, '스케줄 + 이상 탐지');
    expect(cronInput()).toBeInTheDocument();
    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    // 다녀온 뒤 저장되는 값이 지금 화면 값과 같아야 한다 — 낡은 주기·트리거가 실리지 않는다
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect(writes.puts[0].body).toMatchObject({ cronExpression: '0 8 * * *', triggerType: 'BOTH' });
  });

  // 서버는 주기·트리거를 건드리지 않는 수정을 받는다(WD-607). 예전에 공백으로 저장된 작업의 이름 수정을 화면이 막으면 안 된다.
  it('편집: 주기가 공백으로 저장된 옛 작업도 이름만 고쳐 저장된다', async () => {
    const writes = jobWrites(1);
    const { user } = await openJob(' ', {}, writes.handlers);
    await enterEdit(user);
    await fill(user, nameBox(), '이름만 고침');

    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    // 공백 주기는 잘린 빈 값으로 정리해 보낸다 — 서버는 공백·빈 값을 같은 「없음」으로 보아 변경·400 이 아니다(WD-995)
    expect((writes.puts[0].body as { cronExpression: string }).cronExpression).toBe('');
  });

  // 서버는 트리거·주기를 안 건드리는 수정은 주기가 없어도 받는다(WD-995). 화면도 이름만 고치는 저장을 막지 않는다.
  it('편집: 주기 없는 작업도 트리거·주기를 안 건드리면 이름만 고쳐 저장된다 (WD-995)', async () => {
    const writes = jobWrites(1);
    const { user } = await openJob('', { triggerType: 'BOTH' }, writes.handlers);
    await enterEdit(user);
    await fill(user, nameBox(), '이름만 고침');

    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect(writes.puts[0].body).not.toHaveProperty('cronExpression');
  });

  it('편집: 안 바꾼 주기는 수정 요청에 보내지 않는다 (WD-995)', async () => {
    const writes = jobWrites(1);
    const { user } = await openJob('0 9 * * *', {}, writes.handlers);
    await enterEdit(user);
    await fill(user, nameBox(), '이름만 고침');
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect(writes.puts[0].body).not.toHaveProperty('cronExpression');
  });

  // 끝 공백으로 저장된 옛 주기는 이름만 고쳐도 잘린 값을 보내 정리한다 — 생략하면 서버가 손대지 않아 공백이 영영 남는다(WD-995 리뷰).
  it('편집: 끝 공백으로 저장된 주기는 이름만 고쳐도 잘린 값으로 정리된다 (WD-995)', async () => {
    const writes = jobWrites(1);
    const { user } = await openJob('0 9 * * * ', {}, writes.handlers);
    await enterEdit(user);
    await fill(user, nameBox(), '이름만 고침');
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect((writes.puts[0].body as { cronExpression: string }).cronExpression).toBe('0 9 * * *');
  });

  it('편집: 끝 공백 주기는 잘라 보낸다 (WD-995)', async () => {
    const writes = jobWrites(1);
    const { user } = await openJob('0 9 * * *', {}, writes.handlers);
    await enterEdit(user);
    await chooseCustom(user);
    await fill(user, cronInput(), '0 10 * * * ');
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect((writes.puts[0].body as { cronExpression: string }).cronExpression).toBe('0 10 * * *');
  });

  it('새 작업: 공백만 넣은 주기로는 만들 수 없다 (WD-995)', async () => {
    const { user } = await openFilledNewJob('공백 주기');
    await chooseCustom(user);
    await fill(user, cronInput(), '   ');

    await waitFor(() => expect(createButton()).toBeDisabled());
    expect(await within(cronGroup()).findByText(UNSET)).toBeInTheDocument();
  });

  it('편집: 주기 없는 이상 탐지 작업을 스케줄로 바꾸면 이유가 보이고 저장이 꺼진다', async () => {
    const { user } = await openJob('', { triggerType: 'ANOMALY' });
    await enterEdit(user);
    await chooseTrigger(user, '스케줄 (정기 실행)');

    expect(await within(cronGroup()).findByText(UNSET)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('편집: 주기 없는 작업도 프리셋을 골랐다 직접 입력을 고르면 빈 칸에 빨간 문구가 없다', async () => {
    const { user } = await openJob('', { triggerType: 'BOTH' });
    await enterEdit(user);
    await choosePreset(user, '매시간');
    await chooseCustom(user);

    expect(cronInput()).toHaveValue('');
    expect(within(cronGroup()).queryByText(UNSET)).not.toBeInTheDocument();
  });

  it('편집: 주기가 null 인 이상 탐지 작업도 저장되고 cronExpression 은 보내지 않는다', async () => {
    const writes = jobWrites(1);
    const { user } = await openJob(null, { triggerType: 'ANOMALY' }, writes.handlers);
    await enterEdit(user);
    await fill(user, nameBox(), '이름만 고침');

    await waitFor(() => expect(saveButton()).toBeEnabled());
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect(writes.puts[0].body).not.toHaveProperty('cronExpression');
  });
});

describe('스마트 작업 — 충돌 뒤 「다시 불러오기」의 직접 입력 칸', () => {
  for (const { title, latest, label } of [
    { title: '다른 값', latest: '*/30 * * * *', label: '매 30분' },
    { title: '내가 친 것과 같은 값', latest: '0 * * * *', label: '매시간' },
  ]) {
    it('충돌 후 「다시 불러오기」(' + title + ')면 직접 입력 칸이 닫히고 저장된 프리셋이 보인다', async () => {
      // 재조회가 돌려줄 작업 — 충돌 창이 뜬 뒤 다른 탭이 먼저 저장한 값으로 바꾼다
      let current = createJob({ id: 1, cronExpression: '0 9 * * *' });
      const { user } = await openJob('0 9 * * *', {}, [
        http.put(PROACTIVE + '/jobs/1', () =>
          HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }, { status: 409 }),
        ),
        http.get(PROACTIVE + '/jobs/1', () => HttpResponse.json(current)),
      ]);

      await enterEdit(user);
      await chooseCustom(user);
      await user.type(cronInput(), '0 * * * *');
      await user.click(saveButton());
      const dialog = await conflictDialog();

      current = createJob({ id: 1, cronExpression: latest });
      await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

      await waitFor(() => expect(presetSelect()).toHaveTextContent(label));
      expect(screen.queryByPlaceholderText('0 9 * * *')).not.toBeInTheDocument();
    });
  }
});

// ───────────────────────────── 오류·안내 aria 연결 (WD-963) ─────────────────────────────
describe('스마트 작업 폼 — 오류·안내 aria 연결 (WD-963)', () => {
  const CUSTOM_NAME = '실행 주기 직접 입력 (Cron 표현식)';
  const customInput = () => screen.getByRole('textbox', { name: CUSTOM_NAME });

  it('이름에 공백만 치면 칸이 잘못됨과 오류 문구를 읽는다 (WD-963)', async () => {
    const { user } = renderNew();
    await newReady();

    // 손대기 전 빈 새 작업 폼은 안내(hint)만 읽는다
    expect(nameBox()).toHaveAttribute('aria-describedby', 'job-name-hint');
    expect(nameBox()).not.toHaveAttribute('aria-invalid');
    await fill(user, nameBox(), '   ');
    await waitFor(() => expect(nameBox()).toHaveAttribute('aria-invalid', 'true'));
    expect(nameBox()).toHaveAttribute('aria-describedby', 'job-name-error');
    const err = document.getElementById('job-name-error') as HTMLElement;
    expect(err).toHaveAttribute('role', 'alert');
    expect(err).toHaveTextContent('작업 이름을 입력하세요');

    await fill(user, nameBox(), '주간');
    await waitFor(() => expect(nameBox()).not.toHaveAttribute('aria-invalid'));
    // 고친 뒤에는 이름이 비지 않아 안내(job-name-hint)도 보이지 않는다 — 오류 id 가 남지 않고 describedby 자체가 없어야 한다
    expect(document.getElementById('job-name-hint')).toBeNull();
    expect(document.getElementById('job-name-error')).toBeNull();
    expect(nameBox()).not.toHaveAttribute('aria-describedby');
  });

  it('프롬프트를 비우면 칸이 잘못됨과 오류 문구를 읽는다 (WD-963)', async () => {
    const { user } = renderNew();
    await newReady();

    await fill(user, promptBox(), '   ');
    await waitFor(() => expect(promptBox()).toHaveAttribute('aria-invalid', 'true'));
    expect(promptBox()).toHaveAttribute('aria-describedby', 'job-prompt-error');
    const err = document.getElementById('job-prompt-error') as HTMLElement;
    expect(err).toHaveAttribute('role', 'alert');
    expect(err.textContent).not.toBe('');

    await fill(user, promptBox(), '어제 결과를 요약하세요');
    await waitFor(() => expect(promptBox()).not.toHaveAttribute('aria-invalid'));
  });

  it('직접 입력 칸에 이름·필수가 있고 빈 칸 안내를 읽는다 (WD-963)', async () => {
    const { user } = renderNew();
    await newReady();
    await chooseCustom(user);

    const input = customInput();
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(input).toHaveAttribute('id', 'job-cron-custom');
    expect(input).toHaveAttribute('aria-describedby', 'job-cron-custom-desc job-cron-empty-hint');
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('직접 입력이 너무 잦으면 칸이 잘못됨과 이유를 읽는다 (WD-963)', async () => {
    const { user } = renderNew();
    await newReady();
    await chooseCustom(user);

    const input = customInput();
    await fill(user, input, '* * * * * *');
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(input).toHaveAttribute('aria-describedby', 'job-cron-error job-cron-custom-desc');
    const err = document.getElementById('job-cron-error') as HTMLElement;
    // 글자마다 바뀌는 cron 오류는 끼어들지 않게 polite 로 알린다(/code-review)
    expect(err).toHaveAttribute('aria-live', 'polite');
    expect(err).not.toHaveAttribute('role', 'alert');
    expect(err).toHaveTextContent('실행 주기는 1분보다 짧게');
  });

  it('직접 입력 칸을 막 열면 비어 있는 cron 오류 live 영역이 미리 있고, 너무 잦으면 같은 영역에 글이 생긴다 (WD-963 리뷰)', async () => {
    const { user } = renderNew();
    await newReady();
    await chooseCustom(user);

    // 문구와 함께 처음 그려진 live 영역은 읽히지 않을 수 있다 — 칸이 보이는 동안 빈 영역이 미리 있어야 한다
    const errors = document.querySelectorAll('#job-cron-error');
    expect(errors).toHaveLength(1);
    const err = errors[0] as HTMLElement;
    expect(err).toHaveAttribute('aria-live', 'polite');
    expect(err).toHaveTextContent('');
    // 처음 있던 영역에 표식을 달아, 글이 생긴 뒤에도 같은 요소인지 본다
    err.dataset.firstRender = '1';
    // 글이 없으면 describedby 에 잇지 않는다
    expect(customInput()).toHaveAttribute('aria-describedby', 'job-cron-custom-desc job-cron-empty-hint');

    await fill(user, customInput(), '* * * * * *');
    // 새로 그린 요소가 아니라 처음 있던 같은 영역의 글이 바뀌어야 바뀜으로 읽힌다
    await waitFor(() => expect(document.querySelector('#job-cron-error[data-first-render="1"]')).toHaveTextContent('실행 주기는 1분보다 짧게'));
  });

  it('너무 잦은 직접 입력 뒤 프리셋을 고르면 cron 오류가 남지 않는다 (WD-963 리뷰)', async () => {
    const { user } = renderNew();
    await newReady();
    await chooseCustom(user);
    await fill(user, customInput(), '* * * * * *');
    await waitFor(() => expect(document.getElementById('job-cron-error')).toHaveTextContent('실행 주기는 1분보다 짧게'));

    // 프리셋을 고른 순간 이을 칸 없이 낡은 오류가 그려지는지 DOM 바뀜마다 기록한다(기다리며 다시 보는 단언은 그 틈을 지나친다)
    // 결함 주입으로 확인함(WD-1438): 직접 입력 칸 밖에 #job-cron-error 를 그리게 하면 stale 이 true 가 되어 이 시험이 깨진다.
    let stale = false;
    const observer = new MutationObserver(() => {
      const e = document.getElementById('job-cron-error');
      if (e?.textContent && !document.getElementById('job-cron-custom')) stale = true;
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    try {
      await choosePreset(user, '매일 오전 9시');
      await waitFor(() => expect(presetSelect()).toHaveTextContent('매일 오전 9시'));
      // 관찰자 기록이 모이도록 한 틱 흘린다
      await act(async () => {
        await sleep(50);
      });
    } finally {
      observer.disconnect();
    }
    expect(stale).toBe(false);
    expect(screen.queryByRole('textbox', { name: CUSTOM_NAME })).not.toBeInTheDocument();
    expect(document.getElementById('job-cron-error')).toBeNull();
    expect(screen.queryByText(/실행 주기는 1분보다 짧게/)).not.toBeInTheDocument();
  });

  it('너무 잦은 직접 입력을 고친 뒤 만들면 고친 cron 이 서버로 간다 (WD-963 리뷰)', async () => {
    const { user, writes } = await openFilledNewJob('주간 시험');
    await chooseCustom(user);

    const input = customInput();
    await fill(user, input, '* * * * * *');
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(createButton()).toBeDisabled();

    await fill(user, input, '0 9 * * 1,3');
    await waitFor(() => expect(input).not.toHaveAttribute('aria-invalid'));
    expect(document.getElementById('job-cron-error')).toHaveTextContent('');
    await user.click(createButton());
    await waitFor(() => expect(writes.posts).toHaveLength(1));
    expect(writes.posts[0].body).toMatchObject({ name: '주간 시험', prompt: '어제 결과를 요약하세요', cronExpression: '0 9 * * 1,3' });
  });

  it('주기가 없는 옛 작업은 직접 입력 칸이 오류를 읽는다 (WD-963)', async () => {
    // 안 건드린 주기 없는 수정은 필수가 아니다(WD-995) — 이상 탐지 작업을 스케줄로 바꿔야 주기가 필요해진다
    const { user } = await openJob('', { triggerType: 'ANOMALY' });
    await enterEdit(user);
    await chooseTrigger(user, '스케줄 (정기 실행)');

    // 저장된 주기가 비면 cronPreset 이 「직접 입력」이라 직접 입력 칸이 그려지고, 그 칸이 오류를 읽어야 한다
    const input = await screen.findByRole('textbox', { name: CUSTOM_NAME });
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(input).toHaveAttribute('aria-describedby', expect.stringMatching(/job-cron-error/));
    const err = document.getElementById('job-cron-error') as HTMLElement;
    // 글자마다 바뀌는 cron 오류는 끼어들지 않게 polite 로 알린다(/code-review)
    expect(err).toHaveAttribute('aria-live', 'polite');
    expect(err).not.toHaveAttribute('role', 'alert');
    expect(err).toHaveTextContent('실행 주기를 설정하세요');
  });

  it('편집 진입 때 이미 너무 잦은 주기면 직접 입력 칸이 잘못됨과 이유를 읽는다 (WD-963)', async () => {
    const { user } = await openJob('* * * * * *');
    await enterEdit(user);

    const input = await screen.findByRole('textbox', { name: CUSTOM_NAME });
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(input).toHaveAttribute('aria-describedby', expect.stringMatching(/^job-cron-error/));
    expect(document.getElementById('job-cron-error')).toHaveTextContent('실행 주기는 1분보다 짧게');
  });

  it('모드를 목표 기반 → 직접 설정으로 바꿔도 프롬프트 오류가 바로 읽히지 않고 안내만 읽는다 (WD-963)', async () => {
    const { user } = renderNew();
    await newReady();
    await fillNewRequired(user, '모드 시험');

    await user.click(modeRadio('goal'));
    await user.click(modeRadio('manual'));

    await waitFor(() => expect(promptBox()).toBeInTheDocument());
    expect(document.getElementById('job-prompt-error')).toBeNull();
    expect(promptBox()).not.toHaveAttribute('aria-invalid');
    expect(createButton()).toBeDisabled();
    expect(promptBox()).toHaveAttribute('aria-describedby', 'job-prompt-hint');
  });
});


// ───────────────────────────── 시스템 메트릭 추가·민감도 (WD-1335) ─────────────────────────────
describe('시스템 메트릭 추가 콤보 — 선택값과 저장 payload (WD-1335)', () => {
  const anomalyJob = () =>
    createJob({
      id: 1,
      config: {
        channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
        anomaly: { enabled: true, metrics: [], sensitivity: 'medium', cooldownMinutes: 30 },
      },
    });
  const systemBadges = () => Array.from(document.querySelectorAll('[data-slot="badge"]')).filter((b) => b.textContent === '시스템');

  it('옵션을 고르면 메트릭이 추가되고 목록이 닫히며, 고른 시스템 메트릭이 저장 요청에 그대로 실린다', async () => {
    const writes = jobWrites(1);
    const { user } = renderDetail({ job: anomalyJob(), handlers: writes.handlers });
    await enterEdit(user);
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));

    await user.click(await screen.findByText('시스템 메트릭 추가'));
    await user.click(await screen.findByRole('option', { name: '파이프라인 실패율' }));
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    expect(screen.getByText('파이프라인 실패율')).toBeInTheDocument();
    expect(systemBadges()).toHaveLength(1);

    await user.click(screen.getByText('시스템 메트릭 추가'));
    await user.click(await screen.findByRole('option', { name: '파이프라인 실행 건수' }));
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    expect(systemBadges()).toHaveLength(2);

    // 고른 시스템 메트릭이 저장 요청에 그대로 실린다
    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect(writes.puts[0].body).toMatchObject({
      config: {
        anomaly: {
          metrics: [
            { source: 'system', metricKey: 'pipeline_failure_rate', name: '파이프라인 실패율' },
            { source: 'system', metricKey: 'pipeline_execution_count', name: '파이프라인 실행 건수' },
          ],
        },
      },
    });
  });

  it('민감도 콤보에서 「높음」을 고르면 칸에 보이고 저장 요청의 sensitivity 가 high 다', async () => {
    const writes = jobWrites(1);
    const { user } = renderDetail({ job: anomalyJob(), handlers: writes.handlers });
    await enterEdit(user);
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));

    await user.click(await waitFor(() => document.getElementById('sensitivity') as HTMLElement));
    await user.click(await screen.findByRole('option', { name: /^높음 - 작은 변동도 감지$/ }));
    expect(document.getElementById('sensitivity')).toHaveTextContent('높음');

    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    expect(writes.puts[0].body).toMatchObject({ config: { anomaly: { sensitivity: 'high' } } });
  });
});

// ───────────────────────────── 작성자 실행 자격 표시 — 상세 (WD-192) ─────────────────────────────
describe('작성자 실행 자격 표시 — 상세 (WD-192)', () => {
  const NO_PERMISSION_LABEL = '작성자 권한 없음 — 실행되지 않음';

  it('쓰기 권한 잃은 작성자: 배지가 보이고 끄기·삭제가 각자 API 로 간다', async () => {
    const disable = captureRequests('post', '/proactive/jobs/1/disable');
    const del = captureRequests('delete', '/proactive/jobs/1');
    const { user, location } = renderDetail({
      job: createJob({ id: 1, ownerEligible: false, ownerIneligibleReason: 'OWNER_NO_PERMISSION' }),
      handlers: [disable.handler, del.handler],
      permissions: ['proactive:read'],
    });

    expect(await screen.findByRole('heading', { name: '매일 현황 리포트' })).toBeInTheDocument();
    expect(screen.getByTestId('owner-ineligible')).toHaveTextContent(NO_PERMISSION_LABEL);
    // 편집·지금 실행·복제는 없다 — 끄기·삭제만
    for (const name of ['편집', '지금 실행', '복제']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }

    await user.click(screen.getByRole('button', { name: '끄기' }));
    await waitFor(() => expect(disable.calls).toHaveLength(1));
    await findToast('작업이 비활성화되었습니다.');

    // 삭제는 기존 확인 다이얼로그를 거친다
    await user.click(screen.getByRole('button', { name: '삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('매일 현황 리포트');
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs'));
  });

  it('꺼진 작업에는 끄기 버튼이 없다(켜기는 쓰기 권한 필요)', async () => {
    renderDetail({ job: createJob({ id: 1, enabled: false }), permissions: ['proactive:read'] });

    expect(await screen.findByRole('heading', { name: '매일 현황 리포트' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '끄기' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '삭제' })).toBeInTheDocument();
    // 정상 작업에는 자격 배지가 없다
    expect(screen.queryByTestId('owner-ineligible')).not.toBeInTheDocument();
  });
});

// ───────────────────────────── 전달 채널 수신자 편집기 ─────────────────────────────
describe('ChannelRecipientEditor — 4채널 확장', () => {
  const CHAT = { type: 'CHAT', recipientUserIds: [], recipientEmails: [] };
  const KAKAO_NAME = /카카오 알림톡/;
  const SLACK_NAME = /slack/i;
  // 두 채널 공통 문구라 각 카드로 범위를 좁혀 단언한다
  const NOT_SELECTED = '스마트 작업 결과 전달은 아직 지원하지 않습니다 — 채팅·이메일로 받을 수 있습니다.';
  const WARN = '이 채널은 아직 지원하지 않아 저장할 수 없습니다 — 체크를 해제하세요.';

  const cardOf = (type: 'kakao' | 'slack') => screen.getByTestId('channel-card-' + type);
  /** 체크박스가 든 채널 카드(테두리 상자) */
  const sectionOf = (checkbox: HTMLElement) => checkbox.closest('div.rounded-lg.border') as HTMLElement;
  const emailSection = () => sectionOf(screen.getByRole('checkbox', { name: '이메일' }));

  /** 작업 상세를 편집 모드로 열어 전달 채널 편집기를 띄운다 */
  async function openChannels(channels: unknown[], opts: { handlers?: RequestHandler[] } = {}) {
    const view = renderDetail({ job: createJob({ id: 1, config: { channels } }), handlers: opts.handlers });
    await enterEdit(view.user);
    await screen.findByText('전달 채널 및 수신자');
    return view;
  }

  it('CHAT/EMAIL/KAKAO/SLACK 4개 체크박스가 모두 렌더링된다', async () => {
    await openChannels([CHAT]);

    expect(screen.getByLabelText('채팅 채널 (항상 활성화)')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /이메일/i })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: KAKAO_NAME })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: SLACK_NAME })).toBeInTheDocument();
  });

  it('CHAT 체크박스는 항상 체크된 상태로 disabled이다', async () => {
    await openChannels([CHAT]);

    const chat = screen.getByLabelText('채팅 채널 (항상 활성화)');
    expect(chat).toBeChecked();
    expect(chat).toBeDisabled();
  });

  // WD-805: 서버 화이트리스트(CHAT/EMAIL/WEBHOOK, #594)가 Slack·카카오를 400 으로 거절하므로 켤 수 없어야 한다.
  it('미지원 채널(카카오·Slack)은 비활성이고 준비 중 사유가 보인다 (WD-805)', async () => {
    await openChannels([CHAT]);

    const kakao = screen.getByRole('checkbox', { name: KAKAO_NAME });
    const slack = screen.getByRole('checkbox', { name: SLACK_NAME });
    expect(kakao).toBeDisabled();
    expect(kakao).not.toBeChecked();
    expect(slack).toBeDisabled();
    expect(slack).not.toBeChecked();

    for (const type of ['kakao', 'slack'] as const) {
      const card = within(cardOf(type));
      expect(card.getByText('준비 중', { exact: true })).toBeInTheDocument();
      expect(card.getByText(NOT_SELECTED)).toBeInTheDocument();
      expect(card.queryByText('사용자 검색 (이름 또는 이메일)')).not.toBeInTheDocument();
    }
  });

  it('예전 설정의 카카오는 해제만 할 수 있다 (WD-805)', async () => {
    const { user } = await openChannels([CHAT, { type: 'KAKAO', recipientUserIds: [], recipientEmails: [] }]);

    const kakao = screen.getByRole('checkbox', { name: KAKAO_NAME });
    const card = within(cardOf('kakao'));
    expect(kakao).toBeChecked();
    expect(kakao).toBeEnabled();
    expect(card.getByText(WARN)).toBeInTheDocument();
    // 체크돼 있어도 원래 설명(「카카오 알림톡으로 …」)은 보이지 않고 미지원 설명 아래에 경고가 붙는다
    expect(card.getByText(NOT_SELECTED)).toBeInTheDocument();
    expect(card.queryByText('카카오 알림톡으로 분석 결과를 전달합니다.')).not.toBeInTheDocument();

    await user.click(kakao);

    // 해제하면 다시 켤 수 없고, 경고는 사라지며 미선택 설명이 보인다
    await waitFor(() => expect(kakao).not.toBeChecked());
    expect(kakao).toBeDisabled();
    expect(card.queryByText(WARN)).not.toBeInTheDocument();
    expect(card.getByText(NOT_SELECTED)).toBeInTheDocument();
  });

  // 보기 모드 단언은 두지 않는다 — 보기 화면(JobOverviewTab 의 !isEditing 분기)은 이 편집기를 그리지 않아 해제할 대상이 없다 (WD-805).
  it('예전 설정의 Slack 을 해제하고 저장하면 요청에서 빠진다 (WD-805)', async () => {
    const writes = jobWrites(1);
    const { user } = await openChannels([CHAT, { type: 'SLACK', recipientUserIds: [], recipientEmails: [] }], { handlers: writes.handlers });

    const slack = screen.getByRole('checkbox', { name: SLACK_NAME });
    expect(slack).toBeChecked();
    await user.click(slack);
    await waitFor(() => expect(slack).not.toBeChecked());

    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    const types = (writes.puts[0].body as { config: { channels: { type: string }[] } }).config.channels.map((c) => c.type);
    expect(types).toContain('CHAT');
    expect(types).not.toContain('SLACK');
  });

  // WD-805: 예전에 Slack 이 저장된 작업은 체크가 남아 있는 동안 저장 전에 화면에서 막혀 서버 400 까지 가지 않는다.
  it('예전 설정의 Slack 이 체크된 채로는 저장되지 않고 사유가 보인다 (WD-805)', async () => {
    const writes = jobWrites(1);
    const { user } = await openChannels([CHAT, { type: 'SLACK', recipientUserIds: [], recipientEmails: [] }], { handlers: writes.handlers });

    const slack = screen.getByRole('checkbox', { name: SLACK_NAME });
    expect(slack).toBeChecked();
    // 그 채널 카드가 저장할 수 없는 이유를 보이고 저장 버튼은 눌리지 않는다
    expect(within(cardOf('slack')).getByText(WARN)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    // 저장 버튼이 막혀 있으므로 요청은 나가지 않는다
    await expectNoRequest(writes.puts);

    // 해제하면 오류가 사라지고 저장할 수 있다
    await user.click(slack);
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });

  it('이메일/카카오/슬랙 동시 선택 작업은 이메일 입력과 미지원 경고가 보인다 (WD-805)', async () => {
    await openChannels([
      CHAT,
      { type: 'EMAIL', recipientUserIds: [], recipientEmails: [] },
      { type: 'KAKAO', recipientUserIds: [], recipientEmails: [] },
      { type: 'SLACK', recipientUserIds: [], recipientEmails: [] },
    ]);

    // EMAIL 섹션: 외부 이메일 입력 플레이스홀더 확인
    expect(screen.getByPlaceholderText('이메일 입력 후 Enter')).toBeInTheDocument();

    // KAKAO/SLACK 카드는 각각 경고 문구만 보이고 연동 안내는 없다
    expect(within(cardOf('kakao')).getByText(WARN)).toBeInTheDocument();
    expect(within(cardOf('slack')).getByText(WARN)).toBeInTheDocument();
    expect(screen.queryByText(/수신자의 .* 연동 상태는/)).not.toBeInTheDocument();
  });

  // 회귀 테스트 (#554): 이메일 채널은 안내 문구가 조건부로 바뀌지 않고 항상 "본인에게만 전달됩니다"로 고정 노출되던 결함
  it('이메일 채널은 외부 이메일이 이미 지정된 경우 "N명에게 전달됩니다" 문구를 보여준다 (#554)', async () => {
    await openChannels([CHAT, { type: 'EMAIL', recipientUserIds: [], recipientEmails: ['test@example.com'] }]);

    expect(screen.getByPlaceholderText('이메일 입력 후 Enter')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: '외부 이메일' })).getByText('test@example.com')).toBeInTheDocument();

    // CHAT 채널도 동일 문구를 쓰므로 이메일 채널 카드로 범위를 좁혀 검증한다
    const section = within(emailSection());
    // 외부 이메일 1건이 반영되어 "1명에게 전달됩니다"로 표시되어야 한다
    expect(section.getByText('1명에게 전달됩니다')).toBeInTheDocument();
    expect(section.queryByText('수신자를 지정하지 않으면 본인에게만 전달됩니다')).not.toBeInTheDocument();
  });

  it('이메일 채널은 수신자가 없으면 기존과 동일하게 "본인에게만 전달됩니다" 문구를 보여준다', async () => {
    await openChannels([CHAT, { type: 'EMAIL', recipientUserIds: [], recipientEmails: [] }]);

    expect(screen.getByPlaceholderText('이메일 입력 후 Enter')).toBeInTheDocument();
    expect(within(emailSection()).getByText('수신자를 지정하지 않으면 본인에게만 전달됩니다')).toBeInTheDocument();
  });

  // WD-512: UserCombobox 트리거는 role=combobox 라 placeholder 텍스트로 이름이 계산되지 않아 「이름 없는 버튼」이었다.
  it('수신자 사용자 콤보박스는 화면 라벨과 같은 접근 이름을 갖고 눌러서 검색을 연다 (WD-512)', async () => {
    const { user } = await openChannels([CHAT, { type: 'EMAIL', recipientUserIds: [], recipientEmails: [] }]);

    expect(screen.getByRole('combobox', { name: '채팅 수신자' })).toBeInTheDocument();
    const emailUsers = screen.getByRole('combobox', { name: '등록 사용자' });

    // 누르면 팝오버가 열리고 검색 입력이 보인다
    await user.click(emailUsers);
    await waitFor(() => expect(emailUsers).toHaveAttribute('aria-expanded', 'true'));
    expect(await screen.findByPlaceholderText('이름 또는 이메일로 검색...')).toBeInTheDocument();
  });

  // WD-1256: 검색 팝업의 대화상자·검색 칸·목록이 이름 없이(또는 영어 「Suggestions」로) 노출되던 결함.
  it('채팅 수신자 검색 팝업은 대화상자·검색 칸·목록에 한국어 이름이 있다 (WD-1256)', async () => {
    const { user } = await openChannels([CHAT]);

    await user.click(screen.getByRole('combobox', { name: '채팅 수신자' }));

    expect(await screen.findByRole('dialog', { name: '채팅 수신자 검색' })).toBeInTheDocument();
    const searchBox = screen.getByRole('combobox', { name: '채팅 수신자 검색' });
    expect(screen.getByRole('listbox', { name: '검색 결과' })).toBeInTheDocument();

    // 글자를 입력한 뒤에도 이름이 유지되고, 영어 기본값 「Suggestions」 목록은 없다
    await user.type(searchBox, '김');
    expect(screen.getByRole('combobox', { name: '채팅 수신자 검색' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox', { name: 'Suggestions' })).not.toBeInTheDocument();
  });

  // 회귀 테스트 (#555): 저장된 채널 수신자가 검색을 거치지 않고 마운트된 selectedUserIds 라서 UserCombobox 내부 캐시에 없어,
  // 배지 카운트는 맞는데 이름 칩이 빈 채로 보이던 결함.
  it('채팅 채널 수신자를 저장 후 재오픈하면 이름 칩이 하이드레이션된다 (#555)', async () => {
    await openChannels([{ type: 'CHAT', recipientUserIds: [42], recipientEmails: [] }], {
      handlers: [http.get(PROACTIVE + '/jobs/recipients', () => HttpResponse.json([{ userId: 42, name: 'DongHee', email: 'donghee@example.com' }]))],
    });

    const chat = within(sectionOf(screen.getByRole('checkbox', { name: '채팅 채널 (항상 활성화)' })));
    // 배지 카운트는 기존에도 정상 — 회귀 전에도 통과하던 부분
    expect(chat.getByText('1명에게 전달됩니다')).toBeInTheDocument();
    // 수정 후: 마운트 시 하이드레이션되어 "DongHee" 칩이 곧바로 렌더링되어야 한다
    expect(await chat.findByText('DongHee')).toBeInTheDocument();
    expect(chat.queryByText('사용자 검색 (이름 또는 이메일)')).not.toBeInTheDocument();
    // WD-512: 채널 콤보박스도 「<채널> 수신자」 이름을 갖고, 칩의 × 는 누구를 빼는지 이름으로 알린다
    expect(chat.getByRole('combobox', { name: '채팅 수신자' })).toBeInTheDocument();
    expect(chat.getByRole('button', { name: 'DongHee 빼기' })).toBeInTheDocument();
  });

  // WD-172: 정지·제거된 수신자는 수신자 조회(현재 워크스페이스 ACTIVE 멤버만)에서 빠져 칩이 사라졌고, 그래서 관리자가 뺄 수 없었다.
  it('정지·제거된 수신자는 「받을 수 없는 사용자」 칩으로 보이고 빼서 저장할 수 있다 (WD-172)', async () => {
    const writes = jobWrites(1);
    // 42 만 이 워크스페이스 ACTIVE 멤버 — 77 은 정지·제거되어 조회 결과에 없다
    const { user } = await openChannels([{ type: 'CHAT', recipientUserIds: [42, 77], recipientEmails: [] }], {
      handlers: [
        http.get(PROACTIVE + '/jobs/recipients', () => HttpResponse.json([{ userId: 42, name: 'DongHee', email: 'donghee@example.com' }])),
        ...writes.handlers,
      ],
    });

    const chat = within(sectionOf(screen.getByRole('checkbox', { name: /채팅/ })));
    expect(await chat.findByText('DongHee')).toBeInTheDocument();
    expect(await chat.findByText('받을 수 없는 사용자')).toBeInTheDocument();

    await user.click(chat.getByRole('button', { name: '받을 수 없는 사용자 빼기' }));
    await waitFor(() => expect(chat.queryByText('받을 수 없는 사용자')).not.toBeInTheDocument());
    expect(chat.getByText('1명에게 전달됩니다')).toBeInTheDocument();

    await user.click(saveButton());
    await waitFor(() => expect(writes.puts).toHaveLength(1));
    const channels = (writes.puts[0].body as { config: { channels: { type: string; recipientUserIds: number[] }[] } }).config.channels;
    expect(channels.find((c) => c.type === 'CHAT')?.recipientUserIds).toEqual([42]);
  });

  // WD-299: 외부 이메일 중복 검사가 대소문자를 구분했고, 「등록 사용자」로 고른 사람의 주소를 외부 이메일로 또 넣어도 막지 않아
  // 같은 사람이 리포트를 두 번 받게 저장되고 「N명에게 전달됩니다」가 실제보다 많았다.
  describe('이메일 수신자 중복 (WD-299)', () => {
    const recipients = http.get(PROACTIVE + '/jobs/recipients', () =>
      HttpResponse.json([{ userId: 28, name: 'QA 저등급', email: 'qa267low@example.com' }]),
    );

    it('대소문자만 다른 주소와 등록 사용자의 주소는 외부 이메일로 더 넣을 수 없다', async () => {
      const { user } = await openChannels(
        [CHAT, { type: 'EMAIL', recipientUserIds: [28], recipientEmails: ['QA@Example.COM'] }],
        { handlers: [recipients] },
      );
      const section = within(emailSection());
      expect(await section.findByText('QA 저등급')).toBeInTheDocument();
      expect(section.getByText('2명에게 전달됩니다')).toBeInTheDocument();

      const input = screen.getByPlaceholderText('이메일 입력 후 Enter');
      // 대소문자만 다른 같은 주소
      await user.type(input, 'qa@example.com{Enter}');
      expect(await section.findByText('이미 추가된 이메일입니다')).toBeInTheDocument();
      expect(input).toHaveValue('qa@example.com');

      // 등록 사용자로 이미 고른 사람의 주소(대소문자도 다르게)
      await fill(user, input, 'QA267LOW@example.com');
      await user.type(input, '{Enter}');
      expect(await section.findByText('등록 사용자로 이미 선택된 주소입니다')).toBeInTheDocument();

      // 외부 이메일 태그는 처음 하나 그대로이고 받는 사람 수도 그대로다
      const external = within(screen.getByRole('group', { name: '외부 이메일' }));
      expect(external.getAllByRole('button', { name: /제거$/ })).toHaveLength(1);
      expect(section.getByText('2명에게 전달됩니다')).toBeInTheDocument();

      // 다른 주소는 그대로 들어가고 받는 사람 수가 늘어난다
      await fill(user, input, 'new@example.com');
      await user.type(input, '{Enter}');
      expect(await external.findByText('new@example.com')).toBeInTheDocument();
      expect(section.getByText('3명에게 전달됩니다')).toBeInTheDocument();
    });

    it('이미 중복으로 저장된 작업은 실제 받는 사람 수로 센다', async () => {
      // 고치기 전에 저장된 config — 이슈 재현과 같은 모양
      await openChannels(
        [
          CHAT,
          {
            type: 'EMAIL',
            recipientUserIds: [28],
            recipientEmails: ['QA@Example.COM', 'qa@example.com', 'workloop@example.com', 'qa267low@example.com'],
          },
        ],
        { handlers: [recipients] },
      );
      const section = within(emailSection());
      expect(await section.findByText('QA 저등급')).toBeInTheDocument();
      // qa267low·qa@example.com·workloop — 3명(고치기 전에는 5명)
      expect(section.getByText('3명에게 전달됩니다')).toBeInTheDocument();
      const counts = Array.from(emailSection().querySelectorAll('span')).filter((s) => s.textContent === '3');
      expect(counts.length).toBeGreaterThan(0);
    });
  });
});

// WD-994: API 로 설정된 웹훅 채널이 편집·저장 중 사라지거나 저장을 막지 않는다.
describe('웹훅 채널 (WD-994)', () => {
  const HOOK = 'https://example.com/hook';
  const CHAT = { type: 'CHAT', recipientUserIds: [], recipientEmails: [] };
  const GUIDE = 'API 로 설정된 채널입니다 — 아직 스마트 작업 결과를 웹훅으로 보내지 않습니다. 해제하면 설정에서 빠집니다.';

  type SentChannel = { type: string; url?: string | null; secret?: string };

  /** 편집 모드로 열어 전달 채널 편집기를 띄운다 */
  async function openChannels(channels: unknown[], handlers: RequestHandler[] = []) {
    const view = renderDetail({ job: createJob({ id: 1, config: { channels } }), handlers });
    await enterEdit(view.user);
    await screen.findByText('전달 채널 및 수신자');
    return view;
  }

  /** 「저장」을 눌러 나간 PUT 요청의 config.channels 와 name 을 돌려준다 */
  async function saveAndGetPayload(user: View['user'], puts: { body: unknown }[]) {
    await user.click(saveButton());
    await waitFor(() => expect(puts).toHaveLength(1));
    const payload = puts[0].body as { name: string; config: { channels: SentChannel[] } };
    return { name: payload.name, channels: payload.config.channels };
  }

  it('웹훅 작업은 이름만 고쳐도 저장되고 url·secret 등 키가 보존된다', async () => {
    const writes = jobWrites(1);
    const { user } = await openChannels([CHAT, { type: 'WEBHOOK', url: HOOK, secret: 'abc' }], writes.handlers);

    expect(screen.getByRole('checkbox', { name: /웹훅/ })).toBeChecked();
    const card = within(screen.getByTestId('channel-card-webhook'));
    expect(card.getByText('웹훅 주소: ' + HOOK)).toBeInTheDocument();
    expect(card.getByText('전달 안 됨')).toBeInTheDocument();
    expect(card.getByText(GUIDE)).toBeInTheDocument();

    await fill(user, screen.getByLabelText(/작업 이름/), '새 이름');
    await waitFor(() => expect(saveButton()).toBeEnabled());

    const { name, channels } = await saveAndGetPayload(user, writes.puts);
    expect(name).toBe('새 이름');
    // WD-994: url 뿐 아니라 화면이 모르는 키(secret)도 그대로 실린다
    expect(channels.find((c) => c.type === 'WEBHOOK')).toMatchObject({ url: HOOK, secret: 'abc' });
  });

  it('웹훅을 해제하고 저장하면 요청에서 빠진다', async () => {
    const writes = jobWrites(1);
    const { user } = await openChannels([CHAT, { type: 'WEBHOOK', url: HOOK }], writes.handlers);

    const checkbox = screen.getByRole('checkbox', { name: /웹훅/ });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    await waitFor(() => expect(screen.queryByTestId('channel-card-webhook')).not.toBeInTheDocument());

    const { channels } = await saveAndGetPayload(user, writes.puts);
    const types = channels.map((c) => c.type);
    expect(types).toContain('CHAT');
    expect(types).not.toContain('WEBHOOK');
  });

  it('url 없는 웹훅도 저장이 켜진다', async () => {
    const { user } = await openChannels([CHAT, { type: 'WEBHOOK' }]);

    expect(screen.getByText('웹훅 주소: (없음)')).toBeInTheDocument();
    await fill(user, screen.getByLabelText(/작업 이름/), '새 이름');
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });

  // WD-994 리뷰 후속: 서버가 url:null 로 준 웹훅도 스키마가 거절하지 않아 이름만 고쳐 저장되고 null 이 그대로 실린다
  it('url 이 null 인 웹훅도 이름만 고쳐 저장된다 (WD-994 리뷰 후속)', async () => {
    const writes = jobWrites(1);
    const { user } = await openChannels([CHAT, { type: 'WEBHOOK', url: null }], writes.handlers);

    expect(screen.getByRole('checkbox', { name: /웹훅/ })).toBeChecked();
    await fill(user, screen.getByLabelText(/작업 이름/), '새 이름');
    await waitFor(() => expect(saveButton()).toBeEnabled());

    const { name, channels } = await saveAndGetPayload(user, writes.puts);
    expect(name).toBe('새 이름');
    expect(channels.find((c) => c.type === 'WEBHOOK')).toMatchObject({ type: 'WEBHOOK', url: null });
  });

  it('구 형식 문자열 채널의 웹훅도 저장이 켜진다', async () => {
    const { user } = await openChannels(['CHAT', 'WEBHOOK']);

    expect(screen.getByRole('checkbox', { name: /웹훅/ })).toBeChecked();
    await fill(user, screen.getByLabelText(/작업 이름/), '새 이름');
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });

  it('웹훅 해제 뒤 취소하면 다시 편집할 때 되살아난다', async () => {
    const { user } = await openChannels([CHAT, { type: 'WEBHOOK', url: HOOK }]);

    await user.click(screen.getByRole('checkbox', { name: /웹훅/ }));
    await waitFor(() => expect(screen.queryByTestId('channel-card-webhook')).not.toBeInTheDocument());

    // 해제로 폼이 dirty 해져 취소 시 이탈 확인 창이 뜬다 — 「이탈」로 변경을 버린다
    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await enterEdit(user);
    expect(await screen.findByRole('checkbox', { name: /웹훅/ })).toBeChecked();
  });

  // 읽기 화면: 라벨은 「웹훅」(WEBHOOK 글자 없음), 웹훅 행은 「전달 안 됨」이고 「본인에게만 전달」이 아니다
  it('읽기 화면 웹훅 행은 「웹훅」·「전달 안 됨」으로 보인다', async () => {
    renderDetail({ job: createJob({ id: 1, config: { channels: [{ type: 'WEBHOOK', url: HOOK }] } }) });

    const section = within((await screen.findByRole('heading', { name: '전달 채널' })).parentElement as HTMLElement);
    expect(section.getByText('웹훅', { exact: true })).toBeInTheDocument();
    expect(section.queryByText('WEBHOOK')).not.toBeInTheDocument();
    expect(section.getByText('전달 안 됨')).toBeInTheDocument();
    expect(section.queryByText('본인에게만 전달')).not.toBeInTheDocument();
  });

  // WD-994 리뷰 후속: 구 형식 문자열 'WEBHOOK' 도 읽기 화면에서 「전달 안 됨」으로 알린다
  it('읽기 화면 구 형식 문자열 웹훅도 「전달 안 됨」으로 보인다 (WD-994 리뷰 후속)', async () => {
    renderDetail({ job: createJob({ id: 1, config: { channels: ['CHAT', 'WEBHOOK'] } }) });

    const section = within((await screen.findByRole('heading', { name: '전달 채널' })).parentElement as HTMLElement);
    expect(section.getByText('웹훅', { exact: true })).toBeInTheDocument();
    // 채팅 행에는 붙지 않고 웹훅 행에만 하나
    expect(section.getAllByText('전달 안 됨')).toHaveLength(1);
  });

  // 웹훅이 둘이면 카드도 둘, 해제는 그 항목만 뺀다
  it('웹훅이 둘이면 카드가 둘이고 하나만 해제하면 나머지만 저장된다', async () => {
    const writes = jobWrites(1);
    const { user } = await openChannels(
      [CHAT, { type: 'WEBHOOK', url: 'https://a' }, { type: 'WEBHOOK', url: 'https://b' }],
      writes.handlers,
    );

    const cards = () => screen.getAllByTestId('channel-card-webhook');
    expect(cards()).toHaveLength(2);
    expect(within(cards()[0]).getByText('웹훅 주소: https://a')).toBeInTheDocument();
    expect(within(cards()[1]).getByText('웹훅 주소: https://b')).toBeInTheDocument();

    await user.click(within(cards()[0]).getByRole('checkbox'));
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(within(cards()[0]).getByText('웹훅 주소: https://b')).toBeInTheDocument();

    const { channels } = await saveAndGetPayload(user, writes.puts);
    expect(channels.filter((c) => c.type === 'WEBHOOK').map((c) => c.url)).toEqual(['https://b']);
  });
});


// ───────────────────────────── 저장·만들기를 기다리는 동안 입력 잠금 (WD-1936) ─────────────────────────────
describe('저장·만들기를 기다리는 동안 입력 잠금 (WD-1936)', () => {
  // 여기서는 inert 속성으로 판정한다 — 실제 브라우저의 클릭·Tab 차단은 E2E(job-detail.spec.ts)가 본다
  const locked = (el: HTMLElement) => el.closest('[inert]') !== null;
  const panel = (tab: 'overview' | 'monitoring') =>
    document.querySelector('[role="tabpanel"][id$="-content-' + tab + '"]') as HTMLElement;
  const EMAIL_PLACEHOLDER = '이메일 입력 후 Enter';
  const serverError = () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 });

  it('편집 저장 중 개요·모니터링 칸과 취소가 잠기고, 성공하면 읽기 모드로 돌아온다', async () => {
    const put = holdRequest('put', '/proactive/jobs/1', () => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' }));
    const { user } = renderDetail({ handlers: [put.handler] });
    await enterEdit(user);
    expect(locked(nameBox())).toBe(false);

    await user.click(saveButton());

    expect(locked(nameBox())).toBe(true);
    expect(locked(panel('monitoring'))).toBe(true);
    const saving = screen.getByRole('button', { name: '저장 중...' });
    expect(saving).toHaveAttribute('aria-disabled', 'true');
    expect(saving).toHaveFocus();
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    await user.click(cancel);
    expect(nameBox()).toBeInTheDocument();

    put.release();
    await findToast('작업이 저장되었습니다.');
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(document.querySelector('[inert]')).toBeNull();
  });

  it('저장이 실패하면 쓰던 값과 외부 이메일 그대로 풀려 이어서 고칠 수 있다', async () => {
    const put = holdRequest('put', '/proactive/jobs/1', serverError);
    const job = createJob({ id: 1, config: { channels: [{ type: 'EMAIL', recipientUserIds: [], recipientEmails: [] }] } });
    const { user } = renderDetail({ job, handlers: [put.handler] });
    await enterEdit(user);
    await fill(user, nameBox(), '고친 이름');
    await user.type(screen.getByPlaceholderText(EMAIL_PLACEHOLDER), 'boss@example.com');

    await user.click(saveButton());
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(locked(screen.getByPlaceholderText(EMAIL_PLACEHOLDER))).toBe(true);

    put.release();
    await findToast('서버 오류');
    expect(locked(nameBox())).toBe(false);
    expect(nameBox()).toHaveValue('고친 이름');
    expect(screen.getByRole('button', { name: 'boss@example.com 제거' })).toBeInTheDocument();
    await user.type(nameBox(), ' 더');
    expect(nameBox()).toHaveValue('고친 이름 더');
    await user.click(saveButton());
    await waitFor(() => expect(put.calls).toHaveLength(2));
  });

  it('목표 기반 만들기는 양식 이름이 겹쳐 다시 저장하는 사이에도 잠겨 있다', async () => {
    const gate = createGate();
    let templatePosts = 0;
    let namesRead = 0;
    const posts = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(createJob({ id: 99 })));
    const { user, location } = renderNew({
      handlers: [
        posts.handler,
        http.post(PROACTIVE + '/templates/generate', () =>
          HttpResponse.json({
            sections: [{ key: 'summary', type: 'text', label: '핵심 요약', instruction: '요약하세요.', required: true }],
          }),
        ),
        http.post(PROACTIVE + '/templates', () => {
          templatePosts += 1;
          return templatePosts === 1
            ? HttpResponse.json({ status: 409, code: 'DUPLICATE_NAME', message: '이미 있는 양식 이름입니다.' }, { status: 409 })
            : HttpResponse.json(createTemplate({ id: 77 }));
        }),
        // 첫 409 뒤의 이름 목록 조회만 붙잡는다 — 마운트 때의 목록 조회는 그대로 둔다
        http.get(PROACTIVE + '/templates', async () => {
          if (templatePosts > 0) {
            namesRead += 1;
            await gate.promise;
          }
          return HttpResponse.json([]);
        }),
      ],
    });
    await newReady();
    await user.click(modeRadio('goal'));
    await user.type(await screen.findByLabelText('비즈니스 질문'), '지난주 대비 화재 건수 변화는?');
    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
    await waitFor(() => expect(createButton()).toBeEnabled());

    await user.click(createButton());
    await waitFor(() => expect(namesRead).toBeGreaterThan(0));

    expect(locked(nameBox())).toBe(true);
    expect(screen.getByRole('button', { name: '만드는 중...' })).toHaveAttribute('aria-disabled', 'true');

    gate.release();
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/99'));
    expect(posts.calls).toHaveLength(1);
  });

  it('편집 충돌이면 풀리고, 「내 변경으로 덮어쓰기」 동안 다시 잠긴다', async () => {
    const gate = createGate();
    const put = captureRequests('put', '/proactive/jobs/1', async ({ body }) => {
      if ('expectedUpdatedAt' in (body as object)) {
        return HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }, { status: 409 });
      }
      await gate.promise;
      return HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' });
    });
    const { user } = renderDetail({ handlers: [put.handler] });
    await enterEdit(user);
    await user.click(saveButton());
    const dialog = await conflictDialog();
    // 창의 배경 inert 와 가르려고 패널 자신의 속성을 본다
    expect(panel('overview').hasAttribute('inert')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(panel('overview').hasAttribute('inert')).toBe(true);

    gate.release();
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
  });

  it('저장 중 뒤로 가기로 연 이탈 확인 창은 저장이 성공하면 닫힌다', async () => {
    const put = holdRequest('put', '/proactive/jobs/1', () => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' }));
    const { user } = renderDetail({ handlers: [put.handler] });
    await enterEdit(user);
    await fill(user, nameBox(), '고친 이름');
    await user.click(saveButton());
    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await findGuardDialog();

    put.release();
    await findToast('작업이 저장되었습니다.');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '편집' })).toBeInTheDocument();
  });

  it('저장 중 뒤로 가기로 연 이탈 확인 창은 편집 충돌이면 닫히고 충돌 창만 남는다', async () => {
    const put = holdRequest('put', '/proactive/jobs/1', () =>
      HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }, { status: 409 }),
    );
    const { user } = renderDetail({ handlers: [put.handler] });
    await enterEdit(user);
    await fill(user, nameBox(), '고친 이름');
    await user.click(saveButton());
    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await findGuardDialog();

    put.release();
    await conflictDialog();
    // 뒤에 가려진 창은 접근성 트리에서 숨겨지므로 hidden 까지 센다
    expect(screen.getAllByRole('alertdialog', { hidden: true })).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: '작업 이름', hidden: true })).toHaveValue('고친 이름');
  });

  it('만들기 중 잠기고, 실패하면 쓰던 값 그대로 풀린다', async () => {
    const post = holdRequest('post', '/proactive/jobs', serverError);
    const { user } = renderNew({ handlers: [post.handler] });
    await newReady();
    await fillNewRequired(user);

    await user.click(createButton());
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(locked(nameBox())).toBe(true);
    expect(locked(panel('monitoring'))).toBe(true);
    const bottom = within(screen.getByTestId('job-create-bottom-action'));
    expect(bottom.getByRole('button', { name: '취소' })).toHaveAttribute('aria-disabled', 'true');

    post.release();
    await findToast('서버 오류');
    expect(locked(nameBox())).toBe(false);
    expect(nameBox()).toHaveValue('일일 리포트');
    expect(promptBox()).toHaveValue('어제 결과를 요약하세요');
  });
});
