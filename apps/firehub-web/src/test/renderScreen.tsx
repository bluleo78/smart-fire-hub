/* eslint-disable react-refresh/only-export-components -- 시험 도구 파일이라 빠른 새로고침과 무관 */
/**
 * 화면 단위 렌더 헬퍼(WD-1429) — 한 화면(컴포넌트)을 실제 라우터·React Query·MSW 위에 올린다.
 * 앱 셸(사이드바 등)은 올리지 않는다. 셸까지 필요하면 renderPage 를 쓴다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { RequestHandler } from 'msw';
import { type ReactElement, useEffect } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';

import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AuthContext, type AuthContextValue } from '@/hooks/auth-context-value';

import { server, startMswServer, trackQueryClient } from './msw/server';
import { testAuthValue } from './testAuthValue';

/**
 * 두 헬퍼 공통 QueryClient — main.tsx 의 재시도 규칙은 시험하지 않으므로 재시도를 끈다.
 * 만들면서 MSW 서버에 등록해, 테스트가 끝날 때 진행 중 쿼리를 settle() 이 끝내게 한다(WD-1429 리뷰 후속).
 */
export function createTestQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false },
      mutations: { retry: false, networkMode: 'always' },
    },
  });
  trackQueryClient(client);
  return client;
}

/** 라우터 안의 현재 주소를 콜백으로 알린다 — 시험이 location() 으로 읽는다. */
function LocationProbe({ onChange }: { onChange: (loc: string) => void }) {
  const loc = useLocation();
  useEffect(() => {
    onChange(loc.pathname + loc.search);
  }, [loc, onChange]);
  return null;
}

export type ScreenResult = RenderResult & {
  user: UserEvent;
  queryClient: QueryClient;
  location: () => string;
};

/**
 * 두 헬퍼(renderScreen·renderPage) 공통 마운트 — MSW 시작·핸들러 등록·시작 주소·QueryClient·render·user 조립을 한 번만 적는다.
 * location 은 헬퍼마다 읽는 방법이 달라(라우터 안 훅 vs 브라우저 주소) 호출한 쪽이 붙인다.
 * @param tree QueryClientProvider 안쪽에 올릴 트리
 * @param path 시작 주소(history 에 심는다)
 * @param handlers 이 시험의 MSW 핸들러(서버 기본 핸들러보다 우선)
 */
export function mountWithQueryClient(
  tree: ReactElement,
  path: string,
  handlers: RequestHandler[],
): RenderResult & { user: UserEvent; queryClient: QueryClient } {
  startMswServer();
  server.use(...handlers);
  window.history.replaceState(null, '', path);
  const queryClient = createTestQueryClient();
  const view = render(<QueryClientProvider client={queryClient}>{tree}</QueryClientProvider>);
  return { ...view, user: userEvent.setup(), queryClient };
}

/**
 * @param opts.path 시작 주소(기본 '/')
 * @param opts.route 주면 ui 를 `<Routes><Route path={route} element={ui}/></Routes>` 로 감싼다(useParams 가 필요한 화면)
 * @param opts.handlers 이 시험의 MSW 핸들러(서버 기본 핸들러보다 우선)
 * @param opts.auth testAuthValue 를 덮어쓸 필드
 */
export function renderScreen(
  ui: ReactElement,
  opts: { path?: string; route?: string; handlers?: RequestHandler[]; auth?: Partial<AuthContextValue> } = {},
): ScreenResult {
  const { path = '/', route, handlers = [], auth } = opts;
  const current = { value: path };
  const view = mountWithQueryClient(
    <AuthContext.Provider value={{ ...testAuthValue, ...auth }}>
      <BrowserRouter>
        <TooltipProvider delayDuration={0}>
          {route === undefined ? ui : <Routes><Route path={route} element={ui} /></Routes>}
          <LocationProbe onChange={(l) => { current.value = l; }} />
          <Toaster richColors />
        </TooltipProvider>
      </BrowserRouter>
    </AuthContext.Provider>,
    path,
    handlers,
  );
  return { ...view, location: () => current.value };
}
