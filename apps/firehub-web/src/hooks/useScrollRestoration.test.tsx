// @vitest-environment happy-dom
/**
 * useScrollRestoration — 본문 스크롤 리셋·복원, 숨은 본문(AI 전체 화면) 다녀오기(WD-1786).
 * happy-dom 은 배치를 계산하지 않아 scrollTop 을 직접 정하고, 숨은 요소의 0 도 직접 만든다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useEffect, useRef } from 'react';
import { MemoryRouter, type NavigateFunction, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { resetScrollPositionsForTest, useScrollRestoration } from './useScrollRestoration';

let nav: NavigateFunction;

function Shell({ hidden }: { hidden: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    nav = navigate;
  }, [navigate]);
  useScrollRestoration(ref, hidden);
  return <div data-testid="scroller" ref={ref} hidden={hidden} />;
}

function setup() {
  const tree = (hidden: boolean) => (
    <StrictMode>
      <MemoryRouter initialEntries={['/a']}>
        <Shell hidden={hidden} />
      </MemoryRouter>
    </StrictMode>
  );
  const view = render(tree(false));
  const el = screen.getByTestId('scroller');
  return {
    el,
    /** 사용자가 스크롤한 것처럼 */
    scrollTo(top: number) {
      el.scrollTop = top;
      fireEvent.scroll(el);
    },
    /** 숨긴다 — 브라우저처럼 scrollTop 이 0 으로 읽히고 scroll 이벤트가 온다 */
    hide() {
      view.rerender(tree(true));
      el.scrollTop = 0;
      fireEvent.scroll(el);
    },
    show() {
      view.rerender(tree(false));
    },
  };
}

const go = (to: string | number) =>
  act(async () => {
    // 문자열(경로)·숫자(뒤로) 오버로드라 갈라 부른다 — 하나로 합치면 타입이 맞지 않는다
    await (typeof to === 'number' ? nav(to) : nav(to));
  });

describe('useScrollRestoration', () => {
  beforeEach(() => resetScrollPositionsForTest());

  it('새 화면(PUSH)은 맨 위, 뒤로 가기(POP)는 저장한 위치 (기존 동작)', async () => {
    const { el, scrollTo } = setup();
    scrollTo(300);
    await go('/b');
    expect(el.scrollTop).toBe(0);
    await go(-1);
    expect(el.scrollTop).toBe(300);
  });

  it('숨었다 다시 보이면 숨기 전 위치로 돌아온다 (WD-1786)', () => {
    const { el, scrollTo, hide, show } = setup();
    scrollTo(300);
    hide();
    show();
    expect(el.scrollTop).toBe(300);
  });

  it.each([
    ['PageUp 키', () => fireEvent.keyDown(document.body, { key: 'PageUp' })],
    ['스크롤바 누름', () => fireEvent.pointerDown(screen.getByTestId('scroller'))],
  ])('돌아온 본문이 짧아 숨기 전 위치에 닿지 못해도 %s 뒤에는 끌어당기지 않는다 (WD-1786)', async (_name, input) => {
    const { el, scrollTo, hide, show } = setup();
    scrollTo(300);
    hide();
    // 본문이 넓어져 최대 스크롤이 200 으로 줄었다 — 브라우저처럼 넘는 값을 200 으로 자른다
    let top = 0;
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = Math.min(v, 200)) });
    show();
    expect(el.scrollTop).toBe(200);
    input();
    el.scrollTop = 50;
    await new Promise((r) => setTimeout(r, 80));
    expect(el.scrollTop).toBe(50);
  });

  it('숨은 동안 새 화면으로 옮겼으면 다시 보일 때 맨 위다 (WD-1786)', async () => {
    const { el, scrollTo, hide, show } = setup();
    scrollTo(300);
    hide();
    el.scrollTop = 120;
    await go('/b');
    show();
    expect(el.scrollTop).toBe(0);
  });
});
