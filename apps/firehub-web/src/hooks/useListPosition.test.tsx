// @vitest-environment happy-dom
/**
 * useListPosition — 목록 표 상자의 스크롤 저장·복원과 기록 칸별 키(WD-2060).
 * happy-dom 은 배치를 계산하지 않아 scrollTop 을 직접 정한다.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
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

describe('useListScrollRestoration 리뷰 후속 (WD-2060)', () => {
  /** 본문(main)과 그 안의 탭 패널이 숨을 수 있는 화면 */
  const inMain = (hidden: boolean, panelHidden = false, positionKey = 'a') => (
    <main hidden={hidden}>
      <div hidden={panelHidden}>
        <Box positionKey={positionKey} ready />
      </div>
    </main>
  );

  it('본문이 숨은 채 돌아오면 다시 보일 때 되살린다 (WD-2060)', async () => {
    saveListPosition('a', { scrollTop: 300 });
    const view = render(inMain(true));
    // 숨은 요소에는 쓰기가 먹지 않는다 — 옮기려 하지 않아야 한다
    expect(box().scrollTop).toBe(0);

    view.rerender(inMain(false));
    await waitFor(() => expect(box().scrollTop).toBe(300));
    expect(readListPosition('a')?.scrollTop).toBe(300);
  });

  it('안쪽만 먼저 보이면 바깥까지 보일 때를 기다린다 (WD-2060)', async () => {
    saveListPosition('a', { scrollTop: 300 });
    const view = render(inMain(true, true));
    view.rerender(inMain(true, false));
    await act(async () => {});
    expect(box().scrollTop).toBe(0);

    view.rerender(inMain(false, false));
    await waitFor(() => expect(box().scrollTop).toBe(300));
  });

  it('숨은 동안 다른 칸으로 떠나면 앞 칸의 자리를 되살리지 않는다 (WD-2060)', async () => {
    saveListPosition('a', { scrollTop: 300 });
    const view = render(inMain(true));
    // 저장한 자리가 없는 칸으로 떠난다 — 앞 칸의 기다림이 남아 있으면 300 으로 옮겨 그 칸에 저장한다
    view.rerender(inMain(true, false, 'b'));
    view.rerender(inMain(false, false, 'b'));
    await waitFor(() => expect(readListPosition('b')?.scrollTop).toBe(0));
    expect(box().scrollTop).toBe(0);
    expect(readListPosition('a')?.scrollTop).toBe(300);
  });

  it('「더 보기」를 기다리는 동안 스크롤하고 떠나도 그 위치가 남는다 (WD-2060)', () => {
    const view = render(<Box positionKey="a" ready />);
    scrollBox(300);
    view.rerender(<Box positionKey="a" ready={false} />);
    scrollBox(500);
    view.unmount();
    expect(readListPosition('a')?.scrollTop).toBe(500);
  });

  it('옆 칸에 갔다가 행이 뜨기 전에 돌아와도 앞 칸의 자리를 되살린다 (WD-2060)', () => {
    const view = render(<Box positionKey="a" ready />);
    scrollBox(300);
    view.rerender(<Box positionKey="b" ready={false} />);
    scrollBox(50);
    view.rerender(<Box positionKey="a" ready />);
    expect(box().scrollTop).toBe(300);
  });

  it('표가 빠졌다 새로 그려지면 자리를 되살리고 새 표의 스크롤을 저장한다 (WD-2060)', () => {
    function Table({ shown }: { shown: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useListScrollRestoration(ref, 'a', shown);
      return shown ? <div data-testid="box" ref={ref} /> : null;
    }
    const view = render(<Table shown />);
    scrollBox(300);
    view.rerender(<Table shown={false} />);
    view.rerender(<Table shown />);
    expect(box().scrollTop).toBe(300);
    scrollBox(500);
    expect(readListPosition('a')?.scrollTop).toBe(500);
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
