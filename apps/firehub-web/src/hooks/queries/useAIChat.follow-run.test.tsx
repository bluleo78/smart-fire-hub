/**
 * useAIChat — 답변 스트림이 끊겨도 서버 작업을 이어 보고, 끝나면 기록으로 바꾸는지 검증한다 (WD-1876).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError } from 'axios';
import React from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi, AIChatHttpError, streamAIChat } from '@/api/ai';
import { client as apiClient } from '@/api/client';
import { uploadFiles } from '@/api/files';
import { getInvalidationKeys } from '@/components/ai/widgets/invalidationMap';
import { unloadBlocked } from '@/test/screenAssertions';
import type { AIMessage, AIRunStatus, AIStreamEvent } from '@/types/ai';

import { CANCEL_SETTLE_MS, RUN_POLL_MS, STREAM_SILENCE_MS } from './chat-run-follow';
import { useAIChat } from './useAIChat';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn(), getSessionMessages: vi.fn(), getChatStatus: vi.fn() },
  streamAIChat: vi.fn(),
  AIChatHttpError: class extends Error {},
}));
vi.mock('@/api/files', () => ({ uploadFiles: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

const streams: {
  onEvent: (e: AIStreamEvent) => void;
  onError: (error: Error) => void;
  onEnd: () => void;
  controller: AbortController;
}[] = [];

const INIT: AIStreamEvent = { type: 'init', sessionId: 's1' };
/** 결과까지 온 도구 하나와 아직 도는 도구 하나 */
const TOOLS: AIStreamEvent[] = [
  { type: 'tool_use', toolName: 'list_datasets', toolUseId: 't1', input: {} },
  { type: 'tool_result', toolUseId: 't1', result: '[]' },
  { type: 'tool_use', toolName: 'mcp__firehub__graphrag_ingest', toolUseId: 't2', input: { datasetId: 1 } },
];
const INGEST_KEYS = getInvalidationKeys('graphrag_ingest', { datasetId: 1 });
const BUSY_TOAST = '연결되지 않아 작업을 중단하지 못했습니다. 연결된 뒤 다시 눌러 주세요.';
const NOW = new Date('2026-03-01T00:00:00.000Z').getTime();

/** NOW 에서 offset ms 뒤의 시각 */
const at = (offset: number) => new Date(NOW + offset).toISOString();
const httpError = (status: number) =>
  new AxiosError('실패', 'ERR', undefined, undefined, { status, data: {} } as never);
const ok = (data: unknown) => Promise.resolve({ data } as never);

/** 서버가 저장한 이번 질문과 답변 */
const HISTORY: AIMessage[] = [
  { id: 'h1', role: 'user', content: '질문', timestamp: at(0) },
  { id: 'h2', role: 'assistant', content: '서버 답', timestamp: at(100) },
];

let queryClient: QueryClient;
let invalidate: ReturnType<typeof vi.spyOn>;

function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function setup() {
  return renderHook(() => useAIChat(), { wrapper });
}

/** 질문을 보낸 훅 */
async function start() {
  const hook = setup();
  await act(async () => { await hook.result.current.sendMessage('질문'); });
  return hook;
}

function emit(events: AIStreamEvent[], index = 0) {
  act(() => events.forEach(e => streams[index].onEvent(e)));
}

/** init·도구까지 받은 뒤 스트림이 닫힌 훅 */
async function disconnected() {
  const hook = await start();
  emit([INIT, { type: 'text', content: '보이던 글' }, ...TOOLS]);
  act(() => streams[0].onEnd());
  await tick();
  return hook;
}

/** 다음 조회부터 이 상태를 답한다 */
function serverStatus(status: AIRunStatus) {
  vi.mocked(aiApi.getChatStatus).mockImplementation(() => ok(status));
}

function finishedStatus(status: AIRunStatus['status'], extra: Partial<AIRunStatus> = {}): AIRunStatus {
  return { status, startedAt: at(0), elapsedMs: 1000, toolCalls: [], ...extra };
}

/** 무효화한 키 중 주어진 키와 같은 것의 수 */
const invalidated = (key: readonly unknown[]) =>
  invalidate.mock.calls.filter((call: unknown[]) => JSON.stringify((call[0] as { queryKey: unknown }).queryKey) === JSON.stringify(key)).length;

