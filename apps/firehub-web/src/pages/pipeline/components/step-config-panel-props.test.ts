import { describe, expect, it } from 'vitest';

import { areStepConfigPanelPropsEqual } from './step-config-panel-props';
import type { StepConfigPanelProps } from './StepConfigPanel';

// 최소 state 를 캐스팅해 쓴다 — 비교 함수는 키별 Object.is 만 보므로 내용은 중요하지 않다 (WD-1292)
const state = {
  selectedStepId: 'a',
  steps: [{ tempId: 'a' }],
  focusRequest: null,
  name: 'p',
} as unknown as StepConfigPanelProps['state'];

const base = {
  state,
  selectedStepId: 'a',
  dispatch: () => {},
  readOnly: false,
  datasets: [],
  datasetsLoaded: true,
} as StepConfigPanelProps;

describe('areStepConfigPanelPropsEqual (WD-1292)', () => {
  it('같은 props 면 같다', () => {
    expect(areStepConfigPanelPropsEqual(base, { ...base })).toBe(true);
  });
  it('state 의 selectedStepId 만 다르면 같다고 본다', () => {
    expect(areStepConfigPanelPropsEqual(base, { ...base, state: { ...base.state, selectedStepId: 'b' } })).toBe(true);
  });
  it('state 의 다른 필드(steps)가 바뀌면 다르다', () => {
    expect(areStepConfigPanelPropsEqual(base, { ...base, state: { ...base.state, steps: [] } })).toBe(false);
  });
  it('focusRequest 가 바뀌면 다르다', () => {
    expect(
      areStepConfigPanelPropsEqual(base, {
        ...base,
        state: { ...base.state, focusRequest: { stepTempId: 'a', field: 'name' } } as unknown as StepConfigPanelProps['state'],
      }),
    ).toBe(false);
  });
  it('selectedStepId prop 이 바뀌면 다르다', () => {
    expect(areStepConfigPanelPropsEqual(base, { ...base, selectedStepId: 'b' })).toBe(false);
  });
  it('state 밖 prop(readOnly)이 바뀌면 다르다', () => {
    expect(areStepConfigPanelPropsEqual(base, { ...base, readOnly: !base.readOnly })).toBe(false);
  });
});
