/**
 * 캔버스 인라인 입력의 키보드 처리 시험 — 한글 조합 중 Esc 는 조합 취소용이라 입력을 닫지 않는다 (WD-1751).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { COMPOSING_ESCAPES } from '@/test/ime';

import CanvasInlineInput from './CanvasInlineInput';

/** 입력을 올리고 「화재 출」까지 친 상태로 돌려준다 */
function renderTyped() {
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  render(<CanvasInlineInput x={0} y={0} label="타입 이름" onCommit={onCommit} onCancel={onCancel} />);
  const input = screen.getByRole('textbox', { name: '타입 이름' });
  fireEvent.change(input, { target: { value: '화재 출' } });
  return { input, onCommit, onCancel };
}

describe('CanvasInlineInput — 한글 조합 중 Esc (WD-1751)', () => {
  it.each(COMPOSING_ESCAPES)('조합 중 Esc($form)는 취소하지 않고 친 글자를 남기며, 이어 누른 보통 Esc 는 취소한다 (WD-1751)', ({ event }) => {
    const { input, onCancel } = renderTyped();

    // preventDefault 도 부르지 않아야 IME 가 조합을 스스로 취소한다 — fireEvent 는 그때 true 를 돌려준다
    expect(fireEvent.keyDown(input, event)).toBe(true);

    expect(onCancel).not.toHaveBeenCalled();
    expect(input).toHaveValue('화재 출');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it.each(COMPOSING_ESCAPES)('조합 중 Esc($form) 뒤 Enter 는 남은 글자로 저장한다 (WD-1751)', ({ event }) => {
    const { input, onCommit } = renderTyped();

    fireEvent.keyDown(input, event);
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onCommit).toHaveBeenCalledExactlyOnceWith('화재 출');
  });});
