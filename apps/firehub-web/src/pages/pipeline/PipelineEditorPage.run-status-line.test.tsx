/**
 * 개요 실행 상태 줄의 페이지 연결 시험 (WD-1549)
 *
 * 컴포넌트 시험(ExecutionStatusLine.test.tsx)이 보지 못하는 페이지 상태를 본다:
 * liveExecId 는 「실행」 성공 응답의 id 로만 채워지기 때문에, 실행 요청이 실패(403 등)하면
 * 줄이 아예 생기지 않아야 하고(Review Focus 3), 닫은 뒤 다시 실행하면 새 id 로 다시 떠야 한다
 * (Review Focus 4). 문구·배지·링크 같은 줄 자체의 모양은 컴포넌트 시험이 담당한다.
 */
import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import PipelineEditorPage from './PipelineEditorPage';

const API = '/api/v1';

/**
 * 내 권한 조회 응답 — 값은 문자열 배열이다. pipeline:execute 가 있어야 화면이 「실행」 버튼을 그린다(WD-219).
 */
const MY_PERMISSIONS = [
  'pipeline:read',
  'pipeline:write',
  'pipeline:execute',
  'trigger:read',
  'trigger:write',
  'pipeline:delete',
  'trigger:delete',
];

/** 빈 페이지 응답 — 실행 이력·데이터셋 목록 조회가 쓴다 */
const emptyPage = () =>
  HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });

/** 실행 상세 응답 — 라이브 줄(useExecution)이 읽는 최소 형태를 포함한 전체 형상 */
const executionDetail = (id: number, status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED') => ({
  id,
  pipelineId: 1,
  pipelineName: 'QA 파이프라인',
  status,
  executedBy: 'tester',
  stepExecutions: [],
  startedAt: '2026-12-15T01:00:00',
  completedAt: null,
  createdAt: '2026-12-15T01:00:00',
  errorMessage: null,
});

/** 화면이 읽는 조회 API 기본 응답 — 핸들러가 없으면 시험이 실패하므로 페이지가 부르는 조회는 모두 채운다 */
const readHandlers: RequestHandler[] = [
  http.get(`${API}/pipelines/1`, () =>
    HttpResponse.json({
      id: 1,
      name: 'QA 파이프라인',
      description: '',
      isActive: true,
      createdBy: 'tester',
      updatedBy: null,
      steps: [],
      createdAt: '2026-12-13T00:00:00',
      updatedAt: '2026-12-13T00:00:00',
    }),
  ),
  http.get(`${API}/pipelines/1/executions`, () => emptyPage()),
  http.get(`${API}/datasets`, () => emptyPage()),
  http.get(`${API}/pipelines/1/triggers`, () => HttpResponse.json([])),
  http.get(`${API}/auth/me/permissions`, () => HttpResponse.json(MY_PERMISSIONS)),
];

/** 기존 파이프라인 개요 화면(조회모드에서 시작)을 올린다 — 개요 탭이 기본값이라 상태 줄이 그려질 자리다 */
function renderOverview(handlers: RequestHandler[]) {
  return renderScreen(<PipelineEditorPage />, {
    route: '/pipelines/:id',
    path: '/pipelines/1',
    handlers: [...readHandlers, ...handlers],
  });
}

/** 개요의 「실행」 버튼 — 조회·편집 모두에서 보이고(실행 상세에서는 숨김) 이름은 그대로 「실행」이다 */
async function clickExecute(user: UserEvent) {
  await user.click(await screen.findByRole('button', { name: '실행' }));
}

describe('개요 실행 상태 줄 — 페이지 연결 (WD-1549)', () => {
  it('line is not rendered when the execute mutation failed', async () => {
    let executeCalls = 0;
    const { user } = renderOverview([
      http.post(`${API}/pipelines/1/execute`, () => {
        executeCalls += 1;
        return HttpResponse.json({ code: 'FORBIDDEN', message: '실행 권한이 없습니다.' }, { status: 403 });
      }),
    ]);

    await clickExecute(user);
    // 요청이 실제로 나갔는지 먼저 확인 — 뒤의 "줄이 없다" 단언이 실패한 것인지 환경 문제인지 가른다
    await waitFor(() => expect(executeCalls).toBe(1));

    // 성공 응답의 data.id 로만 상태가 채워지므로, 실패면 liveExecId 가 남아 줄이 아예 없어야 한다
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '실행 상태 닫기' })).toBeNull();
      expect(screen.queryByText(/실행 #\d+/)).toBeNull();
    });
  });

  it('dismiss hides the line and the next run shows a new id', async () => {
    let executeCalls = 0;
    const { user } = renderOverview([
      http.post(`${API}/pipelines/1/execute`, () => {
        executeCalls += 1;
        return HttpResponse.json(executionDetail(executeCalls === 1 ? 42 : 43, 'PENDING'));
      }),
      http.get(`${API}/pipelines/1/executions/42`, () => HttpResponse.json(executionDetail(42, 'PENDING'))),
      http.get(`${API}/pipelines/1/executions/43`, () => HttpResponse.json(executionDetail(43, 'PENDING'))),
    ]);

    await clickExecute(user);
    expect(await screen.findByText('실행 #42')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '실행 상태 닫기' })).toBeInTheDocument();

    // 닫기 — liveExecId 가 비워져 줄이 사라지고, 이후 조회도 멈춘다
    await user.click(screen.getByRole('button', { name: '실행 상태 닫기' }));
    await waitFor(() => expect(screen.queryByText(/실행 #\d+/)).toBeNull());

    // 다시 실행하면 이전 안내가 남지 않고 새 id 로 다시 뜬다(Review Focus 4)
    await clickExecute(user);
    expect(await screen.findByText('실행 #43')).toBeInTheDocument();
    await waitFor(() => expect(executeCalls).toBe(2));
  });
});
