// @vitest-environment jsdom
// WD-1785: 노드가 제거될 때 activeElement 가 body 로 돌아가는 동작을 단언하는데 happy-dom 은 제거된 노드를 그대로 둘 수 있어 jsdom 으로 고정한다.
/**
 * useRemovedItemFocus 단위 테스트 (WD-1785)
 *
 * 훅을 타입 목록(GraphKeyboardList)에 단 채로 items 를 바꿔, 초점 항목이 사라질 때 초점이 어디로 가는지 확인한다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef, type RefObject } from 'react';
import { describe, expect, it } from 'vitest';

import GraphKeyboardList from '../pages/admin/components/GraphKeyboardList';

/** 목록 + 바깥 버튼(초점이 옮겨 갈 다른 자리이자 대체 자리) — rerender 해도 바깥 버튼은 다시 마운트되지 않는다. */
function Harness({
  ids,
  outsideRef,
  fallbackFocusRef,
}: {
  ids: string[];
  outsideRef?: RefObject<HTMLButtonElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <>
      <button ref={outsideRef} type="button">
        바깥
      </button>
      <GraphKeyboardList
        label="타입 목록"
        items={ids.map((id) => ({ id, label: id }))}
        onActivate={() => {}}
        fallbackFocusRef={fallbackFocusRef}
      />
    </>
  );
}

const item = (name: string) => screen.getByRole('button', { name });
const focus = (el: HTMLElement) => act(() => el.focus());
const group = () => screen.getByRole('group', { name: '타입 목록' });

describe('useRemovedItemFocus (GraphKeyboardList)', () => {
  it('초점 항목이 사라지면 같은 순번의 이웃으로', () => {
    const { rerender } = render(<Harness ids={['a', 'b', 'c']} />);
    focus(item('b'));
    rerender(<Harness ids={['a', 'c']} />);
    expect(document.activeElement).toBe(item('c'));
    // 오버레이는 열린 채다.
    expect(group().className).not.toBe('sr-only');
  });

  it('마지막 항목이 사라지면 새 마지막 항목', () => {
    const { rerender } = render(<Harness ids={['a', 'b', 'c']} />);
    focus(item('c'));
    rerender(<Harness ids={['a', 'b']} />);
    expect(document.activeElement).toBe(item('b'));
  });

  it('앞 항목이 사라지면 초점 그대로, 이어 초점 항목이 사라지면 갱신된 순번', () => {
    const { rerender } = render(<Harness ids={['a', 'b', 'c', 'd']} />);
    focus(item('c'));
    rerender(<Harness ids={['b', 'c', 'd']} />);
    expect(document.activeElement).toBe(item('c'));
    rerender(<Harness ids={['b', 'd']} />);
    expect(document.activeElement).toBe(item('d'));
  });

  it('옮겨 간 이웃이 또 사라지면 다시 이웃으로', () => {
    const { rerender } = render(<Harness ids={['a', 'b', 'c', 'd']} />);
    focus(item('b'));
    rerender(<Harness ids={['a', 'c', 'd']} />);
    expect(document.activeElement).toBe(item('c'));
    rerender(<Harness ids={['a', 'd']} />);
    expect(document.activeElement).toBe(item('d'));
  });

  it('남은 항목이 없으면 대체 자리', () => {
    const ref = createRef<HTMLButtonElement>();
    const { rerender } = render(<Harness ids={['a']} outsideRef={ref} fallbackFocusRef={ref} />);
    focus(item('a'));
    rerender(<Harness ids={[]} outsideRef={ref} fallbackFocusRef={ref} />);
    expect(document.activeElement).toBe(ref.current);
    expect(group().className).toBe('sr-only');
  });

  it('대체 자리가 없으면 옮기지 않는다', () => {
    const { rerender } = render(<Harness ids={['a']} />);
    focus(item('a'));
    rerender(<Harness ids={[]} />);
    expect(document.activeElement).toBe(document.body);
    expect(group().className).toBe('sr-only');
  });

  it('초점이 다른 자리면 옮기지 않는다', () => {
    const { rerender } = render(<Harness ids={['a', 'b', 'c']} />);
    focus(item('b'));
    focus(item('바깥'));
    rerender(<Harness ids={['a', 'c']} />);
    expect(document.activeElement).toBe(item('바깥'));
  });

  it('창이 초점을 잃은 동안 사라져도 이웃으로', () => {
    const { rerender } = render(<Harness ids={['a', 'b', 'c']} />);
    focus(item('b'));
    // 창 전환은 focusout 만 오고 activeElement 는 그 항목에 남는다.
    fireEvent.focusOut(item('b'));
    expect(document.activeElement).toBe(item('b'));
    rerender(<Harness ids={['a', 'c']} />);
    expect(document.activeElement).toBe(item('c'));
  });

  it('창이 초점을 잃은 동안 연달아 사라져도 다시 이웃으로', () => {
    const { rerender } = render(<Harness ids={['a', 'b', 'c', 'd']} />);
    focus(item('b'));
    fireEvent.focusOut(item('b'));
    // 비활성 창에서는 브라우저가 focus() 의 초점 이벤트를 보내지 않는다 — 앱에 닿기 전에 막아 흉내 낸다.
    const block = (e: Event) => e.stopImmediatePropagation();
    window.addEventListener('focusin', block, true);
    try {
      rerender(<Harness ids={['a', 'c', 'd']} />);
      expect(document.activeElement).toBe(item('c'));
      rerender(<Harness ids={['a', 'd']} />);
      expect(document.activeElement).toBe(item('d'));
    } finally {
      window.removeEventListener('focusin', block, true);
    }
  });

  it('초점이 body 면 옮기지 않는다', () => {
    const { rerender } = render(<Harness ids={['a', 'b', 'c']} />);
    focus(item('b'));
    act(() => item('b').blur());
    rerender(<Harness ids={['a', 'c']} />);
    expect(document.activeElement).toBe(document.body);
  });
});
