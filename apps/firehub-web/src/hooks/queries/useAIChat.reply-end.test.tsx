/**
 * useAIChat — 여러 단계(turn) 답변이 끝나는 경로에서 보이던 글이 남는지 검증한다 (WD-1827).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { toast } from 'sonner';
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

/** 답변 중에 대화를 떠나는 두 길과 떠난 뒤의 대화 id */
const LEAVE: [string, (chat: ReturnType<typeof useAIChat>) => unknown, string | null][] = [
  ['새 대화', (chat: ReturnType<typeof useAIChat>) => chat.startNewSession(), null],
  ['다른 대화', (chat: ReturnType<typeof useAIChat>) => chat.loadSession('s2'), 's2'],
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

describe('답변 중에 대화를 떠날 때의 서버 실행 (WD-1842)', () => {
  it.each(LEAVE)('첫 응답 전에 %s로 떠나면 id 를 받는 대로 서버 실행을 취소하고 연결을 끊는다', async (_label, leave, sessionId) => {
    vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
    const result = await start('질문');

    await act(async () => {
      await leave(result.current);
    });
    expect(result.current.isStreaming).toBe(false);
    expect(streams[0].controller.signal.aborted).toBe(false);

    emit([{ type: 'init', sessionId: 's-late' }, { type: 'text', content: '늦은 글' }]);
    expect(vi.mocked(aiApi.cancelChat).mock.calls).toEqual([['s-late']]);
    expect(streams[0].controller.signal.aborted).toBe(true);
    // 옮겨 간 화면은 그대로다
    expect(aiApi.createSession).not.toHaveBeenCalled();
    expect(result.current.currentSessionId).toBe(sessionId);
    expect(result.current.messages).toEqual([]);
    expect(result.current.streamingMessage).toBeNull();
  });

  it.each(LEAVE)('첫 응답을 받은 뒤 %s로 떠나면 연결만 끊고 서버 실행은 취소하지 않는다', async (_label, leave) => {
    const result = await start('질문');
    emit([{ type: 'init', sessionId: 's1' }]);

    await act(async () => {
      await leave(result.current);
    });

    expect(streams[0].controller.signal.aborted).toBe(true);
    expect(aiApi.cancelChat).not.toHaveBeenCalled();
  });
});

describe('답변 중에 겹쳐 보낼 때 (WD-1842)', () => {
  const BUSY = '앞 질문을 보내는 중이거나 답변이 나오는 중이라 보내지 않았습니다. 잠시 후 다시 보내 주세요.';
  const LEFT = '대화가 바뀌어 보내지 않았습니다. 다시 보내 주세요.';
  type Result = Awaited<ReturnType<typeof start>>;

  /** 질문 하나를 보내고 보냈는지를 돌려준다 */
  async function send(result: Result, content: string, files?: File[]) {
    let sent!: boolean;
    await act(async () => {
      sent = await result.current.sendMessage(content, files);
    });
    return sent;
  }

  /** 파일 올리기를 붙잡은 채 파일이 딸린 질문을 보낸다 */
  function sendWhileUploading(result: Result) {
    let finish!: () => void;
    vi.mocked(uploadFiles).mockReturnValue(
      new Promise(resolve => {
        finish = () => resolve([]);
      }),
    );
    let sending!: Promise<boolean>;
    act(() => {
      sending = result.current.sendMessage('파일 질문', [new File(['a'], 'a.txt')]);
    });
    return async () => {
      let sent!: boolean;
      await act(async () => {
        finish();
        sent = await sending;
      });
      return sent;
    };
  }

  it('답변 중에 보낸 질문은 거절되고 앞 답변은 끝까지 나온다', async () => {
    const result = await start('질문');
    emit([{ type: 'init', sessionId: 's1' }, { type: 'text', content: '첫 글' }]);

    expect(await send(result, '둘째 질문')).toBe(false);
    expect(streams).toHaveLength(1);
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith(BUSY);
    expect(result.current.isStreaming).toBe(true);

    emit([{ type: 'text', content: ' 나머지' }, { type: 'done' }]);
    expect(result.current.messages.map(m => m.content)).toEqual(['질문', '첫 글 나머지']);
    expect(result.current.isStreaming).toBe(false);
  });

  it('거절된 뒤에도 앞 답변의 도구 결과가 목록을 새로 고친다', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    // 단언이 실패해도 prototype spy 가 다음 시험에 남지 않게 한다
    try {
      const result = await start('질문');
      await send(result, '둘째 질문');

      emit([
        { type: 'tool_use', toolName: 'create_dataset', input: {} },
        { type: 'tool_result', toolName: 'create_dataset', result: '{}' },
      ]);

      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['datasets'] });
    } finally {
      invalidate.mockRestore();
    }
  });

  it('거절된 뒤 중단하면 앞 답변의 서버 실행을 취소한다', async () => {
    vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
    const result = await start('질문');
    emit([{ type: 'init', sessionId: 's1' }]);
    await send(result, '둘째 질문');

    act(() => result.current.stopStreaming());

    expect(aiApi.cancelChat).toHaveBeenCalledWith('s1');
  });

  it.each<[string, (result: Result) => unknown]>([
    ['done', () => emit([{ type: 'done' }])],
    ['error 이벤트', () => emit([{ type: 'error', message: '실패' }])],
    ['session_busy', () => emit([{ type: 'error', code: 'session_busy', message: '처리 중' }])],
    ['onError', () => act(() => streams[0].onError(new Error('끊김')))],
    ['onEnd', () => act(() => streams[0].onEnd())],
    ['stopStreaming', result => act(() => result.current.stopStreaming())],
    ['startNewSession', result => act(() => result.current.startNewSession())],
    ['loadSession', result => act(() => result.current.loadSession('s2'))],
  ])('%s 뒤에는 다음 질문을 보낼 수 있다', async (_label, finish) => {
    const result = await start('질문');

    await finish(result);

    expect(await send(result, '다음 질문')).toBe(true);
    expect(streams).toHaveLength(2);
  });

  it('업로드가 실패한 뒤에도 다음 질문을 보낼 수 있다', async () => {
    vi.mocked(uploadFiles).mockRejectedValue(new Error('실패'));
    const result = await start();

    expect(await send(result, '파일 질문', [new File(['a'], 'a.txt')])).toBe(false);
    expect(await send(result, '다음 질문')).toBe(true);
  });

  it('첨부가 딸린 질문이 session_busy 로 거절되면 파일을 다시 붙이라고 알린다', async () => {
    vi.mocked(uploadFiles).mockResolvedValue([
      { id: 1, originalName: 'a.txt', mimeType: 'text/plain', fileSize: 1, fileCategory: 'TEXT', createdAt: '2026-12-24T00:00:00Z' },
    ]);
    const result = await start();
    await send(result, '파일 질문', [new File(['a'], 'a.txt')]);

    emit([{ type: 'error', code: 'session_busy', message: '처리 중입니다.' }]);

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('처리 중입니다. 첨부한 파일은 다시 붙여 주세요.');
    expect(result.current.messages).toEqual([]);
  });

  it('파일을 올리는 중에 보낸 질문은 거절된다', async () => {
    const result = await start();
    const finishUpload = sendWhileUploading(result);

    expect(await send(result, '둘째 질문')).toBe(false);
    expect(toast.info).toHaveBeenCalledWith(BUSY);

    expect(await finishUpload()).toBe(true);
    expect(streams).toHaveLength(1);
  });

  it('앞 전송의 늦은 종료가 새 답변의 보호를 풀지 않는다', async () => {
    const result = await start('질문');
    emit([{ type: 'done' }]);
    await send(result, '둘째 질문');

    act(() => streams[0].onEnd());

    expect(await send(result, '셋째 질문')).toBe(false);
  });

  it('앞 대화의 답변이 끝난 뒤 새 대화의 첫 응답 전 중단은 앞 대화를 취소하지 않는다', async () => {
    vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
    const result = await start('질문');
    emit([{ type: 'init', sessionId: 's-other' }, { type: 'done' }]);
    act(() => result.current.startNewSession());
    await send(result, '새 질문');

    act(() => result.current.stopStreaming());

    expect(aiApi.cancelChat).not.toHaveBeenCalledWith('s-other');
  });

  it('파일을 올리는 사이 새 대화에서 질문을 보냈으면 올린 질문은 보내지 않는다', async () => {
    const result = await start();
    const finishUpload = sendWhileUploading(result);
    act(() => result.current.startNewSession());
    expect(await send(result, '새 질문')).toBe(true);

    expect(await finishUpload()).toBe(false);
    expect(toast.info).toHaveBeenCalledWith(LEFT);
    expect(streams).toHaveLength(1);
    expect(result.current.isStreaming).toBe(true);
  });

  it.each(LEAVE)('파일을 올리는 사이 %s로 옮기면 보내지 않고 알린다 (WD-1843)', async (_label, leave, sessionId) => {
    const result = await start();
    const finishUpload = sendWhileUploading(result);
    await act(async () => {
      await leave(result.current);
    });

    expect(await finishUpload()).toBe(false);
    expect(streams).toHaveLength(0);
    expect(vi.mocked(toast.info).mock.calls).toEqual([[LEFT]]);
    expect(result.current.currentSessionId).toBe(sessionId);
    expect(result.current.messages).toEqual([]);
    expect(result.current.pendingUserMessage).toBeNull();
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.isUploading).toBe(false);
    // 다음 질문은 막히지 않는다
    expect(await send(result, '다음 질문')).toBe(true);
  });

  it('파일을 올리는 사이 다른 대화에 갔다가 돌아와도 보내지 않는다 (WD-1843)', async () => {
    const result = await start();
    await act(async () => {
      await result.current.loadSession('s1');
    });
    const finishUpload = sendWhileUploading(result);
    await act(async () => {
      await result.current.loadSession('s2');
    });
    await act(async () => {
      await result.current.loadSession('s1');
    });

    expect(await finishUpload()).toBe(false);
    expect(streams).toHaveLength(0);
    expect(toast.info).toHaveBeenCalledWith(LEFT);
  });
});
