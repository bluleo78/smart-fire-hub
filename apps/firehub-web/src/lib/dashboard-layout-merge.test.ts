import { describe, expect, it } from 'vitest';

import { createWidget } from '../../e2e/factories/analytics.factory';
import { sameGeometry } from './dashboard-layout-keyboard';
import {
  changedItems,
  mergeServerLayout,
  touchedIds,
  widgetsToLayoutItems,
  withGeometry,
} from './dashboard-layout-merge';

const A = createWidget({ id: 1, positionX: 0, positionY: 0, width: 6, height: 4 });
const B = createWidget({ id: 2, positionX: 6, positionY: 0, width: 6, height: 4 });
const item = (i: string, x: number, y: number, w = 6, h = 4) => ({ i, x, y, w, h });

describe('대시보드 배치 기준 비교 (WD-2001)', () => {
  it('좌표(x·y·w·h)가 모두 같을 때만 같은 배치다', () => {
    expect(sameGeometry(item('1', 0, 0), { ...item('1', 0, 0), minW: 2 })).toBe(true);
    for (const other of [item('1', 1, 0), item('1', 0, 1), item('1', 0, 0, 5), item('1', 0, 0, 6, 5)]) {
      expect(sameGeometry(item('1', 0, 0), other)).toBe(false);
    }
  });

  it('기준과 다른 위젯만 바뀐 것으로 보고, 같은 위젯과 기준에 없는 위젯은 뺀다', () => {
    const local = [item('1', 0, 0), item('2', 6, 0, 4), item('9', 0, 4)];
    expect(changedItems([A, B], local)).toEqual([item('2', 6, 0, 4)]);
  });

  it('빈 줄 때문에 정렬로만 올라간 위젯은 손댄 것이 아니다', () => {
    const loose = { ...A, positionY: 5 };
    expect(changedItems([loose], [item('1', 0, 0)])).toHaveLength(1);
    expect(touchedIds([loose], [item('1', 0, 0)])).toEqual(new Set());
  });

  it('폭을 넘어 격자가 안으로 당긴 위젯은 손댄 것이 아니다', () => {
    const wide = { ...A, positionX: 8 };
    expect(touchedIds([wide], [item('1', 6, 0)])).toEqual(new Set());
    expect(touchedIds([wide], [item('1', 5, 0)])).toEqual(new Set(['1']));
  });

  it('정렬된 자리와도 다르면 손댄 것이다', () => {
    const loose = { ...A, positionY: 5 };
    expect(touchedIds([loose], [item('1', 1, 0)])).toEqual(new Set(['1']));
  });

  it('withGeometry 는 좌표만 바꾼다', () => {
    expect(withGeometry(A, item('1', 2, 3, 4, 5))).toEqual({ ...A, positionX: 2, positionY: 3, width: 4, height: 5 });
  });

  it('위젯을 격자 항목으로 옮긴다(최소 2×2)', () => {
    expect(widgetsToLayoutItems([B])).toEqual([{ i: '2', x: 6, y: 0, w: 6, h: 4, minW: 2, minH: 2 }]);
  });
});

