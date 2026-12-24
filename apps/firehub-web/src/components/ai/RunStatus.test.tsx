/**
 * 진행·끊김·확인 불가 표시 (WD-1876) — MessageList 를 실제 MessageBubble 로 그려 검증한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatElapsed } from '../../lib/formatters';
import type { AIMessage, AIToolCall } from '../../types/ai';
import { MessageList } from './MessageList';

vi.mock('./AIProvider', () => ({ useAI: () => ({ mode: 'side', setMode: vi.fn() }) }));

const NOW = new Date('2026-03-01T00:00:00.000Z').getTime();
const INGEST = 'mcp__firehub__graphrag_ingest';
const DISCONNECTED_LINE = '작업은 서버에서 계속되고 있습니다. 끝나면 결과가 여기에 나옵니다.';

/** NOW 에서 ago ms 전에 시작해 아직 결과가 없는 도구 */
const running = (name: string, ago: number): AIToolCall => ({ name, input: {}, startedAt: NOW - ago });

const reply = (id: string, toolCalls: AIToolCall[], content = ''): AIMessage => ({
  id,
  role: 'assistant',
  content,
  toolCalls,
  timestamp: new Date(NOW).toISOString(),
});
const question = (id: string): AIMessage => ({ id, role: 'user', content: '질문', timestamp: new Date(NOW).toISOString() });

type Props = ComponentProps<typeof MessageList>;

function view(props: Props) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MessageList {...props} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const show = (props: Props) => render(view(props));
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** 받는 중 답변에 도구 하나가 도는 화면 */
const receiving = (...toolCalls: AIToolCall[]): Props => ({
  messages: [],
  streamingMessage: { role: 'assistant', content: '', toolCalls },
  isStreaming: true,
  isThinking: true,
});

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('지난 시간 표기 (WD-1876)', () => {
  it.each([
    [45_000, '45초'],
    [372_000, '6분 12초'],
    [120_000, '2분'],
    [3_900_000, '1시간 5분'],
    [-10, '0초'],
  ])('%i ms → %s', (ms, text) => {
    expect(formatElapsed(ms)).toBe(text);
  });
});

