/**
 * AIStatusChip 단위 테스트 — streaming 글로우와 초점 링의 합성 (WD-1588), 드롭다운 Escape (WD-1736)
 *
 * 결함: streaming 글로우가 inline style boxShadow 라 Tailwind ring(box-shadow)을 통째로 덮어,
 * 응답 생성 중에는 Tab 초점 링이 보이지 않았다.
 * 기대: 글로우는 클래스(shadow-[...])로, inline boxShadow 는 비어 있고 링 클래스가 함께 있다.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

let isStreaming = false;

// 칩 상태는 useAI 의 isStreaming 에서 나온다 — 공급자·알림 쿼리는 모킹한다.
vi.mock('./AIProvider', () => ({
  useAI: () => ({
    isOpen: false,
    mode: 'side',
    isStreaming,
    isThinking: false,
    openAI: vi.fn(),
    closeAI: vi.fn(),
    setMode: vi.fn(),
    currentSessionId: null,
    messages: [],
    streamingMessage: null,
    sendMessage: vi.fn(),
    sendAfterHistoryLoaded: vi.fn(),
    startNewSession: vi.fn(),
    contextTokens: 0,
    isLoadingHistory: false,
    setRestoreDraft: vi.fn(),
  }),
}));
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
