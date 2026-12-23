// 가상 표 행 높이 재기 — 그려지지 않는(숨은) 행을 0 으로 재지 않는지 검증한다(WD-1786).
import { measureElement, type Virtualizer } from '@tanstack/react-virtual';
import { describe, expect, it, vi } from 'vitest';

import { measureVisibleRow, observeVisibleRect } from './virtual-row-measure';

/** 측정에 쓰는 부분만 가진 가짜 virtualizer — 3번 행만 이미 잰 크기(52)가 있다 */
function fakeVirtualizer(index: number) {
  return {
    measurementsCache: { 3: { size: 52 } },
    indexFromElement: () => index,
    options: { estimateSize: () => 40, horizontal: false },
  } as unknown as Virtualizer<Element, HTMLElement>;
}

/** 그려진(rects 1개) 또는 그려지지 않는(0개) 행 */
function row(rects: number) {
  const tr = document.createElement('tr');
  vi.spyOn(tr, 'getClientRects').mockReturnValue({ length: rects } as DOMRectList);
  vi.spyOn(tr, 'offsetHeight', 'get').mockReturnValue(rects ? 61 : 0);
  return tr;
}

const hiddenEntry = { borderBoxSize: [{ blockSize: 0, inlineSize: 0 }] } as unknown as ResizeObserverEntry;

describe('measureVisibleRow (WD-1786)', () => {
  it('숨은 행은 이미 잰 크기를 그대로 둔다', () => {
    expect(measureVisibleRow(row(0), hiddenEntry, fakeVirtualizer(3))).toBe(52);
  });
  it('숨은 행에 잰 크기가 없으면 추정 크기다', () => {
    expect(measureVisibleRow(row(0), undefined, fakeVirtualizer(7))).toBe(40);
  });
  it('그려진 행은 라이브러리 기본 측정과 같다', () => {
    const entry = { borderBoxSize: [{ blockSize: 48.6, inlineSize: 100 }] } as unknown as ResizeObserverEntry;
    for (const e of [entry, undefined]) {
      const tr = row(1);
      expect(measureVisibleRow(tr, e, fakeVirtualizer(3))).toBe(measureElement(tr, e, fakeVirtualizer(3)));
    }
  });
});

describe('observeVisibleRect (WD-1786)', () => {
  /** 크기 알림을 시험이 직접 보내는 스크롤 상자 */
  function observe(rects: () => number, height: number) {
    let notify: (entries: unknown[]) => void = () => {};
    const box = document.createElement('div');
    vi.spyOn(box, 'getClientRects').mockImplementation(() => ({ length: rects() }) as DOMRectList);
    vi.spyOn(box, 'offsetHeight', 'get').mockReturnValue(height);
    vi.spyOn(box, 'offsetWidth', 'get').mockReturnValue(height);
    const targetWindow = {
      ResizeObserver: class {
        constructor(cb: (entries: unknown[]) => void) {
          notify = cb;
        }
        observe() {}
        unobserve() {}
      },
    };
    const cb = vi.fn();
    observeVisibleRect({ scrollElement: box, targetWindow, options: {} } as unknown as Virtualizer<Element, Element>, cb);
    const resize = (size: number) => notify([{ borderBoxSize: [{ inlineSize: size, blockSize: size }] }]);
    return { cb, resize };
  }

  it('숨은 상자의 0 크기는 알리지 않고, 다시 보이면 알린다', () => {
    let shown = 1;
    const { cb, resize } = observe(() => shown, 300);
    shown = 0;
    resize(0);
    expect(cb.mock.calls).toEqual([[{ width: 300, height: 300 }]]);
    shown = 1;
    resize(200);
    expect(cb).toHaveBeenLastCalledWith({ width: 200, height: 200 });
  });
  it('보이는 상자의 0 크기는 라이브러리처럼 알린다', () => {
    const { cb, resize } = observe(() => 1, 300);
    resize(0);
    expect(cb).toHaveBeenLastCalledWith({ width: 0, height: 0 });
  });
});
