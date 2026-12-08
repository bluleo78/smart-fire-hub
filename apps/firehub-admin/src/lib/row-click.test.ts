import { describe, expect, it } from 'vitest';

import { classifyRowClick, type RowClickEvent } from './row-click';

/** 마우스 이벤트 중 분류에 쓰이는 필드만 채운 테스트용 이벤트를 만든다. */
function ev(over: Partial<RowClickEvent> = {}): RowClickEvent {
  return { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...over };
}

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
