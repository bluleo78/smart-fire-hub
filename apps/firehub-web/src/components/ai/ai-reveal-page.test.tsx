/**
 * 옮겨 간 화면 드러내기 (WD-1875)
 *
 * 좁은 화면(1024px 미만)에서는 AI 가 본문을 덮으므로 AI 로 이동하면 창을 닫고, 넓은 화면에서는 옆 패널로 남긴다.
 * 실제 AIProvider·useAIChat·MessageList 를 쓰고 서버 API(@/api/ai)와 화면 폭만 모킹한다.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi, streamAIChat } from '@/api/ai';
import { uploadFiles } from '@/api/files';
import { renderScreen } from '@/test/renderScreen';
import type { AIMode, AIStreamEvent } from '@/types/ai';

import { createJobExecution } from '../../../e2e/factories/ai-insight.factory';
import { AIProvider, useAI } from './AIProvider';
import { MessageList } from './MessageList';
import ReportModal from './ReportModal';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn(), getSessions: vi.fn(), getSessionMessages: vi.fn() },
  streamAIChat: vi.fn(),
  AIChatHttpError: class extends Error {},
}));
vi.mock('@/api/files', () => ({ uploadFiles: vi.fn() }));

const screenSize = vi.hoisted(() => ({ isDesktop: false }));
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => screenSize.isDesktop }));

const START = '/form';
const INPUT = { type: 'dataset', label: '데이터셋 목록' };
const TARGET = '/data/datasets';
const NEXT_INPUT = { type: 'pipeline', label: '파이프라인 목록' };
const NEXT_TARGET = '/pipelines';
const DETAIL = '/ai-insights/jobs/1/executions/3';

/** 가장 최근 전송의 SSE 이벤트 콜백 */
let onEvent: (event: AIStreamEvent) => void;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  screenSize.isDesktop = false;
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(streamAIChat).mockImplementation((_message, _sessionId, _fileIds, callback) => {
    onEvent = callback;
    return new AbortController();
  });
  vi.mocked(aiApi.getSessions).mockResolvedValue({ data: [] } as never);
});

/** AI 창 대역 — 열려 있을 때만 대화 목록을 그린다(닫히면 위젯이 사라지는 실제 패널과 같다) */
function Panel({ report }: { report: boolean }) {
  const ai = useAI();
  const [reportOpen, setReportOpen] = useState(report);
  return (
    <>
      <button type="button" onClick={ai.openAI}>
        AI 열기
      </button>
      <button type="button" onClick={() => void ai.sendMessage('질문')}>
        보내기
      </button>
      <button type="button" onClick={() => void ai.sendMessage('질문', [new File(['1875'], '메모.txt')])}>
        첨부 보내기
      </button>
      <button type="button" onClick={() => ai.revealPage(TARGET)}>
        드러내기
      </button>
      <button type="button" onClick={() => ai.revealPage(START)}>
        제자리 드러내기
      </button>
      <button type="button" onClick={() => ai.revealPage()}>
        뒤로 드러내기
      </button>
      <button type="button" onClick={() => ai.recoverUnloadedAI('fullscreen')}>
        코드 실패로 닫기
      </button>
      <span data-testid="state">
        {`${ai.isOpen ? 'open' : 'closed'} ${ai.mode} ${ai.isStreaming ? 'streaming' : 'idle'}`}
      </span>
      {ai.isOpen && ai.mode !== 'native' && (
        <MessageList messages={ai.messages} streamingMessage={ai.streamingMessage} isStreaming={ai.isStreaming} />
      )}
      {reportOpen && <ReportModal open onClose={() => setReportOpen(false)} jobId={1} executionId={3} />}
    </>
  );
}

