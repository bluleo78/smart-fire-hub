/** 편집 진입 때 첫 칸으로 초점을 옮기는 도우미 — 숨은 탭 패널을 건너뛰는지 본다(WD-1942). */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { focusFirstEditField } from './useEditModeFocus';

describe('focusFirstEditField (WD-1942)', () => {
  /** 앞 패널은 DOM 에 남아 있지만 숨었고, 뒤 패널이 보이는 탭이다 */
  const renderTabs = (visibleField = true) =>
    render(
      <div data-testid="region">
        <div role="tabpanel" data-state="inactive"><input aria-label="숨은 칸" /></div>
        <div role="tabpanel" data-state="active">{visibleField && <input aria-label="보이는 칸" />}</div>
      </div>,
    );

  it('숨은 탭 패널의 칸은 건너뛰고 보이는 패널의 첫 칸으로 옮긴다', () => {
    renderTabs();
    expect(focusFirstEditField(screen.getByTestId('region'))).toBe(true);
    expect(screen.getByRole('textbox', { name: '보이는 칸' })).toHaveFocus();
  });

  it('보이는 패널에 칸이 없으면 옮기지 않고 false 를 돌려준다', () => {
    renderTabs(false);
    expect(focusFirstEditField(screen.getByTestId('region'))).toBe(false);
    expect(document.body).toHaveFocus();
  });

  it('fieldsOnly 면 앞선 일반 버튼을 건너뛰고, 스위치처럼 값을 고치는 버튼은 칸으로 본다', () => {
    render(
      <div data-testid="region">
        <button>더 보기</button>
        <button role="switch" aria-checked="false">알림</button>
      </div>,
    );
    const region = screen.getByTestId('region');
    expect(focusFirstEditField(region)).toBe(true);
    expect(screen.getByRole('button', { name: '더 보기' })).toHaveFocus();
    expect(focusFirstEditField(region, true)).toBe(true);
    expect(screen.getByRole('switch', { name: '알림' })).toHaveFocus();
  });
});
