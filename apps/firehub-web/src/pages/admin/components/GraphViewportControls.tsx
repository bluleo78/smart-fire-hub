/**
 * 그래프 탐색 캔버스의 화면 조절 버튼 묶음 (WD-1696).
 *
 * 무엇을: 캔버스 왼쪽 아래에 확대(+)·축소(-)·전체 보기 버튼을 세로로 붙여 둔다.
 * 왜: 드래그·휠을 쓰기 어려운 사용자도 화면을 옮기고 확대할 수 있어야 한다(WCAG 2.5.7·2.1.1).
 *   cytoscape 캔버스라 React Flow Controls 를 쓸 수 없어, 파이프라인 컨트롤과 같은 크기(32×32)·순서·이름으로 shadcn Button 을 쓴다.
 */
import type cytoscape from 'cytoscape';
import { Maximize, Minus, Plus } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';

import { canZoom, fitVisibleWithoutNames, zoomByStep } from './graphViewport';

interface Props {
  /** 조작할 cytoscape 인스턴스 — 아직 만들어지지 않았으면 null(버튼은 비활성) */
  cy: cytoscape.Core | null;
  /** 「배치 중…」처럼 조작하면 안 되는 동안 true */
  disabled: boolean;
  /** 전체 보기 때 화면 가장자리에 두는 여백(px) */
  fitPadding: number;
  /** 필터로 숨긴 요소의 클래스 — 전체 보기 기준에서 뺀다 */
  hiddenClass: string;
}

/** cy 가 없을 때의 한계 상태 — 둘 다 누를 수 없다 */
const NO_CY = 'false|false';

export default function GraphViewportControls({ cy, disabled, fitPadding, hiddenClass }: Props) {
  // cy 의 zoom 이벤트를 구독해 「더 확대·축소할 수 있는가」를 실제 배율과 맞춘다.
  // 왜: 휠 줌·전체 보기·리사이즈 맞춤처럼 버튼 밖에서 배율이 바뀌어도 한계 버튼의 비활성이 어긋나지 않게 하려는 것이다.
  // 스냅샷은 원시 문자열이라 값이 같으면 다시 그리지 않는다. cy 가 바뀌면 이전 cy 에서 off 하고 새 cy 를 구독한다.
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!cy) return () => {};
      cy.on('zoom', onChange);
      return () => {
        // 부모의 정리(cy.destroy)가 먼저 돌았을 수 있다 — 파기된 cy 에는 손대지 않는다.
        if (!cy.destroyed()) cy.off('zoom', onChange);
      };
    },
    [cy],
  );
  const limits = useSyncExternalStore(subscribe, () =>
    cy && !cy.destroyed() ? `${canZoom(cy, 1)}|${canZoom(cy, -1)}` : NO_CY,
  );
  const [canIn, canOut] = limits.split('|').map((v) => v === 'true');

  // 버튼 공통 모양: 32×32, 세로로 붙여 바깥 모서리만 둥글게(가운데 버튼은 각지게) — 다크 테마에서도 bg-background·border 로 캔버스와 구분된다.
  // relative·focus-visible:z-10: 버튼을 1px 겹쳐 붙여서 다음 버튼이 앞 버튼의 포커스 링 아랫변을 가리지 않게 한다.
  const base = 'relative size-8 rounded-none bg-background shadow-none focus-visible:z-10';
  // 한계에 닿아 방금 누른 버튼이 disabled 가 되면 포커스가 본문으로 떨어져 이어지는 키 조작이 끊긴다 —
  // 그때는 반대 방향 버튼(항상 누를 수 있다)으로 포커스를 옮긴다.
  const groupRef = useRef<HTMLDivElement>(null);
  const inRef = useRef<HTMLButtonElement>(null);
  const outRef = useRef<HTMLButtonElement>(null);
  // 「배치 중…」 으로 세 버튼이 한꺼번에 disabled 될 때 포커스가 버튼에 있으면 브라우저가 포커스를 본문으로 떨어뜨려
  // 방향키·+/-/0 이 멈춘다 — 그룹이 포커스를 갖고 있었다면 키를 받는 탭 패널로 옮겨 키 조작이 이어지게 한다.
  // useLayoutEffect: 브라우저가 비활성이 된 포커스 요소를 정리(포커스 보정)하기 전에, 아직 활성 요소가 버튼일 때 옮긴다.
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!disabled || !group || !group.contains(document.activeElement)) return;
    group.closest<HTMLElement>('[role=tabpanel]')?.focus();
  }, [disabled]);
  const zoomClick = (direction: 1 | -1) => {
    if (!cy) return;
    zoomByStep(cy, direction);
    if (!canZoom(cy, direction)) (direction === 1 ? outRef : inRef).current?.focus();
  };
  return (
    <div
      ref={groupRef}
      role="group"
      aria-label="그래프 화면 조절"
      // (WD-1763) 캔버스 영역이 좁아 상세 시트(aside)가 아래에 떠 있으면 그 위 0.75rem 로 올린다 — 시트가 버튼을 덮어 누를 수 없었다.
      className="absolute bottom-3 left-3 z-10 flex flex-col -space-y-px rounded-md shadow-sm @max-[600px]/kg-canvas:group-has-[aside]/kg-canvas:bottom-[calc(var(--kg-sheet-height)+0.75rem)]"
      data-testid="instance-graph-viewport-controls"
      data-graph-overlay // (WD-1896) 접기 버튼을 화면 안으로 옮길 때 이 묶음 아래는 피한다
    >
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className={`${base} rounded-t-md`}
        ref={inRef}
        aria-label="확대"
        title="확대 (+)"
        disabled={disabled || !cy || !canIn}
        onClick={() => zoomClick(1)}
      >
        <Plus aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className={base}
        ref={outRef}
        aria-label="축소"
        title="축소 (-)"
        disabled={disabled || !cy || !canOut}
        onClick={() => zoomClick(-1)}
      >
        <Minus aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className={`${base} rounded-b-md`}
        aria-label="전체 보기"
        title="전체 보기 (0)"
        disabled={disabled || !cy}
        onClick={() => cy && fitVisibleWithoutNames(cy, fitPadding, hiddenClass)}
      >
        <Maximize aria-hidden="true" />
      </Button>
    </div>
  );
}
