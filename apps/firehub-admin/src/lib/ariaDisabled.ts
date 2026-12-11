/**
 * aria-disabled 로 막은 버튼의 모양 — 클릭만 막고(포인터 이벤트 차단) 흐리게 보인다 (WD-1393).
 * 진짜 disabled 는 초점을 가진 버튼에서 초점을 body 로 떨어뜨리므로(WCAG 2.4.3), 눌린 채 재조회가 도는 「다시 시도」 같은 버튼은
 * aria-disabled + 이 클래스 + 클릭 가드로 대신한다. 웹(apps/firehub-web/src/lib/ariaDisabled.ts)과 같은 값을 쓴다.
 */
export const ARIA_DISABLED_CLASS = 'aria-disabled:pointer-events-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50';
