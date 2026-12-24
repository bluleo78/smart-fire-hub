/**
 * AI 인사이트 화면 시험 공용 도구(WD-1438) — 스마트 작업·리포트·양식·섹션 트리 화면 시험이 같이 쓴다.
 * 왜 따로 두나: 화면마다 「내 권한」 핸들러와 「라우터·인증·MSW 위에 화면 올리기」가 같은 모양으로 복제되기 쉽다.
 * 핸들러가 없는 요청은 MSW 받이가 시험을 실패시키므로(src/test/msw/server.ts) 화면이 늘 부르는 조회는 여기 한 곳에 모은다.
 * 페이지 모듈은 import 하지 않는다 — 화면은 호출한 시험이 넘긴다(영역이 묶이고 모듈 로딩이 무거워지는 것을 막는다).
 * 요청 붙잡기·「요청 없음」·토스트 단언 같은 범용 도구는 src/test/screenAssertions 에 있다.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import type { AuthContextValue } from '@/hooks/auth-context-value';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import { captureRequests } from '@/test/screenAssertions';

import { createJob, createTemplates } from '../../../e2e/factories/ai-insight.factory';
import { createCronPreview } from '../../../e2e/factories/cron-preview.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate, permissionsHandler } from '../admin/adminShared.test-helpers';

/** API 기본 경로 */
export const API = '/api/v1';

/** 스마트 작업 API 경로 — /api/v1/proactive 아래 */
export const PROACTIVE = `${API}/proactive`;

/** 쓰기 권한 사용자(E2E mockProactivePermissions 기본값과 같다) — 생성·복제·실행·켜기 버튼이 보인다 */
export const PROACTIVE_WRITE = ['proactive:read', 'proactive:write'];
/** 읽기 전용 사용자(E2E mockProactivePermissions({ canWrite: false })) */
export const PROACTIVE_READ_ONLY = ['proactive:read'];
/** 관리자(E2E mockProactiveAdminPermissions) — 「워크스페이스 전체」 탭이 보인다 */
export const PROACTIVE_ADMIN = ['proactive:read', 'proactive:write', 'proactive:admin'];

/**
 * AI 인사이트 화면이 마운트 때마다 읽는 조회 핸들러 — 내 권한. 시험 핸들러는 이 목록보다 앞에 둔다(MSW 는 server.use 순서대로 본다).
 * @param opts.permissions 내 권한 코드 — 기본은 쓰기 권한 사용자
 */
export function aiInsightBaseHandlers(opts: { permissions?: string[] } = {}): RequestHandler[] {
  return [permissionsHandler(opts.permissions ?? PROACTIVE_WRITE)];
}

/**
 * AI 인사이트 화면 하나를 올린다 — 실제 라우터·React Query·MSW 위에서 탭·이동·떠나기 가드까지 본다.
 * @param ui 올릴 화면(시험이 import 한 페이지 요소)
 * @param opts.path 시작 주소(쿼리 포함) — 기본 '/'
 * @param opts.route 주면 `<Route path>` 로 감싼다(useParams 가 필요한 화면)
 * @param opts.handlers 이 시험의 핸들러(기본 조회보다 우선)
 * @param opts.permissions 내 권한 코드 — 기본 쓰기 권한 사용자
 * @param opts.auth 인증 컨텍스트 덮어쓰기
 * @param opts.toastDuration 토스트 표시 시간(ms) — renderScreen 과 같다
 */
export function renderAiInsight(
  ui: ReactElement,
  opts: {
    path?: string;
    route?: string;
    handlers?: RequestHandler[];
    permissions?: string[];
    auth?: Partial<AuthContextValue>;
    toastDuration?: number;
  } = {},
): ScreenResult {
  const { path, route, handlers = [], permissions, auth, toastDuration } = opts;
  return renderScreen(ui, {
    path,
    route,
    auth,
    toastDuration,
    handlers: [...handlers, ...aiInsightBaseHandlers({ permissions })],
  });
}

/**
 * 탭을 마우스로 한 번 누른 것처럼 보낸다(WD-1768).
 * 브라우저는 mousedown 과 focus 를 다시 그리기 전에 이어 보낸다. user.click 은 사이에 화면을 다시 그려 「두 번 이동」 결함을 놓치므로
 * 두 이벤트를 act 하나에 묶는다.
 */
export function pressTabInOneRender(tab: HTMLElement): void {
  act(() => {
    fireEvent.mouseDown(tab);
    tab.focus();
  });
}