const contents = (messages: AIMessage[]) => messages.map(m => m.content);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  streams.length = 0;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(aiApi.createSession).mockResolvedValue({} as never);
  vi.mocked(aiApi.cancelChat).mockResolvedValue({} as never);
  vi.mocked(aiApi.getSessionMessages).mockImplementation(() => ok(HISTORY));
  serverStatus({ status: 'running' });
  vi.mocked(streamAIChat).mockImplementation((_msg, _sessionId, _files, onEvent, onError, onEnd) => {
    const controller = new AbortController();
    streams.push({ onEvent, onError, onEnd, controller });
    return controller;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('끊김을 알아챈다 (WD-1876)', () => {
  it.each([
    ['스트림이 닫힘', () => streams[0].onEnd()],
    ['네트워크 오류', () => streams[0].onError(new Error('network'))],
  ])('init 뒤 %s: 보이던 답변을 둔 채 이어 본다', async (_label, cut) => {
    const { result } = await start();
    emit([INIT, ...TOOLS]);
    act(() => cut());

    expect(result.current.runFollow).toEqual({ kind: 'disconnected', startedAtMs: NOW });
    expect(result.current.isStreaming).toBe(true);
    expect(result.current.isThinking).toBe(false);
    expect(result.current.messages).toEqual([]);
    expect(result.current.streamingMessage?.toolCalls?.[1]).toMatchObject({ startedAt: NOW });
    expect(result.current.streamingMessage?.toolCalls?.[1].result).toBeUndefined();
    expect(aiApi.getChatStatus).toHaveBeenCalledWith('s1', expect.any(AbortSignal));
  });

  it('확정된 턴이 있는 채 끊기면 activeReplyFrom 은 이번 답변의 첫 글을 가리킨다', async () => {
    const { result } = await start();
    emit([INIT, ...TOOLS, { type: 'turn' }, { type: 'text', content: '다음 글' }]);
    act(() => streams[0].onEnd());
    await tick();

    expect(result.current.runFollow?.kind).toBe('disconnected');
    expect(result.current.activeReplyFrom).toBe(1);
    expect(result.current.messages[1].toolCalls?.[1].result).toBeUndefined();
  });

  it('서버가 알려 준 지난 시간으로 시작 시각을 맞춘다', async () => {
    serverStatus({ status: 'running', elapsedMs: 60_000 });
    const { result } = await disconnected();
    expect(result.current.runFollow?.startedAtMs).toBe(NOW - 60_000);
  });

  it.each([
    ['네트워크 오류', () => new Error('network'), '오류: 네트워크 연결에 실패했습니다. 다시 시도해주세요.'],
    [
      '4xx',
      () => Object.assign(new (AIChatHttpError as unknown as new () => Error)(), { status: 400, serverMessage: '거절' }),
      '오류: 거절',
    ],
  ])('init 전 %s는 지금처럼 오류로 끝낸다', async (_label, error, notice) => {
    const { result } = await start();
    act(() => streams[0].onError(error()));

    expect(contents(result.current.messages)).toEqual(['질문', notice]);
    expect(result.current.runFollow).toBeNull();
    expect(result.current.isStreaming).toBe(false);
    expect(aiApi.getChatStatus).not.toHaveBeenCalled();
  });

  it('done 뒤에 닫히면 조회하지 않는다', async () => {
    const { result } = await start();
    emit([INIT, { type: 'text', content: '답' }, { type: 'done' }]);
    act(() => streams[0].onEnd());
    await tick(STREAM_SILENCE_MS);

    expect(result.current.runFollow).toBeNull();
    expect(aiApi.getChatStatus).not.toHaveBeenCalled();
  });

  it('ping 이 30초마다 오면 5분이 지나도 끊김이 아니다', async () => {
    const { result } = await start();
    emit([INIT]);
    for (let i = 0; i < 11; i += 1) {
      await tick(30_000);
      emit([{ type: 'ping' }]);
    }

    expect(result.current.runFollow).toBeNull();
    expect(aiApi.getChatStatus).not.toHaveBeenCalled();
  });

  it('90초 동안 아무것도 없으면 스트림을 버리고 이어 보며, 늦은 이벤트는 무시한다', async () => {
    const { result } = await start();
    emit([INIT, { type: 'text', content: '보이던 글' }]);
    await tick(STREAM_SILENCE_MS - 1);
    expect(result.current.runFollow).toBeNull();
    await tick(1);

    expect(result.current.runFollow?.kind).toBe('disconnected');
    expect(streams[0].controller.signal.aborted).toBe(true);
    emit([{ type: 'text', content: '늦은 글' }, { type: 'done' }]);
    act(() => streams[0].onEnd());
    expect(result.current.streamingMessage?.content).toBe('보이던 글');
    expect(result.current.isStreaming).toBe(true);
    expect(result.current.messages).toEqual([]);
  });

  it('끊긴 뒤 받은 기록의 화면 이동은 저절로 하지 않는다', async () => {
    const input = { route: '/data' };
    vi.mocked(aiApi.getSessionMessages).mockImplementation(() =>
      ok([HISTORY[0], { ...HISTORY[1], toolCalls: [{ name: 'navigate_to', input }] }]));
    const { result } = await disconnected();
    serverStatus(finishedStatus('succeeded'));
    await tick(RUN_POLL_MS);

    expect(result.current.claimAutoNavigate(result.current.messages[1].toolCalls![0].input)).toBe(false);
  });

  it('이어 보는 중에는 새로 고침을 막지 않고, 받는 중에는 막는다', async () => {
    await start();
    emit([INIT]);
    expect(unloadBlocked()).toBe(true);
    act(() => streams[0].onEnd());
    expect(unloadBlocked()).toBe(false);
  });
});

describe('서버 작업이 끝나면 (WD-1876)', () => {
  it('succeeded: 기록으로 한 번에 바꾸고 서버가 알려 준 도구로 화면을 다시 읽는다', async () => {
    const snapshots: number[] = [];
    const hook = renderHook(
      () => {
        const chat = useAIChat();
        snapshots.push(chat.messages.length);
        return chat;
      },
      { wrapper },
    );
    await act(async () => { await hook.result.current.sendMessage('질문'); });
    emit([INIT, ...TOOLS, { type: 'turn' }]);
    act(() => streams[0].onEnd());
    await tick();
    invalidate.mockClear();
    snapshots.length = 0;
    const ingest = { name: 'graphrag_ingest', input: { datasetId: 1 } };
    serverStatus(finishedStatus('succeeded', { toolCalls: [ingest, ingest] }));
    await tick(RUN_POLL_MS);

    const { result } = hook;
    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
    expect(snapshots).not.toContain(0);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.runFollow).toBeNull();
    expect(result.current.streamingMessage).toBeNull();
    expect(result.current.pendingUserMessage).toBeNull();
    INGEST_KEYS.forEach(key => expect(invalidated(key)).toBe(1));
  });

  it.each([
    ['실패', '오류: 실패'],
    ['max_turns_exceeded', '대화 턴 수가 초과되었습니다. 이어서 대화하시려면 메시지를 보내주세요.'],
  ])('failed(%s): 기록에 스트림 error 와 같은 안내를 붙인다', async (message, notice) => {
    const { result } = await disconnected();
    serverStatus(finishedStatus('failed', { message }));
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(['질문', '서버 답', notice]);
    expect(result.current.isStreaming).toBe(false);
  });

  it.each<[AIRunStatus['status'], string[]]>([
    ['failed', ['질문', '보이던 글', '오류: 인증 실패']],
    ['succeeded', ['질문', '보이던 글', '작업 결과 확인 불가']],
    ['cancelled', ['질문', '보이던 글']],
  ])('%s 인데 기록에 이번 답변이 없으면 보이던 질문과 글을 남긴다', async (status, expected) => {
    // 앞 대화만 저장돼 있다
    vi.mocked(aiApi.getSessionMessages).mockImplementation(() =>
      ok([{ id: 'old', role: 'assistant', content: '앞 답', timestamp: at(-60_000) }]));
    const { result } = await disconnected();
    serverStatus(finishedStatus(status, { message: '인증 실패' }));
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(expected);
    expect(result.current.isStreaming).toBe(false);
  });

  it('cancelled: 기록만 보인다', async () => {
    const { result } = await disconnected();
    serverStatus(finishedStatus('cancelled'));
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
  });

  it('unknown: 보이던 글을 확정하고 결과 없는 도구만 확인 불가로 두며 안내를 하나 붙인다', async () => {
    const { result } = await disconnected();
    invalidate.mockClear();
    serverStatus({ status: 'unknown' });
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(['질문', '보이던 글', '작업 결과 확인 불가']);
    expect(result.current.messages[2].notice).toBe('run-unknown');
    const [done, pending] = result.current.messages[1].toolCalls!;
    expect(done.resultUnknown).toBeUndefined();
    expect(done.result).toBe('[]');
    expect(pending.resultUnknown).toBe(true);
    INGEST_KEYS.forEach(key => expect(invalidated(key)).toBe(1));
    expect(result.current.isStreaming).toBe(false);
    expect(aiApi.getSessionMessages).not.toHaveBeenCalled();
  });

  it('조회가 502 면 확인 불가로 단정하지 않고 계속 묻는다', async () => {
    const { result } = await disconnected();
    vi.mocked(aiApi.getChatStatus).mockRejectedValue(httpError(502));
    await tick(RUN_POLL_MS * 3);

    expect(result.current.runFollow?.kind).toBe('disconnected');
    serverStatus(finishedStatus('succeeded'));
    await tick(RUN_POLL_MS);
    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
  });

  it('기록 읽기가 500 이면 계속 이어 보다가 다음에 바꾼다', async () => {
    const { result } = await disconnected();
    vi.mocked(aiApi.getSessionMessages).mockRejectedValueOnce(httpError(500));
    serverStatus(finishedStatus('succeeded'));
    await tick(RUN_POLL_MS);
    expect(result.current.runFollow).not.toBeNull();
    expect(result.current.messages).toEqual([]);
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
    expect(result.current.runFollow).toBeNull();
  });

  it.each([403, 404])('기록 읽기가 %i 면 보이던 글을 확정하고 확인 불가를 알린다', async (code) => {
    const { result } = await disconnected();
    vi.mocked(aiApi.getSessionMessages).mockRejectedValue(httpError(code));
    serverStatus(finishedStatus('succeeded'));
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(['질문', '보이던 글', '작업 결과 확인 불가']);
    expect(result.current.isStreaming).toBe(false);
  });
});

describe('기록을 읽을 수 없어도 서버가 알려 준 결과는 그대로 보인다 (WD-1876)', () => {
  it.each([
    ['failed', ['질문', '보이던 글', '오류: 한도 초과']],
    ['cancelled', ['질문', '보이던 글']],
  ] as const)('%s', async (status, expected) => {
    const { result } = await disconnected();
    vi.mocked(aiApi.getSessionMessages).mockRejectedValue(httpError(403));
    serverStatus(finishedStatus(status, { message: '한도 초과' }));
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(expected);
    expect(result.current.isStreaming).toBe(false);
  });
});

describe('끝나지 못한 도구는 완료로 보이지 않는다 (WD-1876)', () => {
  const ingest = { name: 'graphrag_ingest', input: {} };
  const old = { id: 'old', role: 'assistant' as const, content: '앞 답', toolCalls: [ingest], timestamp: at(-60_000) };

  it.each([
    ['cancelled', true],
    ['failed', true],
    ['succeeded', undefined],
  ] as const)('%s: 기록에서 결과 없는 도구의 확인 불가 표시는 %s — 앞 답변은 그대로 둔다', async (status, unknown) => {
    vi.mocked(aiApi.getSessionMessages).mockImplementation(() =>
      ok([old, HISTORY[0], { ...HISTORY[1], toolCalls: [{ ...ingest, result: '[]' }, ingest] }]));
    const { result } = await disconnected();
    serverStatus(finishedStatus(status, { message: '실패' }));
    await tick(RUN_POLL_MS);

    const { messages } = result.current;
    expect(messages[0].toolCalls![0].resultUnknown).toBeUndefined();
    expect(messages[2].toolCalls!.map(c => c.resultUnknown)).toEqual([undefined, unknown]);
  });

  it('취소한 작업의 끝을 확인하지 못해도 보이던 도구를 확인 불가로 둔다', async () => {
    const { result } = await disconnected();
    await act(async () => { result.current.stopStreaming(); });
    await tick(CANCEL_SETTLE_MS);

    expect(result.current.messages[1].toolCalls!.map(c => c.resultUnknown)).toEqual([undefined, true]);
  });
});

describe('이어 보는 중 중단 (WD-1876)', () => {
  it('취소가 성공하면 보이던 글을 남기고 끝낸다. 두 번 눌러도 요청은 하나다', async () => {
    const { result } = await disconnected();
    await act(async () => {
      result.current.stopStreaming();
      result.current.stopStreaming();
    });
    await tick(CANCEL_SETTLE_MS);

    expect(aiApi.cancelChat).toHaveBeenCalledExactlyOnceWith('s1');
    expect(contents(result.current.messages)).toEqual(['질문', '보이던 글']);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.runFollow).toBeNull();
  });

  it('취소가 실패하면 알리고 계속 이어 본다', async () => {
    const { result } = await disconnected();
    vi.mocked(aiApi.cancelChat).mockRejectedValueOnce(new AxiosError('Network Error'));
    await act(async () => { result.current.stopStreaming(); });

    expect(toast.error).toHaveBeenCalledWith(BUSY_TOAST, { position: 'top-center' });
    expect(result.current.runFollow?.kind).toBe('disconnected');
    expect(result.current.isStreaming).toBe(true);
    expect(result.current.streamingMessage?.content).toBe('보이던 글');
    // 다시 누르면 다시 요청한다
    await act(async () => { result.current.stopStreaming(); });
    await tick(CANCEL_SETTLE_MS);
    expect(aiApi.cancelChat).toHaveBeenCalledTimes(2);
    expect(result.current.isStreaming).toBe(false);
  });
});

