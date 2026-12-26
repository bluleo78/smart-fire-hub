// @vitest-environment happy-dom
/**
 * useListPosition — 목록 표 상자의 스크롤 저장·복원과 기록 칸별 키(WD-2060).
 * happy-dom 은 배치를 계산하지 않아 scrollTop 을 직접 정한다.
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { type ReactNode, StrictMode, useRef } from 'react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { readListPosition, saveListPosition } from '@/lib/list-position';

import { useListPositionKey, useListScrollRestoration } from './useListPosition';

function Box({ positionKey, ready }: { positionKey: string; ready: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useListScrollRestoration(ref, positionKey, ready);
  return <div data-testid="box" ref={ref} />;
}

const box = () => screen.getByTestId('box');

/** 사용자가 표를 스크롤한 것처럼 위치를 옮기고 scroll 을 알린다 */
function scrollBox(top: number) {
  box().scrollTop = top;
  fireEvent.scroll(box());
}

describe('useListScrollRestoration (WD-2060)', () => {
  it.each([
    ['일반', false],
    ['StrictMode', true],
  ])('스크롤한 위치를 저장하고 같은 키로 돌아오면 되살린다 — %s (WD-2060)', (_name, strict) => {
    const tree = <Box positionKey="a" ready />;
    const wrapped = strict ? <StrictMode>{tree}</StrictMode> : tree;
    const first = render(wrapped);
    scrollBox(300);
    first.unmount();

    render(wrapped);
    expect(box().scrollTop).toBe(300);
  });

  it('다른 키로 뜨면 맨 위다 (WD-2060)', () => {
    saveListPosition('a', { scrollTop: 300 });
    render(<Box positionKey="b" ready />);
    expect(box().scrollTop).toBe(0);
  });

  it('행이 늦게 그려지면 그때 되살린다 (WD-2060)', () => {
    saveListPosition('a', { scrollTop: 300 });
    const view = render(<Box positionKey="a" ready={false} />);
    expect(box().scrollTop).toBe(0);

    view.rerender(<Box positionKey="a" ready />);
    expect(box().scrollTop).toBe(300);
  });

  it('행이 뜨기 전에 떠나면 앞의 위치가 남는다 (WD-2060)', () => {
    saveListPosition('a', { scrollTop: 300 });
    render(<Box positionKey="a" ready={false} />).unmount();
    expect(readListPosition('a')?.scrollTop).toBe(300);
  });

  it('본문이 숨은 동안의 스크롤은 저장하지 않는다 (WD-2060)', () => {
    saveListPosition('a', { scrollTop: 300 });
    const view = render(
      <main hidden>
        <Box positionKey="a" ready />
      </main>,
    );
    // 브라우저처럼 숨은 요소의 scrollTop 은 0
    scrollBox(0);
    view.unmount();
    expect(readListPosition('a')?.scrollTop).toBe(300);
  });

  it('행이 다시 그려져도(재조회) 사용자가 옮긴 위치를 건드리지 않는다 (WD-2060)', () => {
    saveListPosition('a', { scrollTop: 300 });
    const view = render(<Box positionKey="a" ready />);
    expect(box().scrollTop).toBe(300);
    scrollBox(50);

    view.rerender(<Box positionKey="a" ready />);
    expect(box().scrollTop).toBe(50);
  });

  it('「더 보기」로 행을 기다리는 동안 옮긴 위치를 되돌리지 않고 저장한다 (WD-2060)', () => {
    saveListPosition('a', { scrollTop: 300 });
    const view = render(<Box positionKey="a" ready />);
    view.rerender(<Box positionKey="a" ready={false} />);
    scrollBox(500);

    view.rerender(<Box positionKey="a" ready />);
    expect(box().scrollTop).toBe(500);
    expect(readListPosition('a')?.scrollTop).toBe(500);
  });

  it('다시 마운트되지 않고 키가 바뀌면 떠난 칸의 위치를 줄어든 값으로 덮지 않는다 (WD-2060)', () => {
    saveListPosition('old', { scrollTop: 100 });
    const view = render(<Box positionKey="now" ready />);
    scrollBox(900);
    // 행이 적은 칸으로 가며 브라우저가 위치를 줄인 경우 — scroll 은 바뀐 뒤에 온다
    box().scrollTop = 200;
    view.rerender(<Box positionKey="old" ready />);

    expect(box().scrollTop).toBe(100);
    expect(readListPosition('now')?.scrollTop).toBe(900);
  });
});

describe('useListPositionKey (WD-2060)', () => {
  it('뒤로 돌아온 기록 칸은 같은 키이고 새로 들어온 칸은 다른 키다 (WD-2060)', () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={['/a']}>{children}</MemoryRouter>
    );
    const { result } = renderHook(() => ({ key: useListPositionKey('reports'), navigate: useNavigate() }), {
      wrapper,
    });
    const first = result.current.key;
    expect(first.endsWith(':reports')).toBe(true);

    act(() => {
      void result.current.navigate('/b');
    });
    act(() => {
      void result.current.navigate(-1);
    });
    expect(result.current.key).toBe(first);

    act(() => {
      void result.current.navigate('/a');
    });
    expect(result.current.key).not.toBe(first);
  });
});
