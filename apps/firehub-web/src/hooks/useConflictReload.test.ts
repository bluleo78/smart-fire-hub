import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { useConflictReload } from './useConflictReload';

/** 시험이 원하는 때에 성공·실패시키는 Promise */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const KEY = ['conflict-reload', 1] as const;

/** 옛 값이 캐시에 있고 창이 열린 상태로 훅을 띄운다 */
function setup(retry: false | number = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 0 } } });
  client.setQueryData(KEY, '옛 값');
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const hook = renderHook(({ open }) => useConflictReload(open), {
    initialProps: { open: true },
    wrapper,
  });
  return { client, ...hook };
}

// WD-1740: 충돌 창을 닫은 뒤 늦게 온 「다시 불러오기」 응답·실패는 버린다.
describe('useConflictReload', () => {
  it('닫지 않으면 캐시에 쓰고 값을 돌려준다', async () => {
    const { client, result } = setup();
    const { isDismissed } = result.current.capture();

    await expect(result.current.fetchLatest(KEY, async () => '최신 값')).resolves.toBe('최신 값');

    expect(client.getQueryData(KEY)).toBe('최신 값');
    expect(isDismissed()).toBe(false);
  });

  it('조회 중 닫으면 undefined 이고 캐시는 옛 값', async () => {
    const { client, result, rerender } = setup();
    const request = deferred<string>();
    const { isDismissed } = result.current.capture();
    const latest = result.current.fetchLatest(KEY, () => request.promise);

    rerender({ open: false });
    request.resolve('최신 값');

    await expect(latest).resolves.toBeUndefined();
    expect(client.getQueryData(KEY)).toBe('옛 값');
    expect(isDismissed()).toBe(true);
  });

  it('조회 중 닫았다 다시 열어도 undefined 이고 캐시는 옛 값', async () => {
    const { client, result, rerender } = setup();
    const request = deferred<string>();
    const latest = result.current.fetchLatest(KEY, () => request.promise);

    rerender({ open: false });
    rerender({ open: true });
    request.resolve('최신 값');

    await expect(latest).resolves.toBeUndefined();
    expect(client.getQueryData(KEY)).toBe('옛 값');
  });

  it('닫지 않은 실패는 던진다', async () => {
    const { client, result } = setup();
    const failure = new Error('조회 실패');

    await expect(result.current.fetchLatest(KEY, () => Promise.reject(failure))).rejects.toBe(failure);
    expect(client.getQueryData(KEY)).toBe('옛 값');
  });

  it('닫은 뒤 실패는 던지지 않고 undefined', async () => {
    const { client, result, rerender } = setup();
    const request = deferred<string>();
    const latest = result.current.fetchLatest(KEY, () => request.promise);

    rerender({ open: false });
    request.reject(new Error('조회 실패'));

    await expect(latest).resolves.toBeUndefined();
    expect(client.getQueryData(KEY)).toBe('옛 값');
  });

  it('닫은 뒤에도 요청이 끝날 때까지 Promise 가 끝나지 않는다', async () => {
    const { result, rerender } = setup();
    const request = deferred<string>();
    let settled = false;
    const latest = result.current.fetchLatest(KEY, () => request.promise).finally(() => {
      settled = true;
    });

    rerender({ open: false });
    // 대기 중인 마이크로태스크가 모두 돌도록 한 틱 넘긴다
    await new Promise((done) => setTimeout(done, 0));
    expect(settled).toBe(false);

    request.resolve('최신 값');
    await latest;
    expect(settled).toBe(true);
  });

  it('진행 중이던 옛 조회가 뒤늦게 끝나도 새 값을 덮지 않는다', async () => {
    const { client, result } = setup();
    const oldRequest = deferred<string>();
    // 취소되면 reject 될 수 있어 결과는 버린다
    const oldFetch = client.fetchQuery({ queryKey: KEY, queryFn: () => oldRequest.promise }).catch(() => undefined);

    await result.current.fetchLatest(KEY, async () => '최신 값');
    oldRequest.resolve('뒤늦은 옛 값');
    await oldFetch;

    expect(client.getQueryData(KEY)).toBe('최신 값');
  });

  it('일시 실패는 클라이언트 기본 재시도로 다시 받아 캐시에 쓴다', async () => {
    const { client, result } = setup(1);
    const queryFn = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('일시 실패')).mockResolvedValue('최신 값');

    await expect(result.current.fetchLatest(KEY, queryFn)).resolves.toBe('최신 값');

    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(client.getQueryData(KEY)).toBe('최신 값');
    // 임시 키는 캐시에 남지 않는다
    await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(1));
  });

  it('다시 불러오는 중에 닫으면 임시 조회가 끝나도 실제 키에 쓰지 않는다', async () => {
    const { client, result, rerender } = setup(1);
    const request = deferred<string>();
    const queryFn = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('일시 실패')).mockReturnValue(request.promise);
    const latest = result.current.fetchLatest(KEY, queryFn);

    rerender({ open: false });
    request.resolve('최신 값');

    await expect(latest).resolves.toBeUndefined();
    expect(client.getQueryData(KEY)).toBe('옛 값');
  });

  it('앞선 다시 불러오기가 진행 중이어도 합쳐 받지 않고 새로 요청한다', async () => {
    const { result } = setup();
    const first = deferred<string>();
    const firstLatest = result.current.fetchLatest(KEY, () => first.promise);

    await expect(result.current.fetchLatest(KEY, async () => '두 번째')).resolves.toBe('두 번째');

    first.resolve('첫 번째');
    await firstLatest;
  });

  it('언마운트 뒤 실패는 던지지 않고 undefined 이고, 옛 값인 캐시에 낡음 표시를 한다 (WD-1746, WD-1861 리뷰 후속)', async () => {
    const { client, result, unmount } = setup();
    const request = deferred<string>();
    const latest = result.current.fetchLatest(KEY, () => request.promise);

    unmount();
    request.reject(new Error('조회 실패'));

    await expect(latest).resolves.toBeUndefined();
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(true);
  });

  /** 화면처럼 실제 키를 구독한다 — 조회할 때마다 server.value 를 돌려준다 */
  function observe(client: QueryClient) {
    const server = { value: '옛 값' };
    const queryFn = vi.fn(async () => server.value);
    const observer = new QueryObserver(client, { queryKey: KEY, queryFn, staleTime: Infinity });
    const unsubscribe = observer.subscribe(() => undefined);
    return { server, queryFn, unsubscribe };
  }

  /** 다시 불러오기의 첫 응답만 붙들고, 다시 읽을 때는 지금 서버 값을 주는 조회 함수 */
  function heldFirst(server: { value: string }) {
    const first = deferred<string>();
    const fetcher = vi.fn(async () => server.value).mockReturnValueOnce(first.promise);
    return { first, fetcher };
  }

  it('조회 중 더 새 조회가 있었으면 다시 읽은 값을 돌려주고, 그 뒤에는 재조회하지 않는다', async () => {
    const { client, result } = setup();
    const { server, queryFn, unsubscribe } = observe(client);
    const { first, fetcher } = heldFirst(server);
    const latest = result.current.fetchLatest(KEY, fetcher);

    server.value = '더 새 값';
    await client.invalidateQueries({ queryKey: KEY, exact: true });
    const calls = queryFn.mock.calls.length;
    first.resolve('최신 값');

    await expect(latest).resolves.toBe('더 새 값');
    expect(client.getQueryData(KEY)).toBe('더 새 값');
    // 창을 닫은 뒤 늦은 재조회가 새 입력을 덮지 않게, 돌려준 뒤에는 화면의 조회가 더 돌지 않는다
    await new Promise((done) => setTimeout(done, 0));
    expect(queryFn).toHaveBeenCalledTimes(calls);
    expect(client.getQueryState(KEY)?.fetchStatus).toBe('idle');
    unsubscribe();
  });

  it('다시 읽는 중에 닫으면 undefined 이고 캐시를 쓰지 않는다', async () => {
    const { client, result, rerender } = setup();
    const { server, unsubscribe } = observe(client);
    const first = deferred<string>();
    const second = deferred<string>();
    const fetcher = vi.fn<() => Promise<string>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const latest = result.current.fetchLatest(KEY, fetcher);
    server.value = '더 새 값';
    await client.invalidateQueries({ queryKey: KEY, exact: true });
    first.resolve('최신 값');
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));

    rerender({ open: false });
    second.resolve('늦은 값');

    await expect(latest).resolves.toBeUndefined();
    expect(client.getQueryData(KEY)).toBe('더 새 값');
    unsubscribe();
  });

  it('조회할 때마다 더 새 조회가 끼어들어도 정한 횟수만 읽고 끝낸다', async () => {
    const { client, result } = setup();
    const { unsubscribe } = observe(client);
    const fetcher = vi.fn(async () => {
      await client.invalidateQueries({ queryKey: KEY, exact: true });
      return '최신 값';
    });

    await expect(result.current.fetchLatest(KEY, fetcher)).resolves.toBe('최신 값');
    expect(fetcher).toHaveBeenCalledTimes(3);
    // 받은 값이 낡았을 수 있어 낡음 표시는 남긴다
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(true);
    unsubscribe();
  });

  it('무효화로 이미 조회 중일 때 또 무효화돼도 다시 읽는다', async () => {
    const { client, result } = setup();
    const { server, queryFn, unsubscribe } = observe(client);
    const stuck = deferred<string>();
    queryFn.mockReturnValueOnce(stuck.promise);
    void client.invalidateQueries({ queryKey: KEY, exact: true });
    const { first, fetcher } = heldFirst(server);
    const latest = result.current.fetchLatest(KEY, fetcher);

    queryFn.mockReturnValueOnce(new Promise<string>(() => undefined));
    void client.invalidateQueries({ queryKey: KEY, exact: true });
    server.value = '더 새 값';
    first.resolve('최신 값');

    await expect(latest).resolves.toBe('더 새 값');
    expect(client.getQueryData(KEY)).toBe('더 새 값');
    unsubscribe();
  });

  it('조회 전부터 돌던 백그라운드 조회는 취소만 하고 다시 읽지 않는다', async () => {
    const { client, result } = setup();
    const { queryFn, unsubscribe } = observe(client);
    await waitFor(() => expect(client.getQueryState(KEY)?.fetchStatus).toBe('idle'));
    const stuck = deferred<string>();
    queryFn.mockReturnValueOnce(stuck.promise);
    void client.invalidateQueries({ queryKey: KEY, exact: true });
    const calls = queryFn.mock.calls.length;

    await result.current.fetchLatest(KEY, async () => '최신 값');
    stuck.resolve('뒤늦은 옛 값');
    await new Promise((done) => setTimeout(done, 0));

    expect(queryFn).toHaveBeenCalledTimes(calls);
    expect(client.getQueryData(KEY)).toBe('최신 값');
    unsubscribe();
  });

  it('화면을 떠난 뒤 온 응답은 캐시에 쓰지 않고, 다음에 열 때 다시 받도록 낡음 표시만 한다(WD-1746)', async () => {
    const { client, result, unmount } = setup();
    const request = deferred<string>();
    const { isDismissed } = result.current.capture();
    const latest = result.current.fetchLatest(KEY, () => request.promise);
    unmount();
    request.resolve('최신 값');

    await expect(latest).resolves.toBeUndefined();
    expect(client.getQueryData(KEY)).toBe('옛 값');
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(true);
    expect(isDismissed()).toBe(true);
  });

  // 응답을 받은 뒤 진행 중이던 옛 조회를 취소하는 틈에 떠나거나 닫는다
  it.each([
    ['떠나면 낡음 표시를 한다', true],
    ['창만 닫으면 낡음 표시를 하지 않는다', false],
  ])('옛 조회를 취소하는 사이 %s(WD-1861 리뷰 후속)', async (_name, leaves) => {
    const { client, result, rerender, unmount } = setup();
    vi.spyOn(client, 'cancelQueries').mockImplementationOnce(async () => {
      if (leaves) unmount();
      else rerender({ open: false });
    });

    await expect(result.current.fetchLatest(KEY, async () => '최신 값')).resolves.toBeUndefined();
    expect(client.getQueryData(KEY)).toBe('옛 값');
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(leaves);
  });

  it('창만 닫고 머물면 낡음 표시도 하지 않는다 — 폼이 새 값으로 바뀌지 않게(WD-1746)', async () => {
    const { client, result, rerender } = setup();
    const request = deferred<string>();
    const latest = result.current.fetchLatest(KEY, () => request.promise);
    rerender({ open: false });
    request.resolve('최신 값');

    await expect(latest).resolves.toBeUndefined();
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(false);
  });
});