describe('끝난 직후 누른 중단 (WD-1876)', () => {
  it.each([
    ['succeeded', ['질문', '서버 답']],
    ['failed', ['질문', '서버 답', '오류: 실패']],
    ['cancelled', ['질문', '서버 답']],
  ] as const)('취소 뒤 상태가 %s 면 정상 끝남처럼 결과와 화면을 다시 읽는다', async (status, expected) => {
    const { result } = await disconnected();
    invalidate.mockClear();
    serverStatus(finishedStatus(status, { message: '실패', toolCalls: [{ name: 'graphrag_ingest', input: { datasetId: 1 } }] }));
    await act(async () => { result.current.stopStreaming(); });

    expect(contents(result.current.messages)).toEqual(expected);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.runFollow).toBeNull();
    INGEST_KEYS.forEach(key => expect(invalidated(key)).toBe(1));
  });

  it.each([
    ['running', () => ok({ status: 'running' })],
    ['unknown', () => ok({ status: 'unknown' })],
    ['조회 실패', () => Promise.reject(httpError(502))],
  ])('취소 뒤 상태가 %s 면 보이던 글을 남기고 멈추되, 보이던 도구가 바꾼 화면은 다시 읽는다', async (_label, respond) => {
    const { result } = await disconnected();
    vi.mocked(aiApi.getChatStatus).mockImplementation(respond as never);
    invalidate.mockClear();
    await act(async () => { result.current.stopStreaming(); });
    await tick(CANCEL_SETTLE_MS);

    INGEST_KEYS.forEach(key => expect(invalidated(key)).toBe(1));

    expect(contents(result.current.messages)).toEqual(['질문', '보이던 글']);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.runFollow).toBeNull();
    expect(aiApi.getSessionMessages).not.toHaveBeenCalled();
  });

  it('취소를 받은 서버가 정리하는 동안 기다렸다가 끝나면 기록을 읽는다', async () => {
    const { result } = await disconnected();
    await act(async () => { result.current.stopStreaming(); });
    expect(result.current.isStreaming).toBe(true);
    serverStatus(finishedStatus('cancelled'));
    await tick(1000);

    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
    expect(result.current.isStreaming).toBe(false);
  });

  it('기록 읽기가 일시 실패하면 계속 이어 보다가 다음에 바꾼다', async () => {
    const { result } = await disconnected();
    vi.mocked(aiApi.getSessionMessages).mockRejectedValueOnce(httpError(500));
    serverStatus(finishedStatus('succeeded'));
    await act(async () => { result.current.stopStreaming(); });
    await tick();

    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
    expect(result.current.runFollow).toBeNull();
  });
});

