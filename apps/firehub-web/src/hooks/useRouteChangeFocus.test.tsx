// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { MemoryRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { ROUTE_FOCUS_DEADLINE_MS, useRouteChangeFocus } from './useRouteChangeFocus';

/** 시험 셸이 잡아 둔 navigate — 시험에서 화면 이동을 일으킨다 */
let nav: ReturnType<typeof useNavigate>;

function NavGrabber() {
  const navigate = useNavigate();
  useEffect(() => {
    nav = navigate;
  }, [navigate]);
  return null;
}

/** 늦게 h1 을 그리는 화면 — delay 뒤에 h1 을 낸다 */
function LateHeading() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 300);
    return () => clearTimeout(t);
  }, []);
  return show ? <h1>B</h1> : <p>로딩</p>;
}

/** h1 이 처음엔 「로딩」(key=1), 뒤에 다른 요소 「진짜」(key=2)로 교체되는 화면 */
function SwappedHeading() {
  const [real, setReal] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReal(true), 200);
    return () => clearTimeout(t);
  }, []);
  return real ? <h1 key={2}>진짜</h1> : <h1 key={1}>로딩</h1>;
}

/** AppLayout 의 main 과 같은 모양의 시험 셸 */
function Shell() {
  const mainRef = useRef<HTMLElement>(null);
  useRouteChangeFocus(mainRef);
  return (
    <>
      <NavGrabber />
      <main id="main-content" ref={mainRef}>
        <Routes>
          <Route path="/a" element={<><h1>A</h1><a href="/x">링크</a></>} />
          <Route path="/b" element={<h1>B</h1>} />
          <Route path="/late" element={<LateHeading />} />
          <Route path="/c" element={<p>제목 없음</p>} />
          <Route path="/d" element={<><input aria-label="자동" autoFocus /><h1>D</h1></>} />
          <Route path="/e" element={<><p>제목 없음</p><button>버튼</button></>} />
          <Route path="/f" element={<SwappedHeading />} />
          <Route path="/g" element={<><LateHeading /><button>버튼</button></>} />
          <Route path="/r" element={<Navigate to="/b" replace />} />
        </Routes>
      </main>
    </>
  );
}

function setup(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Shell />
    </MemoryRouter>,
  );
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const go = async (to: string) => {
  await act(async () => {
    nav(to);
  });
};