describe('도구 진행 표시 (WD-1876)', () => {
  it('10초 이하면 「생각하는 중」 그대로, 넘으면 진행 표시로 바꾸고 결과가 오면 사라진다', () => {
    const { rerender } = show(receiving(running(INGEST, 0)));
    tick(10_000);
    expect(screen.queryByTestId('tool-progress')).not.toBeInTheDocument();
    expect(screen.getByText(/생각하는 중|분석하는 중|사용하는 중|준비하는 중/)).toBeInTheDocument();

    tick(1_000);
    expect(screen.getByTestId('tool-progress')).toHaveTextContent('문서 그래프 적재 중 · 11초');
    expect(screen.queryByText(/생각하는 중|분석하는 중|사용하는 중|준비하는 중/)).not.toBeInTheDocument();
    tick(361_000);
    expect(screen.getByTestId('tool-progress')).toHaveTextContent('문서 그래프 적재 중 · 6분 12초');

    rerender(view(receiving({ ...running(INGEST, 0), result: '{}' })));
    expect(screen.queryByTestId('tool-progress')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('둘이 10초 넘게 돌면 나중에 시작한 것을 보인다', () => {
    show(receiving(running('Agent', 60_000), running(INGEST, 20_000)));
    tick(1_000);
    expect(screen.getByTestId('tool-progress')).toHaveTextContent('문서 그래프 적재 중 · 21초');
  });

  it('turn 으로 확정된 글의 도는 도구도 찾고, 앞 답변의 도구는 보지 않는다', () => {
    show({
      messages: [reply('old', [running('Bash', 90_000)]), question('q'), reply('a', [running(INGEST, 30_000)])],
      streamingMessage: { role: 'assistant', content: '' },
      activeReplyFrom: 2,
      isStreaming: true,
    });
    tick(1_000);
    expect(screen.getByTestId('tool-progress')).toHaveTextContent('문서 그래프 적재 중 · 31초');
  });
});

describe('도구 줄의 상태 (WD-1876)', () => {
  const messages = [
    reply('old', [{ name: 'Bash', input: {} }]),
    question('q'),
    reply('a', [{ name: INGEST, input: {} }]),
  ];

  it.each([
    ['받는 중', undefined],
    ['이어 보는 중', { kind: 'resumed' as const, startedAtMs: NOW }],
  ])('%s: 확정된 이번 답변의 결과 없는 도구만 「실행 중...」', (_label, runFollow) => {
    show({ messages, activeReplyFrom: 2, isStreaming: true, runFollow });
    const [old, current] = screen.getAllByTestId('tool-call');
    expect(old).toHaveTextContent('✓ 완료');
    expect(current).toHaveTextContent('실행 중...');
    expect(current).not.toHaveTextContent('완료');
  });

  it('확정된 글 하나에 결과 있는 도구와 없는 도구가 함께면 「✓ 완료」와 「실행 중...」이 함께 보인다', () => {
    show({
      messages: [question('q'), reply('a', [{ name: 'Bash', input: {}, result: 'ok' }, { name: INGEST, input: {} }])],
      activeReplyFrom: 1,
      isStreaming: true,
    });
    const [done, pending] = screen.getAllByTestId('tool-call');
    expect(done).toHaveTextContent('✓ 완료');
    expect(done).not.toHaveTextContent('실행 중...');
    expect(pending).toHaveTextContent('실행 중...');
    expect(pending).not.toHaveTextContent('완료');
  });

  it('끝난 뒤에는 「✓ 완료」', () => {
    show({ messages, activeReplyFrom: 2 });
    expect(screen.queryByText('실행 중...')).not.toBeInTheDocument();
    expect(screen.getAllByText('✓ 완료')).toHaveLength(2);
  });

  it('확인 불가 도구는 「확인 불가」, 기록의 실패한 도구는 「✗ 실패」', () => {
    show({
      messages: [reply('a', [
        { name: INGEST, input: {}, resultUnknown: true },
        { name: 'Bash', input: {}, result: '오류', isError: true },
      ])],
    });
    const [unknown, failed] = screen.getAllByTestId('tool-call');
    expect(unknown).toHaveTextContent('확인 불가');
    expect(unknown).not.toHaveTextContent('완료');
    expect(failed).toHaveTextContent('✗ 실패');
  });
});

describe('끊김·이어 보기·확인 불가 안내 (WD-1876)', () => {
  it.each([
    ['disconnected' as const, '연결이 끊겼습니다', DISCONNECTED_LINE],
    ['resumed' as const, '작업이 계속되고 있습니다', '끝나면 결과가 여기에 나옵니다.'],
  ])('%s: 두 줄 문구와 시간을 보이고, 읽어 주는 영역에는 시간이 없다', (kind, title, line) => {
    show({ ...receiving(running(INGEST, 60_000)), runFollow: { kind, startedAtMs: NOW - 520_000 } });
    const card = screen.getByTestId('run-follow-card');
    expect(card).toHaveTextContent(`${title} · 8분 40초`);
    expect(card).toHaveTextContent(line);
    // 이어 보는 중에는 진행 표시·「생각하는 중」이 없다
    expect(screen.queryByTestId('tool-progress')).not.toBeInTheDocument();
    expect(screen.queryByText(/생각하는 중/)).not.toBeInTheDocument();

    const status = screen.getByRole('status');
    const announced = status.textContent;
    expect(announced).toContain(title);
    expect(announced).not.toMatch(/\d/);
    tick(1_000);
    expect(screen.getByTestId('run-follow-card')).toHaveTextContent('8분 41초');
    expect(status.textContent).toBe(announced);
  });

  it('진행 표시 중에도 읽어 주는 영역은 도구 이름만 말하고 1초가 지나도 그대로다', () => {
    show(receiving(running(INGEST, 20_000)));
    tick(1_000);
    expect(screen.getByRole('status').textContent).toBe('문서 그래프 적재 중');
    tick(1_000);
    expect(screen.getByRole('status').textContent).toBe('문서 그래프 적재 중');
  });

  it('확인 불가 안내는 두 줄 카드로 그리고 복사 버튼을 붙이지 않는다', () => {
    show({ messages: [{ ...reply('n', [], '작업 결과 확인 불가'), toolCalls: undefined, notice: 'run-unknown' }] });
    const card = screen.getByTestId('run-unknown-card');
    expect(card).toHaveTextContent('작업 결과 확인 불가');
    expect(card).toHaveTextContent('서버가 다시 시작되어 작업이 끝났는지 알 수 없습니다.');
    expect(screen.queryByRole('button', { name: '메시지 복사' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('작업 결과 확인 불가');
  });
});
