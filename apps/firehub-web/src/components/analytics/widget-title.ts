import type { DashboardWidget } from '../../types/analytics';

/** 볼 수 없는 차트 위젯의 제목 — 서버가 차트 이름을 싣지 않으므로(WD-195) 이름 대신 쓴다 */
const INACCESSIBLE_TITLE = '볼 수 없는 차트';

/**
 * 위젯을 화면에서 부르는 이름(WD-1994) — 카드 제목·버튼 이름과 편집 화면의 삭제 확인 창이 같은 이름을 말하도록 규칙을 한곳에 둔다.
 * 이름이 없으면 빈 문자열이다(부르는 쪽이 「」 같은 빈 괄호를 쓰지 않게 가른다). 필드가 없는 옛 응답은 볼 수 있는 것으로 다룬다.
 */
export function widgetDisplayTitle(widget: Pick<DashboardWidget, 'accessible' | 'chartName'>): string {
  return widget.accessible === false ? INACCESSIBLE_TITLE : (widget.chartName ?? '');
}
