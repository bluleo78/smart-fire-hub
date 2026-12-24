/**
 * useAIChat — 응답 중단 시 서버 취소 + 같은 세션 동시 실행 거절 안내 (WD-57).
 *
 * 브라우저 fetch abort 만으로는 서버(ai-agent)가 작업을 계속한다(의도된 설계). 그래서 stopStreaming 이
 * 서버 취소 API 를 부르는지, 다음 전송이 그 취소가 끝난 뒤에 나가는지, 서버가 같은 세션의 이전 응답 처리 중이라
 * 거절(session_busy)했을 때 처리되지 않은 메시지를 대화로 남기지 않고 안내만 하는지를 검증한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi, streamAIChat } from '@/api/ai';
import { unloadBlocked } from '@/test/screenAssertions';
import type { AIStreamEvent } from '@/types/ai';

import {
  hasActiveLeaveGuard,
  resetGuardRegistryForTest,
  runConfirmedLeaveAction,
  runGuardedAction,
} from '../../lib/unsaved-changes-guard-registry';
import { useAIChat } from './useAIChat';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn() },
  streamAIChat: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

type OnEvent = (e: AIStreamEvent) => void;

/** streamAIChat 호출마다 이벤트 콜백을 붙잡아 테스트가 서버 이벤트를 흘려 넣게 한다. */
const streams: { sessionId: string | null; onEvent: OnEvent; controller: AbortController }[] = [];

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  streams.length = 0;
  vi.mocked(aiApi.createSession).mockResolvedValue({} as never);
  vi.mocked(streamAIChat).mockImplementation((_msg, sessionId, _files, onEvent) => {
    const controller = new AbortController();
    streams.push({ sessionId, onEvent, controller });
    return controller;
  });
});

