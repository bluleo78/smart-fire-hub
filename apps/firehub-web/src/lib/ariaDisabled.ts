/**
 * aria-disabled 로 잠근 버튼의 사용 불가 표시용 클래스 — PendingButton 과 SimplePagination 방향 버튼이 함께 쓴다(WD-932).
 * 기본 Button 스타일은 `disabled:` 만 흐리게 하므로 같은 모양을 `aria-disabled:` 로 맞춘다(ui/button 은 생성 파일이라 직접 수정하지 않음).
 * pointer-events-none 으로 잠금 중 마우스 클릭·hover 도 먹지 않는다(disabled 가 아니라 포커스는 남는다).
 * 공용 모듈로 둔 이유: ui 부품이 components 의 PendingButton 을 거꾸로 import 하지 않게 하려는 것.
 */
export const ARIA_DISABLED_CLASS = 'aria-disabled:pointer-events-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

/**
 * 아이콘만 있는 작은 버튼(AI 캔버스·표 위젯의 이전/다음)을 aria-disabled 로 잠갔을 때의 모양 (WD-2006).
 * - 흐림은 아이콘에만 준다 — 버튼 전체를 흐리게 하면 남아 있는 초점 테두리까지 흐려진다.
 * - pointer-events-none 을 쓰지 않는다 — 마우스로 누르면 클릭이 뒤의 상자로 지나가 초점이 body 로 떨어진다.
 *   대신 hover 모양만 되돌리고, 동작은 쓰는 쪽의 클릭 가드가 막는다.
 */
export const ARIA_DISABLED_ICON_CLASS =
  'aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground aria-disabled:[&_svg]:opacity-30';
