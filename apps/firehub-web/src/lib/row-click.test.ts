import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  classifyRowClick,
  isRowClickExempt,
  type RowClickEvent,
  rowClickProps,
} from './row-click';

/** 마우스 이벤트 중 분류에 쓰이는 필드만 채운 테스트용 이벤트를 만든다. */
function ev(over: Partial<RowClickEvent> = {}): RowClickEvent {
  return { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...over };
}

// WD-1294: 더블·트리플 클릭의 두 번째 이후 클릭(detail >= 2)은 글자 선택 동작이라 이동하지 않는다.
describe('classifyRowClick detail (WD-1294)', () => {
  it('detail 2(더블클릭) → ignore', () => {
    expect(classifyRowClick(ev({ detail: 2 }), '', false)).toBe('ignore');
  });

  it('detail 3(트리플클릭) → ignore', () => {
    expect(classifyRowClick(ev({ detail: 3 }), '', false)).toBe('ignore');
  });

  it('detail 1 → navigate', () => {
    expect(classifyRowClick(ev({ detail: 1 }), '', false)).toBe('navigate');
  });

  it('detail 생략 → navigate', () => {
    expect(classifyRowClick(ev(), '', false)).toBe('navigate');
  });

  it('detail 2 + Ctrl(비Apple) → new-tab (수정키 우선)', () => {
    expect(classifyRowClick(ev({ detail: 2, ctrlKey: true }), '', false)).toBe('new-tab');
  });
});

describe('classifyRowClick', () => {
  it('왼쪽 일반 클릭 + 선택 없음 → navigate', () => {
    expect(classifyRowClick(ev(), '', false)).toBe('navigate');
  });

  it('왼쪽 클릭 + 선택된 글자 있음 → ignore (글자 선택 보호)', () => {
    expect(classifyRowClick(ev(), 'abc', false)).toBe('ignore');
  });

  it('왼쪽 클릭 + 공백만 선택 → navigate', () => {
    expect(classifyRowClick(ev(), '  ', false)).toBe('navigate');
  });

  it('ctrlKey 만 → new-tab', () => {
    expect(classifyRowClick(ev({ ctrlKey: true }), '', false)).toBe('new-tab');
  });

  it('metaKey 만 → new-tab', () => {
    expect(classifyRowClick(ev({ metaKey: true }), '', false)).toBe('new-tab');
  });

  it('shiftKey 만 + 선택 없음 → ignore (Shift 클릭은 선택 넓히기라 늘 무시)', () => {
    expect(classifyRowClick(ev({ shiftKey: true }), '', false)).toBe('ignore');
  });

  it('shiftKey + 선택된 글자 → ignore (선택 넓히기)', () => {
    expect(classifyRowClick(ev({ shiftKey: true }), 'abc', false)).toBe('ignore');
  });

  it('Ctrl+Shift → new-tab (새 탭 수정키가 Shift 보다 우선)', () => {
    expect(classifyRowClick(ev({ ctrlKey: true, shiftKey: true }), '', false)).toBe('new-tab');
  });

  it('Apple 플랫폼: Ctrl+클릭은 컨텍스트 메뉴라 ignore (이동도 새 탭도 하지 않음)', () => {
    expect(classifyRowClick(ev({ ctrlKey: true }), '', true)).toBe('ignore');
  });

  it('Apple 플랫폼: Ctrl+Cmd 는 Cmd 가 있으니 new-tab', () => {
    expect(classifyRowClick(ev({ ctrlKey: true, metaKey: true }), '', true)).toBe('new-tab');
  });

  it('Apple 플랫폼: Cmd+클릭 → new-tab', () => {
    expect(classifyRowClick(ev({ metaKey: true }), '', true)).toBe('new-tab');
  });

  it('ctrlKey + 선택된 글자 → new-tab (수정키가 선택보다 우선)', () => {
    expect(classifyRowClick(ev({ ctrlKey: true }), 'abc', false)).toBe('new-tab');
  });

  it('가운데 버튼(button 1) → new-tab', () => {
    expect(classifyRowClick(ev({ button: 1 }), '', false)).toBe('new-tab');
  });

  it('오른쪽 버튼(button 2) → ignore', () => {
    expect(classifyRowClick(ev({ button: 2 }), '', false)).toBe('ignore');
  });
});

