/** 목표 기반 양식 생성 실패의 사유, 조치, 폴백 저장을 실제 화면과 API 요청으로 확인한다(WD-1539). */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { useGuardedNavigate } from '@/hooks/useGuardedNavigate';
import { createGate } from '@/pages/admin/adminShared.test-helpers';
import { releaseAndProcess } from '@/test/heldReload';
import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';
import { findGuardDialog } from '@/test/screenAssertions';

import { createJob, createTemplate, createTemplates } from '../../../../e2e/factories/ai-insight.factory';
import { createCronPreview } from '../../../../e2e/factories/cron-preview.factory';
import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import { createButton, holdRequest, jobDetailHandlers, nameBox, newJobHandlers, renderAiInsight, stubBrowserApis } from '../aiInsightsTest.test-helpers';
import ProactiveJobDetailPage from '../ProactiveJobDetailPage';

const API = '/api/v1';
const GENERATE_TEMPLATE = `${API}/proactive/templates/generate`;
const QUESTION = '주간 화재 추이는?';
const CREDENTIAL_REASON = 'AI API 키가 설정되지 않았습니다. 관리자 설정에서 API 키를 등록하세요.';
const SECTION_LABELS = ['요약', '상세 분석', '주요 지표', '권고사항'];

stubBrowserApis();

/** 새 작업 화면에서 목표 기반 모드로 들어가 현재 질문으로 첫 생성을 요청한다. */
async function startGeneration(
  handlers: RequestHandler[],
  {
    isAdmin = false,
    settingsPermission = false,
    ui = <ProactiveJobDetailPage />,
    name,
    enter,
  }: {
    isAdmin?: boolean;
    settingsPermission?: boolean;
    ui?: ReactElement;
    name?: string;
    /** 목표 기반을 고르기 전에 새 작업 화면에 다시 들어오는 동작(프리필 등) */
    enter?: (user: ReturnType<typeof renderScreen>['user']) => Promise<void>;
  } = {},
) {
  const view = renderScreen(ui, {
    path: '/ai-insights/jobs/new',
    route: '/ai-insights/jobs/:id',
    auth: { isAdmin },
    handlers: [
      ...authHandlers({
        permissions: ['proactive:read', 'proactive:write', ...(settingsPermission ? ['security:settings'] : [])],
      }),
      http.get(`${API}/proactive/templates`, () => HttpResponse.json(createTemplates())),
      http.get(`${API}/proactive/jobs`, () => HttpResponse.json([])),
      http.get(`${API}/proactive/jobs/cron-preview`, () => HttpResponse.json(createCronPreview())),
      http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([]))),
      ...handlers,
    ],
  });
  await enter?.(view.user);
  await view.user.click(await screen.findByRole('radio', { name: '목표 기반' }));
  // 생성 전에 직접 쓴 작업 이름 — 주어진 경우만
  if (name) await view.user.type(screen.getByRole('textbox', { name: '작업 이름' }), name);
  await view.user.type(screen.getByRole('textbox', { name: '비즈니스 질문' }), QUESTION);
  await view.user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
  return view;
}

/** 만들기가 보낸 양식·작업 payload 를 모으고, 만든 뒤 옮겨 가는 상세 조회에 답한다. */
function captureCreate() {
  const templates: unknown[] = [];
  const jobs: unknown[] = [];
  const job = createJob({ id: 98 });
  const handlers = [
    http.post(`${API}/proactive/templates`, async ({ request }) => {
      templates.push(await request.json());
      return HttpResponse.json(createTemplate({ id: 77 }), { status: 201 });
    }),
    http.post(`${API}/proactive/jobs`, async ({ request }) => {
      jobs.push(await request.json());
      return HttpResponse.json(job, { status: 201 });
    }),
    ...jobDetailHandlers(job.id, { job }),
  ];
  return { templates, jobs, handlers };
}

/** 자격증명 미설정 응답으로 각 권한에 맞는 조치를 확인한다. */
const missingCredentials = http.post(GENERATE_TEMPLATE, () =>
  HttpResponse.json({ message: CREDENTIAL_REASON }, { status: 409 }),
);

