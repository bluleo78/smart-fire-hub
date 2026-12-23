// @vitest-environment jsdom
/**
 * 자동 반복 Escape 가드 테스트 (WD-1736)
 *
 * 무엇: Escape 를 길게 눌러 생기는 반복 keydown 은 뒤 리스너에 닿지 않고, 처음 누른 것·다른 키·IME 조합 중 입력은 그대로 지나가는지 검증한다.
 * 왜:   반복 keydown 이 지나가면 맨 위 겹이 닫힌 직후 다음 겹까지 연달아 닫힌다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installEscapeRepeatGuard } from './escape-repeat-guard';

describe('installEscapeRepeatGuard', () => {
  let uninstall: () => void;
  const spy = vi.fn();

  beforeEach(() => {
    spy.mockClear();
    uninstall = installEscapeRepeatGuard();
    document.addEventListener('keydown', spy);
  });

  afterEach(() => {
    uninstall();
    document.removeEventListener('keydown', spy);
  });

  /** body 에서 keydown 을 쏜다 — 실제 키 이벤트처럼 버블링·취소 가능해야 단언이 의미 있다. */
  function press(init: KeyboardEventInit) {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    document.body.dispatchEvent(event);
    return event;
  }

  it('반복 Escape 는 뒤 리스너에 닿지 않고 소비된다', () => {
    const event = press({ key: 'Escape', repeat: true });
    expect(spy).toHaveBeenCalledTimes(0);
    expect(event.defaultPrevented).toBe(true);
  });

  // Radix 는 document 캡처에서 듣고 가드보다 먼저 등록될 수 있다 — 가드가 window 캡처라서 그래도 앞선다
  it('가드보다 먼저 등록한 document 캡처 리스너에도 반복 Escape 는 닿지 않는다', () => {
    uninstall();
    const early = vi.fn();
    document.addEventListener('keydown', early, true);
    try {
      uninstall = installEscapeRepeatGuard();
      press({ key: 'Escape', repeat: true });
      expect(early).toHaveBeenCalledTimes(0);
    } finally {
      document.removeEventListener('keydown', early, true);
    }
  });

  it('처음 누른 Escape 는 그대로 지나간다', () => {
    const event = press({ key: 'Escape' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
  });

  it('다른 키의 반복은 그대로', () => {
    press({ key: 'ArrowDown', repeat: true });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('IME 조합 중 반복 Escape 는 손대지 않는다', () => {
    press({ key: 'Escape', repeat: true, isComposing: true });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('해제하면 반복 Escape 도 지나간다', () => {
    uninstall();
    const event = press({ key: 'Escape', repeat: true });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
  });
});
