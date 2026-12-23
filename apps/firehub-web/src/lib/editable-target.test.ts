import { describe, expect, it } from 'vitest';

import { isEditableTarget } from './editable-target';

describe('isEditableTarget', () => {
  it('입력 요소 안이면 true', () => {
    const input = document.createElement('input');
    const ta = document.createElement('textarea');
    const ce = document.createElement('div');
    ce.setAttribute('contenteditable', 'true');
    const inner = document.createElement('span');
    ce.appendChild(inner);
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(ta)).toBe(true);
    expect(isEditableTarget(inner)).toBe(true);
  });
  it('일반 요소·null 은 false', () => {
    expect(isEditableTarget(document.createElement('div'))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});
