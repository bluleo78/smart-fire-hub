import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Sparkline } from './sparkline';

/**
 * WD-1533: 홈 건강 상태바 스파크라인 — 값이 전부 0이면 막대 대신 「최근 7일 없음」을 보이고,
 * 값이 있으면 aria-label 에 합계·일별 값을 담는다(막대는 aria-hidden).
 */
describe('Sparkline', () => {
  const LABEL = '최근 7일 파이프라인 실행 추이';

  it('값이 모두 0이면 막대 없이 「최근 7일 없음」을 보이고 라벨에도 담는다', () => {
    render(<Sparkline data={[0, 0, 0, 0, 0, 0, 0]} ariaLabel={LABEL} testId="sp" />);
    const root = screen.getByTestId('sp');
    expect(screen.getByText('최근 7일 없음')).toBeInTheDocument();
    expect(root.querySelectorAll(':scope > div')).toHaveLength(0);
    expect(root).toHaveAttribute('aria-label', `${LABEL} — 최근 7일 없음`);
  });

  it('빈 배열도 같은 문구를 보인다', () => {
    render(<Sparkline data={[]} ariaLabel={LABEL} testId="sp" />);
    const root = screen.getByTestId('sp');
    expect(screen.getByText('최근 7일 없음')).toBeInTheDocument();
    expect(root.querySelectorAll(':scope > div')).toHaveLength(0);
    expect(root).toHaveAttribute('aria-label', `${LABEL} — 최근 7일 없음`);
  });

  it('값이 있으면 라벨에 합계·일별 값을 담고 막대는 aria-hidden 이다', () => {
    render(<Sparkline data={[1, 0, 3, 0, 0, 2, 4]} unit="회" ariaLabel={LABEL} testId="sp" />);
    const root = screen.getByTestId('sp');
    expect(root).toHaveAttribute(
      'aria-label',
      `${LABEL} — 합계 10회, 일별(오래된 날부터) 1, 0, 3, 0, 0, 2, 4`,
    );
    const bars = root.querySelectorAll(':scope > div');
    expect(bars).toHaveLength(7);
    bars.forEach((bar) => expect(bar).toHaveAttribute('aria-hidden', 'true'));
    expect(screen.queryByText('최근 7일 없음')).not.toBeInTheDocument();
  });

  it('마지막 날에만 값이 있어도 막대 7개를 그린다', () => {
    render(<Sparkline data={[0, 0, 0, 0, 0, 0, 3]} ariaLabel={LABEL} testId="sp" />);
    expect(screen.getByTestId('sp').querySelectorAll(':scope > div')).toHaveLength(7);
    expect(screen.queryByText('최근 7일 없음')).not.toBeInTheDocument();
  });

  it('ariaLabel 이 없어도 값이 있으면 라벨이 합계로 시작한다', () => {
    render(<Sparkline data={[1, 0, 3, 0, 0, 2, 4]} unit="회" testId="sp" />);
    const label = screen.getByTestId('sp').getAttribute('aria-label') ?? '';
    expect(label.startsWith('합계 ')).toBe(true);
    expect(label).not.toContain('undefined');
  });

  it('unit 을 생략하면 「건」을 쓴다', () => {
    render(<Sparkline data={[1, 0, 3, 0, 0, 2, 4]} ariaLabel={LABEL} testId="sp" />);
    expect(screen.getByTestId('sp').getAttribute('aria-label')).toContain('합계 10건');
  });
});
