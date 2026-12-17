import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProactiveJob } from '@/api/proactive';
import { proactiveApi } from '@/api/proactive';
import { server } from '@/test/msw/server';

import { advance, fakeIntervals } from '../pipeline/pipelineTest.test-helpers';
import ProactiveJobListPage from './ProactiveJobListPage';

/**
 * 스마트 작업 목록(ProactiveJobListPage) 화면 시험.
 * - WD-1400: 100행 목록에서 활성 토글 한 번이 모든 행을 다시 그려 화면이 1.8초 멈췄다 — 스위치 렌더를 세어 고정한다.
 * - WD-1422: 캐시된 빈 목록([]) 위 재조회가 실패하면 빈 상태가 오류 가리개가 된다 — MSW 핸들러로 응답을 바꿔 가린다.
 */

const API = '/api/v1';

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
      // getJobs 만 진짜 구현(axios → MSW)을 기본값으로 남긴다 — 목 서버(MSW 핸들러)로 응답을 주는 시험(WD-1422 재조회)
      // 가 모듈 목에 막혀 요청이 아예 나가지 않기 때문이다. 그 밖의 시험은 mockResolvedValue 로 그대로 덮어쓴다.
      getJobs: vi.fn(() => actual.proactiveApi.getJobs()),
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

/**
 * 캐시된 빈 목록([]) 위 재조회 실패 (WD-1422 반려 지적 ③) — 원본 E2E job-list-empty-refetch.spec.ts 를 vitest 로 옮긴 것.
 *
 * 첫 조회 200·빈 목록을 받아 둔 뒤 재조회가 실패하면, 「스마트 작업 없음」 빈 상태가 그대로 남아
 * 0건으로 오해되는 대신 상황에 맞는 안내로 바뀌어야 한다(ProactiveJobListPage 의 loadFailed 가
 * 보이는 행 기준(!hasVisibleRows)으로 판정 — 배열 원형인 이 화면도 대상).
 *  - 재조회 403: 다시 해도 같으므로 403 조기 반환(ProactiveReadForbiddenNotice)이 권한 안내만 보이고 빈 상태는 감춘다.
 *  - 재조회 200·빈 목록(대조): 정상 경로라 빈 상태가 그대로다 — 오류 가리개가 정상 경로를 건드리지 않는지 함께 확인한다.
 * E2E 는 staleTime 경과 → 오프라인 → 재연결로 재조회를 일으켰고, 여기서는 같은 쿼리를 다시 부르는 refetch 로 같은 조건을 만든다
 * (캐시([])를 그대로 둔 채 서버 응답만 바꾸므로 「캐시된 빈 목록 위 재조회」 조건은 같다).
 */
