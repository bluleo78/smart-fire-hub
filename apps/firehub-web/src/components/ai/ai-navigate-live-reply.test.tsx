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
import { uploadFiles } from '../../api/files';
import { AINativeMode } from './AINativeMode';
import { AIProvider, useAI } from './AIProvider';
import { MessageList } from './MessageList';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn(), getSessions: vi.fn(), getSessionMessages: vi.fn(), getChatStatus: vi.fn() },
  streamAIChat: vi.fn(),
  // 연결 오류 처리(useAIChat)가 instanceof 로 가른다 (WD-1809)
  AIChatHttpError: class extends Error {},
}));

vi.mock('../../api/files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/files')>()),
  uploadFiles: vi.fn(),
}));

const INPUT = { type: 'dataset', label: '데이터셋 목록' };
const TARGET = '/data/datasets';
/** 캔버스에 새 페이지를 만들라는 배치 지정 */
const newPage = (pageLabel: string) => ({ canvas: { width: 'full', height: 'full', page: 'new', pageLabel } });

/** 가장 최근 전송의 SSE 이벤트 콜백 — 시험이 서버 이벤트를 흘려 넣는다 */
let onEvent: (event: AIStreamEvent) => void;
/** 가장 최근 전송의 연결 오류 콜백 — 시험이 스트림 끊김을 흉내 낸다 */
let onStreamError: (error: Error) => void;
/** 가장 최근 전송의 연결 닫힘 콜백 — `done` 없이 부르면 답변이 끝났는지 모르는 채 닫힌 것이다 */
let onStreamEnd: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(aiApi.getSessions).mockResolvedValue({ data: [] } as never);
  vi.mocked(aiApi.getSessionMessages).mockResolvedValue({
    data: [createAIMessage({ role: 'assistant', content: '', toolCalls: [{ name: 'navigate_to', input: { ...INPUT } }] })],
  } as never);
  vi.mocked(streamAIChat).mockImplementation((_message, _sessionId, _fileIds, callback, errorCallback, endCallback) => {
    onEvent = callback;
    onStreamError = errorCallback;
    onStreamEnd = endCallback;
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
      <button type="button" onClick={() => void ai.sendMessage('다음', [new File(['x'], 'a.txt')])}>
        파일 보내기
      </button>
      <button type="button" onClick={() => ai.setMode('side')}>
        사이드로
      </button>
      <button type="button" onClick={() => ai.setMode('native')}>
        네이티브로
      </button>
      <button type="button" onClick={() => ai.stopStreaming()}>
        중단
      </button>
      <button type="button" onClick={() => ai.openAI()}>
        패널 열기
      </button>
      <button type="button" onClick={() => setShown((prev) => !prev)}>
        목록 전환
      </button>
      <button type="button" onClick={() => navigate('/form')}>
        폼으로
      </button>
      <button type="button" onClick={() => navigate('/other')}>
        다른 화면으로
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
const toolUse = (input: Record<string, unknown> = INPUT): AIStreamEvent => ({
  type: 'tool_use',
  toolName: 'navigate_to',
  input: { ...input },
});
const toolResult = (): AIStreamEvent => ({ type: 'tool_result', toolName: 'navigate_to', result: 'ok' });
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

describe('네이티브 모드 캔버스는 답변마다 같은 도구여도 위젯을 매번 놓는다 (WD-1809)', () => {
  // 앞 호출과 도구·순번은 같고 목적지만 다른 호출 — 도착한 주소로 새 위젯이 놓였는지 가린다
  const NEXT_INPUT = { type: 'pipeline', label: '파이프라인 목록' };
  const NEXT_TARGET = '/pipelines';

  beforeEach(() => localStorage.setItem('ai-mode', 'native'));

  /** 메시지를 보내고 navigate_to 한 번을 받아, 이동이 확인될 때까지 기다린다 (답변은 아직 끝내지 않는다) */
  async function sendAndNavigate(view: View, input: Record<string, unknown>, target: string) {
    await click(view, '보내기');
    emit(toolUse(input), toolResult());
    await waitFor(() => expect(view.location()).toBe(target));
  }

  it('다음 답변의 첫 도구가 앞과 같아도 이동한다', async () => {
    const view = setup({ native: true });
    await sendAndNavigate(view, INPUT, TARGET);
    emit({ type: 'done' });
    await click(view, '폼으로');

    await sendAndNavigate(view, NEXT_INPUT, NEXT_TARGET);
  });

  it('같은 답변에서 턴이 바뀐 뒤 첫 도구가 앞과 같아도 이동한다', async () => {
    const view = setup({ native: true });
    await sendAndNavigate(view, INPUT, TARGET);
    emit({ type: 'turn' });
    await click(view, '폼으로');

    emit(toolUse(NEXT_INPUT), toolResult());

    await waitFor(() => expect(view.location()).toBe(NEXT_TARGET));
  });

  it('같은 호출의 결과가 두 번 와도 위젯은 하나다', async () => {
    const view = setup({ native: true });
    await click(view, '보내기');
    emit(toolUse(), toolResult(), toolResult());

    expect(await screen.findAllByRole('button', { name: '위젯 닫기' })).toHaveLength(1);
  });

  it('앞 페이지를 보고 있어도 새 위젯이 붙은 페이지를 보여 이동한다', async () => {
    const view = setup({ native: true });
    await sendAndNavigate(view, INPUT, TARGET);
    emit({ type: 'done' });
    await click(view, '폼으로');
    // 새 페이지를 만드는 호출로 2페이지를 둔다
    await sendAndNavigate(view, { ...NEXT_INPUT, ...newPage('둘째') }, NEXT_TARGET);
    emit({ type: 'done' });
    await click(view, '폼으로');
    await click(view, '페이지 1: 페이지 1');

    // 배치 지정이 없는 호출은 마지막 페이지에 붙는다 — 그 페이지가 보여야 위젯이 마운트돼 이동한다
    await sendAndNavigate(view, INPUT, TARGET);
  });
});

describe('답변이 위젯보다 먼저 끝나도 그 답변의 이동은 한 번 한다 (WD-1809)', () => {
  const done: AIStreamEvent = { type: 'done' };

  /** 위젯이 아직 그려지지 않은 채로 이번 답변의 호출까지 받는다 */
  async function receiveHidden(...after: AIStreamEvent[]) {
    const view = setup({ shown: false });
    await click(view, '보내기');
    emit(toolUse(), ...after);
    return view;
  }

  /** 위젯을 처음 그린 뒤에도 그 자리에 머무는지 확인한다 */
  async function showAndExpectStay(view: View) {
    await click(view, '목록 전환');
    await widgetButton();
    expect(view.location()).toBe('/form');
  }

  it('답변이 끝난 뒤 처음 그려진 위젯도 이동한다', async () => {
    const view = await receiveHidden(done);

    await click(view, '목록 전환');

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });

  it('호출과 종료가 한 번에 처리돼도 이동한다', async () => {
    const view = setup();
    await click(view, '보내기');

    emit(toolUse(), done);

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });

  it('네이티브 모드에서 호출·결과·종료가 한 번에 처리돼도 이동한다', async () => {
    localStorage.setItem('ai-mode', 'native');
    const view = setup({ native: true });
    await click(view, '보내기');

    emit(toolUse(), toolResult(), done);

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });

  it('답변이 끝난 뒤의 이동도 한 번만 한다', async () => {
    const view = await receiveHidden(done);
    await click(view, '목록 전환');
    await waitFor(() => expect(view.location()).toBe(TARGET));

    await click(view, '폼으로');
    await click(view, '목록 전환');
    await showAndExpectStay(view);
  });

  it('「중단」한 답변의 호출은 이동하지 않는다', async () => {
    const view = await receiveHidden();

    await click(view, '중단');

    await showAndExpectStay(view);
  });

  it('오류로 끝난 답변의 호출은 이동하지 않는다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // 턴이 확정돼 위젯이 메시지에 남은 뒤 오류가 난다
    const view = await receiveHidden({ type: 'turn' }, { type: 'error', message: 'x' });

    await showAndExpectStay(view);
  });

  it('연결이 끊겨 끝난 답변의 호출은 이동하지 않는다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = await receiveHidden({ type: 'turn' });

    act(() => onStreamError(new Error('끊김')));

    await showAndExpectStay(view);
  });

  it('답변이 끝난 뒤에 연결이 끊긴 것은 이동을 막지 않는다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = await receiveHidden(done);

    act(() => onStreamError(new Error('끊김')));
    await click(view, '목록 전환');

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });

  // 턴이 확정된 뒤와 확정되기 전(닫힐 때 남은 글이 메시지로 확정된다) 모두 같다
  it.each([[[{ type: 'turn' }]], [[]]] as AIStreamEvent[][][])('종료 신호 없이 연결만 닫힌 답변의 호출은 이동하지 않는다 (%j)', async (after) => {
    const view = await receiveHidden(...after);

    act(() => onStreamEnd());

    await showAndExpectStay(view);
  });

  it('답변이 끝난 뒤 연결이 닫히는 것은 이동을 막지 않는다', async () => {
    const view = await receiveHidden(done);

    act(() => onStreamEnd());
    await click(view, '목록 전환');

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });

  it('앞 답변의 연결이 다음 질문을 보낸 뒤에 닫혀도 새 답변은 끊기지 않고 이동한다', async () => {
    const view = setup({ shown: false });
    await click(view, '보내기');
    emit({ type: 'text', content: '앞 답변' }, done);
    const closePrevious = onStreamEnd;
    await click(view, '보내기');
    emit(toolUse());

    act(() => closePrevious());
    emit(done);

    expect(screen.getByTestId('messages')).toHaveTextContent('4'); // 질문·답변 두 쌍 — 앞 질문이 되풀이되지 않는다
    await click(view, '목록 전환');
    await waitFor(() => expect(view.location()).toBe(TARGET));
  });

  it.each([
    ['올리는 동안', () => new Promise<never>(() => {})],
    ['올리기가 실패한 뒤', () => Promise.reject(new Error('업로드 실패'))],
  ])('다음 질문의 파일을 %s 앞 답변의 위젯이 처음 그려져도 이동하지 않는다', async (_when, upload) => {
    vi.mocked(uploadFiles).mockImplementation(upload);
    const view = await receiveHidden(done);

    await click(view, '파일 보내기');
    expect(uploadFiles).toHaveBeenCalled();

    await showAndExpectStay(view);
  });

  it('답변이 끝난 뒤 사용자가 다른 화면으로 갔으면 끌고 가지 않는다', async () => {
    const view = await receiveHidden(done);

    await click(view, '다른 화면으로');
    await click(view, '목록 전환');

    await widgetButton();
    expect(view.location()).toBe('/other');
  });

  it('네이티브 모드에서 답변이 끝난 뒤 숨어 있던 캔버스 페이지로 넘겨도 이동하지 않는다', async () => {
    localStorage.setItem('ai-mode', 'native');
    const view = setup({ native: true });
    const listEvents = (pageLabel: string): AIStreamEvent[] => [
      { type: 'tool_use', toolName: 'show_dataset_list', input: { items: [], ...newPage(pageLabel) } },
      { type: 'tool_result', toolName: 'show_dataset_list', result: 'ok' },
    ];
    await click(view, '보내기');
    emit(...listEvents('첫째'), done);
    await click(view, '보내기');

    // 한 렌더로 합쳐져 화면이 첫째에서 셋째로 바로 넘어간다 — 둘째의 이동 위젯은 그려지지 않는다
    emit(toolUse({ ...INPUT, ...newPage('둘째') }), toolResult(), ...listEvents('셋째'), done);
    await screen.findByText('셋째');
    expect(view.location()).toBe('/form');
    await click(view, '페이지 2: 둘째');

    await widgetButton();
    expect(view.location()).toBe('/form');
  });

  it('답변이 끝난 뒤 패널을 열면 이동하지 않는다', async () => {
    const view = await receiveHidden(done);

    await click(view, '패널 열기');

    await showAndExpectStay(view);
  });

  it('답변이 끝난 뒤 모드를 바꾸면 이동하지 않는다', async () => {
    const view = await receiveHidden(done);

    await click(view, '네이티브로');
    await click(view, '사이드로');

    await showAndExpectStay(view);
  });

  it('답변이 끝난 뒤 다른 대화를 불러오면 그 대화의 위젯은 이동하지 않는다', async () => {
    const view = await receiveHidden(done);

    await click(view, '대화 불러오기');
    await waitFor(() => expect(screen.getByTestId('messages')).toHaveTextContent('1'));

    await showAndExpectStay(view);
  });

  it('답변을 받는 중에 패널을 열면 그대로 이동한다', async () => {
    const view = await receiveHidden();

    await click(view, '패널 열기');
    await click(view, '목록 전환');

    await waitFor(() => expect(view.location()).toBe(TARGET));
  });
});
