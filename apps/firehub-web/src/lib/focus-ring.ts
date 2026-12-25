/**
 * 디자인 시스템 키보드 초점 링 클래스 (WD-1588).
 * 무엇: 브라우저 기본 1px 윤곽을 끄고, Tab 초점(:focus-visible)일 때만 3px `--ring` 링을 그린다.
 * 왜: 커스텀 초점 요소(링크·role=button 등)마다 같은 문자열을 복사하면 값이 갈라진다 — 한곳에서 정한다.
 *     링 색에 알파 수식자(반투명)를 붙이면 대비가 떨어져 게이트가 금지하므로 단색이다. 고대비(forced-colors)에서는 index.css 의
 *     레이어 밖 전역 :focus-visible outline 규칙이 outline-none 을 이겨 그대로 보인다.
 */
export const FOCUS_RING = 'outline-none focus-visible:ring-[3px] focus-visible:ring-ring';

/**
 * 안쪽(inset) 초점 링 — 스크롤 영역(overflow) 가장자리에 붙어 바깥 링이 잘리는 요소(사이드바 링크·섹션 토글·활동 피드 행)에 쓴다.
 * 고대비(forced-colors)의 전역 outline 도 잘리지 않게 안쪽으로 당긴다 — 보통 모드에서는 outline 이 없어 보이는 차이가 없다(WD-1958).
 */
export const FOCUS_RING_INSET = `${FOCUS_RING} focus-visible:ring-inset focus-visible:-outline-offset-2`;