describe('이어 보던 대화를 떠나면 (WD-1876)', () => {
  const LEAVE: [string, (chat: ReturnType<typeof useAIChat>) => unknown, string[]][] = [
    ['새 대화', chat => chat.startNewSession(), []],
    ['다른 대화', chat => chat.loadSession('s2'), ['다른 대화']],
    ['삭제', chat => chat.handleSessionDeleted('s1'), []],
  ];
  const otherHistory = () => ok([{ id: 'o', role: 'user', content: '다른 대화', timestamp: at(0) }]);

  it.each(LEAVE)('%s: 조회를 멈추고 늦은 상태 응답이 섞이지 않는다', async (label, leave, expected) => {
    const { result } = await disconnected();
    let late!: (v: unknown) => void;
    vi.mocked(aiApi.getChatStatus).mockImplementationOnce(() => new Promise(resolve => { late = resolve; }) as never);
    await tick(RUN_POLL_MS);
    vi.mocked(aiApi.getSessionMessages).mockImplementation(otherHistory);
    serverStatus({ status: 'unknown' });
    await act(async () => { await leave(result.current); });
    const calls = vi.mocked(aiApi.getChatStatus).mock.calls.length;
    late({ data: finishedStatus('succeeded') });
    await tick(RUN_POLL_MS * 3);

    expect(vi.mocked(aiApi.getChatStatus).mock.calls).toHaveLength(calls);
    expect(contents(result.current.messages)).toEqual(expected);
    expect(result.current.runFollow).toBeNull();
    expect(result.current.isStreaming).toBe(false);
    expect(vi.mocked(aiApi.cancelChat).mock.calls).toEqual(label === '삭제' ? [['s1']] : []);
  });

  it.each(LEAVE)('%s: 늦은 기록 응답이 새 대화를 바꾸지 않는다', async (_label, leave, expected) => {
    const { result } = await disconnected();
    let late!: (v: unknown) => void;
    vi.mocked(aiApi.getSessionMessages).mockImplementationOnce(() => new Promise(resolve => { late = resolve; }) as never);
    serverStatus(finishedStatus('succeeded'));
    await tick(RUN_POLL_MS);
    vi.mocked(aiApi.getSessionMessages).mockImplementation(otherHistory);
    serverStatus({ status: 'unknown' });
    await act(async () => { await leave(result.current); });
    late({ data: HISTORY });
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(expected);
  });

  it('언마운트하면 더 묻지 않는다', async () => {
    const hook = await disconnected();
    hook.unmount();
    await tick(RUN_POLL_MS * 3);
    expect(aiApi.getChatStatus).toHaveBeenCalledTimes(1);
  });

  it('언마운트한 뒤 스트림이 닫혀도 묻지 않는다', async () => {
    const hook = await start();
    emit([INIT]);
    hook.unmount();
    streams[0].onEnd();
    await tick(STREAM_SILENCE_MS);
    expect(aiApi.getChatStatus).not.toHaveBeenCalled();
  });
});

