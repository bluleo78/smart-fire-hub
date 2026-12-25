import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { hiddenSafeVirtualOptions } from '@/lib/virtual-row-measure';

/**
 * 행 가상화를 켜는 행 수 기준(WD-1415).
 * 이 수 이하(기본 10·20·25행 화면)는 지금과 똑같이 모든 행을 그린다 — 요소 수가 적어 이득이 없고 기존 동작·E2E 를 그대로 지킨다.
 */
export const VIRTUALIZE_THRESHOLD = 30;

/** 행 높이 추정값(px) — 실제 높이(≈49px)와 맞춘다. 어긋나면 잰 값이 쌓이기 전 스크롤 복원 위치가 틀어진다(리뷰). 실제 높이는 measureRow 로 잰다 */
const ESTIMATE_ROW_HEIGHT = 49;
/** 화면 위아래로 더 그려 둘 행 수 — 빠른 스크롤에서 빈 칸이 보이지 않게 */
const OVERSCAN = 10;

/** 그릴 행 하나 — gapBefore 는 바로 앞 그린 행과 떨어진 높이(초점 행을 범위 밖에 남길 때만 0 보다 크다) */
export interface WindowedRow {
  index: number;
  gapBefore: number;
}

export interface WindowedRows {
  /** 가상화 중인지 — false 면 items 는 모든 행, 여백은 0 */
  virtual: boolean;
  items: WindowedRow[];
  /** 첫 그린 행 위를 채울 spacer 높이(px) */
  padTop: number;
  /** 마지막 그린 행 아래를 채울 spacer 높이(px) */
  padBottom: number;
  /** 행 <tr> 의 ref — 가상화 중에만 실제 높이를 잰다(행에 data-index 필요). 참조가 바뀌지 않아 memo 행을 다시 그리지 않는다 */
  measureRow: (el: Element | null) => void;
}

