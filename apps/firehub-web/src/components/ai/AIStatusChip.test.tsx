/**
 * AIStatusChip 단위 테스트 — streaming 글로우와 초점 링의 합성 (WD-1588), 드롭다운 Escape (WD-1736)
 *
 * 결함: streaming 글로우가 inline style boxShadow 라 Tailwind ring(box-shadow)을 통째로 덮어,
 * 응답 생성 중에는 Tab 초점 링이 보이지 않았다.
 * 기대: 글로우는 클래스(shadow-[...])로, inline boxShadow 는 비어 있고 링 클래스가 함께 있다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let isStreaming = false;
let isUploading = false;
let isLoadingHistory = false;
let isOpen = false;
/** AI 를 연 순간의 초점 자리 — 이동으로 닫히면 null 이 된다 */
const openFocusOriginRef: { current: Element | null } = { current: null };
const sendMessage = vi.fn<(content: string) => Promise<boolean>>(() => Promise.resolve(true));

// 칩 상태는 useAI 의 isStreaming 에서 나온다 — 공급자·알림 쿼리는 모킹한다.
vi.mock('./AIProvider', () => ({
  useAI: () => ({
    isOpen,
    mode: 'side',
    isStreaming,
    isThinking: false,
    openAI: vi.fn(),
    closeAI: vi.fn(),
    setMode: vi.fn(),
    currentSessionId: null,
    messages: [],
    streamingMessage: null,
    sendMessage,
    sendAfterHistoryLoaded: vi.fn(),
    startNewSession: vi.fn(),
    contextTokens: 0,
    isLoadingHistory,
    isUploading,
    setRestoreDraft: vi.fn(),
    openFocusOriginRef,
  }),
}));
const screenSize = vi.hoisted(() => ({ isDesktop: true }));
vi.mock('../../hooks/useMediaQuery', () => ({ useMediaQuery: () => screenSize.isDesktop }));
vi.mock('../../hooks/queries/useProactiveMessages', () => ({
  useUnreadCount: () => ({ data: 0 }),
}));

import { AIStatusChip } from './AIStatusChip';

describe('AIStatusChip 초점 링 (WD-1588)', () => {
  it('streaming 이면 글로우는 클래스로, inline boxShadow 는 비고 링 클래스가 있다', () => {
    isStreaming = true;
    render(<AIStatusChip />);
    const chip = screen.getByRole('button', { name: /^AI 상태/ });
    expect(chip.style.boxShadow).toBe('');
    expect(chip.className).toContain('shadow-[0_0_12px');
    expect(chip.className).toContain('focus-visible:ring-[3px]');
  });

  it('idle 이면 글로우 클래스 없이 링 클래스만 있다', () => {
    isStreaming = false;
    render(<AIStatusChip />);
    const chip = screen.getByRole('button', { name: /^AI 상태/ });
    expect(chip.style.boxShadow).toBe('');
    expect(chip.className).not.toContain('shadow-[');
    expect(chip.className).toContain('focus-visible:ring-[3px]');
  });
});

// WD-1736: 위 겹(Radix 대화상자 등)이 document 캡처에서 preventDefault 로 쓴 Escape 로는 드롭다운을 닫지 않는다
describe('AIStatusChip 위 겹이 쓴 Escape (WD-1736)', () => {
  it('드롭다운이 열린 채 남고, 위 겹이 없으면 Escape 로 닫힌다', async () => {
    isStreaming = false;
    render(<AIStatusChip />);
    const chip = screen.getByRole('button', { name: /^AI 상태/ });
    // 호버 3초 대신 키보드(ArrowDown)로 연다
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    expect(chip).toHaveAttribute('aria-expanded', 'true');

    // Radix 처럼 document 캡처에서 먼저 쓰는 위 겹을 흉내 낸다
    const consume = (e: KeyboardEvent) => {
      if (e.key === 'Escape') e.preventDefault();
    };
    document.addEventListener('keydown', consume, true);
    try {
      // fireEvent 가 false 를 주면 preventDefault 된 것
      expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(false);
      expect(chip).toHaveAttribute('aria-expanded', 'true');
    } finally {
      document.removeEventListener('keydown', consume, true);
    }

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(chip).toHaveAttribute('aria-expanded', 'false');
  });

  it('서랍 등에 가려진(inert) 동안에는 Escape 를 소비하지 않는다', () => {
    isStreaming = false;
    const { container } = render(<AIStatusChip />);
    const chip = screen.getByRole('button', { name: /^AI 상태/ });
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    container.setAttribute('inert', '');

    // true = preventDefault 되지 않음 → 위 겹이 그대로 받는다
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true);
    expect(chip).toHaveAttribute('aria-expanded', 'true');
  });
});

