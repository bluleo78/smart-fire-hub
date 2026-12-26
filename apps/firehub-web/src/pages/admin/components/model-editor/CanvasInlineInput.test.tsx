/**
 * 캔버스 인라인 입력의 키보드 처리 시험 — 한글 조합 중 Esc 는 조합 취소용이라 입력을 닫지 않는다 (WD-1751).
 * 조합 중 Enter 한 번은 확정된 값으로 한 번만 저장한다 (WD-1755).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { COMPOSING_ENTER, COMPOSING_ESCAPES, PLAIN_ENTER, pressEnterWhileComposing } from '@/test/ime';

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
  });
});

describe('CanvasInlineInput — 한글 조합 중 Enter (WD-1755)', () => {
  /** 「화재 출」까지 친 입력과, 저장 중 잠금·해제를 흉내 내는 rerender 를 돌려준다 */
  function renderInput(validate?: (value: string) => string | null) {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const ui = (disabled: boolean) => (
      <CanvasInlineInput
        x={0}
        y={0}
        label="타입 이름"
        onCommit={onCommit}
        onCancel={onCancel}
        validate={validate}
        disabled={disabled}
      />
    );
    const { rerender } = render(ui(false));
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '타입 이름' });
    fireEvent.change(input, { target: { value: '화재 출' } });
    return { input, onCommit, onCancel, setDisabled: (disabled: boolean) => rerender(ui(disabled)) };
  }

  it('조합 중 Enter 한 번이 마지막 글자까지 한 번만 저장한다 (WD-1755)', () => {
    const { input, onCommit } = renderInput();

    pressEnterWhileComposing(input, '화재 출동');

    expect(onCommit).toHaveBeenCalledExactlyOnceWith('화재 출동');
  });

  it('조합 중 Enter 는 IME 에 맡기고 보통 Enter 만 기본 동작을 막는다 (WD-1755)', () => {
    const { input } = renderInput();

    fireEvent.compositionStart(input);
    // fireEvent 는 preventDefault 가 불리지 않으면 true 를 돌려준다
    expect(fireEvent.keyDown(input, COMPOSING_ENTER)).toBe(true);
    fireEvent.compositionEnd(input);
    fireEvent.keyUp(input, PLAIN_ENTER);
    expect(fireEvent.keyDown(input, PLAIN_ENTER)).toBe(false);
  });

  it('Safari 처럼 조합이 끝난 뒤 keyCode 229 로 온 Enter 도 저장한다 (WD-1755)', () => {
    const { input, onCommit } = renderInput();

    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229, isComposing: false });

    expect(onCommit).toHaveBeenCalledExactlyOnceWith('화재 출');
  });

  it('조합 중 Enter 뒤 바깥으로 초점이 옮겨지면 저장하지 않고 취소한다 (WD-1755)', () => {
    const { input, onCommit, onCancel } = renderInput();

    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, COMPOSING_ENTER);
    // 실제로 초점을 뺀다 — fireEvent.blur 는 activeElement 가 그대로라 「다른 탭으로 감」으로 본다
    act(() => input.blur());
    fireEvent.compositionEnd(input);

    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('조합 중 Enter 가 검증에 걸리면 닫지 않고, 고쳐서 누른 Enter 는 저장한다 (WD-1755)', () => {
    const { input, onCommit, onCancel } = renderInput((v) => (v === '나쁨' ? '쓸 수 없는 이름' : null));

    pressEnterWhileComposing(input, '나쁨');

    expect(screen.getByRole('alert')).toHaveTextContent('쓸 수 없는 이름');
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '좋음' } });
    fireEvent.keyDown(input, { key: 'a', keyCode: 65 });
    fireEvent.keyDown(input, PLAIN_ENTER);

    expect(onCommit).toHaveBeenCalledExactlyOnceWith('좋음');
  });

  it('저장이 실패해 입력이 다시 켜지면 첫 Enter 로 다시 저장한다 (WD-1755)', () => {
    const { input, onCommit, setDisabled } = renderInput();

    pressEnterWhileComposing(input, '화재 출동');
    setDisabled(true);
    setDisabled(false);
    fireEvent.keyDown(input, PLAIN_ENTER);

    expect(onCommit).toHaveBeenCalledTimes(2);
    // 조합으로 확정한 마지막 글자가 다시 그려도 남아 있어야 한다
    expect(onCommit).toHaveBeenLastCalledWith('화재 출동');
  });

  it('확정 Enter 의 keyup 없이 잠겼다 풀려도 첫 Enter 가 먹히지 않는다 (WD-1755)', () => {
    const { input, onCommit, setDisabled } = renderInput();

    // 저장 중 입력이 꺼지면 뒤따르는 Enter·keyup 이 오지 않아 거르기 표시가 남을 수 있다
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, COMPOSING_ENTER);
    fireEvent.compositionEnd(input);
    setDisabled(true);
    setDisabled(false);
    fireEvent.keyDown(input, PLAIN_ENTER);

    expect(onCommit).toHaveBeenCalledTimes(2);
  });
});

describe('CanvasInlineInput — 보이는 글자가 없는 값 (WD-2069)', () => {
  it('보이지 않는 문자만 넣고 Enter 를 누르면 아무것도 만들지 않고 닫는다 (WD-2069)', () => {
    const { input, onCommit, onCancel } = renderTyped();

    fireEvent.change(input, { target: { value: '\u200B' } });
    fireEvent.keyDown(input, PLAIN_ENTER);

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });
});
