import type { Page } from '@playwright/test';

/**
 * 지식 모델 캔버스(cytoscape)에 노드가 올라올 때까지 기다린다 — cy 를 직접 읽거나 조작하기 전에 부른다.
 * 왜: data-node-count·탭·버튼은 React 렌더 값이고, 캔버스 요소 반영은 다음 페인트 뒤로 미뤄져 있다(WD-1699).
 * 요소 추가·필터·배치가 한 작업에서 돌기 때문에 노드가 보이면 배치까지 끝난 상태다.
 * 타입이 하나도 없는 스키마에서는 끝나지 않으니 부르지 않는다.
 */
export async function waitForSchemaCanvas(page: Page): Promise<void> {
  await page.waitForFunction(
    () => ((window as unknown as { __ontologySchemaCy?: { nodes(): { length: number } } }).__ontologySchemaCy?.nodes().length ?? 0) > 0,
  );
}

/**
 * cy 와 window 에 대해 임의의 식을 평가한다(타입 선언을 피하려고 any 로 받는다).
 * fn 은 문자열로 직렬화돼 브라우저에서 실행되므로 바깥 변수를 참조할 수 없다 — 필요한 값은 win 으로 주고받는다.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function evalCy<T>(page: Page, fn: (cy: any, win: any) => T): Promise<T> {
  return page.evaluate(`(${fn.toString()})(window.__ontologySchemaCy, window)`) as Promise<T>;
}