function setup({ mode = 'side', report = false }: { mode?: AIMode; report?: boolean } = {}) {
  localStorage.setItem('ai-mode', mode);
  const api = '/api/v1/proactive/jobs/1/executions/3';
  const handlers: RequestHandler[] = [
    http.get(api, () => HttpResponse.json(createJobExecution({ id: 3, jobId: 1, status: 'COMPLETED', result: null }))),
    http.get(api + '/html', () => HttpResponse.text('<html></html>', { headers: { 'Content-Type': 'text/html' } })),
  ];
  return renderScreen(
    <AIProvider>
      <Panel report={report} />
    </AIProvider>,
    { path: START, handlers },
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
const text = (content: string): AIStreamEvent => ({ type: 'text', content });
const state = () => screen.getByTestId('state').textContent;
const expectState = (expected: string) => waitFor(() => expect(state()).toBe(expected));
/** 지연 로드 위젯이 마운트된 뒤에 판정한다 — 마운트 전이면 「이동 안 함」이 거짓 통과한다 */
const widgetButton = (label: string) => screen.findByRole('button', { name: label });
/** 남은 effect·프레임이 돌 틈을 준다 — 「이동 안 함」 판정 앞에 둔다 */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

/** AI 를 열고 질문을 보낸 뒤 답변 글을 받는다 */
async function ask(view: View, ...events: AIStreamEvent[]) {
  await click(view, 'AI 열기');
  await click(view, '보내기');
  if (events.length) emit(...events);
}

describe('드러낸 사이드를 못 받아 닫힐 때의 초점 (WD-2007)', () => {
  /** 전체 화면에서 차례로 드러낸 뒤 초점을 잃은 채 닫는다 — fireEvent 는 버튼으로 초점을 옮기지 않는다 */
  async function failAfterReveal(...reveals: string[]) {
    screenSize.isDesktop = true;
    const view = setup({ mode: 'fullscreen' });
    await click(view, 'AI 열기');
    for (const name of reveals) fireEvent.click(screen.getByRole('button', { name }));
    act(() => (document.activeElement as HTMLElement).blur());
    fireEvent.click(screen.getByRole('button', { name: '코드 실패로 닫기' }));
    await expectState('closed fullscreen idle');
  }

  it.each([['제자리 드러내기'], ['뒤로 드러내기']])('%s — 화면이 그대로면 AI 를 연 자리로 돌려준다', async (name) => {
    window.history.replaceState(null, '', START);
    await failAfterReveal(name);
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 열기' })).toHaveFocus());
  });

  it('다른 화면으로 옮겼으면 새 화면 제목이 받게 둔다', async () => {
    await failAfterReveal('드러내기');
    await settle();
    expect(document.body).toHaveFocus();
  });

  it('받는 동안 또 옮겼으면 마지막 이동으로 정한다', async () => {
    await failAfterReveal('드러내기', '제자리 드러내기');
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 열기' })).toHaveFocus());
  });
});

describe('좁은 화면 — 이동하면 AI 를 닫는다 (WD-1875)', () => {
  it('답변의 링크를 누르면 닫히고 이동한다', async () => {
    const view = setup();
    await ask(view, text(`[목록 열기](${TARGET})`), { type: 'done' });

    await view.user.click(await screen.findByRole('link', { name: '목록 열기' }));

    await expectState('closed side idle');
    expect(view.location()).toBe(TARGET);
  });

  it('위젯 버튼을 눌러도 같다', async () => {
    const view = setup();
    await ask(view, toolUse(), { type: 'done' });
    await expectState('closed side idle');
    await click(view, 'AI 열기');

    await view.user.click(await widgetButton(INPUT.label));

    await expectState('closed side idle');
    expect(view.location()).toBe(TARGET);
  });

  it('답변 중 navigate_to 가 오면 닫히고 답변은 계속 받는다', async () => {
    const view = setup();
    await ask(view, toolUse());

    await expectState('closed side streaming');
    expect(view.location()).toBe(TARGET);

    emit(text('이어지는 답'));
    await click(view, 'AI 열기');
    expect(await screen.findByText('이어지는 답')).toBeInTheDocument();
  });

  it.each(['닫힌 동안', '다시 연 뒤'])(
    '이동으로 닫힌 답변의 둘째 navigate_to 가 %s 와도 저절로 이동하지 않고 버튼으로는 이동한다',
    async (when) => {
      const view = setup();
      await ask(view, toolUse());
      await expectState('closed side streaming');

      if (when === '닫힌 동안') emit(toolUse(NEXT_INPUT));
      await click(view, 'AI 열기');
      if (when === '다시 연 뒤') emit(toolUse(NEXT_INPUT));

      const button = await widgetButton(NEXT_INPUT.label);
      await settle();
      expect(view.location()).toBe(TARGET);
      expect(state()).toBe('open side streaming');

      await view.user.click(button);
      expect(view.location()).toBe(NEXT_TARGET);
      await expectState('closed side streaming');
    },
  );

  it('한 번에 온 navigate_to 둘은 첫째로만 이동한다', async () => {
    const view = setup();
    await ask(view);
    // 위젯 청크를 먼저 받아 둔다 — 둘이 같은 커밋에 마운트돼야 한다
    await import('./widgets/NavigateToWidget');

    emit(toolUse(), toolUse(NEXT_INPUT));

    await expectState('closed side streaming');
    await settle();
    expect(view.location()).toBe(TARGET);
  });

  it('다음 답변의 navigate_to 는 다시 저절로 이동한다', async () => {
    const view = setup();
    await ask(view, toolUse());
    await expectState('closed side streaming');
    emit({ type: 'done' });

    await ask(view, toolUse(NEXT_INPUT));

    await waitFor(() => expect(view.location()).toBe(NEXT_TARGET));
    await expectState('closed side streaming');
  });

  it('첨부를 올리는 중에 앞 답변의 링크로 옮기면, 올린 뒤의 답변도 저절로 이동하지 않고 그다음 답변은 이동한다', async () => {
    let finishUpload!: () => void;
    vi.mocked(uploadFiles).mockReturnValue(new Promise((resolve) => { finishUpload = () => resolve([]); }));
    const view = setup();
    await ask(view, text(`[목록 열기](${TARGET})`), { type: 'done' });
    await click(view, '첨부 보내기');
    await view.user.click(await screen.findByRole('link', { name: '목록 열기' }));
    await expectState('closed side idle');

    await act(async () => finishUpload());
    await expectState('closed side streaming');
    await click(view, 'AI 열기');
    emit(toolUse(NEXT_INPUT));

    await widgetButton(NEXT_INPUT.label);
    await settle();
    expect(view.location()).toBe(TARGET);
    expect(state()).toBe('open side streaming');

    emit({ type: 'done' });
    await click(view, '보내기');
    emit(toolUse(NEXT_INPUT));
    await waitFor(() => expect(view.location()).toBe(NEXT_TARGET));
  });

  it.each(['fullscreen', 'native'] as const)('%s 모드면 닫히고 모드는 side', async (mode) => {
    const view = setup({ mode });
    await click(view, 'AI 열기');

    await click(view, '드러내기');

    await expectState('closed side idle');
  });

  it('닫혀 있으면 모드를 바꾸지 않는다', async () => {
    const view = setup({ mode: 'fullscreen' });

    await click(view, '드러내기');

    expect(state()).toBe('closed fullscreen idle');
  });

  it.each(['side', 'fullscreen'] as const)('%s 에서 같은 화면 링크면 AI 를 연 버튼으로 초점이 돌아온다', async (mode) => {
    const view = setup({ mode });
    await ask(view, text(`[지금 화면](${START})`), { type: 'done' });

    await view.user.click(await screen.findByRole('link', { name: '지금 화면' }));

    await expectState('closed side idle');
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI 열기' })).toHaveFocus());
  });

  it.each(['fullscreen', 'side'] as const)('%s 에서 리포트의 「실행 상세 보기」를 누르면 닫고 상세를 보인다', async (mode) => {
    const view = setup({ mode, report: true });
    // 모달이 뒤를 가려 「AI 열기」를 누를 수 없으므로 단축키로 연다
    await view.user.keyboard('{Control>}k{/Control}');

    await view.user.click(await screen.findByRole('button', { name: /실행 상세 보기/ }));

    await expectState('closed side idle');
    expect(view.location()).toBe(DETAIL);
  });
});

describe('넓은 화면 — AI 는 열린 채다 (WD-1875)', () => {
  beforeEach(() => {
    screenSize.isDesktop = true;
  });

  it.each(['side', 'fullscreen', 'native'] as const)('%s 모드에서 이동하면 side 로 열려 있다', async (mode) => {
    const view = setup({ mode });
    await click(view, 'AI 열기');

    await click(view, '드러내기');

    expect(state()).toBe('open side idle');
  });

  it('리포트의 「실행 상세 보기」는 전체 화면을 side 로만 바꾼다 (WD-1841)', async () => {
    const view = setup({ mode: 'fullscreen', report: true });
    await view.user.keyboard('{Control>}k{/Control}');

    await view.user.click(await screen.findByRole('button', { name: /실행 상세 보기/ }));

    expect(view.location()).toBe(DETAIL);
    expect(state()).toBe('open side idle');
  });
});
