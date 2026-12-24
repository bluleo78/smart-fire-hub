/**
 * AI 화면 이동 호출처의 이탈 확인 (WD-1776)
 *
 * 채팅 도구 위젯(MessageBubble)·캔버스 위젯(CanvasWidget)·리포트 모달(ReportModal)은 `<a>` 를 거치지 않고 이동한다.
 * 작성 중인(dirty) 화면에서는 세 곳 모두 확인 창을 먼저 거쳐야 한다. 가드·레지스트리·라우터는 실제 것을 쓰고
 * AI 상태(useAI)만 모킹한다.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { type ReactElement, useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { renderScreen } from '@/test/renderScreen';
import type { AIMessage } from '@/types/ai';

import { createJobExecution } from '../../../e2e/factories/ai-insight.factory';
import { createAIMessage } from '../../../e2e/factories/ai-session.factory';
import { CanvasWidget } from './canvas/CanvasWidget';
import { MessageBubble } from './MessageBubble';
import { MessageList } from './MessageList';
import ReportModal from './ReportModal';
import { revealPageBehindAI } from './reveal-page';

// liveInputs: 「이번 답변」에서 받은 호출 — 실제 useAIChat 처럼 자동 이동 권한을 한 번만 꺼낼 수 있다 (WD-1788)
const ai = vi.hoisted(() => {
  const liveInputs = new WeakSet<object>();
  return {
    isOpen: true,
    mode: 'side',
    setMode: vi.fn(),
    closeAI: vi.fn(),
    // 비키는 규칙은 실제 함수를 쓴다(WD-1874) — 부르는 순간의 모킹 값을 본다
    revealPage: (): void => revealPageBehindAI(ai as Parameters<typeof revealPageBehindAI>[0]),
    isDesktop: true,
    isStreaming: true,
    liveInputs,
    claimAutoNavigate: (input: object) => liveInputs.delete(input),
  };
});
vi.mock('./AIProvider', () => ({ useAI: () => ai }));

const INPUT = { type: 'dataset', label: '데이터셋 목록' };
const TARGET = '/data/datasets';

/** 저장하지 않은 변경이 있는 화면 — 이동이 확정되면 라우트가 바뀌어 사라진다 */
function DirtyPage({ dirty = true }: { dirty?: boolean }) {
  const { dialog } = useUnsavedChangesGuard(dirty);
  return (
    <>
      <span>폼 화면</span>
      {dialog}
    </>
  );
}

/**
 * AI 패널처럼 호출부(children)는 라우트 밖에, dirty 화면은 라우트 안에 둔다.
 * 화면을 앞에 두는 이유: 앱에서는 화면이 먼저 떠 가드를 등록한 뒤 AI 가 이동을 시킨다. 호출부를 앞에 두면
 * 이미 로드된 지연 위젯의 effect 가 가드 등록 effect 보다 먼저 돌아 실제와 다른 순서가 된다.
 */
const withDirtyPage = (caller: ReactElement) => (
  <>
    <Routes>
      <Route path="/form" element={<DirtyPage />} />
      <Route path="*" element={<span>도착 화면</span>} />
    </Routes>
    {caller}
  </>
);

/**
 * 도구 호출 하나를 담은 메시지. 자동 이동 권한은 input 객체마다 한 번만 꺼낼 수 있어 호출마다 새 객체를 쓴다 (WD-1788).
 */
const navigateMessage = (): AIMessage =>
  createAIMessage({ role: 'assistant', content: '', toolCalls: [{ name: 'navigate_to', input: liveInput() }] });

/** 이번 답변에서 받은 호출의 input — 자동 이동 권한이 있다 (WD-1788) */
function liveInput() {
  const input = { ...INPUT };
  ai.liveInputs.add(input);
  return input;
}

/** 히스토리로 불러온 메시지 — 자동 이동 권한이 없다 */
const historyMessage = (): AIMessage =>
  createAIMessage({ role: 'assistant', content: '', toolCalls: [{ name: 'navigate_to', input: { ...INPUT } }] });

beforeEach(() => {
  ai.isOpen = true;
  ai.mode = 'side';
  ai.isStreaming = true;
  ai.setMode.mockClear();
  ai.closeAI.mockClear();
  ai.isDesktop = true;
});