describe('JobOverviewTab 목표 기반 양식 생성 실패 (WD-1539)', () => {
  it('관리자에게는 자격증명 미설정 사유와 설정 링크를 제공한다', async () => {
    await startGeneration([missingCredentials], { isAdmin: true });

    expect(await screen.findByText(CREDENTIAL_REASON)).toBeVisible();
    expect(screen.getByRole('link', { name: '관리자 설정' })).toHaveAttribute('href', '/admin/settings');
    expect(screen.queryByRole('button', { name: '다시 생성' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '리포트 양식 자동 생성' })).not.toBeInTheDocument();
  });

  it('보안 설정 권한이 있는 일반 사용자에게는 관리자에게 자격증명 설정을 요청하도록 안내한다', async () => {
    await startGeneration([missingCredentials], { settingsPermission: true });

    expect(await screen.findByText(CREDENTIAL_REASON)).toBeVisible();
    expect(screen.queryByRole('link', { name: '관리자 설정' })).not.toBeInTheDocument();
    expect(screen.getByText(/관리자에게.*요청/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '다시 생성' })).not.toBeInTheDocument();
  });

  it('설정 권한이 없으면 관리자에게 요청하도록 안내하고 기본 네 섹션으로 작업을 만들 수 있다', async () => {
    let templatePayload: unknown;
    let jobPayload: unknown;
    const template = createTemplate({ id: 77 });
    const job = createJob({ id: 98, templateId: template.id });
    const { user } = await startGeneration([
      missingCredentials,
      http.post(`${API}/proactive/templates`, async ({ request }) => {
        templatePayload = await request.json();
        return HttpResponse.json(template, { status: 201 });
      }),
      http.post(`${API}/proactive/jobs`, async ({ request }) => {
        jobPayload = await request.json();
        return HttpResponse.json(job, { status: 201 });
      }),
      http.get(`${API}/proactive/jobs/${job.id}`, () => HttpResponse.json(job)),
      http.get(`${API}/proactive/jobs/${job.id}/executions`, () => HttpResponse.json([])),
      http.get(`${API}/proactive/jobs/${job.id}/anomaly-events`, () => HttpResponse.json([])),
    ]);

    expect(await screen.findByText(CREDENTIAL_REASON)).toBeVisible();
    expect(screen.getByText(/관리자에게.*요청/)).toBeVisible();
    expect(screen.queryByRole('link', { name: '관리자 설정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 생성' })).not.toBeInTheDocument();
    for (const label of SECTION_LABELS) {
      expect(screen.getByText(label, { exact: true })).toBeVisible();
    }

    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(jobPayload).toMatchObject({ prompt: QUESTION, templateId: 77 }));
    expect(templatePayload).toMatchObject({
      sections: [
        { key: 'summary', label: '요약' },
        { key: 'analysis', label: '상세 분석' },
        { key: 'metrics', label: '주요 지표' },
        { key: 'recommendation', label: '권고사항' },
      ],
    });
  });

  it('양식을 다시 생성하는 동안에는 「만들기」가 막히고, 끝나면 새 구성으로 만들어진다 (WD-1936)', async () => {
    const gate = createGate();
    let generated = 0;
    let templatePayload: unknown;
    const section = (label: string) => ({ key: 'summary', type: 'text', label, instruction: '요약하세요.', required: true });
    const { user } = await startGeneration([
      http.post(GENERATE_TEMPLATE, async () => {
        generated += 1;
        if (generated === 1) return HttpResponse.json({ sections: [section('앞 구성')] });
        await gate.promise;
        return HttpResponse.json({ sections: [section('새 구성')] });
      }),
      http.post(`${API}/proactive/templates`, async ({ request }) => {
        templatePayload = await request.json();
        // 저장된 구성만 보면 되므로 작업 만들기까지 가지 않게 막는다
        return HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 });
      }),
    ]);
    const create = screen.getByRole('button', { name: '만들기' });
    await waitFor(() => expect(create).toBeEnabled());

    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
    await waitFor(() => expect(create).toBeDisabled());

    gate.release();
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);
    await waitFor(() => expect(templatePayload).toMatchObject({ sections: [{ label: '새 구성' }] }));
  });

  it('질문을 수정하면 이전 오류와 기본 구성을 지우고 수정한 질문으로 생성할 수 있다', async () => {
    const revisedQuestion = '월간 화재 추이는?';
    const requests: unknown[] = [];
    const { user } = await startGeneration([
      http.post(GENERATE_TEMPLATE, async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({ message: CREDENTIAL_REASON }, { status: 409 });
      }),
    ], { isAdmin: true });
    expect(await screen.findByText(CREDENTIAL_REASON)).toBeVisible();
    expect(screen.getByRole('link', { name: '관리자 설정' })).toBeVisible();

    const questionInput = screen.getByRole('textbox', { name: '비즈니스 질문' });
    await user.clear(questionInput);
    await user.type(questionInput, revisedQuestion);

    expect(screen.queryByText(CREDENTIAL_REASON)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '관리자 설정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '자동 생성된 리포트 양식 (4개 섹션)' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '만들기' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));

    expect(await screen.findByText(CREDENTIAL_REASON)).toBeVisible();
    expect(requests).toEqual([{ question: QUESTION }, { question: revisedQuestion }]);
  });

  it('일시 오류에서 다시 생성하면 현재 질문을 다시 보내고 최신 실패 사유를 표시한다', async () => {
    const firstReason = 'AI 서비스가 잠시 요청을 처리할 수 없습니다.';
    const secondReason = 'AI 서비스 응답 시간이 초과되었습니다.';
    const requests: unknown[] = [];
    const { user } = await startGeneration([
      http.post(GENERATE_TEMPLATE, async ({ request }) => {
        requests.push(await request.json());
        return requests.length === 1
          ? HttpResponse.json({ message: firstReason }, { status: 503 })
          : HttpResponse.json({ message: secondReason }, { status: 504 });
      }),
    ]);

    expect(await screen.findByText(firstReason)).toBeVisible();
    expect(requests).toEqual([{ question: QUESTION }]);
    expect(screen.queryByRole('button', { name: '리포트 양식 자동 생성' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '다시 생성' }));

    expect(await screen.findByText(secondReason)).toBeVisible();
    expect(screen.queryByText(firstReason)).not.toBeInTheDocument();
    expect(requests).toEqual([{ question: QUESTION }, { question: QUESTION }]);
    for (const label of SECTION_LABELS) {
      expect(screen.getByText(label, { exact: true })).toBeVisible();
    }
  });
});

