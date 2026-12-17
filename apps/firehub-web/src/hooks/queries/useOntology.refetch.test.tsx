/**
 * useOntology 선택 폴링·재마운트 재조회 옵션 테스트 (WD-1601)
 *
 * 지식 모델 화면이 다른 세션의 목록·스키마 변경을 반영하려면 두 훅이 옵션으로 주기 재조회와
 * 재마운트 재조회를 받아야 한다. 옵션을 준 호출처만 영향을 받고, 옵션이 없는 다른 화면은
 * 폴링하지 않으며(staleTime 5분 유지), id 가 없으면 폴링해도 요청을 내지 않는지 검증한다.
 * 같은 모킹·가짜 타이머를 쓰므로 한 파일에 둔다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listOntologiesMock = vi.fn();
const getOntologyByIdMock = vi.fn();
vi.mock('@/api/ontology', () => ({
  ontologyApi: {
    listOntologies: (...args: unknown[]) => listOntologiesMock(...args),
    getOntologyById: (...args: unknown[]) => getOntologyByIdMock(...args),
  },
}));

import {
  ONTOLOGY_POLL_MS,
  type OntologySyncOptions,
  useOntologyById,
  useOntologyList,
} from './useOntology';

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

describe('useOntology 선택 폴링 옵션 (WD-1601)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listOntologiesMock.mockReset();
    getOntologyByIdMock.mockReset();
    listOntologiesMock.mockResolvedValue({ data: [] });
    getOntologyByIdMock.mockResolvedValue({ data: { id: 1 } });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ONTOLOGY_POLL_MS 는 60초다', () => {
    expect(ONTOLOGY_POLL_MS).toBe(60_000);
  });

  it('useOntologyList — refetchInterval 을 주면 60초마다 다시 부른다', async () => {
    const client = makeClient();
    renderHook(() => useOntologyList('all', { refetchInterval: ONTOLOGY_POLL_MS }), {
      wrapper: makeWrapper(client),
    });
    await advance(0);
    expect(listOntologiesMock).toHaveBeenCalledTimes(1);
    await advance(59_999);
    expect(listOntologiesMock).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(listOntologiesMock).toHaveBeenCalledTimes(2);
    client.clear();
  });

  it('useOntologyList — 옵션이 없으면 폴링하지 않는다', async () => {
    const client = makeClient();
    renderHook(() => useOntologyList('all'), { wrapper: makeWrapper(client) });
    await advance(0);
    await advance(120_000);
    expect(listOntologiesMock).toHaveBeenCalledTimes(1);
    client.clear();
  });

  it('useOntologyById — refetchInterval 을 주면 60초마다 다시 부른다', async () => {
    const client = makeClient();
    renderHook(() => useOntologyById(1, { refetchInterval: ONTOLOGY_POLL_MS }), {
      wrapper: makeWrapper(client),
    });
    await advance(0);
    expect(getOntologyByIdMock).toHaveBeenCalledTimes(1);
    await advance(59_999);
    expect(getOntologyByIdMock).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(getOntologyByIdMock).toHaveBeenCalledTimes(2);
    client.clear();
  });

  it('useOntologyById — 옵션이 없으면 폴링하지 않는다', async () => {
    const client = makeClient();
    renderHook(() => useOntologyById(1), { wrapper: makeWrapper(client) });
    await advance(0);
    await advance(120_000);
    expect(getOntologyByIdMock).toHaveBeenCalledTimes(1);
    client.clear();
  });

  it('useOntologyById — id 가 null 이면 폴링 옵션이 있어도 부르지 않는다', async () => {
    const client = makeClient();
    renderHook(() => useOntologyById(null, { refetchInterval: ONTOLOGY_POLL_MS }), {
      wrapper: makeWrapper(client),
    });
    await advance(0);
    await advance(120_000);
    expect(getOntologyByIdMock).not.toHaveBeenCalled();
    client.clear();
  });

  describe("refetchOnMount 'always'", () => {
    /** 같은 QueryClient 로 마운트 → 언마운트 → 재마운트 한다. 반환값은 없고, 호출 횟수는 각 시험이 mock 으로 직접 단언한다. */
    async function remount(useHook: () => unknown) {
      const client = makeClient();
      const wrapper = makeWrapper(client);
      const first = renderHook(useHook, { wrapper });
      await advance(0);
      first.unmount();
      renderHook(useHook, { wrapper });
      await advance(0);
      client.clear();
    }
    const always: OntologySyncOptions = { refetchOnMount: 'always' };

    it('staleTime 안 재마운트에도 다시 부른다', async () => {
      await remount(() => useOntologyList('all', always));
      expect(listOntologiesMock).toHaveBeenCalledTimes(2);
      await remount(() => useOntologyById(1, always));
      expect(getOntologyByIdMock).toHaveBeenCalledTimes(2);
    });

    it('옵션이 없으면 staleTime 안 재마운트에 다시 부르지 않는다(대조)', async () => {
      await remount(() => useOntologyList('all'));
      expect(listOntologiesMock).toHaveBeenCalledTimes(1);
      await remount(() => useOntologyById(1));
      expect(getOntologyByIdMock).toHaveBeenCalledTimes(1);
    });
  });
});