describe('채팅 도구 위젯(MessageBubble)의 navigate_to (WD-1776)', () => {
  it('dirty 화면에서는 확인 창이 뜨고 경로가 바뀌지 않으며, 「이탈」하면 이동한다', async () => {
    const view = renderScreen(withDirtyPage(<MessageBubble message={navigateMessage()} isStreaming />), { path: '/form' });

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(view.location()).toBe('/form');

    await view.user.click(screen.getByRole('button', { name: '이탈' }));

    expect(await screen.findByText('도착 화면')).toBeInTheDocument();
    expect(view.location()).toBe(TARGET);
  });

  it('전체 화면에서는 묻는 동안 모드를 바꾸지 않는다 (WD-1786)', async () => {
    ai.mode = 'fullscreen';
    const view = renderScreen(withDirtyPage(<MessageBubble message={navigateMessage()} isStreaming />), { path: '/form' });

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(ai.setMode).not.toHaveBeenCalled();
    expect(view.location()).toBe('/form');
  });

  it('전체 화면에서 막을 변경이 없으면 side 로 바꾸고 이동한다 (WD-1786)', async () => {
    ai.mode = 'fullscreen';
    const view = renderScreen(<MessageBubble message={navigateMessage()} isStreaming />, { path: '/form' });

    await waitFor(() => expect(view.location()).toBe(TARGET));
    expect(ai.setMode).toHaveBeenCalledWith('side');
  });

  it('navigate_to 위젯은 취소 뒤 재렌더해도 창이 다시 뜨지 않는다', async () => {
    // 재렌더할 수 있게 메시지를 상태로 든다 — 같은 위젯 인스턴스가 새 onNavigate 를 받는다
    function Chat() {
      const [message, setMessage] = useState(navigateMessage);
      return (
        <>
          {/* 같은 도구 호출(input)을 담은 새 메시지 객체 — 위젯이 받는 onNavigate 가 새로 만들어진다 */}
          <button type="button" onClick={() => setMessage((prev) => ({ ...prev }))}>
            다시 렌더
          </button>
          <MessageBubble message={message} isStreaming />
        </>
      );
    }
    const view = renderScreen(withDirtyPage(<Chat />), { path: '/form' });

    await view.user.click(await screen.findByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    await view.user.click(screen.getByRole('button', { name: '다시 렌더' }));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(view.location()).toBe('/form');
  });
});

/** AI 답변 본문의 내부 링크 — 가드가 클릭을 먼저 막으므로 묻는 동안에는 모드가 바뀌지 않는다 (WD-1786) */
describe('AI 답변의 내부 링크(MarkdownLink)', () => {
  const linkMessage = () => createAIMessage({ role: 'assistant', content: '[목록 열기](/data/datasets)' });

  beforeEach(() => {
    ai.mode = 'fullscreen';
  });

  it('dirty 인 전체 화면에서는 확인 창이 뜨고 모드를 바꾸지 않는다', async () => {
    const view = renderScreen(withDirtyPage(<MessageBubble message={linkMessage()} />), { path: '/form' });

    await view.user.click(await screen.findByRole('link', { name: '목록 열기' }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(ai.setMode).not.toHaveBeenCalled();
    expect(view.location()).toBe('/form');
  });

  it.each(['fullscreen', 'native'])('%s 모드에서 변경이 없으면 side 로 바꾸고 이동한다 (WD-1874)', async (mode) => {
    ai.mode = mode;
    const view = renderScreen(<MessageBubble message={linkMessage()} />, { path: '/form' });

    await view.user.click(await screen.findByRole('link', { name: '목록 열기' }));

    await waitFor(() => expect(view.location()).toBe(TARGET));
    expect(ai.setMode).toHaveBeenCalledWith('side');
    expect(ai.closeAI).not.toHaveBeenCalled();
  });

  it('좁은 화면에서는 덮고 있는 AI 를 닫고 이동한다 (WD-1874)', async () => {
    ai.mode = 'side';
    ai.isDesktop = false;
    const view = renderScreen(<MessageBubble message={linkMessage()} />, { path: '/form' });

    await view.user.click(await screen.findByRole('link', { name: '목록 열기' }));

    await waitFor(() => expect(view.location()).toBe(TARGET));
    expect(ai.closeAI).toHaveBeenCalledTimes(1);
  });

  it('native 에서 dirty 면 확인 창이 뜨고 모드를 바꾸지 않는다 (WD-1874)', async () => {
    ai.mode = 'native';
    const view = renderScreen(withDirtyPage(<MessageBubble message={linkMessage()} />), { path: '/form' });

    await view.user.click(await screen.findByRole('link', { name: '목록 열기' }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(ai.setMode).not.toHaveBeenCalled();
    expect(view.location()).toBe('/form');
  });

  it.each(['ctrlKey', 'metaKey', 'shiftKey', 'altKey'])(
    '%s 를 누른 채 클릭하면 브라우저에 맡기고 지금 화면·모드를 그대로 둔다 (WD-1840)',
    async (key) => {
      const view = renderScreen(withDirtyPage(<MessageBubble message={linkMessage()} />), { path: '/form' });

      const link = await screen.findByRole('link', { name: '목록 열기' });
      // happy-dom 은 수정키를 보지 않고 앵커 기본 동작으로 지금 창을 옮긴다. React 핸들러 뒤(document 버블 단계)에서
      // 앱이 기본 동작을 막았는지 적은 다음 직접 막는다 — 막혀 있었으면 브라우저의 새 탭 동작이 사라진 것이다.
      let preventedByApp: boolean | undefined;
      const record = (e: Event) => {
        preventedByApp = e.defaultPrevented;
        e.preventDefault();
      };
      document.addEventListener('click', record);
      fireEvent.click(link, { [key]: true });
      document.removeEventListener('click', record);

      expect(preventedByApp).toBe(false);

      expect(ai.setMode).not.toHaveBeenCalled();
      expect(view.location()).toBe('/form');
      expect(screen.getByText('폼 화면')).toBeInTheDocument();
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    },
  );
});

/** 답변 안 # 링크(각주·제목)는 화면을 떠나지 않고 그 자리로 간다 — 모드·주소는 그대로고 이탈 확인도 없다 (WD-1874) */
describe('AI 답변의 # 링크(각주)', () => {
  const footnote = () => createAIMessage({ role: 'assistant', content: '본문[^1]\n\n[^1]: 출처' });
  const note = () => document.getElementById('user-content-fn-1');

  beforeEach(() => {
    ai.mode = 'fullscreen';
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('각주 번호를 누르면 각주로, 되돌아가기를 누르면 번호로 포커스가 간다 — dirty 화면에서도 묻지 않는다', async () => {
    const view = renderScreen(withDirtyPage(<MessageBubble message={footnote()} />), { path: '/form' });
    const ref = await screen.findByRole('link', { name: '1' });

    await view.user.click(ref);

    expect(note()).toHaveFocus();
    expect(screen.getByRole('heading', { name: '각주' })).toBeInTheDocument();

    await view.user.click(screen.getByRole('link', { name: '본문의 각주 1 자리로 돌아가기' }));

    expect(ref).toHaveFocus();
    expect(window.location.hash).toBe('');
    expect(view.location()).toBe('/form');
    expect(ai.setMode).not.toHaveBeenCalled();
    expect(ai.closeAI).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('같은 각주를 두 번 가리키면 되돌아가기 이름이 번호로 갈린다', async () => {
    renderScreen(<MessageBubble message={createAIMessage({ role: 'assistant', content: '가[^1] 나[^1]\n\n[^1]: 출처' })} />);

    expect(await screen.findByRole('link', { name: '본문의 각주 1 자리로 돌아가기' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '본문의 각주 1-2 자리로 돌아가기' })).toBeInTheDocument();
  });

  it('Ctrl 클릭은 브라우저에 맡긴다', async () => {
    renderScreen(<MessageBubble message={footnote()} />, { path: '/form' });
    const ref = await screen.findByRole('link', { name: '1' });
    expect(ref).toHaveAttribute('href', '#user-content-fn-1');

    let preventedByApp: boolean | undefined;
    const record = (e: Event) => {
      preventedByApp = e.defaultPrevented;
      e.preventDefault();
    };
    document.addEventListener('click', record);
    fireEvent.click(ref, { ctrlKey: true });
    document.removeEventListener('click', record);

    expect(preventedByApp).toBe(false);
    expect(note()).not.toHaveFocus();
  });
});

/**
 * 응답이 확정되면 스트리밍 버블이 확정 버블로 바뀌며 위젯이 다시 마운트된다.
 * 실제 MessageList 로 그 교체를 재현한다 — 같은 input 객체가 그대로 넘어가는 것은 useAIChat 의 commitTurn 과 같다.
 */
describe('응답 확정으로 다시 마운트된 navigate_to (WD-1776)', () => {
  type Phase = 'history' | 'stream' | 'turn' | 'done' | 'next';

  function Chat({ initial }: { initial: Phase }) {
    const [message] = useState(initial === 'history' ? historyMessage : navigateMessage);
    const [phase, setPhase] = useState<Phase>(initial);
    const [dirty, setDirty] = useState(true);
    const live = phase === 'stream';
    return (
      <>
        <Routes>
          <Route path="/form" element={<DirtyPage dirty={dirty} />} />
          <Route path="*" element={<span>도착 화면</span>} />
        </Routes>
        {(['turn', 'done', 'next'] as const).map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => {
              // useAI 모킹은 렌더 때 읽히므로 단계를 바꾸기 전에 함께 바꾼다
              ai.isStreaming = p !== 'done';
              setPhase(p);
            }}
          >
            {p}
          </button>
        ))}
        <button type="button" onClick={() => setDirty(false)}>
          저장
        </button>
        <span data-testid="phase">{phase}</span>
        <MessageList
          messages={live ? [] : [message]}
          streamingMessage={live ? message : null}
          isStreaming={ai.isStreaming}
        />
      </>
    );
  }

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  // hidden: 확인 창이 뜨면 뒤 화면이 aria-hidden 이 된다 — 마운트 대기는 그와 무관해야 「창 없음」 단언에서 실패가 드러난다
  const widgetButton = () => screen.findByRole('button', { name: INPUT.label, hidden: true });
  const noDialog = () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

  /** 스트리밍 중 자동 이동이 띄운 확인 창을 「취소」한다 */
  async function cancelAutoMove() {
    const view = renderScreen(<Chat initial="stream" />, { path: '/form' });
    await view.user.click(await screen.findByRole('button', { name: '취소' }));
    await waitFor(noDialog);
    return view;
  }

  async function go(view: Awaited<ReturnType<typeof cancelAutoMove>>, phase: Phase) {
    await view.user.click(screen.getByRole('button', { name: phase }));
    expect(screen.getByTestId('phase')).toHaveTextContent(phase);
    // 다시 마운트된 위젯이 화면에 나온 뒤에 판정한다 — 마운트 전이면 「창 없음」이 거짓 통과한다
    await widgetButton();
  }

  it('취소한 뒤 스트리밍 중 턴이 확정돼도 다시 묻지 않고, 위젯 버튼은 여전히 이동을 요청한다', async () => {
    const view = await cancelAutoMove();

    await go(view, 'turn');

    noDialog();
    expect(view.location()).toBe('/form');

    await view.user.click(await widgetButton());
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('취소하고 응답이 끝난 뒤 다음 메시지를 보내도 다시 묻지 않는다', async () => {
    const view = await cancelAutoMove();

    await go(view, 'done');
    await go(view, 'next');

    noDialog();
    expect(view.location()).toBe('/form');
  });

  it('취소하고 저장한 뒤 다음 메시지를 보내도 화면이 옮겨지지 않는다', async () => {
    const view = await cancelAutoMove();

    await go(view, 'done');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await go(view, 'next');

    expect(view.location()).toBe('/form');
    expect(screen.getByText('폼 화면')).toBeInTheDocument();
  });

  it('히스토리로 불러온 위젯은 다음 메시지를 보내도 자동 이동하지 않는다', async () => {
    ai.isStreaming = false;
    const view = renderScreen(<Chat initial="history" />, { path: '/form' });
    // 지연 로드된 위젯이 비스트리밍 상태에서 먼저 마운트되게 기다린다
    await widgetButton();

    await go(view, 'next');

    noDialog();
    expect(view.location()).toBe('/form');
  });
});

describe('캔버스 위젯(CanvasWidget)의 navigate_to (WD-1776)', () => {
  it('dirty 화면에서는 확인 창이 뜨고 경로가 바뀌지 않는다', async () => {
    const view = renderScreen(
      withDirtyPage(
        <CanvasWidget
          widget={{ id: 'w1', toolName: 'navigate_to', input: liveInput(), layout: { width: 'half', height: 'half' }, timestamp: '2026-12-23T00:00:00Z' }}
          onRemove={() => {}}
        />,
      ),
      { path: '/form' },
    );

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(view.location()).toBe('/form');
    expect(screen.getByText('폼 화면')).toBeInTheDocument();
  });
});

describe('ReportModal 「실행 상세 보기」 (WD-1776)', () => {
  const DETAIL = '/ai-insights/jobs/1/executions/3';
  const onClose = vi.fn();

  /** 호출처처럼 열림 상태를 들고 리포트 모달을 띄운다 */
  function Host() {
    const [open, setOpen] = useState(true);
    return (
      <ReportModal
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        jobId={1}
        executionId={3}
      />
    );
  }

  const api = '/api/v1/proactive/jobs/1/executions/3';
  const renderModal = (ui: ReactElement) =>
    renderScreen(ui, {
      path: '/form',
      handlers: [
        http.get(api, () => HttpResponse.json(createJobExecution({ id: 3, jobId: 1, status: 'COMPLETED', result: null }))),
        http.get(api + '/html', () => HttpResponse.text('<html></html>', { headers: { 'Content-Type': 'text/html' } })),
      ],
    });

  const goToDetail = async (view: ReturnType<typeof renderModal>) =>
    view.user.click(await screen.findByRole('button', { name: /실행 상세 보기/ }));

  beforeEach(() => {
    onClose.mockClear();
  });

  it('모달을 닫은 뒤 확인 창이 뜨고 경로가 바뀌지 않는다', async () => {
    const view = renderModal(withDirtyPage(<Host />));

    await goToDetail(view);

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(view.location()).toBe('/form');
  });

  it.each(['fullscreen', 'native'])('%s 모드에서 막을 변경이 없으면 side 로 바꾸고 이동한다 (WD-1841)', async (mode) => {
    ai.mode = mode;
    const view = renderModal(<Host />);

    await goToDetail(view);

    await waitFor(() => expect(view.location()).toBe(DETAIL));
    expect(ai.setMode).toHaveBeenCalledWith('side');
    expect(ai.closeAI).not.toHaveBeenCalled();
  });

  it.each(['fullscreen', 'side'])('좁은 화면의 %s 모드에서는 덮고 있는 AI 를 닫고 상세를 보인다 (WD-1841)', async (mode) => {
    ai.mode = mode;
    ai.isDesktop = false;
    const view = renderModal(<Host />);

    await goToDetail(view);

    await waitFor(() => expect(view.location()).toBe(DETAIL));
    expect(ai.closeAI).toHaveBeenCalledTimes(1);
  });

  it('좁은 화면이라도 dirty 로 막히면 AI 를 닫지 않는다 (WD-1841)', async () => {
    ai.mode = 'fullscreen';
    ai.isDesktop = false;
    const view = renderModal(withDirtyPage(<Host />));

    await goToDetail(view);

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(ai.closeAI).not.toHaveBeenCalled();
  });

  it('전체 화면에서 dirty 면 묻는 동안도 「취소」 뒤에도 모드를 바꾸지 않는다 (WD-1841)', async () => {
    ai.mode = 'fullscreen';
    const view = renderModal(withDirtyPage(<Host />));

    await goToDetail(view);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(ai.setMode).not.toHaveBeenCalled();

    await view.user.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(ai.setMode).not.toHaveBeenCalled();
    expect(view.location()).toBe('/form');
  });

  it.each([
    { name: '사이드 모드', isOpen: true, mode: 'side' },
    { name: 'AI 를 닫은 채 저장 모드가 전체 화면', isOpen: false, mode: 'fullscreen' },
  ])('$name 에서는 이동만 하고 모드를 바꾸지 않는다 (WD-1841)', async ({ isOpen, mode }) => {
    ai.isOpen = isOpen;
    ai.mode = mode;
    const view = renderModal(<Host />);

    await goToDetail(view);

    await waitFor(() => expect(view.location()).toBe(DETAIL));
    expect(ai.setMode).not.toHaveBeenCalled();
  });
});