describe('목표 기반 양식 생성 — 탭 왕복 (WD-1942)', () => {
  const GENERATED_LABEL = '생성된 구성';
  const sections = [{ key: 'summary', type: 'text', label: GENERATED_LABEL, instruction: '요약하세요.', required: true }];

  /** 생성 응답을 붙잡는다 — 생성 중의 탭 전환·이동을 만든다. releaseLate 는 늦은 응답을 풀고 화면이 처리할 때까지 기다린다. */
  function holdGeneration() {
    const { handler, release } = holdRequest('POST', '/proactive/templates/generate', () => HttpResponse.json({ sections }));
    return { handler, release, releaseLate: () => releaseAndProcess(release, 'POST', '/proactive/templates/generate') };
  }

  /** 모니터링 탭에 갔다가 개요 탭으로 돌아온다. */
  async function roundTrip(user: Awaited<ReturnType<typeof startGeneration>>['user']) {
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await user.click(screen.getByRole('tab', { name: '개요' }));
  }

  it('생성 중 모니터링 탭에 갔다 와도 목표 기반·질문이 남고, 끝나면 구성이 보인다', async () => {
    const generation = holdGeneration();
    const { user } = await startGeneration([generation.handler]);

    await roundTrip(user);
    expect(screen.getByRole('radio', { name: '목표 기반' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: '비즈니스 질문' })).toHaveValue(QUESTION);
    expect(screen.getByRole('button', { name: '생성 중...' })).toBeInTheDocument();

    generation.release();
    expect(await screen.findByText(GENERATED_LABEL)).toBeVisible();
  });

  it('생성 중 탭을 오간 뒤 직접 설정으로 바꿔 쓴 프롬프트는 늦은 응답에 바뀌지 않고 양식도 붙지 않는다', async () => {
    const generation = holdGeneration();
    const created = captureCreate();
    const { user } = await startGeneration([generation.handler, ...created.handlers]);

    await roundTrip(user);
    await user.click(screen.getByRole('radio', { name: '직접 설정' }));
    const prompt = await screen.findByRole('textbox', { name: '분석 프롬프트' });
    const name = nameBox();
    await user.type(prompt, '직접 쓴 프롬프트');
    await user.type(name, '직접 쓴 이름');

    await generation.releaseLate();
    expect(prompt).toHaveValue('직접 쓴 프롬프트');
    expect(name).toHaveValue('직접 쓴 이름');

    const create = createButton();
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);
    await waitFor(() => expect(created.jobs).toHaveLength(1));
    expect(created.jobs[0]).toMatchObject({ name: '직접 쓴 이름', prompt: '직접 쓴 프롬프트' });
    expect((created.jobs[0] as { templateId?: number | null }).templateId ?? null).toBeNull();
    expect(created.templates).toHaveLength(0);
  });

  it('생성이 끝난 뒤 모니터링 탭에서 바로 만들어도 화면의 구성·질문으로 만들어진다', async () => {
    const created = captureCreate();
    const { user } = await startGeneration([
      http.post(GENERATE_TEMPLATE, () => HttpResponse.json({ sections })),
      ...created.handlers,
    ]);
    expect(await screen.findByText(GENERATED_LABEL)).toBeVisible();

    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    const create = createButton();
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);

    await waitFor(() => expect(created.jobs).toHaveLength(1));
    expect(created.templates[0]).toMatchObject({ sections: [{ label: GENERATED_LABEL }] });
    expect(created.jobs[0]).toMatchObject({ prompt: QUESTION, templateId: 77 });
  });

  it('프리필로 들어온 새 작업도 탭을 오간 뒤 화면의 이름·프롬프트·구성으로 만들어진다', async () => {
    const created = captureCreate();
    // AI 리포트 위젯 「저장」처럼 이동 state 에 프리필을 실어 새 작업에 들어간다
    const prefill = { name: '리포트 제목', prompt: '리포트 질문' };
    const { user } = await startGeneration(
      [http.post(GENERATE_TEMPLATE, () => HttpResponse.json({ sections })), ...created.handlers],
      {
        ui: (
          <>
            <Link to="/ai-insights/jobs/new" replace state={prefill}>프리필 링크</Link>
            <ProactiveJobDetailPage />
          </>
        ),
        enter: async (u) => {
          await u.click(await screen.findByRole('link', { name: '프리필 링크' }));
          await waitFor(() => expect(nameBox()).toHaveValue(prefill.name));
        },
      },
    );
    expect(await screen.findByText(GENERATED_LABEL)).toBeVisible();
    const name = nameBox();
    await user.clear(name);
    await user.type(name, '고친 이름');

    await roundTrip(user);
    expect(nameBox()).toHaveValue('고친 이름');
    const create = createButton();
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);

    await waitFor(() => expect(created.jobs).toHaveLength(1));
    expect(created.templates[0]).toMatchObject({ sections: [{ label: GENERATED_LABEL }] });
    expect(created.jobs[0]).toMatchObject({ name: '고친 이름', prompt: QUESTION, templateId: 77 });
  });

  it('생성 중 모니터링 탭에서 다른 프리필로 다시 들어오면 앞 목표·생성이 남지 않고 프리필 그대로다', async () => {
    const generation = holdGeneration();
    // AI 챗 옆 패널의 리포트 「저장」 — 새 작업 화면에 머문 채 같은 주소로 다시 들어온다. 쓰던 초안이 있어 확인을 거친다
    const prefill = { name: '리포트 제목', prompt: '리포트 질문' };
    const SaveReport = () => {
      const go = useGuardedNavigate();
      return <button onClick={() => go('/ai-insights/jobs/new', prefill)}>리포트 저장</button>;
    };
    const { user } = await startGeneration([generation.handler], {
      ui: (
        <>
          <SaveReport />
          <ProactiveJobDetailPage />
        </>
      ),
    });
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await user.click(screen.getByRole('button', { name: '리포트 저장' }));
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(screen.getByRole('radio', { name: '직접 설정' })).toBeChecked());
    await generation.releaseLate();
    expect(screen.getByRole('textbox', { name: '분석 프롬프트' })).toHaveValue(prefill.prompt);
    expect(nameBox()).toHaveValue(prefill.name);
  });

  it('생성 중 기존 작업으로 옮겨 가면 늦은 응답이 그 작업의 편집 칸을 바꾸지 않는다', async () => {
    const generation = holdGeneration();
    const job = createJob({ id: 5, name: '기존 작업', prompt: '기존 프롬프트' });
    // 새 작업과 상세가 같은 라우트 요소라 링크 이동에도 페이지(와 폼)는 재마운트되지 않는다
    const { user } = await startGeneration([generation.handler, ...jobDetailHandlers(job.id, { job })], {
      ui: (
        <>
          <Link to="/ai-insights/jobs/5">기존 작업 링크</Link>
          <ProactiveJobDetailPage />
        </>
      ),
    });

    await user.click(screen.getByRole('link', { name: '기존 작업 링크' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    const prompt = screen.getByRole('textbox', { name: '분석 프롬프트' });
    expect(prompt).toHaveValue('기존 프롬프트');

    await generation.releaseLate();
    expect(prompt).toHaveValue('기존 프롬프트');
    expect(nameBox()).toHaveValue('기존 작업');
  });

  it('기존 작업 편집에서는 모니터링 탭으로 가면 개요 칸이 내려간다', async () => {
    const { user } = renderAiInsight(<ProactiveJobDetailPage />, {
      path: '/ai-insights/jobs/5',
      route: '/ai-insights/jobs/:id',
      handlers: [...jobDetailHandlers(5), ...newJobHandlers()],
    });
    await user.click(await screen.findByRole('button', { name: '편집' }));
    expect(nameBox()).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    expect(screen.queryByRole('textbox', { name: '작업 이름' })).not.toBeInTheDocument();
  });
});

describe('목표 기반 양식 생성 — 자동 이름 (WD-1942)', () => {
  const NEXT_QUESTION = '월간 화재 추이는?';

  /** 질문을 구성 이름에 실어 돌려준다 — 어느 질문의 응답이 화면에 반영됐는지 가린다. */
  const generateByQuestion = http.post(GENERATE_TEMPLATE, async ({ request }) => {
    const { question } = (await request.json()) as { question: string };
    return HttpResponse.json({
      sections: [{ key: 'summary', type: 'text', label: `구성: ${question}`, instruction: '요약하세요.', required: true }],
    });
  });

  /** 첫 생성이 끝난 화면과 작업 이름 칸을 돌려준다. */
  async function generateFirst(handlers: RequestHandler[] = [], name?: string) {
    const { user } = await startGeneration([generateByQuestion, ...handlers], { name });
    expect(await screen.findByText(`구성: ${QUESTION}`)).toBeVisible();
    return { user, nameInput: nameBox() };
  }

  /** 질문을 바꿔 다시 생성하고, 그 응답이 화면에 반영될 때까지 기다린다. */
  async function regenerate(user: Awaited<ReturnType<typeof startGeneration>>['user']) {
    const question = screen.getByRole('textbox', { name: '비즈니스 질문' });
    await user.clear(question);
    await user.type(question, NEXT_QUESTION);
    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
    expect(await screen.findByText(`구성: ${NEXT_QUESTION}`)).toBeVisible();
  }

  it('질문을 바꿔 다시 생성하면 자동으로 채운 이름이 새 질문을 따르고 그 이름으로 만들어진다', async () => {
    const created = captureCreate();
    const { user, nameInput } = await generateFirst(created.handlers);
    expect(nameInput).toHaveValue(QUESTION);

    await regenerate(user);
    expect(nameInput).toHaveValue(NEXT_QUESTION);

    const create = createButton();
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);
    await waitFor(() => expect(created.jobs).toHaveLength(1));
    expect(created.jobs[0]).toMatchObject({ name: NEXT_QUESTION, prompt: NEXT_QUESTION });
  });

  it('자동 이름을 고쳤으면 다시 생성해도 그대로다', async () => {
    const { user, nameInput } = await generateFirst();
    await user.clear(nameInput);
    await user.type(nameInput, '고친 이름');

    await regenerate(user);
    expect(nameInput).toHaveValue('고친 이름');
  });

  it('자동 이름을 고쳤다가 같은 글자로 되돌려도 직접 쓴 이름으로 본다', async () => {
    const { user, nameInput } = await generateFirst();
    await user.type(nameInput, '!{Backspace}');
    expect(nameInput).toHaveValue(QUESTION);

    await regenerate(user);
    expect(nameInput).toHaveValue(QUESTION);
  });

  it('생성 전에 직접 쓴 이름은 바뀌지 않는다', async () => {
    const { user, nameInput } = await generateFirst([], '직접 쓴 이름');
    expect(nameInput).toHaveValue('직접 쓴 이름');

    await regenerate(user);
    expect(nameInput).toHaveValue('직접 쓴 이름');
  });

  it('자동 이름을 지우고 다시 생성하면 새 질문의 이름이 들어간다', async () => {
    const { user, nameInput } = await generateFirst();
    await user.clear(nameInput);

    await regenerate(user);
    expect(nameInput).toHaveValue(NEXT_QUESTION);
  });
});
