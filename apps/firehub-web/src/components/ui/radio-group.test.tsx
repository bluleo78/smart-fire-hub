import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { RadioGroup, RadioGroupItem } from './radio-group';

/**
 * 세 항목(a·b·c) 제어 RadioGroup 하네스.
 * value state 와 onValueChange 스파이를 함께 두어 "선택이 실제로 바뀌었는가"와
 * "onValueChange 가 몇 번 불렸는가"를 모두 잴 수 있게 한다.
 */
function Harness({
  onValueChange,
  disabled,
  orientation,
  onKeyDown,
  initialValue = '',
  applyChange = true,
}: {
  onValueChange: (value: string) => void;
  disabled?: boolean;
  orientation?: 'horizontal' | 'vertical';
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  /** 처음 선택된 값 */
  initialValue?: string;
  /** false 면 부모가 바뀐 값을 반영하지 않는다(확인 대화상자를 거치는 소비처 흉내) */
  applyChange?: boolean;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <RadioGroup
      value={value}
      disabled={disabled}
      orientation={orientation}
      onKeyDown={onKeyDown}
      onValueChange={(next) => {
        if (applyChange) setValue(next);
        onValueChange(next);
      }}
    >
      <RadioGroupItem value="a" aria-label="a" />
      <RadioGroupItem value="b" aria-label="b" />
      <RadioGroupItem value="c" aria-label="c" />
    </RadioGroup>
  );
}

/** 포커스 이동 setTimeout 이 지나도록 잠깐 기다린다(선택이 바뀌지 않음을 확인할 때 쓴다). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('RadioGroup 화살표 키 선택', () => {
  it('arrow key selects the next radio even when keyup arrives before focus moves', async () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);
    const b = screen.getByRole('radio', { name: 'b' });
    const c = screen.getByRole('radio', { name: 'c' });

    // b 를 클릭해 선택·포커스
    fireEvent.click(b);
    b.focus();
    expect(b).toHaveAttribute('aria-checked', 'true');

    // 누르자마자 뗀다 — Radix 의 keyup 이 "화살표 눌림" 플래그를 포커스 이동 전에 지우는 경우
    fireEvent.keyDown(b, { key: 'ArrowDown' });
    fireEvent.keyUp(b, { key: 'ArrowDown' });

    await waitFor(() => expect(c).toHaveAttribute('aria-checked', 'true'));
    expect(onValueChange).toHaveBeenLastCalledWith('c');
  });

  it('does not call onValueChange twice when Radix already selected', async () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);
    const b = screen.getByRole('radio', { name: 'b' });
    const c = screen.getByRole('radio', { name: 'c' });

    fireEvent.click(b);
    b.focus();
    onValueChange.mockClear();

    // keyup 없이 keyDown 만 — Radix 가 스스로 선택하는 경로
    fireEvent.keyDown(b, { key: 'ArrowDown' });
    await waitFor(() => expect(c).toHaveAttribute('aria-checked', 'true'));
    await settle();

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith('c');
  });

  // 확인 대화상자처럼 부모가 값을 바로 반영하지 않으면 aria-checked 가 false 로 남는다 —
  // 그래도 Radix 가 이미 부른 onValueChange 를 보정 click 이 한 번 더 부르면 안 된다(/code-review 지적).
  it('does not call onValueChange twice when the parent defers the value', async () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} initialValue="b" applyChange={false} />);
    const b = screen.getByRole('radio', { name: 'b' });
    const c = screen.getByRole('radio', { name: 'c' });
    b.focus();

    // keyup 없이 keyDown 만 — Radix 가 스스로 onValueChange('c') 를 부르는 경로
    fireEvent.keyDown(b, { key: 'ArrowDown' });
    await waitFor(() => expect(c).toHaveFocus());
    await settle();

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith('c');
    expect(c).toHaveAttribute('aria-checked', 'false');
  });

  it('disabled group ignores arrows', async () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} disabled />);
    const b = screen.getByRole('radio', { name: 'b' });
    const c = screen.getByRole('radio', { name: 'c' });

    b.focus();
    fireEvent.keyDown(b, { key: 'ArrowDown' });
    fireEvent.keyUp(b, { key: 'ArrowDown' });
    await settle();

    expect(c).toHaveAttribute('aria-checked', 'false');
    expect(b).toHaveAttribute('aria-checked', 'false');
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('user onKeyDown is still called with the arrow key event', async () => {
    const onValueChange = vi.fn();
    const onKeyDown = vi.fn();
    render(<Harness onValueChange={onValueChange} onKeyDown={onKeyDown} />);
    const b = screen.getByRole('radio', { name: 'b' });
    const c = screen.getByRole('radio', { name: 'c' });

    fireEvent.click(b);
    b.focus();

    fireEvent.keyDown(b, { key: 'ArrowDown' });
    fireEvent.keyUp(b, { key: 'ArrowDown' });

    // 사용자 prop 이 삼켜지지 않고, 보정 선택도 함께 동작한다
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyDown.mock.calls[0][0].key).toBe('ArrowDown');
    await waitFor(() => expect(c).toHaveAttribute('aria-checked', 'true'));
  });

  it('modifier+arrow does not select an unchecked focused radio', async () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);
    const a = screen.getByRole('radio', { name: 'a' });

    // 선택 없는 그룹에 Tab 으로 들어온 상태: 첫 라디오에 포커스, 미선택
    a.focus();
    fireEvent.keyDown(a, { key: 'ArrowDown', shiftKey: true });
    fireEvent.keyUp(a, { key: 'ArrowDown', shiftKey: true });
    await settle();

    expect(a).toHaveAttribute('aria-checked', 'false');
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('off-axis arrow in a horizontal group selects nothing', async () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} orientation="horizontal" />);
    const a = screen.getByRole('radio', { name: 'a' });

    a.focus();
    fireEvent.keyDown(a, { key: 'ArrowDown' });
    fireEvent.keyUp(a, { key: 'ArrowDown' });
    await settle();

    expect(screen.getAllByRole('radio').every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
