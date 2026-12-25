/**
 * 대시보드 편집의 배치 비교 (WD-2001) — 「완료」가 내가 바꾼 위젯만 저장하도록 화면 배치와 기준 배치를 견준다.
 * 기준(base)은 편집을 시작한 때의 위젯 좌표다. 지금 서버 값과 견주면 손대지 않은 위젯까지 다른 곳의 변경을 되돌린다.
 */
import type { LayoutItem } from 'react-grid-layout';
import { correctBounds, verticalCompactor } from 'react-grid-layout/core';

import type { DashboardWidget } from '../types/analytics';
import { DASHBOARD_GRID_COLS, sameGeometry } from './dashboard-layout-keyboard';

/** 위젯 목록을 react-grid-layout 항목으로 옮긴다. */
export function widgetsToLayoutItems(widgets: DashboardWidget[]): LayoutItem[] {
  return widgets.map((w) => ({
    i: String(w.id),
    x: w.positionX,
    y: w.positionY,
    w: w.width,
    h: w.height,
    minW: 2,
    minH: 2,
  }));
}

/** 기준에 있는 위젯 가운데 화면 배치가 기준과 다른 것 — 저장하고 이탈 확인을 띄울 대상 */
export function changedItems(base: DashboardWidget[], local: readonly LayoutItem[]): LayoutItem[] {
  const baseById = new Map(widgetsToLayoutItems(base).map((item) => [item.i, item]));
  return local.filter((item) => {
    const from = baseById.get(item.i);
    return from !== undefined && !sameGeometry(from, item);
  });
}

/**
 * 사용자가 손댄 위젯의 id — 바뀐 것 가운데 기준 전체를 격자처럼 폭 안으로 넣고 세로 정렬한 자리와도 다른 것.
 * 빈 줄이 있거나 폭을 넘는 배치는 편집을 켜기만 해도 자리가 바뀌는데, 그것은 충돌을 물을 까닭이 아니다.
 * @param sticky 저장에 실패한 「손댄」 위젯 — 화면이 기준과 다르면 정렬한 자리와 같아도 손댄 것으로 본다
 */
export function touchedIds(
  base: DashboardWidget[],
  local: readonly LayoutItem[],
  sticky?: ReadonlySet<string>,
): Set<string> {
  const cols = DASHBOARD_GRID_COLS;
  const compacted = new Map(
    verticalCompactor.compact(correctBounds(widgetsToLayoutItems(base), { cols }), cols).map((item) => [item.i, item]),
  );
  return new Set(
    changedItems(base, local)
      .filter((item) => sticky?.has(item.i) || !sameGeometry(compacted.get(item.i)!, item))
      .map((item) => item.i),
  );
}

/** 위젯의 좌표만 격자 항목의 것으로 바꾼다 */
export function withGeometry(widget: DashboardWidget, item: LayoutItem): DashboardWidget {
  return { ...widget, positionX: item.x, positionY: item.y, width: item.w, height: item.h };
}

/** 두 항목이 겹치는가 */
const overlaps = (a: LayoutItem, b: LayoutItem) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 배치의 맨 아래 줄 다음 y */
export const bottomOf = (items: readonly LayoutItem[]) => items.reduce((acc, i) => Math.max(acc, i.y + i.h), 0);

/**
 * 편집 중 다시 읽은 서버 위젯과 화면·기준 배치를 맞춘다(WD-2001). 손대지 않은 위젯은 화면·기준 모두 서버 값이고,
 * 손댄 위젯은 화면 값을 두되 서버가 기준·화면 어느 쪽과도 다르면 옛 기준을 남겨 「완료」가 충돌로 알리게 한다.
 * 새 위젯은 더하고 없어진 위젯은 뺀다. 좌표 밖 값(차트 이름 등)은 늘 서버 값이다.
 * @param hold 끌기·크기 조절 중 — 이미 있는 위젯의 좌표는 화면·기준 모두 그대로 둔다
 * @param touched touchedIds 의 sticky
 */
export function mergeServerLayout({
  base,
  local,
  server,
  hold = false,
  touched,
}: {
  base: DashboardWidget[];
  local: readonly LayoutItem[];
  server: DashboardWidget[];
  hold?: boolean;
  touched?: ReadonlySet<string>;
}): { widgets: DashboardWidget[]; items: LayoutItem[] } {
  const baseById = new Map(widgetsToLayoutItems(base).map((item) => [item.i, item]));
  const localById = new Map(local.map((item) => [item.i, item]));
  const mine = touchedIds(base, local, touched);

  const merged = widgetsToLayoutItems(server).map((theirs, index) => {
    const widget = server[index];
    const from = baseById.get(theirs.i);
    const shown = localById.get(theirs.i);
    if (!from || !shown) return { widget, item: theirs };
    // 화면이 손댄 값을 두는 위젯인지
    const keep = hold || mine.has(theirs.i);
    // 서버가 그대로면 화면도 그대로 둔다 — 정렬로 올라간 자리를 빈 줄 있는 서버 자리로 되돌리면 손댄 위젯과 순서가 뒤바뀐다
    if (!keep) return { widget, item: sameGeometry(theirs, from) ? shown : theirs };
    // 서버와 화면이 같아졌으면 다툴 것이 없으니 서버 값이 기준이다. 그 밖에는 옛 기준을 남긴다
    const agreed = !hold && sameGeometry(theirs, shown);
    return { widget: agreed ? widget : withGeometry(widget, from), item: shown };
  });
  const items = merged.map((m) => m.item);
  // 새 위젯은 옛 배치의 맨 아래를 자리로 받아, 다른 곳에서 바꾼 배치 한가운데에 끼어들 수 있다 — 있던 위젯을 밀지 않게 맨 아래로 보낸다
  const settled = items.filter((item) => baseById.has(item.i));
  items.forEach((item, index) => {
    if (baseById.has(item.i)) return;
    if (settled.some((other) => overlaps(item, other))) items[index] = { ...item, y: bottomOf(settled) };
    settled.push(items[index]);
  });
  return { widgets: merged.map((m) => m.widget), items };
}
