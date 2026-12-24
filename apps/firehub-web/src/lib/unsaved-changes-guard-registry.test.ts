/**
 * unsaved-changes-guard-registry 단위 테스트 (WD-673)
 *
 * 「이탈」 확정 뒤 history.back() 이 아무 일도 하지 않으면 우회 표시(bypassNextPopstateGuard)가 남아, 나중의 진짜 뒤로 가기가
 * 확인 없이 통과됐다. 돌려받은 취소 함수가 자기 표시만, 아직 쓰이지 않았을 때만 거두는지 실제 모듈로 확인한다.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  bypassNextPopstateGuard,
  hasActiveLeaveGuard,
  installPopstateGuardInterceptor,
  isLeaveActionConfirmed,
  LEAVE_ACTION_SETTLE_MS,
  markAllGuardsLeaving,
  pickInterceptingGuard,
  registerActiveGuard,
  registerLeaveBlocker,
  resetGuardRegistryForTest,
  runConfirmedLeaveAction,
  runGuardedAction,
  subscribeLeaveConfirmed,
} from './unsaved-changes-guard-registry';

describe('bypassNextPopstateGuard 취소 함수 (WD-673)', () => {
  const onIntercepted = vi.fn();
  let unregister: () => void = () => {};
  let savedUrl = '';

  beforeAll(() => installPopstateGuardInterceptor());
  beforeEach(() => {
    savedUrl = window.location.href;
    onIntercepted.mockClear();
    // 늘 dirty 인 가드 — 우회 표시가 없으면 popstate 를 가로챈다
    unregister = registerActiveGuard({
      isDirty: () => true,
      restorePath: () => '/form',
      onIntercepted,
    });
  });
  afterEach(() => {
    unregister();
    window.history.replaceState(null, '', savedUrl);
  });

  /** 브라우저 뒤로 가기에 해당하는 popstate 를 한 번 보낸다. */
  function pop() {
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  it('쓰이기 전에 취소하면 다음 popstate 를 다시 가로챈다', () => {
    const cancel = bypassNextPopstateGuard();
    cancel();
    pop();
    expect(onIntercepted).toHaveBeenCalledTimes(1);
  });

  it('옛 취소 함수는 그 뒤에 건 새 우회 표시를 지우지 않는다', () => {
    const staleCancel = bypassNextPopstateGuard();
    bypassNextPopstateGuard();
    staleCancel();
    pop();
    expect(onIntercepted).not.toHaveBeenCalled();
  });

  it('이미 쓰인 뒤의 취소는 아무것도 바꾸지 않는다(다음 popstate 는 가로챈다)', () => {
    const cancel = bypassNextPopstateGuard();
    pop();
    expect(onIntercepted).not.toHaveBeenCalled();
    cancel();
    pop();
    expect(onIntercepted).toHaveBeenCalledTimes(1);
  });
});

describe('hasActiveLeaveGuard — 페이지 dirty 가드 (WD-1122)', () => {
  it('등록이 없으면 false, dirty 여부를 따르고, 해제 뒤 false', () => {
    expect(hasActiveLeaveGuard()).toBe(false);
    let dirty = false;
    const unregister = registerActiveGuard({ isDirty: () => dirty, restorePath: () => '/', onIntercepted: vi.fn() });
    expect(hasActiveLeaveGuard()).toBe(false);
    dirty = true;
    expect(hasActiveLeaveGuard()).toBe(true);
    unregister();
    expect(hasActiveLeaveGuard()).toBe(false);
  });
});