/** 세로로 스크롤되는 상자인지 — overflow-x-auto 표 상자처럼 overflow-y 가 auto 로 계산되기만 하고 실제로는 넘치지 않는 상자는 뺀다 */
function isVerticalScroller(el: Element): boolean {
  const { overflowY } = getComputedStyle(el);
  return (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') && el.scrollHeight > el.clientHeight + 1;
}

/**
 * tbody 의 스크롤 조상을 찾는다 — 앱에서는 AppLayout 의 <main>(window 가 아니다).
 * 지금 넘치는 조상이 없으면(키 큰 화면에 행이 적을 때) 문서가 아니라 <main> 으로 둔다 —
 * 문서로 잡아 두면 나중에 행이 늘어 <main> 이 스크롤될 때 엉뚱한 요소(<html>)의 스크롤을 듣게 된다(WD-1415 리뷰).
 */
function findScrollParent(tbody: Element): HTMLElement | null {
  let el: Element | null = tbody.parentElement;
  while (el) {
    if (isVerticalScroller(el)) return el as HTMLElement;
    el = el.parentElement;
  }
  return tbody.closest('main') ?? (document.scrollingElement as HTMLElement | null);
}

/**
 * 표 행을 스크롤 상자 화면 근처만 그리는 훅(WD-1415).
 * 왜: ?size=100 에서 모달·필터를 열면 Radix 가 body 를 건드려 문서 전체 스타일 재계산이 여러 번 도는데, 요소 수가 행 수에 비례해 느려진다.
 * 행을 화면 근처만 DOM 에 두면 요소 수가 행 수와 무관해진다.
 * - 스크롤 요소: tbody 의 가장 가까운 세로 스크롤 조상(<main>). 표가 그 안에서 시작하는 위치는 scrollMargin 으로 준다.
 * - 초점 있는 행은 화면 밖으로 나가도 남긴다(rangeExtractor) — 키보드 사용자의 초점이 사라지지 않게.
 * - 스크롤할 때마다 이 훅을 쓰는 컴포넌트가 다시 그려지므로, 행 목록만 그리는 작은 컴포넌트에서 쓰고 행은 memo 로 둔다.
 * @param count 전체 행 수
 * @param tbody 행이 들어가는 tbody 요소(항목마다 tbody 를 두는 표는 표 요소 — 행 묶음에 data-index 를 단다, WD-1688) — ref 객체가 아니라 요소(상태)로 받는다. 행 목록이 tbody 와 같은 커밋에 마운트되면
 *   자식 layout effect 가 부모 tbody ref 가 붙기 전에 돌아 ref.current 가 null 이므로, 요소가 생기면 effect 가 다시 돌게 의존성으로 쓴다(WD-1415 리뷰)
 * @param getItemKey 행 키(예: 데이터셋 id) — 정렬·필터로 순서가 바뀌어도 잰 높이·초점 유지가 그 행을 따라가게
 * @param pinnedKeys 화면 밖이어도 늘 그릴 행 키 — 행이 연 시트(미리보기·내보내기)가 열려 있는 동안 그 행. 닫을 때 초점이 돌아갈 자리를 지킨다
 */
export function useWindowedRows(
  count: number,
  tbody: HTMLElement | null,
  getItemKey?: (index: number) => number | string,
  pinnedKeys?: readonly (number | string)[],
): WindowedRows {
  const virtual = count > VIRTUALIZE_THRESHOLD;
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  // 초점이 들어 있는 행의 키(데이터셋 id) — 위치(index)가 아니라 키로 기억해, 재조회로 순서가 바뀌어도 그 데이터셋 행을 붙든다(리뷰).
  // rangeExtractor 가 읽으므로 렌더를 일으키지 않게 ref 로 둔다
  const focusedKeyRef = useRef<number | string | null>(null);
  const keyOf = useCallback((i: number) => (getItemKey ? getItemKey(i) : i), [getItemKey]);

  // 가상화 전에 그리고 있던 행 키 — 보는 동안 행이 늘어 가상화가 켜지는 첫 렌더에서 그 행들을 그대로 둔다(WD-1987).
  // 내려갔다 다시 그려지면 행이 연 확인 창이 닫히고 행 버튼의 초점이 사라진다. 가상화 전 행에는 data-index 가 없어 키로 기억한다(30개 이하).
  const carriedKeysRef = useRef<ReadonlySet<number | string>>(new Set());
  useLayoutEffect(() => {
    if (!virtual) carriedKeysRef.current = new Set(Array.from({ length: count }, (_, i) => keyOf(i)));
  });

  // 스크롤 조상을 찾는다 — 행 수가 바뀌면(쪽 크기 변경 등) 다시 찾는다. 페인트 전에 찾아야 첫 화면 행 위치가 튀지 않는다.
  // 가상화 전에도 찾아 둔다 — 가상화가 켜지는 렌더에서 곧바로 지금 스크롤 위치·크기로 범위를 계산해야 한다(WD-1987).
  useLayoutEffect(() => {
    if (!tbody) return;
    const el = findScrollParent(tbody);
    setScrollEl((prev) => (prev === el ? prev : el));
  }, [count, tbody]);

  // 표 시작 오프셋(scrollMargin)을 잰다 — 렌더마다가 아니라 스크롤 상자·행 수가 바뀔 때와
  // 스크롤 상자 안 내용 크기가 바뀔 때(위쪽 필터·칩·최근 접근 줄 높이 변화)만 잰다. 값이 같으면 상태를 바꾸지 않는다.
  useLayoutEffect(() => {
    if (!virtual || !tbody || !scrollEl) return;
    const measure = () => {
      const base = scrollEl === document.scrollingElement ? 0 : scrollEl.getBoundingClientRect().top;
      const margin = Math.round(tbody.getBoundingClientRect().top - base + scrollEl.scrollTop);
      setScrollMargin((prev) => (prev === margin ? prev : margin));
    };
    measure();
    const ro = new ResizeObserver(measure);
    const targets = scrollEl === document.scrollingElement ? [document.body] : Array.from(scrollEl.children);
    targets.forEach((t) => ro.observe(t));
    return () => ro.disconnect();
  }, [virtual, count, scrollEl, tbody]);

  // 초점 행 추적 — 행 안 요소(이름 링크·즐겨찾기·툴바 버튼 등)에 초점이 들어오면 그 행 키를 기억한다
  useLayoutEffect(() => {
    if (!virtual || !tbody) return;
    const onFocusIn = (e: FocusEvent) => {
      const tr = (e.target as Element | null)?.closest('[data-index]');
      focusedKeyRef.current = tr ? keyOf(Number(tr.getAttribute('data-index'))) : null;
    };
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget;
      // 같은 tbody 안으로 옮겨 가는 경우는 focusin 이 새 행으로 갱신한다.
      // 그 밖(다른 곳·갈 곳 없음 null)으로 나가면 기억을 지운다 — 행이 연 대화상자·시트(포털)가 열려 있는 동안 그 행을 지키는 일은
      // rangeExtractor 가 열린 트리거(aria-expanded)를 직접 찾아 맡는다. 마우스 클릭에 초점을 주지 않는 브라우저(Safari)도 같다(리뷰).
      if (next instanceof Element && tbody.contains(next)) return;
      // 행이 연 대화상자·시트(포털)로 가는 중이면 지우지 않는다 — 닫을 때 초점이 돌아갈 그 행이 빠지면 body 로 떨어진다.
      if (next instanceof Element && next.closest('[role="dialog"], [role="alertdialog"]')) return;
      // 갈 곳이 없는(null) 경우는 지우지 않는다 — React 가 순서가 바뀐 행 노드를 옮길 때(재조회)도 브라우저가 blur 를 내므로
      // 여기서 지우면 그 행이 빠진다. 대신 아래 pointerdown 이 표 밖을 누르면 지워 오래된 기억이 남지 않게 한다(리뷰 후속).
      if (next === null) return;
      focusedKeyRef.current = null;
    };
    // 표 밖(대화상자 제외)을 눌렀는데 초점이 실제로 표를 떠났으면 초점 행 기억을 지운다 — 초점이 어디에도 없는(null) 채 남은 행을 계속 그리지 않게.
    // 누른 직후가 아니라 브라우저가 초점을 옮긴 뒤(setTimeout 0)에 activeElement 로 판정한다 — <main> 스크롤바를 누르거나 끌 때
    // Chrome 은 blur 를 내지 않아 초점이 행 안에 그대로 있는데, 무조건 지우면 그 행이 범위에서 빠져 언마운트되고 초점이 body 로 떨어진다(리뷰 후속).
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target;
      if (t instanceof Element && !tbody.contains(t) && !t.closest('[role="dialog"], [role="alertdialog"]')) {
        window.setTimeout(() => {
          if (!tbody.contains(document.activeElement)) focusedKeyRef.current = null;
        }, 0);
      }
    };
    // 듣기 전에 이미 초점이 든 행(가상화가 켜지기 전에 초점을 받은 행)은 focusin 이 오지 않으므로 지금 읽는다(WD-1987).
    // 위 「가상화 전 행」은 첫 렌더 몫만 하므로 여기서 비운다 — 초점 행·대화상자를 연 행은 이제 data-index 로 지켜진다
    const focused = document.activeElement?.closest('[data-index]');
    if (focused && tbody.contains(focused)) focusedKeyRef.current = keyOf(Number(focused.getAttribute('data-index')));
    carriedKeysRef.current = new Set();
    document.addEventListener('pointerdown', onPointerDown, true);
    tbody.addEventListener('focusin', onFocusIn);
    tbody.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      tbody.removeEventListener('focusin', onFocusIn);
      tbody.removeEventListener('focusout', onFocusOut);
    };
  }, [virtual, tbody, keyOf]);

  // 기본 범위에 늘 둘 행을 더한다.
  // - 첫·마지막 행: 표 위·아래(검색창·페이지네이션)에서 Tab/Shift+Tab 으로 들어오면 그 끝 행에 닿고, 초점이 가며 스크롤돼
  //   창이 따라오므로 키보드로 모든 행을 차례로 지날 수 있다(리뷰 — 아래에서 Shift+Tab 하면 26~100행을 건너뛰던 문제).
  // - 초점 행·고정 행(대화상자·시트를 연 행): DOM 에서 빠지면 대화상자가 사라지거나 초점이 body 로 떨어진다.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const set = new Set(defaultRangeExtractor(range));
      if (range.count > 0) {
        set.add(0);
        set.add(range.count - 1);
      }
      const keep = new Set<number | string>([...(pinnedKeys ?? []), ...carriedKeysRef.current]);
      if (focusedKeyRef.current !== null) keep.add(focusedKeyRef.current);
      // 행 안의 삭제 확인 같은 대화상자를 연 행 — 트리거가 aria-expanded=true 인 동안 그린다(초점이 없어도 지킨다)
      tbody?.querySelectorAll('[data-index] [aria-haspopup="dialog"][aria-expanded="true"]').forEach((el) => {
        const tr = el.closest('[data-index]');
        if (tr) keep.add(keyOf(Number(tr.getAttribute('data-index'))));
      });
      if (keep.size > 0) {
        for (let i = 0; i < range.count; i++) {
          if (keep.has(keyOf(i))) set.add(i);
        }
      }
      return Array.from(set).sort((a, b) => a - b);
    },
    [keyOf, pinnedKeys, tbody],
  );

  // eslint-disable-next-line react-hooks/incompatible-library -- 가상화 결과는 이 훅이 매 렌더 새로 읽어 돌려주고, 밖으로 넘기는 measureRow 는 바뀌지 않는 인스턴스 메서드를 부를 뿐이다
  const virtualizer = useVirtualizer({
    count: virtual ? count : 0,
    enabled: virtual,
    getScrollElement: () => scrollEl,
    // 가상화가 켜지는 첫 렌더는 스크롤 상자를 아직 구독하기 전이라, 지금 위치·크기를 직접 준다(WD-1987).
    // 없으면 크기 0 이라 행을 하나도 그리지 않고(행이 모두 내려감), 위치 0 이라 본문을 맨 위로 스크롤한다.
    // 크기는 보이는 높이(client)를 쓴다 — 문서 스크롤 상자의 offsetHeight 는 내용 전체라 모든 행을 그리게 된다.
    initialOffset: () => scrollEl?.scrollTop ?? 0,
    initialRect:
      virtual && scrollEl
        ? { width: scrollEl.clientWidth || window.innerWidth, height: scrollEl.clientHeight || window.innerHeight }
        : undefined,
    estimateSize: () => ESTIMATE_ROW_HEIGHT,
    overscan: OVERSCAN,
    scrollMargin,
    rangeExtractor,
    getItemKey,
    ...hiddenSafeVirtualOptions, // 본문이 숨은 동안의 0 크기를 재지 않는다(WD-1786)
  });

  const measureRow = useCallback(
    (el: Element | null) => {
      if (virtual) virtualizer.measureElement(el);
    },
    [virtual, virtualizer],
  );

  if (!virtual) {
    return {
      virtual: false,
      items: Array.from({ length: count }, (_, index) => ({ index, gapBefore: 0 })),
      padTop: 0,
      padBottom: 0,
      measureRow,
    };
  }

  const vItems = virtualizer.getVirtualItems();
  const items: WindowedRow[] = vItems.map((v, i) => ({
    index: v.index,
    // 앞 그린 행과 이어지지 않으면(초점 행을 남긴 경우) 그 사이 높이만큼 spacer 를 둔다
    gapBefore: i === 0 ? 0 : Math.max(0, v.start - vItems[i - 1].end),
  }));
  const first = vItems[0];
  const last = vItems[vItems.length - 1];
  const total = virtualizer.getTotalSize();
  return {
    virtual: true,
    items,
    // start/end 는 scrollMargin 을 포함한 값이라 표 기준으로 되돌린다
    padTop: first ? Math.max(0, first.start - scrollMargin) : total,
    padBottom: last ? Math.max(0, total - (last.end - scrollMargin)) : 0,
    measureRow,
  };
}
