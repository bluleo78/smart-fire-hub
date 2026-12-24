import { act } from '@testing-library/react';

/**
 * 주소를 바꿔 지금 화면을 떠난다 (WD-1861) — 대화상자가 열려 있으면 화면의 링크는 누를 수 없으므로
 * 브라우저 뒤로·앞으로처럼 popstate 로 떠나, 창이 닫히지 않은 채 언마운트되는 상황을 만든다.
 */
export function leaveTo(path: string): void {
  act(() => {
    window.history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}
