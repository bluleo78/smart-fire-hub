/**
 * useAIChat — 도구 결과를 부른 도구에 붙인다 (WD-1793).
 *
 * 도구를 여럿 함께 부르면 결과는 부른 순서와 다르게 올 수 있다. tool_use·tool_result 의 toolUseId 로 짝을 지어
 * 결과·실패 표시·캔버스 위젯·화면 갱신이 각각 그 도구에 적용되는지, id 가 없는 결과는 종전대로 마지막 도구에 붙는지 검증한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { aiApi, streamAIChat } from '@/api/ai';
import type { AIStreamEvent } from '@/types/ai';

import { useAIChat } from './useAIChat';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn() },
  streamAIChat: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

const BIND_TOOL = 'mcp__firehub__graphrag_bind_ontology';
const CHART_TOOL = 'mcp__firehub__show_chart';

/** streamAIChat 에 넘어간 이벤트 콜백 — 시험이 서버 이벤트를 흘려 넣는다 */
let onEvent: (e: AIStreamEvent) => void;
/** 화면 갱신(무효화)을 시험이 볼 수 있게 시험마다 새로 만든다 */
let queryClient: QueryClient;
let invalidate: MockInstance<QueryClient['invalidateQueries']>;
const onCanvasWidget = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  vi.mocked(streamAIChat).mockImplementation((_msg, _sessionId, _files, handler) => {
    onEvent = handler;
    return new AbortController();
  });
  vi.mocked(aiApi.createSession).mockResolvedValue({} as never);
});

function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** 훅을 띄우고 메시지를 보낸 뒤, 이벤트 주입기와 받는 중·확정된 도구 조회기를 돌려준다 */
async function startStream() {
  const { result } = renderHook(() => useAIChat({ onCanvasWidget }), { wrapper });
  await act(async () => {
    await result.current.sendMessage('연결해 줘');
  });
  return {
    result,
    emit: (...events: AIStreamEvent[]) => act(() => events.forEach((e) => onEvent(e))),
    calls: () => result.current.streamingMessage?.toolCalls ?? [],
    committed: () => result.current.messages.flatMap((m) => m.toolCalls ?? []),
  };
}

const invalidatedKeys = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey);

const toolUse = (toolName: string, toolUseId: string | undefined, input: Record<string, unknown> = {}): AIStreamEvent => ({
  type: 'tool_use',
  toolName,
  toolUseId,
  input,
});

const bind = (toolUseId: string | undefined, datasetId: number) => toolUse(BIND_TOOL, toolUseId, { datasetId });

const done = (toolUseId: string | undefined, result: string, isError?: boolean): AIStreamEvent => ({
  type: 'tool_result',
  toolUseId,
  result,
  isError,
});