describe('useRouteChangeFocus (WD-1542)', () => {
  it('첫 진입에는 포커스를 옮기지 않는다', async () => {
    setup('/a');
    await act(async () => {
      await wait(60);
    });
    expect(document.activeElement).toBe(document.body);
  });

  it('경로가 바뀌면 새 화면 h1 으로 옮긴다', async () => {
    setup('/a');
    await go('/b');
    const h1 = await screen.findByRole('heading', { name: 'B' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    expect(h1).toHaveAttribute('tabindex', '-1');
    expect(h1).toHaveAttribute('data-route-focus');
  });

  it('h1 이 늦게 그려져도 기한 안이면 옮긴다', async () => {
    setup('/a');
    await go('/late');
    const h1 = await screen.findByRole('heading', { name: 'B' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });

  it('h1 이 없으면 기한 뒤 main 으로', async () => {
    setup('/a');
    await go('/c');
    await waitFor(
      () => expect(document.activeElement).toBe(document.getElementById('main-content')),
      { timeout: ROUTE_FOCUS_DEADLINE_MS + 1500 },
    );
  }, ROUTE_FOCUS_DEADLINE_MS + 4000);

  it('쿼리만 바뀌면 옮기지 않는다', async () => {
    setup('/a');
    await go('/a?tab=2');
    await act(async () => {
      await wait(60);
    });
    expect(document.activeElement).toBe(document.body);
  });

  it('새 화면이 자동 포커스를 주면 그대로 둔다', async () => {
    setup('/a');
    await go('/d');
    const input = screen.getByLabelText('자동');
    await act(async () => {
      await wait(100);
    });
    expect(document.activeElement).toBe(input);
  });

  it('다른 요소가 포커스를 가지면 멈춘다', async () => {
    setup('/a');
    // h1 이 300ms 뒤에야 그려지는 화면 — 그 전에 다른 요소가 포커스를 가지면 루프가 멈춰 h1 을 빼앗지 않아야 한다
    await go('/g');
    const button = screen.getByRole('button', { name: '버튼' });
    act(() => button.focus());
    await act(async () => {
      await wait(ROUTE_FOCUS_DEADLINE_MS + 300);
    });
    expect(document.activeElement).toBe(button);
  }, ROUTE_FOCUS_DEADLINE_MS + 4000);

  it('첫 진입 리다이렉트(Navigate replace)는 옮기지 않는다', async () => {
    setup('/r');
    await screen.findByRole('heading', { name: 'B' });
    await act(async () => {
      await wait(ROUTE_FOCUS_DEADLINE_MS + 300);
    });
    expect(document.activeElement).toBe(document.body);
  }, ROUTE_FOCUS_DEADLINE_MS + 4000);

  it('입력 없이 이어진 replace 이동(리다이렉트 사슬)은 옮기지 않는다', async () => {
    setup('/a');
    // 사용자 입력 없이 쿼리 정리 → 다른 경로로 되돌림(둘 다 replace) — 첫 진입의 일부다
    await act(async () => {
      nav('/a?tab=2', { replace: true });
    });
    await act(async () => {
      nav('/b', { replace: true });
    });
    await act(async () => {
      await wait(ROUTE_FOCUS_DEADLINE_MS + 300);
    });
    expect(document.activeElement).toBe(document.body);
  });

  it('새로고침 뒤(key 가 되살아난 첫 위치)에도 입력 없는 리다이렉트는 옮기지 않는다', async () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/r', key: 'restored' }]}>
        <Shell />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'B' });
    await act(async () => {
      await wait(ROUTE_FOCUS_DEADLINE_MS + 300);
    });
    expect(document.activeElement).toBe(document.body);
  });

  it('첫 진입 뒤 사용자 입력이 있었으면 첫 replace 이동도 옮긴다', async () => {
    setup('/a');
    // 주소로 바로 연 새로 만들기 화면에서 저장 → replace 로 상세(QueryEditorPage 등)와 같은 경우
    fireEvent.keyDown(document.body, { key: 'Enter' });
    await act(async () => {
      nav('/b', { replace: true });
    });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'B' })));
  });

  it('옮긴 뒤 본문을 누르면 다시 끌어오지 않는다', async () => {
    setup('/a');
    await go('/b');
    const h1 = await screen.findByRole('heading', { name: 'B' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    // 본문 빈 곳을 누르면 AppLayout 이 tabindex 를 떼 포커스가 body 로 떨어진다 — 흉내 낸다
    fireEvent.pointerDown(document.getElementById('main-content')!);
    act(() => h1.blur());
    await act(async () => {
      await wait(150);
    });
    expect(document.activeElement).toBe(document.body);
  });

  it('옮긴 뒤 본문 밖(사이드바 등)을 눌러도 다시 끌어오지 않는다', async () => {
    setup('/a');
    await go('/late');
    // h1 이 그려지기 전에 본문 밖을 누른다 — 루프가 끝나 늦게 그려진 h1 으로 옮기지 않아야 한다
    fireEvent.pointerDown(document.body);
    await act(async () => {
      await wait(500);
    });
    expect(document.activeElement).toBe(document.body);
  });

  it('제목에서 포커스가 떠나면 임시로 붙인 속성을 뗀다', async () => {
    setup('/a');
    await go('/b');
    const h1 = await screen.findByRole('heading', { name: 'B' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    fireEvent.keyDown(document.body, { key: 'Tab' });
    act(() => h1.blur());
    expect(h1).not.toHaveAttribute('tabindex');
    expect(h1).not.toHaveAttribute('data-route-focus');
  });

  it('옮긴 h1 이 사라지면 새 h1 으로', async () => {
    setup('/a');
    await go('/f');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: '로딩' })));
    const real = await screen.findByRole('heading', { name: '진짜' });
    await waitFor(() => expect(document.activeElement).toBe(real));
  });

  it('main 에 포커스가 있어도 잃은 것으로 보고 옮긴다', async () => {
    setup('/a');
    const main = document.getElementById('main-content')!;
    main.setAttribute('tabindex', '-1');
    act(() => main.focus());
    expect(document.activeElement).toBe(main);
    await go('/b');
    const h1 = await screen.findByRole('heading', { name: 'B' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });

  it('숨은 본문에서 옮긴 화면은 초점을 주지 않고, 다시 보여도 뒤늦게 옮기지 않는다 (WD-1786)', async () => {
    setup('/a');
    const main = document.getElementById('main-content')!;
    main.hidden = true;
    await go('/b');
    await act(async () => {
      await wait(60);
    });
    expect(document.activeElement).toBe(document.body);
    main.hidden = false;
    await act(async () => {
      await wait(100);
    });
    expect(document.activeElement).toBe(document.body);
    // 다음 이동부터는 다시 옮긴다
    await go('/a');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'A' })));
  });

  it('경로가 다시 바뀌면 앞 루프 취소', async () => {
    setup('/a');
    await go('/c');
    await go('/b');
    const h1 = await screen.findByRole('heading', { name: 'B' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    await act(async () => {
      await wait(ROUTE_FOCUS_DEADLINE_MS + 300);
    });
    expect(document.activeElement).toBe(h1);
  }, ROUTE_FOCUS_DEADLINE_MS + 4000);

  it('이동을 일으킨 키를 누르고 있어 반복이 와도 새 화면 h1 으로 옮긴다 (WD-2018)', async () => {
    setup('/a');
    fireEvent.keyDown(document.body, { key: 'Enter' });
    await go('/late');
    fireEvent.keyDown(document.body, { key: 'Enter', repeat: true });
    const h1 = await screen.findByRole('heading', { name: 'B' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    // 옮긴 뒤 반복이 이어져도 그대로 둔다
    fireEvent.keyDown(h1, { key: 'Enter', repeat: true });
    await act(async () => { await wait(100); });
    expect(document.activeElement).toBe(h1);
  });

  it('이동 뒤 새로 누른 키는 이어지는 반복이 있어도 존중해 옮기지 않는다 (WD-2018)', async () => {
    setup('/a');
    await go('/late');
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    fireEvent.keyDown(document.body, { key: 'ArrowDown', repeat: true });
    await act(async () => { await wait(500); });
    expect(document.activeElement).toBe(document.body);
  });

  it('첫 진입에서 키 반복만 오면 입력이 없던 것으로 보고 리다이렉트에 옮기지 않는다 (WD-2018)', async () => {
    setup('/a');
    fireEvent.keyDown(document.body, { key: 'Enter', repeat: true });
    await act(async () => { nav('/b', { replace: true }); });
    await act(async () => { await wait(100); });
    expect(document.activeElement).toBe(document.body);
  });
});