describe('이어 보는 중 새 질문 (WD-1876)', () => {
  const RUNNING_TOAST = '앞 작업이 서버에서 계속되고 있습니다. 끝난 뒤 다시 보내 주세요.';
  const attachment = () => [new File(['a'], 'a.txt')];

  /** 보내고 결과(보냈는지)를 돌려준다 */
  async function send(chat: ReturnType<typeof useAIChat>, files?: File[]) {
    let sent: boolean | undefined;
    await act(async () => { sent = await chat.sendMessage('둘째 질문', files); });
    return sent;
  }

  it('보내지 않고 안내하며, 이어 보던 것은 그대로 두었다가 끝나면 기록을 보인다', async () => {
    const { result } = await disconnected();
    expect(await send(result.current, attachment())).toBe(false);

    expect(toast.info).toHaveBeenCalledWith(RUNNING_TOAST);
    expect(streams).toHaveLength(1);
    expect(uploadFiles).not.toHaveBeenCalled();
    expect(result.current.runFollow?.kind).toBe('disconnected');
    expect(result.current.isStreaming).toBe(true);
    expect(result.current.streamingMessage?.content).toBe('보이던 글');
    expect(result.current.messages).toEqual([]);
    serverStatus(finishedStatus('succeeded'));
    await tick(RUN_POLL_MS);
    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
  });

  it('중단이 성공한 뒤의 전송은 나간다', async () => {
    const { result } = await disconnected();
    serverStatus(finishedStatus('cancelled'));
    act(() => result.current.stopStreaming());

    expect(await send(result.current)).toBe(true);
    expect(streams).toHaveLength(2);
    expect(result.current.runFollow).toBeNull();
    expect(result.current.pendingUserMessage).toBe('둘째 질문');
  });

  it('중단이 실패하면 전송도 막힌다', async () => {
    const { result } = await disconnected();
    vi.mocked(aiApi.cancelChat).mockRejectedValueOnce(new AxiosError('Network Error'));
    act(() => result.current.stopStreaming());

    expect(await send(result.current)).toBe(false);
    expect(toast.info).toHaveBeenCalledWith(RUNNING_TOAST);
    expect(streams).toHaveLength(1);
    expect(result.current.runFollow?.kind).toBe('disconnected');
  });

  // WD-1842 가 답변 중의 전송을 막고 WD-1843 이 올리는 중 대화를 연 전송을 버려, 올리는 사이 이어 보기는
  // 연 대화의 첫 상태 조회가 일시 실패해 뒤에서 다시 묻는 때에만 시작된다
  it('파일을 올리는 사이 이어 보기가 시작되면 보내지 않는다', async () => {
    const { result } = setup();
    vi.mocked(aiApi.getChatStatus).mockRejectedValueOnce(httpError(502));
    await act(async () => { await result.current.loadSession('s2'); });
    await tick();
    let finishUpload!: () => void;
    vi.mocked(uploadFiles).mockReturnValue(new Promise(resolve => { finishUpload = () => resolve([]); }));
    let sending!: Promise<boolean>;
    act(() => { sending = result.current.sendMessage('둘째 질문', attachment()); });
    await tick(RUN_POLL_MS);
    expect(result.current.runFollow?.kind).toBe('resumed');
    let sent: boolean | undefined;
    await act(async () => {
      finishUpload();
      sent = await sending;
    });

    expect(sent).toBe(false);
    expect(toast.info).toHaveBeenCalledWith(RUNNING_TOAST);
    expect(streams).toHaveLength(0);
    expect(result.current.isUploading).toBe(false);
    expect(result.current.runFollow?.kind).toBe('resumed');
    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
  });
});