describe('registerLeaveBlocker · hasActiveLeaveGuard (WD-1122)', () => {
  it('차단 조건이 여럿이어도 하나라도 참이면 true, 해제하면 빠진다', () => {
    expect(hasActiveLeaveGuard()).toBe(false);
    let a = false;
    let b = false;
    const offA = registerLeaveBlocker(() => a);
    const offB = registerLeaveBlocker(() => b);
    expect(hasActiveLeaveGuard()).toBe(false);
    b = true;
    expect(hasActiveLeaveGuard()).toBe(true);
    b = false;
    a = true;
    expect(hasActiveLeaveGuard()).toBe(true);
    offA();
    expect(hasActiveLeaveGuard()).toBe(false);
    b = true;
    expect(hasActiveLeaveGuard()).toBe(true);
    offB();
    expect(hasActiveLeaveGuard()).toBe(false);
  });

  it('페이지 dirty 가드도 포함하고, 차단 조건이 페이지 가드를 덮어쓰지 않는다', () => {
    const offGuard = registerActiveGuard({ isDirty: () => true, restorePath: () => '/', onIntercepted: () => {} });
    const offBlocker = registerLeaveBlocker(() => false);
    expect(hasActiveLeaveGuard()).toBe(true);
    offBlocker();
    offGuard();
    expect(hasActiveLeaveGuard()).toBe(false);
  });
});

describe('활성 가드 여럿 (WD-1142)', () => {
  const base = { restorePath: () => '/', onIntercepted: () => {} };
  const offs: Array<() => void> = [];
  afterEach(() => {
    // 시험이 실패해도 가드가 새지 않게 한다
    while (offs.length) offs.pop()?.();
  });

  it('앞 가드가 dirty 면 뒤 가드를 해제해도 hasActiveLeaveGuard 는 true, 모두 clean 이면 false', () => {
    const offA = registerActiveGuard({ ...base, isDirty: () => true });
    offs.push(offA);
    const offB = registerActiveGuard({ ...base, isDirty: () => false });
    offs.push(offB);
    offB();
    expect(hasActiveLeaveGuard()).toBe(true);
    offA();
    offs.push(registerActiveGuard({ ...base, isDirty: () => false }));
    offs.push(registerActiveGuard({ ...base, isDirty: () => false }));
    expect(hasActiveLeaveGuard()).toBe(false);
  });

  it('popstate 는 dirty 인 마지막 등록 가드를 가로챈다', () => {
    installPopstateGuardInterceptor();
    const first = vi.fn();
    const last = vi.fn();
    const clean = vi.fn();
    offs.push(registerActiveGuard({ ...base, isDirty: () => true, onIntercepted: first }));
    offs.push(registerActiveGuard({ ...base, isDirty: () => true, onIntercepted: last }));
    offs.push(registerActiveGuard({ ...base, isDirty: () => false, onIntercepted: clean }));
    const url = window.location.href;
    window.dispatchEvent(new PopStateEvent('popstate'));
    window.history.replaceState(null, '', url);
    expect(last).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(clean).not.toHaveBeenCalled();
  });

  it('pickInterceptingGuard — 뒤에서부터 dirty 인 첫 가드, 모두 clean 이면 undefined (WD-1160)', () => {
    const a = { ...base, isDirty: () => true };
    let bDirty = true;
    const b = { ...base, isDirty: () => bDirty };
    offs.push(registerActiveGuard(a));
    offs.push(registerActiveGuard(b));
    expect(pickInterceptingGuard()).toBe(b);
    bDirty = false;
    expect(pickInterceptingGuard()).toBe(a);
    offs.pop()?.();
    offs.pop()?.();
    offs.push(registerActiveGuard({ ...base, isDirty: () => false }));
    expect(pickInterceptingGuard()).toBeUndefined();
  });
});

