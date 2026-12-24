/**
 * useTabReselect — 누른 탭 반영과 탭 목록 밖에서 돌아온 초점 가드(WD-1850).
 * 실제 ui/tabs 로 만든 작은 화면으로 Radix 와의 맞물림까지 본다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { BrowserRouter, useSearchParams } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { pressTab, tapKey } from '@/test/tabPress';

import { useTabReselect } from './useTabReselect';

const tabOf = (params: URLSearchParams) => (params.get('tab') === 'b' ? 'b' : 'a');

/** 탭 b 의 초점 이벤트가 막혔는지 모은다 — 합성 이벤트라 핸들러 안에서만 읽을 수 있다 */
let preventedOnB: boolean[] = [];

/** 탭이 쿼리(?tab=)에서 오는 화면 — 탭 목록 밖에 초점을 둘 버튼 하나 */
function Screen() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { selectTab, onListKeyDown, tabReselectProps } = useTabReselect((tab) => setSearchParams({ tab }), tabOf);
  const b = tabReselectProps('b');
  return (
    <>
      <button type="button">밖</button>
      <Tabs value={tabOf(searchParams)} onValueChange={selectTab}>
        <TabsList onKeyDown={onListKeyDown}>
          <TabsTrigger value="a" {...tabReselectProps('a')}>a</TabsTrigger>
          <TabsTrigger
            {...b}
            value="b"
            onFocus={(e) => {
              b.onFocus(e);
              preventedOnB.push(e.defaultPrevented);
            }}
          >
            b
          </TabsTrigger>
        </TabsList>
      </Tabs>
    </>
  );
}

const open = (query: string) => {
  window.history.replaceState(null, '', '/screen' + query);
  render(
    <BrowserRouter>
      <Screen />
    </BrowserRouter>,
  );
};
const tab = (name: 'a' | 'b') => screen.getByRole('tab', { name });
const outside = () => screen.getByRole('button', { name: '밖' });

describe('useTabReselect', () => {
  beforeEach(() => {
    preventedOnB = [];
  });

  it('밖에서 돌아온 초점은 지금 탭을 바꾸지 않고 지금 탭으로 옮겨진다', () => {
    open('?tab=a');
    act(() => outside().focus());
    act(() => tab('b').focus());
    expect(window.location.search).toBe('?tab=a');
    expect(tab('a')).toHaveAttribute('aria-selected', 'true');
    expect(tab('a')).toHaveFocus();
  });

  it('토스트에 초점이 있을 때 탭을 누르면 초점이 누른 탭으로 가고, 다음 Tab 진입도 그 탭에 선다', () => {
    open('?tab=a');
    act(() => outside().focus());
    // 토스트는 초점을 잃는 순간 누르기 전 자리(a)로 되돌려, 누른 탭(b)은 초점을 받지 못한다
    act(() => {
      fireEvent.mouseDown(tab('b'), { button: 0 });
      tab('a').focus();
    });
    expect(window.location.search).toBe('?tab=b');
    expect(tab('b')).toHaveFocus();
    act(() => outside().focus());
    act(() => screen.getByRole('tablist').focus());
    expect(tab('b')).toHaveFocus();
  });

  it('떠나는 중에 돌아온 초점은 이동을 되돌리지 않는다', () => {
    open('?tab=b');
    act(() => outside().focus());
    act(() => {
      // 새 주소에는 ?tab= 이 없어 기본 탭(a)으로 읽힌다
      window.history.pushState(null, '', '/next-page');
      tab('a').focus();
    });
    expect(window.location.pathname).toBe('/next-page');
  });

  it('마우스로 누르면 그 탭이 열리고 Radix 가 그 초점을 받는다', () => {
    open('?tab=a');
    act(() => outside().focus());
    act(() => pressTab(tab('b')));
    expect(window.location.search).toBe('?tab=b');
    expect(tab('b')).toHaveAttribute('aria-selected', 'true');
    expect(preventedOnB).toEqual([false]);
  });

  it('화살표 키로 옆 탭을 고른다', async () => {
    open('?tab=a');
    act(() => tab('a').focus());
    // Radix 는 초점을 타이머에서 옮긴다
    await act(async () => {
      tapKey(tab('a'), 'ArrowRight');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(tab('b')).toHaveFocus();
    expect(tab('b')).toHaveAttribute('aria-selected', 'true');
    expect(window.location.search).toBe('?tab=b');
  });
});