describe('대화를 다시 열 때 (WD-1876)', () => {
  async function load() {
    const hook = setup();
    await act(async () => { await hook.result.current.loadSession('s1'); });
    await tick();
    return hook;
  }

  it('running 이면 기록을 보이고 이어 보다가 끝나면 기록을 바꾼다', async () => {
    vi.mocked(aiApi.getSessionMessages).mockImplementationOnce(() => ok([HISTORY[0]]));
    serverStatus({ status: 'running', startedAt: at(0), elapsedMs: 30_000 });
    const { result } = await load();

    expect(result.current.runFollow).toEqual({ kind: 'resumed', startedAtMs: NOW - 30_000, replyStartedAt: at(0) });
    expect(result.current.isStreaming).toBe(true);
    expect(contents(result.current.messages)).toEqual(['질문']);
    expect(result.current.activeReplyFrom).toBe(0);
    serverStatus(finishedStatus('succeeded'));
    await tick(RUN_POLL_MS);
    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
    expect(result.current.isStreaming).toBe(false);
  });

  it.each([
    ['unknown', () => ok({ status: 'unknown' })],
    ['succeeded', () => ok(finishedStatus('succeeded'))],
    ['거절(403)', () => Promise.reject(httpError(403))],
  ])('%s 면 지금과 같다', async (_label, respond) => {
    vi.mocked(aiApi.getChatStatus).mockImplementation(respond as never);
    const { result } = await load();
    await tick(RUN_POLL_MS * 2);

    expect(aiApi.getChatStatus).toHaveBeenCalledTimes(1);
    expect(result.current.runFollow).toBeNull();
    expect(result.current.isStreaming).toBe(false);
    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
  });

  it('다시 열어 이어 보는 중에 중단하면 보이던 기록을 둔 채 멈춘다', async () => {
    serverStatus({ status: 'running', startedAt: at(0), elapsedMs: 30_000 });
    const { result } = await load();
    await act(async () => { result.current.stopStreaming(); });
    await tick(CANCEL_SETTLE_MS);

    expect(aiApi.cancelChat).toHaveBeenCalledExactlyOnceWith('s1');
    expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.runFollow).toBeNull();
  });

  it('다시 열어 이어 보는 중에 unknown 이면 결과 없는 도구를 확인 불가로 두고 안내를 붙인다', async () => {
    const pending: AIMessage = { ...HISTORY[1], toolCalls: [{ name: 'graphrag_ingest', input: { datasetId: 1 } }] };
    vi.mocked(aiApi.getSessionMessages).mockImplementation(() => ok([HISTORY[0], pending]));
    serverStatus({ status: 'running', startedAt: at(0), elapsedMs: 30_000 });
    const { result } = await load();
    invalidate.mockClear();
    serverStatus({ status: 'unknown' });
    await tick(RUN_POLL_MS);

    expect(contents(result.current.messages)).toEqual(['질문', '서버 답', '작업 결과 확인 불가']);
    expect(result.current.messages[1].toolCalls![0].resultUnknown).toBe(true);
    INGEST_KEYS.forEach(key => expect(invalidated(key)).toBe(1));
    expect(result.current.isStreaming).toBe(false);
  });

  it.each(['succeeded', 'failed', 'cancelled'] as const)(
    '기록을 읽은 뒤 끝난 작업(%s)이면 기록을 한 번 더 읽어 빠진 답변을 채운다',
    async (status) => {
      // 첫 기록은 끝나기 전, 상태는 끝난 뒤
      vi.mocked(aiApi.getSessionMessages).mockImplementationOnce(() => ok([HISTORY[0]]));
      serverStatus(finishedStatus(status, { toolCalls: [{ name: 'graphrag_ingest', input: { datasetId: 1 } }] }));
      const { result } = await load();

      expect(contents(result.current.messages)).toEqual(['질문', '서버 답']);
      expect(aiApi.getSessionMessages).toHaveBeenCalledTimes(2);
      INGEST_KEYS.forEach(key => expect(invalidated(key)).toBe(1));
      expect(result.current.isStreaming).toBe(false);
      expect(result.current.isLoadingHistory).toBe(false);
    },
  );

  it('다시 읽은 기록이 같으면 화면을 바꾸지 않고, 다시 읽기가 실패해도 조용하다', async () => {
    serverStatus(finishedStatus('succeeded'));
    vi.mocked(aiApi.getSessionMessages).mockImplementation(() => ok(structuredClone(HISTORY)));
    const first = await load();
    expect(aiApi.getSessionMessages).toHaveBeenCalledTimes(2);
    expect(invalidate).not.toHaveBeenCalled();
    first.unmount();

    vi.mocked(aiApi.getSessionMessages)
      .mockImplementationOnce(() => ok([HISTORY[0]]))
      .mockImplementationOnce(() => Promise.reject(httpError(500)));
    const second = await load();
    expect(contents(second.result.current.messages)).toEqual(['질문']);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('기록으로 바꿔도 받아 둔 이미지 미리보기는 남고 다시 받지 않는다', async () => {
    const image = { id: 7, name: 'a.png', mimeType: 'image/png', fileSize: 1, category: 'IMAGE' } as never;
    const withImage = [{ ...HISTORY[0], attachments: [image] }, HISTORY[1]];
    vi.mocked(aiApi.getSessionMessages).mockImplementation(() => ok(structuredClone(withImage)));
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ data: new Blob(['x']) } as never);
    serverStatus({ status: 'running', startedAt: at(0), elapsedMs: 0 });
    const { result } = await load();
    const url = result.current.messages[0].attachments![0].previewUrl;
    expect(url).toBeTruthy();
    serverStatus(finishedStatus('succeeded'));
    await tick(RUN_POLL_MS);

    expect(result.current.runFollow).toBeNull();
    expect(result.current.messages[0].attachments![0].previewUrl).toBe(url);
    expect(get).toHaveBeenCalledTimes(1);
    get.mockRestore();
  });

  it('상태 조회가 일시 실패하면 뒤에서 다시 물어 도는 작업을 이어 본다', async () => {
    vi.mocked(aiApi.getChatStatus).mockRejectedValueOnce(httpError(502));
    const { result } = await load();
    expect(result.current.runFollow).toBeNull();
    await tick(RUN_POLL_MS);
    expect(result.current.runFollow?.kind).toBe('resumed');
  });

  it('상태 조회를 다시 묻기 전에 새 질문을 보냈거나 떠났으면 더 묻지 않는다', async () => {
    vi.mocked(aiApi.getChatStatus).mockImplementation(() => Promise.reject(httpError(502)));
    const sent = await load();
    await act(async () => { await sent.result.current.sendMessage('둘째 질문'); });
    const left = await load();
    left.unmount();
    await tick(RUN_POLL_MS * 3);

    expect(sent.result.current.pendingUserMessage).toBe('둘째 질문');
    expect(aiApi.getChatStatus).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['running', { status: 'running' }, false],
    ['unknown', { status: 'unknown' }, true],
  ] as const)('상태 응답 전에 보낸 새 질문은 답을 기다린다 — %s', async (_label, data, expected) => {
    let late!: (v: unknown) => void;
    vi.mocked(aiApi.getChatStatus).mockImplementationOnce(() => new Promise(resolve => { late = resolve; }) as never);
    const { result } = await load();
    let sent: boolean | undefined;
    act(() => { void result.current.sendMessage('둘째 질문').then(v => { sent = v; }); });
    await tick();
    expect(streams).toHaveLength(0);
    late({ data });
    await tick();

    expect(sent).toBe(expected);
    expect(streams).toHaveLength(expected ? 1 : 0);
    expect(result.current.runFollow?.kind).toBe(expected ? undefined : 'resumed');
  });
});
