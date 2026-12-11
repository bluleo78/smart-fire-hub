import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProactiveJob } from '@/api/proactive';
import { proactiveApi } from '@/api/proactive';

import ProactiveJobListPage from './ProactiveJobListPage';

/**
 * WD-1400: 스마트 작업 목록(100행)에서 활성 토글 한 번이 모든 행을 다시 그려 화면이 1.8초 멈췄다.
 * 스위치 렌더를 세어, 토글 한 번에 누른 행의 스위치만 다시 그려지는지 고정한다.
 */

// 스위치가 그려질 때마다 라벨을 기록한다 — 실제 Switch 동작은 그대로 둔다
const renders: string[] = [];
vi.mock('@/components/ui/switch', async () => {
  const actual = await vi.importActual<typeof import('@/components/ui/switch')>('@/components/ui/switch');
  return {
    Switch: (props: React.ComponentProps<typeof actual.Switch>) => {
      renders.push(String((props as Record<string, unknown>)['aria-label']));
      return <actual.Switch {...props} />;
    },
  };
});

vi.mock('@/api/proactive', async () => {
  const actual = await vi.importActual<typeof import('@/api/proactive')>('@/api/proactive');
  return {
    ...actual,
    proactiveApi: {
      ...actual.proactiveApi,
      getJobs: vi.fn(),
      updateJob: vi.fn(),
    },
  };
});

vi.mock('@/hooks/queries/useMyPermissions', () => ({
  useMyPermissions: () => ({
    permissions: new Set(['proactive:write']),
    isLoading: false,
    isOfflinePaused: false,
  }),
}));

/** 100건 목록 — 활성 여부만 override 로 바꾼 새 객체 배열을 만들 수 있게 한다 */
function makeJobs(enabledIds: number[] = []): ProactiveJob[] {
  return Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    userId: 1,
    templateId: null,
    templateName: null,
    name: `작업 ${i + 1}`,
    prompt: '프롬프트',
    cronExpression: '0 0 3 * * *',
    timezone: 'Asia/Seoul',
    enabled: enabledIds.includes(i + 1),
    config: { channels: ['CHAT'] },
    lastExecutedAt: null,
    nextExecuteAt: '2030-01-01T00:00:00',
    createdAt: '2026-12-01T00:00:00',
    updatedAt: '2026-12-01T00:00:00',
    lastExecution: null,
  }));
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ProactiveJobListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

/**
 * 재조회까지 모두 끝나 렌더가 다 모이기를 기다린다 — 고정 시간 대기는 느린 러너에서 렌더보다 먼저 단언할 수 있다
 * @param getJobsCalls - 기다릴 getJobs 호출 횟수(최초 조회 + 토글마다 무효화 재조회)
 */
async function waitSettled(client: QueryClient, getJobsCalls = 2) {
  await waitFor(() => expect(proactiveApi.getJobs).toHaveBeenCalledTimes(getJobsCalls));
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
}

/** 100개 스위치가 다 보일 때까지(점진 공개) 기다린 뒤 렌더 기록을 비운다 */
async function waitAllRowsThenReset() {
  await waitFor(() => expect(screen.getAllByRole('switch')).toHaveLength(100), { timeout: 20_000 });
  renders.length = 0;
}

// 100행 렌더·토글이 병렬 풀 실행(CPU 경합)에선 기본 5초 제한을 넘기므로 넉넉히 둔다 (WD-1400)
const TEST_TIMEOUT = 30_000;

