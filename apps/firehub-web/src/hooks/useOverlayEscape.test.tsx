/**
 * Escape 공용 훅 단위 테스트 (WD-1725)
 *
 * 오버레이(useOverlayEscape)와 도킹 패널(useDockedPanelEscape)이 함께 열려 있을 때 Escape 한 번에 하나만 닫히는지 본다.
 * window 리스너는 걸린 순서대로 불리므로, 오버레이를 연 채 폭이 768px 를 오가면 두 순서가 모두 생긴다.
 */
import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useDockedPanelEscape, useOverlayEscape } from './useOverlayEscape';

/** 문서에 붙은 패널 요소를 만든다 — inert 면 오버레이에 가려진 본문 안에 둔다. */
function mountPanel(inert = false) {
  const main = document.createElement('main');
  if (inert) main.setAttribute('inert', '');
  const panel = document.createElement('aside');
  main.appendChild(panel);
  document.body.appendChild(main);
  return { current: panel };
}

describe('useOverlayEscape · useDockedPanelEscape', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('오버레이 리스너가 먼저 걸렸으면 Escape 한 번에 오버레이만 닫힌다', () => {
    const closeOverlay = vi.fn();
    const closePanel = vi.fn();
    // 오버레이가 닫히며 본문의 inert 가 풀린 뒤 패널 리스너가 불리는 상황 — 가려짐 판정으로는 걸러지지 않는다.
    const panelRef = mountPanel();
    renderHook(() => useOverlayEscape(true, closeOverlay));
    renderHook(() => useDockedPanelEscape(panelRef, true, closePanel));

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(closeOverlay).toHaveBeenCalledTimes(1);
    expect(closePanel).not.toHaveBeenCalled();
  });

  it('가려진 패널의 리스너가 먼저 걸렸어도 Escape 를 소비하지 않아 오버레이가 닫힌다', () => {
    const closeOverlay = vi.fn();
    const closePanel = vi.fn();
    const panelRef = mountPanel(true);
    renderHook(() => useDockedPanelEscape(panelRef, true, closePanel));
    renderHook(() => useOverlayEscape(true, closeOverlay));

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(closePanel).not.toHaveBeenCalled();
    expect(closeOverlay).toHaveBeenCalledTimes(1);
  });

  it('입력란에 초점이 있으면 패널은 Escape 를 소비하지 않고 입력란에 맡긴다', () => {
    const closePanel = vi.fn();
    const input = document.createElement('input');
    const panelRef = mountPanel();
    document.body.appendChild(input);
    input.focus();
    renderHook(() => useDockedPanelEscape(panelRef, true, closePanel));

    // fireEvent 는 preventDefault 됐으면 false 를 돌려준다.
    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(true);
    expect(closePanel).not.toHaveBeenCalled();
  });
});
