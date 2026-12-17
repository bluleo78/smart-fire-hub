/**
 * 리포트 양식·리포트 목록 훅의 선택 폴링과 상세 404 목록 무효화 테스트 (WD-1609)
 *
 * 리포트 화면의 양식 탭·리포트 탭이 다른 세션의 생성·삭제를 체류 중 반영하려면 두 훅이 옵션으로 주기 재조회를 받아야 한다.
 * 옵션을 준 호출처만 폴링하고 옵션이 없는 다른 화면은 폴링하지 않는지, 상세 첫 조회 404 가 목록 키만(exact) 무효화하는지 검증한다.
 * 같은 모킹·가짜 타이머를 쓰므로 한 파일에 둔다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getAllTemplatesMock = vi.fn();
const listReportsMock = vi.fn();
vi.mock('@/api/proactive', () => ({
  proactiveApi: {
    getAllTemplates: (...args: unknown[]) => getAllTemplatesMock(...args),
    listReports: (...args: unknown[]) => listReportsMock(...args),
  },
}));

import { LIST_SYNC_INTERVAL_MS } from './useDatasets';
import {
  useInvalidateTemplateListOnEntryNotFound,
  useProactiveTemplates,
  useReports,
} from './useProactiveMessages';

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function makeWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

/** 가짜 타이머를 ms 만큼 흘리고 대기 중인 프라미스를 비운다. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** 지정한 상태 코드의 AxiosError — isNotFoundError 가 response.status 로 판정한다. */
function httpError(status: number) {
  return new AxiosError('fail', String(status), undefined, undefined, { status } as never);
}

describe('useProactiveTemplates·useReports 선택 폴링 옵션 (WD-1609)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getAllTemplatesMock.mockReset();
    listReportsMock.mockReset();
    getAllTemplatesMock.mockResolvedValue([]);
    // limit 만큼 채워 돌려줘 청크 반복이 끝까지 가게 한다(짧은 조각은 서버 끝으로 보고 멈춘다)
    let seq = 0;
    listReportsMock.mockImplementation((params?: { limit?: number }) =>
      Promise.resolve({
        data: Array.from({ length: params?.limit ?? 0 }, () => ({ executionId: ++seq })),
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('useProactiveTemplates — refetchInterval 을 주면 60초마다 다시 부른다', async () => {
    const client = makeClient();
    renderHook(() => useProactiveTemplates({ refetchInterval: LIST_SYNC_INTERVAL_MS }), {
      wrapper: makeWrapper(client),
    });
    await advance(0);
    expect(getAllTemplatesMock).toHaveBeenCalledTimes(1);
    await advance(LIST_SYNC_INTERVAL_MS - 1);
    expect(getAllTemplatesMock).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(getAllTemplatesMock).toHaveBeenCalledTimes(2);
    client.clear();
  });

  it('useProactiveTemplates — 옵션이 없으면 폴링하지 않는다', async () => {
    const client = makeClient();
    renderHook(() => useProactiveTemplates(), { wrapper: makeWrapper(client) });
    await advance(0);
    await advance(120_000);
    expect(getAllTemplatesMock).toHaveBeenCalledTimes(1);
    client.clear();
  });

  it('useReports — refetchInterval 을 주면 60초 뒤 limit 200 분(청크 2번)을 다시 받는다', async () => {
    const client = makeClient();
    renderHook(
      () => useReports({ limit: 200, offset: 0 }, { refetchInterval: LIST_SYNC_INTERVAL_MS }),
      { wrapper: makeWrapper(client) },
    );
    await advance(0);
    expect(listReportsMock).toHaveBeenCalledTimes(2);
    await advance(LIST_SYNC_INTERVAL_MS);
    expect(listReportsMock).toHaveBeenCalledTimes(4);
    client.clear();
  });

  it('useReports — 옵션이 없으면 폴링하지 않는다', async () => {
    const client = makeClient();
    renderHook(() => useReports({ limit: 20, offset: 0 }), { wrapper: makeWrapper(client) });
    await advance(0);
    await advance(120_000);
    expect(listReportsMock).toHaveBeenCalledTimes(1);
    client.clear();
  });
});

describe('useInvalidateTemplateListOnEntryNotFound (WD-1609)', () => {
  const LIST_KEY = ['proactive', 'templates'];
  const DETAIL_KEY = ['proactive', 'templates', 5];

  /** 목록·단건 두 쿼리를 심은 클라이언트로 훅을 렌더하고, 두 쿼리의 무효화 여부를 돌려준다. */
  function run(query: { isLoadingError: boolean; error: unknown }) {
    const client = makeClient();
    client.setQueryData(LIST_KEY, []);
    client.setQueryData(DETAIL_KEY, { id: 5 });
    renderHook(() => useInvalidateTemplateListOnEntryNotFound(query), {
      wrapper: makeWrapper(client),
    });
    const result = {
      list: client.getQueryState(LIST_KEY)?.isInvalidated,
      detail: client.getQueryState(DETAIL_KEY)?.isInvalidated,
    };
    client.clear();
    return result;
  }

  it('첫 조회 404 면 목록 키만 무효화하고 단건 키는 건드리지 않는다(exact)', () => {
    expect(run({ isLoadingError: true, error: httpError(404) })).toEqual({
      list: true,
      detail: false,
    });
  });

  it('isLoadingError 가 false 면(재조회 중 404 등) 무효화하지 않는다', () => {
    expect(run({ isLoadingError: false, error: httpError(404) })).toEqual({
      list: false,
      detail: false,
    });
  });

  it('404 가 아닌 오류(500)면 무효화하지 않는다', () => {
    expect(run({ isLoadingError: true, error: httpError(500) })).toEqual({
      list: false,
      detail: false,
    });
  });
});