// WD-1842: 답변·업로드·이력 로딩 중에는 빠른 입력이 이유를 보이고 글을 남긴다
describe('AIStatusChip 빠른 입력 막힘 안내 (WD-1842)', () => {
  const STREAMING_HINT = '답변이 나오는 중이라 끝난 뒤에 보낼 수 있습니다.';
  const HISTORY_HINT = '대화 이력을 불러오는 중이라 잠시 뒤에 보낼 수 있습니다.';

  beforeEach(() => {
    isStreaming = false;
    isUploading = false;
    isLoadingHistory = false;
    sendMessage.mockClear();
  });

  /** 드롭다운을 키보드로 열고 빠른 입력에 글을 적는다 */
  function typeQuestion() {
    const view = render(<AIStatusChip />);
    const chip = screen.getByRole('button', { name: /^AI 상태/ });
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '질문' } });
    return { ...view, chip, input };
  }

  it.each([
    ['답변 중', () => { isStreaming = true; }, STREAMING_HINT],
    ['업로드 중', () => { isUploading = true; }, '파일을 올리는 중이라 잠시 뒤에 보낼 수 있습니다.'],
    ['이력 로딩 중', () => { isLoadingHistory = true; }, HISTORY_HINT],
  ])('%s 에는 보내지 않고 글과 이유를 남긴다', (_name, block, hint) => {
    block();
    const { chip, input } = typeQuestion();

    expect(screen.getByRole('button', { name: '질문 보내기' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(input).toHaveValue('질문');
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAccessibleDescription(hint);
  });

  it('답변 중이 아니면 안내 없이 보낸다', () => {
    const { input } = typeQuestion();

    expect(input).not.toHaveAccessibleDescription();
    expect(screen.queryByText(STREAMING_HINT)).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(sendMessage).toHaveBeenCalledWith('질문');
  });

  it('답변이 끝나면 남은 글을 그대로 보낼 수 있다', () => {
    isStreaming = true;
    const { input, rerender } = typeQuestion();
    expect(screen.getByText(STREAMING_HINT)).toBeInTheDocument();

    isStreaming = false;
    rerender(<AIStatusChip />);

    expect(screen.queryByText(STREAMING_HINT)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '질문 보내기' })).toBeEnabled();
    expect(input).toHaveValue('질문');
  });
});

