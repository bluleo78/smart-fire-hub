/**
 * E2E 앱 이어 쓰기 리셋(WD-1431) 단위 테스트 — 다시 띄울 때 모듈 싱글턴이 새 문서처럼 비워지는지 본다.
 */
import { focusManager, onlineManager,QueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getAccessToken,
  hasSessionEndStarted,
  refreshAccessToken,
  resetClientStateForTest,
  setAccessToken,
} from '../api/client';
import { noteSchemaVersion, schemaChangedAt } from '../pages/admin/schemaChangeMemory';
import { resetAppStateForE2E } from './e2e-reuse';

vi.mock('../api/refresh-lock', () => ({
  withCrossTabRefreshLock: <T,>(fn: () => Promise<T>) => fn(),
}));
vi.mock('../api/tenant-session', () => ({ publishTenantSession: vi.fn() }));

describe('resetClientStateForTest (WD-1431)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetClientStateForTest();
  });

  it('토큰·갱신 잠금을 비우고, 갱신 큐에 남은 대기자는 reject 한다', async () => {
    setAccessToken('tok');
    // 첫 갱신은 끝나지 않게 붙잡아 isRefreshing=true, 두 번째 호출은 failedQueue 대기자가 된다.
    vi.spyOn(axios, 'post').mockReturnValue(new Promise(() => {}) as never);
    void refreshAccessToken().catch(() => undefined);
    const waiter = refreshAccessToken();
    const settled = waiter.then(
      () => 'resolved',
      (e: Error) => e.message,
    );

    resetClientStateForTest();

    expect(getAccessToken()).toBeNull();
    expect(hasSessionEndStarted()).toBe(false);
    await expect(settled).resolves.toBe('E2E reset');

    // 잠금이 풀렸으니 다음 갱신은 큐에 합류하지 않고 새로 axios 를 부른다.
    const post = vi.spyOn(axios, 'post').mockReturnValue(new Promise(() => {}) as never);
    post.mockClear();
    void refreshAccessToken().catch(() => undefined);
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('resetAppStateForE2E (WD-1431)', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'onLine');
    onlineManager.setOnline(true);
  });

  it('쿼리 캐시를 비우고 onlineManager 를 온라인으로 되돌린다', async () => {
    queryClient.setQueryData(['k'], 1);
    onlineManager.setOnline(false);

    await resetAppStateForE2E(queryClient);

    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(onlineManager.isOnline()).toBe(true);
    expect(focusManager.isFocused()).toBe(true);
  });

  it('앞 테스트가 본 스키마 버전을 비워, 다음 테스트의 첫 버전을 변경으로 보지 않는다 (WD-1741)', async () => {
    noteSchemaVersion(queryClient, 1, 1);
    expect(noteSchemaVersion(queryClient, 1, 2)).toBe(true);

    await resetAppStateForE2E(queryClient);

    expect(schemaChangedAt(queryClient, 1)).toBe(0);
    expect(noteSchemaVersion(queryClient, 1, 3)).toBe(false);
  });

  it('테스트가 정의한 navigator.onLine own-prop 을 지운다', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    expect(Object.prototype.hasOwnProperty.call(navigator, 'onLine')).toBe(true);

    await resetAppStateForE2E(queryClient);

    expect(Object.prototype.hasOwnProperty.call(navigator, 'onLine')).toBe(false);
  });
});