describe('popstate 이탈 판정 (WD-1883)', () => {
  // 인터셉터 뒤에 등록한 리스너(라우터 자리)로 전파 여부를 본다
  const later = vi.fn();
  const onIntercepted = vi.fn();
  let savedUrl = '';

  beforeAll(() => installPopstateGuardInterceptor());
  beforeEach(() => {
    savedUrl = window.location.href;
    later.mockClear();
    onIntercepted.mockClear();
    window.addEventListener('popstate', later);
  });
  afterEach(() => {
    window.removeEventListener('popstate', later);
    resetGuardRegistryForTest();
    window.history.replaceState(null, '', savedUrl);
  });

  /** dirty 가드를 등록하고, 브라우저가 /form?b=1 로 이미 옮긴 뒤의 popstate 를 보낸다. */
  function popWith(isLeavingPop: (url: URL) => boolean) {
    registerActiveGuard({ isDirty: () => true, restorePath: () => '/form', onIntercepted, isLeavingPop });
    window.history.replaceState(null, '', '/form?b=1');
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  it('판정이 이탈이 아니라고 하면 가로채지 않고 주소도 되돌리지 않는다', () => {
    const isLeavingPop = vi.fn<(url: URL) => boolean>(() => false);
    popWith(isLeavingPop);
    const url = isLeavingPop.mock.calls[0][0];
    expect(url.pathname + url.search).toBe('/form?b=1');
    expect(onIntercepted).not.toHaveBeenCalled();
    expect(later).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?b=1');
  });

  it('판정이 이탈이라고 하면 가로챈다', () => {
    popWith(() => true);
    expect(onIntercepted).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe('/form');
  });
});

describe('가드에 맡기는 동작 — runGuardedAction · runConfirmedLeaveAction (WD-1800)', () => {
  const base = { restorePath: () => '/', onIntercepted: () => {} };
  afterEach(() => resetGuardRegistryForTest());
  /** 동작의 거절 처리(마이크로태스크)가 끝나길 기다린다 — 처리되지 않은 거절은 vitest 가 실패로 잡는다. */
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('가드가 없거나 깨끗하면 바로 한 번 부르고, 거절은 삼킨다', async () => {
    const action = vi.fn(() => Promise.reject(new Error('403')));
    runGuardedAction(action);
    expect(action).toHaveBeenCalledTimes(1);
    const interceptAction = vi.fn(() => true);
    registerActiveGuard({ ...base, isDirty: () => false, interceptAction });
    runGuardedAction(action);
    expect(action).toHaveBeenCalledTimes(2);
    expect(interceptAction).not.toHaveBeenCalled();
    await settle();
  });

  it('dirty 가드가 맡으면 부르지 않는다', () => {
    const interceptAction = vi.fn(() => true);
    registerActiveGuard({ ...base, isDirty: () => true, interceptAction });
    const action = vi.fn(() => Promise.resolve());
    runGuardedAction(action);
    expect(interceptAction).toHaveBeenCalledWith(action);
    expect(action).not.toHaveBeenCalled();
  });

  it('폼 가드가 없고 AI 답변 같은 차단 조건이 막고 있으면 그 조건에 맡기고 부르지 않는다 (WD-1821)', () => {
    const intercept = vi.fn(() => true);
    registerLeaveBlocker(() => true, intercept);
    const action = vi.fn(() => Promise.resolve());
    runGuardedAction(action);
    expect(intercept).toHaveBeenCalledWith(action);
    expect(action).not.toHaveBeenCalled();
    expect(isLeaveActionConfirmed()).toBe(false);
  });

  it('막고 있지 않거나 맡는 함수가 없는 차단 조건이면 바로 실행한다 (WD-1821)', () => {
    const intercept = vi.fn(() => true);
    registerLeaveBlocker(() => false, intercept);
    registerLeaveBlocker(() => true);
    const action = vi.fn(() => Promise.resolve());
    runGuardedAction(action);
    expect(intercept).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('폼 가드와 차단 조건이 함께 막으면 폼 가드만 한 번 묻는다 (WD-1821)', () => {
    const formIntercept = vi.fn(() => true);
    const blockerIntercept = vi.fn(() => true);
    registerActiveGuard({ ...base, isDirty: () => true, interceptAction: formIntercept });
    registerLeaveBlocker(() => true, blockerIntercept);
    runGuardedAction(vi.fn(() => Promise.resolve()));
    expect(formIntercept).toHaveBeenCalledTimes(1);
    expect(blockerIntercept).not.toHaveBeenCalled();
  });

  describe('확정 실행', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it.each<[string, () => Promise<unknown>]>([
      ['성공(이동이 멈춤·뒤로 가기 복원)', () => Promise.resolve()],
      ['거절', () => Promise.reject(new Error('403'))],
      [
        '동기 throw',
        () => {
          throw new Error('boom');
        },
      ],
    ])('%s 뒤 하드 이동이 시작될 시간까지는 막지 않고, 그래도 화면이 남으면 다시 막는다', async (_name, action) => {
      runConfirmedLeaveAction(action);
      expect(isLeaveActionConfirmed()).toBe(true);
      await vi.advanceTimersByTimeAsync(LEAVE_ACTION_SETTLE_MS - 1);
      expect(isLeaveActionConfirmed()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(isLeaveActionConfirmed()).toBe(false);
    });

    it('느린 전환 중에 시작한 로그아웃은, 전환이 먼저 실패해도 끝날 때까지 막지 않는다', async () => {
      let failSwitch: (error: Error) => void = () => {};
      let endLogout: () => void = () => {};
      runConfirmedLeaveAction(() => new Promise((_resolve, reject) => { failSwitch = reject; }));
      runGuardedAction(() => new Promise<void>((resolve) => { endLogout = resolve; }));
      failSwitch(new Error('403'));
      await vi.advanceTimersByTimeAsync(LEAVE_ACTION_SETTLE_MS * 2);
      expect(isLeaveActionConfirmed()).toBe(true);
      endLogout();
      await vi.advanceTimersByTimeAsync(LEAVE_ACTION_SETTLE_MS);
      expect(isLeaveActionConfirmed()).toBe(false);
    });

    it('묻지 않고 실행한 동작도 도는 동안은 막지 않고, 실패해 화면이 남으면 다시 막는다 (WD-1821)', async () => {
      let fail: (error: Error) => void = () => {};
      runGuardedAction(() => new Promise((_resolve, reject) => { fail = reject; }));
      registerLeaveBlocker(() => true); // 요청을 기다리는 동안 답변이 시작됨
      expect(hasActiveLeaveGuard()).toBe(false);
      fail(new Error('403'));
      await vi.advanceTimersByTimeAsync(LEAVE_ACTION_SETTLE_MS);
      expect(hasActiveLeaveGuard()).toBe(true);
    });

    it('확정한 동작이 도는 동안 다시 시작한 동작은 차단 조건이 막고 있어도 묻지 않고 실행한다 (WD-1821)', () => {
      const intercept = vi.fn(() => true);
      registerLeaveBlocker(() => true, intercept);
      runConfirmedLeaveAction(() => new Promise(() => {}));
      const action = vi.fn(() => Promise.resolve());
      runGuardedAction(action);
      expect(intercept).not.toHaveBeenCalled();
      expect(action).toHaveBeenCalledTimes(1);
    });
  });
});

describe('subscribeLeaveConfirmed — 「이탈」 확정 알림 (WD-1786)', () => {
  it('markAllGuardsLeaving 마다 한 번 불리고, 되돌림(rearm)에는 불리지 않으며, 해제 뒤에는 불리지 않는다', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLeaveConfirmed(listener);
    const rearm = markAllGuardsLeaving();
    expect(listener).toHaveBeenCalledTimes(1);
    rearm();
    expect(listener).toHaveBeenCalledTimes(1);
    markAllGuardsLeaving();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    markAllGuardsLeaving();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('확정한 목적지를 넘긴다 — 모르면(뒤로 가기) undefined (WD-1875)', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLeaveConfirmed(listener);
    markAllGuardsLeaving('/x');
    markAllGuardsLeaving();
    unsubscribe();
    expect(listener.mock.calls).toEqual([['/x'], [undefined]]);
  });

  it('가드를 떠남 표시한 뒤에 알린다', () => {
    const order: string[] = [];
    const offGuard = registerActiveGuard({
      isDirty: () => true,
      restorePath: () => '/',
      onIntercepted: () => {},
      setLeaving: () => order.push('leaving'),
    });
    const unsubscribe = subscribeLeaveConfirmed(() => {
      order.push('notified');
    });
    markAllGuardsLeaving();
    unsubscribe();
    offGuard();
    expect(order).toEqual(['leaving', 'notified']);
  });

  it('resetGuardRegistryForTest 는 구독도 비운다', () => {
    const listener = vi.fn();
    subscribeLeaveConfirmed(listener);
    resetGuardRegistryForTest();
    markAllGuardsLeaving();
    expect(listener).not.toHaveBeenCalled();
  });
});