// WD-1290: 실제 DOM 요소로 행·칸·링크·버튼·포털 대상을 만들어 가드를 검증한다.
function buildRow() {
  document.body.innerHTML = '';
  const tr = document.createElement('tr');
  tr.innerHTML =
    '<td><a href="/x">이름</a></td><td><span>글자</span></td><td><button>메뉴</button></td><td><div role="menuitem">x</div></td>';
  document.body.appendChild(tr);
  const portal = document.createElement('div');
  document.body.appendChild(portal);
  return {
    tr,
    link: tr.querySelector('a') as HTMLElement,
    span: tr.querySelector('span') as HTMLElement,
    button: tr.querySelector('button') as HTMLElement,
    menuitem: tr.querySelector('[role="menuitem"]') as HTMLElement,
    portal,
  };
}

describe('isRowClickExempt (WD-1290)', () => {
  it('글자 칸(span) 대상 → false', () => {
    const { tr, span } = buildRow();
    expect(isRowClickExempt({ target: span, currentTarget: tr })).toBe(false);
  });

  it('링크 안 대상 → true', () => {
    const { tr, link } = buildRow();
    expect(isRowClickExempt({ target: link, currentTarget: tr })).toBe(true);
  });

  it('버튼 대상 → true', () => {
    const { tr, button } = buildRow();
    expect(isRowClickExempt({ target: button, currentTarget: tr })).toBe(true);
  });

  it('[role=menuitem] 대상 → true', () => {
    const { tr, menuitem } = buildRow();
    expect(isRowClickExempt({ target: menuitem, currentTarget: tr })).toBe(true);
  });

  it('행 밖(포털) 대상 → true', () => {
    const { tr, portal } = buildRow();
    expect(isRowClickExempt({ target: portal, currentTarget: tr })).toBe(true);
  });
});