// WD-1875: 좁은 화면에서 AI 가 닫히면(이동·X·Esc) 칩의 호버 타이머·드롭다운을 거둔다 — 드러난 화면을 드롭다운이 덮지 않게
describe('AIStatusChip 좁은 화면에서 AI 가 닫힘 (WD-1875)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    isStreaming = false;
    isOpen = true;
    openFocusOriginRef.current = document.body;
    screenSize.isDesktop = false;
  });
  afterEach(() => {
    vi.useRealTimers();
    isOpen = false;
    screenSize.isDesktop = true;
  });

  const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  function setup() {
    const view = render(<AIStatusChip />);
    const chip = screen.getByRole('button', { name: /^AI 상태/ });
    /** 창이 닫힌 것처럼 다시 그린다 */
    const closeAIWindow = () => {
      isOpen = false;
      view.rerender(<AIStatusChip />);
    };
    const reopen = () => {
      isOpen = true;
      view.rerender(<AIStatusChip />);
    };
    return { chip, closeAIWindow, reopen };
  }

  it('칩을 누른 뒤 3초가 지나 드롭다운이 떠 있어도 닫히면 사라진다', () => {
    const { chip, closeAIWindow } = setup();
    fireEvent.click(chip);
    advance(3100);
    expect(chip).toHaveAttribute('aria-expanded', 'true');

    closeAIWindow();

    expect(chip).toHaveAttribute('aria-expanded', 'false');
  });

  it('초점이 드롭다운 안에 있었으면 칩으로 돌아온다', () => {
    const { chip, closeAIWindow } = setup();
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    // 키보드로 열면 드롭다운이 초점을 받는다
    expect(chip).not.toHaveFocus();
    expect(document.body).not.toHaveFocus();

    closeAIWindow();

    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(chip).toHaveFocus();
  });

  it('이동으로 닫혔으면 초점이 드롭다운 안에 있었어도 칩이 받지 않는다 — 새 화면 제목의 몫', () => {
    const { chip, closeAIWindow } = setup();
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    expect(chip).not.toHaveFocus();
    // revealPage 는 창을 닫으며 복귀 지점을 비운다
    openFocusOriginRef.current = null;

    closeAIWindow();

    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(chip).not.toHaveFocus();
  });

  /** 드롭다운을 키보드로 열어 빠른 질문 칸에 글을 쓴다 */
  function typeQuickQuestion(chip: HTMLElement) {
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    const input = screen.getByRole('textbox');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '질문' } });
    return input;
  }

  it('빠른 질문을 보내면 칩이 초점을 받지 않고, AI 를 닫을 때 돌아올 자리만 칩이 된다', () => {
    isOpen = false;
    const { chip, reopen, closeAIWindow } = setup();
    const input = typeQuickQuestion(chip);

    fireEvent.keyDown(input, { key: 'Enter' });
    reopen();

    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(chip).not.toHaveFocus();
    expect(openFocusOriginRef.current).toBe(chip);

    closeAIWindow();
    expect(chip).toHaveFocus();
  });

  it('드롭다운이 초점을 쥔 채 AI 가 열리면 초점을 놓고 돌아올 자리를 칩으로 정한다', () => {
    isOpen = false;
    const { chip, reopen } = setup();
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    expect(screen.getByRole('dialog', { name: 'AI 상태 및 제어' })).toHaveFocus();

    // 공급자는 여는 순간의 초점 자리를 적는다
    openFocusOriginRef.current = document.activeElement;
    reopen();

    expect(document.body).toHaveFocus();
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(openFocusOriginRef.current).toBe(chip);
  });

  it('드롭다운이 초점을 쥔 채 마우스로 닫힌 뒤, 다른 곳에서 연 AI 의 돌아올 자리는 바꾸지 않는다', () => {
    isOpen = false;
    const { chip, reopen } = setup();
    fireEvent.keyDown(chip, { key: 'ArrowDown' });
    fireEvent.mouseLeave(chip);
    advance(400);
    expect(chip).toHaveAttribute('aria-expanded', 'false');

    const editor = document.body.appendChild(document.createElement('input'));
    editor.focus();
    openFocusOriginRef.current = editor;
    reopen();

    expect(openFocusOriginRef.current).toBe(editor);
    expect(editor).toHaveFocus();
    editor.remove();
  });

  it('한글 조합 중 Enter 로는 빠른 질문을 보내지 않는다', () => {
    isOpen = false;
    sendMessage.mockClear();
    const { chip } = setup();
    const input = typeQuickQuestion(chip);

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(chip).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('넓은 화면에서는 AI 가 닫혀도 떠 있던 드롭다운이 남는다', () => {
    screenSize.isDesktop = true;
    const { chip, closeAIWindow } = setup();
    fireEvent.click(chip);
    advance(3100);

    closeAIWindow();

    expect(chip).toHaveAttribute('aria-expanded', 'true');
  });

  it('3초가 되기 전에 닫히면 그 뒤에도 뜨지 않는다', () => {
    const { chip, closeAIWindow, reopen } = setup();
    fireEvent.mouseEnter(chip);
    advance(1000);
    closeAIWindow();
    advance(5000);
    expect(chip).toHaveAttribute('aria-expanded', 'false');

    // 칩 클릭이 건 타이머(다음 프레임에 시작)도 거둔다
    reopen();
    fireEvent.click(chip);
    closeAIWindow();
    advance(5000);
    expect(chip).toHaveAttribute('aria-expanded', 'false');
  });

  it('닫힌 직후의 mouseenter 로는 뜨지 않고, mousemove 뒤에는 뜬다', () => {
    const { chip, closeAIWindow } = setup();
    closeAIWindow();

    fireEvent.mouseEnter(chip);
    advance(5000);
    expect(chip).toHaveAttribute('aria-expanded', 'false');

    fireEvent.mouseMove(chip);
    advance(3100);
    expect(chip).toHaveAttribute('aria-expanded', 'true');
  });

  it('닫힌 뒤 마우스가 한 번 벗어나면 다음 mouseenter 로 다시 뜬다', () => {
    const { chip, closeAIWindow } = setup();
    closeAIWindow();

    fireEvent.mouseLeave(chip);
    fireEvent.mouseEnter(chip);
    advance(3100);

    expect(chip).toHaveAttribute('aria-expanded', 'true');
  });
});