describe('도구 결과를 부른 도구에 붙인다 (WD-1793)', () => {
  it('둘을 함께 부르고 결과가 거꾸로 와도 결과·실패 표시·화면 갱신이 각 도구에 맞는다', async () => {
    const { emit, calls } = await startStream();

    emit(bind('a', 5), bind('b', 6), done('b', 'B', true));
    expect(calls()[0].result).toBeUndefined();
    expect(calls()[1]).toMatchObject({ result: 'B', isError: true });
    expect(invalidatedKeys()).toContainEqual(['datasets', 6, 'mapping']);
    expect(invalidatedKeys()).not.toContainEqual(['datasets', 5, 'mapping']);

    emit(done('a', 'A', false));
    expect(calls()[0]).toMatchObject({ result: 'A', isError: false });
    expect(calls()[1]).toMatchObject({ result: 'B', isError: true });
    expect(invalidatedKeys()).toContainEqual(['datasets', 5, 'mapping']);
  });

  it('같은 위젯 도구를 함께 불러도 캔버스 콜백의 id 와 입력이 각각 다르다', async () => {
    const INPUT_A = { title: '월별' };
    const INPUT_B = { title: '지역별' };
    const { emit } = await startStream();

    emit(
      toolUse(CHART_TOOL, 'a', INPUT_A),
      toolUse(CHART_TOOL, 'b', INPUT_B),
      done('a', 'A'),
      done('b', 'B'),
    );

    expect(onCanvasWidget.mock.calls.map(([w]) => w.id)).toEqual(['live-tool-1', 'live-tool-2']);
    expect(onCanvasWidget.mock.calls.map(([w]) => w.input)).toEqual([INPUT_A, INPUT_B]);
  });

  it('toolUseId 가 없는 결과는 마지막 도구에 붙는다', async () => {
    const { emit, calls } = await startStream();

    emit(bind(undefined, 5), bind(undefined, 6), done(undefined, 'R'));

    expect(calls()[0].result).toBeUndefined();
    expect(calls()[1].result).toBe('R');
    expect(onCanvasWidget.mock.calls[0][0].id).toBe('live-tool-2');
  });

  it('tool_use 에 id 가 없었으면 결과에만 id 가 있어도 마지막 도구에 붙는다', async () => {
    const { emit, calls } = await startStream();

    emit(bind(undefined, 5), done('a', 'R'));

    expect(calls()[0].result).toBe('R');
  });

  it('모르는 id 의 결과는 어느 도구도 고치지 않는다', async () => {
    const { emit, calls } = await startStream();

    emit(bind('a', 5), done('x', 'X'));

    expect(calls()[0].result).toBeUndefined();
    expect(onCanvasWidget).not.toHaveBeenCalled();
    expect(invalidatedKeys()).toEqual([]);
  });

  it('결과를 붙여도 앞서 받은 toolCall 객체를 제자리에서 고치지 않는다', async () => {
    const { emit, calls } = await startStream();
    emit(bind('a', 5));
    const before = calls()[0];

    emit(done('a', 'A'));

    expect(before.result).toBeUndefined();
    expect(calls()[0].result).toBe('A');
    // 입력 객체는 같은 객체여야 한다 — 자동 이동 권한(WD-1788)의 키
    expect(calls()[0].input).toBe(before.input);
  });

  it('앞선 tool_use 없이 온 결과는 오류 없이 넘어가고 메시지에 빈 toolCalls 배열을 남기지 않는다 (WD-1793)', async () => {
    const { result, emit } = await startStream();

    emit(done('x', 'X'), done(undefined, 'Y'), { type: 'text', content: '끝' });
    expect(result.current.streamingMessage?.toolCalls).toBeUndefined();

    emit({ type: 'done' });
    expect(result.current.messages.at(-1)).toMatchObject({ role: 'assistant', content: '끝' });
    expect(result.current.messages.filter((m) => m.toolCalls !== undefined)).toEqual([]);
    expect(onCanvasWidget).not.toHaveBeenCalled();
  });

  it('결과 사이에 턴이 확정돼도 늦은 결과가 확정된 메시지의 그 도구에 붙고 화면도 갱신한다 (WD-1793)', async () => {
    const { result, emit } = await startStream();

    emit(
      bind('a', 5),
      bind('b', 6),
      done('a', 'A'),
      { type: 'turn' },
      done('b', 'B', true),
      { type: 'turn' },
      { type: 'text', content: '끝' },
      { type: 'done' },
    );

    const committed = result.current.messages.find((m) => m.toolCalls)!;
    expect(committed.toolCalls).toMatchObject([
      { toolUseId: 'a', result: 'A' },
      { toolUseId: 'b', result: 'B', isError: true },
    ]);
    expect(invalidatedKeys()).toContainEqual(['datasets', 6, 'mapping']);
    expect(onCanvasWidget.mock.calls.map(([w]) => w.id)).toEqual(['live-tool-1', 'live-tool-2']);
    // 늦은 결과 때문에 빈 메시지가 더 생기지 않는다
    expect(result.current.messages.filter((m) => m.toolCalls)).toHaveLength(1);
  });

  it('하위 에이전트가 도구를 쓰는 동안 끝난 위임의 결과는 하위 에이전트의 도구에 붙지 않는다 (WD-1793)', async () => {
    const { emit, calls, committed } = await startStream();

    emit(
      toolUse('Agent', 'ag'),
      toolUse('list_datasets', 's1'),
      done('s1', 'S1'),
      { type: 'turn' },
      toolUse('list_datasets', 's2'),
      done('ag', 'AG'),
    );

    expect(committed()).toMatchObject([
      { toolUseId: 'ag', result: 'AG' },
      { toolUseId: 's1', result: 'S1' },
    ]);
    expect(calls()[0].result).toBeUndefined();
  });

  it('공급자가 같은 id 를 다시 쓰면 결과는 나중에 부른 도구에 붙는다 (WD-1793)', async () => {
    const { emit, calls, committed } = await startStream();

    emit(bind('a', 5), done('a', 'A1'), bind('a', 6), done('a', 'A2'));
    expect(calls().map((c) => c.result)).toEqual(['A1', 'A2']);
    // 캔버스 id 는 되풀이되지 않아야 둘째 위젯이 중복으로 버려지지 않는다 (WD-1809)
    expect(onCanvasWidget.mock.calls.map(([w]) => w.id)).toEqual(['live-tool-1', 'live-tool-2']);

    // 확정된 메시지에서도 같다
    emit({ type: 'turn' }, done('a', 'A3'));
    expect(committed().map((c) => c.result)).toEqual(['A1', 'A3']);
  });

  it('확정된 도구의 늦은 결과는 받는 중 도구에 id 가 없어도 그 도구에 붙지 않는다 (WD-1793)', async () => {
    const { emit, calls, committed } = await startStream();

    emit(bind('a', 5), { type: 'turn' }, bind(undefined, 6), done('a', 'A'));

    expect(calls()[0].result).toBeUndefined();
    expect(committed()[0].result).toBe('A');
  });

  it('앞 답변의 도구 id 로는 다음 답변에서 결과를 붙이지 않는다 (WD-1793)', async () => {
    const { result, emit, committed } = await startStream();
    emit(bind('a', 5), done('a', 'A'), { type: 'turn' }, { type: 'done' });

    await act(async () => {
      await result.current.sendMessage('다시 해 줘');
    });
    vi.clearAllMocks();
    emit(done('a', 'X'));

    expect(committed()[0].result).toBe('A');
    expect(onCanvasWidget).not.toHaveBeenCalled();
    expect(invalidatedKeys()).toEqual([]);
  });
});
