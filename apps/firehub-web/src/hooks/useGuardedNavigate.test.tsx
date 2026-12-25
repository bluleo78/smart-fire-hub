/**
 * useGuardedNavigate 단위 테스트 (WD-1776)
 *
 * AI 도구 호출처럼 `<a>` 클릭·뒤로 가기를 거치지 않는 프로그램 이동도 미저장 가드의 확인 창을 거치는지 본다.
 * 실제 레지스트리를 쓰므로 레지스트리를 모킹하는 useUnsavedChangesGuard.test.tsx 와 파일을 나눴다.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { installPopstateGuardInterceptor } from '../lib/unsaved-changes-guard-registry';
import { useGuardedNavigate } from './useGuardedNavigate';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';

type Options = Parameters<typeof useUnsavedChangesGuard>[1];

/** 버튼이 부를 이동 대상 */
const TARGETS = {
  other: ['/other?a=1', { from: 'ai' }],
  second: ['/second', undefined],
  search: ['/form?x=1', undefined],
  hash: ['/form#h', undefined],
  same: ['/form', undefined],
  prefill: ['/form', { from: 'ai' }],
} as const;

// 버튼이 부른 이동이 돌려준 값(true: 바로 이동, false: 확인 창) (WD-1786)
let results: boolean[] = [];

// 렌더마다 useGuardedNavigate 가 돌려준 함수를 모아 참조가 안정적인지 본다.
let seenNavigators: unknown[] = [];

/** 가드 밖(레이아웃)에 있는 호출부 — AI 패널처럼 페이지와 따로 산다. */
function Caller() {
  const guardedNavigate = useGuardedNavigate();
  seenNavigators.push(guardedNavigate);
  const location = useLocation();
  return (
    <>
      {Object.entries(TARGETS).map(([name, [to, state]]) => (
        <button key={name} type="button" onClick={() => results.push(guardedNavigate(to, state))}>
          {name}
        </button>
      ))}
      <div data-testid="location">{location.pathname + location.search + location.hash}</div>
      <div data-testid="state">{JSON.stringify(location.state)}</div>
    </>
  );
}

function GuardPage({
  dirty,
  options,
  onStay,
  onLeave,
}: {
  dirty: boolean;
  options?: Options;
  onStay?: () => void;
  onLeave?: () => void;
}) {
  const { dialog } = useUnsavedChangesGuard(dirty, { ...options, onStay, onLeave });
  return (
    <>
      <span>폼 화면</span>
      {dialog}
    </>
  );
}

function renderGuard(props: Parameters<typeof GuardPage>[0]) {
  return render(
    <MemoryRouter initialEntries={['/form']}>
      <Caller />
      <Routes>
        <Route path="/form" element={<GuardPage {...props} />} />
        <Route path="*" element={<span>목적지 화면</span>} />
      </Routes>
    </MemoryRouter>,
  );
}

const dialogs = () => screen.queryAllByRole('alertdialog');
const currentLocation = () => screen.getByTestId('location').textContent;
const currentState = () => screen.getByTestId('state').textContent;
// 확인 창이 열리면 뒤 화면이 aria-hidden 이라 role 대신 텍스트로 버튼을 찾는다.
const go = (name: keyof typeof TARGETS) => fireEvent.click(screen.getByText(name));

