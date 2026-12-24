import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import App from './App';

// 네트워크를 만들지 않는다 — 세션 표식이 없어 로그인 화면이 뜨고, 그 화면의 부트스트랩 조회만 고정한다.
vi.mock('@/api/platform-auth', () => ({
  platformAuthApi: {
    bootstrapStatus: vi.fn().mockResolvedValue({ data: { available: false } }),
  },
}));

/** lazy 로 불러오는 화면의 첫 로드가 느려 첫 findBy* 에 넉넉한 시간을 준다 — 웹 test/renderPage.tsx 의 같은 이름과 같은 값. */
const PAGE_LOAD_TIMEOUT = 20_000;

/** 시험 제한 시간 — 기본 5초면 위의 기다림보다 먼저 끊긴다. 웹 vitest 의 testTimeout 과 같은 값. */
const TEST_TIMEOUT = 30_000;

describe('알림(토스트) 영역 이름 (WD-1884)', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/login');
    // jsdom 에는 matchMedia 가 없다 — next-themes 가 OS 다크 모드를 읽을 때 쓴다.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Toaster 는 Routes 밖에 하나뿐이라 로그인 전·후 화면이 같은 영역을 쓴다. sonner 기본값은 영어 「Notifications alt+T」다.
  it('스크린 리더가 읽는 영역 이름은 한국어다', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('button', { name: '로그인' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /^알림 / })).toBeInTheDocument();
  }, TEST_TIMEOUT);
});
