/**
 * useAIChat — 여러 단계(turn) 답변이 끝나는 경로에서 보이던 글이 남는지 검증한다 (WD-1827).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi, streamAIChat } from '@/api/ai';
import { uploadFiles } from '@/api/files';
import type { AIStreamEvent } from '@/types/ai';

import { useAIChat } from './useAIChat';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn(), getSessionMessages: vi.fn(), getChatStatus: vi.fn() },
  streamAIChat: vi.fn(),
  AIChatHttpError: class extends Error {},
}));
vi.mock('@/api/files', () => ({ uploadFiles: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

/** streamAIChat 호출마다 콜백을 붙잡아 테스트가 서버 이벤트·오류·종료를 흘려 넣게 한다. */
const streams: {
  onEvent: (e: AIStreamEvent) => void;
  onError: (error: Error) => void;
  onEnd: () => void;
  controller: AbortController;
}[] = [];

/** 도구를 한 번 부르고 결과를 받는 이벤트 */
const TOOL: AIStreamEvent[] = [
  { type: 'tool_use', toolName: 'list_datasets', input: {} },
  { type: 'tool_result', toolName: 'list_datasets', result: '[]' },
];

/** 답변 중에 대화를 떠나는 두 길 */
const LEAVE: [string, (chat: ReturnType<typeof useAIChat>) => unknown][] = [
  ['새 대화', (chat: ReturnType<typeof useAIChat>) => chat.startNewSession()],
  ['다른 대화', (chat: ReturnType<typeof useAIChat>) => chat.loadSession('s2')],
];

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

/** 훅을 띄우고 질문을 차례로 보낸다. */
async function start(...questions: string[]) {
  const { result } = renderHook(() => useAIChat(), { wrapper });
  for (const question of questions) {
    await act(async () => {
      await result.current.sendMessage(question);
    });
  }
  return result;
}

/** 지정한 전송(기본 첫째)에 서버 이벤트를 차례로 흘려 넣는다. */
function emit(events: AIStreamEvent[], index = 0) {
  act(() => events.forEach(e => streams[index].onEvent(e)));
}

beforeEach(() => {
  vi.clearAllMocks();
  streams.length = 0;
  // 훅이 오류를 콘솔에 남기므로 테스트 출력은 조용히 시킨다
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(aiApi.createSession).mockResolvedValue({} as never);
  vi.mocked(aiApi.getSessionMessages).mockResolvedValue({ data: [] } as never);
  vi.mocked(streamAIChat).mockImplementation((_msg, _sessionId, _files, onEvent, onError, onEnd) => {
    const controller = new AbortController();
    streams.push({ onEvent, onError, onEnd, controller });
    return controller;
  });
});

describe('여러 단계 답변을 중단할 때 (WD-1827)', () => {
  it('둘째 단계에서 중단하면 그 단계의 글과 도구 호출이 남는다', async () => {
    const result = await start('질문');
    emit([...TOOL, { type: 'turn' }, { type: 'text', content: '둘째 글' }, ...TOOL]);

    act(() => result.current.stopStreaming());

    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '', '둘째 글']);
    expect(result.current.messages[2].toolCalls).toHaveLength(1);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.streamingMessage).toBeNull();
  });

  it('둘째 단계에 아직 나온 것이 없으면 빈 답변을 만들지 않는다', async () => {
    const result = await start('질문');
    emit([...TOOL, { type: 'turn' }]);

    act(() => result.current.stopStreaming());

    expect(result.current.messages).toHaveLength(2);
  });

  it('두 번 중단해도 글이 한 번만 남는다', async () => {
    const result = await start('질문');
    emit([...TOOL, { type: 'turn' }, { type: 'text', content: '둘째 글' }]);

    act(() => result.current.stopStreaming());
    act(() => result.current.stopStreaming());

    expect(result.current.messages).toHaveLength(3);
  });

  it.each(LEAVE)('답변 중 %s로 간 뒤의 중단은 옛 글을 붙이지 않는다', async (_label, leave) => {
    const result = await start('질문');
    emit([...TOOL, { type: 'turn' }, { type: 'text', content: '둘째 글' }]);

    await act(async () => {
      await leave(result.current);
    });
    act(() => result.current.stopStreaming());

    expect(result.current.messages).toEqual([]);
  });

  it('중단한 전송의 늦은 이벤트는 대화에 줄을 더하지 않는다', async () => {
    const result = await start('질문');
    emit([{ type: 'text', content: '첫 글' }]);
    act(() => result.current.stopStreaming());

    emit([{ type: 'compaction', status: 'completed' }]);

    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '첫 글']);
  });

  it('첫 단계에서 중단하면 질문과 나오던 글이 남는다', async () => {
    const result = await start('질문');
    emit([{ type: 'text', content: '첫 글' }]);

    act(() => result.current.stopStreaming());

    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '첫 글']);
  });
});