describe('ProactiveJobListPage 캐시된 빈 목록 재조회 (WD-1422)', () => {
  /** 서버가 403 에 실제 돌려주는 오류 본문 — isForbiddenError 판정의 재료 (WD-137 선례와 같은 값) */
  const FORBIDDEN_BODY = {
    status: 403,
    error: 'Forbidden',
    message: '이 작업을 할 권한이 없습니다. 관리자에게 권한을 요청하세요. (필요 권한: proactive:read)',
  };
  /** ProactiveReadForbiddenNotice 가 그리는 권한 안내 문구 — 화면과 같은 문장이어야 한다(WD-137) */
  const FORBIDDEN_NOTICE = '스마트 작업을 보려면 스마트 작업 조회 권한이 필요합니다. 관리자에게 권한을 요청하세요.';
  /** 이 묶음의 GET /proactive/jobs 서버 — beforeEach 가 매 시험마다 새로 깐다 */
  let jobsApi: ReturnType<typeof jobsServer>;

  /**
   * GET /proactive/jobs 를 모킹한다 — 첫 조회는 늘 200·빈 목록(캐시 = []), forbid() 뒤의 재조회부터 403 으로 바꿔 실패를 만든다.
   * 호출 횟수도 돌려줘, 재조회가 실제로 일어났는지(입력 검증) 증명하는 데 쓴다.
   */
  function jobsServer() {
    const state = { forbidden: false, count: 0 };
    return {
      handler: http.get(`${API}/proactive/jobs`, () => {
        state.count += 1;
        return state.forbidden ? HttpResponse.json(FORBIDDEN_BODY, { status: 403 }) : HttpResponse.json([]);
      }),
      /** 재조회부터는 403 으로 바꾼다 — 첫 조회는 그대로 200 빈 목록 */
      forbid: () => {
        state.forbidden = true;
      },
      getCount: () => state.count,
    };
  }

  beforeEach(() => {
    // 이 파일의 모듈 목은 mockReset 뒤 기본 구현(진짜 axios → MSW)으로 돌아온다 — 등록한 핸들러가 응답하려면 그 상태여야 한다
    vi.mocked(proactiveApi.getJobs).mockReset();
    // jsdom·happy-dom 에 없는 ResizeObserver 를 표의 가로 넘침 감지 훅(useHorizontalOverflow)용으로 스텁한다
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    jobsApi = jobsServer();
    server.use(jobsApi.handler);
  });

  // 스텁한 전역(ResizeObserver)이 같은 워커의 다른 테스트 파일로 새지 않게 되돌린다
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('재조회가 403 이면 빈 상태 문구 대신 권한 안내가 보인다', async () => {
    const client = renderPage();

    // 입력 ①: 첫 조회 200·빈 목록 → 「스마트 작업 없음」 빈 상태(캐시 = [])
    expect(await screen.findByText('스마트 작업 없음')).toBeInTheDocument();
    expect(screen.queryByTestId('jobs-forbidden')).not.toBeInTheDocument();

    // 입력 ②: 같은 쿼리의 재조회만 403 으로 바꾼다 — 캐시([])는 그대로 두고 서버 응답만 바꾼다
    jobsApi.forbid();
    const before = jobsApi.getCount();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['proactive', 'jobs'], exact: true });
    });

    // 처리·출력: 보이는 행 없는 403 이므로 403 조기 반환 — 권한 안내가 뜨고 빈 상태(0건 오해)는 감춘다
    expect(await screen.findByTestId('jobs-forbidden')).toHaveTextContent(FORBIDDEN_NOTICE);
    expect(screen.queryByText('스마트 작업 없음')).not.toBeInTheDocument();
    // 조기 반환은 쓰기 안내(readonlyNotice)보다 앞서 화면 전체를 대체한다 — 두 안내가 겹쳐 뜨면 무엇이 막혔는지 헷갈린다
    expect(screen.queryByTestId('jobs-readonly-notice')).not.toBeInTheDocument();
    // 403 은 다시 해도 같으므로 「다시 시도」도 없다(WD-137)
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    // 입력 증명: 재조회(=첫 조회 이후의 GET)가 실제로 발생해야 위 출력이 무의미하지 않다
    expect(jobsApi.getCount()).toBeGreaterThan(before);
  });

  it('재조회가 200 빈 목록이면 빈 상태가 그대로다 (정상 경로 대조)', async () => {
    const client = renderPage();
    expect(await screen.findByText('스마트 작업 없음')).toBeInTheDocument();

    // 모드를 바꾸지 않고 재조회 — 오류 가리개가 정상 경로(빈 목록)를 오류로 그리면 안 된다
    const before = jobsApi.getCount();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['proactive', 'jobs'], exact: true });
    });

    // 출력: 재조회까지 끝났는데도 빈 상태 그대로, 권한 안내는 없다
    expect(await screen.findByText('스마트 작업 없음')).toBeInTheDocument();
    expect(screen.queryByTestId('jobs-forbidden')).not.toBeInTheDocument();
    // 입력 증명: 재조회가 실제로 일어났다 — 이 대조가 「재조회 안 해도 통과하는」 테스트가 아니게 한다
    expect(jobsApi.getCount()).toBeGreaterThan(before);
  });
});

/**
 * 목록 체류 중 동기화 (WD-1608) — 실행 중 작업이 없어도 60초 뒤 다시 조회해 다른 세션이 지운 작업은 사라지고 만든 작업이 보인다.
 * setInterval 만 가짜로 해 MSW 응답은 실제 타이머로 풀리게 한다.
 */
describe('ProactiveJobListPage 체류 중 동기화 (WD-1608)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('머무는 동안 60초 뒤 다시 조회해 다른 세션이 지운 작업은 사라지고 만든 작업이 보인다 (WD-1608)', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    // mockReset 으로 모듈 목을 비워 기본 구현(진짜 axios → MSW)으로 되돌린다 — 아래 server.use 핸들러가 응답하게 하려는 것(WD-1608)
    vi.mocked(proactiveApi.getJobs).mockReset();
    const job = (id: number, name: string) => ({ ...makeJobs()[0], id, name });
    let body = [job(1, '작업-N1')];
    server.use(http.get(`${API}/proactive/jobs`, () => HttpResponse.json(body)));
    fakeIntervals();
    renderPage();

    expect(await screen.findByText('작업-N1')).toBeInTheDocument();

    // 다른 세션이 N1 을 지우고 N2 를 만들었다
    body = [job(2, '작업-N2')];
    await advance(60_000);

    expect(await screen.findByText('작업-N2')).toBeInTheDocument();
    expect(screen.queryByText('작업-N1')).not.toBeInTheDocument();
  });
});
