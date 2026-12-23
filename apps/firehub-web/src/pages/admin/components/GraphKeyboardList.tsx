import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import { scrollIntoViewNearest } from '@/lib/scroll-into-view-nearest';

export interface GraphKeyboardItem {
  /** 캔버스 노드 id와 동일한 안정 식별자 — 활성화 시 그대로 위임한다. */
  id: string;
  /** 스크린리더가 읽을 항목 라벨(이름·타입·관계 수 등 캔버스에서 시각으로만 알 수 있던 정보). */
  label: string;
}

interface Props {
  /** 목록 전체의 접근 가능한 이름 — 노드/관계 개수를 포함해 캔버스 요약을 대체한다. */
  label: string;
  items: GraphKeyboardItem[];
  /**
   * Enter/Space(버튼 기본 동작)로 항목을 활성화했을 때 호출 — 캔버스 tap 핸들러와 동일한 경로를 태운다.
   * 없으면 항목을 버튼이 아닌 정적 텍스트로 렌더해 "눌러도 아무 일 없는 버튼"을 만들지 않는다.
   */
  onActivate?: (id: string) => void;
  /**
   * (WD-1796) 상세 패널이 열려 있는 항목 id — 항목 버튼의 aria-expanded 로 드러낸다. null 은 닫힘(모두 접힘).
   * 안 주면 상태를 드러내지 않는다(열린 항목을 알려 주지 않는 사용처에 거짓 「접힘」이 붙지 않게).
   */
  expandedId?: string | null;
  /**
   * (WD-1796) 그 패널 요소의 DOM id. 닫혀 있으면 패널이 DOM 에 없어 무효 참조가 되므로 열린 항목에만 aria-controls 로 단다.
   */
  controlsId?: string;
  /** (WD-1785) 초점 항목이 사라지고 남은 항목도 없을 때 초점을 둘 자리. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  /** (WD-1785) 목록이 통째로 사라지는 순간 초점이 목록 안이었는지를 적어 주는 자리 — 옮길지는 호출부가 정한다. */
  heldFocusRef?: RefObject<boolean>;
  'data-testid'?: string;
}

/**
 * Cytoscape 캔버스의 텍스트 대체물(#326) — 캔버스는 <canvas>만 그려 키보드·스크린리더 접근 경로가 0이므로,
 * 동일 데이터(필터·검색 적용 후)를 DOM 리스트로 노출해 마우스 없이도 노드를 선택할 수 있게 한다.
 *
 * 설계:
 * - 평소에는 sr-only(시각적 숨김)로 스크린리더에만 노출하고, 포커스가 들어오면 오버레이로 드러낸다.
 *   보이지 않는 요소에 포커스가 머무는 상태(WCAG SC 2.4.7 위반, #327과 동일한 함정)를 피하기 위함.
 * - roving tabIndex — 노드가 수백 개여도 탭 스톱은 1개만 두고 ↑/↓·Home/End로 순회한다.
 *   (매 항목이 탭 스톱이면 키보드 사용자가 캔버스 뒤 UI로 넘어가지 못한다.)
 */
