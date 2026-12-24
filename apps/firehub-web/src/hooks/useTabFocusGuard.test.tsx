/**
 * useTabFocusGuard — 상태로 탭을 정하는 화면의 초점 가드(WD-1902).
 * 실제 ui/tabs 로 만든 작은 화면으로 Radix 와의 맞물림까지 본다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { pressTab, pressTabThenReturnFocus, tapKey } from '@/test/tabPress';

import { useTabFocusGuard } from './useTabFocusGuard';

/** onValueChange 가 불린 값을 모은다 — 가드가 막으면 비어 있어야 한다 */
let changes: string[] = [];

/** 탭이 상태에서 오는 화면 — 탭 목록 밖에 초점을 둘 버튼 하나. leaving 이면 지금 탭이 없다(떠나는 중). initial 은 처음 탭 */
function Screen({ leaving = false, initial = 'a' }: { leaving?: boolean; initial?: string }) {
  const [value, setValue] = useState(initial);
  const guardTab = useTabFocusGuard(() => (leaving ? null : value));
  return (
    <>
      <button type="button">밖</button>
      <Tabs
        value={value}
        onValueChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      >
        <TabsList>
          <TabsTrigger value="a" {...guardTab('a')}>a</TabsTrigger>
          <TabsTrigger value="b" {...guardTab('b')}>b</TabsTrigger>
        </TabsList>
      </Tabs>
    </>
  );
}

const tab = (name: 'a' | 'b') => screen.getByRole('tab', { name });
const outside = () => screen.getByRole('button', { name: '밖' });

describe('useTabFocusGuard', () => {
  beforeEach(() => {
    changes = [];
  });

  it('밖에서 돌아온 초점은 탭을 바꾸지 않고 지금 탭으로 옮겨진다', () => {
    render(<Screen />);
    act(() => outside().focus());
    act(() => tab('b').focus());
    expect(tab('a')).toHaveAttribute('aria-selected', 'true');
    expect(tab('a')).toHaveFocus();
    expect(changes).toEqual([]);
  });

  it('토스트에 초점이 있을 때 누른 탭이 유지된다', () => {
    render(<Screen />);
    pressTabThenReturnFocus(outside(), tab('b'), tab('a'));
    expect(tab('b')).toHaveAttribute('aria-selected', 'true');
    expect(tab('b')).toHaveFocus();
    expect(changes).toEqual(['b']);
  });

  it('밖에서 마우스로 누른 탭이 열린다', () => {
    render(<Screen />);
    act(() => outside().focus());
    // 브라우저처럼 누름과 초점 사이에 화면이 그려져야 한다 — act 하나로 묶으면 초점이 올 때 옛 탭이 읽힌다
    act(() => {
      fireEvent.mouseDown(tab('b'), { button: 0 });
    });
    act(() => pressTab(tab('b')));
    expect(tab('b')).toHaveAttribute('aria-selected', 'true');
    expect(tab('b')).toHaveFocus();
    expect(changes).toEqual(['b']);
  });

  it('화살표 키로 옆 탭을 고른다', async () => {
    render(<Screen />);
    act(() => tab('a').focus());
    // Radix 는 초점을 타이머에서 옮긴다
    await act(async () => {
      tapKey(tab('a'), 'ArrowRight');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(tab('b')).toHaveFocus();
    expect(tab('b')).toHaveAttribute('aria-selected', 'true');
    expect(changes).toEqual(['b']);
  });

  it('currentTab 이 null 이면 초점을 막기만 한다', () => {
    render(<Screen leaving />);
    act(() => outside().focus());
    act(() => tab('b').focus());
    expect(changes).toEqual([]);
    expect(tab('b')).toHaveFocus();
  });

  it('지금 탭이 목록에 없으면 초점이 온 탭을 고른다', () => {
    render(<Screen initial="없는 탭" />);
    act(() => outside().focus());
    act(() => tab('b').focus());
    expect(tab('b')).toHaveAttribute('aria-selected', 'true');
    expect(tab('b')).toHaveFocus();
    expect(changes).toEqual(['b']);
  });
});