describe('useAIChat — 응답 중단 시 서버 취소 (WD-57)', () => {
  it('스트리밍 중 중단하면 init 으로 받은 세션 id 로 서버 취소 API 를 부른다', async () => {
    vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
    const { result } = renderHook(() => useAIChat(), { wrapper });

    await act(async () => {
      await result.current.sendMessage('긴 답을 해줘');
    });
    act(() => {
      streams[0].onEvent({ type: 'init', sessionId: 'sess-57' });
      streams[0].onEvent({ type: 'text', content: '부분' });
    });
    act(() => result.current.stopStreaming());

    expect(streams[0].controller.signal.aborted).toBe(true);
    expect(aiApi.cancelChat).toHaveBeenCalledWith('sess-57');
    // 화면 중단은 그대로 — 부분 응답 보존, 입력 가능
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.messages.map(m => m.content)).toEqual(['긴 답을 해줘', '부분']);
  });

  it('취소 API 가 실패해도 화면 중단은 유지되고 다음 전송이 막히지 않는다', async () => {
    vi.mocked(aiApi.cancelChat).mockRejectedValue(new Error('500'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useAIChat(), { wrapper });

    await act(async () => {
      await result.current.sendMessage('첫 질문');
    });
    act(() => streams[0].onEvent({ type: 'init', sessionId: 'sess-fail' }));
    act(() => result.current.stopStreaming());
    expect(result.current.isStreaming).toBe(false);

    await act(async () => {
      await result.current.sendMessage('다음 질문');
    });
    expect(streams).toHaveLength(2);
    warn.mockRestore();
  });

  it('다음 전송은 직전 취소 요청이 끝난 뒤에 나간다(늦은 취소가 새 실행을 멈추지 않게)', async () => {
    let resolveCancel!: () => void;
    vi.mocked(aiApi.cancelChat).mockReturnValue(
      new Promise(resolve => {
        resolveCancel = () => resolve({} as never);
      }) as never,
    );
    const { result } = renderHook(() => useAIChat(), { wrapper });

    await act(async () => {
      await result.current.sendMessage('첫 질문');
    });
    act(() => streams[0].onEvent({ type: 'init', sessionId: 'sess-order' }));
    act(() => result.current.stopStreaming());

    let sent!: Promise<boolean>;
    act(() => {
      sent = result.current.sendMessage('A');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(streams).toHaveLength(1); // 취소가 끝나기 전엔 보내지 않는다

    await act(async () => {
      resolveCancel();
      await sent;
    });
    expect(streams).toHaveLength(2);
    expect(streams[1].sessionId).toBe('sess-order');
  });

  it('취소를 기다리는 전송이 있으면 그다음 질문은 거절된다 (WD-1842)', async () => {
    let resolveCancel!: () => void;
    vi.mocked(aiApi.cancelChat).mockReturnValue(
      new Promise(resolve => {
        resolveCancel = () => resolve({} as never);
      }) as never,
    );
    const { result } = renderHook(() => useAIChat(), { wrapper });
    await act(async () => {
      await result.current.sendMessage('첫 질문');
    });
    act(() => streams[0].onEvent({ type: 'init', sessionId: 'sess-wait' }));
    act(() => result.current.stopStreaming());

    let first!: Promise<boolean>;
    const second: boolean[] = [];
    await act(async () => {
      first = result.current.sendMessage('A');
      void result.current.sendMessage('B').then(sent => second.push(sent));
    });
    // B 는 취소를 기다리지 않고 바로 거절된다
    expect(second).toEqual([false]);

    await act(async () => {
      resolveCancel();
      expect(await first).toBe(true);
    });
    expect(streams).toHaveLength(2);
  });

  it('첫 응답 전에 중단하면 id 를 받는 대로 서버 실행을 취소하고 연결을 끊는다 (WD-1842)', async () => {
    vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
    const { result } = renderHook(() => useAIChat(), { wrapper });
    await act(async () => {
      await result.current.sendMessage('질문');
    });

    act(() => result.current.stopStreaming());
    expect(result.current.isStreaming).toBe(false);
    expect(streams[0].controller.signal.aborted).toBe(false);
    expect(aiApi.cancelChat).not.toHaveBeenCalled();

    act(() => streams[0].onEvent({ type: 'init', sessionId: 'sess-late' }));
    expect(aiApi.cancelChat).toHaveBeenCalledTimes(1);
    expect(aiApi.cancelChat).toHaveBeenCalledWith('sess-late');
    expect(streams[0].controller.signal.aborted).toBe(true);
    expect(aiApi.createSession).not.toHaveBeenCalled();
    expect(result.current.currentSessionId).toBeNull();
    expect(result.current.messages.map(m => m.content)).toEqual(['질문']);
  });

  it('첫 응답 전에 중단한 뒤 보낸 새 질문은 늦은 첫 응답의 영향을 받지 않는다 (WD-1842)', async () => {
    vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
    const { result } = renderHook(() => useAIChat(), { wrapper });
    await act(async () => {
      await result.current.sendMessage('첫 질문');
    });
    act(() => result.current.stopStreaming());
    await act(async () => {
      expect(await result.current.sendMessage('새 질문')).toBe(true);
    });

    await act(async () => {
      streams[1].onEvent({ type: 'init', sessionId: 'sess-new' });
      streams[0].onEvent({ type: 'init', sessionId: 'sess-old' });
    });

    expect(result.current.currentSessionId).toBe('sess-new');
    expect(vi.mocked(aiApi.cancelChat).mock.calls).toEqual([['sess-old']]);
    expect(result.current.isStreaming).toBe(true);
  });

  it('새 대화의 첫 응답에서만 onSessionStarted 를 부른다 (WD-1842)', async () => {
    vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
    const onSessionStarted = vi.fn();
    const { result } = renderHook(() => useAIChat({ onSessionStarted }), { wrapper });

    await act(async () => {
      await result.current.sendMessage('첫 질문');
    });
    await act(async () => {
      streams[0].onEvent({ type: 'init', sessionId: 's1' });
      streams[0].onEvent({ type: 'done', inputTokens: 1 });
    });
    expect(onSessionStarted.mock.calls).toEqual([['s1']]);

    await act(async () => {
      await result.current.sendMessage('둘째 질문');
    });
    await act(async () => {
      streams[1].onEvent({ type: 'init', sessionId: 's1' });
      streams[1].onEvent({ type: 'done', inputTokens: 1 });
    });
    expect(onSessionStarted).toHaveBeenCalledTimes(1);

    // 첫 응답 전에 중단한 전송의 늦은 init 은 새 대화를 열지 않는다
    act(() => result.current.startNewSession());
    await act(async () => {
      await result.current.sendMessage('셋째 질문');
    });
    act(() => result.current.stopStreaming());
    act(() => streams[2].onEvent({ type: 'init', sessionId: 's-late' }));
    expect(onSessionStarted).toHaveBeenCalledTimes(1);
  });

  it('스트리밍 중이 아니면 중단해도 서버 취소를 부르지 않는다', () => {
    const { result } = renderHook(() => useAIChat(), { wrapper });
    act(() => result.current.stopStreaming());
    expect(aiApi.cancelChat).not.toHaveBeenCalled();
  });
});

describe('useAIChat — 같은 세션 동시 실행 거절 안내 (WD-57)', () => {
  it('session_busy 오류면 토스트로 안내하고, 처리되지 않은 메시지를 대화에 남기지 않는다', async () => {
    const { result } = renderHook(() => useAIChat(), { wrapper });

    await act(async () => {
      await result.current.sendMessage('A');
    });
    act(() =>
      streams[0].onEvent({ type: 'error', code: 'session_busy', message: '이전 응답을 처리 중입니다. 잠시 후 다시 시도해 주세요.' }),
    );

    expect(toast.error).toHaveBeenCalledWith('이전 응답을 처리 중입니다. 잠시 후 다시 시도해 주세요.');
    expect(result.current.messages).toEqual([]);
    expect(result.current.isStreaming).toBe(false);
  });

  it('session_busy 로 거절된 질문은 onUnsent 로 돌려준다 (WD-1842)', async () => {
    const onUnsent = vi.fn();
    const { result } = renderHook(() => useAIChat({ onUnsent }), { wrapper });

    await act(async () => {
      await result.current.sendMessage('A');
    });
    act(() => streams[0].onEvent({ type: 'error', code: 'session_busy', message: '처리 중' }));

    expect(onUnsent).toHaveBeenCalledTimes(1);
    expect(onUnsent).toHaveBeenCalledWith('A');
    expect(toast.error).toHaveBeenCalledWith('처리 중');
    expect(result.current.messages).toEqual([]);

    // 글 없이 파일만 보낸 경우처럼 빈 글은 돌려줄 것이 없다
    await act(async () => {
      await result.current.sendMessage('');
    });
    act(() => streams[1].onEvent({ type: 'error', code: 'session_busy', message: '처리 중' }));
    expect(onUnsent).toHaveBeenCalledTimes(1);
  });

  it('일반 오류는 기존처럼 사용자 메시지와 오류 안내를 대화에 남긴다', async () => {
    const { result } = renderHook(() => useAIChat(), { wrapper });

    await act(async () => {
      await result.current.sendMessage('B');
    });
    act(() => streams[0].onEvent({ type: 'error', message: '무언가 실패' }));

    expect(toast.error).not.toHaveBeenCalled();
    expect(result.current.messages.map(m => m.content)).toEqual(['B', '오류: 무언가 실패']);
  });
});

describe('useAIChat — 확정한 이탈 동작 중 새로고침 확인 (WD-1800)', () => {
  // 단언이 실패해도 확정 상태가 다음 시험에 남지 않게 되돌린다
  afterEach(() => resetGuardRegistryForTest());

  it('스트리밍 중에는 막지만, 「이탈」을 확정한 동작이 도는 동안은 막지 않는다', async () => {
    const { result, unmount } = renderHook(() => useAIChat(), { wrapper });
    await act(async () => {
      await result.current.sendMessage('긴 답을 해줘');
    });
    expect(unloadBlocked()).toBe(true);
    expect(hasActiveLeaveGuard()).toBe(true);

    // 끝나지 않는 동작 = 하드 이동을 기다리는 로그아웃
    runConfirmedLeaveAction(() => new Promise(() => {}));
    expect(unloadBlocked()).toBe(false);
    expect(hasActiveLeaveGuard()).toBe(false);

    unmount();
  });
});

describe('useAIChat — 답변 중 로그아웃·전환 (WD-1821)', () => {
  afterEach(() => resetGuardRegistryForTest());

  it('답변 중 로그아웃·전환은 onLeaveAction 에 맡기고, 답변이 끝나면 맡기지 않는다 (WD-1821)', async () => {
    const onLeaveAction = vi.fn(() => true);
    const action = vi.fn(async () => {});
    const { result, unmount } = renderHook(() => useAIChat({ onLeaveAction }), { wrapper });
    await act(async () => {
      await result.current.sendMessage('긴 답을 해줘');
    });

    act(() => runGuardedAction(action));
    expect(onLeaveAction).toHaveBeenCalledTimes(1);
    expect(onLeaveAction).toHaveBeenCalledWith(action);
    expect(action).not.toHaveBeenCalled();
    // 맡기만 했을 뿐 확정이 아니라 새로고침 확인은 그대로다
    expect(unloadBlocked()).toBe(true);

    act(() => streams[0].onEvent({ type: 'done', inputTokens: 1 }));
    act(() => runGuardedAction(action));
    expect(action).toHaveBeenCalledTimes(1);
    expect(onLeaveAction).toHaveBeenCalledTimes(1);

    unmount();
  });
});
