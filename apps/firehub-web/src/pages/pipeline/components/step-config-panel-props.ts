import type { StepConfigPanelProps } from './StepConfigPanel';

/**
 * StepConfigPanel 의 memo 비교 함수 (WD-1292).
 *
 * 무엇을: `state` 를 뺀 모든 prop 은 Object.is, `state` 는 같은 참조이거나 키별 Object.is 로 비교하되
 *   `selectedStepId` 키만 무시한다. 선택 스텝은 별도 prop(`selectedStepId`, 지연값)으로 받으므로 state 쪽 값은 보지 않는다.
 * 왜: 캔버스 스텝 클릭 때 같은 렌더에서 거대한 패널을 다시 그리면 INP 가 길어진다. state 에서 selectedStepId 만 바뀐
 *   렌더는 건너뛰되, 그 밖의 필드(focusRequest 등 SELECT_STEP 이 함께 바꾸는 값 포함) 변화는 놓치지 않도록
 *   두 state 의 키 합집합을 모두 비교한다.
 */
export function areStepConfigPanelPropsEqual(
  prev: StepConfigPanelProps,
  next: StepConfigPanelProps,
): boolean {
  return (
    shallowEqualExcept(prev, next, 'state') &&
    (prev.state === next.state || shallowEqualExcept(prev.state, next.state, 'selectedStepId'))
  );
}

/** 두 객체를 키별 Object.is 로 비교하되 skipKey 는 무시한다 — 한쪽에만 있는 키도 다름으로 본다(키 합집합 비교) */
function shallowEqualExcept(a: object, b: object, skipKey: string): boolean {
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  for (const key in ra) {
    if (key !== skipKey && (!(key in rb) || !Object.is(ra[key], rb[key]))) return false;
  }
  for (const key in rb) {
    if (key !== skipKey && !(key in ra)) return false;
  }
  return true;
}
