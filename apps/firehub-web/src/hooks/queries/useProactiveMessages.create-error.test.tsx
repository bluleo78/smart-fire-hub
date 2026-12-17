/**
 * 스마트 작업 만들기 훅 — 기본 오류 처리가 서버 사유를 보여주고 silentError 로 끌 수 있다 (WD-1156 리뷰 후속 지적 1)
 * 이 파일은 목록 60초 동기화 주기·지워진 작업 변경 404 시 목록 무효화 시험(WD-1608)도 함께 담는다.
 *
 * `useCreateProactiveJob` 는 mutate() 만 쓰는 호출처가 늘면 기본 onError 가 유일한 실패 안내다.
 * 고치기 전에는 `toast.error('작업 생성에 실패했습니다.')` 가 서버가 말한 409·403 사유를 덮어써,
 * 사용자는 「이미 사용 중인 이름입니다」 대신 보편 문구만 보았다(지적 1).
 * silentError 를 넘긴 호출처(현재 상세 페이지)는 화면이 토스트를 직접 다루므로 기본 토스트가 뜨지 않아야 한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

const createJobMock = vi.fn();
// WD-1608: 목록 동기화·404 테스트가 getJobs 등을 더 쓰므로 실제 모듈을 펼치고 쓰는 API 만 목으로 바꾼다
const getJobsMock = vi.fn();
const getWorkspaceJobsMock = vi.fn();
const disableJobMock = vi.fn();
vi.mock('../../api/proactive', async () => {
  const actual = await vi.importActual<typeof import('../../api/proactive')>('../../api/proactive');
  return {
    ...actual,
    proactiveApi: {
      ...actual.proactiveApi,
      createJob: (data: unknown) => createJobMock(data),
      getJobs: (...args: unknown[]) => getJobsMock(...args),
      getWorkspaceJobs: (...args: unknown[]) => getWorkspaceJobsMock(...args),
      disableJob: (id: number) => disableJobMock(id),
    },
  };
});

import { advance } from '../../pages/pipeline/pipelineTest.test-helpers';
import {
  useCreateProactiveJob,
  useDisableProactiveJob,
  useProactiveJobs,
  useWorkspaceProactiveJobs,
} from './useProactiveMessages';

/** 기본 오류 토스트의 fallback — 알 수 없는 오류일 때만 보여야 한다 */
const FALLBACK_MSG = '작업 생성에 실패했습니다.';
/** 서버가 말한 사유(409 이름 겹침 등) — 이게 먼저 보여야 한다 */
const SERVER_MSG = '이미 사용 중인 이름입니다.';

/** axios 오류처럼 보이게 만든 서버 응답 오류 — extractApiError 가 response.data.message 를 읽는다 */
function serverError(message: string) {
  return Object.assign(new Error('request failed'), {
    isAxiosError: true,
    response: { data: { message } },
  });
}

const NEW_JOB = { name: '주간 화재 현황', prompt: '주간 화재 현황을 정리해줘' };