describe('useGuardedNavigate (WD-1776)', () => {
  let savedUrl = '';
  // 뒤로 가기(popstate) 가로채기는 앱에서 main.tsx 가 한 번 설치한다
  beforeAll(() => installPopstateGuardInterceptor());
  // MemoryRouter 는 window.location 을 바꾸지 않으므로, 가드의 상대 URL 해석 기준을 폼 경로로 맞춘다.
  beforeEach(() => {
    savedUrl = window.location.href;
    seenNavigators = [];
    results = [];
    window.history.replaceState(null, '', '/form');
  });
  afterEach(() => {
    window.history.replaceState(null, '', savedUrl);
  });

  it('dirty 면 확인 창이 뜨고 이동하지 않는다', () => {
    renderGuard({ dirty: true });
    go('other');
    expect(dialogs()).toHaveLength(1);
    expect(currentLocation()).toBe('/form');
  });

  it('취소하면 화면이 남고 onStay 1회', () => {
    const onStay = vi.fn();
    const onLeave = vi.fn();
    renderGuard({ dirty: true, onStay, onLeave });
    go('other');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(dialogs()).toHaveLength(0);
    expect(currentLocation()).toBe('/form');
    expect(screen.getByText('폼 화면')).toBeInTheDocument();
    expect(onStay).toHaveBeenCalledTimes(1);
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('이탈하면 목적지와 state 가 전달되고 onLeave 1회', async () => {
    const onStay = vi.fn();
    const onLeave = vi.fn();
    renderGuard({ dirty: true, onStay, onLeave });
    go('other');
    fireEvent.click(screen.getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(currentLocation()).toBe('/other?a=1'));
    expect(currentState()).toBe('{"from":"ai"}');
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onStay).not.toHaveBeenCalled();
  });

  it('dirty 가 아니면 바로 이동한다(state 포함)', () => {
    renderGuard({ dirty: false });
    go('other');
    expect(dialogs()).toHaveLength(0);
    expect(currentLocation()).toBe('/other?a=1');
    expect(currentState()).toBe('{"from":"ai"}');
  });

  it('창이 열린 중 두 번째 요청은 첫 목적지를 유지한다', async () => {
    renderGuard({ dirty: true });
    go('other');
    act(() => go('second'));
    expect(dialogs()).toHaveLength(1);
    expect(currentLocation()).toBe('/form');
    fireEvent.click(screen.getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(currentLocation()).toBe('/other?a=1'));
    expect(currentState()).toBe('{"from":"ai"}');
  });

  it('뒤로 가기로 열린 창이 있는 중의 요청은 뒤로 가기 대상을 유지한다', async () => {
    // MemoryRouter 는 브라우저 기록을 쓰지 않으므로 「이탈」의 대상은 history.back 호출로 본다
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    renderGuard({ dirty: true });
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(dialogs()).toHaveLength(1);
    act(() => go('other'));
    expect(dialogs()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    expect(currentLocation()).toBe('/form');
    back.mockRestore();
  });

  it.each([
    ['search', '/form?x=1'],
    ['hash', '/form#h'],
    ['same', '/form'],
  ] as const)('옵션 없는 페이지의 %s 이동은 묻지 않는다', (name, expected) => {
    renderGuard({ dirty: true });
    go(name);
    expect(dialogs()).toHaveLength(0);
    expect(currentLocation()).toBe(expected);
  });

  // 같은 경로라도 state 를 넘기면 화면이 그 값으로 폼을 다시 채운다(스마트 작업 새 화면의 prefill) — 입력이 덮이므로 묻는다
  it('같은 경로에 state 를 넘기는 이동은 묻는다', () => {
    renderGuard({ dirty: true });
    go('prefill');
    expect(dialogs()).toHaveLength(1);
    expect(currentState()).toBe('null');
  });

  // 다시 들어올 때마다 새로 시작하는 화면(스마트 작업 새 화면) — 해시만 다른 이동도 라우터 이동이라 입력을 잃는다
  it.each(['same', 'search', 'hash'] as const)('interceptSamePath 를 켠 페이지의 %s 이동은 묻는다 (WD-1942)', (name) => {
    renderGuard({ dirty: true, options: { interceptSamePath: true } });
    go(name);
    expect(dialogs()).toHaveLength(1);
    expect(currentLocation()).toBe('/form');
  });

  it('옵션을 켠 페이지의 search 변경은 묻는다', () => {
    renderGuard({ dirty: true, options: { interceptSamePathSearch: true } });
    go('search');
    expect(dialogs()).toHaveLength(1);
    expect(currentLocation()).toBe('/form');
  });

  it('옵션이 함수면 그 함수가 이탈이라고 한 search 변경만 묻는다 (WD-1802)', () => {
    renderGuard({ dirty: true, options: { interceptSamePathSearch: (url) => url.searchParams.get('x') !== '1' } });
    go('search');
    expect(dialogs()).toHaveLength(0);
    expect(currentLocation()).toBe('/form?x=1');
    go('same');
    expect(dialogs()).toHaveLength(1);
  });

  // 호출부(AI 도구 카드)는 이 값으로 「지금 이동했는가」를 판단한다 (WD-1786)
  it('막을 가드가 없으면 true, 있으면 false 를 돌려준다', () => {
    renderGuard({ dirty: true });
    go('other');
    expect(results).toEqual([false]);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    go('same');
    expect(results).toEqual([false, true]);
  });

  it('pathname 이 바뀌어도 같은 함수를 돌려준다', () => {
    renderGuard({ dirty: false });
    go('other');
    expect(currentLocation()).toBe('/other?a=1');
    expect(seenNavigators.length).toBeGreaterThan(1);
    expect(new Set(seenNavigators).size).toBe(1);
  });
});
