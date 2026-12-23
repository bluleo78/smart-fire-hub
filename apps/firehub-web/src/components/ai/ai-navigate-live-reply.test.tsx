/**
 * 화면 이동 위젯의 자동 이동 권한 (WD-1788)
 *
 * 지난 대화의 navigate_to 위젯이 답변을 받는 중에 처음 그려져도 저절로 이동하면 안 된다.
 * 실제 AIProvider·useAIChat·MessageList(네이티브 모드는 AINativeMode)를 쓰고 서버 API(@/api/ai)만 모킹해,
 * SSE 로 받은 input 객체가 위젯까지 같은 객체로 이어지는 것까지 함께 확인한다.
 */
import { act, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi, streamAIChat } from '@/api/ai';
import { renderScreen } from '@/test/renderScreen';
import type { AIStreamEvent } from '@/types/ai';

import { createAIMessage } from '../../../e2e/factories/ai-session.factory';
import { AINativeMode } from './AINativeMode';
import { AIProvider, useAI } from './AIProvider';
import { MessageList } from './MessageList';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn(), getSessions: vi.fn(), getSessionMessages: vi.fn() },
  streamAIChat: vi.fn(),
}));

const INPUT = { type: 'dataset', label: '데이터셋 목록' };
const TARGET = '/data/datasets';

/** 가장 최근 전송의 SSE 이벤트 콜백 — 시험이 서버 이벤트를 흘려 넣는다 */
let onEvent: (event: AIStreamEvent) => void;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(aiApi.getSessions).mockResolvedValue({ data: [] } as never);
  vi.mocked(aiApi.getSessionMessages).mockResolvedValue({
    data: [createAIMessage({ role: 'assistant', content: '', toolCalls: [{ name: 'navigate_to', input: { ...INPUT } }] })],
  } as never);
  vi.mocked(streamAIChat).mockImplementation((_message, _sessionId, _fileIds, callback) => {
    onEvent = callback;
    return new AbortController();
  });
});

/**
 * AI 패널 대역. 사이드 모드에서는 MessageList, 네이티브 모드에서는 native 를 켰을 때만 실제 AINativeMode 를 그린다 —
 * MessageList 를 숨기고 켜서 「위젯이 처음 그려지는 때」를 시험이 정한다.
 */
function Panel({ initiallyShown, native }: { initiallyShown: boolean; native: boolean }) {
  const ai = useAI();
  const navigate = useNavigate();
  const [shown, setShown] = useState(initiallyShown);
  return (
    <>
      <button type="button" onClick={() => ai.loadSession('s1')}>
        대화 불러오기
      </button>
      <button type="button" onClick={() => void ai.sendMessage('다음')}>
        보내기
      </button>
      <button type="button" onClick={() => ai.setMode('side')}>
        사이드로
      </button>
      <button type="button" onClick={() => setShown((prev) => !prev)}>
        목록 전환
      </button>
      <button type="button" onClick={() => navigate('/form')}>
        폼으로
      </button>
      <span data-testid="messages">{ai.messages.length}</span>
      {ai.mode === 'side' && shown && (
        <MessageList messages={ai.messages} streamingMessage={ai.streamingMessage} isStreaming={ai.isStreaming} />
      )}
      {ai.mode === 'native' && native && <AINativeMode />}
    </>
  );
}

function setup({ shown = true, native = false } = {}) {
  return renderScreen(
    <AIProvider>
      <Routes>
        <Route path="/form" element={<span>폼 화면</span>} />
        <Route path="*" element={<span>도착 화면</span>} />
      </Routes>
      <Panel initiallyShown={shown} native={native} />
    </AIProvider>,
    { path: '/form' },
  );
}

type View = ReturnType<typeof setup>;

const click = (view: View, name: string) => view.user.click(screen.getByRole('button', { name }));
const emit = (...events: AIStreamEvent[]) => act(() => events.forEach((event) => onEvent(event)));
const toolUse = (): AIStreamEvent => ({ type: 'tool_use', toolName: 'navigate_to', input: { ...INPUT } });
/** 지연 로드 위젯이 마운트된 뒤에 판정한다 — 마운트 전이면 「이동 안 함」이 거짓 통과한다 */
const widgetButton = () => screen.findByRole('button', { name: INPUT.label });

describe('화면 이동 위젯은 이번 답변의 호출만 저절로 이동한다 (WD-1788)', () => {
  it('네이티브 모드로 연 지난 대화의 위젯이 답변 중 사이드 모드에서 처음 그려져도 이동하지 않고, 누르면 이동한다', async () => {
    localStorage.setItem('ai-mode', 'native');
    const view = setup();

    await click(view, '대화 불러오기');
    await waitFor(() => expect(screen.getByTestId('messages')).toHaveTextContent('1'));
    await click(view, '보내기');
    await click(view, '사이드로');

    const button = await widgetButton();
    expect(view.location()).toBe('/form');
    await view.user.click(button);
    expect(view.location()).toBe(TARGET);
  });

  it('지금 받는 답변의 호출은 저절로 이동한다', async () => {
    const view = setup();

    await click(view, '보내기');
    emit(toolUse());

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });

  it('앞 답변에서 받았지만 그려지지 않은 호출은 다음 답변 중에 처음 그려져도 이동하지 않는다', async () => {
    const view = setup({ shown: false });

    await click(view, '보내기');
    emit(toolUse(), { type: 'done' });
    await click(view, '보내기');
    await click(view, '목록 전환');

    await widgetButton();
    expect(view.location()).toBe('/form');
  });

  it('답변 중 위젯이 다시 마운트돼도 한 번만 이동한다', async () => {
    const view = setup();
    await click(view, '보내기');
    emit(toolUse());
    await waitFor(() => expect(view.location()).toBe(TARGET));

    await click(view, '폼으로');
    await click(view, '목록 전환');
    expect(screen.queryByRole('button', { name: INPUT.label })).not.toBeInTheDocument();
    await click(view, '목록 전환');

    await widgetButton();
    expect(view.location()).toBe('/form');
  });

  it('턴이 확정된 뒤 답변 중에 처음 그려진 이번 답변의 호출은 이동한다', async () => {
    const view = setup({ shown: false });

    await click(view, '보내기');
    emit(toolUse(), { type: 'turn' });
    await click(view, '목록 전환');

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });

  it('네이티브 모드에서 지금 받는 호출은 캔버스 위젯이 저절로 이동한다', async () => {
    localStorage.setItem('ai-mode', 'native');
    const view = setup({ native: true });

    await click(view, '보내기');
    emit(toolUse());
    // 네이티브 모드의 채팅은 자리표시 카드만 그린다 — 지연 위젯이 마운트될 틈을 줘도 tool_result 전에는 이동하지 않는다
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(view.location()).toBe('/form');
    emit({ type: 'tool_result', toolName: 'navigate_to', result: 'ok' });

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });
});
