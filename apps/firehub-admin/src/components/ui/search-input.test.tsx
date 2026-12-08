import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SearchInput } from './search-input';

/** 부모가 value 를 들고 있는 실제 사용 형태. onChange 호출을 spy 로 함께 기록한다. */
function Harness({ initial = '', maxLength, spy }: { initial?: string; maxLength?: number; spy: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <SearchInput
      aria-label="검색"
      value={value}
      maxLength={maxLength}
      onChange={(v) => {
        spy(v);
        setValue(v);
      }}
    />
  );
}

describe('SearchInput 조합·상한 (WD-979·WD-1131·WD-1143)', () => {
  it('조합이 끝난 값이 상한을 넘으면 잘라 표시하고 잘린 값만 부모에 보낸다 (WD-1131)', () => {
    const spy = vi.fn();
    render(<Harness maxLength={5} spy={spy} />);
    const input = screen.getByLabelText('검색');
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '가나다라마바사' } });
    // 조합 중에는 부모에 보내지 않고 자르지도 않는다
    expect(spy).not.toHaveBeenCalled();
    expect(input).toHaveValue('가나다라마바사');
    fireEvent.compositionEnd(input);
    expect(input).toHaveValue('가나다라마');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('가나다라마');
  });

  it('조합이 아닌 일반 입력도 상한으로 자른다 (WD-1131)', () => {
    const spy = vi.fn();
    render(<Harness maxLength={3} spy={spy} />);
    const input = screen.getByLabelText('검색');
    fireEvent.change(input, { target: { value: 'abcdef' } });
    expect(input).toHaveValue('abc');
    expect(spy).toHaveBeenCalledWith('abc');
  });

  it('상한이 없으면 길이와 무관하게 그대로 보낸다', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    const input = screen.getByLabelText('검색');
    fireEvent.change(input, { target: { value: 'a'.repeat(300) } });
    expect(spy).toHaveBeenCalledWith('a'.repeat(300));
  });

  it('처음 받은 외부 값이 상한을 넘으면 잘라 표시하고 부모에 알린다 (WD-1143)', () => {
    const spy = vi.fn();
    render(<Harness initial="abcdefgh" maxLength={4} spy={spy} />);
    expect(screen.getByLabelText('검색')).toHaveValue('abcd');
    expect(spy).toHaveBeenCalledWith('abcd');
  });

  it('외부 값이 나중에 상한을 넘어도 잘라 표시하고 부모에 알린다 (WD-1143)', () => {
    const spy = vi.fn();
    const { rerender } = render(<SearchInput aria-label="검색" value="" maxLength={4} onChange={spy} />);
    rerender(<SearchInput aria-label="검색" value="abcdefgh" maxLength={4} onChange={spy} />);
    expect(screen.getByLabelText('검색')).toHaveValue('abcd');
    expect(spy).toHaveBeenCalledWith('abcd');
  });

  it('조합 중 들어온 외부 값은 칸을 덮지 않고, 조합이 끝나면 조합한 글자가 남는다 (WD-979)', () => {
    const spy = vi.fn();
    const { rerender } = render(<SearchInput aria-label="검색" value="" onChange={spy} />);
    const input = screen.getByLabelText('검색');
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '한' } });
    // 조합 중 부모가 옛 값('가')을 내려보내도 표시 글자는 그대로
    rerender(<SearchInput aria-label="검색" value="가" onChange={spy} />);
    expect(input).toHaveValue('한');
    fireEvent.compositionEnd(input);
    expect(input).toHaveValue('한');
    expect(spy).toHaveBeenLastCalledWith('한');
  });

  it('지우기(X)를 누르면 값이 비고 초점이 검색 입력에 남는다 (WD-1272)', () => {
    const spy = vi.fn();
    render(<Harness initial="abc" spy={spy} />);
    fireEvent.click(screen.getByRole('button', { name: '검색어 지우기' }));
    const input = screen.getByLabelText('검색');
    expect(input).toHaveValue('');
    expect(spy).toHaveBeenLastCalledWith('');
    expect(input).toHaveFocus();
  });
});
