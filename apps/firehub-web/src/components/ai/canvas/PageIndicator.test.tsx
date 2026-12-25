import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { CanvasPage } from '../../../types/ai';
import { PageIndicator } from './PageIndicator';

/**
 * AI 캔버스 쪽 이동 버튼 가드 단위 시험 (WD-2006).
 * 끝 쪽에서 네이티브 disabled 로 잠그면 초점이 body 로 떨어지므로 aria-disabled 로 잠근다.
 */
const pages = (count: number): CanvasPage[] =>
  Array.from({ length: count }, (_, i) => ({ id: `p${i}`, label: `쪽 ${i + 1}`, widgets: [] }));

function renderAt(activeIndex: number, count = 3) {
  const onPageChange = vi.fn();
  render(<PageIndicator pages={pages(count)} activeIndex={activeIndex} onPageChange={onPageChange} />);
  return {
    onPageChange,
    prev: screen.queryByRole('button', { name: '이전 페이지' }),
    next: screen.queryByRole('button', { name: '다음 페이지' }),
  };
}

describe('PageIndicator 이전/다음 버튼 가드', () => {
  it('첫 쪽에서 이전 버튼은 aria-disabled 로 잠기고 눌러도 onPageChange 를 부르지 않는다', () => {
    const { onPageChange, prev, next } = renderAt(0);
    expect(prev).toHaveAttribute('aria-disabled', 'true');
    expect(prev).not.toBeDisabled();
    fireEvent.click(prev!);
    expect(onPageChange).not.toHaveBeenCalled();

    expect(next).not.toHaveAttribute('aria-disabled');
    fireEvent.click(next!);
    expect(onPageChange).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('마지막 쪽에서 다음 버튼은 aria-disabled 로 잠기고 눌러도 onPageChange 를 부르지 않는다', () => {
    const { onPageChange, prev, next } = renderAt(2);
    expect(next).toHaveAttribute('aria-disabled', 'true');
    expect(next).not.toBeDisabled();
    fireEvent.click(next!);
    expect(onPageChange).not.toHaveBeenCalled();

    expect(prev).not.toHaveAttribute('aria-disabled');
    fireEvent.click(prev!);
    expect(onPageChange).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('위젯을 지워 현재 쪽이 범위를 넘으면 다음을 눌러 실제 마지막 쪽으로 돌아간다', () => {
    const { onPageChange, next } = renderAt(3, 2);
    fireEvent.click(next!);
    expect(onPageChange).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('한 쪽뿐이면 이전/다음 버튼이 없다', () => {
    const { prev, next } = renderAt(0, 1);
    expect(prev).not.toBeInTheDocument();
    expect(next).not.toBeInTheDocument();
  });
});