describe('ProactiveJobListPage 행 렌더 (WD-1400)', () => {
  beforeEach(() => {
    // jsdom 에 없는 ResizeObserver 를 표의 가로 넘침 감지 훅(useHorizontalOverflow)용으로 스텁한다
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    renders.length = 0;
    vi.mocked(proactiveApi.updateJob).mockReset();
    vi.mocked(proactiveApi.getJobs).mockReset();
    vi.mocked(proactiveApi.updateJob).mockResolvedValue({ data: { updatedAt: '2026-12-11T00:00:00' } } as never);
  });

  // 스텁한 전역(ResizeObserver)이 같은 워커의 다른 테스트 파일로 새지 않게 되돌린다
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('활성 토글 한 번은 누른 행의 스위치만 다시 그린다 (WD-1400)', async () => {
    // 재조회는 서버에 저장된 값(1번 켜짐)을 돌려준다 — 바뀌지 않은 행은 구조 공유로 같은 참조가 된다
    vi.mocked(proactiveApi.getJobs)
      .mockResolvedValueOnce({ data: makeJobs() } as never)
      .mockResolvedValue({ data: makeJobs([1]) } as never);
    const client = renderPage();
    await waitAllRowsThenReset();

    await userEvent.click(screen.getByRole('switch', { name: '작업 1 활성화' }));

    await waitFor(() => expect(proactiveApi.updateJob).toHaveBeenCalledTimes(1));
    expect(proactiveApi.updateJob).toHaveBeenCalledWith(1, { enabled: true });
    // 토글 뒤 무효화 재조회(두 번째 getJobs)까지 끝나야 모든 렌더가 모인다
    await waitSettled(client);

    expect(screen.getByRole('switch', { name: '작업 1 활성화' })).toBeChecked();
    expect([...new Set(renders)]).toEqual(['작업 1 활성화']);
  }, TEST_TIMEOUT);

  it('앞 요청이 끝나기 전에 다른 행을 토글해 두 요청이 겹쳐도 그 두 행의 스위치만 다시 그린다 (WD-1400)', async () => {
    // 재조회는 토글할 때마다 서버에 저장된 값을 새 객체 배열로 돌려준다 — 구조 공유로 바뀌지 않은 98행은 같은 참조가 된다
    vi.mocked(proactiveApi.getJobs)
      .mockResolvedValueOnce({ data: makeJobs() } as never)
      .mockResolvedValueOnce({ data: makeJobs([1]) } as never)
      .mockResolvedValue({ data: makeJobs([1, 2]) } as never);
    const client = renderPage();
    await waitAllRowsThenReset();

    // 1번 요청을 붙잡아 2번 클릭 시점에 두 요청이 실제로 겹치게 한다
    let releaseFirst: () => void = () => {};
    vi.mocked(proactiveApi.updateJob).mockReset();
    vi.mocked(proactiveApi.updateJob)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirst = () => resolve({ data: { updatedAt: '2026-12-11T00:00:00' } } as never);
          }),
      )
      .mockResolvedValue({ data: { updatedAt: '2026-12-11T00:00:00' } } as never);

    await userEvent.click(screen.getByRole('switch', { name: '작업 1 활성화' }));
    await userEvent.click(screen.getByRole('switch', { name: '작업 2 활성화' }));

    // 겹친 상태 — 두 요청이 나갔고 1번은 아직 응답 전이라 재조회(getJobs 2회째)도 시작 전이어야 한다
    await waitFor(() => expect(proactiveApi.updateJob).toHaveBeenCalledTimes(2));
    expect(proactiveApi.updateJob).toHaveBeenNthCalledWith(1, 1, { enabled: true });
    expect(proactiveApi.updateJob).toHaveBeenNthCalledWith(2, 2, { enabled: true });

    releaseFirst();
    // 최초 1 + 토글 2회 재조회 = 3회, 그리고 두 스위치가 켜진 뒤에 렌더 수를 단언한다
    await waitSettled(client, 3);
    expect(screen.getByRole('switch', { name: '작업 1 활성화' })).toBeChecked();
    expect(screen.getByRole('switch', { name: '작업 2 활성화' })).toBeChecked();
    expect([...new Set(renders)].sort()).toEqual(['작업 1 활성화', '작업 2 활성화']);
  }, TEST_TIMEOUT);
});