describe('useCreateProactiveJob — 기본 오류 처리 (WD-1156 리뷰 후속 지적 1)', () => {
  beforeEach(() => {
    toastMock.error.mockReset();
    toastMock.success.mockReset();
    createJobMock.mockReset();
  });

  it('silentError 없이 실패하면 서버 사유를 토스트로 보여주고 fallback 은 안 뜬다', async () => {
    createJobMock.mockRejectedValue(serverError(SERVER_MSG));

    const { result } = renderHook(() => useCreateProactiveJob(), { wrapper: makeWrapper() });
    result.current.mutate(NEW_JOB);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(toastMock.error).toHaveBeenCalledWith(SERVER_MSG);
    expect(toastMock.error).not.toHaveBeenCalledWith(FALLBACK_MSG);
  });

  it('서버가 이유를 말하지 않은 오류면 fallback 을 보여준다', async () => {
    createJobMock.mockRejectedValue(new Error('network down'));

    const { result } = renderHook(() => useCreateProactiveJob(), { wrapper: makeWrapper() });
    result.current.mutate(NEW_JOB);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(toastMock.error).toHaveBeenCalledWith(FALLBACK_MSG);
  });

  it('silentError 를 넘긴 호출처는 기본 토스트를 띄우지 않는다 — 화면이 직접 처리하기 때문이다', async () => {
    createJobMock.mockRejectedValue(serverError(SERVER_MSG));

    const { result } = renderHook(() => useCreateProactiveJob({ silentError: true }), {
      wrapper: makeWrapper(),
    });
    result.current.mutate(NEW_JOB);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});
/** 테스트마다 새 QueryClient(질의·뮤테이션 재시도 없음)로 캐시·뮤테이션이 다른 테스트로 새지 않게 한다 */
function makeWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('useProactiveJobs — 목록 동기화 주기 (WD-1608)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getJobsMock.mockReset();
    getJobsMock.mockResolvedValue({ data: [{ id: 1, lastExecution: null }] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('listSyncInterval 을 주면 실행 중 작업이 없어도 그 주기마다 다시 부른다 (WD-1608)', async () => {
    renderHook(() => useProactiveJobs({ listSyncInterval: 60_000 }), { wrapper: makeWrapper() });
    await advance(0);
    expect(getJobsMock).toHaveBeenCalledTimes(1);

    await advance(59_999);
    expect(getJobsMock).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(getJobsMock).toHaveBeenCalledTimes(2);
  });

  it('실행 중 작업이 있으면 listSyncInterval 보다 5초 폴링이 앞선다 (WD-1608)', async () => {
    getJobsMock.mockResolvedValue({ data: [{ id: 1, lastExecution: { status: 'RUNNING' } }] });
    renderHook(() => useProactiveJobs({ listSyncInterval: 60_000 }), { wrapper: makeWrapper() });
    await advance(0);
    expect(getJobsMock).toHaveBeenCalledTimes(1);

    await advance(5_000);
    expect(getJobsMock).toHaveBeenCalledTimes(2);
  });

  it('실행이 끝나 실행 중 작업이 사라지면 5초에서 60초 주기로 바뀐다 (WD-1608)', async () => {
    getJobsMock.mockResolvedValueOnce({ data: [{ id: 1, lastExecution: { status: 'RUNNING' } }] });
    renderHook(() => useProactiveJobs({ listSyncInterval: 60_000 }), { wrapper: makeWrapper() });
    await advance(0);
    await advance(5_000); // 두 번째 조회 — 이제 실행 중 아님
    expect(getJobsMock).toHaveBeenCalledTimes(2);

    await advance(59_999);
    expect(getJobsMock).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(getJobsMock).toHaveBeenCalledTimes(3);
  });

  it('polling 이 false 면 listSyncInterval 이 있어도 다시 부르지 않는다 (WD-1608)', async () => {
    renderHook(() => useProactiveJobs({ polling: false, listSyncInterval: 60_000 }), { wrapper: makeWrapper() });
    await advance(0);
    await advance(130_000);
    expect(getJobsMock).toHaveBeenCalledTimes(1);
  });

  it('옵션 없이 부르면 실행 중이 아닐 때 다시 부르지 않는다 (WD-1608)', async () => {
    renderHook(() => useProactiveJobs(), { wrapper: makeWrapper() });
    await advance(0);
    await advance(130_000);
    expect(getJobsMock).toHaveBeenCalledTimes(1);
  });
});

describe('useWorkspaceProactiveJobs — 목록 동기화 주기 (WD-1608 리뷰 후속)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getWorkspaceJobsMock.mockReset();
    getWorkspaceJobsMock.mockResolvedValue({ data: [{ id: 1 }] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refetchInterval 을 주면 그 주기마다 다시 부른다', async () => {
    renderHook(() => useWorkspaceProactiveJobs({ refetchInterval: 60_000 }), { wrapper: makeWrapper() });
    await advance(0);
    expect(getWorkspaceJobsMock).toHaveBeenCalledTimes(1);
    await advance(60_000);
    expect(getWorkspaceJobsMock).toHaveBeenCalledTimes(2);
  });

  it('옵션이 없으면(숨긴 탭) 다시 부르지 않는다', async () => {
    renderHook(() => useWorkspaceProactiveJobs(), { wrapper: makeWrapper() });
    await advance(0);
    await advance(130_000);
    expect(getWorkspaceJobsMock).toHaveBeenCalledTimes(1);
  });
});

describe('다른 세션이 지운 작업의 변경 404 (WD-1608 리뷰 후속)', () => {
  beforeEach(() => {
    getJobsMock.mockReset();
    disableJobMock.mockReset();
    getJobsMock.mockResolvedValue({ data: [{ id: 1, lastExecution: null }] });
  });

  /** 404 응답 오류 — axios.isAxiosError 가 알아본다 */
  const notFound = () => Object.assign(new Error('not found'), { isAxiosError: true, response: { status: 404 } });

  it.each([
    ['끄기가 404 면 목록 쿼리를 다시 조회해 지워진 작업을 바로잡는다', notFound(), 2],
    ['404 가 아닌 실패는 목록을 다시 조회하지 않는다', new Error('boom'), 1],
  ])('%s', async (_title, rejection, expectedCalls) => {
    const { result } = renderHook(() => ({ list: useProactiveJobs(), off: useDisableProactiveJob() }), {
      wrapper: makeWrapper(),
    });
    await waitFor(() => expect(getJobsMock).toHaveBeenCalledTimes(1));

    disableJobMock.mockRejectedValue(rejection);
    await act(async () => {
      await result.current.off.mutateAsync(1).catch(() => {});
    });
    await waitFor(() => expect(getJobsMock).toHaveBeenCalledTimes(expectedCalls));
  });
});