describe('rowClickProps (WD-1290)', () => {
  const navigate = vi.fn();
  let preventDefault: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    navigate.mockReset();
    preventDefault = vi.fn();
    vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    );
    mockSelection('');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** window.getSelection().toString() 이 돌려줄 선택 글자를 고정한다. */
  function mockSelection(text: string) {
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => text,
    } as unknown as Selection);
  }

  /** 행 위 가짜 React 마우스 이벤트. target·currentTarget 은 실제 DOM 요소. */
  function mouse(
    target: HTMLElement,
    currentTarget: HTMLElement,
    over: Partial<{
      button: number;
      ctrlKey: boolean;
      metaKey: boolean;
      shiftKey: boolean;
      clientX: number;
      clientY: number;
    }> = {},
  ) {
    return {
      button: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      detail: 1,
      target,
      currentTarget,
      preventDefault,
      ...over,
    } as unknown as React.MouseEvent<HTMLElement>;
  }

  it('글자 칸 왼쪽 클릭·선택 없음 → navigate', () => {
    const { tr, span } = buildRow();
    rowClickProps('/x/1', navigate).onClick(mouse(span, tr));
    expect(navigate).toHaveBeenCalledWith('/x/1');
    expect(window.open).not.toHaveBeenCalled();
  });

  it('선택된 글자 있음 → 아무것도 안 함', () => {
    const { tr, span } = buildRow();
    mockSelection('abc');
    rowClickProps('/x/1', navigate).onClick(mouse(span, tr));
    expect(navigate).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it('글자를 끌어 고른 click(mousedown 뒤 4px 넘게 이동) → 아무것도 안 함 (WD-1290 리뷰)', () => {
    const { tr, span } = buildRow();
    mockSelection('abc');
    const props = rowClickProps('/x/1', navigate);
    props.onMouseDown(mouse(span, tr, { clientX: 10, clientY: 20 }));
    props.onClick(mouse(span, tr, { clientX: 60, clientY: 20 }));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('골라 둔 글자를 제자리에서 다시 누른 click(이동 없음) → 선택이 남아 있어도 navigate (WD-1290 리뷰)', () => {
    const { tr, span } = buildRow();
    mockSelection('abc');
    const props = rowClickProps('/x/1', navigate);
    props.onMouseDown(mouse(span, tr, { clientX: 10, clientY: 20 }));
    props.onClick(mouse(span, tr, { clientX: 12, clientY: 21 }));
    expect(navigate).toHaveBeenCalledWith('/x/1');
  });

  it('Ctrl 클릭 → window.open 새 탭, navigate 안 불림', () => {
    const { tr, span } = buildRow();
    rowClickProps('/x/1', navigate).onClick(mouse(span, tr, { ctrlKey: true }));
    expect(window.open).toHaveBeenCalledWith('/x/1', '_blank', 'noopener');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('Shift 클릭 → 아무것도 안 함', () => {
    const { tr, span } = buildRow();
    rowClickProps('/x/1', navigate).onClick(mouse(span, tr, { shiftKey: true }));
    expect(navigate).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it('링크 안 Ctrl click·가운데 auxclick → navigate·open 둘 다 안 불림', () => {
    const { tr, link } = buildRow();
    const props = rowClickProps('/x/1', navigate);
    props.onClick(mouse(link, tr, { ctrlKey: true }));
    props.onAuxClick(mouse(link, tr, { button: 1 }));
    expect(navigate).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it('버튼 안 가운데 auxclick → open 안 불림', () => {
    const { tr, button } = buildRow();
    rowClickProps('/x/1', navigate).onAuxClick(mouse(button, tr, { button: 1 }));
    expect(window.open).not.toHaveBeenCalled();
  });

  it('포털 대상 click·auxclick → 둘 다 안 불림', () => {
    const { tr, portal } = buildRow();
    const props = rowClickProps('/x/1', navigate);
    props.onClick(mouse(portal, tr));
    props.onAuxClick(mouse(portal, tr, { button: 1 }));
    expect(navigate).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it('글자 칸 가운데 auxclick → preventDefault + window.open', () => {
    const { tr, span } = buildRow();
    rowClickProps('/x/1', navigate).onAuxClick(mouse(span, tr, { button: 1 }));
    expect(preventDefault).toHaveBeenCalled();
    expect(window.open).toHaveBeenCalledWith('/x/1', '_blank', 'noopener');
  });

  it('auxclick button 2 → 아무것도 안 함', () => {
    const { tr, span } = buildRow();
    rowClickProps('/x/1', navigate).onAuxClick(mouse(span, tr, { button: 2 }));
    expect(window.open).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('글자 칸 가운데 mousedown → preventDefault (자동 스크롤 방지)', () => {
    const { tr, span } = buildRow();
    rowClickProps('/x/1', navigate).onMouseDown(mouse(span, tr, { button: 1 }));
    expect(preventDefault).toHaveBeenCalled();
  });

  it('왼쪽 mousedown → preventDefault 안 불림', () => {
    const { tr, span } = buildRow();
    rowClickProps('/x/1', navigate).onMouseDown(mouse(span, tr));
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('링크 안 가운데 mousedown → preventDefault 안 불림', () => {
    const { tr, link } = buildRow();
    rowClickProps('/x/1', navigate).onMouseDown(mouse(link, tr, { button: 1 }));
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('글자 칸 가운데 mouseup → preventDefault (고른 글자 붙여넣기 방지, WD-1728)', () => {
    const { tr, span } = buildRow();
    rowClickProps('/x/1', navigate).onMouseUp(mouse(span, tr, { button: 1 }));
    expect(preventDefault).toHaveBeenCalled();
  });

  it('왼쪽·오른쪽 mouseup → preventDefault 안 불림 (WD-1728)', () => {
    const { tr, span } = buildRow();
    const props = rowClickProps('/x/1', navigate);
    props.onMouseUp(mouse(span, tr, { button: 0 }));
    props.onMouseUp(mouse(span, tr, { button: 2 }));
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('링크·버튼·포털 가운데 mouseup → preventDefault 안 불림 (WD-1728)', () => {
    const { tr, link, button, portal } = buildRow();
    const props = rowClickProps('/x/1', navigate);
    props.onMouseUp(mouse(link, tr, { button: 1 }));
    props.onMouseUp(mouse(button, tr, { button: 1 }));
    props.onMouseUp(mouse(portal, tr, { button: 1 }));
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
