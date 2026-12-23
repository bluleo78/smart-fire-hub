/**
 * 가상 표의 행 높이 재기 — 그려지지 않는 행은 다시 재지 않는다(WD-1786).
 *
 * 왜: AI 전체 화면은 본문을 지우지 않고 숨긴다(display:none). 그러면 행의 크기 알림이 0 으로 오고, 라이브러리 기본 측정은 그 0 을
 * 행 높이로 저장한다. 돌아와 다시 잴 때마다 위쪽 행이 커진 만큼 스크롤을 밀어, 보던 위치에서 수천 px 아래로 간다.
 * 스크롤 상자 크기도 0 으로 오는데, 그 값을 받으면 그릴 행이 없다고 보고 행을 모두 지운다. 돌아온 순간 표가 비어 있어
 * 브라우저가 안쪽 스크롤 위치를 0 으로 당긴다.
 */
import { measureElement, observeElementRect, type Virtualizer } from '@tanstack/react-virtual';

/** useVirtualizer 의 observeElementRect 옵션 — 스크롤 상자가 숨은 동안의 0 크기는 버리고 마지막 크기를 그대로 둔다. */
export function observeVisibleRect<T extends Element>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 행 요소 타입은 표마다 다르고 여기서는 쓰지 않는다
  instance: Virtualizer<T, any>,
  cb: (rect: { width: number; height: number }) => void,
) {
  return observeElementRect(instance, (rect) => {
    // 크기가 0 일 때만 그려지는지 확인한다 — 보이는 채 0 인 상자(내용 없는 상자)는 라이브러리처럼 그대로 알린다
    if (rect.width === 0 && rect.height === 0 && instance.scrollElement?.getClientRects().length === 0) return;
    cb(rect);
  });
}

/** useVirtualizer 의 measureElement 옵션 — 숨은 행은 이미 잰 높이(없으면 추정값)를 그대로 둔다. */
export function measureVisibleRow<T extends Element>(
  element: T,
  entry: ResizeObserverEntry | undefined,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 스크롤 요소 타입은 표마다 다르고 여기서는 쓰지 않는다
  instance: Virtualizer<any, T>,
): number {
  // 화면에 그려지지 않는 요소(자신이나 조상이 display:none)는 상자가 하나도 없다
  if (element.getClientRects().length === 0) {
    const index = instance.indexFromElement(element);
    return instance.measurementsCache[index]?.size ?? instance.options.estimateSize(index);
  }
  return measureElement(element, entry, instance);
}

/**
 * 가상 표가 펼쳐 쓰는 useVirtualizer 옵션 — 본문이 숨은 동안 행 높이·스크롤 상자 크기를 0 으로 다시 재지 않는다.
 * 둘 중 하나만 있으면 스크롤 위치를 지키지 못하므로 묶어서 내보낸다.
 */
export const hiddenSafeVirtualOptions = {
  measureElement: measureVisibleRow,
  observeElementRect: observeVisibleRect,
};
