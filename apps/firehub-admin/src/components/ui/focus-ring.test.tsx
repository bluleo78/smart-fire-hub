import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Badge } from './badge';
import { Button } from './button';

/**
 * 기본형 Button·Badge 포커스 링 클래스 (WD-1648).
 * 왜: primary 배경에 3px 링을 바로 붙이면 테마에 따라 링이 배경과 구분되지 않아,
 * 기본형만 배경색 1px 간격 + 2px 링(바깥 3px)으로 그린다. cn(twMerge) 가 base 의 ring-[3px] 을 덮어쓴다.
 */
describe('기본형 포커스 링 클래스', () => {
  it.each([
    ['Button', () => render(<Button>저장</Button>), () => screen.getByRole('button', { name: '저장' })],
    ['Badge', () => render(<Badge>새</Badge>), () => screen.getByText('새')],
  ])('기본형 %s 은 포커스 링을 간격 1px + 링 2px 로 그린다 (WD-1648)', (_name, renderIt, find) => {
    renderIt();
    const cls = find().className;
    expect(cls).toContain('focus-visible:ring-2');
    expect(cls).toContain('focus-visible:ring-offset-1');
    expect(cls).toContain('focus-visible:ring-offset-background');
    expect(cls).not.toContain('focus-visible:ring-[3px]');
  });

  it('다른 variant 는 그대로 3px 링이다', () => {
    render(
      <>
        <Button variant="secondary">보조</Button>
        <Button variant="outline">윤곽</Button>
        <Badge variant="secondary">배지</Badge>
      </>,
    );
    for (const el of [
      screen.getByRole('button', { name: '보조' }),
      screen.getByRole('button', { name: '윤곽' }),
      screen.getByText('배지'),
    ]) {
      expect(el.className).toContain('focus-visible:ring-[3px]');
      expect(el.className).not.toContain('ring-offset-1');
    }
  });
});
