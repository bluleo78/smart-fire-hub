import { onlineManager, QueryClient } from '@tanstack/react-query';
import { act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { sleep } from '../test/screenAssertions';
import { APP_QUERY_DEFAULTS, fetchQueryForSave } from './query-client';

/**
 * 저장이 기다리는 조회(fetchQueryForSave, WD-1901) — 오프라인에서 멈췄다가 연결 뒤 저장이 이어지지 않게
 * 바로 거부하는지 본다. 앱과 같은 기본값(APP_QUERY_DEFAULTS)의 클라이언트를 쓴다.
 */
const KEY = ['fetch-for-save'] as const;
const createClient = () => new QueryClient({ defaultOptions: APP_QUERY_DEFAULTS });

/** 잠깐 기다려도 끝나지 않으면 'pending' — 멈춘 약속을 시험 시간 초과 없이 확인한다 */
const stateOf = (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(
      () => 'resolved',
      () => 'rejected',
    ),
    sleep(50).then(() => 'pending'),
  ]);

describe('fetchQueryForSave (WD-1901)', () => {
  it('오프라인이면 조회 함수를 부르지 않고 거부한다', async () => {
    const client = createClient();
    const queryFn = vi.fn(async () => 'value');
    try {
      act(() => onlineManager.setOnline(false));

      await expect(fetchQueryForSave(client, { queryKey: KEY, queryFn })).rejects.toThrow('오프라인');
      expect(queryFn).not.toHaveBeenCalled();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  it('같은 키의 조회가 이미 멈춰 있어도 거기 합류하지 않고 바로 거부한다', async () => {
    const client = createClient();
    const queryFn = vi.fn(async () => 'value');
    try {
      act(() => onlineManager.setOnline(false));
      const paused = client.fetchQuery({ queryKey: KEY, queryFn });
      paused.catch(() => {});
      expect(client.getQueryState(KEY)?.fetchStatus).toBe('paused');
      // networkMode 'always' 만으로는 부족하다 — 멈춘 조회에 합류해 같이 멈춘다
      const joined = client.fetchQuery({ queryKey: KEY, queryFn, networkMode: 'always' });
      joined.catch(() => {});
      expect(await stateOf(joined)).toBe('pending');

      expect(await stateOf(fetchQueryForSave(client, { queryKey: KEY, queryFn }))).toBe('rejected');
      expect(queryFn).not.toHaveBeenCalled();
    } finally {
      // 멈춘 조회를 먼저 지워, 온라인으로 되돌릴 때 되살아나지 않게 한다
      await client.cancelQueries({ queryKey: KEY });
      act(() => onlineManager.setOnline(true));
    }
  });

  it('조회 중에 연결이 끊기면 재시도를 기다리지 않고 바로 거부한다', async () => {
    const client = createClient();
    try {
      const queryFn = vi.fn(async () => {
        act(() => onlineManager.setOnline(false));
        throw new Error('network');
      });

      expect(await stateOf(fetchQueryForSave(client, { queryKey: KEY, queryFn }))).toBe('rejected');
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(onlineManager.hasListeners()).toBe(false);
    } finally {
      await client.cancelQueries({ queryKey: KEY });
      act(() => onlineManager.setOnline(true));
    }
  });

  it('이미 진행 중인 조회에 합류한 뒤 끊겨도 연결을 기다리지 않고 거부한다', async () => {
    const client = createClient();
    let fail: (error: Error) => void = () => {};
    const queryFn = vi.fn(
      () =>
        new Promise<string>((_, reject) => {
          fail = reject;
        }),
    );
    try {
      // 화면의 useQuery 처럼 기본 networkMode(online)로 먼저 시작한 조회
      const running = client.fetchQuery({ queryKey: KEY, queryFn });
      running.catch(() => {});
      const save = fetchQueryForSave(client, { queryKey: KEY, queryFn });
      save.catch(() => {});
      expect(queryFn).toHaveBeenCalledTimes(1);

      act(() => onlineManager.setOnline(false));
      // 요청도 실패해, 합류한 조회는 연결을 기다리는 재시도로 들어간다
      fail(new Error('network'));

      expect(await stateOf(save)).toBe('rejected');
      expect(onlineManager.hasListeners()).toBe(false);
    } finally {
      await client.cancelQueries({ queryKey: KEY });
      act(() => onlineManager.setOnline(true));
    }
  });

  it('온라인이면 값을 돌려주고 캐시에 담는다', async () => {
    const client = createClient();

    await expect(fetchQueryForSave(client, { queryKey: KEY, queryFn: async () => 'value' })).resolves.toBe('value');
    expect(client.getQueryData(KEY)).toBe('value');
    // 끝난 뒤 연결 상태 구독이 남지 않는다
    expect(onlineManager.hasListeners()).toBe(false);
  });
});