describe('첫 단계 뒤에 오류로 끝날 때 (WD-1827)', () => {
  /** 답변이 오류로 끝나는 두 길 — 서버의 error 이벤트와 연결 오류 콜백 */
  const FAILURES: [string, () => void, string][] = [
    ['error 이벤트', () => emit([{ type: 'error', message: '실패' }]), '오류: 실패'],
    [
      '연결 끊김',
      () => act(() => streams[0].onError(new Error('끊김'))),
      '오류: 네트워크 연결에 실패했습니다. 다시 시도해주세요.',
    ],
  ];

  it.each(FAILURES)('%s: 질문은 한 번만 보이고 나오던 글이 남는다', async (_label, fail, notice) => {
    const result = await start('질문');
    emit([...TOOL, { type: 'turn' }, { type: 'text', content: '둘째 글' }]);

    fail();

    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '', '둘째 글', notice]);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.streamingMessage).toBeNull();
  });

  it.each(FAILURES)('%s: 글 없이 도구만 부른 단계의 도구 호출이 남는다', async (_label, fail) => {
    const result = await start('질문');
    emit([...TOOL, { type: 'turn' }, ...TOOL]);

    fail();

    expect(result.current.messages).toHaveLength(4);
    expect(result.current.messages[2].toolCalls).toHaveLength(1);
  });

  it.each(FAILURES)('%s: 첫 단계에서는 질문과 오류 안내만 남는다', async (_label, fail, notice) => {
    const result = await start('질문');
    emit([{ type: 'text', content: '첫 글' }]);

    fail();

    expect(result.current.messages.map(m => m.content)).toEqual(['질문', notice]);
  });

  it('max_turns_exceeded 도 질문을 되풀이하지 않는다', async () => {
    const result = await start('질문');
    emit([...TOOL, { type: 'turn' }, { type: 'error', message: 'max_turns_exceeded' }]);

    expect(result.current.messages.map(m => m.content)).toEqual([
      '질문',
      '',
      '대화 턴 수가 초과되었습니다. 이어서 대화하시려면 메시지를 보내주세요.',
    ]);
  });
});

describe('앞 전송의 연결이 늦게 끝날 때 (WD-1827)', () => {
  it.each([
    ['종료', () => act(() => streams[0].onEnd())],
    ['연결 오류', () => act(() => streams[0].onError(new Error('끊김')))],
    ['error 이벤트', () => emit([{ type: 'error', message: '실패' }])],
  ])('앞 전송의 늦은 %s는 새 답변을 끊지 않는다', async (_label, late) => {
    const result = await start('질문');
    emit([{ type: 'text', content: '첫 답' }, { type: 'done' }]);
    await act(async () => {
      await result.current.sendMessage('둘째 질문');
    });

    late();
    expect(result.current.isStreaming).toBe(true);

    emit([{ type: 'text', content: '둘째 답' }, { type: 'done' }], 1);
    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '첫 답', '둘째 질문', '둘째 답']);
  });

  it.each(LEAVE)('%s로 옮긴 뒤 앞 전송이 끝나도 옛 질문이 붙지 않는다', async (_label, leave) => {
    const result = await start('질문');
    emit([{ type: 'text', content: '첫 글' }]);
    await act(async () => {
      await leave(result.current);
    });

    act(() => streams[0].onEnd());

    expect(result.current.messages).toEqual([]);
  });

  it('답변 중에 새 질문을 보내면 앞 질문과 나오던 글이 대화에 남는다', async () => {
    const result = await start('질문');
    emit([{ type: 'text', content: '첫 글' }]);
    await act(async () => {
      await result.current.sendMessage('둘째 질문');
    });
    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '첫 글']);

    emit([{ type: 'text', content: '둘째 답' }, { type: 'done' }], 1);
    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '첫 글', '둘째 질문', '둘째 답']);
  });

  it('밀려난 전송의 init 은 대화만 저장하고 지금 대화를 바꾸지 않는다', async () => {
    const result = await start('질문', '둘째 질문');

    await act(async () => {
      streams[1].onEvent({ type: 'init', sessionId: 's2' });
      streams[0].onEvent({ type: 'init', sessionId: 's1' });
    });

    expect(result.current.currentSessionId).toBe('s2');
    expect(aiApi.createSession).toHaveBeenCalledWith({ sessionId: 's1', title: '질문' });
    // 중단은 지금 대화의 서버 실행을 취소해야 한다
    vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
    act(() => result.current.stopStreaming());
    expect(aiApi.cancelChat).toHaveBeenCalledWith('s2');
  });

  it('파일을 올리는 동안 앞 전송이 끝나도 앞 질문이 되풀이되지 않는다', async () => {
    const result = await start('질문');
    emit([{ type: 'text', content: '첫 답' }, { type: 'done' }]);
    // 올리기가 끝나지 않은 상태를 붙잡아 둔다
    let finishUpload!: () => void;
    vi.mocked(uploadFiles).mockReturnValue(
      new Promise(resolve => {
        finishUpload = () => resolve([]);
      }),
    );
    let sending!: Promise<boolean>;
    act(() => {
      sending = result.current.sendMessage('둘째 질문', [new File(['a'], 'a.txt')]);
    });

    act(() => streams[0].onEnd());

    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '첫 답']);
    await act(async () => {
      finishUpload();
      await sending;
    });
  });
});
