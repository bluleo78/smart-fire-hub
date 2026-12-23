import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import GraphKeyboardList from './GraphKeyboardList';

// (WD-1796) 항목을 누르면 상세 패널이 열리지만 스크린리더는 알 수 없었다 — 펼침 상태를 속성으로 드러내는지 지킨다.
const items = [
  { id: 'a', label: 'A' },
  { id: 'b', label: 'B' },
];

/** 렌더 후 A·B 버튼을 돌려준다. */
function renderList(props: { expandedId?: string | null; controlsId?: string; onActivate?: (id: string) => void } = {}) {
  render(<GraphKeyboardList label="목록" items={items} onActivate={vi.fn()} {...props} />);
  return { a: screen.getByRole('button', { name: 'A' }), b: screen.getByRole('button', { name: 'B' }) };
}

describe('GraphKeyboardList 펼침 상태', () => {
  it('expandedId 를 주지 않으면 aria-expanded·aria-controls 가 붙지 않는다', () => {
    const { a, b } = renderList();
    for (const button of [a, b]) {
      expect(button).not.toHaveAttribute('aria-expanded');
      expect(button).not.toHaveAttribute('aria-controls');
    }
  });

  it('expandedId 가 null 이면 모든 항목이 접힘이고 aria-controls 가 없다', () => {
    const { a, b } = renderList({ expandedId: null, controlsId: 'p' });
    for (const button of [a, b]) {
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(button).not.toHaveAttribute('aria-controls');
    }
  });

  it('열린 항목만 펼침이고 패널을 가리킨다', () => {
    const { a, b } = renderList({ expandedId: 'a', controlsId: 'p' });
    expect(a).toHaveAttribute('aria-expanded', 'true');
    expect(a).toHaveAttribute('aria-controls', 'p');
    expect(b).toHaveAttribute('aria-expanded', 'false');
    expect(b).not.toHaveAttribute('aria-controls');
  });

  it('열린 항목을 다시 눌러도 펼침이 유지되고 onActivate 가 다시 불린다', async () => {
    const onActivate = vi.fn();
    const { a } = renderList({ expandedId: 'a', onActivate });
    await userEvent.click(a);
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledWith('a');
    expect(a).toHaveAttribute('aria-expanded', 'true');
  });
});