describe('편집 중 서버 배치와 맞추기 (WD-2001)', () => {
  const [a, b] = widgetsToLayoutItems([A, B]);
  /** 다른 곳에서 A 를 아래로 옮기고 이름을 바꿨다 */
  const movedA = { ...A, positionY: 8, chartName: '새 이름' };
  const geometry = (i: { x: number; y: number; w: number; h: number }) => [i.x, i.y, i.w, i.h];

  it('손대지 않은 위젯은 화면·기준 모두 서버 값이다', () => {
    const merged = mergeServerLayout({ base: [A, B], local: [a, b], server: [movedA, B] });
    expect(merged.widgets).toEqual([movedA, B]);
    expect(merged.items.map(geometry)).toEqual([[0, 8, 6, 4], [6, 0, 6, 4]]);
  });

  it('서버가 그대로면 정렬로만 올라간 위젯은 화면 자리에 남는다 — 손댄 위젯과 순서가 바뀌지 않게', () => {
    const loose = { ...B, positionX: 0, positionY: 5 };
    // A 를 B 아래로 옮긴 화면(B 는 정렬로 y=0)
    const local = [{ ...a, y: 4 }, { ...b, x: 0, y: 0 }];
    const merged = mergeServerLayout({ base: [{ ...A, positionX: 6 }, loose], local, server: [{ ...A, positionX: 6 }, loose] });
    expect(merged.items).toEqual(local);
    expect(merged.widgets[1]).toEqual(loose);
  });

  it('손댄 위젯은 화면 값을 두고, 셋이 다르면 옛 기준을 남긴다(좌표 밖 값은 서버 값)', () => {
    const local = [{ ...a, x: 1 }, b];
    const merged = mergeServerLayout({ base: [A, B], local, server: [movedA, B] });
    expect(merged.items[0]).toEqual(local[0]);
    expect(merged.widgets[0]).toEqual({ ...A, chartName: '새 이름' });
  });

  it('손댄 위젯이라도 서버가 기준 그대로거나 화면과 같으면 서버 값이 기준이 된다', () => {
    const local = [{ ...a, x: 1 }, b];
    const renamed = { ...A, chartName: '새 이름' };
    expect(mergeServerLayout({ base: [A, B], local, server: [renamed, B] }).widgets[0]).toEqual(renamed);
    const same = { ...A, positionX: 1 };
    expect(mergeServerLayout({ base: [A, B], local, server: [same, B] }).widgets[0]).toEqual(same);
  });

  it('새 위젯은 더하고 없어진 위젯은 뺀다', () => {
    const C = createWidget({ id: 3, positionX: 0, positionY: 4 });
    const merged = mergeServerLayout({ base: [A, B], local: [a, b], server: [B, C] });
    expect(merged.widgets).toEqual([B, C]);
    expect(merged.items).toEqual([b, ...widgetsToLayoutItems([C])]);
  });

  it('새 위젯이 다른 곳에서 바꾼 배치와 겹치면 있던 위젯을 밀지 않고 맨 아래에 놓인다', () => {
    const wideA = { ...A, width: 12 };
    const wideB = { ...B, positionX: 0, positionY: 4, width: 12 };
    // 옛 배치의 맨 아래(y=4)를 자리로 받은 새 위젯
    const C = createWidget({ id: 3, positionX: 0, positionY: 4, width: 6, height: 4 });
    const merged = mergeServerLayout({ base: [A, B], local: [a, b], server: [wideA, wideB, C] });
    expect(merged.items.map(geometry)).toEqual([[0, 0, 12, 4], [0, 4, 12, 4], [0, 8, 6, 4]]);
    // 기준은 서버 값이라 「완료」가 옮긴 자리를 저장한다
    expect(merged.widgets[2]).toEqual(C);
  });

  it('hold 면 이미 있는 위젯의 좌표는 화면·기준 모두 그대로고, 추가·삭제만 한다', () => {
    const C = createWidget({ id: 3, positionX: 0, positionY: 4 });
    const merged = mergeServerLayout({ base: [A, B], local: [a, b], server: [movedA, C], hold: true });
    expect(merged.widgets).toEqual([{ ...A, chartName: '새 이름' }, C]);
    expect(merged.items).toEqual([a, ...widgetsToLayoutItems([C])]);
  });

  it('정렬로만 바뀐 위젯은 손대지 않은 것으로 보고 서버 값을 따른다', () => {
    const loose = { ...A, positionY: 5 };
    const merged = mergeServerLayout({ base: [loose], local: [{ ...a, y: 0 }], server: [movedA] });
    expect(merged.widgets).toEqual([movedA]);
    expect(merged.items.map(geometry)).toEqual([[0, 8, 6, 4]]);
  });

  it('touched 에 있는 위젯은 정렬한 자리와 같아도 손댄 것으로 보되, 기준과 같아졌으면 서버를 따른다', () => {
    const loose = { ...A, positionY: 5 };
    const local = [{ ...a, y: 0 }];
    const kept = mergeServerLayout({ base: [loose], local, server: [movedA], touched: new Set(['1']) });
    expect(kept.items).toEqual(local);
    expect(kept.widgets[0].positionY).toBe(5);
    const back = mergeServerLayout({ base: [A], local: [a], server: [movedA], touched: new Set(['1']) });
    expect(back.widgets).toEqual([movedA]);
  });
});