/** 이름으로 찾은 탭이 선택될 때까지 기다린다 */
export const expectTabSelected = (name: string) =>
  waitFor(() => expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true'));

/** 브라우저 뒤로 — popstate 로 라우터가 이동한다 */
export async function goBack(): Promise<void> {
  await act(async () => {
    window.history.back();
  });
}

/** 앱 안 이동(히스토리 push) — 토스트는 남는다 */
export async function moveTo(url: string) {
  await act(async () => {
    window.history.pushState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

/** 응답을 release() 를 부를 때까지 붙잡아 두는 요청 핸들러 */
export function holdRequest(method: string, path: string, respond: () => Response) {
  const gate = createGate();
  const request = captureRequests(method, path, async () => {
    await gate.promise;
    return respond();
  });
  return { ...request, release: gate.release };
}

/** 스마트 작업 목록 조회(GET /proactive/jobs)를 돌려주는 핸들러 — 응답은 호출 때마다 respond 가 만든다 */
export function jobsListHandler(respond: () => Response | Promise<Response>): RequestHandler {
  return http.get(`${PROACTIVE}/jobs`, () => respond());
}

/** 고정 배열을 돌려주는 작업 목록 핸들러 */
export function jobsList(jobs: unknown[]): RequestHandler {
  return jobsListHandler(() => HttpResponse.json(jobs));
}

/**
 * 작업 하나의 상세 화면이 마운트 때 읽는 조회 핸들러 — 작업 본문·실행 이력·이상 탐지 이력·양식 목록·데이터셋 목록(양식 선택·메트릭 후보).
 * E2E setupJobDetailMocks 와 같은 값이다.
 * @param jobId 작업 id
 * @param opts.job 작업 본문 — 안 주면 createJob({ id: jobId })
 * @param opts.executions 실행 이력 — 기본 빈 목록
 */
export function jobDetailHandlers(
  jobId: number,
  opts: { job?: ReturnType<typeof createJob>; executions?: unknown[] } = {},
): RequestHandler[] {
  return [
    http.get(`${PROACTIVE}/jobs/${jobId}/executions`, () => HttpResponse.json(opts.executions ?? [])),
    http.get(`${PROACTIVE}/jobs/${jobId}`, () => HttpResponse.json(opts.job ?? createJob({ id: jobId }))),
    http.get(`${PROACTIVE}/jobs/${jobId}/anomaly-events`, () => HttpResponse.json([])),
    http.get(`${PROACTIVE}/templates`, () => HttpResponse.json(createTemplates())),
    http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([]))),
  ];
}

/**
 * jsdom·happy-dom 에 없는 브라우저 API(ResizeObserver·scrollIntoView·포인터 캡처)를 시험마다 스텁하고 끝나면 되돌린다.
 * 왜 필요한가: Radix Select·메뉴와 표의 가로 넘침 감지가 이 API 를 부르는데 시험 환경에는 없다. 파일마다 같은 스텁을 복사하지 않게 한 곳에 둔다.
 * 파일 맨 위나 describe 안에서 한 번 부르면 그 범위의 beforeEach·afterEach 로 걸린다.
 */
export function stubBrowserApis(): void {
  const proto = window.HTMLElement.prototype;
  const originalObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  const originals = {
    scrollIntoView: proto.scrollIntoView,
    hasPointerCapture: proto.hasPointerCapture,
    releasePointerCapture: proto.releasePointerCapture,
  };
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    proto.scrollIntoView = vi.fn();
    proto.hasPointerCapture = vi.fn(() => false);
    proto.releasePointerCapture = vi.fn();
  });
  afterEach(() => {
    // 스텁이 같은 워커의 다른 시험 파일로 새지 않게 원래 값으로 되돌린다(원래 없었으면 지운다)
    if (originalObserver === undefined) delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    else vi.stubGlobal('ResizeObserver', originalObserver);
    Object.assign(proto, originals);
  });
}

/** 양식 자동 생성(POST /templates/generate) 실패 응답 문구 */
export const GENERATE_FAIL_MESSAGE = 'AI 섹션 구성 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.';

/** 양식 자동 생성(WD-455)을 502 로 실패시키는 핸들러 — 새 작업 화면이 고정 4개 구성이 되어 결정적이다 */
export function generateFailsHandler(message: string = GENERATE_FAIL_MESSAGE): RequestHandler {
  return http.post(`${PROACTIVE}/templates/generate`, () => HttpResponse.json({ status: 502, message }, { status: 502 }));
}

/** 새 작업·상세 폼이 마운트 때 읽는 조회 — 양식 목록·작업 목록·데이터셋·사용자·다음 실행 미리보기·수신 가능 사용자 + 양식 자동 생성 실패 */
export function newJobHandlers(): RequestHandler[] {
  return [
    generateFailsHandler(),
    http.get(`${PROACTIVE}/templates`, () => HttpResponse.json(createTemplates())),
    http.get(`${PROACTIVE}/jobs`, () => HttpResponse.json([])),
    http.get(`${PROACTIVE}/jobs/cron-preview`, () => HttpResponse.json(createCronPreview())),
    http.get(`${PROACTIVE}/jobs/recipients`, () => HttpResponse.json([])),
    http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([]))),
    http.get(`${API}/users`, () => HttpResponse.json(createPageResponse([]))),
  ];
}

/** 새 작업 화면의 시작 주소 */
export const NEW_JOB_PATH = '/ai-insights/jobs/new';

/**
 * 새 작업 화면을 올린다 — 기본 조회(newJobHandlers)를 깔아 양식 자동 생성은 502 로 실패한다.
 * @param ui 올릴 화면(ProactiveJobDetailPage 요소 — 페이지 모듈은 시험이 import 한다)
 * @param opts.handlers 이 시험의 핸들러(기본 조회보다 우선)
 * @param opts.path 시작 주소 — 기본 새 작업 화면
 */
export function renderNewJob(ui: ReactElement, opts: { handlers?: RequestHandler[]; path?: string } = {}): ScreenResult {
  return renderAiInsight(ui, {
    path: opts.path ?? NEW_JOB_PATH,
    route: NEW_JOB_PATH,
    handlers: [...(opts.handlers ?? []), ...newJobHandlers()],
  });
}

/** 새 작업 폼 로케이터 — 「만들기」 버튼·작업 이름 칸·직접 프롬프트 칸·모드 라디오(goal=목표 기반, manual=직접) */
export const createButton = () => screen.getByRole('button', { name: '만들기' });
export const nameBox = () => screen.getByRole('textbox', { name: '작업 이름' });
export const promptBox = () => document.getElementById('job-prompt') as HTMLTextAreaElement;
export const modeRadio = (mode: 'goal' | 'manual') => document.getElementById('mode-' + mode) as HTMLElement;
