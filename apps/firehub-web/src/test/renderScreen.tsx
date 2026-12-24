/**
 * 화면 단위 렌더 헬퍼(WD-1429) — 한 화면(컴포넌트)을 실제 라우터·React Query·MSW 위에 올린다.
 * 앱 셸(사이드바 등)은 올리지 않는다. 셸까지 필요하면 renderPage 를 쓴다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { RequestHandler } from 'msw';
import type { ReactElement } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AuthContext, type AuthContextValue } from '@/hooks/auth-context-value';
import { APP_QUERY_DEFAULTS } from '@/lib/query-client';

import { server, startMswServer, trackQueryClient } from './msw/server';
import { testAuthValue } from './testAuthValue';

/**
 * 두 헬퍼 공통 QueryClient — 앱과 같은 기본값(lib/query-client.ts)을 쓰되, 재시도 규칙은 시험하지 않으므로 조회 재시도만 끈다
 * (mutation 은 원래 재시도하지 않는다). mutation 기본값이 앱과 같아야 오프라인 결함이 시험에 드러난다 (WD-1901).
 * 만들면서 MSW 서버에 등록해, 테스트가 끝날 때 진행 중 쿼리를 settle() 이 끝내게 한다(WD-1429 리뷰 후속).
 */
export function createTestQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { ...APP_QUERY_DEFAULTS.queries, retry: false },
      mutations: APP_QUERY_DEFAULTS.mutations,
    },
  });
  trackQueryClient(client);
  return client;
}

export type ScreenResult = RenderResult & {
  user: UserEvent;
  queryClient: QueryClient;
  /**
   * 지금 브라우저 주소(pathname+search) — navigate 직후 렌더 전에도 새 주소를 돌려준다(WD-1659).
   * 주소가 바뀌었다고 새 화면이 그려졌다는 뜻은 아니다 — 이동 뒤 화면을 볼 때는 findBy* 로 기다린다
   * (renderPage 와 같은 규칙. waitFor 는 끝날 때 한 번 더 큐를 비워 대개 렌더도 끝나 있지만 그것에 기대지 않는다).
   */
  location: () => string;
};

/**
 * 두 헬퍼(renderScreen·renderPage) 공통 마운트 — MSW 시작·핸들러 등록·시작 주소·QueryClient·render·user·location 조립을 한 번만 적는다.
 * location 을 여기서 한 번만 붙여 두 헬퍼의 주소 읽기가 다시 갈라지지 않게 한다(WD-1659 — renderScreen 만 effect 로 늦게 적어 흔들렸다).
 * @param tree QueryClientProvider 안쪽에 올릴 트리
 * @param path 시작 주소(history 에 심는다)
 * @param handlers 이 시험의 MSW 핸들러(서버 기본 핸들러보다 우선)
 */
export function mountWithQueryClient(tree: ReactElement, path: string, handlers: RequestHandler[]): ScreenResult {
  startMswServer();
  server.use(...handlers);
  window.history.replaceState(null, '', path);
  const queryClient = createTestQueryClient();
  const view = render(<QueryClientProvider client={queryClient}>{tree}</QueryClientProvider>);
  return {
    ...view,
    user: userEvent.setup(),
    queryClient,
    // 두 헬퍼 모두 BrowserRouter 라 navigate 때 history(window.location)가 동기로 바뀐다 — 렌더·effect 를 기다리지 않고 바로 읽는다.
    location: () => window.location.pathname + window.location.search,
  };
}

/**
 * @param opts.path 시작 주소(기본 '/')
 * @param opts.route 주면 ui 를 `<Routes><Route path={route} element={ui}/></Routes>` 로 감싼다(useParams 가 필요한 화면)
 * @param opts.handlers 이 시험의 MSW 핸들러(서버 기본 핸들러보다 우선)
 * @param opts.auth testAuthValue 를 덮어쓸 필드
 * @param opts.toastDuration 토스트 표시 시간(ms) — 안 주면 앱과 같은 sonner 기본(약 4초). 토스트를 띄워 두고 여러 동작을 한 뒤
 *   누르는 시험은 Infinity 를 줘, 느린 실행에서 토스트가 먼저 사라져 흔들리지 않게 한다(WD-1799 리뷰 후속)
 */
export function renderScreen(
  ui: ReactElement,
  opts: {
    path?: string;
    route?: string;
    handlers?: RequestHandler[];
    auth?: Partial<AuthContextValue>;
    toastDuration?: number;
  } = {},
): ScreenResult {
  const { path = '/', route, handlers = [], auth, toastDuration } = opts;
  return mountWithQueryClient(
    <AuthContext.Provider value={{ ...testAuthValue, ...auth }}>
      <BrowserRouter>
        <TooltipProvider delayDuration={0}>
          {route === undefined ? ui : <Routes><Route path={route} element={ui} /></Routes>}
          {/* App.tsx 의 Toaster 와 같은 설정으로 둔다 */}
          <Toaster richColors containerAriaLabel="알림" duration={toastDuration} toastOptions={{ closeButtonAriaLabel: '알림 닫기' }} />
        </TooltipProvider>
      </BrowserRouter>
    </AuthContext.Provider>,
    path,
    handlers,
  );
}
