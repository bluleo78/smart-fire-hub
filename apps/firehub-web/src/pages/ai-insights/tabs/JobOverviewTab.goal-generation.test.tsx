/** 목표 기반 양식 생성 실패의 사유, 조치, 폴백 저장을 실제 화면과 API 요청으로 확인한다(WD-1539). */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createGate } from '@/pages/admin/adminShared.test-helpers';
import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import { createJob, createTemplate, createTemplates } from '../../../../e2e/factories/ai-insight.factory';
import { createCronPreview } from '../../../../e2e/factories/cron-preview.factory';
import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import ProactiveJobDetailPage from '../ProactiveJobDetailPage';

const API = '/api/v1';
const GENERATE_TEMPLATE = `${API}/proactive/templates/generate`;
const QUESTION = '주간 화재 추이는?';
const CREDENTIAL_REASON = 'AI API 키가 설정되지 않았습니다. 관리자 설정에서 API 키를 등록하세요.';
const SECTION_LABELS = ['요약', '상세 분석', '주요 지표', '권고사항'];

/** 새 작업 화면에서 목표 기반 모드로 들어가 현재 질문으로 첫 생성을 요청한다. */
async function startGeneration(
  handlers: RequestHandler[],
  { isAdmin = false, settingsPermission = false } = {},
) {
  const view = renderScreen(<ProactiveJobDetailPage />, {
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
  await view.user.click(await screen.findByRole('radio', { name: '목표 기반' }));
  await view.user.type(screen.getByRole('textbox', { name: '비즈니스 질문' }), QUESTION);
  await view.user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
  return view;
}

/** 자격증명 미설정 응답으로 각 권한에 맞는 조치를 확인한다. */
const missingCredentials = http.post(GENERATE_TEMPLATE, () =>
  HttpResponse.json({ message: CREDENTIAL_REASON }, { status: 409 }),
);

describe('JobOverviewTab 목표 기반 양식 생성 실패 (WD-1539)', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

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
