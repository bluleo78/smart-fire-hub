import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SegmentedRadioGroup } from './SegmentedRadioGroup';

/** 분할 버튼 라디오 그룹 단위 테스트 (WD-1580) */
const OPTIONS = [
  { value: 'TABLE', label: '테이블' },
  { value: 'DOCUMENT', label: '문서' },
  { value: 'FILE', label: '파일' },
] as const;

function setup(onValueChange = vi.fn()) {
  render(
    <SegmentedRadioGroup
      aria-label="저장 방식"
      value="DOCUMENT"
      onValueChange={onValueChange}
      options={OPTIONS}
    />,
  );
  return onValueChange;
}

describe('SegmentedRadioGroup', () => {
  it('radiogroup 안에 항목 3개가 있고 고른 값만 aria-checked=true 이다', () => {
    setup();
    expect(screen.getByRole('radiogroup', { name: '저장 방식' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: '문서' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '테이블' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: '파일' })).toHaveAttribute('aria-checked', 'false');
  });

  it('다른 항목을 클릭하면 onValueChange 가 그 값으로 불린다', async () => {
    const onChange = setup();
    await userEvent.click(screen.getByRole('radio', { name: '파일' }));
    expect(onChange).toHaveBeenCalledWith('FILE');
  });

  it('고른 항목에서 ArrowRight 를 누르면 다음 값으로 불린다', async () => {
    const onChange = setup();
    // 고른 항목을 클릭이 아닌 탭 이동으로 포커스한 뒤 방향키를 누른다. Radix 는 방향키 이동을
    // 타이머(requestAnimationFrame)로 미뤄 선택에 반영하므로 waitFor 로 기다린다.
    await userEvent.tab();
    expect(screen.getByRole('radio', { name: '문서' })).toHaveFocus();
    // keyup 을 보내지 않는다: Radix 는 keydown~keyup 사이에 포커스가 오면 방향키 이동으로 보고 선택하는데,
    // 포커스 이동이 같은 타이머로 미뤄져 userEvent 의 keyup 이 먼저 와 버리기 때문.
    fireEvent.keyDown(screen.getByRole('radio', { name: '문서' }), { key: 'ArrowRight' });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('FILE'));
  });
});

/** 공용 래퍼의 화살표 짧은 누름 보정을 받는지 (WD-1633) */
describe('SegmentedRadioGroup 화살표 짧은 누름 (WD-1633)', () => {
  const ABC = [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
    { value: 'c', label: 'C' },
  ] as const;

  // applyChange 가 false 면 부모가 값을 반영하지 않는 상황을 흉내 낸다
  function Harness({ onChange, applyChange }: { onChange: (v: string) => void; applyChange: boolean }) {
    const [v, setV] = useState<string>('a');
    return (
      <SegmentedRadioGroup
        aria-label="항목"
        value={v}
        options={ABC}
        onValueChange={(next) => {
          onChange(next);
          if (applyChange) setV(next);
        }}
      />
    );
  }

  it('화살표를 눌렀다 바로 떼도 포커스와 함께 다음 항목이 선택된다 (WD-1633)', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} applyChange />);
    const b = screen.getByRole('radio', { name: 'B' });
    fireEvent.click(b);
    b.focus();
    fireEvent.keyDown(b, { key: 'ArrowRight' });
    fireEvent.keyUp(b, { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByRole('radio', { name: 'C' })).toHaveAttribute('aria-checked', 'true'));
    expect(onChange).toHaveBeenLastCalledWith('c');
  });

  /** 포커스 이동 setTimeout 뒤 보정 click 이 일어날 틈을 준다(래퍼 시험 radio-group.test.tsx 의 settle 과 같은 값). */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  // 확인 대화상자처럼 부모가 값을 바로 반영하지 않으면 aria-checked 가 false 로 남는다 — Radix 가 이미 부른 onValueChange 를
  // 래퍼의 보정 click 이 한 번 더 부르면 안 된다. keyup 없이 keyDown 만 보내 Radix 가 스스로 선택하는 경로를 만든다(그래야 중복 방지 장치를 거친다).
  it('부모가 값을 늦게 반영해도 onValueChange 는 한 번만 불린다 (WD-1633)', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} applyChange={false} />);
    const b = screen.getByRole('radio', { name: 'B' });
    const c = screen.getByRole('radio', { name: 'C' });
    fireEvent.click(b);
    b.focus();
    onChange.mockClear();
    fireEvent.keyDown(b, { key: 'ArrowRight' });
    await waitFor(() => expect(c).toHaveFocus());
    // 두 번째 호출이 있으면 이 틈에 생긴다
    await settle();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('c');
    expect(c).toHaveAttribute('aria-checked', 'false');
  });

  it('세그먼트 사이 간격 없이 한 줄로 그린다 (WD-1633)', () => {
    render(<Harness onChange={vi.fn()} applyChange />);
    const g = screen.getByRole('radiogroup');
    expect(g).toHaveClass('gap-0', 'inline-flex');
    expect(g).not.toHaveClass('grid');
  });
});