export default function GraphKeyboardList({
  label,
  items,
  onActivate,
  expandedId,
  controlsId,
  fallbackFocusRef,
  heldFocusRef,
  'data-testid': testId,
}: Props) {
  const [activeIndex, setActiveIndex] = useState(0); // roving tabIndex 대상
  const [focused, setFocused] = useState(false); // 포커스 진입 시 오버레이로 시각 노출
  const listRef = useRef<HTMLUListElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // (WD-1785) 목록 자체가 언마운트되면 아래 이웃 이동 훅이 돌지 않는다. layout effect 의 정리는 DOM 이 빠지기 전에
  // 돌아 초점이 아직 목록 안이므로 여기서 적는다(TypeDetailPanel 과 같은 방식, WD-1762).
  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      if (heldFocusRef) heldFocusRef.current = !!root?.contains(document.activeElement);
    };
  }, [heldFocusRef]);

  // 필터·검색으로 항목 수가 줄면 저장된 인덱스가 범위를 벗어나므로 렌더 시점에 보정한다
  // (effect에서 setState하면 연쇄 렌더가 되므로 파생값으로 계산).
  const rovingIndex = activeIndex < items.length ? activeIndex : 0;

  // (WD-1763) 초점이 있는 동안 목록 크기가 바뀌면(상세 시트가 떠 낮아짐) 초점 항목을 보이는 영역으로 끌어온다 — 브라우저는
  // 스크롤 위치를 그대로 두어 아래쪽 항목이 잘린다. 항목을 누른 시점은 시트가 그려지기 전이라 크기 변화를 보고 맞춘다.
  // ResizeObserver 가 없는 환경(일부 단위 테스트)에서는 건너뛴다. 항목이 0개가 됐다 다시 차면 ul 이 새로 생기므로 다시 관찰한다.
  const isEmpty = items.length === 0;
  useEffect(() => {
    const list = listRef.current;
    if (!focused || !list || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && list.contains(active)) scrollIntoViewNearest(list, active, 'y');
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [focused, isEmpty]);

  // (WD-1785) 초점 항목이 필터·삭제로 사라지면 이웃 항목으로 옮긴다. 목록 밖으로 나가게 되면 오버레이도 닫는다
  // (노드 제거로는 blur 가 오지 않아 onBlur 만으로는 닫히지 않는다).
  const removedItemFocus = useRemovedItemFocus({
    selector: '[data-graph-item]',
    fallbackFocusRef,
    onLeave: () => setFocused(false),
  });

  // 지정 인덱스로 roving 포커스 이동 — 상태와 실제 DOM 포커스를 함께 옮긴다.
  const focusItem = (index: number) => {
    setActiveIndex(index);
    listRef.current?.querySelectorAll<HTMLButtonElement>('[data-graph-item]')[index]?.focus();
  };

  // ↑/↓ 순회(양끝 순환) + Home/End. 페이지 스크롤을 막기 위해 preventDefault.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
    if (items.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusItem((rovingIndex + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusItem((rovingIndex - 1 + items.length) % items.length);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusItem(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusItem(items.length - 1);
    }
  };

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={label}
      data-testid={testId}
      // focusin/focusout(버블링)으로 컨테이너 내부 포커스 유무를 추적한다.
      // Tailwind focus-within 변이는 sr-only의 position:absolute를 되돌리는 순서가 불안정해 state로 제어.
      onFocus={(e) => {
        removedItemFocus.onFocus(e);
        setFocused(true);
      }}
      onBlur={(e) => {
        removedItemFocus.onBlur(e);
        // 사라지는 요소에서 온 blur 는 무시한다 — 이웃으로 옮길지는 위 훅이 정한다.
        if (!e.target.isConnected) return;
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      className={
        focused
          ? // (WD-1763) 캔버스 영역이 좁아 상세 시트(aside)가 아래에 떠 있으면 그 위까지만 — 초점 항목이 가려지지 않게.
            // 높이는 이 목록의 부모가 아니라 캔버스 영역 기준 변수다 — 지식 모델 탭은 상태 배너만큼 부모가 낮아 % 로는 모자랐다.
            // (WD-1781) 낮은 창에서는 그 부모가 배너만큼 낮아 남는 높이가 항목 하나도 못 담는다 — 아래 끝(bottom)은 그대로 두고
            // 모자랄 때만 높이를 6rem(영역에 들어가는 만큼)까지 늘려 초점이 있는 동안 배너 위로 자란다. 넉넉하면 지금 자리(top 8px)다.
            // min-height 는 쓰지 않는다 — top 이 남아 있으면 top 이 이겨 목록이 시트 뒤로 넘친다.
            'absolute inset-y-2 left-2 z-10 flex w-72 flex-col rounded-md border bg-background p-2 shadow-lg @max-[600px]/kg-canvas:group-has-[aside]/kg-canvas:bottom-[calc(var(--kg-sheet-height)+0.5rem)] @max-[600px]/kg-canvas:group-has-[aside]/kg-canvas:top-auto @max-[600px]/kg-canvas:group-has-[aside]/kg-canvas:h-[max(calc(100%-var(--kg-sheet-height)-1rem),min(6rem,calc(100cqh-var(--kg-sheet-height)-1.75rem)))]'
          : 'sr-only'
      }
    >
      {/* 포커스 시 드러나는 시각 제목 — 접근 가능한 이름은 컨테이너 aria-label이 담당하므로 중복 낭독을 막는다. */}
      <p className="mb-1 shrink-0 px-1 text-xs font-medium text-muted-foreground" aria-hidden="true">
        {label}
      </p>
      {isEmpty ? (
        <p className="px-1 text-sm">표시할 항목이 없습니다.</p>
      ) : (
        // px-1/py-1: overflow 스크롤 박스가 3px 초점 링을 잘리지 않게 받는 여백(리뷰 후속) —
        // 제목 <p> 의 px-1 과 가로 기준도 같은 선으로 맞는다.
        // scroll-py-1: 키보드 순회 중 브라우저가 초점 항목을 최소로 스크롤해 가장자리에 붙일 때도
        // 링이 잘리지 않게 여유를 둔다(command.tsx 가 같은 까닭으로 쓰는 값).
        <ul
          ref={listRef}
          className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1 py-1 scroll-py-1"
          onKeyDown={handleKeyDown}
        >
          {items.map((item, index) =>
            onActivate ? (
              <li key={item.id}>
                <button
                  type="button"
                  data-graph-item
                  // roving tabIndex: 활성 항목 1개만 탭 스톱으로 남긴다.
                  tabIndex={index === rovingIndex ? 0 : -1}
                  onFocus={() => setActiveIndex(index)}
                  onClick={() => onActivate(item.id)}
                  // (WD-1796) 눌러 열린 패널이 있음을 스크린리더에 알린다 — null 은 'false', 미지정은 속성 없음.
                  aria-expanded={expandedId === undefined ? undefined : item.id === expandedId}
                  aria-controls={item.id === expandedId ? controlsId : undefined}
                  className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-ring focus-visible:ring-[3px]"
                >
                  {item.label}
                </button>
              </li>
            ) : (
              <li key={item.id} className="px-2 py-1.5 text-sm">
                {item.label}
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}
