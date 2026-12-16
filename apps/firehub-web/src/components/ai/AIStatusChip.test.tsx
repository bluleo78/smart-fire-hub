/**
 * AIStatusChip 단위 테스트 — streaming 글로우와 초점 링의 합성 (WD-1588)
 *
 * 결함: streaming 글로우가 inline style boxShadow 라 Tailwind ring(box-shadow)을 통째로 덮어,
 * 응답 생성 중에는 Tab 초점 링이 보이지 않았다.
 * 기대: 글로우는 클래스(shadow-[...])로, inline boxShadow 는 비어 있고 링 클래스가 함께 있다.
 */
import { render, screen } from '@testing-library/react';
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
